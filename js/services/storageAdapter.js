/* ==========================================================================
   Swipe — Decoupled Storage Adapter (Local-First + Optional Supabase Sync)
   Aligned with supabase/schema.sql:
   - news_items
   - profiles
   - user_preferences
   - user_interactions
   ========================================================================== */

import { CATEGORIES, clamp, normalizeFeedItem } from '../utils.js';
import { DEFAULT_PREFERENCES } from '../algorithm.js';

const KEYS = {
  FEED_CACHE: 'swipe_feed_cache_v1',
  PREFERENCES: 'swipe_preferences_v1',
  INTERACTIONS: 'swipe_interactions_v1'
};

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

export function createStorageAdapter(authService) {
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
   * 4-tier resilient feed loader:
   * 1. Supabase `news_items` (when configured)
   * 2. `./data/feed.json`
   * 3. `./data/seed-items.json`
   * 4. Local cache (`localStorage`)
   */
  async function loadFeed() {
    // 1. Supabase news_items
    if (authService.isConfigured()) {
      try {
        const rows = await restFetch(
          '/news_items?select=*&order=published_at.desc,created_at.desc&limit=60',
          { method: 'GET' },
          false
        );
        const items = extractItems(rows);
        if (items.length > 0) {
          const updatedAt = items[0].created_at || items[0].published_at || new Date().toISOString();
          writeJsonLocal(KEYS.FEED_CACHE, { items, updated_at: updatedAt, source: 'supabase' });
          return { items, updated_at: updatedAt, source: 'supabase' };
        }
      } catch {
        // Fall through to feed.json
      }
    }

    // 2. Primary daily feed JSON
    try {
      const res = await fetch('./data/feed.json', { cache: 'no-cache' });
      if (res.ok) {
        const payload = await res.json();
        const items = extractItems(payload);
        if (items.length > 0) {
          const updatedAt = payload?.updated_at || new Date().toISOString();
          writeJsonLocal(KEYS.FEED_CACHE, { items, updated_at: updatedAt, source: 'feed.json' });
          return { items, updated_at: updatedAt, source: 'feed.json' };
        }
      }
    } catch {
      // Fall through to seed-items.json
    }

    // 3. Seed items fallback
    try {
      const res = await fetch('./data/seed-items.json');
      if (res.ok) {
        const payload = await res.json();
        const items = extractItems(payload);
        if (items.length > 0) {
          const updatedAt = payload?.updated_at || '';
          writeJsonLocal(KEYS.FEED_CACHE, { items, updated_at: updatedAt, source: 'seed' });
          return { items, updated_at: updatedAt, source: 'seed' };
        }
      }
    } catch {
      // Fall through to localStorage cache
    }

    // 4. Local cache fallback
    const cached = readJsonLocal(KEYS.FEED_CACHE, null);
    const cachedItems = extractItems(cached);
    return {
      items: cachedItems,
      updated_at: cached?.updated_at || '',
      source: 'cache'
    };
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
    loadFeed,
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
