import { LLMProvider, GenerateInput, GenerateResult, ChatToolCall } from "../types";
import { ProviderError } from "../errors";
import { logger } from "@/lib/observability/logger";

export interface OpenAICompatibleConfig {
  id?: string;
  apiKey?: string;
  baseUrl?: string;
  defaultModel?: string;
  timeoutMs?: number;
}

export class OpenAICompatibleProvider implements LLMProvider {
  public readonly id: string;
  private apiKey: string;
  private baseUrl: string;
  private defaultModel: string;
  private timeoutMs: number;

  constructor(config: OpenAICompatibleConfig = {}) {
    this.id = config.id || "openai-primary";
    this.apiKey = config.apiKey || process.env.LLM_API_KEY || "";
    this.baseUrl = (
      config.baseUrl ||
      process.env.LLM_BASE_URL ||
      "https://api.openai.com/v1"
    ).replace(/\/$/, "");
    this.defaultModel = config.defaultModel || process.env.LLM_MODEL || "gpt-4o-mini";
    this.timeoutMs = config.timeoutMs || parseInt(process.env.LLM_TIMEOUT_MS || "60000", 10);
  }

  async generate(input: GenerateInput): Promise<GenerateResult> {
    const start = Date.now();
    const model = input.model || this.defaultModel;

    const abortController = new AbortController();
    const timeout = setTimeout(() => abortController.abort(), this.timeoutMs);
    const onParentAbort = () => abortController.abort();

    if (input.signal) {
      if (input.signal.aborted) {
        abortController.abort();
      } else {
        input.signal.addEventListener("abort", onParentAbort, { once: true });
      }
    }

    try {
      const useStreaming = typeof input.onToken === "function";
      const requestPayload: Record<string, unknown> = {
        model,
        messages: input.messages.map((m) => {
          const formatted: Record<string, unknown> = {
            role: m.role,
            content: m.content ?? "",
          };
          if (m.tool_calls && m.tool_calls.length > 0) {
            formatted.tool_calls = m.tool_calls;
            if (!m.content) {
              formatted.content = null;
            }
          }
          if (m.tool_call_id) {
            formatted.tool_call_id = m.tool_call_id;
          }
          // OpenAI / Gemini OpenAI-compat schemas reject `name` on `role: "tool"` messages
          if (m.name && m.role !== "tool") {
            formatted.name = m.name;
          }
          return formatted;
        }),
        max_tokens: input.maxOutputTokens || 1024,
        temperature: input.temperature ?? 0.7,
        ...(useStreaming ? { stream: true } : {}),
      };

      if (input.responseFormat) {
        requestPayload.response_format = input.responseFormat;
      }

      if (input.tools && input.tools.length > 0) {
        requestPayload.tools = input.tools;
      }

      const response = await fetch(`${this.baseUrl}/chat/completions`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${this.apiKey}`,
        },
        body: JSON.stringify(requestPayload),
        signal: abortController.signal,
      });

      if (!response.ok) {
        clearTimeout(timeout);
        let errorMessage = "";
        const rawBody = await response.text().catch(() => "");
        if (rawBody) {
          try {
            const parsed = JSON.parse(rawBody) as
              { error?: { message?: string } } | Array<{ error?: { message?: string } }>;
            if (Array.isArray(parsed)) {
              errorMessage = parsed[0]?.error?.message || "";
            } else {
              errorMessage = parsed?.error?.message || "";
            }
          } catch {
            errorMessage = rawBody.slice(0, 300);
          }
        }

        const msg = errorMessage || `Provider responded with status ${response.status}`;
        logger.warn("LLM provider returned HTTP error", {
          providerId: this.id,
          model,
          status: response.status,
          error: msg,
        });
        if (response.status === 401 || response.status === 403) {
          throw new ProviderError(msg, "AUTHENTICATION_ERROR", this.id, false, response.status);
        } else if (response.status === 429) {
          throw new ProviderError(msg, "RATE_LIMIT", this.id, true, response.status);
        } else if (response.status >= 500) {
          throw new ProviderError(msg, "SERVER_ERROR", this.id, true, response.status);
        } else if (response.status === 400 && msg.includes("context length")) {
          throw new ProviderError(msg, "CONTEXT_TOO_LARGE", this.id, false, response.status);
        } else {
          throw new ProviderError(msg, "INVALID_REQUEST", this.id, false, response.status);
        }
      }

      const contentType = response.headers.get("content-type") || "";
      if (useStreaming && response.body && !contentType.includes("application/json")) {
        const result = await this.consumeSseStream(
          response.body,
          model,
          start,
          input.onToken!,
          abortController.signal
        );
        clearTimeout(timeout);
        return result;
      }

      const data = await response.json();
      clearTimeout(timeout);
      const choice = data.choices?.[0];
      const content = choice?.message?.content || "";
      const toolCalls = choice?.message?.tool_calls;
      const usage = data.usage || {};

      if (useStreaming && content && (!Array.isArray(toolCalls) || toolCalls.length === 0)) {
        input.onToken!(content);
      }

      return {
        content,
        provider: this.id,
        model,
        requestId: data.id || `req-${Date.now()}`,
        usage: {
          inputTokens: usage.prompt_tokens,
          outputTokens: usage.completion_tokens,
          totalTokens: usage.total_tokens,
        },
        finishReason: choice?.finish_reason || "stop",
        latencyMs: Date.now() - start,
        toolCalls: Array.isArray(toolCalls) ? toolCalls : undefined,
      };
    } catch (err: unknown) {
      clearTimeout(timeout);
      if (err instanceof ProviderError) {
        throw err;
      }
      if (err instanceof Error && err.name === "AbortError") {
        if (input.signal?.aborted) {
          throw new ProviderError("Request aborted by client", "TIMEOUT", this.id, false, 499);
        }
        throw new ProviderError("Request timed out", "TIMEOUT", this.id, true, 408);
      }
      const msg = err instanceof Error ? err.message : "Network error";
      throw new ProviderError(msg, "NETWORK_ERROR", this.id, true);
    } finally {
      input.signal?.removeEventListener("abort", onParentAbort);
    }
  }

  private async consumeSseStream(
    body: ReadableStream<Uint8Array>,
    model: string,
    startMs: number,
    onToken: (delta: string) => void,
    signal: AbortSignal
  ): Promise<GenerateResult> {
    const reader = body.getReader();
    const decoder = new TextDecoder("utf-8");
    let buffer = "";
    let content = "";
    let requestId = `req-${Date.now()}`;
    let finishReason = "stop";
    const usage: { inputTokens?: number; outputTokens?: number; totalTokens?: number } = {};
    const toolCallMap = new Map<
      number,
      {
        id: string;
        type: "function";
        function: { name: string; arguments: string };
        extra_content?: Record<string, unknown>;
      }
    >();

    const onAbort = () => {
      void reader.cancel().catch(() => {});
    };
    if (signal.aborted) {
      onAbort();
      throw new ProviderError("Request timed out", "TIMEOUT", this.id, true, 408);
    }
    signal.addEventListener("abort", onAbort, { once: true });

    try {
      while (true) {
        const { value, done } = await reader.read();
        if (signal.aborted) {
          throw new ProviderError("Request timed out", "TIMEOUT", this.id, true, 408);
        }
        if (done) break;

        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split(/\r?\n/);
        buffer = lines.pop() ?? "";

        for (const rawLine of lines) {
          const line = rawLine.trim();
          if (!line || !line.startsWith("data:")) continue;
          const payloadStr = line.slice(5).trim();
          if (!payloadStr || payloadStr === "[DONE]") continue;

          let chunk: {
            id?: string;
            choices?: Array<{
              delta?: {
                content?: string | null;
                tool_calls?: Array<{
                  index?: number;
                  id?: string;
                  type?: "function";
                  function?: { name?: string; arguments?: string };
                  extra_content?: Record<string, unknown>;
                }>;
              };
              finish_reason?: string | null;
            }>;
            usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
          };
          try {
            chunk = JSON.parse(payloadStr);
          } catch {
            continue;
          }

          if (chunk.id) requestId = chunk.id;
          if (chunk.usage) {
            usage.inputTokens = chunk.usage.prompt_tokens;
            usage.outputTokens = chunk.usage.completion_tokens;
            usage.totalTokens = chunk.usage.total_tokens;
          }

          const choice = chunk.choices?.[0];
          if (!choice) continue;
          if (choice.finish_reason) finishReason = choice.finish_reason;

          const delta = choice.delta;
          if (!delta) continue;

          if (typeof delta.content === "string" && delta.content.length > 0) {
            content += delta.content;
            onToken(delta.content);
          }

          if (Array.isArray(delta.tool_calls)) {
            for (const tc of delta.tool_calls) {
              const idx = tc.index ?? 0;
              const existing = toolCallMap.get(idx) || {
                id: tc.id || `call_${idx}`,
                type: "function" as const,
                function: { name: "", arguments: "" },
              };
              if (tc.id) existing.id = tc.id;
              if (tc.function?.name) existing.function.name += tc.function.name;
              if (tc.function?.arguments) existing.function.arguments += tc.function.arguments;
              if (tc.extra_content) existing.extra_content = tc.extra_content;
              toolCallMap.set(idx, existing);
            }
          }
        }
      }
    } finally {
      signal.removeEventListener("abort", onAbort);
    }

    const toolCalls: ChatToolCall[] | undefined =
      toolCallMap.size > 0
        ? Array.from(toolCallMap.entries())
            .sort(([a], [b]) => a - b)
            .map(([, v]) => v)
        : undefined;

    return {
      content,
      provider: this.id,
      model,
      requestId,
      usage,
      finishReason,
      latencyMs: Date.now() - startMs,
      toolCalls,
    };
  }
}
