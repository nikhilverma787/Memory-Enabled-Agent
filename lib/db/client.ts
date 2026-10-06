import { Pool, PoolClient, QueryResult, QueryResultRow } from "pg";
import { getEnv } from "@/lib/env";
import { logger } from "@/lib/observability/logger";

let pool: Pool | null = null;

export function getDbPool(): Pool {
  if (!pool) {
    const env = getEnv();
    pool = new Pool({
      connectionString: env.DATABASE_URL,
      max: 20,
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 5000,
    });

    pool.on("error", (err) => {
      logger.error("Unexpected error on idle PostgreSQL client", {
        errorMessage: err instanceof Error ? err.message : String(err),
      });
    });
  }
  return pool;
}

export async function query<T extends QueryResultRow = QueryResultRow>(
  text: string,
  params?: unknown[]
): Promise<QueryResult<T>> {
  const p = getDbPool();
  const start = Date.now();
  try {
    const res = await p.query<T>(text, params);
    const duration = Date.now() - start;
    if (process.env.DEBUG_SQL) {
      logger.debug("Executed query", { durationMs: duration, rows: res.rowCount });
    }
    return res;
  } catch (error: unknown) {
    const pgCode =
      error && typeof error === "object" && "code" in error
        ? String((error as { code: unknown }).code)
        : undefined;
    const errorMessage = error instanceof Error ? error.message : String(error);
    if (pgCode === "23505") {
      // Unique-constraint races (idempotent turns, active memory dedup) are handled by callers
      logger.debug("Unique constraint conflict handled by caller", { pgCode, errorMessage });
    } else {
      logger.error("Database query failed", { pgCode, errorMessage });
    }
    throw error;
  }
}

export interface TransactionClient {
  query: <T extends QueryResultRow = QueryResultRow>(
    text: string,
    params?: unknown[]
  ) => Promise<QueryResult<T>>;
}

/**
 * Execute work inside an atomic database transaction.
 * Automatically issues BEGIN, COMMIT on success, and ROLLBACK on error.
 */
export async function withTransaction<T>(
  callback: (client: TransactionClient) => Promise<T>
): Promise<T> {
  const p = getDbPool();
  const client: PoolClient = await p.connect();
  try {
    await client.query("BEGIN");
    const result = await callback(client);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

export async function closeDbPool(): Promise<void> {
  if (pool) {
    await pool.end();
    pool = null;
  }
}
