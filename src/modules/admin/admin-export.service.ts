import { once } from 'node:events';
import { Injectable, Logger } from '@nestjs/common';
import type { Response } from 'express';
import { csvLine } from '../../common/utils/csv';
import type { AuthenticatedUser } from '../../common/decorators/current-user.decorator';
import {
  AdminService,
  type AdminPostRow,
  type AdminUserRow,
} from './admin.service';
import { AuditService } from './audit.service';
import {
  EXPORT_RESOURCES,
  type ExportFormat,
  type ExportResource,
  type QueryAdminExportDto,
} from './dto/admin.dto';

/** Rows fetched + written per page (matches the admin list cap of 100). */
export const EXPORT_BATCH_SIZE = 100;

type ExportRecord = Record<string, unknown>;

interface ExportSpec {
  header: readonly string[];
  fetchPage: (
    page: number,
    limit: number,
  ) => Promise<{ items: ReadonlyArray<ExportRecord>; totalPages: number }>;
  toRow: (item: ExportRecord) => readonly unknown[];
}

const isExportResource = (value: string): value is ExportResource =>
  (EXPORT_RESOURCES as readonly string[]).includes(value);

/**
 * Streams CSV / JSON exports of the admin listings (users, posts, audit logs)
 * in batches of 100 so large tables never materialize in memory. Filters
 * mirror the list endpoints. Every started export writes an
 * `ADMIN_DATA_EXPORTED` audit row with actor, resource, format, filters and
 * the number of rows streamed.
 */
@Injectable()
export class AdminExportService {
  private readonly logger = new Logger(AdminExportService.name);

  constructor(
    private readonly admin: AdminService,
    private readonly audit: AuditService,
  ) {}

  static isResource(value: string): value is ExportResource {
    return isExportResource(value);
  }

