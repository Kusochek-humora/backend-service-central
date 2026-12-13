import { EntityManager } from "typeorm";
import {
  QuizGame, QuizPunishment, QuizPunishmentCategory, QuizQuestion, QuizRound, QuizSuperPunishment, QuizTheme,
} from "../entities/quiz/quiz.entity";
import { getKind } from "../../modules/quiz/kinds";

const text = (t: string) => [{ type: "text" as const, text: t }];
const PRICES = [100, 250, 500];

/** Заглушка там, где ответа нет в исходном файле */
const NO_ANSWER = "Ответ уточнить";
const CHECK = "Черновой ответ, проверить перед съёмкой";

/** Темы: [название, [тайтл, вопрос, ответ, комментарий ведущему] × 3 цены] */
const THEMES: [string, [string, string, string, string?][]][] = [
  ["Звёзды", [
    ["Свидание Хефнера", "Когда 42-летний Хью Хефнер пригласил на свидание девушку, она сказала: «Я никогда не встречалась с кем-либо старше двадцати четырёх лет». Закончите ответ Хефнера: «Не переживай…»", "«Не переживай, я тоже»", CHECK],
    ["Фраза рэпера", "Кто из российских рэперов произнёс фразу: «Я слишком беден, чтобы покупать дешёвые вещи»?", NO_ANSWER],
    ["Поездка «Друзей»", "В 1994 году актёры сериала «Друзья» поехали отдыхать в Лас-Вегас. Режиссёр заверил их, что это последняя поездка, в которой они могут насладиться… чем?", "Анонимностью", CHECK],
  ]],
  ["Всякое", [
    ["Лицо Марио", "Создатели Марио из-за технических ограничений не могли нормально нарисовать персонажу лицо. Какую деталь внешности они добавили?", "Усы: они помогли выделить нос и сделать лицо узнаваемым"],
    ["Папучар", "Па́пуча по-сербски - тапочек. Кого сербы свысока называют «папучар»?", "Подкаблучника", "Вариант ведущего: ушлёпков"],
    ["Пальмы против вертолётов", "Вьетнамские партизаны сбивали американские вертолёты, используя пальмы и верёвку. Объясните как", "Пригибали пальму верёвкой и отпускали, когда вертолёт подлетал: дерево било по лопастям", CHECK],
  ]],
  ["Животные", [
    ["После охоты", "Индийский охотник рассказывал, что после охоты вынужден был оказывать помощь собакам. Для этого он брал мазь для ран и пинцет. На кого он охотился?", "На дикобраза", CHECK],
    ["Бараньи уши", "У казахов уши барана или козы отдают детям. Оба уха одной головы не дают только одному ребёнку, обязательно двум. Почему?", NO_ANSWER],
    ["На скотобойне", "Кое-что от коров работники скотобоен использовали, чтобы остановить кровотечение. Что?", NO_ANSWER],
  ]],
  ["Традиции", [
    ["В чужом доме", "Почему в некоторых казахских поверьях нельзя было первым начинать есть в чужом доме?", "Опасались отравления"],
    ["Прыжки через младенцев", "В Испании во время некоторых праздников люди прыгают через младенцев. Почему?", "Чтобы очистить их от грехов и защитить от зла", "Версия ведущего: потому что горящие покрышки это дорого, а младенцев дохуя и они бесплатные"],
    ["12 кобыл", "В казахской народной загадке говорится: «12 кобыл, восемь ожеребились, четыре нет». Что подразумевается под «кобылами»?", "Кости барана: в восьми есть костный мозг, в четырёх нет"],
  ]],
];

