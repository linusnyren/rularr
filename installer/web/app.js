'use strict';
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
let D, step = 0;

async function init() {
  D = await (await fetch('/api/defaults')).json();
  const a = D.answers;
  $('#svcList').innerHTML = Object.entries(D.services).map(([id, s]) => `
    <label class="svc ${s.required ? 'req' : ''}"><input type="checkbox" data-svc="${id}" ${a.services[id] ? 'checked' : ''} ${s.required ? 'disabled' : ''}>
      <span><b>${esc(s.name)}</b><small>${esc(s.desc)}</small></span>${s.required ? '<em>ingår</em>' : ''}</label>`).join('');
  const e = D.env;
  $('#envInfo').innerHTML = [
    e.docker && e.compose ? '✓ Docker och Docker Compose hittades' : '✗ Docker Compose saknas – installationen kommer inte att fungera',
    e.dri ? '✓ Grafikkrets hittad – Jellyfin använder hårdvaruacceleration' : e.os === 'windows' ? 'ℹ︎ Windows: Jellyfin kodar om med processorn (hårdvaruacceleration finns bara på Linux)' : 'ℹ︎ Ingen grafikkrets hittad – Jellyfin kodar om med processorn',
  ].map(x => `<div>${x}</div>`).join('');
  $('#installDir').value = a.hostDir || a.installDir;
  if (e.os === 'windows') { $('#mediaDir').placeholder = 'D:\\Media'; } $('#mediaDir').value = a.mediaDir; $('#timezone').value = a.timezone;
  $('#username').value = a.username;
  $('#vpnProvider').value = a.vpn.provider; $('#vpnCountry').value = a.vpn.countries;
  show(0);
}

function answers() {
  const services = {};
  document.querySelectorAll('[data-svc]').forEach(i => { services[i.dataset.svc] = i.checked; });
  return {
    services, mediaDir: $('#mediaDir').value.trim(), timezone: $('#timezone').value.trim(),
    username: $('#username').value.trim(), password: $('#password').value,
    vpn: { enabled: $('#vpnOn').checked, provider: $('#vpnProvider').value.trim(), privateKey: $('#vpnKey').value.trim(), addresses: $('#vpnAddr').value.trim(), countries: $('#vpnCountry').value.trim() },
  };
}

function check(s) {
  const a = answers();
  if (s === 1 && !(a.mediaDir.startsWith('/') || /^[A-Za-z]:[\\/]/.test(a.mediaDir))) return D.env.os === 'windows' ? 'Ange mediamappen som en hel sökväg, t.ex. D:\\Media' : 'Ange mediamappen som en hel sökväg, t.ex. /srv/media';
  if (s === 2) {
    if (a.username.length < 2) return 'Ange ett användarnamn';
    if (a.password.length < 8) return 'Lösenordet måste vara minst 8 tecken';
    if (a.password !== $('#password2').value) return 'Lösenorden är inte lika';
    if (a.vpn.enabled && (!a.vpn.privateKey || !a.vpn.addresses)) return 'VPN: fyll i nyckel och adress';
  }
  return null;
}

function show(s) {
  step = s;
  document.querySelectorAll('[data-step]').forEach(el => { el.hidden = Number(el.dataset.step) !== s; });
  document.querySelectorAll('#steps li').forEach(li => { li.classList.toggle('on', Number(li.dataset.s) === s); li.classList.toggle('done', Number(li.dataset.s) < s); });
  $('#back').hidden = s === 0 || s === 4;
  $('#next').hidden = s === 4;
  $('#next').textContent = s === 3 ? 'Installera' : 'Nästa →';
  if (s === 3) review();
}

