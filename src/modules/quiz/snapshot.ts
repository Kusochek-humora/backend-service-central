// Снимок состояния сессии. Чистая функция: данные ей приносит сервис.
// Один формат для всех клиентов, но экран не получает ничего лишнего: ответов, заметок, содержимого сетки.

import {
  EngineState,
  GameModel,
  RoundModel,
  currentRound,
  findPunishment,
  findQuestion,
  nextRoundOf,
  questionPoints,
  questionView,
} from "./engine";
import { Block, Role, SessionStatus } from "./kinds/types";
import { RoundType, computeFinalists, finalRoundSettings } from "./rounds";
import { collectMediaIds } from "./mediaIds";

export type SnapshotRole = Role;

export interface PlayerRow {
  id: string;
  name: string;
  color: string;
  photo: string | null;
  score: number;
  order: number;
}

export interface SnapshotInput {
  sessionId: string;
  version: number;
  hostName: string | null;
  state: EngineState;
  game: GameModel;
  players: PlayerRow[];
  /** id → { type, url } для всех файлов игры и фото игроков */
  mediaById: Map<string, { type: string; url: string }>;
  canBack: boolean;
  now: Date;
}

export interface SessionSnapshot {
  sessionId: string;
  version: number;
  status: SessionStatus;
  /** ISO — чтобы экран мог вычислить сдвиг своих часов */
  serverTime: string;
  timerEndsAt: string | null;
  hostName: string | null;
  round: {
    id: string; title: string; description: string; order: number; total: number;
    type: RoundType; settings: Record<string, unknown>;
  } | null;
  board: {
    themes: {
      id: string; title: string;
      /** только раунд final, режим elimination */
      eliminated?: boolean;
      cells: { questionId: string; price: number; played: boolean;
        /** только host: что откроется */
        question?: { kind: string; title: string; content: Block[]; answerContent: Block[]; comment: string } }[];
    }[];
  } | null;
  question: {
    id: string; kind: string; title: string; price: number; timeLimitSec: number | null; themeId: string; themeTitle: string;
    phase: "prepare" | "play";
    /** блоки вопроса; в фазе prepare для screen пусто */
    content: Block[];
    /** ответ реестра механик: project() */
    view: unknown;
    /** для screen только при answer_revealed */
    answerContent?: Block[];
    /** только host */
    pointsIfCorrect?: number;
    pointsIfWrong?: number;
    comment?: string;
  } | null;
  /** «На слабо»: поле наказаний в статусах punishment_board и punishment_shown */
  punishments: {
    categories: { id: string; title: string;
      cells: { punishmentId: string; price: number; played: boolean; punishment?: { title: string; description: string } }[] }[];
  } | null;
  /** карточка наказания, только в punishment_shown */
  punishment: {
    id: string; kind: "regular" | "super"; title: string; description: string; price: number | null;
    participantId: string | null; forQuestionId: string | null; mediaId?: string;
    /** только host: очки за выполнение */
    pointsIfDone?: number | null;
  } | null;
  /** только host: цена вопроса, за который наказывают */
  suggestedPunishmentPrice?: number;
  /** только host, раунд super */
  superPunishments?: { id: string; title: string; description: string; played: boolean }[];
  /** раунд final: выбранные финалисты (null — ещё не выбраны) */
  finalists: string[] | null;
  /** только host, раунд final, пока финалисты не выбраны: кого предлагает правило */
  suggestedFinalists?: string[];
  activeParticipantId: string | null;
  /** по слотам (order), не по рейтингу; игроков может быть сколько угодно */
  players: PlayerRow[];
  /** mediaId → файл для всех mediaId, встречающихся в снимке */
  media: Record<string, { type: string; url: string }>;
  // только host:
  canBack?: boolean;
  nextRoundAvailable?: boolean;
}

const BOARD_STATUSES: SessionStatus[] = ["round_intro", "board", "question_shown", "timer_running", "answer_revealed"];
const QUESTION_STATUSES: SessionStatus[] = ["question_shown", "timer_running", "answer_revealed"];

function buildBoard(round: RoundModel, s: EngineState, role: Role): NonNullable<SessionSnapshot["board"]> {
  const elimination = round.type === "final" && finalRoundSettings.parse(round.settings).mode === "elimination";
  return {
    themes: round.themes.map((t) => ({
      id: t.id,
      title: t.title,
      ...(elimination ? { eliminated: s.roundState.eliminatedThemeIds.includes(t.id) } : {}),
      cells: t.questions.map((q) => ({
        questionId: q.id,
        price: q.price,
        played: s.played.includes(q.id),
        ...(role === "host" ? { question: { kind: q.kind, title: q.title ?? "", content: q.content, answerContent: q.answerContent, comment: q.comment } } : {}),
      })),
    })),
  };
}

