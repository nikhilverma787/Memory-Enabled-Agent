import { query } from "@/lib/db/client";

export type MessageRole = "user" | "assistant" | "system" | "tool";
export type MessageStatus = "pending" | "completed" | "failed";

export interface Message {
  id: string;
  session_id: string;
  role: MessageRole;
  content: string;
  provider: string | null;
  model: string | null;
  request_id: string | null;
  status: MessageStatus;
  api_metadata: Record<string, unknown>;
  client_turn_id: string | null;
  parent_message_id: string | null;
  embedding_model: string | null;
  created_at: string;
}

export async function listMessagesForSession(
  userId: string,
  sessionId: string,
  limit = 100,
  offset = 0,
  order: "asc" | "desc" = "asc"
): Promise<Message[]> {
  const orderClause = order === "desc" 
    ? "ORDER BY m.created_at DESC, m.id DESC" 
    : "ORDER BY m.created_at ASC, m.id ASC";

  const result = await query<Message>(
    `SELECT m.id, m.session_id, m.role, m.content, m.provider, m.model,
            m.request_id, m.status, m.api_metadata, m.client_turn_id,
            m.parent_message_id, m.embedding_model, m.created_at
     FROM public.messages AS m
     JOIN public.sessions AS s ON s.id = m.session_id
     WHERE s.user_id = $1 AND s.id = $2
     ${orderClause}
     LIMIT $3 OFFSET $4`,
    [userId, sessionId, limit, offset]
  );
  return result.rows;
}

export async function countMessagesForSession(
  userId: string,
  sessionId: string
): Promise<number> {
  const result = await query<{ count: string }>(
    `SELECT COUNT(*)::text AS count
     FROM public.messages AS m
     JOIN public.sessions AS s ON s.id = m.session_id
     WHERE s.user_id = $1 AND s.id = $2`,
    [userId, sessionId]
  );
  return parseInt(result.rows[0]?.count || "0", 10);
}

export async function insertUserMessage(
  sessionId: string,
  content: string,
  clientTurnId?: string
): Promise<Message> {
  const result = await query<Message>(
    `INSERT INTO public.messages (session_id, role, content, status, client_turn_id)
     VALUES ($1, 'user', $2, 'completed', $3)
     RETURNING id, session_id, role, content, provider, model, request_id, status, api_metadata, client_turn_id, parent_message_id, embedding_model, created_at`,
    [sessionId, content, clientTurnId || null]
  );
  return result.rows[0];
}

export async function insertAssistantMessage(
  sessionId: string,
  content: string,
  provider: string,
  model: string,
  requestId?: string,
  apiMetadata: Record<string, unknown> = {},
  status: MessageStatus = "completed",
  parentMessageId?: string | null
): Promise<Message> {
  const result = await query<Message>(
    `INSERT INTO public.messages (session_id, role, content, provider, model, request_id, status, api_metadata, parent_message_id)
     VALUES ($1, 'assistant', $2, $3, $4, $5, $6, $7, $8)
     RETURNING id, session_id, role, content, provider, model, request_id, status, api_metadata, client_turn_id, parent_message_id, embedding_model, created_at`,
    [sessionId, content, provider, model, requestId || null, status, JSON.stringify(apiMetadata), parentMessageId || null]
  );
  return result.rows[0];
}

export async function getMessageByTurnId(
  sessionId: string,
  clientTurnId: string
): Promise<Message | null> {
  const result = await query<Message>(
    `SELECT id, session_id, role, content, provider, model, request_id, status, api_metadata, client_turn_id, parent_message_id, embedding_model, created_at
     FROM public.messages
     WHERE session_id = $1 AND client_turn_id = $2
     LIMIT 1`,
    [sessionId, clientTurnId]
  );
  return result.rows[0] || null;
}

export async function getAssistantMessageForTurn(
  sessionId: string,
  userMessageId: string
): Promise<Message | null> {
  const result = await query<Message>(
    `SELECT id, session_id, role, content, provider, model, request_id, status, api_metadata, client_turn_id, parent_message_id, embedding_model, created_at
     FROM public.messages
     WHERE session_id = $1 AND parent_message_id = $2
     ORDER BY created_at ASC, id ASC
     LIMIT 1`,
    [sessionId, userMessageId]
  );
  return result.rows[0] || null;
}

export async function getRecentMessagesForContext(
  sessionId: string,
  limit = 20,
  excludeMessageId?: string
): Promise<Message[]> {
  const params: unknown[] = [sessionId, limit];
  let excludeClause = "";
  if (excludeMessageId) {
    excludeClause = "AND id != $3";
    params.push(excludeMessageId);
  }

  const result = await query<Message>(
    `SELECT id, session_id, role, content, provider, model, request_id, status, api_metadata, client_turn_id, parent_message_id, embedding_model, created_at
     FROM public.messages
     WHERE session_id = $1 AND status = 'completed' ${excludeClause}
     ORDER BY created_at DESC, id DESC
     LIMIT $2`,
    params
  );
  // Return in chronological order for prompt building
  return result.rows.reverse();
}
