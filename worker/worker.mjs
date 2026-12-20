// TDIU Jadval (@tdiujadval_bot) — Cloudflare Worker (free plan).
// Handles Telegram updates (webhook) and a few internal endpoints used by the GitHub Action.
//
// Two kinds of users in private chats (chats.role): 'student' follows a group, 'teacher' follows
// one teacher from the EduPage list. Either way the chosen id is kept in chats.group_id /
// group_name, so alerts, weekly posts and reminders work the same for both.
//
// Settings (Cloudflare → Worker → Settings → Variables):
//   BOT_TOKEN   (secret)  token from @BotFather
//   ADMIN_KEY   (secret)  any long random password; the same value goes into GitHub secrets
//   SITE_URL    (text)    your GitHub Pages address, e.g. https://yourname.github.io/tsue-timetable-bot
//   DB          (D1 binding) a D1 database (tables are created automatically)
//   GITHUB_PAT  (secret, optional) fine-grained token, "Actions: read and write" on this repo only —
//               lets a Cloudflare Cron Trigger wake up the GitHub Action reliably (see `scheduled` below)
//   GITHUB_REPO (text, optional) "yourname/tsue-timetable-bot" — required together with GITHUB_PAT
//   ADMIN_BOT_TOKEN (secret, optional) token of the separate admin bot (@tdiujadval_admin_bot): statistics, feedback answers and
//                   announcements then live there, and the student bot carries no admin features. Its webhook is set up by itself.
//   ADMIN_CHAT_ID (text, optional) your own numeric Telegram id — when set, every /feedback message is
//               forwarded to you instantly as a DM (in addition to being stored, for the stats workflow).
//               Message @userinfobot on Telegram to get your numeric id, then start this bot yourself first.

import {
  LANGS, T as TEXTS, tr, esc, langFromCode, tashkentNow, addDays, weekday, mondayOf,
  fmtDay, fmtWeek, fmtWeekCaption, fmtWhere, whereIs, hhmm, parseClock, setSubjects, ymd, displayMonday, weekImgPath, noTimetable, bcMessage, BC_CAPTION_MAX, AUTHOR, ttEnd,
} from '../src/shared.mjs';
import { ft, fmtFriends, FRIENDS_MAX } from '../src/friends.mjs';
import { prettyBody } from '../src/pretty.mjs';
import { approveAt, banAt, cleanTaskText, hideAt, lessonDates, nextLessons, subjectKey, subjectsOf, taskState, taskTx, validDay, TASKS_PER_DAY, TASK_KEEP_DAYS, TASK_HORIZON } from '../src/tasks.mjs';
import { holidayKeyboard, holidayRest, holidayRestText } from '../src/holiday.mjs';
import { lw as lessonWords, voteRow, jokeId, tasteOf, applyVote, nextJoke, jokeList, jokePool, jokeText, jokeHtml, isTeacherKey, paragraphs, lessonRunPlan, clock } from '../src/lessons.mjs';

const PAGE = 36; // groups per page in the picker (3 columns × 12 rows); bigger courses are split by direction first
const TPAGE = 16; // teachers per page in the picker
// Version of the reply keyboard (the buttons under the message box). Chats that have an older one get the new keyboard
// once, together with a short "what's new" note, the next time they write to the bot.
const KB_VERSION = 4; // 3: the 👥 Do'stlar button; 4: one smart «📅 Jadval» button instead of Bugun + Ertaga
const CALENDAR_ENABLED = false; // the /calendar command + button are hidden for now; flip to true to bring them back

// Headers added to EVERY response: nothing here is meant to be framed, sniffed, cached or leak a referrer.
const SECURITY_HEADERS = {
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'referrer-policy': 'no-referrer',
  'content-security-policy': "default-src 'none'; frame-ancestors 'none'",
  'strict-transport-security': 'max-age=31536000',
  'cache-control': 'no-store',
};
function withSecurityHeaders(res) {
  const headers = new Headers(res.headers);
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) headers.set(k, v);
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}

export default {
  async fetch(request, env, ctx) {
    return withSecurityHeaders(await route(request, env, ctx));
  },

  // GitHub's own `schedule:` trigger is "best effort" and can silently go quiet for hours on a
  // low-traffic public repo (a known GitHub Actions limitation, not a bug in our workflow) — so
  // instead of trusting it alone, Cloudflare's own Cron Trigger (reliable, free, up to once a
  // minute) calls this on its schedule and nudges the GitHub Action awake via the API. Configure
  // a Cron Trigger for this Worker in the dashboard and set GITHUB_PAT + GITHUB_REPO to turn it
  // on; without them this quietly does nothing, so it's safe to leave unconfigured.
  async scheduled(event, env, ctx) {
    const at = event?.scheduledTime || Date.now();
    await Promise.all([
      timetableTick(env, at).catch((e) => console.error('timetable tick', e?.message)),
      lessonsTick(env, at).catch((e) => console.error('lessons tick', e?.message)),
      ensureAbout(env).catch((e) => console.warn('about', e?.message)),
      dailySnapshot(env, at).catch((e) => console.warn('snapshot', e?.message)),
      tasksTick(env, at).catch((e) => console.warn('tasks tick', e?.message)),
    ]);
  },
};

/**
 * The author's name on the bot's profile — once per ABOUT_VERSION (then a single cached flag per Worker instance).
 * Texts set by hand in BotFather are kept: the author line is ADDED to them when it fits Telegram's limit
 * (512 for the description shown in an empty chat, 120 for the profile's "about"); only an empty text is filled in.
 */
const ABOUT_VERSION = '1';
let aboutDone = false;
async function ensureAbout(env) {
  if (aboutDone || !env.BOT_TOKEN) return;
  const D = await db(env);
  if ((await D.prepare("SELECT v FROM admin_state WHERE k = 'about'").first())?.v === ABOUT_VERSION) { aboutDone = true; return; }
  const has = (t) => /Xolmamatov|Холмаматов|Kholmamatov/i.test(t || '');
  let ok = true; // a failed call (Telegram down, flood limit) → try again on a later tick
  for (const lang of [undefined, 'ru', 'en']) {
    const a = lang ? AUTHOR[lang] : AUTHOR.uz;
    const line = lang === 'ru' ? `👨‍💻 Автор: ${a} (${AUTHOR.handle})` : lang === 'en' ? `👨‍💻 Made by ${a} (${AUTHOR.handle})` : `👨‍💻 Muallif: ${a} (${AUTHOR.handle})`;
    const cur = (await tg(env, 'getMyDescription', lang ? { language_code: lang } : {}))?.result?.description || '';
    if (!has(cur) && (cur || !lang)) {
      const description = cur ? (cur.length + line.length + 2 <= 512 ? `${cur}\n\n${line}` : null) : ABOUT_DEFAULT + '\n\n' + line;
      if (description) ok = (await tg(env, 'setMyDescription', { description, ...(lang ? { language_code: lang } : {}) }))?.ok && ok;
    }
    const short = (await tg(env, 'getMyShortDescription', lang ? { language_code: lang } : {}))?.result?.short_description || '';
    if (!has(short) && (short || !lang)) {
      const tail = lang === 'ru' ? ` Автор: ${a}` : lang === 'en' ? ` By ${a}` : ` Muallif: ${a}`;
      const short_description = short && short.length + tail.length <= 120 ? short + tail : (lang ? null : ABOUT_SHORT);
      if (short_description) ok = (await tg(env, 'setMyShortDescription', { short_description, ...(lang ? { language_code: lang } : {}) }))?.ok && ok;
    }
  }
  if (!ok) return;
  await D.prepare("INSERT OR REPLACE INTO admin_state (k, v) VALUES ('about', ?)").bind(ABOUT_VERSION).run();
  aboutDone = true;
}
const ABOUT_DEFAULT = "📅 TDIU talabalari va o'qituvchilari uchun dars jadvali.\n\n• Bugungi va ertangi darslar — bir bosishda\n• Jadval o'zgarsa — darhol xabar\n• Darsdan 11 daqiqa oldin eslatma\n• Bo'sh xonalar va «Ustoz qayerda?»\n• Do'stlar: kim qayerda, qachon birga bo'shsiz";
const ABOUT_SHORT = "TDIU dars jadvali: o'zgarishlar, eslatmalar, bo'sh xonalar. Muallif: Xolmamatov Shavkat";

/**
 * The main workflow (EduPage check, evening reminders, announcements): at most every 9 minutes in the day. At night
 * (22:00–05:00 Tashkent) nothing changes on EduPage and nobody needs an instant alert, so it runs once an hour — plus
 * right after a chat's own "tomorrow's classes" time (someone may have set it to 22:30 or 23:00), so that message stays on time,
 * and when an announcement is due to be deleted ("⏳ delete after N hours").
 */
async function timetableTick(env, at) {
  if (!env.GITHUB_PAT || !env.GITHUB_REPO) return;
  const D = await db(env);
  const last = Number((await D.prepare("SELECT v FROM admin_state WHERE k = 'tt_tick'").first())?.v || 0);
  if (at - last < 9 * 60e3) return;
  const h = tashkentNow(at).getUTCHours();
  if ((h >= 22 || h < 5) && at - last < 60 * 60e3 && !(await reminderDueSince(D, last, at)) && !(await somethingToDelete(D, at + 60e3))) return;
  await D.prepare("INSERT OR REPLACE INTO admin_state (k, v) VALUES ('tt_tick', ?)").bind(String(at)).run();
  if (!(await dispatchWorkflow(env))) await D.prepare("INSERT OR REPLACE INTO admin_state (k, v) VALUES ('tt_tick', ?)").bind(String(last)).run(); // retry next tick
}

/** Is any message due to be deleted by now (end-of-day messages, "⏳ N hours" announcements)? Three indexed lookups. */
async function somethingToDelete(D, now) {
  const [a, b, c] = await D.batch([
    D.prepare("SELECT 1 x FROM admin_state WHERE k >= 'pend:' AND k <= ? LIMIT 1").bind(`pend:${String(Math.floor(now)).padStart(15, '0')}:~`),
    D.prepare('SELECT 1 x FROM broadcasts WHERE del_at IS NOT NULL AND del_at <= ? AND purged_at IS NULL LIMIT 1').bind(now),
    D.prepare('SELECT 1 x FROM eph WHERE del_at <= ? LIMIT 1').bind(now),
  ]);
  return [a, b, c].some((r) => r.results?.length);
}

/** Does any chat's daily reminder time (remind_at, minutes after midnight in Tashkent) fall after `fromMs` and up to `toMs`? */
async function reminderDueSince(D, fromMs, toMs) {
  const m = (ms) => { const t = tashkentNow(ms); return t.getUTCHours() * 60 + t.getUTCMinutes(); };
  const a = m(Math.max(fromMs, toMs - 3 * 3600e3)), b = m(toMs);
  const q = (x, y) => D.prepare('SELECT 1 FROM chats WHERE remind_at > ? AND remind_at <= ? LIMIT 1').bind(x, y).first();
  return Boolean(a <= b ? await q(a, b) : (await q(a, 1440)) || (await q(-1, b))); // (the window may cross midnight)
}

/**
 * The lesson reminders run as their own small workflow (lessons.yml), only at fixed moments of the school day (lessonRunPlan:
 * exactly 11 minutes before each class, 10 minutes after it starts, after it ends). On each cron tick the Worker looks ahead to
 * the next tick, and a moment that falls before it (plus a few minutes, so GitHub has time to start the job) is handed to the
 * workflow now; the workflow waits for that exact minute and runs once. The day's plan is worked out once (kept in the database),
 * and outside school hours, at night and on Sundays the tick does nothing at all — not even a database write.
 */
const LR_LEAD = 5; // minutes: a moment this close after the next tick is dispatched already now
async function lessonsTick(env, at) {
  if (!env.GITHUB_PAT || !env.GITHUB_REPO) return;
  const tn = tashkentNow(at);
  if (weekday(tn) === 6) return; // Sunday
  const nowMin = tn.getUTCHours() * 60 + tn.getUTCMinutes() + tn.getUTCSeconds() / 60;
  if (nowMin < 6 * 60 || nowMin > 23 * 60) return; // no classes at night: no work at all
  const dayKey = ymd(tn);
  const D = await db(env);
  const st = JSON.parse((await D.prepare("SELECT v FROM admin_state WHERE k = 'lr_plan'").first())?.v || 'null');
  const state = st && st.day === dayKey && Array.isArray(st.plan) ? st : { day: dayKey, done: [], gap: st?.gap || 10, last: null, plan: null };
  if (!state.plan) {
    const index = await getIndex(env).catch(() => null);
    if (!index) return; // try again next tick
    state.plan = lessonRunPlan(index.periods || []);
  }
  const gapBefore = state.gap;
  if (state.last != null && nowMin > state.last && nowMin - state.last <= 30) state.gap = Math.min(30, Math.max(1, Math.round(nowMin - state.last))); // how often the cron fires
  const changedGap = state.gap !== gapBefore || !st || st.day !== dayKey;
  state.last = nowMin;
  // every planned moment from now until the next tick (plus the lead), not handed out yet today (a moment just missed still runs)
  const due = state.plan.filter((m) => m >= nowMin - 5 && m <= nowMin + state.gap + LR_LEAD && !state.done.includes(m));
  // Nothing to hand out and nothing new to remember: skip the write, except to keep `last` fresh while classes are on
  const first = state.plan[0] ?? 0, lastM = state.plan[state.plan.length - 1] ?? 0;
  const active = nowMin >= first - state.gap - LR_LEAD - 15 && nowMin <= lastM + 5;
  let sent = false;
  for (const m of due) {
    if (await dispatchWorkflow(env, 'lessons.yml', { at: clock(m) })) { state.done.push(m); sent = true; }
  }
  if (sent || changedGap || active) await D.prepare("INSERT OR REPLACE INTO admin_state (k, v) VALUES ('lr_plan', ?)").bind(JSON.stringify(state)).run();
}

async function dispatchWorkflow(env, file = 'timetable.yml', inputs = null) {
  if (!env.GITHUB_PAT || !env.GITHUB_REPO) return false;
  // GITHUB_API exists only so the local tests can catch the dispatch; honoured for localhost alone (the PAT goes with it)
  const api = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(String(env.GITHUB_API || '')) ? env.GITHUB_API : 'https://api.github.com';
  const res = await fetch(`${api}/repos/${env.GITHUB_REPO}/actions/workflows/${file}/dispatches`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${env.GITHUB_PAT}`,
      Accept: 'application/vnd.github+json',
      'Content-Type': 'application/json',
      'User-Agent': 'tdiu-jadval-cron',
    },
    body: JSON.stringify(inputs ? { ref: 'main', inputs } : { ref: 'main' }),
  });
  const body = res.ok ? '' : await res.text().catch(() => '');
  if (!res.ok) console.error('GitHub dispatch failed:', res.status, body);
  await noteGithubHealth(env, res.ok, res.status, body).catch(() => {});
  return res.ok;
}

/**
 * When the GitHub wake-up starts failing (an expired token, missing "Actions: write", a renamed repo…), nothing else shows it:
 * the bot keeps answering, but reminders and alerts quietly stop. So the first failure is remembered and the admin is told once
 * (and once more when it works again); the 📊 stats show it too. Only the change of state writes to the database, and the
 * write itself decides who tells (two ticks failing at once still send one message).
 */
async function noteGithubHealth(env, ok, status, body) {
  const D = await db(env);
  const prev = JSON.parse((await D.prepare("SELECT v FROM admin_state WHERE k = 'gh_err'").first())?.v || 'null');
  if (ok === !prev) return; // nothing changed
  const tell = (text) => env.ADMIN_CHAT_ID && (env.ADMIN_BOT_TOKEN ? atg : tg)(env, 'sendMessage', { chat_id: Number(env.ADMIN_CHAT_ID), text, parse_mode: 'HTML' }).catch(() => {});
  if (ok) {
    const del = await D.prepare("DELETE FROM admin_state WHERE k = 'gh_err'").run();
    if (del?.meta?.changes) await tell("✅ <b>GitHub bilan aloqa tiklandi</b> — eslatmalar va o'zgarish xabarlari yana ishlayapti.");
    return;
  }
  const hint = status === 401 ? 'token eskirgan yoki o\'chirilgan' : status === 403 ? "tokenda <b>Actions: Read and write</b> ruxsati yo'q" : status === 404 ? "token bu repoga ruxsat bermaydi (yoki GITHUB_REPO noto'g'ri)" : 'GitHub javobi';
  const ins = await D.prepare("INSERT OR IGNORE INTO admin_state (k, v) VALUES ('gh_err', ?)").bind(JSON.stringify({ status, at: Date.now(), msg: String(body).slice(0, 200) })).run();
  if (ins?.meta?.changes) await tell(`⚠️ <b>GitHub'ni uyg'otib bo'lmayapti</b> (xato ${status}: ${hint}).\nDars eslatmalari, o'zgarish xabarlari va kechki eslatmalar to'xtab qoladi.\n\nTuzatish: GitHub → Settings → Developer settings → Fine-grained tokens → tokenda <i>Repository access</i> = tsue-timetable-bot, <i>Permissions → Actions: Read and write</i>. Yangi token bo'lsa — Cloudflare → Worker → Settings → Variables → <code>GITHUB_PAT</code>.`);
}

async function route(request, env, ctx) {
  const url = new URL(request.url);
  try {
    if (request.method === 'POST' && url.pathname === '/tg') {
      if (env.ADMIN_BOT_TOKEN && ctx?.waitUntil) ctx.waitUntil(ensureAdminBot(env, url.origin).catch((e) => console.warn('admin bot setup', e?.message)));
      return await onWebhook(request, env, ctx);
    }
    if (url.pathname === '/api/hit') return onAppHit(request, env, ctx);
    if (request.method === 'POST' && url.pathname === '/tga') return await onAdminWebhook(request, env);
    if (url.pathname === '/api/week-pic') return await onWeekPic(request, env);
    if (url.pathname === '/api/admin') return await onAdminApi(request, env);
    if (url.pathname === '/api/tasks') return await onTasksApi(request, env);
    if (url.pathname === '/setup') return await onSetup(request, url, env);
    if (url.pathname.startsWith('/internal/')) return await onInternal(request, url, env);
    return new Response('TDIU Jadval bot is running ✅', { headers: { 'content-type': 'text/plain; charset=utf-8' } });
  } catch (e) {
    console.error(e.stack || e);
    // Always answer 200 to Telegram so it doesn't retry the same broken update forever
    if (url.pathname === '/tg' || url.pathname === '/tga') return new Response('ok');
    // Don't leak internal details (D1/Telegram error text, stack info) to whoever sent the request —
    // the real message is in the Cloudflare dashboard's Logs tab for us to debug.
    return new Response('Something went wrong. Try again shortly.', { status: 500 });
  }
}

// ---------------------------------------------------------------- helpers

async function sha256hex(s) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
// Constant-time-ish comparison for secrets: hashing both sides first means the result is always
// a same-length compare, so a caller can't learn anything about ADMIN_KEY from response timing.
// FAILS CLOSED: if either side is empty (a key that was never configured, a request without the header) nothing matches —
// otherwise "no ADMIN_KEY set" + "no header sent" would compare equal and open every admin endpoint.
async function safeEqual(a, b) {
  if (a == null || b == null || String(a) === '' || String(b) === '') return false;
  const [ha, hb] = await Promise.all([sha256hex(String(a)), sha256hex(String(b))]);
  return ha === hb;
}
const webhookSecret = async (env) => (await sha256hex('tg:' + env.ADMIN_KEY)).slice(0, 48);

// Brake for password guessing: after AUTH_MAX wrong keys from one address within AUTH_WINDOW the address gets 429 for the rest
// of the window, without even looking at the key. (Per Worker instance and best effort — the real protection is a long random
// ADMIN_KEY; this just makes automated guessing pointless.)
const AUTH_MAX = 15, AUTH_WINDOW = 10 * 60 * 1000;
const authFails = new Map(); // ip → { n, since }
const clientIp = (request) => request.headers.get('cf-connecting-ip') || 'unknown';
function authBlocked(request) {
  const r = authFails.get(clientIp(request));
  if (!r) return false;
  if (Date.now() - r.since > AUTH_WINDOW) { authFails.delete(clientIp(request)); return false; }
  return r.n >= AUTH_MAX;
}
function noteAuthFail(request) {
  const ip = clientIp(request), now = Date.now();
  if (authFails.size > 2000) authFails.clear();
  const r = authFails.get(ip);
  if (!r || now - r.since > AUTH_WINDOW) authFails.set(ip, { n: 1, since: now });
  else r.n++;
}
const tooManyAttempts = () => new Response('Too many attempts', { status: 429, headers: { 'retry-after': '600' } });

// Brake for flooding: a person who sends more than FLOOD_MAX updates (messages + button taps) within FLOOD_WINDOW is ignored
// until the window passes. Costs one Map lookup, so the flood never reaches the database.
const FLOOD_MAX = 30, FLOOD_WINDOW = 10 * 1000;
const floodSeen = new Map(); // user id → { n, since }
function flooding(env, userId) {
  if (!userId) return false;
  const max = Number(env.FLOOD_MAX) > 0 ? Number(env.FLOOD_MAX) : FLOOD_MAX; // (the local test run raises it: a script is much faster than a person)
  const now = Date.now();
  if (floodSeen.size > 5000) floodSeen.clear();
  const r = floodSeen.get(userId);
  if (!r || now - r.since > FLOOD_WINDOW) { floodSeen.set(userId, { n: 1, since: now }); return false; }
  return ++r.n > max;
}

/** Telegram ids in menu buttons come back from the client, so treat them as input: anything but a whole number never matches a person. */
const asUid = (v) => { const n = Number(v); return Number.isSafeInteger(n) ? n : -1; };
/** Ids of groups / teachers / rooms end up in file paths and cache keys. */
const validId = (id) => /^[A-Za-z0-9_-]{1,40}$/.test(String(id ?? ''));
const siteUrl = (env) => String(env.SITE_URL || '').replace(/\/+$/, '');

// TG_API exists only so the local tests can point the Worker at a fake Telegram. It is honoured for localhost alone: the bot
// token is part of every request URL, so it must never be sent to any other host, whatever a variable says.
const tgBase = (env) => (/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(String(env.TG_API || '')) ? env.TG_API : 'https://api.telegram.org');

async function tg(env, method, body, token = env.BOT_TOKEN) {
  const res = await fetch(`${tgBase(env)}/bot${token}/${method}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(prettyBody(body)),
  });
  const j = await res.json().catch(() => ({ ok: false }));
  if (!j.ok && !/message is not modified/.test(j.description || '')) console.warn(method, j.description);
  return j;
}

/** The admin bot (when configured): same API, its own token. */
const atg = (env, method, body) => tg(env, method, body, env.ADMIN_BOT_TOKEN);
const hasAdminBot = (env) => !!env.ADMIN_BOT_TOKEN;
/** A message to the admin — through the admin bot when there is one, else through the student bot as before. */
const adminSend = (env, text, extra = {}) => (hasAdminBot(env) ? atg : tg)(env, 'sendMessage', { chat_id: env.ADMIN_CHAT_ID, text, parse_mode: 'HTML', disable_web_page_preview: true, ...extra });

const json = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { 'content-type': 'application/json' } });

// Small in-memory cache (lives as long as the Worker instance, usually minutes)
const cache = new Map();
const CACHE_MAX = 120; // a Worker instance has ~128 MB; group files are big, so only the most recent ones are kept
async function getData(env, file, ttlSec = 300) {
  const hit = cache.get(file);
  if (hit && hit.until > Date.now()) return hit.value;
  const res = await fetch(`${siteUrl(env)}/data/${file}`, { cf: { cacheTtl: ttlSec, cacheEverything: true } });
  if (!res.ok) {
    if (hit) return hit.value;
    if (res.status === 404) return null;
    throw new Error(`data ${file}: HTTP ${res.status}`);
  }
  const value = await res.json();
  cache.delete(file); // re-insert so the Map's order is "oldest first"
  cache.set(file, { value, until: Date.now() + ttlSec * 1000 });
  while (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value);
  return value;
}
const getIndex = (env) => getData(env, 'index.json');
const getGroup = async (env, id) => (validId(id) ? getData(env, `g/${id}.json`) : null);
const getTeacher = async (env, id) => (validId(id) ? getData(env, `t/${id}.json`) : null);
const getPeople = (env) => getData(env, 'people.json', 600);

// Russian / English readers get translated subject names (docs/data/subjects.json). Loaded lazily and kept for
// an hour; if it can't be fetched the names simply stay in Uzbek and we try again in five minutes.
let subjectsAt = 0;
async function loadSubjects(env) {
  if (Date.now() - subjectsAt < 3600e3) return;
  try {
    const j = await getData(env, 'subjects.json', 3600);
    if (j) setSubjects(j);
    subjectsAt = Date.now();
  } catch {
    subjectsAt = Date.now() - 3300e3;
  }
}

const isTeacher = (row) => row?.role === 'teacher';
/** The timetable this chat follows: a group's file, or a teacher's (tagged kind:'t' for the formatters). */
async function getEntity(env, row) {
  if (!row.group_id) return null;
  if (!isTeacher(row)) return getGroup(env, row.group_id);
  const t = await getTeacher(env, row.group_id);
  return t ? { ...t, kind: 't' } : null;
}

// ---------------------------------------------------------------- database

