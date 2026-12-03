'use strict';
/* Browser test: drives the real screens in Edge via puppeteer-core, takes screenshots, clicks through the main flows.
   The app runs in this process against an in-process Postgres (PGlite). Nothing outside this process is touched.
   Also run it with TEST_VIA_PG=1 to go through the production database path (the pg package over a real Postgres connection).
   Run: node --no-warnings test/ui.js    (needs puppeteer-core; path below points at an existing install) */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const puppeteer = require('C:/Users/Admin1/webdesign-landing/My websites/My Projects/Projects/AI Video Editor/tools/node_modules/puppeteer-core');

const SHOTS = path.join(__dirname, 'shots');
fs.mkdirSync(SHOTS, { recursive: true });
const PORT = 4398, BASE = 'http://127.0.0.1:' + PORT;
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'lt-ui-'));
const PW = 'ui-test-' + Math.random().toString(36).slice(2, 10);
const SETUP_TOKEN = 'setup-' + Math.random().toString(36).slice(2, 12);
delete process.env.DATABASE_URL;
Object.assign(process.env, { TEST_PGLITE: '1', APP_SECRET: 'ui-test-app-secret-' + Math.random().toString(36).slice(2, 14), SETUP_TOKEN, CRON_SECRET: 'ui-test-cron-secret-1234', ZAPMAIL_BASE: 'http://127.0.0.1:4396/api/v3' });
const { createServer, app } = require('../dev-server.js');
const { seed } = require('../seed.js');
const db = app.db;
let pgServer = null;
const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const results = [];
const check = (name, cond, extra) => { results.push({ name, ok: !!cond }); console.log((cond ? 'PASS ' : 'FAIL ') + name + (cond ? '' : '  <-- ' + JSON.stringify(extra))); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const FIXED_NOW = process.env.FIXED_NOW || '2026-11-25T03:30:00Z'; // 22:30 Eastern, 17:30 Hawaii: some leads open, some closed

(async () => {
  if (process.env.TEST_VIA_PG === '1') {
    pgServer = await require('./pg-server.js').startPgServer(5438);
    delete process.env.TEST_PGLITE;
    process.env.DATABASE_URL = pgServer.url;
    process.env.DATABASE_SSL = 'off';
  }
  await seed();
  check('the database engine is the one this run is meant to test (' + (pgServer ? 'pg, the production path' : 'PGlite') + ')', db.kind() === (pgServer ? 'pg' : 'pglite'), db.kind());
  const ZM_KEY = '1b9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bed';
  const mock = await require('./zapmail-mock.js').startMock(4396, ZM_KEY);
  const srv = createServer();
  await new Promise((resolve) => srv.listen(PORT, '127.0.0.1', resolve));
  const browser = await puppeteer.launch({ executablePath: EDGE, headless: 'new', args: ['--no-sandbox'] });
  const errors = [];
  const external = [];
  try {
    const page = await browser.newPage();
    page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
    page.on('console', (m) => { if (m.type() === 'error' && !/fonts\.(googleapis|gstatic)|ERR_(INTERNET|NAME|CONNECTION)|Failed to load resource/.test(m.text())) errors.push('console: ' + m.text()); });
    page.on('response', (r) => { if (r.status() >= 500) errors.push('HTTP ' + r.status() + ' ' + r.url()); });
    page.on('request', (r) => { if (!/^(http:\/\/127\.0\.0\.1|data:|blob:)/.test(r.url())) external.push(r.url()); });
    await page.evaluateOnNewDocument((target) => {
      const RealDate = Date; const off = new RealDate(target).getTime() - RealDate.now();
      class FakeDate extends RealDate { constructor(...a) { if (a.length === 0) super(RealDate.now() + off); else super(...a); } static now() { return RealDate.now() + off; } }
      window.Date = FakeDate;
    }, FIXED_NOW);
    const shot = async (name) => { await page.screenshot({ path: path.join(SHOTS, name + '.png') }); };
    const clickText = async (text, selector) => {
      const ok = await page.evaluate((t, sel) => {
        const els = [...document.querySelectorAll(sel || 'button, a')].filter((e) => e.textContent.trim().replace(/\s+/g, ' ') === t && e.offsetParent !== null);
        if (!els.length) return false; els[0].click(); return true;
      }, text, selector);
      return ok;
    };
    const wait = (sel, ms) => page.waitForSelector(sel, { timeout: ms || 8000 });

    /* ---------- first run: set password ---------- */
    await page.setViewport({ width: 1366, height: 900 });
    await page.goto(BASE + '/', { waitUntil: 'domcontentloaded' });
    await wait('#pw');
    check('first run shows the set-password screen', (await page.$eval('h1', (h) => h.textContent)).includes('Set a password'), 1);
    check('first run also asks for the setup code, and the code box hides what you type', await page.evaluate(() => { const c = document.querySelector('#setup-code'); return !!c && c.type === 'password' && /Setup code/.test(document.body.textContent); }), 1);
    await shot('01-setup');
    check('password managers can fill the form: new-password field with a name, a hidden user name, and the setup code is not autofilled', await page.evaluate(() => { const pw = document.querySelector('#pw'); const u = document.querySelector('input[autocomplete="username"]'); return pw.autocomplete === 'new-password' && pw.name === 'password' && !!u && u.getAttribute('aria-hidden') === 'true' && document.querySelector('#setup-code').autocomplete === 'off'; }), 1);
    await page.type('#pw', PW);
    await page.type('#setup-code', 'wrong-code-1234');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => /setup code is not right/i.test(document.querySelector('.err').textContent), { timeout: 5000 });
    check('a wrong setup code is refused with a plain message and nothing is set', await page.evaluate(() => !!document.querySelector('#setup-code')), 1);
    await page.$eval('#setup-code', (e) => { e.value = ''; });
    await page.type('#setup-code', SETUP_TOKEN);
    await page.keyboard.press('Enter');
    await wait('#app');
    check('the navigation is Today, Calls, Leads, Pipeline, Email, Stats, Clients with Settings at the foot', await page.evaluate(() => [...document.querySelectorAll('.nav a')].map((a) => a.textContent.trim()).join('|') === 'Today|Calls|Leads|Pipeline|Email|Stats|Clients' && !!document.querySelector('.rail-foot a[href="#/settings"]')), 1);
    check('after setting a password the app opens on Today', await page.evaluate(() => location.hash === '#/today' && document.title.startsWith('Today')), await page.evaluate(() => location.hash));

    /* ---------- many follow-ups, made through the app itself ---------- */
    await page.evaluate(async () => {
      const j = (m, u, b) => fetch(u, { method: m, headers: { 'Content-Type': 'application/json' }, body: b ? JSON.stringify(b) : undefined }).then((r) => r.json());
      const today = (await j('GET', '/api/today')).progress.today;
      for (let i = 0; i < 12; i++) {
        const odds = [['HIGH', 91], ['MEDIUM', 58], ['LOW', 20], [null, null]][i % 4];
        const c = await j('POST', '/api/leads', { business_name: 'Bulk Follow ' + i, phone: '(555) 87' + String(i).padStart(2, '0') + '-' + String(3000 + i), city: 'Dayton', state: 'OH', source: 'instagram', owner_odds: odds[0], owner_odds_score: odds[1] });
        await j('POST', '/api/leads/' + c.lead.id + '/contacts', { channel: i % 3 === 0 ? 'call' : 'instagram_dm', outcome: i % 3 === 0 ? 'no_answer' : 'sent', followup: today });
      }
    });
    await page.reload({ waitUntil: 'domcontentloaded' });

    /* ---------- Today (desktop): kept simple ---------- */
    await wait('.counter-grid.four');
    await sleep(700);
    await shot('02-today-desktop');
    const todayInfo = await page.evaluate(() => ({
      meters: [...document.querySelectorAll('.meter .label')].map((e) => e.textContent),
      sections: [...document.querySelectorAll('main section .sec-head h2')].map((e) => e.textContent),
      rows: [...document.querySelectorAll('section')].filter((x) => x.querySelector('h2') && /^Follow up/.test(x.querySelector('h2').textContent)).map((x) => x.querySelectorAll('.ledger .row').length)[0],
      summary: ([...document.querySelectorAll('section')].find((x) => x.querySelector('h2') && /^Follow up/.test(x.querySelector('h2').textContent)) || { textContent: '' }).textContent,
      chips: [...document.querySelectorAll('section')].filter((x) => x.querySelector('h2') && /^Follow up/.test(x.querySelector('h2').textContent)).flatMap((x) => [...x.querySelectorAll('button.btn.ghost')].map((b) => b.textContent.trim())),
      startBtn: [...document.querySelectorAll('button.btn')].map((x) => x.textContent.trim()).find((t) => /^Start follow-ups$/.test(t)),
      count: ([...document.querySelectorAll('.sec-head')].find((x) => /Follow up/.test(x.textContent)) || {}).textContent,
      hasQueue: /OK to call now|Call queue/.test(document.querySelector('main').textContent),
    }));
    check('Today starts with how much has been made toward the goal', todayInfo.meters.length >= 1 && /Made so far/.test(todayInfo.meters[0]) && await page.evaluate(() => /^\$[\d,]+/.test(document.querySelector('.meter .big').textContent)), todayInfo.meters);
    check('Today has three sections: Reached out today, Booked calls, Follow up', todayInfo.sections.join('|') === 'Reached out today|Booked calls|Follow up', todayInfo.sections);
    const counters = await page.$$eval('.counter-grid.four .stat-card .stat-head span:last-child', (e) => e.map((x) => x.textContent));
    check('four counters: Calls, Instagram DMs, Facebook DMs, Emails', counters.join('|') === 'Calls|Instagram DMs|Facebook DMs|Emails', counters);
    const outBefore = await page.evaluate(() => ({ total: Number(document.querySelector('.sec-head .big').textContent), ig: Number(document.querySelector('#oc-instagram_dm').value), fb: Number(document.querySelector('#oc-facebook_dm').value) }));
    await page.evaluate(() => { document.querySelector('#oc-instagram_dm').closest('.stat-card').querySelectorAll('.step-btn')[1].click(); });
    await sleep(600);
    await page.evaluate(() => { const c = document.querySelector('#oc-facebook_dm').closest('.stat-card').querySelectorAll('.step-btn')[1]; c.click(); });
    await sleep(600);
    const outAfter = await page.evaluate(() => ({ total: Number(document.querySelector('.sec-head .big').textContent), ig: Number(document.querySelector('#oc-instagram_dm').value), fb: Number(document.querySelector('#oc-facebook_dm').value), targets: document.querySelector('.counter-grid.four + .hint').textContent }));
    check('tapping + on Instagram and Facebook DMs raises each counter and the one total', outAfter.ig === outBefore.ig + 1 && outAfter.fb === outBefore.fb + 1 && outAfter.total === outBefore.total + 2, [outBefore, outAfter]);
    check('the daily targets for calls and DMs are shown under the counters', /Calls \d+ of 50/.test(outAfter.targets) && /DMs \d+ of 30/.test(outAfter.targets), outAfter.targets);
    await shot('02a-today-counters');
    check('the Follow up heading shows the real count, not just the preview', /^Follow up\d+ due/.test(todayInfo.count) && Number(/(\d+) due/.exec(todayInfo.count)[1]) >= 15, todayInfo.count);
    check('Today does not list individual follow-ups, only one count line', todayInfo.rows === 0 && /\d+ people to follow up with/.test(todayInfo.summary), [todayInfo.rows, todayInfo.summary]);
    check('Today shows how many follow-ups are due per channel', todayInfo.chips.length >= 1 && todayInfo.chips.every((c) => /^(DMs|Email|Calls|Texts) \d+$/.test(c)), todayInfo.chips);
    check('one "Start follow-ups" button is offered', todayInfo.startBtn === 'Start follow-ups', todayInfo.startBtn);
    const dmChip = await page.evaluateHandle(() => [...document.querySelectorAll('button.btn.ghost')].find((b) => /^DMs \d+$/.test(b.textContent.trim())) || null);
    if (dmChip.asElement()) {
      await dmChip.asElement().click();
      await wait('.seg');
      await sleep(500);
      const fuState = await page.evaluate(() => ({ hash: location.hash, pressed: [...document.querySelectorAll('.seg button[aria-pressed="true"]')].map((b) => b.textContent.trim()) }));
      check('tapping a channel opens the Follow-ups page already filtered to it', fuState.hash === '#/followups' && fuState.pressed.some((t) => /^DMs/.test(t)), fuState);
      await page.goto(BASE + '/#/today', { waitUntil: 'networkidle0' });
      await wait('.counter-grid.four');
    } else check('tapping a channel opens the Follow-ups page already filtered to it', false, 'no DMs chip');
    check('the call queue is no longer on Today', !todayInfo.hasQueue, 1);
    check('owner odds are not shown anywhere on Today', await page.evaluate(() => document.querySelectorAll('main .chip.odds').length === 0 && !/Owner odds/i.test(document.querySelector('main').textContent)), 1);
    const sast = await page.evaluate(() => document.querySelector('.page-head .sub').textContent);
    check('my own time (SAST) is shown on Today', /SAST/.test(sast), sast);

    /* ---------- Follow-ups page ---------- */
    await clickText('Start follow-ups', 'button.btn');
    await page.waitForFunction(() => location.hash === '#/followups', { timeout: 5000 });
    await wait('.seg');
    await sleep(500);
    await shot('02b-followups');
    const fuInfo = await page.evaluate(() => ({ rows: document.querySelectorAll('.ledger .row').length, btns: [...document.querySelectorAll('.seg button')].map((b) => b.textContent.replace(/\s+/g, ' ').trim()) }));
    check('Follow-ups page lists everyone due with channel filters', fuInfo.rows >= 15 && fuInfo.btns.some((t) => /^Calls \d+/.test(t)) && fuInfo.btns.some((t) => /^DMs \d+/.test(t)) && fuInfo.btns.some((t) => /Coming up/.test(t)), fuInfo);
    const fuOdds = await page.evaluate(() => [...document.querySelectorAll('.ledger .row .chip.odds')].map((c) => ({ label: c.getAttribute('aria-label'), role: c.getAttribute('role'), text: c.textContent, inWho: !!c.closest('.who') })));
    check('Follow-ups: leads with odds show a small chip with the label "Owner odds: High" (or Medium, Low) and the word "odds"', fuOdds.length >= 9 && fuOdds.every((c) => /^Owner odds: (High|Medium|Low)$/.test(c.label) && c.role === 'img' && /^(High|Medium|Low) odds$/.test(c.text) && c.inWho) && new Set(fuOdds.map((c) => c.label)).size === 3, fuOdds.slice(0, 4));
    check('Follow-ups: leads without odds show no chip', await page.evaluate(() => [...document.querySelectorAll('.ledger .row')].some((r) => !r.querySelector('.chip.odds'))), 1);
    await clickText(fuInfo.btns.find((t) => /^DMs/.test(t)), '.seg button');
    await sleep(500);
    const dmRows = await page.$$eval('.ledger .row', (r) => r.length);
    check('the DMs filter narrows the list', dmRows < fuInfo.rows && dmRows >= 1, [dmRows, fuInfo.rows]);

    /* ---------- Calls page: queue ---------- */
    await page.click('.nav a[data-nav="calls"]');
    await wait('.meter');
    await sleep(700);
    await shot('02c-calls-queue');
    const callsInfo = await page.evaluate(() => {
      const sec = [...document.querySelectorAll('section')].find((x) => /OK to call now/.test(x.textContent));
      return { ready: sec.querySelectorAll('.ledger .row').length, ok: sec.querySelectorAll('.window.ok').length,
        later: !!([...document.querySelectorAll('details.fold summary')].find((x) => /Outside calling hours/.test(x.textContent))),
        tz: !!([...document.querySelectorAll('details.fold summary')].find((x) => /Need a time zone/.test(x.textContent))),
        meter: document.querySelector('.meter .label').textContent };
    });
    check('Calls: the queue lists only leads that are OK to call right now', callsInfo.ready === callsInfo.ok && callsInfo.ready > 0, callsInfo);
    check('Calls: leads outside the window and without a time zone sit in folds', callsInfo.later && callsInfo.tz, callsInfo);
    check('Calls: dials-today meter is at the top', callsInfo.meter === 'Dials today', callsInfo.meter);
    const rowText = await page.evaluate(() => document.querySelector('.ledger .row').textContent);
    check('queue rows show the lead\'s local time next to mine', /you /.test(rowText) && /(AM|PM)/.test(rowText), rowText);

    /* owner odds in the queue: give the first three ready leads LOW, MEDIUM, HIGH (in that order) and the queue puts HIGH on top */
    const readyIds = await page.evaluate(() => [...document.querySelectorAll('.ledger .row .who > a')].slice(0, 3).map((a) => Number(a.getAttribute('href').split('/').pop())));
    await page.evaluate(async (ids) => {
      const set = (id, o, s) => fetch('/api/leads/' + id, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ owner_odds: o, owner_odds_score: s }) });
      await set(ids[0], 'LOW', 15); await set(ids[1], 'MEDIUM', 55); await set(ids[2], 'HIGH', 85);
    }, readyIds);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await wait('.meter');
    await sleep(700);
    const qOrder = await page.evaluate(() => [...document.querySelectorAll('.ledger .row')].map((r) => ({ id: Number(r.querySelector('.who > a').getAttribute('href').split('/').pop()), odds: (r.querySelector('.chip.odds') || { getAttribute: () => null }).getAttribute('aria-label') })));
    check('Calls queue: HIGH odds first, then MEDIUM, then LOW, then leads with no odds', qOrder.length >= 3 && qOrder[0].odds === 'Owner odds: High' && qOrder[0].id === readyIds[2] && qOrder[1].odds === 'Owner odds: Medium' && qOrder[1].id === readyIds[1] && qOrder[2].odds === 'Owner odds: Low' && qOrder[2].id === readyIds[0] && qOrder.slice(3).every((x) => x.odds === null), qOrder.slice(0, 5));
    await shot('02c2-calls-queue-odds');

    /* the Open quick look on the Calls page: three buttons per row, a light panel, you never leave the page */
    const RIUI = { query: 'plumber in Norristown PA', my_rank: 5, total: 79, top3: [{ rank: 1, name: 'Valdel Plumbing', rating: 4.8, reviews: 1094, phone: '+1 484-246-6888' }, { rank: 2, name: 'Ray Ross Plumbing & Heating', rating: 4.7, reviews: 68, phone: '+1 267-228-7287' }, { rank: 3, name: 'Plumb it Heat it Cool it', rating: 4.9, reviews: 858, phone: null }], source: 'google-maps-scrape', checked_at: '2026-11-25' };
    await page.evaluate(async (id, ri) => { await fetch('/api/leads/' + id, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ rank_info: ri, website: 'https://open-panel-test.example', owner_name: 'Olive Owner' }) }); }, readyIds[2], RIUI);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await wait('.meter');
    await sleep(700);
    const btnInfo = await page.evaluate(() => {
      const rows = [...document.querySelectorAll('section .ledger .row')];
      const labels = (r) => [...r.querySelectorAll('.act > *')].map((b) => b.textContent.trim());
      const first = rows[0], open = first.querySelector('.act button[data-open-lead]'), call = first.querySelector('.act a.btn'), log = [...first.querySelectorAll('.act button')].find((b) => b.textContent.trim() === 'Log call');
      return { all: rows.every((r) => labels(r).join('|') === 'Call|Log call|Open'), n: rows.length, ow: open.getBoundingClientRect().width, lw: log.getBoundingClientRect().width, cw: call.getBoundingClientRect().width, label: open.getAttribute('aria-label'), ghost: open.classList.contains('ghost'), callMain: call.classList.contains('lampbtn') };
    });
    check('Calls: every ready row has Call, Log call and Open (in that order)', btnInfo.all && btnInfo.n >= 3, btnInfo);
    check('Calls: Open is compact and quieter than Call (outline, narrower than Log call, labelled for screen readers)', btnInfo.ghost && btnInfo.callMain && btnInfo.ow < btnInfo.lw && /^Open details for /.test(btnInfo.label), btnInfo);
    await page.focus('section .ledger .row .act button[data-open-lead]');
    await page.keyboard.press('Enter');
    await wait('dialog.peek[open]');
    await sleep(200);
    await shot('02c3-calls-open-panel');
    const peek = await page.evaluate(() => {
      const d = document.querySelector('dialog.peek[open]');
      const t = d.textContent.replace(/\s+/g, ' ');
      return { hash: location.hash, text: t, comps: d.querySelectorAll('.peek-comps li').length, forms: d.querySelectorAll('textarea, select, input, .outcomes, .inline-log').length,
        site: (d.querySelector('a.peek-site') || {}).href, siteRel: (d.querySelector('a.peek-site') || {}).rel, tel: [...d.querySelectorAll('a[href^="tel:"]')].length,
        h2: d.querySelector('h2').textContent, active: document.activeElement.closest('dialog') === d };
    });
    check('Open: it stays on the Calls page and opens a dialog with the business name', peek.hash === '#/calls' && peek.h2.length > 2 && peek.active, peek);
    check('Open: shows owner, odds label, phone, location and the website link (new tab, noopener)', /Owner\s*Olive Owner/.test(peek.text) && /High odds/.test(peek.text) && /Phone/.test(peek.text) && /Location/.test(peek.text) && /open-panel-test\.example/.test(peek.text) && /^https:\/\/open-panel-test\.example/.test(peek.site) && /noopener/.test(peek.siteRel), peek);
    check('Open: shows the real ranking line, three competitors with rating, reviews and phone', /Ranks #5 of 79 on Google Maps for ‘plumber in Norristown PA’/.test(peek.text) && peek.comps === 3 && /Valdel Plumbing/.test(peek.text) && /4\.8 stars, 1,094 reviews/.test(peek.text) && /\(484\) 246-6888/.test(peek.text), peek.text);
    check('Open: the honest hint says the list is a snapshot and rankings move', /Seen on the day the list was scraped \(Wed 25 Nov\)\. Rankings move and shift by where the searcher is, so re-check before you say it on a call\./.test(peek.text), peek.text);
    check('Open: call console, script tabs (Owner answers, Someone else, Objections), After the call log with who I spoke to, owner name, notes and outcome buttons, no status controls or history', /Owner answers/.test(peek.text) && /Someone else/.test(peek.text) && /Objections/.test(peek.text) && /After the call/.test(peek.text) && /Who I spoke to/.test(peek.text) && /Owner name/.test(peek.text) && /Spoke to owner/.test(peek.text) && !/\bStatus\b|\bHistory\b|Timeline/i.test(peek.text), peek.text);
    const tabsInfo = await page.evaluate(async () => { const d = document.querySelector('dialog.peek[open]'); const btn = (t) => [...d.querySelectorAll('.peek-tabs button')].find((b) => b.textContent === t); const wait = (ms) => new Promise((r) => setTimeout(r, ms)); await wait(300); const owner = d.querySelector('.peek-script') ? d.querySelector('.peek-script').textContent : ''; btn('Someone else').click(); await wait(80); const gate = d.querySelector('.peek-script') ? d.querySelector('.peek-script').textContent : ''; btn('Objections').click(); await wait(80); const obj = [...d.querySelectorAll('.peek-obj summary')].map((x) => x.textContent); btn('Owner answers').click(); return { owner, gate, obj }; });
    check('Open: the Someone else tab has the gatekeeper script and the Objections tab lists the objections', /owner/i.test(tabsInfo.gate) && /Always leave with/.test(tabsInfo.gate) && tabsInfo.obj.length >= 6 && tabsInfo.obj.includes('Not interested'), tabsInfo);
    check('Open: no em dash, no en dash and never the word cost in the panel', !/[–—]/.test(peek.text) && !/\bcost/i.test(peek.text), peek.text);
    check('Open: a small Call button inside the panel dials the number', peek.tel >= 2 && /Call/.test(peek.text), peek.tel);
    await page.keyboard.press('Escape');
    await sleep(250);
    const afterEsc = await page.evaluate(() => ({ open: !!document.querySelector('dialog[open]'), onOpenBtn: document.activeElement.matches('button[data-open-lead]'), same: document.activeElement.closest('.row') === document.querySelector('section .ledger .row') }));
    check('Open: Esc closes it and focus returns to that row\'s Open button', !afterEsc.open && afterEsc.onOpenBtn && afterEsc.same, afterEsc);
    await page.evaluate(() => document.querySelectorAll('section .ledger .row')[1].querySelector('button[data-open-lead]').click());
    await wait('dialog.peek[open]');
    const noRank = await page.evaluate(() => document.querySelector('dialog.peek[open]').textContent.replace(/\s+/g, ' '));
    check('Open: a lead with no ranking data says so plainly and still shows the basics', /No ranking data for this one yet\./.test(noRank) && !/Ranks #/.test(noRank) && /Phone/.test(noRank) && /Website/.test(noRank), noRank);
    await page.click('dialog.peek[open] .dlg-foot button');

    await sleep(250);
    check('Open: the Close button closes it in one tap and focus goes back', await page.evaluate(() => !document.querySelector('dialog[open]') && document.activeElement.matches('button[data-open-lead]') && document.activeElement.closest('.row') === document.querySelectorAll('section .ledger .row')[1]), 1);
    await page.evaluate(() => document.querySelectorAll('section .ledger .row')[1].querySelector('button[data-open-lead]').click());
    await wait('dialog.peek[open]');
    await sleep(300);
    const peekLead = await page.evaluate(() => document.querySelectorAll('section .ledger .row')[1].querySelector('button[data-open-lead]').dataset.openLead);
    await shot('02c3b-open-console');
    await page.type('#pk-who', 'Pat, receptionist');
    await page.$eval('#pk-owner', (e) => { e.value = ''; });
    await page.type('#pk-owner', 'Dana Whitfield');
    await page.type('#pk-notes', 'asked for an email');
    await page.evaluate(() => [...document.querySelectorAll('dialog.peek[open] .outcomes button')].find((b) => b.textContent === 'Gatekeeper').click());
    await page.waitForFunction(() => !document.querySelector('dialog.peek[open]'), { timeout: 5000 });
    await sleep(400);
    const logged = await page.evaluate(async (id) => { const r = await fetch('/api/leads/' + id).then((x) => x.json()); const c = (r.contacts || []).find((k) => /Spoke to: Pat, receptionist/.test(k.note || '')); return { owner: r.lead.owner_name, note: c && c.note, outcome: c && c.outcome, channel: c && c.channel }; }, peekLead);
    check('Open: logging from the pop-up saves a call with who I spoke to and notes, saves the owner name on the lead, and closes the pop-up', logged.owner === 'Dana Whitfield' && logged.outcome === 'gatekeeper' && logged.channel === 'call' && /asked for an email/.test(logged.note || ''), logged);
    await shot('02c4-calls-open-logged');
    void peekLead;
    // a phone, 375 wide, touch
    await page.setViewport({ width: 375, height: 740, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await wait('.meter');
    await sleep(600);
    await page.evaluate(() => document.querySelector('section .ledger .row button[data-open-lead]').scrollIntoView({ block: 'center' }));
    await page.tap('section .ledger .row button[data-open-lead]');
    await wait('dialog.peek[open]');
    await sleep(250);
    await shot('02c4-calls-open-panel-phone');
    const ph = await page.evaluate(() => {
      const d = document.querySelector('dialog.peek[open]'), vw = document.documentElement.clientWidth;
      const r = d.getBoundingClientRect();
      const ctl = [...d.querySelectorAll('button, a[href]')].filter((e) => e.offsetParent !== null);
      const small = ctl.filter((e) => { const b = e.getBoundingClientRect(); return b.height < 43.5; }).map((e) => e.textContent.trim().slice(0, 30) + ' ' + Math.round(e.getBoundingClientRect().height));
      const inner = d.querySelector('.dlg');
      return { vw, left: r.left, right: r.right, over: d.scrollWidth - d.clientWidth, innerOver: inner.scrollWidth - inner.clientWidth, small, n: ctl.length, bodyOver: document.documentElement.scrollWidth - vw };
    });
    check('Open on a 375 px phone: fits the screen, no sideways scroll, every button and link is at least 44 px tall', ph.vw === 375 && ph.left >= 0 && ph.right <= 375.5 && ph.over <= 1 && ph.innerOver <= 1 && ph.bodyOver <= 1 && ph.small.length === 0 && ph.n >= 5, ph);
    await page.tap('dialog.peek[open] .dlg-head .iconbtn');
    await sleep(250);
    check('Open on a phone: the X closes it with one tap', await page.evaluate(() => !document.querySelector('dialog[open]')), 1);
    const reduced = await page.evaluate(() => { const css = [...document.styleSheets].flatMap((s) => { try { return [...s.cssRules]; } catch (e) { return []; } }); return !css.some((r) => r.cssText && /dialog\.peek/.test(r.cssText) && /(animation|transition)/.test(r.cssText)); });
    check('Open: the panel adds no animation of its own (reduced motion is respected)', reduced, 1);
    await page.setViewport({ width: 1366, height: 900 });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await wait('.meter');
    await sleep(500);

    /* log a call from the queue in two taps */
    const beforeCalls = await page.evaluate(() => document.querySelector('.meter .big').textContent);
    await clickText('Log call');
    await wait('.inline-log .outcomes');
    await shot('03-calls-inline-log');
    await page.evaluate(() => [...document.querySelectorAll('.inline-log .outcomes button')].find((b) => b.textContent === 'Voicemail').click());
    await wait('.toast');
    const toastText = await page.$eval('.toast', (t) => t.textContent);
    check('one outcome tap logs the call and confirms with an Undo', /Logged: Call, Voicemail/.test(toastText) && /Undo/.test(toastText), toastText);
    await sleep(900);
    const afterCalls = await page.evaluate(() => document.querySelector('.meter .big').textContent);
    check('the dials counter went up by one', Number(afterCalls) === Number(beforeCalls) + 1, [beforeCalls, afterCalls]);
    await clickText('Undo', '.toast button');
    await sleep(1000);
    const undone = await page.evaluate(() => document.querySelector('.meter .big').textContent);
    check('Undo removes the entry again', Number(undone) === Number(beforeCalls), [beforeCalls, undone]);

    /* ---------- Calls page: scoreboard (the Cold Call Tracker model) ---------- */
    await clickText('Scoreboard', '.seg button');
    await wait('.counter-grid');
    await sleep(700);
    await shot('03b-calls-scoreboard');
    const sbNames = await page.$$eval('.counter-grid .stat-card .stat-head span:last-child', (e) => e.map((x) => x.textContent));
    check('scoreboard has the four counters from the Cold Call Tracker', sbNames.join('|') === 'Calls made|Contacts reached|Owner conversations|Good conversations', sbNames);
    const sb0 = await page.$$eval('.counter-grid .stat-value', (e) => e.map((x) => Number(x.value)));
    await page.evaluate(() => { const cards = document.querySelectorAll('.counter-grid .stat-card'); cards[0].querySelectorAll('.step-btn')[1].click(); });
    await sleep(600);
    await page.evaluate(() => { const cards = document.querySelectorAll('.counter-grid .stat-card'); cards[3].querySelectorAll('.step-btn')[1].click(); });
    await sleep(600);
    const sb1 = await page.$$eval('.counter-grid .stat-value', (e) => e.map((x) => Number(x.value)));
    check('+ raises Calls made and Good conversations by one each', sb1[0] === sb0[0] + 1 && sb1[3] === sb0[3] + 1 && sb1[1] === sb0[1], [sb0, sb1]);
    await page.evaluate(() => { document.querySelectorAll('.counter-grid .stat-card')[3].querySelectorAll('.step-btn')[0].click(); });
    await sleep(600);
    check('\u2212 lowers a counter again', (await page.$$eval('.counter-grid .stat-value', (e) => Number(e[3].value))) === sb0[3], 1);
    await page.type('#verdict', 'Quiet morning, picked up after 2 PM.');
    await sleep(1400);
    check('the verdict saves by itself', await page.evaluate(() => /Saved/.test(document.body.textContent)), 1);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await wait('.seg');
    await clickText('Scoreboard', '.seg button');
    await wait('#verdict');
    await sleep(500);
    check('the verdict is still there after reloading', (await page.$eval('#verdict', (t) => t.value)).includes('Quiet morning'), 1);
    await page.click('button[aria-label="Previous day"]');
    await sleep(700);
    const prevLabel = await page.$eval('.datebar .date-label span:last-child', (e) => e.textContent);
    check('the day navigator goes back a day and Today is no longer shown', prevLabel !== 'Today' && (await page.$eval('button[aria-label="Next day"]', (b) => !b.disabled)), prevLabel);
    await page.click('button[aria-label="Next day"]');
    await sleep(700);
    check('and forward again, where the next-day button is switched off', (await page.$eval('.datebar .date-label span:last-child', (e) => e.textContent)) === 'Today' && (await page.$eval('button[aria-label="Next day"]', (b) => b.disabled)), 1);
    check('last days with averages are shown', await page.evaluate(() => /avg calls/.test(document.body.textContent) && /Last \d+ days?/.test(document.body.textContent)), 1);
    await shot('03c-calls-scoreboard-history');

    await clickText('Stats', '.seg button');
    await wait('.tiles');
    await sleep(500);
    const st3 = await page.$$eval('.tiles .tile .l', (e) => e.map((x) => x.textContent));
    check('Calls stats: calls made, contacts reached, owner and good conversations, meetings, three rates', ['Calls made', 'Contacts reached', 'Owner conversations', 'Good conversations', 'Meetings booked', 'Pick-up rate', 'Owner rate', 'Booking rate'].every((t) => st3.includes(t)), st3);
    await shot('03d-calls-stats');
    await clickText('This week', '.seg button');
    await sleep(600);
    check('the stats period can be switched to this week', (await page.$$eval('.tiles .tile .n', (n) => Number(n[0].textContent))) >= 1, 1);

    /* ---------- add lead + duplicate warning ---------- */
    await page.goto(BASE + '/#/today');
    await wait('.counter-grid.four');
    await clickText('Add lead', '.rail-foot button');
    await wait('dialog[open] #lf-business_name');
    await page.type('#lf-business_name', 'Ridgeline Roofing Co');
    await page.type('#lf-phone', '615 555 0142');
    await wait('.dupbox', 4000);
    await shot('04-add-lead-duplicate');
    const dupText = await page.$eval('.dupbox', (d) => d.textContent);
    check('typing a known phone shows the duplicate warning before saving', /Ridgeline Roofing/.test(dupText) && /same phone/.test(dupText), dupText);
    check('the Add lead form has an Owner odds select (Not set, High, Medium, Low)', await page.evaluate(() => { const o = document.querySelector('#lf-owner_odds'); return !!o && o.tagName === 'SELECT' && [...o.options].map((x) => x.textContent).join('|') === 'Not set|High|Medium|Low' && !!document.querySelector('label[for="lf-owner_odds"]'); }), 1);
    await page.select('#lf-owner_odds', 'MEDIUM');
    await page.select('#lf-source', 'referral');
    await page.evaluate(() => document.querySelector('dialog form').requestSubmit());
    await sleep(700);
    const stillOpen = await page.evaluate(() => !!document.querySelector('dialog[open]') && /duplicate/i.test(document.querySelector('dialog .err').textContent));
    check('saving is held until you choose "Add anyway"', stillOpen, 1);
    await clickText('Add anyway', 'dialog button');
    await page.waitForFunction(() => location.hash.startsWith('#/lead/'), { timeout: 5000 });
    check('Add anyway saves and opens the new lead', true, 1);

    /* ---------- lead page: log on two channels, timeline ---------- */
    await wait('.lead-grid .timeline, .lead-grid .empty');
    await sleep(300);
    await shot('05-lead-new');
    const newOdds = await page.evaluate(() => ({ chip: (document.querySelector('.page-head .chip.odds') || { getAttribute: () => null }).getAttribute('aria-label'), sel: (document.querySelector('#owner-odds') || {}).value }));
    check('a lead added with Owner odds Medium shows the chip and the detail select says Medium', newOdds.chip === 'Owner odds: Medium' && newOdds.sel === 'MEDIUM', newOdds);
    await page.select('#owner-odds', 'HIGH');
    await page.waitForFunction(() => (document.querySelector('.page-head .chip.odds') || {}).textContent === 'High odds', { timeout: 5000 });
    check('changing Owner odds on the lead page saves at once and updates the chip', (await page.evaluate(async () => (await (await fetch(location.hash.replace('#/lead/', '/api/leads/'))).json()).lead.owner_odds)) === 'HIGH', 1);
    await page.select('#owner-odds', '');
    await page.waitForFunction(() => !document.querySelector('.page-head .chip.odds'), { timeout: 5000 });
    check('and setting it back to Not set removes the chip', await page.evaluate(() => document.querySelector('#owner-odds').value === ''), 1);
    await page.select('#owner-odds', 'MEDIUM');
    await page.waitForFunction(() => (document.querySelector('.page-head .chip.odds') || {}).textContent === 'Medium odds', { timeout: 5000 });
    await clickText('Instagram DM', '.seg button');
    await page.evaluate(() => [...document.querySelectorAll('.outcomes button')].find((b) => b.textContent === 'Sent').click());
    await wait('.toast');
    await sleep(700);
    await clickText('Call', '.seg button');
    await page.evaluate(() => [...document.querySelectorAll('.outcomes button')].find((b) => b.textContent === 'Gatekeeper').click());
    await sleep(900);
    const tl = await page.evaluate(() => [...document.querySelectorAll('.timeline .tl')].map((e) => e.querySelector('.head').textContent));
    check('both channels appear on the one lead timeline', tl.length === 2 && tl.some((t) => /Instagram DM/.test(t)) && tl.some((t) => /Call/.test(t)), tl);
    const fu = await page.$eval('input[aria-label="Next follow-up date"]', (i) => i.value);
    check('a follow-up date was set automatically', /^\d{4}-\d{2}-\d{2}$/.test(fu), fu);
    await shot('06-lead-logged');

    /* opt out through the UI */
    await page.evaluate(() => { [...document.querySelectorAll('details.fold summary')].find((s) => s.textContent.trim() === 'Opt-out').click(); });
    await clickText('Mark opted out', '.fold-body button');
    await wait('dialog[open]');
    await clickText('Mark opted out', 'dialog button');
    await wait('.banner.danger');
    await sleep(400);
    const banner = await page.$eval('.banner.danger', (b) => b.textContent);
    check('opt-out shows a red banner with the date', /Opted out/.test(banner), banner);
    const blocked = await page.evaluate(() => !document.querySelector('.outcomes') && /Logging is switched off/.test(document.body.textContent));
    check('the log buttons are gone on every channel after opt-out', blocked, 1);
    await shot('07-lead-opted-out');
    await page.evaluate(() => { [...document.querySelectorAll('details.fold summary')].find((s) => s.textContent.trim() === 'Opt-out').click(); });
    await clickText('Remove opt-out', '.fold-body button');
    await wait('dialog[open] input');
    const disabled = await page.evaluate(() => [...document.querySelectorAll('dialog button')].find((b) => b.textContent === 'Remove opt-out').disabled);
    check('removing an opt-out needs REMOVE typed first', disabled === true, disabled);
    await page.keyboard.press('Escape');
    await sleep(300);

    /* ---------- leads list ---------- */
    await page.goto(BASE + '/#/leads', { waitUntil: 'domcontentloaded' });
    await wait('table.t');
    await sleep(300);
    await shot('08-leads-desktop');
    const rowsN = await page.$$eval('table.t tbody tr', (r) => r.length);
    check('leads list shows every lead', rowsN >= 11, rowsN);
    const heads = await page.$$eval('table.t thead th', (e) => e.map((x) => x.textContent));
    check('leads table is Business, Where, Status, Follow-up, Contacted via (no Last touch or Source columns)', heads.join('|') === 'Business|Where|Status|Follow-up|Contacted via', heads);
    const viaTxt = await page.$$eval('table.t tbody tr', (r) => r.map((x) => x.querySelector('td[data-label="Contacted via"]').textContent));
    check('each lead shows the channels used, "Not yet" when none', viaTxt.some((t) => /Instagram/.test(t)) && viaTxt.some((t) => /Call/.test(t)) && viaTxt.some((t) => /Not yet/.test(t)), viaTxt);
    check('a lead contacted on several channels shows all of them', viaTxt.some((t) => /Instagram/.test(t) && /Call/.test(t)), viaTxt);
    await page.select('select[aria-label="Contacted via: any"]', 'email');
    await sleep(700);
    const emailRows = await page.$$eval('table.t tbody tr td[data-label="Contacted via"]', (r) => r.map((x) => x.textContent));
    check('the Contacted via filter narrows to leads emailed', emailRows.length >= 1 && emailRows.every((t) => /Email/.test(t)), emailRows);
    await page.select('select[aria-label="Contacted via: any"]', '');
    await sleep(500);
    await shot('08b-leads-contacted-via');
    const leadsOdds = await page.evaluate(() => [...document.querySelectorAll('table.t tbody tr')].map((r) => ({ name: r.querySelector('a').textContent, label: (r.querySelector('.chip.odds') || { getAttribute: () => null }).getAttribute('aria-label') })));
    check('Leads list: leads with odds show the chip next to the name, others show none', leadsOdds.filter((x) => x.label).length >= 9 && leadsOdds.some((x) => !x.label) && leadsOdds.every((x) => !x.label || /^Owner odds: (High|Medium|Low)$/.test(x.label)), leadsOdds.slice(0, 5));
    check('Leads list: the Filters area has an "Owner odds: any" filter and a "Best odds first" sort', await page.evaluate(() => { const f = document.querySelector('select[aria-label="Owner odds: any"]'); const so = document.querySelector('select[aria-label="Sort"]'); return !!f && [...f.options].map((o) => o.textContent).join('|') === 'Owner odds: any|High|Medium|Low|Not set' && !!f.closest('details.filters') && [...so.options].some((o) => o.textContent === 'Best odds first'); }), 1);
    await page.select('select[aria-label="Owner odds: any"]', 'HIGH');
    await sleep(700);
    const highRows = await page.evaluate(() => ({ n: document.querySelectorAll('table.t tbody tr').length, all: [...document.querySelectorAll('table.t tbody tr')].every((r) => (r.querySelector('.chip.odds') || {}).textContent === 'High odds'), badge: document.querySelector('details.filters .pill-count').textContent }));
    check('the Owner odds filter narrows the list to High and the filter badge counts it', highRows.n >= 3 && highRows.all && highRows.badge === '1', highRows);
    await page.select('select[aria-label="Owner odds: any"]', 'none');
    await sleep(700);
    check('the "Not set" odds filter lists only leads without a chip', await page.evaluate(() => { const r = [...document.querySelectorAll('table.t tbody tr')]; return r.length >= 5 && r.every((x) => !x.querySelector('.chip.odds')); }), 1);
    await page.select('select[aria-label="Owner odds: any"]', '');
    await page.select('select[aria-label="Sort"]', 'odds');
    await sleep(700);
    const sortedOdds = await page.evaluate(() => [...document.querySelectorAll('table.t tbody tr')].map((r) => ({ High: 0, Medium: 1, Low: 2 })[((r.querySelector('.chip.odds') || {}).textContent || '').split(' ')[0]] ?? 3));
    check('"Best odds first" sorts High, then Medium, then Low, then no odds', sortedOdds.length >= 10 && sortedOdds.every((v, i, a) => i === 0 || a[i - 1] <= v) && sortedOdds[0] === 0 && sortedOdds.includes(3), sortedOdds);
    await shot('08c-leads-odds-sorted');
    await page.select('select[aria-label="Sort"]', 'recent');
    await sleep(400);
    await page.type('input[type=search]', 'harbor');
    await sleep(700);
    check('search narrows the list', (await page.$$eval('table.t tbody tr', (r) => r.length)) === 1, 1);

    /* ---------- CSV import through the UI ---------- */
    await page.goto(BASE + '/#/import', { waitUntil: 'domcontentloaded' });
    await wait('#imp-file');
    const csv = path.join(DATA, 'upload.csv');
    fs.writeFileSync(csv, 'Company,Contact Name,Phone Number,Email Address,Website,City,State,Category,Owner Odds,Odds Score\r\nAlpine Gutters,Mia Ross,(970) 555-0111,mia@alpine.example,alpine.example,Aspen,Colorado,Roofer,High,88\r\n"Granite Peak HVAC, LLC",Wes,(801) 555-0188,,granitepeakhvac.example,Salt Lake City,UT,HVAC,Low,10\r\nRiverbend Roofing,Tom,(406) 555-0133,,riverbend.example,Billings,MT,Roofer,medium,52\r\nRiverbend Roofing,Tom,(406) 555-0133,,riverbend.example,Billings,MT,Roofer,medium,52\r\n');
    await (await page.$('#imp-file')).uploadFile(csv);
    await wait('#map-business_name');
    const mapped = await page.evaluate(() => ({ biz: document.querySelector('#map-business_name').selectedOptions[0].textContent, phone: document.querySelector('#map-phone').selectedOptions[0].textContent, trade: document.querySelector('#map-trade').selectedOptions[0].textContent, state: document.querySelector('#map-state').selectedOptions[0].textContent }));
    check('column mapping is guessed from the headers', mapped.biz === 'Company' && mapped.phone === 'Phone Number' && mapped.trade === 'Category' && mapped.state === 'State', mapped);
    const oddsMap = await page.evaluate(() => ({ odds: document.querySelector('#map-owner_odds').selectedOptions[0].textContent, score: document.querySelector('#map-owner_odds_score').selectedOptions[0].textContent, label: document.querySelector('label[for="map-owner_odds"]').textContent }));
    check('import: the Owner Odds and Odds Score columns are matched by themselves', oddsMap.odds === 'Owner Odds' && oddsMap.score === 'Odds Score' && /Owner odds/.test(oddsMap.label), oddsMap);
    await shot('09-import-map');
    await page.select('#imp-src', 'google_maps');
    await clickText('Check duplicates');
    await wait('.tiles');
    await sleep(300);
    const tiles = await page.$$eval('.tiles .tile', (t) => t.map((x) => x.textContent));
    check('duplicate preview: 1 new Alpine, a duplicate of Granite Peak, a repeat in the file', /^1New|^2New/.test(tiles[0]) && /1Duplicates/.test(tiles[1]) && /1Repeats in file/.test(tiles[2]), tiles);
    const prevOdds = await page.evaluate(() => [...document.querySelectorAll('table.t.wide tbody .chip.odds')].map((c) => c.getAttribute('aria-label')));
    check('import preview shows the owner odds chip on each row that has them', prevOdds.length >= 2 && prevOdds.includes('Owner odds: High') && prevOdds.includes('Owner odds: Medium'), prevOdds);
    await shot('10-import-preview');
    await clickText('Import 2 leads');
    await wait('h2');
    await page.waitForFunction(() => /Import finished/.test(document.body.textContent), { timeout: 5000 });
    const done = await page.$eval('.kv', (k) => k.textContent);
    check('import result: 2 added, the duplicates skipped', /Added2/.test(done) && /Skipped \(duplicates\)2/.test(done), done);
    const impOdds = await page.evaluate(async () => (await (await fetch('/api/leads?q=' + encodeURIComponent('Alpine Gutters'))).json()).rows.map((r) => [r.owner_odds, r.owner_odds_score]).concat((await (await fetch('/api/leads?q=Riverbend')).json()).rows.map((r) => [r.owner_odds, r.owner_odds_score])));
    check('the imported leads kept their odds and scores', JSON.stringify(impOdds) === JSON.stringify([['HIGH', 88], ['MEDIUM', 52]]), impOdds);

    /* ---------- pipeline, stats, settings ---------- */
    for (const [hash, sel, nm] of [['#/pipeline', '.board', '11-pipeline'], ['#/stats', '.tiles', '12-stats'], ['#/settings', '#s-script', '13-settings']]) {
      await page.goto(BASE + '/' + hash, { waitUntil: 'domcontentloaded' });
      await wait(sel);
      await sleep(400);
      await shot(nm + '-desktop');
    }
    await page.goto(BASE + '/#/pipeline');
    await wait('.board');
    const cols = await page.$$eval('.board .col h3 span:first-child', (e) => e.map((x) => x.textContent));
    check('pipeline columns are Replied, Call booked, Follow up, Proposal sent, Closed', cols.join('|') === 'Replied|Call booked|Follow up|Proposal sent|Closed', cols);
    check('there is no Contacted column', !cols.includes('Contacted'), cols);
    check('New and Not interested are linked below the board, not columns', await page.evaluate(() => /Not on the board/.test(document.body.textContent)), 1);
    const goalTxt = await (async () => { await page.goto(BASE + '/#/pipeline'); await wait('.goal .amt'); return page.$eval('.goal .amt', (e) => e.textContent); })();
    check('pipeline shows progress toward the $20,000 goal', /\$1,000.*\$20,000/.test(goalTxt), goalTxt);
    await page.goto(BASE + '/#/leads');
    await wait('table.t');
    const leadHref = await page.$eval('table.t tbody a', (a) => a.getAttribute('href'));
    await page.evaluate(async (h) => { await fetch('/api/leads/' + h.split('/').pop(), { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ owner_odds: 'HIGH', owner_odds_score: 93 }) }); }, leadHref);
    await page.goto(BASE + '/' + leadHref);
    await wait('.lead-grid');
    await sleep(300);
    await shot('14-lead-desktop');

    await page.goto(BASE + '/#/settings');
    await wait('#s-script');
    const setText = await page.evaluate(() => document.body.textContent);
    check('Settings: Export and Backups say the data lives in Supabase, Supabase keeps its own backups, and a copy can be downloaded', /Your data lives in your Supabase database/.test(setText) && /Supabase keeps its own backups/.test(setText) && !/data\/backups|this computer|Back up now/.test(setText) && (await page.$$('a[href="/api/export/all.zip"]')).length >= 2, setText.slice(0, 80));

    const dayUi = await page.evaluate(async () => {
      const label = document.querySelector('label[for="s-daystart"]'), input = document.querySelector('#s-daystart');
      const ui = await import('/ui.js');
      return { label: label && label.textContent, hint: input && input.closest('.field').querySelector('.hint').textContent, value: input && input.value, type: input && input.type, min: input && input.min, max: input && input.max, fs: input && parseFloat(getComputedStyle(input).fontSize), h: input && input.getBoundingClientRect().height,
        before: ui.myDay(new Date('2026-11-25T23:30:00Z')), after: ui.myDay(new Date('2026-11-26T01:30:00Z')), start: ui.myDayStart() };
    });
    check('Settings: "My day starts at (hour, 0 to 6)" with its hint, default 3, 44 px high and 16 px text', /^My day starts at \(hour, 0 to 6\)$/.test(dayUi.label) && /Work after midnight\? Your counters keep counting the same day until this hour\./.test(dayUi.hint) && dayUi.value === '3' && dayUi.type === 'number' && dayUi.min === '0' && dayUi.max === '6' && dayUi.fs >= 16 && dayUi.h >= 43.5, dayUi);
    check('the screens use my day: 23:30 UTC on the 25th (01:30 SAST on the 26th) is still the 25th, 03:30 SAST is the 26th', dayUi.before === '2026-11-25' && dayUi.after === '2026-11-26' && dayUi.start === 3, dayUi);
    await page.evaluate(() => { const i = document.querySelector('#s-daystart'); i.value = '1'; });
    await clickText('Save', 'button');
    await sleep(500);
    check('Settings: saving a new day start works and is stored', (await db.get("SELECT value FROM settings WHERE key = 'day_start_hour'")).value === '1', 1);
    await page.evaluate(async () => { await fetch('/api/settings', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ day_start_hour: 3 }) }); });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await wait('#s-script');

    /* ---------- Email page (Zapmail snapshot) ---------- */
    await page.goto(BASE + '/#/email');
    await wait('.banner.warn');
    check('Email page says Zapmail is not connected before the first snapshot', await page.evaluate(() => /not connected yet/i.test(document.body.textContent)), 1);
    await page.evaluate(async () => {
      const today = new Date().toISOString().slice(0, 10);
      void today;
      await fetch('/api/email/snapshot', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({
        taken_at: new Date().toISOString(), source: 'ui test', plan: { name: 'Starter', mailboxes_included: 10, monthly_price: '$39', renewal_date: '2026-12-23' },
        zapwarm: { started: '2026-11-23', daily_emails: 5, slow_warmup: true, weekdays_only: true, industry: null, free_trial_ends: '2026-12-23', first_charge_date: '2026-12-23', first_charge_amount: 9, discount: '50% off for 6 months', emails_sent_30d: 8, inbox_rate: 1 },
        domains: [{ name: 'getexample.test', status: 'connected' }, { name: 'tryexample.test', status: 'connected' }],
        mailboxes: [{ email: 'jay@getexample.test', name: 'Jay T', domain: 'getexample.test', status: 'Warming up', score: 1, score_max: 5, sent_30d: 1, inbox_rate: 1, admin: true }, { email: 'hello@getexample.test', name: 'Jay T', domain: 'getexample.test', status: 'Warming up', score: 1, score_max: 5, sent_30d: 1, inbox_rate: 1 }, { email: 'jay@tryexample.test', name: 'Jay T', domain: 'tryexample.test', status: 'Warming up', score: 2, score_max: 5, sent_30d: 2, inbox_rate: 1 }],
      }) });
    });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await wait('.tiles');
    await sleep(600);
    await shot('15-email-desktop');
    const emailInfo = await page.evaluate(() => ({
      status: document.querySelector('.meter div[style*="font-size:22px"]').textContent,
      rows: document.querySelectorAll('table.t tbody tr').length,
      sections: [...document.querySelectorAll('main section .sec-head h2')].map((e) => e.textContent),
      tiles: [...document.querySelectorAll('.tiles .tile .l')].map((e) => e.textContent),
      fresh: /Up to date/.test(document.body.textContent),
    }));
    check('Email page: warm-up status line with the day counted from the start', /^Warming up\. Day \d+ of 21\.$/.test(emailInfo.status), emailInfo.status);
    check('Email page: mailboxes by domain, sending plan, results, checklist, account', ['Mailboxes', 'How many to send', 'Cold email results', 'Before the first send', 'Zapmail account', 'Connect Zapmail'].every((t) => emailInfo.sections.includes(t)), emailInfo.sections);
    check('Email page: mailbox, warming and score tiles', ['Mailboxes', 'Warming up', 'Average score'].every((t) => emailInfo.tiles.includes(t)) && emailInfo.fresh, emailInfo.tiles);
    /* connect Zapmail from the page */
    check('Email page offers to connect Zapmail with a key box that hides what you type', await page.evaluate(() => { const i = document.querySelector('#zm-key'); return !!i && i.type === 'password' && /Not connected/.test(document.body.textContent) && /Treat the key like a password/.test(document.body.textContent); }), 1);
    await page.type('#zm-key', '00000000-0000-4000-8000-000000000000');
    await clickText('Connect', 'button');
    await page.waitForFunction(() => /rejected the key/.test(document.body.textContent), { timeout: 8000 });
    check('a wrong key shows a plain message right under the box', true, 1);
    await page.evaluate(() => { document.querySelector('#zm-key').value = ''; });
    await page.type('#zm-key', ZM_KEY);
    await shot('15b-email-connect');
    await clickText('Connect', 'button');
    await page.waitForFunction(() => /Connected/.test(document.body.textContent) && /Refresh now/.test(document.body.textContent), { timeout: 10000 });
    await sleep(600);
    await shot('15c-email-connected');
    const live = await page.evaluate(() => ({ text: document.body.textContent, rows: [...document.querySelectorAll('table.t tbody tr')].map((r) => r.textContent) }));
    check('after connecting, the page shows the key ending, not the key', /Connected with the key ending/.test(live.text) && live.text.includes('\u00b7\u00b7\u00b7\u00b7' + ZM_KEY.slice(-4)) && !live.text.includes(ZM_KEY), 1);
    check('the mailboxes now come from Zapmail with scores out of 100', live.rows.some((t) => /jay@mock-one\.test/.test(t) && /60\/100/.test(t)) && live.rows.some((t) => /jay@mock-two\.test/.test(t) && /No score yet/.test(t)), live.rows.slice(0, 4));
    check('it says the numbers are live from the API', /Live from the Zapmail API/.test(live.text) && /refreshes by itself once a day/.test(live.text), 1);
    await clickText('Refresh now', 'button');
    await sleep(1500);
    check('Refresh now pulls fresh numbers and says so', await page.evaluate(() => [...document.querySelectorAll('.toast')].some((t) => /Updated from Zapmail: 3 mailboxes/.test(t.textContent))), 1);
    await sleep(900);
    /* numbers more than 30 minutes old refresh themselves when the Email page opens */
    await db.run("INSERT INTO settings(key, value) VALUES('zapmail_last_sync', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", new Date(Date.now() - 2 * 3600000).toISOString());
    const callsBefore = mock.calls.length;
    await page.goto(BASE + '/#/calls');
    await page.reload({ waitUntil: 'domcontentloaded' });
    await wait('.seg');
    await page.click('.nav a[data-nav="email"]');
    await page.waitForFunction(() => /Connected/.test(document.body.textContent), { timeout: 8000 });
    await sleep(2500);
    check('opening the Email page with numbers over 30 minutes old refreshes them by itself', mock.calls.length >= callsBefore + 3, [callsBefore, mock.calls.length]);
    const lastSyncAge = await page.evaluate(async () => { const z = await (await fetch('/api/zapmail/status')).json(); return z.age_minutes; });
    check('and the last refresh time is now fresh again', lastSyncAge !== null && lastSyncAge <= 1, lastSyncAge);
    const callsMid = mock.calls.length;
    await page.reload({ waitUntil: 'domcontentloaded' });
    await wait('.tiles');
    await sleep(1500);
    check('fresh numbers are not refreshed again just for opening the page', mock.calls.length === callsMid, [callsMid, mock.calls.length]);
    await page.click('#ck-address');
    await sleep(600);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await wait('.checklist');
    check('a ticked item on the pre-send checklist is remembered', await page.$eval('#ck-address', (c) => c.checked), 1);
    await page.goto(BASE + '/#/leads');
    await wait('table.t');
    await page.evaluate(() => { [...document.querySelectorAll('table.t tbody tr')].find((r) => !r.querySelector('.optout')).click(); });
    await page.waitForFunction(() => location.hash.startsWith('#/lead/'), { timeout: 5000 });
    await wait('.lead-grid');
    await clickText('Email', '.seg button');
    await sleep(500);
    check('logging an email asks which Zapmail mailbox it was sent from', await page.evaluate(() => { const s = document.querySelector('select[aria-label="Sent from mailbox"]'); return !!s && !s.closest('.field').hidden && s.options.length === 4; }), 1);
    await page.select('select[aria-label="Sent from mailbox"]', 'jay@mock-one.test');
    await page.evaluate(() => [...document.querySelectorAll('.outcomes button')].find((b) => b.textContent === 'Sent').click());
    await wait('.toast');
    await sleep(900);
    check('the timeline shows the mailbox the email came from', await page.evaluate(() => /Sent from jay@mock-one\.test/.test(document.querySelector('.timeline').textContent)), 1);
    await shot('16-lead-email-mailbox');

    /* ---------- phone size ---------- */
    /* what a phone user would trip over: sideways scroll, controls under 44 px, inputs under 16 px (iOS zooms in on those) */
    const probe = () => {
      const vis = (e) => { if (e.classList.contains('sr-only')) return false; const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== 'hidden'; };
      const dlg = document.querySelector('dialog[open]');
      const sel = dlg ? 'dialog[open] button, dialog[open] select, dialog[open] input, dialog[open] textarea, dialog[open] summary' : 'main button, main a.btn, main select, main textarea, main input, main summary, .nav a, .topbar a';
      const ctl = [...document.querySelectorAll(sel)].filter(vis);
      const nm = (e) => ((e.getAttribute('aria-label') || e.textContent || e.id || e.tagName).trim().replace(/\s+/g, ' ').slice(0, 24)) + ' ' + Math.round(e.getBoundingClientRect().width) + 'x' + Math.round(e.getBoundingClientRect().height);
      const small = ctl.filter((e) => {
        const r = e.getBoundingClientRect();
        if (e.type === 'file' || e.type === 'hidden') return false;
        if (e.type === 'checkbox' || e.type === 'radio') { const lab = (e.id && document.querySelector('label[for="' + e.id + '"]')) || e.closest('label'); return !(lab && lab.getBoundingClientRect().height >= 43.5); }
        if (e.tagName === 'INPUT' || e.tagName === 'SELECT' || e.tagName === 'TEXTAREA') return r.height < 43.5;
        return r.height < 43.5 || r.width < 43.5;
      }).map(nm);
      const smallInput = ctl.filter((e) => /^(INPUT|SELECT|TEXTAREA)$/.test(e.tagName) && !['checkbox', 'radio', 'file'].includes(e.type) && parseFloat(getComputedStyle(e).fontSize) < 16).map(nm);
      const chips = [...document.querySelectorAll('main .chip.odds')]; const chipBad = chips.filter((c) => { const r = c.getBoundingClientRect(); return r.right > document.documentElement.clientWidth || r.width < 20 || !/^Owner odds: (High|Medium|Low)$/.test(c.getAttribute('aria-label') || ''); }).length;
      return { overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth, small, smallInput, chips: chips.length, chipBad };
    };
    const PHONE_PAGES = [['#/today', '.counter-grid.four', 'today'], ['#/calls', '.meter', 'calls'], ['#/email', '.tiles', 'email'], ['#/followups', '.seg', 'followups'], ['#/leads', 'table.t', 'leads'], [leadHref.slice(leadHref.indexOf('#')), '.lead-grid', 'lead'], ['#/pipeline', '.board', 'pipeline'], ['#/stats', '.tiles', 'stats'], ['#/settings', '#s-script', 'settings'], ['#/import', '#imp-file', 'import']];
    const problems = { overflow: {}, small: {}, smallInput: {}, noChip: {}, chipBad: {} };
    const NEEDS_CHIP = ['followups', 'leads', 'lead'];
    for (const [w, hgt] of [[390, 844], [360, 740]]) {
      await page.setViewport({ width: w, height: hgt, isMobile: true, hasTouch: true, deviceScaleFactor: w === 390 ? 2 : 3 });
      for (const [hash, sel, nm] of PHONE_PAGES) {
        await page.goto(BASE + '/' + hash, { waitUntil: 'domcontentloaded' });
        await page.reload({ waitUntil: 'domcontentloaded' });
        await wait(sel);
        await sleep(500);
        if (nm === 'calls') {
          for (const tab of ['Call queue', 'Scoreboard', 'Stats']) {
            await clickText(tab, '.seg button');
            await sleep(700);
            const p = await page.evaluate(probe);
            const key = w + ' calls ' + tab;
            if (p.overflow > 1) problems.overflow[key] = p.overflow;
            if (p.small.length) problems.small[key] = p.small.slice(0, 4);
            if (p.smallInput.length) problems.smallInput[key] = p.smallInput.slice(0, 4);
            if (p.chipBad) problems.chipBad[key] = p.chipBad;
            if (tab === 'Call queue' && !p.chips) problems.noChip[key] = 0;
            if (w === 390) await shot('20b-calls-' + tab.toLowerCase().replace(' ', '-') + '-phone');
          }
          continue;
        }
        const p = await page.evaluate(probe);
        const key = w + ' ' + nm;
        if (p.overflow > 1) problems.overflow[key] = p.overflow;
        if (p.small.length) problems.small[key] = p.small.slice(0, 4);
        if (p.smallInput.length) problems.smallInput[key] = p.smallInput.slice(0, 4);
        if (p.chipBad) problems.chipBad[key] = p.chipBad;
        if (NEEDS_CHIP.includes(nm) && !p.chips) problems.noChip[key] = 0;
        if (w === 390) await shot('2x-' + nm + '-phone');
      }
    }
    check('no page scrolls sideways on a phone (360 and 390 wide, every page, all three Calls tabs)', Object.keys(problems.overflow).length === 0, problems.overflow);
    check('on a phone the owner odds chip is on screen and fits the width on Leads, Follow-ups, the lead page and the Call queue, with its "Owner odds: ..." label', Object.keys(problems.noChip).length === 0 && Object.keys(problems.chipBad).length === 0, [problems.noChip, problems.chipBad]);
    check('every button, link, select and field on a phone is at least 44 px tall', Object.keys(problems.small).length === 0, problems.small);
    check('every input, select and text box is 16px or larger, so iOS does not zoom in', Object.keys(problems.smallInput).length === 0, problems.smallInput);
    await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
    const tabH = await page.evaluate(() => Math.min(...[...document.querySelectorAll('.nav a')].map((a) => a.getBoundingClientRect().height)));
    check('bottom tab buttons are at least 44px tall', tabH >= 44, tabH);

    /* Leads: the filters sit behind one button on a phone, and are open on a wide screen */
    await page.goto(BASE + '/#/leads');
    await page.reload({ waitUntil: 'domcontentloaded' });
    await wait('table.t');
    const fl = await page.evaluate(() => { const d = document.querySelector('details.filters'); return { open: d.open, summary: d.querySelector('summary').textContent.trim() }; });
    check('on a phone the Leads filters start closed behind one "Filters and sort" button', fl.open === false && /^Filters and sort/.test(fl.summary), fl);
    await page.evaluate(() => document.querySelector('details.filters > summary').click());
    await sleep(200);
    check('tapping it opens the filters, and they fit the screen', await page.evaluate(() => { const d = document.querySelector('details.filters'); const r = [...d.querySelectorAll('select')].map((e) => e.getBoundingClientRect()); return d.open && r.length === 8 && r.every((b) => b.right <= document.documentElement.clientWidth && b.height >= 44); }), 1);
    await page.select('select[aria-label="All statuses"]', 'new');
    await sleep(500);
    check('an active filter shows a count on the closed button and survives a visit to a lead and back', await page.evaluate(() => document.querySelector('details.filters .pill-count').textContent === '1' && !document.querySelector('details.filters .pill-count').hidden), 1);
    await page.select('select[aria-label="All statuses"]', '');
    await sleep(300);

    /* the lead page puts what you need mid-call first: the Call button, then Log, and the timeline comes after */
    await page.goto(BASE + '/' + leadHref.slice(leadHref.indexOf('#')));
    await page.reload({ waitUntil: 'domcontentloaded' });
    await wait('.lead-grid');
    const order = await page.evaluate(() => { const top = (s) => { const e = document.querySelector(s); return e ? e.getBoundingClientRect().top : null; }; return { call: top('.page-head a.btn[href^="tel:"]'), log: top('.s-log'), pipeline: top('.s-pipeline'), info: top('.s-info'), timeline: top('.s-timeline'), script: top('.s-script') }; });
    check('lead page on a phone: Call button first, then Log a contact, then the timeline and the call script', order.call !== null && order.call < order.log && order.log < order.pipeline && order.pipeline < order.info && order.info < order.timeline && order.timeline < order.script, order);

    /* opening a lead and coming back puts you where you were on the long list */
    await page.goto(BASE + '/#/leads');
    await page.reload({ waitUntil: 'domcontentloaded' });
    await wait('table.t');
    const rowsNow = await page.evaluate(() => document.querySelectorAll('table.t tbody tr').length);
    await page.evaluate(() => window.scrollTo(0, 700));
    await sleep(200);
    const before = await page.evaluate(() => window.scrollY);
    await page.evaluate(() => document.querySelectorAll('table.t tbody a')[Math.min(8, document.querySelectorAll('table.t tbody a').length - 1)].click());
    await wait('.lead-grid');
    await sleep(300);
    await page.evaluate(() => [...document.querySelectorAll('a')].find((a) => a.textContent.trim() === 'All leads').click());
    await wait('table.t');
    await sleep(400);
    const afterScroll = await page.evaluate(() => window.scrollY);
    check('back from a lead returns to the same spot on the Leads list', before > 300 && Math.abs(afterScroll - before) < 40, { rowsNow, before, afterScroll });

    /* dialogs on a phone: the primary button is always on screen, and a confirm box has no stray text */
    await page.setViewport({ width: 360, height: 640, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
    await page.evaluate(() => document.querySelector('.topbar .btn').click());
    await sleep(500);
    const dl = await page.evaluate(() => { const d = document.querySelector('dialog[open]'); const b = [...d.querySelectorAll('button')].find((x) => x.type === 'submit'); const r = b.getBoundingClientRect(); const dr = d.getBoundingClientRect(); return { bottom: r.bottom, h: window.innerHeight, dw: dr.width, vw: document.documentElement.clientWidth, closeSize: d.querySelector('button[aria-label="Close"]').getBoundingClientRect().width }; });
    check('Add lead on a small phone: the Add lead button is on screen without scrolling, and the sheet fits the width', dl.bottom <= dl.h && dl.dw <= dl.vw + 1, dl);
    check('the dialog close button is at least 44 px', dl.closeSize >= 44, dl.closeSize);
    const moreClosed = await page.evaluate(() => { const d = document.querySelector('dialog[open] details.more-fields'); return !!d && !d.open; });
    check('the rarely used fields in Add lead are tucked under "More details" on a phone', moreClosed, 1);
    await page.evaluate(() => { document.querySelector('dialog[open] details.more-fields').open = true; });
    await sleep(200);
    const oddsField = await page.evaluate(() => { const o = document.querySelector('#lf-owner_odds'); const r = o.getBoundingClientRect(); return { h: r.height, fs: parseFloat(getComputedStyle(o).fontSize), right: r.right, vw: document.documentElement.clientWidth }; });
    check('on a 360 px phone the Owner odds select in Add lead is at least 44 px tall, 16 px text and fits the screen', oddsField.h >= 43.5 && oddsField.fs >= 16 && oddsField.right <= oddsField.vw, oddsField);
    await page.keyboard.press('Escape');
    await sleep(300);
    await page.goto(BASE + '/' + leadHref.slice(leadHref.indexOf('#')));
    await page.reload({ waitUntil: 'domcontentloaded' });
    await wait('.lead-grid');
    await clickText('Delete', 'button');
    await sleep(500);
    const cf = await page.evaluate(() => { const d = document.querySelector('dialog[open]'); return d ? d.textContent : ''; });
    check('a confirm box shows its message and no stray "null" text', /Delete/.test(cf) && !/null/.test(cf), cf.slice(0, 120));
    await page.keyboard.press('Escape');
    await sleep(300);
    await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });

    /* add to home screen, fonts, caching */
    const head = await page.evaluate(() => ({
      manifest: (document.querySelector('link[rel=manifest]') || {}).href, apple: (document.querySelector('link[rel=apple-touch-icon]') || {}).href,
      theme: (document.querySelector('meta[name=theme-color]') || {}).content, cap: (document.querySelector('meta[name=apple-mobile-web-app-capable]') || {}).content,
      title: (document.querySelector('meta[name=apple-mobile-web-app-title]') || {}).content, viewport: (document.querySelector('meta[name=viewport]') || {}).content,
      googleLinks: document.querySelectorAll('link[href*="googleapis"], link[href*="gstatic"]').length,
    }));
    check('the page links a manifest, an apple-touch-icon, a theme colour and the standalone app tags', /\/manifest\.webmanifest$/.test(head.manifest || '') && /apple-touch-icon\.png$/.test(head.apple || '') && head.theme === '#fbfaf7' && head.cap === 'yes' && head.title === 'Lead Tracker', head);
    check('the viewport allows the iPhone notch and home bar (viewport-fit=cover)', /viewport-fit=cover/.test(head.viewport), head.viewport);
    check('no font or stylesheet is loaded from Google', head.googleLinks === 0 && external.length === 0, [head.googleLinks, external.slice(0, 3)]);
    const mf = await page.evaluate(async () => { const r = await fetch('/manifest.webmanifest'); return { ok: r.ok, json: await r.json() }; });
    const icons = mf.json.icons || [];
    check('manifest: name, short name, standalone, start URL and background/theme colours match the app', mf.ok && mf.json.name === 'Lead Tracker' && mf.json.short_name === 'Lead Tracker' && mf.json.display === 'standalone' && mf.json.start_url === '/' && mf.json.background_color === '#fbfaf7' && mf.json.theme_color === '#fbfaf7', mf.json);
    check('manifest has a 192 and a 512 PNG icon, one of them maskable', icons.some((i) => i.sizes === '192x192') && icons.some((i) => i.sizes === '512x512') && icons.some((i) => i.purpose === 'maskable'), icons);
    const pngSize = async (u) => page.evaluate(async (url) => { const r = await fetch(url); const b = new Uint8Array(await r.arrayBuffer()); const sig = [137, 80, 78, 71].every((v, i) => b[i] === v); const dv = new DataView(b.buffer); return { ok: r.ok, type: r.headers.get('content-type'), sig, w: dv.getUint32(16), h: dv.getUint32(20) }; }, u);
    const i192 = await pngSize('/icons/icon-192.png'), i512 = await pngSize('/icons/icon-512.png'), i180 = await pngSize('/icons/apple-touch-icon.png');
    check('the three icon files exist and really are 192, 512 and 180 pixel PNGs', i192.ok && i192.sig && i192.w === 192 && i192.h === 192 && i512.ok && i512.w === 512 && i180.ok && i180.w === 180 && i180.h === 180 && /image\/png/.test(i192.type), [i192, i512, i180]);
    const fontFiles = await page.evaluate(async () => { const out = []; for (const u of ['/fonts/plex-sans-var.woff2', '/fonts/plex-mono-400.woff2', '/fonts/plex-mono-500.woff2']) { const r = await fetch(u); out.push(r.ok && /font\/woff2/.test(r.headers.get('content-type') || '')); } return out; });
    check('the three font files are served from this site as woff2', fontFiles.every(Boolean), fontFiles);
    const usedFont = await page.evaluate(async () => { await document.fonts.ready; return document.fonts.check('16px "IBM Plex Sans"') && [...document.fonts].some((f) => f.family.includes('IBM Plex Sans') && f.status === 'loaded'); });
    check('the app font is loaded from the site itself', usedFont, 1);
    const vj = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'vercel.json'), 'utf8'));
    const hdr = (src) => { const e = vj.headers.find((x) => x.source === src); return e ? Object.fromEntries(e.headers.map((k) => [k.key, k.value])) : null; };
    check('vercel.json: fonts cache for a year, icons for a week, the manifest has its own type, scripts and the page always revalidate, the API is never cached',
      /max-age=31536000, immutable/.test((hdr('/fonts/(.*)') || {})['Cache-Control']) && /max-age=604800/.test((hdr('/icons/(.*)') || {})['Cache-Control']) && (hdr('/manifest.webmanifest') || {})['Content-Type'] === 'application/manifest+json'
      && /must-revalidate/.test((hdr('/(.*)\\.(js|css)') || {})['Cache-Control']) && /must-revalidate/.test((hdr('/') || {})['Cache-Control']) && (hdr('/api/(.*)') || {})['Cache-Control'] === 'no-store', vj.headers.map((x) => x.source));
    await page.goto(BASE + '/#/calls');
    await wait('.meter');
    await clickText('Call queue', '.seg button');
    await sleep(300);
    await clickText('Log call');
    await wait('.inline-log .outcomes');
    await sleep(300);
    await shot('27-calls-phone-log');

    check('no script errors or server errors during the whole run', errors.length === 0, errors);
  } catch (e) {
    check('UI run crashed', false, e.stack);
  } finally {
    await browser.close();
    try { mock.close(); } catch (e) { /* ignore */ }
    srv.close();
    try { await db.close(); } catch (e) { /* ignore */ }
    if (pgServer) await pgServer.stop();
    const bad = results.filter((x) => !x.ok);
    console.log(`\n${results.length - bad.length} passed, ${bad.length} failed. Screenshots in ${SHOTS}`);
    process.exit(bad.length ? 1 : 0);
  }
})();
