export type ProviderErrorCode =
  | "TIMEOUT"
  | "RATE_LIMIT"
  | "UNAVAILABLE"
  | "SERVER_ERROR"
  | "AUTHENTICATION_ERROR"
  | "INVALID_REQUEST"
  | "CONTEXT_TOO_LARGE"
  | "CONTENT_REJECTED"
  | "NETWORK_ERROR"
  | "UNKNOWN";

export class ProviderError extends Error {
  constructor(
    message: string,
    public readonly code: ProviderErrorCode,
    public readonly provider: string,
    public readonly retryable: boolean,
    public readonly statusCode?: number,
    public readonly requestId?: string,
    public readonly retryAfterMs?: number,
    options?: ErrorOptions
  ) {
    super(message, options);
    this.name = "ProviderError";
  }
}
