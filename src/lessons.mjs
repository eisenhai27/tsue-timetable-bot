// Lesson reminders ("⏰ in 11 minutes: …", sent before every class and deleted 10 minutes after it starts) and the
// end-of-day message ("today's classes are over", deleted after an hour). Text building and joke picking live here so the
// GitHub Action (scripts/notify.mjs, which sends them) and the Worker (the buttons under them) share one copy.
import { JOKES, SUBJECT_JOKES } from './jokes.mjs';
import { LANGS, esc, parseSubject, typeLabel, roomLabel, lessonsForDay, weekParity, weekday } from './shared.mjs';

export const LR_BEFORE = 11; // minutes before a class: the reminder goes out exactly this long before it starts
export const LR_DELETE_AFTER_START = 10; // the reminder disappears this long after the class started
export const DE_DELETE_AFTER = 60; // the end-of-day message disappears after an hour

const W = {
  uz: {
    inMin: (m) => (m <= 1 ? '⏰ Hozir dars boshlanadi' : `⏰ ${m} daqiqadan keyin dars`),
    stay: "🪑 Shu xonada qolasiz",
    intro: "🆕 Endi har dars oldidan eslatib turaman. Bu xabar dars boshlangach o'zi o'chib ketadi.",
    endS: '✅ Bugungi darslar tugadi!', endT: '✅ Bugungi darslaringiz tugadi!',
    off: '🔕 Eslatmani o\'chirish', more: '😄 Yana bittasi', back: '↩️ Qayta yoqish', like: '👍 Yoqdi', dislike: '👎 Yoqmadi', liked: "❤️ Yoqdi — shunaqa gaplar ko'proq bo'ladi", disliked: "🚫 Bu gap endi sizga chiqmaydi",
    offLr: "🔕 Dars oldidan eslatmalar o'chirildi. Qayta yoqish: shu tugma yoki ⚙️ Sozlamalar.",
    offDe: "🔕 Kun yakuni xabarlari o'chirildi. Qayta yoqish: shu tugma yoki ⚙️ Sozlamalar.",
    onLr: '🔔 Dars oldidan eslatmalar yoqildi.', onDe: '🔔 Kun yakuni xabarlari yoqildi.',
    setLr: (on) => `⏰ Dars oldidan eslatma: ${on ? '✅' : '❌'}`, setDe: (on) => `🏠 Kun yakuni xabari: ${on ? '✅' : '❌'}`,
  },
  ru: {
    inMin: (m) => (m <= 1 ? '⏰ Пара начинается' : `⏰ Через ${m} мин. пара`),
    stay: '🪑 Остаётесь в этой аудитории',
    intro: '🆕 Теперь я напоминаю перед каждой парой. Это сообщение само исчезнет после начала пары.',
    endS: '✅ Пары на сегодня закончились!', endT: '✅ Ваши пары на сегодня закончились!',
    off: '🔕 Отключить', more: '😄 Ещё одну', back: '↩️ Включить снова', like: '👍 Нравится', dislike: '👎 Не нравится', liked: '❤️ Понравилось — таких фраз будет больше', disliked: '🚫 Эта фраза вам больше не попадётся',
    offLr: '🔕 Напоминания перед парами отключены. Включить снова: эта кнопка или ⚙️ Настройки.',
    offDe: '🔕 Сообщения в конце дня отключены. Включить снова: эта кнопка или ⚙️ Настройки.',
    onLr: '🔔 Напоминания перед парами включены.', onDe: '🔔 Сообщения в конце дня включены.',
    setLr: (on) => `⏰ Напоминание перед парой: ${on ? '✅' : '❌'}`, setDe: (on) => `🏠 Сообщение в конце дня: ${on ? '✅' : '❌'}`,
  },
  en: {
    inMin: (m) => (m <= 1 ? '⏰ Class is starting' : `⏰ Class in ${m} minutes`),
    stay: '🪑 You stay in this room',
    intro: '🆕 I now remind you before every class. This message disappears by itself once the class starts.',
    endS: "✅ That's all your classes for today!", endT: "✅ That's all your classes for today!",
    off: '🔕 Turn off', more: '😄 Another one', back: '↩️ Turn back on', like: '👍 Like', dislike: '👎 Dislike', liked: "❤️ Liked — you'll get more lines like this", disliked: "🚫 You won't see this line again",
    offLr: '🔕 Class reminders are off. Turn them back on with this button or in ⚙️ Settings.',
    offDe: '🔕 End-of-day messages are off. Turn them back on with this button or in ⚙️ Settings.',
    onLr: '🔔 Class reminders are on.', onDe: '🔔 End-of-day messages are on.',
    setLr: (on) => `⏰ Class reminders: ${on ? '✅' : '❌'}`, setDe: (on) => `🏠 End-of-day message: ${on ? '✅' : '❌'}`,
  },
};
export const lw = (lang) => W[lang] || W.uz;

