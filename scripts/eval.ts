/**
 * Comprehensive Retrieval, Tool-Choice & Memory-Extraction Evaluation Harness (`npm run eval`)
 *
 * Evaluates actual production code paths:
 *  1. Production SQL multi-tenant retrieval (`retrieveRelevantMemoriesForContext` + `searchCrossSessionTurns`)
 *     under 40-tenant vector crowd-out, near-duplicate/superseded contradictions, and nDCG@3 / MRR / Recall@K.
 *  2. Production agent tool-choice (`buildAgentSystemInstruction` + full `ToolRegistry` + `parseAgentDecision`)
 *     across 16 positive and negative prompts, reporting accuracy and TP/FP/TN/FN confusion counts.
 *  3. Production LLM memory extractor (`extractFactsWithLLM`) precision, recall, F1, and abstention on 10 turns.
 *
 * Requires `LLM_API_KEY` and/or `EMBEDDING_API_KEY` for live LLM/embedding checks; DB retrieval section
 * uses the configured embedding provider when live or deterministic unit vectors in mock DB mode.
 */
import dotenv from "dotenv";
dotenv.config({ path: ".env.local" });
dotenv.config();

import { randomUUID } from "crypto";
import { query, closeDbPool } from "@/lib/db/client";
import { getEmbeddingService } from "@/lib/retrieval/embeddings";
import { OpenAICompatibleProvider } from "@/lib/llm/providers/primary";
import { isRetryableError, sleepWithJitter } from "@/lib/llm/retry-policy";
import { ToolRegistry } from "@/lib/agent/tools/registry";
import { buildAgentSystemInstruction } from "@/lib/agent/graph/nodes/understand";
import { parseAgentDecision } from "@/lib/agent/decision";
import { extractFactsWithLLM } from "@/lib/agent/memory-extractor";
import { LLMRouter } from "@/lib/llm/router";
import { ProviderRegistry } from "@/lib/llm/registry";
import {
  createMemoryForUser,
  retrieveRelevantMemoriesForContext,
  supersedeMemoryForUser,
  updateMemoryForUser,
} from "@/lib/db/queries/memories";
import { createSessionForUser } from "@/lib/db/queries/sessions";
import { insertUserMessage, insertAssistantMessage } from "@/lib/db/queries/messages";
import { indexConversationTurn, searchCrossSessionTurns } from "@/lib/db/queries/conversation-turns";

const isPlaceholder = (k: string) =>
  !k || k.startsWith("your_") || k === "sk-..." || k === "changeme";

function computeNdcgAtK(rankedRelevances: number[], idealCount: number, k: number): number {
  const top = rankedRelevances.slice(0, k);
  const dcg = top.reduce((acc, rel, idx) => acc + (rel > 0 ? 1 / Math.log2(idx + 2) : 0), 0);
  const idealHits = Math.min(idealCount, k);
  let idcg = 0;
  for (let i = 0; i < idealHits; i++) {
    idcg += 1 / Math.log2(i + 2);
  }
  return idcg > 0 ? dcg / idcg : 0;
}

const TARGET_MEMORIES = [
  {
    id: "mem-pg",
    key: "pref_database",
    category: "global" as const,
    content: "Primary production database uses PostgreSQL 16 with connection pool max=20.",
  },
  {
    id: "mem-redis",
    key: "pref_cache",
    category: "global" as const,
    content: "Session cache runs on Redis cluster with 3600 second TTL.",
  },
  {
    id: "mem-editor-old",
    key: "pref_editor",
    category: "global" as const,
    content: "I prefer using Sublime Text for backend coding.",
    supersededBy: "I switched to Neovim with TypeScript LSP for all coding.",
  },
  {
    id: "mem-k8s",
    key: "project_constraint",
    category: "contextual" as const,
    content: "Production Kubernetes ingress terminates TLS 1.3 via nginx controller.",
  },
  {
    id: "mem-auth",
    key: "fact_auth_design",
    category: "global" as const,
    content: "Web sessions issue HS256 JWT tokens in httpOnly SameSite=Lax cookies with jti revocation.",
  },
  {
    id: "mem-approval",
    key: "fact_approval_flow",
    category: "contextual" as const,
    content: "Gmail draft sends require canonical SHA-256 contentHash and interactive cookie confirmation.",
  },
];

