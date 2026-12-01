// G (browser): the admin's plugin pages in headless Chromium against the sandbox Rularr. Screenshots in /out.
'use strict';
const { chromium } = require('playwright');
const R = 'http://rtb-rularr:8585';
const results = [];
const check = (name, ok, extra = '') => { results.push(ok); console.log(`${ok ? '✓' : '✗'} G-ui ${name}${extra ? ' – ' + extra : ''}`); };

async function signIn(page, u, pw) {
  await page.goto(R + '/');
  await page.fill('#loginForm input[name=username]', u);
  await page.fill('#loginForm input[name=password]', pw);
  await page.press('#loginForm input[name=password]', 'Enter');
  await page.waitForTimeout(2500);
}

(async () => {
  const browser = await chromium.launch();
  const errors = [];
  const ctx = await browser.newContext({ viewport: { width: 1400, height: 1000 }, locale: 'sv-SE' });
  const page = await ctx.newPage();
  page.on('pageerror', e => errors.push(e.message));
  page.on('dialog', d => d.accept());

  // an ordinary user has no admin button
  await signIn(page, 'vanlig', 'vanlig');
  await page.click('#userBtn');
  check('vanlig användare: ingen admin-knapp', await page.getAttribute('#adminBtn', 'hidden') !== null);
  await ctx.clearCookies();

  await signIn(page, 'ptest', 'ptest');
  await page.click('#userBtn');
  await page.click('#adminBtn');
  await page.waitForSelector('#adminNav button[data-tab="plugins"]', { timeout: 15000 });
  check('fliken Tillägg finns', true);
  await page.waitForSelector('#adminNav button[data-tab="plugin:lidarr"]', { timeout: 15000 }).catch(() => {});
  check('installerade tillägg får egna flikar', await page.locator('#adminNav button[data-tab="plugin:lidarr"]').count() === 1 && await page.locator('#adminNav button[data-tab="plugin:notifiarr"]').count() === 1);
  await page.click('#adminNav button[data-tab="plugins"]');
  await page.waitForSelector('.plugin-grid [data-plugin]');
  check('fem kort', await page.locator('[data-plugin]').count() === 5);
  check('stackbeskrivning visas', /rtb_default/.test(await page.locator('#adminBody').innerText()));
  check('FlareSolverr: "Finns redan" + Koppla ihop', await page.locator('[data-plugin="flaresolverr"] [data-wire]').count() === 1);
  check('Recyclarr: Installera-knapp', await page.locator('[data-plugin="recyclarr"] [data-install]').count() === 1);
  await page.screenshot({ path: '/out/tillagg.png', fullPage: true });

  // wire the stack's own FlareSolverr from its card
  await page.click('[data-plugin="flaresolverr"] [data-wire]');
  await page.waitForFunction(() => /Klart|för hand|Fel/.test((document.querySelector('[data-plugin="flaresolverr"] .pjob') || {}).textContent || ''), null, { timeout: 120000 });
  check('Koppla ihop visar logg', /Klart ✓|Finns redan/.test(await page.locator('[data-plugin="flaresolverr"] .pjob').innerText()), await page.locator('[data-plugin="flaresolverr"] .pjob').innerText());

  // install Recyclarr from its card → it opens its own tab
  await page.click('[data-plugin="recyclarr"] [data-install]');
  await page.waitForSelector('#adminNav button[data-tab="plugin:recyclarr"]', { timeout: 300000 });
  check('installera från kortet → egen flik', true);
  await page.waitForTimeout(1500);
  await page.screenshot({ path: '/out/recyclarr-flik.png', fullPage: true });
  check('fliken visar container och knappar', /rtb-recyclarr/.test(await page.locator('#adminBody').innerText()) && await page.locator('[data-pact="remove"]').count() === 1);

  // Lidarr tab: settings field + open link with the real port
  await page.click('#adminNav button[data-tab="plugin:lidarr"]');
  await page.waitForSelector('[data-pf="musicFolder"]');
  check('Lidarr: musikmapp i inställningarna', await page.inputValue('[data-pf="musicFolder"]') === '/data/media/music');
  const href = await page.locator('a.btn-primary', { hasText: 'Öppna' }).getAttribute('href');
  check('Öppna-länken har containerns port', /:\d+$/.test(href || ''), href);
  await page.screenshot({ path: '/out/lidarr-flik.png', fullPage: true });

  // uninstall Notifiarr from its tab → tab disappears
  await page.click('#adminNav button[data-tab="plugin:notifiarr"]');
  await page.waitForSelector('[data-pact="remove"]');
  await page.click('[data-pact="remove"]');
  await page.waitForSelector('#adminNav button[data-tab="plugin:notifiarr"]', { state: 'detached', timeout: 30000 }).catch(() => {});
  check('avinstallera → fliken försvinner', await page.locator('#adminNav button[data-tab="plugin:notifiarr"]').count() === 0);
  // the views were opened before: only Notifiarr may go, not Lidarr or Recyclarr
  await page.waitForTimeout(3000);
  const left = await page.evaluate(async () => (await (await fetch('/api/admin/plugins')).json()).plugins.filter(p => p.installed).map(p => p.id).sort().join(','));
  check('bara Notifiarr avinstallerades', left === 'lidarr,recyclarr', left);

  // phone width
  await page.setViewportSize({ width: 390, height: 844 });
  await page.click('#adminNav button[data-tab="plugins"]').catch(() => {});
  await page.waitForTimeout(1000);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  check('mobilbredd: ingen sidledsscroll', overflow <= 1, `${overflow}px`);
  await page.screenshot({ path: '/out/tillagg-mobil.png', fullPage: true });

  check('inga JavaScript-fel', !errors.length, errors.slice(0, 3).join(' / '));
  await browser.close();
  console.log(`G-ui: ${results.filter(Boolean).length}/${results.length} OK`);
  process.exit(results.every(Boolean) ? 0 : 1);
})().catch(e => { console.error('KRASCH G-ui', e.message); process.exit(2); });
