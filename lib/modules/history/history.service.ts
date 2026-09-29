import { searchUserHistory, HistoricalMessageExcerpt } from "@/lib/retrieval/history-search";

export interface HistorySearchOptions {
  query: string;
  sessionId?: string;
  limit?: number;
}

export class HistoryService {
  async searchHistory(
    userId: string,
    options: HistorySearchOptions
  ): Promise<{ excerpts: HistoricalMessageExcerpt[] }> {
    const clampedLimit = Math.min(Math.max(options.limit || 5, 1), 20);
    const excerpts = await searchUserHistory(
      userId,
      options.query,
      options.sessionId,
      clampedLimit
    );
    return { excerpts };
  }
}

export const historyService = new HistoryService();
