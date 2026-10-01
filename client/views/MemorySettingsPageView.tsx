"use client";

import { useState, useEffect, useCallback } from "react";
import type { Memory, MemoryCategory } from "@/lib/db/queries/memories";
import { MemoryList } from "@/client/components/memory/MemoryList";
import { Spinner } from "@/client/components/ui/Spinner";

export function MemorySettingsPageView() {
  const [memories, setMemories] = useState<Memory[]>([]);
  const [isLoading, setIsLoading] = useState(true);

  const fetchMemories = useCallback(async () => {
    try {
      setIsLoading(true);
      const res = await fetch("/api/v1/memories");
      if (res.ok) {
        const data = await res.json();
        setMemories(data.memories || []);
      }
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
    const res = await fetch("/api/v1/memories", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content, category }),
    });
    if (!res.ok) {
      throw new Error("Failed to create memory");
    }
    await fetchMemories();
  };

  const handleEdit = async (id: string, content: string, category: MemoryCategory) => {
    const res = await fetch(`/api/v1/memories/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content, category }),
    });
    if (!res.ok) {
      throw new Error("Failed to update memory");
    }
    await fetchMemories();
  };

  const handleDelete = async (id: string) => {
    const res = await fetch(`/api/v1/memories/${id}`, {
      method: "DELETE",
    });
    if (!res.ok) {
      throw new Error("Failed to delete memory");
    }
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
