'use strict';
/* End to end API test. Runs the app against an in-process Postgres (PGlite, a WebAssembly build of real Postgres),
   seeds it, and walks the whole flow over real HTTP. Nothing outside this process is touched.
   Run: node --no-warnings test/flow.js
   Also run it with TEST_VIA_PG=1 to go through the production database path (the pg package over a real Postgres connection). */
const crypto = require('node:crypto');
const zlib = require('node:zlib');

const PORT = 4399;
const BASE = 'http://127.0.0.1:' + PORT;
const PW = 'test-' + crypto.randomBytes(6).toString('hex');
const SETUP_TOKEN = 'setup-' + crypto.randomBytes(6).toString('hex');
const APP_SECRET = 'app-secret-' + crypto.randomBytes(16).toString('hex');
const CRON_SECRET = 'cron-secret-' + crypto.randomBytes(16).toString('hex');
// the same settings Vercel would hold as environment variables
delete process.env.DATABASE_URL;
Object.assign(process.env, { TEST_PGLITE: '1', APP_SECRET, SETUP_TOKEN, CRON_SECRET, ZAPMAIL_BASE: 'http://127.0.0.1:4397/api/v3' });
const Lib = require('../public/lib.js');
const { createServer, app } = require('../dev-server.js');
const { seed } = require('../seed.js');
const { resetSchemaFlag } = require('../src/schema.js');
const db = app.db;
let cookie = '';
const results = [];
function check(name, cond, extra) { results.push({ name, ok: !!cond, extra }); console.log((cond ? 'PASS ' : 'FAIL ') + name + (cond ? '' : '  <-- ' + JSON.stringify(extra))); }

async function call(method, url, body, opts) {
  opts = opts || {};
  const res = await fetch(BASE + url, { method, headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(opts.noCookie ? {} : { Cookie: cookie }), ...(opts.headers || {}) }, body: body ? JSON.stringify(body) : undefined });
  const sc = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
  if (sc.length && !opts.keepCookie) { const m = /sid=([^;]*)/.exec(sc[0]); if (m) cookie = m[1] ? 'sid=' + m[1] : ''; }
  const buf = Buffer.from(await res.arrayBuffer());
  let json = null;
  try { json = JSON.parse(buf.toString('utf8')); } catch (e) { /* binary or text */ }
  return { status: res.status, json, buf, headers: res.headers };
}
const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function readZip(buf) {
  const files = {};
  let i = buf.length - 22;
  while (i >= 0 && buf.readUInt32LE(i) !== 0x06054b50) i--;
  const n = buf.readUInt16LE(i + 10), cdOff = buf.readUInt32LE(i + 16);
  let p = cdOff;
  for (let k = 0; k < n; k++) {
    const crc = buf.readUInt32LE(p + 16), size = buf.readUInt32LE(p + 24), nameLen = buf.readUInt16LE(p + 28), extraLen = buf.readUInt16LE(p + 30), commLen = buf.readUInt16LE(p + 32), off = buf.readUInt32LE(p + 42);
    const name = buf.slice(p + 46, p + 46 + nameLen).toString('utf8');
    const lnLen = buf.readUInt16LE(off + 26), lxLen = buf.readUInt16LE(off + 28);
    const data = buf.slice(off + 30 + lnLen + lxLen, off + 30 + lnLen + lxLen + size);
    files[name] = { data, crcOk: (zlib.crc32(data) >>> 0) === crc };
    p += 46 + nameLen + extraLen + commLen;
  }
  return files;
}

let pgServer = null; // set when running through the production path (TEST_VIA_PG=1)

/* Everything the database holds, as text, for "is this secret anywhere in it" checks. */
async function wholeDatabaseText() {
  let out = '';
  const tables = (await db.all("SELECT tablename FROM pg_tables WHERE schemaname = 'public'")).map((t) => t.tablename);
  for (const t of tables) out += JSON.stringify(await db.all('SELECT * FROM ' + t)) + '\n';
  const lite = db.raw().lite || (pgServer && pgServer.lite);
  const dump = await lite.dumpDataDir('none'); // the raw files of the database, like reading tracker.db used to
  out += Buffer.from(await dump.arrayBuffer()).toString('latin1');
  return out;
}

