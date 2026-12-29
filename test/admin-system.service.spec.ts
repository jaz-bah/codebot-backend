import { AdminSystemService } from '../src/modules/admin/admin-system.service';
import { AbuseAlertService } from '../src/modules/system-settings/abuse-alert.service';
import type { AuthenticatedUser } from '../src/common/decorators/current-user.decorator';

/**
 * AdminSystemService unit tests: health pings, system snapshot mapping,
 * engagement analytics zero-fill/clamping and audited settings/throttle
 * updates against fake Kysely / DataSource / settings collaborators.
 */

class FakeAuthDb {
  fail = false;
  calls: Array<{ table: string; select: unknown }> = [];

  selectFrom(table: string): this {
    this.calls.push({ table, select: undefined });
    return this;
  }
  select(columns: unknown): this {
    if (this.calls.length) this.calls[this.calls.length - 1].select = columns;
    return this;
  }
  limit(): this {
    return this;
  }
  async executeTakeFirst(): Promise<{ id: string } | undefined> {
    if (this.fail) throw new Error('auth layer down');
    return { id: 'user-1' };
  }
}

class FakeDS {
  isInitialized = true;
  initCalls = 0;
  queryQueue: unknown[][] = [];
  queryCalls: Array<{ sql: string; params: unknown[] }> = [];
  fail = false;

  async initialize(): Promise<unknown> {
    this.initCalls += 1;
    this.isInitialized = true;
    return this;
  }
  async query(sql: string, params: unknown[] = []): Promise<unknown[]> {
    this.queryCalls.push({ sql, params });
    if (this.fail) throw new Error('domain layer down');
    return this.queryQueue.shift() ?? [];
  }
}

const ACTOR: AuthenticatedUser = {
  id: 'admin-1',
  email: 'admin@example.com',
  name: 'Admin',
  emailVerified: true,
  role: 'admin',
  image: null,
};

const VIEW = {
  maintenanceMode: false,
  maintenanceMessage: '',
  signupsEnabled: true,
  featureFlags: { beta_ui: true },
  updatedAt: '2026-12-29T00:00:00.000Z',
  updatedBy: 'admin@example.com',
};

function make() {
  const db = new FakeAuthDb();
  const ds = new FakeDS();
  const audit = { log: jest.fn(async () => undefined) };
  const config = { nodeEnv: 'test', throttle: { ttlMs: 60_000, limit: 100 } };
  const settings = {
    getView: jest.fn(async () => VIEW),
    update: jest.fn(async () => ({ settings: VIEW, changes: {} as Record<string, unknown> })),
    getThrottleOverride: jest.fn(async (): Promise<unknown> => null),
    setThrottleOverride: jest.fn(async (): Promise<unknown> => ({ from: null, to: null })),
  };
  const alerts = new AbuseAlertService(50);
  const svc = new AdminSystemService(
    db as never,
    ds as never,
    audit as never,
    config as never,
    settings as never,
    alerts,
  );
  return { svc, db, ds, audit, config, settings, alerts };
}

const todayUtc = (): string => new Date().toISOString().slice(0, 10);

describe('AdminSystemService — health', () => {
  it('reports both DB layers up with latency, memory, uptime and node version', async () => {
    const { svc, db, ds } = make();
    const health = await svc.health();

    expect(health.status).toBe('ok');
    expect(health.nodeVersion).toBe(process.version);
    expect(health.env).toBe('test');
    expect(health.uptimeSeconds).toBeGreaterThanOrEqual(0);
    expect(Number.isFinite(Date.parse(health.timestamp))).toBe(true);
    expect(Object.keys(health.memory).sort()).toEqual([
      'externalMb',
      'heapTotalMb',
      'heapUsedMb',
      'rssMb',
    ]);
    for (const value of Object.values(health.memory)) {
      expect(typeof value).toBe('number');
      expect(value).toBeGreaterThan(0);
    }
    expect(health.database.auth).toEqual({ up: true, latencyMs: expect.any(Number) });
    expect(health.database.domain).toEqual({ up: true, latencyMs: expect.any(Number) });

    // Auth ping reads one row through Kysely; domain ping is SELECT 1.
    expect(db.calls[0]).toEqual({ table: 'user', select: 'id' });
    expect(ds.queryCalls[0].sql).toBe('SELECT 1');
  });

  it('reports degraded when the auth layer or domain layer fails', async () => {
    const { svc, db, ds } = make();
    db.fail = true;
    ds.fail = true;
    const health = await svc.health();
    expect(health.status).toBe('degraded');
    expect(health.database.auth).toEqual({ up: false, latencyMs: null });
    expect(health.database.domain).toEqual({ up: false, latencyMs: null });
  });

  it('is degraded when only one layer fails', async () => {
    const { svc, db } = make();
    db.fail = true;
    const health = await svc.health();
    expect(health.status).toBe('degraded');
    expect(health.database.auth.up).toBe(false);
    expect(health.database.domain.up).toBe(true);
  });
});

