import { normalizeFeedUrl, STORAGE_FEEDS_CACHE_KEY, STORAGE_HISTORY_KEY } from './rssService';

const STORAGE_CATEGORIES_KEY = 'rss_viewer_categories_v1';
const STORAGE_FEED_CATEGORIES_KEY = 'rss_viewer_feed_categories_v1';
// Set once the first-run seeding ran, so clearing everything later does not
// silently recreate the default category.
const STORAGE_SEEDED_KEY = 'rss_viewer_default_category_seeded_v1';

/** A user-created folder used to organize followed feeds (like Feedly's lists). */
export interface FeedCategory {
  id: string;
  name: string;
  createdAt: number;
}

/**
 * Normalized feed URL → ids of the categories that feed belongs to.
 * A feed can live in several categories at once; normalized keys make the
 * mapping independent of the URL spelling used when the feed was loaded.
 */
export type FeedCategoryMap = Record<string, string[]>;

function isFeedCategory(value: unknown): value is FeedCategory {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Record<string, unknown>;
  return typeof candidate.id === 'string' && typeof candidate.name === 'string';
}

export function getCategories(): FeedCategory[] {
  try {
    const raw = localStorage.getItem(STORAGE_CATEGORIES_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isFeedCategory).map((category) => ({
      id: category.id,
      name: category.name.trim(),
      createdAt: typeof category.createdAt === 'number' ? category.createdAt : 0,
    })).filter((category) => category.name.length > 0);
  } catch {
    return [];
  }
}

function persistCategories(categories: FeedCategory[]): FeedCategory[] {
  try {
    localStorage.setItem(STORAGE_CATEGORIES_KEY, JSON.stringify(categories));
  } catch {
    // Persisting is best-effort: keep the in-memory list usable for this session.
  }
  return categories;
}

/** Replace the stored categories list (used by JSON backup import). */
export function replaceCategories(categories: FeedCategory[]): FeedCategory[] {
  const cleaned = (Array.isArray(categories) ? categories : [])
    .filter(isFeedCategory)
    .map((category) => ({
      id: category.id.trim(),
      name: category.name.trim(),
      createdAt: typeof category.createdAt === 'number' ? category.createdAt : 0,
    }))
    .filter((category) => category.id.length > 0 && category.name.length > 0);
  return persistCategories(cleaned);
}

/**
 * Create a category unless one already carries the same name (case-insensitive).
 * Returns the full, updated list.
 */
