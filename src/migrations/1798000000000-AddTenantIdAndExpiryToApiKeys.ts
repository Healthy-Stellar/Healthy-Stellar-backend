import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Expand migration for admin API-key management (#1513).
 *
 * - tenant_id: owner tenant of each key, so /admin/api-keys only lists and
 *   revokes the caller's tenant keys. Nullable so existing rows stay valid;
 *   legacy rows with NULL tenant_id are hidden from tenant-scoped queries.
 * - expires_at / expiry_notified_*: used by ApiKey, validateApiKey and the
 *   expiry task but never created by CreateApiKeysTable1772500000000.
 *   Added with IF NOT EXISTS because environments that ran with
 *   `synchronize` may already have them.
 */
export class AddTenantIdAndExpiryToApiKeys1798000000000 implements MigrationInterface {
  name = 'AddTenantIdAndExpiryToApiKeys1798000000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    if (!(await queryRunner.hasTable('api_keys'))) return;

    await queryRunner.query(`
      ALTER TABLE "api_keys"
        ADD COLUMN IF NOT EXISTS "tenant_id" character varying NULL,
        ADD COLUMN IF NOT EXISTS "expires_at" TIMESTAMP NULL,
        ADD COLUMN IF NOT EXISTS "expiry_notified_30d" boolean NOT NULL DEFAULT false,
        ADD COLUMN IF NOT EXISTS "expiry_notified_14d" boolean NOT NULL DEFAULT false,
        ADD COLUMN IF NOT EXISTS "expiry_notified_7d" boolean NOT NULL DEFAULT false
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_api_keys_tenant_id" ON "api_keys" ("tenant_id")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_api_keys_expires_at" ON "api_keys" ("expires_at")
        WHERE "is_active" = true AND "expires_at" IS NOT NULL
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    if (!(await queryRunner.hasTable('api_keys'))) return;

    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_api_keys_expires_at"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_api_keys_tenant_id"`);
    // Only tenant_id is new to this migration. The expiry columns may predate
    // it (synchronize), so they are left in place on rollback.
    await queryRunner.query(`ALTER TABLE "api_keys" DROP COLUMN IF EXISTS "tenant_id"`);
  }
}
