import { h, icon, api, toast, state, setUnauthorizedHandler, clear, $, initViewport } from './ui.js';
import { renderToday } from './today.js';

const root = $('#root');
let cleanup = null;
let booted = false;
initViewport();

/* Only Today is loaded up front. The other screens are fetched the first time you open them. */
const PAGES = {
  calls: () => import('./calls.js').then((m) => m.renderCalls),
  email: () => import('./email.js').then((m) => m.renderEmail),
  followups: () => import('./followups.js').then((m) => m.renderFollowups),
  leads: () => import('./leads.js').then((m) => m.renderLeads),
  lead: () => import('./lead.js').then((m) => m.renderLead),
  pipeline: () => import('./stats.js').then((m) => m.renderPipeline),
  scripts: () => import('./scripts.js').then((m) => m.renderScripts),
  content: () => import('./content.js').then((m) => m.renderContent),
  settings: () => import('./settings.js').then((m) => m.renderSettings),
  import: () => import('./import.js').then((m) => m.renderImport),
  clients: () => import('./clients.js').then((m) => m.renderClients),
  client: () => import('./clients.js').then((m) => m.renderClient),
};

/* a deep link or a pinned screen starts fetching its code right away, in parallel with the login check */
{ const first = location.hash.split('?')[0].split('/')[1]; if (PAGES[first]) PAGES[first]().catch(() => {}); }

const NAV = [['today', 'Today', 'today'], ['calls', 'Calls', 'phone'], ['leads', 'Leads', 'leads'], ['pipeline', 'Pipeline', 'pipeline'], ['email', 'Email', 'mail'], ['scripts', 'Scripts', 'text'], ['content', 'Content', 'film'], ['clients', 'Clients', 'group']];

function brand() { return h('div', { class: 'brand' }, h('span', { class: 'lamp on' }), 'Lead Tracker'); }

/* ---------- auth ---------- */
function renderAuth(me) {
  booted = false;
  if (cleanup) { cleanup(); cleanup = null; }
  const setup = me.setup_needed;
  const email = setup ? null : h('input', { class: 'input', id: 'login-email', name: 'email', type: 'text', inputmode: 'email', autocomplete: 'email', autocapitalize: 'none', autocorrect: 'off', spellcheck: 'false', enterkeyhint: 'next', autofocus: true });
  const pw = h('input', { class: 'input', id: 'pw', name: 'password', type: 'password', autocomplete: setup ? 'new-password' : 'current-password', enterkeyhint: setup ? 'next' : 'go', required: true });
  const code = setup ? h('input', { class: 'input', id: 'setup-code', name: 'setup-code', type: 'password', autocomplete: 'off', autocapitalize: 'none', autocorrect: 'off', spellcheck: 'false', enterkeyhint: 'next', required: true, autofocus: true }) : null;
  const err = h('div', { class: 'err', role: 'alert' });
  const btn = h('button', { class: 'btn', type: 'submit' }, setup ? 'Set password' : 'Sign in');
  const show = setup ? h('label', { class: 'check' }, h('input', { type: 'checkbox', onchange: (e) => { pw.type = e.target.checked ? 'text' : 'password'; } }), 'Show password') : null;
  const form = h('form', { onsubmit: async (e) => {
    e.preventDefault(); err.textContent = ''; btn.setAttribute('disabled', '');
    /* an email with an @ means a client sign in. No email (or a saved user name that is not an email) means the owner. */
    const em = email ? email.value.trim() : '';
    const client = em.includes('@');
    try {
      if (setup) await api('POST', '/api/setup', { password: pw.value, setup_token: code.value });
      else if (client) await api('POST', '/api/client-login', { email: em, password: pw.value });
      else await api('POST', '/api/login', { password: pw.value });
      await boot();
    } catch (ex) { err.textContent = ex.message + (!setup && !client && ex.status === 401 ? ' If you are a client, type your email above.' : '') + (!setup && client && ex.status === 401 ? ' First time? You choose your password through the invite link we sent you, not here. Lost it? Ask Njabulo for a new one.' : ''); btn.removeAttribute('disabled'); pw.select(); }
  } }, brand(),
  h('h1', { style: 'font-size:22px' }, setup ? 'Set a password' : 'Sign in'),
  setup ? null : h('p', { class: 'muted' }, 'Clients: use your email and password. First time here? Open the invite link we sent you to choose your password. Owner: leave the email empty.'),
  setup ? h('p', { class: 'muted' }, 'First time here. Choose a password of 8 or more characters. Your leads are saved in your own database. Type the setup code you added in Vercel (SETUP_TOKEN) so only you can do this step.') : null,
  /* a hidden user name lets phone password managers save and fill the password for this site (setup only, sign in has the email box) */
  setup ? h('input', { class: 'sr-only', type: 'text', name: 'username', autocomplete: 'username', value: 'lead-tracker', tabindex: '-1', 'aria-hidden': 'true' }) : null,
  email ? h('div', { class: 'field' }, h('label', { for: 'login-email' }, 'Email (clients)'), email) : null,
  setup ? h('div', { class: 'field' }, h('label', { for: 'setup-code' }, 'Setup code'), code) : null,
  h('div', { class: 'field' }, h('label', { for: 'pw' }, 'Password'), pw), show, err, btn);
  root.replaceChildren(h('div', { class: 'auth' }, form));
}

