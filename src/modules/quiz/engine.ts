// Игровой движок. Чистые функции: (state, command, context) => новое состояние | ошибка.
// Никакой БД и сети. О конкретных механиках вопросов движок ничего не знает: они приходят из реестра kinds/.

import { z } from "zod";
import { getKind } from "./kinds";
import {
  CommandRule,
  KindCtx,
  KindError,
  PlayerScore,
  QuestionKind,
  QuestionModel,
  Role,
  SessionStatus,
} from "./kinds/types";
import {
  FinalSettings,
  RoundType,
  computeFinalists,
  finalCanBeginPlay,
  finalCommandRules,
  finalDecorateInit,
  finalPoints,
  finalProject,
  finalRoundSettings,
  finalSetStake,
} from "./rounds";

export type { SessionStatus, Role };

// ───────────────────────────── Модель игры и состояние ─────────────────────────────

export interface ThemeModel {
  id: string;
  order: number;
  title: string;
  /** по цене по возрастанию, затем по order */
  questions: QuestionModel[];
}

export interface RoundModel {
  id: string;
  order: number;
  title: string;
  description: string;
  type: RoundType;
  settings: Record<string, any>;
  themes: ThemeModel[];
}

export interface PunishmentModel {
  id: string;
  order: number;
  price: number;
  title: string;
  description: string;
  mediaId: string | null;
}

export interface SuperPunishmentModel {
  id: string;
  order: number;
  price: number | null;
  title: string;
  description: string;
  mediaId: string | null;
}

export interface GameModel {
  id: string;
  title: string;
  rounds: RoundModel[];
  /** «На слабо»: поле наказаний */
  punishmentCategories?: { id: string; order: number; title: string; punishments: PunishmentModel[] }[];
  superPunishments?: SuperPunishmentModel[];
}

export interface PunishmentState {
  participantId: string | null;
  forQuestionId: string | null;
  punishmentId: string | null;
  kind: "regular" | "super";
}

export interface RoundState {
  finalists: string[] | null;
  eliminatedThemeIds: string[];
}

export interface EngineState {
  status: SessionStatus;
  currentRoundId: string | null;
  currentQuestionId: string | null;
  activeParticipantId: string | null;
  /** ISO */
  timerEndsAt: string | null;
  roundState: RoundState;
  /** рабочее состояние вопросов сессии (session_question_state.state) по id вопроса */
  questionStates: Record<string, Record<string, any>>;
  /** сыгранные вопросы (session_played_questions) */
  played: string[];
  /** текущее наказание («На слабо»), null вне статусов punishment_* */
  punishment: PunishmentState | null;
  /** сыгранные наказания, обычные и супер */
  playedPunishments: string[];
}

export interface EngineContext {
  now: Date;
  game: GameModel;
  /** игроки сессии в порядке слотов, со счётом */
  players: PlayerScore[];
  /** случайное число для перемешивания (в state фиксируется как shuffleSeed) */
  seed: number;
}

export interface EngineCommand {
  type: string;
  payload?: unknown;
}

export type EngineErrorCode =
  | "INVALID_TRANSITION"
  | "VALIDATION_ERROR"
  | "NO_MORE_ROUNDS"
  | "NO_ROUNDS"
  | "ALREADY_PLAYED"
  | "QUESTION_NOT_FOUND"
  | "PARTICIPANT_NOT_FOUND"
  | "NO_TIMER"
  | "NOT_READY"
  | "NO_FINALISTS"
  | "NOT_PLAYED"
  | "PUNISHMENT_NOT_FOUND"
  | "NO_MORE_PUNISHMENTS";

export type EngineResult =
  | { ok: true; state: EngineState }
  | { ok: false; code: EngineErrorCode; message: string; details?: Record<string, unknown> };

export const initialState = (): EngineState => ({
  status: "idle",
  currentRoundId: null,
  currentQuestionId: null,
  activeParticipantId: null,
  timerEndsAt: null,
  roundState: { finalists: null, eliminatedThemeIds: [] },
  questionStates: {},
  played: [],
  punishment: null,
  playedPunishments: [],
});

