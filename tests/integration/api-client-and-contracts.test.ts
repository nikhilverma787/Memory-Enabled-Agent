import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { ApiClient, ApiClientError } from "@/client/services/api-client";
import { query } from "@/lib/db/client";

describe("Frontend ApiClient & Shared Contracts Architecture Suite", () => {
  let testUserId: string;

  beforeEach(async () => {
    const userRes = await query<{ id: string }>(
      `INSERT INTO public.users (email, password_hash)
       VALUES ($1, 'hashed_pwd')
       RETURNING id`,
      [`client-test-${Date.now()}@example.com`]
    );
    testUserId = userRes.rows[0].id;
  });

  afterEach(async () => {
    if (testUserId) {
      await query(`DELETE FROM public.users WHERE id = $1`, [testUserId]);
    }
    vi.restoreAllMocks();
  });

  it("should generate and attach X-Correlation-ID header on outgoing requests", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ data: { success: true } }),
    });
    globalThis.fetch = fetchMock;

    const client = new ApiClient("http://localhost:3000/api/v1");
    await client.request("/health");

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const callHeaders = fetchMock.mock.calls[0][1].headers as Headers;
    expect(callHeaders.get("X-Correlation-ID")).toMatch(/^req-\d+-[a-z0-9]+/);
  });

  it("should throw ApiClientError with proper status and code on HTTP 4xx error", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: false,
      status: 404,
      statusText: "Not Found",
      json: async () => ({
        error: {
          code: "SESSION_NOT_FOUND",
          message: "Conversation session was deleted or does not exist",
        },
      }),
    });
    globalThis.fetch = fetchMock;

    const client = new ApiClient("http://localhost:3000/api/v1");

    await expect(client.getSession("00000000-0000-0000-0000-000000000000")).rejects.toThrow(
      "Conversation session was deleted or does not exist"
    );

    try {
      await client.getSession("00000000-0000-0000-0000-000000000000");
    } catch (err) {
      expect(err).toBeInstanceOf(ApiClientError);
      const apiErr = err as ApiClientError;
      expect(apiErr.status).toBe(404);
      expect(apiErr.code).toBe("SESSION_NOT_FOUND");
    }
  });

  it("should support AbortSignal cancellation", async () => {
    const controller = new AbortController();
    const fetchMock = vi.fn().mockImplementation((_url, opts) => {
      return new Promise((_, reject) => {
        opts.signal.addEventListener("abort", () => {
          const abortErr = new DOMException("The user aborted a request.", "AbortError");
          reject(abortErr);
        });
      });
    });
    globalThis.fetch = fetchMock;

    const client = new ApiClient("http://localhost:3000/api/v1");
    const sendPromise = client.sendChatMessage({
      sessionId: "11111111-1111-1111-1111-111111111111",
      message: "Hello world",
      signal: controller.signal,
    });

    controller.abort();

    await expect(sendPromise).rejects.toThrow("Request timed out or was aborted");
  });

  it("should create session with initial turn atomically via sessionService", async () => {
    const { sessionService } = await import("@/lib/modules/sessions/session.service");

    const result = await sessionService.createSessionWithInitialTurn(
      testUserId,
      "Sprint Planning",
      {
        message: "Please calculate 15 * 8",
      }
    );

    expect(result.session).toBeDefined();
    expect(result.session.user_id).toBe(testUserId);
    expect(result.session.title).toBe("Sprint Planning");
    expect(result.turn).toBeDefined();

    const turnData = result.turn as { assistantMessage?: { content: string } };
    expect(turnData.assistantMessage?.content).toBeDefined();
  });
});