function review() {
  const a = answers();
  const svc = Object.entries(D.services).filter(([id, s]) => s.required || a.services[id]).map(([, s]) => s.name);
  $('#review').innerHTML = `
    <div><span>Tjänster</span><b>${svc.map(esc).join(', ')}</b></div>
    <div><span>Installationsmapp</span><b>${esc(D.answers.hostDir || D.answers.installDir)}</b></div>
    <div><span>Mediamapp</span><b>${esc(a.mediaDir)}</b></div>
    <div><span>Konto</span><b>${esc(a.username)}</b></div>
    <div><span>VPN</span><b>${a.vpn.enabled ? esc(a.vpn.provider) + ' (' + esc(a.vpn.countries) + ')' : 'Nej'}</b></div>
    <div><span>Hårdvaruacceleration</span><b>${D.env.dri ? 'Ja' : 'Nej'}</b></div>`;
  $('#errors').textContent = '';
}

$('#next').addEventListener('click', async () => {
  const err = check(step);
  if (err) return alert(err);
  if (step < 3) return show(step + 1);
  const r = await fetch('/api/install', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(answers()) });
  if (!r.ok) { const j = await r.json(); $('#errors').innerHTML = (j.errors || [j.error]).map(e => `<div>✗ ${esc(e)}</div>`).join(''); return; }
  show(4); follow();
});
$('#back').addEventListener('click', () => show(step - 1));

function follow() {
  const total = 9; let n = 0; let current = null;
  const es = new EventSource('/api/events');
  es.onmessage = ev => {
    const e = JSON.parse(ev.data);
    if (e.type === 'cmd') { const p = $('#rawLog'); p.textContent += e.msg + '\n'; p.scrollTop = p.scrollHeight; return; }
    if (e.type === 'step') {
      if (current) current.classList.add('ok');
      current = document.createElement('li'); current.textContent = e.msg; current.className = 'run';
      $('#stepsLog').appendChild(current); n++; $('#bar').style.width = Math.min(95, n / total * 100) + '%';
    }
    if (e.type === 'ok' && current) { current.className = 'ok'; }
    if (e.type === 'warn') { const li = document.createElement('li'); li.className = 'warn'; li.textContent = e.msg; $('#stepsLog').appendChild(li); }
    if (e.type === 'error') { es.close(); $('#runTitle').textContent = 'Något gick fel'; if (current) current.className = 'bad'; const li = document.createElement('li'); li.className = 'bad'; li.textContent = e.msg; $('#stepsLog').appendChild(li); }
    if (e.type === 'done') {
      es.close(); if (current && current.className === 'run') current.className = 'ok';
      const r = JSON.parse(e.msg); $('#bar').style.width = '100%'; $('#runTitle').textContent = 'Klart! 🎉';
      const url = id => `http://${r.host}:${r.ports[id]}`;
      $('#done').hidden = false;
      $('#done').innerHTML = `
        <a class="btn primary big" href="${url('rularr')}" target="_blank" rel="noopener">Öppna Rularr →</a>
        <p class="muted">Logga in med ditt konto. Som administratör hittar du alla inställningar under ⚙︎.</p>
        <div class="links">${Object.keys(r.ports).filter(id => !['rularr', 'flaresolverr'].includes(id)).map(id => `<a href="${url(id)}" target="_blank" rel="noopener">${esc(D.services[id].name)}</a>`).join('')}</div>
        ${r.qbitPassword ? `<div class="note"><b>qBittorrent</b> har fått ett eget lösenord eftersom ditt innehåller tecken som Radarr och Sonarr inte klarar: <code>${esc(r.qbitPassword)}</code> (står också i .env).</div>` : ''}
        ${r.manual.length ? `<div class="note warn"><b>Gör detta för hand:</b><ul>${r.manual.map(m => `<li>${esc(m)}</li>`).join('')}</ul></div>` : ''}
        <div class="note"><b>Nästa steg:</b> lägg till indexerare (sökkällor) i <a href="${url('prowlarr')}" target="_blank" rel="noopener">Prowlarr</a> – de synkas automatiskt till Radarr och Sonarr. Sedan kan du börja beställa i Rularr.</div>`;
    }
  };
}
init();
