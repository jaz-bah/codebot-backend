import { BadRequestException, Inject, Injectable } from '@nestjs/common';
import { DataSource, Repository } from 'typeorm';
import { SystemSetting } from '../../database/typeorm/entities/system-setting.entity';
import {
  FEATURE_FLAG_KEY_PATTERN,
  MAX_FEATURE_FLAGS,
  THROTTLE_MAX_LIMIT,
  THROTTLE_MAX_TTL_MS,
  THROTTLE_MIN_LIMIT,
  THROTTLE_MIN_TTL_MS,
} from './dto/system-settings.dto';

/** Token for the shared domain TypeORM DataSource (same instance as AppDataSource). */
export const SYSTEM_SETTINGS_DATA_SOURCE = 'SYSTEM_SETTINGS_DATA_SOURCE';

export const SETTING_KEYS = {
  maintenanceMode: 'maintenanceMode',
  maintenanceMessage: 'maintenanceMessage',
  signupsEnabled: 'signupsEnabled',
  featureFlags: 'featureFlags',
  throttle: 'throttle',
} as const;

/** Rows / guard checks are cached this long before re-reading the table. */
export const SYSTEM_SETTINGS_CACHE_TTL_MS = 15_000;

export interface ThrottleConfig {
  ttlMs: number;
  limit: number;
}

export interface ThrottleOverride extends ThrottleConfig {
  updatedAt: string;
  updatedBy: string | null;
}

/** Admin-facing view of the editable settings. */
export interface SystemSettingsView {
  maintenanceMode: boolean;
  maintenanceMessage: string;
  signupsEnabled: boolean;
  featureFlags: Record<string, boolean>;
  /** Most recent change across all keys (null when nothing was ever saved). */
  updatedAt: string | null;
  updatedBy: string | null;
}

export interface SystemSettingsPatch {
  maintenanceMode?: boolean;
  maintenanceMessage?: string;
  signupsEnabled?: boolean;
  featureFlags?: Record<string, boolean>;
}

export interface SettingChange {
  from: unknown;
  to: unknown;
}

export interface UpdateSystemSettingsResult {
  settings: SystemSettingsView;
  changes: Record<string, SettingChange>;
}

/** Snapshot consumed by guards (maintenance, throttler, signup policy, public endpoint). */
export interface CachedSystemSettings {
  maintenanceMode: boolean;
  maintenanceMessage: string;
  signupsEnabled: boolean;
  featureFlags: Record<string, boolean>;
  throttle: ThrottleConfig | null;
}

const DEFAULT_CACHED: CachedSystemSettings = {
  maintenanceMode: false,
  maintenanceMessage: '',
  signupsEnabled: true,
  featureFlags: {},
  throttle: null,
};

/** Normalize a jsonb feature-flag map: boolean values only, valid keys, sorted. */
export function normalizeFeatureFlags(input: unknown): Record<string, boolean> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return {};
  const entries = Object.entries(input as Record<string, unknown>)
    .filter(([key, value]) => FEATURE_FLAG_KEY_PATTERN.test(key) && typeof value === 'boolean')
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .slice(0, MAX_FEATURE_FLAGS);
  return Object.fromEntries(entries) as Record<string, boolean>;
}

const flagsFingerprint = (flags: Record<string, boolean>): string => JSON.stringify(normalizeFeatureFlags(flags));

const parseIntInRange = (value: unknown, min: number, max: number): number | null => {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isInteger(n) || n < min || n > max) return null;
  return n;
};

/** Parse + validate a stored throttle override; returns null when absent/invalid. */
export function parseThrottleValue(input: unknown): ThrottleConfig | null {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const raw = input as Record<string, unknown>;
  const ttlMs = parseIntInRange(raw.ttlMs, THROTTLE_MIN_TTL_MS, THROTTLE_MAX_TTL_MS);
  const limit = parseIntInRange(raw.limit, THROTTLE_MIN_LIMIT, THROTTLE_MAX_LIMIT);
  if (ttlMs === null || limit === null) return null;
  return { ttlMs, limit };
}

interface ResolvedSettings {
  maintenanceMode: boolean;
  maintenanceMessage: string;
  signupsEnabled: boolean;
  featureFlags: Record<string, boolean>;
  throttle: ThrottleConfig | null;
}