const toMin = (t) => { const [h, m] = String(t).split(':').map(Number); return h * 60 + m; };
const hm = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;

/**
 * The day's classes of a group / teacher as slots: lessons sharing a start time (subgroups) are one slot.
 * → [{ start, end, lessons: [...] }] in time order. `date` is a Tashkent "local date".
 */
export function daySlots(g, index, date) {
  const periods = index.periods || [];
  const ls = lessonsForDay(g, weekday(date), weekParity(index.weekA, date));
  const by = new Map();
  for (const l of ls) {
    const a = periods.find((p) => p.p === l.p);
    const b = periods.find((p) => p.p === l.p + (l.n || 1) - 1) || a;
    if (!a) continue;
    const start = toMin(a.start), end = toMin(b.end);
    const s = by.get(start) || { start, end, lessons: [] };
    s.end = Math.max(s.end, end);
    s.lessons.push(l);
    by.set(start, s);
  }
  return [...by.values()].sort((x, y) => x.start - y.start);
}

const roomsOf = (slot) => slot.lessons.map((l) => l.r || '').sort().join('|');
/** The next class continues the previous one: same subject(s), same teacher(s), same room, right after it → no new reminder. */
export function continuesPrevious(prev, slot) {
  if (!prev || slot.start - prev.end > 15) return false;
  const key = (s) => s.lessons.map((l) => `${l.s}|${l.t || l.gr || ''}|${l.r || ''}`).sort().join('#');
  return key(prev) === key(slot);
}
/** Same room as the class right before (back to back) → "you stay here". */
export const staysInRoom = (prev, slot) => !!prev && slot.start - prev.end <= 15 && roomsOf(prev) !== '' && roomsOf(prev) === roomsOf(slot);

/** All jokes under a key: a JOKES category, or "sub<i>" for SUBJECT_JOKES[i]. */
export function jokeList(key) {
  const m = /^sub(\d+)$/.exec(String(key));
  if (m) return SUBJECT_JOKES[Number(m[1])]?.list || null;
  return Object.hasOwn(JOKES, key) ? JOKES[key] : null;
}
/** A short stable id of a line (from its Uzbek text) — what a 👍 / 👎 is remembered by, so adding lines never shifts it. */
export function jokeId(entry) {
  let h = 2166136261;
  for (const ch of String(entry?.uz || '')) { h ^= ch.codePointAt(0); h = Math.imul(h, 16777619) >>> 0; }
  return h.toString(36).padStart(6, '0').slice(-6);
}
export const VOTES_KEEP = 120; // lines remembered per person and kind
/** "ab12cd,x9y8z7" → Set of ids. */
export const idSet = (str) => new Set(String(str || '').split(',').filter(Boolean));
/** The person's taste: { like: Set, dis: Set } from the two stored strings (chats.jl / chats.jd). */
export const tasteOf = (row) => ({ like: idSet(row?.jl), dis: idSet(row?.jd) });
/** Record a vote: returns the new { jl, jd } strings (a line is in one list only; the oldest are dropped past VOTES_KEEP). */
export function applyVote(row, id, sign) {
  const L = [...idSet(row?.jl)].filter((x) => x !== id), D = [...idSet(row?.jd)].filter((x) => x !== id);
  (sign === '+' ? L : D).push(id);
  return { jl: L.slice(-VOTES_KEEP).join(','), jd: D.slice(-VOTES_KEEP).join(',') };
}
const textOf = (entry, lang) => entry[LANGS.includes(lang) ? lang : 'uz'] || entry.uz;
/** Teacher lines are the "t_" lists; everything else is for students. A teacher never gets a student line, nor the other way round. */
export const isTeacherKey = (key) => String(key).startsWith('t_');

