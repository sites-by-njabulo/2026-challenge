'use strict';
/* The Content page: one post a day until 31 December 2026. Owner only: every route here uses the default of route(), which is owner session only,
   so a client session gets 403 on all of them.

   A day is YYYY-MM-DD in the owner's own timezone (the same "my day" the rest of the app uses, which rolls over at day_start_hour).
   A post moves along Idea, Script, Filmed, Edited, Posted. Saturday and Sunday are content days with a small checklist (Saturday: Script, Film.
   Sunday: Script, Film, Edit); the ticks are kept per day in content_days. Weekdays are posting only. */
const Lib = require('../public/lib.js');

const PLAN_START = '2026-12-03';
const PLAN_END = '2026-12-31';
const STATUSES = ['idea', 'script', 'filmed', 'edited', 'posted'];
const STATUS_LABEL = { idea: 'Idea', script: 'Script', filmed: 'Filmed', edited: 'Edited', posted: 'Posted' };
/* what the one tap does from each status */
const NEXT_LABEL = { idea: 'Script it', script: 'Film it', filmed: 'Edit it', edited: 'Post it', posted: null };
const STEP_LABEL = { script: 'Script', film: 'Film', edit: 'Edit' };
const WEEKEND_STEPS = { 6: ['script', 'film'], 0: ['script', 'film', 'edit'] }; // Saturday, Sunday
const DAY_NAME = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const DEFAULT_PLATFORMS = ['Instagram', 'YouTube Shorts', 'TikTok', 'Facebook'];
/* His finished videos (folder names in the video editor), newest first. Seeded as Edited by the button on the page, never by itself. */
const FINISHED = ['Multiple Google Business Profiles', 'Three Google ranking factors', 'One page per service per town', 'Check your top 3 competitors', 'Embed Google Map on your website',
  '90 days to rank on Google Maps', 'Getting reviews', 'Reply to every review', 'Location pages', '10 ways to market your business', 'Geotagged photos', 'Google profile performance'];

const validDay = (s) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || ''));
  if (!m) return false;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3];
};
const planDays = () => { const out = []; for (let d = PLAN_START; d <= PLAN_END; d = Lib.addDaysKey(d, 1)) out.push(d); return out; };