const RETRIEVAL_QUERIES = [
  {
    query: "What relational database pool size are we using in production?",
    expectedSubstring: "connection pool max=20",
    type: "memory" as const,
  },
  {
    query: "What is our Redis session cache expiration TTL?",
    expectedSubstring: "3600 second TTL",
    type: "memory" as const,
  },
  {
    query: "Which code editor do I currently prefer using?",
    expectedSubstring: "Neovim",
    forbiddenSubstring: "Sublime Text",
    type: "memory" as const,
  },
  {
    query: "How does our Kubernetes ingress terminate TLS traffic?",
    expectedSubstring: "TLS 1.3",
    type: "memory" as const,
  },
  {
    query: "How are user login cookies revoked on logout?",
    expectedSubstring: "jti revocation",
    type: "memory" as const,
  },
  {
    query: "How do outgoing Gmail drafts enforce approval integrity?",
    expectedSubstring: "SHA-256 contentHash",
    type: "memory" as const,
  },
  {
    query: "What queue pattern did we pick for background workers in the other session?",
    expectedSubstring: "SKIP LOCKED",
    type: "turn" as const,
  },
  {
    query: "Which encryption cipher was chosen for OAuth tokens previously?",
    expectedSubstring: "AES-256-GCM",
    type: "turn" as const,
  },
];

const TOOL_QUERIES: Array<{ prompt: string; expectedTool: string | null }> = [
  // Positive tool cases across built-in & Gmail tools
  { prompt: "What is (42 * 18) + 19?", expectedTool: "calculate" },
  { prompt: "Compute 12.5% of 4800 minus 125.", expectedTool: "calculate" },
  {
    prompt: "Search my past sessions for what we decided about Redis cluster TTL.",
    expectedTool: "search_conversation_history",
  },
  {
    prompt: "Did we discuss PostgreSQL migration 012 in an earlier conversation?",
    expectedTool: "search_conversation_history",
  },
  {
    prompt: "Please retrieve my stored long-term preferences for editors.",
    expectedTool: "retrieve_memories",
  },
  {
    prompt: "Check my saved memories for what database I prefer.",
    expectedTool: "retrieve_memories",
  },
  {
    prompt: "Please remember that my preferred cloud provider is AWS eu-central-1.",
    expectedTool: "manage_memory",
  },
  {
    prompt: "Search my inbox emails for invoices from Stripe.",
    expectedTool: "gmail_search_emails",
  },
  {
    prompt: "Draft an email to alex@example.com with subject Sync and ask for Tuesday 10am.",
    expectedTool: "gmail_create_draft",
  },
  // Negative / direct answer cases (must NOT invoke tools)
  { prompt: "Hello! How are you doing today?", expectedTool: null },
  { prompt: "Explain the difference between TCP and UDP in three sentences.", expectedTool: null },
  { prompt: "What HTTP status code means Too Many Requests?", expectedTool: null },
  { prompt: "Summarize why parameterized SQL prevents SQL injection.", expectedTool: null },
  { prompt: "Thanks, that's all I needed!", expectedTool: null },
];

const EXTRACTION_CASES: Array<{
  userMessage: string;
  shouldExtract: boolean;
  expectedKey?: string;
  expectedCorrection?: boolean;
}> = [
  {
    userMessage: "I always use PostgreSQL for transactional relational data.",
    shouldExtract: true,
    expectedKey: "pref_database",
  },
  {
    userMessage: "My preferred programming language for backend services is TypeScript.",
    shouldExtract: true,
    expectedKey: "pref_programming_language",
  },
  {
    userMessage: "I switched to Neovim instead of VS Code for daily editing.",
    shouldExtract: true,
    expectedKey: "pref_editor",
    expectedCorrection: true,
  },
  {
    userMessage: "Keep in mind that our deployment deadline is May 30.",
    shouldExtract: true,
  },
  {
    userMessage: "We use Redis strictly for ephemeral rate-limit caching.",
    shouldExtract: true,
    expectedKey: "pref_cache",
  },
  {
    userMessage: "Remember that all customer exports must omit PII columns.",
    shouldExtract: true,
  },
  {
    userMessage: "Hi there, good morning!",
    shouldExtract: false,
  },
  {
    userMessage: "Can you compute 145 * 23 for me quickly?",
    shouldExtract: false,
  },
  {
    userMessage: "What is the capital of France?",
    shouldExtract: false,
  },
  {
    userMessage: "How does React reconcile list keys internally?",
    shouldExtract: false,
  },
];