async function logout() {
  try { await api('POST', '/api/logout'); } catch (e) { /* ignore */ }
  await boot();
}

/* ---------- shell ---------- */
async function addLead() {
  const { openLeadForm } = await import('./leads.js');
  openLeadForm({ onSaved: (r) => { location.hash = '#/lead/' + r.lead.id; } });
}
function renderShell() {
  const nav = h('nav', { class: 'nav', 'aria-label': 'Main' }, ...NAV.map(([id, label, ic]) => h('a', { href: '#/' + id, dataset: { nav: id } }, icon(ic, 20), label)));
  const rail = h('aside', { class: 'rail' }, brand(), nav, h('div', { class: 'spacer' }),
    h('div', { class: 'rail-foot' }, h('a', { class: 'footlink', href: '#/settings', dataset: { nav: 'settings' } }, icon('settings', 18), 'Settings'), h('button', { class: 'btn', type: 'button', onclick: () => addLead() }, icon('plus', 18), 'Add lead'),
      h('button', { class: 'btn ghost sm', type: 'button', id: 'logout-rail', onclick: logout }, icon('out', 16), 'Log out')));
  const main = h('main', { id: 'view', tabindex: '-1' },
    h('div', { class: 'topbar' }, brand(), h('div', { class: 'actions' }, h('a', { class: 'iconbtn', href: '#/settings', 'aria-label': 'Settings' }, icon('gear', 22)), h('button', { class: 'btn ghost sm', type: 'button', id: 'logout-top', 'aria-label': 'Log out', onclick: logout }, icon('out', 16), h('span', { class: 'lbl' }, 'Log out')), h('button', { class: 'btn sm', type: 'button', onclick: () => addLead() }, icon('plus', 16), 'Add lead'))),
    h('div', { id: 'page' }));
  root.replaceChildren(h('div', { id: 'app' }, rail, main));
}

