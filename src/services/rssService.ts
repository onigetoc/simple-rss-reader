import { FeedItem, FeedMetadata, FeedResponse } from '../types';
import { isLikelyTrackingImage } from '../utils/imageFilter';

const STORAGE_FAVORITES_KEY = 'rss_viewer_favorites_v1';
export const STORAGE_HISTORY_KEY = 'rss_viewer_history_v1';
const STORAGE_THEME_KEY = 'rss_viewer_theme_v1';
const STORAGE_FONT_SIZE_KEY = 'rss_viewer_font_size_v1';
export const STORAGE_FEEDS_CACHE_KEY = 'rss_viewer_feeds_cache_v2';
const STORAGE_CACHE_TTL_KEY = 'rss_viewer_cache_ttl_v1';
const STORAGE_MAX_FEEDS_KEY = 'rss_viewer_max_feeds_v1';

export type ArticleFontSize = 'normal' | 'large';

export function toSafeString(val: any, fallback = ''): string {
  if (val === null || val === undefined) return fallback;
  if (typeof val === 'string') return val;
  if (typeof val === 'number') return String(val);
  if (typeof val === 'object') {
    if (typeof val._ === 'string') return val._;
    if (typeof val.value === 'string') return val.value;
    if (typeof val.name === 'string') return val.name;
    if (typeof val['#text'] === 'string') return val['#text'];
    if (typeof val.$text === 'string') return val.$text;
    if (typeof val.title === 'string') return val.title;
  }
  return fallback;
}

export function toSafeStringArray(arr: any): string[] {
  if (!arr) return [];
  const list = Array.isArray(arr) ? arr : [arr];
  return list
    .map((item) => {
      if (typeof item === 'string') return item.trim();
      if (item && typeof item === 'object') {
        if (typeof item._ === 'string') return item._.trim();
        if (typeof item.value === 'string') return item.value.trim();
        if (typeof item.name === 'string') return item.name.trim();
        if (typeof item['#text'] === 'string') return item['#text'].trim();
        if (typeof item.$text === 'string') return item.$text.trim();
      }
      return '';
    })
    .filter(Boolean);
}

/**
 * True when an item still carries a `description` that `content` already covers.
 * The server derives `content` from `contentEncoded || content || description`
 * (see server.ts), so for any feed that provides no `content:encoded` the two
 * fields hold the exact same HTML — and the cache used to store it twice.
 */
function hasRedundantDescription(item: any): boolean {
  return Boolean(toSafeString(item?.description) && toSafeString(item?.content).trim());
}

export function sanitizeFeedItem(item: any): FeedItem {
  if (!item || typeof item !== 'object') {
    return {
      id: String(Math.random()),
      title: 'Untitled',
      link: '',
    };
  }

  return {
    ...item,
    id: toSafeString(item.id, String(item.link || Math.random())),
    title: toSafeString(item.title, 'Untitled').trim(),
    link: toSafeString(item.link),
    pubDate: toSafeString(item.pubDate),
    isoDate: toSafeString(item.isoDate),
    creator: toSafeString(item.creator),
    author: toSafeString(item.author),
    content: toSafeString(item.content),
    contentSnippet: toSafeString(item.contentSnippet),
    // Drop the duplicate copy of the body: `content` alone covers every consumer
    // (reader: `content || description`, card: `contentSnippet || description ||
    // content`, search index: all three). JSON.stringify omits `undefined`, so
    // this genuinely shrinks what gets persisted.
    description: hasRedundantDescription(item) ? undefined : toSafeString(item.description),
    categories: toSafeStringArray(item.categories),
    feedTitle: toSafeString(item.feedTitle),
    feedUrl: toSafeString(item.feedUrl),
    // Drop tracking pixels / spacers that some feeds expose as the item image.
    imageUrl: (() => {
      const raw = toSafeString(item.imageUrl) || undefined;
      return raw && !isLikelyTrackingImage(raw) ? raw : undefined;
    })(),
  };
}

/** True when an error comes from an aborted fetch (user pressed Stop). */
export function isAbortError(err: any): boolean {
  return err?.name === 'AbortError' || err?.code === 'ABORT_ERR';
}

