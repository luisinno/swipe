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

const VALID_INTERACTION_TYPES = new Set(['parallax', 'hotspots', 'compare']);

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

function normalizeImageMetadata(rawImage, rawItem, fallbackAlt) {
  if (!rawImage || typeof rawImage !== 'object') return null;

  const url = safeUrl(rawImage.url);
  if (!url) return null;
  const thumbUrl = safeUrl(rawImage.thumb_url) || url;

  const rawType = String(
    rawImage.interaction_type || rawItem?.interaction_type || 'parallax'
  )
    .trim()
    .toLowerCase();
  const interactionType = VALID_INTERACTION_TYPES.has(rawType)
    ? rawType
    : 'parallax';

  const rawHotspots = Array.isArray(rawImage.hotspots)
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
    rawImage.compare && typeof rawImage.compare === 'object'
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

  return {
    url,
    thumb_url: thumbUrl,
    alt:
      (typeof rawImage.alt === 'string' && rawImage.alt.trim()) ||
      (typeof rawItem?.image_alt === 'string' && rawItem.image_alt.trim()) ||
      fallbackAlt,
    credit:
      (typeof rawImage.credit === 'string' && rawImage.credit.trim()) ||
      'Wikimedia Commons',
    license: typeof rawImage.license === 'string' ? rawImage.license.trim() : '',
    source_page: safeUrl(rawImage.source_page),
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
    image: normalizeImageMetadata(raw.image, raw, headline),
    created_at: typeof raw.created_at === 'string' ? raw.created_at : ''
  };
}
