import { isIP } from "net";
import { query } from "@/lib/db/client";
import { ApiError } from "@/lib/api/api-error";

export interface RateLimitConfig {
  maxRequests: number;
  windowMs: number;
}

export interface RateLimitResult {
  allowed: boolean;
  limit: number;
  remaining: number;
  resetMs: number;
}

interface BucketEntry {
  count: number;
  resetAt: number;
}

/**
 * Fixed-window rate limiter with Postgres-backed shared storage (plus in-memory fallback).
 */
export class RateLimiter {
  private buckets = new Map<string, BucketEntry>();
  private defaultMax: number;
  private defaultWindowMs: number;
  private cleanupInterval: NodeJS.Timeout | null = null;

  constructor(defaultMax = 60, defaultWindowMs = 60000) {
    this.defaultMax = defaultMax;
    this.defaultWindowMs = defaultWindowMs;

    if (typeof setInterval !== "undefined") {
      this.cleanupInterval = setInterval(() => this.cleanup(), 60000);
      if (this.cleanupInterval.unref) {
        this.cleanupInterval.unref();
      }
    }
  }

  public check(key: string, config?: Partial<RateLimitConfig>): RateLimitResult {
    const max = config?.maxRequests ?? this.defaultMax;
    const windowMs = config?.windowMs ?? this.defaultWindowMs;
    const now = Date.now();

    const entry = this.buckets.get(key);

    if (!entry || now > entry.resetAt) {
      this.buckets.set(key, {
        count: 1,
        resetAt: now + windowMs,
      });
      return {
        allowed: true,
        limit: max,
        remaining: max - 1,
        resetMs: windowMs,
      };
    }

    if (entry.count >= max) {
      return {
        allowed: false,
        limit: max,
        remaining: 0,
        resetMs: Math.max(0, entry.resetAt - now),
      };
    }

    entry.count += 1;
    return {
      allowed: true,
      limit: max,
      remaining: max - entry.count,
      resetMs: Math.max(0, entry.resetAt - now),
    };
  }

  /**
   * Shared Postgres-backed fixed-window check; falls back to in-memory only if DB is unreachable.
   */
  public async checkShared(
    key: string,
    config?: Partial<RateLimitConfig>
  ): Promise<RateLimitResult> {
    const max = config?.maxRequests ?? this.defaultMax;
    const windowMs = config?.windowMs ?? this.defaultWindowMs;

    try {
      const res = await query<{ count: number; reset_ms: number }>(
        `INSERT INTO public.rate_limit_buckets (key, count, reset_at)
         VALUES ($1, 1, now() + ($2 || ' milliseconds')::interval)
         ON CONFLICT (key) DO UPDATE
         SET count = CASE
               WHEN public.rate_limit_buckets.reset_at <= now() THEN 1
               ELSE public.rate_limit_buckets.count + 1
             END,
             reset_at = CASE
               WHEN public.rate_limit_buckets.reset_at <= now() THEN now() + ($2 || ' milliseconds')::interval
               ELSE public.rate_limit_buckets.reset_at
             END
         RETURNING count, GREATEST(0, EXTRACT(EPOCH FROM (reset_at - now())) * 1000)::int AS reset_ms`,
        [key, windowMs]
      );

      const row = res.rows[0];
      if (!row) {
        return this.check(key, config);
      }
      const allowed = row.count <= max;
      return {
        allowed,
        limit: max,
        remaining: Math.max(0, max - row.count),
        resetMs: row.reset_ms,
      };
    } catch {
      return this.check(key, config);
    }
  }

  public reset(key: string): void {
    this.buckets.delete(key);
  }

  public cleanup(): void {
    const now = Date.now();
    for (const [key, entry] of this.buckets.entries()) {
      if (now > entry.resetAt) {
        this.buckets.delete(key);
      }
    }
  }

  public destroy(): void {
    if (this.cleanupInterval) {
      clearInterval(this.cleanupInterval);
      this.cleanupInterval = null;
    }
    this.buckets.clear();
  }
}

export const rateLimiter = new RateLimiter(60, 60000);

export function getClientIp(req: Request): string {
  const rawHops = process.env.TRUSTED_PROXY_HOPS || "0";
  const trustedHops = Number.isInteger(Number(rawHops)) ? parseInt(rawHops, 10) : 0;

  // Never trust forwarded IP headers when no trusted proxy hop is configured
  if (trustedHops <= 0) {
    return "direct";
  }

  const xff = req.headers.get("x-forwarded-for");
  if (xff) {
    const parts = xff
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    if (parts.length > 0 && parts.every((ip) => isIP(ip) !== 0)) {
      const idx = Math.max(0, parts.length - trustedHops);
      return parts[idx];
    }
  }

  const xRealIp = req.headers.get("x-real-ip")?.trim();
  if (xRealIp && isIP(xRealIp) !== 0) {
    return xRealIp;
  }

  return "direct";
}

export async function enforceRateLimit(
  key: string,
  config: RateLimitConfig,
  message = "Rate limit exceeded. Please try again later."
): Promise<RateLimitResult> {
  const result = await rateLimiter.checkShared(key, config);
  if (!result.allowed) {
    const retryAfterSec = Math.max(1, Math.ceil(result.resetMs / 1000));
    throw ApiError.rateLimit(message, undefined, { retryAfterSeconds: retryAfterSec });
  }
  return result;
}
