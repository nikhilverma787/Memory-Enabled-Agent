/**
 * Centralized, Typed API Client for Frontend Application
 * Handles authentication, base URLs, correlation IDs, timeouts, and standardized error envelopes.
 */

import {
  AuthResponseDto,
  UserProfileDto,
  SessionDto,
  MessageDto,
  ChatTurnOutputDto,
  CreateSessionWithTurnResponseDto,
  MemoryDto,
  PendingActionDto,
  GmailStatusDto,
} from "../../packages/api-contracts";

export class ApiClientError extends Error {
  public status: number;
  public code: string;
  public details?: unknown;
  public correlationId?: string;

  constructor(
    message: string,
    status: number,
    code = "API_ERROR",
    details?: unknown,
    correlationId?: string
  ) {
    super(message);
    this.name = "ApiClientError";
    this.status = status;
    this.code = code;
    this.details = details;
    this.correlationId = correlationId;
  }
}

export interface RequestOptions extends RequestInit {
  timeoutMs?: number;
  retries?: number;
}

export class ApiClient {
  private baseUrl: string;

  constructor(baseUrl?: string) {
    // In browser: relative path routes through the proxy/BFF at /api/v1
    // During SSR or external builds: uses NEXT_PUBLIC_API_URL or defaults to origin
    if (baseUrl) {
      this.baseUrl = baseUrl.replace(/\/$/, "");
    } else if (typeof window !== "undefined") {
      this.baseUrl = "/api/v1";
    } else {
      const configured = process.env.NEXT_PUBLIC_API_URL || "http://localhost:3000";
      this.baseUrl = `${configured.replace(/\/$/, "")}/api/v1`;
    }
  }

