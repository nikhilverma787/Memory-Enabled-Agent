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
import { backgroundWorker } from "@/lib/jobs/worker";
import { enqueueBackgroundJob } from "@/lib/jobs/queue";
import { executeChatTurn } from "@/lib/chat/orchestrator";

describe("Agentic AI Runtime, Tool Execution & Memory Pipeline", () => {
  const userIdAlice = "11112222-3333-4444-5555-666677778888";
  const userIdBob = "99998888-7777-6666-5555-444433332222";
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
    await query(
      "DELETE FROM public.messages WHERE session_id IN (SELECT id FROM public.sessions WHERE user_id IN ($1, $2))",
      [userIdAlice, userIdBob]
    );
    await query("DELETE FROM public.sessions WHERE user_id IN ($1, $2)", [userIdAlice, userIdBob]);
    await query("DELETE FROM public.users WHERE id IN ($1, $2)", [userIdAlice, userIdBob]);

    await query(
      "INSERT INTO public.users (id, email) VALUES ($1, 'agent_alice@example.com'), ($2, 'agent_bob@example.com')",
      [userIdAlice, userIdBob]
    );

    const sessA = await createSessionForUser(userIdAlice, "Alice Session");
    sessionAlice = sessA.id;
    const sessB = await createSessionForUser(userIdBob, "Bob Session");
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
    await query(
      "DELETE FROM public.messages WHERE session_id IN (SELECT id FROM public.sessions WHERE user_id IN ($1, $2))",
      [userIdAlice, userIdBob]
    );
    await query("DELETE FROM public.sessions WHERE user_id IN ($1, $2)", [userIdAlice, userIdBob]);
    await query("DELETE FROM public.users WHERE id IN ($1, $2)", [userIdAlice, userIdBob]);
    await closeDbPool();
  });

  it("should have core tools registered in the ToolRegistry", () => {
    const registry = getToolRegistry();
    const publicToolNames = registry.listTools({ includeInternal: false }).map((t) => t.name);
    const allToolNames = registry.listTools({ includeInternal: true }).map((t) => t.name);

    expect(publicToolNames).toContain("search_conversation_history");
    expect(publicToolNames).not.toContain("get_user_context");
    expect(allToolNames).toContain("get_user_context");
    expect(publicToolNames).toContain("manage_memory");
    expect(publicToolNames).toContain("list_sessions");
    expect(publicToolNames).toContain("calculate");
  });

  it("should execute a mathematical tool via ToolExecutor and record audit entry", async () => {
    const executor = getToolExecutor();
    const result = await executor.executeTool(
      "calculate",
      { expression: "40 + 2" },
      { userId: userIdAlice, sessionId: sessionAlice }
    );

    expect(result.status).toBe("success");
    expect(result.result).toEqual({ expression: "40 + 2", result: 42 });
    expect(result.durationMs).toBeGreaterThanOrEqual(0);

    // Verify audit entry in database
    const audits = await query(
      "SELECT tool_name, status, arguments, result FROM public.tool_executions WHERE user_id = $1 AND tool_name = 'calculate'",
      [userIdAlice]
    );
    expect(audits.rows.length).toBeGreaterThanOrEqual(1);
    expect(audits.rows[0].status).toBe("success");
    expect(audits.rows[0].result).toEqual({ expression: "40 + 2", result: 42 });
  });

  it("should reject tool execution when required arguments are missing", async () => {
    const executor = getToolExecutor();
    const result = await executor.executeTool(
      "calculate",
      {}, // missing required expression
      { userId: userIdAlice, sessionId: sessionAlice }
    );

    expect(result.status).toBe("rejected");
    expect(result.error).toMatch(/Argument validation failed|Missing required argument/);
  });

  it("should reject tool execution for non-existent tools", async () => {
    const executor = getToolExecutor();
    const result = await executor.executeTool(
      "non_existent_tool_12345",
      {},
      { userId: userIdAlice }
    );

    expect(result.status).toBe("rejected");
    expect(result.error).toContain("not registered");
  });

  it("should enforce strict multi-tenant isolation in tool execution", async () => {
    // Alice creates a private memory
    await createMemoryForUser(userIdAlice, "Alice Secret Project: Quantum Encryption", {
      category: "global",
      key: "alice_quantum_secret",
    });

    const executor = getToolExecutor();

    // Bob attempts to list memories via tool executor
    const bobToolRes = await executor.executeTool(
      "manage_memory",
      { action: "list" },
      { userId: userIdBob, sessionId: sessionBob }
    );

    expect(bobToolRes.status).toBe("success");
    const bobMemories = (bobToolRes.result as { memories: Array<{ content: string }> }).memories;
    expect(bobMemories.some((m) => m.content.includes("Quantum Encryption"))).toBe(false);
  });

  it("should execute a full multi-step agent ReAct loop with tool call, observation, and final answer", async () => {
    const mockProvider = new MockLLMProvider({
      customHandler: (input, attempt) => {
        const last = input.messages[input.messages.length - 1]?.content || "";
        if (attempt === 1) {
          return {
            content:
              'Thought: Calculating expression.\nAction: calculate\nAction Input: {"expression":"25 * 4"}',
            provider: "mock-provider",
            model: "mock-model",
            usage: { inputTokens: 10, outputTokens: 10, totalTokens: 20 },
            latencyMs: 1,
          };
        }
        return {
          content: `Final Answer: Based on the observation: ${last}`,
          provider: "mock-provider",
          model: "mock-model",
          usage: { inputTokens: 10, outputTokens: 10, totalTokens: 20 },
          latencyMs: 1,
        };
      },
    });
    const providerRegistry = new ProviderRegistry();
    providerRegistry.register(mockProvider);
    const router = new LLMRouter(providerRegistry, { primaryProvider: "mock-provider" });

    const runtime = new AgentRuntime(getToolRegistry(), getToolExecutor(), router);

    const result = await runtime.run({
      userId: userIdAlice,
      sessionId: sessionAlice,
      clientTurnId: "react-turn-1",
      message: "Please test-agent-calculate the answer",
      contextMessages: [{ role: "user", content: "Please test-agent-calculate the answer" }],
    });

    expect(result.finishReason).toBe("stop");
    expect(result.steps.length).toBe(1);
    expect(result.steps[0].toolCall?.name).toBe("calculate");
    expect(result.steps[0].toolResult?.status).toBe("success");
    expect(result.toolsUsed).toContain("calculate");
    expect(result.content).toContain("100");
  });

  it("should interrupt and prevent infinite tool loops when same tool & args are called repeatedly", async () => {
    const mockProvider = new MockLLMProvider({
      customHandler: () => ({
        content:
          'Thought: Repeating calculation.\nAction: calculate\nAction Input: {"expression":"1 + 1"}',
        provider: "mock-provider",
        model: "mock-model",
        usage: { inputTokens: 10, outputTokens: 10, totalTokens: 20 },
        latencyMs: 1,
      }),
    });
    const providerRegistry = new ProviderRegistry();
    providerRegistry.register(mockProvider);
    const router = new LLMRouter(providerRegistry, { primaryProvider: "mock-provider" });

    const runtime = new AgentRuntime(getToolRegistry(), getToolExecutor(), router);

    const result = await runtime.run({
      userId: userIdAlice,
      sessionId: sessionAlice,
      clientTurnId: "loop-turn-1",
      message: "test-agent-loop",
      contextMessages: [{ role: "user", content: "test-agent-loop" }],
      config: { maxSteps: 3, enableLoopDetection: true },
    });

    // Guardrail intervened without infinite loop
    expect(result.steps.length).toBeLessThanOrEqual(3);
    expect(result.toolsUsed).toContain("calculate");
  });

  it("should process asynchronous background jobs for memory extraction and indexing", async () => {
    // 1. Enqueue background memory extraction job
    const job = await enqueueBackgroundJob(userIdAlice, "memory_extraction", {
      sessionId: sessionAlice,
      userMessage: "I always prefer Python for backend and PostgreSQL for databases",
      assistantMessage: "Understood! I will use Python and PostgreSQL.",
    });

    expect(job).not.toBeNull();
    expect(job!.status).toBe("pending");

    // 2. Process job via BackgroundWorker (if a concurrent async pass picked it up, poll until completed)
    const workerRes = await backgroundWorker.processPendingJobs(50);
    let jobRow = await query(`SELECT status FROM public.background_jobs WHERE id = $1`, [job!.id]);
    if (workerRes.processed === 0 && jobRow.rows[0]?.status !== "completed") {
      await backgroundWorker.processPendingJobs(50);
      jobRow = await query(`SELECT status FROM public.background_jobs WHERE id = $1`, [job!.id]);
    }
    expect(workerRes.processed >= 1 || jobRow.rows[0]?.status === "completed").toBe(true);

    // 3. Verify memory was created and persisted in public.memories
    const aliceMemories = await listMemoriesForUser(userIdAlice);
    const extracted = aliceMemories.find((m) => m.content.toLowerCase().includes("python"));
    expect(extracted).toBeDefined();
    expect(extracted?.status).toBe("active");
  });

  it("should integrate agent execution and background processing cleanly in executeChatTurn", async () => {
    const turnResult = await executeChatTurn({
      userId: userIdAlice,
      sessionId: sessionAlice,
      clientTurnId: `turn-agentic-${Date.now()}`,
      message: "Explain how to read a CSV file in Python.",
    });

    expect(turnResult.sessionId).toBe(sessionAlice);
    expect(turnResult.assistantMessage.role).toBe("assistant");
    expect(turnResult.assistantMessage.content.toLowerCase()).toContain("csv");
    expect(turnResult.usage).toHaveProperty("totalTokens");
    expect(turnResult.agent).toBeDefined();
    expect(turnResult.agent).toHaveProperty("steps");
    expect(turnResult.agent).toHaveProperty("toolsUsed");
  });
});
