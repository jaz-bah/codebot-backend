import { CanActivate, ExecutionContext, Inject, Injectable } from '@nestjs/common';
import { importEsm } from '../../utils/esm-import';
import { AUTH_INSTANCE } from '../../modules/auth/auth.module';
import { AuthInstance } from '../../modules/auth/better-auth.instance';

/**
 * better-auth/node is ESM-only, so it can't be statically imported from this
 * CommonJS build. Cache the real dynamic import() per cold start.
 */
let nodeModulePromise: Promise<typeof import('better-auth/node')> | null = null;
function loadBetterAuthNode(): Promise<typeof import('better-auth/node')> {
  if (!nodeModulePromise) {
    nodeModulePromise = importEsm<typeof import('better-auth/node')>(
      'better-auth/node',
    ).catch((error) => {
      // Let a later request retry a transient cold-start failure.
      nodeModulePromise = null;
      throw error;
    });
  }
  return nodeModulePromise;
}

/**
 * Global (APP_GUARD) — resolves the BetterAuth session once per request and
 * attaches `{user, session}` to the request as `authUser`/`authSession`.
 *
 * - `/api/auth/**` is BetterAuth's own territory (PRD D4) → pass-through.
 * - It does NOT reject anonymous requests by itself; enforcement is explicit
 *   via `@Roles(...)` + AdminGuard (keeps public Nest routes public).
 */
@Injectable()
export class BetterAuthSessionGuard implements CanActivate {
  constructor(@Inject(AUTH_INSTANCE) private readonly auth: AuthInstance) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest();
    if (typeof request?.originalUrl === 'string') {
      const path = request.originalUrl.split('?')[0];
      if (path.startsWith('/api/auth/')) return true;
    }
    if (!request?.headers) return true;

    try {
      const { fromNodeHeaders } = await loadBetterAuthNode();
      const session = await this.auth.api.getSession({
        headers: fromNodeHeaders(request.headers),
      });
      if (session?.user) {
        request.authUser = session.user;
        request.authSession = session.session;
      }
    } catch {
      // Must never break request handling; endpoints requiring auth enforce
      // via @Roles/AdminGuard and will simply see no authUser.
    }
    return true;
  }
}
