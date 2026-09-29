import { query } from "@/lib/db/client";
import { searchCrossSessionTurns } from "@/lib/db/queries/conversation-turns";

export interface HistoricalMessageExcerpt {
  messageId: string;
  sessionId: string;
  sessionTitle: string;
  role: string;
  content: string;
  createdAt: string;
}

export async function searchUserHistory(
  userId: string,
  searchTerm: string,
  currentSessionId?: string,
  limit = 5
): Promise<HistoricalMessageExcerpt[]> {
  const trimmed = searchTerm.trim();
  if (!trimmed) return [];

  // 1. Try modern cross-session conversation turn search (Vector pgvector + Turn FTS)
  const turns = await searchCrossSessionTurns({
    userId,
    currentMessage: trimmed,
    currentSessionId,
    limit,
  });

  if (turns.length > 0) {
    const excerpts: HistoricalMessageExcerpt[] = [];
    const eligibleTurns = turns.slice(0, limit);
    for (const t of eligibleTurns) {
      excerpts.push({
        messageId: `${t.turnId}-user`,
        sessionId: t.sessionId,
        sessionTitle: t.sessionTitle,
        role: "user",
        content: t.userContent,
        createdAt: t.userCreatedAt || t.createdAt || new Date().toISOString(),
      });
      excerpts.push({
        messageId: `${t.turnId}-assistant`,
        sessionId: t.sessionId,
        sessionTitle: t.sessionTitle,
        role: "assistant",
        content: t.assistantContent,
        createdAt: t.assistantCreatedAt || t.createdAt || new Date().toISOString(),
      });
    }
    return excerpts;
  }

  // 2. Fallback to direct messages table full-text search with complete exchange reconstruction
  const keywords = trimmed
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((w) => w.length >= 3);

  if (keywords.length === 0) return [];

  const orQuery = keywords.join(" | ");
  const params: unknown[] = [userId, orQuery, keywords, limit];
  let excludeClause = "";

  if (currentSessionId) {
    params.push(currentSessionId);
    excludeClause = `AND s.id != $${params.length}`;
  }

  const sql = `
    SELECT m.id,
           m.session_id,
           s.title AS session_title,
           m.role,
           m.content,
           m.parent_message_id,
           m.created_at,
           ts_rank(to_tsvector('english', m.content), to_tsquery('english', $2)) AS rank
    FROM public.messages AS m
    JOIN public.sessions AS s ON s.id = m.session_id
    WHERE s.user_id = $1
      AND m.status = 'completed'
      ${excludeClause}
      AND (
        to_tsvector('english', m.content) @@ to_tsquery('english', $2)
        OR EXISTS (
          SELECT 1 FROM unnest($3::text[]) AS kw
          WHERE m.content ILIKE '%' || kw || '%'
        )
      )
    ORDER BY rank DESC, m.created_at DESC, m.id ASC
    LIMIT $4
  `;

  interface MatchedRow {
    id: string;
    session_id: string;
    session_title: string;
    role: string;
    content: string;
    parent_message_id: string | null;
    created_at: string;
  }

  const result = await query<MatchedRow>(sql, params);
  const excerpts: HistoricalMessageExcerpt[] = [];
  const seenTurnKeys = new Set<string>();

  for (const row of result.rows) {
    let userMsg: { id: string; content: string; createdAt: string } | null = null;
    let asstMsg: { id: string; content: string; createdAt: string } | null = null;

    if (row.role === "user") {
      userMsg = { id: row.id, content: row.content, createdAt: row.created_at };
      let asstRes = await query<{ id: string; content: string; created_at: string }>(
        `SELECT id, content, created_at FROM public.messages WHERE session_id = $1 AND parent_message_id = $2 LIMIT 1`,
        [row.session_id, row.id]
      );
      if (!asstRes.rows[0]) {
        asstRes = await query<{ id: string; content: string; created_at: string }>(
          `SELECT id, content, created_at FROM public.messages WHERE session_id = $1 AND role = 'assistant' AND created_at >= $2 ORDER BY created_at ASC, id ASC LIMIT 1`,
          [row.session_id, row.created_at]
        );
      }
      if (asstRes.rows[0]) {
        asstMsg = { id: asstRes.rows[0].id, content: asstRes.rows[0].content, createdAt: asstRes.rows[0].created_at };
      }
    } else if (row.role === "assistant") {
      asstMsg = { id: row.id, content: row.content, createdAt: row.created_at };
      let userRes = row.parent_message_id
        ? await query<{ id: string; content: string; created_at: string }>(
            `SELECT id, content, created_at FROM public.messages WHERE id = $1 LIMIT 1`,
            [row.parent_message_id]
          )
        : { rows: [] };
      if (!userRes.rows[0]) {
        userRes = await query<{ id: string; content: string; created_at: string }>(
          `SELECT id, content, created_at FROM public.messages WHERE session_id = $1 AND role = 'user' AND created_at <= $2 ORDER BY created_at DESC, id DESC LIMIT 1`,
          [row.session_id, row.created_at]
        );
      }
      if (userRes.rows[0]) {
        userMsg = { id: userRes.rows[0].id, content: userRes.rows[0].content, createdAt: userRes.rows[0].created_at };
      }
    }

    if (userMsg && asstMsg) {
      const turnKey = `${userMsg.id}-${asstMsg.id}`;
      if (!seenTurnKeys.has(turnKey)) {
        seenTurnKeys.add(turnKey);
        // Include the directly matching message first, followed by its conversation counterpart
        const first = row.role === "assistant" ? asstMsg : userMsg;
        const second = row.role === "assistant" ? userMsg : asstMsg;
        const firstRole = row.role === "assistant" ? "assistant" : "user";
        const secondRole = row.role === "assistant" ? "user" : "assistant";

        excerpts.push({
          messageId: first.id,
          sessionId: row.session_id,
          sessionTitle: row.session_title,
          role: firstRole,
          content: first.content,
          createdAt: first.createdAt,
        });
        excerpts.push({
          messageId: second.id,
          sessionId: row.session_id,
          sessionTitle: row.session_title,
          role: secondRole,
          content: second.content,
          createdAt: second.createdAt,
        });
      }
    } else {
      if (!seenTurnKeys.has(row.id)) {
        seenTurnKeys.add(row.id);
        excerpts.push({
          messageId: row.id,
          sessionId: row.session_id,
          sessionTitle: row.session_title,
          role: row.role,
          content: row.content,
          createdAt: row.created_at,
        });
      }
    }
  }

  return excerpts;
}
