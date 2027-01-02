/* ==========================================================================
   Swipe v3 — Decoupled Storage Adapter
   - Primary: Real cursor pagination via Cloudflare Worker `GET /api/feed`
              and robot telemetry via `GET /api/status`
   - Seamless Fallback: `data/index.json` + lazy `data/blocks/*.json` (10 by 10)
              and `data/status.json` (works offline & on static local servers)
   - Cloud Account Ready: Supabase Auth + PostgREST (`profiles`, `user_preferences`,
              `user_interactions`) when configured in `config/public-config.json`
   ========================================================================== */

import {
  CATEGORY_MAP,
  POLITICS_TYPES,
  extractDatePart,
  getNextScheduledSpainFallback,
  getSpainDateString,
  isPublishedWithinRange,
  normalizeContentMode,
  normalizeExplanationLevel,
  normalizeFeedItem,
  normalizeHiddenMajorStories,
  normalizeNewsRange,
  normalizePoliticsType,
  resolveContentMeta
} from '../utils.js?v=14.5';
import {
  DEFAULT_PREFERENCES,
  migratePreferences,
  rankFeed
} from '../algorithm.js?v=14.7';

const KEYS = {
  FEED_CACHE: 'swipe_feed_cache_v1',
  INDEX_CACHE: 'swipe_index_cache_v3',
  BLOCK_CACHE_PREFIX: 'swipe_block_v3_',
  SAVED_SNAPSHOTS: 'swipe_saved_snapshots_v1',
  PREFERENCES: 'swipe_preferences_v1',
  INTERACTIONS: 'swipe_interactions_v1'
};

const DEFAULT_PAGE_SIZE = 10;

function normalizePreferencesWithModes(raw) {
  const migrated = migratePreferences(raw);
  return {
    ...migrated,
    content_mode: normalizeContentMode(raw?.content_mode ?? migrated.content_mode),
    news_range: normalizeNewsRange(raw?.news_range ?? migrated.news_range)
  };
}

function readJsonLocal(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw);
    return parsed ?? fallback;
  } catch {
    return fallback;
  }
}

function writeJsonLocal(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Ignore storage quota errors in restricted browsing modes
  }
}

export async function loadPublicConfig() {
  try {
    const res = await fetch('./config/public-config.json', { cache: 'no-store' });
    if (!res.ok) return { supabaseUrl: '', supabaseAnonKey: '' };
    const data = await res.json();
    return {
      supabaseUrl: typeof data?.supabaseUrl === 'string' ? data.supabaseUrl.trim() : '',
      supabaseAnonKey:
        typeof data?.supabaseAnonKey === 'string' ? data.supabaseAnonKey.trim() : ''
    };
  } catch {
    return { supabaseUrl: '', supabaseAnonKey: '' };
  }
}

function sanitizeInteractions(raw) {
  if (!raw || typeof raw !== 'object') return {};
  const result = {};
  Object.entries(raw).forEach(([itemId, entry]) => {
    if (!itemId || !entry || typeof entry !== 'object') return;
    const liked = Boolean(entry.liked);
    const disliked = liked ? false : Boolean(entry.disliked);
    const saved = Boolean(entry.saved);
    if (liked || disliked || saved) {
      result[itemId] = {
        liked,
        disliked,
        saved,
        updated_at: entry.updated_at || new Date().toISOString()
      };
    }
  });
  return result;
}

function extractItems(payload) {
  const list = Array.isArray(payload)
    ? payload
    : Array.isArray(payload?.items)
      ? payload.items
      : [];
  return list.map(normalizeFeedItem).filter(Boolean);
}

function computeLatestNewsDate(items) {
  let latestNews = '';
  let latestAny = '';
  items.forEach((item) => {
    const d = extractDatePart(item.published_at || item.created_at);
    if (!d) return;
    if (d > latestAny) latestAny = d;
    if (item.kind !== 'evergreen' && d > latestNews) latestNews = d;
  });
  return latestNews || latestAny;
}

function buildVirtualIndex(items, source, updatedAt = '', pageSize = DEFAULT_PAGE_SIZE) {
  const blocks = [];
  const virtualMap = new Map();
  for (let i = 0; i < items.length; i += pageSize) {
    const slice = items.slice(i, i + pageSize);
    const blockIdx = blocks.length;
    const blockId = `block-${String(blockIdx + 1).padStart(4, '0')}`;
    blocks.push({
      id: blockId,
      path: null,
      count: slice.length,
      newest_date: extractDatePart(slice[0]?.published_at || ''),
      oldest_date: extractDatePart(slice[slice.length - 1]?.published_at || '')
    });
    virtualMap.set(blockIdx, slice);
  }
  return {
    index: {
      version: 2,
      source,
      updated_at: updatedAt || new Date().toISOString(),
      latest_date: computeLatestNewsDate(items),
      total_items: items.length,
      page_size: pageSize,
      blocks
    },
    virtualMap
  };
}

