/* ==========================================================================
   Swipe — Transparent Ranking Algorithm Engine (v2: Latest-Day First + No Repeats)
   ========================================================================== */

import {
  CATEGORIES,
  CATEGORY_MAP,
  clamp,
  extractDatePart,
  normalizeText
} from './utils.js';

export const DEFAULT_WEIGHTS = {
  ia: 90,
  tecnologia: 75,
  salud: 70,
  habitos: 65,
  desarrollo: 65,
  estudios: 65
};

export const DEFAULT_PREFERENCES = {
  weights: { ...DEFAULT_WEIGHTS },
  active_mode: 'equilibrado',
  custom_topics: [],
  blocked_words: []
};

export const LIKE_DELTA = 8;
export const DISLIKE_DELTA = -12;

export const ALGORITHM_MODES = [
  {
    id: 'ia',
    name: 'Modo IA',
    shortDesc: 'Prioriza modelos, agentes y tecnología clave.',
    weights: {
      ia: 100,
      tecnologia: 85,
      estudios: 55,
      habitos: 45,
      desarrollo: 45,
      salud: 40
    }
  },
  {
    id: 'examen',
    name: 'Modo examen',
    shortDesc: 'Enfoque total en memoria, estudio y hábitos.',
    weights: {
      estudios: 100,
      habitos: 85,
      desarrollo: 70,
      salud: 65,
      ia: 50,
      tecnologia: 45
    }
  },
  {
    id: 'salud',
    name: 'Modo salud',
    shortDesc: 'Evidencia práctica de salud, mente y rutinas.',
    weights: {
      salud: 100,
      habitos: 90,
      desarrollo: 75,
      estudios: 45,
      tecnologia: 35,
      ia: 35
    }
  },
  {
    id: 'curioso',
    name: 'Modo curioso',
    shortDesc: 'Mezcla equilibrada de los 6 temas al 80 %.',
    weights: {
      ia: 80,
      tecnologia: 80,
      salud: 80,
      habitos: 80,
      desarrollo: 80,
      estudios: 80
    }
  }
];

export const ALGORITHM_MODE_MAP = Object.fromEntries(
  ALGORITHM_MODES.map((m) => [m.id, m])
);

export function createDefaultPreferences() {
  return {
    weights: { ...DEFAULT_WEIGHTS },
    active_mode: 'equilibrado',
    custom_topics: [],
    blocked_words: []
  };
}

export function applyQuickMode(preferences, modeId) {
  const mode = ALGORITHM_MODE_MAP[modeId];
  if (!mode) return preferences;
  return {
    ...preferences,
    active_mode: mode.id,
    weights: { ...mode.weights }
  };
}

export function applyWeightDelta(preferences, categorySlug, delta) {
  const catMeta = CATEGORY_MAP[categorySlug];
  if (!catMeta) {
    return {
      nextPreferences: preferences,
      oldWeight: 0,
      newWeight: 0,
      appliedDelta: 0,
      categoryLabel: categorySlug
    };
  }

  const oldWeight = Math.round(clamp(preferences.weights?.[categorySlug] ?? 50, 0, 100));
  const newWeight = Math.round(clamp(oldWeight + delta, 0, 100));
  const appliedDelta = newWeight - oldWeight;

  const nextPreferences = {
    ...preferences,
    active_mode: 'personalizado',
    weights: {
      ...preferences.weights,
      [categorySlug]: newWeight
    }
  };

  return {
    nextPreferences,
    oldWeight,
    newWeight,
    appliedDelta,
    categoryLabel: catMeta.label
  };
}

export function formatWeightAdjustmentToast(categoryLabel, delta, appliedDelta, newWeight) {
  if (appliedDelta === 0) {
    const limitLabel = delta > 0 ? 'máximo 100 %' : 'mínimo 0 %';
    return `Algoritmo ajustado: ${categoryLabel} ya está en ${limitLabel}`;
  }
  const sign = appliedDelta > 0 ? '+' : '';
  return `Algoritmo ajustado: ${categoryLabel} ${sign}${appliedDelta} % (${newWeight} %)`;
}

function buildSearchableText(item) {
  const parts = [
    item.headline,
    item.category_label,
    item.category,
    item.takeaway,
    item.source_name,
    ...(item.summary_beats || []),
    ...(item.tags || [])
  ];
  return normalizeText(parts.join(' '));
}

function parseTimestamp(iso) {
  if (!iso) return 0;
  const raw = String(iso);
  const ts = /^\d{4}-\d{2}-\d{2}$/.test(raw)
    ? Date.parse(`${raw}T12:00:00Z`)
    : Date.parse(raw);
  return Number.isNaN(ts) ? 0 : ts;
}

export function getModeDisplayLabel(modeId) {
  if (modeId === 'equilibrado') return 'Equilibrado';
  if (modeId === 'personalizado') return 'Personalizado';
  return ALGORITHM_MODE_MAP[modeId]?.name || 'Personalizado';
}

export function getTopCategory(weights = DEFAULT_WEIGHTS) {
  let best = CATEGORIES[0];
  let bestVal = -1;
  CATEGORIES.forEach((cat) => {
    const val = Number(weights?.[cat.slug] ?? 0);
    if (val > bestVal) {
      bestVal = val;
      best = cat;
    }
  });
  return { category: best, weight: Math.round(clamp(bestVal, 0, 100)) };
}

/**
 * Ranks feed items transparently based on:
 * 1. Strict priority for latest-day items (`published_at >= latestDate`) first,
 *    ordered among themselves by user's algorithm, tagged with `isNew: true`.
 * 2. Previous history items ordered by user's algorithm.
 * 3. `excludeIds` guarantees seen items in the same session are never repeated.
 */
