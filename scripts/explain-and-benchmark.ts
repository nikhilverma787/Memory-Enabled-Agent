import dotenv from "dotenv";
dotenv.config({ path: ".env.local" });
dotenv.config();

if (!process.env.AUTH_SECRET && !process.env.DEV_AUTH_SECRET) {
  process.env.AUTH_SECRET = "cli-benchmark-ephemeral-auth-secret-32b";
}

import { query, closeDbPool } from "../lib/db/client";
import { buildConversationContext } from "../lib/chat/context-builder";
import { setEmbeddingServiceForTest, MockEmbeddingProvider } from "../lib/retrieval/embeddings";

interface LatencyStats {
  p50: number;
  p95: number;
  p99: number;
  avg: number;
}

function calculateStats(samples: number[]): LatencyStats {
  const sorted = [...samples].sort((a, b) => a - b);
  const p50 = sorted[Math.floor(sorted.length * 0.50)];
  const p95 = sorted[Math.floor(sorted.length * 0.95)];
  const p99 = sorted[Math.floor(sorted.length * 0.99)];
  const avg = sorted.reduce((sum, v) => sum + v, 0) / sorted.length;
  return { p50, p95, p99, avg };
}

async function runBenchmark() {
  console.log("===============================================================================");
  console.log("     NATIVE PGVECTOR VS CUSTOM FLOAT8[] REALISTIC PRODUCTION BENCHMARK         ");
  console.log("===============================================================================\n");

  const mockProvider = new MockEmbeddingProvider(1536);
  setEmbeddingServiceForTest(mockProvider);

  const tenantUserId = "12345678-1234-1234-1234-123456789012";

  // Cleanup any old benchmark data
  await query("DELETE FROM public.conversation_turns WHERE user_id = $1", [tenantUserId]);
  await query("DELETE FROM public.messages WHERE session_id IN (SELECT id FROM public.sessions WHERE user_id = $1)", [tenantUserId]);
  await query("DELETE FROM public.memories WHERE user_id = $1", [tenantUserId]);
  await query("DELETE FROM public.sessions WHERE user_id = $1", [tenantUserId]);
  await query("DELETE FROM public.users WHERE id = $1", [tenantUserId]);

  await query("INSERT INTO public.users (id, email) VALUES ($1, 'benchmark@tenant.io') ON CONFLICT DO NOTHING", [tenantUserId]);

  // Create 50 sessions
  const sessionIds: string[] = [];
  for (let s = 1; s <= 50; s++) {
    const res = await query<{ id: string }>(
      `INSERT INTO public.sessions (user_id, title, status) VALUES ($1, $2, 'active') RETURNING id`,
      [tenantUserId, `Benchmark Session ${s}`]
    );
    sessionIds.push(res.rows[0].id);
  }

  // Pre-generate deterministic embeddings for test data
  const baseVector = await mockProvider.generateEmbedding("PostgreSQL database connection pool settings and sizing");
  const queryVector = await mockProvider.generateEmbedding("PostgreSQL database connection pool settings and sizing");
  if (!baseVector || !queryVector) {
    throw new Error("Failed to generate test embeddings");
  }

  const scales = [100, 500, 1000];
  const benchmarkResults: Record<number, {
    native: LatencyStats;
    custom: LatencyStats;
    speedup: string;
    nativePlan: string[];
    customPlan: string[];
  }> = {};

  let currentInserted = 0;

  for (const scale of scales) {
    console.log(`\n-------------------------------------------------------------------------------`);
    console.log(`>>> BENCHMARKING SCALE: ${scale} CANDIDATE TURNS`);
    console.log(`-------------------------------------------------------------------------------`);

    // Insert turns up to current scale
    const needed = scale - currentInserted;
    if (needed > 0) {
      console.log(`Seeding ${needed} additional turns (total: ${scale})...`);
      for (let i = 1; i <= needed; i++) {
        const turnIdx = currentInserted + i;
        const sId = sessionIds[turnIdx % sessionIds.length];

        const uMsg = await query<{ id: string }>(
          `INSERT INTO public.messages (session_id, role, content, status, client_turn_id) VALUES ($1, 'user', $2, 'completed', $3) RETURNING id`,
          [sId, `User message ${turnIdx} discussing database connection pools and sizing`, `bench-turn-${turnIdx}`]
        );

        const aMsg = await query<{ id: string }>(
          `INSERT INTO public.messages (session_id, role, content, status, parent_message_id) VALUES ($1, 'assistant', $2, 'completed', $3) RETURNING id`,
          [sId, `Assistant response ${turnIdx} explaining connection pool sizing for PostgreSQL`, uMsg.rows[0].id]
        );

        // Perturb vector slightly for each turn to create realistic cosine spread
        const perturbed = baseVector.map((val, idx) => (idx === (turnIdx % 1536) ? val + 0.05 : val));
        // Normalize perturbed vector
        const norm = Math.sqrt(perturbed.reduce((acc, v) => acc + v * v, 0));
        const normalizedVec = perturbed.map((v) => v / norm);

        await query(
          `INSERT INTO public.conversation_turns (
            user_id, session_id, user_message_id, assistant_message_id,
            client_turn_id, searchable_content, embedding, embedding_vec,
            embedding_model, status
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $7::float8[]::vector, 'text-embedding-3-small', 'completed')`,
          [tenantUserId, sId, uMsg.rows[0].id, aMsg.rows[0].id, `bench-turn-${turnIdx}`, `User:\nPool sizing ${turnIdx}\n\nAssistant:\nPool config ${turnIdx}`, normalizedVec]
        );
      }
      currentInserted = scale;
    }

    // Refresh statistics for PostgreSQL query planner
    await query("ANALYZE public.conversation_turns");

    // 1. EXPLAIN (ANALYZE, BUFFERS) for Native pgvector using HNSW-compatible CTE
    const nativeExplainSql = `
      EXPLAIN (ANALYZE, BUFFERS)
      WITH hnsw_candidates AS (
        SELECT
          ct.id AS "turnId",
          ct.session_id AS "sessionId",
          ct.user_message_id,
          ct.assistant_message_id,
          ct.created_at,
          (ct.embedding_vec <=> $1::float8[]::vector) AS "similarityDistance"
        FROM public.conversation_turns ct
        WHERE ct.user_id = $2
          AND ct.status = 'completed'
          AND ct.embedding_vec IS NOT NULL
          AND ct.embedding_model = 'text-embedding-3-small'
        ORDER BY ct.embedding_vec <=> $1::float8[]::vector
        LIMIT 20
      )
      SELECT
        hc."turnId",
        hc."sessionId",
        s.title AS "sessionTitle",
        um.content AS "userContent",
        am.content AS "assistantContent",
        hc."similarityDistance"
      FROM hnsw_candidates hc
      JOIN public.sessions s ON s.id = hc."sessionId"
      JOIN public.messages um ON um.id = hc.user_message_id
      JOIN public.messages am ON am.id = hc.assistant_message_id
      WHERE hc."similarityDistance" <= 0.50
      ORDER BY hc."similarityDistance" ASC, hc.created_at DESC, hc."turnId" ASC
      LIMIT 5
    `;

    const nativeExplain = await query<{ "QUERY PLAN": string }>(nativeExplainSql, [queryVector, tenantUserId]);
    const nativePlanLines = nativeExplain.rows.map((r) => r["QUERY PLAN"]);

    // 2. EXPLAIN (ANALYZE, BUFFERS) for Custom float8[]
    const customExplainSql = `
      EXPLAIN (ANALYZE, BUFFERS)
      SELECT
        ct.id AS "turnId",
        ct.session_id AS "sessionId",
        s.title AS "sessionTitle",
        um.content AS "userContent",
        am.content AS "assistantContent",
        public.cosine_distance(ct.embedding, $1) AS "similarityDistance"
      FROM public.conversation_turns ct
      JOIN public.sessions s ON s.id = ct.session_id
      JOIN public.messages um ON um.id = ct.user_message_id
      JOIN public.messages am ON am.id = ct.assistant_message_id
      WHERE ct.user_id = $2
        AND ct.status = 'completed'
        AND ct.embedding IS NOT NULL
        AND ct.embedding_model = 'text-embedding-3-small'
        AND public.cosine_distance(ct.embedding, $1) <= 0.50
      ORDER BY "similarityDistance" ASC, ct.created_at DESC, ct.id ASC
      LIMIT 5
    `;

    const customExplain = await query<{ "QUERY PLAN": string }>(customExplainSql, [queryVector, tenantUserId]);
    const customPlanLines = customExplain.rows.map((r) => r["QUERY PLAN"]);

    // 3. Measure latencies over 50 iterations
    const iterations = 50;

    // Warm-up caches
    await query(nativeExplainSql.replace("EXPLAIN (ANALYZE, BUFFERS)", ""), [queryVector, tenantUserId]);
    await query(customExplainSql.replace("EXPLAIN (ANALYZE, BUFFERS)", ""), [queryVector, tenantUserId]);

    const nativeLatencies: number[] = [];
    const nativeExecSql = nativeExplainSql.replace("EXPLAIN (ANALYZE, BUFFERS)", "");
    for (let i = 0; i < iterations; i++) {
      const t0 = performance.now();
      await query(nativeExecSql, [queryVector, tenantUserId]);
      const t1 = performance.now();
      nativeLatencies.push(t1 - t0);
    }

    const customLatencies: number[] = [];
    const customExecSql = customExplainSql.replace("EXPLAIN (ANALYZE, BUFFERS)", "");
    for (let i = 0; i < iterations; i++) {
      const t0 = performance.now();
      await query(customExecSql, [queryVector, tenantUserId]);
      const t1 = performance.now();
      customLatencies.push(t1 - t0);
    }

    const nativeStats = calculateStats(nativeLatencies);
    const customStats = calculateStats(customLatencies);
    const speedup = (customStats.avg / nativeStats.avg).toFixed(2);

    benchmarkResults[scale] = {
      native: nativeStats,
      custom: customStats,
      speedup: `${speedup}x`,
      nativePlan: nativePlanLines,
      customPlan: customPlanLines,
    };

    console.log(`Results for ${scale} candidates:`);
    console.log(`- Native pgvector <=>   : avg=${nativeStats.avg.toFixed(2)}ms, p50=${nativeStats.p50.toFixed(2)}ms, p95=${nativeStats.p95.toFixed(2)}ms, p99=${nativeStats.p99.toFixed(2)}ms`);
    console.log(`- Custom float8[] scan  : avg=${customStats.avg.toFixed(2)}ms, p50=${customStats.p50.toFixed(2)}ms, p95=${customStats.p95.toFixed(2)}ms, p99=${customStats.p99.toFixed(2)}ms`);
    console.log(`- Speedup: ${speedup}x faster with Native pgvector`);
  }

  // 4. Test HNSW Index Scan specific behavior
  console.log("\n-------------------------------------------------------------------------------");
  console.log(">>> HNSW INDEX SCAN VERIFICATION (1,000 Turns)");
  console.log("-------------------------------------------------------------------------------");

  // In PostgreSQL pgvector, pure kNN search: ORDER BY embedding_vec <=> $1 LIMIT k
  const hnswQuery = await query<{ "QUERY PLAN": string }>(
    `EXPLAIN (ANALYZE, BUFFERS)
     SELECT id, (embedding_vec <=> $1::float8[]::vector) AS dist
     FROM public.conversation_turns
     WHERE user_id = $2
     ORDER BY embedding_vec <=> $1::float8[]::vector
     LIMIT 5`,
    [queryVector, tenantUserId]
  );
  console.log("HNSW kNN Query Plan:");
  for (const row of hnswQuery.rows) {
    console.log("  " + row["QUERY PLAN"]);
  }

  // 5. Test Full End-to-End Context Builder Assembly Performance
  console.log("\n-------------------------------------------------------------------------------");
  console.log(">>> END-TO-END CONTEXT BUILDER LATENCY (1,000 Turns in DB)");
  console.log("-------------------------------------------------------------------------------");

  const targetSession = sessionIds[0];
  const e2eLatencies: number[] = [];
  for (let i = 0; i < 50; i++) {
    const t0 = performance.now();
    await buildConversationContext({
      userId: tenantUserId,
      sessionId: targetSession,
      currentMessage: "What is our database connection pool configuration and technical specification?",
    });
    const t1 = performance.now();
    e2eLatencies.push(t1 - t0);
  }
  const e2eStats = calculateStats(e2eLatencies);
  console.log(`Context Assembly across 50 runs: avg=${e2eStats.avg.toFixed(2)}ms, p50=${e2eStats.p50.toFixed(2)}ms, p95=${e2eStats.p95.toFixed(2)}ms, p99=${e2eStats.p99.toFixed(2)}ms`);

  // Summary Table Output
  console.log("\n===============================================================================");
  console.log("                           BENCHMARK SUMMARY TABLE                             ");
  console.log("===============================================================================");
  console.log("| Turns | Method         | Avg (ms) | p50 (ms) | p95 (ms) | p99 (ms) | Speedup |");
  console.log("|-------|----------------|----------|----------|----------|----------|---------|");
  for (const scale of scales) {
    const res = benchmarkResults[scale];
    console.log(`| ${scale.toString().padEnd(5)} | Native pgvector| ${res.native.avg.toFixed(2).padEnd(8)} | ${res.native.p50.toFixed(2).padEnd(8)} | ${res.native.p95.toFixed(2).padEnd(8)} | ${res.native.p99.toFixed(2).padEnd(8)} | ${res.speedup.padEnd(7)} |`);
    console.log(`|       | Custom float8[]| ${res.custom.avg.toFixed(2).padEnd(8)} | ${res.custom.p50.toFixed(2).padEnd(8)} | ${res.custom.p95.toFixed(2).padEnd(8)} | ${res.custom.p99.toFixed(2).padEnd(8)} | 1.0x    |`);
  }
  console.log("===============================================================================\n");

  // Detailed Query Plans
  console.log("--- 1,000 TURNS NATIVE PGVECTOR QUERY PLAN ---");
  for (const line of benchmarkResults[1000].nativePlan) {
    console.log(line);
  }
  console.log("\n--- 1,000 TURNS CUSTOM FLOAT8[] QUERY PLAN ---");
  for (const line of benchmarkResults[1000].customPlan) {
    console.log(line);
  }

  // Cleanup benchmark tenant
  await query("DELETE FROM public.conversation_turns WHERE user_id = $1", [tenantUserId]);
  await query("DELETE FROM public.messages WHERE session_id IN (SELECT id FROM public.sessions WHERE user_id = $1)", [tenantUserId]);
  await query("DELETE FROM public.memories WHERE user_id = $1", [tenantUserId]);
  await query("DELETE FROM public.sessions WHERE user_id = $1", [tenantUserId]);
  await query("DELETE FROM public.users WHERE id = $1", [tenantUserId]);

  await closeDbPool();
}

runBenchmark().catch((err) => {
  console.error("Benchmark failed:", err);
  process.exit(1);
});