export const regularPunishments = (g: GameModel) => (g.punishmentCategories ?? []).flatMap((c) => c.punishments);

export function findPunishment(g: GameModel, p: PunishmentState) {
  if (!p.punishmentId) return null;
  const list: (PunishmentModel | SuperPunishmentModel)[] = p.kind === "super" ? g.superPunishments ?? [] : regularPunishments(g);
  return list.find((x) => x.id === p.punishmentId) ?? null;
}

const fail = (code: EngineErrorCode, message: string, details?: Record<string, unknown>): EngineResult => ({
  ok: false, code, message, ...(details ? { details } : {}),
});
const ok = (state: EngineState): EngineResult => ({ ok: true, state });

// ───────────────────────────── Поиск по модели ─────────────────────────────

export const currentRound = (s: EngineState, g: GameModel) => g.rounds.find((r) => r.id === s.currentRoundId) ?? null;

export function findQuestion(g: GameModel, id: string | null) {
  if (!id) return null;
  for (const round of g.rounds) {
    for (const theme of round.themes) {
      const question = theme.questions.find((q) => q.id === id);
      if (question) return { round, theme, question };
    }
  }
  return null;
}

export function nextRoundOf(s: EngineState, g: GameModel): RoundModel | null {
  const sorted = g.rounds;
  if (!s.currentRoundId) return sorted[0] ?? null;
  const idx = sorted.findIndex((r) => r.id === s.currentRoundId);
  return sorted[idx + 1] ?? null;
}

const finalCfg = (round: RoundModel): FinalSettings => finalRoundSettings.parse(round.settings);
const remainingThemes = (round: RoundModel, s: EngineState) =>
  round.themes.filter((t) => !s.roundState.eliminatedThemeIds.includes(t.id));

const kindCtx = (s: EngineState, c: EngineContext): KindCtx => ({
  now: c.now, seed: c.seed, activeParticipantId: s.activeParticipantId, players: c.players, status: s.status,
});

function zodFail(err: z.ZodError): EngineResult {
  return fail("VALIDATION_ERROR", "Некорректные параметры команды", {
    issues: err.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
  });
}

// ───────────────────────────── Таблица переходов ─────────────────────────────
// Для каждой основной команды: из каких статусов допустима и что делает.
// Недопустимый статус → 409 INVALID_TRANSITION (проверяется единообразно в applyCommand).

type Apply = (s: EngineState, payload: unknown, c: EngineContext) => EngineResult;
interface Transition {
  from: SessionStatus[];
  to: SessionStatus | "same";
  apply: Apply;
}

const ALL_BUT_IDLE: SessionStatus[] = [
  "intro", "round_intro", "board", "question_shown", "timer_running", "answer_revealed", "punishment_board", "punishment_shown", "finished",
];
const WITH_QUESTION: SessionStatus[] = ["question_shown", "timer_running", "answer_revealed"];

const startApply: Apply = (s, _p, c) =>
  c.game.rounds.length === 0 ? fail("NO_ROUNDS", "В игре нет раундов") : ok({ ...s });

const nextRoundApply: Apply = (s, _p, c) => {
  const next = nextRoundOf(s, c.game);
  if (!next) return fail("NO_MORE_ROUNDS", "Раундов больше нет");
  return ok({
    ...s,
    currentRoundId: next.id,
    currentQuestionId: null,
    timerEndsAt: null,
    roundState: { finalists: null, eliminatedThemeIds: [] },
  });
};

/** Перейти к любому раунду игры, в том числе к предыдущему. Сыгранные вопросы остаются сыгранными. */
const gotoRoundApply: Apply = (s, payload, c) => {
  const parsed = z.object({ roundId: z.uuid() }).safeParse(payload);
  if (!parsed.success) return zodFail(parsed.error);
  const round = c.game.rounds.find((r) => r.id === parsed.data.roundId);
  if (!round) return fail("VALIDATION_ERROR", "Раунд не найден в этой игре");
  return ok({
    ...s,
    currentRoundId: round.id,
    currentQuestionId: null,
    timerEndsAt: null,
    roundState: { finalists: null, eliminatedThemeIds: [] },
  });
};

