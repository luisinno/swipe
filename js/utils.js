/* ==========================================================================
   Swipe v3 — Shared Utilities, 17 Categories & Safe Sanitization Helpers
   ========================================================================== */

import { validateExplainer, validateStudy } from './diagrams/diagramSchema.js?v=11.0';

export const VOICE_LANGUAGE_DEFAULT = 'es-ES';

export const VOICE_CATALOG = [
  { id: 'Kore', name: 'Kore', gender: 'F', tone: 'Firme', lang: 'es-ES', label: 'Kore · F · Firme (es-ES)', aura2: 'celeste' },
  { id: 'Puck', name: 'Puck', gender: 'M', tone: 'Enérgica', lang: 'es-ES', label: 'Puck · M · Enérgica (es-ES)', aura2: 'nestor' },
  { id: 'Aoede', name: 'Aoede', gender: 'F', tone: 'Cercana', lang: 'es-ES', label: 'Aoede · F · Cercana (es-ES)', aura2: 'diana' },
  { id: 'Charon', name: 'Charon', gender: 'M', tone: 'Seria', lang: 'es-ES', label: 'Charon · M · Seria (es-ES)', aura2: 'javier' },
  { id: 'Sulafat', name: 'Sulafat', gender: 'F', tone: 'Tranquila', lang: 'es-ES', label: 'Sulafat · F · Tranquila (es-ES)', aura2: 'estrella' },
  { id: 'Fenrir', name: 'Fenrir', gender: 'M', tone: 'Dinámica', lang: 'es-ES', label: 'Fenrir · M · Dinámica (es-ES)', aura2: 'alvaro' }
];

export const VALID_VOICE_IDS = new Set(VOICE_CATALOG.map((v) => v.id));

export const CATEGORIES = [
  {
    slug: 'ia',
    label: 'IA y tecnología',
    shortLabel: 'IA y Tech',
    defaultWeight: 85,
    description: 'Modelos, agentes, software, hardware y herramientas prácticas.'
  },
  {
    slug: 'ciencia',
    label: 'Ciencia',
    shortLabel: 'Ciencia',
    defaultWeight: 75,
    description: 'Física, astronomía, biología, clima y hallazgos verificados.'
  },
  {
    slug: 'historia',
    label: 'Historia',
    shortLabel: 'Historia',
    defaultWeight: 65,
    description: 'Hechos clave, civilizaciones y lecciones que explican el presente.'
  },
  {
    slug: 'geografia',
    label: 'Geografía',
    shortLabel: 'Geografía',
    defaultWeight: 60,
    description: 'Territorios, océanos, mapas, fronteras y dinámicas del planeta.'
  },
  {
    slug: 'economia',
    label: 'Economía y dinero',
    shortLabel: 'Economía',
    defaultWeight: 70,
    description: 'Finanzas personales, inflación, mercados y decisiones económicas.'
  },
  {
    slug: 'psicologia',
    label: 'Psicología',
    shortLabel: 'Psicología',
    defaultWeight: 70,
    description: 'Sesgos cognitivos, emociones, vínculos y comportamiento humano.'
  },
  {
    slug: 'salud',
    label: 'Salud y hábitos',
    shortLabel: 'Salud',
    defaultWeight: 75,
    description: 'Evidencia científica sobre cuerpo, sueño, nutrición y rutinas.'
  },
  {
    slug: 'deporte',
    label: 'Deporte',
    shortLabel: 'Deporte',
    defaultWeight: 60,
    description: 'Rendimiento, ciencia del ejercicio, fisiología y grandes hitos.'
  },
  {
    slug: 'cine',
    label: 'Cine',
    shortLabel: 'Cine',
    defaultWeight: 60,
    description: 'Dirección, lenguaje visual, estrenos y oficio cinematográfico.'
  },
  {
    slug: 'musica',
    label: 'Música',
    shortLabel: 'Música',
    defaultWeight: 60,
    description: 'Historia sonora, teoría musical, acústica e industria actual.'
  },
  {
    slug: 'idiomas',
    label: 'Idiomas',
    shortLabel: 'Idiomas',
    defaultWeight: 65,
    description: 'Lingüística, etimología, aprendizaje de lenguas y comunicación.'
  },
  {
    slug: 'matematicas',
    label: 'Matemáticas',
    shortLabel: 'Matemáticas',
    defaultWeight: 65,
    description: 'Patrones, probabilidad, lógica y belleza numérica cotidiana.'
  },
  {
    slug: 'filosofia',
    label: 'Filosofía',
    shortLabel: 'Filosofía',
    defaultWeight: 60,
    description: 'Ética, pensamiento crítico, ideas clásicas y dilemas modernos.'
  },
  {
    slug: 'productividad',
    label: 'Productividad',
    shortLabel: 'Productividad',
    defaultWeight: 75,
    description: 'Trabajo profundo, gestión de atención y sistemas sostenibles.'
  },
  {
    slug: 'estudios',
    label: 'Estudios',
    shortLabel: 'Estudios',
    defaultWeight: 75,
    description: 'Ciencia del aprendizaje, memoria activa y técnicas de examen.'
  },
  {
    slug: 'curiosidades',
    label: 'Curiosidades',
    shortLabel: 'Curiosidades',
    defaultWeight: 70,
    description: 'Datos sorprendentes verificados que abren nuevas preguntas.'
  },
  {
    slug: 'politica',
    label: 'Política',
    shortLabel: 'Política',
    defaultWeight: 65,
    description: 'Actualidad contrastada de España, internacional, economía política, elecciones, instituciones y fact-check.'
  }
];

