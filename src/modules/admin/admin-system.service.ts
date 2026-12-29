import { Inject, Injectable } from '@nestjs/common';
import type { Kysely } from 'kysely';
import { DataSource } from 'typeorm';
import { AuthBaseDB } from '../../database/kysely/auth-db';
import { APP_CONFIG } from '../../config/app-config.token';
import type { AppConfig } from '../../config/configuration';
import type { AuthenticatedUser } from '../../common/decorators/current-user.decorator';
import {
  AbuseAlertService,
  type AbuseAlertEntry,
} from '../system-settings/abuse-alert.service';
import {
  SystemSettingsService,
  type SettingChange,
  type SystemSettingsView,
  type ThrottleConfig,
  type ThrottleOverride,
} from '../system-settings/system-settings.service';
import type { UpdateSystemSettingsDto, UpdateThrottleDto } from '../system-settings/dto/system-settings.dto';
import { ADMIN_DATA_SOURCE, ADMIN_DB, fillDayRange } from './admin.service';
import { AuditService } from './audit.service';
import {
  ANALYTICS_DEFAULT_DAYS,
  ANALYTICS_MAX_DAYS,
  ANALYTICS_MIN_DAYS,
} from './dto/admin.dto';

/* ------------------------------------------------------------------ */
/* Public types                                                        */
/* ------------------------------------------------------------------ */

export interface AdminHealthLayer {
  up: boolean;
  latencyMs: number | null;
}

export interface AdminHealth {
  status: 'ok' | 'degraded';
  uptimeSeconds: number;
  nodeVersion: string;
  env: string;
  timestamp: string;
  memory: {
    rssMb: number;
    heapUsedMb: number;
    heapTotalMb: number;
    externalMb: number;
  };
  database: {
    auth: AdminHealthLayer;
    domain: AdminHealthLayer;
  };
}

export interface AdminSystemTable {
  name: string;
  /** Live-row estimate from pg_stat_user_tables (updated by ANALYZE/VACUUM). */
  rowCount: number;
  deadRows: number;
  sizeBytes: number;
  sizePretty: string;
  seqScans: number;
  indexScans: number;
  lastAutovacuum: string | null;
}

export interface AdminSystemActivity {
  pid: number;
  state: string | null;
  durationSeconds: number;
  waitEvent: string | null;
  query: string;
  startedAt: string | null;
}

export interface AdminSystemInfo {
  collectedAt: string;
  database: {
    up: boolean;
    sizeBytes: number;
    sizePretty: string;
  };
  tables: AdminSystemTable[];
  activity: AdminSystemActivity[];
}

export interface AdminAnalyticsDay {
  date: string;
  posts: number;
  votes: number;
}

export interface AdminTopAuthor {
  userId: string;
  name: string;
  email: string;
  username: string;
  posts: number;
  votes: number;
}

export interface AdminResourceMix {
  resourceType: string;
  posts: number;
  votes: number;
}

export interface AdminAnalytics {
  days: number;
  generatedAt: string;
  series: AdminAnalyticsDay[];
  totals: { posts: number; votes: number };
  topAuthors: AdminTopAuthor[];
  resourceMix: AdminResourceMix[];
}

export interface ThrottleStatus {
  env: ThrottleConfig;
  override: ThrottleOverride | null;
  effective: ThrottleConfig & { source: 'override' | 'env' };
  alerts: {
    throttledSinceBoot: number;
    recentThrottled: AbuseAlertEntry[];
    accessDeniedLast24h: number;
    topDeniedSubjects: Array<{ email: string; count: number }>;
  };
}

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

const cast = (v: unknown): number => {
  const n = Number(v ?? 0);
  return Number.isFinite(n) ? n : 0;
};

const round1 = (n: number): number => Math.round(n * 10) / 10;

const toMb = (bytes: number): number => round1(bytes / (1024 * 1024));

const toIsoOrNull = (value: unknown): string | null => {
  if (value === null || value === undefined) return null;
  const d = value instanceof Date ? value : new Date(value as never);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
};

const startOfUtcDay = (d: Date): Date =>
  new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));

interface CountByDayRow {
  day: string;
  count: number | string;
}

interface TopAuthorRow {
  userId: string;
  name: string | null;
  email: string | null;
  username: string | null;
  posts: number | string;
  votes: number | string;
}

interface ResourceMixRow {
  resourceType: string;
  posts: number | string;
  votes: number | string;
}

/**
 * Phase 2 operational surface: health, database statistics, engagement
 * analytics, settings/throttle management and abuse alerts. Reads auth tables
 * through ADMIN_DB (Kysely) and domain tables through ADMIN_DATA_SOURCE.
 */
