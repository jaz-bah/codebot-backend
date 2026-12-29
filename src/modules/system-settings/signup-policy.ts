import type { DataSource } from 'typeorm';
import { AppDataSource } from '../../database/typeorm/data-source';
import { SystemSetting } from '../../database/typeorm/entities/system-setting.entity';
import { importEsm } from '../../utils/esm-import';
import { SETTING_KEYS } from './system-settings.service';

/**
 * Sign-up toggle enforcement for the BetterAuth `user.create.before` hook.
 *
 * Reads the `signupsEnabled` row directly (fresh, not cached) so flipping the
 * switch takes effect immediately. Fails OPEN on DB errors: a broken settings
 * table must never lock new users out of the product.
 */
export async function isSignupEnabled(
  dataSource: Pick<DataSource, 'isInitialized' | 'initialize' | 'getRepository'> = AppDataSource,
): Promise<boolean> {
  try {
    if (!dataSource.isInitialized) await dataSource.initialize();
    const row = await dataSource
      .getRepository(SystemSetting)
      .findOne({ where: { key: SETTING_KEYS.signupsEnabled } });
    if (!row) return true;
    return row.value !== false;
  } catch {
    return true;
  }
}

/**
 * Throws a BetterAuth `APIError` (403, code `SIGNUPS_DISABLED`) when sign-ups
 * are disabled. `better-auth/api` is ESM-only, so it is loaded dynamically.
 */
export async function assertSignupsEnabled(
  dataSource?: Pick<DataSource, 'isInitialized' | 'initialize' | 'getRepository'>,
): Promise<void> {
  if (await isSignupEnabled(dataSource)) return;
  const { APIError } = await importEsm<typeof import('better-auth/api')>('better-auth/api');
  throw APIError.from('FORBIDDEN', {
    message: 'New sign-ups are currently disabled. Please try again later.',
    code: 'SIGNUPS_DISABLED',
  });
}
