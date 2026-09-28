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

export class RateLimiter {
  private buckets = new Map<string, BucketEntry>();
  private defaultMax: number;
  private defaultWindowMs: number;
  private cleanupInterval: NodeJS.Timeout | null = null;

  constructor(defaultMax = 60, defaultWindowMs = 60000) {
    this.defaultMax = defaultMax;
    this.defaultWindowMs = defaultWindowMs;

    // Periodic cleanup of expired buckets every 60s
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

export const rateLimiter = new RateLimiter(60, 60000); // Default: 60 requests/minute
