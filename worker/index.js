/**
 * Swipe v3 — Cloudflare Worker (ES Module puro, 0 dependencias npm)
 *
 * Funciona tanto CON Cloudflare D1 (`env.DB`) como en modo degradado elegante
 * sin `env.DB` (leyendo `data/index.json` + `data/blocks/*.json` desde `env.ASSETS`).
 *
 * Endpoints:
 *   GET  /api/feed                    — Paginación real por cursor con algoritmo de 16 temas
 *   GET  /api/image/:id               — Imagen editorial IA única (Edge cache -> D1 -> Assets -> Flux)
 *   GET  /api/audio/:articleId/:shotId — Audio TTS natural MP3 (Deepgram Aura-2 ES + D1 + Edge cache)
 *   GET  /api/status                  — Auditoría real (D1, Workers AI, imágenes, historial de crons)
 *   POST /api/cron/run                — Disparo manual seguro (opcional `Authorization: Bearer CRON_SECRET`)
 *   *                                 — Frontend estático vía `env.ASSETS` con cabeceras PWA y seguridad
 */

const FLUX_MODEL = "@cf/black-forest-labs/flux-1-schnell";
const TTS_MODEL = "@cf/deepgram/aura-2-es";
const GEMINI_TTS_MODEL = "gemini-3.8-flash-lite-tts";
const GEMINI_INTERACTIONS_URL = "https://generativelanguage.googleapis.com/v1beta/interactions";
const LEGACY_STORY_BACKFILL_PER_RUN = 10;
const SPEAKER_VOICES = {
  cora: "celeste",
  naro: "nestor",
};
const SPEAKER_VOICE_FALLBACKS = {
  cora: ["celeste", "estrella", "diana"],
  naro: ["nestor", "javier", "alvaro"],
};
const GEMINI_SPEAKER_VOICES = {
  cora: "Kore",
  naro: "Puck",
};
const STORY_CATEGORY_SCENE = {
  ia: "oficina-tech",
  productividad: "oficina-tech",
  economia: "ciudad",
  cine: "ciudad",
  musica: "ciudad",
  deporte: "ciudad",
  ciencia: "laboratorio",
  salud: "laboratorio",
  psicologia: "aula",
  estudios: "aula",
  idiomas: "aula",
  matematicas: "aula",
  filosofia: "aula",
  historia: "neutro",
  curiosidades: "neutro",
  geografia: "naturaleza",
};
const VALID_STORY_SCENES = new Set([
  "laboratorio",
  "oficina-tech",
  "espacio",
  "ciudad",
  "naturaleza",
  "aula",
  "neutro",
]);
const VALID_STORY_PROPS = new Set([
  "globo",
  "grafica",
  "red",
  "comparativa",
  "linea-tiempo",
  "orbita",
  "objeto",
]);
const VALID_STORY_CAMERAS = new Set(["general", "medio", "primer_plano"]);
const VALID_STORY_ROLES = new Set(["hook", "banter", "demo", "closing"]);
const VALID_STORY_EXPRESSIONS = new Set(["normal", "sorpresa", "duda", "alegria", "enfado", "guino"]);
const VALID_STORY_GESTURES = new Set(["senalar", "encoger_hombros", "saludar", "sujetar", "teclear", "celebrar"]);
const VALID_STORY_FACINGS = new Set(["camera", "cora", "naro", "prop"]);
const VALID_STORY_SFX = new Set(["", "pop", "whoosh", "ding", "boing"]);
const WORKERS_AI_TEXT_MODELS = [
  "@cf/meta/llama-3.1-8b-instruct-fast",
  "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
];
const VALID_DIAGRAM_2D_TYPES = new Set([
  "flujo",
  "barras",
  "lineas",
  "comparativa",
  "linea-tiempo",
  "mapa",
  "red",
  "zoom",
  "dato-clave",
  "pregunta-respuesta",
  "cierre",
]);
  "red",
  "zoom",
  "cierre",
]);
const EXPLAINER_BACKFILL_PER_CRON = 8;
const GEMINI_API_BASE = "https://generativelanguage.googleapis.com/v1beta/models";
const GEMINI_FALLBACK_MODELS = [
  "gemini-3.8-flash",
  "gemini-3.6-flash",
  "gemini-3.5-flash-lite",
  "gemini-2.5-flash",
];

const USER_AGENT = "SwipeWorkerBot/3.0 (+https://github.com/swipe-app; RSS/Atom Reader)";

const CATEGORY_LABELS = {
  ia: "IA y tecnología",
  ciencia: "Ciencia",
  historia: "Historia",
  geografia: "Geografía",
  economia: "Economía y dinero",
  psicologia: "Psicología",
  salud: "Salud y hábitos",
  deporte: "Deporte",
  cine: "Cine",
  musica: "Música",
  idiomas: "Idiomas",
  matematicas: "Matemáticas",
  filosofia: "Filosofía",
  productividad: "Productividad",
  estudios: "Estudios",
  curiosidades: "Curiosidades",
};

const LEGACY_CATEGORY_MAP = {
  tecnologia: "ia",
  habitos: "salud",
  desarrollo: "psicologia",
};

const DEFAULT_WEIGHTS = {
  ia: 85,
  ciencia: 75,
  historia: 65,
  geografia: 60,
  economia: 70,
  psicologia: 70,
  salud: 75,
  deporte: 60,
  cine: 60,
  musica: 60,
  idiomas: 65,
  matematicas: 65,
  filosofia: 60,
  productividad: 75,
  estudios: 75,
  curiosidades: 70,
};

const TRACKING_PARAMS = new Set([
  "fbclid", "gclid", "dclid", "gbraid", "wbraid", "msclkid",
  "mc_cid", "mc_eid", "igshid", "ref", "ref_src", "ref_url",
  "si", "s", "ocid", "ncid", "cmpid", "rss", "source", "spm", "yclid",
]);

