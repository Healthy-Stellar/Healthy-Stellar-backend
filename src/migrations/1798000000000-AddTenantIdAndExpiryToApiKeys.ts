import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Scope API keys to a tenant and add the expiry columns the ApiKey entity
 * already maps (expires_at, expiry_notified_*), which no earlier migration
 * created.
 *
 * tenant_id is nullable so existing rows stay valid. Legacy keys with a NULL
 * tenant_id keep authenticating, but they don't show up in tenant-scoped
 * admin listings and can't be managed through /admin/api-keys.
 */
export class AddTenantIdAndExpiryToApiKeys1798000000000 implements MigrationInterface {
  name = 'AddTenantIdAndExpiryToApiKeys1798000000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    if (!(await queryRunner.hasTable('api_keys'))) return;

    await queryRunner.query(`
      ALTER TABLE "api_keys"
        ADD COLUMN IF NOT EXISTS "tenant_id" character varying(255),
        ADD COLUMN IF NOT EXISTS "expires_at" TIMESTAMP,
        ADD COLUMN IF NOT EXISTS "expiry_notified_30d" boolean NOT NULL DEFAULT false,
        ADD COLUMN IF NOT EXISTS "expiry_notified_14d" boolean NOT NULL DEFAULT false,
        ADD COLUMN IF NOT EXISTS "expiry_notified_7d" boolean NOT NULL DEFAULT false
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_api_keys_tenant_id" ON "api_keys" ("tenant_id")
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    if (!(await queryRunner.hasTable('api_keys'))) return;

    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_api_keys_tenant_id"`);
    // Only tenant_id is dropped: the expiry columns are mapped by the entity and
    // may have existed before this migration (e.g. created by synchronize).
    await queryRunner.query(`ALTER TABLE "api_keys" DROP COLUMN IF EXISTS "tenant_id"`);
  }
}
