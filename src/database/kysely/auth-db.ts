import type { Kysely } from 'kysely';
import { Pool } from 'pg';
import { sslFromUrl } from '../ssl';
import { loadKysely } from './loader';

/**
 * Dev-facing typed handle over the BetterAuth-owned tables.
 *
 * NOTE: the BetterAuth Kysely adapter owns these tables' SCHEMA and lifecycle
 * (PRD D1/D2) — never write from TypeORM and never alter columns here. This
 * interface exists so read-only stats/promotion queries can be typed: the keys
 * MUST match the real DB columns (camelCase, see docs/schema/…sql).
 */
export interface AuthBaseDB {
  user: {
    id: string;
    name: string;
    email: string;
    emailVerified: boolean;
    image: string | null;
    username: string | null;
    /** Server-only role ('user' | 'admin' | null for legacy rows). */
    role: string | null;
    /** BetterAuth admin-plugin columns (migration 1745100000000). */
    banned?: boolean | null;
    banReason?: string | null;
    banExpires?: Date | null;
    createdAt: Date;
    updatedAt: Date;
  } & Record<string, unknown>;
  session: {
    id: string;
    token: string;
    userId: string;
    expiresAt: Date;
    createdAt: Date;
    updatedAt: Date;
    ipAddress: string | null;
    userAgent: string | null;
    /** Set by the BetterAuth admin plugin when an admin is impersonating this user. */
    impersonatedBy?: string | null;
  } & Record<string, unknown>;
  account: { id: string; userId: string; providerId: string; accountId: string } & Record<string, unknown>;
}

const poolCache = new Map<string, Promise<Kysely<AuthBaseDB>>>();

/**
 * Memoized pool for OUR read queries (admin stats / promotion). Reusing one
 * Kysely instance avoids pg Pool leaks across module factories. Never call
 * `.destroy()` on the returned instance — it is shared.
 *
 * Kysely is ESM-only, so this is async and the cache holds the in-flight
 * promise to keep concurrent cold-start callers on the same pool.
 */
export function getAuthKysely(databaseUrl: string): Promise<Kysely<AuthBaseDB>> {
  const existing = poolCache.get(databaseUrl);
  if (existing) return existing;

  const created = loadKysely().then(({ Kysely, PostgresDialect }) => {
    return new Kysely<AuthBaseDB>({
      dialect: new PostgresDialect({
        pool: new Pool({
          connectionString: databaseUrl,
          max: 5,
          ssl: sslFromUrl(databaseUrl) || undefined,
        }),
      }),
    });
  });

  // A failed load must not poison the cache for the next request.
  const guarded = created.catch((error) => {
    poolCache.delete(databaseUrl);
    throw error;
  });
  poolCache.set(databaseUrl, guarded);
  return guarded;
}
