/* The Scripts page: every message and script in one place, the booked calls behind the reminder texts, and the texts that are due right now.
   Nothing is sent from here. A text is copied or opened in the phone's Messages app, then marked as sent by hand. */
import { h, Lib, icon, api, toast, state, fmtDateTime, myTz, confirmDialog, autoRefresh, telLink } from './ui.js';
import { openBookDialog, leadSearch, bothZones, until } from './bookcall.js';
import { fillScript } from './peek.js';

const CALLING = [
  { key: 'call_script', name: 'Call script', when: 'What you say when the owner picks up.' },
  { key: 'gatekeeper_script', name: 'Someone else answers', when: 'When a person other than the owner picks up.' },
  { key: 'objections', name: 'Objections', when: 'What to say when they push back. The first line of each block is what they say.' },
];
const GROUPS = [['booking', 'Booking'], ['interested', 'Interested but not booked'], ['calling', 'Calling']];
const AUTO = ['confirm', 'remind24', 'remind1']; // the three that start when a call is booked

async function copy(text) {
  try { await navigator.clipboard.writeText(text); } catch (e) {
    const t = h('textarea', { style: 'position:fixed;left:-9999px;top:0', 'aria-hidden': 'true' }, text);
    document.body.append(t); t.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch (e2) { ok = false; }
    t.remove();
    if (!ok) { toast('Could not copy. Select the text and copy it by hand.', { error: true }); return; }
  }
  toast('Copied');
}
const unfilled = (t) => /\{\w+\}/.test(t);

/* "Open in Messages": an sms: link with the text already in the box. ?&body= works on both iPhone and Android. */
function smsLink(getText, phone, label) {
  const a = h('a', { class: 'btn ghost bk-btn', href: Lib.smsHref(phone, getText()), 'aria-label': label || 'Open in Messages' }, icon('text', 18), 'Open in Messages');
  a.addEventListener('click', (e) => {
    const t = getText();
    if (unfilled(t)) { e.preventDefault(); toast('Pick a person first so the blanks are filled in.', { error: true }); return; }
    a.href = Lib.smsHref(phone, t);
  });
  return a;
}