/**
 * Which line goes under a reminder — random every time, but only from the lists meant for this person and this moment.
 * ctx: { teacher, type, first, last, start, wd (0 = Monday), stay, lecture, subject }; rand = a 0…1 random source (tests pass one).
 */
export function pickReminderJoke(ctx, rand = Math.random) {
  const one = (list) => list[Math.floor(rand() * list.length)];
  const taste = ctx.taste || { like: new Set(), dis: new Set() };
  const from = (key, filter) => {
    const all = jokeList(key) || [];
    const base = filter ? all.filter(filter) : all;
    const list = base.filter((e) => !taste.dis.has(jokeId(e))); // a 👎 line never comes back
    if (!list.length) return null;
    const liked = list.filter((e) => taste.like.has(jokeId(e)));
    return { key, entry: liked.length && rand() < 0.4 ? one(liked) : one(list) }; // a 👍 line comes a bit more often
  };
  if (ctx.teacher) {
    const special = ctx.wd === 4 ? 't_fri' : ctx.wd === 5 ? 't_sat' : null;
    return (special && rand() < 0.3 ? from(special) : null) || from('t_start') || (jokeList('t_start') ? { key: 't_start', entry: one(jokeList('t_start')) } : null);
  }
  if (ctx.stay) {
    const p = from('stay', ctx.lecture ? (e) => !e.win : null); // lecture halls often have no windows
    if (p) return p;
  }
  const subj = SUBJECT_JOKES.findIndex((x) => x.re.test(ctx.subject || ''));
  if (subj >= 0 && rand() < 1 / 3) { const p = from(`sub${subj}`); if (p) return p; }
  const specials = [];
  if (ctx.first && ctx.start <= 8 * 60 + 30) specials.push('s_morning');
  if (ctx.last && !ctx.first) specials.push('s_last');
  if (ctx.type === 'lecture') specials.push('s_lecture');
  if (ctx.type === 'seminar' || ctx.type === 'practice') specials.push('s_seminar');
  if (ctx.type === 'lab') specials.push('s_lab');
  if (ctx.wd === 4) specials.push('s_fri');
  if (ctx.wd === 5) specials.push('s_sat');
  if (ctx.wd === 0 && ctx.first) specials.push('s_mon');
  if (ctx.start >= 12 * 60 + 30 && ctx.start <= 14 * 60 + 30) specials.push('s_lunch');
  if (specials.length && rand() < 0.6) { const p = from(one(specials)); if (p) return p; }
  return from('s_any') || { key: 's_any', entry: one(jokeList('s_any')) }; // everything disliked: better a repeat than silence
}

/** End of the day: students get a cheerful line; teachers mostly (≈60%) a thank-you, otherwise a warm wish. Random each time. */
export function pickDayEndJoke(ctx, rand = Math.random) {
  let key;
  if (ctx.teacher) {
    if (rand() < 0.6) key = ctx.wd === 4 && rand() < 0.5 ? 't_thanks_fri' : ctx.wd === 5 && rand() < 0.5 ? 't_thanks_sat' : 't_thanks';
    else key = 't_wish';
  } else key = ctx.wd === 4 && rand() < 0.5 ? 's_end_fri' : ctx.wd === 5 && rand() < 0.5 ? 's_end_sat' : 's_end';
  const list = jokeList(key);
  const taste = ctx.taste || { like: new Set(), dis: new Set() };
  const ok = list.filter((e) => !taste.dis.has(jokeId(e)));
  const pool = ok.length ? ok : list;
  const liked = pool.filter((e) => taste.like.has(jokeId(e)));
  const src = liked.length && rand() < 0.4 ? liked : pool;
  return { key, entry: src[Math.floor(rand() * src.length)] };
}