export function createCategory(name: string): FeedCategory[] {
  const trimmed = name.trim();
  const categories = getCategories();
  if (!trimmed) return categories;
  if (categories.some((category) => category.name.toLowerCase() === trimmed.toLowerCase())) {
    return categories;
  }
  return persistCategories([
    ...categories,
    {
      id: `cat_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
      name: trimmed,
      createdAt: Date.now(),
    },
  ]);
}

/**
 * Rename a category. Empty names and names already used by another category
 * (case-insensitive) are ignored. Returns the full, updated list.
 */
export function renameCategory(categoryId: string, name: string): FeedCategory[] {
  const trimmed = name.trim();
  const categories = getCategories();
  if (!trimmed) return categories;
  const target = categories.find((category) => category.id === categoryId);
  if (!target) return categories;
  if (
    categories.some(
      (category) =>
        category.id !== categoryId && category.name.toLowerCase() === trimmed.toLowerCase()
    )
  ) {
    return categories;
  }
  return persistCategories(
    categories.map((category) =>
      category.id === categoryId ? { ...category, name: trimmed } : category
    )
  );
}

/**
 * Delete a category without touching the feeds: every feed still assigned to it
 * simply loses that category (and becomes "uncategorized" if it had no other).
 * Returns the updated categories and feed→category map.
 */
export function deleteCategory(categoryId: string): {
  categories: FeedCategory[];
  feedCategories: FeedCategoryMap;
} {
  const categories = persistCategories(
    getCategories().filter((category) => category.id !== categoryId)
  );
  const currentMap = getFeedCategoryMap();
  const nextMap: FeedCategoryMap = {};
  for (const [feedUrl, ids] of Object.entries(currentMap)) {
    const remaining = ids.filter((id) => id !== categoryId);
    if (remaining.length > 0) nextMap[feedUrl] = remaining;
  }
  return { categories, feedCategories: persistFeedCategoryMap(nextMap) };
}

/**
 * Find a category by name, creating it when missing. Used when the dialog's
 * "new category" field is filled: the feed is then added to that category.
 */
export function ensureCategory(name: string): {
  categories: FeedCategory[];
  category: FeedCategory | null;
} {
  const trimmed = name.trim().toLowerCase();
  const categories = createCategory(name);
  if (!trimmed) return { categories, category: null };
  return {
    categories,
    category: categories.find((category) => category.name.toLowerCase() === trimmed) ?? null,
  };
}

export function getFeedCategoryMap(): FeedCategoryMap {
  try {
    const raw = localStorage.getItem(STORAGE_FEED_CATEGORIES_KEY);
    const parsed = raw ? JSON.parse(raw) : {};
    if (!parsed || typeof parsed !== 'object') return {};
    const map: FeedCategoryMap = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (!Array.isArray(value)) continue;
      const ids = Array.from(
        new Set(value.filter((id): id is string => typeof id === 'string' && id.length > 0))
      );
      if (ids.length > 0) map[key] = ids;
    }
    return map;
  } catch {
    return {};
  }
}

function persistFeedCategoryMap(map: FeedCategoryMap): FeedCategoryMap {
  try {
    localStorage.setItem(STORAGE_FEED_CATEGORIES_KEY, JSON.stringify(map));
  } catch {
    // Persisting is best-effort: the in-memory map still drives the UI.
  }
  return map;
}

/** Replace the stored feed → category map (used by JSON backup import). */
export function replaceFeedCategoryMap(map: FeedCategoryMap): FeedCategoryMap {
  const cleaned: FeedCategoryMap = {};
  if (!map || typeof map !== 'object') return persistFeedCategoryMap(cleaned);
  for (const [feedUrl, ids] of Object.entries(map)) {
    if (!Array.isArray(ids)) continue;
    const uniqueIds = Array.from(
      new Set(ids.filter((id): id is string => typeof id === 'string' && id.length > 0))
    );
    const key = normalizeFeedUrl(feedUrl) || feedUrl;
    if (key && uniqueIds.length > 0) cleaned[key] = uniqueIds;
  }
  return persistFeedCategoryMap(cleaned);
}

/** Category ids of a feed (empty when it is loaded but not followed anywhere). */
export function getFeedCategoryIds(
  feedUrl: string,
  map: FeedCategoryMap = getFeedCategoryMap()
): string[] {
  const key = normalizeFeedUrl(feedUrl);
  if (!key) return [];
  return map[key] ?? [];
}

/**
 * Assign a feed to the given categories (empty array = no category / unfollowed).
 * Returns the full, updated map.
 */
export function setFeedCategoryIds(feedUrl: string, categoryIds: string[]): FeedCategoryMap {
  const key = normalizeFeedUrl(feedUrl);
  const map = getFeedCategoryMap();
  if (!key) return map;

  const uniqueIds = Array.from(new Set(categoryIds));
  if (uniqueIds.length === 0) {
    delete map[key];
  } else {
    map[key] = uniqueIds;
  }
  return persistFeedCategoryMap(map);
}

/**
 * First-run onboarding: a brand-new install (no categories, no feed cache and
 * no history yet) starts with a "Tech" category holding the default sample feed
 * (The Verge), so the side panel is never an empty shell. Runs once per install
 * — the marker also stops re-seeding after the user clears everything later.
 */
export function seedDefaultCategory(defaultFeedUrl: string): void {
  try {
    if (localStorage.getItem(STORAGE_SEEDED_KEY) !== null) return;

    const isFreshInstall =
      localStorage.getItem(STORAGE_CATEGORIES_KEY) === null &&
      localStorage.getItem(STORAGE_FEEDS_CACHE_KEY) === null &&
      localStorage.getItem(STORAGE_HISTORY_KEY) === null;
    if (!isFreshInstall) return;

    const { category } = ensureCategory('Tech');
    if (category) setFeedCategoryIds(defaultFeedUrl, [category.id]);
    localStorage.setItem(STORAGE_SEEDED_KEY, '1');
  } catch {
    // Best effort: without storage the user simply starts with no category.
  }
}
