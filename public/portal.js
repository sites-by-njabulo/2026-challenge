/* The client portal: everything a client sees. Plain words, one column, phone first.
   The server only ever sends this client's own project (GET /api/portal), so nothing here can show anyone else's data. */
import { h, icon, api, toast, autoRefresh, fmtDay } from './ui.js';
import { renderFormEditor, renderAnswers } from './onboarding.js';
import './onboarding-form.js';
import './contract-text.js';
import { renderContractScreen, fmtSigned } from './contract-view.js';
import { guidesSection, guidesStatus, renderGuideScreen } from './guides-view.js';
const F = window.OnboardingForm;
const G = window.Guides; // the guide words, the agency email and the YouTube link check
const CT = window.ContractText; // CT.CONTRACT_AFTER_FORM decides the order of Step 1 and Step 2

/* The portal has its own look (portal.css, version 4: calm and Apple-like, the system font, a pale page, white rounded cards, a liquid glass tab bar).
   Each client gets a little of their own brand: their logo top left and their colour as the one accent. It is only loaded here, so the owner screens never change. */
function loadSkin() {
  if (!document.getElementById('portal-skin-css')) {
    const l = document.createElement('link'); l.id = 'portal-skin-css'; l.rel = 'stylesheet'; l.href = '/portal.css?v=4'; document.head.append(l);
  }
  document.body.classList.add('portal-on');
}
const DEFAULT_BRAND = '#2D5B75';
const brandOf = (c) => (c && /^#[0-9a-f]{6}$/i.test(c.brand_color || '') ? c.brand_color : DEFAULT_BRAND);
const SVG_NS = 'http://www.w3.org/2000/svg';
const tabIcon = (inner) => { const s = document.createElementNS(SVG_NS, 'svg'); s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('aria-hidden', 'true'); s.innerHTML = inner; return s; };
/* the glass tab bar at the bottom: [tab key, label, icon]. No Messages tab: clients talk to us on WhatsApp or Instagram, where they get a notification. */
const TABS = [
  ['home', 'Home', '<path d="M3 10.5 12 3l9 7.5V19a2 2 0 0 1-2 2h-4v-6H9v6H5a2 2 0 0 1-2-2z"/>'],
  ['project', 'Project', '<path d="M12.8 2.2a2 2 0 0 0-1.6 0L2.6 6.1a1 1 0 0 0 0 1.8l8.6 3.9a2 2 0 0 0 1.6 0l8.6-3.9a1 1 0 0 0 0-1.8z"/><path d="M2 12a1 1 0 0 0 .6.9l8.6 3.9a2 2 0 0 0 1.6 0l8.6-3.9A1 1 0 0 0 22 12"/><path d="M2 17a1 1 0 0 0 .6.9l8.6 3.9a2 2 0 0 0 1.6 0l8.6-3.9A1 1 0 0 0 22 17"/>'],
  ['todo', 'To-do', '<circle cx="12" cy="12" r="9.5"/><path d="m8.5 12.2 2.4 2.4 4.7-4.9"/>'],
  ['more', 'More', '<circle cx="5" cy="12" r="1.2"/><circle cx="12" cy="12" r="1.2"/><circle cx="19" cy="12" r="1.2"/>'],
];
/* which tab holds which part of the page */
const TAB_OF = { 'start-here': 'home', urgent: 'home', updates: 'home', explainer: 'home', project: 'project', timeline: 'project', ours: 'project', todo: 'todo', guides: 'todo', contact: 'more', links: 'more', answers: 'more', account: 'more' };
const TITLES = { project: 'Your project', todo: 'To-do', more: 'More' };
const tabFor = (id) => TAB_OF[id] || (String(id).startsWith('todo-') ? 'todo' : 'home');

const firstName = (n) => String(n || '').trim().split(/\s+/)[0] || 'there';
const fmtWhen = (iso) => { try { return new Date(iso).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }); } catch (e) { return ''; } };

/* ---------- invite link: choose a password ---------- */
export async function renderInvite(root, token, onDone) {
  loadSkin();
  const brand = h('div', { class: 'brand' }, h('span', { class: 'lamp on' }), 'Your project page');
  let who;
  try { who = await api('POST', '/api/invite/check', { token }); } catch (e) {
    root.replaceChildren(h('div', { class: 'portal-skin' }, h('div', { class: 'auth' }, h('div', { style: 'display:grid;gap:14px' }, brand, h('h1', { style: 'font-size:22px' }, 'This link cannot be used'),
      h('p', { class: 'muted' }, e.status === 429 ? e.message : 'It has expired or was already used. Ask us for a new link, or sign in if you already chose a password.'),
      h('div', null, h('a', { class: 'btn', href: '#/', onclick: () => { history.replaceState(null, '', location.pathname); onDone(); } }, 'Go to sign in'))))));
    return;
  }
  const pw = h('input', { class: 'input', id: 'pw', name: 'password', type: 'password', autocomplete: 'new-password', minlength: '8', required: true, autofocus: true, enterkeyhint: 'go' });
  const err = h('div', { class: 'err', role: 'alert' });
  const btn = h('button', { class: 'btn', type: 'submit' }, 'Create my password');
  root.replaceChildren(h('div', { class: 'portal-skin' }, h('div', { class: 'auth' }, h('form', { onsubmit: async (e) => {
    e.preventDefault(); err.textContent = ''; btn.setAttribute('disabled', '');
    try { await api('POST', '/api/invite/accept', { token, password: pw.value }); history.replaceState(null, '', location.pathname); onDone(); } catch (ex) { err.textContent = ex.message; btn.removeAttribute('disabled'); }
  } }, brand, h('h1', { style: 'font-size:22px' }, 'Welcome, ' + firstName(who.name)),
  h('p', { class: 'muted' }, 'Choose a password to open the project page for ' + who.business_name + '. You will use ' + who.email + ' and this password to sign in next time.'),
  h('input', { class: 'sr-only', type: 'text', name: 'username', autocomplete: 'username', value: who.email, tabindex: '-1', 'aria-hidden': 'true', readonly: true }),
  h('div', { class: 'field' }, h('label', { for: 'pw' }, 'Password (8 or more characters)'), pw),
  h('label', { class: 'check' }, h('input', { type: 'checkbox', onchange: (e) => { pw.type = e.target.checked ? 'text' : 'password'; } }), 'Show password'), err, btn))));
}

