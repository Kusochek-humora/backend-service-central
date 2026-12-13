import { MigrationInterface, QueryRunner } from "typeorm";

// Шоу «На слабо»: games.kind, наказания, раунд super, статусы punishment_*, очки kind=punishment.
// Только добавления: существующие игры получают kind='standard', старые данные не меняются.
export class AddNaSlabo1785700000000 implements MigrationInterface {
  public async up(q: QueryRunner): Promise<void> {
    const ts = `TIMESTAMPTZ NOT NULL DEFAULT NOW()`;

    await q.query(`ALTER TABLE "quiz_games" ADD COLUMN IF NOT EXISTS "kind" VARCHAR NOT NULL DEFAULT 'standard'`);

    await q.query(`ALTER TABLE "quiz_rounds" DROP CONSTRAINT IF EXISTS "quiz_rounds_type_check"`);
    await q.query(`ALTER TABLE "quiz_rounds" ADD CONSTRAINT "quiz_rounds_type_check" CHECK ("type" IN ('standard', 'final', 'super'))`);

    await q.query(`ALTER TABLE "quiz_sessions" DROP CONSTRAINT IF EXISTS "quiz_sessions_status_check"`);
    await q.query(`ALTER TABLE "quiz_sessions" ADD CONSTRAINT "quiz_sessions_status_check" CHECK ("status" IN
      ('idle','intro','round_intro','board','question_shown','timer_running','answer_revealed','punishment_board','punishment_shown','finished'))`);
    // кого наказываем, за какой вопрос и какая карточка открыта
    await q.query(`ALTER TABLE "quiz_sessions" ADD COLUMN IF NOT EXISTS "punishment" JSONB`);

    await q.query(`ALTER TABLE "quiz_score_events" DROP CONSTRAINT IF EXISTS "quiz_score_events_kind_check"`);
    await q.query(`ALTER TABLE "quiz_score_events" ADD CONSTRAINT "quiz_score_events_kind_check" CHECK ("kind" IN
      ('correct', 'wrong', 'bonus', 'penalty', 'manual', 'punishment'))`);
    await q.query(`ALTER TABLE "quiz_score_events" ADD COLUMN IF NOT EXISTS "punishmentId" UUID`);

    await q.query(`
      CREATE TABLE IF NOT EXISTS "quiz_punishment_categories" (
        "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        "gameId" UUID NOT NULL REFERENCES "quiz_games"("id") ON DELETE CASCADE,
        "order" INT NOT NULL DEFAULT 0,
        "title" VARCHAR NOT NULL,
        "createdAt" ${ts}, "updatedAt" ${ts}
      )`);
    await q.query(`
      CREATE TABLE IF NOT EXISTS "quiz_punishments" (
        "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        "categoryId" UUID NOT NULL REFERENCES "quiz_punishment_categories"("id") ON DELETE CASCADE,
        "order" INT NOT NULL DEFAULT 0,
        "price" INT NOT NULL CHECK ("price" > 0),
        "title" VARCHAR NOT NULL,
        "description" TEXT NOT NULL DEFAULT '',
        "mediaId" UUID REFERENCES "quiz_media"("id") ON DELETE RESTRICT,
        "createdAt" ${ts}, "updatedAt" ${ts}
      )`);
    await q.query(`
      CREATE TABLE IF NOT EXISTS "quiz_super_punishments" (
        "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        "gameId" UUID NOT NULL REFERENCES "quiz_games"("id") ON DELETE CASCADE,
        "order" INT NOT NULL DEFAULT 0,
        "title" VARCHAR NOT NULL,
        "description" TEXT NOT NULL DEFAULT '',
        "mediaId" UUID REFERENCES "quiz_media"("id") ON DELETE RESTRICT,
        "price" INT CHECK ("price" > 0),
        "createdAt" ${ts}, "updatedAt" ${ts}
      )`);
    await q.query(`
      CREATE TABLE IF NOT EXISTS "quiz_session_played_punishments" (
        "sessionId" UUID NOT NULL REFERENCES "quiz_sessions"("id") ON DELETE CASCADE,
        "punishmentId" UUID NOT NULL,
        PRIMARY KEY ("sessionId", "punishmentId")
      )`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP TABLE IF EXISTS "quiz_session_played_punishments"`);
    await q.query(`DROP TABLE IF EXISTS "quiz_super_punishments"`);
    await q.query(`DROP TABLE IF EXISTS "quiz_punishments"`);
    await q.query(`DROP TABLE IF EXISTS "quiz_punishment_categories"`);
    // откат ограничений возможен, только если нет данных «На слабо»
    await q.query(`DELETE FROM "quiz_games" WHERE "kind" = 'na_slabo'`);
    await q.query(`ALTER TABLE "quiz_games" DROP COLUMN IF EXISTS "kind"`);
    await q.query(`ALTER TABLE "quiz_sessions" DROP COLUMN IF EXISTS "punishment"`);
    await q.query(`ALTER TABLE "quiz_score_events" DROP COLUMN IF EXISTS "punishmentId"`);
  }
}
