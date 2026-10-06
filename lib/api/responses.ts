import { NextResponse } from "next/server";

export interface ApiSuccessPayload {
  [key: string]: unknown;
}

export interface ApiErrorBody {
  error: {
    code: string;
    message: string;
    details?: unknown;
    requestId?: string;
  };
}

/**
 * Standardized JSON success response builder.
 * Merges data object directly into the response payload to maintain backward compatibility
 * with existing frontend components, SDK clients, and test fixtures.
 */
export function apiSuccess<T = unknown>(
  data: T,
  status = 200,
  headers?: Record<string, string>
): NextResponse {
  const responseHeaders = new Headers(headers);
  return NextResponse.json(data, {
    status,
    headers: responseHeaders,
  });
}

/**
 * Standardized JSON error response builder.
 * Returns { error: { code, message, details?, requestId? } }
 */
export function apiError(
  code: string,
  message: string,
  status = 500,
  details?: unknown,
  requestId?: string,
  extraHeaders?: Record<string, string>
): NextResponse {
  const errorObj: ApiErrorBody["error"] = {
    code,
    message,
  };

  if (details !== undefined && details !== null) {
    errorObj.details = details;
  }

  if (requestId) {
    errorObj.requestId = requestId;
  }

  const headers: Record<string, string> = { ...(extraHeaders || {}) };
  if (requestId) {
    headers["x-request-id"] = requestId;
  }

  return NextResponse.json(
    { error: errorObj },
    {
      status,
      headers,
    }
  );
}
