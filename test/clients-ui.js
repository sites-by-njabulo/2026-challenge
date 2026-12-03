'use strict';
/* Browser test for the Clients page, the invite link, the client portal and the onboarding form (Edge via puppeteer-core).
   Runs the app in this process on PGlite. Run: node --no-warnings test/clients-ui.js */
const fs = require('node:fs');
const path = require('node:path');
const puppeteer = require('C:/Users/Admin1/webdesign-landing/My websites/My Projects/Projects/AI Video Editor/tools/node_modules/puppeteer-core');

const SHOTS = path.join(__dirname, 'shots');
fs.mkdirSync(SHOTS, { recursive: true });
const PORT = 4395, BASE = 'http://127.0.0.1:' + PORT;
const PW = 'ui-owner-' + Math.random().toString(36).slice(2, 10);
const CPW = 'ui-client-' + Math.random().toString(36).slice(2, 10);
const SETUP_TOKEN = 'setup-' + Math.random().toString(36).slice(2, 12);
delete process.env.DATABASE_URL;
Object.assign(process.env, { TEST_PGLITE: '1', APP_SECRET: 'ui-test-app-secret-' + Math.random().toString(36).slice(2, 14), SETUP_TOKEN, CRON_SECRET: 'ui-test-cron-secret-1234' });
const { createServer, app } = require('../dev-server.js');
const db = app.db;
const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const results = [];
const check = (name, cond, extra) => { results.push({ name, ok: !!cond }); console.log((cond ? 'PASS ' : 'FAIL ') + name + (cond ? '' : '  <-- ' + JSON.stringify(extra))); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  await app.init();
  const srv = createServer();
  await new Promise((resolve) => srv.listen(PORT, '127.0.0.1', resolve));
  const browser = await puppeteer.launch({ executablePath: EDGE, headless: 'new', args: ['--no-sandbox'] });
  const errors = [];
  const watch = (p) => {
    p.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
    p.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push('console: ' + m.text()); });
  };
  try {
    /* ---------- owner: set password through the screen ---------- */
    const page = await browser.newPage();
    watch(page);
    await page.setViewport({ width: 1366, height: 900 });
    await page.goto(BASE + '/', { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#pw');
    await page.type('#pw', PW); await page.type('#setup-code', SETUP_TOKEN); await page.keyboard.press('Enter');
    await page.waitForSelector('#app');
    check('the owner has a Log out button on the desktop rail', await page.evaluate(() => !!document.querySelector('#logout-rail') && /Log out/.test(document.querySelector('#logout-rail').textContent)), 1);
    await page.setViewport({ width: 390, height: 800 });
    check('and on the phone top bar, visible', await page.evaluate(() => { const b = document.querySelector('#logout-top'); const r = b.getBoundingClientRect(); return r.width > 0 && r.right <= window.innerWidth && /Log out/.test(b.textContent); }), 1);
    await page.setViewport({ width: 1366, height: 900 });

    /* ---------- owner: Clients page, add a client ---------- */
    await page.goto(BASE + '/#/clients');
    await page.waitForSelector('#add-client');
    check('the Clients page opens with an empty message', await page.evaluate(() => /No clients yet/.test(document.body.textContent) && document.title.startsWith('Clients')), 1);
    await page.click('#add-client');
    await page.waitForSelector('dialog[open] #nc-name');
    await page.type('#nc-name', 'Ana Rivera'); await page.type('#nc-business_name', 'Rivera Plumbing'); await page.type('#nc-email', 'ana@rivera-plumbing.com');
    await page.type('#nc-price', '1000'); await page.$eval('#nc-start_date', (e) => { e.value = '2026-12-07'; e.dispatchEvent(new Event('input', { bubbles: true })); });
    await page.click('dialog[open] button[type=submit]');
    await page.waitForSelector('dialog[open] input[aria-label="Invite link"]');
    const link = await page.$eval('input[aria-label="Invite link"]', (e) => e.value);
    check('adding a client shows a one-time invite link', /^http:\/\/127\.0\.0\.1:4395\/#\/invite\/[\w-]{30,}$/.test(link), link);
    await page.screenshot({ path: path.join(SHOTS, 'c1-invite-dialog.png') });
    await page.evaluate(() => [...document.querySelectorAll('dialog[open] button')].find((b) => b.textContent.trim() === 'Done').click());
    await page.waitForFunction(() => location.hash.startsWith('#/client/'));
    await page.waitForSelector('#new-invite');
    check('the owner lands on the new client\'s page, with stages and the form status', await page.evaluate(() => document.querySelectorAll('.stage-row').length === 5 && /Form not started/.test(document.body.textContent) && /Rivera Plumbing/.test(document.querySelector('h1').textContent)), 1);
    await page.screenshot({ path: path.join(SHOTS, 'c2-owner-client-page.png'), fullPage: true });

    /* ---------- client: opens the invite link in a separate browser profile ---------- */
    const ctx2 = await browser.createBrowserContext();
    const cp = await ctx2.newPage();
    watch(cp);
    await cp.setViewport({ width: 390, height: 800 });
    await cp.goto(link, { waitUntil: 'domcontentloaded' });
    await cp.waitForSelector('#pw');
    check('the invite page greets the client by first name and asks for a password', await cp.evaluate(() => /Welcome, Ana/.test(document.body.textContent) && /Rivera Plumbing/.test(document.body.textContent)), await cp.evaluate(() => document.body.textContent));
    await cp.type('#pw', 'short'); await cp.keyboard.press('Enter');
    await sleep(400);
    check('a password under 8 characters is refused', await cp.evaluate(() => document.querySelector('#pw') !== null && /8 or more|at least 8/i.test(document.body.textContent)), 1);
    await cp.$eval('#pw', (e) => { e.value = ''; });
    await cp.type('#pw', CPW); await cp.keyboard.press('Enter');
    await cp.waitForSelector('.form-wrap');
    const welcome = await cp.evaluate(() => document.querySelector('.welcome') && document.querySelector('.welcome').textContent);
    check('after choosing a password the client lands on the welcome screen with the form first', /Welcome, Ana\./.test(welcome) && /about 15 minutes/.test(welcome) && /answers save as you go/.test(welcome), welcome);
    check('the form shows section 1 of 9, a progress bar and the password warning', await cp.evaluate(() => /Section 1 of 9/.test(document.body.textContent) && !!document.querySelector('.bar [style*="width"]') && /Do not type passwords here/.test(document.querySelector('.pw-note').textContent)), 1);
    await cp.screenshot({ path: path.join(SHOTS, 'c3-form-phone.png') });
    check('the invite link is gone from the address bar', await cp.evaluate(() => !location.hash.includes('invite')), await cp.evaluate(() => location.href));
    check('the link no longer works a second time', await (async () => { const p3 = await ctx2.newPage(); await p3.goto('about:blank'); const r = await cp.evaluate(async (t) => (await fetch('/api/invite/check', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: t }) })).status, link.split('/invite/')[1]); await p3.close(); return r === 404; })(), 1);

    // fill section 1, autosave, reload
    await cp.type('#q-business_name', 'Rivera Plumbing');
    await cp.type('#q-owner_name', 'Ana Rivera');
    await cp.type('#q-phone', '555 0100');
    await cp.type('#q-email', 'ana@rivera-plumbing.com');
    await cp.waitForFunction(() => /Saved/.test(document.querySelector('.savestate').textContent), { timeout: 6000 });
    check('answers autosave without pressing anything', true, 1);
    await cp.reload({ waitUntil: 'domcontentloaded' });
    await cp.waitForSelector('.form-wrap, #form-banner');
    // after reload the client has answers, so the project page with the banner comes first
    check('after a reload the draft is kept and the project page shows a Continue button', await cp.evaluate(() => /Continue the questions/.test(document.body.textContent)), await cp.evaluate(() => document.body.textContent.slice(0, 300)));
    await cp.screenshot({ path: path.join(SHOTS, 'c4-portal-before-form.png'), fullPage: true });

    /* ---------- owner: write and send the agreement, mark the deposit (the client has NOT sent the form yet) ---------- */
    await page.waitForSelector('#ct-create');
    check('the owner client page has an Agreement and deposit section with a Create button', await page.evaluate(() => /Agreement and deposit/.test(document.body.textContent) && !!document.querySelector('#deposit-switch') && /Create contract from the template/.test(document.querySelector('#ct-create').textContent)), 1);
    await page.click('#ct-create');
    await page.waitForSelector('#ct-body');
    check('creating from the template fills in the client and shows what is left to fill in', await page.evaluate(() => { const v = document.querySelector('#ct-body').value; return /Rivera Plumbing/.test(v) && /Ana Rivera/.test(v) && /\$1,000/.test(v) && /\$500/.test(v) && /7 December 2026/.test(v) && /parts are\s+still to fill in/.test(document.querySelector('#ct-blanks').textContent) && document.querySelector('#ct-send').hasAttribute('disabled'); }), await page.evaluate(() => document.querySelector('#ct-blanks').textContent));
    await page.screenshot({ path: path.join(SHOTS, 'c11-owner-contract-draft.png'), fullPage: true });
    await page.evaluate(() => { const ta = document.querySelector('#ct-body'); ta.value = ta.value.replace(/\[FILL IN[^\]]*\]/g, (m) => (/package/.test(m) ? 'Starter' : /timeline/.test(m) ? '2 weeks' : '8')); ta.dispatchEvent(new Event('input', { bubbles: true })); });
    check('filling the blanks turns the Send button on', await page.evaluate(() => !document.querySelector('#ct-send').hasAttribute('disabled') && /No blanks left/.test(document.querySelector('#ct-blanks').textContent)), 1);
    await page.click('#ct-send');
    await page.waitForSelector('dialog[open]');
    await page.evaluate(() => [...document.querySelectorAll('dialog[open] button')].find((b) => /Send to client/.test(b.textContent)).click());
    await page.waitForSelector('#ct-withdraw');
    check('after sending the owner sees Sent, a Void button and the print link', await page.evaluate(() => /Sent, waiting for signature/.test(document.body.textContent) && !!document.querySelector('#ct-void') && !!document.querySelector('#ct-print')), 1);
    check('and the new Sign your agreement to-do shows in the client\'s to-dos', await page.waitForFunction(() => /Sign your agreement/.test(document.body.textContent), { timeout: 5000 }).then(() => true, () => false), 1);
    await page.click('#deposit-switch');
    await page.waitForFunction(() => document.querySelector('#deposit-switch').getAttribute('aria-checked') === 'true');
    await page.type('#deposit-note', 'Paid by card on the call, ref 55881');
    await page.click('#deposit-save');
    await sleep(400);
    check('the owner marks the deposit received and keeps a private note', (await db.get('SELECT deposit_received, deposit_note FROM clients LIMIT 1')).deposit_received === 1 && /55881/.test((await db.get('SELECT deposit_note FROM clients LIMIT 1')).deposit_note), 1);
    await page.screenshot({ path: path.join(SHOTS, 'c12-owner-contract-sent.png'), fullPage: true });

    /* ---------- client: the Step 2 banner sits BELOW the form banner while the form is not sent ---------- */
    await cp.setViewport({ width: 390, height: 800 });
    await cp.reload({ waitUntil: 'domcontentloaded' });
    await cp.waitForSelector('#contract-banner');
    check('while the form is not sent, the Step 2 banner is below the Step 1 form banner', await cp.evaluate(() => { const f = document.querySelector('#form-banner'), c = document.querySelector('#contract-banner'); return !!f && !!c && !!(f.compareDocumentPosition(c) & Node.DOCUMENT_POSITION_FOLLOWING) && /Step 1/.test(f.textContent) && /Step 2/.test(c.textContent) && /Sign your agreement/.test(c.textContent); }), await cp.evaluate(() => document.querySelector('.p-main').textContent.slice(0, 300)));
    check('the portal shows Deposit received as a tick and no money anywhere on the home page', await cp.evaluate(() => /Deposit received/.test(document.querySelector('#deposit-tick').textContent) && !/\$|55881|card on the call/.test(document.body.innerText)), 1);
    await cp.screenshot({ path: path.join(SHOTS, 'c13-portal-two-steps-phone.png'), fullPage: true });
    await cp.click('#start-form');
    await cp.waitForSelector('#q-business_name');
    check('the saved answer is back in the field', await cp.$eval('#q-business_name', (e) => e.value) === 'Rivera Plumbing', 1);
    // go to the end quickly through Next; section 2 needs the services list
    const next = async () => { await cp.evaluate(() => [...document.querySelectorAll('.form-nav .btn')].find((b) => /Next/.test(b.textContent)).click()); await sleep(150); };
    await next();
    check('Next goes to section 2 of 9', await cp.evaluate(() => /Section 2 of 9/.test(document.body.textContent)), 1);
    await cp.type('input[aria-label="List your services 1"]', 'Water heaters');
    await cp.keyboard.press('Enter');
    await cp.keyboard.type('Drain cleaning');
    check('Enter in a list adds the next line', await cp.evaluate(() => document.querySelectorAll('input[aria-label^="List your services"]').length >= 2), 1);
    await cp.evaluate(() => [...document.querySelectorAll('.q-chips button')].find((b) => b.textContent === 'Ranges only').click());
    check('a choice chip can be tapped and shows as pressed', await cp.evaluate(() => [...document.querySelectorAll('.q-chips button')].find((b) => b.textContent === 'Ranges only').getAttribute('aria-pressed') === 'true'), 1);
    await cp.screenshot({ path: path.join(SHOTS, 'c5-form-section2.png'), fullPage: true });
    await next(); // 3
    await cp.type('#q-main_city', 'Boise');
    // try to send early: go to the last section by tapping the last dot
    await cp.evaluate(() => document.querySelectorAll('.form-dots button')[8].click());
    await sleep(200);
    await cp.evaluate(() => [...document.querySelectorAll('.form-nav .btn')].find((b) => /Send my answers/.test(b.textContent)).click());
    await sleep(300);
    check('sending is allowed now: every required answer is filled', await cp.evaluate(() => !!document.querySelector('dialog[open]')), await cp.evaluate(() => document.body.textContent.slice(-400)));
    await cp.screenshot({ path: path.join(SHOTS, 'c6-confirm-send.png') });
    await cp.evaluate(() => [...document.querySelectorAll('dialog[open] button')].find((b) => /Send my answers/.test(b.textContent)).click());
    await cp.waitForSelector('#thanks');
    check('after sending: Thank you and what happens next, with the timeline on the page', await cp.evaluate(() => /Thank you\. Here is what happens next/.test(document.querySelector('#thanks').textContent) && !!document.querySelector('#timeline') && !document.querySelector('#form-banner')), 1);
    check('the client sees stage, to-dos, timeline, updates, messages and links', await cp.evaluate(() => ['status-card', 'todo', 'timeline', 'updates', 'messages', 'links'].every((id) => !!document.getElementById(id))), 1);
    await cp.screenshot({ path: path.join(SHOTS, 'c7-portal-home-phone.png'), fullPage: true });
    check('no sideways scroll on the portal at 390 wide', await cp.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), await cp.evaluate(() => document.documentElement.scrollWidth));
    await cp.setViewport({ width: 360, height: 760 });
    check('and none at 360 wide', await cp.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), await cp.evaluate(() => document.documentElement.scrollWidth));
    check('the portal tap targets are at least 44 px', await cp.evaluate(() => [...document.querySelectorAll('.portal button.btn:not(.sm), .portal .todo-tick, .portal input.input, .portal textarea')].every((e) => e.getBoundingClientRect().height >= 43.5)), 1);
    // tick a to-do
    await cp.evaluate(() => [...document.querySelectorAll('.todo-tick[aria-checked="false"]')].find((b) => b.getAttribute('aria-label') !== 'Sign your agreement').click()); // that one ticks itself when they sign
    await sleep(500);
    check('tapping a to-do ticks it and it is saved', (await db.get("SELECT COUNT(*) AS n FROM client_tasks WHERE assignee = 'client' AND done = 1")).n >= 2, 1);
    // message
    await cp.type('#p-msg', 'Hello, logo is in my Drive.');
    await cp.click('#p-send');
    await sleep(500);
    check('the client can send a message from the page', (await db.get("SELECT COUNT(*) AS n FROM client_messages WHERE from_role = 'client'")).n === 1 && await cp.evaluate(() => /logo is in my Drive/.test(document.querySelector('.thread').textContent)), 1);

    /* ---------- client: Step 2, read and sign the agreement on a phone (390 wide) ---------- */
    await cp.setViewport({ width: 390, height: 800 });
    await cp.reload({ waitUntil: 'domcontentloaded' });
    await cp.waitForSelector('#contract-banner');
    check('after the form is sent the Step 2 banner is the first step on the page', await cp.evaluate(() => !document.querySelector('#form-banner') && /Step 2/.test(document.querySelector('#contract-banner').textContent) && /Read your agreement, then sign it by typing your name/.test(document.querySelector('#contract-banner').textContent)), 1);
    check('and the Sign your agreement to-do is waiting, not ticked', await cp.evaluate(() => { const t = document.querySelector('.todo-tick[aria-label="Sign your agreement"]'); return !!t && t.getAttribute('aria-checked') === 'false'; }), 1);
    await cp.click('#open-contract');
    await cp.waitForSelector('#sign-section');
    check('the full agreement is readable: title, short clauses, bullets and the price in the text', await cp.evaluate(() => { const b = document.querySelector('.contract-body'); return !!b && /Rivera Plumbing Service Agreement/.test(document.querySelector('h1').textContent) && b.querySelectorAll('h2.ct-h').length >= 9 && b.querySelectorAll('ul.ct-list li').length >= 6 && /\$1,000/.test(b.textContent) && /Domain And Hosting/.test(b.textContent) && !/\[FILL IN/.test(b.textContent); }), await cp.evaluate(() => document.querySelector('.p-main').textContent.slice(0, 200)));
    check('the contract page has no sideways scroll at 390 wide', await cp.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), await cp.evaluate(() => document.documentElement.scrollWidth));
    check('the signing area tells the client that typing the name and ticking the box counts as the signature', await cp.evaluate(() => /Type your full name to sign/.test(document.body.textContent) && /counts as your signature/.test(document.querySelector('#sign-help').textContent) && /I have read and I agree/.test(document.querySelector('#sign-section').textContent)), 1);
    check('the Sign button is off at the start', await cp.evaluate(() => document.querySelector('#sign-btn').hasAttribute('disabled')), 1);
    await cp.type('#sign-name', 'Ana Rivera');
    check('a name alone is not enough: the button stays off', await cp.evaluate(() => document.querySelector('#sign-btn').hasAttribute('disabled')), 1);
    await cp.$eval('#sign-name', (e) => { e.value = ''; e.dispatchEvent(new Event('input', { bubbles: true })); });
    await cp.evaluate(() => document.querySelector('label[for="sign-agree"]').click());
    check('the tick alone is not enough either', await cp.evaluate(() => document.querySelector('#sign-agree').checked && document.querySelector('#sign-btn').hasAttribute('disabled')), 1);
    await cp.type('#sign-name', 'Ana');
    check('one word is not a full name: still off', await cp.evaluate(() => document.querySelector('#sign-btn').hasAttribute('disabled')), 1);
    await cp.type('#sign-name', ' Rivera');
    check('name and tick together turn the button on', await cp.evaluate(() => !document.querySelector('#sign-btn').hasAttribute('disabled')), 1);
    check('the signing controls are at least 44 px tall and nothing runs off the screen', await cp.evaluate(() => ['#sign-name', '#sign-btn', 'label[for="sign-agree"]', '#contract-back'].every((s) => { const r = document.querySelector(s).getBoundingClientRect(); return (s === '#contract-back' || r.height >= 43.5) && r.right <= window.innerWidth + 0.5 && r.left >= -0.5; })), 1);
    await cp.screenshot({ path: path.join(SHOTS, 'c14-contract-sign-phone.png'), fullPage: true });
    check('the agreement page has no dashes and never says cost', await cp.evaluate(() => !/[–—]/.test(document.body.innerText) && !/\bcost/i.test(document.body.innerText)), 1);
    await cp.click('#sign-btn');
    await cp.waitForSelector('#signed-box');
    check('after signing the client gets a confirmation with the date and time and a download link', await cp.evaluate(() => { const b = document.querySelector('#signed-box'); return /You signed your agreement/.test(b.textContent) && /Signed as Ana Rivera on/.test(b.textContent) && /20\d\d/.test(b.textContent) && !!b.querySelector('a#download-copy[href="/api/portal/contract/print"]'); }), await cp.evaluate(() => document.querySelector('#signed-box').textContent));
    check('and the agreement is read only: no name box, no tick, no sign button', await cp.evaluate(() => !document.querySelector('#sign-name') && !document.querySelector('#sign-agree') && !document.querySelector('#sign-btn') && !document.querySelector('.contract-body input, .contract-body textarea')), 1);
    const sg = await db.get("SELECT status, signed_name, body_hash FROM contracts WHERE status = 'signed'");
    check('the signature is saved with the name, the status and the fingerprint', sg && sg.signed_name === 'Ana Rivera' && /^[0-9a-f]{64}$/.test(sg.body_hash), sg);
    check('the download link opens the printable copy', await cp.evaluate(async () => { const r = await fetch('/api/portal/contract/print'); const t = await r.text(); return r.status === 200 && /Ana Rivera/.test(t) && /Signed on/.test(t); }), 1);
    await cp.screenshot({ path: path.join(SHOTS, 'c15-contract-signed-phone.png'), fullPage: true });
    check('no sideways scroll after signing', await cp.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 1);
    await cp.click('#contract-back');
    await cp.waitForSelector('#contract-signed');
    check('back on the project page it says Agreement signed and the to-do is ticked', await cp.evaluate(() => /Agreement signed/.test(document.querySelector('#contract-signed').textContent) && !document.querySelector('#contract-banner') && document.querySelector('.todo-tick[aria-label="Sign your agreement"]').getAttribute('aria-checked') === 'true'), 1);
    check('the signed home page still shows no money, only the Deposit received tick', await cp.evaluate(() => !/\$|55881/.test(document.body.innerText) && !!document.querySelector('#deposit-tick')), 1);
    await cp.screenshot({ path: path.join(SHOTS, 'c16-portal-signed-phone.png'), fullPage: true });

    /* ---------- client: the setup guides on a phone (390 wide) ---------- */
    const noSide = () => cp.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
    const bigEnough = (sel) => cp.evaluate((s) => { const els = [...document.querySelectorAll(s)]; return els.length > 0 && els.every((e) => { const r = e.getBoundingClientRect(); return r.height >= 43.5 && r.left >= -0.5 && r.right <= window.innerWidth + 0.5; }); }, sel);
    const cleanWords = () => cp.evaluate(() => { const t = document.body.innerText; return !/[–—]/.test(t) && !/\bcost/i.test(t) && !/\b(simple|simply|real|really)\b/i.test(t); });
    const openGuide = async (key) => { await cp.evaluate((k) => document.querySelector('.g-row[data-guide="' + k + '"]').click(), key); await cp.waitForSelector('.guide-wrap #guide-done'); };
    const backHome = async () => { await cp.click('#guide-back'); await cp.waitForSelector('#guides'); };
    check('the home page has a What you need to do list with the total time and the no call line', await cp.evaluate(() => { const s = document.querySelector('#guides'); return !!s && /What you need to do/.test(s.textContent) && /About 1 hour/.test(s.querySelector('.count').textContent) && /No call needed, the guides show you each step/.test(s.textContent) && s.querySelectorAll('.g-row').length === 5; }), await cp.evaluate(() => (document.querySelector('#guides') || {}).textContent));
    check('each guide row shows its own time and is a big tap target', await bigEnough('.g-row') && await cp.evaluate(() => [...document.querySelectorAll('.g-row')].every((r) => /\d+ minutes?|1 hour/.test(r.textContent))), 1);
    check('guided to-dos link to their guide with a big button', await bigEnough('.g-open') && await cp.evaluate(() => document.querySelectorAll('.g-open').length === 5), 1);
    check('the guide list does not scroll sideways and has clean words', await noSide() && await cleanWords(), 1);
    await cp.screenshot({ path: path.join(SHOTS, 'g1-guides-home-phone.png'), fullPage: true });
    // a to-do button opens its guide, the tick on a guided to-do does not tick it
    await cp.evaluate(() => document.querySelector('.g-open[data-guide="gbp"]').click());
    await cp.waitForSelector('.guide-wrap #guide-done');
    check('the Open the guide button on a to-do opens that guide', await cp.evaluate(() => /Add us to your Google Business Profile/.test(document.querySelector('.g-title').textContent)), 1);
    check('a guide shows a time, intro, numbered steps (one action each) and the agency email', await cp.evaluate(() => document.querySelectorAll('.g-steps > li').length >= 8 && /About 5 minutes/.test(document.querySelector('.g-meta').textContent) && /sitesbynjabulo@gmail\.com/.test(document.querySelector('.g-steps').textContent) && /Manager/.test(document.querySelector('.g-steps').textContent)), 1);
    check('the guide ends with Done and a Stuck? Message Njabulo line', await cp.evaluate(() => /^Done$/.test(document.querySelector('#guide-done').textContent.trim()) && /Stuck\?/.test(document.querySelector('.g-stuck').textContent) && /Message Njabulo/.test(document.querySelector('#guide-stuck').textContent)), 1);
    check('guide tap targets are 44 px or more and nothing runs off the screen', await bigEnough('.guide-wrap .g-btn, .guide-wrap .g-donebtn, .guide-wrap .g-back') && await noSide() && await cleanWords(), 1);
    await cp.screenshot({ path: path.join(SHOTS, 'g2-guide-gbp-phone.png'), fullPage: true });
    await cp.click('#guide-done');
    await cp.waitForFunction(() => /Done\. Tap to undo/.test(document.querySelector('#guide-done').textContent));
    check('Done is saved on the server and ticks the matching to-do', (await db.get("SELECT done FROM client_guides WHERE guide_key = 'gbp'")).done === 1 && (await db.get("SELECT done FROM client_tasks WHERE guide = 'gbp'")).done === 1, 1);
    await backHome();
    check('back on the list the guide shows Done and its to-do is ticked', await cp.evaluate(() => /Done/.test(document.querySelector('.g-row[data-guide="gbp"]').textContent) && /1 of 5 done/.test(document.querySelector('#guides-progress').textContent) && [...document.querySelectorAll('.todo-tick')].find((b) => b.getAttribute('aria-label') === 'Add us to your Google Business Profile').getAttribute('aria-checked') === 'true'), 1);
    // search console: two ways to verify
    await openGuide('search_console');
    check('Search Console explains both verification ways in plain steps', await cp.evaluate(() => { const t = document.querySelector('.guide-wrap').textContent; return document.querySelectorAll('.g-option').length === 2 && /HTML tag/.test(t) && /TXT record/.test(t) && /Full/.test(t) && /Users and permissions/.test(t) && /one short line of code/.test(t); }), 1);
    check('and fits the phone', await noSide() && await bigEnough('.guide-wrap .g-btn') && await cleanWords(), 1);
    await cp.screenshot({ path: path.join(SHOTS, 'g3-guide-search-console-phone.png'), fullPage: true });
    await backHome();
    // analytics: the measurement id message button
    await openGuide('analytics');
    check('Analytics asks for the Measurement ID and to be added as Editor', await cp.evaluate(() => /Measurement ID/.test(document.body.textContent) && /Editor/.test(document.body.textContent) && /Account access management/.test(document.body.textContent)), 1);
    await cp.evaluate(() => [...document.querySelectorAll('.g-btn')].find((b) => /Write the message/.test(b.textContent)).click());
    await cp.waitForSelector('#p-msg');
    check('Write the message goes to the Messages box with the words ready', await cp.evaluate(() => /^My Google Analytics Measurement ID is:/.test(document.querySelector('#p-msg').value) && document.activeElement === document.querySelector('#p-msg')), await cp.evaluate(() => document.querySelector('#p-msg').value));
    await cp.$eval('#p-msg', (e) => { e.value = ''; e.dispatchEvent(new Event('input', { bubbles: true })); });
    // citations: each directory its own tick with progress
    await openGuide('citations');
    check('Citations explains what a citation is, the one rule, and has 7 directories', await cp.evaluate(() => /A citation is any website that lists your business name, address and phone number/.test(document.body.textContent) && /exactly the same as they are on your Google Business Profile/.test(document.querySelector('#guide-rule').textContent) && document.querySelectorAll('details.g-dir').length === 7), 1);
    check('progress starts at 0 of 6 and Done is off with a hint', await cp.evaluate(() => /^0 of 6 done$/.test(document.querySelector('#dir-progress').textContent.trim()) && document.querySelector('#guide-done').hasAttribute('disabled') && /Tick every directory first\. 6 to go/.test(document.querySelector('#guide-done-hint').textContent)), 1);
    check('the directory rows are big tap targets', await bigEnough('details.g-dir > summary'), 1);
    await cp.evaluate(() => document.querySelector('#dir-cit_apple summary').click());
    check('a directory says where to go, what to type and how we get access (Apple: add a team member, Company Manager)', await cp.evaluate(() => { const b = document.querySelector('#dir-cit_apple'); return /Open Apple Business Connect/.test(b.textContent) && /Team/.test(b.textContent) && /Company Manager/.test(b.textContent) && /sitesbynjabulo@gmail\.com/.test(b.textContent); }), 1);
    await cp.evaluate(() => { document.querySelector('#dir-cit_yellowpages summary').click(); document.querySelector('#dir-cit_bbb summary').click(); document.querySelector('#dir-cit_bing summary').click(); });
    check('Yellow Pages says plainly there is no add-user option, BBB says nothing to send us, Bing explains Manage users', await cp.evaluate(() => /No add-user option here/.test(document.querySelector('#dir-cit_yellowpages').textContent) && /Nothing to send us/.test(document.querySelector('#dir-cit_bbb').textContent) && /Manage users/.test(document.querySelector('#dir-cit_bing').textContent) && /Bonus/.test(document.querySelector('#dir-cit_bbb summary').textContent)), 1);
    check('open directories fit the phone and every tick button is big', await noSide() && await bigEnough('.g-tick') && await cleanWords(), 1);
    await cp.screenshot({ path: path.join(SHOTS, 'g4-guide-citations-phone.png'), fullPage: true });
    const tickDir = async (k) => { await cp.evaluate((key) => { const d = document.getElementById('dir-' + key); if (!d.open) d.querySelector('summary').click(); }, k); await cp.evaluate((key) => document.querySelector('.g-tick[data-dir="' + key + '"]').click(), k); await cp.waitForFunction((key) => document.querySelector('.g-tick[data-dir="' + key + '"]').getAttribute('aria-pressed') === 'true', {}, k); };
    await tickDir('cit_bing'); await tickDir('cit_apple'); await tickDir('cit_yelp');
    check('ticking directories shows 3 of 6 and saves each one', await cp.evaluate(() => /^3 of 6 done$/.test(document.querySelector('#dir-progress').textContent.trim())) && (await db.get("SELECT COUNT(*) AS n FROM client_guides WHERE guide_key LIKE 'cit_%' AND done = 1")).n === 3, 1);
    await tickDir('cit_bbb');
    check('the bonus directory does not move the required progress', await cp.evaluate(() => /^3 of 6 done$/.test(document.querySelector('#dir-progress').textContent.trim()) && document.querySelector('#guide-done').hasAttribute('disabled')), 1);
    await tickDir('cit_facebook'); await tickDir('cit_yellowpages'); await tickDir('cit_foursquare');
    check('with all 6 ticked Done turns on', await cp.evaluate(() => /^6 of 6 done$/.test(document.querySelector('#dir-progress').textContent.trim()) && !document.querySelector('#guide-done').hasAttribute('disabled')), 1);
    await cp.click('#guide-done');
    await cp.waitForFunction(() => /Done\. Tap to undo/.test(document.querySelector('#guide-done').textContent));
    check('Done on citations is saved and ticks its to-do', (await db.get("SELECT done FROM client_tasks WHERE guide = 'citations'")).done === 1, 1);
    await backHome();
    check('the list shows citations with its directory count', await cp.evaluate(() => /6 of 6 directories/.test(document.querySelector('.g-row[data-guide="citations"]').textContent)), 1);
    // the safe login note, then Stuck
    await openGuide('logins');
    check('the safe login guide says never type a password in a message and how to share', await cp.evaluate(() => /Never type a password in a message here/.test(document.body.textContent) && /password manager/.test(document.body.textContent) && /Registrar/.test(document.body.textContent) && !/\b(on a call|phone call|book a call|read it to us)\b/i.test(document.querySelector('.guide-wrap').textContent)), 1);
    check('and fits the phone', await noSide() && await bigEnough('.guide-wrap .g-btn, .guide-wrap .g-donebtn') && await cleanWords(), 1);
    await cp.click('#guide-stuck');
    await cp.waitForSelector('#p-msg');
    check('Stuck? Message Njabulo goes to the Messages box and names the guide', await cp.evaluate(() => /I am stuck on this guide: Send us a login the safe way/.test(document.querySelector('#p-msg').value)), await cp.evaluate(() => document.querySelector('#p-msg').value));
    await cp.$eval('#p-msg', (e) => { e.value = ''; e.dispatchEvent(new Event('input', { bubbles: true })); });
    // a video the owner sets shows as click to play
    await page.evaluate(async () => { await fetch('/api/guide-videos/gbp', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ url: 'https://www.youtube.com/watch?v=abcdefghijk', title: 'Add us on Google in 2 minutes' }) }); });
    await cp.reload({ waitUntil: 'domcontentloaded' });
    await cp.waitForSelector('#guides');
    await openGuide('gbp');
    check('a guide video shows as a big play tile with a YouTube link', await cp.evaluate(() => { const v = document.querySelector('#guide-video'); return !!v && /Add us on Google in 2 minutes/.test(v.textContent) && v.querySelector('a[href="https://www.youtube.com/watch?v=abcdefghijk"]') && !v.querySelector('iframe') && v.querySelector('.g-video-play').getBoundingClientRect().height >= 43.5; }), 1);
    await cp.click('.g-video-play');
    check('tapping it plays in the page through the no-cookie YouTube player', await cp.evaluate(() => { const f = document.querySelector('#guide-video iframe'); return !!f && f.src.startsWith('https://www.youtube-nocookie.com/embed/abcdefghijk'); }), 1);
    await cp.screenshot({ path: path.join(SHOTS, 'g5-guide-video-phone.png'), fullPage: true });
    await page.evaluate(async () => { await fetch('/api/guide-videos/gbp', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ url: '' }) }); });
    await backHome();
    check('the whole guides area has no dashes and never says cost', await cleanWords(), 1);
    await cp.setViewport({ width: 360, height: 760 });
    check('and nothing scrolls sideways at 360 wide', await noSide(), 1);

    // separation in the browser
    await cp.goto(BASE + '/#/clients', { waitUntil: 'domcontentloaded' });
    await cp.waitForSelector('.portal');
    check('a client who types the owner address still only gets the portal', await cp.evaluate(() => !document.querySelector('.nav') && !document.querySelector('.rail') && !!document.querySelector('.portal')), 1);
    check('and the server refuses the owner data to that browser', await cp.evaluate(async () => (await Promise.all(['/api/leads', '/api/clients', '/api/today', '/api/settings'].map((u) => fetch(u).then((r) => r.status)))).every((s) => s === 403)), 1);
    check('the client page has no dashes in what it says', await cp.evaluate(() => !/[\u2013\u2014]/.test(document.body.innerText)), 1);
    check('and never says "cost"', await cp.evaluate(() => !/\bcost/i.test(document.body.innerText)), 1);

    /* ---------- owner sees the answers, the unread message, the badge ---------- */
    await page.goto(BASE + '/#/clients');
    await page.waitForSelector('.client-row');
    check('the Clients list shows Form submitted, the new message and the stage', await page.evaluate(() => { const t = document.querySelector('.client-row').textContent; return /Form submitted/.test(t) && /1 new message/.test(t) && /Onboarding/.test(t); }), await page.evaluate(() => document.querySelector('.client-row').textContent));
    await page.screenshot({ path: path.join(SHOTS, 'c8-clients-list.png') });
    await page.click('.client-row a');
    await page.waitForSelector('#copy-answers');
    await page.waitForSelector('#ct-copy');
    check('the owner sees the signed name, a copy button and a void button, and no text box (locked)', await page.evaluate(() => /Signed by Ana Rivera/.test(document.body.textContent) && !!document.querySelector('#ct-copy') && !!document.querySelector('#ct-void') && !document.querySelector('#ct-body') && /Deposit received/.test(document.querySelector('#deposit-switch').textContent)), 1);
    await page.screenshot({ path: path.join(SHOTS, 'c17-owner-contract-signed.png'), fullPage: true });
    await page.evaluate(() => document.querySelector('details.fold summary').click());
    await sleep(200);
    check('the owner reads the answers in a clean read-only layout', await page.evaluate(() => { const a = document.querySelector('.answers'); return !!a && /Rivera Plumbing/.test(a.textContent) && /Water heaters/.test(a.textContent) && /Boise/.test(a.textContent) && !a.querySelector('input,textarea'); }), 1);
    await page.screenshot({ path: path.join(SHOTS, 'c9-owner-answers.png'), fullPage: true });
    check('there is a Copy all answers button and a reopen button', await page.evaluate(() => !!document.querySelector('#copy-answers') && [...document.querySelectorAll('button')].some((b) => /Let the client edit again/.test(b.textContent))), 1);
    check('the owner sees the client message', await page.evaluate(() => /logo is in my Drive/.test(document.querySelector('.thread').textContent)), 1);
    check('the owner sees which guides the client ticked, with a switch for each guide and directory', await page.evaluate(() => { const l = document.querySelector('#guide-status'); return !!l && l.querySelectorAll('input[data-guide-switch]').length === 12 && /Done/.test(l.querySelector('.gs-row[data-guide="gbp"]').textContent) && /Done/.test(l.querySelector('.gs-row[data-guide="citations"]').textContent) && /6 of 6 directories ticked/.test(l.textContent) && /Not done yet/.test(l.querySelector('.gs-row[data-guide="analytics"]').textContent); }), await page.evaluate(() => (document.querySelector('#guide-status') || {}).textContent));
    await page.screenshot({ path: path.join(SHOTS, 'g6-owner-guides.png'), fullPage: true });
    await page.evaluate(() => document.querySelector('input[data-guide-switch="cit_facebook"]').click());
    await page.waitForFunction(() => /Off/.test(document.querySelector('.gs-row[data-guide="cit_facebook"]').textContent));
    check('the owner switches Facebook off for this client and it is saved', (await db.get("SELECT enabled FROM client_guides WHERE guide_key = 'cit_facebook'")).enabled === 0 && await page.evaluate(() => /5 of 5 directories ticked/.test(document.querySelector('#guide-status').textContent)), 1);
    await cp.reload({ waitUntil: 'domcontentloaded' });
    await cp.waitForSelector('#guides');
    await openGuide('citations');
    check('that client now sees 6 directories and no Facebook', await cp.evaluate(() => document.querySelectorAll('details.g-dir').length === 6 && !document.querySelector('#dir-cit_facebook') && /^5 of 5 done$/.test(document.querySelector('#dir-progress').textContent.trim())), 1);
    await backHome();
    await page.evaluate(() => document.querySelector('input[data-guide-switch="cit_facebook"]').click());
    await page.waitForFunction(() => !/Off/.test(document.querySelector('.gs-row[data-guide="cit_facebook"]').textContent));
    check('the owner has a place to set a video for each guide', await page.evaluate(() => document.querySelectorAll('input[id^="gv-url-"]').length === 5), 1);
    await page.evaluate(() => { const i = document.querySelector('#gv-url-analytics'); i.value = 'https://youtu.be/abcdefghijk'; document.querySelector('#gv-title-analytics').value = 'Set up Analytics'; document.querySelector('#gv-save-analytics').click(); });
    await sleep(500);
    check('and saving one stores it for every client, clearing it removes it', (await db.get("SELECT COUNT(*) AS n FROM settings WHERE key = 'guide_video_analytics'")).n === 1 && await page.evaluate(async () => { await fetch('/api/guide-videos/analytics', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ url: '' }) }); return true; }) && (await db.get("SELECT COUNT(*) AS n FROM settings WHERE key = 'guide_video_analytics'")).n === 0, 1);
    for (const w of [390, 360]) {
      await page.setViewport({ width: w, height: 800 });
      await sleep(150);
      check('the owner client page does not scroll sideways at ' + w, await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), await page.evaluate(() => document.documentElement.scrollWidth));
    }
    await page.goto(BASE + '/#/clients');
    await page.waitForSelector('.client-row');
    check('the Clients list does not scroll sideways at 360 wide', await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 1);
    await page.screenshot({ path: path.join(SHOTS, 'c10-clients-list-phone.png') });
    await page.setViewport({ width: 1366, height: 900 });

    /* ---------- login screen serves both, log out works for both ---------- */
    await cp.evaluate(() => document.querySelector('#portal-logout').click());
    await cp.waitForSelector('#login-email');
    check('the client can log out and sees the sign in screen', await cp.evaluate(() => !!document.querySelector('#login-email') && !!document.querySelector('#pw')), 1);
    await cp.type('#login-email', 'ana@rivera-plumbing.com'); await cp.type('#pw', 'wrong-password-1'); await cp.keyboard.press('Enter');
    await cp.waitForFunction(() => /not right/.test(document.querySelector('.err').textContent), { timeout: 5000 });
    check('a wrong client password shows a plain message and stays on the screen', await cp.evaluate(() => !!document.querySelector('#login-email')), 1);
    await cp.$eval('#pw', (e) => { e.value = ''; });
    await cp.type('#pw', CPW); await cp.keyboard.press('Enter');
    await cp.waitForSelector('.portal');
    check('the client signs back in with email and password', true, 1);
    await page.evaluate(() => document.querySelector('#logout-rail').click());
    await page.waitForSelector('#login-email');
    check('the owner can log out too, and is shown the same sign in screen', await page.evaluate(() => !!document.querySelector('#login-email')), 1);
    await page.type('#pw', PW); await page.keyboard.press('Enter');
    await page.waitForSelector('#app');
    check('the owner signs back in with only the password', await page.evaluate(() => !!document.querySelector('.nav a[data-nav="clients"]')), 1);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#app');
    check('and stays signed in after a reload', true, 1);
    check('no script errors during the whole run', errors.length === 0, errors);
  } catch (e) {
    check('clients UI run crashed', false, e.stack);
  } finally {
    await browser.close();
    srv.close();
    try { await db.close(); } catch (e) { /* ignore */ }
    const bad = results.filter((x) => !x.ok);
    console.log(`\n${results.length - bad.length} passed, ${bad.length} failed. Screenshots in ${SHOTS}`);
    process.exit(bad.length ? 1 : 0);
  }
})();
