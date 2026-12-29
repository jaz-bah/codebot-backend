import { importEsm } from './esm-import';

/**
 * better-auth/node is ESM-only, so it can't be statically imported from this
 * CommonJS build. Cache the real dynamic import() per cold start.
 */
let nodeModulePromise: Promise<typeof import('better-auth/node')> | null = null;

export function loadBetterAuthNode(): Promise<typeof import('better-auth/node')> {
  if (!nodeModulePromise) {
    nodeModulePromise = importEsm<typeof import('better-auth/node')>('better-auth/node').catch(
      (error) => {
        // Let a later request retry a transient cold-start failure.
        nodeModulePromise = null;
        throw error;
      },
    );
  }
  return nodeModulePromise;
}

/**
 * Convert Express/Node incoming headers into a Web `Headers` object (what
 * BetterAuth's server API expects) — used when an admin action forwards the
 * caller's cookies to BetterAuth (e.g. impersonation start/stop).
 */
export async function toWebHeaders(
  nodeHeaders: Record<string, unknown>,
): Promise<Headers> {
  const { fromNodeHeaders } = await loadBetterAuthNode();
  return fromNodeHeaders(nodeHeaders as never);
}
