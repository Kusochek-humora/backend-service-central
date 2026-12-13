import test from "node:test";
import assert from "node:assert/strict";
import { EngineState, GameModel, RoundModel, TRANSITIONS, applyCommand, initialState } from "../../src/modules/quiz/engine";
import { buildSnapshot } from "../../src/modules/quiz/snapshot";
import { NOW, PLAYERS, ctx, q, uid } from "./fixtures";

function round(order: number, type: "standard" | "super", questions: ReturnType<typeof q>[]): RoundModel {
  const themeId = uid();
  questions.forEach((x, i) => { x.themeId = themeId; x.order = i; });
  return { id: uid(), order, title: type, description: "", type, settings: {}, themes: [{ id: themeId, order: 0, title: "Тема", questions }] };
}

const main = [q("standard", {}, 100), q("standard", {}, 250), q("standard", {}, 500)];
const superQ = q("options", { options: [
  { id: "a", text: "A", isCorrect: true }, { id: "b", text: "B", isCorrect: false },
  { id: "c", text: "C", isCorrect: false }, { id: "d", text: "D", isCorrect: false },
] }, 1000);
const media = uid();
const pun = [100, 250, 500].map((price, i) => ({ id: uid(), order: i, price, title: `Секрет ${price}`, description: `Описание-секрет ${price}`, mediaId: i === 2 ? media : null }));
const supers = [0, 1].map((i) => ({ id: uid(), order: i, price: i === 0 ? null : 700, title: `Супер ${i}`, description: `супер-секрет ${i}`, mediaId: null }));
const rounds = [round(0, "standard", main), round(1, "super", [superQ])];
const game: GameModel = {
  id: uid(), title: "На слабо", rounds,
  punishmentCategories: [{ id: uid(), order: 0, title: "Пельмени судьбы", punishments: pun }],
  superPunishments: supers,
};
const C = ctx(game);
const player = PLAYERS[1].id;

function run(s: EngineState, type: string, payload?: unknown, c = C): EngineState {
  const r = applyCommand(s, { type, payload }, c);
  assert.ok(r.ok, `${type}: ${!r.ok ? `${r.code} ${r.message}` : ""}`);
  return r.state;
}
function code(s: EngineState, type: string, payload?: unknown, c = C) {
  const r = applyCommand(s, { type, payload }, c);
  assert.ok(!r.ok, `${type} должна завершиться ошибкой`);
  return r.ok ? "" : r.code;
}
const board = () => run(run(run(initialState(), "start"), "next_round"), "show_board");
const open = (id: string, s = board()) => run(s, "open_question", { questionId: id });
const pboard = () => run(open(main[2].id), "open_punishments", { participantId: player });
const superOpen = () => open(superQ.id, run(run(board(), "next_round"), "show_board"));
const snap = (state: EngineState, role: "screen" | "host") => buildSnapshot({
  sessionId: uid(), version: 1, hostName: null, state, game, canBack: true, now: NOW,
  mediaById: new Map([[media, { type: "video", url: "/uploads/quiz/v.mp4" }]]),
  players: PLAYERS.map((p, i) => ({ id: p.id, name: `И${i}`, color: "#000000", photo: null, score: p.score, order: i })),
}, role);

test("наказания: вопрос → поле → карточка → поле вопросов; вопрос остаётся сыгранным", () => {
  let s = run(open(main[2].id), "set_active", { participantId: player });
  s = run(s, "open_punishments"); // без participantId берётся активный
  assert.equal(s.status, "punishment_board");
  assert.deepEqual(s.punishment, { participantId: player, forQuestionId: main[2].id, punishmentId: null, kind: "regular" });
  assert.equal(s.currentQuestionId, null);
  s = run(s, "set_active", { participantId: PLAYERS[0].id });
  assert.equal(s.punishment!.participantId, PLAYERS[0].id);
  s = run(s, "open_punishment", { punishmentId: pun[0].id });
  assert.equal(s.status, "punishment_shown");
  assert.deepEqual(s.playedPunishments, [pun[0].id]);
  s = run(s, "show_board");
  assert.equal(s.status, "board");
  assert.equal(s.punishment, null);
  assert.equal(code(s, "open_question", { questionId: main[2].id }), "ALREADY_PLAYED");
});

test("open_punishments доступна из question_shown, timer_running, answer_revealed и только из них", () => {
  const shown = open(main[0].id);
  for (const s of [shown, run(shown, "start_timer"), run(shown, "reveal_answer")]) assert.equal(run(s, "open_punishments").status, "punishment_board");
  for (const s of [initialState(), run(initialState(), "start"), board(), pboard(), run(shown, "finish")]) {
    assert.equal(code(s, "open_punishments"), "INVALID_TRANSITION", s.status);
  }
  assert.equal(code(shown, "open_punishments", { participantId: uid() }), "PARTICIPANT_NOT_FOUND");
  assert.equal(code(superOpen(), "open_punishments"), "INVALID_TRANSITION");
});

test("open_punishment: только с поля наказаний, повторно — ALREADY_PLAYED, чужое — не найдено", () => {
  assert.equal(code(board(), "open_punishment", { punishmentId: pun[0].id }), "INVALID_TRANSITION");
  assert.equal(code(pboard(), "open_punishment", { punishmentId: uid() }), "PUNISHMENT_NOT_FOUND");
  assert.equal(code(pboard(), "open_punishment", { punishmentId: supers[0].id }), "PUNISHMENT_NOT_FOUND");
  let s = run(run(pboard(), "open_punishment", { punishmentId: pun[0].id }), "show_board");
  s = run(open(main[0].id, s), "open_punishments");
  assert.equal(code(s, "open_punishment", { punishmentId: pun[0].id }), "ALREADY_PLAYED");
});