function register(ctx) {
  const { route, db, HttpError, bad, clean, nowIso, getSettings, nowFrom } = ctx;
  const todayOf = async (now) => { const s = await getSettings(); return Lib.myDayKey(now, s.my_timezone, s.day_start_hour); };

  const cleanText = (v, max, what, required) => {
    const t = clean(v);
    if (!t) { if (required) throw bad('Type ' + what + '.'); return null; }
    if (t.length > max) throw bad('That ' + what + ' is too long (the limit is ' + max + ' characters).');
    return t;
  };
  const cleanDay = (v) => {
    if (!validDay(v)) throw bad('Pick a real date.');
    if (v < PLAN_START || v > PLAN_END) throw bad('The plan runs from 3 Dec to 31 Dec 2026. Pick a day in that range.');
    return v;
  };
  const parseList = (txt) => { try { const a = JSON.parse(txt); return Array.isArray(a) ? a.map(String) : []; } catch (e) { return []; } };

  async function getPlatforms() {
    const r = await db.get("SELECT value FROM settings WHERE key = 'content_platforms'");
    const list = r ? parseList(r.value) : [];
    return list.length ? list : DEFAULT_PLATFORMS.slice();
  }
  function cleanPlatforms(v) {
    if (!Array.isArray(v)) throw bad('Platforms must be a list.');
    const out = [];
    for (const p of v) {
      const t = String(p == null ? '' : p).trim();
      if (!t) continue;
      if (t.length > 24) throw bad('A platform name is too long (the limit is 24 characters).');
      if (!out.some((x) => x.toLowerCase() === t.toLowerCase())) out.push(t);
    }
    if (!out.length) throw bad('Keep at least one platform.');
    if (out.length > 8) throw bad('Keep it to 8 platforms or fewer.');
    return out;
  }

  const view = (r) => ({ id: Number(r.id), day: r.day, title: r.title, hook: r.hook, status: r.status, status_label: STATUS_LABEL[r.status], link: r.link, platforms: parseList(r.platforms),
    position: Number(r.position), next_label: NEXT_LABEL[r.status], can_back: r.status !== 'idea' });

  /* the whole picture: today, the 29 days, the counts. Everything the page needs in one read. */
  async function overview(now) {
    const today = await todayOf(now);
    const rows = await db.all('SELECT * FROM content_posts ORDER BY day ASC, position ASC, id ASC');
    const stepRows = await db.all('SELECT day, steps FROM content_days');
    const stepsBy = Object.fromEntries(stepRows.map((r) => [r.day, parseList(r.steps)]));
    const posts = rows.map(view);
    const by = {};
    for (const p of posts) (by[p.day] = by[p.day] || []).push(p);
    const days = planDays().map((day) => {
      const wd = Lib.weekdayOfKey(day);
      const keys = WEEKEND_STEPS[wd] || null;
      return { day, weekday: wd, weekday_name: DAY_NAME[wd], content_day: !!keys, is_today: day === today, is_past: day < today,
        steps: keys ? keys.map((k) => ({ key: k, label: STEP_LABEL[k], done: (stepsBy[day] || []).includes(k) })) : [], posts: by[day] || [] };
    });
    const postedDays = new Set(posts.filter((p) => p.status === 'posted' && p.day >= PLAN_START && p.day <= PLAN_END).map((p) => p.day));
    /* streak: days in a row with a Posted post, counted back from today (or from yesterday while today is not posted yet, so the morning does not read as zero) */
    let streak = 0;
    for (let d = postedDays.has(today) ? today : Lib.addDaysKey(today, -1); postedDays.has(d); d = Lib.addDaysKey(d, -1)) streak++;
    /* ready for next week: of the days of the coming Monday to Sunday that are in the plan, how many have a post that is Edited or Posted */
    const monday = Lib.addDaysKey(Lib.mondayOf(today), 7);
    const week = []; for (let i = 0; i < 7; i++) week.push(Lib.addDaysKey(monday, i));
    const inPlan = week.filter((d) => d >= PLAN_START && d <= PLAN_END);
    const ready = inPlan.filter((d) => (by[d] || []).some((p) => p.status === 'edited' || p.status === 'posted')).length;
    return { now: now.toISOString(), today, start: PLAN_START, end: PLAN_END, in_plan: today >= PLAN_START && today <= PLAN_END, statuses: STATUSES.map((s) => ({ id: s, label: STATUS_LABEL[s] })),
      platforms: await getPlatforms(), days, total_days: days.length, posted_days: postedDays.size, streak,
      ready: { from: monday, to: Lib.addDaysKey(monday, 6), done: ready, of: inPlan.length },
      finished_videos: FINISHED.length };
  }

  route('GET', '/api/content', async (c) => overview(nowFrom(c.query)));

  const one = async (id) => {
    const r = await db.get('SELECT * FROM content_posts WHERE id = ?', id);
    if (!r) throw new HttpError(404, 'Post not found');
    return r;
  };
  const answer = async (id, c) => ({ post: view(await one(id)), overview: await overview(nowFrom(c.query)) });

  /* A new post. The first one on a day is that day's main post, any more on the same day are extras. */
  route('POST', '/api/content/posts', async (c) => {
    const b = c.body || {};
    const day = cleanDay(b.day);
    const title = cleanText(b.title, 200, 'a topic', true);
    const hook = cleanText(b.hook, 300, 'hook');
    const link = cleanText(b.link, 500, 'link');
    const status = b.status === undefined ? 'idea' : b.status;
    if (!STATUSES.includes(status)) throw bad('Status must be idea, script, filmed, edited or posted.');
    const last = await db.get('SELECT MAX(position) AS p FROM content_posts WHERE day = ?', day);
    const position = last && last.p != null ? Number(last.p) + 1 : 0;
    const res = await db.run('INSERT INTO content_posts(day, title, hook, status, link, platforms, position, created_at, updated_at) VALUES(?,?,?,?,?,?,?,?,?) RETURNING id', day, title, hook, status, link, '[]', position, nowIso(), nowIso());
    return answer(Number(res.rows[0].id), c);
  });

  /* Edit a post, or move it one step: move 'next' or 'back'. */
  route('PATCH', '/api/content/posts/:id', async (c) => {
    const id = Number(c.params.id);
    const cur = await one(id);
    const b = c.body || {};
    let status = cur.status;
    if (b.move !== undefined) {
      const i = STATUSES.indexOf(cur.status);
      if (b.move === 'next') { if (i >= STATUSES.length - 1) throw new HttpError(409, 'This post is already posted.'); status = STATUSES[i + 1]; }
      else if (b.move === 'back') { if (i <= 0) throw new HttpError(409, 'This post is still at the first step.'); status = STATUSES[i - 1]; }
      else throw bad('Move must be next or back.');
    } else if (b.status !== undefined) {
      if (!STATUSES.includes(b.status)) throw bad('Status must be idea, script, filmed, edited or posted.');
      status = b.status;
    }
    const title = 'title' in b ? cleanText(b.title, 200, 'a topic', true) : cur.title;
    const hook = 'hook' in b ? cleanText(b.hook, 300, 'hook') : cur.hook;
    const link = 'link' in b ? cleanText(b.link, 500, 'link') : cur.link;
    let platforms = cur.platforms;
    if ('platforms' in b) {
      if (!Array.isArray(b.platforms) || b.platforms.length > 12 || b.platforms.some((p) => typeof p !== 'string' || p.length > 24)) throw bad('Platforms must be a short list of names.');
      platforms = JSON.stringify([...new Set(b.platforms)]);
    }
    let day = cur.day;
    if ('day' in b && b.day !== cur.day) {
      day = cleanDay(b.day);
      const last = await db.get('SELECT MAX(position) AS p FROM content_posts WHERE day = ?', day);
      const position = last && last.p != null ? Number(last.p) + 1 : 0;
      await db.run('UPDATE content_posts SET position = ? WHERE id = ?', position, id);
    }
    await db.run('UPDATE content_posts SET day = ?, title = ?, hook = ?, status = ?, link = ?, platforms = ?, updated_at = ? WHERE id = ?', day, title, hook, status, link, platforms, nowIso(), id);
    return answer(id, c);
  });

  route('DELETE', '/api/content/posts/:id', async (c) => {
    const id = Number(c.params.id);
    await one(id);
    await db.run('DELETE FROM content_posts WHERE id = ?', id);
    return { ok: true, overview: await overview(nowFrom(c.query)) };
  });

  /* A weekend step ticked or unticked: { day, step, done } */
  route('PUT', '/api/content/steps', async (c) => {
    const b = c.body || {};
    const day = cleanDay(b.day);
    const allowed = WEEKEND_STEPS[Lib.weekdayOfKey(day)];
    if (!allowed) throw bad('Only Saturday and Sunday have a checklist.');
    if (!allowed.includes(b.step)) throw bad('Saturday has Script and Film. Sunday has Script, Film and Edit.');
    const cur = await db.get('SELECT steps FROM content_days WHERE day = ?', day);
    const set = new Set(cur ? parseList(cur.steps) : []);
    if (b.done === false) set.delete(b.step); else set.add(b.step);
    const steps = JSON.stringify(allowed.filter((k) => set.has(k)));
    await db.run('INSERT INTO content_days(day, steps, updated_at) VALUES(?,?,?) ON CONFLICT(day) DO UPDATE SET steps = excluded.steps, updated_at = excluded.updated_at', day, steps, nowIso());
    return { overview: await overview(nowFrom(c.query)) };
  });

  route('PUT', '/api/content/platforms', async (c) => {
    const list = cleanPlatforms((c.body || {}).platforms);
    await db.run("INSERT INTO settings(key, value) VALUES('content_platforms', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", JSON.stringify(list));
    return { overview: await overview(nowFrom(c.query)) };
  });

  /* The button "Fill the plan with my finished videos". Each video goes on the next free day after today, as Edited. A day that already has a post is not touched,
     and a video that is already in the plan (same title) is not added twice, so pressing it again does nothing. */
  route('POST', '/api/content/seed', async (c) => {
    const now = nowFrom(c.query);
    const today = await todayOf(now);
    const rows = await db.all('SELECT day, title FROM content_posts');
    const usedDays = new Set(rows.map((r) => r.day));
    const titles = new Set(rows.map((r) => r.title.toLowerCase()));
    let day = Lib.addDaysKey(today, 1);
    if (day < PLAN_START) day = PLAN_START;
    const added = []; let already = 0, noRoom = 0;
    for (const name of FINISHED) {
      if (titles.has(name.toLowerCase())) { already++; continue; }
      while (day <= PLAN_END && usedDays.has(day)) day = Lib.addDaysKey(day, 1);
      if (day > PLAN_END) { noRoom++; continue; }
      await db.run('INSERT INTO content_posts(day, title, hook, status, link, platforms, position, created_at, updated_at) VALUES(?,?,?,?,?,?,?,?,?)', day, name, null, 'edited', name, '[]', 0, nowIso(), nowIso());
      usedDays.add(day); added.push({ day, title: name });
    }
    return { added, already_in_plan: already, no_room: noRoom, overview: await overview(now) };
  });
}

module.exports = { register, PLAN_START, PLAN_END, FINISHED };
