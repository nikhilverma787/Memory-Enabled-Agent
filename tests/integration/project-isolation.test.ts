import { describe, it, expect, beforeEach, beforeAll, afterAll } from "vitest";
import { query } from "@/lib/db/client";
import { createSessionForUser } from "@/lib/db/queries/sessions";
import { insertUserMessage, insertAssistantMessage } from "@/lib/db/queries/messages";
import {
  indexConversationTurn,
  searchCrossSessionTurns,
} from "@/lib/db/queries/conversation-turns";
import { createMemoryForUser, retrieveRelevantMemoriesForContext } from "@/lib/db/queries/memories";
import { buildConversationContext } from "@/lib/chat/context-builder";
import { setEmbeddingServiceForTest, MockEmbeddingProvider } from "@/lib/retrieval/embeddings";

describe("Strict User Context Isolation & Cross-Session Retrieval", () => {
  const aliceUserId = "88881111-8888-8888-8888-111111111111";
  const bobUserId = "88882222-8888-8888-8888-222222222222";

  beforeAll(() => {
    setEmbeddingServiceForTest(new MockEmbeddingProvider(1536));
  });

  afterAll(() => {
    setEmbeddingServiceForTest(null);
  });

  beforeEach(async () => {
    // Clean up test data for Alice and Bob
    await query("DELETE FROM public.conversation_turns WHERE user_id IN ($1, $2)", [
      aliceUserId,
      bobUserId,
    ]);
    await query(
      "DELETE FROM public.messages WHERE session_id IN (SELECT id FROM public.sessions WHERE user_id IN ($1, $2))",
      [aliceUserId, bobUserId]
    );
    await query("DELETE FROM public.memories WHERE user_id IN ($1, $2)", [aliceUserId, bobUserId]);
    await query("DELETE FROM public.sessions WHERE user_id IN ($1, $2)", [aliceUserId, bobUserId]);
    await query("DELETE FROM public.users WHERE id IN ($1, $2)", [aliceUserId, bobUserId]);

    // Insert test users
    await query(
      "INSERT INTO public.users (id, email) VALUES ($1, 'alice.proj@test.internal'), ($2, 'bob.proj@test.internal') ON CONFLICT DO NOTHING",
      [aliceUserId, bobUserId]
    );
  });

  it("should isolate Alice conversation history from Bob queries", async () => {
    // Alice creates Session 1 and discusses PostgreSQL
    const sessionAlice1 = await createSessionForUser(aliceUserId, "Alice Database Setup");
    const uMsgAlice = await insertUserMessage(
      sessionAlice1.id,
      "Configuring PostgreSQL pool size to 20 connections",
      "alice-t1"
    );
    const aMsgAlice = await insertAssistantMessage(
      sessionAlice1.id,
      "Noted. Database pool size is set to 20.",
      "mock",
      "mock-model",
      undefined,
      {},
      "completed",
      uMsgAlice.id
    );
    await indexConversationTurn({
      userId: aliceUserId,
      sessionId: sessionAlice1.id,
      clientTurnId: "alice-t1",
      userMessageId: uMsgAlice.id,
      assistantMessageId: aMsgAlice.id,
      userContent: uMsgAlice.content,
      assistantContent: aMsgAlice.content,
    });

    // Bob creates Session 1 and asks about database setup
    const sessionBob1 = await createSessionForUser(bobUserId, "Bob DB Query");
    const turnsRetrievedBob = await searchCrossSessionTurns({
      userId: bobUserId,
      currentMessage: "What is our database connection pool size?",
      currentSessionId: sessionBob1.id,
    });

    // Bob should retrieve 0 turns from Alice
    expect(turnsRetrievedBob.length).toBe(0);

    // Alice creates Session 2 and asks about database setup
    const sessionAlice2 = await createSessionForUser(aliceUserId, "Alice Query Session");
    const turnsRetrievedAlice = await searchCrossSessionTurns({
      userId: aliceUserId,
      currentMessage: "What is our database connection pool size?",
      currentSessionId: sessionAlice2.id,
    });

    // Alice should retrieve her own past turn
    expect(turnsRetrievedAlice.length).toBeGreaterThan(0);
    expect(turnsRetrievedAlice[0].userContent).toContain("PostgreSQL pool size to 20");
  });

  it("should isolate Alice memories from Bob context", async () => {
    // Alice creates a secret memory
    await createMemoryForUser(aliceUserId, "Alice private deployment key is secret_alice_999", {
      category: "global",
    });

    // Bob asks for deployment keys
    const bobMemories = await retrieveRelevantMemoriesForContext(
      bobUserId,
      "What is our private deployment key?"
    );

    expect(bobMemories.length).toBe(0);

    // Full context build for Bob
    const sessionBob = await createSessionForUser(bobUserId, "Bob Session");
    const bobContext = await buildConversationContext({
      userId: bobUserId,
      sessionId: sessionBob.id,
      currentMessage: "What is our private deployment key?",
    });

    const promptText = JSON.stringify(bobContext);
    expect(promptText).not.toContain("secret_alice_999");
  });

  it("should retrieve relevant memories across sessions for the same user", async () => {
    // Alice creates preference memory
    await createMemoryForUser(aliceUserId, "Always respond in concise technical bullet points", {
      category: "global",
    });

    const sessionAlice = await createSessionForUser(aliceUserId, "General Session");
    const context = await buildConversationContext({
      userId: aliceUserId,
      sessionId: sessionAlice.id,
      currentMessage: "Please give me a concise response about architecture",
    });

    const promptText = JSON.stringify(context);
    expect(promptText).toContain("concise technical bullet points");
  });

  it("prevents multi-tenant vector crowd-out when dozens of other users have closer or identical vectors", async () => {
    const sharedText = "We use PostgreSQL with pgvector HNSW for database storage";
    const distractorIds: string[] = [];

    try {
      // Seed 35 other users with vectors matching the query (exceeds old global candidate cap of 25)
      for (let i = 0; i < 35; i++) {
        const uid = `99990000-0000-0000-0000-${String(i).padStart(12, "0")}`;
        distractorIds.push(uid);
        await query(
          "INSERT INTO public.users (id, email) VALUES ($1, $2) ON CONFLICT DO NOTHING",
          [uid, `tenant_${i}@test.internal`]
        );
        await createMemoryForUser(uid, sharedText, { category: "global" });
      }

      // Alice stores an unrelated wording that shares the same mock vector cluster as the query
      await createMemoryForUser(aliceUserId, "Database engine preference: postgresql", {
        category: "global",
      });

      const memories = await retrieveRelevantMemoriesForContext(aliceUserId, sharedText, {
        maxGlobal: 3,
        maxContextual: 3,
      });

      expect(memories.length).toBeGreaterThan(0);
      expect(memories.some((m) => m.content.includes("postgresql"))).toBe(true);
    } finally {
      if (distractorIds.length > 0) {
        await query("DELETE FROM public.memories WHERE user_id = ANY($1::uuid[])", [
          distractorIds,
        ]);
        await query("DELETE FROM public.users WHERE id = ANY($1::uuid[])", [distractorIds]);
      }
    }
  });
});
