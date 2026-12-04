'use strict';
/* Clients (the CRM side) and the client portal.

   Who may call what:
     /api/clients*, /api/client-*   the owner only. A client session gets 403, no session gets 401.
     /api/portal*                   a client session only, and every query is limited to THAT client's id (taken from the session,
                                    never from the request). The owner session gets 403 there.
     /api/invite/*, /api/client-login  open (no session), throttled.
   Secrets: passwords are scrypt hashes, invite tokens are random and only their sha256 is stored. Neither is ever returned or logged,
   except that a new invite token is returned once, in the response that creates it. */
const crypto = require('node:crypto');
const Form = require('../public/onboarding-form.js');
const Contract = require('../public/contract-text.js');
const Guides = require('../public/guides.js');

const INVITE_DAYS = 7;
const MAX_MESSAGES = 1000, MAX_LINKS = 100, MAX_TASKS = 300, MAX_STAGES = 20, MAX_UPDATES = 500;

/* The checklist every new client starts with. Everything can be edited, removed or added to on the client's page afterwards. */
const DEFAULT_STAGES = [
  { name: 'Onboarding', days: 4, description: 'You answer a few questions and send us your logo and photos. We plan your site.' },
  { name: 'Design', days: 7, description: 'We design how your site will look and send it to you to approve.' },
  { name: 'Build', days: 7, description: 'We build your pages and add your words and photos.' },
  { name: 'Review', days: 4, description: 'You look over the finished site and tell us what to change.' },
  { name: 'Launch', days: 3, description: 'We connect your web address and put your site online.' },
];
const DEFAULT_CLIENT_TASKS = [
  { title: 'Answer the business questions', detail: 'It takes about 15 minutes. Your answers save as you go.' },
  { title: 'Send your logo and brand colors', detail: 'Put the logo file in Google Drive or Dropbox and add the link under Links and files. If you do not have a logo, tell us on WhatsApp or Instagram.' },
  { title: 'Send photos of your work, your team and your trucks', detail: 'Your own photos work better than stock photos. Add a folder link under Links and files.' },
  { title: 'List the services you offer', detail: 'Include the ones you want more of. The business questions have a place for this.' },
  { title: 'List the areas you serve', detail: 'The cities and towns you want jobs in.' },
  { title: Guides.LOGINS_TODO_TITLE, detail: 'This is the company you pay for yourbusiness.com, like GoDaddy or Namecheap. Never send a password in a message. Open the guide to see the safe way to give us access.', guide: 'logins' },
  { title: 'Send your Google Business Profile link', detail: 'This is your listing on Google Maps. Skip this if you do not have one yet.' },
  ...Guides.TODOS.map((t) => ({ title: t.title, detail: t.detail, guide: t.guide })),
  { title: 'Approve the design', detail: 'We will tell you here when it is ready to look at.' },
  { title: 'Approve the final website', detail: 'We will tell you here when it is ready to look at.' },
];
const DEFAULT_OWNER_TASKS = [
  { title: 'Plan your project and set up your pages' },
  { title: 'Create the first design for you to approve' },
  { title: 'Build your website' },
  { title: 'Test it on phones and computers' },
  { title: 'Connect your web address and go live' },
];