const PUNISHMENTS: [string, [string, string][]][] = [
  ["Мастер наказаний", [
    ["С днём рождения!", "Игрок получает торт в лицо. Затем мастер наказаний слизывает тортик с лица. Сколько баллов за это наказание, скажем позже"],
    ["Звонок из банка", "Берётся номер у любого человека из зала: нужно представиться сотрудником Каспи-банка и попросить ответить на вопрос, на который игрок не ответил"],
    ["Минута борьбы", "Бороться с мастером наказаний одну минуту. Если уронит, никаких очков не даём"],
  ]],
  ["Пельмени судьбы", [["Ледяная кола", "Выпить колу, где вместо льда замороженные пельмени"], ["Пельмень-сюрприз", "Съесть пельмень с начинкой на выбор ведущего"], ["Три пельменя", "Съесть три пельменя без рук"]]],
  ["Голос народа", [["Мем-голосом", "Ответить на следующий вопрос голосом из мема"], ["Песня", "Спеть куплет песни, выбранной залом"], ["Ода сопернику", "Сочинить и прочитать оду сопернику"]]],
  ["Танцпол", [["Десять секунд", "Танцевать 10 секунд без музыки"], ["Танец-тренд", "Повторить танец из тренда"], ["Дуэт", "Станцевать с ведущим"]]],
];

const SUPER: { title: string; description: string; price: number | null }[] = [
  { title: "Звонок другу", description: "Позвонить другу и без объяснений спеть ему «С днём рождения»", price: null },
  { title: "Публичное признание", description: "Встать и рассказать залу свой самый нелепый случай", price: null },
];

/** Демо-игра «На слабо»: поле 4 темы × 100/250/500, наказания 4 × 100/250/500, супернаказания и раунд super. */
export async function seedNaSlabo(em: EntityManager) {
  if ((await em.count(QuizGame, { where: { kind: "na_slabo" } })) > 0) {
    console.log("Игра «На слабо» уже есть, демо не создаю");
    return;
  }
  const game = await em.save(QuizGame, em.create(QuizGame, { title: "На слабо: демо", description: "Демо-игра с наказаниями и супераундом", kind: "na_slabo" }));

  const round = await em.save(QuizRound, em.create(QuizRound, { gameId: game.id, order: 0, title: "Основной раунд", type: "standard", settings: {} }));
  for (let t = 0; t < THEMES.length; t++) {
    const [title, questions] = THEMES[t];
    const theme = await em.save(QuizTheme, em.create(QuizTheme, { roundId: round.id, order: t, title }));
    for (let i = 0; i < questions.length; i++) {
      const [name, q, a, comment = ""] = questions[i];
      await em.save(QuizQuestion, em.create(QuizQuestion, {
        themeId: theme.id, order: i, price: PRICES[i], title: name, kind: "standard", settings: {}, content: text(q), answerContent: text(a), comment, timeLimitSec: 30,
      }));
    }
  }

  const superRound = await em.save(QuizRound, em.create(QuizRound, { gameId: game.id, order: 1, title: "Супервопрос", type: "super", settings: {} }));
  const superTheme = await em.save(QuizTheme, em.create(QuizTheme, { roundId: superRound.id, order: 0, title: "Супервопрос" }));
  const settings = getKind("options").settingsSchema.parse({
    options: [
      { id: "a", text: "Понедельник", isCorrect: true }, { id: "b", text: "Вторник", isCorrect: false },
      { id: "c", text: "Пятница", isCorrect: false }, { id: "d", text: "Воскресенье", isCorrect: false },
    ],
  }) as Record<string, unknown>;
  await em.save(QuizQuestion, em.create(QuizQuestion, {
    themeId: superTheme.id, order: 0, price: 1000, title: "Опасный день", kind: "options", settings,
    content: text("В какой день недели чаще всего случаются сердечные приступы?"), answerContent: text("Понедельник"), comment: "", timeLimitSec: 45,
  }));

  for (let c = 0; c < PUNISHMENTS.length; c++) {
    const [title, items] = PUNISHMENTS[c];
    const category = await em.save(QuizPunishmentCategory, em.create(QuizPunishmentCategory, { gameId: game.id, order: c, title }));
    for (let i = 0; i < items.length; i++) {
      const [name, description] = items[i];
      await em.save(QuizPunishment, em.create(QuizPunishment, { categoryId: category.id, order: i, price: PRICES[i], title: name, description, mediaId: null }));
    }
  }
  for (let i = 0; i < SUPER.length; i++) {
    await em.save(QuizSuperPunishment, em.create(QuizSuperPunishment, { gameId: game.id, order: i, ...SUPER[i], mediaId: null }));
  }
  console.log(`Демо-игра «На слабо» создана: ${game.id}`);
}
