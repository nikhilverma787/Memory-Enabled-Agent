import { ApiErrorCode } from "./error-codes";

export class ApiError extends Error {
  public readonly statusCode: number;
  public readonly code: ApiErrorCode | string;
  public readonly details?: unknown;

  constructor(statusCode: number, code: ApiErrorCode | string, message: string, details?: unknown) {
    super(message);
    this.name = "ApiError";
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;

    // Maintain prototype chain
    Object.setPrototypeOf(this, ApiError.prototype);
  }

  static badRequest(message = "Bad request", details?: unknown): ApiError {
    return new ApiError(400, ApiErrorCode.BAD_REQUEST, message, details);
  }

  static validation(details: unknown, message = "Invalid request payload"): ApiError {
    return new ApiError(400, ApiErrorCode.VALIDATION_ERROR, message, details);
  }

  static unauthorized(
    message = "Unauthorized access",
    code: ApiErrorCode | string = ApiErrorCode.UNAUTHORIZED
  ): ApiError {
    return new ApiError(401, code, message);
  }

  static forbidden(
    message = "Access forbidden",
    code: ApiErrorCode | string = ApiErrorCode.FORBIDDEN
  ): ApiError {
    return new ApiError(403, code, message);
  }

  static notFound(
    message = "Resource not found",
    code: ApiErrorCode | string = ApiErrorCode.NOT_FOUND
  ): ApiError {
    return new ApiError(404, code, message);
  }

  static conflict(
    message = "Resource conflict",
    code: ApiErrorCode | string = ApiErrorCode.CONFLICT,
    details?: unknown
  ): ApiError {
    return new ApiError(409, code, message, details);
  }

  static rateLimit(
    message = "Rate limit exceeded. Please slow down.",
    code: ApiErrorCode | string = ApiErrorCode.RATE_LIMITED,
    details?: unknown
  ): ApiError {
    return new ApiError(429, code, message, details);
  }

  static internal(message = "An unexpected error occurred"): ApiError {
    return new ApiError(500, ApiErrorCode.INTERNAL_ERROR, message);
  }

  static provider(
    message = "AI service is currently unavailable",
    code: ApiErrorCode | string = ApiErrorCode.PROVIDER_ERROR
  ): ApiError {
    return new ApiError(502, code, message);
  }

  static serviceUnavailable(message = "Service temporarily unavailable"): ApiError {
    return new ApiError(503, ApiErrorCode.SERVICE_UNAVAILABLE, message);
  }
}
