#!/usr/bin/env node
'use strict';
/* Client onboarding from the command line, so Claude can do it without clicking through the dashboard.

   It talks to the deployed Lead Tracker over HTTPS with the owner login and uses only routes that already exist (plus the small
   owner "form/prefill" route in src/contracts.js). No dependencies: plain Node and its built-in fetch.

   Settings come from scripts/.onboard.env (git ignored) or from the environment:
     APP_URL=https://your-tracker.vercel.app
     OWNER_PASSWORD=the owner password
   The password is only ever sent to APP_URL's login route. It is never printed or written anywhere.

   Commands (a JSON file path, or - for standard input; the JSON shape is in .claude/skills/client-onboarding/reference/input-schema.md):
     onboard <file>           the whole flow: client, profile, form answers, to-dos, custom contract, send, deposit, invite link
     create-client <file>     the client record only (and the invite link when it is new)
     set-profile <file>       profile fields, the notes block, onboarding form answers and custom to-dos
     create-contract <file>   the custom contract as a draft (a new one, or an update of the existing draft)
     send-contract <ref>      send the draft to the client portal (refused while any [FILL IN: ...] blank is left)
     withdraw-contract <ref>  take a sent, unsigned contract back to a draft
     mark-deposit <ref>       record the deposit as received (--note "text", --undo to clear it)
     get-invite-link <ref>    make a NEW invite link (it replaces any earlier one)
     status <ref>             one screen on where this client is (--contract prints the contract text)
   <ref> is a JSON file, or one of --client-id N, --email x, --business "name", or just the business name or email as plain text.

   Flags: --dry-run (check the file and print what it WOULD do, no network), --env <file>, --json (machine readable result),
          --no-send (build the contract, do not send it), --new-invite (onboard: make a fresh invite link for an existing client),
          --show (create-contract: print the whole contract text), --help.

   Exit codes: 0 done | 1 the server refused or something broke | 2 the input is wrong (nothing was changed) |
               3 stopped on purpose, needs a decision (possible duplicate, contract already sent) |
               4 done, but the contract was NOT sent because blanks are left | 5 could not sign in or reach the app. */
const fs = require('node:fs');
const path = require('node:path');
const Template = require('../src/contract-template.js');
const C = require('../public/contract-text.js');
const Form = require('../public/onboarding-form.js');

const EXIT = { OK: 0, FAIL: 1, INPUT: 2, STOP: 3, BLANKS: 4, LOGIN: 5 };
class Stop extends Error { constructor(code, msg) { super(msg); this.code = code; } }
class ApiError extends Error { constructor(status, msg, extra) { super(msg); this.status = status; this.extra = extra || {}; } }
const input_ = (msg) => new Stop(EXIT.INPUT, msg);

/* ===================================================================== the JSON the script takes */
const KEYS = ['client_id', 'business_name', 'contact_name', 'email', 'phone', 'website', 'address', 'city', 'state', 'services', 'top_services', 'service_areas',
  'package', 'price', 'deposit_amount', 'deposit_paid', 'deposit_note', 'start_date', 'timeline', 'pages', 'working_on', 'site_phone', 'site_email',
  'scope_items', 'extra_deliverables', 'exclusions', 'unusual', 'contract', 'form_answers', 'call_notes', 'todos', 'send_contract',
  'delay_fee_per_day', 'delay_grace_days', 'pause_free_days', 'restart_fee', 'pause_close_days'];
const CONTRACT_KEYS = ['clauses', 'new_clauses', 'payment'];
const CLAUSE_WORDS = { parties: 'Parties', purpose: 'Purpose', scope: 'Scope of Work', responsibilities: 'Client Responsibilities', exclusions: 'What Is Not Included',
  domain_hosting: 'Domain And Hosting', support: 'Post-Launch Support', timeline: 'Timeline', pausing: 'Pausing the Project', payment: 'Payment Terms', agreement: 'Agreement' };
/* Optional deal fields that change the delay and pause numbers (defaults: TERMS in src/contract-template.js). deal field -> TERMS key, and whether it must be a whole number */
const TERM_FIELDS = { delay_fee_per_day: ['delay_fee', false], delay_grace_days: ['delay_grace_days', true], pause_free_days: ['pause_free_days', true], restart_fee: ['restart_fee', false], pause_close_days: ['pause_close_days', true] };
const NOTES_START = '[Onboarding profile. Written by the onboard script and replaced each time it runs. Your own notes outside this block stay.]';
const NOTES_END = '[End of onboarding profile]';

const isStr = (v) => typeof v === 'string';
const trimmed = (v) => (v == null ? '' : String(v).trim());
const isoToday = () => new Date().toISOString().slice(0, 10);
const validDate = (v) => /^\d{4}-\d{2}-\d{2}$/.test(v) && !isNaN(Date.parse(v + 'T00:00:00Z')) && new Date(v + 'T00:00:00Z').toISOString().slice(0, 10) === v;
const money = (n) => Template.money(Number(n));
const normName = (s) => String(s || '').toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9 ]+/g, ' ').split(/\s+/).filter((w) => w && !/^(llc|inc|co|corp|company|ltd|the)$/.test(w)).join(' ');
const normEmail = (s) => String(s || '').trim().toLowerCase();
const strList = (v, label, errors) => {
  if (v == null) return [];
  if (!Array.isArray(v) || v.some((x) => !isStr(x))) { errors.push(label + ' must be a list of text lines, for example ["one", "two"].'); return []; }
  return v.map((x) => x.trim()).filter(Boolean);
};

/* ---------- wording rules (his house rules, same as the client-documents skill) ---------- */
function wordingProblems(text, { contract } = {}) {
  const bad = [], warn = [];
  if (/[–—]/.test(text)) bad.push('has an em or en dash (use a comma, a full stop or "to")');
  if (/\bcost/i.test(text)) bad.push('uses the word "cost" (say investment, fee or funds)');
  if (/\bsimple\b/i.test(text)) bad.push('uses the word "simple" (say clean, calm or easy to use)');
  if (/\bfreebie|\bseamless|\bcutting-edge|\bleverage/i.test(text)) warn.push('has a salesy word he does not use');
  if (/\breal\b(?! estate)/i.test(text)) warn.push('uses the word "real", which he reads as an AI filler word');
  if (contract) {
    if (/\blogo/i.test(text)) bad.push('says "logo" (his contracts say "brand assets")');
    if (/\b(4|four) legal\b/i.test(text)) bad.push('says four legal pages (it is always three)');
    if (/guarantee|refund/i.test(text)) warn.push('mentions a guarantee or refund (off by default, keep it only if he asked for it)');
    if (/\blater\b/i.test(text)) warn.push('says "later" (clients read it as free extra work, keep it out of scope text)');
  }
  return { bad, warn };
}