export function rankFeed(items, preferences, interactions = {}, options = {}) {
  const prefs = preferences || createDefaultPreferences();
  const weights = prefs.weights || DEFAULT_WEIGHTS;
  const customTopics = (prefs.custom_topics || [])
    .map((raw) => ({ raw, norm: normalizeText(raw) }))
    .filter((t) => t.norm.length > 0);
  const blockedWords = (prefs.blocked_words || [])
    .map((raw) => normalizeText(raw))
    .filter(Boolean);

  const excludeSet =
    options?.excludeIds instanceof Set
      ? options.excludeIds
      : Array.isArray(options?.excludeIds)
        ? new Set(options.excludeIds)
        : null;

  const latestDateNorm = extractDatePart(options?.latestDate || '');

  // Count likes per category so past likes transparently reinforce affinity
  const likesByCategory = {};
  items.forEach((item) => {
    if (interactions[item.id]?.liked) {
      likesByCategory[item.category] = (likesByCategory[item.category] || 0) + 1;
    }
  });

  // Compute reference timestamp from newest item in batch for stable recency scoring
  const timestamps = items.map((item) => parseTimestamp(item.published_at || item.created_at));
  const maxTimestamp = timestamps.reduce((a, b) => Math.max(a, b), 0);
  const DAY_MS = 86400000;

  let blockedCount = 0;
  let excludedCount = 0;
  const scored = [];
  const localSeen = new Set();

  items.forEach((item, idx) => {
    if (!item?.id || localSeen.has(item.id)) return;
    localSeen.add(item.id);

    // Exclude already-seen session IDs to guarantee zero repetition
    if (excludeSet && excludeSet.has(item.id)) {
      excludedCount += 1;
      return;
    }

    const searchable = buildSearchableText(item);

    // 1. Hard filter for blocked words
    if (blockedWords.length > 0 && blockedWords.some((word) => searchable.includes(word))) {
      blockedCount += 1;
      return;
    }

    const catMeta = CATEGORY_MAP[item.category] || { label: item.category_label || item.category };
    const weight = Math.round(clamp(weights[item.category] ?? 50, 0, 100));

    // 2. Latest-day flag ("Nuevo")
    const itemDateNorm = extractDatePart(item.published_at || '');
    const isNew = Boolean(latestDateNorm && itemDateNorm && itemDateNorm >= latestDateNorm);

    // 3. Custom topic matches
    const matchedTopics = customTopics
      .filter((topic) => searchable.includes(topic.norm))
      .map((topic) => topic.raw);
    const topicBoost = Math.min(matchedTopics.length * 85, 130);

    // 4. Past like affinity in this category
    const catLikes = likesByCategory[item.category] || 0;
    const affinityBoost = Math.min(catLikes * 4, 16);

    // 5. Recency boost (up to +16 for latest items, decaying smoothly)
    const itemTs = timestamps[idx] || 0;
    const ageDays =
      maxTimestamp > 0 && itemTs > 0 ? Math.max(0, (maxTimestamp - itemTs) / DAY_MS) : 180;
    const recencyBoost = Math.max(0, 16 * Math.exp(-ageDays / 110));

    // 6. Direct item interaction state
    const interaction = interactions[item.id] || {};
    let interactionAdjustment = 0;
    if (interaction.disliked) interactionAdjustment = -120;
    else if (interaction.saved) interactionAdjustment = 4;

    const score = weight + topicBoost + affinityBoost + recencyBoost + interactionAdjustment;

    // Build honest, concise 1-line explanation
    let whyShown = '';
    const activeModeObj = ALGORITHM_MODE_MAP[prefs.active_mode];

    if (interaction.disliked) {
      whyShown = `Movida al final porque marcaste «No me interesa» (${catMeta.label} al ${weight} %)`;
    } else if (matchedTopics.length > 0) {
      whyShown = `Coincide con tu tema «${matchedTopics[0]}» · ${catMeta.label} al ${weight} %`;
    } else if (isNew && activeModeObj && weight >= 80) {
      whyShown = `Novedad del día · ${activeModeObj.name} (${catMeta.label} al ${weight} %)`;
    } else if (isNew) {
      whyShown = `Novedad del día · ${catMeta.label} al ${weight} % en tu algoritmo`;
    } else if (activeModeObj && weight >= 80) {
      whyShown = `${activeModeObj.name} activo · ${catMeta.label} priorizado al ${weight} %`;
    } else if (catLikes > 0 && weight >= 65) {
      whyShown = `Reforzado por tus «Me gusta» en ${catMeta.label} (${weight} %)`;
    } else if (weight >= 80) {
      whyShown = `Prioridad alta en tu algoritmo: ${catMeta.label} al ${weight} %`;
    } else if (ageDays <= 35) {
      whyShown = `Reciente en ${catMeta.label} · peso actual ${weight} %`;
    } else {
      whyShown = `Tu algoritmo tiene ${catMeta.label} al ${weight} %`;
    }

    // Strict bucket ordering:
    // 0: Latest-day pieces (always first, ordered among themselves by score)
    // 1: Historical pieces (ordered by score)
    // 2: Disliked pieces (sunk to the very end)
    const bucket = interaction.disliked ? 2 : isNew ? 0 : 1;

    scored.push({
      ...item,
      isNew,
      _bucket: bucket,
      _score: score,
      _timestamp: itemTs,
      _matchedTopics: matchedTopics,
      whyShown
    });
  });

  scored.sort((a, b) => {
    if (a._bucket !== b._bucket) return a._bucket - b._bucket;
    if (b._score !== a._score) return b._score - a._score;
    return b._timestamp - a._timestamp;
  });

  return {
    rankedItems: scored,
    blockedCount,
    excludedCount
  };
}
