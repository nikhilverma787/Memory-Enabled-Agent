import { describe, it, expect, vi } from "vitest";
import { MemorySaver } from "@langchain/langgraph";
import { buildAgentGraph } from "@/lib/agent/graph/builder";
import { AgentRuntime } from "@/lib/agent/runtime";
import { ToolRegistry, evaluateArithmeticExpression } from "@/lib/agent/tools/registry";
import { ToolExecutor } from "@/lib/agent/tools/executor";
import { MockLLMProvider } from "@/lib/llm/providers/mock";
import { OpenAICompatibleProvider } from "@/lib/llm/providers/primary";
import { parseAgentDecision } from "@/lib/agent/decision";
import { ProviderRegistry } from "@/lib/llm/registry";
import { LLMRouter } from "@/lib/llm/router";
import { ChatMessage } from "@/lib/llm/types";
import { extractDurableFacts } from "@/lib/agent/memory-extractor";
import { compactMessagesForModelBudget, enforceTokenBudget } from "@/lib/chat/token-budget";
import { ApiError } from "@/lib/api/api-error";
import { estimateTokenCostUsd } from "@/lib/observability/tracer";

describe("Agent Core Loop & AI Engineering Regression Tests", () => {
  it("C-1: does NOT duplicate context messages in understand_objective", async () => {
    let seenMessages: ChatMessage[] = [];
    const mockProvider = new MockLLMProvider({
      id: "c1-mock",
      customHandler: (input) => {
        seenMessages = input.messages;
        return {
          content: "Final Answer: ok",
          provider: "c1-mock",
          model: "test-model-c1",
          usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
          latencyMs: 1,
        };
      },
    });
    const reg = new ProviderRegistry();
    reg.register(mockProvider);
    const router = new LLMRouter(reg, { primaryProvider: "c1-mock", enableFallback: false });
    const graph = buildAgentGraph({ router, checkpointer: new MemorySaver() });

    const inputCtx: ChatMessage[] = [
      { role: "system", content: "BASE_SYS" },
      { role: "user", content: "earlier" },
      { role: "assistant", content: "ok" },
      { role: "user", content: "hello" },
    ];

    const state = await graph.invoke(
      { objective: "hello", messages: inputCtx },
      { configurable: { thread_id: "c1-thread-1" } }
    );

    expect(seenMessages).toHaveLength(4);
    expect(seenMessages.map((m) => m.role)).toEqual(["system", "user", "assistant", "user"]);
    expect(seenMessages[0].content).toContain("BASE_SYS");
    expect(seenMessages[0].content).toContain("Available Tools:");
    expect(state.messages).toHaveLength(4);
  });

  it("H-2: retrying the same clientTurnId via AgentRuntime does NOT accumulate messages or state", async () => {
    const observedCounts: number[] = [];
    const mockProvider = new MockLLMProvider({
      id: "h2-mock",
      customHandler: (input) => {
        observedCounts.push(input.messages.length);
        return {
          content: "Final Answer: fresh attempt",
          provider: "h2-mock",
          model: "test-model-h2",
          usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
          latencyMs: 1,
        };
      },
    });
    const reg = new ProviderRegistry();
    reg.register(mockProvider);
    const router = new LLMRouter(reg, { primaryProvider: "h2-mock", enableFallback: false });
    const runtime = new AgentRuntime(
      new ToolRegistry(),
      new ToolExecutor(),
      router,
      new MemorySaver()
    );

    const inputCtx: ChatMessage[] = [
      { role: "system", content: "SYS" },
      { role: "user", content: "retry me" },
    ];

    await runtime.run({
      userId: "user-1",
      sessionId: "sess-1",
      clientTurnId: "same-turn-id",
      message: "retry me",
      contextMessages: inputCtx,
    });
    await runtime.run({
      userId: "user-1",
      sessionId: "sess-1",
      clientTurnId: "same-turn-id",
      message: "retry me",
      contextMessages: inputCtx,
    });

    expect(observedCounts).toEqual([2, 2]);
  });

  it("M-6: counts total tool executions (not distinct names) and detects non-adjacent loops", async () => {
    let callIdx = 0;
    const mockProvider = new MockLLMProvider({
      id: "m6-mock",
      customHandler: (input) => {
        callIdx++;
        if (callIdx === 1) {
          return {
            content: 'Action: calculate\nAction Input: {"expression":"1 + 1"}',
            provider: "m6-mock",
            model: "m6",
            usage: {},
            latencyMs: 1,
          };
        }
        if (callIdx === 2) {
          return {
            content: 'Action: calculate\nAction Input: {"expression":"2 + 2"}',
            provider: "m6-mock",
            model: "m6",
            usage: {},
            latencyMs: 1,
          };
        }
        if (callIdx === 3) {
          // Non-adjacent repeat of step 1 (1 + 1)
          return {
            content: 'Action: calculate\nAction Input: {"expression":"1 + 1"}',
            provider: "m6-mock",
            model: "m6",
            usage: {},
            latencyMs: 1,
          };
        }
        const lastMsg = input.messages[input.messages.length - 1]?.content || "";
        return {
          content: `Final Answer: ${lastMsg}`,
          provider: "m6-mock",
          model: "m6",
          usage: {},
          latencyMs: 1,
        };
      },
    });
    const reg = new ProviderRegistry();
    reg.register(mockProvider);
    const router = new LLMRouter(reg, { primaryProvider: "m6-mock", enableFallback: false });
    const runtime = new AgentRuntime(new ToolRegistry(), new ToolExecutor(), router);

    const res = await runtime.run({
      userId: "", // calculate has no user_id audit requirement when unauthenticated? wait: calculate requiresAuth !== false -> let's pass userId
      sessionId: "sess-m6",
      message: "calc",
      contextMessages: [{ role: "user", content: "calc" }],
      config: { maxSteps: 5, maxToolExecutions: 3, enableLoopDetection: true },
    });

    // Should have detected the non-adjacent repeat of 1 + 1 and returned guardrail message
    expect(res.content).toContain("System Guardrail");
  });

  it("M-7 & L-2: emits native tool_calls + role=tool messages and tracks actual provider/model", async () => {
    let secondCallMessages: ChatMessage[] = [];
    const mockProvider = new MockLLMProvider({
      id: "native-provider",
      customHandler: (input, attempt) => {
        if (attempt === 1) {
          return {
            content: "",
            provider: "native-provider",
            model: "gpt-4o-test",
            usage: { inputTokens: 12, outputTokens: 8, totalTokens: 20 },
            latencyMs: 1,
            toolCalls: [
              {
                id: "call_abc_123",
                type: "function",
                function: { name: "calculate", arguments: '{"expression":"6 * 7"}' },
              },
            ],
          };
        }
        secondCallMessages = input.messages;
        return {
          content: "Final Answer: 42",
          provider: "native-provider",
          model: "gpt-4o-test",
          usage: { inputTokens: 20, outputTokens: 5, totalTokens: 25 },
          latencyMs: 1,
        };
      },
    });
    const reg = new ProviderRegistry();
    reg.register(mockProvider);
    const router = new LLMRouter(reg, {
      primaryProvider: "native-provider",
      enableFallback: false,
    });

    const toolReg = new ToolRegistry();
    // Mark calculate requiresAuth: false for DB-free unit test
    const calc = toolReg.get("calculate")!;
    calc.requiresAuth = false;
    const executor = new ToolExecutor({ registry: toolReg });

    const runtime = new AgentRuntime(toolReg, executor, router);
    const events: string[] = [];
    const res = await runtime.run({
      userId: "",
      sessionId: "sess-m7",
      message: "What is 6*7?",
      contextMessages: [{ role: "user", content: "What is 6*7?" }],
      onEvent: (ev) => events.push(ev.type),
    });

    expect(res.content).toBe("42");
    expect(res.provider).toBe("native-provider");
    expect(res.model).toBe("gpt-4o-test");
    expect(res.trace?.traceId).toMatch(/^[a-f0-9]{32}$/);
    expect(res.trace?.spans.some((s) => s.name === "langgraph.node.agent_decision")).toBe(true);
    expect(res.trace?.spans.some((s) => s.name === "langgraph.node.invoke_tools")).toBe(true);
    expect(events).toContain("tool");
    expect(
      estimateTokenCostUsd("gpt-4o-mini", { inputTokens: 1000, outputTokens: 500 })
    ).toBeCloseTo(0.00045, 6);

    const assistantToolCallMsg = secondCallMessages.find(
      (m) => m.role === "assistant" && m.tool_calls
    );
    const toolRoleMsg = secondCallMessages.find((m) => m.role === "tool");
    expect(assistantToolCallMsg?.tool_calls?.[0]?.id).toBe("call_abc_123");
    expect(toolRoleMsg?.tool_call_id).toBe("call_abc_123");
    expect(toolRoleMsg?.name).toBe("calculate");
    expect(toolRoleMsg?.content).toContain("42");
  });

  it("L-1: safe recursive-descent arithmetic parser handles precedence and rejects non-finite results", () => {
    expect(evaluateArithmeticExpression("2 + 3 * 4")).toBe(14);
    expect(evaluateArithmeticExpression("(100 - 20) / 4")).toBe(20);
    expect(evaluateArithmeticExpression("2 ^ 3 ^ 2")).toBe(512);
    expect(evaluateArithmeticExpression("-5 + +12")).toBe(7);
    expect(() => evaluateArithmeticExpression("1 / 0")).toThrow(/Division by zero/);
    expect(() => evaluateArithmeticExpression("process.exit(1)")).toThrow();
  });

  it("H-3: extractDurableFacts uses whole-word matching and avoids substring key collisions", () => {
    const feedbackFacts = extractDurableFacts("I prefer feedback in bullet points");
    expect(feedbackFacts.some((f) => f.key === "pref_database")).toBe(false);

    const reactiveFacts = extractDurableFacts("I prefer reactive streams for telemetry");
    expect(reactiveFacts.some((f) => f.key === "pref_framework")).toBe(false);

    const dbFacts = extractDurableFacts("I prefer PostgreSQL for production databases");
    expect(dbFacts.some((f) => f.key === "pref_database")).toBe(true);
    expect(dbFacts[0].confidence).toBeGreaterThanOrEqual(0.7);
  });

  it("H-4: enforceTokenBudget throws ApiError (400) and compactMessagesForModelBudget truncates old observations", () => {
    expect(() =>
      enforceTokenBudget("SYS", [], [], [], "A".repeat(8000), {
        maxContextTokens: 500,
        reservedOutputTokens: 100,
        safetyMarginTokens: 50,
      })
    ).toThrow(ApiError);

    const msgs: ChatMessage[] = [
      { role: "system", content: "System" },
      { role: "user", content: "Search mail" },
      {
        role: "tool",
        tool_call_id: "1",
        name: "gmail_search_emails",
        content: "Observation payload token budget test entry. ".repeat(150),
      },
      { role: "user", content: "Latest follow up" },
      { role: "tool", tool_call_id: "2", name: "gmail_get_email", content: "Recent body" },
    ];
    const compacted = compactMessagesForModelBudget(msgs, 100, {
      maxContextTokens: 800,
      reservedOutputTokens: 100,
      safetyMarginTokens: 50,
    });
    expect(compacted[2].content.length).toBeLessThan(400);
    expect(compacted[compacted.length - 1].content).toBe("Recent body");
  });

  it("OpenAI/Gemini compat: omits name on role=tool messages and preserves tool_call extra_content", async () => {
    const decision = parseAgentDecision({
      content: "",
      provider: "openai",
      model: "gemini-2.5-flash",
      usage: {},
      latencyMs: 1,
      toolCalls: [
        {
          id: "call_gemini_1",
          type: "function",
          function: { name: "retrieve_memories", arguments: '{"query":"stack"}' },
          extra_content: { google: { thought_signature: "sig-xyz-123" } },
        },
      ],
    });
    expect(decision.toolCalls?.[0]?.extra_content).toEqual({
      google: { thought_signature: "sig-xyz-123" },
    });

    const originalFetch = globalThis.fetch;
    let capturedBody: { messages?: Array<Record<string, unknown>> } = {};
    globalThis.fetch = vi.fn().mockImplementation(async (_url, init) => {
      capturedBody = JSON.parse(String(init?.body || "{}"));
      return new Response(
        JSON.stringify({
          id: "resp-1",
          choices: [{ message: { role: "assistant", content: "You use PostgreSQL." } }],
          usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    });

    try {
      const provider = new OpenAICompatibleProvider({
        apiKey: "test-key",
        baseUrl: "https://example.invalid/v1",
        defaultModel: "gemini-2.5-flash",
      });

      const res = await provider.generate({
        messages: [
          { role: "user", content: "What stack do I use?" },
          {
            role: "assistant",
            content: "",
            tool_calls: [
              {
                id: "call_gemini_1",
                type: "function",
                function: {
                  name: "retrieve_memories",
                  arguments: decision.toolCalls![0].rawArguments!,
                },
                extra_content: decision.toolCalls![0].extra_content,
              },
            ],
          },
          {
            role: "tool",
            tool_call_id: "call_gemini_1",
            name: "retrieve_memories",
            content: '{"memories":["PostgreSQL"]}',
          },
        ],
      });

      expect(res.content).toBe("You use PostgreSQL.");
      const toolMsg = capturedBody.messages?.find((m) => m.role === "tool");
      expect(toolMsg).toBeDefined();
      expect(toolMsg).not.toHaveProperty("name");
      expect(toolMsg?.tool_call_id).toBe("call_gemini_1");

      const assistantMsg = capturedBody.messages?.find((m) => m.role === "assistant");
      const sentCalls = assistantMsg?.tool_calls as Array<Record<string, unknown>>;
      expect(sentCalls?.[0]?.extra_content).toEqual({
        google: { thought_signature: "sig-xyz-123" },
      });
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("M-7: returns final answer directly without extra synthesis call when solved on maxSteps", async () => {
    let llmCalls = 0;
    const reg = new ProviderRegistry();
    reg.register(
      new MockLLMProvider({
        id: "mock",
        customHandler: () => {
          llmCalls++;
          return {
            content:
              llmCalls === 1
                ? "Final Answer: The answer is 42."
                : "Final Answer: SYNTHESIZED AGAIN",
            provider: "mock",
            model: "m",
            usage: { inputTokens: 4, outputTokens: 4, totalTokens: 8 },
            latencyMs: 1,
          };
        },
      })
    );

    const router = new LLMRouter(reg, { primaryProvider: "mock", enableFallback: false });
    const runtime = new AgentRuntime(new ToolRegistry(), new ToolExecutor(), router);

    const res = await runtime.run({
      userId: "u-1",
      sessionId: "s-1",
      message: "What is the answer?",
      contextMessages: [
        { role: "system", content: "SYS" },
        { role: "user", content: "What is the answer?" },
      ],
      config: { maxSteps: 1 },
    });

    expect(llmCalls).toBe(1);
    expect(res.finishReason).toBe("stop");
    expect(res.content).toBe("The answer is 42.");
  });
});
