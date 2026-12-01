'use strict';
/* Rularr – administration (Jellyfin administrators only). Uses helpers from app.js. */

const ADM = { tab: 'overview', cfg: null };
const svc = (id, path, opts = {}) => api(`/api/admin/svc/${id}${path}`, opts);
async function svcForm(id, path, form) {
  const r = await fetch(`/api/admin/svc/${id}${path}`, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(form) });
  if (!r.ok) throw new Error(`HTTP ${r.status}: ${(await r.text()).slice(0, 120)}`);
}
const humanize = k => String(k).replace(/_/g, ' ').replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/^./, c => c.toUpperCase());

// ---------------------------------------------------------------- generic form for JSON settings
// Builds fields automatically (on/off, numbers, text, lists, nested objects). `featured` are shown first with
// friendly labels; the rest is under "All settings" with a search field. `readonly` protects fields
// that could lock Rularr out (ports, authentication, paths).
function jsonForm(obj, { featured = {}, readonly = null, hide = ['id'] } = {}) {
  const ro = k => (readonly instanceof RegExp ? readonly.test(k) : false);
  const root = document.createElement('div');
  root.className = 'jf-form';
  const readers = [];

  function field(key, val, label, path) {
    const wrap = document.createElement('label');
    wrap.className = 'fld';
    wrap.dataset.search = (key + ' ' + label).toLowerCase();
    const lock = ro(key);
    const name = `<span class="fld-name">${esc(label)}${lock ? ' <span class="lock" title="Skyddad – ändras i tjänstens eget gränssnitt">🔒</span>' : ''}<small>${esc(key)}</small></span>`;
    let input, get;
    if (typeof val === 'boolean') {
      wrap.classList.add('fld-bool');
      wrap.innerHTML = name + `<input type="checkbox" class="switch" ${val ? 'checked' : ''} ${lock ? 'disabled' : ''}>`;
      input = wrap.querySelector('input'); get = () => input.checked;
    } else if (typeof val === 'number') {
      wrap.innerHTML = name + `<input type="number" step="any" value="${val}" ${lock ? 'disabled' : ''}>`;
      input = wrap.querySelector('input'); get = () => (input.value === '' ? val : Number(input.value));
    } else if (Array.isArray(val) && val.every(x => typeof x !== 'object' || x === null)) {
      wrap.innerHTML = name + `<input type="text" value="${esc(val.join(', '))}" placeholder="kommaseparerat" ${lock ? 'disabled' : ''}>`;
      input = wrap.querySelector('input');
      const nums = val.length && val.every(x => typeof x === 'number');
      get = () => input.value.split(',').map(x => x.trim()).filter(Boolean).map(x => (nums ? Number(x) : x));
    } else if (val !== null && typeof val === 'object') {
      wrap.classList.add('fld-json');
      wrap.innerHTML = name + `<textarea rows="4" spellcheck="false" ${lock ? 'disabled' : ''}>${esc(JSON.stringify(val, null, 2))}</textarea>`;
      input = wrap.querySelector('textarea');
      get = () => { try { return JSON.parse(input.value); } catch { throw new Error(`Ogiltig JSON i "${label}"`); } };
    } else {
      const s = val ?? '';
      const long = String(s).length > 70;
      wrap.innerHTML = name + (long ? `<textarea rows="3" ${lock ? 'disabled' : ''}>${esc(s)}</textarea>` : `<input type="text" value="${esc(s)}" ${lock ? 'disabled' : ''}>`);
      input = wrap.querySelector('input,textarea');
      get = () => (val === null && input.value === '' ? null : input.value);
    }
    readers.push({ path, get, original: val, input });
    return wrap;
  }

  const featKeys = Object.keys(featured).filter(k => k in obj);
  if (featKeys.length) {
    const box = document.createElement('div');
    box.className = 'fld-group featured';
    featKeys.forEach(k => box.appendChild(field(k, obj[k], featured[k], [k])));
    root.appendChild(box);
  }
  const rest = Object.keys(obj).filter(k => !hide.includes(k) && !(k in featured));
  if (rest.length) {
    const det = document.createElement('details');
    det.className = 'all-settings';
    det.innerHTML = `<summary>Alla inställningar <span class="muted">(${rest.length})</span></summary><input type="search" class="fld-search" placeholder="Sök inställning…">`;
    const box = document.createElement('div');
    box.className = 'fld-group';
    rest.forEach(k => box.appendChild(field(k, obj[k], humanize(k), [k])));
    det.appendChild(box);
    det.querySelector('.fld-search').addEventListener('input', e => {
      const q = e.target.value.toLowerCase();
      box.querySelectorAll('.fld').forEach(f => { f.hidden = q && !f.dataset.search.includes(q); });
    });
    root.appendChild(det);
  }
  return {
    el: root,
    // the whole object with the changes, and only the changed fields
    read() {
      const out = JSON.parse(JSON.stringify(obj));
      const changed = {};
      for (const r of readers) {
        if (r.input.disabled) continue;
        const v = r.get();
        if (JSON.stringify(v) !== JSON.stringify(r.original)) { out[r.path[0]] = v; changed[r.path[0]] = v; }
      }
      return { full: out, changed };
    },
  };
}

// A settings resource: load → form → save
async function resourceCard(container, { title, desc, load, save, featured, readonly, hide }) {
  const card = document.createElement('section');
  card.className = 'adm-card';
  card.innerHTML = `<div class="adm-card-head"><h3>${esc(title)}</h3>${desc ? `<p class="muted">${esc(desc)}</p>` : ''}</div><div class="adm-card-body"><div class="spinner sm"></div></div>`;
  container.appendChild(card);
  const body = card.querySelector('.adm-card-body');
  try {
    const obj = await load();
    const form = jsonForm(obj, { featured, readonly, hide });
    body.innerHTML = '';
    body.appendChild(form.el);
    const bar = document.createElement('div');
    bar.className = 'adm-actions';
    bar.innerHTML = '<button class="btn btn-primary">Spara</button><span class="muted small save-msg"></span>';
    body.appendChild(bar);
    bar.querySelector('button').addEventListener('click', async e => {
      const btn = e.currentTarget; const msg = bar.querySelector('.save-msg');
      let data;
      try { data = form.read(); } catch (err) { msg.textContent = err.message; return; }
      if (!Object.keys(data.changed).length) { msg.textContent = 'Inget ändrat'; return; }
      btn.disabled = true; msg.textContent = 'Sparar…';
      try {
        await save(data.full, data.changed);
        msg.textContent = `✓ Sparat (${Object.keys(data.changed).length} ändring${Object.keys(data.changed).length > 1 ? 'ar' : ''})`;
        Object.assign(obj, data.full);
      } catch (err) { msg.textContent = 'Fel: ' + err.message; }
      btn.disabled = false;
    });
  } catch (e) {
    body.innerHTML = `<div class="empty">Kunde inte hämta: ${esc(e.message)}</div>`;
  }
  return card;
}

// ---------------------------------------------------------------- ram
function openAdmin(tab) {
  if (!state.me.isAdmin) return;
  ADM.tab = tab || ADM.tab;
  const el = $('#admin');
  el.hidden = false;
  document.body.style.overflow = 'hidden';
  pushOverlay('admin', () => { el.hidden = true; if ($('#modal').hidden && $('#player').hidden) document.body.style.overflow = ''; });
  renderAdminNav(); loadPluginTabs();
  showAdminTab(ADM.tab);
}
const ADMIN_TABS = [
  ['overview', 'Översikt', '◎'], ['users', 'Användare', '👥'], ['sharing', 'Delning', '🤝'], ['connections', 'Anslutningar', '🔌'], ['plugins', 'Tillägg', '🧩'],
  ['jellyfin', 'Jellyfin', '▶'], ['seerr', 'Seerr', '★'], ['radarr', 'Radarr', '🎬'], ['sonarr', 'Sonarr', '📺'],
  ['prowlarr', 'Prowlarr', '🔎'], ['bazarr', 'Bazarr', '💬'], ['qbittorrent', 'qBittorrent', '⇣'],
];
// installed plugins get their own tab (settings, status, update …) – filled in when the plugin list is loaded
let PLUGIN_TABS = [];
async function loadPluginTabs() {
  try {
    const d = await api('/api/admin/plugins');
    PLUGIN_TABS = d.plugins.filter(p => p.installed).map(p => [`plugin:${p.id}`, p.name, p.icon]);
  } catch { PLUGIN_TABS = []; }
  renderAdminNav();
}
function renderAdminNav() {
  const deluge = state.me && state.me.features && state.me.features.downloadClient === 'deluge';
  $('#adminNav').innerHTML = [...ADMIN_TABS, ...PLUGIN_TABS].filter(([id]) => !(deluge && id === 'qbittorrent')).map(([id, name, ico]) => `<button data-tab="${id}" class="${id === ADM.tab ? 'on' : ''}"><span class="ico">${ico}</span>${name}</button>`).join('');
}
$('#adminNav').addEventListener('click', e => { const b = e.target.closest('[data-tab]'); if (b) showAdminTab(b.dataset.tab); });
$('#adminClose').addEventListener('click', closeTop);

