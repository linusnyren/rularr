'use strict';
// Languages. The interface is written in Swedish; for other languages the text on the page is translated when shown
// (also content added later), as are button texts, placeholders, tooltips and dialogs.
// The language follows the browser/computer setting: Swedish → Swedish, otherwise English. Can be changed in the user menu.
// The dictionary is in i18n-en.js: exact texts and patterns where {0}, {1} … stand for the parts that vary.
(function () {
  const KEY = 'rularr_lang';
  const SUPPORTED = ['sv', 'en'];
  let pref = 'auto';
  try { pref = localStorage.getItem(KEY) || 'auto'; } catch { /* private mode */ }
  const fromBrowser = () => {
    for (const l of navigator.languages && navigator.languages.length ? navigator.languages : [navigator.language || 'en']) {
      const base = String(l).toLowerCase().split('-')[0];
      if (SUPPORTED.includes(base)) return base;
      if (base === 'nb' || base === 'nn' || base === 'no' || base === 'da') return 'sv';   // Scandinavians read Swedish more easily
    }
    return 'en';
  };
  const LANG = SUPPORTED.includes(pref) ? pref : fromBrowser();
  const browserEn = (navigator.languages || []).find(l => /^en\b/i.test(l));
  window.LANG = LANG;
  window.LANG_PREF = SUPPORTED.includes(pref) ? pref : 'auto';
  window.LOCALE = LANG === 'sv' ? 'sv-SE' : (browserEn || 'en-US');   // dates and numbers
  window.DEC = LANG === 'sv' ? ',' : '.';                              // decimaltecken
  document.documentElement.lang = LANG;
  // the server needs the language for Seerr (titles and descriptions)
  document.cookie = `rularr_lang=${LANG}; path=/; max-age=31536000; samesite=lax`;
  window.setLanguage = l => {
    try { if (l === 'auto') localStorage.removeItem(KEY); else localStorage.setItem(KEY, l); } catch {}
    location.reload();
  };

  if (LANG === 'sv') { window.T = s => s; return; }

  const D = window.I18N_EN || { exact: {}, patterns: [] };
  const EXACT = new Map(Object.entries(D.exact));
  const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // most specific pattern first (longest fixed text), so that "Visa alla {0}" wins over "Visa {0}"
  const PATTERNS = [...D.patterns].sort((a, b) => b[0].replace(/\{\d\}/g, '').length - a[0].replace(/\{\d\}/g, '').length).map(([sv, en]) => [new RegExp('^' + esc(sv).replace(/\\\{(\d)\\\}/g, '([\\s\\S]+?)') + '$'), en]);

  function core(s, depth) {
    let out = EXACT.get(s);
    if (out !== undefined) return out;
    if (/\s{2,}|\n/.test(s)) { out = EXACT.get(s.replace(/\s+/g, ' ')); if (out !== undefined) return out; }
    if (depth > 3) return undefined;
    for (const [re, en] of PATTERNS) {
      const m = re.exec(s);
      if (m) return en.replace(/\{(\d)\}/g, (_, i) => translate(m[Number(i) + 1], depth + 1));
    }
    // lines made of several parts: "Ompackning · 4K (orörd) · DD+ 5.1 (orört)"
    if (s.includes(' · ')) {
      const parts = s.split(' · ');
      const tr = parts.map(p => translate(p, depth + 1));
      if (tr.some((p, i) => p !== parts[i])) return tr.join(' · ');
    }
    return undefined;
  }
  function translate(s, depth = 0) {
    if (!s || !/[A-Za-zÅÄÖåäö]/.test(s)) return s;
    const m = /^(\s*)([\s\S]*?)(\s*)$/.exec(s);
    const out = core(m[2], depth);
    return out === undefined ? s : m[1] + out + m[3];
  }
  window.T = s => translate(String(s));

  // ---- sidan
  const SKIP = new Set(['SCRIPT', 'STYLE', 'TEXTAREA', 'CODE', 'PRE', 'NOSCRIPT']);
  const ATTRS = ['title', 'placeholder', 'aria-label', 'alt', 'data-tip'];
  const seen = new WeakMap();
  const skipped = el => !el || SKIP.has(el.nodeName) || (el.closest && el.closest('[translate="no"]'));
  function textNode(n) {
    const v = n.nodeValue;
    if (seen.get(n) === v || skipped(n.parentNode)) return;
    const t = translate(v);
    if (t !== v) n.nodeValue = t;
    seen.set(n, n.nodeValue);
  }
  function element(el) {
    if (skipped(el)) return;
    for (const a of ATTRS) {
      const v = el.getAttribute(a);
      if (v) { const t = translate(v); if (t !== v) el.setAttribute(a, t); }
    }
    if (el.nodeName === 'INPUT' && (el.type === 'button' || el.type === 'submit') && el.value) el.value = translate(el.value);
    const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
    for (let n = w.nextNode(); n; n = w.nextNode()) {
      if (n.nodeType === 3) textNode(n);
      else if (SKIP.has(n.nodeName)) { /* children are skipped via skipped() */ }
      else for (const a of ATTRS) { const v = n.getAttribute(a); if (v) { const t = translate(v); if (t !== v) n.setAttribute(a, t); } }
    }
  }
  const mo = new MutationObserver(list => {
    for (const r of list) {
      if (r.type === 'characterData') textNode(r.target);
      else if (r.type === 'attributes') { const v = r.target.getAttribute(r.attributeName); if (v) { const t = translate(v); if (t !== v) r.target.setAttribute(r.attributeName, t); } }
      else for (const n of r.addedNodes) { if (n.nodeType === 3) textNode(n); else if (n.nodeType === 1) element(n); }
    }
  });
  mo.observe(document.documentElement, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ATTRS });
  document.addEventListener('DOMContentLoaded', () => element(document.body));

  // ---- dialogrutor
  const oAlert = window.alert.bind(window), oConfirm = window.confirm.bind(window), oPrompt = window.prompt.bind(window);
  window.alert = m => oAlert(translate(String(m)));
  window.confirm = m => oConfirm(translate(String(m)));
  window.prompt = (m, d) => oPrompt(translate(String(m)), d);
})();
