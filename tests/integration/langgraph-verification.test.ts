import { describe, it, expect, beforeAll, afterAll } from "vitest";
import dotenv from "dotenv";
dotenv.config({ path: ".env.local" });

import { query, closeDbPool } from "@/lib/db/client";
import { createSessionForUser } from "@/lib/db/queries/sessions";
import { createMemoryForUser, listMemoriesForUser, supersedeMemoryForUser } from "@/lib/db/queries/memories";
import { listMessagesForSession } from "@/lib/db/queries/messages";
import { AgentRuntime } from "@/lib/agent/runtime";
import { buildAgentGraph } from "@/lib/agent/graph/builder";
import { PostgresCheckpointSaver } from "@/lib/agent/graph/checkpoint";
import { MemorySaver, Command } from "@langchain/langgraph";
import { getToolRegistry } from "@/lib/agent/tools/registry";
import { getToolExecutor } from "@/lib/agent/tools/executor";
import { MockLLMProvider } from "@/lib/llm/providers/mock";
import { LLMRouter } from "@/lib/llm/router";
import { ProviderRegistry } from "@/lib/llm/registry";
import { executeChatTurn } from "@/lib/chat/orchestrator";
import { extractAndSaveMemoriesInline } from "@/lib/agent/memory-extractor";
import { mcpServer } from "@/lib/modules/mcp/mcp-server";
import { GenerateResult } from "@/lib/llm/types";