async function showAdminTab(id) {
  ADM.tab = id;
  $$('#adminNav button').forEach(b => b.classList.toggle('on', b.dataset.tab === id));
  const c = $('#adminBody');
  c.innerHTML = '';
  c.scrollTop = 0;
  const t = [...ADMIN_TABS, ...PLUGIN_TABS].find(x => x[0] === id);
  c.insertAdjacentHTML('beforeend', `<h2 class="adm-title">${t ? t[1] : ''}</h2>`);
  try { await (ADMIN_VIEWS[id] || (id.startsWith('plugin:') ? c2 => pluginView(c2, id.slice(7)) : () => {}))(c); } catch (e) { c.insertAdjacentHTML('beforeend', `<div class="empty">Fel: ${esc(e.message)}</div>`); }
}

// ---------------------------------------------------------------- vyer
const ARR_RES = {
  mediamanagement: ['Mediahantering', 'Import, mappar, papperskorg, behörigheter'],
  naming: ['Namngivning', 'Hur filer och mappar döps'],
  indexer: ['Indexering', 'RSS-intervall, minsta ålder, max storlek'],
  downloadclient: ['Nedladdningar', 'Hantering av färdiga och misslyckade nedladdningar'],
  ui: ['Gränssnitt', 'Datumformat och visning'],
};
const ACTIONS = {
  jellyfin: [['Skanna bibliotek', () => svc('jellyfin', '/Library/Refresh', { method: 'POST' })]],
  radarr: [['Sök saknade filmer', () => svc('radarr', '/command', { method: 'POST', body: { name: 'MissingMoviesSearch' } })], ['RSS-synk', () => svc('radarr', '/command', { method: 'POST', body: { name: 'RssSync' } })]],
  sonarr: [['Sök saknade avsnitt', () => svc('sonarr', '/command', { method: 'POST', body: { name: 'MissingEpisodeSearch' } })], ['RSS-synk', () => svc('sonarr', '/command', { method: 'POST', body: { name: 'RssSync' } })]],
  prowlarr: [['Testa alla indexerare', () => svc('prowlarr', '/indexer/testall', { method: 'POST' })]],
  bazarr: [['Sök saknade undertexter', async () => {
    await svc('bazarr', '/system/tasks?taskid=wanted_search_missing_subtitles_movies', { method: 'POST' });
    await svc('bazarr', '/system/tasks?taskid=wanted_search_missing_subtitles_series', { method: 'POST' });
  }]],
  qbittorrent: [['Växla begränsad hastighet', () => svcForm('qbittorrent', '/transfer/toggleSpeedLimitsMode', {})]],
};
function actionButtons(id) {
  return (ACTIONS[id] || []).map(([label], i) => `<button class="btn" data-act="${id}:${i}">${esc(label)}</button>`).join('');
}
document.addEventListener('click', async e => {
  const b = e.target.closest('#admin [data-act]'); if (!b) return;
  const [id, i] = b.dataset.act.split(':');
  b.disabled = true;
  try { await ACTIONS[id][i][1](); toast(`${ACTIONS[id][i][0]}: startat`); } catch (err) { toast(err.message, true); }
  b.disabled = false;
});