function register(A) {
  const { route, db, HttpError, bad, isDate, nowIso, hashPassword, verifyPassword, sha, newSession, clientIp, throttled, noteFailure } = A;
  const today = () => nowIso().slice(0, 10);
  const addDays = (key, n) => new Date(Date.parse(key + 'T00:00:00Z') + n * 86400000).toISOString().slice(0, 10);

  /* ---------- small helpers ---------- */
  const text = (v, max, label, required) => {
    v = v == null ? '' : String(v).trim();
    if (required && !v) throw bad(label + ' is required.');
    if (v.length > max) throw bad(label + ' is too long.');
    return v || null;
  };
  const normEmail = (v) => String(v || '').trim().toLowerCase();
  const checkEmail = (v) => { const e = normEmail(v); if (!e || e.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) throw bad('Enter a valid email address.'); return e; };
  const idParam = (c, key) => { const n = Number(c.params[key || 'id']); if (!Number.isInteger(n) || n < 1 || n > 2147483647) throw new HttpError(404, 'Not found'); return n; };
  const priceOf = (v) => { if (v == null || v === '') return null; const n = Number(v); if (!Number.isFinite(n) || n < 0 || n > 1e9) throw bad('Price must be a number.'); return n; };
  const dateOf = (v, label) => { if (v == null || v === '') return null; if (!isDate(v)) throw bad(label + ' must be a date.'); return v; };
  const urlOf = (v) => {
    const t = String(v || '').trim();
    if (!t || t.length > 2000 || /\s/.test(t)) throw bad('Enter a full link that starts with https://');
    let u; try { u = new URL(/^https?:\/\//i.test(t) ? t : 'https://' + t); } catch (e) { throw bad('Enter a full link that starts with https://'); }
    if ((u.protocol !== 'https:' && u.protocol !== 'http:') || !u.hostname.includes('.')) throw bad('Enter a full link that starts with https://');
    return u.href;
  };
  const isUnique = (e) => e && (e.code === '23505' || /duplicate key|unique constraint/i.test(String(e.message)));
  const newToken = () => crypto.randomBytes(24).toString('base64url');
  const DUMMY_HASH = hashPassword(crypto.randomBytes(8).toString('hex')); // so a wrong email takes as long as a wrong password

  async function loadClient(id) {
    const r = await db.get('SELECT * FROM clients WHERE id = ?', id);
    if (!r) throw new HttpError(404, 'Client not found');
    return r;
  }
  async function startInvite(id) {
    const token = newToken();
    const expires = new Date(Date.now() + INVITE_DAYS * 86400000).toISOString();
    await db.run('UPDATE clients SET invite_hash = ?, invite_expires = ?, updated_at = ? WHERE id = ?', sha(token), expires, nowIso(), id);
    return { invite_token: token, invite_expires: expires };
  }
  const inviteState = (r) => (!r.invite_hash ? 'none' : r.invite_expires > nowIso() ? 'pending' : 'expired');

  /* what the owner sees about a client. No hashes, ever. */
  function ownerClient(r, full) {
    return {
      id: Number(r.id), name: r.name, business_name: r.business_name, email: r.email, phone: r.phone, website: r.website, package: r.package,
      price: r.price, start_date: r.start_date, status: r.status, working_on: r.working_on, notes: r.notes, last_login_at: r.last_login_at,
      created_at: r.created_at, updated_at: r.updated_at, has_password: !!r.password_hash, invite: inviteState(r), invite_expires: r.invite_hash ? r.invite_expires : null,
      deposit_received: !!r.deposit_received, deposit_received_at: r.deposit_received_at || null, deposit_note: r.deposit_note || null, // owner only
      brand_color: r.brand_color || null, has_logo: !!r.logo_url, ...(full ? { logo_url: r.logo_url || null } : {}),
    };
  }
  const bool = (r, ...ks) => { for (const k of ks) r[k] = !!r[k]; return r; };
  const stageRows = (id) => db.all('SELECT id, position, name, description, status, start_date, due_date, done_date FROM client_stages WHERE client_id = ? ORDER BY position, id', id);
  /* a to-do that opens a setup guide is hidden from the client while the owner has that guide switched off */
  const taskRows = (id, clientOnly) => db.all(`SELECT id, position, assignee, title, detail, due_date, done, done_at, client_visible, guide FROM client_tasks WHERE client_id = ?${clientOnly ? " AND (assignee = 'client' OR client_visible = 1) AND (guide IS NULL OR guide NOT IN (SELECT guide_key FROM client_guides WHERE client_id = ? AND enabled = 0))" : ''} ORDER BY position, id`, ...(clientOnly ? [id, id] : [id]))
    .then((rows) => rows.map((r) => bool(r, 'done', 'client_visible')));
  const updateRows = (id) => db.all('SELECT id, body, created_at FROM client_updates WHERE client_id = ? ORDER BY created_at DESC, id DESC LIMIT ?', id, MAX_UPDATES);
  const messageRows = (id) => db.all('SELECT id, from_role, body, created_at, owner_read_at, client_read_at FROM (SELECT * FROM client_messages WHERE client_id = ? ORDER BY created_at DESC, id DESC LIMIT 300) m ORDER BY created_at, id', id);
  const linkRows = (id) => db.all('SELECT id, title, url, note, added_by, created_at FROM client_links WHERE client_id = ? ORDER BY created_at, id', id);
  async function formOf(id) {
    const r = await db.get('SELECT answers, status, submitted_at, reopened_at, updated_at FROM client_forms WHERE client_id = ?', id);
    if (!r) return { status: 'empty', answers: {}, submitted_at: null, updated_at: null };
    let answers = {}; try { answers = JSON.parse(r.answers) || {}; } catch (e) { answers = {}; }
    return { status: r.status, answers, submitted_at: r.submitted_at, reopened_at: r.reopened_at, updated_at: r.updated_at };
  }

  /* ---------- setup guides: one row per client and key, a missing row means "on, not done" ---------- */
  async function guideState(id) {
    const rows = await db.all('SELECT guide_key, enabled, done, done_at FROM client_guides WHERE client_id = ?', id);
    const by = new Map(rows.map((r) => [r.guide_key, r]));
    const out = Guides.ALL_KEYS.map((k) => { const r = by.get(k); return { key: k, enabled: r ? !!r.enabled : true, done: r ? !!r.done : false, done_at: r && r.done ? r.done_at : null, hidden: false }; });
    const dirsOn = out.filter((g) => Guides.isDirectory(g.key) && g.enabled).length;
    const cit = out.find((g) => g.key === 'citations');
    if (!dirsOn) cit.hidden = true; // every directory is switched off, so nothing is left to do in that guide
    return out;
  }
  const guideKey = (c) => { const k = String(c.params.key || ''); if (!Guides.isKey(k)) throw new HttpError(404, 'Guide not found'); return k; };
  const videoKey = (k) => 'guide_video_' + k;
  async function guideVideos() {
    const rows = await db.all("SELECT key, value FROM settings WHERE key LIKE 'guide_video_%'");
    const out = {};
    for (const r of rows) { try { const v = JSON.parse(r.value); const k = r.key.slice('guide_video_'.length); if (Guides.GUIDE_KEYS.includes(k) && Guides.youtubeId(v.url)) out[k] = { url: v.url, title: v.title || '' }; } catch (e) { /* ignore a broken row */ } }
    return out;
  }
  /* The portal look: one brand colour and a small logo per client. A logo is a small png, jpeg or webp image kept right in the row, or an https link. */
  const colourOf = (v) => { const s = String(v == null ? '' : v).trim(); if (!s) return null; if (!/^#[0-9a-fA-F]{6}$/.test(s)) throw bad('Use a colour like #0B5F78.'); return s.toLowerCase(); };
  const logoOf = (v) => {
    const s = String(v == null ? '' : v).trim(); if (!s) return null;
    if (/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(s)) { if (s.length > 160000) throw bad('That logo file is too big. Use one under 100 KB.'); return s; }
    if (/^https:\/\/[^\s]{4,500}$/.test(s)) return s;
    throw bad('The logo must be a png, jpeg or webp image, or an https link to one.');
  };
  /* Things that are the same for every client: the short explainer video and how to reach the agency. Kept in settings. */
  async function portalSettings() {
    const rows = await db.all("SELECT key, value FROM settings WHERE key IN ('portal_explainer', 'portal_contact')");
    const out = { explainer: null, contact: { whatsapp: '', instagram: '', email: Guides.AGENCY_EMAIL } };
    for (const r of rows) {
      try {
        const v = JSON.parse(r.value);
        if (r.key === 'portal_explainer' && Guides.youtubeId(v.url)) out.explainer = { url: v.url, title: v.title || '' };
        if (r.key === 'portal_contact') out.contact = { whatsapp: String(v.whatsapp || ''), instagram: String(v.instagram || ''), email: String(v.email || '') || Guides.AGENCY_EMAIL };
      } catch (e) { /* ignore a broken row */ }
    }
    return out;
  }
  /* The to-do that goes with a guide ticks and unticks with it. */
  const syncGuideTask = (id, key, done) => db.run("UPDATE client_tasks SET done = ?, done_at = ? WHERE client_id = ? AND assignee = 'client' AND guide = ?", done ? 1 : 0, done ? nowIso() : null, id, key);
  const setGuideDone = (id, key, done) => db.run(`INSERT INTO client_guides(client_id, guide_key, done, done_at) VALUES(?,?,?,?)
    ON CONFLICT(client_id, guide_key) DO UPDATE SET done = excluded.done, done_at = excluded.done_at`, id, key, done ? 1 : 0, done ? nowIso() : null);

  /* ---------- creating the default checklist ---------- */
  async function applyTemplate(id, startDate) {
    const t = nowIso();
    let cursor = startDate || null;
    for (let i = 0; i < DEFAULT_STAGES.length; i++) {
      const s = DEFAULT_STAGES[i];
      const from = cursor, to = cursor ? addDays(cursor, s.days - 1) : null;
      if (cursor) cursor = addDays(cursor, s.days);
      await db.run('INSERT INTO client_stages(client_id, position, name, description, status, start_date, due_date) VALUES(?,?,?,?,?,?,?)', id, i + 1, s.name, s.description, i === 0 ? 'current' : 'upcoming', from, to);
    }
    let p = 0;
    for (const x of DEFAULT_CLIENT_TASKS) await db.run('INSERT INTO client_tasks(client_id, position, assignee, title, detail, guide, created_at) VALUES(?,?,?,?,?,?,?)', id, ++p, 'client', x.title, x.detail, x.guide || null, t);
    for (const x of DEFAULT_OWNER_TASKS) await db.run('INSERT INTO client_tasks(client_id, position, assignee, title, detail, created_at) VALUES(?,?,?,?,?,?)', id, ++p, 'owner', x.title, null, t);
    await db.run('INSERT INTO client_forms(client_id, answers, status, updated_at) VALUES(?,?,?,?)', id, '{}', 'draft', t);
  }

  /* ======================================================================================================
     OPEN ROUTES: client sign in and the invite link
     ====================================================================================================== */
  route('POST', '/api/client-login', async (c) => {
    const ip = clientIp(c.req);
    const email = normEmail(c.body.email);
    const keys = ['cl|' + ip];
    if (email) keys.push('cle|' + email.slice(0, 254));
    if (await throttled(keys[0]) || (keys[1] && await throttled(keys[1], 20))) throw new HttpError(429, 'Too many tries. Wait 10 minutes.');
    const r = email ? await db.get('SELECT id, status, password_hash FROM clients WHERE email_norm = ?', email) : null;
    const ok = verifyPassword(String(c.body.password || '').slice(0, 200), r && r.password_hash ? r.password_hash : DUMMY_HASH) && !!r && !!r.password_hash;
    if (!ok) { for (const k of keys) await noteFailure(k); throw new HttpError(401, 'The email or password is not right.'); }
    if (r.status !== 'active') throw new HttpError(403, 'This account is turned off. Please contact us.');
    await db.run('UPDATE clients SET last_login_at = ? WHERE id = ?', nowIso(), r.id);
    await newSession(c.req, c.res, { role: 'client', client_id: Number(r.id) });
    return { ok: true };
  }, { open: true });

  async function inviteClient(token) {
    const t = String(token || '');
    if (t.length < 20 || t.length > 100) return null;
    const r = await db.get('SELECT id, name, business_name, email, status, invite_expires FROM clients WHERE invite_hash = ?', sha(t));
    if (!r || r.invite_expires <= nowIso() || r.status === 'disabled') return null;
    return r;
  }
  route('POST', '/api/invite/check', async (c) => {
    const key = 'inv|' + clientIp(c.req);
    if (await throttled(key, 20)) throw new HttpError(429, 'Too many tries. Wait 10 minutes.');
    const r = await inviteClient(c.body.token);
    if (!r) { await noteFailure(key); throw new HttpError(404, 'This link has expired or was already used. Ask us for a new one.'); }
    return { name: r.name, business_name: r.business_name, email: r.email };
  }, { open: true });
  route('POST', '/api/invite/accept', async (c) => {
    const key = 'inv|' + clientIp(c.req);
    if (await throttled(key, 20)) throw new HttpError(429, 'Too many tries. Wait 10 minutes.');
    const pw = String(c.body.password || '');
    if (pw.length < 8) throw bad('Use at least 8 characters.');
    if (pw.length > 200) throw bad('That password is too long.');
    const r = await inviteClient(c.body.token);
    if (!r) { await noteFailure(key); throw new HttpError(404, 'This link has expired or was already used. Ask us for a new one.'); }
    // single use: the update only lands if this exact token is still there
    const up = await db.run("UPDATE clients SET password_hash = ?, status = 'active', invite_hash = NULL, invite_expires = NULL, last_login_at = ?, updated_at = ? WHERE id = ? AND invite_hash = ?",
      hashPassword(pw), nowIso(), nowIso(), r.id, sha(String(c.body.token)));
    if (!up.changes) throw new HttpError(404, 'This link has expired or was already used. Ask us for a new one.');
    await db.run('DELETE FROM sessions WHERE client_id = ?', r.id); // a new password signs every older session out
    await newSession(c.req, c.res, { role: 'client', client_id: Number(r.id) });
    return { ok: true };
  }, { open: true });

  /* ======================================================================================================
     OWNER ROUTES (default: owner session required)
     ====================================================================================================== */
  route('GET', '/api/clients', async () => {
    const rows = await db.all(`SELECT c.*,
      (SELECT name FROM client_stages s WHERE s.client_id = c.id AND s.status = 'current' ORDER BY position LIMIT 1) AS stage,
      (SELECT COUNT(*) FROM client_stages s WHERE s.client_id = c.id) AS stages_total,
      (SELECT COUNT(*) FROM client_stages s WHERE s.client_id = c.id AND s.status = 'done') AS stages_done,
      (SELECT COUNT(*) FROM client_tasks t WHERE t.client_id = c.id AND t.assignee = 'client' AND t.done = 0) AS waiting_on_client,
      (SELECT COUNT(*) FROM client_messages m WHERE m.client_id = c.id AND m.from_role = 'client' AND m.owner_read_at IS NULL) AS unread,
      (SELECT CASE WHEN f.status = 'draft' AND f.answers = '{}' THEN 'empty' ELSE f.status END FROM client_forms f WHERE f.client_id = c.id) AS form_status,
      (SELECT k.status FROM contracts k WHERE k.client_id = c.id AND k.status <> 'void' LIMIT 1) AS contract_status
      FROM clients c ORDER BY c.created_at DESC, c.id DESC`);
    return { clients: rows.map((r) => ({ ...ownerClient(r), stage: r.stage, stages_total: r.stages_total, stages_done: r.stages_done, waiting_on_client: r.waiting_on_client, unread: r.unread, form_status: r.form_status || 'empty', contract_status: r.contract_status || null })) };
  });

  route('POST', '/api/clients', async (c) => {
    const b = c.body;
    const name = text(b.name, 120, 'Name', true), business = text(b.business_name, 160, 'Business name', true);
    const email = checkEmail(b.email);
    const fields = { phone: text(b.phone, 40, 'Phone'), website: text(b.website, 300, 'Website'), package: text(b.package, 120, 'Package'), price: priceOf(b.price), start_date: dateOf(b.start_date, 'Start date') };
    let id, invite;
    try {
      await db.tx(async () => {
        const t = nowIso();
        const ins = await db.run('INSERT INTO clients(name, business_name, email, email_norm, phone, website, package, price, start_date, status, created_at, updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?) RETURNING id',
          name, business, b.email.trim(), email, fields.phone, fields.website, fields.package, fields.price, fields.start_date, 'invited', t, t);
        id = Number(ins.rows[0].id);
        await applyTemplate(id, fields.start_date);
        invite = await startInvite(id);
      });
    } catch (e) {
      if (isUnique(e)) throw new HttpError(409, 'A client with that email already exists.');
      throw e;
    }
    return { client: ownerClient(await loadClient(id)), ...invite };
  });

  route('GET', '/api/clients/:id', async (c) => {
    const id = idParam(c);
    const r = await loadClient(id);
    const [stages, tasks, updates, messages, links, form, guides, guide_videos] = await Promise.all([stageRows(id), taskRows(id, false), updateRows(id), messageRows(id), linkRows(id), formOf(id), guideState(id), guideVideos()]);
    return { client: ownerClient(r, true), stages, tasks, updates, messages, links, form, guides, guide_videos, portal_settings: await portalSettings(), unread: messages.filter((m) => m.from_role === 'client' && !m.owner_read_at).length };
  });

  route('PATCH', '/api/clients/:id', async (c) => {
    const id = idParam(c);
    const b = c.body;
    const sets = {};
    if ('name' in b) sets.name = text(b.name, 120, 'Name', true);
    if ('business_name' in b) sets.business_name = text(b.business_name, 160, 'Business name', true);
    if ('email' in b) { sets.email = String(b.email).trim(); sets.email_norm = checkEmail(b.email); }
    if ('phone' in b) sets.phone = text(b.phone, 40, 'Phone');
    if ('website' in b) sets.website = text(b.website, 300, 'Website');
    if ('package' in b) sets.package = text(b.package, 120, 'Package');
    if ('price' in b) sets.price = priceOf(b.price);
    if ('start_date' in b) sets.start_date = dateOf(b.start_date, 'Start date');
    if ('working_on' in b) sets.working_on = text(b.working_on, 600, 'Working on now');
    if ('notes' in b) sets.notes = text(b.notes, 4000, 'Notes');
    if ('brand_color' in b) sets.brand_color = colourOf(b.brand_color);
    if ('logo_url' in b) sets.logo_url = logoOf(b.logo_url);
    await loadClient(id);
    const keys = Object.keys(sets);
    if (keys.length) {
      try { await db.run(`UPDATE clients SET ${keys.map((k) => k + ' = ?').join(', ')}, updated_at = ? WHERE id = ?`, ...keys.map((k) => sets[k]), nowIso(), id); } catch (e) {
        if (isUnique(e)) throw new HttpError(409, 'A client with that email already exists.');
        throw e;
      }
    }
    return { client: ownerClient(await loadClient(id), true) };
  });

  route('DELETE', '/api/clients/:id', async (c) => {
    const id = idParam(c);
    await loadClient(id);
    await db.run('DELETE FROM clients WHERE id = ?', id); // everything of theirs goes with it (foreign keys cascade), including their sessions
    return { ok: true };
  });

  route('POST', '/api/clients/:id/invite', async (c) => {
    const id = idParam(c);
    const r = await loadClient(id);
    if (r.status === 'disabled') throw new HttpError(409, 'Turn this client\'s access back on first.');
    const invite = await startInvite(id);
    return { client: ownerClient(await loadClient(id)), ...invite };
  });
  route('POST', '/api/clients/:id/disable', async (c) => {
    const id = idParam(c);
    await loadClient(id);
    await db.run("UPDATE clients SET status = 'disabled', invite_hash = NULL, invite_expires = NULL, updated_at = ? WHERE id = ?", nowIso(), id);
    await db.run('DELETE FROM sessions WHERE client_id = ?', id);
    return { client: ownerClient(await loadClient(id)) };
  });
  route('POST', '/api/clients/:id/enable', async (c) => {
    const id = idParam(c);
    const r = await loadClient(id);
    if (r.status === 'disabled') await db.run('UPDATE clients SET status = ?, updated_at = ? WHERE id = ?', r.password_hash ? 'active' : 'invited', nowIso(), id);
    return { client: ownerClient(await loadClient(id)) };
  });

  /* ---- stages ---- */
  const stageOf = async (id) => { const r = await db.get('SELECT * FROM client_stages WHERE id = ?', id); if (!r) throw new HttpError(404, 'Stage not found'); return r; };
  /* Make one stage the current one: earlier ones are done, later ones are coming up. */
  async function setCurrent(stage) {
    const rows = await stageRows(stage.client_id);
    const t = today();
    let seen = false;
    for (const s of rows) {
      if (Number(s.id) === Number(stage.id)) { seen = true; await db.run("UPDATE client_stages SET status = 'current', done_date = NULL WHERE id = ?", s.id); }
      else if (!seen) await db.run("UPDATE client_stages SET status = 'done', done_date = COALESCE(done_date, ?) WHERE id = ?", t, s.id);
      else await db.run("UPDATE client_stages SET status = 'upcoming', done_date = NULL WHERE id = ?", s.id);
    }
  }
  route('POST', '/api/clients/:id/stages', async (c) => {
    const id = idParam(c);
    await loadClient(id);
    const n = (await db.get('SELECT COUNT(*) AS n, COALESCE(MAX(position), 0) AS p FROM client_stages WHERE client_id = ?', id));
    if (n.n >= MAX_STAGES) throw bad('That is the most stages a project can have.');
    const name = text(c.body.name, 80, 'Stage name', true);
    await db.run('INSERT INTO client_stages(client_id, position, name, description, status, start_date, due_date) VALUES(?,?,?,?,?,?,?)', id, n.p + 1, name, text(c.body.description, 400, 'Description'), 'upcoming', dateOf(c.body.start_date, 'Start date'), dateOf(c.body.due_date, 'Due date'));
    return { stages: await stageRows(id) };
  });
  route('PATCH', '/api/client-stages/:id', async (c) => {
    const s = await stageOf(idParam(c));
    const b = c.body, sets = {};
    if ('name' in b) sets.name = text(b.name, 80, 'Stage name', true);
    if ('description' in b) sets.description = text(b.description, 400, 'Description');
    if ('start_date' in b) sets.start_date = dateOf(b.start_date, 'Start date');
    if ('due_date' in b) sets.due_date = dateOf(b.due_date, 'Due date');
    if ('done_date' in b) sets.done_date = dateOf(b.done_date, 'Done date');
    if ('status' in b) {
      if (!['upcoming', 'current', 'done'].includes(b.status)) throw bad('Unknown stage status.');
      if (b.status === 'current') await setCurrent(s);
      else { sets.status = b.status; sets.done_date = b.status === 'done' ? (sets.done_date || s.done_date || today()) : null; }
    }
    const keys = Object.keys(sets);
    if (keys.length) await db.run(`UPDATE client_stages SET ${keys.map((k) => k + ' = ?').join(', ')} WHERE id = ?`, ...keys.map((k) => sets[k]), s.id);
    return { stages: await stageRows(s.client_id) };
  });
  route('POST', '/api/client-stages/:id/move', async (c) => {
    const s = await stageOf(idParam(c));
    const rows = await stageRows(s.client_id);
    const i = rows.findIndex((r) => Number(r.id) === Number(s.id));
    const j = c.body.dir === 'up' ? i - 1 : c.body.dir === 'down' ? i + 1 : -1;
    if (j >= 0 && j < rows.length) {
      const order = rows.map((r) => Number(r.id));
      [order[i], order[j]] = [order[j], order[i]];
      for (let k = 0; k < order.length; k++) await db.run('UPDATE client_stages SET position = ? WHERE id = ?', k + 1, order[k]);
    }
    return { stages: await stageRows(s.client_id) };
  });
  route('DELETE', '/api/client-stages/:id', async (c) => {
    const s = await stageOf(idParam(c));
    await db.run('DELETE FROM client_stages WHERE id = ?', s.id);
    return { stages: await stageRows(s.client_id) };
  });

  /* ---- tasks ---- */
  const taskOf = async (id) => { const r = await db.get('SELECT * FROM client_tasks WHERE id = ?', id); if (!r) throw new HttpError(404, 'Task not found'); return r; };
  const assignee = (v) => { if (v !== 'client' && v !== 'owner') throw bad('A task belongs to the client or to you.'); return v; };
  route('POST', '/api/clients/:id/tasks', async (c) => {
    const id = idParam(c);
    await loadClient(id);
    const n = await db.get('SELECT COUNT(*) AS n, COALESCE(MAX(position), 0) AS p FROM client_tasks WHERE client_id = ?', id);
    if (n.n >= MAX_TASKS) throw bad('That is the most tasks a project can have.');
    await db.run('INSERT INTO client_tasks(client_id, position, assignee, title, detail, due_date, client_visible, created_at) VALUES(?,?,?,?,?,?,?,?)',
      id, n.p + 1, assignee(c.body.assignee || 'client'), text(c.body.title, 200, 'Task', true), text(c.body.detail, 1000, 'Details'), dateOf(c.body.due_date, 'Due date'), c.body.client_visible === false || c.body.client_visible === 0 ? 0 : 1, nowIso());
    return { tasks: await taskRows(id, false) };
  });
  route('PATCH', '/api/client-tasks/:id', async (c) => {
    const t = await taskOf(idParam(c));
    const b = c.body, sets = {};
    if ('title' in b) sets.title = text(b.title, 200, 'Task', true);
    if ('detail' in b) sets.detail = text(b.detail, 1000, 'Details');
    if ('assignee' in b) sets.assignee = assignee(b.assignee);
    if ('due_date' in b) sets.due_date = dateOf(b.due_date, 'Due date');
    if ('client_visible' in b) sets.client_visible = b.client_visible ? 1 : 0;
    if ('done' in b) { sets.done = b.done ? 1 : 0; sets.done_at = b.done ? nowIso() : null; }
    const keys = Object.keys(sets);
    if (keys.length) await db.run(`UPDATE client_tasks SET ${keys.map((k) => k + ' = ?').join(', ')} WHERE id = ?`, ...keys.map((k) => sets[k]), t.id);
    return { tasks: await taskRows(t.client_id, false) };
  });
  route('DELETE', '/api/client-tasks/:id', async (c) => {
    const t = await taskOf(idParam(c));
    await db.run('DELETE FROM client_tasks WHERE id = ?', t.id);
    return { tasks: await taskRows(t.client_id, false) };
  });

  /* ---- progress updates ---- */
  route('POST', '/api/clients/:id/updates', async (c) => {
    const id = idParam(c);
    await loadClient(id);
    if ((await db.get('SELECT COUNT(*) AS n FROM client_updates WHERE client_id = ?', id)).n >= MAX_UPDATES) throw bad('Too many updates. Delete some old ones first.');
    await db.run('INSERT INTO client_updates(client_id, body, created_at) VALUES(?,?,?)', id, text(c.body.body, 4000, 'Update', true), nowIso());
    return { updates: await updateRows(id) };
  });
  route('DELETE', '/api/client-updates/:id', async (c) => {
    const r = await db.get('SELECT client_id FROM client_updates WHERE id = ?', idParam(c));
    if (!r) throw new HttpError(404, 'Update not found');
    await db.run('DELETE FROM client_updates WHERE id = ?', idParam(c));
    return { updates: await updateRows(r.client_id) };
  });

  /* ---- messages ---- */
  route('POST', '/api/clients/:id/messages', async (c) => {
    const id = idParam(c);
    await loadClient(id);
    if ((await db.get('SELECT COUNT(*) AS n FROM client_messages WHERE client_id = ?', id)).n >= MAX_MESSAGES) throw bad('This conversation is full. Delete some old messages first.');
    const t = nowIso();
    await db.run('INSERT INTO client_messages(client_id, from_role, body, created_at, owner_read_at) VALUES(?,?,?,?,?)', id, 'owner', text(c.body.body, 4000, 'Message', true), t, t);
    return { messages: await messageRows(id) };
  });
  route('POST', '/api/clients/:id/read', async (c) => {
    const id = idParam(c);
    await db.run("UPDATE client_messages SET owner_read_at = ? WHERE client_id = ? AND from_role = 'client' AND owner_read_at IS NULL", nowIso(), id);
    return { ok: true };
  });
  route('DELETE', '/api/client-messages/:id', async (c) => {
    const r = await db.get('SELECT client_id FROM client_messages WHERE id = ?', idParam(c));
    if (!r) throw new HttpError(404, 'Message not found');
    await db.run('DELETE FROM client_messages WHERE id = ?', idParam(c));
    return { messages: await messageRows(r.client_id) };
  });

  /* ---- links ---- */
  route('POST', '/api/clients/:id/links', async (c) => {
    const id = idParam(c);
    await loadClient(id);
    if ((await db.get('SELECT COUNT(*) AS n FROM client_links WHERE client_id = ?', id)).n >= MAX_LINKS) throw bad('That is the most links a project can have.');
    const url = urlOf(c.body.url);
    await db.run('INSERT INTO client_links(client_id, title, url, note, added_by, created_at) VALUES(?,?,?,?,?,?)', id, text(c.body.title, 120, 'Title') || url.slice(0, 120), url, text(c.body.note, 500, 'Note'), 'owner', nowIso());
    return { links: await linkRows(id) };
  });
  route('DELETE', '/api/client-links/:id', async (c) => {
    const r = await db.get('SELECT client_id FROM client_links WHERE id = ?', idParam(c));
    if (!r) throw new HttpError(404, 'Link not found');
    await db.run('DELETE FROM client_links WHERE id = ?', idParam(c));
    return { links: await linkRows(r.client_id) };
  });

  /* ---- setup guides, owner side: switch one on or off for this client, add the guide to-dos to an older client, set a video ---- */
  route('PATCH', '/api/clients/:id/guides/:key', async (c) => {
    const id = idParam(c), key = guideKey(c);
    await loadClient(id);
    if (typeof c.body.enabled !== 'boolean') throw bad('Say whether the guide is on or off.');
    await db.run('INSERT INTO client_guides(client_id, guide_key, enabled) VALUES(?,?,?) ON CONFLICT(client_id, guide_key) DO UPDATE SET enabled = excluded.enabled', id, key, c.body.enabled ? 1 : 0);
    return { guides: await guideState(id), tasks: await taskRows(id, false) };
  });
  route('POST', '/api/clients/:id/guides/todos', async (c) => {
    const id = idParam(c);
    await loadClient(id);
    await db.run("UPDATE client_tasks SET guide = ? WHERE client_id = ? AND assignee = 'client' AND guide IS NULL AND title = ?", 'logins', id, Guides.LOGINS_TODO_TITLE);
    const n = await db.get('SELECT COUNT(*) AS n, COALESCE(MAX(position), 0) AS p FROM client_tasks WHERE client_id = ?', id);
    let p = n.p;
    for (const x of Guides.TODOS) {
      if (await db.get('SELECT id FROM client_tasks WHERE client_id = ? AND guide = ?', id, x.guide)) continue;
      const st = (await guideState(id)).find((g) => g.key === x.guide);
      await db.run("INSERT INTO client_tasks(client_id, position, assignee, title, detail, guide, done, done_at, created_at) VALUES(?,?,?,?,?,?,?,?,?)", id, ++p, 'client', x.title, x.detail, x.guide, st.done ? 1 : 0, st.done ? st.done_at : null, nowIso());
    }
    return { tasks: await taskRows(id, false) };
  });
  route('PUT', '/api/portal-settings', async (c) => {
    const b = c.body || {};
    if ('explainer_url' in b) {
      const url = String(b.explainer_url || '').trim();
      if (!url) await db.run("DELETE FROM settings WHERE key = 'portal_explainer'");
      else {
        if (url.length > 300 || !Guides.youtubeId(url)) throw bad('Enter a YouTube link, like https://www.youtube.com/watch?v=abcdefghijk');
        await db.run("INSERT INTO settings(key, value) VALUES('portal_explainer', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", JSON.stringify({ url, title: text(b.explainer_title, 120, 'Video title') || '' }));
      }
    }
    if ('whatsapp' in b || 'instagram' in b || 'email' in b) {
      const cur = (await portalSettings()).contact;
      const digits = 'whatsapp' in b ? String(b.whatsapp || '').replace(/[^0-9]/g, '') : cur.whatsapp;
      if (digits && (digits.length < 8 || digits.length > 15)) throw bad('Enter the WhatsApp number with the country code, like 27821234567.');
      const handle = 'instagram' in b ? String(b.instagram || '').trim().replace(/^https?:\/\/(www\.)?instagram\.com\//i, '').replace(/^@/, '').replace(/[/?#].*$/, '') : cur.instagram;
      if (handle && !/^[A-Za-z0-9._]{1,30}$/.test(handle)) throw bad('Enter the Instagram name only, like sitesbynjabulo.');
      const email = 'email' in b ? String(b.email || '').trim() : cur.email;
      if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw bad('That email does not look right.');
      await db.run("INSERT INTO settings(key, value) VALUES('portal_contact', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", JSON.stringify({ whatsapp: digits, instagram: handle, email }));
    }
    return { portal_settings: await portalSettings() };
  });
  /* A video for a guide is the same for every client, so it is kept in settings, not per client. An empty link clears it. */
  route('PUT', '/api/guide-videos/:key', async (c) => {
    const key = guideKey(c);
    if (!Guides.GUIDE_KEYS.includes(key)) throw new HttpError(404, 'Guide not found');
    const url = String(c.body.url || '').trim();
    if (!url) await db.run('DELETE FROM settings WHERE key = ?', videoKey(key));
    else {
      if (url.length > 300 || !Guides.youtubeId(url)) throw bad('Enter a YouTube link, like https://www.youtube.com/watch?v=abcdefghijk');
      await db.run('INSERT INTO settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', videoKey(key), JSON.stringify({ url, title: text(c.body.title, 120, 'Video title') || '' }));
    }
    return { guide_videos: await guideVideos() };
  });

  /* ---- the onboarding form, owner side: answers come with the client (GET /api/clients/:id); the owner can let the client edit again ---- */
  route('POST', '/api/clients/:id/form/reopen', async (c) => {
    const id = idParam(c);
    await loadClient(id);
    await db.run(`INSERT INTO client_forms(client_id, answers, status, reopened_at, updated_at) VALUES(?, '{}', 'draft', ?, ?)
      ON CONFLICT(client_id) DO UPDATE SET status = 'draft', reopened_at = excluded.reopened_at, updated_at = excluded.updated_at`, id, nowIso(), nowIso());
    return { form: await formOf(id) };
  });

  /* ======================================================================================================
     PORTAL ROUTES (client session only). The client id ALWAYS comes from the session.
     ====================================================================================================== */
  const P = (method, path, fn) => route(method, path, fn, { portal: true });
  const me = (c) => c.session.client_id;

  P('GET', '/api/portal', async (c) => {
    const id = me(c);
    const r = await loadClient(id);
    const [stages, tasks, updates, messages, links, form, guides, guide_videos, ct] = await Promise.all([stageRows(id), taskRows(id, true), updateRows(id), messageRows(id), linkRows(id), formOf(id), guideState(id), guideVideos(),
      db.get("SELECT id, status, signed_at FROM contracts WHERE client_id = ? AND status IN ('sent', 'signed')", id)]);
    return {
      // note what is left out on purpose: price, package, notes, invite and password fields, and the deposit date and note
      client: { name: r.name, business_name: r.business_name, email: r.email, start_date: r.start_date, working_on: r.working_on, logo_url: r.logo_url || null, brand_color: r.brand_color || null },
      portal_settings: await portalSettings(),
      stages, tasks, updates,
      messages: messages.map((m) => ({ id: m.id, from_role: m.from_role, body: m.body, created_at: m.created_at, unread: m.from_role === 'owner' && !m.client_read_at })),
      links, form,
      guides: guides.filter((g) => g.enabled && !g.hidden).map((g) => ({ key: g.key, done: g.done })), guide_videos,
      // the agreement: only that one exists for them and is sent or signed (the text itself comes from /api/portal/contract). The deposit is just a yes or no.
      contract: ct ? { id: Number(ct.id), status: ct.status, signed_at: ct.signed_at } : null,
      deposit: { received: !!r.deposit_received },
    };
  });
  P('POST', '/api/portal/tasks/:id', async (c) => {
    const id = me(c);
    const done = !!c.body.done;
    const own = await db.get("SELECT title FROM client_tasks WHERE id = ? AND client_id = ? AND assignee = 'client'", idParam(c), id);
    if (own && own.title === Contract.SIGN_TASK_TITLE) throw new HttpError(409, 'This one ticks itself when you sign your agreement.');
    const guided = await db.get("SELECT guide FROM client_tasks WHERE id = ? AND client_id = ? AND assignee = 'client' AND guide IS NOT NULL", idParam(c), id);
    if (guided) throw new HttpError(409, 'This one ticks when you press Done at the end of its guide.');
    const r = await db.run("UPDATE client_tasks SET done = ?, done_at = ? WHERE id = ? AND client_id = ? AND assignee = 'client'", done ? 1 : 0, done ? nowIso() : null, idParam(c), id);
    if (!r.changes) throw new HttpError(404, 'Task not found');
    return { tasks: await taskRows(id, true) };
  });
  /* Done on a setup guide, or a tick on one directory. The client id comes from the session only, and a guide the owner switched off does not exist for them. */
  P('POST', '/api/portal/guides/:key', async (c) => {
    const id = me(c), key = guideKey(c);
    if (typeof c.body.done !== 'boolean') throw bad('Say whether it is done.');
    const done = c.body.done;
    const all = await guideState(id);
    const g = all.find((x) => x.key === key);
    if (!g.enabled || g.hidden) throw new HttpError(404, 'Guide not found');
    if (Guides.isDirectory(key) && !all.find((x) => x.key === 'citations').enabled) throw new HttpError(404, 'Guide not found');
    if (key === 'citations' && done) {
      const left = all.filter((x) => Guides.isDirectory(x.key) && x.enabled && !Guides.isOptional(x.key) && !x.done).length;
      if (left) throw new HttpError(409, 'Tick every directory first. ' + left + ' to go.');
    }
    await setGuideDone(id, key, done);
    if (Guides.isDirectory(key)) {
      if (!done && all.find((x) => x.key === 'citations').done) { await setGuideDone(id, 'citations', false); await syncGuideTask(id, 'citations', false); }
    } else await syncGuideTask(id, key, done);
    return { guides: (await guideState(id)).filter((x) => x.enabled && !x.hidden).map((x) => ({ key: x.key, done: x.done })), tasks: await taskRows(id, true) };
  });
  P('POST', '/api/portal/messages', async (c) => {
    const id = me(c);
    if ((await db.get('SELECT COUNT(*) AS n FROM client_messages WHERE client_id = ?', id)).n >= MAX_MESSAGES) throw bad('This conversation is full. Please contact us another way.');
    const t = nowIso();
    await db.run('INSERT INTO client_messages(client_id, from_role, body, created_at, client_read_at) VALUES(?,?,?,?,?)', id, 'client', text(c.body.body, 4000, 'Message', true), t, t);
    const rows = await messageRows(id);
    return { messages: rows.map((m) => ({ id: m.id, from_role: m.from_role, body: m.body, created_at: m.created_at, unread: m.from_role === 'owner' && !m.client_read_at })) };
  });
  P('POST', '/api/portal/read', async (c) => {
    await db.run("UPDATE client_messages SET client_read_at = ? WHERE client_id = ? AND from_role = 'owner' AND client_read_at IS NULL", nowIso(), me(c));
    return { ok: true };
  });
  P('POST', '/api/portal/links', async (c) => {
    const id = me(c);
    if ((await db.get('SELECT COUNT(*) AS n FROM client_links WHERE client_id = ?', id)).n >= MAX_LINKS) throw bad('That is the most links we can keep.');
    const url = urlOf(c.body.url);
    await db.run('INSERT INTO client_links(client_id, title, url, note, added_by, created_at) VALUES(?,?,?,?,?,?)', id, text(c.body.title, 120, 'Title') || url.slice(0, 120), url, text(c.body.note, 500, 'Note'), 'client', nowIso());
    return { links: await linkRows(id) };
  });
  P('DELETE', '/api/portal/links/:id', async (c) => {
    const id = me(c);
    const r = await db.run("DELETE FROM client_links WHERE id = ? AND client_id = ? AND added_by = 'client'", idParam(c), id);
    if (!r.changes) throw new HttpError(404, 'Link not found');
    return { links: await linkRows(id) };
  });
  P('POST', '/api/portal/password', async (c) => {
    const id = me(c);
    const r = await loadClient(id);
    if (!verifyPassword(String(c.body.old || '').slice(0, 200), r.password_hash)) throw bad('Your current password is not right.');
    const pw = String(c.body.new || '');
    if (pw.length < 8) throw bad('Use at least 8 characters.');
    if (pw.length > 200) throw bad('That password is too long.');
    await db.run('UPDATE clients SET password_hash = ?, updated_at = ? WHERE id = ?', hashPassword(pw), nowIso(), id);
    await db.run('DELETE FROM sessions WHERE client_id = ?', id);
    await newSession(c.req, c.res, { role: 'client', client_id: id });
    return { ok: true };
  });

  /* ---- the onboarding form, client side. One row per client. Saving is refused once it is submitted. ---- */
  async function saveDraft(id, input) {
    const cur = await formOf(id);
    if (cur.status === 'submitted') throw new HttpError(409, 'Your answers were sent already. Send us a message if something needs to change.');
    const answers = Form.cleanAnswers(input);
    await db.run(`INSERT INTO client_forms(client_id, answers, status, updated_at) VALUES(?,?,'draft',?)
      ON CONFLICT(client_id) DO UPDATE SET answers = excluded.answers, updated_at = excluded.updated_at WHERE client_forms.status <> 'submitted'`, id, JSON.stringify(answers), nowIso());
    return answers;
  }
  P('PUT', '/api/portal/form', async (c) => {
    await saveDraft(me(c), c.body.answers);
    return { form: await formOf(me(c)) };
  });
  P('POST', '/api/portal/form/submit', async (c) => {
    const id = me(c);
    if (c.body.answers !== undefined) await saveDraft(id, c.body.answers);
    const cur = await formOf(id);
    if (cur.status === 'submitted') throw new HttpError(409, 'Your answers were sent already.');
    const missing = Form.missingRequired(cur.answers);
    if (missing.length) throw bad('A few answers are still needed: ' + missing.map((m) => m.label).join('; ') + '.', { missing });
    const t = nowIso();
    const r = await db.run("UPDATE client_forms SET status = 'submitted', submitted_at = ?, updated_at = ? WHERE client_id = ? AND status <> 'submitted'", t, t, id);
    if (!r.changes) throw new HttpError(409, 'Your answers were sent already.');
    await db.run("UPDATE client_tasks SET done = 1, done_at = COALESCE(done_at, ?) WHERE client_id = ? AND assignee = 'client' AND title = ?", t, id, DEFAULT_CLIENT_TASKS[0].title); // the first to-do ticks itself
    return { form: await formOf(id) };
  });
}

module.exports = { register, DEFAULT_STAGES, DEFAULT_CLIENT_TASKS, DEFAULT_OWNER_TASKS };
