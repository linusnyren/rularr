// Talks to the home router: read the public IP address and – when asked – open a port so friends' Rularr servers
// can reach this one. Tries UPnP (IGD) first and NAT-PMP second (Apple routers and many ISP routers only do that);
// when neither works the admin page explains which port to forward by hand. Needs host networking (discovery and
// the router's gateway address aren't visible from Docker's bridge network).
'use strict';
const dgram = require('node:dgram');
const fs = require('node:fs');

// ---------- NAT-PMP (RFC 6886) ----------
function gateway() {
  try {
    for (const l of fs.readFileSync('/proc/net/route', 'utf8').split('\n').slice(1)) {
      const f = l.trim().split(/\s+/);
      if (f[1] === '00000000' && f[2] && f[2] !== '00000000') return Buffer.from(f[2], 'hex').reverse().join('.');
    }
  } catch { /* not Linux */ }
  return '';
}
function natpmp(gw, msg, timeout = 2000) {
  return new Promise((resolve, reject) => {
    const sock = dgram.createSocket('udp4');
    const t = setTimeout(() => { try { sock.close(); } catch {} reject(new Error('NAT-PMP svarar inte')); }, timeout);
    sock.on('message', d => { clearTimeout(t); try { sock.close(); } catch {} resolve(d); });
    sock.on('error', e => { clearTimeout(t); reject(e); });
    sock.send(msg, 5351, gw);
  });
}
async function natpmpExternalIp(gw) {
  const d = await natpmp(gw, Buffer.from([0, 0]));
  if (d.readUInt8(1) !== 128 || d.readUInt16BE(2) !== 0) throw new Error('NAT-PMP fel ' + d.readUInt16BE(2));
  return [...d.subarray(8, 12)].join('.');
}
async function natpmpMap(gw, internalPort, externalPort, lifetime = 7200) {
  const m = Buffer.alloc(12);
  m.writeUInt8(0, 0); m.writeUInt8(2, 1);                  // version 0, map TCP
  m.writeUInt16BE(internalPort, 4); m.writeUInt16BE(externalPort, 6); m.writeUInt32BE(lifetime, 8);
  const d = await natpmp(gw, m);
  if (d.readUInt8(1) !== 130 || d.readUInt16BE(2) !== 0) throw new Error('NAT-PMP kunde inte öppna porten (fel ' + d.readUInt16BE(2) + ')');
  return d.readUInt16BE(10);                               // the external port the router actually gave us
}

const ST = ['urn:schemas-upnp-org:device:InternetGatewayDevice:1', 'urn:schemas-upnp-org:device:InternetGatewayDevice:2', 'urn:schemas-upnp-org:service:WANIPConnection:1'];
const SERVICES = /urn:schemas-upnp-org:service:(WANIPConnection|WANPPPConnection):\d/;

function discover(timeout = 3000) {
  return new Promise(resolve => {
    const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    const found = new Set();
    sock.on('message', m => { const loc = /^location:\s*(.+)$/im.exec(m.toString()); if (loc) found.add(loc[1].trim()); });
    sock.on('error', () => {});
    sock.bind(() => {
      for (const st of ST) {
        const msg = Buffer.from(`M-SEARCH * HTTP/1.1\r\nHOST: 239.255.255.250:1900\r\nMAN: "ssdp:discover"\r\nMX: 2\r\nST: ${st}\r\n\r\n`);
        sock.send(msg, 1900, '239.255.255.250');
      }
    });
    setTimeout(() => { try { sock.close(); } catch {} resolve([...found]); }, timeout);
  });
}

async function findService() {
  for (const loc of await discover()) {
    try {
      const xml = await (await fetch(loc, { signal: AbortSignal.timeout(4000) })).text();
      for (const svc of xml.split(/<service>/i).slice(1)) {
        const type = (/<serviceType>([^<]+)<\/serviceType>/i.exec(svc) || [])[1] || '';
        const ctrl = (/<controlURL>([^<]+)<\/controlURL>/i.exec(svc) || [])[1];
        if (SERVICES.test(type) && ctrl) return { type, url: new URL(ctrl, loc).toString(), router: new URL(loc).hostname };
      }
    } catch { /* not an IGD */ }
  }
  return null;
}

async function soap(svc, action, args = {}) {
  const body = `<?xml version="1.0"?><s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/"><s:Body><u:${action} xmlns:u="${svc.type}">${Object.entries(args).map(([k, v]) => `<${k}>${v}</${k}>`).join('')}</u:${action}></s:Body></s:Envelope>`;
  const r = await fetch(svc.url, { method: 'POST', headers: { 'Content-Type': 'text/xml; charset="utf-8"', SOAPAction: `"${svc.type}#${action}"` }, body, signal: AbortSignal.timeout(5000) });
  const text = await r.text();
  if (!r.ok) throw new Error((/<errorDescription>([^<]+)/.exec(text) || [])[1] || `UPnP ${r.status}`);
  return text;
}

module.exports = function createUpnp({ log = console.log } = {}) {
  let svc = null;
  const state = { router: '', method: '', externalIp: '', mapped: false, externalPort: 0, error: '', checkedAt: 0, cgnat: false };
  // carrier-grade NAT / double NAT: the router itself has no public address – nobody can reach us from outside
  const isCgnat = ip => /^(10\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|172\.(1[6-9]|2\d|3[01])\.|192\.168\.)/.test(ip);

  async function refresh() {
    state.checkedAt = Date.now();
    try {
      svc = svc || await findService();
      if (svc) {
        state.router = svc.router; state.method = 'UPnP';
        const xml = await soap(svc, 'GetExternalIPAddress');
        state.externalIp = (/<NewExternalIPAddress>([^<]*)/.exec(xml) || [])[1] || '';
        state.cgnat = isCgnat(state.externalIp); state.error = '';
        return state;
      }
    } catch (e) { svc = null; state.error = e.message; }
    const gw = gateway();
    if (gw) {
      try {
        state.externalIp = await natpmpExternalIp(gw);
        state.router = gw; state.method = 'NAT-PMP'; state.cgnat = isCgnat(state.externalIp); state.error = '';
        return state;
      } catch { /* no NAT-PMP either */ }
    }
    state.method = ''; state.error = 'ingen router med automatisk portöppning (UPnP/NAT-PMP) hittades';
    return state;
  }

  // open externalPort → lanIp:internalPort (TCP); renewed regularly since some routers only keep leases for a while
  async function map(externalPort, lanIp, internalPort) {
    try {
      if (state.method === 'NAT-PMP') {
        const got = await natpmpMap(state.router, internalPort, externalPort);
        state.externalPort = got;
        if (!state.mapped) log(`nat-pmp: port ${got} opened in the router → ${lanIp}:${internalPort}`);
      } else {
        svc = svc || await findService();
        if (!svc) throw new Error('ingen router med automatisk portöppning hittades');
        await soap(svc, 'AddPortMapping', {
          NewRemoteHost: '', NewExternalPort: externalPort, NewProtocol: 'TCP', NewInternalPort: internalPort,
          NewInternalClient: lanIp, NewEnabled: 1, NewPortMappingDescription: 'Rularr', NewLeaseDuration: 7200,
        });
        state.externalPort = externalPort;
        if (!state.mapped) log(`upnp: port ${externalPort} opened in the router → ${lanIp}:${internalPort}`);
      }
      state.mapped = true; state.error = '';
    } catch (e) { state.mapped = false; state.error = e.message; }
    return state;
  }

  return { state, refresh, map };
};
