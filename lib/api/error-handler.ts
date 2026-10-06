import { NextResponse } from "next/server";
import { ZodError } from "zod";
import crypto from "crypto";
import { ApiError } from "./api-error";
import { ApiErrorCode } from "./error-codes";
import { apiError } from "./responses";
import { AuthenticationError, AuthorizationError } from "@/lib/auth/types";
import { ProviderError } from "@/lib/llm/errors";
import { logger } from "@/lib/observability/logger";

export interface RouteContext<P = Record<string, string>> {
  params: Promise<P>;
}

export function handleApiError(err: unknown, requestId: string): NextResponse {
  // 1. ApiError instances
  if (err instanceof ApiError) {
    const extraHeaders: Record<string, string> = {};
    if (
      err.statusCode === 429 &&
      err.details &&
      typeof err.details === "object" &&
      "retryAfterSeconds" in err.details
    ) {
      extraHeaders["Retry-After"] = String(
        (err.details as { retryAfterSeconds: number }).retryAfterSeconds
      );
    }
    return apiError(err.code, err.message, err.statusCode, err.details, requestId, extraHeaders);
  }

  // 2. Zod validation errors
  if (err instanceof ZodError) {
    return apiError(
      ApiErrorCode.VALIDATION_ERROR,
      "Invalid request payload",
      400,
      err.flatten(),
      requestId
    );
  }

  // 3. Authentication errors
  if (err instanceof AuthenticationError) {
    return apiError(ApiErrorCode.UNAUTHORIZED, err.message, 401, undefined, requestId);
  }

  // 4. Authorization / ownership errors
  if (err instanceof AuthorizationError) {
    const isSessionNotFound =
      err.message.toLowerCase().includes("session not found") ||
      (err.message.toLowerCase().includes("session") &&
        err.message.toLowerCase().includes("inaccessible"));

    if (isSessionNotFound) {
      return apiError(
        ApiErrorCode.SESSION_NOT_FOUND,
        err.message || "Session not found",
        404,
        undefined,
        requestId
      );
    }
    return apiError(
      ApiErrorCode.FORBIDDEN,
      err.message || "Access forbidden",
      403,
      undefined,
      requestId
    );
  }

  // 5. LLM / Embedding Provider errors
  if (err instanceof ProviderError) {
    return apiError(
      err.code || ApiErrorCode.PROVIDER_ERROR,
      "AI model service is currently unavailable. Your message has been saved.",
      502,
      undefined,
      requestId
    );
  }

  // 6. PostgreSQL database constraint errors
  if (err && typeof err === "object" && "code" in err) {
    const pgErr = err as { code?: string; constraint?: string; detail?: string; message?: string };
    if (pgErr.code === "23505") {
      // Unique violation
      if (pgErr.constraint === "idx_memories_one_active_per_key") {
        return apiError(
          ApiErrorCode.MEMORY_KEY_CONFLICT,
          "An active memory with this key already exists in this context. Use supersede: true or update the existing memory.",
          409,
          undefined,
          requestId
        );
      }
      if (pgErr.constraint?.includes("users_email") || pgErr.detail?.includes("email")) {
        return apiError(
          ApiErrorCode.USER_EXISTS,
          "An account with this email already exists",
          409,
          undefined,
          requestId
        );
      }
      return apiError(
        ApiErrorCode.CONFLICT,
        pgErr.detail || "Resource conflict",
        409,
        undefined,
        requestId
      );
    }
  }

  // 7. Generic / Unexpected Internal Error
  logger.error("Unhandled API error", err, { requestId });
  return apiError(
    ApiErrorCode.INTERNAL_ERROR,
    "An unexpected error occurred",
    500,
    undefined,
    requestId
  );
}

/**
 * Higher-order wrapper for route handlers that ensures uniform error handling,
 * request tracing via X-Request-ID, and safe execution.
 */
export function withApiHandler(handler: (req: Request) => Promise<NextResponse>): {
  (req: Request): Promise<NextResponse>;
  (): Promise<NextResponse>;
};
export function withApiHandler<P = Record<string, string>>(
  handler: (req: Request, context: RouteContext<P>) => Promise<NextResponse>
): (req: Request, context: RouteContext<P>) => Promise<NextResponse>;
export function withApiHandler<P = Record<string, string>>(
  handler: (req: Request, context: RouteContext<P>) => Promise<NextResponse>
) {
  return async (req?: Request, context?: RouteContext<P>): Promise<NextResponse> => {
    const request = req || new Request("http://localhost:3000/api");
    const requestId = request.headers.get("x-request-id") || crypto.randomUUID();
    try {
      const response = await handler(request, context as RouteContext<P>);
      if (!response.headers.has("x-request-id")) {
        response.headers.set("x-request-id", requestId);
      }
      return response;
    } catch (err) {
      return handleApiError(err, requestId);
    }
  };
}