export async function fetchFeed(url: string, signal?: AbortSignal): Promise<FeedResponse> {
  const trimmed = url.trim();
  if (!trimmed) {
    throw new Error("Please enter a valid RSS feed URL.");
  }

  // 1. Primary: Try our backend Fastify API
  try {
    const res = await fetch(`/api/rss?url=${encodeURIComponent(trimmed)}`, { signal });
    if (res.ok) {
      const data = await res.json();
      const sanitizedItems = (data.items || []).map(sanitizeFeedItem);
      return {
        metadata: {
          ...data.metadata,
          title: toSafeString(data.metadata?.title, 'RSS Feed'),
          description: toSafeString(data.metadata?.description),
        },
        items: sanitizedItems,
      };
    } else {
      const errData = await res.json().catch(() => ({}));
      if (res.status === 400) {
        throw new Error(errData.error || "Invalid or inaccessible feed URL.");
      }
      throw new Error(errData.error || `Server HTTP Error ${res.status}`);
    }
  } catch (backendError: any) {
    // The user pressed Stop: don't fall back to the proxy, just propagate.
    if (isAbortError(backendError)) throw backendError;

    console.warn('Backend /api/rss failed, trying client CORS proxy fallback:', backendError);

    // 2. Fallback: allorigins or corsproxy for static resilience
    try {
      const proxyUrl = `https://api.allorigins.win/raw?url=${encodeURIComponent(trimmed)}`;
      const proxyRes = await fetch(proxyUrl, { signal });
      if (!proxyRes.ok) {
        throw new Error(`Failed to retrieve feed via proxy (HTTP ${proxyRes.status})`);
      }
      const xmlText = await proxyRes.text();

      const domParser = new DOMParser();
      const doc = domParser.parseFromString(xmlText, 'text/xml');

      const parseError = doc.querySelector('parsererror');
      if (parseError) {
        throw new Error("The returned content is not valid XML.");
      }

      const channel = doc.querySelector('channel') || doc.querySelector('feed');
      const channelTitle = channel?.querySelector('title')?.textContent || 'RSS Feed';
      const channelDesc = channel?.querySelector('description')?.textContent || '';
      const channelLink = channel?.querySelector('link')?.textContent || trimmed;

      const xmlItems = Array.from(doc.querySelectorAll('item, entry'));
      const items: FeedItem[] = xmlItems.map((el, idx) => {
        const title = el.querySelector('title')?.textContent || 'Untitled';
        let link = el.querySelector('link')?.textContent || '';
        if (!link && el.querySelector('link')) {
          link = el.querySelector('link')?.getAttribute('href') || '';
        }

        const pubDate =
          el.querySelector('pubDate')?.textContent ||
          el.querySelector('published')?.textContent ||
          el.querySelector('updated')?.textContent ||
          '';

        const creator =
          el.querySelector('author name')?.textContent ||
          el.querySelector('creator')?.textContent ||
          el.querySelector('author')?.textContent ||
          channelTitle;

        const description =
          el.querySelector('description')?.textContent ||
          el.querySelector('summary')?.textContent ||
          '';

        const content =
          el.querySelector('content\\:encoded, content')?.textContent || description;

        // Image extraction
        const enclosure = el.querySelector('enclosure');
        const enclosureUrl = enclosure?.getAttribute('url') || '';
        const enclosureType = enclosure?.getAttribute('type') || '';

        const mediaContent = el.querySelector('media\\:content, content');
        const mediaUrl = mediaContent?.getAttribute('url');

        let imageUrl = '';
        const acceptImage = (u?: string | null): u is string =>
          Boolean(u) && !isLikelyTrackingImage(u);

        if (
          acceptImage(enclosureUrl) &&
          (enclosureType.startsWith('image/') || /\.(jpe?g|png|webp|gif)/i.test(enclosureUrl))
        ) {
          imageUrl = enclosureUrl;
        } else if (acceptImage(mediaUrl)) {
          imageUrl = mediaUrl;
        } else {
          // Keep scanning for the first real image, skipping tracking pixels.
          const imgRegex = /<img[^>]+src=["'](https?:\/\/[^"'\s>]+)["']/gi;
          let imgMatch: RegExpExecArray | null;
          while ((imgMatch = imgRegex.exec(content || description)) !== null) {
            if (acceptImage(imgMatch[1])) {
              imageUrl = imgMatch[1];
              break;
            }
          }
        }

        const cleanSnippet = (description || content)
          .replace(/<[^>]*>/g, ' ')
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, 280);

        // Feed categories: RSS `<category>text</category>`, Atom
        // `<category term="…"/>`. Deduplicated case-insensitively.
        const categorySeen = new Set<string>();
        const categories: string[] = [];
        for (const catEl of Array.from(el.querySelectorAll('category'))) {
          const value = (catEl.getAttribute('term') || catEl.textContent || '').trim();
          const key = value.toLowerCase();
          if (!value || categorySeen.has(key)) continue;
          categorySeen.add(key);
          categories.push(value);
        }

        return {
          id: el.querySelector('guid, id')?.textContent || link || `client-${idx}-${Date.now()}`,
          title: title.trim(),
          link: link || trimmed,
          pubDate,
          creator,
          description,
          content,
          contentSnippet: cleanSnippet,
          categories,
          imageUrl: imageUrl || undefined,
          feedTitle: channelTitle,
          feedUrl: trimmed,
        };
      });

      return {
        metadata: {
          title: channelTitle,
          description: channelDesc,
          link: channelLink,
          feedUrl: trimmed,
          itemCount: items.length,
        },
        items,
      };
    } catch (fallbackError: any) {
      if (isAbortError(fallbackError)) throw fallbackError;
      throw new Error(
        backendError.message || fallbackError.message || "Unable to load this RSS feed."
      );
    }
  }
}

