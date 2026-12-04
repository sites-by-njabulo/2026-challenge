/* The onboarding form screens. The questions themselves live in onboarding-form.js (one file to edit).
   renderFormEditor: the client fills it in, one section at a time, with autosave.
   renderAnswers: a clean read-only view, used by the client after sending and by the owner. */
import { h, icon, toast, confirmDialog } from './ui.js';
import './onboarding-form.js';
const F = window.OnboardingForm;

export const copyText = async (t) => {
  try { await navigator.clipboard.writeText(t); return true; } catch (e) {
    const ta = h('textarea', { style: 'position:fixed;opacity:0' }, t);
    document.body.append(ta); ta.select();
    let ok = false; try { ok = document.execCommand('copy'); } catch (e2) { /* ignore */ }
    ta.remove(); return ok;
  }
};

/* ---------- read only ---------- */
function answerNode(q, a) {
  const v = a[q.id];
  const alt = q.alt && a[F.altKey(q)] === 'yes' ? h('div', { class: 'ans-alt' }, q.alt) : null;
  let body = null;
  if (q.type === 'links' && Array.isArray(v) && v.length) {
    body = h('ul', { class: 'ans-list' }, ...v.map((x) => { const href = F.safeHref(x); return h('li', null, href ? h('a', { href, target: '_blank', rel: 'noopener noreferrer' }, x) : x); }));
  } else if (Array.isArray(v) && v.length) {
    body = q.type === 'list' ? h('ul', { class: 'ans-list' }, ...v.map((x) => h('li', null, x))) : h('div', null, v.join(', '));
  } else if (q.type === 'yesno' && v) body = h('div', null, v === 'yes' ? 'Yes' : 'No');
  else if (typeof v === 'string' && v) body = h('div', { class: 'ans-text' }, v);
  if (!body && !alt) return h('div', { class: 'muted' }, 'No answer');
  return h('div', null, body, alt);
}
export function renderAnswers(a) {
  a = a || {};
  return h('div', { class: 'answers' }, ...F.SECTIONS.map((s) => h('section', { class: 'ans-sec' }, h('h3', null, s.title),
    h('dl', { class: 'ans' }, ...s.questions.flatMap((q) => [h('dt', null, q.label), h('dd', null, answerNode(q, a))])))));
}

