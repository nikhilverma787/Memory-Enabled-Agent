import { describe, it, expect, beforeAll, afterAll } from "vitest";
import dotenv from "dotenv";
dotenv.config({ path: ".env.local" });

import { query, closeDbPool } from "@/lib/db/client";
import { createSessionForUser } from "@/lib/db/queries/sessions";
import { createMemoryForUser } from "@/lib/db/queries/memories";
import { executeChatTurn } from "@/lib/chat/orchestrator";
import { listMessagesForSession } from "@/lib/db/queries/messages";
import { buildConversationContext } from "@/lib/chat/context-builder";

describe("Chat Orchestrator & End-to-End Chat Turn", () => {
  const userId = "dddddddd-dddd-dddd-dddd-dddddddddddd";
  let sessionId: string;

  beforeAll(async () => {
    await query(
      "DELETE FROM public.messages WHERE session_id IN (SELECT id FROM public.sessions WHERE user_id = $1)",
      [userId]
    );
    await query("DELETE FROM public.memories WHERE user_id = $1", [userId]);
    await query("DELETE FROM public.sessions WHERE user_id = $1", [userId]);
    await query("DELETE FROM public.users WHERE id = $1", [userId]);

    await query("INSERT INTO public.users (id, email) VALUES ($1, 'chat_orch@example.com')", [
      userId,
    ]);
    const session = await createSessionForUser(userId, "New chat");
    sessionId = session.id;

    // Add a user memory
    await createMemoryForUser(userId, "Prefers Python code solutions");
  });

  afterAll(async () => {
    await query(
      "DELETE FROM public.messages WHERE session_id IN (SELECT id FROM public.sessions WHERE user_id = $1)",
      [userId]
    );
    await query("DELETE FROM public.memories WHERE user_id = $1", [userId]);
    await query("DELETE FROM public.sessions WHERE user_id = $1", [userId]);
    await query("DELETE FROM public.users WHERE id = $1", [userId]);
    await closeDbPool();
  });

  it("should execute a complete chat turn, persist messages, and update session title", async () => {
    const turn = await executeChatTurn({
      userId,
      sessionId,
      clientTurnId: "turn-abc-123",
      message: "Explain how to read a CSV file in Python.",
    });

    expect(turn).toBeDefined();
    expect(turn.sessionId).toBe(sessionId);
    expect(turn.userMessage.role).toBe("user");
    expect(turn.userMessage.content).toBe("Explain how to read a CSV file in Python.");
    expect(turn.assistantMessage.role).toBe("assistant");
    expect(turn.assistantMessage.content.toLowerCase()).toContain("csv");
    expect(turn.usage).toHaveProperty("inputTokens");
    expect(turn.usage).toHaveProperty("latencyMs");

    // Verify messages saved in DB and exact parent_message_id association
    const saved = await listMessagesForSession(userId, sessionId);
    expect(saved.length).toBe(2);
    expect(saved[0].role).toBe("user");
    expect(saved[1].role).toBe("assistant");
    expect(saved[1].parent_message_id).toBe(saved[0].id);
    expect(saved[1].api_metadata).toBeDefined();

    // Verify session title auto-updated from "New chat"
    const sessionCheck = await query("SELECT title FROM public.sessions WHERE id = $1", [
      sessionId,
    ]);
    expect(sessionCheck.rows[0].title).not.toBe("New chat");
    expect(sessionCheck.rows[0].title).toContain("CSV");
  });

  it("should be idempotent and return exact assistant response when receiving the same clientTurnId", async () => {
    const duplicateTurn = await executeChatTurn({
      userId,
      sessionId,
      clientTurnId: "turn-abc-123",
      message: "Explain how to read a CSV file in Python.",
    });

    expect(duplicateTurn).toBeDefined();
    expect(duplicateTurn.userMessage.content).toBe("Explain how to read a CSV file in Python.");

    // Must still only have 2 messages in the database, not 4!
    const saved = await listMessagesForSession(userId, sessionId);
    expect(saved.length).toBe(2);
    expect(duplicateTurn.assistantMessage.id).toBe(saved[1].id);
  });

  it("should enforce exclusive execution on concurrent turns with identical clientTurnId (409 TURN_IN_PROGRESS)", async () => {
    const turnId = `concurrent-turn-${Date.now()}`;
    const settled = await Promise.allSettled([
      executeChatTurn({
        userId,
        sessionId,
        clientTurnId: turnId,
        message: "Tell me about Python lists.",
      }),
      executeChatTurn({
        userId,
        sessionId,
        clientTurnId: turnId,
        message: "Tell me about Python lists.",
      }),
    ]);

    const fulfilled = settled.filter((r) => r.status === "fulfilled");
    const rejected = settled.filter((r) => r.status === "rejected");

    expect(fulfilled.length).toBe(1);
    expect(rejected.length).toBe(1);
    expect((rejected[0] as PromiseRejectedResult).reason).toMatchObject({
      statusCode: 409,
      code: "TURN_IN_PROGRESS",
    });

    // Verify only 1 user + 1 assistant turn pair was recorded for this turn ID
    const userMessages = await query(
      "SELECT * FROM public.messages WHERE session_id = $1 AND client_turn_id = $2",
      [sessionId, turnId]
    );
    expect(userMessages.rows.length).toBe(1);
  });

  it("should prevent duplicate current-message context in assembled LLM prompt", async () => {
    const prompt = "What are dictionaries in Python?";
    const context = await buildConversationContext({
      userId,
      sessionId,
      currentMessage: prompt,
    });

    // Count occurrences of the current prompt in user messages
    const userOccurrences = context.filter((m) => m.role === "user" && m.content === prompt);
    expect(userOccurrences.length).toBe(1);
  });
});
