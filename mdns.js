// Announces Rularr on the home network with Bonjour/mDNS (_rularr._tcp), so the Apple TV app finds the server
// without anyone typing an address. A minimal responder: answers queries for the service and announces it at
// start. Needs host networking (multicast doesn't cross Docker's bridge network).
'use strict';
const dgram = require('node:dgram');

const SERVICE = '_rularr._tcp.local';
const META = '_services._dns-sd._udp.local';

function encodeName(name) {
  const parts = name.replace(/\.$/, '').split('.');
  return Buffer.concat([...parts.map(p => { const b = Buffer.from(p, 'utf8'); return Buffer.concat([Buffer.from([b.length]), b]); }), Buffer.from([0])]);
}
function record(name, type, rdata, { ttl = 120, flush = false } = {}) {
  const head = Buffer.alloc(10);
  head.writeUInt16BE(type, 0); head.writeUInt16BE(flush ? 0x8001 : 1, 2); head.writeUInt32BE(ttl, 4); head.writeUInt16BE(rdata.length, 8);
  return Buffer.concat([encodeName(name), head, rdata]);
}
function readName(buf, off) {
  const labels = []; let jumped = false, next = off, guard = 0;
  while (guard++ < 64) {
    const len = buf[off];
    if (len === undefined) break;
    if (len === 0) { off++; break; }
    if ((len & 0xc0) === 0xc0) { if (!jumped) next = off + 2; jumped = true; off = ((len & 0x3f) << 8) | buf[off + 1]; continue; }
    labels.push(buf.toString('utf8', off + 1, off + 1 + len)); off += 1 + len;
  }
  return { name: labels.join('.').toLowerCase(), end: jumped ? next : off };
}

module.exports = function createMdns({ getInfo, log = console.log }) {
  let sock = null;
  function packet(id = 0) {
    const i = getInfo();               // { name, host, ip, port, txt: {k: v} }
    if (!i.ip) return null;
    const instance = `${i.name.replace(/\./g, ' ')}.${SERVICE}`;
    const host = `${i.host}.local`;
    const srv = Buffer.alloc(6); srv.writeUInt16BE(0, 0); srv.writeUInt16BE(0, 2); srv.writeUInt16BE(i.port, 4);
    const txt = Buffer.concat(Object.entries(i.txt).map(([k, v]) => { const b = Buffer.from(`${k}=${v}`, 'utf8'); return Buffer.concat([Buffer.from([b.length]), b]); }));
    const answers = [
      record(META, 12, encodeName(SERVICE), { ttl: 4500 }),
      record(SERVICE, 12, encodeName(instance), { ttl: 4500 }),
      record(instance, 33, Buffer.concat([srv, encodeName(host)]), { flush: true }),
      record(instance, 16, txt, { ttl: 4500, flush: true }),
      record(host, 1, Buffer.from(i.ip.split('.').map(Number)), { flush: true }),
    ];
    const header = Buffer.alloc(12);
    header.writeUInt16BE(id, 0); header.writeUInt16BE(0x8400, 2); header.writeUInt16BE(answers.length, 6);   // response, authoritative
    return Buffer.concat([header, ...answers]);
  }
  // queries from port 5353 get a multicast answer; others ("legacy unicast", e.g. simple tools) a direct one
  function respond(to, id) {
    const p = packet(to ? id : 0);
    if (!p || !sock) return;
    if (to && to.port !== 5353) sock.send(p, to.port, to.address);
    else sock.send(p, 5353, '224.0.0.251');
  }
  function start() {
    try {
      sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
      sock.on('error', e => { log('mdns: ' + e.message); try { sock.close(); } catch {} sock = null; });
      sock.on('message', (msg, rinfo) => {
        if (msg.length < 12 || (msg.readUInt16BE(2) & 0x8000)) return;          // only queries
        let off = 12;
        for (let q = 0; q < msg.readUInt16BE(4); q++) {
          const { name, end } = readName(msg, off); off = end + 4;
          if (name === SERVICE || name === META || name.endsWith('.' + SERVICE)) { respond(rinfo, msg.readUInt16BE(0)); return; }
        }
      });
      sock.bind(5353, () => {
        try { sock.addMembership('224.0.0.251'); sock.setMulticastTTL(255); } catch (e) { log('mdns: ' + e.message); }
        respond(); setTimeout(respond, 1000);                                     // announce at start
      });
    } catch (e) { log('mdns: ' + e.message); }
  }
  return { start, announce: () => respond() };
};