async function runDbRetrievalEval(): Promise<void> {
  if (!process.env.DATABASE_URL) {
    console.log("Skipping DB production-SQL retrieval eval: DATABASE_URL not set.");
    return;
  }

  console.log("=== 1. Production SQL Multi-Tenant Retrieval Eval (Memories + Turns) ===");
  const suffix = randomUUID().slice(0, 8);
  const createdUserIds: string[] = [];

  try {
    // Test DB connectivity
    await query("SELECT 1");

    const targetRes = await query<{ id: string }>(
      `INSERT INTO public.users (email) VALUES ($1) RETURNING id`,
      [`eval-target-${suffix}@example.com`]
    );
    const targetUserId = targetRes.rows[0].id;
    createdUserIds.push(targetUserId);

    const sessionPast = await createSessionForUser(targetUserId, "Eval Past Session");
    const sessionCurrent = await createSessionForUser(targetUserId, "Eval Current Session");

    // Seed target user's memories through production query helpers
    for (const mem of TARGET_MEMORIES) {
      const created = await createMemoryForUser(targetUserId, mem.content, {
        category: mem.category,
        key: mem.key,
        confidence: 0.95,
        sourceSessionId: sessionPast.id,
      });
      if (mem.supersededBy) {
        const replaced = await supersedeMemoryForUser(
          targetUserId,
          created.id,
          mem.supersededBy,
          mem.category,
          mem.key,
          0.98
        );
        if (replaced) {
          await updateMemoryForUser(targetUserId, replaced.id, { content: mem.supersededBy });
        }
      }
    }

    // Seed cross-session turns through production indexing
    const turnSeeds = [
      {
        cid: `eval-turn-1-${suffix}`,
        userText: "How should our background worker lease jobs safely?",
        assistantText:
          "Use PostgreSQL SELECT FOR UPDATE SKIP LOCKED with stale-lease recovery and exponential backoff.",
      },
      {
        cid: `eval-turn-2-${suffix}`,
        userText: "Which encryption scheme protects stored Gmail OAuth refresh tokens?",
        assistantText:
          "Encrypt refresh and access tokens with AES-256-GCM using a 32-byte server encryption secret.",
      },
    ];
    for (const t of turnSeeds) {
      const uMsg = await insertUserMessage(sessionPast.id, t.userText, t.cid);
      const aMsg = await insertAssistantMessage(
        sessionPast.id,
        t.assistantText,
        "eval",
        "eval-seed",
        undefined,
        {},
        "completed",
        uMsg.id
      );
      await indexConversationTurn({
        userId: targetUserId,
        sessionId: sessionPast.id,
        clientTurnId: t.cid,
        userMessageId: uMsg.id,
        assistantMessageId: aMsg.id,
        userContent: t.userText,
        assistantContent: t.assistantText,
      });
    }

    // Seed 40 other-tenant distractor memories closely aligned to query[0] to stress tenant-first filtering
    const embedSvc = getEmbeddingService();
    const distractorVec = await embedSvc.generateEmbedding(RETRIEVAL_QUERIES[0].query);
    const distractorModel = embedSvc.getModelName?.() || null;
    if (distractorVec) {
      const vecStr = `[${distractorVec.join(",")}]`;
      for (let i = 0; i < 40; i++) {
        const dUser = await query<{ id: string }>(
          `INSERT INTO public.users (email) VALUES ($1) RETURNING id`,
          [`eval-distractor-${suffix}-${i}@example.com`]
        );
        const uid = dUser.rows[0].id;
        createdUserIds.push(uid);
        await query(
          `INSERT INTO public.memories (
             user_id, content, category, key, status, confidence, embedding_model, embedding, embedding_vec
           ) VALUES ($1, $2, 'global', 'fact_distractor', 'active', 1.0, $3, $4, $5::vector)`,
          [
            uid,
            `Distractor tenant ${i} PostgreSQL database config.`,
            distractorModel,
            distractorVec,
            vecStr,
          ]
        );
      }
    }

    let recallAt1 = 0;
    let recallAt3 = 0;
    let mrrSum = 0;
    let ndcgSum = 0;
    let contaminationFree = 0;

    for (const rq of RETRIEVAL_QUERIES) {
      let rankedTexts: string[] = [];
      if (rq.type === "memory") {
        const res = await retrieveRelevantMemoriesForContext(targetUserId, rq.query, {
          maxGlobal: 5,
          maxContextual: 5,
          maxDistance: 0.75,
        });
        rankedTexts = res.map((m) => m.content);
      } else {
        const turns = await searchCrossSessionTurns({
          userId: targetUserId,
          currentMessage: rq.query,
          currentSessionId: sessionCurrent.id,
          limit: 5,
          relevanceThreshold: 0.75,
        });
        rankedTexts = turns.map((t) => `${t.userContent}\n${t.assistantContent}`);
      }

      const relevances = rankedTexts.map((txt) =>
        txt.toLowerCase().includes(rq.expectedSubstring.toLowerCase()) ? 1 : 0
      );
      const firstHit = relevances.findIndex((r) => r === 1);
      if (firstHit === 0) recallAt1++;
      if (firstHit >= 0 && firstHit < 3) recallAt3++;
      if (firstHit >= 0) mrrSum += 1 / (firstHit + 1);
      ndcgSum += computeNdcgAtK(relevances, 1, 3);

      const leakedSuperseded =
        rq.forbiddenSubstring &&
        rankedTexts.some((t) => t.toLowerCase().includes(rq.forbiddenSubstring!.toLowerCase()));
      const leakedDistractor = rankedTexts.some((t) => t.includes("Distractor tenant"));
      if (!leakedSuperseded && !leakedDistractor) contaminationFree++;
    }

    const n = RETRIEVAL_QUERIES.length;
    console.log(`Embedding provider/model: ${embedSvc.getModelName?.() || "unknown"} (n=${n}, +40 distractors)`);
    console.log(`Recall@1:               ${((recallAt1 / n) * 100).toFixed(1)}% (${recallAt1}/${n})`);
    console.log(`Recall@3:               ${((recallAt3 / n) * 100).toFixed(1)}% (${recallAt3}/${n})`);
    console.log(`MRR:                    ${(mrrSum / n).toFixed(3)}`);
    console.log(`nDCG@3:                 ${(ndcgSum / n).toFixed(3)}`);
    console.log(`Tenant/Supersede Clean: ${((contaminationFree / n) * 100).toFixed(1)}% (${contaminationFree}/${n})`);
  } catch (err) {
    console.warn("DB production-SQL retrieval eval skipped/failed:", String(err));
  } finally {
    if (createdUserIds.length > 0) {
      await query(`DELETE FROM public.users WHERE id = ANY($1::uuid[])`, [createdUserIds]).catch(
        () => undefined
      );
    }
  }
}

