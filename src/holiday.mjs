// Winter break: no timetable messages, a conversation topic for every group and a light line for everyone else, once a day.
// One entry = [uz, ru, en]. Nobody is laughed at; the lines are warm, everyday and short.
import { addDays, ymd } from './shared.mjs';

export const HOLIDAY_FROM = '2026-12-21'; // first day of the break
export const HOLIDAY_TO = '2027-01-17'; // last day of the break (classes start on the 18th)
export const HOLIDAY_DAYS = 28;

/** 0…27 for a day inside the break, else -1. 'day' = 'YYYY-MM-DD' (a Tashkent date). */
export function holidayIndex(day) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(day)) || day < HOLIDAY_FROM || day > HOLIDAY_TO) return -1;
  return Math.round((Date.parse(day + 'T00:00:00Z') - Date.parse(HOLIDAY_FROM + 'T00:00:00Z')) / 864e5);
}
/** No lesson reminders, "tomorrow" or weekly posts on these days (the last day stays normal: the weekly post for the new term goes out). */
export const holidayQuiet = (day) => { const i = holidayIndex(day); return i >= 0 && i < HOLIDAY_DAYS - 1; };
/** The day's date → 'YYYY-MM-DD' for index i (for tests). */
export const holidayDate = (i) => ymd(addDays(new Date(HOLIDAY_FROM + 'T00:00:00Z'), i));

const L = (lang) => (lang === 'ru' || lang === 'en' ? lang : 'uz');
const pick = (entry, lang) => entry[{ uz: 0, ru: 1, en: 2 }[L(lang)]];

// ---- day 0: the announcement (everyone, 21 December)
const ANNOUNCE_GROUP = [
  "🎄 <b>Kanikul boshlandi!</b>\n\n21-dekabrdan 17-yanvargacha dars yo'q. Shu kunlarda dars jadvali va eslatmalarni yubormayman, 18-yanvarda yana ish boshlayman.\n\nO'rniga har kuni guruhga bitta suhbat mavzusi tashlayman — javob yozishni unutmang 😄",
  "🎄 <b>Начались каникулы!</b>\n\nС 21 декабря по 17 января занятий нет. В эти дни я не присылаю расписание и напоминания, а 18 января снова берусь за работу.\n\nВместо этого каждый день буду бросать в группу тему для разговора — не забывайте отвечать 😄",
  "🎄 <b>Winter break has started!</b>\n\nThere are no classes from 21 December to 17 January. I won't send the timetable or reminders until then, and I'm back on 18 January.\n\nInstead, I'll drop one conversation topic into the group every day — don't forget to answer 😄",
];
const ANNOUNCE_PRIVATE = [
  "🎄 <b>Kanikul boshlandi!</b>\n\n21-dekabrdan 17-yanvargacha dars yo'q — shu kunlarda dars eslatmalarini yubormayman, 18-yanvarda yana ish boshlayman.\n\nO'rniga ba'zan yengil gap-hazil yozib turaman 🙂 Xohlamasangiz, pastdagi tugma bilan o'chirib qo'yishingiz mumkin.",
  "🎄 <b>Начались каникулы!</b>\n\nС 21 декабря по 17 января занятий нет — напоминаний о парах не будет, а 18 января я снова в деле.\n\nА пока иногда буду присылать лёгкие шутки и тёплые слова 🙂 Если не хотите, выключите кнопкой ниже.",
  "🎄 <b>Winter break has started!</b>\n\nNo classes from 21 December to 17 January, so no class reminders — I'm back on 18 January.\n\nUntil then I'll send a light joke or a warm word now and then 🙂 If you'd rather not, switch it off with the button below.",
];
// ---- day 27: the night before the classes
const LAST_GROUP = [
  "🔔 Ertaga darslar boshlanadi! Jadval tayyor, bugun erta uxlang — ertaga dars oldidan har gal 11 daqiqa oldin eslatib turaman. Yaxshi semestr! 🚀",
  "🔔 Завтра начинаются занятия! Расписание готово, сегодня ложитесь пораньше — перед каждой парой, как обычно, напомню за 11 минут. Хорошего семестра! 🚀",
  "🔔 Classes start tomorrow! The timetable is ready, so go to bed early tonight — I'll remind you 11 minutes before every class as usual. Have a great term! 🚀",
];
const LAST_PRIVATE = LAST_GROUP;

