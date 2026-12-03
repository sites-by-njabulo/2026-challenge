'use strict';
/* Contract signing: the owner writes and sends one agreement per client, the client reads and signs it in the portal.

   Who may call what (same rules as src/clients.js):
     /api/clients/:id/contract*    the owner only. A client session gets 403, no session gets 401.
     /api/portal/contract*         a client session only. The client id ALWAYS comes from the session. A client can read a contract
                                   only while it is sent or signed (never a draft, never a void one, never anyone else's).
   One contract per client that is not void (a unique index in the database enforces it). Only a draft can be edited. Once it is
   signed the text is locked: the owner voids it and writes a new version.
   The client never receives the deposit date, the deposit note, prices outside the contract text, or any other client's data. */
const crypto = require('node:crypto');
const C = require('../public/contract-text.js');
const Template = require('./contract-template.js');
const Print = require('./contract-print.js');
const Form = require('../public/onboarding-form.js');

const COLS = 'id, client_id, title, body, version, status, sent_at, signed_at, signed_name, signed_ip_hash, signed_user_agent, body_hash, voided_at, created_at, updated_at';

function register(A) {
  const { route, db, HttpError, bad, nowIso, clientIp, send } = A;
  const today = () => nowIso().slice(0, 10);
  const sha256 = (t) => crypto.createHash('sha256').update(t).digest('hex');
  const idParam = (c) => { const n = Number(c.params.id); if (!Number.isInteger(n) || n < 1 || n > 2147483647) throw new HttpError(404, 'Not found'); return n; };
  const isUnique = (e) => e && (e.code === '23505' || /duplicate key|unique constraint/i.test(String(e.message)));
  const loadClient = async (id) => { const r = await db.get('SELECT * FROM clients WHERE id = ?', id); if (!r) throw new HttpError(404, 'Client not found'); return r; };

  /* ---------- shapes ---------- */
  const ownerView = (r) => ({
    id: Number(r.id), title: r.title, body: r.body, version: Number(r.version), status: r.status, sent_at: r.sent_at, signed_at: r.signed_at, signed_name: r.signed_name,
    signed_ip_hash: r.signed_ip_hash, signed_user_agent: r.signed_user_agent, body_hash: r.body_hash, voided_at: r.voided_at, created_at: r.created_at, updated_at: r.updated_at, blanks: C.blanks(r.body),
  });
  /* what a client may see: no hashes, no address, no agent, nothing about the owner's side */
  const clientView = (r) => ({ id: Number(r.id), title: r.title, body: r.body, version: Number(r.version), status: r.status, sent_at: r.sent_at, signed_at: r.signed_at, signed_name: r.signed_name });
  const current = (clientId) => db.get(`SELECT ${COLS} FROM contracts WHERE client_id = ? AND status <> 'void' ORDER BY version DESC LIMIT 1`, clientId);
  const depositView = (cl) => ({ received: !!cl.deposit_received, received_at: cl.deposit_received_at, note: cl.deposit_note });
  async function overview(clientId) {
    const cl = await loadClient(clientId);
    const cur = await current(clientId);
    const old = await db.all("SELECT id, version, title, sent_at, signed_at, signed_name, voided_at FROM contracts WHERE client_id = ? AND status = 'void' ORDER BY version DESC", clientId);
    return { contract: cur ? ownerView(cur) : null, versions: old.map((v) => ({ ...v, id: Number(v.id), version: Number(v.version) })), deposit: depositView(cl) };
  }

  /* ---------- the "Sign your agreement" to-do ---------- */
  async function addSignTask(clientId) {
    const has = await db.get("SELECT id FROM client_tasks WHERE client_id = ? AND assignee = 'client' AND title = ?", clientId, C.SIGN_TASK_TITLE);
    if (has) { await db.run('UPDATE client_tasks SET done = 0, done_at = NULL WHERE id = ?', has.id); return; }
    // position 1 puts it right after the first to-do, so "Next for you" points at it once the questions are done
    await db.run('INSERT INTO client_tasks(client_id, position, assignee, title, detail, created_at) VALUES(?,?,?,?,?,?)', clientId, 1, 'client', C.SIGN_TASK_TITLE, C.SIGN_TASK_DETAIL, nowIso());
  }
  const dropSignTask = (clientId) => db.run("DELETE FROM client_tasks WHERE client_id = ? AND assignee = 'client' AND title = ?", clientId, C.SIGN_TASK_TITLE);
  const tickSignTask = (clientId) => db.run("UPDATE client_tasks SET done = 1, done_at = COALESCE(done_at, ?) WHERE client_id = ? AND assignee = 'client' AND title = ?", nowIso(), clientId, C.SIGN_TASK_TITLE);

  const cleanTitle = (v) => { const t = String(v == null ? '' : v).trim(); if (!t) throw bad('The contract needs a title.'); if (t.length > C.MAX_TITLE) throw bad('The title is too long.'); return t; };
  const cleanBody = (v) => {
    const t = String(v == null ? '' : v).replace(/\r\n?/g, '\n').trim();
    if (!t) throw bad('The contract text cannot be empty.');
    if (t.length > C.MAX_BODY) throw bad('The contract text is too long (the limit is ' + C.MAX_BODY.toLocaleString('en-US') + ' characters).');
    return t;
  };
  const sendHtml = (c, html) => { send(c.res, 200, html, { 'Content-Type': 'text/html; charset=utf-8' }); return null; };

  /* ======================================================================================================
     OWNER ROUTES
     ====================================================================================================== */
  route('GET', '/api/clients/:id/contract', async (c) => overview(idParam(c)));

  /* source 'template' (default): a fresh draft from his template. source 'previous': a draft from the text of the latest void version. */
  route('POST', '/api/clients/:id/contract', async (c) => {
    const id = idParam(c);
    const cl = await loadClient(id);
    if (await current(id)) throw new HttpError(409, 'There is a contract already. Void it first to write a new version.');
    const last = await db.get('SELECT MAX(version) AS v FROM contracts WHERE client_id = ?', id);
    const version = (last && last.v ? Number(last.v) : 0) + 1;
    let draft;
    if (c.body.source === 'previous') {
      const prev = await db.get("SELECT title, body FROM contracts WHERE client_id = ? AND status = 'void' ORDER BY version DESC LIMIT 1", id);
      if (!prev) throw new HttpError(404, 'There is no earlier version to copy.');
      draft = { title: prev.title, body: prev.body };
    } else draft = Template.build(cl, today(), version);
    const t = nowIso();
    try {
      await db.run("INSERT INTO contracts(client_id, title, body, version, status, created_at, updated_at) VALUES(?,?,?,?,'draft',?,?)", id, draft.title, draft.body, version, t, t);
    } catch (e) { if (isUnique(e)) throw new HttpError(409, 'There is a contract already. Void it first to write a new version.'); throw e; }
    return overview(id);
  });

  route('PATCH', '/api/clients/:id/contract', async (c) => {
    const id = idParam(c);
    await loadClient(id);
    const cur = await current(id);
    if (!cur) throw new HttpError(404, 'There is no contract yet.');
    if (cur.status !== 'draft') throw new HttpError(409, cur.status === 'signed' ? 'This contract is signed, so the text is locked. Void it and write a new version.' : 'This contract was sent. Take it back to a draft to edit it, or void it and write a new version.');
    const title = 'title' in c.body ? cleanTitle(c.body.title) : cur.title;
    const body = 'body' in c.body ? cleanBody(c.body.body) : cur.body;
    const r = await db.run("UPDATE contracts SET title = ?, body = ?, updated_at = ? WHERE id = ? AND status = 'draft'", title, body, nowIso(), cur.id);
    if (!r.changes) throw new HttpError(409, 'This contract is not a draft any more. Reload the page.');
    return overview(id);
  });

  route('POST', '/api/clients/:id/contract/send', async (c) => {
    const id = idParam(c);
    await loadClient(id);
    const cur = await current(id);
    if (!cur) throw new HttpError(404, 'There is no contract yet.');
    if (cur.status !== 'draft') throw new HttpError(409, cur.status === 'signed' ? 'This contract is already signed.' : 'This contract was already sent.');
    const blanks = C.blanks(cur.body);
    if (blanks.length) throw bad('Fill in the marked blanks before sending: ' + [...new Set(blanks)].join(' '), { blanks });
    const t = nowIso();
    const r = await db.run("UPDATE contracts SET status = 'sent', sent_at = ?, updated_at = ? WHERE id = ? AND status = 'draft'", t, t, cur.id);
    if (!r.changes) throw new HttpError(409, 'This contract was already sent.');
    await addSignTask(id);
    return overview(id);
  });

  /* take a sent (not yet signed) contract back to a draft, for example to fix a typo. The client stops seeing it at once. */
  route('POST', '/api/clients/:id/contract/withdraw', async (c) => {
    const id = idParam(c);
    await loadClient(id);
    const cur = await current(id);
    if (!cur) throw new HttpError(404, 'There is no contract yet.');
    if (cur.status !== 'sent') throw new HttpError(409, cur.status === 'signed' ? 'This contract is signed. Void it and write a new version.' : 'Only a sent contract can be taken back.');
    const r = await db.run("UPDATE contracts SET status = 'draft', sent_at = NULL, updated_at = ? WHERE id = ? AND status = 'sent'", nowIso(), cur.id);
    if (!r.changes) throw new HttpError(409, 'This contract changed while you were looking. Reload the page.');
    await dropSignTask(id);
    return overview(id);
  });

  route('POST', '/api/clients/:id/contract/void', async (c) => {
    const id = idParam(c);
    await loadClient(id);
    const cur = await current(id);
    if (!cur) throw new HttpError(404, 'There is no contract to void.');
    const t = nowIso();
    await db.run("UPDATE contracts SET status = 'void', voided_at = ?, updated_at = ? WHERE id = ? AND status <> 'void'", t, t, cur.id);
    await dropSignTask(id);
    return overview(id);
  });

  /* the deposit: the owner marks it, the client only ever sees "Deposit received" with a tick. The note is for the owner. */
  route('PUT', '/api/clients/:id/contract/deposit', async (c) => {
    const id = idParam(c);
    const cl = await loadClient(id);
    const sets = {};
    if ('received' in c.body) {
      const on = c.body.received === true || c.body.received === 1 || c.body.received === '1';
      sets.deposit_received = on ? 1 : 0;
      sets.deposit_received_at = on ? (cl.deposit_received ? cl.deposit_received_at || nowIso() : nowIso()) : null;
    }
    if ('note' in c.body) {
      const n = String(c.body.note == null ? '' : c.body.note).trim();
      if (n.length > 1000) throw bad('The deposit note is too long.');
      sets.deposit_note = n || null;
    }
    const keys = Object.keys(sets);
    if (keys.length) await db.run(`UPDATE clients SET ${keys.map((k) => k + ' = ?').join(', ')}, updated_at = ? WHERE id = ?`, ...keys.map((k) => sets[k]), nowIso(), id);
    return { deposit: depositView(await loadClient(id)) };
  });

  /* Owner pre-fill of the onboarding form (used by scripts/onboard-client.js, so Claude can fill in what the discovery call already answered).
     It only fills questions that are still empty: an answer the client typed is never replaced. Refused once the client has sent the form. */
  route('POST', '/api/clients/:id/form/prefill', async (c) => {
    const id = idParam(c);
    await loadClient(id);
    const row = await db.get('SELECT answers, status FROM client_forms WHERE client_id = ?', id);
    if (row && row.status === 'submitted') throw new HttpError(409, 'The client already sent their answers, so nothing was filled in.');
    let have = {}; try { have = (row && JSON.parse(row.answers)) || {}; } catch (e) { have = {}; }
    const given = Form.cleanAnswers(c.body.answers);
    const merged = { ...have }, filled = new Set(), kept = new Set();
    for (const k of Object.keys(given)) {
      const qid = k.replace(/__alt$/, '');
      if (Form.isAnswered(Form.QUESTIONS[qid], have)) kept.add(qid);
      else { merged[k] = given[k]; filled.add(qid); }
    }
    if (filled.size) {
      await db.run(`INSERT INTO client_forms(client_id, answers, status, updated_at) VALUES(?,?,'draft',?)
        ON CONFLICT(client_id) DO UPDATE SET answers = excluded.answers, updated_at = excluded.updated_at WHERE client_forms.status <> 'submitted'`, id, JSON.stringify(Form.cleanAnswers(merged)), nowIso());
    }
    return { filled: [...filled], kept: [...kept].filter((q) => !filled.has(q)) };
  });

  /* print view for the owner: the current contract, or one named version with ?contract=ID */
  route('GET', '/api/clients/:id/contract/print', async (c) => {
    const id = idParam(c);
    const cl = await loadClient(id);
    const want = Number(c.query.contract);
    const row = Number.isInteger(want) && want > 0
      ? await db.get(`SELECT ${COLS} FROM contracts WHERE id = ? AND client_id = ?`, want, id)
      : (await current(id)) || await db.get(`SELECT ${COLS} FROM contracts WHERE client_id = ? ORDER BY version DESC LIMIT 1`, id);
    if (!row) throw new HttpError(404, 'There is no contract yet.');
    return sendHtml(c, Print.page(row, cl.business_name));
  });

  /* ======================================================================================================
     PORTAL ROUTES (client session only)
     ====================================================================================================== */
  const P = (method, path, fn) => route(method, path, fn, { portal: true });
  const me = (c) => c.session.client_id;
  const visible = (clientId) => db.get(`SELECT ${COLS} FROM contracts WHERE client_id = ? AND status IN ('sent', 'signed')`, clientId);

  P('GET', '/api/portal/contract', async (c) => {
    const r = await visible(me(c));
    return { contract: r ? clientView(r) : null };
  });

  P('GET', '/api/portal/contract/print', async (c) => {
    const id = me(c);
    const r = await visible(id);
    if (!r) throw new HttpError(404, 'There is no agreement yet.');
    const cl = await loadClient(id);
    return sendHtml(c, Print.page(r, cl.business_name));
  });

  const NAME_RE = /^[\p{L}\p{M}][\p{L}\p{M}'’.,\- ]*$/u;
  P('POST', '/api/portal/contract/sign', async (c) => {
    const id = me(c);
    const want = Number(c.body.contract_id);
    // looked up by the id they read AND by their own client id, so someone else's contract (or a draft, or a void one) is simply "not found"
    const row = Number.isInteger(want) && want > 0 ? await db.get(`SELECT ${COLS} FROM contracts WHERE id = ? AND client_id = ?`, want, id) : null;
    if (!row || (row.status !== 'sent' && row.status !== 'signed')) throw new HttpError(404, 'We could not find that agreement. Reload the page and try again.');
    if (row.status === 'signed') throw new HttpError(409, 'You already signed this agreement.');
    if (c.body.agree !== true) throw bad('Tick the box to say you have read and agree.');
    const name = String(c.body.name == null ? '' : c.body.name).replace(/\s+/g, ' ').trim();
    if (name.length > C.MAX_NAME) throw bad('That name is too long.');
    if (!NAME_RE.test(name) || name.split(' ').filter((w) => /\p{L}/u.test(w)).length < 2) throw bad('Type your full name, first and last, using letters only.');
    const hash = sha256(row.body);
    const secret = process.env.APP_SECRET || 'contract-signing';
    const ipHash = crypto.createHmac('sha256', secret).update('ip|' + clientIp(c.req)).digest('hex').slice(0, 24); // never the address itself
    const ua = String(c.req.headers['user-agent'] || '').replace(/[\u0000-\u001f]/g, ' ').slice(0, 200) || null;
    const t = nowIso();
    // lands only if it is still sent and the text is exactly what was read
    const r = await db.run("UPDATE contracts SET status = 'signed', signed_at = ?, signed_name = ?, signed_ip_hash = ?, signed_user_agent = ?, body_hash = ?, updated_at = ? WHERE id = ? AND client_id = ? AND status = 'sent' AND body = ?",
      t, name, ipHash, ua, hash, t, row.id, id, row.body);
    if (!r.changes) throw new HttpError(409, 'This agreement was just changed or signed. Reload the page.');
    await tickSignTask(id);
    return { contract: clientView(await visible(id)) };
  });
}

module.exports = { register, COLS };
