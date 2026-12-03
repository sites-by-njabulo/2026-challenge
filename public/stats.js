import { h, Lib, api, toast, fmtDay, relDay, money, loc } from './ui.js';

/* The Pipeline board. (The old Stats page was taken off the app on 2026-12-03; its numbers still come from /api/stats.) */
export async function renderPipeline(view) {
  let p;
  try { p = await api('GET', '/api/pipeline'); } catch (e) { view.append(h('div', { class: 'empty' }, e.message)); return; }
  const g = p.goal;
  view.append(
    h('div', { class: 'page-head' }, h('div', null, h('h1', null, 'Pipeline'), h('p', { class: 'sub' }, 'Every lead by stage. Booked calls and deals are set on the lead page.')), h('div', { class: 'actions' }, h('a', { class: 'btn ghost', href: '#/settings' }, 'Edit goal'))),
    h('div', { class: 'goal' },
      h('div', null, h('div', { class: 'label', style: 'text-transform:uppercase;letter-spacing:.08em;font-size:12px;font-weight:600;margin-bottom:8px' }, 'Signed toward goal by ' + fmtDay(g.date)),
        h('div', { class: 'amt' }, money(g.signed), h('small', null, ' of ' + money(g.amount))),
        h('div', { class: 'bar' + (g.pct >= 100 ? ' done' : ''), style: 'margin-top:14px', role: 'progressbar', 'aria-label': 'Goal progress', 'aria-valuenow': g.pct, 'aria-valuemin': 0, 'aria-valuemax': 100 }, h('i', { style: 'width:' + g.pct + '%' }))),
      h('div', { class: 'goal-stats' },
        h('div', null, h('b', null, money(g.deposits)), 'Deposits collected'), h('div', null, h('b', null, money(g.pipeline)), 'Open deals (' + g.pipeline_count + ')'),
        h('div', null, h('b', null, g.days_left), 'Days left'), h('div', null, h('b', null, money(g.needed_per_day)), 'Needed per day'))),
    h('div', { class: 'board' }, ...p.board.map((st) => {
      const list = p.columns[st];
      return h('div', { class: 'col' }, h('h3', null, h('span', null, Lib.STATUS_LABEL[st]), h('span', { class: 'mono muted' }, p.counts[st])),
        st === 'follow_up' && p.counts[st] ? h('div', { class: 'small', style: 'padding:8px 0 0' }, h('a', { href: '#/followups', class: 'linkbtn' }, 'Open the full follow-up list')) : null,
        ...(list.length ? list.slice(0, 60).map((l) => h('a', { class: 'card', href: '#/lead/' + l.id }, h('div', { class: 'nm' }, l.business_name, l.opted_out ? [' ', h('span', { class: 'chip optout flat' }, 'Opted out')] : ''),
          h('div', { class: 'muted small' }, [l.owner_name, l.trade, loc(l)].filter(Boolean).join(' · ')),
          l.deal_value ? h('div', { class: 'small mono' }, money(l.deal_value)) : '', !l.opted_out && l.next_followup ? h('div', { class: 'small ' + (l.next_followup < p.today ? 'err' : 'muted') }, 'Follow-up: ' + relDay(l.next_followup, p.today)) : '')) : [h('div', { class: 'empty muted small' }, 'None')]),
        p.counts[st] > list.length ? h('div', { class: 'small', style: 'padding-top:10px' }, '+ ' + (p.counts[st] - list.length) + ' more. ', h('a', { href: '#/leads?status=' + st }, 'See them in Leads')) : '');
    })),
    h('p', { class: 'hint', style: 'margin-top:28px' }, 'Not on the board: ', h('a', { href: '#/leads?status=new', class: 'linkbtn' }, p.counts.new + ' new leads'), ' and ', h('a', { href: '#/leads?status=not_interested', class: 'linkbtn' }, p.counts.not_interested + ' not interested'), '.'));
}
void toast;
