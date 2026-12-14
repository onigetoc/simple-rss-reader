import React, { useEffect, useMemo, useState } from 'react';
import { Check, Layers, Plus, Tag } from 'lucide-react';
import { FeedCategory } from '../services/categoriesService';
import { FeedFavicon } from './FeedFavicon';

interface CategoryDialogProps {
  isOpen: boolean;
  /** 'follow' targets a feed with no category yet; 'move' edits an existing assignment. */
  mode: 'follow' | 'move';
  feedTitle: string;
  feedFaviconUrl?: string | null;
  categories: FeedCategory[];
  /** Category ids the feed currently belongs to. */
  selectedIds: string[];
  /** Category names published by the feed itself (its `<category>` terms). */
  suggestedCategories?: string[];
  onSave: (categoryIds: string[], newCategoryNames?: string[]) => void;
  onClose: () => void;
}

/** A single checkbox row, shared by the "Categories" and "From this feed" lists. */
const CheckboxRow: React.FC<{
  label: string;
  checked: boolean;
  onClick: () => void;
  badge?: string;
}> = ({ label, checked, onClick, badge }) => (
  <button
    type="button"
    role="checkbox"
    aria-checked={checked}
    onClick={onClick}
    className={`w-full flex items-start gap-2.5 px-2.5 py-2 rounded-lg text-left text-xs transition-colors cursor-pointer ${
      checked
        ? 'bg-amber-500/10 text-amber-700 dark:text-amber-300 font-semibold'
        : 'text-zinc-700 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800'
    }`}
  >
    <span
      className={`mt-0.5 w-4 h-4 rounded-[4px] border flex items-center justify-center flex-shrink-0 ${
        checked ? 'bg-amber-500 border-amber-500 text-zinc-950' : 'border-zinc-300 dark:border-zinc-600'
      }`}
    >
      {checked && <Check className="w-3 h-3" strokeWidth={3} />}
    </span>
    <span className="min-w-0 flex-1 break-words">{label}</span>
    {badge && (
      <span className="flex-shrink-0 text-[9px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded-full bg-zinc-200/80 dark:bg-zinc-700/60 text-zinc-600 dark:text-zinc-300">
        {badge}
      </span>
    )}
  </button>
);

/**
 * "Follow this source" / "Move to category" dialog: pick the categories a feed
 * belongs to (checkbox list like Feedly's Reorganize dialog) and optionally
 * create a new category in the same step.
 *
 * When the feed publishes its own categories (`<category term="…">` in the
 * feed, RSS or Atom), they are offered in a second column: checking one that
 * matches an existing category toggles that category, checking a new one
 * creates it on save.
 */
