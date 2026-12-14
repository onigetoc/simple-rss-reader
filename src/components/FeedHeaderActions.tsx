import React, { useEffect, useRef, useState } from 'react';
import { Layers, MoreHorizontal, Plus } from 'lucide-react';

interface FeedHeaderActionsProps {
  /** False for an uncategorized feed: shows the "Add category" button instead. */
  isFollowed: boolean;
  /** Names of the categories the feed is currently in (shown at the top of the menu). */
  categoryNames: string[];
  onFollow: () => void;
  onMove: () => void;
}

/**
 * Header actions of a single feed: a prominent "Add category" button while the
 * feed lives in no category, then a "..." menu (Move to...) once it is organized.
 */
export const FeedHeaderActions: React.FC<FeedHeaderActionsProps> = ({
  isFollowed,
  categoryNames,
  onFollow,
  onMove,
}) => {
  const [isMenuOpen, setIsMenuOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  // Close the menu when clicking outside or pressing Escape.
  useEffect(() => {
    if (!isMenuOpen) return;
    const handlePointerDown = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setIsMenuOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setIsMenuOpen(false);
    };
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [isMenuOpen]);

  if (!isFollowed) {
    return (
      <button
        type="button"
        onClick={onFollow}
        className="p-2 rounded-lg bg-amber-500 hover:bg-amber-600 text-zinc-950 text-xs font-bold flex items-center gap-1.5 transition-colors shadow-xs cursor-pointer"
        title="Uncategorized — add this source to a category"
        aria-label="Add this source to a category"
      >
        <Plus className="w-3.5 h-3.5" />
        <span className="hidden md:inline">Add category</span>
      </button>
    );
  }

  return (
    <div className="relative" ref={containerRef}>
      <button
        type="button"
        onClick={() => setIsMenuOpen((open) => !open)}
        className={`p-2 rounded-lg text-xs font-semibold border flex items-center gap-1.5 transition-all shadow-xs cursor-pointer ${
          isMenuOpen
            ? 'bg-zinc-200 dark:bg-zinc-700 border-zinc-300 dark:border-zinc-600 text-zinc-900 dark:text-zinc-100'
            : 'bg-zinc-100 dark:bg-zinc-800/80 border-zinc-200 dark:border-zinc-700/80 text-zinc-700 dark:text-zinc-200 hover:bg-zinc-200 dark:hover:bg-zinc-700'
        }`}
        title="Feed options"
        aria-label="Feed options"
        aria-haspopup="menu"
        aria-expanded={isMenuOpen}
      >
        <MoreHorizontal className="w-4 h-4" />
      </button>

      {isMenuOpen && (
        <div
          className="absolute right-0 top-full mt-1.5 z-50 w-56 rounded-xl bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 shadow-2xl overflow-hidden"
          role="menu"
        >
          {categoryNames.length > 0 && (
            <p className="px-3 py-2 text-[10px] text-zinc-500 dark:text-zinc-400 border-b border-zinc-100 dark:border-zinc-800 truncate">
              In: {categoryNames.join(', ')}
            </p>
          )}
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setIsMenuOpen(false);
              onMove();
            }}
            className="w-full flex items-center gap-2 px-3 py-2.5 text-left text-xs font-semibold text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800 transition-colors cursor-pointer"
          >
            <Layers className="w-3.5 h-3.5 text-amber-500" />
            <span>Move to…</span>
          </button>
        </div>
      )}
    </div>
  );
};
