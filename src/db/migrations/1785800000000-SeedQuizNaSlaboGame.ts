import { MigrationInterface, QueryRunner } from "typeorm";
import { seedNaSlabo } from "../seeds/seed-na-slabo";

/**
 * Демо-игра «На слабо» появляется сама при деплое, как игра «Тіко: Своя игра».
 * Если игра kind=na_slabo уже есть, ничего не делает. down() пользовательские игры не удаляет.
 */
export class SeedQuizNaSlaboGame1785800000000 implements MigrationInterface {
  public async up(q: QueryRunner): Promise<void> {
    await seedNaSlabo(q.manager);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`DELETE FROM "quiz_games" WHERE "kind" = 'na_slabo' AND "title" = 'На слабо: демо'`);
  }
}
