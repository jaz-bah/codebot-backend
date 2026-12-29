import { AdminExportService, EXPORT_BATCH_SIZE } from '../src/modules/admin/admin-export.service';
import type { AdminPostRow, AdminUserRow } from '../src/modules/admin/admin.service';
import type { AuthenticatedUser } from '../src/common/decorators/current-user.decorator';

/**
 * AdminExportService unit tests: batched pagination, CSV/JSON framing,
 * response headers, filter forwarding and the ADMIN_DATA_EXPORTED audit row.
 */

const ACTOR: AuthenticatedUser = {
  id: 'admin-1',
  email: 'admin@example.com',
  name: 'Admin',
  emailVerified: true,
  role: 'admin',
  image: null,
};

class FakeRes {
  headers: Record<string, string> = {};
  chunks: string[] = [];
  writableEnded = false;
  destroyed = false;
  endCalls = 0;

  setHeader(name: string, value: string): void {
    this.headers[name] = String(value);
  }
  write(chunk: string): boolean {
    this.chunks.push(chunk);
    return true;
  }
  end(): void {
    this.endCalls += 1;
    this.writableEnded = true;
  }
  get body(): string {
    return this.chunks.join('');
  }
}

function make() {
  const admin = {
    listUsers: jest.fn(),
    listPosts: jest.fn(),
  };
  const audit = {
    log: jest.fn(async () => undefined),
    list: jest.fn(),
  };
  const svc = new AdminExportService(admin as never, audit as never);
  return { svc, admin, audit };
}

const userRow = (i: number): AdminUserRow => ({
  id: `u${i}`,
  name: `User ${i}`,
  email: `u${i}@example.com`,
  username: i === 0 ? null : `user${i}`,
  image: null,
  role: 'user',
  emailVerified: true,
  createdAt: new Date('2026-01-02T03:04:05.000Z'),
  sessionCount: 2,
  activeSessions: 1,
});

const postRow: AdminPostRow = {
  id: '0b9e6c50-1f2e-4a3c-8d5b-2a1f3e4c5b6a',
  userId: 'u1',
  resourceType: 'note',
  resourceId: '11111111-1111-4111-8111-111111111111',
  title: 'Hello, "world"',
  description: null,
  preview: null,
  createdAt: new Date('2026-12-01T00:00:00.000Z'),
  updatedAt: new Date('2026-12-02T00:00:00.000Z'),
  author: {
    id: 'u1',
    username: 'ada',
    name: 'Ada',
    email: 'ada@example.com',
    image: null,
  },
  voteCount: 2,
};

const filenameFor = (resource: string, ext: string): RegExp =>
  new RegExp(`^attachment; filename="${resource}-\\d{4}-\\d{2}-\\d{2}\\.${ext}"$`);

