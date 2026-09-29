import { ProviderError, ProviderErrorCode } from "./errors";

export interface RetryConfig {
  maxRetries: number;
  baseDelayMs: number;
  maxDelayMs: number;
}

export const defaultRetryConfig: RetryConfig = {
  maxRetries: 1,
  baseDelayMs: 500,
  maxDelayMs: 3000,
};

const RETRYABLE_CODES: Set<ProviderErrorCode> = new Set([
  "TIMEOUT",
  "RATE_LIMIT",
  "UNAVAILABLE",
  "SERVER_ERROR",
  "NETWORK_ERROR",
]);

export function isRetryableError(error: unknown): boolean {
  if (error instanceof ProviderError) {
    return error.retryable || RETRYABLE_CODES.has(error.code);
  }
  if (error instanceof Error) {
    const msg = error.message.toLowerCase();
    return (
      msg.includes("timeout") ||
      msg.includes("econnreset") ||
      msg.includes("etimedout") ||
      msg.includes("rate limit")
    );
  }
  return false;
}

export async function sleepWithJitter(
  attempt: number,
  config = defaultRetryConfig,
  retryAfterMs?: number
): Promise<void> {
  let delay = config.baseDelayMs * Math.pow(2, attempt);
  if (retryAfterMs !== undefined && retryAfterMs > 0) {
    delay = Math.min(retryAfterMs, config.maxDelayMs);
  } else {
    delay = Math.min(delay, config.maxDelayMs);
  }
  const jitter = Math.random() * 0.3 * delay;
  await new Promise((resolve) => setTimeout(resolve, delay + jitter));
}
