/* The client portal: everything a client sees. Plain words, one column, phone first.
   The server only ever sends this client's own project (GET /api/portal), so nothing here can show anyone else's data. */
import { h, icon, api, toast, autoRefresh, fmtDay } from './ui.js';
import { renderFormEditor, renderAnswers } from './onboarding.js';
import './onboarding-form.js';
import './contract-text.js';
import { renderContractScreen, fmtSigned } from './contract-view.js';
import { guidesSection, renderGuideScreen } from './guides-view.js';
const F = window.OnboardingForm;
const CT = window.ContractText; // CT.CONTRACT_AFTER_FORM decides the order of Step 1 and Step 2

const firstName = (n) => String(n || '').trim().split(/\s+/)[0] || 'there';
const fmtWhen = (iso) => { try { return new Date(iso).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }); } catch (e) { return ''; } };

/* ---------- invite link: choose a password ---------- */
export async function renderInvite(root, token, onDone) {
  const brand = h('div', { class: 'brand' }, h('span', { class: 'lamp on' }), 'Your project page');
  let who;
  try { who = await api('POST', '/api/invite/check', { token }); } catch (e) {
    root.replaceChildren(h('div', { class: 'auth' }, h('div', { style: 'display:grid;gap:14px' }, brand, h('h1', { style: 'font-size:22px' }, 'This link cannot be used'),
      h('p', { class: 'muted' }, e.status === 429 ? e.message : 'It has expired or was already used. Ask us for a new link, or sign in if you already chose a password.'),
      h('div', null, h('a', { class: 'btn', href: '#/', onclick: () => { history.replaceState(null, '', location.pathname); onDone(); } }, 'Go to sign in')))));
    return;
  }
  const pw = h('input', { class: 'input', id: 'pw', name: 'password', type: 'password', autocomplete: 'new-password', minlength: '8', required: true, autofocus: true, enterkeyhint: 'go' });
  const err = h('div', { class: 'err', role: 'alert' });
  const btn = h('button', { class: 'btn', type: 'submit' }, 'Create my password');
  root.replaceChildren(h('div', { class: 'auth' }, h('form', { onsubmit: async (e) => {
    e.preventDefault(); err.textContent = ''; btn.setAttribute('disabled', '');
    try { await api('POST', '/api/invite/accept', { token, password: pw.value }); history.replaceState(null, '', location.pathname); onDone(); } catch (ex) { err.textContent = ex.message; btn.removeAttribute('disabled'); }
  } }, brand, h('h1', { style: 'font-size:22px' }, 'Welcome, ' + firstName(who.name)),
  h('p', { class: 'muted' }, 'Choose a password to open the project page for ' + who.business_name + '. You will use ' + who.email + ' and this password to sign in next time.'),
  h('input', { class: 'sr-only', type: 'text', name: 'username', autocomplete: 'username', value: who.email, tabindex: '-1', 'aria-hidden': 'true', readonly: true }),
  h('div', { class: 'field' }, h('label', { for: 'pw' }, 'Password (8 or more characters)'), pw),
  h('label', { class: 'check' }, h('input', { type: 'checkbox', onchange: (e) => { pw.type = e.target.checked ? 'text' : 'password'; } }), 'Show password'), err, btn)));
}