/**
 * What "😄 Another one" picks from: the line's own list, widened by the general list of the SAME audience when it is short
 * (Monday has one line) — a student list never widens into teacher lines, nor the other way round.
 */
export function jokePool(key) {
  const list = jokeList(key) || [];
  if (!list.length || list.length >= 4) return list;
  const wider = isTeacherKey(key) ? (/^t_(thanks|wish)/.test(key) ? JOKES.t_thanks : JOKES.t_start) : (/^s_end/.test(key) ? JOKES.s_end : JOKES.s_any);
  return [...list, ...wider.filter((e) => !list.includes(e))];
}

/** Another line for the "😄 Another one" button (never the one shown). */
export function nextJoke(key, current, lang, dis) {
  const list = jokePool(key);
  if (!list?.length) return null;
  const others = list.filter((e) => textOf(e, lang) !== current && !(dis && dis.has(jokeId(e))));
  const pool = others.length ? others : list.filter((e) => textOf(e, lang) !== current).length ? list.filter((e) => textOf(e, lang) !== current) : list;
  return textOf(pool[Math.floor(Math.random() * pool.length)], lang);
}

/**
 * The joke as a quote, in a different type style each time (italic, bold, bold italic, underlined, monospace…), so it stands
 * apart from the class details. `rand` = a 0…1 random source.
 */
const JOKE_STYLES = [
  (t) => `<blockquote><i>${t}</i></blockquote>`,
  (t) => `<blockquote><b>${t}</b></blockquote>`,
  (t) => `<blockquote><b><i>${t}</i></b></blockquote>`,
  (t) => `<blockquote><u><i>${t}</i></u></blockquote>`,
  (t) => `<blockquote><code>${t}</code></blockquote>`,
  (t) => `<blockquote>${t}</blockquote>`,
];
export const jokeHtml = (text, rand = Math.random) => JOKE_STYLES[Math.floor(rand() * JOKE_STYLES.length)](esc(text));

/** The reminder (HTML): class details with the room in bold, then the joke as a quote. `minutes` = time left until the class. */
export function fmtLessonReminder(slot, lang, opts) {
  const w = lw(lang);
  const lines = [esc(w.inMin(opts.minutes))];
  for (const l of slot.lessons) {
    const sub = parseSubject(l.s, lang);
    lines.push('', `📘 ${esc(sub.name)}${sub.type ? ` · ${esc(typeLabel(sub.type, lang).toLowerCase())}` : ''}${l.g ? ` (${esc(l.g)})` : ''}`);
    const who = opts.teacher ? (l.gr ? `👥 ${esc(l.gr)}` : null) : (l.t ? `👨‍🏫 ${esc(l.t)}` : null);
    if (who) lines.push(who);
    if (l.r) lines.push(`🚪 <b>${esc(roomLabel(l.r, lang))}</b>${opts.stay ? ` · ${esc(w.stay.replace(/^🪑 /, ''))}` : ''}`);
  }
  lines.push(`🕘 ${hm(slot.start)}–${hm(slot.end)}`);
  if (opts.joke) lines.push('', jokeHtml(opts.joke, opts.rand));
  if (opts.intro) lines.push('', esc(w.intro));
  return lines.join('\n');
}

export const fmtDayEnd = (lang, teacher, joke, rand) => `${esc(teacher ? lw(lang).endT : lw(lang).endS)}\n\n${jokeHtml(joke, rand)}`;

/** Buttons under them: turn this kind off, or swap the joke. kind = 'lr' (reminder) | 'de' (end of day). */
/** 👍 / 👎 under a line: callback `jr:+:<key>` / `jr:-:<key>`. */
export const voteRow = (lang, jokeKey) => [{ text: lw(lang).like, callback_data: `jr:+:${jokeKey}` }, { text: lw(lang).dislike, callback_data: `jr:-:${jokeKey}` }];
export const ephemeralKeyboard = (lang, kind, jokeKey) => ({
  inline_keyboard: [[{ text: lw(lang).off, callback_data: `${kind}:off` }, { text: lw(lang).more, callback_data: `jk:${jokeKey}` }], voteRow(lang, jokeKey)],
});

