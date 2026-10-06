import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import dotenv from "dotenv";
dotenv.config({ path: ".env.local" });

import { query, closeDbPool } from "@/lib/db/client";
import {
  indexConversationTurn,
  searchCrossSessionTurns,
} from "@/lib/db/queries/conversation-turns";
import { createSessionForUser } from "@/lib/db/queries/sessions";
import { insertUserMessage, insertAssistantMessage } from "@/lib/db/queries/messages";
import { executeChatTurn } from "@/lib/chat/orchestrator";
import {
  setEmbeddingServiceForTest,
  MockEmbeddingProvider,
  EmbeddingService,
} from "@/lib/retrieval/embeddings";

describe("MVP Inline Indexing, pgvector Storage, and Error Resilience", () => {
  const testUserId = "c1c1c1c1-c1c1-c1c1-c1c1-c1c1c1c1c1c1";
  let sessionId: string;

  beforeAll(async () => {
    await query("DELETE FROM public.conversation_turns WHERE user_id = $1", [testUserId]);
    await query(
      "DELETE FROM public.messages WHERE session_id IN (SELECT id FROM public.sessions WHERE user_id = $1)",
      [testUserId]
    );
    await query("DELETE FROM public.sessions WHERE user_id = $1", [testUserId]);
    await query("DELETE FROM public.users WHERE id = $1", [testUserId]);

    await query("INSERT INTO public.users (id, email) VALUES ($1, 'inline_test@example.com')", [
      testUserId,
    ]);
    const session = await createSessionForUser(testUserId, "Inline Indexing Session");
    sessionId = session.id;
  });

  afterAll(async () => {
    await query("DELETE FROM public.conversation_turns WHERE user_id = $1", [testUserId]);
    await query(
      "DELETE FROM public.messages WHERE session_id IN (SELECT id FROM public.sessions WHERE user_id = $1)",
      [testUserId]
    );
    await query("DELETE FROM public.sessions WHERE user_id = $1", [testUserId]);
    await query("DELETE FROM public.users WHERE id = $1", [testUserId]);
    setEmbeddingServiceForTest(null);
    await closeDbPool();
  });

  beforeEach(() => {
    setEmbeddingServiceForTest(new MockEmbeddingProvider(1536));
  });

  it("should successfully generate inline embedding and persist native 1536-dim vector", async () => {
    const userMsg = await insertUserMessage(
      sessionId,
      "How do we configure database connection pooling?",
      "turn-success-1"
    );
    const asstMsg = await insertAssistantMessage(
      sessionId,
      "We recommend setting connection pool size to 20.",
      "mock",
      "mock-model",
      undefined,
      {},
      "completed",
      userMsg.id
    );

    const turnId = await indexConversationTurn({
      userId: testUserId,
      sessionId,
      clientTurnId: "turn-success-1",
      userMessageId: userMsg.id,
      assistantMessageId: asstMsg.id,
      userContent: userMsg.content,
      assistantContent: asstMsg.content,
    });

    expect(turnId).toBeTruthy();

    const turnRow = await query<{
      status: string;
      embedding_model: string;
      embedding_len: number;
      has_vector: boolean;
    }>(
      `SELECT status,
              embedding_model,
              array_length(embedding, 1) AS embedding_len,
              (embedding_vec IS NOT NULL) AS has_vector
       FROM public.conversation_turns
       WHERE id = $1`,
      [turnId]
    );

    expect(turnRow.rows[0].status).toBe("completed");
    expect(turnRow.rows[0].embedding_model).toBe(
      process.env.EMBEDDING_MODEL || "text-embedding-3-small"
    );
    expect(turnRow.rows[0].embedding_len).toBe(1536);
    expect(turnRow.rows[0].has_vector).toBe(true);
  });

  it("should prevent duplicate indexing on identical (session_id, client_turn_id)", async () => {
    const userMsg = await insertUserMessage(
      sessionId,
      "Updated content for idempotency check",
      "turn-idempotent-1"
    );
    const asstMsg = await insertAssistantMessage(
      sessionId,
      "First assistant response",
      "mock",
      "mock-model",
      undefined,
      {},
      "completed",
      userMsg.id
    );

    const firstId = await indexConversationTurn({
      userId: testUserId,
      sessionId,
      clientTurnId: "turn-idempotent-1",
      userMessageId: userMsg.id,
      assistantMessageId: asstMsg.id,
      userContent: "Initial question",
      assistantContent: "Initial answer",
    });

    // Re-index with updated content under the same client_turn_id
    const secondId = await indexConversationTurn({
      userId: testUserId,
      sessionId,
      clientTurnId: "turn-idempotent-1",
      userMessageId: userMsg.id,
      assistantMessageId: asstMsg.id,
      userContent: "Updated question",
      assistantContent: "Updated answer",
    });

    expect(firstId).toBe(secondId);

    // Verify row count is exactly 1 for this client_turn_id
    const countRes = await query<{ count: string }>(
      `SELECT count(*) FROM public.conversation_turns WHERE session_id = $1 AND client_turn_id = 'turn-idempotent-1'`,
      [sessionId]
    );
    expect(Number(countRes.rows[0].count)).toBe(1);
  });

  it("should handle HTTP 429 rate limit error gracefully and record status='failed' with no fake vector", async () => {
    class RateLimitedEmbeddingService implements EmbeddingService {
      getDimensions() {
        return 1536;
      }
      async generateEmbedding(): Promise<number[] | null> {
        throw new Error("HTTP 429 Too Many Requests: Rate limit exceeded");
      }
    }
    setEmbeddingServiceForTest(new RateLimitedEmbeddingService());

    const userMsg = await insertUserMessage(sessionId, "Query that causes 429", "turn-429-1");
    const asstMsg = await insertAssistantMessage(
      sessionId,
      "Answer before rate limit error",
      "mock",
      "mock-model",
      undefined,
      {},
      "completed",
      userMsg.id
    );

    const turnId = await indexConversationTurn({
      userId: testUserId,
      sessionId,
      clientTurnId: "turn-429-1",
      userMessageId: userMsg.id,
      assistantMessageId: asstMsg.id,
      userContent: userMsg.content,
      assistantContent: asstMsg.content,
    });

    expect(turnId).toBeTruthy();

    const inDb = await query<{
      status: string;
      embedding: number[] | null;
      has_vector: boolean;
      last_error: string;
    }>(
      `SELECT status, embedding, (embedding_vec IS NOT NULL) AS has_vector, last_error
       FROM public.conversation_turns
       WHERE id = $1`,
      [turnId]
    );

    expect(inDb.rows[0].status).toBe("failed");
    expect(inDb.rows[0].embedding).toBeNull();
    expect(inDb.rows[0].has_vector).toBe(false);
    expect(inDb.rows[0].last_error).toContain("429 Too Many Requests");
  });

  it("should handle network timeout gracefully without throwing or breaking chat", async () => {
    class TimeoutEmbeddingService implements EmbeddingService {
      getDimensions() {
        return 1536;
      }
      async generateEmbedding(): Promise<number[] | null> {
        throw new Error("Connection timed out after 5000ms");
      }
    }
    setEmbeddingServiceForTest(new TimeoutEmbeddingService());

    const userMsg = await insertUserMessage(sessionId, "Query that times out", "turn-timeout-1");
    const asstMsg = await insertAssistantMessage(
      sessionId,
      "Answer when embedding times out",
      "mock",
      "mock-model",
      undefined,
      {},
      "completed",
      userMsg.id
    );

    const turnId = await indexConversationTurn({
      userId: testUserId,
      sessionId,
      clientTurnId: "turn-timeout-1",
      userMessageId: userMsg.id,
      assistantMessageId: asstMsg.id,
      userContent: userMsg.content,
      assistantContent: asstMsg.content,
    });

    expect(turnId).toBeTruthy();

    const inDb = await query<{ status: string; last_error: string }>(
      `SELECT status, last_error FROM public.conversation_turns WHERE id = $1`,
      [turnId]
    );

    expect(inDb.rows[0].status).toBe("failed");
    expect(inDb.rows[0].last_error).toContain("timed out");
  });

  it("should preserve conversation persistence in orchestrator even when embedding fails", async () => {
    class FailingEmbeddingService implements EmbeddingService {
      getDimensions() {
        return 1536;
      }
      async generateEmbedding(): Promise<number[] | null> {
        throw new Error("OpenAI Embedding endpoint 500 Internal Server Error");
      }
    }
    setEmbeddingServiceForTest(new FailingEmbeddingService());

    // Execute full chat turn through orchestrator
    const result = await executeChatTurn({
      userId: testUserId,
      sessionId,
      message: "Will my message persist if embeddings fail?",
      clientTurnId: "turn-orch-resilience",
    });

    // Chat turn completed successfully
    expect(result).toBeDefined();
    expect(result.userMessage.content).toBe("Will my message persist if embeddings fail?");
    expect(result.assistantMessage.content).toBeTruthy();

    // Verify user and assistant messages exist in database
    const msgCheck = await query<{ count: string }>(
      `SELECT count(*) FROM public.messages WHERE session_id = $1 AND client_turn_id = 'turn-orch-resilience'`,
      [sessionId]
    );
    expect(Number(msgCheck.rows[0].count)).toBe(1);

    // Verify turn is marked as failed without breaking the conversation
    const turnCheck = await query<{ status: string; last_error: string }>(
      `SELECT status, last_error FROM public.conversation_turns WHERE session_id = $1 AND client_turn_id = 'turn-orch-resilience'`,
      [sessionId]
    );
    expect(turnCheck.rows[0].status).toBe("failed");
    expect(turnCheck.rows[0].last_error).toContain("500 Internal Server Error");
  });

  it("should fall back to full-text search when embedding is disabled or unavailable", async () => {
    // Re-index a completed turn with mock embeddings
    setEmbeddingServiceForTest(new MockEmbeddingProvider(1536));
    const userMsg = await insertUserMessage(
      sessionId,
      "Redis caching with high availability",
      "turn-fts-1"
    );
    const asstMsg = await insertAssistantMessage(
      sessionId,
      "Redis sentinel or cluster mode provides failover",
      "mock",
      "mock-model",
      undefined,
      {},
      "completed",
      userMsg.id
    );

    await indexConversationTurn({
      userId: testUserId,
      sessionId,
      clientTurnId: "turn-fts-1",
      userMessageId: userMsg.id,
      assistantMessageId: asstMsg.id,
      userContent: userMsg.content,
      assistantContent: asstMsg.content,
    });

    // Create Session 2 to search from
    const session2 = await createSessionForUser(testUserId, "Session 2");

    // Disable embeddings to trigger FTS fallback
    class DisabledEmbeddingService implements EmbeddingService {
      getDimensions() {
        return 1536;
      }
      async generateEmbedding(): Promise<number[] | null> {
        return null;
      }
    }
    setEmbeddingServiceForTest(new DisabledEmbeddingService());

    const searchResults = await searchCrossSessionTurns({
      userId: testUserId,
      currentMessage: "Redis sentinel failover",
      currentSessionId: session2.id,
    });

    expect(searchResults.length).toBeGreaterThanOrEqual(1);
    expect(searchResults[0].retrievalMethod).toBe("keyword");
    expect(searchResults[0].sessionId).toBe(sessionId);
  });
});
