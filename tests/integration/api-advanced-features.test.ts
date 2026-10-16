import { describe, it, expect, beforeEach, afterAll } from "vitest";
import { query } from "@/lib/db/client";
import { POST as handleChatContext } from "@/app/api/v1/chat/context/route";
import {
  GET as handleHistorySearchGet,
  POST as handleHistorySearchPost,
} from "@/app/api/v1/history/search/route";
import { POST as handleMcpPost } from "@/app/api/v1/mcp/route";
import { POST as handleMemoriesPost } from "@/app/api/v1/memories/route";
import { PATCH as handleMemoryPatch } from "@/app/api/v1/memories/[memoryId]/route";
import { GET as handleHealthGet } from "@/app/api/v1/health/route";
import { GET as handleDiagnosticsGet } from "@/app/api/v1/admin/diagnostics/route";
import { signDevToken } from "@/lib/auth/require-user";
import { createSessionForUser } from "@/lib/db/queries/sessions";
import { insertUserMessage, insertAssistantMessage } from "@/lib/db/queries/messages";
import { indexConversationTurn } from "@/lib/db/queries/conversation-turns";

describe("API-First Advanced Features: Context, History Exchanges, MCP, and Memory Supersession", () => {
  const testUserId = "99990000-0000-0000-0000-000000000001";
  const otherUserId = "99990000-0000-0000-0000-000000000002";
  const userToken = signDevToken({ id: testUserId, email: "api_tester@test.local" });

  function createAuthedRequest(url: string, method: string, body?: unknown): Request {
    return new Request(url, {
      method,
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${userToken}`,
      },
      body: body ? JSON.stringify(body) : undefined,
    });
  }

  beforeEach(async () => {
    await query("DELETE FROM public.conversation_turns WHERE user_id IN ($1, $2)", [
      testUserId,
      otherUserId,
    ]);
    await query("DELETE FROM public.memories WHERE user_id IN ($1, $2)", [testUserId, otherUserId]);
    await query(
      "DELETE FROM public.messages WHERE session_id IN (SELECT id FROM public.sessions WHERE user_id IN ($1, $2))",
      [testUserId, otherUserId]
    );
    await query("DELETE FROM public.sessions WHERE user_id IN ($1, $2)", [testUserId, otherUserId]);
    await query("DELETE FROM public.users WHERE id IN ($1, $2)", [testUserId, otherUserId]);

    await query(
      "INSERT INTO public.users (id, email) VALUES ($1, 'api_tester@test.local'), ($2, 'other_tester@test.local') ON CONFLICT DO NOTHING",
      [testUserId, otherUserId]
    );
  });

  afterAll(async () => {
    await query("DELETE FROM public.conversation_turns WHERE user_id IN ($1, $2)", [
      testUserId,
      otherUserId,
    ]);
    await query("DELETE FROM public.memories WHERE user_id IN ($1, $2)", [testUserId, otherUserId]);
    await query(
      "DELETE FROM public.messages WHERE session_id IN (SELECT id FROM public.sessions WHERE user_id IN ($1, $2))",
      [testUserId, otherUserId]
    );
    await query("DELETE FROM public.sessions WHERE user_id IN ($1, $2)", [testUserId, otherUserId]);
    await query("DELETE FROM public.users WHERE id IN ($1, $2)", [testUserId, otherUserId]);
  });

  it("should return liveness on GET /api/v1/health and detailed diagnostics on authenticated GET /api/v1/admin/diagnostics", async () => {
    const res = await handleHealthGet();
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.status).toBe("healthy");
    expect(data.ready).toBe(true);
    expect(data.services).toBeUndefined();

    const unauthDiag = await handleDiagnosticsGet(
      new Request("http://localhost/api/v1/admin/diagnostics")
    );
    expect(unauthDiag.status).toBe(401);

    const prevAdmins = process.env.ADMIN_EMAILS;
    process.env.ADMIN_EMAILS = "api_tester@test.local";
    try {
      const diagReq = createAuthedRequest("http://localhost/api/v1/admin/diagnostics", "GET");
      const diagRes = await handleDiagnosticsGet(diagReq);
      expect(diagRes.status).toBe(200);
      const diagData = await diagRes.json();
      expect(diagData.services.database.status).toBe("connected");
      expect(diagData.services.database.pgvector).toBeDefined();
      expect(diagData.services.llm).toBeDefined();
      expect(diagData.services.embeddings).toBeDefined();
    } finally {
      if (prevAdmins === undefined) delete process.env.ADMIN_EMAILS;
      else process.env.ADMIN_EMAILS = prevAdmins;
    }
  });

  it("should return complete conversation-exchanges with accurate original timestamps in history search", async () => {
    const session = await createSessionForUser(testUserId, "History Verification Session");
    const userMsg = await insertUserMessage(
      session.id,
      "Explain Docker containerization",
      "turn-hist-1"
    );
    const assistantMsg = await insertAssistantMessage(
      session.id,
      "Docker packages applications into containers with OS virtualization.",
      "mock",
      "mock-model",
      "req-1",
      {},
      "completed",
      userMsg.id
    );

    await indexConversationTurn({
      userId: testUserId,
      sessionId: session.id,
      clientTurnId: "turn-hist-1",
      userMessageId: userMsg.id,
      assistantMessageId: assistantMsg.id,
      userContent: userMsg.content,
      assistantContent: assistantMsg.content,
    });

    // Test GET /api/history/search
    const getReq = createAuthedRequest(
      "http://localhost/api/v1/history/search?query=Docker+containers&limit=1",
      "GET"
    );
    const getRes = await handleHistorySearchGet(getReq);
    expect(getRes.status).toBe(200);
    const getData = await getRes.json();

    // Verify both user and assistant were returned (complete exchange, never truncated!)
    expect(getData.excerpts.length).toBe(2);
    expect(getData.excerpts[0].role).toBe("user");
    expect(getData.excerpts[0].content).toContain("Docker containerization");
    expect(new Date(getData.excerpts[0].createdAt).toISOString()).toBe(
      new Date(userMsg.created_at).toISOString()
    );

    expect(getData.excerpts[1].role).toBe("assistant");
    expect(getData.excerpts[1].content).toContain("Docker packages applications");
    expect(new Date(getData.excerpts[1].createdAt).toISOString()).toBe(
      new Date(assistantMsg.created_at).toISOString()
    );

    // Test POST /api/history/search
    const postReq = createAuthedRequest("http://localhost/api/v1/history/search", "POST", {
      query: "Docker containers",
      limit: 1,
    });
    const postRes = await handleHistorySearchPost(postReq);
    expect(postRes.status).toBe(200);
    const postData = await postRes.json();
    expect(postData.excerpts.length).toBe(2);
  });

  it("should construct context and return diagnostics via POST /api/chat/context", async () => {
    const session = await createSessionForUser(testUserId, "Context Test Session");
    const req = createAuthedRequest("http://localhost/api/v1/chat/context", "POST", {
      sessionId: session.id,
      message: "What architecture should I choose?",
    });

    const res = await handleChatContext(req);
    expect(res.status).toBe(200);
    const data = await res.json();

    expect(Array.isArray(data.messages)).toBe(true);
    expect(data.messages[0].role).toBe("system");
    expect(data.diagnostics).toBeDefined();
    expect(data.diagnostics.sourcesQueried.sameSession).toBe(true);
    expect(data.diagnostics.tokenUsage).toBeDefined();
  });

  it("should handle memory deduplication, key conflict (409), and supersession via /api/memories", async () => {
    // 1. Create initial memory with key 'cloud_pref'
    const createReq1 = createAuthedRequest("http://localhost/api/v1/memories", "POST", {
      content: "Prefer AWS over GCP",
      category: "global",
      key: "cloud_pref",
    });
    const res1 = await handleMemoriesPost(createReq1);
    expect(res1.status).toBe(201);
    const data1 = await res1.json();
    expect(data1.memory.key).toBe("cloud_pref");
    const initialMemoryId = data1.memory.id;

    // 2. Conflicting create without supersede flag must return 409 Conflict
    const conflictReq = createAuthedRequest("http://localhost/api/v1/memories", "POST", {
      content: "Prefer Azure over AWS",
      category: "global",
      key: "cloud_pref",
    });
    const conflictRes = await handleMemoriesPost(conflictReq);
    expect(conflictRes.status).toBe(409);
    const conflictData = await conflictRes.json();
    expect(conflictData.error.code).toBe("MEMORY_KEY_CONFLICT");

    // 3. Create with supersede: true must atomically supersede the old memory
    const supersedeReq = createAuthedRequest("http://localhost/api/v1/memories", "POST", {
      content: "Prefer GCP for AI services",
      category: "global",
      key: "cloud_pref",
      supersede: true,
    });
    const supersedeRes = await handleMemoriesPost(supersedeReq);
    expect(supersedeRes.status).toBe(200);
    const supersedeData = await supersedeRes.json();
    expect(supersedeData.superseded).toBe(true);
    expect(supersedeData.memory.content).toBe("Prefer GCP for AI services");
    expect(supersedeData.memory.key).toBe("cloud_pref");

    // 4. Verify in DB that only 1 is active, and the initial is superseded
    const checkActive = await query<{ count: string }>(
      "SELECT count(*) FROM public.memories WHERE user_id = $1 AND key = 'cloud_pref' AND status = 'active'",
      [testUserId]
    );
    expect(Number(checkActive.rows[0].count)).toBe(1);

    const checkOld = await query<{ status: string }>(
      "SELECT status FROM public.memories WHERE id = $1",
      [initialMemoryId]
    );
    expect(checkOld.rows[0].status).toBe("superseded");

    // 5. PATCH with supersede: true
    const activeMemoryId = supersedeData.memory.id;
    const patchReq = createAuthedRequest(
      `http://localhost/api/v1/memories/${activeMemoryId}`,
      "PATCH",
      {
        content: "Prefer Hybrid Cloud with On-Prem fallback",
        supersede: true,
      }
    );
    const patchRes = await handleMemoryPatch(patchReq, {
      params: Promise.resolve({ memoryId: activeMemoryId }),
    });
    expect(patchRes.status).toBe(200);
    const patchData = await patchRes.json();
    expect(patchData.superseded).toBe(true);
    expect(patchData.memory.content).toBe("Prefer Hybrid Cloud with On-Prem fallback");
  });

  it("should handle MCP JSON-RPC 2.0 requests: initialize, tools/list, and tools/call", async () => {
    // 1. initialize
    const initReq = createAuthedRequest("http://localhost/api/v1/mcp", "POST", {
      jsonrpc: "2.0",
      id: "req-init",
      method: "initialize",
      params: { protocolVersion: "2024-11-05" },
    });
    const initRes = await handleMcpPost(initReq);
    expect(initRes.status).toBe(200);
    const initData = await initRes.json();
    expect(initData.result.serverInfo.name).toBe("conversation-ai-mcp");
    expect(initData.result.capabilities.tools).toBeDefined();

    // 2. tools/list
    const toolsReq = createAuthedRequest("http://localhost/api/v1/mcp", "POST", {
      jsonrpc: "2.0",
      id: "req-tools",
      method: "tools/list",
    });
    const toolsRes = await handleMcpPost(toolsReq);
    expect(toolsRes.status).toBe(200);
    const toolsData = await toolsRes.json();
    const toolNames = toolsData.result.tools.map((t: { name: string }) => t.name);
    expect(toolNames).toContain("search_conversation_history");
    expect(toolNames).not.toContain("get_user_context");
    expect(toolNames).toContain("manage_memory");
    expect(toolNames).toContain("list_sessions");

    // 3. tools/call: manage_memory create
    const callMemReq = createAuthedRequest("http://localhost/api/v1/mcp", "POST", {
      jsonrpc: "2.0",
      id: "req-call-mem",
      method: "tools/call",
      params: {
        name: "manage_memory",
        arguments: {
          action: "create",
          content: "Always format responses in Markdown",
          key: "formatting",
        },
      },
    });
    const callMemRes = await handleMcpPost(callMemReq);
    expect(callMemRes.status).toBe(200);
    const callMemData = await callMemRes.json();
    const resultObj = JSON.parse(callMemData.result.content[0].text);
    expect(resultObj.memory.content).toBe("Always format responses in Markdown");

    // 4. tools/call: get_user_context must never expose full prompt/messages over MCP
    const callCtxReq = createAuthedRequest("http://localhost/api/v1/mcp", "POST", {
      jsonrpc: "2.0",
      id: "req-call-ctx",
      method: "tools/call",
      params: {
        name: "get_user_context",
        arguments: {
          message: "Write a summary of my account",
        },
      },
    });
    const callCtxRes = await handleMcpPost(callCtxReq);
    expect(callCtxRes.status).toBe(200);
    const callCtxData = await callCtxRes.json();
    const ctxObj = JSON.parse(callCtxData.result.content[0].text);
    expect(ctxObj.messages).toBeUndefined();
    expect(ctxObj.systemPrompt).toBeUndefined();
    expect(ctxObj.owned).toBe(true);
    expect(ctxObj.counts).toBeDefined();
  });

  it("should retrieve failed-embedding turns using Full-Text Search fallback", async () => {
    const session = await createSessionForUser(testUserId, "FTS Resilience Session");
    const userMsg = await insertUserMessage(
      session.id,
      "PostgreSQL query optimization with EXPLAIN ANALYZE",
      "turn-fts-fail-1"
    );
    const assistantMsg = await insertAssistantMessage(
      session.id,
      "Use EXPLAIN ANALYZE to inspect query plans and verify index usage.",
      "mock",
      "mock-model",
      "req-fts-1",
      {},
      "completed",
      userMsg.id
    );

    // Turn with NULL embedding and status = 'failed' (simulating rate limit / embedding outage)
    await query(
      `INSERT INTO public.conversation_turns (
        user_id, session_id, user_message_id, assistant_message_id,
        client_turn_id, searchable_content, embedding, embedding_vec, embedding_model,
        status, last_error
      )
      VALUES ($1, $2, $3, $4, $5, $6, NULL, NULL, NULL, 'failed', 'Embedding service simulated 429 quota error')`,
      [
        testUserId,
        session.id,
        userMsg.id,
        assistantMsg.id,
        "turn-fts-fail-1",
        `User:\nPostgreSQL query optimization with EXPLAIN ANALYZE\n\nAssistant:\nUse EXPLAIN ANALYZE to inspect query plans and verify index usage.`,
      ]
    );

    // Query from another session searching for EXPLAIN ANALYZE
    const searchReq = createAuthedRequest("http://localhost/api/v1/history/search", "POST", {
      query: "EXPLAIN ANALYZE optimization",
      limit: 1,
    });
    const searchRes = await handleHistorySearchPost(searchReq);
    expect(searchRes.status).toBe(200);
    const searchData = await searchRes.json();

    expect(searchData.excerpts.length).toBe(2);
    expect(searchData.excerpts[0].content).toContain("EXPLAIN ANALYZE");
  });
});
