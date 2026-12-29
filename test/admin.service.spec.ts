import {
  AdminService,
  extractSetCookies,
  fillDayRange,
  fillSignupDays,
} from '../src/modules/admin/admin.service';
import type { AuthenticatedUser } from '../src/common/decorators/current-user.decorator';

/**
 * AdminService unit tests against hand-rolled Kysely + TypeORM DataSource
 * stubs (same style as posts.service.spec.ts). Every builder's calls are
 * recorded so filters, clamping, guard rails (self-change, last admin) and
 * audit payloads are verified without a real DB.
 */

type Call = { method: string; args: unknown[] };

class FakeQb {
  calls: Call[] = [];

  constructor(
    private readonly db: FakeKysely,
    private readonly result: unknown,
  ) {}

  private rec(method: string, args: unknown[]): this {
    this.calls.push({ method, args });
    return this;
  }

  select(...a: unknown[]): this {
    return this.rec('select', a);
  }
  leftJoin(...a: unknown[]): this {
    return this.rec('leftJoin', a);
  }
  where(...a: unknown[]): this {
    return this.rec('where', a);
  }
  groupBy(...a: unknown[]): this {
    return this.rec('groupBy', a);
  }
  orderBy(...a: unknown[]): this {
    return this.rec('orderBy', a);
  }
  limit(...a: unknown[]): this {
    return this.rec('limit', a);
  }
  offset(...a: unknown[]): this {
    return this.rec('offset', a);
  }
  distinct(): this {
    return this.rec('distinct', []);
  }
  forUpdate(): this {
    return this.rec('forUpdate', []);
  }
  set(...a: unknown[]): this {
    return this.rec('set', a);
  }
  returning(...a: unknown[]): this {
    return this.rec('returning', a);
  }

  execute(): Promise<unknown> {
    this.rec('execute', []);
    if (this.result === undefined) return Promise.resolve([]);
    return Promise.resolve(Array.isArray(this.result) ? this.result : [this.result]);
  }
  executeTakeFirst(): Promise<unknown> {
    this.rec('executeTakeFirst', []);
    if (Array.isArray(this.result)) return Promise.resolve(this.result[0]);
    return Promise.resolve(this.result);
  }
  executeTakeFirstOrThrow(): Promise<unknown> {
    this.rec('executeTakeFirstOrThrow', []);
    const value = Array.isArray(this.result) ? this.result[0] : this.result;
    if (value === undefined || value === null) {
      return Promise.reject(new Error('executeTakeFirstOrThrow: no result'));
    }
    return Promise.resolve(value);
  }
}

class FakeKysely {
  builders: Array<{ builder: FakeQb; table: string }> = [];

  constructor(private readonly results: unknown[] = []) {}

  private next(): unknown {
    return this.results.shift();
  }

  private make(method: string, table: string): FakeQb {
    const qb = new FakeQb(this, this.next());
    qb.calls.push({ method, args: [table] });
    this.builders.push({ builder: qb, table });
    return qb;
  }

  selectFrom(table: string): FakeQb {
    return this.make('selectFrom', table);
  }
  updateTable(table: string): FakeQb {
    return this.make('updateTable', table);
  }
  deleteFrom(table: string): FakeQb {
    return this.make('deleteFrom', table);
  }
  transaction(): { execute: <T>(cb: (trx: FakeKysely) => Promise<T>) => Promise<T> } {
    return { execute: async <T>(cb: (trx: FakeKysely) => Promise<T>) => cb(this) };
  }
}

class FakeRepo {
  deleted: unknown[] = [];
  profileRow: unknown = undefined;
  deleteResult: { affected: number } = { affected: 1 };

  constructor(public readonly name: string) {}

  async findOne(): Promise<unknown> {
    return this.profileRow;
  }
  async delete(criteria: unknown): Promise<{ affected: number }> {
    this.deleted.push(criteria);
    return this.deleteResult;
  }
}

class FakeDS {
  isInitialized = true;
  queryQueue: unknown[][] = [];
  queryCalls: Array<{ sql: string; params: unknown[] }> = [];
  private readonly repos: Map<string, FakeRepo>;

  constructor(repos: FakeRepo[] = []) {
    this.repos = new Map(repos.map((r) => [r.name, r]));
  }

