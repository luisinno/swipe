/* ==========================================================================
   Swipe v3 — Transparent Ranking Algorithm Engine (17 Categories + 6 Modes)
   ========================================================================== */

import {
  CATEGORIES,
  CATEGORY_MAP,
  LEGACY_CATEGORY_MAP,
  POLITICS_TYPES,
  VALID_POLITICS_TYPE_SLUGS,
  clamp,
  extractDatePart,
  getSpainDateString,
  isPublishedWithinRange,
  normalizeCategorySlug,
  normalizeContentMode,
  normalizeExplanationLevel,
  normalizeNewsRange,
  normalizePoliticsType,
  normalizeText,
  resolveContentMeta
} from './utils.js?v=14.3';

export const ALL_POLITICS_TYPE_SLUGS = POLITICS_TYPES.map((t) => t.slug);

function distributeLargestRemainder(keys, rawShares, targetSum = 100) {
  const result = {};
  if (!keys.length) return result;
  const totalRaw = rawShares.reduce((s, v) => s + Math.max(0, Number(v) || 0), 0);
  const safeTarget = Math.max(0, Math.round(targetSum));
  const scaled = keys.map((k, i) => {
    const exact = totalRaw > 0
      ? (Math.max(0, Number(rawShares[i]) || 0) / totalRaw) * safeTarget
      : safeTarget / keys.length;
    const base = Math.floor(exact);
    return { key: k, base, rem: exact - base };
  });
  let used = scaled.reduce((s, x) => s + x.base, 0);
  let left = safeTarget - used;
  scaled
    .slice()
    .sort((a, b) => b.rem - a.rem || a.key.localeCompare(b.key))
    .forEach((x) => {
      if (left > 0) {
        x.base += 1;
        left -= 1;
      }
    });
  scaled.forEach((x) => {
    result[x.key] = x.base;
  });
  return result;
}

export function normalizeWeightsTo100(rawWeights = {}) {
  const allSlugs = CATEGORIES.map((c) => c.slug);
  const rawVals = allSlugs.map((slug) => Math.max(0, Number(rawWeights?.[slug]) || 0));
  const sum = rawVals.reduce((a, b) => a + b, 0);
  const out = {};
  if (sum <= 0) {
    const eq = distributeLargestRemainder(allSlugs, allSlugs.map(() => 1), 100);
    allSlugs.forEach((s) => { out[s] = eq[s]; });
    return out;
  }
  const activeSlugs = [];
  const activeVals = [];
  allSlugs.forEach((s, i) => {
    if (rawVals[i] > 0) {
      activeSlugs.push(s);
      activeVals.push(rawVals[i]);
    } else {
      out[s] = 0;
    }
  });
  const dist = distributeLargestRemainder(activeSlugs, activeVals, 100);
  activeSlugs.forEach((s) => { out[s] = dist[s]; });
  return out;
}

export function rebalanceWeightsTo100(currentWeights, changedSlug, rawTargetVal) {
  const allSlugs = CATEGORIES.map((c) => c.slug);
  const cur = normalizeWeightsTo100(currentWeights || DEFAULT_WEIGHTS);
  if (!allSlugs.includes(changedSlug)) return cur;

  const targetVal = Math.round(clamp(Number(rawTargetVal), 0, 100));
  const next = {};
  next[changedSlug] = targetVal;

  if (targetVal >= 100) {
    allSlugs.forEach((s) => {
      if (s !== changedSlug) next[s] = 0;
    });
    return next;
  }

  const rem = 100 - targetVal;
  const otherSlugs = allSlugs.filter((s) => s !== changedSlug);
  const activeOthers = otherSlugs.filter((s) => (cur[s] || 0) > 0);
  if (activeOthers.length > 0) {
    otherSlugs.forEach((s) => { next[s] = 0; });
    const dist = distributeLargestRemainder(
      activeOthers,
      activeOthers.map((s) => cur[s]),
      rem
    );
    activeOthers.forEach((s) => { next[s] = dist[s]; });
  } else {
    const dist = distributeLargestRemainder(
      otherSlugs,
      otherSlugs.map(() => 1),
      rem
    );
    otherSlugs.forEach((s) => { next[s] = dist[s]; });
  }
  return next;
}