export const POLITICS_TYPES = [
  { slug: 'espana', label: 'España' },
  { slug: 'internacional', label: 'Internacional' },
  { slug: 'economia_politica', label: 'Economía política' },
  { slug: 'elecciones', label: 'Elecciones' },
  { slug: 'instituciones', label: 'Instituciones' },
  { slug: 'fact_check', label: 'Fact-check' }
];

export const POLITICS_TYPE_MAP = Object.fromEntries(
  POLITICS_TYPES.map((t) => [t.slug, t])
);

export const VALID_POLITICS_TYPE_SLUGS = new Set(POLITICS_TYPES.map((t) => t.slug));

export function normalizePoliticsType(raw) {
  const norm = normalizeText(String(raw || '')).replace(/[\s-]+/g, '_');
  return VALID_POLITICS_TYPE_SLUGS.has(norm) ? norm : '';
}

export const CATEGORY_MAP = Object.fromEntries(
  CATEGORIES.map((cat) => [cat.slug, cat])
);

export const VALID_CATEGORY_SLUGS = new Set(CATEGORIES.map((c) => c.slug));

export const LEGACY_CATEGORY_MAP = {
  tecnologia: 'ia',
  habitos: 'salud',
  desarrollo: 'psicologia'
};

const VALID_INTERACTION_TYPES = new Set(['parallax', 'hotspots', 'compare']);

export function normalizeCategorySlug(raw) {
  const norm = normalizeText(String(raw || 'ia'));
  const mapped = LEGACY_CATEGORY_MAP[norm] || norm;
  return VALID_CATEGORY_SLUGS.has(mapped) ? mapped : 'ia';
}

export function clamp(value, min, max) {
  const num = Number(value);
  if (Number.isNaN(num)) return min;
  return Math.min(max, Math.max(min, num));
}

export function normalizeText(str) {
  if (typeof str !== 'string') return '';
  return str
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim();
}

/**
 * Validates external URLs to strictly allow http:// or https:// only.
 */
export function safeUrl(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.href;
    }
    return null;
  } catch {
    return null;
  }
}

export const sanitizeUrl = safeUrl;

const POLITICS_SIDE_ALIAS = {
  izquierda: 'izquierda',
  left: 'izquierda',
  centro: 'centro',
  center: 'centro',
  centre: 'centro',
  derecha: 'derecha',
  right: 'derecha'
};

const POLITICS_SIDE_DEFAULT_LABEL = {
  izquierda: 'Enfoque izquierda',
  centro: 'Enfoque centro',
  derecha: 'Enfoque derecha'
};