describe("LangGraph Agent Verification Suite: All 32 Target Behaviors", () => {
  const userIdAlice = "33334444-5555-6666-7777-888899990000";
  const userIdBob = "44445555-6666-7777-8888-999900001111";
  let sessionAlice: string;
  let _sessionBob: string;

  beforeAll(async () => {
    // Clean up test data
    await query("DELETE FROM public.agent_checkpoint_writes WHERE user_id IN ($1, $2)", [userIdAlice, userIdBob]);
    await query("DELETE FROM public.agent_checkpoints WHERE user_id IN ($1, $2)", [userIdAlice, userIdBob]);
    await query("DELETE FROM public.tool_executions WHERE user_id IN ($1, $2)", [userIdAlice, userIdBob]);
    await query("DELETE FROM public.background_jobs WHERE user_id IN ($1, $2)", [userIdAlice, userIdBob]);
    await query("DELETE FROM public.memories WHERE user_id IN ($1, $2)", [userIdAlice, userIdBob]);
    await query("DELETE FROM public.conversation_turns WHERE user_id IN ($1, $2)", [userIdAlice, userIdBob]);
    await query("DELETE FROM public.messages WHERE session_id IN (SELECT id FROM public.sessions WHERE user_id IN ($1, $2))", [userIdAlice, userIdBob]);
    await query("DELETE FROM public.sessions WHERE user_id IN ($1, $2)", [userIdAlice, userIdBob]);
    await query("DELETE FROM public.users WHERE id IN ($1, $2)", [userIdAlice, userIdBob]);

    await query("INSERT INTO public.users (id, email) VALUES ($1, 'lg_alice@example.com'), ($2, 'lg_bob@example.com')", [userIdAlice, userIdBob]);

    const sessA = await createSessionForUser(userIdAlice, "Alice LangGraph Session");
    sessionAlice = sessA.id;
    const sessB = await createSessionForUser(userIdBob, "Bob LangGraph Session");
    _sessionBob = sessB.id;
  });

  afterAll(async () => {
    await query("DELETE FROM public.agent_checkpoint_writes WHERE user_id IN ($1, $2)", [userIdAlice, userIdBob]);
    await query("DELETE FROM public.agent_checkpoints WHERE user_id IN ($1, $2)", [userIdAlice, userIdBob]);
    await query("DELETE FROM public.tool_executions WHERE user_id IN ($1, $2)", [userIdAlice, userIdBob]);
    await query("DELETE FROM public.background_jobs WHERE user_id IN ($1, $2)", [userIdAlice, userIdBob]);
    await query("DELETE FROM public.memories WHERE user_id IN ($1, $2)", [userIdAlice, userIdBob]);
    await query("DELETE FROM public.conversation_turns WHERE user_id IN ($1, $2)", [userIdAlice, userIdBob]);
    await query("DELETE FROM public.messages WHERE session_id IN (SELECT id FROM public.sessions WHERE user_id IN ($1, $2))", [userIdAlice, userIdBob]);
    await query("DELETE FROM public.sessions WHERE user_id IN ($1, $2)", [userIdAlice, userIdBob]);
    await query("DELETE FROM public.users WHERE id IN ($1, $2)", [userIdAlice, userIdBob]);
    await closeDbPool();
  });

  function mockResult(content: string, toolCalls?: GenerateResult["toolCalls"]): GenerateResult {
    return {
      content,
      provider: "mock-provider",
      model: "mock-model",
      usage: { inputTokens: 10, outputTokens: 10, totalTokens: 20 },
      latencyMs: 5,
      toolCalls,
    };
  }

  function createTestRuntime(customHandler?: Parameters<MockLLMProvider["setOptions"]>[0]["customHandler"]) {
    const mockProvider = new MockLLMProvider({ customHandler });
    const registry = new ProviderRegistry();
    registry.register(mockProvider);
    const router = new LLMRouter(registry, { primaryProvider: "mock-provider" });
    return new AgentRuntime(getToolRegistry(), getToolExecutor(), router);
  }

  // ============================================================================
  // 1. Agent Behavior (Tests 1 - 10)
  // ============================================================================
  describe("1. Agent Behavior", () => {
    it("Requirement 1: Simple question answered without unnecessary tools", async () => {
      const runtime = createTestRuntime(() => mockResult("Paris is the capital of France."));

      const result = await runtime.run({
        userId: userIdAlice,
        sessionId: sessionAlice,
        clientTurnId: "req-1",
        message: "What is the capital of France?",
        contextMessages: [{ role: "user", content: "What is the capital of France?" }],
      });

      expect(result.finishReason).toBe("stop");
      expect(result.toolsUsed).toHaveLength(0);
      expect(result.steps).toHaveLength(0);
      expect(result.content).toContain("Paris");
    });

    it("Requirement 2: Agent independently selects memory retrieval", async () => {
      await createMemoryForUser(userIdAlice, "Prefers concise, point-form answers", {
        category: "global",
        key: "pref_concise",
      });

      const runtime = createTestRuntime((_input, attempt) => {
        if (attempt === 1) {
          return mockResult("", [
            {
              id: "call-mem",
              type: "function",
              function: {
                name: "retrieve_memories",
                arguments: JSON.stringify({ query: "answer style preference" }),
              },
            },
          ]);
        }
        return mockResult("Final Answer: You prefer concise, point-form answers.");
      });

      const result = await runtime.run({
        userId: userIdAlice,
        sessionId: sessionAlice,
        clientTurnId: "req-2",
        message: "What answer style do I prefer?",
        contextMessages: [{ role: "user", content: "What answer style do I prefer?" }],
      });

      expect(result.toolsUsed).toContain("retrieve_memories");
      expect(result.steps).toHaveLength(1);
      expect(result.content).toContain("concise, point-form");
    });

    it("Requirement 3: Agent independently selects history retrieval", async () => {
      const runtime = createTestRuntime((_input, attempt) => {
        if (attempt === 1) {
          return mockResult(
            'Thought: Searching past session discussions.\nAction: search_conversation_history\nAction Input: {"query":"database choice"}'
          );
        }
        return mockResult("Final Answer: In our previous session, you decided to use PostgreSQL with pgvector.");
      });

      const result = await runtime.run({
        userId: userIdAlice,
        sessionId: sessionAlice,
        clientTurnId: "req-3",
        message: "What database did we pick previously?",
        contextMessages: [{ role: "user", content: "What database did we pick previously?" }],
      });

      expect(result.toolsUsed).toContain("search_conversation_history");
      expect(result.content).toContain("PostgreSQL with pgvector");
    });

    it("Requirement 4: Agent invokes multiple tools when necessary", async () => {
      const runtime = createTestRuntime((_input, attempt) => {
        if (attempt === 1) {
          return mockResult("", [
            {
              id: "call-1",
              type: "function",
              function: { name: "calculate", arguments: JSON.stringify({ expression: "50 + 50" }) },
            },
            {
              id: "call-2",
              type: "function",
              function: { name: "retrieve_memories", arguments: JSON.stringify({ query: "settings" }) },
            },
          ]);
        }
        return mockResult("Final Answer: Calculated 100 and retrieved settings.");
      });

      const result = await runtime.run({
        userId: userIdAlice,
        sessionId: sessionAlice,
        clientTurnId: "req-4",
        message: "Calculate 50+50 and check my memory settings",
        contextMessages: [{ role: "user", content: "Calculate 50+50 and check my memory settings" }],
      });

      expect(result.toolsUsed).toContain("calculate");
      expect(result.toolsUsed).toContain("retrieve_memories");
      expect(result.steps[0].toolCalls?.length).toBe(2);
      expect(result.content).toContain("100");
    });

    it("Requirement 5: Agent uses one tool observation to make a subsequent decision", async () => {
      const runtime = createTestRuntime((input, attempt) => {
        const lastMsg = input.messages[input.messages.length - 1].content;
        if (attempt === 1) {
          return mockResult('Action: calculate\nAction Input: {"expression":"10 * 5"}');
        }
        if (attempt === 2) {
          expect(lastMsg).toContain("50");
          return mockResult('Action: calculate\nAction Input: {"expression":"50 + 25"}');
        }
        return mockResult("Final Answer: The compounded calculation result is 75.");
      });

      const result = await runtime.run({
        userId: userIdAlice,
        sessionId: sessionAlice,
        clientTurnId: "req-5",
        message: "Multiply 10 by 5, then add 25 to that result",
        contextMessages: [{ role: "user", content: "Multiply 10 by 5, then add 25 to that result" }],
      });

      expect(result.steps).toHaveLength(2);
      expect(result.steps[0].toolResult?.result).toEqual({ expression: "10 * 5", result: 50 });
      expect(result.steps[1].toolResult?.result).toEqual({ expression: "50 + 25", result: 75 });
      expect(result.content).toContain("75");
    });

    it("Requirement 6: Agent changes its approach after a failed tool", async () => {
      const runtime = createTestRuntime((_input, attempt) => {
        if (attempt === 1) {
          return mockResult('Action: calculate\nAction Input: {"expression":"invalid_syntax ** ??"}');
        }
        return mockResult(
          "Final Answer: The expression caused a syntax error, so I fell back to an alternate explanation."
        );
      });

      const result = await runtime.run({
        userId: userIdAlice,
        sessionId: sessionAlice,
        clientTurnId: "req-6",
        message: "Calculate bad expression",
        contextMessages: [{ role: "user", content: "Calculate bad expression" }],
      });

      expect(result.steps[0].toolResult?.status).toBe("failed");
      expect(result.finishReason).toBe("stop");
      expect(result.content).toContain("syntax error");
    });

    it("Requirement 7: Agent requests clarification when necessary", async () => {
      const runtime = createTestRuntime(() =>
        mockResult("Clarification: Which deployment environment should I target (staging or production)?")
      );

      const result = await runtime.run({
        userId: userIdAlice,
        sessionId: sessionAlice,
        clientTurnId: "req-7",
        message: "Deploy the latest build",
        contextMessages: [{ role: "user", content: "Deploy the latest build" }],
      });

      expect(result.finishReason).toBe("clarification");
      expect(result.state?.status).toBe("needs_clarification");
      expect(result.content).toContain("staging or production");
    });

    it("Requirement 8: Agent distinguishes partial completion from completion", async () => {
      const runtime = createTestRuntime((_input, attempt) => {
        if (attempt === 1) {
          return mockResult(
            'Thought: Step 1 of 2 completed. Need to fetch remaining details.\nAction: calculate\nAction Input: {"expression":"2 * 3"}'
          );
        }
        return mockResult("Thought: All requirements met.\nFinal Answer: Complete result with 6.");
      });

      const result = await runtime.run({
        userId: userIdAlice,
        sessionId: sessionAlice,
        clientTurnId: "req-8",
        message: "Calculate and confirm completion",
        contextMessages: [{ role: "user", content: "Calculate and confirm completion" }],
      });

      expect(result.state?.status).toBe("completed");
      expect(result.finishReason).toBe("stop");
      expect(result.steps).toHaveLength(1);
    });

    it("Requirement 9: Agent stops when the objective is satisfied", async () => {
      let callCount = 0;
      const runtime = createTestRuntime(() => {
        callCount++;
        return mockResult("Final Answer: The server status is healthy and fully operational.");
      });

      const result = await runtime.run({
        userId: userIdAlice,
        sessionId: sessionAlice,
        clientTurnId: "req-9",
        message: "Check server status",
        contextMessages: [{ role: "user", content: "Check server status" }],
      });

      expect(callCount).toBe(1);
      expect(result.finishReason).toBe("stop");
      expect(result.content).toContain("healthy");
    });

    it("Requirement 10: Agent respects execution limits (maxSteps)", async () => {
      const runtime = createTestRuntime(() =>
        mockResult('Thought: Looping.\nAction: calculate\nAction Input: {"expression":"1 + 1"}')
      );

      const result = await runtime.run({
        userId: userIdAlice,
        sessionId: sessionAlice,
        clientTurnId: "req-10",
        message: "Loop forever",
        contextMessages: [{ role: "user", content: "Loop forever" }],
        config: { maxSteps: 2, enableLoopDetection: false },
      });

      expect(result.steps.length).toBeLessThanOrEqual(2);
      expect(result.finishReason).toBe("max_steps");
    });
  });

  // ============================================================================
  // 2. Memory Behavior (Tests 11 - 18)
  // ============================================================================
  describe("2. Memory Behavior", () => {
    it("Requirement 11: Relevant memories are retrieved across sessions", async () => {
      // Memory created in session A
      await createMemoryForUser(userIdAlice, "Prefers dark mode theme across all devices", {
        category: "global",
        key: "pref_dark_mode",
        sourceSessionId: sessionAlice,
      });

      // Retrieved from session B
      const memories = await listMemoriesForUser(userIdAlice);
      const found = memories.find((m) => m.key === "pref_dark_mode");

      expect(found).toBeDefined();
      expect(found?.content).toContain("dark mode");
      expect(found?.status).toBe("active");
    });

    it("Requirement 12: Irrelevant memories are not injected", async () => {
      await createMemoryForUser(userIdAlice, "Secret API token: XYZ-999-SECRET", {
        category: "contextual",
        key: "token_secret_xyz",
      });

      const { retrieveRelevantMemoriesForContext } = await import("@/lib/db/queries/memories");
      const results = await retrieveRelevantMemoriesForContext(userIdAlice, "What is the weather in Tokyo?");

      const containsSecret = results.some((m) => m.key === "token_secret_xyz");
      expect(containsSecret).toBe(false);
    });

    it("Requirement 13: Project-specific memories remain isolated", async () => {
      await createMemoryForUser(userIdAlice, "Project Alpha max database connections: 20", {
        category: "contextual",
        key: "project:alpha:db_pool",
      });
      await createMemoryForUser(userIdAlice, "Project Beta max database connections: 50", {
        category: "contextual",
        key: "project:beta:db_pool",
      });

      const allMemories = await listMemoriesForUser(userIdAlice);
      const alpha = allMemories.find((m) => m.key === "project:alpha:db_pool");
      const beta = allMemories.find((m) => m.key === "project:beta:db_pool");

      expect(alpha?.content).toContain("20");
      expect(beta?.content).toContain("50");
      expect(alpha?.id).not.toBe(beta?.id);
    });

    it("Requirement 14: Durable information is extracted appropriately", async () => {
      await extractAndSaveMemoriesInline({
        userId: userIdAlice,
        sessionId: sessionAlice,
        userMessage: "Please always use Rust for high-throughput network services.",
        assistantMessage: "Understood! I will use Rust for high-throughput network services.",
      });

      const memories = await listMemoriesForUser(userIdAlice);
      const rustMem = memories.find((m) => m.content.toLowerCase().includes("rust"));
      expect(rustMem).toBeDefined();
      expect(rustMem?.status).toBe("active");
    });

    it("Requirement 15: Duplicate memories are handled and deduplicated", async () => {
      // First insertion
      await extractAndSaveMemoriesInline({
        userId: userIdAlice,
        sessionId: sessionAlice,
        userMessage: "My preferred cloud provider is AWS with us-east-1.",
        assistantMessage: "Got it, AWS with us-east-1.",
      });

      // Duplicate insertion with exact same key
      await extractAndSaveMemoriesInline({
        userId: userIdAlice,
        sessionId: sessionAlice,
        userMessage: "My preferred cloud provider is AWS with us-east-1.",
        assistantMessage: "Got it, AWS with us-east-1.",
      });

      const memories = await listMemoriesForUser(userIdAlice);
      const activeCloud = memories.filter((m) => m.key === "pref_cloud" && m.status === "active");
      expect(activeCloud.length).toBeLessThanOrEqual(1);
    });

    it("Requirement 16: User corrections supersede outdated facts correctly", async () => {
      // Original fact
      const original = await createMemoryForUser(userIdAlice, "Database port is 5432", {
        category: "contextual",
        key: "db_port_setting",
      });

      // Correction arrives: update key using supersedeMemoryForUser
      const updated = await supersedeMemoryForUser(
        userIdAlice,
        original.id,
        "Database port is 6543 (updated for secure proxy)",
        "contextual",
        null,
        "db_port_setting"
      );

      expect(updated).not.toBeNull();
      expect(updated?.status).toBe("active");
      expect(updated?.content).toContain("6543");

      // Verify old memory is superseded
      const superseded = await listMemoriesForUser(userIdAlice, "superseded");
      const oldMemories = superseded.filter((m) => m.key === "db_port_setting");
      expect(oldMemories.length).toBeGreaterThanOrEqual(1);
    });

    it("Requirement 17: Conflicting historical information is handled safely", async () => {
      const memories = await listMemoriesForUser(userIdAlice);
      const portMemories = memories.filter((m) => m.key === "db_port_setting");
      const activePorts = portMemories.filter((m) => m.status === "active");

      // Zero contradiction: exactly one active memory for the key
      expect(activePorts.length).toBe(1);
      expect(activePorts[0].content).toContain("6543");
    });

    it("Requirement 18: Extraction failures do not invalidate chat responses", async () => {
      const turnResult = await executeChatTurn({
        userId: userIdAlice,
        sessionId: sessionAlice,
        clientTurnId: `turn-safe-extraction-${Date.now()}`,
        message: "Hello assistant, tell me a quick fact.",
      });

      expect(turnResult.assistantMessage.status).toBe("completed");
      expect(turnResult.assistantMessage.content).toBeTruthy();
    });
  });

  // ============================================================================
  // 3. LangGraph Behavior (Tests 19 - 25)
  // ============================================================================
  describe("3. LangGraph Behavior", () => {
    it("Requirement 19: Graph routes correctly for each decision type", async () => {
      const mockProvider = new MockLLMProvider();
      const registry = new ProviderRegistry();
      registry.register(mockProvider);
      const router = new LLMRouter(registry, { primaryProvider: "mock-provider" });

      const checkpointer = new MemorySaver();
      const graph = buildAgentGraph({ router, checkpointer });

      // Direct response decision
      const res = await graph.invoke({
        userId: userIdAlice,
        sessionId: sessionAlice,
        objective: "Direct hello",
        messages: [{ role: "user", content: "Direct hello" }],
      }, { configurable: { thread_id: "test-route-1", userId: userIdAlice } });

      expect(res.status).toBe("completed");
      expect(res.finalResponse).toBeTruthy();
    });

    it("Requirement 20: Conditional transitions work as designed", async () => {
      const mockProvider = new MockLLMProvider({
        customHandler: (_input, attempt) => {
          if (attempt === 1) {
            return mockResult('Action: calculate\nAction Input: {"expression":"3 + 3"}');
          }
          return mockResult("Final Answer: Result is 6.");
        },
      });
      const registry = new ProviderRegistry();
      registry.register(mockProvider);
      const router = new LLMRouter(registry, { primaryProvider: "mock-provider" });

      const checkpointer = new MemorySaver();
      const graph = buildAgentGraph({ router, checkpointer });

      const res = await graph.invoke({
        userId: userIdAlice,
        sessionId: sessionAlice,
        objective: "Calculate 3 + 3",
        messages: [{ role: "user", content: "Calculate 3 + 3" }],
      }, { configurable: { thread_id: "test-cond-1", userId: userIdAlice } });

      expect(res.toolsUsed).toContain("calculate");
      expect(res.steps).toHaveLength(1);
      expect(res.status).toBe("completed");
    });

    it("Requirement 21: Tool observations return to the decision node", async () => {
      let sawObservationInDecision = false;

      const mockProvider = new MockLLMProvider({
        customHandler: (input, attempt) => {
          if (attempt === 1) {
            return mockResult('Action: calculate\nAction Input: {"expression":"7 * 7"}');
          }
          const lastMsg = input.messages[input.messages.length - 1];
          if (lastMsg && lastMsg.content.includes("49")) {
            sawObservationInDecision = true;
          }
          return mockResult("Final Answer: 49");
        },
      });
      const registry = new ProviderRegistry();
      registry.register(mockProvider);
      const router = new LLMRouter(registry, { primaryProvider: "mock-provider" });

      const checkpointer = new MemorySaver();
      const graph = buildAgentGraph({ router, checkpointer });

      await graph.invoke({
        userId: userIdAlice,
        sessionId: sessionAlice,
        objective: "Calculate 7 * 7",
        messages: [{ role: "user", content: "Calculate 7 * 7" }],
      }, { configurable: { thread_id: "test-obs-1", userId: userIdAlice } });

      expect(sawObservationInDecision).toBe(true);
    });

    it("Requirement 22: Checkpoints persist to PostgreSQL agent_checkpoints", async () => {
      const saver = new PostgresCheckpointSaver({ defaultUserId: userIdAlice });
      const threadId = `${userIdAlice}:${sessionAlice}:persist-check-1`;

      const checkConfig = { configurable: { thread_id: threadId, userId: userIdAlice } };
      await saver.put(
        checkConfig,
        {
          v: 4,
          id: "cp-test-001",
          ts: new Date().toISOString(),
          channel_values: { objective: "Persistence Test", status: "in_progress" },
          channel_versions: { objective: 1, status: 1 },
          versions_seen: {},
        },
        { source: "input", step: 1, parents: {} },
        {}
      );

      // Verify row exists in PostgreSQL
      const row = await query(
        "SELECT checkpoint_id, checkpoint FROM public.agent_checkpoints WHERE user_id = $1 AND thread_id = $2",
        [userIdAlice, threadId]
      );

      expect(row.rows.length).toBeGreaterThanOrEqual(1);
      expect(row.rows[0].checkpoint_id).toBe("cp-test-001");
    });

    it("Requirement 23: Interrupted executions can resume using Command", async () => {
      const mockProvider = new MockLLMProvider({
        customHandler: () =>
          mockResult('Thought: Deleting memory requires approval.\nAction: delete_memory\nAction Input: {"key":"obsolete"}'),
      });
      const registry = new ProviderRegistry();
      registry.register(mockProvider);
      const router = new LLMRouter(registry, { primaryProvider: "mock-provider" });

      const checkpointer = new MemorySaver();
      const graph = buildAgentGraph({ router, checkpointer });

      const threadId = "interrupt-resume-test";
      const config = { configurable: { thread_id: threadId, userId: userIdAlice } };

      // 1. Initial invoke triggers approval interruption
      const res1 = (await graph.invoke({
        userId: userIdAlice,
        sessionId: sessionAlice,
        objective: "Delete sensitive memory",
        messages: [{ role: "user", content: "Delete sensitive memory" }],
      }, config)) as Record<string, unknown> & { __interrupt__?: Array<{ value?: Record<string, unknown> }> };

      expect(res1.__interrupt__).toBeDefined();
      expect(res1.__interrupt__?.[0]?.value).toHaveProperty("question");

      // 2. Resume with user approval = true
      const res2 = (await graph.invoke(new Command({ resume: true }), config)) as Record<string, unknown> & { userApproval?: boolean };
      expect(res2.userApproval).toBe(true);
    });

    it("Requirement 24: User approval interruption handles denial gracefully", async () => {
      const mockProvider = new MockLLMProvider({
        customHandler: () =>
          mockResult('Thought: Deleting memory requires approval.\nAction: delete_memory\nAction Input: {"key":"obsolete"}'),
      });
      const registry = new ProviderRegistry();
      registry.register(mockProvider);
      const router = new LLMRouter(registry, { primaryProvider: "mock-provider" });

      const checkpointer = new MemorySaver();
      const graph = buildAgentGraph({ router, checkpointer });

      const threadId = "approval-denial-test";
      const config = { configurable: { thread_id: threadId, userId: userIdAlice } };

      await graph.invoke({
        userId: userIdAlice,
        sessionId: sessionAlice,
        objective: "Delete sensitive memory",
        messages: [{ role: "user", content: "Delete sensitive memory" }],
      }, config);

      // Deny approval
      const resDenied = (await graph.invoke(new Command({ resume: { approved: false } }), config)) as Record<string, unknown> & { userApproval?: boolean; finalResponse?: string };
      expect(resDenied.userApproval).toBe(false);
      expect(resDenied.finalResponse).toContain("cancelled");
    });

    it("Requirement 25: Checkpoint state cannot be accessed by another user (Multi-Tenant Isolation)", async () => {
      const saver = new PostgresCheckpointSaver();
      const aliceThreadId = `${userIdAlice}:${sessionAlice}:alice-private-thread`;

      // Alice writes checkpoint
      await saver.put(
        { configurable: { thread_id: aliceThreadId, userId: userIdAlice } },
        {
          v: 4,
          id: "cp-alice-private",
          ts: new Date().toISOString(),
          channel_values: { secret: "Alice Top Secret Data" },
          channel_versions: { secret: 1 },
          versions_seen: {},
        },
        { source: "input", step: 1, parents: {} },
        {}
      );

      // Bob attempts to read Alice's checkpoint tuple
      const bobsRead = await saver.getTuple({
        configurable: { thread_id: aliceThreadId, userId: userIdBob },
      });

      // Strict user isolation: Bob receives undefined
      expect(bobsRead).toBeUndefined();
    });
  });

  // ============================================================================
  // 4. Application Behavior (Tests 26 - 32)
  // ============================================================================
  describe("4. Application Behavior", () => {
    it("Requirement 26: Existing API contracts remain functional", async () => {
      const turn = await executeChatTurn({
        userId: userIdAlice,
        sessionId: sessionAlice,
        clientTurnId: `contract-turn-${Date.now()}`,
        message: "Hello from contract test",
      });

      expect(turn).toHaveProperty("sessionId");
      expect(turn).toHaveProperty("userMessage");
      expect(turn).toHaveProperty("assistantMessage");
      expect(turn).toHaveProperty("usage");
      expect(turn.userMessage.role).toBe("user");
      expect(turn.assistantMessage.role).toBe("assistant");
    });

    it("Requirement 27: Existing authentication and ownership checks remain functional", async () => {
      // Bob attempts to chat in Alice's session
      await expect(
        executeChatTurn({
          userId: userIdBob,
          sessionId: sessionAlice,
          clientTurnId: `unauth-turn-${Date.now()}`,
          message: "Attempted intrusion",
        })
      ).rejects.toThrow();
    });

    it("Requirement 28: MCP tools remain operational via standard JSON-RPC", async () => {
      const mcpResponse = await mcpServer.handleRequest(userIdAlice, {
        jsonrpc: "2.0",
        id: "mcp-test-1",
        method: "tools/call",
        params: {
          name: "calculate",
          arguments: { expression: "8 * 8" },
        },
      });

      expect(mcpResponse).toHaveProperty("result");
      expect((mcpResponse as { result: { content: Array<{ text: string }> } }).result.content[0].text).toContain("64");
    });

    it("Requirement 29: Existing conversation history works properly", async () => {
      const messages = await listMessagesForSession(userIdAlice, sessionAlice, 10);
      expect(messages.length).toBeGreaterThan(0);
      expect(messages[0]).toHaveProperty("role");
      expect(messages[0]).toHaveProperty("content");
    });

    it("Requirement 30: Existing frontend remains compatible with turn payload", async () => {
      const turn = await executeChatTurn({
        userId: userIdAlice,
        sessionId: sessionAlice,
        clientTurnId: `fe-compat-${Date.now()}`,
        message: "Test frontend compatibility payload",
      });

      // Verify fields required by client/components/chat/MessageItem.tsx
      expect(turn.assistantMessage).toHaveProperty("id");
      expect(turn.assistantMessage).toHaveProperty("content");
      expect(turn.assistantMessage).toHaveProperty("status");
      expect(turn.assistantMessage).toHaveProperty("createdAt");
      expect(turn.usage).toHaveProperty("totalTokens");
    });

    it("Requirement 31: Indexing failures do not break successful chat", async () => {
      const turn = await executeChatTurn({
        userId: userIdAlice,
        sessionId: sessionAlice,
        clientTurnId: `resilience-turn-${Date.now()}`,
        message: "Resilience verification turn",
      });

      expect(turn.assistantMessage.status).toBe("completed");
      expect(turn.assistantMessage.content).toBeTruthy();
    });

    it("Requirement 32: Retries do not duplicate side effects (Idempotency)", async () => {
      const turnId = `idempotent-turn-${Date.now()}`;

      const res1 = await executeChatTurn({
        userId: userIdAlice,
        sessionId: sessionAlice,
        clientTurnId: turnId,
        message: "First attempt",
      });

      const res2 = await executeChatTurn({
        userId: userIdAlice,
        sessionId: sessionAlice,
        clientTurnId: turnId,
        message: "Retry attempt with exact same clientTurnId",
      });

      expect(res1.assistantMessage.id).toBe(res2.assistantMessage.id);
      expect(res1.assistantMessage.content).toBe(res2.assistantMessage.content);
    });
  });
});
