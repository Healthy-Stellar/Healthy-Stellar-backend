import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * WHO surgical safety checklist phases (#1531).
 *
 * AddSurgeonRoleAndSurgicalChecklist1782560900000 created `surgical_checklists`
 * with one checklist per case. The WHO checklist has three pauses (sign-in,
 * time-out, sign-out), so a case now has one row per phase:
 *
 * - phase: SIGN_IN | TIME_OUT | SIGN_OUT. Existing rows predate phases and
 *   held the pre-incision checklist, so they become SIGN_IN.
 * - tenantId: owning tenant, nullable so existing rows stay valid.
 * - The unique index on (surgicalCaseId) is replaced by a unique index on
 *   (surgicalCaseId, phase). The new index is created first, so a case can
 *   never have two checklists for one phase.
 */
export class AddPhaseAndTenantToSurgicalChecklists1798000000001 implements MigrationInterface {
  name = 'AddPhaseAndTenantToSurgicalChecklists1798000000001';

  async up(queryRunner: QueryRunner): Promise<void> {
    if (!(await queryRunner.hasTable('surgical_checklists'))) return;

    await queryRunner.query(`
      ALTER TABLE "surgical_checklists"
        ADD COLUMN IF NOT EXISTS "phase" character varying(16) NOT NULL DEFAULT 'SIGN_IN',
        ADD COLUMN IF NOT EXISTS "tenantId" character varying NULL
    `);
    // The default only backfills existing rows; new rows must name their phase.
    await queryRunner.query(`ALTER TABLE "surgical_checklists" ALTER COLUMN "phase" DROP DEFAULT`);
    await queryRunner.query(`
      ALTER TABLE "surgical_checklists"
        ADD CONSTRAINT "CHK_surgical_checklists_phase"
        CHECK ("phase" IN ('SIGN_IN', 'TIME_OUT', 'SIGN_OUT'))
    `);

    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "IDX_surgical_checklists_case_phase"
        ON "surgical_checklists" ("surgicalCaseId", "phase")
    `);
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_surgical_checklists_surgicalCaseId"`);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_surgical_checklists_tenantId"
        ON "surgical_checklists" ("tenantId")
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    if (!(await queryRunner.hasTable('surgical_checklists'))) return;

    // The old schema allows one checklist per case. Refuse to roll back rather
    // than silently delete recorded time-out / sign-out checklists.
    const [{ count }] = await queryRunner.query(`
      SELECT COUNT(*)::int AS count FROM (
        SELECT "surgicalCaseId" FROM "surgical_checklists"
        GROUP BY "surgicalCaseId" HAVING COUNT(*) > 1
      ) AS multi_phase_cases
    `);
    if (count > 0) {
      throw new Error(
        `Cannot revert AddPhaseAndTenantToSurgicalChecklists: ${count} surgical case(s) have ` +
          'more than one checklist phase recorded. Archive those rows first.',
      );
    }

    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "IDX_surgical_checklists_surgicalCaseId"
        ON "surgical_checklists" ("surgicalCaseId")
    `);
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_surgical_checklists_tenantId"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_surgical_checklists_case_phase"`);
    await queryRunner.query(
      `ALTER TABLE "surgical_checklists" DROP CONSTRAINT IF EXISTS "CHK_surgical_checklists_phase"`,
    );
    await queryRunner.query(`
      ALTER TABLE "surgical_checklists"
        DROP COLUMN IF EXISTS "tenantId",
        DROP COLUMN IF EXISTS "phase"
    `);
  }
}