const POLITICS_SOURCE_BIAS_ALIAS = {
  izquierda: 'izquierda',
  left: 'izquierda',
  centro: 'centro',
  center: 'centro',
  centre: 'centro',
  derecha: 'derecha',
  right: 'derecha',
  fact_check: 'fact_check',
  factcheck: 'fact_check',
  verificacion: 'fact_check',
  agregador: 'agregador',
  aggregator: 'agregador'
};

const POLITICS_SOURCE_BIAS_DEFAULT_LABEL = {
  izquierda: 'Izquierda',
  centro: 'Centro',
  derecha: 'Derecha',
  fact_check: 'Fact-check',
  agregador: 'Agregador'
};

function cleanPlainText(value, maxLen = 400) {
  if (typeof value !== 'string') return '';
  return value.replace(/\s+/g, ' ').trim().slice(0, maxLen);
}

function normalizePoliticsMetadata(rawPolitics, rawType) {
  const fallbackType = normalizePoliticsType(rawType);
  if (!rawPolitics || typeof rawPolitics !== 'object') {
    if (!fallbackType) return null;
    return {
      type: fallbackType,
      type_label: POLITICS_TYPE_MAP[fallbackType]?.label || '',
      ground_news_url: 'https://ground.news/',
      bias_distribution: null,
      perspectives: [],
      fact_check: null,
      sources: []
    };
  }

  const type = normalizePoliticsType(rawPolitics.type || rawType) || fallbackType;
  const typeLabel =
    cleanPlainText(rawPolitics.type_label, 48) ||
    (type ? POLITICS_TYPE_MAP[type]?.label || '' : '');
  const groundNewsUrl = safeUrl(rawPolitics.ground_news_url) || 'https://ground.news/';

  let biasDistribution = null;
  if (rawPolitics.bias_distribution && typeof rawPolitics.bias_distribution === 'object') {
    const rawLeft = Math.round(clamp(rawPolitics.bias_distribution.left ?? 0, 0, 100));
    const rawCenter = Math.round(clamp(rawPolitics.bias_distribution.center ?? 0, 0, 100));
    const rawRight = Math.round(clamp(rawPolitics.bias_distribution.right ?? 0, 0, 100));
    const total = rawLeft + rawCenter + rawRight;
    if (total > 0) {
      const left = Math.round((rawLeft / total) * 100);
      const center = Math.round((rawCenter / total) * 100);
      const right = Math.max(0, 100 - left - center);
      biasDistribution = { left, center, right };
    }
  }

  const perspectives = Array.isArray(rawPolitics.perspectives)
    ? rawPolitics.perspectives
        .map((p) => {
          if (!p || typeof p !== 'object') return null;
          const sideNorm = normalizeText(String(p.side || '')).replace(/[\s-]+/g, '_');
          const side = POLITICS_SIDE_ALIAS[sideNorm] || 'centro';
          const sideLabel = cleanPlainText(p.side_label, 48) || POLITICS_SIDE_DEFAULT_LABEL[side];
          const outlet = cleanPlainText(p.outlet, 80);
          const biasLabel = cleanPlainText(p.bias_label, 64) || POLITICS_SOURCE_BIAS_DEFAULT_LABEL[side];
          const framing = cleanPlainText(p.framing, 420);
          const url = safeUrl(p.url);
          if (!framing && !outlet) return null;
          return {
            side,
            side_label: sideLabel,
            outlet,
            bias_label: biasLabel,
            framing,
            url
          };
        })
        .filter(Boolean)
        .slice(0, 4)
    : [];

  let factCheck = null;
  if (rawPolitics.fact_check && typeof rawPolitics.fact_check === 'object') {
    const status = cleanPlainText(rawPolitics.fact_check.status, 48);
    const summary = cleanPlainText(rawPolitics.fact_check.summary, 420);
    const sourceName = cleanPlainText(rawPolitics.fact_check.source_name, 80);
    const url = safeUrl(rawPolitics.fact_check.url);
    if (summary || status) {
      factCheck = {
        status: status || 'Verificación',
        summary,
        source_name: sourceName,
        url
      };
    }
  }

  const sources = Array.isArray(rawPolitics.sources)
    ? rawPolitics.sources
        .map((s) => {
          if (!s || typeof s !== 'object') return null;
          const name = cleanPlainText(s.name, 80);
          const biasNorm = normalizeText(String(s.bias || '')).replace(/[\s-]+/g, '_');
          const bias = POLITICS_SOURCE_BIAS_ALIAS[biasNorm] || 'centro';
          const biasLabel =
            cleanPlainText(s.bias_label, 48) || POLITICS_SOURCE_BIAS_DEFAULT_LABEL[bias];
          const url = safeUrl(s.url);
          if (!name && !url) return null;
          return {
            name: name || (url ? new URL(url).hostname.replace(/^www\./, '') : 'Fuente'),
            bias,
            bias_label: biasLabel,
            url
          };
        })
        .filter(Boolean)
        .slice(0, 12)
    : [];

  if (!type && !perspectives.length && !factCheck && !sources.length && !biasDistribution) {
    return null;
  }

  return {
    type,
    type_label: typeLabel,
    ground_news_url: groundNewsUrl,
    bias_distribution: biasDistribution,
    perspectives,
    fact_check: factCheck,
    sources
  };
}

