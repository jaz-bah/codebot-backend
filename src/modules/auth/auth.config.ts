/**
 * Standalone/CLI-friendly BetterAuth export (no Nest DI).
 * Runtime code uses auth.module.ts (DI) instead — never import this there.
 */
import 'dotenv/config';
import { configuration } from '../../config/configuration';
import { MailService } from '../mail/mail.service';
import { buildAuth } from './better-auth.instance';

const appConfig = configuration();
const mail = new MailService(appConfig);
mail.onModuleInit();

/**
 * buildAuth is async because better-auth is loaded via dynamic import() (it is
 * ESM-only). Consumers of this standalone export must await it.
 */
export const auth = buildAuth({ config: appConfig, mail });
