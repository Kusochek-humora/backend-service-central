// «На слабо»: поле наказаний (категории → наказания с ценой) и супернаказания. Всё принадлежит игре.
import { FastifyInstance } from "fastify";
import { EntityManager } from "typeorm";
import { z } from "zod";
import { AppDataSource } from "../../db/data-source";
import { QuizGame, QuizPunishment, QuizPunishmentCategory, QuizSuperPunishment } from "../../db/entities/quiz/quiz.entity";
import { QuizAuth } from "./auth";
import { bearerAuth, idParams, notFound, validationError } from "./common";
import { requireMedia } from "./media.service";
import { assertGameEditable, touchGame } from "./repo";
import { docSchema, parseWith, patchWith, skipAjv } from "./validation";

export const MAX_CATEGORIES = 6;
export const MAX_PUNISHMENTS = 10;

const categoryInput = z.object({ title: z.string().min(1).max(200) });
const punishmentInput = z.object({
  price: z.number().int().positive(),
  title: z.string().min(1).max(200),
  description: z.string().max(3000).default(""),
  /** любой тип медиа из POST /media */
  mediaId: z.uuid().nullable().default(null),
});
const superInput = z.object({
  title: z.string().min(1).max(200),
  description: z.string().max(3000).default(""),
  mediaId: z.uuid().nullable().default(null),
  /** если задана, за выполнение начисляются очки */
  price: z.number().int().positive().nullable().default(null),
});
const orderInput = z.object({ ids: z.array(z.uuid()).min(1) });

async function nextOrder(em: EntityManager, table: string, col: string, id: string) {
  const [row] = await em.query(`SELECT COALESCE(MAX("order"), -1) + 1 AS n, COUNT(*)::int AS c FROM ${table} WHERE "${col}" = $1`, [id]);
  return { order: Number(row.n), count: Number(row.c) };
}

async function applyOrder(em: EntityManager, table: string, col: string, ownerId: string, ids: string[]) {
  const rows: { id: string }[] = await em.query(`SELECT id FROM ${table} WHERE "${col}" = $1`, [ownerId]);
  const existing = rows.map((r) => r.id);
  const same = ids.length === existing.length && new Set(ids).size === ids.length && ids.every((i) => existing.includes(i));
  if (!same) throw validationError("ids должны содержать ровно все существующие элементы без повторов");
  for (let i = 0; i < ids.length; i++) await em.query(`UPDATE ${table} SET "order" = $1, "updatedAt" = NOW() WHERE id = $2`, [i, ids[i]]);
}

