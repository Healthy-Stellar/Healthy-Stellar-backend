import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Expand migration for medication reconciliation safety screening (#1526):
 *  - tenant_id (indexed) so reconciliation stats can be tenant-scoped; nullable
 *    so existing rows stay valid (legacy NULL-tenant rows are excluded from stats)
 *  - patient_allergies recorded during reconciliation (NULL = not recorded, [] = NKDA)
 *  - *_findings columns the allergy / interaction / duplicate-therapy / renal /
 *    hepatic screens persist their results to
 *  - renal_function (+ measure: eGFR or CrCl) and hepatic_function inputs for
 *    renal and hepatic dose-adjustment screening
 */
export class AddSafetyScreeningColumnsToMedicationReconciliations1798000000000 implements MigrationInterface {
  name = 'AddSafetyScreeningColumnsToMedicationReconciliations1798000000000';

  private readonly table = 'medication_reconciliations';

  async up(queryRunner: QueryRunner): Promise<void> {
    if (!(await queryRunner.hasTable(this.table))) return;

    await queryRunner.query(`
      ALTER TABLE "${this.table}"
        ADD COLUMN IF NOT EXISTS "tenant_id" character varying,
        ADD COLUMN IF NOT EXISTS "patient_allergies" json,
        ADD COLUMN IF NOT EXISTS "allergy_findings" json,
        ADD COLUMN IF NOT EXISTS "drug_interaction_findings" json,
        ADD COLUMN IF NOT EXISTS "duplicate_therapy_findings" json,
        ADD COLUMN IF NOT EXISTS "renal_dosing_findings" json,
        ADD COLUMN IF NOT EXISTS "hepatic_dosing_findings" json,
        ADD COLUMN IF NOT EXISTS "renal_function" numeric(6,2),
        ADD COLUMN IF NOT EXISTS "renal_function_measure" character varying(10),
        ADD COLUMN IF NOT EXISTS "hepatic_function" numeric(6,2)
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_medication_reconciliations_tenant_id"
        ON "${this.table}" ("tenant_id")
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    if (!(await queryRunner.hasTable(this.table))) return;

    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_medication_reconciliations_tenant_id"`);
    await queryRunner.query(`
      ALTER TABLE "${this.table}"
        DROP COLUMN IF EXISTS "hepatic_function",
        DROP COLUMN IF EXISTS "renal_function_measure",
        DROP COLUMN IF EXISTS "renal_function",
        DROP COLUMN IF EXISTS "hepatic_dosing_findings",
        DROP COLUMN IF EXISTS "renal_dosing_findings",
        DROP COLUMN IF EXISTS "duplicate_therapy_findings",
        DROP COLUMN IF EXISTS "drug_interaction_findings",
        DROP COLUMN IF EXISTS "allergy_findings",
        DROP COLUMN IF EXISTS "patient_allergies",
        DROP COLUMN IF EXISTS "tenant_id"
    `);
  }
}
