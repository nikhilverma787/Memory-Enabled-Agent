import { query } from "@/lib/db/client";
import { AuthorizationError } from "./types";

export async function verifySessionOwnership(userId: string, sessionId: string): Promise<boolean> {
  const result = await query(
    `SELECT 1 FROM public.sessions WHERE id = $1 AND user_id = $2 LIMIT 1`,
    [sessionId, userId]
  );
  return (result.rowCount ?? 0) > 0;
}

export async function assertSessionOwnership(userId: string, sessionId: string): Promise<void> {
  const owned = await verifySessionOwnership(userId, sessionId);
  if (!owned) {
    throw new AuthorizationError("Session not found or inaccessible");
  }
}

export async function verifyMemoryOwnership(userId: string, memoryId: string): Promise<boolean> {
  const result = await query(
    `SELECT 1 FROM public.memories WHERE id = $1 AND user_id = $2 LIMIT 1`,
    [memoryId, userId]
  );
  return (result.rowCount ?? 0) > 0;
}

export async function assertMemoryOwnership(userId: string, memoryId: string): Promise<void> {
  const owned = await verifyMemoryOwnership(userId, memoryId);
  if (!owned) {
    throw new AuthorizationError("Memory not found or inaccessible");
  }
}
