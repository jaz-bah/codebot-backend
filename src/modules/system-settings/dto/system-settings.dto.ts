import Joi from 'joi';

/**
 * System-settings DTOs (Joi). The shared JoiValidationPipe runs with
 * `convert: true` + `stripUnknown: true`, so strings coerce to booleans /
 * numbers and unknown keys are dropped.
 */

/** Feature flag keys: lower snake case, 1..40 chars, at most 50 flags. */
export const FEATURE_FLAG_KEY_PATTERN = /^[a-z][a-z0-9_]{0,39}$/;
export const MAX_FEATURE_FLAGS = 50;

export const THROTTLE_MIN_TTL_MS = 1_000;
export const THROTTLE_MAX_TTL_MS = 3_600_000;
export const THROTTLE_MIN_LIMIT = 1;
export const THROTTLE_MAX_LIMIT = 100_000;

/* ------------------------------------------------------------------ */
/* PATCH /admin/settings                                               */
/* ------------------------------------------------------------------ */

export interface UpdateSystemSettingsDto {
  maintenanceMode?: boolean;
  maintenanceMessage?: string;
  signupsEnabled?: boolean;
  featureFlags?: Record<string, boolean>;
}

export const updateSystemSettingsSchema = Joi.object({
  maintenanceMode: Joi.boolean().optional(),
  maintenanceMessage: Joi.string().trim().max(500).allow('').optional(),
  signupsEnabled: Joi.boolean().optional(),
  featureFlags: Joi.object()
    .pattern(FEATURE_FLAG_KEY_PATTERN, Joi.boolean())
    // Reject invalid flag keys instead of silently stripping them.
    .unknown(false)
    .max(MAX_FEATURE_FLAGS)
    .optional(),
}).min(1);

/* ------------------------------------------------------------------ */
/* PATCH /admin/throttle                                               */
/* ------------------------------------------------------------------ */

export type UpdateThrottleDto =
  | { reset: true }
  | { ttlMs: number; limit: number };

export const updateThrottleSchema = Joi.alternatives().try(
  Joi.object({
    reset: Joi.valid(true).required(),
  }),
  Joi.object({
    ttlMs: Joi.number()
      .integer()
      .min(THROTTLE_MIN_TTL_MS)
      .max(THROTTLE_MAX_TTL_MS)
      .required(),
    limit: Joi.number()
      .integer()
      .min(THROTTLE_MIN_LIMIT)
      .max(THROTTLE_MAX_LIMIT)
      .required(),
  }),
);