const showBoardApply: Apply = (s) => ok({ ...s, currentQuestionId: null, activeParticipantId: null, timerEndsAt: null, punishment: null });

// ───── «На слабо»: наказания и камбэк ─────

const openPunishmentsApply: Apply = (s, payload, c) => {
  const parsed = z.object({ participantId: z.uuid().optional() }).safeParse(payload ?? {});
  if (!parsed.success) return zodFail(parsed.error);
  if (currentRound(s, c.game)?.type === "super") {
    return fail("INVALID_TRANSITION", "В раунде super вместо наказаний открывают супернаказание (open_super_punishment)");
  }
  const who = parsed.data.participantId ?? s.activeParticipantId;
  if (who && !c.players.some((p) => p.id === who)) return fail("PARTICIPANT_NOT_FOUND", "Этого игрока нет в сессии");
  return ok({
    ...s,
    activeParticipantId: who,
    punishment: { participantId: who, forQuestionId: s.currentQuestionId, punishmentId: null, kind: "regular" },
    currentQuestionId: null,
    timerEndsAt: null,
  });
};

const openPunishmentApply: Apply = (s, payload, c) => {
  const parsed = z.object({ punishmentId: z.uuid() }).safeParse(payload);
  if (!parsed.success) return zodFail(parsed.error);
  const id = parsed.data.punishmentId;
  if (!regularPunishments(c.game).some((p) => p.id === id)) return fail("PUNISHMENT_NOT_FOUND", "Наказание не найдено в этой игре");
  if (s.playedPunishments.includes(id)) return fail("ALREADY_PLAYED", "Это наказание уже сыграно");
  return ok({
    ...s,
    punishment: { participantId: s.activeParticipantId, forQuestionId: null, ...s.punishment, punishmentId: id, kind: "regular" },
    playedPunishments: [...s.playedPunishments, id],
  });
};

const openSuperPunishmentApply: Apply = (s, payload, c) => {
  const parsed = z.object({ punishmentId: z.uuid().optional() }).safeParse(payload ?? {});
  if (!parsed.success) return zodFail(parsed.error);
  if (currentRound(s, c.game)?.type !== "super") return fail("INVALID_TRANSITION", "Супернаказание открывают только в раунде super");
  const all = c.game.superPunishments ?? [];
  let id = parsed.data.punishmentId;
  if (id) {
    if (!all.some((p) => p.id === id)) return fail("PUNISHMENT_NOT_FOUND", "Супернаказание не найдено в этой игре");
    if (s.playedPunishments.includes(id)) return fail("ALREADY_PLAYED", "Это супернаказание уже сыграно");
  } else {
    const left = all.filter((p) => !s.playedPunishments.includes(p.id));
    if (left.length === 0) return fail("NO_MORE_PUNISHMENTS", "Несыгранных супернаказаний не осталось");
    id = left[c.seed % left.length].id;
  }
  return ok({
    ...s,
    punishment: { participantId: s.activeParticipantId, forQuestionId: s.currentQuestionId, punishmentId: id, kind: "super" },
    playedPunishments: [...s.playedPunishments, id],
    currentQuestionId: null,
    timerEndsAt: null,
  });
};

const restoreQuestionApply: Apply = (s, payload, c) => {
  const parsed = z.object({ questionId: z.uuid() }).safeParse(payload);
  if (!parsed.success) return zodFail(parsed.error);
  const id = parsed.data.questionId;
  if (!findQuestion(c.game, id)) return fail("QUESTION_NOT_FOUND", "Вопрос не найден в этой игре");
  if (s.currentQuestionId === id) return fail("INVALID_TRANSITION", "Вопрос сейчас открыт");
  if (!s.played.includes(id)) return fail("NOT_PLAYED", "Этот вопрос ещё не сыгран");
  const { [id]: _removed, ...questionStates } = s.questionStates;
  return ok({ ...s, played: s.played.filter((x) => x !== id), questionStates });
};

