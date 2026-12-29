import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Adds the columns required by the BetterAuth `admin()` plugin to the
 * BetterAuth-owned auth tables. The plugin's adapter selects these fields on
 * every user/session read, so they must exist even when no admin has banned
 * or impersonated anyone. Additive + idempotent (`IF NOT EXISTS`); `role` and
 * `username` already exist from earlier phases.
 */
export class AddBetterAuthAdminPluginColumns1745100000000 implements MigrationInterface {
  name = 'AddBetterAuthAdminPluginColumns1745100000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "user" ADD COLUMN IF NOT EXISTS "banned" boolean DEFAULT false;`,
    );
    await queryRunner.query(
      `ALTER TABLE "user" ADD COLUMN IF NOT EXISTS "banReason" text;`,
    );
    await queryRunner.query(
      `ALTER TABLE "user" ADD COLUMN IF NOT EXISTS "banExpires" timestamptz;`,
    );
    await queryRunner.query(
      `ALTER TABLE "session" ADD COLUMN IF NOT EXISTS "impersonatedBy" text;`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "session" DROP COLUMN IF EXISTS "impersonatedBy";`);
    await queryRunner.query(`ALTER TABLE "user" DROP COLUMN IF EXISTS "banExpires";`);
    await queryRunner.query(`ALTER TABLE "user" DROP COLUMN IF EXISTS "banReason";`);
    await queryRunner.query(`ALTER TABLE "user" DROP COLUMN IF EXISTS "banned";`);
  }
}
