import React, {
  useEffect,
  useState,
  useCallback,
  useMemo,
  useRef,
  useLayoutEffect,
  startTransition,
} from 'react';
import {
  Rss,
  RefreshCw,
  Search,
  LayoutGrid,
  List,
  Bookmark,
  ExternalLink,
  Menu,
  AlertCircle,
  Share2,
  Check,
  Image as ImageIcon,
  X,
  Newspaper,
  Layers,
  Sparkles,
  Info,
  Folder,
} from 'lucide-react';
import { FeedItem, FeedMetadata, FeedResponse } from './types';
import { PRESET_FEEDS } from './data/presets';
import {
  fetchFeed,
  getSavedFavorites,
  saveFavorite,
  isItemFavorite,
  getFeedHistory,
  addToFeedHistory,
  removeFromHistory,
  getStoredTheme,
  setStoredTheme,
  getStoredFontSize,
  setStoredFontSize,
  ArticleFontSize,
  FeedHistoryItem,
  CachedFeedEntry,
  getCachedFeeds,
  saveFeedToCache,
  consumeCachePersistFailed,
  removeFeedFromCache,
  isCacheEntryFresh,
  clearFeedsCache,
  getAllCachedItemsSorted,
  dedupeItemsByLink,
  isAbortError,
  findCachedFeedKey,
  getGoogleFaviconUrl,
  getStoredCacheTtlMs,
  setStoredCacheTtlMs,
  getStoredMaxFeeds,
  setStoredMaxFeeds,
  applyMaxFeedsLimit,
  normalizeFeedUrl,
} from './services/rssService';
import {
  FeedCategory,
  FeedCategoryMap,
  ensureCategory,
  getCategories,
  getFeedCategoryMap,
  deleteCategory,
  renameCategory,
  seedDefaultCategory,
  setFeedCategoryIds,
} from './services/categoriesService';
import { BackupImportSummary, downloadBackupJson, importBackupJson } from './services/backupService';
import { Sidebar } from './components/Sidebar';
import { FeedItemCard } from './components/FeedItemCard';
import { FeedFavicon } from './components/FeedFavicon';
import { ArticleReaderView } from './components/ArticleReaderView';
import { SettingsModal } from './components/SettingsModal';
import { FeedFilterCombobox } from './components/FeedFilterCombobox';
import { ErrorBoundary } from './components/ErrorBoundary';
import { CategoryDialog } from './components/CategoryDialog';
import { FeedHeaderActions } from './components/FeedHeaderActions';

// Number of articles to display at a time
const PAGE_SIZE = 20;

// Prefix used in `allFeedsFilter` to scope the aggregated view to a category.
// A plain value is either 'all' or a single feed URL.
const CATEGORY_FILTER_PREFIX = 'category:';

// Bulk refreshes (Refresh all / background revalidation) fan out over many
// hosts at once; a full parallel burst is exactly what trips YouTube/Google
// rate limits (HTTP 429), so concurrency is capped.
const BULK_REFRESH_CONCURRENCY = 4;

// Reddit allows ~1 RSS request/min per client. Bulk refreshes space out
// reddit.com feeds so they don't 429; other feeds load first so the UI
// updates fast and Reddit trickles in afterwards, never blocking display.
const REDDIT_MIN_GAP_MS = 65_000;

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isRedditFeedUrl(url: string): boolean {
  try {
    return new URL(url).hostname.toLowerCase().endsWith('reddit.com');
  } catch {
    return false;
  }
}

type BulkRefreshOutcome =
  | { ok: true; url: string; res: FeedResponse }
  | { ok: false; url: string; err: unknown };

async function refreshUrlsBatched(
  urls: string[],
  onOneDone: () => void
): Promise<BulkRefreshOutcome[]> {
  const outcomes: BulkRefreshOutcome[] = new Array(urls.length);
  let next = 0;
  const workers = Array.from(
    { length: Math.min(BULK_REFRESH_CONCURRENCY, urls.length) },
    async () => {
      while (next < urls.length) {
        const index = next++;
        const url = urls[index];
        try {
          outcomes[index] = { ok: true, url, res: await fetchFeed(url) };
        } catch (err) {
          outcomes[index] = { ok: false, url, err };
        } finally {
          onOneDone();
        }
      }
    }
  );
  await Promise.all(workers);
  return outcomes;
}

// Helper to remove accents and lower case for bulletproof searching
function normalizeText(text?: any): string {
  if (!text) return '';
  const str = typeof text === 'string' ? text : text?._ || text?.value || text?.name || String(text);
  try {
    return str
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase();
  } catch {
    return String(str).toLowerCase();
  }
}

type SidebarTab = 'feed' | 'all-feeds' | 'favorites' | 'history' | 'presets';

// Identity of the article list currently on screen. Two lists share a key only
// when they show the same selection (tab + feed/filter + search + media filter).
// Changing the key means the user opened a different list, which should start at
// the top — except when the browser Back/Forward buttons ask us to restore a
// remembered offset.
function listViewKey(
  tab: SidebarTab,
  activeUrl: string,
  allFeedsFilter: string,
  searchTerm: string,
  mediaFilter: string
): string {
  const scope = tab === 'all-feeds' ? allFeedsFilter : tab === 'feed' ? activeUrl : tab;
  return `${tab}|${scope}|${searchTerm}|${mediaFilter}`;
}