/* ---------- router ---------- */
let curName = null;
const scrollMemo = {};
async function route() {
  if (!booted) return;
  if (cleanup) { try { cleanup(); } catch (e) { /* ignore */ } cleanup = null; }
  const [, name = 'today', arg] = location.hash.split('?')[0].split('/');
  const page = $('#page');
  if (!page) return;
  /* opening a lead remembers where you were on the list, so Back puts you in the same spot */
  if (name === 'lead' && curName && curName !== 'lead') scrollMemo[curName] = window.scrollY;
  const restore = curName === 'lead' && name !== 'lead' && scrollMemo[name] != null ? scrollMemo[name] : 0;
  curName = name;
  clear(page);
  page.classList.add('loading');
  const current = name === 'lead' || name === 'import' ? 'leads' : name === 'client' ? 'clients' : name === 'followups' ? 'today' : name;
  document.querySelectorAll('.nav a').forEach((a) => { if (a.dataset.nav === current) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current'); });
  document.title = ({ today: 'Today', calls: 'Calls', email: 'Email', followups: 'Follow-ups', leads: 'Leads', lead: 'Lead', pipeline: 'Pipeline', scripts: 'Scripts', content: 'Content', settings: 'Settings', import: 'Import', clients: 'Clients', client: 'Client' }[name] || 'Lead Tracker') + ' · Lead Tracker';
  const ctx = { logout };
  try {
    let c;
    if (name === 'today') c = await renderToday(page);
    else if (PAGES[name]) {
      const fn = await PAGES[name]();
      c = await fn(page, name === 'lead' || name === 'client' ? Number(arg) : name === 'settings' ? ctx : undefined);
    } else { location.hash = '#/today'; return; }
    cleanup = typeof c === 'function' ? c : null;
  } catch (e) {
    console.error(e);
    page.append(h('div', { class: 'banner danger' }, icon('alert'), h('div', null, 'Something went wrong loading this page. ' + e.message, h('div', { style: 'margin-top:10px' }, h('button', { class: 'btn ghost sm', type: 'button', onclick: () => route() }, 'Try again')))));
  } finally { page.classList.remove('loading'); }
  window.scrollTo(0, restore);
}
window.addEventListener('hashchange', route);

let clientMode = false;
async function boot() {
  /* the one-time invite link: #/invite/<token> */
  const inv = /^#\/invite\/([\w-]{20,100})$/.exec(location.hash);
  if (inv) {
    booted = false; clientMode = false; if (cleanup) { cleanup(); cleanup = null; }
    const { renderInvite } = await import('./portal.js');
    await renderInvite(root, inv[1], () => boot());
    return;
  }
  const me = await api('GET', '/api/me');
  if (me.role !== 'client') document.body.classList.remove('portal-on');
  if (me.setup_needed || !me.authenticated) { booted = false; clientMode = false; renderAuth(me); return; }
  if (me.role === 'client') {
    /* a client only ever gets the portal. The owner screens are never loaded for them (and the server refuses their data anyway) */
    booted = false; clientMode = true;
    if (cleanup) { try { cleanup(); } catch (e) { /* ignore */ } cleanup = null; }
    if (location.hash && location.hash !== '#') history.replaceState(null, '', location.pathname);
    const { renderPortal } = await import('./portal.js');
    cleanup = await renderPortal(root, { logout, me });
    return;
  }
  clientMode = false;
  const settings = await api('GET', '/api/settings').catch(() => null);
  state.settings = settings || await api('GET', '/api/settings');
  renderShell();
  booted = true;
  if (!location.hash || location.hash === '#') location.hash = '#/today';
  else await route();
  warmUp();
  startBadge();
}
/* The number of texts due right now (booked-call reminders) sits on the Scripts tab and goes away at 0. It is checked now, every minute while the app is open,
   when you come back to the app, and whenever the Scripts page or a booking dialog changes something. It only updates while the app is open: nothing is pushed to the phone. */
function setBadge(n) {
  const a = document.querySelector('.nav a[data-nav="scripts"]');
  if (!a) return;
  let b = a.querySelector('.nav-badge');
  if (!n) { if (b) b.remove(); a.removeAttribute('aria-label'); return; }
  if (!b) { b = h('span', { class: 'nav-badge', 'aria-hidden': 'true' }); a.append(b); }
  b.textContent = String(n);
  a.setAttribute('aria-label', 'Scripts, ' + n + (n === 1 ? ' text is' : ' texts are') + ' due now');
}
async function refreshBadge() { if (!booted || document.hidden) return; try { setBadge((await api('GET', '/api/booked/due-count')).due); } catch (e) { /* the next check tries again */ } }
let badgeOn = false;
function startBadge() {
  refreshBadge();
  if (badgeOn) return;
  badgeOn = true;
  setInterval(refreshBadge, 60000);
  document.addEventListener('visibilitychange', refreshBadge);
  window.addEventListener('booked-changed', refreshBadge);
  window.addEventListener('booked-count', (e) => setBadge(e.detail.due));
}
/* After the first screen is up, quietly fetch the screens you are most likely to open next. */
let warmed = false;
function warmUp() {
  if (warmed || (navigator.connection && navigator.connection.saveData)) return;
  warmed = true;
  const go = () => ['calls', 'leads', 'followups', 'lead'].forEach((n) => { PAGES[n]().catch(() => {}); });
  if (window.requestIdleCallback) requestIdleCallback(go, { timeout: 4000 }); else setTimeout(go, 2000);
}
setUnauthorizedHandler(() => { if (booted || clientMode) { toast('Signed out. Sign in again.', { error: true }); boot(); } });
boot().catch((e) => { root.replaceChildren(h('div', { class: 'auth' }, h('div', { style: 'display:grid;gap:14px' }, h('h1', null, 'Cannot reach the server'), h('p', { class: 'muted' }, e.message), h('div', null, h('button', { class: 'btn', type: 'button', onclick: () => location.reload() }, 'Try again'))))); });