// ---- editing a sent message in place (the buttons): Telegram hands back plain text + entities; turn them into HTML again
const ENT = {
  bold: ['<b>', '</b>'], italic: ['<i>', '</i>'], underline: ['<u>', '</u>'], strikethrough: ['<s>', '</s>'], code: ['<code>', '</code>'],
  blockquote: ['<blockquote>', '</blockquote>'], expandable_blockquote: ['<blockquote expandable>', '</blockquote>'], spoiler: ['<tg-spoiler>', '</tg-spoiler>'],
};
/** text + entities (UTF-16 offsets, as Telegram sends them) → HTML. Only the kinds this bot uses; others stay plain. */
export function entitiesToHtml(text, entities = []) {
  const list = (entities || []).filter((e) => ENT[e.type] && e.length > 0).sort((a, b) => a.offset - b.offset || b.length - a.length);
  let out = '', k = 0;
  const stack = [];
  for (let i = 0; i <= text.length; i++) {
    while (stack.length && stack[stack.length - 1].offset + stack[stack.length - 1].length <= i) out += ENT[stack.pop().type][1];
    if (i === text.length) break;
    while (k < list.length && list[k].offset === i) { out += ENT[list[k].type][0]; stack.push(list[k++]); }
    out += esc(text[i]);
  }
  while (stack.length) out += ENT[stack.pop().type][1];
  return out;
}
/** A message as paragraphs (split on blank lines): [{ text, html }], each keeping its own formatting. */
export function paragraphs(text, entities = []) {
  const out = [];
  let from = 0;
  const parts = String(text || '').split('\n\n');
  for (const part of parts) {
    const to = from + part.length;
    const ents = (entities || []).filter((e) => e.offset < to && e.offset + e.length > from)
      .map((e) => ({ ...e, offset: Math.max(e.offset, from) - from, length: Math.min(e.offset + e.length, to) - Math.max(e.offset, from) }));
    out.push({ text: part, html: entitiesToHtml(part, ents) });
    from = to + 2;
  }
  return out;
}

/**
 * When the lessons workflow has to run, in minutes after midnight (Tashkent):
 *  - exactly LR_BEFORE minutes before each class (the reminder) — these moments are fixed and never moved;
 *  - 10 minutes after each class starts (its reminder disappears), right after each class ends (end-of-day messages; these may
 *    go a minute before the bell) and an hour after the last class (the last end-of-day messages disappear) — these may run up to
 *    4 minutes later, so one near a reminder moment is done by that run, and such moments less than 4 minutes apart are one run
 *    (the later one).
 * Outside these moments nothing runs.
 */
export function lessonRunPlan(periods) {
  const fixed = new Set();
  const flex = []; // [moment, how many minutes earlier it may run]
  const ends = [];
  for (const p of periods || []) {
    const a = toMin(p.start), b = toMin(p.end);
    if (!Number.isFinite(a) || !Number.isFinite(b)) continue;
    fixed.add(a - LR_BEFORE);
    flex.push([a + LR_DELETE_AFTER_START + 1, 1], [b + 1, 2]); // (the end-of-day message may go a minute before the bell)
    ends.push(b);
  }
  if (ends.length) flex.push([Math.max(...ends) + DE_DELETE_AFTER + 2, 1]);
  const fx = [...fixed];
  const rest = [...new Set(flex.filter(([m, early]) => !fx.some((f) => f - m >= -early && f - m <= 4)).map(([m]) => m))].sort((x, y) => x - y);
  const merged = [];
  for (const m of rest) {
    if (merged.length && m - merged[merged.length - 1] < 4) merged[merged.length - 1] = m; // keep the later moment
    else merged.push(m);
  }
  return [...new Set([...fx, ...merged])].sort((x, y) => x - y);
}
export { textOf as jokeText, hm as clock, toMin as clockToMin };
