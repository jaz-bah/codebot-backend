import { BadRequestException } from '@nestjs/common';
import {
  SystemSettingsService,
  normalizeFeatureFlags,
  parseThrottleValue,
} from '../src/modules/system-settings/system-settings.service';
import type { SystemSetting } from '../src/database/typeorm/entities/system-setting.entity';

/**
 * SystemSettingsService unit tests against an in-memory fake repository:
 * defaults, partial updates with change tracking, cache invalidation/TTL,
 * fail-open behaviour and throttle overrides.
 */

class FakeRepo {
  rows: SystemSetting[] = [];
  saves: Array<Partial<SystemSetting>> = [];
  deletes: Array<Record<string, unknown>> = [];
  findCalls = 0;
  failFind = false;

  async find(): Promise<SystemSetting[]> {
    this.findCalls += 1;
    if (this.failFind) throw new Error('db down');
    return this.rows.map((r) => ({ ...r }));
  }

  async save(entity: Partial<SystemSetting>): Promise<SystemSetting> {
    const row = {
      key: String(entity.key),
      value: entity.value,
      updatedAt: entity.updatedAt ?? new Date(),
      updatedBy: entity.updatedBy ?? null,
    } as SystemSetting;
    const idx = this.rows.findIndex((r) => r.key === row.key);
    if (idx >= 0) this.rows[idx] = row;
    else this.rows.push(row);
    this.saves.push(row);
    return row;
  }

  async delete(criteria: { key: string }): Promise<{ affected: number }> {
    const before = this.rows.length;
    this.rows = this.rows.filter((r) => r.key !== criteria.key);
    this.deletes.push(criteria);
    return { affected: before - this.rows.length };
  }
}

class FakeDS {
  isInitialized = true;
  initCalls = 0;
  constructor(public readonly repo: FakeRepo) {}
  async initialize(): Promise<unknown> {
    this.initCalls += 1;
    this.isInitialized = true;
    return this;
  }
  getRepository(): FakeRepo {
    return this.repo;
  }
}

function make() {
  const repo = new FakeRepo();
  const ds = new FakeDS(repo);
  const svc = new SystemSettingsService(ds as never);
  return { svc, repo, ds };
}

describe('SystemSettingsService — helpers', () => {
  it('normalizes feature flags: boolean values, valid keys, sorted, capped', () => {
    expect(normalizeFeatureFlags({ beta_ui: true, alpha: false, 'Bad-Key': true, nope: 'yes' })).toEqual({
      alpha: false,
      beta_ui: true,
    });
    expect(normalizeFeatureFlags(null)).toEqual({});
    expect(normalizeFeatureFlags(['a'])).toEqual({});
    expect(normalizeFeatureFlags('x')).toEqual({});
    const many = Object.fromEntries(
      Array.from({ length: 60 }, (_, i) => [`flag_${String(i).padStart(2, '0')}`, true]),
    );
    expect(Object.keys(normalizeFeatureFlags(many))).toHaveLength(50);
  });

  it('parses throttle values with range validation', () => {
    expect(parseThrottleValue({ ttlMs: 30000, limit: 50 })).toEqual({ ttlMs: 30000, limit: 50 });
    expect(parseThrottleValue({ ttlMs: 999, limit: 50 })).toBeNull();
    expect(parseThrottleValue({ ttlMs: 3_600_001, limit: 50 })).toBeNull();
    expect(parseThrottleValue({ ttlMs: 30000, limit: 0 })).toBeNull();
    expect(parseThrottleValue({ ttlMs: 30000, limit: 100_001 })).toBeNull();
    expect(parseThrottleValue({ ttlMs: 30000.5, limit: 10 })).toBeNull();
    expect(parseThrottleValue(null)).toBeNull();
    expect(parseThrottleValue('nope')).toBeNull();
  });

  it('assertNonEmptyPatch rejects an empty patch', () => {
    expect(() => SystemSettingsService.assertNonEmptyPatch({})).toThrow(BadRequestException);
    expect(() => SystemSettingsService.assertNonEmptyPatch({ signupsEnabled: false })).not.toThrow();
  });
});

