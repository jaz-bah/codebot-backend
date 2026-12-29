import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { Repository } from 'typeorm';
import { AuditLog } from '../../database/typeorm/entities/audit-log.entity';
import { AppDataSource } from '../../database/typeorm/data-source';

/** Escape LIKE wildcards in user input so `100%` does not match everything. */
const escapeLike = (input: string): string => input.replace(/([%_\\])/g, '\\$1');

/** One audit row as returned by the admin audit-log viewer. */
export interface AuditLogRow {
  id: string;
  userId: string | null;
  email: string | null;
  action: string;
  detail: Record<string, unknown> | null;
  createdAt: Date;
}

export interface AuditLogPage {
  items: AuditLogRow[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
}

/**
 * Writes audit events into the DOMAIN-owned audit_log table (TypeORM, PRD D2).
 * Audit failures must NEVER break the auth flow: everything fails-safe.
 */
@Injectable()
export class AuditService implements OnModuleInit {
  private readonly logger = new Logger(AuditService.name);
  private repo: Repository<AuditLog> | null = null;

  async onModuleInit(): Promise<void> {
    // Awaited so TypeORM finishes initializing (and runs pending migrations,
    // e.g. the admin-plugin columns) before the HTTP server accepts requests.
    try {
      await this.ensureRepo();
    } catch (e) {
      this.logger.warn(
        `audit repo init deferred: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  }

  private async ensureRepo(): Promise<Repository<AuditLog>> {
    if (!this.repo) {
      if (!AppDataSource.isInitialized) await AppDataSource.initialize();
      this.repo = AppDataSource.getRepository(AuditLog);
    }
    return this.repo;
  }

  /**
   * Record a security-relevant event. Resolves silently even when the DB
   * write fails (logged, never thrown) — FR-9-style fail safety.
   */
  async log(event: {
    userId?: string | null;
    email?: string | null;
    action: string;
    detail?: Record<string, unknown> | null;
  }): Promise<void> {
    try {
      const repo = await this.ensureRepo();
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      await repo.insert({
        userId: event.userId ?? null,
        email: event.email ?? null,
        action: event.action,
        detail: event.detail ?? null, // jsonb column accepts the plain object
      } as never);
    } catch (e) {
      this.logger.warn(
        `audit write failed for ${event.action}: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  }

  /** Never log secrets — sanitize every payload once, centrally. DO NOT use for debug of secrets. */
  static sanitizeDetail(input: Record<string, unknown>): Record<string, unknown> {
    const FORBIDDEN = /^(pass(word)?|token|secret|cookie|session_token|authorization)$/i;
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(input)) {
      if (FORBIDDEN.test(k)) continue;
      out[k] = v;
    }
    return out;
  }

  /** Reserved for Phase 4/5 uses (admin list of audit events). Kept offline. */
  async recentForUser(userId: string, limit = 20): Promise<AuditLog[]> {
    const repo = await this.ensureRepo();
    return repo.createQueryBuilder('a')
      .where('a.userId = :userId', { userId })
      .orderBy('a.createdAt', 'DESC')
      .take(limit)
      .getMany();
  }

  /**
   * Admin audit-log viewer: newest-first, paginated and filterable by action,
   * subject user id and free-text search over email + action. Fail-safe write
   * guarantees do not apply here — a read failure surfaces to the caller.
   */
  async list(params: {
    page?: number;
    limit?: number;
    action?: string;
    userId?: string;
    search?: string;
  }): Promise<AuditLogPage> {
    const safePage = Math.max(Number(params.page) || 1, 1);
    const safeLimit = Math.min(Math.max(Number(params.limit) || 20, 1), 100);

    const repo = await this.ensureRepo();
    const qb = repo.createQueryBuilder('a');
    if (params.action) qb.andWhere('a.action = :action', { action: params.action });
    if (params.userId) qb.andWhere('a.userId = :userId', { userId: params.userId });
    if (params.search) {
      const pattern = `%${escapeLike(params.search)}%`;
      qb.andWhere("(a.email ILIKE :pattern ESCAPE '\\' OR a.action ILIKE :pattern ESCAPE '\\')", {
        pattern,
      });
    }
    qb.orderBy('a.createdAt', 'DESC')
      .addOrderBy('a.id', 'DESC')
      .skip((safePage - 1) * safeLimit)
      .take(safeLimit);

    const [rows, total] = await qb.getManyAndCount();
    return {
      items: rows.map((r) => ({
        id: r.id,
        userId: r.userId,
        email: r.email,
        action: r.action,
        detail: r.detail ?? null,
        createdAt: r.createdAt,
      })),
      total,
      page: safePage,
      limit: safeLimit,
      totalPages: total === 0 ? 0 : Math.ceil(total / safeLimit),
    };
  }
}
