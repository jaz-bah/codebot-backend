import { Column, Entity, PrimaryColumn } from 'typeorm';

/**
 * DOMAIN table: platform-wide runtime settings (maintenance mode, sign-up
 * toggle, feature flags, throttle override). One row per key; `value` is a
 * jsonb scalar/object so new settings never need a migration.
 *
 * Admin-editable settings go through `SystemSettingsService` (audited);
 * guards read a short-TTL cache of these rows.
 */
@Entity('system_setting')
export class SystemSetting {
  @PrimaryColumn({ name: 'key', type: 'text' })
  key!: string;

  @Column({ name: 'value', type: 'jsonb' })
  value!: unknown;

  @Column({ name: 'updated_at', type: 'timestamptz', default: () => 'now()' })
  updatedAt!: Date;

  /** Email of the admin who last changed this key (null for seeds). */
  @Column({ name: 'updated_by', type: 'text', nullable: true })
  updatedBy!: string | null;
}