export function setSingleCategoryWeight(slug) {
  const next = {};
  CATEGORIES.forEach((c) => {
    next[c.slug] = c.slug === slug ? 100 : 0;
  });
  return next;
}

export function equalizeAllWeights() {
  const allSlugs = CATEGORIES.map((c) => c.slug);
  return distributeLargestRemainder(allSlugs, allSlugs.map(() => 1), 100);
}

export const DEFAULT_WEIGHTS = normalizeWeightsTo100(
  Object.fromEntries(CATEGORIES.map((c) => [c.slug, c.defaultWeight]))
);

export const DEFAULT_PREFERENCES = {
  weights: { ...DEFAULT_WEIGHTS },
  politics_types: [...ALL_POLITICS_TYPE_SLUGS],
  content_mode: 'nuevas', // 'nuevas' | 'curiosidades' | 'todas'
  news_range: 'diarias', // 'diarias' | 'semanales' | 'mensuales'
  active_mode: 'equilibrado',
  custom_topics: [],
  blocked_words: [],
  consumption_mode: 'video', // 'video' | 'text'
  explanation_level: 'normal', // 'superficial' | 'normal' | 'tecnico'
  voice_preference: 'varied', // 'varied' | 'Kore' | 'Puck' | 'Aoede' | 'Charon' | 'Sulafat' | 'Fenrir'
  voice_language: 'es-ES',
  playback_speed: 1, // 0.25 .. 5.0
  onboarding_completed: false
};

export const LIKE_DELTA = 8;
export const DISLIKE_DELTA = -12;

function buildModeWeights(overrides, base = 42) {
  const weights = {};
  CATEGORIES.forEach((cat) => {
    weights[cat.slug] = overrides[cat.slug] ?? base;
  });
  return weights;
}

export const ALGORITHM_MODES = [
  {
    id: 'ia_tech',
    name: 'Modo IA y Tech',
    shortDesc: 'Prioriza IA, matemáticas, ciencia y productividad.',
    weights: buildModeWeights({
      ia: 100,
      matematicas: 88,
      ciencia: 88,
      productividad: 82,
      estudios: 68,
      economia: 60,
      curiosidades: 58
    }, 38)
  },
  {
    id: 'examen',
    name: 'Modo examen',
    shortDesc: 'Estudios, matemáticas, idiomas, productividad e historia.',
    weights: buildModeWeights({
      estudios: 100,
      matematicas: 92,
      idiomas: 90,
      productividad: 88,
      historia: 84,
      ciencia: 72,
      psicologia: 64
    }, 35)
  },
  {
    id: 'salud_deporte',
    name: 'Modo salud y deporte',
    shortDesc: 'Cuerpo, hábitos, ejercicio y psicología práctica.',
    weights: buildModeWeights({
      salud: 100,
      deporte: 95,
      psicologia: 86,
      productividad: 68,
      ciencia: 64
    }, 36)
  },
  {
    id: 'cultura_arte',
    name: 'Modo cultura y arte',
    shortDesc: 'Cine, música, historia, filosofía y geografía.',
    weights: buildModeWeights({
      cine: 96,
      musica: 96,
      historia: 92,
      filosofia: 88,
      geografia: 86,
      idiomas: 72,
      curiosidades: 72
    }, 36)
  },
  {
    id: 'mente_dinero',
    name: 'Modo mente y dinero',
    shortDesc: 'Economía, psicología, productividad y filosofía.',
    weights: buildModeWeights({
      economia: 100,
      psicologia: 94,
      productividad: 90,
      filosofia: 85,
      ia: 70,
      historia: 64
    }, 36)
  },
  {
    id: 'curioso',
    name: 'Modo curioso',
    shortDesc: `Mezcla alta y equilibrada de los ${CATEGORIES.length} temas.`,
    weights: buildModeWeights({}, 82)
  }
];

