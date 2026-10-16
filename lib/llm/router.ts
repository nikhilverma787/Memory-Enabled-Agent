import { GenerateInput, TokenUsage } from "./types";
import { ProviderError } from "./errors";
import { isRetryableError, sleepWithJitter, defaultRetryConfig } from "./retry-policy";
import { ProviderRegistry, getProviderRegistry } from "./registry";
import { getEnv } from "@/lib/env";
import { logger } from "@/lib/observability/logger";

export interface AttemptDiagnostic {
  provider: string;
  outcome: "success" | "timeout" | "rate_limit" | "failed";
  latencyMs: number;
  error?: string;
}

export interface RouterGenerateResult {
  content: string;
  provider: string;
  model: string;
  requestId?: string;
  finishReason?: string;
  usage: TokenUsage;
  latencyMs: number;
  attempts: AttemptDiagnostic[];
  toolCalls?: Array<{
    id: string;
    type: "function";
    function: {
      name: string;
      arguments: string;
    };
  }>;
}

export interface LLMRoutingConfig {
  primaryProvider?: string;
  fallbackProviders?: string[];
  enableFallback?: boolean;
}

export class LLMRouter {
  private registry: ProviderRegistry;
  private config?: LLMRoutingConfig;

  constructor(registry?: ProviderRegistry, config?: LLMRoutingConfig) {
    this.registry = registry || getProviderRegistry();
    this.config = config;
  }

  async generate(input: GenerateInput): Promise<RouterGenerateResult> {
    const env = getEnv();
    const primaryId = this.config?.primaryProvider || env.LLM_PROVIDER || "mock";

    // In production deployments, guard against accidentally running with mock provider unless explicitly enabled
    if (
      process.env.NODE_ENV === "production" &&
      primaryId === "mock" &&
      !this.config?.primaryProvider &&
      process.env.ALLOW_MOCK_LLM !== "true" &&
      process.env.PLAYWRIGHT_TEST !== "true"
    ) {
      throw new Error(
        "Invalid production configuration: 'mock' LLM provider cannot be used in production without ALLOW_MOCK_LLM=true."
      );
    }

    const enableFallback =
      this.config?.enableFallback !== undefined
        ? this.config.enableFallback
        : env.LLM_ENABLE_FALLBACK;
    const fallbackIds =
      this.config?.fallbackProviders ||
      (env.LLM_FALLBACK_PROVIDERS
        ? env.LLM_FALLBACK_PROVIDERS.split(",")
            .map((s) => s.trim())
            .filter(Boolean)
        : []);

    // Only include the built-in "fallback" provider when distinct fallback settings are configured
    const hasDistinctFallback = Boolean(
      (env.LLM_FALLBACK_MODEL && env.LLM_FALLBACK_MODEL !== env.LLM_MODEL) ||
      (env.LLM_FALLBACK_BASE_URL && env.LLM_FALLBACK_BASE_URL !== env.LLM_BASE_URL) ||
      (env.LLM_FALLBACK_API_KEY && env.LLM_FALLBACK_API_KEY !== env.LLM_API_KEY)
    );
    const effectiveFallbacks =
      fallbackIds.length > 0 ? fallbackIds : hasDistinctFallback ? ["fallback"] : [];

    const providerChain: string[] = [primaryId];
    if (enableFallback) {
      for (const fb of effectiveFallbacks) {
        if (!providerChain.includes(fb)) {
          providerChain.push(fb);
        }
      }
    }

    const attempts: AttemptDiagnostic[] = [];

    for (const providerId of providerChain) {
      if (input.signal?.aborted) {
        throw new ProviderError("Request aborted by client", "TIMEOUT", providerId, false, 499);
      }
      if (input.deadlineMs !== undefined && input.deadlineMs - Date.now() < 250) {
        break;
      }

      const provider = this.registry.get(providerId);
      if (!provider) {
        logger.warn("Configured LLM provider not found in registry; skipping", { providerId });
        continue;
      }

      let attempt = 0;
      const maxRetries = defaultRetryConfig.maxRetries;

      while (attempt <= maxRetries) {
        if (input.signal?.aborted) {
          throw new ProviderError("Request aborted by client", "TIMEOUT", providerId, false, 499);
        }
        const remainingMs =
          input.deadlineMs !== undefined ? input.deadlineMs - Date.now() : undefined;
        if (remainingMs !== undefined && remainingMs < 250) {
          break;
        }

        const attemptController = new AbortController();
        const onParentAbort = () => attemptController.abort();
        if (input.signal) {
          if (input.signal.aborted) attemptController.abort();
          else input.signal.addEventListener("abort", onParentAbort, { once: true });
        }
        const deadlineTimer =
          remainingMs !== undefined
            ? setTimeout(() => attemptController.abort(), remainingMs)
            : undefined;

        const start = Date.now();
        let emittedAnyToken = false;
        const wrappedOnToken = input.onToken
          ? (delta: string) => {
              if (delta.length > 0) emittedAnyToken = true;
              input.onToken!(delta);
            }
          : undefined;
        try {
          const result = await provider.generate({
            ...input,
            onToken: wrappedOnToken,
            signal: attemptController.signal,
          });
          const latencyMs = Date.now() - start;

          attempts.push({
            provider: providerId,
            outcome: "success",
            latencyMs,
          });

          return {
            ...result,
            latencyMs,
            attempts,
          };
        } catch (error: unknown) {
          const latencyMs = Date.now() - start;
          if (input.signal?.aborted) {
            throw error instanceof ProviderError
              ? error
              : new ProviderError("Request aborted by client", "TIMEOUT", providerId, false, 499);
          }

          // Never retry after partial token deltas were already emitted to caller
          if (emittedAnyToken) {
            throw error;
          }

          const retryable = isRetryableError(error);

          const outcome =
            error instanceof ProviderError && error.code === "TIMEOUT"
              ? "timeout"
              : error instanceof ProviderError && error.code === "RATE_LIMIT"
                ? "rate_limit"
                : "failed";

          attempts.push({
            provider: providerId,
            outcome,
            latencyMs,
            error: error instanceof Error ? error.message : "Unknown error",
          });

          const leftAfterError =
            input.deadlineMs !== undefined ? input.deadlineMs - Date.now() : Infinity;
          if (retryable && attempt < maxRetries && leftAfterError > 800) {
            attempt++;
            const retryAfterMs = error instanceof ProviderError ? error.retryAfterMs : undefined;
            await sleepWithJitter(attempt, defaultRetryConfig, retryAfterMs);
            continue;
          }

          // Non-retryable, out of deadline budget, or retries exhausted
          break;
        } finally {
          if (deadlineTimer) clearTimeout(deadlineTimer);
          input.signal?.removeEventListener("abort", onParentAbort);
        }
      }
    }

    const lastError = attempts[attempts.length - 1]?.error || "All providers failed";
    logger.error("All configured LLM providers failed", {
      primaryProvider: primaryId,
      attempts,
    });
    throw new ProviderError(
      `All configured LLM providers failed. Last error: ${lastError}`,
      "UNAVAILABLE",
      "router",
      false
    );
  }
}

let defaultRouter: LLMRouter | null = null;

export function getLLMRouter(): LLMRouter {
  if (!defaultRouter) {
    defaultRouter = new LLMRouter();
  }
  return defaultRouter;
}
