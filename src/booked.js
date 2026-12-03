'use strict';
/* Booked calls and the texts that go with them (the Scripts page). Owner only: every route here uses the default of route(), which is owner session only,
   and nothing in this file is reachable from the client portal.

   Nothing is ever sent from here. A text is a row the owner copies or opens in his phone's Messages and then marks as sent.
   booked_messages.channel ('sms' by default) is the one column a future sender (an SMS provider, a CRM) would key on. */
const Lib = require('../public/lib.js');

const CALL_STATUS = ['scheduled', 'done', 'no_show', 'cancelled'];
const MAX_BODY = 1000;
const HOUR = 3600000;

function register(ctx) {
  const { route, db, HttpError, bad, clean, nowIso, getSettings, nowFrom, getLeadRow } = ctx;
  const tx = (fn) => db.tx(fn);

  /* ---------- views ---------- */
  const leadBrief = (r) => ({ id: r.lead_id != null ? Number(r.lead_id) : Number(r.id), business_name: r.business_name, owner_name: r.owner_name, phone: r.phone, city: r.city, state: r.state,
    tz: Lib.tzForLead(r), status: r.lead_status || r.status, opted_out: !!r.opted_out });
  /* what a message is right now: sent, skipped, too late, due now or scheduled. A text tied to a call that has already started is too late whatever its time was. */
  function stateOf(m, callAtMs, nowMs) {
    if (m.status === 'sent' || m.status === 'skipped' || m.status === 'too_late') return m.status;
    if (m.booked_call_id != null && callAtMs != null && callAtMs <= nowMs) return 'too_late';
    if (m.due_at && Date.parse(m.due_at) <= nowMs) return 'due';
    return 'scheduled';
  }
  const sit = (id) => Lib.SITUATIONS.find((x) => x.id === id);
  function messageView(m, callAtMs, nowMs) {
    const s = sit(m.situation);
    return { id: Number(m.id), booked_call_id: m.booked_call_id == null ? null : Number(m.booked_call_id), lead_id: Number(m.lead_id), situation: m.situation, name: s ? s.name : m.situation,
      body: m.body, due_at: m.due_at, status: m.status, state: stateOf(m, callAtMs, nowMs), sent_at: m.sent_at, channel: m.channel };
  }
  const CALL_SQL = `SELECT b.*, l.business_name, l.owner_name, l.phone, l.city, l.state, l.timezone, l.status AS lead_status, l.opted_out FROM booked_calls b JOIN leads l ON l.id = b.lead_id`;
  async function callViews(rows, now) {
    const nowMs = now.getTime();
    const ids = rows.map((r) => Number(r.id));
    const msgs = ids.length ? await db.all('SELECT * FROM booked_messages WHERE booked_call_id = ANY(?::int[]) ORDER BY due_at ASC NULLS LAST, id ASC', ids) : [];
    return rows.map((r) => {
      const at = Date.parse(r.call_at);
      const lead = leadBrief(r);
      return { id: Number(r.id), lead_id: Number(r.lead_id), call_at: r.call_at, call_tz: r.call_tz, tz: lead.tz || r.call_tz, status: r.status, notes: r.notes, created_at: r.created_at,
        call_passed: at <= nowMs, lead, messages: msgs.filter((m) => Number(m.booked_call_id) === Number(r.id)).map((m) => messageView(m, at, nowMs)) };
    });
  }
  async function dueRows(now) {
    const n = now.toISOString();
    return db.all(`SELECT m.*, b.call_at, b.call_tz, l.business_name, l.owner_name, l.phone, l.city, l.state, l.timezone, l.status AS lead_status, l.opted_out
      FROM booked_messages m JOIN booked_calls b ON b.id = m.booked_call_id JOIN leads l ON l.id = m.lead_id
      WHERE m.status = 'pending' AND b.status = 'scheduled' AND b.call_at > ? AND m.due_at IS NOT NULL AND m.due_at <= ? AND l.opted_out = 0
      ORDER BY m.due_at ASC, m.id ASC`, n, n);
  }
  async function dueCount(now) {
    const n = now.toISOString();
    return (await db.get(`SELECT COUNT(*) AS n FROM booked_messages m JOIN booked_calls b ON b.id = m.booked_call_id JOIN leads l ON l.id = m.lead_id
      WHERE m.status = 'pending' AND b.status = 'scheduled' AND b.call_at > ? AND m.due_at IS NOT NULL AND m.due_at <= ? AND l.opted_out = 0`, n, n)).n;
  }

  /* ---------- the plan for one call ---------- */
  /* The three steps that start by themselves when a call is booked, with their due times in absolute UTC: the confirmation is due now, the
     reminders are exactly 24 hours and 1 hour before the call. A reminder whose time has already passed is "too late", not due. A daylight saving
     change does not matter, the hours are counted on the clock, not on the wall. */
  function plan(callAtMs, nowMs) {
    const mk = (situation, dueMs) => ({ situation, due_at: new Date(dueMs).toISOString(), status: dueMs <= nowMs && situation !== 'confirm' ? 'too_late' : 'pending' });
    return [mk('confirm', nowMs), mk('remind24', callAtMs - 24 * HOUR), mk('remind1', callAtMs - HOUR)];
  }
  async function addSteps(call, lead, s, nowMs) {
    const callAtMs = Date.parse(call.call_at);
    const tz = Lib.tzForLead(lead) || call.call_tz;
    for (const p of plan(callAtMs, nowMs)) {
      const body = Lib.fillText(s['msg_' + p.situation], Lib.textCtx(lead, { call_at: call.call_at, call_tz: tz }, s));
      await db.run('INSERT INTO booked_messages(booked_call_id, lead_id, situation, body, due_at, status, channel, created_at) VALUES(?,?,?,?,?,?,?,?)',
        call.id, lead.id, p.situation, body, p.due_at, p.status, 'sms', nowIso());
    }
  }

  /* the date and time of a call: either an absolute ISO time (call_at) or what he typed (call_local, 'YYYY-MM-DDTHH:mm') in the zone call_tz */
  function parseCall(b, lead, now) {
    const leadTz = Lib.tzForLead(lead);
    let writtenIn = leadTz;
    if (b.call_tz) {
      try { Lib.parts(new Date(), String(b.call_tz)); } catch (e) { throw bad('Unknown time zone: ' + b.call_tz); }
      writtenIn = String(b.call_tz);
    }
    if (!writtenIn) throw bad('Pick a time zone for this call. This lead has no state or time zone saved, and I will not guess one.');
    let at;
    if (b.call_local) {
      at = Lib.zonedToUtc(String(b.call_local), writtenIn);
      if (!at) throw bad('The date and time are not valid. Use a date and a time.');
    } else if (b.call_at) {
      const d = new Date(b.call_at);
      if (isNaN(d)) throw bad('The date and time are not valid.');
      at = d.toISOString();
    } else throw bad('Pick a date and a time for the call.');
    const ms = Date.parse(at);
    if (ms <= now.getTime()) throw bad('Pick a time in the future.');
    if (ms > now.getTime() + 400 * 24 * HOUR) throw bad('That date is more than a year away. Check the date.');
    return { call_at: at, call_tz: leadTz || writtenIn };
  }

  /* The older Deal section on the lead page and the booked list on Today read deals.call_at. Keep them in step, so booking here shows up there too. */
  async function syncDeal(leadId, call, result) {
    if (call) await db.run(`INSERT INTO deals(lead_id, call_at, call_result, updated_at) VALUES(?,?,?,?) ON CONFLICT(lead_id) DO UPDATE SET call_at = excluded.call_at, call_result = excluded.call_result, updated_at = excluded.updated_at`, leadId, call.call_at, result, nowIso());
    else await db.run('UPDATE deals SET call_at = NULL, call_result = NULL, updated_at = ? WHERE lead_id = ?', nowIso(), leadId);
  }

  async function oneCall(id, now) {
    const row = await db.get(CALL_SQL + ' WHERE b.id = ?', id);
    if (!row) throw new HttpError(404, 'Booked call not found');
    return (await callViews([row], now))[0];
  }

  /* ---------- routes ---------- */
  route('GET', '/api/booked', async (c) => {
    const now = nowFrom(c.query);
    const rows = await db.all(CALL_SQL + " WHERE b.status = 'scheduled' ORDER BY b.call_at ASC, b.id ASC");
    const past = await db.all(CALL_SQL + " WHERE b.status <> 'scheduled' ORDER BY b.call_at DESC, b.id DESC LIMIT 20");
    const due = (await dueRows(now)).map((m) => ({ ...messageView(m, Date.parse(m.call_at), now.getTime()), call_at: m.call_at, tz: Lib.tzForLead(m) || m.call_tz, lead: leadBrief(m) }));
    return { now: now.toISOString(), due_count: due.length, due, calls: await callViews(rows, now), past: (await callViews(past, now)).map((x) => ({ ...x, messages: [] })) };
  });
  route('GET', '/api/booked/due-count', async (c) => ({ due: await dueCount(nowFrom(c.query)) }));
  route('GET', '/api/booked/lead/:id', async (c) => {
    const now = nowFrom(c.query);
    const id = Number(c.params.id);
    if (!(await getLeadRow(id))) throw new HttpError(404, 'Lead not found');
    const rows = await db.all(CALL_SQL + " WHERE b.lead_id = ? ORDER BY (b.status = 'scheduled') DESC, b.call_at DESC LIMIT 10", id);
    return { calls: await callViews(rows, now) };
  });

  route('POST', '/api/booked/calls', async (c) => {
    const now = nowFrom(c.query);
    const leadId = Number(c.body.lead_id);
    if (!Number.isInteger(leadId) || leadId < 1) throw bad('Pick the lead this call is with.');
    const lead = await getLeadRow(leadId);
    if (!lead) throw new HttpError(404, 'Lead not found');
    if (lead.opted_out) throw new HttpError(409, 'This lead opted out. Nothing can be booked or sent to them.');
    const dup = await db.get("SELECT id FROM booked_calls WHERE lead_id = ? AND status = 'scheduled'", leadId);
    if (dup) throw new HttpError(409, 'This lead already has a booked call. Change that one instead.', { call_id: Number(dup.id) });
    const when = parseCall(c.body, lead, now);
    const notes = clean(c.body.notes);
    if (notes && notes.length > 1000) throw bad('Notes are too long.');
    const s = await getSettings();
    const id = await tx(async () => {
      const res = await db.run('INSERT INTO booked_calls(lead_id, call_at, call_tz, status, notes, created_at, updated_at) VALUES(?,?,?,?,?,?,?) RETURNING id', leadId, when.call_at, when.call_tz, 'scheduled', notes, nowIso(), nowIso());
      const callId = Number(res.rows[0].id);
      await addSteps({ id: callId, ...when }, lead, s, now.getTime());
      if (lead.status !== 'closed' && lead.status !== 'proposal_sent') await db.run("UPDATE leads SET status = 'call_booked', next_followup = NULL, updated_at = ? WHERE id = ?", nowIso(), leadId);
      await syncDeal(leadId, when, 'pending');
      return callId;
    });
    return oneCall(id, now);
  });

  route('PATCH', '/api/booked/calls/:id', async (c) => {
    const now = nowFrom(c.query);
    const id = Number(c.params.id);
    const cur = await db.get('SELECT * FROM booked_calls WHERE id = ?', id);
    if (!cur) throw new HttpError(404, 'Booked call not found');
    const lead = await getLeadRow(Number(cur.lead_id));
    const b = c.body || {};
    const wantsTime = b.call_at || b.call_local;
    if (b.status !== undefined && !CALL_STATUS.includes(b.status)) throw bad('Status must be scheduled, done, no_show or cancelled.');
    if (b.status && b.status !== 'scheduled' && b.status !== cur.status && cur.status !== 'scheduled') throw new HttpError(409, 'This call is already marked ' + cur.status.replace('_', ' ') + '.');
    if (b.status === 'scheduled' && cur.status !== 'scheduled') throw new HttpError(409, 'A call that was closed cannot be opened again. Book a new one.');
    if (wantsTime && cur.status !== 'scheduled') throw new HttpError(409, 'Only a scheduled call can be moved.');
    const notes = 'notes' in b ? clean(b.notes) : cur.notes;
    if (notes && notes.length > 1000) throw bad('Notes are too long.');
    const s = await getSettings();
    await tx(async () => {
      if (wantsTime) {
        const when = parseCall(b, lead, now);
        await db.run('UPDATE booked_calls SET call_at = ?, call_tz = ?, notes = ?, updated_at = ? WHERE id = ?', when.call_at, when.call_tz, notes, nowIso(), id);
        // every text that was not sent is made again for the new time; the ones already sent stay as the record
        await db.run("DELETE FROM booked_messages WHERE booked_call_id = ? AND status <> 'sent'", id);
        await addSteps({ id, ...when }, lead, s, now.getTime());
        await syncDeal(Number(cur.lead_id), when, 'pending');
      } else if (b.status && b.status !== cur.status) {
        await db.run('UPDATE booked_calls SET status = ?, notes = ?, updated_at = ? WHERE id = ?', b.status, notes, nowIso(), id);
        await db.run("UPDATE booked_messages SET status = 'skipped' WHERE booked_call_id = ? AND status = 'pending'", id);
        if (b.status === 'cancelled') {
          await syncDeal(Number(cur.lead_id), null);
          if (lead.status === 'call_booked') await db.run("UPDATE leads SET status = 'replied', updated_at = ? WHERE id = ?", nowIso(), lead.id);
        } else {
          const deal = await db.get('SELECT call_at FROM deals WHERE lead_id = ?', Number(cur.lead_id));
          if (deal && deal.call_at === cur.call_at) await db.run('UPDATE deals SET call_result = ?, updated_at = ? WHERE lead_id = ?', b.status === 'done' ? 'show' : 'no_show', nowIso(), Number(cur.lead_id));
        }
      } else if ('notes' in b) {
        await db.run('UPDATE booked_calls SET notes = ?, updated_at = ? WHERE id = ?', notes, nowIso(), id);
      }
    });
    return oneCall(id, now);
  });

  /* ---------- messages ---------- */
  const cleanBody = (v) => {
    const t = String(v == null ? '' : v).trim();
    if (!t) throw bad('The text cannot be empty.');
    if (t.length > MAX_BODY) throw bad('The text is too long (the limit is ' + MAX_BODY + ' characters).');
    return t;
  };
  async function logSent(m, lead, at) {
    await db.run('INSERT INTO contacts(lead_id, channel, outcome, direction, content, note, "at", created_at) VALUES(?,?,?,?,?,?,?,?)',
      lead.id, 'text', 'sent', 'out', m.body, 'Marked as sent on the Scripts page (' + (sit(m.situation) ? sit(m.situation).name : m.situation) + ')', at, nowIso());
  }
  async function msgOut(id, now) {
    const m = await db.get('SELECT m.*, b.call_at FROM booked_messages m LEFT JOIN booked_calls b ON b.id = m.booked_call_id WHERE m.id = ?', id);
    return { message: messageView(m, m.call_at ? Date.parse(m.call_at) : null, now.getTime()), due_count: await dueCount(now) };
  }

  route('GET', '/api/booked/messages', async (c) => {
    const now = nowFrom(c.query);
    const leadId = Number(c.query.lead_id);
    if (!Number.isInteger(leadId) || leadId < 1) throw bad('lead_id is required.');
    const rows = await db.all('SELECT m.*, b.call_at FROM booked_messages m LEFT JOIN booked_calls b ON b.id = m.booked_call_id WHERE m.lead_id = ? ORDER BY m.id DESC LIMIT 100', leadId);
    return { messages: rows.map((m) => messageView(m, m.call_at ? Date.parse(m.call_at) : null, now.getTime())) };
  });

  /* A text for a situation (maybe, call back later, audit...). It is not tied to a call. With sent: true it is recorded as sent straight away. */
  route('POST', '/api/booked/messages', async (c) => {
    const now = nowFrom(c.query);
    const leadId = Number(c.body.lead_id);
    if (!Number.isInteger(leadId) || leadId < 1) throw bad('Pick the lead this text is for.');
    const lead = await getLeadRow(leadId);
    if (!lead) throw new HttpError(404, 'Lead not found');
    if (!sit(c.body.situation)) throw bad('Unknown situation: ' + c.body.situation);
    const body = cleanBody(c.body.body);
    const sent = c.body.sent === true;
    if (sent && lead.opted_out) throw new HttpError(409, 'This lead opted out. Nothing can be sent to them.');
    const id = await tx(async () => {
      const res = await db.run('INSERT INTO booked_messages(booked_call_id, lead_id, situation, body, due_at, status, sent_at, channel, created_at) VALUES(?,?,?,?,?,?,?,?,?) RETURNING id',
        null, leadId, c.body.situation, body, null, sent ? 'sent' : 'pending', sent ? now.toISOString() : null, 'sms', nowIso());
      if (sent) await logSent({ body, situation: c.body.situation }, lead, now.toISOString());
      return Number(res.rows[0].id);
    });
    return msgOut(id, now);
  });

  route('PATCH', '/api/booked/messages/:id', async (c) => {
    const now = nowFrom(c.query);
    const id = Number(c.params.id);
    const cur = await db.get('SELECT * FROM booked_messages WHERE id = ?', id);
    if (!cur) throw new HttpError(404, 'Text not found');
    const b = c.body || {};
    if (cur.status === 'sent') throw new HttpError(409, 'This text is already marked as sent.');
    if (b.status !== undefined && !['pending', 'sent', 'skipped'].includes(b.status)) throw bad('Status must be pending, sent or skipped.');
    if (b.status === 'pending' && cur.status !== 'skipped') throw bad('Only a skipped text can be put back.');
    const body = 'body' in b ? cleanBody(b.body) : cur.body;
    const lead = await getLeadRow(Number(cur.lead_id));
    if (b.status === 'sent' && lead.opted_out) throw new HttpError(409, 'This lead opted out. Nothing can be sent to them.');
    await tx(async () => {
      const status = b.status || cur.status;
      await db.run('UPDATE booked_messages SET body = ?, status = ?, sent_at = ? WHERE id = ?', body, status, status === 'sent' ? now.toISOString() : null, id);
      if (status === 'sent') await logSent({ body, situation: cur.situation }, lead, now.toISOString());
    });
    return msgOut(id, now);
  });
}

module.exports = { register };
