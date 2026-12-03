'use strict';
/* Test for scripts/onboard-client.js (Claude's client onboarding). The app runs in this process on PGlite and the script runs as a
   separate Node process over real HTTP, exactly the way it will run against the live app. Nothing outside this process is touched.
   Run: node --no-warnings test/onboard.js */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');

const PORT = 4388, BASE = 'http://127.0.0.1:' + PORT;
const PW = 'owner-' + crypto.randomBytes(8).toString('hex');
const SETUP_TOKEN = 'setup-' + crypto.randomBytes(6).toString('hex');
delete process.env.DATABASE_URL;
Object.assign(process.env, { TEST_PGLITE: '1', APP_SECRET: 'onboard-test-secret-' + crypto.randomBytes(12).toString('hex'), SETUP_TOKEN, CRON_SECRET: 'onboard-test-cron-1234' });
const { createServer, app } = require('../dev-server.js');
const db = app.db;
const CT = require('../public/contract-text.js');
const Template = require('../src/contract-template.js');
const Clients = require('../src/clients.js');
const Script = require('../scripts/onboard-client.js');
const SCRIPT = path.join(__dirname, '..', 'scripts', 'onboard-client.js');

const results = [];
const check = (name, cond, extra) => { results.push({ name, ok: !!cond }); console.log((cond ? 'PASS ' : 'FAIL ') + name + (cond ? '' : '  <-- ' + JSON.stringify(extra))); };
let ALL_OUTPUT = '';
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'onboard-test-'));
const write = (name, obj) => { const f = path.join(TMP, name); fs.writeFileSync(f, typeof obj === 'string' ? obj : JSON.stringify(obj, null, 2)); return f; };

