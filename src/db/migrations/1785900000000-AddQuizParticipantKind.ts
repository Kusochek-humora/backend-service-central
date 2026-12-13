import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Игроки делятся по шоу. Существующие остаются за «Тіко» (standard),
 * кроме тех, кто играл только в «На слабо». Никого не удаляет.
 */
export class AddQuizParticipantKind1785900000000 implements MigrationInterface {
  public async up(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE "quiz_participants" ADD COLUMN IF NOT EXISTS "kind" VARCHAR NOT NULL DEFAULT 'standard' CHECK ("kind" IN ('standard', 'na_slabo'))`);
    await q.query(`
      UPDATE "quiz_participants" p SET "kind" = 'na_slabo'
      WHERE EXISTS (SELECT 1 FROM "quiz_session_participants" sp JOIN "quiz_sessions" s ON s.id = sp."sessionId"
                    JOIN "quiz_games" g ON g.id = s."gameId" WHERE sp."participantId" = p.id AND g.kind = 'na_slabo')
        AND NOT EXISTS (SELECT 1 FROM "quiz_session_participants" sp JOIN "quiz_sessions" s ON s.id = sp."sessionId"
                    JOIN "quiz_games" g ON g.id = s."gameId" WHERE sp."participantId" = p.id AND g.kind = 'standard')`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE "quiz_participants" DROP COLUMN IF EXISTS "kind"`);
  }
}