/**
 * Platform-wide runtime settings stored in the `system_setting` table.
 *
 * - Missing rows mean defaults (maintenance off, signups on, no flags, no
 *   throttle override).
 * - Guards call `getCached()` (15s TTL, fail-open defaults on DB errors);
 *   `update()` / `setThrottleOverride()` invalidate the cache immediately so
 *   changes take effect on the next request.
 */
@Injectable()
export class SystemSettingsService {
  private cache: { value: CachedSystemSettings; at: number } | null = null;
  private inflight: Promise<CachedSystemSettings> | null = null;

  constructor(
    @Inject(SYSTEM_SETTINGS_DATA_SOURCE) private readonly dataSource: DataSource,
  ) {}

  private async repo(): Promise<Repository<SystemSetting>> {
    if (!this.dataSource.isInitialized) await this.dataSource.initialize();
    return this.dataSource.getRepository(SystemSetting);
  }

  private resolve(rows: SystemSetting[]): ResolvedSettings {
    const byKey = new Map(rows.map((r) => [r.key, r]));
    const value = (key: string): unknown => byKey.get(key)?.value;
    const signupsRaw = value(SETTING_KEYS.signupsEnabled);
    const messageRaw = value(SETTING_KEYS.maintenanceMessage);
    return {
      maintenanceMode: value(SETTING_KEYS.maintenanceMode) === true,
      maintenanceMessage: typeof messageRaw === 'string' ? messageRaw : '',
      signupsEnabled: signupsRaw === undefined || signupsRaw === null ? true : signupsRaw !== false,
      featureFlags: normalizeFeatureFlags(value(SETTING_KEYS.featureFlags)),
      throttle: parseThrottleValue(value(SETTING_KEYS.throttle)),
    };
  }

  private view(resolved: ResolvedSettings, rows: SystemSetting[]): SystemSettingsView {
    let latest: SystemSetting | null = null;
    let latestMs = -Infinity;
    for (const row of rows) {
      const ms = new Date(row.updatedAt).getTime();
      if (Number.isFinite(ms) && ms > latestMs) {
        latest = row;
        latestMs = ms;
      }
    }
    return {
      maintenanceMode: resolved.maintenanceMode,
      maintenanceMessage: resolved.maintenanceMessage,
      signupsEnabled: resolved.signupsEnabled,
      featureFlags: resolved.featureFlags,
      updatedAt: latest ? new Date(latest.updatedAt).toISOString() : null,
      updatedBy: latest?.updatedBy ?? null,
    };
  }

  /** Fresh admin view (reads the table, bypassing the cache). */
  async getView(): Promise<SystemSettingsView> {
    const rows = await (await this.repo()).find();
    return this.view(this.resolve(rows), rows);
  }

  /**
   * Partial update. Returns the fresh view plus a `{ from, to }` map of the
   * keys that actually changed (empty when the patch was a no-op).
   */
  async update(
    patch: SystemSettingsPatch,
    actorEmail: string | null,
  ): Promise<UpdateSystemSettingsResult> {
    const repo = await this.repo();
    const rows = await repo.find();
    const current = this.resolve(rows);
    const changes: Record<string, SettingChange> = {};
    const writes: Array<{ key: string; value: unknown }> = [];

    if (patch.maintenanceMode !== undefined && patch.maintenanceMode !== current.maintenanceMode) {
      changes.maintenanceMode = { from: current.maintenanceMode, to: patch.maintenanceMode };
      writes.push({ key: SETTING_KEYS.maintenanceMode, value: patch.maintenanceMode });
    }
    if (patch.maintenanceMessage !== undefined) {
      const next = String(patch.maintenanceMessage);
      if (next !== current.maintenanceMessage) {
        changes.maintenanceMessage = { from: current.maintenanceMessage, to: next };
        writes.push({ key: SETTING_KEYS.maintenanceMessage, value: next });
      }
    }
    if (patch.signupsEnabled !== undefined && patch.signupsEnabled !== current.signupsEnabled) {
      changes.signupsEnabled = { from: current.signupsEnabled, to: patch.signupsEnabled };
      writes.push({ key: SETTING_KEYS.signupsEnabled, value: patch.signupsEnabled });
    }
    if (patch.featureFlags !== undefined) {
      const next = normalizeFeatureFlags(patch.featureFlags);
      if (flagsFingerprint(next) !== flagsFingerprint(current.featureFlags)) {
        changes.featureFlags = { from: current.featureFlags, to: next };
        writes.push({ key: SETTING_KEYS.featureFlags, value: next });
      }
    }

    if (writes.length === 0) {
      return { settings: this.view(current, rows), changes };
    }

    const now = new Date();
    for (const write of writes) {
      await repo.save({
        key: write.key,
        value: write.value,
        updatedAt: now,
        updatedBy: actorEmail,
      } as SystemSetting);
    }
    this.invalidateCache();
    return { settings: await this.getView(), changes };
  }

