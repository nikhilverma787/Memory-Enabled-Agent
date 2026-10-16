import {
  BaseCheckpointSaver,
  Checkpoint,
  CheckpointMetadata,
  CheckpointTuple,
  ChannelVersions,
  PendingWrite,
  CheckpointPendingWrite,
  writesSortKey,
  compareWritesSortKeys,
} from "@langchain/langgraph-checkpoint";
import { RunnableConfig } from "@langchain/core/runnables";
import { query } from "@/lib/db/client";
import { logger } from "@/lib/observability/logger";

export interface PostgresSaverOptions {
  defaultUserId?: string;
}

export class PostgresCheckpointSaver extends BaseCheckpointSaver {
  private defaultUserId?: string;

  constructor(options?: PostgresSaverOptions) {
    super();
    this.defaultUserId = options?.defaultUserId;
  }

  private resolveUserId(config: RunnableConfig): string {
    const userId =
      (config.configurable?.userId as string) ||
      (config.configurable?.user_id as string) ||
      this.defaultUserId;
    if (!userId) {
      throw new Error("PostgresCheckpointSaver requires authenticated userId in configurable");
    }
    return userId;
  }

  async getTuple(config: RunnableConfig): Promise<CheckpointTuple | undefined> {
    try {
      const thread_id = config.configurable?.thread_id;
      if (!thread_id) return undefined;

      const userId = this.resolveUserId(config);
      const checkpoint_ns = (config.configurable?.checkpoint_ns as string) ?? "";
      const checkpoint_id = config.configurable?.checkpoint_id as string | undefined;

      let sql = `
        SELECT checkpoint_id, parent_checkpoint_id, checkpoint, metadata
        FROM public.agent_checkpoints
        WHERE user_id = $1 AND thread_id = $2 AND checkpoint_ns = $3
      `;
      const params: unknown[] = [userId, thread_id, checkpoint_ns];

      if (checkpoint_id) {
        sql += ` AND checkpoint_id = $4 LIMIT 1`;
        params.push(checkpoint_id);
      } else {
        sql += ` ORDER BY created_at DESC LIMIT 1`;
      }

      const res = await query<{
        checkpoint_id: string;
        parent_checkpoint_id: string | null;
        checkpoint: Checkpoint;
        metadata: CheckpointMetadata;
      }>(sql, params);

      if (res.rows.length === 0) {
        return undefined;
      }

      const row = res.rows[0];
      const checkpoint =
        typeof row.checkpoint === "string" ? JSON.parse(row.checkpoint) : row.checkpoint;
      const metadata = typeof row.metadata === "string" ? JSON.parse(row.metadata) : row.metadata;

      // Fetch pending writes
      const writesRes = await query<{
        task_id: string;
        idx: number;
        channel: string;
        type: string | null;
        value: unknown;
      }>(
        `
        SELECT task_id, idx, channel, type, value
        FROM public.agent_checkpoint_writes
        WHERE user_id = $1 AND thread_id = $2 AND checkpoint_ns = $3 AND checkpoint_id = $4
        ORDER BY task_id ASC, idx ASC
        `,
        [userId, thread_id, checkpoint_ns, row.checkpoint_id]
      );

      const keyedWrites = writesRes.rows.map((w) => {
        const val = typeof w.value === "string" ? JSON.parse(w.value) : w.value;
        const entry: CheckpointPendingWrite = [w.task_id, w.channel, val];
        return {
          key: writesSortKey("", w.task_id, w.idx),
          entry,
        };
      });

      keyedWrites.sort((a, b) => compareWritesSortKeys(a.key, b.key));
      const pendingWrites = keyedWrites.map((k) => k.entry);

      const parentConfig: RunnableConfig | undefined = row.parent_checkpoint_id
        ? {
            configurable: {
              thread_id,
              checkpoint_ns,
              checkpoint_id: row.parent_checkpoint_id,
              userId,
            },
          }
        : undefined;

      return {
        config: {
          configurable: {
            thread_id,
            checkpoint_ns,
            checkpoint_id: row.checkpoint_id,
            userId,
          },
        },
        checkpoint,
        metadata,
        parentConfig,
        pendingWrites,
      };
    } catch (err) {
      logger.error("PostgresCheckpointSaver getTuple error", { error: err });
      return undefined;
    }
  }

