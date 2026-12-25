/* ==========================================================================
   Swipe v7 — Schema Validator for Dual-Mode Content:
   1) `explainer` (version 3, format "diagram-2d"): 9 animated 2D diagram types
   2) `study` (version 1): structured text summary, steps & study flashcards
   STRICT RULES:
   - Never invent numbers: qualitative diagrams are explicitly flagged as "Esquema"
   - Warm editorial Swipe palette only (ZERO blues/cyans)
   ========================================================================== */

export const SUPPORTED_DIAGRAM_TYPES = new Set([
  'flujo',
  'barras',
  'lineas',
  'comparativa',
  'linea-tiempo',
  'mapa',
  'red',
  'zoom',
  'dato-clave',
  'pregunta-respuesta',
  'escala-visual',
  'anillo-progreso',
  'capas-corte',
  'antes-despues-visual',
  'pilas-monedas',
  'rejilla-puntos',
  'medidor',
  'escena-imagen',
  'cierre'
]);

const BANNED_GENERIC_TITLES = /^(el\s+punto\s+de\s+partida|punto\s+de\s+partida|comparativa|esquema|resumen|diagrama|gr[aá]fica|inicio|proceso|c[oó]mo\s+encajan\s+las\s+piezas|el\s+contraste\s+clave|lupa\s+al\s+detalle\s+clave|c[oó]mo\s+se\s+conecta\s+el\s+sistema)$/i;
const BANNED_PLACEHOLDER_LABELS = /^(causa|mecanismo|efecto|alcance|punto\s+de\s+partida|qu[eé]\s+cambia|resultado|origen|impacto|paso\s*\d+|lo\s+que\s+pasaba|situaci[oó]n\s+previa|inicio|proceso)$/i;

export function isPlaceholderScene(scene) {
  if (!scene || typeof scene !== 'object') return false;
  const els = Array.isArray(scene.elements) ? scene.elements : [];
  if (els.length < 2) return false;
  const hits = els.filter((e) => BANNED_PLACEHOLDER_LABELS.test(String(e?.label || '').trim())).length;
  return hits / els.length >= 0.5;
}

export const SUPPORTED_SCENE_ROLES = new Set([
  'hook',
  'build',
  'compare',
  'zoom',
  'closing'
]);

export const SUPPORTED_LEVELS = new Set(['simple', 'normal', 'tecnico']);

