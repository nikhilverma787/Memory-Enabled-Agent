import crypto from "crypto";
import { TokenUsage } from "@/lib/llm/types";
import { logger } from "./logger";

export interface SpanRecord {
  traceId: string;
  spanId: string;
  parentSpanId?: string;
  name: string;
  startTimeIso: string;
  durationMs: number;
  status: "ok" | "error";
  attributes?: Record<string, string | number | boolean>;
}

export interface AgentTraceSummary {
  traceId: string;
  rootSpanId: string;
  totalDurationMs: number;
  estimatedCostUsd: number;
  spans: SpanRecord[];
}

interface ModelPricing {
  match: RegExp;
  inputPerMillionUsd: number;
  outputPerMillionUsd: number;
}

const MODEL_PRICING_USD_PER_1M: ModelPricing[] = [
  { match: /gpt-4o-mini/i, inputPerMillionUsd: 0.15, outputPerMillionUsd: 0.6 },
  { match: /gpt-4o/i, inputPerMillionUsd: 2.5, outputPerMillionUsd: 10.0 },
  { match: /gpt-4\.1-mini/i, inputPerMillionUsd: 0.4, outputPerMillionUsd: 1.6 },
  { match: /gpt-4\.1/i, inputPerMillionUsd: 2.0, outputPerMillionUsd: 8.0 },
  {
    match: /gemini-2\.5-flash|gemini-2\.0-flash/i,
    inputPerMillionUsd: 0.15,
    outputPerMillionUsd: 0.6,
  },
  { match: /gemini-2\.5-pro|gemini-1\.5-pro/i, inputPerMillionUsd: 1.25, outputPerMillionUsd: 5.0 },
  {
    match: /claude-3-5-sonnet|claude-sonnet-4/i,
    inputPerMillionUsd: 3.0,
    outputPerMillionUsd: 15.0,
  },
  { match: /mock|llama|ollama/i, inputPerMillionUsd: 0, outputPerMillionUsd: 0 },
];

/**
 * Estimates LLM inference cost in USD from model name and token usage.
 */
export function estimateTokenCostUsd(model: string | undefined, usage: TokenUsage): number {
  const inputTokens = Math.max(0, usage.inputTokens || 0);
  const outputTokens = Math.max(0, usage.outputTokens || 0);
  if (!model || (inputTokens === 0 && outputTokens === 0)) return 0;

  const entry = MODEL_PRICING_USD_PER_1M.find((p) => p.match.test(model));
  if (!entry) return 0;

  const rawUsd =
    (inputTokens * entry.inputPerMillionUsd + outputTokens * entry.outputPerMillionUsd) / 1_000_000;
  return Number(rawUsd.toFixed(6));
}

/**
 * Lightweight W3C-compatible trace & span collector for agent execution nodes.
 */
export class TraceCollector {
  public readonly traceId: string;
  public readonly rootSpanId: string;
  private readonly startPerfMs: number;
  private spans: SpanRecord[] = [];

  constructor(traceId?: string) {
    this.traceId = traceId || crypto.randomBytes(16).toString("hex");
    this.rootSpanId = crypto.randomBytes(8).toString("hex");
    this.startPerfMs = performance.now();
  }

  public recordSpan(
    name: string,
    startTimeMs: number,
    endTimeMs: number,
    status: "ok" | "error" = "ok",
    attributes?: Record<string, string | number | boolean>
  ): SpanRecord {
    const span: SpanRecord = {
      traceId: this.traceId,
      spanId: crypto.randomBytes(8).toString("hex"),
      parentSpanId: this.rootSpanId,
      name,
      startTimeIso: new Date(startTimeMs).toISOString(),
      durationMs: Math.max(0, Math.round(endTimeMs - startTimeMs)),
      status,
      attributes,
    };
    this.spans.push(span);
    logger.debug("Agent span recorded", {
      traceId: this.traceId,
      spanId: span.spanId,
      spanName: name,
      durationMs: span.durationMs,
      status,
      ...(attributes || {}),
    });
    return span;
  }

  public async traceAsync<T>(
    name: string,
    fn: () => Promise<T>,
    attributes?: Record<string, string | number | boolean>
  ): Promise<T> {
    const startMs = Date.now();
    try {
      const res = await fn();
      this.recordSpan(name, startMs, Date.now(), "ok", attributes);
      return res;
    } catch (err) {
      this.recordSpan(name, startMs, Date.now(), "error", {
        ...(attributes || {}),
        error: err instanceof Error ? err.message : String(err),
      });
      throw err;
    }
  }

  public finalize(model: string | undefined, usage: TokenUsage): AgentTraceSummary {
    return {
      traceId: this.traceId,
      rootSpanId: this.rootSpanId,
      totalDurationMs: Math.max(0, Math.round(performance.now() - this.startPerfMs)),
      estimatedCostUsd: estimateTokenCostUsd(model, usage),
      spans: [...this.spans],
    };
  }
}