/**
 * Validates image URLs allowing safe same-origin Swipe paths
 * (`/api/image/...`, `/assets/...`, `./assets/...`) or `https://`/`http://`.
 */
export function safeImageUrl(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (
    (trimmed.startsWith('/api/image/') ||
      trimmed.startsWith('/assets/') ||
      trimmed.startsWith('./assets/')) &&
    !trimmed.includes('..')
  ) {
    return trimmed;
  }
  return safeUrl(trimmed);
}

export const VALID_CONTENT_MODES = ['nuevas', 'todas'];

export function normalizeContentMode(raw) {
  const norm = normalizeText(String(raw || ''));
  if (norm === 'todas') return 'todas';
  // Legacy 'curiosidades' mode and any unknown value migrate to 'nuevas'
  return 'nuevas';
}

export const VALID_NEWS_RANGES = ['diarias', 'semanales', 'mensuales'];

export const NEWS_RANGE_LABELS = {
  diarias: 'Diarias',
  semanales: 'Semanales',
  mensuales: 'Mensuales'
};

export function normalizeNewsRange(raw) {
  const norm = normalizeText(String(raw || ''));
  return VALID_NEWS_RANGES.includes(norm) ? norm : 'diarias';
}

export const VALID_IMPORTANCE_TIERS = ['major', 'high', 'normal'];

export function normalizeImportanceScore(rawScore) {
  if (rawScore === null || rawScore === undefined || rawScore === '') return null;
  const num = Number(rawScore);
  if (!Number.isFinite(num)) return null;
  return Math.round(clamp(num, 0, 100));
}

export function normalizeImportanceTier(rawTier, rawScore = null) {
  const norm = normalizeText(String(rawTier || ''));
  if (norm === 'major' || norm === 'high' || norm === 'normal') return norm;
  const score = normalizeImportanceScore(rawScore);
  if (score !== null) {
    if (score >= 78) return 'major';
    if (score >= 60) return 'high';
  }
  return 'normal';
}

export function normalizeHiddenMajorStories(rawList) {
  if (!Array.isArray(rawList)) return [];
  const seen = new Set();
  const out = [];
  for (const raw of rawList) {
    if (!raw || typeof raw !== 'object') continue;
    const id = typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : '';
    const headline = cleanPlainText(raw.headline, 200);
    if (!id || !headline || seen.has(id)) continue;
    seen.add(id);
    const category = normalizeCategorySlug(raw.category);
    const catMeta = CATEGORY_MAP[category];
    const score = normalizeImportanceScore(raw.importance_score);
    out.push({
      id,
      headline,
      category,
      category_label: cleanPlainText(raw.category_label, 48) || catMeta?.label || category,
      published_at: extractDatePart(raw.published_at || '') || cleanPlainText(raw.published_at, 32),
      source_name: cleanPlainText(raw.source_name, 80),
      importance_score: score !== null ? score : 82,
      importance_tier: 'major',
      importance_reason: cleanPlainText(raw.importance_reason, 180)
    });
    if (out.length >= 3) break;
  }
  return out;
}