describe('AdminSystemService — system snapshot', () => {
  it('maps database size, table stats and active queries', async () => {
    const { svc, ds } = make();
    ds.queryQueue = [
      [{ sizeBytes: '1048576', sizePretty: '1024 kB' }],
      [
        {
          name: 'post',
          rowCount: '12',
          deadRows: '2',
          sizeBytes: '8192',
          sizePretty: '8192 bytes',
          seqScans: '4',
          indexScans: null,
          lastAutovacuum: new Date('2026-12-01T00:00:00Z'),
        },
        {
          name: 'audit_log',
          rowCount: 40,
          deadRows: 0,
          sizeBytes: 16384,
          sizePretty: '16 kB',
          seqScans: 0,
          indexScans: 7,
          lastAutovacuum: null,
        },
      ],
      [
        {
          pid: '123',
          state: 'active',
          durationSeconds: '1.25',
          waitEvent: 'Lock:relation',
          query: 'select * from post',
          startedAt: new Date('2026-12-29T00:00:00Z'),
        },
      ],
    ];

    const info = await svc.system();

    expect(info.database).toEqual({ up: true, sizeBytes: 1048576, sizePretty: '1024 kB' });
    expect(info.tables).toEqual([
      {
        name: 'post',
        rowCount: 12,
        deadRows: 2,
        sizeBytes: 8192,
        sizePretty: '8192 bytes',
        seqScans: 4,
        indexScans: 0,
        lastAutovacuum: '2026-12-01T00:00:00.000Z',
      },
      {
        name: 'audit_log',
        rowCount: 40,
        deadRows: 0,
        sizeBytes: 16384,
        sizePretty: '16 kB',
        seqScans: 0,
        indexScans: 7,
        lastAutovacuum: null,
      },
    ]);
    expect(info.activity).toEqual([
      {
        pid: 123,
        state: 'active',
        durationSeconds: 1.25,
        waitEvent: 'Lock:relation',
        query: 'select * from post',
        startedAt: '2026-12-29T00:00:00.000Z',
      },
    ]);
    expect(Number.isFinite(Date.parse(info.collectedAt))).toBe(true);

    const sql = ds.queryCalls.map((c) => c.sql).join('\n');
    expect(sql).toContain('pg_stat_user_tables');
    expect(sql).toContain('pg_stat_activity');
    expect(sql).toContain('pg_database_size');
    expect(sql).toContain("state <> 'idle'");
  });

  it('degrades gracefully when statistics queries fail', async () => {
    const { svc, ds } = make();
    ds.fail = true;
    const info = await svc.system();
    expect(info.database).toEqual({ up: false, sizeBytes: 0, sizePretty: '0 bytes' });
    expect(info.tables).toEqual([]);
    expect(info.activity).toEqual([]);
  });
});