export const CategoryDialog: React.FC<CategoryDialogProps> = ({
  isOpen,
  mode,
  feedTitle,
  feedFaviconUrl,
  categories,
  selectedIds,
  suggestedCategories = [],
  onSave,
  onClose,
}) => {
  const [checkedIds, setCheckedIds] = useState<string[]>([]);
  // Suggested names that do not exist yet: checked = create them on save.
  const [checkedSuggestions, setCheckedSuggestions] = useState<string[]>([]);
  const [newCategoryName, setNewCategoryName] = useState('');

  // Reset the form each time the dialog opens so it always reflects the feed.
  useEffect(() => {
    if (!isOpen) return;
    setCheckedIds(selectedIds);
    setCheckedSuggestions([]);
    setNewCategoryName('');
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen]); // eslint-disable-line react-hooks/exhaustive-deps

  // Existing categories by lowercase name: a suggestion matching one of them
  // edits that category instead of creating a duplicate.
  const categoryByName = useMemo(() => {
    const map = new Map<string, FeedCategory>();
    for (const category of categories) {
      map.set(category.name.trim().toLowerCase(), category);
    }
    return map;
  }, [categories]);

  const suggestions = useMemo(() => {
    const seen = new Set<string>();
    const list: Array<{ name: string; existing: FeedCategory | null }> = [];
    for (const raw of suggestedCategories) {
      const name = raw.trim();
      if (!name) continue;
      const key = name.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      list.push({ name, existing: categoryByName.get(key) ?? null });
    }
    return list;
  }, [suggestedCategories, categoryByName]);
  const hasSuggestions = suggestions.length > 0;

  if (!isOpen) return null;

  const toggleCategory = (categoryId: string) => {
    setCheckedIds((prev) =>
      prev.includes(categoryId) ? prev.filter((id) => id !== categoryId) : [...prev, categoryId]
    );
  };

  const toggleSuggestion = (name: string, existing: FeedCategory | null) => {
    if (existing) {
      toggleCategory(existing.id);
      return;
    }
    setCheckedSuggestions((prev) =>
      prev.includes(name) ? prev.filter((n) => n !== name) : [...prev, name]
    );
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const newNames = [...checkedSuggestions];
    const typed = newCategoryName.trim();
    if (typed) newNames.push(typed);
    onSave(checkedIds, newNames.length > 0 ? newNames : undefined);
    onClose();
  };

  const listClass = 'max-h-56 overflow-y-auto space-y-0.5 -mx-1 px-1';
  const labelClass =
    'text-[11px] font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400';

  return (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center p-4 bg-black/70 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-labelledby="category-dialog-title"
      onClick={onClose}
    >
      <form
        onSubmit={handleSubmit}
        onClick={(e) => e.stopPropagation()}
        className={`relative w-full ${
          hasSuggestions ? 'max-w-2xl' : 'max-w-sm'
        } bg-white dark:bg-zinc-900 rounded-2xl border border-zinc-200 dark:border-zinc-800 shadow-2xl overflow-hidden`}
      >
        <div className="p-5 space-y-4">
          <div className="flex items-start gap-3">
            <div className="w-9 h-9 rounded-xl flex items-center justify-center flex-shrink-0 border bg-amber-500/10 text-amber-500 border-amber-500/20">
              <Layers className="w-5 h-5" />
            </div>
            <div className="min-w-0 space-y-0.5">
              <h2
                id="category-dialog-title"
                className="text-sm font-bold text-zinc-900 dark:text-zinc-100"
              >
                {mode === 'follow' ? 'Add this source to a category' : 'Move to category'}
              </h2>
              <p className="text-[11px] text-zinc-500 dark:text-zinc-400 leading-relaxed">
                {mode === 'follow'
                  ? 'Pick the categories this feed should appear in.'
                  : 'Check the categories this feed should appear in.'}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 px-2.5 py-2 rounded-lg bg-zinc-100 dark:bg-zinc-800/70 border border-zinc-200 dark:border-zinc-700/60">
            <FeedFavicon faviconUrl={feedFaviconUrl} />
            <span className="text-xs font-semibold text-zinc-800 dark:text-zinc-200 truncate">
              {feedTitle}
            </span>
          </div>

          <div className={hasSuggestions ? 'grid gap-4 sm:grid-cols-2 min-w-0' : 'min-w-0'}>
            {/* Left: categories already known to the reader */}
            <div className="space-y-1.5 min-w-0">
              <p className={labelClass}>Categories</p>
              {categories.length === 0 ? (
                <p className="text-xs text-zinc-500 dark:text-zinc-400 px-1 py-1">
                  No categories yet — name one below or check a suggestion.
                </p>
              ) : (
                <div className={listClass}>
                  {categories.map((category) => (
                    <CheckboxRow
                      key={category.id}
                      label={category.name}
                      checked={checkedIds.includes(category.id)}
                      onClick={() => toggleCategory(category.id)}
                    />
                  ))}
                </div>
              )}
            </div>

            {/* Right: the categories the feed publishes for its own articles */}
            {hasSuggestions && (
              <div className="space-y-1.5 min-w-0">
                <p className={`${labelClass} flex items-center gap-1.5`}>
                  <Tag className="w-3 h-3 flex-shrink-0" />
                  From this feed
                </p>
                <div className={listClass}>
                  {suggestions.map(({ name, existing }) => {
                    const checked = existing
                      ? checkedIds.includes(existing.id)
                      : checkedSuggestions.includes(name);
                    return (
                      <CheckboxRow
                        key={name}
                        label={name}
                        checked={checked}
                        onClick={() => toggleSuggestion(name, existing)}
                        badge={existing ? undefined : 'new'}
                      />
                    );
                  })}
                </div>
                <p className="text-[10px] leading-relaxed text-zinc-500 dark:text-zinc-400 px-1">
                  Suggestions come from the feed&apos;s own categories. A checked one that
                  doesn&apos;t exist yet is created when you save.
                </p>
              </div>
            )}
          </div>

          <div className="relative">
            <Plus className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-zinc-400" />
            <input
              type="text"
              value={newCategoryName}
              onChange={(e) => setNewCategoryName(e.target.value)}
              maxLength={40}
              placeholder="New category name (optional)"
              className="w-full text-xs pl-8 pr-3 py-2 rounded-lg bg-white dark:bg-zinc-800/80 border border-zinc-300 dark:border-zinc-700 text-zinc-900 dark:text-zinc-100 placeholder-zinc-400 dark:placeholder-zinc-500 focus:outline-hidden focus:ring-1 focus:ring-amber-500"
            />
          </div>
        </div>

        <div className="p-4 border-t border-zinc-200 dark:border-zinc-800 flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded-lg bg-zinc-100 dark:bg-zinc-800 hover:bg-zinc-200 dark:hover:bg-zinc-700 text-zinc-700 dark:text-zinc-300 text-xs font-semibold transition-colors cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="submit"
            className="px-4 py-2 rounded-lg bg-amber-500 hover:bg-amber-600 text-zinc-950 text-xs font-bold transition-colors cursor-pointer"
          >
            {mode === 'follow' ? 'Add' : 'Save'}
          </button>
        </div>
      </form>
    </div>
  );
};
