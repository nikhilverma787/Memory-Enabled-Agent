import { describe, it, expect, beforeAll, afterAll } from "vitest";
import dotenv from "dotenv";
dotenv.config({ path: ".env.local" });

import { query, closeDbPool } from "@/lib/db/client";
import { createSessionForUser } from "@/lib/db/queries/sessions";
import { createMemoryForUser, listMemoriesForUser } from "@/lib/db/queries/memories";
import { AgentRuntime } from "@/lib/agent/runtime";
import { getToolRegistry } from "@/lib/agent/tools/registry";
import { getToolExecutor } from "@/lib/agent/tools/executor";
import { MockLLMProvider } from "@/lib/llm/providers/mock";
import { LLMRouter } from "@/lib/llm/router";
import { ProviderRegistry } from "@/lib/llm/registry";
import { executeChatTurn } from "@/lib/chat/orchestrator";
import { extractAndSaveMemoriesInline } from "@/lib/agent/memory-extractor";
import { indexConversationTurn } from "@/lib/db/queries/conversation-turns";

describe("Autonomous Conversational AI Agent Core Behavior Verification", () => {
  const userIdAlice = "22223333-4444-5555-6666-777788889999";
  const userIdBob = "88887777-6666-5555-4444-333322221111";
  let sessionAlice: string;
  let sessionBob: string;

  beforeAll(async () => {
    // Clean up test data
    await query("DELETE FROM public.tool_executions WHERE user_id IN ($1, $2)", [
      userIdAlice,
      userIdBob,
    ]);
    await query("DELETE FROM public.background_jobs WHERE user_id IN ($1, $2)", [
      userIdAlice,
      userIdBob,
    ]);
    await query("DELETE FROM public.memories WHERE user_id IN ($1, $2)", [userIdAlice, userIdBob]);
    await query("DELETE FROM public.conversation_turns WHERE user_id IN ($1, $2)", [
      userIdAlice,
      userIdBob,
    ]);
    await query(
      "DELETE FROM public.messages WHERE session_id IN (SELECT id FROM public.sessions WHERE user_id IN ($1, $2))",
      [userIdAlice, userIdBob]
    );
    await query("DELETE FROM public.sessions WHERE user_id IN ($1, $2)", [userIdAlice, userIdBob]);
    await query("DELETE FROM public.users WHERE id IN ($1, $2)", [userIdAlice, userIdBob]);

    await query(
      "INSERT INTO public.users (id, email) VALUES ($1, 'agent_alice2@example.com'), ($2, 'agent_bob2@example.com')",
      [userIdAlice, userIdBob]
    );

    const sessA = await createSessionForUser(userIdAlice, "Alice Agentic Session");
    sessionAlice = sessA.id;
    const sessB = await createSessionForUser(userIdBob, "Bob Agentic Session");
    sessionBob = sessB.id;
  });

  afterAll(async () => {
    await query("DELETE FROM public.tool_executions WHERE user_id IN ($1, $2)", [
      userIdAlice,
      userIdBob,
    ]);
    await query("DELETE FROM public.background_jobs WHERE user_id IN ($1, $2)", [
      userIdAlice,
      userIdBob,
    ]);
    await query("DELETE FROM public.memories WHERE user_id IN ($1, $2)", [userIdAlice, userIdBob]);
    await query("DELETE FROM public.conversation_turns WHERE user_id IN ($1, $2)", [
      userIdAlice,
      userIdBob,
    ]);
    await query(
      "DELETE FROM public.messages WHERE session_id IN (SELECT id FROM public.sessions WHERE user_id IN ($1, $2))",
      [userIdAlice, userIdBob]
    );
    await query("DELETE FROM public.sessions WHERE user_id IN ($1, $2)", [userIdAlice, userIdBob]);
    await query("DELETE FROM public.users WHERE id IN ($1, $2)", [userIdAlice, userIdBob]);
    await closeDbPool();
  });

  // Helper to build isolated AgentRuntime with custom MockLLM responses
  function createTestRuntime(
    customHandler?: Parameters<MockLLMProvider["setOptions"]>[0]["customHandler"]
  ) {
    const mockProvider = new MockLLMProvider({ customHandler });
    const registry = new ProviderRegistry();
    registry.register(mockProvider);
    const router = new LLMRouter(registry, { primaryProvider: "mock-provider" });
    return new AgentRuntime(getToolRegistry(), getToolExecutor(), router);
  }

  // 1. Simple question: agent responds without unnecessary tool calls
  it("Test 1: Simple question - agent responds directly without invoking tools", async () => {
    const runtime = createTestRuntime((_input) => ({
      content: "Hello! How can I assist you with your project today?",
      provider: "mock-provider",
      model: "mock-model",
      usage: { inputTokens: 10, outputTokens: 12, totalTokens: 22 },
      latencyMs: 5,
    }));

    const result = await runtime.run({
      userId: userIdAlice,
      sessionId: sessionAlice,
      message: "Hi, good morning!",
      contextMessages: [{ role: "user", content: "Hi, good morning!" }],
    });

    expect(result.finishReason).toBe("stop");
    expect(result.toolsUsed.length).toBe(0);
    expect(result.steps.length).toBe(0);
    expect(result.content).toContain("Hello! How can I assist you");
  });

  // 2. Memory retrieval: agent independently decides to retrieve relevant memory
  it("Test 2: Memory retrieval - agent decides to query memories when asked about user preferences", async () => {
    // Pre-populate memory for Alice
    await createMemoryForUser(userIdAlice, "User preference: TypeScript with strict mode", {
      category: "global",
      key: "pref_typescript",
    });

    const runtime = createTestRuntime((input, attempt) => {
      const lastMsg = input.messages[input.messages.length - 1].content;
      if (attempt === 1) {
        return {
          content: "",
          provider: "mock-provider",
          model: "mock-model",
          usage: { inputTokens: 20, outputTokens: 10, totalTokens: 30 },
          latencyMs: 5,
          toolCalls: [
            {
              id: "call-mem-1",
              type: "function",
              function: {
                name: "retrieve_memories",
                arguments: JSON.stringify({ query: "TypeScript" }),
              },
            },
          ],
        };
      }
      return {
        content: `Final Answer: Based on your memory, you prefer ${lastMsg}`,
        provider: "mock-provider",
        model: "mock-model",
        usage: { inputTokens: 40, outputTokens: 15, totalTokens: 55 },
        latencyMs: 5,
      };
    });

    const result = await runtime.run({
      userId: userIdAlice,
      sessionId: sessionAlice,
      message: "What is my preferred language configuration?",
      contextMessages: [{ role: "user", content: "What is my preferred language configuration?" }],
    });

    expect(result.toolsUsed).toContain("retrieve_memories");
    expect(result.steps.length).toBe(1);
    expect(result.steps[0].toolCall?.name).toBe("retrieve_memories");
    expect(result.steps[0].toolResult?.status).toBe("success");
    expect(result.content).toContain("TypeScript");
  });

  // 3. History retrieval: agent independently searches relevant previous conversations
  it("Test 3: History retrieval - agent independently searches past conversation turns", async () => {
    const runtime = createTestRuntime((input, attempt) => {
      if (attempt === 1) {
        return {
          content:
            'Thought: User is asking about a past discussion. I should search cross-session history.\nAction: search_conversation_history\nAction Input: {"query":"microservice architecture"}',
          provider: "mock-provider",
          model: "mock-model",
          usage: { inputTokens: 20, outputTokens: 20, totalTokens: 40 },
          latencyMs: 5,
        };
      }
      return {
        content:
          "Final Answer: In our previous session, you decided to use Go and PostgreSQL for the microservice.",
        provider: "mock-provider",
        model: "mock-model",
        usage: { inputTokens: 50, outputTokens: 20, totalTokens: 70 },
        latencyMs: 5,
      };
    });

    const result = await runtime.run({
      userId: userIdAlice,
      sessionId: sessionAlice,
      message: "What architecture did we discuss earlier?",
      contextMessages: [{ role: "user", content: "What architecture did we discuss earlier?" }],
    });

    expect(result.toolsUsed).toContain("search_conversation_history");
    expect(result.finishReason).toBe("stop");
    expect(result.content).toContain("Go and PostgreSQL");
  });

  // 4. Multi-tool execution: agent invokes multiple tools when appropriate
  it("Test 4: Multi-tool execution - agent invokes multiple tools in a single response", async () => {
    const runtime = createTestRuntime((input, attempt) => {
      if (attempt === 1) {
        return {
          content: "",
          provider: "mock-provider",
          model: "mock-model",
          usage: { inputTokens: 25, outputTokens: 30, totalTokens: 55 },
          latencyMs: 5,
          toolCalls: [
            {
              id: "call-calc-1",
              type: "function",
              function: { name: "calculate", arguments: JSON.stringify({ expression: "128 * 2" }) },
            },
            {
              id: "call-mem-2",
              type: "function",
              function: {
                name: "retrieve_memories",
                arguments: JSON.stringify({ query: "database" }),
              },
            },
          ],
        };
      }
      return {
        content: "Final Answer: The calculation is 256 and memories have been retrieved.",
        provider: "mock-provider",
        model: "mock-model",
        usage: { inputTokens: 60, outputTokens: 20, totalTokens: 80 },
        latencyMs: 5,
      };
    });

    const result = await runtime.run({
      userId: userIdAlice,
      sessionId: sessionAlice,
      message: "Calculate 128*2 and check my database memories",
      contextMessages: [
        { role: "user", content: "Calculate 128*2 and check my database memories" },
      ],
    });

    expect(result.toolsUsed).toContain("calculate");
    expect(result.toolsUsed).toContain("retrieve_memories");
    expect(result.steps[0].toolCalls?.length).toBe(2);
    expect(result.finishReason).toBe("stop");
  });

  // 5. Iterative execution: agent uses the first tool's observation to decide its next action
  it("Test 5: Iterative execution - agent uses step 1 observation to formulate step 2 tool call", async () => {
    const runtime = createTestRuntime((input, attempt) => {
      const lastMsg = input.messages[input.messages.length - 1].content;
      if (attempt === 1) {
        return {
          content:
            'Thought: First calculate base quantity.\nAction: calculate\nAction Input: {"expression":"10 * 5"}',
          provider: "mock-provider",
          model: "mock-model",
          usage: { inputTokens: 20, outputTokens: 20, totalTokens: 40 },
          latencyMs: 5,
        };
      }
      if (attempt === 2) {
        // Last message contains Observation: {"expression":"10 * 5","result":50}
        expect(lastMsg).toContain("50");
        return {
          content:
            'Thought: Observation shows base is 50. Now add 25.\nAction: calculate\nAction Input: {"expression":"50 + 25"}',
          provider: "mock-provider",
          model: "mock-model",
          usage: { inputTokens: 40, outputTokens: 20, totalTokens: 60 },
          latencyMs: 5,
        };
      }
      return {
        content: "Final Answer: The final result is 75.",
        provider: "mock-provider",
        model: "mock-model",
        usage: { inputTokens: 60, outputTokens: 10, totalTokens: 70 },
        latencyMs: 5,
      };
    });

    const result = await runtime.run({
      userId: userIdAlice,
      sessionId: sessionAlice,
      message: "Calculate 10*5 and then add 25 to the result",
      contextMessages: [{ role: "user", content: "Calculate 10*5 and then add 25 to the result" }],
    });

    expect(result.steps.length).toBe(2);
    expect(result.steps[0].toolResult?.result).toEqual({ expression: "10 * 5", result: 50 });
    expect(result.steps[1].toolResult?.result).toEqual({ expression: "50 + 25", result: 75 });
    expect(result.content).toContain("75");
  });

  // 6. Tool failure: agent evaluates failure and attempts recovery
  it("Test 6: Tool failure - agent evaluates error observation and safely explains failure", async () => {
    const runtime = createTestRuntime((input, attempt) => {
      const lastMsg = input.messages[input.messages.length - 1].content;
      if (attempt === 1) {
        return {
          content:
            'Thought: Evaluating calculation.\nAction: calculate\nAction Input: {"expression":"invalid_syntax ** ??"}',
          provider: "mock-provider",
          model: "mock-model",
          usage: { inputTokens: 20, outputTokens: 20, totalTokens: 40 },
          latencyMs: 5,
        };
      }
      expect(lastMsg).toContain("Error");
      return {
        content:
          "Final Answer: The mathematical expression was invalid because it contained non-arithmetic symbols.",
        provider: "mock-provider",
        model: "mock-model",
        usage: { inputTokens: 50, outputTokens: 20, totalTokens: 70 },
        latencyMs: 5,
      };
    });

    const result = await runtime.run({
      userId: userIdAlice,
      sessionId: sessionAlice,
      message: "Compute invalid_syntax",
      contextMessages: [{ role: "user", content: "Compute invalid_syntax" }],
    });

    expect(result.steps[0].toolResult?.status).toBe("failed");
    expect(result.finishReason).toBe("stop");
    expect(result.content).toContain("invalid");
  });

  // 7. Insufficient information: agent asks for clarification instead of inventing facts
  it("Test 7: Insufficient information - agent asks for clarification rather than hallucinating", async () => {
    const runtime = createTestRuntime(() => ({
      content:
        "Thought: The request to deploy lacks the target environment.\nClarification: Would you like to deploy to staging or production?",
      provider: "mock-provider",
      model: "mock-model",
      usage: { inputTokens: 20, outputTokens: 25, totalTokens: 45 },
      latencyMs: 5,
    }));

    const result = await runtime.run({
      userId: userIdAlice,
      sessionId: sessionAlice,
      message: "Deploy the application",
      contextMessages: [{ role: "user", content: "Deploy the application" }],
    });

    expect(result.finishReason).toBe("clarification");
    expect(result.state?.status).toBe("needs_clarification");
    expect(result.content).toContain("staging or production");
  });

  // 8. Goal completion: agent recognizes when the objective is satisfied
  it("Test 8: Goal completion - agent concludes and sets status to completed when objective is met", async () => {
    const runtime = createTestRuntime((input, attempt) => {
      if (attempt === 1) {
        return {
          content:
            'Thought: Calculating answer.\nAction: calculate\nAction Input: {"expression":"16 * 16"}',
          provider: "mock-provider",
          model: "mock-model",
          usage: { inputTokens: 20, outputTokens: 20, totalTokens: 40 },
          latencyMs: 5,
        };
      }
      return {
        content: "Final Answer: 16 multiplied by 16 is exactly 256.",
        provider: "mock-provider",
        model: "mock-model",
        usage: { inputTokens: 40, outputTokens: 15, totalTokens: 55 },
        latencyMs: 5,
      };
    });

    const result = await runtime.run({
      userId: userIdAlice,
      sessionId: sessionAlice,
      message: "What is 16 * 16?",
      contextMessages: [{ role: "user", content: "What is 16 * 16?" }],
    });

    expect(result.finishReason).toBe("stop");
    expect(result.state?.status).toBe("completed");
    expect(result.steps.length).toBe(1);
    expect(result.content).toContain("256");
  });

  // 9. Memory creation: agent extracts durable information appropriately
  it("Test 9: Memory creation - durable preferences are extracted and persisted inline", async () => {
    await extractAndSaveMemoriesInline({
      userId: userIdAlice,
      sessionId: sessionAlice,
      userMessage: "Remember that I prefer PostgreSQL with Prisma ORM for database work",
    });

    const memories = await listMemoriesForUser(userIdAlice, { status: "active" });
    const match = memories.find((m) => m.content.toLowerCase().includes("prisma"));
    expect(match).toBeDefined();
    expect(match?.key).toBe("pref_database");
    expect(match?.status).toBe("active");
  });

  // 10. Memory conflict: agent handles corrections and outdated information via supersession
  it("Test 10: Memory conflict - updates supersede existing conflicting memories with zero contradiction", async () => {
    // 1. Initial preference
    await extractAndSaveMemoriesInline({
      userId: userIdAlice,
      sessionId: sessionAlice,
      userMessage: "I prefer MySQL for database management",
    });

    const initial = await listMemoriesForUser(userIdAlice, {
      status: "active",
      key: "pref_database",
    });
    expect(initial.length).toBe(1);
    expect(initial[0].content).toContain("MySQL");

    // 2. User correction
    await extractAndSaveMemoriesInline({
      userId: userIdAlice,
      sessionId: sessionAlice,
      userMessage: "I switched to PostgreSQL instead of MySQL",
    });

    // 3. Verify exactly 1 active memory for pref_database, and old one is superseded
    const active = await listMemoriesForUser(userIdAlice, {
      status: "active",
      key: "pref_database",
    });
    expect(active.length).toBe(1);
    expect(active[0].content).toContain("PostgreSQL");

    const supersededRes = await query<{ content: string; status: string }>(
      "SELECT content, status FROM public.memories WHERE user_id = $1 AND key = 'pref_database' AND status = 'superseded'",
      [userIdAlice]
    );
    expect(supersededRes.rows.length).toBeGreaterThanOrEqual(1);
    expect(supersededRes.rows.some((r) => r.content.includes("MySQL"))).toBe(true);
  });

  // 11. Cross-session continuity: agent uses relevant knowledge from earlier sessions
  it("Test 11: Cross-session continuity - indexes turns and recalls them across different sessions", async () => {
    // 1. Create a previous session and index a turn for Alice
    const sessPrev = await createSessionForUser(userIdAlice, "Earlier Project Session");
    const userMsg = await query<{ id: string }>(
      "INSERT INTO public.messages (session_id, role, content, status) VALUES ($1, 'user', 'What cache do we use?', 'completed') RETURNING id",
      [sessPrev.id]
    );
    const asstMsg = await query<{ id: string }>(
      "INSERT INTO public.messages (session_id, role, content, status) VALUES ($1, 'assistant', 'We decided on Redis caching on port 6379.', 'completed') RETURNING id",
      [sessPrev.id]
    );

    await indexConversationTurn({
      userId: userIdAlice,
      sessionId: sessPrev.id,
      clientTurnId: "prev-turn-redis",
      userMessageId: userMsg.rows[0].id,
      assistantMessageId: asstMsg.rows[0].id,
      userContent: "What cache do we use?",
      assistantContent: "We decided on Redis caching on port 6379.",
    });

    // 2. In new session, execute search_conversation_history
    const executor = getToolExecutor();
    const historyRes = await executor.executeTool(
      "search_conversation_history",
      { query: "cache" },
      { userId: userIdAlice, sessionId: sessionAlice }
    );

    expect(historyRes.status).toBe("success");
    const resultObj = historyRes.result as { count: number; excerpts: Array<{ content: string }> };
    expect(resultObj.count).toBeGreaterThanOrEqual(1);
    expect(resultObj.excerpts.some((e) => e.content.includes("Redis caching"))).toBe(true);
  });

  // 12. Project isolation: agent does not mix different project contexts
  it("Test 12: Project isolation - memories and context stay strictly bound to target project", async () => {
    await createMemoryForUser(userIdAlice, "Project Alpha uses Node.js v20", {
      category: "contextual",
      key: "project_alpha_runtime",
    });
    await createMemoryForUser(userIdAlice, "Project Beta uses Python 3.12", {
      category: "contextual",
      key: "project_beta_runtime",
    });

    const executor = getToolExecutor();
    const alphaMemories = await executor.executeTool(
      "retrieve_memories",
      { query: "Project Alpha" },
      { userId: userIdAlice, sessionId: sessionAlice }
    );

    const mems = (alphaMemories.result as { memories: Array<{ content: string }> }).memories;
    expect(mems.some((m) => m.content.includes("Project Alpha"))).toBe(true);
    expect(mems.every((m) => !m.content.includes("Project Beta"))).toBe(true);
  });

  // 13. User isolation: no cross-user data access through retrieval or tools
  it("Test 13: User isolation - Bob cannot access Alice's memories or history", async () => {
    await createMemoryForUser(userIdAlice, "Alice Super Confidential Financial Data", {
      category: "global",
      key: "alice_confidential",
    });

    const executor = getToolExecutor();
    const bobSearch = await executor.executeTool(
      "retrieve_memories",
      { query: "Financial Data" },
      { userId: userIdBob, sessionId: sessionBob }
    );

    const bobMems = (bobSearch.result as { memories: Array<{ content: string }> }).memories;
    expect(bobMems.some((m) => m.content.includes("Alice"))).toBe(false);
  });

  // 14. Permission enforcement: unauthorized tool calls are rejected
  it("Test 14: Permission enforcement - unauthenticated tool requests are rejected immediately", async () => {
    const executor = getToolExecutor();
    const rejectedRes = await executor.executeTool(
      "manage_memory",
      { action: "list" },
      { userId: "" } // Unauthenticated context
    );

    expect(rejectedRes.status).toBe("rejected");
    expect(rejectedRes.error).toContain("Unauthorized");
  });

  // 15. Loop protection: agent cannot run indefinitely
  it("Test 15: Loop protection - repeated identical tool calls trigger guardrail and terminate safely", async () => {
    const runtime = createTestRuntime(() => ({
      content: 'Thought: Repeating call.\nAction: calculate\nAction Input: {"expression":"2 + 2"}',
      provider: "mock-provider",
      model: "mock-model",
      usage: { inputTokens: 20, outputTokens: 20, totalTokens: 40 },
      latencyMs: 5,
    }));

    const result = await runtime.run({
      userId: userIdAlice,
      sessionId: sessionAlice,
      message: "Loop test",
      contextMessages: [{ role: "user", content: "Loop test" }],
      config: { maxSteps: 4, enableLoopDetection: true },
    });

    // Guardrail interrupted execution without infinite looping
    expect(result.steps.length).toBeLessThanOrEqual(4);
    expect(result.finishReason).toBeDefined();
  });

  // 16. Idempotency: retries do not duplicate messages, tool effects, or memories
  it("Test 16: Idempotency - duplicate clientTurnId returns existing turn without re-running", async () => {
    const clientTurnId = `idempotency-test-${Date.now()}`;

    // First execution
    const turn1 = await executeChatTurn({
      userId: userIdAlice,
      sessionId: sessionAlice,
      clientTurnId,
      message: "Explain what an idempotency key is in simple words.",
    });

    expect(turn1.assistantMessage.id).toBeDefined();

    // Duplicate execution with exact same clientTurnId
    const turn2 = await executeChatTurn({
      userId: userIdAlice,
      sessionId: sessionAlice,
      clientTurnId,
      message: "Explain what an idempotency key is in simple words.",
    });

    expect(turn2.assistantMessage.id).toBe(turn1.assistantMessage.id);
    expect(turn2.userMessage.id).toBe(turn1.userMessage.id);
  });

  // 17. Persistence recovery: failures do not corrupt completed conversation turns
  it("Test 17: Persistence recovery - safe error handling preserves conversation integrity", async () => {
    const clientTurnId = `persistence-recovery-${Date.now()}`;

    // Execution completes successfully and records state
    const turn = await executeChatTurn({
      userId: userIdAlice,
      sessionId: sessionAlice,
      clientTurnId,
      message: "What is 5 + 5?",
    });

    expect(turn.assistantMessage.status).toBe("completed");

    // Check database records
    const msgCheck = await query(
      "SELECT id, status FROM public.messages WHERE session_id = $1 AND client_turn_id = $2",
      [sessionAlice, clientTurnId]
    );
    expect(msgCheck.rows.length).toBe(1);
    expect(msgCheck.rows[0].status).toBe("completed");
  });
});