describe('AdminSystemService — analytics', () => {
  it('zero-fills posts/votes per UTC day, totals the window, maps authors and resource mix', async () => {
    const { svc, ds } = make();
    const today = todayUtc();
    const yesterday = new Date(Date.now() - 24 * 3600 * 1000).toISOString().slice(0, 10);
    ds.queryQueue = [
      [
        { day: today, count: '3' },
        { day: yesterday, count: 2 },
        { day: '2020-01-01', count: 99 }, // outside the window
      ],
      [{ day: today, count: '5' }],
      [
        {
          userId: 'u1',
          name: 'Ada',
          email: 'ada@example.com',
          username: 'ada',
          posts: '4',
          votes: '9',
        },
        { userId: 'u2', name: null, email: null, username: null, posts: 1, votes: 0 },
      ],
      [
        { resourceType: 'component', posts: '3', votes: '8' },
        { resourceType: 'note', posts: '2', votes: '1' },
      ],
    ];

    const analytics = await svc.analytics(30);

    expect(analytics.days).toBe(30);
    expect(analytics.series).toHaveLength(30);
    expect(analytics.series[29]).toEqual({ date: today, posts: 3, votes: 5 });
    expect(analytics.series[28]).toEqual({ date: yesterday, posts: 2, votes: 0 });
    expect(analytics.series[0].date).toBe(
      new Date(Date.parse(`${today}T00:00:00Z`) - 29 * 24 * 3600 * 1000)
        .toISOString()
        .slice(0, 10),
    );
    expect(analytics.totals).toEqual({ posts: 5, votes: 5 });
    expect(analytics.topAuthors).toEqual([
      {
        userId: 'u1',
        name: 'Ada',
        email: 'ada@example.com',
        username: 'ada',
        posts: 4,
        votes: 9,
      },
      { userId: 'u2', name: '', email: '', username: '', posts: 1, votes: 0 },
    ]);
    expect(analytics.resourceMix).toEqual([
      { resourceType: 'component', posts: 3, votes: 8 },
      { resourceType: 'note', posts: 2, votes: 1 },
    ]);
    expect(Number.isFinite(Date.parse(analytics.generatedAt))).toBe(true);

    // Daily queries are windowed on a UTC-midnight boundary (days - 1 back).
    const windowStart = new Date(Date.parse(`${today}T00:00:00Z`) - 29 * 24 * 3600 * 1000);
    expect(ds.queryCalls[0].params[0]).toEqual(windowStart);
    expect(ds.queryCalls[1].params[0]).toEqual(windowStart);
    expect(ds.queryCalls[0].sql).toContain('FROM post');
    expect(ds.queryCalls[1].sql).toContain('FROM post_vote');
    expect(ds.queryCalls[2].sql).toContain('LIMIT 5');
    expect(ds.queryCalls[3].sql).toContain('resource_type');
  });

  it('clamps days to 7..90 and defaults to 30', async () => {
    const { svc } = make();
    expect((await svc.analytics(1)).days).toBe(7);
    expect((await svc.analytics(500)).days).toBe(90);
    expect((await svc.analytics()).days).toBe(30);
    expect((await svc.analytics(undefined)).series).toHaveLength(30);
    expect((await svc.analytics(45)).series).toHaveLength(45);
  });
});

