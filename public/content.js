/* The Content page: one post a day until 31 December 2026. It opens on today. Saturday and Sunday are content days with a small checklist,
   weekdays are posting only. A post moves along Idea, Script, Filmed, Edited, Posted with one tap. */
import { h, append, Lib, icon, api, toast, fmtDay, myDay, dialog, head, confirmDialog } from './ui.js';

const plural = (n, w) => n + ' ' + w + (n === 1 ? '' : 's');
const WHEN = (D, day) => (day === D.today ? 'Today' : day === Lib.addDaysKey(D.today, 1) ? 'Tomorrow' : day === Lib.addDaysKey(D.today, -1) ? 'Yesterday' : '');

export async function renderContent(view) {
  let D = null;
  const open = { all: false, posted: false, set: null };
  const stats = h('div', { class: 'ct-stats', id: 'ct-stats' });
  const body = h('div', { id: 'ct-body' });
  view.append(h('div', { class: 'page-head' }, h('div', null, h('h1', null, 'Content'), stats)), body);

  async function load() {
    try { D = await api('GET', '/api/content'); } catch (e) { toast(e.message, { error: true }); return; }
    draw();
  }
  /* one call to the server: the answer carries the whole picture, so the page redraws from it */
  async function call(method, url, payload) {
    try { const r = await api(method, url, payload); if (r.overview) { D = r.overview; draw(); } return r; } catch (e) { toast(e.message, { error: true }); return null; }
  }

  /* ---------- the one tap ---------- */
  async function move(p, dir) {
    const r = await call('PATCH', '/api/content/posts/' + p.id, { move: dir });
    if (!r) return;
    toast((dir === 'next' ? 'Moved to ' : 'Back to ') + r.post.status_label, { action: { label: 'Undo', run: () => move(r.post, dir === 'next' ? 'back' : 'next') } });
  }
  /* a tap goes one step on, a long press goes one step back */
  function nextBtn(p) {
    if (p.status === 'posted') return h('span', { class: 'chip ok' }, 'Posted');
    const b = h('button', { class: 'btn ct-btn' + (p.status === 'edited' ? '' : ' ghost'), type: 'button', dataset: { act: 'next', id: String(p.id) } }, p.next_label);
    let timer = null, fired = false;
    b.addEventListener('pointerdown', () => { fired = false; clearTimeout(timer); timer = setTimeout(() => { fired = true; if (p.can_back) move(p, 'back'); }, 700); });
    ['pointerup', 'pointerleave', 'pointercancel'].forEach((ev) => b.addEventListener(ev, () => clearTimeout(timer)));
    b.addEventListener('contextmenu', (e) => e.preventDefault());
    b.addEventListener('click', () => { if (fired) { fired = false; return; } move(p, 'next'); });
    return b;
  }

  /* ---------- small pieces ---------- */
  const tick = (label, on, onclick, data) => h('button', { class: 'ct-tick', type: 'button', 'aria-pressed': String(!!on), dataset: data || {}, onclick }, on ? icon('check', 16) : null, label);
  function platformTicks(p) {
    return h('div', { class: 'ct-ticks', role: 'group', 'aria-label': 'Posted on' }, ...D.platforms.map((name) => {
      const on = p.platforms.includes(name);
      return tick(name, on, () => call('PATCH', '/api/content/posts/' + p.id, { platforms: on ? p.platforms.filter((x) => x !== name) : [...p.platforms, name] }), { platform: name });
    }));
  }
  const setStep = (day, step, done) => call('PUT', '/api/content/steps', { day, step, done });
  function stepTicks(d) {
    return h('div', { class: 'ct-ticks', role: 'group', 'aria-label': 'Steps for ' + fmtDay(d.day) }, ...d.steps.map((s) => tick(s.label, s.done, () => setStep(d.day, s.key, !s.done), { step: s.key })));
  }
  const statusChip = (p) => (p.status === 'posted' ? null : h('span', { class: 'chip flat', dataset: { status: p.status } }, p.status_label));

  /* one post inside a row: its name (tap to edit), the status, the one tap, the platform ticks once it is posted (the Today card always has them) */
  function postBlock(p) {
    return h('div', { class: 'ct-post' + (p.position > 0 ? ' ct-extra' : ''), dataset: { post: String(p.id) } },
      h('button', { class: 'ct-name', type: 'button', 'aria-label': 'Edit: ' + p.title, onclick: () => openPostDialog({ post: p }) }, p.title, p.hook ? h('span', { class: 'ct-hook' }, p.hook) : null),
      p.link ? h('div', { class: 'ct-link' }, 'Video: ' + p.link) : null,
      h('div', { class: 'ct-line' }, statusChip(p), nextBtn(p)),
      p.status === 'posted' ? platformTicks(p) : null);
  }
  function dayRow(d) {
    const when = WHEN(D, d.day);
    return h('li', { class: 'ct-row' + (d.is_today ? ' is-today' : ''), dataset: { day: d.day } },
      h('div', { class: 'ct-day' }, fmtDay(d.day), when ? h('span', { class: 'muted' }, when) : null, d.content_day ? h('span', { class: 'chip flat' }, 'Content day') : null),
      d.content_day ? stepTicks(d) : null,
      d.posts.length ? d.posts.map(postBlock) : h('button', { class: 'ct-name is-empty', type: 'button', dataset: { act: 'add-topic' }, onclick: () => openPostDialog({ day: d.day }) }, 'No topic yet. Tap to add one.'));
  }

  /* ---------- today ---------- */
  function todaySection() {
    const sec = h('section', { class: 'section', id: 'ct-today' }, h('div', { class: 'sec-head' }, h('h2', null, 'Today'), h('span', { class: 'count' }, fmtDay(D.today))));
    const d = D.days.find((x) => x.is_today);
    if (!d) { sec.append(h('div', { class: 'empty' }, D.today < D.start ? 'The plan starts on 3 Dec.' : 'The plan ended on 31 Dec. Well done.')); return sec; }
    if (d.content_day) {
      sec.append(h('div', { class: 'ct-box', id: 'ct-contentday' }, h('h3', null, 'Content day'),
        h('p', { class: 'hint' }, d.weekday === 6 ? 'Saturday: script and film.' : 'Sunday: script, film and edit.'),
        h('ul', { class: 'ct-steps' }, ...d.steps.map((s) => h('li', null, h('label', { class: 'check' },
          h('input', { type: 'checkbox', checked: s.done, dataset: { step: s.key }, onchange: (e) => setStep(d.day, s.key, e.target.checked) }), s.label))))));
    }
    const main = d.posts[0];
    const card = h('div', { class: 'ct-card', id: 'ct-card' }, h('h3', null, "Today's post"));
    if (!main) {
      const input = h('input', { class: 'input', id: 'ct-today-title', maxlength: '200', autocomplete: 'off', placeholder: 'One line: what is today\'s post about?', 'aria-label': 'Topic for today' });
      card.append(h('p', { class: 'ct-hook' }, 'Today has no topic yet. Type one line.'),
        h('form', { class: 'ct-line', style: 'flex-wrap:nowrap', onsubmit: async (e) => {
          e.preventDefault();
          if (!input.value.trim()) { input.focus(); return; }
          await call('POST', '/api/content/posts', { day: d.day, title: input.value });
        } }, input, h('button', { class: 'btn ct-btn', type: 'submit', id: 'ct-today-save' }, 'Save')));
    } else {
      append(card, [h('p', { class: 'ct-title', id: 'ct-today-name' }, main.title), main.hook ? h('p', { class: 'ct-hook' }, main.hook) : null,
        main.link ? h('div', { class: 'ct-link' }, 'Video: ' + main.link) : null,
        h('div', { class: 'ct-line' }, statusChip(main), nextBtn(main), main.status === 'posted' ? h('span', { class: 'muted' }, 'Done for today.') : null,
          h('button', { class: 'btn ghost ct-btn', type: 'button', onclick: () => openPostDialog({ post: main }) }, icon('edit', 18), 'Edit')),
        h('div', { class: 'field' }, h('span', { class: 'label' }, 'Posted on'), platformTicks(main)),
        ...d.posts.slice(1).map(postBlock)]);
    }
    card.append(h('div', null, h('button', { class: 'btn ghost ct-btn', type: 'button', id: 'ct-add-today', onclick: () => openPostDialog({ day: d.day, extra: !!main }) }, icon('plus', 18), main ? 'Add another post for today' : 'Add a post')));
    sec.append(card);
    return sec;
  }

  /* ---------- the lists ---------- */
  function fold(id, title, count, kids, key, force) {
    const det = h('details', { class: 'fold', id, ontoggle: () => { open[key] = det.open; } }, h('summary', null, h('span', null, title), h('span', { class: 'count mono' }, count)), h('div', { class: 'fold-body ct-fold-list' }, kids));
    det.open = force != null ? force : !!open[key];
    return det;
  }
  function nextSection() {
    const last = Lib.addDaysKey(D.today, 7);
    const days = D.days.filter((d) => d.day > D.today && d.day <= last);
    return h('section', { class: 'section', id: 'ct-next' }, h('div', { class: 'sec-head' }, h('h2', null, 'Next 7 days'), h('span', { class: 'count' }, days.length)),
      h('div', { style: 'padding:12px 0 0' }, h('button', { class: 'btn ghost ct-btn', type: 'button', id: 'ct-add', onclick: () => openPostDialog({ day: D.in_plan ? D.today : D.start, extra: true }) }, icon('plus', 18), 'Add a post')),
      days.length ? h('ul', { class: 'ct-list' }, ...days.map(dayRow)) : h('div', { class: 'empty' }, 'No more days in the plan.'));
  }
  function settingsFold(noPosts) {
    const input = h('input', { class: 'input', id: 'ct-platforms', value: D.platforms.join(', '), autocomplete: 'off', 'aria-label': 'Platforms, separated by commas' });
    const body2 = h('div', { class: 'ct-set' },
      h('div', { class: 'field' }, h('label', { for: 'ct-platforms' }, 'Platforms you post to'), input, h('p', { class: 'hint' }, 'Separate them with commas. Each post gets one tick for every platform.')),
      h('div', null, h('button', { class: 'btn ct-btn', type: 'button', id: 'ct-save-platforms', onclick: async () => {
        const r = await call('PUT', '/api/content/platforms', { platforms: input.value.split(',') });
        if (r) toast('Saved');
      } }, 'Save platforms')),
      h('div', { class: 'field' }, h('span', { class: 'label' }, 'Your finished videos'),
        h('p', { class: 'hint' }, 'Puts ' + D.finished_videos + ' finished videos on the next free days, starting tomorrow, as Edited. A day that already has a topic stays as it is.'),
        h('div', null, h('button', { class: 'btn ghost ct-btn', type: 'button', id: 'ct-seed', onclick: async () => {
          const r = await call('POST', '/api/content/seed', {});
          if (!r) return;
          toast(r.added.length ? 'Added ' + plural(r.added.length, 'video') + ' to the plan' : 'Nothing to add. Your finished videos are already in the plan.');
        } }, 'Fill the plan with my finished videos'))));
    const det = h('details', { class: 'fold', id: 'ct-settings', ontoggle: () => { open.set = det.open; } }, h('summary', null, h('span', null, 'Settings')), h('div', { class: 'fold-body' }, body2));
    det.open = open.set == null ? noPosts : open.set;
    return det;
  }

  /* ---------- the page ---------- */
  function draw() {
    const all = D.days.flatMap((d) => d.posts);
    const posted = all.filter((p) => p.status === 'posted').sort((a, b) => (a.day < b.day ? 1 : a.day > b.day ? -1 : 0));
    stats.replaceChildren(
      h('span', { id: 'ct-posted' }, 'Posted ', h('strong', null, String(D.posted_days)), ' of ' + D.total_days + ' days '),
      h('span', { id: 'ct-streak' }, 'Streak: ', h('strong', null, plural(D.streak, 'day')), ' '),
      D.ready.of ? h('span', { id: 'ct-ready' }, 'Ready for next week: ', h('strong', null, D.ready.done + ' of ' + D.ready.of), ' edited') : null);
    body.replaceChildren(
      todaySection(),
      nextSection(),
      h('section', { class: 'section' },
        fold('ct-all', 'All days to 31 Dec', D.total_days, h('ul', { class: 'ct-list' }, ...D.days.map(dayRow)), 'all'),
        fold('ct-posted-fold', 'Posted', posted.length, posted.length ? h('ul', { class: 'ct-list' }, ...posted.map((p) => h('li', { class: 'ct-row' }, h('div', { class: 'ct-day' }, fmtDay(p.day)), postBlock(p)))) : h('p', { class: 'muted' }, 'Nothing posted yet.'), 'posted'),
        settingsFold(all.length === 0)));
  }

  /* ---------- add or edit one post ---------- */
  function openPostDialog({ post, day, extra }) {
    return dialog((root, close) => {
      const dayVal = post ? post.day : day || D.today;
      const sel = h('select', { class: 'input', id: 'ct-d-day', 'aria-label': 'Day' }, ...D.days.map((d) => h('option', { value: d.day }, fmtDay(d.day) + (d.day === D.today ? ' (today)' : ''))));
      sel.value = dayVal;
      const title = h('input', { class: 'input', id: 'ct-d-title', maxlength: '200', autocomplete: 'off', value: post ? post.title : '', placeholder: 'What is the post about?' });
      const hook = h('input', { class: 'input', id: 'ct-d-hook', maxlength: '300', autocomplete: 'off', value: post && post.hook ? post.hook : '', placeholder: 'The first line you say (optional)' });
      const link = h('input', { class: 'input', id: 'ct-d-link', maxlength: '500', autocomplete: 'off', value: post && post.link ? post.link : '', placeholder: 'Link or file name (optional)' });
      const err = h('div', { class: 'err', role: 'alert' });
      const save = h('button', { class: 'btn ct-btn', type: 'submit', id: 'ct-d-save' }, post ? 'Save' : 'Add the post');
      const form = h('form', { onsubmit: async (e) => {
        e.preventDefault(); err.textContent = '';
        if (!title.value.trim()) { err.textContent = 'Type what the post is about.'; title.focus(); return; }
        save.setAttribute('disabled', '');
        const payload = { title: title.value, hook: hook.value, link: link.value };
        let r;
        try {
          r = post ? await api('PATCH', '/api/content/posts/' + post.id, { ...payload, day: sel.value }) : await api('POST', '/api/content/posts', { ...payload, day: sel.value });
        } catch (ex) { err.textContent = ex.message; save.removeAttribute('disabled'); return; }
        D = r.overview; draw(); close('ok');
      } },
      h('div', { class: 'field' }, h('label', { for: 'ct-d-day' }, 'Day'), sel),
      h('div', { class: 'field' }, h('label', { for: 'ct-d-title' }, 'Topic'), title),
      h('div', { class: 'field' }, h('label', { for: 'ct-d-hook' }, 'Hook'), hook),
      h('div', { class: 'field' }, h('label', { for: 'ct-d-link' }, 'Finished video (link or file name)'), link),
      post ? h('p', { class: 'hint' }, 'Step now: ' + post.status_label + '.') : null,
      err,
      h('div', { class: 'dlg-foot' },
        post && post.can_back ? h('button', { class: 'btn ghost ct-btn', type: 'button', id: 'ct-d-back', onclick: async () => { close(''); await move(post, 'back'); } }, icon('undo', 18), 'Go back one step') : null,
        post ? h('button', { class: 'btn danger ct-btn', type: 'button', id: 'ct-d-delete', onclick: async () => {
          if (!(await confirmDialog({ title: 'Delete this post?', message: post.title, confirmLabel: 'Delete', danger: true }))) return;
          close(''); await call('DELETE', '/api/content/posts/' + post.id);
        } }, 'Delete') : null,
        h('button', { class: 'btn ghost ct-btn', type: 'button', onclick: () => close('') }, 'Cancel'), save));
      root.append(head(post ? 'Edit the post' : extra ? 'Add a post' : 'Add a topic', close), form);
    }, { className: 'ct-dlg', noFocus: !!post });
  }

  await load();
  /* come back to the app on a new day and the page moves to the new today */
  const onShow = () => { if (!document.hidden && D && D.today !== myDay()) load(); };
  document.addEventListener('visibilitychange', onShow);
  return () => document.removeEventListener('visibilitychange', onShow);
}