// ---- groups: one topic a day (days 1…26)
const GROUP = [
  ['☕ Kanikulning birinchi kuni! Qani, kim nima qilayapti? Ertalab soat nechada turdingiz?', '☕ Первый день каникул! Ну-ка, кто чем занят? Во сколько сегодня встали?', '☕ First day of the break! So, what is everyone up to? What time did you wake up?'],
  ["🏠 Qaysi viloyat yoki shaharda dam olayapsiz? Yozib ko'ring — guruh xaritasini tuzamiz!", '🏠 В каком городе или области отдыхаете? Пишите — составим карту группы!', "🏠 Which city or region are you resting in? Write it down — let's draw the group's map!"],
  ["✈️ Kanikulga uyga bordingizmi yoki Toshkentda qoldingizmi? Nima yaxshi, nima yoqmadi?", '✈️ Поехали домой на каникулы или остались в Ташкенте? Что понравилось, что нет?', '✈️ Did you go home for the break or stay in Tashkent? What is good, what is not?'],
  ["😴 Kanikul chotkimi? 1 dan 10 gacha baholang: qanchalik dam olayapsiz?", '😴 Каникулы — класс? Оцените от 1 до 10: насколько вы отдыхаете?', '😴 Is the break awesome? Rate from 1 to 10: how well are you resting?'],
  ["🍽 Bugun nima yedingiz? Eng mazali taom — onangiz yoki buvingiz pishirganmi? Yozing, ishtaha ochilsin 😋", '🍽 Что сегодня ели? Самое вкусное — то, что приготовила мама или бабушка? Пишите, разыграем аппетит 😋', '🍽 What did you eat today? The tastiest food is the one mom or grandma cooked, right? Tell us 😋'],
  ["🎬 Kanikulda qaysi film yoki serialni ko'rdingiz? Tavsiya qiling — guruhga yangi ro'yxat bo'lsin!", '🎬 Какой фильм или сериал смотрели на каникулах? Посоветуйте — составим список для группы!', '🎬 Which film or series did you watch on the break? Recommend one — let the group have a new list!'],
  ["📚 Yakuniy nazoratlar yaqinlashyapti. Kim tayyorgarlikni boshladi, kim hali \"ertaga boshlayman\" deyapti? 😄", '📚 Итоговые не за горами. Кто уже начал готовиться, а кто всё ещё «начну завтра»? 😄', '📚 Finals are coming. Who has started preparing, and who is still saying "I\'ll start tomorrow"? 😄'],
  ["🧠 Yakuniydan oldin eng qiyin mavzu qaysi? Kim biladi — yozib bering, bir-biringizga yordam bering!", '🧠 Какая тема перед итоговыми самая сложная? Кто разобрался — поделитесь, помогите друг другу!', '🧠 Which topic before the finals is the hardest? If you know it, share it and help each other!'],
  ["🎄 Yangi yilga 1 kun qoldi! Qanday kutib olmoqchisiz? Reja bormi?", '🎄 До Нового года остался 1 день! Как будете встречать? Есть планы?', '🎄 One day to New Year! How will you celebrate it? Any plans?'],
  ["🎆 Bugun yilning oxirgi kuni! Bu yilning eng yaxshi voqeasi nima edi? Va yangi yilga bitta niyat yozing.", '🎆 Сегодня последний день года! Что было лучшим событием этого года? И напишите одно желание на новый год.', '🎆 Today is the last day of the year! What was the best thing that happened this year? And write one wish for the new one.'],
  ["🎉 Yangi yil bilan! Kim soat 00:00 da nima qildi? Yangi yilning birinchi qarori nima?", '🎉 С Новым годом! Кто что делал ровно в 00:00? Какое первое решение нового года?', '🎉 Happy New Year! What did you do at exactly 00:00? What is your first resolution of the year?'],
  ["🍊 Yangi yil dasturxonida nima eng ko'p yeyildi? Mandarin hisobini yuriting! 😄", '🍊 Что чаще всего съели за новогодним столом? Ведите счёт мандаринам! 😄', '🍊 What was eaten most at the New Year table? Keep count of the tangerines! 😄'],
  ["🥶 Sizda havo qanday? Sovuqmi, qor yog'dimi? Eng issiq kiyim kimda?", '🥶 Какая у вас погода? Холодно, выпал снег? У кого самая тёплая одежда?', '🥶 What is the weather like where you are? Cold, any snow? Who has the warmest clothes?'],
  ["📱 Telefoningizdagi ekran vaqti necha soat? Kimda eng ko'p? G'olibni aniqlaymiz 😅", '📱 Сколько часов экранного времени у вас в телефоне? У кого больше всех? Определим победителя 😅', '📱 How many hours of screen time does your phone show? Who has the most? Let us find the winner 😅'],
  ["🌱 Kanikulda yangi narsa o'rgandingizmi (ovqat pishirish, til, sport)? Bo'lishing!", '🌱 Научились чему-то новому на каникулах (готовка, язык, спорт)? Делитесь!', '🌱 Did you learn something new on the break (cooking, a language, a sport)? Share it!'],
  ["🗣 Qaysi fan yoki mashg'ulotni sog'indingiz? (Rost-rost!) Yoki umuman sog'inmadingizmi? 😄", '🗣 По какому предмету или занятию вы скучаете? (Честно-честно!) Или вообще не скучаете? 😄', '🗣 Which subject or class do you miss? (Really!) Or do you not miss any? 😄'],
  ["💤 Kanikuldagi eng uzoq uyqungiz necha soat bo'ldi? Rekord kimda?", '💤 Сколько часов длился ваш самый долгий сон на каникулах? У кого рекорд?', '💤 How many hours was your longest sleep on the break? Who holds the record?'],
  ["📖 Yakuniy uchun reja: bugun nechta mavzu qaytardingiz? Kim bilan birga tayyorlanasiz?", '📖 План к итоговым: сколько тем вы повторили сегодня? С кем будете готовиться вместе?', '📖 Plan for the finals: how many topics did you review today? Who will you study with?'],
  ["🎯 Kanikuldan keyin nimani o'zgartirmoqchisiz: erta turish, ko'proq o'qish, sport? Bitta maqsad yozing.", '🎯 Что хотите изменить после каникул: раньше вставать, больше учиться, заняться спортом? Напишите одну цель.', '🎯 What do you want to change after the break: wake up earlier, study more, do sports? Write one goal.'],
  ["🏞 Viloyatingiz yoki shahringizning eng ko'rkam joyi qayerda? Guruhga tavsiya qiling!", '🏞 Какое самое красивое место в вашем городе или области? Посоветуйте группе!', '🏞 What is the most beautiful place in your city or region? Recommend it to the group!'],
  ["👥 Guruhdan kimni eng ko'p sog'indingiz? Ismini yozib, bir iliq gap ayting 💛", '👥 По кому из группы вы скучаете больше всего? Напишите имя и тёплое слово 💛', '👥 Who in the group do you miss most? Write their name and a warm word 💛'],
  ["⏰ Kanikul tugashiga 5 kun qoldi. Uyqu tartibini qaytardingizmi yoki hali tungi rejimdami?", '⏰ До конца каникул 5 дней. Вернули режим сна или ещё в ночном режиме?', '⏰ Five days left of the break. Is your sleep schedule back, or are you still on night mode?'],
  ["🎶 Bugun qaysi qo'shiq kayfiyatingizni belgilaydi? Guruhga bitta qo'shiq nomini tashlang 🎧", '🎶 Какая песня сегодня задаёт ваше настроение? Бросьте в группу название одной песни 🎧', '🎶 Which song sets your mood today? Drop one song title into the group 🎧'],
  ["🇺🇿 Bugun Vatan himoyachilari kuni! Ota, aka-uka va yaqinlaringizni tabriklang — qanday gap aytdingiz?", '🇺🇿 Сегодня День защитников Родины! Поздравьте отца, братьев и близких — что вы им сказали?', "🇺🇿 Today is Defenders of the Homeland Day! Congratulate your father, brothers and loved ones — what did you tell them?"],
  ["🧳 Universitetga qaytish rejangiz bormi? Qachon va nima bilan yo'lga chiqasiz?", '🧳 Есть план возвращения в университет? Когда и на чём поедете?', '🧳 Do you have a plan to return to university? When and how will you travel?'],
  ["📅 Dars 18-yanvardan! Qaysi darsga birinchi borishdan quvonasiz yoki qo'rqasiz? 😄", '📅 Занятия с 18 января! К какому занятию идти первым вы рады или боитесь? 😄', '📅 Classes start on 18 January! Which class are you happiest or most afraid to go to first? 😄'],
];