export const VALID_EXPLANATION_LEVELS = ['superficial', 'normal', 'tecnico'];

export const EXPLANATION_LEVEL_LABELS = {
  superficial: 'Superficial',
  normal: 'Normal',
  tecnico: 'Técnico'
};

export function normalizeExplanationLevel(raw) {
  const norm = normalizeText(String(raw || ''));
  if (norm === 'simple' || norm === 'superficial') return 'superficial';
  if (norm === 'tecnico') return 'tecnico';
  return 'normal';
}

export function shiftIsoDate(isoDate, offsetDays = 0) {
  const base = extractDatePart(isoDate || '') || getSpainDateString(0);
  const delta = Math.trunc(Number(offsetDays) || 0);
  if (delta === 0) return base;
  const [y, m, d] = base.split('-').map(Number);
  const shifted = new Date(Date.UTC(y, m - 1, d + delta, 12, 0, 0));
  const yy = String(shifted.getUTCFullYear()).padStart(4, '0');
  const mm = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(shifted.getUTCDate()).padStart(2, '0');
  return `${yy}-${mm}-${dd}`;
}

export function isPublishedWithinRange(
  publishedAt,
  newsRange = 'diarias',
  { spainToday = getSpainDateString(0), spainYesterday = getSpainDateString(-1) } = {}
) {
  const datePart = extractDatePart(publishedAt || '');
  if (!datePart) return false;
  const range = normalizeNewsRange(newsRange);
  if (range === 'diarias') {
    return datePart === spainYesterday;
  }
  const days = range === 'semanales' ? 7 : 30;
  const minDate = shiftIsoDate(spainToday, -days);
  return datePart >= minDate && datePart <= spainToday;
}

export function getSpainDateString(offsetDays = 0, now = new Date()) {
  const base = now instanceof Date ? now : new Date(now);
  const safeBase = Number.isNaN(base.getTime()) ? new Date() : base;
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Madrid',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  });
  const todayStr = fmt.format(safeBase);
  const delta = Math.trunc(Number(offsetDays) || 0);
  if (delta === 0) return todayStr;
  const [y, m, d] = todayStr.split('-').map(Number);
  const shifted = new Date(Date.UTC(y, m - 1, d + delta, 12, 0, 0));
  return fmt.format(shifted);
}

export function toSpainDateString(isoString) {
  if (!isoString) return '';
  const raw = String(isoString).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw;
  const parsed = new Date(raw);
  if (!Number.isNaN(parsed.getTime())) {
    try {
      return new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Europe/Madrid',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit'
      }).format(parsed);
    } catch {
      // Fall through to regex extraction
    }
  }
  return extractDatePart(raw);
}

export function resolveContentMeta(
  item,
  { spainToday = getSpainDateString(0), spainYesterday = getSpainDateString(-1) } = {}
) {
  const kind = item?.kind === 'evergreen' ? 'evergreen' : 'news';
  const publishedAt = extractDatePart(item?.published_at || '');
  const ingestedAt = toSpainDateString(item?.ingested_at || item?.created_at || '');
  const isNewsYesterday = kind === 'news' && Boolean(publishedAt && publishedAt === spainYesterday);
  const isCuriosityToday =
    kind === 'evergreen' && Boolean(ingestedAt && ingestedAt === spainToday);
  const isNew = item?.is_new === false ? false : isNewsYesterday || isCuriosityToday;
  const isBreakthrough = Boolean(item?.is_breakthrough);
  const contentType = kind === 'evergreen' ? 'curiosidad' : 'noticia';
  const contentTypeLabel =
    kind === 'evergreen'
      ? isNew
        ? 'Curiosidad del día'
        : 'Curiosidad · Archivo'
      : isNew
        ? 'Noticia nueva'
        : 'Noticia · Archivo';

  return {
    kind,
    content_type: contentType,
    content_type_label: contentTypeLabel,
    published_at: publishedAt,
    ingested_at: ingestedAt,
    is_new: isNew,
    is_breakthrough: isBreakthrough
  };
}