const restorePunishmentApply: Apply = (s, payload) => {
  const parsed = z.object({ punishmentId: z.uuid() }).safeParse(payload);
  if (!parsed.success) return zodFail(parsed.error);
  const id = parsed.data.punishmentId;
  if (!s.playedPunishments.includes(id)) return fail("NOT_PLAYED", "Это наказание ещё не сыграно");
  return ok({ ...s, playedPunishments: s.playedPunishments.filter((x) => x !== id) });
};

const openQuestionApply: Apply = (s, payload, c) => {
  const parsed = z.object({ questionId: z.uuid() }).safeParse(payload);
  if (!parsed.success) return zodFail(parsed.error);
  const round = currentRound(s, c.game);
  if (!round) return fail("INVALID_TRANSITION", "Раунд не выбран");
  const found = findQuestion(c.game, parsed.data.questionId);
  if (!found || found.round.id !== round.id) return fail("QUESTION_NOT_FOUND", "Вопрос не найден в текущем раунде");
  if (s.played.includes(found.question.id)) return fail("ALREADY_PLAYED", "Этот вопрос уже сыгран");

  let roundState = s.roundState;
  if (round.type === "final") {
    const cfg = finalCfg(round);
    if (cfg.mode === "elimination") {
      const left = remainingThemes(round, s);
      if (left.length !== 1) {
        return fail("INVALID_TRANSITION", "В режиме elimination сначала вычеркните темы: должна остаться одна", { themesLeft: left.length });
      }
      if (left[0].id !== found.theme.id) return fail("INVALID_TRANSITION", "Можно открыть вопрос только оставшейся темы");
    }
    if (!roundState.finalists) {
      const finalists = computeFinalists(cfg.finalists, c.players);
      if (finalists.length === 0) return fail("NO_FINALISTS", "Нет игроков для финала");
      roundState = { ...roundState, finalists };
    }
  }

  const kind = getKind(found.question.kind);
  let qs = kind.initState(found.question, kindCtx(s, c));
  if (round.type === "final") qs = finalDecorateInit(qs);

  return ok({
    ...s,
    status: "question_shown",
    roundState,
    currentQuestionId: found.question.id,
    timerEndsAt: null,
    played: [...s.played, found.question.id],
    questionStates: { ...s.questionStates, [found.question.id]: qs },
  });
};

const startTimerApply: Apply = (s, _p, c) => {
  const found = findQuestion(c.game, s.currentQuestionId);
  if (!found) return fail("INVALID_TRANSITION", "Нет открытого вопроса");
  if (s.questionStates[found.question.id]?.phase !== "play") {
    return fail("INVALID_TRANSITION", "Таймер нельзя запустить в фазе prepare: сначала begin_play");
  }
  const limit = found.question.timeLimitSec ?? getKind(found.question.kind).defaultTimeLimitSec?.(found.question) ?? null;
  if (!limit) return fail("NO_TIMER", "У вопроса не задан лимит времени");
  return ok({ ...s, status: "timer_running", timerEndsAt: new Date(c.now.getTime() + limit * 1000).toISOString() });
};

const revealAnswerApply: Apply = (s) => ok({ ...s, status: "answer_revealed", timerEndsAt: null });

const setActiveApply: Apply = (s, payload, c) => {
  const parsed = z.object({ participantId: z.uuid().nullable() }).safeParse(payload);
  if (!parsed.success) return zodFail(parsed.error);
  const id = parsed.data.participantId;
  if (id && !c.players.some((p) => p.id === id)) return fail("PARTICIPANT_NOT_FOUND", "Этого игрока нет в сессии");
  // на поле наказаний смена активного игрока меняет и того, кого наказывают
  const punishment = s.status === "punishment_board" && s.punishment ? { ...s.punishment, participantId: id } : s.punishment;
  return ok({ ...s, activeParticipantId: id, punishment });
};

const finishApply: Apply = (s) => ok({ ...s, timerEndsAt: null });

