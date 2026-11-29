/**
 * Inspect BetterAuth's expected auth tables (what the CLI generate/migrate uses).
 * Run: npx ts-node scripts/inspect-auth-schema.ts
 */
import 'dotenv/config';
import { configuration } from '../src/config/configuration';
import { MailService } from '../src/modules/mail/mail.service';
import { buildAuth } from '../src/modules/auth/better-auth.instance';
import { importEsm } from '../src/utils/esm-import';

async function main(): Promise<void> {
  const appConfig = configuration();
  const mail = new MailService(appConfig);
  mail.onModuleInit();
  const auth = await buildAuth({ config: appConfig, mail });
  // better-auth is ESM-only; load it with a real dynamic import() under ts-node.
  const { getAuthTables } = await importEsm<typeof import('better-auth')>(
    'better-auth',
  );
  const tables = getAuthTables(auth.options);
  console.log(JSON.stringify(tables, null, 2));
}

void main().then(
  () => process.exit(0),
  (error) => {
    console.error(error);
    process.exit(1);
  },
);
