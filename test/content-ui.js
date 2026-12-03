'use strict';
/* Browser test for the Content page (one post a day to 31 Dec 2026) at phone width, in Edge via puppeteer-core.
   Runs the app in this process on PGlite. The page clock is pinned (Date is replaced in the page) so "today" is a known day.
   Run: node --no-warnings test/content-ui.js */
const fs = require('node:fs');
const path = require('node:path');
const puppeteer = require('C:/Users/Admin1/webdesign-landing/My websites/My Projects/Projects/AI Video Editor/tools/node_modules/puppeteer-core');

const SHOTS = path.join(__dirname, 'shots');
fs.mkdirSync(SHOTS, { recursive: true });
const PORT = 4395, BASE = 'http://127.0.0.1:' + PORT;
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
const THU = '2026-12-03T10:00:00Z', SAT = '2026-12-05T10:00:00Z', SUN = '2026-12-06T10:00:00Z';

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
    /* the page's clock: Date() and Date.now() follow the time kept in sessionStorage, so a reload keeps it */
    await page.evaluateOnNewDocument(() => {
      const Real = Date;
      const pinned = () => { const v = sessionStorage.getItem('fakeNow'); return v ? Number(v) : null; };
      class Fake extends Real { constructor(...a) { if (a.length === 0 && pinned() != null) super(pinned()); else super(...a); } static now() { return pinned() != null ? pinned() : Real.now(); } }
      window.Date = Fake;
    });
    await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
    const api = (method, url, body) => page.evaluate(async (m, u, b) => { const v = sessionStorage.getItem('fakeNow'); if (v && !/[?&]now=/.test(u)) u += (u.includes('?') ? '&' : '?') + 'now=' + new Date(Number(v)).toISOString(); const r = await fetch(u, { method: m, headers: b ? { 'Content-Type': 'application/json' } : undefined, body: b ? JSON.stringify(b) : undefined }); return { status: r.status, json: await r.json().catch(() => null) }; }, method, url, body);
    const wait = (sel) => page.waitForSelector(sel, { timeout: 8000 });
    const pin = (iso) => page.evaluate((v) => sessionStorage.setItem('fakeNow', String(Date.parse(v))), iso);
    const clickText = (text, sel) => page.evaluate((t, s) => { const el = [...document.querySelectorAll(s)].find((e) => e.textContent.trim() === t); if (!el) throw new Error('no ' + s + ' with text ' + t); el.click(); }, text, sel);
    const probe = () => {
      const vis = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== 'hidden' && !e.classList.contains('sr-only'); };
      const ctl = [...document.querySelectorAll('main button, main a.btn, main select, main textarea, main input:not([type=checkbox]), main summary, main label.check, .nav a, dialog[open] button, dialog[open] input, dialog[open] select')].filter(vis);
      const small = ctl.filter((e) => e.getBoundingClientRect().height < 43.5).map((e) => (e.getAttribute('aria-label') || e.textContent || e.tagName).trim().slice(0, 24) + ' ' + Math.round(e.getBoundingClientRect().width) + 'x' + Math.round(e.getBoundingClientRect().height));
      const smallInput = ctl.filter((e) => /^(INPUT|SELECT|TEXTAREA)$/.test(e.tagName) && parseFloat(getComputedStyle(e).fontSize) < 16).map((e) => e.id || e.tagName);
      return { small, smallInput, overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth };
    };
    /* one message at a time, like real use: a pile of old messages would sit on top of the buttons */
    const tap = async (sel) => { await page.evaluate(() => document.querySelector('#toasts').replaceChildren()); await page.click(sel); };
    const text = () => page.evaluate(() => document.querySelector('main').innerText);

    await page.goto(BASE + '/', { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#pw');
    await page.type('#pw', PW); await page.type('#setup-code', SETUP_TOKEN); await page.keyboard.press('Enter');
    await page.waitForSelector('#app');
    await pin(THU);

    /* ---------- navigation ---------- */
    check('the navigation has Content between Scripts and Clients', await page.evaluate(() => [...document.querySelectorAll('.nav a')].map((a) => a.textContent.trim()).join('|') === 'Today|Calls|Leads|Pipeline|Email|Scripts|Content|Clients'), 1);
    for (const w of [390, 360]) {
      await page.setViewport({ width: w, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
      await sleep(150);
      const nv = await page.evaluate(() => { const as = [...document.querySelectorAll('.nav a')]; const nav = document.querySelector('.nav').getBoundingClientRect(); return { cut: as.filter((a) => a.scrollWidth > a.clientWidth + 1).map((a) => a.textContent.trim()), off: as.filter((a) => a.getBoundingClientRect().right > innerWidth + 1 || a.getBoundingClientRect().left < -1).length, heights: [...new Set(as.map((a) => Math.round(a.getBoundingClientRect().height)))], lines: as.map((a) => Math.round(a.getBoundingClientRect().height)).length, nav: nav.width, over: document.documentElement.scrollWidth - document.documentElement.clientWidth }; });
      check('at ' + w + ' wide all 8 tabs fit in one row, nothing cut off, nothing wraps, no sideways scroll', nv.cut.length === 0 && nv.off === 0 && nv.heights.length === 1 && nv.heights[0] >= 44 && nv.over <= 1, nv);
    }
    await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });

    /* ---------- an empty plan, today asks for one line ---------- */
    await page.goto(BASE + '/#/content');
    await wait('#ct-card');
    await sleep(300);
    check('the page is called Content and the tab is marked as the current one', await page.evaluate(() => document.querySelector('h1').textContent === 'Content' && document.title.startsWith('Content') && document.querySelector('.nav a[aria-current="page"]').dataset.nav === 'content'), 1);
    check('the header says: Posted 0 of 29 days, a streak, and "Ready for next week: 0 of 7 edited"', await page.evaluate(() => { const t = document.querySelector('#ct-stats').textContent; return /Posted 0 of 29 days/.test(t) && /Streak: 0 days/.test(t) && /Ready for next week: 0 of 7 edited/.test(t); }), await page.evaluate(() => document.querySelector('#ct-stats').textContent));
    check('with no topic, the Today card asks for one line', await page.evaluate(() => !!document.querySelector('#ct-today-title') && /no topic yet/.test(document.querySelector('#ct-card').textContent)), 1);
    check('Thursday is a posting day only: no Content day box', await page.evaluate(() => !document.querySelector('#ct-contentday')), 1);
    check('no day has an invented topic, every row in the lists says "No topic yet"', await page.evaluate(() => { const rows = [...document.querySelectorAll('#ct-next .ct-row')]; return rows.length === 7 && rows.every((r) => /No topic yet/.test(r.textContent)); }), 1);
    check('Next 7 days starts tomorrow (Fri 4 Dec) and ends Thu 10 Dec', await page.evaluate(() => { const r = [...document.querySelectorAll('#ct-next .ct-row .ct-day')].map((x) => x.textContent); return /^Fri 4 Dec/.test(r[0]) && /^Thu 10 Dec/.test(r[6]); }), await page.evaluate(() => [...document.querySelectorAll('#ct-next .ct-row .ct-day')].map((x) => x.textContent)));
    check('All days and Posted are collapsed, Settings is open because the plan is empty', await page.evaluate(() => !document.querySelector('#ct-all').open && !document.querySelector('#ct-posted-fold').open && document.querySelector('#ct-settings').open), 1);
    let p = await page.evaluate(probe);
    check('empty page: every button, field and tab is at least 44 px tall, fields are 16 px, no sideways scroll', p.small.length === 0 && p.smallInput.length === 0 && p.overflow <= 1, p);
    const txt0 = await text();
    check('empty page: no em dash, no en dash and never the word cost', !/[\u2013\u2014]/.test(txt0) && !/\bcost/i.test(txt0), txt0.match(/.{20}[\u2013\u2014].{20}|.{20}\bcost.{20}/i));
    await page.screenshot({ path: path.join(SHOTS, 'c1-content-empty-phone.png'), fullPage: true });

    /* ---------- one line for today, then one tap at a time ---------- */
    await page.type('#ct-today-title', 'Why reviews win the map');
    await page.click('#ct-today-save');
    await page.waitForSelector('#ct-today-name');
    check('saving the line shows it big on the Today card, at Idea, with "Script it" as the next step', await page.evaluate(() => document.querySelector('#ct-today-name').textContent === 'Why reviews win the map' && document.querySelector('#ct-card [data-act="next"]').textContent === 'Script it' && document.querySelector('#ct-card .chip').textContent === 'Idea'), 1);
    const steps = [];
    for (let i = 0; i < 4; i++) {
      await tap('#ct-card [data-act="next"]');
      await sleep(350);
      steps.push(await page.evaluate(() => (document.querySelector('#ct-card .chip') || {}).textContent + '/' + ((document.querySelector('#ct-card [data-act="next"]') || {}).textContent || 'none')));
    }
    check('one tap moves it on: Script/Film it, Filmed/Edit it, Edited/Post it, then Posted', steps.join(',') === 'Script/Film it,Filmed/Edit it,Edited/Post it,Posted/none', steps);
    check('the server agrees it is Posted, and the header counts it: Posted 1 of 29 days, streak 1 day', (await api('GET', '/api/content')).json.days[0].posts[0].status === 'posted' && await page.evaluate(() => /Posted 1 of 29 days/.test(document.querySelector('#ct-stats').textContent) && /Streak: 1 day\b/.test(document.querySelector('#ct-stats').textContent)), await page.evaluate(() => document.querySelector('#ct-stats').textContent));
    check('there is an Undo on the message after a tap', await page.evaluate(() => /Undo/.test(document.querySelector('#toasts').textContent)), 1);
    await page.evaluate(() => [...document.querySelectorAll('#toasts button')].pop().click());
    await sleep(500);
    check('Undo puts it back to Edited', (await api('GET', '/api/content')).json.days[0].posts[0].status === 'edited', 1);
    /* a long press on the button goes one step back */
    await page.evaluate(() => { const b = document.querySelector('#ct-card [data-act="next"]'); window.__held = b; b.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })); });
    await sleep(900);
    await page.evaluate(() => { const b = window.__held; b.dispatchEvent(new PointerEvent('pointerup', { bubbles: true })); b.click(); });
    await sleep(500);
    check('a long press goes one step back (and the click that follows it does not move it on again)', (await api('GET', '/api/content')).json.days[0].posts[0].status === 'filmed', (await api('GET', '/api/content')).json.days[0].posts[0].status);

    /* ---------- platform ticks do not block ---------- */
    await tap('#ct-card [data-act="next"]'); await sleep(350); // Edited
    check('at Edited, the Today card shows one tick per platform (Instagram, YouTube Shorts, TikTok, Facebook)', await page.evaluate(() => [...document.querySelectorAll('#ct-card .ct-tick')].map((t) => t.textContent).join('|') === 'Instagram|YouTube Shorts|TikTok|Facebook'), await page.evaluate(() => [...document.querySelectorAll('#ct-card .ct-tick')].map((t) => t.textContent)));
    await page.evaluate(() => document.querySelector('#ct-card .ct-tick[data-platform="TikTok"]').click());
    await sleep(400);
    const afterTick = (await api('GET', '/api/content')).json.days[0].posts[0];
    check('ticking a platform saves it and leaves the status alone', afterTick.platforms.join() === 'TikTok' && afterTick.status === 'edited' && await page.evaluate(() => document.querySelector('#ct-card .ct-tick[data-platform="TikTok"]').getAttribute('aria-pressed') === 'true'), afterTick);
    await tap('#ct-card [data-act="next"]'); await sleep(350); // Posted with only one platform ticked
    check('a day counts as Posted with just the status, whatever is ticked', (await api('GET', '/api/content')).json.posted_days === 1, 1);

    /* ---------- weekend rows in the lists ---------- */
    const wk = await page.evaluate(() => { const row = (d) => document.querySelector('#ct-next .ct-row[data-day="' + d + '"]'); const sat = row('2026-12-05'), sun = row('2026-12-06'), fri = row('2026-12-04'); return {
      sat: /Content day/.test(sat.textContent) && [...sat.querySelectorAll('.ct-tick')].map((t) => t.textContent).join('|'),
      sun: /Content day/.test(sun.textContent) && [...sun.querySelectorAll('.ct-tick')].map((t) => t.textContent).join('|'),
      fri: /Content day/.test(fri.textContent) || fri.querySelectorAll('.ct-tick').length }; });
    check('Saturday shows "Content day" with Script and Film, Sunday with Script, Film and Edit, Friday has neither', wk.sat === 'Script|Film' && wk.sun === 'Script|Film|Edit' && wk.fri === 0 || wk.fri === false, wk);
    await page.evaluate(() => document.querySelector('#ct-next .ct-row[data-day="2026-12-05"] .ct-tick[data-step="script"]').click());
    await sleep(400);
    check('tapping a Saturday step ticks it and it is saved', await page.evaluate(() => document.querySelector('#ct-next .ct-row[data-day="2026-12-05"] .ct-tick[data-step="script"]').getAttribute('aria-pressed') === 'true') && (await api('GET', '/api/content')).json.days[2].steps[0].done === true, 1);

    /* ---------- the button that fills the plan ---------- */
    await page.evaluate(() => { document.querySelector('#ct-settings').open = true; });
    check('platforms are set in the Settings fold', await page.evaluate(() => document.querySelector('#ct-platforms').value === 'Instagram, YouTube Shorts, TikTok, Facebook'), 1);
    check('nothing was added to the plan by itself (only today has a post)', (await api('GET', '/api/content')).json.days.filter((d) => d.posts.length).length === 1, 1);
    await tap('#ct-seed');
    await page.waitForFunction(() => document.querySelectorAll('#ct-next .ct-row[data-day="2026-12-04"] .ct-name').length > 0 && /Multiple Google/.test(document.querySelector('#ct-next').textContent), { timeout: 8000 });
    await sleep(300);
    const sd = (await api('GET', '/api/content')).json;
    check('"Fill the plan with my finished videos" adds 12 Edited videos from tomorrow, and keeps today\'s own post', sd.days.filter((d) => d.posts.length).length === 13 && sd.days[1].posts[0].status === 'edited' && sd.days[0].posts[0].title === 'Why reviews win the map', sd.days.map((d) => d.posts.length));
    check('Ready for next week now says 7 of 7 edited (7 to 13 Dec are all seeded)', await page.evaluate(() => /Ready for next week: 7 of 7 edited/.test(document.querySelector('#ct-stats').textContent)), await page.evaluate(() => document.querySelector('#ct-stats').textContent));
    check('a message says how many videos were added', await page.evaluate(() => /Added 12 videos/.test(document.querySelector('#toasts').textContent)), 1);
    await tap('#ct-seed'); await sleep(700);
    check('pressing the button again changes nothing', (await api('GET', '/api/content')).json.days.filter((d) => d.posts.length).length === 13 && await page.evaluate(() => /Nothing to add/.test(document.querySelector('#toasts').textContent)), 1);

    /* ---------- the lists ---------- */
    check('the seeded rows show their status chip, the "Post it" step and the file name (Edited), with no platform ticks until posted', await page.evaluate(() => { const r = document.querySelector('#ct-next .ct-row[data-day="2026-12-04"]'); return /Edited/.test(r.textContent) && r.querySelector('[data-act="next"]').textContent === 'Post it' && /Video: Multiple Google Business Profiles/.test(r.textContent) && r.querySelectorAll('.ct-tick').length === 0 && !/null/.test(document.querySelector('#ct-card').textContent); }), 1);
    await page.evaluate(() => { document.querySelector('#ct-all').open = true; document.querySelector('#ct-posted-fold').open = true; });
    check('All days to 31 Dec lists 29 days, Posted lists the one posted day', await page.evaluate(() => document.querySelectorAll('#ct-all .ct-row').length === 29 && document.querySelectorAll('#ct-posted-fold .ct-row').length === 1 && document.querySelector('#ct-all > summary').textContent.includes('29') && /Why reviews win the map/.test(document.querySelector('#ct-posted-fold').textContent)), 1);
    check('a posted day shows the platform ticks, one per platform, and the one ticked is on', await page.evaluate(() => { const t = [...document.querySelectorAll('#ct-posted-fold .ct-tick')]; return t.length === 4 && t.filter((x) => x.getAttribute('aria-pressed') === 'true').map((x) => x.textContent).join() === 'TikTok'; }), 1);
    p = await page.evaluate(probe);
    check('busy page: every control is at least 44 px tall, fields are 16 px, no sideways scroll', p.small.length === 0 && p.smallInput.length === 0 && p.overflow <= 1, p);
    const txt1 = await text();
    check('busy page: no dashes, never the word cost, no stray null text', !/[\u2013\u2014]/.test(txt1) && !/\bcost/i.test(txt1) && !/\b(null|undefined)\b/.test(txt1),txt1.match(/.{20}[\u2013\u2014].{20}|.{20}\bcost.{20}/i));
    await page.screenshot({ path: path.join(SHOTS, 'c2-content-busy-phone.png'), fullPage: true });

    /* ---------- edit, back a step, add an extra, delete ---------- */
    await page.evaluate(() => { document.querySelector('#ct-all').open = false; document.querySelector('#ct-posted-fold').open = false; });
    await page.evaluate(() => document.querySelector('#ct-next .ct-row[data-day="2026-12-04"] .ct-name').click());
    await wait('dialog[open] #ct-d-title');
    p = await page.evaluate(probe);
    check('the edit pop-up: controls are 44 px tall and fields 16 px', p.small.length === 0 && p.smallInput.length === 0, p);
    await page.$eval('#ct-d-title', (e) => { e.value = 'Several profiles'; }); await page.$eval('#ct-d-hook', (e) => { e.value = 'One listing is enough.'; });
    await page.click('#ct-d-save');
    await page.waitForFunction(() => !document.querySelector('dialog[open]'), { timeout: 6000 });
    await sleep(300);
    check('editing the topic and the hook shows on the row', await page.evaluate(() => { const r = document.querySelector('#ct-next .ct-row[data-day="2026-12-04"]'); return /Several profiles/.test(r.textContent) && /One listing is enough/.test(r.textContent); }), 1);
    await page.evaluate(() => document.querySelector('#ct-next .ct-row[data-day="2026-12-04"] .ct-name').click());
    await wait('#ct-d-back');
    await page.click('#ct-d-back');
    await page.waitForFunction(() => !document.querySelector('dialog[open]'), { timeout: 6000 });
    await sleep(500);
    check('"Go back one step" in the pop-up moves Edited back to Filmed', (await api('GET', '/api/content')).json.days[1].posts[0].status === 'filmed', 1);
    await page.click('#ct-add');
    await wait('dialog[open] #ct-d-title');
    await page.type('#ct-d-title', 'A bonus clip');
    await page.click('#ct-d-save');
    await page.waitForFunction(() => !document.querySelector('dialog[open]'), { timeout: 6000 });
    await sleep(400);
    check('"Add a post" adds an extra row on the same day (today)', await page.evaluate(() => document.querySelectorAll('#ct-card .ct-post').length === 1 && /A bonus clip/.test(document.querySelector('#ct-card').textContent)) && (await api('GET', '/api/content')).json.days[0].posts.length === 2, 1);
    await page.evaluate(() => document.querySelector('#ct-card .ct-extra .ct-name').click());
    await wait('#ct-d-delete');
    await page.click('#ct-d-delete');
    await page.waitForSelector('dialog[open] .btn.danger');
    await page.evaluate(() => [...document.querySelectorAll('dialog[open] .btn.danger')].pop().click());
    await sleep(700);
    check('delete asks first, then the extra is gone', (await api('GET', '/api/content')).json.days[0].posts.length === 1, 1);

    /* ---------- Saturday and Sunday: the Content day box on Today ---------- */
    for (const [iso, label, want, tick] of [[SAT, 'Saturday', 'Script|Film', 'film'], [SUN, 'Sunday', 'Script|Film|Edit', 'edit']]) {
      await pin(iso);
      await page.reload({ waitUntil: 'domcontentloaded' });
      await wait('#ct-card');
      await sleep(400);
      const cd = await page.evaluate(() => { const b = document.querySelector('#ct-contentday'); return b && { head: b.querySelector('h3').textContent, steps: [...b.querySelectorAll('label')].map((l) => l.textContent.trim()).join('|'), first: (b.compareDocumentPosition(document.querySelector('#ct-card')) & 4) !== 0, hint: b.querySelector('.hint').textContent, h: [...b.querySelectorAll('label.check')].map((l) => Math.round(l.getBoundingClientRect().height)) }; });
      check(label + ': the Today card has a "Content day" box on top with ' + want.replace(/\|/g, ', '), cd && cd.head === 'Content day' && cd.steps === want && cd.first && cd.h.every((x) => x >= 44), cd);
      await page.evaluate((t) => document.querySelector('#ct-contentday input[data-step="' + t + '"]').click(), tick);
      await sleep(500);
      const day = (await api('GET', '/api/content')).json.days.find((d) => d.is_today);
      check(label + ': ticking ' + tick + ' is saved and stays after the page redraws', day.steps.find((s) => s.key === tick).done && await page.evaluate((t) => document.querySelector('#ct-contentday input[data-step="' + t + '"]').checked, tick), day.steps);
      check(label + ': the day\'s post is still on the card below the checklist', await page.evaluate(() => !!document.querySelector('#ct-card') && /Today's post/.test(document.querySelector('#ct-card').textContent)), 1);
      p = await page.evaluate(probe);
      const t2 = await text();
      check(label + ': tap targets, no sideways scroll, no dashes, no "cost", no stray null', p.small.length === 0 && p.overflow <= 1 && !/[\u2013\u2014]/.test(t2) && !/\bcost/i.test(t2) && !/\b(null|undefined)\b/.test(t2), p);
      await page.screenshot({ path: path.join(SHOTS, 'c3-content-' + label.toLowerCase() + '-phone.png'), fullPage: true });
    }
    /* the header line shows on every day: on a Sunday the coming Monday is tomorrow */
    check('the "Ready for next week" line is in the header on a Sunday too', await page.evaluate(() => /Ready for next week: \d of 7 edited/.test(document.querySelector('#ct-stats').textContent)), await page.evaluate(() => document.querySelector('#ct-stats').textContent));

    /* ---------- desktop ---------- */
    await pin(THU);
    await page.setViewport({ width: 1366, height: 900 });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await wait('#ct-card');
    await sleep(400);
    check('on a wide screen the page fits too', await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth <= 1), 1);
    await page.screenshot({ path: path.join(SHOTS, 'c4-content-desktop.png') });
    check('no script errors in the console during the whole run', errors.length === 0, errors);
  } catch (e) {
    check('UI run crashed', false, String(e && e.stack || e).slice(0, 700));
  } finally {
    await Promise.race([browser.close().catch(() => {}), sleep(4000)]);
    srv.close();
    try { await db.close(); } catch (e) { /* ignore */ }
    const bad = results.filter((x) => !x.ok);
    console.log(`\n${results.length - bad.length} passed, ${bad.length} failed.`);
    process.exit(bad.length ? 1 : 0);
  }
})();