const beginPlayApply: Apply = (s, _p, c) => {
  const found = findQuestion(c.game, s.currentQuestionId);
  if (!found) return fail("INVALID_TRANSITION", "Нет открытого вопроса");
  const qs = s.questionStates[found.question.id];
  if (qs?.phase !== "prepare") return fail("INVALID_TRANSITION", "Вопрос не в фазе prepare");
  const reason =
    found.round.type === "final"
      ? finalCanBeginPlay(qs, { finalists: s.roundState.finalists ?? [] })
      : getKind(found.question.kind).canBeginPlay?.(found.question, qs) ?? null;
  if (reason) return fail("NOT_READY", reason);
  return ok({ ...s, questionStates: { ...s.questionStates, [found.question.id]: { ...qs, phase: "play" } } });
};

const selectFinalistsApply: Apply = (s, payload, c) => {
  const round = currentRound(s, c.game);
  if (!round || round.type !== "final") return fail("INVALID_TRANSITION", "select_finalists доступна только в раунде final");
  const parsed = z.object({ participantIds: z.array(z.uuid()).min(1) }).safeParse(payload);
  if (!parsed.success) return zodFail(parsed.error);
  const ids = [...new Set(parsed.data.participantIds)];
  if (ids.some((id) => !c.players.some((p) => p.id === id))) return fail("PARTICIPANT_NOT_FOUND", "Среди финалистов есть игрок, которого нет в сессии");
  return ok({ ...s, roundState: { ...s.roundState, finalists: ids } });
};

const eliminateThemeApply: Apply = (s, payload, c) => {
  const round = currentRound(s, c.game);
  if (!round || round.type !== "final" || finalCfg(round).mode !== "elimination") {
    return fail("INVALID_TRANSITION", "eliminate_theme доступна только в раунде final с mode=elimination");
  }
  const parsed = z.object({ themeId: z.uuid() }).safeParse(payload);
  if (!parsed.success) return zodFail(parsed.error);
  const themeId = parsed.data.themeId;
  if (!round.themes.some((t) => t.id === themeId)) return fail("VALIDATION_ERROR", "Тема не найдена в текущем раунде");
  if (s.roundState.eliminatedThemeIds.includes(themeId)) return fail("INVALID_TRANSITION", "Тема уже вычеркнута");
  if (remainingThemes(round, s).length <= 1) return fail("INVALID_TRANSITION", "Нельзя вычеркнуть последнюю тему");
  return ok({ ...s, roundState: { ...s.roundState, eliminatedThemeIds: [...s.roundState.eliminatedThemeIds, themeId] } });
};

export const TRANSITIONS: Record<string, Transition> = {
  start:            { from: ["idle"], to: "intro", apply: startApply },
  next_round:       { from: ["intro", "board"], to: "round_intro", apply: nextRoundApply },
  goto_round:       { from: ["intro", "round_intro", "board"], to: "round_intro", apply: gotoRoundApply },
  show_board:       { from: ["round_intro", "answer_revealed", "punishment_board", "punishment_shown"], to: "board", apply: showBoardApply },
  open_question:    { from: ["board"], to: "question_shown", apply: openQuestionApply },
  start_timer:      { from: ["question_shown"], to: "timer_running", apply: startTimerApply },
  reveal_answer:    { from: ["question_shown", "timer_running"], to: "answer_revealed", apply: revealAnswerApply },
  set_active:       { from: ["board", "question_shown", "timer_running", "answer_revealed", "punishment_board"], to: "same", apply: setActiveApply },
  finish:           { from: ALL_BUT_IDLE, to: "finished", apply: finishApply },
  begin_play:       { from: ["question_shown"], to: "same", apply: beginPlayApply },
  select_finalists: { from: ["round_intro", "board"], to: "same", apply: selectFinalistsApply },
  eliminate_theme:  { from: ["board"], to: "same", apply: eliminateThemeApply },
  open_punishments:      { from: WITH_QUESTION, to: "punishment_board", apply: openPunishmentsApply },
  open_punishment:       { from: ["punishment_board"], to: "punishment_shown", apply: openPunishmentApply },
  open_super_punishment: { from: WITH_QUESTION, to: "punishment_shown", apply: openSuperPunishmentApply },
  restore_question:      { from: ["board", "round_intro"], to: "same", apply: restoreQuestionApply },
  restore_punishment:    { from: ["board", "punishment_board"], to: "same", apply: restorePunishmentApply },
};

