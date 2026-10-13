import { query, withTransaction } from "@/lib/db/client";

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
  const orderClause =
    order === "desc"
      ? "ORDER BY m.created_at DESC, (CASE WHEN m.role = 'user' THEN 0 ELSE 1 END) DESC, m.id DESC"
      : "ORDER BY m.created_at ASC, (CASE WHEN m.role = 'user' THEN 0 ELSE 1 END) ASC, m.id ASC";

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

export async function countMessagesForSession(userId: string, sessionId: string): Promise<number> {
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
    `INSERT INTO public.messages (session_id, role, content, provider, model, request_id, status, api_metadata, parent_message_id, created_at)
     VALUES (
       $1, 'assistant', $2, $3, $4, $5, $6, $7, $8,
       GREATEST(clock_timestamp(), COALESCE((SELECT created_at + interval '1 millisecond' FROM public.messages WHERE id = $8), clock_timestamp()))
     )
     RETURNING id, session_id, role, content, provider, model, request_id, status, api_metadata, client_turn_id, parent_message_id, embedding_model, created_at`,
    [
      sessionId,
      content,
      provider,
      model,
      requestId || null,
      status,
      JSON.stringify(apiMetadata),
      parentMessageId || null,
    ]
  );
  return result.rows[0];
}

export async function updateAssistantMessage(
  messageId: string,
  updates: {
    content?: string;
    provider?: string | null;
    model?: string | null;
    requestId?: string | null;
    status?: MessageStatus;
    apiMetadata?: Record<string, unknown>;
  }
): Promise<Message> {
  const result = await query<Message>(
    `UPDATE public.messages
     SET content = COALESCE($2, content),
         provider = COALESCE($3, provider),
         model = COALESCE($4, model),
         request_id = COALESCE($5, request_id),
         status = COALESCE($6, status),
         api_metadata = COALESCE($7::jsonb, api_metadata),
         created_at = CASE WHEN $6 IN ('completed', 'failed') THEN GREATEST(created_at, clock_timestamp()) ELSE created_at END
     WHERE id = $1
     RETURNING id, session_id, role, content, provider, model, request_id, status, api_metadata, client_turn_id, parent_message_id, embedding_model, created_at`,
    [
      messageId,
      updates.content ?? null,
      updates.provider ?? null,
      updates.model ?? null,
      updates.requestId ?? null,
      updates.status ?? null,
      updates.apiMetadata ? JSON.stringify(updates.apiMetadata) : null,
    ]
  );
  return result.rows[0];
}

/**
 * Atomically initializes (or resolves an existing) user + pending assistant turn pair.
 * Handles concurrent duplicate clientTurnId races gracefully.
 */
export async function initializeChatTurnMessages(
  sessionId: string,
  userContent: string,
  clientTurnId: string,
  defaultProvider: string,
  defaultModel: string
): Promise<{ userMessage: Message; assistantMessage: Message }> {
  try {
    return await withTransaction(async (client) => {
      const existingUser = await client.query<Message>(
        `SELECT id, session_id, role, content, provider, model, request_id, status, api_metadata, client_turn_id, parent_message_id, embedding_model, created_at
         FROM public.messages
         WHERE session_id = $1 AND client_turn_id = $2
         LIMIT 1`,
        [sessionId, clientTurnId]
      );

      let userMessage = existingUser.rows[0];
      if (!userMessage) {
        const insertedUser = await client.query<Message>(
          `INSERT INTO public.messages (session_id, role, content, status, client_turn_id, created_at)
           VALUES ($1, 'user', $2, 'completed', $3, clock_timestamp())
           RETURNING id, session_id, role, content, provider, model, request_id, status, api_metadata, client_turn_id, parent_message_id, embedding_model, created_at`,
          [sessionId, userContent, clientTurnId]
        );
        userMessage = insertedUser.rows[0];
      }

      const existingAsst = await client.query<Message>(
        `SELECT id, session_id, role, content, provider, model, request_id, status, api_metadata, client_turn_id, parent_message_id, embedding_model, created_at
         FROM public.messages
         WHERE session_id = $1 AND parent_message_id = $2
         ORDER BY created_at ASC, id ASC
         LIMIT 1
         FOR UPDATE`,
        [sessionId, userMessage.id]
      );

      let assistantMessage = existingAsst.rows[0];
      if (!assistantMessage) {
        const insertedAsst = await client.query<Message>(
          `INSERT INTO public.messages (session_id, role, content, provider, model, status, api_metadata, parent_message_id, created_at)
           VALUES ($1, 'assistant', '', $2, $3, 'pending', '{}'::jsonb, $4, GREATEST(clock_timestamp(), $5::timestamptz + interval '1 millisecond'))
           RETURNING id, session_id, role, content, provider, model, request_id, status, api_metadata, client_turn_id, parent_message_id, embedding_model, created_at`,
          [sessionId, defaultProvider, defaultModel, userMessage.id, userMessage.created_at]
        );
        assistantMessage = insertedAsst.rows[0];
      }

      return { userMessage, assistantMessage };
    });
  } catch (err: unknown) {
    if (err instanceof Error && "code" in err && (err as { code: string }).code === "23505") {
      const userMessage = await getMessageByTurnId(sessionId, clientTurnId);
      if (userMessage) {
        const assistantMessage =
          (await getAssistantMessageForTurn(sessionId, userMessage.id)) ||
          (await insertAssistantMessage(
            sessionId,
            "",
            defaultProvider,
            defaultModel,
            undefined,
            {},
            "pending",
            userMessage.id
          ));
        return { userMessage, assistantMessage };
      }
    }
    throw err;
  }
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

/**
 * Atomically claims an exclusive in-flight execution lease on an assistant message row.
 * Prevents duplicate concurrent execution for the same clientTurnId while recovering
 * cleanly if a previous worker crashed and its lease expired.
 */
export async function claimTurnExecutionLease(
  assistantMessageId: string,
  leaseSeconds = 90
): Promise<boolean> {
  const result = await query<{ id: string }>(
    `UPDATE public.messages
     SET status = 'pending',
         content = '',
         api_metadata = COALESCE(api_metadata, '{}'::jsonb) || jsonb_build_object(
           'executionState', 'running',
           'leaseUntil', (now() + ($2::int * interval '1 second'))::text
         )
     WHERE id = $1
       AND (
         status = 'failed'
         OR (
           status = 'pending'
           AND (
             COALESCE(api_metadata->>'executionState', '') != 'running'
             OR NULLIF(api_metadata->>'leaseUntil', '') IS NULL
             OR (api_metadata->>'leaseUntil')::timestamptz < now()
           )
         )
       )
     RETURNING id`,
    [assistantMessageId, leaseSeconds]
  );
  return (result.rowCount ?? 0) > 0;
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
     ORDER BY created_at DESC, (CASE WHEN role = 'user' THEN 0 ELSE 1 END) DESC, id DESC
     LIMIT $2`,
    params
  );
  // Return in chronological order for prompt building
  return result.rows.reverse();
}