const ADMIN_VIEWS = {
  // ---------------- sharing libraries with friends (fed.js) ----------------
  async sharing(c) {
    let S;
    try { S = await api('/api/fed/admin/state'); }
    catch (e) { c.insertAdjacentHTML('beforeend', `<div class="empty">${esc(e.message)}</div>`); return; }
    const libName = id => (S.libraries.find(l => l.Id === id) || {}).Name || '?';
    const libChecks = (sel, name) => S.libraries.map(l => `<label class="chk"><input type="checkbox" name="${name}" value="${esc(l.Id)}" ${sel.includes(l.Id) ? 'checked' : ''}> ${esc(l.Name)}</label>`).join('');
    const n = S.network, u = n.upnp || {};
    const lanHost = (() => { const x = S.me.urls.find(v => /\/\/(10\.|192\.168\.|172\.)/.test(v)); return x ? new URL(x).hostname : ''; })();
    let netHtml;
    if (n.publicHost) netHtml = `<div class="net ok">✓ Din domän <b>${esc(n.publicHost)}</b> används – porten ${n.port} antas vara öppen i routern.</div>`;
    else if (u.cgnat && !(S.me.mesh || []).length && !S.me.ownUrls) netHtml = `<div class="net bad">✗ Din internetleverantör delar din IP-adress med andra (CGNAT), så ingen kan nå din server direkt utifrån. Du kan ändå se det dina vänner delar med dig. För att dela själv: gå med i samma VPN-nät som vännen (NetBird, Tailscale, ZeroTier – Rularr hittar adressen själv), eller lägg en tunnel framför Rularr (t.ex. Cloudflare Tunnel) och skriv dess adress under <b>Egna adresser</b> nedan.</div>`;
    else if (u.cgnat) netHtml = `<div class="net ok">✓ Din internetleverantör delar din IP-adress (CGNAT), men dina vänner når dig via ${(S.me.mesh || []).length ? 'VPN-nätet' : 'dina egna adresser'}.</div>`;
    else if (u.mapped) netHtml = `<div class="net ok">✓ Porten ${u.externalPort || n.port} öppnades automatiskt i routern (${esc(u.router)}, ${esc(u.method)}). Din publika adress är ${esc(n.externalIp)}.</div>`;
    else if (u.router) netHtml = `<div class="net warn">Routern ${esc(u.router)} (${esc(u.method)}) hittades${n.externalIp ? `, publik adress ${esc(n.externalIp)}` : ''}. Porten öppnas automatiskt när du skapat en inbjudan${u.error ? ` (senast: ${esc(u.error)})` : ''}. Fungerar det inte: öppna port <b>${n.port}</b> (TCP) i routern till <b>${esc(lanHost || 'den här datorn')}</b>.</div>`;
    else netHtml = `<div class="net warn">Ingen router med automatisk portöppning (UPnP/NAT-PMP) hittades. För att dina vänner ska nå dig: öppna port <b>${n.port}</b> (TCP) i routern till <b>${esc(lanHost || 'den här datorn')}</b>.${n.seenIp || n.externalIp ? ` Din publika adress är ${esc(n.externalIp || n.seenIp)}.` : ''}</div>`;
    c.insertAdjacentHTML('beforeend', `
      <section class="adm-card"><div class="adm-card-head"><h3>Din server</h3><p class="muted">Dela bibliotek med vänner som också har Rularr. De ser bara det du väljer, med egna konton och egen tittarhistorik hos dig, och strömmen krypteras hela vägen.</p></div>
        <div class="adm-card-body">
          <label class="fld"><span class="fld-name">Namn som vännerna ser</span><span class="row-inline"><input id="fedName" value="${esc(S.me.name)}"><button class="btn" id="fedNameSave">Spara</button></span></label>
          ${netHtml}
          ${(S.me.mesh || []).length ? `<div class="net ok">✓ VPN-nät hittat (NetBird/Tailscale/ZeroTier/WireGuard): ${S.me.mesh.map(esc).join(', ')} – vänner i samma nät når dig där.</div>` : ''}
          <label class="fld"><span class="fld-name">Egna adresser</span>
            <span class="row-inline"><input id="fedUrls" value="${esc(S.me.ownUrls || '')}" placeholder="https://rularr.min.domän, https://100.64.0.5:8585" spellcheck="false"><button class="btn" id="fedUrlsSave">Spara</button></span>
            <span class="muted small">Om Rularr nås via en tunnel eller omvänd proxy (Cloudflare Tunnel, Caddy, nginx) eller en VPN-adress som inte hittas själv. Flera med kommatecken.</span></label>
          <div class="muted small">Adresser i inbjudningar: ${S.me.urls.map(esc).join(', ') || '–'}</div>
        </div></section>
      <section class="adm-card"><div class="adm-card-head"><h3>Bjud in en vän</h3><p class="muted">Välj vad som ska delas. Inbjudan gäller i 7 dagar och kan bara användas en gång.</p></div>
        <div class="adm-card-body">
          <label class="fld"><span class="fld-name">Vem?</span><input id="invLabel" placeholder="t.ex. Anna"></label>
          <div class="fld"><span class="fld-name">Bibliotek att dela</span><div class="checks">${libChecks([], 'invLib')}</div></div>
          <label class="chk"><input type="checkbox" id="invTranscode" checked> Får koda om (behövs för lägre kvalitet när nätet är långsamt)</label>
          <div class="adm-actions"><button class="btn btn-primary" id="invCreate">Skapa inbjudan</button></div>
          <div id="invOut"></div>
          ${S.invites.length ? `<h4>Aktiva inbjudningar</h4>${S.invites.map(i => `<div class="list-row"><b>${esc(i.label || 'Inbjudan')}</b><span class="muted small">${esc(i.libraries.map(libName).join(', '))} · gäller till ${new Date(i.expires).toLocaleDateString(LOCALE)}</span><button class="btn ghost sm" data-inv-del="${esc(i.id)}">Återkalla</button></div>`).join('')}` : ''}
        </div></section>
      <section class="adm-card"><div class="adm-card-head"><h3>Gå med i en väns delning</h3><p class="muted">Klistra in inbjudan du fått.</p></div>
        <div class="adm-card-body">
          <textarea id="joinCode" rows="3" placeholder="rularr1:…" spellcheck="false"></textarea>
          <div class="adm-actions"><button class="btn btn-primary" id="joinBtn">Anslut</button><span class="small" id="joinMsg"></span></div>
        </div></section>
      <section class="adm-card"><div class="adm-card-head"><h3>Vänner</h3></div>
        <div class="adm-card-body" id="peerList">${S.peers.length ? '' : '<div class="empty">Inga vänner anslutna än.</div>'}</div></section>`);

    $('#fedUrlsSave')?.addEventListener('click', async () => {
      const v = $('#fedUrls').value.split(/[\s,]+/).filter(Boolean).join(', ');
      try { await api('/api/admin/config', { method: 'PUT', body: { general: { fedUrl: v } } }); toast('Sparat – vännerna får de nya adresserna'); showAdminTab('sharing'); }
      catch (e) { toast(e.message, true); }
    });
    $('#fedNameSave').addEventListener('click', async () => { try { await api('/api/fed/admin/name', { method: 'PUT', body: { name: $('#fedName').value } }); toast('Sparat'); } catch (e) { toast(e.message, true); } });
    $('#invCreate').addEventListener('click', async e => {
      const libs = $$('input[name="invLib"]:checked').map(i => i.value);
      if (!libs.length) return toast('Välj minst ett bibliotek', true);
      e.target.disabled = true;
      try {
        const r = await api('/api/fed/admin/invite', { method: 'POST', body: { label: $('#invLabel').value, libraries: libs, allowTranscode: $('#invTranscode').checked } });
        $('#invOut').innerHTML = `<div class="invite"><textarea readonly rows="3" id="invCode" spellcheck="false">${esc(r.code)}</textarea>
          <div class="adm-actions"><button class="btn" id="invCopy">Kopiera</button>${navigator.share ? '<button class="btn" id="invShare">Dela…</button>' : ''}
          <span class="muted small">Skicka koden till din vän – hen klistrar in den under Inställningar → Delning i sin Rularr.</span></div></div>`;
        $('#invCopy').addEventListener('click', async () => { try { await navigator.clipboard.writeText(r.code); toast('Kopierad'); } catch { $('#invCode').select(); document.execCommand('copy'); toast('Kopierad'); } });
        $('#invShare')?.addEventListener('click', () => navigator.share({ title: 'Rularr', text: r.code }).catch(() => {}));
      } catch (err) { toast(err.message, true); }
      e.target.disabled = false;
    });
    c.addEventListener('click', async e => {
      const d = e.target.closest('[data-inv-del]');
      if (d) { await api(`/api/fed/admin/invite/${d.dataset.invDel}`, { method: 'DELETE' }).catch(() => {}); showAdminTab('sharing'); }
    });
    $('#joinBtn').addEventListener('click', async e => {
      e.target.disabled = true; $('#joinMsg').textContent = 'Ansluter…';
      try {
        const p = await api('/api/fed/admin/join', { method: 'POST', body: { code: $('#joinCode').value } });
        toast(`Ansluten till ${p.name}`);
        showAdminTab('sharing');
      } catch (err) { $('#joinMsg').textContent = '✗ ' + err.message; }
      e.target.disabled = false;
    });

    const list = $('#peerList');
    for (const p of S.peers) {
      const share = p.share || { libraries: [], allowTranscode: true };
      const ok = p.lastSeen && !p.lastError;
      const card = document.createElement('div');
      card.className = 'peer-card';
      card.innerHTML = `<div class="peer-head"><span class="peer-dot ${ok ? 'ok' : ''}"></span><b>${esc(p.name)}</b>${p.label && p.label !== p.name ? `<span class="muted small">(${esc(p.label)})</span>` : ''}
          <span class="muted small">${p.lastError ? '✗ ' + esc(p.lastError) : p.lastSeen ? 'senast kontakt ' + relTime(p.lastSeen) : ''}</span></div>
        <div class="muted small">Delar med dig: ${p.remote && p.remote.libraries.length ? esc(p.remote.libraries.map(l => l.Name).join(', ')) : 'inget'}</div>
        <div class="fld"><span class="fld-name">Du delar med ${esc(p.name)}</span><div class="checks">${libChecks(share.libraries, 'share-' + p.id)}</div></div>
        <label class="chk"><input type="checkbox" data-tr ${share.allowTranscode !== false ? 'checked' : ''}> Får koda om</label>
        ${p.viewers.length ? `<div class="muted small">Tittar hos dig: ${esc(p.viewers.join(', '))}</div>` : ''}
        <div class="adm-actions"><button class="btn btn-primary" data-save>Spara delning</button><button class="btn ghost" data-refresh>Uppdatera</button><button class="btn ghost btn-danger" data-remove>Ta bort</button><span class="small" data-msg></span></div>`;
      list.appendChild(card);
      card.querySelector('[data-save]').addEventListener('click', async () => {
        const libs = [...card.querySelectorAll(`input[name="share-${CSS.escape(p.id)}"]:checked`)].map(i => i.value);
        try {
          const r = await api(`/api/fed/admin/peer/${p.id}/share`, { method: 'PUT', body: { libraries: libs, allowTranscode: card.querySelector('[data-tr]').checked } });
          card.querySelector('[data-msg]').textContent = r.warning ? '⚠ ' + r.warning : '✓ Sparat';
        } catch (err) { toast(err.message, true); }
      });
      card.querySelector('[data-refresh]').addEventListener('click', async () => { try { await api(`/api/fed/admin/peer/${p.id}/refresh`, { method: 'POST' }); showAdminTab('sharing'); } catch (err) { toast(err.message, true); } });
      card.querySelector('[data-remove]').addEventListener('click', async () => {
        if (!confirm(`Sluta dela med ${p.name}? Ni ser inte längre varandras bibliotek.`)) return;
        try { await api(`/api/fed/admin/peer/${p.id}`, { method: 'DELETE' }); showAdminTab('sharing'); } catch (err) { toast(err.message, true); }
      });
    }
  },

  async overview(c) {
    const grid = document.createElement('div');
    grid.className = 'svc-grid';
    c.appendChild(grid);
    grid.innerHTML = '<div class="spinner sm"></div>';
    const [st, cfg] = await Promise.all([api('/api/admin/status'), api('/api/admin/config')]);
    ADM.cfg = cfg;
    grid.innerHTML = Object.entries(cfg.services).filter(([id]) => id !== 'homeassistant' || cfg.services[id].enabled).map(([id, s]) => {
      const r = st[id];
      const state = !s.enabled ? ['off', 'Avstängd'] : !r ? ['off', '–'] : r.ok ? ['ok', `v${String(r.version).replace(/^v/, '')} · ${r.ms} ms`] : ['bad', r.error];
      return `<div class="svc-card ${state[0]}">
        <div class="svc-top"><span class="dot ${state[0] === 'ok' ? 'ok' : state[0] === 'bad' ? 'bad' : ''}"></span><b>${esc(s.name)}</b></div>
        <div class="muted small">${esc(state[1])}</div>
        <div class="svc-actions">${s.enabled && r && r.ok ? actionButtons(id) : ''}${ADMIN_VIEWS[id] ? `<button class="btn ghost" data-goto="${id}">Inställningar →</button>` : ''}</div>
      </div>`;
    }).join('');
    grid.addEventListener('click', e => { const g = e.target.closest('[data-goto]'); if (g) showAdminTab(g.dataset.goto); });
    // subtitle preparation
    const sp = await api('/api/admin/subprep').catch(() => null);
    if (sp && sp.total) {
      const pct = Math.round(sp.done / sp.total * 100);
      c.insertAdjacentHTML('beforeend', `<section class="adm-card" style="margin-top:14px"><div class="adm-card-head"><h3>Undertexter förberedda</h3>
        <p class="muted">Inbäddade undertexter plockas ut i förväg så att de finns direkt när någon spelar – stora filer tar annars flera minuter första gången.</p></div>
        <div class="bar ok" style="margin:12px 0 6px"><i style="width:${pct}%"></i></div>
        <div class="muted small">${sp.done} av ${sp.total} titlar klara (${pct} %)${sp.current ? ` · arbetar med ${esc(sp.current)}` : ''}${sp.paused ? ' · pausad medan någon tittar' : ''}</div></section>`);
    }
  },

  async connections(c) {
    const cfg = ADM.cfg = await api('/api/admin/config');
    const top = document.createElement('div');
    top.className = 'adm-actions';
    top.innerHTML = `<button class="btn" id="admDetect">🔍 Hitta tjänster automatiskt</button><span class="muted small">${cfg.arrConfigMounted ? 'API-nycklar läses automatiskt från monterade konfigmappar.' : 'Tips: montera arr-tjänsternas konfigmappar på /arr-config så hittas API-nycklarna automatiskt.'}</span>`;
    c.appendChild(top);
    top.querySelector('#admDetect').addEventListener('click', async e => {
      e.target.disabled = true;
      try {
        const r = await api('/api/admin/autodetect', { method: 'POST' });
        const n = Object.values(r.found).filter(x => x.ok && !x.kept).length;
        toast(n ? `Hittade ${n} tjänst${n > 1 ? 'er' : ''}` : 'Inga nya tjänster hittades');
        showAdminTab('connections');
      } catch (err) { toast(err.message, true); e.target.disabled = false; }
    });
    const FIELD = { url: 'Adress', apiKey: 'API-nyckel', username: 'Användarnamn', password: 'Lösenord', token: 'Token' };
    for (const [id, s] of Object.entries(cfg.services)) {
      const card = document.createElement('section');
      card.className = 'adm-card conn';
      card.innerHTML = `<div class="adm-card-head row-between"><h3>${esc(s.name)}</h3>${s.required ? '' : `<label class="fld-bool inline"><span>På</span><input type="checkbox" class="switch" data-en ${s.enabled ? 'checked' : ''}></label>`}</div>
        <div class="fld-group">${Object.entries(s.fields).map(([f, v]) => `<label class="fld"><span class="fld-name">${FIELD[f] || f}${v.source ? `<small>${esc(v.source)}</small>` : ''}</span>
          ${v.secret ? `<input type="password" data-f="${f}" placeholder="${v.set ? '•••••• (satt)' : 'saknas'}" autocomplete="new-password">` : `<input type="text" data-f="${f}" value="${esc(v.value || '')}">`}</label>`).join('')}</div>
        <div class="adm-actions"><button class="btn" data-test>Testa</button><button class="btn btn-primary" data-save>Spara</button><span class="muted small conn-msg"></span></div>`;
      c.appendChild(card);
      const vals = () => Object.fromEntries([...card.querySelectorAll('[data-f]')].filter(i => i.value !== '').map(i => [i.dataset.f, i.value]));
      card.querySelector('[data-test]').addEventListener('click', async () => {
        const m = card.querySelector('.conn-msg'); m.textContent = 'Testar…';
        const r = await api(`/api/admin/test/${id}`, { method: 'POST', body: vals() }).catch(e => ({ ok: false, error: e.message }));
        m.textContent = r.ok ? `✓ Ansluten (v${String(r.version).replace(/^v/, '')}, ${r.ms} ms)` : `✗ ${r.error}`;
      });
      card.querySelector('[data-save]').addEventListener('click', async () => {
        const m = card.querySelector('.conn-msg');
        const patch = vals();
        const en = card.querySelector('[data-en]'); if (en) patch.enabled = en.checked;
        try { await api('/api/admin/config', { method: 'PUT', body: { services: { [id]: patch } } }); m.textContent = '✓ Sparat'; }
        catch (e) { m.textContent = 'Fel: ' + e.message; }
      });
    }
    // Rularr's own settings
    const g = document.createElement('section');
    g.className = 'adm-card';
    g.innerHTML = `<div class="adm-card-head"><h3>Rularr</h3></div><div class="fld-group">${Object.entries(cfg.general).map(([k, v]) => v.type === 'bool'
      ? `<label class="fld fld-bool"><span class="fld-name">${esc(v.label)}</span><input type="checkbox" class="switch" data-g="${k}" ${v.value ? 'checked' : ''}></label>`
      : `<label class="fld"><span class="fld-name">${esc(v.label)}</span><input type="text" data-g="${k}" value="${esc(v.value ?? '')}"></label>`).join('')}</div>
      <div class="adm-actions"><button class="btn btn-primary">Spara</button><span class="muted small g-msg"></span></div>`;
    c.appendChild(g);
    g.querySelector('button').addEventListener('click', async () => {
      const general = Object.fromEntries([...g.querySelectorAll('[data-g]')].map(i => [i.dataset.g, i.type === 'checkbox' ? i.checked : i.value]));
      try { await api('/api/admin/config', { method: 'PUT', body: { general } }); g.querySelector('.g-msg').textContent = '✓ Sparat'; }
      catch (e) { g.querySelector('.g-msg').textContent = 'Fel: ' + e.message; }
    });
  },

  async users(c) {
    const head = document.createElement('div');
    head.className = 'adm-actions';
    head.innerHTML = '<button class="btn btn-primary" id="newUserBtn">＋ Ny användare</button>';
    c.appendChild(head);
    const list = document.createElement('div');
    list.className = 'user-list';
    c.appendChild(list);
    list.innerHTML = '<div class="spinner sm"></div>';
    const [users, seerr] = await Promise.all([svc('jellyfin', '/Users'), svc('seerr', '/user?take=500').catch(() => ({ results: [] }))]);
    const sMap = Object.fromEntries((seerr.results || []).map(u => [u.jellyfinUserId, u]));
    const P = { REQUEST: 32, AUTO_APPROVE: 128, MANAGE_REQUESTS: 16 };
    list.innerHTML = users.sort((a, b) => a.Name.localeCompare(b.Name, 'sv')).map(u => {
      const su = sMap[u.Id];
      const seen = u.LastActivityDate ? relTime(u.LastActivityDate) : 'aldrig';
      return `<details class="user" data-id="${u.Id}">
        <summary>${ava(u.Name)}<b>${esc(u.Name)}</b>
          ${u.Policy.IsAdministrator ? '<span class="pill info">admin</span>' : ''}${u.Policy.IsDisabled ? '<span class="pill bad">avstängd</span>' : ''}
          <span class="muted small" style="margin-left:auto">senast ${esc(seen)}</span></summary>
        <div class="fld-group">
          <label class="fld fld-bool"><span class="fld-name">Administratör</span><input type="checkbox" class="switch" data-pol="IsAdministrator" ${u.Policy.IsAdministrator ? 'checked' : ''}></label>
          <label class="fld fld-bool"><span class="fld-name">Avstängd</span><input type="checkbox" class="switch" data-pol="IsDisabled" ${u.Policy.IsDisabled ? 'checked' : ''}></label>
          <label class="fld fld-bool"><span class="fld-name">Får titta utanför hemmet</span><input type="checkbox" class="switch" data-pol="EnableRemoteAccess" ${u.Policy.EnableRemoteAccess ? 'checked' : ''}></label>
          <label class="fld fld-bool"><span class="fld-name">Får koda om video</span><input type="checkbox" class="switch" data-pol="EnableVideoPlaybackTranscoding" ${u.Policy.EnableVideoPlaybackTranscoding ? 'checked' : ''}></label>
          <label class="fld fld-bool"><span class="fld-name">Får ladda ner filer</span><input type="checkbox" class="switch" data-pol="EnableContentDownloading" ${u.Policy.EnableContentDownloading ? 'checked' : ''}></label>
          <label class="fld fld-bool"><span class="fld-name">Ser alla bibliotek</span><input type="checkbox" class="switch" data-pol="EnableAllFolders" ${u.Policy.EnableAllFolders ? 'checked' : ''}></label>
          ${su ? `<label class="fld fld-bool"><span class="fld-name">Seerr: får beställa</span><input type="checkbox" class="switch" data-sp="${P.REQUEST}" ${su.permissions & (P.REQUEST | 2) ? 'checked' : ''} ${su.permissions & 2 ? 'disabled' : ''}></label>
          <label class="fld fld-bool"><span class="fld-name">Seerr: beställningar godkänns direkt</span><input type="checkbox" class="switch" data-sp="${P.AUTO_APPROVE}" ${su.permissions & (P.AUTO_APPROVE | 2) ? 'checked' : ''} ${su.permissions & 2 ? 'disabled' : ''}></label>`
            : '<p class="muted small">Inget Seerr-konto än – skapas automatiskt vid första beställningen.</p>'}
          <label class="fld"><span class="fld-name">Nytt lösenord</span><input type="password" data-pw autocomplete="new-password" placeholder="lämna tomt för att behålla"></label>
        </div>
        <div class="adm-actions"><button class="btn btn-primary" data-saveuser>Spara</button><button class="btn btn-danger" data-deluser>Ta bort</button><span class="muted small u-msg"></span></div>
      </details>`;
    }).join('');
    list.addEventListener('click', async e => {
      const d = e.target.closest('details.user'); if (!d) return;
      const u = users.find(x => x.Id === d.dataset.id); const su = sMap[u.Id];
      const msg = d.querySelector('.u-msg');
      if (e.target.matches('[data-saveuser]')) {
        try {
          const pol = { ...u.Policy };
          d.querySelectorAll('[data-pol]').forEach(i => { pol[i.dataset.pol] = i.checked; });
          if (u.Id === state.me.userId && !pol.IsAdministrator) throw new Error('Du kan inte ta bort din egen adminbehörighet');
          if (JSON.stringify(pol) !== JSON.stringify(u.Policy)) { await svc('jellyfin', `/Users/${u.Id}/Policy`, { method: 'POST', body: pol }); u.Policy = pol; }
          const pw = d.querySelector('[data-pw]').value;
          if (pw) { await svc('jellyfin', `/Users/${u.Id}/Password`, { method: 'POST', body: { NewPw: pw, ResetPassword: false } }); d.querySelector('[data-pw]').value = ''; }
          if (su && !(su.permissions & 2)) {
            let perms = su.permissions;
            d.querySelectorAll('[data-sp]').forEach(i => { const bit = Number(i.dataset.sp); perms = i.checked ? perms | bit : perms & ~bit; });
            if (perms !== su.permissions) { await svc('seerr', `/user/${su.id}/settings/permissions`, { method: 'POST', body: { permissions: perms } }); su.permissions = perms; }
          }
          msg.textContent = '✓ Sparat';
        } catch (err) { msg.textContent = 'Fel: ' + err.message; }
      }
      if (e.target.matches('[data-deluser]')) {
        if (u.Id === state.me.userId) return toast('Du kan inte ta bort dig själv', true);
        if (!confirm(`Ta bort ${u.Name} permanent?\n\nTittarhistorik och inställningar i Jellyfin försvinner.`)) return;
        try { await svc('jellyfin', `/Users/${u.Id}`, { method: 'DELETE' }); if (su) await svc('seerr', `/user/${su.id}`, { method: 'DELETE' }).catch(() => {}); toast(`${u.Name} borttagen`); showAdminTab('users'); }
        catch (err) { msg.textContent = 'Fel: ' + err.message; }
      }
    });
    $('#newUserBtn').addEventListener('click', () => {
      if ($('#newUserForm')) return;
      head.insertAdjacentHTML('afterend', `<section class="adm-card" id="newUserForm"><div class="adm-card-head"><h3>Ny användare</h3></div>
        <div class="fld-group"><label class="fld"><span class="fld-name">Namn</span><input type="text" data-n autocomplete="off"></label>
        <label class="fld"><span class="fld-name">Lösenord</span><input type="password" data-p autocomplete="new-password"></label>
        <label class="fld fld-bool"><span class="fld-name">Administratör</span><input type="checkbox" class="switch" data-a></label>
        <label class="fld fld-bool"><span class="fld-name">Får beställa i Seerr</span><input type="checkbox" class="switch" data-r checked></label></div>
        <div class="adm-actions"><button class="btn btn-primary" data-create>Skapa</button><span class="muted small n-msg"></span></div></section>`);
      const f = $('#newUserForm');
      f.querySelector('[data-create]').addEventListener('click', async () => {
        const name = f.querySelector('[data-n]').value.trim(), pw = f.querySelector('[data-p]').value;
        const msg = f.querySelector('.n-msg');
        if (!name) return (msg.textContent = 'Ange ett namn');
        try {
          const u = await svc('jellyfin', '/Users/New', { method: 'POST', body: { Name: name, Password: pw } });
          if (f.querySelector('[data-a]').checked) await svc('jellyfin', `/Users/${u.Id}/Policy`, { method: 'POST', body: { ...u.Policy, IsAdministrator: true } });
          if (state.me.features?.seerr) {
            const imp = await svc('seerr', '/user/import-from-jellyfin', { method: 'POST', body: { jellyfinUserIds: [u.Id] } }).catch(() => null);
            const su = Array.isArray(imp) ? imp[0] : null;
            if (su && !f.querySelector('[data-r]').checked) await svc('seerr', `/user/${su.id}/settings/permissions`, { method: 'POST', body: { permissions: su.permissions & ~32 } }).catch(() => {});
          }
          toast(`${name} skapad`);
          showAdminTab('users');
        } catch (err) { msg.textContent = 'Fel: ' + err.message; }
      });
    });
  },

  async jellyfin(c) {
    c.insertAdjacentHTML('beforeend', `<div class="adm-actions">${actionButtons('jellyfin')}</div>`);
    await resourceCard(c, {
      title: 'Uppspelning och omkodning', desc: 'Hårdvaruacceleration, HDR och prestanda',
      load: () => svc('jellyfin', '/System/Configuration/encoding'),
      save: o => svc('jellyfin', '/System/Configuration/encoding', { method: 'POST', body: o }),
      featured: { HardwareAccelerationType: 'Hårdvaruacceleration (none, qsv, vaapi, nvenc, amf, videotoolbox, rkmpp)', EnableHardwareEncoding: 'Koda med hårdvara', AllowHevcEncoding: 'Tillåt HEVC-kodning', EnableTonemapping: 'Tonmappning (HDR → SDR)', EnableVppTonemapping: 'Intel VPP-tonmappning', EnableThrottling: 'Strypning av omkodning', EnableSegmentDeletion: 'Ta bort gamla segment', EncodingThreadCount: 'Antal trådar (-1 = auto)' },
      readonly: /Path$|^TranscodingTempPath$|^VaapiDevice$|^QsvDevice$/,
    });
    await resourceCard(c, {
      title: 'Server', desc: 'Namn, språk, metadata och bibliotek',
      load: () => svc('jellyfin', '/System/Configuration'),
      save: o => svc('jellyfin', '/System/Configuration', { method: 'POST', body: o }),
      featured: { ServerName: 'Servernamn', PreferredMetadataLanguage: 'Språk för metadata (t.ex. sv)', MetadataCountryCode: 'Land för metadata (t.ex. SE)', UICulture: 'Språk i Jellyfins gränssnitt', LibraryMonitorDelay: 'Fördröjning innan nya filer läses in (s)', EnableFolderView: 'Visa mappvy' },
      readonly: /Path$|IsStartupWizardCompleted|PreviousVersion|^CachePath$|^MetadataPath$/,
    });
  },

  async seerr(c) {
    await pendingRequests(c);
    await resourceCard(c, {
      title: 'Allmänt', desc: 'Namn, inloggning och vad som visas',
      load: () => svc('seerr', '/settings/main'),
      save: ({ apiKey, ...o }) => svc('seerr', '/settings/main', { method: 'POST', body: o }), // apiKey is read-only in Seerr
      featured: { applicationTitle: 'Namn', hideAvailable: 'Dölj sådant som redan finns', hideRequested: 'Dölj sådant som redan beställts', partialRequestsEnabled: 'Tillåt beställning av enskilda säsonger', discoverRegion: 'Region för upptäck (t.ex. SE)', locale: 'Språk' },
      readonly: /^apiKey$/,
    });
  },

  radarr: c => arrView(c, 'radarr'),
  sonarr: c => arrView(c, 'sonarr'),

  async prowlarr(c) {
    c.insertAdjacentHTML('beforeend', `<div class="adm-actions">${actionButtons('prowlarr')}</div>`);
    const card = document.createElement('section');
    card.className = 'adm-card';
    card.innerHTML = `<div class="adm-card-head"><h3>Indexerare</h3><p class="muted">I prioritetsordning – överst föredras när flera har samma utgåva. Dra för att ändra ordning. Synkas automatiskt till Radarr och Sonarr.</p></div>
      <div class="adm-card-body"><div class="spinner sm"></div></div>
      <div class="adm-actions" id="prioBar" hidden><button class="btn btn-primary" id="prioSave">Spara ordning</button><button class="btn ghost" id="prioReset">Ångra</button><span class="muted small" id="prioMsg"></span></div>`;
    c.appendChild(card);
    const [idx, status] = await Promise.all([svc('prowlarr', '/indexer'), svc('prowlarr', '/indexerstatus').catch(() => [])]);
    const failing = new Set(status.map(s => s.indexerId));
    // Prowlarr priority: 1–50, lower wins (Radarr/Sonarr use it as tie-breaker between equal releases)
    idx.sort((a, b) => (a.priority ?? 25) - (b.priority ?? 25) || a.name.localeCompare(b.name));
    const body = card.querySelector('.adm-card-body');
    const renderList = () => {
      body.innerHTML = idx.map((i, n) => `<div class="list-row prio-row" data-id="${i.id}" draggable="true">
        <span class="prio-handle" title="Dra för att ändra ordning" aria-hidden="true">⠿</span><span class="prio-n">${n + 1}</span>
        <span class="dot ${failing.has(i.id) ? 'bad' : i.enable ? 'ok' : ''}"></span><b>${esc(i.name)}</b><span class="muted small">${esc(i.protocol)} · ${esc(i.privacy || '')}</span>
        <span class="prio-move"><button class="btn ghost sm" data-up ${n === 0 ? 'disabled' : ''} title="Upp" aria-label="Flytta upp">↑</button><button class="btn ghost sm" data-down ${n === idx.length - 1 ? 'disabled' : ''} title="Ned" aria-label="Flytta ned">↓</button></span>
        <button class="btn ghost sm" data-itest>Testa</button><button class="btn ghost sm" data-idel title="Ta bort">✕</button><input type="checkbox" class="switch" data-ien ${i.enable ? 'checked' : ''} title="På/av"></div>`).join('') || '<div class="empty">Inga indexerare</div>';
    };
    renderList();
    const original = idx.map(i => i.id);
    const changed = () => { $('#prioBar').hidden = idx.map(i => i.id).join() === original.join(); };
    const move = (from, to) => { if (to < 0 || to >= idx.length || from === to) return; idx.splice(to, 0, idx.splice(from, 1)[0]); renderList(); changed(); };
    body.addEventListener('click', e => {
      const row = e.target.closest('[data-id]'); if (!row) return;
      const n = idx.findIndex(x => x.id == row.dataset.id);
      if (e.target.matches('[data-up]')) move(n, n - 1);
      if (e.target.matches('[data-down]')) move(n, n + 1);
    });
    let dragFrom = -1;
    body.addEventListener('dragstart', e => { const row = e.target.closest('[data-id]'); dragFrom = idx.findIndex(x => x.id == row.dataset.id); row.classList.add('dragging'); e.dataTransfer.effectAllowed = 'move'; });
    body.addEventListener('dragend', e => { e.target.closest('[data-id]')?.classList.remove('dragging'); });
    body.addEventListener('dragover', e => { if (dragFrom >= 0) e.preventDefault(); });
    body.addEventListener('drop', e => {
      e.preventDefault();
      const row = e.target.closest('[data-id]'); if (!row || dragFrom < 0) return;
      move(dragFrom, idx.findIndex(x => x.id == row.dataset.id)); dragFrom = -1;
    });
    card.querySelector('#prioReset').addEventListener('click', () => { idx.sort((a, b) => original.indexOf(a.id) - original.indexOf(b.id)); renderList(); changed(); });
    card.querySelector('#prioSave').addEventListener('click', async e => {
      e.target.disabled = true; $('#prioMsg').textContent = 'Sparar…';
      try {
        // spread the order over Prowlarr's 1–50 range; only save the ones that changed
        // forceSave: Prowlarr otherwise re-tests each indexer on save, and one that's down at the moment would fail
        const failed = [];
        for (const [n, i] of idx.entries()) {
          const p = Math.min(50, n + 1);
          if (i.priority === p) continue;
          try { await svc('prowlarr', `/indexer/${i.id}?forceSave=true`, { method: 'PUT', body: { ...i, priority: p } }); i.priority = p; }
          catch { failed.push(i.name); }
        }
        if (failed.length) throw new Error('Kunde inte spara: ' + failed.join(', '));
        await svc('prowlarr', '/command', { method: 'POST', body: { name: 'ApplicationIndexerSync' } }).catch(() => {});
        original.splice(0, original.length, ...idx.map(i => i.id)); changed();
        toast('Ordningen sparad – synkas till Radarr och Sonarr');
      } catch (err) { toast(err.message, true); }
      e.target.disabled = false; $('#prioMsg').textContent = '';
    });
    card.addEventListener('change', async e => {
      if (!e.target.matches('[data-ien]')) return;
      const row = e.target.closest('[data-id]'); const i = idx.find(x => x.id == row.dataset.id);
      try { await svc('prowlarr', `/indexer/${i.id}?forceSave=true`, { method: 'PUT', body: { ...i, enable: e.target.checked } }); i.enable = e.target.checked; toast(`${i.name}: ${i.enable ? 'på' : 'av'}`); }
      catch (err) { toast(err.message, true); e.target.checked = !e.target.checked; }
    });
    card.addEventListener('click', async e => {
      if (e.target.matches('[data-idel]')) {
        const row = e.target.closest('[data-id]'); const i = idx.find(x => x.id == row.dataset.id);
        if (!confirm(`Ta bort ${i.name} från Prowlarr (och Radarr/Sonarr)?`)) return;
        try { await svc('prowlarr', `/indexer/${i.id}`, { method: 'DELETE' }); idx.splice(idx.indexOf(i), 1); row.remove(); toast(`${i.name} borttagen`); } catch (err) { toast(err.message, true); }
        return;
      }
      if (!e.target.matches('[data-itest]')) return;
      const row = e.target.closest('[data-id]'); const i = idx.find(x => x.id == row.dataset.id);
      e.target.textContent = '…';
      try { await svc('prowlarr', '/indexer/test', { method: 'POST', body: i }); e.target.textContent = '✓ OK'; }
      catch (err) { e.target.textContent = '✗ Fel'; toast(`${i.name}: ${err.message}`, true); }
    });
    addIndexerCard(c, idx);
    await resourceCard(c, { title: 'Gränssnitt', load: () => svc('prowlarr', '/config/ui'), save: o => svc('prowlarr', `/config/ui/${o.id}`, { method: 'PUT', body: o }) });
  },

  async bazarr(c) {
    c.insertAdjacentHTML('beforeend', `<div class="adm-actions">${actionButtons('bazarr')}</div>`);
    const all = await svc('bazarr', '/system/settings');
    await resourceCard(c, {
      title: 'Undertexter', desc: 'Källor, språk och hur Bazarr letar',
      load: async () => all.general,
      save: async (_full, changed) => {
        const form = new URLSearchParams();
        for (const [k, v] of Object.entries(changed)) {
          if (Array.isArray(v)) v.forEach(x => form.append(`settings-general-${k}`, x));
          else form.append(`settings-general-${k}`, typeof v === 'boolean' ? String(v) : v ?? '');
        }
        await svcForm('bazarr', '/system/settings', form);
      },
      featured: { enabled_providers: 'Källor (kommaseparerat)', ignore_pgs_subs: 'Ignorera inbyggda bildundertexter (PGS)', ignore_vobsub_subs: 'Ignorera inbyggda DVD-undertexter (VobSub)', use_embedded_subs: 'Räkna inbyggda undertexter', adaptive_searching: 'Glesare sökning efter ett tag', upgrade_subs: 'Uppgradera undertexter', days_to_upgrade_subs: 'Dagar att leta efter bättre undertexter', minimum_score: 'Minsta poäng för filmer', minimum_score_movie: 'Minsta poäng för filmer' },
      readonly: /^(base_url|ip|port|instance_name|flask_secret_key|branch|path_mappings|path_mappings_movie|page_size|theme|update_restart|chmod|chmod_enabled|debug)$/,
    });
  },

  async qbittorrent(c) {
    c.insertAdjacentHTML('beforeend', `<div class="adm-actions">${actionButtons('qbittorrent')}<span class="muted small" id="altSpeed"></span></div>`);
    svc('qbittorrent', '/transfer/speedLimitsMode').then(m => { $('#altSpeed').textContent = Number(m) === 1 ? 'Begränsad hastighet är PÅ' : 'Begränsad hastighet är av'; }).catch(() => {});
    await resourceCard(c, {
      title: 'Inställningar', desc: 'Hastighet, köer och seedning. Hastigheter i byte/s (0 = obegränsat).',
      load: () => svc('qbittorrent', '/app/preferences'),
      save: (_full, changed) => svcForm('qbittorrent', '/app/setPreferences', { json: JSON.stringify(changed) }),
      featured: { dl_limit: 'Max nedladdning (byte/s)', up_limit: 'Max uppladdning (byte/s)', alt_dl_limit: 'Begränsad nedladdning (byte/s)', alt_up_limit: 'Begränsad uppladdning (byte/s)', queueing_enabled: 'Köhantering', max_active_downloads: 'Max aktiva nedladdningar', max_active_uploads: 'Max aktiva uppladdningar', max_active_torrents: 'Max aktiva torrents', max_ratio_enabled: 'Sluta seeda vid ratio', max_ratio: 'Ratio', max_seeding_time_enabled: 'Sluta seeda efter tid', max_seeding_time: 'Seedtid (minuter)' },
      readonly: /^(web_ui|bypass|alternative_webui|save_path|temp_path|export_dir|listen_port|current_network_interface|current_interface|ssl_)/,
    });
  },
};

