import {
  queryAdminPostsSchema,
  queryAuditLogsSchema,
  queryUsersSchema,
  updateUserRoleSchema,
} from '../src/modules/admin/dto/admin.dto';

/** DTO validation contract for the admin dashboard API (same style as posts). */

const validate = (
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  schema: any,
  value: unknown,
): { ok: boolean; errors: string[]; value?: Record<string, unknown> } => {
  const { error, value: out } = schema.validate(value, {
    abortEarly: false,
    allowUnknown: false,
    stripUnknown: true,
    convert: true,
  });
  return {
    ok: !error,
    errors: (error?.details ?? []).map((d: { message: string }) => d.message) as string[],
    value: out as Record<string, unknown>,
  };
};

describe('admin DTO validation', () => {
  describe('queryUsersSchema', () => {
    it('accepts an empty query (all filters optional)', () => {
      const out = validate(queryUsersSchema, {});
      expect(out.ok).toBe(true);
      expect(out.value).toEqual({});
    });

    it('coerces page/limit/verified and strips unknown keys', () => {
      const out = validate(queryUsersSchema, {
        page: '2',
        limit: '50',
        search: '  alice  ',
        role: 'admin',
        verified: 'false',
        malicious: 'drop table',
      });
      expect(out.ok).toBe(true);
      expect(out.value).toEqual({
        page: 2,
        limit: 50,
        search: 'alice',
        role: 'admin',
        verified: false,
      });
    });

    it('treats verified=true and verified=false as booleans', () => {
      expect(validate(queryUsersSchema, { verified: 'true' }).value).toEqual({ verified: true });
      expect(validate(queryUsersSchema, { verified: true }).value).toEqual({ verified: true });
    });

    it('rejects limit above 100, non-positive pages and unknown roles', () => {
      expect(validate(queryUsersSchema, { limit: 101 }).ok).toBe(false);
      expect(validate(queryUsersSchema, { page: 0 }).ok).toBe(false);
      expect(validate(queryUsersSchema, { page: 'abc' }).ok).toBe(false);
      expect(validate(queryUsersSchema, { role: 'superadmin' }).ok).toBe(false);
      expect(validate(queryUsersSchema, { verified: 'maybe' }).ok).toBe(false);
    });

    it('rejects search longer than 200 chars', () => {
      expect(validate(queryUsersSchema, { search: 'a'.repeat(201) }).ok).toBe(false);
      expect(validate(queryUsersSchema, { search: '' }).ok).toBe(true);
    });
  });

  describe('queryAdminPostsSchema', () => {
    it('accepts paging + filters + sort', () => {
      const out = validate(queryAdminPostsSchema, {
        page: '1',
        limit: '10',
        search: '  react  ',
        resourceType: 'component',
        sortBy: 'votes',
        sortOrder: 'asc',
      });
      expect(out.ok).toBe(true);
      expect(out.value).toEqual({
        page: 1,
        limit: 10,
        search: 'react',
        resourceType: 'component',
        sortBy: 'votes',
        sortOrder: 'asc',
      });
    });

    it('only allows createdAt|votes sort and declared resource types', () => {
      expect(validate(queryAdminPostsSchema, { sortBy: 'updatedAt' }).ok).toBe(false);
      expect(validate(queryAdminPostsSchema, { sortOrder: 'DESC' }).ok).toBe(false);
      expect(validate(queryAdminPostsSchema, { resourceType: 'folder' }).ok).toBe(false);
      for (const resourceType of ['todo', 'note', 'component', 'preset', 'tool', 'snippet']) {
        expect(validate(queryAdminPostsSchema, { resourceType }).ok).toBe(true);
      }
    });
  });

  describe('queryAuditLogsSchema', () => {
    it('normalizes action to upper snake case and strips unknown keys', () => {
      const out = validate(queryAuditLogsSchema, {
        action: '  admin_role_changed ',
        userId: ' user-1 ',
        search: '  owner@example.com ',
        page: '3',
        limit: '25',
        extra: true,
      });
      expect(out.ok).toBe(true);
      expect(out.value).toEqual({
        action: 'ADMIN_ROLE_CHANGED',
        userId: 'user-1',
        search: 'owner@example.com',
        page: 3,
        limit: 25,
      });
    });

    it('allows empty action/userId/search strings', () => {
      const out = validate(queryAuditLogsSchema, { action: '', userId: '', search: '' });
      expect(out.ok).toBe(true);
    });

    it('rejects malformed action names and limits above 100', () => {
      expect(validate(queryAuditLogsSchema, { action: 'drop table' }).ok).toBe(false);
      expect(validate(queryAuditLogsSchema, { limit: 1000 }).ok).toBe(false);
      expect(validate(queryAuditLogsSchema, { userId: 'x'.repeat(129) }).ok).toBe(false);
    });
  });

  describe('updateUserRoleSchema', () => {
    it('accepts user and admin roles only', () => {
      expect(validate(updateUserRoleSchema, { role: 'admin' }).ok).toBe(true);
      expect(validate(updateUserRoleSchema, { role: 'user' }).ok).toBe(true);
      expect(validate(updateUserRoleSchema, { role: 'superadmin' }).ok).toBe(false);
    });

    it('requires role and strips extra keys', () => {
      expect(validate(updateUserRoleSchema, {}).ok).toBe(false);
      const out = validate(updateUserRoleSchema, { role: 'admin', userId: 'evil' });
      expect(out.value).toEqual({ role: 'admin' });
    });
  });
});
