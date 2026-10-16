import { describe, it, expect, beforeEach, afterAll } from "vitest";
import crypto from "node:crypto";
import { query } from "@/lib/db/client";
import { GET as handleHealthV1 } from "@/app/api/v1/health/route";
import { GET as handleDiagnosticsV1 } from "@/app/api/v1/admin/diagnostics/route";
import { POST as handleSignupV1 } from "@/app/api/v1/auth/signup/route";
import { POST as handleLoginV1 } from "@/app/api/v1/auth/login/route";
import { GET as handleMeV1 } from "@/app/api/v1/auth/me/route";
import { POST as handleLogoutV1 } from "@/app/api/v1/auth/logout/route";
import {
  GET as handleSessionsGetV1,
  POST as handleSessionsPostV1,
} from "@/app/api/v1/sessions/route";
import {
  GET as handleSessionItemGetV1,
  PATCH as handleSessionItemPatchV1,
  DELETE as handleSessionItemDeleteV1,
} from "@/app/api/v1/sessions/[sessionId]/route";
import { GET as handleSessionMessagesV1 } from "@/app/api/v1/sessions/[sessionId]/messages/route";
import { POST as handleChatV1 } from "@/app/api/v1/chat/route";
import { POST as handleChatContextV1 } from "@/app/api/v1/chat/context/route";
import {
  GET as handleHistorySearchGetV1,
  POST as handleHistorySearchPostV1,
} from "@/app/api/v1/history/search/route";
import {
  GET as handleMemoriesGetV1,
  POST as handleMemoriesPostV1,
} from "@/app/api/v1/memories/route";
import {
  PATCH as handleMemoryItemPatchV1,
  DELETE as handleMemoryItemDeleteV1,
} from "@/app/api/v1/memories/[memoryId]/route";
import { POST as handleMcpV1 } from "@/app/api/v1/mcp/route";
import { signDevToken } from "@/lib/auth/require-user";
import { insertUserMessage, insertAssistantMessage } from "@/lib/db/queries/messages";

