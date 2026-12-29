import {
  CanActivate,
  ExecutionContext,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';
import { SystemSettingsService } from '../../modules/system-settings/system-settings.service';

/**
 * Paths that stay reachable while maintenance mode is ON (matched on a path
 * segment boundary). `/api/auth/**` never reaches Nest guards anyway (mounted
 * before the Nest router), but is listed for clarity.
 */
const ALLOWED_PREFIXES = ['/api/auth', '/admin', '/system', '/health'];

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

export const DEFAULT_MAINTENANCE_MESSAGE =
  'The service is temporarily unavailable for maintenance. Please try again shortly.';

/**
 * Global guard (runs after BetterAuthSessionGuard + AppThrottlerGuard).
 *
 * While `maintenanceMode` is ON, unsafe methods (POST/PUT/PATCH/DELETE) from
 * non-admin callers are rejected with 503 + the configured message. Reads,
 * auth flows, the public `/system/settings` endpoint, health checks and every
 * admin request keep working so operators can turn maintenance back off.
 */
@Injectable()
export class MaintenanceGuard implements CanActivate {
  constructor(private readonly settings: SystemSettingsService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest();
    const method = String(request?.method ?? 'GET').toUpperCase();
    if (SAFE_METHODS.has(method)) return true;

    const path =
      typeof request?.originalUrl === 'string' ? request.originalUrl.split('?')[0] : '';
    if (ALLOWED_PREFIXES.some((prefix) => path === prefix || path.startsWith(`${prefix}/`))) {
      return true;
    }
    if (request?.authUser?.role === 'admin') return true;

    const snapshot = await this.settings.getCached();
    if (!snapshot.maintenanceMode) return true;

    throw new ServiceUnavailableException({
      statusCode: 503,
      error: 'Service Unavailable',
      message: snapshot.maintenanceMessage.trim() || DEFAULT_MAINTENANCE_MESSAGE,
      maintenance: true,
    });
  }
}
