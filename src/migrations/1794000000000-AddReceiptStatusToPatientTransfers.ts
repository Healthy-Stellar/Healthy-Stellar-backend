import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddReceiptStatusToPatientTransfers1794000000000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TYPE "patient_transfers_receipt_status_enum" AS ENUM (
        'pending', 'anchored', 'failed'
      )
    `);
    await queryRunner.query(`
      ALTER TABLE "patient_transfers"
      ADD COLUMN "receipt_status" "patient_transfers_receipt_status_enum"
      NOT NULL DEFAULT 'pending'
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "patient_transfers" DROP COLUMN "receipt_status"
    `);
    await queryRunner.query(`
      DROP TYPE "patient_transfers_receipt_status_enum"
    `);
  }
}
