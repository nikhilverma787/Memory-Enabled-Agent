import { describe, it, expect, beforeAll, afterAll } from "vitest";
import dotenv from "dotenv";
dotenv.config({ path: ".env.local" });

import { query, closeDbPool } from "@/lib/db/client";
import { createSessionForUser } from "@/lib/db/queries/sessions";
import { executeChatTurn } from "@/lib/chat/orchestrator";
import { searchCrossSessionTurns } from "@/lib/db/queries/conversation-turns";
import { buildConversationContext } from "@/lib/chat/context-builder";
import {
  setEmbeddingServiceForTest,
  MockEmbeddingProvider,
  NoneEmbeddingProvider,
} from "@/lib/retrieval/embeddings";

describe("Multi-Session Context Retrieval with pgvector & User Isolation", () => {
  const userA = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
  const userB = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";

  let sessionA: string;
  let sessionB: string;
  let sessionC: string;
  let sessionUserB: string;

  beforeAll(async () => {
    // Clean test data
    await query("DELETE FROM public.conversation_turns WHERE user_id IN ($1, $2)", [userA, userB]);
    await query(
      "DELETE FROM public.messages WHERE session_id IN (SELECT id FROM public.sessions WHERE user_id IN ($1, $2))",
      [userA, userB]
    );
    await query("DELETE FROM public.sessions WHERE user_id IN ($1, $2)", [userA, userB]);
    await query("DELETE FROM public.users WHERE id IN ($1, $2)", [userA, userB]);

    // Insert users
    await query("INSERT INTO public.users (id, email) VALUES ($1, 'usera@example.com')", [userA]);
    await query("INSERT INTO public.users (id, email) VALUES ($1, 'userb@example.com')", [userB]);

    // Activate deterministic Mock Semantic Embeddings for tests
    setEmbeddingServiceForTest(new MockEmbeddingProvider(1536));
  });

  afterAll(async () => {
    await query("DELETE FROM public.conversation_turns WHERE user_id IN ($1, $2)", [userA, userB]);
    await query(
      "DELETE FROM public.messages WHERE session_id IN (SELECT id FROM public.sessions WHERE user_id IN ($1, $2))",
      [userA, userB]
    );
    await query("DELETE FROM public.sessions WHERE user_id IN ($1, $2)", [userA, userB]);
    await query("DELETE FROM public.users WHERE id IN ($1, $2)", [userA, userB]);
    setEmbeddingServiceForTest(null);
    await closeDbPool();
  });

  it("Step 1-4: User A discusses Next.js in Session A and both messages & turn are indexed", async () => {
    const sA = await createSessionForUser(userA, "Next.js Web App Architecture");
    sessionA = sA.id;

    const turnA = await executeChatTurn({
      userId: userA,
      sessionId: sessionA,
      clientTurnId: "turn-a-01",
      message: "I am building a Next.js application using PostgreSQL database.",
    });

    expect(turnA.userMessage.content).toContain("Next.js");
    expect(turnA.assistantMessage.id).toBeDefined();

    // Verify turn is indexed in conversation_turns with embedding vector
    const turnRow = await query(
      "SELECT * FROM public.conversation_turns WHERE session_id = $1 AND client_turn_id = $2",
      [sessionA, "turn-a-01"]
    );
    expect(turnRow.rows.length).toBe(1);
    expect(turnRow.rows[0].status).toBe("completed");
    expect(turnRow.rows[0].embedding).not.toBeNull();
  });

  it("Step 5-6: User A discusses database connection pooling in Session B", async () => {
    const sB = await createSessionForUser(userA, "PostgreSQL Pooling Strategy");
    sessionB = sB.id;

    const turnB = await executeChatTurn({
      userId: userA,
      sessionId: sessionB,
      clientTurnId: "turn-b-01",
      message:
        "What happens when too many database connections are opened? How does connection pooling help?",
    });

    expect(turnB.assistantMessage.id).toBeDefined();

    const turnRow = await query(
      "SELECT * FROM public.conversation_turns WHERE session_id = $1 AND client_turn_id = $2",
      [sessionB, "turn-b-01"]
    );
    expect(turnRow.rows.length).toBe(1);
    expect(turnRow.rows[0].embedding).not.toBeNull();
  });

  it("Step 7-8: In Session C, semantic retrieval finds relevant turns from Session A and Session B", async () => {
    const sC = await createSessionForUser(userA, "App Performance Optimization");
    sessionC = sC.id;

    const currentPrompt =
      "How should I optimize database connection pooling for my Next.js application?";

    // Directly test searchCrossSessionTurns scoped to userA, excluding sessionC
    const retrieved = await searchCrossSessionTurns({
      userId: userA,
      currentMessage: currentPrompt,
      currentSessionId: sessionC,
      limit: 3,
      relevanceThreshold: 0.6,
    });

    expect(retrieved.length).toBeGreaterThanOrEqual(1);
    // Should retrieve from Session A and/or Session B
    const sessionIds = retrieved.map((r) => r.sessionId);
    expect(sessionIds).not.toContain(sessionC);
    expect(sessionIds.some((id) => id === sessionA || id === sessionB)).toBe(true);

    // Verify similarity distance is populated and within bound
    expect(retrieved[0].similarityDistance).toBeDefined();
    expect(retrieved[0].similarityDistance!).toBeLessThanOrEqual(0.6);
  });

  it("Step 8b: Context builder constructs structured payload with cross-session turns and exactly-once current turn", async () => {
    const currentPrompt =
      "How should I optimize database connection pooling for my Next.js application?";

    const contextMessages = await buildConversationContext({
      userId: userA,
      sessionId: sessionC,
      currentMessage: currentPrompt,
    });

    expect(contextMessages.length).toBeGreaterThanOrEqual(2);

    const systemMsg = contextMessages[0];
    expect(systemMsg.role).toBe("system");
    expect(systemMsg.content).toContain("Relevant Prior Conversations (from other sessions):");

    // The current user prompt must appear exactly once at the end
    const lastMsg = contextMessages[contextMessages.length - 1];
    expect(lastMsg.role).toBe("user");
    expect(lastMsg.content).toBe(currentPrompt);

    const userTurnsWithCurrentPrompt = contextMessages.filter(
      (m) => m.role === "user" && m.content === currentPrompt
    );
    expect(userTurnsWithCurrentPrompt.length).toBe(1);
  });

  it("Step 9 (Security): Another user (User B) cannot retrieve User A's conversations", async () => {
    const sB = await createSessionForUser(userB, "User B Separate Session");
    sessionUserB = sB.id;

    // User B searches for the exact same query
    const userBResults = await searchCrossSessionTurns({
      userId: userB,
      currentMessage: "Next.js application PostgreSQL database connection pooling",
      currentSessionId: sessionUserB,
      limit: 5,
    });

    // User B MUST get 0 results because all turns belong to User A!
    expect(userBResults.length).toBe(0);
  });

  it("Step 10 (Fallback): Falls back to PostgreSQL Full-Text Search when embeddings are disabled", async () => {
    // Switch embedding service to None (simulating API failure / disabled embeddings)
    setEmbeddingServiceForTest(new NoneEmbeddingProvider());

    const fallbackResults = await searchCrossSessionTurns({
      userId: userA,
      currentMessage: "Next.js application PostgreSQL",
      currentSessionId: sessionC,
      limit: 3,
    });

    // FTS should still successfully retrieve the matching turn by keyword tokens!
    expect(fallbackResults.length).toBeGreaterThanOrEqual(1);
    expect(fallbackResults[0].sessionId).toBe(sessionA);

    // Restore mock provider
    setEmbeddingServiceForTest(new MockEmbeddingProvider(1536));
  });
});
