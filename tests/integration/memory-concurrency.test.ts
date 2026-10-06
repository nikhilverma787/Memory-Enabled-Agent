import { describe, it, expect, beforeEach, afterAll } from "vitest";
import { query, withTransaction } from "@/lib/db/client";
import {
  createMemoryForUser,
  supersedeMemoryForUser,
  deleteMemoryForUser,
  retrieveRelevantMemoriesForContext,
  listMemoriesForUser,
} from "@/lib/db/queries/memories";

describe("Memory Lifecycle, Key Uniqueness, and Concurrency Integrity", () => {
  const aliceUserId = "77771111-7777-7777-7777-111111111111";
  const eveUserId = "77772222-7777-7777-7777-222222222222";

  beforeEach(async () => {
    await query("DELETE FROM public.memories WHERE user_id IN ($1, $2)", [aliceUserId, eveUserId]);
    await query("DELETE FROM public.users WHERE id IN ($1, $2)", [aliceUserId, eveUserId]);

    await query(
      "INSERT INTO public.users (id, email) VALUES ($1, 'alice.mem@test.internal'), ($2, 'eve.mem@test.internal') ON CONFLICT DO NOTHING",
      [aliceUserId, eveUserId]
    );
  });

  afterAll(async () => {
    await query("DELETE FROM public.memories WHERE user_id IN ($1, $2)", [aliceUserId, eveUserId]);
    await query("DELETE FROM public.users WHERE id IN ($1, $2)", [aliceUserId, eveUserId]);
  });

  it("should prevent two different contents with the same (user, key) from both being active", async () => {
    // 1. Create initial active memory with key 'db_pool'
    await createMemoryForUser(aliceUserId, "Max 20 database connections", {
      category: "global",
      key: "db_pool",
    });

    // 2. Attempt to create another active memory with a different content but the SAME key
    let threwDuplicateError = false;
    try {
      await createMemoryForUser(aliceUserId, "Max 35 database connections", {
        category: "global",
        key: "db_pool",
      });
    } catch (err: unknown) {
      if (err instanceof Error && "code" in err && (err as { code: string }).code === "23505") {
        threwDuplicateError = true;
      }
    }

    expect(threwDuplicateError).toBe(true);

    // Verify only the first one remains active
    const active = await listMemoriesForUser(aliceUserId, { key: "db_pool" });
    expect(active.length).toBe(1);
    expect(active[0].content).toBe("Max 20 database connections");
  });

  it("should allow different keys to be active simultaneously", async () => {
    const mem1 = await createMemoryForUser(aliceUserId, "PostgreSQL 16", {
      category: "global",
      key: "db_version",
    });

    const mem2 = await createMemoryForUser(aliceUserId, "Max 20 connections", {
      category: "global",
      key: "db_pool",
    });

    expect(mem1.id).toBeDefined();
    expect(mem2.id).toBeDefined();

    const active = await listMemoriesForUser(aliceUserId, "active");
    expect(active.length).toBeGreaterThanOrEqual(2);
  });

  it("should allow different users to have the identical key without conflicts", async () => {
    const aliceMem = await createMemoryForUser(aliceUserId, "Alice secret config", {
      category: "global",
      key: "secret_config",
    });

    const eveMem = await createMemoryForUser(eveUserId, "Eve separate config", {
      category: "global",
      key: "secret_config",
    });

    expect(aliceMem.id).toBeDefined();
    expect(eveMem.id).toBeDefined();

    const aliceList = await listMemoriesForUser(aliceUserId, { key: "secret_config" });
    const eveList = await listMemoriesForUser(eveUserId, { key: "secret_config" });
    expect(aliceList[0].content).toBe("Alice secret config");
    expect(eveList[0].content).toBe("Eve separate config");
  });

  it("should check memory ownership inside transaction and refuse superseding by another user", async () => {
    const aliceMem = await createMemoryForUser(aliceUserId, "Alice private database key", {
      category: "global",
      key: "db_key",
    });

    const eveAttempt = await supersedeMemoryForUser(
      eveUserId,
      aliceMem.id,
      "Eve compromised database key"
    );

    expect(eveAttempt).toBeNull();

    const currentAliceMem = await listMemoriesForUser(aliceUserId, "active");
    expect(currentAliceMem.length).toBe(1);
    expect(currentAliceMem[0].content).toBe("Alice private database key");
  });

  it("should only allow superseding active memories and reject superseding superseded or deleted memories", async () => {
    const mem = await createMemoryForUser(aliceUserId, "Initial connection limit 10", {
      category: "global",
      key: "conn_limit",
    });

    // 1. First superseding succeeds
    const v2 = await supersedeMemoryForUser(aliceUserId, mem.id, "Updated connection limit 25");
    expect(v2).not.toBeNull();
    expect(v2?.content).toBe("Updated connection limit 25");
    expect(v2?.key).toBe("conn_limit");

    // 2. Second attempt to supersede the already superseded v1 must fail (returns null)
    const secondAttempt = await supersedeMemoryForUser(
      aliceUserId,
      mem.id,
      "Conflicting connection limit 99"
    );
    expect(secondAttempt).toBeNull();

    // 3. Attempt to supersede a soft-deleted memory must fail
    await deleteMemoryForUser(aliceUserId, v2!.id);
    const deleteAttempt = await supersedeMemoryForUser(
      aliceUserId,
      v2!.id,
      "Cannot supersede deleted memory"
    );
    expect(deleteAttempt).toBeNull();
  });

  it("should handle concurrent superseding requests safely without creating conflicting active versions", async () => {
    const initialMem = await createMemoryForUser(aliceUserId, "Base rate limit: 100 req/min", {
      category: "global",
      key: "rate_limit",
    });

    const [resultA, resultB] = await Promise.all([
      supersedeMemoryForUser(aliceUserId, initialMem.id, "Concurrent update A: 200 req/min"),
      supersedeMemoryForUser(aliceUserId, initialMem.id, "Concurrent update B: 300 req/min"),
    ]);

    // Exactly one operation should succeed and one must be rejected (null)
    const successCount = (resultA ? 1 : 0) + (resultB ? 1 : 0);
    expect(successCount).toBe(1);

    const activeMemories = await listMemoriesForUser(aliceUserId, "active");
    expect(activeMemories.length).toBe(1);
    expect(["Concurrent update A: 200 req/min", "Concurrent update B: 300 req/min"]).toContain(
      activeMemories[0].content
    );

    const supersededMemories = await listMemoriesForUser(aliceUserId, "superseded");
    expect(supersededMemories.length).toBe(1);
    expect(supersededMemories[0].id).toBe(initialMem.id);
  });

  it("should atomically roll back superseding if replacement insertion fails", async () => {
    const mem = await createMemoryForUser(
      aliceUserId,
      "Protected database endpoint: primary.db.internal",
      {
        category: "global",
        key: "primary_endpoint",
      }
    );

    let errorThrown = false;
    try {
      await withTransaction(async (client) => {
        await client.query(
          "UPDATE public.memories SET status = 'superseded' WHERE id = $1 AND user_id = $2",
          [mem.id, aliceUserId]
        );
        throw new Error("Simulated network/disk crash during replacement write");
      });
    } catch {
      errorThrown = true;
    }

    expect(errorThrown).toBe(true);

    const memAfterRollback = await listMemoriesForUser(aliceUserId, "active");
    expect(memAfterRollback.length).toBe(1);
    expect(memAfterRollback[0].id).toBe(mem.id);
    expect(memAfterRollback[0].status).toBe("active");
  });

  it("should strictly exclude soft-deleted and superseded memories from retrieval", async () => {
    const initial = await createMemoryForUser(aliceUserId, "Default API version is v1", {
      category: "global",
      key: "api_version",
    });

    const v2 = await supersedeMemoryForUser(aliceUserId, initial.id, "Default API version is v2");
    expect(v2).not.toBeNull();

    const toDelete = await createMemoryForUser(aliceUserId, "Legacy fallback is XML format", {
      category: "global",
      key: "api_format",
    });
    await deleteMemoryForUser(aliceUserId, toDelete.id);

    const retrieved = await retrieveRelevantMemoriesForContext(
      aliceUserId,
      "What is our default API version and format?"
    );

    expect(retrieved.some((m) => m.content === "Default API version is v2")).toBe(true);
    expect(retrieved.some((m) => m.content === "Default API version is v1")).toBe(false);
    expect(retrieved.some((m) => m.content.includes("XML format"))).toBe(false);
  });
});
