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
        : ["fallback"]);

    const providerChain: string[] = [primaryId];
    if (enableFallback) {
      for (const fb of fallbackIds) {
        if (!providerChain.includes(fb)) {
          providerChain.push(fb);
        }
      }
    }

    const attempts: AttemptDiagnostic[] = [];

    for (const providerId of providerChain) {
      const provider = this.registry.get(providerId);
      if (!provider) {
        logger.warn("Configured LLM provider not found in registry; skipping", { providerId });
        continue;
      }

      let attempt = 0;
      const maxRetries = defaultRetryConfig.maxRetries;

      while (attempt <= maxRetries) {
        const start = Date.now();
        try {
          const result = await provider.generate(input);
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

          if (retryable && attempt < maxRetries) {
            attempt++;
            const retryAfterMs = error instanceof ProviderError ? error.retryAfterMs : undefined;
            await sleepWithJitter(attempt, defaultRetryConfig, retryAfterMs);
            continue;
          }

          // Non-retryable or retries exhausted, break inner loop to try next fallback provider
          break;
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