describe('AdminExportService', () => {
  it('validates resource names', () => {
    expect(AdminExportService.isResource('users')).toBe(true);
    expect(AdminExportService.isResource('posts')).toBe(true);
    expect(AdminExportService.isResource('audit-logs')).toBe(true);
    expect(AdminExportService.isResource('secrets')).toBe(false);
  });

  it('streams users CSV across pages, forwards filters and audits the export', async () => {
    const { svc, admin, audit } = make();
    admin.listUsers
      .mockResolvedValueOnce({
        items: [userRow(0), userRow(1)],
        total: 3,
        page: 1,
        limit: EXPORT_BATCH_SIZE,
        totalPages: 2,
      })
      .mockResolvedValueOnce({
        items: [userRow(2)],
        total: 3,
        page: 2,
        limit: EXPORT_BATCH_SIZE,
        totalPages: 2,
      });
    const res = new FakeRes();

    await svc.streamExport(
      ACTOR,
      'users',
      { format: 'csv', search: 'alice', role: 'admin', verified: true },
      res as never,
    );

    expect(admin.listUsers).toHaveBeenCalledTimes(2);
    expect(admin.listUsers).toHaveBeenNthCalledWith(1, {
      page: 1,
      limit: 100,
      search: 'alice',
      role: 'admin',
      verified: true,
    });
    expect(admin.listUsers).toHaveBeenNthCalledWith(2, {
      page: 2,
      limit: 100,
      search: 'alice',
      role: 'admin',
      verified: true,
    });

    expect(res.headers['Content-Type']).toBe('text/csv; charset=utf-8');
    expect(res.headers['Content-Disposition']).toMatch(filenameFor('users', 'csv'));
    expect(res.headers['Cache-Control']).toBe('no-store');
    expect(res.headers['X-Content-Type-Options']).toBe('nosniff');
    expect(res.writableEnded).toBe(true);

    expect(res.body.startsWith('\uFEFF')).toBe(true);
    const lines = res.body.slice(1).split('\r\n');
    expect(lines[0]).toBe(
      'id,name,email,username,role,emailVerified,createdAt,sessionCount,activeSessions',
    );
    expect(lines[1]).toBe(
      'u0,User 0,u0@example.com,,user,true,2026-01-02T03:04:05.000Z,2,1',
    );
    expect(lines[2]).toBe(
      'u1,User 1,u1@example.com,user1,user,true,2026-01-02T03:04:05.000Z,2,1',
    );
    expect(lines[3]).toBe(
      'u2,User 2,u2@example.com,user2,user,true,2026-01-02T03:04:05.000Z,2,1',
    );
    expect(lines[4]).toBe('');

    expect(audit.log).toHaveBeenCalledTimes(1);
    expect(audit.log).toHaveBeenCalledWith({
      userId: ACTOR.id,
      email: ACTOR.email,
      action: 'ADMIN_DATA_EXPORTED',
      detail: {
        actorId: ACTOR.id,
        actorEmail: ACTOR.email,
        resource: 'users',
        format: 'csv',
        filters: { search: 'alice', role: 'admin', verified: true },
        rowCount: 3,
        filename: expect.stringMatching(/^users-\d{4}-\d{2}-\d{2}\.csv$/),
      },
    });
  });

  it('streams posts as a valid JSON array and forwards author/resource filters', async () => {
    const { svc, admin, audit } = make();
    admin.listPosts.mockResolvedValueOnce({
      items: [postRow],
      total: 1,
      page: 1,
      limit: EXPORT_BATCH_SIZE,
      totalPages: 1,
    });
    const res = new FakeRes();

    await svc.streamExport(
      ACTOR,
      'posts',
      {
        format: 'json',
        authorId: 'u1',
        resourceType: 'note',
        sortBy: 'votes',
        sortOrder: 'asc',
      },
      res as never,
    );

    expect(admin.listPosts).toHaveBeenCalledWith({
      page: 1,
      limit: 100,
      search: undefined,
      resourceType: 'note',
      authorId: 'u1',
      sortBy: 'votes',
      sortOrder: 'asc',
    });
    expect(res.headers['Content-Type']).toBe('application/json; charset=utf-8');
    expect(res.headers['Content-Disposition']).toMatch(filenameFor('posts', 'json'));
    expect(res.body.startsWith('[')).toBe(true);
    expect(JSON.parse(res.body)).toEqual([
      {
        ...postRow,
        createdAt: '2026-12-01T00:00:00.000Z',
        updatedAt: '2026-12-02T00:00:00.000Z',
      },
    ]);
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'ADMIN_DATA_EXPORTED',
        detail: expect.objectContaining({
          resource: 'posts',
          format: 'json',
          rowCount: 1,
          filters: {
            resourceType: 'note',
            authorId: 'u1',
            sortBy: 'votes',
            sortOrder: 'asc',
          },
        }),
      }),
    );
  });

  it('streams audit logs as CSV with JSON-stringified, quoted detail cells', async () => {
    const { svc, audit } = make();
    audit.list.mockResolvedValueOnce({
      items: [
        {
          id: 'audit-1',
          userId: 'u1',
          email: 'u1@example.com',
          action: 'ACCESS_DENIED',
          detail: { actorId: 'admin-1', note: 'a,b' },
          createdAt: new Date('2026-12-29T08:00:00.000Z'),
        },
      ],
      total: 1,
      page: 1,
      limit: EXPORT_BATCH_SIZE,
      totalPages: 1,
    });
    const res = new FakeRes();

    await svc.streamExport(
      ACTOR,
      'audit-logs',
      { action: 'access_denied', userId: 'u1' },
      res as never,
    );

    expect(audit.list).toHaveBeenCalledWith({
      page: 1,
      limit: 100,
      action: 'access_denied',
      userId: 'u1',
      search: undefined,
    });
    expect(res.headers['Content-Disposition']).toMatch(filenameFor('audit-logs', 'csv'));
    const lines = res.body.slice(1).split('\r\n');
    expect(lines[0]).toBe('id,createdAt,action,userId,email,detail');
    expect(lines[1]).toBe(
      'audit-1,2026-12-29T08:00:00.000Z,ACCESS_DENIED,u1,u1@example.com,"{""actorId"":""admin-1"",""note"":""a,b""}"',
    );
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        detail: expect.objectContaining({
          resource: 'audit-logs',
          format: 'csv',
          rowCount: 1,
          filters: { action: 'access_denied', userId: 'u1' },
        }),
      }),
    );
  });

  it('exports an empty CSV (header only) and an empty JSON array, still audited', async () => {
    const { svc, admin, audit } = make();
    const emptyPage = { items: [], total: 0, page: 1, limit: 100, totalPages: 0 };
    admin.listUsers.mockResolvedValue(emptyPage);

    const csvRes = new FakeRes();
    await svc.streamExport(ACTOR, 'users', {}, csvRes as never);
    expect(csvRes.body).toBe(
      '\uFEFFid,name,email,username,role,emailVerified,createdAt,sessionCount,activeSessions\r\n',
    );
    expect(audit.log).toHaveBeenLastCalledWith(
      expect.objectContaining({
        detail: expect.objectContaining({ format: 'csv', rowCount: 0, filters: {} }),
      }),
    );

    const jsonRes = new FakeRes();
    await svc.streamExport(ACTOR, 'users', { format: 'json' }, jsonRes as never);
    expect(JSON.parse(jsonRes.body)).toEqual([]);
    expect(jsonRes.headers['Content-Type']).toBe('application/json; charset=utf-8');
    expect(audit.log).toHaveBeenLastCalledWith(
      expect.objectContaining({
        detail: expect.objectContaining({ format: 'json', rowCount: 0 }),
      }),
    );
  });

  it('propagates first-batch failures before writing headers and does not audit', async () => {
    const { svc, admin, audit } = make();
    admin.listUsers.mockRejectedValueOnce(new Error('db down'));
    const res = new FakeRes();

    await expect(svc.streamExport(ACTOR, 'users', { format: 'csv' }, res as never)).rejects.toThrow(
      'db down',
    );
    expect(res.headers).toEqual({});
    expect(res.chunks).toEqual([]);
    expect(res.endCalls).toBe(0);
    expect(audit.log).not.toHaveBeenCalled();
  });

  it('ends the response and still audits when a later page fails mid-stream', async () => {
    const { svc, admin, audit } = make();
    admin.listUsers
      .mockResolvedValueOnce({
        items: [userRow(0)],
        total: 2,
        page: 1,
        limit: 100,
        totalPages: 2,
      })
      .mockRejectedValueOnce(new Error('connection reset'));
    const res = new FakeRes();

    await expect(
      svc.streamExport(ACTOR, 'users', { format: 'csv' }, res as never),
    ).resolves.toBeUndefined();
    expect(res.writableEnded).toBe(true);
    expect(res.body).toContain('u0,User 0');
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'ADMIN_DATA_EXPORTED',
        detail: expect.objectContaining({ rowCount: 1 }),
      }),
    );
  });
});