let schemaReady = false;
// Bump when the tables/columns below change. A fresh Worker instance (~900 a day) then only reads this one row instead of
// re-checking every table — that check used to be more than half of all the database reads.
const SCHEMA_VERSION = '2026-12-20b';
async function db(env) {
  if (!schemaReady) {
    try {
      if ((await env.DB.prepare("SELECT v FROM admin_state WHERE k = 'schema'").first())?.v === SCHEMA_VERSION) schemaReady = true;
    } catch {} // a brand-new database: no admin_state table yet
  }
  if (!schemaReady) {
    await env.DB.batch([
      env.DB.prepare(`CREATE TABLE IF NOT EXISTS chats (
        chat_id INTEGER PRIMARY KEY,
        kind TEXT NOT NULL,
        group_id TEXT,
        group_name TEXT,
        role TEXT NOT NULL DEFAULT 'student',
        remind_at INTEGER NOT NULL DEFAULT 1260,
        lang TEXT NOT NULL DEFAULT 'uz',
        alerts INTEGER NOT NULL DEFAULT 1,
        weekly INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER,
        updated_at INTEGER)`),
      env.DB.prepare('CREATE INDEX IF NOT EXISTS idx_chats_group ON chats(group_id)'),
      env.DB.prepare(`CREATE TABLE IF NOT EXISTS feedback (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        chat_id INTEGER,
        name TEXT,
        text TEXT NOT NULL,
        created_at INTEGER)`),
      // which forwarded DM (in the admin's chat) belongs to which user — so a Reply can be routed back
      env.DB.prepare(`CREATE TABLE IF NOT EXISTS feedback_replies (
        admin_msg_id INTEGER PRIMARY KEY,
        chat_id INTEGER NOT NULL,
        created_at INTEGER)`),
      // Telegram update ids already handled: Telegram re-sends an update when our answer is slow, and without this every
      // retry would repeat the whole reply (the "bot answers twice" problem)
      env.DB.prepare(`CREATE TABLE IF NOT EXISTS updates (
        update_id INTEGER PRIMARY KEY,
        at INTEGER NOT NULL)`),
      // the admin's /stats: how often each action was used, per day (Tashkent date)
      // admin announcements ("E'lon"): the queue, who has been served (so a re-run never repeats), and the last test the admin looked at
      env.DB.prepare(`CREATE TABLE IF NOT EXISTS broadcasts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        created_at INTEGER NOT NULL,
        payload TEXT NOT NULL,
        filter TEXT NOT NULL,
        total INTEGER NOT NULL DEFAULT 0,
        sent INTEGER NOT NULL DEFAULT 0,
        failed INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'queued',
        lease_until INTEGER NOT NULL DEFAULT 0,
        finished_at INTEGER)`),
      env.DB.prepare(`CREATE TABLE IF NOT EXISTS broadcast_done (
        bid INTEGER NOT NULL,
        chat_id INTEGER NOT NULL,
        ok INTEGER NOT NULL DEFAULT 1,
        PRIMARY KEY (bid, chat_id))`),
      // feedback forwarded through the ADMIN bot (its message ids are a different sequence from the student bot's)
      // via = which bot the person wrote to ('s' student bot, 'a' the admin bot itself) — the answer goes back the same way
      env.DB.prepare(`CREATE TABLE IF NOT EXISTS feedback_replies_a (
        admin_msg_id INTEGER PRIMARY KEY,
        chat_id INTEGER NOT NULL,
        via TEXT NOT NULL DEFAULT 's',
        created_at INTEGER)`),
      // lesson reminders / end-of-day messages: which chat got which one today (one per tag, so overlapping runs never
      // send twice) and which messages are to be deleted when (they disappear after the class / after an hour)
      env.DB.prepare(`CREATE TABLE IF NOT EXISTS lclaim (
        tag TEXT NOT NULL,
        chat_id INTEGER NOT NULL,
        at INTEGER NOT NULL,
        PRIMARY KEY (tag, chat_id))`),
      env.DB.prepare(`CREATE TABLE IF NOT EXISTS eph (
        chat_id INTEGER NOT NULL,
        msg_id INTEGER NOT NULL,
        del_at INTEGER NOT NULL,
        PRIMARY KEY (chat_id, msg_id))`),
      env.DB.prepare('CREATE INDEX IF NOT EXISTS idx_eph_del ON eph(del_at)'),
      // 👥 friendships, both directions (a sees b, b sees a); WITHOUT ROWID = one written row each, no extra index
      env.DB.prepare(`CREATE TABLE IF NOT EXISTS friends (
        a INTEGER NOT NULL,
        b INTEGER NOT NULL,
        at INTEGER,
        PRIMARY KEY (a, b)) WITHOUT ROWID`),
      env.DB.prepare(`CREATE TABLE IF NOT EXISTS admin_state (
        k TEXT PRIMARY KEY,
        v TEXT)`),
      // 📝 group tasks: st 0 = not confirmed, 1 = confirmed by the group (👍), 2 = hidden (🚩); s0 = "confirmed" notice sent
      env.DB.prepare(`CREATE TABLE IF NOT EXISTS tasks (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        gid TEXT NOT NULL,
        subj TEXT NOT NULL,
        body TEXT NOT NULL,
        due TEXT NOT NULL,
        uid INTEGER NOT NULL,
        uname TEXT,
        at INTEGER NOT NULL,
        st INTEGER NOT NULL DEFAULT 0,
        up INTEGER NOT NULL DEFAULT 0,
        down INTEGER NOT NULL DEFAULT 0,
        s0 INTEGER NOT NULL DEFAULT 0)`),
      env.DB.prepare('CREATE INDEX IF NOT EXISTS idx_tasks_gid ON tasks(gid, due)'),
      env.DB.prepare('CREATE INDEX IF NOT EXISTS idx_tasks_due ON tasks(due)'),
      env.DB.prepare(`CREATE TABLE IF NOT EXISTS task_votes (
        tid INTEGER NOT NULL,
        uid INTEGER NOT NULL,
        v INTEGER NOT NULL,
        PRIMARY KEY (tid, uid)) WITHOUT ROWID`),
      env.DB.prepare(`CREATE TABLE IF NOT EXISTS task_subs (
        tid INTEGER NOT NULL,
        uid INTEGER NOT NULL,
        PRIMARY KEY (tid, uid)) WITHOUT ROWID`),
      env.DB.prepare(`CREATE TABLE IF NOT EXISTS task_ban (
        gid TEXT NOT NULL,
        uid INTEGER NOT NULL,
        at INTEGER,
        PRIMARY KEY (gid, uid)) WITHOUT ROWID`),
      env.DB.prepare(`CREATE TABLE IF NOT EXISTS task_sent (
        tid INTEGER NOT NULL,
        k INTEGER NOT NULL,
        chat_id INTEGER NOT NULL,
        PRIMARY KEY (tid, k, chat_id)) WITHOUT ROWID`),
      env.DB.prepare(`CREATE TABLE IF NOT EXISTS usage (
        day TEXT NOT NULL,
        k TEXT NOT NULL,
        n INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (day, k))`),
    ]);
    // Existing databases predate teachers / reminder times: add the columns once.
    const cols = (await env.DB.prepare('PRAGMA table_info(chats)').all()).results || [];
    // (two Worker instances may start at the same moment: the loser's ALTER fails with "duplicate column" — harmless)
    const addColumn = async (sql, after) => {
      try {
        await env.DB.prepare(sql).run();
        if (after) await env.DB.prepare(after).run();
      } catch (e) {
        if (!/duplicate column/i.test(String(e?.message))) throw e;
      }
    };
    if (!cols.some((c) => c.name === 'role')) {
      await addColumn("ALTER TABLE chats ADD COLUMN role TEXT NOT NULL DEFAULT 'student'");
    }
    if (!cols.some((c) => c.name === 'remind_at')) {
      // remind_at = minutes after midnight (Tashkent) of the daily "tomorrow's classes" message; -1 = off.
      // Chats that had alerts switched off keep getting nothing.
      await addColumn('ALTER TABLE chats ADD COLUMN remind_at INTEGER NOT NULL DEFAULT 1260', 'UPDATE chats SET remind_at = -1 WHERE alerts = 0');
    }
    if (!cols.some((c) => c.name === 'last_seen')) {
      // last_seen = when the chat last used the bot (ms) — the admin's /stats counts active users from it
      await addColumn('ALTER TABLE chats ADD COLUMN last_seen INTEGER');
    }
    {
      // broadcast_done.msg_id = the copy each chat got (so an announcement can be deleted later); broadcasts.deleted_at = when it was
      const bcols = (await env.DB.prepare('PRAGMA table_info(broadcast_done)').all()).results || [];
      if (!bcols.some((c) => c.name === 'msg_id')) await addColumn('ALTER TABLE broadcast_done ADD COLUMN msg_id INTEGER');
      const bbcols = (await env.DB.prepare('PRAGMA table_info(broadcasts)').all()).results || [];
      if (!bbcols.some((c) => c.name === 'deleted_at')) await addColumn('ALTER TABLE broadcasts ADD COLUMN deleted_at INTEGER');
      // del_at = when its copies are to be deleted ("⏳ N hours", or 🗑 = now); purged_at = when that was done
      if (!bbcols.some((c) => c.name === 'del_at')) await addColumn('ALTER TABLE broadcasts ADD COLUMN del_at INTEGER');
      if (!bbcols.some((c) => c.name === 'purged_at')) await addColumn('ALTER TABLE broadcasts ADD COLUMN purged_at INTEGER');
    }
    {
      // feedback.via: 'a' = written to the admin bot by someone who found it (answered there), else the student bot
      const fcols = (await env.DB.prepare('PRAGMA table_info(feedback)').all()).results || [];
      if (!fcols.some((c) => c.name === 'via')) await addColumn('ALTER TABLE feedback ADD COLUMN via TEXT');
    }
    // lr = reminder before every class, de = "classes are over" at the end of the day (both on for everyone — except people who
    // had switched the change alerts off: they asked for fewer messages), lri = the first reminder (with its short intro) was sent
    if (!cols.some((c) => c.name === 'lr')) await addColumn('ALTER TABLE chats ADD COLUMN lr INTEGER NOT NULL DEFAULT 1', 'UPDATE chats SET lr = 0 WHERE alerts = 0');
    if (!cols.some((c) => c.name === 'de')) await addColumn('ALTER TABLE chats ADD COLUMN de INTEGER NOT NULL DEFAULT 1', 'UPDATE chats SET de = 0 WHERE alerts = 0');
    if (!cols.some((c) => c.name === 'lri')) await addColumn('ALTER TABLE chats ADD COLUMN lri INTEGER NOT NULL DEFAULT 0');
    // jl / jd = ids of the reminder lines the person 👍-ed / 👎-ed (comma separated, newest last); a 👎 line is never sent to them again
    if (!cols.some((c) => c.name === 'jl')) await addColumn("ALTER TABLE chats ADD COLUMN jl TEXT NOT NULL DEFAULT ''");
    if (!cols.some((c) => c.name === 'jd')) await addColumn("ALTER TABLE chats ADD COLUMN jd TEXT NOT NULL DEFAULT ''");
    // hol = the winter-break messages (a daily topic / line) are on, hol_day = the Tashkent date of the last one this chat got
    if (!cols.some((c) => c.name === 'hol')) await addColumn('ALTER TABLE chats ADD COLUMN hol INTEGER NOT NULL DEFAULT 1');
    if (!cols.some((c) => c.name === 'hol_day')) await addColumn('ALTER TABLE chats ADD COLUMN hol_day TEXT');
    // rest_n / rest_day = how many times this chat asked for a timetable during the break today (the bot answers with a joke, then gets "tired")
    if (!cols.some((c) => c.name === 'rest_n')) await addColumn('ALTER TABLE chats ADD COLUMN rest_n INTEGER NOT NULL DEFAULT 0');
    if (!cols.some((c) => c.name === 'rest_day')) await addColumn('ALTER TABLE chats ADD COLUMN rest_day TEXT');
    // lr_tag = the last lesson reminder this chat got ('YYYY-MM-DD:start'), de_day = the day of its last end-of-day message:
    // claimed right in the chat's own row (one write per message, nothing to clean up later)
    if (!cols.some((c) => c.name === 'lr_tag')) await addColumn('ALTER TABLE chats ADD COLUMN lr_tag TEXT');
    if (!cols.some((c) => c.name === 'de_day')) await addColumn('ALTER TABLE chats ADD COLUMN de_day TEXT');
    // fname = the first name friends see (taken from Telegram when the person uses 👥 Do'stlar)
    if (!cols.some((c) => c.name === 'fname')) await addColumn('ALTER TABLE chats ADD COLUMN fname TEXT');
    if (!cols.some((c) => c.name === 'kbv')) {
      // kbv = which reply keyboard this chat has been given (see KB_VERSION)
      await addColumn('ALTER TABLE chats ADD COLUMN kbv INTEGER NOT NULL DEFAULT 0');
    }
    // sent_tmr / sent_wk = the Tashkent date ('YYYY-MM-DD') on which this chat last got the daily reminder / the weekly post.
    // The GitHub Action claims a chat here (atomically) before sending, so two runs overlapping in time can never both send.
    {
      const tn = tashkentNow();
      const today = ymd(tn), nowMin = tn.getUTCHours() * 60 + tn.getUTCMinutes();
      // first time: whoever's reminder time has already passed today was served by the previous (git-based) mechanism
      if (!cols.some((c) => c.name === 'sent_tmr')) await addColumn('ALTER TABLE chats ADD COLUMN sent_tmr TEXT', `UPDATE chats SET sent_tmr = '${today}' WHERE remind_at >= 0 AND remind_at <= ${nowMin}`);
      if (!cols.some((c) => c.name === 'sent_wk')) await addColumn('ALTER TABLE chats ADD COLUMN sent_wk TEXT');
    }
    await env.DB.prepare('CREATE INDEX IF NOT EXISTS idx_chats_remind ON chats(remind_at)').run();
    // usage keys are a short fixed vocabulary now (see track()); drop the long junk keys anyone could have created before that
    await env.DB.prepare('DELETE FROM usage WHERE length(k) > 30').run();
    await env.DB.prepare("INSERT OR REPLACE INTO admin_state (k, v) VALUES ('schema', ?)").bind(SCHEMA_VERSION).run();
    schemaReady = true;
  }
  return env.DB;
}

async function getChat(env, chatId) {
  return (await db(env)).prepare('SELECT * FROM chats WHERE chat_id = ?').bind(chatId).first();
}

async function ensureChat(env, chat, langCode) {
  let row = await getChat(env, chat.id);
  if (row) return { row, isNew: false };
  const kind = chat.type === 'private' ? 'private' : 'group';
  row = {
    chat_id: chat.id, kind, role: 'student', group_id: null, group_name: null,
    lang: 'uz', alerts: 1, weekly: kind === 'group' ? 1 : 0, kbv: KB_VERSION, // Uzbek is the default for everyone; changeable in the menu / settings
  };
  const now = Date.now();
  await (await db(env))
    .prepare('INSERT OR IGNORE INTO chats (chat_id, kind, lang, alerts, weekly, kbv, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?)')
    .bind(row.chat_id, kind, row.lang, row.alerts, row.weekly, KB_VERSION, now, now)
    .run();
  return { row, isNew: true };
}

async function updateChat(env, chatId, fields) {
  const keys = Object.keys(fields);
  const sql = `UPDATE chats SET ${keys.map((k) => `${k} = ?`).join(', ')}, updated_at = ? WHERE chat_id = ?`;
  await (await db(env)).prepare(sql).bind(...keys.map((k) => fields[k]), Date.now(), chatId).run();
  // the Mini App behind the menu button follows the chat's language / group / role
  if (chatId > 0 && siteUrl(env) && ('lang' in fields || 'group_id' in fields || 'role' in fields)) await syncMenu(env, chatId);
}

/** Per-chat menu button: its link carries the chat's language and timetable (#l=…&g=…/t=…), so the app opens as the bot is set. */
async function syncMenu(env, chatId) {
  try {
    const row = await getChat(env, chatId);
    if (!row) return;
    const text = { uz: '📅 Jadval', ru: '📅 Расписание', en: '📅 Timetable' }[row.lang] || '📅 Jadval';
    await tg(env, 'setChatMenuButton', { chat_id: chatId, menu_button: { type: 'web_app', text, web_app: { url: appUrl(env, row.group_id, row.lang, row.role) } } });
  } catch {}
}

/** Switch a chat between 'student' and 'teacher'. The old pick (a group / a teacher) no longer fits, so it is cleared. */
async function setRole(env, chatId, row, role) {
  if ((row.role || 'student') === role) return row;
  await updateChat(env, chatId, { role, group_id: null, group_name: null });
  return { ...row, role, group_id: null, group_name: null };
}

async function deleteChat(env, chatId) {
  await (await db(env)).prepare('DELETE FROM chats WHERE chat_id = ?').bind(chatId).run();
}

/** How many OTHER private chats already have this group set — used for the invite-friends nudge. */
async function countGroupmates(env, groupId, excludeChatId) {
  const r = await (await db(env))
    .prepare("SELECT COUNT(*) AS n FROM chats WHERE group_id = ? AND kind = 'private' AND chat_id != ?")
    .bind(groupId, excludeChatId)
    .first();
  return r?.n || 0;
}

async function addFeedback(env, chatId, name, text, via = 's') {
  await (await db(env))
    .prepare('INSERT INTO feedback (chat_id, name, text, created_at, via) VALUES (?,?,?,?,?)')
    .bind(chatId, name || null, text, Date.now(), via)
    .run();
  // Also forward it straight to the admin's own Telegram DMs, if configured, so feedback doesn't
  // need to wait for someone to go check the stats workflow.
  if (env.ADMIN_CHAT_ID) await forwardFeedback(env, chatId, name, text, null, via);
}
/** Puts one feedback message in the admin's chat (admin bot if configured) and remembers it, so a Reply goes back to the person. */
async function forwardFeedback(env, chatId, name, text, when, via = 's') {
  const where = via === 'a' ? ' · <i>admin botga yozilgan</i>' : '';
  const r = await adminSend(env, `✍️ <b>${when ? 'Fikr-mulohaza' : 'Yangi fikr-mulohaza'}</b>${when ? ` · ${esc(when)}` : ''}${where}\n${esc(name || 'Anonim')} (id: ${chatId}):\n\n${esc(text)}\n\n↩️ Javob berish uchun shu xabarga <b>Reply</b> qiling.`);
  if (r.ok && r.result?.message_id) {
    const D = await db(env);
    if (hasAdminBot(env)) await D.prepare('INSERT OR REPLACE INTO feedback_replies_a (admin_msg_id, chat_id, via, created_at) VALUES (?,?,?,?)').bind(r.result.message_id, chatId, via === 'a' ? 'a' : 's', Date.now()).run();
    else await D.prepare('INSERT OR REPLACE INTO feedback_replies (admin_msg_id, chat_id, created_at) VALUES (?,?,?)').bind(r.result.message_id, chatId, Date.now()).run();
  }
  return r;
}

// ---------------------------------------------------------------- setup & internal API

async function onSetup(request, url, env) {
  if (authBlocked(request)) return tooManyAttempts();
  // the key may come in the X-Admin-Key header (kept out of URLs and logs) or, for opening the link in a browser, as ?key=
  const key = request.headers.get('x-admin-key') || url.searchParams.get('key');
  if (!(await safeEqual(key, env.ADMIN_KEY))) { noteAuthFail(request); return new Response('Wrong key', { status: 403 }); }
  const out = {};
  out.webhook = await tg(env, 'setWebhook', {
    url: `${url.origin}/tg`,
    secret_token: await webhookSecret(env),
    allowed_updates: ['message', 'callback_query', 'my_chat_member'],
    drop_pending_updates: true,
  });
  const cmds = {
    uz: [['today', 'Bugungi darslar'], ['tomorrow', 'Ertangi darslar'], ['week', 'Haftalik jadval'], ['where', 'Ustoz qayerda? (/where Karimov)'], ['friends', "Do'stlar — kim qayerda, qachon bo'sh"], ['vazifa', 'Guruh vazifalari'], ['group', 'Guruhni tanlash (talaba)'], ['teacher', "O'qituvchi sifatida kirish"], ['settings', 'Sozlamalar'], ['time', 'Ertangi dars eslatmasi vaqti'], ['app', 'Ilovani ochish'], ['calendar', "Kalendarga obuna bo'lish"], ['feedback', 'Taklif yoki xato yuborish'], ['help', 'Yordam']].filter(([c]) => CALENDAR_ENABLED || c !== 'calendar'),
    ru: [['today', 'Пары на сегодня'], ['tomorrow', 'Пары на завтра'], ['week', 'Расписание на неделю'], ['where', 'Где преподаватель? (/where Karimov)'], ['friends', 'Друзья — кто где, когда свободны'], ['vazifa', 'Задания группы'], ['group', 'Выбрать группу (студент)'], ['teacher', 'Войти как преподаватель'], ['settings', 'Настройки'], ['time', 'Время напоминания о парах'], ['app', 'Открыть приложение'], ['calendar', 'Подписка на календарь'], ['feedback', 'Отзыв или ошибка'], ['help', 'Помощь']].filter(([c]) => CALENDAR_ENABLED || c !== 'calendar'),
    en: [['today', "Today's classes"], ['tomorrow', "Tomorrow's classes"], ['week', 'Weekly timetable'], ['where', 'Find a teacher (/where Karimov)'], ['friends', "Friends — who's where, when free"], ['vazifa', 'Group tasks'], ['group', 'Choose group (student)'], ['teacher', 'Sign in as a teacher'], ['settings', 'Settings'], ['time', 'Reminder time'], ['app', 'Open the app'], ['calendar', 'Subscribe to calendar'], ['feedback', 'Send feedback'], ['help', 'Help']].filter(([c]) => CALENDAR_ENABLED || c !== 'calendar'),
  };
  const groupCmds = {
    uz: [['today', 'Bugungi darslar'], ['tomorrow', 'Ertangi darslar'], ['week', 'Haftalik jadval'], ['where', 'Ustoz qayerda? (/where Karimov)'], ['setgroup', 'Chatni guruhga ulash (admin)'], ['unset', 'Uzish (admin)'], ['time', 'Eslatma vaqti (admin)']],
    ru: [['today', 'Пары на сегодня'], ['tomorrow', 'Пары на завтра'], ['week', 'Расписание на неделю'], ['where', 'Где преподаватель? (/where Karimov)'], ['setgroup', 'Привязать чат к группе (админ)'], ['unset', 'Отвязать (админ)'], ['time', 'Время напоминания (админ)']],
    en: [['today', "Today's classes"], ['tomorrow', "Tomorrow's classes"], ['week', 'Weekly timetable'], ['where', 'Find a teacher (/where Karimov)'], ['setgroup', 'Link chat to a group (admin)'], ['unset', 'Unlink (admin)'], ['time', 'Reminder time (admin)']],
  };
  const toCmd = (l) => l.map(([command, description]) => ({ command, description }));
  for (const lang of LANGS) {
    const language_code = lang === 'uz' ? undefined : lang;
    out['cmd_private_' + lang] = await tg(env, 'setMyCommands', { commands: toCmd(cmds[lang]), scope: { type: 'all_private_chats' }, language_code });
    out['cmd_group_' + lang] = await tg(env, 'setMyCommands', { commands: toCmd(groupCmds[lang]), scope: { type: 'all_group_chats' }, language_code });
  }
  if (siteUrl(env)) {
    out.menu = await tg(env, 'setChatMenuButton', { menu_button: { type: 'web_app', text: '📅 Jadval', web_app: { url: siteUrl(env) + '/' } } });
  }
  out.description = await tg(env, 'setMyShortDescription', { short_description: ABOUT_SHORT });
  if (hasAdminBot(env)) {
    await (await db(env)).prepare("DELETE FROM admin_state WHERE k = 'abot'").run(); // force a fresh webhook + menu for the admin bot
    adminBotReadyFor = null;
    await ensureAdminBot(env, url.origin);
    out.adminBot = { ok: (await (await db(env)).prepare("SELECT v FROM admin_state WHERE k = 'abot'").first()) != null };
  }
  const ok = Object.values(out).every((r) => r.ok);
  return json({ ok, hint: ok ? 'All set! Open your bot in Telegram and press Start.' : 'Some steps failed — see details.', ...out });
}

// ---------------------------------------------------------------- Mini App → "send me the weekly picture"
// The Mini App's "Send to chat" button calls this. Telegram signs the data it hands the Mini App (initData) with the bot token,
// so we can tell who is asking; the picture always goes to that person's own chat, in the language the Mini App is showing.

const appOrigin = (env) => { try { return new URL(siteUrl(env)).origin; } catch { return null; } };
// only the Mini App's own address may call this from a browser (and a misconfigured SITE_URL means nobody, never "*")
const corsFor = (env) => ({
  ...(appOrigin(env) ? { 'access-control-allow-origin': appOrigin(env) } : {}), 'access-control-allow-methods': 'POST, OPTIONS',
  'access-control-allow-headers': 'content-type', 'access-control-max-age': '86400', vary: 'origin',
});
const jsonCors = (env, obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { 'content-type': 'application/json', ...corsFor(env) } });

async function hmacSha256(key, data) {
  const k = await crypto.subtle.importKey('raw', typeof key === 'string' ? new TextEncoder().encode(key) : key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', k, new TextEncoder().encode(data)));
}
/** Checks the signed `initData` string of a Mini App (see core.telegram.org/bots/webapps); returns the Telegram user, or null. */
async function verifyInitData(env, initData, token = env.BOT_TOKEN) {
  if (typeof initData !== 'string' || initData.length > 4096 || !token) return null;
  const p = new URLSearchParams(initData);
  const hash = p.get('hash');
  p.delete('hash');
  if (!hash) return null;
  const check = [...p.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([k, v]) => `${k}=${v}`).join('\n');
  const secret = await hmacSha256('WebAppData', token);
  const sig = [...(await hmacSha256(secret, check))].map((b) => b.toString(16).padStart(2, '0')).join('');
  if (!(await safeEqual(sig, hash))) return null;
  const age = Date.now() / 1000 - Number(p.get('auth_date') || 0);
  if (!(age > -300 && age < 86400)) return null; // signed within the last day
  try {
    const u = JSON.parse(p.get('user') || '');
    return u && Number.isSafeInteger(u.id) ? u : null;
  } catch { return null; }
}

const lastWeekPic = new Map(); // user id → time of the last request (a small brake against button mashing)
async function onWeekPic(request, env) {
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: corsFor(env) });
  if (request.method !== 'POST') return jsonCors(env, { ok: false, error: 'method' }, 405);
  const body = await request.json().catch(() => null);
  if (!body || typeof body !== 'object') return jsonCors(env, { ok: false, error: 'bad request' }, 400);
  const user = await verifyInitData(env, body.initData);
  if (!user) return jsonCors(env, { ok: false, error: 'auth' }, 401);
  const type = body.type === 't' ? 't' : body.type === 'g' ? 'g' : null;
  const id = String(body.id ?? '');
  if (!type || !/^[\w-]{1,40}$/.test(id)) return jsonCors(env, { ok: false, error: 'bad request' }, 400);
  const lang = LANGS.includes(body.lang) ? body.lang : 'uz';
  const last = lastWeekPic.get(user.id) || 0;
  if (Date.now() - last < 4000) return jsonCors(env, { ok: false, error: 'wait' }, 429);
  if (lastWeekPic.size > 500) lastWeekPic.clear();
  lastWeekPic.set(user.id, Date.now());

  await loadSubjects(env);
  const [index, ent] = await Promise.all([getIndex(env), type === 't' ? getTeacher(env, id) : getGroup(env, id)]);
  if (!index || !ent) return jsonCors(env, { ok: false, error: 'no data' }, 404);
  const group = type === 't' ? { ...ent, kind: 't' } : ent;
  const monday = displayMonday(tashkentNow());
  let r = null;
  if ((!index.weekA || index.imgMonday === ymd(monday)) && !noTimetable(group)) { // same freshness rule as the bot's own weekly post
    const photo = `${siteUrl(env)}/${weekImgPath(type, group.id ?? id, lang)}?v=${group.v || index.tt?.num || ''}&w=${ymd(monday)}`;
    r = await tg(env, 'sendPhoto', { chat_id: user.id, photo, caption: fmtWeekCaption(group, index, monday, lang), parse_mode: 'HTML' });
  }
  if (!r?.ok) r = await send(env, user.id, fmtWeek(group, index, monday, lang)); // picture not on the site yet → text
  return jsonCors(env, { ok: !!r?.ok });
}


// ---------------------------------------------------------------- Mini App → admin announcements ("E'lon")
// Only the admin (ADMIN_CHAT_ID, proven by Telegram's signed initData) can use this. Flow: write → "send me a test" (the exact message
// arrives in the admin's own chat) → confirm the number of recipients → the announcement is QUEUED here; the GitHub Action sends it
// (the Worker's free plan allows too few outgoing requests per call for a mass send). Private chats only — never groups.

const BC_TEXT_MAX = 3500, BC_BTN_MAX = 40, BC_PHOTO_MAX = 4 * 1024 * 1024, BC_TEST_TTL = 2 * 3600 * 1000;
const isAdminUser = (env, u) => !!u && !!env.ADMIN_CHAT_ID && String(u.id) === String(env.ADMIN_CHAT_ID);

function bcFilter(f) {
  f = f && typeof f === 'object' ? f : {};
  return {
    lang: LANGS.includes(f.lang) ? f.lang : 'all',
    role: f.role === 'student' || f.role === 'teacher' ? f.role : 'all',
    group: validId(f.group) ? String(f.group) : '',
    scope: f.scope === 'picked' ? 'picked' : 'all', // picked = only chats that chose a group / teacher
  };
}
/** The audience as SQL. Always private chats: groups are never reached by an announcement. */
function bcAudience(f) {
  const w = ["kind = 'private'"], b = [];
  if (f.lang !== 'all') { w.push('lang = ?'); b.push(f.lang); }
  if (f.role !== 'all') { w.push('role = ?'); b.push(f.role); }
  if (f.group) { w.push('group_id = ?'); b.push(f.group); }
  if (f.scope === 'picked') w.push('group_id IS NOT NULL');
  return { where: w.join(' AND '), binds: b };
}
const bcCount = async (D, f) => { const a = bcAudience(f); return (await D.prepare(`SELECT COUNT(*) AS n FROM chats WHERE ${a.where}`).bind(...a.binds).first())?.n || 0; };

/** Checks and cleans the announcement from the Mini App; returns { p } or { error }. */
function bcPayload(raw) {
  if (!raw || typeof raw !== 'object') return { error: 'bad payload' };
  const photo = typeof raw.photo === 'string' && /^[\w-]{10,200}$/.test(raw.photo) ? raw.photo : null;
  const texts = {};
  for (const l of LANGS) {
    const t = String(raw.texts?.[l] ?? '').replace(/\r\n/g, '\n').trim();
    if (t) texts[l] = t;
  }
  if (!Object.keys(texts).length) return { error: 'empty' };
  for (const t of Object.values(texts)) {
    if (t.length > BC_TEXT_MAX) return { error: 'too long' };
    if (photo && (`📢 ${esc(t)}`).length > BC_CAPTION_MAX) return { error: 'caption too long' };
  }
  let btn = null;
  if (raw.btn && (raw.btn.url || Object.values(raw.btn.text || {}).some(Boolean))) {
    let u;
    try { u = new URL(String(raw.btn.url || '')); } catch { return { error: 'bad link' }; }
    if (u.protocol !== 'https:' || String(raw.btn.url).length > 500) return { error: 'bad link' };
    const bt = {};
    for (const l of LANGS) { const t = String(raw.btn.text?.[l] ?? '').trim().slice(0, BC_BTN_MAX); if (t) bt[l] = t; }
    if (!Object.keys(bt).length) return { error: 'button text' };
    btn = { text: bt, url: u.href };
  }
  const ttl = BC_TTL.some((x) => x[0] === Number(raw.ttl)) ? Number(raw.ttl) : 0;
  return { p: { texts, photo, btn, app: raw.app !== false, invite: raw.invite !== false, ttl } };
}