export async function quizPunishmentRoutes(app: FastifyInstance, auth: QuizAuth) {
  const adminOnly = auth.guard(["admin"]);
  const db = () => AppDataSource.manager;

  const editableGame = async (gameId: string) => {
    if (!(await db().findOneBy(QuizGame, { id: gameId }))) throw notFound("Игра");
    await assertGameEditable(gameId);
    return gameId;
  };
  const category = async (id: string) => {
    const c = await db().findOneBy(QuizPunishmentCategory, { id });
    if (!c) throw notFound("Категория наказаний");
    await assertGameEditable(c.gameId);
    return c;
  };
  const punishment = async (id: string) => {
    const p = await db().findOneBy(QuizPunishment, { id });
    if (!p) throw notFound("Наказание");
    return { p, c: await category(p.categoryId) };
  };
  const superPunishment = async (id: string) => {
    const s = await db().findOneBy(QuizSuperPunishment, { id });
    if (!s) throw notFound("Супернаказание");
    await assertGameEditable(s.gameId);
    return s;
  };
  const checkMedia = async (mediaId: string | null | undefined) => {
    if (mediaId) await requireMedia([mediaId]);
  };

  const opts = (tag: string, summary: string, body?: z.ZodType) => ({
    ...(body ? skipAjv : {}),
    schema: { tags: [tag], summary, ...bearerAuth, params: idParams, ...(body ? { body: docSchema(body) } : {}) },
    preHandler: adminOnly,
  });
  const CAT = "Quiz Punishments";

  // ── Категории ──
  app.post("/games/:id/punishment-categories", opts(CAT, `Добавить категорию наказаний (до ${MAX_CATEGORIES})`, categoryInput), async (request, reply) => {
    const gameId = await editableGame((request.params as { id: string }).id);
    const body = parseWith(categoryInput, request.body);
    const { order, count } = await nextOrder(db(), "quiz_punishment_categories", "gameId", gameId);
    if (count >= MAX_CATEGORIES) throw validationError(`Категорий в игре не больше ${MAX_CATEGORIES}`);
    const row = await db().save(QuizPunishmentCategory, db().create(QuizPunishmentCategory, { gameId, order, title: body.title }));
    await touchGame(db(), gameId);
    return reply.status(201).send({ ...row, punishments: [] });
  });

  app.patch("/punishment-categories/:id", opts(CAT, "Переименовать категорию", categoryInput), async (request) => {
    const c = await category((request.params as { id: string }).id);
    c.title = parseWith(categoryInput, request.body).title;
    await touchGame(db(), c.gameId);
    return db().save(QuizPunishmentCategory, c);
  });

  app.delete("/punishment-categories/:id", opts(CAT, "Удалить категорию с наказаниями"), async (request) => {
    const c = await category((request.params as { id: string }).id);
    await db().delete(QuizPunishmentCategory, { id: c.id });
    await touchGame(db(), c.gameId);
    return { ok: true };
  });

  app.put("/games/:id/punishment-categories/order", opts(CAT, "Порядок категорий: { ids } со всеми категориями игры", orderInput), async (request) => {
    const gameId = await editableGame((request.params as { id: string }).id);
    const { ids } = parseWith(orderInput, request.body);
    await AppDataSource.transaction((em) => applyOrder(em, "quiz_punishment_categories", "gameId", gameId, ids));
    return { ok: true };
  });

  // ── Наказания ──
  app.post("/punishment-categories/:id/punishments", opts(CAT, `Добавить наказание в категорию (до ${MAX_PUNISHMENTS})`, punishmentInput), async (request, reply) => {
    const c = await category((request.params as { id: string }).id);
    const body = parseWith(punishmentInput, request.body);
    await checkMedia(body.mediaId);
    const { order, count } = await nextOrder(db(), "quiz_punishments", "categoryId", c.id);
    if (count >= MAX_PUNISHMENTS) throw validationError(`Наказаний в категории не больше ${MAX_PUNISHMENTS}`);
    const row = await db().save(QuizPunishment, db().create(QuizPunishment, { ...body, categoryId: c.id, order }));
    await touchGame(db(), c.gameId);
    return reply.status(201).send(row);
  });

  app.patch("/punishments/:id", opts(CAT, "Изменить наказание", punishmentInput.partial()), async (request) => {
    const { p, c } = await punishment((request.params as { id: string }).id);
    const patch = patchWith(punishmentInput, request.body);
    await checkMedia(patch.mediaId);
    Object.assign(p, patch);
    await touchGame(db(), c.gameId);
    return db().save(QuizPunishment, p);
  });

  app.delete("/punishments/:id", opts(CAT, "Удалить наказание"), async (request) => {
    const { p, c } = await punishment((request.params as { id: string }).id);
    await db().delete(QuizPunishment, { id: p.id });
    await touchGame(db(), c.gameId);
    return { ok: true };
  });

  app.put("/punishment-categories/:id/punishments/order", opts(CAT, "Порядок наказаний в категории: { ids }", orderInput), async (request) => {
    const c = await category((request.params as { id: string }).id);
    const { ids } = parseWith(orderInput, request.body);
    await AppDataSource.transaction((em) => applyOrder(em, "quiz_punishments", "categoryId", c.id, ids));
    return { ok: true };
  });

  // ── Супернаказания ──
  app.post("/games/:id/super-punishments", opts(CAT, "Добавить супернаказание", superInput), async (request, reply) => {
    const gameId = await editableGame((request.params as { id: string }).id);
    const body = parseWith(superInput, request.body);
    await checkMedia(body.mediaId);
    const { order } = await nextOrder(db(), "quiz_super_punishments", "gameId", gameId);
    const row = await db().save(QuizSuperPunishment, db().create(QuizSuperPunishment, { ...body, gameId, order }));
    await touchGame(db(), gameId);
    return reply.status(201).send(row);
  });

  app.patch("/super-punishments/:id", opts(CAT, "Изменить супернаказание", superInput.partial()), async (request) => {
    const s = await superPunishment((request.params as { id: string }).id);
    const patch = patchWith(superInput, request.body);
    await checkMedia(patch.mediaId);
    Object.assign(s, patch);
    await touchGame(db(), s.gameId);
    return db().save(QuizSuperPunishment, s);
  });

  app.delete("/super-punishments/:id", opts(CAT, "Удалить супернаказание"), async (request) => {
    const s = await superPunishment((request.params as { id: string }).id);
    await db().delete(QuizSuperPunishment, { id: s.id });
    await touchGame(db(), s.gameId);
    return { ok: true };
  });

  app.put("/games/:id/super-punishments/order", opts(CAT, "Порядок супернаказаний: { ids }", orderInput), async (request) => {
    const gameId = await editableGame((request.params as { id: string }).id);
    const { ids } = parseWith(orderInput, request.body);
    await AppDataSource.transaction((em) => applyOrder(em, "quiz_super_punishments", "gameId", gameId, ids));
    return { ok: true };
  });
}