export const ALGORITHM_MODE_MAP = Object.fromEntries(
  ALGORITHM_MODES.map((m) => [m.id, m])
);

const LEGACY_MODE_MAP = {
  ia: 'ia_tech',
  salud: 'salud_deporte'
};

export function createDefaultPreferences() {
  return {
    weights: { ...DEFAULT_WEIGHTS },
    politics_types: [...ALL_POLITICS_TYPE_SLUGS],
    content_mode: 'nuevas',
    news_range: 'diarias',
    active_mode: 'equilibrado',
    custom_topics: [],
    blocked_words: [],
    consumption_mode: 'video',
    explanation_level: 'normal',
    voice_preference: 'varied',
    voice_language: 'es-ES',
    playback_speed: 1,
    onboarding_completed: false
  };
}

/**
 * Cleanly migrates saved v1/v2/v3 preferences (6 or 16 categories + legacy slugs)
 * into the full 17-category shape (including `politics_types`) without breaking user settings.
 */
export function migratePreferences(raw) {
  const baseWeights = { ...DEFAULT_WEIGHTS };
  const incoming = raw?.weights && typeof raw.weights === 'object' ? raw.weights : {};

  // First apply legacy slugs if present (tecnologia -> ia, habitos -> salud, desarrollo -> psicologia)
  Object.entries(LEGACY_CATEGORY_MAP).forEach(([legacySlug, newSlug]) => {
    if (incoming[legacySlug] !== undefined && incoming[newSlug] === undefined) {
      baseWeights[newSlug] = Math.round(clamp(incoming[legacySlug], 0, 100));
    }
  });

  // Preserve strict user-filtered feeds when migrating from 16 -> 17 categories
  const incomingEntries = Object.entries(incoming);
  const hasExplicitZeroInIncoming = incomingEntries.some(([, v]) => Number(v) === 0);
  if (incoming.politica === undefined && hasExplicitZeroInIncoming) {
    baseWeights.politica = 0;
  }

  // Then apply all direct 17-category weights
  CATEGORIES.forEach((cat) => {
    if (incoming[cat.slug] !== undefined) {
      baseWeights[cat.slug] = Math.round(clamp(incoming[cat.slug], 0, 100));
    }
  });

  // Validate politics_types: keep valid subtypes; if missing or empty, activate all 6
  const rawPolTypes = Array.isArray(raw?.politics_types) ? raw.politics_types : [];
  const validPolTypes = [
    ...new Set(
      rawPolTypes
        .map((t) => normalizePoliticsType(t))
        .filter((slug) => VALID_POLITICS_TYPE_SLUGS.has(slug))
    )
  ];
  const politicsTypes =
    validPolTypes.length > 0 ? validPolTypes : [...ALL_POLITICS_TYPE_SLUGS];

  const rawMode =
    typeof raw?.active_mode === 'string' && raw.active_mode.trim()
      ? raw.active_mode.trim()
      : 'equilibrado';
  const mappedMode = LEGACY_MODE_MAP[rawMode] || rawMode;
  const activeMode =
    mappedMode === 'equilibrado' ||
    mappedMode === 'personalizado' ||
    Boolean(ALGORITHM_MODE_MAP[mappedMode])
      ? mappedMode
      : 'equilibrado';

  const cleanList = (arr) =>
    Array.isArray(arr)
      ? [...new Set(arr.map((s) => String(s || '').trim()).filter(Boolean))].slice(0, 40)
      : [];

  const consumptionMode = raw?.consumption_mode === 'text' ? 'text' : 'video';
  const contentMode = normalizeContentMode(raw?.content_mode);
  const newsRange = normalizeNewsRange(raw?.news_range);
  const explanationLevel = normalizeExplanationLevel(raw?.explanation_level);
  const onboardingCompleted = Boolean(raw?.onboarding_completed);
  const validVoices = new Set(['varied', 'Kore', 'Puck', 'Aoede', 'Charon', 'Sulafat', 'Fenrir']);
  const rawVoicePref = String(raw?.voice_preference || 'varied').trim();
  const voicePreference = validVoices.has(rawVoicePref) ? rawVoicePref : 'varied';
  const rawSpeed = Number(raw?.playback_speed);
  const playbackSpeed = Number.isFinite(rawSpeed)
    ? Math.min(5, Math.max(0.25, Math.round(rawSpeed * 4) / 4))
    : 1;

  // Normalize saved weights to exact 100 % sum while keeping explicit 0 % fields at 0 %
  const hasAnyPositive = CATEGORIES.some((cat) => baseWeights[cat.slug] > 0);
  const normalizedWeights = hasAnyPositive ? normalizeWeightsTo100(baseWeights) : { ...DEFAULT_WEIGHTS };

  return {
    weights: normalizedWeights,
    politics_types: politicsTypes,
    content_mode: contentMode,
    news_range: newsRange,
    active_mode: activeMode,
    custom_topics: cleanList(raw?.custom_topics),
    blocked_words: cleanList(raw?.blocked_words),
    consumption_mode: consumptionMode,
    explanation_level: explanationLevel,
    voice_preference: voicePreference,
    voice_language: 'es-ES',
    playback_speed: playbackSpeed,
    onboarding_completed: onboardingCompleted
  };
}

