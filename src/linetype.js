'use strict';
/* Phone line type lookups through PhoneValidator (https://www.phonevalidator.com/docs/api, API v5).
   One number per request: POST /v5/lookups. The key is read from the PHONEVALIDATOR_API_KEY environment variable (Vercel), sent only
   in the Authorization header, and never logged, stored or returned by this app. A lookup is billed even when the number turns out
   to be invalid; errors and rate limited requests are not. The base address can be overridden with PHONEVALIDATOR_BASE (tests only). */
const crypto = require('node:crypto');

const LINE_TYPES = ['mobile', 'landline', 'voip', 'toll_free', 'unknown'];
const base = () => String(process.env.PHONEVALIDATOR_BASE || 'https://api.phonevalidator.com').replace(/\/+$/, '');
const apiKey = () => String(process.env.PHONEVALIDATOR_API_KEY || '').trim();
/* live keys start pv_live_, test keys pv_test_; keys made before November 2026 look different but still work, so they count as live */
const keyMode = (k) => (!k ? 'none' : /^pv_test_/.test(k) ? 'test' : 'live');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class LineError extends Error {
  constructor(code, message, retryAfter) { super(message); this.code = code; this.retryAfter = retryAfter || 0; }
}
/* codes that mean "stop the whole run": nothing else will work until the owner fixes something */
const STOP_CODES = new Set(['no_key', 'bad_key', 'no_funds', 'inactive', 'test_key']);

/* The service allows 25 requests a second per account. This keeps this app under about 20, across every call in one server instance. */
const MIN_GAP_MS = 50;
let nextSlot = 0;
async function pace() {
  const now = Date.now();
  const at = Math.max(now, nextSlot);
  nextSlot = at + MIN_GAP_MS;
  if (at > now) await sleep(at - now);
}

/* +1XXXXXXXXXX for a 10 digit US number (the tracker stores phone_norm as 10 digits); anything longer is sent with a plus sign */
function toE164(phoneNorm) {
  const d = String(phoneNorm || '').replace(/\D/g, '');
  if (d.length === 10) return '+1' + d;
  if (d.length === 11 && d[0] === '1') return '+' + d;
  return d.length >= 7 ? '+' + d : '';
}
const idempotencyKey = (leadId, phoneNorm) => 'lt-' + leadId + '-' + crypto.createHash('sha256').update(String(phoneNorm)).digest('hex').slice(0, 16);

async function request(method, path, key, body, headers) {
  await pace();
  let res;
  try {
    res = await fetch(base() + path, {
      method,
      headers: { Authorization: 'Bearer ' + key, Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}), ...(headers || {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(15000),
    });
  } catch (e) { const why = String((e && e.cause && (e.cause.code || e.cause.message)) || (e && (e.name + ': ' + e.message)) || '').replace(/pv_(live|test)_w+/g, '<key>').slice(0, 140); throw new LineError('network', 'Could not reach PhoneValidator (' + why + '). Check your internet and try again.'); }
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch (e) { /* not json */ }
  if (res.ok) return json || {};
  const code = json && json.error && json.error.code;
  const wait = Math.max(0, Math.min(Number(res.headers.get('retry-after')) || 1, 10));
  if (res.status === 401) throw new LineError('bad_key', 'PhoneValidator did not accept the key. Check PHONEVALIDATOR_API_KEY in Vercel, then redeploy.');
  if (res.status === 402) throw new LineError('no_funds', 'The PhoneValidator balance is used up. Add funds in your PhoneValidator account, then run it again.');
  if (res.status === 403) throw new LineError('inactive', 'PhoneValidator says this account is not active (' + (code || 'blocked') + '). Check your PhoneValidator account.');
  if (res.status === 429) throw new LineError('rate_limited', 'PhoneValidator is busy, slowing down.', wait);
  if (res.status === 503) throw new LineError('unavailable', 'PhoneValidator carrier data is temporarily unavailable.', wait);
  if (res.status === 400 && code === 'test_mode_number') throw new LineError('test_key', 'This is a test key. Test keys only answer a few fixed test numbers. Put the live key (starts with pv_live_) in PHONEVALIDATOR_API_KEY, then redeploy.');
  throw new LineError('error', 'PhoneValidator returned an error' + (code ? ' (' + code + ')' : ' (HTTP ' + res.status + ')') + '.');
}

/* One lookup. A busy answer (429 or 503) is waited out once, then given up on for this number. */
async function lookup(key, leadId, phoneNorm) {
  const phone = toE164(phoneNorm);
  if (!phone) throw new LineError('bad_number', 'Not a phone number.');
  const body = { phone_number: phone, default_country: 'US' };
  const headers = { 'Idempotency-Key': idempotencyKey(leadId, phoneNorm) };
  for (let attempt = 0; ; attempt++) {
    try { return await request('POST', '/v5/lookups', key, body, headers); } catch (e) {
      if ((e.code === 'rate_limited' || e.code === 'unavailable') && attempt < 1) { await sleep(Math.min(e.retryAfter || 1, 3) * 1000); continue; }
      throw e;
    }
  }
}
const account = (key) => request('GET', '/v5/account', key);

/* the answer as the columns on the lead */
function toColumns(j) {
  const valid = !!(j && j.valid);
  const t = valid ? String(j.line_type || 'unknown').toLowerCase() : null;
  return {
    line_valid: valid ? 1 : 0,
    line_type: valid ? (LINE_TYPES.includes(t) ? t : 'unknown') : null,
    carrier: valid && j.carrier ? String(j.carrier).slice(0, 120) : null,
    line_ported: valid && typeof j.ported === 'boolean' ? (j.ported ? 1 : 0) : null,
    voip_provider: valid && j.voip_provider ? String(j.voip_provider).slice(0, 120) : null,
  };
}

module.exports = { LINE_TYPES, STOP_CODES, LineError, apiKey, keyMode, toE164, idempotencyKey, lookup, account, toColumns };