  async initialize(): Promise<unknown> {
    return this;
  }
  getRepository(entity: abstract new () => unknown): FakeRepo {
    const name = (entity as { name: string }).name;
    const repo = this.repos.get(name);
    if (!repo) throw new Error(`No fake repo registered for ${name}`);
    return repo;
  }
  async query(sql: string, params: unknown[] = []): Promise<unknown[]> {
    this.queryCalls.push({ sql, params });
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

const TARGET_ID = 'target-1';

const CONTENT_ROW = {
  posts: 4,
  conversations: 2,
  messages: 9,
  todos: 1,
  notes: 2,
  files: 3,
  folders: 4,
  documents: 0,
  components: 1,
  presets: 0,
  experts: 1,
  tools: 2,
  snippets: 3,
  artboards: 5,
};

const USER_DB_ROW = {
  id: TARGET_ID,
  name: 'Target User',
  email: 'target@example.com',
  username: 'target',
  image: 'https://img.example/t.png',
  role: 'user',
  emailVerified: true,
  createdAt: new Date('2026-01-02T03:04:05Z'),
  sessionCount: 3,
  activeSessions: 1,
};

const POST_DB_ROW = {
  id: '0b9e6c50-1f2e-4a3c-8d5b-2a1f3e4c5b6a',
  userId: TARGET_ID,
  resourceType: 'todo',
  resourceId: '11111111-1111-4111-8111-111111111111',
  title: 'Shared todo',
  description: 'desc',
  componentPreview: null,
  createdAt: new Date('2026-02-01T00:00:00Z'),
  updatedAt: new Date('2026-02-01T00:00:00Z'),
  authorUsername: 'target',
  authorName: 'Target User',
  authorEmail: 'target@example.com',
  authorImage: null,
  voteCount: 7,
};

function make(opts: { kysely?: unknown[]; repos?: FakeRepo[]; ds?: FakeDS } = {}) {
  const db = new FakeKysely(opts.kysely ?? []);
  const ds = opts.ds ?? new FakeDS(opts.repos ?? []);
  const audit = {
    log: jest.fn(
      async (_event: {
        userId?: string | null;
        email?: string | null;
        action: string;
        detail?: Record<string, unknown> | null;
      }) => undefined,
    ),
    list: jest.fn(async (p: { page?: number; limit?: number; userId?: string }) => ({
      items: [] as Array<{
        id: string;
        userId: string | null;
        email: string | null;
        action: string;
        detail: Record<string, unknown> | null;
        createdAt: Date;
      }>,
      total: 0,
      page: p.page ?? 1,
      limit: p.limit ?? 20,
      totalPages: 0,
    })),
  };
  const auth = {
    api: {
      sendVerificationEmail: jest.fn(async () => ({ status: true })),
      requestPasswordReset: jest.fn(async () => ({ status: true })),
      impersonateUser: jest.fn(async () => ({
        headers: cookieHeaders([
          'better-auth.session_token=imp-token; Path=/; HttpOnly',
          'admin_session=parked-admin; Path=/; HttpOnly',
        ]),
        response: {
          session: { id: 'imp-sess', expiresAt: new Date('2026-12-29T13:00:00.000Z') },
          user: { name: 'Target User', email: 'target@example.com' },
        },
      })),
      stopImpersonating: jest.fn(async () => ({
        headers: cookieHeaders(['better-auth.session_token=admin-token; Path=/; HttpOnly']),
        response: { user: { id: 'admin-1', email: 'admin@example.com' } },
      })),
    },
  };
  const config = {
    frontendUrl: 'https://app.example.com/',
    adminEmails: ['owner@example.com'],
  };
  const svc = new AdminService(
    db as never,
    ds as never,
    audit as never,
    config as never,
    auth as never,
  );
  return { svc, db, ds, audit, auth, config };
}

/** Collect a builder's recorded calls by method name. */
const callsOf = (builder: FakeQb, method: string): unknown[][] =>
  builder.calls.filter((c) => c.method === method).map((c) => c.args);

/** Minimal Web Headers stand-in exposing Node 20+'s getSetCookie(). */
const cookieHeaders = (cookies: string[]): Headers =>
  ({
    getSetCookie: () => cookies,
    get: (name: string) =>
      name.toLowerCase() === 'set-cookie' ? cookies.join(', ') : null,
  }) as unknown as Headers;

const REQUEST_HEADERS = new Headers({ cookie: 'better-auth.session_token=admin-token' });
const TARGET_REF = {
  id: TARGET_ID,
  email: 'target@example.com',
  name: 'Target User',
  role: 'user',
  emailVerified: true,
};
const IMPERSONATED_ACTOR: AuthenticatedUser = {
  ...ACTOR,
  id: TARGET_ID,
  email: 'target@example.com',
  name: 'Target User',
  role: 'user',
};

describe('fillDayRange', () => {
  it('fills an arbitrary-length continuous UTC window ending on now', () => {
    const out = fillDayRange(
      [
        { day: '2026-12-29', count: '2' },
        { day: '2026-12-25', count: 4 },
      ],
      7,
      new Date('2026-12-29T18:30:00Z'),
    );
    expect(out).toHaveLength(7);
    expect(out[0]).toEqual({ date: '2026-12-23', count: 0 });
    expect(out[2]).toEqual({ date: '2026-12-25', count: 4 });
    expect(out[6]).toEqual({ date: '2026-12-29', count: 2 });
    expect(fillDayRange([], 90, new Date('2026-12-29T00:00:00Z'))).toHaveLength(90);
    expect(fillDayRange([], 0, new Date('2026-12-29T00:00:00Z'))).toHaveLength(1);
  });
});

describe('extractSetCookies', () => {
  it('prefers getSetCookie() and falls back to the combined header', () => {
    expect(extractSetCookies(cookieHeaders(['a=1', 'b=2']))).toEqual(['a=1', 'b=2']);
    const combined = {
      get: (name: string) =>
        name.toLowerCase() === 'set-cookie' ? 'a=1; Path=/, b=2; Path=/' : null,
    } as unknown as Headers;
    expect(extractSetCookies(combined)).toEqual(['a=1; Path=/, b=2; Path=/']);
    expect(extractSetCookies(undefined)).toEqual([]);
    expect(extractSetCookies(new Headers())).toEqual([]);
  });
});

describe('fillSignupDays', () => {
  it('zero-fills a continuous 30-day UTC window ending on now', () => {
    const out = fillSignupDays(
      [
        { day: '2026-12-29', count: '3' },
        { day: '2026-12-01', count: 2 },
        { day: '2020-01-01', count: 99 }, // outside the window -> ignored
      ],
      new Date('2026-12-29T18:30:00Z'),
    );
    expect(out).toHaveLength(30);
    expect(out[0]).toEqual({ date: '2026-11-30', count: 0 });
    expect(out[28]).toEqual({ date: '2026-12-28', count: 0 });
    expect(out[29]).toEqual({ date: '2026-12-29', count: 3 });
    expect(out.reduce((sum, d) => sum + d.count, 0)).toBe(5);
  });
});

describe('AdminService — stats', () => {
  it('combines auth aggregates, domain counts and a zero-filled 30-day signup series', async () => {
    const today = new Date().toISOString().slice(0, 10);
    const { svc, ds } = make({
      kysely: [
        { users: 10, verifiedUsers: 6, unverifiedUsers: 4, admins: 2, signups30d: 3 },
        { activeSessions: 5 },
      ],
      ds: new FakeDS(),
    });
    ds.queryQueue = [[CONTENT_ROW], [{ day: today, count: 2 }]];

    const stats = await svc.stats();

    expect(stats).toMatchObject({
      users: 10,
      verifiedUsers: 6,
      unverifiedUsers: 4,
      admins: 2,
      signups30d: 3,
      activeSessions: 5,
      posts: 4,
      conversations: 2,
      messages: 9,
    });
    expect(stats.content).toEqual({
      todos: 1,
      notes: 2,
      files: 3,
      folders: 4,
      documents: 0,
      components: 1,
      presets: 0,
      experts: 1,
      tools: 2,
      snippets: 3,
      artboards: 5,
    });
    expect(stats.signupsByDay).toHaveLength(30);
    expect(stats.signupsByDay[29]).toEqual({ date: today, count: 2 });
    // fillSignupDays delegates to the generic fillDayRange helper.
    expect(fillSignupDays([{ day: today, count: 2 }], new Date())).toEqual(stats.signupsByDay);
    // Domain query counts every table incl. artboard in one round-trip.
    expect(ds.queryCalls[0].sql).toContain('FROM "post"');
    expect(ds.queryCalls[0].sql).toContain('FROM "artboard"');
    expect(ds.queryCalls[0].sql).toContain('FROM "conversation"');
    expect(ds.queryCalls[1].sql).toContain('FROM "user"');
  });
});

describe('AdminService — listUsers', () => {
  it('applies search/role/verified filters, clamps limit, and maps rows', async () => {
    const { svc, db } = make({
      kysely: [[USER_DB_ROW], { total: 101 }],
    });

    const page = await svc.listUsers({
      page: 2,
      limit: 500,
      search: '50%_off',
      role: 'admin',
      verified: true,
    });

    expect(page).toMatchObject({ total: 101, page: 2, limit: 100, totalPages: 2 });
    expect(page.items[0]).toEqual({
      id: TARGET_ID,
      name: 'Target User',
      email: 'target@example.com',
      username: 'target',
      image: 'https://img.example/t.png',
      role: 'user',
      emailVerified: true,
      createdAt: new Date('2026-01-02T03:04:05Z'),
      sessionCount: 3,
      activeSessions: 1,
    });

    const listBuilder = db.builders[0].builder;
    expect(callsOf(listBuilder, 'limit')).toEqual([[100]]);
    expect(callsOf(listBuilder, 'offset')).toEqual([[100]]);
    // LIKE wildcards escaped: 50%_off -> 50\%\_off
    const whereCall = callsOf(listBuilder, 'where')[0][0] as (
      eb: unknown,
    ) => unknown;
    const fakeEb = Object.assign(
      (col: string, op: string, value: unknown) => ({ col, op, value }),
      { or: (items: unknown[]) => ({ or: items }) },
    );
    expect(whereCall(fakeEb)).toEqual({
      or: [
        { col: 'user.name', op: 'ilike', value: '%50\\%\\_off%' },
        { col: 'user.email', op: 'ilike', value: '%50\\%\\_off%' },
        { col: 'user.username', op: 'ilike', value: '%50\\%\\_off%' },
      ],
    });
    const whereArgs = callsOf(listBuilder, 'where').slice(1);
    expect(whereArgs).toContainEqual(['user.role', '=', 'admin']);
    expect(whereArgs).toContainEqual(['user.emailVerified', '=', true]);

    // COUNT shares the same filters and does not join sessions.
    const countBuilder = db.builders[1].builder;
    expect(callsOf(countBuilder, 'leftJoin')).toHaveLength(0);
    const listWhere = callsOf(listBuilder, 'where');
    const countWhere = callsOf(countBuilder, 'where');
    expect(countWhere).toHaveLength(listWhere.length);
    // Same filter shape: callback for search + identical literal conditions.
    expect(typeof countWhere[0][0]).toBe('function');
    expect(countWhere.slice(1)).toEqual(listWhere.slice(1));
  });

  it('defaults to page 1 / limit 20 with no filters', async () => {
    const { svc, db } = make({ kysely: [[], { total: 0 }] });
    const page = await svc.listUsers({});
    expect(page).toMatchObject({ items: [], total: 0, page: 1, limit: 20, totalPages: 0 });
    expect(callsOf(db.builders[0].builder, 'where')).toHaveLength(0);
  });
});

describe('AdminService — userDetail', () => {
  it('returns undefined when the user does not exist', async () => {
    const { svc } = make({ kysely: [undefined] });
    await expect(svc.userDetail('missing', ACTOR)).resolves.toBeUndefined();
  });

  it('assembles profile, counts, sessions (no token), providers, posts and audit', async () => {
    const profileRepo = new FakeRepo('Profile');
    profileRepo.profileRow = { nickname: 'cbabcde' };
    const ds = new FakeDS([profileRepo]);
    ds.queryQueue = [
      [CONTENT_ROW],
      [POST_DB_ROW],
      [{ cnt: 1 }],
    ];
    const { svc, db, audit } = make({
      kysely: [
        USER_DB_ROW,
        [
          {
            id: 'sess-1',
            createdAt: new Date('2026-12-01T00:00:00Z'),
            expiresAt: new Date(Date.now() + 3600_000),
            ipAddress: '1.2.3.4',
            userAgent: 'jest-agent',
          },
          {
            id: 'sess-old',
            createdAt: new Date('2026-11-01T00:00:00Z'),
            expiresAt: new Date(Date.now() - 3600_000),
            ipAddress: null,
            userAgent: null,
          },
        ],
        [{ providerId: 'credential' }, { providerId: 'github' }],
      ],
      ds,
    });
    audit.list.mockResolvedValueOnce({
      items: [
        {
          id: 'audit-1',
          userId: TARGET_ID,
          email: 'target@example.com',
          action: 'ADMIN_VERIFICATION_SENT',
          detail: { actorId: ACTOR.id },
          createdAt: new Date('2026-12-20T00:00:00Z'),
        },
      ],
      total: 1,
      page: 1,
      limit: 10,
      totalPages: 1,
    });

    const detail = await svc.userDetail(TARGET_ID, ACTOR);

    expect(detail).toMatchObject({
      id: TARGET_ID,
      nickname: 'cbabcde',
      providers: ['credential', 'github'],
      isSelf: false,
      canImpersonate: true,
      envAdmin: false,
    });
    expect(detail?.counts.artboards).toBe(5);
    expect(detail?.sessions).toHaveLength(2);
    expect(detail?.sessions[0]).toMatchObject({ id: 'sess-1', active: true, ipAddress: '1.2.3.4' });
    expect(detail?.sessions[1]).toMatchObject({ id: 'sess-old', active: false });
    // The session token column is NEVER selected or exposed.
    expect(JSON.stringify(detail)).not.toContain('token');
    const sessionBuilder = db.builders.find(
      (b) => b.table === 'session' && callsOf(b.builder, 'select')[0]?.[0] instanceof Array,
    )?.builder;
    expect(sessionBuilder).toBeDefined();
    expect(callsOf(sessionBuilder as FakeQb, 'select')[0][0]).not.toContain('token');
    expect(detail?.recentPosts[0]).toMatchObject({
      id: POST_DB_ROW.id,
      voteCount: 7,
      author: { id: TARGET_ID, email: 'target@example.com', username: 'target' },
    });
    expect(detail?.recentAuditLogs[0].action).toBe('ADMIN_VERIFICATION_SENT');
    expect(audit.list).toHaveBeenCalledWith({ page: 1, limit: 10, userId: TARGET_ID });
    // recent posts query is scoped to the author
    expect(ds.queryCalls[1].params[0]).toBe(TARGET_ID);
    expect(ds.queryCalls[1].sql).toContain('p.user_id = $1');
    // per-user content counts query
    expect(ds.queryCalls[0].sql).toContain('"user_id" = $1');
    expect(ds.queryCalls[0].sql).toContain('"artboard"');
  });

  it('forbids impersonation for admin targets and for the actor themselves', async () => {
    const adminDs = new FakeDS([new FakeRepo('Profile')]);
    adminDs.queryQueue = [[CONTENT_ROW], [], [{ cnt: 0 }]];
    const adminDetail = await make({
      kysely: [{ ...USER_DB_ROW, role: 'admin' }, [], []],
      ds: adminDs,
    }).svc.userDetail(TARGET_ID, ACTOR);
    expect(adminDetail?.canImpersonate).toBe(false);

    const selfDs = new FakeDS([new FakeRepo('Profile')]);
    selfDs.queryQueue = [[CONTENT_ROW], [], [{ cnt: 0 }]];
    const selfDetail = await make({
      kysely: [{ ...USER_DB_ROW, id: ACTOR.id }, [], []],
      ds: selfDs,
    }).svc.userDetail(ACTOR.id, ACTOR);
    expect(selfDetail?.isSelf).toBe(true);
    expect(selfDetail?.canImpersonate).toBe(false);
  });

  it('flags envAdmin when the email is in ADMIN_EMAIL', async () => {
    const envRow = { ...USER_DB_ROW, email: 'OWNER@example.com' };
    const ds = new FakeDS([new FakeRepo('Profile')]);
    ds.queryQueue = [[CONTENT_ROW], [], [{ cnt: 0 }]];
    const { svc } = make({ kysely: [envRow, [], []], ds });
    const detail = await svc.userDetail(TARGET_ID, ACTOR);
    expect(detail?.envAdmin).toBe(true);
    expect(detail?.nickname).toBeNull();
  });
});

describe('AdminService — updateUserRole', () => {
  it('blocks changing your own role', async () => {
    const { svc, db, audit } = make({ kysely: [] });
    await expect(svc.updateUserRole(ACTOR, ACTOR.id, 'user')).rejects.toMatchObject({
      status: 400,
    });
    expect(db.builders).toHaveLength(0);
    expect(audit.log).not.toHaveBeenCalled();
  });

  it('refuses to demote the last admin', async () => {
    const { svc, db, audit } = make({
      kysely: [
        { id: TARGET_ID, email: 'target@example.com', name: 'Target', role: 'admin', emailVerified: true },
        [{ id: TARGET_ID }],
      ],
    });
    await expect(svc.updateUserRole(ACTOR, TARGET_ID, 'user')).rejects.toMatchObject({
      status: 400,
      message: 'Cannot demote the last admin',
    });
    expect(db.builders.some((b) => b.table === 'user' && b.builder.calls.some((c) => c.method === 'updateTable'))).toBe(false);
    expect(audit.log).not.toHaveBeenCalled();
  });

  it('demotes an admin, updates the row and audits ADMIN_ROLE_CHANGED', async () => {
    const ds = new FakeDS([new FakeRepo('Profile')]);
    ds.queryQueue = [[CONTENT_ROW], [], [{ cnt: 0 }]];
    const { svc, db, audit } = make({
      kysely: [
        { id: TARGET_ID, email: 'target@example.com', name: 'Target', role: 'admin', emailVerified: true },
        [{ id: TARGET_ID }, { id: ACTOR.id }],
        [], // update result
        { ...USER_DB_ROW, role: 'user' }, // userDetail -> userById
        [], // sessions
        [], // providers
      ],
      ds,
    });

    const detail = await svc.updateUserRole(ACTOR, TARGET_ID, 'user');

    expect(detail.role).toBe('user');
    expect(audit.log).toHaveBeenCalledWith({
      userId: TARGET_ID,
      email: 'target@example.com',
      action: 'ADMIN_ROLE_CHANGED',
      detail: {
        actorId: ACTOR.id,
        actorEmail: ACTOR.email,
        targetUserId: TARGET_ID,
        targetEmail: 'target@example.com',
        from: 'admin',
        to: 'user',
      },
    });
    const update = db.builders.find((b) => b.table === 'user' && b.builder.calls.some((c) => c.method === 'set'))!;
    expect(callsOf(update.builder, 'set')[0][0]).toMatchObject({ role: 'user' });
    expect(callsOf(update.builder, 'where')).toEqual([['id', '=', TARGET_ID]]);
    // Admin rows were locked before the demotion.
    expect(db.builders[1].builder.calls.some((c) => c.method === 'forUpdate')).toBe(true);
  });

  it('promotes a regular user without the last-admin lock', async () => {
    const ds = new FakeDS([new FakeRepo('Profile')]);
    ds.queryQueue = [[CONTENT_ROW], [], [{ cnt: 0 }]];
    const { svc, db, audit } = make({
      kysely: [
        { id: TARGET_ID, email: 'target@example.com', name: 'Target', role: 'user', emailVerified: true },
        [], // update result
        { ...USER_DB_ROW, role: 'admin' }, // detail user row
        [], // sessions
        [], // providers
      ],
      ds,
    });
    const detail = await svc.updateUserRole(ACTOR, TARGET_ID, 'admin');
    expect(detail.role).toBe('admin');
    expect(audit.log.mock.calls[0][0]).toMatchObject({
      action: 'ADMIN_ROLE_CHANGED',
      detail: { from: 'user', to: 'admin' },
    });
    expect(db.builders.some((b) => b.builder.calls.some((c) => c.method === 'forUpdate'))).toBe(false);
  });

  it('is a no-op (no update, no audit) when the role is unchanged', async () => {
    const ds = new FakeDS([new FakeRepo('Profile')]);
    ds.queryQueue = [[CONTENT_ROW], [], [{ cnt: 0 }]];
    const { svc, db, audit } = make({
      kysely: [
        { id: TARGET_ID, email: 'target@example.com', name: 'Target', role: 'user', emailVerified: true },
        USER_DB_ROW,
        [],
        [],
      ],
      ds,
    });
    await svc.updateUserRole(ACTOR, TARGET_ID, 'user');
    expect(audit.log).not.toHaveBeenCalled();
    expect(db.builders.some((b) => b.builder.calls.some((c) => c.method === 'set'))).toBe(false);
  });

  it('404s for an unknown target', async () => {
    const { svc } = make({ kysely: [undefined] });
    await expect(svc.updateUserRole(ACTOR, 'missing', 'admin')).rejects.toMatchObject({
      status: 404,
    });
  });
});

describe('AdminService — session revoke & account emails', () => {
  it('blocks revoking your own sessions', async () => {
    const { svc } = make();
    await expect(svc.revokeUserSessions(ACTOR, ACTOR.id)).rejects.toMatchObject({ status: 400 });
  });

  it('deletes all target sessions and audits the revoked count', async () => {
    const { svc, db, audit } = make({
      kysely: [
        { id: TARGET_ID, email: 'target@example.com', name: 'Target', role: 'user', emailVerified: false },
        [{ id: 's1' }, { id: 's2' }],
      ],
    });
    const out = await svc.revokeUserSessions(ACTOR, TARGET_ID);
    expect(out).toEqual({ userId: TARGET_ID, revoked: 2 });
    const del = db.builders[1].builder;
    expect(callsOf(del, 'where')).toEqual([['userId', '=', TARGET_ID]]);
    expect(del.calls.some((c) => c.method === 'returning')).toBe(true);
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: TARGET_ID,
        email: 'target@example.com',
        action: 'ADMIN_SESSIONS_REVOKED',
        detail: expect.objectContaining({ actorId: ACTOR.id, revoked: 2 }),
      }),
    );
  });