/* ---------- the portal ---------- */
export async function renderPortal(root, ctx) {
  let data = await api('GET', '/api/portal');
  const firstVisit = data.form.status === 'draft' && !Object.keys(data.form.answers).length;
  let view = firstVisit && CT.CONTRACT_AFTER_FORM ? 'form' : 'home'; // 'form' | 'home' | 'answers' | 'contract' | 'guide'
  let justSubmitted = false, msgDraft = '', stopForm = null, guideKey = null, openDir = null;
  const shell = h('div', { class: 'portal' });
  root.replaceChildren(shell);

  const run = async (fn) => { try { await fn(); } catch (e) { toast(e.message, { error: true }); } };
  const keepScroll = (fn) => { const y = window.scrollY; fn(); window.scrollTo(0, y); };

  /* ----- pieces ----- */
  const header = () => h('header', { class: 'p-head' }, h('div', { class: 'brand' }, h('span', { class: 'lamp on' }), data.client.business_name),
    h('button', { class: 'btn ghost sm', type: 'button', id: 'portal-logout', onclick: ctx.logout }, icon('out', 16), 'Log out'));
  const section = (id, title, count, ...kids) => h('section', { class: 'section p-sec', id }, h('div', { class: 'sec-head' }, h('h2', null, title), count == null ? null : h('span', { class: 'count' }, count)), ...kids);

  function formBanner() {
    const f = data.form;
    if (f.status === 'submitted') return null;
    const prog = F.progress(f.answers);
    const started = prog.filter((p) => p.answered > 0).length;
    const idx = Math.max(0, prog.findIndex((p) => p.answered < p.total));
    return h('div', { class: 'p-step', id: 'form-banner' },
      h('div', { class: 'p-step-tag' }, f.reopened_at ? 'We opened your answers again' : 'Step ' + CT.STEP_FORM),
      h('h2', null, 'Answer the business questions'),
      h('p', null, f.reopened_at ? 'You can change your answers now. Send them again when you are done.' : 'It takes about 15 minutes. You can stop and come back. Your answers save as you go.'),
      h('div', { class: 'bar done thin', 'aria-hidden': 'true' }, h('i', { style: 'width:' + Math.round((started / F.SECTIONS.length) * 100) + '%' })),
      h('p', { class: 'hint' }, started + ' of ' + F.SECTIONS.length + ' sections started'),
      h('button', { class: 'btn lampbtn', type: 'button', id: 'start-form', onclick: () => { view = 'form'; draw(true); } }, started ? 'Continue the questions' : 'Start the questions', icon('chevR', 18)));
  }
  /* The agreement: a banner while it waits for a signature, a calm line once it is signed. Nothing at all until the owner has sent one. */
  function contractBanner() {
    const k = data.contract;
    if (!k) return null;
    if (k.status === 'signed') {
      return h('div', { class: 'p-signed', id: 'contract-signed' }, h('span', { class: 'todo-mark on', 'aria-hidden': 'true' }, icon('check', 18)),
        h('div', { class: 'who' }, h('strong', null, 'Agreement signed'), h('div', { class: 'meta' }, 'You signed on ' + fmtSigned(k.signed_at))),
        h('button', { class: 'btn ghost sm', type: 'button', id: 'open-contract', onclick: () => { view = 'contract'; draw(true); } }, 'Read or download'));
    }
    const early = !CT.CONTRACT_AFTER_FORM ? false : data.form.status !== 'submitted';
    return h('div', { class: 'p-step', id: 'contract-banner' },
      h('div', { class: 'p-step-tag' }, 'Step ' + CT.STEP_CONTRACT),
      h('h2', null, 'Sign your agreement'),
      h('p', null, early ? 'Your agreement is ready. You can read it now, and sign it whenever you are ready.' : 'Read your agreement, then sign it by typing your name. It takes about 3 minutes.'),
      h('button', { class: 'btn lampbtn', type: 'button', id: 'open-contract', onclick: () => { view = 'contract'; draw(true); } }, 'Read and sign', icon('chevR', 18)));
  }
  function depositTick() {
    if (!data.deposit || !data.deposit.received) return null;
    return h('div', { class: 'p-deposit', id: 'deposit-tick' }, h('span', { class: 'todo-mark on', 'aria-hidden': 'true' }, icon('check', 18)), h('strong', null, 'Deposit received'));
  }
  function thanks() {
    if (!justSubmitted) return null;
    const cur = data.stages.find((s) => s.status === 'current');
    return h('div', { class: 'callout', id: 'thanks' }, h('h2', null, 'Thank you. Here is what happens next'),
      h('ol', { class: 'next-list' },
        data.contract && data.contract.status === 'sent' ? h('li', null, 'Read and sign your agreement. It is the banner just below.') : null,
        h('li', null, 'We read your answers and plan your website.'),
        cur ? h('li', null, 'Your project is now in the ' + cur.name + ' stage. See the timeline below.') : null,
        h('li', null, 'When something is ready for you to look at, we post it under Updates and send a message here.'),
        h('li', null, 'If you need to change an answer, send us a message below.')));
  }
  function statusCard() {
    const stages = data.stages;
    const cur = stages.find((s) => s.status === 'current');
    const doneN = stages.filter((s) => s.status === 'done').length;
    const next = data.tasks.find((t) => t.assignee === 'client' && !t.done);
    const allDone = stages.length && doneN === stages.length;
    return h('div', { class: 'p-card', id: 'status-card' },
      h('div', { class: 'p-label' }, 'Where your project is'),
      h('div', { class: 'p-stage' }, allDone ? 'All stages are done' : cur ? cur.name : 'Getting started'),
      stages.length ? h('div', { class: 'stage-dots', role: 'img', 'aria-label': doneN + ' of ' + stages.length + ' stages done' }, ...stages.map((s) => h('span', { class: s.status, title: s.name }))) : null,
      cur && cur.description ? h('p', { class: 'p-desc' }, cur.description) : null,
      data.client.working_on ? h('div', { class: 'p-now' }, h('div', { class: 'p-label' }, 'What we are working on now'), h('p', null, data.client.working_on)) : null,
      h('div', { class: 'p-next' + (next ? ' todo' : '') }, h('div', { class: 'p-label' }, 'Next for you'),
        next ? h('p', null, h('strong', null, next.title), next.due_date ? ' (by ' + fmtDay(next.due_date) + ')' : '', ' ', h('a', { href: '#todo', onclick: (e) => { e.preventDefault(); document.getElementById('todo').scrollIntoView({ behavior: 'smooth' }); } }, 'See your to-do list'))
          : h('p', null, 'Nothing is waiting on you right now. We have it from here.')));
  }
  function todoList() {
    const mine = data.tasks.filter((t) => t.assignee === 'client');
    const sorted = [...mine.filter((t) => !t.done), ...mine.filter((t) => t.done)];
    const open = mine.filter((t) => !t.done).length;
    return section('todo', 'Your to-do list', open ? open + ' to do' : 'All done',
      mine.length ? h('ul', { class: 'ledger' }, ...sorted.map((t) => h('li', { class: 'row nolamp todo-row' + (t.done ? ' done' : '') },
        h('button', { class: 'todo-tick', type: 'button', role: 'checkbox', 'aria-checked': String(t.done), 'aria-label': t.title, onclick: () => run(async () => {
          if (t.title === CT.SIGN_TASK_TITLE) { view = 'contract'; draw(true); return; } // this one ticks itself when they sign
          if (t.guide) { openGuide(t.guide); return; } // these tick when they press Done at the end of the guide
          t.done = !t.done; keepScroll(draw);
          try { data.tasks = (await api('POST', '/api/portal/tasks/' + t.id, { done: t.done })).tasks; } catch (e) { t.done = !t.done; throw e; } finally { keepScroll(draw); }
        }) }, t.done ? icon('check', 22) : null),
        h('div', { class: 'who' }, h('div', { class: 'todo-title' }, t.title), t.detail ? h('div', { class: 'meta' }, t.detail) : null, t.due_date && !t.done ? h('div', { class: 'meta' }, 'Please do this by ' + fmtDay(t.due_date)) : null,
          t.guide ? h('button', { class: 'g-open', type: 'button', 'data-guide': t.guide, onclick: () => openGuide(t.guide) }, t.done ? 'Open the guide again' : 'Open the guide', icon('chevR', 16)) : null)))) : h('div', { class: 'empty' }, 'Nothing for you to do right now.'));
  }
  function timeline() {
    return section('timeline', 'Your timeline', null,
      h('ol', { class: 'timeline p-timeline' }, ...data.stages.map((s) => h('li', { class: 'tl' + (s.status === 'done' ? ' in' : '') + (s.status === 'current' ? ' now' : '') },
        h('div', { class: 'head' }, h('strong', null, s.name), s.status === 'current' ? h('span', { class: 'chip ok' }, 'Now') : s.status === 'done' ? h('span', { class: 'chip flat' }, 'Done') : h('span', { class: 'chip flat muted' }, 'Coming up'),
          h('span', { class: 'meta' }, s.status === 'done' && s.done_date ? 'Finished ' + fmtDay(s.done_date) : [s.start_date ? fmtDay(s.start_date) : '', s.due_date ? 'to ' + fmtDay(s.due_date) : ''].filter(Boolean).join(' ') )),
        s.description ? h('div', { class: 'note' }, s.description) : null))));
  }
  function ourWork() {
    const ours = data.tasks.filter((t) => t.assignee === 'owner');
    if (!ours.length) return null;
    return section('ours', 'What we are doing', ours.filter((t) => t.done).length + ' of ' + ours.length + ' done',
      h('ul', { class: 'ledger' }, ...ours.map((t) => h('li', { class: 'row nolamp todo-row ours' + (t.done ? ' done' : '') },
        h('span', { class: 'todo-mark' + (t.done ? ' on' : ''), 'aria-hidden': 'true' }, t.done ? icon('check', 18) : null),
        h('div', { class: 'who' }, h('div', { class: 'todo-title' }, t.title, h('span', { class: 'sr-only' }, t.done ? ' (done)' : ' (not done yet)')), t.detail ? h('div', { class: 'meta' }, t.detail) : null)))));
  }
  function updates() {
    return section('updates', 'Updates from us', data.updates.length || null,
      data.updates.length ? h('ul', { class: 'ledger' }, ...data.updates.map((u) => h('li', { class: 'row nolamp' }, h('div', { class: 'who' }, h('div', { class: 'ans-text' }, u.body), h('div', { class: 'meta' }, fmtWhen(u.created_at)))))) : h('div', { class: 'empty' }, 'No updates yet. When we have news, it shows up here.'));
  }
  function messages() {
    const box = h('textarea', { class: 'input', id: 'p-msg', rows: 3, maxlength: '4000', placeholder: 'Write to us here. We read every message.', 'aria-label': 'Your message', oninput: (e) => { msgDraft = e.target.value; } });
    box.value = msgDraft;
    return section('messages', 'Messages', null,
      h('div', { class: 'thread' }, ...(data.messages.length ? data.messages.map((m) => h('div', { class: 'msg ' + (m.from_role === 'client' ? 'me' : 'them') }, h('div', { class: 'msg-body' }, m.body),
        h('div', { class: 'msg-meta' }, (m.from_role === 'client' ? 'You' : 'Us') + ' · ' + fmtWhen(m.created_at), m.unread ? h('span', { class: 'chip ok', style: 'margin-left:8px' }, 'New') : null))) : [h('div', { class: 'empty' }, 'No messages yet. Ask us anything.')])),
      h('div', { style: 'display:grid;gap:8px;padding-top:14px' }, box, h('div', null, h('button', { class: 'btn', type: 'button', id: 'p-send', onclick: () => run(async () => {
        const body = box.value.trim(); if (!body) return;
        data.messages = (await api('POST', '/api/portal/messages', { body })).messages; msgDraft = ''; keepScroll(draw);
      }) }, 'Send message'))));
  }
  function links() {
    const title = h('input', { class: 'input', id: 'p-lk-title', maxlength: '120', placeholder: 'What is it? For example: My logo', 'aria-label': 'What is it' });
    const url = h('input', { class: 'input', id: 'p-lk-url', inputmode: 'url', autocapitalize: 'none', placeholder: 'Paste the link (Google Drive, Dropbox...)', 'aria-label': 'Link' });
    return section('links', 'Links and files', data.links.length || null,
      h('p', { class: 'hint', style: 'padding-top:10px' }, 'Put big files (photos, your logo) in Google Drive or Dropbox, make the link open to anyone who has it, and paste it here.'),
      data.links.length ? h('ul', { class: 'ledger' }, ...data.links.map((l) => h('li', { class: 'row nolamp' }, h('div', { class: 'who' }, h('a', { href: l.url, target: '_blank', rel: 'noopener noreferrer' }, l.title), h('div', { class: 'meta' }, (l.added_by === 'client' ? 'You added this' : 'From us') + (l.note ? ' · ' + l.note : ''))),
        l.added_by === 'client' ? h('div', { class: 'act' }, h('button', { class: 'iconbtn', type: 'button', 'aria-label': 'Remove ' + l.title, onclick: () => run(async () => { data.links = (await api('DELETE', '/api/portal/links/' + l.id)).links; keepScroll(draw); }) }, icon('trash', 18))) : null))) : h('div', { class: 'empty' }, 'Nothing here yet.'),
      h('div', { style: 'display:grid;gap:8px;padding-top:14px' }, title, url, h('div', null, h('button', { class: 'btn ghost', type: 'button', id: 'p-add-link', onclick: () => run(async () => { data.links = (await api('POST', '/api/portal/links', { title: title.value, url: url.value })).links; keepScroll(draw); toast('Link added'); }) }, icon('plus', 16), 'Add link'))));
  }
  function answersCard() {
    if (data.form.status !== 'submitted') return null;
    return section('answers', 'Your answers', null, h('p', { class: 'hint', style: 'padding-top:10px' }, 'You sent these on ' + fmtWhen(data.form.submitted_at) + '. To change something, send us a message and we will open it up for you.'),
      h('div', { style: 'padding-top:12px' }, h('button', { class: 'btn ghost', type: 'button', id: 'view-answers', onclick: () => { view = 'answers'; draw(true); } }, 'Read my answers')));
  }
  function account() {
    const o = h('input', { class: 'input', id: 'pa-old', name: 'password', type: 'password', autocomplete: 'current-password' });
    const n = h('input', { class: 'input', id: 'pa-new', name: 'new-password', type: 'password', autocomplete: 'new-password' });
    const err = h('div', { class: 'err', role: 'alert' });
    return h('details', { class: 'fold p-sec', id: 'account' }, h('summary', null, 'Your account', icon('chevR', 16)), h('div', { class: 'fold-body' },
      h('p', { class: 'muted' }, 'Signed in as ' + data.client.email),
      h('form', { style: 'display:grid;gap:12px;max-width:420px', onsubmit: async (e) => {
        e.preventDefault(); err.textContent = '';
        try { await api('POST', '/api/portal/password', { old: o.value, new: n.value }); toast('Password changed'); o.value = ''; n.value = ''; } catch (ex) { err.textContent = ex.message; }
      } }, h('input', { class: 'sr-only', type: 'text', name: 'username', autocomplete: 'username', value: data.client.email, tabindex: '-1', 'aria-hidden': 'true', readonly: true }),
      h('div', { class: 'field' }, h('label', { for: 'pa-old' }, 'Current password'), o), h('div', { class: 'field' }, h('label', { for: 'pa-new' }, 'New password (8 or more characters)'), n), err,
      h('div', null, h('button', { class: 'btn ghost', type: 'submit' }, 'Change password'))),
      h('div', null, h('button', { class: 'btn ghost', type: 'button', onclick: ctx.logout }, icon('out', 18), 'Log out'))));
  }

  /* ----- setup guides ----- */
  function openGuide(key) { guideKey = key; openDir = null; view = 'guide'; draw(true); }
  function backFromGuide(scrollTo) {
    view = 'home'; draw(true);
    const el = scrollTo && document.getElementById(scrollTo);
    if (el) { el.scrollIntoView({ block: 'start' }); const box = el.querySelector('textarea'); if (box) box.focus({ preventScroll: true }); }
  }

  /* ----- screens ----- */
  function drawHome() {
    shell.replaceChildren(header(), h('main', { class: 'p-main' },
      h('h1', { class: 'p-hello' }, 'Hello, ' + firstName(data.client.name)),
      thanks(), ...(CT.CONTRACT_AFTER_FORM ? [formBanner(), contractBanner()] : [contractBanner(), formBanner()]), statusCard(), depositTick(), todoList(), guidesSection(data, openGuide, section), timeline(), ourWork(), updates(), messages(), links(), answersCard(), account()));
    if (data.messages.some((m) => m.unread)) api('POST', '/api/portal/read').then(() => { data.messages.forEach((m) => { m.unread = false; }); }).catch(() => {});
  }
  function drawForm() {
    const welcome = !Object.keys(data.form.answers).length && !data.form.reopened_at ? { title: 'Welcome, ' + firstName(data.client.name) + '.', text: 'Your project starts here. Step ' + CT.STEP_FORM + ' is the business questions below. It takes about 15 minutes, and you can stop and come back, your answers save as you go.' } : null;
    const host = h('div', { class: 'form-wrap' });
    shell.replaceChildren(header(), h('main', { class: 'p-main' }, host));
    stopForm = renderFormEditor(host, {
      answers: data.form.answers, welcome,
      save: async (answers) => { const r = await api('PUT', '/api/portal/form', { answers }); data.form = r.form; },
      submit: async (answers) => { const r = await api('POST', '/api/portal/form/submit', { answers }); data.form = r.form; data = await api('GET', '/api/portal'); justSubmitted = true; view = 'home'; draw(true); },
      onExit: () => { view = 'home'; draw(true); toast('Saved. Come back any time.'); },
    });
  }
  function drawContract() {
    const host = h('div', { class: 'contract-wrap' });
    shell.replaceChildren(header(), h('main', { class: 'p-main' }, host));
    renderContractScreen(host, {
      back: () => { view = 'home'; draw(true); },
      changed: async () => { data = await api('GET', '/api/portal'); },
    });
  }
  function drawGuide() {
    const host = h('div', { class: 'guide-wrap' });
    shell.replaceChildren(header(), h('main', { class: 'p-main' }, host));
    renderGuideScreen(host, data, {
      key: guideKey, back: () => { backFromGuide(); window.scrollTo(0, 0); },
      stuck: (g) => { msgDraft = (msgDraft ? msgDraft + ' ' : '') + 'I am stuck on this guide: ' + g.title + '. '; backFromGuide('messages'); },
      write: (text) => { msgDraft = (msgDraft ? msgDraft + ' ' : '') + text; backFromGuide('messages'); },
      rerender: (dir) => { const y = window.scrollY; openDir = dir && dir.startsWith('cit_') ? dir : null; draw(); window.scrollTo(0, y); },
      openDir,
    });
  }
  function drawAnswers() {
    shell.replaceChildren(header(), h('main', { class: 'p-main' }, h('p', null, h('button', { class: 'btn ghost sm', type: 'button', onclick: () => { view = 'home'; draw(true); } }, icon('chevL', 16), 'Back to my project')),
      h('h1', null, 'Your answers'), h('p', { class: 'muted', style: 'margin:6px 0 20px' }, 'You sent these on ' + fmtWhen(data.form.submitted_at) + '. To change something, send us a message.'), renderAnswers(data.form.answers)));
  }
  function draw(top) {
    if (stopForm) { stopForm(); stopForm = null; }
    if (view === 'form' && data.form.status === 'submitted') view = 'home';
    if (view === 'form') drawForm(); else if (view === 'answers') drawAnswers(); else if (view === 'contract') drawContract(); else if (view === 'guide') drawGuide(); else drawHome();
    document.title = data.client.business_name + ' · Your project';
    if (top) window.scrollTo(0, 0);
  }
  draw(true);

  /* new messages and updates show up without a reload */
  const stop = autoRefresh(async () => {
    try { const fresh = await api('GET', '/api/portal'); if (view === 'home') { data = fresh; keepScroll(draw); } } catch (e) { /* ignore, try again next time */ }
  }, 60000, () => view !== 'home' || /^(INPUT|TEXTAREA)$/.test((document.activeElement || {}).tagName || '') || !!document.querySelector('dialog[open]'));
  return () => { stop(); if (stopForm) stopForm(); };
}
