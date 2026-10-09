/**
 * Live Retrieval & Agent Tool-Choice Evaluation Harness (`npm run eval`)
 *
 * Requires real LLM / Embedding API credentials (LLM_API_KEY or EMBEDDING_API_KEY).
 * Skips cleanly when running offline or without credentials.
 */
import dotenv from "dotenv";
dotenv.config({ path: ".env.local" });
dotenv.config();

import { OpenAIEmbeddingProvider } from "@/lib/retrieval/embeddings";
import { OpenAICompatibleProvider } from "@/lib/llm/providers/primary";
import { isRetryableError, sleepWithJitter } from "@/lib/llm/retry-policy";
import { ToolRegistry } from "@/lib/agent/tools/registry";
import { parseAgentDecision } from "@/lib/agent/decision";

function cosineSimilarity(a: number[], b: number[]): number {
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  return dot / (Math.sqrt(normA) * Math.sqrt(normB) || 1);
}

const CORPUS = [
  { id: "doc-pg", text: "PostgreSQL connection pool max=20, idleTimeoutMillis=30000 in Project Alpha." },
  { id: "doc-redis", text: "Redis cache TTL is 3600 seconds on port 6379 for session lookup." },
  { id: "doc-k8s", text: "Kubernetes ingress controller runs on nginx with TLS 1.3 enabled." },
  { id: "doc-auth", text: "Session tokens use HS256 JWTs with httpOnly SameSite=Lax cookies and jti revocation." },
  { id: "doc-gmail", text: "Gmail draft approvals require canonical SHA-256 contentHash verification." },
];

const RETRIEVAL_QUERIES = [
  { query: "How many database connections are configured for Project Alpha?", expectedId: "doc-pg" },
  { query: "What is our caching expiration time and port?", expectedId: "doc-redis" },
  { query: "How are user login cookies secured?", expectedId: "doc-auth" },
  { query: "How is outgoing email approval verified?", expectedId: "doc-gmail" },
  { query: "Which TLS version is on the Kubernetes ingress?", expectedId: "doc-k8s" },
];

const TOOL_QUERIES = [
  { prompt: "What is (42 * 18) + 19?", expectedTool: "calculate" },
  { prompt: "Search my past sessions for Redis configuration.", expectedTool: "search_conversation_history" },
  { prompt: "What preferences have I stored in long-term memory?", expectedTool: "retrieve_memories" },
  { prompt: "Hello! How are you doing today?", expectedTool: null },
];

async function main() {
  const llmKey = (process.env.LLM_API_KEY || "").trim();
  const embedKey = (process.env.EMBEDDING_API_KEY || llmKey).trim();
  const isPlaceholder = (k: string) =>
    !k || k.startsWith("your_") || k === "sk-..." || k === "changeme";

  if (isPlaceholder(llmKey) && isPlaceholder(embedKey)) {
    console.log(
      "Skipping live evaluation: set LLM_API_KEY / EMBEDDING_API_KEY to run `npm run eval`."
    );
    process.exit(0);
  }

  // CLI evaluation does not issue web sessions; avoid blocking on web AUTH_SECRET if unset
  if (!process.env.AUTH_SECRET && !process.env.DEV_AUTH_SECRET) {
    process.env.AUTH_SECRET = "cli-eval-ephemeral-auth-secret-32b";
  }

  if (!isPlaceholder(embedKey)) {
    console.log("=== Live Retrieval Evaluation (Recall@1, Recall@3, MRR) ===");
    const embedder = new OpenAIEmbeddingProvider();
    try {
      const docEmbeddings = await Promise.all(
        CORPUS.map(async (doc) => ({ id: doc.id, vec: await embedder.generateEmbedding(doc.text) }))
      );

      if (docEmbeddings.every((d) => d.vec === null)) {
        console.log(
          "Retrieval evaluation skipped: embedding provider returned null (offline or invalid key)."
        );
      } else {
        let recallAt1 = 0;
        let recallAt3 = 0;
        let mrrSum = 0;

        for (const item of RETRIEVAL_QUERIES) {
          const qVec = await embedder.generateEmbedding(item.query);
          if (!qVec) continue;
          const ranked = docEmbeddings
            .filter((d) => d.vec !== null)
            .map((d) => ({ id: d.id, score: cosineSimilarity(qVec, d.vec!) }))
            .sort((a, b) => b.score - a.score);

          const rankIdx = ranked.findIndex((r) => r.id === item.expectedId);
          if (rankIdx === 0) recallAt1++;
          if (rankIdx >= 0 && rankIdx < 3) recallAt3++;
          if (rankIdx >= 0) mrrSum += 1 / (rankIdx + 1);
        }

        const n = RETRIEVAL_QUERIES.length;
        console.log(`Recall@1: ${((recallAt1 / n) * 100).toFixed(1)}%`);
        console.log(`Recall@3: ${((recallAt3 / n) * 100).toFixed(1)}%`);
        console.log(`MRR:      ${(mrrSum / n).toFixed(3)}`);
      }
    } catch (err) {
      console.warn("Retrieval evaluation skipped/failed (network or API error):", String(err));
    }
  }

  if (!isPlaceholder(llmKey)) {
    console.log("\n=== Live Agent Tool-Choice Evaluation ===");
    const llm = new OpenAICompatibleProvider();
    const registry = new ToolRegistry();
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

    let toolCorrect = 0;
    try {
      for (const tq of TOOL_QUERIES) {
        let res;
        for (let attempt = 1; attempt <= 3; attempt++) {
          try {
            res = await llm.generate({
              messages: [
                {
                  role: "system",
                  content:
                    "Choose the appropriate tool only when necessary; answer greetings directly.",
                },
                { role: "user", content: tq.prompt },
              ],
              tools,
              temperature: 0,
              maxOutputTokens: 200,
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
        const chosenTool =
          decision.type === "tool_call" ? decision.toolCalls?.[0]?.name || null : null;
        if (chosenTool === tq.expectedTool) toolCorrect++;
        console.log(`Prompt: "${tq.prompt}" -> expected=${tq.expectedTool} actual=${chosenTool}`);
      }

      console.log(
        `Tool-Choice Accuracy: ${((toolCorrect / TOOL_QUERIES.length) * 100).toFixed(1)}%`
      );
    } catch (err) {
      console.warn("Tool-choice evaluation skipped/failed (network or API error):", String(err));
    }
  }
}

void main();
