/* Booking a call: the "Booked a call" pop-up (used from the lead page, the Open pop-up, the log panel and the Scripts page) and the little lead search.
   A booked call is a lead plus a date and a time. Saving it starts the reminder texts, which then show up on the Scripts page. */
import { h, Lib, api, toast, dialog, head, fmtDateTime, myTz, debounce, loc, telLink } from './ui.js';

const short = (iso, tz) => Lib.tzShort(new Date(iso), tz);

/* A call time in the lead's own time and in mine, for example { theirs: 'Fri 4 Dec, 2:00 PM ET', mine: 'Fri 4 Dec, 9:00 PM SAST' }. theirTz can be missing. */
export function bothZones(iso, theirTz) {
  const mine = fmtDateTime(iso, myTz()) + ' ' + short(iso, myTz());
  const theirs = theirTz ? fmtDateTime(iso, theirTz) + ' ' + short(iso, theirTz) : null;
  return { theirs, mine };
}
export function until(iso, now) {
  const mins = Math.round((new Date(iso).getTime() - (now || Date.now())) / 60000);
  const abs = Math.abs(mins);
  const span = abs < 1 ? 'a moment' : abs < 60 ? abs + (abs === 1 ? ' minute' : ' minutes') : abs < 48 * 60 ? Math.round(abs / 60) + (Math.round(abs / 60) === 1 ? ' hour' : ' hours') : Math.round(abs / 1440) + ' days';
  return mins >= 0 ? 'in ' + span : span + ' ago';
}

/* A search box for leads: type a business name or a phone number, tap a result. onPick(leadRow). */
export function leadSearch({ id, label, placeholder, onPick }) {
  const input = h('input', { class: 'input', id, type: 'search', autocomplete: 'off', placeholder: placeholder || 'Business name or phone number', 'aria-label': label || 'Search leads' });
  const list = h('ul', { class: 'bk-results', role: 'listbox', 'aria-label': 'Matching leads' });
  let seq = 0;
  const run = debounce(async () => {
    const q = input.value.trim();
    const mine = ++seq;
    if (q.length < 2) { list.replaceChildren(); return; }
    let r;
    try { r = await api('GET', '/api/leads?opted=0&limit=8&sort=name&q=' + encodeURIComponent(q)); } catch (e) { return; }
    if (mine !== seq) return;
    list.replaceChildren(...(r.rows.length ? r.rows.map((l) => h('li', null, h('button', { type: 'button', class: 'bk-result', role: 'option', onclick: () => { list.replaceChildren(); input.value = ''; onPick(l); } },
      h('strong', null, l.business_name), h('span', { class: 'muted small' }, [l.owner_name, loc(l), l.phone ? Lib.formatPhone(l.phone) : ''].filter(Boolean).join(' · '))))) : [h('li', { class: 'muted small bk-none' }, 'No lead matches that.')]));
  }, 250);
  input.addEventListener('input', run);
  return { input, list, el: h('div', { class: 'bk-search' }, input, list) };
}

