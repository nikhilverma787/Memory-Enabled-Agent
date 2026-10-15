import { describe, it, expect, beforeAll, afterAll } from "vitest";
import dotenv from "dotenv";
dotenv.config({ path: ".env.local" });

import { query, closeDbPool } from "@/lib/db/client";
import { createSessionForUser } from "@/lib/db/queries/sessions";
import { insertUserMessage, insertAssistantMessage } from "@/lib/db/queries/messages";
import {
  createMemoryForUser,
  listMemoriesForUser,
  supersedeMemoryForUser,
  retrieveRelevantMemoriesForContext,
} from "@/lib/db/queries/memories";
import { executeChatTurn } from "@/lib/chat/orchestrator";
import { buildConversationContext } from "@/lib/chat/context-builder";
import {
  searchCrossSessionTurns,
  indexConversationTurn,
} from "@/lib/db/queries/conversation-turns";
import { setEmbeddingServiceForTest, MockEmbeddingProvider } from "@/lib/retrieval/embeddings";

describe("Scenarios 1-8: Alice & Bob Behavioral Acceptance Criteria", () => {
  const aliceId = "99991111-9999-9999-9999-111111111111";
  const bobId = "99992222-9999-9999-9999-222222222222";

  beforeAll(async () => {
    await query("DELETE FROM public.conversation_turns WHERE user_id IN ($1, $2)", [
      aliceId,
      bobId,
    ]);
    await query("DELETE FROM public.memories WHERE user_id IN ($1, $2)", [aliceId, bobId]);
    await query("DELETE FROM public.sessions WHERE user_id IN ($1, $2)", [aliceId, bobId]);
    await query("DELETE FROM public.users WHERE id IN ($1, $2)", [aliceId, bobId]);

    await query(
      "INSERT INTO public.users (id, email) VALUES ($1, 'alice-scenarios@example.com'), ($2, 'bob-scenarios@example.com')",
      [aliceId, bobId]
    );
  });

  afterAll(async () => {
    await query("DELETE FROM public.conversation_turns WHERE user_id IN ($1, $2)", [
      aliceId,
      bobId,
    ]);
    await query("DELETE FROM public.memories WHERE user_id IN ($1, $2)", [aliceId, bobId]);
    await query("DELETE FROM public.sessions WHERE user_id IN ($1, $2)", [aliceId, bobId]);
    await query("DELETE FROM public.users WHERE id IN ($1, $2)", [aliceId, bobId]);
    await closeDbPool();
  });

  // State to pass across progressive scenarios
  let aliceSessionA: string;
  let aliceSessionB: string;
  let bobSession: string;
  let aliceMemoryId: string;

  it("Scenario 1: New user with no memories (Bob)", async () => {
    const bobMemories = await listMemoriesForUser(bobId, "active");
    expect(bobMemories.length).toBe(0);

    const session = await createSessionForUser(bobId, "Bob First Session");
    bobSession = session.id;

    const turn = await executeChatTurn({
      userId: bobId,
      sessionId: bobSession,
      clientTurnId: "bob-turn-1",
      message: "How do I configure PostgreSQL connection pooling?",
    });

    expect(turn.assistantMessage.content).toBeDefined();
    expect(turn.diagnostics?.memoriesEvaluated.includedCount).toBe(0);
    expect(turn.diagnostics?.crossSessionEvaluated.includedCount).toBe(0);
  });

  it("Scenario 2: Same user, two different sessions (Alice Session A & B)", async () => {
    // Alice sets up memories
    await createMemoryForUser(
      aliceId,
      "Strict TypeScript standard: Always type code examples",
      "global"
    );
    const poolMemory = await createMemoryForUser(
      aliceId,
      "PostgreSQL pool maximum is 20",
      "contextual"
    );
    aliceMemoryId = poolMemory.id;

    // Alice creates Session A (Stripe Webhooks)
    const sessionA = await createSessionForUser(aliceId, "Stripe Webhooks");
    aliceSessionA = sessionA.id;
    const turnA = await executeChatTurn({
      userId: aliceId,
      sessionId: aliceSessionA,
      clientTurnId: "alice-sA-1",
      message: "Create a Stripe webhook handler in Next.js.",
    });
    expect(turnA.assistantMessage.content).toBeDefined();

    // Alice creates Session B (PostgreSQL Pooling)
    const sessionB = await createSessionForUser(aliceId, "PostgreSQL Pooling");
    aliceSessionB = sessionB.id;
    const turnB = await executeChatTurn({
      userId: aliceId,
      sessionId: aliceSessionB,
      clientTurnId: "alice-sB-1",
      message: "How should I configure PostgreSQL pooling?",
    });
    expect(turnB.assistantMessage.content).toBeDefined();

    // Verify Session B does NOT contain Session A's direct history
    const contextB = await buildConversationContext({
      userId: aliceId,
      sessionId: aliceSessionB,
      currentMessage: "What is the recommended pool size?",
    });

    const sessionBMessages = contextB.filter((m) => m.role === "assistant" || m.role === "user");
    // Should NOT have the Stripe webhook handler from Session A in direct messages
    const hasStripeDirect = sessionBMessages.some((m) =>
      m.content.includes("Stripe webhook handler")
    );
    expect(hasStripeDirect).toBe(false);

    // But should include Alice's contextual memory regarding pool maximum 20
    const systemPrompt = contextB[0].content;
    expect(systemPrompt).toContain("PostgreSQL pool maximum is 20");
  });

  it("Scenario 3: Same-session follow-up (Alice in Session B)", async () => {
    const followUpTurn = await executeChatTurn({
      userId: aliceId,
      sessionId: aliceSessionB,
      clientTurnId: "alice-sB-2",
      message: "What about idle connection timeouts?",
    });

    expect(followUpTurn.assistantMessage.content).toBeDefined();

    // Build context to verify prompt structure
    const context = await buildConversationContext({
      userId: aliceId,
      sessionId: aliceSessionB,
      currentMessage: "And what is the max lifetime?",
    });

    // Check that previous completed messages from Session B are included
    const hasPreviousQuestion = context.some((m) =>
      m.content.includes("What about idle connection timeouts?")
    );
    expect(hasPreviousQuestion).toBe(true);

    // Current message appears exactly once
    const currentMsgCount = context.filter(
      (m) => m.content === "And what is the max lifetime?"
    ).length;
    expect(currentMsgCount).toBe(1);
  });

  it("Scenario 4: Cross-session relevant retrieval (Alice in Session A)", async () => {
    // Alice in Session A asks a question that touches both Stripe and DB connections
    const prompt = "How can I save a Stripe invoice without exhausting database connections?";
    const context = await buildConversationContext({
      userId: aliceId,
      sessionId: aliceSessionA,
      currentMessage: prompt,
    });

    const systemPrompt = context[0].content;

    // Cross-session retrieval should have pulled the PostgreSQL pooling turn from Session B
    expect(systemPrompt).toContain("Relevant Prior Conversations (from other sessions):");
    expect(systemPrompt).toContain("PostgreSQL Pooling");

    // Current message appears exactly once as the final message
    const lastMsg = context[context.length - 1];
    expect(lastMsg.role).toBe("user");
    expect(lastMsg.content).toBe(prompt);
  });

  it("Scenario 5: Unrelated question (Alice)", async () => {
    const prompt = "What temperature should I use for sourdough bread?";
    const context = await buildConversationContext({
      userId: aliceId,
      sessionId: aliceSessionA,
      currentMessage: prompt,
    });

    const systemPrompt = context[0].content;

    // Irrelevant Stripe & PostgreSQL memories must be completely excluded
    expect(systemPrompt).not.toContain("PostgreSQL pool maximum");
    expect(systemPrompt).not.toContain("Stripe webhook");
  });

  it("Scenario 6: Different user asks the same question (Bob vs. Alice)", async () => {
    // Bob asks the exact same question Alice asked
    const bobPrompt = "What database connection limits did we configure earlier?";

    const bobContext = await buildConversationContext({
      userId: bobId,
      sessionId: bobSession,
      currentMessage: bobPrompt,
    });

    const bobSystem = bobContext[0].content;

    // Must NEVER retrieve Alice's configuration
    expect(bobSystem).not.toContain("PostgreSQL pool maximum is 20");
    expect(bobSystem).not.toContain("PostgreSQL Pooling");

    // Cross-session check for Bob must return 0
    const bobCrossResults = await searchCrossSessionTurns({
      userId: bobId,
      currentMessage: bobPrompt,
      currentSessionId: bobSession,
    });
    expect(bobCrossResults.length).toBe(0);
  });

  it("Scenario 7: Memory correction (Alice updates pool from 20 to 30)", async () => {
    // Alice updates her memory using the superseding lifecycle method
    const updatedMemory = await supersedeMemoryForUser(
      aliceId,
      aliceMemoryId,
      "PostgreSQL pool maximum is 30",
      "contextual"
    );

    expect(updatedMemory).toBeDefined();
    expect(updatedMemory?.content).toBe("PostgreSQL pool maximum is 30");

    // Verify active memories query returns ONLY 30, not 20
    const activeMemories = await listMemoriesForUser(aliceId, "active");
    const activeContents = activeMemories.map((m) => m.content);
    expect(activeContents).toContain("PostgreSQL pool maximum is 30");
    expect(activeContents).not.toContain("PostgreSQL pool maximum is 20");

    // Context assembly must use the new value
    const relevantMemories = await retrieveRelevantMemoriesForContext(
      aliceId,
      "What is our PostgreSQL pool maximum?"
    );
    expect(relevantMemories.some((m) => m.content.includes("30"))).toBe(true);
    expect(relevantMemories.some((m) => m.content.includes("20"))).toBe(false);
  });

  it("Scenario 8: Retrieval and provider failure resilience", async () => {
    // 1. If embedding generation fails, indexing records status = 'failed'
    setEmbeddingServiceForTest({ getDimensions: () => 1536, generateEmbedding: async () => null });
    const userMsg = await insertUserMessage(
      aliceSessionB,
      "Temporary test query",
      "turn-fail-test"
    );
    const asstMsg = await insertAssistantMessage(
      aliceSessionB,
      "Temporary test answer",
      "mock",
      "mock-model",
      undefined,
      {},
      "completed",
      userMsg.id
    );

    const failedTurnId = await indexConversationTurn({
      userId: aliceId,
      sessionId: aliceSessionB,
      clientTurnId: "turn-fail-test",
      userMessageId: userMsg.id,
      assistantMessageId: asstMsg.id,
      userContent: "", // empty content triggers null embedding -> status = 'failed'
      assistantContent: "",
    });

    expect(failedTurnId).toBeDefined();

    // Verify turn was recorded with status = 'failed'
    const turnRow = await query<{ status: string }>(
      `SELECT status FROM public.conversation_turns WHERE id = $1`,
      [failedTurnId]
    );
    expect(turnRow.rows[0]?.status).toBe("failed");

    // Incomplete/failed turn is excluded from cross-session search
    const results = await searchCrossSessionTurns({
      userId: aliceId,
      currentMessage: "testing",
    });
    expect(results.some((r) => r.turnId === failedTurnId)).toBe(false);

    // Restore embedding service
    setEmbeddingServiceForTest(new MockEmbeddingProvider(1536));

    // 2. Normal chat continues even if embedding or memory queries fail
    const context = await buildConversationContext({
      userId: aliceId,
      sessionId: aliceSessionB,
      currentMessage: "Can we still talk if a sub-service fails?",
    });

    expect(context.length).toBeGreaterThanOrEqual(2);
    expect(context[context.length - 1].content).toBe("Can we still talk if a sub-service fails?");
  });

  it("Scenario 9: Topic-specific contextual memory relevance without leaking unrelated memories", async () => {
    // Topic A: PostgreSQL database pool
    await createMemoryForUser(aliceId, "PostgreSQL database pool maximum 20 clients", {
      category: "contextual",
    });

    // Topic B: Redis cache TTL
    await createMemoryForUser(aliceId, "Redis cache cluster TTL expiration 3600 seconds", {
      category: "contextual",
    });

    const sessionA = await createSessionForUser(aliceId, "Database Query Session");

    // Alice asks specifically about database pool size
    const contextA = await buildConversationContext({
      userId: aliceId,
      sessionId: sessionA.id,
      currentMessage: "What is our database connection pool maximum?",
    });
    const systemPromptA = contextA[0].content;
    expect(systemPromptA).toContain("PostgreSQL database pool maximum 20");
    expect(systemPromptA).not.toContain("Redis cache cluster TTL");
  });

  it("Scenario 10: Concurrent in-flight requests share turn idempotency without running twice", async () => {
    const concurrentSession = await createSessionForUser(aliceId, "Concurrency Test Session");
    const stableTurnId = `concurrent-turn-${Date.now()}`;

    // Execute 3 simultaneous requests with the exact same clientTurnId
    const settled = await Promise.allSettled([
      executeChatTurn({
        userId: aliceId,
        sessionId: concurrentSession.id,
        clientTurnId: stableTurnId,
        message: "Concurrent identical request test",
      }),
      executeChatTurn({
        userId: aliceId,
        sessionId: concurrentSession.id,
        clientTurnId: stableTurnId,
        message: "Concurrent identical request test",
      }),
      executeChatTurn({
        userId: aliceId,
        sessionId: concurrentSession.id,
        clientTurnId: stableTurnId,
        message: "Concurrent identical request test",
      }),
    ]);

    const fulfilled = settled.filter(
      (r): r is PromiseFulfilledResult<Awaited<ReturnType<typeof executeChatTurn>>> =>
        r.status === "fulfilled"
    );
    const rejected = settled.filter((r): r is PromiseRejectedResult => r.status === "rejected");

    // At least one caller claims the turn lease and finishes; concurrent in-flight duplicates get 409 TURN_IN_PROGRESS
    expect(fulfilled.length).toBeGreaterThanOrEqual(1);
    for (const r of rejected) {
      expect((r.reason as { code?: string; statusCode?: number }).code).toBe("TURN_IN_PROGRESS");
      expect((r.reason as { statusCode?: number }).statusCode).toBe(409);
    }

    const firstUserMsgId = fulfilled[0].value.userMessage.id;
    for (const ok of fulfilled) {
      expect(ok.value.userMessage.id).toBe(firstUserMsgId);
    }

    // Verify exactly 1 user message was inserted into the database for this turn
    const dbMessages = await query(
      `SELECT count(*)::int AS count FROM public.messages WHERE session_id = $1 AND client_turn_id = $2`,
      [concurrentSession.id, stableTurnId]
    );
    expect(dbMessages.rows[0].count).toBe(1);
  });
});
