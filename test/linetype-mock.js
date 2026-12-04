'use strict';
/* A pretend PhoneValidator API for tests. It follows the shapes in the published v5 reference (POST /v5/lookups, GET /v5/account,
   Bearer key, JSON errors) and records every call it receives. The answer depends on the LAST DIGIT of the number:
   0 to 2 mobile, 3 to 4 landline, 5 voip (Google Voice), 6 toll free, 7 not in service (valid false), 8 unknown, 9 landline.
   Test keys (pv_test_) only answer the fixed test numbers from the docs; anything else is 400 test_mode_number. */
const http = require('node:http');

const TEST_NUMBERS = {
  '+12025550100': { line_type: 'mobile', carrier: 'T-MOBILE', ported: false },
  '+12025550101': { line_type: 'mobile', carrier: 'T-MOBILE', ported: true },
  '+12025550102': { line_type: 'landline', carrier: 'VERIZON', ported: false },
  '+12025550103': { line_type: 'voip', carrier: 'BANDWIDTH.COM', ported: false, voip_provider: 'Bandwidth' },
};

function startMock(port, validKeys) {
  const calls = [];
  const state = { mode: 'ok', balance: 10, trial: 100, rateOnce: 0 }; // mode: ok | no_funds | bad_key | busy
  const seenIdem = new Map();
  const srv = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      const url = new URL(req.url, 'http://x');
      const auth = String(req.headers.authorization || '');
      calls.push({ method: req.method, path: url.pathname, search: url.search, auth, body: raw, idem: req.headers['idempotency-key'] || null });
      const send = (status, obj, headers) => { res.writeHead(status, { 'Content-Type': 'application/json', ...(headers || {}) }); res.end(JSON.stringify(obj)); };
      const err = (status, code, message, headers) => send(status, { error: { code, message } }, headers);
      const m = /^Bearer (.+)$/.exec(auth);
      if (state.mode === 'bad_key' || !m || !validKeys.includes(m[1])) return err(401, m ? 'invalid_key' : 'missing_key', 'The API key was not accepted.', { 'WWW-Authenticate': 'Bearer' });
      const testKey = m[1].startsWith('pv_test_');
      if (req.method === 'GET' && url.pathname === '/v5/account') return send(200, { balance: state.balance.toFixed(4), trial_lookups_remaining: state.trial, price: '0.0040', rate_limit: 25 });
      if (req.method === 'POST' && url.pathname === '/v5/lookups') {
        let body; try { body = JSON.parse(raw || '{}'); } catch (e) { return err(400, 'invalid_json', 'Body is not JSON.'); }
        const phone = String(body.phone_number || '');
        if (state.rateOnce > 0) { state.rateOnce--; return err(429, 'rate_limited', 'Slow down.', { 'Retry-After': '1' }); }
        if (state.mode === 'busy') return err(503, 'lookup_unavailable', 'Carrier data is temporarily unavailable.', { 'Retry-After': '1' });
        const idem = req.headers['idempotency-key'];
        if (idem && seenIdem.has(idem)) return send(200, seenIdem.get(idem), { 'Idempotent-Replayed': 'true' });
        let out;
        if (testKey) {
          const t = TEST_NUMBERS[phone];
          if (!t) return err(400, 'test_mode_number', 'Test keys only answer the documented test numbers.');
          out = { phone_number: phone, valid: true, invalid_reason: null, country: 'US', ...t, voip_provider: t.voip_provider || null, sms_enabled: true, cost: '0.0000', balance: '0.0000', test_mode: true };
        } else {
          const need = state.trial > 0 ? 0 : 0.004;
          if (state.mode === 'no_funds' || state.balance < need) return err(402, 'insufficient_funds', 'This lookup costs $0.0040; $0.0000 is available.');
          const last = Number(phone.slice(-1));
          const base = { phone_number: phone, valid: true, invalid_reason: null, country: 'US', region: 'PA', carrier: 'T-MOBILE', ported: false, voip_type: null, voip_provider: null, voip_provider_type: null, sms_enabled: null, test_mode: false };
          if (last <= 2) out = { ...base, line_type: 'mobile', sms_enabled: true };
          else if (last <= 4 || last === 9) out = { ...base, line_type: 'landline', carrier: 'WINDSTREAM' };
          else if (last === 5) out = { ...base, line_type: 'voip', carrier: 'GOOGLE VOICE', voip_type: 'non_fixed', voip_provider: 'Google Voice', voip_provider_type: 'consumer_app' };
          else if (last === 6) out = { ...base, line_type: 'toll_free', carrier: null };
          else if (last === 7) out = { ...base, valid: false, invalid_reason: 'not_in_service', line_type: null, carrier: null, ported: null };
          else out = { ...base, line_type: 'unknown', carrier: null, ported: null };
          if (state.trial > 0) state.trial--; else state.balance -= 0.004;
          out.cost = state.trial > 0 ? '0.0000' : '0.0040'; out.balance = state.balance.toFixed(4);
        }
        if (idem) seenIdem.set(idem, out);
        return send(200, out);
      }
      return err(404, 'not_found', 'No such endpoint.');
    });
  });
  return new Promise((resolve) => srv.listen(port, '127.0.0.1', () => resolve({ calls, state, close: () => srv.close() })));
}
module.exports = { startMock };
