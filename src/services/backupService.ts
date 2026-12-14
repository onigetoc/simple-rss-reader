import { FeedItem } from '../types';
import {
  ArticleFontSize,
  CachedFeedEntry,
  FeedHistoryItem,
  findCachedFeedKey,
  getCachedFeeds,
  getFeedHistory,
  getSavedFavorites,
  getStoredCacheTtlMs,
  getStoredFontSize,
  getStoredMaxFeeds,
  getStoredTheme,
  normalizeFeedUrl,
  replaceCachedFeeds,
  replaceFavorites,
  replaceFeedHistory,
  setStoredCacheTtlMs,
  setStoredFontSize,
  setStoredMaxFeeds,
  setStoredTheme,
} from './rssService';
import {
  FeedCategory,
  FeedCategoryMap,
  getCategories,
  getFeedCategoryMap,
  replaceCategories,
  replaceFeedCategoryMap,
} from './categoriesService';

export const BACKUP_FILENAME = 'RSS-Viewer.json';

export interface BackupSettings {
  cacheTtlMs: number;
  maxFeeds: number;
  theme: 'dark' | 'light';
  fontSize: ArticleFontSize;
}

export interface RssViewerBackup {
  app: 'rss-viewer';
  version: 1;
  exportedAt: string;
  feeds: Record<string, CachedFeedEntry>;
  categories: FeedCategory[];
  feedCategories: FeedCategoryMap;
  favorites: FeedItem[];
  history: FeedHistoryItem[];
  settings: BackupSettings;
}

export interface BackupImportSummary {
  feedsAdded: number;
  feedsUpdated: number;
  categoriesAdded: number;
  favoritesAdded: number;
  historyAdded: number;
}