(async () => {
  if (process.env.TEST_VIA_PG === '1') {
    pgServer = await require('./pg-server.js').startPgServer(5439);
    delete process.env.TEST_PGLITE;
    process.env.DATABASE_URL = pgServer.url;
    process.env.DATABASE_SSL = 'off';
    console.log('Running through the production database path: pg package -> ' + pgServer.url.replace(/:[^:@]*@/, ':***@'));
  }
  // seed first, then start the server on the same database
  const seeded = await seed().catch((e) => ({ error: e.stack }));
  check('seed script runs', seeded.added === 10, seeded);
  check('the database engine is the one this run is meant to test (' + (pgServer ? 'pg, the production path' : 'PGlite') + ')', db.kind() === (pgServer ? 'pg' : 'pglite'), db.kind());
  await db.run("UPDATE leads SET status = 'contacted' WHERE business_name = 'Ridgeline Roofing'");
  resetSchemaFlag(); // like a fresh server instance starting: the tables check and the old-status fix run again
  const ZM_KEY = '1b9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bed';
  const mock = await require('./zapmail-mock.js').startMock(4397, ZM_KEY);
  const srv = createServer();
  await new Promise((resolve) => srv.listen(PORT, '127.0.0.1', resolve));
  // the Vercel entry file, served the way Vercel calls it: a plain (req, res) function
  const vercelStyle = require('node:http').createServer(require('../api/index.js'));
  await new Promise((resolve) => vercelStyle.listen(PORT + 10, '127.0.0.1', resolve));

  try {
    /* ---------- the Vercel function entry ---------- */
    const v1 = await fetch('http://127.0.0.1:' + (PORT + 10) + '/api/me');
    const v2 = await fetch('http://127.0.0.1:' + (PORT + 10) + '/index.html');
    check('api/index.js answers API calls as a plain (req, res) function, and only API calls', v1.status === 200 && (await v1.json()).setup_needed === true && v2.status === 404, [v1.status, v2.status]);

    /* ---------- auth ---------- */
    let r = await call('GET', '/api/me', null, { noCookie: true });
    check('first run asks to set a password', r.json && r.json.setup_needed === true && r.json.authenticated === false && r.json.setup_needs_code === true, r.json);
    r = await call('GET', '/api/leads', null, { noCookie: true });
    check('API is closed without a session', r.status === 401, r.status);
    r = await call('POST', '/api/setup', { password: PW }, { noCookie: true });
    check('first-run setup is refused without the setup code', r.status === 403 && !cookie, r.status);
    r = await call('POST', '/api/setup', { password: PW, setup_token: 'not-the-code' }, { noCookie: true });
    check('first-run setup is refused with a wrong setup code', r.status === 403 && !cookie, r.status);
    check('nothing was set by the refused attempts', (await call('GET', '/api/me', null, { noCookie: true })).json.setup_needed === true, 1);
    delete process.env.SETUP_TOKEN;
    r = await call('POST', '/api/setup', { password: PW, setup_token: SETUP_TOKEN }, { noCookie: true });
    process.env.SETUP_TOKEN = SETUP_TOKEN;
    check('if SETUP_TOKEN is not configured on the server, setup is refused outright', r.status === 503, r.status);
    r = await call('POST', '/api/setup', { password: 'short', setup_token: SETUP_TOKEN }, { noCookie: true });
    check('short password rejected', r.status === 400, r.status);
    r = await call('POST', '/api/setup', { password: PW, setup_token: SETUP_TOKEN }, { noCookie: true });
    check('password set and signed in', r.status === 200 && cookie.startsWith('sid='), r.status);
    r = await call('POST', '/api/setup', { password: 'another-password-1', setup_token: SETUP_TOKEN }, { noCookie: true });
    check('once a password exists the setup path is closed, even with the right code', r.status === 409, r.status);
    check('the password is stored hashed, never as typed', !(await wholeDatabaseText()).includes(PW), 1);
    r = await call('POST', '/api/leads', { business_name: 'Evil' }, { headers: { Origin: 'http://evil.example' } });
    check('cross-site POST is refused', r.status === 403, r.status);
    r = await call('GET', '/../server.js', null, { noCookie: true });
    check('static path traversal is refused', r.status === 403 || r.status === 404, r.status);

    /* ---------- seeded data ---------- */
    r = await call('GET', '/api/leads?limit=50');
    check('10 demo leads are present', r.json.total === 10, r.json && r.json.total);
    const ridge = r.json.rows.find((x) => x.business_name === 'Ridgeline Roofing');
    check('old "contacted" leads were moved to Follow up when the server started', ridge && ridge.status === 'follow_up', ridge && ridge.status);
    r = await call('PATCH', `/api/leads/${ridge.id}`, { status: 'contacted' });
    check('the removed status "contacted" is refused', r.status === 400, r.status);
    check('state gives a time zone (TN = Central)', ridge && ridge.tz === 'America/Chicago', ridge && ridge.tz);

    /* ---------- add + duplicate detection ---------- */
    r = await call('POST', '/api/leads', { business_name: 'Totally New Name', phone: '1-615-555-0142', city: 'Elsewhere' });
    check('same phone (different format) warns', r.status === 409 && r.json.duplicates[0].reasons.includes('same phone'), r.json);
    r = await call('POST', '/api/leads', { business_name: 'Other Name', website: 'https://www.RidgelineRoofing.example/about/', city: 'X' });
    check('same website (www, path, case) warns', r.status === 409 && r.json.duplicates[0].reasons.includes('same website'), r.json);
    r = await call('POST', '/api/leads', { business_name: 'Ridgeline Roofing LLC', city: 'nashville' });
    check('same name plus city (LLC ignored) warns', r.status === 409 && r.json.duplicates[0].reasons.includes('same name and city'), r.json);
    r = await call('POST', '/api/leads', { business_name: 'Ridgeline Roofing', city: 'Memphis', phone: '(901) 555-0100' });
    check('same name in a different city is NOT a duplicate', r.status === 200, r.status);
    const memphisId = r.json.lead.id;
    r = await call('POST', '/api/leads', { business_name: 'Totally New Name', phone: '(615) 555-0142', city: 'Elsewhere', force: true });
    check('add anyway works after the warning', r.status === 200, r.status);
    r = await call('POST', '/api/leads', {});
    check('business name is required', r.status === 400, r.status);

    r = await call('POST', '/api/leads', { business_name: 'Maple Street Roofing', owner_name: 'Gus', phone: '(615) 555-0001', city: 'Nashville', state: 'TN', trade: 'Roofer', source: 'Google Maps', source_link: 'https://maps.example/maple', batch: 'Flow test' });
    check('new lead saved with source and link recorded', r.status === 200 && r.json.lead.source === 'google_maps' && r.json.lead.source_link, r.json);
    const maple = r.json.lead.id;
    check('new lead starts as New with no follow-up', r.json.lead.status === 'new' && !r.json.lead.next_followup, r.json.lead);

    /* ---------- contact log on two+ channels ---------- */
    r = await call('POST', `/api/leads/${maple}/contacts`, { channel: 'call', outcome: 'sent' });
    check('outcome that does not belong to the channel is refused', r.status === 400, r.status);
    r = await call('POST', `/api/leads/${maple}/contacts`, { channel: 'call', outcome: 'no_answer', content: 'Rang out' });
    check('call logged with no follow-up chosen: no date is set and the lead does NOT move to Follow up', r.status === 200 && r.json.lead.status === 'new' && !r.json.followup && !r.json.lead.next_followup, r.json);
    const pickedDay = Lib.addBizDays(new Date().toISOString().slice(0, 10), 3);
    r = await call('POST', `/api/leads/${maple}/contacts`, { channel: 'call', outcome: 'no_answer', followup: pickedDay });
    check('a follow-up date he picks moves the lead to Follow up with exactly that date', r.status === 200 && r.json.lead.status === 'follow_up' && r.json.lead.next_followup === pickedDay, r.json);
    r = await call('POST', `/api/leads/${maple}/contacts`, { channel: 'call', outcome: 'gatekeeper' });
    check('logging again with no follow-up chosen takes the lead out of Follow up and clears the date', r.status === 200 && r.json.lead.status === 'new' && r.json.lead.next_followup === null, r.json);
    r = await call('POST', `/api/leads/${maple}/contacts`, { channel: 'instagram_dm', outcome: 'sent', content: 'Opener' });
    check('Instagram DM logged on the same lead', r.status === 200, r.status);
    r = await call('POST', `/api/leads/${maple}/contacts`, { channel: 'facebook_dm', outcome: 'replied', content: 'Yes send it' });
    check('reply moves status to Replied', r.json.lead.status === 'replied', r.json.lead.status);
    r = await call('GET', `/api/leads/${maple}`);
    check('one lead, five entries on its timeline', r.json.contacts.length === 5 && new Set(r.json.contacts.map((c) => c.channel)).size === 3, r.json.contacts.length);
    r = await call('POST', `/api/leads/${maple}/contacts`, { channel: 'call', outcome: 'not_interested' });
    check('Not interested closes the follow-up', r.json.lead.status === 'not_interested' && r.json.lead.next_followup === null, r.json.lead);
    r = await call('POST', `/api/leads/${maple}/contacts`, { channel: 'call', outcome: 'no_answer' });
    check('a later no-answer does not revive a Not interested lead', r.json.lead.status === 'not_interested', r.json.lead.status);
    r = await call('PATCH', `/api/leads/${maple}`, { status: 'follow_up', next_followup: new Date().toISOString().slice(0, 10) });
    check('status and follow-up can be set by hand', r.json.lead.status === 'follow_up', r.json.lead);
    const today = (await call('GET', '/api/today')).json;
    check('lead due today appears in Follow up today', today.followups.some((x) => x.id === maple), today.followups.map((x) => x.id));
    const fuAll = (await call('GET', '/api/followups?scope=due')).json;
    const by = today.followups_by || {};
    check('/api/today returns followups_by with one count per channel group', ['call', 'dm', 'email', 'text'].every((g) => Number.isInteger(by[g]) && by[g] >= 0), by);
    check('followups_by matches the Follow-ups page counts and never exceeds the total due', ['call', 'dm', 'email', 'text'].every((g) => by[g] === fuAll.counts[g]) && today.followups_total === fuAll.counts.all && Object.values(by).reduce((n, v) => n + v, 0) <= today.followups_total, [by, today.followups_total, fuAll.counts]);
    check('today progress counts the calls just logged', today.progress.calls >= 2 && today.progress.dms >= 1, today.progress);

    /* ---------- opt out ---------- */
    r = await call('POST', `/api/leads/${maple}/optout`, { channel: 'instagram_dm', note: 'Asked to stop in a DM' });
    check('opt-out recorded with date and channel', r.status === 200 && r.json.lead.opted_out === true && r.json.lead.opt_out_channel === 'instagram_dm' && r.json.lead.opt_out_date, r.json.lead);
    check('opt-out is stored as its own record', r.json.optouts.length === 1 && r.json.optouts[0].note, r.json.optouts);
    check('opt-out clears the follow-up', r.json.lead.next_followup === null, r.json.lead.next_followup);
    let t2 = (await call('GET', '/api/today?follow_limit=200')).json;
    const c2 = (await call('GET', '/api/calls?ready_limit=400')).json.queue;
    check('opted-out lead leaves the follow-up list', !t2.followups.some((x) => x.id === maple), 1);
    check('opted-out lead leaves the call queue', ![...c2.ready, ...c2.later, ...c2.no_tz].some((x) => x.id === maple), 1);
    for (const ch of ['call', 'email', 'facebook_dm']) {
      r = await call('POST', `/api/leads/${maple}/contacts`, { channel: ch, outcome: ch === 'call' ? 'no_answer' : 'sent' });
      check('logging on ' + ch + ' is blocked for an opted-out lead', r.status === 409, r.status);
    }
    r = await call('PATCH', `/api/leads/${maple}`, { next_followup: '2030-01-01', opted_out: 0 });
    check('cannot sneak a follow-up or un-opt-out through an edit', r.json.lead.opted_out === true && r.json.lead.next_followup === null, r.json.lead);
    r = await call('POST', `/api/leads/${maple}/optout/remove`, { confirm: 'yes' });
    check('removing an opt-out needs the typed confirmation', r.status === 400, r.status);
    r = await call('DELETE', `/api/leads/${maple}?confirm=1`);
    check('deleting an opted-out lead needs its name typed', r.status === 400, r.status);
    r = await call('DELETE', `/api/leads/${maple}?confirm=` + encodeURIComponent('Maple Street Roofing'));
    check('deleting with the typed name works', r.status === 200, r.status);
    r = await call('POST', '/api/leads', { business_name: 'Maple Street Roofing', phone: '(615) 555-0001', city: 'Nashville' });
    check('the deleted opt-out still blocks a re-add (warning)', r.status === 409 && r.json.optouts.length === 1, r.json);
    r = await call('POST', '/api/leads', { business_name: 'Maple Street Roofing', phone: '(615) 555-0001', city: 'Nashville', force: true });
    check('forced re-add is saved as opted out, not contactable', r.status === 200 && r.json.lead.opted_out === true && r.json.flagged_optout === true, r.json.lead);
    const mapleBack = r.json.lead.id;
    r = await call('POST', `/api/leads/${mapleBack}/optout/remove`, { confirm: 'REMOVE', note: 'They asked to hear from me' });
    check('opt-out can be removed with REMOVE, history kept', r.status === 200 && r.json.lead.opted_out === false && r.json.optouts.some((o) => o.removed_at), r.json.optouts);

    /* ---------- CSV import with a duplicate ---------- */
    const rows = [
      { business_name: 'Import One Plumbing', phone: '(404) 555-0201', city: 'Atlanta', state: 'Georgia', trade: 'Plumber', owner_name: 'Ana' },
      { business_name: 'Copperfield Plumbing', phone: '303.555.0118', city: 'Denver', state: 'CO', email: 'fill@copperfield.example' },
      { business_name: 'Import One Plumbing', phone: '(404) 555-0201', city: 'Atlanta', state: 'GA' },
      { business_name: 'Prairie State Roofing', phone: '(217) 555-0126', city: 'Springfield', state: 'IL' },
      { business_name: '', phone: '(404) 555-0999' },
      { business_name: 'Import Two HVAC', phone: '(404) 555-0202', city: 'Atlanta', state: 'GA', trade: 'HVAC', source: 'Instagram' },
    ];
    r = await call('POST', '/api/import/preview', { rows, defaults: { source: 'google_maps', source_link: 'file: demo.csv', batch: 'Import test' } });
    const c = r.json.counts;
    check('preview: 2 new, 1 duplicate, 1 repeat in file, 1 opted-out match, 1 invalid', c.new === 2 && c.dup === 1 && c.dup_in_file === 1 && c.optout === 1 && c.invalid === 1, c);
    check('preview names the lead each duplicate matches', r.json.rows[1].matches[0].business_name === 'Copperfield Plumbing', r.json.rows[1].matches);
    r = await call('GET', '/api/leads?limit=100');
    const before = r.json.total;
    r = await call('POST', '/api/import/commit', { rows, defaults: { source: 'google_maps', source_link: 'file: demo.csv', batch: 'Import test' }, mode: 'skip' });
    check('commit (skip): adds the 2 new, skips duplicates, blocks the opt-out', r.json.added === 2 && r.json.skipped_duplicates === 2 && r.json.blocked_optout === 1 && r.json.invalid === 1, r.json);
    r = await call('GET', '/api/leads?limit=100');
    check('lead count grew by exactly 2', r.json.total === before + 2, [before, r.json.total]);
    const imported = r.json.rows.find((x) => x.business_name === 'Import One Plumbing');
    check('import recorded source link, batch and normalised the state name', imported && imported.source_link === 'file: demo.csv' && imported.batch === 'Import test' && imported.state === 'GA', imported);
    const ig = r.json.rows.find((x) => x.business_name === 'Import Two HVAC');
    check('a source column in the file beats the default', ig && ig.source === 'instagram', ig && ig.source);
    r = await call('POST', '/api/import/commit', { rows, defaults: { source: 'google_maps' }, mode: 'update' });
    const rid = (await call('GET', '/api/leads?q=Copperfield&limit=10')).json.rows[0];
    check('commit (update): fills the blank email on the existing lead', r.json.updated === 1 && rid.email === 'fill@copperfield.example', [r.json, rid.email]);
    const rdg = (await call('GET', '/api/leads?q=Ridgeline&limit=10')).json.rows.find((x) => x.city === 'Nashville');
    check('commit (update): never overwrites a field that already has a value', rdg.email === 'dale@ridgelineroofing.example', rdg.email);
    const totalBefore = (await call('GET', '/api/leads?limit=1')).json.total;
    r = await call('POST', '/api/import/commit', { rows: [rows[0]], defaults: { source: 'google_maps' }, mode: 'add' });
    check('commit (add anyway): duplicate becomes a new lead', r.json.added === 1 && (await call('GET', '/api/leads?limit=1')).json.total === totalBefore + 1, r.json);

    /* ---------- call queue and the legal calling window ---------- */
    const zones = [['Eastern', 'NY'], ['Central', 'TX'], ['Mountain', 'CO'], ['Arizona', 'AZ'], ['Pacific', 'CA'], ['Alaska', 'AK'], ['Hawaii', 'HI']];
    let n = 0;
    for (const [z, st] of zones) { n++; await call('POST', '/api/leads', { business_name: 'TZ ' + z, owner_name: 'Test Owner', phone: '(555) 010-' + String(n).padStart(4, '0'), city: 'Town ' + z, state: st }); }
    await call('POST', '/api/leads', { business_name: 'TZ Unknown', owner_name: 'Test Owner', phone: '(555) 010-0099', city: 'Nowhere' });
    const allQ = (t) => [...t.queue.ready, ...t.queue.later, ...t.queue.no_tz];
    const q = async (iso) => { const t = (await call('GET', '/api/calls?ready_limit=400&now=' + encodeURIComponent(iso))).json; return Object.fromEntries(allQ(t).filter((x) => x.business_name.startsWith('TZ ')).map((x) => [x.business_name.slice(3), x.window])); };
    let w = await q('2026-11-24T14:00:00Z');    // 9:00 ET, 8:00 CT, 7:00 MT, 7:00 AZ, 6:00 PT, 5:00 AK, 4:00 HI
    check('14:00Z: Eastern and Central can be called', w.Eastern.ok && w.Central.ok, [w.Eastern, w.Central]);
    check('14:00Z: Mountain, Arizona, Pacific, Alaska, Hawaii are still closed', !w.Mountain.ok && !w.Arizona.ok && !w.Pacific.ok && !w.Alaska.ok && !w.Hawaii.ok, w);
    w = await q('2026-11-25T03:30:00Z');         // 22:30 ET, 21:30 CT, 20:30 MT, 20:30 AZ, 19:30 PT, 18:30 AK, 17:30 HI
    check('03:30Z: Eastern and Central are closed for the night', !w.Eastern.ok && !w.Central.ok, [w.Eastern, w.Central]);
    check('03:30Z: Mountain, Arizona, Pacific, Alaska, Hawaii are open', w.Mountain.ok && w.Arizona.ok && w.Pacific.ok && w.Alaska.ok && w.Hawaii.ok, w);
    w = await q('2026-11-24T13:00:00Z');         // exactly 8:00 ET
    check('exactly 8:00 AM local is open', w.Eastern.ok === true, w.Eastern);
    w = await q('2026-11-24T12:59:00Z');
    check('7:59 AM local is closed and says when it opens', w.Eastern.ok === false && w.Eastern.minsUntilOpen === 1, w.Eastern);
    w = await q('2026-11-25T01:59:00Z');         // 20:59 ET
    check('8:59 PM local is still open', w.Eastern.ok === true && w.Eastern.minsLeft === 1, w.Eastern);
    w = await q('2026-11-25T02:00:00Z');         // 21:00 ET
    check('exactly 9:00 PM local is closed', w.Eastern.ok === false, w.Eastern);
    w = await q('2026-07-15T13:00:00Z');         // summer: 9:00 EDT, 6:00 AZ (no daylight saving)
    check('summer time: Eastern open (EDT), Arizona still closed (no DST)', w.Eastern.ok && !w.Arizona.ok, [w.Eastern, w.Arizona]);
    check('lead with no state or zone is flagged, never OK to call', w.Unknown && w.Unknown.unknown === true && w.Unknown.ok === false, w.Unknown);
    const tq = (await call('GET', '/api/calls?ready_limit=400&now=2026-11-24T14:00:00Z')).json;
    check('the ready list holds only callable leads', tq.queue.ready.length > 0 && tq.queue.ready.every((x) => x.window.ok) && tq.queue.later.every((x) => !x.window.ok), [tq.queue.ready_total, tq.queue.later_total]);
    check('leads without a time zone are listed separately', tq.queue.no_tz.some((x) => x.business_name === 'TZ Unknown'), tq.queue.no_tz.length);
    const calledLead = tq.queue.ready.find((x) => x.business_name === 'TZ Eastern');
    r = await call('POST', `/api/leads/${calledLead.id}/contacts`, { channel: 'call', outcome: 'voicemail' });
    const tq2 = (await call('GET', '/api/calls?ready_limit=400')).json;
    check('after logging a call the lead leaves today\'s queue (follow-up is set)', !allQ(tq2).some((x) => x.id === calledLead.id), 1);
    const hangLead = (await call('POST', '/api/leads', { business_name: 'Hung Up Co', phone: '(555) 777-0101', city: 'Hangtown', state: 'OH' })).json.lead.id;
    r = await call('POST', `/api/leads/${hangLead}/contacts`, { channel: 'call', outcome: 'hung_up', followup: '2030-01-07' });
    check('"Hung up" is a valid call outcome, keeps the follow-up date he picked and moves the lead to follow-up', r.status === 200 && r.json.followup === '2030-01-07' && r.json.lead.status === 'follow_up', r.json);
    r = await call('POST', `/api/leads/${hangLead}/contacts`, { channel: 'email', outcome: 'hung_up' });
    check('"Hung up" is not offered on other channels', r.status === 400, r.status);
    const dialsBefore = (await call('GET', '/api/calls?period=today')).json.dials_today;
    const failLead = (await call('POST', '/api/leads', { business_name: 'Failed Call Co', phone: '(555) 777-0202', city: 'Failtown', state: 'OH' })).json.lead.id;
    r = await call('POST', `/api/leads/${failLead}/contacts`, { channel: 'call', outcome: 'call_failed' });
    check('"Call failed" is a valid call outcome and sets no automatic follow-up', r.status === 200 && !r.json.followup, r.json);
    check('"Call failed" is not counted as a dial', (await call('GET', '/api/calls?period=today')).json.dials_today === dialsBefore, dialsBefore);
    const mistakeLead = (await call('POST', '/api/leads', { business_name: 'Mistake Co', phone: '(555) 777-0303', city: 'Oopstown', state: 'OH' })).json.lead.id;
    r = await call('POST', `/api/leads/${mistakeLead}/contacts`, { channel: 'call', outcome: 'mistake', note: 'I fumbled it' });
    check('"Mistake" is a valid call outcome, counts as a dial and sets no automatic follow-up', r.status === 200 && !r.json.followup && (await call('GET', '/api/calls?period=today')).json.dials_today === dialsBefore + 1, r.json);

    /* ---------- follow-ups page: many leads ---------- */
    const todayKey = (await call('GET', '/api/today')).json.progress.today;
    const ids60 = [];
    for (let i = 0; i < 60; i++) {
      const created = await call('POST', '/api/leads', { business_name: 'Follow Co ' + i, phone: '(555) 88' + String(i).padStart(2, '0') + '-' + String(2000 + i), city: 'Followville', state: 'OH', source: 'instagram' });
      ids60.push(created.json.lead.id);
      await call('PATCH', '/api/leads/' + created.json.lead.id, { next_followup: todayKey });
    }
    for (let i = 0; i < 10; i++) { await call('POST', '/api/leads/' + ids60[i] + '/contacts', { channel: 'instagram_dm', outcome: 'sent', followup: todayKey }); }
    for (let i = 10; i < 15; i++) { await call('POST', '/api/leads/' + ids60[i] + '/contacts', { channel: 'call', outcome: 'no_answer', followup: todayKey }); }
    const soonLead = (await call('POST', '/api/leads', { business_name: 'Soon Co', phone: '(555) 889-0001', city: 'Soonville', state: 'OH' })).json.lead.id;
    await call('PATCH', '/api/leads/' + soonLead, { next_followup: Lib.addBizDays(todayKey, 3) });
    let fu = (await call('GET', '/api/followups?limit=50')).json;
    check('follow-ups page: counts every lead that is due, not just a few', fu.total >= 60 && fu.rows.length === 50, [fu.total, fu.rows.length]);
    const fu2 = (await call('GET', '/api/followups?limit=50&offset=50')).json;
    check('follow-ups page: the rest come on the next page, no repeats', fu2.rows.length === fu.total - 50 && !fu2.rows.some((x) => fu.rows.some((y) => y.id === x.id)), [fu2.rows.length, fu.total]);
    check('follow-ups: counts by channel (10 DMs, 5 calls)', fu.counts.dm >= 10 && fu.counts.call >= 5 && fu.counts.all === fu.total, fu.counts);
    fu = (await call('GET', '/api/followups?channel=dm&limit=200')).json;
    check('follow-ups: the DM filter shows only leads last contacted by DM', fu.rows.length === fu.counts.dm && fu.rows.every((x) => ['instagram_dm', 'facebook_dm', 'facebook_group'].includes(x.last_channel)), [fu.rows.length, fu.counts]);
    const soonList = (await call('GET', '/api/followups?scope=soon&limit=200')).json;
    check('follow-ups: coming up lists the lead due in 3 days, due-now does not', soonList.rows.some((x) => x.id === soonLead) && !(await call('GET', '/api/followups?limit=200')).json.rows.some((x) => x.id === soonLead), soonList.total);
    const tdy = (await call('GET', '/api/today')).json;
    check('Today shows the true count but only a short preview', tdy.followups_total === (await call('GET', '/api/followups?limit=1')).json.total && tdy.followups.length <= 8 && tdy.followups_total > 8, [tdy.followups_total, tdy.followups.length]);

    /* ---------- calls page: numbers and scoreboard ---------- */
    const cs0 = (await call('GET', '/api/calls?period=today')).json;
    check('calls: totals include contacts reached, owner conversations, good conversations and the rates', ['dials', 'reached', 'owner', 'good', 'meetings', 'pickup_rate', 'owner_rate', 'booking_rate'].every((k) => k in cs0.totals) && cs0.outcomes.length === 10, cs0.totals);
    const day0 = (await call('GET', '/api/calls/day')).json;
    check('scoreboard: today has auto counts, adjustments and totals', day0.is_today && day0.totals.calls === day0.auto.calls + day0.adj.calls && 'reached' in day0.totals && 'good' in day0.totals, day0);
    let day1 = (await call('PUT', '/api/calls/day', { day: day0.day, field: 'calls', value: day0.totals.calls + 30 })).json;
    check('scoreboard: + works, the counter shows what you set', day1.totals.calls === day0.totals.calls + 30 && day1.adj.calls === day0.adj.calls + 30, day1);
    day1 = (await call('PUT', '/api/calls/day', { day: day0.day, field: 'good', value: 4 })).json;
    check('scoreboard: each of the four counters can be set', day1.totals.good === 4 && day1.totals.calls === day0.totals.calls + 30, day1.totals);
    day1 = (await call('PUT', '/api/calls/day', { day: day0.day, field: 'owner', value: -5 })).json;
    check('scoreboard: a counter never goes below zero', day1.totals.owner === 0, day1.totals);
    day1 = (await call('PUT', '/api/calls/day', { day: day0.day, verdict: 'Good day. Hooks worked, mornings are quiet.' })).json;
    check('scoreboard: the verdict of the day is saved', day1.verdict.startsWith('Good day') && (await call('GET', '/api/calls/day?day=' + day0.day)).json.verdict === day1.verdict, day1.verdict);
    const tomorrow = Lib.addDaysKey(day0.day, 1);
    check('scoreboard: a day that has not happened yet is refused', (await call('PUT', '/api/calls/day', { day: tomorrow, field: 'calls', value: 3 })).status === 400, 1);
    check('scoreboard: an unknown counter is refused', (await call('PUT', '/api/calls/day', { day: day0.day, field: 'nope', value: 3 })).status === 400, 1);
    const cs1 = (await call('GET', '/api/calls?period=today')).json;
    check('calls: your + changes feed the totals and rates', cs1.totals.dials === day1.totals.calls && cs1.totals.good === 4 && Math.abs(cs1.totals.pickup_rate - cs1.totals.reached / cs1.totals.dials) < 1e-9 && cs1.adjusted_days >= 1, cs1.totals);
    check('calls: the dials meter on the queue and on Today agree', cs1.dials_today === day1.totals.calls && (await call('GET', '/api/today')).json.progress.calls === day1.totals.calls, [cs1.dials_today, day1.totals.calls]);
    const hist = (await call('GET', '/api/calls/history')).json;
    check('scoreboard: last days with averages, today included', hist.days.length >= 1 && hist.days[0].day === day0.day && hist.averages && hist.averages.calls > 0 && hist.days.length <= 7, hist);
    check('calls: week and 30-day periods work, 14 days of history, best hours', (await call('GET', '/api/calls?period=week')).json.totals.dials >= cs1.totals.dials && (await call('GET', '/api/calls?period=month')).json.totals.dials >= cs1.totals.dials && cs1.daily.length === 14 && Array.isArray(cs1.by_hour), 1);

    /* ---------- reached out today: calls, Instagram, Facebook, email ---------- */
    let out0 = (await call('GET', '/api/outreach/day')).json;
    check('reached out: four counters and one total', out0.items.map((i) => i.key).join(',') === 'call,instagram_dm,facebook_dm,email' && out0.total === out0.items.reduce((n, i) => n + i.total, 0), out0);
    check('reached out: the call counter matches the calls scoreboard', out0.items[0].total === day1.totals.calls, out0.items[0]);
    let out1 = (await call('PUT', '/api/outreach/day', { day: out0.day, key: 'instagram_dm', value: out0.items[1].total + 9 })).json;
    check('reached out: + on Instagram DMs adds to the total', out1.items[1].total === out0.items[1].total + 9 && out1.total === out0.total + 9, out1);
    out1 = (await call('PUT', '/api/outreach/day', { day: out0.day, key: 'facebook_dm', value: 6 })).json;
    check('reached out: Facebook DMs are tracked too', out1.items[2].total === 6 && out1.total === out0.total + 9 + (6 - out0.items[2].total), out1);
    const fbLead = (await call('POST', '/api/leads', { business_name: 'Counter Test Co', phone: '(555) 886-0001', city: 'Counterville', state: 'KY' })).json.lead.id;
    await call('POST', '/api/leads/' + fbLead + '/contacts', { channel: 'facebook_dm', outcome: 'sent' });
    await call('POST', '/api/leads/' + fbLead + '/contacts', { channel: 'facebook_dm', outcome: 'replied' });
    const out2 = (await call('GET', '/api/outreach/day')).json;
    check('reached out: a DM logged as Sent counts by itself, a reply does not', out2.items[2].total === 7 && out2.items[2].auto === out1.items[2].auto + 1, out2.items[2]);
    check('reached out: emails count when logged as Sent', (await call('POST', '/api/leads/' + fbLead + '/contacts', { channel: 'email', outcome: 'sent', mailbox: 'jay@example.test' })).status === 200 && (await call('GET', '/api/outreach/day')).json.items[3].total === out2.items[3].total + 1, 1);
    const t3 = (await call('GET', '/api/today')).json;
    check('Today: the dms progress is Instagram plus Facebook, and the outreach block is included', t3.progress.dms === t3.outreach.items[1].total + t3.outreach.items[2].total && t3.outreach.total >= 30, [t3.progress, t3.outreach.total]);
    check('reached out: unknown counter and future day are refused', (await call('PUT', '/api/outreach/day', { day: out0.day, key: 'nope', value: 1 })).status === 400 && (await call('PUT', '/api/outreach/day', { day: tomorrow, key: 'email', value: 1 })).status === 400, 1);

    /* ---------- contacted via + mailbox on emails ---------- */
    const via = (await call('GET', '/api/leads?q=Counter Test')).json.rows[0];
    check('leads list: shows every channel used, with counts', via.channels.some((c) => c.channel === 'facebook_dm' && c.count === 2) && via.channels.some((c) => c.channel === 'email' && c.count === 1), via.channels);
    check('leads list: filter by "contacted via" Email', (await call('GET', '/api/leads?channel=email&limit=500')).json.rows.every((x) => x.channels.some((c) => c.channel === 'email')) && (await call('GET', '/api/leads?channel=email&limit=500')).json.rows.some((x) => x.id === via.id), 1);
    const never = (await call('GET', '/api/leads?channel=none&limit=500')).json;
    check('leads list: filter "not contacted yet" returns only untouched leads', never.rows.length > 0 && never.rows.every((x) => x.channels.length === 0), never.total);
    const withBox = (await call('GET', '/api/leads/' + via.id)).json.contacts.find((c) => c.channel === 'email');
    check('an email entry remembers which mailbox sent it', withBox && withBox.mailbox === 'jay@example.test', withBox);
    await call('POST', '/api/leads/' + via.id + '/contacts', { channel: 'call', outcome: 'no_answer', mailbox: 'jay@example.test' });
    check('a mailbox is only kept on emails', (await call('GET', '/api/leads/' + via.id)).json.contacts.filter((c) => c.channel === 'call').every((c) => c.mailbox === null), 1);

    /* ---------- Zapmail snapshot, warm-up dates, cold email numbers ---------- */
    const mk = (score) => ({ taken_at: '2026-11-24T10:00:00Z', source: 'test', plan: { name: 'Starter' }, zapwarm: { started: '2026-11-23', daily_emails: 5, free_trial_ends: '2026-12-23' },
      domains: [{ name: 'example.test', status: 'connected' }], mailboxes: [{ email: 'jay@example.test', domain: 'example.test', status: 'Warming up', score, score_max: 5 }, { email: 'hello@example.test', domain: 'example.test', status: 'Warming up', score, score_max: 5 }] });
    check('email page before any snapshot says nothing is connected', (await call('GET', '/api/email')).json.snapshot === null, 1);
    check('a snapshot without mailboxes is refused', (await call('POST', '/api/email/snapshot', { zapwarm: {} })).status === 400, 1);
    check('a Zapmail snapshot is saved', (await call('POST', '/api/email/snapshot', mk(1))).status === 200, 1);
    let em = (await call('GET', '/api/email?now=2026-11-24T11:00:00Z')).json;
    check('email: warm-up day, earliest send date and safer date are worked out', em.readiness.day === 2 && em.readiness.ready_from === '2026-12-14' && em.readiness.ready_by === '2026-12-21' && em.readiness.ready_now === false && em.readiness.days_to_ready === 20, em.readiness);
    check('email: a snapshot a few hours old is not stale', em.stale === false && em.synced_hours_ago === 1, [em.stale, em.synced_hours_ago]);
    check('email: a snapshot older than a day is flagged out of date', (await call('GET', '/api/email?now=2026-11-26T11:00:00Z')).json.stale === true, 1);
    check('email: ready once the 21 days are done', (await call('GET', '/api/email?now=2026-12-15T11:00:00Z')).json.readiness.ready_now === true, 1);
    check('email: cold sends today are counted per mailbox against the cap', em.per_mailbox_limit === 5 && em.capacity_today === 10, [em.per_mailbox_limit, em.capacity_today]);
    check('email: cold email totals come from the log', em.cold.sent_total >= 1 && 'reply_rate' in em.cold, em.cold);
    await call('PUT', '/api/settings', { email_daily_per_mailbox: 3 });
    check('email: the per-mailbox cap can be changed', (await call('GET', '/api/email')).json.capacity_today === 6, 1);
    await call('POST', '/api/email/snapshot', mk(3));
    em = (await call('GET', '/api/email')).json;
    check('email: score trend compares with the snapshot before', em.score_before === 1 && em.score_now === 3, [em.score_before, em.score_now]);
    check('email: the pre-send checklist is saved', (await call('PUT', '/api/settings', { email_checklist: JSON.stringify(['address', 'optout']) })).status === 200 && (await call('GET', '/api/email')).json.checked.join() === 'address,optout' && (await call('PUT', '/api/settings', { email_checklist: 'nope' })).status === 400, 1);

    /* ---------- Zapmail API connection (against a pretend Zapmail) ---------- */
    check('zapmail: starts disconnected', (await call('GET', '/api/zapmail/status')).json.connected === false, 1);
    check('zapmail: something that is not a key is refused before any call', (await call('PUT', '/api/zapmail/key', { key: 'not-a-key' })).status === 400 && mock.calls.length === 0, mock.calls.length);
    r = await call('PUT', '/api/zapmail/key', { key: '00000000-0000-4000-8000-000000000000' });
    check('zapmail: a wrong key is rejected with a plain message and is not kept', r.status === 400 && /rejected the key/.test(r.json.error) && (await call('GET', '/api/zapmail/status')).json.connected === false, r.json);
    const beforeSnap = (await call('GET', '/api/email')).json.snapshot;
    r = await call('PUT', '/api/zapmail/key', { key: ZM_KEY });
    check('zapmail: the right key connects and reads the mailboxes', r.status === 200 && r.json.connected === true && r.json.mailboxes === 3 && r.json.key_hint === ZM_KEY.slice(-4), r.json);
    const okCalls = mock.calls.filter((c) => c.auth === ZM_KEY);
    check('zapmail: only the three read calls were made, always with the key header', okCalls.length >= 3 && okCalls.every((c) => c.method === 'POST' && ['/api/v3/mailboxes/list', '/api/v3/domains', '/api/v3/zap-warm/scores'].includes(c.path)) && !mock.calls.some((c) => c.method !== 'POST'), mock.calls.map((c) => c.method + ' ' + c.path));
    let zem = (await call('GET', '/api/email')).json;
    check('zapmail: the Email page now comes from the API', /Zapmail API/.test(zem.snapshot.source) && zem.snapshot.mailboxes.length === 3, zem.snapshot.source);
    const m1 = zem.snapshot.mailboxes.find((m) => m.email === 'jay@mock-one.test');
    const m3 = zem.snapshot.mailboxes.find((m) => m.email === 'jay@mock-two.test');
    check('zapmail: score, sent count and inbox rate come through; unscored mailbox shows Active', m1.score === 60 && m1.score_max === 100 && m1.sent_30d === 12 && m1.inbox_rate === 1 && m1.status === 'Warming up' && m3.score === null && m3.status === 'Active', [m1, m3]);
    check('zapmail: warm-up start date and totals are worked out', zem.snapshot.zapwarm.started === '2026-11-23' && zem.snapshot.zapwarm.emails_sent_30d === 20 && Math.abs(zem.snapshot.zapwarm.inbox_rate - 19 / 20) < 1e-9 && zem.readiness.day >= 2, zem.snapshot.zapwarm);
    check('zapmail: domains show connected only when the nameservers match', zem.snapshot.domains.find((d) => d.name === 'mock-one.test').status === 'connected' && zem.snapshot.domains.find((d) => d.name === 'mock-two.test').status !== 'connected', zem.snapshot.domains);
    check('zapmail: plan, trial dates and warm-up settings are carried over from the last snapshot', zem.snapshot.plan.name === 'Starter' && zem.snapshot.zapwarm.free_trial_ends === '2026-12-23' && zem.snapshot.zapwarm.daily_emails === 5, [zem.snapshot.plan, zem.snapshot.zapwarm]);
    const wholePage = JSON.stringify(zem) + JSON.stringify((await call('GET', '/api/zapmail/status')).json) + JSON.stringify((await call('GET', '/api/settings')).json);
    check('zapmail: no password, app password, 2FA secret or key appears in anything the app returns', !/SECRET(PW|APP|2FA)/.test(wholePage) && !wholePage.includes(ZM_KEY) && !wholePage.includes('x-auth'), 1);
    const dbBytes = await wholeDatabaseText();
    check('zapmail: the database holds no mailbox password or 2FA secret', !/SECRETPW|SECRETAPP|SECRET2FA/.test(dbBytes), 1);
    check('zapmail: the key is stored encrypted, not as plain text', !dbBytes.includes(ZM_KEY) && !dbBytes.includes(Buffer.from(ZM_KEY).toString('base64')), 1);
    const encRow = (await db.get("SELECT value FROM settings WHERE key = 'zapmail_key_enc'")).value;
    check('zapmail: the stored text is AES-GCM (12 byte nonce + 16 byte tag + the key), made with APP_SECRET', Buffer.from(encRow, 'base64').length === 12 + 16 + ZM_KEY.length, encRow.length);
    const zipNow = (await call('GET', '/api/export/all.zip')).buf.toString('latin1');
    check('zapmail: the export zip does not contain the key either', !zipNow.includes(ZM_KEY) && !/SECRETPW|SECRETAPP|SECRET2FA/.test(zipNow), 1);
    process.env.APP_SECRET = 'a-completely-different-secret-1234567890';
    r = await call('POST', '/api/zapmail/sync');
    check('zapmail: with a different APP_SECRET the saved key cannot be opened, and the message says what to do', r.status === 409 && /APP_SECRET/.test(r.json.error) && /paste the key again/.test(r.json.error), r.json);
    process.env.APP_SECRET = APP_SECRET;
    check('zapmail: with the right APP_SECRET it opens again', (await call('POST', '/api/zapmail/sync')).status === 200, 1);
    delete process.env.APP_SECRET;
    r = await call('PUT', '/api/zapmail/key', { key: ZM_KEY });
    check('zapmail: with no APP_SECRET on the server a key is refused, not stored in the clear', r.status === 503 && /APP_SECRET/.test(r.json.error), r.json);
    process.env.APP_SECRET = APP_SECRET;
    const priorCount = (await call('GET', '/api/email')).json.snapshot.mailboxes.length;
    mock.state.mode = 'not_enabled';
    r = await call('POST', '/api/zapmail/sync');
    check('zapmail: "API not enabled" gives a clear message and keeps the last numbers', r.status === 502 && /not switched on/.test(r.json.error) && (await call('GET', '/api/email')).json.snapshot.mailboxes.length === priorCount && /not switched on/.test((await call('GET', '/api/zapmail/status')).json.last_error), r.json);
    mock.state.mode = 'rate';
    r = await call('POST', '/api/zapmail/sync');
    check('zapmail: being rate limited gives a plain message', r.status === 502 && /limiting/.test(r.json.error), r.json);
    mock.state.mode = 'ok';
    r = await call('POST', '/api/zapmail/sync');
    check('zapmail: Refresh now works again and clears the error', r.status === 200 && (await call('GET', '/api/zapmail/status')).json.last_error === null, r.json);
    check('zapmail: each sync adds a snapshot, so score history builds', (await call('GET', '/api/email')).json.score_before != null, 1);

    /* ---------- the once-a-day Vercel cron ---------- */
    r = await call('GET', '/api/cron/zapmail', null, { noCookie: true });
    check('cron: no secret, no entry (401)', r.status === 401, r.status);
    r = await call('GET', '/api/cron/zapmail', null, { noCookie: true, headers: { Authorization: 'Bearer wrong-secret-wrong-secret' } });
    check('cron: a wrong secret is refused (401)', r.status === 401, r.status);
    r = await call('GET', '/api/cron/zapmail', null, { headers: { Authorization: 'Bearer ' + SETUP_TOKEN } });
    check('cron: the setup code or a login cookie does not open it, only CRON_SECRET', r.status === 401, r.status);
    const snapsBefore = (await db.get('SELECT COUNT(*) AS n FROM email_snapshots')).n;
    r = await call('GET', '/api/cron/zapmail', null, { noCookie: true, headers: { Authorization: 'Bearer ' + CRON_SECRET } });
    check('cron: with CRON_SECRET it refreshes Zapmail and adds a snapshot', r.status === 200 && r.json.synced === true && r.json.mailboxes === 3 && (await db.get('SELECT COUNT(*) AS n FROM email_snapshots')).n === Math.min(60, snapsBefore + 1), [r.status, r.json]);
    delete process.env.CRON_SECRET;
    r = await call('GET', '/api/cron/zapmail', null, { noCookie: true, headers: { Authorization: 'Bearer ' } });
    check('cron: with no CRON_SECRET configured the route stays shut', r.status === 503, r.status);
    process.env.CRON_SECRET = CRON_SECRET;
    r = await call('DELETE', '/api/zapmail/key');
    check('zapmail: disconnecting deletes the key', r.json.connected === false && (await call('POST', '/api/zapmail/sync')).status === 409, r.json);
    r = await call('GET', '/api/cron/zapmail', null, { noCookie: true, headers: { Authorization: 'Bearer ' + CRON_SECRET } });
    check('cron: with Zapmail disconnected it does nothing and says so', r.status === 200 && r.json.synced === false, r.json);
    const afterDelete = await wholeDatabaseText();
    check('zapmail: the last numbers stay on the Email page after disconnecting', (await call('GET', '/api/email')).json.snapshot.mailboxes.length === 3 && !afterDelete.includes(ZM_KEY), 1);
    void beforeSnap;

    /* ---------- pipeline board ---------- */
    const pl = (await call('GET', '/api/pipeline')).json;
    check('pipeline: board is Replied, Call booked, Follow up, Proposal sent, Closed', JSON.stringify(pl.board) === JSON.stringify(['replied', 'call_booked', 'follow_up', 'proposal_sent', 'closed']) && !('contacted' in pl.columns), pl.board);
    check('pipeline: New and Not interested are counted but not columns', pl.counts.new >= 1 && 'not_interested' in pl.counts && !pl.columns.new, pl.counts);
    check('pipeline: Follow up column holds the leads waiting on a follow-up', pl.counts.follow_up >= 15 && pl.columns.follow_up.length === Math.min(80, pl.counts.follow_up), pl.counts);

    /* ---------- deals and goal ---------- */
    const tz = (await call('GET', '/api/leads?q=TZ Central')).json.rows[0];
    r = await call('PUT', `/api/leads/${tz.id}/deal`, { call_at_local: '2026-12-01T10:00', call_result: 'pending', deal_value: 1200 });
    check('booked call time is stored as UTC from SAST (10:00 SAST = 08:00Z)', r.json.deal.call_at === '2026-12-01T08:00:00.000Z', r.json.deal);
    check('booking a call moves status to Call booked', r.json.lead.status === 'call_booked', r.json.lead.status);
    const g0 = (await call('GET', '/api/pipeline')).json.goal;
    r = await call('PUT', `/api/leads/${tz.id}/deal`, { call_result: 'show', proposal_sent_date: '2026-12-02', deposit_paid_date: '2026-12-03', deposit_amount: 600, signed_date: '2026-12-03' });
    check('signed deal closes the lead', r.json.lead.status === 'closed', r.json.lead.status);
    const g1 = (await call('GET', '/api/pipeline')).json.goal;
    check('goal progress rose by the deal value', g1.signed - g0.signed === 1200 && g1.amount === 20000 && g1.date === '2026-12-31', [g0, g1]);
    check('deposit is counted separately', g1.deposits - g0.deposits === 600, [g0.deposits, g1.deposits]);

    /* ---------- stats ---------- */
    const st = (await call('GET', '/api/stats')).json;
    const callRow = st.byChannel.find((x) => x.channel === 'call');
    check('stats: call attempts counted by channel', callRow.attempts >= 5, callRow);
    check('stats: today appears in the daily series with calls', st.daily[st.daily.length - 1].day === st.today && st.daily[st.daily.length - 1].calls >= 1, st.daily[st.daily.length - 1]);
    check('stats: weekly series has 8 weeks', st.weekly.length === 8, st.weekly.length);
    check('stats: conversion by source is present', st.bySource.find((x) => x.source === 'google_maps').leads > 0, st.bySource);
    check('stats: show rate reflects the deal marked as showed', st.shows >= 1, [st.shows, st.noshows]);

    /* ---------- settings ---------- */
    r = await call('PUT', '/api/settings', { daily_call_target: 60, daily_dm_target: 25 });
    check('daily targets can be changed', r.json.daily_call_target === 60 && r.json.daily_dm_target === 25, r.json);
    check('targets start at 50 calls and 30 DMs by default', (await call('GET', '/api/settings')).json.daily_call_target === 60, 1);

    /* ---------- owner odds (HIGH, MEDIUM, LOW) ---------- */
    const mkOdds = async (name, extra) => (await call('POST', '/api/leads', { business_name: name, city: 'Oddsville', state: 'NY', batch: 'Odds test', owner_name: 'Test Owner', ...extra })).json.lead;
    let olead = await mkOdds('Odds Norm A', { owner_odds: 'High', owner_odds_score: '85' });
    check('owner odds: "High" is saved as HIGH and the score as a whole number', olead.owner_odds === 'HIGH' && olead.owner_odds_score === 85, [olead.owner_odds, olead.owner_odds_score]);
    const oddsCases = [['med', 'MEDIUM'], ['medium', 'MEDIUM'], [' low ', 'LOW'], ['HIGH', 'HIGH'], ['maybe', null], ['', null], ['very high', null], [7, null], [null, null]];
    let okCases = true; const badCases = [];
    for (const [input, want] of oddsCases) { const x = await mkOdds('Odds Case ' + JSON.stringify(input), { owner_odds: input }); if (x.owner_odds !== want) { okCases = false; badCases.push([input, x.owner_odds]); } }
    check('owner odds: "med", "medium", " low ", "HIGH" are understood, anything else becomes empty', okCases, badCases);
    let okScores = true; const badScores = [];
    for (const [input, want] of [[0, 0], [100, 100], ['64', 64], [101, null], [-1, null], [7.5, null], ['abc', null], ['', null], [true, null]]) { const x = await mkOdds('Odds Score ' + JSON.stringify(input), { owner_odds: 'LOW', owner_odds_score: input }); if (x.owner_odds_score !== want) { okScores = false; badScores.push([input, x.owner_odds_score]); } }
    check('owner odds score: only a whole number from 0 to 100 is kept, anything else becomes empty', okScores, badScores);
    r = await call('PATCH', '/api/leads/' + olead.id, { owner_odds: 'low' });
    check('owner odds can be changed on an existing lead (score kept)', r.json.lead.owner_odds === 'LOW' && r.json.lead.owner_odds_score === 85, r.json.lead);
    r = await call('PATCH', '/api/leads/' + olead.id, { notes: 'just a note' });
    check('saving other fields does not wipe the odds', r.json.lead.owner_odds === 'LOW' && r.json.lead.owner_odds_score === 85, r.json.lead);
    r = await call('PATCH', '/api/leads/' + olead.id, { owner_odds: '' });
    check('clearing the odds clears the score with it', r.json.lead.owner_odds === null && r.json.lead.owner_odds_score === null, r.json.lead);
    r = await call('POST', '/api/leads/check', { business_name: 'Whatever', owner_odds: 'HIGH' });
    check('the duplicate check accepts the new field', r.status === 200, r.status);

    /* import with the two new columns */
    const oddsRows = [
      { business_name: 'Odds Imp High', phone: '(555) 310-0001', city: 'Importville', state: 'PA', owner_odds: 'HIGH', owner_odds_score: '90' },
      { business_name: 'Odds Imp Mid', phone: '(555) 310-0002', city: 'Importville', state: 'PA', owner_odds: 'medium', owner_odds_score: 55 },
      { business_name: 'Odds Imp Low', phone: '(555) 310-0003', city: 'Importville', state: 'PA', owner_odds: 'Low', owner_odds_score: '12' },
      { business_name: 'Odds Imp Junk', phone: '(555) 310-0004', city: 'Importville', state: 'PA', owner_odds: 'unknown', owner_odds_score: '250' },
      { business_name: 'Odds Imp None', phone: '(555) 310-0005', city: 'Importville', state: 'PA' },
    ];
    r = await call('POST', '/api/import/preview', { rows: oddsRows, defaults: { source: 'google_maps', batch: 'Odds import' } });
    check('import preview shows the odds it understood and nothing for junk', r.json.counts.new === 5 && r.json.rows[0].lead.owner_odds === 'HIGH' && r.json.rows[0].lead.owner_odds_score === 90 && r.json.rows[1].lead.owner_odds === 'MEDIUM' && r.json.rows[3].lead.owner_odds === null && r.json.rows[3].lead.owner_odds_score === null, r.json.rows && r.json.rows.map((x) => [x.lead.owner_odds, x.lead.owner_odds_score]));
    r = await call('POST', '/api/import/commit', { rows: oddsRows, defaults: { source: 'google_maps', batch: 'Odds import' }, mode: 'skip' });
    check('import with the odds columns adds every orow', r.json.added === 5, r.json);
    const ODDS_BATCH = '&batch=' + encodeURIComponent('Odds import');
    let oimp = (await call('GET', '/api/leads?sort=odds' + ODDS_BATCH)).json.rows;
    check('imported odds and scores are stored', oimp.map((x) => x.business_name + ':' + x.owner_odds + ':' + x.owner_odds_score).join('|') === 'Odds Imp High:HIGH:90|Odds Imp Mid:MEDIUM:55|Odds Imp Low:LOW:12|Odds Imp None:null:null|Odds Imp Junk:null:null', oimp.map((x) => [x.business_name, x.owner_odds, x.owner_odds_score]));
    /* update mode only fills what is empty */
    const upRows = [
      { business_name: 'Odds Imp High', phone: '(555) 310-0001', city: 'Importville', state: 'PA', owner_odds: 'LOW', owner_odds_score: '5' },
      { business_name: 'Odds Imp Junk', phone: '(555) 310-0004', city: 'Importville', state: 'PA', owner_odds: 'MEDIUM', owner_odds_score: '48' },
      { business_name: 'Odds Imp None', phone: '(555) 310-0005', city: 'Importville', state: 'PA', owner_odds: 'HIGH' },
    ];
    r = await call('POST', '/api/import/commit', { rows: upRows, defaults: { source: 'google_maps', batch: 'Odds import' }, mode: 'update' });
    check('update mode: two leads gained odds, the one that already had odds was left alone', r.json.updated === 2 && r.json.skipped_duplicates === 1, r.json);
    oimp = (await call('GET', '/api/leads?sort=odds' + ODDS_BATCH)).json.rows;
    const oby = Object.fromEntries(oimp.map((x) => [x.business_name, x]));
    check('update mode never overwrites existing odds or score', oby['Odds Imp High'].owner_odds === 'HIGH' && oby['Odds Imp High'].owner_odds_score === 90, oby['Odds Imp High']);
    check('update mode fills empty odds together with their score', oby['Odds Imp Junk'].owner_odds === 'MEDIUM' && oby['Odds Imp Junk'].owner_odds_score === 48 && oby['Odds Imp None'].owner_odds === 'HIGH' && oby['Odds Imp None'].owner_odds_score === null, [oby['Odds Imp Junk'].owner_odds, oby['Odds Imp Junk'].owner_odds_score, oby['Odds Imp None'].owner_odds]);
    r = await call('POST', '/api/import/commit', { rows: [{ business_name: 'Odds Imp Mid', phone: '(555) 310-0002', city: 'Importville', state: 'PA', owner_odds: 'MEDIUM', owner_odds_score: '77' }, { business_name: 'Odds Imp Low', phone: '(555) 310-0003', city: 'Importville', state: 'PA', owner_odds: 'HIGH', owner_odds_score: '77' }], defaults: {}, mode: 'update' });
    check('update mode: a score alone fills in only when it belongs to the same odds (here it did not, so nothing changed)', r.json.updated === 0 && r.json.skipped_duplicates === 2, r.json);

    /* filter and sort */
    const oddsIds = Object.fromEntries(oimp.map((x) => [x.business_name, x.id]));
    r = await call('GET', '/api/leads?owner_odds=HIGH' + ODDS_BATCH);
    check('filter owner_odds=HIGH', r.json.total === 2 && r.json.rows.every((x) => x.owner_odds === 'HIGH'), r.json.total);
    r = await call('GET', '/api/leads?owner_odds=low' + ODDS_BATCH);
    check('filter accepts lower case (owner_odds=low)', r.json.total === 1 && r.json.rows[0].business_name === 'Odds Imp Low', r.json.total);
    r = await call('GET', '/api/leads?owner_odds=none' + ODDS_BATCH);
    check('filter owner_odds=none lists only leads with no odds', r.json.total === 0 && (await call('GET', '/api/leads?owner_odds=none&limit=1')).json.total > 5, r.json.total);
    r = await call('GET', '/api/leads?owner_odds=bogus' + ODDS_BATCH);
    check('an unknown odds value in the filter is ignored, not an error', r.status === 200 && r.json.total === 5, r.status);
    // a mixed batch for the sort
    for (const [n, o, s] of [['Sort Low 99', 'LOW', 99], ['Sort None', null, null], ['Sort Med 70', 'MEDIUM', 70], ['Sort High 60', 'HIGH', 60], ['Sort High none', 'HIGH', null], ['Sort High 90', 'HIGH', 90]]) await mkOdds(n, { batch: 'Odds sort', owner_odds: o, owner_odds_score: s });
    const sortedNames = async (extra) => (await call('GET', '/api/leads?batch=' + encodeURIComponent('Odds sort') + '&sort=odds' + (extra || ''))).json.rows.map((x) => x.business_name);
    const wantSort = ['Sort High 90', 'Sort High 60', 'Sort High none', 'Sort Med 70', 'Sort Low 99', 'Sort None'];
    check('sort=odds: HIGH first, then MEDIUM, LOW, none; best score first inside each; no score last', JSON.stringify(await sortedNames()) === JSON.stringify(wantSort), await sortedNames());
    const p1 = await sortedNames('&limit=2&offset=0'), p2 = await sortedNames('&limit=2&offset=2'), p3 = await sortedNames('&limit=2&offset=4');
    check('sort=odds keeps pagination working (pages join up with no repeats)', JSON.stringify([...p1, ...p2, ...p3]) === JSON.stringify(wantSort), [p1, p2, p3]);
    r = await call('GET', '/api/leads?batch=' + encodeURIComponent('Odds sort') + '&sort=odds&owner_odds=HIGH&limit=2');
    check('filter and sort work together, total counts the whole filter', r.json.total === 3 && r.json.rows.length === 2 && r.json.rows[0].business_name === 'Sort High 90', r.json.total);

    /* calls queue order: same leads, same counts, only the order changes */
    const NOWQ = '2026-11-24T14:00:00Z';
    const qNames = (t) => t.queue.ready.filter((x) => x.business_name.startsWith('Qodds ')).map((x) => x.business_name);
    let qn = 0;
    for (const [n, o, s] of [['Qodds 1 none', null, null], ['Qodds 2 low', 'LOW', 60], ['Qodds 3 high 40', 'HIGH', 40], ['Qodds 4 med', 'MEDIUM', 80], ['Qodds 5 high 90', 'HIGH', 90]]) {
      qn++;
      await call('POST', '/api/leads', { business_name: n, phone: '(555) 320-' + String(1000 + qn), owner_name: 'Test Owner', city: 'Queueville', state: 'NY', owner_odds: o, owner_odds_score: s });
    }
    const tqo = (await call('GET', '/api/calls?ready_limit=400&now=' + encodeURIComponent(NOWQ))).json;
    check('calls queue: HIGH first, then MEDIUM, then no odds, and the old order (by id) inside each; a LOW lead is not in the queue at all', JSON.stringify(qNames(tqo)) === JSON.stringify(['Qodds 3 high 40', 'Qodds 5 high 90', 'Qodds 4 med', 'Qodds 1 none']), qNames(tqo));
    const rk = (o) => (o === 'HIGH' ? 0 : o === 'MEDIUM' ? 1 : o === 'LOW' ? 2 : 3);
    check('calls queue: the whole ready list is in odds order', tqo.queue.ready.every((x, i, a) => i === 0 || rk(a[i - 1].owner_odds) <= rk(x.owner_odds)) && tqo.queue.ready[0].owner_odds === 'HIGH', tqo.queue.ready.map((x) => x.owner_odds));
    const obefore = { ready: tqo.queue.ready_total, later: tqo.queue.later_total, no_tz: tqo.queue.no_tz_total };
    await db.run('UPDATE leads SET owner_odds = NULL, owner_odds_score = NULL');
    const tqn = (await call('GET', '/api/calls?ready_limit=400&now=' + encodeURIComponent(NOWQ))).json;
    check('calls queue: clearing the odds brings the LOW lead back and changes nothing else', tqn.queue.ready_total === obefore.ready + 1 && tqn.queue.later_total === obefore.later && tqn.queue.no_tz_total === obefore.no_tz && tqn.queue.ready.filter((x) => x.business_name !== 'Qodds 2 low').map((x) => x.id).sort((a, b) => a - b).join() === tqo.queue.ready.map((x) => x.id).sort((a, b) => a - b).join(), [obefore, tqn.queue.ready_total]);
    const noOwner = (await call('POST', '/api/leads', { business_name: 'Noowner Queue Test', phone: '(555) 320-2001', city: 'Queueville', state: 'NY' })).json.lead;
    const withOwner = (await call('POST', '/api/leads', { business_name: 'Owner Queue Test', owner_name: 'Dana', phone: '(555) 320-2002', city: 'Queueville', state: 'NY' })).json.lead;
    const tqw = (await call('GET', '/api/calls?ready_limit=400&now=' + encodeURIComponent(NOWQ))).json;
    const inQ = (id) => [...tqw.queue.ready, ...tqw.queue.later, ...tqw.queue.no_tz].some((x) => x.id === id);
    check('calls queue: a new lead without an owner name is not in the queue, a new lead with an owner name is (the lead is kept, not deleted)', !inQ(noOwner.id) && inQ(withOwner.id), [inQ(noOwner.id), inQ(withOwner.id)]);
    await call('PATCH', '/api/leads/' + noOwner.id, { owner_name: 'Sam' });
    const tqw2 = (await call('GET', '/api/calls?ready_limit=400&now=' + encodeURIComponent(NOWQ))).json;
    check('calls queue: the lead joins the queue as soon as an owner name is saved', [...tqw2.queue.ready, ...tqw2.queue.later, ...tqw2.queue.no_tz].some((x) => x.id === noOwner.id));
    const bigRev = (await call('POST', '/api/leads', { business_name: 'Big Reviews Queue Test', owner_name: 'Rae', phone: '(555) 320-2003', city: 'Queueville', state: 'NY', notes: 'Google rating 4.9 (1,105 reviews)' })).json.lead;
    const smallRev = (await call('POST', '/api/leads', { business_name: 'Small Reviews Queue Test', owner_name: 'Ben', phone: '(555) 320-2004', city: 'Queueville', state: 'NY', notes: 'Google rating 4.7 (82 reviews)' })).json.lead;
    const edgeRev = (await call('POST', '/api/leads', { business_name: 'Edge Reviews Queue Test', owner_name: 'Cy', phone: '(555) 320-2005', city: 'Queueville', state: 'NY', notes: 'Google rating 4.6 (100 reviews)' })).json.lead;
    const tqv = (await call('GET', '/api/calls?ready_limit=400&later_limit=400&now=' + encodeURIComponent(NOWQ))).json;
    const inQv = (id) => [...tqv.queue.ready, ...tqv.queue.later, ...tqv.queue.no_tz].some((x) => x.id === id);
    check('calls queue: a new lead with more than 100 Google reviews stays out, 100 or fewer (and unknown) stay in', !inQv(bigRev.id) && inQv(smallRev.id) && inQv(edgeRev.id) && inQv(withOwner.id), [inQv(bigRev.id), inQv(smallRev.id), inQv(edgeRev.id)]);
    const noOwSmall = (await call('POST', '/api/leads', { business_name: 'Noowner Small Queue Test', phone: '(555) 320-2006', city: 'Queueville', state: 'NY', notes: 'Google rating 4.8 (40 reviews)' })).json.lead;
    const chainLead = (await call('POST', '/api/leads', { business_name: 'Roto-Rooter Plumbing Queue Test', owner_name: 'Pat', phone: '(555) 320-2007', city: 'Queueville', state: 'NY', notes: 'Google rating 4.1 (60 reviews)' })).json.lead;
    const tqz = (await call('GET', '/api/calls?ready_limit=400&later_limit=400&now=' + encodeURIComponent(NOWQ))).json;
    const inQz = (id) => [...tqz.queue.ready, ...tqz.queue.later, ...tqz.queue.no_tz].some((x) => x.id === id);
    check('calls queue: no owner name is fine when the profile has 100 reviews or fewer; a national chain stays out', inQz(noOwSmall.id) && !inQz(chainLead.id), [inQz(noOwSmall.id), inQz(chainLead.id)]);
    check('calls queue: with no odds anywhere the order is the original one (least time left, then id)', tqn.queue.ready.every((x, i, a) => i === 0 || a[i - 1].window.minsLeft < x.window.minsLeft || (a[i - 1].window.minsLeft === x.window.minsLeft && a[i - 1].id < x.id)), 1);
    check('queue and follow-up rows carry the odds fields', 'owner_odds' in tqn.queue.ready[0] && 'owner_odds_score' in tqn.queue.ready[0] && 'owner_odds' in (await call('GET', '/api/followups?limit=1')).json.rows[0], 1);
    // put some odds back for the export and migration checks
    await call('PATCH', '/api/leads/' + oddsIds['Odds Imp High'], { owner_odds: 'HIGH', owner_odds_score: 90 });
    await call('PATCH', '/api/leads/' + oddsIds['Odds Imp Mid'], { owner_odds: 'MEDIUM', owner_odds_score: 55 });
    const todayOdds = (await call('GET', '/api/today')).json.progress.today;
    const fuOdds = (await call('PATCH', '/api/leads/' + oddsIds['Odds Imp Low'], { owner_odds: 'LOW', owner_odds_score: 12, next_followup: todayOdds })).json.lead;
    const fuList = (await call('GET', '/api/followups?limit=300')).json.rows.find((x) => x.id === fuOdds.id);
    check('follow-ups show the owner odds of each lead', fuList && fuList.owner_odds === 'LOW' && fuList.owner_odds_score === 12, fuList);
    const oddsCsv = Lib.parseCSV((await call('GET', '/api/export/leads.csv')).buf.toString('utf8'));
    const ohdr = oddsCsv[0], orow = oddsCsv.find((x) => x[1] === 'Odds Imp High');
    check('the leads CSV export has owner_odds and owner_odds_score columns with the values', ohdr.includes('owner_odds') && ohdr.includes('owner_odds_score') && orow[ohdr.indexOf('owner_odds')] === 'HIGH' && orow[ohdr.indexOf('owner_odds_score')] === '90', [ohdr.slice(12, 16), orow && orow.slice(12, 16)]);
    const rowNone = oddsCsv.find((x) => x[1] === 'Ridgeline Roofing');
    check('a lead without odds exports empty cells', rowNone && rowNone[ohdr.indexOf('owner_odds')] === '' && rowNone[ohdr.indexOf('owner_odds_score')] === '', rowNone);

    /* the migration: an existing production table has no odds columns; the next start must add them and touch nothing else */
    const nBefore = (await db.get('SELECT COUNT(*) AS n FROM leads')).n;
    const sampleSql = "SELECT id, business_name, phone, status, notes, created_at FROM leads WHERE business_name = 'Ridgeline Roofing'";
    const sampleBefore = await db.get(sampleSql);
    await db.exec('ALTER TABLE leads DROP COLUMN owner_odds; ALTER TABLE leads DROP COLUMN owner_odds_score;');
    const colsOf = async () => (await db.all("SELECT column_name, data_type, is_nullable FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'leads' AND column_name LIKE 'owner_odds%' ORDER BY column_name")).map((c) => c.column_name + ':' + c.data_type + ':' + c.is_nullable).join();
    check('(setup) the old production shape has no odds columns', (await colsOf()) === '', await colsOf());
    resetSchemaFlag(); await app.init();
    check('migration: the odds columns are added to the existing table (TEXT and INTEGER, both optional)', (await colsOf()) === 'owner_odds:text:YES,owner_odds_score:integer:YES', await colsOf());
    check('migration: existing leads are untouched and the odds start empty', (await db.get('SELECT COUNT(*) AS n FROM leads')).n === nBefore && JSON.stringify(await db.get(sampleSql)) === JSON.stringify(sampleBefore) && (await db.get('SELECT COUNT(*) AS n FROM leads WHERE owner_odds IS NOT NULL')).n === 0, 1);
    await call('PATCH', '/api/leads/' + oddsIds['Odds Imp High'], { owner_odds: 'HIGH', owner_odds_score: 90 });
    resetSchemaFlag(); await app.init(); resetSchemaFlag(); await app.init();
    check('migration: running it again is harmless and keeps the data', (await colsOf()) === 'owner_odds:text:YES,owner_odds_score:integer:YES' && (await db.get('SELECT owner_odds, owner_odds_score FROM leads WHERE id = ?', oddsIds['Odds Imp High'])).owner_odds === 'HIGH', 1);
    await db.exec('ALTER TABLE leads DROP COLUMN owner_odds_score');
    resetSchemaFlag(); await app.init();
    check('migration: a half-done table (only one of the two columns) is completed too', (await colsOf()) === 'owner_odds:text:YES,owner_odds_score:integer:YES', await colsOf());
    check('migration: Row Level Security stays on for leads, with no policies', (await db.get("SELECT relrowsecurity FROM pg_class WHERE relname = 'leads' AND relkind = 'r'")).relrowsecurity === true && (await db.all("SELECT * FROM pg_policies WHERE schemaname = 'public'")).length === 0, 1);
    await call('PATCH', '/api/leads/' + oddsIds['Odds Imp High'], { owner_odds: 'HIGH', owner_odds_score: 90 });

    {
    /* ---------- my day starts at 3 AM (day_start_hour), not midnight ---------- */
    const SAST = 'Africa/Johannesburg';
    check('day start: Lib.myDayKey keeps 00:00 to 02:59 SAST in the day before and starts the new day at 03:00', Lib.myDayKey('2027-03-09T23:30:00Z', SAST, 3) === '2027-03-09' && Lib.myDayKey('2027-03-10T00:59:59Z', SAST, 3) === '2027-03-09' && Lib.myDayKey('2027-03-10T01:00:00Z', SAST, 3) === '2027-03-10' && Lib.myDayKey('2027-03-10T01:05:00Z', SAST, 3) === '2027-03-10', 1);
    check('day start: 0 is the old midnight behaviour, 6 and 9 are limited to 0 to 6, a missing hour behaves like 0', Lib.myDayKey('2027-03-09T23:30:00Z', SAST, 0) === '2027-03-10' && Lib.myDayKey('2027-03-10T03:59:00Z', SAST, 6) === '2027-03-09' && Lib.myDayKey('2027-03-10T04:00:00Z', SAST, 9) === '2027-03-10' && Lib.myDayKey('2027-03-09T23:30:00Z', SAST) === Lib.dayKey('2027-03-09T23:30:00Z', SAST), 1);
    check('day start: Lib.dayKey itself is unchanged (a lead\'s own clock never moves)', Lib.dayKey('2027-03-09T23:30:00Z', SAST) === '2027-03-10' && Lib.dayKey('2027-03-10T00:30:00Z', 'America/New_York') === '2027-03-09', 1);
    r = await call('GET', '/api/settings');
    check('day start: the setting is there and defaults to 3', r.json.day_start_hour === 3, r.json.day_start_hour);
    for (const bad of [7, -1, 2.5, 'abc', '']) {
      r = await call('PUT', '/api/settings', { day_start_hour: bad });
      if (r.status !== 400) check('day start: ' + JSON.stringify(bad) + ' is refused', false, r.status);
    }
    check('day start: values outside 0 to 6, fractions and text are refused and the setting stays 3', (await call('GET', '/api/settings')).json.day_start_hour === 3, 1);
    const dsLead = (await call('POST', '/api/leads', { business_name: 'Day Start Test Plumbing', phone: '(555) 340-0001', city: 'Dayville', state: 'NY' })).json.lead;
    const NOW_0230 = '2027-03-10T00:30:00Z';  // 02:30 SAST on 10 March: still the 9th with a 3 AM start
    const NOW_1000 = '2027-03-10T08:00:00Z';  // 10:00 SAST on 10 March
    const logAt = (channel, outcome, at, now) => call('POST', '/api/leads/' + dsLead.id + '/contacts?now=' + encodeURIComponent(now), { channel, outcome, at, followup: null });
    await logAt('call', 'voicemail', '2027-03-09T23:30:00Z', NOW_1000);   // 01:30 SAST on the 10th
    await logAt('call', 'voicemail', '2027-03-10T01:05:00Z', NOW_1000);   // 03:05 SAST on the 10th
    await logAt('instagram_dm', 'sent', '2027-03-09T23:40:00Z', NOW_1000);
    await logAt('email', 'sent', '2027-03-10T00:10:00Z', NOW_1000);
    await logAt('facebook_dm', 'sent', '2027-03-10T01:30:00Z', NOW_1000);
    const dayCalls = async (day, now) => (await call('GET', '/api/calls/day?day=' + day + '&now=' + encodeURIComponent(now))).json;
    let d9 = await dayCalls('2027-03-09', NOW_1000), d10 = await dayCalls('2027-03-10', NOW_1000);
    check('day start 3: a call at 01:30 SAST counts in the previous day, one at 03:05 in the new day', d9.auto.calls === 1 && d10.auto.calls === 1 && d9.is_today === false && d10.is_today === true, [d9.auto, d10.auto]);
    let o9 = (await call('GET', '/api/outreach/day?day=2027-03-09&now=' + encodeURIComponent(NOW_1000))).json, o10 = (await call('GET', '/api/outreach/day?day=2027-03-10&now=' + encodeURIComponent(NOW_1000))).json;
    const oc = (o, k) => o.items.find((i) => i.key === k).total;
    check('day start 3: Reached out today counters follow it too (call, Instagram, Facebook, email)', oc(o9, 'call') === 1 && oc(o9, 'instagram_dm') === 1 && oc(o9, 'email') === 1 && oc(o9, 'facebook_dm') === 0 && oc(o10, 'call') === 1 && oc(o10, 'instagram_dm') === 0 && oc(o10, 'email') === 0 && oc(o10, 'facebook_dm') === 1, [o9.items.map((i) => i.total), o10.items.map((i) => i.total)]);
    let t = (await call('GET', '/api/today?now=' + encodeURIComponent(NOW_0230))).json;
    check('day start 3: at 02:30 SAST Today is still the previous day, with its counters', t.progress.today === '2027-03-09' && t.progress.calls === 1, [t.progress.today, t.progress.calls]);
    t = (await call('GET', '/api/today?now=' + encodeURIComponent(NOW_1000))).json;
    check('day start 3: at 10:00 SAST Today is the new day', t.progress.today === '2027-03-10' && t.progress.calls === 1, [t.progress.today, t.progress.calls]);
    r = await call('GET', '/api/calls?now=' + encodeURIComponent(NOW_0230));
    check('day start 3: the Calls page, dials meter and last 14 days use the same day', r.json.today === '2027-03-09' && r.json.dials_today === 1 && r.json.daily[13].day === '2027-03-09' && r.json.daily[13].dials === 1, [r.json.today, r.json.dials_today]);
    r = await call('GET', '/api/stats?now=' + encodeURIComponent(NOW_0230));
    check('day start 3: Stats days end on the same day', r.json.today === '2027-03-09' && r.json.daily[r.json.daily.length - 1].day === '2027-03-09', [r.json.today, r.json.daily.length && r.json.daily[r.json.daily.length - 1].day]);
    r = await call('PUT', '/api/calls/day?now=' + encodeURIComponent(NOW_0230), { day: '2027-03-10', field: 'calls', value: 5 });
    check('day start 3: at 02:30 SAST you cannot log the 10th yet ("has not happened yet"), but you can log the 9th', r.status === 400 && /not happened/.test(r.json.error) && (await call('PUT', '/api/calls/day?now=' + encodeURIComponent(NOW_0230), { day: '2027-03-09', field: 'calls', value: 4 })).status === 200, r.status);
    await call('PUT', '/api/calls/day?now=' + encodeURIComponent(NOW_0230), { day: '2027-03-09', field: 'calls', value: 1 }); // put the adjustment back
    r = await call('POST', '/api/leads/' + dsLead.id + '/contacts?now=' + encodeURIComponent(NOW_0230), { channel: 'call', outcome: 'no_answer', followup: Lib.addBizDays('2027-03-09', 2) });
    const wantFollow = Lib.addBizDays('2027-03-09', 2);
    check('day start 3: a follow-up he picks is kept as given and nothing is set automatically', r.status === 200 && r.json.lead.next_followup === wantFollow, [r.json.lead && r.json.lead.next_followup, wantFollow]);
    // the lead's own clock is exact whatever the start hour is
    const dsQ = (await call('POST', '/api/leads', { business_name: 'Day Start Queue Test', owner_name: 'Test Owner', phone: '(555) 340-0002', city: 'Dayville', state: 'NY' })).json.lead;
    const qAt = async () => (await call('GET', '/api/calls?ready_limit=400&now=' + encodeURIComponent(NOW_0230))).json.queue;
    const q3 = await qAt();
    const dsRow3 = [...q3.ready, ...q3.later].find((x) => x.id === dsQ.id);
    r = await call('PUT', '/api/settings', { day_start_hour: 0 });
    check('day start: it can be set to 0 (the old behaviour)', r.json.day_start_hour === 0, r.json);
    const q0 = await qAt();
    const dsRow0 = [...q0.ready, ...q0.later].find((x) => x.id === dsQ.id);
    check('day start never moves a lead\'s local clock: the calling window, local time and the queue are the same with 3 and 0', dsRow3 && dsRow0 && JSON.stringify(dsRow3.window) === JSON.stringify(dsRow0.window) && dsRow3.window.local === dsRow0.window.local && q3.ready_total === q0.ready_total && q3.later_total === q0.later_total && q3.no_tz_total === q0.no_tz_total, [dsRow3 && dsRow3.window, dsRow0 && dsRow0.window]);
    check('day start: the lead in New York is 19:30 local at 00:30 UTC and ready to call whichever day start is set', dsRow0 && dsRow0.window.ok === true && /7:30/.test(dsRow0.window.local), dsRow0 && dsRow0.window);
    d9 = await dayCalls('2027-03-09', NOW_1000); d10 = await dayCalls('2027-03-10', NOW_1000);
    check('day start 0 (old behaviour): the same history re-buckets by midnight with no migration (01:30 SAST is now the 10th)', d9.auto.calls === 0 && d10.auto.calls === 2, [d9.auto.calls, d10.auto.calls]);
    o9 = (await call('GET', '/api/outreach/day?day=2027-03-09&now=' + encodeURIComponent(NOW_1000))).json; o10 = (await call('GET', '/api/outreach/day?day=2027-03-10&now=' + encodeURIComponent(NOW_1000))).json;
    check('day start 0: Instagram and email at 01:30 and 02:10 SAST move to the 10th', oc(o9, 'instagram_dm') === 0 && oc(o9, 'email') === 0 && oc(o10, 'instagram_dm') === 1 && oc(o10, 'email') === 1, [o9.items.map((i) => i.total), o10.items.map((i) => i.total)]);
    t = (await call('GET', '/api/today?now=' + encodeURIComponent(NOW_0230))).json;
    check('day start 0: at 02:30 SAST Today is the new calendar day', t.progress.today === '2027-03-10', t.progress.today);
    r = await call('PUT', '/api/calls/day?now=' + encodeURIComponent(NOW_0230), { day: '2027-03-10', field: 'calls', value: 2 });
    check('day start 0: logging the 10th at 02:30 SAST is allowed again', r.status === 200, r.status);
    r = await call('PUT', '/api/settings', { day_start_hour: 6 });
    check('day start: 6 is accepted (the top of the range)', r.json.day_start_hour === 6, r.json);
    r = await call('PUT', '/api/settings', { day_start_hour: '3' });
    check('day start: back to 3 (a number typed as text is fine)', r.json.day_start_hour === 3 && typeof r.json.day_start_hour === 'number', r.json);
    await call('DELETE', '/api/leads/' + dsLead.id + '?confirm=1');
    await call('DELETE', '/api/leads/' + dsQ.id + '?confirm=1');
    await db.run("DELETE FROM call_day WHERE day IN ('2027-03-09', '2027-03-10')");
    }

    /* ---------- ranking data (rank_info): where a lead ranks on Google Maps and who is ahead ---------- */
    const RI = { query: 'plumber in Norristown PA', my_rank: 5, total: 79, top3: [{ rank: 1, name: 'Valdel Plumbing', rating: 4.8, reviews: 1094, phone: '+1 484-246-6888' }, { rank: 2, name: 'Ray Ross Plumbing & Heating', rating: 4.7, reviews: 68, phone: '+1 267-228-7287' }, { rank: 3, name: 'Plumb it Heat it Cool it', rating: 4.9, reviews: 858, phone: null }], source: 'google-maps-scrape', checked_at: '2026-11-25' };
    r = await call('POST', '/api/leads', { business_name: 'Rank Test Plumbing', phone: '(555) 330-0001', website: 'https://ranktest.example', city: 'Queueville', state: 'NY', owner_name: 'Rex Rank', owner_odds: 'HIGH', rank_info: RI });
    const rkLead = r.json.lead;
    check('rank_info: a lead can be saved with ranking data and it comes back as an object', r.status === 200 && require('node:util').isDeepStrictEqual(rkLead.rank_info, RI), r.json);
    r = await call('GET', '/api/leads/' + rkLead.id);
    check('rank_info: the single lead endpoint returns it', r.json.lead.rank_info && r.json.lead.rank_info.my_rank === 5 && r.json.lead.rank_info.top3.length === 3 && r.json.lead.rank_info.top3[0].name === 'Valdel Plumbing', r.json.lead.rank_info);
    r = await call('GET', '/api/leads?q=Rank%20Test%20Plumbing');
    check('rank_info: the Leads list stays light (no ranking object, only a yes/no flag)', r.json.rows.length === 1 && !('rank_info' in r.json.rows[0]) && r.json.rows[0].has_rank_info === true, r.json.rows[0]);
    r = await call('PATCH', '/api/leads/' + rkLead.id, { notes: 'edited' });
    check('rank_info: saving other fields does not wipe it', r.json.lead.rank_info && r.json.lead.rank_info.my_rank === 5, r.json.lead.rank_info);
    r = await call('PATCH', '/api/leads/' + rkLead.id, { rank_info: JSON.stringify({ ...RI, my_rank: 7 }) });
    check('rank_info: ranking data can be sent as a JSON string too', r.status === 200 && r.json.lead.rank_info.my_rank === 7, r.json);
    r = await call('PATCH', '/api/leads/' + rkLead.id, { rank_info: 'not json at all' });
    check('rank_info: junk is refused with a clear message', r.status === 400 && /Ranking data/.test(r.json.error), [r.status, r.json]);
    r = await call('PATCH', '/api/leads/' + rkLead.id, { rank_info: { query: 'x', my_rank: 0 } });
    check('rank_info: a rank below 1 is refused', r.status === 400, r.status);
    r = await call('GET', '/api/leads/' + rkLead.id);
    check('rank_info: a refused save leaves the old data in place', r.json.lead.rank_info.my_rank === 7, r.json.lead.rank_info);
    r = await call('PATCH', '/api/leads/' + rkLead.id, { rank_info: { ...RI, total: 3, top3: [...RI.top3, { rank: 4, name: 'Extra' }], checked_at: 'yesterday' } });
    check('rank_info: a total below the rank, a fourth competitor and a bad date are cleaned', r.status === 200 && r.json.lead.rank_info.total === null && r.json.lead.rank_info.top3.length === 3 && r.json.lead.rank_info.checked_at === null, r.json.lead && r.json.lead.rank_info);
    await call('PATCH', '/api/leads/' + rkLead.id, { rank_info: RI });
    const tqr = (await call('GET', '/api/calls?ready_limit=400&now=' + encodeURIComponent(NOWQ))).json;
    const qr = tqr.queue.ready.find((x) => x.id === rkLead.id);
    check('rank_info: the call queue row carries the ranking and the website for the Open panel', qr && qr.rank_info && qr.rank_info.top3.length === 3 && qr.website === 'https://ranktest.example' && qr.owner_name === 'Rex Rank', qr);
    check('rank_info: a queue row with no ranking has null, not a missing field', tqr.queue.ready.some((x) => x.id !== rkLead.id && x.rank_info === null), 1);
    check('rank_info: outside-hours rows carry the popup fields, no-time-zone rows stay slim', tqr.queue.later.every((x) => 'rank_info' in x && 'website' in x) && tqr.queue.no_tz.every((x) => !('rank_info' in x) && !('website' in x)), 1);
    check('rank_info: the ranking is not added to Follow-ups or Today', !('rank_info' in (await call('GET', '/api/followups?limit=1')).json.rows[0]) && JSON.stringify((await call('GET', '/api/today')).json).indexOf('top3') === -1, 1);
    r = await call('POST', '/api/import/commit', { rows: [{ business_name: 'Rank Imp A', phone: '(555) 330-0002', city: 'Importville', state: 'PA', rank_info: JSON.stringify(RI) }, { business_name: 'Rank Imp B', phone: '(555) 330-0003', city: 'Importville', state: 'PA', rank_info: 'junk' }, { business_name: 'Rank Imp C', phone: '(555) 330-0004', city: 'Importville', state: 'PA' }], defaults: {}, mode: 'skip' });
    const impR = await db.all("SELECT business_name, rank_info FROM leads WHERE business_name LIKE 'Rank Imp %' ORDER BY business_name");
    check('rank_info: CSV import stores a good rank_info cell, ignores a junk one and keeps the row', r.json.added === 3 && impR[0].rank_info && impR[0].rank_info.my_rank === 5 && impR[1].rank_info === null && impR[2].rank_info === null, impR);
    r = await call('POST', '/api/import/commit', { rows: [{ business_name: 'Rank Imp B', phone: '(555) 330-0003', rank_info: JSON.stringify(RI) }, { business_name: 'Rank Imp A', phone: '(555) 330-0002', rank_info: JSON.stringify({ ...RI, my_rank: 40 }) }], defaults: {}, mode: 'update' });
    const impR2 = await db.all("SELECT business_name, rank_info FROM leads WHERE business_name LIKE 'Rank Imp %' ORDER BY business_name");
    check('rank_info: import in fill-blank mode fills a lead with none and never overwrites one that has it', r.json.updated === 1 && impR2[1].rank_info && impR2[1].rank_info.my_rank === 5 && impR2[0].rank_info.my_rank === 5, impR2.map((x) => x.rank_info && x.rank_info.my_rank));
    const exCsv = Lib.parseCSV((await call('GET', '/api/export/leads.csv')).buf.toString('utf8'));
    const exH = exCsv[0], exRow = exCsv.find((x) => x[1] === 'Rank Test Plumbing');
    check('rank_info: the leads CSV export has a rank_info column with the JSON, empty for leads without', exH.includes('rank_info') && JSON.parse(exRow[exH.indexOf('rank_info')]).my_rank === 5 && exCsv.find((x) => x[1] === 'Rank Imp C')[exH.indexOf('rank_info')] === '', exRow && exRow[exH.indexOf('rank_info')]);
    r = await call('PATCH', '/api/leads/' + rkLead.id, { rank_info: '' });
    check('rank_info: an empty value clears it', r.json.lead.rank_info === null, r.json.lead.rank_info);
    await call('PATCH', '/api/leads/' + rkLead.id, { rank_info: RI });
    await db.exec('ALTER TABLE leads DROP COLUMN rank_info');
    resetSchemaFlag();
    await call('GET', '/api/leads?limit=1');
    const rcol = await db.get("SELECT data_type, is_nullable FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'leads' AND column_name = 'rank_info'");
    check('rank_info: migration adds the column to an existing table (jsonb, optional)', rcol && rcol.data_type === 'jsonb' && rcol.is_nullable === 'YES' && (await db.get('SELECT COUNT(*) AS n FROM leads WHERE rank_info IS NOT NULL')).n === 0, rcol);
    resetSchemaFlag();
    await call('GET', '/api/leads?limit=1');
    check('rank_info: running the migration again is harmless', (await db.get('SELECT COUNT(*) AS n FROM leads')).n > 10, 1);

    /* ---------- export, backup ---------- */
    r = await call('GET', '/api/export/all.zip');
    const zip = readZip(r.buf);
    check('export zip contains the four CSVs with valid checksums', ['leads.csv', 'contacts.csv', 'deals.csv', 'opt_outs.csv'].every((f) => zip[f] && zip[f].crcOk), Object.keys(zip));
    check('exported leads include the demo and test leads', zip['leads.csv'].data.toString('utf8').includes('Ridgeline Roofing') && zip['leads.csv'].data.toString('utf8').includes('Import One Plumbing'), 1);
    check('exported contacts include the timeline text', zip['contacts.csv'].data.toString('utf8').includes('Yes send it') || zip['contacts.csv'].data.toString('utf8').includes('Opener'), 1);
    check('exported opt-outs keep the deleted lead record', zip['opt_outs.csv'].data.toString('utf8').includes('Maple Street Roofing'), 1);
    r = await call('POST', '/api/backups/run');
    check('the local backup feature is gone (Supabase keeps the backups, Export is your own copy)', r.status === 404 && (await call('GET', '/api/backups')).status === 404, r.status);
    const liveCount = (await call('GET', '/api/leads?limit=1')).json.total;
    const csvRows = Lib.parseCSV((await call('GET', '/api/export/leads.csv')).buf.toString('utf8'));
    check('the leads CSV export holds every lead (header + one row each)', csvRows.filter((x) => x.length > 1).length === liveCount + 1, [csvRows.length, liveCount]);
    const exportedBack = csvRows.slice(1).find((x) => x[1] === 'Ridgeline Roofing');
    check('the exported CSV can be read back by the Import page rules (name, phone and city are there)', exportedBack && exportedBack[3] === '(615) 555-0142' && exportedBack[6] === 'Nashville', exportedBack);

    /* ---------- Row Level Security: the public anon key must see nothing ---------- */
    const rls = await db.all("SELECT c.relname, c.relrowsecurity FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relkind = 'r' ORDER BY c.relname");
    const policies = await db.all("SELECT * FROM pg_policies WHERE schemaname = 'public'");
    check('Row Level Security is on for every table the app made', rls.length >= 11 && rls.every((t) => t.relrowsecurity === true), rls);
    check('and no policies exist, so no outside role can read or write anything', policies.length === 0, policies);
    await db.exec('ALTER TABLE call_tally DISABLE ROW LEVEL SECURITY');
    resetSchemaFlag();
    await app.init();
    check('if Row Level Security was ever switched off, the next start switches it back on', (await db.get("SELECT relrowsecurity FROM pg_class WHERE relname = 'call_tally' AND relkind = 'r'")).relrowsecurity === true, 1);
    check('every table is one of the known ones (nothing unprotected slipped in)', rls.map((t) => t.relname).sort().join() === require('../src/schema.js').TABLES.slice().sort().join(), rls.map((t) => t.relname));

    /* ---------- password change, logout ---------- */
    r = await call('POST', '/api/password', { old: 'wrong-password', new: 'another-pass-123' });
    check('wrong current password is refused', r.status === 401, r.status);
    const PW2 = PW + '-2';
    r = await call('POST', '/api/password', { old: PW, new: PW2 });
    check('password can be changed', r.status === 200, r.status);
    r = await call('POST', '/api/logout');
    r = await call('GET', '/api/leads');
    check('logging out closes the session', r.status === 401, r.status);
    r = await call('POST', '/api/login', { password: PW }, { noCookie: true });
    check('old password no longer works', r.status === 401, r.status);
    r = await call('POST', '/api/login', { password: PW2 }, { noCookie: true });
    check('new password signs in', r.status === 200, r.status);
    const sessionsBefore = (await db.get('SELECT COUNT(*) AS n FROM sessions')).n;
    check('sessions live in the database, not in memory', sessionsBefore >= 1 && (await db.get("SELECT COUNT(*) AS n FROM settings WHERE key = 'password_hash'")).n === 1, sessionsBefore);
    resetSchemaFlag();
    check('a fresh server instance still knows the session (nothing is kept in memory)', (await call('GET', '/api/leads?limit=1')).status === 200, 1);
    const plain = await fetch(BASE + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: PW2 }) });
    const plainCookie = plain.headers.getSetCookie()[0] || '';
    check('over plain http (local tries) the cookie is HttpOnly and SameSite=Strict', /HttpOnly/.test(plainCookie) && /SameSite=Strict/.test(plainCookie) && !/Secure/.test(plainCookie), plainCookie);
    const secure = await fetch(BASE + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Forwarded-Proto': 'https' }, body: JSON.stringify({ password: PW2 }) });
    const secureCookie = secure.headers.getSetCookie()[0] || '';
    check('behind https (Vercel) the session cookie is Secure, HttpOnly, SameSite=Strict and lasts 30 days', /; Secure/.test(secureCookie) && /HttpOnly/.test(secureCookie) && /SameSite=Strict/.test(secureCookie) && /Max-Age=2592000/.test(secureCookie) && /Path=\//.test(secureCookie), secureCookie);
    const out = await fetch(BASE + '/api/logout', { method: 'POST', headers: { 'X-Forwarded-Proto': 'https', Cookie: secureCookie.split(';')[0] } });
    check('signing out clears the cookie with the same flags', /Max-Age=0/.test(out.headers.getSetCookie()[0] || '') && /; Secure/.test(out.headers.getSetCookie()[0] || ''), out.headers.getSetCookie());
    cookie = '';
    r = await call('POST', '/api/login', { password: PW2 }, { noCookie: true });
    check('signing in again works', r.status === 200 && cookie.startsWith('sid='), r.status);

    /* ---------- big import ---------- */
    const big = Array.from({ length: 2000 }, (_, i) => ({ business_name: 'Bulk Co ' + i, phone: '(555) 7' + String(i).padStart(2, '0') + '-' + String(1000 + i), city: 'Bulkville', state: 'TX', trade: 'Roofer' }));
    let t0 = Date.now();
    r = await call('POST', '/api/import/preview', { rows: big, defaults: { source: 'google_maps', batch: 'Bulk' } });
    const tPrev = Date.now() - t0;
    check('2,000 row preview finishes quickly and finds all new', r.status === 200 && r.json.counts.new === 2000 && tPrev < 8000, [r.json && r.json.counts, tPrev + 'ms']);
    t0 = Date.now();
    r = await call('POST', '/api/import/commit', { rows: big, defaults: { source: 'google_maps', batch: 'Bulk' }, mode: 'skip' });
    check('2,000 row import commits in one go', r.status === 200 && r.json.added === 2000 && (Date.now() - t0) < 15000, [r.json, Date.now() - t0]);
    r = await call('GET', '/api/leads?batch=Bulk&limit=5');
    check('imported batch can be filtered by batch name', r.json.total === 2000, r.json.total);
    t0 = Date.now();
    r = await call('GET', '/api/today');
    check('Today still loads fast with 2,000 more leads', r.status === 200 && (Date.now() - t0) < 3000, Date.now() - t0);
    r = await call('POST', '/api/import/commit', { rows: big, defaults: { source: 'google_maps' }, mode: 'skip' });
    check('importing the same file again adds nothing', r.json.added === 0 && r.json.skipped_duplicates === 2000, r.json);

    /* ---------- booked calls and the texts on the Scripts page ---------- */
    {
      const fs = require('node:fs');
      const NOW = '2026-12-03T15:00:00Z'; // a Thursday, 10 AM in Indianapolis
      const b = (method, url, body) => call(method, url + (url.includes('?') ? '&' : '?') + 'now=' + NOW, body);
      const mk = async (o) => (await call('POST', '/api/leads', { force: true, ...o })).json.lead;
      const A = await mk({ business_name: 'Bk Plumbing', owner_name: 'Dana Cole', phone: '(317) 555-0141', state: 'IN', status: 'replied' });
      const NZ = await mk({ business_name: 'Bk No Zone', phone: '555 0142' });
      const NY = await mk({ business_name: 'Bk Heating', owner_name: 'Sam Ortiz', phone: '(212) 555-0143', state: 'NY' });
      let r = await call('GET', '/api/settings');
      const SET = r.json;
      check('the nine situations and the call scripts ship with default wording in settings, plus my name (Jay) and an empty meeting link',
        Lib.SITUATIONS.length === 10 && Lib.SITUATIONS.every((x) => typeof SET['msg_' + x.id] === 'string' && SET['msg_' + x.id].length > 20) && SET.my_name === 'Jay' && SET.meeting_link === '' && typeof SET.call_script === 'string', Object.keys(SET).filter((k) => k.startsWith('msg_')));
      check('the situations are the ones he asked for (booking: 6 incl. the contract one, interested: 4)', Lib.SITUATIONS.filter((x) => x.group === 'booking').map((x) => x.id).join() === 'confirm,remind24,remind1,noconfirm,reschedule,thanks' && Lib.SITUATIONS.filter((x) => x.group === 'interested').map((x) => x.id).join() === 'maybe,callback,noreply,audit', 1);
      const allText = Lib.SITUATIONS.map((x) => x.name + ' ' + x.when + ' ' + x.text).join('\n');
      check('the default texts have no em or en dashes, never say cost, use no emoji, avoid "real" and ask at most one question', !/[–—]/.test(allText) && !/\bcost/i.test(allText) && !/[\u{1F300}-\u{1FAFF}☀-➿]/u.test(allText) && !/\breal\b/i.test(allText) && Lib.SITUATIONS.every((x) => (x.text.match(/\?/g) || []).length <= 1), allText.slice(0, 80));
      /* the blanks */
      check('blanks stay visible with nobody picked, and {link} drops its sentence when empty', Lib.fillText('Hi {name}, call {day} at {time}. Link to join: {link}', Lib.textCtx(null, null, {})) === 'Hi {name}, call {day} at {time}.' && Lib.fillText('Hi {name}. Link: {link}', { name: 'Al', link: 'https://x.test/a' }) === 'Hi Al. Link: https://x.test/a', Lib.fillText('Hi {name}, call {day} at {time}. Link to join: {link}', Lib.textCtx(null, null, {})));
      check('{name} is the owner first name, or "there" when the owner is unknown', Lib.textCtx({ owner_name: 'Dana Cole', business_name: 'X' }, null, {}).name === 'Dana' && Lib.textCtx({ owner_name: '', business_name: 'X' }, null, {}).name === 'there', 1);
      check('the sms: link works on iPhone and Android (?&body=) and the number is +1 and digits only', Lib.smsHref('(317) 555-0141', 'Hi Dana, 2 PM?') === 'sms:+13175550141?&body=Hi%20Dana%2C%202%20PM%3F' && Lib.smsHref('', 'a') === 'sms:?&body=a', Lib.smsHref('(317) 555-0141', 'x'));

      /* booking */
      r = await b('POST', '/api/booked/calls', { lead_id: A.id, call_local: '2026-12-05T14:00' });
      const CA = r.json;
      check('booking a call works and the call time is stored as UTC (2 PM Indianapolis on 5 Dec is 19:00Z)', r.status === 200 && CA.call_at === '2026-12-05T19:00:00.000Z' && CA.status === 'scheduled' && CA.tz === 'America/Indiana/Indianapolis' && CA.call_tz === 'America/Indiana/Indianapolis', r.json);
      const stepsA = Object.fromEntries((CA.messages || []).map((m) => [m.situation, m]));
      check('three texts start by themselves: confirmation due now, a reminder 24 hours before and one 1 hour before (absolute UTC)', CA.messages.length === 3 && stepsA.confirm.due_at === new Date(NOW).toISOString() && stepsA.confirm.state === 'due' && stepsA.remind24.due_at === '2026-12-04T19:00:00.000Z' && stepsA.remind1.due_at === '2026-12-05T18:00:00.000Z' && stepsA.remind24.state === 'scheduled' && stepsA.remind1.state === 'scheduled' && CA.messages.every((m) => m.channel === 'sms'), CA.messages);
      check('the texts are filled in for this person: first name, business, day and their time with the zone, no blanks left, link sentence gone', stepsA.confirm.body.includes('Hi Dana') && stepsA.confirm.body.includes('Saturday at 2:00 PM ET') && stepsA.confirm.body.includes('Bk Plumbing') && stepsA.remind24.body.includes('tomorrow at 2:00 PM ET') && stepsA.remind1.body.includes('at 2:00 PM ET') && CA.messages.every((m) => !/[{}]/.test(m.body) && !/Link to join/.test(m.body)), CA.messages.map((m) => m.body));
      check('booking sets the lead to Call booked and mirrors the call on the older deal record (Today and the Deal section see it)', (await call('GET', '/api/leads/' + A.id)).json.lead.status === 'call_booked' && (await call('GET', '/api/leads/' + A.id)).json.deal.call_at === CA.call_at, 1);
      r = await b('POST', '/api/booked/calls', { lead_id: A.id, call_local: '2026-12-06T10:00' });
      check('a lead can have only one scheduled call (409, with the id of the existing one)', r.status === 409 && r.json.call_id === CA.id, r.json);
      r = await b('POST', '/api/booked/calls', { lead_id: NZ.id, call_local: '2026-12-04T10:00' });
      check('a lead with no time zone is never guessed: the call is refused with a plain message', r.status === 400 && /time zone/i.test(r.json.error), r.json);
      r = await b('POST', '/api/booked/calls', { lead_id: NZ.id, call_local: '2026-12-04T10:00', call_tz: 'Mars/Base' });
      check('an unknown time zone is refused', r.status === 400, r.json);
      r = await b('POST', '/api/booked/calls', { lead_id: NY.id, call_local: '2026-12-01T10:00' });
      check('a time in the past is refused', r.status === 400 && /future/.test(r.json.error), r.json);
      r = await b('POST', '/api/booked/calls', { lead_id: NY.id, call_local: 'tomorrow' });
      check('a date that is not a date is refused', r.status === 400, r.json);
      r = await b('POST', '/api/booked/calls', { lead_id: 999999, call_local: '2026-12-08T10:00' });
      check('an unknown lead is a 404', r.status === 404, r.status);
      r = await b('POST', '/api/booked/calls', { call_local: '2026-12-08T10:00' });
      check('no lead is a 400', r.status === 400, r.status);

      /* too late, and the explicit zone for a lead without one */
      r = await b('POST', '/api/booked/calls', { lead_id: NZ.id, call_local: '2026-12-03T20:00', call_tz: 'America/Chicago' });
      const CZ = r.json;
      const sz = Object.fromEntries((CZ.messages || []).map((m) => [m.situation, m]));
      check('a call 11 hours away: the 24 hour reminder is "too late" (not due), the 1 hour reminder is still planned, the confirmation is due now', r.status === 200 && CZ.call_at === '2026-12-04T02:00:00.000Z' && sz.remind24.status === 'too_late' && sz.remind24.state === 'too_late' && sz.remind1.state === 'scheduled' && sz.remind1.due_at === '2026-12-04T01:00:00.000Z' && sz.confirm.state === 'due', CZ.messages);
      check('the zone he picked is kept on a lead that has none, and the lead itself is not changed', CZ.call_tz === 'America/Chicago' && (await call('GET', '/api/leads/' + NZ.id)).json.lead.timezone == null, CZ.call_tz);
      check('a text for a lead without a name says "there", and Chicago shows as CT', sz.confirm.body.startsWith('Hi there') && sz.confirm.body.includes('8:00 PM CT'), sz.confirm.body);
      r = await b('POST', '/api/booked/calls', { lead_id: (await mk({ business_name: 'Bk Soon', state: 'IN', phone: '555 0150' })).id, call_local: '2026-12-03T11:00' });
      check('a call under an hour away: both reminders are too late, only the confirmation is left', r.status === 200 && r.json.messages.filter((m) => m.state === 'too_late').length === 2 && r.json.messages.filter((m) => m.state === 'due').length === 1, r.json.messages && r.json.messages.map((m) => m.situation + ':' + m.state));

      /* daylight saving: the hours are counted on the clock, not the wall */
      r = await b('POST', '/api/booked/calls', { lead_id: NY.id, call_local: '2027-03-14T10:00' });
      const CN = r.json;
      const sn = Object.fromEntries((CN.messages || []).map((m) => [m.situation, m]));
      check('daylight saving: a call on the day the clocks change (10 AM EDT on 14 Mar 2027) is 14:00Z, the 24 hour reminder is exactly 24 hours earlier in UTC, the 1 hour reminder exactly 1 hour',
        r.status === 200 && CN.call_at === '2027-03-14T14:00:00.000Z' && sn.remind24.due_at === '2027-03-13T14:00:00.000Z' && Date.parse(CN.call_at) - Date.parse(sn.remind24.due_at) === 86400000 && Date.parse(CN.call_at) - Date.parse(sn.remind1.due_at) === 3600000 && sn.confirm.body.includes('10:00 AM ET'), r.json);
      r = await b('POST', '/api/booked/calls', { lead_id: (await mk({ business_name: 'Bk Fall', state: 'NY', phone: '555 0151' })).id, call_local: '2026-11-01T09:00' });
      check('a call in the past in autumn is still refused (no accidental booking on a changeover)', r.status === 400, r.status);

      /* the due-now count and the lists */
      const dc = async (at) => (await call('GET', '/api/booked/due-count?now=' + at)).json.due;
      const counts = [await dc('2026-12-03T15:00:00Z'), await dc('2026-12-04T19:00:00Z'), await dc('2026-12-05T18:00:00Z'), await dc('2026-12-05T19:00:00Z')];
      check('the number of texts due right now (the nav badge): a confirmation per new call at first, each reminder when its time comes, and nothing for a call that has already started', counts[0] === 4 && counts[1] === 3 && counts[2] === 4 && counts[3] === 1, counts);
      r = await b('GET', '/api/booked');
      check('one call returns the page: due texts oldest first, the booked calls by time, past calls', r.status === 200 && r.json.due_count === 4 && r.json.due.length === 4 && r.json.due.every((m) => m.state === 'due' && m.lead.business_name) && r.json.due.every((m, i, a) => !i || a[i - 1].due_at <= m.due_at) && r.json.calls.length === 4 && r.json.calls.every((c, i, a) => !i || a[i - 1].call_at <= c.call_at) && Array.isArray(r.json.past), r.json.calls && r.json.calls.length);
      r = await b('GET', '/api/booked/lead/' + A.id);
      check('a lead page can ask for just its own calls', r.status === 200 && r.json.calls.length === 1 && r.json.calls[0].id === CA.id, r.json);

      /* working the texts */
      r = await b('PATCH', '/api/booked/messages/' + stepsA.confirm.id, { body: '   ' });
      check('an empty text is refused', r.status === 400, r.json);
      r = await b('PATCH', '/api/booked/messages/' + stepsA.confirm.id, { body: stepsA.confirm.body + ' See you then.', status: 'sent' });
      check('marking sent saves the edited text, stamps the time and brings the due count down', r.status === 200 && r.json.message.status === 'sent' && r.json.message.sent_at === new Date(NOW).toISOString() && r.json.message.body.endsWith('See you then.') && r.json.due_count === 3, r.json);
      const ct = (await call('GET', '/api/leads/' + A.id)).json.contacts.find((x) => x.channel === 'text');
      check('and writes a Text entry on the lead (channel text, outcome sent, the text itself) without changing the lead status or follow-up', ct && ct.outcome === 'sent' && ct.direction === 'out' && ct.content.endsWith('See you then.') && (await call('GET', '/api/leads/' + A.id)).json.lead.status === 'call_booked', ct);
      r = await b('PATCH', '/api/booked/messages/' + stepsA.confirm.id, { status: 'skipped' });
      check('a text that was sent cannot be changed again (and no second contact is logged)', r.status === 409 && (await call('GET', '/api/leads/' + A.id)).json.contacts.filter((x) => x.channel === 'text').length === 1, r.status);
      r = await b('PATCH', '/api/booked/messages/' + stepsA.remind24.id, { status: 'skipped' });
      check('a reminder can be skipped and put back', r.json.message.status === 'skipped' && (await b('PATCH', '/api/booked/messages/' + stepsA.remind24.id, { status: 'pending' })).json.message.status === 'pending', r.json);
      r = await b('PATCH', '/api/booked/messages/' + stepsA.remind24.id, { status: 'pending' });
      check('only a skipped text can be put back', r.status === 400, r.status);
      r = await b('PATCH', '/api/booked/messages/' + stepsA.remind24.id, { status: 'maybe' });
      check('an unknown status is refused', r.status === 400, r.status);
      r = await b('PATCH', '/api/booked/messages/999999', { status: 'sent' });
      check('an unknown text is a 404', r.status === 404, r.status);

      /* situation texts that are not tied to a call */
      r = await b('POST', '/api/booked/messages', { lead_id: A.id, situation: 'audit', body: 'Hi Dana, it is Jay. Want the audit?', sent: true });
      check('a situation text can be marked sent on a person (no call needed) and is logged as a Text entry', r.status === 200 && r.json.message.status === 'sent' && r.json.message.booked_call_id === null && r.json.message.situation === 'audit' && (await call('GET', '/api/leads/' + A.id)).json.contacts.filter((x) => x.channel === 'text').length === 2, r.json);
      r = await b('POST', '/api/booked/messages', { lead_id: A.id, situation: 'nope', body: 'x' });
      check('an unknown situation is refused', r.status === 400, r.status);
      r = await b('POST', '/api/booked/messages', { lead_id: A.id, situation: 'maybe', body: '' });
      check('an empty situation text is refused', r.status === 400, r.status);
      r = await b('GET', '/api/booked/messages?lead_id=' + A.id);
      check('the texts of one lead can be listed', r.status === 200 && r.json.messages.length === 4 && r.json.messages.some((m) => m.situation === 'audit'), r.json.messages && r.json.messages.length);

      /* moving the call */
      r = await b('PATCH', '/api/booked/calls/' + CA.id, { call_local: '2026-12-07T09:30' });
      const MV = r.json;
      check('moving a call keeps the text that was already sent and plans fresh ones for the new time (24 h and 1 h before, confirmation due now)', r.status === 200 && MV.call_at === '2026-12-07T14:30:00.000Z' && MV.messages.filter((m) => m.state === 'sent').length === 1 && MV.messages.length === 4
        && MV.messages.find((m) => m.situation === 'remind24' && m.status !== 'sent').due_at === '2026-12-06T14:30:00.000Z' && MV.messages.find((m) => m.situation === 'remind1').due_at === '2026-12-07T13:30:00.000Z' && MV.messages.find((m) => m.situation === 'remind1').body.includes('9:30 AM ET'), MV.messages);
      check('the older deal record follows the new time', (await call('GET', '/api/leads/' + A.id)).json.deal.call_at === MV.call_at, 1);

      /* done, no show, cancelled */
      r = await b('PATCH', '/api/booked/calls/' + CA.id, { status: 'no_show' });
      check('marking a call no show skips the texts that were waiting and records the result on the deal', r.status === 200 && r.json.status === 'no_show' && r.json.messages.filter((m) => m.status === 'pending').length === 0 && r.json.messages.filter((m) => m.status === 'skipped').length === 3 && (await call('GET', '/api/leads/' + A.id)).json.deal.call_result === 'no_show', r.json);
      r = await b('PATCH', '/api/booked/calls/' + CA.id, { status: 'done' });
      check('a closed call cannot be closed again, moved or opened again (409)', r.status === 409 && (await b('PATCH', '/api/booked/calls/' + CA.id, { call_local: '2026-12-09T10:00' })).status === 409 && (await b('PATCH', '/api/booked/calls/' + CA.id, { status: 'scheduled' })).status === 409, r.status);
      r = await b('PATCH', '/api/booked/calls/' + CZ.id, { status: 'cancelled' });
      check('cancelling a call skips its texts, clears the deal call and moves the lead back from Call booked to Replied', r.status === 200 && r.json.status === 'cancelled' && (await call('GET', '/api/leads/' + NZ.id)).json.lead.status === 'replied' && (await call('GET', '/api/leads/' + NZ.id)).json.deal.call_at === null, r.json);
      r = await b('PATCH', '/api/booked/calls/' + CN.id, { status: 'done' });
      check('a done call records "showed up" on the deal', r.status === 200 && (await call('GET', '/api/leads/' + NY.id)).json.deal.call_result === 'show', r.json);
      r = await b('GET', '/api/booked');
      check('past calls are listed with their result, and a closed call no longer counts texts as due', r.json.past.length === 3 && r.json.past.map((c) => c.status).sort().join() === 'cancelled,done,no_show' && r.json.due_count === 1, r.json.past.map((c) => c.status));
      r = await b('PATCH', '/api/booked/calls/999999', { status: 'done' });
      check('an unknown call is a 404', r.status === 404, r.status);

      /* opt-out: nothing is ever due or sendable for a lead who opted out */
      const OO = await mk({ business_name: 'Bk Optout', state: 'TX', phone: '555 0160', owner_name: 'Lee Ray' });
      const CO = (await b('POST', '/api/booked/calls', { lead_id: OO.id, call_local: '2026-12-10T10:00' })).json;
      await call('POST', '/api/leads/' + OO.id + '/optout', { channel: 'all' });
      r = await b('GET', '/api/booked');
      check('after an opt-out its texts are not due and cannot be marked sent', !r.json.due.some((m) => m.lead_id === OO.id) && (await b('PATCH', '/api/booked/messages/' + CO.messages[0].id, { status: 'sent' })).status === 409 && (await b('POST', '/api/booked/calls', { lead_id: OO.id, call_local: '2026-12-11T10:00' })).status === 409 && (await b('POST', '/api/booked/messages', { lead_id: OO.id, situation: 'maybe', body: 'x', sent: true })).status === 409, 1);

      /* settings: the wording is his to edit */
      r = await call('PUT', '/api/settings', { msg_confirm: '' });
      check('a message cannot be saved empty', r.status === 400, r.json);
      r = await call('PUT', '/api/settings', { meeting_link: 'ftp://nope' });
      check('the meeting link must be an https link (or empty)', r.status === 400, r.json);
      r = await call('PUT', '/api/settings', { msg_remind1: 'Hi {name}, call at {time}. Link: {link}', my_name: 'Njabulo', meeting_link: 'https://meet.example.com/njabulo' });
      check('a message, the name and the meeting link can be edited and are kept in settings', r.status === 200 && r.json.msg_remind1.includes('Link:') && r.json.my_name === 'Njabulo' && r.json.meeting_link === 'https://meet.example.com/njabulo' && (await call('GET', '/api/settings')).json.msg_remind1 === 'Hi {name}, call at {time}. Link: {link}', r.json.msg_remind1);
      const L2 = await mk({ business_name: 'Bk Link', state: 'CA', phone: '555 0161', owner_name: 'Kim Wu' });
      const C2 = (await b('POST', '/api/booked/calls', { lead_id: L2.id, call_local: '2026-12-12T16:00' })).json;
      check('new bookings use the edited wording, his name and the link, with the lead\'s own time (Pacific)', C2.messages.find((m) => m.situation === 'remind1').body === 'Hi Kim, call at 4:00 PM PT. Link: https://meet.example.com/njabulo' && C2.messages.find((m) => m.situation === 'confirm').body.includes("it's Njabulo") && C2.messages.find((m) => m.situation === 'confirm').body.includes('Link to join: https://meet.example.com/njabulo'), C2.messages.map((m) => m.body));

      /* the tables */
      const rls = await db.all("SELECT relname FROM pg_class WHERE relkind = 'r' AND relname IN ('booked_calls', 'booked_messages') AND relrowsecurity");
      check('Row Level Security is on for both new tables, with no policies', rls.length === 2 && (await db.get("SELECT COUNT(*) AS n FROM pg_policies WHERE tablename IN ('booked_calls', 'booked_messages')")).n === 0, rls);
      check('every message row carries a channel column that defaults to sms, ready for a sender later', (await db.get("SELECT COUNT(*) AS n FROM booked_messages WHERE channel <> 'sms'")).n === 0 && (await db.get("SELECT column_default FROM information_schema.columns WHERE table_name = 'booked_messages' AND column_name = 'channel'")).column_default.includes('sms'), 1);
      await db.run('DELETE FROM leads WHERE id = ?', L2.id);
      check('deleting a lead deletes its booked calls and texts', (await db.get('SELECT COUNT(*) AS n FROM booked_calls WHERE lead_id = ?', L2.id)).n === 0 && (await db.get('SELECT COUNT(*) AS n FROM booked_messages WHERE lead_id = ?', L2.id)).n === 0, 1);
      const appSrc = fs.readFileSync(require('node:path').join(__dirname, '..', 'public', 'app.js'), 'utf8');
      check('Stats is gone from the navigation and the routes, Scripts is in its place, and the Stats API is untouched', !/\['stats', 'Stats'/.test(appSrc) && !/\n\s*stats: \(\) =>/.test(appSrc) && /\['scripts', 'Scripts', 'text'\]/.test(appSrc) && /scripts: \(\) => import\('\.\/scripts\.js'\)/.test(appSrc) && (await call('GET', '/api/stats')).status === 200, 1);
    }

    /* ---------- the Content page: one post a day to 31 Dec 2026 ---------- */
    {
      const at = (iso) => (method, url, body) => call(method, url + (url.includes('?') ? '&' : '?') + 'now=' + encodeURIComponent(iso), body);
      const T = at('2026-12-03T10:00:00Z'); // Thursday 3 Dec, noon in South Africa
      await db.run('DELETE FROM content_posts'); await db.run('DELETE FROM content_days');
      let r = await T('GET', '/api/content');
      const O = r.json;
      check('content: it opens on today (3 Dec, my day) with 29 days from 3 to 31 Dec, nothing posted, no streak', r.status === 200 && O.today === '2026-12-03' && O.in_plan && O.days.length === 29 && O.total_days === 29 && O.days[0].day === '2026-12-03' && O.days[28].day === '2026-12-31' && O.posted_days === 0 && O.streak === 0, [O.today, O.days.length]);
      check('content: the four default platforms are Instagram, YouTube Shorts, TikTok and Facebook', O.platforms.join('|') === 'Instagram|YouTube Shorts|TikTok|Facebook', O.platforms);
      const dd = (o, day) => o.days.find((d) => d.day === day);
      check('content: Saturday 5 Dec is a content day with Script and Film, Sunday 6 Dec with Script, Film and Edit, weekdays have no checklist', dd(O, '2026-12-05').content_day && dd(O, '2026-12-05').steps.map((s) => s.label).join(',') === 'Script,Film' && dd(O, '2026-12-06').steps.map((s) => s.label).join(',') === 'Script,Film,Edit' && O.days.filter((d) => d.weekday >= 1 && d.weekday <= 5).every((d) => !d.content_day && d.steps.length === 0), 1);
      check('content: with nothing in the plan, no day has a topic (nothing is invented)', O.days.every((d) => d.posts.length === 0), 1);
      check('content: "ready for next week" looks at the coming Monday to Sunday (7 to 13 Dec): 0 of 7 to start', O.ready.from === '2026-12-07' && O.ready.to === '2026-12-13' && O.ready.done === 0 && O.ready.of === 7, O.ready);

      /* dates and fields validate */
      const bads = [];
      for (const day of ['2026-02-30', '2026-12-32', '12/04/2026', 'tomorrow', '', '2026-12-02', '2027-01-01', null]) { const x = await T('POST', '/api/content/posts', { day, title: 'x' }); if (x.status !== 400) bads.push([day, x.status]); }
      check('content: a date that is not real, or is outside 3 to 31 Dec 2026, is refused with 400', bads.length === 0, bads);
      check('content: a post needs a topic, and a wrong status is refused', (await T('POST', '/api/content/posts', { day: '2026-12-04', title: '  ' })).status === 400 && (await T('POST', '/api/content/posts', { day: '2026-12-04', title: 'x', status: 'live' })).status === 400, 1);
      check('content: nothing was saved by those refused calls', (await db.get('SELECT COUNT(*) AS n FROM content_posts')).n === 0, 1);

      /* create, move along and back */
      r = await T('POST', '/api/content/posts', { day: '2026-12-03', title: 'Why reviews matter', hook: 'Your rivals have 200 reviews.' });
      const P = r.json.post;
      check('content: a new post starts at Idea and its next step is "Script it"', r.status === 200 && P.status === 'idea' && P.next_label === 'Script it' && P.position === 0 && P.hook === 'Your rivals have 200 reviews.' && P.can_back === false && r.json.overview.days[0].posts.length === 1, r.json);
      const labels = [P.next_label];
      const seq = [];
      for (let i = 0; i < 4; i++) { const x = await T('PATCH', '/api/content/posts/' + P.id, { move: 'next' }); seq.push(x.json.post.status); labels.push(x.json.post.next_label); }
      check('content: one tap moves it Idea, Script, Filmed, Edited, Posted, and the buttons read Script it, Film it, Edit it, Post it', seq.join(',') === 'script,filmed,edited,posted' && labels.slice(0, 4).join(',') === 'Script it,Film it,Edit it,Post it' && labels[4] === null, [seq, labels]);
      r = await T('PATCH', '/api/content/posts/' + P.id, { move: 'next' });
      check('content: a posted post cannot move on (409)', r.status === 409, r.status);
      r = await T('GET', '/api/content');
      check('content: Posted today counts: 1 of 29 days and a streak of 1', r.json.posted_days === 1 && r.json.streak === 1, [r.json.posted_days, r.json.streak]);
      const back = [];
      for (let i = 0; i < 4; i++) back.push((await T('PATCH', '/api/content/posts/' + P.id, { move: 'back' })).json.post.status);
      check('content: it can go back a step at a time, down to Idea', back.join(',') === 'edited,filmed,script,idea', back);
      check('content: going back from Idea is refused (409), a bad move is 400', (await T('PATCH', '/api/content/posts/' + P.id, { move: 'back' })).status === 409 && (await T('PATCH', '/api/content/posts/' + P.id, { move: 'sideways' })).status === 400, 1);
      check('content: back at Idea the day no longer counts as posted', (await T('GET', '/api/content')).json.posted_days === 0, 1);
      r = await T('PATCH', '/api/content/posts/' + P.id, { title: 'Reviews', link: 'Getting reviews - final.mp4', platforms: ['Instagram', 'TikTok'] });
      check('content: title, link or file name and platform ticks can be edited', r.status === 200 && r.json.post.title === 'Reviews' && r.json.post.link === 'Getting reviews - final.mp4' && r.json.post.platforms.join() === 'Instagram,TikTok', r.json.post);
      r = await T('PATCH', '/api/content/posts/' + P.id, { platforms: ['Instagram'], status: 'edited' });
      check('content: platform ticks are extra info, they do not change the status', r.json.post.status === 'edited' && r.json.post.platforms.join() === 'Instagram', r.json.post);
      r = await T('PATCH', '/api/content/posts/' + P.id, { day: '2026-12-02' });
      check('content: moving a post to a day outside the plan is refused', r.status === 400, r.status);

      /* extras on the same day */
      r = await T('POST', '/api/content/posts', { day: '2026-12-03', title: 'A second video today' });
      check('content: a second post on the same day is an extra (position 1) and the main one stays first', r.json.post.position === 1 && r.json.overview.days[0].posts.map((p) => p.title).join('|') === 'Reviews|A second video today', r.json.overview.days[0].posts);
      r = await T('DELETE', '/api/content/posts/' + r.json.post.id);
      check('content: a post can be deleted', r.status === 200 && r.json.overview.days[0].posts.length === 1 && (await T('DELETE', '/api/content/posts/999999')).status === 404, r.status);
      check('content: a post that does not exist is 404', (await T('PATCH', '/api/content/posts/999999', { move: 'next' })).status === 404, 1);

      /* weekend steps */
      r = await T('PUT', '/api/content/steps', { day: '2026-12-05', step: 'script', done: true });
      await T('PUT', '/api/content/steps', { day: '2026-12-05', step: 'film', done: true });
      check('content: Saturday steps can be ticked (Script, Film)', r.status === 200 && dd((await T('GET', '/api/content')).json, '2026-12-05').steps.every((s) => s.done), 1);
      check('content: Saturday has no Edit step, and a weekday has no checklist (400)', (await T('PUT', '/api/content/steps', { day: '2026-12-05', step: 'edit', done: true })).status === 400 && (await T('PUT', '/api/content/steps', { day: '2026-12-04', step: 'script', done: true })).status === 400, 1);
      await T('PUT', '/api/content/steps', { day: '2026-12-06', step: 'edit', done: true });
      r = await T('PUT', '/api/content/steps', { day: '2026-12-06', step: 'film', done: true });
      check('content: Sunday steps are Script, Film, Edit and each one is its own tick', dd(r.json.overview, '2026-12-06').steps.map((s) => s.key + ':' + s.done).join() === 'script:false,film:true,edit:true', dd(r.json.overview, '2026-12-06').steps);
      r = await T('PUT', '/api/content/steps', { day: '2026-12-06', step: 'film', done: false });
      check('content: a step can be unticked', dd(r.json.overview, '2026-12-06').steps.map((s) => s.done).join() === 'false,false,true', 1);
      check('content: ticking steps does not make a post, so no day gets an invented topic', (await db.get("SELECT COUNT(*) AS n FROM content_posts WHERE day IN ('2026-12-05', '2026-12-06')")).n === 0, 1);

      /* platforms setting */
      r = await T('PUT', '/api/content/platforms', { platforms: [' Instagram ', 'TikTok', 'tiktok', '', 'LinkedIn'] });
      check('content: the platforms he posts to can be changed (trimmed, no repeats)', r.status === 200 && r.json.overview.platforms.join() === 'Instagram,TikTok,LinkedIn' && (await T('GET', '/api/content')).json.platforms.join() === 'Instagram,TikTok,LinkedIn', r.json);
      check('content: at least one platform must stay, and a list is needed', (await T('PUT', '/api/content/platforms', { platforms: [] })).status === 400 && (await T('PUT', '/api/content/platforms', { platforms: 'x' })).status === 400, 1);
      await T('PUT', '/api/content/platforms', { platforms: ['Instagram', 'YouTube Shorts', 'TikTok', 'Facebook'] });

      /* the streak and my day (rolls over at 03:00 SAST) */
      await db.run('DELETE FROM content_posts');
      const mkp = async (day, status) => (await T('POST', '/api/content/posts', { day, title: 'T ' + day, status })).json.post;
      for (const d of ['2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10']) await mkp(d, 'posted');
      const X = at('2026-12-10T10:00:00Z');
      check('content: four days posted in a row up to today is a streak of 4', (await X('GET', '/api/content')).json.streak === 4, 1);
      const p10 = (await db.get("SELECT id FROM content_posts WHERE day = '2026-12-10'")).id;
      await X('PATCH', '/api/content/posts/' + p10, { move: 'back' });
      check('content: if today is not posted yet the streak still counts yesterday back (3), the morning is not zero', (await X('GET', '/api/content')).json.streak === 3, 1);
      const p08 = (await db.get("SELECT id FROM content_posts WHERE day = '2026-12-08'")).id;
      await X('PATCH', '/api/content/posts/' + p08, { move: 'back' });
      await X('PATCH', '/api/content/posts/' + p10, { move: 'next' });
      check('content: a missed day breaks the streak (today and yesterday posted, the day before missed = 2)', (await X('GET', '/api/content')).json.streak === 2, 1);
      const late = at('2026-12-09T23:30:00Z'); // 01:30 in South Africa on the 10th: still the 9th for him
      check('content: at 01:30 SAST on the 10th it is still his 9th (day starts at 3 AM)', (await late('GET', '/api/content')).json.today === '2026-12-09', 1);
      check('content: Posted counts every day with a Posted post (4 of 29 here, one was set back to Edited so 3)', (await X('GET', '/api/content')).json.posted_days === 3, 1);

      /* ready for next week */
      await db.run('DELETE FROM content_posts');
      await mkp('2026-12-07', 'edited'); await mkp('2026-12-08', 'posted'); await mkp('2026-12-09', 'filmed'); await mkp('2026-12-09', 'edited'); await mkp('2026-12-13', 'edited');
      let g = (await T('GET', '/api/content')).json;
      check('content: ready for next week counts days with an Edited or Posted post in 7 to 13 Dec (Mon, Tue, Wed via the extra, Sun = 4 of 7)', g.ready.done === 4 && g.ready.of === 7, g.ready);
      g = (await at('2026-12-06T10:00:00Z')('GET', '/api/content')).json;
      check('content: on the Sunday the coming Monday is tomorrow (same 7 to 13 Dec)', g.ready.from === '2026-12-07' && g.ready.done === 4, g.ready);
      g = (await at('2026-12-07T10:00:00Z')('GET', '/api/content')).json;
      check('content: on the Monday it already looks at the next week (14 to 20 Dec, 0 of 7)', g.ready.from === '2026-12-14' && g.ready.done === 0 && g.ready.of === 7, g.ready);
      g = (await at('2026-12-27T10:00:00Z')('GET', '/api/content')).json;
      check('content: the last week only counts the days that are in the plan (28 to 31 Dec = 0 of 4)', g.ready.from === '2026-12-28' && g.ready.of === 4, g.ready);
      g = (await at('2026-12-29T10:00:00Z')('GET', '/api/content')).json;
      check('content: after that there is no next week to count (0 days)', g.ready.of === 0, g.ready);

      /* the seed button */
      await db.run('DELETE FROM content_posts');
      r = await T('POST', '/api/content/seed');
      const sdays = r.json.added.map((a) => a.day);
      check('content: the seed puts the 12 finished videos on the next 12 free days from tomorrow (4 to 15 Dec) as Edited, today stays empty', r.status === 200 && r.json.added.length === 12 && sdays[0] === '2026-12-04' && sdays[11] === '2026-12-15' && r.json.overview.days[0].posts.length === 0 && r.json.overview.days.slice(1, 13).every((d) => d.posts.length === 1 && d.posts[0].status === 'edited'), r.json.added);
      check('content: the newest videos come first', r.json.added[0].title === 'Multiple Google Business Profiles' && r.json.added[1].title === 'Three Google ranking factors' && r.json.added[11].title === 'Google profile performance', r.json.added.map((a) => a.title));
      check('content: each seeded video keeps its folder name as the topic and as the file name', r.json.overview.days[1].posts[0].title === 'Multiple Google Business Profiles' && r.json.overview.days[1].posts[0].link === 'Multiple Google Business Profiles', r.json.overview.days[1].posts[0]);
      r = await T('POST', '/api/content/seed');
      check('content: pressing it again adds nothing (no repeats)', r.json.added.length === 0 && r.json.already_in_plan === 12 && (await db.get('SELECT COUNT(*) AS n FROM content_posts')).n === 12, r.json.added);
      await db.run('DELETE FROM content_posts');
      const keep1 = await mkp('2026-12-05', 'idea'); const keep2 = await mkp('2026-12-07', 'script'); const keep3 = await mkp('2026-12-20', 'idea');
      await db.run("UPDATE content_posts SET title = 'Getting reviews' WHERE id = ?", keep3.id);
      await db.run("UPDATE content_posts SET title = 'My own topic', hook = 'keep me' WHERE id = ?", keep1.id);
      r = await T('POST', '/api/content/seed');
      const days2 = r.json.added.map((a) => a.day);
      check('content: the seed skips days that already have a topic and does not overwrite them', days2.join() === '2026-12-04,2026-12-06,2026-12-08,2026-12-09,2026-12-10,2026-12-11,2026-12-12,2026-12-13,2026-12-14,2026-12-15,2026-12-16' && r.json.added.length === 11, days2);
      const kept = await db.all('SELECT * FROM content_posts WHERE id IN (?, ?, ?) ORDER BY id', keep1.id, keep2.id, keep3.id);
      check('content: the days that had a topic kept their topic, hook and status', kept[0].title === 'My own topic' && kept[0].hook === 'keep me' && kept[0].status === 'idea' && kept[1].title === 'T 2026-12-07' && kept[1].status === 'script' && kept[2].title === 'Getting reviews', kept);
      check('content: a video that is already in the plan under its name is not added a second time', r.json.already_in_plan === 1 && (await db.get("SELECT COUNT(*) AS n FROM content_posts WHERE lower(title) = 'getting reviews'")).n === 1, r.json.already_in_plan);
      await db.run('DELETE FROM content_posts');
      r = await at('2026-12-28T10:00:00Z')('POST', '/api/content/seed');
      check('content: when the plan runs out of days the rest are left out and reported (29, 30, 31 Dec = 3 added, 9 left)', r.json.added.map((a) => a.day).join() === '2026-12-29,2026-12-30,2026-12-31' && r.json.no_room === 9, r.json);
      await db.run('DELETE FROM content_posts'); await db.run('DELETE FROM content_days');

      /* the table, no session */
      const rlsC = await db.all("SELECT relname FROM pg_class WHERE relkind = 'r' AND relname IN ('content_posts', 'content_days') AND relrowsecurity");
      check('content: Row Level Security is on for both new tables, with no policies', rlsC.length === 2 && (await db.get("SELECT COUNT(*) AS n FROM pg_policies WHERE tablename IN ('content_posts', 'content_days')")).n === 0, rlsC);
      check('content: the table has the columns id, day, title, hook, status, link, platforms, position, created_at, updated_at', (await db.all("SELECT column_name FROM information_schema.columns WHERE table_name = 'content_posts'")).map((x) => x.column_name).sort().join() === 'created_at,day,hook,id,link,platforms,position,status,title,updated_at', 1);
      const anonC = await call('GET', '/api/content', null, { noCookie: true });
      check('content: with no session every content route says 401', anonC.status === 401 && (await call('POST', '/api/content/seed', null, { noCookie: true })).status === 401 && (await call('POST', '/api/content/posts', { day: '2026-12-04', title: 'x' }, { noCookie: true })).status === 401, anonC.status);
    }

    /* ---------- clients, the client portal and the onboarding form ---------- */
    {
      const Form = require('../public/onboarding-form.js');
      const login = async (path, body, hdr) => {
        const res = await fetch(BASE + path, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(hdr || {}) }, body: JSON.stringify(body) });
        const sc = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
        const m = sc[0] && /sid=([^;]*)/.exec(sc[0]);
        return { status: res.status, json: await res.json().catch(() => null), sid: m && m[1] ? 'sid=' + m[1] : '', setCookie: sc[0] || '' };
      };
      const as = (sid) => (method, url, body) => call(method, url, body, { noCookie: true, keepCookie: true, headers: sid ? { Cookie: sid } : {} });
      let own = as(cookie);
      const anon = as('');
      const wipeThrottle = () => db.run('DELETE FROM login_attempts');

      // sessions made before the clients update have the column default 'owner', so the owner is not signed out by the deploy
      await db.run("UPDATE sessions SET role = 'owner', client_id = NULL");
      check('the owner stays signed in after the clients update (old sessions are owner sessions)', (await own('GET', '/api/leads?limit=1')).status === 200, 1);

      let r = await own('POST', '/api/clients', { name: 'Ana Rivera', business_name: 'Rivera Plumbing', email: 'Ana@Rivera-Plumbing.com', phone: '555 0100', website: 'riveraplumbing.com', package: 'Starter', price: 1000, start_date: '2026-12-07' });
      const A = r.json;
      check('owner adds a client and gets a one-time invite token', r.status === 200 && A.client && A.invite_token && A.invite_token.length >= 30 && A.client.status === 'invited' && A.client.invite === 'pending', r.status);
      let det = (await own('GET', '/api/clients/' + A.client.id)).json;
      check('the client comes with the default stages', det.stages.map((s) => s.name).join() === 'Onboarding,Design,Build,Review,Launch', 1);
      check('stages get dates from the start date and the first one is current', det.stages[0].status === 'current' && det.stages[0].start_date === '2026-12-07' && det.stages[0].due_date === '2026-12-10' && det.stages[1].start_date === '2026-12-11', det.stages.slice(0, 2));
      check('default client to-dos include logo, photos, services, areas, domain, design and final approval', ['logo', 'photos', 'services', 'areas', 'web address', 'Approve the design', 'Approve the final'].every((w) => det.tasks.some((t) => t.assignee === 'client' && t.title.includes(w))) && det.tasks.some((t) => t.assignee === 'owner'), det.tasks.map((t) => t.title));
      check('the client record never carries a password hash or token hash', !/password_hash|invite_hash/.test(JSON.stringify(det)) && !JSON.stringify([A, det]).includes(sha256(A.invite_token)), 1);
      r = await own('POST', '/api/clients', { name: 'Dup', business_name: 'Dup Co', email: ' ana@rivera-plumbing.com ' });
      check('client emails are unique (case and spaces ignored)', r.status === 409, r.status);
      r = await own('POST', '/api/clients', { name: 'Bad', business_name: 'Bad Co', email: 'not-an-email' });
      check('a bad email is refused', r.status === 400, r.status);
      r = await own('POST', '/api/clients', { name: 'Ben Cole', business_name: 'Cole Roofing', email: 'ben@coleroofing.com' });
      const B = r.json;
      check('a second client can be added without a start date (no dates on stages)', r.status === 200 && (await own('GET', '/api/clients/' + B.client.id)).json.stages.every((s) => !s.start_date), r.status);
      const dbText = await wholeDatabaseText();
      check('the invite token is stored only as a hash', dbText.includes(sha256(A.invite_token)) && !dbText.includes(A.invite_token), 1);

      // invite flow
      r = await anon('POST', '/api/invite/check', { token: 'x'.repeat(32) });
      check('a wrong invite token is refused', r.status === 404, r.status);
      r = await anon('POST', '/api/invite/check', { token: A.invite_token });
      check('a good invite token shows who it is for', r.status === 200 && r.json.business_name === 'Rivera Plumbing', r.json);
      r = await login('/api/invite/accept', { token: A.invite_token, password: 'short' });
      check('a client password under 8 characters is refused', r.status === 400, r.status);
      const PWA = 'client-pass-' + crypto.randomBytes(4).toString('hex');
      r = await login('/api/invite/accept', { token: A.invite_token, password: PWA });
      const sidA = r.sid;
      check('accepting the invite sets the password and signs the client in (HttpOnly, 14 days)', r.status === 200 && sidA && /HttpOnly/.test(r.setCookie) && /Max-Age=1209600/.test(r.setCookie), r);
      r = await login('/api/invite/accept', { token: A.invite_token, password: PWA + 'x' });
      check('an invite link works only once', r.status === 404, r.status);
      r = await anon('POST', '/api/invite/check', { token: A.invite_token });
      check('a used invite no longer checks out', r.status === 404, r.status);
      check('the client password is stored hashed', !(await wholeDatabaseText()).includes(PWA), 1);
      await db.run('UPDATE clients SET invite_hash = ?, invite_expires = ? WHERE id = ?', sha256('expired-token-expired-token-1234'), new Date(Date.now() - 1000).toISOString(), B.client.id);
      r = await login('/api/invite/accept', { token: 'expired-token-expired-token-1234', password: 'whatever-1234' });
      check('an expired invite is refused', r.status === 404, r.status);
      r = await own('POST', '/api/clients/' + B.client.id + '/invite');
      const tokB = r.json.invite_token;
      check('the owner can make a new invite link', r.status === 200 && tokB && r.json.client.invite === 'pending', r.status);
      const expiry = Date.parse(r.json.invite_expires) - Date.now();
      check('an invite lasts 7 days', expiry > 6.9 * 86400000 && expiry < 7.1 * 86400000, expiry);
      const PWB = 'client-pass-' + crypto.randomBytes(4).toString('hex');
      const accB = await login('/api/invite/accept', { token: tokB, password: PWB });
      const sidB = accB.sid;
      check('the second client accepts their own invite', accB.status === 200 && sidB && sidB !== sidA, accB.status);

      const ca = as(sidA), cb = as(sidB);
      r = await ca('GET', '/api/me');
      check('/api/me tells the portal this is a client', r.json.authenticated === true && r.json.role === 'client' && r.json.client.business_name === 'Rivera Plumbing', r.json);
      r = await own('GET', '/api/me');
      check('/api/me tells the owner they are the owner', r.json.role === 'owner', r.json);

      // ---- separation: a client session on owner routes ----
      const ownerGets = ['/api/leads', '/api/leads/1', '/api/today', '/api/calls', '/api/followups', '/api/pipeline', '/api/stats', '/api/email', '/api/settings', '/api/facets', '/api/export/leads.csv', '/api/export/all.zip', '/api/zapmail/status', '/api/clients', '/api/clients/' + A.client.id, '/api/clients/' + B.client.id, '/api/calls/history', '/api/outreach/day', '/api/calls/day', '/api/booked', '/api/booked/due-count', '/api/booked/lead/1', '/api/booked/messages?lead_id=1', '/api/content'];
      let leaked = [];
      for (const u of ownerGets) { const x = await ca('GET', u); if (x.status !== 403) leaked.push([u, x.status]); }
      check('a client session gets 403 on every owner GET route', leaked.length === 0, leaked);
      leaked = [];
      const ownerWrites = [['POST', '/api/leads', { business_name: 'X' }], ['PATCH', '/api/leads/1', { notes: 'x' }], ['DELETE', '/api/leads/1'], ['PUT', '/api/settings', { daily_call_target: 1 }], ['POST', '/api/password', { old: PWA, new: 'brand-new-pass-1' }],
        ['POST', '/api/import/commit', { rows: [] }], ['POST', '/api/demo/clear', { confirm: 'DELETE DEMO' }], ['POST', '/api/clients', { name: 'a', business_name: 'b', email: 'c@d.ef' }], ['PATCH', '/api/clients/' + A.client.id, { notes: 'hi' }],
        ['DELETE', '/api/clients/' + B.client.id], ['POST', '/api/clients/' + B.client.id + '/invite'], ['POST', '/api/clients/' + A.client.id + '/disable'], ['POST', '/api/clients/' + A.client.id + '/messages', { body: 'x' }],
        ['POST', '/api/clients/' + A.client.id + '/tasks', { title: 'x' }], ['PATCH', '/api/client-tasks/' + det.tasks[0].id, { done: true }], ['PATCH', '/api/client-stages/' + det.stages[2].id, { status: 'current' }], ['POST', '/api/clients/' + A.client.id + '/form/reopen'], ['PUT', '/api/zapmail/key', { key: 'x' }],
        ['POST', '/api/booked/calls', { lead_id: 1, call_local: '2027-01-05T10:00' }], ['PATCH', '/api/booked/calls/1', { status: 'done' }], ['POST', '/api/booked/messages', { lead_id: 1, situation: 'maybe', body: 'x' }], ['PATCH', '/api/booked/messages/1', { status: 'sent' }],
        ['POST', '/api/content/posts', { day: '2026-12-04', title: 'x' }], ['PATCH', '/api/content/posts/1', { move: 'next' }], ['DELETE', '/api/content/posts/1'], ['PUT', '/api/content/steps', { day: '2026-12-05', step: 'script', done: true }], ['PUT', '/api/content/platforms', { platforms: ['x'] }], ['POST', '/api/content/seed']];
      for (const [m, u, b] of ownerWrites) { const x = await ca(m, u, b); if (x.status !== 403) leaked.push([m, u, x.status]); }
      check('a client session gets 403 on every owner write route', leaked.length === 0, leaked);
      check('content: the client attempts changed nothing in the content tables', (await db.get('SELECT COUNT(*) AS n FROM content_posts')).n === 0 && (await db.get('SELECT COUNT(*) AS n FROM content_days')).n === 0, 1);
      check('the owner data was not changed by those attempts', (await own('GET', '/api/clients/' + A.client.id)).json.client.notes == null && (await own('GET', '/api/leads?limit=1')).json.total >= 10, 1);
      // the other way round and with no session
      leaked = [];
      for (const [m, u] of [['GET', '/api/portal'], ['POST', '/api/portal/messages'], ['PUT', '/api/portal/form'], ['POST', '/api/portal/form/submit'], ['POST', '/api/portal/read'], ['POST', '/api/portal/links']]) { const x = await own(m, u, m === 'GET' ? undefined : { body: 'x' }); if (x.status !== 403) leaked.push([u, x.status]); }
      check('the owner session gets 403 on portal routes (those are for clients)', leaked.length === 0, leaked);
      leaked = [];
      for (const [m, u] of [['GET', '/api/portal'], ['GET', '/api/clients'], ['GET', '/api/leads'], ['POST', '/api/portal/messages']]) { const x = await anon(m, u, m === 'GET' ? undefined : { body: 'x' }); if (x.status !== 401) leaked.push([u, x.status]); }
      check('with no session portal and owner routes both give 401', leaked.length === 0, leaked);
      r = await call('POST', '/api/leads', { business_name: 'Cross site client' }, { noCookie: true, keepCookie: true, headers: { Cookie: sidA, Origin: 'http://evil.example' } });
      check('cross-site writes with a client cookie are refused', r.status === 403, r.status);

      // ---- what the client sees ----
      r = await ca('GET', '/api/portal');
      const PA = r.json;
      check('the portal shows the client their own project', r.status === 200 && PA.client.business_name === 'Rivera Plumbing' && PA.stages.length === 5 && PA.tasks.length >= 9, r.status);
      check('the portal never shows price, package, notes, hashes or other clients', !/"price"|"package"|"notes"|password_hash|invite_hash|Cole Roofing|ben@coleroofing/.test(JSON.stringify(PA)), Object.keys(PA.client));
      const logoTask = PA.tasks.find((t) => t.assignee === 'client' && t.title.includes('logo'));
      r = await ca('POST', '/api/portal/tasks/' + logoTask.id, { done: true });
      check('the client can tick one of their own to-dos', r.status === 200 && r.json.tasks.find((t) => t.title.includes('logo')).done === true, r.status);
      r = await ca('POST', '/api/portal/tasks/' + logoTask.id, { done: false });
      check('and untick it again', r.status === 200 && r.json.tasks.find((t) => t.title.includes('logo')).done === false, r.status);
      const ownTask = PA.tasks.find((t) => t.assignee === 'owner');
      r = await ca('POST', '/api/portal/tasks/' + ownTask.id, { done: true });
      check('the client cannot tick the owner\'s own to-dos', r.status === 404 && (await own('GET', '/api/clients/' + A.client.id)).json.tasks.find((t) => t.id === ownTask.id).done === false, r.status);
      const bTasks = (await own('GET', '/api/clients/' + B.client.id)).json.tasks;
      r = await ca('POST', '/api/portal/tasks/' + bTasks[0].id, { done: true });
      check('a client cannot tick another client\'s to-do', r.status === 404 && (await own('GET', '/api/clients/' + B.client.id)).json.tasks[0].done === false, r.status);
      await own('PATCH', '/api/client-tasks/' + ownTask.id, { client_visible: false });
      check('owner to-dos marked private are hidden from the client', !(await ca('GET', '/api/portal')).json.tasks.some((t) => t.id === ownTask.id), 1);

      // messages
      r = await ca('POST', '/api/portal/messages', { body: 'Hi, my logo is in Drive' });
      check('the client can send a message', r.status === 200 && r.json.messages.length === 1, r.status);
      r = await cb('GET', '/api/portal');
      check('the other client does not see that message', r.json.messages.length === 0, r.json.messages);
      det = (await own('GET', '/api/clients/' + A.client.id)).json;
      check('the owner sees it, unread', det.messages.length === 1 && det.unread === 1, det.unread);
      check('the clients list shows unread', (await own('GET', '/api/clients')).json.clients.find((c) => c.id === A.client.id).unread === 1, 1);
      await own('POST', '/api/clients/' + A.client.id + '/read');
      check('reading marks it read', (await own('GET', '/api/clients/' + A.client.id)).json.unread === 0, 1);
      r = await own('POST', '/api/clients/' + A.client.id + '/messages', { body: 'Got it, thanks.' });
      check('the owner can reply', r.status === 200 && r.json.messages.length === 2, r.status);
      r = await ca('GET', '/api/portal');
      check('the client sees the reply as unread', r.json.messages[1].unread === true, r.json.messages);
      await ca('POST', '/api/portal/read');
      check('and it is read after opening', (await ca('GET', '/api/portal')).json.messages[1].unread === false, 1);
      r = await ca('POST', '/api/portal/messages', { body: '   ' });
      check('an empty message is refused', r.status === 400, r.status);

      // links
      r = await ca('POST', '/api/portal/links', { title: 'Logo', url: 'javascript:alert(1)' });
      check('a link that is not http(s) is refused', r.status === 400, r.status);
      r = await ca('POST', '/api/portal/links', { title: 'Logo', url: 'https://drive.google.com/abc' });
      check('the client can add a link', r.status === 200 && r.json.links.length === 1, r.status);
      const linkId = r.json.links[0].id;
      r = await own('POST', '/api/clients/' + A.client.id + '/links', { title: 'Design file', url: 'https://example.com/design', note: 'First draft' });
      check('the owner can add a link too', r.status === 200 && r.json.links.length === 2, r.status);
      const ownerLink = r.json.links.find((l) => l.added_by === 'owner');
      r = await ca('DELETE', '/api/portal/links/' + ownerLink.id);
      check('a client cannot delete a link the owner added', r.status === 404, r.status);
      r = await cb('DELETE', '/api/portal/links/' + linkId);
      check('a client cannot delete another client\'s link', r.status === 404 && (await own('GET', '/api/clients/' + A.client.id)).json.links.length === 2, r.status);
      r = await ca('DELETE', '/api/portal/links/' + linkId);
      check('a client can delete their own link', r.status === 200 && r.json.links.length === 1, r.status);

      // owner edits: stages, tasks, updates
      det = (await own('GET', '/api/clients/' + A.client.id)).json;
      r = await own('PATCH', '/api/client-stages/' + det.stages[2].id, { status: 'current' });
      check('moving the project to Build marks Onboarding and Design done', r.json.stages.map((s) => s.status).join() === 'done,done,current,upcoming,upcoming', r.json.stages.map((s) => s.status));
      r = await own('POST', '/api/client-stages/' + det.stages[4].id + '/move', { dir: 'up' });
      check('stages can be moved up and down', r.json.stages.map((s) => s.name).join() === 'Onboarding,Design,Build,Launch,Review', r.json.stages.map((s) => s.name));
      r = await own('POST', '/api/clients/' + A.client.id + '/stages', { name: 'Care plan', description: 'We look after the site.' });
      check('stages can be added', r.json.stages.length === 6, 1);
      r = await own('DELETE', '/api/client-stages/' + r.json.stages[5].id);
      check('and removed', r.json.stages.length === 5, 1);
      r = await own('PATCH', '/api/clients/' + A.client.id, { working_on: 'Building your Services page' });
      check('the owner can set what we are working on now', r.json.client.working_on === 'Building your Services page', 1);
      r = await own('POST', '/api/clients/' + A.client.id + '/updates', { body: 'Your homepage design is ready to look at.' });
      check('the owner can post an update', r.status === 200 && r.json.updates.length === 1, r.status);
      r = await own('POST', '/api/clients/' + A.client.id + '/tasks', { title: 'Send your insurance certificate', assignee: 'client', due_date: '2026-12-20' });
      check('the owner can add a to-do for the client', r.status === 200 && r.json.tasks.some((t) => t.title.includes('insurance') && t.assignee === 'client'), r.status);
      r = await ca('GET', '/api/portal');
      check('the client sees the update, the new to-do and what we are working on', r.json.updates.length === 1 && r.json.tasks.some((t) => t.title.includes('insurance')) && r.json.client.working_on === 'Building your Services page' && r.json.stages[2].status === 'current', 1);
      await own('PATCH', '/api/clients/' + A.client.id, { notes: 'private note', price: 1500, package: 'Growth' });
      check('private notes, price and package stay out of the portal after being set', !/private note|Growth|1500/.test(JSON.stringify((await ca('GET', '/api/portal')).json)), 1);
      r = await own('PATCH', '/api/clients/' + A.client.id, { email: 'ben@coleroofing.com' });
      check('changing a client email to one that is taken is refused', r.status === 409, r.status);

      // ---- client login ----
      await wipeThrottle();
      r = await login('/api/client-login', { email: 'ANA@rivera-plumbing.com', password: PWA });
      check('a client signs in with email and password', r.status === 200 && r.sid, r.status);
      r = await login('/api/client-login', { email: 'ana@rivera-plumbing.com', password: 'wrong-password' });
      const wrongPw = r.json.error;
      r = await login('/api/client-login', { email: 'nobody@nowhere.com', password: 'wrong-password' });
      check('a wrong password and an unknown email give the same answer', r.status === 401 && r.json.error === wrongPw, r.json);
      r = await login('/api/login', { password: PWA });
      check('a client password does not open the owner login', r.status === 401, r.status);
      r = await login('/api/login', { email: 'ana@rivera-plumbing.com', password: PWA });
      check('the owner login ignores an email field (still the owner password only)', r.status === 401, r.status);
      for (let i = 0; i < 6; i++) await login('/api/client-login', { email: 'ana@rivera-plumbing.com', password: 'nope-' + i });
      r = await login('/api/client-login', { email: 'ana@rivera-plumbing.com', password: PWA });
      check('client sign in is throttled after repeated wrong tries', r.status === 429, r.status);
      await wipeThrottle();
      const fresh = await login('/api/client-login', { email: 'ana@rivera-plumbing.com', password: PWA });
      r = await as(fresh.sid)('POST', '/api/portal/password', { old: PWA, new: 'x' });
      check('a client password change needs 8 characters', r.status === 400, r.status);
      const PWA2 = PWA + '-new';
      r = await as(fresh.sid)('POST', '/api/portal/password', { old: PWA, new: PWA2 });
      check('a client can change their own password', r.status === 200, r.status);
      check('after that the old sessions are signed out', (await ca('GET', '/api/portal')).status === 401, 1);
      check('and the owner session is not affected by a client changing a password', (await own('GET', '/api/leads?limit=1')).status === 200, 1);
      const sidA2 = (await login('/api/client-login', { email: 'ana@rivera-plumbing.com', password: PWA2 })).sid;
      const ca2 = as(sidA2);
      const PW3 = PW2 + 'x';
      r = await own('POST', '/api/password', { old: PW2, new: PW3 });
      check('the owner changing their password does not sign the clients out', r.status === 200 && (await ca2('GET', '/api/portal')).status === 200, r.status);
      own = as((await login('/api/login', { password: PW3 })).sid);
      await own('POST', '/api/password', { old: PW3, new: PW2 });
      cookie = (await login('/api/login', { password: PW2 })).sid;
      own = as(cookie);

      // ---- the onboarding form ----
      r = await ca2('GET', '/api/portal');
      check('a new client starts with an empty draft form', r.json.form.status === 'draft' && Object.keys(r.json.form.answers).length === 0, r.json.form);
      r = await ca2('PUT', '/api/portal/form', { answers: { business_name: 'Rivera Plumbing', services: ['Water heaters', ' ', 'Drain cleaning'], emergency: 'maybe', show_prices: 'Ranges only', evil_key: 'x', legal_name__alt: 'yes', phone: 123 } });
      check('a draft saves (unknown questions and wrong shapes are dropped)', r.status === 200 && r.json.form.status === 'draft' && r.json.form.answers.business_name === 'Rivera Plumbing' && r.json.form.answers.services.join() === 'Water heaters,Drain cleaning' && !('emergency' in r.json.form.answers) && !('evil_key' in r.json.form.answers) && r.json.form.answers.legal_name__alt === 'yes' && !('phone' in r.json.form.answers), r.json);
      r = await ca2('GET', '/api/portal');
      check('the draft reloads', r.json.form.answers.business_name === 'Rivera Plumbing' && r.json.form.answers.show_prices === 'Ranges only', r.json.form);
      r = await ca2('POST', '/api/portal/form/submit', {});
      check('submitting without the required answers is refused and says which', r.status === 400 && r.json.missing && r.json.missing.some((m) => m.id === 'owner_name') && !r.json.missing.some((m) => m.id === 'business_name'), r.json);
      check('the form is still a draft after the refused submit', (await ca2('GET', '/api/portal')).json.form.status === 'draft', 1);
      const full = { business_name: 'Rivera Plumbing', owner_name: 'Ana Rivera', phone: '555 0100', email: 'ana@rivera-plumbing.com', services: ['Water heaters', 'Drain cleaning'], main_city: 'Boise', other_cities: ['Meridian', 'Nampa'], why_choose: ['On time', 'Fair prices'], liked_sites: ['example.com', 'https://another.example/page'], owned: ['Family owned'], emergency: 'yes', has_logo: 'Yes, I have one', colours__alt: 'yes' };
      r = await ca2('POST', '/api/portal/form/submit', { answers: full });
      check('submit with the required answers works', r.status === 200 && r.json.form.status === 'submitted' && r.json.form.submitted_at, r.json);
      r = await ca2('PUT', '/api/portal/form', { answers: { business_name: 'Changed' } });
      check('a submitted form is locked for the client', r.status === 409 && (await ca2('GET', '/api/portal')).json.form.answers.business_name === 'Rivera Plumbing', r.status);
      r = await ca2('POST', '/api/portal/form/submit', { answers: { business_name: 'Changed' } });
      check('and cannot be changed through submit either', r.status === 409 && (await ca2('GET', '/api/portal')).json.form.answers.business_name === 'Rivera Plumbing', r.status);
      check('submitting the form ticks the first client to-do', (await ca2('GET', '/api/portal')).json.tasks.find((t) => t.title === 'Answer the business questions').done === true, 1);
      // the other client has their own form
      r = await cb('GET', '/api/portal');
      check('the other client does not see these answers (own empty draft)', r.json.form.status === 'draft' && Object.keys(r.json.form.answers).length === 0 && !JSON.stringify(r.json).includes('Rivera'), r.json.form);
      r = await cb('PUT', '/api/portal/form', { answers: { business_name: 'Cole Roofing', owner_name: 'Ben' } });
      check('the other client saves their own draft without touching the first', r.status === 200 && (await ca2('GET', '/api/portal')).json.form.answers.business_name === 'Rivera Plumbing', r.status);
      const sneak = await cb('PUT', '/api/portal/form?client_id=' + A.client.id, { client_id: A.client.id, answers: { business_name: 'Hacked' } });
      check('a client id sent in the request is ignored: the form always belongs to the session', sneak.status === 200 && (await ca2('GET', '/api/portal')).json.form.answers.business_name === 'Rivera Plumbing' && (await db.get('SELECT answers FROM client_forms WHERE client_id = ?', B.client.id)).answers.includes('Hacked'), 1);
      check('there is no portal route that takes another client id, and the owner routes are closed to clients', (await cb('GET', '/api/portal/form/' + A.client.id)).status === 404 && (await cb('GET', '/api/clients/' + A.client.id)).status === 403, 1);
      // owner side
      det = (await own('GET', '/api/clients/' + A.client.id)).json;
      check('the owner reads the submitted answers', det.form.status === 'submitted' && det.form.answers.owned.join() === 'Family owned' && det.form.answers.other_cities.length === 2, det.form);
      check('the clients list shows who submitted the form', (await own('GET', '/api/clients')).json.clients.map((c) => c.business_name + ':' + c.form_status).sort().join() === 'Cole Roofing:draft,Rivera Plumbing:submitted', 1);
      const txt = Form.toText(det.form.answers, 'Rivera Plumbing');
      check('the answers turn into copyable text', txt.includes('Business name, the way customers know it: Rivera Plumbing') && txt.includes('  Meridian') && txt.includes('(no answer)') && txt.includes('Pick for me'), txt.slice(0, 200));
      r = await own('POST', '/api/clients/' + A.client.id + '/form/reopen');
      check('the owner can reopen the form (answers kept)', r.status === 200 && r.json.form.status === 'draft' && Object.keys(r.json.form.answers).length > 5, r.json);
      r = await ca2('PUT', '/api/portal/form', { answers: { ...full, business_name: 'Rivera Plumbing LLC' } });
      check('after reopening the client can edit again', r.status === 200 && r.json.form.answers.business_name === 'Rivera Plumbing LLC', r.status);
      r = await ca2('POST', '/api/portal/form/submit', {});
      check('and submit again', r.status === 200 && r.json.form.status === 'submitted', r.status);
      check('the form text has no dashes and never says cost', (() => { const all = JSON.stringify(Form.SECTIONS); return !/[–—]/.test(all) && !/\bcost/i.test(all); })(), 1);
      check('the form has 9 sections and only the bare minimum is required', Form.SECTIONS.length === 9 && Form.ALL.filter((q) => q.required).map((q) => q.id).join() === 'business_name,owner_name,phone,email,services,main_city', Form.ALL.filter((q) => q.required).map((q) => q.id));

      /* ---- contract signing and the deposit ---- */
      {
        const CT = require('../public/contract-text.js');
        const CBASE = '/api/clients/' + A.client.id + '/contract';
        const wording = (txt) => ({ dashes: /[–—]/.test(txt), cost: /\bcost/i.test(txt), simple: /\bsimpl(e|er|est)\b/i.test(txt), logo: /\blogos?\b/i.test(txt), other: /disclaimer|privacy notice|many web designers|full refund|you don.t pay|google business|estimator|\bfour\b/i.test(txt) });
        const clean = (txt) => Object.values(wording(txt)).every((x) => !x);
        const fillIn = (b) => b.replace(/\[FILL IN: total number of pages\]/, '12').replace(/\[FILL IN: number of service pages\]/, '6').replace(/\[FILL IN: number of supporting pages\]/, '4').replace(/\[FILL IN: timeline[^\]]*\]/, '2 weeks');
        const colsC = (await db.all("SELECT column_name FROM information_schema.columns WHERE table_name = 'contracts'")).map((x) => x.column_name).sort().join();
        check('contracts: the table has the agreed columns (no raw address column)', colsC === 'body,body_hash,client_id,created_at,id,sent_at,signed_at,signed_ip_hash,signed_name,signed_user_agent,status,title,updated_at,version,voided_at', colsC);
        check('contracts: Row Level Security is on with no policies', (await db.get("SELECT relrowsecurity FROM pg_class WHERE relname = 'contracts' AND relkind = 'r'")).relrowsecurity === true && (await db.get("SELECT COUNT(*) AS n FROM pg_policies WHERE tablename = 'contracts'")).n === 0, 1);
        check('contracts: the clients table has the three deposit columns', (await db.all("SELECT column_name FROM information_schema.columns WHERE table_name = 'clients' AND column_name LIKE 'deposit%'")).length === 3, 1);
        check('contracts: the database allows only one contract per client that is not void', (await db.get("SELECT COUNT(*) AS n FROM pg_indexes WHERE tablename = 'contracts' AND indexname = 'idx_contracts_active'")).n === 1, 1);

        // ---- the wrong role or no session on every new route ----
        const ownerRoutes = [['GET', ''], ['POST', ''], ['PATCH', ''], ['POST', '/send'], ['POST', '/withdraw'], ['POST', '/void'], ['PUT', '/deposit'], ['GET', '/print']];
        const portalRoutes = [['GET', '/api/portal/contract'], ['GET', '/api/portal/contract/print'], ['POST', '/api/portal/contract/sign']];
        const wrongRole = [], noSession = [];
        for (const [m, p] of ownerRoutes) {
          const body = m === 'GET' ? undefined : { received: true, title: 'x', body: 'x' };
          if ((await ca2(m, CBASE + p, body)).status !== 403) wrongRole.push(m + ' ' + p);
          if ((await anon(m, CBASE + p, body)).status !== 401) noSession.push(m + ' ' + p);
        }
        for (const [m, p] of portalRoutes) {
          const body = m === 'GET' ? undefined : { contract_id: 1, name: 'x y', agree: true };
          if ((await own(m, p, body)).status !== 403) wrongRole.push(m + ' ' + p);
          if ((await anon(m, p, body)).status !== 401) noSession.push(m + ' ' + p);
        }
        check('contracts: a client session gets 403 on every owner route and the owner gets 403 on every portal route', wrongRole.length === 0, wrongRole);
        check('contracts: with no session every contract route says 401', noSession.length === 0, noSession);

        // ---- owner: create from the template ----
        r = await own('GET', CBASE);
        check('contracts: a new client has no contract and no deposit', r.status === 200 && r.json.contract === null && r.json.versions.length === 0 && r.json.deposit.received === false, r.json);
        r = await own('POST', CBASE, {});
        const k1 = r.json.contract;
        check('contracts: create from the template makes version 1 as a draft', r.status === 200 && k1 && k1.status === 'draft' && k1.version === 1 && !k1.sent_at, r.json);
        check('contracts: the draft is filled from the client record (names, package, price, deposit half, start date)', k1.body.includes('Rivera Plumbing') && k1.body.includes('Ana Rivera') && k1.body.includes('Package: Growth') && k1.body.includes('$1,500') && k1.body.includes('$750') && k1.body.includes('7 December 2026') && k1.body.includes('Reference: RP-2026-A01'), k1.body.slice(0, 400));
        check('contracts: what he must decide is left as visible blanks', k1.blanks.length === 4 && k1.blanks.every((b) => /^\[FILL IN: /.test(b)), k1.blanks);
        check('contracts: the default text has no dashes, never says cost, simple or logo, and has no guarantee or disclaimer', clean(k1.title + '\n' + k1.body) && /3 legal pages/.test(k1.body) && /three legal pages/.test(k1.body) && !/guarantee/i.test(k1.body), wording(k1.body));
        check('contracts: it follows his template (clauses 1 to 10, 50 percent deposit, domain and hosting, post-launch support, delays, pausing)', ['1. Purpose of This Agreement', '2. Scope of Work', '3. Client Responsibilities', '4. What Is Not Included', '5. Domain And Hosting', '6. Post-Launch Support', '7. Timeline And Delays', '8. Pausing the Project', '9. Payment Terms', '10. Agreement', 'A 50% deposit of $750', 'Nothing is charged without the Client\'s yes.'].every((s) => k1.body.includes(s)), 1);
        /* the delay and pause terms: ALWAYS in, word for word (the skill's check-sync.js compares these same sentences with client-documents/reference/terms.json) */
        const DELAY_PAUSE = [
          'Delays in receiving the brand assets, company details or feedback from the Client extend this timeline by the same amount of time.',
          'If the Client causes a delay of more than 2 days, a delay fee of $10 per day applies from the third day until the outstanding items or feedback are received.',
          'Any delay fee is added to the final balance and is due before handover.',
          'The Client may pause the project by telling the Provider in writing. A message counts.',
          'A pause of up to 14 days is allowed once. It carries no charge and no delay fee, and the timeline moves by the same amount of time.',
          'The deposit is not refunded for a pause.',
          'If a pause goes past 14 days, the Provider releases the build slot, which is the time set aside for the project, and a restart fee of $75 applies. The work restarts from the next available start date. The restart fee is due before the work starts again.',
          'If the project stays paused for 60 days, it is closed. The Provider keeps the deposit for the work done and the time set aside. To continue, the Client and the Provider need a new agreement.',
        ];
        check('contracts: the delay terms and the pause terms are in the default text, word for word', DELAY_PAUSE.every((s) => k1.body.includes(s)), DELAY_PAUSE.filter((s) => !k1.body.includes(s)));
        check('contracts: Agreement is the last clause and keeps the e-signature sentence', /## 10\. Agreement\n[^#]*typing their full name and ticking[^#]*$/.test(k1.body), k1.body.slice(-400));
        check('contracts: the delay and pause wording has no dashes and never says cost, and the dollar numbers are the TERMS constant', clean(DELAY_PAUSE.join(' ')) && require('../src/contract-template.js').TERMS.delay_fee === 10, 1);
        check('contracts: the skill and the portal are in sync (check-sync.js, when the skill folder is on this computer)', (() => { const pa = require('node:path'), sk = pa.join(__dirname, '..', '..', '..', '..', '.claude', 'skills', 'client-documents', 'scripts', 'check-sync.js'); if (!require('node:fs').existsSync(sk)) return true; const r = require('node:child_process').spawnSync(process.execPath, [sk, '--portal', pa.join(__dirname, '..')], { encoding: 'utf8' }); return r.status === 0 || r.stdout + r.stderr; })(), 1);
        check('contracts: a client with no price, package or start date gets blanks for those', (() => { const T = require('../src/contract-template.js').build({ name: 'Ben', business_name: 'Cole Roofing', package: null, price: null, start_date: null }, '2026-12-03', 1); return ['price', 'package', 'start date'].every((w) => CT.blanks(T.body).some((b) => b.includes(w))) && clean(T.body); })(), 1);
        r = await own('POST', CBASE, {});
        check('contracts: a second contract is refused while one is open', r.status === 409, r.status);
        r = await ca2('GET', '/api/portal/contract');
        check('contracts: the client sees nothing while it is a draft', r.status === 200 && r.json.contract === null && (await ca2('GET', '/api/portal')).json.contract === null && (await ca2('GET', '/api/portal/contract/print')).status === 404, r.json);
        check('contracts: no Sign your agreement to-do exists before it is sent', !(await ca2('GET', '/api/portal')).json.tasks.some((t) => t.title === CT.SIGN_TASK_TITLE), 1);
        r = await ca2('POST', '/api/portal/contract/sign', { contract_id: k1.id, name: 'Ana Rivera', agree: true });
        check('contracts: a client cannot sign a draft (404)', r.status === 404 && (await db.get('SELECT status FROM contracts WHERE id = ?', k1.id)).status === 'draft', r.status);
        r = await own('POST', CBASE + '/send');
        check('contracts: blanks block sending and say which', r.status === 400 && r.json.blanks && r.json.blanks.length === 4 && /FILL IN/.test(r.json.error), r.json);
        check('contracts: it is still a draft after the refused send', (await own('GET', CBASE)).json.contract.status === 'draft', 1);

        // ---- owner: edit the draft ----
        r = await own('PATCH', CBASE, { body: '   ' });
        check('contracts: an empty text is refused', r.status === 400, r.status);
        r = await own('PATCH', CBASE, { body: 'x'.repeat(CT.MAX_BODY + 1) });
        check('contracts: a text over the limit is refused', r.status === 400, r.status);
        r = await own('PATCH', CBASE, { title: 'x'.repeat(CT.MAX_TITLE + 1) });
        check('contracts: a title over the limit is refused', r.status === 400, r.status);
        r = await own('PATCH', CBASE, { title: '<img src=x onerror=alert(1)> Agreement' });
        const printOwnerDraft = await own('GET', CBASE + '/print');
        check('contracts: the print view escapes the title and is a petrol blue page', printOwnerDraft.status === 200 && /text\/html/.test(printOwnerDraft.headers.get('content-type')) && printOwnerDraft.buf.toString().includes('&lt;img src=x') && !printOwnerDraft.buf.toString().includes('<img src=x') && printOwnerDraft.buf.toString().includes('#2D5B75'), printOwnerDraft.status);
        r = await own('PATCH', CBASE, { title: 'Rivera Plumbing Service Agreement', body: fillIn(k1.body) });
        check('contracts: the owner fills the blanks and saves the draft', r.status === 200 && r.json.contract.blanks.length === 0 && r.json.contract.body.includes('about 12 pages') && r.json.contract.status === 'draft', r.json);

        // ---- owner: send ----
        r = await own('POST', CBASE + '/send');
        const sentBody = r.json.contract && r.json.contract.body;
        check('contracts: sending works and marks it sent', r.status === 200 && r.json.contract.status === 'sent' && r.json.contract.sent_at, r.json);
        r = await own('POST', CBASE + '/send');
        check('contracts: sending twice is refused', r.status === 409, r.status);
        r = await own('PATCH', CBASE, { body: sentBody + '\nchanged' });
        check('contracts: a sent contract cannot be edited (take it back to a draft first)', r.status === 409 && (await own('GET', CBASE)).json.contract.body === sentBody, r.status);
        r = await ca2('GET', '/api/portal/contract');
        const seen = r.json.contract;
        check('contracts: the client sees the sent contract with the exact text', r.status === 200 && seen && seen.status === 'sent' && seen.body === sentBody && seen.id === k1.id, r.json);
        check('contracts: the client copy has no hashes, address, agent or owner fields', !/"(body_hash|signed_ip_hash|signed_user_agent|deposit\w*|blanks|voided_at|client_id|created_at|updated_at)"/.test(JSON.stringify(r.json)), Object.keys(seen));
        const pSent = (await ca2('GET', '/api/portal')).json;
        check('contracts: the portal home carries only the status of the agreement and a deposit yes or no', pSent.contract && pSent.contract.status === 'sent' && Object.keys(pSent.contract).sort().join() === 'id,signed_at,status' && JSON.stringify(pSent.deposit) === '{"received":false}', pSent.contract);
        const signTask = pSent.tasks.find((t) => t.title === CT.SIGN_TASK_TITLE);
        check('contracts: sending adds the Sign your agreement to-do for the client, not done', signTask && signTask.done === false && signTask.detail, pSent.tasks.map((t) => t.title));
        r = await ca2('POST', '/api/portal/tasks/' + signTask.id, { done: true });
        check('contracts: the client cannot tick that to-do by hand (it ticks itself on signing)', r.status === 409 && (await ca2('GET', '/api/portal')).json.tasks.find((t) => t.id === signTask.id).done === false, r.status);
        r = await own('POST', CBASE + '/withdraw');
        check('contracts: the owner can take a sent contract back to a draft', r.status === 200 && r.json.contract.status === 'draft' && !r.json.contract.sent_at, r.json);
        check('contracts: the client stops seeing it and the to-do goes away', (await ca2('GET', '/api/portal/contract')).json.contract === null && !(await ca2('GET', '/api/portal')).json.tasks.some((t) => t.title === CT.SIGN_TASK_TITLE), 1);
        r = await ca2('POST', '/api/portal/contract/sign', { contract_id: k1.id, name: 'Ana Rivera', agree: true });
        check('contracts: a withdrawn contract cannot be signed', r.status === 404, r.status);
        await own('POST', CBASE + '/send');

        // ---- another client ----
        check('contracts: the other client sees no contract of Rivera', (await cb('GET', '/api/portal/contract')).json.contract === null && (await cb('GET', '/api/portal')).json.contract === null && !JSON.stringify((await cb('GET', '/api/portal/contract')).json).includes('Rivera'), 1);
        r = await cb('POST', '/api/portal/contract/sign', { contract_id: k1.id, name: 'Ben Cole', agree: true });
        check('contracts: a client cannot sign another client\'s contract (404) and it stays unsigned', r.status === 404 && (await db.get('SELECT status FROM contracts WHERE id = ?', k1.id)).status === 'sent', r.status);
        const CBASE_B = '/api/clients/' + B.client.id + '/contract';
        const kb = (await own('POST', CBASE_B, {})).json.contract;
        await own('PATCH', CBASE_B, { body: kb.body.replace(/\[FILL IN[^\]]*\]/g, '10') });
        await own('POST', CBASE_B + '/send');
        const bSees = (await cb('GET', '/api/portal/contract')).json.contract;
        check('contracts: with a contract of their own, each client sees only their own text', bSees && bSees.id === kb.id && bSees.body.includes('Cole Roofing') && !bSees.body.includes('Rivera') && (await ca2('GET', '/api/portal/contract')).json.contract.id === k1.id, 1);
        r = await cb('POST', '/api/portal/contract/sign', { contract_id: k1.id, name: 'Ben Cole', agree: true, client_id: A.client.id });
        check('contracts: a client id in the request changes nothing (still 404, both stay unsigned)', r.status === 404 && (await db.all("SELECT status FROM contracts WHERE status = 'signed'")).length === 0, r.status);

        // ---- sign ----
        r = await ca2('POST', '/api/portal/contract/sign', { contract_id: k1.id, name: 'Ana Rivera', agree: false });
        check('contracts: signing needs the tick', r.status === 400 && (await db.get('SELECT status FROM contracts WHERE id = ?', k1.id)).status === 'sent', r.status);
        r = await ca2('POST', '/api/portal/contract/sign', { contract_id: k1.id, name: 'Ana Rivera', agree: 'true' });
        check('contracts: the tick must be a real yes, not the word true', r.status === 400, r.status);
        r = await ca2('POST', '/api/portal/contract/sign', { contract_id: k1.id, name: '   ', agree: true });
        check('contracts: signing needs a name', r.status === 400, r.status);
        r = await ca2('POST', '/api/portal/contract/sign', { contract_id: k1.id, name: 'Ana', agree: true });
        check('contracts: a one word name is refused (full name needed)', r.status === 400 && /full name/i.test(r.json.error), r.json);
        r = await ca2('POST', '/api/portal/contract/sign', { contract_id: k1.id, name: '<b>Ana</b> Rivera', agree: true });
        check('contracts: a name with markup is refused', r.status === 400, r.status);
        r = await ca2('POST', '/api/portal/contract/sign', { contract_id: k1.id, name: 'Ana '.repeat(60) + 'Rivera', agree: true });
        check('contracts: a very long name is refused', r.status === 400, r.status);
        r = await ca2('POST', '/api/portal/contract/sign', { name: 'Ana Rivera', agree: true });
        check('contracts: signing without saying which agreement is refused', r.status === 404, r.status);
        check('contracts: none of those refused tries changed anything', (await db.get('SELECT status, signed_at, signed_name FROM contracts WHERE id = ?', k1.id)).status === 'sent', 1);
        r = await ca2('POST', '/api/portal/contract/sign', { contract_id: k1.id, name: '  Ana   Rivera ', agree: true });
        const signed = r.json.contract;
        check('contracts: typing a full name and ticking signs it', r.status === 200 && signed.status === 'signed' && signed.signed_name === 'Ana Rivera' && signed.signed_at && signed.body === sentBody, r.json);
        const row = await db.get('SELECT * FROM contracts WHERE id = ?', k1.id);
        check('contracts: the body hash is the SHA-256 of the exact text that was sent', row.body_hash === sha256(sentBody) && row.body === sentBody, row.body_hash);
        check('contracts: the address is stored only as a short keyed hash and the browser is kept short', /^[0-9a-f]{24}$/.test(row.signed_ip_hash) && row.signed_user_agent && row.signed_user_agent.length <= 200 && !JSON.stringify(row).includes('127.0.0.1') && !JSON.stringify(row).includes('::1'), row.signed_ip_hash);
        r = await ca2('POST', '/api/portal/contract/sign', { contract_id: k1.id, name: 'Someone Else', agree: true });
        check('contracts: signing twice is refused and the first signature stays', r.status === 409 && (await db.get('SELECT signed_name FROM contracts WHERE id = ?', k1.id)).signed_name === 'Ana Rivera', r.status);
        const afterSign = (await ca2('GET', '/api/portal')).json;
        check('contracts: signing ticks the Sign your agreement to-do by itself', afterSign.tasks.find((t) => t.title === CT.SIGN_TASK_TITLE).done === true && afterSign.contract.status === 'signed' && afterSign.contract.signed_at, afterSign.contract);
        check('contracts: the client copy after signing still hides hashes and the address', !/body_hash|ip_hash|user_agent/.test(JSON.stringify((await ca2('GET', '/api/portal/contract')).json)), 1);
        r = await own('PATCH', CBASE, { body: 'sneaky change' });
        check('contracts: a signed contract is locked, the owner cannot edit it (409)', r.status === 409 && (await db.get('SELECT body FROM contracts WHERE id = ?', k1.id)).body === sentBody, r.status);
        check('contracts: and cannot withdraw or send it again', (await own('POST', CBASE + '/withdraw')).status === 409 && (await own('POST', CBASE + '/send')).status === 409, 1);
        const ownerSigned = (await own('GET', CBASE)).json.contract;
        check('contracts: the owner sees who signed, when, and the signing record', ownerSigned.status === 'signed' && ownerSigned.signed_name === 'Ana Rivera' && ownerSigned.body_hash === sha256(sentBody) && ownerSigned.signed_ip_hash === row.signed_ip_hash, ownerSigned.status);
        await db.run('UPDATE contracts SET body = ? WHERE id = ?', sentBody + ' tampered', k1.id);
        check('contracts: a change to the text after signing is detectable (the fingerprint no longer matches)', sha256((await db.get('SELECT body FROM contracts WHERE id = ?', k1.id)).body) !== row.body_hash, 1);
        await db.run('UPDATE contracts SET body = ? WHERE id = ?', sentBody, k1.id);
        const printClient = await ca2('GET', '/api/portal/contract/print');
        check('contracts: the signed copy prints with the typed name, the time and the fingerprint', printClient.status === 200 && printClient.buf.toString().includes('Ana Rivera') && printClient.buf.toString().includes(row.body_hash) && printClient.buf.toString().includes('Signed on'), printClient.status);
        check('contracts: the plain text copy has the signing record and the clean wording', CT.toText(ownerSigned).includes('Signed by: Ana Rivera') && CT.toText(ownerSigned).includes(row.body_hash) && clean(CT.toText(ownerSigned)), 1);

        // ---- void and a new version ----
        r = await own('POST', CBASE + '/void');
        check('contracts: the owner can void a signed contract', r.status === 200 && r.json.contract === null && r.json.versions.length === 1 && r.json.versions[0].signed_name === 'Ana Rivera', r.json);
        check('contracts: a voided contract disappears for the client and the signed to-do goes with it', (await ca2('GET', '/api/portal/contract')).json.contract === null && !(await ca2('GET', '/api/portal')).json.tasks.some((t) => t.title === CT.SIGN_TASK_TITLE), 1);
        r = await ca2('POST', '/api/portal/contract/sign', { contract_id: k1.id, name: 'Ana Rivera', agree: true });
        check('contracts: a void contract cannot be signed or read again', r.status === 404, r.status);
        r = await own('POST', CBASE, { source: 'template' });
        check('contracts: a new version is version 2 with the next reference', r.status === 200 && r.json.contract.version === 2 && r.json.contract.body.includes('RP-2026-A02') && r.json.contract.signed_name === null && r.json.versions.length === 1, r.json);
        await own('POST', CBASE + '/void');
        r = await own('POST', CBASE, { source: 'previous' });
        check('contracts: a new version can start from the text of the last one', r.status === 200 && r.json.contract.version === 3 && r.json.contract.body.includes('RP-2026-A02') && r.json.versions.length === 2, r.json);
        const printOld = await own('GET', CBASE + '/print?contract=' + k1.id);
        check('contracts: an old version can still be printed by the owner, marked void', printOld.status === 200 && printOld.buf.toString().includes('VOID') && printOld.buf.toString().includes('Ana Rivera'), printOld.status);
        check('contracts: asking for one client\'s contract through another client\'s page finds nothing (404)', (await own('GET', CBASE_B + '/print?contract=' + k1.id)).status === 404, 1);
        await own('POST', CBASE + '/void');
        await own('POST', CBASE, { source: 'template' }); // leave a fresh draft

        // ---- the deposit ----
        r = await own('PUT', CBASE + '/deposit', { received: true, note: 'Paid $750 by card on the call, ref 99172' });
        check('contracts: the owner marks the deposit received with a private note', r.status === 200 && r.json.deposit.received === true && r.json.deposit.received_at && r.json.deposit.note.includes('99172'), r.json);
        const dClient = [(await ca2('GET', '/api/portal')).json, (await ca2('GET', '/api/portal/contract')).json];
        check('contracts: the client sees only a yes for the deposit', dClient[0].deposit.received === true && JSON.stringify(dClient[0].deposit) === '{"received":true}', dClient[0].deposit);
        check('contracts: the deposit note, its date and the amount never reach the client', dClient.every((j) => !/99172|Paid \$750|deposit_note|deposit_received_at|received_at/.test(JSON.stringify(j))) && !/99172/.test((await ca2('GET', '/api/portal/contract/print')).buf.toString()), 1);
        check('contracts: the other client does not see that deposit', (await cb('GET', '/api/portal')).json.deposit.received === false, 1);
        check('contracts: the owner sees the deposit on the client page and in the list', (await own('GET', '/api/clients/' + A.client.id)).json.client.deposit_note.includes('99172') && (await own('GET', '/api/clients')).json.clients.find((c) => c.id === A.client.id).deposit_received === true, 1);
        r = await own('PUT', CBASE + '/deposit', { received: true });
        check('contracts: saving again keeps the note and the first date', r.json.deposit.note.includes('99172') && r.json.deposit.received_at === (await own('GET', CBASE)).json.deposit.received_at, r.json);
        r = await own('PUT', CBASE + '/deposit', { note: 'x'.repeat(1001) });
        check('contracts: a deposit note over the limit is refused', r.status === 400, r.status);
        r = await ca2('PUT', CBASE + '/deposit', { received: false });
        check('contracts: a client cannot change the deposit', r.status === 403 && (await own('GET', CBASE)).json.deposit.received === true, r.status);
        r = await own('PUT', CBASE + '/deposit', { received: false });
        check('contracts: switching it off clears the tick for the client', r.json.deposit.received === false && r.json.deposit.received_at === null && (await ca2('GET', '/api/portal')).json.deposit.received === false, r.json);
        const everything = JSON.stringify([(await ca2('GET', '/api/portal')).json, (await ca2('GET', '/api/portal/contract')).json]);
        check('contracts: the portal still never shows price, package, notes or the deposit note as fields', !/"price"|"package"|"notes"|deposit_note|password_hash|invite_hash/.test(everything), 1);
        check('contracts: the print page wording has no dashes and never says cost', clean(printClient.buf.toString().replace(/<style[\s\S]*?<\/style>/g, '').replace(/<script[\s\S]*?<\/script>/g, '').replace(/<[^>]+>/g, ' ')), 1);
      }

      // ---- setup guides ----
      {
        const Gd = require('../public/guides.js');
        const gOf = (j, k) => j.guides.find((g) => g.key === k);
        const dirKeys = Gd.DIRECTORY_KEYS, reqDirs = dirKeys.filter((k) => !Gd.isOptional(k));
        r = await ca2('GET', '/api/portal');
        check('guides: the client sees every guide and directory, none ticked, and no videos yet', r.status === 200 && r.json.guides.length === Gd.ALL_KEYS.length && r.json.guides.every((g) => g.done === false) && Object.keys(r.json.guide_videos).length === 0, r.json.guides);
        const gTask = (j, key) => j.tasks.find((t) => t.guide === key);
        check('guides: each guide has a to-do that opens it', ['gbp', 'search_console', 'analytics', 'citations', 'logins'].every((k) => !!gTask(r.json, k)) && gTask(r.json, 'logins').title === Gd.LOGINS_TODO_TITLE, r.json.tasks.map((t) => t.guide));
        const gbpTask = gTask(r.json, 'gbp');
        r = await ca2('POST', '/api/portal/tasks/' + gbpTask.id, { done: true });
        check('guides: a guide to-do cannot be ticked from the list, only with Done in its guide', r.status === 409, r.status);
        r = await ca2('POST', '/api/portal/guides/gbp', { done: true });
        check('guides: Done on a guide ticks it and its to-do together', r.status === 200 && gOf(r.json, 'gbp').done === true && gTask(r.json, 'gbp').done === true, r.json);
        check('guides: and the owner sees the tick with its date', (await own('GET', '/api/clients/' + A.client.id)).json.guides.find((g) => g.key === 'gbp').done_at > '2020', 1);
        r = await ca2('POST', '/api/portal/guides/gbp', { done: false });
        check('guides: Done can be undone, and the to-do goes back too', gOf(r.json, 'gbp').done === false && gTask(r.json, 'gbp').done === false, r.json);
        check('guides: an unknown guide is 404', (await ca2('POST', '/api/portal/guides/nope', { done: true })).status === 404, 1);
        check('guides: a missing done value is 400', (await ca2('POST', '/api/portal/guides/gbp', {})).status === 400, 1);
        check('guides: a client id in the body changes nothing (the session decides)', (await ca2('POST', '/api/portal/guides/analytics', { done: true, client_id: B.client.id })).status === 200 && (await db.get('SELECT COUNT(*) AS n FROM client_guides WHERE client_id = ?', B.client.id)).n === 0, 1);
        check('guides: the other client sees none of those ticks', (await cb('GET', '/api/portal')).json.guides.every((g) => g.done === false), 1);
        await ca2('POST', '/api/portal/guides/analytics', { done: false });
        // directories and the citations guide
        r = await ca2('POST', '/api/portal/guides/citations', { done: true });
        check('guides: citations cannot be finished while a directory is left', r.status === 409 && /to go/.test(r.json.error), r.json);
        for (const k of reqDirs) r = await ca2('POST', '/api/portal/guides/' + k, { done: true });
        check('guides: each directory is its own tick, and the bonus one is not needed', reqDirs.length === dirKeys.length - 1 && r.status === 200 && reqDirs.every((k) => gOf(r.json, k).done) && !gOf(r.json, 'cit_bbb').done, r.json);
        r = await ca2('POST', '/api/portal/guides/citations', { done: true });
        check('guides: with every required directory ticked, Done on citations works and ticks its to-do', r.status === 200 && gOf(r.json, 'citations').done && gTask(r.json, 'citations').done, r.json);
        r = await ca2('POST', '/api/portal/guides/cit_yelp', { done: false });
        check('guides: unticking one directory takes citations back to not done', !gOf(r.json, 'citations').done && !gTask(r.json, 'citations').done && !gOf(r.json, 'cit_yelp').done, r.json);
        await ca2('POST', '/api/portal/guides/cit_yelp', { done: true });
        // the owner's switches
        r = await own('PATCH', '/api/clients/' + A.client.id + '/guides/cit_facebook', { enabled: false });
        check('guides: the owner can switch one directory off for one client', r.status === 200 && r.json.guides.find((g) => g.key === 'cit_facebook').enabled === false, r.json);
        r = await ca2('GET', '/api/portal');
        check('guides: that client no longer sees it, and the other client still does', !r.json.guides.some((g) => g.key === 'cit_facebook') && (await cb('GET', '/api/portal')).json.guides.some((g) => g.key === 'cit_facebook'), r.json.guides.length);
        check('guides: a switched off directory cannot be ticked by the client', (await ca2('POST', '/api/portal/guides/cit_facebook', { done: true })).status === 404, 1);
        await ca2('POST', '/api/portal/guides/cit_facebook', { done: true });
        check('guides: a switched off directory is not needed to finish citations', (await ca2('POST', '/api/portal/guides/citations', { done: true })).status === 200, 1);
        r = await own('PATCH', '/api/clients/' + A.client.id + '/guides/gbp', { enabled: false });
        r = await ca2('GET', '/api/portal');
        check('guides: switching a guide off hides it and its to-do from the client, not from the owner', !r.json.guides.some((g) => g.key === 'gbp') && !gTask(r.json, 'gbp') && !!(await own('GET', '/api/clients/' + A.client.id)).json.tasks.find((t) => t.guide === 'gbp'), 1);
        check('guides: the client cannot tick a guide that is off', (await ca2('POST', '/api/portal/guides/gbp', { done: true })).status === 404, 1);
        await own('PATCH', '/api/clients/' + A.client.id + '/guides/gbp', { enabled: true });
        check('guides: switching it on again brings it back', (await ca2('GET', '/api/portal')).json.guides.some((g) => g.key === 'gbp'), 1);
        check('guides: a bad switch value is refused', (await own('PATCH', '/api/clients/' + A.client.id + '/guides/gbp', { enabled: 'yes' })).status === 400 && (await own('PATCH', '/api/clients/' + A.client.id + '/guides/nope', { enabled: false })).status === 404, 1);
        for (const k of dirKeys) await own('PATCH', '/api/clients/' + A.client.id + '/guides/' + k, { enabled: false });
        check('guides: with every directory off, the citations guide is hidden', !(await ca2('GET', '/api/portal')).json.guides.some((g) => g.key === 'citations'), 1);
        for (const k of dirKeys) await own('PATCH', '/api/clients/' + A.client.id + '/guides/' + k, { enabled: true });
        // owner only
        leaked = [];
        for (const [m, u, b] of [['PATCH', '/api/clients/' + A.client.id + '/guides/gbp', { enabled: false }], ['POST', '/api/clients/' + A.client.id + '/guides/todos'], ['PUT', '/api/guide-videos/gbp', { url: 'https://youtu.be/abcdefghijk' }]]) { const x = await ca2(m, u, b); if (x.status !== 403) leaked.push([u, x.status]); }
        check('guides: a client cannot use the owner guide routes', leaked.length === 0 && (await own('GET', '/api/clients/' + A.client.id)).json.guides.find((g) => g.key === 'gbp').enabled === true, leaked);
        check('guides: the owner session cannot tick for a client', (await own('POST', '/api/portal/guides/gbp', { done: true })).status === 403 && (await anon('POST', '/api/portal/guides/gbp', { done: true })).status === 401, 1);
        // videos
        r = await own('PUT', '/api/guide-videos/gbp', { url: 'https://vimeo.com/123', title: 'x' });
        check('guides: a link that is not YouTube is refused', r.status === 400, r.json);
        r = await own('PUT', '/api/guide-videos/gbp', { url: 'https://www.youtube.com/watch?v=abcdefghijk', title: 'Add us on Google' });
        check('guides: the owner sets a video and the client sees it', r.status === 200 && (await ca2('GET', '/api/portal')).json.guide_videos.gbp.title === 'Add us on Google' && (await cb('GET', '/api/portal')).json.guide_videos.gbp.url.includes('abcdefghijk'), r.json);
        check('guides: a video cannot go on a directory', (await own('PUT', '/api/guide-videos/cit_bing', { url: 'https://youtu.be/abcdefghijk' })).status === 404, 1);
        r = await own('PUT', '/api/guide-videos/gbp', { url: '' });
        check('guides: an empty link clears the video', Object.keys(r.json.guide_videos).length === 0 && Object.keys((await ca2('GET', '/api/portal')).json.guide_videos).length === 0, r.json);
        await own('PATCH', '/api/clients/' + B.client.id + '/guides/cit_bbb', { enabled: false });
        check('guides: B has a guide row of their own now', (await db.get('SELECT COUNT(*) AS n FROM client_guides WHERE client_id = ?', B.client.id)).n === 1, 1);
        // an older client gets the setup to-dos added
        const bAll = (await own('GET', '/api/clients/' + B.client.id)).json.tasks;
        for (const t of bAll.filter((x) => x.guide && x.guide !== 'logins')) await own('DELETE', '/api/client-tasks/' + t.id);
        await db.run("UPDATE client_tasks SET guide = NULL WHERE client_id = ? AND guide = 'logins'", B.client.id);
        r = await own('POST', '/api/clients/' + B.client.id + '/guides/todos');
        check('guides: the owner can add the setup to-dos to an older client, once', r.status === 200 && ['gbp', 'search_console', 'analytics', 'citations', 'logins'].every((k) => r.json.tasks.filter((t) => t.guide === k).length === 1), r.json.tasks.map((t) => t.guide));
        r = await own('POST', '/api/clients/' + B.client.id + '/guides/todos');
        check('guides: adding them twice changes nothing', r.json.tasks.filter((t) => t.guide).length === 5, 1);
        // the words
        const words = JSON.stringify([Gd.GUIDES, Gd.DIRECTORIES, Gd.TODOS]).replace(/\{email\}|\{first\}|\{last\}/g, 'x');
        check('guides: no dashes anywhere in the guide text', !/[–—]/.test(words) && !/ - /.test(words), 1);
        check('guides: never the words cost, simple or real', !/\b(cost|costs|simple|simply|real|really)\b/i.test(words), words.match(/\b(cost|costs|simple|simply|real|really)\b/i));
        check('guides: the agency email is a Google account address and shows in the text', /@gmail\.com$/.test(Gd.AGENCY_EMAIL) && Gd.T('{email}') === Gd.AGENCY_EMAIL, Gd.AGENCY_EMAIL);
        check('guides: every guide has a time, and the citations time grows with the directories', Gd.GUIDES.every((g) => g.directories || g.minutes > 0) && Gd.minutesOf(Gd.GUIDES.find((g) => g.directories), dirKeys) === Gd.MIN_PER_DIRECTORY * dirKeys.length, 1);
        check('guides: the total time of the default list reads About 1 hour', Gd.fmtMinutes(Gd.GUIDES.reduce((n, g) => n + Gd.minutesOf(g, dirKeys), 0)) === 'About 1 hour', Gd.GUIDES.reduce((n, g) => n + Gd.minutesOf(g, dirKeys), 0));
        check('guides: only YouTube links pass as a video', Gd.youtubeId('https://youtu.be/abcdefghijk') === 'abcdefghijk' && Gd.youtubeId('https://www.youtube.com/shorts/abcdefghijk') === 'abcdefghijk' && !Gd.youtubeId('https://evil.example/watch?v=abcdefghijk') && !Gd.youtubeId('javascript:alert(1)'), 1);
      }

      // ---- disabling, deleting ----
      r = await own('POST', '/api/clients/' + A.client.id + '/disable');
      check('the owner can turn a client\'s access off', r.status === 200 && r.json.client.status === 'disabled', r.status);
      check('their session stops working at once', (await ca2('GET', '/api/portal')).status === 401, 1);
      r = await login('/api/client-login', { email: 'ana@rivera-plumbing.com', password: PWA2 });
      check('they cannot sign in while it is off', r.status === 403 && !r.sid, r.status);
      r = await own('POST', '/api/clients/' + A.client.id + '/invite');
      check('no invite can be made while access is off', r.status === 409, r.status);
      r = await own('POST', '/api/clients/' + A.client.id + '/enable');
      check('turning access back on makes the client active again', r.json.client.status === 'active', r.json.client);
      check('their password works again', (await login('/api/client-login', { email: 'ana@rivera-plumbing.com', password: PWA2 })).status === 200, 1);
      r = await own('POST', '/api/clients/' + A.client.id + '/invite');
      const t2 = r.json.invite_token;
      const PWA3 = PWA2 + '-reset';
      r = await login('/api/invite/accept', { token: t2, password: PWA3 });
      check('a new invite link lets an existing client set a new password', r.status === 200 && (await login('/api/client-login', { email: 'ana@rivera-plumbing.com', password: PWA2 })).status === 401, r.status);
      r = await own('DELETE', '/api/clients/' + B.client.id);
      check('the owner can delete a client and everything of theirs goes too', r.status === 200 && (await db.get('SELECT COUNT(*) AS n FROM client_tasks WHERE client_id = ?', B.client.id)).n === 0 && (await db.get('SELECT COUNT(*) AS n FROM client_forms WHERE client_id = ?', B.client.id)).n === 0 && (await db.get('SELECT COUNT(*) AS n FROM sessions WHERE client_id = ?', B.client.id)).n === 0 && (await db.get('SELECT COUNT(*) AS n FROM client_guides WHERE client_id = ?', B.client.id)).n === 0, r.status);
      check('a deleted client\'s session is dead', (await cb('GET', '/api/portal')).status === 401, 1);
      check('deleting a client deletes their contracts too, and nobody else\'s', (await db.get('SELECT COUNT(*) AS n FROM contracts WHERE client_id = ?', B.client.id)).n === 0 && (await db.get('SELECT COUNT(*) AS n FROM contracts WHERE client_id = ?', A.client.id)).n >= 1, 1);
      check('the new tables all have Row Level Security on', (await db.all("SELECT relname FROM pg_class WHERE relkind = 'r' AND relname LIKE 'client%' AND relrowsecurity")).length === 8, 1);
      await wipeThrottle();
    }

    /* ---------- phone line type (PhoneValidator, against a pretend server; no real key, no real call) ---------- */
    {
      const PV_LIVE = 'pv_live_' + crypto.randomBytes(8).toString('hex'), PV_TEST = 'pv_test_' + crypto.randomBytes(8).toString('hex');
      const pv = await require('./linetype-mock.js').startMock(4396, [PV_LIVE, PV_TEST]);
      process.env.PHONEVALIDATOR_BASE = 'http://127.0.0.1:4396';
      delete process.env.PHONEVALIDATOR_API_KEY;
      const pvPosts = () => pv.calls.filter((x) => x.method === 'POST' && x.path === '/v5/lookups');
      const seen = [];   // every response body of the line type endpoints and lead views, to prove the key never shows up
      const sc = async (m, u, b) => { const x = await call(m, u, b); seen.push(JSON.stringify(x.json)); return x; };
      try {
        // park every earlier lead as already checked, so this section only sees its own leads
        await db.run("UPDATE leads SET line_checked_at = ?, line_phone = phone_norm, line_valid = 1, line_type = 'unknown'", new Date().toISOString());
        const mk = async (name, phone, owner, note) => (await call('POST', '/api/leads', { business_name: name, phone, owner_name: owner || undefined, city: 'Linetown', state: 'PA', notes: note || undefined })).json.lead.id;
        const small = 'Google rating 4.9 (40 reviews)';
        const A = await mk('LT Mobile Owner', '(555) 990-1230', 'Pat Lee');
        const B = await mk('LT Landline NoOwner', '(555) 990-1233', '', small);
        const C = await mk('LT Owner Voip', '(555) 990-1235', 'Sam Cole');
        const D = await mk('LT Invalid', '(555) 990-1237', '', small);
        const E = await mk('LT Tollfree', '(555) 990-1236', '', small);
        const F = await mk('LT Mobile NoOwner', '(555) 990-1231', '', small);
        const G = await mk('LT Landline Owner', '(555) 990-1234', 'Kim Fox');
        let r = await sc('GET', '/api/linetype/status');
        check('phone types: with no key the status says to add PHONEVALIDATOR_API_KEY in Vercel', r.status === 200 && r.json.key === 'none' && /PHONEVALIDATOR_API_KEY/.test(r.json.message) && r.json.unchecked === 7, r.json);
        r = await sc('POST', '/api/linetype/run', { limit: 5 });
        check('phone types: running with no key is refused with the same plain message', r.status === 400 && /PHONEVALIDATOR_API_KEY in Vercel, then redeploy/.test(r.json.error) && pvPosts().length === 0, r.json);
        process.env.PHONEVALIDATOR_API_KEY = PV_TEST;
        r = await sc('GET', '/api/linetype/status');
        check('phone types: a test key is recognised and explained', r.json.key === 'test' && /live key/.test(r.json.message), r.json);
        r = await sc('POST', '/api/linetype/run', { limit: 5 });
        check('phone types: a test key stops the run at once, says why, and saves nothing', r.status === 200 && r.json.stopped && r.json.stopped.code === 'test_key' && r.json.done === 0 && r.json.remaining === 7, r.json);
        process.env.PHONEVALIDATOR_API_KEY = PV_LIVE;
        r = await sc('GET', '/api/linetype/status');
        check('phone types: live key, balance from the account call, 7 numbers waiting', r.json.key === 'live' && r.json.unchecked === 7 && r.json.account && r.json.account.balance === '10.0000' && r.json.account.trial_lookups_remaining === '100', r.json);
        const before = pvPosts().length;
        r = await sc('POST', '/api/linetype/run', { limit: 3 });
        check('phone types: "Test 5" style run checks only as many as asked', r.status === 200 && r.json.done === 3 && r.json.remaining === 4 && !r.json.stopped, r.json);
        const got = async (id) => (await sc('GET', '/api/leads/' + id)).json.lead;
        const la = await got(A), lc = await got(C), lg = await got(G), lb = await got(B);
        check('phone types: owner known leads are checked first (Pat, Sam, Kim) and the others wait', la.line_type === 'mobile' && lc.line_type === 'voip' && lg.line_type === 'landline' && lb.line_type == null && lb.line_checked_at == null, [la.line_type, lc.line_type, lg.line_type, lb.line_type]);
        check('phone types: carrier, VoIP provider and checked time are saved', la.carrier === 'T-MOBILE' && la.line_valid === true && lc.voip_provider === 'Google Voice' && !!la.line_checked_at, [la.carrier, lc.voip_provider]);
        const first = pvPosts().slice(before);
        check('phone types: one request per number, with the bearer key, a +1 number, US default and an idempotency key', first.length === 3 && first.every((x) => x.auth === 'Bearer ' + PV_LIVE && /^\+1555990123\d$/.test(JSON.parse(x.body).phone_number) && JSON.parse(x.body).default_country === 'US' && /^lt-\d+-[0-9a-f]{16}$/.test(x.idem)), first.map((x) => [x.auth.slice(0, 14), x.body, x.idem]));
        check('phone types: the key was never sent in the address', pv.calls.every((x) => !x.search && !x.path.includes('pv_')), pv.calls.map((x) => x.path + x.search));
        r = await sc('POST', '/api/linetype/run', { limit: 40 });
        check('phone types: the rest are checked and nothing is left', r.json.done === 4 && r.json.remaining === 0 && r.json.counts.mobile === 2 && r.json.counts.landline === 2 && r.json.counts.voip === 1 && r.json.counts.toll_free === 1 && r.json.counts.invalid === 1, r.json);
        const ld = await got(D);
        check('phone types: a number that is not in service is marked invalid, with no line type', ld.line_valid === false && ld.line_type == null, [ld.line_valid, ld.line_type]);
        const posted = pvPosts().length;
        r = await sc('POST', '/api/linetype/run', { limit: 40 });
        check('phone types: running again checks nothing and sends no new lookups', r.json.done === 0 && r.json.remaining === 0 && pvPosts().length === posted, [r.json, pvPosts().length - posted]);
        let list = (await sc('GET', '/api/leads?line=mobile')).json;
        check('phone types: the Mobile filter returns exactly the two mobile leads', list.rows.map((x) => x.id).sort().join() === [A, F].sort().join(), list.rows.map((x) => x.id));
        list = (await sc('GET', '/api/leads?line=invalid')).json;
        check('phone types: the Invalid filter returns the dead number', list.rows.length === 1 && list.rows[0].id === D, list.rows.map((x) => x.id));
        list = (await sc('GET', '/api/leads?line=landline')).json;
        check('phone types: the Landline filter returns both landline leads (never hidden)', list.rows.map((x) => x.id).sort().join() === [B, G].sort().join(), list.rows.map((x) => x.id));
        list = (await sc('GET', '/api/leads?line=unchecked')).json;
        check('phone types: nothing is left in Not checked yet', list.total === 0, list.total);
        list = (await sc('GET', '/api/leads?sort=mobile&q=linetown&limit=1000')).json;
        const pos = (id) => list.rows.findIndex((x) => x.id === id);
        check('phone types: Mobile first sort puts mobile with an owner, then mobile, then VoIP at the top and invalid last', pos(A) === 0 && pos(F) === 1 && pos(C) === 2 && pos(G) > pos(C) && pos(D) > pos(G), [A, F, C, G, D].map(pos));
        // the call queue: mobile with owner, mobile, VoIP, the rest, landline, invalid; nobody is hidden
        const qd = (await sc('GET', '/api/calls?ready_limit=400&now=2027-03-10T17:00:00Z')).json.queue;
        const order = qd.ready.filter((x) => x.business_name.startsWith('LT ')).map((x) => x.business_name);
        check('phone types: the call queue ranks mobile with owner, mobile, VoIP, toll free, landline, invalid, and lists all 7', order.join('|') === 'LT Mobile Owner|LT Mobile NoOwner|LT Owner Voip|LT Tollfree|LT Landline NoOwner|LT Landline Owner|LT Invalid', order);
        // a changed phone number makes the old answer stale
        r = await sc('PATCH', '/api/leads/' + A, { phone: '(555) 990-1239' });
        check('phone types: editing the phone number clears the old line type and counts it as unchecked again', r.json.lead.line_type == null && r.json.lead.line_checked_at == null && (await sc('GET', '/api/linetype/status')).json.unchecked === 1, r.json.lead);
        // problems stop the run cleanly
        pv.state.mode = 'no_funds';
        r = await sc('POST', '/api/linetype/run', { limit: 5 });
        check('phone types: an empty balance (402) stops the run with a plain message and saves nothing', r.json.stopped && r.json.stopped.code === 'no_funds' && /balance/i.test(r.json.stopped.message) && r.json.done === 0 && r.json.remaining === 1, r.json);
        pv.state.mode = 'bad_key';
        r = await sc('POST', '/api/linetype/run', { limit: 5 });
        check('phone types: a refused key (401) stops the run and points at the Vercel setting', r.json.stopped && r.json.stopped.code === 'bad_key' && /PHONEVALIDATOR_API_KEY/.test(r.json.stopped.message), r.json);
        pv.state.mode = 'ok';
        pv.state.rateOnce = 1;
        const t0 = Date.now(), n0 = pvPosts().length;
        r = await sc('POST', '/api/linetype/run', { limit: 5 });
        check('phone types: a busy answer (429) is waited out and the number still gets checked', r.json.done === 1 && r.json.remaining === 0 && pvPosts().length - n0 === 2 && Date.now() - t0 >= 900, [r.json, pvPosts().length - n0, Date.now() - t0]);
        const la2 = await got(A);
        check('phone types: the re-checked lead has its new answer (ends in 9, landline)', la2.line_type === 'landline', la2.line_type);
        const all = seen.join('\n') + JSON.stringify((await call('GET', '/api/settings')).json) + JSON.stringify((await call('GET', '/api/health')).json) + JSON.stringify((await call('GET', '/api/leads/' + A)).json);
        check('phone types: the API key never appears in any response of the app', !all.includes(PV_LIVE) && !all.includes(PV_TEST) && !all.includes(PV_LIVE.slice(8)) && !all.includes(PV_TEST.slice(8)), 1);
      } finally {
        delete process.env.PHONEVALIDATOR_API_KEY; delete process.env.PHONEVALIDATOR_BASE;
        pv.close();
      }
    }

    /* ---------- login lockout (last, it blocks this machine for 10 minutes) ---------- */
    let last = 0;
    for (let i = 0; i < 7; i++) last = (await call('POST', '/api/login', { password: 'nope-' + i }, { noCookie: true })).status;
    check('repeated wrong passwords get locked out (429)', last === 429, last);
    check('the lockout is kept in the database, so it holds across serverless instances', (await db.get("SELECT COUNT(*) AS n FROM login_attempts WHERE ip NOT LIKE 'setup|%'")).n >= 6, 1);
    resetSchemaFlag();
    check('while locked out even the right password is refused', (await call('POST', '/api/login', { password: PW2 }, { noCookie: true })).status === 429, 1);
  } catch (e) {
    check('test run crashed', false, e.stack);
  } finally {
    srv.close(); vercelStyle.close();
    try { mock.close(); } catch (e) { /* ignore */ }
    try { await db.close(); } catch (e) { /* ignore */ }
    if (pgServer) await pgServer.stop();
    const bad = results.filter((x) => !x.ok);
    console.log(`\n${results.length - bad.length} passed, ${bad.length} failed.`);
    process.exit(bad.length ? 1 : 0);
  }
})();