/* The pop-up. Give it leadId (the lead page, the log panel) or nothing (it then shows a search). With call it moves that call to a new time. */
export function openBookDialog({ leadId, call, onSaved }) {
  return dialog((root, close) => {
    let lead = null;
    const body = h('div', { class: 'bk-form' });
    root.append(head(call ? 'Change the call time' : 'Book a call', close), body);

    function form() {
      const date = h('input', { class: 'input', id: 'bk-date', type: 'date', required: true, 'aria-label': 'Date of the call' });
      const time = h('input', { class: 'input', id: 'bk-time', type: 'time', required: true, step: '300', 'aria-label': 'Time of the call' });
      const leadTz = lead.tz || null;
      const zones = [...Lib.TZ_CHOICES.map((z) => [z.id, z.label + ' (' + Lib.tzShort(new Date(), z.id) + ')'])];
      if (leadTz && !zones.some(([id]) => id === leadTz)) zones.unshift([leadTz, leadTz.split('/').pop().replace(/_/g, ' ') + ' (' + Lib.tzShort(new Date(), leadTz) + ')']);
      const tzSel = h('select', { class: 'input', id: 'bk-tz', 'aria-label': 'Time zone this time is written in' },
        h('option', { value: '' }, leadTz ? 'Pick a time zone' : 'Pick a time zone (none saved for this lead)'),
        ...zones.map(([id, label]) => h('option', { value: id }, (id === leadTz ? 'Their time: ' : '') + label)),
        h('option', { value: myTz() }, 'My time (' + Lib.tzShort(new Date(), myTz()) + ')'));
      if (leadTz) tzSel.value = leadTz;
      if (call) { const z = call.tz || leadTz; if (z) tzSel.value = z; const loc2 = Lib.utcToZonedInput(call.call_at, tzSel.value || myTz()); date.value = loc2.slice(0, 10); time.value = loc2.slice(11); }
      const preview = h('p', { class: 'bk-preview', 'aria-live': 'polite' }, 'Pick a date and a time.');
      const err = h('div', { class: 'err', role: 'alert' });
      let iso = null;
      function update() {
        iso = null;
        if (!date.value || !time.value || !tzSel.value) { preview.textContent = !tzSel.value && date.value && time.value ? 'Pick the time zone this time is in.' : 'Pick a date and a time.'; return; }
        iso = Lib.zonedToUtc(date.value + 'T' + time.value, tzSel.value);
        if (!iso) { preview.textContent = 'That date and time are not valid.'; return; }
        const z = bothZones(iso, leadTz || tzSel.value);
        preview.replaceChildren(z.theirs && (leadTz || tzSel.value !== myTz()) ? h('span', null, h('strong', null, 'Their time: '), z.theirs) : 'Their time zone is not saved, so their time is not shown.', h('br'), h('span', null, h('strong', null, 'Your time: '), z.mine));
      }
      [date, time, tzSel].forEach((e) => e.addEventListener('input', update));
      const save = h('button', { class: 'btn', type: 'submit' }, call ? 'Save the new time' : 'Book it and start the reminders');
      const f = h('form', { class: 'bk-form', onsubmit: async (e) => {
        e.preventDefault(); err.textContent = '';
        update();
        if (!iso) { err.textContent = 'Pick a date, a time and the time zone.'; return; }
        save.setAttribute('disabled', '');
        try {
          const payload = { call_at: iso, call_tz: tzSel.value };
          const res = call ? await api('PATCH', '/api/booked/calls/' + call.id, payload) : await api('POST', '/api/booked/calls', { lead_id: lead.id, ...payload });
          const z = bothZones(res.call_at, res.tz);
          toast((call ? 'Call moved to ' : 'Call booked for ') + (z.theirs || z.mine), { action: { label: 'Open Scripts', run: () => { location.hash = '#/scripts'; } } });
          window.dispatchEvent(new CustomEvent('booked-changed'));
          close('ok');
          if (onSaved) onSaved(res);
        } catch (ex) { err.textContent = ex.message; save.removeAttribute('disabled'); }
      } },
      h('p', { class: 'bk-lead' }, h('strong', null, lead.business_name), ' ', h('span', { class: 'muted' }, [lead.owner_name, loc(lead)].filter(Boolean).join(' · ')), lead.phone ? [' ', telLink(lead.phone)] : null),
      h('div', { class: 'grid2' }, h('div', { class: 'field' }, h('label', { for: 'bk-date' }, 'Date'), date), h('div', { class: 'field' }, h('label', { for: 'bk-time' }, 'Time'), time)),
      h('div', { class: 'field' }, h('label', { for: 'bk-tz' }, 'This time is in'), tzSel),
      preview, err,
      h('p', { class: 'hint' }, 'Saving starts the texts: a confirmation now, a reminder 24 hours before and one 1 hour before. You send them yourself from the Scripts page.'),
      h('div', { class: 'dlg-foot' }, h('button', { class: 'btn ghost', type: 'button', onclick: () => close('') }, 'Cancel'), save));
      body.replaceChildren(f);
      update();
    }

    async function loadLead(id) {
      body.replaceChildren(h('p', { class: 'muted' }, 'Loading...'));
      try { lead = (await api('GET', '/api/leads/' + id)).lead; } catch (e) { body.replaceChildren(h('div', { class: 'err' }, e.message)); return; }
      if (lead.opted_out) { body.replaceChildren(h('div', { class: 'err' }, lead.business_name + ' opted out. Nothing can be booked or sent to them.')); return; }
      form();
    }
    if (leadId || call) loadLead(leadId || call.lead_id);
    else {
      const s = leadSearch({ id: 'bk-find', label: 'Find the lead', onPick: (l) => loadLead(l.id) });
      body.replaceChildren(h('div', { class: 'field' }, h('label', { for: 'bk-find' }, 'Which lead?'), s.el));
      setTimeout(() => s.input.focus(), 50);
    }
  }, { className: 'bk-dlg', noFocus: !!(leadId || call) });
}