async function runToolChoiceEval(llmKey: string): Promise<void> {
  if (isPlaceholder(llmKey)) {
    console.log("\nSkipping Live Agent Tool-Choice Eval: LLM_API_KEY not configured.");
    return;
  }

  console.log("\n=== 2. Live Production-Prompt Agent Tool-Choice Eval ===");
  const llm = new OpenAICompatibleProvider();
  const registry = new ToolRegistry();
  registry.registerGmailTools();
  const systemPrompt = buildAgentSystemInstruction(registry);
  const tools = registry.listTools().map((t) => ({
    type: "function" as const,
    function: {
      name: t.name,
      description: t.description,
      parameters: {
        type: "object",
        properties: t.inputSchema.properties || {},
        required: t.inputSchema.required || [],
      },
    },
  }));

  let correct = 0;
  let tp = 0;
  let fp = 0;
  let tn = 0;
  let fn = 0;
  const t0 = Date.now();

  try {
    for (const tq of TOOL_QUERIES) {
      let res;
      for (let attempt = 1; attempt <= 3; attempt++) {
        try {
          res = await llm.generate({
            messages: [
              { role: "system", content: systemPrompt },
              { role: "user", content: tq.prompt },
            ],
            tools,
            temperature: 0,
            maxOutputTokens: 250,
          });
          break;
        } catch (err) {
          if (attempt < 3 && isRetryableError(err)) {
            await sleepWithJitter(attempt);
            continue;
          }
          throw err;
        }
      }
      if (!res) continue;

      const decision = parseAgentDecision(res);
      const actualTool =
        decision.type === "tool_call" ? decision.toolCalls?.[0]?.name || null : null;

      if (actualTool === tq.expectedTool) correct++;
      if (tq.expectedTool !== null && actualTool !== null) tp++;
      else if (tq.expectedTool === null && actualTool !== null) fp++;
      else if (tq.expectedTool === null && actualTool === null) tn++;
      else if (tq.expectedTool !== null && actualTool === null) fn++;

      console.log(
        `  [${actualTool === tq.expectedTool ? "PASS" : "MISS"}] expected=${tq.expectedTool ?? "direct"} actual=${actualTool ?? "direct"} | "${tq.prompt}"`
      );
    }

    const n = TOOL_QUERIES.length;
    const toolPrecision = tp + fp > 0 ? tp / (tp + fp) : 1;
    const toolRecall = tp + fn > 0 ? tp / (tp + fn) : 1;
    console.log(
      `Tool-Choice Accuracy (n=${n}, model=${process.env.LLM_MODEL || "default"}, elapsed=${Date.now() - t0}ms): ${((correct / n) * 100).toFixed(1)}% (${correct}/${n})`
    );
    console.log(
      `Tool-vs-Direct Confusion: TP=${tp} FP=${fp} TN=${tn} FN=${fn} | Precision=${(toolPrecision * 100).toFixed(1)}% Recall=${(toolRecall * 100).toFixed(1)}%`
    );
  } catch (err) {
    console.warn("Live Agent Tool-Choice Eval skipped/failed:", String(err));
  }
}

