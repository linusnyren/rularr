#!/usr/bin/env node
// Skapar web/indexers.json – privata och halvprivata sökkällor i Prowlarr med de fält de kräver.
// Användning: node tools/gen-indexers.js http://localhost:9696 <prowlarr-api-nyckel>
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const [url, key] = process.argv.slice(2);
if (!url || !key) { console.error('node tools/gen-indexers.js <prowlarr-url> <api-nyckel>'); process.exit(1); }
const SKIP = /^(definitionFile|baseUrl|baseSettings\.|torrentBaseSettings\.|apiPath|vipExpiration)/;
(async () => {
  const r = await fetch(url.replace(/\/$/, '') + '/api/v1/indexer/schema', { headers: { 'X-Api-Key': key } });
  const schema = await r.json();
  const list = schema
    .filter(s => s.privacy !== 'public' && s.protocol === 'torrent')   // stacken har ingen Usenet-klient
    .map(s => ({
      name: s.name,
      privacy: s.privacy,
      protocol: s.protocol,
      fields: s.fields
        .filter(f => !SKIP.test(f.name) && ['textbox', 'password'].includes(f.type) && !f.advanced)
        .map(f => ({ name: f.name, label: f.label || f.name, type: f.type === 'password' ? 'password' : 'text', ...(f.helpText ? { help: f.helpText.slice(0, 160) } : {}) })),
    }))
    .filter(s => s.fields.length)
    .sort((a, b) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base' }));
  fs.writeFileSync(path.join(__dirname, '..', 'web', 'indexers.json'), JSON.stringify(list));
  console.log(`${list.length} sökkällor → web/indexers.json`);
})().catch(e => { console.error(e.message); process.exit(1); });