describe('SystemSettingsService — read defaults', () => {
  it('returns defaults when no rows exist', async () => {
    const { svc } = make();
    await expect(svc.getView()).resolves.toEqual({
      maintenanceMode: false,
      maintenanceMessage: '',
      signupsEnabled: true,
      featureFlags: {},
      updatedAt: null,
      updatedBy: null,
    });
    await expect(svc.getPublicView()).resolves.toEqual({
      maintenanceMode: false,
      maintenanceMessage: '',
      signupsEnabled: true,
      featureFlags: {},
    });
    await expect(svc.getThrottleOverride()).resolves.toBeNull();
  });

  it('ignores invalid stored throttle rows and non-boolean maintenance values', async () => {
    const { svc, repo } = make();
    repo.rows = [
      {
        key: 'maintenanceMode',
        value: 'yes',
        updatedAt: new Date('2026-12-01T00:00:00Z'),
        updatedBy: 'admin@example.com',
      },
      {
        key: 'throttle',
        value: { ttlMs: 5, limit: 5 },
        updatedAt: new Date('2026-12-02T00:00:00Z'),
        updatedBy: 'admin@example.com',
      },
      {
        key: 'featureFlags',
        value: { beta: true, broken: 'yes' },
        updatedAt: new Date('2026-12-03T00:00:00Z'),
        updatedBy: 'second@example.com',
      },
    ];
    const view = await svc.getView();
    expect(view).toMatchObject({
      maintenanceMode: false,
      signupsEnabled: true,
      featureFlags: { beta: true },
      updatedBy: 'second@example.com',
    });
    expect(view.updatedAt).toBe('2026-12-03T00:00:00.000Z');
    await expect(svc.getThrottleOverride()).resolves.toBeNull();
  });
});

describe('SystemSettingsService — update', () => {
  it('writes only changed keys, tracks from/to, records the actor and meta', async () => {
    const { svc, repo } = make();
    const result = await svc.update(
      {
        maintenanceMode: true,
        maintenanceMessage: 'Back in 10 minutes',
        signupsEnabled: false,
        featureFlags: { beta_ui: true, alpha: true },
      },
      'admin@example.com',
    );

    expect(result.changes).toEqual({
      maintenanceMode: { from: false, to: true },
      maintenanceMessage: { from: '', to: 'Back in 10 minutes' },
      signupsEnabled: { from: true, to: false },
      featureFlags: { from: {}, to: { alpha: true, beta_ui: true } },
    });
    expect(result.settings).toMatchObject({
      maintenanceMode: true,
      maintenanceMessage: 'Back in 10 minutes',
      signupsEnabled: false,
      featureFlags: { alpha: true, beta_ui: true },
      updatedBy: 'admin@example.com',
    });
    expect(result.settings.updatedAt).not.toBeNull();
    expect(repo.saves.map((s) => s.key).sort()).toEqual([
      'featureFlags',
      'maintenanceMessage',
      'maintenanceMode',
      'signupsEnabled',
    ]);
    expect(repo.saves.every((s) => s.updatedBy === 'admin@example.com')).toBe(true);
    // Stored feature flags are normalized (sorted keys).
    expect(repo.saves.find((s) => s.key === 'featureFlags')?.value).toEqual({
      alpha: true,
      beta_ui: true,
    });
  });

  it('returns no changes and performs no writes for a no-op patch', async () => {
    const { svc, repo } = make();
    const result = await svc.update(
      { maintenanceMode: false, signupsEnabled: true, featureFlags: {} },
      'admin@example.com',
    );
    expect(result.changes).toEqual({});
    expect(repo.saves).toHaveLength(0);
  });

  it('treats feature flags equal regardless of key order and records only flags that changed', async () => {
    const { svc, repo } = make();
    await svc.update({ featureFlags: { alpha: true, beta: false } }, 'a@example.com');
    const savesAfterFirst = repo.saves.length;

    const same = await svc.update({ featureFlags: { beta: false, alpha: true } }, 'b@example.com');
    expect(same.changes).toEqual({});
    expect(repo.saves).toHaveLength(savesAfterFirst);

    const changed = await svc.update({ featureFlags: { alpha: true, beta: true } }, 'b@example.com');
    expect(changed.changes).toEqual({
      featureFlags: { from: { alpha: true, beta: false }, to: { alpha: true, beta: true } },
    });
    expect(changed.settings.updatedBy).toBe('b@example.com');
  });

  it('dropping a flag key is a change (full-map replacement)', async () => {
    const { svc } = make();
    await svc.update({ featureFlags: { alpha: true, beta: true } }, 'a@example.com');
    const result = await svc.update({ featureFlags: { alpha: true } }, 'a@example.com');
    expect(result.changes).toEqual({
      featureFlags: { from: { alpha: true, beta: true }, to: { alpha: true } },
    });
    expect(result.settings.featureFlags).toEqual({ alpha: true });
  });

  it('initializes the data source lazily', async () => {
    const repo = new FakeRepo();
    const ds = new FakeDS(repo);
    ds.isInitialized = false;
    const svc = new SystemSettingsService(ds as never);
    await svc.getView();
    expect(ds.initCalls).toBe(1);
  });
});

