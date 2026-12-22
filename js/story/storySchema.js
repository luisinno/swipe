/* ==========================================================================
   Swipe 3D — Strict Client-Side Story JSON Validator (`storySchema.js`)
   - Primary: `version: 2` (`format: "acted-3d"`) with Cora & Naro low-poly
     actors, `laboratorio`/`oficina-tech` scenarios, camera cuts, real MP3
     dialogue & interactive props (`globo`, `red`, `grafica`)
   - Backwards compatible with `version: 1` (`globo`/`grafica`/`red` beats)
   - Enforces warm non-blue palette (ZERO blue/cyan/indigo)
   ========================================================================== */

export const SUPPORTED_TEMPLATES = new Set([
  'globo',
  'grafica',
  'red',
  'comparativa',
  'linea-tiempo',
  'orbita',
  'objeto'
]);
export const SUPPORTED_SCENES = new Set([
  'laboratorio',
  'oficina-tech',
  'espacio',
  'ciudad',
  'naturaleza',
  'aula',
  'neutro'
]);
export const SUPPORTED_SFX = new Set(['pop', 'whoosh', 'ding', 'boing']);
export const SUPPORTED_SPEAKERS = new Set(['cora', 'naro']);
export const SUPPORTED_CAMERA_SHOTS = new Set(['general', 'medio', 'primer_plano']);
export const SUPPORTED_EXPRESSIONS = new Set([
  'normal',
  'sorpresa',
  'duda',
  'alegria',
  'enfado',
  'guino'
]);
export const SUPPORTED_GESTURES = new Set([
  'senalar',
  'encoger_hombros',
  'saludar',
  'sujetar',
  'teclear',
  'celebrar'
]);
export const SUPPORTED_FACINGS = new Set(['camera', 'cora', 'naro', 'prop']);
export const VALID_BEAT_ROLES = new Set(['hook', 'what', 'why', 'closing']);
export const VALID_SHOT_ROLES = new Set(['hook', 'banter', 'demo', 'closing']);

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

