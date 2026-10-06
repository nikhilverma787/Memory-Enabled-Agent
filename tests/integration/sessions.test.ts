import { describe, it, expect, beforeAll, afterAll } from "vitest";
import dotenv from "dotenv";
dotenv.config({ path: ".env.local" });

import { query, closeDbPool } from "@/lib/db/client";
import {
  createSessionForUser,
  listSessionsForUser,
  getSessionForUser,
  updateSessionForUser,
  deleteSessionForUser,
} from "@/lib/db/queries/sessions";

describe("Session Data Access Layer", () => {
  const userA = "a0a0a0a0-a0a0-a0a0-a0a0-a0a0a0a0a0a0";
  const userB = "b0b0b0b0-b0b0-b0b0-b0b0-b0b0b0b0b0b0";

  beforeAll(async () => {
    // Clean up test data
    await query("DELETE FROM public.sessions WHERE user_id IN ($1, $2)", [userA, userB]);
    await query(
      "DELETE FROM public.users WHERE id IN ($1, $2) OR email IN ('session_user_a@example.com', 'session_user_b@example.com')",
      [userA, userB]
    );
    // Create test user records
    await query(
      "INSERT INTO public.users (id, email) VALUES ($1, 'session_user_a@example.com'), ($2, 'session_user_b@example.com')",
      [userA, userB]
    );
  });

  afterAll(async () => {
    await query("DELETE FROM public.sessions WHERE user_id IN ($1, $2)", [userA, userB]);
    await query(
      "DELETE FROM public.users WHERE id IN ($1, $2) OR email IN ('session_user_a@example.com', 'session_user_b@example.com')",
      [userA, userB]
    );
    await closeDbPool();
  });

  it("should create a new session for a user", async () => {
    const session = await createSessionForUser(userA, "First chat");
    expect(session).toBeDefined();
    expect(session.id).toBeTruthy();
    expect(session.user_id).toBe(userA);
    expect(session.title).toBe("First chat");
    expect(session.status).toBe("active");
  });

  it("should list sessions in updated_at DESC order", async () => {
    const _s1 = await createSessionForUser(userA, "Chat 1");
    // small delay to have distinct timestamps
    await new Promise((r) => setTimeout(r, 20));
    const s2 = await createSessionForUser(userA, "Chat 2");

    const sessions = await listSessionsForUser(userA);
    expect(sessions.length).toBeGreaterThanOrEqual(2);
    expect(sessions[0].id).toBe(s2.id);
  });

  it("should enforce user ownership isolation (User B cannot access User A's session)", async () => {
    const sessionA = await createSessionForUser(userA, "Private Chat A");

    const fetchedByA = await getSessionForUser(userA, sessionA.id);
    expect(fetchedByA).not.toBeNull();
    expect(fetchedByA?.id).toBe(sessionA.id);

    // User B tries to fetch User A's session
    const fetchedByB = await getSessionForUser(userB, sessionA.id);
    expect(fetchedByB).toBeNull();

    // User B tries to update User A's session
    const updatedByB = await updateSessionForUser(userB, sessionA.id, { title: "Hacked Title" });
    expect(updatedByB).toBeNull();

    // User B tries to delete User A's session
    const deletedByB = await deleteSessionForUser(userB, sessionA.id);
    expect(deletedByB).toBe(false);

    // Verify session still exists and has original title
    const checkOriginal = await getSessionForUser(userA, sessionA.id);
    expect(checkOriginal?.title).toBe("Private Chat A");
  });

  it("should update session title and archive status", async () => {
    const session = await createSessionForUser(userA, "Initial title");
    const updated = await updateSessionForUser(userA, session.id, {
      title: "Updated title",
      status: "archived",
    });

    expect(updated?.title).toBe("Updated title");
    expect(updated?.status).toBe("archived");
  });

  it("should delete a session", async () => {
    const session = await createSessionForUser(userA, "To be deleted");
    const deleted = await deleteSessionForUser(userA, session.id);
    expect(deleted).toBe(true);

    const fetched = await getSessionForUser(userA, session.id);
    expect(fetched).toBeNull();
  });
});
