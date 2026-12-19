/* ==========================================================================
   Swipe — Decoupled Storage Adapter (Block-Based Lazy Feed + Local + Supabase)
   Aligned with supabase/schema.sql:
   - news_items (includes image JSONB)
   - profiles
   - user_preferences
   - user_interactions
   ========================================================================== */

import { CATEGORIES, clamp, extractDatePart, normalizeFeedItem } from '../utils.js';
import { DEFAULT_PREFERENCES } from '../algorithm.js';

const KEYS = {
  FEED_CACHE: 'swipe_feed_cache_v1',
  INDEX_CACHE: 'swipe_index_cache_v2',
  BLOCK_CACHE_PREFIX: 'swipe_block_v2_',
  SAVED_SNAPSHOTS: 'swipe_saved_snapshots_v1',
  PREFERENCES: 'swipe_preferences_v1',
  INTERACTIONS: 'swipe_interactions_v1'
};

const DEFAULT_PAGE_SIZE = 10;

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

function sanitizePreferences(raw) {
  const baseWeights = { ...DEFAULT_PREFERENCES.weights };
  const incomingWeights = raw?.weights && typeof raw.weights === 'object' ? raw.weights : {};

  CATEGORIES.forEach((cat) => {
    if (incomingWeights[cat.slug] !== undefined) {
      baseWeights[cat.slug] = Math.round(clamp(incomingWeights[cat.slug], 0, 100));
    }
  });

  const cleanList = (arr) =>
    Array.isArray(arr)
      ? [...new Set(arr.map((s) => String(s || '').trim()).filter(Boolean))].slice(0, 40)
      : [];

  return {
    weights: baseWeights,
    active_mode:
      typeof raw?.active_mode === 'string' && raw.active_mode.trim()
        ? raw.active_mode.trim()
        : DEFAULT_PREFERENCES.active_mode,
    custom_topics: cleanList(raw?.custom_topics),
    blocked_words: cleanList(raw?.blocked_words)
  };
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

function computeLatestDate(items) {
  let latest = '';
  items.forEach((item) => {
    const d = extractDatePart(item.published_at || item.created_at);
    if (d && d > latest) latest = d;
  });
  return latest;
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
      latest_date: computeLatestDate(items),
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
   * Loads feed index (v2 block manifest) with full resilience cascade:
   * 1. Supabase `news_items` (when configured)
   * 2. `./data/index.json` (block-by-block lazy loading)
   * 3. `./data/feed.json` (virtual blocks of 10)
   * 4. `./data/seed-items.json` (virtual blocks of 10)
   * 5. Offline localStorage cache
   */
  async function loadFeedIndex() {
    blockCache.clear();

    // 1. Supabase news_items (when configured)
    if (authService.isConfigured()) {
      try {
        const rows = await restFetch(
          '/news_items?select=*&order=published_at.desc,created_at.desc&limit=200',
          { method: 'GET' },
          false
        );
        const items = extractItems(rows);
        if (items.length > 0) {
          const updatedAt =
            items[0].created_at || items[0].published_at || new Date().toISOString();
          const { index, virtualMap } = buildVirtualIndex(items, 'supabase', updatedAt);
          currentIndex = index;
          virtualMap.forEach((slice, idx) => blockCache.set(idx, slice));
          writeJsonLocal(KEYS.FEED_CACHE, { items, updated_at: updatedAt, source: 'supabase' });
          return currentIndex;
        }
      } catch {
        // Fall through to data/index.json
      }
    }

    // 2. Primary v2 block index (`data/index.json`)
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
      // Fall through to feed.json
    }

    // 3. Fallback: `data/feed.json`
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
      // Fall through to seed-items.json
    }

    // 4. Fallback: `data/seed-items.json`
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
      // Fall through to localStorage cache
    }

    // 5. Offline localStorage fallback (cached index or legacy feed cache)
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

  /**
   * Lazily fetches a single block of 10 items and caches it in memory
   * (plus localStorage for offline revisits) so no block is requested twice.
   */
  async function loadBlockByIndex(blockIdx) {
    if (blockIdx < 0) return [];
    if (blockCache.has(blockIdx)) {
      return blockCache.get(blockIdx);
    }

    if (!currentIndex) {
      await loadFeedIndex();
      if (blockCache.has(blockIdx)) {
        return blockCache.get(blockIdx);
      }
    }

    const blockMeta = currentIndex?.blocks?.[blockIdx];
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
        // Fall back to offline localStorage block cache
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
   * Backward-compatible helper that loads block 0 via the index pipeline.
   */
  async function loadFeed() {
    const idx = await loadFeedIndex();
    const firstBlock = await loadBlockByIndex(0);
    return {
      items: firstBlock,
      updated_at: idx.updated_at,
      latest_date: idx.latest_date,
      total_items: idx.total_items,
      source: idx.source
    };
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
    return sanitizePreferences(readJsonLocal(KEYS.PREFERENCES, DEFAULT_PREFERENCES));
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
        const remote = sanitizePreferences(rows[0]);
        writeJsonLocal(KEYS.PREFERENCES, remote);
        return remote;
      }
    } catch {
      // Fall back to local
    }
    return local;
  }

  async function savePreferences(prefs) {
    const clean = sanitizePreferences(prefs);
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
        // Ignore partial sync failures if an item_id doesn't exist remotely yet
      }
    }
    return true;
  }

  return {
    loadFeedIndex,
    loadBlockByIndex,
    loadFeed,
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
