/* The setup guides in the client portal: the "What you need to do" list on the home page, and one screen per guide.
   Phone first: one column, tap targets of 44px or more, one action per step. The words live in guides.js.
   The server decides what this client may see (data.guides holds only the guides switched on for them). */
import { h, icon, api, toast } from './ui.js';
import { copyText } from './onboarding.js';
import './guides.js';
const G = window.Guides;

/* **bold** and {email} in a line of guide text -> safe elements */
function rich(line) {
  const t = G.T(line);
  return t.split('**').map((part, i) => (i % 2 ? h('strong', null, part) : part)).filter((p) => p !== '');
}
const dirsOn = (data) => data.guides.filter((g) => G.isDirectory(g.key));
const stateOf = (data, key) => data.guides.find((g) => g.key === key);
const guidesOn = (data) => G.GUIDES.filter((g) => stateOf(data, g.key));
const minutesFor = (data, g) => G.minutesOf(g, dirsOn(data));
const requiredDirs = (data) => dirsOn(data).filter((d) => !G.isOptional(d.key));

export const hasGuides = (data) => guidesOn(data).length > 0;

/* One summary for the Start here panel on the home page: how many guides, how many are done, and the time for all of them. null when this client has none. */
export function guidesStatus(data) {
  const list = guidesOn(data);
  if (!list.length) return null;
  return { count: list.length, done: list.filter((g) => stateOf(data, g.key).done).length, time: G.fmtMinutes(list.reduce((n, g) => n + minutesFor(data, g), 0)) };
}

/* ---------- home page: "What you need to do" ---------- */
export function guidesSection(data, open, section) {
  const list = guidesOn(data);
  if (!list.length) return null;
  const done = list.filter((g) => stateOf(data, g.key).done).length;
  const total = list.reduce((n, g) => n + minutesFor(data, g), 0);
  return section('guides', 'What you need to do', G.fmtMinutes(total),
    h('p', { class: 'g-lead' }, 'This is everything we need to get you started. No call needed, the guides show you each step.'),
    h('p', { class: 'hint', id: 'guides-progress' }, done + ' of ' + list.length + ' done'),
    h('ul', { class: 'g-list' }, ...list.map((g) => {
      const on = stateOf(data, g.key).done;
      const ds = requiredDirs(data), dd = ds.filter((d) => d.done).length;
      return h('li', null, h('button', { class: 'g-row' + (on ? ' done' : ''), type: 'button', 'data-guide': g.key, onclick: () => open(g.key) },
        h('span', { class: 'todo-mark' + (on ? ' on' : ''), 'aria-hidden': 'true' }, on ? icon('check', 18) : null),
        h('span', { class: 'g-row-text' }, h('strong', null, g.title), h('span', { class: 'meta' }, g.short),
          h('span', { class: 'g-time' }, G.fmtMinutes(minutesFor(data, g)).replace('About ', '') + (g.directories && ds.length ? ' · ' + dd + ' of ' + ds.length + ' directories' : '') + (on ? ' · Done' : ''))),
        icon('chevR', 18)));
    })));
}

/* ---------- one guide ---------- */
function videoBlock(data, key) {
  const v = (data.guide_videos || {})[key];
  const id = v && G.youtubeId(v.url);
  if (!id) return null;
  const title = v.title || 'Watch the video';
  const wrap = h('div', { class: 'g-video', id: 'guide-video' });
  const play = h('button', { class: 'g-video-play', type: 'button', 'aria-label': 'Play the video: ' + title, onclick: () => {
    wrap.replaceChildren(h('iframe', { class: 'g-video-frame', src: 'https://www.youtube-nocookie.com/embed/' + id + '?autoplay=1&rel=0', title, allow: 'autoplay; encrypted-media; picture-in-picture; fullscreen', allowfullscreen: true, referrerpolicy: 'strict-origin-when-cross-origin' }));
  } }, h('span', { class: 'g-play-icon', 'aria-hidden': 'true' }, icon('film', 28)), h('span', null, title), h('span', { class: 'meta' }, 'Tap to watch. It plays here.'));
  wrap.append(play, h('a', { class: 'g-link', href: 'https://www.youtube.com/watch?v=' + id, target: '_blank', rel: 'noopener noreferrer' }, 'Open on YouTube'));
  return wrap;
}