export function extractDatePart(isoString) {
  if (!isoString) return '';
  const match = String(isoString).trim().match(/^(\d{4}-\d{2}-\d{2})/);
  return match ? match[1] : '';
}

export function stripTakeawayPrefix(text) {
  if (typeof text !== 'string') return '';
  return text.replace(/^\s*qu[eé]date\s+con\s+esto\s*:\s*/i, '').trim();
}

export function formatShortDate(isoString) {
  if (!isoString) return '';
  try {
    const raw = String(isoString);
    const date = /^\d{4}-\d{2}-\d{2}$/.test(raw)
      ? new Date(`${raw}T12:00:00`)
      : new Date(raw);
    if (Number.isNaN(date.getTime())) return '';

    return new Intl.DateTimeFormat('es-ES', {
      day: 'numeric',
      month: 'short',
      year: 'numeric'
    }).format(date);
  } catch {
    return '';
  }
}

export function formatDateTimeSpain(isoString) {
  if (!isoString) return 'Sin registros todavía';
  try {
    const date = new Date(isoString);
    if (Number.isNaN(date.getTime())) return String(isoString);
    return new Intl.DateTimeFormat('es-ES', {
      timeZone: 'Europe/Madrid',
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false
    }).format(date);
  } catch {
    return String(isoString);
  }
}

export function getNextScheduledSpainFallback(now = new Date()) {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: 'Europe/Madrid',
      timeZoneName: 'shortOffset'
    }).formatToParts(now);
    const tzName = parts.find((p) => p.type === 'timeZoneName')?.value || 'GMT+1';
    const m = tzName.match(/([+-])(\d{1,2})/);
    const offset = m ? (m[1] === '-' ? -1 : 1) * Number(m[2]) : 1;
    const eveningHour = offset === 2 ? 19 : 18;

    const hm = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Europe/Madrid',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false
    }).format(now);
    const [h, min] = hm.split(':').map(Number);
    const totalMins = h * 60 + min;
    if (totalMins < 7 * 60 + 25) return 'Hoy 07:25 (hora de España)';
    if (totalMins < eveningHour * 60 + 25) return `Hoy ${eveningHour}:25 (hora de España)`;
    return 'Mañana 07:25 (hora de España)';
  } catch {
    return '07:25 / 18:25 (hora de España)';
  }
}

export function prefersReducedMotion() {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

export function debounce(fn, waitMs = 250) {
  let timer = null;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), waitMs);
  };
}

function normalizeRevealMetadata(rawReveal) {
  if (!rawReveal || typeof rawReveal !== 'object') return null;
  const type = String(rawReveal.type || '').trim().toLowerCase();
  const prompt = typeof rawReveal.prompt === 'string' ? rawReveal.prompt.trim() : '';
  const answer = typeof rawReveal.answer === 'string' ? rawReveal.answer.trim() : '';
  if (!answer) return null;

  if (type === 'quiz') {
    const options = Array.isArray(rawReveal.options)
      ? rawReveal.options
          .map((o) => (typeof o === 'string' ? o.trim() : ''))
          .filter(Boolean)
          .slice(0, 2)
      : [];
    if (options.length >= 2 && prompt) {
      const idx = Number(rawReveal.correct_index);
      const correctIndex = idx === 1 ? 1 : 0;
      return {
        type: 'quiz',
        prompt,
        options,
        correct_index: correctIndex,
        answer
      };
    }
  }

  return {
    type: 'fact',
    prompt: prompt || 'Dato oculto · Toca para descubrir',
    options: [],
    correct_index: 0,
    answer
  };
}