test("из статусов наказаний: next_round и goto_round запрещены, finish и show_board доступны", () => {
  for (const s of [pboard(), run(pboard(), "open_punishment", { punishmentId: pun[0].id })]) {
    assert.equal(code(s, "next_round"), "INVALID_TRANSITION");
    assert.equal(code(s, "goto_round", { roundId: rounds[1].id }), "INVALID_TRANSITION");
    assert.equal(run(s, "finish").status, "finished");
    assert.equal(run(s, "show_board").status, "board");
  }
  assert.ok(TRANSITIONS.set_active.from.includes("punishment_board"));
});

test("супернаказание: случайное несыгранное, по id, NO_MORE_PUNISHMENTS, только в раунде super", () => {
  assert.equal(code(open(main[0].id), "open_super_punishment"), "INVALID_TRANSITION");
  const s = run(superOpen(), "set_active", { participantId: player });
  const first = run(s, "open_super_punishment", undefined, ctx(game, { seed: 1 }));
  assert.equal(first.status, "punishment_shown");
  assert.equal(first.punishment!.kind, "super");
  assert.equal(first.punishment!.participantId, player);
  assert.equal(first.punishment!.forQuestionId, superQ.id);
  assert.ok(supers.some((p) => p.id === first.punishment!.punishmentId));
  assert.equal(run(s, "open_super_punishment", { punishmentId: supers[1].id }).punishment!.punishmentId, supers[1].id);
  assert.equal(code(s, "open_super_punishment", { punishmentId: pun[0].id }), "PUNISHMENT_NOT_FOUND");
  const all: EngineState = { ...s, playedPunishments: supers.map((p) => p.id) };
  assert.equal(code(all, "open_super_punishment"), "NO_MORE_PUNISHMENTS");
  assert.equal(code(all, "open_super_punishment", { punishmentId: supers[0].id }), "ALREADY_PLAYED");
  // случайный выбор никогда не берёт сыгранное
  for (let seed = 0; seed < 6; seed++) {
    const r = run({ ...s, playedPunishments: [supers[0].id] }, "open_super_punishment", undefined, ctx(game, { seed }));
    assert.equal(r.punishment!.punishmentId, supers[1].id);
  }
});

test("супервопрос открывается сразу в фазе play, без ставок", () => {
  const s = superOpen();
  assert.equal(s.questionStates[superQ.id].phase, "play");
  assert.equal(s.roundState.finalists, null);
});

test("камбэк: restore_question и restore_punishment", () => {
  const played = run(run(open(main[0].id), "reveal_answer"), "show_board");
  assert.equal(code(played, "restore_question", { questionId: main[1].id }), "NOT_PLAYED");
  assert.equal(code(played, "restore_question", { questionId: uid() }), "QUESTION_NOT_FOUND");
  const restored = run(played, "restore_question", { questionId: main[0].id });
  assert.equal(restored.status, "board");
  assert.ok(!restored.played.includes(main[0].id) && !restored.questionStates[main[0].id]);
  assert.equal(open(main[0].id, restored).status, "question_shown");
  // открытый вопрос восстановить нельзя: из question_shown команда вообще недоступна
  assert.equal(code(open(main[0].id), "restore_question", { questionId: main[0].id }), "INVALID_TRANSITION");

  const used = run(run(pboard(), "open_punishment", { punishmentId: pun[1].id }), "show_board");
  assert.equal(code(used, "restore_punishment", { punishmentId: pun[0].id }), "NOT_PLAYED");
  assert.deepEqual(run(used, "restore_punishment", { punishmentId: pun[1].id }).playedPunishments, []);
});

test("видимость: экран не видит названий и описаний наказаний до punishment_shown", () => {
  const s = pboard();
  const screen = snap(s, "screen");
  assert.equal(screen.board, null);
  assert.equal(screen.punishment, null);
  assert.deepEqual(Object.keys(screen.punishments!.categories[0].cells[0]).sort(), ["played", "price", "punishmentId"]);
  assert.ok(!JSON.stringify(screen).includes("екрет"), "на экран утекло название или описание");
  assert.ok(!("suggestedPunishmentPrice" in screen));
  const host = snap(s, "host");
  assert.equal(host.punishments!.categories[0].cells[2].punishment!.title, "Секрет 500");
  assert.equal(host.suggestedPunishmentPrice, 500);

  const shown = run(s, "open_punishment", { punishmentId: pun[2].id });
  const card = snap(shown, "screen");
  assert.equal(card.punishment!.title, "Секрет 500");
  assert.equal(card.punishment!.mediaId, media);
  assert.deepEqual(card.media[media], { type: "video", url: "/uploads/quiz/v.mp4" });
  assert.ok(!("pointsIfDone" in card.punishment!));
  assert.ok(!JSON.stringify(card).includes("Секрет 100"), "на экран попало другое наказание");
  assert.equal(snap(shown, "host").punishment!.pointsIfDone, 500);
});

test("видимость: супернаказания — список только у пульта в раунде super", () => {
  const s = superOpen();
  assert.ok(!("superPunishments" in snap(s, "screen")));
  assert.ok(!JSON.stringify(snap(s, "screen")).includes("супер-секрет"));
  assert.equal(snap(s, "host").superPunishments!.length, 2);
  assert.ok(!("superPunishments" in snap(board(), "host")));
  const shown = run(s, "open_super_punishment", { punishmentId: supers[0].id });
  assert.equal(snap(shown, "host").punishment!.pointsIfDone, null); // price не задан — очки не начисляются
  assert.equal(snap(shown, "screen").punishment!.kind, "super");
});

test("обычные статусы: поля punishments и punishment равны null", () => {
  const s = snap(open(main[0].id), "screen");
  assert.equal(s.punishments, null);
  assert.equal(s.punishment, null);
});
