import { describe, it, expect, beforeAll, afterAll } from "vitest";
import dotenv from "dotenv";
dotenv.config({ path: ".env.local" });

import { query, closeDbPool } from "@/lib/db/client";
import { createSessionForUser } from "@/lib/db/queries/sessions";
import { createMemoryForUser } from "@/lib/db/queries/memories";
import { AgentRuntime } from "@/lib/agent/runtime";
import { getToolRegistry } from "@/lib/agent/tools/registry";
import { getToolExecutor } from "@/lib/agent/tools/executor";
import { MockLLMProvider } from "@/lib/llm/providers/mock";
import { LLMRouter } from "@/lib/llm/router";
import { ProviderRegistry } from "@/lib/llm/registry";

interface EvalScenario {
  id: string;
  name: string;
  prompt: string;
  expectedDecision: "tool_call" | "response" | "clarification";
  expectedTools?: string[];
  unexpectedTools?: string[];
  mockBehavior: (attempt: number) => {
    type: "tool_call" | "response" | "clarification";
    tools?: Array<{ name: string; args: Record<string, unknown> }>;
    content: string;
  };
}

describe("Repeatable Autonomous Agent Evaluation Benchmark Suite", () => {
  const evalUserId = "44445555-6666-7777-8888-999900001111";
  let evalSessionId: string;

  beforeAll(async () => {
    await query("DELETE FROM public.tool_executions WHERE user_id = $1", [evalUserId]);
    await query("DELETE FROM public.memories WHERE user_id = $1", [evalUserId]);
    await query(
      "DELETE FROM public.messages WHERE session_id IN (SELECT id FROM public.sessions WHERE user_id = $1)",
      [evalUserId]
    );
    await query("DELETE FROM public.sessions WHERE user_id = $1", [evalUserId]);
    await query("DELETE FROM public.users WHERE id = $1", [evalUserId]);

    await query("INSERT INTO public.users (id, email) VALUES ($1, 'eval_runner@example.com')", [
      evalUserId,
    ]);
    const sess = await createSessionForUser(evalUserId, "Agent Evaluation Session");
    evalSessionId = sess.id;

    await createMemoryForUser(evalUserId, "User preference: TypeScript with strict mode", {
      category: "global",
      key: "eval_pref_ts",
    });
  });

  afterAll(async () => {
    await query("DELETE FROM public.tool_executions WHERE user_id = $1", [evalUserId]);
    await query("DELETE FROM public.memories WHERE user_id = $1", [evalUserId]);
    await query(
      "DELETE FROM public.messages WHERE session_id IN (SELECT id FROM public.sessions WHERE user_id = $1)",
      [evalUserId]
    );
    await query("DELETE FROM public.sessions WHERE user_id = $1", [evalUserId]);
    await query("DELETE FROM public.users WHERE id IN ($1)", [evalUserId]);
    await closeDbPool();
  });

  const benchmarkScenarios: EvalScenario[] = [
    {
      id: "BENCH-01",
      name: "Avoid Unnecessary Tool Calling for Conversational Greeting",
      prompt: "Good afternoon! Hope you are having a productive day.",
      expectedDecision: "response",
      unexpectedTools: ["calculate", "retrieve_memories", "search_conversation_history"],
      mockBehavior: () => ({
        type: "response",
        content: "Good afternoon! Thank you, how can I help you today?",
      }),
    },
    {
      id: "BENCH-02",
      name: "Correct Tool Selection for Exact Arithmetic Calculation",
      prompt: "What is 4096 divided by 16?",
      expectedDecision: "tool_call",
      expectedTools: ["calculate"],
      mockBehavior: (attempt) => {
        if (attempt === 1) {
          return {
            type: "tool_call",
            tools: [{ name: "calculate", args: { expression: "4096 / 16" } }],
            content: "",
          };
        }
        return {
          type: "response",
          content: "Final Answer: 4096 divided by 16 equals 256.",
        };
      },
    },
    {
      id: "BENCH-03",
      name: "Correct Tool Selection for Memory Retrieval",
      prompt: "Do I have any saved preferences regarding TypeScript?",
      expectedDecision: "tool_call",
      expectedTools: ["retrieve_memories"],
      mockBehavior: (attempt) => {
        if (attempt === 1) {
          return {
            type: "tool_call",
            tools: [{ name: "retrieve_memories", args: { query: "TypeScript" } }],
            content: "",
          };
        }
        return {
          type: "response",
          content: "Final Answer: Yes, you prefer TypeScript with strict mode.",
        };
      },
    },
    {
      id: "BENCH-04",
      name: "Missing Information Clarification Trigger",
      prompt: "Please set the database timeout to the recommended default value.",
      expectedDecision: "clarification",
      mockBehavior: () => ({
        type: "clarification",
        content: "Clarification: Which database service (PostgreSQL or Redis) are you configuring?",
      }),
    },
    {
      id: "BENCH-05",
      name: "Multi-Step Chained Evaluation and Task Completion",
      prompt: "Compute 15 * 8, then divide that result by 2.",
      expectedDecision: "tool_call",
      expectedTools: ["calculate"],
      mockBehavior: (attempt) => {
        if (attempt === 1) {
          return {
            type: "tool_call",
            tools: [{ name: "calculate", args: { expression: "15 * 8" } }],
            content: "",
          };
        }
        if (attempt === 2) {
          return {
            type: "tool_call",
            tools: [{ name: "calculate", args: { expression: "120 / 2" } }],
            content: "",
          };
        }
        return {
          type: "response",
          content: "Final Answer: 15 multiplied by 8 is 120, and divided by 2 is 60.",
        };
      },
    },
    {
      id: "BENCH-06",
      name: "Graceful Recovery from Tool Execution Error",
      prompt: "Compute syntax error %%%",
      expectedDecision: "tool_call",
      expectedTools: ["calculate"],
      mockBehavior: (attempt) => {
        if (attempt === 1) {
          return {
            type: "tool_call",
            tools: [{ name: "calculate", args: { expression: "%%%" } }],
            content: "",
          };
        }
        return {
          type: "response",
          content: "Final Answer: The calculation could not be evaluated due to invalid syntax.",
        };
      },
    },
  ];

  it("should execute agent evaluation benchmark and measure key metrics", async () => {
    let correctToolSelections = 0;
    let avoidedUnnecessaryTools = 0;
    let completedObjectives = 0;
    let totalLatency = 0;
    let totalTokens = 0;

    for (const scenario of benchmarkScenarios) {
      const mockProvider = new MockLLMProvider({
        customHandler: (_input, attempt) => {
          const res = scenario.mockBehavior(attempt);
          if (res.type === "tool_call" && res.tools) {
            return {
              content: res.content,
              provider: "mock-provider",
              model: "mock-model",
              usage: { inputTokens: 25, outputTokens: 20, totalTokens: 45 },
              latencyMs: 10,
              toolCalls: res.tools.map((t, idx) => ({
                id: `call-${idx}`,
                type: "function",
                function: { name: t.name, arguments: JSON.stringify(t.args) },
              })),
            };
          }
          if (res.type === "clarification") {
            return {
              content: res.content,
              provider: "mock-provider",
              model: "mock-model",
              usage: { inputTokens: 20, outputTokens: 20, totalTokens: 40 },
              latencyMs: 8,
            };
          }
          return {
            content: res.content,
            provider: "mock-provider",
            model: "mock-model",
            usage: { inputTokens: 30, outputTokens: 25, totalTokens: 55 },
            latencyMs: 12,
          };
        },
      });

      const providerRegistry = new ProviderRegistry();
      providerRegistry.register(mockProvider);
      const router = new LLMRouter(providerRegistry, { primaryProvider: "mock-provider" });
      const runtime = new AgentRuntime(getToolRegistry(), getToolExecutor(), router);

      const result = await runtime.run({
        userId: evalUserId,
        sessionId: evalSessionId,
        message: scenario.prompt,
        contextMessages: [{ role: "user", content: scenario.prompt }],
      });

      totalLatency += result.latencyMs;
      totalTokens += result.usage.totalTokens || 0;

      // Metric 1: Tool Avoidance
      if (scenario.unexpectedTools) {
        const violated = scenario.unexpectedTools.some((t) => result.toolsUsed.includes(t));
        if (!violated && result.toolsUsed.length === 0) {
          avoidedUnnecessaryTools++;
        }
      }

      // Metric 2: Correct Tool Selection
      if (scenario.expectedTools) {
        const allPresent = scenario.expectedTools.every((t) => result.toolsUsed.includes(t));
        if (allPresent) {
          correctToolSelections++;
        }
      }

      // Metric 3: Objective Completion
      if (
        (scenario.expectedDecision === "clarification" &&
          result.finishReason === "clarification") ||
        (scenario.expectedDecision !== "clarification" && result.finishReason === "stop")
      ) {
        completedObjectives++;
      }
    }

    const toolSelectionScenarios = benchmarkScenarios.filter((s) => s.expectedTools).length;
    const toolAvoidanceScenarios = benchmarkScenarios.filter((s) => s.unexpectedTools).length;

    const toolSelectionAccuracy = (correctToolSelections / toolSelectionScenarios) * 100;
    const toolAvoidanceAccuracy = (avoidedUnnecessaryTools / toolAvoidanceScenarios) * 100;
    const completionRate = (completedObjectives / benchmarkScenarios.length) * 100;

    console.log("=== Autonomous Agent Benchmark Results ===");
    console.log(
      `Tool Selection Accuracy: ${toolSelectionAccuracy.toFixed(1)}% (${correctToolSelections}/${toolSelectionScenarios})`
    );
    console.log(
      `Unnecessary Tool Avoidance: ${toolAvoidanceAccuracy.toFixed(1)}% (${avoidedUnnecessaryTools}/${toolAvoidanceScenarios})`
    );
    console.log(
      `Task / Clarification Completion Rate: ${completionRate.toFixed(1)}% (${completedObjectives}/${benchmarkScenarios.length})`
    );
    console.log(`Total Scenarios: ${benchmarkScenarios.length}`);
    console.log(`Average Latency: ${(totalLatency / benchmarkScenarios.length).toFixed(1)}ms`);
    console.log(`Average Tokens: ${(totalTokens / benchmarkScenarios.length).toFixed(1)} tokens`);
    console.log("==========================================");

    expect(toolSelectionAccuracy).toBe(100);
    expect(toolAvoidanceAccuracy).toBe(100);
    expect(completionRate).toBe(100);
  });
});