function buildPunishmentBoard(game: GameModel, s: EngineState, role: Role): NonNullable<SessionSnapshot["punishments"]> {
  return {
    categories: (game.punishmentCategories ?? []).map((c) => ({
      id: c.id,
      title: c.title,
      cells: c.punishments.map((p) => ({
        punishmentId: p.id,
        price: p.price,
        played: s.playedPunishments.includes(p.id),
        // названия и описания экран не видит, пока карточка не открыта
        ...(role === "host" ? { punishment: { title: p.title, description: p.description } } : {}),
      })),
    })),
  };
}

export function buildSnapshot(input: SnapshotInput, role: Role): SessionSnapshot {
  const { state, game } = input;
  const round = currentRound(state, game);
  const found = QUESTION_STATUSES.includes(state.status) ? findQuestion(game, state.currentQuestionId) : null;
  const qs = found ? state.questionStates[found.question.id] : undefined;

  let question: SessionSnapshot["question"] = null;
  if (found && qs) {
    const { question: q, theme, round: qRound } = found;
    const host = role === "host";
    const phase = qs.phase as "prepare" | "play";
    const points = host ? questionPoints(qRound, q, qs, state) : null;
    question = {
      id: q.id, kind: q.kind, title: q.title ?? "", price: q.price, timeLimitSec: q.timeLimitSec,
      themeId: theme.id, themeTitle: theme.title, phase,
      content: !host && phase === "prepare" ? [] : q.content,
      view: questionView(qRound, q, qs, state, role),
      ...(host || state.status === "answer_revealed" ? { answerContent: q.answerContent } : {}),
      ...(host ? { pointsIfCorrect: points!.ifCorrect, pointsIfWrong: points!.ifWrong, comment: q.comment } : {}),
    };
  }

  const isFinal = round?.type === "final";
  const inPunishment = state.status === "punishment_board" || state.status === "punishment_shown";
  const card = state.status === "punishment_shown" && state.punishment ? findPunishment(game, state.punishment) : null;
  const snapshot: SessionSnapshot = {
    sessionId: input.sessionId,
    version: input.version,
    status: state.status,
    serverTime: input.now.toISOString(),
    timerEndsAt: state.timerEndsAt,
    hostName: input.hostName,
    round: round
      ? { id: round.id, title: round.title, description: round.description, order: round.order, total: game.rounds.length, type: round.type, settings: round.settings }
      : null,
    board: round && BOARD_STATUSES.includes(state.status) ? buildBoard(round, state, role) : null,
    question,
    punishments: inPunishment ? buildPunishmentBoard(game, state, role) : null,
    punishment: card
      ? {
          id: card.id,
          kind: state.punishment!.kind,
          title: card.title,
          description: card.description,
          price: card.price,
          participantId: state.punishment!.participantId,
          forQuestionId: state.punishment!.forQuestionId,
          ...(card.mediaId ? { mediaId: card.mediaId } : {}),
          ...(role === "host" ? { pointsIfDone: card.price } : {}),
        }
      : null,
    finalists: isFinal ? state.roundState.finalists : null,
    activeParticipantId: state.activeParticipantId,
    players: input.players,
    media: {},
  };

  if (role === "host") {
    snapshot.canBack = input.canBack;
    if (inPunishment) {
      const forQuestion = findQuestion(game, state.punishment?.forQuestionId ?? null);
      if (forQuestion) snapshot.suggestedPunishmentPrice = forQuestion.question.price;
    }
    if (round?.type === "super") {
      snapshot.superPunishments = (game.superPunishments ?? []).map((p) => ({
        id: p.id, title: p.title, description: p.description, played: state.playedPunishments.includes(p.id),
      }));
    }
    snapshot.nextRoundAvailable = state.status !== "finished" && nextRoundOf(state, game) !== null;
    if (isFinal && !state.roundState.finalists) {
      snapshot.suggestedFinalists = computeFinalists(
        finalRoundSettings.parse(round!.settings).finalists,
        input.players.map((p) => ({ id: p.id, score: p.score })),
      );
    }
  }

  // словарь файлов: только те mediaId, что реально попали в снимок
  for (const id of collectMediaIds(snapshot.question, snapshot.board, snapshot.punishment)) {
    const m = input.mediaById.get(id);
    if (m) snapshot.media[id] = m;
  }
  return snapshot;
}
