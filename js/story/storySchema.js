/* ==========================================================================
   Swipe 3D — Strict Client-Side Story JSON Validator (`storySchema.js`)
   - Enforces 15..30s total duration, 3..5 valid beats, <= 12 words per subtitle
   - Validates data-driven objects for `globo`, `grafica`, and `red`
   - Rejects beats without real data; returns `null` if < 3 valid beats remain
   - Guarantees warm non-blue palette (zero blue/cyan/indigo)
   ========================================================================== */

export const SUPPORTED_TEMPLATES = new Set(['globo', 'grafica', 'red']);
export const VALID_BEAT_ROLES = new Set(['hook', 'what', 'why', 'closing']);

export const DEFAULT_WARM_PALETTE = Object.freeze({
  accent: '#EF5A6F',
  secondary: '#F58529',
  highlight: '#E59A3C',
  plum: '#A64D79',
  sage: '#4E9A74',
  ivory: '#F7F3EE'
});

function clampNum(val, min, max, fallback) {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function rgbToHsv(r, g, b) {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const d = max - min;
  let h = 0;
  if (d > 0) {
    if (max === rn) h = ((gn - bn) / d) % 6;
    else if (max === gn) h = (bn - rn) / d + 2;
    else h = (rn - gn) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  const s = max === 0 ? 0 : d / max;
  return { h, s, v: max };
}

/**
 * Ensures any hex color coming from JSON is valid and strictly free of
 * blue/cyan/indigo tones (falls back to warm editorial palette).
 */
export function sanitizeWarmHex(raw, fallback = DEFAULT_WARM_PALETTE.accent) {
  if (typeof raw !== 'string') return fallback;
  const cleaned = raw.trim();
  const match = cleaned.match(/^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/);
  if (!match) return fallback;
  let hex = match[1];
  if (hex.length === 3) {
    hex = hex
      .split('')
      .map((c) => c + c)
      .join('');
  }
  const r = parseInt(hex.slice(0, 2), 16);
  const g = parseInt(hex.slice(2, 4), 16);
  const b = parseInt(hex.slice(4, 6), 16);

  // Neutral dark/light charcoal/ivory is allowed if channel spread <= 4
  if (Math.max(r, g, b) - Math.min(r, g, b) > 4) {
    const { h, s, v } = rgbToHsv(r, g, b);
    if (s > 0.08 && v > 0.05 && h >= 175 && h <= 265) {
      return fallback;
    }
  }
  return `#${hex.toUpperCase()}`;
}

export function trimSubtitleWords(raw, maxWords = 12) {
  if (typeof raw !== 'string') return '';
  const words = raw.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return '';
  if (words.length <= maxWords) return words.join(' ');
  const clipped = words.slice(0, maxWords).join(' ').replace(/[,:;—-]+$/, '');
  return clipped.endsWith('.') || clipped.endsWith('?') || clipped.endsWith('!')
    ? clipped
    : `${clipped}…`;
}

function normalizeCamera(rawCam, template) {
  const defaults =
    template === 'globo'
      ? { azimuth: 0.3, elevation: 0.28, distance: 4.9, drift: 0.1 }
      : template === 'grafica'
        ? { azimuth: 0.36, elevation: 0.34, distance: 5.8, drift: 0.08 }
        : { azimuth: 0.24, elevation: 0.22, distance: 6.1, drift: 0.1 };

  if (!rawCam || typeof rawCam !== 'object') return defaults;
  return {
    azimuth: clampNum(rawCam.azimuth, -Math.PI * 2, Math.PI * 2, defaults.azimuth),
    elevation: clampNum(rawCam.elevation, -0.8, 1.15, defaults.elevation),
    distance: clampNum(rawCam.distance, 3.0, 9.5, defaults.distance),
    drift: clampNum(rawCam.drift, 0, 0.35, defaults.drift)
  };
}

function validateGloboObjects(rawObjects, palette) {
  if (!Array.isArray(rawObjects)) return [];
  const valid = [];
  const seenIds = new Set();

  rawObjects.forEach((obj, idx) => {
    if (!obj || typeof obj !== 'object') return;
    const kind = String(obj.kind || '').trim().toLowerCase();
    const id = typeof obj.id === 'string' && obj.id.trim() ? obj.id.trim() : `g-${idx}`;
    if (seenIds.has(id)) return;

    if (kind === 'marker') {
      const label = typeof obj.label === 'string' ? obj.label.trim() : '';
      const lat = Number(obj.lat);
      const lon = Number(obj.lon);
      if (!label || !Number.isFinite(lat) || !Number.isFinite(lon)) return;
      if (lat < -90 || lat > 90 || lon < -180 || lon > 180) return;

      seenIds.add(id);
      valid.push({
        kind: 'marker',
        id,
        label,
        lat,
        lon,
        value: typeof obj.value === 'string' ? obj.value.trim() : String(obj.value ?? ''),
        detail: typeof obj.detail === 'string' ? obj.detail.trim() : '',
        color: sanitizeWarmHex(obj.color, palette.accent)
      });
    } else if (kind === 'arc') {
      const fromId = typeof obj.from_id === 'string' ? obj.from_id.trim() : '';
      const toId = typeof obj.to_id === 'string' ? obj.to_id.trim() : '';
      if (!fromId || !toId || fromId === toId) return;

      seenIds.add(id);
      valid.push({
        kind: 'arc',
        id,
        from_id: fromId,
        to_id: toId,
        label: typeof obj.label === 'string' ? obj.label.trim() : '',
        detail: typeof obj.detail === 'string' ? obj.detail.trim() : '',
        color: sanitizeWarmHex(obj.color, palette.secondary)
      });
    }
  });

  const hasMarker = valid.some((o) => o.kind === 'marker');
  return hasMarker ? valid : [];
}

function validateGraficaObjects(rawObjects, palette) {
  if (!Array.isArray(rawObjects)) return [];
  const valid = [];
  const seenIds = new Set();

  rawObjects.forEach((obj, idx) => {
    if (!obj || typeof obj !== 'object') return;
    const kind = String(obj.kind || '').trim().toLowerCase();
    const id = typeof obj.id === 'string' && obj.id.trim() ? obj.id.trim() : `b-${idx}`;
    if (seenIds.has(id)) return;

    if (kind === 'bar' || kind === 'point') {
      const label = typeof obj.label === 'string' ? obj.label.trim() : '';
      const value = Number(obj.value);
      if (!label || !Number.isFinite(value) || value < 0) return;

      const unit = typeof obj.unit === 'string' ? obj.unit.trim() : '';
      const displayValue =
        typeof obj.display_value === 'string' && obj.display_value.trim()
          ? obj.display_value.trim()
          : unit
            ? `${value} ${unit}`
            : String(value);

      const maxValRaw = Number(obj.max_value);
      const maxValue = Number.isFinite(maxValRaw) && maxValRaw > 0 ? maxValRaw : Math.max(value, 1);

      seenIds.add(id);
      valid.push({
        kind,
        id,
        label,
        value,
        unit,
        display_value: displayValue,
        detail: typeof obj.detail === 'string' ? obj.detail.trim() : '',
        color: sanitizeWarmHex(obj.color, idx % 2 === 0 ? palette.accent : palette.secondary),
        max_value: maxValue
      });
    }
  });

  return valid;
}

function validateRedObjects(rawObjects, palette) {
  if (!Array.isArray(rawObjects)) return [];
  const valid = [];
  const seenIds = new Set();

  rawObjects.forEach((obj, idx) => {
    if (!obj || typeof obj !== 'object') return;
    const kind = String(obj.kind || '').trim().toLowerCase();
    const id = typeof obj.id === 'string' && obj.id.trim() ? obj.id.trim() : `n-${idx}`;
    if (seenIds.has(id)) return;

    if (kind === 'node') {
      const label = typeof obj.label === 'string' ? obj.label.trim() : '';
      const rawPos = Array.isArray(obj.pos) ? obj.pos : null;
      if (!label || !rawPos || rawPos.length < 3) return;
      const x = Number(rawPos[0]);
      const y = Number(rawPos[1]);
      const z = Number(rawPos[2]);
      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return;

      seenIds.add(id);
      valid.push({
        kind: 'node',
        id,
        label,
        value: typeof obj.value === 'string' ? obj.value.trim() : String(obj.value ?? ''),
        detail: typeof obj.detail === 'string' ? obj.detail.trim() : '',
        pos: [
          clampNum(x, -3.6, 3.6, 0),
          clampNum(y, -2.4, 2.4, 0),
          clampNum(z, -2.6, 2.6, 0)
        ],
        color: sanitizeWarmHex(obj.color, palette.accent),
        size: clampNum(obj.size, 0.22, 0.65, 0.34)
      });
    } else if (kind === 'edge') {
      const fromId = typeof obj.from_id === 'string' ? obj.from_id.trim() : '';
      const toId = typeof obj.to_id === 'string' ? obj.to_id.trim() : '';
      if (!fromId || !toId || fromId === toId) return;

      seenIds.add(id);
      valid.push({
        kind: 'edge',
        id,
        from_id: fromId,
        to_id: toId,
        label: typeof obj.label === 'string' ? obj.label.trim() : '',
        active_from_beat: Number.isFinite(Number(obj.active_from_beat))
          ? Math.max(0, Math.floor(Number(obj.active_from_beat)))
          : 0
      });
    }
  });

  const hasNode = valid.some((o) => o.kind === 'node');
  return hasNode ? valid : [];
}

/**
 * Validates and normalizes an `item.story` payload.
 * Returns a clean normalized story object or `null` if invalid (triggering AI image fallback).
 */
export function validateStory(rawStory) {
  if (!rawStory || typeof rawStory !== 'object') return null;

  const version = Number(rawStory.version ?? 1);
  if (version !== 1) return null;

  const template = String(rawStory.template || '').trim().toLowerCase();
  if (!SUPPORTED_TEMPLATES.has(template)) return null;

  const rawPalette = rawStory.palette && typeof rawStory.palette === 'object' ? rawStory.palette : {};
  const palette = {
    accent: sanitizeWarmHex(rawPalette.accent, DEFAULT_WARM_PALETTE.accent),
    secondary: sanitizeWarmHex(rawPalette.secondary, DEFAULT_WARM_PALETTE.secondary),
    highlight: sanitizeWarmHex(rawPalette.highlight, DEFAULT_WARM_PALETTE.highlight)
  };

  if (!Array.isArray(rawStory.beats) || rawStory.beats.length < 3) return null;

  const fallbackRoles = ['hook', 'what', 'why', 'closing'];
  const validBeats = [];

  for (let i = 0; i < rawStory.beats.length && validBeats.length < 5; i += 1) {
    const rawBeat = rawStory.beats[i];
    if (!rawBeat || typeof rawBeat !== 'object') continue;

    const subtitle = trimSubtitleWords(rawBeat.subtitle, 12);
    if (!subtitle) continue;

    const sceneTypeRaw = String(rawBeat.scene_type || template).trim().toLowerCase();
    const sceneType = SUPPORTED_TEMPLATES.has(sceneTypeRaw) ? sceneTypeRaw : template;
    if (sceneType !== template) continue;

    let objects = [];
    if (template === 'globo') {
      objects = validateGloboObjects(rawBeat.objects, palette);
    } else if (template === 'grafica') {
      objects = validateGraficaObjects(rawBeat.objects, palette);
    } else if (template === 'red') {
      objects = validateRedObjects(rawBeat.objects, palette);
    }

    // Discard beats without real validated data objects
    if (objects.length === 0) continue;

    const rawRole = String(rawBeat.role || '').trim().toLowerCase();
    const role = VALID_BEAT_ROLES.has(rawRole)
      ? rawRole
      : fallbackRoles[Math.min(validBeats.length, fallbackRoles.length - 1)];

    const duration = clampNum(rawBeat.duration, 2.5, 10.0, 5.5);
    const voice =
      typeof rawBeat.voice === 'string' && rawBeat.voice.trim()
        ? rawBeat.voice.trim()
        : subtitle;

    const rawInteractive =
      rawBeat.interactive && typeof rawBeat.interactive === 'object'
        ? rawBeat.interactive
        : {};

    validBeats.push({
      id:
        typeof rawBeat.id === 'string' && rawBeat.id.trim()
          ? rawBeat.id.trim()
          : `b${validBeats.length + 1}`,
      role,
      duration,
      subtitle,
      voice,
      scene_type: sceneType,
      camera: normalizeCamera(rawBeat.camera, template),
      objects,
      interactive: {
        focus_id:
          typeof rawInteractive.focus_id === 'string' ? rawInteractive.focus_id.trim() : '',
        hint:
          typeof rawInteractive.hint === 'string' && rawInteractive.hint.trim()
            ? rawInteractive.hint.trim()
            : 'Toca un elemento para ver su dato'
      }
    });
  }

  // Must retain 3..5 valid data-backed beats
  if (validBeats.length < 3 || validBeats.length > 5) return null;

  const computedDuration = validBeats.reduce((sum, b) => sum + b.duration, 0);
  const declaredDuration = Number(rawStory.total_duration);
  const totalDuration = Number.isFinite(declaredDuration) ? declaredDuration : computedDuration;

  if (totalDuration < 15 || totalDuration > 30) return null;

  return {
    version: 1,
    template,
    total_duration: Math.round(totalDuration * 10) / 10,
    palette,
    beats: validBeats
  };
}
