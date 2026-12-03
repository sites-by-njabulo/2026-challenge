'use strict';
/* Browser test for the Scripts page (booked calls, the reminder texts, the message library) at phone width, in Edge via puppeteer-core.
   Runs the app in this process on PGlite. Nothing is sent anywhere: the clipboard is stubbed and no sms: link is followed.
   Run: node --no-warnings test/scripts-ui.js */
const fs = require('node:fs');
const path = require('node:path');
const puppeteer = require('C:/Users/Admin1/webdesign-landing/My websites/My Projects/Projects/AI Video Editor/tools/node_modules/puppeteer-core');

const SHOTS = path.join(__dirname, 'shots');
fs.mkdirSync(SHOTS, { recursive: true });
const PORT = 4394, BASE = 'http://127.0.0.1:' + PORT;
const PW = 'ui-owner-' + Math.random().toString(36).slice(2, 10);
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
  try {
    const page = await browser.newPage();
    page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
    page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push('console: ' + m.text()); });
    /* the clipboard is stubbed so the test can see what Copy wrote, and no text ever leaves the page */
    await page.evaluateOnNewDocument(() => { window.__copied = []; Object.defineProperty(navigator, 'clipboard', { value: { writeText: (t) => { window.__copied.push(t); return Promise.resolve(); } }, configurable: true }); });
    await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
    const api = (method, url, body) => page.evaluate(async (m, u, b) => { const r = await fetch(u, { method: m, headers: b ? { 'Content-Type': 'application/json' } : undefined, body: b ? JSON.stringify(b) : undefined }); return { status: r.status, json: await r.json().catch(() => null) }; }, method, url, body);
    const clickText = (text, sel) => page.evaluate((t, s) => { const el = [...document.querySelectorAll(s)].find((e) => e.textContent.trim() === t); if (!el) throw new Error('no ' + s + ' with text ' + t); el.click(); }, text, sel);
    const wait = (sel) => page.waitForSelector(sel, { timeout: 8000 });

    await page.goto(BASE + '/', { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#pw');
    await page.type('#pw', PW); await page.type('#setup-code', SETUP_TOKEN); await page.keyboard.press('Enter');
    await page.waitForSelector('#app');

    /* ---------- navigation ---------- */
    check('the navigation has Scripts in the place of Stats, and no Stats', await page.evaluate(() => [...document.querySelectorAll('.nav a')].map((a) => a.textContent.trim()).join('|') === 'Today|Calls|Leads|Pipeline|Email|Scripts|Content|Clients'), 1);
    check('there is no badge on the Scripts tab while no text is due', await page.evaluate(() => !document.querySelector('.nav-badge')), 1);
    await page.goto(BASE + '/#/stats');
    await sleep(500);
    check('the old Stats address just goes back to Today', await page.evaluate(() => location.hash === '#/today'), await page.evaluate(() => location.hash));

    /* two leads to work with (the browser is signed in as the owner) */
    const A = (await api('POST', '/api/leads', { business_name: 'Bk Plumbing', owner_name: 'Dana Cole', phone: '(317) 555-0141', state: 'IN', status: 'replied' })).json.lead;
    const B = (await api('POST', '/api/leads', { business_name: 'Bk Heating', owner_name: 'Sam Ortiz', phone: '(212) 555-0143', state: 'NY' })).json.lead;
    await api('POST', '/api/leads', { business_name: 'Bk No Zone', phone: '555 0142' });

    /* ---------- the empty page ---------- */
    await page.goto(BASE + '/#/scripts');
    await wait('.bk-lib');
    await sleep(400);
    check('the page is called Scripts', await page.evaluate(() => document.querySelector('h1').textContent === 'Scripts' && document.title.startsWith('Scripts') && document.querySelector('.nav a[aria-current="page"]').dataset.nav === 'scripts'), 1);
    check('"Texts due now" is hidden when nothing is due', await page.evaluate(() => !document.querySelector('.bk-duebox') && !/Texts due now/.test(document.body.textContent)), 1);
    check('three groups: Booking, Interested but not booked, Calling', await page.evaluate(() => [...document.querySelectorAll('details.bk-group > summary')].map((s) => s.firstChild.textContent).join('|') === 'Booking|Interested but not booked|Calling'), 1);
    await page.evaluate(() => document.querySelectorAll('details.bk-group').forEach((d) => { d.open = true; }));
    check('every situation is there with its name, a "when to use" line and the text: 6 booking, 4 interested, 3 for calling', await page.evaluate(() => { const g = (n) => document.querySelectorAll('details[data-group="' + n + '"] .bk-msg').length; return g('booking') === 6 && g('interested') === 4 && g('calling') === 3 && [...document.querySelectorAll('.bk-msg')].every((m) => m.querySelector('h3').textContent && m.querySelector('.hint').textContent.length > 10 && m.querySelector('.script').textContent.length > 20); }), 1);
    check('the new "they have not confirmed the agreement or contract" text is in Booking', await page.evaluate(() => /not confirmed the agreement or contract/i.test(document.querySelector('details[data-group="booking"]').textContent)), 1);
    check('the call script, the someone-else script and the objections show here, from the same settings', await page.evaluate(() => { const t = document.querySelector('details[data-group="calling"]').textContent; return /Call script/.test(t) && /Someone else answers/.test(t) && /Objections/.test(t) && /WHEN SOMEONE ELSE ANSWERS/.test(t) && /Not interested/.test(t); }), 1);
    check('with nobody picked the blanks stay visible ({name}, {business}, {time})', await page.evaluate(() => { const t = document.querySelector('details[data-group="booking"] .script').textContent; return /\{name\}/.test(t) && /\{time\}/.test(t); }), 1);
    const txt = await page.evaluate(() => document.querySelector('main').innerText);
    check('the page text has no em dash, no en dash and never says cost', !/[\u2013\u2014]/.test(txt) && !/\bcost/i.test(txt), txt.match(/.{20}[\u2013\u2014].{20}|.{20}\bcost.{20}/i));
    check('no sideways scroll at 390 wide', await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth <= 1), await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth));
    await page.screenshot({ path: path.join(SHOTS, 's1-scripts-empty-phone.png'), fullPage: true });

    /* ---------- Copy and Open in Messages ---------- */
    const firstText = await page.evaluate(() => document.querySelector('details[data-group="booking"] .bk-msg .script').textContent);
    await page.evaluate(() => [...document.querySelectorAll('details[data-group="booking"] .bk-msg')][0].querySelector('button').click());
    await sleep(200);
    const copied = await page.evaluate(() => window.__copied.slice());
    check('Copy puts exactly the text on the clipboard and says Copied', copied.length === 1 && copied[0] === firstText && await page.evaluate(() => /Copied/.test(document.querySelector('#toasts').textContent)), copied);
    check('Open in Messages is an sms: link with ?&body= and the text in it', await page.evaluate(() => { const a = document.querySelector('details[data-group="booking"] .bk-msg a[href^="sms:"]'); return !!a && /^sms:\?&body=/.test(a.getAttribute('href')) && a.textContent.includes('Open in Messages'); }), 1);
    await page.evaluate(() => { window.__nav = []; document.querySelector('details[data-group="booking"] .bk-msg a[href^="sms:"]').addEventListener('click', (e) => { window.__nav.push(e.defaultPrevented); e.preventDefault(); }, true); });
    await page.evaluate(() => document.querySelector('details[data-group="booking"] .bk-msg a[href^="sms:"]').click());
    check('with the blanks still empty it will not open Messages, it asks to pick a person', await page.evaluate(() => /Pick a person first/.test(document.querySelector('#toasts').textContent)), 1);

    /* ---------- editing a message in place, saved to settings ---------- */
    await page.evaluate(() => [...document.querySelectorAll('.bk-msg[data-key="msg_maybe"] button')].find((b) => b.textContent.trim() === 'Edit').click());
    await page.waitForSelector('#bk-e-msg_maybe');
    await page.$eval('#bk-e-msg_maybe', (e) => { e.value = 'Hi {name}, it is {my_name}. Happy to send the summary of {business} when you are ready.'; });
    await clickText('Save', '.bk-msg[data-key="msg_maybe"] button');
    await sleep(500);
    check('the edit is saved to settings and shown', (await api('GET', '/api/settings')).json.msg_maybe.startsWith('Hi {name}, it is {my_name}. Happy to send') && await page.evaluate(() => /Happy to send the summary/.test(document.querySelector('.bk-msg[data-key="msg_maybe"] .script').textContent)), 1);
    await page.evaluate(() => [...document.querySelectorAll('.bk-msg[data-key="call_script"] button')].find((b) => b.textContent.trim() === 'Edit').click());
    await page.waitForSelector('#bk-e-call_script');
    await page.$eval('#bk-e-call_script', (e) => { e.value = 'CALL SCRIPT\n\nOpening: hi {owner}'; });
    await clickText('Save', '.bk-msg[data-key="call_script"] button');
    await sleep(500);
    check('the call script is edited here and saved to the same setting the Open pop-up reads', (await api('GET', '/api/settings')).json.call_script === 'CALL SCRIPT\n\nOpening: hi {owner}', 1);

    /* ---------- pick a person ---------- */
    await page.type('#bk-pick', 'Bk Plum');
    await wait('.bk-result');
    await page.click('.bk-result');
    await wait('.bk-person');
    await sleep(500);
    check('picking a person fills in the name and the business, and the call blanks wait for a call time', await page.evaluate(() => { const t = document.querySelector('.bk-msg[data-key="msg_maybe"] .script').textContent; const c = document.querySelector('.bk-msg[data-key="msg_confirm"] .script').textContent; return t.includes('Hi Dana') && t.includes('Bk Plumbing') && /\{time\}/.test(c) && c.includes('Hi Dana'); }), await page.evaluate(() => document.querySelector('.bk-msg[data-key="msg_maybe"] .script').textContent));
    check('the call script fills the owner from the lead too', await page.evaluate(() => /Opening: hi Dana Cole/.test(document.querySelector('.bk-msg[data-key="call_script"] .script').textContent)), 1);
    const href = await page.evaluate(() => document.querySelector('.bk-msg[data-key="msg_maybe"] a[href^="sms:"]').getAttribute('href'));
    check('Open in Messages now has his number in it (+1, digits only)', href.startsWith('sms:+13175550141?&body=Hi%20Dana'), href);
    await page.evaluate(() => [...document.querySelectorAll('.bk-msg[data-key="msg_maybe"] button')].find((b) => b.textContent.trim() === 'Mark sent').click());
    await sleep(500);
    const tl = (await api('GET', '/api/leads/' + A.id)).json.contacts;
    check('Mark sent on a situation text writes a Text entry on the lead', tl.some((c) => c.channel === 'text' && c.outcome === 'sent' && c.content.startsWith('Hi Dana')), tl);

    /* ---------- "They booked" starts the reminders ---------- */
    await page.evaluate(() => document.querySelector('[data-act="they-booked"]').click());
    await wait('dialog[open] #bk-date');
    const day = new Date(Date.now() + 3 * 86400000); const dk = day.getFullYear() + '-' + String(day.getMonth() + 1).padStart(2, '0') + '-' + String(day.getDate()).padStart(2, '0');
    await page.$eval('#bk-date', (e, v) => { e.value = v; e.dispatchEvent(new Event('input', { bubbles: true })); }, dk);
    await page.$eval('#bk-time', (e) => { e.value = '14:00'; e.dispatchEvent(new Event('input', { bubbles: true })); });
    check('the dialog starts on their time zone and shows the time in both zones (theirs and SAST)', await page.evaluate(() => document.querySelector('#bk-tz').value === 'America/Indiana/Indianapolis' && /Their time: .*2:00 PM ET/.test(document.querySelector('.bk-preview').textContent) && /Your time: .*SAST/.test(document.querySelector('.bk-preview').textContent)), await page.evaluate(() => document.querySelector('.bk-preview').textContent));
    await page.screenshot({ path: path.join(SHOTS, 's2-book-dialog-phone.png') });
    await page.click('dialog[open] button[type=submit]');
    await page.waitForFunction(() => !document.querySelector('dialog[open]') && document.querySelector('.bk-call'), { timeout: 8000 });
    await sleep(400);
    const booked = (await api('GET', '/api/booked')).json;
    check('booking creates the call and its three texts', booked.calls.length === 1 && booked.calls[0].messages.map((m) => m.situation + ':' + m.state).join() === 'confirm:due,remind24:scheduled,remind1:scheduled', booked.calls[0].messages.map((m) => m.situation + ':' + m.state));
    check('"Texts due now" appears with the confirmation, and the Scripts tab shows a badge of 1', await page.evaluate(() => !!document.querySelector('.bk-duebox') && document.querySelectorAll('.bk-duebox .bk-step').length === 1 && document.querySelector('.nav a[data-nav="scripts"] .nav-badge').textContent === '1'), 1);
    check('the booked call card shows business, owner, phone, both times, a countdown, the status and the steps with their state', await page.evaluate(() => { const c = document.querySelector('.bk-call'); const t = c.textContent; return /Bk Plumbing/.test(t) && /Dana Cole/.test(t) && /\(317\) 555-0141/.test(t) && /Their time/.test(t) && /Your time/.test(t) && /SAST/.test(t) && /in \d+ (hours|days)/.test(t) && /Scheduled/.test(t) && /Due now/.test(t) && /Scheduled for/.test(t) && c.querySelectorAll('.bk-step').length === 3; }), await page.evaluate(() => document.querySelector('.bk-call').textContent.slice(0, 300)));
    check('the picked person now shows the booked call and the next text', await page.evaluate(() => /Call booked, in/.test(document.querySelector('.bk-person').textContent) && /Next text: Confirmation/.test(document.querySelector('.bk-person').textContent)), await page.evaluate(() => document.querySelector('.bk-person').textContent));
    check('the confirmation in the library is filled with their day and time', await page.evaluate(() => /We are set for \w+day at 2:00 PM ET/.test(document.querySelector('.bk-msg[data-key="msg_confirm"] .script').textContent)), await page.evaluate(() => document.querySelector('.bk-msg[data-key="msg_confirm"] .script').textContent));
    await page.screenshot({ path: path.join(SHOTS, 's3-scripts-booked-phone.png'), fullPage: true });

    /* Copy and Open in Messages on a due text */
    await page.evaluate(() => { window.__copied.length = 0; [...document.querySelectorAll('.bk-duebox .bk-step button')].find((b) => b.textContent.trim() === 'Copy').click(); });
    await sleep(200);
    const dueText = await page.evaluate(() => document.querySelector('.bk-duebox .bk-step textarea').value);
    check('Copy on a due text copies it', await page.evaluate(() => window.__copied.length === 1), 1);
    check('Open in Messages on it carries his number and the text', await page.evaluate((t) => { const a = document.querySelector('.bk-duebox .bk-step a[href^="sms:"]'); return a.getAttribute('href') === 'sms:+13175550141?&body=' + encodeURIComponent(t); }, dueText), 1);

    /* tap targets and font sizes on this busy state */
    const probe = () => {
      const vis = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== 'hidden' && !e.classList.contains('sr-only'); };
      const ctl = [...document.querySelectorAll('main button, main a.btn, main select, main textarea, main input, main summary, .nav a')].filter(vis);
      const small = ctl.filter((e) => e.getBoundingClientRect().height < 43.5 || (e.tagName !== 'INPUT' && e.tagName !== 'TEXTAREA' && e.getBoundingClientRect().width < 43.5)).map((e) => (e.getAttribute('aria-label') || e.textContent || e.tagName).trim().slice(0, 24) + ' ' + Math.round(e.getBoundingClientRect().width) + 'x' + Math.round(e.getBoundingClientRect().height));
      const smallInput = ctl.filter((e) => /^(INPUT|SELECT|TEXTAREA)$/.test(e.tagName) && parseFloat(getComputedStyle(e).fontSize) < 16).map((e) => e.id || e.tagName);
      return { small, smallInput, overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth };
    };
    await page.evaluate(() => { document.querySelectorAll('details.bk-group, details.bk-past, details.bk-you').forEach((d) => { d.open = true; }); });
    let p = await page.evaluate(probe);
    check('every button, field and tab on the page is at least 44 px tall at 390 wide', p.small.length === 0, p.small.slice(0, 6));
    check('every field is 16 px or larger (iOS does not zoom in) and the page does not scroll sideways', p.smallInput.length === 0 && p.overflow <= 1, p);

    /* ---------- mark sent, the due box and badge go away ---------- */
    await page.evaluate(() => [...document.querySelectorAll('.bk-duebox button')].find((b) => b.textContent.trim() === 'Mark sent').click());
    await page.waitForFunction(() => !document.querySelector('.bk-duebox'), { timeout: 6000 });
    await sleep(300);
    check('after Mark sent the due box and the badge are gone, and the step reads Sent', await page.evaluate(() => !document.querySelector('.nav-badge') && /Sent/.test(document.querySelector('.bk-step.st-sent').textContent)), 1);
    check('and the confirmation is a Text entry on the lead', (await api('GET', '/api/leads/' + A.id)).json.contacts.filter((c) => c.channel === 'text').length === 2, 1);
    await page.evaluate(() => { const s = document.querySelector('.bk-step.st-scheduled'); [...s.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Skip').click(); });
    await sleep(500);
    check('Skip marks a step as skipped and offers Put back', await page.evaluate(() => !!document.querySelector('.bk-step.st-skipped') && /Put back/.test(document.querySelector('.bk-step.st-skipped').textContent)), 1);

    /* ---------- booking from the lead page and from the log panel ---------- */
    await page.goto(BASE + '/#/lead/' + B.id);
    await wait('.lead-grid');
    await sleep(500);
    check('the lead page has a "Booked a call" button', await page.evaluate(() => !!document.querySelector('[data-act="booked-call"]') && /Booked a call/.test(document.querySelector('[data-act="booked-call"]').textContent)), 1);
    await clickText('Booked', '.outcomes button');
    await wait('dialog[open] #bk-date');
    check('choosing the outcome "Booked" in the log panel asks for the date and time', await page.evaluate(() => /Bk Heating/.test(document.querySelector('dialog[open]').textContent) && document.querySelector('#bk-tz').value === 'America/New_York'), 1);
    await page.evaluate(() => document.querySelector('dialog[open] .iconbtn').click());
    await sleep(300);
    await page.goto(BASE + '/#/lead/' + A.id);
    await wait('.lead-grid');
    await sleep(600);
    check('a lead with a booked call shows it on the lead page and offers to change the time', await page.evaluate(() => /Call .*, in/.test(document.querySelector('.page-head').textContent) && /Change call time/.test(document.querySelector('[data-act="booked-call"]').textContent)), 1);

    /* ---------- add a booked call from the Scripts page ---------- */
    await page.goto(BASE + '/#/scripts');
    await wait('#add-booked');
    await page.evaluate(() => document.querySelector('#add-booked').click());
    await wait('dialog[open] #bk-find');
    await page.type('#bk-find', 'Bk Heat');
    await wait('dialog[open] .bk-result');
    await page.click('dialog[open] .bk-result');
    await wait('dialog[open] #bk-date');
    check('"Add booked call" searches a lead by name, then asks for the date and time', await page.evaluate(() => /Sam Ortiz/.test(document.querySelector('dialog[open]').textContent)), 1);
    await page.$eval('#bk-date', (e, v) => { e.value = v; e.dispatchEvent(new Event('input', { bubbles: true })); }, dk);
    await page.$eval('#bk-time', (e) => { e.value = '09:15'; e.dispatchEvent(new Event('input', { bubbles: true })); });
    await page.click('dialog[open] button[type=submit]');
    await page.waitForFunction(() => !document.querySelector('dialog[open]') && document.querySelectorAll('.bk-call').length === 2, { timeout: 8000 });
    check('it shows up in Booked calls, sorted by call time (the 9:15 AM New York call comes before the 2 PM Indianapolis one)', await page.evaluate(() => [...document.querySelectorAll('.bk-call h3')].map((h) => h.textContent).join('|') === 'Bk Heating|Bk Plumbing'), await page.evaluate(() => [...document.querySelectorAll('.bk-call h3')].map((h) => h.textContent)));
    await page.evaluate(() => document.querySelector('.nav a[data-nav="scripts"]').scrollIntoView());
    p = await page.evaluate(probe);
    check('still no small tap targets or sideways scroll with two booked calls and a due text', p.small.length === 0 && p.smallInput.length === 0 && p.overflow <= 1, p);
    await page.screenshot({ path: path.join(SHOTS, 's4-scripts-two-calls-phone.png'), fullPage: true });
    const txt2 = await page.evaluate(() => document.querySelector('main').innerText);
    check('still no dashes and no "cost" anywhere on the busy page', !/[\u2013\u2014]/.test(txt2) && !/\bcost/i.test(txt2), 1);

    /* ---------- desktop width ---------- */
    await page.setViewport({ width: 1366, height: 900 });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await wait('.bk-lib');
    await sleep(500);
    check('on a wide screen the page fits too', await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth <= 1), 1);
    await page.screenshot({ path: path.join(SHOTS, 's5-scripts-desktop.png') });
    check('no script errors in the console during the whole run', errors.length === 0, errors);
  } catch (e) {
    check('UI run crashed', false, String(e && e.stack || e).slice(0, 600));
  } finally {
    await Promise.race([browser.close().catch(() => {}), sleep(4000)]); // closing Edge can hang on Windows, the result must still be printed
    srv.close();
    try { await db.close(); } catch (e) { /* ignore */ }
    const bad = results.filter((x) => !x.ok);
    console.log(`\n${results.length - bad.length} passed, ${bad.length} failed.`);
    process.exit(bad.length ? 1 : 0);
  }
})();