export async function renderScripts(view) {
  const S = { data: null, person: null, personCall: null, open: { booking: true, interested: false, calling: false }, pastOpen: false };
  const dueBox = h('div');
  const pickBox = h('div');
  const libBox = h('div');
  const callsBox = h('div');
  view.append(h('div', { class: 'page-head' }, h('div', null, h('h1', null, 'Scripts'), h('p', { class: 'sub' }, 'Every message and script in one place. Copy it, or open it in Messages, then mark it sent.'))),
    dueBox, pickBox, libBox, callsBox);

  const settings = () => state.settings;
  const mine = (iso) => fmtDateTime(iso, myTz()) + ' ' + Lib.tzShort(new Date(iso), myTz());
  const sayCount = (n) => window.dispatchEvent(new CustomEvent('booked-count', { detail: { due: n } }));

  async function load() {
    try { S.data = await api('GET', '/api/booked'); } catch (e) { toast(e.message, { error: true }); return; }
    sayCount(S.data.due_count);
    const before = JSON.stringify(S.personCall);
    if (S.person) { try { S.personCall = ((await api('GET', '/api/booked/lead/' + S.person.id)).calls || []).find((c) => c.status === 'scheduled') || null; } catch (e) { /* keep the old one */ } }
    drawDue(); drawCalls();
    if (S.person && JSON.stringify(S.personCall) !== before) drawPicker();
  }
  async function patchMessage(id, body) {
    try { await api('PATCH', '/api/booked/messages/' + id, body); } catch (e) { toast(e.message, { error: true }); }
    await load();
  }

  /* ---------- one text that belongs to a booked call ---------- */
  function stateLabel(m) {
    if (m.state === 'due') return 'Due now';
    if (m.state === 'scheduled') return 'Scheduled for ' + mine(m.due_at);
    if (m.state === 'sent') return 'Sent ' + (m.sent_at ? mine(m.sent_at) : '');
    if (m.state === 'skipped') return 'Skipped';
    return 'Too late';
  }
  function stepCard(m, phone, withLead) {
    const live = ['due', 'scheduled', 'too_late'].includes(m.state);
    const box = h('textarea', { class: 'input bk-text', rows: 4, 'aria-label': m.name + ' text', value: m.body, id: 'bk-m-' + m.id });
    box.value = m.body;
    const saveText = h('button', { class: 'btn ghost bk-btn', type: 'button', hidden: true, onclick: () => patchMessage(m.id, { body: box.value }) }, 'Save text');
    box.addEventListener('input', () => { saveText.hidden = box.value.trim() === m.body; });
    const head = h('div', { class: 'bk-step-head' }, h('span', { class: 'bk-dot' }), h('strong', null, m.name), h('span', { class: 'bk-state' }, stateLabel(m)));
    const li = h('li', { class: 'bk-step st-' + m.state, dataset: { message: String(m.id), state: m.state } }, withLead || '', head);
    if (live) {
      li.append(box, saveText, h('div', { class: 'bk-acts' },
        h('button', { class: 'btn ghost bk-btn', type: 'button', onclick: () => copy(box.value) }, icon('check', 18), 'Copy'),
        smsLink(() => box.value, phone),
        h('button', { class: 'btn bk-btn', type: 'button', onclick: () => patchMessage(m.id, { body: box.value, status: 'sent' }) }, 'Mark sent'),
        h('button', { class: 'btn ghost bk-btn', type: 'button', onclick: () => patchMessage(m.id, { status: 'skipped' }) }, 'Skip')));
    } else if (m.state === 'skipped') {
      li.append(h('div', { class: 'bk-acts' }, h('button', { class: 'btn ghost bk-btn', type: 'button', onclick: () => patchMessage(m.id, { status: 'pending' }) }, 'Put back')));
    }
    return li;
  }

  /* ---------- texts due now (only when something is due) ---------- */
  function drawDue() {
    const d = S.data.due;
    if (!d.length) { dueBox.replaceChildren(); return; }
    dueBox.replaceChildren(h('section', { class: 'section bk-duebox', 'aria-label': 'Texts due now' },
      h('div', { class: 'sec-head' }, h('h2', null, 'Texts due now'), h('span', { class: 'count' }, d.length)),
      h('ul', { class: 'bk-steps' }, ...d.map((m) => stepCard(m, m.lead.phone, h('div', { class: 'bk-who' }, h('a', { href: '#/lead/' + m.lead.id }, m.lead.business_name),
        h('span', { class: 'muted small' }, ' ' + [m.lead.owner_name, m.lead.phone ? Lib.formatPhone(m.lead.phone) : ''].filter(Boolean).join(' · ') + ' · call ' + until(m.call_at)))))),
      h('p', { class: 'hint' }, 'Copy it or open it in Messages, send it from your phone, then tap Mark sent.')));
  }

  /* ---------- the person picker ---------- */
  async function pick(l) {
    try {
      const [det, mine2] = await Promise.all([api('GET', '/api/leads/' + l.id), api('GET', '/api/booked/lead/' + l.id)]);
      S.person = det.lead; S.personCall = (mine2.calls || []).find((c) => c.status === 'scheduled') || null;
    } catch (e) { toast(e.message, { error: true }); return; }
    drawPicker();
  }
  function drawPicker() {
    const p = S.person;
    let inner;
    if (!p) {
      const s = leadSearch({ id: 'bk-pick', label: 'Pick a person to fill it in', placeholder: 'Business name or phone number (optional)', onPick: pick });
      inner = [h('div', { class: 'field' }, h('label', { for: 'bk-pick' }, 'Pick a person to fill it in'), s.el), h('p', { class: 'hint' }, 'Optional. Their name, business and call time fill in every message below. With nobody picked, the blanks like {name} and {time} stay visible.')];
    } else {
      const c = S.personCall;
      const z = c ? bothZones(c.call_at, c.tz) : null;
      const next = c ? c.messages.find((m) => m.state === 'due') || c.messages.find((m) => m.state === 'scheduled') : null;
      inner = [h('div', { class: 'bk-person' },
        h('div', { class: 'bk-person-top' }, h('div', null, h('strong', null, h('a', { href: '#/lead/' + p.id }, p.business_name)), h('div', { class: 'muted small' }, [p.owner_name || 'Owner not known', p.phone ? Lib.formatPhone(p.phone) : 'No phone'].join(' · '))),
          h('button', { class: 'btn ghost bk-btn', type: 'button', onclick: () => { S.person = null; S.personCall = null; drawPicker(); } }, 'Clear')),
        c ? h('div', { class: 'bk-person-call' },
          h('div', null, h('strong', null, 'Call booked, ' + until(c.call_at))),
          z.theirs ? h('div', null, 'Their time: ' + z.theirs) : null, h('div', null, 'Your time: ' + z.mine),
          next ? h('div', { class: 'muted small' }, 'Next text: ' + next.name + ', ' + stateLabel(next).toLowerCase()) : h('div', { class: 'muted small' }, 'No more texts for this call.'))
          : h('div', { class: 'bk-person-call' }, h('div', { class: 'muted' }, 'No booked call yet.'),
            h('button', { class: 'btn bk-btn', type: 'button', dataset: { act: 'they-booked' }, onclick: () => openBookDialog({ leadId: p.id, onSaved: load }) }, icon('phone', 18), 'They booked')))];
    }
    pickBox.replaceChildren(h('section', { class: 'section bk-pick' }, ...inner));
    drawLib();
  }

  /* ---------- the library ---------- */
  function ctx() { return Lib.textCtx(S.person, S.personCall ? { call_at: S.personCall.call_at, call_tz: S.personCall.tz } : null, settings()); }
  function libCard(item) {
    const card = h('article', { class: 'bk-msg', dataset: { key: item.key } });
    let editing = false;
    function draw() {
      const raw = settings()[item.key];
      const isText = !!item.sit;
      const shown = isText ? Lib.fillText(raw, ctx()) : (S.person ? fillScript(raw, S.person) : raw);
      if (editing) {
        const ta = h('textarea', { class: 'input bk-edit', id: 'bk-e-' + item.key, rows: isText ? 6 : 12, 'aria-label': 'Edit ' + item.name }, raw);
        ta.value = raw;
        card.replaceChildren(h('div', { class: 'bk-msg-head' }, h('h3', null, item.name), h('p', { class: 'hint' }, item.when)), ta,
          isText ? h('p', { class: 'hint' }, 'Blanks you can use: {name} {business} {day} {time} {my_name} {link}') : h('p', { class: 'hint' }, 'Blanks you can use: {business} {owner} {city} {rank} {reviews} {competitor1} {competitor2} {competitor3}'),
          h('div', { class: 'bk-acts' },
            h('button', { class: 'btn bk-btn', type: 'button', onclick: async () => {
              try { state.settings = await api('PUT', '/api/settings', { [item.key]: ta.value }); toast('Saved'); editing = false; drawLib(); } catch (e) { toast(e.message, { error: true }); }
            } }, 'Save'),
            h('button', { class: 'btn ghost bk-btn', type: 'button', onclick: () => { editing = false; draw(); } }, 'Cancel'),
            isText ? h('button', { class: 'btn ghost bk-btn', type: 'button', onclick: () => { ta.value = item.sit.text; } }, 'Reset to the original') : null));
        return;
      }
      const acts = [h('button', { class: 'btn ghost bk-btn', type: 'button', onclick: () => copy(shown) }, icon('check', 18), 'Copy')];
      if (isText) acts.push(smsLink(() => shown, S.person ? S.person.phone : null, 'Open ' + item.name + ' in Messages'));
      const autoWithCall = isText && AUTO.includes(item.sit.id) && S.personCall;
      if (isText && S.person && !autoWithCall) {
        acts.push(h('button', { class: 'btn bk-btn', type: 'button', onclick: async () => {
          if (unfilled(shown)) { toast('Some blanks are not filled in yet. Edit the text or pick a person with a booked call.', { error: true }); return; }
          try { await api('POST', '/api/booked/messages', { lead_id: S.person.id, situation: item.sit.id, body: shown, sent: true }); toast('Marked as sent on ' + S.person.business_name); } catch (e) { toast(e.message, { error: true }); }
        } }, 'Mark sent'));
      }
      acts.push(h('button', { class: 'btn ghost bk-btn', type: 'button', onclick: () => { editing = true; draw(); } }, icon('edit', 18), 'Edit'));
      card.replaceChildren(h('div', { class: 'bk-msg-head' }, h('h3', null, item.name), h('p', { class: 'hint' }, item.when + (autoWithCall ? ' This one is already planned for ' + S.person.business_name + ' in their booked call below.' : ''))),
        h('div', { class: 'script bk-shown' }, shown), h('div', { class: 'bk-acts' }, ...acts));
    }
    draw();
    return card;
  }
  function drawLib() {
    const s = settings();
    const nameIn = h('input', { class: 'input', id: 'bk-myname', value: s.my_name, 'aria-label': 'Name used in texts', autocomplete: 'off' });
    const linkIn = h('input', { class: 'input', id: 'bk-link', value: s.meeting_link || '', 'aria-label': 'Meeting link', placeholder: 'https://... (optional)', autocomplete: 'off', inputmode: 'url' });
    const you = h('details', { class: 'fold bk-you' }, h('summary', null, h('span', null, 'Your name and link'), h('span', { class: 'muted', style: 'text-transform:none;letter-spacing:0;font-weight:400' }, s.my_name + (s.meeting_link ? ' · link set' : ' · no link'))),
      h('div', { class: 'fold-body' },
        h('div', { class: 'grid2' }, h('div', { class: 'field' }, h('label', { for: 'bk-myname' }, 'Name in your texts ({my_name})'), nameIn), h('div', { class: 'field' }, h('label', { for: 'bk-link' }, 'Meeting link ({link})'), linkIn)),
        h('p', { class: 'hint' }, 'Leave the link empty if you call by phone. The sentence that holds the link then drops out of every text.'),
        h('div', null, h('button', { class: 'btn bk-btn', type: 'button', onclick: async () => {
          try { state.settings = await api('PUT', '/api/settings', { my_name: nameIn.value, meeting_link: linkIn.value }); toast('Saved'); drawLib(); } catch (e) { toast(e.message, { error: true }); }
        } }, 'Save'))));
    const groups = GROUPS.map(([id, label]) => {
      const items = id === 'calling' ? CALLING : Lib.SITUATIONS.filter((x) => x.group === id).map((x) => ({ key: 'msg_' + x.id, name: x.name, when: x.when, sit: x }));
      const det = h('details', { class: 'fold bk-group', dataset: { group: id }, ontoggle: () => { S.open[id] = det.open; } },
        h('summary', null, h('span', null, label), h('span', { class: 'count mono' }, items.length)), h('div', { class: 'fold-body bk-list' }, ...items.map(libCard)));
      det.open = !!S.open[id];
      return det;
    });
    libBox.replaceChildren(h('section', { class: 'section bk-lib' }, h('div', { class: 'sec-head' }, h('h2', null, 'Messages and scripts')), h('div', { class: 'bk-libbody' }, you, ...groups)));
  }

  /* ---------- booked calls ---------- */
  function callCard(c) {
    const z = bothZones(c.call_at, c.tz);
    const mark = async (status) => {
      if (status === 'cancelled' && !(await confirmDialog({ title: 'Cancel this call?', message: c.lead.business_name + ': the texts that were not sent are skipped. You can book a new call any time.', confirmLabel: 'Cancel the call', danger: true }))) return;
      try { await api('PATCH', '/api/booked/calls/' + c.id, { status }); toast(status === 'done' ? 'Marked as done' : status === 'no_show' ? 'Marked as no show' : 'Call cancelled'); } catch (e) { toast(e.message, { error: true }); }
      await load();
    };
    return h('article', { class: 'bk-call' + (c.call_passed ? ' passed' : ''), dataset: { call: String(c.id) } },
      h('div', { class: 'bk-call-top' }, h('h3', null, h('a', { href: '#/lead/' + c.lead.id }, c.lead.business_name)), h('span', { class: 'chip flat' }, c.call_passed ? 'Call time passed' : 'Scheduled')),
      h('div', { class: 'muted small' }, [c.lead.owner_name, loc2(c.lead)].filter(Boolean).join(' · '), c.lead.phone ? [' · ', telLink(c.lead.phone)] : null),
      h('div', { class: 'bk-times' }, z.theirs ? h('div', null, h('span', { class: 'bk-lab' }, 'Their time'), z.theirs) : h('div', { class: 'err' }, 'No time zone saved for this lead'), h('div', null, h('span', { class: 'bk-lab' }, 'Your time'), z.mine),
        h('div', { class: 'bk-count' }, until(c.call_at))),
      c.call_passed ? h('p', { class: 'bk-passed' }, 'The call time has passed. How did it go?') : null,
      h('ol', { class: 'bk-steps' }, ...c.messages.map((m) => stepCard(m, c.lead.phone))),
      h('div', { class: 'bk-acts' },
        h('button', { class: 'btn ' + (c.call_passed ? '' : 'ghost') + ' bk-btn', type: 'button', onclick: () => mark('done') }, 'Done'),
        h('button', { class: 'btn ' + (c.call_passed ? '' : 'ghost') + ' bk-btn', type: 'button', onclick: () => mark('no_show') }, 'No show'),
        h('button', { class: 'btn ghost bk-btn', type: 'button', onclick: () => openBookDialog({ call: c, onSaved: load }) }, 'Change time'),
        h('button', { class: 'btn danger bk-btn', type: 'button', onclick: () => mark('cancelled') }, 'Cancel call')));
  }
  const loc2 = (l) => [l.city, l.state].filter(Boolean).join(', ');
  function drawCalls() {
    const d = S.data;
    const past = h('details', { class: 'fold bk-past', ontoggle: () => { S.pastOpen = past.open; } }, h('summary', null, h('span', null, 'Past calls'), h('span', { class: 'count mono' }, d.past.length)),
      h('div', { class: 'fold-body' }, d.past.length ? h('ul', { class: 'bk-pastlist' }, ...d.past.map((c) => h('li', null, h('a', { href: '#/lead/' + c.lead.id }, c.lead.business_name), h('span', { class: 'muted small' }, ' ' + (bothZones(c.call_at, c.tz).theirs || bothZones(c.call_at, c.tz).mine)), h('span', { class: 'chip flat' }, ({ done: 'Done', no_show: 'No show', cancelled: 'Cancelled' })[c.status] || c.status))))
        : h('p', { class: 'muted' }, 'Nothing here yet.')));
    past.open = S.pastOpen;
    callsBox.replaceChildren(h('section', { class: 'section bk-calls' },
      h('div', { class: 'sec-head' }, h('h2', null, 'Booked calls'), h('span', { class: 'count' }, d.calls.length)),
      h('div', { class: 'bk-calls-head' }, h('button', { class: 'btn bk-btn', type: 'button', id: 'add-booked', onclick: () => openBookDialog({ onSaved: load }) }, icon('plus', 18), 'Add booked call')),
      d.calls.length ? h('div', { class: 'bk-calllist' }, ...d.calls.map(callCard)) : h('div', { class: 'empty' }, 'No booked calls yet. When someone books, tap "They booked" on their lead and the reminder texts start by themselves.'),
      past));
  }

  drawPicker();
  await load();
  const stop = autoRefresh(load, 60000, () => { const a = document.activeElement; return (a && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName)) || document.querySelector('dialog[open]'); });
  return stop;
}
