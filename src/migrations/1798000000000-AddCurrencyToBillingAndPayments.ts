import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Adds a currency column to billings and payments so invoices and payments
 * can be recorded in a currency other than USD. Backfilled to 'USD' for
 * existing rows so historical amounts keep their original (implicit) meaning.
 */
export class AddCurrencyToBillingAndPayments1798000000000 implements MigrationInterface {
  name = 'AddCurrencyToBillingAndPayments1798000000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    for (const table of ['billings', 'payments']) {
      if (!(await queryRunner.hasTable(table))) continue;

      await queryRunner.query(`
        ALTER TABLE "${table}"
          ADD COLUMN IF NOT EXISTS "currency" character varying(3) NOT NULL DEFAULT 'USD'
      `);
    }
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    for (const table of ['payments', 'billings']) {
      if (!(await queryRunner.hasTable(table))) continue;

      await queryRunner.query(`
        ALTER TABLE "${table}"
          DROP COLUMN IF EXISTS "currency"
      `);
    }
  }
}
