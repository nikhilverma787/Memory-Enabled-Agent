import { useState, useEffect, type FC, type FormEvent } from "react";
import { Dialog } from "@/client/components/ui/Dialog";
import { Button } from "@/client/components/ui/Button";
import type { MemoryCategory } from "@/lib/db/queries/memories";

export interface MemoryEditorProps {
  isOpen: boolean;
  onClose: () => void;
  onSave: (content: string, category: MemoryCategory) => Promise<void>;
  initialContent?: string;
  initialCategory?: MemoryCategory;
  isEditing?: boolean;
}

export const MemoryEditor: FC<MemoryEditorProps> = ({
  isOpen,
  onClose,
  onSave,
  initialContent = "",
  initialCategory = "global",
  isEditing = false,
}) => {
  const [content, setContent] = useState(initialContent);
  const [category, setCategory] = useState<MemoryCategory>(initialCategory);
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setContent(initialContent);
    setCategory(initialCategory);
  }, [initialContent, initialCategory]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!content.trim()) {
      setError("Memory content cannot be empty");
      return;
    }

    try {
      setIsSaving(true);
      setError(null);
      await onSave(content.trim(), category);
      onClose();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Failed to save memory");
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <Dialog
      isOpen={isOpen}
      onClose={onClose}
      title={isEditing ? "Edit Memory" : "Add Long-Term Memory"}
    >
      <form onSubmit={handleSubmit} className="space-y-4">
        <div>
          <label className="block text-xs font-medium text-zinc-300 mb-1.5">
            Memory Scope / Category
          </label>
          <div className="grid grid-cols-2 gap-3">
            <button
              type="button"
              onClick={() => setCategory("global")}
              className={`p-3 rounded-xl border text-left transition-colors ${
                category === "global"
                  ? "border-emerald-500/80 bg-emerald-950/30 text-emerald-200"
                  : "border-white/10 bg-[#2f2f2f] text-zinc-400 hover:border-white/20"
              }`}
            >
              <div className="text-xs font-semibold">Global Preference</div>
              <div className="text-[11px] text-zinc-400 mt-1 leading-snug">
                Languages, format, tone, and conventions across all chats.
              </div>
            </button>

            <button
              type="button"
              onClick={() => setCategory("contextual")}
              className={`p-3 rounded-xl border text-left transition-colors ${
                category === "contextual"
                  ? "border-blue-500/80 bg-blue-950/30 text-blue-200"
                  : "border-white/10 bg-[#2f2f2f] text-zinc-400 hover:border-white/20"
              }`}
            >
              <div className="text-xs font-semibold">Project / Contextual</div>
              <div className="text-[11px] text-zinc-400 mt-1 leading-snug">
                Architecture, project requirements, and domain facts.
              </div>
            </button>
          </div>
        </div>

        <div>
          <label className="block text-xs font-medium text-zinc-300 mb-1.5">
            What should Conversation AI remember?
          </label>
          <textarea
            rows={4}
            value={content}
            onChange={(e) => setContent(e.target.value)}
            placeholder={
              category === "global"
                ? "e.g. Prefers Python and TypeScript with strict typing. Keep explanations concise."
                : "e.g. Project uses Next.js 15 App Router with PostgreSQL connection pooling and PgBouncer."
            }
            className="w-full rounded-xl bg-[#2f2f2f] border border-white/10 p-3 text-sm text-white placeholder-zinc-400 focus:outline-none focus:border-white/30 resize-none"
            autoFocus
          />
          {error && <p className="text-xs text-red-400 mt-1">{error}</p>}
        </div>

        <div className="flex justify-end gap-2 pt-2">
          <Button type="button" variant="ghost" size="sm" onClick={onClose} disabled={isSaving}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" size="sm" isLoading={isSaving}>
            {isEditing ? "Save Changes" : "Add Memory"}
          </Button>
        </div>
      </form>
    </Dialog>
  );
};