function sanitizeBlockPath(rawPath) {
  if (typeof rawPath !== 'string') return null;
  const trimmed = rawPath.trim().replace(/^\.?\//, '');
  if (!trimmed || trimmed.includes('..') || /^https?:\/\//i.test(trimmed)) {
    return null;
  }
  return `./${trimmed}`;
}

export function createStorageAdapter(authService) {
  let currentIndex = null;
  const blockCache = new Map();
  let lastFeedFilterKey = null;
  let workerFeedAvailable = null; // null = unknown, true = Worker live, false = static fallback

  function clearFeedCache() {
    searchArchiveCache = null;
    lastFeedFilterKey = null;
    if (typeof caches !== 'undefined' && caches?.keys) {
      caches
        .keys()
        .then((keys) =>
          Promise.all(
            keys
              .filter((k) => k.startsWith('swipe-data-'))
              .map(async (k) => {
                const c = await caches.open(k);
                const reqs = await c.keys();
                await Promise.all(
                  reqs
                    .filter((req) => {
                      try {
                        return new URL(req.url).pathname === '/api/feed';
                      } catch {
                        return false;
                      }
                    })
                    .map((req) => c.delete(req))
                );
              })
          )
        )
        .catch(() => {});
    }
  }

  async function restFetch(path, options = {}, requireAuth = false) {
    const { baseUrl, anonKey, configured } = authService.getConfig();
    if (!configured) return null;

    const headers = {
      apikey: anonKey,
      'Content-Type': 'application/json',
      ...(options.headers || {})
    };

    if (requireAuth) {
      const token = await authService.getAccessToken();
      if (!token) return null;
      headers.Authorization = `Bearer ${token}`;
    } else {
      headers.Authorization = `Bearer ${anonKey}`;
    }

    const res = await fetch(`${baseUrl}/rest/v1${path}`, {
      ...options,
      headers
    });

    if (!res.ok) {
      throw new Error(`Supabase REST error ${res.status}`);
    }

    const text = await res.text();
    if (!text) return null;
    try {
      return JSON.parse(text);
    } catch {
      return null;
    }
  }

  /**
   * Loads static block index (`data/index.json` -> `feed.json` -> `seed-items.json` -> cache).
   */
  async function loadFeedIndex() {
    if (currentIndex) return currentIndex;

    // 1. Primary v2/v3 block index (`data/index.json`)
    try {
      const res = await fetch('./data/index.json', { cache: 'no-cache' });
      if (res.ok) {
        const payload = await res.json();
        const blocks = Array.isArray(payload?.blocks)
          ? payload.blocks
              .map((b, idx) => {
                const safePath = sanitizeBlockPath(b?.path);
                if (!safePath) return null;
                return {
                  id: typeof b.id === 'string' && b.id ? b.id : `block-${idx + 1}`,
                  path: safePath,
                  count: Math.max(0, Number(b.count) || DEFAULT_PAGE_SIZE),
                  newest_date: extractDatePart(b.newest_date || ''),
                  oldest_date: extractDatePart(b.oldest_date || '')
                };
              })
              .filter(Boolean)
          : [];

        if (blocks.length > 0) {
          const totalItems =
            Number(payload.total_items) ||
            blocks.reduce((sum, b) => sum + b.count, 0);
          currentIndex = {
            version: Number(payload.version) || 2,
            source: 'index.json',
            updated_at: payload.updated_at || new Date().toISOString(),
            latest_date:
              extractDatePart(payload.latest_date || '') || blocks[0].newest_date || '',
            total_items: totalItems,
            page_size: Number(payload.page_size) || DEFAULT_PAGE_SIZE,
            blocks
          };
          writeJsonLocal(KEYS.INDEX_CACHE, currentIndex);
          return currentIndex;
        }
      }
    } catch {
      // Fall through
    }

    // 2. Fallback: `data/feed.json`
    try {
      const res = await fetch('./data/feed.json', { cache: 'no-cache' });
      if (res.ok) {
        const payload = await res.json();
        const items = extractItems(payload);
        if (items.length > 0) {
          const updatedAt = payload?.updated_at || new Date().toISOString();
          const { index, virtualMap } = buildVirtualIndex(items, 'feed.json', updatedAt);
          currentIndex = index;
          virtualMap.forEach((slice, idx) => blockCache.set(idx, slice));
          writeJsonLocal(KEYS.FEED_CACHE, { items, updated_at: updatedAt, source: 'feed.json' });
          return currentIndex;
        }
      }
    } catch {
      // Fall through
    }

    // 3. Fallback: `data/seed-items.json`
    try {
      const res = await fetch('./data/seed-items.json');
      if (res.ok) {
        const payload = await res.json();
        const items = extractItems(payload);
        if (items.length > 0) {
          const { index, virtualMap } = buildVirtualIndex(items, 'seed', payload?.updated_at || '');
          currentIndex = index;
          virtualMap.forEach((slice, idx) => blockCache.set(idx, slice));
          return currentIndex;
        }
      }
    } catch {
      // Fall through
    }

    // 4. Offline localStorage fallback
    const cachedIdx = readJsonLocal(KEYS.INDEX_CACHE, null);
    if (cachedIdx?.blocks?.length) {
      currentIndex = { ...cachedIdx, source: 'cache' };
      return currentIndex;
    }

    const cachedFeed = readJsonLocal(KEYS.FEED_CACHE, null);
    const cachedItems = extractItems(cachedFeed);
    const { index, virtualMap } = buildVirtualIndex(
      cachedItems,
      'cache',
      cachedFeed?.updated_at || ''
    );
    currentIndex = index;
    virtualMap.forEach((slice, idx) => blockCache.set(idx, slice));
    return currentIndex;
  }

  async function loadBlockByIndex(blockIdx) {
    if (blockIdx < 0) return [];
    if (blockCache.has(blockIdx)) {
      return blockCache.get(blockIdx);
    }

    const idx = await loadFeedIndex();
    if (blockCache.has(blockIdx)) {
      return blockCache.get(blockIdx);
    }

    const blockMeta = idx?.blocks?.[blockIdx];
    if (!blockMeta) return [];

    if (blockMeta.path) {
      try {
        const res = await fetch(blockMeta.path, { cache: 'no-cache' });
        if (res.ok) {
          const payload = await res.json();
          const items = extractItems(payload);
          blockCache.set(blockIdx, items);
          writeJsonLocal(`${KEYS.BLOCK_CACHE_PREFIX}${blockMeta.id}`, items);
          return items;
        }
      } catch {
        // Fall through to localStorage cache
      }

      const cachedBlock = readJsonLocal(`${KEYS.BLOCK_CACHE_PREFIX}${blockMeta.id}`, null);
      const cachedItems = extractItems(cachedBlock);
      if (cachedItems.length > 0) {
        blockCache.set(blockIdx, cachedItems);
        return cachedItems;
      }
    }

    blockCache.set(blockIdx, []);
    return [];
  }

  /**
   * Primary v3 cursor-based feed loader:
   * - Calls `GET /api/feed?limit=10&cursor=...&weights=...&custom=...&blocked=...`
   *   when Cloudflare Worker is live (D1 or Assets).
   * - Transparently falls back to `data/index.json` + lazy `data/blocks/*.json`
   *   (10 by 10, ranked locally with identical latest-day + algorithm rules)
   *   when running on a static server or offline.
   */
  async function fetchFeedPage({
    limit = DEFAULT_PAGE_SIZE,
    cursor = null,
    preferences = DEFAULT_PREFERENCES,
    interactions = {},
    excludeIds = null,
    seed = null,
    seenIds = null,
    lastFirstId = ''
  } = {}) {
    const cleanPrefs = normalizePreferencesWithModes(preferences);
    const contentMode = normalizeContentMode(cleanPrefs.content_mode);
    const newsRange = normalizeNewsRange(cleanPrefs.news_range);
    const explanationLevel = normalizeExplanationLevel(cleanPrefs.explanation_level);
    const filterKey = `${contentMode}:${newsRange}:${explanationLevel}`;
    if (lastFeedFilterKey && lastFeedFilterKey !== filterKey) {
      clearFeedCache();
    }
    lastFeedFilterKey = filterKey;

    // 1. Try Cloudflare Worker `GET /api/feed` unless already detected unavailable
    if (workerFeedAvailable !== false) {
      try {
        const params = new URLSearchParams();
        params.set('limit', String(limit));
        params.set('content_mode', contentMode);
        params.set('news_range', newsRange);
        params.set('level', explanationLevel);
        if (cursor && typeof cursor === 'string' && !cursor.startsWith('block:')) {
          params.set('cursor', cursor);
        }
        if (Number.isFinite(Number(seed)) && Number(seed) > 0) {
          params.set('seed', String(Math.floor(Number(seed))));
        }
        if (lastFirstId && typeof lastFirstId === 'string' && !cursor) {
          params.set('last_first', lastFirstId.trim());
        }
        const seenList = seenIds instanceof Set
          ? Array.from(seenIds)
          : Array.isArray(seenIds)
            ? seenIds
            : [];
        if (seenList.length > 0) {
          params.set('seen', seenList.slice(-120).join(','));
        }
        params.set('weights', JSON.stringify(cleanPrefs.weights));
        const isFilteringPolitics =
          Array.isArray(cleanPrefs.politics_types) &&
          cleanPrefs.politics_types.length > 0 &&
          cleanPrefs.politics_types.length < POLITICS_TYPES.length;
        if (isFilteringPolitics) {
          params.set('politics_types', cleanPrefs.politics_types.join(','));
        }
        if (cleanPrefs.custom_topics.length > 0) {
          params.set('custom', cleanPrefs.custom_topics.join(','));
        }
        if (cleanPrefs.blocked_words.length > 0) {
          params.set('blocked', cleanPrefs.blocked_words.join(','));
        }

        const likedIds = [];
        const dislikedIds = [];
        Object.entries(interactions || {}).forEach(([id, entry]) => {
          if (entry?.liked) likedIds.push(id);
          else if (entry?.disliked) dislikedIds.push(id);
        });
        if (likedIds.length > 0) params.set('liked', likedIds.slice(0, 60).join(','));
        if (dislikedIds.length > 0) params.set('disliked', dislikedIds.slice(0, 60).join(','));

        // Only send explicit exclude on initial page when not walking a deterministic cursor
        if (!cursor && excludeIds && excludeIds.size > 0) {
          params.set('exclude', Array.from(excludeIds).slice(0, 80).join(','));
        }
        params.set('mode', cleanPrefs.active_mode);

        const res = await fetch(`/api/feed?${params.toString()}`, {
          cache: 'no-store',
          headers: { Accept: 'application/json' }
        });

        const ct = res.headers.get('content-type') || '';
        if (res.ok && ct.includes('application/json')) {
          const payload = await res.json();
          if (payload && Array.isArray(payload.items)) {
            workerFeedAvailable = true;
            const spainToday =
              extractDatePart(payload.feed_meta?.spain_today || '') || getSpainDateString(0);
            const spainYesterday =
              extractDatePart(payload.feed_meta?.spain_yesterday || '') || getSpainDateString(-1);
            const rawWindowDays = Number(payload.feed_meta?.daily_window_days || 1);
            const dailyWindowDays =
              Number.isFinite(rawWindowDays) && rawWindowDays > 1
                ? Math.min(3, Math.trunc(rawWindowDays))
                : 1;
            const dailyWindowStart =
              dailyWindowDays > 1 ? getSpainDateString(-dailyWindowDays) : spainYesterday;
            const activePolSet = isFilteringPolitics
              ? new Set(cleanPrefs.politics_types)
              : null;
            const items = payload.items
              .map(normalizeFeedItem)
              .filter((it) => {
                if (!it) return false;
                if (activePolSet && it.category === 'politica') {
                  const pt = normalizePoliticsType(it.politics_type || it.politics?.type || '');
                  if (pt && !activePolSet.has(pt)) return false;
                }
                if (contentMode === 'curiosidades') {
                  if (it.kind !== 'evergreen') {
                    return false;
                  }
                } else if (contentMode === 'nuevas') {
                  if (newsRange === 'diarias') {
                    const pubDate = extractDatePart(it.published_at);
                    if (
                      it.kind !== 'news' ||
                      !pubDate ||
                      pubDate > spainYesterday ||
                      pubDate < dailyWindowStart
                    ) {
                      return false;
                    }
                  } else {
                    if (
                      it.kind !== 'news' ||
                      !isPublishedWithinRange(it.published_at, newsRange, { spainToday, spainYesterday })
                    ) {
                      return false;
                    }
                  }
                }
                return true;
              })
              .map((it) => {
                const meta = resolveContentMeta(it, { spainToday, spainYesterday });
                return {
                  ...it,
                  content_type: meta.content_type,
                  content_type_label: meta.content_type_label,
                  ingested_at: meta.ingested_at || it.ingested_at || '',
                  is_new: meta.is_new,
                  isNew: meta.is_new,
                  is_breakthrough: Boolean(it.is_breakthrough)
                };
              });
            const rawFeedMeta =
              payload.feed_meta && typeof payload.feed_meta === 'object' ? payload.feed_meta : {};
            const hiddenMajorStories =
              contentMode === 'curiosidades'
                ? []
                : normalizeHiddenMajorStories(rawFeedMeta.hidden_major_stories);
            const rawHiddenCount =
              contentMode === 'curiosidades' ? 0 : Number(rawFeedMeta.hidden_major_count);
            const hiddenMajorCount = Number.isFinite(rawHiddenCount) && rawHiddenCount >= 0
              ? Math.max(hiddenMajorStories.length, Math.trunc(rawHiddenCount))
              : hiddenMajorStories.length;

            return {
              items,
              next_cursor: payload.next_cursor || null,
              has_more: Boolean(payload.has_more),
              total_count: Number.isFinite(Number(payload.total_count))
                ? Number(payload.total_count)
                : items.length,
              latest_date: extractDatePart(payload.latest_date || ''),
              storage_mode: payload.storage_mode || 'assets',
              last_run: payload.last_run || null,
              feed_meta: {
                ...rawFeedMeta,
                content_mode: rawFeedMeta.content_mode || contentMode,
                news_range: rawFeedMeta.news_range || newsRange,
                level: rawFeedMeta.level || explanationLevel,
                spain_today: spainToday,
                spain_yesterday: spainYesterday,
                hidden_major_count: hiddenMajorCount,
                hidden_major_stories: hiddenMajorStories
              },
              source: 'api'
            };
          }
        }
        workerFeedAvailable = false;
      } catch {
        workerFeedAvailable = false;
      }
    }

    // 2. Static / Offline Block Fallback (`data/index.json` + lazy `data/blocks/*.json`)
    const index = await loadFeedIndex();
    const totalBlocks = index.blocks.length;
    let startBlockIdx = 0;
    if (typeof cursor === 'string' && cursor.startsWith('block:')) {
      const parsed = Number.parseInt(cursor.slice(6), 10);
      if (Number.isFinite(parsed) && parsed >= 0) startBlockIdx = parsed;
    }

    const spainToday = getSpainDateString(0);
    const spainYesterday = getSpainDateString(-1);
    const collected = [];
    const hiddenMajorPool = [];
    const seenHiddenMajorIds = new Set();
    let blockedTotal = 0;
    let nextBlockIdx = startBlockIdx;

    while (nextBlockIdx < totalBlocks && collected.length === 0) {
      const blockItems = await loadBlockByIndex(nextBlockIdx);
      nextBlockIdx += 1;

      if (contentMode !== 'curiosidades') {
        blockItems.forEach((it) => {
          if (!it?.id || seenHiddenMajorIds.has(it.id)) return;
          const catWeight = Number(cleanPrefs.weights?.[it.category] ?? 0);
          if (catWeight > 0) return;
          if (it.importance_tier !== 'major') return;
          if (contentMode === 'nuevas') {
            if (newsRange === 'diarias') {
              if (it.kind !== 'news' || extractDatePart(it.published_at) !== spainYesterday) return;
            } else if (
              it.kind !== 'news' ||
              !isPublishedWithinRange(it.published_at, newsRange, { spainToday, spainYesterday })
            ) {
              return;
            }
          }
          seenHiddenMajorIds.add(it.id);
          hiddenMajorPool.push({
            id: it.id,
            headline: it.headline,
            category: it.category,
            category_label: it.category_label || CATEGORY_MAP[it.category]?.label || it.category,
            published_at: extractDatePart(it.published_at || ''),
            source_name: it.source_name || '',
            importance_score: it.importance_score ?? 82,
            importance_reason: it.importance_reason || ''
          });
        });
      }

      const rankInputItems =
        contentMode === 'curiosidades'
          ? blockItems.filter((it) => it && it.kind === 'evergreen')
          : blockItems;
      const rankMode = contentMode === 'curiosidades' ? 'todas' : contentMode;

      const { rankedItems, blockedCount } = rankFeed(
        rankInputItems,
        cleanPrefs,
        interactions,
        {
          contentMode: rankMode,
          newsRange,
          spainToday,
          spainYesterday,
          latestDate: index.latest_date,
          excludeIds
        }
      );
      blockedTotal += blockedCount;
      collected.push(...rankedItems);
    }

    hiddenMajorPool.sort((a, b) => (Number(b.importance_score) || 0) - (Number(a.importance_score) || 0));
    const fallbackHiddenStories = normalizeHiddenMajorStories(hiddenMajorPool);

    const hasMore = nextBlockIdx < totalBlocks;
    return {
      items: collected,
      next_cursor: hasMore ? `block:${nextBlockIdx}` : null,
      has_more: hasMore,
      total_count:
        contentMode === 'todas'
          ? Math.max(index.total_items - blockedTotal, collected.length)
          : collected.length,
      latest_date: index.latest_date,
      storage_mode: 'assets',
      last_run: null,
      blocked_count: blockedTotal,
      feed_meta: {
        content_mode: contentMode,
        news_range: newsRange,
        level: explanationLevel,
        spain_today: spainToday,
        spain_yesterday: spainYesterday,
        hidden_major_count: hiddenMajorPool.length,
        hidden_major_stories: fallbackHiddenStories
      },
      source: index.source
    };
  }

  /**
   * Robot status endpoint is disabled (403) — status is sent daily by private email.
   */
  async function loadRobotStatus() {
    return null;
  }

  function loadSavedSnapshots() {
    const raw = readJsonLocal(KEYS.SAVED_SNAPSHOTS, {});
    if (!raw || typeof raw !== 'object') return {};
    const out = {};
    Object.entries(raw).forEach(([id, item]) => {
      const normalized = normalizeFeedItem(item);
      if (normalized) out[id] = normalized;
    });
    return out;
  }

  function saveItemSnapshot(item, isSaved) {
    if (!item?.id) return;
    const snapshots = loadSavedSnapshots();
    if (isSaved) {
      snapshots[item.id] = item;
    } else {
      delete snapshots[item.id];
    }
    writeJsonLocal(KEYS.SAVED_SNAPSHOTS, snapshots);
  }

  function loadLocalPreferences() {
    const raw = readJsonLocal(KEYS.PREFERENCES, DEFAULT_PREFERENCES);
    const migrated = normalizePreferencesWithModes(raw);
    writeJsonLocal(KEYS.PREFERENCES, migrated);
    return migrated;
  }

  function loadLocalInteractions() {
    return sanitizeInteractions(readJsonLocal(KEYS.INTERACTIONS, {}));
  }

  async function loadPreferences() {
    const local = loadLocalPreferences();
    const user = authService.getUser();
    if (!authService.isConfigured() || !user) return local;

    try {
      const rows = await restFetch(
        `/user_preferences?user_id=eq.${encodeURIComponent(user.id)}&select=*&limit=1`,
        { method: 'GET' },
        true
      );
      if (Array.isArray(rows) && rows.length > 0) {
        const mergedRemote = {
          ...rows[0],
          politics_types: rows[0]?.politics_types ?? local.politics_types,
          content_mode: rows[0]?.content_mode ?? local.content_mode,
          news_range: rows[0]?.news_range ?? local.news_range,
          explanation_level: rows[0]?.explanation_level ?? local.explanation_level
        };
        const remote = normalizePreferencesWithModes(mergedRemote);
        writeJsonLocal(KEYS.PREFERENCES, remote);
        return remote;
      }
    } catch {
      // Fall back to local
    }
    return local;
  }

  async function savePreferences(prefs) {
    const clean = normalizePreferencesWithModes(prefs);
    writeJsonLocal(KEYS.PREFERENCES, clean);

    const user = authService.getUser();
    if (!authService.isConfigured() || !user) return clean;

    try {
      await restFetch(
        '/user_preferences?on_conflict=user_id',
        {
          method: 'POST',
          headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
          body: JSON.stringify({
            user_id: user.id,
            weights: clean.weights,
            active_mode: clean.active_mode,
            custom_topics: clean.custom_topics,
            blocked_words: clean.blocked_words
          })
        },
        true
      );
    } catch {
      // Local copy already saved
    }
    return clean;
  }

  async function loadInteractions() {
    const local = loadLocalInteractions();
    const user = authService.getUser();
    if (!authService.isConfigured() || !user) return local;

    try {
      const rows = await restFetch(
        `/user_interactions?user_id=eq.${encodeURIComponent(user.id)}&select=item_id,liked,disliked,saved,updated_at`,
        { method: 'GET' },
        true
      );
      if (Array.isArray(rows)) {
        const mapped = {};
        rows.forEach((row) => {
          if (!row?.item_id) return;
          mapped[row.item_id] = {
            liked: Boolean(row.liked),
            disliked: row.liked ? false : Boolean(row.disliked),
            saved: Boolean(row.saved),
            updated_at: row.updated_at || new Date().toISOString()
          };
        });
        const clean = sanitizeInteractions(mapped);
        writeJsonLocal(KEYS.INTERACTIONS, clean);
        return clean;
      }
    } catch {
      // Fall back to local
    }
    return local;
  }

  async function saveInteraction(itemId, nextEntry, allInteractions) {
    const cleanAll = sanitizeInteractions(allInteractions);
    writeJsonLocal(KEYS.INTERACTIONS, cleanAll);

    const user = authService.getUser();
    if (!authService.isConfigured() || !user || !itemId) return;

    const liked = Boolean(nextEntry?.liked);
    const disliked = liked ? false : Boolean(nextEntry?.disliked);
    const saved = Boolean(nextEntry?.saved);

    try {
      await restFetch(
        '/user_interactions?on_conflict=user_id,item_id',
        {
          method: 'POST',
          headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
          body: JSON.stringify({
            user_id: user.id,
            item_id: itemId,
            liked,
            disliked,
            saved
          })
        },
        true
      );
    } catch {
      // Local state remains consistent even offline
    }
  }

  async function loadProfile() {
    const user = authService.getUser();
    if (!authService.isConfigured() || !user) return null;

    try {
      const rows = await restFetch(
        `/profiles?id=eq.${encodeURIComponent(user.id)}&select=id,email,display_name,plan,plan_status,created_at&limit=1`,
        { method: 'GET' },
        true
      );
      if (Array.isArray(rows) && rows.length > 0) {
        return rows[0];
      }
    } catch {
      // Fallback to auth metadata
    }
    return {
      id: user.id,
      email: user.email || '',
      display_name: user.user_metadata?.display_name || (user.email || '').split('@')[0],
      plan: 'free',
      plan_status: 'active'
    };
  }

  async function syncAllToCloud(preferences, interactions) {
    const user = authService.getUser();
    if (!authService.isConfigured() || !user) return false;
    await savePreferences(preferences);
    const entries = Object.entries(sanitizeInteractions(interactions));
    if (entries.length > 0) {
      const payload = entries.map(([itemId, entry]) => ({
        user_id: user.id,
        item_id: itemId,
        liked: Boolean(entry.liked),
        disliked: entry.liked ? false : Boolean(entry.disliked),
        saved: Boolean(entry.saved)
      }));
      try {
        await restFetch(
          '/user_interactions?on_conflict=user_id,item_id',
          {
            method: 'POST',
            headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
            body: JSON.stringify(payload)
          },
          true
        );
      } catch {
        // Ignore partial sync failures
      }
    }
    return true;
  }

  /**
   * Loads the full archive for the Search view without altering
   * the feed's active cursor pagination state.
   */
  let searchArchiveCache = null;
  async function loadAllSearchableItems() {
    if (Array.isArray(searchArchiveCache) && searchArchiveCache.length > 0) {
      return searchArchiveCache;
    }

    const byId = new Map();

    // 1. Primary: Load all live D1 articles via paginated `/api/feed?limit=30&content_mode=todas`
    if (workerFeedAvailable !== false) {
      try {
        let cursor = null;
        let pages = 0;
        while (pages < 10) {
          pages += 1;
          const params = new URLSearchParams({ limit: '30', content_mode: 'todas' });
          if (cursor) params.set('cursor', cursor);
          const res = await fetch(`/api/feed?${params.toString()}`, {
            cache: 'no-store',
            headers: { Accept: 'application/json' }
          });
          const ct = res.headers.get('content-type') || '';
          if (!res.ok || !ct.includes('application/json')) break;
          const payload = await res.json();
          if (!payload || !Array.isArray(payload.items)) break;
          const spainToday =
            extractDatePart(payload.feed_meta?.spain_today || '') || getSpainDateString(0);
          const spainYesterday =
            extractDatePart(payload.feed_meta?.spain_yesterday || '') || getSpainDateString(-1);
          payload.items.map(normalizeFeedItem).filter(Boolean).forEach((item) => {
            if (!item?.id || byId.has(item.id)) return;
            const meta = resolveContentMeta(item, { spainToday, spainYesterday });
            byId.set(item.id, {
              ...item,
              content_type: meta.content_type,
              content_type_label: meta.content_type_label,
              ingested_at: meta.ingested_at || item.ingested_at || '',
              is_new: meta.is_new,
              isNew: meta.is_new
            });
          });
          if (!payload.has_more || !payload.next_cursor) break;
          cursor = payload.next_cursor;
        }
      } catch {
        // Fall through to static blocks
      }
    }

    // 2. Fallback: Static blocks if Worker API returned nothing
    if (byId.size === 0) {
      const index = await loadFeedIndex();
      const totalBlocks = index?.blocks?.length || 0;
      const spainToday = getSpainDateString(0);
      const spainYesterday = getSpainDateString(-1);

      for (let i = 0; i < totalBlocks; i += 1) {
        const items = await loadBlockByIndex(i);
        items.forEach((item) => {
          if (!item?.id || byId.has(item.id)) return;
          const meta = resolveContentMeta(item, { spainToday, spainYesterday });
          byId.set(item.id, {
            ...item,
            content_type: meta.content_type,
            content_type_label: meta.content_type_label,
            ingested_at: meta.ingested_at || item.ingested_at || '',
            is_new: meta.is_new,
            isNew: meta.is_new
          });
        });
      }
    }

    searchArchiveCache = Array.from(byId.values());
    return searchArchiveCache;
  }

  /**
   * Fetches a single article by id for the active explanation level without altering
   * feed weights or pagination. Falls back to the searchable pool if offline/static.
   */
  async function fetchArticleById(articleId, { level = 'normal', fallbackMeta = null } = {}) {
    const cleanId = typeof articleId === 'string' ? articleId.trim() : '';
    if (!cleanId) return null;
    const cleanLevel = normalizeExplanationLevel(level);
    const spainToday = getSpainDateString(0);
    const spainYesterday = getSpainDateString(-1);

    if (workerFeedAvailable !== false) {
      try {
        const res = await fetch(
          `/api/article/${encodeURIComponent(cleanId)}/level?level=${encodeURIComponent(cleanLevel)}`,
          { cache: 'no-store', headers: { Accept: 'application/json' } }
        );
        const ct = res.headers.get('content-type') || '';
        if (res.ok && ct.includes('application/json')) {
          const data = await res.json();
          if (data?.ok) {
            const derivedBeats =
              Array.isArray(data.summary_beats) && data.summary_beats.length > 0
                ? data.summary_beats
                : Array.isArray(data.study?.summary_sentences) &&
                    data.study.summary_sentences.length > 0
                  ? data.study.summary_sentences
                  : Array.isArray(data.explainer?.scenes) && data.explainer.scenes.length > 0
                    ? data.explainer.scenes
                        .map(
                          (s) =>
                            (typeof s?.subtitle === 'string' && s.subtitle.trim()) ||
                            (typeof s?.voice_text === 'string' && s.voice_text.trim()) ||
                            ''
                        )
                        .filter(Boolean)
                        .slice(0, 6)
                    : [
                        fallbackMeta?.importance_reason ||
                          data.headline ||
                          fallbackMeta?.headline ||
                          'Noticia destacada'
                      ];

            const normalized = normalizeFeedItem({
              id: data.article_id || cleanId,
              kind: data.kind || fallbackMeta?.kind || 'news',
              category: data.category || fallbackMeta?.category || 'ia',
              headline: data.headline || fallbackMeta?.headline || '',
              summary_beats: derivedBeats,
              takeaway: data.takeaway || derivedBeats[derivedBeats.length - 1] || '',
              source_name: data.source_name || fallbackMeta?.source_name || 'Fuente verificada',
              source_url: data.source_url || fallbackMeta?.source_url || 'https://swipe.es/',
              published_at: data.published_at || fallbackMeta?.published_at || '',
              ingested_at: data.ingested_at || fallbackMeta?.ingested_at || '',
              politics_type: data.politics_type || fallbackMeta?.politics_type || null,
              politics: data.politics || fallbackMeta?.politics || null,
              voice_name: data.voice_name || '',
              explainer: data.explainer || null,
              study: data.study || null,
              audio_sync: data.audio_sync || null,
              explanation_level: data.level || cleanLevel,
              is_breakthrough: Boolean(data.is_breakthrough ?? fallbackMeta?.is_breakthrough),
              importance_score: data.importance_score ?? fallbackMeta?.importance_score,
              importance_tier: data.importance_tier || fallbackMeta?.importance_tier || 'major',
              importance_reason: data.importance_reason || fallbackMeta?.importance_reason || ''
            });

            if (normalized) {
              const meta = resolveContentMeta(normalized, { spainToday, spainYesterday });
              return {
                ...normalized,
                content_type: meta.content_type,
                content_type_label: meta.content_type_label,
                ingested_at: meta.ingested_at || normalized.ingested_at || '',
                is_new: meta.is_new,
                isNew: meta.is_new
              };
            }
          }
        }
      } catch {
        // Fall through to searchable pool fallback
      }
    }

    try {
      const pool = await loadAllSearchableItems();
      const found = pool.find((it) => it?.id === cleanId) || null;
      if (found) return found;
    } catch {
      // ignore
    }
    return null;
  }

  return {
    fetchFeedPage,
    fetchArticleById,
    clearFeedCache,
    loadFeedIndex,
    loadBlockByIndex,
    loadAllSearchableItems,
    loadRobotStatus,
    loadSavedSnapshots,
    saveItemSnapshot,
    loadLocalPreferences,
    loadLocalInteractions,
    loadPreferences,
    savePreferences,
    loadInteractions,
    saveInteraction,
    loadProfile,
    syncAllToCloud
  };
}
