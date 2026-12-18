/* ==========================================================================
   Swipe — Shared Utilities, Categories & Safe Sanitization Helpers
   ========================================================================== */

export const CATEGORIES = [
  {
    slug: 'ia',
    label: 'IA',
    fullLabel: 'Inteligencia Artificial',
    defaultWeight: 90,
    description: 'Modelos, agentes, herramientas prácticas y seguridad en IA.'
  },
  {
    slug: 'tecnologia',
    label: 'Tecnología',
    fullLabel: 'Tecnología',
    defaultWeight: 75,
    description: 'Hardware, energía, semiconductores y software que impacta tu día.'
  },
  {
    slug: 'salud',
    label: 'Salud',
    fullLabel: 'Salud',
    defaultWeight: 70,
    description: 'Evidencia científica aplicable sobre cuerpo, sueño y salud mental.'
  },
  {
    slug: 'habitos',
    label: 'Hábitos',
    fullLabel: 'Hábitos',
    defaultWeight: 65,
    description: 'Enfoque, rutinas sostenibles y sistemas contra la fatiga digital.'
  },
  {
    slug: 'desarrollo',
    label: 'Desarrollo personal',
    fullLabel: 'Desarrollo personal',
    defaultWeight: 65,
    description: 'Modelos mentales, toma de decisiones, bienestar y vínculos.'
  },
  {
    slug: 'estudios',
    label: 'Estudios',
    fullLabel: 'Estudios',
    defaultWeight: 65,
    description: 'Ciencia del aprendizaje, memoria activa y técnicas eficaces.'
  }
];

export const CATEGORY_MAP = Object.fromEntries(
  CATEGORIES.map((cat) => [cat.slug, cat])
);

export const VALID_CATEGORY_SLUGS = new Set(CATEGORIES.map((c) => c.slug));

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
 * Prevents javascript:, data:, vbscript: and malformed links.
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

export function stripTakeawayPrefix(text) {
  if (typeof text !== 'string') return '';
  return text.replace(/^\s*qu[eé]date\s+con\s+esto\s*:\s*/i, '').trim();
}

export function formatShortDate(isoString) {
  if (!isoString) return '';
  try {
    const raw = String(isoString);
    // Support YYYY-MM-DD without UTC timezone shift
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

  const rawCategory = normalizeText(String(raw.category || ''));
  const category = VALID_CATEGORY_SLUGS.has(rawCategory) ? rawCategory : 'tecnologia';
  const categoryMeta = CATEGORY_MAP[category];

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

  const sourceName =
    typeof raw.source_name === 'string' && raw.source_name.trim()
      ? raw.source_name.trim()
      : new URL(sourceUrl).hostname.replace(/^www\./, '');

  const tags = Array.isArray(raw.tags)
    ? raw.tags
        .map((t) => (typeof t === 'string' ? t.trim() : ''))
        .filter(Boolean)
    : [];

  return {
    id,
    canonical_url: safeUrl(raw.canonical_url) || sourceUrl,
    title_hash: typeof raw.title_hash === 'string' ? raw.title_hash : '',
    category,
    category_label:
      typeof raw.category_label === 'string' && raw.category_label.trim()
        ? raw.category_label.trim()
        : categoryMeta.label,
    headline,
    summary_beats: beats,
    takeaway,
    source_name: sourceName,
    source_url: sourceUrl,
    published_at: typeof raw.published_at === 'string' ? raw.published_at : '',
    tags,
    created_at: typeof raw.created_at === 'string' ? raw.created_at : ''
  };
}
