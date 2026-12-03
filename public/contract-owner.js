/* Owner side of contract signing: the "Agreement and deposit" section on one client's page.
   Create from the template, edit the draft, send, see who signed and when, void and write a new version, copy as text, print view.
   Everything here is owner only. The client sees the sent text and a "Deposit received" tick, nothing else. */
import { h, icon, api, toast, confirmDialog, fmtDateTime } from './ui.js';
import { copyText } from './onboarding.js';
import { renderBody } from './contract-view.js';
import './contract-text.js';
const CT = window.ContractText;

const STATUS = { draft: ['Draft', 'dup'], sent: ['Sent, waiting for signature', 'dup'], signed: ['Signed', 'ok'], void: ['Void', 'flat'] };

/* box: the element to draw into. helpers: { sec(title, count, ...kids), run(fn) } from the client page. onDeposit(deposit) lets the page refresh its own copy. */
export async function mountContract(box, id, helpers, onChange) {
  let st = await api('GET', '/api/clients/' + id + '/contract');
  const base = '/api/clients/' + id + '/contract';
  const { sec, run } = helpers;
  const set = (r) => { st = { ...st, ...r }; draw(); if (onChange) onChange(st); };

  function depositBlock() {
    const dep = st.deposit;
    const note = h('textarea', { class: 'input', id: 'deposit-note', rows: 2, maxlength: '1000', 'aria-label': 'Deposit note, only you see this', placeholder: 'For example: $500 by card on the sales call' }, dep.note || '');
    const sw = h('button', { class: 'ct-switch', type: 'button', role: 'switch', id: 'deposit-switch', 'aria-checked': String(dep.received), onclick: () => run(async () => {
      const r = await api('PUT', base + '/deposit', { received: !dep.received, note: note.value });
      st.deposit = r.deposit; draw(); toast(r.deposit.received ? 'Marked as received. The client sees a tick.' : 'Marked as not received');
      if (onChange) onChange(st);
    }) }, h('span', { class: 'track', 'aria-hidden': 'true' }), 'Deposit received');
    return h('div', { style: 'padding-top:14px;display:grid;gap:10px;max-width:620px' },
      sw,
      h('p', { class: 'hint' }, dep.received ? 'Marked received ' + fmtDateTime(dep.received_at) + '. The client sees a tick that says Deposit received, and nothing else about payment.' : 'When you switch this on, the client sees a tick that says Deposit received. They never see the amount.'),
      h('div', { class: 'field' }, h('label', { for: 'deposit-note' }, 'Deposit note (only you see this)'), note),
      h('div', null, h('button', { class: 'btn ghost sm', type: 'button', id: 'deposit-save', onclick: () => run(async () => { st.deposit = (await api('PUT', base + '/deposit', { note: note.value })).deposit; draw(); toast('Saved'); }) }, 'Save note')));
  }

  const printLink = (cid) => h('a', { class: 'btn ghost sm', id: 'ct-print', href: base + '/print' + (cid ? '?contract=' + cid : ''), target: '_blank', rel: 'noopener' }, 'Print view');

  function draftBlock(k) {
    const title = h('input', { class: 'input', id: 'ct-title', maxlength: String(CT.MAX_TITLE), value: k.title, 'aria-label': 'Contract title' });
    const body = h('textarea', { class: 'input ct-owner-text', id: 'ct-body', maxlength: String(CT.MAX_BODY), spellcheck: 'true', 'aria-label': 'Contract text' }, k.body);
    const warn = h('div', { id: 'ct-blanks' });
    const send = h('button', { class: 'btn', type: 'button', id: 'ct-send' }, icon('chevR', 18), 'Send to client');
    const save = async () => { const r = await api('PATCH', base, { title: title.value, body: body.value }); st = { ...st, ...r }; return r; };
    const dirty = () => title.value !== k.title || body.value !== k.body;
    const sync = () => {
      const bl = CT.blanks(body.value);
      warn.replaceChildren(bl.length ? h('div', { class: 'banner warn', role: 'status' }, icon('alert'), h('div', null, h('strong', null, bl.length + (bl.length === 1 ? ' part is' : ' parts are') + ' still to fill in. '), 'Replace each marked part in the text, then you can send it.', h('ul', { class: 'next-list', style: 'margin-top:8px' }, ...[...new Set(bl)].map((b) => h('li', null, h('span', { class: 'ct-blank' }, b)))))) : h('p', { class: 'hint' }, 'No blanks left. It is ready to send.'));
      if (bl.length) send.setAttribute('disabled', ''); else send.removeAttribute('disabled');
    };
    body.addEventListener('input', sync); sync();
    send.addEventListener('click', () => run(async () => {
      if (!(await confirmDialog({ title: 'Send this to the client?', message: 'They see it at once on their project page and can sign it. You cannot edit the text after it is sent, but you can take it back to a draft until they sign.', confirmLabel: 'Send to client' }))) return;
      if (dirty()) await save();
      set(await api('POST', base + '/send')); toast('Sent. The client can sign it now.');
    }));
    return h('div', { style: 'display:grid;gap:12px;padding-top:14px;max-width:760px' },
      h('p', { class: 'hint' }, 'This is a draft. Only you can see it. The text was made from the client details and your template. Edit anything, then send it.'),
      h('div', { class: 'field' }, h('label', { for: 'ct-title' }, 'Title'), title),
      h('div', { class: 'field' }, h('label', { for: 'ct-body' }, 'Contract text'), body, h('p', { class: 'hint' }, 'One line is one paragraph. A line that starts with ## is a heading, a line that starts with - is a bullet, and **words** between stars are bold.')),
      warn,
      h('div', { class: 'actions' },
        h('button', { class: 'btn ghost', type: 'button', id: 'ct-save', onclick: () => run(async () => { await save(); draw(); toast('Draft saved'); }) }, 'Save draft'), send, printLink(),
        h('button', { class: 'btn danger', type: 'button', id: 'ct-void', onclick: () => voidIt('Throw this draft away?', 'The draft is kept in the list of old versions.') }, 'Void')));
  }

  function voidIt(titleText, message) {
    return run(async () => {
      if (!(await confirmDialog({ title: titleText, message, confirmLabel: 'Void it', danger: true }))) return;
      set(await api('POST', base + '/void')); toast('Voided. You can write a new version now.');
    });
  }

  function sentBlock(k) {
    return h('div', { style: 'display:grid;gap:12px;padding-top:14px' },
      h('p', null, 'Sent ' + fmtDateTime(k.sent_at) + '. The client can read it and sign it on their project page. Nothing has been signed yet.'),
      h('details', { class: 'fold' }, h('summary', null, 'Show the text', icon('chevR', 16)), h('div', { class: 'fold-body ct-text-read' }, renderBody(k.body))),
      h('div', { class: 'actions' },
        h('button', { class: 'btn ghost', type: 'button', id: 'ct-withdraw', onclick: () => run(async () => {
          if (!(await confirmDialog({ title: 'Take it back to a draft?', message: 'The client stops seeing it at once, and you can edit the text. Send it again when it is ready.', confirmLabel: 'Take it back' }))) return;
          set(await api('POST', base + '/withdraw')); toast('Back to a draft');
        }) }, 'Take back to draft'), printLink(),
        h('button', { class: 'btn danger', type: 'button', id: 'ct-void', onclick: () => voidIt('Void this contract?', 'The client stops seeing it. You can write a new version.') }, 'Void and write a new version')));
  }

  function signedBlock(k) {
    return h('div', { style: 'display:grid;gap:12px;padding-top:14px' },
      h('p', null, h('strong', null, 'Signed by ' + k.signed_name), ' on ' + fmtDateTime(k.signed_at) + '. The text is locked.'),
      h('details', { class: 'fold' }, h('summary', null, 'Show the signing record', icon('chevR', 16)), h('div', { class: 'fold-body' },
        h('dl', { class: 'ans' },
          h('dt', null, 'Typed name'), h('dd', null, k.signed_name), h('dt', null, 'Signed at (UTC)'), h('dd', null, CT.longDateTimeUtc(k.signed_at)),
          h('dt', null, 'Browser'), h('dd', null, k.signed_user_agent || 'Not recorded'), h('dt', null, 'Address fingerprint'), h('dd', { class: 'mono' }, k.signed_ip_hash || 'Not recorded'),
          h('dt', null, 'Text fingerprint (SHA-256)'), h('dd', { class: 'mono', style: 'word-break:break-all' }, k.body_hash || '')),
        h('p', { class: 'hint' }, 'The fingerprint is made from the exact text at the moment of signing. If the text ever changes, it will not match. The address is stored only as a one way fingerprint.'))),
      h('details', { class: 'fold' }, h('summary', null, 'Show the signed text', icon('chevR', 16)), h('div', { class: 'fold-body ct-text-read' }, renderBody(k.body))),
      h('div', { class: 'actions' },
        h('button', { class: 'btn', type: 'button', id: 'ct-copy', onclick: async () => toast((await copyText(CT.toText(k))) ? 'Signed contract copied as text' : 'Could not copy', {}) }, icon('download', 18), 'Copy the signed contract as text'), printLink(),
        h('button', { class: 'btn danger', type: 'button', id: 'ct-void', onclick: () => voidIt('Void the signed contract?', 'It stays in the list of old versions with its signature. The client stops seeing it, and their Sign your agreement to-do is removed until you send a new version.') }, 'Void and write a new version')));
  }

  function emptyBlock() {
    return h('div', { style: 'display:grid;gap:12px;padding-top:14px;max-width:620px' },
      h('p', null, 'No contract yet. The draft fills in the client name, business name, package, price and start date from the Details section below. Anything missing is marked [FILL IN: ...] and must be filled in before you can send it.'),
      h('div', { class: 'actions' },
        h('button', { class: 'btn', type: 'button', id: 'ct-create', onclick: () => run(async () => { set(await api('POST', base, { source: 'template' })); toast('Draft made from the template'); }) }, icon('plus', 18), 'Create contract from the template'),
        st.versions.length ? h('button', { class: 'btn ghost', type: 'button', id: 'ct-create-prev', onclick: () => run(async () => { set(await api('POST', base, { source: 'previous' })); toast('Draft made from the old text'); }) }, 'Start from the old text') : null));
  }

  function draw() {
    const k = st.contract;
    const chip = k ? h('span', { class: 'chip ' + STATUS[k.status][1] }, STATUS[k.status][0]) : null;
    box.replaceChildren(sec('Agreement and deposit', k ? 'Version ' + k.version : null,
      h('div', { class: 'sec-sub' }, h('h3', null, 'Deposit')), depositBlock(),
      h('div', { class: 'sec-sub', style: 'margin-top:28px' }, h('h3', null, 'Agreement'), chip),
      !k ? emptyBlock() : k.status === 'draft' ? draftBlock(k) : k.status === 'sent' ? sentBlock(k) : signedBlock(k),
      st.versions.length ? h('details', { class: 'fold', style: 'margin-top:22px' }, h('summary', null, 'Old versions (' + st.versions.length + ')', icon('chevR', 16)), h('div', { class: 'fold-body' },
        h('ul', { class: 'ledger' }, ...st.versions.map((v) => h('li', { class: 'row nolamp' }, h('div', { class: 'who' }, 'Version ' + v.version + ', void', h('div', { class: 'meta' }, (v.signed_at ? 'Was signed by ' + v.signed_name + ' on ' + fmtDateTime(v.signed_at) : v.sent_at ? 'Was sent, never signed' : 'Draft') + ', voided ' + fmtDateTime(v.voided_at))),
          h('div', { class: 'act' }, h('a', { class: 'btn ghost sm', href: base + '/print?contract=' + v.id, target: '_blank', rel: 'noopener' }, 'Print view')))))) ) : null));
  }
  draw();
}