/* ---------- validate the whole file. Returns { errors, warnings, missing }. Nothing here changes anything. ---------- */
function validate(i, need) {
  const errors = [], warnings = [], missing = [];
  if (!i || typeof i !== 'object' || Array.isArray(i)) return { errors: ['The file must hold one JSON object, like { "business_name": "..." }.'], warnings, missing };
  const unknown = Object.keys(i).filter((k) => !KEYS.includes(k) && !k.startsWith('_'));
  if (unknown.length) errors.push('These fields are not known: ' + unknown.join(', ') + '. Check the spelling against input-schema.md. (Fields that start with an underscore are ignored, use them for your own notes.)');
  for (const k of ['business_name', 'contact_name', 'email', 'phone', 'website', 'address', 'city', 'state', 'package', 'timeline', 'deposit_note', 'working_on', 'site_phone', 'site_email']) {
    if (i[k] != null && !isStr(i[k])) errors.push('"' + k + '" must be text.');
  }
  if (need.client) {
    for (const [k, label] of [['business_name', 'the business name'], ['contact_name', 'the contact name'], ['email', 'the email address']]) if (!trimmed(i[k])) errors.push('Missing ' + label + ' ("' + k + '").');
  }
  if (trimmed(i.email) && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed(i.email))) errors.push('"email" does not look like an email address.');
  if (trimmed(i.site_email) && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed(i.site_email))) errors.push('"site_email" does not look like an email address.');
  if (i.client_id != null && !(Number.isInteger(i.client_id) && i.client_id > 0)) errors.push('"client_id" must be a whole number.');
  for (const k of ['price', 'deposit_amount']) {
    if (i[k] != null && !(typeof i[k] === 'number' && Number.isFinite(i[k]) && i[k] >= 0 && i[k] <= 1e9)) errors.push('"' + k + '" must be a number in US dollars, like 1500 (no $ sign, no quotes).');
  }
  if (i.deposit_amount != null && i.price == null) errors.push('"deposit_amount" needs "price" too.');
  if (typeof i.price === 'number' && typeof i.deposit_amount === 'number' && i.deposit_amount > i.price) errors.push('The deposit is bigger than the price.');
  if (i.start_date != null && !(isStr(i.start_date) && validDate(i.start_date))) errors.push('"start_date" must be a date like 2026-12-07.');
  if (i.deposit_paid != null && typeof i.deposit_paid !== 'boolean') errors.push('"deposit_paid" must be true or false.');
  if (i.send_contract != null && typeof i.send_contract !== 'boolean') errors.push('"send_contract" must be true or false.');
  for (const [k, [, whole]] of Object.entries(TERM_FIELDS)) {
    if (i[k] == null) continue;
    if (!(typeof i[k] === 'number' && Number.isFinite(i[k]) && i[k] >= 0 && i[k] <= (whole ? 365 : 1e6) && (!whole || Number.isInteger(i[k])))) errors.push('"' + k + '" must be ' + (whole ? 'a whole number of days (0 to 365)' : 'a number in US dollars, like 25 (no $ sign)') + '.');
    else if (k !== 'delay_grace_days' && k !== 'delay_fee_per_day' && k !== 'restart_fee' && i[k] === 0) errors.push('"' + k + '" cannot be 0.');
  }
  for (const k of ['services', 'top_services', 'service_areas', 'scope_items', 'extra_deliverables', 'exclusions', 'unusual', 'call_notes']) strList(i[k], '"' + k + '"', errors);

  const p = i.pages;
  if (p != null) {
    if (typeof p !== 'object' || Array.isArray(p)) errors.push('"pages" must look like { "total": 12, "service": 6, "supporting": 3 }.');
    else {
      for (const k of Object.keys(p)) if (!['total', 'service', 'supporting', 'legal'].includes(k)) errors.push('"pages" has an unknown field "' + k + '".');
      for (const k of ['total', 'service', 'supporting']) if (p[k] != null && !(Number.isInteger(p[k]) && p[k] >= 0 && p[k] <= 200)) errors.push('"pages.' + k + '" must be a whole number.');
      if (p.legal != null && p.legal !== 3) errors.push('Legal pages are always three. Remove "pages.legal" or set it to 3.');
      const f = pageFill(p);
      if (f.error) errors.push(f.error);
    }
  }

  const form = i.form_answers;
  if (form != null) {
    if (typeof form !== 'object' || Array.isArray(form)) errors.push('"form_answers" must be an object keyed by the onboarding form question ids.');
    else {
      const bad = Object.keys(form).filter((k) => !Form.QUESTIONS[k.replace(/__alt$/, '')] || (/__alt$/.test(k) && !Form.QUESTIONS[k.replace(/__alt$/, '')].alt));
      if (bad.length) errors.push('These form_answers ids are not on the onboarding form: ' + bad.join(', ') + '. The valid ids are listed in input-schema.md.');
    }
  }
  if (i.todos != null) {
    if (!Array.isArray(i.todos)) errors.push('"todos" must be a list.');
    else i.todos.forEach((t, n) => {
      if (!t || typeof t !== 'object' || !trimmed(t.title)) { errors.push('todos[' + n + '] needs a "title".'); return; }
      for (const k of Object.keys(t)) if (!['title', 'detail', 'assignee', 'due_date', 'client_visible'].includes(k)) errors.push('todos[' + n + '] has an unknown field "' + k + '".');
      if (t.assignee != null && !['client', 'owner'].includes(t.assignee)) errors.push('todos[' + n + '] assignee must be "client" or "owner".');
      if (t.due_date != null && !(isStr(t.due_date) && validDate(t.due_date))) errors.push('todos[' + n + '] due_date must be a date like 2026-12-07.');
      if (trimmed(t.title).length > 200) errors.push('todos[' + n + '] title is too long (200 characters at most).');
      if (trimmed(t.detail).length > 1000) errors.push('todos[' + n + '] detail is too long (1,000 characters at most).');
      const w = wordingProblems((t.title || '') + '\n' + (t.detail || ''));
      w.bad.forEach((m) => errors.push('The to-do "' + t.title + '" ' + m + '.'));
      w.warn.forEach((m) => warnings.push('The to-do "' + t.title + '" ' + m + '.'));
    });
  }
  for (const k of ['package', 'working_on']) { const w = wordingProblems(trimmed(i[k])); w.bad.forEach((m) => errors.push('"' + k + '" ' + m + '.')); }

  if (i.contract != null) {
    const c = i.contract;
    if (typeof c !== 'object' || Array.isArray(c)) errors.push('"contract" must be an object.');
    else {
      for (const k of Object.keys(c)) if (!CONTRACT_KEYS.includes(k)) errors.push('"contract" has an unknown field "' + k + '". Allowed: ' + CONTRACT_KEYS.join(', ') + '.');
      if (c.clauses != null) {
        if (typeof c.clauses !== 'object' || Array.isArray(c.clauses)) errors.push('"contract.clauses" must be an object.');
        else for (const [k, v] of Object.entries(c.clauses)) {
          if (!CLAUSE_WORDS[k]) errors.push('"contract.clauses.' + k + '" is not a clause name. Use one of: ' + Object.keys(CLAUSE_WORDS).join(', ') + '.');
          if (!v || typeof v !== 'object') { errors.push('"contract.clauses.' + k + '" must be { "add": [...] } or { "replace_bullets": [...] } or { "replace_all": [...] }.'); continue; }
          for (const op of Object.keys(v)) if (!['add', 'replace_bullets', 'replace_all'].includes(op)) errors.push('"contract.clauses.' + k + '" has an unknown field "' + op + '".');
          const ops = ['add', 'replace_bullets', 'replace_all'].filter((op) => v[op] != null);
          if (ops.length > 1 && ops.includes('replace_all')) errors.push('"contract.clauses.' + k + '": replace_all cannot be combined with another change.');
          if (ops.length > 1 && ops.includes('replace_bullets') && ops.includes('add')) errors.push('"contract.clauses.' + k + '": use replace_bullets or add, not both.');
          ops.forEach((op) => strList(v[op], '"contract.clauses.' + k + '.' + op + '"', errors));
        }
      }
      if (c.new_clauses != null) {
        if (!Array.isArray(c.new_clauses)) errors.push('"contract.new_clauses" must be a list of { "heading": "...", "lines": [...] }.');
        else c.new_clauses.forEach((n, x) => {
          if (!n || !trimmed(n.heading)) errors.push('contract.new_clauses[' + x + '] needs a "heading".');
          else strList(n.lines, 'contract.new_clauses[' + x + '].lines', errors);
          if (n && (!Array.isArray(n.lines) || !n.lines.length)) errors.push('contract.new_clauses[' + x + '] needs at least one line.');
        });
      }
      if (c.payment != null) {
        if (typeof c.payment !== 'object' || Array.isArray(c.payment)) errors.push('"contract.payment" must be { "schedule": [ { "label": "...", "amount": 500, "due": "..." } ] }.');
        else {
          for (const k of Object.keys(c.payment)) if (k !== 'schedule') errors.push('"contract.payment" has an unknown field "' + k + '". For a different deposit use the top level "deposit_amount".');
          const s = c.payment.schedule;
          if (s != null) {
            if (!Array.isArray(s) || s.length < 2) errors.push('"contract.payment.schedule" needs at least two payments.');
            else {
              s.forEach((m, x) => {
                if (!m || !trimmed(m.label) || !trimmed(m.due) || !(typeof m.amount === 'number' && m.amount > 0)) errors.push('payment.schedule[' + x + '] needs "label", "amount" (a number) and "due" (for example "due on launch, before final handover").');
              });
              if (typeof i.price !== 'number') errors.push('A payment schedule needs "price".');
              else if (s.every((m) => m && typeof m.amount === 'number') && Math.abs(s.reduce((a, m) => a + m.amount, 0) - i.price) > 0.005) errors.push('The payments in the schedule add up to ' + money(s.reduce((a, m) => a + m.amount, 0)) + ', not the price ' + money(i.price) + '.');
              if (i.deposit_amount != null) errors.push('Use "deposit_amount" or "contract.payment.schedule", not both.');
            }
          }
        }
      }
    }
  }
  for (const k of ['scope_items', 'extra_deliverables', 'exclusions', 'unusual']) strList(i[k], k, errors);
  if (i.scope_items && i.contract && i.contract.clauses && i.contract.clauses.scope && (i.contract.clauses.scope.replace_bullets || i.contract.clauses.scope.replace_all)) errors.push('Give the scope list once: either "scope_items" or "contract.clauses.scope".');
  if (i.exclusions && i.contract && i.contract.clauses && i.contract.clauses.exclusions && i.contract.clauses.exclusions.replace_all) errors.push('Give the exclusions once: either "exclusions" or "contract.clauses.exclusions".');

  // wording of every line that will land in the contract
  {
    try {
      for (const l of customLines(i)) {
        const w = wordingProblems(l, { contract: true });
        w.bad.forEach((m) => errors.push('Contract line "' + short(l) + '" ' + m + '.'));
        w.warn.forEach((m) => warnings.push('Contract line "' + short(l) + '" ' + m + '.'));
      }
    } catch (e) { /* shape errors are already reported */ }
  }

  if (need.contract) {
    for (const [k, label] of [['package', 'the package name'], ['price', 'the price'], ['start_date', 'the start date'], ['timeline', 'the timeline (for example "2 weeks")']]) if (i[k] == null || i[k] === '') missing.push(label + ' ("' + k + '")');
    const pf = pageFill(i.pages || {});
    if (pf.total == null) missing.push('the total page count ("pages.total")');
    if (pf.service == null) missing.push('the number of service pages ("pages.service")');
    if (pf.supporting == null) missing.push('the number of supporting pages ("pages.supporting")');
  }
  return { errors, warnings, missing };
}
const short = (s) => (s.length > 70 ? s.slice(0, 67) + '...' : s);