async function arrView(c, id) {
  c.insertAdjacentHTML('beforeend', `<div class="adm-actions">${actionButtons(id)}</div>`);
  const info = document.createElement('section');
  info.className = 'adm-card';
  info.innerHTML = '<div class="adm-card-head"><h3>Bibliotek och klienter</h3></div><div class="adm-card-body"><div class="spinner sm"></div></div>';
  c.appendChild(info);
  const [roots, profiles, clients, indexers] = await Promise.all([svc(id, '/rootfolder'), svc(id, '/qualityprofile'), svc(id, '/downloadclient'), svc(id, '/indexer')]);
  info.querySelector('.adm-card-body').innerHTML = `
    <h4>Mappar</h4>${roots.map(r => `<div class="list-row"><b>${esc(r.path)}</b><span class="muted small">${fmtBytes(r.freeSpace)} ledigt</span>${r.accessible === false ? '<span class="pill bad">nås inte</span>' : ''}</div>`).join('')}
    <h4>Kvalitetsprofiler</h4><div class="chips">${profiles.map(p => `<span class="chip">${esc(p.name)}</span>`).join('')}</div>
    <h4>Nedladdningsklienter</h4>${clients.map(d => `<div class="list-row" data-dc="${d.id}"><span class="dot ${d.enable ? 'ok' : ''}"></span><b>${esc(d.name)}</b><span class="muted small">${esc(d.implementationName || d.implementation)}</span><input type="checkbox" class="switch" ${d.enable ? 'checked' : ''}></div>`).join('')}
    <h4>Indexerare <span class="muted small">(styrs från Prowlarr)</span></h4>${indexers.map(i => `<div class="list-row"><span class="dot ${i.enableRss || i.enableAutomaticSearch ? 'ok' : ''}"></span><b>${esc(i.name)}</b><span class="muted small">${[i.enableRss && 'RSS', i.enableAutomaticSearch && 'automatisk sökning', i.enableInteractiveSearch && 'manuell sökning'].filter(Boolean).join(' · ')}</span></div>`).join('')}`;
  info.addEventListener('change', async e => {
    const row = e.target.closest('[data-dc]'); if (!row) return;
    const d = clients.find(x => x.id == row.dataset.dc);
    try { await svc(id, `/downloadclient/${d.id}`, { method: 'PUT', body: { ...d, enable: e.target.checked } }); d.enable = e.target.checked; toast(`${d.name}: ${d.enable ? 'på' : 'av'}`); }
    catch (err) { toast(err.message, true); e.target.checked = !e.target.checked; }
  });
  for (const [res, [title, desc]] of Object.entries(ARR_RES)) {
    await resourceCard(c, { title, desc, load: () => svc(id, `/config/${res}`), save: o => svc(id, `/config/${res}/${o.id}`, { method: 'PUT', body: o }) });
  }
}

