import { EntityManager } from "typeorm";
import {
  QuizGame, QuizPunishment, QuizPunishmentCategory, QuizQuestion, QuizRound, QuizSuperPunishment, QuizTheme,
} from "../entities/quiz/quiz.entity";
import { getKind } from "../../modules/quiz/kinds";

const text = (t: string) => [{ type: "text" as const, text: t }];
const PRICES = [100, 250, 500];

/** Темы: [название, [вопрос, ответ] × 3 цены] */
const THEMES: [string, [string, string][]][] = [
  ["Общие знания", [["Сколько дней в високосном году?", "366"], ["Какой океан самый большой?", "Тихий"], ["В каком году человек впервые полетел в космос?", "1961"]]],
  ["Казахстан", [["Как называется столица Казахстана?", "Астана"], ["Какой казахский народный инструмент имеет две струны?", "Домбра"], ["Как называется самая длинная река, полностью текущая по Казахстану?", "Сырдарья течёт не только по Казахстану; ответ на усмотрение ведущего"]]],
  ["Кино", [["Как зовут снеговика из мультфильма «Холодное сердце»?", "Олаф"], ["Какой фильм начинается с фразы о красной и синей таблетке?", "«Матрица»"], ["Кто снял фильм «Титаник»?", "Джеймс Кэмерон"]]],
  ["Наука", [["Какая планета ближе всех к Солнцу?", "Меркурий"], ["Какой газ растения поглощают из воздуха?", "Углекислый газ"], ["Как называется центр атома?", "Ядро"]]],
];

const PUNISHMENTS: [string, [string, string][]][] = [
  ["Пельмени судьбы", [["Ледяная кола", "Выпить колу, где вместо льда замороженные пельмени"], ["Пельмень-сюрприз", "Съесть пельмень с начинкой на выбор ведущего"], ["Три пельменя", "Съесть три пельменя без рук"]]],
  ["Голос народа", [["Мем-голосом", "Ответить на следующий вопрос голосом из мема"], ["Песня", "Спеть куплет песни, выбранной залом"], ["Ода сопернику", "Сочинить и прочитать оду сопернику"]]],
  ["Танцпол", [["Десять секунд", "Танцевать 10 секунд без музыки"], ["Танец-тренд", "Повторить танец из тренда"], ["Дуэт", "Станцевать с ведущим"]]],
];

const SUPER: { title: string; description: string; price: number | null }[] = [
  { title: "Звонок другу", description: "Позвонить другу и без объяснений спеть ему «С днём рождения»", price: null },
  { title: "Публичное признание", description: "Встать и рассказать залу свой самый нелепый случай", price: null },
];

/** Демо-игра «На слабо»: поле 4 темы × 100/250/500, наказания, супернаказания и раунд super. */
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
      const [q, a] = questions[i];
      await em.save(QuizQuestion, em.create(QuizQuestion, {
        themeId: theme.id, order: i, price: PRICES[i], kind: "standard", settings: {}, content: text(q), answerContent: text(a), comment: "", timeLimitSec: 30,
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
    themeId: superTheme.id, order: 0, price: 1000, kind: "options", settings,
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