function clampNum(val, min, max, fallback) {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function cleanStr(val, maxLen = 220) {
  return String(val ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

function validateElements(rawElements, diagramType) {
  if (!Array.isArray(rawElements)) return [];
  const out = [];
  const seen = new Set();

  const maxLabelLen = diagramType === 'cierre' || diagramType === 'escena-imagen' ? 120 : 48;
  for (let i = 0; i < rawElements.length && out.length < 4; i += 1) {
    const el = rawElements[i];
    if (!el || typeof el !== 'object') continue;
    const label = cleanStr(el.label || el.title || el.name, maxLabelLen);
    if (!label) continue;

    const id = cleanStr(el.id, 24) || `e${out.length + 1}`;
    if (seen.has(id)) continue;
    seen.add(id);

    const numRaw = el.num !== undefined && el.num !== null && el.num !== '' ? Number(el.num) : null;
    const num = numRaw !== null && Number.isFinite(numRaw) ? numRaw : null;

    out.push({
      id,
      label,
      value: cleanStr(el.value ?? (num !== null ? String(num) : ''), 28),
      num,
      max_num: el.max_num !== undefined && el.max_num !== null && el.max_num !== '' && Number.isFinite(Number(el.max_num)) ? Number(el.max_num) : null,
      from_num: el.from_num !== undefined && el.from_num !== null && el.from_num !== '' && Number.isFinite(Number(el.from_num)) ? Number(el.from_num) : null,
      unit: cleanStr(el.unit || '', 12),
      detail: cleanStr(el.detail || el.note || label, 180),
      group: cleanStr(el.group || (i % 2 === 0 ? 'left' : 'right'), 16).toLowerCase(),
      date: cleanStr(el.date || el.step || '', 18),
      x: clampNum(el.x, 10, 90, 22 + (out.length % 3) * 28),
      y: clampNum(el.y, 16, 84, 34 + Math.floor(out.length / 3) * 32),
      highlight: Boolean(el.highlight),
      logo: cleanStr(el.logo || el.logo_key || '', 32).toLowerCase(),
      logo_domain: cleanStr(el.logo_domain || '', 80).toLowerCase(),
      cue_word: cleanStr(el.cue_word || el.reveal_word || '', 36)
    });
  }

  // Ensure bars/lines with no real numbers are treated honestly as qualitative
  if (diagramType === 'barras' || diagramType === 'lineas') {
    const hasNumeric = out.some((e) => e.num !== null && e.num >= 0);
    if (!hasNumeric) {
      out.forEach((e, idx) => {
        e.qualitativeRank = idx + 1;
      });
    }
  }

  return out;
}

function validateLinks(rawLinks, validIds) {
  if (!Array.isArray(rawLinks)) return [];
  const out = [];
  for (let i = 0; i < rawLinks.length && out.length < 8; i += 1) {
    const l = rawLinks[i];
    if (!l || typeof l !== 'object') continue;
    const from = cleanStr(l.from || l.from_id, 24);
    const to = cleanStr(l.to || l.to_id, 24);
    if (!from || !to || from === to) continue;
    if (validIds.size > 0 && (!validIds.has(from) || !validIds.has(to))) continue;
    out.push({
      from,
      to,
      label: cleanStr(l.label, 28)
    });
  }
  return out;
}

/**
 * Validates `item.explainer` (version 3, diagram-2d).
 * Returns normalized explainer or `null` if invalid.
 */
export function validateExplainer(raw) {
  if (!raw || typeof raw !== 'object') return null;
  if (Number(raw.version) !== 3 && String(raw.format || '').toLowerCase() !== 'diagram-2d') {
    return null;
  }

  const rawScenes = Array.isArray(raw.scenes) ? raw.scenes : [];
  if (rawScenes.length < 3) return null;

  const scenes = [];
  let sumDur = 0;

  for (let i = 0; i < rawScenes.length && scenes.length < 10; i += 1) {
    const sc = rawScenes[i];
    if (!sc || typeof sc !== 'object') continue;

    const voiceText = cleanStr(sc.voice_text || sc.dialogue || sc.subtitle, 240);
    if (!voiceText || voiceText.split(/\s+/).length < 3) continue;

    const subtitle = cleanStr(sc.subtitle || voiceText, 240);
    const typeRaw = cleanStr(sc.diagram_type || sc.type || 'flujo', 24).toLowerCase();
    const diagramType = SUPPORTED_DIAGRAM_TYPES.has(typeRaw) ? typeRaw : 'flujo';

    const roleRaw = cleanStr(
      sc.role || (i === 0 ? 'hook' : i === rawScenes.length - 1 ? 'closing' : 'build'),
      16
    ).toLowerCase();
    const role = SUPPORTED_SCENE_ROLES.has(roleRaw) ? roleRaw : 'build';

    const elements = validateElements(sc.elements, diagramType);
    if (elements.length === 0 && diagramType !== 'cierre') continue;

    const validIds = new Set(elements.map((e) => e.id));
    const links = validateLinks(sc.links, validIds);

    const hasRealNumbers = elements.some((e) => e.num !== null);
    const isQualitative =
      typeof sc.is_qualitative === 'boolean'
        ? sc.is_qualitative || ((diagramType === 'barras' || diagramType === 'lineas') && !hasRealNumbers)
        : !hasRealNumbers;

    const badge = cleanStr(sc.badge || (isQualitative ? 'Esquema' : 'Datos reales'), 24);
    const duration = clampNum(sc.duration, 2.0, 6.0, 3.2);
    sumDur += duration;

    const focusRaw = cleanStr(sc.focus_id, 24);
    const focusId = validIds.has(focusRaw) ? focusRaw : elements[0]?.id || '';
    const zoomRaw = cleanStr(sc.zoom_target, 24);
    const zoomTarget = validIds.has(zoomRaw) ? zoomRaw : diagramType === 'zoom' ? focusId : '';

    const words = voiceText.split(/\s+/);
    const fallbackTrigger =
      (words.find((w) => w.replace(/[^a-záéíóúüñ0-9]/gi, '').length >= 4) || words[0] || '')
        .replace(/[^a-záéíóúüñ0-9]/gi, '');

    const rawTitle = cleanStr(sc.title || '', 56);
    if (BANNED_GENERIC_TITLES.test(rawTitle) || isPlaceholderScene(sc)) {
      continue;
    }
    const title = rawTitle;
    const teachesVisually = cleanStr(sc.teaches_visually || sc.visual_goal || '', 120);

    const rawImg = cleanStr(sc.image_url || '', 320);
    const safeImg = /^(\/assets\/|\/api\/image\/|\/api\/real-photo\?u=|https:\/\/)/i.test(rawImg) ? rawImg : '';
    const rawPhoto = cleanStr(sc.photo_url || '', 360);
    const safePhoto = /^(\/api\/real-photo\?u=|\/assets\/|https:\/\/)/i.test(rawPhoto) ? rawPhoto : '';
    const photoCredit = cleanStr(sc.photo_credit || '', 64);
    const rawLogos = Array.isArray(sc.logos) ? sc.logos : [];
    const safeLogos = rawLogos
      .map((lg) => {
        if (!lg || typeof lg !== 'object') return null;
        const key = cleanStr(lg.key || lg.logo || '', 32).toLowerCase();
        const domain = cleanStr(lg.domain || lg.logo_domain || '', 80).toLowerCase();
        if (!key && !domain) return null;
        return { key, domain, cue_word: cleanStr(lg.cue_word || '', 36) };
      })
      .filter(Boolean)
      .slice(0, 3);

    scenes.push({
      id: cleanStr(sc.id, 20) || `sc${scenes.length + 1}`,
      role,
      duration,
      diagram_type: diagramType,
      is_qualitative: isQualitative,
      badge,
      title,
      teaches_visually: teachesVisually,
      voice_text: voiceText,
      subtitle,
      trigger_word: cleanStr(sc.trigger_word || fallbackTrigger, 36),
      focus_id: focusId,
      zoom_target: zoomTarget,
      callout: cleanStr(sc.callout || '', 84),
      logo: cleanStr(sc.logo || sc.brand_logo || '', 32).toLowerCase(),
      logo_domain: cleanStr(sc.logo_domain || '', 80).toLowerCase(),
      logos: safeLogos,
      image_url: safeImg,
      photo_url: safePhoto,
      photo_credit: photoCredit,
      elements,
      links
    });
  }

  if (scenes.length < 3) return null;

  const levelRaw = cleanStr(raw.level || 'normal', 16).toLowerCase();

  const styleRaw = cleanStr(raw.style || '', 24).toLowerCase();
  const hookBanner = cleanStr(raw.hook_banner || '', 72);

  return {
    version: 3,
    revision: Number.isFinite(Number(raw.revision)) ? Number(raw.revision) : undefined,
    format: 'diagram-2d',
    style: styleRaw === 'tekia-short' ? 'tekia-short' : '',
    hook_banner: hookBanner,
    photo_checked: Boolean(raw.photo_checked),
    level: SUPPORTED_LEVELS.has(levelRaw) ? levelRaw : 'normal',
    total_duration: Math.round(sumDur * 10) / 10,
    hook_question: cleanStr(raw.hook_question || scenes[0]?.voice_text || '', 140),
    scenes
  };
}

/**
 * Validates `item.study` (text summary + steps + 3-5 study flashcards).
 */
export function validateStudy(raw) {
  if (!raw || typeof raw !== 'object') return null;

  const summarySentences = Array.isArray(raw.summary_sentences)
    ? raw.summary_sentences.map((s) => cleanStr(s, 220)).filter((s) => s.length >= 12).slice(0, 6)
    : [];

  const simpleSummary = Array.isArray(raw.simple_summary)
    ? raw.simple_summary.map((s) => cleanStr(s, 200)).filter((s) => s.length >= 10).slice(0, 5)
    : [];

  const steps = Array.isArray(raw.steps)
    ? raw.steps
        .map((st, idx) => {
          if (!st || typeof st !== 'object') return null;
          const body = cleanStr(st.body || st.text, 240);
          if (!body) return null;
          const dtype = cleanStr(st.diagram_type || 'flujo', 24).toLowerCase();
          const diagramType = SUPPORTED_DIAGRAM_TYPES.has(dtype) ? dtype : 'flujo';
          const elements = validateElements(st.elements, diagramType);
          const validIds = new Set(elements.map((e) => e.id));
          const rawStepTitle = cleanStr(st.title || '', 56);
          const safeTitle =
            !rawStepTitle || BANNED_GENERIC_TITLES.test(rawStepTitle)
              ? cleanStr(body.split(/[.!?]/)[0] || body, 48)
              : rawStepTitle;
          return {
            scene_id: cleanStr(st.scene_id || `sc${idx + 1}`, 20),
            title: safeTitle,
            body,
            diagram_type: diagramType,
            is_qualitative: Boolean(st.is_qualitative ?? !elements.some((e) => e.num !== null)),
            elements,
            links: validateLinks(st.links, validIds)
          };
        })
        .filter(Boolean)
        .slice(0, 8)
    : [];

  const flashcards = Array.isArray(raw.flashcards)
    ? raw.flashcards
        .map((fc, idx) => {
          if (!fc || typeof fc !== 'object') return null;
          const front = cleanStr(fc.front || fc.question, 160);
          const back = cleanStr(fc.back || fc.answer, 240);
          if (!front || !back) return null;
          return {
            id: cleanStr(fc.id, 24) || `fc${idx + 1}`,
            tag: cleanStr(fc.tag || 'Clave', 24),
            front,
            back
          };
        })
        .filter(Boolean)
        .slice(0, 5)
    : [];

  if (summarySentences.length < 2 && flashcards.length < 2) return null;

  const levelRaw = cleanStr(raw.level || 'normal', 16).toLowerCase();
  return {
    version: 1,
    level: SUPPORTED_LEVELS.has(levelRaw) ? levelRaw : 'normal',
    summary_sentences: summarySentences,
    simple_summary: simpleSummary,
    steps,
    flashcards
  };
}

/**
 * Clean deterministic client fallback for study mode when an item doesn't yet
 * have `study_data` (uses 100% real fields from the item — zero invented facts).
 */
export function buildFallbackStudyFromItem(item) {
  const beats = Array.isArray(item?.summary_beats) ? item.summary_beats : [];
  const takeaway = cleanStr(
    String(item?.takeaway || '').replace(/^\s*qu[eé]date\s+con\s+esto\s*:\s*/i, ''),
    220
  );
  const summarySentences = [...beats, takeaway].filter(Boolean).slice(0, 5);
  const simpleSummary = [
    `En resumen fácil: ${beats[0] || item?.headline || ''}`,
    beats[1] || '',
    takeaway ? `Lo importante para recordar: ${takeaway}` : ''
  ].filter(Boolean);

  const steps = (item?.explainer?.scenes || []).map((sc, idx) => ({
    scene_id: sc.id,
    title: sc.title || `Paso ${idx + 1}`,
    body: sc.voice_text || sc.subtitle,
    diagram_type: sc.diagram_type,
    is_qualitative: sc.is_qualitative,
    elements: sc.elements,
    links: sc.links
  }));

  if (steps.length === 0) {
    beats.forEach((b, idx) => {
      steps.push({
        scene_id: `sc${idx + 1}`,
        title: idx === 0 ? 'Qué ha pasado' : idx === 1 ? 'Cómo funciona' : 'Impacto clave',
        body: b,
        diagram_type: idx === 0 ? 'flujo' : 'comparativa',
        is_qualitative: true,
        elements: [
          { id: 'e1', label: 'Punto clave', value: '', num: null, detail: b, group: 'left', x: 30, y: 50, highlight: true }
        ],
        links: []
      });
    });
  }

  const flashcards = [];
  if (beats[0]) {
    flashcards.push({
      id: 'fc1',
      tag: 'Qué pasó',
      front: `¿Cuál es la idea principal de «${cleanStr(item?.headline, 72)}»?`,
      back: beats[0]
    });
  }
  if (beats[1]) {
    flashcards.push({
      id: 'fc2',
      tag: 'Mecanismo',
      front: '¿Cómo ocurre o qué detalle técnico lo explica?',
      back: beats[1]
    });
  }
  if (takeaway) {
    flashcards.push({
      id: 'fc3',
      tag: 'Por qué importa',
      front: '¿Con qué enseñanza práctica deberías quedarte?',
      back: takeaway
    });
  }
  if (item?.reveal?.prompt && item?.reveal?.answer) {
    flashcards.push({
      id: 'fc4',
      tag: 'Dato clave',
      front: item.reveal.prompt,
      back: item.reveal.answer
    });
  }

  return {
    version: 1,
    level: 'normal',
    summary_sentences: summarySentences,
    simple_summary: simpleSummary,
    steps,
    flashcards
  };
}