export interface BackupImportResult {
  feeds: Record<string, CachedFeedEntry>;
  categories: FeedCategory[];
  feedCategories: FeedCategoryMap;
  favorites: FeedItem[];
  history: FeedHistoryItem[];
  settings: BackupSettings;
  summary: BackupImportSummary;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/** Snapshot of every persisted RSS Viewer data set. */
export function buildBackup(): RssViewerBackup {
  return {
    app: 'rss-viewer',
    version: 1,
    exportedAt: new Date().toISOString(),
    feeds: getCachedFeeds(),
    categories: getCategories(),
    feedCategories: getFeedCategoryMap(),
    favorites: getSavedFavorites(),
    history: getFeedHistory(),
    settings: {
      cacheTtlMs: getStoredCacheTtlMs(),
      maxFeeds: getStoredMaxFeeds(),
      theme: getStoredTheme(),
      fontSize: getStoredFontSize(),
    },
  };
}

/** Trigger the browser download of the current data as RSS-Viewer.json. */
export function downloadBackupJson(): void {
  const json = JSON.stringify(buildBackup(), null, 2);
  const blob = new Blob([json], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = BACKUP_FILENAME;
  document.body.appendChild(link);
  link.click();
  link.remove();
  // Give the browser a tick to start the download before revoking the URL.
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function parseBackup(jsonText: string): RssViewerBackup {
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    throw new Error('This file is not valid JSON.');
  }
  if (!isRecord(parsed)) {
    throw new Error('This JSON file does not look like an RSS Viewer backup.');
  }
  if (parsed.app !== 'rss-viewer') {
    throw new Error('This file is not an RSS Viewer backup (missing app: "rss-viewer").');
  }
  if (!isRecord(parsed.feeds)) {
    throw new Error('This backup is missing its feeds list.');
  }
  const rawSettings = isRecord(parsed.settings) ? parsed.settings : {};
  const cacheTtlMs = Number(rawSettings.cacheTtlMs);
  const maxFeeds = Number(rawSettings.maxFeeds);
  const theme = rawSettings.theme === 'light' || rawSettings.theme === 'dark'
    ? rawSettings.theme
    : getStoredTheme();
  const fontSize =
    rawSettings.fontSize === 'large' || rawSettings.fontSize === 'normal'
      ? rawSettings.fontSize
      : getStoredFontSize();

  return {
    app: 'rss-viewer',
    version: 1,
    exportedAt: typeof parsed.exportedAt === 'string' ? parsed.exportedAt : '',
    feeds: parsed.feeds as Record<string, CachedFeedEntry>,
    categories: Array.isArray(parsed.categories) ? (parsed.categories as FeedCategory[]) : [],
    feedCategories: isRecord(parsed.feedCategories)
      ? (parsed.feedCategories as FeedCategoryMap)
      : {},
    favorites: Array.isArray(parsed.favorites) ? (parsed.favorites as FeedItem[]) : [],
    history: Array.isArray(parsed.history) ? (parsed.history as FeedHistoryItem[]) : [],
    settings: {
      cacheTtlMs: Number.isFinite(cacheTtlMs) && cacheTtlMs > 0 ? cacheTtlMs : getStoredCacheTtlMs(),
      maxFeeds:
        Number.isFinite(maxFeeds) && maxFeeds > 0
          ? Math.floor(maxFeeds)
          : getStoredMaxFeeds(),
      theme,
      fontSize,
    },
  };
}

/**
 * Import a backup JSON file into localStorage.
 * - 'merge' keeps current data and adds imported feeds/categories/bookmarks
 *   (categories matched by id or case-insensitive name).
 * - 'replace' clears the current data sets and restores only the backup.
 */
export function importBackupJson(
  jsonText: string,
  mode: 'merge' | 'replace' = 'merge'
): BackupImportResult {
  const backup = parseBackup(jsonText);
  const isReplace = mode === 'replace';

  // 1. Categories: keep existing ones, map imported ids to existing-by-name ids.
  const finalCategories = isReplace ? [] : [...getCategories()];
  const categoryIdMap = new Map<string, string>();
  let categoriesAdded = 0;
  for (const rawCategory of backup.categories) {
    if (!isRecord(rawCategory)) continue;
    const rawId = typeof rawCategory.id === 'string' ? rawCategory.id.trim() : '';
    const name = typeof rawCategory.name === 'string' ? rawCategory.name.trim() : '';
    if (!rawId || !name) continue;

    const byId = finalCategories.find((category) => category.id === rawId);
    if (byId) {
      categoryIdMap.set(rawId, byId.id);
      continue;
    }
    const byName = !isReplace
      ? finalCategories.find((category) => category.name.toLowerCase() === name.toLowerCase())
      : undefined;
    if (byName) {
      categoryIdMap.set(rawId, byName.id);
      continue;
    }
    let id = rawId;
    while (finalCategories.some((category) => category.id === id)) {
      id = `cat_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
    }
    finalCategories.push({
      id,
      name,
      createdAt:
        typeof rawCategory.createdAt === 'number' ? rawCategory.createdAt : Date.now(),
    });
    categoryIdMap.set(rawId, id);
    categoriesAdded += 1;
  }
  const finalCategoriesSaved = replaceCategories(finalCategories);

  // 2. Feeds cache: merge by normalized URL, newest updatedAt wins.
  const mergedFeeds: Record<string, CachedFeedEntry> = isReplace ? {} : { ...getCachedFeeds() };
  let feedsAdded = 0;
  let feedsUpdated = 0;
  for (const [key, rawEntry] of Object.entries(backup.feeds)) {
    if (!isRecord(rawEntry)) continue;
    const feedUrl =
      typeof rawEntry.url === 'string' && rawEntry.url.trim() ? rawEntry.url.trim() : key;
    if (!feedUrl) continue;
    const entry = rawEntry as unknown as CachedFeedEntry;
    const normalizedEntry: CachedFeedEntry = {
      ...entry,
      url: feedUrl,
      metadata:
        entry.metadata && typeof entry.metadata === 'object'
          ? entry.metadata
          : {
              title: feedUrl,
              feedUrl,
              itemCount: Array.isArray(entry.items) ? entry.items.length : 0,
            },
      items: Array.isArray(entry.items) ? entry.items : [],
      updatedAt: Number.isFinite(entry.updatedAt) ? entry.updatedAt : Date.now(),
    };
    const existingKey = findCachedFeedKey(feedUrl, mergedFeeds);
    const targetKey = existingKey || key || feedUrl;
    const existing = mergedFeeds[targetKey];
    if (!existing) {
      mergedFeeds[targetKey] = normalizedEntry;
      feedsAdded += 1;
    } else if ((normalizedEntry.updatedAt || 0) >= (existing.updatedAt || 0)) {
      mergedFeeds[targetKey] = normalizedEntry;
      feedsUpdated += 1;
    }
  }
  const finalFeeds = replaceCachedFeeds(mergedFeeds);

  // 3. Feed → categories map, remapping imported category ids and feed keys.
  const mergedMap: FeedCategoryMap = isReplace ? {} : { ...getFeedCategoryMap() };
  for (const [feedUrl, ids] of Object.entries(backup.feedCategories)) {
    if (!Array.isArray(ids)) continue;
    const mappedIds = ids
      .map((id) => (typeof id === 'string' ? categoryIdMap.get(id) : undefined))
      .filter((id): id is string => Boolean(id));
    if (mappedIds.length === 0) continue;
    const targetKey = findCachedFeedKey(feedUrl, finalFeeds) || feedUrl;
    const mapKey = normalizeFeedUrl(targetKey) || targetKey;
    mergedMap[mapKey] = Array.from(new Set([...(mergedMap[mapKey] ?? []), ...mappedIds]));
  }
  const finalFeedCategories = replaceFeedCategoryMap(mergedMap);

  // 4. Favorites: append missing bookmarks (matched by id or link).
  const mergedFavorites: FeedItem[] = isReplace ? [] : [...getSavedFavorites()];
  let favoritesAdded = 0;
  const hasFavorite = (item: FeedItem) =>
    mergedFavorites.some(
      (fav) => fav.id === item.id || (fav.link && item.link && fav.link === item.link)
    );
  for (const rawFavorite of backup.favorites) {
    if (!isRecord(rawFavorite)) continue;
    const favorite = rawFavorite as unknown as FeedItem;
    if (hasFavorite(favorite)) continue;
    mergedFavorites.push(favorite);
    favoritesAdded += 1;
  }
  const finalFavorites = replaceFavorites(mergedFavorites);

  // 5. History: merge by URL, newest first, keep the 15 most recent entries.
  const historyInput = isReplace ? backup.history : [...getFeedHistory(), ...backup.history];
  const historyByUrl = new Map<string, FeedHistoryItem>();
  for (const item of historyInput) {
    if (!isRecord(item) || typeof item.url !== 'string' || !item.url) continue;
    const candidate: FeedHistoryItem = {
      url: item.url,
      title: typeof item.title === 'string' ? item.title : item.url,
      timestamp: Number.isFinite(item.timestamp) ? item.timestamp : 0,
    };
    const previous = historyByUrl.get(candidate.url);
    if (!previous || candidate.timestamp > previous.timestamp) {
      historyByUrl.set(candidate.url, candidate);
    }
  }
  const existingHistoryCount = isReplace ? 0 : getFeedHistory().length;
  const mergedHistory = Array.from(historyByUrl.values())
    .sort((a, b) => b.timestamp - a.timestamp)
    .slice(0, 15);
  const finalHistory = replaceFeedHistory(mergedHistory);
  const historyAdded = Math.max(0, finalHistory.length - existingHistoryCount);

  // 6. Settings.
  setStoredCacheTtlMs(backup.settings.cacheTtlMs);
  setStoredMaxFeeds(backup.settings.maxFeeds);
  setStoredTheme(backup.settings.theme);
  setStoredFontSize(backup.settings.fontSize);

  return {
    feeds: finalFeeds,
    categories: finalCategoriesSaved,
    feedCategories: finalFeedCategories,
    favorites: finalFavorites,
    history: finalHistory,
    settings: backup.settings,
    summary: {
      feedsAdded,
      feedsUpdated,
      categoriesAdded,
      favoritesAdded,
      historyAdded,
    },
  };
}