// ---- everybody else (private chats): a light line a day (days 1…26)
const PERSONAL = [
  ["😴 Kanikulning birinchi ertalabi. Budilnik bugun: «Dam oling, men ham dam olaman.»", '😴 Первое утро каникул. Будильник сегодня говорит: «Отдыхай, я тоже отдыхаю».', '😴 First morning of the break. The alarm today says: "Rest, I\'m resting too."'],
  ["☕ Kanikul qoidasi №1: choy sovib qolsa ham, hech kim sizni ayblamaydi.", '☕ Правило каникул №1: даже если чай остыл, никто вас не осудит.', "☕ Break rule #1: even if your tea goes cold, nobody will blame you."],
  ["📅 Kanikulda hafta kunlari yo'qoladi. Bugun nima kun? Kim biladi?! 😄", '📅 На каникулах дни недели исчезают. Какой сегодня день? Кто знает?! 😄', '📅 On a break the weekdays disappear. What day is it today? Anyone know?! 😄'],
  ["🍰 Muzlatgich bugun ham sizga sodiq. Xizmatiga rahmat deng 😋", '🍰 Холодильник и сегодня вам верен. Скажите ему спасибо за службу 😋', '🍰 The fridge is loyal to you again today. Say thanks for its service 😋'],
  ["📚 Konspektlar javonda sizni kutyapti. Xavotir olmang, ular sabrli 🙂", '📚 Конспекты ждут вас на полке. Не переживайте, они терпеливые 🙂', '📚 Your notes are waiting on the shelf. Do not worry, they are patient 🙂'],
  ["🎬 «Bitta qism ko'raman-da» — kanikulning eng katta yolg'oni 😄 Nechta qism bo'ldi?", '🎬 «Посмотрю одну серию» — главная ложь каникул 😄 Сколько серий получилось?', '🎬 "Just one episode" — the biggest lie of every break 😄 How many episodes was it?'],
  ["🚶 Bugun 10 daqiqa sayr qiling, miyangiz ham dam olsin. Kanikul — o'zingizga vaqt.", '🚶 Прогуляйтесь сегодня 10 минут — пусть и мозг отдохнёт. Каникулы — время для себя.', '🚶 Take a 10-minute walk today so your brain can rest too. A break is time for yourself.'],
  ["💡 Maslahat: yakuniydan oldin eng qiyin 3 ta mavzuni yozib qo'ying. Qolgani oson ko'rinadi.", '💡 Совет: перед итоговыми выпишите 3 самые трудные темы. Остальное покажется проще.', '💡 Tip: before the finals write down the 3 hardest topics. The rest will look easier.'],
  ["🎄 Yangi yilga 1 kun! Mandarin ✔️ salom ✔️ niyat ✔️ — qaysi biri yetishmayapti?", '🎄 До Нового года 1 день! Мандарины ✔️ настроение ✔️ желание ✔️ — чего не хватает?', '🎄 One day to New Year! Tangerines ✔️ mood ✔️ wish ✔️ — which one is missing?'],
  ["🎆 Bu yil o'qiganingiz, o'rganganingiz va chidaganingiz uchun o'zingizga rahmat deng. Siz yaxshi ish qildingiz!", '🎆 Скажите себе спасибо за то, что учились, узнавали новое и терпели в этом году. Вы молодец!', '🎆 Thank yourself for studying, learning and hanging in there this year. You did well!'],
  ["🎉 Yangi yil bilan! Bu yil ham jadval sizdan oldin turadi — biz tayyormiz 😄", '🎉 С Новым годом! В этом году расписание тоже встаёт раньше вас — мы готовы 😄', '🎉 Happy New Year! This year the timetable will again wake up before you — we are ready 😄'],
  ["🍊 Dasturxondan qolgan mandarinlar sizni hech kim hukm qilmaydi 😄 Yeyavering.", '🍊 Оставшиеся со стола мандарины вас не осудят 😄 Ешьте на здоровье.', '🍊 The tangerines left from the table will not judge you 😄 Enjoy them.'],
  ["🥶 Tashqarida sovuq, ichkarida choy — mukammal kanikul retsepti.", '🥶 На улице холодно, дома чай — идеальный рецепт каникул.', '🥶 Cold outside, tea inside — the perfect break recipe.'],
  ["📱 Telefoningiz: «Ekran vaqti 7 soat». Siz: «Bu fon uchun-ku». 😅", '📱 Телефон: «Экранное время 7 часов». Вы: «Это же для фона». 😅', '📱 Your phone: "Screen time 7 hours." You: "That was for the background." 😅'],
  ["🌱 Yangi narsa o'rganish uchun eng yaxshi vaqt — hozir. Bugun 10 daqiqa qilib ko'ring.", '🌱 Лучшее время научиться чему-то новому — сейчас. Попробуйте сегодня 10 минут.', '🌱 The best time to learn something new is now. Try 10 minutes today.'],
  ["🧠 Miyangiz ham dam oladi. Bugun hech narsa qilmaslik — ham ish hisoblanadi.", '🧠 Мозгу тоже нужен отдых. Сегодня ничего не делать — тоже работа.', '🧠 Your brain rests too. Doing nothing today counts as work as well.'],
  ["💤 Uyquni qaytarib berayotganingiz uchun tanangiz rahmat aytadi 🙂", '💤 Организм благодарит вас за возвращённый сон 🙂', '💤 Your body says thanks for giving the sleep back 🙂'],
  ["📖 Bugun bitta mavzuni qaytaring. Bitta! Ko'p emas — lekin har kuni. Imtihon shunday yutiladi.", '📖 Повторите сегодня одну тему. Одну! Немного, но каждый день. Так выигрывают экзамены.', '📖 Review one topic today. Just one! Not much, but every day. That is how exams are won.'],
  ["🎯 Kichik maqsad: ertaga bugundagidan 10 daqiqa erta turing. Boshqa hech narsa kerak emas 😉", '🎯 Маленькая цель: завтра встать на 10 минут раньше, чем сегодня. Больше ничего не нужно 😉', '🎯 A small goal: wake up 10 minutes earlier tomorrow than today. Nothing else needed 😉'],
  ["🏞 Bugun biror yaqin odamga qo'ng'iroq qiling. Bir daqiqalik gap ham kun yaxshilaydi.", '🏞 Позвоните сегодня близкому человеку. Даже минутный разговор улучшает день.', '🏞 Call someone close to you today. Even a one-minute chat improves the day.'],
  ["👥 Kimdir sizni sog'ingan bo'lsa kerak. Birinchi bo'lib yozing 💛", '👥 Кто-то наверняка по вам скучает. Напишите первым 💛', '👥 Someone is surely missing you. Be the first to write 💛'],
  ["⏰ Kanikul tugashiga 5 kun. Uyqu tartibini asta-sekin qaytarishni boshlang.", '⏰ До конца каникул 5 дней. Начните постепенно возвращать режим сна.', '⏰ Five days of the break left. Start bringing your sleep schedule back little by little.'],
  ["🎧 Bugun yoqimli bitta qo'shiq eshiting — kayfiyat o'zi ko'tariladi.", '🎧 Послушайте сегодня одну приятную песню — настроение поднимется само.', '🎧 Listen to one lovely song today — your mood will lift by itself.'],
  ["🇺🇿 Bugun Vatan himoyachilari kuni. Yaqinlaringizga iliq so'z aytishni unutmang!", '🇺🇿 Сегодня День защитников Родины. Не забудьте сказать близким тёплое слово!', '🇺🇿 Today is Defenders of the Homeland Day. Do not forget a warm word for your loved ones!'],
  ["🧳 Sumka tayyormi? Charger, daftar, qalam — va yaxshi kayfiyat. Hammasi yetarli 😉", '🧳 Сумка собрана? Зарядка, тетрадь, ручка — и хорошее настроение. Этого достаточно 😉', '🧳 Bag packed? Charger, notebook, pen — and a good mood. That is enough 😉'],
  ["📅 Yangi semestr yaqin. Bir nafas oling — siz bunga tayyorsiz, biz ham 🚀", '📅 Новый семестр уже близко. Вдохните глубже — вы готовы, и мы тоже 🚀', '📅 The new term is near. Take a breath — you are ready, and so are we 🚀'],
];

