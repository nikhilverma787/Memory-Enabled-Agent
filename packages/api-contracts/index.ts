/**
 * Canonical Shared API Contracts and Types
 * Shared between backend API services and frontend client.
 */

export interface ApiResponse<T = unknown> {
  data: T;
  error?: null;
  meta?: {
    requestId?: string;
    correlationId?: string;
    timestamp?: string;
  };
}

export interface ApiErrorResponse {
  data?: null;
  error: {
    code: string;
    message: string;
    details?: unknown;
    correlationId?: string;
  };
}

// ==========================================
// User & Auth
// ==========================================
export interface UserProfileDto {
  id: string;
  email: string;
  displayName?: string | null;
  createdAt: string;
}

export interface AuthResponseDto {
  user: UserProfileDto;
  token?: string;
  message?: string;
}

// ==========================================
// Sessions & Messages
// ==========================================
export interface SessionDto {
  id: string;
  userId: string;
  title: string;
  status: "active" | "archived";
  createdAt: string;
  updatedAt: string;
}

export interface MessageDto {
  id: string;
  sessionId: string;
  role: "user" | "assistant" | "system";
  content: string;
  clientTurnId?: string | null;
  parentMessageId?: string | null;
  apiMetadata?: Record<string, unknown> | null;
  createdAt: string;
}

export interface ChatTurnOutputDto {
  sessionId: string;
  userMessage: {
    id: string;
    role: "user";
    content: string;
    createdAt: string;
  };
  assistantMessage: {
    id: string;
    role: "assistant";
    content: string;
    status: string;
    provider: string | null;
    model: string | null;
    createdAt: string;
  };
  usage: {
    inputTokens: number;
    outputTokens: number;
    totalTokens: number;
    latencyMs: number;
  };
  agent?: {
    steps: Array<{
      stepNumber: number;
      thought?: string;
      toolCall?: { id?: string; name: string; arguments: Record<string, unknown> };
      toolObservation?: { toolName: string; result: unknown; isError?: boolean };
      completedAction?: string;
    }>;
    toolsUsed: string[];
  };
}

export interface CreateSessionWithTurnResponseDto {
  session: SessionDto;
  turn?: ChatTurnOutputDto;
}

// ==========================================
// Memories
// ==========================================
export interface MemoryDto {
  id: string;
  userId: string;
  key: string | null;
  category: "global" | "contextual";
  content: string;
  status: "active" | "superseded" | "deleted";
  confidence?: number;
  createdAt: string;
  updatedAt: string;
}

// ==========================================
// Human-in-the-Loop Actions & Approvals
// ==========================================
export type ActionStatus =
  | "drafted"
  | "waiting_for_approval"
  | "approved"
  | "sending"
  | "sent"
  | "cancelled"
  | "expired"
  | "failed"
  | "unknown";

export interface PendingActionDto {
  id: string;
  userId: string;
  sessionId: string | null;
  actionType: "gmail_send_email" | "delete_memory" | "system_execute" | string;
  payload: {
    to?: string;
    subject?: string;
    body?: string;
    cc?: string;
    bcc?: string;
    threadId?: string;
    draftId?: string;
    [key: string]: unknown;
  };
  contentHash: string;
  status: ActionStatus;
  executionResult?: Record<string, unknown> | null;
  errorMessage?: string | null;
  expiresAt: string;
  approvedAt?: string | null;
  executedAt?: string | null;
  createdAt: string;
  updatedAt: string;
}

// ==========================================
// Integrations / Gmail
// ==========================================
export interface GmailStatusDto {
  connected: boolean;
  email?: string | null;
  scopes?: string[];
  connectedAt?: string | null;
}