function validateGloboObjects(rawObjects, palette) {
  if (!Array.isArray(rawObjects)) return [];
  const valid = [];
  const seenIds = new Set();

  rawObjects.forEach((obj, idx) => {
    if (!obj || typeof obj !== 'object') return;
    const kind = String(obj.kind || 'marker').trim().toLowerCase();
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

  return valid.some((o) => o.kind === 'marker') ? valid : [];
}

function validateGraficaObjects(rawObjects, palette) {
  if (!Array.isArray(rawObjects)) return [];
  const valid = [];
  const seenIds = new Set();

  rawObjects.forEach((obj, idx) => {
    if (!obj || typeof obj !== 'object') return;
    const kind = String(obj.kind || 'bar').trim().toLowerCase();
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
    const kind = String(obj.kind || 'node').trim().toLowerCase();
    const id = typeof obj.id === 'string' && obj.id.trim() ? obj.id.trim() : `n-${idx}`;
    if (seenIds.has(id)) return;

    if (kind === 'node') {
      const label = typeof obj.label === 'string' ? obj.label.trim() : '';
      const rawPos = Array.isArray(obj.pos) ? obj.pos : [0, 0, 0];
      if (!label || rawPos.length < 3) return;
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

  return valid.some((o) => o.kind === 'node') ? valid : [];
}

function validateGenericPropObjects(rawObjects, palette) {
  if (!Array.isArray(rawObjects)) return [];
  const valid = [];
  const seenIds = new Set();
  const warmCycle = [
    palette.accent || DEFAULT_WARM_PALETTE.accent,
    palette.secondary || DEFAULT_WARM_PALETTE.secondary,
    palette.highlight || DEFAULT_WARM_PALETTE.highlight,
    DEFAULT_WARM_PALETTE.sage,
    DEFAULT_WARM_PALETTE.plum
  ];

  rawObjects.forEach((obj, idx) => {
    if (!obj || typeof obj !== 'object') return;
    const label = typeof obj.label === 'string' ? obj.label.trim() : '';
    if (!label) return;
    const id = typeof obj.id === 'string' && obj.id.trim() ? obj.id.trim() : `o-${idx}`;
    if (seenIds.has(id)) return;
    seenIds.add(id);

    const rawVal = obj.display_value ?? obj.value ?? '';
    const displayValue = typeof rawVal === 'string' ? rawVal.trim() : String(rawVal);

    valid.push({
      kind: String(obj.kind || 'item').trim().toLowerCase(),
      id,
      label,
      value: displayValue,
      display_value: displayValue,
      detail: typeof obj.detail === 'string' ? obj.detail.trim() : '',
      color: sanitizeWarmHex(obj.color, warmCycle[idx % warmCycle.length])
    });
  });

  return valid;
}

function validatePropData(type, rawData, palette) {
  if (type === 'globo') return validateGloboObjects(rawData, palette);
  if (type === 'grafica') return validateGraficaObjects(rawData, palette);
  if (type === 'red') return validateRedObjects(rawData, palette);
  if (SUPPORTED_TEMPLATES.has(type)) return validateGenericPropObjects(rawData, palette);
  return [];
}

function normalizeCharacterPose(rawPose, defaultPos, defaultFacing) {
  const pose = rawPose && typeof rawPose === 'object' ? rawPose : {};
  const rawPos = Array.isArray(pose.pos) && pose.pos.length >= 3 ? pose.pos : defaultPos;
  const facingRaw = String(pose.facing || defaultFacing).trim().toLowerCase();
  const exprRaw = String(pose.expression || 'normal').trim().toLowerCase();
  const gestRaw = String(pose.gesture || 'saludar').trim().toLowerCase();

  return {
    pos: [
      clampNum(rawPos[0], -2.6, 2.6, defaultPos[0]),
      clampNum(rawPos[1], -0.4, 1.0, defaultPos[1]),
      clampNum(rawPos[2], -1.8, 1.8, defaultPos[2])
    ],
    facing: SUPPORTED_FACINGS.has(facingRaw) ? facingRaw : defaultFacing,
    expression: SUPPORTED_EXPRESSIONS.has(exprRaw) ? exprRaw : 'normal',
    gesture: SUPPORTED_GESTURES.has(gestRaw) ? gestRaw : 'senalar'
  };
}

function validateActedStoryV2(rawStory) {
  const format = String(rawStory.format || 'acted-3d').trim().toLowerCase();
  if (format !== 'acted-3d') return null;

  const sceneRaw = String(rawStory.scene || 'oficina-tech').trim().toLowerCase();
  const rootScene = SUPPORTED_SCENES.has(sceneRaw) ? sceneRaw : 'oficina-tech';

  const rawSpeakers = rawStory.speakers && typeof rawStory.speakers === 'object' ? rawStory.speakers : {};
  const speakers = {
    cora: {
      name:
        typeof rawSpeakers.cora?.name === 'string' && rawSpeakers.cora.name.trim()
          ? rawSpeakers.cora.name.trim()
          : 'Cora',
      voice: typeof rawSpeakers.cora?.voice === 'string' ? rawSpeakers.cora.voice.trim() : 'celeste',
      color: sanitizeWarmHex(rawSpeakers.cora?.color, '#EF5A6F')
    },
    naro: {
      name:
        typeof rawSpeakers.naro?.name === 'string' && rawSpeakers.naro.name.trim()
          ? rawSpeakers.naro.name.trim()
          : 'Naro',
      voice: typeof rawSpeakers.naro?.voice === 'string' ? rawSpeakers.naro.voice.trim() : 'nestor',
      color: sanitizeWarmHex(rawSpeakers.naro?.color, '#F58529')
    }
  };

  const palette = {
    accent: speakers.cora.color,
    secondary: speakers.naro.color,
    highlight: DEFAULT_WARM_PALETTE.highlight
  };

  if (!Array.isArray(rawStory.shots) || rawStory.shots.length < 3) return null;

  const validShots = [];
  for (let i = 0; i < rawStory.shots.length && validShots.length < 14; i += 1) {
    const rawShot = rawStory.shots[i];
    if (!rawShot || typeof rawShot !== 'object') continue;

    const dialogue = typeof rawShot.dialogue === 'string' ? rawShot.dialogue.trim() : '';
    if (!dialogue) continue;

    const speakerRaw = String(rawShot.speaker || 'cora').trim().toLowerCase();
    const speaker = SUPPORTED_SPEAKERS.has(speakerRaw) ? speakerRaw : 'cora';

    const shotSceneRaw = String(rawShot.scene || rootScene).trim().toLowerCase();
    const scene = SUPPORTED_SCENES.has(shotSceneRaw) ? shotSceneRaw : rootScene;

    const camRaw = String(rawShot.camera_shot || 'general').trim().toLowerCase();
    const cameraShot = SUPPORTED_CAMERA_SHOTS.has(camRaw) ? camRaw : 'general';

    const roleRaw = String(rawShot.role || 'demo').trim().toLowerCase();
    const role = VALID_SHOT_ROLES.has(roleRaw) ? roleRaw : 'demo';

    const duration = clampNum(rawShot.duration, 1.8, 10.0, 3.2);

    const triggerWord =
      typeof rawShot.trigger_word === 'string' ? rawShot.trigger_word.trim().slice(0, 40) : '';
    const sfxRaw = typeof rawShot.sfx === 'string' ? rawShot.sfx.trim().toLowerCase() : '';
    const sfx = SUPPORTED_SFX.has(sfxRaw) ? sfxRaw : '';
    const voiceStyle =
      typeof rawShot.voice_style === 'string' ? rawShot.voice_style.trim().slice(0, 90) : '';

    const charsRaw =
      rawShot.characters && typeof rawShot.characters === 'object' ? rawShot.characters : {};
    const characters = {
      cora: normalizeCharacterPose(charsRaw.cora, [-0.95, 0, 0.18], 'naro'),
      naro: normalizeCharacterPose(charsRaw.naro, [0.95, 0, 0.18], 'cora')
    };

    let prop = null;
    if (rawShot.prop && typeof rawShot.prop === 'object') {
      const propType = String(rawShot.prop.type || '').trim().toLowerCase();
      if (SUPPORTED_TEMPLATES.has(propType)) {
        const dataList = validatePropData(propType, rawShot.prop.data, palette);
        if (dataList.length > 0) {
          prop = {
            type: propType,
            focus_id:
              typeof rawShot.prop.focus_id === 'string' ? rawShot.prop.focus_id.trim() : '',
            data: dataList
          };
        }
      }
    }

    let comicFx = null;
    if (rawShot.comic_fx && typeof rawShot.comic_fx === 'object') {
      const fxText = typeof rawShot.comic_fx.text === 'string' ? rawShot.comic_fx.text.trim() : '';
      const fxTarget = String(rawShot.comic_fx.target || speaker).trim().toLowerCase();
      if (fxText) {
        comicFx = {
          text: fxText.slice(0, 16),
          target: SUPPORTED_SPEAKERS.has(fxTarget) ? fxTarget : speaker,
          color: sanitizeWarmHex(
            rawShot.comic_fx.color,
            fxTarget === 'naro' ? speakers.naro.color : speakers.cora.color
          )
        };
      }
    }

    validShots.push({
      id:
        typeof rawShot.id === 'string' && rawShot.id.trim()
          ? rawShot.id.trim()
          : `s${validShots.length + 1}`,
      role,
      duration,
      scene,
      speaker,
      dialogue,
      camera_shot: cameraShot,
      characters,
      prop,
      comic_fx: comicFx,
      trigger_word: triggerWord,
      sfx,
      voice_style: voiceStyle
    });
  }

  if (validShots.length < 3) return null;

  const computedTotal = validShots.reduce((sum, s) => sum + s.duration, 0);
  const declaredTotal = Number(rawStory.total_duration);
  const totalDuration = Number.isFinite(declaredTotal) ? declaredTotal : computedTotal;
  if (totalDuration < 15 || totalDuration > 70) return null;

  const primaryPropType = validShots.find((s) => s.prop?.type)?.prop?.type || 'objeto';

  return {
    version: 2,
    revision: Number.isFinite(Number(rawStory.revision)) ? Math.max(1, Math.floor(Number(rawStory.revision))) : 1,
    format: 'acted-3d',
    template: primaryPropType,
    scene: rootScene,
    total_duration: Math.round(totalDuration * 10) / 10,
    palette,
    speakers,
    shots: validShots
  };
}

function normalizeCameraV1(rawCam, template) {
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

function validateStoryV1(rawStory) {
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

    const objects = validatePropData(template, rawBeat.objects, palette);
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
      camera: normalizeCameraV1(rawBeat.camera, template),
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

  if (validBeats.length < 3 || validBeats.length > 5) return null;

  const computedDuration = validBeats.reduce((sum, b) => sum + b.duration, 0);
  const declaredDuration = Number(rawStory.total_duration);
  const totalDuration = Number.isFinite(declaredDuration) ? declaredDuration : computedDuration;
  if (totalDuration < 15 || totalDuration > 30) return null;

  return {
    version: 1,
    format: 'diagram-3d',
    template,
    total_duration: Math.round(totalDuration * 10) / 10,
    palette,
    beats: validBeats
  };
}

/**
 * Validates and normalizes `item.story` (v2 acted-3d or v1 diagram-3d).
 * Returns `null` if invalid so the card cleanly falls back to the AI illustration.
 */
export function validateStory(rawStory) {
  if (!rawStory || typeof rawStory !== 'object') return null;
  const version = Number(rawStory.version ?? 1);
  if (version === 2) return validateActedStoryV2(rawStory);
  if (version === 1) return validateStoryV1(rawStory);
  return null;
}
