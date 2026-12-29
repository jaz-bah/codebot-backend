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
  sortBy?: AdminPostSortBy;
  sortOrder?: 'asc' | 'desc';
}

export const queryAdminPostsSchema = Joi.object({
  page: Joi.number().integer().min(1).max(Number.MAX_SAFE_INTEGER).optional(),
  limit: Joi.number().integer().min(1).max(100).optional(),
  search: Joi.string().trim().max(200).allow('').optional(),
  resourceType: Joi.valid(...POST_RESOURCE_TYPES).optional(),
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