// Requests waiting for approval (Seerr tab and home page)
async function pendingRequests(c) {
  const card = document.createElement('section');
  card.className = 'adm-card';
  card.innerHTML = '<div class="adm-card-head"><h3>Väntar på godkännande</h3></div><div class="adm-card-body"><div class="spinner sm"></div></div>';
  c.appendChild(card);
  const d = await api('/api/seerr/requests?take=50&filter=pending');
  const pend = d.results.filter(r => r.status === 1);
  card.querySelector('.adm-card-body').innerHTML = pend.length ? pend.map(r => `<div class="list-row" data-rid="${r.id}">
    ${r.posterPath ? `<img class="mini-poster" src="${tmdbImg(r.posterPath, 'w92')}" alt="">` : ''}<b>${esc(r.title)}</b><span class="muted small">${esc(r.requestedBy || '')} · ${relTime(r.createdAt)}</span>
    <button class="btn sm" data-approve>Godkänn</button><button class="btn ghost sm btn-danger" data-decline>Neka</button></div>`).join('') : '<div class="empty">Inget väntar.</div>';
  card.addEventListener('click', e => handleRequestDecision(e, () => card.remove()));
}
async function handleRequestDecision(e, onEmpty) {
  const b = e.target.closest('[data-approve],[data-decline]'); if (!b) return;
  const row = b.closest('[data-rid]');
  b.disabled = true;
  try {
    await svc('seerr', `/request/${row.dataset.rid}/${b.matches('[data-approve]') ? 'approve' : 'decline'}`, { method: 'POST' });
    toast(b.matches('[data-approve]') ? 'Godkänd – letar efter release' : 'Nekad');
    row.remove();
    if (typeof loadRequests === 'function') loadRequests();
  } catch (err) { toast(err.message, true); b.disabled = false; }
}