/* ---------- the portal ---------- */
/* The first default to-do in src/clients.js. It ticks itself when the form is sent, so the lists below skip it while the form step shows the same thing. */
const FORM_TASK_TITLE = 'Answer the business questions';
const DUE_SOON_DAYS = 3;
const pad2 = (n) => String(n).padStart(2, '0');
const dayKey = (d) => d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
const daysFromToday = (key) => Math.round((Date.parse(key + 'T00:00:00Z') - Date.parse(dayKey(new Date()) + 'T00:00:00Z')) / 86400000);
const dueWords = (key) => { const n = daysFromToday(key); return n < 0 ? 'Overdue. It was due ' + fmtDay(key) : n === 0 ? 'Due today' : n === 1 ? 'Due tomorrow' : 'Due ' + fmtDay(key); };
const reduceMotion = () => !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
/* the short welcome strip is dismissed once per client (by email, on this device) */
const welcomeKey = (email) => 'portal-welcome-seen:' + String(email || '').toLowerCase();
const welcomeSeen = (email) => { try { return localStorage.getItem(welcomeKey(email)) === '1'; } catch (e) { return false; } };
const welcomeRemember = (email) => { try { localStorage.setItem(welcomeKey(email), '1'); } catch (e) { /* private mode: it just shows again next visit */ } };
const STATE_WORDS = { todo: 'Not started', doing: 'In progress', done: 'Done' };
const STATE_CHIP = { todo: 'chip flat muted', doing: 'chip dup', done: 'chip ok' };