  private filtersFor(resource: ExportResource, query: QueryAdminExportDto): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    const put = (key: string, value: unknown): void => {
      if (value !== undefined && value !== null && value !== '') out[key] = value;
    };
    if (resource === 'users') {
      put('search', query.search);
      put('role', query.role);
      put('verified', query.verified);
    } else if (resource === 'posts') {
      put('search', query.search);
      put('resourceType', query.resourceType);
      put('authorId', query.authorId);
      put('sortBy', query.sortBy ?? 'createdAt');
      put('sortOrder', query.sortOrder ?? 'desc');
    } else {
      put('action', query.action);
      put('userId', query.userId);
      put('search', query.search);
    }
    return out;
  }

  private specFor(resource: ExportResource, query: QueryAdminExportDto): ExportSpec {
    if (resource === 'users') {
      return {
        header: [
          'id',
          'name',
          'email',
          'username',
          'role',
          'emailVerified',
          'createdAt',
          'sessionCount',
          'activeSessions',
        ],
        fetchPage: async (page, limit) => {
          const res = await this.admin.listUsers({
            page,
            limit,
            search: query.search || undefined,
            role: query.role,
            verified: query.verified,
          });
          return {
            items: res.items as unknown as ExportRecord[],
            totalPages: res.totalPages,
          };
        },
        toRow: (item) => {
          const u = item as unknown as AdminUserRow;
          return [
            u.id,
            u.name,
            u.email,
            u.username,
            u.role,
            u.emailVerified,
            u.createdAt,
            u.sessionCount,
            u.activeSessions,
          ];
        },
      };
    }
    if (resource === 'posts') {
      return {
        header: [
          'id',
          'authorId',
          'authorName',
          'authorEmail',
          'resourceType',
          'resourceId',
          'title',
          'description',
          'voteCount',
          'createdAt',
          'updatedAt',
        ],
        fetchPage: async (page, limit) => {
          const res = await this.admin.listPosts({
            page,
            limit,
            search: query.search || undefined,
            resourceType: query.resourceType,
            authorId: query.authorId || undefined,
            sortBy: query.sortBy,
            sortOrder: query.sortOrder,
          });
          return {
            items: res.items as unknown as ExportRecord[],
            totalPages: res.totalPages,
          };
        },
        toRow: (item) => {
          const p = item as unknown as AdminPostRow;
          return [
            p.id,
            p.userId,
            p.author.name,
            p.author.email,
            p.resourceType,
            p.resourceId,
            p.title,
            p.description,
            p.voteCount,
            p.createdAt,
            p.updatedAt,
          ];
        },
      };
    }
    return {
      header: ['id', 'createdAt', 'action', 'userId', 'email', 'detail'],
      fetchPage: async (page, limit) => {
        const res = await this.audit.list({
          page,
          limit,
          action: query.action || undefined,
          userId: query.userId || undefined,
          search: query.search || undefined,
        });
        return {
          items: res.items as unknown as ExportRecord[],
          totalPages: res.totalPages,
        };
      },
      toRow: (item) => [
        item.id,
        item.createdAt,
        item.action,
        item.userId,
        item.email,
        item.detail,
      ],
    };
  }

  async streamExport(
    actor: AuthenticatedUser,
    resource: ExportResource,
    query: QueryAdminExportDto,
    res: Response,
  ): Promise<void> {
    const format: ExportFormat = query.format === 'json' ? 'json' : 'csv';
    const filename = `${resource}-${new Date().toISOString().slice(0, 10)}.${format}`;
    const filters = this.filtersFor(resource, query);
    const spec = this.specFor(resource, query);

    // Fetch the first batch BEFORE committing headers: an early failure still
    // produces a normal JSON error envelope through the exception filter.
    const first = await spec.fetchPage(1, EXPORT_BATCH_SIZE);

    res.setHeader(
      'Content-Type',
      format === 'json' ? 'application/json; charset=utf-8' : 'text/csv; charset=utf-8',
    );
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');

    const isClosed = (): boolean => Boolean(res.writableEnded || res.destroyed);
    const write = async (chunk: string): Promise<void> => {
      if (!chunk || isClosed()) return;
      const ok = res.write(chunk);
      if (!ok) {
        try {
          await once(res as unknown as NodeJS.EventEmitter, 'drain');
        } catch {
          // Stream closed while waiting for drain; stop writing.
        }
      }
    };

    let rowCount = 0;
    const writeBatch = async (items: ReadonlyArray<ExportRecord>): Promise<void> => {
      if (items.length === 0) return;
      let chunk = '';
      for (const item of items) {
        if (format === 'csv') {
          chunk += `${csvLine(spec.toRow(item))}\r\n`;
        } else {
          chunk += `${rowCount === 0 ? '' : ',\n'}  ${JSON.stringify(item)}`;
        }
        rowCount += 1;
      }
      await write(chunk);
    };

    try {
      // UTF-8 BOM lets Excel open accented / non-Latin names correctly.
      await write(format === 'csv' ? `\uFEFF${csvLine(spec.header)}\r\n` : '[\n');
      await writeBatch(first.items);

      let page = 1;
      let totalPages = first.totalPages;
      while (page < totalPages && !isClosed()) {
        page += 1;
        const next = await spec.fetchPage(page, EXPORT_BATCH_SIZE);
        totalPages = next.totalPages; // may shrink if rows are deleted mid-export
        if (next.items.length === 0) break;
        await writeBatch(next.items);
      }

      if (format === 'json') await write('\n]\n');
      if (!isClosed()) res.end();
    } catch (e) {
      this.logger.warn(
        `export stream interrupted (${resource}, ${format}) after ${rowCount} rows: ${
          e instanceof Error ? e.message : String(e)
        }`,
      );
      if (!isClosed()) res.end();
    } finally {
      await this.audit.log({
        userId: actor.id,
        email: actor.email,
        action: 'ADMIN_DATA_EXPORTED',
        detail: {
          actorId: actor.id,
          actorEmail: actor.email,
          resource,
          format,
          filters,
          rowCount,
          filename,
        },
      });
    }
  }
}
