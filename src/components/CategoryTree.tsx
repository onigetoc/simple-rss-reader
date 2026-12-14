import React, { useEffect, useState } from 'react';
import { ChevronRight, Folder, FolderOpen, Pencil, Plus, Trash2, X } from 'lucide-react';
import { CachedFeedEntry, normalizeFeedUrl } from '../services/rssService';
import { FeedCategory, FeedCategoryMap } from '../services/categoriesService';
import { FeedFavicon } from './FeedFavicon';
import { ConfirmDialog } from './ConfirmDialog';

interface CategoryTreeProps {
  categories: FeedCategory[];
  cachedFeeds: Record<string, CachedFeedEntry>;
  feedCategories: FeedCategoryMap;
  activeCategoryId: string | null;
  onSelectCategory: (categoryId: string) => void;
  onSelectFeed: (feedUrl: string) => void;
  onCreateCategory: (name: string) => void;
  onRenameCategory: (categoryId: string, name: string) => void;
  onDeleteCategory: (categoryId: string) => void;
}

/**
 * "Feeds" section of the side panel: the user-created categories, each one
 * expandable to reveal the feeds it contains. Clicking a category opens its
 * aggregated articles; clicking a feed inside opens that feed alone.
 */
export const CategoryTree: React.FC<CategoryTreeProps> = ({
  categories,
  cachedFeeds,
  feedCategories,
  activeCategoryId,
  onSelectCategory,
  onSelectFeed,
  onCreateCategory,
  onRenameCategory,
  onDeleteCategory,
}) => {
  const [expandedIds, setExpandedIds] = useState<string[]>([]);
  const [isCreating, setIsCreating] = useState(false);
  const [newName, setNewName] = useState('');
  const [renameTarget, setRenameTarget] = useState<FeedCategory | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const [deleteTarget, setDeleteTarget] = useState<FeedCategory | null>(null);
  const [isUncategorizedExpanded, setIsUncategorizedExpanded] = useState(false);

  // Opening a category in the main area also reveals its feeds in the tree.
  useEffect(() => {
    if (!activeCategoryId) return;
    setExpandedIds((prev) =>
      prev.includes(activeCategoryId) ? prev : [...prev, activeCategoryId]
    );
  }, [activeCategoryId]);

  // Close the rename dialog on Escape.
  useEffect(() => {
    if (!renameTarget) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setRenameTarget(null);
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [renameTarget]);

  const feedsOfCategory = (categoryId: string) =>
    Object.values(cachedFeeds).filter((feed) =>
      (feedCategories[normalizeFeedUrl(feed.url)] ?? []).includes(categoryId)
    );

  // Feeds loaded in memory that belong to no category (including those left
  // behind by a deleted category). Shown as a read-only pseudo-folder so they
  // can be reopened and organized via "Add category".
  const uncategorizedFeeds = Object.values(cachedFeeds).filter(
    (feed) => (feedCategories[normalizeFeedUrl(feed.url)] ?? []).length === 0
  );

  const openRename = (category: FeedCategory) => {
    setRenameTarget(category);
    setRenameValue(category.name);
  };

  const handleRenameSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!renameTarget) return;
    const trimmed = renameValue.trim();
    if (!trimmed) return;
    onRenameCategory(renameTarget.id, trimmed);
    setRenameTarget(null);
  };

  const handleConfirmDelete = () => {
    if (!deleteTarget) return;
    onDeleteCategory(deleteTarget.id);
    setDeleteTarget(null);
  };

  const toggleExpanded = (categoryId: string) => {
    setExpandedIds((prev) =>
      prev.includes(categoryId) ? prev.filter((id) => id !== categoryId) : [...prev, categoryId]
    );
  };

  const handleCreate = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = newName.trim();
    if (!trimmed) return;
    onCreateCategory(trimmed);
    setNewName('');
    setIsCreating(false);
  };

  return (
    <>
    <div className="pt-3 mt-1 border-t border-zinc-200 dark:border-zinc-800/80 space-y-1.5">
      <div className="flex items-center justify-between px-0.5">
        <span className="text-[11px] font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
          Feeds
        </span>
        <button
          type="button"
          onClick={() => setIsCreating((prev) => !prev)}
          className="flex items-center gap-1 text-[11px] font-semibold text-amber-600 dark:text-amber-400 hover:text-amber-500 transition-colors cursor-pointer"
          title="Create a category"
        >
          {isCreating ? <X className="w-3.5 h-3.5" /> : <Plus className="w-3.5 h-3.5" />}
          <span>{isCreating ? 'Cancel' : 'New category'}</span>
        </button>
      </div>

      {isCreating && (
        <form onSubmit={handleCreate} className="flex items-center gap-1.5">
          <input
            autoFocus
            type="text"
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            maxLength={40}
            placeholder="Category name..."
            className="flex-1 min-w-0 text-xs px-2.5 py-1.5 rounded-lg bg-white dark:bg-zinc-800/80 border border-zinc-300 dark:border-zinc-700 text-zinc-900 dark:text-zinc-100 placeholder-zinc-400 dark:placeholder-zinc-500 focus:outline-hidden focus:ring-1 focus:ring-amber-500"
          />
          <button
            type="submit"
            disabled={!newName.trim()}
            className="flex-shrink-0 px-2.5 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-600 disabled:opacity-50 disabled:cursor-not-allowed text-zinc-950 text-[11px] font-bold transition-colors cursor-pointer"
          >
            Add
          </button>
        </form>
      )}

      {categories.length === 0 && !isCreating ? (
        <p className="text-[11px] text-zinc-500 dark:text-zinc-400 leading-relaxed px-0.5">
          No categories yet. Create one, then follow a feed into it.
        </p>
      ) : (
        <div className="space-y-0.5">
          {categories.map((category) => {
            const feeds = feedsOfCategory(category.id);
            const isExpanded = expandedIds.includes(category.id);
            const isActive = activeCategoryId === category.id;
            return (
              <div key={category.id}>
                <div
                  className={`group flex items-center gap-1 rounded-lg ${
                    isActive
                      ? 'bg-amber-500/10 text-amber-700 dark:text-amber-300'
                      : 'text-zinc-700 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => toggleExpanded(category.id)}
                    className="flex-shrink-0 p-1.5 rounded-md text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200 transition-colors cursor-pointer"
                    title={isExpanded ? 'Collapse category' : 'Expand category'}
                    aria-expanded={isExpanded}
                    aria-label={`${isExpanded ? 'Collapse' : 'Expand'} ${category.name}`}
                  >
                    <ChevronRight
                      className={`w-3.5 h-3.5 transition-transform ${
                        isExpanded ? 'rotate-90' : ''
                      }`}
                    />
                  </button>
                  <button
                    type="button"
                    onClick={() => onSelectCategory(category.id)}
                    className="flex-1 min-w-0 flex items-center gap-2 py-1.5 pr-1 text-left cursor-pointer"
                    title={`Show all articles in "${category.name}"`}
                  >
                    <Folder
                      className={`w-3.5 h-3.5 flex-shrink-0 ${
                        isActive ? 'text-amber-500' : 'text-amber-500/70'
                      }`}
                    />
                    <span className={`truncate text-xs ${isActive ? 'font-bold' : 'font-semibold'}`}>
                      {category.name}
                    </span>
                  </button>
                  <div className="ml-auto mr-1.5 flex items-center gap-0.5 flex-shrink-0">
                    <div className="hidden group-hover:flex items-center gap-0.5">
                      <button
                        type="button"
                        onClick={() => openRename(category)}
                        className="flex-shrink-0 p-1 rounded-md text-zinc-400 hover:text-amber-600 dark:hover:text-amber-400 hover:bg-zinc-200/60 dark:hover:bg-zinc-700/60 transition-colors cursor-pointer"
                        title={`Rename "${category.name}"`}
                        aria-label={`Rename ${category.name}`}
                      >
                        <Pencil className="w-3 h-3" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setDeleteTarget(category)}
                        className="flex-shrink-0 p-1 rounded-md text-zinc-400 hover:text-red-500 hover:bg-red-500/10 transition-colors cursor-pointer"
                        title={`Delete "${category.name}"`}
                        aria-label={`Delete ${category.name}`}
                      >
                        <Trash2 className="w-3 h-3" />
                      </button>
                    </div>
                    <span className="flex-shrink-0 text-[10px] font-semibold px-1.5 py-0.5 rounded-full bg-zinc-200/80 dark:bg-zinc-700/60 text-zinc-600 dark:text-zinc-300">
                      {feeds.length}
                    </span>
                  </div>
                </div>

                {isExpanded && (
                  <div className="ml-4 pl-2 border-l border-zinc-200 dark:border-zinc-700/60 my-0.5 space-y-0.5">
                    {feeds.length === 0 ? (
                      <p className="px-1.5 py-1 text-[10px] text-zinc-500 dark:text-zinc-400">
                        No feeds yet — open a feed, then use Add category / Move to…
                      </p>
                    ) : (
                      feeds.map((feed) => (
                        <button
                          key={feed.url}
                          type="button"
                          onClick={() => onSelectFeed(feed.url)}
                          className="w-full flex items-center gap-2 px-1.5 py-1.5 rounded-md text-left text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800 hover:text-zinc-900 dark:hover:text-zinc-100 transition-colors cursor-pointer"
                          title={feed.metadata?.title || feed.url}
                        >
                          <FeedFavicon faviconUrl={feed.faviconUrl} className="w-3.5 h-3.5" />
                          <span className="truncate text-[11px] font-medium">
                            {feed.metadata?.title || feed.url}
                          </span>
                        </button>
                      ))
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* Pseudo-folder: feeds loaded in memory but belonging to no category */}
      {uncategorizedFeeds.length > 0 && (
        <div>
          <div className="flex items-center gap-1 rounded-lg text-zinc-600 dark:text-zinc-400 hover:bg-zinc-100 dark:hover:bg-zinc-800">
            <button
              type="button"
              onClick={() => setIsUncategorizedExpanded((prev) => !prev)}
              className="flex-shrink-0 p-1.5 rounded-md text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200 transition-colors cursor-pointer"
              title={isUncategorizedExpanded ? 'Collapse Uncategorized' : 'Expand Uncategorized'}
              aria-expanded={isUncategorizedExpanded}
              aria-label={`${isUncategorizedExpanded ? 'Collapse' : 'Expand'} Uncategorized`}
            >
              <ChevronRight
                className={`w-3.5 h-3.5 transition-transform ${
                  isUncategorizedExpanded ? 'rotate-90' : ''
                }`}
              />
            </button>
            <button
              type="button"
              onClick={() => setIsUncategorizedExpanded((prev) => !prev)}
              className="flex-1 min-w-0 flex items-center gap-2 py-1.5 pr-1 text-left cursor-pointer"
              title="Feeds not assigned to any category"
            >
              <FolderOpen className="w-3.5 h-3.5 flex-shrink-0 text-zinc-400" />
              <span className="truncate text-xs font-semibold">Uncategorized</span>
            </button>
            <span className="flex-shrink-0 mr-1.5 text-[10px] font-semibold px-1.5 py-0.5 rounded-full bg-zinc-200/80 dark:bg-zinc-700/60 text-zinc-600 dark:text-zinc-300">
              {uncategorizedFeeds.length}
            </span>
          </div>

          {isUncategorizedExpanded && (
            <div className="ml-4 pl-2 border-l border-zinc-200 dark:border-zinc-700/60 my-0.5 space-y-0.5">
              {uncategorizedFeeds.map((feed) => (
                <button
                  key={feed.url}
                  type="button"
                  onClick={() => onSelectFeed(feed.url)}
                  className="w-full flex items-center gap-2 px-1.5 py-1.5 rounded-md text-left text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800 hover:text-zinc-900 dark:hover:text-zinc-100 transition-colors cursor-pointer"
                  title={`${feed.metadata?.title || feed.url} — open, then add it to a category`}
                >
                  <FeedFavicon faviconUrl={feed.faviconUrl} className="w-3.5 h-3.5" />
                  <span className="truncate text-[11px] font-medium">
                    {feed.metadata?.title || feed.url}
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </div>

    {/* Rename category dialog */}
    {renameTarget && (
      <div
        className="fixed inset-0 z-[60] flex items-center justify-center p-4 bg-black/70 backdrop-blur-xs"
        role="dialog"
        aria-modal="true"
        aria-labelledby="rename-category-title"
        onClick={() => setRenameTarget(null)}
      >
        <form
          onSubmit={handleRenameSubmit}
          onClick={(e) => e.stopPropagation()}
          className="relative w-full max-w-sm bg-white dark:bg-zinc-900 rounded-2xl border border-zinc-200 dark:border-zinc-800 shadow-2xl overflow-hidden"
        >
          <div className="p-5 space-y-4">
            <div className="flex items-start gap-3">
              <div className="w-9 h-9 rounded-xl flex items-center justify-center flex-shrink-0 border bg-amber-500/10 text-amber-500 border-amber-500/20">
                <Pencil className="w-4 h-4" />
              </div>
              <div className="min-w-0 space-y-0.5">
                <h2
                  id="rename-category-title"
                  className="text-sm font-bold text-zinc-900 dark:text-zinc-100"
                >
                  Rename category
                </h2>
                <p className="text-[11px] text-zinc-500 dark:text-zinc-400 leading-relaxed">
                  Choose a new name for this category.
                </p>
              </div>
            </div>
            <input
              autoFocus
              type="text"
              value={renameValue}
              onChange={(e) => setRenameValue(e.target.value)}
              maxLength={40}
              placeholder="Category name..."
              className="w-full text-xs px-2.5 py-2 rounded-lg bg-white dark:bg-zinc-800/80 border border-zinc-300 dark:border-zinc-700 text-zinc-900 dark:text-zinc-100 placeholder-zinc-400 dark:placeholder-zinc-500 focus:outline-hidden focus:ring-1 focus:ring-amber-500"
            />
          </div>
          <div className="p-4 border-t border-zinc-200 dark:border-zinc-800 flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setRenameTarget(null)}
              className="px-4 py-2 rounded-lg bg-zinc-100 dark:bg-zinc-800 hover:bg-zinc-200 dark:hover:bg-zinc-700 text-zinc-700 dark:text-zinc-300 text-xs font-semibold transition-colors cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={!renameValue.trim()}
              className="px-4 py-2 rounded-lg bg-amber-500 hover:bg-amber-600 disabled:opacity-50 disabled:cursor-not-allowed text-zinc-950 text-xs font-bold transition-colors cursor-pointer"
            >
              Save
            </button>
          </div>
        </form>
      </div>
    )}

    {/* Delete category confirmation */}
    <ConfirmDialog
      isOpen={deleteTarget !== null}
      title="Delete category?"
      destructive
      confirmLabel="Delete category"
      onCancel={() => setDeleteTarget(null)}
      onConfirm={handleConfirmDelete}
      message={
        deleteTarget ? (
          <>
            <span className="font-semibold text-zinc-800 dark:text-zinc-200">
              “{deleteTarget.name}”
            </span>{' '}
            will be deleted. The {feedsOfCategory(deleteTarget.id).length} feed
            {feedsOfCategory(deleteTarget.id).length === 1 ? '' : 's'} inside will not be deleted:
            they will simply leave this category and appear under{' '}
            <span className="font-semibold text-zinc-800 dark:text-zinc-200">Uncategorized</span>,
            unless they belong to another category.
          </>
        ) : null
      }
    />
    </>
  );
};
