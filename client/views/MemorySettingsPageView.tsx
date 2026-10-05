"use client";

import { useState, useEffect, useCallback } from "react";
import type { Memory, MemoryCategory } from "@/lib/db/queries/memories";
import { MemoryList } from "@/client/components/memory/MemoryList";
import { Spinner } from "@/client/components/ui/Spinner";
import { apiClient } from "@/client/services/api-client";

export function MemorySettingsPageView() {
  const [memories, setMemories] = useState<Memory[]>([]);
  const [isLoading, setIsLoading] = useState(true);

  const fetchMemories = useCallback(async () => {
    try {
      setIsLoading(true);
      const data = await apiClient.listMemories();
      setMemories((data.memories as unknown as Memory[]) || []);
    } catch (err) {
      console.error("Failed to load memories:", err);
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchMemories();
  }, [fetchMemories]);

  const handleAdd = async (content: string, category: MemoryCategory) => {
    await apiClient.createMemory({ content, category });
    await fetchMemories();
  };

  const handleEdit = async (id: string, content: string, category: MemoryCategory) => {
    await apiClient.updateMemory(id, { content, category });
    await fetchMemories();
  };

  const handleDelete = async (id: string) => {
    await apiClient.deleteMemory(id);
    await fetchMemories();
  };

  if (isLoading) {
    return (
      <div className="flex-1 flex items-center justify-center">
        <Spinner size="lg" />
      </div>
    );
  }

  return (
    <div className="flex-1 overflow-y-auto">
      <MemoryList
        memories={memories}
        onAddMemory={handleAdd}
        onEditMemory={handleEdit}
        onDeleteMemory={handleDelete}
      />
    </div>
  );
}