function stepList(steps, ctx) {
  return h('ol', { class: 'g-steps' }, ...steps.map((s) => h('li', null,
    h('div', { class: 'g-step-text' }, rich(s.t)),
    s.copy ? h('button', { class: 'btn ghost g-btn', type: 'button', onclick: async () => toast((await copyText(G.AGENCY_EMAIL)) ? 'Email copied' : 'Could not copy. Select it and copy by hand.', {}) }, icon('link', 16), 'Copy the email') : null,
    s.link ? h('a', { class: 'btn ghost g-btn', href: s.link.href, target: '_blank', rel: 'noopener noreferrer' }, s.link.label, icon('chevR', 16)) : null,
    s.message ? h('button', { class: 'btn ghost g-btn', type: 'button', onclick: () => ctx.write(s.message) }, 'Copy the message') : null)));
}
const bullets = (items) => h('ul', { class: 'g-bullets' }, ...items.map((b) => h('li', null, rich(b))));

function sectionBlock(s, ctx) {
  return h('section', { class: 'g-sec' }, h('h2', null, s.h), s.lead ? h('p', { class: 'g-p' }, rich(s.lead)) : null,
    s.bullets ? bullets(s.bullets) : null, s.steps ? stepList(s.steps, ctx) : null,
    s.options ? h('div', { class: 'g-options' }, ...s.options.map((o) => h('div', { class: 'g-option' }, h('h3', null, o.h), o.lead ? h('p', { class: 'g-p' }, rich(o.lead)) : null, stepList(o.steps, ctx)))) : null);
}

function directoryBlock(d, st, ctx) {
  const on = !!st.done;
  const tick = h('button', { class: 'g-tick' + (on ? ' on' : ''), type: 'button', 'aria-pressed': String(on), 'data-dir': d.key, onclick: () => ctx.tick(d.key, !on) },
    h('span', { class: 'todo-mark' + (on ? ' on' : ''), 'aria-hidden': 'true' }, on ? icon('check', 18) : null), on ? 'Done. Tap to undo' : 'I did this one');
  return h('details', { class: 'g-dir' + (on ? ' done' : ''), id: 'dir-' + d.key, open: ctx.openDir === d.key },
    h('summary', null, h('span', { class: 'todo-mark' + (on ? ' on' : ''), 'aria-hidden': 'true' }, on ? icon('check', 18) : null),
      h('span', { class: 'g-dir-name' }, d.name, d.optional ? h('span', { class: 'chip flat', style: 'margin-left:8px' }, 'Bonus') : null), icon('chevR', 16)),
    h('div', { class: 'g-dir-body' }, h('p', { class: 'g-p' }, d.why),
      h('a', { class: 'btn ghost g-btn', href: d.link.href, target: '_blank', rel: 'noopener noreferrer' }, d.link.label, icon('chevR', 16)),
      h('h3', null, 'Make or claim your listing'), h('ol', { class: 'g-steps' }, ...d.steps.map((t) => h('li', null, h('div', { class: 'g-step-text' }, rich(t))))),
      h('h3', null, 'Add us'), h('p', { class: 'g-p g-access' + (d.kind === 'shared' ? ' shared' : '') }, d.kind === 'shared' ? h('strong', null, 'No add-user option here. ') : d.kind === 'self' ? h('strong', null, 'Nothing to send us. ') : null, rich(d.access.text)),
      d.kind !== 'shared' && d.kind !== 'self' ? h('button', { class: 'btn ghost g-btn', type: 'button', onclick: async () => toast((await copyText(G.AGENCY_EMAIL)) ? 'Email copied' : 'Could not copy. Select it and copy by hand.', {}) }, icon('link', 16), 'Copy the email') : null,
      tick));
}