describe('AdminSystemService — settings + throttle', () => {
  it('returns the settings view', async () => {
    const { svc, settings } = make();
    await expect(svc.settingsView()).resolves.toBe(VIEW);
    expect(settings.getView).toHaveBeenCalledTimes(1);
  });

  it('updateSettings audits actual changes and skips audit for no-ops', async () => {
    const { svc, settings, audit } = make();
    settings.update.mockResolvedValueOnce({
      settings: { ...VIEW, signupsEnabled: false },
      changes: { signupsEnabled: { from: true, to: false } },
    });

    const result = await svc.updateSettings(ACTOR, { signupsEnabled: false });

    expect(result.signupsEnabled).toBe(false);
    expect(settings.update).toHaveBeenCalledWith({ signupsEnabled: false }, ACTOR.email);
    expect(audit.log).toHaveBeenCalledWith({
      userId: ACTOR.id,
      email: ACTOR.email,
      action: 'ADMIN_SETTINGS_UPDATED',
      detail: {
        actorId: ACTOR.id,
        actorEmail: ACTOR.email,
        changes: { signupsEnabled: { from: true, to: false } },
      },
    });

    audit.log.mockClear();
    settings.update.mockResolvedValueOnce({ settings: VIEW, changes: {} });
    await svc.updateSettings(ACTOR, { maintenanceMode: false });
    expect(audit.log).not.toHaveBeenCalled();
  });

  it('throttleStatus falls back to env config and merges in-memory + audit alerts', async () => {
    const { svc, ds, settings, alerts } = make();
    settings.getThrottleOverride.mockResolvedValueOnce(null);
    ds.queryQueue = [[{ count: 3 }], [{ email: 'a@example.com', count: 2 }, { email: 'b@example.com', count: 1 }]];
    alerts.record({
      at: '2026-12-29T10:00:00.000Z',
      ip: '1.2.3.4',
      method: 'POST',
      path: '/posts',
      userId: null,
      email: null,
      limit: 100,
      ttlMs: 60000,
    });
    alerts.record({
      at: '2026-12-29T10:01:00.000Z',
      ip: '5.6.7.8',
      method: 'GET',
      path: '/admin/users',
      userId: 'u1',
      email: 'a@example.com',
      limit: 100,
      ttlMs: 60000,
    });

    const status = await svc.throttleStatus();

    expect(status.env).toEqual({ ttlMs: 60_000, limit: 100 });
    expect(status.override).toBeNull();
    expect(status.effective).toEqual({ ttlMs: 60_000, limit: 100, source: 'env' });
    expect(status.alerts.throttledSinceBoot).toBe(2);
    expect(status.alerts.recentThrottled.map((e) => e.ip)).toEqual(['5.6.7.8', '1.2.3.4']);
    expect(status.alerts.accessDeniedLast24h).toBe(3);
    expect(status.alerts.topDeniedSubjects).toEqual([
      { email: 'a@example.com', count: 2 },
      { email: 'b@example.com', count: 1 },
    ]);
    expect(ds.queryCalls[0].sql).toContain('ACCESS_DENIED');
    expect(ds.queryCalls[0].params[0]).toBeInstanceOf(Date);
    expect(ds.queryCalls[1].sql).toContain('GROUP BY email');
  });

  it('throttleStatus prefers a stored override and degrades alerts when the DB fails', async () => {
    const { svc, ds, settings } = make();
    settings.getThrottleOverride.mockResolvedValueOnce({
      ttlMs: 30_000,
      limit: 25,
      updatedAt: '2026-12-29T00:00:00.000Z',
      updatedBy: 'admin@example.com',
    });
    ds.fail = true;
    const status = await svc.throttleStatus();
    expect(status.override).toMatchObject({ ttlMs: 30_000, limit: 25 });
    expect(status.effective).toEqual({ ttlMs: 30_000, limit: 25, source: 'override' });
    expect(status.alerts.accessDeniedLast24h).toBe(0);
    expect(status.alerts.topDeniedSubjects).toEqual([]);
    expect(status.alerts.throttledSinceBoot).toBe(0);
  });

  it('updateThrottle stores an override and audits from/to', async () => {
    const { svc, settings, audit } = make();
    settings.setThrottleOverride.mockResolvedValueOnce({
      from: null,
      to: { ttlMs: 30_000, limit: 50 },
    });
    settings.getThrottleOverride.mockResolvedValueOnce(null);

    const status = await svc.updateThrottle(ACTOR, { ttlMs: 30_000, limit: 50 });

    expect(settings.setThrottleOverride).toHaveBeenCalledWith(
      { ttlMs: 30_000, limit: 50 },
      ACTOR.email,
    );
    expect(audit.log).toHaveBeenCalledWith({
      userId: ACTOR.id,
      email: ACTOR.email,
      action: 'ADMIN_THROTTLE_UPDATED',
      detail: {
        actorId: ACTOR.id,
        actorEmail: ACTOR.email,
        from: null,
        to: { ttlMs: 30_000, limit: 50 },
        reset: false,
      },
    });
    expect(status.effective).toEqual({ ttlMs: 60_000, limit: 100, source: 'env' });
  });

  it('updateThrottle with reset clears the override and audits reset=true', async () => {
    const { svc, settings, audit } = make();
    settings.setThrottleOverride.mockResolvedValueOnce({
      from: {
        ttlMs: 30_000,
        limit: 50,
        updatedAt: '2026-12-29T00:00:00.000Z',
        updatedBy: 'admin@example.com',
      },
      to: null,
    });
    settings.getThrottleOverride.mockResolvedValueOnce(null);

    await svc.updateThrottle(ACTOR, { reset: true });

    expect(settings.setThrottleOverride).toHaveBeenCalledWith(null, ACTOR.email);
    expect(audit.log).toHaveBeenCalledWith({
      userId: ACTOR.id,
      email: ACTOR.email,
      action: 'ADMIN_THROTTLE_UPDATED',
      detail: {
        actorId: ACTOR.id,
        actorEmail: ACTOR.email,
        from: { ttlMs: 30_000, limit: 50 },
        to: null,
        reset: true,
      },
    });
  });
});
