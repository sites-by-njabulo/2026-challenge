/* The "Open" call console on the Calls page (2026-12-02, he wants everything for the call in this one pop-up, no new page): who and where, Maps ranking with the top 3 competitors,
   the script (owner version, gatekeeper version, objections) and the call log (who I spoke to, notes, outcome). It is a dialog, so Esc closes it and focus goes back to the Open button. */
import { h, Lib, icon, dialog, head, loc, oddsChip, telLink, fmtDay, api, toast } from './ui.js';
import { logPanel } from './log.js';
import { openBookDialog } from './bookcall.js';

/* A website link that can only ever be http or https. */
export function safeUrl(site) {
  const t = String(site || '').trim();
  if (!t) return null;
  const url = /^[a-z][a-z0-9+.-]*:/i.test(t) ? t : 'https://' + t;
  try { const u = new URL(url); return u.protocol === 'http:' || u.protocol === 'https:' ? u.href : null; } catch (e) { return null; }
}
const n = (v) => Number(v).toLocaleString('en-US');

function rankBlock(l) {
  const r = l.rank_info;
  if (!r || !r.my_rank) return h('p', { class: 'peek-none' }, 'No ranking data for this one yet.');
  const where = r.total ? ' of ' + r.total : '';
  const seen = r.checked_at ? ' (' + fmtDay(r.checked_at) + ')' : '';
  const comps = (r.top3 || []).slice(0, 3);
  return h('div', { class: 'peek-rank' },
    h('p', { class: 'peek-rankline' }, 'Ranks #' + r.my_rank + where + ' on Google Maps for ‘' + r.query + '’'),
    comps.length ? h('div', null,
      h('h3', { class: 'peek-sub' }, 'Top ' + comps.length + (comps.length === 1 ? ' competitor' : ' competitors')),
      h('ol', { class: 'peek-comps' }, ...comps.map((c) => h('li', null,
        h('span', { class: 'pos mono' }, c.rank ? '#' + c.rank : ''),
        h('div', { class: 'who' }, h('div', { class: 'cname' }, c.name),
          h('div', { class: 'meta' }, c.rating ? c.rating + ' stars' + (c.reviews != null ? ', ' + n(c.reviews) + ' reviews' : '') : (c.reviews != null ? n(c.reviews) + ' reviews' : 'No rating shown')),
          c.phone ? h('div', { class: 'meta' }, telLink(c.phone)) : null))))) : null,
    h('p', { class: 'hint' }, 'Seen on the day the list was scraped' + seen + '. Rankings move and shift by where the searcher is, so re-check before you say it on a call.'));
}

/* {business}, {owner}, {city}, {rank}, {reviews}, {competitor1..3} in a script are filled from the lead; a token with no data is left as it is so the hole is visible. */
export function fillScript(text, l) {
  const r = l.rank_info || {}, c = (r.top3 || []), rv = reviewsOf(l);
  const map = { business: l.business_name, owner: l.owner_name || '', city: l.city || '', rank: r.my_rank ? '#' + r.my_rank : '', reviews: rv.count != null ? String(rv.count) : '', competitor1: c[0] ? c[0].name : '', competitor2: c[1] ? c[1].name : '', competitor3: c[2] ? c[2].name : '' };
  return String(text || '').replace(/\{(\w+)\}/g, (m, k) => (k in map && map[k] ? map[k] : m));
}
/* Reviews and the reason for the owner odds come from the scrape notes ("Owner odds: HIGH (39 reviews; no website). Google rating 5.0 (39 reviews)"). */
export function reviewsOf(l) {
  const t = String(l.notes || '');
  const g = t.match(/Google rating ([\d.]+) \(([\d,]+) reviews\)/), o = t.match(/Owner odds: (HIGH|MEDIUM|LOW) \(([^)]*)\)/i);
  return { rating: g ? g[1] : null, count: g ? Number(g[2].replace(/,/g, '')) : null, why: o ? o[2] : null };
}
/* objections text: blocks split by a blank line, the first line is what they say, the rest is what I say */
export function parseObjections(text) {
  return String(text || '').split(/\n\s*\n/).map((blk) => blk.trim().split('\n')).filter((x) => x.length && x[0].trim()).map((x) => ({ q: x[0].replace(/^["\u201c]|["\u201d]$/g, '').trim(), a: x.slice(1).join('\n').trim() }));
}

