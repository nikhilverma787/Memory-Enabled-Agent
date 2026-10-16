import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { getClientIp } from "@/lib/security/rate-limiter";
import { GmailService, GmailApiError } from "@/lib/integrations/gmail/gmail-service";
import { gmailOAuth } from "@/lib/integrations/gmail/gmail-oauth";
import { OpenAICompatibleProvider } from "@/lib/llm/providers/primary";
import { AgentRuntime } from "@/lib/agent/runtime";
import { ToolRegistry } from "@/lib/agent/tools/registry";
import { ToolExecutor } from "@/lib/agent/tools/executor";
import { ProviderRegistry } from "@/lib/llm/registry";
import { LLMRouter } from "@/lib/llm/router";
import { createAnswerStreamFilter } from "@/lib/agent/decision";
import { extractFactsWithLLM } from "@/lib/agent/memory-extractor";
import { MockLLMProvider } from "@/lib/llm/providers/mock";

describe("Security, Proxy Trust, Gmail Isolation, Real Streaming & Memory Extraction Unit Suite", () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    process.env = { ...originalEnv };
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    vi.restoreAllMocks();
  });

  describe("Proxy IP trust & header validation", () => {
    it("ignores x-forwarded-for and x-real-ip when TRUSTED_PROXY_HOPS is 0 or unset", () => {
      delete process.env.TRUSTED_PROXY_HOPS;
      const req = new Request("http://localhost/api/v1/auth/login", {
        headers: {
          "x-forwarded-for": "203.0.113.5",
          "x-real-ip": "198.51.100.2",
        },
      });
      expect(getClientIp(req)).toBe("direct");

      process.env.TRUSTED_PROXY_HOPS = "0";
      expect(getClientIp(req)).toBe("direct");
    });

    it("resolves exact client IP for 1 and 2 trusted proxy hops and rejects malformed proxy chains", () => {
      const req = new Request("http://localhost/api/v1/auth/login", {
        headers: {
          "x-forwarded-for": "198.51.100.9, 203.0.113.4, 10.0.0.1",
        },
      });

      process.env.TRUSTED_PROXY_HOPS = "1";
      expect(getClientIp(req)).toBe("10.0.0.1");

      process.env.TRUSTED_PROXY_HOPS = "2";
      expect(getClientIp(req)).toBe("203.0.113.4");

      const spoofedReq = new Request("http://localhost/api/v1/auth/login", {
        headers: {
          "x-forwarded-for": "198.51.100.9, not-an-ip, 10.0.0.1",
          "x-real-ip": "invalid-ip",
        },
      });
      process.env.TRUSTED_PROXY_HOPS = "1";
      expect(getClientIp(spoofedReq)).toBe("direct");
    });
  });

  describe("Production Gmail transport isolation", () => {
    it("never short-circuits mock- tokens in production GmailService default transport", async () => {
      const service = new GmailService();
      const tokenSpy = vi
        .spyOn(gmailOAuth, "getValidAccessToken")
        .mockResolvedValue("mock-access-token-123");
      const fetchSpy = vi.spyOn(globalThis, "fetch");

      await expect(service.searchEmails("user-1", { query: "inbox" })).rejects.toBeInstanceOf(
        GmailApiError
      );

      expect(tokenSpy).toHaveBeenCalledWith("user-1");
      expect(fetchSpy).not.toHaveBeenCalled();
    });
  });

  describe("Genuine provider SSE token streaming & abort propagation", () => {
    it("delivers first answer token delta BEFORE upstream HTTP stream closes", async () => {
      const encoder = new TextEncoder();
      let releaseSecondChunk!: () => void;
      const secondChunkGate = new Promise<void>((resolve) => {
        releaseSecondChunk = resolve;
      });
      let streamClosed = false;

      const originalFetch = globalThis.fetch;
      globalThis.fetch = vi.fn().mockImplementation(async () => {
        const sseStream = new ReadableStream<Uint8Array>({
          async start(controller) {
            controller.enqueue(
              encoder.encode(
                `data: ${JSON.stringify({
                  id: "cmpl-1",
                  choices: [{ delta: { content: "Hello " } }],
                })}\n\n`
              )
            );
            await secondChunkGate;
            controller.enqueue(
              encoder.encode(
                `data: ${JSON.stringify({
                  id: "cmpl-1",
                  choices: [{ delta: { content: "world!" }, finish_reason: "stop" }],
                  usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 },
                })}\n\n`
              )
            );
            controller.enqueue(encoder.encode("data: [DONE]\n\n"));
            streamClosed = true;
            controller.close();
          },
        });

        return new Response(sseStream, {
          status: 200,
          headers: { "Content-Type": "text/event-stream" },
        });
      });

      try {
        const provider = new OpenAICompatibleProvider({
          id: "live-sse-test",
          apiKey: "test-key",
          baseUrl: "https://example.invalid/v1",
          defaultModel: "gpt-4o-mini",
        });

        const reg = new ProviderRegistry();
        reg.register(provider);
        const router = new LLMRouter(reg, {
          primaryProvider: "live-sse-test",
          enableFallback: false,
        });
        const runtime = new AgentRuntime(new ToolRegistry(), new ToolExecutor(), router);

        const deltas: string[] = [];
        let firstDeltaSawClosedStream: boolean | null = null;
        let resolveFirstDelta!: () => void;
        const firstDeltaPromise = new Promise<void>((resolve) => {
          resolveFirstDelta = resolve;
        });

        const runPromise = runtime.run({
          userId: "user-1",
          sessionId: "sess-1",
          message: "Say hello",
          contextMessages: [{ role: "user", content: "Say hello" }],
          onEvent: (ev) => {
            if (ev.type === "delta") {
              deltas.push(ev.content);
              if (deltas.length === 1) {
                firstDeltaSawClosedStream = streamClosed;
                resolveFirstDelta();
              }
            }
          },
        });

        await firstDeltaPromise;
        expect(firstDeltaSawClosedStream).toBe(false);
        expect(deltas.join("")).toBe("Hello ");

        releaseSecondChunk();
        const result = await runPromise;
        expect(result.content).toBe("Hello world!");
        expect(deltas.join("")).toBe("Hello world!");
        expect(deltas.length).toBeGreaterThanOrEqual(2);
      } finally {
        globalThis.fetch = originalFetch;
      }
    });

    it("cancels upstream streaming fetch reader immediately when aborted", async () => {
      const encoder = new TextEncoder();
      let readerCancelled = false;

      const originalFetch = globalThis.fetch;
      globalThis.fetch = vi.fn().mockImplementation(async (_url, init) => {
        const sseStream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(
              encoder.encode(
                `data: ${JSON.stringify({
                  id: "cmpl-abort",
                  choices: [{ delta: { content: "Streaming " } }],
                })}\n\n`
              )
            );
            init?.signal?.addEventListener("abort", () => {
              readerCancelled = true;
              try {
                controller.error(new DOMException("Aborted", "AbortError"));
              } catch {
                // Ignore if already closed
              }
            });
          },
          cancel() {
            readerCancelled = true;
          },
        });

        return new Response(sseStream, {
          status: 200,
          headers: { "Content-Type": "text/event-stream" },
        });
      });

      try {
        const provider = new OpenAICompatibleProvider({
          id: "abort-sse-test",
          apiKey: "test-key",
          baseUrl: "https://example.invalid/v1",
          defaultModel: "gpt-4o-mini",
        });

        const controller = new AbortController();
        const tokens: string[] = [];

        const genPromise = provider.generate({
          messages: [{ role: "user", content: "Stream long response" }],
          signal: controller.signal,
          onToken: (tok) => {
            tokens.push(tok);
            controller.abort();
          },
        });

        await expect(genPromise).rejects.toThrow(/aborted|Abort/i);
        expect(tokens).toEqual(["Streaming "]);
        expect(readerCancelled).toBe(true);
      } finally {
        globalThis.fetch = originalFetch;
      }
    });

    it("filters raw Thought/Action/JSON tokens while streaming Final Answer text live", () => {
      const emitted: string[] = [];
      const filter = createAnswerStreamFilter((d) => emitted.push(d));

      filter.push("Thought: Let me check\n");
      expect(emitted).toEqual([]);
      filter.push("Final Answer: Postgres ");
      filter.push("is ready.");
      expect(emitted.join("")).toBe("Postgres is ready.");
      expect(filter.wasSuppressed()).toBe(false);

      const jsonEmitted: string[] = [];
      const jsonFilter = createAnswerStreamFilter((d) => jsonEmitted.push(d));
      jsonFilter.push('{"type":"tool_call"}');
      expect(jsonEmitted).toEqual([]);
      expect(jsonFilter.wasSuppressed()).toBe(true);
    });
  });

  describe("Memory extraction schema, evidence grounding & retry logic", () => {
    it("retries malformed JSON once, rejects missing/ungrounded quotes, and allows multi-value keys", async () => {
      let attempt = 0;
      const mockProvider = new MockLLMProvider({
        id: "mem-extract-test",
        customHandler: () => {
          attempt++;
          if (attempt === 1) {
            return {
              content: "not valid json",
              provider: "mem-extract-test",
              model: "m",
              usage: {},
              latencyMs: 1,
            };
          }
          return {
            content: JSON.stringify({
              facts: [
                {
                  key: "pref_database:postgresql",
                  value: "User prefers PostgreSQL for OLTP.",
                  category: "global",
                  confidence: 0.92,
                  evidence_quote: "I use PostgreSQL for OLTP",
                  is_correction: false,
                },
                {
                  key: "pref_database:clickhouse",
                  value: "User uses ClickHouse for analytics.",
                  category: "global",
                  confidence: 0.88,
                  evidence_quote: "ClickHouse for analytics",
                  is_correction: false,
                },
                {
                  key: "fact_hallucinated",
                  value: "User lives on Mars.",
                  category: "global",
                  confidence: 0.99,
                  evidence_quote: "completely ungrounded quote not in message",
                  is_correction: false,
                },
              ],
            }),
            provider: "mem-extract-test",
            model: "m",
            usage: {},
            latencyMs: 1,
          };
        },
      });

      const reg = new ProviderRegistry();
      reg.register(mockProvider);
      const router = new LLMRouter(reg, {
        primaryProvider: "mem-extract-test",
        enableFallback: false,
      });

      const extracted = await extractFactsWithLLM(
        "I use PostgreSQL for OLTP and ClickHouse for analytics.",
        undefined,
        router,
        true
      );

      expect(attempt).toBe(2);
      expect(extracted).toHaveLength(2);
      expect(extracted?.map((f) => f.key)).toEqual([
        "pref_database:postgresql",
        "pref_database:clickhouse",
      ]);
    });
  });
});
