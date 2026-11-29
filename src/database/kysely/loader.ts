import { importEsm } from '../../utils/esm-import';

/**
 * Kysely 0.29 ships as ESM-only (`"type": "module"`), so it cannot be
 * statically imported from this CommonJS build. Load it once per cold start
 * through a real dynamic import() and reuse the module namespace.
 */
type KyselyModule = typeof import('kysely');

let kyselyModulePromise: Promise<KyselyModule> | null = null;

export function loadKysely(): Promise<KyselyModule> {
  if (!kyselyModulePromise) {
    kyselyModulePromise = importEsm<KyselyModule>('kysely').catch((error) => {
      // Let a later call retry a transient cold-start failure.
      kyselyModulePromise = null;
      throw error;
    });
  }
  return kyselyModulePromise;
}
