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

// ---- the announcement: sent once, on ANNOUNCE_DAY (the Sunday evening before the break), to every group and every private chat
export const ANNOUNCE_DAY = '2026-12-20';
const ANNOUNCE_GROUP = [
  "🎄❄️ <b>KANIKUL BOSHLANDI!</b>\n\n📣 Rasmiy e'lon: bugundan 17-yanvargacha dars ham yo'q, jadval ham yo'q, eslatma ham yo'q.\n\n🤝 Kelishuv shunday:\n• Siz meni bezovta qilmaysiz — men sizni bezovta qilmayman\n• Jadval so'rasangiz, «Dam oling!» deb javob beraman 😴\n• Har kuni guruhga bitta qiziq fakt yoki hazil tashlayman, oxirida savol bilan — bahslashib turing 😄\n\n18-yanvardan hammasi avvalgidek: jadval ham, eslatmalar ham qaytadi.\nYaxshi dam oling! 🛌🍊",
  "🎄❄️ <b>КАНИКУЛЫ НАЧАЛИСЬ!</b>\n\n📣 Официальное объявление: с сегодняшнего дня и до 17 января нет ни пар, ни расписания, ни напоминаний.\n\n🤝 Договор такой:\n• Вы меня не беспокоите — я вас не беспокою\n• Спросите расписание — отвечу «Отдыхайте!» 😴\n• Каждый день буду бросать в группу интересный факт или шутку с вопросом в конце — спорьте на здоровье 😄\n\nС 18 января всё как раньше: и расписание, и напоминания вернутся.\nХорошего отдыха! 🛌🍊",
  "🎄❄️ <b>THE BREAK HAS STARTED!</b>\n\n📣 Official announcement: from today until 17 January there are no classes, no timetable and no reminders.\n\n🤝 The deal:\n• You don't bother me — I don't bother you\n• Ask for the timetable and I'll reply \"Go and rest!\" 😴\n• Every day I'll drop a fun fact or a joke into the group with a question at the end — argue away 😄\n\nFrom 18 January everything is back: the timetable and the reminders.\nEnjoy your rest! 🛌🍊",
];
const ANNOUNCE_PRIVATE = [
  "🎄❄️ <b>KANIKUL BOSHLANDI!</b>\n\n📣 Bugundan 17-yanvargacha dars yo'q — shuning uchun jadval ham, eslatma ham yo'q.\n\n🤝 Kelishuv: siz meni bezovta qilmang, men ham sizni bezovta qilmayman. Jadval so'rasangiz — «Dam oling!» deb javob beraman 😴\n\nFaqat ba'zan yengil hazil yoki iliq gap yuborib turaman 🙂 Xohlamasangiz, pastdagi tugma bilan o'chirib qo'yishingiz mumkin.\n\n18-yanvardan hammasi qaytadi. Yaxshi dam oling! 🛌🍊",
  "🎄❄️ <b>КАНИКУЛЫ НАЧАЛИСЬ!</b>\n\n📣 С сегодняшнего дня и до 17 января пар нет — значит, нет ни расписания, ни напоминаний.\n\n🤝 Договор: вы меня не беспокоите, и я вас не беспокою. Спросите расписание — отвечу «Отдыхайте!» 😴\n\nИногда буду присылать лёгкую шутку или тёплое слово 🙂 Если не хотите — выключите кнопкой ниже.\n\nС 18 января всё вернётся. Хорошего отдыха! 🛌🍊",
  "🎄❄️ <b>THE BREAK HAS STARTED!</b>\n\n📣 From today until 17 January there are no classes — so no timetable and no reminders.\n\n🤝 The deal: you don't bother me, and I won't bother you. Ask for the timetable and I'll say \"Go and rest!\" 😴\n\nNow and then I'll send a light joke or a warm word 🙂 If you'd rather not, switch it off with the button below.\n\nEverything is back from 18 January. Enjoy your rest! 🛌🍊",
];
// ---- 21 December, 09:00: the "everybody was resting in this city, except this one person" trend
const TREND_GROUP = [
  "🤫 Bu shaharda hamma dam olardi...\nbitta bu odamdan tashqari 👀\n\nHus hus hus... 🤫\nHus hus hus...\n\nDam olingeeeeee! 😴🛌\n\n❓ Guruhda kim hali ham dam olmay, kitob ochib o'tiribdi? Tan oling 😄",
  "🤫 В этом городе все отдыхали...\nкроме одного человека 👀\n\nТссс, тссс, тссс... 🤫\nТссс, тссс, тссс...\n\nОтдыхайтеееее! 😴🛌\n\n❓ Кто в группе до сих пор не отдыхает, а сидит с книжкой? Признавайтесь 😄",
  "🤫 Everyone in this city was resting...\nexcept this one person 👀\n\nShh shh shh... 🤫\nShh shh shh...\n\nGo and resttttt! 😴🛌\n\n❓ Who in the group is still not resting and sitting with a book? Confess 😄",
];
const TREND_PRIVATE = [
  "🤫 Bu shaharda hamma dam olardi...\nbitta bu odamdan tashqari 👀\n\nHus hus hus... 🤫\nHus hus hus...\n\nDam olingeeeeee! 😴🛌",
  "🤫 В этом городе все отдыхали...\nкроме одного человека 👀\n\nТссс, тссс, тссс... 🤫\nТссс, тссс, тссс...\n\nОтдыхайтеееее! 😴🛌",
  "🤫 Everyone in this city was resting...\nexcept this one person 👀\n\nShh shh shh... 🤫\nShh shh shh...\n\nGo and resttttt! 😴🛌",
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
  ["☕ Kanikulning birinchi kuni! Ma'lumot: odam miyasi tana og'irligining atigi 2% ini tashkil qiladi, lekin energiyaning taxminan 20% ini sarflaydi. Demak, kanikulda miyaga ham dam kerak 😄\n\n❓ Qani, kim nima qilayapti? Ertalab soat nechada turdingiz?", "☕ Первый день каникул! Факт: мозг — это около 2% массы тела, но он тратит примерно 20% энергии. Так что на каникулах мозгу тоже нужен отдых 😄\n\n❓ Ну-ка, кто чем занят? Во сколько сегодня встали?", "☕ First day of the break! Fact: the brain is about 2% of your body weight but burns roughly 20% of your energy. So it deserves a rest too 😄\n\n❓ So, what is everyone up to? What time did you wake up?"],
  ["🍯 Qiziq fakt: asal deyarli buzilmaydi — Misr qabrlaridan 3000 yillik asal topilgan va u hali ham yeyishga yaroqli bo'lgan.\n\n❓ Kanikulda sizning \"hech qachon buzilmaydigan\" sevimli taomingiz nima?", "🍯 Интересный факт: мёд почти не портится — в египетских гробницах находили мёд возрастом около 3000 лет, и он оставался съедобным.\n\n❓ А какое у вас любимое блюдо на каникулах, которое «никогда не портится»?", "🍯 Fun fact: honey almost never spoils — 3,000-year-old honey has been found in Egyptian tombs and it was still edible.\n\n❓ What is your favourite break-time food that never goes bad?"],
  ["🚇 Qiziq fakt: Toshkent metrosi 1977-yilda ochilgan — Markaziy Osiyodagi birinchi metro.\n\n❓ Kanikulda eng uzoq yo'lni qayerga bosdingiz yoki qayerga borishni xohlaysiz?", "🚇 Интересный факт: ташкентское метро открылось в 1977 году — оно первое в Центральной Азии.\n\n❓ Куда вы ездили на каникулах дальше всего или куда хотели бы поехать?", "🚇 Fun fact: the Tashkent metro opened in 1977 and was the first in Central Asia.\n\n❓ Where is the farthest you have travelled on this break, or want to travel?"],
  ["😄 Hazil: kanikulning 1-haftasi: «Dam olaman». 2-haftasi: «Yakuniyga ulgurarman». 3-haftasi: «Qani edi yana 1 hafta…» 😅\n\n❓ Hozir siz qaysi haftadasiz va qaysi gap sizniki?", "😄 Шутка: 1-я неделя каникул: «Отдыхаю». 2-я: «Успею к сессии». 3-я: «Ещё бы недельку…» 😅\n\n❓ Вы сейчас на какой неделе и какая фраза ваша?", "😄 Joke: break week 1: \"I'm resting.\" Week 2: \"I'll make it before finals.\" Week 3: \"If only one more week…\" 😅\n\n❓ Which week are you on, and which line is yours?"],
  ["🐙 Qiziq fakt: ahtapotning uchta yuragi bor. Ikkitasi qonni gillalarga, bittasi butun tanaga haydaydi.\n\n❓ Siz kanikulda bir vaqtda nechta ishni qilasiz — ahtapotdek 3 tadanmi, yoki bittadanmi?", "🐙 Интересный факт: у осьминога три сердца: два гонят кровь к жабрам, одно — по всему телу.\n\n❓ А вы на каникулах делаете одновременно сколько дел — три, как осьминог, или одно?", "🐙 Fun fact: an octopus has three hearts — two pump blood to the gills and one to the rest of the body.\n\n❓ How many things do you do at once on the break — three like an octopus, or just one?"],
  ["💬 Qiziq fakt: birinchi SMS 1992-yil 3-dekabrda yuborilgan va unda «Merry Christmas» deb yozilgan edi.\n\n❓ Sizning eng esda qolgan xabaringiz (SMS yoki chat) qaysi edi?", "💬 Интересный факт: первое SMS отправили 3 декабря 1992 года, и в нём было написано «Merry Christmas».\n\n❓ Какое сообщение (SMS или чат) вам запомнилось больше всего?", "💬 Fun fact: the first SMS was sent on 3 December 1992 and said \"Merry Christmas\".\n\n❓ Which message (SMS or chat) do you remember best?"],
  ["📚 Qiziq fakt: \"algoritm\" so'zi buyuk bobomiz al-Xorazmiyning ismidan kelib chiqqan.\n\n❓ Kim yakuniyga tayyorgarlikni boshladi, kim hali \"ertaga boshlayman\" deyapti? 😄", "📚 Интересный факт: слово «алгоритм» произошло от имени нашего великого соотечественника аль-Хорезми.\n\n❓ Кто уже начал готовиться к итоговым, а кто всё ещё «начну завтра»? 😄", "📚 Fun fact: the word \"algorithm\" comes from the name of our great countryman al-Khwarizmi.\n\n❓ Who has started preparing for the finals, and who is still saying \"I'll start tomorrow\"? 😄"],
  ["🧠 Maslahat va fakt: biz o'rganganimizning katta qismini birinchi kunlardayoq unutamiz, shuning uchun qisqa va tez-tez takrorlash eng yaxshi ishlaydi.\n\n❓ Yakuniydan oldin sizga eng qiyin ko'ringan mavzu qaysi? Kim biladi — yordam bering!", "🧠 Совет и факт: большую часть выученного мы забываем в первые дни, поэтому короткие и частые повторения работают лучше всего.\n\n❓ Какая тема перед итоговыми кажется вам самой сложной? Кто разобрался — помогите!", "🧠 Tip and fact: we forget most of what we learn within the first days, so short, frequent review works best.\n\n❓ Which topic before the finals looks hardest to you? If you know it — help out!"],
  ["🎄 Qiziq fakt: yangi yilni 1-yanvarda nishonlash an'anasini mil. av. 46-yilda Yuliy Tsezar joriy qilgan.\n\n❓ Yangi yilga 1 kun qoldi! Qanday kutib olmoqchisiz, reja bormi?", "🎄 Интересный факт: традицию встречать Новый год 1 января ввёл Юлий Цезарь в 46 году до н. э.\n\n❓ До Нового года остался 1 день! Как будете встречать, есть планы?", "🎄 Fun fact: celebrating New Year on 1 January was introduced by Julius Caesar in 46 BC.\n\n❓ One day to New Year! How will you celebrate it — any plans?"],
  ["🎆 Bugun yilning oxirgi kuni! Qiziq fakt: har bir qor parchasi olti burchakli simmetriyaga ega, lekin ikkita bir xili deyarli yo'q.\n\n❓ Bu yilning eng yaxshi voqeasi nima bo'ldi? Va yangi yilga bitta niyat yozing.", "🎆 Сегодня последний день года! Интересный факт: у каждой снежинки шестиугольная симметрия, но двух одинаковых почти не бывает.\n\n❓ Что было лучшим событием этого года? И напишите одно желание на новый год.", "🎆 Today is the last day of the year! Fun fact: every snowflake has six-fold symmetry, but two identical ones are almost never found.\n\n❓ What was the best thing that happened this year? And write one wish for the new one."],
  ["🎉 Yangi yil bilan! Qiziq fakt: Venerada bir kun (o'z o'qi atrofida aylanish) uning bir yilidan ham uzoqroq davom etadi.\n\n❓ Kim soat 00:00 da nima qildi? Yangi yilning birinchi qarori nima?", "🎉 С Новым годом! Интересный факт: на Венере сутки (оборот вокруг оси) длятся дольше, чем её год.\n\n❓ Кто что делал ровно в 00:00? Какое первое решение нового года?", "🎉 Happy New Year! Fun fact: on Venus one day (a spin around its axis) lasts longer than its year.\n\n❓ What did you do at exactly 00:00? What is your first resolution of the year?"],
  ["🍊 Hazil: mandarin — yangi yilning eng halol valyutasi: qancha ko'p yesangiz, shuncha boy bo'lasiz 😄\n\n❓ Dasturxonda nima eng ko'p yeyildi? Mandarin hisobini yuriting!", "🍊 Шутка: мандарины — самая честная валюта Нового года: чем больше съел, тем богаче 😄\n\n❓ Что чаще всего съели за новогодним столом? Ведите счёт мандаринам!", "🍊 Joke: tangerines are the most honest New Year currency — the more you eat, the richer you are 😄\n\n❓ What was eaten most at the New Year table? Keep count of the tangerines!"],
  ["🥶 Qiziq fakt: Yerdagi eng past harorat Antarktidada qayd etilgan — −89,2 °C (1983-yil).\n\n❓ Sizda bugun havo necha daraja? Eng issiq kiyim kimda?", "🥶 Интересный факт: самая низкая температура на Земле была зафиксирована в Антарктиде — −89,2 °C (1983 год).\n\n❓ Сколько градусов у вас сегодня? У кого самая тёплая одежда?", "🥶 Fun fact: the lowest temperature ever recorded on Earth was in Antarctica — −89.2 °C (1983).\n\n❓ How many degrees is it where you are today? Who has the warmest clothes?"],
  ["📱 Hazil: telefon ekran vaqtini ko'rsatganda: «Haftalik o'rtacha: 7 soat». Siz: «Bu xato bo'lsa kerak» 😅\n\n❓ Sizning ekran vaqtingiz necha soat? G'olibni aniqlaymiz!", "📱 Шутка: телефон показывает экранное время: «В среднем 7 часов в день». Вы: «Наверное, ошибка» 😅\n\n❓ Сколько часов у вас экранного времени? Определим победителя!", "📱 Joke: your phone shows screen time: \"Daily average: 7 hours.\" You: \"Must be a mistake\" 😅\n\n❓ How many hours is your screen time? Let's find the winner!"],
  ["🌙 Qiziq fakt: Oy Yerdan har yili taxminan 3,8 sm uzoqlashib bormoqda.\n\n❓ Kanikulda yangi narsa o'rgandingizmi (ovqat, til, sport)? Bo'lishing!", "🌙 Интересный факт: Луна удаляется от Земли примерно на 3,8 см в год.\n\n❓ Научились чему-то новому на каникулах (готовка, язык, спорт)? Делитесь!", "🌙 Fun fact: the Moon is moving away from Earth by about 3.8 cm every year.\n\n❓ Did you learn something new on the break (cooking, a language, sport)? Share it!"],
  ["🧮 Qiziq fakt: nol raqamini hisob-kitobga joriy qilishda Hindiston olimlari, uni dunyoga yoyishda esa al-Xorazmiy asarlari katta rol o'ynagan.\n\n❓ Qaysi fanni sog'indingiz? (Rost-rost!) Yoki umuman sog'inmadingizmi? 😄", "🧮 Интересный факт: в распространении цифры ноль большую роль сыграли индийские учёные, а в её приходе в мир — труды аль-Хорезми.\n\n❓ По какому предмету вы скучаете? (Честно-честно!) Или вообще не скучаете? 😄", "🧮 Fun fact: Indian scholars introduced zero as a number, and al-Khwarizmi's works helped spread it to the world.\n\n❓ Which subject do you miss? (Really!) Or do you not miss any? 😄"],
  ["💤 Qiziq fakt: 1964-yilda talaba Rendi Gardner 11 kun (264 soat) uxlamay turib rekord o'rnatgan. Sizga bunday rekord kerakmas 😄\n\n❓ Kanikuldagi eng uzoq uyqungiz necha soat bo'ldi? Rekord kimda?", "💤 Интересный факт: в 1964 году школьник Рэнди Гарднер не спал 11 суток (264 часа) и установил рекорд. Вам такой рекорд не нужен 😄\n\n❓ Сколько часов длился ваш самый долгий сон на каникулах? У кого рекорд?", "💤 Fun fact: in 1964 a student, Randy Gardner, stayed awake for 11 days (264 hours) as a record. You do not need that record 😄\n\n❓ How many hours was your longest sleep on the break? Who holds the record?"],
  ["📖 Maslahat: har kuni 1 ta mavzuni 20 daqiqa takrorlash, oxirgi kuni 10 soat o'qishdan ko'ra yaxshiroq ishlaydi.\n\n❓ Yakuniy uchun bugun nechta mavzu qaytardingiz? Kim bilan birga tayyorlanasiz?", "📖 Совет: повторять одну тему по 20 минут каждый день эффективнее, чем 10 часов в последний день.\n\n❓ Сколько тем вы повторили сегодня? С кем будете готовиться вместе?", "📖 Tip: reviewing one topic for 20 minutes every day works better than 10 hours on the last day.\n\n❓ How many topics did you review today? Who will you study with?"],
  ["🎯 Qiziq fakt: yangi odat shakllanishi o'rtacha 66 kun davom etar ekan (ba'zilarda 18, ba'zilarda 250 kungacha).\n\n❓ Kanikuldan keyin nimani o'zgartirmoqchisiz: erta turish, ko'proq o'qish, sport? Bitta maqsad yozing.", "🎯 Интересный факт: на формирование новой привычки в среднем уходит около 66 дней (от 18 до 250 у разных людей).\n\n❓ Что хотите изменить после каникул: раньше вставать, больше учиться, заняться спортом? Напишите одну цель.", "🎯 Fun fact: forming a new habit takes about 66 days on average (from 18 to 250 for different people).\n\n❓ What do you want to change after the break: wake up earlier, study more, do sports? Write one goal."],
  ["🏞 Qiziq fakt: Xivadagi Ichan-Qal'a 1990-yilda O'zbekistondan YuNESKO Butunjahon merosi ro'yxatiga kirgan birinchi obyekt bo'lgan.\n\n❓ Sizning viloyat yoki shahringizning eng ko'rkam joyi qayerda? Guruhga tavsiya qiling!", "🏞 Интересный факт: Ичан-Кала в Хиве в 1990 году стала первым объектом Узбекистана в списке Всемирного наследия ЮНЕСКО.\n\n❓ Какое самое красивое место в вашем городе или области? Посоветуйте группе!", "🏞 Fun fact: Itchan Kala in Khiva became Uzbekistan's first UNESCO World Heritage Site in 1990.\n\n❓ What is the most beautiful place in your city or region? Recommend it to the group!"],
  ["🐬 Qiziq fakt: delfinlar bir-birini o'ziga xos hushtak ovozlari bilan \"ismi\" orqali chaqiradi.\n\n❓ Guruhdan kimni eng ko'p sog'indingiz? Ismini yozib, bir iliq gap ayting 💛", "🐬 Интересный факт: дельфины зовут друг друга по «именам» — у каждого свой особый свист.\n\n❓ По кому из группы вы скучаете больше всего? Напишите имя и тёплое слово 💛", "🐬 Fun fact: dolphins call each other by \"names\" — each one has its own signature whistle.\n\n❓ Who in the group do you miss most? Write their name and a warm word 💛"],
  ["⏰ Qiziq fakt: jirafalar kuniga atigi 2–5 soat uxlaydi. Kanikulning oxirgi haftasida bu sizga kerak bo'ladi 😅\n\n❓ Kanikul tugashiga 5 kun qoldi. Uyqu tartibini qaytardingizmi yoki hali tungi rejimdami?", "⏰ Интересный факт: жирафы спят всего 2–5 часов в сутки. В последнюю неделю каникул вам это пригодится 😅\n\n❓ До конца каникул 5 дней. Вернули режим сна или ещё в ночном режиме?", "⏰ Fun fact: giraffes sleep only 2–5 hours a day. You might need that in the last week of the break 😅\n\n❓ Five days left of the break. Is your sleep schedule back, or still on night mode?"],
  ["🎶 Qiziq fakt: sevimli qo'shiq eshitganda miya dopamin ajratadi — xuddi mazali taom yeyotgandagi kabi.\n\n❓ Bugun qaysi qo'shiq kayfiyatingizni belgilaydi? Guruhga bitta qo'shiq nomini tashlang 🎧", "🎶 Интересный факт: когда мы слушаем любимую песню, мозг выделяет дофамин — как при вкусной еде.\n\n❓ Какая песня сегодня задаёт ваше настроение? Бросьте в группу название одной песни 🎧", "🎶 Fun fact: when you hear a favourite song your brain releases dopamine — just like when eating something tasty.\n\n❓ Which song sets your mood today? Drop one song title into the group 🎧"],
  ["🇺🇿 Bugun Vatan himoyachilari kuni! O'zbekiston Qurolli Kuchlari 1992-yil 14-yanvarda tashkil etilgan.\n\n❓ Ota, aka-uka va yaqinlaringizni tabriklang — qanday iliq gap aytdingiz?", "🇺🇿 Сегодня День защитников Родины! Вооружённые силы Узбекистана были созданы 14 января 1992 года.\n\n❓ Поздравьте отца, братьев и близких — какие тёплые слова вы им сказали?", "🇺🇿 Today is Defenders of the Homeland Day! Uzbekistan's Armed Forces were founded on 14 January 1992.\n\n❓ Congratulate your father, brothers and loved ones — what warm words did you tell them?"],
  ["🚄 Qiziq fakt: Afrosiyob tezyurar poyezdi soatiga 250 km gacha tezlikda yuradi — Toshkentdan Samarqandga taxminan 2 soat 10 daqiqada yetadi.\n\n❓ Universitetga qaytish rejangiz bormi? Qachon va nima bilan yo'lga chiqasiz?", "🚄 Интересный факт: скоростной поезд «Афросиаб» развивает до 250 км/ч и доезжает от Ташкента до Самарканда примерно за 2 часа 10 минут.\n\n❓ Есть ли у вас план возвращения в университет? Когда и на чём поедете?", "🚄 Fun fact: the Afrosiyob high-speed train reaches up to 250 km/h and covers Tashkent–Samarkand in about 2 hours 10 minutes.\n\n❓ Do you have a plan to return to university? When and how will you travel?"],
  ["📅 Qiziq fakt: \"universitet\" so'zi lotincha universitas — \"jamoa, birlashma\" degan ma'noni anglatadi. Ya'ni siz jamoasiz 💛\n\n❓ Dars 18-yanvardan! Qaysi darsga birinchi borishdan quvonasiz yoki qo'rqasiz? 😄", "📅 Интересный факт: слово «университет» происходит от латинского universitas — «сообщество, объединение». То есть вы — команда 💛\n\n❓ Занятия с 18 января! К какому занятию идти первым вы рады или боитесь? 😄", "📅 Fun fact: the word \"university\" comes from the Latin universitas, meaning \"community\". So you are a team 💛\n\n❓ Classes start on 18 January! Which class are you happiest or most afraid to go to first? 😄"],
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
  if (idx === -1) return pick(group ? ANNOUNCE_GROUP : ANNOUNCE_PRIVATE, lang);
  if (idx === 0) return pick(group ? TREND_GROUP : TREND_PRIVATE, lang); // 21 December: the trend line (the announcement went out the evening before)
  if (idx === HOLIDAY_DAYS - 1) return pick(group ? LAST_GROUP : LAST_PRIVATE, lang);
  const e = (group ? GROUP : PERSONAL)[idx - 1];
  return e ? pick(e, lang) : null;
}
/** Minutes after midnight (Tashkent) a day's message goes out: the announcement for everybody at 09:00, then private 10:00 / groups 18:00. */
export const holidayAt = (idx, group) => (idx === -1 ? 0 : idx === 0 ? 9 * 60 : group ? 18 * 60 : 10 * 60);
/** Teachers (private chats) get the announcement and the last-day line only — the daily lines are written for students. */
export const holidayForTeacher = (idx) => idx === -1 || idx === 0 || idx === HOLIDAY_DAYS - 1;
export const holidayLists = { GROUP, PERSONAL, ANNOUNCE_GROUP, ANNOUNCE_PRIVATE, LAST_GROUP };

