/* Owner side: the Clients list and one client's page. */
import { h, icon, api, toast, dialog, head, confirmDialog, fmtDay, fmtDateTime, ago } from './ui.js';
import { renderAnswers, copyText } from './onboarding.js';
import './onboarding-form.js';
import { mountContract } from './contract-owner.js';
import './guides.js';
const F = window.OnboardingForm;
const G = window.Guides;

const fld = (label, el, hint, id) => h('div', { class: 'field' }, h('label', { for: id }, label), el, hint ? h('p', { class: 'hint' }, hint) : null);
const firstName = (n) => String(n || '').trim().split(/\s+/)[0] || 'there';
const STATUS = { invited: ['Invited', 'dup'], active: ['Active', 'ok'], disabled: ['Access off', 'optout'] };
const statusChip = (s) => { const [t, c] = STATUS[s] || [s, '']; return h('span', { class: 'chip ' + c }, t); };
const formChip = (s) => (s === 'submitted' ? h('span', { class: 'chip ok' }, 'Form submitted') : s === 'draft' ? h('span', { class: 'chip flat' }, 'Form started') : h('span', { class: 'chip flat muted' }, 'Form not started'));

const contractChip = (s) => (s === 'signed' ? h('span', { class: 'chip ok' }, 'Agreement signed') : s === 'sent' ? h('span', { class: 'chip dup' }, 'Agreement sent') : s === 'draft' ? h('span', { class: 'chip flat' }, 'Agreement draft') : null);

/* The one-time invite link. It cannot be shown again, only replaced by a new one. */
export function inviteDialog(client, token, expires) {
  const link = location.origin + '/#/invite/' + token;
  const msg = 'Hi ' + firstName(client.name) + ', here is your project page for ' + client.business_name + ': ' + link + '\nOpen it, choose a password and you can start with the business questions. The link works for 7 days.';
  return dialog((root, close) => {
    const inp = h('input', { class: 'input mono', readonly: true, value: link, 'aria-label': 'Invite link', onfocus: (e) => e.target.select() });
    root.append(head('Invite link for ' + client.business_name, close),
      h('p', null, 'Copy this link and send it to ' + firstName(client.name) + ' yourself (WhatsApp, text or email). It works one time and stops working on ' + fmtDay(expires.slice(0, 10)) + '.'),
      h('div', { class: 'field' }, h('label', null, 'Invite link'), inp),
      h('p', { class: 'hint' }, 'You will not be able to see this link again. If it gets lost, make a new one from the client page.'),
      h('div', { class: 'dlg-foot' },
        h('button', { class: 'btn ghost', type: 'button', onclick: async () => toast((await copyText(msg)) ? 'Message copied' : 'Could not copy', {}) }, 'Copy message'),
        h('button', { class: 'btn', type: 'button', onclick: async () => { inp.select(); toast((await copyText(link)) ? 'Link copied' : 'Could not copy. Select it and copy by hand.', {}); } }, icon('link', 18), 'Copy link'),
        h('button', { class: 'btn ghost', type: 'button', onclick: () => close('') }, 'Done')));
  });
}

function addClientDialog() {
  return dialog((root, close) => {
    const f = {};
    const mk = (id, label, attrs, hint, tag) => { const el = h(tag || 'input', { class: 'input', id: 'nc-' + id, autocomplete: 'off', ...(attrs || {}) }); f[id] = el; return fld(label, el, hint, 'nc-' + id); };
    const err = h('div', { class: 'err', role: 'alert' });
    const save = h('button', { class: 'btn', type: 'submit' }, 'Add client and make invite link');
    const form = h('form', { style: 'display:grid;gap:14px', onsubmit: async (e) => {
      e.preventDefault(); err.textContent = ''; save.setAttribute('disabled', '');
      const body = {}; for (const k of Object.keys(f)) body[k] = f[k].value;
      try { const r = await api('POST', '/api/clients', body); close('ok'); await inviteDialog(r.client, r.invite_token, r.invite_expires); location.hash = '#/client/' + r.client.id; } catch (ex) { err.textContent = ex.message; save.removeAttribute('disabled'); }
    } },
    h('div', { class: 'grid2' }, mk('name', 'Client name', { required: true, autofocus: true }), mk('business_name', 'Business name', { required: true })),
    mk('email', 'Email (they sign in with this)', { type: 'email', required: true, inputmode: 'email', autocapitalize: 'none' }),
    h('div', { class: 'grid2' }, mk('phone', 'Phone (optional)', { type: 'tel' }), mk('website', 'Website (optional)', { inputmode: 'url', autocapitalize: 'none' })),
    h('div', { class: 'grid2' }, mk('package', 'Package (optional)'), mk('price', 'Price in USD (optional)', { type: 'number', inputmode: 'decimal', min: '0', step: '1' }, 'Only you see this.')),
    mk('start_date', 'Start date (optional)', { type: 'date' }, 'Fills in dates on the stages.'),
    err, h('div', { class: 'dlg-foot' }, h('button', { class: 'btn ghost', type: 'button', onclick: () => close('') }, 'Cancel'), save));
    root.append(head('Add client', close), form);
  });
}

