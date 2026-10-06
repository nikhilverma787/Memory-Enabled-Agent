import { useState, type FC } from "react";
import { Brain, Plus, Edit2, Trash2, Search, Globe, FolderGit2 } from "lucide-react";
import type { Memory, MemoryCategory } from "@/lib/db/queries/memories";
import { Button } from "@/client/components/ui/Button";
import { MemoryEditor } from "./MemoryEditor";

export interface MemoryListProps {
  memories: Memory[];
  onAddMemory: (content: string, category: MemoryCategory) => Promise<void>;
  onEditMemory: (id: string, content: string, category: MemoryCategory) => Promise<void>;
  onDeleteMemory: (id: string) => Promise<void>;
}

export const MemoryList: FC<MemoryListProps> = ({
  memories,
  onAddMemory,
  onEditMemory,
  onDeleteMemory,
}) => {
  const [search, setSearch] = useState("");
  const [categoryFilter, setCategoryFilter] = useState<"all" | "global" | "contextual">("all");
  const [isEditorOpen, setIsEditorOpen] = useState(false);
  const [editingMemory, setEditingMemory] = useState<Memory | null>(null);

  const filteredMemories = memories.filter((m) => {
    const matchesSearch = m.content.toLowerCase().includes(search.toLowerCase());
    const matchesCategory = categoryFilter === "all" || m.category === categoryFilter;
    return matchesSearch && matchesCategory;
  });

  const handleOpenAdd = () => {
    setEditingMemory(null);
    setIsEditorOpen(true);
  };

  const handleOpenEdit = (memory: Memory) => {
    setEditingMemory(memory);
    setIsEditorOpen(true);
  };

  const handleSave = async (content: string, category: MemoryCategory) => {
    if (editingMemory) {
      await onEditMemory(editingMemory.id, content, category);
    } else {
      await onAddMemory(content, category);
    }
  };

  return (
    <div className="max-w-3xl mx-auto p-6 space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-white/10 pb-5">
        <div>
          <div className="flex items-center gap-2">
            <Brain className="w-5 h-5 text-purple-400" />
            <h1 className="text-xl font-semibold text-white">Long-Term Memories</h1>
          </div>
          <p className="text-xs text-zinc-400 mt-1">
            Manage global preferences and contextual project knowledge across your conversations.
          </p>
        </div>
        <Button onClick={handleOpenAdd} size="sm" variant="primary" className="gap-2">
          <Plus className="w-4 h-4" />
          <span>Add Memory</span>
        </Button>
      </div>

      {/* Filter Bar: Category Tabs & Search */}
      <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3">
        {/* Category Filter Tabs */}
        <div className="flex items-center gap-1 bg-[#171717] border border-white/10 p-1 rounded-xl">
          <button
            onClick={() => setCategoryFilter("all")}
            className={`px-3 py-1 rounded-lg text-xs font-medium transition-colors ${
              categoryFilter === "all"
                ? "bg-[#2f2f2f] text-white"
                : "text-zinc-400 hover:text-zinc-200"
            }`}
          >
            All ({memories.length})
          </button>
          <button
            onClick={() => setCategoryFilter("global")}
            className={`flex items-center gap-1.5 px-3 py-1 rounded-lg text-xs font-medium transition-colors ${
              categoryFilter === "global"
                ? "bg-purple-950/60 text-purple-200 border border-purple-800/60"
                : "text-zinc-400 hover:text-zinc-200"
            }`}
          >
            <Globe className="w-3.5 h-3.5 text-purple-400" />
            <span>Global</span>
          </button>
          <button
            onClick={() => setCategoryFilter("contextual")}
            className={`flex items-center gap-1.5 px-3 py-1 rounded-lg text-xs font-medium transition-colors ${
              categoryFilter === "contextual"
                ? "bg-blue-950/60 text-blue-200 border border-blue-800/60"
                : "text-zinc-400 hover:text-zinc-200"
            }`}
          >
            <FolderGit2 className="w-3.5 h-3.5 text-blue-400" />
            <span>Contextual</span>
          </button>
        </div>

        {/* Search Input */}
        <div className="relative flex-1 sm:max-w-xs">
          <Search className="w-4 h-4 absolute left-3 top-2.5 text-zinc-500" />
          <input
            type="text"
            placeholder="Search memories..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="w-full bg-[#171717] border border-white/10 rounded-xl pl-9 pr-4 py-1.5 text-xs text-white placeholder-zinc-500 focus:outline-none focus:border-white/20 transition-colors"
          />
        </div>
      </div>

      {/* List */}
      {filteredMemories.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-white/10 p-12 text-center bg-[#171717]/40">
          <Brain className="w-10 h-10 text-zinc-600 mx-auto mb-3" />
          <h3 className="text-sm font-semibold text-zinc-300">No memories found</h3>
          <p className="text-xs text-zinc-500 mt-1 max-w-sm mx-auto">
            {search
              ? "No memories match your search filter."
              : categoryFilter !== "all"
                ? `You have no ${categoryFilter} memories saved yet.`
                : "You haven't saved any long-term memories yet."}
          </p>
          {!search && (
            <Button onClick={handleOpenAdd} size="sm" variant="outline" className="mt-4">
              Create your first memory
            </Button>
          )}
        </div>
      ) : (
        <div className="divide-y divide-white/10 rounded-2xl border border-white/10 bg-[#171717] overflow-hidden">
          {filteredMemories.map((mem) => {
            const isGlobal = mem.category === "global";
            return (
              <div
                key={mem.id}
                className="p-4 flex items-start justify-between gap-4 hover:bg-[#212121] transition-colors"
              >
                <div className="space-y-1.5 flex-1 min-w-0">
                  <div className="flex items-center gap-2">
                    <span
                      className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-medium ${
                        isGlobal
                          ? "bg-purple-950/60 text-purple-300 border border-purple-800/60"
                          : "bg-blue-950/60 text-blue-300 border border-blue-800/60"
                      }`}
                    >
                      {isGlobal ? (
                        <>
                          <Globe className="w-2.5 h-2.5" /> Global
                        </>
                      ) : (
                        <>
                          <FolderGit2 className="w-2.5 h-2.5" /> Contextual
                        </>
                      )}
                    </span>
                    <span className="text-[11px] text-zinc-500" suppressHydrationWarning>
                      Added on {new Date(mem.created_at).toLocaleDateString()}
                    </span>
                  </div>
                  <p className="text-sm text-zinc-200 leading-relaxed break-words">{mem.content}</p>
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  <button
                    onClick={() => handleOpenEdit(mem)}
                    title="Edit memory"
                    className="p-1.5 text-zinc-400 hover:text-white hover:bg-[#2f2f2f] rounded-lg transition-colors"
                  >
                    <Edit2 className="w-4 h-4" />
                  </button>
                  <button
                    onClick={() => onDeleteMemory(mem.id)}
                    title="Delete memory"
                    className="p-1.5 text-zinc-400 hover:text-red-400 hover:bg-red-950/30 rounded-lg transition-colors"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Editor Modal */}
      <MemoryEditor
        isOpen={isEditorOpen}
        onClose={() => setIsEditorOpen(false)}
        onSave={handleSave}
        initialContent={editingMemory?.content}
        initialCategory={editingMemory?.category}
        isEditing={!!editingMemory}
      />
    </div>
  );
};