function normalizeImageMetadata(rawImage, rawItem, fallbackAlt) {
  const rawUrl = rawImage?.url || rawItem?.image_url || '';
  const url = safeImageUrl(rawUrl);
  if (!url) return null;
  const thumbUrl = safeImageUrl(rawImage?.thumb_url) || url;

  const rawType = String(
    rawImage?.interaction_type || rawItem?.interaction_type || 'parallax'
  )
    .trim()
    .toLowerCase();
  const interactionType = VALID_INTERACTION_TYPES.has(rawType)
    ? rawType
    : 'parallax';

  const rawHotspots = Array.isArray(rawImage?.hotspots)
    ? rawImage.hotspots
    : Array.isArray(rawItem?.hotspots)
      ? rawItem.hotspots
      : [];

  const hotspots = rawHotspots
    .map((point) => {
      if (!point || typeof point !== 'object') return null;
      const label = typeof point.label === 'string' ? point.label.trim() : '';
      const detail = typeof point.detail === 'string' ? point.detail.trim() : '';
      if (!label || !detail) return null;
      return {
        x: Math.round(clamp(point.x ?? 50, 12, 88)),
        y: Math.round(clamp(point.y ?? 50, 14, 84)),
        label,
        detail
      };
    })
    .filter(Boolean)
    .slice(0, 4);

  const rawCompare =
    rawImage?.compare && typeof rawImage.compare === 'object'
      ? rawImage.compare
      : rawItem?.compare && typeof rawItem.compare === 'object'
        ? rawItem.compare
        : null;

  let compare = null;
  if (rawCompare) {
    const beforeLabel =
      typeof rawCompare.before_label === 'string' && rawCompare.before_label.trim()
        ? rawCompare.before_label.trim()
        : 'Antes';
    const afterLabel =
      typeof rawCompare.after_label === 'string' && rawCompare.after_label.trim()
        ? rawCompare.after_label.trim()
        : 'Ahora';
    const beforeNote =
      typeof rawCompare.before_note === 'string' ? rawCompare.before_note.trim() : '';
    const afterNote =
      typeof rawCompare.after_note === 'string' ? rawCompare.after_note.trim() : '';
    if (beforeNote || afterNote) {
      compare = {
        before_label: beforeLabel,
        after_label: afterLabel,
        before_note: beforeNote,
        after_note: afterNote
      };
    }
  }

  let effectiveType = interactionType;
  if (effectiveType === 'hotspots' && hotspots.length === 0) {
    effectiveType = 'parallax';
  }
  if (effectiveType === 'compare' && !compare) {
    effectiveType = 'parallax';
  }

  const credit =
    (typeof rawImage?.credit === 'string' && rawImage.credit.trim()) ||
    'Ilustración generada por IA · Swipe';

  return {
    url,
    thumb_url: thumbUrl,
    alt:
      (typeof rawImage?.alt === 'string' && rawImage.alt.trim()) ||
      (typeof rawItem?.image_alt === 'string' && rawItem.image_alt.trim()) ||
      fallbackAlt,
    credit,
    license: typeof rawImage?.license === 'string' ? rawImage.license.trim() : '',
    source_page: safeUrl(rawImage?.source_page),
    status: typeof rawImage?.status === 'string' ? rawImage.status : rawItem?.image_status || 'pending',
    interaction_type: effectiveType,
    hotspots,
    compare
  };
}

/**
 * Validates and normalizes an external feed item so downstream rendering
 * never crashes on missing fields or untrusted URLs.
 */