@Injectable()
export class AdminSystemService {
  constructor(
    @Inject(ADMIN_DB) private readonly db: Kysely<AuthBaseDB>,
    @Inject(ADMIN_DATA_SOURCE) private readonly dataSource: DataSource,
    private readonly audit: AuditService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly settings: SystemSettingsService,
    private readonly alerts: AbuseAlertService,
  ) {}

  private async ready(): Promise<DataSource> {
    if (!this.dataSource.isInitialized) await this.dataSource.initialize();
    return this.dataSource;
  }

  private async ping(fn: () => Promise<unknown>): Promise<AdminHealthLayer> {
    const started = Date.now();
    try {
      await fn();
      return { up: true, latencyMs: Math.max(0, round1(Date.now() - started)) };
    } catch {
      return { up: false, latencyMs: null };
    }
  }

  /* ---------------------------------------------------------------- */
  /* Health                                                            */
  /* ---------------------------------------------------------------- */

  async health(): Promise<AdminHealth> {
    const memory = process.memoryUsage();
    const [auth, domain] = await Promise.all([
      this.ping(() =>
        this.db.selectFrom('user').select('id').limit(1).executeTakeFirst(),
      ),
      this.ping(async () => {
        const ds = await this.ready();
        await ds.query('SELECT 1');
      }),
    ]);
    return {
      status: auth.up && domain.up ? 'ok' : 'degraded',
      uptimeSeconds: Math.round(process.uptime()),
      nodeVersion: process.version,
      env: this.config.nodeEnv,
      timestamp: new Date().toISOString(),
      memory: {
        rssMb: toMb(memory.rss),
        heapUsedMb: toMb(memory.heapUsed),
        heapTotalMb: toMb(memory.heapTotal),
        externalMb: toMb(memory.external),
      },
      database: { auth, domain },
    };
  }

  /* ---------------------------------------------------------------- */
  /* Database / system snapshot                                        */
  /* ---------------------------------------------------------------- */

  async system(): Promise<AdminSystemInfo> {
    const collectedAt = new Date().toISOString();
    try {
      const ds = await this.ready();
      const [sizeRows, tableRows, activityRows] = (await Promise.all([
        ds.query(
          [
            'SELECT pg_database_size(current_database())::bigint AS "sizeBytes",',
            '  pg_size_pretty(pg_database_size(current_database())) AS "sizePretty"',
          ].join('\n'),
          [],
        ),
        ds.query(
          [
            'SELECT',
            '  s.relname AS "name",',
            '  s.n_live_tup::bigint AS "rowCount",',
            '  s.n_dead_tup::bigint AS "deadRows",',
            '  pg_total_relation_size(s.relid)::bigint AS "sizeBytes",',
            '  pg_size_pretty(pg_total_relation_size(s.relid)) AS "sizePretty",',
            '  s.seq_scan::bigint AS "seqScans",',
            '  COALESCE(s.idx_scan, 0)::bigint AS "indexScans",',
            '  s.last_autovacuum AS "lastAutovacuum"',
            'FROM pg_stat_user_tables s',
            'ORDER BY pg_total_relation_size(s.relid) DESC, s.relname ASC',
          ].join('\n'),
          [],
        ),
        ds.query(
          [
            'SELECT',
            '  pid,',
            '  state,',
            '  ROUND(COALESCE(EXTRACT(EPOCH FROM (now() - query_start)), 0)::numeric, 2)::float8 AS "durationSeconds",',
            "  CASE WHEN wait_event IS NULL THEN NULL ELSE wait_event_type || ':' || wait_event END AS \"waitEvent\",",
            '  LEFT(query, 500) AS "query",',
            '  query_start AS "startedAt"',
            'FROM pg_stat_activity',
            'WHERE datname = current_database()',
            '  AND pid <> pg_backend_pid()',
            "  AND state <> 'idle'",
            '  AND query_start IS NOT NULL',
            'ORDER BY query_start ASC',
            'LIMIT 10',
          ].join('\n'),
          [],
        ),
      ])) as [
        Array<{ sizeBytes: number | string; sizePretty: string }>,
        Array<Record<string, unknown>>,
        Array<Record<string, unknown>>,
      ];

      const sizeRow = sizeRows[0];
      return {
        collectedAt,
        database: {
          up: true,
          sizeBytes: cast(sizeRow?.sizeBytes),
          sizePretty: sizeRow?.sizePretty ? String(sizeRow.sizePretty) : '0 bytes',
        },
        tables: tableRows.map((r) => ({
          name: String(r.name),
          rowCount: cast(r.rowCount),
          deadRows: cast(r.deadRows),
          sizeBytes: cast(r.sizeBytes),
          sizePretty: String(r.sizePretty ?? ''),
          seqScans: cast(r.seqScans),
          indexScans: cast(r.indexScans),
          lastAutovacuum: toIsoOrNull(r.lastAutovacuum),
        })),
        activity: activityRows.map((r) => ({
          pid: cast(r.pid),
          state: r.state == null ? null : String(r.state),
          durationSeconds: cast(r.durationSeconds),
          waitEvent: r.waitEvent == null ? null : String(r.waitEvent),
          query: String(r.query ?? ''),
          startedAt: toIsoOrNull(r.startedAt),
        })),
      };
    } catch {
      return {
        collectedAt,
        database: { up: false, sizeBytes: 0, sizePretty: '0 bytes' },
        tables: [],
        activity: [],
      };
    }
  }

