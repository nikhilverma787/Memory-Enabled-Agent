import {
  listMemoriesForUser,
  createMemoryForUser,
  updateMemoryForUser,
  deleteMemoryForUser,
  supersedeMemoryForUser,
  Memory,
  MemoryCategory,
  MemoryStatus,
} from "@/lib/db/queries/memories";
import { CreateMemoryInput, UpdateMemoryInput } from "@/lib/validation/memory";
import { ApiError } from "@/lib/api/api-error";
import { ApiErrorCode } from "@/lib/api/error-codes";

export interface ListMemoriesFilter {
  status?: MemoryStatus;
  category?: MemoryCategory;
  key?: string | null;
}

export class MemoryService {
  async listMemories(
    userId: string,
    filter: ListMemoriesFilter = {}
  ): Promise<{ memories: Memory[] }> {
    const status: MemoryStatus = filter.status || "active";
    const memories = await listMemoriesForUser(userId, {
      status,
      category: filter.category,
      key: filter.key,
    });
    return { memories };
  }

  async createMemory(
    userId: string,
    data: CreateMemoryInput & {
      provenance?: "user_ui" | "extraction" | "agent_tool";
      sourceEvidence?: string | null;
      tainted?: boolean;
      confirmed?: boolean;
    },
    supersedeQueryParam = false
  ): Promise<{ memory: Memory; superseded?: boolean }> {
    const {
      content,
      category,
      sourceSessionId,
      key,
      supersede,
      provenance,
      sourceEvidence,
      tainted,
      confirmed,
    } = data;
    const shouldSupersede = supersede || supersedeQueryParam;

    if (shouldSupersede && key) {
      const existing = await listMemoriesForUser(userId, {
        status: "active",
        key,
      });

      if (existing.length > 0) {
        const superseded = await supersedeMemoryForUser(
          userId,
          existing[0].id,
          content,
          category,
          key,
          undefined,
          undefined,
          { provenance, sourceEvidence, tainted, confirmed }
        );
        if (superseded) {
          return { memory: superseded, superseded: true };
        }
      }
    }

    try {
      const memory = await createMemoryForUser(userId, content, {
        category,
        sourceSessionId,
        key,
        provenance,
        sourceEvidence,
        tainted,
        confirmed,
      });
      return { memory };
    } catch (dbErr: unknown) {
      if (
        dbErr instanceof Error &&
        "code" in dbErr &&
        (dbErr as { code: string }).code === "23505"
      ) {
        throw ApiError.conflict(
          "An active memory with this key already exists in this context. Use supersede: true or update the existing memory.",
          ApiErrorCode.MEMORY_KEY_CONFLICT
        );
      }
      throw dbErr;
    }
  }

  async updateMemory(
    userId: string,
    memoryId: string,
    data: UpdateMemoryInput,
    supersedeQueryParam = false
  ): Promise<{ memory: Memory; superseded?: boolean }> {
    const shouldSupersede = data.supersede || supersedeQueryParam;

    if (shouldSupersede && data.content) {
      const superseded = await supersedeMemoryForUser(
        userId,
        memoryId,
        data.content,
        data.category,
        data.key
      );
      if (!superseded) {
        throw ApiError.notFound(
          "Active memory not found or inaccessible for supersession",
          ApiErrorCode.MEMORY_NOT_FOUND
        );
      }
      return { memory: superseded, superseded: true };
    }

    try {
      const updated = await updateMemoryForUser(userId, memoryId, data);
      if (!updated) {
        throw ApiError.notFound("Memory not found or inaccessible", ApiErrorCode.MEMORY_NOT_FOUND);
      }
      return { memory: updated };
    } catch (dbErr: unknown) {
      if (
        dbErr instanceof Error &&
        "code" in dbErr &&
        (dbErr as { code: string }).code === "23505"
      ) {
        throw ApiError.conflict(
          "An active memory with this key already exists in this context. Use supersede: true or update the existing memory.",
          ApiErrorCode.MEMORY_KEY_CONFLICT
        );
      }
      throw dbErr;
    }
  }

  async deleteMemory(userId: string, memoryId: string): Promise<{ success: true }> {
    const deleted = await deleteMemoryForUser(userId, memoryId);
    if (!deleted) {
      throw ApiError.notFound("Memory not found or inaccessible", ApiErrorCode.MEMORY_NOT_FOUND);
    }
    return { success: true };
  }
}

export const memoryService = new MemoryService();