  /** Current throttle override (null when unset or invalid). */
  async getThrottleOverride(): Promise<ThrottleOverride | null> {
    const rows = await (await this.repo()).find();
    const row = rows.find((r) => r.key === SETTING_KEYS.throttle);
    const value = parseThrottleValue(row?.value);
    if (!row || !value) return null;
    return {
      ...value,
      updatedAt: new Date(row.updatedAt).toISOString(),
      updatedBy: row.updatedBy ?? null,
    };
  }

  /** Save (or clear, with `null`) the throttle override. */
  async setThrottleOverride(
    value: ThrottleConfig | null,
    actorEmail: string | null,
  ): Promise<{ from: ThrottleOverride | null; to: ThrottleConfig | null }> {
    const repo = await this.repo();
    const rows = await repo.find();
    const row = rows.find((r) => r.key === SETTING_KEYS.throttle);
    const current = parseThrottleValue(row?.value);
    const from: ThrottleOverride | null =
      row && current
        ? {
            ...current,
            updatedAt: new Date(row.updatedAt).toISOString(),
            updatedBy: row.updatedBy ?? null,
          }
        : null;

    if (value === null) {
      if (row) await repo.delete({ key: SETTING_KEYS.throttle });
      this.invalidateCache();
      return { from, to: null };
    }

    const next: ThrottleConfig = { ttlMs: value.ttlMs, limit: value.limit };
    await repo.save({
      key: SETTING_KEYS.throttle,
      value: next,
      updatedAt: new Date(),
      updatedBy: actorEmail,
    } as SystemSetting);
    this.invalidateCache();
    return { from, to: next };
  }

  /**
   * Cached snapshot for hot paths (guards + public endpoint). Serves a fresh
   * entry for 15s; on DB failure returns fail-open defaults WITHOUT caching so
   * the next request retries.
   */
  async getCached(): Promise<CachedSystemSettings> {
    if (this.cache && Date.now() - this.cache.at < SYSTEM_SETTINGS_CACHE_TTL_MS) {
      return this.cache.value;
    }
    if (!this.inflight) {
      this.inflight = this.loadCache().finally(() => {
        this.inflight = null;
      });
    }
    return this.inflight;
  }

  private async loadCache(): Promise<CachedSystemSettings> {
    try {
      const rows = await (await this.repo()).find();
      const resolved = this.resolve(rows);
      const value: CachedSystemSettings = {
        maintenanceMode: resolved.maintenanceMode,
        maintenanceMessage: resolved.maintenanceMessage,
        signupsEnabled: resolved.signupsEnabled,
        featureFlags: resolved.featureFlags,
        throttle: resolved.throttle,
      };
      this.cache = { value, at: Date.now() };
      return value;
    } catch {
      return { ...DEFAULT_CACHED, featureFlags: {} };
    }
  }

  /** Drop the cached snapshot so the next guard/public read sees fresh rows. */
  invalidateCache(): void {
    this.cache = null;
  }

  /** Public surface (no audit metadata). Cached + fail-open. */
  async getPublicView(): Promise<{
    maintenanceMode: boolean;
    maintenanceMessage: string;
    signupsEnabled: boolean;
    featureFlags: Record<string, boolean>;
  }> {
    const cached = await this.getCached();
    return {
      maintenanceMode: cached.maintenanceMode,
      maintenanceMessage: cached.maintenanceMessage,
      signupsEnabled: cached.signupsEnabled,
      featureFlags: cached.featureFlags,
    };
  }

  /** Validate a patch from an untrusted caller (used by tests + service guard). */
  static assertNonEmptyPatch(patch: SystemSettingsPatch): void {
    const hasAny =
      patch.maintenanceMode !== undefined ||
      patch.maintenanceMessage !== undefined ||
      patch.signupsEnabled !== undefined ||
      patch.featureFlags !== undefined;
    if (!hasAny) throw new BadRequestException('No settings to update');
  }
}
