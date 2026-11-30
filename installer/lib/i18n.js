// Translation in terminal mode – the same dictionary as the web wizard (web/i18n-en.js).
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function load() {
  const ctx = { window: {} };
  try { vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'web', 'i18n-en.js'), 'utf8'), ctx); } catch { /* ordbok saknas */ }
  return ctx.window.I18N_EN || { exact: {}, patterns: [] };
}

module.exports = function createT(lang) {
  if (lang !== 'en') return s => s;
  const D = load();
  const EXACT = new Map(Object.entries(D.exact));
  const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const PATTERNS = [...D.patterns]
    .sort((a, b) => b[0].replace(/\{\d\}/g, '').length - a[0].replace(/\{\d\}/g, '').length)
    .map(([sv, en]) => [new RegExp('^' + esc(sv).replace(/\\\{(\d)\\\}/g, '([\\s\\S]+?)') + '$'), en]);
  function core(s, depth) {
    const hit = EXACT.get(s);
    if (hit !== undefined) return hit;
    if (depth > 3) return undefined;
    for (const [re, en] of PATTERNS) {
      const m = re.exec(s);
      if (m) return en.replace(/\{(\d)\}/g, (_, i) => t(m[Number(i) + 1], depth + 1));
    }
    return undefined;
  }
  function t(s, depth = 0) {
    s = String(s);
    if (!/[A-Za-zÅÄÖåäö]/.test(s)) return s;
    // several lines (the summary) are translated line by line
    if (depth === 0 && s.includes('\n')) {
      const whole = EXACT.get(s.trim());   // exact only – a pattern like "{0}: {1}" must not swallow several lines
      if (whole !== undefined) return s.replace(s.trim(), whole);
      return s.split('\n').map(l => t(l, 1)).join('\n');
    }
    const m = /^(\s*)([\s\S]*?)(\s*)$/.exec(s);
    const out = core(m[2], depth);
    return out === undefined ? s : m[1] + out + m[3];
  }
  return t;
};
