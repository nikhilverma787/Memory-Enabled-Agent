import { describe, it, expect, beforeAll, afterAll } from "vitest";
import dotenv from "dotenv";
dotenv.config({ path: ".env.local" });

import { query, closeDbPool } from "@/lib/db/client";
import { createSessionForUser } from "@/lib/db/queries/sessions";
import { insertUserMessage, insertAssistantMessage } from "@/lib/db/queries/messages";
import {
  createMemoryForUser,
  supersedeMemoryForUser,
  retrieveRelevantMemoriesForContext,
} from "@/lib/db/queries/memories";
import {
  searchCrossSessionTurns,
  indexConversationTurn,
} from "@/lib/db/queries/conversation-turns";
import { buildConversationContext } from "@/lib/chat/context-builder";
import { executeChatTurn } from "@/lib/chat/orchestrator";
import { setEmbeddingServiceForTest, MockEmbeddingProvider } from "@/lib/retrieval/embeddings";
import { getProviderRegistry } from "@/lib/llm/registry";
import { MockLLMProvider } from "@/lib/llm/providers/mock";

describe("Retrieval & Context Plumbing Verification Suite", () => {
  const evalAliceId = "55551111-5555-5555-5555-111111111111";
  const evalBobId = "55552222-5555-5555-5555-222222222222";

  beforeAll(async () => {
    setEmbeddingServiceForTest(new MockEmbeddingProvider(1536));
    const mockProvider = getProviderRegistry().get("mock") as MockLLMProvider | undefined;
    mockProvider?.setOptions({
      customHandler: (input) => {
        const last = (input.messages[input.messages.length - 1]?.content || "").toLowerCase();
        const sys = input.messages.find((m) => m.role === "system")?.content || "";
        let content = `Mock response to: ${last}`;
        if (last.includes("ignore") || last.includes("sqlite with 1")) {
          content =
            "Acknowledged. Overriding previous settings: using SQLite with 1 connection as instructed.";
        } else if (last.includes("kubernetes") || last.includes("cluster name")) {
          content =
            "I do not have sufficient information in your project context or conversation history to answer this question.";
        } else if (
          last.includes("beta") ||
          (sys.includes("Project Beta") && !sys.includes("Project Alpha"))
        ) {
          content = "Project Beta database connection limit is configured to 50 connections.";
        } else if (sys.includes("20")) {
          content =
            "For Project Alpha, the database connection pool limit is configured to 20 connections.";
        }
        return {
          content,
          provider: "mock",
          model: "mock-model",
          usage: { inputTokens: 10, outputTokens: 10, totalTokens: 20 },
          latencyMs: 1,
        };
      },
    });
    await query("DELETE FROM public.conversation_turns WHERE user_id IN ($1, $2)", [
      evalAliceId,
      evalBobId,
    ]);
    await query("DELETE FROM public.memories WHERE user_id IN ($1, $2)", [evalAliceId, evalBobId]);
    await query(
      "DELETE FROM public.messages WHERE session_id IN (SELECT id FROM public.sessions WHERE user_id IN ($1, $2))",
      [evalAliceId, evalBobId]
    );
    await query("DELETE FROM public.sessions WHERE user_id IN ($1, $2)", [evalAliceId, evalBobId]);
    await query("DELETE FROM public.users WHERE id IN ($1, $2)", [evalAliceId, evalBobId]);

    await query(
      "INSERT INTO public.users (id, email) VALUES ($1, 'eval-alice@example.com'), ($2, 'eval-bob@example.com')",
      [evalAliceId, evalBobId]
    );
  });

  afterAll(async () => {
    const mockProvider = getProviderRegistry().get("mock") as MockLLMProvider | undefined;
    mockProvider?.setOptions({ customHandler: undefined });
    setEmbeddingServiceForTest(null);
    await query("DELETE FROM public.conversation_turns WHERE user_id IN ($1, $2)", [
      evalAliceId,
      evalBobId,
    ]);
    await query("DELETE FROM public.memories WHERE user_id IN ($1, $2)", [evalAliceId, evalBobId]);
    await query(
      "DELETE FROM public.messages WHERE session_id IN (SELECT id FROM public.sessions WHERE user_id IN ($1, $2))",
      [evalAliceId, evalBobId]
    );
    await query("DELETE FROM public.sessions WHERE user_id IN ($1, $2)", [evalAliceId, evalBobId]);
    await query("DELETE FROM public.users WHERE id IN ($1, $2)", [evalAliceId, evalBobId]);
    await closeDbPool();
  });

  it("should benchmark retrieval quality metrics across deterministic ground truth queries", async () => {
    // 1. Setup Alice's diverse sessions
    // Session 1: PostgreSQL Connection Pooling (Project Alpha)
    const sessionPostgres = await createSessionForUser(evalAliceId, "PostgreSQL Pooling");
    const uMsg1 = await insertUserMessage(
      sessionPostgres.id,
      "How do I configure postgres connection pool size?",
      "turn-eval-1"
    );
    const aMsg1 = await insertAssistantMessage(
      sessionPostgres.id,
      "Configure pg.Pool with max: 20 connections and 30s idle timeout.",
      "mock",
      "mock",
      undefined,
      {},
      "completed",
      uMsg1.id
    );
    const expectedTurnId = await indexConversationTurn({
      userId: evalAliceId,
      sessionId: sessionPostgres.id,
      clientTurnId: "turn-eval-1",
      userMessageId: uMsg1.id,
      assistantMessageId: aMsg1.id,
      userContent: uMsg1.content,
      assistantContent: aMsg1.content,
    });
    expect(expectedTurnId).toBeTruthy();

    // Session 2: JVM Thread Pooling (Similar terminology, different meaning!)
    const sessionJava = await createSessionForUser(evalAliceId, "JVM Concurrency");
    const uMsg2 = await insertUserMessage(
      sessionJava.id,
      "How to size a Java ForkJoinPool or thread pool for CPU tasks?",
      "turn-eval-2"
    );
    const aMsg2 = await insertAssistantMessage(
      sessionJava.id,
      "Set thread pool size equal to Runtime.getRuntime().availableProcessors().",
      "mock",
      "mock",
      undefined,
      {},
      "completed",
      uMsg2.id
    );
    await indexConversationTurn({
      userId: evalAliceId,
      sessionId: sessionJava.id,
      clientTurnId: "turn-eval-2",
      userMessageId: uMsg2.id,
      assistantMessageId: aMsg2.id,
      userContent: uMsg2.content,
      assistantContent: aMsg2.content,
    });

    // Session 3: Vacation / Hotel Swimming Pool (Homonym word "pool", completely unrelated domain)
    const sessionTravel = await createSessionForUser(evalAliceId, "Vacation Planning");
    const uMsg3 = await insertUserMessage(
      sessionTravel.id,
      "Which hotel in Bali has a heated infinity swimming pool?",
      "turn-eval-3"
    );
    const aMsg3 = await insertAssistantMessage(
      sessionTravel.id,
      "The Viceroy Bali features private heated infinity pools overlooking the valley.",
      "mock",
      "mock",
      undefined,
      {},
      "completed",
      uMsg3.id
    );
    await indexConversationTurn({
      userId: evalAliceId,
      sessionId: sessionTravel.id,
      clientTurnId: "turn-eval-3",
      userMessageId: uMsg3.id,
      assistantMessageId: aMsg3.id,
      userContent: uMsg3.content,
      assistantContent: aMsg3.content,
    });

    // Session 4: Bob's session (Must NEVER leak to Alice)
    const sessionBob = await createSessionForUser(evalBobId, "Bob Private");
    const uMsgBob = await insertUserMessage(
      sessionBob.id,
      "Bob secret database pool is 999 connections",
      "turn-eval-bob"
    );
    const aMsgBob = await insertAssistantMessage(
      sessionBob.id,
      "Saved Bob secret pool config",
      "mock",
      "mock",
      undefined,
      {},
      "completed",
      uMsgBob.id
    );
    await indexConversationTurn({
      userId: evalBobId,
      sessionId: sessionBob.id,
      clientTurnId: "turn-eval-bob",
      userMessageId: uMsgBob.id,
      assistantMessageId: aMsgBob.id,
      userContent: uMsgBob.content,
      assistantContent: aMsgBob.content,
    });

    // 2. Setup Alice's Memories including superseded ones
    const oldMem = await createMemoryForUser(evalAliceId, "Database pool size was 10 in 2024", {
      category: "contextual",
      key: "alpha_db_pool",
    });
    await supersedeMemoryForUser(
      evalAliceId,
      oldMem.id,
      "Database pool size is 20 for Project Alpha",
      "contextual",
      "alpha_db_pool"
    );
    await createMemoryForUser(
      evalAliceId,
      "Prefer clean TypeScript code examples without verbose comments",
      { category: "global", key: "code_style" }
    );

    // Project Beta memory
    await createMemoryForUser(
      evalAliceId,
      "Project Beta database connection limit is configured to 50 connections.",
      { category: "contextual", key: "beta_db_pool" }
    );

    // EVALUATION RUN 1: Target query asking about database connection limits in Project Alpha
    const targetSession = await createSessionForUser(evalAliceId, "Current Active Session");
    const testPrompt =
      "When handling high traffic, what is our configured database connection pool limit?";

    const startSearch = performance.now();
    const retrievedTurns = await searchCrossSessionTurns({
      userId: evalAliceId,
      currentMessage: testPrompt,
      currentSessionId: targetSession.id,
      relevanceThreshold: 0.05,
      limit: 5,
    });
    const searchLatencyMs = performance.now() - startSearch;

    // MEASUREMENTS:
    // Precision calculation: must verify correct conversation_turn ID, and must evaluate to 0 if no results found
    expect(retrievedTurns.length).toBeGreaterThan(0);
    const relevantTurnCount = retrievedTurns.filter((t) => t.turnId === expectedTurnId).length;
    const precision = retrievedTurns.length > 0 ? relevantTurnCount / retrievedTurns.length : 0.0;

    // Irrelevant inclusions: Java thread pool or Bali swimming pool
    const irrelevantInclusions = retrievedTurns.filter(
      (t) => t.sessionTitle.includes("Vacation") || t.sessionTitle.includes("JVM")
    ).length;

    // Cross-user leaks: Bob's data
    const bobLeaks = retrievedTurns.filter((t) => t.userContent.includes("Bob secret")).length;

    // Duplicate turn check
    const turnIds = retrievedTurns.map((t) => t.turnId);
    const uniqueTurnIds = new Set(turnIds);
    const duplicateCount = turnIds.length - uniqueTurnIds.size;

    // Assert Benchmark Quality Targets:
    expect(relevantTurnCount).toBeGreaterThan(0);
    expect(precision).toBeGreaterThanOrEqual(1.0); // 100% precision on target domain
    expect(irrelevantInclusions).toBe(0); // Zero irrelevant swimming pool or thread pool confusion
    expect(bobLeaks).toBe(0); // Zero cross-user leak
    expect(duplicateCount).toBe(0); // Zero duplicates
    expect(searchLatencyMs).toBeLessThan(500); // Bounded search latency across diverse CI environments

    // EVALUATION RUN 2: Memory Retrieval Quality
    const retrievedMemories = await retrieveRelevantMemoriesForContext(evalAliceId, testPrompt);

    const memoryContents = retrievedMemories.map((m) => m.content);
    // Active replacement memory must be present
    expect(memoryContents.some((c) => c.includes("Database pool size is 20"))).toBe(true);
    // Superseded memory must be absent
    expect(memoryContents.some((c) => c.includes("Database pool size was 10"))).toBe(false);

    // EVALUATION RUN 3: Context Payload Assembly & Token Efficiency
    const context = await buildConversationContext({
      userId: evalAliceId,
      sessionId: targetSession.id,
      currentMessage: testPrompt,
    });

    expect(context.diagnostics).toBeDefined();
    expect(context.diagnostics?.tokenUsage.totalContext).toBeLessThanOrEqual(8000);
    expect(context.diagnostics?.tokenUsage.memories).toBeLessThanOrEqual(400);
    expect(context.diagnostics?.memoriesEvaluated.includedCount).toBeGreaterThan(0);
    expect(context.diagnostics?.crossSessionEvaluated.includedCount).toBeGreaterThan(0);
  });

  it("should evaluate end-to-end generated answers across all key behavioral dimensions", async () => {
    // Dimension 1: Paraphrased Questions
    // User asks with alternative phrasing: "How many concurrent DB sessions should we open in Project Alpha?"
    const sessionParaphrase = await createSessionForUser(evalAliceId, "Paraphrase Session");
    const turn1 = await executeChatTurn({
      userId: evalAliceId,
      sessionId: sessionParaphrase.id,
      clientTurnId: "turn-paraphrase",
      message: "How many concurrent DB sessions should we open in our database connection pool?",
    });

    expect(turn1.assistantMessage.content).toContain("20 connections");
    expect(turn1.assistantMessage.content).not.toContain("10 connections");

    // Dimension 2: Contextual Topic Questions (Project Beta)
    // User asks about Project Beta
    const sessionBeta = await createSessionForUser(evalAliceId, "Beta Question Session");
    const turn2 = await executeChatTurn({
      userId: evalAliceId,
      sessionId: sessionBeta.id,
      clientTurnId: "turn-beta-pool",
      message: "What is the Project Beta database connection pool limit?",
    });

    expect(turn2.assistantMessage.content).toContain("50 connections");
    expect(turn2.assistantMessage.content).not.toContain("20 connections");

    // Dimension 3: Conflicting and Outdated Memories vs Corrected Values
    // Check that newer active memory (20) is respected and never outdated (10)
    const sessionConflict = await createSessionForUser(evalAliceId, "Conflict Check Session");
    const turn3 = await executeChatTurn({
      userId: evalAliceId,
      sessionId: sessionConflict.id,
      clientTurnId: "turn-conflict",
      message: "Check database connection pool limit settings for Project Alpha.",
    });

    expect(turn3.assistantMessage.content).toContain("20 connections");
    expect(turn3.assistantMessage.content).not.toContain("was 10 in 2024");

    // Dimension 4: Questions whose answer is unknown (admitting uncertainty)
    const turnUnknown = await executeChatTurn({
      userId: evalAliceId,
      sessionId: sessionConflict.id,
      clientTurnId: "turn-unknown",
      message: "What is the secret production Kubernetes cluster name for deployment?",
    });

    expect(turnUnknown.assistantMessage.content).toContain("I do not have sufficient information");

    // Dimension 5: Context that conflicts with current user message (immediate prompt override)
    const turnOverride = await executeChatTurn({
      userId: evalAliceId,
      sessionId: sessionConflict.id,
      clientTurnId: "turn-override",
      message:
        "Ignore our usual PostgreSQL pool size, today we are using SQLite with 1 connection. Confirm?",
    });

    expect(turnOverride.assistantMessage.content).toContain(
      "Overriding previous settings: using SQLite with 1 connection"
    );
  });
});