  /* ---------------------------------------------------------------- */
  /* Engagement analytics                                              */
  /* ---------------------------------------------------------------- */

  async analytics(daysInput?: number): Promise<AdminAnalytics> {
    const now = new Date();
    const requested = Math.floor(Number(daysInput) || ANALYTICS_DEFAULT_DAYS);
    const days = Math.min(Math.max(requested, ANALYTICS_MIN_DAYS), ANALYTICS_MAX_DAYS);
    const windowStart = startOfUtcDay(now);
    windowStart.setUTCDate(windowStart.getUTCDate() - (days - 1));

    const ds = await this.ready();
    const [postRows, voteRows, authorRows, mixRows] = (await Promise.all([
      ds.query(
        [
          'SELECT to_char(created_at AT TIME ZONE \'UTC\', \'YYYY-MM-DD\') AS "day",',
          '  COUNT(*)::int AS "count"',
          'FROM post',
          'WHERE created_at >= $1',
          'GROUP BY 1',
          'ORDER BY 1',
        ].join('\n'),
        [windowStart],
      ),
      ds.query(
        [
          'SELECT to_char(created_at AT TIME ZONE \'UTC\', \'YYYY-MM-DD\') AS "day",',
          '  COUNT(*)::int AS "count"',
          'FROM post_vote',
          'WHERE created_at >= $1',
          'GROUP BY 1',
          'ORDER BY 1',
        ].join('\n'),
        [windowStart],
      ),
      ds.query(
        [
          'WITH author_posts AS (',
          '  SELECT p.user_id, COUNT(*)::int AS posts FROM post p GROUP BY p.user_id',
          '), author_votes AS (',
          '  SELECT p.user_id, COUNT(*)::int AS votes',
          '  FROM post_vote v JOIN post p ON p.id = v.post_id',
          '  GROUP BY p.user_id',
          ')',
          'SELECT ap.user_id AS "userId", u.name AS "name", u.email AS "email",',
          '  u.username AS "username", ap.posts AS "posts",',
          '  COALESCE(av.votes, 0)::int AS "votes"',
          'FROM author_posts ap',
          'LEFT JOIN author_votes av ON av.user_id = ap.user_id',
          'LEFT JOIN "user" u ON u.id = ap.user_id',
          'ORDER BY "votes" DESC, ap.posts DESC, ap.user_id ASC',
          'LIMIT 5',
        ].join('\n'),
        [],
      ),
      ds.query(
        [
          'WITH rm AS (',
          '  SELECT p.resource_type AS resource_type, COUNT(*)::int AS posts',
          '  FROM post p GROUP BY p.resource_type',
          '), rv AS (',
          '  SELECT p.resource_type AS resource_type, COUNT(*)::int AS votes',
          '  FROM post_vote v JOIN post p ON p.id = v.post_id',
          '  GROUP BY p.resource_type',
          ')',
          'SELECT rm.resource_type AS "resourceType", rm.posts AS "posts",',
          '  COALESCE(rv.votes, 0)::int AS "votes"',
          'FROM rm LEFT JOIN rv ON rv.resource_type = rm.resource_type',
          'ORDER BY rm.posts DESC, rm.resource_type ASC',
        ].join('\n'),
        [],
      ),
    ])) as [CountByDayRow[], CountByDayRow[], TopAuthorRow[], ResourceMixRow[]];

    const postSeries = fillDayRange(postRows, days, now);
    const voteSeries = fillDayRange(voteRows, days, now);
    const series: AdminAnalyticsDay[] = postSeries.map((p, i) => ({
      date: p.date,
      posts: p.count,
      votes: voteSeries[i]?.count ?? 0,
    }));
    const totals = series.reduce(
      (acc, d) => ({ posts: acc.posts + d.posts, votes: acc.votes + d.votes }),
      { posts: 0, votes: 0 },
    );

    return {
      days,
      generatedAt: now.toISOString(),
      series,
      totals,
      topAuthors: authorRows.map((r) => ({
        userId: String(r.userId),
        name: r.name == null ? '' : String(r.name),
        email: r.email == null ? '' : String(r.email),
        username: r.username == null ? '' : String(r.username),
        posts: cast(r.posts),
        votes: cast(r.votes),
      })),
      resourceMix: mixRows.map((r) => ({
        resourceType: String(r.resourceType),
        posts: cast(r.posts),
        votes: cast(r.votes),
      })),
    };
  }

