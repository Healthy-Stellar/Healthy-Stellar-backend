import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddBreakGlassTenant1797100000000 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    // Legacy rows have no verified tenant provenance and remain outside tenant queries.
    await runner.query('ALTER TABLE "break_glass_accesses" ADD COLUMN "tenant_id" uuid');
    await runner.query('CREATE INDEX "IDX_break_glass_tenant" ON "break_glass_accesses" ("tenant_id")');
  }

  async down(runner: QueryRunner): Promise<void> {
    await runner.query('DROP INDEX "IDX_break_glass_tenant"');
    await runner.query('ALTER TABLE "break_glass_accesses" DROP COLUMN "tenant_id"');
  }
}
