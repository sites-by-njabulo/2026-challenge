/* Phone types: checks every lead's number with PhoneValidator and shows how far it got. The key lives in Vercel (PHONEVALIDATOR_API_KEY),
   never in the browser. A run is a loop of short calls to the server, each checking a handful of numbers, so it can be stopped any time. */
import { h, api, toast } from './ui.js';

const WORDS = [['mobile', 'Mobile'], ['landline', 'Landline'], ['voip', 'VoIP'], ['toll_free', 'Toll free'], ['unknown', 'Unknown'], ['invalid', 'Invalid']];

export function phoneTypesBox(onChange) {
  const count = h('span', { class: 'count' });
  const sum = h('p', { class: 'small muted', style: 'margin:8px 0 0' });
  const msg = h('p', { class: 'small', style: 'margin:8px 0 0', role: 'status' });
  const test = h('button', { class: 'btn ghost sm', type: 'button' }, 'Test 5');
  const all = h('button', { class: 'btn sm', type: 'button' }, 'Run all');
  const stop = h('button', { class: 'btn ghost sm', type: 'button', hidden: true }, 'Stop');
  const box = h('section', { class: 'linecheck', 'aria-label': 'Phone types', hidden: true },
    h('div', { class: 'sec-head' }, h('h2', null, 'Phone types'), count), sum, msg,
    h('div', { class: 'linecheck-actions' }, test, all, stop));
  let running = false, stopFlag = false, st = null;

  const paint = () => {
    if (!st) return;
    box.hidden = st.with_phone === 0;
    count.textContent = st.checked + ' of ' + st.with_phone + ' checked';
    const parts = WORDS.filter(([k]) => st.counts[k]).map(([k, w]) => w + ' ' + st.counts[k]);
    const extra = [];
    if (st.account && st.account.balance != null) extra.push('Balance $' + st.account.balance);
    if (st.account && st.account.trial_lookups_remaining != null && Number(st.account.trial_lookups_remaining) > 0) extra.push(st.account.trial_lookups_remaining + ' free lookups left');
    sum.textContent = [parts.join(' · ') || 'Nothing checked yet.', ...extra].join(' · ');
    const noKey = st.key !== 'live';
    if (!running) { msg.className = 'small ' + (noKey || st.account_error ? 'err' : 'muted'); msg.textContent = st.message || st.account_error || (st.unchecked ? st.unchecked + ' numbers still to check, owner known first.' : 'Every number is checked.'); }
    test.disabled = running || noKey || !st.unchecked;
    all.disabled = running || noKey || !st.unchecked;
    stop.hidden = !running;
  };
  async function refresh() { try { st = await api('GET', '/api/linetype/status'); } catch (e) { msg.className = 'small err'; msg.textContent = e.message; return; } paint(); }

  async function run(limit, once) {
    running = true; stopFlag = false; msg.className = 'small muted'; msg.textContent = 'Checking...'; paint();
    let total = 0, reason = '';
    try {
      while (!stopFlag) {
        const r = await api('POST', '/api/linetype/run', { limit });
        total += r.done;
        st = { ...st, checked: r.checked, unchecked: r.remaining, counts: r.counts };
        msg.textContent = 'Checked ' + total + ' so far, ' + r.remaining + ' to go.';
        paint();
        if (r.stopped) { reason = r.stopped.message; break; }
        if (once || !r.remaining || !r.done) break;
      }
    } catch (e) { reason = e.message; }
    running = false;
    await refresh();
    if (reason) { msg.className = 'small err'; msg.textContent = reason; } else toast('Checked ' + total + (total === 1 ? ' number' : ' numbers'));
    if (onChange) onChange();
  }
  test.addEventListener('click', () => run(5, true));
  all.addEventListener('click', () => run(40, false));
  stop.addEventListener('click', () => { stopFlag = true; stop.disabled = true; });
  refresh();
  return box;
}
