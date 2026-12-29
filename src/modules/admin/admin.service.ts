import { BadRequestException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { Kysely } from 'kysely';
import { DataSource, Repository } from 'typeorm';
import { AuthBaseDB } from '../../database/kysely/auth-db';
import { AuditLogRow, AuditService } from './audit.service';
import { APP_CONFIG } from '../../config/app-config.token';
import type { AppConfig } from '../../config/configuration';
import { AUTH_INSTANCE } from '../auth/auth.module';
import type { AuthInstance } from '../auth/better-auth.instance';
import { Post, type PostResourceType } from '../../database/typeorm/entities/post.entity';
import { Profile, profileCountsKeyedByTable } from '../../database/typeorm/entities/profile.entity';
import type { AuthenticatedUser } from '../../common/decorators/current-user.decorator';
import type {
  AdminAssignableRole,
  AdminPostSortBy,
  QueryAdminPostsDto,
  QueryUsersDto,
} from './dto/admin.dto';

/**
 * ADMIN_DB token lives here so only this module yields the shared typed
 * Kysely handle over BetterAuth-owned tables (read queries + the narrow
 * data-row writes the admin surface needs: role + session revoke).
 */
export const ADMIN_DB = 'ADMIN_DB';

/** Shared TypeORM DataSource for DOMAIN tables (post, audit_log, content). */
export const ADMIN_DATA_SOURCE = 'ADMIN_DATA_SOURCE';

/* ------------------------------------------------------------------ */
/* Public types                                                        */
/* ------------------------------------------------------------------ */

export interface AdminContentCounts {
  todos: number;
  notes: number;
  files: number;
  folders: number;
  documents: number;
  components: number;
  presets: number;
  experts: number;
  tools: number;
  snippets: number;
  artboards: number;
}

export interface AdminSignupDay {
  /** UTC day, `YYYY-MM-DD`. */
  date: string;
  count: number;
}

export interface AdminStats {
  users: number;
  verifiedUsers: number;
  activeSessions: number;
  signups30d: number;
  unverifiedUsers: number;
  admins: number;
  posts: number;
  conversations: number;
  messages: number;
  content: AdminContentCounts;
  /** Continuous 30-day series ending today (UTC), zero-filled. */
  signupsByDay: AdminSignupDay[];
}

export interface AdminUserRow {
  id: string;
  name: string;
  email: string;
  username: string | null;
  image: string | null;
  role: string | null;
  emailVerified: boolean;
  createdAt: Date;
  /** Total sessions ever created for the user (existing contract). */
  sessionCount: number;
  /** Sessions whose expiresAt is still in the future. */
  activeSessions: number;
}

export interface AdminUserPage {
  items: AdminUserRow[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
}

export interface AdminSessionRow {
  id: string;
  createdAt: Date;
  expiresAt: Date;
  ipAddress: string | null;
  userAgent: string | null;
  active: boolean;
}

export interface AdminPostAuthor {
  id: string;
  username: string;
  name: string;
  email: string;
  image: string | null;
}

export interface AdminPostRow {
  id: string;
  userId: string;
  resourceType: PostResourceType;
  resourceId: string;
  title: string;
  description: string | null;
  preview: string | null;
  createdAt: Date;
  updatedAt: Date;
  author: AdminPostAuthor;
  voteCount: number;
}

export interface AdminPostPage {
  items: AdminPostRow[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
}

export interface AdminUserDetail extends AdminUserRow {
  nickname: string | null;
  counts: AdminContentCounts;
  /** Newest 10 sessions — NEVER includes the session token. */
  sessions: AdminSessionRow[];
  /** Distinct auth provider ids linked to the user (credential, google...). */
  providers: string[];
  recentPosts: AdminPostRow[];
  recentAuditLogs: AuditLogRow[];
  isSelf: boolean;
  /** True when an admin may "view as" this user (not self, not an admin). */
  canImpersonate: boolean;
  /** Email is listed in ADMIN_EMAIL -> re-promoted automatically on next login. */
  envAdmin: boolean;
}

/* ------------------------------------------------------------------ */
/* Internal helpers                                                    */
/* ------------------------------------------------------------------ */

const cast = (v: unknown): number => Number(v ?? 0);

const strOrNull = (v: unknown): string | null => (v == null ? null : String(v));

/** Escape LIKE wildcards in user input so `100%` does not match everything. */
const escapeLike = (input: string): string => input.replace(/([%_\\])/g, '\\$1');

const startOfUtcDay = (d: Date): Date =>
  new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));

/** Content tables counted for platform stats + per-user detail (one round-trip). */
const CONTENT_TABLES: Array<[table: string, count: string, where: string]> = [
  ...profileCountsKeyedByTable,
  ['artboard', 'artboards', ''],
];

const CONTENT_KEYS = CONTENT_TABLES.map(([, count]) => count) as Array<keyof AdminContentCounts>;

const emptyContentCounts = (): AdminContentCounts => ({
  todos: 0,
  notes: 0,
  files: 0,
  folders: 0,
  documents: 0,
  components: 0,
  presets: 0,
  experts: 0,
  tools: 0,
  snippets: 0,
  artboards: 0,
});

const toContentCounts = (row: Record<string, unknown> | undefined): AdminContentCounts => {
  const out = emptyContentCounts();
  for (const key of CONTENT_KEYS) out[key] = cast(row?.[key]);
  return out;
};

/**
 * Zero-fill a grouped daily result (`{ day: 'YYYY-MM-DD', count }`) into a
 * continuous UTC series of `days` entries ending on `now`'s UTC day. Pure so
 * it is unit-testable without a DB; shared by the signup series and the
 * engagement analytics series.
 */
export function fillDayRange(
  rows: ReadonlyArray<{ day: unknown; count: unknown }>,
  days: number,
  now: Date = new Date(),
): AdminSignupDay[] {
  const safeDays = Math.max(1, Math.floor(days));
  const byDay = new Map<string, number>();
  for (const r of rows) byDay.set(String(r.day), cast(r.count));
  const cursor = startOfUtcDay(now);
  cursor.setUTCDate(cursor.getUTCDate() - (safeDays - 1));
  const out: AdminSignupDay[] = [];
  for (let i = 0; i < safeDays; i++) {
    const date = cursor.toISOString().slice(0, 10);
    out.push({ date, count: byDay.get(date) ?? 0 });
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return out;
}

/** Zero-fill a grouped signup result into a continuous 30-day series. */
export function fillSignupDays(
  rows: ReadonlyArray<{ day: unknown; count: unknown }>,
  now: Date = new Date(),
): AdminSignupDay[] {
  return fillDayRange(rows, 30, now);
}

/** BetterAuth `returnHeaders: true` calls resolve to `{ headers, response }`. */
interface AuthCallResult<T> {
  headers?: Headers;
  response?: T;
}

/** Read every Set-Cookie value from a Web Headers object (Node 20+ aware). */
export function extractSetCookies(headers: Headers | undefined): string[] {
  if (!headers) return [];
  const withCookies = headers as Headers & { getSetCookie?: () => string[] };
  if (typeof withCookies.getSetCookie === 'function') {
    return withCookies.getSetCookie();
  }
  const single = typeof headers.get === 'function' ? headers.get('set-cookie') : null;
  return single ? [single] : [];
}

/** Raw shape of one admin post row (author joined live from the auth table). */
interface AdminPostDbRow {
  id: string;
  userId: string;
  resourceType: PostResourceType;
  resourceId: string;
  title: string;
  description: string | null;
  componentPreview: string | null;
  createdAt: Date;
  updatedAt: Date;
  authorUsername: string | null;
  authorName: string | null;
  authorEmail: string | null;
  authorImage: string | null;
  voteCount: number | string;
}

const ADMIN_POST_COLUMNS = [
  'p.id, p.user_id AS "userId", p.resource_type AS "resourceType", p.resource_id AS "resourceId",',
  'p.title, p.description, p.created_at AS "createdAt", p.updated_at AS "updatedAt",',
  "CASE WHEN p.resource_type = 'component' THEN c.preview ELSE NULL END AS \"componentPreview\",",
  'u.username AS "authorUsername", u.name AS "authorName", u.email AS "authorEmail", u.image AS "authorImage",',
  '(SELECT COUNT(*)::int FROM post_vote v WHERE v.post_id = p.id) AS "voteCount"',
].join('\n');

const ADMIN_POST_FROM = [
  'FROM post p',
  'LEFT JOIN "user" u ON u.id = p.user_id',
  "LEFT JOIN component c ON c.id = p.resource_id AND p.resource_type = 'component'",
].join('\n');

const toAdminPost = (row: AdminPostDbRow): AdminPostRow => ({
  id: String(row.id),
  userId: String(row.userId),
  resourceType: row.resourceType,
  resourceId: String(row.resourceId),
  title: String(row.title),
  description: row.description ?? null,
  preview: row.componentPreview ?? null,
  createdAt: new Date(row.createdAt),
  updatedAt: new Date(row.updatedAt),
  author: {
    id: String(row.userId),
    username: row.authorUsername ?? '',
    name: row.authorName ?? '',
    email: row.authorEmail ?? '',
    image: row.authorImage ?? null,
  },
  voteCount: cast(row.voteCount),
});

/** Row shape selected from the auth `user` table with session aggregates. */
interface AdminUserDbRow {
  id: unknown;
  name: unknown;
  email: unknown;
  username: unknown;
  image: unknown;
  role: unknown;
  emailVerified: unknown;
  createdAt: unknown;
  sessionCount: unknown;
  activeSessions: unknown;
}

const toUserRow = (r: AdminUserDbRow): AdminUserRow => ({
  id: String(r.id),
  name: String(r.name),
  email: String(r.email),
  username: strOrNull(r.username),
  image: strOrNull(r.image),
  role: strOrNull(r.role),
  emailVerified: Boolean(r.emailVerified),
  createdAt: new Date(r.createdAt as never),
  sessionCount: cast(r.sessionCount),
  activeSessions: cast(r.activeSessions),
});

interface AuthUserRef {
  id: string;
  email: string;
  name: string;
  role: string | null;
  emailVerified: boolean;
}

const USER_AGGREGATE_GROUP_BY = [
  'user.id',
  'user.name',
  'user.email',
  'user.username',
  'user.image',
  'user.role',
  'user.emailVerified',
  'user.createdAt',
] as const;

const USER_AGGREGATE_COLUMNS = [
  'user.id as id',
  'user.name as name',
  'user.email as email',
  'user.username as username',
  'user.image as image',
  'user.role as role',
  'user.emailVerified as emailVerified',
  'user.createdAt as createdAt',
] as const;

/* ------------------------------------------------------------------ */
/* Service                                                             */
/* ------------------------------------------------------------------ */

/**
 * Admin dashboard backend.
 *
 * Auth tables (`user`, `session`, `account`) are read through the Kysely
 * ADMIN_DB handle; the only writes are explicit admin actions on data rows
 * (role changes + session revokes — same channel as the promotion helper).
 * Domain tables (post, audit_log, profile, content) go through TypeORM via
 * ADMIN_DATA_SOURCE. All endpoints sit behind AdminGuard + @Roles('admin').
 *
 * Audit convention: `audit_log.user_id/email` = the SUBJECT (affected user);
 * `detail.actorId/actorEmail` = the admin who performed the action.
 */
@Injectable()
export class AdminService {
  constructor(
    @Inject(ADMIN_DB) private readonly db: Kysely<AuthBaseDB>,
    @Inject(ADMIN_DATA_SOURCE) private readonly dataSource: DataSource,
    private readonly audit: AuditService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(AUTH_INSTANCE) private readonly auth: AuthInstance,
  ) {}

  private async ready(): Promise<DataSource> {
    if (!this.dataSource.isInitialized) await this.dataSource.initialize();
    return this.dataSource;
  }

  /* ---------------------------------------------------------------- */
  /* Overview                                                          */
  /* ---------------------------------------------------------------- */

  async stats(): Promise<AdminStats> {
    const now = new Date();
    const thirtyDaysAgo = new Date(now.getTime() - 30 * 24 * 3600 * 1000);
    const windowStart = startOfUtcDay(now);
    windowStart.setUTCDate(windowStart.getUTCDate() - 29);

    const ds = await this.ready();

    const [userStats, sessionStats, domainRow, signupRows] = await Promise.all([
      this.db
        .selectFrom('user')
        .select((eb) => [
          eb.fn.countAll().as('users'),
          eb.fn.count('id').filterWhere('emailVerified', '=', true).as('verifiedUsers'),
          eb.fn.count('id').filterWhere('emailVerified', '=', false).as('unverifiedUsers'),
          eb.fn.count('id').filterWhere('role', '=', 'admin').as('admins'),
          eb.fn.count('id').filterWhere('createdAt', '>', thirtyDaysAgo).as('signups30d'),
        ])
        .executeTakeFirstOrThrow(),
      this.db
        .selectFrom('session')
        .select((eb) => eb.fn.count('id').as('activeSessions'))
        .where('expiresAt', '>', now)
        .executeTakeFirstOrThrow(),
      this.domainStats(ds),
      this.signupRows(ds, windowStart),
    ]);

    const content = toContentCounts(domainRow);
    return {
      users: cast(userStats.users),
      verifiedUsers: cast(userStats.verifiedUsers),
      unverifiedUsers: cast(userStats.unverifiedUsers),
      admins: cast(userStats.admins),
      signups30d: cast(userStats.signups30d),
      activeSessions: cast(sessionStats.activeSessions),
      posts: cast(domainRow.posts),
      conversations: cast(domainRow.conversations),
      messages: cast(domainRow.messages),
      content,
      signupsByDay: fillSignupDays(signupRows, now),
    };
  }

  /** Platform-wide domain counts in ONE round-trip (scalar subselects). */
  private async domainStats(ds: DataSource): Promise<Record<string, unknown>> {
    const selects = [
      '(SELECT COUNT(*) FROM "post")::int AS "posts"',
      '(SELECT COUNT(*) FROM "conversation")::int AS "conversations"',
      '(SELECT COUNT(*) FROM "message")::int AS "messages"',
      ...CONTENT_TABLES.map(
        ([table, count, where]) =>
          `(SELECT COUNT(*) FROM "${table}" WHERE TRUE${where})::int AS "${count}"`,
      ),
    ].join(',\n  ');
    const rows = (await ds.query(`SELECT\n  ${selects}`, [])) as Array<Record<string, unknown>>;
    return rows[0] ?? {};
  }

  /** Users created per UTC day since `windowStart` (zero-filled by caller). */
  private async signupRows(
    ds: DataSource,
    windowStart: Date,
  ): Promise<Array<{ day: string; count: number | string }>> {
    return (await ds.query(
      [
        'SELECT to_char("createdAt" AT TIME ZONE \'UTC\', \'YYYY-MM-DD\') AS "day",',
        '  COUNT(*)::int AS "count"',
        'FROM "user"',
        'WHERE "createdAt" >= $1',
        'GROUP BY 1',
        'ORDER BY 1',
      ].join('\n'),
      [windowStart],
    )) as Array<{ day: string; count: number | string }>;
  }

  /* ---------------------------------------------------------------- */
  /* Users                                                             */
  /* ---------------------------------------------------------------- */

  async listUsers(query: QueryUsersDto = {}): Promise<AdminUserPage> {
    const safeLimit = Math.min(Math.max(Number(query.limit) || 20, 1), 100);
    const safePage = Math.max(Number(query.page) || 1, 1);
    const offset = (safePage - 1) * safeLimit;
    const now = new Date();
    const filters: UserFilters = {
      search: query.search?.trim() || undefined,
      role: query.role,
      verified: query.verified,
    };

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const apply = (q: any): any => {
      if (filters.search) {
        const pattern = `%${escapeLike(filters.search)}%`;
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        q = q.where((eb: any) =>
          eb.or([
            eb('user.name', 'ilike', pattern),
            eb('user.email', 'ilike', pattern),
            eb('user.username', 'ilike', pattern),
          ]),
        );
      }
      if (filters.role) q = q.where('user.role', '=', filters.role);
      if (typeof filters.verified === 'boolean') {
        q = q.where('user.emailVerified', '=', filters.verified);
      }
      return q;
    };

    const listQuery = apply(
      this.db
        .selectFrom('user')
        .leftJoin('session', (join) => join.onRef('session.userId', '=', 'user.id'))
        .select((eb) => [
          ...USER_AGGREGATE_COLUMNS,
          eb.fn.count('session.id').as('sessionCount'),
          eb.fn
            .count('session.id')
            .filterWhere('session.expiresAt', '>', now)
            .as('activeSessions'),
        ])
        .groupBy([...USER_AGGREGATE_GROUP_BY]),
    )
      .orderBy('user.createdAt', 'desc')
      .orderBy('user.email', 'asc')
      .limit(safeLimit)
      .offset(offset);

    const countQuery = apply(
      this.db
        .selectFrom('user')
        .select((eb) => eb.fn.countAll().as('total')),
    );

    const [rows, totalRow] = await Promise.all([
      listQuery.execute() as Promise<AdminUserDbRow[]>,
      countQuery.executeTakeFirstOrThrow() as Promise<{ total: unknown }>,
    ]);

    const total = cast(totalRow.total);
    return {
      items: rows.map(toUserRow),
      total,
      page: safePage,
      limit: safeLimit,
      totalPages: total === 0 ? 0 : Math.ceil(total / safeLimit),
    };
  }

  /** Aggregated user row or undefined (existing contract). */
  async userById(id: string): Promise<AdminUserRow | undefined> {
    const now = new Date();
    const row = (await this.db
      .selectFrom('user')
      .leftJoin('session', (join) => join.onRef('session.userId', '=', 'user.id'))
      .select((eb) => [
        ...USER_AGGREGATE_COLUMNS,
        eb.fn.count('session.id').as('sessionCount'),
        eb.fn.count('session.id').filterWhere('session.expiresAt', '>', now).as('activeSessions'),
      ])
      .groupBy([...USER_AGGREGATE_GROUP_BY])
      .where('user.id', '=', id)
      .executeTakeFirst()) as AdminUserDbRow | undefined;
    return row ? toUserRow(row) : undefined;
  }

  async userDetail(id: string, actor: AuthenticatedUser): Promise<AdminUserDetail | undefined> {
    const row = await this.userById(id);
    if (!row) return undefined;

    const ds = await this.ready();
    const [profile, counts, sessions, providers, recentPosts, recentAudit] = await Promise.all([
      ds.getRepository(Profile).findOne({ where: { userId: id } }),
      this.userContentCounts(ds, id),
      this.db
        .selectFrom('session')
        .select(['id', 'createdAt', 'expiresAt', 'ipAddress', 'userAgent'])
        .where('userId', '=', id)
        .orderBy('createdAt', 'desc')
        .limit(10)
        .execute(),
      this.db
        .selectFrom('account')
        .select('providerId')
        .distinct()
        .where('userId', '=', id)
        .orderBy('providerId', 'asc')
        .execute(),
      this.queryPostsPage(
        { authorId: id },
        { sortBy: 'createdAt', sortOrder: 'desc' },
        { page: 1, limit: 5 },
      ),
      this.audit.list({ page: 1, limit: 10, userId: id }),
    ]);

    const now = new Date();
    const envAdmins = (this.config.adminEmails ?? []).map((e) => e.trim().toLowerCase());
    const isSelf = actor.id === id;
    const targetRoles = (row.role ?? 'user')
      .split(',')
      .map((r) => r.trim())
      .filter(Boolean);
    return {
      ...row,
      nickname: profile?.nickname ?? null,
      counts,
      sessions: sessions.map((s) => ({
        id: String(s.id),
        createdAt: new Date(s.createdAt as never),
        expiresAt: new Date(s.expiresAt as never),
        ipAddress: strOrNull(s.ipAddress),
        userAgent: strOrNull(s.userAgent),
        active: new Date(s.expiresAt as never).getTime() > now.getTime(),
      })),
      providers: providers.map((p) => String(p.providerId)),
      recentPosts: recentPosts.items,
      recentAuditLogs: recentAudit.items,
      isSelf,
      canImpersonate: !isSelf && !targetRoles.includes('admin'),
      envAdmin: envAdmins.includes(row.email.trim().toLowerCase()),
    };
  }

  /** All per-user content counts in ONE round-trip (mirrors profile counts). */
  private async userContentCounts(ds: DataSource, userId: string): Promise<AdminContentCounts> {
    const selects = CONTENT_TABLES.map(
      ([table, count, where]) =>
        `(SELECT COUNT(*) FROM "${table}" WHERE "user_id" = $1${where})::int AS "${count}"`,
    ).join(',\n  ');
    const rows = (await ds.query(`SELECT\n  ${selects}`, [userId])) as Array<
      Record<string, unknown>
    >;
    return toContentCounts(rows[0]);
  }

  /** PATCH /admin/users/:id/role — guard rails: no self-change, keep >= 1 admin. */
  async updateUserRole(
    actor: AuthenticatedUser,
    targetId: string,
    role: AdminAssignableRole,
  ): Promise<AdminUserDetail> {
    if (actor.id === targetId) {
      throw new BadRequestException('You cannot change your own role');
    }

    const result = await this.db.transaction().execute(async (trx) => {
      const target = await trx
        .selectFrom('user')
        .select(['id', 'email', 'name', 'role', 'emailVerified'])
        .where('id', '=', targetId)
        .executeTakeFirst();
      if (!target) throw new NotFoundException(`User ${targetId} not found`);

      const current = strOrNull(target.role);
      const currentEffective = current ?? 'user';
      if (currentEffective === role) {
        return { target, changed: false, from: current };
      }

      if (current === 'admin' && role !== 'admin') {
        // Lock every admin row so two concurrent demotions cannot both pass
        // the "last admin" check and leave the platform without an admin.
        const admins = await trx
          .selectFrom('user')
          .select(['id'])
          .where('role', '=', 'admin')
          .forUpdate()
          .execute();
        if (admins.length <= 1) {
          throw new BadRequestException('Cannot demote the last admin');
        }
      }

      await trx
        .updateTable('user')
        .set({ role, updatedAt: new Date() })
        .where('id', '=', targetId)
        .execute();
      return { target, changed: true, from: current };
    });

    const targetEmail = String(result.target.email);
    if (result.changed) {
      await this.audit.log({
        userId: targetId,
        email: targetEmail,
        action: 'ADMIN_ROLE_CHANGED',
        detail: {
          actorId: actor.id,
          actorEmail: actor.email,
          targetUserId: targetId,
          targetEmail,
          from: result.from,
          to: role,
        },
      });
    }

    const detail = await this.userDetail(targetId, actor);
    if (!detail) throw new NotFoundException(`User ${targetId} not found`);
    return detail;
  }

  /** POST /admin/users/:id/revoke-sessions — block self; delete all sessions. */
  async revokeUserSessions(
    actor: AuthenticatedUser,
    targetId: string,
  ): Promise<{ userId: string; revoked: number }> {
    if (actor.id === targetId) {
      throw new BadRequestException('You cannot revoke your own sessions; sign out instead');
    }
    const target = await this.findAuthUser(targetId);
    if (!target) throw new NotFoundException(`User ${targetId} not found`);

    const deleted = await this.db
      .deleteFrom('session')
      .where('userId', '=', targetId)
      .returning('id')
      .execute();
    const revoked = deleted.length;

    await this.audit.log({
      userId: targetId,
      email: target.email,
      action: 'ADMIN_SESSIONS_REVOKED',
      detail: {
        actorId: actor.id,
        actorEmail: actor.email,
        targetUserId: targetId,
        targetEmail: target.email,
        revoked,
      },
    });
    return { userId: targetId, revoked };
  }

  /** POST /admin/users/:id/send-verification — re-send the verification mail. */
  async sendUserVerification(
    actor: AuthenticatedUser,
    targetId: string,
  ): Promise<{ sent: true; email: string }> {
    const target = await this.findAuthUser(targetId);
    if (!target) throw new NotFoundException(`User ${targetId} not found`);
    if (target.emailVerified) throw new BadRequestException('Email is already verified');

    // Called WITHOUT session headers: BetterAuth only allows sending to another
    // address when no session is forwarded (with one it throws EMAIL_MISMATCH).
    await this.auth.api.sendVerificationEmail({
      body: {
        email: target.email,
        callbackURL: `${this.frontendBase()}/auth/sign-in`,
      },
    });

    await this.audit.log({
      userId: targetId,
      email: target.email,
      action: 'ADMIN_VERIFICATION_SENT',
      detail: {
        actorId: actor.id,
        actorEmail: actor.email,
        targetUserId: targetId,
        targetEmail: target.email,
      },
    });
    return { sent: true, email: target.email };
  }

  /** POST /admin/users/:id/send-password-reset — trigger BetterAuth reset mail. */
  async sendUserPasswordReset(
    actor: AuthenticatedUser,
    targetId: string,
  ): Promise<{ sent: true; email: string }> {
    const target = await this.findAuthUser(targetId);
    if (!target) throw new NotFoundException(`User ${targetId} not found`);

    await this.auth.api.requestPasswordReset({
      body: {
        email: target.email,
        redirectTo: `${this.frontendBase()}/auth/reset-password`,
      },
    });

    await this.audit.log({
      userId: targetId,
      email: target.email,
      action: 'ADMIN_PASSWORD_RESET_SENT',
      detail: {
        actorId: actor.id,
        actorEmail: actor.email,
        targetUserId: targetId,
        targetEmail: target.email,
      },
    });
    return { sent: true, email: target.email };
  }

  /* ---------------------------------------------------------------- */
  /* Impersonation ("view as user")                                    */
  /* ---------------------------------------------------------------- */

  /**
   * POST /admin/users/:id/impersonate — starts a BetterAuth impersonation
   * session (spans two sessions: the admin session is parked in the signed
   * `admin_session` cookie while the browser becomes the target user).
   * Requires explicit consent, blocks self + admin targets, and returns the
   * Set-Cookie headers the controller forwards to the browser.
   */
  async startImpersonation(
    actor: AuthenticatedUser,
    targetId: string,
    headers: Headers,
    consent: boolean,
  ): Promise<{
    userId: string;
    userName: string;
    userEmail: string;
    expiresAt: string | null;
    cookies: string[];
  }> {
    if (consent !== true) {
      throw new BadRequestException('Explicit consent is required to start impersonation');
    }
    if (actor.id === targetId) {
      throw new BadRequestException('You cannot impersonate yourself');
    }
    const target = await this.findAuthUser(targetId);
    if (!target) throw new NotFoundException(`User ${targetId} not found`);
    const roles = (target.role ?? 'user')
      .split(',')
      .map((r) => r.trim())
      .filter(Boolean);
    if (roles.includes('admin')) {
      throw new BadRequestException('Admin accounts cannot be impersonated');
    }

    let result: AuthCallResult<{
      session?: { id?: string; expiresAt?: Date | string };
      user?: { name?: string; email?: string };
    }>;
    try {
      result = (await this.auth.api.impersonateUser({
        body: { userId: targetId },
        headers,
        returnHeaders: true,
      })) as unknown as typeof result;
    } catch (e) {
      throw new BadRequestException(
        e instanceof Error ? e.message : 'Could not start impersonation',
      );
    }

    const cookies = extractSetCookies(result.headers);
    if (cookies.length === 0) {
      throw new BadRequestException('Impersonation session could not be established');
    }
    const session = result.response?.session;
    const expiresAt = session?.expiresAt ? new Date(session.expiresAt).toISOString() : null;

    await this.audit.log({
      userId: targetId,
      email: target.email,
      action: 'ADMIN_IMPERSONATION_STARTED',
      detail: {
        actorId: actor.id,
        actorEmail: actor.email,
        targetUserId: targetId,
        targetEmail: target.email,
        sessionId: session?.id ?? null,
        expiresAt,
      },
    });
    return {
      userId: targetId,
      userName: target.name,
      userEmail: target.email,
      expiresAt,
      cookies,
    };
  }

  /**
   * POST /admin/impersonation/stop — ends the impersonation session and
   * restores the admin's parked session. `actor` is the currently viewed
   * (impersonated) user; `impersonatedBy` is the admin who started it.
   */
  async stopImpersonation(
    actor: AuthenticatedUser,
    impersonatedBy: string,
    headers: Headers,
  ): Promise<{ stopped: true; cookies: string[] }> {
    let result: AuthCallResult<{ user?: { id?: string; email?: string } }>;
    try {
      result = (await this.auth.api.stopImpersonating({
        headers,
        returnHeaders: true,
      } as never)) as unknown as typeof result;
    } catch (e) {
      throw new BadRequestException(
        e instanceof Error ? e.message : 'Could not stop impersonation',
      );
    }

    const cookies = extractSetCookies(result.headers);
    let adminEmail: string | null = result.response?.user?.email ?? null;
    if (!adminEmail) {
      try {
        const admin = await this.db
          .selectFrom('user')
          .select(['email'])
          .where('id', '=', impersonatedBy)
          .executeTakeFirst();
        adminEmail = admin ? String(admin.email) : null;
      } catch {
        adminEmail = null;
      }
    }

    await this.audit.log({
      userId: actor.id,
      email: actor.email,
      action: 'ADMIN_IMPERSONATION_STOPPED',
      detail: {
        actorId: impersonatedBy,
        actorEmail: adminEmail,
        targetUserId: actor.id,
        targetEmail: actor.email,
      },
    });
    return { stopped: true, cookies };
  }

  private frontendBase(): string {
    return this.config.frontendUrl.replace(/\/+$/, '');
  }

  private async findAuthUser(id: string): Promise<AuthUserRef | undefined> {
    const row = await this.db
      .selectFrom('user')
      .select(['id', 'email', 'name', 'role', 'emailVerified'])
      .where('id', '=', id)
      .executeTakeFirst();
    if (!row) return undefined;
    return {
      id: String(row.id),
      email: String(row.email),
      name: String(row.name),
      role: strOrNull(row.role),
      emailVerified: Boolean(row.emailVerified),
    };
  }

  /* ---------------------------------------------------------------- */
  /* Post moderation                                                   */
  /* ---------------------------------------------------------------- */

  async listPosts(query: QueryAdminPostsDto = {}): Promise<AdminPostPage> {
    const safePage = Math.max(Number(query.page) || 1, 1);
    const safeLimit = Math.min(Math.max(Number(query.limit) || 20, 1), 100);
    return this.queryPostsPage(
      {
        authorId: query.authorId?.trim() || undefined,
        resourceType: query.resourceType,
        search: query.search?.trim() || undefined,
      },
      { sortBy: query.sortBy ?? 'createdAt', sortOrder: query.sortOrder ?? 'desc' },
      { page: safePage, limit: safeLimit },
    );
  }

  private async queryPostsPage(
    where: { authorId?: string; resourceType?: PostResourceType; search?: string },
    sort: { sortBy: AdminPostSortBy; sortOrder: 'asc' | 'desc' },
    pagination: { page: number; limit: number },
  ): Promise<AdminPostPage> {
    const params: unknown[] = [];
    const conditions: string[] = [];
    if (where.authorId) {
      params.push(where.authorId);
      conditions.push(`p.user_id = $${params.length}`);
    }
    if (where.resourceType) {
      params.push(where.resourceType);
      conditions.push(`p.resource_type = $${params.length}`);
    }
    if (where.search) {
      params.push(`%${escapeLike(where.search)}%`);
      const p = `$${params.length}`;
      conditions.push(
        `(p.title ILIKE ${p} ESCAPE '\\' OR p.description ILIKE ${p} ESCAPE '\\' OR u.email ILIKE ${p} ESCAPE '\\' OR u.name ILIKE ${p} ESCAPE '\\')`,
      );
    }
    const whereSql = conditions.length ? `WHERE ${conditions.join('\n  AND ')}` : '';
    const condParams = [...params];

    const dir = sort.sortOrder.toUpperCase() as 'ASC' | 'DESC';
    const sortExpr =
      sort.sortBy === 'votes'
        ? `"voteCount" ${dir}, p.created_at DESC, p.id ASC`
        : `p.created_at ${dir}, p.id ASC`;

    const limitParam = params.length + 1;
    const offsetParam = params.length + 2;
    params.push(pagination.limit, (pagination.page - 1) * pagination.limit);

    const ds = await this.ready();
    const [rows, countRows] = (await Promise.all([
      ds.query(
        [
          'SELECT',
          `  ${ADMIN_POST_COLUMNS},`,
          ADMIN_POST_FROM,
          whereSql,
          `ORDER BY ${sortExpr}`,
          `LIMIT $${limitParam} OFFSET $${offsetParam}`,
        ]
          .filter((line) => line.length > 0)
          .join('\n'),
        params,
      ),
      ds.query(
        [
          'SELECT COUNT(*)::int AS "cnt" FROM post p',
          'LEFT JOIN "user" u ON u.id = p.user_id',
          whereSql,
        ]
          .filter((line) => line.length > 0)
          .join('\n'),
        condParams,
      ),
    ])) as [AdminPostDbRow[], Array<{ cnt: number | string }>];

    const total = Number(countRows[0]?.cnt ?? 0);
    return {
      items: rows.map(toAdminPost),
      total,
      page: pagination.page,
      limit: pagination.limit,
      totalPages: total === 0 ? 0 : Math.ceil(total / pagination.limit),
    };
  }

  /** DELETE /admin/posts/:id — remove a post; post_vote rows cascade. */
  async removePost(
    actor: AuthenticatedUser,
    id: string,
  ): Promise<{ removed: true; id: string }> {
    const ds = await this.ready();
    const rows = (await ds.query(
      [
        'SELECT p.id, p.user_id AS "userId", p.title, p.resource_type AS "resourceType",',
        '  p.resource_id AS "resourceId", u.email AS "authorEmail"',
        'FROM post p',
        'LEFT JOIN "user" u ON u.id = p.user_id',
        'WHERE p.id = $1',
        'LIMIT 1',
      ].join('\n'),
      [id],
    )) as Array<{
      id: string;
      userId: string;
      title: string;
      resourceType: string;
      resourceId: string;
      authorEmail: string | null;
    }>;
    const post = rows[0];
    if (!post) throw new NotFoundException(`Post ${id} not found`);

    const repo: Repository<Post> = ds.getRepository(Post);
    const result = await repo.delete({ id } as never);
    if (!result.affected) throw new NotFoundException(`Post ${id} not found`);

    await this.audit.log({
      userId: String(post.userId),
      email: post.authorEmail ?? null,
      action: 'ADMIN_POST_REMOVED',
      detail: {
        actorId: actor.id,
        actorEmail: actor.email,
        postId: String(post.id),
        title: String(post.title),
        resourceType: String(post.resourceType),
        resourceId: String(post.resourceId),
      },
    });
    return { removed: true, id };
  }

}

interface UserFilters {
  search?: string;
  role?: 'user' | 'admin';
  verified?: boolean;
}
