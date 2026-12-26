/* ==========================================================================
   Swipe v3 — Shared Utilities, 16 Categories & Safe Sanitization Helpers
   ========================================================================== */

import { validateExplainer, validateStudy } from './diagrams/diagramSchema.js?v=10.0';

export const VOICE_CATALOG = [
  { id: 'Kore', name: 'Kore', gender: 'F', tone: 'Firme', label: 'Kore · F · Firme', aura2: 'celeste' },
  { id: 'Puck', name: 'Puck', gender: 'M', tone: 'Enérgica', label: 'Puck · M · Enérgica', aura2: 'nestor' },
  { id: 'Aoede', name: 'Aoede', gender: 'F', tone: 'Cercana', label: 'Aoede · F · Cercana', aura2: 'diana' },
  { id: 'Charon', name: 'Charon', gender: 'M', tone: 'Seria', label: 'Charon · M · Seria', aura2: 'javier' },
  { id: 'Sulafat', name: 'Sulafat', gender: 'F', tone: 'Tranquila', label: 'Sulafat · F · Tranquila', aura2: 'estrella' },
  { id: 'Fenrir', name: 'Fenrir', gender: 'M', tone: 'Dinámica', label: 'Fenrir · M · Dinámica', aura2: 'alvaro' }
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
  }
];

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

  return {
    id,
    canonical_url: safeUrl(raw.canonical_url) || sourceUrl,
    title_hash: typeof raw.title_hash === 'string' ? raw.title_hash : '',
    kind,
    category,
    category_label: categoryMeta.label,
    headline,
    summary_beats: beats,
    takeaway,
    voice_script: voiceScript,
    source_name: sourceName,
    source_url: sourceUrl,
    published_at: typeof raw.published_at === 'string' ? raw.published_at : '',
    tags,
    image_url: normalizedImage?.url || '',
    image_alt: normalizedImage?.alt || headline,
    image_status: normalizedImage?.status || 'pending',
    image: normalizedImage,
    reveal: normalizeRevealMetadata(raw.reveal),
    explainer: validateExplainer(raw.explainer || raw.explainer_data),
    study: validateStudy(raw.study || raw.study_data),
    voice_name: VALID_VOICE_IDS.has(String(raw.voice_name || '')) ? String(raw.voice_name) : '',
    story: null, // 3D characters disabled in Swipe v7; legacy story_data preserved in D1 without deletion
    isNew: Boolean(raw.is_new || raw.isNew),
    whyShown: typeof raw.reason === 'string' && raw.reason.trim() ? raw.reason.trim() : '',
    created_at: typeof raw.created_at === 'string' ? raw.created_at : ''
  };
}