/* l is a row from the call queue (it carries website, rank_info and notes). opener is the Open button that was tapped. onLogged refreshes the queue after a call is logged. */
export function openPeek(l, now, win, opener, onLogged) {
  const w = Lib.okToCall(now, l.tz, win.start, win.end);
  const site = safeUrl(l.website);
  const place = loc(l);
  const rv = reviewsOf(l);
  const call = w.ok && l.phone
    ? h('a', { class: 'btn lampbtn sm', href: 'tel:+1' + Lib.normPhone(l.phone), 'aria-label': 'Call ' + l.business_name }, icon('phone', 16), 'Call')
    : null;
  const p = dialog((root, close) => {
    const ownerIn = h('input', { class: 'input', id: 'pk-owner', value: l.owner_name || '', placeholder: 'Owner name, if you learn it', autocomplete: 'off' });
    const whoIn = h('input', { class: 'input', id: 'pk-who', placeholder: 'Who picked up (name and role)', autocomplete: 'off' });
    const notes = h('textarea', { class: 'input', id: 'pk-notes', rows: 3, placeholder: 'What they said, what they want, what to do next' });

    /* script tabs: owner version, someone else answers, objections */
    const panel = h('div', { class: 'peek-panel', id: 'pk-panel', role: 'region', 'aria-live': 'polite' }, h('p', { class: 'peek-none' }, 'Loading the script...'));
    const tabs = h('div', { class: 'seg peek-tabs', role: 'group', 'aria-label': 'Script' });
    const S = { tab: 'owner', set: null };
    function drawTabs() {
      const defs = [['owner', 'Owner answers'], ['gate', 'Someone else'], ['obj', 'Objections']];
      tabs.replaceChildren(...defs.map(([id, label]) => h('button', { type: 'button', 'aria-pressed': String(S.tab === id), onclick: () => { S.tab = id; drawTabs(); drawPanel(); } }, label)));
    }
    function drawPanel() {
      if (!S.set) return;
      if (S.tab === 'obj') {
        const list = parseObjections(S.set.objections);
        panel.replaceChildren(list.length ? h('div', { class: 'peek-obj' }, ...list.map((o) => h('details', null, h('summary', null, o.q), h('div', { class: 'peek-ans' }, fillScript(o.a, l))))) : h('p', { class: 'peek-none' }, 'No objections saved yet. Add them in Settings.'));
      } else {
        panel.replaceChildren(h('div', { class: 'script peek-script' }, fillScript(S.tab === 'owner' ? S.set.call_script : S.set.gatekeeper_script, l)));
      }
    }
    drawTabs();
    api('GET', '/api/settings').then((st) => { S.set = st; drawPanel(); }).catch(() => { panel.replaceChildren(h('p', { class: 'peek-none' }, 'Could not load the script.')); });

    const logHolder = h('div', { class: 'peek-logwrap' });
    logHolder.append(logPanel({ id: l.id, opted_out: false, status: l.status, next_followup: l.next_followup }, {
      compact: true, fixedChannel: 'call',
      noteExtra: () => [whoIn.value.trim() ? 'Spoke to: ' + whoIn.value.trim() : '', notes.value.trim()].filter(Boolean).join(' · '),
      onLogged: async (res, info) => {
        if (info && info.undone) { if (onLogged) onLogged(); return; }
        const nm = ownerIn.value.trim();
        if (nm && nm !== (l.owner_name || '')) { try { await api('PATCH', '/api/leads/' + l.id, { owner_name: nm }); } catch (e) { toast(e.message, { error: true }); } }
        close('');
        if (onLogged) onLogged();
      },
    }));

    const oddsWhy = l.owner_odds ? (rv.why ? 'Why ' + String(l.owner_odds).toLowerCase() + ' odds: ' + rv.why + '.' : null) : null;
    root.append(
      head(l.business_name, close),
      h('dl', { class: 'peek-list' },
        h('div', { class: 'peek-row' }, h('dt', null, 'Owner'), h('dd', null, l.owner_name ? l.owner_name : h('span', { class: 'muted' }, 'Not known'), l.owner_odds ? [' ', oddsChip(l)] : null)),
        h('div', { class: 'peek-row' }, h('dt', null, 'Phone'), h('dd', { class: 'peek-phone' }, telLink(l.phone), call)),
        h('div', { class: 'peek-row' }, h('dt', null, 'Location'), h('dd', null, place || h('span', { class: 'muted' }, 'Not known'))),
        rv.count != null ? h('div', { class: 'peek-row' }, h('dt', null, 'Reviews'), h('dd', null, rv.count + (rv.rating ? ' reviews, ' + rv.rating + ' stars' : ' reviews'))) : null,
        h('div', { class: 'peek-row' }, h('dt', null, 'Website'), h('dd', null, site
          ? h('a', { class: 'peek-site', href: site, target: '_blank', rel: 'noopener noreferrer', 'aria-label': 'Website of ' + l.business_name + ' (opens in a new tab)' }, Lib.normWebsite(l.website) || site)
          : h('span', { class: 'muted' }, 'None listed')))),
      ...(oddsWhy ? [h('p', { class: 'hint peek-why' }, oddsWhy + ' Small profiles are where the owner usually picks up.')] : []),
      h('div', { class: 'peek-book' }, h('button', { class: 'btn ghost', type: 'button', dataset: { act: 'booked-call' }, onclick: () => openBookDialog({ leadId: l.id, onSaved: () => { if (onLogged) onLogged(); } }) }, icon('phone', 18), 'Booked a call')),
      h('section', { class: 'peek-scriptsec', 'aria-label': 'Call script' }, h('h3', { class: 'peek-sub' }, 'Script'), tabs, panel),
      h('section', { class: 'peek-maps', 'aria-label': 'Google Maps ranking' }, h('h3', { class: 'peek-sub' }, 'Where they rank on Google Maps'), rankBlock(l)),
      h('section', { class: 'peek-log', 'aria-label': 'Log the call' }, h('h3', { class: 'peek-sub' }, 'After the call'),
        h('div', { class: 'field' }, h('label', { for: whoIn.id }, 'Who I spoke to'), whoIn),
        h('div', { class: 'field' }, h('label', { for: ownerIn.id }, 'Owner name'), ownerIn),
        h('div', { class: 'field' }, h('label', { for: notes.id }, 'Notes'), notes),
        h('div', { class: 'field' }, h('span', { class: 'label' }, 'Outcome (tap to save)'), logHolder)),
      h('div', { class: 'dlg-foot' }, h('button', { class: 'btn ghost', type: 'button', onclick: () => close('') }, 'Close')));
  }, { noFocus: true, className: 'peek' });
  p.then(() => { if (opener && opener.isConnected) opener.focus(); });
  return p;
}