// ---------------- Prowlarr: add indexers ----------------
// Same selection of public indexers as the installer uses
const PUBLIC_INDEXERS = ['The Pirate Bay', 'YTS', 'EZTV', '1337x', 'LimeTorrents', 'TorrentDownload', 'Torrent Downloads', 'kickasstorrents.to', 'Uindex', 'TorrentProject2', 'Nyaa.si', 'Internet Archive'];
const IDX_SKIP = /^(definitionFile|baseUrl|baseSettings\.|torrentBaseSettings\.|apiPath|vipExpiration)/;
function addIndexerCard(c, existing) {
  const card = document.createElement('section');
  card.className = 'adm-card';
  card.innerHTML = `<div class="adm-card-head"><h3>Lägg till sökkälla</h3>
      <p class="muted">Öppna sökkällor kräver inget konto. För privata (t.ex. TorrentLeech, IPTorrents) behövs uppgifterna från din profil på sajten.</p></div>
    <div class="adm-card-body">
      <div class="adm-actions"><button class="btn" id="idxPublic">Lägg till öppna sökkällor</button><span class="muted small" id="idxPublicMsg">${esc(PUBLIC_INDEXERS.slice(0, 5).join(', '))} …</span></div>
      <div class="idx-add"><input id="idxSearch" list="idxNames" placeholder="Sök bland alla sökkällor, t.ex. TorrentLeech" autocomplete="off"><datalist id="idxNames"></datalist></div>
      <div id="idxForm"></div>
      <p class="muted small">Du ansvarar själv för att följa upphovsrätten och sökkällornas regler där du bor.</p>
    </div>`;
  c.appendChild(card);
  let schema = null;
  let names = new Set(existing.map(i => i.name));
  const refreshNames = async () => { names = new Set((await svc('prowlarr', '/indexer')).map(i => i.name)); return names; };
  const loadSchema = async () => {
    if (!schema) {
      schema = (await svc('prowlarr', '/indexer/schema')).filter(s => s.protocol === 'torrent');
      $('#idxNames').innerHTML = schema.map(s => `<option value="${esc(s.name)}">${esc(s.privacy === 'public' ? 'öppen' : s.privacy === 'private' ? 'privat' : 'halvprivat')}</option>`).join('');
    }
    return schema;
  };
  const appProfile = async () => ((await svc('prowlarr', '/appprofile'))[0] || {}).id || 1;
  const build = async (def, values = {}) => {
    const s = JSON.parse(JSON.stringify(def));
    for (const f of s.fields) {
      if (f.name in values) f.value = values[f.name];
      else if (f.name === 'baseUrl' && f.value == null && f.selectOptions && f.selectOptions[0]) f.value = f.selectOptions[0].value;
    }
    const tags = [];
    if (def.name === '1337x') { const t = (await svc('prowlarr', '/tag')).find(x => x.label === 'flaresolverr'); if (t) tags.push(t.id); }
    return { ...s, name: def.name, enable: true, appProfileId: await appProfile(), priority: 25, tags };
  };
  const errText = e => String(e.message || e).split(/Error:\s*/).filter(Boolean).pop();
  $('#idxSearch').addEventListener('focus', () => loadSchema().catch(err => toast(err.message, true)), { once: true });
  $('#idxSearch').addEventListener('change', async () => {
    const list = await loadSchema();
    await refreshNames().catch(() => {});
    const v = $('#idxSearch').value.trim().toLowerCase();
    const def = list.find(s => s.name.toLowerCase() === v);
    const box = $('#idxForm');
    if (!def) { box.innerHTML = v ? '<p class="muted">Välj en sökkälla i listan.</p>' : ''; return; }
    const fields = def.fields.filter(f => !IDX_SKIP.test(f.name) && ['textbox', 'password'].includes(f.type) && !f.advanced);
    box.innerHTML = `<div class="idx-item"><b>${esc(def.name)}</b> <span class="muted small">${esc(def.privacy === 'public' ? 'öppen – inget konto behövs' : def.privacy === 'private' ? 'privat' : 'halvprivat')}${def.description ? ' · ' + esc(def.description) : ''}</span>
      ${fields.map(f => `<label class="fld"><span>${esc(f.label || f.name)}${f.helpText ? ` <small class="muted">${esc(f.helpText)}</small>` : ''}</span>
        <input data-f="${esc(f.name)}" type="${f.type === 'password' ? 'password' : 'text'}" autocomplete="off"></label>`).join('')}
      <div class="adm-actions"><button class="btn btn-primary" id="idxSave">${names.has(def.name) ? 'Finns redan' : 'Testa och lägg till'}</button><span class="small" id="idxMsg"></span></div></div>`;
    if (names.has(def.name)) $('#idxSave').disabled = true;
    $('#idxSave').addEventListener('click', async () => {
      const values = Object.fromEntries([...box.querySelectorAll('[data-f]')].map(i => [i.dataset.f, i.value.trim()]));
      $('#idxSave').disabled = true; $('#idxMsg').textContent = 'Testar…';
      try {
        await svc('prowlarr', '/indexer', { method: 'POST', body: await build(def, values) });
        toast(`${def.name} tillagd – synkas till Radarr och Sonarr`);
        svc('prowlarr', '/command', { method: 'POST', body: { name: 'ApplicationIndexerSync' } }).catch(() => {});
        showAdminTab('prowlarr');
      } catch (err) { $('#idxMsg').textContent = '✗ ' + errText(err); $('#idxSave').disabled = false; }
    });
  });
  $('#idxPublic').addEventListener('click', async e => {
    e.target.disabled = true; $('#idxPublicMsg').textContent = 'Testar sökkällorna…';
    try {
      const list = await loadSchema();
      await refreshNames();
      const added = [], failed = [];
      const todo = PUBLIC_INDEXERS.filter(n => !names.has(n) && list.some(s => s.name === n));
      let done = 0;
      const progress = () => { $('#idxPublicMsg').textContent = `Testar ${todo.length} sökkällor… ${done} klara${added.length ? ` · tillagda: ${added.join(', ')}` : ''}`; };
      progress();
      await Promise.all(todo.map(async n => {
        const def = list.find(s => s.name === n);
        try { await svc('prowlarr', '/indexer', { method: 'POST', body: await build(def) }); added.push(n); } catch { failed.push(n); }
        done++; progress();
      }));
      if (added.length) svc('prowlarr', '/command', { method: 'POST', body: { name: 'ApplicationIndexerSync' } }).catch(() => {});
      toast(added.length ? `Tillagda: ${added.join(', ')}` : 'Inga nya sökkällor att lägga till');
      if (added.length) showAdminTab('prowlarr');
      else $('#idxPublicMsg').textContent = failed.length ? `Svarade inte just nu: ${failed.join(', ')}` : 'Alla finns redan';
    } catch (err) { toast(err.message, true); }
    e.target.disabled = false;
  });
}


