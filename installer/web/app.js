'use strict';
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
let D, step = 0;
let IDX = [];                 // private indexers from Prowlarr's definitions (indexers.json)
const privIdx = [];           // [{ name, fields: { name: value } }]
const LAST = 6, REVIEW = 5, FRIENDS = 4, INDEXERS = 3;
const friendCodes = () => ($('#friendCodes').value || '').split(/\s+/).map(s => s.trim()).filter(s => s.startsWith('rularr1:'));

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
  $('#pubIdx').checked = a.indexers ? a.indexers.public !== false : true;
  $('#pubNames').textContent = (D.publicIndexers || []).join(', ');
  fetch('/indexers.json').then(r => r.json()).then(list => {
    IDX = list;
    $('#idxNames').innerHTML = list.map(i => `<option value="${esc(i.name)}">`).join('');
  }).catch(() => {});
  show(0);
}

function answers() {
  const services = {};
  document.querySelectorAll('[data-svc]').forEach(i => { services[i.dataset.svc] = i.checked; });
  return {
    services, mediaDir: $('#mediaDir').value.trim(), timezone: $('#timezone').value.trim(),
    username: $('#username').value.trim(), password: $('#password').value,
    vpn: { enabled: $('#vpnOn').checked, provider: $('#vpnProvider').value.trim(), privateKey: $('#vpnKey').value.trim(), addresses: $('#vpnAddr').value.trim(), countries: $('#vpnCountry').value.trim() },
    lang: window.LANG || 'sv', region: (/[-_]([A-Za-z]{2})$/.exec(navigator.language || '') || [])[1] || (window.LANG === 'en' ? 'US' : 'SE'),
    friends: friendCodes(),
    indexers: { public: $('#pubIdx').checked, private: privIdx.map(p => ({ name: p.name, fields: { ...p.fields } })) },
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
  if (s === FRIENDS && ($('#friendCodes').value || '').trim() && !friendCodes().length) return 'Det där ser inte ut som en Rularr-inbjudan – den börjar med rularr1:';
  if (s === INDEXERS) {
    const empty = privIdx.find(p => !Object.values(p.fields).some(v => String(v).trim()));
    if (empty) return `${empty.name}: fyll i dina uppgifter, eller ta bort den`;
  }
  return null;
}

function show(s) {
  step = s;
  document.querySelectorAll('[data-step]').forEach(el => { el.hidden = Number(el.dataset.step) !== s; });
  document.querySelectorAll('#steps li').forEach(li => { li.classList.toggle('on', Number(li.dataset.s) === s); li.classList.toggle('done', Number(li.dataset.s) < s); });
  $('#back').hidden = s === 0 || s === LAST;
  $('#next').hidden = s === LAST;
  $('#next').textContent = s === REVIEW ? 'Installera' : 'Nästa →';
  if (s === REVIEW) review();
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
    ${a.services.prowlarr ? `<div><span>Sökkällor</span><b>${esc([a.indexers.public ? (window.T || String)('Öppna') : '', ...a.indexers.private.map(p => p.name)].filter(Boolean).join(', ') || 'Inga – läggs till senare i Prowlarr')}</b></div>` : ''}
    <div><span>Vänners bibliotek</span><b>${a.friends.length ? a.friends.length + ' ' + (a.friends.length === 1 ? 'inbjudan' : 'inbjudningar') : 'Nej'}</b></div>
    <div><span>Hårdvaruacceleration</span><b>${D.env.dri ? 'Ja' : 'Nej'}</b></div>`;
  $('#errors').textContent = '';
}

$('#next').addEventListener('click', async () => {
  const err = check(step);
  if (err) return alert(err);
  const prowlarrOn = () => { const i = document.querySelector('[data-svc="prowlarr"]'); return !i || i.checked; };
  if (step === INDEXERS - 1 && !prowlarrOn()) return show(FRIENDS);   // no indexers without Prowlarr
  if (step < REVIEW) return show(step + 1);
  const r = await fetch('/api/install', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(answers()) });
  if (!r.ok) { const j = await r.json(); $('#errors').innerHTML = (j.errors || [j.error]).map(e => `<div>✗ ${esc(e)}</div>`).join(''); return; }
  show(LAST); follow();
});
$('#back').addEventListener('click', () => {
  const i = document.querySelector('[data-svc="prowlarr"]');
  show(step === FRIENDS && i && !i.checked ? INDEXERS - 1 : step - 1);
});

// ---- private indexers
function renderPriv() {
  $('#idxPrivate').innerHTML = privIdx.map((p, i) => {
    const def = IDX.find(d => d.name === p.name) || { fields: [] };
    return `<div class="idx-item"><div class="idx-head"><b>${esc(p.name)}</b><button class="btn small" type="button" data-rm="${i}">Ta bort</button></div>
      ${def.fields.map(f => `<label>${esc(f.label)}${f.help ? `<small>${esc(f.help)}</small>` : ''}
        <input data-i="${i}" data-f="${esc(f.name)}" type="${f.type === 'password' ? 'password' : 'text'}" value="${esc(p.fields[f.name] || '')}" autocomplete="off"></label>`).join('')}</div>`;
  }).join('');
}
function addPriv() {
  const v = $('#idxSearch').value.trim();
  const def = IDX.find(d => d.name.toLowerCase() === v.toLowerCase()) || (IDX.filter(d => d.name.toLowerCase().startsWith(v.toLowerCase())).length === 1 ? IDX.find(d => d.name.toLowerCase().startsWith(v.toLowerCase())) : null);
  if (!def) return alert(v ? `Hittade ingen sökkälla som heter "${v}" – välj en i listan` : 'Skriv namnet på sökkällan');
  if (privIdx.some(p => p.name === def.name)) return;
  privIdx.push({ name: def.name, fields: Object.fromEntries(def.fields.map(f => [f.name, ''])) });
  $('#idxSearch').value = '';
  renderPriv();
  $(`#idxPrivate input[data-i="${privIdx.length - 1}"]`)?.focus();
}
$('#idxAdd').addEventListener('click', addPriv);
$('#idxSearch').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); addPriv(); } });
$('#idxPrivate').addEventListener('input', e => { const t = e.target; if (t.dataset.f) privIdx[Number(t.dataset.i)].fields[t.dataset.f] = t.value; });
$('#idxPrivate').addEventListener('click', e => { const b = e.target.closest('[data-rm]'); if (b) { privIdx.splice(Number(b.dataset.rm), 1); renderPriv(); } });

function follow() {
  const total = 11; let n = 0; let current = null;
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
        <div class="note"><b>Nästa steg:</b> öppna Rularr och börja beställa filmer och serier. Fler sökkällor lägger du till under ⚙︎ → Prowlarr.</div>`;
    }
  };
}
init();