describe("API v1 Architecture, Service Layer & Security Suite", () => {
  const userA = "11110000-0000-0000-0000-000000000001";
  const userB = "11110000-0000-0000-0000-000000000002";

  const tokenA = signDevToken({ id: userA, email: "usera@v1test.local" });
  const tokenB = signDevToken({ id: userB, email: "userb@v1test.local" });

  function createAuthedRequest(
    url: string,
    method: string,
    token: string,
    body?: unknown,
    customHeaders?: Record<string, string>
  ): Request {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
      ...customHeaders,
    };
    return new Request(url, {
      method,
      headers,
      body: body ? JSON.stringify(body) : undefined,
    });
  }

  beforeEach(async () => {
    await query("DELETE FROM public.conversation_turns WHERE user_id IN ($1, $2)", [userA, userB]);
    await query("DELETE FROM public.memories WHERE user_id IN ($1, $2)", [userA, userB]);
    await query(
      "DELETE FROM public.messages WHERE session_id IN (SELECT id FROM public.sessions WHERE user_id IN ($1, $2))",
      [userA, userB]
    );
    await query("DELETE FROM public.sessions WHERE user_id IN ($1, $2)", [userA, userB]);
    await query("DELETE FROM public.users WHERE id IN ($1, $2) OR email LIKE '%@v1test.local'", [
      userA,
      userB,
    ]);

    await query(
      "INSERT INTO public.users (id, email) VALUES ($1, 'usera@v1test.local'), ($2, 'userb@v1test.local') ON CONFLICT DO NOTHING",
      [userA, userB]
    );
  });

  afterAll(async () => {
    await query("DELETE FROM public.conversation_turns WHERE user_id IN ($1, $2)", [userA, userB]);
    await query("DELETE FROM public.memories WHERE user_id IN ($1, $2)", [userA, userB]);
    await query(
      "DELETE FROM public.messages WHERE session_id IN (SELECT id FROM public.sessions WHERE user_id IN ($1, $2))",
      [userA, userB]
    );
    await query("DELETE FROM public.sessions WHERE user_id IN ($1, $2)", [userA, userB]);
    await query("DELETE FROM public.users WHERE id IN ($1, $2) OR email LIKE '%@v1test.local'", [
      userA,
      userB,
    ]);
  });

  describe("1. Health & System Readiness", () => {
    it("should return healthy status with correlation ID", async () => {
      const req = new Request("http://localhost/api/v1/health", {
        headers: { "x-request-id": "test-req-health-1" },
      });
      const res = await handleHealthV1(req);
      expect(res.status).toBe(200);
      expect(res.headers.get("x-request-id")).toBe("test-req-health-1");

      const data = await res.json();
      expect(data.status).toBe("healthy");
      expect(data.ready).toBe(true);
      expect(data.version).toBe("v1");
      expect(data.services).toBeUndefined();

      // Detailed diagnostics require authentication and explicit admin role
      const unauthDiagRes = await handleDiagnosticsV1(
        new Request("http://localhost/api/v1/admin/diagnostics")
      );
      expect(unauthDiagRes.status).toBe(401);

      const prevAdmins = process.env.ADMIN_EMAILS;
      process.env.ADMIN_EMAILS = "usera@v1test.local";
      try {
        const nonAdminRes = await handleDiagnosticsV1(
          createAuthedRequest("http://localhost/api/v1/admin/diagnostics", "GET", tokenB)
        );
        expect(nonAdminRes.status).toBe(403);

        const authDiagRes = await handleDiagnosticsV1(
          createAuthedRequest("http://localhost/api/v1/admin/diagnostics", "GET", tokenA)
        );
        expect(authDiagRes.status).toBe(200);
        const diagData = await authDiagRes.json();
        expect(diagData.services.database.status).toBe("connected");
        expect(diagData.services.database.pgvector).toBeDefined();
      } finally {
        if (prevAdmins === undefined) delete process.env.ADMIN_EMAILS;
        else process.env.ADMIN_EMAILS = prevAdmins;
      }
    });
  });

  describe("2. Authentication & Authorization Security", () => {
    it("should reject requests without authorization token with 401 UNAUTHORIZED", async () => {
      const unauthReq = new Request("http://localhost/api/v1/sessions", { method: "GET" });
      const res = await handleSessionsGetV1(unauthReq);
      expect(res.status).toBe(401);
      const data = await res.json();
      expect(data.error.code).toBe("UNAUTHORIZED");
    });

    it("should reject invalid, malformed, or expired bearer tokens with 401 UNAUTHORIZED", async () => {
      // 1. Malformed token
      const malformedReq = new Request("http://localhost/api/v1/sessions", {
        headers: { Authorization: "Bearer malformed.invalid.token" },
      });
      const malformedRes = await handleSessionsGetV1(malformedReq);
      expect(malformedRes.status).toBe(401);

      // 2. Expired token
      const header = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString(
        "base64url"
      );
      const expiredBody = Buffer.from(
        JSON.stringify({
          id: userA,
          email: "usera@v1test.local",
          exp: Math.floor(Date.now() / 1000) - 3600,
        })
      ).toString("base64url");
      const signature = crypto
        .createHmac("sha256", process.env.AUTH_SECRET || process.env.DEV_AUTH_SECRET || "")
        .update(`${header}.${expiredBody}`)
        .digest("base64url");
      const expiredToken = `${header}.${expiredBody}.${signature}`;

      const expiredReq = new Request("http://localhost/api/v1/sessions", {
        headers: { Authorization: `Bearer ${expiredToken}` },
      });
      const expiredRes = await handleSessionsGetV1(expiredReq);
      expect(expiredRes.status).toBe(401);
    });

    it("should register new user and enforce unique email (409 USER_EXISTS)", async () => {
      const createSignupReq = () =>
        new Request("http://localhost/api/v1/auth/signup?mode=token", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            email: "newuser@v1test.local",
            password: "SecurePassword123!",
            displayName: "New User",
          }),
        });

      const res = await handleSignupV1(createSignupReq());
      expect(res.status).toBe(201);
      const data = await res.json();
      expect(data.user.email).toBe("newuser@v1test.local");
      expect(data.accessToken).toBeTruthy();

      // Duplicate registration attempt with fresh request
      const dupRes = await handleSignupV1(createSignupReq());
      expect(dupRes.status).toBe(409);
      const dupData = await dupRes.json();
      expect(dupData.error.code).toBe("USER_EXISTS");
    });

    it("should login registered user and return user profile via /me", async () => {
      // First sign up
      await handleSignupV1(
        new Request("http://localhost/api/v1/auth/signup", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            email: "logintester@v1test.local",
            password: "SecurePassword123!",
            displayName: "Login Tester",
          }),
        })
      );

      const loginReq = new Request("http://localhost/api/v1/auth/login?mode=token", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: "logintester@v1test.local",
          password: "SecurePassword123!",
        }),
      });
      const res = await handleLoginV1(loginReq);
      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.accessToken).toBeTruthy();

      const meReq = createAuthedRequest("http://localhost/api/v1/auth/me", "GET", data.accessToken);
      const meRes = await handleMeV1(meReq);
      expect(meRes.status).toBe(200);
      const meData = await meRes.json();
      expect(meData.user.email).toBe("logintester@v1test.local");
    });

    it("should handle logout and clear cookies", async () => {
      const logoutReq = new Request("http://localhost/api/v1/auth/logout", {
        method: "POST",
      });
      const res = await handleLogoutV1(logoutReq);
      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.success).toBe(true);
    });
  });

  describe("3. Session Lifecycle & Ownership Isolation", () => {
    async function setupTestSession(title = "Architecture Discussion") {
      const req = createAuthedRequest("http://localhost/api/v1/sessions", "POST", tokenA, {
        title,
      });
      const res = await handleSessionsPostV1(req);
      const data = await res.json();
      return data.session;
    }

    it("should allow User A to create a session", async () => {
      const session = await setupTestSession();
      expect(session.title).toBe("Architecture Discussion");
      expect(session.user_id).toBe(userA);
    });

    it("should prevent User B from reading User A's session (ownership check returns 404)", async () => {
      const session = await setupTestSession();
      const req = createAuthedRequest(
        `http://localhost/api/v1/sessions/${session.id}`,
        "GET",
        tokenB
      );
      const res = await handleSessionItemGetV1(req, {
        params: Promise.resolve({ sessionId: session.id }),
      });
      expect(res.status).toBe(404);
      const data = await res.json();
      expect(data.error.code).toBe("SESSION_NOT_FOUND");
    });

    it("should prevent User B from reading User A's session messages (returns 404)", async () => {
      const session = await setupTestSession();
      await insertUserMessage(session.id, "Secret data", "turn-sec-1");
      const req = createAuthedRequest(
        `http://localhost/api/v1/sessions/${session.id}/messages`,
        "GET",
        tokenB
      );
      const res = await handleSessionMessagesV1(req, {
        params: Promise.resolve({ sessionId: session.id }),
      });
      expect(res.status).toBe(404);
      const data = await res.json();
      expect(data.error.code).toBe("SESSION_NOT_FOUND");
    });

    it("should allow User A to update and delete their own session", async () => {
      const session = await setupTestSession();
      const patchReq = createAuthedRequest(
        `http://localhost/api/v1/sessions/${session.id}`,
        "PATCH",
        tokenA,
        {
          title: "Renamed Session",
        }
      );
      const patchRes = await handleSessionItemPatchV1(patchReq, {
        params: Promise.resolve({ sessionId: session.id }),
      });
      expect(patchRes.status).toBe(200);
      const patchData = await patchRes.json();
      expect(patchData.session.title).toBe("Renamed Session");

      const delReq = createAuthedRequest(
        `http://localhost/api/v1/sessions/${session.id}`,
        "DELETE",
        tokenA
      );
      const delRes = await handleSessionItemDeleteV1(delReq, {
        params: Promise.resolve({ sessionId: session.id }),
      });
      expect(delRes.status).toBe(200);
      const delData = await delRes.json();
      expect(delData.success).toBe(true);
    });
  });

  describe("4. Long-Term Memories & Supersession Logic", () => {
    it("should create memory, reject duplicate key without supersede (409), and supersede when flag set", async () => {
      // 1. Create memory
      const createReq1 = createAuthedRequest("http://localhost/api/v1/memories", "POST", tokenA, {
        content: "Prefers Python for backend",
        category: "global",
        key: "pref_backend_lang",
      });
      const res1 = await handleMemoriesPostV1(createReq1);
      expect(res1.status).toBe(201);
      const data1 = await res1.json();
      expect(data1.memory.key).toBe("pref_backend_lang");
      const firstMemoryId = data1.memory.id;

      // 2. Conflict attempt
      const conflictReq = createAuthedRequest("http://localhost/api/v1/memories", "POST", tokenA, {
        content: "Prefers Go for backend",
        category: "global",
        key: "pref_backend_lang",
      });
      const conflictRes = await handleMemoriesPostV1(conflictReq);
      expect(conflictRes.status).toBe(409);
      const conflictData = await conflictRes.json();
      expect(conflictData.error.code).toBe("MEMORY_KEY_CONFLICT");

      // 3. Supersede via POST with supersede: true
      const supersedeReq = createAuthedRequest("http://localhost/api/v1/memories", "POST", tokenA, {
        content: "Prefers TypeScript and Go for backend",
        category: "global",
        key: "pref_backend_lang",
        supersede: true,
      });
      const supersedeRes = await handleMemoriesPostV1(supersedeReq);
      expect(supersedeRes.status).toBe(200);
      const supersedeData = await supersedeRes.json();
      expect(supersedeData.superseded).toBe(true);
      expect(supersedeData.memory.content).toBe("Prefers TypeScript and Go for backend");

      // 4. Verify original memory is now superseded
      const oldMemRecord = await query("SELECT status FROM public.memories WHERE id = $1", [
        firstMemoryId,
      ]);
      expect(oldMemRecord.rows[0].status).toBe("superseded");

      // 5. Test GET /api/v1/memories
      const listReq = createAuthedRequest(
        "http://localhost/api/v1/memories?status=active",
        "GET",
        tokenA
      );
      const listRes = await handleMemoriesGetV1(listReq);
      expect(listRes.status).toBe(200);
      const listData = await listRes.json();
      expect(listData.memories.length).toBeGreaterThan(0);

      // 6. Test PATCH /api/v1/memories/:memoryId
      const newMemoryId = supersedeData.memory.id;
      const patchReq = createAuthedRequest(
        `http://localhost/api/v1/memories/${newMemoryId}`,
        "PATCH",
        tokenA,
        {
          content: "Prefers TypeScript, Rust, and Go for backend",
        }
      );
      const patchRes = await handleMemoryItemPatchV1(patchReq, {
        params: Promise.resolve({ memoryId: newMemoryId }),
      });
      expect(patchRes.status).toBe(200);

      // 7. Test DELETE /api/v1/memories/:memoryId
      const delReq = createAuthedRequest(
        `http://localhost/api/v1/memories/${newMemoryId}`,
        "DELETE",
        tokenA
      );
      const delRes = await handleMemoryItemDeleteV1(delReq, {
        params: Promise.resolve({ memoryId: newMemoryId }),
      });
      expect(delRes.status).toBe(200);
    });

    it("should enforce strict cross-user memory isolation (User B cannot modify or delete User A's memory)", async () => {
      // User A creates a memory
      const createRes = await handleMemoriesPostV1(
        createAuthedRequest("http://localhost/api/v1/memories", "POST", tokenA, {
          content: "Alice private secret key",
          category: "global",
          key: "alice_secret",
        })
      );
      expect(createRes.status).toBe(201);
      const { memory } = await createRes.json();

      // User B attempts to PATCH User A's memory -> 404 NOT_FOUND
      const patchReq = createAuthedRequest(
        `http://localhost/api/v1/memories/${memory.id}`,
        "PATCH",
        tokenB,
        {
          content: "Bob overwriting Alice",
        }
      );
      const patchRes = await handleMemoryItemPatchV1(patchReq, {
        params: Promise.resolve({ memoryId: memory.id }),
      });
      expect(patchRes.status).toBe(404);

      // User B attempts to DELETE User A's memory -> 404 NOT_FOUND
      const deleteReq = createAuthedRequest(
        `http://localhost/api/v1/memories/${memory.id}`,
        "DELETE",
        tokenB
      );
      const deleteRes = await handleMemoryItemDeleteV1(deleteReq, {
        params: Promise.resolve({ memoryId: memory.id }),
      });
      expect(deleteRes.status).toBe(404);
    });
  });

  describe("5. Chat Turn & Context Synthesis via v1", () => {
    it("should process chat turn idempotently and retrieve synthesized context", async () => {
      const sessionReq = createAuthedRequest("http://localhost/api/v1/sessions", "POST", tokenA, {
        title: "Chat Turn Test",
      });
      const sessionRes = await handleSessionsPostV1(sessionReq);
      const sessionData = await sessionRes.json();
      const sessionId = sessionData.session.id;

      // Execute chat turn
      const chatReq = createAuthedRequest("http://localhost/api/v1/chat", "POST", tokenA, {
        sessionId,
        clientTurnId: "v1-turn-001",
        message: "Hello from API v1 test",
      });
      const chatRes = await handleChatV1(chatReq);
      expect(chatRes.status).toBe(200);
      const chatData = await chatRes.json();
      expect(chatData.userMessage.content).toBe("Hello from API v1 test");
      expect(chatData.assistantMessage).toBeDefined();

      // Idempotent retry with same clientTurnId
      const retryReq = createAuthedRequest("http://localhost/api/v1/chat", "POST", tokenA, {
        sessionId,
        clientTurnId: "v1-turn-001",
        message: "Hello from API v1 test",
      });
      const retryRes = await handleChatV1(retryReq);
      expect(retryRes.status).toBe(200);
      const retryData = await retryRes.json();
      expect(retryData.userMessage.id).toBe(chatData.userMessage.id);

      // Verify context builder endpoint
      const ctxReq = createAuthedRequest("http://localhost/api/v1/chat/context", "POST", tokenA, {
        sessionId,
        message: "What did we just discuss?",
      });
      const ctxRes = await handleChatContextV1(ctxReq);
      expect(ctxRes.status).toBe(200);
      const ctxData = await ctxRes.json();
      expect(ctxData.messages.length).toBeGreaterThan(0);
      expect(ctxData.diagnostics).toBeDefined();
    });
  });

  describe("6. Cross-Session History Search via v1", () => {
    it("should search cross-session history via both GET and POST", async () => {
      const s1 = await handleSessionsPostV1(
        createAuthedRequest("http://localhost/api/v1/sessions", "POST", tokenA, { title: "Arch 1" })
      );
      const s1Id = (await s1.json()).session.id;
      await insertUserMessage(s1Id, "We selected PostgreSQL for ACID guarantees", "arch-1");
      await insertAssistantMessage(
        s1Id,
        "PostgreSQL provides reliable ACID compliance.",
        "mock",
        "turn-1"
      );

      // GET search
      const getReq = createAuthedRequest(
        "http://localhost/api/v1/history/search?query=PostgreSQL+ACID&limit=5",
        "GET",
        tokenA
      );
      const getRes = await handleHistorySearchGetV1(getReq);
      expect(getRes.status).toBe(200);
      const getData = await getRes.json();
      expect(Array.isArray(getData.excerpts)).toBe(true);

      // POST search
      const postReq = createAuthedRequest(
        "http://localhost/api/v1/history/search",
        "POST",
        tokenA,
        {
          query: "PostgreSQL ACID",
          limit: 5,
        }
      );
      const postRes = await handleHistorySearchPostV1(postReq);
      expect(postRes.status).toBe(200);
      const postData = await postRes.json();
      expect(Array.isArray(postData.excerpts)).toBe(true);
    });
  });

  describe("7. MCP Integration via /api/v1/mcp", () => {
    it("should handle JSON-RPC 2.0 initialize, tools/list, and tools/call using services", async () => {
      // 1. Initialize
      const initReq = createAuthedRequest("http://localhost/api/v1/mcp", "POST", tokenA, {
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
      });
      const initRes = await handleMcpV1(initReq);
      expect(initRes.status).toBe(200);
      const initData = await initRes.json();
      expect(initData.result.serverInfo.name).toBe("conversation-ai-mcp");

      // 2. Tools list
      const listReq = createAuthedRequest("http://localhost/api/v1/mcp", "POST", tokenA, {
        jsonrpc: "2.0",
        id: 2,
        method: "tools/list",
      });
      const listRes = await handleMcpV1(listReq);
      expect(listRes.status).toBe(200);
      const listData = await listRes.json();
      expect(listData.result.tools.length).toBeGreaterThanOrEqual(4);

      // 3. Tools call: manage_memory create
      const callMemReq = createAuthedRequest("http://localhost/api/v1/mcp", "POST", tokenA, {
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: {
          name: "manage_memory",
          arguments: {
            action: "create",
            content: "Always write code in strict TypeScript",
            key: "pref_strict_ts",
            category: "global",
          },
        },
      });
      const callMemRes = await handleMcpV1(callMemReq);
      expect(callMemRes.status).toBe(200);
      const callMemData = await callMemRes.json();
      const memResult = JSON.parse(callMemData.result.content[0].text);
      expect(memResult.success).toBe(true);
      expect(memResult.memory.content).toBe("Always write code in strict TypeScript");

      // 4. Tools call: list_sessions
      const callSessReq = createAuthedRequest("http://localhost/api/v1/mcp", "POST", tokenA, {
        jsonrpc: "2.0",
        id: 4,
        method: "tools/call",
        params: {
          name: "list_sessions",
          arguments: { limit: 10 },
        },
      });
      const callSessRes = await handleMcpV1(callSessReq);
      expect(callSessRes.status).toBe(200);
      const callSessData = await callSessRes.json();
      const sessResult = JSON.parse(callSessData.result.content[0].text);
      expect(Array.isArray(sessResult.sessions)).toBe(true);
    });

    it("should enforce user isolation inside MCP tool executions", async () => {
      // User A creates memory via MCP
      await handleMcpV1(
        createAuthedRequest("http://localhost/api/v1/mcp", "POST", tokenA, {
          jsonrpc: "2.0",
          id: 10,
          method: "tools/call",
          params: {
            name: "manage_memory",
            arguments: {
              action: "create",
              content: "Alice Top Secret Info",
              key: "alice_mcp_secret",
            },
          },
        })
      );

      // User B lists memories via MCP -> must NOT see Alice's memory
      const bobListReq = createAuthedRequest("http://localhost/api/v1/mcp", "POST", tokenB, {
        jsonrpc: "2.0",
        id: 11,
        method: "tools/call",
        params: {
          name: "manage_memory",
          arguments: { action: "list" },
        },
      });
      const bobListRes = await handleMcpV1(bobListReq);
      expect(bobListRes.status).toBe(200);
      const bobListData = await bobListRes.json();
      const bobMemories = JSON.parse(bobListData.result.content[0].text);
      expect(
        bobMemories.memories.some((m: { content: string }) =>
          m.content.includes("Alice Top Secret")
        )
      ).toBe(false);
    });

    it("should interoperate end-to-end with the official @modelcontextprotocol/sdk Client & StreamableHTTPClientTransport", async () => {
      const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
      const { StreamableHTTPClientTransport } =
        await import("@modelcontextprotocol/sdk/client/streamableHttp.js");

      const sdkFetch: typeof fetch = async (input, init) => {
        const url =
          typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        const headers = new Headers(init?.headers);
        headers.set("Authorization", `Bearer ${tokenA}`);
        const req = new Request(url, {
          method: init?.method || "POST",
          headers,
          body: init?.body,
        });
        return handleMcpV1(req);
      };

      const transport = new StreamableHTTPClientTransport(new URL("http://localhost/api/v1/mcp"), {
        fetch: sdkFetch,
      });
      const client = new Client({ name: "vitest-mcp-client", version: "1.0.0" });

      await client.connect(transport);
      const listed = await client.listTools();
      expect(listed.tools.length).toBeGreaterThanOrEqual(6);
      expect(listed.tools.some((t) => t.name === "calculate")).toBe(true);

      const calcRes = await client.callTool({
        name: "calculate",
        arguments: { expression: "21 * 2" },
      });
      expect(calcRes.isError).toBe(false);
      const parsed = JSON.parse(
        (calcRes.content as Array<{ type: string; text: string }>)[0]?.text || "{}"
      );
      expect(parsed.result).toBe(42);

      await client.close();
    });
  });
});