export async function renderPortal(root, ctx) {
  loadSkin();
  let data = await api('GET', '/api/portal');
  /* A client ALWAYS lands on the home page, after choosing a password and on every sign in. The form, the agreement and the guides open from here when they choose. */
  let view = 'home'; // 'home' | 'form' | 'answers' | 'contract' | 'guide'
  let tab = 'home'; // which tab of the home screen: home | project | todo | more
  let confirmMsg = null; // 'form' or 'sign': the thank you box on the home page after they send the answers or sign
  let stopForm = null, guideKey = null, openDir = null, welcomeGone = false;
  const shell = h('div', { class: 'portal' });
  const bar = h('nav', { class: 'p-tabbar', 'aria-label': 'Sections' }, h('span', { class: 'p-lens', 'aria-hidden': 'true' }),
    ...TABS.map(([k, label, svg]) => h('button', { class: 'p-tab', type: 'button', id: 'tab-' + k, 'data-tab': k, onclick: () => setTab(k) }, tabIcon(svg), h('span', null, label), h('span', { class: 'p-badge', hidden: true }))));
  root.replaceChildren(shell, bar);
  /* the client's own colour is the one accent on every screen, the bar included */
  const paintBrand = () => { const c = brandOf(data.client); for (const el of [shell, bar]) el.style.setProperty('--accent', c); };

  const run = async (fn) => { try { await fn(); } catch (e) { toast(e.message, { error: true }); } };
  const keepScroll = (fn) => { const y = window.scrollY; fn(); window.scrollTo(0, y); };
  const go = (v) => { if (v !== 'home') confirmMsg = null; view = v; draw(true); };
  const setTab = (k) => { if (tab === k && view === 'home') { window.scrollTo({ top: 0, behavior: reduceMotion() ? 'auto' : 'smooth' }); return; } tab = k; view = 'home'; draw(true); };
  /* scroll to a part of the home page and move the keyboard focus there */
  function jump(id) {
    if (view !== 'home' || tab !== tabFor(id)) { tab = tabFor(id); view = 'home'; draw(false); }
    const el = document.getElementById(id);
    if (!el) return;
    if (el.tagName === 'DETAILS') el.open = true;
    el.scrollIntoView({ behavior: reduceMotion() ? 'auto' : 'smooth', block: 'start' });
    if (!el.hasAttribute('tabindex')) el.setAttribute('tabindex', '-1');
    el.focus({ preventScroll: true });
  }

  /* ----- what the client has done so far ----- */
  const formState = () => (data.form.status === 'submitted' ? 'done' : Object.keys(data.form.answers || {}).length ? 'doing' : 'todo');
  const currentStage = () => data.stages.find((s) => s.status === 'current');
  const allStagesDone = () => data.stages.length > 0 && data.stages.every((s) => s.status === 'done');
  const stageName = () => (allStagesDone() ? 'All stages are done' : currentStage() ? currentStage().name : 'Getting started');
  const signWaiting = () => !!data.contract && data.contract.status === 'sent';
  const clientOpen = () => data.tasks.filter((t) => t.assignee === 'client' && !t.done);

  /* ----- pieces ----- */
  /* the client's logo top left. With no logo yet: a small tile with their first letter and the business name. */
  const header = () => {
    const c = data.client;
    const mono = (c.business_name || 'P').trim()[0].toUpperCase();
    return h('header', { class: 'p-head' }, c.logo_url
      ? h('img', { class: 'p-logo', src: c.logo_url, alt: c.business_name, decoding: 'async' })
      : h('div', { class: 'p-mono-wrap' }, h('span', { class: 'p-mono', 'aria-hidden': 'true' }, mono), h('span', { class: 'p-bizname' }, c.business_name)));
  };
  const section = (id, title, count, ...kids) => h('section', { class: 'section p-sec', id }, h('div', { class: 'sec-head' }, h('h2', null, title), count == null ? null : h('span', { class: 'count' }, count)), ...kids);
  const sub = (id, title, count, ...kids) => h('section', { class: 'p-subsec', id }, h('div', { class: 'sec-head' }, h('h3', null, title), count == null ? null : h('span', { class: 'count' }, count)), ...kids);
  const who = (owner) => h('span', { class: 'p-who ' + (owner === 'you' ? 'you' : 'us') }, owner === 'you' ? 'You' : 'Us');

  function hello() {
    const stages = data.stages, doneN = stages.filter((x) => x.status === 'done').length;
    return h('div', { class: 'p-welcome' }, h('h1', { class: 'p-title p-hello' }, 'Hello, ' + firstName(data.client.name)),
      h('p', { class: 'p-biz' }, 'Your project page for ' + data.client.business_name),
      h('div', { class: 'p-hero', id: 'project-at' },
        h('div', { class: 'p-label' }, 'Your project is at'),
        h('div', { class: 'p-stage' }, stageName()),
        stages.length ? h('div', { class: 'stage-dots', role: 'img', 'aria-label': doneN + ' of ' + stages.length + ' stages done' }, ...stages.map((x) => h('span', { class: x.status, title: x.name }))) : null));
  }
  /* The short explainer video, the same for every client. The owner pastes the YouTube link in the Clients settings; with no link, nothing shows. */
  function explainer() {
    const v = data.portal_settings && data.portal_settings.explainer;
    const id = v && G.youtubeId(v.url);
    if (!id) return null;
    const title = v.title || 'How this page works';
    const wrap = h('div', { class: 'p-video', id: 'explainer' });
    wrap.append(h('button', { class: 'p-video-play', type: 'button', 'aria-label': 'Play the video: ' + title, onclick: () => {
      wrap.classList.add('on');
      wrap.replaceChildren(h('iframe', { class: 'p-video-frame', src: 'https://www.youtube-nocookie.com/embed/' + id + '?autoplay=1&rel=0&playsinline=1', title, allow: 'autoplay; encrypted-media; picture-in-picture; fullscreen', allowfullscreen: true, referrerpolicy: 'strict-origin-when-cross-origin' }));
    } }, h('span', { class: 'p-play', 'aria-hidden': 'true' }, tabIcon('<path d="M8 5.5v13l11-6.5z" fill="currentColor" stroke="none"/>')),
      h('span', { class: 'p-video-text' }, h('strong', null, title), h('span', null, 'A short video. Watch it first.'))));
    return wrap;
  }
  /* How to reach us: WhatsApp and Instagram, because those ping the client's phone. Email is the fallback when neither is set. */
  const contactInfo = () => (data.portal_settings && data.portal_settings.contact) || { whatsapp: '', instagram: '', email: G.AGENCY_EMAIL };
  const hi = () => 'Hi, it is ' + firstName(data.client.name) + ' from ' + data.client.business_name + '. ';
  function contactLinks(text) {
    const c = contactInfo(), out = [];
    if (c.whatsapp) out.push({ key: 'whatsapp', label: 'WhatsApp', href: 'https://wa.me/' + c.whatsapp + '?text=' + encodeURIComponent(text || hi()) });
    if (c.instagram) out.push({ key: 'instagram', label: 'Instagram', href: 'https://ig.me/m/' + c.instagram });
    if (!out.length || c.email) out.push({ key: 'email', label: 'Email', href: 'mailto:' + (c.email || G.AGENCY_EMAIL) + '?subject=' + encodeURIComponent(data.client.business_name) + '&body=' + encodeURIComponent(text || hi()) });
    return out;
  }
  function contactCard(id) {
    return h('section', { class: 'p-contact', id: id || 'contact', 'aria-labelledby': (id || 'contact') + '-h' },
      h('h2', { id: (id || 'contact') + '-h' }, 'Need a hand?'),
      h('p', null, 'Message us. We answer on the app you pick, so you get a notification on your phone.'),
      h('div', { class: 'p-contact-btns' }, ...contactLinks().map((l) => h('a', { class: 'p-pill', 'data-contact': l.key, href: l.href, target: '_blank', rel: 'noopener noreferrer' }, l.label, icon('chevR', 16)))));
  }
  function welcomeStrip() {
    if (welcomeGone || welcomeSeen(data.client.email)) return null;
    return h('div', { class: 'p-tip', id: 'welcome-strip', role: 'note' }, h('p', null, 'This is your project page. Everything we do for you shows up here. Start with the steps below.'),
      h('button', { class: 'btn ghost sm', type: 'button', id: 'welcome-dismiss', onclick: () => { welcomeGone = true; welcomeRemember(data.client.email); keepScroll(draw); } }, 'Got it'));
  }
  /* The thank you box after the form is sent or the agreement is signed. The Start here panel under it has already updated. */
  function thanks() {
    if (!confirmMsg) return null;
    const cur = currentStage();
    const close = h('div', null, h('button', { class: 'btn ghost sm', type: 'button', id: 'thanks-close', onclick: () => { confirmMsg = null; keepScroll(draw); } }, 'Got it'));
    if (confirmMsg === 'sign') {
      return h('div', { class: 'callout', id: 'thanks-signed', role: 'status' }, h('h2', null, 'Thank you. Your agreement is signed'),
        h('p', null, 'We saved your signature with the date and time. You can read or download it any time under Start here.'),
        h('ol', { class: 'next-list' },
          formState() !== 'done' ? h('li', null, 'Answer your business questions. It takes about 15 minutes.') : null,
          data.guides.some((g) => !g.done) ? h('li', null, 'Do your setup guides, so we have what we need to start.') : null,
          h('li', null, 'When something is ready for you to look at, we post it under Updates and tell you on WhatsApp or Instagram.')), close);
    }
    return h('div', { class: 'callout', id: 'thanks', role: 'status' }, h('h2', null, 'Thank you. Here is what happens next'),
      h('ol', { class: 'next-list' },
        signWaiting() ? h('li', null, 'Read and sign your agreement. It is under Start here.') : null,
        h('li', null, 'We read your answers and plan your website.'),
        cur ? h('li', null, 'Your project is now in the ' + cur.name + ' stage. See the timeline below.') : null,
        h('li', null, 'When something is ready for you to look at, we post it under Updates and tell you on WhatsApp or Instagram.'),
        h('li', null, 'If you need to change an answer, message us on WhatsApp or Instagram. It is under More.')), close);
  }

  /* ----- START HERE ----- */
  function steps() {
    const f = formState(), k = data.contract, g = guidesStatus(data);
    const form = { key: 'form', title: 'Answer your business questions', state: f, time: 'About 15 minutes. You can stop and come back.',
      text: f === 'done' ? 'You sent your answers on ' + fmtWhen(data.form.submitted_at) + '.' : data.form.reopened_at ? 'We opened your answers again. Change what you need, then send them again.' : 'Tell us about your business so we can plan your website. Your answers save as you go.',
      btn: { id: 'start-form', label: f === 'done' ? 'Read my answers' : f === 'doing' ? 'Continue the questions' : 'Start the questions', run: () => go(f === 'done' ? 'answers' : 'form') } };
    const contract = k ? { key: 'contract', title: 'Read and sign your agreement', state: k.status === 'signed' ? 'done' : 'todo', time: 'About 3 minutes',
      text: k.status === 'signed' ? 'You signed on ' + fmtSigned(k.signed_at) + '.' : CT.CONTRACT_AFTER_FORM && f !== 'done' ? 'Your agreement is ready. You can read it now, and sign it whenever you are ready.' : 'Read your agreement, then sign it by typing your name.',
      btn: { id: 'open-contract', label: k.status === 'signed' ? 'Read or download' : 'Read and sign', run: () => go('contract') } } : null;
    const guides = g ? { key: 'guides', title: 'Do your setup guides', state: g.done === g.count ? 'done' : g.done ? 'doing' : 'todo', time: g.time + ' in total',
      text: g.done + ' of ' + g.count + ' guides done. No call needed. Each guide shows you the steps.',
      btn: { id: 'open-guides', label: g.done === g.count ? 'See the guides' : g.done ? 'Continue the guides' : 'Open the guides', run: () => jump('guides') } } : null;
    return (CT.CONTRACT_AFTER_FORM ? [form, contract, guides] : [contract, form, guides]).filter(Boolean);
  }
  function depositTick() {
    if (!data.deposit || !data.deposit.received) return null;
    return h('div', { class: 'p-deposit', id: 'deposit-tick' }, h('span', { class: 'todo-mark on', 'aria-hidden': 'true' }, icon('check', 18)), h('strong', null, 'Deposit received'));
  }
  function startHere() {
    const list = steps();
    const done = list.filter((s) => s.state === 'done').length;
    if (done === list.length) {
      return [h('section', { class: 'p-allset', id: 'start-here', 'aria-label': 'Start here' }, h('span', { class: 'todo-mark on', 'aria-hidden': 'true' }, icon('check', 18)),
        h('div', null, h('strong', null, 'All set'), h('div', { class: 'meta' }, 'You finished your first steps. We take it from here.'))), depositTick()];
    }
    const next = list.findIndex((s) => s.state !== 'done');
    return h('section', { class: 'p-start', id: 'start-here', 'aria-labelledby': 'start-h' },
      h('div', { class: 'p-start-head' }, h('h2', { id: 'start-h' }, 'Start here'),
        h('p', null, 'Do these in order. Each one shows how long it takes.')),
      h('div', { class: 'p-prog' }, h('strong', { id: 'start-progress' }, done + ' of ' + list.length + ' done'),
        h('div', { class: 'bar done thin', role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': String(list.length), 'aria-valuenow': String(done), 'aria-label': 'First steps done' }, h('i', { style: 'width:' + Math.round((done / list.length) * 100) + '%' }))),
      h('ol', { class: 'p-steps' }, ...list.map((s, i) => h('li', { class: 'p-stepcard' + (s.state === 'done' ? ' done' : '') + (i === next ? ' next' : ''), id: 'step-' + s.key, 'data-state': s.state },
        h('span', { class: 'p-stepnum', 'aria-hidden': 'true' }, s.state === 'done' ? icon('check', 18) : String(i + 1)),
        h('div', { class: 'p-step-body' },
          h('h3', null, h('span', { class: 'sr-only' }, 'Step ' + (i + 1) + ': '), s.title),
          h('div', { class: 'p-step-meta' }, h('span', { class: STATE_CHIP[s.state] }, STATE_WORDS[s.state]), h('span', null, s.time)),
          h('p', { class: 'p-step-text' }, s.text),
          h('button', { class: 'btn ' + (s.state === 'done' ? 'ghost' : 'lampbtn'), type: 'button', id: s.btn.id, onclick: s.btn.run }, s.btn.label, icon('chevR', 18)))))),
      depositTick());
  }

  /* ----- NEEDS YOU NOW: overdue, due within 3 days, or it blocks the work. Nothing at all when there is nothing. ----- */
  function urgent() {
    const items = [];
    const f = formState();
    if (f !== 'done') items.push({ key: 'form', rank: 1, title: 'Answer your business questions', why: 'We need your answers to plan your website.', label: f === 'doing' ? 'Continue' : 'Start', run: () => go('form') });
    if (signWaiting()) items.push({ key: 'contract', rank: 1, title: 'Sign your agreement', why: 'We need your signature to start your project.', label: 'Read and sign', run: () => go('contract') });
    for (const t of clientOpen()) {
      if (!t.due_date || t.title === FORM_TASK_TITLE || t.title === CT.SIGN_TASK_TITLE) continue;
      const n = daysFromToday(t.due_date);
      if (n > DUE_SOON_DAYS) continue;
      items.push({ key: 'task-' + t.id, rank: n < 0 ? 0 : 2, late: n < 0, date: t.due_date, title: t.title, why: dueWords(t.due_date), label: t.guide ? 'Open the guide' : 'See it in your list', run: () => (t.guide ? openGuide(t.guide) : jump('todo-' + t.id)) });
    }
    if (!items.length) return null;
    items.sort((a, b) => a.rank - b.rank || String(a.date || '').localeCompare(String(b.date || '')));
    return h('section', { class: 'p-urgent', id: 'urgent', 'aria-labelledby': 'urgent-h' }, h('div', { class: 'sec-head' }, h('h2', { id: 'urgent-h' }, 'Needs you now'), h('span', { class: 'count' }, items.length)),
      h('ul', { class: 'p-urgent-list' }, ...items.map((u) => h('li', { 'data-urgent': u.key },
        h('div', { class: 'who' }, h('div', { class: 'todo-title' }, u.title), h('div', { class: 'meta' + (u.late ? ' p-late' : '') }, u.why)),
        h('button', { class: 'btn ghost sm', type: 'button', onclick: u.run }, u.label, icon('chevR', 16))))));
  }

  /* ----- YOUR PROJECT ----- */
  /* What we are working on: the line the owner typed on the client page, or a plain line made from the stage and our own to-dos */
  function workingNow() {
    const w = String(data.client.working_on || '').trim();
    if (w) return w;
    if (formState() !== 'done') return 'We are getting ready for you. When you send your answers, we start to plan your pages.';
    const open = data.tasks.find((t) => t.assignee === 'owner' && !t.done);
    if (open) return 'Next on our list: ' + open.title + '.';
    if (allStagesDone()) return 'All the stages are done. Message us if you need anything.';
    const cur = currentStage();
    return cur ? 'We are in the ' + cur.name + ' stage.' : 'We are setting up your project.';
  }
  /* the next 2 or 3 things, and who does each one */
  function nextUp() {
    const yours = [];
    if (formState() !== 'done') yours.push({ who: 'you', text: 'Answer your business questions', note: 'About 15 minutes' });
    if (signWaiting()) yours.push({ who: 'you', text: 'Sign your agreement', note: 'About 3 minutes' });
    const open = clientOpen().filter((t) => t.title !== FORM_TASK_TITLE && t.title !== CT.SIGN_TASK_TITLE);
    const dated = open.filter((t) => t.due_date).sort((a, b) => a.due_date.localeCompare(b.due_date));
    for (const t of [...dated, ...open.filter((t) => !t.due_date)]) yours.push({ who: 'you', text: t.title, note: t.due_date ? dueWords(t.due_date) : '' });
    const ours = data.tasks.filter((t) => t.assignee === 'owner' && !t.done).map((t) => ({ who: 'us', text: t.title, note: '' }));
    const list = yours.slice(0, ours.length ? 2 : 3);
    list.push(...ours.slice(0, 3 - list.length));
    return list;
  }
  function statusCard() {
    const stages = data.stages;
    const cur = currentStage();
    const doneN = stages.filter((s) => s.status === 'done').length;
    const next = nextUp();
    return h('div', { class: 'p-card', id: 'status-card' },
      h('div', { class: 'p-label' }, 'Where your project is'),
      h('div', { class: 'p-stage' }, stageName()),
      stages.length ? h('div', { class: 'stage-dots', role: 'img', 'aria-label': doneN + ' of ' + stages.length + ' stages done' }, ...stages.map((s) => h('span', { class: s.status, title: s.name }))) : null,
      cur && cur.description ? h('p', { class: 'p-desc' }, cur.description) : null,
      h('div', { class: 'p-now', id: 'working-now' }, h('div', { class: 'p-label' }, 'What we are working on now'), h('p', null, workingNow())),
      h('div', { class: 'p-nextbox', id: 'happens-next' }, h('div', { class: 'p-label' }, 'What happens next'),
        next.length ? h('ol', { class: 'p-nextlist' }, ...next.map((n) => h('li', null, who(n.who), h('span', { class: 'p-next-text' }, n.text, n.note ? h('span', { class: 'meta' }, n.note) : null))))
          : h('p', null, 'Nothing is waiting right now. We will post here when something is ready for you.')));
  }
  function timeline() {
    return sub('timeline', 'Your timeline', null,
      h('ol', { class: 'timeline p-timeline' }, ...data.stages.map((s) => h('li', { class: 'tl' + (s.status === 'done' ? ' in' : '') + (s.status === 'current' ? ' now' : '') },
        h('div', { class: 'head' }, h('strong', null, s.name), s.status === 'current' ? h('span', { class: 'chip ok' }, 'Now') : s.status === 'done' ? h('span', { class: 'chip flat' }, 'Done') : h('span', { class: 'chip flat muted' }, 'Coming up'),
          h('span', { class: 'meta' }, s.status === 'done' && s.done_date ? 'Finished ' + fmtDay(s.done_date) : [s.start_date ? fmtDay(s.start_date) : '', s.due_date ? 'to ' + fmtDay(s.due_date) : ''].filter(Boolean).join(' ') )),
        s.description ? h('div', { class: 'note' }, s.description) : null))));
  }
  function project() {
    return h('section', { class: 'section p-sec', id: 'project' }, statusCard(), timeline());
  }

  /* ----- YOUR TO-DO LIST ----- */
  function todoList() {
    const mine = data.tasks.filter((t) => t.assignee === 'client');
    const sorted = [...mine.filter((t) => !t.done), ...mine.filter((t) => t.done)];
    const open = mine.filter((t) => !t.done).length;
    return section('todo', 'Your list', open ? open + ' to do' : 'All done',
      mine.length ? h('ul', { class: 'ledger' }, ...sorted.map((t) => h('li', { class: 'row nolamp todo-row' + (t.done ? ' done' : ''), id: 'todo-' + t.id },
        h('button', { class: 'todo-tick', type: 'button', role: 'checkbox', 'aria-checked': String(t.done), 'aria-label': t.title, onclick: () => run(async () => {
          if (t.title === CT.SIGN_TASK_TITLE) { go('contract'); return; } // this one ticks itself when they sign
          if (t.guide) { openGuide(t.guide); return; } // these tick when they press Done at the end of the guide
          t.done = !t.done; keepScroll(draw);
          try { data.tasks = (await api('POST', '/api/portal/tasks/' + t.id, { done: t.done })).tasks; } catch (e) { t.done = !t.done; throw e; } finally { keepScroll(draw); }
        }) }, t.done ? icon('check', 22) : null),
        h('div', { class: 'who' }, h('div', { class: 'todo-title' }, t.title), t.detail ? h('div', { class: 'meta' }, t.detail) : null,
          h('div', { class: 'meta todo-owner' }, who('you'), t.done ? 'Done' : t.due_date ? h('span', { class: daysFromToday(t.due_date) < 0 ? 'p-late' : '' }, dueWords(t.due_date)) : null),
          t.guide ? h('button', { class: 'g-open', type: 'button', 'data-guide': t.guide, onclick: () => openGuide(t.guide) }, t.done ? 'Open the guide again' : 'Open the guide', icon('chevR', 16)) : null)))) : h('div', { class: 'empty' }, 'Nothing for you to do right now.'));
  }
  function ourWork() {
    const ours = data.tasks.filter((t) => t.assignee === 'owner');
    if (!ours.length) return null;
    return section('ours', 'What we are doing', ours.filter((t) => t.done).length + ' of ' + ours.length + ' done',
      h('ul', { class: 'ledger' }, ...ours.map((t) => h('li', { class: 'row nolamp todo-row ours' + (t.done ? ' done' : '') },
        h('span', { class: 'todo-mark' + (t.done ? ' on' : ''), 'aria-hidden': 'true' }, t.done ? icon('check', 18) : null),
        h('div', { class: 'who' }, h('div', { class: 'todo-title' }, t.title, h('span', { class: 'sr-only' }, t.done ? ' (done)' : ' (not done yet)')), t.detail ? h('div', { class: 'meta' }, t.detail) : null,
          h('div', { class: 'meta todo-owner' }, who('us'), t.done ? 'Done' : 'Not done yet'))))));
  }

  /* ----- UPDATES, FILES, ANSWERS, ACCOUNT ----- */
  function updates() {
    const [latest, ...older] = data.updates;
    return section('updates', 'Updates from us', data.updates.length || null,
      latest ? h('div', { class: 'p-latest', id: 'latest-update' }, h('div', { class: 'p-label' }, 'Latest update'), h('div', { class: 'ans-text' }, latest.body), h('div', { class: 'meta' }, fmtWhen(latest.created_at))) : h('div', { class: 'empty' }, 'No updates yet. We will post here as soon as work starts.'),
      older.length ? h('details', { class: 'p-earlier' }, h('summary', null, 'Earlier updates (' + older.length + ')', icon('chevR', 16)),
        h('ul', { class: 'ledger' }, ...older.map((u) => h('li', { class: 'row nolamp' }, h('div', { class: 'who' }, h('div', { class: 'ans-text' }, u.body), h('div', { class: 'meta' }, fmtWhen(u.created_at))))))) : null);
  }
  function links() {
    const title = h('input', { class: 'input', id: 'p-lk-title', maxlength: '120', placeholder: 'What is it? For example: My logo', 'aria-label': 'What is it' });
    const url = h('input', { class: 'input', id: 'p-lk-url', inputmode: 'url', autocapitalize: 'none', placeholder: 'Paste the link (Google Drive, Dropbox...)', 'aria-label': 'Link' });
    return section('links', 'Links and files', data.links.length || null,
      h('p', { class: 'hint', style: 'padding-top:10px' }, 'Put big files (photos, your logo) in Google Drive or Dropbox, make the link open to anyone who has it, and paste it here.'),
      data.links.length ? h('ul', { class: 'ledger' }, ...data.links.map((l) => h('li', { class: 'row nolamp' }, h('div', { class: 'who' }, h('a', { href: l.url, target: '_blank', rel: 'noopener noreferrer' }, l.title), h('div', { class: 'meta' }, (l.added_by === 'client' ? 'You added this' : 'From us') + (l.note ? ' · ' + l.note : ''))),
        l.added_by === 'client' ? h('div', { class: 'act' }, h('button', { class: 'iconbtn', type: 'button', 'aria-label': 'Remove ' + l.title, onclick: () => run(async () => { data.links = (await api('DELETE', '/api/portal/links/' + l.id)).links; keepScroll(draw); }) }, icon('trash', 18))) : null))) : h('div', { class: 'empty' }, 'Nothing here yet. Links and files you add, and files we send you, show up here.'),
      h('div', { style: 'display:grid;gap:8px;padding-top:14px' }, title, url, h('div', null, h('button', { class: 'btn ghost', type: 'button', id: 'p-add-link', onclick: () => run(async () => { data.links = (await api('POST', '/api/portal/links', { title: title.value, url: url.value })).links; keepScroll(draw); toast('Link added'); }) }, icon('plus', 16), 'Add link'))));
  }
  function answersCard() {
    if (data.form.status !== 'submitted') return null;
    return section('answers', 'Your answers', null, h('p', { class: 'hint', style: 'padding-top:10px' }, 'You sent these on ' + fmtWhen(data.form.submitted_at) + '. To change something, message us on WhatsApp or Instagram and we will open it up for you.'),
      h('div', { style: 'padding-top:12px' }, h('button', { class: 'btn ghost', type: 'button', id: 'view-answers', onclick: () => go('answers') }, 'Read my answers')));
  }
  function account() {
    const o = h('input', { class: 'input', id: 'pa-old', name: 'password', type: 'password', autocomplete: 'current-password' });
    const n = h('input', { class: 'input', id: 'pa-new', name: 'new-password', type: 'password', autocomplete: 'new-password' });
    const err = h('div', { class: 'err', role: 'alert' });
    return h('details', { class: 'fold p-sec', id: 'account', open: true }, h('summary', null, 'Your account', icon('chevR', 16)), h('div', { class: 'fold-body' },
      h('p', { class: 'muted' }, 'Signed in as ' + data.client.email),
      h('form', { style: 'display:grid;gap:12px;max-width:420px', onsubmit: async (e) => {
        e.preventDefault(); err.textContent = '';
        try { await api('POST', '/api/portal/password', { old: o.value, new: n.value }); toast('Password changed'); o.value = ''; n.value = ''; } catch (ex) { err.textContent = ex.message; }
      } }, h('input', { class: 'sr-only', type: 'text', name: 'username', autocomplete: 'username', value: data.client.email, tabindex: '-1', 'aria-hidden': 'true', readonly: true }),
      h('div', { class: 'field' }, h('label', { for: 'pa-old' }, 'Current password'), o), h('div', { class: 'field' }, h('label', { for: 'pa-new' }, 'New password (8 or more characters)'), n), err,
      h('div', null, h('button', { class: 'btn ghost', type: 'submit' }, 'Change password'))),
      h('div', null, h('button', { class: 'btn ghost', type: 'button', id: 'portal-logout', onclick: ctx.logout }, icon('out', 18), 'Log out'))));
  }

  /* ----- setup guides ----- */
  function openGuide(key) { guideKey = key; openDir = null; go('guide'); }
  function backFromGuide(scrollTo) {
    tab = scrollTo ? tabFor(scrollTo) : 'todo';
    go('home');
    const el = scrollTo && document.getElementById(scrollTo);
    if (el) { el.scrollIntoView({ block: 'start' }); const box = el.querySelector('textarea'); if (box) box.focus({ preventScroll: true }); }
  }

  /* ----- screens ----- */
  function drawHome() {
    const parts = {
      home: [hello(), explainer(), welcomeStrip(), thanks(), startHere(), urgent(), updates(), contactCard('contact-home')],
      project: [project(), ourWork()],
      todo: [todoList(), guidesSection(data, openGuide, section)],
      more: [contactCard('contact'), links(), answersCard(), account()],
    };
    const title = TITLES[tab] ? h('h1', { class: 'p-title' }, TITLES[tab]) : null;
    shell.replaceChildren(header(), h('main', { class: 'p-main', id: 'tab-' + tab + '-page' }, title, ...parts[tab]));
  }
  /* the glass tab bar: which tab is lit, and the little number on To-do */
  function paintBar() {
    const idx = Math.max(0, TABS.findIndex((t) => t[0] === tab));
    bar.hidden = view !== 'home';
    shell.classList.toggle('in-flow', view !== 'home');
    requestAnimationFrame(() => bar.style.setProperty('--i', String(idx)));
    const open = clientOpen().length;
    const late = clientOpen().some((t) => t.due_date && daysFromToday(t.due_date) <= DUE_SOON_DAYS) || formState() !== 'done' || signWaiting();
    for (const b of bar.querySelectorAll('.p-tab')) {
      const k = b.dataset.tab, n = k === 'todo' ? open : 0, badge = b.querySelector('.p-badge');
      if (k === tab) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
      b.classList.toggle('alert', k === 'todo' && late);
      badge.textContent = n > 9 ? '9+' : String(n || '');
      badge.hidden = !n;
      b.setAttribute('aria-label', TABS.find((t) => t[0] === k)[1] + (n ? ', ' + n + ' to do' : ''));
    }
  }
  function drawForm() {
    const welcome = !Object.keys(data.form.answers).length && !data.form.reopened_at ? { title: 'Your business questions', text: 'It takes about 15 minutes. You can stop any time and come back. Your answers save as you go.' } : null;
    const host = h('div', { class: 'form-wrap' });
    shell.replaceChildren(header(), h('main', { class: 'p-main' }, host));
    stopForm = renderFormEditor(host, {
      answers: data.form.answers, welcome,
      save: async (answers) => { const r = await api('PUT', '/api/portal/form', { answers }); data.form = r.form; },
      submit: async (answers) => { const r = await api('POST', '/api/portal/form/submit', { answers }); data.form = r.form; data = await api('GET', '/api/portal'); confirmMsg = 'form'; tab = 'home'; go('home'); },
      onExit: () => { go('home'); toast('Saved. Come back any time.'); },
    });
  }
  function drawContract() {
    const host = h('div', { class: 'contract-wrap' });
    shell.replaceChildren(header(), h('main', { class: 'p-main' }, host));
    renderContractScreen(host, {
      back: () => go('home'),
      changed: async () => { data = await api('GET', '/api/portal'); confirmMsg = 'sign'; tab = 'home'; },
    });
  }
  function drawGuide() {
    const host = h('div', { class: 'guide-wrap' });
    shell.replaceChildren(header(), h('main', { class: 'p-main' }, host));
    renderGuideScreen(host, data, {
      key: guideKey, back: () => { backFromGuide(); window.scrollTo(0, 0); },
      /* Stuck: open WhatsApp (or Instagram, or email) with the guide named. Write the message: copy the line so they can paste it to us. */
      stuck: (g) => { const l = contactLinks(hi() + 'I am stuck on this guide: ' + g.title + '. ')[0]; window.open(l.href, '_blank', 'noopener'); },
      write: async (text) => { try { await navigator.clipboard.writeText(text); toast('Copied. Paste it in your message to us.'); } catch (e) { toast('Could not copy. Select the words and copy them by hand.', { error: true }); } },
      contact: () => contactLinks(),
      rerender: (dir) => { const y = window.scrollY; openDir = dir && dir.startsWith('cit_') ? dir : null; draw(); window.scrollTo(0, y); },
      openDir,
    });
  }
  function drawAnswers() {
    shell.replaceChildren(header(), h('main', { class: 'p-main' }, h('p', null, h('button', { class: 'btn ghost sm', type: 'button', id: 'answers-back', onclick: () => go('home') }, icon('chevL', 16), 'Back to my project')),
      h('h1', null, 'Your answers'), h('p', { class: 'muted', style: 'margin:6px 0 20px' }, 'You sent these on ' + fmtWhen(data.form.submitted_at) + '. To change something, message us on WhatsApp or Instagram.'), renderAnswers(data.form.answers)));
  }
  function draw(top) {
    if (stopForm) { stopForm(); stopForm = null; }
    if (view === 'form' && data.form.status === 'submitted') view = 'home';
    if (view === 'form') drawForm(); else if (view === 'answers') drawAnswers(); else if (view === 'contract') drawContract(); else if (view === 'guide') drawGuide(); else drawHome();
    document.title = data.client.business_name + ' · Your project';
    paintBrand();
    paintBar();
    if (top) window.scrollTo(0, 0);
  }
  draw(true);

  /* new updates show up without a reload (not while a video plays, it would restart) */
  const stop = autoRefresh(async () => {
    try { const fresh = await api('GET', '/api/portal'); if (view === 'home') { data = fresh; keepScroll(draw); } } catch (e) { /* ignore, try again next time */ }
  }, 60000, () => view !== 'home' || /^(INPUT|TEXTAREA)$/.test((document.activeElement || {}).tagName || '') || !!document.querySelector('dialog[open], .p-video.on'));
  return () => { stop(); if (stopForm) stopForm(); bar.remove(); document.body.classList.remove('portal-on'); };
}