  it('404s revoking sessions of an unknown user', async () => {
    const { svc } = make({ kysely: [undefined] });
    await expect(svc.revokeUserSessions(ACTOR, 'missing')).rejects.toMatchObject({ status: 404 });
  });

  it('sends verification mail via BetterAuth without session headers and audits it', async () => {
    const { svc, audit, auth } = make({
      kysely: [
        { id: TARGET_ID, email: 'target@example.com', name: 'Target', role: 'user', emailVerified: false },
      ],
    });
    const out = await svc.sendUserVerification(ACTOR, TARGET_ID);
    expect(out).toEqual({ sent: true, email: 'target@example.com' });
    expect(auth.api.sendVerificationEmail).toHaveBeenCalledWith({
      body: {
        email: 'target@example.com',
        callbackURL: 'https://app.example.com/auth/sign-in',
      },
    });
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: TARGET_ID,
        action: 'ADMIN_VERIFICATION_SENT',
        detail: expect.objectContaining({ actorId: ACTOR.id, targetEmail: 'target@example.com' }),
      }),
    );
  });

  it('rejects verification mail for an already verified email', async () => {
    const { svc, auth, audit } = make({
      kysely: [
        { id: TARGET_ID, email: 'target@example.com', name: 'Target', role: 'user', emailVerified: true },
      ],
    });
    await expect(svc.sendUserVerification(ACTOR, TARGET_ID)).rejects.toMatchObject({
      status: 400,
      message: 'Email is already verified',
    });
    expect(auth.api.sendVerificationEmail).not.toHaveBeenCalled();
    expect(audit.log).not.toHaveBeenCalled();
  });

  it('sends a password reset mail with the frontend reset URL and audits it', async () => {
    const { svc, audit, auth } = make({
      kysely: [
        { id: TARGET_ID, email: 'target@example.com', name: 'Target', role: 'user', emailVerified: true },
      ],
    });
    const out = await svc.sendUserPasswordReset(ACTOR, TARGET_ID);
    expect(out).toEqual({ sent: true, email: 'target@example.com' });
    expect(auth.api.requestPasswordReset).toHaveBeenCalledWith({
      body: {
        email: 'target@example.com',
        redirectTo: 'https://app.example.com/auth/reset-password',
      },
    });
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'ADMIN_PASSWORD_RESET_SENT', userId: TARGET_ID }),
    );
  });

  it('404s sending account emails to an unknown user', async () => {
    const { svc, auth } = make({ kysely: [undefined, undefined] });
    await expect(svc.sendUserVerification(ACTOR, 'missing')).rejects.toMatchObject({ status: 404 });
    await expect(svc.sendUserPasswordReset(ACTOR, 'missing')).rejects.toMatchObject({ status: 404 });
    expect(auth.api.sendVerificationEmail).not.toHaveBeenCalled();
    expect(auth.api.requestPasswordReset).not.toHaveBeenCalled();
  });
});

