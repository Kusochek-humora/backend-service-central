import { MigrationInterface, QueryRunner } from "typeorm";

/** Название вопроса. Пустое у уже созданных вопросов. */
export class AddQuizQuestionTitle1785750000000 implements MigrationInterface {
  public async up(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE "quiz_questions" ADD COLUMN IF NOT EXISTS "title" VARCHAR NOT NULL DEFAULT ''`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE "quiz_questions" DROP COLUMN IF EXISTS "title"`);
  }
}
