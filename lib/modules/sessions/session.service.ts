import {
  listSessionsForUser,
  countSessionsForUser,
  createSessionForUser,
  getSessionForUser,
  updateSessionForUser,
  deleteSessionForUser,
  Session,
} from "@/lib/db/queries/sessions";
import {
  listMessagesForSession,
  countMessagesForSession,
  Message,
} from "@/lib/db/queries/messages";
import { verifySessionOwnership } from "@/lib/auth/permissions";
import { ApiError } from "@/lib/api/api-error";
import { ApiErrorCode } from "@/lib/api/error-codes";
import { UpdateSessionInput } from "@/lib/validation/session";

export interface PaginationMetadata {
  limit: number;
  offset: number;
  total: number;
  hasMore: boolean;
}

export class SessionService {
  async listSessions(
    userId: string,
    limit = 50,
    offset = 0
  ): Promise<{ sessions: Session[]; pagination: PaginationMetadata }> {
    const clampedLimit = Math.min(Math.max(limit, 1), 100);
    const clampedOffset = Math.max(offset, 0);
    const [sessions, total] = await Promise.all([
      listSessionsForUser(userId, clampedLimit, clampedOffset),
      countSessionsForUser(userId),
    ]);
    return {
      sessions,
      pagination: {
        limit: clampedLimit,
        offset: clampedOffset,
        total,
        hasMore: clampedOffset + sessions.length < total,
      },
    };
  }

  async createSession(userId: string, title = "New chat"): Promise<{ session: Session }> {
    const session = await createSessionForUser(userId, title);
    return { session };
  }

  async createSessionWithInitialTurn(
    userId: string,
    title = "New chat",
    initialMessage?: { message: string; clientTurnId?: string }
  ): Promise<{ session: Session; turn?: unknown }> {
    const session = await createSessionForUser(userId, title);
    if (!initialMessage || !initialMessage.message?.trim()) {
      return { session };
    }

    const { chatService } = await import("@/lib/modules/chat/chat.service");
    const turn = await chatService.processChatTurn({
      userId,
      sessionId: session.id,
      clientTurnId:
        initialMessage.clientTurnId ||
        `turn-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      message: initialMessage.message.trim(),
    });

    return { session, turn };
  }

  async getSession(userId: string, sessionId: string): Promise<{ session: Session }> {
    const session = await getSessionForUser(userId, sessionId);
    if (!session) {
      throw ApiError.notFound("Session not found", ApiErrorCode.SESSION_NOT_FOUND);
    }
    return { session };
  }

  async updateSession(
    userId: string,
    sessionId: string,
    updates: UpdateSessionInput
  ): Promise<{ session: Session }> {
    const updated = await updateSessionForUser(userId, sessionId, updates);
    if (!updated) {
      throw ApiError.notFound("Session not found or inaccessible", ApiErrorCode.SESSION_NOT_FOUND);
    }
    return { session: updated };
  }

  async deleteSession(userId: string, sessionId: string): Promise<{ success: true }> {
    const deleted = await deleteSessionForUser(userId, sessionId);
    if (!deleted) {
      throw ApiError.notFound("Session not found or inaccessible", ApiErrorCode.SESSION_NOT_FOUND);
    }
    return { success: true };
  }

  async getSessionMessages(
    userId: string,
    sessionId: string,
    limit = 50,
    offset = 0,
    order: "asc" | "desc" = "asc"
  ): Promise<{ messages: Message[]; pagination: PaginationMetadata }> {
    const isOwner = await verifySessionOwnership(userId, sessionId);
    if (!isOwner) {
      throw ApiError.notFound("Session not found or inaccessible", ApiErrorCode.SESSION_NOT_FOUND);
    }

    const clampedLimit = Math.min(Math.max(limit, 1), 200);
    const clampedOffset = Math.max(offset, 0);
    const [messages, total] = await Promise.all([
      listMessagesForSession(userId, sessionId, clampedLimit, clampedOffset, order),
      countMessagesForSession(userId, sessionId),
    ]);

    return {
      messages,
      pagination: {
        limit: clampedLimit,
        offset: clampedOffset,
        total,
        hasMore: clampedOffset + messages.length < total,
      },
    };
  }
}

export const sessionService = new SessionService();