describe('AdminService — post moderation', () => {
  it('lists posts with search/resourceType/votes sort and maps author email', async () => {
    const ds = new FakeDS();
    ds.queryQueue = [[POST_DB_ROW], [{ cnt: 1 }]];
    const { svc } = make({ ds });

    const page = await svc.listPosts({
      page: 1,
      limit: 10,
      search: 'todo',
      resourceType: 'todo',
      sortBy: 'votes',
      sortOrder: 'desc',
    });

    expect(page).toMatchObject({ total: 1, page: 1, limit: 10, totalPages: 1 });
    expect(page.items[0]).toEqual({
      id: POST_DB_ROW.id,
      userId: TARGET_ID,
      resourceType: 'todo',
      resourceId: POST_DB_ROW.resourceId,
      title: 'Shared todo',
      description: 'desc',
      preview: null,
      createdAt: new Date('2026-02-01T00:00:00Z'),
      updatedAt: new Date('2026-02-01T00:00:00Z'),
      author: {
        id: TARGET_ID,
        username: 'target',
        name: 'Target User',
        email: 'target@example.com',
        image: null,
      },
      voteCount: 7,
    });
    const [pageCall, countCall] = ds.queryCalls;
    expect(pageCall.sql).toContain('LEFT JOIN "user" u');
    expect(pageCall.sql).toContain('ORDER BY "voteCount" DESC');
    expect(pageCall.sql).toContain('LIMIT $3 OFFSET $4');
    expect(pageCall.params).toEqual(['todo', '%todo%', 10, 0]);
    expect(countCall.sql).toContain('SELECT COUNT(*)::int AS "cnt" FROM post p');
    expect(countCall.sql).toContain('u.email ILIKE $2');
    expect(countCall.params).toEqual(['todo', '%todo%']);
  });

  it('filters posts by authorId (user detail -> filtered moderation deep link)', async () => {
    const ds = new FakeDS();
    ds.queryQueue = [[POST_DB_ROW], [{ cnt: 1 }]];
    const { svc } = make({ ds });

    const page = await svc.listPosts({ authorId: '  target-1  ', page: 1, limit: 10 });

    expect(page.total).toBe(1);
    expect(ds.queryCalls[0].sql).toContain('p.user_id = $1');
    expect(ds.queryCalls[0].params).toEqual(['target-1', 10, 0]);
    expect(ds.queryCalls[1].sql).toContain('p.user_id = $1');
    expect(ds.queryCalls[1].params).toEqual(['target-1']);
  });

  it('treats a blank authorId as no filter', async () => {
    const ds = new FakeDS();
    ds.queryQueue = [[], [{ cnt: 0 }]];
    const { svc } = make({ ds });
    await svc.listPosts({ authorId: '   ', page: 1, limit: 10 });
    expect(ds.queryCalls[0].sql).not.toContain('p.user_id =');
    expect(ds.queryCalls[0].params).toEqual([10, 0]);
  });

  it('404s removing an unknown post and never deletes', async () => {
    const postRepo = new FakeRepo('Post');
    const ds = new FakeDS([postRepo]);
    ds.queryQueue = [[]];
    const { svc, audit } = make({ ds });
    await expect(
      svc.removePost(ACTOR, '0b9e6c50-1f2e-4a3c-8d5b-2a1f3e4c5b6a'),
    ).rejects.toMatchObject({ status: 404 });
    expect(postRepo.deleted).toHaveLength(0);
    expect(audit.log).not.toHaveBeenCalled();
  });

  it('deletes a post and audits ADMIN_POST_REMOVED with the author as subject', async () => {
    const postRepo = new FakeRepo('Post');
    const ds = new FakeDS([postRepo]);
    ds.queryQueue = [
      [
        {
          id: POST_DB_ROW.id,
          userId: TARGET_ID,
          title: 'Shared todo',
          resourceType: 'todo',
          resourceId: POST_DB_ROW.resourceId,
          authorEmail: 'target@example.com',
        },
      ],
    ];
    const { svc, audit } = make({ ds });

    const out = await svc.removePost(ACTOR, POST_DB_ROW.id);

    expect(out).toEqual({ removed: true, id: POST_DB_ROW.id });
    expect(postRepo.deleted).toEqual([{ id: POST_DB_ROW.id }]);
    expect(audit.log).toHaveBeenCalledWith({
      userId: TARGET_ID,
      email: 'target@example.com',
      action: 'ADMIN_POST_REMOVED',
      detail: {
        actorId: ACTOR.id,
        actorEmail: ACTOR.email,
        postId: POST_DB_ROW.id,
        title: 'Shared todo',
        resourceType: 'todo',
        resourceId: POST_DB_ROW.resourceId,
      },
    });
  });
});