  async *list(
    config: RunnableConfig,
    options?: { limit?: number; before?: RunnableConfig; filter?: Record<string, unknown> }
  ): AsyncGenerator<CheckpointTuple> {
    try {
      const thread_id = config.configurable?.thread_id;
      if (!thread_id) return;

      const userId = this.resolveUserId(config);
      const checkpoint_ns = (config.configurable?.checkpoint_ns as string) ?? "";
      const limit = options?.limit ?? 10;

      const res = await query<{
        checkpoint_id: string;
        parent_checkpoint_id: string | null;
        checkpoint: Checkpoint;
        metadata: CheckpointMetadata;
      }>(
        `
        SELECT checkpoint_id, parent_checkpoint_id, checkpoint, metadata
        FROM public.agent_checkpoints
        WHERE user_id = $1 AND thread_id = $2 AND checkpoint_ns = $3
        ORDER BY created_at DESC
        LIMIT $4
        `,
        [userId, thread_id, checkpoint_ns, limit]
      );

      for (const row of res.rows) {
        const checkpoint =
          typeof row.checkpoint === "string" ? JSON.parse(row.checkpoint) : row.checkpoint;
        const metadata = typeof row.metadata === "string" ? JSON.parse(row.metadata) : row.metadata;

        yield {
          config: {
            configurable: {
              thread_id,
              checkpoint_ns,
              checkpoint_id: row.checkpoint_id,
              userId,
            },
          },
          checkpoint,
          metadata,
          parentConfig: row.parent_checkpoint_id
            ? {
                configurable: {
                  thread_id,
                  checkpoint_ns,
                  checkpoint_id: row.parent_checkpoint_id,
                  userId,
                },
              }
            : undefined,
        };
      }
    } catch (err) {
      logger.error("PostgresCheckpointSaver list error", { error: err });
    }
  }

  async put(
    config: RunnableConfig,
    checkpoint: Checkpoint,
    metadata: CheckpointMetadata,
    _newVersions: ChannelVersions
  ): Promise<RunnableConfig> {
    const thread_id = config.configurable?.thread_id;
    if (!thread_id) {
      throw new Error("Missing thread_id in config.configurable");
    }

    const userId = this.resolveUserId(config);
    const checkpoint_ns = (config.configurable?.checkpoint_ns as string) ?? "";
    const parent_checkpoint_id = config.configurable?.checkpoint_id as string | undefined;

    // Check if session_id is a valid UUID or extract from thread_id
    const sessionIdCandidate =
      (config.configurable?.sessionId as string) ||
      (thread_id.includes(":") ? thread_id.split(":")[1] : thread_id);
    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      sessionIdCandidate
    );
    const sessionId = isUuid ? sessionIdCandidate : null;

    await query(
      `
      INSERT INTO public.agent_checkpoints (
        user_id, session_id, thread_id, checkpoint_ns, checkpoint_id, parent_checkpoint_id,
        checkpoint, metadata, updated_at
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::jsonb, now())
      ON CONFLICT (user_id, thread_id, checkpoint_ns, checkpoint_id)
      DO UPDATE SET
        checkpoint = EXCLUDED.checkpoint,
        metadata = EXCLUDED.metadata,
        updated_at = now()
      `,
      [
        userId,
        sessionId,
        thread_id,
        checkpoint_ns,
        checkpoint.id,
        parent_checkpoint_id || null,
        JSON.stringify(checkpoint),
        JSON.stringify(metadata || {}),
      ]
    );

    return {
      configurable: {
        thread_id,
        checkpoint_ns,
        checkpoint_id: checkpoint.id,
        userId,
      },
    };
  }

  async putWrites(
    config: RunnableConfig,
    writes: PendingWrite[],
    taskId: string,
    _taskPath?: string
  ): Promise<void> {
    const thread_id = config.configurable?.thread_id;
    const checkpoint_id = config.configurable?.checkpoint_id;
    if (!thread_id || !checkpoint_id) return;

    const userId = this.resolveUserId(config);
    const checkpoint_ns = (config.configurable?.checkpoint_ns as string) ?? "";

    for (let idx = 0; idx < writes.length; idx++) {
      const [channel, value] = writes[idx];
      await query(
        `
        INSERT INTO public.agent_checkpoint_writes (
          user_id, thread_id, checkpoint_ns, checkpoint_id, task_id, idx, channel, value
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb)
        ON CONFLICT (user_id, thread_id, checkpoint_ns, checkpoint_id, task_id, idx)
        DO UPDATE SET value = EXCLUDED.value
        `,
        [
          userId,
          thread_id,
          checkpoint_ns,
          checkpoint_id,
          taskId,
          idx,
          channel,
          JSON.stringify(value === undefined ? null : value),
        ]
      );
    }
  }

  async deleteThread(threadId: string, userId?: string): Promise<void> {
    if (userId) {
      await query(
        `DELETE FROM public.agent_checkpoint_writes WHERE thread_id = $1 AND user_id = $2`,
        [threadId, userId]
      );
      await query(`DELETE FROM public.agent_checkpoints WHERE thread_id = $1 AND user_id = $2`, [
        threadId,
        userId,
      ]);
      return;
    }
    await query(`DELETE FROM public.agent_checkpoint_writes WHERE thread_id = $1`, [threadId]);
    await query(`DELETE FROM public.agent_checkpoints WHERE thread_id = $1`, [threadId]);
  }

  /**
   * Prunes checkpoints older than `retentionDays` to prevent unbounded table growth.
   */
  async pruneExpiredCheckpoints(retentionDays = 7): Promise<number> {
    await query(
      `DELETE FROM public.agent_checkpoint_writes WHERE created_at < now() - ($1 || ' days')::interval`,
      [retentionDays]
    );
    const res = await query(
      `DELETE FROM public.agent_checkpoints WHERE created_at < now() - ($1 || ' days')::interval`,
      [retentionDays]
    );
    return res.rowCount ?? 0;
  }
}
