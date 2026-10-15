# Evaluation Report (`npm run eval`)

This repository evaluates the **actual production code paths** rather than isolated synthetic prompts:

1. **Production SQL Multi-Tenant Retrieval (`scripts/eval.ts` §1)**  
   Seeds a live PostgreSQL + pgvector database with a target user (across active, superseded, global, and contextual memories plus cross-session turns) alongside **40 distractor tenants** holding vectors aligned with the first query, then calls `retrieveRelevantMemoriesForContext` and `searchCrossSessionTurns` directly.
2. **Production-Prompt Agent Tool-Choice (`scripts/eval.ts` §2)**  
   Uses `buildAgentSystemInstruction(registry)` and the full 18-tool `ToolRegistry` (including Gmail tools) across **14 labelled prompts** (9 tool invocations + 5 direct-answer negatives), parsed through `parseAgentDecision`.
3. **LLM Memory Extraction (`scripts/eval.ts` §3)**  
   Calls `extractFactsWithLLM` across **10 labelled turns** (6 durable preferences/constraints/corrections + 4 chitchat/question/arithmetic negatives) and checks precision, recall, F1, and canonical key matching.

## Latest Observed Run

- **Run Timestamp**: `2026-12-10T07:29:30.732Z`
- **Embedding Model**: `gemini-embedding-001` (live via `OpenAIEmbeddingProvider` + pgvector)
- **LLM Model**: `gemini-3.5-flash-lite` (live via `OpenAICompatibleProvider` + `LLMRouter`)

| Suite | Metric | Observed Result | Scope & Notes |
|---|---|---|---|
| Production SQL Retrieval | `Recall@1` | `75.0% (6/8)` | Real DB (`retrieveRelevantMemoriesForContext` + `searchCrossSessionTurns`), `+40` cross-tenant distractors |
| Production SQL Retrieval | `Recall@3` | `75.0% (6/8)` | Global memories precede contextual memories in combined list, placing 2 contextual hits at rank 5 |
| Production SQL Retrieval | `MRR` | `0.800` | Computed across `n = 8` (6 memory queries + 2 cross-session turn queries) |
| Production SQL Retrieval | `nDCG@3` | `0.750` | Rank-discounted gain at top 3 |
| Production SQL Retrieval | `Tenant/Supersede Clean` | `100.0% (8/8)` | Zero superseded or cross-tenant distractor leakage |
| Agent Tool-Choice | `Accuracy` | `100.0% (14/14)` | `n = 14` with production `buildAgentSystemInstruction(registry)` (`elapsed=11234ms`) |
| Agent Tool-Choice | `TP / FP / TN / FN` | `9 / 0 / 5 / 0` | `Precision = 100.0%`, `Recall = 100.0%` |
| Memory Extraction | `Precision / Recall / F1` | `100.0% / 100.0% / 100.0%` | `n = 10` (`4/4` canonical `pref_*` / `fact_*` schema matches; automatic 57s RPM cooldown applied mid-run) |

## Reproducing Locally

```bash
# Ensure PostgreSQL + pgvector is running and migrations are applied
npm run db:migrate

# Configure LLM_API_KEY and EMBEDDING_API_KEY in .env, then run:
npm run eval
```

For deterministic offline query-plan inspection without API keys, see `scripts/explain-and-benchmark.ts` and `npx vitest run tests/integration/retrieval-quality.plumbing.test.ts`.