export async function renderClients(view) {
  view.append(h('div', { class: 'page-head' }, h('div', null, h('h1', null, 'Clients'), h('p', { class: 'sub' }, 'Everyone you are building for. Each client gets their own page with their stage, to-dos and messages.')),
    h('div', { class: 'actions' }, h('button', { class: 'btn', type: 'button', id: 'add-client', onclick: () => addClientDialog() }, icon('plus', 18), 'Add client'))));
  const list = h('div');
  view.append(list);
  const data = await api('GET', '/api/clients');
  if (!data.clients.length) { list.append(h('div', { class: 'empty' }, 'No clients yet. Press Add client, then copy the invite link and send it to them.')); return; }
  list.append(h('div', { class: 'sec-head' }, h('h2', null, 'All clients'), h('span', { class: 'count' }, data.clients.length)),
    h('ul', { class: 'ledger' }, ...data.clients.map((c) => h('li', { class: 'row nolamp client-row' },
      h('div', { class: 'who' }, h('a', { href: '#/client/' + c.id }, c.business_name), h('div', { class: 'meta' }, c.name + ' · ' + c.email)),
      h('div', { class: 'when' }, c.stage ? h('div', null, h('strong', null, c.stage), h('span', { class: 'muted' }, ' (' + c.stages_done + ' of ' + c.stages_total + ' stages done)')) : h('div', { class: 'muted' }, 'No stage set'),
        h('div', { class: 'muted small' }, c.waiting_on_client ? 'Waiting on client: ' + c.waiting_on_client + ' to-do' + (c.waiting_on_client === 1 ? '' : 's') : 'Nothing waiting on the client')),
      h('div', { class: 'act' }, c.unread ? h('span', { class: 'chip ok' }, c.unread + ' new message' + (c.unread === 1 ? '' : 's')) : null, formChip(c.form_status), contractChip(c.contract_status), c.deposit_received ? h('span', { class: 'chip ok' }, 'Deposit received') : null, statusChip(c.status))))));
}

