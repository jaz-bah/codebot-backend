import Joi from 'joi';
import { POST_RESOURCE_TYPES } from '../../../database/typeorm/entities/post.entity';
import type { PostResourceType } from '../../../database/typeorm/entities/post.entity';

/**
 * Admin dashboard DTOs (Joi). Query values arrive as strings; the shared
 * JoiValidationPipe runs with `convert: true` + `stripUnknown: true`, so the
 * schemas below normalize numbers/booleans and drop unknown keys.
 */

/* ------------------------------------------------------------------ */
/* GET /admin/users                                                    */
/* ------------------------------------------------------------------ */

export interface QueryUsersDto {
  page?: number;
  limit?: number;
  search?: string;
  role?: 'user' | 'admin';
  verified?: boolean;
}

export const queryUsersSchema = Joi.object({
  page: Joi.number().integer().min(1).max(Number.MAX_SAFE_INTEGER).optional(),
  limit: Joi.number().integer().min(1).max(100).optional(),
  search: Joi.string().trim().max(200).allow('').optional(),
  role: Joi.valid('user', 'admin').optional(),
  verified: Joi.boolean().optional(),
});

/* ------------------------------------------------------------------ */
/* GET /admin/posts                                                    */
/* ------------------------------------------------------------------ */

export type AdminPostSortBy = 'createdAt' | 'votes';

export interface QueryAdminPostsDto {
  page?: number;
  limit?: number;
  search?: string;
  resourceType?: PostResourceType;
  /** Only posts written by this BetterAuth user id (deep link from user detail). */
  authorId?: string;
  sortBy?: AdminPostSortBy;
  sortOrder?: 'asc' | 'desc';
}

export const queryAdminPostsSchema = Joi.object({
  page: Joi.number().integer().min(1).max(Number.MAX_SAFE_INTEGER).optional(),
  limit: Joi.number().integer().min(1).max(100).optional(),
  search: Joi.string().trim().max(200).allow('').optional(),
  resourceType: Joi.valid(...POST_RESOURCE_TYPES).optional(),
  authorId: Joi.string().trim().max(128).allow('').optional(),
  sortBy: Joi.valid('createdAt', 'votes').optional(),
  sortOrder: Joi.valid('asc', 'desc').optional(),
});

/* ------------------------------------------------------------------ */
/* GET /admin/audit-logs                                               */
/* ------------------------------------------------------------------ */

export interface QueryAuditLogsDto {
  page?: number;
  limit?: number;
  action?: string;
  userId?: string;
  search?: string;
}

export const queryAuditLogsSchema = Joi.object({
  page: Joi.number().integer().min(1).max(Number.MAX_SAFE_INTEGER).optional(),
  limit: Joi.number().integer().min(1).max(100).optional(),
  // Action names are upper snake case (ACCESS_DENIED, ADMIN_ROLE_CHANGED...).
  action: Joi.string().trim().uppercase().max(64).pattern(/^[A-Z0-9_]+$/).allow('').optional(),
  userId: Joi.string().trim().max(128).allow('').optional(),
  search: Joi.string().trim().max(200).allow('').optional(),
});

/* ------------------------------------------------------------------ */
/* PATCH /admin/users/:id/role                                         */
/* ------------------------------------------------------------------ */

export type AdminAssignableRole = 'user' | 'admin';

export interface UpdateUserRoleDto {
  role: AdminAssignableRole;
}

export const updateUserRoleSchema = Joi.object({
  role: Joi.valid('user', 'admin').required(),
});

/* ------------------------------------------------------------------ */
/* POST /admin/users/:id/impersonate                                   */
/* ------------------------------------------------------------------ */

export interface ImpersonateUserDto {
  /** Explicit consent checkbox — must be literally `true`. */
  consent: true;
}

export const impersonateUserSchema = Joi.object({
  consent: Joi.valid(true).required(),
});

/* ------------------------------------------------------------------ */
/* GET /admin/analytics                                                */
/* ------------------------------------------------------------------ */

export interface QueryAnalyticsDto {
  days: number;
}

export const ANALYTICS_MIN_DAYS = 7;
export const ANALYTICS_MAX_DAYS = 90;
export const ANALYTICS_DEFAULT_DAYS = 30;

export const queryAnalyticsSchema = Joi.object({
  days: Joi.number()
    .integer()
    .min(ANALYTICS_MIN_DAYS)
    .max(ANALYTICS_MAX_DAYS)
    .default(ANALYTICS_DEFAULT_DAYS),
});

/* ------------------------------------------------------------------ */
/* GET /admin/export/:resource                                         */
/* ------------------------------------------------------------------ */

export const EXPORT_RESOURCES = ['users', 'posts', 'audit-logs'] as const;
export type ExportResource = (typeof EXPORT_RESOURCES)[number];
export type ExportFormat = 'csv' | 'json';

export interface QueryAdminExportDto {
  format?: ExportFormat;
  /** users + posts */
  search?: string;
  /** users */
  role?: 'user' | 'admin';
  verified?: boolean;
  /** posts */
  resourceType?: PostResourceType;
  authorId?: string;
  sortBy?: AdminPostSortBy;
  sortOrder?: 'asc' | 'desc';
  /** audit logs */
  action?: string;
  userId?: string;
}

export const queryAdminExportSchema = Joi.object({
  format: Joi.valid('csv', 'json').default('csv'),
  search: Joi.string().trim().max(200).allow('').optional(),
  role: Joi.valid('user', 'admin').optional(),
  verified: Joi.boolean().optional(),
  resourceType: Joi.valid(...POST_RESOURCE_TYPES).optional(),
  authorId: Joi.string().trim().max(128).allow('').optional(),
  sortBy: Joi.valid('createdAt', 'votes').optional(),
  sortOrder: Joi.valid('asc', 'desc').optional(),
  action: Joi.string().trim().uppercase().max(64).pattern(/^[A-Z0-9_]+$/).allow('').optional(),
  userId: Joi.string().trim().max(128).allow('').optional(),
});