// ---- during the break the bot politely refuses to show timetables (until 13 January, so the first days of the new term can be checked)
export const REST_TO = '2027-01-13';
export const REST_FROM = '2026-12-20'; // the break already counts as started on Sunday evening: no classes tomorrow
export const holidayRest = (day) => day >= REST_FROM && day <= REST_TO;
// 1st–3rd request of the day: a joking "go and rest"; from the 4th: the bot is tired too; after MAX it stays silent
const REST_LIGHT = [
  ["🤫 Bu shaharda hamma dam olardi, bitta bu odamdan tashqari... Hus hus hus! Dam olingeeeeee 😴", "🤫 В этом городе все отдыхали, кроме одного человека... Тссс, тссс, тссс! Отдыхайтеееее 😴", "🤫 Everyone in this city was resting, except this one person... Shh shh shh! Go and resttttt 😴"],
  ["😴 Dam olsangizchi! Kanikul — 13-yanvargacha jadval yo'q. Choy iching, miyangizga dam bering ☕", "😴 Отдохните же! Каникулы — до 13 января расписания нет. Выпейте чаю, дайте мозгу отдохнуть ☕", "😴 Go and rest! It's the break — no timetable until 13 January. Have some tea, let your brain relax ☕"],
  ["🛌 Jadvalmi? Hozir faqat bitta jadval bor: uxlash — yeyish — yana uxlash. 13-yanvargacha shunday 😄", "🛌 Расписание? Сейчас оно одно: спать — есть — снова спать. До 13 января так 😄", "🛌 A timetable? There is only one right now: sleep — eat — sleep again. Until 13 January 😄"],
  ["🏖 Kanikulda dars so'rash — bu jinoyat emas, lekin g'alati 😄 Dam oling, 13-yanvardan keyin gaplashamiz!", "🏖 Спрашивать пары на каникулах — не преступление, но странно 😄 Отдыхайте, после 13 января поговорим!", "🏖 Asking for classes on a break isn't a crime, but it's weird 😄 Rest up, we'll talk after 13 January!"],
  ["📵 Bot hozir «Bezovta qilmang» rejimida. 13-yanvargacha dam oling, keyin jadvalni o'zim tashlab beraman 🙂", "📵 Бот сейчас в режиме «Не беспокоить». Отдыхайте до 13 января, а потом я сам пришлю расписание 🙂", "📵 The bot is in \"Do not disturb\" mode. Rest until 13 January, then I'll send the timetable myself 🙂"],
  ["🐻 Ayiqlar qishda uxlaydi, siz ham bir oz uxlab oling. Jadval — 13-yanvardan keyin!", "🐻 Медведи зимой спят — и вы немного поспите. Расписание — после 13 января!", "🐻 Bears sleep through the winter — you can nap a bit too. Timetable — after 13 January!"],
  ["🧊 Jadval muzlatgichda, 13-yanvargacha eritmayman 😄 Hozircha dam oling!", "🧊 Расписание в морозилке, до 13 января не разморожу 😄 Пока отдыхайте!", "🧊 The timetable is in the freezer, I won't thaw it until 13 January 😄 Rest for now!"],
  ["🎮 Hozir dars emas, o'yin vaqti (yoki uyqu vaqti). Jadval 13-yanvardan keyin qaytadi 😎", "🎮 Сейчас не время пар, а время игр (или сна). Расписание вернётся после 13 января 😎", "🎮 It's not class time, it's game time (or sleep time). The timetable returns after 13 January 😎"],
  ["☃️ Tashqarida qor, ichkarida choy, jadval esa ta'tilda. 13-yanvargacha hech narsa so'ramang 😄", "☃️ На улице снег, дома чай, а расписание в отпуске. До 13 января ничего не спрашивайте 😄", "☃️ Snow outside, tea inside, and the timetable is on vacation. Ask nothing until 13 January 😄"],
];
const REST_TIRED = [
  ["👀 Yana sen... Bu shaharda hamma dam olyapti, faqat sen jadval so'rayapsan. Hus hus hus! Dam olingeeeeee 🤫", "👀 Опять вы... В этом городе все отдыхают, только вы спрашиваете расписание. Тссс! Отдыхайтеееее 🤫", "👀 You again... everyone in this city is resting, only you keep asking for the timetable. Shh! Go and resttttt 🤫"],
  ["😮‍💨 Bo'ldi-da, bir kunda necha marta so'raysiz? Menga ham dam berasizmi? 😄 13-yanvargacha jadval yo'q!", "😮‍💨 Ну сколько можно за день? Дайте и мне отдохнуть 😄 До 13 января расписания нет!", "😮‍💨 Come on, how many times a day? Let me rest too 😄 No timetable until 13 January!"],
  ["🥱 Men ham charchadim... Menga ham dam olishga ruxsat bering, iltimos 🙏", "🥱 Я тоже устал... Разрешите и мне отдохнуть, пожалуйста 🙏", "🥱 I'm tired too... please let me rest as well 🙏"],
  ["🙈 Eshitmayapman, ko'rmayapman, jadval ham yo'q. Bot ham kanikulda!", "🙈 Не слышу, не вижу, расписания нет. Бот тоже на каникулах!", "🙈 I can't hear, I can't see, and there's no timetable. The bot is on break too!"],
  ["🚪 Eshikka «Bezovta qilmang» deb yozib qo'ydim. Ertaga urinib ko'ring 😴", "🚪 Я повесил на дверь табличку «Не беспокоить». Попробуйте завтра 😴", "🚪 I hung a \"Do not disturb\" sign on the door. Try again tomorrow 😴"],
];
export const REST_MAX = 12; // after this many requests in a day the bot says nothing
const h32 = (n) => { let x = (Math.imul(Math.abs(Number(n)) % 2147483647 + 1, 2654435761) >>> 0); x ^= x >>> 15; return x >>> 0; };
/** n = how many times this chat asked today (1, 2, 3 …), seed = anything stable (the chat id) → a text, or null when n > REST_MAX. */
export function holidayRestText(lang, n = 1, seed = 0) {
  if (n > REST_MAX) return null;
  const k = { uz: 0, ru: 1, en: 2 }[L(lang)];
  if (n > 3) return REST_TIRED[(h32(seed) + n) % REST_TIRED.length][k];
  return REST_LIGHT[(h32(seed) + n - 1 + Math.floor(Date.parse(HOLIDAY_FROM) / 864e5) % 7) % REST_LIGHT.length][k];
}
