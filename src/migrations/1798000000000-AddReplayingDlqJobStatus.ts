import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddReplayingDlqJobStatus1798000000000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TYPE "dlq_jobs_status_enum" ADD VALUE IF NOT EXISTS 'replaying'`,
    );
  }

  public async down(): Promise<void> {
    // PostgreSQL does not support removing an enum value.
  }
}