describe('AdminService — startImpersonation', () => {
  it('requires explicit consent before touching BetterAuth', async () => {
    const { svc, db, auth, audit } = make({ kysely: [] });
    await expect(
      svc.startImpersonation(ACTOR, TARGET_ID, REQUEST_HEADERS, false),
    ).rejects.toMatchObject({ status: 400 });
    expect(db.builders).toHaveLength(0);
    expect(auth.api.impersonateUser).not.toHaveBeenCalled();
    expect(audit.log).not.toHaveBeenCalled();
  });

  it('blocks impersonating yourself', async () => {
    const { svc, auth } = make({ kysely: [] });
    await expect(
      svc.startImpersonation(ACTOR, ACTOR.id, REQUEST_HEADERS, true),
    ).rejects.toMatchObject({ status: 400, message: 'You cannot impersonate yourself' });
    expect(auth.api.impersonateUser).not.toHaveBeenCalled();
  });

  it('404s for an unknown target user', async () => {
    const { svc, auth, audit } = make({ kysely: [undefined] });
    await expect(
      svc.startImpersonation(ACTOR, 'missing', REQUEST_HEADERS, true),
    ).rejects.toMatchObject({ status: 404 });
    expect(auth.api.impersonateUser).not.toHaveBeenCalled();
    expect(audit.log).not.toHaveBeenCalled();
  });

  it('blocks impersonating admin accounts', async () => {
    const { svc, auth, audit } = make({
      kysely: [{ ...TARGET_REF, role: 'admin' }],
    });
    await expect(
      svc.startImpersonation(ACTOR, TARGET_ID, REQUEST_HEADERS, true),
    ).rejects.toMatchObject({ status: 400, message: 'Admin accounts cannot be impersonated' });
    expect(auth.api.impersonateUser).not.toHaveBeenCalled();
    expect(audit.log).not.toHaveBeenCalled();
  });

  it('starts the BetterAuth session, returns Set-Cookie values and audits the start', async () => {
    const { svc, auth, audit } = make({ kysely: [TARGET_REF] });

    const out = await svc.startImpersonation(ACTOR, TARGET_ID, REQUEST_HEADERS, true);

    expect(auth.api.impersonateUser).toHaveBeenCalledWith({
      body: { userId: TARGET_ID },
      headers: REQUEST_HEADERS,
      returnHeaders: true,
    });
    expect(out).toEqual({
      userId: TARGET_ID,
      userName: 'Target User',
      userEmail: 'target@example.com',
      expiresAt: '2026-12-29T13:00:00.000Z',
      cookies: [
        'better-auth.session_token=imp-token; Path=/; HttpOnly',
        'admin_session=parked-admin; Path=/; HttpOnly',
      ],
    });
    expect(audit.log).toHaveBeenCalledWith({
      userId: TARGET_ID,
      email: 'target@example.com',
      action: 'ADMIN_IMPERSONATION_STARTED',
      detail: {
        actorId: ACTOR.id,
        actorEmail: ACTOR.email,
        targetUserId: TARGET_ID,
        targetEmail: 'target@example.com',
        sessionId: 'imp-sess',
        expiresAt: '2026-12-29T13:00:00.000Z',
      },
    });
  });

  it('maps BetterAuth failures to 400 and does not audit', async () => {
    const { svc, auth, audit } = make({ kysely: [TARGET_REF] });
    auth.api.impersonateUser.mockRejectedValueOnce(new Error('Forbidden'));
    await expect(
      svc.startImpersonation(ACTOR, TARGET_ID, REQUEST_HEADERS, true),
    ).rejects.toMatchObject({ status: 400, message: 'Forbidden' });
    expect(audit.log).not.toHaveBeenCalled();
  });

  it('rejects when BetterAuth returned no session cookies (session not established)', async () => {
    const { svc, auth, audit } = make({ kysely: [TARGET_REF] });
    auth.api.impersonateUser.mockResolvedValueOnce({
      headers: cookieHeaders([]),
      response: { session: { id: 'imp-sess' }, user: { name: 'Target User' } },
    } as never);
    await expect(
      svc.startImpersonation(ACTOR, TARGET_ID, REQUEST_HEADERS, true),
    ).rejects.toMatchObject({ status: 400 });
    expect(audit.log).not.toHaveBeenCalled();
  });
});

