import { describe, it, expect, beforeAll, afterAll } from "vitest";
import dotenv from "dotenv";
dotenv.config({ path: ".env.local" });

import { query, closeDbPool } from "@/lib/db/client";
import { createSessionForUser } from "@/lib/db/queries/sessions";
import { createMemoryForUser, searchUserMemories } from "@/lib/db/queries/memories";
import {
  insertUserMessage,
  insertAssistantMessage,
  listMessagesForSession,
} from "@/lib/db/queries/messages";
import { searchUserHistory } from "@/lib/retrieval/history-search";
import { buildConversationContext } from "@/lib/chat/context-builder";
import { estimateTokens, estimateMessagesTokens } from "@/lib/chat/token-budget";
import { executeChatTurn } from "@/lib/chat/orchestrator";

describe("LLM Retrieval Logic & Payload Inspector", () => {
  const aliceUserId = "aaaa1111-1111-1111-1111-111111111111";
  const bobUserId = "bbbb2222-2222-2222-2222-222222222222";

  let alicePastSessionId: string;
  let aliceCurrentSessionId: string;
  let bobPrivateSessionId: string;

  beforeAll(async () => {
    // Clean up test data
    await query(
      "DELETE FROM public.messages WHERE session_id IN (SELECT id FROM public.sessions WHERE user_id IN ($1, $2))",
      [aliceUserId, bobUserId]
    );
    await query("DELETE FROM public.memories WHERE user_id IN ($1, $2)", [aliceUserId, bobUserId]);
    await query("DELETE FROM public.sessions WHERE user_id IN ($1, $2)", [aliceUserId, bobUserId]);
    await query("DELETE FROM public.users WHERE id IN ($1, $2)", [aliceUserId, bobUserId]);

    // Create users
    await query(
      "INSERT INTO public.users (id, email) VALUES ($1, 'alice@example.com'), ($2, 'bob@example.com')",
      [aliceUserId, bobUserId]
    );

    // 1. Create Alice's Long-Term Memories in PostgreSQL
    await createMemoryForUser(
      aliceUserId,
      "Alice is an experienced TypeScript and PostgreSQL backend developer."
    );
    await createMemoryForUser(
      aliceUserId,
      "Alice prefers concise code snippets with typed interfaces."
    );

    // 2. Create Alice's Past Session in PostgreSQL
    const pastSession = await createSessionForUser(aliceUserId, "PostgreSQL Index Optimization");
    alicePastSessionId = pastSession.id;
    await insertUserMessage(
      alicePastSessionId,
      "How do I optimize database indexes for full-text search in PostgreSQL?"
    );
    await insertAssistantMessage(
      alicePastSessionId,
      "Use GIN indexes on to_tsvector('english', column_name) for fast full-text search queries.",
      "mock",
      "mock-model"
    );

    // 3. Create Bob's Private Session in PostgreSQL (to verify isolation)
    const bobSession = await createSessionForUser(bobUserId, "Bob's Secret Database Keys");
    bobPrivateSessionId = bobSession.id;
    await insertUserMessage(
      bobPrivateSessionId,
      "Secret database keys and PostgreSQL full-text search credentials for Bob"
    );
    await insertAssistantMessage(
      bobPrivateSessionId,
      "Do not share these credentials with Alice.",
      "mock",
      "mock-model"
    );

    // 4. Create Alice's Current Active Session
    const currentSession = await createSessionForUser(aliceUserId, "Current Architecture Chat");
    aliceCurrentSessionId = currentSession.id;
    await insertUserMessage(
      aliceCurrentSessionId,
      "Hi! I am starting a new conversational AI project."
    );
    await insertAssistantMessage(
      aliceCurrentSessionId,
      "Welcome Alice! I am ready to help you build your conversational AI project.",
      "mock",
      "mock-model"
    );
  });

  afterAll(async () => {
    await query(
      "DELETE FROM public.messages WHERE session_id IN (SELECT id FROM public.sessions WHERE user_id IN ($1, $2))",
      [aliceUserId, bobUserId]
    );
    await query("DELETE FROM public.memories WHERE user_id IN ($1, $2)", [aliceUserId, bobUserId]);
    await query("DELETE FROM public.sessions WHERE user_id IN ($1, $2)", [aliceUserId, bobUserId]);
    await query("DELETE FROM public.users WHERE id IN ($1, $2)", [aliceUserId, bobUserId]);
    await closeDbPool();
  });

  it("Step 1: should correctly query and retrieve memories from the database", async () => {
    const memories = await searchUserMemories(aliceUserId, "PostgreSQL developer", 5);
    expect(memories.length).toBeGreaterThanOrEqual(1);
    expect(memories[0].content).toContain("PostgreSQL");
    expect(memories[0].user_id).toBe(aliceUserId);
  });

  it("Step 2: should retrieve relevant past session excerpts from the database while isolating from other users", async () => {
    const historicalExcerpts = await searchUserHistory(
      aliceUserId,
      "full-text search indexes",
      aliceCurrentSessionId,
      5
    );

    // Should find Alice's past session
    expect(historicalExcerpts.length).toBeGreaterThan(0);
    expect(historicalExcerpts[0].sessionId).toBe(alicePastSessionId);
    expect(historicalExcerpts[0].content).toContain("GIN indexes");

    // Must NEVER leak Bob's secret session
    const leakedBobData = historicalExcerpts.some((h) => h.sessionId === bobPrivateSessionId);
    expect(leakedBobData).toBe(false);
  });

  it("Step 3: should build the complete bounded payload destined for the LLM and calculate token metrics", async () => {
    const userPrompt = "Can you remind me how to index full-text search columns in PostgreSQL?";

    // Build the exact payload that will be transmitted to the LLM
    const llmPayloadMessages = await buildConversationContext({
      userId: aliceUserId,
      sessionId: aliceCurrentSessionId,
      currentMessage: userPrompt,
    });

    // 1. Structure check: system message + recent session messages + current prompt
    expect(llmPayloadMessages.length).toBeGreaterThanOrEqual(3);
    const systemMessage = llmPayloadMessages[0];
    const userMessage = llmPayloadMessages[llmPayloadMessages.length - 1];

    expect(systemMessage.role).toBe("system");
    expect(userMessage.role).toBe("user");
    expect(userMessage.content).toBe(userPrompt);

    // 2. Content check: System message must include Alice's memories and past session excerpt
    expect(systemMessage.content).toContain("User Long-Term Memories:");
    expect(systemMessage.content).toContain(
      "Alice is an experienced TypeScript and PostgreSQL backend developer."
    );
    expect(systemMessage.content).toContain("Relevant Prior Conversations (from other sessions):");
    expect(systemMessage.content).toContain("GIN indexes");

    // Must NOT contain Bob's private text
    expect(systemMessage.content).not.toContain("Bob's Secret");

    // 3. Exact Token Metrics Breakdown sent to the LLM
    const systemPromptTokens = estimateTokens(systemMessage.content);
    const userPromptTokens = estimateTokens(userPrompt);
    const totalPayloadTokens = estimateMessagesTokens(llmPayloadMessages);

    // Verify token bounds
    expect(systemPromptTokens).toBeGreaterThan(30);
    expect(userPromptTokens).toBeGreaterThan(5);
    expect(totalPayloadTokens).toBeLessThan(4096); // Well within model budget
  });

  it("Step 4: should execute turn end-to-end and persist LLM usage metrics into database", async () => {
    const clientTurnId = `turn-metrics-${Date.now()}`;
    const prompt = "Can you remind me how to index full-text search columns in PostgreSQL?";

    const result = await executeChatTurn({
      userId: aliceUserId,
      sessionId: aliceCurrentSessionId,
      clientTurnId,
      message: prompt,
    });

    expect(result.assistantMessage.status).toBe("completed");
    expect(result.usage.inputTokens).toBeGreaterThan(0);
    expect(result.usage.outputTokens).toBeGreaterThan(0);

    // Verify how data is stored in PostgreSQL
    const savedMessages = await listMessagesForSession(aliceUserId, aliceCurrentSessionId);
    const lastSavedAssistantMessage = savedMessages[savedMessages.length - 1];

    expect(lastSavedAssistantMessage.role).toBe("assistant");
    expect(lastSavedAssistantMessage.api_metadata).toHaveProperty("inputTokens");
    expect(lastSavedAssistantMessage.api_metadata).toHaveProperty("outputTokens");
    expect(lastSavedAssistantMessage.api_metadata).toHaveProperty("latencyMs");
  });
});
