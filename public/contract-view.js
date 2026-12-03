/* The agreement, as the client sees it in the portal: the text, the signing form and the confirmation.
   The server only ever sends this client's own sent or signed agreement (GET /api/portal/contract). Plain words, one column, phone first. */
import { h, icon, api, toast } from './ui.js';
import './contract-text.js';
const CT = window.ContractText;

export const fmtSigned = (iso) => { try { return new Date(iso).toLocaleString([], { year: 'numeric', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short' }); } catch (e) { return ''; } };

/* the contract text as safe elements (never HTML strings). Leading "Reference / Date / Project total" lines become a small meta row. */
export function renderBody(body) {
  const blocks = CT.parse(body);
  const meta = [];
  while (blocks.length && blocks[0].t === 'p' && /^(Reference|Date|Project total): /.test(blocks[0].text)) { const m = /^([^:]+): (.*)$/.exec(blocks.shift().text); meta.push([m[1], m[2]]); }
  const runs = (line) => CT.runs(line).map((r) => (r.bold ? h('strong', null, r.text) : r.text));
  return h('div', { class: 'contract-body' },
    meta.length ? h('dl', { class: 'ct-meta' }, ...meta.map((m) => h('div', null, h('dt', null, m[0]), h('dd', null, m[1])))) : null,
    ...blocks.map((b) => (b.t === 'h' ? h('h2', { class: 'ct-h' }, b.text) : b.t === 'ul' ? h('ul', { class: 'ct-list' }, ...b.items.map((i) => h('li', null, runs(i)))) : h('p', null, runs(b.text)))));
}

function downloadText(c) {
  const blob = new Blob([CT.toText(c)], { type: 'text/plain;charset=utf-8' });
  const a = h('a', { href: URL.createObjectURL(blob), download: (c.title || 'agreement').replace(/[^\w ]+/g, '').trim().replace(/\s+/g, '-') + '.txt' });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}

/* Draws the agreement into `host`. opts.back() goes to the project page, opts.changed() runs after signing so the page can reload its data. */
export async function renderContractScreen(host, opts) {
  host.replaceChildren(h('div', { class: 'empty' }, 'Opening your agreement...'));
  let k;
  try { k = (await api('GET', '/api/portal/contract')).contract; } catch (e) { host.replaceChildren(h('div', { class: 'err', role: 'alert' }, e.message)); return; }
  const backBtn = () => h('p', null, h('button', { class: 'btn ghost sm', type: 'button', id: 'contract-back', onclick: opts.back }, icon('chevL', 16), 'Back to my project'));
  if (!k) { host.replaceChildren(backBtn(), h('h1', null, 'Your agreement'), h('p', { class: 'muted' }, 'There is no agreement for you to sign right now. We will tell you here when it is ready.')); return; }

  const draw = () => {
    const kids = [backBtn(), h('h1', { class: 'ct-title' }, k.title)];
    if (k.status === 'sent') kids.push(h('p', { class: 'muted ct-lead' }, 'Read all of it. When you are ready, sign at the bottom of the page.'));
    kids.push(renderBody(k.body));
    if (k.status === 'signed') kids.push(signedBox()); else kids.push(signForm());
    host.replaceChildren(...kids);
  };

  function signedBox() {
    return h('div', { class: 'callout ct-signed', id: 'signed-box' },
      h('h2', null, h('span', { class: 'todo-mark on', style: 'display:inline-grid;vertical-align:middle;margin-right:10px' }, icon('check', 18)), 'You signed your agreement'),
      h('p', null, 'Signed as ' + k.signed_name + ' on ' + fmtSigned(k.signed_at) + '.'),
      h('p', { class: 'hint' }, 'The agreement is locked now, so no one can change the text. Keep a copy for your records.'),
      h('div', { class: 'actions' },
        h('a', { class: 'btn', id: 'download-copy', href: '/api/portal/contract/print', target: '_blank', rel: 'noopener' }, icon('download', 18), 'Download a copy'),
        h('button', { class: 'btn ghost', type: 'button', id: 'download-text', onclick: () => downloadText(k) }, 'Save as a text file')));
  }

  function signForm() {
    const name = h('input', { class: 'input', id: 'sign-name', name: 'name', autocomplete: 'name', autocapitalize: 'words', maxlength: '120', 'aria-describedby': 'sign-help' });
    const agree = h('input', { type: 'checkbox', id: 'sign-agree' });
    const err = h('div', { class: 'err', role: 'alert', id: 'sign-err' });
    const btn = h('button', { class: 'btn lampbtn', type: 'button', id: 'sign-btn', disabled: true }, 'Sign my agreement');
    const ready = () => (name.value.trim().split(/\s+/).filter(Boolean).length >= 2 && agree.checked);
    const sync = () => { if (ready()) btn.removeAttribute('disabled'); else btn.setAttribute('disabled', ''); };
    name.addEventListener('input', sync); agree.addEventListener('change', sync);
    btn.addEventListener('click', async () => {
      if (!ready()) return;
      err.textContent = ''; btn.setAttribute('disabled', '');
      try {
        k = (await api('POST', '/api/portal/contract/sign', { contract_id: k.id, name: name.value, agree: agree.checked })).contract;
        toast('Agreement signed');
        if (opts.changed) await opts.changed();
        draw(); window.scrollTo(0, 0);
      } catch (e) { err.textContent = e.message; sync(); }
    });
    return h('section', { class: 'ct-sign', id: 'sign-section' },
      h('div', { class: 'p-step-tag' }, 'Step ' + CT.STEP_CONTRACT),
      h('h2', null, 'Sign your agreement'),
      h('p', { id: 'sign-help' }, 'When you type your full name below and tick the box, that counts as your signature on this agreement. We save your typed name, the date and time, and the exact text you read.'),
      h('div', { class: 'field' }, h('label', { for: 'sign-name' }, 'Type your full name to sign'), name),
      h('label', { class: 'check', for: 'sign-agree' }, agree, 'I have read and I agree'),
      err, h('div', null, btn));
  }

  draw();
}