  private generateCorrelationId(): string {
    return `req-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  }

  public async request<T>(endpoint: string, options: RequestOptions = {}): Promise<T> {
    const { timeoutMs = 60000, retries = 0, headers = {}, signal, ...fetchOpts } = options;
    const cleanEndpoint = endpoint.startsWith("/") ? endpoint : `/${endpoint}`;
    const url = `${this.baseUrl}${cleanEndpoint}`;

    const correlationId = this.generateCorrelationId();
    const requestHeaders = new Headers(headers);
    if (
      !requestHeaders.has("Content-Type") &&
      fetchOpts.body &&
      typeof fetchOpts.body === "string"
    ) {
      requestHeaders.set("Content-Type", "application/json");
    }
    requestHeaders.set("X-Correlation-ID", correlationId);

    const controller = new AbortController();
    const timeoutTimer = setTimeout(() => controller.abort(), timeoutMs);

    // If an external signal is passed, link it to the controller
    if (signal) {
      signal.addEventListener("abort", () => controller.abort());
    }

    let attempt = 0;
    while (attempt <= retries) {
      attempt++;
      try {
        const response = await fetch(url, {
          ...fetchOpts,
          headers: requestHeaders,
          signal: controller.signal,
        });

        clearTimeout(timeoutTimer);

        // Check if response is empty (e.g. 204 No Content)
        if (response.status === 204) {
          return {} as T;
        }

        const data = await response.json().catch(() => ({}));

        if (!response.ok) {
          const errPayload = data?.error;
          let fieldDetail: string | undefined;
          const fieldErrors = errPayload?.details?.fieldErrors;
          if (fieldErrors && typeof fieldErrors === "object") {
            const firstFieldMessages = Object.values(
              fieldErrors as Record<string, string[] | undefined>
            ).find((arr) => Array.isArray(arr) && arr.length > 0);
            if (firstFieldMessages?.[0]) {
              fieldDetail = firstFieldMessages[0];
            }
          }
          const message =
            fieldDetail || errPayload?.message || response.statusText || "Request failed";
          const code = errPayload?.code || `HTTP_${response.status}`;
          throw new ApiClientError(
            message,
            response.status,
            code,
            errPayload?.details,
            correlationId
          );
        }

        // Return unpacked data if envelope exists, otherwise return root payload
        return (data?.data !== undefined ? data.data : data) as T;
      } catch (err: unknown) {
        clearTimeout(timeoutTimer);

        if (err instanceof ApiClientError) {
          // Do not retry 4xx errors
          if (err.status < 500 || attempt > retries) {
            throw err;
          }
        } else if (err instanceof DOMException && err.name === "AbortError") {
          throw new ApiClientError(
            "Request timed out or was aborted",
            408,
            "TIMEOUT",
            undefined,
            correlationId
          );
        }

        if (attempt > retries) {
          const message = err instanceof Error ? err.message : "Network error";
          throw new ApiClientError(message, 500, "NETWORK_ERROR", undefined, correlationId);
        }

        // Exponential backoff wait before retry
        await new Promise((resolve) => setTimeout(resolve, Math.pow(2, attempt) * 200));
      }
    }

    throw new ApiClientError(
      "Request retry budget exhausted",
      500,
      "RETRY_EXHAUSTED",
      undefined,
      correlationId
    );
  }

  // ==========================================
  // Auth API
  // ==========================================
  async getMe(): Promise<{ user: UserProfileDto }> {
    return this.request<{ user: UserProfileDto }>("/auth/me");
  }

  async login(credentials: { email: string; password: string }): Promise<AuthResponseDto> {
    return this.request<AuthResponseDto>("/auth/login", {
      method: "POST",
      body: JSON.stringify(credentials),
    });
  }

  async signup(data: {
    email: string;
    password: string;
    displayName?: string;
  }): Promise<AuthResponseDto> {
    return this.request<AuthResponseDto>("/auth/signup", {
      method: "POST",
      body: JSON.stringify(data),
    });
  }

  async logout(): Promise<{ message: string }> {
    return this.request<{ message: string }>("/auth/logout", {
      method: "POST",
    });
  }

  async resetPassword(email: string): Promise<{ message: string }> {
    return this.request<{ message: string }>("/auth/reset-password", {
      method: "POST",
      body: JSON.stringify({ email }),
    });
  }

  async confirmPasswordReset(token: string, newPassword: string): Promise<{ message: string }> {
    return this.request<{ message: string }>("/auth/reset-password/confirm", {
      method: "POST",
      body: JSON.stringify({ token, newPassword }),
    });
  }

  async deleteAccount(): Promise<{ success: boolean; deleted: boolean }> {
    return this.request<{ success: boolean; deleted: boolean }>("/auth/me", {
      method: "DELETE",
    });
  }

  // ==========================================
  // Sessions & Chat API
  // ==========================================
  async listSessions(limit = 50, offset = 0): Promise<{ sessions: SessionDto[] }> {
    return this.request<{ sessions: SessionDto[] }>(`/sessions?limit=${limit}&offset=${offset}`);
  }

  async getSession(sessionId: string): Promise<{ session: SessionDto }> {
    return this.request<{ session: SessionDto }>(`/sessions/${sessionId}`);
  }

  async createSession(title?: string): Promise<{ session: SessionDto }> {
    return this.request<{ session: SessionDto }>("/sessions", {
      method: "POST",
      body: JSON.stringify({ title: title || "New chat" }),
    });
  }

  /**
   * Atomic session creation with optional initial chat turn to prevent zombie session race conditions.
   */
  async createSessionWithInitialTurn(
    title: string,
    initialMessage: { message: string; clientTurnId?: string }
  ): Promise<CreateSessionWithTurnResponseDto> {
    return this.request<CreateSessionWithTurnResponseDto>("/sessions", {
      method: "POST",
      body: JSON.stringify({
        title,
        initialMessage,
      }),
      timeoutMs: 90000, // Allow full LangGraph agent turn
    });
  }

  async updateSession(
    sessionId: string,
    data: { title?: string; status?: "active" | "archived" }
  ): Promise<{ session: SessionDto }> {
    return this.request<{ session: SessionDto }>(`/sessions/${sessionId}`, {
      method: "PATCH",
      body: JSON.stringify(data),
    });
  }

  async deleteSession(sessionId: string): Promise<{ success: boolean }> {
    return this.request<{ success: boolean }>(`/sessions/${sessionId}`, {
      method: "DELETE",
    });
  }

  async getSessionMessages(
    sessionId: string,
    limit = 50,
    offset = 0,
    order = "desc"
  ): Promise<{ messages: MessageDto[] }> {
    return this.request<{ messages: MessageDto[] }>(
      `/sessions/${sessionId}/messages?limit=${limit}&offset=${offset}&order=${order}`
    );
  }

  async sendChatMessage(params: {
    sessionId: string;
    message: string;
    clientTurnId?: string;
    signal?: AbortSignal;
  }): Promise<ChatTurnOutputDto> {
    return this.request<ChatTurnOutputDto>("/chat", {
      method: "POST",
      body: JSON.stringify({
        sessionId: params.sessionId,
        message: params.message,
        clientTurnId: params.clientTurnId || `turn-${Date.now()}`,
      }),
      signal: params.signal,
      timeoutMs: 120000, // 120s for agentic tool reasoning
    });
  }

  async sendChatMessageStream(params: {
    sessionId: string;
    message: string;
    clientTurnId?: string;
    signal?: AbortSignal;
    onStatus?: (stage: string, detail?: string) => void;
    onDelta?: (chunk: string) => void;
  }): Promise<ChatTurnOutputDto> {
    const correlationId = this.generateCorrelationId();
    const res = await fetch(`${this.baseUrl}/chat/stream`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Correlation-ID": correlationId,
      },
      body: JSON.stringify({
        sessionId: params.sessionId,
        message: params.message,
        clientTurnId: params.clientTurnId || `turn-${Date.now()}`,
      }),
      signal: params.signal,
    });

    if (!res.ok) {
      const errData = await res.json().catch(() => ({}));
      const errPayload = errData?.error;
      throw new ApiClientError(
        errPayload?.message || res.statusText || "Streaming chat request failed",
        res.status,
        errPayload?.code || `HTTP_${res.status}`,
        errPayload?.details,
        correlationId
      );
    }

    if (!res.body) {
      throw new ApiClientError(
        "Streaming response body missing",
        500,
        "STREAM_ERROR",
        undefined,
        correlationId
      );
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let finalResult: ChatTurnOutputDto | null = null;

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      const frames = buffer.split("\n\n");
      buffer = frames.pop() || "";

      for (const frame of frames) {
        const lines = frame.split("\n");
        let eventName = "message";
        let dataLine = "";
        for (const line of lines) {
          if (line.startsWith("event: ")) eventName = line.slice(7).trim();
          else if (line.startsWith("data: ")) dataLine += line.slice(6);
        }
        if (!dataLine) continue;
        const payload = JSON.parse(dataLine) as Record<string, unknown>;
        if (eventName === "status") {
          params.onStatus?.(
            String(payload.stage || ""),
            payload.detail ? String(payload.detail) : undefined
          );
        } else if (eventName === "delta" && typeof payload.content === "string") {
          params.onDelta?.(payload.content);
        } else if (eventName === "error") {
          throw new ApiClientError(
            String(payload.message || "Chat streaming failed"),
            Number(payload.status || 500),
            String(payload.code || "STREAM_ERROR"),
            undefined,
            correlationId
          );
        } else if (eventName === "done") {
          finalResult = payload as unknown as ChatTurnOutputDto;
        }
      }
    }

    if (!finalResult) {
      throw new ApiClientError(
        "Stream ended before final turn result",
        502,
        "INCOMPLETE_STREAM",
        undefined,
        correlationId
      );
    }
    return finalResult;
  }

  // ==========================================
  // Memories API
  // ==========================================
  async listMemories(category?: string, key?: string): Promise<{ memories: MemoryDto[] }> {
    const params = new URLSearchParams();
    if (category) params.set("category", category);
    if (key) params.set("key", key);
    const qs = params.toString();
    return this.request<{ memories: MemoryDto[] }>(`/memories${qs ? `?${qs}` : ""}`);
  }

  async createMemory(data: {
    content: string;
    key?: string | null;
    category?: "global" | "contextual";
    supersede?: boolean;
  }): Promise<{ memory: MemoryDto; superseded?: boolean }> {
    return this.request<{ memory: MemoryDto; superseded?: boolean }>("/memories", {
      method: "POST",
      body: JSON.stringify(data),
    });
  }

  async updateMemory(
    memoryId: string,
    data: {
      content?: string;
      key?: string | null;
      category?: "global" | "contextual";
      status?: "active" | "superseded" | "deleted";
      supersede?: boolean;
    }
  ): Promise<{ memory: MemoryDto }> {
    return this.request<{ memory: MemoryDto }>(`/memories/${memoryId}`, {
      method: "PATCH",
      body: JSON.stringify(data),
    });
  }

  async deleteMemory(memoryId: string): Promise<{ success: boolean }> {
    return this.request<{ success: boolean }>(`/memories/${memoryId}`, {
      method: "DELETE",
    });
  }

  // ==========================================
  // Actions & Approvals API
  // ==========================================
  async getAction(actionId: string): Promise<{ action: PendingActionDto }> {
    return this.request<{ action: PendingActionDto }>(`/actions/${actionId}`);
  }

  async approveAction(
    actionId: string,
    expectedPayload?: { to?: string; subject?: string; body?: string; draftId?: string }
  ): Promise<{ status: string; result?: unknown }> {
    return this.request<{ status: string; result?: unknown }>(`/actions/${actionId}/approve`, {
      method: "POST",
      body: JSON.stringify({
        confirmed: true,
        ...(expectedPayload ? { expectedPayload } : {}),
      }),
    });
  }

  async rejectAction(actionId: string, reason?: string): Promise<{ success: boolean }> {
    return this.request<{ success: boolean }>(`/actions/${actionId}/reject`, {
      method: "POST",
      body: JSON.stringify({ reason }),
    });
  }

  // ==========================================
  // Integrations / Gmail API
  // ==========================================
  async getGmailStatus(): Promise<GmailStatusDto> {
    return this.request<GmailStatusDto>("/integrations/gmail/status");
  }

  async getGmailConnectUrl(): Promise<{ authorizationUrl: string }> {
    return this.request<{ authorizationUrl: string }>("/integrations/gmail/connect");
  }

  async disconnectGmail(): Promise<{ success: boolean; message: string }> {
    return this.request<{ success: boolean; message: string }>("/integrations/gmail", {
      method: "DELETE",
    });
  }
}

export const apiClient = new ApiClient();