describe('SystemSettingsService — cache', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('serves cached snapshots within the TTL and refreshes after it expires', async () => {
    const { svc, repo } = make();
    repo.rows = [
      {
        key: 'maintenanceMode',
        value: true,
        updatedAt: new Date(),
        updatedBy: 'a@example.com',
      },
    ];
    let now = 1_000_000;
    jest.spyOn(Date, 'now').mockImplementation(() => now);

    const first = await svc.getCached();
    expect(first.maintenanceMode).toBe(true);
    expect(repo.findCalls).toBe(1);

    // Within the TTL: cached even though the table now says otherwise.
    repo.rows = [];
    const second = await svc.getCached();
    expect(second.maintenanceMode).toBe(true);
    expect(repo.findCalls).toBe(1);

    // After the TTL: re-read.
    now += 15_001;
    const third = await svc.getCached();
    expect(third.maintenanceMode).toBe(false);
    expect(repo.findCalls).toBe(2);
  });

  it('invalidates immediately after update and throttle changes', async () => {
    const { svc, repo } = make();
    expect((await svc.getCached()).maintenanceMode).toBe(false);
    expect(repo.findCalls).toBe(1);

    await svc.update({ maintenanceMode: true }, 'a@example.com');
    expect((await svc.getCached()).maintenanceMode).toBe(true);
    expect(repo.findCalls).toBeGreaterThan(1);

    const before = repo.findCalls;
    await svc.setThrottleOverride({ ttlMs: 30_000, limit: 25 }, 'a@example.com');
    const cached = await svc.getCached();
    expect(cached.throttle).toEqual({ ttlMs: 30_000, limit: 25 });
    expect(repo.findCalls).toBeGreaterThan(before);

    await svc.setThrottleOverride(null, 'a@example.com');
    expect((await svc.getCached()).throttle).toBeNull();
  });

  it('fails open with defaults when the table cannot be read, without caching the error', async () => {
    const { svc, repo } = make();
    repo.failFind = true;
    const fallback = await svc.getCached();
    expect(fallback).toEqual({
      maintenanceMode: false,
      maintenanceMessage: '',
      signupsEnabled: true,
      featureFlags: {},
      throttle: null,
    });
    expect(repo.findCalls).toBe(1);

    repo.failFind = false;
    repo.rows = [
      {
        key: 'signupsEnabled',
        value: false,
        updatedAt: new Date(),
        updatedBy: 'a@example.com',
      },
    ];
    const recovered = await svc.getCached();
    expect(recovered.signupsEnabled).toBe(false);
    expect(repo.findCalls).toBe(2);
  });
});

describe('SystemSettingsService — throttle override', () => {
  it('saves, reads and clears the override', async () => {
    const { svc, repo } = make();
    const saved = await svc.setThrottleOverride({ ttlMs: 30_000, limit: 25 }, 'admin@example.com');
    expect(saved.from).toBeNull();
    expect(saved.to).toEqual({ ttlMs: 30_000, limit: 25 });

    const override = await svc.getThrottleOverride();
    expect(override).toMatchObject({
      ttlMs: 30_000,
      limit: 25,
      updatedBy: 'admin@example.com',
    });
    expect(typeof override?.updatedAt).toBe('string');

    const cleared = await svc.setThrottleOverride(null, 'admin@example.com');
    expect(cleared.from).toMatchObject({ ttlMs: 30_000, limit: 25 });
    expect(cleared.to).toBeNull();
    expect(repo.rows.find((r) => r.key === 'throttle')).toBeUndefined();
    await expect(svc.getThrottleOverride()).resolves.toBeNull();

    // Clearing again is a harmless no-op.
    const again = await svc.setThrottleOverride(null, 'admin@example.com');
    expect(again).toEqual({ from: null, to: null });
  });
});