/* run the script as its own process; the settings come from the environment unless the test says otherwise */
function cli(args, opts) {
  opts = opts || {};
  return new Promise((resolve) => {
    const env = { ...process.env };
    delete env.APP_URL; delete env.OWNER_PASSWORD;
    if (!opts.noEnv) { env.APP_URL = opts.appUrl || BASE; env.OWNER_PASSWORD = opts.password || PW; }
    const p = spawn(process.execPath, ['--no-warnings', SCRIPT, ...args], { env, stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '', err = '';
    p.stdout.on('data', (d) => { out += d; }); p.stderr.on('data', (d) => { err += d; });
    p.on('close', (code) => { ALL_OUTPUT += out + err; resolve({ code, out, err, all: out + err }); });
    if (opts.stdin !== undefined) p.stdin.write(opts.stdin);
    p.stdin.end();
  });
}
const count = async (table, where, ...a) => Number((await db.get('SELECT COUNT(*) AS n FROM ' + table + (where ? ' WHERE ' + where : ''), ...a)).n);
const wording = (t) => !/[–—]/.test(t) && !/\bcost/i.test(t) && !/\bsimple\b/i.test(t) && !/\blogo/i.test(t);

/* the deal used for the main test: a custom scope, an extra deliverable, an exclusion, a revision rule, and a 40 percent deposit */
const RIVERA = {
  business_name: 'Rivera Plumbing LLC', contact_name: 'Ana Rivera', email: 'Ana@Rivera-Plumbing.com', phone: '(317) 555-0142', website: 'riveraplumbing.com',
  address: '412 Mill Street', city: 'Indianapolis', state: 'IN',
  services: ['Water heater repair', 'Drain cleaning', 'Pipe replacement'], top_services: ['Water heater replacement'], service_areas: ['Indianapolis', 'Carmel', 'Fishers'],
  package: 'Growth', price: 1500, deposit_amount: 600, deposit_paid: true, deposit_note: 'Paid by card on the call',
  start_date: '2026-12-14', timeline: '2 weeks', pages: { total: 12, service: 6, supporting: 2 },
  scope_items: [
    '**A website of about 12 pages** in the Client\'s brand: the home page, 6 service pages, about 2 supporting pages, and 3 legal pages.',
    '**A step-by-step form, WhatsApp and call-me-back,** with the full answers and every enquiry emailed to the Client.',
    '**Search basics and three legal pages:** a Privacy Policy, Terms of Use with the Client\'s company details, and a Cookie Policy.',
  ],
  extra_deliverables: ['**A photo gallery page** with up to 20 of the Client\'s own job photos.'],
  exclusions: ['**Writing a blog.** Each blog post can be arranged separately with its own estimate.'],
  unusual: ['The Provider will make two rounds of design changes. Extra rounds are arranged separately.'],
  form_answers: { what_you_do: 'We repair and replace water heaters for homeowners in Indianapolis.', emergency: 'yes', emergency_hours: '24 hours, 7 days a week', best_customer: ['Homeowners'], first_action: 'Call me', year_started: '2011', has_gbp: 'Yes' },
  call_notes: ['Ana wants calls from water heater jobs, not small repairs.', 'Her husband Luis answers the phone when she is on a job.'],
  todos: [{ title: 'Send the list of 20 job photos for the gallery', detail: 'Put them in a Google Drive folder and add the link under Links and files.' }, { title: 'Send Luis phone number', assignee: 'client' }],
  working_on: 'Planning your pages',
};

(async () => {
  await app.init();
  const srv = createServer();
  await new Promise((resolve) => srv.listen(PORT, '127.0.0.1', resolve));
  let tmpEnvFile = null;
  try {
    const setup = await fetch(BASE + '/api/setup', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: PW, setup_token: SETUP_TOKEN }) });
    check('test app is up with an owner password', setup.status === 200, setup.status);
    await db.run('DELETE FROM sessions');

    /* ---------- unit checks on the pure parts ---------- */
    check('business names match without LLC, punctuation or case', Script.normName('Rivera Plumbing, LLC.') === Script.normName('rivera plumbing') && Script.normName('Lexi & Co.') === Script.normName('lexi and co'), 1);
    check('page counts must add up (1 home + service + supporting + 3 legal)', Script.pageFill({ total: 12, service: 6, supporting: 3 }).error && !Script.pageFill({ total: 12, service: 6, supporting: 2 }).error && Script.pageFill({ service: 6, supporting: 2 }).total === 12, Script.pageFill({ total: 12, service: 6, supporting: 3 }));
    check('wording rules catch dashes, cost, simple and logo in a contract', Script.wordingProblems('a — b', { contract: true }).bad.length === 1 && Script.wordingProblems('the cost is', { contract: true }).bad.length === 1 && Script.wordingProblems('A simple site', { contract: true }).bad.length === 1 && Script.wordingProblems('send the logo', { contract: true }).bad.length === 1 && Script.wordingProblems('real estate agents').warn.length === 0, 1);

    /* ---------- dry run: no network, no settings ---------- */
    const f1 = write('rivera.json', RIVERA);
    const before = await count('clients');
    let r = await cli(['onboard', f1, '--dry-run'], { noEnv: true });
    check('dry run works with no settings and no network, exit 0', r.code === 0 && /DRY RUN/.test(r.out), r);
    check('dry run changed nothing in the app', (await count('clients')) === before && (await count('contracts')) === 0, 1);
    check('dry run lists the contract clauses that differ and the ones kept as his wording', /Clauses that DIFFER from your template/.test(r.out) && /Special Terms \(NEW clause\)/.test(r.out) && /Scope of Work \(changed\)/.test(r.out) && /What Is Not Included \(changed\)/.test(r.out) && /Payment Terms \(changed\)/.test(r.out) && /Your exact template wording is kept in: .*Domain And Hosting/.test(r.out), r.out);
    check('dry run says the blanks were filled and the contract would be sent', /Blanks filled from the call: total pages, service pages, supporting pages, timeline/.test(r.out) && /It would be sent to the portal/.test(r.out), r.out);
    r = await cli(['onboard', '-', '--dry-run'], { noEnv: true, stdin: JSON.stringify(RIVERA) });
    check('the JSON can come in on standard input', r.code === 0 && /DRY RUN/.test(r.out), r);
    const badFile = write('bad.json', { business_name: 'Bad Co', contact_name: 'B', email: 'b@bad.com', price: 1000, pricee: 1, exclusions: ['A — dash and the cost of it'], pages: { total: 12, service: 6, supporting: 3 }, form_answers: { not_a_question: 'x' }, deposit_amount: 2000 });
    r = await cli(['onboard', badFile, '--dry-run'], { noEnv: true });
    check('a bad file stops with exit 2 and says each problem in plain words', r.code === 2 && /PROBLEMS/.test(r.out) && /pricee/.test(r.out) && /em or en dash/.test(r.out) && /cost/.test(r.out) && /do not add up/.test(r.out) && /not_a_question/.test(r.out) && /deposit is bigger/.test(r.out), r.out);
    r = await cli(['onboard', write('empty.json', '{ nope')], { noEnv: true });
    check('invalid JSON is exit 2 with a plain message', r.code === 2 && /not valid/.test(r.err), r);
    const thin = write('thin.json', { business_name: 'Thin Co', contact_name: 'T', email: 't@thin.com' });
    r = await cli(['onboard', thin, '--dry-run'], { noEnv: true });
    check('a thin file says what is still missing for the contract', r.code === 0 && /Still missing for the contract/.test(r.out) && /the price/.test(r.out) && /the timeline/.test(r.out) && /Would NOT be sent/.test(r.out), r.out);

    /* ---------- settings problems ---------- */
    r = await cli(['status', '--business', 'Anything'], { noEnv: true });
    check('missing settings: exit 5 and says how to create the file', r.code === 5 && /\.onboard\.env/.test(r.err), r);
    r = await cli(['status', '--business', 'Anything'], { password: 'wrong-password-123' });
    check('a wrong owner password: exit 5, plain message, the password is not printed', r.code === 5 && /not accepted/.test(r.err) && !r.all.includes('wrong-password-123'), r);
    r = await cli(['status', '--business', 'Anything'], { appUrl: 'http://example.com' });
    check('a non-https address (other than this computer) is refused so the password is never sent in the open', r.code === 5 && /https/.test(r.err), r);
    r = await cli(['status', '--business', 'Anything'], { appUrl: 'http://127.0.0.1:9' });
    check('an unreachable app is exit 5 with a plain message', r.code === 5 && /Could not reach/.test(r.err), r);
    tmpEnvFile = write('.onboard.env', '# comment\nAPP_URL=' + BASE + '\nOWNER_PASSWORD="' + PW + '"\n');
    r = await cli(['status', '--business', 'Nobody Yet', '--env', tmpEnvFile], { noEnv: true });
    check('the settings file is read (quotes and comments handled) and signs in', r.code === 3 && /No client found/.test(r.err), r);
    await fetch(BASE + '/api/logout', { method: 'POST' });

    /* ---------- the real run ---------- */
    r = await cli(['onboard', f1]);
    const link = (/(http:\/\/127\.0\.0\.1:\d+\/#\/invite\/[\w-]{20,})/.exec(r.out) || [])[1];
    check('onboard: exit 0, prints the summary and the invite link', r.code === 0 && /ONBOARDING SUMMARY: Rivera Plumbing LLC/.test(r.out) && !!link, r);
    const cl = await db.get('SELECT * FROM clients');
    check('onboard: one client was created with the profile from the call', (await count('clients')) === 1 && cl.business_name === 'Rivera Plumbing LLC' && cl.name === 'Ana Rivera' && cl.email_norm === 'ana@rivera-plumbing.com' && cl.phone === '(317) 555-0142' && Number(cl.price) === 1500 && cl.package === 'Growth' && cl.start_date === '2026-12-14' && cl.working_on === 'Planning your pages', cl);
    check('onboard: the notes block holds address, services, scope extras and the call notes (owner only)', /412 Mill Street, Indianapolis, IN/.test(cl.notes) && /Water heater repair/.test(cl.notes) && /photo gallery/i.test(cl.notes) && /Luis answers the phone/.test(cl.notes) && /40%|\$600 \(paid\)/.test(cl.notes), cl.notes);
    const ct = await db.get('SELECT * FROM contracts WHERE client_id = ?', cl.id);
    check('onboard: one contract, version 1, sent, no blanks', (await count('contracts')) === 1 && ct.version === 1 && ct.status === 'sent' && CT.blanks(ct.body).length === 0, ct);
    const tpl = Script.parseBody(Template.build({ name: 'Ana Rivera', business_name: 'Rivera Plumbing LLC', package: 'Growth', price: 1500, start_date: '2026-12-14' }, new Date().toISOString().slice(0, 10), 1).body);
    const got = Script.parseBody(ct.body);
    const clauseOf = (p, w) => p.clauses.find((c) => c.heading.toLowerCase().includes(w));
    const same = (w) => JSON.stringify(clauseOf(tpl, w).lines) === JSON.stringify(clauseOf(got, w).lines);
    check('contract: the clauses he did not change are his exact template words', ['purpose', 'client responsibilities', 'domain and hosting', 'post-launch', 'parties'].every(same) && clauseOf(got, 'timeline').lines[0] === clauseOf(tpl, 'timeline').lines[0], 1);
    check('contract: the custom scope, the extra deliverable and the exclusion are in', clauseOf(got, 'scope of work').lines.some((l) => /photo gallery page/.test(l)) && clauseOf(got, 'scope of work').lines.filter((l) => /^- /.test(l)).length === 4 && clauseOf(got, 'not included').lines.some((l) => /Writing a blog/.test(l)) && clauseOf(got, 'not included').lines.some((l) => /Legal advice/.test(l)), ct.body);
    check('contract: the 40 percent deposit and the balance add up to the price', clauseOf(got, 'payment').lines.some((l) => l === '- **Deposit:** A 40% deposit of $600 is required upfront, before any work begins.') && clauseOf(got, 'payment').lines.some((l) => l === '- **Balance:** The remaining $900 is due on launch, before final handover.') && /Total project fee:\*\* \$1,500/.test(ct.body), clauseOf(got, 'payment'));
    check('contract: the unusual term became a numbered Special Terms clause before Agreement, and Agreement was renumbered', got.clauses[got.clauses.length - 2].heading === '10. Special Terms' && got.clauses[got.clauses.length - 1].heading === '11. Agreement' && /two rounds of design changes/.test(ct.body), got.clauses.map((c) => c.heading));
    check('contract: the page counts and timeline were filled in', /about 12 pages/.test(ct.body) && /The estimated timeline is 2 weeks/.test(ct.body), 1);
    check('contract: wording rules hold for the whole text', wording(ct.body), 1);
    check('onboard: the summary marks every clause that differs from the template', /Scope of Work \(changed\)/.test(r.out) && /Payment Terms \(changed\)/.test(r.out) && /Special Terms \(NEW clause\)/.test(r.out) && /Only renumbered: Agreement \(was clause 10, now 11\)/.test(r.out) && /kept in: .*Domain And Hosting/.test(r.out), r.out);
    check('onboard: the deposit is marked received with the note kept for the owner', cl.deposit_received === 1 && cl.deposit_note === 'Paid by card on the call', cl);
    const tasks = await db.all('SELECT title, assignee FROM client_tasks WHERE client_id = ?', cl.id);
    check('onboard: the standard to-dos, the custom ones and "Sign your agreement" exist, once each', tasks.length === Clients.DEFAULT_CLIENT_TASKS.length + Clients.DEFAULT_OWNER_TASKS.length + 2 + 1 && tasks.some((t) => t.title === CT.SIGN_TASK_TITLE) && tasks.some((t) => t.title === 'Send the list of 20 job photos for the gallery') && new Set(tasks.map((t) => t.assignee + t.title)).size === tasks.length, tasks.length);
    const form = JSON.parse((await db.get('SELECT answers FROM client_forms WHERE client_id = ?', cl.id)).answers);
    check('onboard: the form was pre-filled with what the call gave, and only that', form.business_name === 'Rivera Plumbing LLC' && form.owner_name === 'Ana Rivera' && form.address === '412 Mill Street, Indianapolis, IN' && form.main_city === 'Indianapolis' && form.other_cities.join() === 'Carmel,Fishers' && form.services.length === 3 && form.emergency === 'yes' && form.best_customer.join() === 'Homeowners' && form.has_gbp === 'Yes' && form.current_site === 'riveraplumbing.com' && !form.phone && !form.email && !form.hours && !form.colours, form);
    check('onboard: the form is still a draft the client can edit', (await db.get('SELECT status FROM client_forms WHERE client_id = ?', cl.id)).status === 'draft', 1);
    check('onboard: the password never appears in the output', !r.all.includes(PW), 1);
    check('onboard: the script logged out (no owner session left behind by it)', (await count('sessions', "role = 'owner'")) === 0, await count('sessions', "role = 'owner'"));

    /* ---------- what the client sees ---------- */
    const token = link.split('/#/invite/')[1];
    const invHash = (await db.get('SELECT invite_hash FROM clients WHERE id = ?', cl.id)).invite_hash;
    /* re-run BEFORE the client opened the link: no duplicates, and the earlier link is not broken */
    r = await cli(['onboard', f1]);
    check('re-run: exit 0, says the client already exists and nothing was duplicated', r.code === 0 && /already exists/.test(r.out) && /already up to date|already exactly this/.test(r.out), r);
    check('re-run: still one client, one contract, no duplicate to-dos or form', (await count('clients')) === 1 && (await count('contracts')) === 1 && (await count('client_tasks', 'client_id = ?', cl.id)) === tasks.length && (await count('client_forms')) === 1, 1);
    check('re-run: the earlier invite link was not replaced, and the summary does not show a new one', (await db.get('SELECT invite_hash FROM clients WHERE id = ?', cl.id)).invite_hash === invHash && !/invite\/[\w-]{20,}/.test(r.out) && /still valid/.test(r.out), r.out);
    check('re-run: the contract text and the deposit are unchanged', (await db.get('SELECT body, status FROM contracts WHERE client_id = ?', cl.id)).body === ct.body && /Deposit: received/.test(r.out), 1);

    const pcall = async (cookie, method, url, body) => { const x = await fetch(BASE + url, { method, headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: body ? JSON.stringify(body) : undefined }); let j = null; try { j = await x.json(); } catch (e) { /* none */ } return { status: x.status, json: j, headers: x.headers }; };
    let ck = '';
    { const x = await fetch(BASE + '/api/invite/accept', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token, password: 'client-password-1' }) }); ck = 'sid=' + /sid=([^;]+)/.exec(x.headers.getSetCookie()[0])[1]; check('the client opens the invite link and sets a password', x.status === 200, x.status); }
    const portal = (await pcall(ck, 'GET', '/api/portal')).json;
    check('portal: the client sees the agreement as sent, and the deposit as a tick only', portal.contract && portal.contract.status === 'sent' && portal.deposit.received === true && JSON.stringify(portal.deposit) === '{"received":true}', portal.contract);
    const pc = (await pcall(ck, 'GET', '/api/portal/contract')).json.contract;
    check('portal: the client reads exactly the custom contract text', pc && pc.body === ct.body && /photo gallery page/.test(pc.body), pc && pc.status);
    check('portal: the client sees the pre-filled answers, the custom to-dos and the sign to-do, but not the owner notes', portal.form.answers.services.length === 3 && portal.tasks.some((t) => t.title === CT.SIGN_TASK_TITLE) && portal.tasks.some((t) => /20 job photos/.test(t.title)) && !JSON.stringify(portal).includes('Luis answers') && !JSON.stringify(portal).includes('Paid by card'), 1);
    const sign = await pcall(ck, 'POST', '/api/portal/contract/sign', { contract_id: pc.id, name: 'Ana Rivera', agree: true });
    check('portal: the client can sign it', sign.status === 200 && sign.json.contract.status === 'signed', sign.json);

    /* a client answer is never overwritten by a later pre-fill */
    await pcall(ck, 'PUT', '/api/portal/form', { answers: { ...form, what_you_do: 'We fix water heaters, my own words.' } });
    const changed = { ...RIVERA, form_answers: { ...RIVERA.form_answers, what_you_do: 'Something else from the file', hours: 'Monday to Friday, 7 AM to 5 PM' } };
    r = await cli(['onboard', write('rivera2.json', changed)]);
    const form2 = JSON.parse((await db.get('SELECT answers FROM client_forms WHERE client_id = ?', cl.id)).answers);
    check('re-run after the client typed: their own answer stays, a new answer from the file is added', r.code === 0 && form2.what_you_do === 'We fix water heaters, my own words.' && form2.hours === 'Monday to Friday, 7 AM to 5 PM' && /left alone/.test(r.out), form2.what_you_do);
    check('re-run after signing: the signed contract is untouched and the client is told no invite is needed', (await db.get('SELECT status FROM contracts WHERE client_id = ?', cl.id)).status === 'signed' && /already set a password/.test(r.out) && (await count('clients')) === 1, r.out);

    /* ---------- possible duplicates stop ---------- */
    r = await cli(['onboard', write('dup1.json', { ...RIVERA, business_name: 'Rivera Heating' })]);
    check('same email, different business: stops with exit 3 and creates nothing', r.code === 3 && /duplicate/.test(r.err) && /client_id/.test(r.err) && (await count('clients')) === 1, r);
    r = await cli(['onboard', write('dup2.json', { ...RIVERA, email: 'other@rivera.com' })]);
    check('same business, different email: stops with exit 3 and creates nothing', r.code === 3 && /already exists with a different email/.test(r.err) && (await count('clients')) === 1, r);
    r = await cli(['set-profile', write('dup3.json', { ...RIVERA, email: 'other@rivera.com', client_id: Number(cl.id) })]);
    check('with "client_id" given, the same person can be updated', r.code === 0 && /already exists/.test(r.out), r);
    await db.run('UPDATE clients SET email = ?, email_norm = ? WHERE id = ?', 'ana@rivera-plumbing.com', 'ana@rivera-plumbing.com', cl.id);

    /* ---------- a thin file: blanks block the send ---------- */
    const KIM = { business_name: 'Kim Roofing', contact_name: 'Kim Lee', email: 'kim@kimroofing.com', package: 'Starter', price: 1000, start_date: '2026-12-21', services: ['Roof repair'], exclusions: ['**Photography.** A photographer can be arranged separately with its own estimate.'] };
    r = await cli(['onboard', write('kim.json', KIM)]);
    const k = await db.get("SELECT * FROM clients WHERE business_name = 'Kim Roofing'");
    const kc = await db.get('SELECT * FROM contracts WHERE client_id = ?', k.id);
    check('thin file: exit 4, the client and a draft exist, the contract was NOT sent', r.code === 4 && kc.status === 'draft' && /NOT SENT/.test(r.out) && /\[FILL IN: timeline/.test(r.out) && /invite\/[\w-]{20,}/.test(r.out), r);
    check('thin file: the client sees no contract and no sign to-do yet', (await count('client_tasks', "client_id = ? AND title = ?", k.id, CT.SIGN_TASK_TITLE)) === 0 && !/Sign/.test(JSON.stringify((await db.all('SELECT title FROM client_tasks WHERE client_id = ? AND assignee = ?', k.id, 'client')))), 1);
    r = await cli(['send-contract', '--business', 'Kim Roofing']);
    check('send-contract refuses while blanks remain, exit 4, lists them', r.code === 4 && /NOT sent/.test(r.out) && /total number of pages/.test(r.out) && (await db.get('SELECT status FROM contracts WHERE id = ?', kc.id)).status === 'draft', r);
    const kimFull = { ...KIM, timeline: '3 weeks', pages: { service: 4, supporting: 3 } };
    r = await cli(['create-contract', write('kim2.json', kimFull)]);
    const kc2 = await db.get('SELECT * FROM contracts WHERE client_id = ?', k.id);
    check('create-contract updates the same draft (no second contract) and fills the blanks', r.code === 0 && (await count('contracts', 'client_id = ?', k.id)) === 1 && CT.blanks(kc2.body).length === 0 && /about 11 pages/.test(kc2.body) && kc2.status === 'draft' && /updated/.test(r.out), r.out);
    r = await cli(['send-contract', '--business', 'Kim Roofing']);
    check('send-contract sends it once the blanks are gone', r.code === 0 && /SENT/.test(r.out) && (await db.get('SELECT status FROM contracts WHERE id = ?', kc.id)).status === 'sent' && (await count('client_tasks', "client_id = ? AND title = ?", k.id, CT.SIGN_TASK_TITLE)) === 1, r);
    r = await cli(['send-contract', '--business', 'Kim Roofing']);
    check('send-contract again is harmless', r.code === 0 && /already sent/.test(r.out), r);
    r = await cli(['create-contract', write('kim3.json', { ...kimFull, exclusions: ['**Something new.** It is different.'] })]);
    check('changing a SENT contract stops (exit 3) and says to withdraw it first', r.code === 3 && /withdraw-contract/.test(r.err) && (await db.get('SELECT body FROM contracts WHERE id = ?', kc.id)).body === kc2.body, r);
    r = await cli(['withdraw-contract', '--business', 'Kim Roofing']);
    check('withdraw-contract takes it back to a draft and removes the sign to-do', r.code === 0 && (await db.get('SELECT status FROM contracts WHERE id = ?', kc.id)).status === 'draft' && (await count('client_tasks', "client_id = ? AND title = ?", k.id, CT.SIGN_TASK_TITLE)) === 0, r);
    r = await cli(['create-contract', write('kim4.json', { ...kimFull, exclusions: ['**Something new.** It is different.'], contract: { payment: { schedule: [{ label: 'Deposit', amount: 400, due: 'required upfront, before any work begins' }, { label: 'Second payment', amount: 300, due: 'due when the design is approved' }, { label: 'Final payment', amount: 300, due: 'due on launch, before final handover' }] } } }), '--show']);
    const kc3 = await db.get('SELECT body FROM contracts WHERE client_id = ?', k.id);
    check('a payment schedule replaces the deposit and balance lines, and the total fee line stays', /\*\*Second payment:\*\* \$300, due when the design is approved\./.test(kc3.body) && /Total project fee:\*\* \$1,000/.test(kc3.body) && !/\*\*Balance:\*\*/.test(kc3.body) && /Something new/.test(kc3.body) && !/Photography/.test(kc3.body) && /KIM ROOFING SERVICE AGREEMENT/.test(r.out), r.out.slice(0, 1500));
    r = await cli(['send-contract', '--business', 'Kim Roofing']);
    check('and it can be sent again', r.code === 0 && /SENT/.test(r.out), r);

    /* ---------- the single commands ---------- */
    r = await cli(['mark-deposit', '--business', 'Kim Roofing', '--note', 'Bank transfer 3 December']);
    check('mark-deposit records it with a note', r.code === 0 && /marked received/.test(r.out) && (await db.get("SELECT deposit_received, deposit_note FROM clients WHERE id = ?", k.id)).deposit_note === 'Bank transfer 3 December', r);
    r = await cli(['mark-deposit', '--business', 'Kim Roofing', '--undo']);
    check('mark-deposit --undo clears it', r.code === 0 && (await db.get('SELECT deposit_received FROM clients WHERE id = ?', k.id)).deposit_received === 0, r);
    r = await cli(['get-invite-link', '--business', 'Kim Roofing']);
    const newLink = (/invite\/([\w-]{20,})/.exec(r.out) || [])[1];
    const chk = await fetch(BASE + '/api/invite/check', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: newLink }) });
    check('get-invite-link makes a working link', r.code === 0 && !!newLink && chk.status === 200, r);
    r = await cli(['status', '--email', 'KIM@kimroofing.com']);
    check('status finds the client by email (any case) and shows contract, deposit, form and to-dos', r.code === 0 && /STATUS: Kim Roofing/.test(r.out) && /Contract: sent v1/.test(r.out) && /Deposit: not marked received/.test(r.out) && /Form: \d+\/\d+ answered/.test(r.out) && /invite pending/.test(r.out), r.out);
    r = await cli(['status', 'Kim Roofing', '--json']);
    let js = null; try { js = JSON.parse(r.out); } catch (e) { /* checked below */ }
    check('--json prints one JSON object', r.code === 0 && js && js.client.business_name === 'Kim Roofing', r.out.slice(0, 200));
    r = await cli(['create-client', write('lee.json', { business_name: 'Lee Fencing', contact_name: 'Sam Lee', email: 'sam@leefencing.com' })]);
    check('create-client alone makes the client and an invite link, and again does not duplicate', r.code === 0 && /created/.test(r.out) && /invite\/[\w-]{20,}/.test(r.out) && (await cli(['create-client', write('lee2.json', { business_name: 'Lee Fencing', contact_name: 'Sam Lee', email: 'sam@leefencing.com' })])).out.includes('already exists') && (await count('clients', "business_name = 'Lee Fencing'")) === 1, r.out);
    r = await cli(['create-contract', write('lee3.json', { business_name: 'Lee Fencing', contact_name: 'Sam Lee', email: 'sam@leefencing.com', package: 'Starter', price: 800, deposit_amount: 400, start_date: '2026-12-28', timeline: '10 days', pages: { total: 10, service: 4, supporting: 2 } })]);
    const lc = await db.get("SELECT body FROM contracts WHERE client_id = (SELECT id FROM clients WHERE business_name = 'Lee Fencing')");
    check('a 50 percent deposit leaves the payment clause as his exact template wording', r.code === 0 && /No clause differs from your template/.test(r.out) && /A 50% deposit of \$400 is required upfront/.test(lc.body), r.out);
    /* custom delay and pause numbers for one deal (the five optional deal fields), everything else stays his exact wording */
    const MOSS = { business_name: 'Moss Landscaping', contact_name: 'Pat Moss', email: 'pat@mosslandscaping.com', package: 'Starter', price: 800, start_date: '2026-12-29', timeline: '10 days', pages: { total: 10, service: 4, supporting: 2 },
      delay_fee_per_day: 25, delay_grace_days: 3, pause_free_days: 21, restart_fee: 150, pause_close_days: 90 };
    await cli(['create-client', write('moss0.json', { business_name: MOSS.business_name, contact_name: MOSS.contact_name, email: MOSS.email })]);
    r = await cli(['create-contract', write('moss1.json', MOSS)]);
    const mc = await db.get("SELECT body FROM contracts WHERE client_id = (SELECT id FROM clients WHERE business_name = 'Moss Landscaping')");
    check('custom terms: the delay fee, the grace days and the fourth day are the deal\'s numbers', r.code === 0 && /If the Client causes a delay of more than 3 days, a delay fee of \$25 per day applies from the fourth day until the outstanding items or feedback are received\./.test(mc.body) && !/\$10 per day/.test(mc.body), r.out);
    check('custom terms: the pause days, the restart fee and the closing days are the deal\'s numbers', /A pause of up to 21 days is allowed once\./.test(mc.body) && /If a pause goes past 21 days, .* a restart fee of \$150 applies\./.test(mc.body) && /paused for 90 days, it is closed\./.test(mc.body) && !/14 days|60 days|\$75/.test(mc.body), mc.body);
    check('custom terms: the summary lists both clauses as changed and keeps every other clause as his wording', /Timeline And Delays \(changed\)/.test(r.out) && /Pausing the Project \(changed\)/.test(r.out) && /kept in: .*Domain And Hosting/.test(r.out) && !/Payment Terms \(changed\)/.test(r.out), r.out);
    check('custom terms: the standard sentences that carry no number are still word for word', ['The Client may pause the project by telling the Provider in writing. A message counts.', 'The deposit is not refunded for a pause.', 'Any delay fee is added to the final balance and is due before handover.', 'To continue, the Client and the Provider need a new agreement.'].every((s) => mc.body.includes(s)) && wording(mc.body), 1);
    r = await cli(['onboard', write('moss-bad.json', { ...MOSS, delay_grace_days: 2.5, pause_free_days: 0, restart_fee: '$50' }), '--dry-run']);
    check('custom terms: a fraction of a day, a zero pause and a text fee are refused (exit 2) with plain messages', r.code === 2 && /delay_grace_days/.test(r.err + r.out) && /pause_free_days/.test(r.err + r.out) && /restart_fee/.test(r.err + r.out), r);
    r = await cli(['status', '--business', 'Nobody At All']);
    check('an unknown client is exit 3 with a plain message', r.code === 3 && /No client found/.test(r.err), r);
    r = await cli(['nonsense']);
    check('an unknown command is exit 2 and shows the help', r.code === 2 && /Unknown command/.test(r.err) && /onboard <file>/.test(r.out), r);
    check('nothing the script printed in the whole run contained the owner password', !ALL_OUTPUT.includes(PW), 1);
  } catch (e) {
    check('test run crashed', false, e.stack);
  } finally {
    srv.close();
    try { await db.close(); } catch (e) { /* ignore */ }
    try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (e) { /* ignore */ }
    const bad = results.filter((x) => !x.ok);
    console.log(`\n${results.length - bad.length} passed, ${bad.length} failed.`);
    process.exit(bad.length ? 1 : 0);
  }
})();