export function normalizeFeedItem(raw) {
  if (!raw || typeof raw !== 'object') return null;

  const id = typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : null;
  const headline = typeof raw.headline === 'string' ? raw.headline.trim() : '';
  const sourceUrl = safeUrl(raw.source_url || raw.canonical_url);
  if (!id || !headline || !sourceUrl) return null;

  const category = normalizeCategorySlug(raw.category);
  const categoryMeta = CATEGORY_MAP[category];
  const kind = raw.kind === 'evergreen' ? 'evergreen' : 'news';

  const beats = Array.isArray(raw.summary_beats)
    ? raw.summary_beats
        .map((b) => (typeof b === 'string' ? b.trim() : ''))
        .filter(Boolean)
        .slice(0, 6)
    : [];

  if (beats.length === 0) return null;

  const takeaway =
    typeof raw.takeaway === 'string' && raw.takeaway.trim()
      ? raw.takeaway.trim()
      : beats[beats.length - 1];

  const voiceScript =
    typeof raw.voice_script === 'string' && raw.voice_script.trim()
      ? raw.voice_script.trim()
      : '';

  const sourceName =
    typeof raw.source_name === 'string' && raw.source_name.trim()
      ? raw.source_name.trim()
      : new URL(sourceUrl).hostname.replace(/^www\./, '');

  const tags = Array.isArray(raw.tags)
    ? raw.tags
        .map((t) => (typeof t === 'string' ? t.trim() : ''))
        .filter(Boolean)
    : [];

  const normalizedImage = normalizeImageMetadata(raw.image, raw, headline);
  const normalizedPolitics = normalizePoliticsMetadata(
    raw.politics || raw.politics_data,
    raw.politics_type
  );
  const politicsType = normalizedPolitics?.type || normalizePoliticsType(raw.politics_type);

  const publishedAt =
    extractDatePart(raw.published_at || '') ||
    (typeof raw.published_at === 'string' ? raw.published_at.trim() : '');
  const createdAt = typeof raw.created_at === 'string' ? raw.created_at.trim() : '';
  const contentMeta = resolveContentMeta({
    kind,
    published_at: publishedAt,
    ingested_at: raw.ingested_at,
    created_at: createdAt,
    is_new: raw.is_new
  });

  const explanationLevel = normalizeExplanationLevel(
    raw.explanation_level || raw.explainer?.level || raw.explainer_data?.level || 'normal'
  );
  const validatedExplainer = validateExplainer(raw.explainer || raw.explainer_data);
  if (validatedExplainer) {
    validatedExplainer.level = explanationLevel;
  }
  const validatedStudy = validateStudy(raw.study || raw.study_data);
  const importanceScore = normalizeImportanceScore(raw.importance_score);
  const importanceTier = normalizeImportanceTier(raw.importance_tier, importanceScore);
  const importanceReason = cleanPlainText(raw.importance_reason, 180);

  return {
    id,
    canonical_url: safeUrl(raw.canonical_url) || sourceUrl,
    title_hash: typeof raw.title_hash === 'string' ? raw.title_hash : '',
    kind,
    content_type: contentMeta.content_type,
    content_type_label: contentMeta.content_type_label,
    category,
    category_label: categoryMeta.label,
    politics_type: politicsType,
    politics: normalizedPolitics,
    headline,
    summary_beats: beats,
    takeaway,
    voice_script: voiceScript,
    source_name: sourceName,
    source_url: sourceUrl,
    published_at: publishedAt,
    ingested_at: contentMeta.ingested_at,
    tags,
    image_url: normalizedImage?.url || '',
    image_alt: normalizedImage?.alt || headline,
    image_status: normalizedImage?.status || 'pending',
    image: normalizedImage,
    reveal: normalizeRevealMetadata(raw.reveal),
    explainer: validatedExplainer,
    study: validatedStudy,
    audio_sync: raw.audio_sync && typeof raw.audio_sync === 'object' ? raw.audio_sync : null,
    explanation_level: explanationLevel,
    level_ready: raw.level_ready !== undefined ? Boolean(raw.level_ready) : undefined,
    importance_score: importanceScore,
    importance_tier: importanceTier,
    importance_reason: importanceReason,
    is_breakthrough: Boolean(raw.is_breakthrough),
    voice_name: VALID_VOICE_IDS.has(String(raw.voice_name || '')) ? String(raw.voice_name) : '',
    story: null, // 3D characters disabled in Swipe v7; legacy story_data preserved in D1 without deletion
    is_new: contentMeta.is_new,
    isNew: contentMeta.is_new,
    whyShown: typeof raw.reason === 'string' && raw.reason.trim() ? raw.reason.trim() : '',
    created_at: createdAt
  };
}

export const sanitizeItem = normalizeFeedItem;