export function applyQuickMode(preferences, modeId) {
  const mode = ALGORITHM_MODE_MAP[modeId];
  if (!mode) return preferences;
  return {
    ...preferences,
    active_mode: mode.id,
    weights: normalizeWeightsTo100(mode.weights)
  };
}

export function applyWeightDelta(preferences, categorySlug, delta) {
  const normalizedSlug = normalizeCategorySlug(categorySlug);
  const catMeta = CATEGORY_MAP[normalizedSlug];
  if (!catMeta) {
    return {
      nextPreferences: preferences,
      oldWeight: 0,
      newWeight: 0,
      appliedDelta: 0,
      categoryLabel: categorySlug
    };
  }

  const curWeights = normalizeWeightsTo100(preferences.weights || DEFAULT_WEIGHTS);
  const oldWeight = curWeights[normalizedSlug] ?? 0;
  // Don't silently revive a 0 % category excluded by user in "Elegir feed"
  if (oldWeight <= 0 && delta > 0) {
    return {
      nextPreferences: { ...preferences, weights: curWeights },
      oldWeight: 0,
      newWeight: 0,
      appliedDelta: 0,
      categoryLabel: catMeta.label
    };
  }
  const desired = Math.round(clamp(oldWeight + delta, 0, 100));
  const nextWeights = rebalanceWeightsTo100(curWeights, normalizedSlug, desired);
  const newWeight = nextWeights[normalizedSlug] ?? oldWeight;
  const appliedDelta = newWeight - oldWeight;

  const nextPreferences = {
    ...preferences,
    active_mode: 'personalizado',
    weights: nextWeights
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
    item.politics_type,
    item.politics?.type_label,
    item.politics?.fact_check?.summary,
    item.takeaway,
    item.source_name,
    ...(item.summary_beats || []),
    ...(item.tags || []),
    ...((item.politics?.perspectives || []).flatMap((p) => [p.outlet, p.framing]))
  ];
  return normalizeText(parts.filter(Boolean).join(' '));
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

function normalizeDedupUrl(rawUrl) {
  const raw = String(rawUrl || '').trim();
  if (!raw || raw === '#') return '';
  try {
    const u = new URL(raw);
    const path = u.pathname.replace(/\/+$/, '');
    if (!path || path === '/') return '';
    u.hash = '';
    ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content', 'fbclid', 'gclid', 'ref']
      .forEach((p) => u.searchParams.delete(p));
    const host = u.hostname.toLowerCase().replace(/^www\./, '');
    const search = u.searchParams.toString();
    return `${host}${path}${search ? `?${search}` : ''}`;
  } catch {
    return '';
  }
}

/**
 * Local ranking engine matching `worker/index.js`:
 * - Latest-day `news` pieces (`published_at >= latestDate`) ALWAYS first (bucket 0).
 * - Previous news + `evergreen` knowledge pieces ordered by user's algorithm (bucket 1).
 * - Disliked items sunk to end (bucket 2).
 * - `excludeIds` guarantees zero repeats in the same session.
 */
export function rankFeed(items, preferences, interactions = {}, options = {}) {
  const prefs = migratePreferences(preferences || createDefaultPreferences());
  const weights = prefs.weights;
  const activePoliticsTypes = new Set(prefs.politics_types || ALL_POLITICS_TYPE_SLUGS);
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

  const contentMode = normalizeContentMode(options?.contentMode ?? prefs.content_mode);
  const newsRange = normalizeNewsRange(options?.newsRange ?? prefs.news_range);
  const spainToday = extractDatePart(options?.spainToday || '') || getSpainDateString(0);
  const spainYesterday = extractDatePart(options?.spainYesterday || '') || getSpainDateString(-1);

  const likesByCategory = {};
  items.forEach((item) => {
    if (interactions[item.id]?.liked) {
      likesByCategory[item.category] = (likesByCategory[item.category] || 0) + 1;
    }
  });

  const timestamps = items.map((item) => parseTimestamp(item.published_at || item.created_at));
  const maxTimestamp = timestamps.reduce((a, b) => Math.max(a, b), 0);
  const DAY_MS = 86400000;

  let blockedCount = 0;
  let excludedCount = 0;
  const scored = [];
  const localSeen = new Set();
  const localSeenUrls = new Set();

  items.forEach((item, idx) => {
    if (!item?.id || localSeen.has(item.id)) return;
    const dedupUrl = normalizeDedupUrl(item.source_url);
    if (dedupUrl && localSeenUrls.has(dedupUrl)) return;
    localSeen.add(item.id);
    if (dedupUrl) localSeenUrls.add(dedupUrl);

    if (excludeSet && excludeSet.has(item.id)) {
      excludedCount += 1;
      return;
    }

    const contentMeta = resolveContentMeta(item, { spainToday, spainYesterday });
    const isEvergreen = contentMeta.kind === 'evergreen';
    const itemDateNorm = contentMeta.published_at;

    // Enforce content_mode & news_range strictly on client too (zero filler, zero mixing!)
    if (contentMode === 'curiosidades') {
      if (!isEvergreen) {
        return;
      }
    } else if (contentMode === 'nuevas') {
      if (isEvergreen) {
        return;
      }
      if (newsRange === 'diarias') {
        if (!itemDateNorm || itemDateNorm !== spainYesterday) {
          return;
        }
      } else if (!isPublishedWithinRange(itemDateNorm, newsRange, { spainToday, spainYesterday })) {
        return;
      }
    }

    const searchable = buildSearchableText(item);

    if (blockedWords.length > 0 && blockedWords.some((word) => searchable.includes(word))) {
      blockedCount += 1;
      return;
    }

    const catSlug = normalizeCategorySlug(item.category);
    const hasPositiveFilter = Object.values(weights).some((v) => v > 0);
    const weight = Math.round(clamp(weights[catSlug] ?? 0, 0, 100));
    if (hasPositiveFilter && weight <= 0) {
      return;
    }
    if (catSlug === 'politica' && activePoliticsTypes.size > 0) {
      const pType = normalizePoliticsType(item.politics_type || item.politics?.type || '');
      if (pType && !activePoliticsTypes.has(pType)) {
        return;
      }
    }
    const catMeta = CATEGORY_MAP[catSlug] || { label: item.category_label || catSlug };

    const isNew = contentMeta.is_new;

    const matchedTopics = customTopics
      .filter((topic) => searchable.includes(topic.norm))
      .map((topic) => topic.raw);
    const topicBoost = Math.min(matchedTopics.length * 85, 130);

    const catLikes = likesByCategory[catSlug] || 0;
    const affinityBoost = Math.min(catLikes * 4, 16);

    const itemTs = timestamps[idx] || 0;
    const ageDays =
      maxTimestamp > 0 && itemTs > 0 ? Math.max(0, (maxTimestamp - itemTs) / DAY_MS) : 180;
    const recencyBoost = isEvergreen ? 4 : Math.max(0, 14 * Math.exp(-ageDays / 90));

    const interaction = interactions[item.id] || {};
    let interactionAdjustment = 0;
    if (interaction.disliked) interactionAdjustment = -120;
    else if (interaction.saved) interactionAdjustment = 4;

    const score = weight + topicBoost + affinityBoost + recencyBoost + interactionAdjustment;

    let whyShown = '';
    const activeModeObj = ALGORITHM_MODE_MAP[prefs.active_mode];

    if (interaction.disliked) {
      whyShown = `Movida al final porque marcaste «No me interesa» (${catMeta.label} al ${weight} %)`;
    } else if (matchedTopics.length > 0) {
      whyShown = `Coincide con tu tema «${matchedTopics[0]}» · ${catMeta.label} al ${weight} %`;
    } else if (isNew && !isEvergreen && activeModeObj && weight >= 80) {
      whyShown = `Noticia nueva · ${activeModeObj.name} (${catMeta.label} al ${weight} %)`;
    } else if (isNew && !isEvergreen) {
      whyShown = `Noticia nueva · ${catMeta.label} al ${weight} % en tu algoritmo`;
    } else if (isNew && isEvergreen) {
      whyShown = `Curiosidad del día · ${catMeta.label} al ${weight} %`;
    } else if (isEvergreen) {
      whyShown = `Curiosidad · Archivo · ${catMeta.label} al ${weight} %`;
    } else if (activeModeObj && weight >= 80) {
      whyShown = `${activeModeObj.name} activo · ${catMeta.label} priorizado al ${weight} %`;
    } else if (catLikes > 0 && weight >= 65) {
      whyShown = `Reforzado por tus «Me gusta» en ${catMeta.label} (${weight} %)`;
    } else {
      whyShown = `Noticia · Archivo · ${catMeta.label} al ${weight} %`;
    }

    const bucket = interaction.disliked ? 2 : isNew ? 0 : 1;

    scored.push({
      ...item,
      content_type: contentMeta.content_type,
      content_type_label: contentMeta.content_type_label,
      ingested_at: contentMeta.ingested_at || item.ingested_at || '',
      is_new: isNew,
      isNew,
      _bucket: bucket,
      _score: score,
      _timestamp: itemTs,
      _matchedTopics: matchedTopics,
      whyShown
    });
  });

  // Proportional category interleaving for offline fallback too
  const activeBuckets = new Map();
  scored.forEach((it) => {
    const c = normalizeCategorySlug(it.category);
    if (!activeBuckets.has(c)) activeBuckets.set(c, []);
    activeBuckets.get(c).push(it);
  });
  for (const list of activeBuckets.values()) {
    list.sort((a, b) => {
      if (a._bucket !== b._bucket) return a._bucket - b._bucket;
      return b._timestamp - a._timestamp;
    });
  }
  const interleaved = [];
  const picked = {};
  let totalPicked = 0;
  while (activeBuckets.size > 0) {
    let wSum = 0;
    for (const c of activeBuckets.keys()) wSum += Math.max(0.01, weights[c] || 0);
    let bestCat = null;
    let bestDef = -1e9;
    for (const c of activeBuckets.keys()) {
      const targetRatio = (weights[c] || 0) / wSum;
      const def = targetRatio * (totalPicked + 1) - (picked[c] || 0);
      if (def > bestDef) {
        bestDef = def;
        bestCat = c;
      }
    }
    const arr = activeBuckets.get(bestCat);
    const nextItem = arr.shift();
    if (arr.length === 0) activeBuckets.delete(bestCat);
    picked[bestCat] = (picked[bestCat] || 0) + 1;
    totalPicked += 1;
    interleaved.push(nextItem);
  }

  return {
    rankedItems: interleaved,
    blockedCount,
    excludedCount
  };
}

export const rankItems = rankFeed;
