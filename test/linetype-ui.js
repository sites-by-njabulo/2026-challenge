'use strict';
/* Browser test for the phone types control and tags (Leads page, lead page, call queue rows). Pretend PhoneValidator server, no real key.
   Run: node --no-warnings test/linetype-ui.js */
const fs = require('node:fs');
const path = require('node:path');
const puppeteer = require('C:/Users/Admin1/webdesign-landing/My websites/My Projects/Projects/AI Video Editor/tools/node_modules/puppeteer-core');
const SHOTS = path.join(__dirname, 'shots'); fs.mkdirSync(SHOTS, { recursive: true });
const PORT = 4395, BASE = 'http://127.0.0.1:' + PORT;
const PW = 'lt-ui-' + Math.random().toString(36).slice(2, 10), SETUP_TOKEN = 'setup-' + Math.random().toString(36).slice(2, 12);
const PV_LIVE = 'pv_live_' + Math.random().toString(36).slice(2, 12);
delete process.env.DATABASE_URL;
Object.assign(process.env, { TEST_PGLITE: '1', APP_SECRET: 'lt-ui-app-secret-' + Math.random().toString(36).slice(2, 14), SETUP_TOKEN, CRON_SECRET: 'lt-ui-cron-secret-1234', PHONEVALIDATOR_BASE: 'http://127.0.0.1:4394' });
delete process.env.PHONEVALIDATOR_API_KEY;
const { createServer, app } = require('../dev-server.js');
const db = app.db;
const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const results = [];
const check = (name, cond, extra) => { results.push({ name, ok: !!cond }); console.log((cond ? 'PASS ' : 'FAIL ') + name + (cond ? '' : '  <-- ' + JSON.stringify(extra))); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  const pv = await require('./linetype-mock.js').startMock(4394, [PV_LIVE]);
  const srv = createServer();
  await new Promise((resolve) => srv.listen(PORT, '127.0.0.1', resolve));
  const browser = await puppeteer.launch({ executablePath: EDGE, headless: 'new', args: ['--no-sandbox'] });
  const errors = [];
  try {
    const page = await browser.newPage();
    page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
    page.on('console', (m) => { if (m.type() === 'error' && !/fonts\.(googleapis|gstatic)|ERR_(INTERNET|NAME|CONNECTION)|Failed to load resource/.test(m.text())) errors.push('console: ' + m.text()); });
    await page.setViewport({ width: 1366, height: 900 });
    const shot = (n) => page.screenshot({ path: path.join(SHOTS, n + '.png') });
    await page.goto(BASE + '/', { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#pw');
    await page.type('#pw', PW); await page.type('#setup-code', SETUP_TOKEN); await page.keyboard.press('Enter');
    await page.waitForSelector('#app');
    await page.evaluate(async () => {
      const mk = (b) => fetch('/api/leads', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ city: 'Linetown', state: 'PA', ...b }) }).then((r) => r.json());
      await mk({ business_name: 'Mobile Owner Plumbing', phone: '(555) 990-1230', owner_name: 'Pat Lee' });
      await mk({ business_name: 'Landline Owner Plumbing', phone: '(555) 990-1234', owner_name: 'Kim Fox' });
      await mk({ business_name: 'Voip Owner Plumbing', phone: '(555) 990-1235', owner_name: 'Sam Cole' });
      await mk({ business_name: 'Dead Number Plumbing', phone: '(555) 990-1237', owner_name: 'Al Dee' });
      await mk({ business_name: 'Mobile Two Plumbing', phone: '(555) 990-1231', owner_name: 'Jo Mae' });
      await mk({ business_name: 'No Phone Plumbing', owner_name: 'Nan Ode' });
    });
    await page.evaluate(() => { location.hash = '#/leads'; });
    await page.waitForSelector('.linecheck:not([hidden])', { timeout: 8000 });
    const text = () => page.$eval('.linecheck', (e) => e.innerText.replace(/\s+/g, ' ').trim());
    let t = await text();
    check('with no key the box says to add PHONEVALIDATOR_API_KEY in Vercel and both buttons are off', /0 of 5 checked/.test(t) && /Add PHONEVALIDATOR_API_KEY in Vercel, then redeploy/.test(t) && await page.$eval('.linecheck-actions', (e) => [...e.querySelectorAll('button')].filter((b) => b.offsetParent).every((b) => b.disabled)), t);
    await shot('lt-01-no-key');
    process.env.PHONEVALIDATOR_API_KEY = PV_LIVE;
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('.linecheck:not([hidden])');
    await page.waitForFunction(() => /Balance/.test(document.querySelector('.linecheck').innerText), { timeout: 8000 });
    t = await text();
    check('with a live key the box shows the balance and 5 numbers to check', /Balance \$10\.0000/.test(t) && /5 numbers still to check/.test(t), t);
    await page.evaluate(() => [...document.querySelectorAll('.linecheck button')].find((b) => b.textContent === 'Test 5').click());
    await page.waitForFunction(() => /5 of 5 checked/.test(document.querySelector('.linecheck').innerText), { timeout: 15000 });
    t = await text();
    check('Test 5 checks the five numbers and shows the counts', /Mobile 2/.test(t) && /Landline 1/.test(t) && /VoIP 1/.test(t) && /Invalid 1/.test(t), t);
    await page.waitForSelector('.chip.line');
    const chips = await page.$$eval('table.t tbody tr', (rows) => Object.fromEntries(rows.map((r) => [r.querySelector('a').textContent, [...r.querySelectorAll('.chip.line')].map((c) => c.textContent + '|' + c.title)])));
    check('the Leads table tags each row: Mobile, Landline, VoIP (provider in the tooltip), Invalid number, none for no phone', chips['Mobile Owner Plumbing'][0].startsWith('Mobile') && chips['Landline Owner Plumbing'][0].startsWith('Landline') && /^VoIP\|VoIP: Google Voice/.test(chips['Voip Owner Plumbing'][0]) && chips['Dead Number Plumbing'][0].startsWith('Invalid number') && chips['No Phone Plumbing'].length === 0, chips);
    const dot = await page.$eval('.chip.line-mobile', (e) => getComputedStyle(e, '::before').backgroundColor);
    check('the Mobile tag has a green dot', dot === 'rgb(10, 125, 90)', dot);
    await shot('lt-02-leads-tagged');
    // filter + sort
    await page.evaluate(() => { document.querySelector('details.filters > summary') && (document.querySelector('details.filters').open = true); });
    const pick = async (label, value) => { await page.evaluate((l, v) => { const s = [...document.querySelectorAll('select')].find((x) => x.getAttribute('aria-label') === l || x.options[0].textContent === l); s.value = v; s.dispatchEvent(new Event('change')); }, label, value); await sleep(600); };
    await pick('Phone type: any', 'mobile');
    const names = async () => page.$$eval('table.t tbody tr td:first-child a', (a) => a.map((x) => x.textContent));
    let n = await names();
    check('the Phone type filter shows only the two mobile leads', n.length === 2 && n.every((x) => /^Mobile/.test(x)), n);
    await pick('Phone type: any', '');
    await pick('Sort', 'mobile');
    n = await names();
    check('Mobile first sort lists mobile (owner known) first and the invalid number last', /^Mobile/.test(n[0]) && /^Mobile/.test(n[1]) && /Voip/.test(n[2]) && /^Dead/.test(n[n.length - 1]) , n);
    // lead page
    const id = await page.evaluate(async () => (await fetch('/api/leads?q=Voip').then((r) => r.json())).rows[0].id);
    await page.evaluate((i) => { location.hash = '#/lead/' + i; }, id);
    await page.waitForSelector('.s-info .chip.line');
    check('the lead page shows the tag next to the phone number', await page.$eval('.s-info dl', (e) => /VoIP/.test(e.innerText)), 1);
    await shot('lt-03-lead-page');
    // call queue rows
    await page.evaluate(() => { location.hash = '#/calls'; });
    await page.waitForSelector('.row .who a');
    const rowsText = await page.$$eval('.row .who', (r) => r.map((x) => x.innerText.replace(/\s+/g, ' ')));
    check('call queue rows carry the tag too', rowsText.some((x) => /Mobile Owner Plumbing/.test(x) && /Mobile/.test(x.replace('Mobile Owner Plumbing', ''))), rowsText.slice(0, 4));
    await shot('lt-04-calls');
    // run all with nothing left
    await page.evaluate(() => { location.hash = '#/leads'; });
    await page.waitForSelector('.linecheck:not([hidden])');
    await page.waitForFunction(() => /Every number is checked/.test(document.querySelector('.linecheck').innerText), { timeout: 8000 });
    check('when everything is checked the buttons are off and it says so', await page.$eval('.linecheck-actions', (e) => [...e.querySelectorAll('button')].filter((b) => b.offsetParent).every((b) => b.disabled)), 1);
    check('no script errors on the way', errors.length === 0, errors);
    check('the key never reached the browser', !(await page.content()).includes(PV_LIVE), 1);
  } catch (e) { check('UI run crashed', false, e.stack); } finally {
    await browser.close(); srv.close(); pv.close();
    try { await db.close(); } catch (e) { /* ignore */ }
    const bad = results.filter((x) => !x.ok);
    console.log('\n' + (results.length - bad.length) + ' passed, ' + bad.length + ' failed. Screenshots in ' + SHOTS);
    process.exit(bad.length ? 1 : 0);
  }
})();