/* ---------------- one client ---------------- */
export async function renderClient(view, id) {
  let d = await api('GET', '/api/clients/' + id);
  const sec = (title, count, ...kids) => h('section', { class: 'section' }, h('div', { class: 'sec-head' }, h('h2', null, title), count == null ? null : h('span', { class: 'count' }, count)), ...kids);
  const headBox = h('div'), box = () => h('div', { class: 'cbox' });
  const projectBox = box(), todoBox = box(), guidesBox = box(), lookBox = box(), updatesBox = box(), msgBox = box(), linksBox = box(), formBox = box(), detailsBox = box(), contractBox = box();
  view.append(h('p', null, h('a', { class: 'backlink', href: '#/clients' }, icon('chevL', 16), 'All clients')), headBox, projectBox, todoBox, guidesBox, lookBox, formBox, contractBox, msgBox, updatesBox, linksBox, detailsBox);
  const reload = async () => { d = await api('GET', '/api/clients/' + id); drawAll(); };
  const run = async (fn) => { try { await fn(); } catch (e) { toast(e.message, { error: true }); } };

  /* ----- header ----- */
  function drawHeader() {
    const c = d.client;
    const inviteLine = c.status === 'disabled' ? 'Access is off. They cannot sign in.'
      : c.invite === 'pending' ? 'An invite link is out and works until ' + fmtDay(c.invite_expires.slice(0, 10)) + '.'
        : c.invite === 'expired' ? 'The invite link has expired. Make a new one.'
          : c.has_password ? 'They have a password and can sign in.' : 'No invite link is active. Make one.';
    headBox.replaceChildren(
      h('div', { class: 'page-head' }, h('div', null, h('h1', null, c.business_name), h('p', { class: 'sub' }, c.name + ' · ' + c.email + (c.phone ? ' · ' + c.phone : ''))),
        h('div', { class: 'actions' }, statusChip(c.status), formChip(d.form.status === 'draft' && !Object.keys(d.form.answers).length ? 'empty' : d.form.status))),
      h('p', { class: 'muted', style: 'margin:-24px 0 16px' }, inviteLine + (c.last_login_at ? ' Last signed in ' + ago(c.last_login_at) + '.' : '')),
      h('div', { class: 'actions' },
        c.status !== 'disabled' ? h('button', { class: 'btn', type: 'button', id: 'new-invite', onclick: () => run(async () => {
          if (c.has_password && !(await confirmDialog({ title: 'Make a new invite link?', message: 'They can use it to choose a new password. Their current password keeps working until they do. Any older link stops working.', confirmLabel: 'Make link' }))) return;
          const r = await api('POST', '/api/clients/' + id + '/invite'); d.client = r.client; drawHeader(); await inviteDialog(r.client, r.invite_token, r.invite_expires);
        }) }, icon('link', 18), c.has_password ? 'New invite link' : 'Make invite link') : null,
        c.status === 'disabled'
          ? h('button', { class: 'btn ghost', type: 'button', onclick: () => run(async () => { const r = await api('POST', '/api/clients/' + id + '/enable'); d.client = r.client; drawHeader(); toast('Access is back on'); }) }, 'Turn access back on')
          : h('button', { class: 'btn ghost', type: 'button', onclick: () => run(async () => {
            if (!(await confirmDialog({ title: 'Turn off access?', message: c.name + ' will be signed out at once and cannot sign in until you turn it back on.', confirmLabel: 'Turn off', danger: true }))) return;
            const r = await api('POST', '/api/clients/' + id + '/disable'); d.client = r.client; drawHeader(); toast('Access is off');
          }) }, icon('ban', 18), 'Turn off access'),
        h('button', { class: 'btn danger', type: 'button', onclick: () => run(async () => {
          if (!(await confirmDialog({ title: 'Delete ' + c.business_name + '?', message: 'This deletes the client, their answers, to-dos, messages and links for good.', confirmLabel: 'Delete client', danger: true, typed: 'DELETE', typedLabel: 'Type DELETE to confirm' }))) return;
          await api('DELETE', '/api/clients/' + id); toast('Client deleted'); location.hash = '#/clients';
        }) }, icon('trash', 18), 'Delete')));
  }

  /* ----- stages and working on now ----- */
  function stageDialog(s) {
    return dialog((root, close) => {
      const name = h('input', { class: 'input', id: 'st-name', value: s ? s.name : '', maxlength: '80', autofocus: true });
      const desc = h('textarea', { class: 'input', id: 'st-desc', rows: 3, maxlength: '400' }, s ? s.description || '' : '');
      const from = h('input', { class: 'input', id: 'st-from', type: 'date', value: s ? s.start_date || '' : '' });
      const to = h('input', { class: 'input', id: 'st-to', type: 'date', value: s ? s.due_date || '' : '' });
      const err = h('div', { class: 'err', role: 'alert' });
      root.append(head(s ? 'Edit stage' : 'Add stage', close), fld('Stage name', name, null, 'st-name'), fld('What happens in this stage (the client reads this)', desc, null, 'st-desc'),
        h('div', { class: 'grid2' }, fld('Starts', from, null, 'st-from'), fld('Due', to, null, 'st-to')), err,
        h('div', { class: 'dlg-foot' }, h('button', { class: 'btn ghost', type: 'button', onclick: () => close('') }, 'Cancel'),
          h('button', { class: 'btn', type: 'button', onclick: async () => {
            try {
              const body = { name: name.value, description: desc.value, start_date: from.value, due_date: to.value };
              const r = s ? await api('PATCH', '/api/client-stages/' + s.id, body) : await api('POST', '/api/clients/' + id + '/stages', body);
              d.stages = r.stages; drawProject(); close('ok');
            } catch (e) { err.textContent = e.message; }
          } }, 'Save')));
    });
  }
  function drawProject() {
    const cur = d.stages.find((s) => s.status === 'current');
    const working = h('textarea', { class: 'input', id: 'working-on', rows: 2, maxlength: '600', placeholder: 'For example: Building your Services page' }, d.client.working_on || '');
    const upd = async (fn) => run(async () => { d.stages = (await fn()).stages; drawProject(); });
    projectBox.replaceChildren(sec('Project stage', cur ? cur.name : 'No current stage',
      h('ul', { class: 'ledger stage-list' }, ...d.stages.map((s, i) => h('li', { class: 'row nolamp stage-row', dataset: { stage: s.status } },
        h('div', { class: 'who' }, h('span', { class: 'stage-name' }, s.name), ' ', h('span', { class: 'chip ' + (s.status === 'done' ? 'ok' : s.status === 'current' ? 'dup' : 'flat') }, s.status === 'done' ? 'Done' : s.status === 'current' ? 'Current' : 'Coming up'),
          h('div', { class: 'meta' }, [s.start_date ? fmtDay(s.start_date) : '', s.due_date ? 'due ' + fmtDay(s.due_date) : ''].filter(Boolean).join(' · ') || 'No dates')),
        h('div', { class: 'when meta' }, s.description || ''),
        h('div', { class: 'act' },
          s.status !== 'current' ? h('button', { class: 'btn ghost sm', type: 'button', onclick: () => upd(() => api('PATCH', '/api/client-stages/' + s.id, { status: 'current' })) }, 'Make current') : null,
          s.status === 'current' ? h('button', { class: 'btn ghost sm', type: 'button', onclick: () => upd(() => api('PATCH', '/api/client-stages/' + s.id, { status: 'done' })) }, 'Mark done') : null,
          h('button', { class: 'iconbtn', type: 'button', 'aria-label': 'Move up', disabled: i === 0, onclick: () => upd(() => api('POST', '/api/client-stages/' + s.id + '/move', { dir: 'up' })) }, rot(icon('chevL', 18), 90)),
          h('button', { class: 'iconbtn', type: 'button', 'aria-label': 'Move down', disabled: i === d.stages.length - 1, onclick: () => upd(() => api('POST', '/api/client-stages/' + s.id + '/move', { dir: 'down' })) }, rot(icon('chevR', 18), 90)),
          h('button', { class: 'iconbtn', type: 'button', 'aria-label': 'Edit stage', onclick: () => stageDialog(s) }, icon('edit', 18)),
          h('button', { class: 'iconbtn', type: 'button', 'aria-label': 'Delete stage', onclick: () => run(async () => { if (await confirmDialog({ title: 'Delete the ' + s.name + ' stage?', message: 'It is removed from the client\'s timeline.', confirmLabel: 'Delete', danger: true })) { d.stages = (await api('DELETE', '/api/client-stages/' + s.id)).stages; drawProject(); } }) }, icon('trash', 18)))))),
      h('div', { style: 'padding-top:12px' }, h('button', { class: 'btn ghost sm', type: 'button', onclick: () => stageDialog(null) }, icon('plus', 16), 'Add stage')),
      h('div', { class: 'field', style: 'margin-top:22px;max-width:620px' }, h('label', { for: 'working-on' }, 'What we are working on now (the client sees this under Your project. Leave it empty and the page shows a plain line made from the stage.)'), working,
        h('div', { style: 'padding-top:6px' }, h('button', { class: 'btn', type: 'button', onclick: () => run(async () => { d.client = (await api('PATCH', '/api/clients/' + id, { working_on: working.value })).client; toast('Saved'); }) }, 'Save')))));
  }
  const rot = (el, deg) => { el.style.transform = 'rotate(' + deg + 'deg)'; return el; };

  /* ----- to-dos ----- */
  function taskDialog(t) {
    return dialog((root, close) => {
      const title = h('input', { class: 'input', id: 'tk-title', value: t ? t.title : '', maxlength: '200', autofocus: true });
      const detail = h('textarea', { class: 'input', id: 'tk-detail', rows: 3, maxlength: '1000' }, t ? t.detail || '' : '');
      const who = h('select', { class: 'input', id: 'tk-who' }, h('option', { value: 'client' }, 'The client'), h('option', { value: 'owner' }, 'Me (shown to the client as our work)'));
      who.value = t ? t.assignee : 'client';
      const due = h('input', { class: 'input', id: 'tk-due', type: 'date', value: t ? t.due_date || '' : '' });
      const vis = h('input', { type: 'checkbox', checked: t ? t.client_visible : true });
      const err = h('div', { class: 'err', role: 'alert' });
      root.append(head(t ? 'Edit to-do' : 'Add to-do', close), fld('What needs doing', title, null, 'tk-title'), fld('More detail (optional)', detail, 'The client reads this under the to-do.', 'tk-detail'),
        h('div', { class: 'grid2' }, fld('Who does it', who, null, 'tk-who'), fld('Due (optional)', due, null, 'tk-due')),
        h('label', { class: 'check' }, vis, 'Show this to the client (only matters for my own to-dos)'), err,
        h('div', { class: 'dlg-foot' }, h('button', { class: 'btn ghost', type: 'button', onclick: () => close('') }, 'Cancel'),
          h('button', { class: 'btn', type: 'button', onclick: async () => {
            try {
              const body = { title: title.value, detail: detail.value, assignee: who.value, due_date: due.value, client_visible: vis.checked };
              const r = t ? await api('PATCH', '/api/client-tasks/' + t.id, body) : await api('POST', '/api/clients/' + id + '/tasks', body);
              d.tasks = r.tasks; drawTodos(); close('ok');
            } catch (e) { err.textContent = e.message; }
          } }, 'Save')));
    });
  }
  function taskRow(t) {
    const box = h('input', { type: 'checkbox', checked: t.done, 'aria-label': 'Done: ' + t.title, onchange: () => run(async () => { d.tasks = (await api('PATCH', '/api/client-tasks/' + t.id, { done: box.checked })).tasks; drawTodos(); }) });
    return h('li', { class: 'row nolamp todo-row' + (t.done ? ' done' : '') },
      h('label', { class: 'check todo-check' }, box, h('span', null, h('span', { class: 'todo-title' }, t.title), t.assignee === 'owner' && !t.client_visible ? h('span', { class: 'chip flat', style: 'margin-left:8px' }, 'Private') : null,
        t.detail ? h('span', { class: 'meta', style: 'display:block' }, t.detail) : null, t.due_date ? h('span', { class: 'meta', style: 'display:block' }, 'Due ' + fmtDay(t.due_date)) : null)),
      h('div', { class: 'act' }, h('button', { class: 'iconbtn', type: 'button', 'aria-label': 'Edit to-do', onclick: () => taskDialog(t) }, icon('edit', 18)),
        h('button', { class: 'iconbtn', type: 'button', 'aria-label': 'Delete to-do', onclick: () => run(async () => { d.tasks = (await api('DELETE', '/api/client-tasks/' + t.id)).tasks; drawTodos(); }) }, icon('trash', 18))));
  }
  function drawTodos() {
    const mine = d.tasks.filter((t) => t.assignee === 'owner'), theirs = d.tasks.filter((t) => t.assignee === 'client');
    const open = theirs.filter((t) => !t.done).length;
    todoBox.replaceChildren(sec('To-dos', null,
      h('div', { class: 'sec-sub' }, h('h3', null, 'The client needs to do'), h('span', { class: 'count muted' }, open + ' open of ' + theirs.length)),
      theirs.length ? h('ul', { class: 'ledger' }, ...theirs.map(taskRow)) : h('div', { class: 'empty' }, 'Nothing for the client to do.'),
      h('div', { class: 'sec-sub', style: 'margin-top:28px' }, h('h3', null, 'Our work'), h('span', { class: 'count muted' }, mine.filter((t) => !t.done).length + ' open of ' + mine.length)),
      mine.length ? h('ul', { class: 'ledger' }, ...mine.map(taskRow)) : h('div', { class: 'empty' }, 'No to-dos for you yet.'),
      h('div', { style: 'padding-top:14px' }, h('button', { class: 'btn ghost sm', type: 'button', onclick: () => taskDialog(null) }, icon('plus', 16), 'Add to-do'))));
  }

  /* ----- setup guides: what the client has ticked, and a switch for each guide (and each directory) ----- */
  function drawGuides() {
    const st = (k) => d.guides.find((g) => g.key === k) || { key: k, enabled: true, done: false };
    const dirs = G.DIRECTORIES;
    const chip = (g) => (!g.enabled ? h('span', { class: 'chip flat muted' }, 'Off') : g.done ? h('span', { class: 'chip ok' }, 'Done' + (g.done_at ? ' ' + fmtDay(g.done_at.slice(0, 10)) : '')) : h('span', { class: 'chip flat' }, 'Not done yet'));
    const sw = (key, label) => h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: st(key).enabled, 'aria-label': 'Show to the client: ' + label, 'data-guide-switch': key, onchange: (e) => run(async () => {
      const r = await api('PATCH', '/api/clients/' + id + '/guides/' + key, { enabled: e.target.checked }); d.guides = r.guides; d.tasks = r.tasks; drawGuides(); drawTodos();
    }) }), 'Show to client');
    const on = G.GUIDES.filter((g) => st(g.key).enabled);
    const done = on.filter((g) => st(g.key).done).length;
    const dirsDone = dirs.filter((x) => !x.optional && st(x.key).enabled && st(x.key).done).length, dirsAll = dirs.filter((x) => !x.optional && st(x.key).enabled).length;
    const missing = G.TODOS.some((x) => !d.tasks.some((t) => t.guide === x.guide)) || d.tasks.some((t) => t.title === G.LOGINS_TODO_TITLE && !t.guide);
    const videoRow = (g) => {
      const cur = (d.guide_videos || {})[g.key] || { url: '', title: '' };
      const url = h('input', { class: 'input', id: 'gv-url-' + g.key, inputmode: 'url', autocapitalize: 'none', placeholder: 'YouTube link, empty for no video', 'aria-label': 'YouTube link for ' + g.title, value: cur.url });
      const title = h('input', { class: 'input', id: 'gv-title-' + g.key, maxlength: '120', placeholder: 'Video title', 'aria-label': 'Video title for ' + g.title, value: cur.title });
      return h('div', { class: 'gs-video' }, h('strong', null, g.title), url, title, h('div', null, h('button', { class: 'btn ghost sm', type: 'button', id: 'gv-save-' + g.key, onclick: () => run(async () => {
        d.guide_videos = (await api('PUT', '/api/guide-videos/' + g.key, { url: url.value, title: title.value })).guide_videos; drawGuides(); toast(url.value.trim() ? 'Video saved' : 'Video cleared');
      }) }, 'Save video')));
    };
    guidesBox.replaceChildren(sec('Setup guides', on.length ? done + ' of ' + on.length + ' done' : 'All off',
      h('p', { class: 'hint', style: 'padding-top:10px' }, 'The client sees these under What you need to do. Switch one off for a client who does not need it, for example a client with no Facebook.'),
      h('ul', { class: 'gs-list', id: 'guide-status' }, ...G.GUIDES.map((g) => h('li', null,
        h('div', { class: 'gs-row', 'data-guide': g.key }, h('span', { class: 'gs-name' }, h('strong', null, g.title), g.directories && st(g.key).enabled ? h('span', { class: 'meta', style: 'display:block' }, dirsDone + ' of ' + dirsAll + ' directories ticked') : null), chip(st(g.key)), sw(g.key, g.title)),
        g.directories ? h('ul', { class: 'gs-list gs-sub' }, ...dirs.map((x) => h('li', { class: 'gs-row', 'data-guide': x.key }, h('span', { class: 'gs-name' }, x.name, x.optional ? h('span', { class: 'chip flat', style: 'margin-left:8px' }, 'Bonus') : null), chip({ ...st(x.key), enabled: st(x.key).enabled && st(g.key).enabled }), sw(x.key, x.name)))) : null))),
      missing ? h('div', { style: 'padding-top:14px' }, h('button', { class: 'btn ghost sm', type: 'button', id: 'add-guide-todos', onclick: () => run(async () => { d.tasks = (await api('POST', '/api/clients/' + id + '/guides/todos')).tasks; drawTodos(); drawGuides(); toast('The setup to-dos are on the client list'); }) }, icon('plus', 16), 'Add the setup to-dos to this client')) : null,
      h('details', { class: 'fold', style: 'margin-top:18px' }, h('summary', null, 'Videos for the guides', icon('chevR', 16)), h('div', { class: 'fold-body' },
        h('p', { class: 'hint' }, 'A video shows at the top of a guide for every client. Leave the link empty for no video. Only YouTube links work.'), ...G.GUIDES.map(videoRow)))));
  }

  /* ----- onboarding form answers ----- */
  function drawForm() {
    const f = d.form;
    const prog = F.progress(f.answers);
    const answered = prog.reduce((n, p) => n + p.answered, 0), total = prog.reduce((n, p) => n + p.total, 0);
    const text = () => F.toText(f.answers, d.client.business_name + ' (' + d.client.name + ')');
    formBox.replaceChildren(sec('Business questions', f.status === 'submitted' ? 'Submitted ' + fmtDateTime(f.submitted_at) : f.status === 'draft' ? answered + ' of ' + total + ' answered' : 'Not started',
      h('div', { class: 'actions', style: 'padding:14px 0' },
        answered ? h('button', { class: 'btn', type: 'button', id: 'copy-answers', onclick: async () => toast((await copyText(text())) ? 'All answers copied' : 'Could not copy', {}) }, icon('download', 18), 'Copy all answers as text') : null,
        f.status === 'submitted' ? h('button', { class: 'btn ghost', type: 'button', onclick: () => run(async () => {
          if (!(await confirmDialog({ title: 'Open the form again?', message: 'The client can change their answers and send them again. Their answers are kept.', confirmLabel: 'Open it again' }))) return;
          d.form = (await api('POST', '/api/clients/' + id + '/form/reopen')).form; drawHeader(); drawForm(); toast('The client can edit the form again');
        }) }, 'Let the client edit again') : null),
      f.status === 'empty' || !answered ? h('div', { class: 'empty' }, f.status === 'submitted' ? 'Submitted with no answers.' : 'Nothing answered yet.') : h('details', { class: 'fold', open: f.status === 'submitted' }, h('summary', null, 'Show the answers', icon('chevR', 16)), h('div', { class: 'fold-body' }, f.status === 'draft' ? h('p', { class: 'hint' }, 'Still a draft. The client has not sent it yet.') : null, renderAnswers(f.answers)))));
  }

  /* ----- messages ----- */
  function drawMessages() {
    const box = h('textarea', { class: 'input', id: 'reply', rows: 3, maxlength: '4000', placeholder: 'Write a message to ' + firstName(d.client.name) });
    const thread = h('div', { class: 'thread' }, ...(d.messages.length ? d.messages.map((m) => h('div', { class: 'msg ' + (m.from_role === 'owner' ? 'me' : 'them') },
      h('div', { class: 'msg-body' }, m.body), h('div', { class: 'msg-meta' }, (m.from_role === 'owner' ? 'You' : firstName(d.client.name)) + ' · ' + fmtDateTime(m.created_at), m.from_role === 'client' && !m.owner_read_at ? ' · new' : '', ' ',
        h('button', { class: 'linkbtn', type: 'button', onclick: () => run(async () => { if (await confirmDialog({ title: 'Delete this message?', message: 'It is removed for the client too.', confirmLabel: 'Delete', danger: true })) { d.messages = (await api('DELETE', '/api/client-messages/' + m.id)).messages; drawMessages(); } }) }, 'Delete')))) : [h('div', { class: 'empty' }, 'No messages yet.')]));
    msgBox.replaceChildren(sec('Messages', d.messages.length, thread, h('div', { style: 'display:grid;gap:8px;padding-top:14px;max-width:620px' }, box,
      h('div', null, h('button', { class: 'btn', type: 'button', onclick: () => run(async () => { if (!box.value.trim()) return; d.messages = (await api('POST', '/api/clients/' + id + '/messages', { body: box.value })).messages; drawMessages(); }) }, 'Send')))));
    if (d.messages.some((m) => m.from_role === 'client' && !m.owner_read_at)) {
      api('POST', '/api/clients/' + id + '/read').then(() => { d.messages.forEach((m) => { if (m.from_role === 'client') m.owner_read_at = m.owner_read_at || new Date().toISOString(); }); }).catch(() => {});
    }
  }

  /* ----- updates ----- */
  function drawUpdates() {
    const box = h('textarea', { class: 'input', id: 'update-body', rows: 3, maxlength: '4000', placeholder: 'For example: Your homepage design is ready. Take a look and tell us what you think.' });
    updatesBox.replaceChildren(sec('Progress updates', d.updates.length,
      h('div', { style: 'display:grid;gap:8px;padding:14px 0;max-width:620px' }, box, h('div', null, h('button', { class: 'btn', type: 'button', onclick: () => run(async () => { if (!box.value.trim()) return; d.updates = (await api('POST', '/api/clients/' + id + '/updates', { body: box.value })).updates; drawUpdates(); toast('Posted. The client sees it on their page.'); }) }, 'Post update'))),
      d.updates.length ? h('ul', { class: 'ledger' }, ...d.updates.map((u) => h('li', { class: 'row nolamp' }, h('div', { class: 'who' }, h('div', { class: 'ans-text' }, u.body), h('div', { class: 'meta' }, fmtDateTime(u.created_at))),
        h('div', { class: 'act' }, h('button', { class: 'iconbtn', type: 'button', 'aria-label': 'Delete update', onclick: () => run(async () => { d.updates = (await api('DELETE', '/api/client-updates/' + u.id)).updates; drawUpdates(); }) }, icon('trash', 18)))))) : h('div', { class: 'empty' }, 'No updates yet.')));
  }

  /* ----- links ----- */
  function drawLinks() {
    const title = h('input', { class: 'input', id: 'lk-title', maxlength: '120', placeholder: 'Title, for example: Design draft', 'aria-label': 'Link title' });
    const url = h('input', { class: 'input', id: 'lk-url', inputmode: 'url', autocapitalize: 'none', placeholder: 'https://', 'aria-label': 'Link address' });
    const note = h('input', { class: 'input', id: 'lk-note', maxlength: '500', placeholder: 'Note (optional)', 'aria-label': 'Note' });
    linksBox.replaceChildren(sec('Links and files', d.links.length,
      d.links.length ? h('ul', { class: 'ledger' }, ...d.links.map((l) => h('li', { class: 'row nolamp' }, h('div', { class: 'who' }, h('a', { href: l.url, target: '_blank', rel: 'noopener noreferrer' }, l.title), h('div', { class: 'meta' }, (l.added_by === 'client' ? 'Added by the client' : 'Added by you') + (l.note ? ' · ' + l.note : ''))),
        h('div', { class: 'act' }, h('button', { class: 'iconbtn', type: 'button', 'aria-label': 'Delete link', onclick: () => run(async () => { d.links = (await api('DELETE', '/api/client-links/' + l.id)).links; drawLinks(); }) }, icon('trash', 18)))))) : h('div', { class: 'empty' }, 'No links yet.'),
      h('div', { style: 'display:grid;gap:8px;padding-top:14px;max-width:620px' }, title, url, note, h('div', null, h('button', { class: 'btn ghost', type: 'button', onclick: () => run(async () => { d.links = (await api('POST', '/api/clients/' + id + '/links', { title: title.value, url: url.value, note: note.value })).links; drawLinks(); }) }, icon('plus', 16), 'Add link')))));
  }

  /* ----- details ----- */
  /* ----- how the client's portal looks: their logo and colour (this client), and the video and contact links (every client) ----- */
  async function shrinkLogo(file) {
    const bmp = await createImageBitmap(file);
    for (const max of [440, 320, 220]) {
      const k = Math.min(1, max / Math.max(bmp.width, bmp.height));
      const cv = document.createElement('canvas'); cv.width = Math.max(1, Math.round(bmp.width * k)); cv.height = Math.max(1, Math.round(bmp.height * k));
      cv.getContext('2d').drawImage(bmp, 0, 0, cv.width, cv.height);
      for (const [type, q] of [['image/png'], ['image/webp', 0.9]]) { const url = cv.toDataURL(type, q); if (url.startsWith('data:' + type) && url.length < 150000) return url; }
    }
    throw new Error('That image is too detailed. Try a simpler logo file.');
  }
  function drawLook() {
    const c = d.client, ps = d.portal_settings || { explainer: null, contact: {} };
    const colour = h('input', { type: 'color', id: 'brand-color', value: c.brand_color || '#2d5b75', 'aria-label': 'Portal colour', style: 'width:56px;height:44px;padding:2px;border:1px solid var(--rule-strong);border-radius:10px;background:#fff' });
    const file = h('input', { type: 'file', id: 'logo-file', accept: 'image/png,image/jpeg,image/webp', 'aria-label': 'Logo file', hidden: true, onchange: () => run(async () => {
      const f = file.files[0]; if (!f) return;
      d.client = (await api('PATCH', '/api/clients/' + id, { logo_url: await shrinkLogo(f) })).client; drawLook(); toast('Logo saved');
    }) });
    const ex = h('input', { class: 'input', id: 'pp-explainer', inputmode: 'url', autocapitalize: 'none', placeholder: 'YouTube link, empty for no video', value: ps.explainer ? ps.explainer.url : '' });
    const exTitle = h('input', { class: 'input', id: 'pp-explainer-title', maxlength: '120', placeholder: 'Video title, for example: How your project page works', value: ps.explainer ? ps.explainer.title : '' });
    const wa = h('input', { class: 'input', id: 'pp-whatsapp', inputmode: 'tel', placeholder: 'WhatsApp number with country code, like 27821234567', value: (ps.contact || {}).whatsapp || '' });
    const ig = h('input', { class: 'input', id: 'pp-instagram', autocapitalize: 'none', placeholder: 'Instagram name, like sitesbynjabulo', value: (ps.contact || {}).instagram || '' });
    lookBox.replaceChildren(sec('Portal look', 'What the client sees',
      h('p', { class: 'hint', style: 'padding-top:10px' }, 'Their logo shows top left and their colour is the one accent. Use a logo with a clear or white background. Leave it out and the portal shows their first letter and name.'),
      h('div', { style: 'display:flex;align-items:center;gap:14px;flex-wrap:wrap;padding-top:12px' },
        c.logo_url ? h('img', { src: c.logo_url, alt: 'Current logo', style: 'height:44px;max-width:160px;object-fit:contain;background:#fff;border:1px solid var(--rule);border-radius:8px;padding:4px' }) : h('span', { class: 'muted' }, 'No logo yet'),
        file, h('button', { class: 'btn ghost sm', type: 'button', id: 'logo-pick', onclick: () => file.click() }, icon('plus', 16), c.logo_url ? 'Change logo' : 'Add logo'),
        c.logo_url ? h('button', { class: 'btn ghost sm', type: 'button', id: 'logo-clear', onclick: () => run(async () => { d.client = (await api('PATCH', '/api/clients/' + id, { logo_url: '' })).client; drawLook(); toast('Logo removed'); }) }, 'Remove logo') : null),
      h('div', { style: 'display:flex;align-items:center;gap:12px;padding-top:14px' }, h('label', { for: 'brand-color', style: 'font-weight:600' }, 'Portal colour'), colour,
        h('button', { class: 'btn ghost sm', type: 'button', id: 'brand-save', onclick: () => run(async () => { d.client = (await api('PATCH', '/api/clients/' + id, { brand_color: colour.value })).client; toast('Colour saved'); }) }, 'Save colour'),
        c.brand_color ? h('button', { class: 'btn ghost sm', type: 'button', onclick: () => run(async () => { d.client = (await api('PATCH', '/api/clients/' + id, { brand_color: '' })).client; drawLook(); toast('Back to the default colour'); }) }, 'Use the default') : null),
      h('details', { class: 'fold', style: 'margin-top:18px' }, h('summary', null, 'Same for every client: the intro video and how they reach you', icon('chevR', 16)), h('div', { class: 'fold-body', style: 'display:grid;gap:10px;max-width:620px' },
        h('p', { class: 'hint' }, 'The video shows on every client Home page. Leave the link empty to hide it. The contact buttons open WhatsApp and Instagram, which is how clients reach you now. There is no Messages tab.'),
        ex, exTitle, wa, ig,
        h('div', null, h('button', { class: 'btn', type: 'button', id: 'pp-save', onclick: () => run(async () => {
          d.portal_settings = (await api('PUT', '/api/portal-settings', { explainer_url: ex.value, explainer_title: exTitle.value, whatsapp: wa.value, instagram: ig.value })).portal_settings; drawLook(); toast('Saved');
        }) }, 'Save'))))));
  }
  function drawDetails() {
    const c = d.client;
    const f = {};
    const mk = (k, label, attrs, hint) => { const el = h(attrs && attrs.tag ? attrs.tag : 'input', { class: 'input', id: 'cd-' + k, autocomplete: 'off', ...(attrs || {}), tag: undefined }); el.value = c[k] == null ? '' : c[k]; f[k] = el; return fld(label, el, hint, 'cd-' + k); };
    detailsBox.replaceChildren(sec('Details', 'Only you see this section', h('div', { style: 'display:grid;gap:14px;padding-top:16px;max-width:620px' },
      h('div', { class: 'grid2' }, mk('name', 'Client name'), mk('business_name', 'Business name')), mk('email', 'Email', { type: 'email' }, 'They sign in with this.'),
      h('div', { class: 'grid2' }, mk('phone', 'Phone', { type: 'tel' }), mk('website', 'Website')),
      h('div', { class: 'grid2' }, mk('package', 'Package'), mk('price', 'Price (USD)', { type: 'number', min: '0', step: '1' }, 'Never shown to the client.')),
      mk('start_date', 'Start date', { type: 'date' }), mk('notes', 'Private notes', { tag: 'textarea', rows: 4 }, 'Only you see these.'),
      h('div', null, h('button', { class: 'btn', type: 'button', onclick: () => run(async () => { const body = {}; for (const k of Object.keys(f)) body[k] = f[k].value; d.client = (await api('PATCH', '/api/clients/' + id, body)).client; drawHeader(); toast('Saved'); }) }, 'Save details')))));
  }

  /* the agreement and deposit section loads itself. When it changes something that shows up in the to-dos (sending or voiding adds or removes "Sign your agreement"), the to-dos are fetched again. */
  const drawContract = () => mountContract(contractBox, id, { sec, run }, async () => { try { const fresh = await api('GET', '/api/clients/' + id); d.tasks = fresh.tasks; drawTodos(); } catch (e) { /* the next reload shows it */ } });
  function drawAll() { drawHeader(); drawProject(); drawTodos(); drawGuides(); drawLook(); drawForm(); drawContract().catch((e) => contractBox.replaceChildren(h('div', { class: 'banner danger' }, icon('alert'), h('div', null, 'Could not load the agreement. ' + e.message)))); drawMessages(); drawUpdates(); drawLinks(); drawDetails(); }
  drawAll();
  document.title = d.client.business_name + ' · Lead Tracker';
}