const D1_INIT_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS articles (
    id TEXT PRIMARY KEY,
    canonical_url TEXT UNIQUE NOT NULL,
    title_hash TEXT NOT NULL,
    kind TEXT NOT NULL DEFAULT 'news',
    category TEXT NOT NULL,
    category_label TEXT NOT NULL,
    headline TEXT NOT NULL,
    summary_beats TEXT NOT NULL,
    takeaway TEXT NOT NULL,
    voice_script TEXT NOT NULL,
    source_name TEXT NOT NULL,
    source_url TEXT NOT NULL,
    published_at TEXT NOT NULL,
    tags TEXT NOT NULL DEFAULT '[]',
    image_url TEXT,
    image_prompt TEXT,
    image_alt TEXT,
    image_status TEXT NOT NULL DEFAULT 'pending',
    interaction_type TEXT NOT NULL DEFAULT 'parallax',
    hotspots TEXT DEFAULT '[]',
    compare_data TEXT,
    reveal_data TEXT,
    story_data TEXT,
    explainer_data TEXT,
    study_data TEXT,
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_articles_published_at ON articles (published_at DESC, created_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_articles_category ON articles (category, published_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_articles_image_status ON articles (image_status, published_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_articles_title_hash ON articles (title_hash)`,
  `CREATE TABLE IF NOT EXISTS article_images (
    article_id TEXT PRIMARY KEY REFERENCES articles(id) ON DELETE CASCADE,
    content_type TEXT NOT NULL,
    data BLOB NOT NULL,
    model TEXT NOT NULL,
    created_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS story_audio (
    cache_key TEXT PRIMARY KEY,
    article_id TEXT NOT NULL,
    shot_id TEXT NOT NULL,
    speaker TEXT NOT NULL,
    content_type TEXT NOT NULL,
    data BLOB NOT NULL,
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_story_audio_article ON story_audio (article_id)`,
  `CREATE TABLE IF NOT EXISTS pipeline_runs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    trigger_source TEXT NOT NULL,
    scheduled_cron TEXT,
    started_at TEXT NOT NULL,
    finished_at TEXT NOT NULL,
    status TEXT NOT NULL,
    added_count INTEGER NOT NULL DEFAULT 0,
    images_generated INTEGER NOT NULL DEFAULT 0,
    images_pending INTEGER NOT NULL DEFAULT 0,
    details TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS idx_pipeline_runs_started_at ON pipeline_runs (started_at DESC)`,
  `CREATE TABLE IF NOT EXISTS user_profiles (
    id TEXT PRIMARY KEY,
    email TEXT UNIQUE,
    display_name TEXT,
    plan TEXT NOT NULL DEFAULT 'free',
    plan_status TEXT NOT NULL DEFAULT 'active',
    billing_customer_id TEXT UNIQUE,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS user_preferences (
    user_id TEXT PRIMARY KEY REFERENCES user_profiles(id) ON DELETE CASCADE,
    weights TEXT NOT NULL DEFAULT '{}',
    active_mode TEXT NOT NULL DEFAULT 'equilibrado',
    custom_topics TEXT NOT NULL DEFAULT '[]',
    blocked_words TEXT NOT NULL DEFAULT '[]',
    updated_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS user_interactions (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES user_profiles(id) ON DELETE CASCADE,
    item_id TEXT NOT NULL REFERENCES articles(id) ON DELETE CASCADE,
    liked INTEGER NOT NULL DEFAULT 0,
    disliked INTEGER NOT NULL DEFAULT 0,
    saved INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL,
    UNIQUE (user_id, item_id)
  )`,
];

let dbBootstrapped = false;
let assetsArchiveCache = { loadedAt: 0, items: [], latestDate: "" };

// ---------------------------------------------------------------------------
// Utilidades generales, normalización y horario España
// ---------------------------------------------------------------------------

function normalizeCategory(raw) {
  const slug = String(raw || "ia").trim().toLowerCase();
  const mapped = LEGACY_CATEGORY_MAP[slug] || slug;
  return CATEGORY_LABELS[mapped] ? mapped : "ia";
}

function normalizeText(value) {
  return String(value || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function normalizeUrl(raw) {
  const input = String(raw || "").trim();
  if (!input) return "";
  try {
    const parsed = new URL(input);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return "";
    parsed.hash = "";
    const kept = [];
    for (const [k, v] of parsed.searchParams.entries()) {
      const lk = k.toLowerCase();
      if (lk.startsWith("utm_") || TRACKING_PARAMS.has(lk)) continue;
      kept.push([k, v]);
    }
    kept.sort((a, b) => a[0].toLowerCase().localeCompare(b[0].toLowerCase()) || a[1].localeCompare(b[1]));
    parsed.search = "";
    for (const [k, v] of kept) parsed.searchParams.append(k, v);
    let path = parsed.pathname.replace(/\/{2,}/g, "/");
    if (path !== "/" && path.endsWith("/")) path = path.slice(0, -1);
    parsed.pathname = path;
    return parsed.toString();
  } catch {
    return "";
  }
}

async function sha256Hex(text, length = 32) {
  const bytes = new TextEncoder().encode(String(text || ""));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("")
    .slice(0, length);
}

function safeJsonParse(raw, fallback) {
  if (raw === null || raw === undefined || raw === "") return fallback;
  if (typeof raw !== "string") return raw;
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function encodeCursor(obj) {
  const json = JSON.stringify(obj);
  const bytes = new TextEncoder().encode(json);
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function decodeCursor(raw) {
  if (!raw || typeof raw !== "string") return { offset: 0 };
  try {
    const padded = raw.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((raw.length + 3) % 4);
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    const parsed = JSON.parse(new TextDecoder().decode(bytes));
    const offset = Number.isInteger(parsed?.offset) && parsed.offset >= 0 ? parsed.offset : 0;
    return { offset };
  } catch {
    return { offset: 0 };
  }
}

function decodeBase64ToBytes(b64) {
  const cleaned = String(b64 || "").replace(/^data:[^;]+;base64,/, "").replace(/\s+/g, "");
  const binary = atob(cleaned);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function detectImageContentType(bytes) {
  if (!bytes || bytes.length < 4) return "image/jpeg";
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return "image/png";
  if (bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46) return "image/webp";
  return "image/jpeg";
}

function constantTimeEqual(a, b) {
  const sa = String(a || "");
  const sb = String(b || "");
  if (sa.length !== sb.length) return false;
  let diff = 0;
  for (let i = 0; i < sa.length; i += 1) diff |= sa.charCodeAt(i) ^ sb.charCodeAt(i);
  return diff === 0;
}

function getSpainOffsetHours(now = new Date()) {
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: "Europe/Madrid",
      timeZoneName: "shortOffset",
    }).formatToParts(now);
    const tzName = parts.find((p) => p.type === "timeZoneName")?.value || "GMT+1";
    const match = tzName.match(/([+-])(\d{1,2})/);
    if (match) {
      const sign = match[1] === "-" ? -1 : 1;
      return sign * Number(match[2]);
    }
  } catch {
    // Fallback CET (+1)
  }
  return 1;
}

function formatSpainTime(now = new Date()) {
  try {
    return new Intl.DateTimeFormat("es-ES", {
      timeZone: "Europe/Madrid",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
      timeZoneName: "short",
    }).format(now);
  } catch {
    return now.toISOString();
  }
}

function shouldRunCronInSpain(cronExpr, now = new Date()) {
  if (!cronExpr) return { run: true, reason: "manual" };
  const offset = getSpainOffsetHours(now);
  if (cronExpr === "25 6 * * *") {
    return offset === 1
      ? { run: true, reason: "Invierno CET (+1): tanda mañana 07:25 España" }
      : { run: false, reason: `Cron 06:25 UTC omitido en verano (GMT+${offset})` };
  }
  if (cronExpr === "25 5 * * *") {
    return offset === 2
      ? { run: true, reason: "Verano CEST (+2): tanda mañana 07:25 España" }
      : { run: false, reason: `Cron 05:25 UTC omitido en invierno (GMT+${offset})` };
  }
  if (cronExpr === "25 17 * * *") {
    const localHour = offset === 2 ? "19:25" : "18:25";
    return { run: true, reason: `Tanda tarde ${localHour} España (GMT+${offset})` };
  }
  return { run: true, reason: `Cron personalizado: ${cronExpr}` };
}

function getNextScheduledSpainLabel(now = new Date()) {
  const offset = getSpainOffsetHours(now);
  const eveningHour = offset === 2 ? 19 : 18;
  try {
    const hm = new Intl.DateTimeFormat("en-GB", {
      timeZone: "Europe/Madrid",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).format(now);
    const [h, m] = hm.split(":").map(Number);
    const mins = h * 60 + m;
    if (mins < 7 * 60 + 25) return "Hoy 07:25 (hora de España)";
    if (mins < eveningHour * 60 + 25) return `Hoy ${eveningHour}:25 (hora de España)`;
    return "Mañana 07:25 (hora de España)";
  } catch {
    return "07:25 / 18:25 (hora de España)";
  }
}

function buildVoiceScript(headline, beats, takeaway) {
  const parts = [headline, ...(Array.isArray(beats) ? beats : []), takeaway]
    .map((p) => String(p || "").trim())
    .filter(Boolean);
  const joined = parts.join(" ");
  if (joined.length <= 480) return joined;
  return joined.slice(0, 477).replace(/\s+\S*$/, "") + "...";
}

function buildDefaultImagePrompt(headline, category) {
  const label = CATEGORY_LABELS[category] || "editorial knowledge";
  return (
    `Editorial photography or sleek modern illustration representing "${headline}" (${label}), ` +
    "warm atmospheric studio lighting, tactile magazine aesthetic, subtle coral and amber accents, " +
    "high detail, centered focal subject, no text, no letters, no watermark"
  );
}

function jsonResponse(payload, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      ...extraHeaders,
    },
  });
}

// ---------------------------------------------------------------------------
// Normalización de registro de artículo (D1 <-> API <-> Assets estáticos)
// ---------------------------------------------------------------------------

function normalizeArticleRecord(raw) {
  if (!raw || typeof raw !== "object") return null;
  const canonical = normalizeUrl(raw.canonical_url || raw.source_url || "");
  const headline = String(raw.headline || "").trim();
  if (!canonical || !headline) return null;

  const id = String(raw.id || "").trim() || `art-${Math.abs(hashString(canonical)).toString(36)}`;
  const category = normalizeCategory(raw.category);
  const categoryLabel = CATEGORY_LABELS[category];
  const kind = raw.kind === "evergreen" ? "evergreen" : "news";

  const rawBeats = safeJsonParse(raw.summary_beats, []);
  const summaryBeats = Array.isArray(rawBeats)
    ? rawBeats.map((b) => String(b || "").trim()).filter(Boolean).slice(0, 4)
    : [];

  const takeaway = String(raw.takeaway || "").trim();
  const voiceScript = String(raw.voice_script || "").trim() || buildVoiceScript(headline, summaryBeats, takeaway);
  const tags = Array.isArray(safeJsonParse(raw.tags, []))
    ? safeJsonParse(raw.tags, []).map((t) => String(t || "").trim().toLowerCase()).filter(Boolean).slice(0, 5)
    : [category];

  const rawHotspots = safeJsonParse(raw.hotspots, []);
  const hotspots = Array.isArray(rawHotspots) ? rawHotspots : [];
  const compare = safeJsonParse(raw.compare_data ?? raw.compare, null);
  const reveal = safeJsonParse(raw.reveal_data ?? raw.reveal, null);
  const story = safeJsonParse(raw.story_data ?? raw.story, null);
  const explainer = safeJsonParse(raw.explainer_data ?? raw.explainer, null);
  const study = safeJsonParse(raw.study_data ?? raw.study, null);

  let interactionType = String(raw.interaction_type || raw.image?.interaction_type || "parallax").toLowerCase();
  if (!["hotspots", "compare", "parallax"].includes(interactionType)) interactionType = "parallax";
  if (interactionType === "hotspots" && hotspots.length < 2) interactionType = "parallax";
  if (interactionType === "compare" && (!compare || !compare.before_note || !compare.after_note)) {
    interactionType = "parallax";
  }

  const imageUrl = String(raw.image_url || raw.image?.url || `/api/image/${encodeURIComponent(id)}`).trim();
  const imageAlt = String(raw.image_alt || raw.image?.alt || headline).trim().slice(0, 120);
  const imagePrompt = String(raw.image_prompt || "").trim() || buildDefaultImagePrompt(headline, category);
  const imageStatus = ["ready", "pending", "failed"].includes(raw.image_status)
    ? raw.image_status
    : raw.image?.status === "ready"
      ? "ready"
      : "pending";

  const publishedAt = String(raw.published_at || new Date().toISOString().slice(0, 10)).slice(0, 10);
  const createdAt = String(raw.created_at || `${publishedAt}T06:25:00Z`);

  return {
    id,
    canonical_url: canonical,
    title_hash: String(raw.title_hash || ""),
    kind,
    category,
    category_label: categoryLabel,
    headline,
    summary_beats: summaryBeats,
    takeaway,
    voice_script: voiceScript,
    source_name: String(raw.source_name || "Fuente verificada").trim(),
    source_url: String(raw.source_url || canonical).trim(),
    published_at: publishedAt,
    tags,
    image_url: imageUrl,
    image_prompt: imagePrompt,
    image_alt: imageAlt,
    image_status: imageStatus,
    interaction_type: interactionType,
    hotspots: interactionType === "hotspots" ? hotspots : [],
    compare: interactionType === "compare" ? compare : null,
    reveal: reveal && typeof reveal === "object" ? reveal : null,
    story: story && typeof story === "object" ? story : null,
    explainer: explainer && typeof explainer === "object" ? explainer : null,
    study: study && typeof study === "object" ? study : null,
    image: {
      url: imageUrl,
      thumb_url: imageUrl,
      alt: imageAlt,
      credit: "Ilustración generada por IA · Swipe",
      license: "AI Generated · Swipe",
      source_page: "",
      status: imageStatus,
      interaction_type: interactionType,
      hotspots: interactionType === "hotspots" ? hotspots : [],
      compare: interactionType === "compare" ? compare : null,
    },
    created_at: createdAt,
  };
}

function hashString(str) {
  let h = 0;
  for (let i = 0; i < str.length; i += 1) {
    h = (h * 31 + str.charCodeAt(i)) | 0;
  }
  return h;
}

// ---------------------------------------------------------------------------
// Carga de activos estáticos (`env.ASSETS`) y bootstrap de D1 (`env.DB`)
// ---------------------------------------------------------------------------

async function fetchAssetJson(env, origin, assetPath) {
  if (!env.ASSETS) return null;
  const cleanPath = assetPath.startsWith("/") ? assetPath : `/${assetPath}`;
  try {
    const res = await env.ASSETS.fetch(new Request(`${origin}${cleanPath}`));
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

async function loadArchiveFromAssets(env, origin) {
  const now = Date.now();
  if (assetsArchiveCache.items.length > 0 && now - assetsArchiveCache.loadedAt < 60_000) {
    return assetsArchiveCache;
  }

  const byUrl = new Map();
  const addItems = (list) => {
    if (!Array.isArray(list)) return;
    for (const raw of list) {
      const normalized = normalizeArticleRecord(raw);
      if (normalized && !byUrl.has(normalized.canonical_url)) {
        byUrl.set(normalized.canonical_url, normalized);
      }
    }
  };

  const indexJson = await fetchAssetJson(env, origin, "/data/index.json");
  if (indexJson && Array.isArray(indexJson.blocks) && indexJson.blocks.length > 0) {
    for (const blk of indexJson.blocks) {
      if (!blk?.path) continue;
      const blkJson = await fetchAssetJson(env, origin, blk.path);
      addItems(blkJson?.items);
    }
  }

  if (byUrl.size === 0) {
    const feedJson = await fetchAssetJson(env, origin, "/data/feed.json");
    addItems(Array.isArray(feedJson) ? feedJson : feedJson?.items);
  }
  if (byUrl.size === 0) {
    const [p1, p2, seed] = await Promise.all([
      fetchAssetJson(env, origin, "/data/seed-part1.json"),
      fetchAssetJson(env, origin, "/data/seed-part2.json"),
      fetchAssetJson(env, origin, "/data/seed-items.json"),
    ]);
    addItems(p1);
    addItems(p2);
    addItems(seed);
  }

  const items = Array.from(byUrl.values()).sort((a, b) =>
    `${b.published_at}|${b.created_at}`.localeCompare(`${a.published_at}|${a.created_at}`)
  );

  const newsDates = items.filter((i) => i.kind === "news").map((i) => i.published_at);
  const latestDate = newsDates[0] || items[0]?.published_at || "";

  assetsArchiveCache = { loadedAt: now, items, latestDate };
  return assetsArchiveCache;
}

async function insertArticleIntoD1(db, item) {
  const titleHash = item.title_hash || (await sha256Hex(normalizeText(item.headline), 32));
  const imageUrl = item.image_url || `/api/image/${encodeURIComponent(item.id)}`;
  return db
    .prepare(
      `INSERT OR IGNORE INTO articles (
        id, canonical_url, title_hash, kind, category, category_label,
        headline, summary_beats, takeaway, voice_script,
        source_name, source_url, published_at, tags,
        image_url, image_prompt, image_alt, image_status,
        interaction_type, hotspots, compare_data, reveal_data, story_data, explainer_data, study_data, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .bind(
      item.id,
      item.canonical_url,
      titleHash,
      item.kind || "news",
      item.category,
      item.category_label,
      item.headline,
      JSON.stringify(item.summary_beats || []),
      item.takeaway,
      item.voice_script,
      item.source_name,
      item.source_url,
      item.published_at,
      JSON.stringify(item.tags || []),
      imageUrl,
      item.image_prompt || buildDefaultImagePrompt(item.headline, item.category),
      item.image_alt || item.headline,
      item.image_status || "pending",
      item.interaction_type || "parallax",
      JSON.stringify(item.hotspots || []),
      item.compare ? JSON.stringify(item.compare) : null,
      item.reveal ? JSON.stringify(item.reveal) : null,
      item.story ? JSON.stringify(item.story) : null,
      item.explainer ? JSON.stringify(item.explainer) : null,
      item.study ? JSON.stringify(item.study) : null,
      item.created_at || new Date().toISOString()
    )
    .run();
}

async function ensureDbInitialized(env, origin) {
  if (!env.DB) return false;
  if (!dbBootstrapped) {
    const batchStmts = D1_INIT_STATEMENTS.map((sql) => env.DB.prepare(sql));
    await env.DB.batch(batchStmts);
    for (const alterSql of [
      "ALTER TABLE articles ADD COLUMN story_data TEXT",
      "ALTER TABLE articles ADD COLUMN explainer_data TEXT",
      "ALTER TABLE articles ADD COLUMN study_data TEXT",
    ]) {
      try {
        await env.DB.prepare(alterSql).run();
      } catch {
        // Columna ya existente en base de datos migrada
      }
    }

    const countRow = await env.DB.prepare("SELECT COUNT(*) AS cnt FROM articles").first();
    if ((countRow?.cnt || 0) === 0 && env.ASSETS) {
      const seeded = await loadArchiveFromAssets(env, origin);
      for (const item of seeded.items) {
        await insertArticleIntoD1(env.DB, item);
      }
    }

    // Backfill no destructivo de historias 3D desde los primeros bloques estáticos
    // Actualiza si story_data es NULL/vacío, sube de versión (1 -> 2) o sube de revisión (1 -> 3)
    if (env.ASSETS) {
      for (const blkPath of ["/data/blocks/block-0001.json", "/data/blocks/block-0002.json", "/data/blocks/block-0003.json"]) {
        const blockJson = await fetchAssetJson(env, origin, blkPath);
        const blockItems = Array.isArray(blockJson?.items) ? blockJson.items : [];
        for (const item of blockItems) {
          if (item?.id && item?.story && typeof item.story === "object") {
            try {
              const existingRow = await env.DB.prepare(
                "SELECT story_data FROM articles WHERE id = ?"
              )
                .bind(item.id)
                .first();
              if (!existingRow) continue;
              const existingStory = safeJsonParse(existingRow.story_data, null);
              const incomingVersion = Number(item.story.version || 1);
              const existingVersion = Number(existingStory?.version || 0);
              const incomingRevision = Number(item.story.revision || 1);
              const existingRevision = Number(existingStory?.revision || 0);
              const shouldUpgrade =
                !existingStory ||
                incomingVersion > existingVersion ||
                (incomingVersion === existingVersion && incomingRevision > existingRevision);
              if (shouldUpgrade) {
                await env.DB.prepare("UPDATE articles SET story_data = ? WHERE id = ?")
                  .bind(JSON.stringify(item.story), item.id)
                  .run();
              }
            } catch {
              // No interrumpir el arranque si una fila falla
            }
          }
        }
      }
    }

    // Actualización no destructiva de las 3 piezas muestra con gráficas útiles 2D (revisión 4)
    for (const [showcaseId, showcasePayload] of Object.entries(CURATED_SHOWCASE_DUAL_MODE)) {
      try {
        const existingRow = await env.DB.prepare(
          "SELECT explainer_data FROM articles WHERE id = ?"
        )
          .bind(showcaseId)
          .first();
        if (!existingRow) continue;
        const curExp = safeJsonParse(existingRow.explainer_data, null);
        if (Number(curExp?.revision || 0) < Number(showcasePayload.explainer.revision || 4)) {
          await env.DB.prepare("UPDATE articles SET explainer_data = ?, study_data = ? WHERE id = ?")
            .bind(
              JSON.stringify(showcasePayload.explainer),
              JSON.stringify(showcasePayload.study),
              showcaseId
            )
            .run();
        }
      } catch {
        // No interrumpir el arranque si una fila falla
      }
    }

    dbBootstrapped = true;
  }
  return true;
}

// ---------------------------------------------------------------------------
// Algoritmo de ranking y GET /api/feed (cursor real)
// ---------------------------------------------------------------------------

function parseListParam(raw) {
  if (!raw) return [];
  const trimmed = String(raw).trim();
  if (!trimmed) return [];
  if (trimmed.startsWith("[")) {
    const parsed = safeJsonParse(trimmed, []);
    return Array.isArray(parsed) ? parsed.map((x) => String(x || "").trim()).filter(Boolean) : [];
  }
  return trimmed
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

function parseWeightsParam(raw) {
  const weights = { ...DEFAULT_WEIGHTS };
  if (!raw) return weights;
  const parsed = safeJsonParse(raw, null);
  if (!parsed || typeof parsed !== "object") return weights;
  for (const [k, v] of Object.entries(parsed)) {
    const cat = normalizeCategory(k);
    const num = Number(v);
    if (Number.isFinite(num)) weights[cat] = Math.max(0, Math.min(100, num));
  }
  return weights;
}

function rankAndFilterArticles(allItems, params) {
  const weights = parseWeightsParam(params.get("weights"));
  const customTopics = parseListParam(params.get("custom")).map(normalizeText).filter(Boolean);
  const blockedWords = parseListParam(params.get("blocked")).map(normalizeText).filter(Boolean);
  const excludeIds = new Set(parseListParam(params.get("exclude")));
  const dislikedIds = new Set(parseListParam(params.get("disliked")));
  const likedSet = new Set(parseListParam(params.get("liked")));

  const eligible = allItems.filter((item) => {
    if (excludeIds.has(item.id) || dislikedIds.has(item.id)) return false;
    if (blockedWords.length > 0) {
      const haystack = normalizeText(
        `${item.headline} ${(item.summary_beats || []).join(" ")} ${item.takeaway} ${(item.tags || []).join(" ")} ${item.category_label}`
      );
      if (blockedWords.some((word) => word && haystack.includes(word))) return false;
    }
    return true;
  });

  const newsDates = eligible
    .filter((i) => i.kind === "news" && i.published_at)
    .map((i) => i.published_at)
    .sort()
    .reverse();
  const latestDate = newsDates[0] || eligible[0]?.published_at || "";

  const scoreItem = (item, isNew) => {
    const w = weights[item.category] ?? 65;
    let score = w;
    let reason = `Tu interés en ${item.category_label} (${Math.round(w)} %)`;

    const haystack = normalizeText(
      `${item.headline} ${(item.tags || []).join(" ")} ${item.category_label} ${item.takeaway}`
    );
    for (const topic of customTopics) {
      if (haystack.includes(topic)) {
        score += 85;
        reason = `Coincide con tu tema «${topic}»`;
        break;
      }
    }

    if (likedSet.has(item.category) || likedSet.has(item.id)) {
      score += 10;
    }

    if (isNew) {
      reason = `Novedad de hoy · ${reason}`;
    } else if (item.kind === "evergreen") {
      score += 4; // Conocimiento atemporal mantiene interés vivo en scroll profundo
      reason = `Conocimiento clave · ${reason}`;
    } else {
      // Suave bonificación por recencia relativa
      const ageDays = Math.max(
        0,
        (Date.now() - Date.parse(`${item.published_at}T00:00:00Z`)) / 86_400_000
      );
      if (Number.isFinite(ageDays)) score += Math.max(0, 12 - ageDays * 0.4);
    }

    return {
      ...item,
      is_new: isNew,
      score: Math.round(score * 10) / 10,
      reason,
    };
  };

  const latestBucket = [];
  const restBucket = [];
  for (const item of eligible) {
    const isNew = Boolean(latestDate && item.kind === "news" && item.published_at >= latestDate);
    if (isNew) latestBucket.push(scoreItem(item, true));
    else restBucket.push(scoreItem(item, false));
  }

  const byScoreDesc = (a, b) =>
    b.score - a.score || b.published_at.localeCompare(a.published_at) || a.id.localeCompare(b.id);

  latestBucket.sort(byScoreDesc);
  restBucket.sort(byScoreDesc);

  return {
    ordered: [...latestBucket, ...restBucket],
    latestDate,
  };
}

async function handleGetFeed(request, env) {
  const url = new URL(request.url);
  const limitRaw = Number.parseInt(url.searchParams.get("limit") || "10", 10);
  const limit = Number.isFinite(limitRaw) ? Math.max(1, Math.min(30, limitRaw)) : 10;
  const { offset } = decodeCursor(url.searchParams.get("cursor"));

  let allItems = [];
  let storageMode = "assets";
  let lastRun = null;

  if (env.DB) {
    await ensureDbInitialized(env, url.origin);
    storageMode = "d1";
    const rowsRes = await env.DB.prepare(
      `SELECT * FROM articles ORDER BY published_at DESC, created_at DESC LIMIT 2000`
    ).all();
    allItems = (rowsRes.results || []).map(normalizeArticleRecord).filter(Boolean);
    lastRun = await env.DB.prepare(
      `SELECT id, trigger_source, scheduled_cron, started_at, finished_at, status, added_count, images_generated, images_pending
       FROM pipeline_runs ORDER BY id DESC LIMIT 1`
    ).first();
  } else {
    const loaded = await loadArchiveFromAssets(env, url.origin);
    allItems = loaded.items;
    lastRun = await fetchAssetJson(env, url.origin, "/data/status.json");
  }

  const { ordered, latestDate } = rankAndFilterArticles(allItems, url.searchParams);
  const slice = ordered.slice(offset, offset + limit).map((item) => ({
    ...item,
    // 3D characters permanently disabled in feed responses; legacy story_data preserved in D1 without deletion
    story: null,
  }));
  const nextOffset = offset + slice.length;
  const hasMore = nextOffset < ordered.length;
  const nextCursor = hasMore ? encodeCursor({ offset: nextOffset, v: 1 }) : null;

  return jsonResponse({
    items: slice,
    next_cursor: nextCursor,
    has_more: hasMore,
    total_count: ordered.length,
    latest_date: latestDate,
    storage_mode: storageMode,
    last_run: lastRun || null,
  });
}

// ---------------------------------------------------------------------------
// Generación y entrega de imágenes IA únicas (`GET /api/image/:id`)
// ---------------------------------------------------------------------------

async function runFluxImageGeneration(env, prompt, errorLog = null) {
  if (!env.AI || !prompt) return null;
  try {
    const result = await env.AI.run(FLUX_MODEL, {
      prompt: String(prompt).slice(0, 750),
      steps: 4,
    });

    if (!result) {
      if (errorLog) errorLog.push("Flux devolvió respuesta vacía");
      return null;
    }
    let bytes = null;
    if (typeof result === "object" && typeof result.image === "string") {
      bytes = decodeBase64ToBytes(result.image);
    } else if (result instanceof Uint8Array) {
      bytes = result;
    } else if (result instanceof ArrayBuffer) {
      bytes = new Uint8Array(result);
    } else if (typeof result.getReader === "function") {
      const ab = await new Response(result).arrayBuffer();
      bytes = new Uint8Array(ab);
    }

    if (!bytes || bytes.length < 512) {
      if (errorLog) errorLog.push("Flux devolvió imagen vacía o inválida");
      return null;
    }
    return { bytes, contentType: detectImageContentType(bytes) };
  } catch (err) {
    if (errorLog) errorLog.push(`Flux: ${String(err?.message || err).slice(0, 110)}`);
    return null;
  }
}

async function storeGeneratedImageInD1(db, articleId, bytes, contentType) {
  if (!db) return;
  const nowIso = new Date().toISOString();
  await db.batch([
    db
      .prepare(
        `INSERT OR REPLACE INTO article_images (article_id, content_type, data, model, created_at)
         VALUES (?, ?, ?, ?, ?)`
      )
      .bind(articleId, contentType, bytes, FLUX_MODEL, nowIso),
    db
      .prepare(`UPDATE articles SET image_status = 'ready', image_url = ? WHERE id = ?`)
      .bind(`/api/image/${encodeURIComponent(articleId)}`, articleId),
  ]);
}

async function handleGetImage(request, env, ctx, rawId) {
  const articleId = decodeURIComponent(rawId || "").trim();
  if (!articleId || articleId.length > 120 || !/^[a-zA-Z0-9._-]+$/.test(articleId)) {
    return jsonResponse({ error: "invalid_image_id" }, 400);
  }

  const url = new URL(request.url);
  const cache = caches.default;
  const cacheKey = new Request(`${url.origin}/api/image/${encodeURIComponent(articleId)}`, { method: "GET" });

  // 1) Edge CDN Cache
  const cached = await cache.match(cacheKey);
  if (cached) return cached;

  const makeImageResponse = (bytes, contentType, sourceTag) =>
    new Response(bytes, {
      status: 200,
      headers: {
        "Content-Type": contentType,
        "Cache-Control": "public, max-age=31536000, immutable",
        "X-Content-Type-Options": "nosniff",
        "X-Swipe-Image-Source": sourceTag,
      },
    });

  // 2) Cloudflare D1 (`article_images`)
  if (env.DB) {
    try {
      await ensureDbInitialized(env, url.origin);
      const imgRow = await env.DB.prepare(
        `SELECT content_type, data FROM article_images WHERE article_id = ?`
      )
        .bind(articleId)
        .first();
      if (imgRow?.data) {
        const bytes =
          imgRow.data instanceof Uint8Array
            ? imgRow.data
            : new Uint8Array(Array.isArray(imgRow.data) ? imgRow.data : imgRow.data);
        const resp = makeImageResponse(bytes, imgRow.content_type || "image/jpeg", "d1");
        ctx.waitUntil(cache.put(cacheKey, resp.clone()));
        return resp;
      }
    } catch {
      // Continuar a assets / Workers AI
    }
  }

  // 3) Activo estático pre-generado (`/assets/generated/<id>.jpg` o `.webp`)
  if (env.ASSETS) {
    for (const ext of ["jpg", "webp"]) {
      try {
        const assetRes = await env.ASSETS.fetch(
          new Request(`${url.origin}/assets/generated/${encodeURIComponent(articleId)}.${ext}`)
        );
        const ct = assetRes.headers.get("content-type") || "";
        if (assetRes.ok && ct.startsWith("image/")) {
          const bytes = new Uint8Array(await assetRes.arrayBuffer());
          const resp = makeImageResponse(bytes, ct, "assets");
          ctx.waitUntil(cache.put(cacheKey, resp.clone()));
          return resp;
        }
      } catch {
        // Probar siguiente extensión
      }
    }
  }

  // 4) Generación bajo demanda con Cloudflare Workers AI (`flux-1-schnell`)
  if (env.AI) {
    let prompt = "";
    if (env.DB) {
      const row = await env.DB.prepare(
        `SELECT image_prompt, headline, category FROM articles WHERE id = ?`
      )
        .bind(articleId)
        .first();
      if (row) {
        prompt = row.image_prompt || buildDefaultImagePrompt(row.headline, normalizeCategory(row.category));
      }
    }
    if (!prompt && env.ASSETS) {
      const archive = await loadArchiveFromAssets(env, url.origin);
      const found = archive.items.find((it) => it.id === articleId);
      if (found) {
        prompt = found.image_prompt || buildDefaultImagePrompt(found.headline, found.category);
      }
    }

    if (prompt) {
      try {
        const generated = await runFluxImageGeneration(env, prompt);
        if (generated) {
          if (env.DB) {
            ctx.waitUntil(storeGeneratedImageInD1(env.DB, articleId, generated.bytes, generated.contentType));
          }
          const resp = makeImageResponse(generated.bytes, generated.contentType, "workers-ai");
          ctx.waitUntil(cache.put(cacheKey, resp.clone()));
          return resp;
        }
      } catch {
        // Caer a 503 limpio para que el frontend use fondo animado y el cron reintente
      }
    }
  }

  // 5) Respaldo limpio sin cachear el fallo
  return jsonResponse({ error: "image_unavailable", article_id: articleId, retry: true }, 503);
}

// ---------------------------------------------------------------------------
// Auditoría real (`GET /api/status`)
// ---------------------------------------------------------------------------

async function handleGetStatus(request, env) {
  const url = new URL(request.url);
  const now = new Date();
  const voiceInfo = resolveVoiceProviderInfo(env);
  const baseStatus = {
    db_connected: Boolean(env.DB),
    ai_connected: Boolean(env.AI),
    gemini_tts_enabled: Boolean(env.GEMINI_API_KEY),
    voice_provider: voiceInfo.label,
    voice_provider_env: voiceInfo.configured,
    monthly_cost_eur: voiceInfo.monthlyCostEur,
    tts_voices: { ...SPEAKER_VOICES },
    storage_mode: env.DB ? "d1" : "assets",
    total_articles: 0,
    latest_article_date: "",
    ready_images: 0,
    pending_images: 0,
    video_diagrams_ready: 0,
    text_flashcards_ready: 0,
    both_modes_ready: 0,
    pending_conversion: 0,
    stories_ready: 0,
    stories_pending: 0,
    spain_now: formatSpainTime(now),
    next_scheduled_spain: getNextScheduledSpainLabel(now),
    daily_plan: {
      general_per_day: 10,
      ai_per_day: 5,
      morning_0725: "hasta 5 generales + 3 solo IA",
      evening_1825: "hasta 5 generales + 2 solo IA",
      strict_no_filler: true,
    },
    recent_runs: [],
  };

  if (env.DB) {
    await ensureDbInitialized(env, url.origin);
    const [totals, runs] = await Promise.all([
      env.DB.prepare(
        `SELECT
           COUNT(*) AS total_articles,
           MAX(published_at) AS latest_article_date,
           SUM(CASE WHEN image_status = 'ready' THEN 1 ELSE 0 END) AS ready_images,
           SUM(CASE WHEN image_status != 'ready' THEN 1 ELSE 0 END) AS pending_images,
           SUM(CASE WHEN explainer_data IS NOT NULL AND length(explainer_data) > 20 THEN 1 ELSE 0 END) AS video_diagrams_ready,
           SUM(CASE WHEN study_data IS NOT NULL AND length(study_data) > 20 THEN 1 ELSE 0 END) AS text_flashcards_ready,
           SUM(CASE WHEN explainer_data IS NOT NULL AND length(explainer_data) > 20 AND study_data IS NOT NULL AND length(study_data) > 20 THEN 1 ELSE 0 END) AS both_modes_ready,
           SUM(CASE WHEN story_data IS NOT NULL AND length(story_data) > 20 THEN 1 ELSE 0 END) AS stories_ready
         FROM articles`
      ).first(),
      env.DB.prepare(
        `SELECT id, trigger_source, scheduled_cron, started_at, finished_at, status,
                added_count, images_generated, images_pending, details
         FROM pipeline_runs ORDER BY id DESC LIMIT 10`
      ).all(),
    ]);

    baseStatus.total_articles = Number(totals?.total_articles || 0);
    baseStatus.latest_article_date = String(totals?.latest_article_date || "");
    baseStatus.ready_images = Number(totals?.ready_images || 0);
    baseStatus.pending_images = Number(totals?.pending_images || 0);
    baseStatus.video_diagrams_ready = Number(totals?.video_diagrams_ready || 0);
    baseStatus.text_flashcards_ready = Number(totals?.text_flashcards_ready || 0);
    baseStatus.both_modes_ready = Number(totals?.both_modes_ready || 0);
    baseStatus.pending_conversion = Math.max(0, baseStatus.total_articles - baseStatus.both_modes_ready);
    baseStatus.stories_ready = Number(totals?.stories_ready || 0);
    baseStatus.stories_pending = Math.max(0, baseStatus.total_articles - baseStatus.stories_ready);
    baseStatus.recent_runs = runs.results || [];
  } else {
    const archive = await loadArchiveFromAssets(env, url.origin);
    const statusFile = await fetchAssetJson(env, url.origin, "/data/status.json");
    baseStatus.total_articles = archive.items.length;
    baseStatus.latest_article_date = archive.latestDate;
    baseStatus.ready_images = archive.items.filter((i) => i.image_status === "ready").length;
    baseStatus.pending_images = archive.items.length - baseStatus.ready_images;
    baseStatus.video_diagrams_ready = archive.items.filter((i) => i.explainer && i.explainer.version === 3).length;
    baseStatus.text_flashcards_ready = archive.items.filter((i) => i.study && i.study.version === 1).length;
    baseStatus.both_modes_ready = archive.items.filter((i) => i.explainer && i.study).length;
    baseStatus.pending_conversion = archive.items.length - baseStatus.both_modes_ready;
    baseStatus.stories_ready = archive.items.filter((i) => i.story && i.story.version === 2).length;
    baseStatus.stories_pending = archive.items.length - baseStatus.stories_ready;
    baseStatus.recent_runs = statusFile ? [statusFile] : [];
  }

  return jsonResponse(baseStatus);
}

// ---------------------------------------------------------------------------
// Ingesta RSS/Atom ligera + Resumen (Gemini -> Workers AI Llama) + Flux Cron
// ---------------------------------------------------------------------------

function stripXmlText(raw, maxChars = 1400) {
  return String(raw || "")
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxChars);
}

function extractXmlTag(block, tagNames) {
  for (const name of tagNames) {
    const re = new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${name}>`, "i");
    const m = block.match(re);
    if (m && m[1]) return m[1].trim();
  }
  return "";
}

function extractAtomHref(entryBlock) {
  const altMatch = entryBlock.match(/<link[^>]*rel=["']alternate["'][^>]*href=["']([^"']+)["'][^>]*\/?>/i);
  if (altMatch) return altMatch[1];
  const anyMatch = entryBlock.match(/<link[^>]*href=["']([^"']+)["'][^>]*\/?>/i);
  return anyMatch ? anyMatch[1] : "";
}

function parsePubDateIso(raw) {
  const today = new Date().toISOString().slice(0, 10);
  if (!raw) return today;
  const cleaned = stripXmlText(raw, 80);
  const direct = cleaned.match(/(\d{4}-\d{2}-\d{2})/);
  if (direct) return direct[1];
  const ts = Date.parse(cleaned);
  return Number.isFinite(ts) ? new Date(ts).toISOString().slice(0, 10) : today;
}

function parseRssOrAtomEntries(xmlText, source) {
  const entries = [];
  const isAtom = /<feed[\s>]/i.test(xmlText) && /<entry[\s>]/i.test(xmlText);
  const blockRe = isAtom ? /<entry[\s>][\s\S]*?<\/entry>/gi : /<item[\s>][\s\S]*?<\/item>/gi;
  const category = normalizeCategory(source.category);
  const sourceName = String(source.name || source.id || "Fuente oficial").trim();

  const matches = xmlText.match(blockRe) || [];
  for (const block of matches.slice(0, 6)) {
    const rawTitle = stripXmlText(extractXmlTag(block, ["title"]), 200);
    const rawLink = isAtom
      ? extractAtomHref(block)
      : stripXmlText(extractXmlTag(block, ["link", "guid"]), 400);
    const canonical = normalizeUrl(rawLink);
    if (!rawTitle || !canonical) continue;

    const excerpt = stripXmlText(
      extractXmlTag(block, ["content:encoded", "summary", "description", "content"]),
      1200
    );
    const pubDate = parsePubDateIso(extractXmlTag(block, ["pubDate", "published", "updated", "dc:date"]));
    entries.push({
      raw_title: rawTitle,
      canonical_url: canonical,
      excerpt,
      published_at: pubDate,
      source_name: sourceName,
      category,
      category_label: CATEGORY_LABELS[category],
    });
  }
  return entries;
}

const CURATED_SHOWCASE_DUAL_MODE = {
  "ia-gemini-helium-antigravity": {
    explainer: {
      version: 3,
      revision: 4,
      format: "diagram-2d",
      level: "normal",
      total_duration: 16.4,
      hook_question: "¿Por qué usar un modelo lento para tareas repetitivas?",
      scenes: [
        {
          id: "sc1",
          role: "hook",
          duration: 3.3,
          diagram_type: "dato-clave",
          is_qualitative: false,
          badge: "Datos reales",
          title: "El doble de rápido al programar",
          voice_text: "Gemini Helium ejecuta código hasta el doble de rápido en Antigravity sin perder inteligencia.",
          subtitle: "Gemini Helium ejecuta código hasta el doble de rápido en Antigravity sin perder inteligencia.",
          trigger_word: "doble",
          focus_id: "e1",
          callout: "Misma inteligencia puntera en agentes",
          elements: [
            {
              id: "e1",
              label: "más rápido ejecutando código",
              value: "2×",
              num: 2,
              detail: "Google lanzó Gemini Helium en Antigravity para acelerar flujos con agentes hasta 2x.",
              group: "left",
              date: "",
              x: 50,
              y: 50,
              highlight: true,
            },
          ],
          links: [],
        },
        {
          id: "sc2",
          role: "build",
          duration: 3.5,
          diagram_type: "barras",
          is_qualitative: false,
          badge: "Datos reales",
          title: "Recorta tokens y lecturas inútiles",
          voice_text: "Ahorra más de un 40% en tokens de salida y corta un 54% las relecturas de archivos.",
          subtitle: "Ahorra más de un 40% en tokens de salida y corta un 54% las relecturas de archivos.",
          trigger_word: "54%",
          focus_id: "b2",
          callout: "Menos espera y menos gasto",
          elements: [
            {
              id: "b1",
              label: "Menos tokens de salida",
              value: "-40 %",
              num: 40,
              detail: "Iguala puntuaciones punteras usando más de un 40 % menos de tokens de salida.",
              group: "left",
              date: "",
              x: 30,
              y: 50,
              highlight: false,
            },
            {
              id: "b2",
              label: "Menos relecturas de código",
              value: "-54 %",
              num: 54,
              detail: "Reduce un 54 % las relecturas innecesarias de archivos al programar con agentes.",
              group: "right",
              date: "",
              x: 70,
              y: 50,
              highlight: true,
            },
          ],
          links: [],
        },
        {
          id: "sc3",
          role: "compare",
          duration: 3.4,
          diagram_type: "comparativa",
          is_qualitative: true,
          badge: "Contraste",
          title: "Modelo pesado vs. Gemini Helium",
          voice_text: "Antes un solo modelo grande hacía todo; ahora Helium se encarga de la ejecución ágil.",
          subtitle: "Antes un solo modelo grande hacía todo; ahora Helium se encarga de la ejecución ágil.",
          trigger_word: "ejecución",
          focus_id: "c2",
          callout: "4 niveles ajustables de pensamiento",
          elements: [
            {
              id: "c1",
              label: "Más espera y más tokens en tareas simples",
              value: "Modelo pesado",
              num: null,
              detail: "Usar modelos grandes en pasos repetitivos añade latencia y consumo extra.",
              group: "left",
              date: "",
              x: 28,
              y: 50,
              highlight: false,
            },
            {
              id: "c2",
              label: "2× velocidad y 4 niveles de pensamiento",
              value: "Gemini Helium",
              num: null,
              detail: "Ajusta el esfuerzo de razonamiento en 4 niveles según la dificultad del paso.",
              group: "right",
              date: "",
              x: 72,
              y: 50,
              highlight: true,
            },
          ],
          links: [],
        },
        {
          id: "sc4",
          role: "build",
          duration: 3.2,
          diagram_type: "flujo",
          is_qualitative: true,
          badge: "Mecanismo",
          title: "Cada modelo en su papel",
          voice_text: "En enjambres de agentes, el modelo grande planifica y Helium ejecuta cada cambio rápido.",
          subtitle: "En enjambres de agentes, el modelo grande planifica y Helium ejecuta cada cambio rápido.",
          trigger_word: "ejecuta",
          focus_id: "f2",
          callout: "",
          elements: [
            {
              id: "f1",
              label: "Modelo grande diseña el plan",
              value: "Estrategia",
              num: null,
              detail: "Los modelos pesados se reservan para arquitectura y decisiones complejas.",
              group: "left",
              date: "",
              x: 22,
              y: 50,
              highlight: false,
            },
            {
              id: "f2",
              label: "Gemini Helium edita y prueba rápido",
              value: "Ejecución 2×",
              num: null,
              detail: "Ejecuta ediciones y subagentes repetitivos hasta el doble de rápido.",
              group: "right",
              date: "",
              x: 50,
              y: 50,
              highlight: true,
            },
            {
              id: "f3",
              label: "Menos tiempo y menor coste",
              value: "Resultado",
              num: null,
              detail: "Ahorra tokens y tiempo manteniendo la calidad final del código.",
              group: "right",
              date: "",
              x: 78,
              y: 50,
              highlight: false,
            },
          ],
          links: [
            { from: "f1", to: "f2", label: "" },
            { from: "f2", to: "f3", label: "" },
          ],
        },
        {
          id: "sc5",
          role: "closing",
          duration: 3.0,
          diagram_type: "cierre",
          is_qualitative: true,
          badge: "Qué puedes hacer",
          title: "Qué puedes hacer con esto",
          voice_text: "Usa Helium para subagentes de código y guarda los modelos pesados solo para planificar.",
          subtitle: "Usa Helium para subagentes de código y guarda los modelos pesados solo para planificar.",
          trigger_word: "subagentes",
          focus_id: "k1",
          callout: "Delega la ejecución frecuente a Helium y ahorra tiempo sin perder calidad.",
          elements: [
            {
              id: "k1",
              label: "Delega tareas repetitivas a Helium y reserva modelos pesados para arquitectura",
              value: "QUÉ PUEDES HACER",
              num: null,
              detail: "En Antigravity puedes combinar un modelo estratégico con subagentes Helium.",
              group: "left",
              date: "",
              x: 50,
              y: 50,
              highlight: true,
            },
          ],
          links: [],
        },
      ],
    },
    study: {
      version: 1,
      level: "normal",
      summary_sentences: [
        "Google lanzó Gemini Helium en Antigravity para acelerar flujos con agentes en tareas repetitivas.",
        "Iguala puntuaciones de inteligencia punteras usando más de un 40 % menos de tokens de salida y ejecutando código hasta 2× más rápido.",
        "Incluye cuatro niveles ajustables de pensamiento y reduce un 54 % las relecturas innecesarias de archivos.",
        "Qué puedes hacer con esto: asigna Helium a tus subagentes de ejecución y reserva los modelos pesados para la planificación.",
      ],
      simple_summary: [
        "Gemini Helium es un modelo rápido pensado para hacer bien el trabajo repetitivo de programar.",
        "Va el doble de rápido, gasta un 40 % menos de texto de salida y relee la mitad de archivos.",
        "Te conviene usarlo en tus subagentes diarios para ahorrar tiempo y cuota.",
      ],
      steps: [
        {
          scene_id: "sc1",
          title: "El doble de rápido al programar",
          body: "Gemini Helium ejecuta código hasta 2× más rápido en Antigravity manteniendo puntuaciones punteras.",
          diagram_type: "dato-clave",
          is_qualitative: false,
          elements: [
            { id: "e1", label: "más rápido ejecutando código", value: "2×", num: 2, detail: "Velocidad hasta 2x en ejecución de código.", group: "left", x: 50, y: 50, highlight: true },
          ],
          links: [],
        },
        {
          scene_id: "sc2",
          title: "Recorta tokens y lecturas inútiles",
          body: "Consume más de un 40 % menos de tokens de salida y reduce un 54 % las relecturas innecesarias de archivos.",
          diagram_type: "barras",
          is_qualitative: false,
          elements: [
            { id: "b1", label: "Menos tokens salida", value: "-40 %", num: 40, detail: "Más de 40% menos tokens de salida.", group: "left", x: 30, y: 50, highlight: false },
            { id: "b2", label: "Menos relecturas", value: "-54 %", num: 54, detail: "54% menos relecturas innecesarias.", group: "right", x: 70, y: 50, highlight: true },
          ],
          links: [],
        },
        {
          scene_id: "sc3",
          title: "Modelo pesado vs. Gemini Helium",
          body: "Permite elegir entre 4 niveles de pensamiento en lugar de gastar siempre un modelo grande y lento.",
          diagram_type: "comparativa",
          is_qualitative: true,
          elements: [
            { id: "c1", label: "Más latencia y gasto", value: "Modelo pesado", num: null, detail: "Ideal solo para estrategia.", group: "left", x: 30, y: 50, highlight: false },
            { id: "c2", label: "2× rápido · 4 niveles", value: "Gemini Helium", num: null, detail: "Ideal para ejecución frecuente.", group: "right", x: 70, y: 50, highlight: true },
          ],
          links: [],
        },
      ],
      flashcards: [
        { id: "fc1", tag: "Dato clave", front: "¿Cuánto acelera Gemini Helium la ejecución de código en Antigravity?", back: "Hasta 2× más rápido, usando además más de un 40 % menos de tokens de salida." },
        { id: "fc2", tag: "Eficiencia", front: "¿Cuánto reduce las relecturas innecesarias de archivos?", back: "Un 54 % menos de relecturas innecesarias al programar con agentes." },
        { id: "fc3", tag: "Arquitectura", front: "¿Qué papel cumple Helium dentro de un enjambre de agentes?", back: "Actúa como ejecutor ágil en tareas frecuentes mientras los modelos pesados se concentran en la estrategia." },
        { id: "fc4", tag: "Acción", front: "¿Cómo puedes aprovecharlo en tus proyectos?", back: "Delegando subagentes de código y pruebas a Helium y ajustando sus 4 niveles de pensamiento." },
      ],
    },
  },
  "hubble-ayuda-a-descifrar-el-interior-de-haumea-fe800b1f": {
    explainer: {
      version: 3,
      revision: 4,
      format: "diagram-2d",
      level: "normal",
      total_duration: 13.4,
      hook_question: "¿Cómo es por dentro un planeta enano con forma de huevo?",
      scenes: [
        {
          id: "sc1",
          role: "hook",
          duration: 3.4,
          diagram_type: "pregunta-respuesta",
          is_qualitative: true,
          badge: "Hallazgo NASA",
          title: "¿Roca mezclada o interior en capas?",
          voice_text: "Haumea tiene forma de huevo más allá de Neptuno, y el Hubble acaba de confirmar que tiene capas internas.",
          subtitle: "Haumea tiene forma de huevo más allá de Neptuno, y el Hubble acaba de confirmar que tiene capas internas.",
          trigger_word: "capas",
          focus_id: "a1",
          callout: "",
          elements: [
            {
              id: "q1",
              label: "¿Es Haumea una roca uniforme por dentro?",
              value: "LA DUDA",
              num: null,
              detail: "Haumea es un planeta enano ovalado en el lejano cinturón de Kuiper.",
              group: "left",
              date: "",
              x: 50,
              y: 30,
              highlight: false,
            },
            {
              id: "a1",
              label: "No: tiene interior diferenciado en capas",
              value: "CONFIRMADO",
              num: null,
              detail: "Los datos del telescopio espacial Hubble confirman su estructura diferenciada.",
              group: "right",
              date: "",
              x: 50,
              y: 72,
              highlight: true,
            },
          ],
          links: [],
        },
        {
          id: "sc2",
          role: "build",
          duration: 3.4,
          diagram_type: "flujo",
          is_qualitative: true,
          badge: "Mecanismo",
          title: "Cómo lo descifró el Hubble",
          voice_text: "Los astrónomos analizaron los datos del telescopio Hubble para reconstruir el interior de este mundo lejano.",
          subtitle: "Los astrónomos analizaron los datos del telescopio Hubble para reconstruir el interior de este mundo lejano.",
          trigger_word: "Hubble",
          focus_id: "h2",
          callout: "",
          elements: [
            {
              id: "h1",
              label: "Haumea en el cinturón de Kuiper",
              value: "Objetivo",
              num: null,
              detail: "Planeta enano con forma de huevo en los confines del sistema solar.",
              group: "left",
              date: "",
              x: 20,
              y: 50,
              highlight: false,
            },
            {
              id: "h2",
              label: "Observaciones del telescopio Hubble",
              value: "Clave NASA",
              num: null,
              detail: "Los datos acumulados de Hubble permitieron modelar su densidad interior.",
              group: "right",
              date: "",
              x: 50,
              y: 50,
              highlight: true,
            },
            {
              id: "h3",
              label: "Interior diferenciado confirmado",
              value: "Hallazgo",
              num: null,
              detail: "Sus materiales se separaron internamente en lugar de quedarse mezclados.",
              group: "right",
              date: "",
              x: 80,
              y: 50,
              highlight: false,
            },
          ],
          links: [
            { from: "h1", to: "h2", label: "" },
            { from: "h2", to: "h3", label: "" },
          ],
        },
        {
          id: "sc3",
          role: "compare",
          duration: 3.4,
          diagram_type: "comparativa",
          is_qualitative: true,
          badge: "Contraste",
          title: "Lo que se pensaba vs. lo real",
          voice_text: "No es un bloque mezclado al azar: sus materiales se separaron por densidad igual que en un planeta.",
          subtitle: "No es un bloque mezclado al azar: sus materiales se separaron por densidad igual que en un planeta.",
          trigger_word: "densidad",
          focus_id: "r2",
          callout: "",
          elements: [
            {
              id: "r1",
              label: "Roca y hielo mezclados sin capas",
              value: "Hipótesis simple",
              num: null,
              detail: "Muchos cuerpos pequeños del cinturón de Kuiper no llegan a separarse por dentro.",
              group: "left",
              date: "",
              x: 28,
              y: 50,
              highlight: false,
            },
            {
              id: "r2",
              label: "Interior diferenciado en capas",
              value: "Confirmado",
              num: null,
              detail: "Haumea evolucionó internamente separando sus componentes por densidad.",
              group: "right",
              date: "",
              x: 72,
              y: 50,
              highlight: true,
            },
          ],
          links: [],
        },
        {
          id: "sc4",
          role: "closing",
          duration: 3.2,
          diagram_type: "cierre",
          is_qualitative: true,
          badge: "Por qué importa",
          title: "Por qué importa este hallazgo",
          voice_text: "Demuestra que incluso mundos helados lejanos pueden tener una historia geológica compleja.",
          subtitle: "Demuestra que incluso mundos helados lejanos pueden tener una historia geológica compleja.",
          trigger_word: "geológica",
          focus_id: "k1",
          callout: "Incluso en el cinturón de Kuiper se forman interiores en capas.",
          elements: [
            {
              id: "k1",
              label: "Incluso planetas enanos lejanos como Haumea forman capas internas diferenciadas",
              value: "IDEA CLAVE",
              num: null,
              detail: "Ayuda a entender cómo se formaron los mundos helados del sistema solar exterior.",
              group: "left",
              date: "",
              x: 50,
              y: 50,
              highlight: true,
            },
          ],
          links: [],
        },
      ],
    },
    study: {
      version: 1,
      level: "normal",
      summary_sentences: [
        "Haumea es un planeta enano con forma de huevo que orbita en el cinturón de Kuiper.",
        "Un equipo de astrónomos ha confirmado que su interior es diferenciado, es decir, organizado en capas.",
        "Los datos del telescopio espacial Hubble de la NASA fueron decisivos para llegar a esta conclusión.",
        "El hallazgo ayuda a comprender cómo evolucionan por dentro los mundos helados del sistema solar exterior.",
      ],
      simple_summary: [
        "Haumea es un planeta enano con forma de huevo muy lejos de la Tierra.",
        "Gracias al telescopio Hubble, la NASA confirmó que por dentro no es uniforme: tiene capas separadas.",
        "Esto demuestra que incluso mundos helados lejanos tienen una estructura interna compleja.",
      ],
      steps: [
        {
          scene_id: "sc1",
          title: "¿Roca mezclada o interior en capas?",
          body: "Haumea tiene forma de huevo y el telescopio Hubble confirmó que su interior está diferenciado en capas.",
          diagram_type: "pregunta-respuesta",
          is_qualitative: true,
          elements: [
            { id: "q1", label: "¿Es uniforme por dentro?", value: "LA DUDA", num: null, detail: "Planeta enano del cinturón de Kuiper.", group: "left", x: 50, y: 30, highlight: false },
            { id: "a1", label: "No: interior diferenciado en capas", value: "CONFIRMADO", num: null, detail: "Confirmado con datos de Hubble.", group: "right", x: 50, y: 70, highlight: true },
          ],
          links: [],
        },
        {
          scene_id: "sc2",
          title: "Cómo lo descifró el Hubble",
          body: "Astrónomos combinaron observaciones del telescopio espacial Hubble para inferir la estructura interna de Haumea.",
          diagram_type: "flujo",
          is_qualitative: true,
          elements: [
            { id: "h1", label: "Haumea (Kuiper)", value: "Objetivo", num: null, detail: "Planeta enano ovalado.", group: "left", x: 20, y: 50, highlight: false },
            { id: "h2", label: "Datos del Hubble", value: "Clave NASA", num: null, detail: "Observaciones espaciales.", group: "right", x: 50, y: 50, highlight: true },
            { id: "h3", label: "Interior en capas", value: "Hallazgo", num: null, detail: "Estructura diferenciada.", group: "right", x: 80, y: 50, highlight: false },
          ],
          links: [{ from: "h1", to: "h2", label: "" }, { from: "h2", to: "h3", label: "" }],
        },
      ],
      flashcards: [
        { id: "fc1", tag: "Qué pasó", front: "¿Qué han confirmado los astrónomos sobre el interior de Haumea?", back: "Que su interior es diferenciado (organizado en capas), no una masa uniforme." },
        { id: "fc2", tag: "Instrumento", front: "¿Qué telescopio de la NASA fue clave para el descubrimiento?", back: "El telescopio espacial Hubble (NASA)." },
        { id: "fc3", tag: "Ubicación", front: "¿Qué es Haumea y dónde orbita?", back: "Un planeta enano con forma de huevo situado en el cinturón de Kuiper." },
        { id: "fc4", tag: "Concepto", front: "¿Qué significa que un cuerpo celeste tenga interior diferenciado?", back: "Que sus materiales internos se separaron en capas distintas según su densidad." },
      ],
    },
  },
  "dunesday-avengers-doomsday-dune-3-taquilla": {
    explainer: {
      version: 3,
      revision: 4,
      format: "diagram-2d",
      level: "normal",
      total_duration: 13.6,
      hook_question: "¿Cuánto recaudó el choque de taquilla «Dunesday» en una sola noche?",
      scenes: [
        {
          id: "sc1",
          role: "hook",
          duration: 3.3,
          diagram_type: "dato-clave",
          is_qualitative: false,
          badge: "Datos reales",
          title: "Récord histórico en una sola noche",
          voice_text: "Avengers Doomsday recaudó 75 millones solo en los preestrenos del jueves, récord absoluto en Estados Unidos.",
          subtitle: "Avengers Doomsday recaudó 75 millones solo en los preestrenos del jueves, récord absoluto en Estados Unidos.",
          trigger_word: "75",
          focus_id: "d1",
          callout: "Mayor cifra de la historia en preestrenos",
          elements: [
            {
              id: "d1",
              label: "en preestrenos del jueves (EE. UU.)",
              value: "75 M$",
              num: 75,
              detail: "Avengers: Doomsday marcó el mayor preestreno del jueves registrado en EE. UU.",
              group: "left",
              date: "18 dic 2026",
              x: 50,
              y: 50,
              highlight: true,
            },
          ],
          links: [],
        },
        {
          id: "sc2",
          role: "build",
          duration: 3.5,
          diagram_type: "barras",
          is_qualitative: false,
          badge: "Datos reales",
          title: "El duelo del 18 de diciembre",
          voice_text: "El mismo día chocaron Avengers con 75 millones frente a los 20 millones de Dune Parte Tres.",
          subtitle: "El mismo día chocaron Avengers con 75 millones frente a los 20 millones de Dune Parte Tres.",
          trigger_word: "Dune",
          focus_id: "b1",
          callout: "Choque bautizado como «Dunesday»",
          elements: [
            {
              id: "b1",
              label: "Avengers: Doomsday",
              value: "75 M$",
              num: 75,
              detail: "75 millones de dólares en preestrenos del jueves en Estados Unidos.",
              group: "left",
              date: "",
              x: 30,
              y: 50,
              highlight: true,
            },
            {
              id: "b2",
              label: "Dune: Parte Tres",
              value: "20 M$",
              num: 20,
              detail: "20 millones de dólares en preestrenos el mismo día.",
              group: "right",
              date: "",
              x: 70,
              y: 50,
              highlight: false,
            },
          ],
          links: [],
        },
        {
          id: "sc3",
          role: "compare",
          duration: 3.5,
          diagram_type: "comparativa",
          is_qualitative: false,
          badge: "Estrategia",
          title: "La jugada clave de las salas IMAX",
          voice_text: "Aunque Marvel lideró la taquilla, Dune bloqueó tres semanas de exclusividad total en salas IMAX.",
          subtitle: "Aunque Marvel lideró la taquilla, Dune bloqueó tres semanas de exclusividad total en salas IMAX.",
          trigger_word: "IMAX",
          focus_id: "c2",
          callout: "Disney tuvo que recurrir a formatos alternativos",
          elements: [
            {
              id: "c1",
              label: "75 M$ sin IMAX · Formatos alternativos",
              value: "Avengers",
              num: 75,
              detail: "Forzada a estrenar en formatos premium alternativos al IMAX.",
              group: "left",
              date: "",
              x: 28,
              y: 50,
              highlight: false,
            },
            {
              id: "c2",
              label: "3 semanas exclusivas en salas IMAX",
              value: "Dune 3",
              num: 3,
              detail: "Denis Villeneuve aseguró 3 semanas de exclusividad IMAX frente a Disney.",
              group: "right",
              date: "",
              x: 72,
              y: 50,
              highlight: true,
            },
          ],
          links: [],
        },
        {
          id: "sc4",
          role: "closing",
          duration: 3.3,
          diagram_type: "cierre",
          is_qualitative: true,
          badge: "Qué demuestra",
          title: "El cine-evento sigue llenando salas",
          voice_text: "El duelo disparó los ingresos diarios de AMC a máximos históricos incluso en plena era del streaming.",
          subtitle: "El duelo disparó los ingresos diarios de AMC a máximos históricos incluso en plena era del streaming.",
          trigger_word: "AMC",
          focus_id: "k1",
          callout: "Dos grandes estrenos juntos multiplican el público en salas.",
          elements: [
            {
              id: "k1",
              label: "El fenómeno compartido llevó a AMC a máximos diarios pese al streaming",
              value: "IDEA CLAVE",
              num: null,
              detail: "Convertir un estreno en evento cultural compartido dispara la asistencia al cine.",
              group: "left",
              date: "",
              x: 50,
              y: 50,
              highlight: true,
            },
          ],
          links: [],
        },
      ],
    },
    study: {
      version: 1,
      level: "normal",
      summary_sentences: [
        "El 18 de diciembre de 2026 se estrenaron a la vez «Avengers: Doomsday» y «Dune: Parte Tres», en un fenómeno llamado «Dunesday».",
        "«Avengers: Doomsday» recaudó 75 millones de dólares en preestrenos del jueves en EE. UU., batiendo el récord histórico de ese formato.",
        "«Dune: Parte Tres» sumó 20 millones en preestrenos y mantuvo tres semanas de exclusividad en salas IMAX.",
        "El choque disparó los ingresos diarios de cadenas como AMC a máximos históricos, demostrando la fuerza del cine-evento.",
      ],
      simple_summary: [
        "Avengers y Dune 3 salieron el mismo día y convirtieron ir al cine en un evento masivo.",
        "Avengers batió récord con 75 M$ en preestrenos, pero Dune 3 se quedó con la exclusiva de las salas IMAX.",
        "Las salas de cine como AMC lograron ingresos diarios históricos pese al auge del streaming.",
      ],
      steps: [
        {
          scene_id: "sc1",
          title: "Récord histórico en una sola noche",
          body: "Avengers: Doomsday alcanzó 75 millones de dólares solo en pases previos del jueves en EE. UU.",
          diagram_type: "dato-clave",
          is_qualitative: false,
          elements: [
            { id: "d1", label: "en preestrenos del jueves", value: "75 M$", num: 75, detail: "Récord histórico en preestrenos.", group: "left", x: 50, y: 50, highlight: true },
          ],
          links: [],
        },
        {
          scene_id: "sc2",
          title: "El duelo del 18 de diciembre",
          body: "Avengers sumó 75 M$ frente a los 20 M$ de Dune: Parte Tres en la misma noche.",
          diagram_type: "barras",
          is_qualitative: false,
          elements: [
            { id: "b1", label: "Avengers: Doomsday", value: "75 M$", num: 75, detail: "75 M$ en preestrenos.", group: "left", x: 30, y: 50, highlight: true },
            { id: "b2", label: "Dune: Parte Tres", value: "20 M$", num: 20, detail: "20 M$ en preestrenos.", group: "right", x: 70, y: 50, highlight: false },
          ],
          links: [],
        },
      ],
      flashcards: [
        { id: "fc1", tag: "Dato clave", front: "¿Cuánto recaudó «Avengers: Doomsday» en los preestrenos del jueves en EE. UU.?", back: "75 millones de dólares, la mayor cifra de la historia en ese formato." },
        { id: "fc2", tag: "Contraste", front: "¿Cuánto sumó «Dune: Parte Tres» y qué ventaja retuvo en salas?", back: "20 millones de dólares en preestrenos y 3 semanas de exclusividad en salas IMAX." },
        { id: "fc3", tag: "Impacto", front: "¿Qué efecto tuvo «Dunesday» en las cadenas de cines?", back: "Disparó los ingresos diarios de cadenas como AMC a máximos históricos." },
        { id: "fc4", tag: "Por qué importa", front: "¿Qué demuestra este fenómeno sobre la industria del cine?", back: "Que cuando un estreno se vuelve evento cultural compartido, el cine llena salas incluso frente al streaming." },
      ],
    },
  },
};

function buildSummaryPrompt(entry, lane = "general") {
  const isAiLane = lane === "ia";
  const qualityGateText = isAiLane
    ? "FILTRO DE CALIDAD OBLIGATORIO (CARRIL SOLO IA):\n" +
      'Pregúntate: "¿Esto le sirve de verdad a alguien que estudia informática y construye con IA?"\n' +
      "- APRUEBA (pass_quality=true) SOLO si trata sobre modelos nuevos, agentes, herramientas prácticas usables, cambios en Gemini/Antigravity/Claude/OpenAI/HuggingFace/GitHub, papers con aplicación práctica o seguridad IA relevante.\n" +
      "- DESCARTA (pass_quality=false) si es humo corporativo, rumor sin fuente clara, nota comercial vacía, política genérica o refrito sin valor técnico.\n" +
      '- Si pass_quality=true, añade "action_tip": 1 línea práctica empezando por "Qué puedes hacer con esto: " (qué probar, leer o aplicar).\n'
    : "FILTRO DE CALIDAD OBLIGATORIO (CARRIL GENERAL):\n" +
      "- APRUEBA (pass_quality=true) SOLO si aporta conocimiento útil, dato verificable o novedad relevante real.\n" +
      "- DESCARTA (pass_quality=false) si es clickbait, rumor sin fuente, autopromoción comercial o texto vacío.\n";

  return (
    "Eres editor senior de Swipe (app de noticias útiles y conocimiento breve en español).\n" +
    qualityGateText +
    "Resume fielmente la noticia usando SOLO la información dada (sin inventar datos).\n" +
    `Categoría: ${entry.category_label} (${entry.category})\n` +
    `Fuente: ${entry.source_name}\n` +
    `Fecha: ${entry.published_at}\n` +
    `Titular original: ${entry.raw_title}\n` +
    `Extracto: ${entry.excerpt || "(sin extracto)"}\n\n` +
    "Devuelve EXCLUSIVAMENTE un JSON válido con:\n" +
    '- "pass_quality": true o false\n' +
    '- "reject_reason": motivo breve en español si pass_quality=false (si no, "")\n' +
    '- "headline": titular claro en español (máx 75 caracteres)\n' +
    '- "summary_beats": array de 3 o 4 frases cortas en español\n' +
    '- "takeaway": 1 frase accionable empezando por "Quédate con esto: "\n' +
    '- "action_tip": (solo carril IA si aplica) 1 línea empezando por "Qué puedes hacer con esto: "\n' +
    '- "voice_script": guion fluido en español listo para leer en voz alta (máx 450 caracteres)\n' +
    '- "tags": array de 3 a 5 etiquetas en minúsculas sin #\n' +
    '- "image_prompt": prompt breve en inglés\n' +
    '- "image_alt": descripción accesible en español (máx 110 caracteres)\n' +
    '- "interaction_type": "parallax"\n' +
    '- "hotspots": []\n' +
    '- "compare": null\n' +
    '- "reveal": {"type":"quiz"|"fact","prompt":"...","options":["A","B"],"correct_index":0,"answer":"..."}'
  );
}

function extractJsonObjectFromText(rawInput) {
  if (rawInput && typeof rawInput === "object" && !Array.isArray(rawInput)) {
    return rawInput;
  }
  const cleaned = String(rawInput || "")
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/, "");
  if (!cleaned) return null;
  try {
    const parsed = JSON.parse(cleaned);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed;
  } catch {
    const match = cleaned.match(/\{[\s\S]*\}/);
    if (match) {
      try {
        const parsed = JSON.parse(match[0]);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed;
      } catch {
        return null;
      }
    }
  }
  return null;
}

async function summarizeWithGeminiWorker(entry, apiKey, preferredModel, fatalTracker, lane = "general") {
  if (!apiKey || fatalTracker.consecutiveFatal >= 2) return null;
  const models = [preferredModel, ...GEMINI_FALLBACK_MODELS].filter(
    (m, i, arr) => m && arr.indexOf(m) === i
  );
  const payload = JSON.stringify({
    contents: [{ parts: [{ text: buildSummaryPrompt(entry, lane) }] }],
    generationConfig: {
      temperature: 0.35,
      responseMimeType: "application/json",
    },
  });

  let sawFatal = false;
  for (const model of models) {
    const endpoint = `${GEMINI_API_BASE}/${encodeURIComponent(model)}:generateContent`;
    try {
      const res = await fetch(endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json; charset=utf-8",
          "x-goog-api-key": apiKey,
        },
        body: payload,
      });

      if (res.status === 401 || res.status === 403) {
        fatalTracker.consecutiveFatal = 2; // Error de clave: cortar inmediatamente
        fatalTracker.lastError = `Gemini HTTP ${res.status} (clave inválida o sin permisos)`;
        return null;
      }
      if (res.status === 404 || res.status === 429) {
        sawFatal = true;
        fatalTracker.lastError = `Gemini ${model} HTTP ${res.status}`;
        continue;
      }
      if (!res.ok) {
        fatalTracker.lastError = `Gemini ${model} HTTP ${res.status}`;
        return null;
      }

      const body = await res.json();
      const text = (body?.candidates?.[0]?.content?.parts || []).map((p) => p.text || "").join("");
      const parsed = extractJsonObjectFromText(text);
      if (parsed) {
        fatalTracker.consecutiveFatal = 0;
        return parsed;
      }
    } catch (err) {
      fatalTracker.lastError = `Gemini error de red: ${String(err?.message || err).slice(0, 80)}`;
      return null;
    }
  }

  if (sawFatal) fatalTracker.consecutiveFatal += 1;
  return null;
}

async function summarizeWithWorkersAiLlama(entry, env, diag, lane = "general") {
  if (!env.AI) {
    if (diag) diag.aiErrors.push("Binding AI no disponible");
    return null;
  }
  const messages = [
    {
      role: "system",
      content:
        "Eres editor en español de Swipe. Responde SIEMPRE con un único objeto JSON válido en español, sin markdown ni texto fuera del JSON.",
    },
    { role: "user", content: buildSummaryPrompt(entry, lane) },
  ];

  for (const model of WORKERS_AI_TEXT_MODELS) {
    const attempts = [
      { messages, max_tokens: 1100, temperature: 0.25, response_format: { type: "json_object" } },
      { messages, max_tokens: 1100, temperature: 0.25 },
    ];
    for (let attemptIdx = 0; attemptIdx < attempts.length; attemptIdx += 1) {
      try {
        const response = await env.AI.run(model, attempts[attemptIdx]);
        const rawCandidate =
          response && typeof response === "object" && "response" in response
            ? response.response
            : response?.choices?.[0]?.message?.content ?? response;
        const parsed = extractJsonObjectFromText(rawCandidate);
        if (parsed) {
          if (diag) diag.aiModelUsed = model;
          return parsed;
        }
        if (diag) {
          diag.aiErrors.push(`${model.split("/").pop()}: respuesta no JSON`);
        }
        break;
      } catch (err) {
        const msg = String(err?.message || err).slice(0, 100);
        // Si falló solo por response_format en intento 0, probar sin response_format
        if (attemptIdx === 0 && /response_format|schema|json_object|400|invalid/i.test(msg)) {
          continue;
        }
        if (diag) diag.aiErrors.push(`${model.split("/").pop()}: ${msg}`);
        break;
      }
    }
  }
  return null;
}

function normalizeSummaryBeats(rawBeats, fallbackExcerpt) {
  let beats = [];
  if (Array.isArray(rawBeats)) {
    beats = rawBeats.map((b) => String(b || "").trim()).filter((b) => b.length >= 10);
  } else if (typeof rawBeats === "string" && rawBeats.trim().length >= 20) {
    beats = rawBeats
      .split(/(?<=[.!?])\s+/)
      .map((s) => s.trim())
      .filter((s) => s.length >= 10);
  }
  // Si el modelo devolvió 2 frases largas válidas, dividir la más larga o complementar con contexto breve
  if (beats.length === 2) {
    const extra = String(fallbackExcerpt || "")
      .split(/(?<=[.!?])\s+/)
      .map((s) => s.trim())
      .find((s) => s.length >= 20 && s.length <= 180);
    if (extra) beats.push(extra);
  }
  return beats.slice(0, 4);
}

async function assembleWorkerArticle(entry, summaryObj, diag = null) {
  if (!summaryObj || typeof summaryObj !== "object") {
    if (diag) diag.parseRejects.push("sin objeto resumen");
    return null;
  }
  const headline = String(summaryObj.headline || "").trim().replace(/^["«]|["»]$/g, "").slice(0, 85);
  const beats = normalizeSummaryBeats(summaryObj.summary_beats, "");
  let takeaway = String(summaryObj.takeaway || "").trim();
  if (!takeaway && beats.length >= 3) {
    takeaway = `Quédate con esto: ${beats[beats.length - 1]}`;
  } else if (takeaway && !takeaway.toLowerCase().startsWith("quédate con esto:")) {
    takeaway = `Quédate con esto: ${takeaway}`;
  }

  if (!headline) {
    if (diag) diag.parseRejects.push("titular vacío");
    return null;
  }
  if (beats.length < 2) {
    if (diag) diag.parseRejects.push(`beats insuficientes (${beats.length})`);
    return null;
  }
  if (!takeaway) {
    if (diag) diag.parseRejects.push("takeaway vacío");
    return null;
  }

  const urlHash = await sha256Hex(entry.canonical_url, 8);
  const slugBase = normalizeText(headline).replace(/\s+/g, "-").slice(0, 48) || "pieza";
  const id = `${slugBase}-${urlHash}`;
  const titleHash = await sha256Hex(normalizeText(entry.raw_title), 32);

  return normalizeArticleRecord({
    id,
    canonical_url: entry.canonical_url,
    title_hash: titleHash,
    kind: "news",
    category: entry.category,
    category_label: entry.category_label,
    headline,
    summary_beats: beats,
    takeaway,
    voice_script: summaryObj.voice_script || buildVoiceScript(headline, beats, takeaway),
    source_name: entry.source_name,
    source_url: entry.canonical_url,
    published_at: entry.published_at,
    tags: Array.isArray(summaryObj.tags) && summaryObj.tags.length > 0 ? summaryObj.tags : [entry.category],
    image_url: `/api/image/${encodeURIComponent(id)}`,
    image_prompt: summaryObj.image_prompt || buildDefaultImagePrompt(headline, entry.category),
    image_alt: summaryObj.image_alt || headline,
    image_status: "pending",
    interaction_type: summaryObj.interaction_type || "parallax",
    hotspots: summaryObj.hotspots || [],
    compare: summaryObj.compare || null,
    reveal: summaryObj.reveal || null,
    created_at: new Date().toISOString(),
  });
}

// ---------------------------------------------------------------------------
// Generación automática y validación de historias actuadas 3D v2 (Cora & Naro)
// ---------------------------------------------------------------------------

function isWarmSafeHex(raw) {
  const s = String(raw || "").trim();
  if (!/^#[0-9a-fA-F]{6}$/.test(s)) return false;
  const r = parseInt(s.slice(1, 3), 16) / 255;
  const g = parseInt(s.slice(3, 5), 16) / 255;
  const b = parseInt(s.slice(5, 7), 16) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  if (d <= 0.02) return true;
  let h = 0;
  if (max === r) h = ((g - b) / d) % 6;
  else if (max === g) h = (b - r) / d + 2;
  else h = (r - g) / d + 4;
  h *= 60;
  if (h < 0) h += 360;
  const sat = max === 0 ? 0 : d / max;
  return !(sat > 0.12 && h >= 175 && h <= 265);
}

function sanitizeWarmHexWorker(raw, fallback = "#EF5A6F") {
  return isWarmSafeHex(raw) ? String(raw).trim().toUpperCase() : fallback;
}

function pickScenarioForArticle(article) {
  const text = normalizeText(`${article.headline} ${(article.tags || []).join(" ")} ${article.takeaway}`);
  if (/\b(marte|luna|nasa|espacio|orbita|cohete|planeta|astro|galaxia|satelite|telescopio)\b/.test(text)) {
    return "espacio";
  }
  if (/\b(bosque|mar|oceano|volcan|glaciar|clima|selva|rio|fauna|tierra|ecosistema)\b/.test(text)) {
    return article.category === "ciencia" ? "laboratorio" : "naturaleza";
  }
  return STORY_CATEGORY_SCENE[normalizeCategory(article.category)] || "neutro";
}

function pickPropTypeForArticle(article) {
  const text = normalizeText(
    `${article.headline} ${(article.summary_beats || []).join(" ")} ${article.takeaway}`
  );
  if (/\b(orbita|marte|planeta|atomo|molecula|espacio|sistema solar|luna)\b/.test(text)) return "orbita";
  if (/\b(antes|despues|frente a|versus|compar|diferencia)\b/.test(text) || article.compare) return "comparativa";
  if (/\b(siglo|ano|decada|historia|evolucion|cronolog|19\d\d|20\d\d)\b/.test(text) && article.category === "historia") {
    return "linea-tiempo";
  }
  if (/\b(pais|ciudad|oceano|artico|europa|ee uu|japon|china|mundo|global|volcan|frontera)\b/.test(text) && (article.category === "geografia" || article.category === "ciencia")) {
    return "globo";
  }
  if (/\b(agente|red|cadena|conexion|ecosistema|modelo|ia|algoritmo|chip|neurona)\b/.test(text)) return "red";
  return "objeto";
}

function buildVerifiedPropData(article, propType) {
  const warmCols = ["#EF5A6F", "#F58529", "#E59A3C", "#4E9A74", "#A64D79"];
  const beats = Array.isArray(article.summary_beats) ? article.summary_beats : [];
  const hotspots = Array.isArray(article.hotspots) ? article.hotspots : [];

  if (propType === "comparativa" && article.compare?.before_note && article.compare?.after_note) {
    return [
      {
        kind: "item",
        id: "antes",
        label: String(article.compare.before_label || "Antes").slice(0, 26),
        value: "Antes",
        display_value: "Antes",
        detail: String(article.compare.before_note).slice(0, 140),
        color: "#8E837B",
      },
      {
        kind: "item",
        id: "ahora",
        label: String(article.compare.after_label || "Ahora").slice(0, 26),
        value: "Ahora",
        display_value: "Ahora",
        detail: String(article.compare.after_note).slice(0, 140),
        color: "#EF5A6F",
      },
    ];
  }

  if (propType === "red") {
    const rawItems =
      hotspots.length >= 2
        ? hotspots.slice(0, 3).map((h, i) => ({
            id: `n${i + 1}`,
            label: String(h.label || `Clave ${i + 1}`).slice(0, 24),
            value: String(h.label || `Paso ${i + 1}`).slice(0, 20),
            detail: String(h.detail || beats[i] || article.takeaway).slice(0, 140),
          }))
        : beats.slice(0, 3).map((b, i) => ({
            id: `n${i + 1}`,
            label: i === 0 ? "Origen" : i === 1 ? "Mecanismo" : "Impacto",
            value: i === 0 ? "Paso 1" : i === 1 ? "Paso 2" : "Resultado",
            detail: String(b).slice(0, 140),
          }));

    const positions = [
      [-1.8, 0.55, 0.1],
      [0.0, 0.15, 0.3],
      [1.8, 0.55, -0.1],
    ];
    const nodes = rawItems.map((it, idx) => ({
      kind: "node",
      id: it.id,
      label: it.label,
      value: it.value,
      detail: it.detail,
      pos: positions[idx] || [0, 0, 0],
      color: warmCols[idx % warmCols.length],
      size: idx === 1 ? 0.5 : 0.4,
    }));
    const edges = [];
    for (let i = 0; i < nodes.length - 1; i += 1) {
      edges.push({
        kind: "edge",
        id: `e${i + 1}`,
        from_id: nodes[i].id,
        to_id: nodes[i + 1].id,
        label: "Conecta",
        active_from_beat: i,
      });
    }
    return [...nodes, ...edges];
  }

  if (propType === "globo") {
    const detail1 = String(beats[0] || article.headline).slice(0, 140);
    const detail2 = String(beats[1] || article.takeaway).slice(0, 140);
    return [
      {
        kind: "marker",
        id: "foco-1",
        label: String(article.category_label || "Foco").slice(0, 24),
        lat: 40,
        lon: -3,
        value: "Foco clave",
        detail: detail1,
        color: "#EF5A6F",
      },
      {
        kind: "marker",
        id: "foco-2",
        label: "Impacto global",
        lat: 38,
        lon: -95,
        value: "Alcance",
        detail: detail2,
        color: "#F58529",
      },
      {
        kind: "arc",
        id: "arc-1",
        from_id: "foco-1",
        to_id: "foco-2",
        label: "Conexión",
        detail: detail2,
        color: "#E59A3C",
      },
    ];
  }

  // Generic verified prop items for `objeto`, `orbita`, `linea-tiempo`, `comparativa`
  const sourceBlocks =
    hotspots.length >= 2
      ? hotspots.slice(0, 3).map((h, i) => ({
          id: `p${i + 1}`,
          label: String(h.label || `Dato ${i + 1}`).slice(0, 24),
          detail: String(h.detail || beats[i] || article.takeaway).slice(0, 140),
        }))
      : beats.slice(0, 3).map((b, i) => ({
          id: `p${i + 1}`,
          label:
            propType === "linea-tiempo"
              ? ["Inicio", "Giro", "Hoy"][i] || `Hito ${i + 1}`
              : propType === "comparativa"
                ? ["Antes", "Ahora", "Clave"][i] || `Punto ${i + 1}`
                : ["Clave 1", "Clave 2", "Conclusión"][i] || `Dato ${i + 1}`,
          detail: String(b).slice(0, 140),
        }));

  if (sourceBlocks.length === 0) {
    sourceBlocks.push({
      id: "p1",
      label: String(article.category_label || "Clave").slice(0, 24),
      detail: String(article.takeaway || article.headline).slice(0, 140),
    });
  }

  return sourceBlocks.map((b, idx) => ({
    kind: "item",
    id: b.id,
    label: b.label,
    value: b.label,
    display_value: b.label,
    detail: b.detail,
    color: warmCols[idx % warmCols.length],
  }));
}

function buildActedStoryPrompt(article, scene, propType, propData) {
  const focusIds = propData
    .filter((o) => o.kind !== "edge" && o.kind !== "arc")
    .map((o) => `${o.id} (${o.label})`)
    .join(", ");

  return (
    "Eres guionista estrella de vídeos cortos verticales de Swipe (30 segundos, ritmo rápido estilo Reels).\n" +
    "Crea un diálogo vivo y entretenido en español entre dos colegas: Cora (coral, explica con chispa) y Naro (naranja, curioso, pregunta, duda y suelta humor ligero).\n" +
    "REGLAS ESTRICTAS:\n" +
    "1. Cero tono de telediario ni nota de prensa. Hablan como amigos listos: frases cortas (6-16 palabras), interrupciones («¡Espera!», «¿En serio?», «¿Cómo?»), analogías cotidianas.\n" +
    "2. El plano s1 (primeros 3 segundos) crea curiosidad con pregunta, choque o problema — NUNCA leas el titular literal.\n" +
    "3. Usa SOLO hechos verificados de la noticia. JAMÁS inventes cifras ni fechas.\n" +
    "4. Exactamente 8 planos de 2.4 a 3.8 segundos cada uno (total entre 24 y 34 segundos), alternando cora y naro.\n" +
    "5. Usa camera_shot: 'primer_plano' en reacciones y preguntas cortas, 'medio' en explicaciones, 'general' al abrir/cerrar.\n\n" +
    `NOTICIA VERIFICADA:\n` +
    `- Categoría: ${article.category_label}\n` +
    `- Titular: ${article.headline}\n` +
    `- Puntos reales: ${(article.summary_beats || []).join(" | ")}\n` +
    `- Quédate con esto: ${article.takeaway}\n` +
    `- Escenario fijo: ${scene}\n` +
    `- Objeto 3D: ${propType} con focus_id disponibles: ${focusIds}\n\n` +
    "Devuelve EXCLUSIVAMENTE un JSON válido:\n" +
    '{"shots":[{"id":"s1","role":"hook"|"banter"|"demo"|"closing","duration":2.8,"speaker":"naro"|"cora",' +
    '"dialogue":"frase corta natural con signos ¡! ¿? o ...","camera_shot":"primer_plano"|"medio"|"general",' +
    '"expression":"normal"|"sorpresa"|"duda"|"alegria"|"enfado"|"guino",' +
    '"gesture":"senalar"|"encoger_hombros"|"saludar"|"sujetar"|"teclear"|"celebrar",' +
    '"focus_id":"uno de los focus_id disponibles","trigger_word":"una palabra clave exacta que aparezca en dialogue",' +
    '"sfx":"pop"|"ding"|"boing"|"","comic_text":"texto corto 1-2 palabras opcional o vacío","voice_style":"short English tone cue"}]}'
  );
}

function validateActedStoryV2Worker(rawGenerated, article, scene, propType, propData) {
  const rawShots = Array.isArray(rawGenerated?.shots) ? rawGenerated.shots : null;
  if (!rawShots || rawShots.length < 5) return null;

  const validFocusIds = new Set(
    propData.filter((o) => o.kind !== "edge" && o.kind !== "arc").map((o) => o.id)
  );
  const firstFocusId = Array.from(validFocusIds)[0] || "p1";
  const finalScene = VALID_STORY_SCENES.has(scene) ? scene : "neutro";
  const finalPropType = VALID_STORY_PROPS.has(propType) ? propType : "objeto";

  const shots = [];
  let sumDur = 0;

  for (let i = 0; i < rawShots.length && shots.length < 12; i += 1) {
    const rs = rawShots[i];
    if (!rs || typeof rs !== "object") continue;
    const dialogue = String(rs.dialogue || "").replace(/\s+/g, " ").trim();
    const rawWords = dialogue.split(/\s+/).filter(Boolean);
    if (rawWords.length < 3) continue;
    const words = rawWords.length > 24 ? rawWords.slice(0, 24) : rawWords;
    const cleanDialogue = words.join(" ");

    const speakerRaw = String(rs.speaker || (i % 2 === 0 ? "naro" : "cora")).trim().toLowerCase();
    const speaker = speakerRaw === "naro" ? "naro" : "cora";
    const listener = speaker === "cora" ? "naro" : "cora";

    const roleRaw = String(rs.role || (i === 0 ? "hook" : i === rawShots.length - 1 ? "closing" : "demo")).trim().toLowerCase();
    const role = VALID_STORY_ROLES.has(roleRaw) ? roleRaw : "demo";

    const camRaw = String(rs.camera_shot || (role === "hook" || role === "banter" ? "primer_plano" : "medio")).trim().toLowerCase();
    const cameraShot = VALID_STORY_CAMERAS.has(camRaw) ? camRaw : "medio";

    const durRaw = Number(rs.duration);
    const estDur = Math.max(2.2, Math.min(4.2, Math.round((words.length * 0.27 + 0.6) * 10) / 10));
    const duration = Number.isFinite(durRaw) ? Math.max(2.0, Math.min(4.8, Math.round(durRaw * 10) / 10)) : estDur;

    const exprRaw = String(rs.expression || "alegria").trim().toLowerCase();
    const expr = VALID_STORY_EXPRESSIONS.has(exprRaw) ? exprRaw : "alegria";
    const gestRaw = String(rs.gesture || "senalar").trim().toLowerCase();
    const gest = VALID_STORY_GESTURES.has(gestRaw) ? gestRaw : "senalar";

    const listenerExpr = expr === "sorpresa" ? "alegria" : role === "hook" ? "guino" : "sorpresa";
    const listenerGest = role === "closing" ? "saludar" : "sujetar";

    const focusRaw = String(rs.focus_id || "").trim();
    const focusId = validFocusIds.has(focusRaw) ? focusRaw : firstFocusId;

    const triggerWordRaw = String(rs.trigger_word || "").trim().slice(0, 36);
    const fallbackWord = words.find((w) => w.replace(/[^a-záéíóúüñ0-9]/gi, "").length >= 4) || words[0];
    const triggerWord = triggerWordRaw || fallbackWord.replace(/[^a-záéíóúüñ0-9]/gi, "");

    const sfxRaw = String(rs.sfx || (role === "demo" ? "ding" : "pop")).trim().toLowerCase();
    const sfx = VALID_STORY_SFX.has(sfxRaw) ? sfxRaw : "pop";

    const comicText = String(rs.comic_text || rs.comic_fx?.text || "").trim().slice(0, 14);
    const comicFx = comicText
      ? {
          text: comicText,
          target: speaker,
          color: speaker === "naro" ? "#F58529" : "#EF5A6F",
        }
      : null;

    const voiceStyle = String(rs.voice_style || "energetic conversational Spanish friend").trim().slice(0, 80);

    const coraPose =
      speaker === "cora"
        ? { pos: [-0.85, 0, 0.14], facing: cameraShot === "general" ? "camera" : "prop", expression: expr, gesture: gest }
        : { pos: [-0.94, 0, 0.2], facing: "naro", expression: listenerExpr, gesture: listenerGest };
    const naroPose =
      speaker === "naro"
        ? { pos: [0.85, 0, 0.14], facing: cameraShot === "primer_plano" ? "cora" : "prop", expression: expr, gesture: gest }
        : { pos: [0.94, 0, 0.2], facing: "cora", expression: listenerExpr, gesture: listenerGest };

    sumDur += duration;
    shots.push({
      id: `s${shots.length + 1}`,
      role,
      duration,
      scene: finalScene,
      speaker,
      dialogue: cleanDialogue,
      camera_shot: cameraShot,
      trigger_word: triggerWord,
      sfx,
      voice_style: voiceStyle,
      characters: { cora: coraPose, naro: naroPose },
      prop: {
        type: finalPropType,
        focus_id: focusId,
        data: propData,
      },
      comic_fx: comicFx,
    });
  }

  if (shots.length < 4) return null;
  const totalDuration = Math.round(sumDur * 10) / 10;
  if (totalDuration < 12 || totalDuration > 65) return null;

  return {
    version: 2,
    revision: 3,
    format: "acted-3d",
    scene: finalScene,
    total_duration: totalDuration,
    speakers: {
      cora: { name: "Cora", voice: SPEAKER_VOICES.cora, color: "#EF5A6F" },
      naro: { name: "Naro", voice: SPEAKER_VOICES.naro, color: "#F58529" },
    },
    shots,
  };
}

async function generateActedStoryForArticle(article, env, diag = null) {
  if (!article || (!env.GEMINI_API_KEY && !env.AI)) return null;
  const scene = pickScenarioForArticle(article);
  const propType = pickPropTypeForArticle(article);
  const propData = buildVerifiedPropData(article, propType);
  if (!propData.length) return null;

  const prompt = buildActedStoryPrompt(article, scene, propType, propData);

  // 1) Gemini (gratis con GEMINI_API_KEY)
  if (env.GEMINI_API_KEY) {
    const model = env.GEMINI_MODEL || GEMINI_FALLBACK_MODELS[0];
    try {
      const res = await fetch(`${GEMINI_API_BASE}/${encodeURIComponent(model)}:generateContent`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json; charset=utf-8",
          "x-goog-api-key": env.GEMINI_API_KEY,
        },
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: { temperature: 0.65, responseMimeType: "application/json" },
        }),
      });
      if (res.ok) {
        const body = await res.json();
        const text = (body?.candidates?.[0]?.content?.parts || []).map((p) => p.text || "").join("");
        const parsed = extractJsonObjectFromText(text);
        const validated = parsed ? validateActedStoryV2Worker(parsed, article, scene, propType, propData) : null;
        if (validated) return validated;
      }
    } catch {
      // Continuar con Workers AI
    }
  }

  // 2) Respaldo gratuito Cloudflare Workers AI (Llama 3.1 8B Fast / 3.3 70B Fast / 3.2 3B)
  if (env.AI) {
    const messages = [
      {
        role: "system",
        content:
          "Eres guionista creativo de vídeos cortos de Swipe en español. Responde EXCLUSIVAMENTE con JSON válido sin markdown.",
      },
      { role: "user", content: prompt },
    ];
    for (const model of WORKERS_AI_TEXT_MODELS) {
      const attempts = [
        { messages, max_tokens: 1500, temperature: 0.6, response_format: { type: "json_object" } },
        { messages, max_tokens: 1500, temperature: 0.6 },
      ];
      for (let attemptIdx = 0; attemptIdx < attempts.length; attemptIdx += 1) {
        try {
          const response = await env.AI.run(model, attempts[attemptIdx]);
          const rawCandidate =
            response && typeof response === "object" && "response" in response
              ? response.response
              : response?.choices?.[0]?.message?.content ?? response;
          const parsed = extractJsonObjectFromText(rawCandidate);
          const validated = parsed ? validateActedStoryV2Worker(parsed, article, scene, propType, propData) : null;
          if (validated) return validated;
          if (diag?.storyErrors) {
            diag.storyErrors.push(`${model.split("/").pop()}: guion descartado por validación`);
          }
          break;
        } catch (err) {
          const msg = String(err?.message || err).slice(0, 70);
          if (attemptIdx === 0 && /response_format|schema|json_object|400|invalid/i.test(msg)) {
            continue;
          }
          if (diag?.storyErrors) {
            diag.storyErrors.push(`${model.split("/").pop()}: ${msg}`);
          }
          break;
        }
      }
    }
  }

  return null;
}

function sanitizeDiagMsg(raw) {
  return String(raw || "")
    .replace(/AIza[0-9A-Za-z_-]{10,}/g, "[REDACTED_KEY]")
    .replace(/key=[^&\s"']+/gi, "key=[REDACTED]")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 160);
}

function ensurePlayableAudioBytes(bytes, mimeType = "audio/wav") {
  if (!bytes || bytes.length < 32) return null;
  // RIFF WAV ya completo
  if (bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46) {
    return { bytes, contentType: "audio/wav" };
  }
  // MP3 (ID3 o frame sync MPEG)
  if (
    (bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33) ||
    (bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0)
  ) {
    return { bytes, contentType: "audio/mpeg" };
  }
  // PCM crudo 16-bit LE mono (`audio/L16;codec=pcm;rate=24000`) -> envolver con cabecera RIFF WAV para iPhone Safari
  const rateMatch = String(mimeType || "").match(/rate=(\d+)/i);
  const sampleRate = rateMatch ? Number(rateMatch[1]) : 24000;
  const header = new Uint8Array(44);
  const view = new DataView(header.buffer);
  const writeStr = (off, s) => {
    for (let i = 0; i < s.length; i += 1) header[off + i] = s.charCodeAt(i);
  };
  writeStr(0, "RIFF");
  view.setUint32(4, 36 + bytes.length, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, "data");
  view.setUint32(40, bytes.length, true);
  const out = new Uint8Array(44 + bytes.length);
  out.set(header, 0);
  out.set(bytes, 44);
  return { bytes: out, contentType: "audio/wav" };
}

function extractAudioPartFromInteractionsBody(body) {
  if (!body || typeof body !== "object") return null;
  // Formato oficial Interactions API post-Mayo 2026: steps[].content[]
  if (Array.isArray(body.steps)) {
    for (let i = body.steps.length - 1; i >= 0; i -= 1) {
      const step = body.steps[i];
      if (!step || !Array.isArray(step.content)) continue;
      for (let j = step.content.length - 1; j >= 0; j -= 1) {
        const part = step.content[j];
        if (part && part.type === "audio" && typeof part.data === "string" && part.data.length > 64) {
          return { data: part.data, mimeType: part.mime_type || "audio/wav" };
        }
      }
    }
  }
  // Compatibilidad con `outputs[]`
  if (Array.isArray(body.outputs)) {
    for (let i = body.outputs.length - 1; i >= 0; i -= 1) {
      const out = body.outputs[i];
      if (out && out.type === "audio" && typeof out.data === "string" && out.data.length > 64) {
        return { data: out.data, mimeType: out.mime_type || "audio/wav" };
      }
    }
  }
  return null;
}

async function synthesizeWithGeminiTts(apiKey, dialogue, speakerKey, voiceStyle, diagErrors = null) {
  if (!apiKey || !dialogue) return null;
  const voiceName = GEMINI_SPEAKER_VOICES[speakerKey] || "Kore";
  const styleCue =
    voiceStyle ||
    "warm, natural, energetic Spanish explainer speaking clearly to a friend";

  // 1) Gemini 3.8 TTS vía Interactions API (esquema oficial actual: user_input + response_format)
  const interactionModels = [GEMINI_TTS_MODEL, "gemini-3.8-flash-tts"];
  for (const model of interactionModels) {
    try {
      const res = await fetch(GEMINI_INTERACTIONS_URL, {
        method: "POST",
        headers: {
          "Content-Type": "application/json; charset=utf-8",
          "x-goog-api-key": apiKey,
        },
        body: JSON.stringify({
          model,
          input: [
            {
              type: "user_input",
              content: [
                {
                  type: "text",
                  text: dialogue,
                  annotations: [
                    {
                      type: "speech_metadata",
                      style: styleCue,
                    },
                  ],
                },
              ],
            },
          ],
          response_format: {
            type: "audio",
            mime_type: "audio/wav",
          },
          generation_config: {
            speech_config: [{ voice: voiceName }],
          },
        }),
      });
      if (!res.ok) {
        const errText = await res.text().catch(() => "");
        if (diagErrors) {
          diagErrors.push(`${model} HTTP ${res.status}: ${sanitizeDiagMsg(errText)}`);
        }
        continue;
      }
      const body = await res.json();
      const audioPart = extractAudioPartFromInteractionsBody(body);
      if (!audioPart?.data) {
        if (diagErrors) {
          diagErrors.push(`${model} HTTP 200 sin bloque audio en steps/outputs`);
        }
        continue;
      }
      const rawBytes = decodeBase64ToBytes(audioPart.data);
      const playable = ensurePlayableAudioBytes(rawBytes, audioPart.mimeType);
      if (playable && playable.bytes.length >= 128) {
        return {
          bytes: playable.bytes,
          contentType: playable.contentType,
          sourceTag: `gemini-${model}`,
        };
      }
    } catch (err) {
      if (diagErrors) {
        diagErrors.push(`${model} red: ${sanitizeDiagMsg(err?.message || err)}`);
      }
    }
  }

  // 2) Respaldo Gemini classic generateContent TTS (PCM 24kHz -> WAV RIFF para iPhone)
  const classicModels = ["gemini-2.5-flash-preview-tts"];
  for (const model of classicModels) {
    try {
      const endpoint = `${GEMINI_API_BASE}/${encodeURIComponent(model)}:generateContent`;
      const res = await fetch(endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json; charset=utf-8",
          "x-goog-api-key": apiKey,
        },
        body: JSON.stringify({
          contents: [{ parts: [{ text: `Lee en español natural y cercano: ${dialogue}` }] }],
          generationConfig: {
            responseModalities: ["AUDIO"],
            speechConfig: {
              voiceConfig: {
                prebuiltVoiceConfig: { voiceName },
              },
            },
          },
        }),
      });
      if (!res.ok) {
        const errText = await res.text().catch(() => "");
        if (diagErrors) {
          diagErrors.push(`${model} HTTP ${res.status}: ${sanitizeDiagMsg(errText)}`);
        }
        continue;
      }
      const body = await res.json();
      const parts = body?.candidates?.[0]?.content?.parts || [];
      const inline = parts.find((p) => p?.inlineData?.data)?.inlineData;
      if (!inline?.data) {
        if (diagErrors) diagErrors.push(`${model} HTTP 200 sin inlineData`);
        continue;
      }
      const rawBytes = decodeBase64ToBytes(inline.data);
      const playable = ensurePlayableAudioBytes(rawBytes, inline.mimeType || "audio/L16;codec=pcm;rate=24000");
      if (playable && playable.bytes.length >= 128) {
        return {
          bytes: playable.bytes,
          contentType: playable.contentType,
          sourceTag: `gemini-${model}`,
        };
      }
    } catch (err) {
      if (diagErrors) {
        diagErrors.push(`${model} red: ${sanitizeDiagMsg(err?.message || err)}`);
      }
    }
  }

  return null;
}

async function synthesizeWithWorkersAiTts(env, dialogue, speakerKey, diagErrors = null) {
  if (!env.AI || !dialogue) return null;
  const candidates = SPEAKER_VOICE_FALLBACKS[speakerKey] || [SPEAKER_VOICES[speakerKey] || "celeste", "diana"];
  for (const voiceName of candidates) {
    try {
      const aiResult = await env.AI.run(TTS_MODEL, {
        text: dialogue,
        speaker: voiceName,
        encoding: "mp3",
      });
      const bytes = await aiBinaryToUint8Array(aiResult);
      if (bytes && bytes.length >= 128) {
        return { bytes, contentType: "audio/mpeg", sourceTag: `workers-ai-aura2-${voiceName}` };
      }
    } catch (err) {
      if (diagErrors) {
        diagErrors.push(`workers-ai(${voiceName}): ${sanitizeDiagMsg(err?.message || err)}`);
      }
      if (/4006|neuron|quota|limit/i.test(String(err?.message || err))) break;
    }
  }
  return null;
}

async function synthesizeShotAudio(env, shot, speakerKey) {
  const dialogue = String(shot?.dialogue || "").trim();
  if (!dialogue) return null;

  // Prioridad 1 (si GEMINI_API_KEY está configurado en Cloudflare): Gemini 3.8 Flash-Lite TTS expresivo (0 € capa gratuita)
  if (env.GEMINI_API_KEY) {
    const geminiAudio = await synthesizeWithGeminiTts(
      env.GEMINI_API_KEY,
      dialogue,
      speakerKey,
      shot?.voice_style
    );
    if (geminiAudio) return geminiAudio;
  }

  // Prioridad 2 (0 € sin tarjeta ni claves extra): Deepgram Aura-2 ES (`celeste` / `nestor`)
  return synthesizeWithWorkersAiTts(env, dialogue, speakerKey);
}

async function synthesizeWithElevenLabs(apiKey, voiceId, dialogue) {
  if (!apiKey || !dialogue) return null;
  const targetVoice = voiceId || "EXAVITQu4vr4xnSDxMaL";
  try {
    const res = await fetch(
      `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(targetVoice)}`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "xi-api-key": apiKey,
          Accept: "audio/mpeg",
        },
        body: JSON.stringify({
          text: dialogue,
          model_id: "eleven_multilingual_v2",
          voice_settings: { stability: 0.45, similarity_boost: 0.78, style: 0.35 },
        }),
      }
    );
    if (!res.ok) return null;
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (!bytes || bytes.length < 128) return null;
    return { bytes, contentType: "audio/mpeg", sourceTag: "elevenlabs" };
  } catch {
    return null;
  }
}

function resolveVoiceProviderInfo(env) {
  const configured = String(env?.VOICE_PROVIDER || "auto").trim().toLowerCase();
  if (configured === "elevenlabs" && env?.ELEVENLABS_API_KEY) {
    return {
      configured: "elevenlabs",
      active: "elevenlabs",
      label: "ElevenLabs (eleven_multilingual_v2)",
      monthlyCostEur: 5,
    };
  }
  if ((configured === "gemini" || configured === "auto") && env?.GEMINI_API_KEY) {
    return {
      configured,
      active: "gemini",
      label: "Gemini 3.8 Flash-Lite TTS (capa gratuita)",
      monthlyCostEur: 0,
    };
  }
  return {
    configured: configured || "auto",
    active: "workers-ai",
    label: "Cloudflare Workers AI (Deepgram Aura-2 ES · celeste)",
    monthlyCostEur: 0,
  };
}

async function synthesizeVoiceForScene(env, dialogue, voiceStyle = "", speakerKey = "cora", diagErrors = null) {
  const text = String(dialogue || "").trim();
  if (!text) return null;
  const provider = resolveVoiceProviderInfo(env).active;

  if (provider === "elevenlabs" && env.ELEVENLABS_API_KEY) {
    const elAudio = await synthesizeWithElevenLabs(env.ELEVENLABS_API_KEY, env.ELEVENLABS_VOICE_ID, text);
    if (elAudio) return elAudio;
  }

  if ((provider === "gemini" || env.GEMINI_API_KEY) && provider !== "workers-ai") {
    const gAudio = await synthesizeWithGeminiTts(env.GEMINI_API_KEY, text, speakerKey, voiceStyle, diagErrors);
    if (gAudio) return gAudio;
  }

  return synthesizeWithWorkersAiTts(env, text, speakerKey, diagErrors);
}

// ---------------------------------------------------------------------------
// Generación automática Dual-Mode: Vídeo de Gráficas 2D + Texto con Flashcards
// (1 sola llamada Llama/Gemini por pieza -> ~50 Neurons -> caben todas hoy gratis)
// ---------------------------------------------------------------------------

function buildDualModePrompt(article, level = "normal") {
  const levelGuide =
    level === "simple"
      ? "Nivel SIMPLE: lenguaje muy cercano, frases muy cortas, cero tecnicismos sin explicar."
      : level === "tecnico"
        ? "Nivel TÉCNICO: precisión conceptual manteniendo claridad y ritmo ágil."
        : "Nivel NORMAL: explica como un colega listo que hace fácil lo complejo con analogías cotidianas.";

  return (
    "Eres director editorial de Swipe (vídeos cortos de gráficas animadas 2D + tarjetas de estudio en español).\n" +
    `${levelGuide}\n` +
    "REGLAS ESTRICTAS DE GRÁFICAS ÚTILES (cada escena se entiende en 2 segundos SIN leer el subtítulo):\n" +
    "1. Usa SOLO hechos verificados de la noticia. JAMÁS inventes cifras, porcentajes ni fechas.\n" +
    "2. Si la fuente NO da números concretos, pon is_qualitative=true y num=null. Si da cifras reales, usa esos números exactos en num y badge='Datos reales'.\n" +
    "3. Título de cada escena = LA IDEA CLAVE (máx 44 chars), NUNCA el tipo de gráfica ni títulos genéricos como 'Comparativa', 'El punto de partida' o 'Esquema'. Ejemplo bueno: 'El doble de rápido que antes'.\n" +
    "4. Máximo 4 elementos por escena, etiquetas grandes y concretas, 1 solo elemento destacado en focus_id. PROHIBIDO usar cajas vacías o de relleno.\n" +
    "5. Elige el tipo de escena que mejor responda a la pregunta de ese momento:\n" +
    "   - dato-clave: una cifra protagonista en grande (si hay número fuerte).\n" +
    "   - pregunta-respuesta: pregunta directa → respuesta clara (cuando no hay números ni gráfico evidente).\n" +
    "   - barras / lineas: SOLO si hay cifras reales verificadas.\n" +
    "   - comparativa: antes vs. después o A vs. B con contraste claro.\n" +
    "   - flujo: causa → mecanismo → efecto (máx 3 pasos concretos).\n" +
    "   - linea-tiempo: solo con fechas reales; mapa: solo si el lugar importa; red: solo si las conexiones importan.\n" +
    "   - cierre: la idea final o 'Qué puedes hacer con esto'.\n" +
    "6. Modo Vídeo (explainer_scenes): 4 o 5 escenas cortas (2.8 a 4.2 s cada una) con voice_text natural en español (8-18 palabras).\n" +
    "7. Modo Texto + Flashcards (study): summary_sentences (4-5 frases), simple_summary (3 frases fáciles), flashcards (4 Q&A).\n\n" +
    `NOTICIA VERIFICADA:\n` +
    `- Categoría: ${article.category_label}\n` +
    `- Titular: ${article.headline}\n` +
    `- Puntos reales: ${(article.summary_beats || []).join(" | ")}\n` +
    `- Quédate con esto: ${article.takeaway}\n` +
    `- Fuente: ${article.source_name}\n\n` +
    "Devuelve EXCLUSIVAMENTE un JSON válido con esta estructura exacta:\n" +
    '{"explainer_scenes":[{"id":"sc1","role":"hook","duration":3.0,"diagram_type":"flujo","is_qualitative":true,"badge":"Esquema","title":"Título corto","voice_text":"Frase natural hablada","trigger_word":"palabra","focus_id":"e1","callout":"Llamada breve opcional","elements":[{"id":"e1","label":"Caja 1","value":"","num":null,"detail":"Explicación al tocar","group":"left","date":""}],"links":[{"from":"e1","to":"e2","label":""}]}],' +
    '"summary_sentences":["frase 1","frase 2","frase 3","frase 4"],' +
    '"simple_summary":["fácil 1","fácil 2","fácil 3"],' +
    '"flashcards":[{"id":"fc1","tag":"Qué pasó","front":"Pregunta clara","back":"Respuesta clara"}]}'
  );
}

function validateDualModeWorker(parsed, article, level = "normal") {
  if (!parsed || typeof parsed !== "object") return null;
  const rawScenes = Array.isArray(parsed.explainer_scenes)
    ? parsed.explainer_scenes
    : Array.isArray(parsed.scenes)
      ? parsed.scenes
      : [];
  if (rawScenes.length < 3) return null;

  const scenes = [];
  let sumDur = 0;

  for (let i = 0; i < rawScenes.length && scenes.length < 7; i += 1) {
    const sc = rawScenes[i];
    if (!sc || typeof sc !== "object") continue;

    const voiceRaw = String(sc.voice_text || sc.subtitle || sc.dialogue || "").replace(/\s+/g, " ").trim();
    const words = voiceRaw.split(/\s+/).filter(Boolean);
    if (words.length < 3) continue;
    const voiceText = (words.length > 24 ? words.slice(0, 24) : words).join(" ");

    const rawType = String(sc.diagram_type || sc.type || (i === rawScenes.length - 1 ? "cierre" : "flujo"))
      .trim()
      .toLowerCase();
    const diagramType = VALID_DIAGRAM_2D_TYPES.has(rawType) ? rawType : "flujo";

    const roleRaw = String(sc.role || (i === 0 ? "hook" : i === rawScenes.length - 1 ? "closing" : "build"))
      .trim()
      .toLowerCase();
    const role = ["hook", "build", "compare", "zoom", "closing"].includes(roleRaw) ? roleRaw : "build";

    const rawEls = Array.isArray(sc.elements) ? sc.elements : [];
    const elements = [];
    const seenElIds = new Set();
    for (let j = 0; j < rawEls.length && elements.length < 4; j += 1) {
      const e = rawEls[j];
      if (!e || typeof e !== "object") continue;
      const label = String(e.label || e.title || "").replace(/\s+/g, " ").trim().slice(0, 46);
      if (!label) continue;
      const eid = String(e.id || `e${elements.length + 1}`).trim().slice(0, 20);
      if (seenElIds.has(eid)) continue;
      seenElIds.add(eid);
      const numRaw = e.num !== undefined && e.num !== null && e.num !== "" ? Number(e.num) : null;
      const num = numRaw !== null && Number.isFinite(numRaw) ? numRaw : null;
      elements.push({
        id: eid,
        label,
        value: String(e.value ?? (num !== null ? String(num) : "")).trim().slice(0, 26),
        num,
        detail: String(e.detail || label).replace(/\s+/g, " ").trim().slice(0, 160),
        group: String(e.group || (j % 2 === 0 ? "left" : "right")).trim().toLowerCase().slice(0, 12),
        date: String(e.date || "").trim().slice(0, 16),
        x: Number.isFinite(Number(e.x)) ? Math.max(12, Math.min(88, Number(e.x))) : 24 + (elements.length % 3) * 26,
        y: Number.isFinite(Number(e.y)) ? Math.max(18, Math.min(82, Number(e.y))) : 36 + Math.floor(elements.length / 3) * 30,
        highlight: Boolean(e.highlight),
      });
    }

    if (elements.length === 0) {
      elements.push({
        id: "e1",
        label: String(sc.title || article.headline).slice(0, 42),
        value: diagramType === "cierre" ? "IDEA CLAVE" : "",
        num: null,
        detail: voiceText.slice(0, 150),
        group: "left",
        date: "",
        x: 50,
        y: 50,
        highlight: true,
      });
      seenElIds.add("e1");
    }

    const links = Array.isArray(sc.links)
      ? sc.links
          .map((l) => {
            if (!l || typeof l !== "object") return null;
            const from = String(l.from || l.from_id || "").trim();
            const to = String(l.to || l.to_id || "").trim();
            if (!from || !to || from === to || !seenElIds.has(from) || !seenElIds.has(to)) return null;
            return { from, to, label: String(l.label || "").trim().slice(0, 24) };
          })
          .filter(Boolean)
          .slice(0, 6)
      : [];

    const hasNumeric = elements.some((e) => e.num !== null);
    const isQualitative =
      !hasNumeric || Boolean(sc.is_qualitative && !(diagramType === "barras" || diagramType === "lineas"));
    const badge = isQualitative ? "Esquema" : "Datos reales";

    const durRaw = Number(sc.duration);
    const estDur = Math.max(2.4, Math.min(4.4, Math.round((words.length * 0.27 + 0.65) * 10) / 10));
    const duration = Number.isFinite(durRaw) ? Math.max(2.2, Math.min(4.8, Math.round(durRaw * 10) / 10)) : estDur;
    sumDur += duration;

    const focusRaw = String(sc.focus_id || "").trim();
    const focusId = seenElIds.has(focusRaw) ? focusRaw : elements[0].id;
    const triggerWord =
      String(sc.trigger_word || "").trim().slice(0, 32) ||
      (words.find((w) => w.replace(/[^a-záéíóúüñ0-9]/gi, "").length >= 4) || words[0]).replace(
        /[^a-záéíóúüñ0-9]/gi,
        ""
      );

    scenes.push({
      id: `sc${scenes.length + 1}`,
      role,
      duration,
      diagram_type: diagramType,
      is_qualitative: isQualitative,
      badge,
      title: String(sc.title || "").replace(/\s+/g, " ").trim().slice(0, 52),
      voice_text: voiceText,
      subtitle: voiceText,
      trigger_word: triggerWord,
      focus_id: focusId,
      zoom_target: diagramType === "zoom" ? focusId : "",
      callout: String(sc.callout || "").replace(/\s+/g, " ").trim().slice(0, 80),
      elements,
      links,
    });
  }

  if (scenes.length < 3) return null;

  const explainer = {
    version: 3,
    format: "diagram-2d",
    level,
    total_duration: Math.round(sumDur * 10) / 10,
    hook_question: scenes[0].voice_text,
    scenes,
  };

  // Validate Study block (4-6 summary sentences + simple_summary + linked steps + 3-5 flashcards)
  const rawSummary = Array.isArray(parsed.summary_sentences) ? parsed.summary_sentences : [];
  let summarySentences = rawSummary
    .map((s) => String(s || "").replace(/\s+/g, " ").trim().slice(0, 210))
    .filter((s) => s.length >= 12)
    .slice(0, 6);
  if (summarySentences.length < 3) {
    summarySentences = [...(article.summary_beats || []), article.takeaway].filter(Boolean).slice(0, 5);
  }

  const rawSimple = Array.isArray(parsed.simple_summary) ? parsed.simple_summary : [];
  let simpleSummary = rawSimple
    .map((s) => String(s || "").replace(/\s+/g, " ").trim().slice(0, 190))
    .filter((s) => s.length >= 10)
    .slice(0, 4);
  if (simpleSummary.length < 2) {
    simpleSummary = [
      `En palabras fáciles: ${summarySentences[0] || article.headline}`,
      summarySentences[summarySentences.length - 1] || article.takeaway,
    ].filter(Boolean);
  }

  const rawFlashcards = Array.isArray(parsed.flashcards) ? parsed.flashcards : [];
  const flashcards = [];
  for (let i = 0; i < rawFlashcards.length && flashcards.length < 5; i += 1) {
    const fc = rawFlashcards[i];
    if (!fc || typeof fc !== "object") continue;
    const front = String(fc.front || fc.question || "").replace(/\s+/g, " ").trim().slice(0, 150);
    const back = String(fc.back || fc.answer || "").replace(/\s+/g, " ").trim().slice(0, 220);
    if (!front || !back) continue;
    flashcards.push({
      id: `fc${flashcards.length + 1}`,
      tag: String(fc.tag || ["Qué pasó", "Por qué importa", "Dato clave", "Concepto"][flashcards.length] || "Clave").trim().slice(0, 22),
      front,
      back,
    });
  }
  if (flashcards.length < 3) {
    const beats = article.summary_beats || [];
    if (beats[0] && flashcards.length < 3) {
      flashcards.push({
        id: `fc${flashcards.length + 1}`,
        tag: "Qué pasó",
        front: `¿Qué explica principalmente «${String(article.headline || "").slice(0, 65)}»?`,
        back: beats[0],
      });
    }
    if (beats[1] && flashcards.length < 3) {
      flashcards.push({
        id: `fc${flashcards.length + 1}`,
        tag: "Cómo funciona",
        front: "¿Qué mecanismo o dato clave sostiene este hallazgo?",
        back: beats[1],
      });
    }
    if (article.takeaway && flashcards.length < 3) {
      flashcards.push({
        id: `fc${flashcards.length + 1}`,
        tag: "Por qué importa",
        front: "¿Cuál es la conclusión práctica que conviene recordar?",
        back: String(article.takeaway).replace(/^qu[eé]date con esto:\s*/i, ""),
      });
    }
  }

  const steps = scenes.map((sc, idx) => ({
    scene_id: sc.id,
    title: sc.title || `Paso ${idx + 1}`,
    body: sc.voice_text,
    diagram_type: sc.diagram_type,
    is_qualitative: sc.is_qualitative,
    elements: sc.elements,
    links: sc.links,
  }));

  const study = {
    version: 1,
    level,
    summary_sentences: summarySentences,
    simple_summary: simpleSummary,
    steps,
    flashcards,
  };

  return { explainer, study };
}

function buildDeterministicDualMode(article, level = "normal") {
  if (!article) return null;
  const beats = Array.isArray(article.summary_beats) ? article.summary_beats.filter(Boolean) : [];
  const takeawayClean = String(article.takeaway || "")
    .replace(/^\s*qu[eé]date\s+con\s+esto\s*:\s*/i, "")
    .trim();
  const storyShots = Array.isArray(article.story?.shots) ? article.story.shots : [];
  const hotspots = Array.isArray(article.hotspots) ? article.hotspots : [];
  const compare = article.compare && typeof article.compare === "object" ? article.compare : null;
  const reveal = article.reveal && typeof article.reveal === "object" ? article.reveal : null;

  // Pick punchy non-headline hook (reuse conversational hook from story_data if present!)
  const pickDialogue = (idx, fallback) => {
    const raw = String(storyShots[idx]?.dialogue || fallback || "").replace(/\s+/g, " ").trim();
    const cleaned = raw
      .replace(/toca\s+(el\s+globo|cualquier\s+nodo|las\s+barras)[^.!?]*/gi, "revisa la idea clave")
      .trim();
    const words = cleaned.split(/\s+/).filter(Boolean);
    return (words.length > 22 ? words.slice(0, 22) : words).join(" ") || String(fallback || article.headline).slice(0, 140);
  };

  // Detect best real visual data from existing verified fields
  const rawProp = storyShots.find((s) => s?.prop?.data?.length)?.prop || null;
  const rawPropType = String(rawProp?.type || "").toLowerCase();
  const rawPropData = Array.isArray(rawProp?.data) ? rawProp.data : [];

  const scenes = [];

  // Scene 1: Hook (flujo or mapa/red preview)
  const hookVoice = pickDialogue(
    0,
    `¿Sabías esto sobre ${String(article.category_label || "este tema").toLowerCase()}? ${beats[0] || article.headline}`
  );
  const flowEls =
    hotspots.length >= 2
      ? hotspots.slice(0, 3).map((h, i) => ({
          id: `e${i + 1}`,
          label: String(h.label || `Paso ${i + 1}`).slice(0, 36),
          value: "",
          num: null,
          detail: String(h.detail || beats[i] || takeawayClean).slice(0, 160),
          group: i % 2 === 0 ? "left" : "right",
          date: "",
          x: 24 + i * 26,
          y: 45,
          highlight: i === 0,
        }))
      : beats.slice(0, 3).map((b, i) => ({
          id: `e${i + 1}`,
          label: i === 0 ? "Punto de partida" : i === 1 ? "Qué cambia" : "Resultado",
          value: "",
          num: null,
          detail: String(b).slice(0, 160),
          group: i % 2 === 0 ? "left" : "right",
          date: "",
          x: 24 + i * 26,
          y: 45,
          highlight: i === 0,
        }));

  scenes.push({
    id: "sc1",
    role: "hook",
    duration: 3.0,
    diagram_type: "flujo",
    is_qualitative: true,
    badge: "Esquema",
    title: "El punto de partida",
    voice_text: hookVoice,
    subtitle: hookVoice,
    trigger_word: (hookVoice.split(/\s+/).find((w) => w.replace(/[^a-záéíóúüñ0-9]/gi, "").length >= 5) || "clave").replace(/[^a-záéíóúüñ0-9]/gi, ""),
    focus_id: flowEls[0]?.id || "e1",
    zoom_target: "",
    callout: "",
    elements: flowEls.length ? flowEls : [{ id: "e1", label: article.category_label || "Clave", value: "", num: null, detail: beats[0] || article.headline, group: "left", date: "", x: 50, y: 50, highlight: true }],
    links: flowEls.length >= 2 ? flowEls.slice(0, -1).map((e, i) => ({ from: e.id, to: flowEls[i + 1].id, label: "" })) : [],
  });

  // Scene 2: Primary data diagram (`barras`, `mapa`, `red`, `linea-tiempo`, or `flujo`)
  const voice2 = pickDialogue(1, beats[0] || article.headline);
  if (rawPropType === "grafica" && rawPropData.some((o) => Number.isFinite(Number(o.value)))) {
    const bars = rawPropData
      .filter((o) => Number.isFinite(Number(o.value)))
      .slice(0, 4)
      .map((o, i) => ({
        id: String(o.id || `b${i + 1}`),
        label: String(o.label || `Dato ${i + 1}`).slice(0, 26),
        value: String(o.display_value || o.value).slice(0, 20),
        num: Number(o.value),
        detail: String(o.detail || beats[i] || takeawayClean).slice(0, 160),
        group: i % 2 === 0 ? "left" : "right",
        date: "",
        x: 25 + i * 20,
        y: 50,
        highlight: i === 0,
      }));
    scenes.push({
      id: "sc2",
      role: "build",
      duration: 3.4,
      diagram_type: "barras",
      is_qualitative: false,
      badge: "Datos reales",
      title: "Cifras verificadas",
      voice_text: voice2,
      subtitle: voice2,
      trigger_word: bars[0]?.label?.split(/\s+/)[0] || "datos",
      focus_id: bars[0]?.id || "b1",
      zoom_target: "",
      callout: "",
      elements: bars,
      links: [],
    });
  } else if (rawPropType === "globo" && rawPropData.some((o) => o.kind === "marker")) {
    const markers = rawPropData
      .filter((o) => o.kind === "marker")
      .slice(0, 4)
      .map((o, i) => {
        const lon = Number(o.lon);
        const lat = Number(o.lat);
        const x = Number.isFinite(lon) ? Math.max(12, Math.min(88, Math.round(((lon + 180) / 360) * 100))) : 25 + i * 20;
        const y = Number.isFinite(lat) ? Math.max(18, Math.min(82, Math.round(((90 - lat) / 180) * 100))) : 40 + i * 10;
        return {
          id: String(o.id || `m${i + 1}`),
          label: String(o.label || `Zona ${i + 1}`).slice(0, 24),
          value: String(o.value || "").slice(0, 20),
          num: null,
          detail: String(o.detail || beats[i] || takeawayClean).slice(0, 160),
          group: "left",
          date: "",
          x,
          y,
          highlight: i === 0,
        };
      });
    const mapLinks = rawPropData
      .filter((o) => o.kind === "arc" && o.from_id && o.to_id)
      .map((a) => ({ from: a.from_id, to: a.to_id, label: String(a.label || "").slice(0, 20) }));
    scenes.push({
      id: "sc2",
      role: "build",
      duration: 3.4,
      diagram_type: "mapa",
      is_qualitative: true,
      badge: "Esquema",
      title: "Dónde ocurre el efecto",
      voice_text: voice2,
      subtitle: voice2,
      trigger_word: markers[0]?.label?.split(/\s+/)[0] || "mapa",
      focus_id: markers[0]?.id || "m1",
      zoom_target: "",
      callout: "",
      elements: markers,
      links: mapLinks,
    });
  } else if (rawPropType === "red" && rawPropData.some((o) => o.kind === "node")) {
    const nodes = rawPropData
      .filter((o) => o.kind === "node")
      .slice(0, 5)
      .map((o, i) => ({
        id: String(o.id || `n${i + 1}`),
        label: String(o.label || `Nodo ${i + 1}`).slice(0, 22),
        value: String(o.value || "").slice(0, 18),
        num: null,
        detail: String(o.detail || beats[i] || takeawayClean).slice(0, 160),
        group: "left",
        date: "",
        x: 50,
        y: 50,
        highlight: i === 0 || i === 1,
      }));
    const edges = rawPropData
      .filter((o) => o.kind === "edge" && o.from_id && o.to_id)
      .map((e) => ({ from: e.from_id, to: e.to_id, label: String(e.label || "").slice(0, 18) }));
    scenes.push({
      id: "sc2",
      role: "build",
      duration: 3.4,
      diagram_type: "red",
      is_qualitative: true,
      badge: "Esquema",
      title: "Cómo se conecta el sistema",
      voice_text: voice2,
      subtitle: voice2,
      trigger_word: nodes[1]?.label?.split(/\s+/)[0] || nodes[0]?.label?.split(/\s+/)[0] || "red",
      focus_id: nodes[1]?.id || nodes[0]?.id || "n1",
      zoom_target: "",
      callout: "",
      elements: nodes,
      links: edges,
    });
  } else if (article.category === "historia") {
    const timelineEls = beats.slice(0, 3).map((b, i) => ({
      id: `t${i + 1}`,
      label: String(b).slice(0, 42),
      value: "",
      num: null,
      detail: String(b).slice(0, 160),
      group: "left",
      date: i === 0 ? "Inicio" : i === 1 ? "Giro" : "Hoy",
      x: 50,
      y: 50,
      highlight: i === 1,
    }));
    scenes.push({
      id: "sc2",
      role: "build",
      duration: 3.4,
      diagram_type: "linea-tiempo",
      is_qualitative: true,
      badge: "Esquema",
      title: "Línea de tiempo clave",
      voice_text: voice2,
      subtitle: voice2,
      trigger_word: "historia",
      focus_id: timelineEls[1]?.id || "t1",
      zoom_target: "",
      callout: "",
      elements: timelineEls,
      links: [],
    });
  } else {
    const redEls = beats.slice(0, 4).map((b, i) => ({
      id: `r${i + 1}`,
      label: i === 0 ? "Causa" : i === 1 ? "Mecanismo" : i === 2 ? "Efecto" : "Alcance",
      value: "",
      num: null,
      detail: String(b).slice(0, 160),
      group: "left",
      date: "",
      x: 50,
      y: 50,
      highlight: i === 0,
    }));
    scenes.push({
      id: "sc2",
      role: "build",
      duration: 3.4,
      diagram_type: "red",
      is_qualitative: true,
      badge: "Esquema",
      title: "Cómo encajan las piezas",
      voice_text: voice2,
      subtitle: voice2,
      trigger_word: "funciona",
      focus_id: "r1",
      zoom_target: "",
      callout: "",
      elements: redEls,
      links: redEls.slice(1).map((e) => ({ from: "r1", to: e.id, label: "" })),
    });
  }

  // Scene 3: Compare (real compare data or Before/After scheme)
  const voice3 = pickDialogue(3, beats[1] || beats[0] || takeawayClean);
  const compEls =
    compare && compare.before_note && compare.after_note
      ? [
          { id: "c1", label: String(compare.before_note).slice(0, 44), value: String(compare.before_label || "Antes").slice(0, 18), num: null, detail: String(compare.before_note).slice(0, 160), group: "left", date: "", x: 25, y: 50, highlight: false },
          { id: "c2", label: String(compare.after_note).slice(0, 44), value: String(compare.after_label || "Ahora").slice(0, 18), num: null, detail: String(compare.after_note).slice(0, 160), group: "right", date: "", x: 75, y: 50, highlight: true },
        ]
      : [
          { id: "c1", label: String(beats[0] || "Situación previa").slice(0, 44), value: "Lo que pasaba", num: null, detail: String(beats[0] || "").slice(0, 160), group: "left", date: "", x: 25, y: 50, highlight: false },
          { id: "c2", label: String(beats[1] || takeawayClean).slice(0, 44), value: "Qué cambia", num: null, detail: String(beats[1] || takeawayClean).slice(0, 160), group: "right", date: "", x: 75, y: 50, highlight: true },
        ];
  scenes.push({
    id: "sc3",
    role: "compare",
    duration: 3.4,
    diagram_type: "comparativa",
    is_qualitative: true,
    badge: "Esquema",
    title: "El contraste clave",
    voice_text: voice3,
    subtitle: voice3,
    trigger_word: "cambia",
    focus_id: "c2",
    zoom_target: "",
    callout: "",
    elements: compEls,
    links: [],
  });

  // Scene 4: Zoom + callout on the core mechanism/insight
  const voice4 = pickDialogue(5, beats[2] || beats[1] || takeawayClean);
  const zoomMain = {
    id: "z1",
    label: String(reveal?.prompt || beats[2] || article.headline).slice(0, 46),
    value: String(article.category_label || "Zoom").slice(0, 20),
    num: null,
    detail: String(reveal?.answer || beats[2] || takeawayClean).slice(0, 160),
    group: "right",
    date: "",
    x: 50,
    y: 50,
    highlight: true,
  };
  scenes.push({
    id: "sc4",
    role: "zoom",
    duration: 3.4,
    diagram_type: "zoom",
    is_qualitative: true,
    badge: "Esquema",
    title: "Lupa al detalle clave",
    voice_text: voice4,
    subtitle: voice4,
    trigger_word: (voice4.split(/\s+/).find((w) => w.replace(/[^a-záéíóúüñ0-9]/gi, "").length >= 5) || "clave").replace(/[^a-záéíóúüñ0-9]/gi, ""),
    focus_id: "z1",
    zoom_target: "z1",
    callout: String(reveal?.answer || beats[2] || takeawayClean).slice(0, 76),
    elements: [zoomMain],
    links: [],
  });

  // Scene 5: Closing big key idea
  const voice5 = takeawayClean || pickDialogue(storyShots.length - 1, article.headline);
  scenes.push({
    id: "sc5",
    role: "closing",
    duration: 3.4,
    diagram_type: "cierre",
    is_qualitative: true,
    badge: "Idea clave",
    title: "Para recordar",
    voice_text: voice5,
    subtitle: voice5,
    trigger_word: "recordar",
    focus_id: "k1",
    zoom_target: "",
    callout: takeawayClean.slice(0, 80),
    elements: [
      {
        id: "k1",
        label: takeawayClean.slice(0, 88) || article.headline.slice(0, 88),
        value: "QUÉDATE CON ESTO",
        num: null,
        detail: `${takeawayClean} (${article.source_name})`.slice(0, 160),
        group: "right",
        date: "",
        x: 50,
        y: 50,
        highlight: true,
      },
    ],
    links: [],
  });

  const explainer = {
    version: 3,
    format: "diagram-2d",
    level,
    total_duration: Math.round(scenes.reduce((s, x) => s + x.duration, 0) * 10) / 10,
    hook_question: scenes[0].voice_text,
    scenes,
  };

  const summarySentences = [...beats, takeawayClean].filter(Boolean).slice(0, 5);
  const simpleSummary = [
    `En pocas palabras: ${beats[0] || article.headline}`,
    beats[1] || "",
    takeawayClean ? `Lo importante: ${takeawayClean}` : "",
  ].filter(Boolean);

  const flashcards = [];
  if (beats[0]) {
    flashcards.push({
      id: "fc1",
      tag: "Qué pasó",
      front: `¿Qué explica principalmente «${String(article.headline || "").slice(0, 68)}»?`,
      back: beats[0],
    });
  }
  if (beats[1]) {
    flashcards.push({
      id: "fc2",
      tag: "Concepto",
      front: "¿Cuál es el mecanismo o detalle clave detrás de esto?",
      back: beats[1],
    });
  }
  if (takeawayClean) {
    flashcards.push({
      id: "fc3",
      tag: "Por qué importa",
      front: "¿Con qué conclusión práctica deberías quedarte?",
      back: takeawayClean,
    });
  }
  if (reveal?.prompt && reveal?.answer) {
    flashcards.push({
      id: "fc4",
      tag: "Dato clave",
      front: String(reveal.prompt).slice(0, 140),
      back: String(reveal.answer).slice(0, 210),
    });
  } else if (beats[2]) {
    flashcards.push({
      id: "fc4",
      tag: "Dato clave",
      front: "¿Qué consecuencia o efecto adicional destaca la fuente?",
      back: beats[2],
    });
  }

  const study = {
    version: 1,
    level,
    summary_sentences: summarySentences,
    simple_summary: simpleSummary,
    steps: scenes.map((sc, idx) => ({
      scene_id: sc.id,
      title: sc.title || `Paso ${idx + 1}`,
      body: sc.voice_text,
      diagram_type: sc.diagram_type,
      is_qualitative: sc.is_qualitative,
      elements: sc.elements,
      links: sc.links,
    })),
    flashcards: flashcards.slice(0, 5),
  };

  return { explainer, study };
}

async function generateDualModeForArticle(article, env, diag = null, level = "normal", { allowDeterministicFallback = true } = {}) {
  if (!article) return null;
  const prompt = buildDualModePrompt(article, level);

  if (env.GEMINI_API_KEY) {
    const model = env.GEMINI_MODEL || GEMINI_FALLBACK_MODELS[0];
    try {
      const res = await fetch(`${GEMINI_API_BASE}/${encodeURIComponent(model)}:generateContent`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json; charset=utf-8",
          "x-goog-api-key": env.GEMINI_API_KEY,
        },
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: { temperature: 0.5, responseMimeType: "application/json" },
        }),
      });
      if (res.ok) {
        const body = await res.json();
        const text = (body?.candidates?.[0]?.content?.parts || []).map((p) => p.text || "").join("");
        const parsed = extractJsonObjectFromText(text);
        const validated = parsed ? validateDualModeWorker(parsed, article, level) : null;
        if (validated) return validated;
      }
    } catch {
      // Caer a Workers AI gratuito
    }
  }

  if (env.AI) {
    const messages = [
      {
        role: "system",
        content:
          "Eres editor divulgativo de Swipe en español. Responde EXCLUSIVAMENTE con un único objeto JSON válido, sin markdown ni texto adicional.",
      },
      { role: "user", content: prompt },
    ];
    for (const model of WORKERS_AI_TEXT_MODELS) {
      const attempts = [
        { messages, max_tokens: 1850, temperature: 0.45, response_format: { type: "json_object" } },
        { messages, max_tokens: 1850, temperature: 0.45 },
      ];
      for (let attemptIdx = 0; attemptIdx < attempts.length; attemptIdx += 1) {
        try {
          const response = await env.AI.run(model, attempts[attemptIdx]);
          const rawCandidate =
            response && typeof response === "object" && "response" in response
              ? response.response
              : response?.choices?.[0]?.message?.content ?? response;
          const parsed = extractJsonObjectFromText(rawCandidate);
          const validated = parsed ? validateDualModeWorker(parsed, article, level) : null;
          if (validated) return validated;
          if (diag?.storyErrors) {
            diag.storyErrors.push(`${model.split("/").pop()}: dual-mode descartado por validación`);
          }
          break;
        } catch (err) {
          const msg = String(err?.message || err).slice(0, 70);
          if (attemptIdx === 0 && /response_format|schema|json_object|400|invalid/i.test(msg)) {
            continue;
          }
          if (diag?.storyErrors) {
            diag.storyErrors.push(`${model.split("/").pop()}: ${msg}`);
          }
          if (/4006|10,000 neurons|daily free allocation/i.test(msg)) {
            if (diag) diag.quotaExhausted = true;
            break;
          }
          break;
        }
      }
      if (diag?.quotaExhausted) break;
    }
  }

  // Respaldo inteligente 0-Neurons: transforma los datos reales y guiones ya verificados en D1
  if (allowDeterministicFallback) {
    return buildDeterministicDualMode(article, level);
  }
  return null;
}

async function precacheInitialExplainerAudio(env, articleId, explainer, maxScenes = 2) {
  if (!env.DB || !explainer?.scenes?.length) return 0;
  let cached = 0;
  const nowIso = new Date().toISOString();
  for (const sc of explainer.scenes.slice(0, maxScenes)) {
    const audio = await synthesizeVoiceForScene(
      env,
      sc.voice_text,
      "warm, crisp, engaging Spanish explainer",
      "cora"
    );
    if (!audio) continue;
    try {
      await env.DB.prepare(
        `INSERT OR REPLACE INTO story_audio (
          cache_key, article_id, shot_id, speaker, content_type, data, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
        .bind(`${articleId}:${sc.id}:v5`, articleId, sc.id, "cora", audio.contentType, audio.bytes, nowIso)
        .run();
      cached += 1;
    } catch {
      // No interrumpir cron si falla un audio
    }
  }
  return cached;
}

async function precacheInitialStoryAudio(env, articleId, story, maxShots = 2) {
  if (!env.DB || !story?.shots?.length) return 0;
  let cached = 0;
  const nowIso = new Date().toISOString();
  for (const shot of story.shots.slice(0, maxShots)) {
    const speakerKey = String(shot.speaker || "cora").trim().toLowerCase();
    const audio = await synthesizeShotAudio(env, shot, speakerKey);
    if (!audio) continue;
    try {
      await env.DB.prepare(
        `INSERT OR REPLACE INTO story_audio (
          cache_key, article_id, shot_id, speaker, content_type, data, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
        .bind(`${articleId}:${shot.id}:v3`, articleId, shot.id, speakerKey, audio.contentType, audio.bytes, nowIso)
        .run();
      cached += 1;
    } catch {
      // No interrumpir el cron si falla el caché de un plano
    }
  }
  return cached;
}

function titleWordSet(title) {
  return new Set(
    normalizeText(title)
      .split(" ")
      .filter((w) => w.length >= 4)
  );
}

function isNearDuplicateTitle(rawTitle, existingWordSets) {
  const words = titleWordSet(rawTitle);
  if (words.size < 3) return false;
  for (const existing of existingWordSets) {
    if (existing.size < 3) continue;
    let shared = 0;
    for (const w of words) {
      if (existing.has(w)) shared += 1;
    }
    const union = words.size + existing.size - shared;
    if (union > 0 && shared / union >= 0.62) return true;
  }
  return false;
}

function isArticleFreshEnough(publishedAtIso, maxAgeDays = 7) {
  if (!publishedAtIso) return false;
  const ts = Date.parse(`${String(publishedAtIso).slice(0, 10)}T12:00:00Z`);
  if (!Number.isFinite(ts)) return false;
  const ageDays = (Date.now() - ts) / 86_400_000;
  return ageDays <= maxAgeDays && ageDays >= -2;
}

async function executeScheduledPipeline(env, { triggerSource, scheduledCron, origin }) {
  const startedMs = Date.now();
  const startedAt = new Date(startedMs).toISOString();
  const gate = shouldRunCronInSpain(scheduledCron);
  if (!gate.run) {
    return {
      status: "skipped_dst",
      trigger_source: triggerSource,
      scheduled_cron: scheduledCron,
      reason: gate.reason,
    };
  }

  if (!env.DB) {
    return {
      status: "skipped_no_db",
      trigger_source: triggerSource,
      scheduled_cron: scheduledCron,
      reason: "Binding DB (Cloudflare D1) no configurado todavía. Vincúlalo en Settings -> Bindings -> D1.",
    };
  }

  await ensureDbInitialized(env, origin);

  // Objetivo diario: 10 generales (5 mañana 07:25 + 5 tarde 18:25) + 5 solo IA (3 mañana + 2 tarde)
  // SIN RELLENO: si menos candidatas pasan el filtro de calidad, se publican menos (incluso 0) y se registra por qué.
  const isEveningRun = scheduledCron === "25 17 * * *";
  const targetGeneral = 5;
  const targetAi = isEveningRun ? 2 : 3;

  let addedGeneral = 0;
  let addedAi = 0;
  let discardedAi = 0;
  let discardedGeneral = 0;
  const discardReasonsAi = [];
  const discardReasonsGeneral = [];
  let duplicateIgnored = 0;
  let imagesGenerated = 0;
  let storiesGenerated = 0;
  let storiesBackfilled = 0;
  let audioPrecached = 0;
  let failedSources = 0;
  const diag = {
    aiModelUsed: "",
    aiErrors: [],
    fluxErrors: [],
    storyErrors: [],
    parseRejects: [],
    insertErrors: [],
  };
  const notes = [gate.reason];

  // 1) Cargar fuentes separadas por carril (`ia` dedicado vs `general`) respetando límite 50 subrequests Free
  const sourcesJson = await fetchAssetJson(env, origin, "/config/sources.json");
  const allSources = (Array.isArray(sourcesJson) ? sourcesJson : sourcesJson?.sources || []).filter(
    (s) => s && s.rss_url && s.enabled !== false
  );
  const aiSources = allSources.filter((s) => s.lane === "ia" || s.category === "ia");
  const generalSources = allSources.filter((s) => s.lane !== "ia" && s.category !== "ia");

  const runCounterRow = await env.DB.prepare("SELECT COUNT(*) AS cnt FROM pipeline_runs").first();
  const runIdx = Number(runCounterRow?.cnt || 0);

  const pickRotating = (list, count) => {
    const out = [];
    if (!list.length) return out;
    const n = Math.min(count, list.length);
    for (let i = 0; i < n; i += 1) {
      out.push(list[(runIdx * n + i) % list.length]);
    }
    return out;
  };

  // 4 fuentes IA + 6 fuentes generales = 10 subrequests RSS (deja 40 subrequests para IA/TTS dentro del límite Free de 50)
  const selectedAiSources = pickRotating(aiSources, 4);
  const selectedGeneralSources = pickRotating(generalSources, 6);
  const selectedSources = [...selectedAiSources, ...selectedGeneralSources];

  // Índice de deduplicación real (URL canónica + title_hash + similitud de titulares entre carriles y días previos)
  const existingRows = await env.DB.prepare(
    `SELECT canonical_url, title_hash, headline FROM articles ORDER BY published_at DESC LIMIT 1500`
  ).all();
  const seenUrls = new Set((existingRows.results || []).map((r) => r.canonical_url));
  const seenHashes = new Set((existingRows.results || []).map((r) => r.title_hash));
  const seenTitleSets = (existingRows.results || []).map((r) => titleWordSet(r.headline));

  const collectLaneCandidates = async (sources, lane) => {
    const list = [];
    for (const src of sources) {
      try {
        const resp = await fetch(src.rss_url, {
          headers: {
            "User-Agent": USER_AGENT,
            Accept: "application/rss+xml, application/atom+xml, application/xml, text/xml;q=0.9",
          },
          signal: AbortSignal.timeout(9_000),
        });
        if (!resp.ok) {
          failedSources += 1;
          continue;
        }
        const xmlText = await resp.text();
        const parsed = parseRssOrAtomEntries(xmlText, src);
        let perSource = 0;
        for (const entry of parsed) {
          if (perSource >= 2) break;
          if (!isArticleFreshEnough(entry.published_at, 7)) {
            if (lane === "ia") {
              discardedAi += 1;
              discardReasonsAi.push("antigua(>7d)");
            } else {
              discardedGeneral += 1;
              discardReasonsGeneral.push("antigua(>7d)");
            }
            continue;
          }
          const tHash = await sha256Hex(normalizeText(entry.raw_title), 32);
          if (
            seenUrls.has(entry.canonical_url) ||
            seenHashes.has(tHash) ||
            isNearDuplicateTitle(entry.raw_title, seenTitleSets)
          ) {
            duplicateIgnored += 1;
            continue;
          }
          seenUrls.add(entry.canonical_url);
          seenHashes.add(tHash);
          seenTitleSets.push(titleWordSet(entry.raw_title));
          list.push({ ...entry, _lane: lane });
          perSource += 1;
        }
      } catch {
        failedSources += 1;
      }
    }
    return list;
  };

  const [aiCandidates, generalCandidates] = await Promise.all([
    collectLaneCandidates(selectedAiSources, "ia"),
    collectLaneCandidates(selectedGeneralSources, "general"),
  ]);
  const candidates = [...aiCandidates, ...generalCandidates];

  const fatalTracker = { consecutiveFatal: 0, lastError: "" };
  const preferredModel = env.GEMINI_MODEL || GEMINI_FALLBACK_MODELS[0];

  const processLane = async (laneEntries, lane, maxPublish) => {
    let published = 0;
    const maxAttempts = Math.min(laneEntries.length, maxPublish + 2);
    for (let i = 0; i < maxAttempts && published < maxPublish; i += 1) {
      const entry = laneEntries[i];
      let summaryObj = await summarizeWithGeminiWorker(entry, env.GEMINI_API_KEY, preferredModel, fatalTracker, lane);
      if (!summaryObj && env.AI) {
        summaryObj = await summarizeWithWorkersAiLlama(entry, env, diag, lane);
      }
      if (!summaryObj) continue;

      // Filtro de calidad estricto: prohibido rellenar si no aporta valor real
      if (summaryObj.pass_quality === false) {
        const reason = String(summaryObj.reject_reason || "baja utilidad").slice(0, 48);
        if (lane === "ia") {
          discardedAi += 1;
          discardReasonsAi.push(reason);
        } else {
          discardedGeneral += 1;
          discardReasonsGeneral.push(reason);
        }
        continue;
      }

      // En carril IA, integrar "Qué puedes hacer con esto" en 1 línea si aplica
      if (lane === "ia" && summaryObj.action_tip && String(summaryObj.action_tip).trim().length >= 12) {
        const tip = String(summaryObj.action_tip).trim();
        const formattedTip = /^qu[eé]\s+puedes\s+hacer/i.test(tip) ? tip : `Qué puedes hacer con esto: ${tip}`;
        summaryObj.takeaway = formattedTip;
      }

      const article = await assembleWorkerArticle(entry, summaryObj, diag);
      if (!article) continue;
      if (lane === "ia") {
        article.category = "ia";
        article.category_label = CATEGORY_LABELS.ia;
      }

      // Generar ambos modos (Gráficas 2D útiles + Texto con Flashcards)
      const dual = await generateDualModeForArticle(article, env, diag);
      if (dual) {
        article.explainer = dual.explainer;
        article.study = dual.study;
        storiesGenerated += 1;
      }

      try {
        const insertRes = await insertArticleIntoD1(env.DB, article);
        const changes = Number(insertRes?.meta?.changes ?? 1);
        if (changes > 0) {
          published += 1;
        } else {
          duplicateIgnored += 1;
          continue;
        }
      } catch (err) {
        diag.insertErrors.push(`D1 insert: ${String(err?.message || err).slice(0, 90)}`);
        continue;
      }

      // Pre-cachear escena 1 de audio para arranque instantáneo (el resto se cachea en D1 al escucharse)
      if (dual?.explainer && audioPrecached < 6) {
        audioPrecached += await precacheInitialExplainerAudio(env, article.id, dual.explainer, 1);
      }
    }
    return published;
  };

  addedAi = await processLane(aiCandidates, "ia", targetAi);
  addedGeneral = await processLane(generalCandidates, "general", targetGeneral);
  const addedCount = addedAi + addedGeneral;

  // 4) Conversión automática de piezas antiguas sin Vídeo 2D o Texto+Flashcards (si quedara alguna pendiente)
  if (env.AI || env.GEMINI_API_KEY) {
    const legacyRows = await env.DB.prepare(
      `SELECT * FROM articles
       WHERE explainer_data IS NULL OR length(explainer_data) <= 20
          OR study_data IS NULL OR length(study_data) <= 20
       ORDER BY published_at DESC, created_at DESC LIMIT ?`
    )
      .bind(EXPLAINER_BACKFILL_PER_CRON)
      .all();

    for (const rawRow of legacyRows.results || []) {
      const legacyArticle = normalizeArticleRecord(rawRow);
      if (!legacyArticle) continue;
      const dual = await generateDualModeForArticle(legacyArticle, env, diag);
      if (!dual) continue;
      try {
        await env.DB.prepare("UPDATE articles SET explainer_data = ?, study_data = ? WHERE id = ?")
          .bind(JSON.stringify(dual.explainer), JSON.stringify(dual.study), legacyArticle.id)
          .run();
        storiesBackfilled += 1;
      } catch (err) {
        diag.insertErrors.push(`D1 dual backfill: ${String(err?.message || err).slice(0, 80)}`);
      }
    }
  }

  const uniqueSample = (arr) => [...new Set(arr)].slice(0, 3).join("; ");
  notes.push(`Carril IA=${addedAi}/${targetAi} (descartadas=${discardedAi}${discardReasonsAi.length ? `: ${uniqueSample(discardReasonsAi)}` : ""})`);
  notes.push(`Carril General=${addedGeneral}/${targetGeneral} (descartadas=${discardedGeneral}${discardReasonsGeneral.length ? `: ${uniqueSample(discardReasonsGeneral)}` : ""})`);
  if (diag.aiModelUsed) notes.push(`IA=${diag.aiModelUsed.split("/").pop()}`);
  if (storiesGenerated > 0 || storiesBackfilled > 0) {
    notes.push(`2D+Texto nuevas=${storiesGenerated} convertidas=${storiesBackfilled} audios=${audioPrecached}`);
  }
  if (fatalTracker.lastError) notes.push(`Gemini: ${fatalTracker.lastError}`);
  if (diag.aiErrors.length > 0 && addedCount === 0) notes.push(`Workers AI: ${uniqueSample(diag.aiErrors)}`);
  if (diag.storyErrors.length > 0 && storiesGenerated === 0 && storiesBackfilled === 0) {
    notes.push(`Modo dual: ${uniqueSample(diag.storyErrors)}`);
  }
  if (diag.parseRejects.length > 0 && addedCount === 0) notes.push(`Formato rechazado: ${uniqueSample(diag.parseRejects)}`);
  if (diag.insertErrors.length > 0) notes.push(`D1: ${uniqueSample(diag.insertErrors)}`);
  if (diag.fluxErrors.length > 0 && imagesGenerated === 0) notes.push(`Imágenes: ${uniqueSample(diag.fluxErrors)}`);
  if (duplicateIgnored > 0) notes.push(`duplicadas_D1=${duplicateIgnored}`);
  if (failedSources > 0) notes.push(`fuentes_caidas=${failedSources}/${selectedSources.length}`);

  const [pendingImgRow, pendingStoryRow] = await Promise.all([
    env.DB.prepare(`SELECT COUNT(*) AS cnt FROM articles WHERE image_status != 'ready'`).first(),
    env.DB.prepare(
      `SELECT COUNT(*) AS cnt FROM articles
       WHERE explainer_data IS NULL OR length(explainer_data) <= 20
          OR study_data IS NULL OR length(study_data) <= 20`
    ).first(),
  ]);
  const imagesPending = Number(pendingImgRow?.cnt || 0);
  const storiesPending = Number(pendingStoryRow?.cnt || 0);
  const finishedMs = Date.now();
  const finishedAt = new Date(finishedMs).toISOString();
  const durationSec = ((finishedMs - startedMs) / 1000).toFixed(1);

  let runStatus = "ok";
  if (addedCount > 0) {
    runStatus = diag.insertErrors.length > 0 ? "partial" : "ok";
  } else if (candidates.length > 0 && discardedAi + discardedGeneral >= candidates.length && !fatalTracker.lastError && diag.aiErrors.length === 0) {
    runStatus = "no_new";
    notes.push("Filtro estricto descartó todas las candidatas (sin relleno)");
  } else if (candidates.length > 0) {
    // Había candidatas nuevas pero no se insertó ninguna: JAMÁS marcar "ok"
    runStatus = "error";
    if (!fatalTracker.lastError && diag.aiErrors.length === 0 && diag.parseRejects.length === 0 && diag.insertErrors.length === 0) {
      notes.push(
        !env.GEMINI_API_KEY && !env.AI
          ? "Sin modelo IA configurado (ni GEMINI_API_KEY ni binding AI)"
          : "Ninguna candidata superó el resumen/inserción"
      );
    }
  } else if (failedSources > 0 && failedSources === selectedSources.length) {
    runStatus = "error";
    notes.push("Todas las fuentes RSS de esta tanda fallaron");
  } else if (imagesGenerated > 0 || storiesBackfilled > 0) {
    runStatus = "ok";
    notes.push("Sin artículos nuevos en estas 5 fuentes; se convirtieron piezas 2D/Texto o imágenes pendientes");
  } else {
    runStatus = "no_new";
    notes.push("Sin artículos nuevos en las 5 fuentes de esta tanda (ya estaban en D1)");
  }

  const details = `${notes.join(" | ")} · ${durationSec}s · fuentes=${selectedSources.length} candidatas=${candidates.length} · pendientes_dual=${storiesPending}`;

  await env.DB.prepare(
    `INSERT INTO pipeline_runs (
      trigger_source, scheduled_cron, started_at, finished_at, status,
      added_count, images_generated, images_pending, details
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  )
    .bind(
      triggerSource,
      scheduledCron || null,
      startedAt,
      finishedAt,
      runStatus,
      addedCount,
      imagesGenerated,
      imagesPending,
      details
    )
    .run();

  return {
    status: runStatus,
    trigger_source: triggerSource,
    scheduled_cron: scheduledCron || null,
    started_at: startedAt,
    finished_at: finishedAt,
    added_count: addedCount,
    images_generated: imagesGenerated,
    images_pending: imagesPending,
    stories_generated: storiesGenerated,
    stories_backfilled: storiesBackfilled,
    stories_pending: storiesPending,
    details,
  };
}

async function handleManualCronRun(request, env) {
  if (env.CRON_SECRET) {
    const authHeader = request.headers.get("Authorization") || "";
    const expected = `Bearer ${env.CRON_SECRET}`;
    if (!constantTimeEqual(authHeader, expected)) {
      return jsonResponse({ error: "unauthorized" }, 401);
    }
  }

  const url = new URL(request.url);
  const result = await executeScheduledPipeline(env, {
    triggerSource: "manual",
    scheduledCron: null,
    origin: url.origin,
  });
  return jsonResponse(result, 200);
}

async function handleExplainerBackfill(request, env) {
  if (env.CRON_SECRET) {
    const authHeader = request.headers.get("Authorization") || "";
    const expected = `Bearer ${env.CRON_SECRET}`;
    if (!constantTimeEqual(authHeader, expected)) {
      return jsonResponse({ error: "unauthorized" }, 401);
    }
  }

  if (!env.DB) {
    return jsonResponse({ error: "db_not_connected", pending_conversion: 0 }, 503);
  }
  if (!env.AI && !env.GEMINI_API_KEY) {
    return jsonResponse({ error: "ai_not_connected", pending_conversion: 0 }, 503);
  }

  const startedMs = Date.now();
  const url = new URL(request.url);
  await ensureDbInitialized(env, url.origin);

  const rawLimit = Number.parseInt(url.searchParams.get("limit") || "12", 10);
  const batchLimit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(25, rawLimit)) : 12;
  const modeParam = String(url.searchParams.get("mode") || "auto").trim().toLowerCase();
  const excludeSet = new Set(parseListParam(url.searchParams.get("exclude")));

  const fetchLimit = Math.min(40, batchLimit + excludeSet.size);
  const rowsRes = await env.DB.prepare(
    `SELECT * FROM articles
     WHERE explainer_data IS NULL OR length(explainer_data) <= 20
        OR study_data IS NULL OR length(study_data) <= 20
     ORDER BY published_at DESC, created_at DESC LIMIT ?`
  )
    .bind(fetchLimit)
    .all();

  const targets = (rowsRes.results || [])
    .filter((r) => r?.id && !excludeSet.has(r.id))
    .slice(0, batchLimit);

  let converted = 0;
  let convertedByLlm = 0;
  let convertedByTransform = 0;
  let failed = 0;
  const failedIds = [];
  const diag = { storyErrors: [], quotaExhausted: false };

  for (let i = 0; i < targets.length; i += 2) {
    const chunk = targets.slice(i, i + 2);
    await Promise.all(
      chunk.map(async (rawRow) => {
        const article = normalizeArticleRecord(rawRow);
        if (!article) {
          failed += 1;
          failedIds.push(rawRow.id);
          return;
        }
        let dual = null;
        if (modeParam === "transform" || diag.quotaExhausted) {
          dual = buildDeterministicDualMode(article);
          if (dual) convertedByTransform += 1;
        } else {
          dual = await generateDualModeForArticle(article, env, diag, "normal", {
            allowDeterministicFallback: true,
          });
          if (dual) {
            if (diag.quotaExhausted) convertedByTransform += 1;
            else convertedByLlm += 1;
          }
        }
        if (!dual) {
          failed += 1;
          failedIds.push(article.id);
          return;
        }
        try {
          await env.DB.prepare("UPDATE articles SET explainer_data = ?, study_data = ? WHERE id = ?")
            .bind(JSON.stringify(dual.explainer), JSON.stringify(dual.study), article.id)
            .run();
          converted += 1;
        } catch (err) {
          failed += 1;
          failedIds.push(article.id);
          diag.storyErrors.push(`D1 update: ${String(err?.message || err).slice(0, 70)}`);
        }
      })
    );
  }

  const totals = await env.DB.prepare(
    `SELECT
       COUNT(*) AS total_articles,
       SUM(CASE WHEN explainer_data IS NOT NULL AND length(explainer_data) > 20 THEN 1 ELSE 0 END) AS video_diagrams_ready,
       SUM(CASE WHEN study_data IS NOT NULL AND length(study_data) > 20 THEN 1 ELSE 0 END) AS text_flashcards_ready,
       SUM(CASE WHEN explainer_data IS NOT NULL AND length(explainer_data) > 20 AND study_data IS NOT NULL AND length(study_data) > 20 THEN 1 ELSE 0 END) AS both_modes_ready
     FROM articles`
  ).first();

  const totalArticles = Number(totals?.total_articles || 0);
  const bothReady = Number(totals?.both_modes_ready || 0);
  const durationSec = Math.round(((Date.now() - startedMs) / 1000) * 10) / 10;

  return jsonResponse({
    ok: true,
    converted,
    converted_by_llm: convertedByLlm,
    converted_by_transform: convertedByTransform,
    quota_exhausted: Boolean(diag.quotaExhausted),
    failed,
    failed_ids: failedIds,
    total_articles: totalArticles,
    video_diagrams_ready: Number(totals?.video_diagrams_ready || 0),
    text_flashcards_ready: Number(totals?.text_flashcards_ready || 0),
    both_modes_ready: bothReady,
    pending_conversion: Math.max(0, totalArticles - bothReady),
    duration_sec: durationSec,
    errors: [...new Set(diag.storyErrors)].slice(0, 3),
  });
}

async function handleStoriesBackfill(request, env) {
  if (env.CRON_SECRET) {
    const authHeader = request.headers.get("Authorization") || "";
    const expected = `Bearer ${env.CRON_SECRET}`;
    if (!constantTimeEqual(authHeader, expected)) {
      return jsonResponse({ error: "unauthorized" }, 401);
    }
  }

  if (!env.DB) {
    return jsonResponse({ error: "db_not_connected", stories_ready: 0, stories_pending: 0 }, 503);
  }
  if (!env.AI && !env.GEMINI_API_KEY) {
    return jsonResponse({ error: "ai_not_connected", stories_ready: 0, stories_pending: 0 }, 503);
  }

  const startedMs = Date.now();
  const url = new URL(request.url);
  await ensureDbInitialized(env, url.origin);

  const rawLimit = Number.parseInt(url.searchParams.get("limit") || "8", 10);
  const batchLimit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(10, rawLimit)) : 8;
  const excludeSet = new Set(parseListParam(url.searchParams.get("exclude")));

  // Traer un margen pequeño extra para saltar IDs excluidos si alguno falló en un lote previo
  const fetchLimit = Math.min(30, batchLimit + excludeSet.size);
  const rowsRes = await env.DB.prepare(
    `SELECT * FROM articles
     WHERE story_data IS NULL OR length(story_data) <= 20
     ORDER BY published_at DESC, created_at DESC LIMIT ?`
  )
    .bind(fetchLimit)
    .all();

  const targets = (rowsRes.results || [])
    .filter((r) => r?.id && !excludeSet.has(r.id))
    .slice(0, batchLimit);

  let converted = 0;
  let failed = 0;
  const failedIds = [];
  const diag = { storyErrors: [] };

  // Procesar de 2 en 2 en paralelo para terminar 8 historias en ~6-10s respetando límites Free
  for (let i = 0; i < targets.length; i += 2) {
    const chunk = targets.slice(i, i + 2);
    await Promise.all(
      chunk.map(async (rawRow) => {
        const article = normalizeArticleRecord(rawRow);
        if (!article) {
          failed += 1;
          failedIds.push(rawRow.id);
          return;
        }
        const story = await generateActedStoryForArticle(article, env, diag);
        if (!story) {
          failed += 1;
          failedIds.push(article.id);
          return;
        }
        try {
          await env.DB.prepare("UPDATE articles SET story_data = ? WHERE id = ?")
            .bind(JSON.stringify(story), article.id)
            .run();
          converted += 1;
        } catch (err) {
          failed += 1;
          failedIds.push(article.id);
          diag.storyErrors.push(`D1 update: ${String(err?.message || err).slice(0, 70)}`);
        }
      })
    );
  }

  const totals = await env.DB.prepare(
    `SELECT
       COUNT(*) AS total_articles,
       SUM(CASE WHEN story_data IS NOT NULL AND length(story_data) > 20 THEN 1 ELSE 0 END) AS stories_ready,
       SUM(CASE WHEN story_data IS NULL OR length(story_data) <= 20 THEN 1 ELSE 0 END) AS stories_pending
     FROM articles`
  ).first();

  const durationSec = Math.round(((Date.now() - startedMs) / 1000) * 10) / 10;

  return jsonResponse({
    ok: true,
    converted,
    failed,
    failed_ids: failedIds,
    total_articles: Number(totals?.total_articles || 0),
    stories_ready: Number(totals?.stories_ready || 0),
    stories_pending: Number(totals?.stories_pending || 0),
    duration_sec: durationSec,
    errors: [...new Set(diag.storyErrors)].slice(0, 3),
  });
}

// ---------------------------------------------------------------------------
// Audio TTS natural MP3 (`GET /api/audio/:articleId/:shotId` vía Deepgram Aura-2 ES)
// ---------------------------------------------------------------------------

async function aiBinaryToUint8Array(result) {
  if (!result) return null;
  if (result instanceof Uint8Array) return result;
  if (result instanceof ArrayBuffer) return new Uint8Array(result);
  if (typeof result.arrayBuffer === "function") {
    return new Uint8Array(await result.arrayBuffer());
  }
  if (typeof result.getReader === "function") {
    return new Uint8Array(await new Response(result).arrayBuffer());
  }
  if (typeof result === "object" && typeof result.audio === "string") {
    return decodeBase64ToBytes(result.audio);
  }
  return null;
}

async function handleGetStoryAudio(request, env, ctx, rawArticleId, rawShotId) {
  const articleId = decodeURIComponent(rawArticleId || "").trim();
  const shotId = decodeURIComponent(rawShotId || "").trim();
  if (
    !articleId ||
    articleId.length > 120 ||
    !/^[a-zA-Z0-9._-]+$/.test(articleId) ||
    !shotId ||
    shotId.length > 40 ||
    !/^[a-zA-Z0-9._-]+$/.test(shotId)
  ) {
    return jsonResponse({ error: "invalid_audio_id" }, 400);
  }

  const url = new URL(request.url);
  const rawVer = (url.searchParams.get("v") || "v5").trim();
  const audioVersion = /^[a-zA-Z0-9._-]{1,12}$/.test(rawVer) ? rawVer : "v5";
  const cache = caches.default;
  const cacheReq = new Request(
    `${url.origin}/api/audio/${encodeURIComponent(articleId)}/${encodeURIComponent(shotId)}?v=${encodeURIComponent(audioVersion)}`,
    { method: "GET" }
  );

  const buildAudioResponse = (bytes, contentType, sourceTag) => {
    const total = bytes.byteLength;
    const rangeHeader = request.headers.get("Range") || request.headers.get("range");
    const baseHeaders = {
      "Content-Type": contentType || "audio/wav",
      "Cache-Control": "public, max-age=31536000, immutable",
      "Accept-Ranges": "bytes",
      "X-Content-Type-Options": "nosniff",
      "X-Swipe-Audio-Source": sourceTag,
    };
    if (rangeHeader) {
      const m = rangeHeader.match(/bytes=(\d+)-(\d*)/i);
      if (m) {
        const start = Math.min(total - 1, Math.max(0, Number.parseInt(m[1], 10)));
        const end = m[2] ? Math.min(total - 1, Number.parseInt(m[2], 10)) : total - 1;
        if (start <= end) {
          const slice = bytes.slice(start, end + 1);
          return new Response(slice, {
            status: 206,
            headers: {
              ...baseHeaders,
              "Content-Range": `bytes ${start}-${end}/${total}`,
              "Content-Length": String(slice.byteLength),
            },
          });
        }
      }
    }
    return new Response(bytes, {
      status: 200,
      headers: {
        ...baseHeaders,
        "Content-Length": String(total),
      },
    });
  };

  // 1) Edge CDN Cache (solo para peticiones completas o extrayendo bytes para Range)
  const cached = await cache.match(cacheReq);
  if (cached) {
    const rangeHeader = request.headers.get("Range") || request.headers.get("range");
    if (!rangeHeader) return cached;
    const cachedBytes = new Uint8Array(await cached.arrayBuffer());
    return buildAudioResponse(
      cachedBytes,
      cached.headers.get("Content-Type") || "audio/wav",
      cached.headers.get("X-Swipe-Audio-Source") || "edge"
    );
  }

  const cacheKey = `${articleId}:${shotId}:${audioVersion}`;

  // 2) Cloudflare D1 (`story_audio`)
  if (env.DB) {
    try {
      await ensureDbInitialized(env, url.origin);
      const audioRow = await env.DB.prepare(
        "SELECT content_type, data FROM story_audio WHERE cache_key = ?"
      )
        .bind(cacheKey)
        .first();
      if (audioRow?.data) {
        const bytes =
          audioRow.data instanceof Uint8Array
            ? audioRow.data
            : new Uint8Array(Array.isArray(audioRow.data) ? audioRow.data : audioRow.data);
        const fullResp = new Response(bytes, {
          status: 200,
          headers: {
            "Content-Type": audioRow.content_type || "audio/wav",
            "Cache-Control": "public, max-age=31536000, immutable",
            "Accept-Ranges": "bytes",
            "Content-Length": String(bytes.byteLength),
            "X-Content-Type-Options": "nosniff",
            "X-Swipe-Audio-Source": "d1",
          },
        });
        ctx.waitUntil(cache.put(cacheReq, fullResp.clone()));
        return buildAudioResponse(bytes, audioRow.content_type || "audio/wav", "d1");
      }
    } catch {
      // Continuar hacia generación con TTS expresivo
    }
  }

  // 3) Localizar la escena `shotId` en `explainer_data.scenes` (prioridad 2D) o `story_data.shots` (legado)
  let explainerObj = null;
  let storyObj = null;
  if (env.DB) {
    try {
      const row = await env.DB.prepare("SELECT explainer_data, story_data FROM articles WHERE id = ?")
        .bind(articleId)
        .first();
      explainerObj = safeJsonParse(row?.explainer_data, null);
      storyObj = safeJsonParse(row?.story_data, null);
    } catch {
      explainerObj = null;
      storyObj = null;
    }
  }
  if (!explainerObj && !storyObj && env.ASSETS) {
    for (const blkPath of ["/data/blocks/block-0001.json", "/data/blocks/block-0002.json", "/data/blocks/block-0003.json"]) {
      const blk = await fetchAssetJson(env, url.origin, blkPath);
      const hit = (blk?.items || []).find((it) => it?.id === articleId);
      if (hit?.explainer || hit?.story) {
        explainerObj = hit.explainer || null;
        storyObj = hit.story || null;
        break;
      }
    }
  }

  let dialogue = "";
  let voiceStyle = "warm, natural, engaging conversational Spanish explainer";
  let speakerKey = "cora";

  const expScenes = Array.isArray(explainerObj?.scenes) ? explainerObj.scenes : [];
  const expScene = expScenes.find((s) => s && s.id === shotId);
  if (expScene && String(expScene.voice_text || "").trim()) {
    dialogue = String(expScene.voice_text).trim();
  } else {
    const shots = Array.isArray(storyObj?.shots) ? storyObj.shots : [];
    const shot = shots.find((s) => s && s.id === shotId);
    dialogue = String(shot?.dialogue || "").trim();
    if (shot?.voice_style) voiceStyle = shot.voice_style;
    if (shot?.speaker) speakerKey = String(shot.speaker).trim().toLowerCase();
  }

  if (!dialogue || (!env.AI && !env.GEMINI_API_KEY && !env.ELEVENLABS_API_KEY)) {
    return jsonResponse({ error: "audio_unavailable", article_id: articleId, shot_id: shotId, retry: true }, 503);
  }

  const diagErrors = [];
  try {
    const generated = await synthesizeVoiceForScene(env, dialogue, voiceStyle, speakerKey, diagErrors);
    if (!generated || !generated.bytes || generated.bytes.length < 128) {
      return jsonResponse(
        {
          error: "audio_generation_empty",
          retry: true,
          provider_errors: diagErrors.slice(0, 4),
        },
        503
      );
    }

    if (env.DB) {
      const nowIso = new Date().toISOString();
      ctx.waitUntil(
        env.DB.prepare(
          `INSERT OR REPLACE INTO story_audio (
            cache_key, article_id, shot_id, speaker, content_type, data, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?)`
        )
          .bind(cacheKey, articleId, shotId, speakerKey, generated.contentType, generated.bytes, nowIso)
          .run()
      );
    }

    const fullResp = new Response(generated.bytes, {
      status: 200,
      headers: {
        "Content-Type": generated.contentType || "audio/wav",
        "Cache-Control": "public, max-age=31536000, immutable",
        "Accept-Ranges": "bytes",
        "Content-Length": String(generated.bytes.byteLength),
        "X-Content-Type-Options": "nosniff",
        "X-Swipe-Audio-Source": generated.sourceTag,
      },
    });
    ctx.waitUntil(cache.put(cacheReq, fullResp.clone()));
    return buildAudioResponse(generated.bytes, generated.contentType, generated.sourceTag);
  } catch (err) {
    return jsonResponse(
      {
        error: "audio_generation_failed",
        retry: true,
        provider_errors: [...diagErrors, sanitizeDiagMsg(err?.message || err)].slice(0, 4),
      },
      503
    );
  }
}

// ---------------------------------------------------------------------------
// Cabeceras de seguridad y caché PWA para activos estáticos (`env.ASSETS`)
// ---------------------------------------------------------------------------

function applyStaticHeaders(response, pathname) {
  const headers = new Headers(response.headers);
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("X-Frame-Options", "DENY");
  headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
  headers.set("Permissions-Policy", "camera=(), microphone=(), geolocation=(), payment=()");

  if (pathname === "/sw.js" || pathname === "/service-worker.js") {
    headers.set("Cache-Control", "no-cache, no-store, must-revalidate");
    headers.set("Service-Worker-Allowed", "/");
  } else if (pathname === "/manifest.webmanifest" || pathname === "/manifest.json") {
    headers.set("Content-Type", "application/manifest+json; charset=utf-8");
    headers.set("Cache-Control", "no-cache, must-revalidate");
  } else if (pathname.startsWith("/data/") && pathname.endsWith(".json")) {
    headers.set("Cache-Control", "public, max-age=300, stale-while-revalidate=600");
  } else if (pathname.startsWith("/assets/")) {
    headers.set("Cache-Control", "public, max-age=31536000, immutable");
  } else if (pathname === "/" || pathname.endsWith(".html") || pathname.startsWith("/css/") || pathname.startsWith("/js/")) {
    headers.set("Cache-Control", "no-cache, must-revalidate");
  }

  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

// ---------------------------------------------------------------------------
// Entrypoints de Cloudflare Worker (`fetch` + `scheduled`)
// ---------------------------------------------------------------------------

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const { pathname } = url;

    try {
      if (pathname === "/api/feed" && request.method === "GET") {
        return await handleGetFeed(request, env);
      }

      if (pathname.startsWith("/api/image/") && request.method === "GET") {
        const rawId = pathname.slice("/api/image/".length);
        return await handleGetImage(request, env, ctx, rawId);
      }

      if (pathname.startsWith("/api/audio/") && request.method === "GET") {
        const segments = pathname.slice("/api/audio/".length).split("/").filter(Boolean);
        if (segments.length === 2) {
          return await handleGetStoryAudio(request, env, ctx, segments[0], segments[1]);
        }
        return jsonResponse({ error: "invalid_audio_path" }, 400);
      }

      if (pathname === "/api/status" && request.method === "GET") {
        return await handleGetStatus(request, env);
      }

      if (pathname === "/api/cron/run" && request.method === "POST") {
        return await handleManualCronRun(request, env);
      }

      if (pathname === "/api/stories/backfill" && request.method === "POST") {
        return await handleStoriesBackfill(request, env);
      }

      if (pathname === "/api/explainer/backfill" && request.method === "POST") {
        return await handleExplainerBackfill(request, env);
      }

      if (pathname.startsWith("/api/")) {
        return jsonResponse({ error: "not_found" }, 404);
      }

      if (env.ASSETS) {
        const assetResponse = await env.ASSETS.fetch(request);
        return applyStaticHeaders(assetResponse, pathname);
      }

      return jsonResponse({ error: "assets_binding_missing" }, 500);
    } catch (err) {
      return jsonResponse(
        {
          error: "internal_error",
          message: String(err?.message || "Error inesperado en Swipe Worker").slice(0, 180),
        },
        500
      );
    }
  },

  async scheduled(event, env, ctx) {
    const origin = env.PUBLIC_SITE_URL || "https://swipe.workers.dev";
    ctx.waitUntil(
      executeScheduledPipeline(env, {
        triggerSource: "cron",
        scheduledCron: event.cron || null,
        origin,
      })
    );
  },
};