export default function App() {
  // Theme state: dark by default
  const [theme, setTheme] = useState<'dark' | 'light'>(() => getStoredTheme());

  // Feed states
  const [inputUrl, setInputUrl] = useState<string>('');
  const [activeUrl, setActiveUrl] = useState<string>('');
  const [metadata, setMetadata] = useState<FeedMetadata | null>(null);
  const [items, setItems] = useState<FeedItem[]>([]);
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  // In-Memory Feeds Cache (all feeds visited and stored)
  const [cachedFeeds, setCachedFeeds] = useState<Record<string, CachedFeedEntry>>(() =>
    getCachedFeeds()
  );

  // User-created categories (folders) and the feed → categories assignments.
  const [categories, setCategories] = useState<FeedCategory[]>(() => {
    // Brand-new install: open on a "News" category that already holds the
    // default sample feed (The Verge). Must run before the map below is read.
    seedDefaultCategory(PRESET_FEEDS[0].url);
    return getCategories();
  });
  const [feedCategories, setFeedCategories] = useState<FeedCategoryMap>(() =>
    getFeedCategoryMap()
  );
  // Feed being followed or moved: drives the category dialog.
  const [categoryDialog, setCategoryDialog] = useState<{
    mode: 'follow' | 'move';
    feedUrl: string;
  } | null>(null);

  // Refs kept in sync so loadFeed can stay a stable callback without stale closures.
  const cachedFeedsRef = useRef<Record<string, CachedFeedEntry>>(cachedFeeds);
  const loadRequestRef = useRef<number>(0);
  // Controller for the in-flight feed fetch so the user can stop a slow load.
  const abortControllerRef = useRef<AbortController | null>(null);
  // Guards the one-shot revalidation of expired feeds on a full page load:
  // StrictMode double-invokes mount effects in dev, which would otherwise fire
  // every background revalidation twice.
  const hasRevalidatedStaleRef = useRef<boolean>(false);
  // Timestamp of the last reddit.com request: Reddit rate-limits RSS to about
  // 1 request/min, so bulk refreshes space them out (see runBulkRefresh).
  const lastRedditRequestAt = useRef<number>(0);
  useEffect(() => {
    cachedFeedsRef.current = cachedFeeds;
  }, [cachedFeeds]);

  // Selected article for detailed reader view
  const [selectedArticleId, setSelectedArticleId] = useState<string | null>(null);

  // Filter & View states
  const [searchTerm, setSearchTerm] = useState<string>('');
  const [viewMode, setViewMode] = useState<'cards' | 'compact'>('cards');
  const [mediaFilter, setMediaFilter] = useState<'all' | 'with-media'>('all');

  // ALL Feeds: filter the aggregated list down to a single feed + bulk refresh state
  const [allFeedsFilter, setAllFeedsFilter] = useState<string>('all');
  const [isRefreshingAll, setIsRefreshingAll] = useState<boolean>(false);
  // Progress of a bulk refresh (manual "Refresh all" or silent post-TTL
  // revalidation on page load): shown in the floating toast. `note` replaces
  // the label during slow phases (e.g. waiting on Reddit's rate limit).
  const [refreshProgress, setRefreshProgress] = useState<{
    done: number;
    total: number;
    note?: string;
  } | null>(null);

  // Reader font size: persisted in memory and localStorage across sessions
  const [fontSize, setFontSize] = useState<ArticleFontSize>(() => getStoredFontSize());

  const handleFontSizeChange = useCallback((newSize: ArticleFontSize) => {
    setFontSize(newSize);
    setStoredFontSize(newSize);
  }, []);

  // Feed cache duration (Settings): how long a cached feed stays fresh before a
  // background revalidation is attempted. Persisted in localStorage.
  const [cacheTtlMs, setCacheTtlMs] = useState<number>(() => getStoredCacheTtlMs());

  const handleCacheTtlChange = useCallback((ttlMs: number) => {
    setCacheTtlMs(ttlMs);
    setStoredCacheTtlMs(ttlMs);
  }, []);

  // Feed cache limit (Settings): how many feeds the cache keeps before the least
  // recently refreshed ones are dropped. Persisted in localStorage.
  const [maxFeeds, setMaxFeeds] = useState<number>(() => getStoredMaxFeeds());

  const handleMaxFeedsChange = useCallback((count: number) => {
    setMaxFeeds(count);
    setStoredMaxFeeds(count);
    // Apply the new limit at once: a lowered limit must not wait for the next
    // save to take effect, and the panel list has to reflect what was dropped.
    setCachedFeeds({ ...applyMaxFeedsLimit() });
  }, []);

  // Pagination state: show 20 at a time by default
  const [visibleCount, setVisibleCount] = useState<number>(PAGE_SIZE);

  // Persistence: Favorites & History
  const [favorites, setFavorites] = useState<FeedItem[]>(() => getSavedFavorites());
  const [history, setHistory] = useState<FeedHistoryItem[]>(() => getFeedHistory());

  // Sidebar navigation tab
  const [activeTab, setActiveTab] = useState<'feed' | 'all-feeds' | 'favorites' | 'history' | 'presets'>('feed');
  const [isMobileSidebarOpen, setIsMobileSidebarOpen] = useState<boolean>(false);

  // --- Article-list scroll memory ----------------------------------------
  // The list scrolls inside its own container, not the window. Each distinct
  // list keeps its offset so the browser Back/Forward buttons can restore where
  // the user was — like a normal web page — while opening a new feed or tab
  // starts at the top.
  const currentListViewKey = listViewKey(
    activeTab,
    activeUrl,
    allFeedsFilter,
    searchTerm,
    mediaFilter
  );
  const listScrollRef = useRef<HTMLDivElement | null>(null);
  const scrollPositionsRef = useRef<Record<string, number>>({});
  const listViewKeyRef = useRef(currentListViewKey);
  // Offset (and the list it belongs to) to apply on the next list change after a
  // Back/Forward navigation.
  const pendingScrollRestoreRef = useRef<{ key: string; top: number } | null>(null);
  // Offset to return to after closing an article opened from the list.
  const articleReturnScrollRef = useRef<number | null>(null);
  // Latest list identity, read by the popstate listener (registered once, so it
  // cannot rely on the render-scoped values).
  const viewStateRef = useRef({
    tab: activeTab,
    activeUrl,
    allFeedsFilter,
    searchTerm,
    mediaFilter,
    articleId: selectedArticleId,
    key: currentListViewKey,
  });
  useEffect(() => {
    viewStateRef.current = {
      tab: activeTab,
      activeUrl,
      allFeedsFilter,
      searchTerm,
      mediaFilter,
      articleId: selectedArticleId,
      key: currentListViewKey,
    };
  }, [
    activeTab,
    activeUrl,
    allFeedsFilter,
    searchTerm,
    mediaFilter,
    selectedArticleId,
    currentListViewKey,
  ]);

  // Remember each list's offset while the user scrolls.
  const handleListScroll = useCallback(() => {
    const el = listScrollRef.current;
    if (el) scrollPositionsRef.current[listViewKeyRef.current] = el.scrollTop;
  }, []);

  // Restore the list offset when an article opened from it is closed. Usually a
  // no-op (the list stays mounted while reading); it matters only if the browser
  // drops the offset while the container was hidden with display:none.
  useLayoutEffect(() => {
    if (selectedArticleId) return;
    const el = listScrollRef.current;
    if (!el) return;
    const remembered =
      articleReturnScrollRef.current ?? scrollPositionsRef.current[currentListViewKey] ?? null;
    if (remembered !== null) {
      el.scrollTop = remembered;
    }
    articleReturnScrollRef.current = null;
  }, [selectedArticleId]);

  // A different list (feed, tab, filter…) starts at the top — unless the browser
  // Back/Forward buttons asked us to restore a remembered offset.
  useLayoutEffect(() => {
    listViewKeyRef.current = currentListViewKey;
    const el = listScrollRef.current;
    if (!el) return;
    const pending = pendingScrollRestoreRef.current;
    pendingScrollRestoreRef.current = null;
    if (pending && pending.key === currentListViewKey) {
      el.scrollTop = pending.top;
    } else {
      el.scrollTop = 0;
    }
  }, [currentListViewKey]);

  // Modals & UI helpers
  const [isSettingsOpen, setIsSettingsOpen] = useState<boolean>(false);
  const [copiedShareLink, setCopiedShareLink] = useState<boolean>(false);

  // Transient info shown when the user tries to add a feed already in memory.
  const [notice, setNotice] = useState<{ id: number; text: string } | null>(null);

  // Auto-dismiss the duplicate-feed notice.
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), 4500);
    return () => clearTimeout(timer);
  }, [notice]);

  // Apply theme to <html>
  useEffect(() => {
    const root = document.documentElement;
    if (theme === 'dark') {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
    setStoredTheme(theme);
  }, [theme]);

  const toggleTheme = () => {
    setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'));
  };

  // Function to load a feed by URL.
  // Serves a fresh cached copy instantly (TTL configurable in Settings, 30 min
  // by default) unless forceReload is true, in which case it always fetches from
  // the source and refreshes the cache. Past the TTL the cached articles stay on
  // screen while the feed is revalidated in the background.
  const loadFeed = useCallback(
    async (urlToLoad: string, updateBrowserUrl = true, forceReload = false, updateInput = true) => {
      if (!urlToLoad || !urlToLoad.trim()) return;

      const trimmed = urlToLoad.trim();

      // A feed already in memory must never be added a second time: resolve any
      // URL spelling that maps to an existing entry (missing scheme, `www.`,
      // trailing slash, query-parameter order…) back to its stored key.
      const existingKey = findCachedFeedKey(trimmed, cachedFeedsRef.current);
      const effectiveUrl = existingKey || trimmed;

      // Cancel any previous in-flight request before starting a new one.
      abortControllerRef.current?.abort();
      abortControllerRef.current = null;

      const requestId = ++loadRequestRef.current;

      setError(null);
      // Selecting from ALL Feeds (updateInput = false) must not overwrite the URL field.
      if (updateInput) setInputUrl(effectiveUrl);
      setActiveUrl(effectiveUrl);
      setSelectedArticleId(null);

      // Update browser URL query parameter: ?rss=...
      // Loading a single feed always leaves the ALL Feeds view (?view=all).
      if (updateBrowserUrl && typeof window !== 'undefined') {
        const newUrl = new URL(window.location.href);
        newUrl.searchParams.set('rss', effectiveUrl);
        newUrl.searchParams.delete('article');
        newUrl.searchParams.delete('view');
        window.history.pushState({ rss: effectiveUrl, articleId: null }, '', newUrl.toString());
      }

      // Look up the in-memory cache (kept in a ref so this callback stays stable).
      const cachedEntry = !forceReload ? cachedFeedsRef.current[effectiveUrl] || null : null;

      // Cache hit: show the stored articles immediately (no loading flash / no network).
      if (cachedEntry) {
        setMetadata(cachedEntry.metadata);
        setItems(cachedEntry.items);

        if (cachedEntry.metadata?.title) {
          const updatedHistory = addToFeedHistory(trimmed, cachedEntry.metadata.title);
          setHistory(updatedHistory);
          document.title = `${cachedEntry.metadata.title} - RSS Viewer`;
        }

        // Still fresh: serve the cache, no network request.
        if (isCacheEntryFresh(cachedEntry)) {
          setIsLoading(false);
          return;
        }
        // Stale: keep showing the cached articles while refreshing in the background.
      } else {
        setIsLoading(true);
      }

      const controller = new AbortController();
      abortControllerRef.current = controller;

      try {
        // Stamp Reddit requests so a bulk refresh started right after a
        // manual load still respects the ~1 req/min spacing.
        if (isRedditFeedUrl(effectiveUrl)) lastRedditRequestAt.current = Date.now();
        const result: FeedResponse = await fetchFeed(effectiveUrl, controller.signal);

        // Ignore responses from an outdated navigation.
        if (requestId !== loadRequestRef.current) return;

        setMetadata(result.metadata);
        setItems(result.items);

        // Save to persistent feeds cache (reusing the existing key when present,
        // so an equivalent URL can never create a duplicate entry).
        const updatedCache = saveFeedToCache(effectiveUrl, result.metadata, result.items);
        setCachedFeeds({ ...updatedCache });
        if (consumeCachePersistFailed()) {
          setNotice({
            id: Date.now(),
            text: 'Local storage is full: all feeds are kept for this session, but newest changes may not survive a reload. Delete unused feeds to free space.',
          });
        }

        // Save to history
        if (result.metadata?.title) {
          const updatedHistory = addToFeedHistory(effectiveUrl, result.metadata.title);
          setHistory(updatedHistory);
          document.title = `${result.metadata.title} - RSS Viewer`;
        }
      } catch (err: any) {
        // Ignore errors from an outdated navigation or a user-triggered stop.
        if (requestId !== loadRequestRef.current) return;
        if (isAbortError(err)) return;

        console.error('Error in loadFeed:', err);
        // If we already have a (stale) cached copy, keep it instead of wiping the view.
        if (!cachedEntry) {
          setError(
            err.message ||
              'Unable to load this RSS feed. Please verify the URL is valid and reachable.'
          );
          setMetadata(null);
          setItems([]);
        }
      } finally {
        if (requestId === loadRequestRef.current) {
          setIsLoading(false);
          if (abortControllerRef.current === controller) {
            abortControllerRef.current = null;
          }
        }
      }
    },
    []
  );

  // Stop a feed that is taking too long to load.
  const handleStopLoading = useCallback(() => {
    abortControllerRef.current?.abort();
    abortControllerRef.current = null;
    // Invalidate the in-flight request so its callbacks don't touch the state.
    loadRequestRef.current++;
    setIsLoading(false);
  }, []);

  // Load a specific feed (URL input, loaded feeds, history, samples) and always
  // return to the single "Feed" view so the freshly loaded feed is displayed,
  // even if the user was browsing ALL Feeds, Favorites, History, etc.
  // Selections coming from the panel (updateInput = false) clear the URL
  // input instead of prefilling it — the header already shows where we are.
  const handleSelectFeed = useCallback(
    (url: string, updateInput = true) => {
      setActiveTab('feed');
      setSelectedArticleId(null);
      if (!updateInput) setInputUrl('');
      loadFeed(url, true, false, updateInput);
    },
    [loadFeed]
  );

  // Switch tabs and keep the browser URL in sync so a reload preserves the
  // view: entering ALL Feeds bookmarks a clean ?view=all (?rss= is dropped —
  // the underlying feed is resolved from history/cache on reload), leaving
  // it drops ?view=all again. The URL input follows the same logic: cleared
  // when entering ALL Feeds, and never auto-refilled on tab switches — a
  // panel selection clears it too (see handleSelectFeed), so the field is
  // always free for pasting a new feed. The header already shows where we are.
  // replaceState is used so tab switches don't pollute the Back history.
  const handleTabChange = useCallback(
    (tab: 'feed' | 'all-feeds' | 'favorites' | 'history' | 'presets') => {
      setActiveTab(tab);
      if (tab === 'all-feeds') {
        setAllFeedsFilter('all');
        setInputUrl('');
      }
      setSelectedArticleId(null);
      if (typeof window === 'undefined') return;
      const newUrl = new URL(window.location.href);
      if (tab === 'all-feeds') {
        // ALL Feeds gets a clean bookmarkable URL: the underlying single
        // feed is resolved from history/cache on reload, so ?rss= is dropped.
        newUrl.searchParams.delete('rss');
        newUrl.searchParams.delete('RSS');
        newUrl.searchParams.delete('url');
        newUrl.searchParams.delete('feed');
        newUrl.searchParams.delete('article');
        newUrl.searchParams.set('view', 'all');
      } else {
        newUrl.searchParams.delete('view');
      }
      window.history.replaceState(
        { rss: newUrl.searchParams.get('rss'), articleId: null },
        '',
        newUrl.toString()
      );
    },
    []
  );

  // Add a feed from the URL input. A feed already held in memory is never added
  // again: instead we surface a notice and open the existing copy.
  const handleSubmitNewFeed = useCallback(
    (url: string) => {
      const trimmed = url.trim();
      if (!trimmed) return;

      const existingKey = findCachedFeedKey(trimmed, cachedFeedsRef.current);
      if (existingKey) {
        setNotice({
          id: Date.now(),
          text: 'This feed is already in memory — opening the saved copy instead of adding it again.',
        });
        handleSelectFeed(existingKey);
        return;
      }

      setNotice(null);
      handleSelectFeed(trimmed);
    },
    [handleSelectFeed]
  );

  // Import / Export (Settings): download RSS-Viewer.json or import a backup
  // into the live state and localStorage (merge or full replace).
  const handleExportBackup = useCallback(() => {
    downloadBackupJson();
  }, []);

  const handleImportBackup = useCallback(
    (jsonText: string, mode: 'merge' | 'replace'): BackupImportSummary => {
      const result = importBackupJson(jsonText, mode);
      setCachedFeeds(result.feeds);
      setCategories(result.categories);
      setFeedCategories(result.feedCategories);
      setFavorites(result.favorites);
      setHistory(result.history);
      setTheme(result.settings.theme);
      setFontSize(result.settings.fontSize);
      setCacheTtlMs(result.settings.cacheTtlMs);
      setMaxFeeds(result.settings.maxFeeds);
      // Show the restored feeds on TODAY so the result is immediately visible.
      handleTabChange('all-feeds');
      return result.summary;
    },
    [handleTabChange]
  );

  // Open a category: the aggregated articles of every feed followed into it.
  const handleSelectCategory = useCallback(
    (categoryId: string) => {
      handleTabChange('all-feeds');
      setAllFeedsFilter(`${CATEGORY_FILTER_PREFIX}${categoryId}`);
    },
    [handleTabChange]
  );

  // Create a category from the side panel's "New category" field.
  const handleCreateCategory = useCallback((name: string) => {
    setCategories(ensureCategory(name).categories);
  }, []);

  // Apply the category dialog: save the checked categories and create every new
  // name in the same step — the typed one and the feed's suggested categories
  // the user checked.
  const handleSaveFeedCategories = useCallback(
    (feedUrl: string, categoryIds: string[], newCategoryNames?: string[]) => {
      let nextIds = categoryIds;
      let updatedCategories: FeedCategory[] | null = null;
      for (const name of newCategoryNames ?? []) {
        const result = ensureCategory(name);
        updatedCategories = result.categories;
        if (result.category) nextIds = [...nextIds, result.category.id];
      }
      if (updatedCategories) setCategories(updatedCategories);
      setFeedCategories(setFeedCategoryIds(feedUrl, Array.from(new Set(nextIds))));
    },
    []
  );

  // Categories published by the feed itself (`<category term="…">` in the RSS/
  // Atom it serves), collected from its cached articles and offered as
  // suggestions in the Follow / Move dialog.
  const categoryDialogSuggestions = useMemo(() => {
    const feedUrl = categoryDialog?.feedUrl;
    if (!feedUrl) return [];
    const terms: string[] = [];
    for (const item of cachedFeeds[feedUrl]?.items ?? []) {
      for (const term of item.categories ?? []) {
        const trimmed = term.trim();
        if (trimmed) terms.push(trimmed);
      }
    }
    return terms;
  }, [categoryDialog, cachedFeeds]);

  // All items currently cached in memory, merged and sorted by date (newest first)
  const allCachedItems = useMemo(() => {
    return getAllCachedItemsSorted(cachedFeeds);
  }, [cachedFeeds]);

  // Feed currently displayed, resolved to its cache key (any URL spelling).
  const activeCacheKey = useMemo(
    () => (activeUrl ? findCachedFeedKey(activeUrl, cachedFeeds) : null),
    [activeUrl, cachedFeeds]
  );

  // Category currently displayed in the aggregated view (null = TODAY).
  const activeCategoryId =
    activeTab === 'all-feeds' && allFeedsFilter.startsWith(CATEGORY_FILTER_PREFIX)
      ? allFeedsFilter.slice(CATEGORY_FILTER_PREFIX.length)
      : null;
  const activeCategory = activeCategoryId
    ? categories.find((category) => category.id === activeCategoryId) ?? null
    : null;
  const activeFeedCategoryIds = activeCacheKey
    ? feedCategories[normalizeFeedUrl(activeCacheKey)] ?? []
    : [];
  const activeFeedCategoryNames = activeFeedCategoryIds
    .map((id) => categories.find((category) => category.id === id)?.name)
    .filter((name): name is string => Boolean(name));

  // Cache keys of the feeds followed into the displayed category (null outside categories).
  const activeCategoryFeedUrls = useMemo(() => {
    if (!activeCategoryId) return null;
    return Object.keys(cachedFeeds).filter((key) =>
      (feedCategories[normalizeFeedUrl(key)] ?? []).includes(activeCategoryId)
    );
  }, [cachedFeeds, feedCategories, activeCategoryId]);

  // Rename a category from the side panel's edit button.
  const handleRenameCategory = useCallback((categoryId: string, name: string) => {
    setCategories(renameCategory(categoryId, name));
  }, []);

  // Delete a category only: its feeds stay in memory and simply lose this
  // category, falling back to Uncategorized if it was their only one.
  const handleDeleteCategory = useCallback(
    (categoryId: string) => {
      const result = deleteCategory(categoryId);
      setCategories(result.categories);
      setFeedCategories(result.feedCategories);
      // If the deleted category was open, land back on TODAY instead of a
      // now-category-less filtered view.
      if (activeCategoryId === categoryId) {
        handleTabChange('all-feeds');
      }
    },
    [activeCategoryId, handleTabChange]
  );

  // Reset pagination to 20 whenever activeTab, search, mediaFilter, feed filter or activeUrl changes
  useEffect(() => {
    setVisibleCount(PAGE_SIZE);
  }, [activeTab, searchTerm, mediaFilter, allFeedsFilter, activeUrl]);

  // If the feed selected in the TODAY filter is removed, fall back to "all".
  // A category filter is not a cache key, so it is left alone here.
  useEffect(() => {
    if (
      allFeedsFilter !== 'all' &&
      !allFeedsFilter.startsWith(CATEGORY_FILTER_PREFIX) &&
      !cachedFeeds[allFeedsFilter]
    ) {
      setAllFeedsFilter('all');
    }
  }, [cachedFeeds, allFeedsFilter]);

  // The per-feed filter is meant to be a temporary view: reset it as soon as the
  // user leaves ALL Feeds, so re-entering always shows every feed again. This
  // prevents the "stuck on a single feed" trap.
  useEffect(() => {
    if (activeTab !== 'all-feeds') {
      setAllFeedsFilter('all');
    }
  }, [activeTab]);

  // Preload several sample feeds into memory
  const handlePreloadSamples = useCallback(async () => {
    setIsLoading(true);
    const sampleList = PRESET_FEEDS.slice(0, 4);
    for (const sample of sampleList) {
      try {
        const res = await fetchFeed(sample.url);
        saveFeedToCache(sample.url, res.metadata, res.items);
      } catch (e) {
        console.warn('Preload sample error:', e);
      }
    }
    setCachedFeeds(getCachedFeeds());
    setIsLoading(false);
  }, []);

  const handleClearCache = useCallback(() => {
    clearFeedsCache();
    setCachedFeeds({});
  }, []);

  // Short, readable names of failed feeds for the refresh summary notice.
  const formatFailedFeedNames = useCallback((failedUrls: string[]): string => {
    const names = failedUrls.map(
      (u) => cachedFeedsRef.current[u]?.metadata?.title || u
    );
    const short = names.map((n) => (n.length > 40 ? `${n.slice(0, 37)}…` : n));
    const shown = short.slice(0, 2).join(', ');
    return short.length > 2 ? `${shown} (+${short.length - 2} more)` : shown;
  }, []);

  // Shared core of Refresh-all and background revalidation: fast feeds first
  // (UI updates without waiting), then reddit.com feeds trickle in with the
  // ~1 req/min spacing Reddit enforces. The display is refreshed after each
  // stage so nothing ever blocks on Reddit.
  const runBulkRefresh = useCallback(
    async (urls: string[]): Promise<{ updated: number; unsaved: number; failedUrls: string[] }> => {
      const redditUrls = urls.filter(isRedditFeedUrl);
      const otherUrls = urls.filter((u) => !isRedditFeedUrl(u));
      setRefreshProgress({ done: 0, total: urls.length });
      const bump = () =>
        setRefreshProgress((prev) =>
          prev ? { ...prev, done: Math.min(prev.done + 1, prev.total) } : prev
        );

      let updated = 0;
      let unsaved = 0;
      const failedUrls: string[] = [];
      const apply = (outcome: BulkRefreshOutcome) => {
        if (outcome.ok) {
          saveFeedToCache(outcome.url, outcome.res.metadata, outcome.res.items);
          // Consume the persist flag per feed so the reported count reflects what
          // actually reached local storage: an in-memory refresh that failed to
          // persist is gone at the next reload and must not read as a success.
          if (consumeCachePersistFailed()) unsaved += 1;
          updated += 1;
        } else {
          failedUrls.push(outcome.url);
          console.warn('Bulk refresh: one feed failed', outcome.err);
        }
      };

      // 1. Fast batch: every non-Reddit feed, up to 4 in parallel.
      (await refreshUrlsBatched(otherUrls, bump)).forEach(apply);
      if (updated > 0) setCachedFeeds({ ...getCachedFeeds() });

      // 2. Reddit trickle: spaced out, cache updated as each one lands.
      if (redditUrls.length > 0) {
        setRefreshProgress((prev) =>
          prev ? { ...prev, note: 'Waiting on Reddit rate-limit…' } : prev
        );
        for (const url of redditUrls) {
          const elapsed = Date.now() - lastRedditRequestAt.current;
          if (elapsed < REDDIT_MIN_GAP_MS) await delay(REDDIT_MIN_GAP_MS - elapsed);
          lastRedditRequestAt.current = Date.now();
          let outcome: BulkRefreshOutcome;
          try {
            outcome = { ok: true, url, res: await fetchFeed(url) };
          } catch (err) {
            outcome = { ok: false, url, err };
          }
          apply(outcome);
          bump();
          if (outcome.ok) setCachedFeeds({ ...getCachedFeeds() });
        }
      }

      return { updated, unsaved, failedUrls };
    },
    []
  );

  // Re-fetch feeds from their source and refresh the cache. `onlyUrls` scopes
  // the refresh (category view); omitted = every feed currently in memory.
  const handleRefreshAllFeeds = useCallback(async (onlyUrls?: string[]) => {
    const urls = onlyUrls ?? Object.keys(cachedFeedsRef.current);
    if (urls.length === 0 || isRefreshingAll) return;

    setIsRefreshingAll(true);
    try {
      const { updated, unsaved, failedUrls } = await runBulkRefresh(urls);

      const refreshed = getCachedFeeds();
      setCachedFeeds(refreshed);

      // Keep the currently open feed in sync if it was part of the refresh.
      const activeEntry = activeUrl ? refreshed[activeUrl] : null;
      if (activeEntry) {
        setMetadata(activeEntry.metadata);
        setItems(activeEntry.items);
      }

      setNotice({
        id: Date.now(),
        text: unsaved > 0
          ? `Refresh finished: ${updated} refreshed, ${unsaved} not saved. Local storage is full — delete unused feeds to persist changes.`
          : failedUrls.length === 0
          ? `${onlyUrls ? 'Feeds' : 'All feeds'} refreshed: ${updated} feed(s) updated.`
          : `Refresh finished: ${updated} updated, ${failedUrls.length} failed (${formatFailedFeedNames(failedUrls)}).`,
      });
    } finally {
      setIsRefreshingAll(false);
      setRefreshProgress(null);
    }
  }, [activeUrl, isRefreshingAll, formatFailedFeedNames, runBulkRefresh]);

  // Background revalidation used on a full page load: refresh every in-memory
  // feed whose cache has expired, while leaving feeds that are still fresh
  // untouched (no forced reload of everything). `excludeUrl` is the feed the
  // page is opening — loadFeed already handles it, so we skip it here.
  // It shares `isRefreshingAll` / `refreshProgress` with the manual refresh so
  // the Refresh button spins and the toast shows what is happening.
  const revalidateStaleFeeds = useCallback(async (excludeUrl?: string) => {
    const cache = cachedFeedsRef.current;
    const staleUrls = Object.keys(cache).filter(
      (url) => url !== excludeUrl && !isCacheEntryFresh(cache[url])
    );
    if (staleUrls.length === 0) return;

    setIsRefreshingAll(true);
    try {
      const { updated, unsaved, failedUrls } = await runBulkRefresh(staleUrls);

      if (updated > 0) setCachedFeeds({ ...getCachedFeeds() });
      setNotice({
        id: Date.now(),
        text: unsaved > 0
          ? `Background refresh finished: ${updated} refreshed, ${unsaved} not saved. Local storage is full — delete unused feeds to persist changes.`
          : failedUrls.length === 0
          ? `Background refresh complete: ${updated} feed(s) updated.`
          : `Background refresh finished: ${updated} updated, ${failedUrls.length} failed (${formatFailedFeedNames(failedUrls)}).`,
      });
    } finally {
      setIsRefreshingAll(false);
      setRefreshProgress(null);
    }
  }, [formatFailedFeedNames, runBulkRefresh]);

  // Remove a single feed from the in-memory/localStorage cache (and its history entry)
  const handleRemoveFeedFromCache = useCallback(
    (url: string) => {
      const updatedCache = removeFeedFromCache(url);
      setCachedFeeds({ ...updatedCache });
      // Drop the feed's category assignments too, so no orphan mapping lingers.
      setFeedCategories(setFeedCategoryIds(url, []));

      const updatedHistory = removeFromHistory(url);
      setHistory(updatedHistory);

      // If the removed feed is currently displayed, clear the active view too.
      if (activeUrl === url || inputUrl === url) {
        setMetadata(null);
        setItems([]);
        setError(null);
      }
    },
    [activeUrl, inputUrl]
  );

  // Filtered items with accent-insensitive search across all text fields
  const displayedItems = useMemo(() => {
    let list =
      activeTab === 'favorites'
        ? favorites
        : activeTab === 'all-feeds'
        ? allCachedItems
        : items;

  // TODAY / category view: optionally narrow the aggregated list to a single
  // feed, or to the feeds followed into the displayed category.
  if (activeTab === 'all-feeds' && activeCategoryId) {
    const memberKeys = new Set((activeCategoryFeedUrls ?? []).map(normalizeFeedUrl));
    list = list.filter((item) => memberKeys.has(normalizeFeedUrl(item.feedUrl || '')));
  } else if (activeTab === 'all-feeds' && allFeedsFilter !== 'all') {
    list = list.filter((item) => (item.feedUrl || '') === allFeedsFilter);
  }

    if (searchTerm.trim()) {
      const normalizedQuery = normalizeText(searchTerm.trim());
      list = list.filter((item) => {
        const titleNorm = normalizeText(item.title);
        const snippetNorm = normalizeText(item.contentSnippet);
        const descNorm = normalizeText(item.description);
        const contentNorm = normalizeText(item.content);
        const creatorNorm = normalizeText(item.creator);
        const authorNorm = normalizeText(item.author);
        const feedTitleNorm = normalizeText(item.feedTitle);
        const categoriesNorm = item.categories?.map(normalizeText).join(' ') || '';

        return (
          titleNorm.includes(normalizedQuery) ||
          snippetNorm.includes(normalizedQuery) ||
          descNorm.includes(normalizedQuery) ||
          contentNorm.includes(normalizedQuery) ||
          creatorNorm.includes(normalizedQuery) ||
          authorNorm.includes(normalizedQuery) ||
          feedTitleNorm.includes(normalizedQuery) ||
          categoriesNorm.includes(normalizedQuery)
        );
      });
    }

    if (mediaFilter === 'with-media') {
      list = list.filter((item) => Boolean(item.imageUrl || item.videoUrl || item.audioUrl));
    }

    // Collapse duplicate articles sharing the same link (the same story can come
    // from both a publisher feed and an aggregator with a different item id), so
    // one article never shows up twice in a list.
    return dedupeItemsByLink(list);
  }, [
    activeTab,
    favorites,
    allCachedItems,
    items,
    searchTerm,
    mediaFilter,
    allFeedsFilter,
    activeCategoryId,
    activeCategoryFeedUrls,
  ]);

  // 20-at-a-time paginated list of items for the grid/cards view
  const paginatedItems = useMemo(() => {
    return displayedItems.slice(0, visibleCount);
  }, [displayedItems, visibleCount]);

  // Find currently selected article
  const selectedArticle = useMemo(() => {
    if (!selectedArticleId) return null;
    return displayedItems.find((item) => item.id === selectedArticleId) || null;
  }, [selectedArticleId, displayedItems]);

  // Favicon of the feed the open article comes from: prefer the favicon stored
  // in the feed cache, fall back to deriving it from the feed URL.
  const selectedArticleFaviconUrl = useMemo(() => {
    if (!selectedArticle) return null;
    const feedUrl = selectedArticle.feedUrl || '';
    const key = findCachedFeedKey(feedUrl, cachedFeeds);
    return (key ? cachedFeeds[key]?.faviconUrl : null) || getGoogleFaviconUrl(feedUrl);
  }, [selectedArticle, cachedFeeds]);

  // Categories of the feed the open article comes from, shown as clickable
  // chips at the far left of the reader header.
  const selectedArticleFeedCategories = useMemo(() => {
    if (!selectedArticle) return [];
    const feedUrl = selectedArticle.feedUrl || '';
    const key = findCachedFeedKey(feedUrl, cachedFeeds) || feedUrl;
    const ids = feedCategories[normalizeFeedUrl(key)] ?? [];
    return ids
      .map((id) => categories.find((category) => category.id === id))
      .filter((category): category is FeedCategory => Boolean(category))
      .map((category) => ({ id: category.id, name: category.name }));
  }, [selectedArticle, cachedFeeds, feedCategories, categories]);

  const currentArticleIndex = useMemo(() => {
    if (!selectedArticleId) return -1;
    return displayedItems.findIndex((item) => item.id === selectedArticleId);
  }, [selectedArticleId, displayedItems]);

  // Open article in detail view
  const handleSelectArticle = useCallback(
    (item: FeedItem) => {
      // Remember where the list was so closing the article returns there. Only
      // capture once: Next/Prev call this again while the list is hidden, where
      // the container reports no offset.
      if (articleReturnScrollRef.current === null) {
        articleReturnScrollRef.current = listScrollRef.current?.scrollTop ?? null;
      }
      setSelectedArticleId(item.id);
      if (typeof window !== 'undefined') {
        const newUrl = new URL(window.location.href);
        newUrl.searchParams.set('article', item.id);
        window.history.pushState(
          { rss: activeUrl || inputUrl, articleId: item.id },
          '',
          newUrl.toString()
        );
      }
      document.title = `${item.title} - RSS Viewer`;
    },
    [activeUrl, inputUrl]
  );

  // Close article view / back to list
  const handleBackToList = useCallback(() => {
    setSelectedArticleId(null);
    if (typeof window !== 'undefined') {
      const newUrl = new URL(window.location.href);
      newUrl.searchParams.delete('article');
      window.history.pushState(
        { rss: activeUrl || inputUrl, articleId: null },
        '',
        newUrl.toString()
      );
    }
    if (metadata?.title) {
      document.title = `${metadata.title} - RSS Viewer`;
    } else {
      document.title = 'RSS Viewer';
    }
  }, [metadata, activeUrl, inputUrl]);

  // Clicking a tag in the reader searches that tag across ALL Feeds.
  const handleTagSearch = useCallback(
    (tag: string) => {
      const label = tag.trim();
      if (!label) return;
      setSearchTerm(label);
      handleTabChange('all-feeds');
    },
    [handleTabChange]
  );

  // Next & Previous Navigation
  const handleNextArticle = useCallback(() => {
    if (currentArticleIndex >= 0 && currentArticleIndex < displayedItems.length - 1) {
      handleSelectArticle(displayedItems[currentArticleIndex + 1]);
    }
  }, [currentArticleIndex, displayedItems, handleSelectArticle]);

  const handlePrevArticle = useCallback(() => {
    if (currentArticleIndex > 0) {
      handleSelectArticle(displayedItems[currentArticleIndex - 1]);
    }
  }, [currentArticleIndex, displayedItems, handleSelectArticle]);

  // Inspect URL parameters on mount (?rss=... or ?url=... & ?article=... & ?view=all)
  useEffect(() => {
    if (typeof window === 'undefined') return;

    const searchParams = new URLSearchParams(window.location.search);
    const rssParam =
      searchParams.get('rss') ||
      searchParams.get('RSS') ||
      searchParams.get('url') ||
      searchParams.get('feed');

    const articleParam = searchParams.get('article');
    const viewParam = searchParams.get('view');

    let initialUrl = '';
    // True when there is no feed to restore: the reader then opens on TODAY.
    let isFirstRun = false;

    if (rssParam && rssParam.trim()) {
      const url = rssParam.trim();
      setInputUrl(url);
      loadFeed(url, false).then(() => {
        if (articleParam) {
          setSelectedArticleId(articleParam);
        }
      });
      initialUrl = url;
    } else {
      // No URL parameter: reopen the last visited feed still present in
      // cache (history first, then the most recently updated entry), so a
      // reload resumes where the user left off. Fresh install (empty cache)
      // falls back to the default sample feed. The browser URL is rewritten
      // with ?rss= so the opened feed stays shareable — except on ?view=all,
      // where the URL is left untouched to preserve the ALL Feeds tab.
      const cacheNow = getCachedFeeds();
      const history = getFeedHistory();
      let restoreUrl: string | null = null;
      for (const h of history) {
        const key = findCachedFeedKey(h.url, cacheNow);
        if (key) {
          restoreUrl = key;
          break;
        }
      }
      if (!restoreUrl) {
        const entries = Object.values(cacheNow);
        if (entries.length > 0) {
          entries.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
          restoreUrl = entries[0].url;
        }
      }
      const targetUrl = restoreUrl || PRESET_FEEDS[0].url; // The Verge
      // Nothing to restore = first run (or a fully cleared cache): the reader
      // opens on TODAY, the aggregated view, instead of the single sample feed
      // (see handleTabChange below). The feed is loaded without rewriting the
      // URL and still feeds the TODAY list through the cache.
      isFirstRun = !restoreUrl;
      if (!isFirstRun) setInputUrl(targetUrl);
      // When reloading on ?view=all (or on first run, which lands on TODAY),
      // keep the URL untouched so the TODAY tab survives the refresh; otherwise
      // rewrite it with ?rss=.
      loadFeed(targetUrl, viewParam !== 'all' && !isFirstRun);
      initialUrl = targetUrl;
    }

    // Full page load: revalidate the other in-memory feeds whose cache expired.
    // Run once per page load (StrictMode double-invokes this effect in dev).
    if (!hasRevalidatedStaleRef.current) {
      hasRevalidatedStaleRef.current = true;
      revalidateStaleFeeds(initialUrl);
    }

    // ?view=all bookmarks the TODAY tab: restore it after a reload. A fresh
    // install also opens on TODAY (handleTabChange bookmarks the view in the
    // URL), so the seeded sample feed shows up aggregated rather than opened
    // as its own feed.
    if (isFirstRun) {
      handleTabChange('all-feeds');
    } else if (viewParam === 'all') {
      setActiveTab('all-feeds');
      setAllFeedsFilter('all');
    }

    // Listen to browser forward/back buttons
    const handlePopState = () => {
      const params = new URLSearchParams(window.location.search);
      const urlFromPop = params.get('rss') || params.get('url') || params.get('feed');
      const articleFromPop = params.get('article');
      const viewFromPop = params.get('view');

      // Like a web page, returning to a list restores the offset the user left
      // it at. Compute the destination list before the state updates, then let
      // the list-change layout effect apply the remembered offset.
      const vs = viewStateRef.current;
      const targetTab: SidebarTab =
        viewFromPop === 'all' ? 'all-feeds' : vs.tab === 'all-feeds' ? 'feed' : vs.tab;
      const targetKey = listViewKey(
        targetTab,
        urlFromPop || vs.activeUrl,
        'all',
        vs.searchTerm,
        vs.mediaFilter
      );
      if (targetKey !== vs.key) {
        pendingScrollRestoreRef.current = {
          key: targetKey,
          top: scrollPositionsRef.current[targetKey] ?? 0,
        };
      }

      if (urlFromPop && urlFromPop !== vs.activeUrl) {
        loadFeed(urlFromPop, false);
      }

      // Opening an article from the list (Forward, or a shared ?article= URL):
      // remember the current offset before the reader hides the list.
      if (articleFromPop && !vs.articleId && articleReturnScrollRef.current === null) {
        articleReturnScrollRef.current = listScrollRef.current?.scrollTop ?? null;
      }

      setSelectedArticleId(articleFromPop || null);
      // Keep the tab in sync with ?view=all without yanking the user out of
      // tabs that have no URL representation (favorites/history/presets).
      setActiveTab((prev) =>
        viewFromPop === 'all' ? 'all-feeds' : prev === 'all-feeds' ? 'feed' : prev
      );
    };

    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, [loadFeed, revalidateStaleFeeds, handleTabChange]);

  // Handle Favorites toggle. Stable identity matters: FeedItemCard is memoized
  // and receives this handler, so a new function per render would defeat it.
  const handleToggleFavorite = useCallback((item: FeedItem) => {
    const updated = saveFavorite(item);
    setFavorites(updated);
  }, []);

  const handleRemoveHistory = (url: string) => {
    const updated = removeFromHistory(url);
    setHistory(updated);
  };

  const handleShareCurrentRssUrl = () => {
    if (typeof window === 'undefined') return;
    const shareableUrl = `${window.location.origin}/?rss=${encodeURIComponent(activeUrl || inputUrl)}`;
    navigator.clipboard.writeText(shareableUrl);
    setCopiedShareLink(true);
    setTimeout(() => setCopiedShareLink(false), 2000);
  };

  return (
    <div className="flex h-screen w-full overflow-hidden bg-zinc-100 dark:bg-zinc-950 text-zinc-900 dark:text-zinc-100 font-sans">
      {/* SIDEBAR (Desktop & Mobile Drawer) */}
      <Sidebar
        currentUrl={inputUrl}
        onUrlChange={setInputUrl}
        onSubmitUrl={handleSubmitNewFeed}
        isLoading={isLoading}
        metadata={metadata}
        favorites={favorites}
        history={history}
        onSelectFeed={handleSelectFeed}
        onRemoveHistory={handleRemoveHistory}
        activeTab={activeTab}
        setActiveTab={handleTabChange}
        theme={theme}
        onToggleTheme={toggleTheme}
        onRefresh={() => loadFeed(activeUrl || inputUrl, false, true)}
        onStop={handleStopLoading}
        searchTerm={searchTerm}
        onSearchChange={(val) => {
          setSearchTerm(val);
          if (selectedArticleId) setSelectedArticleId(null);
        }}
        onOpenSettings={() => setIsSettingsOpen(true)}
        cachedFeeds={cachedFeeds}
        onClearCache={handleClearCache}
        onRemoveFeed={handleRemoveFeedFromCache}
        onPreloadSamples={handlePreloadSamples}
        categories={categories}
        feedCategories={feedCategories}
        activeCategoryId={activeCategoryId}
        onSelectCategory={handleSelectCategory}
        onCreateCategory={handleCreateCategory}
        onRenameCategory={handleRenameCategory}
        onDeleteCategory={handleDeleteCategory}
        className="hidden md:flex"
      />

      {/* Mobile Drawer Overlay */}
      {isMobileSidebarOpen && (
        <div className="fixed inset-0 z-40 md:hidden flex">
          <div
            className="fixed inset-0 bg-black/60 backdrop-blur-xs"
            onClick={() => setIsMobileSidebarOpen(false)}
          />
          <Sidebar
            currentUrl={inputUrl}
            onUrlChange={setInputUrl}
            onSubmitUrl={handleSubmitNewFeed}
            isLoading={isLoading}
            metadata={metadata}
            favorites={favorites}
            history={history}
            onSelectFeed={handleSelectFeed}
            onRemoveHistory={handleRemoveHistory}
            activeTab={activeTab}
            setActiveTab={handleTabChange}
            theme={theme}
            onToggleTheme={toggleTheme}
            onRefresh={() => loadFeed(activeUrl || inputUrl, false, true)}
            onStop={handleStopLoading}
            searchTerm={searchTerm}
            onSearchChange={(val) => {
              setSearchTerm(val);
              if (selectedArticleId) setSelectedArticleId(null);
            }}
            onOpenSettings={() => setIsSettingsOpen(true)}
            cachedFeeds={cachedFeeds}
            onClearCache={handleClearCache}
            onRemoveFeed={handleRemoveFeedFromCache}
            onPreloadSamples={handlePreloadSamples}
            categories={categories}
            feedCategories={feedCategories}
            activeCategoryId={activeCategoryId}
            onSelectCategory={handleSelectCategory}
            onCreateCategory={handleCreateCategory}
            onRenameCategory={handleRenameCategory}
            onDeleteCategory={handleDeleteCategory}
            className="relative z-50 w-72 h-full"
            onCloseMobile={() => setIsMobileSidebarOpen(false)}
          />
        </div>
      )}

      {/* MAIN CONTENT AREA */}
      <main className="relative flex-1 flex flex-col h-full min-w-0 overflow-hidden bg-zinc-50 dark:bg-zinc-950">
        {/* Article reader overlays the list. The list stays mounted underneath
            (hidden) so its images stay decoded and going back is instant with
            zero re-layout: no remount, no image re-probing, scroll preserved. */}
        {selectedArticle && (
          <ErrorBoundary
            fallbackTitle="Unable to display this article"
            onReset={handleBackToList}
          >
            <ArticleReaderView
              article={selectedArticle}
              onBack={handleBackToList}
              onNext={handleNextArticle}
              onPrev={handlePrevArticle}
              hasNext={currentArticleIndex < displayedItems.length - 1}
              hasPrev={currentArticleIndex > 0}
              faviconUrl={selectedArticleFaviconUrl}
              feedCategories={selectedArticleFeedCategories}
              onSelectCategory={handleSelectCategory}
              nextTitle={
                currentArticleIndex < displayedItems.length - 1
                  ? displayedItems[currentArticleIndex + 1]?.title
                  : undefined
              }
              prevTitle={
                currentArticleIndex > 0 ? displayedItems[currentArticleIndex - 1]?.title : undefined
              }
              isFavorite={isItemFavorite(selectedArticle, favorites)}
              onToggleFavorite={handleToggleFavorite}
              currentIndex={currentArticleIndex}
              totalCount={displayedItems.length}
              fontSize={fontSize}
              onFontSizeChange={handleFontSizeChange}
              onTagSearch={handleTagSearch}
            />
          </ErrorBoundary>
        )}
        <div className={selectedArticle ? 'hidden' : 'contents'}>
          {/* FEED LIST VIEW (kept mounted, hidden while reading) */}
            {/* Top Navigation Bar */}
            <header
              id="main-header"
              className="h-16 flex-shrink-0 border-b border-zinc-200 dark:border-zinc-800/80 px-4 sm:px-6 flex items-center justify-between gap-3 bg-white/80 dark:bg-zinc-900/60 backdrop-blur-md sticky top-0 z-20"
            >
              <div className="flex items-center gap-3 min-w-0 flex-1">
                <button
                  type="button"
                  onClick={() => setIsMobileSidebarOpen(true)}
                  className="md:hidden p-2 rounded-lg text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800"
                  title="Open feed menu"
                >
                  <Menu className="w-5 h-5" />
                </button>

                <div className="min-w-0 max-w-xs sm:max-w-sm lg:max-w-md">
                  <div className="flex items-center gap-2">
                    {activeTab === 'feed' && activeUrl && (
                      <FeedFavicon
                        faviconUrl={
                          (activeCacheKey ? cachedFeeds[activeCacheKey]?.faviconUrl : null) ?? null
                        }
                        className="w-4 h-4 sm:w-5 sm:h-5"
                      />
                    )}
                    {activeTab === 'all-feeds' &&
                      (activeCategory ? (
                        <Folder className="w-4 h-4 sm:w-5 sm:h-5 flex-shrink-0 text-amber-500" />
                      ) : (
                        <Rss className="w-4 h-4 sm:w-5 sm:h-5 flex-shrink-0 text-zinc-700 dark:text-white" />
                      ))}
                    <h1 className="text-base sm:text-lg font-bold text-zinc-900 dark:text-zinc-100 truncate">
                      {activeTab === 'favorites'
                        ? 'Bookmarked Articles'
                        : activeTab === 'all-feeds'
                        ? activeCategory?.name ?? 'TODAY'
                        : metadata?.title || 'RSS Feed Reader'}
                    </h1>
                    {activeTab === 'feed' && metadata?.itemCount !== undefined && (
                      <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-zinc-100 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-400 hidden sm:inline-block flex-shrink-0">
                        {displayedItems.length}
                        {searchTerm ? ` / ${items.length}` : ''} articles
                      </span>
                    )}
                    {activeTab === 'all-feeds' && (
                      <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-amber-500/20 text-amber-600 dark:text-amber-400 hidden sm:inline-block flex-shrink-0">
                        {displayedItems.length} articles •{' '}
                        {activeCategory
                          ? activeCategoryFeedUrls?.length ?? 0
                          : Object.keys(cachedFeeds).length}{' '}
                        feeds
                      </span>
                    )}
                  </div>
                  {activeTab === 'all-feeds' ? (
                    <div className="flex items-center gap-2 text-xs text-zinc-500 dark:text-zinc-400 truncate">
                      <span>
                        {activeCategory
                          ? `Articles from ${
                              activeCategoryFeedUrls?.length ?? 0
                            } feed(s) in this category, newest first • 20 at a time`
                          : 'All in-memory RSS feeds sorted chronologically (newest first) • 20 at a time'}
                      </span>
                    </div>
                  ) : activeUrl && activeTab !== 'favorites' ? (
                    <div className="flex items-center gap-2 text-xs text-zinc-500 dark:text-zinc-400 truncate">
                      <span className="truncate">{activeUrl}</span>
                      {metadata?.link && (
                        <a
                          href={metadata.link}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-amber-600 dark:text-amber-400 hover:underline flex items-center gap-1 flex-shrink-0"
                        >
                          <span>Website</span>
                          <ExternalLink className="w-3 h-3" />
                        </a>
                      )}
                    </div>
                  ) : null}
                </div>
              </div>

              {/* SEARCH BAR (Prominent & synced) */}
              <div className="relative hidden sm:block w-44 md:w-56 lg:w-72">
                <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-zinc-400" />
                <input
                  type="text"
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                  placeholder={
                    activeCategoryId
                      ? 'Search this category...'
                      : activeTab === 'all-feeds'
                      ? 'Search all in-memory feeds...'
                      : 'Search articles...'
                  }
                  className="w-full text-xs pl-8 pr-7 py-1.5 rounded-lg bg-zinc-100 dark:bg-zinc-800/80 border border-zinc-200 dark:border-zinc-700/80 text-zinc-900 dark:text-zinc-100 placeholder-zinc-400 focus:outline-hidden focus:ring-2 focus:ring-amber-500/40"
                />
                {searchTerm && (
                  <button
                    type="button"
                    onClick={() => setSearchTerm('')}
                    className="absolute right-2 top-1/2 -translate-y-1/2 text-zinc-400 hover:text-zinc-200"
                    title="Clear search"
                  >
                    <X className="w-3 h-3" />
                  </button>
                )}
              </div>

              {/* Action Controls: TODAY, Media Filter, View Switcher, Share, Feed actions */}
              <div className="flex items-center gap-2 flex-shrink-0">
                {/* TODAY Tooltip Button */}
                <div className="relative group">
                  <button
                    type="button"
                    onClick={() => {
                      if (activeTab !== 'all-feeds') {
                        handleTabChange('all-feeds');
                      } else if (activeCategoryId) {
                        // From a category, TODAY goes back to the full merged list.
                        setAllFeedsFilter('all');
                      } else {
                        handleTabChange('feed');
                      }
                    }}
                    title="TODAY"
                    aria-label="TODAY"
                    className={`p-2 rounded-lg text-xs font-semibold border flex items-center gap-1.5 transition-all shadow-xs ${
                      activeTab === 'all-feeds'
                        ? 'bg-amber-500 text-zinc-950 border-amber-400 font-bold ring-2 ring-amber-500/30'
                        : 'bg-zinc-100 dark:bg-zinc-800/80 border-zinc-200 dark:border-zinc-700/80 text-zinc-700 dark:text-zinc-200 hover:bg-zinc-200 dark:hover:bg-zinc-700'
                    }`}
                  >
                    <Newspaper className="w-3.5 h-3.5" />
                    <span className="hidden md:inline">TODAY</span>
                    {Object.keys(cachedFeeds).length > 0 && (
                      <span
                        className={`px-1.5 py-0.2 rounded-full text-[10px] font-bold ${
                          activeTab === 'all-feeds'
                            ? 'bg-zinc-950/25 text-zinc-950'
                            : 'bg-amber-500/20 text-amber-500'
                        }`}
                      >
                        {Object.keys(cachedFeeds).length}
                      </span>
                    )}
                  </button>

                  {/* Floating visual tooltip */}
                  <div className="absolute right-0 top-full mt-2 hidden group-hover:flex flex-col items-end z-50 pointer-events-none">
                    <div className="bg-zinc-900 text-white text-[11px] font-medium py-1.5 px-3 rounded-md shadow-xl border border-zinc-700 whitespace-nowrap">
                      TODAY • All RSS in memory sorted by date (20 at a time)
                    </div>
                  </div>
                </div>

                {/* Media Filter Button */}
                <button
                  type="button"
                  onClick={() =>
                    setMediaFilter((prev) => (prev === 'all' ? 'with-media' : 'all'))
                  }
                  className={`p-2 rounded-lg text-xs font-medium border flex items-center gap-1.5 transition-colors ${
                    mediaFilter === 'with-media'
                      ? 'bg-amber-500/10 border-amber-500/40 text-amber-600 dark:text-amber-400'
                      : 'bg-zinc-100 dark:bg-zinc-800/80 border-zinc-200 dark:border-zinc-700/80 text-zinc-600 dark:text-zinc-300 hover:bg-zinc-200 dark:hover:bg-zinc-700'
                  }`}
                  title="Filter only articles with images or videos"
                >
                  <ImageIcon className="w-3.5 h-3.5" />
                  <span className="hidden xl:inline">Media only</span>
                </button>

                {/* View Switcher */}
                <div className="hidden sm:flex items-center p-1 rounded-lg bg-zinc-100 dark:bg-zinc-800/80 border border-zinc-200 dark:border-zinc-700/60 text-zinc-500 dark:text-zinc-400">
                  <button
                    type="button"
                    onClick={() => setViewMode('cards')}
                    className={`p-1.5 rounded-md transition-colors ${
                      viewMode === 'cards'
                        ? 'bg-white dark:bg-zinc-900 text-amber-600 dark:text-amber-400 shadow-xs'
                        : 'hover:text-zinc-900 dark:hover:text-zinc-100'
                    }`}
                    title="Grid Cards view"
                  >
                    <LayoutGrid className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setViewMode('compact')}
                    className={`p-1.5 rounded-md transition-colors ${
                      viewMode === 'compact'
                        ? 'bg-white dark:bg-zinc-900 text-amber-600 dark:text-amber-400 shadow-xs'
                        : 'hover:text-zinc-900 dark:hover:text-zinc-100'
                    }`}
                    title="Compact List view"
                  >
                    <List className="w-4 h-4" />
                  </button>
                </div>

                {/* Share Link Button (?rss=...) */}
                <button
                  type="button"
                  onClick={handleShareCurrentRssUrl}
                  className="p-2 rounded-lg bg-zinc-100 dark:bg-zinc-800/80 hover:bg-zinc-200 dark:hover:bg-zinc-700 text-zinc-700 dark:text-zinc-200 border border-zinc-200 dark:border-zinc-700/60 transition-colors flex items-center gap-1.5 text-xs font-medium"
                  title="Copy link with ?rss= parameter to share or use with Chrome"
                >
                  {copiedShareLink ? (
                    <>
                      <Check className="w-3.5 h-3.5 text-emerald-500" />
                      <span className="hidden sm:inline text-emerald-600 dark:text-emerald-400">
                        Link copied!
                      </span>
                    </>
                  ) : (
                    <>
                      <Share2 className="w-3.5 h-3.5" />
                      <span className="hidden sm:inline">Share</span>
                    </>
                  )}
                </button>

                {/* Follow / Move-to-category actions of the open feed */}
                {activeTab === 'feed' && activeCacheKey && (
                  <FeedHeaderActions
                    isFollowed={activeFeedCategoryIds.length > 0}
                    categoryNames={activeFeedCategoryNames}
                    onFollow={() =>
                      setCategoryDialog({ mode: 'follow', feedUrl: activeCacheKey })
                    }
                    onMove={() => setCategoryDialog({ mode: 'move', feedUrl: activeCacheKey })}
                  />
                )}
              </div>
            </header>

            {/* Mobile Search input (visible only on small screens) */}
            <div className="sm:hidden p-3 border-b border-zinc-200 dark:border-zinc-800 bg-white/50 dark:bg-zinc-900/50">
              <div className="relative">
                <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-zinc-400" />
                <input
                  type="text"
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                  placeholder="Search in articles..."
                  className="w-full text-xs pl-9 pr-8 py-2 rounded-lg bg-zinc-100 dark:bg-zinc-800 border border-zinc-200 dark:border-zinc-700 text-zinc-900 dark:text-zinc-100 placeholder-zinc-500"
                />
                {searchTerm && (
                  <button
                    type="button"
                    onClick={() => setSearchTerm('')}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-zinc-400 hover:text-zinc-200"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            </div>

            {/* Floating refresh button for the single feed currently displayed */}
            {activeTab === 'feed' && activeUrl && (
              <button
                type="button"
                onClick={() => loadFeed(activeUrl, false, true)}
                disabled={isLoading}
                title="Refresh this feed from source"
                aria-label="Refresh this feed from source"
                className="absolute top-20 right-4 sm:right-6 z-10 inline-flex items-center justify-center p-2.5 rounded-full bg-amber-500 hover:bg-amber-600 disabled:opacity-60 disabled:cursor-not-allowed text-zinc-950 shadow-lg shadow-amber-500/20 transition-colors cursor-pointer"
              >
                <RefreshCw className={`w-4 h-4 ${isLoading ? 'animate-spin' : ''}`} />
              </button>
            )}

            {/* Stream / Articles View */}
            <div
              ref={listScrollRef}
              onScroll={handleListScroll}
              className="flex-1 overflow-y-auto p-4 sm:p-6 lg:p-8"
            >
              <div className="max-w-6xl mx-auto space-y-6">
                {/* Search Active Notification Bar */}
                {searchTerm && (
                  <div className="flex items-center justify-between p-3 rounded-xl bg-amber-500/10 border border-amber-500/20 text-xs text-amber-700 dark:text-amber-300">
                    <span>
                      Filtering for <strong className="font-bold">"{searchTerm}"</strong>: found{' '}
                      <strong>{displayedItems.length}</strong> matching article(s).
                    </span>
                    <button
                      type="button"
                      onClick={() => setSearchTerm('')}
                      className="font-semibold underline hover:text-amber-900 dark:hover:text-amber-100 flex items-center gap-1"
                    >
                      <X className="w-3 h-3" />
                      Clear search
                    </button>
                  </div>
                )}

                {/* Duplicate feed notice */}
                {notice && (
                  <div className="flex items-center justify-between gap-3 p-3 rounded-xl bg-amber-500/10 border border-amber-500/30 text-xs text-amber-700 dark:text-amber-300">
                    <span className="flex items-center gap-2 min-w-0">
                      <Info className="w-4 h-4 flex-shrink-0" />
                      <span>{notice.text}</span>
                    </span>
                    <button
                      type="button"
                      onClick={() => setNotice(null)}
                      className="flex-shrink-0 font-semibold underline hover:text-amber-900 dark:hover:text-amber-100"
                    >
                      Dismiss
                    </button>
                  </div>
                )}

                {/* Error Banner */}
                {error && (
                  <div className="p-4 rounded-xl bg-red-500/10 border border-red-500/30 text-red-700 dark:text-red-300 flex items-start gap-3">
                    <AlertCircle className="w-5 h-5 flex-shrink-0 mt-0.5 text-red-500" />
                    <div className="space-y-1">
                      <p className="text-sm font-semibold">Error loading RSS feed</p>
                      <p className="text-xs opacity-90 leading-relaxed">{error}</p>
                      <div className="pt-2 flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => loadFeed(activeUrl || inputUrl, false, true)}
                          className="px-3 py-1.5 rounded-md bg-red-600 text-white text-xs font-semibold hover:bg-red-700 transition-colors"
                        >
                          Retry
                        </button>
                        <button
                          type="button"
                          onClick={() => loadFeed(PRESET_FEEDS[0].url, true)}
                          className="px-3 py-1.5 rounded-md bg-zinc-200 dark:bg-zinc-800 text-zinc-800 dark:text-zinc-200 text-xs hover:bg-zinc-300 dark:hover:bg-zinc-700 transition-colors"
                        >
                          Load The Verge Sample
                        </button>
                      </div>
                    </div>
                  </div>
                )}

                {/* Loading Skeleton */}
                {isLoading && (
                  <div
                    className={`grid gap-4 ${
                      viewMode === 'compact'
                        ? 'grid-cols-1'
                        : 'grid-cols-1 md:grid-cols-2 lg:grid-cols-3'
                    }`}
                  >
                    {Array.from({ length: 6 }).map((_, i) => (
                      <div
                        key={i}
                        className="animate-pulse rounded-2xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-4 space-y-3"
                      >
                        <div className="w-full aspect-video bg-zinc-200 dark:bg-zinc-800 rounded-xl" />
                        <div className="h-4 bg-zinc-200 dark:bg-zinc-800 rounded w-3/4" />
                        <div className="h-3 bg-zinc-200 dark:bg-zinc-800 rounded w-1/2" />
                        <div className="space-y-1.5 pt-2">
                          <div className="h-2.5 bg-zinc-200 dark:bg-zinc-800 rounded" />
                          <div className="h-2.5 bg-zinc-200 dark:bg-zinc-800 rounded w-5/6" />
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                {/* Empty State */}
                {!isLoading && !error && displayedItems.length === 0 && (
                  <div className="text-center py-16 px-4 space-y-4 max-w-md mx-auto">
                    <div className="w-14 h-14 rounded-2xl bg-amber-500/10 text-amber-500 flex items-center justify-center mx-auto border border-amber-500/20">
                      {activeTab === 'all-feeds' ? (
                        <Newspaper className="w-7 h-7" />
                      ) : (
                        <Rss className="w-7 h-7" />
                      )}
                    </div>
                    <div className="space-y-1">
                      <h3 className="text-base font-bold text-zinc-900 dark:text-zinc-100">
                        {searchTerm
                          ? 'No articles match your search'
                          : activeTab === 'favorites'
                          ? 'No bookmarked articles yet'
                          : activeTab === 'all-feeds'
                          ? allFeedsFilter !== 'all'
                            ? activeCategory
                              ? 'No articles in this category'
                              : 'No articles in this feed'
                            : 'No feeds loaded in memory yet'
                          : 'No articles found in this feed'}
                      </h3>
                      <p className="text-xs text-zinc-500 dark:text-zinc-400 leading-relaxed">
                        {searchTerm
                          ? `No results for "${searchTerm}". Try checking your spelling or clear the filter.`
                          : activeTab === 'all-feeds'
                          ? allFeedsFilter !== 'all'
                            ? activeCategory
                              ? 'Add feeds to this category to see their articles here, or go back to TODAY.'
                              : 'This feed has no matching articles, or its content was removed. Show all feeds to keep browsing.'
                            : 'Load any RSS feeds from the sidebar (Add Sources) or click below to preload sample feeds into memory.'
                          : 'Select a feed from the left panel or enter a custom RSS URL to get started.'}
                      </p>
                    </div>
                    {searchTerm ? (
                      <button
                        type="button"
                        onClick={() => setSearchTerm('')}
                        className="px-4 py-2 rounded-lg bg-zinc-200 dark:bg-zinc-800 text-xs font-semibold hover:bg-zinc-300 dark:hover:bg-zinc-700 transition-colors"
                      >
                        Clear search
                      </button>
                    ) : activeTab === 'all-feeds' && allFeedsFilter !== 'all' ? (
                      <button
                        type="button"
                        onClick={() => setAllFeedsFilter('all')}
                        className="px-4 py-2 rounded-lg bg-amber-500 hover:bg-amber-600 text-zinc-950 text-xs font-bold transition-colors inline-flex items-center gap-1.5 shadow-xs"
                      >
                        <Newspaper className="w-3.5 h-3.5" />
                        <span>{activeCategory ? 'Back to TODAY' : 'Show all feeds'}</span>
                      </button>
                    ) : activeTab === 'all-feeds' ? (
                      <button
                        type="button"
                        onClick={handlePreloadSamples}
                        className="px-4 py-2 rounded-lg bg-amber-500 hover:bg-amber-600 text-zinc-950 text-xs font-bold transition-colors inline-flex items-center gap-1.5 shadow-xs"
                      >
                        <Sparkles className="w-3.5 h-3.5" />
                        <span>Preload Sample Feeds</span>
                      </button>
                    ) : null}
                  </div>
                )}

                {/* TODAY / category info banner (in-memory aggregation) */}
                {!isLoading && activeTab === 'all-feeds' && displayedItems.length > 0 && (
                  <div className="p-3.5 rounded-xl bg-amber-500/10 border border-amber-500/20 text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                    <div className="flex items-center gap-2 text-zinc-700 dark:text-zinc-200">
                      <span className="p-1 rounded-md bg-amber-500/20 text-amber-500">
                        {activeCategory ? (
                          <Folder className="w-3.5 h-3.5" />
                        ) : (
                          <Newspaper className="w-3.5 h-3.5" />
                        )}
                      </span>
                      <span>
                        {activeCategory ? (
                          <>
                            Displaying <strong>{displayedItems.length}</strong> article(s) from the{' '}
                            <strong>{activeCategoryFeedUrls?.length ?? 0}</strong> feed(s) in{' '}
                            <strong>{activeCategory.name}</strong>.
                          </>
                        ) : (
                          <>
                            Displaying <strong>{displayedItems.length}</strong>{' '}
                            {allFeedsFilter !== 'all' ? 'article(s) from this feed' : 'articles merged from'}{' '}
                            {allFeedsFilter === 'all' && (
                              <>
                                <strong>{Object.keys(cachedFeeds).length}</strong> feed(s) in memory, sorted by publication date.
                              </>
                            )}
                          </>
                        )}
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 self-start sm:self-auto">
                      {!activeCategory && (
                        <FeedFilterCombobox
                          feeds={Object.values(cachedFeeds)}
                          value={allFeedsFilter}
                          onChange={setAllFeedsFilter}
                        />
                      )}

                      <button
                        type="button"
                        onClick={() => handleRefreshAllFeeds(activeCategoryFeedUrls ?? undefined)}
                        disabled={isRefreshingAll}
                        className="inline-flex items-center justify-center p-1 rounded-md bg-amber-500 hover:bg-amber-600 disabled:opacity-60 disabled:cursor-not-allowed text-zinc-950 transition-colors cursor-pointer"
                        title={
                          isRefreshingAll && refreshProgress
                            ? `Refreshing feeds… ${refreshProgress.done}/${refreshProgress.total}`
                            : activeCategory
                            ? 'Refresh the feeds in this category'
                            : 'Refresh all feeds from source'
                        }
                        aria-label={
                          activeCategory ? 'Refresh the feeds in this category' : 'Refresh all feeds from source'
                        }
                      >
                        <RefreshCw className={`w-3.5 h-3.5 ${isRefreshingAll ? 'animate-spin' : ''}`} />
                      </button>
                    </div>
                  </div>
                )}

                {/* Articles List (Paginated 20 at a time) */}
                {!isLoading && paginatedItems.length > 0 && (
                  <div className="space-y-6">
                    <div
                      className={`grid gap-5 ${
                        viewMode === 'compact'
                          ? 'grid-cols-1'
                          : 'grid-cols-1 md:grid-cols-2 lg:grid-cols-3'
                      }`}
                    >
                      {paginatedItems.map((item) => (
                        <FeedItemCard
                          key={`${item.feedUrl || ''}|${item.id}`}
                          item={item}
                          isFavorite={isItemFavorite(item, favorites)}
                          onToggleFavorite={handleToggleFavorite}
                          onSelectArticle={handleSelectArticle}
                          viewMode={viewMode}
                          showFeedFavicon={activeTab === 'all-feeds'}
                          feedFaviconUrl={cachedFeeds[item.feedUrl || '']?.faviconUrl ?? null}
                        />
                      ))}
                    </div>

                    {/* 20-at-a-time pagination controls */}
                    {displayedItems.length > PAGE_SIZE && (
                      <div className="pt-6 pb-12 flex flex-col sm:flex-row items-center justify-between gap-4 border-t border-zinc-200 dark:border-zinc-800/80">
                        <div className="text-xs text-zinc-500 dark:text-zinc-400">
                          Showing{' '}
                          <strong className="text-zinc-900 dark:text-zinc-100 font-bold">
                            {Math.min(visibleCount, displayedItems.length)}
                          </strong>{' '}
                          of{' '}
                          <strong className="text-zinc-900 dark:text-zinc-100 font-bold">
                            {displayedItems.length}
                          </strong>{' '}
                          articles (20 at a time)
                          {activeTab === 'all-feeds' && ` • ${Object.keys(cachedFeeds).length} feeds in memory`}
                        </div>

                        <div className="flex flex-wrap items-center gap-2">
                          {/* Growing the list mounts many cards at once. Wrapping the
                              update in a transition lets React yield between cards, so the
                              page stays responsive instead of freezing until every card
                              has mounted. */}
                          {visibleCount < displayedItems.length && (
                            <button
                              type="button"
                              onClick={() =>
                                startTransition(() => setVisibleCount((prev) => prev + PAGE_SIZE))
                              }
                              className="px-4 py-2 rounded-xl bg-amber-500 hover:bg-amber-600 text-zinc-950 font-bold text-xs shadow-xs transition-colors flex items-center gap-1.5 cursor-pointer"
                            >
                              <span>Load 20 more articles</span>
                              <span className="text-[10px] opacity-80 font-normal">
                                (+{Math.min(PAGE_SIZE, displayedItems.length - visibleCount)})
                              </span>
                            </button>
                          )}

                          {visibleCount < displayedItems.length && (
                            <button
                              type="button"
                              onClick={() =>
                                startTransition(() => setVisibleCount(displayedItems.length))
                              }
                              className="px-3.5 py-2 rounded-xl bg-zinc-200 dark:bg-zinc-800 hover:bg-zinc-300 dark:hover:bg-zinc-700 text-zinc-800 dark:text-zinc-200 font-semibold text-xs transition-colors cursor-pointer"
                            >
                              Show all ({displayedItems.length})
                            </button>
                          )}

                          {visibleCount > PAGE_SIZE && (
                            <button
                              type="button"
                              onClick={() => {
                                setVisibleCount(PAGE_SIZE);
                                listScrollRef.current?.scrollTo({ top: 0, behavior: 'smooth' });
                              }}
                              className="px-3.5 py-2 rounded-xl bg-zinc-200 dark:bg-zinc-800 hover:bg-zinc-300 dark:hover:bg-zinc-700 text-zinc-700 dark:text-zinc-300 font-medium text-xs transition-colors cursor-pointer"
                            >
                              Reset to 20
                            </button>
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>
        </div>

        {/* Floating toast: bulk refresh in progress (manual or background). */}
        {isRefreshingAll && refreshProgress && (
          <div
            role="status"
            aria-live="polite"
            className="absolute bottom-4 right-4 sm:right-6 z-30 flex items-center gap-2.5 pl-3 pr-4 py-2.5 rounded-xl bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-900 shadow-xl border border-zinc-700 dark:border-zinc-300 text-xs font-medium"
          >
            <RefreshCw className="w-4 h-4 animate-spin text-amber-500 dark:text-amber-600 flex-shrink-0" />
            <span>
              {refreshProgress.note ?? 'Refreshing feeds…'}{' '}
              <strong>
                {refreshProgress.done}/{refreshProgress.total}
              </strong>
            </span>
          </div>
        )}
      </main>

      {/* Settings / Browser Integration Modal */}
      <SettingsModal
        isOpen={isSettingsOpen}
        onClose={() => setIsSettingsOpen(false)}
        currentFeedUrl={activeUrl || inputUrl}
        cacheTtlMs={cacheTtlMs}
        onCacheTtlChange={handleCacheTtlChange}
        maxFeeds={maxFeeds}
        onMaxFeedsChange={handleMaxFeedsChange}
        onExportBackup={handleExportBackup}
        onImportBackup={handleImportBackup}
      />

      {/* Follow / Move-to-category dialog of the open feed */}
      <CategoryDialog
        isOpen={categoryDialog !== null}
        mode={categoryDialog?.mode ?? 'follow'}
        feedTitle={
          categoryDialog
            ? cachedFeeds[categoryDialog.feedUrl]?.metadata?.title || categoryDialog.feedUrl
            : ''
        }
        feedFaviconUrl={
          categoryDialog ? cachedFeeds[categoryDialog.feedUrl]?.faviconUrl ?? null : null
        }
        categories={categories}
        suggestedCategories={categoryDialogSuggestions}
        selectedIds={
          categoryDialog
            ? feedCategories[normalizeFeedUrl(categoryDialog.feedUrl)] ?? []
            : []
        }
        onSave={(categoryIds, newCategoryNames) => {
          if (categoryDialog) {
            handleSaveFeedCategories(categoryDialog.feedUrl, categoryIds, newCategoryNames);
          }
        }}
        onClose={() => setCategoryDialog(null)}
      />
    </div>
  );
}