/* total = 1 home page + service + supporting + 3 legal pages */
function pageFill(p) {
  p = p || {};
  let { total, service, supporting } = p;
  total = total == null ? null : total; service = service == null ? null : service; supporting = supporting == null ? null : supporting;
  if (total != null && service != null && supporting == null) supporting = total - 4 - service;
  else if (total != null && supporting != null && service == null) service = total - 4 - supporting;
  else if (total == null && service != null && supporting != null) total = 4 + service + supporting;
  if (total != null && service != null && supporting != null) {
    if (supporting < 0 || service < 0) return { error: 'The page counts do not add up. A site is 1 home page + service pages + supporting pages + 3 legal pages (' + total + ' is too small).' };
    if (total !== 4 + service + supporting) return { error: 'The page counts do not add up: 1 home page + ' + service + ' service pages + ' + supporting + ' supporting pages + 3 legal pages is ' + (4 + service + supporting) + ', not ' + total + '.' };
  }
  return { total, service, supporting };
}

/* ===================================================================== the custom contract */
const parseBody = (body) => {
  const header = [], clauses = [];
  let cur = null;
  for (const raw of String(body).split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (/^## /.test(line)) { cur = { heading: line.slice(3).trim(), lines: [] }; clauses.push(cur); } else if (cur) cur.lines.push(line); else header.push(line);
  }
  return { header, clauses };
};
const serialize = ({ header, clauses }) => [...header, ...clauses.flatMap((c) => ['## ' + c.heading, ...c.lines])].join('\n');
const titleOf = (h) => h.replace(/^\d+\.\s*/, '').trim();
const numOf = (h) => { const m = /^(\d+)\./.exec(h); return m ? Number(m[1]) : null; };
const bullet = (l) => (/^- /.test(l) ? l : '- ' + l);
const clauseFor = (clauses, key) => { const w = CLAUSE_WORDS[key].toLowerCase(); return clauses.find((c) => titleOf(c.heading).toLowerCase().startsWith(w)); };
const clone = (p) => ({ header: p.header.slice(), clauses: p.clauses.map((c) => ({ heading: c.heading, lines: c.lines.slice() })) });

/* the merged set of clause changes: the shortcuts on the top level plus contract.clauses */
function clauseOps(i) {
  const ops = {};
  const get = (k) => (ops[k] = ops[k] || {});
  const c = (i.contract && i.contract.clauses) || {};
  for (const [k, v] of Object.entries(c)) Object.assign(get(k), v);
  if (i.scope_items && i.scope_items.length) get('scope').replace_bullets = i.scope_items;
  if (i.extra_deliverables && i.extra_deliverables.length) get('scope').add = (get('scope').add || []).concat(i.extra_deliverables);
  if (i.exclusions && i.exclusions.length) get('exclusions').add = (get('exclusions').add || []).concat(i.exclusions);
  return ops;
}
function newClauses(i) {
  const list = ((i.contract && i.contract.new_clauses) || []).map((n) => ({ heading: titleOf(trimmed(n.heading)), lines: n.lines.map(trimmed).filter(Boolean) }));
  const unusual = (i.unusual || []).map(trimmed).filter(Boolean);
  if (unusual.length) list.push({ heading: 'Special Terms', lines: unusual });
  return list;
}
/* every line the owner side adds, for the wording check */
function customLines(i) {
  const out = [];
  for (const v of Object.values(clauseOps(i))) for (const op of ['add', 'replace_bullets', 'replace_all']) if (v[op]) out.push(...strList(v[op], 'x', []));
  for (const n of newClauses(i)) out.push(n.heading, ...n.lines);
  const s = i.contract && i.contract.payment && i.contract.payment.schedule;
  if (s) for (const m of s) out.push(String(m.label || ''), String(m.due || ''));
  return out.filter(Boolean);
}

/* Fill the template's own blanks (pages, timeline) from the file. Returns the new body text and a list of what was filled. */
function fillBlanks(body, i) {
  const pf = pageFill(i.pages || {});
  const values = { total_pages: pf.total, service_pages: pf.service, supporting_pages: pf.supporting, timeline: trimmed(i.timeline) || null };
  const filled = [];
  let out = body;
  for (const [key, hint] of Object.entries(Template.BLANK_HINTS)) {
    const v = values[key];
    if (v == null || v === '') continue;
    const marker = C.blankMarker(hint);
    if (out.includes(marker)) { out = out.split(marker).join(String(v)); filled.push(key); }
  }
  return { body: out, filled };
}

/* The whole custom contract: template text as the base, his clauses untouched unless the file changes them.
   Returns { body, changes, filled, blanks }. `changes` is what differs from the template (blanks filled in first). */
function buildContract(baseBody, i) {
  const fillRes = fillBlanks(baseBody, i);
  const base = parseBody(fillRes.body);
  const p = clone(base);
  applyTerms(p, i);
  const price = typeof i.price === 'number' ? i.price : null;

  // payment
  const pay = clauseFor(p.clauses, 'payment');
  const sched = i.contract && i.contract.payment && i.contract.payment.schedule;
  const dep = typeof i.deposit_amount === 'number' ? i.deposit_amount : null;
  if ((sched || (dep != null && price != null && Math.abs(dep - price / 2) > 0.005)) && price != null) {
    if (!pay) throw input_('The template has no Payment Terms clause, so the payment change cannot be placed.');
    const iDep = pay.lines.findIndex((l) => /^- \*\*Deposit:\*\*/.test(l)), iBal = pay.lines.findIndex((l) => /^- \*\*Balance:\*\*/.test(l));
    if (iDep < 0 || iBal < 0) throw input_('The Payment Terms clause in the template no longer has the Deposit and Balance lines this script looks for. Edit the clause by hand with contract.clauses.payment.replace_bullets.');
    let lines;
    if (sched) lines = sched.map((m) => '- **' + trimmed(m.label) + ':** ' + money(m.amount) + ', ' + trimmed(m.due) + '.');
    else {
      const pct = (dep / price) * 100;
      lines = ['- **Deposit:** A ' + (Math.abs(pct - Math.round(pct)) < 0.005 && dep > 0 ? Math.round(pct) + '% deposit of ' : 'deposit of ') + money(dep) + ' is required upfront, before any work begins.',
        '- **Balance:** The remaining ' + money(price - dep) + ' is due on launch, before final handover.'];
    }
    pay.lines.splice(iDep, Math.max(iBal, iDep) - iDep + 1, ...lines);
  }

  // clause changes
  for (const [key, op] of Object.entries(clauseOps(i))) {
    if (key === 'payment' && op.add == null && op.replace_bullets == null && op.replace_all == null) continue;
    const cl = clauseFor(p.clauses, key);
    if (!cl) throw input_('The template has no "' + CLAUSE_WORDS[key] + '" clause to change.');
    if (op.replace_all) cl.lines = op.replace_all.map(trimmed).filter(Boolean);
    if (op.replace_bullets) {
      const at = cl.lines.findIndex((l) => /^- /.test(l));
      const rest = cl.lines.filter((l) => !/^- /.test(l));
      const nb = op.replace_bullets.map(trimmed).filter(Boolean).map(bullet);
      if (at < 0) cl.lines = rest.concat(nb);
      else { const before = cl.lines.slice(0, at).filter((l) => !/^- /.test(l)); cl.lines = before.concat(nb, cl.lines.slice(at).filter((l) => !/^- /.test(l))); }
    }
    if (op.add) cl.lines = cl.lines.concat(op.add.map(trimmed).filter(Boolean).map(bullet));
  }

  // new clauses go in front of the Agreement clause, then everything after the last standard clause is renumbered
  const extra = newClauses(i);
  if (extra.length) {
    let at = p.clauses.findIndex((c) => titleOf(c.heading).toLowerCase().startsWith('agreement'));
    if (at < 0) at = p.clauses.length;
    p.clauses.splice(at, 0, ...extra.map((n) => ({ heading: n.heading, lines: n.lines.map(bullet) })));
    let n = 0;
    for (let k = 0; k < at; k++) n = Math.max(n, numOf(p.clauses[k].heading) || 0);
    for (let k = at; k < p.clauses.length; k++) p.clauses[k].heading = ++n + '. ' + titleOf(p.clauses[k].heading);
  }
  const body = serialize(p);
  return { body, changes: diffClauses(base, p), filled: fillRes.filled, blanks: C.blanks(body) };
}

/* A custom deal's delay and pause numbers: the default sentence lines of Timeline And Delays and Pausing the Project are swapped for the same
   lines with the deal's numbers. Untouched when the file has none of the five fields. */
function termOverrides(i) {
  const t = {};
  for (const [k, [key]] of Object.entries(TERM_FIELDS)) if (typeof i[k] === 'number') t[key] = i[k];
  return t;
}
function applyTerms(p, i) {
  const t = termOverrides(i);
  if (!Object.keys(t).length) return;
  const was = Template.termClauseLines(), now = Template.termClauseLines(t);
  for (const title of Object.keys(was)) {
    const cl = p.clauses.find((c) => titleOf(c.heading).toLowerCase() === title.toLowerCase());
    if (!cl) throw input_('The template has no "' + title + '" clause, so the delay and pause numbers cannot be placed. Edit the clause by hand with contract.clauses.');
    was[title].forEach((line, n) => {
      const at = cl.lines.indexOf(line);
      if (at < 0) throw input_('The "' + title + '" clause no longer has the standard delay and pause line this script looks for ("' + line.slice(0, 60) + '..."). Edit it by hand with contract.clauses.');
      cl.lines[at] = now[title][n];
    });
  }
}

function diffClauses(base, fin) {
  const out = { changed: [], added: [], removed: [], renumbered: [], unchanged: [] };
  for (const f of fin.clauses) {
    const b = base.clauses.find((c) => titleOf(c.heading) === titleOf(f.heading));
    if (!b) { out.added.push({ heading: f.heading, lines: f.lines }); continue; }
    const added = f.lines.filter((l) => !b.lines.includes(l)), removed = b.lines.filter((l) => !f.lines.includes(l));
    if (added.length || removed.length) out.changed.push({ heading: f.heading, added, removed });
    else if (numOf(f.heading) !== numOf(b.heading)) out.renumbered.push({ heading: f.heading, was: b.heading });
    else out.unchanged.push(f.heading);
  }
  for (const b of base.clauses) if (!fin.clauses.some((f) => titleOf(f.heading) === titleOf(b.heading))) out.removed.push({ heading: b.heading });
  return out;
}
function describeChanges(ch, filled) {
  const L = [];
  const any = ch.changed.length || ch.added.length || ch.removed.length;
  L.push(any ? 'Clauses that DIFFER from your template:' : 'No clause differs from your template. It is your standard text.');
  for (const c of ch.changed) {
    L.push('  ' + c.heading + ' (changed)');
    c.added.forEach((l) => L.push('    ADDED:   ' + l.replace(/^- /, '')));
    c.removed.forEach((l) => L.push('    REMOVED: ' + l.replace(/^- /, '')));
  }
  for (const c of ch.added) { L.push('  ' + c.heading + ' (NEW clause)'); c.lines.forEach((l) => L.push('    ADDED:   ' + l.replace(/^- /, ''))); }
  for (const c of ch.removed) L.push('  ' + c.heading + ' (REMOVED)');
  if (ch.renumbered.length) L.push('  Only renumbered: ' + ch.renumbered.map((r) => titleOf(r.heading) + ' (was clause ' + numOf(r.was) + ', now ' + numOf(r.heading) + ')').join('; '));
  L.push('Your exact template wording is kept in: ' + (ch.unchanged.length ? ch.unchanged.join('; ') : '(none)'));
  if (filled && filled.length) L.push('Blanks filled from the call: ' + filled.map((k) => k.replace(/_/g, ' ')).join(', '));
  return L;
}

/* ===================================================================== form answers and notes */
const listOf = (v) => (Array.isArray(v) ? v : isStr(v) ? v.split(/\r?\n/) : []);
function formAnswers(i) {
  const a = {}, warnings = [];
  const set = (k, v) => { if (v == null || v === '' || (Array.isArray(v) && !v.length)) return; a[k] = v; };
  set('business_name', trimmed(i.business_name)); set('owner_name', trimmed(i.contact_name));
  set('phone', trimmed(i.site_phone)); set('email', trimmed(i.site_email));
  const addr = trimmed(i.address);
  if (addr) set('address', [addr, trimmed(i.city), trimmed(i.state)].filter(Boolean).join(', '));
  set('main_city', trimmed(i.city));
  const city = trimmed(i.city).toLowerCase();
  set('other_cities', (i.service_areas || []).filter((x) => x.trim().toLowerCase() !== city && x.trim().toLowerCase() !== (city + ', ' + trimmed(i.state)).toLowerCase()));
  set('services', i.services); set('top_services', i.top_services);
  set('current_site', trimmed(i.website));
  for (const [k, raw] of Object.entries(i.form_answers || {})) {
    const qid = k.replace(/__alt$/, ''), q = Form.QUESTIONS[qid];
    if (!q) continue;
    if (k.endsWith('__alt')) { if (raw === true || String(raw).toLowerCase() === 'yes') a[k] = 'yes'; continue; }
    let v = raw;
    if (q.type === 'list') v = listOf(raw).map(trimmed).filter(Boolean);
    else if (q.type === 'links') v = (Array.isArray(raw) ? raw : [raw]).map((x) => trimmed(x)).filter(Boolean);
    else if (q.type === 'multi') v = (Array.isArray(raw) ? raw : [raw]).map((x) => (q.options || []).find((o) => o.toLowerCase() === trimmed(x).toLowerCase()) || trimmed(x));
    else if (q.type === 'choice') v = (q.options || []).find((o) => o.toLowerCase() === trimmed(raw).toLowerCase()) || trimmed(raw);
    else if (q.type === 'yesno') v = raw === true ? 'yes' : raw === false ? 'no' : trimmed(raw).toLowerCase();
    else v = trimmed(raw);
    set(k, v);
  }
  const clean = Form.cleanAnswers(a);
  for (const k of Object.keys(a)) {
    const q = Form.QUESTIONS[k.replace(/__alt$/, '')];
    if (!(k in clean)) warnings.push('The answer for "' + q.label + '" was not accepted' + (q.options ? ' (it must be one of: ' + q.options.join(' | ') + ')' : '') + '. It was left blank.');
    else if (Array.isArray(a[k]) && clean[k].length < a[k].length) warnings.push('"' + q.label + '": only the first ' + clean[k].length + ' items fit, the rest were left out.');
  }
  return { answers: clean, warnings };
}

function notesBlock(i, pf) {
  const L = [NOTES_START];
  const add = (k, v) => { if (v != null && v !== '' && !(Array.isArray(v) && !v.length)) L.push(k + ': ' + (Array.isArray(v) ? v.join('; ') : v)); };
  add('Contact', [i.contact_name, i.email, i.phone].filter(Boolean).join(', '));
  add('Address', [i.address, i.city, i.state].filter(Boolean).join(', '));
  add('Website', i.website);
  add('Services', i.services); add('Top services', i.top_services); add('Service areas', i.service_areas);
  add('Package', i.package); add('Price', typeof i.price === 'number' ? money(i.price) + ' once off' : null);
  if (typeof i.price === 'number') add('Deposit', (typeof i.deposit_amount === 'number' ? money(i.deposit_amount) : money(i.price / 2)) + (i.deposit_paid ? ' (paid)' : ' (not marked paid yet)'));
  add('Start date', i.start_date); add('Timeline', i.timeline);
  if (Object.keys(termOverrides(i)).length) add('Delay and pause terms (custom)', Object.entries(termOverrides(i)).map(([k, v]) => k.replace(/_/g, ' ') + ' ' + v).join(', '));
  if (pf && pf.total != null) add('Pages', pf.total + ' in all (1 home, ' + (pf.service == null ? '?' : pf.service) + ' service, ' + (pf.supporting == null ? '?' : pf.supporting) + ' supporting, 3 legal)');
  add('Custom scope', i.scope_items); add('Extra deliverables', i.extra_deliverables); add('Exclusions agreed', i.exclusions); add('Unusual terms agreed', i.unusual);
  if (i.call_notes && i.call_notes.length) { L.push('From the discovery call:'); i.call_notes.forEach((n) => L.push('- ' + n)); }
  L.push(NOTES_END);
  return L.join('\n');
}
function mergeNotes(existing, block) {
  const e = existing || '';
  const s = e.indexOf(NOTES_START), t = e.indexOf(NOTES_END);
  if (s >= 0 && t > s) return (e.slice(0, s) + block + e.slice(t + NOTES_END.length)).trim();
  return e.trim() ? e.trim() + '\n\n' + block : block;
}

/* ===================================================================== talking to the app */
function loadEnv(file) {
  const out = {};
  if (file && fs.existsSync(file)) {
    for (const raw of fs.readFileSync(file, 'utf8').replace(/^﻿/, '').split(/\r?\n/)) {
      const m = /^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*?)\s*$/.exec(raw);
      if (!m || raw.trim().startsWith('#')) continue;
      out[m[1]] = m[2].replace(/^(["'])(.*)\1$/, '$2');
    }
  }
  return out;
}
class Api {
  constructor(base, password) { this.base = base.replace(/\/+$/, ''); this.password = password; this.sid = ''; }
  async raw(method, p, body) {
    let res;
    try {
      res = await fetch(this.base + p, { method, headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(this.sid ? { Cookie: this.sid } : {}) },
        body: body !== undefined ? JSON.stringify(body) : undefined, redirect: 'manual', signal: AbortSignal.timeout(45000) });
    } catch (e) {
      throw new Stop(EXIT.LOGIN, 'Could not reach ' + this.base + '. Check APP_URL in scripts/.onboard.env and your internet connection.');
    }
    const sc = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
    for (const c of sc) { const m = /^sid=([^;]*)/.exec(c); if (m) this.sid = m[1] ? 'sid=' + m[1] : ''; }
    const text = await res.text();
    let json = null; try { json = JSON.parse(text); } catch (e) { /* not JSON */ }
    return { status: res.status, json, text };
  }
  async login() {
    const r = await this.raw('POST', '/api/login', { password: this.password });
    if (r.status === 429) throw new Stop(EXIT.LOGIN, 'The app says too many wrong tries. Wait 10 minutes, then run it again.');
    if (r.status === 401) throw new Stop(EXIT.LOGIN, 'The owner password in scripts/.onboard.env was not accepted.');
    if (r.status !== 200 || !this.sid) throw new Stop(EXIT.LOGIN, 'Signing in failed (the app answered ' + r.status + '). Check APP_URL points at the Lead Tracker.');
  }
  async call(method, p, body) {
    const r = await this.raw(method, p, method === 'GET' || method === 'DELETE' ? undefined : body || {});
    if (r.status === 401) throw new Stop(EXIT.LOGIN, 'The owner session ended. Run the command again.');
    if (r.status >= 400) throw new ApiError(r.status, (r.json && r.json.error) || 'The app answered ' + r.status + '.', r.json || {});
    return r.json;
  }
  async logout() { try { await this.raw('POST', '/api/logout', {}); } catch (e) { /* the session simply expires */ } }
}

/* ===================================================================== finding the client */
function matchClients(list, i) {
  if (i.client_id != null) { const c = list.find((x) => Number(x.id) === Number(i.client_id)); return { client: c || null, error: c ? null : 'There is no client with id ' + i.client_id + '.' }; }
  const em = normEmail(i.email), nm = normName(i.business_name);
  const byEmail = em ? list.filter((x) => normEmail(x.email) === em) : [];
  const byName = nm ? list.filter((x) => normName(x.business_name) === nm) : [];
  const both = byEmail.filter((x) => byName.some((y) => y.id === x.id));
  if (both.length === 1) return { client: both[0] };
  if (byEmail.length || byName.length) {
    const c = byEmail[0] || byName[0];
    const why = byEmail.length && byName.length ? 'the email matches ' + byEmail[0].business_name + ' and the business name matches ' + byName[0].business_name + ', two different clients'
      : byEmail.length ? 'that email already belongs to "' + c.business_name + '" (id ' + c.id + '), but the business name is different'
        : 'a client called "' + c.business_name + '" (id ' + c.id + ') already exists with a different email (' + c.email + ')';
    return { client: null, conflict: 'Stopped to avoid a duplicate: ' + why + '. If it is the same client, add "client_id": ' + c.id + ' to the file (or use --client-id ' + c.id + ') and run again. If it is a different client, change the email or name.' };
  }
  return { client: null };
}
async function resolveRef(api, flags, input) {
  const list = (await api.call('GET', '/api/clients')).clients;
  const i = input || {};
  const id = flags['client-id'] || flags.id || i.client_id;
  const email = flags.email || i.email, business = flags.business || i.business_name;
  let hits;
  if (id) hits = list.filter((c) => Number(c.id) === Number(id));
  else if (email) hits = list.filter((c) => normEmail(c.email) === normEmail(email));
  else if (business) hits = list.filter((c) => normName(c.business_name) === normName(business));
  else throw input_('Say which client: give a JSON file, or --client-id N, --email x or --business "name".');
  if (!hits.length) throw new Stop(EXIT.STOP, 'No client found for ' + (id ? 'id ' + id : email ? email : '"' + business + '"') + '. Run create-client or onboard first.');
  if (hits.length > 1) throw new Stop(EXIT.STOP, 'More than one client matches. Use --client-id N. Matches: ' + hits.map((c) => c.id + ' ' + c.business_name).join('; '));
  return hits[0];
}

/* ===================================================================== steps (each one is safe to run again) */
function makeCtx(flags, input, api) { return { flags, input, api, steps: [], notes: [], warnings: [], out: { dry: !!flags['dry-run'] } }; }
const say = (ctx, msg) => { ctx.steps.push(msg); if (!ctx.flags.json) console.log(msg); };

async function stepClient(ctx, i, { allowCreate }) {
  const list = (await ctx.api.call('GET', '/api/clients')).clients;
  const m = matchClients(list, i);
  if (m.error) throw new Stop(EXIT.STOP, m.error);
  if (m.conflict) throw new Stop(EXIT.STOP, m.conflict);
  if (m.client) {
    ctx.client = m.client; ctx.out.client_created = false;
    say(ctx, 'Client: already exists (id ' + m.client.id + ', ' + m.client.business_name + '). Nothing duplicated, the record will be updated.');
    return;
  }
  if (!allowCreate) throw new Stop(EXIT.STOP, 'No client with that business name and email exists yet. Run create-client or onboard first.');
  const body = { name: trimmed(i.contact_name), business_name: trimmed(i.business_name), email: trimmed(i.email), phone: trimmed(i.phone) || undefined, website: trimmed(i.website) || undefined,
    package: trimmed(i.package) || undefined, price: i.price, start_date: i.start_date };
  const r = await ctx.api.call('POST', '/api/clients', body);
  ctx.client = r.client; ctx.invite = { token: r.invite_token, expires: r.invite_expires, link: ctx.base + '/#/invite/' + r.invite_token };
  ctx.out.client_created = true;
  say(ctx, 'Client: created (id ' + r.client.id + ', ' + r.client.business_name + ') with the standard project stages and to-dos.');
}

async function stepProfile(ctx, i) {
  const c = ctx.client;
  const pf = pageFill(i.pages || {});
  const body = {};
  const want = { name: trimmed(i.contact_name), phone: trimmed(i.phone), website: trimmed(i.website), package: trimmed(i.package), working_on: trimmed(i.working_on) };
  for (const [k, v] of Object.entries(want)) if (v && (c[k] || '') !== v) body[k] = v;
  if (typeof i.price === 'number' && Number(c.price) !== i.price) body.price = i.price;
  if (i.start_date && c.start_date !== i.start_date) body.start_date = i.start_date;
  const block = notesBlock(i, pf);
  const merged = mergeNotes(c.notes, block);
  if (merged.length > 4000) throw input_('The profile notes are too long for the notes box (4,000 characters). Shorten call_notes.');
  if ((c.notes || '') !== merged) body.notes = merged;
  const fields = Object.keys(body).filter((k) => k !== 'notes');
  if (!Object.keys(body).length) say(ctx, 'Profile: already up to date.');
  else {
    const r = await ctx.api.call('PATCH', '/api/clients/' + c.id, body);
    ctx.client = r.client;
    say(ctx, 'Profile: ' + (fields.length ? 'updated ' + fields.join(', ') + (body.notes ? ' and the notes block' : '') : 'notes block written') + '.');
    if (body.start_date && !ctx.out.client_created) ctx.warnings.push('The start date changed. The project stage dates were set when the client was created and were not moved. Adjust them on the client page if needed.');
  }
}

async function stepForm(ctx, i) {
  const { answers, warnings } = formAnswers(i);
  warnings.forEach((w) => ctx.warnings.push(w));
  if (!Object.keys(answers).length) { say(ctx, 'Onboarding form: nothing to fill in.'); ctx.out.form = { filled: [], kept: [] }; return; }
  try {
    const r = await ctx.api.call('POST', '/api/clients/' + ctx.client.id + '/form/prefill', { answers });
    ctx.out.form = r;
    say(ctx, 'Onboarding form: ' + r.filled.length + ' question' + (r.filled.length === 1 ? '' : 's') + ' filled in' + (r.kept.length ? ', ' + r.kept.length + ' already answered by the client and left alone' : '') + '. The rest is blank for the client.');
  } catch (e) {
    if (e instanceof ApiError && e.status === 409) { ctx.out.form = { filled: [], kept: [], refused: e.message }; say(ctx, 'Onboarding form: ' + e.message); } else if (e instanceof ApiError && e.status === 404) {
      ctx.warnings.push('The live app does not have the form pre-fill route yet (deploy the latest src/contracts.js). The form was left empty.'); ctx.out.form = { filled: [], kept: [] };
    } else throw e;
  }
}

async function stepTodos(ctx, i) {
  const todos = i.todos || [];
  if (!todos.length) { ctx.out.todos_created = []; return; }
  const cur = await ctx.api.call('GET', '/api/clients/' + ctx.client.id);
  const made = [];
  for (const t of todos) {
    const title = trimmed(t.title), assignee = t.assignee || 'client';
    if (cur.tasks.some((x) => x.assignee === assignee && x.title.trim().toLowerCase() === title.toLowerCase())) continue;
    await ctx.api.call('POST', '/api/clients/' + ctx.client.id + '/tasks', { title, detail: trimmed(t.detail) || undefined, assignee, due_date: t.due_date || undefined, client_visible: t.client_visible === false ? false : undefined });
    made.push(title);
  }
  ctx.out.todos_created = made;
  say(ctx, 'Custom to-dos: ' + (made.length ? made.length + ' added (' + made.join('; ') + ')' : 'none new, they were all there already') + '.');
}

/* the contract: new draft, update of an existing draft, or leave a sent/signed one alone */
async function stepContract(ctx, i, { send }) {
  const id = ctx.client.id;
  let ov = await ctx.api.call('GET', '/api/clients/' + id + '/contract');
  let cur = ov.contract;
  const clientNow = (await ctx.api.call('GET', '/api/clients/' + id)).client;
  const today = isoToday();
  let base;
  if (!cur) {
    const made = await ctx.api.call('POST', '/api/clients/' + id + '/contract', { source: 'template' });
    cur = made.contract;
    base = cur.body; // the live template, exactly as the server built it
    const local = Template.build(clientNow, today, cur.version).body.split('\n').filter((l) => !/^(Reference|Date): /.test(l)).join('\n');
    if (local !== base.split('\n').filter((l) => !/^(Reference|Date): /.test(l)).join('\n')) ctx.warnings.push('The live app builds a different contract template than this folder (src/contract-template.js). I used the live one. Deploy so they match.');
    ctx.out.contract_created = true;
  } else {
    const lines = cur.body.split('\n');
    const local = Template.build(clientNow, today, cur.version).body.split('\n');
    base = local.map((l) => (/^Reference: /.test(l) ? lines.find((x) => /^Reference: /.test(x)) || l : /^Date: /.test(l) ? lines.find((x) => /^Date: /.test(x)) || l : l)).join('\n');
    ctx.out.contract_created = false;
  }
  const built = buildContract(base, i);
  ctx.out.contract = { version: cur.version, changes: built.changes, filled: built.filled, blanks: built.blanks, status: cur.status };

  if (cur.status === 'draft') {
    if (cur.body !== built.body) { await ctx.api.call('PATCH', '/api/clients/' + id + '/contract', { body: built.body }); say(ctx, 'Contract: draft ' + (ctx.out.contract_created ? 'written' : 'updated') + ' (version ' + cur.version + ').'); } else say(ctx, 'Contract: the draft was already exactly this.');
  } else {
    if (cur.body !== built.body) throw new Stop(EXIT.STOP, 'The contract is already ' + cur.status + ' and this file would produce different text. ' + (cur.status === 'sent' ? 'Run withdraw-contract first (the client has not signed), then run this again.' : 'A signed contract is locked. Void it on the client page and write a new version if the deal changed.'));
    say(ctx, 'Contract: already ' + cur.status + ', and it matches this file. Left alone.');
    ctx.out.contract.status = cur.status;
    return;
  }
  ctx.out.contract.sent = false;
  if (built.blanks.length) { ctx.out.contract.blocked = [...new Set(built.blanks)]; return; }
  if (send) {
    await ctx.api.call('POST', '/api/clients/' + id + '/contract/send');
    ctx.out.contract.sent = true; ctx.out.contract.status = 'sent';
    say(ctx, 'Contract: SENT to the client portal. The "Sign your agreement" to-do was added for them.');
  }
}

async function stepDeposit(ctx, i, flags) {
  const want = flags.undo ? false : i.deposit_paid === true;
  if (!want && !flags.undo) { ctx.out.deposit = { received: !!ctx.client.deposit_received, changed: false }; return; }
  const note = flags.note || trimmed(i.deposit_note) || undefined;
  const r = await ctx.api.call('PUT', '/api/clients/' + ctx.client.id + '/contract/deposit', { received: want, ...(note ? { note } : {}) });
  ctx.out.deposit = { received: r.deposit.received, changed: true };
  say(ctx, 'Deposit: marked ' + (want ? 'received' : 'NOT received') + (note ? ' (note saved)' : '') + '. The client only sees a tick.');
}

async function stepInvite(ctx, flags, { force }) {
  const c = ctx.client;
  if (ctx.invite) { say(ctx, 'Invite link: made (valid 7 days, works once).'); return; }
  const fresh = (await ctx.api.call('GET', '/api/clients/' + c.id)).client;
  if (!force && fresh.has_password) { ctx.out.invite_note = 'The client already set a password and can sign in. No invite link needed.'; say(ctx, 'Invite link: ' + ctx.out.invite_note); return; }
  if (!force && fresh.invite === 'pending' && !flags['new-invite']) {
    ctx.out.invite_note = 'An invite link was made earlier and is still valid. A link can only be shown once, when it is made. To make a new one (it replaces the old), run: get-invite-link or add --new-invite.';
    say(ctx, 'Invite link: ' + ctx.out.invite_note); return;
  }
  const r = await ctx.api.call('POST', '/api/clients/' + c.id + '/invite');
  ctx.invite = { token: r.invite_token, expires: r.invite_expires, link: ctx.base + '/#/invite/' + r.invite_token };
  say(ctx, 'Invite link: made (valid 7 days, works once). Any earlier link no longer works.');
}

/* ===================================================================== reports */
async function snapshot(ctx) {
  const id = ctx.client.id;
  const d = await ctx.api.call('GET', '/api/clients/' + id);
  const ov = await ctx.api.call('GET', '/api/clients/' + id + '/contract');
  const answers = d.form.answers || {};
  const prog = Form.progress(answers);
  const clientTasks = d.tasks.filter((t) => t.assignee === 'client');
  return {
    id, business: d.client.business_name, contact: d.client.name, email: d.client.email, package: d.client.package, price: d.client.price, start_date: d.client.start_date,
    stage: (d.stages.find((s) => s.status === 'current') || {}).name || null,
    contract: ov.contract ? { status: ov.contract.status, version: ov.contract.version, blanks: ov.contract.blanks, signed_name: ov.contract.signed_name, signed_at: ov.contract.signed_at } : null,
    deposit: ov.deposit.received ? 'received' : 'not marked received',
    form: { status: d.form.status, answered: prog.reduce((a, s) => a + s.answered, 0), total: prog.reduce((a, s) => a + s.total, 0), sections: prog },
    client_todos: clientTasks.map((t) => ({ title: t.title, done: t.done })), owner_todos: d.tasks.filter((t) => t.assignee === 'owner').map((t) => ({ title: t.title, done: t.done })),
    invite: d.client.invite, has_password: d.client.has_password, unread_messages: d.unread, last_login_at: d.client.last_login_at,
  };
}

function summaryText(ctx, s) {
  const L = ['', '=== ONBOARDING SUMMARY: ' + s.business + ' ===',
    'Client: ' + (ctx.out.client_created ? 'created' : 'existing') + ', id ' + s.id + ', contact ' + s.contact + ' (' + s.email + ')',
    'Deal: ' + (s.package || '(no package)') + ', ' + (s.price != null ? money(s.price) : '(no price)') + ', starts ' + (s.start_date || '(no start date)') + ', now at stage "' + (s.stage || '-') + '"'];
  const k = s.contract;
  L.push('Contract: ' + (k ? k.status.toUpperCase() + ' (version ' + k.version + ')' + (k.status === 'signed' ? ', signed by ' + k.signed_name : '') : 'none'));
  if (ctx.out.contract && ctx.out.contract.changes) { L.push(...describeChanges(ctx.out.contract.changes, ctx.out.contract.filled).map((x) => '  ' + x)); }
  if (ctx.out.contract && ctx.out.contract.blocked) L.push('  NOT SENT. These blanks are still in the contract: ' + ctx.out.contract.blocked.join(' '));
  L.push('Deposit: ' + s.deposit);
  L.push('Onboarding form: ' + s.form.answered + ' of ' + s.form.total + ' questions answered (' + s.form.status + '). The client sees these as Step ' + C.STEP_FORM + ', and the agreement as Step ' + C.STEP_CONTRACT + '.');
  L.push('Client to-dos (' + s.client_todos.length + '): ' + s.client_todos.map((t) => (t.done ? '[done] ' : '') + t.title).join('; '));
  if (ctx.out.todos_created && ctx.out.todos_created.length) L.push('  Added for this client: ' + ctx.out.todos_created.join('; '));
  if (ctx.warnings.length) { L.push('Warnings:'); ctx.warnings.forEach((w) => L.push('  - ' + w)); }
  L.push('');
  if (ctx.invite) {
    L.push('PORTAL INVITE LINK (send it to ' + s.email + ', valid 7 days, works once):', ctx.invite.link);
    L.push('When they open it they choose a password and land on their project page. The first thing they see is "' + (s.client_todos[0] || {}).title + '" and the agreement waiting to be signed.');
  } else L.push('Portal invite link: ' + (ctx.out.invite_note || 'none made this time.'));
  return L.join('\n');
}

/* ===================================================================== commands */
function dryRunReport(ctx, i, need) {
  const v = validate(i, need);
  const pf = pageFill(i.pages || {});
  const L = ['DRY RUN: nothing was sent to the app. This is what would happen.', ''];
  L.push('Client: find "' + (i.business_name || '?') + '" / ' + (i.email || '?') + ' (a client with both would be updated, never duplicated); otherwise create it, with the standard stages and to-dos.');
  const fields = ['contact_name', 'phone', 'website', 'package', 'price', 'start_date', 'working_on'].filter((k) => i[k] != null && i[k] !== '');
  L.push('Profile fields set: ' + (fields.join(', ') || '(none)') + ', plus the owner-only notes block.');
  const { answers, warnings } = formAnswers(i);
  L.push('Onboarding form: would fill ' + Object.keys(answers).length + ' empty question(s): ' + (Object.keys(answers).map((k) => Form.QUESTIONS[k.replace(/__alt$/, '')].label.replace(/\?$/, '')).join('; ') || 'none') + ' (answers the client already typed are never replaced).');
  L.push('Custom to-dos: ' + ((i.todos || []).map((t) => t.title).join('; ') || 'none'));
  if (need.contract && !v.errors.length) {
    let built = null;
    try {
      const client = { name: i.contact_name, business_name: i.business_name, package: i.package || null, price: typeof i.price === 'number' ? i.price : null, start_date: i.start_date || null };
      built = buildContract(Template.build(client, isoToday(), 1).body, i);
    } catch (e) { if (e instanceof Stop) v.errors.push(e.message); else throw e; }
    if (built) {
      L.push('', 'Contract (built from your template):', ...describeChanges(built.changes, built.filled).map((x) => '  ' + x));
      L.push(built.blanks.length ? '  Would NOT be sent, blanks left: ' + [...new Set(built.blanks)].join(' ') : (ctx.flags['no-send'] || i.send_contract === false ? '  Would be built but not sent (you asked for that).' : '  No blanks left. It would be sent to the portal.'));
    }
  }
  L.push(i.deposit_paid === true ? 'Deposit: would be marked received.' : 'Deposit: not touched.');
  L.push('Invite link: made for a new client, and shown once.');
  if (warnings.length || v.warnings.length) { L.push('', 'Warnings:'); [...v.warnings, ...warnings].forEach((w) => L.push('  - ' + w)); }
  if (v.missing.length) { L.push('', 'Still missing for the contract (it would be created with blanks and not sent): ' + v.missing.join('; ')); }
  if (v.errors.length) { L.push('', 'PROBLEMS (the real run would stop here, exit code 2):'); v.errors.forEach((e) => L.push('  - ' + e)); }
  return { text: L.join('\n'), errors: v.errors, missing: v.missing, pf };
}

const COMMANDS = {
  'onboard': { file: true, need: { client: true, contract: true } },
  'create-client': { file: true, need: { client: true } },
  'set-profile': { file: true, need: { client: true } },
  'create-contract': { file: true, need: { client: true, contract: true } },
  'send-contract': { file: false, need: {} },
  'withdraw-contract': { file: false, need: {} },
  'mark-deposit': { file: false, need: {} },
  'get-invite-link': { file: false, need: {} },
  'status': { file: false, need: {} },
};

function parseArgs(argv) {
  const flags = {}, pos = [];
  const withValue = ['env', 'client-id', 'id', 'email', 'business', 'note'];
  for (let n = 0; n < argv.length; n++) {
    const a = argv[n];
    if (a.startsWith('--')) {
      const k = a.slice(2);
      if (withValue.includes(k)) { if (n + 1 >= argv.length) throw input_('--' + k + ' needs a value.'); flags[k] = argv[++n]; } else flags[k] = true;
    } else pos.push(a);
  }
  return { flags, pos };
}
function readJsonArg(arg, required) {
  let text;
  if (arg === '-' || (arg == null && required && !process.stdin.isTTY)) text = fs.readFileSync(0, 'utf8');
  else if (arg != null && /\.json$/i.test(arg)) { if (!fs.existsSync(arg)) throw input_('The file ' + arg + ' does not exist.'); text = fs.readFileSync(arg, 'utf8'); } else if (required) throw input_('Give a JSON file (or - to read it from standard input).');
  else return null;
  try { return JSON.parse(text.replace(/^﻿/, '')); } catch (e) { throw input_('The JSON is not valid: ' + e.message); }
}

async function run(argv, io) {
  const { flags, pos } = parseArgs(argv);
  const cmd = pos[0];
  if (!cmd || flags.help || !COMMANDS[cmd]) {
    if (cmd && !COMMANDS[cmd]) console.error('Unknown command "' + cmd + '".');
    console.log(fs.readFileSync(__filename, 'utf8').split('\n').slice(3, 31).map((l) => l.replace(/^   ?/, '')).join('\n').replace(/\s*\*\/\s*$/, ''));
    return cmd && !COMMANDS[cmd] ? EXIT.INPUT : EXIT.OK;
  }
  const spec = COMMANDS[cmd];
  const arg = pos[1];
  const input = spec.file ? readJsonArg(arg, true) : (arg && /\.json$/i.test(arg) ? readJsonArg(arg, true) : arg === '-' ? readJsonArg('-', true) : null);

  /* ----- dry run: no network, no settings needed ----- */
  if (flags['dry-run']) {
    if (!spec.file) throw input_('--dry-run works with onboard, create-client, set-profile and create-contract.');
    const ctx = makeCtx(flags, input, null);
    const r = dryRunReport(ctx, input, spec.need);
    if (flags.json) console.log(JSON.stringify({ dry_run: true, errors: r.errors, missing: r.missing }, null, 2)); else console.log(r.text);
    return r.errors.length ? EXIT.INPUT : EXIT.OK;
  }

  if (spec.file) {
    const v = validate(input, spec.need);
    if (v.errors.length) throw input_('Nothing was changed, the file has problems:\n  - ' + v.errors.join('\n  - '));
  } else if (input) {
    const unknown = Object.keys(input).filter((k) => !KEYS.includes(k) && !k.startsWith('_'));
    if (unknown.length) throw input_('These fields are not known: ' + unknown.join(', ') + '.');
  }

  /* ----- settings and sign in ----- */
  const envFile = flags.env || path.join(__dirname, '.onboard.env');
  const env = { ...loadEnv(envFile), ...(process.env.APP_URL ? { APP_URL: process.env.APP_URL } : {}), ...(process.env.OWNER_PASSWORD ? { OWNER_PASSWORD: process.env.OWNER_PASSWORD } : {}) };
  if (!env.APP_URL || !env.OWNER_PASSWORD) throw new Stop(EXIT.LOGIN, 'Missing settings. Copy scripts/.onboard.env.example to scripts/.onboard.env and fill in APP_URL and OWNER_PASSWORD.');
  let url; try { url = new URL(env.APP_URL); } catch (e) { throw new Stop(EXIT.LOGIN, 'APP_URL is not a web address. It should look like https://your-tracker.vercel.app'); }
  if (url.protocol !== 'https:' && !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) throw new Stop(EXIT.LOGIN, 'APP_URL must start with https:// so the password is never sent in the open.');
  const api = new Api(url.origin, env.OWNER_PASSWORD);
  const ctx = makeCtx(flags, input, api);
  ctx.base = url.origin;
  if (io && io.onCtx) io.onCtx(ctx);
  await api.login();
  let code = EXIT.OK;
  try {
    const i = input || {};
    const sendWanted = !flags['no-send'] && i.send_contract !== false;
    switch (cmd) {
      case 'create-client':
        await stepClient(ctx, i, { allowCreate: true });
        await stepInvite(ctx, flags, { force: false });
        break;
      case 'set-profile':
        await stepClient(ctx, i, { allowCreate: false });
        await stepProfile(ctx, i); await stepForm(ctx, i); await stepTodos(ctx, i);
        break;
      case 'create-contract':
        await stepClient(ctx, i, { allowCreate: false });
        await stepProfile(ctx, i);
        await stepContract(ctx, i, { send: false });
        break;
      case 'onboard':
        await stepClient(ctx, i, { allowCreate: true });
        await stepProfile(ctx, i); await stepForm(ctx, i); await stepTodos(ctx, i);
        await stepContract(ctx, i, { send: sendWanted });
        await stepDeposit(ctx, i, flags);
        await stepInvite(ctx, flags, { force: false });
        break;
      case 'send-contract': {
        ctx.client = await resolveRef(api, flags, input || { business_name: arg && !/\.json$/i.test(arg) && !/@/.test(arg) ? arg : undefined, email: arg && /@/.test(arg) ? arg : undefined });
        const ov = await api.call('GET', '/api/clients/' + ctx.client.id + '/contract');
        if (!ov.contract) throw new Stop(EXIT.STOP, 'There is no contract yet. Run create-contract first.');
        if (ov.contract.status !== 'draft') { say(ctx, 'Contract: already ' + ov.contract.status + '. Nothing to send.'); break; }
        if (ov.contract.blanks.length) { ctx.out.contract = { blocked: [...new Set(ov.contract.blanks)], changes: null }; say(ctx, 'Contract: NOT sent. Fill in: ' + [...new Set(ov.contract.blanks)].join(' ')); code = EXIT.BLANKS; break; }
        await api.call('POST', '/api/clients/' + ctx.client.id + '/contract/send');
        say(ctx, 'Contract: SENT to the client portal.');
        break;
      }
      case 'withdraw-contract':
        ctx.client = await resolveRef(api, flags, input || refFromArg(arg));
        await api.call('POST', '/api/clients/' + ctx.client.id + '/contract/withdraw');
        say(ctx, 'Contract: taken back to a draft. The client no longer sees it.');
        break;
      case 'mark-deposit':
        ctx.client = await resolveRef(api, flags, input || refFromArg(arg));
        await stepDeposit(ctx, { ...(input || {}), deposit_paid: !flags.undo }, flags);
        break;
      case 'get-invite-link':
        ctx.client = await resolveRef(api, flags, input || refFromArg(arg));
        await stepInvite(ctx, flags, { force: true });
        break;
      case 'status':
        ctx.client = await resolveRef(api, flags, input || refFromArg(arg));
        break;
      default: break;
    }
    if (code === EXIT.OK && ctx.out.contract && ctx.out.contract.blocked && cmd !== 'send-contract') code = cmd === 'create-contract' ? EXIT.OK : EXIT.BLANKS;
    if (['onboard', 'create-client', 'status', 'get-invite-link', 'set-profile', 'create-contract', 'mark-deposit', 'send-contract', 'withdraw-contract'].includes(cmd) && ctx.client) {
      const s = await snapshot(ctx);
      ctx.out.snapshot = s;
      if (flags.json) console.log(JSON.stringify({ ok: true, exit: code, ...jsonOut(ctx, s) }, null, 2));
      else if (cmd === 'status') console.log(statusText(s));
      else console.log(summaryText(ctx, s));
      if (cmd === 'status' && flags.contract) {
        const ov = await api.call('GET', '/api/clients/' + ctx.client.id + '/contract');
        if (ov.contract) console.log('\n' + C.toText(ov.contract));
      }
      if ((cmd === 'create-contract' && flags.show)) {
        const ov = await api.call('GET', '/api/clients/' + ctx.client.id + '/contract');
        if (ov.contract) console.log('\n' + C.toText(ov.contract));
      }
    }
  } catch (e) {
    if (ctx.invite && !flags.json) console.error('\nNote: the client WAS created. Their invite link (shown once): ' + ctx.invite.link);
    throw e;
  } finally { await api.logout(); }
  return code;
}
const refFromArg = (a) => (a && !/\.json$/i.test(a) && a !== '-' ? (/@/.test(a) ? { email: a } : /^\d+$/.test(a) ? { client_id: Number(a) } : { business_name: a }) : null);
function statusText(s) {
  const k = s.contract;
  return ['=== STATUS: ' + s.business + ' (id ' + s.id + ') ===', 'Contact: ' + s.contact + ', ' + s.email, 'Stage: ' + (s.stage || '-') + ' | start ' + (s.start_date || '-') + ' | ' + (s.package || '-') + ' ' + (s.price != null ? money(s.price) : ''),
    'Contract: ' + (k ? k.status + ' v' + k.version + (k.signed_name ? ' signed by ' + k.signed_name : '') + (k.blanks && k.blanks.length ? ' (blanks: ' + k.blanks.join(' ') + ')' : '') : 'none'),
    'Deposit: ' + s.deposit, 'Form: ' + s.form.answered + '/' + s.form.total + ' answered (' + s.form.status + ')',
    'Portal: ' + (s.has_password ? 'client has signed in' + (s.last_login_at ? ' (last ' + s.last_login_at.slice(0, 10) + ')' : '') : 'invite ' + s.invite) + ' | unread messages: ' + s.unread_messages,
    'Client to-dos open: ' + (s.client_todos.filter((t) => !t.done).map((t) => t.title).join('; ') || 'none'), 'Your to-dos open: ' + (s.owner_todos.filter((t) => !t.done).map((t) => t.title).join('; ') || 'none')].join('\n');
}
function jsonOut(ctx, s) {
  return { client: { id: s.id, business_name: s.business, created: !!ctx.out.client_created }, contract: { ...s.contract, differs_from_template: ctx.out.contract ? ctx.out.contract.changes : null, filled: ctx.out.contract ? ctx.out.contract.filled : null, blocked_by: ctx.out.contract ? ctx.out.contract.blocked || null : null, sent_now: !!(ctx.out.contract && ctx.out.contract.sent) },
    deposit: s.deposit, form: { status: s.form.status, answered: s.form.answered, total: s.form.total, filled_now: ctx.out.form ? ctx.out.form.filled : [] }, client_todos: s.client_todos, todos_created: ctx.out.todos_created || [],
    invite_link: ctx.invite ? ctx.invite.link : null, invite_note: ctx.out.invite_note || null, warnings: ctx.warnings, steps: ctx.steps };
}

/* ===================================================================== entry */
async function main() {
  try { process.exitCode = await run(process.argv.slice(2)); } catch (e) {
    if (e instanceof Stop) {
      console.error((e.code === EXIT.STOP ? 'STOPPED: ' : e.code === EXIT.LOGIN ? 'CANNOT CONTINUE: ' : 'PROBLEM: ') + e.message);
      process.exitCode = e.code;
    } else if (e instanceof ApiError) { console.error('The app refused: ' + e.message + ' (HTTP ' + e.status + ').' + (e.extra && e.extra.blanks ? ' Blanks: ' + [...new Set(e.extra.blanks)].join(' ') : '')); process.exitCode = EXIT.FAIL; } else { console.error('Something unexpected broke: ' + (e && e.message ? e.message : e)); process.exitCode = EXIT.FAIL; }
  }
}
if (require.main === module) main();
module.exports = { run, validate, buildContract, formAnswers, matchClients, pageFill, wordingProblems, notesBlock, mergeNotes, normName, parseBody, describeChanges, loadEnv, EXIT, KEYS };
