import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Domain-table migration: platform-wide runtime settings (key/jsonb value).
 * Rows are created on first write by SystemSettingsService; missing rows mean
 * defaults. Idempotent so startup `migrationsRun` converges on any DB.
 */
export class CreateSystemSettings1745000000000 implements MigrationInterface {
  name = 'CreateSystemSettings1745000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "system_setting" (
        "key" text NOT NULL,
        "value" jsonb NOT NULL,
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        "updated_by" text,
        CONSTRAINT "pk_system_setting" PRIMARY KEY ("key")
      );
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS "system_setting";`);
  }
}