if (GROUP.length !== HOLIDAY_DAYS - 2 || PERSONAL.length !== HOLIDAY_DAYS - 2) throw new Error('holiday: lists must have one entry for each of days 1…26');

const BTN = {
  uz: { off: "🔕 Kanikul gaplarini o'chirish", on: "✅ O'chirildi · qayta yoqish" },
  ru: { off: '🔕 Отключить каникулярные сообщения', on: '✅ Отключено · включить снова' },
  en: { off: '🔕 Turn off break messages', on: '✅ Turned off · turn back on' },
};
/** The button under every break message: hol:off / hol:on. */
export const holidayKeyboard = (lang, off = false) => ({ inline_keyboard: [[{ text: off ? BTN[L(lang)].on : BTN[L(lang)].off, callback_data: off ? 'hol:on' : 'hol:off' }]] });

/**
 * The text for day 'idx' (0…27). group = a group chat, else a private chat. Day 0 = the announcement, day 27 = "classes tomorrow".
 */
export function holidayText(idx, lang, group) {
  if (idx === 0) return pick(group ? ANNOUNCE_GROUP : ANNOUNCE_PRIVATE, lang);
  if (idx === HOLIDAY_DAYS - 1) return pick(group ? LAST_GROUP : LAST_PRIVATE, lang);
  const e = (group ? GROUP : PERSONAL)[idx - 1];
  return e ? pick(e, lang) : null;
}
/** Minutes after midnight (Tashkent) a day's message goes out: the announcement for everybody at 09:00, then private 10:00 / groups 18:00. */
export const holidayAt = (idx, group) => (idx === 0 ? 9 * 60 : group ? 18 * 60 : 10 * 60);
/** Teachers (private chats) get the announcement and the last-day line only — the daily lines are written for students. */
export const holidayForTeacher = (idx) => idx === 0 || idx === HOLIDAY_DAYS - 1;
export const holidayLists = { GROUP, PERSONAL, ANNOUNCE_GROUP, ANNOUNCE_PRIVATE, LAST_GROUP };
