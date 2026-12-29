import {
  impersonateUserSchema,
  queryAdminExportSchema,
  queryAdminPostsSchema,
  queryAnalyticsSchema,
  queryAuditLogsSchema,
  queryUsersSchema,
  updateUserRoleSchema,
} from '../src/modules/admin/dto/admin.dto';
import {
  updateSystemSettingsSchema,
  updateThrottleSchema,
} from '../src/modules/system-settings/dto/system-settings.dto';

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

  describe('queryAdminPostsSchema — authorId', () => {
    it('accepts a trimmed authorId filter alongside the other filters', () => {
      const out = validate(queryAdminPostsSchema, {
        authorId: '  user-123  ',
        resourceType: 'note',
        page: '2',
      });
      expect(out.ok).toBe(true);
      expect(out.value).toEqual({ authorId: 'user-123', resourceType: 'note', page: 2 });
    });

    it('rejects an overlong authorId', () => {
      expect(validate(queryAdminPostsSchema, { authorId: 'x'.repeat(129) }).ok).toBe(false);
    });
  });

  describe('impersonateUserSchema', () => {
    it('requires consent to be literally true', () => {
      expect(validate(impersonateUserSchema, { consent: true }).ok).toBe(true);
      expect(validate(impersonateUserSchema, { consent: 'true' }).ok).toBe(false);
      expect(validate(impersonateUserSchema, {}).ok).toBe(false);
      expect(validate(impersonateUserSchema, { consent: false }).ok).toBe(false);
      expect(validate(impersonateUserSchema, { consent: 'yes' }).ok).toBe(false);
      expect(validate(impersonateUserSchema, { consent: 1 }).ok).toBe(false);
    });

    it('strips unknown keys', () => {
      const out = validate(impersonateUserSchema, { consent: true, userId: 'other' });
      expect(out.ok).toBe(true);
      expect(out.value).toEqual({ consent: true });
    });
  });

  describe('queryAnalyticsSchema', () => {
    it('defaults days to 30 and coerces numeric strings', () => {
      expect(validate(queryAnalyticsSchema, {}).value).toEqual({ days: 30 });
      expect(validate(queryAnalyticsSchema, { days: '14' }).value).toEqual({ days: 14 });
      expect(validate(queryAnalyticsSchema, { days: 7 }).ok).toBe(true);
      expect(validate(queryAnalyticsSchema, { days: 90 }).ok).toBe(true);
    });

    it('rejects out-of-range and non-integer days', () => {
      expect(validate(queryAnalyticsSchema, { days: 6 }).ok).toBe(false);
      expect(validate(queryAnalyticsSchema, { days: 91 }).ok).toBe(false);
      expect(validate(queryAnalyticsSchema, { days: 'abc' }).ok).toBe(false);
      expect(validate(queryAnalyticsSchema, { days: 12.5 }).ok).toBe(false);
    });
  });

  describe('queryAdminExportSchema', () => {
    it('defaults format to csv and strips paging/unknown keys', () => {
      expect(validate(queryAdminExportSchema, {}).value).toEqual({ format: 'csv' });
      const out = validate(queryAdminExportSchema, { page: '2', limit: '10', extra: 'x' });
      expect(out.ok).toBe(true);
      expect(out.value).toEqual({ format: 'csv' });
    });

    it('accepts list filters for all three resources', () => {
      const out = validate(queryAdminExportSchema, {
        format: 'json',
        search: '  ada ',
        role: 'admin',
        verified: 'true',
        resourceType: 'component',
        authorId: ' u1 ',
        sortBy: 'votes',
        sortOrder: 'asc',
        action: ' admin_data_exported ',
        userId: ' u2 ',
      });
      expect(out.ok).toBe(true);
      expect(out.value).toEqual({
        format: 'json',
        search: 'ada',
        role: 'admin',
        verified: true,
        resourceType: 'component',
        authorId: 'u1',
        sortBy: 'votes',
        sortOrder: 'asc',
        action: 'ADMIN_DATA_EXPORTED',
        userId: 'u2',
      });
    });

    it('rejects invalid formats and filter values', () => {
      expect(validate(queryAdminExportSchema, { format: 'xml' }).ok).toBe(false);
      expect(validate(queryAdminExportSchema, { role: 'owner' }).ok).toBe(false);
      expect(validate(queryAdminExportSchema, { resourceType: 'folder' }).ok).toBe(false);
      expect(validate(queryAdminExportSchema, { action: 'not valid!' }).ok).toBe(false);
      expect(validate(queryAdminExportSchema, { sortBy: 'updatedAt' }).ok).toBe(false);
    });
  });

  describe('updateSystemSettingsSchema', () => {
    it('accepts a partial patch of any subset of settings', () => {
      const out = validate(updateSystemSettingsSchema, {
        maintenanceMode: 'true',
        maintenanceMessage: '  Back soon  ',
        signupsEnabled: 'false',
        featureFlags: { beta_ui: true, alpha_switch: false },
        injected: 'drop',
      });
      expect(out.ok).toBe(true);
      expect(out.value).toEqual({
        maintenanceMode: true,
        maintenanceMessage: 'Back soon',
        signupsEnabled: false,
        featureFlags: { beta_ui: true, alpha_switch: false },
      });
    });

    it('allows clearing the maintenance message', () => {
      expect(validate(updateSystemSettingsSchema, { maintenanceMessage: '' }).ok).toBe(true);
    });

    it('rejects empty patches, unknown-only bodies and invalid values', () => {
      expect(validate(updateSystemSettingsSchema, {}).ok).toBe(false);
      expect(validate(updateSystemSettingsSchema, { unknown: true }).ok).toBe(false);
      expect(validate(updateSystemSettingsSchema, { maintenanceMessage: 'x'.repeat(501) }).ok).toBe(
        false,
      );
      expect(validate(updateSystemSettingsSchema, { maintenanceMode: 'maybe' }).ok).toBe(false);
      expect(validate(updateSystemSettingsSchema, { featureFlags: { BadKey: true } }).ok).toBe(false);
      expect(validate(updateSystemSettingsSchema, { featureFlags: { ok: 'yes' } }).ok).toBe(false);
      expect(
        validate(updateSystemSettingsSchema, {
          featureFlags: Object.fromEntries(
            Array.from({ length: 51 }, (_, i) => [`flag_${i}`, true]),
          ),
        }).ok,
      ).toBe(false);
    });
  });

  describe('updateThrottleSchema', () => {
    it('accepts a reset body', () => {
      const out = validate(updateThrottleSchema, { reset: true });
      expect(out.ok).toBe(true);
      expect(out.value).toEqual({ reset: true });
    });

    it('coerces ttlMs/limit strings and accepts boundary values', () => {
      const out = validate(updateThrottleSchema, { ttlMs: '30000', limit: '50' });
      expect(out.ok).toBe(true);
      expect(out.value).toEqual({ ttlMs: 30000, limit: 50 });
      expect(validate(updateThrottleSchema, { ttlMs: 1000, limit: 1 }).ok).toBe(true);
      expect(validate(updateThrottleSchema, { ttlMs: 3_600_000, limit: 100_000 }).ok).toBe(true);
    });

    it('rejects partial, out-of-range and reset:false bodies', () => {
      expect(validate(updateThrottleSchema, { ttlMs: 30000 }).ok).toBe(false);
      expect(validate(updateThrottleSchema, { limit: 50 }).ok).toBe(false);
      expect(validate(updateThrottleSchema, { ttlMs: 999, limit: 50 }).ok).toBe(false);
      expect(validate(updateThrottleSchema, { ttlMs: 3_600_001, limit: 50 }).ok).toBe(false);
      expect(validate(updateThrottleSchema, { ttlMs: 30000, limit: 0 }).ok).toBe(false);
      expect(validate(updateThrottleSchema, { ttlMs: 30000, limit: 100_001 }).ok).toBe(false);
      expect(validate(updateThrottleSchema, { reset: false }).ok).toBe(false);
      expect(validate(updateThrottleSchema, {}).ok).toBe(false);
    });
  });
});