// Local Storage Helpers
export function getSavedFavorites(): FeedItem[] {
  try {
    const raw = localStorage.getItem(STORAGE_FAVORITES_KEY);
    const list = raw ? JSON.parse(raw) : [];
    return Array.isArray(list) ? list.map(sanitizeFeedItem) : [];
  } catch {
    return [];
  }
}

export function saveFavorite(item: FeedItem): FeedItem[] {
  try {
    const list = getSavedFavorites();
    const exists = list.some((fav) => fav.id === item.id || (fav.link && fav.link === item.link));
    let updated: FeedItem[];
    if (exists) {
      updated = list.filter((fav) => fav.id !== item.id && fav.link !== item.link);
    } else {
      updated = [{ ...item, savedAt: Date.now() }, ...list];
    }
    localStorage.setItem(STORAGE_FAVORITES_KEY, JSON.stringify(updated));
    return updated;
  } catch {
    return [];
  }
}

export function removeFavorite(id: string): FeedItem[] {
  try {
    const list = getSavedFavorites();
    const updated = list.filter((item) => item.id !== id);
    localStorage.setItem(STORAGE_FAVORITES_KEY, JSON.stringify(updated));
    return updated;
  } catch {
    return [];
  }
}

/** Replace the whole bookmarks list (used by JSON backup import). */
export function replaceFavorites(items: FeedItem[]): FeedItem[] {
  try {
    const sanitized = (Array.isArray(items) ? items : []).map(sanitizeFeedItem);
    localStorage.setItem(STORAGE_FAVORITES_KEY, JSON.stringify(sanitized));
    return sanitized;
  } catch {
    return getSavedFavorites();
  }
}

export function isItemFavorite(item: FeedItem, favorites: FeedItem[]): boolean {
  return favorites.some((fav) => fav.id === item.id || (fav.link && fav.link === item.link));
}

// History of viewed feeds
export interface FeedHistoryItem {
  url: string;
  title: string;
  timestamp: number;
}

