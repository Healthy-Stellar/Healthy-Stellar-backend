import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * WHO Surgical Safety Checklist phases (#1531).
 *
 * `surgical_checklists` (created in 1782560900000) held one checklist per
 * case. The checklist is now recorded per WHO phase (SIGN_IN, TIME_OUT,
 * SIGN_OUT), so this migration:
 *  - adds `phase` (backfilling existing rows as SIGN_IN) and `tenantId`
 *  - replaces the unique index on surgicalCaseId with one on
 *    (surgicalCaseId, phase)
 *
 * Existing complete checklists count only as SIGN_IN, so a case that has one
 * still needs a TIME_OUT before startSurgery lets it proceed.
 */
export class AddPhaseAndTenantToSurgicalChecklists1798000000001 implements MigrationInterface {
  name = 'AddPhaseAndTenantToSurgicalChecklists1798000000001';

  async up(queryRunner: QueryRunner): Promise<void> {
    if (!(await queryRunner.hasTable('surgical_checklists'))) return;

    await queryRunner.query(`
      DO $$ BEGIN
        CREATE TYPE "surgical_checklists_phase_enum" AS ENUM ('SIGN_IN', 'TIME_OUT', 'SIGN_OUT');
      EXCEPTION WHEN duplicate_object THEN NULL;
      END $$;
    `);

    await queryRunner.query(`
      ALTER TABLE "surgical_checklists"
        ADD COLUMN IF NOT EXISTS "phase" "surgical_checklists_phase_enum" NOT NULL DEFAULT 'SIGN_IN',
        ADD COLUMN IF NOT EXISTS "tenantId" character varying
    `);
    // The default only existed to backfill current rows; new rows must name a phase.
    await queryRunner.query(`ALTER TABLE "surgical_checklists" ALTER COLUMN "phase" DROP DEFAULT`);

    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_surgical_checklists_surgicalCaseId"`);
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "IDX_surgical_checklists_case_phase"
        ON "surgical_checklists" ("surgicalCaseId", "phase")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_surgical_checklists_tenantId"
        ON "surgical_checklists" ("tenantId")
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    if (!(await queryRunner.hasTable('surgical_checklists'))) return;

    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_surgical_checklists_tenantId"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_surgical_checklists_case_phase"`);
    // Only one checklist per case fits the old schema: keep SIGN_IN rows.
    await queryRunner.query(`DELETE FROM "surgical_checklists" WHERE "phase" <> 'SIGN_IN'`);
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "IDX_surgical_checklists_surgicalCaseId"
        ON "surgical_checklists" ("surgicalCaseId")
    `);
    await queryRunner.query(`
      ALTER TABLE "surgical_checklists"
        DROP COLUMN IF EXISTS "tenantId",
        DROP COLUMN IF EXISTS "phase"
    `);
    await queryRunner.query(`DROP TYPE IF EXISTS "surgical_checklists_phase_enum"`);
  }
}