/* ---------- the editor ---------- */
export function renderFormEditor(host, opts) {
  const answers = JSON.parse(JSON.stringify(opts.answers || {}));
  let idx = Math.min(Math.max(opts.start || 0, 0), F.SECTIONS.length - 1);
  let dirty = false, saving = false, timer = null, retry = null, dead = false;
  const status = h('span', { class: 'savestate', role: 'status', 'aria-live': 'polite' }, '');
  const setStatus = (t, bad) => { status.textContent = t; status.classList.toggle('bad', !!bad); };

  async function flush() {
    clearTimeout(timer); clearTimeout(retry);
    if (dead || saving || !dirty) return;
    saving = true; dirty = false; setStatus('Saving...');
    try { await opts.save(JSON.parse(JSON.stringify(answers))); setStatus(dirty ? 'Saving...' : 'Saved'); } catch (e) {
      dirty = true; setStatus(e.status === 409 ? 'Locked. These answers were already sent.' : 'Not saved yet. Check your signal.', true);
      if (e.status !== 409 && !dead) retry = setTimeout(flush, 5000);
    } finally { saving = false; if (dirty && !dead && !retry) timer = setTimeout(flush, 300); }
  }
  const changed = () => { dirty = true; setStatus('Saving...'); clearTimeout(timer); timer = setTimeout(flush, 800); };
  const setVal = (q, v) => {
    const empty = Array.isArray(v) ? !v.some((x) => String(x).trim()) : !v;
    if (empty) delete answers[q.id]; else answers[q.id] = v;
    changed();
  };

  /* controls */
  function control(q, off) {
    const cur = answers[q.id];
    const dis = off ? { disabled: true } : {};
    if (q.type === 'text' || q.type === 'long') {
      const el = h(q.type === 'long' ? 'textarea' : 'input', { class: 'input', id: 'q-' + q.id, rows: q.type === 'long' ? 4 : undefined, type: q.type === 'text' ? (q.inputType === 'email' ? 'email' : q.inputType === 'tel' ? 'tel' : 'text') : undefined,
        inputmode: q.inputType === 'numeric' ? 'numeric' : undefined, autocomplete: 'off', maxlength: q.max || (q.type === 'long' ? 3000 : 300), placeholder: q.placeholder || '', 'aria-describedby': q.hint ? 'hint-' + q.id : undefined, ...dis });
      el.value = typeof cur === 'string' ? cur : '';
      el.addEventListener('input', () => setVal(q, el.value));
      return el;
    }
    if (q.type === 'choice' || q.type === 'yesno' || q.type === 'multi') {
      const opts2 = q.type === 'yesno' ? [['yes', 'Yes'], ['no', 'No']] : q.options.map((o) => [o, o]);
      const isOn = (v) => (q.type === 'multi' ? Array.isArray(answers[q.id]) && answers[q.id].includes(v) : answers[q.id] === v);
      const box = h('div', { class: 'seg q-chips', role: 'group', 'aria-labelledby': 'lab-' + q.id });
      const paint = () => box.querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String(isOn(b.dataset.v))));
      for (const [v, label] of opts2) {
        box.append(h('button', { type: 'button', dataset: { v }, 'aria-pressed': String(isOn(v)), ...dis, onclick: () => {
          if (q.type === 'multi') { const set = new Set(answers[q.id] || []); if (set.has(v)) set.delete(v); else set.add(v); setVal(q, [...set]); } else setVal(q, answers[q.id] === v ? '' : v);
          paint();
        } }, label));
      }
      return box;
    }
    /* links and list: rows of inputs, Enter adds the next row */
    const max = q.max || (q.type === 'links' ? 5 : 20);
    const isLinks = q.type === 'links';
    let rows = Array.isArray(cur) && cur.length ? cur.slice() : [''];
    const wrap = h('div', { class: 'q-rows' });
    const sync = () => setVal(q, rows.slice());
    const draw = (focus) => {
      wrap.replaceChildren(...rows.map((val, i) => {
        const inp = h('input', { class: 'input', type: isLinks ? 'url' : 'text', inputmode: isLinks ? 'url' : undefined, autocomplete: 'off', autocapitalize: 'none', maxlength: isLinks ? 500 : 200, 'aria-label': q.label + ' ' + (i + 1), placeholder: isLinks ? 'https://' : (q.placeholder || ''), ...dis });
        inp.value = val;
        inp.addEventListener('input', () => { rows[i] = inp.value; sync(); });
        inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); if (rows.length < max && rows[i].trim()) { rows.splice(i + 1, 0, ''); draw(i + 1); } } });
        const rm = rows.length > 1 || val ? h('button', { class: 'iconbtn rm', type: 'button', 'aria-label': 'Remove', ...dis, onclick: () => { rows.splice(i, 1); if (!rows.length) rows = ['']; sync(); draw(Math.max(0, i - 1)); } }, icon('x', 18)) : null;
        if (focus === i) setTimeout(() => inp.focus(), 0);
        return h('div', { class: 'q-row' }, inp, rm);
      }), rows.length < max ? h('button', { class: 'btn ghost sm', type: 'button', ...dis, onclick: () => { rows.push(''); draw(rows.length - 1); } }, icon('plus', 16), isLinks ? 'Add another link' : 'Add another') : h('p', { class: 'hint' }, 'That is the most you can add here.'));
    };
    draw(-1);
    return wrap;
  }

  function question(q) {
    const altOn = q.alt && answers[F.altKey(q)] === 'yes';
    const ctl = control(q, altOn);
    const altBox = q.alt ? h('label', { class: 'check q-alt' }, h('input', { type: 'checkbox', checked: altOn, onchange: (e) => {
      if (e.target.checked) answers[F.altKey(q)] = 'yes'; else delete answers[F.altKey(q)];
      changed(); renderSection(false);
    } }), q.alt) : null;
    return h('div', { class: 'field q' + (altOn ? ' is-off' : '') },
      h('label', { id: 'lab-' + q.id, for: ['text', 'long'].includes(q.type) ? 'q-' + q.id : undefined }, q.label, q.required ? h('span', { class: 'req' }, 'Required') : null),
      q.hint ? h('p', { class: 'hint', id: 'hint-' + q.id }, q.hint) : null, ctl, altBox);
  }

  const body = h('div', { class: 'form-body' });
  const missBox = h('div', { class: 'banner danger', role: 'alert', hidden: true });

  function renderSection(scroll) {
    const s = F.SECTIONS[idx];
    const last = idx === F.SECTIONS.length - 1;
    const prog = F.progress(answers);
    const dots = h('div', { class: 'form-dots', role: 'group', 'aria-label': 'Sections' }, ...F.SECTIONS.map((x, i) => h('button', { type: 'button', class: i === idx ? 'on' : prog[i].answered ? 'some' : '', 'aria-label': 'Section ' + (i + 1) + ': ' + x.title, 'aria-current': i === idx ? 'step' : undefined, onclick: async () => { idx = i; renderSection(true); } })));
    missBox.hidden = true;
    body.replaceChildren(
      h('p', null, h('button', { class: 'btn ghost sm', type: 'button', id: 'form-back', onclick: later }, icon('chevL', 16), 'Back to my project')),
      opts.welcome && idx === 0 ? h('div', { class: 'welcome' }, h('h1', null, opts.welcome.title), h('p', null, opts.welcome.text)) : null,
      h('div', { class: 'form-top' }, h('div', { class: 'form-step' }, 'Section ' + (idx + 1) + ' of ' + F.SECTIONS.length), status),
      h('div', { class: 'bar done thin', role: 'progressbar', 'aria-valuemin': '1', 'aria-valuemax': String(F.SECTIONS.length), 'aria-valuenow': String(idx + 1), 'aria-label': 'Form progress' }, h('i', { style: 'width:' + Math.round(((idx + 1) / F.SECTIONS.length) * 100) + '%' })),
      dots,
      h('div', { class: 'pw-note' }, icon('lock', 18), h('div', null, h('strong', null, 'Do not type passwords here. '), 'We will ask for access safely later.')),
      h('h2', { class: 'form-title' }, s.title),
      h('p', { class: 'muted form-why' }, s.why),
      h('div', { class: 'qs' }, ...s.questions.map(question)),
      missBox,
      h('div', { class: 'form-nav' },
        idx > 0 ? h('button', { class: 'btn ghost', type: 'button', onclick: async () => { idx--; renderSection(true); } }, icon('chevL', 18), 'Back') : h('span'),
        last ? h('button', { class: 'btn lampbtn', type: 'button', onclick: submit }, 'Send my answers') : h('button', { class: 'btn', type: 'button', onclick: async () => { idx++; renderSection(true); } }, 'Next', icon('chevR', 18))),
      h('div', { class: 'form-later' }, h('button', { class: 'btn ghost', type: 'button', onclick: later }, 'Save and finish later'), h('p', { class: 'hint' }, 'Your answers save as you go. Come back any time and pick up where you stopped.')));
    flush();
    if (scroll) window.scrollTo(0, 0);
  }

  const settle = async () => { for (let i = 0; i < 60 && saving; i++) await new Promise((r) => setTimeout(r, 100)); await flush(); for (let i = 0; i < 60 && saving; i++) await new Promise((r) => setTimeout(r, 100)); };
  async function later() {
    await settle();
    if (dirty) { toast('Not saved yet. Check your signal and try again.', { error: true }); return; }
    dead = true; opts.onExit();
  }
  async function submit() {
    await settle();
    const missing = F.missingRequired(answers);
    if (missing.length) {
      missBox.hidden = false;
      missBox.replaceChildren(icon('alert'), h('div', null, h('strong', null, 'A few answers are still needed before you can send this.'),
        h('ul', { class: 'ans-list' }, ...missing.map((m) => h('li', null, h('button', { class: 'linkbtn', type: 'button', onclick: () => { idx = F.SECTIONS.findIndex((x) => x.id === m.section); renderSection(true); } }, m.label))))));
      missBox.scrollIntoView({ block: 'center' });
      return;
    }
    if (!(await confirmDialog({ title: 'Send your answers?', message: 'We will read them and start on your project. If you need to change something after this, message us on WhatsApp or Instagram and we will open it up again.', confirmLabel: 'Send my answers' }))) return;
    try { await opts.submit(JSON.parse(JSON.stringify(answers))); dead = true; clearTimeout(timer); } catch (e) {
      if (e.data && e.data.missing) { renderSection(false); }
      toast(e.message, { error: true });
    }
  }

  renderSection(false);
  host.replaceChildren(body);
  return () => { dead = true; clearTimeout(timer); clearTimeout(retry); };
}