// ---- deleting an announcement that was already sent: every copy is noted (broadcast_done.msg_id), so "🗑" hands them all to the
// deleter (the eph queue, the same one the "⏳ N hours" and the lesson reminders use) and wakes the workflow. Telegram lets a bot
// delete its own message only within 48 hours of sending it.
const BC_DELETE_WINDOW = 47 * 3600e3;
async function bcRecent(D, limit) {
  const { results } = await D.prepare(`SELECT b.id, b.created_at, b.total, b.sent, b.failed, b.status, b.finished_at, b.deleted_at,
      json_extract(b.payload, '$.ttl') ttl, (SELECT COUNT(*) FROM broadcast_done d WHERE d.bid = b.id AND d.msg_id IS NOT NULL) ids
    FROM broadcasts b ORDER BY b.id DESC LIMIT ?`).bind(limit).all();
  const now = Date.now();
  return results.map((b) => ({ ...b, ttl: Number(b.ttl) || 0, deletable: !b.deleted_at && b.ids > 0 && now - b.created_at < BC_DELETE_WINDOW }));
}
async function bcDeleteNow(env, D, id) {
  const b = await D.prepare('SELECT id, created_at, status, deleted_at FROM broadcasts WHERE id = ?').bind(id).first();
  if (!b) return { ok: false, error: 'not found' };
  if (b.deleted_at) return { ok: false, error: 'already' };
  const now = Date.now();
  if (now - b.created_at > BC_DELETE_WINDOW) return { ok: false, error: 'too old' };
  await D.prepare("UPDATE broadcasts SET status = 'cancelled', finished_at = ? WHERE id = ? AND status IN ('queued','sending')").bind(now, id).run(); // stop the rest
  const n = (await D.prepare('SELECT COUNT(*) n FROM broadcast_done WHERE bid = ? AND ok = 1 AND msg_id IS NOT NULL').bind(id).first())?.n || 0;
  if (!n && b.status === 'done') return { ok: false, error: 'no ids' }; // sent before copies were noted: nothing to find
  await D.prepare('UPDATE broadcasts SET deleted_at = ?, del_at = ?, purged_at = NULL WHERE id = ?').bind(now, now, id).run();
  const woke = await dispatchWorkflow(env, 'lessons.yml', { at: '' }); // the small workflow: starts in seconds, deletes first
  return { ok: true, n, woke };
}

async function bcPick(env) { // who/what the messages need: bot name (invite link) and site (Mini App link)
  const me = await tg(env, 'getMe', {});
  return { bot: me?.result?.username || null, site: siteUrl(env) || null };
}

async function onAdminApi(request, env) {
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: corsFor(env) });
  if (request.method !== 'POST') return jsonCors(env, { ok: false, error: 'method' }, 405);
  if (Number(request.headers.get('content-length') || 0) > 6 * 1024 * 1024) return jsonCors(env, { ok: false, error: 'too big' }, 413);
  const body = await request.json().catch(() => null);
  if (!body || typeof body !== 'object') return jsonCors(env, { ok: false, error: 'bad request' }, 400);
  // with an admin bot, the screen belongs to it alone: only initData signed with ITS token counts (the student app never shows it)
  const user = await verifyInitData(env, body.initData, hasAdminBot(env) ? env.ADMIN_BOT_TOKEN : env.BOT_TOKEN);
  if (!user) return jsonCors(env, { ok: false, error: 'auth' }, hasAdminBot(env) && body.op === 'me' ? 200 : 401);
  if (body.op === 'me') return jsonCors(env, { ok: true, admin: isAdminUser(env, user) }); // anyone may ask; only the admin hears "yes"
  if (!isAdminUser(env, user)) return jsonCors(env, { ok: false, error: 'forbidden' }, 403);
  const D = await db(env);
  const adminId = Number(env.ADMIN_CHAT_ID);

  if (body.op === 'count') return jsonCors(env, { ok: true, n: await bcCount(D, bcFilter(body.filter)) });

  if (body.op === 'photo') {
    const m = /^data:image\/(jpeg|png);base64,([A-Za-z0-9+/=]+)$/.exec(String(body.image || ''));
    if (!m) return jsonCors(env, { ok: false, error: 'bad image' }, 400);
    let bin;
    try { bin = Uint8Array.from(atob(m[2]), (c) => c.charCodeAt(0)); } catch { return jsonCors(env, { ok: false, error: 'bad image' }, 400); }
    const magicOk = (bin[0] === 0xff && bin[1] === 0xd8) || (bin[0] === 0x89 && bin[1] === 0x50);
    if (!magicOk || bin.length > BC_PHOTO_MAX) return jsonCors(env, { ok: false, error: 'bad image' }, 400);
    // the picture is parked in the admin's own chat once; Telegram hands back a file_id that the Action reuses for everybody
    const fd = new FormData();
    fd.append('chat_id', String(adminId));
    fd.append('disable_notification', 'true');
    fd.append('caption', '📎 E\'lon rasmi saqlandi');
    fd.append('photo', new Blob([bin], { type: m[1] === 'png' ? 'image/png' : 'image/jpeg' }), m[1] === 'png' ? 'e.png' : 'e.jpg');
    const res = await fetch(`${tgBase(env)}/bot${env.BOT_TOKEN}/sendPhoto`, { method: 'POST', body: fd });
    const j = await res.json().catch(() => ({ ok: false }));
    const sizes = j.result?.photo;
    const fileId = Array.isArray(sizes) && sizes.length ? sizes[sizes.length - 1].file_id : null;
    if (!j.ok || !fileId) return jsonCors(env, { ok: false, error: 'upload failed' }, 502);
    return jsonCors(env, { ok: true, photo: fileId });
  }

  if (body.op === 'test' || body.op === 'send') {
    const c = bcPayload(body.payload);
    if (c.error) return jsonCors(env, { ok: false, error: c.error }, 400);
    const filter = bcFilter(body.filter);
    const hash = await sha256hex(JSON.stringify([c.p, filter]));
    if (body.op === 'test') {
      const ctx = await bcPick(env);
      const mine = await D.prepare('SELECT role, group_id FROM chats WHERE chat_id = ?').bind(adminId).first();
      let sent = 0;
      for (const lang of Object.keys(c.p.texts)) { // one preview per language the admin wrote
        const m = bcMessage(c.p, { lang, role: mine?.role, group_id: mine?.group_id }, ctx);
        const r = m.photo
          ? await tg(env, 'sendPhoto', { chat_id: adminId, photo: m.photo.photo, caption: m.photo.caption, parse_mode: 'HTML', reply_markup: m.markup })
          : await tg(env, 'sendMessage', { chat_id: adminId, text: m.text, parse_mode: 'HTML', disable_web_page_preview: true, reply_markup: m.markup });
        if (r?.ok) sent++;
      }
      if (!sent) return jsonCors(env, { ok: false, error: 'test failed' }, 502);
      await D.prepare('INSERT OR REPLACE INTO admin_state (k, v) VALUES (?, ?)').bind('bc_test', JSON.stringify({ hash, at: Date.now() })).run();
      return jsonCors(env, { ok: true, sent, n: await bcCount(D, filter) });
    }
    // send: only the very announcement + audience that was just tested, with the recipient count typed back as a confirmation
    const st = JSON.parse((await D.prepare("SELECT v FROM admin_state WHERE k = 'bc_test'").first())?.v || 'null');
    if (!st || st.hash !== hash || Date.now() - st.at > BC_TEST_TTL) return jsonCors(env, { ok: false, error: 'test first' }, 409);
    const n = await bcCount(D, filter);
    if (!n) return jsonCors(env, { ok: false, error: 'nobody' }, 400);
    if (Number(body.confirm) !== n) return jsonCors(env, { ok: false, error: 'count changed', n }, 409);
    const busy = await D.prepare("SELECT id FROM broadcasts WHERE status IN ('queued','sending') LIMIT 1").first();
    if (busy) return jsonCors(env, { ok: false, error: 'busy', id: busy.id }, 409);
    const ins = await D.prepare('INSERT INTO broadcasts (created_at, payload, filter, total) VALUES (?, ?, ?, ?) RETURNING id').bind(Date.now(), JSON.stringify(c.p), JSON.stringify(filter), n).first();
    await D.prepare("DELETE FROM admin_state WHERE k = 'bc_test'").run(); // every send needs its own fresh test
    const woke = await dispatchWorkflow(env);
    return jsonCors(env, { ok: true, id: ins.id, total: n, woke });
  }

  if (body.op === 'status') {
    return jsonCors(env, { ok: true, list: await bcRecent(D, 5) });
  }
  if (body.op === 'delete') {
    const id = Number(body.id);
    if (!Number.isSafeInteger(id)) return jsonCors(env, { ok: false, error: 'bad request' }, 400);
    const r = await bcDeleteNow(env, D, id);
    return jsonCors(env, r, r.ok ? 200 : 409);
  }
  if (body.op === 'cancel') {
    const id = Number(body.id);
    if (!Number.isSafeInteger(id)) return jsonCors(env, { ok: false, error: 'bad request' }, 400);
    const r = await D.prepare("UPDATE broadcasts SET status = 'cancelled', finished_at = ? WHERE id = ? AND status IN ('queued','sending')").bind(Date.now(), id).run();
    return jsonCors(env, { ok: true, cancelled: (r.meta?.changes || 0) > 0 });
  }
  return jsonCors(env, { ok: false, error: 'bad request' }, 400);
}