/* ctx: { key, back, stuck, write, rerender(data) } */
export function renderGuideScreen(host, data, ctx) {
  const guide = G.GUIDES.find((g) => g.key === ctx.key);
  const st = guide && stateOf(data, ctx.key);
  if (!guide || !st) { host.replaceChildren(h('p', null, h('button', { class: 'btn ghost g-back', type: 'button', onclick: ctx.back }, icon('chevL', 16), 'Back to my project')), h('p', null, 'This guide is not on your list.')); return; }
  const dirs = dirsOn(data), req = requiredDirs(data);
  const reqDone = req.filter((d) => d.done).length, left = req.length - reqDone;
  const setDone = async (key, done) => {
    try { const r = await api('POST', '/api/portal/guides/' + key, { done }); data.guides = r.guides; data.tasks = r.tasks; ctx.rerender(key); } catch (e) { toast(e.message, { error: true }); }
  };
  const ctx2 = { ...ctx, tick: setDone };
  const body = [
    h('p', null, h('button', { class: 'btn ghost g-back', type: 'button', id: 'guide-back', onclick: ctx.back }, icon('chevL', 16), 'Back to my project')),
    h('h1', { class: 'g-title' }, guide.title),
    h('div', { class: 'g-meta' }, h('span', { class: 'chip flat' }, G.fmtMinutes(minutesFor(data, guide))), st.done ? h('span', { class: 'chip ok' }, 'Done') : null),
    videoBlock(data, guide.key),
    ...guide.intro.map((p) => h('p', { class: 'g-p' }, rich(p))),
    guide.before && guide.before.length ? h('div', { class: 'g-need' }, h('strong', null, 'You will need'), bullets(guide.before)) : null,
    guide.rule ? h('div', { class: 'g-rule', id: 'guide-rule' }, h('h2', null, guide.rule.h), h('p', { class: 'g-p' }, rich(guide.rule.lead)), bullets(guide.rule.bullets)) : null,
    ...(guide.sections || []).map((s) => sectionBlock(s, ctx2)),
  ];
  if (guide.directories) {
    const main = dirs.filter((d) => !G.isOptional(d.key)), bonus = dirs.filter((d) => G.isOptional(d.key));
    const info = (k) => G.DIRECTORIES.find((d) => d.key === k);
    body.push(h('section', { class: 'g-sec' }, h('h2', null, 'Your directories'),
      h('p', { class: 'g-progress', id: 'dir-progress' }, reqDone + ' of ' + req.length + ' done'),
      h('div', { class: 'bar done thin', 'aria-hidden': 'true' }, h('i', { style: 'width:' + (req.length ? Math.round((reqDone / req.length) * 100) : 100) + '%' })),
      h('div', { class: 'g-dirs' }, ...main.map((d) => directoryBlock(info(d.key), d, ctx2))),
      bonus.length ? h('h3', { class: 'g-bonus' }, 'Bonus, only if you want it') : null,
      bonus.length ? h('div', { class: 'g-dirs' }, ...bonus.map((d) => directoryBlock(info(d.key), d, ctx2))) : null));
  }
  if (guide.after) body.push(h('p', { class: 'g-p g-after' }, rich(guide.after)));
  if (guide.skip) body.push(h('p', { class: 'g-p g-skip' }, rich(guide.skip)));
  const blocked = !!guide.directories && left > 0 && !st.done;
  body.push(h('div', { class: 'g-done' },
    h('button', { class: 'btn lampbtn g-donebtn', type: 'button', id: 'guide-done', 'aria-pressed': String(st.done), disabled: blocked, onclick: () => setDone(guide.key, !st.done) }, st.done ? icon('check', 20) : null, st.done ? 'Done. Tap to undo' : 'Done'),
    blocked ? h('p', { class: 'hint', id: 'guide-done-hint' }, 'Tick every directory first. ' + left + ' to go.') : null,
    h('p', { class: 'g-stuck' }, h('strong', null, 'Stuck? '), h('button', { class: 'btn ghost g-btn', type: 'button', id: 'guide-stuck', onclick: () => ctx.stuck(guide) }, 'Message us'),
      h('span', { class: 'meta' }, 'We answer on WhatsApp or Instagram. Never send a password there.'))));
  host.replaceChildren(...body.filter(Boolean));
}