export function getFeedHistory(): FeedHistoryItem[] {
  try {
    const raw = localStorage.getItem(STORAGE_HISTORY_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

export function addToFeedHistory(url: string, title: string): FeedHistoryItem[] {
  try {
    const history = getFeedHistory().filter((h) => h.url !== url);
    const updated = [{ url, title, timestamp: Date.now() }, ...history].slice(0, 15);
    localStorage.setItem(STORAGE_HISTORY_KEY, JSON.stringify(updated));
    return updated;
  } catch {
    return [];
  }
}

export function removeFromHistory(url: string): FeedHistoryItem[] {
  try {
    const updated = getFeedHistory().filter((h) => h.url !== url);
    localStorage.setItem(STORAGE_HISTORY_KEY, JSON.stringify(updated));
    return updated;
  } catch {
    return [];
  }
}

/** Replace the whole history list (used by JSON backup import). */
export function replaceFeedHistory(items: FeedHistoryItem[]): FeedHistoryItem[] {
  try {
    const cleaned = (Array.isArray(items) ? items : [])
      .filter((item) => item && typeof item.url === 'string')
      .map((item) => ({
        url: item.url,
        title: typeof item.title === 'string' ? item.title : item.url,
        timestamp: Number.isFinite(item.timestamp) ? item.timestamp : 0,
      }));
    localStorage.setItem(STORAGE_HISTORY_KEY, JSON.stringify(cleaned));
    return cleaned;
  } catch {
    return getFeedHistory();
  }
}

// Theme storage
export function getStoredTheme(): 'dark' | 'light' {
  try {
    const stored = localStorage.getItem(STORAGE_THEME_KEY);
    if (stored === 'light' || stored === 'dark') return stored;
    return 'dark'; // Dark by default
  } catch {
    return 'dark';
  }
}

export function setStoredTheme(theme: 'dark' | 'light'): void {
  try {
    localStorage.setItem(STORAGE_THEME_KEY, theme);
  } catch {
    // ignore
  }
}

// Reader font size storage (persisted across sessions)
export function getStoredFontSize(): ArticleFontSize {
  try {
    const stored = localStorage.getItem(STORAGE_FONT_SIZE_KEY);
    if (stored === 'normal' || stored === 'large') return stored;
    return 'normal';
  } catch {
    return 'normal';
  }
}

export function setStoredFontSize(size: ArticleFontSize): void {
  try {
    localStorage.setItem(STORAGE_FONT_SIZE_KEY, size);
  } catch {
    // ignore
  }
}

// In-memory & Persistent Feeds Cache
export interface CachedFeedEntry {
  url: string;
  metadata: FeedMetadata;
  items: FeedItem[];
  updatedAt: number;
  /**
   * URL of the feed's website favicon (Google favicon service). Only the URL is
   * stored, never the image itself. `null` means no domain could be derived, in
   * which case the UI falls back to its own RSS icon.
   */
  faviconUrl?: string | null;
}

/**
 * Canonical form of a feed URL, used to detect feeds already held in memory.
 * Two URLs pointing at the same feed but differing only by a missing scheme,
 * a `www.` prefix, a trailing slash, a default port or query-parameter order
 * collapse to the same key. Returns an empty string for unusable input.
 */
export function normalizeFeedUrl(rawUrl?: string | null): string {
  const trimmed = (rawUrl || '').trim();
  if (!trimmed) return '';

  let candidate = trimmed;
  if (!/^https?:\/\//i.test(candidate)) candidate = `https://${candidate}`;

  try {
    const parsed = new URL(candidate);
    const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
    const isDefaultPort =
      (parsed.protocol === 'http:' && parsed.port === '80') ||
      (parsed.protocol === 'https:' && parsed.port === '443');
    const port = parsed.port && !isDefaultPort ? `:${parsed.port}` : '';
    const path = parsed.pathname.replace(/\/+$/, '');
    const query = Array.from(parsed.searchParams.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, value]) => `${key}=${value}`)
      .join('&');
    return `${host}${port}${path}${query ? `?${query}` : ''}`;
  } catch {
    // Not a parseable URL: fall back to a trimmed, lower-cased comparison.
    return trimmed.replace(/\/+$/, '').toLowerCase();
  }
}

/**
 * Key of a feed already present in the in-memory cache that is equivalent to
 * `url` (same feed, possibly a different URL spelling), or null when absent.
 */
export function findCachedFeedKey(
  url: string,
  cache: Record<string, CachedFeedEntry>
): string | null {
  const target = normalizeFeedUrl(url);
  if (!target) return null;
  for (const key of Object.keys(cache)) {
    if (normalizeFeedUrl(key) === target) return key;
  }
  return null;
}

/** How long a cached feed is considered fresh before a network refresh is attempted. */
export const DEFAULT_CACHE_TTL_MS = 30 * 60 * 1000;

/** Cache durations offered in Settings. The stored value is the `ms` field. */
export const CACHE_TTL_OPTIONS: ReadonlyArray<{ label: string; ms: number }> = [
  { label: '5 minutes', ms: 5 * 60 * 1000 },
  { label: '15 minutes', ms: 15 * 60 * 1000 },
  { label: '30 minutes (default)', ms: 30 * 60 * 1000 },
  { label: '1 hour', ms: 60 * 60 * 1000 },
  { label: '3 hours', ms: 3 * 60 * 60 * 1000 },
  { label: '12 hours', ms: 12 * 60 * 60 * 1000 },
  { label: '24 hours', ms: 24 * 60 * 60 * 1000 },
];

/**
 * Cache duration configured by the user (Settings tab), in milliseconds.
 * Falls back to {@link DEFAULT_CACHE_TTL_MS} when unset or invalid.
 */
export function getStoredCacheTtlMs(): number {
  try {
    const raw = localStorage.getItem(STORAGE_CACHE_TTL_KEY);
    const parsed = raw ? Number(raw) : NaN;
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
    return DEFAULT_CACHE_TTL_MS;
  } catch {
    return DEFAULT_CACHE_TTL_MS;
  }
}

export function setStoredCacheTtlMs(ms: number): void {
  try {
    if (Number.isFinite(ms) && ms > 0) {
      localStorage.setItem(STORAGE_CACHE_TTL_KEY, String(ms));
    }
  } catch {
    // ignore
  }
}

/**
 * How many feeds the cache may hold before the least recently refreshed ones are
 * dropped. Was hard-coded to 30; it is now a Settings option defaulting to 100.
 */
export const DEFAULT_MAX_FEEDS = 100;

/** Feed limits offered in Settings. The stored value is the `count` field. */
export const MAX_FEEDS_OPTIONS: ReadonlyArray<{ label: string; count: number }> = [
  { label: '30 feeds', count: 30 },
  { label: '60 feeds', count: 60 },
  { label: '100 feeds (default)', count: 100 },
  { label: '200 feeds', count: 200 },
];

/**
 * Feed limit configured by the user (Settings tab). Falls back to
 * {@link DEFAULT_MAX_FEEDS} when unset or invalid.
 */
export function getStoredMaxFeeds(): number {
  try {
    const raw = localStorage.getItem(STORAGE_MAX_FEEDS_KEY);
    const parsed = raw ? Number(raw) : NaN;
    if (Number.isFinite(parsed) && parsed > 0) return Math.floor(parsed);
    return DEFAULT_MAX_FEEDS;
  } catch {
    return DEFAULT_MAX_FEEDS;
  }
}

export function setStoredMaxFeeds(count: number): void {
  try {
    if (Number.isFinite(count) && count > 0) {
      localStorage.setItem(STORAGE_MAX_FEEDS_KEY, String(Math.floor(count)));
    }
  } catch {
    // ignore
  }
}

/** Keep only the `maxFeeds` most recently refreshed entries. */
function pruneToLimit(
  cache: Record<string, CachedFeedEntry>,
  maxFeeds: number
): Record<string, CachedFeedEntry> {
  const keys = Object.keys(cache);
  if (keys.length <= maxFeeds) return cache;
  const sortedKeys = keys.sort((a, b) => cache[b].updatedAt - cache[a].updatedAt);
  const pruned: Record<string, CachedFeedEntry> = {};
  for (const k of sortedKeys.slice(0, maxFeeds)) {
    pruned[k] = cache[k];
  }
  return pruned;
}

/**
 * Apply the configured feed limit to the stored cache straight away, so lowering
 * it in Settings takes effect immediately instead of waiting for the next save.
 * Returns the pruned cache (identical to the stored one when already within the
 * limit, in which case nothing is written).
 */
export function applyMaxFeedsLimit(): Record<string, CachedFeedEntry> {
  try {
    const cache = getCachedFeeds();
    const pruned = pruneToLimit(cache, getStoredMaxFeeds());
    if (pruned === cache) return cache;
    localStorage.setItem(STORAGE_FEEDS_CACHE_KEY, JSON.stringify(pruned));
    return pruned;
  } catch {
    try {
      return getCachedFeeds();
    } catch {
      return {};
    }
  }
}

export function getCachedFeeds(): Record<string, CachedFeedEntry> {
  try {
    const raw = localStorage.getItem(STORAGE_FEEDS_CACHE_KEY);
    const parsed = raw ? JSON.parse(raw) : {};
    const sanitized: Record<string, CachedFeedEntry> = {};
    // Set when a stored item still carries the redundant `description` copy, so
    // the compacted version is written back instead of waiting for a refresh.
    let hasRedundantDescriptionItems = false;
    for (const [key, entry] of Object.entries(parsed)) {
      if (entry && typeof entry === 'object') {
        const castEntry = entry as CachedFeedEntry;
        const rawItems = Array.isArray(castEntry.items) ? castEntry.items : [];
        if (rawItems.some(hasRedundantDescription)) hasRedundantDescriptionItems = true;
        sanitized[key] = {
          ...castEntry,
          metadata: {
            ...castEntry.metadata,
            title: toSafeString(castEntry.metadata?.title, 'RSS Feed'),
            description: toSafeString(castEntry.metadata?.description),
          },
          items: rawItems.map(sanitizeFeedItem),
        };
      }
    }
    // Collapse URLs that point at the same feed — e.g. entries saved before
    // URL normalization existed, or two spellings of the same URL — keeping the
    // most recently updated entry so a feed can never appear twice in memory.
    const deduped: Record<string, CachedFeedEntry> = {};
    const keptKeyByNormalized = new Map<string, string>();
    for (const [key, entry] of Object.entries(sanitized)) {
      const normalized = normalizeFeedUrl(key) || `raw:${key}`;
      const keptKey = keptKeyByNormalized.get(normalized);
      if (!keptKey) {
        keptKeyByNormalized.set(normalized, key);
        deduped[key] = entry;
      } else if ((entry.updatedAt || 0) > (deduped[keptKey].updatedAt || 0)) {
        delete deduped[keptKey];
        keptKeyByNormalized.set(normalized, key);
        deduped[key] = entry;
      }
    }

    // Persist the cleanup when duplicates were collapsed, or when stored items
    // still had a redundant `description` — the compaction must land on disk in a
    // single write, because every save rewrites the whole cache and a cache over
    // quota can only be brought back under it by shrinking all entries at once.
    if (
      Object.keys(deduped).length !== Object.keys(sanitized).length ||
      hasRedundantDescriptionItems
    ) {
      try {
        localStorage.setItem(STORAGE_FEEDS_CACHE_KEY, JSON.stringify(deduped));
      } catch {
        // Persisting is best-effort: keep serving the deduped entries in memory.
      }
    }

    return deduped;
  } catch {
    return {};
  }
}

/** Returns the cached entry for a URL (any equivalent spelling), or null. */
export function getCachedFeedEntry(url: string): CachedFeedEntry | null {
  if (!url) return null;
  const cache = getCachedFeeds();
  const key = findCachedFeedKey(url, cache);
  return key ? cache[key] : null;
}

/**
 * True when the cached entry is still inside the freshness window.
 * A missing entry (or one without a timestamp) is always considered stale.
 */
export function isCacheEntryFresh(
  entry: CachedFeedEntry | null | undefined,
  ttlMs: number = getStoredCacheTtlMs()
): boolean {
  if (!entry || !entry.updatedAt) return false;
  return Date.now() - entry.updatedAt < ttlMs;
}

// Set when the latest saveFeedToCache() could not persist (localStorage
// quota). The UI consumes it to warn the user instead of silently losing data.
let lastCachePersistFailed = false;

/** True once if the latest cache save failed to persist; resets on read. */
export function consumeCachePersistFailed(): boolean {
  const failed = lastCachePersistFailed;
  lastCachePersistFailed = false;
  return failed;
}

export function saveFeedToCache(
  url: string,
  metadata: FeedMetadata,
  items: FeedItem[]
): Record<string, CachedFeedEntry> {
  const persist = (candidate: Record<string, CachedFeedEntry>): boolean => {
    try {
      localStorage.setItem(STORAGE_FEEDS_CACHE_KEY, JSON.stringify(candidate));
      return true;
    } catch {
      return false;
    }
  };

  try {
    const cache = getCachedFeeds();
    // Reuse an equivalent existing key so the same feed can never be stored
    // twice under different URL spellings — duplicate entries made the same
    // article show up repeatedly in ALL Feeds and survive removal.
    const existingKey = findCachedFeedKey(url, cache);
    const cacheKey = existingKey || url;
    cache[cacheKey] = {
      url: cacheKey,
      metadata,
      items: dedupeItemsByLink(items).map((it) => ({
        // The CORS-proxy fallback path (see fetchFeed) builds items without going
        // through sanitizeFeedItem, so route them through it here to guarantee that
        // what is persisted never carries the redundant `description` copy.
        ...sanitizeFeedItem(it),
        feedTitle: it.feedTitle || metadata.title,
        // Always group items under their cache key so lookups (favicon, per-feed
        // filter) stay consistent even when the server normalized the URL.
        feedUrl: cacheKey,
      })),
      updatedAt: Date.now(),
      faviconUrl: getGoogleFaviconUrl(metadata?.link || cacheKey),
    };

    // Cap the cache so it stays performant: keep the most recently refreshed
    // feeds and drop the rest. The limit is configurable in Settings.
    const working = pruneToLimit(cache, getStoredMaxFeeds());

    if (persist(working)) return working;

    // Persist failed (usually localStorage quota). Never delete existing
    // feeds to make room: a failed refresh must not wipe the cache — keep
    // everything for this session and let the UI warn the user instead. The
    // newest changes simply won't survive a reload until space is freed.
    lastCachePersistFailed = true;
    console.warn(
      'Feed cache storage full: keeping all feeds for this session only. Delete unused feeds to free space.'
    );
    return working;
  } catch (err) {
    console.warn('Failed to save feed cache:', err);
    try {
      return getCachedFeeds();
    } catch {
      return {};
    }
  }
}

export function removeFeedFromCache(url: string): Record<string, CachedFeedEntry> {
  try {
    const cache = getCachedFeeds();
    // Remove every equivalent spelling, not just the exact key, so a feed can
    // never linger through a duplicate entry created before keys were reused.
    const target = normalizeFeedUrl(url);
    for (const key of Object.keys(cache)) {
      if (key === url || (target && normalizeFeedUrl(key) === target)) {
        delete cache[key];
      }
    }
    localStorage.setItem(STORAGE_FEEDS_CACHE_KEY, JSON.stringify(cache));
    return cache;
  } catch {
    try {
      return getCachedFeeds();
    } catch {
      return {};
    }
  }
}

export function clearFeedsCache(): void {
  try {
    localStorage.removeItem(STORAGE_FEEDS_CACHE_KEY);
  } catch {}
}

/** Replace the stored feeds cache (used by JSON backup import). */
export function replaceCachedFeeds(
  cache: Record<string, CachedFeedEntry>
): Record<string, CachedFeedEntry> {
  try {
    localStorage.setItem(STORAGE_FEEDS_CACHE_KEY, JSON.stringify(cache ?? {}));
  } catch {
    // Best effort: getCachedFeeds below still returns what is readable.
  }
  return getCachedFeeds();
}

// Google's favicon service always returns an image for a domain (falling back
// to a generic globe), which is far simpler and more reliable than parsing each
// site for <link rel="icon"> ourselves. Only the URL is stored, never the image.
const MULTI_PART_TLDS = new Set([
  'co.uk', 'org.uk', 'ac.uk', 'gov.uk', 'me.uk', 'net.uk', 'sch.uk',
  'com.au', 'net.au', 'org.au', 'edu.au', 'gov.au',
  'co.nz', 'net.nz', 'org.nz', 'govt.nz',
  'co.jp', 'ne.jp', 'or.jp', 'ac.jp', 'go.jp',
  'com.br', 'net.br', 'org.br', 'gov.br',
  'co.in', 'net.in', 'org.in', 'gov.in',
  'co.za', 'org.za', 'net.za',
  'com.mx', 'com.ar', 'com.tr', 'com.cn', 'com.hk', 'com.sg', 'com.tw',
  'co.kr', 'or.kr', 'co.id', 'co.th', 'com.my', 'com.ph', 'com.vn',
]);

/**
 * Reduce a hostname to its registrable domain so the favicon lookup targets the
 * site itself rather than a feed subdomain: `feeds.bbci.co.uk` → `bbci.co.uk`,
 * `www.theverge.com` → `theverge.com`. Bare hostnames and IPs are kept as-is.
 */
export function getRegistrableDomain(hostname: string): string {
  const host = (hostname || '').toLowerCase().replace(/^www\./, '');
  if (!host) return '';
  // IPv4 / IPv6: no domain to reduce.
  if (/^[\d.]+$/.test(host) || host.includes(':')) return host;

  const parts = host.split('.').filter(Boolean);
  if (parts.length <= 2) return parts.join('.');
  if (MULTI_PART_TLDS.has(parts.slice(-2).join('.'))) {
    return parts.slice(-3).join('.');
  }
  return parts.slice(-2).join('.');
}

/**
 * Build the Google favicon URL for a feed's website. Returns null when no
 * usable domain can be derived.
 */
export function getGoogleFaviconUrl(siteUrl?: string | null): string | null {
  const seed = (siteUrl || '').trim();
  if (!seed) return null;

  let candidate = seed;
  if (!/^https?:\/\//i.test(candidate)) candidate = `https://${candidate}`;

  try {
    const domain = getRegistrableDomain(new URL(candidate).hostname);
    if (!domain) return null;
    return `https://www.google.com/s2/favicons?domain=${encodeURIComponent(domain)}&sz=64`;
  } catch {
    return null;
  }
}

/**
 * Canonical key for an article link: lower-cased host without `www.`, no
 * fragment, no trailing slash, tracking params removed and remaining params
 * sorted. Two URLs pointing at the same article — e.g. the publisher's own feed
 * and a Google News feed whose link was rewritten by `decodeGoogleNewsLinks` —
 * collapse to the same key, while their different `id`s cannot hide the match.
 */
function canonicalLinkKey(link?: string): string {
  const raw = (link || '').trim();
  if (!raw) return '';
  try {
    const parsed = new URL(raw);
    const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
    const path = parsed.pathname.replace(/\/+$/, '');
    const params = Array.from(parsed.searchParams.entries())
      .filter(([key]) => !/^(utm_|fbclid$|gclid$|mc_|_hs|ref$|ref_)/i.test(key))
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, value]) => (value ? `${key}=${value}` : key))
      .join('&');
    return `${host}${path}${params ? `?${params}` : ''}`;
  } catch {
    // Not a parseable URL: fall back to a trimmed, case-insensitive comparison.
    return raw.replace(/[?#].*$/, '').replace(/\/+$/, '').toLowerCase();
  }
}

/**
 * Removes duplicate articles that share the same canonical link, even when
 * their `id` differs — the same story can arrive from a publisher feed and from
 * an aggregator (Google News, etc.) with its own id scheme. When two copies
 * exist, the one carrying an image is preferred; order is otherwise preserved.
 */
export function dedupeItemsByLink(items: FeedItem[]): FeedItem[] {
  const indexByKey = new Map<string, number>();
  const out: FeedItem[] = [];
  for (const item of items) {
    const key = canonicalLinkKey(item.link) || item.id || item.link;
    const existing = indexByKey.get(key);
    if (existing === undefined) {
      indexByKey.set(key, out.length);
      out.push(item);
    } else if (!out[existing].imageUrl && item.imageUrl) {
      out[existing] = item;
    }
  }
  return out;
}

/**
 * Returns all articles from all cached feeds in memory,
 * deduplicated and sorted by date in descending order (newest first).
 */
export function getAllCachedItemsSorted(cache: Record<string, CachedFeedEntry>): FeedItem[] {
  const enriched: FeedItem[] = [];

  for (const feed of Object.values(cache)) {
    for (const item of feed.items) {
      enriched.push({
        ...item,
        feedTitle: item.feedTitle || feed.metadata?.title || 'RSS Feed',
        feedUrl: item.feedUrl || feed.url,
      });
    }
  }

  const merged = dedupeItemsByLink(enriched);

  // Parse dates robustly
  const parseTime = (dateStr?: string): number => {
    if (!dateStr) return 0;
    const t = new Date(dateStr).getTime();
    return isNaN(t) ? 0 : t;
  };

  // Sort descending: newest to oldest
  merged.sort((a, b) => {
    const timeA = parseTime(a.isoDate || a.pubDate);
    const timeB = parseTime(b.isoDate || b.pubDate);
    if (timeB !== timeA) {
      return timeB - timeA;
    }
    // Secondary fallback: compare titles
    return a.title.localeCompare(b.title);
  });

  return merged;
}

