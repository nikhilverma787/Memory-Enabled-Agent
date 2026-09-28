import { query } from "@/lib/db/client";

export interface Session {
  id: string;
  user_id: string;
  title: string;
  status: "active" | "archived";
  summary: string | null;
  summary_through_message_id: string | null;
  created_at: string;
  updated_at: string;
}

export async function listSessionsForUser(
  userId: string,
  limit = 50,
  offset = 0
): Promise<Session[]> {
  const params: unknown[] = [userId, limit, offset];

  const result = await query<Session>(
    `SELECT id, user_id, title, status, summary, summary_through_message_id, created_at, updated_at
     FROM public.sessions
     WHERE user_id = $1
     ORDER BY updated_at DESC
     LIMIT $2 OFFSET $3`,
    params
  );
  return result.rows;
}

export async function countSessionsForUser(userId: string): Promise<number> {
  const result = await query<{ count: string }>(
    `SELECT COUNT(*)::text AS count
     FROM public.sessions
     WHERE user_id = $1`,
    [userId]
  );
  return parseInt(result.rows[0]?.count || "0", 10);
}

export async function createSessionForUser(
  userId: string,
  title = "New chat"
): Promise<Session> {
  const result = await query<Session>(
    `INSERT INTO public.sessions (user_id, title, status)
     VALUES ($1, $2, 'active')
     RETURNING id, user_id, title, status, summary, summary_through_message_id, created_at, updated_at`,
    [userId, title]
  );
  return result.rows[0];
}

export async function getSessionForUser(
  userId: string,
  sessionId: string
): Promise<Session | null> {
  const result = await query<Session>(
    `SELECT id, user_id, title, status, summary, summary_through_message_id, created_at, updated_at
     FROM public.sessions
     WHERE id = $1 AND user_id = $2
     LIMIT 1`,
    [sessionId, userId]
  );
  return result.rows[0] || null;
}

export async function updateSessionForUser(
  userId: string,
  sessionId: string,
  updates: {
    title?: string;
    status?: "active" | "archived";
    summary?: string;
    summaryThroughMessageId?: string;
  }
): Promise<Session | null> {
  const fields: string[] = [];
  const values: unknown[] = [sessionId, userId];
  let paramIndex = 3;

  if (updates.title !== undefined) {
    fields.push(`title = $${paramIndex++}`);
    values.push(updates.title);
  }
  if (updates.status !== undefined) {
    fields.push(`status = $${paramIndex++}`);
    values.push(updates.status);
  }
  if (updates.summary !== undefined) {
    fields.push(`summary = $${paramIndex++}`);
    values.push(updates.summary);
  }
  if (updates.summaryThroughMessageId !== undefined) {
    fields.push(`summary_through_message_id = $${paramIndex++}`);
    values.push(updates.summaryThroughMessageId);
  }

  if (fields.length === 0) {
    return getSessionForUser(userId, sessionId);
  }

  fields.push(`updated_at = now()`);

  const sql = `
    UPDATE public.sessions
    SET ${fields.join(", ")}
    WHERE id = $1 AND user_id = $2
    RETURNING id, user_id, title, status, summary, summary_through_message_id, created_at, updated_at
  `;

  const result = await query<Session>(sql, values);
  return result.rows[0] || null;
}

export async function touchSession(sessionId: string): Promise<void> {
  await query(
    `UPDATE public.sessions
     SET updated_at = now()
     WHERE id = $1`,
    [sessionId]
  );
}

export async function deleteSessionForUser(
  userId: string,
  sessionId: string
): Promise<boolean> {
  const result = await query(
    `DELETE FROM public.sessions
     WHERE id = $1 AND user_id = $2`,
    [sessionId, userId]
  );
  return (result.rowCount ?? 0) > 0;
}