export const CORE_COMMANDS = Object.keys(TRANSITIONS);

// ───────────────────────────── Команды механик ─────────────────────────────

function mechanicCommand(s: EngineState, cmd: EngineCommand, c: EngineContext): EngineResult {
  const found = findQuestion(c.game, s.currentQuestionId);
  const invalid = (msg: string) => fail("INVALID_TRANSITION", msg, { status: s.status });
  if (!found || !["question_shown", "timer_running"].includes(s.status)) {
    return invalid(`Команда ${cmd.type} недоступна в статусе ${s.status}`);
  }
  const { round, question } = found;
  const kind: QuestionKind = getKind(question.kind);
  const finalExtra = { finalists: s.roundState.finalists ?? [] };

  // сначала надстройка раунда (final: set_stake), затем сама механика
  const viaRound = round.type === "final" && cmd.type in finalCommandRules;
  const rule: CommandRule | undefined = viaRound ? finalCommandRules[cmd.type] : kind.commandRules[cmd.type];
  if (!rule) return invalid(`Команда ${cmd.type} не относится к механике ${question.kind}`);

  const allowed = rule.statuses ?? (rule.phase === "prepare" ? ["question_shown"] : ["question_shown", "timer_running"]);
  if (!allowed.includes(s.status)) return invalid(`Команда ${cmd.type} недоступна в статусе ${s.status}`);
  const qs = s.questionStates[question.id];
  if (!qs || qs.phase !== rule.phase) return invalid(`Команда ${cmd.type} допустима только в фазе ${rule.phase}`);

  try {
    const ctx = kindCtx(s, c);
    const next = viaRound ? finalSetStake(qs, cmd.payload, ctx, finalExtra) : kind.commands[cmd.type](qs, cmd.payload, ctx, question);
    let activeParticipantId = s.activeParticipantId;
    if (!viaRound) {
      const forced = kind.activeParticipant?.(question, next);
      if (forced) activeParticipantId = forced;
    }
    return ok({ ...s, activeParticipantId, questionStates: { ...s.questionStates, [question.id]: next } });
  } catch (e) {
    if (e instanceof KindError) {
      return fail(e.code === "NOT_READY" ? "NOT_READY" : e.code, e.message, { status: s.status, ...e.details });
    }
    throw e;
  }
}

// ───────────────────────────── Точка входа ─────────────────────────────

export function applyCommand(state: EngineState, cmd: EngineCommand, ctx: EngineContext): EngineResult {
  const t = TRANSITIONS[cmd.type];
  if (!t) return mechanicCommand(state, cmd, ctx);
  if (!t.from.includes(state.status)) {
    return fail("INVALID_TRANSITION", `Команда ${cmd.type} недоступна в статусе ${state.status}`, { status: state.status });
  }
  const res = t.apply(state, cmd.payload, ctx);
  if (!res.ok) return res;
  return ok(t.to === "same" ? res.state : { ...res.state, status: t.to });
}

// ───────────────────────────── Проекция и очки вопроса ─────────────────────────────

export function questionView(round: RoundModel, q: QuestionModel, qs: Record<string, any>, s: EngineState, role: Role) {
  const view = getKind(q.kind).project(q, qs, { role, status: s.status }) as Record<string, unknown>;
  if (round.type !== "final") return view;
  return { ...view, final: finalProject(qs, { role, status: s.status }, { finalists: s.roundState.finalists ?? [] }) };
}

export function questionPoints(round: RoundModel, q: QuestionModel, qs: Record<string, any>, s: EngineState) {
  const base = getKind(q.kind).points(q, qs, { activeParticipantId: s.activeParticipantId });
  return round.type === "final" ? finalPoints(q, qs, s.activeParticipantId, base) : base;
}
