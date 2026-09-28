/**
 * Standardized API Error Codes for the Conversational AI platform.
 * These codes provide programmatic error identification for client applications.
 */

export const ApiErrorCode = {
  // 400 Bad Request / Validation
  BAD_REQUEST: "BAD_REQUEST",
  VALIDATION_ERROR: "VALIDATION_ERROR",
  INVALID_JSON: "INVALID_JSON",

  // 401 Unauthorized
  UNAUTHORIZED: "UNAUTHORIZED",
  INVALID_CREDENTIALS: "INVALID_CREDENTIALS",
  TOKEN_EXPIRED: "TOKEN_EXPIRED",

  // 403 Forbidden
  FORBIDDEN: "FORBIDDEN",
  ACCESS_DENIED: "ACCESS_DENIED",

  // 404 Not Found
  NOT_FOUND: "NOT_FOUND",
  SESSION_NOT_FOUND: "SESSION_NOT_FOUND",
  MEMORY_NOT_FOUND: "MEMORY_NOT_FOUND",
  USER_NOT_FOUND: "USER_NOT_FOUND",

  // 409 Conflict
  CONFLICT: "CONFLICT",
  USER_EXISTS: "USER_EXISTS",
  MEMORY_KEY_CONFLICT: "MEMORY_KEY_CONFLICT",

  // 429 Rate Limit
  RATE_LIMITED: "RATE_LIMITED",

  // 500 Internal / Unexpected
  INTERNAL_ERROR: "INTERNAL_ERROR",
  DATABASE_ERROR: "DATABASE_ERROR",

  // 502 Bad Gateway / AI Provider
  PROVIDER_ERROR: "PROVIDER_ERROR",
  PROVIDER_TIMEOUT: "PROVIDER_TIMEOUT",
  PROVIDER_QUOTA_EXCEEDED: "PROVIDER_QUOTA_EXCEEDED",

  // 503 Service Unavailable
  SERVICE_UNAVAILABLE: "SERVICE_UNAVAILABLE",
} as const;

export type ApiErrorCode = (typeof ApiErrorCode)[keyof typeof ApiErrorCode];