// ---------------------------------------------------------------- tillägg (the plugin marketplace)
const PLUGIN_STATE = { running: 'kör', exited: 'stoppad', created: 'skapad', restarting: 'startar om', paused: 'pausad', dead: 'trasig' };
const pluginStatePill = p => !p.status ? '' : p.status.running ? '<span class="pill ok">Kör</span>'
  : p.status.exists ? `<span class="pill warn">${esc(PLUGIN_STATE[p.status.state] || p.status.state)}</span>` : '';
const pluginUiUrl = p => { const port = (p.status && p.status.hostPort) || (p.status && p.status.exists ? 0 : p.port); return port ? `${location.protocol}//${location.hostname}:${port}` : ''; };
function pluginFieldsHtml(p, prefix) {
  const f = Object.entries(p.fields || {}).map(([k, d]) => `<label class="fld"><span class="fld-name">${esc(d.label)}</span><input data-pf="${k}" value="${esc((p.settings || {})[k] ?? (p.defaults || {})[k] ?? d.def ?? '')}"></label>`);
  const n = Object.entries(p.needs || {}).map(([k, d]) => `<label class="fld"><span class="fld-name">${esc(d.label)}</span><input data-pf="${k}" type="password" placeholder="${(p.settings || {})[k] ? '•••••• (sparad)' : ''}" autocomplete="off"><span class="muted small">${esc(d.help || '')}</span></label>`);
  return [...f, ...n].join('');
}
const pluginFieldValues = root => Object.fromEntries($$('[data-pf]', root).filter(i => i.value && i.value !== '••••••').map(i => [i.dataset.pf, i.value.trim()]));
async function followPluginJob(id, out) {
  for (;;) {
    const j = await api(`/api/admin/plugins/${id}/job`).catch(() => null);
    if (j) out.innerHTML = `<pre class="plog">${esc(j.log.join('\n'))}</pre>`;
    if (!j || !j.running) { loadPluginTabs(); return j; }
    await new Promise(r => setTimeout(r, 1500));
  }
}
ADMIN_VIEWS.plugins = async body => {
  const c = body.appendChild(document.createElement('div'));   // own root: its handler goes away with the view
  const d = await api('/api/admin/plugins');
  if (!d.docker) {
    c.insertAdjacentHTML('beforeend', `<section class="adm-card"><div class="adm-card-body"><div class="net warn">Rularr har ingen åtkomst till Docker, så tillägg kan inte installeras härifrån. Lägg till <code>- /var/run/docker.sock:/var/run/docker.sock</code> under <code>volumes:</code> för Rularr i docker-compose.yml och starta om. Det ger Rularr samma rättigheter som Docker på datorn – gör det bara på en server du litar på.</div></div></section>`);
  } else if (d.contextError) {
    c.insertAdjacentHTML('beforeend', `<div class="net warn">${esc(d.contextError)}</div>`);
  } else if (d.context) {
    c.insertAdjacentHTML('beforeend', `<p class="muted">Tilläggen läggs upp som resten av stacken: nätverket <b>${esc(d.context.network)}</b>, inställningar ${d.context.config === 'Docker-volymer' ? 'i Docker-volymer' : `i <code>${esc(d.context.config)}</code>`}, media i <code>${esc(d.context.media || '–')}</code> – och kopplas ihop med Radarr, Sonarr, Prowlarr, nedladdningsklienten och Jellyfin där det går.</p>`);
  }
  c.insertAdjacentHTML('beforeend', `<div class="plugin-grid">${d.plugins.map(p => `
    <section class="adm-card plugin" data-plugin="${p.id}">
      <div class="adm-card-head"><div class="plugin-cat">${esc(p.category)}</div><h3>${esc(p.icon)} ${esc(p.name)} ${pluginStatePill(p)}</h3><p class="muted">${esc(p.desc)}</p></div>
      <div class="adm-card-body">
        ${!p.installed && p.status && p.status.exists && !p.status.managed ? `<div class="net ok">Finns redan – uppsatt utanför Rularr. Rularr rör inte containern, men kan koppla ihop den med resten och visa den i menyn.</div>
            <div class="adm-actions"><button class="btn btn-primary" data-wire="${p.id}">Koppla ihop</button><button class="btn" data-adopt="${p.id}">Visa i menyn</button>${pluginUiUrl(p) ? `<a class="btn ghost" href="${pluginUiUrl(p)}" target="_blank" rel="noopener">Öppna</a>` : ''}</div>`
        : p.installed ? `<div class="adm-actions"><button class="btn" data-open-tab="plugin:${p.id}">Inställningar</button>${pluginUiUrl(p) ? `<a class="btn ghost" href="${pluginUiUrl(p)}" target="_blank" rel="noopener">Öppna ${esc(p.name)}</a>` : ''}</div>`
          : `${pluginFieldsHtml(p)}<div class="adm-actions"><button class="btn btn-primary" data-install="${p.id}" ${d.docker ? '' : 'disabled'}>Installera</button><a class="muted small" href="${esc(p.website)}" target="_blank" rel="noopener">Om ${esc(p.name)}</a></div>`}
        <div class="pjob"></div>
      </div>
    </section>`).join('')}</div>`);
  c.addEventListener('click', async e => {
    const tab = e.target.closest('[data-open-tab]');
    if (tab) return showAdminTab(tab.dataset.openTab);
    const ad = e.target.closest('[data-adopt]');
    if (ad) { await api(`/api/admin/plugins/${ad.dataset.adopt}/adopt`, { method: 'POST' }); await loadPluginTabs(); return showAdminTab(`plugin:${ad.dataset.adopt}`); }
    const w = e.target.closest('[data-wire]');
    if (w) {
      w.disabled = true;
      try { await api(`/api/admin/plugins/${w.dataset.wire}/wire`, { method: 'POST' }); const j = await followPluginJob(w.dataset.wire, $('.pjob', w.closest('[data-plugin]'))); toast(j && j.ok ? 'Ihopkopplat' : 'Misslyckades – se loggen', !(j && j.ok)); }
      catch (err) { toast(err.message, true); }
      w.disabled = false;
      return;
    }
    const b = e.target.closest('[data-install]'); if (!b) return;
    const card = b.closest('[data-plugin]'), id = b.dataset.install;
    b.disabled = true;
    try {
      await api(`/api/admin/plugins/${id}/install`, { method: 'POST', body: { settings: pluginFieldValues(card) } });
      const j = await followPluginJob(id, $('.pjob', card));
      toast(j && j.ok ? `${b.closest('[data-plugin]').querySelector('h3').textContent.trim()} är installerat` : 'Installationen misslyckades – se loggen', !(j && j.ok));
      if (j && j.ok) showAdminTab(`plugin:${id}`);
    } catch (err) { toast(err.message, true); b.disabled = false; }
  });
};
async function pluginView(body, id) {
  const c = body.appendChild(document.createElement('div'));
  const d = await api('/api/admin/plugins');
  const p = d.plugins.find(x => x.id === id);
  if (!p) { c.insertAdjacentHTML('beforeend', '<div class="empty">Okänt tillägg.</div>'); return; }
  const s = p.status || {};
  c.insertAdjacentHTML('beforeend', `
    <section class="adm-card"><div class="adm-card-head"><h3>${esc(p.icon)} ${esc(p.name)} ${pluginStatePill(p)}</h3><p class="muted">${esc(p.desc)}</p></div>
      <div class="adm-card-body">
        <div class="muted small">${s.exists ? `Container <code>${esc(s.name || id)}</code>${s.hostPort ? ` · port ${s.hostPort}` : ''} · ${esc(s.image || '')} · ${esc(PLUGIN_STATE[s.state] || s.state || '')}${s.started ? ` sedan ${new Date(s.started).toLocaleString(LOCALE)}` : ''}` : 'Containern finns inte – installera om.'}</div>
        <div class="adm-actions">
          ${pluginUiUrl(p) ? `<a class="btn btn-primary" href="${pluginUiUrl(p)}" target="_blank" rel="noopener">Öppna ${esc(p.name)}</a>` : ''}
          ${p.adopted ? `<button class="btn" data-pact="wire">Koppla ihop</button><button class="btn" data-pact="restart">Starta om</button>
          <button class="btn ghost" data-pact="remove">Ta bort från menyn</button>` : `<button class="btn" data-pact="update">Uppdatera</button><button class="btn" data-pact="restart">Starta om</button>
          <button class="btn ghost btn-danger" data-pact="remove">Avinstallera</button>`}
        </div>
        <div class="pjob"></div>
      </div></section>
    ${!p.adopted && (Object.keys(p.fields || {}).length || Object.keys(p.needs || {}).length) ? `<section class="adm-card"><div class="adm-card-head"><h3>Inställningar</h3><p class="muted">Sparas och tillämpas – containern skapas om och kopplas ihop igen.</p></div>
      <div class="adm-card-body" id="pSettings">${pluginFieldsHtml(p)}<div class="adm-actions"><button class="btn btn-primary" data-pact="apply">Spara och tillämpa</button></div></div></section>` : ''}`);
  c.addEventListener('click', async e => {
    const b = e.target.closest('[data-pact]'); if (!b) return;
    const act = b.dataset.pact, out = $('.pjob', c);
    try {
      if (act === 'remove') {
        if (!confirm(p.adopted ? `Ta bort ${p.name} från menyn? Containern påverkas inte.` : `Avinstallera ${p.name}? Containern tas bort; inställningarna ligger kvar i config-mappen.`)) return;
        await api(`/api/admin/plugins/${id}`, { method: 'DELETE' });
        toast(`${p.name} är avinstallerat`);
        await loadPluginTabs();
        return showAdminTab('plugins');
      }
      if (act === 'restart') { await api(`/api/admin/plugins/${id}/restart`, { method: 'POST' }); toast('Startar om'); return; }
      const path = act === 'apply' ? 'install' : act === 'wire' ? 'wire' : 'update';
      await api(`/api/admin/plugins/${id}/${path}`, { method: 'POST', body: { settings: act === 'apply' ? pluginFieldValues($('#pSettings')) : {} } });
      const j = await followPluginJob(id, out);
      toast(j && j.ok ? 'Klart' : 'Misslyckades – se loggen', !(j && j.ok));
    } catch (err) { toast(err.message, true); }
  });
}
