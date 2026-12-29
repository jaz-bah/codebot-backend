import { ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import {
  InjectThrottlerOptions,
  InjectThrottlerStorage,
  ThrottlerGuard,
  type ThrottlerModuleOptions,
  type ThrottlerStorage,
} from '@nestjs/throttler';

type ThrottlerLimitDetail = Parameters<ThrottlerGuard['throwThrottlingException']>[1];
import { SystemSettingsService } from '../../modules/system-settings/system-settings.service';
import { AbuseAlertService } from '../../modules/system-settings/abuse-alert.service';

/**
 * Global throttler guard with runtime tuning: when admins store a throttle
 * override (PATCH /admin/throttle) it replaces the env-configured limit/TTL
 * for every route. Throttled requests (429) are recorded in the abuse alert
 * ring buffer before the standard exception is thrown.
 */
@Injectable()
export class AppThrottlerGuard extends ThrottlerGuard {
  constructor(
    @InjectThrottlerOptions() options: ThrottlerModuleOptions,
    @InjectThrottlerStorage() storageService: ThrottlerStorage,
    reflector: Reflector,
    private readonly settings: SystemSettingsService,
    private readonly alerts: AbuseAlertService,
  ) {
    super(options, storageService, reflector);
  }

  protected async handleRequest(
    context: ExecutionContext,
    limit: number,
    ttl: number,
    throttler: Parameters<ThrottlerGuard['handleRequest']>[3],
    getTracker: Parameters<ThrottlerGuard['handleRequest']>[4],
    generateKey: Parameters<ThrottlerGuard['handleRequest']>[5],
  ): Promise<boolean> {
    const snapshot = await this.settings.getCached();
    const effectiveLimit = snapshot.throttle?.limit ?? limit;
    const effectiveTtl = snapshot.throttle?.ttlMs ?? ttl;
    return super.handleRequest(
      context,
      effectiveLimit,
      effectiveTtl,
      throttler,
      getTracker,
      generateKey,
    );
  }

  protected async throwThrottlingException(
    context: ExecutionContext,
    throttlerLimitDetail: ThrottlerLimitDetail,
  ): Promise<void> {
    try {
      const request = context.switchToHttp().getRequest();
      const user = request?.authUser as { id?: string; email?: string } | undefined;
      this.alerts.record({
        at: new Date().toISOString(),
        ip: request?.ip ?? null,
        method: request?.method ?? null,
        path:
          typeof request?.originalUrl === 'string'
            ? request.originalUrl.split('?')[0]
            : null,
        userId: user?.id ?? null,
        email: user?.email ?? null,
        limit: throttlerLimitDetail.limit,
        ttlMs: throttlerLimitDetail.ttl,
      });
    } catch {
      // Alert capture must never mask the 429.
    }
    return super.throwThrottlingException(context, throttlerLimitDetail);
  }
}