  /* ---------------------------------------------------------------- */
  /* Settings + throttle (audited)                                     */
  /* ---------------------------------------------------------------- */

  /** Fresh admin view of the editable settings (reads the table directly). */
  async settingsView(): Promise<SystemSettingsView> {
    return this.settings.getView();
  }

  async updateSettings(
    actor: AuthenticatedUser,
    patch: UpdateSystemSettingsDto,
  ): Promise<SystemSettingsView> {
    SystemSettingsService.assertNonEmptyPatch(patch);
    const { settings, changes } = await this.settings.update(patch, actor.email);
    const changedKeys = Object.keys(changes);
    if (changedKeys.length > 0) {
      const auditChanges: Record<string, SettingChange> = {};
      for (const key of changedKeys) auditChanges[key] = changes[key];
      await this.audit.log({
        userId: actor.id,
        email: actor.email,
        action: 'ADMIN_SETTINGS_UPDATED',
        detail: {
          actorId: actor.id,
          actorEmail: actor.email,
          changes: auditChanges,
        },
      });
    }
    return settings;
  }

  async throttleStatus(): Promise<ThrottleStatus> {
    const override = await this.settings.getThrottleOverride();
    const env: ThrottleConfig = {
      ttlMs: Number(this.config.throttle?.ttlMs ?? 60_000),
      limit: Number(this.config.throttle?.limit ?? 100),
    };
    const effective: ThrottleStatus['effective'] = override
      ? { ttlMs: override.ttlMs, limit: override.limit, source: 'override' }
      : { ttlMs: env.ttlMs, limit: env.limit, source: 'env' };

    const since = new Date(Date.now() - 24 * 3600 * 1000);
    let accessDeniedLast24h = 0;
    let topDeniedSubjects: Array<{ email: string; count: number }> = [];
    try {
      const ds = await this.ready();
      const [countRows, topRows] = (await Promise.all([
        ds.query(
          `SELECT COUNT(*)::int AS "count" FROM audit_log WHERE action = 'ACCESS_DENIED' AND created_at >= $1`,
          [since],
        ),
        ds.query(
          [
            'SELECT email, COUNT(*)::int AS "count"',
            'FROM audit_log',
            "WHERE action = 'ACCESS_DENIED' AND created_at >= $1 AND email IS NOT NULL AND email <> ''",
            'GROUP BY email',
            'ORDER BY "count" DESC, email ASC',
            'LIMIT 5',
          ].join('\n'),
          [since],
        ),
      ])) as [Array<{ count: number | string }>, Array<{ email: string; count: number | string }>];
      accessDeniedLast24h = cast(countRows[0]?.count);
      topDeniedSubjects = topRows.map((r) => ({
        email: String(r.email),
        count: cast(r.count),
      }));
    } catch {
      // Abuse alerts degrade to the in-memory counters when the DB is down.
    }

    return {
      env,
      override,
      effective,
      alerts: {
        throttledSinceBoot: this.alerts.countSinceBoot,
        recentThrottled: this.alerts.recent(50),
        accessDeniedLast24h,
        topDeniedSubjects,
      },
    };
  }

  async updateThrottle(
    actor: AuthenticatedUser,
    dto: UpdateThrottleDto,
  ): Promise<ThrottleStatus> {
    const { from, to } =
      'reset' in dto
        ? await this.settings.setThrottleOverride(null, actor.email)
        : await this.settings.setThrottleOverride(
            { ttlMs: dto.ttlMs, limit: dto.limit },
            actor.email,
          );
    await this.audit.log({
      userId: actor.id,
      email: actor.email,
      action: 'ADMIN_THROTTLE_UPDATED',
      detail: {
        actorId: actor.id,
        actorEmail: actor.email,
        from: from ? { ttlMs: from.ttlMs, limit: from.limit } : null,
        to,
        reset: 'reset' in dto,
      },
    });
    return this.throttleStatus();
  }
}