describe('AdminService — stopImpersonation', () => {
  it('restores the admin session, returns cookies and audits with the admin as actor', async () => {
    const { svc, auth, audit } = make({ kysely: [] });

    const out = await svc.stopImpersonation(IMPERSONATED_ACTOR, ACTOR.id, REQUEST_HEADERS);

    expect(auth.api.stopImpersonating).toHaveBeenCalledWith({
      headers: REQUEST_HEADERS,
      returnHeaders: true,
    });
    expect(out).toEqual({
      stopped: true,
      cookies: ['better-auth.session_token=admin-token; Path=/; HttpOnly'],
    });
    expect(audit.log).toHaveBeenCalledWith({
      userId: TARGET_ID,
      email: 'target@example.com',
      action: 'ADMIN_IMPERSONATION_STOPPED',
      detail: {
        actorId: ACTOR.id,
        actorEmail: 'admin@example.com',
        targetUserId: TARGET_ID,
        targetEmail: 'target@example.com',
      },
    });
  });

  it('falls back to the auth user row for the admin email when the response omits it', async () => {
    const { svc, auth, audit } = make({ kysely: [{ email: 'admin@example.com' }] });
    auth.api.stopImpersonating.mockResolvedValueOnce({
      headers: cookieHeaders(['better-auth.session_token=admin-token; Path=/']),
      response: {},
    } as never);

    await svc.stopImpersonation(IMPERSONATED_ACTOR, ACTOR.id, REQUEST_HEADERS);

    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'ADMIN_IMPERSONATION_STOPPED',
        detail: expect.objectContaining({ actorId: ACTOR.id, actorEmail: 'admin@example.com' }),
      }),
    );
  });

  it('maps BetterAuth failures to 400 and does not audit', async () => {
    const { svc, auth, audit } = make({ kysely: [] });
    auth.api.stopImpersonating.mockRejectedValueOnce(new Error('Failed to find admin session'));
    await expect(
      svc.stopImpersonation(IMPERSONATED_ACTOR, ACTOR.id, REQUEST_HEADERS),
    ).rejects.toMatchObject({ status: 400, message: 'Failed to find admin session' });
    expect(audit.log).not.toHaveBeenCalled();
  });
});