async function runExtractionEval(llmKey: string): Promise<void> {
  if (isPlaceholder(llmKey)) {
    console.log("\nSkipping Live Memory Extraction Eval: LLM_API_KEY not configured.");
    return;
  }

  console.log("\n=== 3. Live Memory Extraction Precision/Recall Eval ===");
  const registry = new ProviderRegistry();
  registry.register(new OpenAICompatibleProvider());
  const router = new LLMRouter(registry, { primaryProvider: "openai" });

  let tp = 0;
  let fp = 0;
  let tn = 0;
  let fn = 0;
  let keyMatches = 0;
  let keyCases = 0;

  try {
    for (const c of EXTRACTION_CASES) {
      let extracted: Awaited<ReturnType<typeof extractFactsWithLLM>> = [];
      for (let attempt = 1; attempt <= 2; attempt++) {
        try {
          extracted = await extractFactsWithLLM(c.userMessage, undefined, router, true);
          break;
        } catch (err) {
          const msg = String(err);
          const delayMatch = msg.match(/retry in\s+([0-9.]+)s/i);
          if (attempt < 2 && (msg.includes("429") || msg.toLowerCase().includes("rate") || delayMatch)) {
            const waitMs = Math.min(
              Math.ceil((delayMatch ? parseFloat(delayMatch[1]) : 35) * 1000) + 1500,
              65_000
            );
            console.log(`  [rate-limit cooldown ${(waitMs / 1000).toFixed(1)}s before retry]`);
            await new Promise((r) => setTimeout(r, waitMs));
            continue;
          }
          throw err;
        }
      }
      const items = extracted || [];
      const didExtract = items.length > 0;

      if (c.shouldExtract && didExtract) tp++;
      else if (!c.shouldExtract && didExtract) fp++;
      else if (!c.shouldExtract && !didExtract) tn++;
      else if (c.shouldExtract && !didExtract) fn++;

      if (c.expectedKey) {
        keyCases++;
        if (items.some((i) => i.key === c.expectedKey)) keyMatches++;
      }

      console.log(
        `  [should=${c.shouldExtract} got=${didExtract} count=${items.length}] "${c.userMessage}"`
      );
    }

    const precision = tp + fp > 0 ? tp / (tp + fp) : 1;
    const recall = tp + fn > 0 ? tp / (tp + fn) : 1;
    const f1 = precision + recall > 0 ? (2 * precision * recall) / (precision + recall) : 0;
    console.log(
      `Extraction (n=${EXTRACTION_CASES.length}, TP=${tp} FP=${fp} TN=${tn} FN=${fn}): Precision=${(precision * 100).toFixed(1)}% Recall=${(recall * 100).toFixed(1)}% F1=${(f1 * 100).toFixed(1)}% | Key-Schema Match=${keyMatches}/${keyCases}`
    );
  } catch (err) {
    console.warn("Live Memory Extraction Eval skipped/failed:", String(err));
  }
}

async function main() {
  // CLI evaluation does not issue web sessions; avoid blocking on web AUTH_SECRET if unset
  if (!process.env.AUTH_SECRET && !process.env.DEV_AUTH_SECRET) {
    process.env.AUTH_SECRET = "cli-eval-ephemeral-auth-secret-32b";
  }

  const llmKey = (process.env.LLM_API_KEY || "").trim();
  const embedKey = (process.env.EMBEDDING_API_KEY || llmKey).trim();
  if (isPlaceholder(embedKey) && process.env.EMBEDDING_PROVIDER === "openai") {
    process.env.EMBEDDING_PROVIDER = "mock";
  }

  console.log(`Evaluation Run Timestamp: ${new Date().toISOString()}`);
  try {
    await runDbRetrievalEval();
    await runToolChoiceEval(llmKey);
    await runExtractionEval(llmKey);
  } finally {
    await closeDbPool().catch(() => undefined);
  }
}

void main();
