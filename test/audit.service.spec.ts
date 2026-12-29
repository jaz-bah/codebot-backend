import { AuditService } from '../src/modules/admin/audit.service';

/**
 * AuditService.list unit tests with a hand-rolled TypeORM repository stub
 * (same stub style as admin.service.spec.ts) — no DB connection required.
 */

class FakeQb {
  calls: Array<{ method: string; args: unknown[] }> = [];
  constructor(private readonly rows: unknown[], private readonly total: number) {}
  private rec(method: string, args: unknown[]): this {
    this.calls.push({ method, args });
    return this;
  }
  andWhere(...a: unknown[]): this {
    return this.rec('andWhere', a);
  }
  orderBy(...a: unknown[]): this {
    return this.rec('orderBy', a);
  }
  addOrderBy(...a: unknown[]): this {
    return this.rec('addOrderBy', a);
  }
  skip(...a: unknown[]): this {
    return this.rec('skip', a);
  }
  take(...a: unknown[]): this {
    return this.rec('take', a);
  }
  async getManyAndCount(): Promise<[unknown[], number]> {
    this.rec('getManyAndCount', []);
    return [this.rows, this.total];
  }
}

function makeService(rows: unknown[], total: number) {
  const qb = new FakeQb(rows, total);
  const repo = { createQueryBuilder: jest.fn(() => qb) };
  const svc = new AuditService();
  // Inject the stub repo directly so ensureRepo() returns it.
  (svc as unknown as { repo: unknown }).repo = repo;
  return { svc, qb, repo };
}

describe('AuditService.list', () => {
  it('defaults to page 1 / limit 20, newest-first, and maps rows', async () => {
    const createdAt = new Date('2026-12-29T10:00:00Z');
    const { svc, qb, repo } = makeService(
      [
        {
          id: 'a1',
          userId: 'u1',
          email: 'x@y.z',
          action: 'ADMIN_ROLE_CHANGED',
          detail: { from: 'user', to: 'admin' },
          createdAt,
        },
      ],
      41,
    );

    const page = await svc.list({});

    expect(repo.createQueryBuilder).toHaveBeenCalledWith('a');
    expect(page).toEqual({
      items: [
        {
          id: 'a1',
          userId: 'u1',
          email: 'x@y.z',
          action: 'ADMIN_ROLE_CHANGED',
          detail: { from: 'user', to: 'admin' },
          createdAt,
        },
      ],
      total: 41,
      page: 1,
      limit: 20,
      totalPages: 3,
    });
    expect(qb.calls.find((c) => c.method === 'orderBy')?.args).toEqual(['a.createdAt', 'DESC']);
    expect(qb.calls.find((c) => c.method === 'skip')?.args).toEqual([0]);
    expect(qb.calls.find((c) => c.method === 'take')?.args).toEqual([20]);
  });

  it('applies action, userId and escaped search filters with clamped paging', async () => {
    const { svc, qb } = makeService([], 0);

    const page = await svc.list({
      page: 3,
      limit: 999,
      action: 'ACCESS_DENIED',
      userId: 'u1',
      search: '50%_off',
    });

    expect(page).toMatchObject({ items: [], total: 0, page: 3, limit: 100, totalPages: 0 });
    const andWheres = qb.calls.filter((c) => c.method === 'andWhere').map((c) => c.args);
    expect(andWheres).toContainEqual(['a.action = :action', { action: 'ACCESS_DENIED' }]);
    expect(andWheres).toContainEqual(['a.userId = :userId', { userId: 'u1' }]);
    expect(andWheres).toContainEqual([
      "(a.email ILIKE :pattern ESCAPE '\\' OR a.action ILIKE :pattern ESCAPE '\\')",
      { pattern: '%50\\%\\_off%' },
    ]);
    expect(qb.calls.find((c) => c.method === 'skip')?.args).toEqual([200]);
    expect(qb.calls.find((c) => c.method === 'take')?.args).toEqual([100]);
  });

  it('clamps non-positive page numbers to 1', async () => {
    const { svc, qb } = makeService([], 0);
    const page = await svc.list({ page: -5, limit: 0 });
    expect(page).toMatchObject({ page: 1, limit: 20 });
    expect(qb.calls.find((c) => c.method === 'skip')?.args).toEqual([0]);
  });
});