async function onInternal(request, url, env) {
  if (authBlocked(request)) return tooManyAttempts();
  if (!(await safeEqual(request.headers.get('x-admin-key'), env.ADMIN_KEY))) { noteAuthFail(request); return new Response('Forbidden', { status: 403 }); }
  const D = await db(env);
  if (url.pathname === '/internal/subs') {
    const mode = url.searchParams.get('mode');
    const after = Number(url.searchParams.get('after') || '-9999999999999');
    const limit = Math.min(5000, Number(url.searchParams.get('limit') || 2000));
    // 'all' = every chat with a group set, regardless of the alerts/weekly toggles (used for admin broadcasts)
    // 'everyone' = like 'all', plus the private chats that never picked a group (people who started the bot but could not find theirs)
    // 'tomorrow' = the daily reminder: chats whose own time (remind_at) lies in (from, to] — or everyone who has it on when no window is given
    let filter = mode === 'all' || mode === 'everyone' ? '' : mode === 'holiday' ? 'AND hol = 1' : mode === 'lessons' ? "AND kind = 'private' AND (lr = 1 OR de = 1)" : `AND ${mode === 'weekly' ? 'weekly' : 'alerts'} = 1`;
    const binds = [];
    if (mode === 'tomorrow') {
      filter = 'AND remind_at >= 0';
      if (url.searchParams.has('to')) {
        filter = 'AND remind_at > ? AND remind_at <= ?';
        binds.push(Number(url.searchParams.get('from') || -1), Number(url.searchParams.get('to')));
      }
    }
    // day=YYYY-MM-DD → leave out the chats that already got this message on that day (see /internal/claim)
    const day = url.searchParams.get('day');
    if (day && /^\d{4}-\d{2}-\d{2}$/.test(day) && (mode === 'tomorrow' || mode === 'weekly' || mode === 'holiday')) {
      const col = mode === 'weekly' ? 'sent_wk' : mode === 'holiday' ? 'hol_day' : 'sent_tmr';
      filter += ` AND (${col} IS NULL OR ${col} != ?)`;
      binds.push(day);
    }
    const { results } = await D
      .prepare(`SELECT chat_id, kind, role, group_id, lang, lr, de, lri, jl, jd FROM chats WHERE ${mode === 'everyone' || mode === 'holiday' ? "(group_id IS NOT NULL OR kind = 'private')" : 'group_id IS NOT NULL'} ${filter} AND chat_id > ? ORDER BY chat_id LIMIT ?`)
      .bind(...binds, after, limit)
      .all();
    return json({ rows: results, next: results.length === limit ? results[results.length - 1].chat_id : null });
  }
  // The scheduled sends (daily reminder / weekly post) CLAIM a chat before messaging it: one atomic UPDATE per chat that only
  // succeeds for the first caller of the day, so even two Action runs overlapping in time can never send the same message twice.
  // /internal/unclaim gives a claim back when the send failed for a reason worth retrying.
  if ((url.pathname === '/internal/claim' || url.pathname === '/internal/unclaim') && request.method === 'POST') {
    const body = await request.json().catch(() => null);
    const col = body?.kind === 'wk' ? 'sent_wk' : body?.kind === 'tmr' ? 'sent_tmr' : body?.kind === 'hol' ? 'hol_day' : null;
    const ids = Array.isArray(body?.ids) ? body.ids.filter((x) => Number.isSafeInteger(x)).slice(0, 5000) : [];
    if (!col || !/^\d{4}-\d{2}-\d{2}$/.test(String(body?.day)) || !ids.length) return json({ error: 'bad request' }, 400);
    const claiming = url.pathname === '/internal/claim';
    const stmts = [];
    for (let i = 0; i < ids.length; i += 80) { // D1 allows 100 bound values per statement
      const part = ids.slice(i, i + 80);
      const marks = part.map(() => '?').join(',');
      stmts.push(claiming
        ? D.prepare(`UPDATE chats SET ${col} = ? WHERE chat_id IN (${marks}) AND (${col} IS NULL OR ${col} != ?) RETURNING chat_id`).bind(body.day, ...part, body.day)
        : D.prepare(`UPDATE chats SET ${col} = NULL WHERE chat_id IN (${marks}) AND ${col} = ?`).bind(...part, body.day));
    }
    const res = await D.batch(stmts);
    return json(claiming ? { claimed: res.flatMap((r) => (r.results || []).map((x) => x.chat_id)) } : { ok: true });
  }
  if (url.pathname === '/internal/cleanup' && request.method === 'POST') {
    const body = await request.json().catch(() => null);
    if (!body || typeof body !== 'object') return json({ error: 'bad request' }, 400);
    const remove = (Array.isArray(body.remove) ? body.remove : []).filter(Number.isSafeInteger).slice(0, 5000);
    const migrate = (Array.isArray(body.migrate) ? body.migrate : []).filter((p) => Array.isArray(p) && p.length === 2 && p.every(Number.isSafeInteger)).slice(0, 5000);
    const stmts = [];
    for (const id of remove) stmts.push(D.prepare('DELETE FROM chats WHERE chat_id = ?').bind(id));
    for (const [from, to] of migrate) stmts.push(D.prepare('UPDATE OR REPLACE chats SET chat_id = ? WHERE chat_id = ?').bind(to, from));
    if (stmts.length) await D.batch(stmts);
    return json({ ok: true, removed: remove.length, migrated: migrate.length });
  }
  if (url.pathname === '/internal/edupage' && request.method === 'POST') {
    // Relay for the GitHub Action: EduPage sometimes refuses GitHub's servers, so the Action
    // can fetch the timetable through Cloudflare instead. The body is streamed through untouched.
    const file = url.searchParams.get('file');
    const func = url.searchParams.get('func');
    if (!/^[a-z]+\.js$/.test(file || '') || !/^[A-Za-z]+$/.test(func || '')) return new Response('Bad request', { status: 400 });
    const res = await fetch(`${env.EDUPAGE_URL || 'https://tsue.edupage.org'}/timetable/server/${file}?__func=${func}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=UTF-8', Referer: 'https://tsue.edupage.org/timetable/', 'User-Agent': 'Mozilla/5.0 (TDIU Jadval bot)' },
      body: await request.text(),
    });
    return new Response(res.body, { status: res.status, headers: { 'content-type': res.headers.get('content-type') || 'application/json' } });
  }
  // ---- lesson reminders / end-of-day messages, for the Action (scripts/notify.mjs lessons)
  if (url.pathname === '/internal/lclaim2' && request.method === 'POST') {
    // Claims straight in the chat's own row: one write per message, nothing left behind to clean up.
    //  kind 'lr': tag 'YYYY-MM-DD:<start>' (a class's reminder) → chats.lr_tag (and lri = 1: the first reminder's intro is done)
    //  kind 'de': tag 'YYYY-MM-DD' (the end-of-day message) → chats.de_day
    const body = await request.json().catch(() => null);
    const kind = body?.kind, tag = String(body?.tag || '');
    const okTag = kind === 'lr' ? /^\d{4}-\d\d-\d\d:\d{1,4}$/.test(tag) : kind === 'de' ? /^\d{4}-\d\d-\d\d$/.test(tag) : false;
    const ids = (Array.isArray(body?.ids) ? body.ids : []).filter(Number.isSafeInteger).slice(0, 5000);
    if (!okTag || !ids.length) return json({ claimed: [] });
    const col = kind === 'lr' ? 'lr_tag' : 'de_day';
    const set = kind === 'lr' ? 'lr_tag = ?, lri = 1' : 'de_day = ?';
    const stmts = [];
    for (let i = 0; i < ids.length; i += 90) {
      const part = ids.slice(i, i + 90);
      stmts.push(D.prepare(`UPDATE chats SET ${set} WHERE chat_id IN (${part.map(() => '?').join(',')}) AND (${col} IS NULL OR ${col} != ?) RETURNING chat_id`).bind(tag, ...part, tag));
    }
    const res = await D.batch(stmts);
    return json({ claimed: res.flatMap((r) => (r.results || []).map((x) => x.chat_id)) });
  }
  // Messages to delete later (lesson reminders, end-of-day messages) are kept as a few JSON lists in admin_state, not one row
  // each: "pend:<earliest time, 15 digits>:<random>" → [[chat_id, message_id, delete_at], …]. Writing one list is one row.
  if (url.pathname === '/internal/pend/add' && request.method === 'POST') {
    const body = await request.json().catch(() => null);
    const items = (Array.isArray(body?.items) ? body.items : []).filter((x) => Array.isArray(x) && x.length === 3 && x.every(Number.isSafeInteger)).slice(0, 20000);
    const stmts = [];
    for (let i = 0; i < items.length; i += 1500) {
      const part = items.slice(i, i + 1500);
      const first = Math.min(...part.map((x) => x[2]));
      stmts.push(D.prepare('INSERT INTO admin_state (k, v) VALUES (?, ?)').bind(`pend:${String(first).padStart(15, '0')}:${crypto.randomUUID().slice(0, 8)}`, JSON.stringify(part)));
    }
    if (stmts.length) await D.batch(stmts);
    return json({ ok: true, lists: stmts.length });
  }
  if (url.pathname === '/internal/pend/due') {
    const now = Number(url.searchParams.get('now') || Date.now());
    // only the lists that hold something already due (their key starts with their earliest time)
    const { results } = await D.prepare("SELECT k, v FROM admin_state WHERE k >= 'pend:' AND k <= ? ORDER BY k LIMIT 50").bind(`pend:${String(Math.floor(now)).padStart(15, '0')}:~`).all();
    return json({ rows: results.map((r) => ({ k: r.k, items: JSON.parse(r.v) })) });
  }
  if (url.pathname === '/internal/pend/done' && request.method === 'POST') {
    // each list handed back with what is left in it (empty = drop the list)
    const body = await request.json().catch(() => null);
    const rows = (Array.isArray(body?.rows) ? body.rows : []).filter((r) => r && /^pend:\d{15}:[\w-]{1,12}$/.test(String(r.k)) && Array.isArray(r.keep)).slice(0, 50);
    const stmts = [];
    for (const r of rows) {
      const keep = r.keep.filter((x) => Array.isArray(x) && x.length === 3 && x.every(Number.isSafeInteger));
      stmts.push(D.prepare('DELETE FROM admin_state WHERE k = ?').bind(r.k));
      if (keep.length) stmts.push(D.prepare('INSERT OR REPLACE INTO admin_state (k, v) VALUES (?, ?)').bind(`pend:${String(Math.min(...keep.map((x) => x[2]))).padStart(15, '0')}:${String(r.k).split(':')[2]}`, JSON.stringify(keep)));
    }
    if (stmts.length) await D.batch(stmts);
    return json({ ok: true });
  }
  // ---- announcements to delete ("⏳ N hours" is up, or 🗑): the copies are read straight from broadcast_done (no extra rows)
  if (url.pathname === '/internal/bcdel/due') {
    const now = Number(url.searchParams.get('now') || Date.now());
    const b = await D.prepare('SELECT id FROM broadcasts WHERE del_at IS NOT NULL AND del_at <= ? AND purged_at IS NULL ORDER BY del_at LIMIT 1').bind(now).first();
    if (!b) return json({ bid: null, rows: [] });
    const after = Number(url.searchParams.get('after') || -1e15);
    const { results } = await D.prepare('SELECT chat_id, msg_id FROM broadcast_done WHERE bid = ? AND ok = 1 AND msg_id IS NOT NULL AND chat_id > ? ORDER BY chat_id LIMIT 1000').bind(b.id, after).all();
    return json({ bid: b.id, rows: results, next: results.length === 1000 ? results[results.length - 1].chat_id : null });
  }
  if (url.pathname === '/internal/bcdel/done' && request.method === 'POST') {
    const body = await request.json().catch(() => null);
    const id = Number(body?.bid);
    if (!Number.isSafeInteger(id)) return json({ error: 'bad request' }, 400);
    await D.prepare('UPDATE broadcasts SET purged_at = ?, deleted_at = COALESCE(deleted_at, ?) WHERE id = ?').bind(Date.now(), Date.now(), id).run();
    return json({ ok: true });
  }
  // (older senders: one claim row per message; kept so a run started before an update still works)
  if (url.pathname === '/internal/lclaim' && request.method === 'POST') {
    // one atomic claim per (tag, chat): "L:<day>:<start>" = the reminder of one class, "E:<day>" = the end-of-day message
    const body = await request.json().catch(() => null);
    const items = (Array.isArray(body?.items) ? body.items : []).filter((x) => x && /^[LE]:\d{4}-\d\d-\d\d(:\d{1,4})?$/.test(String(x.tag)) && Number.isSafeInteger(x.chat_id)).slice(0, 1000);
    if (!items.length) return json({ claimed: [] });
    const now = Date.now();
    const res = await D.batch(items.map((x) => D.prepare('INSERT OR IGNORE INTO lclaim (tag, chat_id, at) VALUES (?, ?, ?) RETURNING tag, chat_id').bind(x.tag, x.chat_id, now)));
    if (Math.random() < 0.05) await D.prepare('DELETE FROM lclaim WHERE at < ?').bind(now - 3 * 864e5).run();
    return json({ claimed: res.flatMap((r) => r.results || []) });
  }
  if (url.pathname === '/internal/eph/add' && request.method === 'POST') {
    const body = await request.json().catch(() => null);
    const items = (Array.isArray(body?.items) ? body.items : []).filter((x) => Array.isArray(x) && x.length === 3 && x.every(Number.isSafeInteger)).slice(0, 1000);
    const intro = (Array.isArray(body?.intro) ? body.intro : []).filter(Number.isSafeInteger).slice(0, 1000);
    const stmts = items.map(([c, m, t]) => D.prepare('INSERT OR REPLACE INTO eph (chat_id, msg_id, del_at) VALUES (?, ?, ?)').bind(c, m, t));
    for (let i = 0; i < intro.length; i += 80) { const part = intro.slice(i, i + 80); stmts.push(D.prepare(`UPDATE chats SET lri = 1 WHERE chat_id IN (${part.map(() => '?').join(',')})`).bind(...part)); }
    if (stmts.length) await D.batch(stmts);
    return json({ ok: true, added: items.length });
  }
  if (url.pathname === '/internal/eph/due') {
    const now = Number(url.searchParams.get('now') || Date.now());
    const { results } = await D.prepare('SELECT chat_id, msg_id FROM eph WHERE del_at <= ? ORDER BY del_at LIMIT 500').bind(now).all();
    return json({ rows: results });
  }
  if (url.pathname === '/internal/eph/done' && request.method === 'POST') {
    const body = await request.json().catch(() => null);
    const items = (Array.isArray(body?.items) ? body.items : []).filter((x) => Array.isArray(x) && x.length === 2 && x.every(Number.isSafeInteger)).slice(0, 1000);
    if (items.length) await D.batch(items.map(([c, m]) => D.prepare('DELETE FROM eph WHERE chat_id = ? AND msg_id = ?').bind(c, m)));
    return json({ ok: true });
  }
  // ---- queued announcements, for the Action (see onAdminApi)
  if (url.pathname === '/internal/broadcast/next') {
    // hand out one job under a 10-minute lease: a crashed run's job is picked up again, two runs never work on one at once
    const now = Date.now();
    const row = await D.prepare("UPDATE broadcasts SET status = 'sending', lease_until = ? WHERE id = (SELECT id FROM broadcasts WHERE status = 'queued' OR (status = 'sending' AND lease_until < ?) ORDER BY id LIMIT 1) RETURNING id, payload, filter, del_at").bind(now + 10 * 60e3, now).first();
    // "⏳ N hours": counted from when the sending starts (set once; a resumed job keeps its time)
    const ttl = row ? Number(JSON.parse(row.payload).ttl) || 0 : 0;
    if (row && ttl && !row.del_at) await D.prepare('UPDATE broadcasts SET del_at = ? WHERE id = ?').bind(now + ttl * 3600e3, row.id).run();
    return json({ job: row ? { id: row.id, payload: JSON.parse(row.payload), filter: JSON.parse(row.filter) } : null });
  }
  if (url.pathname === '/internal/broadcast/chats') {
    const id = Number(url.searchParams.get('id'));
    const after = Number(url.searchParams.get('after') || '-9999999999999');
    const limit = Math.min(500, Number(url.searchParams.get('limit') || 200));
    const job = Number.isSafeInteger(id) ? await D.prepare('SELECT filter FROM broadcasts WHERE id = ?').bind(id).first() : null;
    if (!job) return json({ error: 'not found' }, 404);
    const a = bcAudience(bcFilter(JSON.parse(job.filter)));
    const { results } = await D.prepare(`SELECT chat_id, lang, role, group_id FROM chats WHERE ${a.where} AND chat_id > ? AND chat_id NOT IN (SELECT chat_id FROM broadcast_done WHERE bid = ?) ORDER BY chat_id LIMIT ?`).bind(...a.binds, after, id, limit).all();
    return json({ rows: results, next: results.length === limit ? results[results.length - 1].chat_id : null });
  }
  if (url.pathname === '/internal/broadcast/progress' && request.method === 'POST') {
    const body = await request.json().catch(() => null);
    const id = Number(body?.id);
    if (!Number.isSafeInteger(id)) return json({ error: 'bad request' }, 400);
    const ids = (a) => (Array.isArray(a) ? a.filter(Number.isSafeInteger).slice(0, 500) : []);
    // msgs = [[chat_id, message_id]] of the copies just delivered (kept so the announcement can be deleted later)
    const msg = new Map((Array.isArray(body.msgs) ? body.msgs : []).filter((x) => Array.isArray(x) && x.length === 2 && x.every(Number.isSafeInteger)).slice(0, 500));
    const gone = (await D.prepare('SELECT deleted_at FROM broadcasts WHERE id = ?').bind(id).first())?.deleted_at; // 🗑 pressed while sending
    const stmts = [
      ...ids(body.done).map((c) => D.prepare('INSERT OR IGNORE INTO broadcast_done (bid, chat_id, ok, msg_id) VALUES (?, ?, 1, ?)').bind(id, c, msg.get(c) ?? null)),
      ...(gone && msg.size ? [D.prepare('UPDATE broadcasts SET purged_at = NULL WHERE id = ?').bind(id)] : []), // these copies need deleting too
      ...ids(body.failed).map((c) => D.prepare('INSERT OR IGNORE INTO broadcast_done (bid, chat_id, ok) VALUES (?, ?, 0)').bind(id, c)),
      D.prepare("UPDATE broadcasts SET sent = (SELECT COUNT(*) FROM broadcast_done WHERE bid = ?1 AND ok = 1), failed = (SELECT COUNT(*) FROM broadcast_done WHERE bid = ?1 AND ok = 0), lease_until = ?2 WHERE id = ?1").bind(id, Date.now() + 10 * 60e3),
    ];
    await D.batch(stmts);
    const row = await D.prepare('SELECT status FROM broadcasts WHERE id = ?').bind(id).first();
    return json({ status: row?.status || 'missing' }); // the Action stops when this says "cancelled"
  }
  if (url.pathname === '/internal/broadcast/finish' && request.method === 'POST') {
    const body = await request.json().catch(() => null);
    const id = Number(body?.id);
    if (!Number.isSafeInteger(id)) return json({ error: 'bad request' }, 400);
    await D.prepare("UPDATE broadcasts SET status = 'done', finished_at = ? WHERE id = ? AND status = 'sending'").bind(Date.now(), id).run();
    return json({ ok: true });
  }
  if (url.pathname === '/internal/stats') {
    const r = await D.prepare(`SELECT kind, role, COUNT(*) AS n, SUM(group_id IS NOT NULL) AS with_group FROM chats GROUP BY kind, role`).all();
    const fb = await D.prepare('SELECT chat_id, name, text, created_at FROM feedback ORDER BY id DESC LIMIT 20').all();
    return json({ stats: r.results, feedback: fb.results });
  }
  return new Response('Not found', { status: 404 });
}

// ---------------------------------------------------------------- Telegram updates

async function onWebhook(request, env, ctx) {
  if (authBlocked(request)) return tooManyAttempts();
  if (!(await safeEqual(request.headers.get('x-telegram-bot-api-secret-token'), await webhookSecret(env)))) {
    noteAuthFail(request);
    return new Response('Forbidden', { status: 403 });
  }
  if (Number(request.headers.get('content-length') || 0) > 1_000_000) return new Response('Too large', { status: 413 });
  const update = await request.json().catch(() => null);
  if (!update || typeof update !== 'object') return new Response('ok');
  // The bot sits in group chats as an admin and so sees EVERY message there. Only commands (and the move-to-supergroup notice)
  // need an answer: skip the rest before it costs a database write, so a busy or hostile group cannot eat the daily D1 quota.
  const gm = update.message;
  if (gm && gm.chat?.type !== 'private' && !gm.migrate_to_chat_id && !String(gm.text || '').startsWith('/')) return new Response('ok');
  if (flooding(env, gm?.from?.id || update.callback_query?.from?.id)) return new Response('ok'); // one person hammering the bot: ignored for a few seconds
  if (await alreadyHandled(env, update.update_id)) return new Response('ok'); // a Telegram retry of an update we already answered
  await loadSubjects(env);
  if (update.message) await onMessage(env, update.message);
  else if (update.callback_query) await onCallback(env, update.callback_query);
  else if (update.my_chat_member) await onMyChatMember(env, update.my_chat_member);
  await track(env, update);
  flushSoon(env, ctx);
  return new Response('ok');
}

/**
 * Mini App opened → +1 "📱 Mini App" in /stats. Fire-and-forget from the page (no body, no cookies, nothing personal);
 * one count per address per minute, so reloading or a script can't inflate it much. Counted in the same buffered way as the bot's actions.
 */
const appHits = new Map();
function onAppHit(request, env, ctx) {
  const ip = clientIp(request), now = Date.now();
  if (request.method === 'POST' && !(appHits.get(ip) > now - 60e3)) {
    appHits.set(ip, now);
    if (appHits.size > 5000) appHits.clear();
    const key = `${ymd(tashkentNow(now))}|app`;
    usageBuf.set(key, (usageBuf.get(key) || 0) + 1);
    flushSoon(env, ctx);
  }
  return new Response(null, { status: 204, headers: { 'access-control-allow-origin': '*' } });
}

// ---------------------------------------------------------------- 📝 group tasks ("Vazifalar")
// Anybody in a group can post a task for one of the group's subjects. The group itself keeps it honest: 👍 from enough classmates
// confirms it (then everybody is reminded), 🚩 hides it, and when half of the group has flagged one person's tasks that person can no
// longer post in the group (the admin can lift it with /vunban). Who is asking is always proven by Telegram's signed initData, and the
// group is read from the database — never from the request.

const taskName = (u) => [u.first_name, u.last_name].filter(Boolean).join(' ').replace(/\s+/g, ' ').trim().slice(0, 40) || 'Talaba';
const dayMs = (day) => Date.parse(day + 'T00:00:00Z') - 5 * 3600e3; // the start of a Tashkent day, in ms
const taskMemberRow = (D, uid) => D.prepare("SELECT chat_id, group_id, group_name, lang FROM chats WHERE chat_id = ? AND kind = 'private' AND group_id IS NOT NULL AND role != 'teacher'").bind(uid).first();
const taskMembers = async (D, gid) => Math.max(1, (await D.prepare("SELECT COUNT(*) n FROM chats WHERE kind = 'private' AND role != 'teacher' AND group_id = ?").bind(gid).first())?.n || 0);
const taskBanned = async (D, gid, uid) => !!(await D.prepare('SELECT 1 x FROM task_ban WHERE gid = ? AND uid = ?').bind(gid, uid).first());
const lastTaskCall = new Map(); // user → time of the last call (a brake on hammering)

async function onTasksApi(request, env) {
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: corsFor(env) });
  if (request.method !== 'POST') return jsonCors(env, { ok: false, error: 'method' }, 405);
  if (Number(request.headers.get('content-length') || 0) > 20000) return jsonCors(env, { ok: false, error: 'too big' }, 413);
  const body = await request.json().catch(() => null);
  if (!body || typeof body !== 'object') return jsonCors(env, { ok: false, error: 'bad request' }, 400);
  const user = await verifyInitData(env, body.initData);
  if (!user) return jsonCors(env, { ok: false, error: 'auth' }, 401);
  const nowMs = Date.now();
  if (nowMs - (lastTaskCall.get(user.id) || 0) < Number(env.TASK_BRAKE_MS ?? 300)) return jsonCors(env, { ok: false, error: 'wait' }, 429);
  if (lastTaskCall.size > 1000) lastTaskCall.clear();
  lastTaskCall.set(user.id, nowMs);

  const D = await db(env);
  const me = await taskMemberRow(D, user.id);
  if (!me) return jsonCors(env, { ok: false, error: 'nogroup' });
  const gid = me.group_id;
  const admin = isAdminUser(env, user);
  const tn = tashkentNow(nowMs), today = ymd(tn);
  const id = Number.isSafeInteger(body.id) ? body.id : 0;
  const mine = async () => {
    const t = id ? await D.prepare('SELECT * FROM tasks WHERE id = ? AND gid = ?').bind(id, gid).first() : null;
    return t;
  };

  if (body.op === 'list') {
    await loadSubjects(env);
    const [group, index, members, banned] = await Promise.all([getGroup(env, gid), getIndex(env), taskMembers(D, gid), taskBanned(D, gid, user.id)]);
    const nl = group && index ? lessonDates(group, index, tn) : {};
    const subjects = subjectsOf(group).map((name) => ({ n: name, next: (nl[subjectKey(name)] || [])[0] || null, dates: nl[subjectKey(name)] || [] }));
    const rows = (await D.prepare(`SELECT t.id, t.subj, t.body, t.due, t.uid, t.uname, t.at, t.st, t.up, t.down, v.v my, (s.uid IS NOT NULL) sub
      FROM tasks t LEFT JOIN task_votes v ON v.tid = t.id AND v.uid = ? LEFT JOIN task_subs s ON s.tid = t.id AND s.uid = ?
      WHERE t.gid = ? AND t.due >= ? AND (t.st != 2 OR t.uid = ? OR ? = 1) ORDER BY t.due, t.id LIMIT 120`)
      .bind(user.id, user.id, gid, ymd(addDays(tn, -1)), user.id, admin ? 1 : 0).all()).results || [];
    const left = Math.max(0, TASKS_PER_DAY - ((await D.prepare('SELECT COUNT(*) n FROM tasks WHERE uid = ? AND at >= ?').bind(user.id, dayMs(today)).first())?.n || 0));
    return jsonCors(env, {
      ok: true, gid, gname: me.group_name, members, banned, left, admin, today,
      need: { up: approveAt(members), down: hideAt(members) },
      subjects,
      tasks: rows.map((r) => ({ id: r.id, subj: r.subj, body: r.body, due: r.due, by: r.uname || '', mine: r.uid === user.id, st: r.st, up: r.up, down: r.down, my: r.my || 0, sub: !!r.sub, at: r.at })),
    });
  }

  if (body.op === 'add') {
    if (await taskBanned(D, gid, user.id)) return jsonCors(env, { ok: false, error: 'banned' });
    await loadSubjects(env);
    const [group, index] = await Promise.all([getGroup(env, gid), getIndex(env)]);
    const subj = subjectsOf(group).find((n) => n === body.subj);
    if (!subj) return jsonCors(env, { ok: false, error: 'subject' });
    const text = cleanTaskText(body.text);
    if (text.length < 3) return jsonCors(env, { ok: false, error: 'text' });
    let due = null;
    if (body.due === 'next') due = nextLessons(group, index, tn)[subjectKey(subj)] || null;
    else {
      due = validDay(body.due);
      if (due && (due < today || due > ymd(addDays(tn, TASK_HORIZON)))) due = null;
    }
    if (!due) return jsonCors(env, { ok: false, error: 'due' });
    const used = (await D.prepare('SELECT COUNT(*) n FROM tasks WHERE uid = ? AND at >= ?').bind(user.id, dayMs(today)).first())?.n || 0;
    if (used >= TASKS_PER_DAY) return jsonCors(env, { ok: false, error: 'limit' });
    if (await D.prepare('SELECT 1 x FROM tasks WHERE gid = ? AND subj = ? AND body = ? AND due >= ?').bind(gid, subj, text, today).first()) return jsonCors(env, { ok: false, error: 'dup' });
    const ins = await D.prepare('INSERT INTO tasks (gid, subj, body, due, uid, uname, at) VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING id').bind(gid, subj, text, due, user.id, taskName(user), nowMs).first();
    await D.prepare('INSERT OR IGNORE INTO task_subs (tid, uid) VALUES (?, ?)').bind(ins.id, user.id).run(); // the author is reminded too
    return jsonCors(env, { ok: true, id: ins.id, due });
  }

  if (body.op === 'vote') {
    const t = await mine();
    if (!t || t.uid === user.id) return jsonCors(env, { ok: false, error: 'bad request' }, 400);
    const v = body.v === 1 ? 1 : body.v === -1 ? -1 : 0;
    if (v === 0) await D.prepare('DELETE FROM task_votes WHERE tid = ? AND uid = ?').bind(t.id, user.id).run();
    else await D.prepare('INSERT OR REPLACE INTO task_votes (tid, uid, v) VALUES (?, ?, ?)').bind(t.id, user.id, v).run();
    const c = await D.prepare('SELECT COALESCE(SUM(v = 1), 0) up, COALESCE(SUM(v = -1), 0) down FROM task_votes WHERE tid = ?').bind(t.id).first();
    const members = await taskMembers(D, gid);
    const st = taskState(c.up, c.down, members);
    await D.prepare('UPDATE tasks SET up = ?, down = ?, st = ? WHERE id = ?').bind(c.up, c.down, st, t.id).run();
    let banned = false;
    if (v === -1) {
      // different classmates who have flagged this author's tasks (a person who left the group no longer counts)
      const n = (await D.prepare(`SELECT COUNT(DISTINCT v.uid) n FROM task_votes v JOIN tasks t ON t.id = v.tid
        JOIN chats c ON c.chat_id = v.uid AND c.group_id = t.gid AND c.kind = 'private' AND c.role != 'teacher'
        WHERE t.gid = ? AND t.uid = ? AND v.v = -1`).bind(gid, t.uid).first())?.n || 0;
      if (n >= banAt(members)) {
        const r = await D.prepare('INSERT OR IGNORE INTO task_ban (gid, uid, at) VALUES (?, ?, ?)').bind(gid, t.uid, nowMs).run();
        if (r.meta?.changes) {
          banned = true;
          await D.prepare('UPDATE tasks SET st = 2 WHERE gid = ? AND uid = ?').bind(gid, t.uid).run();
          const a = await getChat(env, t.uid);
          await send(env, t.uid, taskTx(a?.lang).banned).catch(() => {});
        }
      }
    }
    return jsonCors(env, { ok: true, up: c.up, down: c.down, st: banned ? 2 : st, my: v });
  }

  if (body.op === 'sub') {
    const t = await mine();
    if (!t || (t.st === 2 && t.uid !== user.id)) return jsonCors(env, { ok: false, error: 'bad request' }, 400);
    if (body.on) await D.prepare('INSERT OR IGNORE INTO task_subs (tid, uid) VALUES (?, ?)').bind(t.id, user.id).run();
    else await D.prepare('DELETE FROM task_subs WHERE tid = ? AND uid = ?').bind(t.id, user.id).run();
    return jsonCors(env, { ok: true, sub: !!body.on });
  }

  if (body.op === 'del') {
    const t = await mine();
    if (!t || (t.uid !== user.id && !admin)) return jsonCors(env, { ok: false, error: 'bad request' }, 400);
    await D.batch([
      D.prepare('DELETE FROM task_votes WHERE tid = ?').bind(t.id), D.prepare('DELETE FROM task_subs WHERE tid = ?').bind(t.id),
      D.prepare('DELETE FROM task_sent WHERE tid = ?').bind(t.id), D.prepare('DELETE FROM tasks WHERE id = ?').bind(t.id),
    ]);
    return jsonCors(env, { ok: true });
  }
  return jsonCors(env, { ok: false, error: 'bad request' }, 400);
}

/**
 * Task messages, sent from the Worker's own 10-minute cron in small batches (a Worker may only make ~50 outgoing calls at a time):
 *  k 0 — "a new task, confirmed by your group" to the group (those with the evening reminder on) — once per task,
 *  k 1 — the evening before the due day (from 18:00), k 2 — the due day (07:00–12:00): to the people who pressed 🔔 and, for a
 *        confirmed task, to the whole group. Who has been told is kept in task_sent, so a batch that stops half way goes on next time.
 */
const TASK_SENDS_PER_TICK = 25;
async function tasksTick(env, at) {
  if (!env.BOT_TOKEN) return;
  const tn = tashkentNow(at), today = ymd(tn);
  const nowMin = tn.getUTCHours() * 60 + tn.getUTCMinutes();
  if (nowMin < 6 * 60 || nowMin > 22 * 60) return; // night: nothing is sent and nothing is read
  const D = await db(env);
  if ((await D.prepare("SELECT v FROM admin_state WHERE k = 'tasks_gc'").first())?.v !== today) {
    // old tasks go away a month after their due date, with everything that hangs on them
    const old = ymd(addDays(tn, -TASK_KEEP_DAYS));
    await D.batch([
      D.prepare('DELETE FROM task_votes WHERE tid IN (SELECT id FROM tasks WHERE due < ?)').bind(old),
      D.prepare('DELETE FROM task_subs WHERE tid IN (SELECT id FROM tasks WHERE due < ?)').bind(old),
      D.prepare('DELETE FROM task_sent WHERE tid IN (SELECT id FROM tasks WHERE due < ?)').bind(old),
      D.prepare('DELETE FROM tasks WHERE due < ?').bind(old),
      D.prepare("INSERT OR REPLACE INTO admin_state (k, v) VALUES ('tasks_gc', ?)").bind(today),
    ]);
  }
  const tomorrow = ymd(addDays(tn, 1));
  const jobs = [];
  jobs.push(...((await D.prepare('SELECT * FROM tasks WHERE st = 1 AND s0 = 0 AND due >= ? ORDER BY id LIMIT 10').bind(today).all()).results || []).map((t) => [t, 0]));
  if (nowMin >= 18 * 60) jobs.push(...((await D.prepare('SELECT * FROM tasks WHERE due = ? AND st != 2 ORDER BY id LIMIT 10').bind(tomorrow).all()).results || []).map((t) => [t, 1]));
  if (nowMin >= 7 * 60 && nowMin <= 12 * 60) jobs.push(...((await D.prepare('SELECT * FROM tasks WHERE due = ? AND st != 2 ORDER BY id LIMIT 10').bind(today).all()).results || []).map((t) => [t, 2]));
  let budget = TASK_SENDS_PER_TICK;
  const sent = [];
  for (const [t, k] of jobs) {
    if (budget <= 0) break;
    const who = (await D.prepare(`SELECT c.chat_id, c.lang, c.group_id FROM chats c WHERE c.kind = 'private'
      AND c.chat_id NOT IN (SELECT chat_id FROM task_sent WHERE tid = ? AND k = ?)
      AND ((? = 0 AND c.group_id = ? AND c.role != 'teacher' AND c.remind_at >= 0 AND c.chat_id != ?)
        OR (? > 0 AND ((? = 1 AND c.group_id = ? AND c.role != 'teacher' AND c.remind_at >= 0) OR EXISTS (SELECT 1 FROM task_subs s WHERE s.tid = ? AND s.uid = c.chat_id))))
      ORDER BY c.chat_id LIMIT ?`).bind(t.id, k, k, t.gid, t.uid, k, t.st, t.gid, t.id, budget + 1).all()).results || [];
    const batch = who.slice(0, budget);
    for (const c of batch) {
      const x = taskTx(c.lang);
      const head = k === 0 ? x.fresh : k === 1 ? x.tomorrow : x.today;
      const [yy, mm, dd] = t.due.split('-');
      const text = `${head} · <b>${esc(t.subj)}</b>\n${esc(t.body)}\n\n⏰ ${x.due}: ${dd}.${mm}.${yy}` + `\n👤 ${x.by}: ${esc(t.uname || '')}` + (t.st === 1 ? `\n${x.approved}` : '');
      await send(env, c.chat_id, text, { reply_markup: { inline_keyboard: [[{ text: x.open, web_app: { url: `${appUrl(env, t.gid, c.lang, 'student')}&tab=tasks` } }]] } }).catch(() => {});
      sent.push(D.prepare('INSERT OR IGNORE INTO task_sent (tid, k, chat_id) VALUES (?, ?, ?)').bind(t.id, k, c.chat_id));
    }
    budget -= batch.length;
    if (k === 0 && who.length <= batch.length) sent.push(D.prepare('UPDATE tasks SET s0 = 1 WHERE id = ?').bind(t.id)); // everybody has been told
  }
  if (sent.length) await D.batch(sent);
}

// ---------------------------------------------------------------- the admin bot (@tdiujadval_admin_bot)
// A separate bot for the owner's work: statistics, feedback (read + answer), announcements. Students never see it, and it never
// messages students itself — answers and announcements still go out through the student bot, the only one they started.

const adminWebhookSecret = async (env) => (await sha256hex('tga:' + env.ADMIN_KEY)).slice(0, 48);
let adminBotUser = null;
async function adminBotName(env) {
  if (!hasAdminBot(env)) return null;
  if (!adminBotUser) { const r = await atg(env, 'getMe', {}); if (r?.ok) adminBotUser = r.result.username; }
  return adminBotUser;
}

let adminBotReadyFor = null;
/** Points the admin bot's webhook at this Worker and sets its menu — once per token (remembered in the database). */
async function ensureAdminBot(env, origin) {
  if (!hasAdminBot(env) || !env.ADMIN_KEY || !/^(https:\/\/|http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$)/.test(origin)) return;
  const sig = (await sha256hex('abot:' + env.ADMIN_BOT_TOKEN + '|' + origin)).slice(0, 32);
  if (adminBotReadyFor === sig) return;
  const D = await db(env);
  const have = (await D.prepare("SELECT v FROM admin_state WHERE k = 'abot'").first())?.v;
  if (have === sig) { adminBotReadyFor = sig; return; }
  const r = await atg(env, 'setWebhook', { url: `${origin}/tga`, secret_token: await adminWebhookSecret(env), allowed_updates: ['message', 'callback_query'], drop_pending_updates: true });
  if (!r?.ok) return;
  await setupAdminBotMenu(env);
  await D.prepare("INSERT OR REPLACE INTO admin_state (k, v) VALUES ('abot', ?)").bind(sig).run();
  adminBotReadyFor = sig;
}
async function setupAdminBotMenu(env) {
  await atg(env, 'setMyCommands', { commands: [
    { command: 'start', description: '🏠 Bosh menyu' },
    { command: 'stats', description: '📊 Statistika' },
    { command: 'fikrlar', description: "✍️ So'nggi fikr-mulohazalar" },
    { command: 'elon', description: "📣 E'lon yuborish" },
  ] });
  await atg(env, 'setMyShortDescription', { short_description: 'TDIU Jadval — boshqaruv paneli (faqat jamoa uchun).' });
  if (env.ADMIN_CHAT_ID && siteUrl(env)) {
    await atg(env, 'setChatMenuButton', { chat_id: Number(env.ADMIN_CHAT_ID), menu_button: { type: 'web_app', text: "📣 E'lon", web_app: { url: `${siteUrl(env)}/#tab=admin` } } });
  }
}

// Someone who found the admin bot: a friendly word on what it is, the way to the student bot, and an open door for feedback —
// whatever they write goes to the team like /feedback does, and the answer comes back here (the student bot may not know them).
const VISITOR = {
  uz: { hi: (b) => `👋 Salom! Bu — TDIU Jadval jamoasining xizmat boti.\n\n📅 Dars jadvali, eslatmalar va bo'sh xonalar — ${b ? '@' + b : 'asosiy botda'}.\n✍️ Taklif, xato yoki savolingiz bo'lsa, shu yerga yozing — jamoaga yetkazamiz va shu yerda javob beramiz.`, open: '📅 TDIU Jadval botini ochish', thanks: "✅ Rahmat! Xabaringiz jamoaga yetkazildi. Javob shu yerga keladi.", text: "✍️ Iltimos, matn ko'rinishida yozing." },
  ru: { hi: (b) => `👋 Здравствуйте! Это служебный бот команды TDIU Jadval.\n\n📅 Расписание, напоминания и свободные аудитории — в ${b ? '@' + b : 'основном боте'}.\n✍️ Есть предложение, ошибка или вопрос — напишите сюда, мы передадим команде и ответим здесь же.`, open: '📅 Открыть бот TDIU Jadval', thanks: '✅ Спасибо! Сообщение передано команде. Ответ придёт сюда.', text: '✍️ Пожалуйста, напишите текстом.' },
  en: { hi: (b) => `👋 Hi! This is the TDIU Jadval team's service bot.\n\n📅 Timetable, reminders and free rooms are in ${b ? '@' + b : 'the main bot'}.\n✍️ Have an idea, a bug or a question? Write it here — we'll pass it to the team and answer right here.`, open: '📅 Open the TDIU Jadval bot', thanks: '✅ Thank you! Your message reached the team. The answer will come here.', text: '✍️ Please write it as text.' },
};
async function adminBotVisitor(env, msg) {
  const lang = langFromCode(msg.from?.language_code);
  const V = VISITOR[lang] || VISITOR.uz;
  const send2 = (text, extra = {}) => atg(env, 'sendMessage', { chat_id: msg.chat.id, text, disable_web_page_preview: true, ...extra });
  const command = parseCommand(msg.text || '');
  if (!msg.text || command) {
    if (!msg.text && !command) return send2(V.text);
    const bot = await getBotName(env);
    return send2(V.hi(bot), bot ? { reply_markup: { inline_keyboard: [[{ text: V.open, url: `https://t.me/${bot}` }]] } } : {});
  }
  const recent = await (await db(env)).prepare('SELECT COUNT(*) AS n FROM feedback WHERE chat_id = ? AND created_at > ?').bind(msg.chat.id, Date.now() - 3600e3).first();
  if ((recent?.n || 0) >= 5) return send2(tr(lang).feedbackLimit.replace(/<[^>]+>/g, ''));
  await addFeedback(env, msg.chat.id, msg.from?.username ? '@' + msg.from.username : msg.from?.first_name, msg.text.slice(0, 2000), 'a');
  return send2(V.thanks);
}

const ADMIN_KB = { keyboard: [[{ text: '📊 Statistika' }, { text: '✍️ Fikrlar' }], [{ text: "📣 E'lon" }]], resize_keyboard: true, is_persistent: true };
const adminElonButton = (env) => ({ inline_keyboard: [[{ text: "📣 E'lon oynasini ochish", web_app: { url: `${siteUrl(env)}/#tab=admin` } }]] });

async function onAdminWebhook(request, env) {
  if (!hasAdminBot(env)) return new Response('Not found', { status: 404 });
  if (authBlocked(request)) return tooManyAttempts();
  if (!(await safeEqual(request.headers.get('x-telegram-bot-api-secret-token'), await adminWebhookSecret(env)))) {
    noteAuthFail(request);
    return new Response('Forbidden', { status: 403 });
  }
  if (Number(request.headers.get('content-length') || 0) > 1_000_000) return new Response('Too large', { status: 413 });
  const update = await request.json().catch(() => null);
  if (!update || typeof update !== 'object') return new Response('ok');
  const from = update.message?.from || update.callback_query?.from;
  if (flooding(env, from?.id)) return new Response('ok');
  // the admin bot's update ids are its own sequence: kept apart from the student bot's in the same table (negative)
  if (Number.isSafeInteger(update.update_id) && (await alreadyHandled(env, -1 - update.update_id))) return new Response('ok');
  const msg = update.message, cb = update.callback_query;
  const chatId = msg?.chat?.id ?? cb?.message?.chat?.id;
  if (msg && msg.chat?.type !== 'private') return new Response('ok'); // never works in groups
  if (!isAdminChat(env, chatId) || !isAdminChat(env, from?.id)) {
    if (cb) await atg(env, 'answerCallbackQuery', { callback_query_id: cb.id });
    else if (msg) await adminBotVisitor(env, msg);
    return new Response('ok');
  }
  if (cb) {
    atg(env, 'answerCallbackQuery', { callback_query_id: cb.id });
    if (cb.data === 'adm:stats') await sendStats(env, chatId, cb.message.message_id, true);
    else if (String(cb.data || '').startsWith('bc:')) await onDraftButton(env, cb);
    else if (String(cb.data || '').startsWith('fb:')) await onFeedbackButton(env, cb);
    else if (String(cb.data || '').startsWith('bd:')) await onBcListButton(env, cb);
    return new Response('ok');
  }
  if (!msg) return new Response('ok');
  if (!msg.text) { await startDraft(env, msg); return new Response('ok'); } // a photo / video / file sent or forwarded → an announcement draft
  const command = parseCommand(msg.text);
  const t = msg.text.trim();
  const cmd = command?.cmd || (t === '📊 Statistika' ? 'stats' : t === '✍️ Fikrlar' ? 'fikrlar' : t === "📣 E'lon" ? 'elon' : null);
  if (cmd === 'start' || cmd === 'menu' || cmd === 'help') {
    await atg(env, 'sendMessage', { chat_id: chatId, parse_mode: 'HTML', reply_markup: ADMIN_KB, text: [
      '🛠 <b>TDIU Jadval — boshqaruv</b>', '',
      '📊 <b>Statistika</b> — foydalanuvchilar va faollik',
      "✍️ <b>Fikrlar</b> — so'nggi fikr-mulohazalar; javob berish uchun xabarga <b>Reply</b> qiling",
      "📣 <b>E'lon</b> — shaxsiy chatlarga e'lon (chap pastdagi tugma ham ochadi)",
      "📨 Yoki istalgan xabarni — matn, rasm, video, GIF, fayl — shu yerga yuboring yoki <b>forward</b> qiling: e'lon loyihasi bo'ladi, faqat tasdiqlaganingizdan keyin yuboriladi", '',
      "Yangi fikr-mulohaza kelsa, shu yerga keladi. Javobingiz talabaga @tdiujadval_bot orqali boradi.",
    ].join('\n') });
    await setupAdminBotMenu(env);
    return new Response('ok');
  }
  if (cmd === 'stats') { await sendStats(env, chatId, null, true); return new Response('ok'); }
  if (cmd === 'vunban') { await taskUnban(env, chatId, command.arg); return new Response('ok'); }
  if (cmd === 'elon') {
    if (siteUrl(env)) await atg(env, 'sendMessage', { chat_id: chatId, text: "📣 E'lon yuborish oynasi:", reply_markup: adminElonButton(env) });
    await sendBcList(env, chatId);
    return new Response('ok');
  }
  if (cmd === 'fikrlar') {
    await sendFeedbackPage(env, chatId, 0);
    return new Response('ok');
  }
  // an answer to feedback: Reply to the forwarded message, or /reply <id> text — delivered by the STUDENT bot
  let target = null, text = null, via = 's';
  if (cmd === 'reply') {
    const m = /^(-?\d+)\s+([\s\S]+)$/.exec(command.arg || '');
    if (!m) { await atg(env, 'sendMessage', { chat_id: chatId, parse_mode: 'HTML', text: '↩️ Format: <code>/reply 123456789 javob matni</code>\nyoki fikr xabariga Reply qiling.' }); return new Response('ok'); }
    target = Number(m[1]); text = m[2];
  } else if (!command && msg.reply_to_message?.message_id) {
    const r = await (await db(env)).prepare('SELECT chat_id, via FROM feedback_replies_a WHERE admin_msg_id = ?').bind(msg.reply_to_message.message_id).first();
    if (r) { target = r.chat_id; text = msg.text; via = r.via; }
  }
  if (target != null && Number.isSafeInteger(target)) {
    const trow = await getChat(env, target);
    const body = tr(trow?.lang || 'uz').adminReply(esc(String(text).slice(0, 3500)));
    // back the way it came: through the admin bot to someone who wrote there, through the student bot otherwise
    const res = via === 'a' ? await atg(env, 'sendMessage', { chat_id: target, text: body, parse_mode: 'HTML' }) : await send(env, target, body);
    await atg(env, 'sendMessage', { chat_id: chatId, reply_to_message_id: msg.message_id, text: res.ok ? '✅ Javob yuborildi.' : "❌ Yuborilmadi (foydalanuvchi botni bloklagan bo'lishi mumkin)." });
    return new Response('ok');
  }
  if (command) { await atg(env, 'sendMessage', { chat_id: chatId, text: "Buyruqni tanlang 👇", reply_markup: ADMIN_KB }); return new Response('ok'); }
  if (msg.reply_to_message) { await atg(env, 'sendMessage', { chat_id: chatId, text: "↩️ Bu xabar fikr-mulohaza emas — javob hech kimga yuborilmadi." }); return new Response('ok'); }
  await startDraft(env, msg); // any other text written or forwarded here → an announcement draft (sent only after confirmation)
  return new Response('ok');
}

// ---- 📋 the last announcements in the admin bot, each with 🗑 (asks once more, then deletes every copy from the students' chats)
const BC_STATUS = { queued: '⏳ navbatda', sending: '📤 yuborilmoqda', done: '✅ yuborildi', cancelled: '🚫 bekor qilindi' };
async function sendBcList(env, chatId, editId = null, note = '') {
  const list = await bcRecent(await db(env), 5);
  const when = (ms) => { const tn = tashkentNow(ms || 0); return `${ymd(tn).slice(8, 10)}.${ymd(tn).slice(5, 7)} ${hhmm(tn.getUTCHours() * 60 + tn.getUTCMinutes())}`; };
  const text = list.length ? [
    note || null,
    "📋 <b>So'nggi e'lonlar</b>",
    ...list.map((b) => `\n<b>#${b.id}</b> · ${when(b.created_at)} · ${b.deleted_at ? "🗑 o'chirildi" : BC_STATUS[b.status] || esc(b.status)}\n${b.sent}/${b.total} ga yetdi${b.ttl && !b.deleted_at ? ` · ⏳ ${b.ttl} soatda o'chadi` : ''}`),
    "\n🗑 — yuborilgan e'lonni hamma chatlardan o'chirish (Telegram faqat 48 soat ichida ruxsat beradi).",
  ].filter((x) => x !== null).join('\n') : "📋 Hali e'lon yuborilmagan.";
  const rows = list.filter((b) => b.deletable).map((b) => [{ text: `🗑 #${b.id} ni o'chirish`, callback_data: `bd:${b.id}` }]);
  rows.push([{ text: '🔄 Yangilash', callback_data: 'bd:l' }]);
  const body = { chat_id: chatId, text, parse_mode: 'HTML', reply_markup: { inline_keyboard: rows } };
  return editId ? atg(env, 'editMessageText', { ...body, message_id: editId }) : atg(env, 'sendMessage', body);
}
async function onBcListButton(env, cb) {
  const [, id, yes] = String(cb.data).split(':');
  const chatId = cb.message.chat.id, mid = cb.message.message_id;
  if (id === 'l' || !/^\d+$/.test(id || '')) return sendBcList(env, chatId, mid);
  const D = await db(env);
  if (yes !== 'y') {
    const b = (await bcRecent(D, 20)).find((x) => x.id === Number(id));
    if (!b) return sendBcList(env, chatId, mid);
    return atg(env, 'editMessageText', { chat_id: chatId, message_id: mid, parse_mode: 'HTML', text: `🗑 <b>#${b.id}</b> e'lonini o'chirasizmi?\n\nU <b>${b.ids}</b> ta chatdan o'chiriladi (bir necha daqiqada). Buni qaytarib bo'lmaydi.`, reply_markup: { inline_keyboard: [[{ text: "🗑 Ha, o'chirish", callback_data: `bd:${b.id}:y` }], [{ text: '↩️ Orqaga', callback_data: 'bd:l' }]] } });
  }
  const r = await bcDeleteNow(env, D, Number(id));
  const why = { 'too old': "48 soatdan oshgan — Telegram endi o'chirishga ruxsat bermaydi", already: "allaqachon o'chirilgan", 'no ids': "bu e'lon yangilanishdan oldin yuborilgan, nusxalari saqlanmagan", 'not found': 'topilmadi' };
  return sendBcList(env, chatId, mid, r.ok ? `✅ #${id} o'chirilmoqda: ${r.n} ta chatdan bir necha daqiqada o'chadi.\n` : `❌ #${id}: ${why[r.error] || r.error}.\n`);
}

// ---- ✍️ Fikrlar: the last 3 in ONE message (newest first), with "older / newer" paging. Each has a ↩️ button: it posts a short
// "write your answer" prompt (force_reply), and replying to that prompt goes back to that person — the usual Reply route.
const FB_PAGE = 3;
async function sendFeedbackPage(env, chatId, offset = 0, editId = null) {
  const D = await db(env);
  offset = Math.max(0, Math.floor(Number(offset) || 0));
  const [{ results }, cnt] = await Promise.all([
    D.prepare('SELECT id, chat_id, name, text, created_at, via FROM feedback ORDER BY id DESC LIMIT ? OFFSET ?').bind(FB_PAGE, offset).all(),
    D.prepare('SELECT COUNT(*) n FROM feedback').first(),
  ]);
  const total = cnt?.n || 0;
  const when = (ms) => { const tn = tashkentNow(ms || 0); return `${ymd(tn).slice(8, 10)}.${ymd(tn).slice(5, 7)} ${hhmm(tn.getUTCHours() * 60 + tn.getUTCMinutes())}`; };
  let text, rows = [];
  if (!results.length) {
    text = total ? '✍️ Bundan oldingi fikr yo\'q.' : "✍️ Hali fikr-mulohaza yo'q.";
  } else {
    text = [
      `✍️ <b>So'nggi fikrlar</b> (${offset + 1}–${offset + results.length} / ${total})`,
      ...results.map((f, i) => `\n<b>${offset + i + 1}.</b> ${esc(f.name || 'Anonim')} · <i>${when(f.created_at)}</i>${f.via === 'a' ? ' · <i>admin bot</i>' : ''}\n${esc(String(f.text).slice(0, 1000))}${String(f.text).length > 1000 ? '…' : ''}`),
      '\n↩️ Javob berish uchun pastdagi tugmani bosing.',
    ].join('\n');
    rows.push(results.map((f, i) => ({ text: `↩️ ${offset + i + 1}-ga javob`, callback_data: `fb:r:${f.id}` })));
  }
  const nav = [];
  if (offset > 0) nav.push({ text: '⬅️ Yangiroqlar', callback_data: `fb:p:${Math.max(0, offset - FB_PAGE)}` });
  if (offset + FB_PAGE < total) nav.push({ text: 'Oldingi 3 ta ➡️', callback_data: `fb:p:${offset + FB_PAGE}` });
  if (nav.length) rows.push(nav);
  const body = { chat_id: chatId, text, parse_mode: 'HTML', disable_web_page_preview: true, reply_markup: { inline_keyboard: rows } };
  return editId ? atg(env, 'editMessageText', { ...body, message_id: editId }) : atg(env, 'sendMessage', body);
}

async function onFeedbackButton(env, cb) {
  const [, act, val] = String(cb.data).split(':');
  const chatId = cb.message.chat.id;
  if (act === 'p') return sendFeedbackPage(env, chatId, val, cb.message.message_id);
  if (act !== 'r' || !/^\d+$/.test(val || '')) return;
  const D = await db(env);
  const f = await D.prepare('SELECT chat_id, name, text, via FROM feedback WHERE id = ?').bind(Number(val)).first();
  if (!f) return atg(env, 'sendMessage', { chat_id: chatId, text: '⌛ Bu fikr topilmadi.' });
  const excerpt = String(f.text).slice(0, 200) + (String(f.text).length > 200 ? '…' : '');
  const r = await atg(env, 'sendMessage', { chat_id: chatId, parse_mode: 'HTML', text: `↩️ <b>${esc(f.name || 'Anonim')}</b> ga javobingizni yozing:\n<i>«${esc(excerpt)}»</i>`, reply_markup: { force_reply: true, input_field_placeholder: 'Javob matni…' } });
  if (r?.ok && r.result?.message_id) await D.prepare('INSERT OR REPLACE INTO feedback_replies_a (admin_msg_id, chat_id, via, created_at) VALUES (?,?,?,?)').bind(r.result.message_id, f.chat_id, f.via === 'a' ? 'a' : 's', Date.now()).run();
}

// ---- announcements from the admin bot: send or FORWARD anything (text, photo, video, GIF, file) → a draft.
// The draft is first copied into the owner's own chat with the STUDENT bot — exactly what students will see (file ids belong to one
// bot, so media is re-uploaded through the student bot) — then the owner picks the audience and must confirm with the recipient count.
// Students get a copy of that message (copyMessage: no "forwarded from" line), through the same queue as the Mini App's E'lon.
const DRAFT_MAX_FILE = 20 * 1024 * 1024; // Telegram lets a bot download files up to 20 MB
const AUD_LANG = [['all', 'Hammasi'], ['uz', 'UZ'], ['ru', 'RU'], ['en', 'EN']];
const AUD_ROLE = [['all', 'Hammasi'], ['student', 'Talaba'], ['teacher', "O'qituvchi"]];
// how long the announcement stays in the students' chats (hours; 0 = for good). Telegram lets a bot delete its message for 48 h.
const BC_TTL = [[0, '♾ Doim'], [1, '1 soat'], [3, '3 soat'], [6, '6 soat'], [12, '12 soat'], [24, '24 soat']];
const ttlText = (h) => (h ? `⏳ ${h} soatdan keyin o'chiriladi` : '♾ Doim turadi (o\'chirilmaydi)');
const draftGet = async (env) => JSON.parse((await (await db(env)).prepare("SELECT v FROM admin_state WHERE k = 'bc_draft'").first())?.v || 'null');
const draftPut = async (env, d) => (await db(env)).prepare("INSERT OR REPLACE INTO admin_state (k, v) VALUES ('bc_draft', ?)").bind(JSON.stringify(d)).run();

function draftMedia(msg) {
  if (msg.photo?.length) { const p = msg.photo[msg.photo.length - 1]; return { method: 'sendPhoto', field: 'photo', file: p, name: 'photo.jpg', type: 'image/jpeg' }; }
  if (msg.video) return { method: 'sendVideo', field: 'video', file: msg.video, name: msg.video.file_name || 'video.mp4', type: msg.video.mime_type || 'video/mp4', extra: { supports_streaming: 'true', width: msg.video.width, height: msg.video.height, duration: msg.video.duration } };
  if (msg.animation) return { method: 'sendAnimation', field: 'animation', file: msg.animation, name: msg.animation.file_name || 'animation.mp4', type: msg.animation.mime_type || 'video/mp4' };
  if (msg.document) return { method: 'sendDocument', field: 'document', file: msg.document, name: msg.document.file_name || 'file', type: msg.document.mime_type || 'application/octet-stream' };
  return null;
}

let lastAlbum = null;
async function startDraft(env, msg) {
  const say = (text, extra = {}) => atg(env, 'sendMessage', { chat_id: msg.chat.id, text, parse_mode: 'HTML', ...extra });
  if (msg.media_group_id) {
    if (lastAlbum !== msg.media_group_id) { lastAlbum = msg.media_group_id; await say("🖼 Albom (bir nechta rasm/video birga) qo'llab-quvvatlanmaydi. Bitta rasm yoki videoni alohida yuboring."); }
    return;
  }
  const media = draftMedia(msg);
  if (!media && !msg.text) return say("📣 E'lon uchun matn, rasm, video, GIF yoki fayl yuboring (forward ham bo'ladi).");
  const adminId = Number(env.ADMIN_CHAT_ID);
  let r;
  if (!media) {
    r = await tg(env, 'sendMessage', { chat_id: adminId, text: msg.text.slice(0, 4096), entities: msg.entities, link_preview_options: { is_disabled: true } });
  } else {
    if ((media.file.file_size || 0) > DRAFT_MAX_FILE) return say('📦 Fayl juda katta (20 MB dan oshmasin). Kichikroq video yuboring.');
    const f = await atg(env, 'getFile', { file_id: media.file.file_id });
    if (!f?.ok || !f.result?.file_path) return say("❌ Faylni olib bo'lmadi (20 MB dan katta bo'lishi mumkin).");
    const bin = await fetch(`${tgBase(env)}/file/bot${env.ADMIN_BOT_TOKEN}/${f.result.file_path}`);
    if (!bin.ok) return say("❌ Faylni yuklab bo'lmadi, qayta urinib ko'ring.");
    const fd = new FormData();
    fd.append('chat_id', String(adminId));
    if (msg.caption) fd.append('caption', msg.caption.slice(0, 1024));
    if (msg.caption_entities) fd.append('caption_entities', JSON.stringify(msg.caption_entities));
    for (const [k, v] of Object.entries(media.extra || {})) if (v != null) fd.append(k, String(v));
    fd.append(media.field, new Blob([await bin.arrayBuffer()], { type: media.type }), media.name);
    const res = await fetch(`${tgBase(env)}/bot${env.BOT_TOKEN}/${media.method}`, { method: 'POST', body: fd });
    r = await res.json().catch(() => ({ ok: false }));
  }
  if (!r?.ok || !r.result?.message_id) return say("❌ Namunani @tdiujadval_bot ga yuborib bo'lmadi. U yerda botni ishga tushirganmisiz (Start)?");
  const d = { id: Math.random().toString(36).slice(2, 8), src: r.result.message_id, kind: media ? media.field : 'text', filter: { lang: 'all', role: 'all', group: '', scope: 'all' }, app: true, invite: true, ttl: 0, at: Date.now() };
  await draftPut(env, d);
  await refreshDraftPreview(env, d);
  const panel = await draftPanel(env, d);
  await say(panel.text, { reply_markup: panel.markup });
}

/** The buttons under the student-bot sample follow the draft's settings, so the sample stays exactly what students get. */
async function refreshDraftPreview(env, d) {
  const mine = await (await db(env)).prepare('SELECT role, group_id FROM chats WHERE chat_id = ?').bind(Number(env.ADMIN_CHAT_ID)).first();
  const m = bcMessage({ texts: {}, app: d.app, invite: d.invite }, { lang: 'uz', role: mine?.role, group_id: mine?.group_id }, await bcPick(env));
  await tg(env, 'editMessageReplyMarkup', { chat_id: Number(env.ADMIN_CHAT_ID), message_id: d.src, reply_markup: m.markup || { inline_keyboard: [] } });
}

async function draftPanel(env, d, confirm = false) {
  const n = await bcCount(await db(env), bcFilter(d.filter));
  const kinds = { text: 'matn', photo: 'rasm', video: 'video', animation: 'GIF', document: 'fayl' };
  const name = (list, v) => list.find((x) => x[0] === v)?.[1] || v;
  if (confirm) {
    return { n, text: [
      "⚠️ <b>Tasdiqlang</b>", '',
      `📣 E'lon (${kinds[d.kind] || d.kind}) <b>${n}</b> ta shaxsiy chatga yuboriladi.`,
      `👥 Til: ${name(AUD_LANG, d.filter.lang)} · Kim: ${name(AUD_ROLE, d.filter.role)}`,
      ttlText(d.ttl || 0),
      "🚫 Guruhlarga yuborilmaydi.", '',
      "Yuborilgach to'xtatib bo'lmaydi — faqat hali yetib bormaganlarini bekor qilish mumkin.",
    ].join('\n'), markup: { inline_keyboard: [[{ text: `✅ Ha, ${n} ta chatga yuborish`, callback_data: `bc:${d.id}:go:${n}` }], [{ text: '↩️ Orqaga', callback_data: `bc:${d.id}:back` }]] } };
  }
  const pick = (list, key) => list.map(([v, t]) => ({ text: (d.filter[key] === v ? '✓ ' : '') + t, callback_data: `bc:${d.id}:${key === 'lang' ? 'l' : 'r'}:${v}` }));
  return { n, text: [
    `📣 <b>Yangi e'lon loyihasi</b> (${kinds[d.kind] || d.kind})`, '',
    "🧪 Namuna @tdiujadval_bot dagi chatingizga yuborildi — talabalar aynan shuni ko'radi.", '',
    `👥 Qabul qiluvchilar: <b>${n}</b> ta shaxsiy chat`,
    `🔘 Ilova va taklif tugmalari: ${d.app || d.invite ? 'bor' : "yo'q"}`,
    ttlText(d.ttl || 0),
  ].join('\n'), markup: { inline_keyboard: [
    pick(AUD_LANG, 'lang'),
    pick(AUD_ROLE, 'role'),
    ...[BC_TTL.slice(0, 3), BC_TTL.slice(3)].map((row) => row.map(([h, t]) => ({ text: ((d.ttl || 0) === h ? '✓ ' : '') + t, callback_data: `bc:${d.id}:t:${h}` }))),
    [{ text: `🔘 Tugmalar: ${d.app || d.invite ? 'bor ✓' : "yo'q"}`, callback_data: `bc:${d.id}:btn` }],
    [{ text: '➡️ Davom etish', callback_data: `bc:${d.id}:ok` }, { text: '❌ Bekor', callback_data: `bc:${d.id}:x` }],
  ] } };
}

async function onDraftButton(env, cb) {
  const [, id, act, val] = String(cb.data).split(':');
  const chatId = cb.message.chat.id, mid = cb.message.message_id;
  const edit = (text, markup) => atg(env, 'editMessageText', { chat_id: chatId, message_id: mid, text, parse_mode: 'HTML', reply_markup: markup || { inline_keyboard: [] } });
  const d = await draftGet(env);
  if (!d || d.id !== id || d.done) return edit("⌛ Bu loyiha eskirgan. E'lonni qaytadan yuboring.");
  if (act === 'x') { d.done = true; await draftPut(env, d); return edit("❌ Bekor qilindi. Hech kimga yuborilmadi."); }
  if (act === 'l' && AUD_LANG.some((x) => x[0] === val)) d.filter.lang = val;
  if (act === 'r' && AUD_ROLE.some((x) => x[0] === val)) d.filter.role = val;
  if (act === 'btn') { d.app = d.invite = !(d.app || d.invite); await refreshDraftPreview(env, d); }
  if (act === 't' && BC_TTL.some((x) => String(x[0]) === val)) d.ttl = Number(val);
  if (act === 'go') {
    const D = await db(env);
    const filter = bcFilter(d.filter);
    const n = await bcCount(D, filter);
    if (!n) return edit("👥 Bu tanlovda qabul qiluvchi yo'q.", (await draftPanel(env, d)).markup);
    if (Number(val) !== n) { const p = await draftPanel(env, d, true); return edit(`⚠️ Qabul qiluvchilar soni o'zgardi (${n}). Qayta tasdiqlang.\n\n` + p.text, p.markup); }
    const busy = await D.prepare("SELECT id FROM broadcasts WHERE status IN ('queued','sending') LIMIT 1").first();
    if (busy) return edit(`⏳ Boshqa e'lon (#${busy.id}) hali yuborilmoqda. U tugagach qayta tasdiqlang.`, { inline_keyboard: [[{ text: '🔄 Qayta urinish', callback_data: `bc:${d.id}:ok` }]] });
    const payload = { copy: { from_chat_id: Number(env.ADMIN_CHAT_ID), message_id: d.src }, kind: d.kind, texts: {}, photo: null, btn: null, app: d.app, invite: d.invite, ttl: d.ttl || 0 };
    const ins = await D.prepare('INSERT INTO broadcasts (created_at, payload, filter, total) VALUES (?, ?, ?, ?) RETURNING id').bind(Date.now(), JSON.stringify(payload), JSON.stringify(filter), n).first();
    d.done = true; await draftPut(env, d);
    await dispatchWorkflow(env);
    return edit(`✅ Navbatga qo'yildi: <b>#${ins.id}</b>, ${n} ta chat.\n${ttlText(d.ttl || 0)}.\nTaxminan 15 daqiqa ichida yuboriladi. Holatini E'lon oynasida ko'rasiz (u yerda bekor qilish ham mumkin).`, { inline_keyboard: [[{ text: "📣 E'lon oynasi", web_app: { url: `${siteUrl(env)}/#tab=admin` } }]] });
  }
  await draftPut(env, d);
  const p = await draftPanel(env, d, act === 'ok');
  return edit(p.text, p.markup);
}

/**
 * True when this update id was seen before (Telegram resends an update it thinks was not answered in time). Kept in memory:
 * a resend comes within seconds, to the same place, and the bot always answers fast — so no database write for every message.
 */
const seenUpdates = new Set();
async function alreadyHandled(env, id) {
  if (!Number.isSafeInteger(id)) return false;
  if (seenUpdates.has(id)) return true;
  seenUpdates.add(id);
  if (seenUpdates.size > 3000) for (const x of [...seenUpdates].slice(0, 1000)) seenUpdates.delete(x);
  return false;
}

/** Activity for the admin's /stats: when each chat last used the bot + a per-day count of every action. Never throws. */
async function track(env, update) {
  try {
    const m = update.message, c = update.callback_query;
    const chat = m?.chat || c?.message?.chat;
    if (!chat) return;
    let k = null;
    // Anyone can type any command name or craft any callback data, so only a FIXED vocabulary is counted — everything else is
    // "other". (Counting raw names let one person fill the usage table with endless junk keys and break the admin's /stats.)
    if (c) { const kind = String(c.data || '').split(':')[0]; k = 'cb:' + (/^[A-Za-z]{1,4}$/.test(kind) ? kind : 'other'); }
    else if (m.text) {
      const cmd = parseCommand(m.text);
      k = cmd ? (COUNTED_COMMANDS.has(cmd.cmd) ? cmd.cmd : 'other') : BUTTONS[m.text.trim()] || (chat.type === 'private' ? (isWherePrompt(m.reply_to_message) ? 'where' : 'text') : null);
    }
    if (!k) return; // ordinary group chatter (the bot is an admin there and sees every message) is not counted
    const now = Date.now();
    const D = await db(env);
    // "active today" needs one mark a day at most: refresh last_seen only when it is from before today (Tashkent) or 3+ hours old
    const tn = tashkentNow(now), today0 = Date.UTC(tn.getUTCFullYear(), tn.getUTCMonth(), tn.getUTCDate()) - (tn.getTime() - now);
    if (!seenChats.has(chat.id) || seenChats.get(chat.id) < Math.max(today0, now - 3 * 3600e3)) {
      await D.prepare('UPDATE chats SET last_seen = ? WHERE chat_id = ? AND (last_seen IS NULL OR last_seen < ?)').bind(now, chat.id, Math.max(today0, now - 3 * 3600e3)).run();
      seenChats.set(chat.id, now);
      if (seenChats.size > 20000) seenChats.clear();
    }
    // usage counters are added up in memory and written together (one row per counter, at most about once a minute)
    const key = `${ymd(tn)}|${k}`;
    usageBuf.set(key, (usageBuf.get(key) || 0) + 1);
    if (now - usageFlushedAt > 30e3 || usageBuf.size > 20) await flushUsage(env);
  } catch (e) {
    console.warn('track', e?.message);
  }
}
const seenChats = new Map(); // chat → when this Worker instance last marked it as seen
const usageBuf = new Map(); // 'YYYY-MM-DD|key' → count not yet written
let usageFlushedAt = 0;
let flushTimer = false;
/** Counts still in memory are written within ~20 s even when no other request comes (a quiet Worker can be shut down any time). */
function flushSoon(env, ctx) {
  if (!usageBuf.size || flushTimer || !ctx?.waitUntil) return;
  flushTimer = true;
  ctx.waitUntil(new Promise((r) => setTimeout(r, 20e3)).then(() => flushUsage(env)).catch(() => {}).finally(() => { flushTimer = false; }));
}
async function flushUsage(env) {
  if (!usageBuf.size) return;
  const items = [...usageBuf]; usageBuf.clear(); usageFlushedAt = Date.now();
  try {
    const D = await db(env);
    await D.batch(items.map(([dk, n]) => { const [day, k] = dk.split('|'); return D.prepare('INSERT INTO usage (day, k, n) VALUES (?, ?, ?) ON CONFLICT(day, k) DO UPDATE SET n = n + excluded.n').bind(day, k, n); }));
  } catch (e) {
    for (const [dk, n] of items) usageBuf.set(dk, (usageBuf.get(dk) || 0) + n); // try again next time
    console.warn('usage flush', e?.message);
  }
}

const COUNTED_COMMANDS = new Set(['today', 'tomorrow', 'week', 'smart', 'settings', 'start', 'help', 'app', 'group', 'setgroup', 'unset', 'teacher', 'where', 'ustoz', 'find',
  'feedback', 'time', 'remind', 'lang', 'language', 'calendar', 'stats', 'reply', 'friends', 'dostlar', 'vazifa', 'tasks']);
const USAGE_NAMES = {
  smart: '📅 Jadval (aqlli tugma)', today: '📅 Bugungi darslar', tomorrow: '➡️ Ertangi darslar', week: '🗓 Haftalik jadval', settings: '⚙️ Sozlamalar',
  start: '▶️ /start', help: '❓ Yordam', app: '📱 /app', group: '👥 Guruh tanlash', teacher: "👨‍🏫 O'qituvchi bo'limi",
  vazifa: '📝 Vazifalar', tasks: '📝 Vazifalar', friends: "👥 Do'stlar", dostlar: "👥 Do'stlar", where: '🔎 Ustoz qayerda?', ustoz: '🔎 Ustoz qayerda?', text: '🔎 Nom yozib qidirish', feedback: '✍️ Fikr yuborish', time: '⏰ Eslatma vaqti', lang: '🌐 Til', setgroup: '🔗 /setgroup (guruhda)',
};

/**
 * End of each day (Tashkent, last cron ticks after 23:40): how many people used the bot that day, kept as admin_state
 * "day:YYYY-MM-DD". last_seen only remembers the LATEST visit, so "active yesterday / on Monday" can't be counted later — this
 * snapshot is what makes the daily-active line in /stats exact. One small write per tick in that window, nothing at other times.
 */
let snapDay = null;
async function dailySnapshot(env, at) {
  const tn = tashkentNow(at);
  if (tn.getUTCHours() * 60 + tn.getUTCMinutes() < 23 * 60 + 40) return;
  const day = ymd(tn);
  if (snapDay === day + tn.getUTCMinutes()) return;
  await flushUsage(env);
  const D = await db(env);
  const today0 = Date.UTC(tn.getUTCFullYear(), tn.getUTCMonth(), tn.getUTCDate()) - (tn.getTime() - at);
  const [c, u] = await D.batch([
    D.prepare("SELECT COUNT(*) total, SUM(kind = 'private') priv, SUM(kind = 'private' AND last_seen >= ?) dau, SUM(created_at >= ?) new FROM chats").bind(today0, today0),
    D.prepare("SELECT SUM(n) n, SUM(CASE WHEN k = 'app' THEN n ELSE 0 END) app FROM usage WHERE day = ?").bind(day),
  ]);
  const r = c.results[0] || {}, x = u.results[0] || {};
  await D.prepare('INSERT OR REPLACE INTO admin_state (k, v) VALUES (?, ?)').bind(`day:${day}`, JSON.stringify({ total: r.total || 0, priv: r.priv || 0, dau: r.dau || 0, new: r.new || 0, acts: x.n || 0, app: x.app || 0 })).run();
  snapDay = day + tn.getUTCMinutes();
}

/** The admin's statistics message (only ever sent to ADMIN_CHAT_ID). editId = refresh an earlier one in place. */
async function sendStats(env, chatId, editId, viaAdminBot = false) {
  await flushUsage(env); // this instance's latest counts
  const D = await db(env);
  const now = Date.now();
  const tn = tashkentNow(now);
  const tz = tn.getTime() - now;
  const today0 = Date.UTC(tn.getUTCFullYear(), tn.getUTCMonth(), tn.getUTCDate()) - tz; // Tashkent midnight
  const yday0 = today0 - 864e5, week0 = today0 - 6 * 864e5, month0 = today0 - 29 * 864e5;
  const day = ymd(tn), dayW = ymd(tashkentNow(week0));
  const days7 = Array.from({ length: 7 }, (_, i) => ymd(tashkentNow(week0 + i * 864e5))); // the last 7 days, today last
  const [a, top, use1, use7, fb, perDay, first, fr, bc, snaps, tk, tb] = await D.batch([
    D.prepare(`SELECT COUNT(*) total, SUM(kind = 'private') priv, SUM(kind != 'private') grp,
      SUM(kind = 'private' AND role = 'teacher') teachers, SUM(kind = 'private' AND group_id IS NOT NULL) picked, SUM(kind != 'private' AND group_id IS NOT NULL) gpicked,
      SUM(created_at >= ?) new0, SUM(created_at >= ? AND created_at < ?) new1, SUM(created_at >= ?) new7, SUM(created_at >= ?) new30,
      SUM(kind = 'private' AND last_seen >= ?) act0, SUM(kind = 'private' AND last_seen >= ?) act7, SUM(kind = 'private' AND last_seen >= ?) act30,
      SUM(kind != 'private' AND last_seen >= ?) gact7,
      SUM(lang = 'uz') uz, SUM(lang = 'ru') ru, SUM(lang = 'en') en,
      SUM(group_id IS NOT NULL AND alerts = 1) alerts, SUM(group_id IS NOT NULL AND remind_at >= 0) remind, SUM(group_id IS NOT NULL AND weekly = 1) weekly,
      SUM(kind = 'private' AND group_id IS NOT NULL AND lr = 1) lr, SUM(kind = 'private' AND group_id IS NOT NULL AND de = 1) de FROM chats`)
      .bind(today0, yday0, today0, week0, month0, today0, week0, month0, week0),
    D.prepare("SELECT group_name, COUNT(*) n FROM chats WHERE group_id IS NOT NULL AND kind = 'private' AND role != 'teacher' GROUP BY group_id ORDER BY n DESC LIMIT 5"),
    D.prepare('SELECT k, n FROM usage WHERE day = ? ORDER BY n DESC').bind(day),
    D.prepare('SELECT k, SUM(n) n FROM usage WHERE day >= ? GROUP BY k ORDER BY n DESC').bind(dayW),
    D.prepare('SELECT COUNT(*) total, SUM(created_at >= ?) today FROM feedback').bind(today0),
    D.prepare("SELECT date((created_at + ?) / 1000, 'unixepoch') d, COUNT(*) n FROM chats WHERE created_at >= ? GROUP BY d ORDER BY d").bind(tz, week0),
    D.prepare('SELECT MIN(day) d FROM usage'),
    D.prepare('SELECT COUNT(*) pairs, COUNT(DISTINCT a) people FROM friends'),
    D.prepare('SELECT id, total, sent, failed, status, created_at FROM broadcasts ORDER BY id DESC LIMIT 1'),
    D.prepare("SELECT k, v FROM admin_state WHERE k >= ? AND k < ?").bind(`day:${days7[0]}`, `day:${day}`),
    D.prepare('SELECT COUNT(*) n, COALESCE(SUM(st = 1), 0) ok, COALESCE(SUM(st = 2), 0) hid, COALESCE(SUM(at >= ?), 0) today FROM tasks WHERE due >= ?').bind(today0, day),
    D.prepare('SELECT b.uid, b.gid, (SELECT group_name FROM chats WHERE group_id = b.gid LIMIT 1) gname FROM task_ban b ORDER BY b.at DESC LIMIT 5'),
  ]);
  const r = a.results[0] || {};
  const ghErr = JSON.parse((await D.prepare("SELECT v FROM admin_state WHERE k = 'gh_err'").first().catch(() => null))?.v || 'null');
  const index = await getIndex(env).catch(() => null);
  const n = (v) => v || 0;
  const pct = (x, of) => (of ? `${Math.round((x / of) * 100)}%` : '—');
  const dm = (s) => `${s.slice(8, 10)}.${s.slice(5, 7)}`;
  const named = (k) => (Object.hasOwn(USAGE_NAMES, k) ? USAGE_NAMES[k] : '/' + esc(k));
  const feat = (rows) => {
    const list = rows.filter((x) => !x.k.startsWith('cb:') && x.k !== 'stats' && x.k !== 'reply' && x.k !== 'other' && x.k !== 'app' && !isSrc(x.k)).slice(0, 7);
    return list.length ? list.map((x, i) => `${i + 1}. ${named(x.k)} — <b>${x.n}</b>`).join('\n') : '—';
  };
  const isSrc = (k) => k.startsWith('src:') || k.startsWith('srn:');
  const srcLines = (rows) => {
    const m = new Map();
    for (const x of rows) if (isSrc(x.k)) { const s = m.get(x.k.slice(4)) || { all: 0, nw: 0 }; if (x.k[2] === 'c') s.all += x.n; else s.nw += x.n; m.set(x.k.slice(4), s); }
    return [...m].sort((p, q) => q[1].all - p[1].all).slice(0, 8).map(([name, s]) => `   ${esc(name)} — ${s.all} marta bosildi, <b>${s.nw}</b> yangi`);
  };
  const sum = (rows, f = () => true) => rows.filter(f).reduce((t, x) => t + x.n, 0);
  const taps = (rows) => sum(rows, (x) => x.k.startsWith('cb:'));
  const since = first.results[0]?.d;
  const students = n(r.priv) - n(r.teachers);
  // new chats per day — every one of the last 7 days, including the empty ones
  const newBy = Object.fromEntries(perDay.results.map((x) => [x.d, x.n]));
  // people active per day: finished days from the end-of-day snapshots, today live
  const snap = Object.fromEntries(snaps.results.map((x) => [x.k.slice(4), (() => { try { return JSON.parse(x.v); } catch { return null; } })()]));
  const dauLine = days7.map((d) => (d === day ? `<b>${dm(d)}: ${n(r.act0)}</b>` : snap[d] ? `${dm(d)}: ${snap[d].dau}` : null)).filter(Boolean);
  const fr0 = fr.results[0] || {}, b = bc.results[0];
  const ttLabel = index?.tt?.label || '';
  const period = (/\(([^)]*)\)\s*$/.exec(ttLabel) || [])[1]?.replace(/\s+/g, ' ').trim() || ttLabel;
  const ttEndD = ttEnd(index?.tt);
  const changedAt = index?.changedAt ? new Date(Date.parse(index.changedAt) + 5 * 3600e3) : null;
  const when = (d) => `${String(d.getUTCDate()).padStart(2, '0')}.${String(d.getUTCMonth() + 1).padStart(2, '0')} ${hhmm(d.getUTCHours() * 60 + d.getUTCMinutes())}`;
  const lines = [
    '📊 <b>TDIU Jadval — statistika</b>',
    `🕘 ${dm(day)}.${day.slice(0, 4)}, ${hhmm(tn.getUTCHours() * 60 + tn.getUTCMinutes())} (Toshkent)`,
    '',
    `👥 <b>Foydalanuvchilar: ${n(r.priv)}</b> kishi` + (n(r.grp) ? ` + ${n(r.grp)} guruh chati` : ''),
    `   🎓 Talaba: ${students} · 👨‍🏫 O'qituvchi: ${n(r.teachers)}`,
    `   ✅ Jadvalini tanlagan: ${n(r.picked)} (${pct(n(r.picked), n(r.priv))}) · ⏳ tanlamagan: ${n(r.priv) - n(r.picked)}`,
    '',
    `🔥 <b>Faol kishilar</b> (botdan foydalangan)`,
    `   Bugun <b>${n(r.act0)}</b> · 7 kunda <b>${n(r.act7)}</b> · 30 kunda <b>${n(r.act30)}</b>` + (n(r.gact7) ? ` · guruh chatlari (7 kun): ${n(r.gact7)}` : ''),
    dauLine.length > 1 ? `   📅 Kunma-kun: ${dauLine.join(' · ')}` : null,
    `   Kunlik faollik ulushi: ${pct(n(r.act0), n(r.act30))} (bugungi faollar ÷ 30 kunlik faollar)`,
    since && since > dayW ? `   <i>(harakatlar ${dm(since)} dan beri hisoblanmoqda)</i>` : null,
    '',
    `🆕 <b>Yangi:</b> bugun ${n(r.new0)} · kecha ${n(r.new1)} · 7 kunda ${n(r.new7)} · 30 kunda ${n(r.new30)}`,
    `   📈 ${days7.map((d) => `${dm(d)}: ${newBy[d] || 0}`).join(' · ')}`,
    '',
    `⭐ <b>Bugun</b> — ${sum(use1.results, (x) => x.k !== 'app' && !isSrc(x.k))} ta harakat bot ichida` + (taps(use1.results) ? ` (shundan tugma bosish: ${taps(use1.results)})` : ''),
    feat(use1.results),
    `📱 Mini App ochildi: <b>${sum(use1.results, (x) => x.k === 'app')}</b> marta`,
    '',
    `⭐ <b>7 kun</b> — ${sum(use7.results, (x) => x.k !== 'app' && !isSrc(x.k))} ta harakat bot ichida`,
    feat(use7.results),
    `📱 Mini App ochildi: <b>${sum(use7.results, (x) => x.k === 'app')}</b> marta`,
    '',
    srcLines(use7.results).length ? "🔗 <b>Havolalar</b> (7 kun, ?start=nom)\n" + srcLines(use7.results).join('\n') : null,
    srcLines(use7.results).length ? '' : null,
    "🔔 <b>Yoqilgan xabarlar</b> (jadvali tanlangan chatlar)",
    `   O'zgarish xabari: ${n(r.alerts)} · Kechki eslatma: ${n(r.remind)} · Haftalik: ${n(r.weekly)}`,
    `   Darsdan 11 daqiqa oldin: ${n(r.lr)} · Kun yakuni: ${n(r.de)}`,
    '',
    `👥 <b>Do'stlar:</b> ${Math.round(n(fr0.pairs) / 2)} juftlik · ${n(fr0.people)} kishida kamida bitta do'st`,
    n(tk.results[0]?.n) || tb.results.length ? `📝 <b>Vazifalar:</b> ${n(tk.results[0]?.n)} ta faol (tasdiqlangan ${n(tk.results[0]?.ok)} · yashirin ${n(tk.results[0]?.hid)}) · bugun yozilgan ${n(tk.results[0]?.today)}` : null,
    tb.results.length ? `   🚫 Taqiqlangan (/vunban ID): ` + tb.results.map((x) => `<code>${x.uid}</code> ${esc(x.gname || x.gid)}`).join(' · ') : null,
    b ? `📣 <b>Oxirgi e'lon</b> #${b.id} (${when(new Date(b.created_at + 5 * 3600e3))}): ${b.sent}/${b.total} yetkazildi` + (b.failed ? `, ${b.failed} ta yetmadi` : '') + (b.status !== 'done' ? ` · ${esc(b.status)}` : '') : null,
    '',
    "🏆 <b>Eng ko'p a'zoli guruhlar</b>",
    top.results.map((x, i) => `${i + 1}. ${esc(x.group_name || '?')} — ${x.n}`).join('\n') || '—',
    '',
    `🌐 Til: 🇺🇿 ${n(r.uz)} · 🇷🇺 ${n(r.ru)} · 🇬🇧 ${n(r.en)}`,
    `✍️ Fikr-mulohaza: jami ${n(fb.results[0]?.total)} · bugun ${n(fb.results[0]?.today)}`,
    '',
    '⚙️ <b>Tizim</b>',
    period ? `   📚 Jadval: ${esc(period)}` + (ttEndD && day > ttEndD ? " — ⚠️ <b>muddati o'tgan</b>, EduPage'da yangisi hali yo'q" : '') : null,
    changedAt ? `   🔄 Jadvaldagi oxirgi o'zgarish: ${when(changedAt)}` : null,
    ghErr ? `   ⚠️ <b>GitHub chaqiruvi ishlamayapti</b>: xato ${ghErr.status} (${hhmm(((ghErr.at + 5 * 3600e3) % 864e5) / 6e4 | 0)} dan beri)` : '   ✅ Eslatmalar va tekshiruvlar ishlayapti (GitHub)',
  ].filter((x) => x !== null);
  const text = lines.join('\n');
  const reply_markup = { inline_keyboard: [[{ text: '🔄 Yangilash', callback_data: 'adm:stats' }]] };
  const call = viaAdminBot ? atg : tg;
  if (editId) return call(env, 'editMessageText', { chat_id: chatId, message_id: editId, text, parse_mode: 'HTML', reply_markup });
  return call(env, 'sendMessage', { chat_id: chatId, text, parse_mode: 'HTML', disable_web_page_preview: true, reply_markup });
}

/** /stats in the admin's own command menu only (everyone else's menu stays as it is). */
async function adminMenu(env) {
  if (hasAdminBot(env)) { // the admin's commands live in the admin bot now: the student bot shows the admin the same menu as everyone
    try { await tg(env, 'deleteMyCommands', { scope: { type: 'chat', chat_id: Number(env.ADMIN_CHAT_ID) } }); } catch {}
    return;
  }
  try {
    const cur = await tg(env, 'getMyCommands', { scope: { type: 'all_private_chats' } });
    const list = (Array.isArray(cur.result) ? cur.result : []).filter((c) => c.command !== 'stats' && c.command !== 'elon');
    await tg(env, 'setMyCommands', { scope: { type: 'chat', chat_id: Number(env.ADMIN_CHAT_ID) }, commands: [{ command: 'stats', description: '📊 Statistika (faqat siz uchun)' }, { command: 'elon', description: "📣 E'lon yuborish (faqat siz uchun)" }, ...list] });
  } catch {}
}

function mainKeyboard(env, lang, groupId, role) {
  const L = tr(lang);
  const rows = [[{ text: L.btnSmart }, { text: L.btnWeek }]];
  if (siteUrl(env)) rows.push(
    [{ text: L.btnWhere }, { text: ft(lang).btn }, { text: L.btnFree, web_app: { url: `${siteUrl(env)}/#tab=free&${groupId ? `${role === 'teacher' ? 't' : 'g'}=${groupId}&` : ''}l=${lang}` } }],
    [{ text: L.btnApp, web_app: { url: appUrl(env, groupId, lang, role) } }, { text: L.btnSettings }],
  );
  else rows.push([{ text: L.btnWhere }, { text: ft(lang).btn }, { text: L.btnSettings }]);
  return { keyboard: rows, resize_keyboard: true, is_persistent: true };
}

function appUrl(env, groupId, lang, role) {
  return `${siteUrl(env)}/#${groupId ? `${role === 'teacher' ? 't' : 'g'}=${groupId}&` : ''}l=${lang}`;
}

// Button texts in every language → action
const BUTTONS = Object.create(null);
for (const l of LANGS) {
  BUTTONS[TEXTS[l].btnToday] = 'today';
  BUTTONS[TEXTS[l].btnTomorrow] = 'tomorrow'; // (older keyboards still have Bugun / Ertaga — they keep working)
  BUTTONS[TEXTS[l].btnSmart] = 'smart';
  BUTTONS[TEXTS[l].btnWeek] = 'week';
  BUTTONS[TEXTS[l].btnSettings] = 'settings';
  BUTTONS[TEXTS[l].btnWhere] = 'where';
  BUTTONS[ft(l).btn] = 'friends';
}
// the "type a surname" prompt of the Ustoz-qayerda button — a reply to it is a teacher search
const WHERE_PROMPTS = new Set(LANGS.map((l) => TEXTS[l].whereAsk.replace(/<[^>]+>/g, '').trim()));
const isWherePrompt = (m) => !!(m?.from?.is_bot && WHERE_PROMPTS.has(String(m.text || '').trim()));

function parseCommand(text) {
  const m = /^\/([a-zA-Z_]+)(?:@(\w+))?(?:\s+(.*))?$/s.exec(text || '');
  if (!m) return null;
  return { cmd: m[1].toLowerCase(), mention: m[2] || null, arg: (m[3] || '').trim() };
}

async function isAdmin(env, chatId, msgOrCb) {
  const msg = msgOrCb.message && msgOrCb.data !== undefined ? null : msgOrCb;
  if (msg?.sender_chat && msg.sender_chat.id === chatId) return true; // anonymous admin
  const userId = msgOrCb.from?.id;
  if (!userId) return false;
  const r = await tg(env, 'getChatMember', { chat_id: chatId, user_id: userId });
  return r.ok && ['creator', 'administrator'].includes(r.result.status);
}

async function send(env, chatId, text, extra = {}) {
  return tg(env, 'sendMessage', { chat_id: chatId, text, parse_mode: 'HTML', disable_web_page_preview: true, ...extra });
}

async function onMessage(env, msg) {
  const chat = msg.chat;
  if (msg.migrate_to_chat_id) {
    await (await db(env)).prepare('UPDATE OR REPLACE chats SET chat_id = ? WHERE chat_id = ?').bind(msg.migrate_to_chat_id, chat.id).run();
    return;
  }
  if (!msg.text) return;
  const command = parseCommand(msg.text);
  // "/start@SomeOtherBot" in a group is for that other bot — stay silent (a bare "/start" or "/start@ours" is ours)
  if (command?.mention && chat.type !== 'private') {
    const me = await getBotName(env);
    if (me && command.mention.toLowerCase() !== me.toLowerCase()) return;
  }
  if (chat.type === 'private') return onPrivate(env, msg, command);
  if (chat.type === 'group' || chat.type === 'supergroup') return onGroupChat(env, msg, command);
}

const isAdminChat = (env, chatId) => !!env.ADMIN_CHAT_ID && String(chatId) === String(env.ADMIN_CHAT_ID);

/**
 * The admin answers a feedback message: Reply to the forwarded DM (or `/reply <chat_id> text`) and the
 * answer goes to that user, in their language. Returns true when the message was handled here.
 */
/** Admin: lets a person post tasks again (and forgets the 🚩 they got). `arg` = their Telegram id. */
async function taskUnban(env, chatId, arg) {
  const uid = Number(String(arg || '').trim());
  if (!Number.isSafeInteger(uid) || uid <= 0) return send(env, chatId, 'ℹ️ /vunban <Telegram ID> — vazifa yozish taqiqini olib tashlaydi. ID ni «Taqiqlanganlar» ro\'yxatidan oling (/stats).');
  const D = await db(env);
  const [r] = await D.batch([
    D.prepare('DELETE FROM task_ban WHERE uid = ?').bind(uid),
    D.prepare('DELETE FROM task_votes WHERE v = -1 AND tid IN (SELECT id FROM tasks WHERE uid = ?)').bind(uid),
    D.prepare('UPDATE tasks SET down = 0, st = CASE WHEN up >= 2 THEN 1 ELSE 0 END WHERE uid = ?').bind(uid),
  ]);
  return send(env, chatId, r.meta?.changes ? `✅ ${uid} yana vazifa yoza oladi.` : `ℹ️ ${uid} taqiqlanganlar ro'yxatida yo'q edi.`);
}

async function onAdminReply(env, msg, command) {
  let target;
  let text;
  if (hasAdminBot(env) && (command?.cmd === 'elon' || command?.cmd === 'announce' || command?.cmd === 'stats')) {
    const name = await adminBotName(env);
    await send(env, msg.chat.id, `🛠 Admin ishlari endi alohida botda: ${name ? '@' + name : 'admin bot'}`);
    await adminMenu(env);
    return true;
  }
  if (command?.cmd === 'vunban') { await taskUnban(env, msg.chat.id, command.arg); return true; }
  if (command?.cmd === 'elon' || command?.cmd === 'announce') {
    // The E'lon screen needs Telegram's signed initData, which a Mini App opened from the reply keyboard does not get —
    // an inline web_app button does, so the admin opens it from here.
    if (!siteUrl(env)) return true;
    await send(env, msg.chat.id, "📣 E'lon yuborish oynasi:", { reply_markup: { inline_keyboard: [[{ text: "📣 E'lonni ochish", web_app: { url: `${siteUrl(env)}/#tab=admin` } }]] } });
    await adminMenu(env);
    return true;
  }
  if (command?.cmd === 'stats') {
    await sendStats(env, msg.chat.id);
    await adminMenu(env);
    return true;
  }
  if (command?.cmd === 'reply') {
    const m = /^(-?\d+)\s+([\s\S]+)$/.exec(command.arg || '');
    if (!m) {
      await send(env, msg.chat.id, '↩️ Format: <code>/reply 123456789 javob matni</code>\nyoki feedback xabariga Reply qiling.');
      return true;
    }
    target = Number(m[1]);
    text = m[2];
  } else if (!command && msg.reply_to_message?.message_id && msg.text) {
    const rp = msg.reply_to_message;
    const r = await (await db(env)).prepare('SELECT chat_id FROM feedback_replies WHERE admin_msg_id = ?').bind(rp.message_id).first();
    target = r?.chat_id;
    // feedback forwarded before reply tracking existed: the message itself carries "(id: <chat id>)"
    if (target == null && /fikr-mulohaza/i.test(rp.text || '')) {
      const m = /\(id:\s*(-?\d+)\)/.exec(rp.text);
      if (m) target = Number(m[1]);
    }
    if (target == null) return false; // a reply to something else → normal handling
    text = msg.text;
  } else {
    return false;
  }
  const trow = await getChat(env, target);
  const res = await send(env, target, tr(trow?.lang || 'uz').adminReply(esc(String(text).slice(0, 3500))));
  await send(env, msg.chat.id, res.ok ? '✅ Javob yuborildi.' : "❌ Yuborilmadi (foydalanuvchi botni bloklagan bo'lishi mumkin).", { reply_to_message_id: msg.message_id });
  return true;
}

async function onPrivate(env, msg, command) {
  const flags = {};
  await privateMain(env, msg, command, flags);
  if (flags.upgrade && !flags.kbSent) await upgradeKeyboard(env, msg.chat.id);
}

// ---------------------------------------------------------------- 👥 friends
// Invite links carry the inviter's id and a signature (HMAC with ADMIN_KEY), so nobody can make a link for someone else:
// t.me/<bot>?start=f<id in base 36>_<10 chars>. Opening it shows "X wants to be your friend" — only the "yes" makes the friendship,
// and the inviter is told. Friends see each other's place and free time from the timetables (never any location).
const b36 = (n) => n.toString(36);
async function frSig(env, id) {
  const mac = await hmacSha256(String(env.ADMIN_KEY || env.BOT_TOKEN || ''), `friend:${id}`);
  return btoa(String.fromCharCode(...mac.slice(0, 8))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '').slice(0, 10);
}
async function frCode(env, id) { return `${b36(id)}_${await frSig(env, id)}`; }
async function frParse(env, code) {
  const m = /^([0-9a-z]{1,14})_([A-Za-z0-9_-]{10})$/.exec(String(code || ''));
  if (!m) return null;
  const id = parseInt(m[1], 36);
  if (!Number.isSafeInteger(id) || id <= 0) return null;
  return (await safeEqual(m[2], await frSig(env, id))) ? id : null;
}
async function frLink(env, id) { return `https://t.me/${(await getBotName(env)) || 'tdiujadval_bot'}?start=f${await frCode(env, id)}`; }
const frShareUrl = (link, lang) => `https://t.me/share/url?url=${encodeURIComponent(link)}&text=${encodeURIComponent(ft(lang).shareText)}`;
const personName = (from) => String([from?.first_name, from?.last_name ? from.last_name.slice(0, 1) + '.' : ''].filter(Boolean).join(' ') || from?.username || '').slice(0, 40);
async function noteName(env, row, from) { // the name friends see; written only when it changed
  const n = personName(from);
  if (n && row && row.fname !== n) { await (await db(env)).prepare('UPDATE chats SET fname = ? WHERE chat_id = ?').bind(n, row.chat_id).run(); row.fname = n; }
}
async function friendRows(env, id) {
  const { results } = await (await db(env)).prepare('SELECT c.chat_id id, c.fname name, c.group_id gid, c.group_name gname, c.role role FROM friends f JOIN chats c ON c.chat_id = f.b WHERE f.a = ? ORDER BY f.at').bind(id).all();
  return results;
}
const entityOf = async (env, r) => {
  const id = r?.group_id || r?.gid;
  if (!id) return null;
  if (r.role !== 'teacher') return getGroup(env, id);
  const t = await getTeacher(env, id);
  return t ? { ...t, kind: 't' } : null;
};

// callback: fr:l:<page>:<f> (f = 1: only the ones free now); fr:n = the same list as a new message (from a notice)
async function friendsView(env, row, page = 0, onlyFree = false) {
  const F = ft(row.lang);
  const list = await friendRows(env, row.chat_id);
  const [index, me, ...ents] = await Promise.all([getIndex(env), entityOf(env, row).catch(() => null), ...list.map((f) => entityOf(env, f).catch(() => null))]);
  const now = tashkentNow();
  const friends = list.map((f, i) => ({ name: f.name || '🙂', gname: f.gname, ent: ents[i] }));
  const v = fmtFriends(friends, me, index, now, row.lang, { page, onlyFree });
  const link = await frLink(env, row.chat_id);
  const fl = onlyFree ? 1 : 0;
  const kb = [];
  if (v.pages > 1) kb.push([
    { text: v.page > 0 ? '◀️' : '·', callback_data: v.page > 0 ? `fr:l:${v.page - 1}:${fl}` : 'fr:l:0:' + fl },
    { text: `${v.page + 1}/${v.pages}`, callback_data: `fr:l:${v.page}:${fl}` },
    { text: v.page < v.pages - 1 ? '▶️' : '·', callback_data: v.page < v.pages - 1 ? `fr:l:${v.page + 1}:${fl}` : `fr:l:${v.page}:${fl}` },
  ]);
  if (list.length > 5) kb.push([{ text: onlyFree ? F.all : F.onlyFree, callback_data: `fr:l:0:${onlyFree ? 0 : 1}` }]);
  kb.push([{ text: F.add, url: frShareUrl(link, row.lang) }]);
  if (list.length) kb.push([{ text: F.refresh, callback_data: `fr:l:${v.page}:${fl}` }, { text: F.manage, callback_data: 'fr:m:0' }]);
  return { text: v.text, reply_markup: { inline_keyboard: kb } };
}
async function showFriends(env, chatId, row, from) {
  if (holidayRest(ymd(tashkentNow()))) return sendRest(env, chatId, row.lang);
  await noteName(env, row, from);
  const v = await friendsView(env, row);
  return send(env, chatId, v.text, { reply_markup: v.reply_markup });
}

async function friendInvite(env, chatId, row, code, from) {
  const F = ft(row.lang);
  await noteName(env, row, from);
  const inviter = await frParse(env, code);
  if (!inviter) return send(env, chatId, F.bad);
  if (inviter === chatId) return send(env, chatId, F.self, { reply_markup: { inline_keyboard: [[{ text: F.add, url: frShareUrl(await frLink(env, chatId), row.lang) }]] } });
  const other = await getChat(env, inviter);
  if (!other || other.kind !== 'private') return send(env, chatId, F.bad);
  const name = esc(other.fname || '🙂');
  const D = await db(env);
  if (await D.prepare('SELECT 1 x FROM friends WHERE a = ? AND b = ?').bind(chatId, inviter).first()) return send(env, chatId, F.already(name));
  return send(env, chatId, F.invite(name), { reply_markup: { inline_keyboard: [[{ text: F.yes, callback_data: `fr:a:${code}` }, { text: F.no, callback_data: 'fr:x' }]] } });
}

async function onFriendButton(env, cb, row, parts) {
  const F = ft(row.lang);
  const chatId = cb.message.chat.id, mid = cb.message.message_id;
  const edit = (text, reply_markup = { inline_keyboard: [] }) => tg(env, 'editMessageText', { chat_id: chatId, message_id: mid, text, parse_mode: 'HTML', disable_web_page_preview: true, reply_markup });
  const D = await db(env);
  const act = parts[1];
  if (act === 'x') return edit(F.declined);
  if (act === 'a') {
    await noteName(env, row, cb.from);
    const inviter = await frParse(env, parts.slice(2).join(':'));
    if (!inviter || inviter === chatId) return edit(F.bad);
    const other = await getChat(env, inviter);
    if (!other || other.kind !== 'private') return edit(F.bad);
    const name = esc(other.fname || '🙂');
    const [mine, theirs] = await D.batch([
      D.prepare('SELECT COUNT(*) n FROM friends WHERE a = ?').bind(chatId),
      D.prepare('SELECT COUNT(*) n FROM friends WHERE a = ?').bind(inviter),
    ]);
    if ((mine.results[0]?.n || 0) >= FRIENDS_MAX || (theirs.results[0]?.n || 0) >= FRIENDS_MAX) return edit(F.full);
    const now = Date.now();
    const [ins] = await D.batch([
      D.prepare('INSERT OR IGNORE INTO friends (a, b, at) VALUES (?, ?, ?)').bind(chatId, inviter, now),
      D.prepare('INSERT OR IGNORE INTO friends (a, b, at) VALUES (?, ?, ?)').bind(inviter, chatId, now),
    ]);
    await edit(F.done(name), { inline_keyboard: [[{ text: F.btn, callback_data: 'fr:n' }]] });
    if (ins.meta?.changes) { // tell the inviter (in their language) — once
      const O = ft(other.lang);
      try { await send(env, inviter, O.accepted(esc(row.fname || '🙂')), { reply_markup: { inline_keyboard: [[{ text: O.btn, callback_data: 'fr:n' }]] } }); } catch {}
    }
    if (!row.group_id) { await send(env, chatId, F.pickGroup); return askRole(env, chatId, cb.from.id, row.lang, null, row.role); }
    return;
  }
  if (act === 'n') { const v = await friendsView(env, row); return send(env, chatId, v.text, { reply_markup: v.reply_markup }); }
  if (act === 'l') { // the list, refreshed in place (a page; only the free ones)
    const v = await friendsView(env, row, Number(parts[2]) || 0, parts[3] === '1');
    return edit(v.text, v.reply_markup).catch(() => {}); // ("message is not modified" when nothing changed)
  }
  if (act === 'm' || act === 'd') {
    let note = '', page = act === 'm' ? Number(parts[2]) || 0 : Number(parts[3]) || 0;
    if (act === 'd' && /^\d+$/.test(parts[2] || '')) {
      const id = Number(parts[2]);
      const gone = (await getChat(env, id))?.fname || '🙂';
      await D.batch([D.prepare('DELETE FROM friends WHERE a = ? AND b = ?').bind(chatId, id), D.prepare('DELETE FROM friends WHERE a = ? AND b = ?').bind(id, chatId)]);
      note = F.removed(esc(gone)) + '\n\n';
    }
    const list = (await friendRows(env, chatId)).sort((a, b) => String(a.name || '').localeCompare(String(b.name || '')));
    const per = 12, pages = Math.max(1, Math.ceil(list.length / per));
    page = Math.min(Math.max(0, page), pages - 1);
    const kb = list.slice(page * per, page * per + per).map((f) => [{ text: `✖️ ${f.name || '🙂'}${f.gname ? ` (${f.gname})` : ''}`.slice(0, 60), callback_data: `fr:d:${f.id}:${page}` }]);
    if (pages > 1) kb.push([{ text: page > 0 ? '◀️' : '·', callback_data: `fr:m:${Math.max(0, page - 1)}` }, { text: `${page + 1}/${pages}`, callback_data: `fr:m:${page}` }, { text: page < pages - 1 ? '▶️' : '·', callback_data: `fr:m:${Math.min(pages - 1, page + 1)}` }]);
    kb.push([{ text: F.back, callback_data: 'fr:l:0:0' }]);
    return edit(note + F.manageT, { inline_keyboard: kb }).catch(() => {});
  }
}


/** Chats with an older reply keyboard get the new one once, with a short "what's new" note. */
async function upgradeKeyboard(env, chatId) {
  const row = await getChat(env, chatId);
  if (!row || (row.kbv | 0) >= KB_VERSION) return;
  await (await db(env)).prepare('UPDATE chats SET kbv = ? WHERE chat_id = ?').bind(KB_VERSION, chatId).run();
  // a chat that never saw the friends note gets it (the new keyboard has that button too); one that did — only what changed since
  await send(env, chatId, (row.kbv | 0) < 3 ? ft(row.lang).whatsNew : tr(row.lang).kbNew, { reply_markup: mainKeyboard(env, row.lang, row.group_id, row.role) });
}

async function privateMain(env, msg, command, flags) {
  if (isAdminChat(env, msg.chat.id) && (await onAdminReply(env, msg, command))) return;
  const { row, isNew } = await ensureChat(env, msg.chat, msg.from?.language_code);
  if (!isNew && (row.kbv | 0) < KB_VERSION) flags.upgrade = true;
  if (isNew && command?.cmd === 'start' && /^f/.test(command.arg || '')) flags.kbSent = true;
  const lang = row.lang;
  const L = tr(lang);
  const uid = msg.from.id;
  const action = command ? command.cmd : BUTTONS[msg.text.trim()];

  // a reply to the "Ustoz qayerda?" prompt → look the teacher up
  if (!command && !action && isWherePrompt(msg.reply_to_message)) return whereSearch(env, msg.chat.id, lang, msg.text, 'private', row);

  if (action === 'start') {
    // Deep link from a group chat post: /start g_<groupId>
    const m = /^g_([a-z0-9]+)$/.exec(command.arg);
    if (m) { flags.kbSent = true; return chooseGroup(env, msg.chat, uid, m[1], null, lang); }
    if (command.arg === 'vazifa') return privateMain(env, msg, { ...command, cmd: 'vazifa', arg: '' }, flags); // the Mini App's "open it from the bot" link
    const mt = /^t_([a-z0-9]+)$/.exec(command.arg); // a teacher's shared link: /start t_<teacherId>
    if (mt) { flags.kbSent = true; return chooseTeacher(env, msg.chat, uid, mt[1], null, lang); }
    const mw = /^w_([a-z0-9]+)$/.exec(command.arg); // "where is this teacher" link: /start w_<teacherId>
    if (mw) return showWhere(env, msg.chat.id, lang, 'private', mw[1]);
    const mf = /^f([0-9a-z]{1,14}_[A-Za-z0-9_-]{10})$/.exec(command.arg); // a friend's invite link: /start f<code>
    if (mf) {
      if (isNew) await send(env, msg.chat.id, L.welcome, { reply_markup: mainKeyboard(env, lang, row.group_id, row.role) });
      return friendInvite(env, msg.chat.id, row, mf[1], msg.from);
    }
    // a plain campaign tag (t.me/bot?start=video1): counted per source, and again when the person is new — shown in /stats
    const ms = /^[a-z][a-z0-9]{1,15}$/.exec(String(command.arg || '').toLowerCase());
    if (ms) {
      const d = ymd(tashkentNow(Date.now()));
      for (const k of isNew ? [`src:${ms[0]}`, `srn:${ms[0]}`] : [`src:${ms[0]}`]) usageBuf.set(`${d}|${k}`, (usageBuf.get(`${d}|${k}`) || 0) + 1);
    }
    if (siteUrl(env)) await syncMenu(env, msg.chat.id);
    flags.kbSent = true;
    await send(env, msg.chat.id, L.welcome, { reply_markup: mainKeyboard(env, lang, row.group_id, row.role) });
    if (!row.group_id) return askRole(env, msg.chat.id, uid, lang, null, row.role); // student or teacher?
    return;
  }
  if (action === 'where' || action === 'ustoz' || action === 'find') {
    if (command?.arg) return whereSearch(env, msg.chat.id, lang, command.arg, 'private', row); // /where Karimov
    if (await whereList(env, msg.chat.id, lang, row, 'private')) return; // the teachers of MY group come first
    return send(env, msg.chat.id, L.whereAsk, { reply_markup: { force_reply: true, input_field_placeholder: L.whereAskPh, selective: true } });
  }
  if (action === 'help') return send(env, msg.chat.id, L.help, { reply_markup: mainKeyboard(env, lang, row.group_id, row.role) });
  if (action === 'friends' || action === 'dostlar' || action === 'druzya') return showFriends(env, msg.chat.id, row, msg.from);
  if (action === 'group' || action === 'setgroup') {
    await setRole(env, msg.chat.id, row, 'student');
    return showFaculties(env, msg.chat.id, uid, lang, null);
  }
  if (action === 'teacher') {
    if (command?.arg) return searchTeachers(env, msg.chat.id, uid, lang, command.arg); // /teacher Karimov
    await setRole(env, msg.chat.id, row, 'teacher');
    return showTeacherLetters(env, msg.chat.id, uid, lang, null);
  }
  if (action === 'lang' || action === 'language') return askLanguage(env, msg.chat.id, 'settings');
  if (action === 'time' || action === 'remind') return setRemindTime(env, msg.chat.id, row, command?.arg);
  if (action === 'settings') return showSettings(env, msg.chat.id, row, null);
  if (action === 'vazifa' || action === 'tasks' || action === 'vazifalar') {
    if (!row.group_id || isTeacher(row)) return send(env, msg.chat.id, taskTx(lang).needGroup);
    return send(env, msg.chat.id, taskTx(lang).intro, { reply_markup: { inline_keyboard: [[{ text: taskTx(lang).open, web_app: { url: `${appUrl(env, row.group_id, lang, row.role)}&tab=tasks` } }]] } });
  }
  if (action === 'app') {
    return send(env, msg.chat.id, '📱', { reply_markup: { inline_keyboard: [[{ text: L.btnApp, web_app: { url: appUrl(env, row.group_id, lang, row.role) } }]] } });
  }
  if (action === 'today' || action === 'tomorrow' || action === 'week' || action === 'smart') {
    if (!row.group_id) {
      if (isTeacher(row)) {
        await send(env, msg.chat.id, L.noTeacher);
        return showTeacherLetters(env, msg.chat.id, uid, lang, null);
      }
      await send(env, msg.chat.id, L.noGroup);
      return showFaculties(env, msg.chat.id, uid, lang, null);
    }
    return sendSchedule(env, msg.chat.id, row, action);
  }
  if (action === 'feedback') {
    const text = command.arg;
    if (!text) return send(env, msg.chat.id, L.feedbackPrompt);
    // at most 5 messages an hour per chat: feedback goes into the database AND straight to the admin's DMs
    const recent = await (await db(env)).prepare('SELECT COUNT(*) AS n FROM feedback WHERE chat_id = ? AND created_at > ?').bind(msg.chat.id, Date.now() - 3600e3).first();
    if ((recent?.n || 0) >= 5) return send(env, msg.chat.id, L.feedbackLimit);
    await addFeedback(env, msg.chat.id, msg.from?.username ? '@' + msg.from.username : msg.from?.first_name, text.slice(0, 2000));
    return send(env, msg.chat.id, L.feedbackThanks);
  }
  if (action === 'calendar' && CALENDAR_ENABLED) {
    if (!row.group_id) {
      await send(env, msg.chat.id, L.noGroup);
      return showFaculties(env, msg.chat.id, uid, lang, null);
    }
    const url = `${siteUrl(env)}/data/ics/${row.group_id}.ics`;
    return send(env, msg.chat.id, L.calendarInfo(url), { reply_markup: { inline_keyboard: [[{ text: L.btnCalendar, url }]] } });
  }
  if (command) return send(env, msg.chat.id, L.help);
  // Free text → search teachers (teacher accounts) or groups (students) by name
  if (isTeacher(row)) return searchTeachers(env, msg.chat.id, uid, lang, msg.text);
  return searchGroups(env, msg.chat.id, uid, lang, msg.text);
}

async function onGroupChat(env, msg, command) {
  if (!command) return;
  const { row } = await ensureChat(env, msg.chat, msg.from?.language_code);
  const lang = row.lang;
  const L = tr(lang);
  const { cmd } = command;
  if (cmd === 'setgroup' || cmd === 'group') {
    if (!(await isAdmin(env, msg.chat.id, msg))) return send(env, msg.chat.id, L.onlyAdmins, { reply_to_message_id: msg.message_id });
    const uid = msg.sender_chat?.id === msg.chat.id ? 0 : msg.from.id; // 0 = anonymous admin → re-check on every tap
    return showFaculties(env, msg.chat.id, uid, lang, null);
  }
  if (cmd === 'unset') {
    if (!(await isAdmin(env, msg.chat.id, msg))) return send(env, msg.chat.id, L.onlyAdmins, { reply_to_message_id: msg.message_id });
    await updateChat(env, msg.chat.id, { group_id: null, group_name: null });
    return send(env, msg.chat.id, L.unset);
  }
  if (cmd === 'lang' || cmd === 'language') {
    if (!(await isAdmin(env, msg.chat.id, msg))) return send(env, msg.chat.id, L.onlyAdmins, { reply_to_message_id: msg.message_id });
    return askLanguage(env, msg.chat.id, 'settings');
  }
  if (cmd === 'time' || cmd === 'remind') {
    if (!(await isAdmin(env, msg.chat.id, msg))) return send(env, msg.chat.id, L.onlyAdmins, { reply_to_message_id: msg.message_id });
    return setRemindTime(env, msg.chat.id, row, command.arg);
  }
  if (cmd === 'today' || cmd === 'tomorrow' || cmd === 'week') {
    if (!row.group_id) return send(env, msg.chat.id, L.noGroupChat);
    return sendSchedule(env, msg.chat.id, row, cmd);
  }
  if (cmd === 'where' || cmd === 'ustoz') {
    if (!command.arg) {
      if (await whereList(env, msg.chat.id, lang, row, 'group', null, msg.message_id)) return;
      return send(env, msg.chat.id, L.whereGroupHint, { reply_to_message_id: msg.message_id });
    }
    return whereSearch(env, msg.chat.id, lang, command.arg, 'group', row);
  }
  if (cmd === 'start' || cmd === 'help') return send(env, msg.chat.id, row.group_id ? L.help : L.addedToGroup);
}

async function onMyChatMember(env, upd) {
  const chat = upd.chat;
  const status = upd.new_chat_member?.status;
  if (status === 'left' || status === 'kicked') return deleteChat(env, chat.id);
  if (chat.type !== 'private' && (status === 'member' || status === 'administrator')) {
    const old = upd.old_chat_member?.status;
    const { row } = await ensureChat(env, chat, upd.from?.language_code);
    if (old === 'left' || old === 'kicked' || !old) await send(env, chat.id, tr(row.lang).addedToGroup);
  }
}

// ---------------------------------------------------------------- schedule output

/** Winter break: a timetable was asked for → a joking "go and rest"; after 3 asks in a day the bot is "tired", after REST_MAX silent. */
async function sendRest(env, chatId, lang) {
  const today = ymd(tashkentNow());
  const r = await (await db(env)).prepare('UPDATE chats SET rest_n = CASE WHEN rest_day = ? THEN rest_n + 1 ELSE 1 END, rest_day = ? WHERE chat_id = ? RETURNING rest_n').bind(today, today, chatId).first();
  const text = holidayRestText(lang, r?.rest_n || 1, chatId);
  if (text) return send(env, chatId, text);
}

async function sendSchedule(env, chatId, row, what) {
  const L = tr(row.lang);
  if (holidayRest(ymd(tashkentNow()))) return sendRest(env, chatId, row.lang); // winter break: "go and rest"
  let index, group;
  try {
    [index, group] = await Promise.all([getIndex(env), getEntity(env, row)]);
  } catch {
    return send(env, chatId, L.dataError);
  }
  if (!group) return send(env, chatId, row.kind !== 'private' ? L.noGroupChat : isTeacher(row) ? L.noTeacher : L.noGroup);
  const now = tashkentNow();
  const extra = {};
  const kb = await appButton(env, row);
  if (kb) extra.reply_markup = kb;
  if (what === 'week') {
    // On Sunday show the coming week
    const monday = displayMonday(now);
    // The weekly picture (drawn by the GitHub Action, in Uzbek / Russian / English) — easier to read than text, like the EduPage
    // grid. It is drawn for the week that is on right now (its upper/lower lessons are coloured), so when the site still holds
    // last week's pictures (a few minutes around the Sunday switch) the always-correct text version goes out instead.
    const fresh = (!index.weekA || index.imgMonday === ymd(monday)) && !noTimetable(group); // no lessons → no picture, the text explains
    if (!fresh) return send(env, chatId, fmtWeek(group, index, monday, row.lang), extra);
    const photo = `${siteUrl(env)}/${weekImgPath(isTeacher(row) ? 't' : 'g', group.id, row.lang)}?v=${group.v || index.tt?.num || ''}&w=${ymd(monday)}`;
    const r = await tg(env, 'sendPhoto', { chat_id: chatId, photo, caption: fmtWeekCaption(group, index, monday, row.lang), parse_mode: 'HTML', ...extra });
    if (r.ok) return r;
    return send(env, chatId, fmtWeek(group, index, monday, row.lang), extra); // fallback: text
  }
  let date = what === 'tomorrow' ? addDays(now, 1) : now;
  if (what === 'smart') { // today while today's classes are still on (or not started); after that — the next day with classes
    const st = whereIs(group, index, now);
    if (st.state === 'after' || st.state === 'off') date = st.next && !st.next.today ? st.next.date : addDays(now, 1);
  }
  return send(env, chatId, fmtDay(group, index, date, row.lang, now), { reply_markup: dayKeyboard(row.lang, date, now, kb) });
}

/**
 * Inline day tabs under a day message: [Du][Se][Ch][Pa][Ju][Sh] + [◀ week] [week ▶].
 * Tapping edits the same message, so the chat doesn't fill up with timetables.
 */
function dayKeyboard(lang, date, now, extraKb) {
  const L = tr(lang);
  const baseMon = mondayOf(weekday(now) === 6 ? addDays(now, 1) : now);
  const off = Math.round((mondayOf(date) - baseMon) / (7 * 86400000));
  const sel = weekday(date);
  const days = [0, 1, 2, 3, 4, 5].map((d) => ({ text: d === sel ? `• ${L.daysShort[d]} •` : L.daysShort[d], callback_data: `day:${d}:${off}` }));
  const nav = [];
  if (off > 0) nav.push({ text: `◀ ${L.thisWeekShort}`, callback_data: `day:${sel}:${off - 1}` });
  if (off < 1) nav.push({ text: `${L.nextWeekShort} ▶`, callback_data: `day:0:${off + 1}` });
  nav.push({ text: L.btnWeek, callback_data: `wk:${off}` });
  const rows = [days.slice(0, 6), nav];
  if (extraKb?.inline_keyboard) rows.push(...extraKb.inline_keyboard);
  return { inline_keyboard: rows };
}

async function onDayTab(env, row, msg, d, off) {
  const [index, group] = await Promise.all([getIndex(env), getEntity(env, row)]);
  if (!group) return;
  const now = tashkentNow();
  const baseMon = mondayOf(weekday(now) === 6 ? addDays(now, 1) : now);
  const date = addDays(baseMon, Math.max(0, Math.min(1, off)) * 7 + Math.max(0, Math.min(5, d)));
  return tg(env, 'editMessageText', {
    chat_id: msg.chat.id, message_id: msg.message_id, text: fmtDay(group, index, date, row.lang, now), parse_mode: 'HTML',
    disable_web_page_preview: true, reply_markup: dayKeyboard(row.lang, date, now, await appButton(env, row)),
  });
}

let botName = null;
async function getBotName(env) {
  if (!botName) botName = (await tg(env, 'getMe', {})).result?.username || null;
  return botName;
}
async function appButton(env, row) {
  const L = tr(row.lang);
  if (!siteUrl(env)) return null;
  if (row.kind === 'private') return { inline_keyboard: [[{ text: L.btnOpenInApp, web_app: { url: appUrl(env, row.group_id, row.lang, row.role) } }]] };
  // web_app buttons are not allowed in groups → deep link into a private chat with the bot
  const name = await getBotName(env);
  return name ? { inline_keyboard: [[{ text: L.btnOpenInApp, url: `https://t.me/${name}?start=g_${row.group_id}` }]] } : null;
}

/** 📤 Share button: opens Telegram's native share sheet with a deep link into this group. */
async function inviteKeyboard(env, lang, groupId, groupName) {
  const L = tr(lang);
  const name = await getBotName(env);
  if (!name) return undefined;
  const link = `https://t.me/${name}?start=g_${groupId}`;
  const shareUrl = `https://t.me/share/url?url=${encodeURIComponent(link)}&text=${encodeURIComponent(L.inviteShareText(groupName))}`;
  return { inline_keyboard: [[{ text: L.btnInvite, url: shareUrl }]] };
}

// ---------------------------------------------------------------- pickers

async function askLanguage(env, chatId, next, messageId) {
  const kb = { inline_keyboard: LANGS.map((l) => [{ text: TEXTS[l].langName, callback_data: `lang:${l}:${next}` }]) };
  if (messageId) return tg(env, 'editMessageText', { chat_id: chatId, message_id: messageId, text: TEXTS.uz.chooseLang, reply_markup: kb });
  return send(env, chatId, TEXTS.uz.chooseLang, { reply_markup: kb });
}

async function showFaculties(env, chatId, uid, lang, messageId) {
  const L = tr(lang);
  let index;
  try { index = await getIndex(env); } catch { return send(env, chatId, L.dataError); }
  const kb = index.faculties.map((f, i) => [{ text: `🏛 ${f.name} · ${f.courses.reduce((n, c) => n + c.groups.length, 0)}`, callback_data: `f:${uid}:${i}` }]);
  kb.push(langRow(lang, `pick:${uid}`)); // language can be switched right here
  const text = `${L.chooseFaculty}\n\n${L.searchHint}`;
  if (messageId) return tg(env, 'editMessageText', { chat_id: chatId, message_id: messageId, text, parse_mode: 'HTML', reply_markup: { inline_keyboard: kb } });
  return send(env, chatId, text, { reply_markup: { inline_keyboard: kb } });
}

/** [🇺🇿 O'zbekcha ✓] [🇷🇺 Русский] [🇬🇧 English] — Uzbek always first */
function langRow(current, suffix) {
  return LANGS.map((l) => ({ text: TEXTS[l].langName.replace(/^(\S+)\s.*$/, '$1') + ' ' + ({ uz: "O'zbek", ru: 'Рус', en: 'Eng' })[l] + (l === current ? ' ✓' : ''), callback_data: `lang:${l}:${suffix}` }));
}

async function showCourses(env, chatId, uid, lang, fi, messageId) {
  const L = tr(lang);
  let index;
  try { index = await getIndex(env); } catch { return send(env, chatId, L.dataError); }
  const fac = index.faculties[fi];
  if (!fac) return showFaculties(env, chatId, uid, lang, messageId);
  if (fac.courses.length === 1) return showGroups(env, chatId, uid, lang, fi, 0, 0, messageId);
  const kb = [];
  for (let i = 0; i < fac.courses.length; i += 2) {
    kb.push(fac.courses.slice(i, i + 2).map((c, j) => ({ text: `🎓 ${L.course(c.name)} · ${c.groups.length}`, callback_data: `c:${uid}:${fi}:${i + j}:0` })));
  }
  kb.push([{ text: L.back, callback_data: `F:${uid}` }]);
  return tg(env, 'editMessageText', { chat_id: chatId, message_id: messageId, text: `🏛 <b>${esc(fac.name)}</b>\n${L.chooseCourse}`, parse_mode: 'HTML', reply_markup: { inline_keyboard: kb } });
}

// "Direction" (yo'nalish) of a group = the letters of its code before the number: "MO-901/26" → MO, "SFFFT-40-B-26" → SFFFT.
// Courses with many groups (60–100) are split by direction first, so nobody has to page through a long alphabet soup.
const LOOKALIKE = { А: 'A', В: 'B', Е: 'E', К: 'K', М: 'M', Н: 'H', О: 'O', Р: 'P', С: 'C', Т: 'T', Х: 'X', У: 'Y' };
function dirOf(name) {
  const t = String(name || '').trim();
  let d = ((/^[^\d\-\s/.]+/.exec(t) || [t.split(/[\s-]/)[0]])[0] || '').toUpperCase();
  if (/[A-Z]/.test(d)) d = d.replace(/[АВЕКМНОРСТХУ]/g, (c) => LOOKALIKE[c]); // a Cyrillic "Т" typed inside a Latin code is the same direction
  return d || '—';
}
/** The directions of a course in order of first appearance: [{ key, groups }]. */
function directionsOf(course) {
  const by = new Map();
  for (const g of course.groups) {
    const k = dirOf(g[1]);
    if (!by.has(k)) by.set(k, []);
    by.get(k).push(g);
  }
  return [...by].map(([key, groups]) => ({ key, groups }));
}

/**
 * Groups of a course. Small course → one page of buttons. Big course → first its directions, then the groups of the chosen
 * direction (`di`), each paged by PAGE. page > 0 without a direction = the plain paged list of the whole course.
 */
async function showGroups(env, chatId, uid, lang, fi, ci, page, messageId, di = -1) {
  const L = tr(lang);
  let index;
  try { index = await getIndex(env); } catch { return send(env, chatId, L.dataError); }
  const fac = index.faculties[fi];
  const course = fac?.courses[ci];
  if (!course) return showFaculties(env, chatId, uid, lang, messageId);
  page = Math.max(0, page | 0);
  const toCourses = fac.courses.length > 1 ? `f:${uid}:${fi}` : `F:${uid}`;
  const head = `🏛 <b>${esc(fac.name)}</b>${course.name ? ` · ${L.course(course.name)}` : ''}`;
  let dirs = course.groups.length > PAGE ? directionsOf(course) : null;
  if (dirs && (dirs.length < 2 || dirs.length > 16)) dirs = null; // a handful of directions helps; dozens of one-group "directions" (master's) do not → plain pages

  if (dirs && di < 0 && page === 0) { // step: pick a direction
    const kb = [];
    for (let i = 0; i < dirs.length; i += 3) kb.push(dirs.slice(i, i + 3).map((d, j) => ({ text: `${d.key} · ${d.groups.length}`, callback_data: `d:${uid}:${fi}:${ci}:${i + j}:0` })));
    kb.push([{ text: L.back, callback_data: toCourses }]);
    return tg(env, 'editMessageText', { chat_id: chatId, message_id: messageId, text: `${head} · ${course.groups.length}\n${L.chooseDirection}`, parse_mode: 'HTML', reply_markup: { inline_keyboard: kb } });
  }

  const dir = dirs && di >= 0 ? dirs[di] : null;
  if (dirs && di >= 0 && !dir) return showGroups(env, chatId, uid, lang, fi, ci, 0, messageId);
  const list = dir ? dir.groups : course.groups;
  const pages = Math.max(1, Math.ceil(list.length / PAGE));
  page = Math.min(page, pages - 1);
  const slice = list.slice(page * PAGE, page * PAGE + PAGE);
  const go = (p) => (dir ? `d:${uid}:${fi}:${ci}:${di}:${p}` : `c:${uid}:${fi}:${ci}:${p}`);
  const kb = [];
  for (let i = 0; i < slice.length; i += 3) {
    kb.push(slice.slice(i, i + 3).map(([id, name]) => ({ text: name, callback_data: `g:${uid}:${id}` })));
  }
  const nav = [{ text: L.back, callback_data: dirs ? `c:${uid}:${fi}:${ci}:0` : toCourses }];
  if (page > 0) nav.push({ text: '⬅️', callback_data: go(page - 1) });
  if (page + 1 < pages) nav.push({ text: L.more, callback_data: go(page + 1) });
  kb.push(nav);
  const where = `${head}${dir ? ` · ${esc(dir.key)}` : ''}${pages > 1 ? ` · ${page + 1}/${pages}` : ''}`;
  return tg(env, 'editMessageText', { chat_id: chatId, message_id: messageId, text: `${where}\n${L.chooseGroup}`, parse_mode: 'HTML', reply_markup: { inline_keyboard: kb } });
}

const norm = (s) => String(s || '').toUpperCase().replace(/[^A-Z0-9А-ЯЁ]/g, '');

// Teacher names on EduPage are in Latin letters, so a Cyrillic query is transliterated first
// (Каримов → karimov). Apostrophes and spaces are ignored, like for group names.
const CYR = { а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'yo', ж: 'j', з: 'z', и: 'i', й: 'y', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'x', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'sh', ъ: '', ы: 'i', ь: '', э: 'e', ю: 'yu', я: 'ya', ў: 'o', қ: 'q', ғ: 'g', ҳ: 'h' };
const normT = (s) => String(s || '').toLowerCase().replace(/[а-яёўқғҳ]/g, (c) => CYR[c] ?? c).toUpperCase().replace(/[^A-Z0-9]/g, '');

/** "Who are you?" — shown to new users and from Settings → 🔄. */
async function askRole(env, chatId, uid, lang, messageId, current) {
  const L = tr(lang);
  const mark = (r) => (current === r ? ' ✓' : '');
  const kb = { inline_keyboard: [
    [{ text: L.btnStudent + mark('student'), callback_data: `R:${uid}:s` }, { text: L.btnTeacher + mark('teacher'), callback_data: `R:${uid}:t` }],
    langRow(lang, `role:${uid}`),
  ] };
  if (messageId) return tg(env, 'editMessageText', { chat_id: chatId, message_id: messageId, text: L.askRole, parse_mode: 'HTML', reply_markup: kb });
  return send(env, chatId, L.askRole, { reply_markup: kb });
}

/** Teacher picker, step 1: the first letters of all surnames. */
async function showTeacherLetters(env, chatId, uid, lang, messageId) {
  const L = tr(lang);
  let people;
  try { people = await getPeople(env); } catch { return send(env, chatId, L.dataError); }
  if (!people) return send(env, chatId, L.dataError);
  const letters = [...new Set(people.teachers.map(([, n]) => normT(n).charAt(0)).filter(Boolean))].sort();
  const kb = [];
  for (let i = 0; i < letters.length; i += 6) kb.push(letters.slice(i, i + 6).map((l) => ({ text: l, callback_data: `tl:${uid}:${l}:0` })));
  kb.push([{ text: L.back, callback_data: `RM:${uid}` }]);
  kb.push(langRow(lang, `tpick:${uid}`));
  const text = `${L.chooseTeacher}\n\n${L.teacherSearchHint}`;
  if (messageId) return tg(env, 'editMessageText', { chat_id: chatId, message_id: messageId, text, parse_mode: 'HTML', reply_markup: { inline_keyboard: kb } });
  return send(env, chatId, text, { reply_markup: { inline_keyboard: kb } });
}

/** Teacher picker, step 2: teachers whose surname starts with `letter`, paged. */
async function showTeachers(env, chatId, uid, lang, letter, page, messageId) {
  const L = tr(lang);
  let people;
  try { people = await getPeople(env); } catch { return send(env, chatId, L.dataError); }
  const list = (people?.teachers || []).filter(([, n]) => normT(n).charAt(0) === letter);
  if (!list.length) return showTeacherLetters(env, chatId, uid, lang, messageId);
  const slice = list.slice(page * TPAGE, page * TPAGE + TPAGE);
  const kb = [];
  for (let i = 0; i < slice.length; i += 2) kb.push(slice.slice(i, i + 2).map(([id, name]) => ({ text: name, callback_data: `tp:${uid}:${id}` })));
  const nav = [{ text: L.back, callback_data: `tL:${uid}` }];
  if (page > 0) nav.push({ text: '⬅️', callback_data: `tl:${uid}:${letter}:${page - 1}` });
  if ((page + 1) * TPAGE < list.length) nav.push({ text: L.more, callback_data: `tl:${uid}:${letter}:${page + 1}` });
  kb.push(nav);
  return tg(env, 'editMessageText', { chat_id: chatId, message_id: messageId, text: `👨‍🏫 <b>${esc(letter)}</b> · ${list.length}\n${L.chooseTeacher}`, parse_mode: 'HTML', reply_markup: { inline_keyboard: kb } });
}

/** Type a surname → buttons. `notFoundText` lets the group search reuse this as a fallback. */
async function searchTeachers(env, chatId, uid, lang, query, notFoundText) {
  const L = tr(lang);
  const q = normT(query);
  const miss = () => send(env, chatId, notFoundText || L.teacherNotFound);
  if (q.length < 2) return miss();
  let people;
  try { people = await getPeople(env); } catch { return send(env, chatId, L.dataError); }
  const hits = [];
  for (const [id, name] of people?.teachers || []) {
    const n = normT(name);
    if (n.includes(q)) hits.push([id, name, n.startsWith(q) ? 0 : 1]);
  }
  if (!hits.length) return miss();
  hits.sort((a, b) => a[2] - b[2] || a[1].localeCompare(b[1]));
  const top = hits.slice(0, 20);
  const kb = [];
  for (let i = 0; i < top.length; i += 2) kb.push(top.slice(i, i + 2).map(([id, name]) => ({ text: '👨‍🏫 ' + name, callback_data: `tp:${uid}:${id}` })));
  return send(env, chatId, `🔎 ${L.found}`, { reply_markup: { inline_keyboard: kb } });
}

async function chooseTeacher(env, chat, uid, teacherId, messageId, langHint) {
  if (chat.type !== 'private') return; // teachers use the bot in their own chat
  const { row } = await ensureChat(env, chat, null);
  const lang = row.lang || langHint;
  const L = tr(lang);
  let people;
  try { people = await getPeople(env); } catch { return send(env, chat.id, L.dataError); }
  const hit = (people?.teachers || []).find(([id]) => id === teacherId);
  if (!hit) return send(env, chat.id, L.teacherNotFound);
  const name = hit[1];
  const firstTime = !(isTeacher(row) && row.group_id);
  await updateChat(env, chat.id, { role: 'teacher', group_id: teacherId, group_name: name });
  const text = L.teacherSet(esc(name));
  if (messageId) await tg(env, 'editMessageText', { chat_id: chat.id, message_id: messageId, text, parse_mode: 'HTML' });
  else await send(env, chat.id, text);
  // Show today's classes right away, together with the main buttons
  const [index, t] = await Promise.all([getIndex(env), getTeacher(env, teacherId)]);
  const now = tashkentNow();
  if (t) await send(env, chat.id, fmtDay({ ...t, kind: 't' }, index, now, lang, now), { reply_markup: mainKeyboard(env, lang, teacherId, 'teacher') });
  else await send(env, chat.id, L.dataError, { reply_markup: mainKeyboard(env, lang, teacherId, 'teacher') });
  if (firstTime) await send(env, chat.id, L.teacherTip);
}

// ---------------------------------------------------------------- "Ustoz qayerda?"

/** The teachers who teach this chat's group (from the group's own timetable), the busiest first: [{id, name, n}]. */
async function myTeachers(env, row) {
  if (!row?.group_id || isTeacher(row)) return [];
  let g, people;
  try { [g, people] = await Promise.all([getGroup(env, row.group_id), getPeople(env)]); } catch { return []; }
  const idOf = new Map((people?.teachers || []).map(([id, name]) => [name, id]));
  const by = new Map();
  for (const l of g?.lessons || []) {
    for (const name of String(l.t || '').split(', ').map((x) => x.trim()).filter(Boolean)) {
      const id = idOf.get(name);
      if (!id) continue;
      const o = by.get(id) || { id, name, n: 0 };
      o.n++; by.set(id, o);
    }
  }
  return [...by.values()].sort((a, b) => b.n - a.n || a.name.localeCompare(b.name));
}
const teacherButtons = (list) => {
  const kb = [];
  for (let i = 0; i < list.length; i += 2) {
    const pair = list.slice(i, i + 2).map((o) => ({ text: '🎓 ' + o.name, callback_data: `wh:${o.id}` }));
    if (pair.length === 2 && pair.some((b) => b.text.length > 26)) kb.push([pair[0]], [pair[1]]); else kb.push(pair);
  }
  return kb;
};
/** "Ustoz qayerda?" → buttons with the teachers of MY group first. Returns false when there is no list to show (no group yet / a teacher's chat). */
async function whereList(env, chatId, lang, row, kind, messageId, replyTo) {
  const L = tr(lang);
  const list = (await myTeachers(env, row)).slice(0, 24);
  if (!list.length) return false;
  const kb = teacherButtons(list);
  if (kind === 'private') kb.push([{ text: L.btnWhereOther, callback_data: 'whq' }]);
  const text = kind === 'private' ? L.whereMine : L.whereMineGroup;
  if (messageId) await tg(env, 'editMessageText', { chat_id: chatId, message_id: messageId, text, parse_mode: 'HTML', reply_markup: { inline_keyboard: kb } });
  else await send(env, chatId, text, { reply_markup: { inline_keyboard: kb }, ...(replyTo ? { reply_to_message_id: replyTo } : {}) });
  return true;
}

/** Type a surname → the answer straight away when one teacher matches, otherwise buttons to pick from (my own teachers first). */
async function whereSearch(env, chatId, lang, query, kind, row) {
  if (holidayRest(ymd(tashkentNow()))) return sendRest(env, chatId, lang);
  const L = tr(lang);
  const q = normT(query);
  if (q.length < 2) return send(env, chatId, L.whereNone);
  let people;
  try { people = await getPeople(env); } catch { return send(env, chatId, L.dataError); }
  const hits = [];
  for (const [id, name] of people?.teachers || []) {
    if (!/[A-Za-zА-Яа-яЎўҚқҒғҲҳ]{3,}/.test(name)) continue; // skip placeholder rows like ". ."
    const n = normT(name);
    if (n.includes(q)) hits.push([id, name, n === q ? 0 : n.startsWith(q) ? 1 : 2]);
  }
  if (!hits.length) return send(env, chatId, L.whereNone);
  hits.sort((a, b) => a[2] - b[2] || a[1].localeCompare(b[1]));
  const own = new Set((await myTeachers(env, row)).map((o) => o.id));
  const back = own.size > 0;
  if (hits.length === 1 || (hits[0][2] === 0 && hits[1][2] !== 0)) return showWhere(env, chatId, lang, kind, hits[0][0], null, back);
  if (own.size) hits.sort((a, b) => (own.has(b[0]) ? 1 : 0) - (own.has(a[0]) ? 1 : 0)); // stable: my teachers first
  const top = hits.slice(0, 16);
  const kb = [];
  for (let i = 0; i < top.length; i += 2) kb.push(top.slice(i, i + 2).map(([id, name]) => ({ text: (own.has(id) ? '🎓 ' : '👨‍🏫 ') + name, callback_data: `wh:${id}` })));
  return send(env, chatId, L.wherePick, { reply_markup: { inline_keyboard: kb } });
}

/** Where is this teacher? Edits `messageId` in place (picker → answer, 🔄 refresh), or sends a new message. */
async function showWhere(env, chatId, lang, kind, teacherId, messageId, back) {
  const L = tr(lang);
  let index, t;
  try { [index, t] = await Promise.all([getIndex(env), getTeacher(env, teacherId)]); } catch { return send(env, chatId, L.dataError); }
  if (!t) return send(env, chatId, L.whereNone);
  const text = fmtWhere({ ...t, kind: 't' }, index, tashkentNow(), lang);
  const rows = [[{ text: L.btnRefresh, callback_data: `wh:${teacherId}` }]];
  if (back) rows.push([{ text: L.btnWhereBack, callback_data: 'whm' }]);
  if (siteUrl(env)) {
    if (kind === 'private') rows.push([{ text: L.btnWhereApp, web_app: { url: `${siteUrl(env)}/#w=${teacherId}&l=${lang}` } }]);
    else {
      const name = await getBotName(env); // web_app buttons are not allowed in groups → deep link into a private chat
      if (name) rows.push([{ text: L.btnWhereApp, url: `https://t.me/${name}?start=w_${teacherId}` }]);
    }
  }
  const reply_markup = { inline_keyboard: rows };
  if (messageId) return tg(env, 'editMessageText', { chat_id: chatId, message_id: messageId, text, parse_mode: 'HTML', disable_web_page_preview: true, reply_markup });
  return send(env, chatId, text, { reply_markup });
}

async function searchGroups(env, chatId, uid, lang, query) {
  const L = tr(lang);
  const q = norm(query);
  if (q.length < 2) return send(env, chatId, L.notFound);
  let index;
  try { index = await getIndex(env); } catch { return send(env, chatId, L.dataError); }
  const hits = [];
  for (const f of index.faculties) for (const c of f.courses) for (const [id, name] of c.groups) {
    const n = norm(name);
    if (n.includes(q)) hits.push([id, name, n.startsWith(q) ? 0 : 1]);
  }
  if (!hits.length) return searchTeachers(env, chatId, uid, lang, query, L.notFound); // maybe a teacher's surname
  hits.sort((a, b) => a[2] - b[2] || a[1].localeCompare(b[1], undefined, { numeric: true }));
  const top = hits.slice(0, PAGE);
  const kb = [];
  for (let i = 0; i < top.length; i += 3) kb.push(top.slice(i, i + 3).map(([id, name]) => ({ text: name, callback_data: `g:${uid}:${id}` })));
  // more matches than buttons → say so, the person types a bit more of the code
  return send(env, chatId, `🔎 ${L.found}${hits.length > top.length ? ` ${top.length}/${hits.length}` : ''}`, { reply_markup: { inline_keyboard: kb } });
}

async function findGroupName(env, id) {
  const index = await getIndex(env);
  for (const f of index.faculties) for (const c of f.courses) for (const [gid, name] of c.groups) if (gid === id) return name;
  return null;
}

async function chooseGroup(env, chat, uid, groupId, messageId, langHint) {
  const { row } = await ensureChat(env, chat, null);
  const lang = row.lang || langHint;
  const L = tr(lang);
  const name = await findGroupName(env, groupId);
  if (!name) return send(env, chat.id, L.notFound);
  const firstTimeSetup = chat.type === 'private' && !row.group_id; // never had a group before → show the group-chat tip once
  await updateChat(env, chat.id, { group_id: groupId, group_name: name, role: 'student' });
  const isPrivate = chat.type === 'private';
  const text = isPrivate ? L.groupSet(esc(name)) : L.groupSetChat(esc(name), remindOf(row));
  // In group chats the admin can pick the chat's language right under the confirmation
  const markup = isPrivate ? undefined : { inline_keyboard: [langRow(lang, 'chat')] };
  if (messageId) await tg(env, 'editMessageText', { chat_id: chat.id, message_id: messageId, text, parse_mode: 'HTML', reply_markup: markup });
  else await send(env, chat.id, text, markup ? { reply_markup: markup } : {});
  const updated = { ...row, group_id: groupId, group_name: name, role: 'student' };
  if (isPrivate) {
    // Show today's classes right away, together with the main buttons
    const [index, group] = await Promise.all([getIndex(env), getGroup(env, groupId)]);
    if (group) await send(env, chat.id, fmtDay(group, index, tashkentNow(), lang, tashkentNow()), { reply_markup: mainKeyboard(env, lang, groupId) });
    // Invite friends + social proof: how many groupmates are already here
    const n = await countGroupmates(env, groupId, chat.id);
    await send(env, chat.id, L.inviteCaption(esc(name), n), { reply_markup: await inviteKeyboard(env, lang, groupId, name) });
    // One-time tip: most value comes from the whole group chat being connected, not just individuals
    if (firstTimeSetup) await send(env, chat.id, L.groupChatTip);
  } else {
    await sendSchedule(env, chat.id, updated, 'week');
  }
}

const remindOf = (row) => row.remind_at ?? 1260;

/** /time 20:30 sets the daily "tomorrow's classes" time (Tashkent); /time alone shows the picker. */
async function setRemindTime(env, chatId, row, arg) {
  const L = tr(row.lang);
  if (!arg) return showRemindPicker(env, chatId, row, null);
  const m = parseClock(arg);
  if (m == null) return send(env, chatId, L.remindBad);
  await setRemindAt(env, chatId, m);
  return send(env, chatId, L.remindSet(m));
}

/**
 * Saves a chat's daily reminder time. A time that has already passed today means "from tomorrow": without this the
 * next scheduled run would find the chat due and send today's reminder at once, a second one if it was already sent.
 */
async function setRemindAt(env, chatId, m) {
  const tn = tashkentNow();
  const fields = { remind_at: m };
  if (m >= 0 && m <= tn.getUTCHours() * 60 + tn.getUTCMinutes()) fields.sent_tmr = ymd(tn);
  await updateChat(env, chatId, fields);
}

async function showRemindPicker(env, chatId, row, messageId) {
  const L = tr(row.lang);
  const cur = remindOf(row);
  const btn = (h) => ({ text: (cur === h * 60 ? '✓ ' : '') + hhmm(h * 60), callback_data: `rt:${h * 60}` });
  const kb = { inline_keyboard: [[8, 12, 18, 19].map(btn), [20, 21, 22, 23].map(btn), [{ text: (cur < 0 ? '✓ ' : '') + L.btnRemindOff, callback_data: 'rt:-1' }]] };
  const text = `${L.remindTitle}\n\n${L.setRemind(cur)}`;
  if (messageId) return tg(env, 'editMessageText', { chat_id: chatId, message_id: messageId, text, parse_mode: 'HTML', reply_markup: kb });
  return send(env, chatId, text, { reply_markup: kb });
}

async function showSettings(env, chatId, row, messageId) {
  const L = tr(row.lang);
  const teacher = isTeacher(row);
  const pickedLine = teacher ? L.setTeacher(esc(row.group_name)) : L.setGroup(esc(row.group_name));
  const text = [L.settings, '', pickedLine, L.setAlerts(!!row.alerts), L.setWeekly(!!row.weekly), L.setRemind(remindOf(row))].join('\n');
  const kb = {
    inline_keyboard: [
      [{ text: L.setAlerts(!!row.alerts), callback_data: 's:alerts' }],
      [{ text: L.setWeekly(!!row.weekly), callback_data: 's:weekly' }],
      [{ text: L.setRemind(remindOf(row)), callback_data: 's:time' }],
      [{ text: L.setLang, callback_data: 's:lang' }, { text: (teacher ? '👨‍🏫 ' : '👥 ') + (row.group_name || '—'), callback_data: 's:group' }],
    ],
  };
  if (row.kind === 'private') {
    const LW = lessonWords(row.lang);
    kb.inline_keyboard.splice(2, 0, [{ text: LW.setLr(!!row.lr), callback_data: 's:lr' }], [{ text: LW.setDe(!!row.de), callback_data: 's:de' }]);
    kb.inline_keyboard.push([{ text: L.btnRole, callback_data: 's:role' }]);
    kb.inline_keyboard.push([{ text: L.btnFeedback, callback_data: 's:feedback' }]);
  }
  if (row.kind === 'private' && row.group_id && !teacher) {
    const invite = await inviteKeyboard(env, row.lang, row.group_id, row.group_name || '');
    if (invite) kb.inline_keyboard.push(invite.inline_keyboard[0]);
    if (CALENDAR_ENABLED && siteUrl(env)) kb.inline_keyboard.push([{ text: L.btnCalendar, callback_data: 's:calendar' }]);
  }
  if (messageId) return tg(env, 'editMessageText', { chat_id: chatId, message_id: messageId, text, parse_mode: 'HTML', reply_markup: kb });
  return send(env, chatId, text, { reply_markup: kb });
}

/**
 * Buttons under a lesson reminder / end-of-day message: "🔕 Turn off" (kind lr|de), "↩️ Turn back on" (lr:on:<joke key>) and
 * "😄 Another one" (jk:<joke key>), which swaps the joke paragraph in place. Plain-text messages, edited as they are.
 */
async function onEphemeralButton(env, cb, row, parts) {
  const msg = cb.message, chatId = msg.chat.id, lang = row?.lang || 'uz';
  if (msg.chat.type !== 'private' || !row) return;
  const LW = lessonWords(lang);
  const paras = paragraphs(String(msg.text || ''), msg.entities || []); // the message as it is now, formatting kept
  const keyOf = () => (msg.reply_markup?.inline_keyboard || []).flat().map((b) => /^jk:(\w+)$/.exec(b.callback_data || '')?.[1]).find(Boolean) || null;
  const edit = (html, reply_markup) => tg(env, 'editMessageText', { chat_id: chatId, message_id: msg.message_id, text: html, parse_mode: 'HTML', reply_markup });
  if (parts[0] === 'jk') {
    const key = parts[1];
    const list = jokePool(key);
    if (!list.length || isTeacherKey(key) !== (row.role === 'teacher')) return; // teacher lines only for teachers, student lines only for students
    const i = paras.findIndex((p) => list.some((e) => jokeText(e, lang) === p.text.trim()));
    if (i < 0) return;
    const next = nextJoke(key, paras[i].text.trim(), lang, tasteOf(row).dis);
    if (!next) return;
    paras[i] = { text: next, html: jokeHtml(next) }; // a new line in a new type style
    const rows = (msg.reply_markup?.inline_keyboard || []).filter((r) => !r.some((b) => /^jr:/.test(b.callback_data || '')));
    return edit(paras.map((p) => p.html).join('\n\n'), { inline_keyboard: [...rows, voteRow(lang, key)] }); // new line → fresh 👍 / 👎
  }
  if (parts[0] === 'jr') { // 👍 / 👎 on the line shown
    if (parts[1] !== '+' && parts[1] !== '-') return; // "~" = the already-answered button
    const key = parts[2];
    const list = jokePool(key);
    if (!list.length || isTeacherKey(key) !== (row.role === 'teacher')) return;
    const i = paras.findIndex((p) => list.some((e) => jokeText(e, lang) === p.text.trim()));
    if (i < 0) return;
    const entry = list.find((e) => jokeText(e, lang) === paras[i].text.trim());
    const saved = applyVote(row, jokeId(entry), parts[1]);
    await updateChat(env, chatId, saved);
    const rows = (msg.reply_markup?.inline_keyboard || []).filter((r) => !r.some((b) => /^jr:/.test(b.callback_data || '')));
    if (parts[1] === '+') return edit(paras.map((p) => p.html).join('\n\n'), { inline_keyboard: [...rows, [{ text: LW.liked, callback_data: 'jr:~' }]] });
    // 👎: the line is replaced at once by another one that is not disliked
    const next = nextJoke(key, paras[i].text.trim(), lang, tasteOf({ ...row, ...saved }).dis);
    if (next) paras[i] = { text: next, html: jokeHtml(next) };
    return edit(paras.map((p) => p.html).join('\n\n'), { inline_keyboard: [...rows, [{ text: LW.disliked, callback_data: 'jr:~' }], ...(next ? [voteRow(lang, key)] : [])] });
  }
  const kind = parts[0], act = parts[1];
  const offLine = kind === 'lr' ? LW.offLr : LW.offDe, onLine = kind === 'lr' ? LW.onLr : LW.onDe;
  const base = paras.filter((p) => p.text !== offLine && p.text !== onLine).map((p) => p.html).join('\n\n');
  if (act === 'off') {
    await updateChat(env, chatId, { [kind]: 0 });
    const key = keyOf();
    return edit(`${base}\n\n${esc(offLine)}`, { inline_keyboard: [[{ text: LW.back, callback_data: `${kind}:on${key ? ':' + key : ''}` }]] });
  }
  if (act === 'on') {
    await updateChat(env, chatId, { [kind]: 1 });
    const key = parts[2] && jokeList(parts[2]) ? parts[2] : null;
    const row1 = [{ text: LW.off, callback_data: `${kind}:off` }];
    if (key) row1.push({ text: LW.more, callback_data: `jk:${key}` });
    return edit(`${base}\n\n${esc(onLine)}`, { inline_keyboard: key ? [row1, voteRow(lang, key)] : [row1] });
  }
}

const recentTaps = new Map(); // "chat:message:data" → time of the last tap
function repeatedTap(chatId, messageId, data) {
  const k = `${chatId}:${messageId}:${data}`, now = Date.now();
  const last = recentTaps.get(k);
  if (recentTaps.size > 500) recentTaps.clear();
  recentTaps.set(k, now);
  return last != null && now - last < 6000;
}

async function onCallback(env, cb) {
  const msg = cb.message;
  if (!msg) return tg(env, 'answerCallbackQuery', { callback_query_id: cb.id });
  const chat = msg.chat;
  const chatId = chat.id;
  const parts = String(cb.data || '').split(':');
  const kind = parts[0];
  const { row } = await ensureChat(env, chat, cb.from?.language_code);
  const lang = row.lang;
  const L = tr(lang);
  const isGroupChat = chat.type !== 'private';

  // Picker menus carry the id of the person who opened them
  if (['f', 'c', 'd', 'F', 'g', 'R', 'RM', 'tL', 'tl', 'tp'].includes(kind)) {
    const uid = Number(parts[1]);
    if (uid === 0 ? !(await isAdmin(env, chatId, cb)) : uid !== cb.from.id) {
      return tg(env, 'answerCallbackQuery', { callback_query_id: cb.id, text: uid === 0 ? L.onlyAdmins : L.notYourMenu, show_alert: true });
    }
  }
  if (isGroupChat && (kind === 's' || kind === 'lang' || kind === 'rt' || kind === 'hol') && !(await isAdmin(env, chatId, cb))) {
    return tg(env, 'answerCallbackQuery', { callback_query_id: cb.id, text: L.onlyAdmins, show_alert: true });
  }
  tg(env, 'answerCallbackQuery', { callback_query_id: cb.id }); // stop the loading spinner (no need to wait)
  // the same "choose" button tapped twice within a few seconds: the first tap already did everything (and sent the follow-up messages)
  if ((kind === 'g' || kind === 'tp') && repeatedTap(chatId, msg.message_id, cb.data)) return;
  if (kind === 'lr' || kind === 'de' || kind === 'jk' || kind === 'jr') return onEphemeralButton(env, cb, row, parts);
  if (kind === 'hol') { // the button under a winter-break message: switch these messages off / back on for this chat
    const on = parts[1] === 'on';
    await updateChat(env, chatId, { hol: on ? 1 : 0 });
    return tg(env, 'editMessageReplyMarkup', { chat_id: chatId, message_id: msg.message_id, reply_markup: holidayKeyboard(lang, !on) });
  }
  if (kind === 'fr' && !isGroupChat) return onFriendButton(env, cb, row, parts);
  if (kind === 'adm') {
    if (isAdminChat(env, chatId)) await sendStats(env, chatId, msg.message_id); // refresh — admin's own chat only
    return;
  }

  if (kind === 'lang') {
    const newLang = LANGS.includes(parts[1]) ? parts[1] : 'uz';
    await updateChat(env, chatId, { lang: newLang });
    const L2 = tr(newLang);
    if (parts[2] === 'pick') return showFaculties(env, chatId, asUid(parts[3]), newLang, msg.message_id);
    if (parts[2] === 'tpick') return showTeacherLetters(env, chatId, asUid(parts[3]), newLang, msg.message_id);
    if (parts[2] === 'role') return askRole(env, chatId, asUid(parts[3]), newLang, msg.message_id, row.role);
    if (parts[2] === 'chat') {
      return tg(env, 'editMessageText', { chat_id: chatId, message_id: msg.message_id, text: L2.groupSetChat(esc(row.group_name || ''), remindOf(row)), parse_mode: 'HTML', reply_markup: { inline_keyboard: [langRow(newLang, 'chat')] } });
    }
    if (parts[2] === 'start') {
      await tg(env, 'editMessageText', { chat_id: chatId, message_id: msg.message_id, text: L2.langName });
      await send(env, chatId, L2.welcome, { reply_markup: mainKeyboard(env, newLang, row.group_id, row.role) });
      if (!row.group_id) return askRole(env, chatId, cb.from.id, newLang, null, row.role);
      return;
    }
    await tg(env, 'editMessageText', { chat_id: chatId, message_id: msg.message_id, text: '✅ ' + L2.langName });
    if (!isGroupChat) await send(env, chatId, '👌', { reply_markup: mainKeyboard(env, newLang, row.group_id, row.role) });
    return;
  }
  if (kind === 'rt') {
    const m = Math.max(-1, Math.min(1439, Number(parts[1]) || 0));
    await setRemindAt(env, chatId, m);
    return tg(env, 'editMessageText', { chat_id: chatId, message_id: msg.message_id, text: L.remindSet(m), parse_mode: 'HTML' });
  }
  if (kind === 'wh' && !validId(parts[1])) return;
  if (kind === 'wh') return showWhere(env, chatId, lang, isGroupChat ? 'group' : 'private', parts[1], msg.message_id, (await myTeachers(env, row)).length > 0);
  if (kind === 'whm') { if (!(await whereList(env, chatId, lang, row, isGroupChat ? 'group' : 'private', msg.message_id))) return send(env, chatId, L.whereGroupHint); return; }
  if (kind === 'whq') return send(env, chatId, L.whereAsk, { reply_markup: { force_reply: true, input_field_placeholder: L.whereAskPh, selective: true } });
  if (kind === 'day') { if (!row.group_id) return; return onDayTab(env, row, msg, Number(parts[1]), Number(parts[2])); }
  if (kind === 'wk') { if (!row.group_id) return; return sendSchedule(env, chatId, row, 'week'); }
  if (kind === 'F') return showFaculties(env, chatId, asUid(parts[1]), lang, msg.message_id);
  if (kind === 'f') return showCourses(env, chatId, asUid(parts[1]), lang, Number(parts[2]), msg.message_id);
  if (kind === 'c') return showGroups(env, chatId, asUid(parts[1]), lang, Number(parts[2]), Number(parts[3]), Number(parts[4]), msg.message_id);
  if (kind === 'd') return showGroups(env, chatId, asUid(parts[1]), lang, Number(parts[2]), Number(parts[3]), Number(parts[5]) || 0, msg.message_id, Number(parts[4]));
  if (kind === 'g') return chooseGroup(env, chat, Number(parts[1]), parts[2], msg.message_id, lang);
  // teachers / role (private chats only)
  if (['R', 'RM', 'tL', 'tl', 'tp'].includes(kind)) {
    if (isGroupChat) return;
    if (kind === 'R') {
      const role = parts[2] === 't' ? 'teacher' : 'student';
      await setRole(env, chatId, row, role);
      return role === 'teacher' ? showTeacherLetters(env, chatId, asUid(parts[1]), lang, msg.message_id) : showFaculties(env, chatId, asUid(parts[1]), lang, msg.message_id);
    }
    if (kind === 'RM') return askRole(env, chatId, asUid(parts[1]), lang, msg.message_id, row.role);
    if (kind === 'tL') return showTeacherLetters(env, chatId, asUid(parts[1]), lang, msg.message_id);
    if (kind === 'tl') return showTeachers(env, chatId, asUid(parts[1]), lang, parts[2], Math.max(0, Number(parts[3]) | 0), msg.message_id);
    return chooseTeacher(env, chat, Number(parts[1]), parts[2], msg.message_id, lang);
  }
  if (kind === 's') {
    const what = parts[1];
    if ((what === 'lr' || what === 'de') && chat.type === 'private') {
      const val = row[what] ? 0 : 1;
      await updateChat(env, chatId, { [what]: val });
      return showSettings(env, chatId, { ...row, [what]: val }, msg.message_id);
    }
    if (what === 'alerts' || what === 'weekly') {
      const val = row[what] ? 0 : 1;
      await updateChat(env, chatId, { [what]: val });
      return showSettings(env, chatId, { ...row, [what]: val }, msg.message_id);
    }
    if (what === 'lang') return askLanguage(env, chatId, 'settings', msg.message_id);
    if (what === 'time') return showRemindPicker(env, chatId, row, msg.message_id);
    if (what === 'group') return isTeacher(row) && !isGroupChat ? showTeacherLetters(env, chatId, cb.from.id, lang, msg.message_id) : showFaculties(env, chatId, cb.from.id, lang, msg.message_id);
    if (what === 'role') return isGroupChat ? undefined : askRole(env, chatId, cb.from.id, lang, msg.message_id, row.role);
    if (what === 'feedback') return send(env, chatId, L.feedbackPrompt);
    if (what === 'calendar' && CALENDAR_ENABLED) {
      if (!row.group_id) return;
      const url = `${siteUrl(env)}/data/ics/${row.group_id}.ics`;
      return send(env, chatId, L.calendarInfo(url), { reply_markup: { inline_keyboard: [[{ text: L.btnCalendar, url }]] } });
    }
  }
}
