/**
 * Swipe v3 — Cloudflare Worker (ES Module puro, 0 dependencias npm)
 *
 * Funciona tanto CON Cloudflare D1 (`env.DB`) como en modo degradado elegante
 * sin `env.DB` (leyendo `data/index.json` + `data/blocks/*.json` desde `env.ASSETS`).
 *
 * Endpoints:
 *   GET  /api/feed                    — Paginación real por cursor con algoritmo de 17 temas
 *   GET  /api/image/:id               — Imagen editorial IA única (Edge cache -> D1 -> Assets -> Flux)
 *   GET  /api/audio/:articleId/:shotId — Audio TTS natural MP3 (Deepgram Aura-2 ES + D1 + Edge cache)
 *   GET  /api/status                  — Auditoría real (D1, Workers AI, imágenes, historial de crons)
 *   POST /api/cron/run                — Disparo manual seguro (opcional `Authorization: Bearer CRON_SECRET`)
 *   *                                 — Frontend estático vía `env.ASSETS` con cabeceras PWA y seguridad
 */

import { CHAT_INIT_STATEMENTS, escMailHtml, getEmailProviderInfo, getRecommendationEmailInfo, handleChatRequest, handleRecommendationsRequest, redactGeminiKeys, requireAuth, resolveEffectiveGeminiKey, sendOwnerEmailViaResend } from "./chat.js";
import { COMMENTS_INIT_STATEMENTS, handleAiAudioRequest, handleCommentsRequest, handleMediaRequest } from "./comments.js";
import { COMMUNITY_INIT_STATEMENTS, handleCommunityRequest } from "./community.js";
import { SOCIAL_INIT_STATEMENTS, handleSocialRequest } from "./social.js";
import {
  SYNC_INIT_STATEMENTS,
  buildCanonicalScript,
  extractRealWordTimingsFromWav,
  formatAlignmentRow,
  readAudioAlignment,
  readVoiceAudioAlignment,
  saveAudioAlignment,
  saveVoiceAudioAlignment,
} from "./audioSync.js";

const FLUX_MODEL = "@cf/black-forest-labs/flux-1-schnell";
const TTS_MODEL = "@cf/deepgram/aura-2-es";
const GEMINI_TTS_MODEL = "gemini-3.8-flash-lite-tts";
const GEMINI_INTERACTIONS_URL = "https://generativelanguage.googleapis.com/v1beta/interactions";
const GEMINI_VOICES_URL = "https://generativelanguage.googleapis.com/v1beta/voices";
const AUDIO_VERSION_CURRENT = "v8-es";
const PREVIEW_VERSION_CURRENT = "v2-es";
const VOICE_LANGUAGE_CODE = "es-ES";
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
const VOICE_CATALOG = [
  { id: "Kore", gender: "F", tone: "Firme", lang: "es-ES", label: "Kore · F · Firme (es-ES)", style: "clear, articulate, confident delivery with smooth pacing and zero hesitations", aura2: "celeste" },
  { id: "Puck", gender: "M", tone: "Enérgica", lang: "es-ES", label: "Puck · M · Enérgica (es-ES)", style: "energetic, upbeat, crisp delivery speaking smoothly and directly", aura2: "nestor" },
  { id: "Aoede", gender: "F", tone: "Cercana", lang: "es-ES", label: "Aoede · F · Cercana (es-ES)", style: "warm, friendly, natural conversational delivery speaking fluently and clearly", aura2: "diana" },
  { id: "Charon", gender: "M", tone: "Seria", lang: "es-ES", label: "Charon · M · Seria (es-ES)", style: "informative, grounded, serious documentary delivery with steady fluent pacing", aura2: "javier" },
  { id: "Sulafat", gender: "F", tone: "Tranquila", lang: "es-ES", label: "Sulafat · F · Tranquila (es-ES)", style: "calm, warm, smooth delivery with clean natural pacing", aura2: "estrella" },
  { id: "Fenrir", gender: "M", tone: "Dinámica", lang: "es-ES", label: "Fenrir · M · Dinámica (es-ES)", style: "dynamic, enthusiastic, clear explainer delivery with crisp pacing", aura2: "alvaro" },
];
const VOICE_PREVIEW_PHRASES = {
  Kore: [
    "Hola, soy Kore. Así sonaré contándote las novedades de hoy en español de España.",
    "¿Qué tal? Soy Kore. Te resumo tecnología, ciencia y actualidad en pocos segundos.",
    "Soy Kore, tu voz en Swipe. Datos concretos, al grano y sin relleno.",
  ],
  Puck: [
    "Hola, soy Puck. Así sonaré contándote las novedades de hoy en español de España.",
    "¿Qué tal? Soy Puck. Te traigo lo más útil de inteligencia artificial y tecnología, rápido y claro.",
    "Soy Puck, tu voz en Swipe. Vamos directos a lo importante de cada noticia.",
  ],
  Aoede: [
    "Hola, soy Aoede. Así sonaré contándote las novedades de hoy en español de España.",
    "¿Qué tal? Soy Aoede. Te explico ciencia, política y curiosidades de forma clara y cercana.",
    "Soy Aoede, tu voz en Swipe. Noticias verificadas y explicadas para entenderlas a la primera.",
  ],
  Charon: [
    "Hola, soy Charon. Así sonaré contándote las novedades de hoy en español de España.",
    "¿Qué tal? Soy Charon. Analizamos cada avance de ciencia e inteligencia artificial con rigor y claridad.",
    "Soy Charon, tu voz en Swipe. Información verificada, datos reales y conclusiones útiles.",
  ],
  Sulafat: [
    "Hola, soy Sulafat. Así sonaré contándote las novedades de hoy en español de España.",
    "¿Qué tal? Soy Sulafat. Te cuento las claves del día con calma, claridad y sin distracciones.",
    "Soy Sulafat, tu voz en Swipe. Aprende algo útil cada día en menos de medio minuto.",
  ],
  Fenrir: [
    "Hola, soy Fenrir. Así sonaré contándote las novedades de hoy en español de España.",
    "¿Qué tal? Soy Fenrir. Desglosamos los cambios más importantes en tecnología, ciencia y política.",
    "Soy Fenrir, tu voz en Swipe. Cifras claras, fuentes fiables y pasos concretos para hoy.",
  ],
};
const VOICE_CATALOG_MAP = Object.fromEntries(VOICE_CATALOG.map((v) => [v.id, v]));
const SHOWCASE_VOICE_PINS = {
  "ia-gemini-helium-antigravity": "Puck",
  "actualizacion-de-swipe-1-6-4-mejoras-en-la-exper-23f475c5": "Kore",
  "hubble-ayuda-a-descifrar-el-interior-de-haumea-fe800b1f": "Sulafat",
  "dunesday-avengers-doomsday-dune-3-taquilla": "Fenrir",
  "las-estrellas-bailan-y-cantan-con-gaia-c2190fce": "Aoede",
  "villeneuve-dune-3-sin-ia-generativa": "Charon",
  "github-disena-un-agente-de-datos-que-aprende-ent-a4b0cfc6": "Aoede",
  "ciencia-tardigrados-supervivencia-marte": "Sulafat",
  "historia-piedra-rosetta-jeroglificos": "Charon",
  "britannica-piedra-rosetta-decreto-egipcio": "Kore",
  "control-agente-de-microduck-en-isaac-sim-y-nvidi-52890464": "Fenrir",
  "economia-interes-compuesto-crecimiento-exponencial": "Puck",
  "lfm3-se-ejecuta-hasta-4-5-veces-mas-rapido-en-la-67626c11": "Aoede",
  "politica-espana-presupuestos-prorrogados": "Kore",
  "politica-internacional-defensa-ue-otan": "Charon",
  "politica-economia-aranceles-comercio-global": "Puck",
  "politica-elecciones-ley-dhondt-circunscripciones": "Sulafat",
  "politica-instituciones-independencia-judicial-ue": "Aoede",
  "politica-factcheck-desinformacion-ia-electoral": "Fenrir",
  "politica-curiosidad-filibusterismo-parlamento": "Sulafat",
  "cumple-tus-propositos-de-2027-con-google-search-2962f1a0": "Puck",
  "ia-curiosidad-ventana-contexto-atencion": "Aoede",
  "servicio-desagregado-para-modelos-moe-glm-5-3-fl-19e5bf25": "Fenrir",
  "abascal-confirma-el-apoyo-a-feijoo-en-cualquier--c3a41e77": "Charon",
};
const STORY_CATEGORY_SCENE = {
  ia: "oficina-tech",
  productividad: "oficina-tech",
  economia: "ciudad",
  politica: "ciudad",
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
  "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
  "@cf/meta/llama-3.1-8b-instruct-fast",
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
  "escala-visual",
  "anillo-progreso",
  "capas-corte",
  "antes-despues-visual",
  "pilas-monedas",
  "rejilla-puntos",
  "medidor",
  "escena-imagen",
  "cierre",
]);
const EXPLAINER_BACKFILL_PER_CRON = 8;
const GEMINI_API_BASE = "https://generativelanguage.googleapis.com/v1beta/models";
const GEMINI_FALLBACK_MODELS = [
  "gemini-3.5-flash-lite",
  "gemini-3.6-flash",
  "gemini-3.8-flash",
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
  politica: "Política",
};

const POLITICS_TYPE_LABELS = {
  espana: "España",
  internacional: "Internacional",
  economia_politica: "Economía política",
  elecciones: "Elecciones",
  instituciones: "Instituciones",
  fact_check: "Fact-check",
};
const VALID_POLITICS_TYPES = new Set(Object.keys(POLITICS_TYPE_LABELS));
const POLITICS_BIAS_LABELS = {
  izquierda: "Izquierda / Centro-izquierda",
  centro: "Centro",
  derecha: "Derecha / Centro-derecha",
  fact_check: "Verificación independiente",
  agregador: "Agregador de sesgos",
};
const VALID_POLITICS_BIASES = new Set(Object.keys(POLITICS_BIAS_LABELS));
const VALID_FACT_CHECK_STATUSES = new Set(["Verificado", "En contexto", "Disputado"]);
const GROUND_NEWS_URL = "https://ground.news/";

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
  politica: 65,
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
    content_type TEXT NOT NULL DEFAULT 'noticia',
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
    politics_data TEXT,
    politics_type_fast TEXT NOT NULL DEFAULT '',
    voice_name TEXT,
    is_breakthrough INTEGER NOT NULL DEFAULT 0,
    importance_score INTEGER NOT NULL DEFAULT 50,
    importance_tier TEXT NOT NULL DEFAULT 'normal',
    importance_reason TEXT NOT NULL DEFAULT '',
    has_explainer INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_articles_published_at ON articles (published_at DESC, created_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_articles_category ON articles (category, published_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_articles_image_status ON articles (image_status, published_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_articles_title_hash ON articles (title_hash)`,
  `CREATE TABLE IF NOT EXISTS article_level_variants (
    article_id TEXT NOT NULL,
    level TEXT NOT NULL,
    explainer_data TEXT NOT NULL,
    study_data TEXT NOT NULL,
    script_hash TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (article_id, level)
  )`,
  `CREATE TABLE IF NOT EXISTS audio_level_queue (
    article_id TEXT NOT NULL,
    level TEXT NOT NULL,
    voice_name TEXT NOT NULL DEFAULT '',
    priority INTEGER NOT NULL DEFAULT 10,
    created_at TEXT NOT NULL,
    PRIMARY KEY (article_id, level)
  )`,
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
    provider TEXT DEFAULT '',
    content_type TEXT NOT NULL,
    data BLOB NOT NULL,
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_story_audio_article ON story_audio (article_id)`,
  `CREATE TABLE IF NOT EXISTS audio_voice_alignments (
    article_id TEXT NOT NULL,
    voice_name TEXT NOT NULL,
    audio_version TEXT NOT NULL DEFAULT 'v8-es',
    script_hash TEXT NOT NULL,
    duration_sec REAL NOT NULL,
    aligner TEXT NOT NULL,
    match_ratio REAL NOT NULL DEFAULT 1,
    scenes_json TEXT NOT NULL,
    words_json TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (article_id, voice_name, audio_version)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_audio_voice_alignments_article ON audio_voice_alignments (article_id, audio_version)`,
  `CREATE TABLE IF NOT EXISTS voice_library_cache (
    cache_key TEXT PRIMARY KEY,
    payload_json TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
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
  `CREATE TABLE IF NOT EXISTS robot_daily_emails (
    spain_day TEXT PRIMARY KEY,
    sent_at TEXT NOT NULL,
    email_id TEXT,
    status TEXT NOT NULL,
    summary TEXT
  )`,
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
  `CREATE TABLE IF NOT EXISTS site_analytics_visitors (
    spain_day TEXT NOT NULL,
    visitor_hash TEXT NOT NULL,
    country TEXT NOT NULL DEFAULT 'XX',
    visits_count INTEGER NOT NULL DEFAULT 1,
    first_seen_at TEXT NOT NULL,
    last_seen_at TEXT NOT NULL,
    PRIMARY KEY (spain_day, visitor_hash)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_site_analytics_day_country ON site_analytics_visitors(spain_day, country)`,
];

let dbBootstrapped = false;
let assetsArchiveCache = { loadedAt: 0, items: [], latestDate: "" };

// ---------------------------------------------------------------------------
// Utilidades generales, normalización y horario España
// ---------------------------------------------------------------------------

const SPACE_SCIENCE_CUE_RE = /\b(nasa|esa\.int|agencia espacial europea|hubble|james webb|gaia|exoplaneta|exoplanet|galaxia|galaxy|estrella|estrellas|star\b|stars\b|planeta|planet|marte|mars|luna\b|moon\b|asteroide|asteroid|cometa|comet|telescopio|telescope|astronom|astrof[ií]s|astrophys|nebulosa|nebula|supernova|agujero negro|black hole|cielo austral|sistema solar|solar system|v[ií]a l[aá]ctea|milky way|[oó]rbita|orbit|cohete|rocket|estaci[oó]n espacial|iss\b|sonda espacial|spacecraft|space mission|misi[oó]n espacial|cosmolog|cosmos)\b/i;
const STRONG_AI_TECH_RE = /\b(gemini|gpt-?[456]|claude|llama\s*\d|llm\b|inteligencia artificial|artificial intelligence|machine learning|aprendizaje autom[aá]tico|modelo de ia|ia generativa|deep learning|red neuronal|neural net|openai|anthropic|deepmind|antigravity|hugging\s*face|copilot|chip\b|gpu\b|tpu\b|ciberseguridad|cyberattack|ransomware|zero[- ]?day|cve-\d{4}-\d+)\b/i;
const HEALTH_SCIENCE_CUE_RE = /\b(salud|dieta|diabetes|meditaci[oó]n|inflamaci[oó]n|selenio|c[aá]ncer|enfermedad|vacuna|virus|cl[ií]nic[oa]|hospital|m[eé]dic[oa]|cerebro|cerebral|dormir|sue[nñ]o|nutrici[oó]n|coraz[oó]n|card[ií]ac|inmune|inmunitari|terapia|f[aá]rmaco|paciente|colesterol|alzheimer|depresi[oó]n|ansiedad|obesidad|longevidad|envejecimiento|biomedic|health|diet|diabetes|meditation|inflammation|selenium|cancer|disease|vaccine|clinical|medical|brain|sleep|nutrition|heart|cardiac|immune|therapy|drug|patient|cholesterol|depression|anxiety|obesity|longevity|aging|blood pressure)\b/i;
const COMPETITIVE_SPORT_CUE_RE = /\b(f[uú]tbol|football|soccer|premier league|la liga|champions league|nba|nfl|mlb|nhl|ufc|tenis|tennis|atp\b|wta\b|f[oó]rmula 1|formula 1|f1\b|motogp|ol[ií]mpic|olympic|partido|match\b|goles|goals|equipo|team\b|entrenador|coach\b|torneo|tournament|liga\b|campeonato|championship|sextete|psg|real madrid|barcelona|everton|arsenal|liverpool|chelsea|manchester|afc\b|nfc\b|playoff|baloncesto|basketball|atletismo|marat[oó]n|ciclismo|cycling|boxeo|boxing|golf|rugby|mundial de)\b/i;

function refineArticleCategory(rawCategory, title = "", excerpt = "", sourceName = "") {
  const cat = normalizeCategory(rawCategory);
  const text = `${title} ${excerpt}`.trim();
  const srcLower = String(sourceName || "").toLowerCase();

  // Salud nunca debe caer en Deporte (ej. ScienceDaily Fitness & Sports trae dieta/meditación/inflamación)
  if (cat === "deporte") {
    const hasHealth = HEALTH_SCIENCE_CUE_RE.test(text);
    const hasSport = COMPETITIVE_SPORT_CUE_RE.test(text);
    if (hasHealth && !hasSport) return "salud";
    if (srcLower.includes("sciencedaily") && hasHealth && !/\b(f[uú]tbol|football|match|league|nba|nfl|athlete|running|marathon|training|entrenamiento|muscul|creatin)\b/i.test(text)) {
      return "salud";
    }
  }

  // Ciencia espacial nunca debe caer en IA (salvo noticia explícita de modelo IA/chip)
  if (cat === "ia") {
    const hasSpace = SPACE_SCIENCE_CUE_RE.test(text);
    const hasStrongAi = STRONG_AI_TECH_RE.test(text);
    if (hasSpace && !hasStrongAi) return "ciencia";
  }

  return cat;
}

function normalizeCategory(raw) {
  const slug = String(raw || "ia").trim().toLowerCase();
  const mapped = LEGACY_CATEGORY_MAP[slug] || slug;
  return CATEGORY_LABELS[mapped] ? mapped : "ia";
}

function parsePoliticsTypeSlug(raw) {
  let slug = String(raw || "").trim().toLowerCase().replace(/[-\s]+/g, "_");
  const aliases = {
    "españa": "espana",
    economia: "economia_politica",
    factcheck: "fact_check",
    verificacion: "fact_check",
  };
  if (aliases[slug]) slug = aliases[slug];
  return VALID_POLITICS_TYPES.has(slug) ? slug : "";
}

function normalizePoliticsType(raw, fallback = "espana") {
  const parsed = parsePoliticsTypeSlug(raw);
  if (parsed) return parsed;
  const fb = String(fallback || "espana").trim().toLowerCase();
  return VALID_POLITICS_TYPES.has(fb) ? fb : "espana";
}

function inferPoliticsType(text = "", sourceType = "", sourceBias = "") {
  if (sourceBias === "fact_check") return "fact_check";
  if (sourceType && VALID_POLITICS_TYPES.has(sourceType)) return sourceType;
  const norm = normalizeText(text);
  if (/(bulo|desinformacion|fact check|verificado|deepfake|maldita|newtral)/.test(norm)) return "fact_check";
  if (/(eleccion|comicios|urnas|escanos|dhondt|encuesta|voto)/.test(norm)) return "elecciones";
  if (/(arancel|presupuesto|impuesto|pib|inflacion|deficit|fiscal)/.test(norm)) return "economia_politica";
  if (/(tribunal|constitucional|cgpj|parlamento|senado|estado de derecho|jueces)/.test(norm)) return "instituciones";
  if (/(otan|bruselas|onu|geopolitica|\bue\b|washington|china|rusia|europa)/.test(norm)) return "internacional";
  return "espana";
}

function sanitizePoliticsMetadata(rawPolitics, { sourceName = "Fuente verificada", sourceUrl = "", sourceBias = "", fallbackType = "espana", headline = "" } = {}) {
  const obj = rawPolitics && typeof rawPolitics === "object" ? rawPolitics : {};
  const pType = normalizePoliticsType(
    obj.type || obj.politics_type,
    inferPoliticsType(headline, fallbackType, sourceBias)
  );
  const typeLabel = POLITICS_TYPE_LABELS[pType];
  const gnUrl = normalizeUrl(obj.ground_news_url || "") || GROUND_NEWS_URL;

  const rawDist = obj.bias_distribution && typeof obj.bias_distribution === "object" ? obj.bias_distribution : {};
  let left = Number.isFinite(Number(rawDist.left)) ? Math.max(0, Math.min(100, Math.round(Number(rawDist.left)))) : 35;
  let center = Number.isFinite(Number(rawDist.center)) ? Math.max(0, Math.min(100, Math.round(Number(rawDist.center)))) : 30;
  let right = Number.isFinite(Number(rawDist.right)) ? Math.max(0, Math.min(100, Math.round(Number(rawDist.right)))) : 35;
  const distSum = left + center + right;
  if (distSum <= 0) {
    left = 35;
    center = 30;
    right = 35;
  } else if (distSum !== 100) {
    left = Math.round((left / distSum) * 100);
    center = Math.round((center / distSum) * 100);
    right = Math.max(0, 100 - left - center);
  }

  const sideDefaults = {
    izquierda: ["Enfoque izquierda", POLITICS_BIAS_LABELS.izquierda],
    centro: ["Enfoque centro", POLITICS_BIAS_LABELS.centro],
    derecha: ["Enfoque derecha", POLITICS_BIAS_LABELS.derecha],
  };
  const safeSrcUrl = normalizeUrl(sourceUrl) || gnUrl;
  const perspectives = [];
  const seenSides = new Set();
  if (Array.isArray(obj.perspectives)) {
    for (const p of obj.perspectives) {
      if (!p || typeof p !== "object") continue;
      const side = String(p.side || "").trim().toLowerCase();
      if (!sideDefaults[side] || seenSides.has(side)) continue;
      const framing = String(p.framing || "").trim().slice(0, 260);
      if (!framing) continue;
      const [defSideLabel, defBiasLabel] = sideDefaults[side];
      perspectives.push({
        side,
        side_label: String(p.side_label || defSideLabel).trim().slice(0, 40),
        outlet: String(p.outlet || sourceName || "Medios contrastados").trim().slice(0, 80),
        bias_label: String(p.bias_label || defBiasLabel).trim().slice(0, 48),
        framing,
        url: normalizeUrl(p.url || "") || safeSrcUrl,
      });
      seenSides.add(side);
    }
  }
  const shortHead = String(headline || "esta noticia").slice(0, 90);
  if (!seenSides.has("izquierda")) {
    perspectives.push({
      side: "izquierda",
      side_label: "Enfoque izquierda",
      outlet: sourceBias === "izquierda" ? sourceName : "Cobertura centro-izquierda (Ground News)",
      bias_label: POLITICS_BIAS_LABELS.izquierda,
      framing: `Según medios de centro-izquierda, el foco de «${shortHead}» recae en el impacto social e institucional y la protección de servicios públicos.`,
      url: sourceBias === "izquierda" ? safeSrcUrl : gnUrl,
    });
  }
  if (!seenSides.has("derecha")) {
    perspectives.push({
      side: "derecha",
      side_label: "Enfoque derecha",
      outlet: sourceBias === "derecha" ? sourceName : "Cobertura centro-derecha (Ground News)",
      bias_label: POLITICS_BIAS_LABELS.derecha,
      framing: `Según medios de centro-derecha, el análisis de «${shortHead}» prioriza la seguridad jurídica, la estabilidad económica y el control institucional.`,
      url: sourceBias === "derecha" ? safeSrcUrl : gnUrl,
    });
  }

  const rawFc = obj.fact_check && typeof obj.fact_check === "object" ? obj.fact_check : {};
  const fcStatus = VALID_FACT_CHECK_STATUSES.has(String(rawFc.status || "").trim())
    ? String(rawFc.status).trim()
    : "En contexto";
  const factCheck = {
    status: fcStatus,
    summary:
      String(rawFc.summary || "").trim().slice(0, 260) ||
      "Los datos principales están atribuidos a fuentes primarias verificables y pueden contrastarse en Ground News y verificadores independientes.",
    source_name: String(rawFc.source_name || "Maldita.es / Newtral / Ground News").trim().slice(0, 80),
    url: normalizeUrl(rawFc.url || "") || gnUrl,
  };

  const sources = [];
  const seenSrcUrls = new Set();
  if (Array.isArray(obj.sources)) {
    for (const s of obj.sources) {
      if (!s || typeof s !== "object") continue;
      const name = String(s.name || "").trim().slice(0, 80);
      const url = normalizeUrl(s.url || "");
      if (!name || !url || seenSrcUrls.has(url)) continue;
      const bias = VALID_POLITICS_BIASES.has(String(s.bias || "").trim().toLowerCase())
        ? String(s.bias).trim().toLowerCase()
        : "centro";
      sources.push({
        name,
        bias,
        bias_label: String(s.bias_label || POLITICS_BIAS_LABELS[bias]).trim().slice(0, 48),
        url,
      });
      seenSrcUrls.add(url);
    }
  }
  if (safeSrcUrl && !seenSrcUrls.has(safeSrcUrl) && sourceName) {
    const normBias = VALID_POLITICS_BIASES.has(sourceBias) ? sourceBias : "centro";
    sources.unshift({
      name: String(sourceName).slice(0, 80),
      bias: normBias,
      bias_label: POLITICS_BIAS_LABELS[normBias],
      url: safeSrcUrl,
    });
    seenSrcUrls.add(safeSrcUrl);
  }
  if (!seenSrcUrls.has(gnUrl)) {
    sources.push({
      name: "Ground News",
      bias: "agregador",
      bias_label: POLITICS_BIAS_LABELS.agregador,
      url: gnUrl,
    });
  }

  return {
    type: pType,
    type_label: typeLabel,
    ground_news_url: gnUrl,
    bias_distribution: { left, center, right },
    perspectives: perspectives.slice(0, 3),
    fact_check: factCheck,
    sources: sources.slice(0, 6),
  };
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

function getSpainDateKey(now = new Date()) {
  try {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: "Europe/Madrid",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(now);
  } catch {
    return now.toISOString().slice(0, 10);
  }
}

function getSpainDateString(offsetDays = 0, now = new Date()) {
  const baseKey = getSpainDateKey(now);
  if (!offsetDays) return baseKey;
  const parts = baseKey.split("-").map(Number);
  if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) return baseKey;
  const shifted = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2] + Number(offsetDays)));
  return shifted.toISOString().slice(0, 10);
}

function getSpainDates(now = new Date()) {
  return {
    spainToday: getSpainDateString(0, now),
    spainYesterday: getSpainDateString(-1, now),
  };
}

function toSpainDateKeyFromIso(rawDate, fallbackDate = "") {
  const str = String(rawDate || "").trim();
  if (!str) return fallbackDate || getSpainDateString(0);
  if (/^\d{4}-\d{2}-\d{2}$/.test(str)) return str;
  const ts = Date.parse(str);
  if (Number.isFinite(ts)) {
    return getSpainDateKey(new Date(ts));
  }
  const match = str.match(/(\d{4}-\d{2}-\d{2})/);
  if (match) return match[1];
  return fallbackDate || getSpainDateString(0);
}

function normalizeContentMode(raw) {
  const slug = String(raw || "").trim().toLowerCase();
  if (slug === "curiosidades") return "curiosidades";
  if (slug === "todas") return "todas";
  return "nuevas";
}

function normalizeNewsRange(raw) {
  const slug = String(raw || "").trim().toLowerCase();
  if (slug === "semanales" || slug === "mensuales") return slug;
  return "diarias";
}

function normalizeExplanationLevel(raw) {
  const slug = String(raw || "")
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
  if (slug === "simple" || slug === "superficial") return "superficial";
  if (slug === "tecnico") return "tecnico";
  return "normal";
}

function buildAudioVersionForLevel(baseVersion = AUDIO_VERSION_CURRENT, level = "normal") {
  const normLevel = normalizeExplanationLevel(level);
  const cleanedBase = String(baseVersion || AUDIO_VERSION_CURRENT)
    .trim()
    .replace(/:(superficial|normal|tecnico)$/i, "");
  const safeBase = /^[a-zA-Z0-9._-]{1,16}$/.test(cleanedBase) ? cleanedBase : AUDIO_VERSION_CURRENT;
  return normLevel === "normal" ? safeBase : `${safeBase}:${normLevel}`;
}

const IMPORTANCE_MAJOR_THRESHOLD = 78;
const IMPORTANCE_HIGH_THRESHOLD = 60;
const BREAKTHROUGH_RESERVED_SLOTS_DEFAULT = 4;
const DEFAULT_MAX_CURIOSITIES_PER_CAT = 1;
const DEFAULT_MAX_CURIOSITIES_DAILY = 17;

const BREAKTHROUGH_SOURCE_DOMAINS = [
  "nature.com",
  "science.org",
  "arxiv.org",
  "nasa.gov",
  "news.mit.edu",
  "technologyreview.com",
  "quantamagazine.org",
  "sciencedaily.com",
  "nih.gov",
  "who.int",
  "statnews.com",
  "news.harvard.edu",
  "research.google",
  "deepmind.google",
  "blog.google",
  "developers.googleblog.com",
  "openai.com",
  "anthropic.com",
  "ai.meta.com",
  "huggingface.co",
  "blogs.nvidia.com",
  "machinelearning.apple.com",
  "cisa.gov",
  "incibe.es",
  "projectzero.google",
  "googleprojectzero.blogspot.com",
  "microsoft.com/en-us/security",
  "bleepingcomputer.com",
  "krebsonsecurity.com",
  "thehackernews.com",
  "securityweek.com",
  "darkreading.com",
  "therecord.media",
  "arstechnica.com",
  "nejm.org",
  "esa.int",
  "home.cern",
];
const BREAKTHROUGH_SOURCE_NAMES = [
  "nature",
  "science (aaas)",
  "sciencedaily",
  "arxiv",
  "nasa",
  "mit news",
  "mit technology review",
  "quanta magazine",
  "nih news",
  "who news",
  "stat news",
  "harvard gazette",
  "google research",
  "google blog",
  "deepmind",
  "openai",
  "anthropic",
  "meta ai",
  "hugging face",
  "nvidia",
  "apple machine learning",
  "cisa",
  "incibe",
  "project zero",
  "microsoft security",
  "bleepingcomputer",
  "krebs on security",
  "the hacker news",
  "cern",
];
const BREAKTHROUGH_CUE_RE = /\b(discover(?:y|ed|s|ing)?|breakthrough|invent(?:ion|ed|s)?|new\s+(?:method|material|device|drug|vaccine|algorithm|model|chip|battery|enzyme|sensor|technique)|clinical\s+trial|study\s+(?:finds|shows|reveals|demonstrates)|researchers?\s+(?:develop|create|find|discover|build|demonstrate)|scientist(?:s)?\s+(?:find|discover|develop|create|reveal)|quantum|fusion|genome|crispr|exoplanet|telescope|satellite|prototype|catalyst|medgemma|gemini\s+\d|gpt-?[456]|claude\s+\d|llama\s+[34]|alphafold|alphaevolve|open[- ]weights|disaggregated|moe|tpu|zero[- ]?day|ransomware|cve-\d{4}-\d+|data\s+breach|source\s+code\s+(?:leak|stolen|theft)|supply\s+chain\s+attack|hack(?:ed|ing|eo)?|brecha\s+de\s+(?:datos|seguridad)|fuga\s+de\s+c[oó]digo|robo\s+de\s+c[oó]digo|ciberataque|vulnerabilidad\s+cr[ií]tica|descubr(?:e|en|imiento|ieron)|hallazgo|invent(?:o|an|aron)|estudio\s+(?:revela|demuestra|halla)|ensayo\s+cl[ií]nico|prototipo|mol[eé]cula|telescopio|webb|hubble|gaia|exoplaneta|bater[ií]a|vacuna|genoma|cu[aá]ntic[oa]|fusi[oó]n|superconductor|magnetismo|mineral|sat[eé]lite|nuevo\s+material|nueva\s+t[eé]cnica|paper|benchmark|desagregad[oa])\b/i;
const BREAKTHROUGH_EXCLUDE_RE = /\b(podcast|newsletter|opinion|editorial|book\s+review|best\s+of\s+20\d{2}|top\s+\d+|roundup|weekly\s+digest|obituary|careers?|job\s+opening)\b/i;

const TIER1_SOURCE_DOMAINS = [
  "nature.com",
  "science.org",
  "arxiv.org",
  "nasa.gov",
  "esa.int",
  "home.cern",
  "nih.gov",
  "who.int",
  "cisa.gov",
  "incibe.es",
  "blog.google",
  "deepmind.google",
  "research.google",
  "developers.googleblog.com",
  "antigravity.google",
  "openai.com",
  "anthropic.com",
  "ai.meta.com",
  "microsoft.com",
  "apple.com",
  "machinelearning.apple.com",
  "blogs.nvidia.com",
  "projectzero.google",
  "googleprojectzero.blogspot.com",
  "nejm.org",
  "github.com/google-",
  "github.com/anthropics",
  "github.com/openai",
  "github.com/meta-llama",
  "huggingface.co",
  "reuters.com",
  "apnews.com",
  "efe.com",
  "rtve.es",
  "bbc.co.uk",
  "bbc.com",
  "elpais.com",
  "elmundo.es",
  "theguardian.com",
  "abc.es",
  "eldiario.es",
  "politico.eu",
  "euronews.com",
  "news.mit.edu",
  "news.harvard.edu",
  "statnews.com",
  "maldita.es",
  "newtral.es",
  "fullfact.org",
  "factcheck.org",
  "plato.stanford.edu",
  "smithsonianmag.com",
  "dictionaryblog.cambridge.org",
  "npr.org",
  "archaeology.org",
  "medlineplus.gov",
  "ecb.europa.eu",
  "economist.com",
  "federalreserve.gov",
];
const TIER2_SOURCE_DOMAINS = [
  "bleepingcomputer.com",
  "thehackernews.com",
  "feedburner.com/thehackersnews",
  "krebsonsecurity.com",
  "arstechnica.com",
  "darkreading.com",
  "securityweek.com",
  "sciencedaily.com",
  "technologyreview.com",
  "quantamagazine.org",
  "simonwillison.net",
  "theverge.com",
  "wired.com",
  "techcrunch.com",
  "publico.es",
  "telegraph.co.uk",
  "ground.news",
  "theconversation.com",
  "atlasobscura.com",
  "livescience.com",
  "learningscientists.org",
  "aeon.co",
  "worldhistory.org",
  "blog.duolingo.com",
  "psychologytoday.com",
  "greatergood.berkeley.edu",
  "psyche.co",
  "indiewire.com",
];
const TIER1_SOURCE_NAMES = [
  "nature",
  "science (aaas)",
  "nasa",
  "esa",
  "cern",
  "nih",
  "who",
  "cisa",
  "incibe",
  "google",
  "deepmind",
  "openai",
  "anthropic",
  "meta ai",
  "microsoft",
  "apple",
  "nvidia",
  "project zero",
  "hugging face",
  "reuters",
  "associated press",
  "efe",
  "rtve",
  "bbc",
  "el país",
  "el pais",
  "el mundo",
  "the guardian",
  "abc",
  "eldiario",
  "politico",
  "euronews",
  "mit news",
  "harvard",
  "stat news",
  "maldita",
  "newtral",
  "full fact",
];
const TIER2_SOURCE_NAMES = [
  "bleepingcomputer",
  "the hacker news",
  "krebs on security",
  "ars technica",
  "dark reading",
  "securityweek",
  "sciencedaily",
  "mit technology review",
  "quanta magazine",
  "simon willison",
  "the verge",
  "wired",
  "techcrunch",
  "público",
  "publico",
  "the telegraph",
  "ground news",
];

const IMP_CYBER_RE = /\b(hack(?:ed|ing|eo|ers?)?|breach(?:ed)?|brecha\s+de\s+(?:datos|seguridad)|data\s+leak|fuga\s+de\s+(?:c[oó]digo|datos)|source\s+code\s+(?:leak|stolen|theft|exposed)|robo\s+de\s+c[oó]digo|filtraci[oó]n\s+(?:de\s+c[oó]digo|masiva)|massive\s+(?:breach|hack|leak)|bank\s+cyberattack|france\s+titres|zero[- ]?day|ransomware|cve-\d{4}-\d+|critical\s+vulnerabilit(?:y|ies)|vulnerabilidad\s+cr[ií]tica|supply\s+chain\s+attack|ataque\s+a\s+la\s+cadena|ciberataque|cyberattack|exploit(?:ed|ation)?|backdoor|spyware|exfiltrat\w+|compromis(?:ed|o\s+de\s+seguridad))\b/gi;
const IMP_WAR_CONFLICT_RE = /\b(guerra|en\s+guerra|ataque\s+a[eé]reo|ataques\s+a[eé]reos|bombardeo(?:s)?|misil(?:es)?|invasi[oó]n|ofensiva\s+militar|conflicto\s+armado|alto\s+el\s+fuego|amenaza\s+nuclear|ataque\s+(?:a|contra)\s+(?:ir[aá]n|israel|ucrania|gaza|l[ií]bano)|airstrike(?:s)?|missile\s+strike(?:s)?|bombing(?:s)?|military\s+(?:offensive|strike|action|attack)|invasion|armed\s+conflict|ceasefire|nuclear\s+(?:threat|strike|weapon)|war\s+(?:in|with|against|breaks\s+out)|strikes?\s+on\s+(?:iran|israel|ukraine|gaza))\b/gi;
const IMP_INVENTION_RE = /\b(invent(?:o|a|an|aron|ion|ed|s)?|invenci[oó]n|primer[ao]?\s+(?:del\s+mundo|funcional|dispositivo|prototipo)|world'?s\s+first|first\s+working|nuevo\s+(?:invento|dispositivo|sensor|material|motor|chip|f[aá]rmaco)|patente\s+clave|prototipo\s+funcional|breakthrough\s+invention)\b/gi;
const IMP_AI_MODEL_RE = /\b(gemini(?:\s*\d)?|medgemma|gemma|gpt-?[456]\w*|grok\s*\d?\w*|o[134]-?(?:mini|pro)?|claude(?:\s+\d|\s+code)?|llama\s*[34]|openai|anthropic|deepmind|antigravity|deepseek(?:\s*r?\d)?|mistral|qwen(?:\s*\d)?|alphafold|alphaevolve|codex|veo|sora|sift|frontier\s+model|open[- ]weights|reasoning\s+model|multimodal\s+model|nuevo\s+modelo\s+de\s+ia|modelo\s+fundacional|ia\s+cl[ií]nica|medical\s+ai|clinical\s+ai|ai\s+law|ley\s+de\s+ia)\b/gi;
const IMP_CLINICAL_AI_RE = /\b(medgemma|embeddinggemma|biomedicine|medical\s+ai|clinical\s+ai|ia\s+cl[ií]nica|ia\s+m[eé]dica|diagn[oó]stico\s+cl[ií]nico|healthcare\s+ai|biomedical\s+ai|radiolog|oncolog|alphafold)\b/gi;
const IMP_SCIENCE_CLINICAL_RE = /\b(clinical\s+trial|ensayo\s+cl[ií]nico|phase\s+[23]|fase\s+[23]|crispr|cancer|c[aá]ncer|alzheimer|vaccine|vacuna|fusion|fusi[oó]n\s+nuclear|superconductor|quantum|cu[aá]ntic[oa]|exoplanet|exoplaneta|james\s+webb|hubble|genome|genoma|antibiotic|antibi[oó]tico|new\s+(?:drug|therapy|material|battery|enzyme)|nuevo\s+(?:f[aá]rmaco|tratamiento|material|catalizador)|breakthrough|descubrimiento|hallazgo|invent[oa]|peer[- ]reviewed|paper\b|estudio\s+(?:cl[ií]nico|publicado|en\s+nature|en\s+science))\b/gi;
const IMP_INSTITUTIONAL_RE = /\b(ley\s+|decreto|presupuestos|reforma\s+fiscal|arancel(?:es)?|tariff(?:s)?|sanciones|sanctions|tratado|treaty|acuerdo\s+(?:hist[oó]rico|internacional|comercial|de\s+paz)|otan|nato|banco\s+central|\bbce\b|\bfed\b|tipos\s+de\s+inter[eé]s|elecciones|tribunal\s+(?:constitucional|supremo)|supreme\s+court|parlamento|congreso\s+aprueba|cumbre|reglamento\s+ue|ai\s+act|antitrust|multa\s+hist[oó]rica|state\s+of\s+emergency|estado\s+de\s+alarma|guerra\s+comercial|impeachment|moci[oó]n\s+de\s+censura|destituci[oó]n|investidura|dimisi[oó]n|resignation|salario\s+m[ií]nimo|\bsmi\b|pensiones|refer[eé]ndum)\b/gi;
const IMP_MINOR_UI_RE = /\b(minor\s+ui|ui\s+tweak|button\s+color|icon\s+update|hover\s+highlight|terminal\s+title|theme\s+color|dark\s+mode\s+tweak|typo\s+fix|css\s+fix|cambio\s+menor\s+de\s+ui|ajuste\s+visual|peque[nñ]o\s+ajuste|evento\s+local|local\s+meetup|podcast|newsletter|bolet[ií]n\s+semanal|weekly\s+digest|roundup|book\s+review|opin[ií]on|editorial|careers?|job\s+opening|webinar)\b/i;
const IMP_MINOR_PATCH_RE = /(\b(?:rc\d*|alpha\d*|beta\d*|nightly|canary|snapshot|dev\s+build|patch\s+notes|bugfix\s+only|minor\s+bug\s+fixes)\b|\bv?\d+\.\d+\.\d+[-.]?(?:rc|alpha|beta|nightly|canary)\w*)/i;
const IMP_NOVELTY_STRONG_RE = /\b(launch(?:es|ed)?|lanza|lanzamiento|release[sd]?|announc(?:es|ed|ing)|anuncia|unveil(?:s|ed)?|presenta|introduc(?:es|ed)|first[- ]ever|primer[ao]?\s+(?:vez|modelo|ensayo|tratamiento)|discover(?:s|ed|y)|descubre|hallazgo|confirm(?:s|ed)?|confirma|disclos(?:es|ed)|revela|publica\s+(?:estudio|paper)|published\s+in|aprueba|aprobado|estrena|major\s+update|actualizaci[oó]n\s+clave)\b/gi;
const IMP_REACH_HIGH_RE = /\b(millions?|millones|billions?|mil\s+millones|global(?:ly)?|mundial|worldwide|internacional|european|europa|\bue\b|\beu\b|espa[nñ]a|nacional|ciudadanos|patients?|pacientes|public\s+health|salud\s+p[uú]blica|hospitales|developers?|desarrolladores|all\s+users|todos\s+los\s+usuarios|internet|cloud|android|ios|windows|linux|chrome|github|aws|azure|google|openai|anthropic|meta|microsoft|apple|nvidia|who|oms|industria\s+global)\b/gi;
const IMP_URGENCY_CRITICAL_RE = /\b(actively\s+exploited|exploit\s+activo|en\s+explotaci[oó]n|zero[- ]?day|parche\s+urgente|emergency\s+patch|critical\s+advisory|alerta\s+cr[ií]tica|ongoing\s+(?:attack|breach|incident)|en\s+desarrollo|urgente|patch\s+now|actualiza\s+ya|cve-\d{4}-\d+)\b/gi;
const IMP_SOCIAL_RUMOR_RE = /\b(rumor(?:es)?|se\s+rumorea|sin\s+confirmar|unconfirmed|allegedly\s+leaked|seg[uú]n\s+un\s+tuit|viral\s+en\s+(?:tiktok|x|twitter|reddit)|tiktok\s+rumor|reddit\s+rumor|hilo\s+de\s+x|fuentes\s+an[oó]nimas)\b/i;
const IMP_FACT_CUE_RE = /(\d+%|\d+[.,]\d+|\b202\d\b|estudio|informe|paper|datos|ley|decreto|presupuesto|elecci|verific|fact[- ]?check|release|v\d+\.\d+|api|sdk|study|report|research)/gi;

function importanceTierFromScore(score) {
  const num = Math.round(Number(score) || 0);
  if (num >= IMPORTANCE_MAJOR_THRESHOLD) return "major";
  if (num >= IMPORTANCE_HIGH_THRESHOLD) return "high";
  return "normal";
}

function inferSourceTier(entry, source = null) {
  const rawTier = source?.source_tier ?? entry?.source_tier;
  if (rawTier === 1 || rawTier === 2 || rawTier === 3 || rawTier === "1" || rawTier === "2" || rawTier === "3") {
    return Number(rawTier);
  }
  const urlLower = String(
    entry?.canonical_url || entry?.source_url || source?.site_url || source?.rss_url || ""
  ).toLowerCase();
  const nameLower = String(entry?.source_name || source?.name || "").toLowerCase();
  if (
    TIER1_SOURCE_DOMAINS.some((dom) => urlLower.includes(dom)) ||
    TIER1_SOURCE_NAMES.some((nm) => nameLower.includes(nm))
  ) {
    return 1;
  }
  if (
    TIER2_SOURCE_DOMAINS.some((dom) => urlLower.includes(dom)) ||
    TIER2_SOURCE_NAMES.some((nm) => nameLower.includes(nm))
  ) {
    return 2;
  }
  return 3;
}

function computeEditorialImportance(entry, source = null, options = {}) {
  const title = String(entry?.raw_title || entry?.headline || "").trim();
  const beatsText = Array.isArray(entry?.summary_beats) ? entry.summary_beats.filter(Boolean).join(" ") : "";
  const excerpt = String(entry?.excerpt || beatsText || entry?.takeaway || "").trim();
  const domainTagsRaw = source?.domain_tags ?? entry?.domain_tags;
  const domainTags = Array.isArray(domainTagsRaw)
    ? domainTagsRaw.map((t) => String(t || "").trim().toLowerCase()).filter(Boolean)
    : [];
  const combined = `${title} ${excerpt}`.trim();
  const category = normalizeCategory(entry?.category || source?.category || "ia");
  const sourceTier = inferSourceTier(entry, source);

  const cyberHits = combined.match(IMP_CYBER_RE) || [];
  const warHits = combined.match(IMP_WAR_CONFLICT_RE) || [];
  const inventionHits = combined.match(IMP_INVENTION_RE) || [];
  const aiHits = combined.match(IMP_AI_MODEL_RE) || [];
  const clinicalAiHits = combined.match(IMP_CLINICAL_AI_RE) || [];
  const scienceHits = combined.match(IMP_SCIENCE_CLINICAL_RE) || [];
  const instHits = combined.match(IMP_INSTITUTIONAL_RE) || [];
  const minorUiHit = IMP_MINOR_UI_RE.test(title) || IMP_MINOR_UI_RE.test(combined.slice(0, 220));
  const minorPatchHit = IMP_MINOR_PATCH_RE.test(title);
  const hasCyberTag = domainTags.some((t) => t === "cybersecurity" || t === "hacks" || t === "security" || t === "ciberseguridad");

  const hasMajorSignal = Boolean(
    warHits.length || cyberHits.length || inventionHits.length || clinicalAiHits.length || scienceHits.length >= 2 || instHits.length >= 2
  );
  const urgencyHits = combined.match(IMP_URGENCY_CRITICAL_RE) || [];
  const hasSecurityInPatch = Boolean(cyberHits.length || warHits.length || urgencyHits.length);

  // 1) Impacto (0..28)
  let impact = 6;
  let primaryReason = "Actualidad contrastada";
  if (warHits.length > 0) {
    impact = 28;
    primaryReason = "Conflicto bélico o escalada militar de máximo impacto";
  } else if (cyberHits.length > 0) {
    impact = Math.min(28, 24 + Math.min(4, cyberHits.length * 2) + (aiHits.length > 0 ? 2 : 0));
    if (aiHits.length > 0 || /(source\s+code|fuga\s+de\s+c[oó]digo|robo\s+de\s+c[oó]digo)/i.test(combined)) {
      primaryReason = aiHits.length > 0 ? "Hackeo / fuga de código IA de alto impacto" : "Hackeo / fuga de código de alto impacto";
    } else {
      primaryReason = "Vulnerabilidad crítica / ciberincidente grave";
    }
  } else if (clinicalAiHits.length > 0) {
    impact = Math.min(28, 23 + Math.min(5, aiHits.length + scienceHits.length * 2));
    primaryReason = sourceTier === 1 ? "Avance IA clínica con fuente primaria" : "Avance IA clínica relevante";
  } else if (inventionHits.length > 0) {
    impact = Math.min(28, 23 + Math.min(5, inventionHits.length * 2 + scienceHits.length));
    primaryReason = "Invento o avance tecnológico novedoso";
  } else if (scienceHits.length > 0) {
    impact = Math.min(26, 17 + Math.min(9, scienceHits.length * 3) + (sourceTier === 1 ? 2 : 0));
    primaryReason = sourceTier === 1 ? "Hallazgo científico / clínico con fuente primaria" : "Hallazgo científico relevante";
  } else if (aiHits.length > 0 && !(minorPatchHit && !hasSecurityInPatch)) {
    impact = Math.min(
      27,
      19 +
        Math.min(8, aiHits.length * 2) +
        (/\b(launch|lanza|release|open[- ]weights|model|modelo|agent|agente|benchmark|breakthrough|api|law|ley)\b/i.test(combined) ? 3 : 0)
    );
    primaryReason = sourceTier === 1 ? "Avance mayor de IA con fuente oficial" : "Novedad relevante de IA y tecnología";
  } else if (instHits.length > 0) {
    impact = Math.min(27, 19 + Math.min(8, instHits.length * 3) + (category === "politica" ? 3 : 0));
    primaryReason = "Decisión institucional clave";
  } else {
    const factHits = (combined.match(IMP_FACT_CUE_RE) || []).length;
    impact = Math.min(16, 6 + Math.min(8, factHits * 2));
    if (hasCyberTag && /\b(attack|vuln|flaw|patch|breach|malware|ataque|alerta)\b/i.test(combined)) {
      impact = Math.max(impact, 18);
      primaryReason = "Alerta de ciberseguridad verificada";
    }
  }

  if (minorUiHit && !hasMajorSignal) {
    impact = Math.max(0, impact - 14);
    primaryReason = "Nota menor o boletín de alcance limitado";
  }
  if (minorPatchHit && !hasSecurityInPatch) {
    impact = Math.max(0, impact - 16);
    primaryReason = "Versión preliminar o parche menor sin cambio mayor";
  }

  // 2) Novedad (0..22)
  const noveltyHits = combined.match(IMP_NOVELTY_STRONG_RE) || [];
  let novelty = 6;
  if (noveltyHits.length > 0) {
    novelty += 10 + Math.min(6, (noveltyHits.length - 1) * 3);
  }
  if (/\b(first[- ]ever|primer[ao]?\s+|breakthrough|zero[- ]?day|fuga\s+de\s+c[oó]digo|source\s+code\s+leak|open[- ]weights|peer[- ]reviewed)\b/i.test(combined)) {
    novelty = Math.min(22, novelty + 4);
  }
  if ((minorUiHit || minorPatchHit) && !hasSecurityInPatch) {
    novelty = Math.min(novelty, 7);
  }
  novelty = Math.max(0, Math.min(22, novelty));

  // 3) Alcance (0..18)
  const reachHits = combined.match(IMP_REACH_HIGH_RE) || [];
  const uniqueReach = new Set(reachHits.map((m) => m.toLowerCase())).size;
  let reach = 4 + Math.min(14, uniqueReach * 4);
  if (warHits.length > 0 || cyberHits.length > 0 || inventionHits.length > 0 || clinicalAiHits.length > 0 || (aiHits.length > 0 && sourceTier === 1)) {
    reach = Math.max(reach, 15);
  }
  if ((minorUiHit || minorPatchHit) && !hasSecurityInPatch) {
    reach = Math.min(reach, 6);
  }
  reach = Math.max(0, Math.min(18, reach));

  // 4) Urgencia (0..12)
  let urgency = Math.min(9, urgencyHits.length * 5);
  const pubStr = String(entry?.published_at || "").slice(0, 10);
  const refNow = options?.now instanceof Date ? options.now : new Date();
  const { spainToday } = getSpainDates(refNow);
  if (/^\d{4}-\d{2}-\d{2}$/.test(pubStr)) {
    const todayTs = Date.parse(`${spainToday}T00:00:00Z`);
    const pubTs = Date.parse(`${pubStr}T00:00:00Z`);
    if (Number.isFinite(todayTs) && Number.isFinite(pubTs)) {
      const ageDays = Math.max(0, Math.round((todayTs - pubTs) / 86_400_000));
      if (ageDays <= 1) urgency += 5;
      else if (ageDays <= 7) urgency += 3;
      else if (ageDays <= 30) urgency += 1;
    } else {
      urgency += 2;
    }
  } else {
    urgency += 2;
  }
  if ((warHits.length > 0 || cyberHits.length > 0) && urgency < 10) urgency = Math.max(urgency, 10);
  if ((minorUiHit || minorPatchHit) && !hasSecurityInPatch) urgency = Math.min(urgency, 3);
  urgency = Math.max(0, Math.min(12, urgency));

  // 5) Fiabilidad de fuente (0..20)
  let reliability = sourceTier === 1 ? 20 : sourceTier === 2 ? 14 : 8;
  let penalty = 0;
  if (excerpt.length < 24 && !beatsText) {
    reliability = Math.max(0, reliability - 8);
  }
  if (IMP_SOCIAL_RUMOR_RE.test(combined) && entry?.politics_type !== "fact_check") {
    penalty += 30;
    primaryReason = "Rumor o fuente no verificada (penalizado)";
  }
  if (minorUiHit && !hasMajorSignal) penalty += 12;
  if (minorPatchHit && !hasSecurityInPatch) penalty += 14;

  let score = Math.max(0, Math.min(100, Math.round(impact + novelty + reach + urgency + reliability - penalty)));
  // Garantía editorial: guerras, ciberataques graves, grandes lanzamientos IA, inventos reales y política mayor siempre entran (>= 78)
  const isUnrumored = !IMP_SOCIAL_RUMOR_RE.test(combined) || entry?.politics_type === "fact_check";
  if (isUnrumored && !minorUiHit && (!minorPatchHit || hasSecurityInPatch)) {
    if (warHits.length > 0) score = Math.max(score, 90);
    else if (cyberHits.length > 0 && sourceTier <= 2) score = Math.max(score, 84);
    else if (inventionHits.length > 0 && sourceTier <= 2) score = Math.max(score, 80);
    else if (aiHits.length > 0 && /\b(launch(?:es|ed|ing)?|lanza[nr]?|lanzamiento|release[sd]?|unveil(?:s|ed)?|presenta[nr]?|anuncia[nr]?|law|ley|open[- ]weights)\b/i.test(combined) && sourceTier <= 2) {
      score = Math.max(score, 80);
    } else if (instHits.length >= 1 && /\b(impeachment|moci[oó]n\s+de\s+censura|investidura|guerra|arancel(?:es)?|tariff(?:s)?|sanciones|sanctions|elecciones|ley\s+|tratado|treaty|salario\s+m[ií]nimo|\bsmi\b|pensiones)\b/i.test(combined) && sourceTier <= 2) {
      score = Math.max(score, 79);
    }
  }
  const tier = importanceTierFromScore(score);

  return {
    importance_score: score,
    importance_tier: tier,
    importance_reason: primaryReason.slice(0, 110),
    source_tier: sourceTier,
    breakdown: { impact, novelty, reach, urgency, reliability, penalty },
  };
}

function isBreakthroughCandidate(entry, source = null) {
  if (!entry || entry.category === "politica") return false;
  const title = String(entry.raw_title || entry.headline || "").trim();
  const excerpt = String(entry.excerpt || (Array.isArray(entry.summary_beats) ? entry.summary_beats.join(" ") : "")).trim();
  const combined = `${title} ${excerpt}`.trim();
  if (!combined || BREAKTHROUGH_EXCLUDE_RE.test(title)) return false;
  if (IMP_MINOR_PATCH_RE.test(title) && !IMP_CYBER_RE.test(combined)) return false;
  const urlLower = String(entry.canonical_url || entry.source_url || "").toLowerCase();
  const sourceLower = String(entry.source_name || "").toLowerCase();
  const srcTier = inferSourceTier(entry, source);
  const trustedPrimary =
    Boolean(entry.breakthrough_source) ||
    srcTier === 1 ||
    BREAKTHROUGH_SOURCE_DOMAINS.some((dom) => urlLower.includes(dom)) ||
    BREAKTHROUGH_SOURCE_NAMES.some((name) => sourceLower.includes(name));
  if (!trustedPrimary) return false;
  return BREAKTHROUGH_CUE_RE.test(combined) || IMP_CYBER_RE.test(combined) || IMP_CLINICAL_AI_RE.test(combined);
}

function detectIsBreakthrough(item) {
  if (!item || typeof item !== "object") return false;
  if (item.kind === "evergreen" || item.content_type === "curiosidad") return false;
  if (item.is_breakthrough === true || item.is_breakthrough === 1 || item.is_breakthrough === "1") return true;
  if (item.is_breakthrough === false || item.is_breakthrough === 0 || item.is_breakthrough === "0") return false;
  return isBreakthroughCandidate(item);
}

function decorateArticleContentFields(item, { spainToday, spainYesterday, level = "normal" }) {
  const kind = item.kind === "evergreen" ? "evergreen" : "news";
  const publishedAt = String(item.published_at || "").slice(0, 10);
  const ingestedAt = toSpainDateKeyFromIso(item.ingested_at || item.created_at, publishedAt || spainToday);
  const isBreakthrough = kind === "evergreen" ? false : detectIsBreakthrough(item);
  const rawScore = item.importance_score;
  const hasExplicitScore = rawScore !== undefined && rawScore !== null && rawScore !== "" && Number.isFinite(Number(rawScore));
  const computedImp = hasExplicitScore ? null : computeEditorialImportance(item);
  const importanceScore = hasExplicitScore
    ? Math.max(0, Math.min(100, Math.round(Number(rawScore))))
    : computedImp.importance_score;
  const importanceTier = ["major", "high", "normal"].includes(String(item.importance_tier || ""))
    ? String(item.importance_tier)
    : importanceTierFromScore(importanceScore);
  const importanceReason = String(item.importance_reason || computedImp?.importance_reason || "").trim().slice(0, 110);
  const isNew = kind === "news" && publishedAt === spainYesterday;
  const contentType = kind === "evergreen" ? "curiosidad" : "noticia";
  let contentTypeLabel = "Noticia · Archivo";
  if (kind === "news") {
    // Sin etiqueta visible "Nuevo de verdad": is_breakthrough se mantiene solo como señal interna de ranking/cupo
    contentTypeLabel = publishedAt === spainYesterday ? "Noticia nueva" : "Noticia";
  } else {
    contentTypeLabel = "Curiosidad";
  }
  return {
    ...item,
    kind,
    content_type: contentType,
    content_type_label: contentTypeLabel,
    published_at: publishedAt,
    ingested_at: ingestedAt,
    is_new: isNew,
    is_breakthrough: isBreakthrough,
    importance_score: importanceScore,
    importance_tier: importanceTier,
    importance_reason: importanceReason,
    explanation_level: normalizeExplanationLevel(item.explanation_level || level),
  };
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
  const rawBeatsForCat = safeJsonParse(raw.summary_beats, []);
  const excerptForCat = `${Array.isArray(rawBeatsForCat) ? rawBeatsForCat.join(" ") : ""} ${raw.takeaway || ""}`.trim();
  const category = refineArticleCategory(raw.category, headline, excerptForCat, raw.source_name || "");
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
  const rawPolitics = safeJsonParse(raw.politics_data ?? raw.politics ?? study?.politics, null);
  const politics =
    category === "politica"
      ? sanitizePoliticsMetadata(rawPolitics, {
          sourceName: String(raw.source_name || "Fuente verificada").trim(),
          sourceUrl: String(raw.source_url || canonical).trim(),
          sourceBias: String(raw.bias || "").trim().toLowerCase(),
          fallbackType: String(raw.politics_type || rawPolitics?.type || "").trim().toLowerCase(),
          headline,
        })
      : null;
  const politicsType = politics ? politics.type : null;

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

  const publishedAt = String(raw.published_at || getSpainDateString(0)).slice(0, 10);
  const createdAt = String(raw.created_at || `${publishedAt}T06:25:00Z`);
  const ingestedAt = toSpainDateKeyFromIso(raw.ingested_at || createdAt, publishedAt);
  const { spainYesterday } = getSpainDates();
  const isBreakthrough =
    kind === "evergreen"
      ? false
      : detectIsBreakthrough({
          is_breakthrough: raw.is_breakthrough,
          kind,
          category,
          headline,
          summary_beats: summaryBeats,
          canonical_url: canonical,
          source_url: String(raw.source_url || canonical).trim(),
          source_name: String(raw.source_name || "Fuente verificada").trim(),
          source_tier: raw.source_tier,
        });
  const computedImp = computeEditorialImportance({
    headline,
    summary_beats: summaryBeats,
    takeaway,
    category,
    source_name: String(raw.source_name || "Fuente verificada").trim(),
    canonical_url: canonical,
    published_at: publishedAt,
    source_tier: raw.source_tier,
    politics_type: politicsType || "",
  });
  const hasExplicitImp =
    raw.importance_score !== undefined &&
    raw.importance_score !== null &&
    raw.importance_score !== "" &&
    Number.isFinite(Number(raw.importance_score));
  const importanceScore = hasExplicitImp
    ? Math.max(0, Math.min(100, Math.round(Number(raw.importance_score))))
    : computedImp.importance_score;
  const importanceTier = ["major", "high", "normal"].includes(String(raw.importance_tier || ""))
    ? String(raw.importance_tier)
    : importanceTierFromScore(importanceScore);
  const importanceReason = String(raw.importance_reason || computedImp.importance_reason || "").trim().slice(0, 110);
  const isNewDefault = kind === "news" && publishedAt === spainYesterday;
  const contentType = kind === "evergreen" ? "curiosidad" : "noticia";
  const contentTypeLabel =
    kind === "news"
      ? publishedAt === spainYesterday
        ? "Noticia nueva"
        : "Noticia"
      : "Curiosidad";

  return {
    id,
    canonical_url: canonical,
    title_hash: String(raw.title_hash || ""),
    kind,
    content_type: contentType,
    content_type_label: contentTypeLabel,
    is_new: isNewDefault,
    is_breakthrough: isBreakthrough,
    importance_score: importanceScore,
    importance_tier: importanceTier,
    importance_reason: importanceReason,
    explanation_level: normalizeExplanationLevel(raw.explanation_level || explainer?.level || "normal"),
    category,
    category_label: categoryLabel,
    politics_type: politicsType,
    politics,
    headline,
    summary_beats: summaryBeats,
    takeaway,
    voice_script: voiceScript,
    source_name: String(raw.source_name || "Fuente verificada").trim(),
    source_url: String(raw.source_url || canonical).trim(),
    published_at: publishedAt,
    ingested_at: ingestedAt,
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
    voice_name:
      VOICE_CATALOG_MAP[String(raw.voice_name || "")]?.id ||
      SHOWCASE_VOICE_PINS[id] ||
      VOICE_CATALOG[Math.abs(hashString(id)) % VOICE_CATALOG.length].id,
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
  const impFallback =
    item.importance_score === undefined || item.importance_score === null
      ? computeEditorialImportance(item)
      : null;
  const importanceScore = Number.isFinite(Number(item.importance_score))
    ? Math.max(0, Math.min(100, Math.round(Number(item.importance_score))))
    : impFallback.importance_score;
  const importanceTier = ["major", "high", "normal"].includes(String(item.importance_tier || ""))
    ? String(item.importance_tier)
    : importanceTierFromScore(importanceScore);
  const importanceReason = String(item.importance_reason || impFallback?.importance_reason || "").trim().slice(0, 110);
  const politicsTypeFast =
    item.category === "politica"
      ? normalizePoliticsType(item.politics_type || item.politics?.type, "espana")
      : "";
  const resolvedKind = item.kind === "evergreen" ? "evergreen" : "news";
  const contentType = resolvedKind === "evergreen" ? "curiosidad" : "noticia";
  const explainerJson = item.explainer ? JSON.stringify(item.explainer) : null;
  const hasExplainer = explainerJson && explainerJson.length > 60 ? 1 : 0;
  return db
    .prepare(
      `INSERT OR IGNORE INTO articles (
        id, canonical_url, title_hash, kind, content_type, category, category_label,
        headline, summary_beats, takeaway, voice_script,
        source_name, source_url, published_at, tags,
        image_url, image_prompt, image_alt, image_status,
        interaction_type, hotspots, compare_data, reveal_data, story_data, explainer_data, study_data,
        politics_data, politics_type_fast, voice_name, is_breakthrough,
        importance_score, importance_tier, importance_reason, has_explainer, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .bind(
      item.id,
      item.canonical_url,
      titleHash,
      resolvedKind,
      contentType,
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
      explainerJson,
      item.study ? JSON.stringify(item.study) : null,
      item.politics ? JSON.stringify(item.politics) : null,
      politicsTypeFast,
      item.voice_name || VOICE_CATALOG[Math.abs(hashString(item.id)) % VOICE_CATALOG.length].id,
      resolvedKind === "evergreen" ? 0 : item.is_breakthrough ? 1 : 0,
      importanceScore,
      importanceTier,
      importanceReason,
      hasExplainer,
      item.created_at || new Date().toISOString()
    )
    .run();
}

const DB_SCHEMA_MARKER = "schema:v14.5";

async function ensureDbInitialized(env, origin) {
  if (!env.DB) return false;
  if (!dbBootstrapped) {
    // Fast-path (<1ms, 1 single primary-key SELECT): avoid re-running 100+ DDL/seed queries on every cold Worker isolate!
    try {
      const marker = await env.DB.prepare(
        "SELECT 1 AS ok FROM voice_library_cache WHERE cache_key = ? LIMIT 1"
      )
        .bind(DB_SCHEMA_MARKER)
        .first();
      if (marker?.ok) {
        dbBootstrapped = true;
        return true;
      }
    } catch {
      // Table not created yet -> run full one-time migration/bootstrap below
    }
    const batchStmts = [...D1_INIT_STATEMENTS, ...CHAT_INIT_STATEMENTS, ...COMMENTS_INIT_STATEMENTS, ...COMMUNITY_INIT_STATEMENTS, ...SOCIAL_INIT_STATEMENTS, ...SYNC_INIT_STATEMENTS].map((sql) => env.DB.prepare(sql));
    await env.DB.batch(batchStmts);
    for (const alterSql of [
      "ALTER TABLE articles ADD COLUMN content_type TEXT NOT NULL DEFAULT 'noticia'",
      "ALTER TABLE articles ADD COLUMN story_data TEXT",
      "ALTER TABLE articles ADD COLUMN explainer_data TEXT",
      "ALTER TABLE articles ADD COLUMN study_data TEXT",
      "ALTER TABLE articles ADD COLUMN politics_data TEXT",
      "ALTER TABLE articles ADD COLUMN voice_name TEXT",
      "ALTER TABLE articles ADD COLUMN audio_priority_at TEXT",
      "ALTER TABLE articles ADD COLUMN is_breakthrough INTEGER NOT NULL DEFAULT 0",
      "ALTER TABLE articles ADD COLUMN importance_score INTEGER NOT NULL DEFAULT 50",
      "ALTER TABLE articles ADD COLUMN importance_tier TEXT NOT NULL DEFAULT 'normal'",
      "ALTER TABLE articles ADD COLUMN importance_reason TEXT NOT NULL DEFAULT ''",
      "ALTER TABLE articles ADD COLUMN politics_type_fast TEXT NOT NULL DEFAULT ''",
      "ALTER TABLE articles ADD COLUMN has_explainer INTEGER NOT NULL DEFAULT 1",
      "ALTER TABLE story_audio ADD COLUMN provider TEXT DEFAULT ''",
      "ALTER TABLE chat_users ADD COLUMN recovery_code_hash TEXT",
      "ALTER TABLE chat_users ADD COLUMN recovery_code_confirmed INTEGER NOT NULL DEFAULT 0",
      "ALTER TABLE chat_messages ADD COLUMN attachment_json TEXT",
      "ALTER TABLE ai_assistant_messages ADD COLUMN attachment_json TEXT",
      "ALTER TABLE chat_users ADD COLUMN bio TEXT DEFAULT ''",
      "ALTER TABLE chat_users ADD COLUMN avatar_updated_at TEXT DEFAULT ''",
      "ALTER TABLE chat_users ADD COLUMN banner_data BLOB",
      "ALTER TABLE chat_users ADD COLUMN banner_type TEXT",
      "ALTER TABLE chat_users ADD COLUMN banner_updated_at TEXT DEFAULT ''",
      "ALTER TABLE profile_highlights ADD COLUMN cover_data BLOB",
      "ALTER TABLE profile_highlights ADD COLUMN cover_type TEXT",
      "ALTER TABLE profile_highlights ADD COLUMN cover_updated_at TEXT DEFAULT ''",
      "ALTER TABLE chat_users ADD COLUMN social_links_json TEXT DEFAULT '{}'",
    ]) {
      try {
        await env.DB.prepare(alterSql).run();
      } catch {
        // Columna ya existente en base de datos migrada
      }
    }
    try {
      await env.DB.prepare(
        "UPDATE story_audio SET provider = CASE WHEN content_type LIKE '%wav%' THEN 'gemini' ELSE 'workers-ai' END WHERE provider IS NULL OR provider = ''"
      ).run();
    } catch {
      // No interrumpir el arranque
    }

    const countRow = await env.DB.prepare("SELECT COUNT(*) AS cnt FROM articles").first();
    if ((countRow?.cnt || 0) === 0 && env.ASSETS) {
      const seeded = await loadArchiveFromAssets(env, origin);
      for (const item of seeded.items) {
        await insertArticleIntoD1(env.DB, item);
      }
    }

    // Backfill no destructivo desde los bloques estáticos recientes (importa piezas reales sin duplicar ni borrar nada)
    if (env.ASSETS) {
      for (const blkPath of ["/data/blocks/block-0001.json", "/data/blocks/block-0002.json", "/data/blocks/block-0003.json"]) {
        const blockJson = await fetchAssetJson(env, origin, blkPath);
        const blockItems = Array.isArray(blockJson?.items) ? blockJson.items : [];
        for (const item of blockItems) {
          if (!item?.id) continue;
          try {
            const existingRow = await env.DB.prepare(
              "SELECT id, story_data, explainer_data, study_data FROM articles WHERE id = ? OR canonical_url = ? LIMIT 1"
            )
              .bind(item.id, normalizeUrl(item.canonical_url || item.source_url || ""))
              .first();
            if (!existingRow) {
              const norm = normalizeArticleRecord(item);
              if (norm) {
                if (!norm.explainer || !norm.study) {
                  const dual = buildDeterministicDualMode(norm, "normal");
                  if (dual) {
                    norm.explainer = dual.explainer;
                    norm.study = dual.study;
                  }
                }
                await insertArticleIntoD1(env.DB, norm);
              }
              continue;
            }
            if ((!existingRow.explainer_data || existingRow.explainer_data.length <= 20) && item.headline) {
              const norm = normalizeArticleRecord(item);
              const dual = norm ? buildDeterministicDualMode(norm, "normal") : null;
              if (dual) {
                await env.DB.prepare("UPDATE articles SET explainer_data = ?, study_data = ?, has_explainer = 1 WHERE id = ?")
                  .bind(JSON.stringify(dual.explainer), JSON.stringify(dual.study), existingRow.id)
                  .run();
              }
            }
            if (item.story && typeof item.story === "object") {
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
                  .bind(JSON.stringify(item.story), existingRow.id)
                  .run();
              }
            }
          } catch {
            // No interrumpir el arranque si una fila falla
          }
        }
      }
    }

    // Hidratación no destructiva de noticias recientes en D1 que aún no tengan explainer_data/study_data
    try {
      const spainMonthStart = getSpainDateString(-30);
      const missingExpRes = await env.DB.prepare(
        `SELECT * FROM articles
         WHERE kind = 'news' AND published_at >= ?
           AND (explainer_data IS NULL OR length(explainer_data) <= 20 OR study_data IS NULL OR length(study_data) <= 20)
         ORDER BY published_at DESC LIMIT 40`
      )
        .bind(spainMonthStart)
        .all();
      for (const rawRow of missingExpRes.results || []) {
        const norm = normalizeArticleRecord(rawRow);
        const dual = norm ? buildDeterministicDualMode(norm, "normal") : null;
        if (dual) {
          await env.DB.prepare("UPDATE articles SET explainer_data = ?, study_data = ?, has_explainer = 1 WHERE id = ?")
            .bind(JSON.stringify(dual.explainer), JSON.stringify(dual.study), norm.id)
            .run();
        }
      }
    } catch {
      // No interrumpir el arranque
    }

    // Actualización no destructiva de las piezas muestra Tekia (revisión 11)
    for (const [showcaseId, showcasePayload] of Object.entries(CURATED_SHOWCASE_DUAL_MODE)) {
      try {
        const existingRow = await env.DB.prepare(
          "SELECT explainer_data FROM articles WHERE id = ?"
        )
          .bind(showcaseId)
          .first();
        if (!existingRow) continue;
        const curExp = safeJsonParse(existingRow.explainer_data, null);
        if (Number(curExp?.revision || 0) < Number(showcasePayload.explainer.revision || 6)) {
          const nextScript = buildFullExplainerScript(showcasePayload.explainer);
          const hasGeminiRow = await env.DB.prepare(
            "SELECT 1 AS ok FROM story_audio WHERE article_id = ? AND shot_id = 'full' AND provider = 'gemini' LIMIT 1"
          ).bind(showcaseId).first();
          if (hasGeminiRow?.ok) {
            await env.DB.prepare("UPDATE articles SET explainer_data = ?, study_data = ?, has_explainer = 1 WHERE id = ?")
              .bind(
                JSON.stringify(showcasePayload.explainer),
                JSON.stringify(showcasePayload.study),
                showcaseId
              )
              .run();
          } else {
            await env.DB.prepare("UPDATE articles SET explainer_data = ?, study_data = ?, voice_script = ?, has_explainer = 1 WHERE id = ?")
              .bind(
                JSON.stringify(showcasePayload.explainer),
                JSON.stringify(showcasePayload.study),
                nextScript,
                showcaseId
              )
              .run();
          }
        }
      } catch {
        // No interrumpir el arranque si una fila falla
      }
    }

    // Bootstrap idempotente de las piezas iniciales contrastadas de Política y cobertura diaria (sin borrar nada)
    for (const polArticle of [...CURATED_POLITICS_ARTICLES, ...CURATED_DAILY_COVERAGE_ARTICLES]) {
      try {
        const normalizedPol = normalizeArticleRecord(polArticle);
        if (!normalizedPol) continue;
        const existingPol = await env.DB.prepare(
          "SELECT id, kind, explainer_data, politics_data FROM articles WHERE id = ?"
        )
          .bind(normalizedPol.id)
          .first();
        if (!existingPol) {
          await insertArticleIntoD1(env.DB, normalizedPol);
        } else {
          const curExp = safeJsonParse(existingPol.explainer_data, null);
          const curPol = safeJsonParse(existingPol.politics_data, null);
          const needsPolData = normalizedPol.category === "politica" && !curPol;
          const needsKindSync = existingPol.kind !== normalizedPol.kind;
          const needsUpgrade =
            needsPolData ||
            needsKindSync ||
            Number(curExp?.revision || 0) < Number(normalizedPol.explainer?.revision || 1);
          if (needsUpgrade) {
            const hasGeminiRow = await env.DB.prepare(
              "SELECT 1 AS ok FROM story_audio WHERE article_id = ? AND shot_id = 'full' AND provider = 'gemini' LIMIT 1"
            )
              .bind(normalizedPol.id)
              .first();
            if (hasGeminiRow?.ok) {
              await env.DB.prepare(
                "UPDATE articles SET kind = ?, content_type = ?, explainer_data = ?, study_data = ?, politics_data = ?, politics_type_fast = ?, has_explainer = 1 WHERE id = ?"
              )
                .bind(
                  normalizedPol.kind,
                  normalizedPol.kind === "evergreen" ? "curiosidad" : "noticia",
                  JSON.stringify(normalizedPol.explainer),
                  JSON.stringify(normalizedPol.study),
                  normalizedPol.politics ? JSON.stringify(normalizedPol.politics) : null,
                  normalizedPol.politics_type || "",
                  normalizedPol.id
                )
                .run();
            } else {
              const nextScript = buildFullExplainerScript(normalizedPol.explainer);
              await env.DB.prepare(
                "UPDATE articles SET kind = ?, content_type = ?, explainer_data = ?, study_data = ?, politics_data = ?, politics_type_fast = ?, voice_script = ?, has_explainer = 1 WHERE id = ?"
              )
                .bind(
                  normalizedPol.kind,
                  normalizedPol.kind === "evergreen" ? "curiosidad" : "noticia",
                  JSON.stringify(normalizedPol.explainer),
                  JSON.stringify(normalizedPol.study),
                  normalizedPol.politics ? JSON.stringify(normalizedPol.politics) : null,
                  normalizedPol.politics_type || "",
                  nextScript || normalizedPol.voice_script,
                  normalizedPol.id
                )
                .run();
            }
          }
        }
      } catch {
        // No interrumpir el arranque si falla una fila curada
      }
    }

    // Asignación fija en rotación inteligente de las 6 voces Gemini TTS en español
    try {
      for (const [pinnedId, pinnedVoice] of Object.entries(SHOWCASE_VOICE_PINS)) {
        await env.DB.prepare("UPDATE articles SET voice_name = ? WHERE id = ?")
          .bind(pinnedVoice, pinnedId)
          .run();
      }
      const unvoiced = await env.DB.prepare(
        "SELECT id FROM articles WHERE voice_name IS NULL OR voice_name = '' ORDER BY published_at DESC, created_at DESC"
      ).all();
      const rows = unvoiced.results || [];
      if (rows.length > 0) {
        const stmts = rows.map((r, idx) =>
          env.DB.prepare("UPDATE articles SET voice_name = ? WHERE id = ?").bind(
            VOICE_CATALOG[idx % VOICE_CATALOG.length].id,
            r.id
          )
        );
        for (let i = 0; i < stmts.length; i += 40) {
          await env.DB.batch(stmts.slice(i, i + 40));
        }
      }
    } catch {
      // No interrumpir si falla el backfill de voz
    }

    // Backfill único de columnas escalares ligeras (`content_type`, `has_explainer`, `politics_type_fast`, `importance_*`) para Stage 1 sin 503
    // NUNCA convierte noticias viejas (`kind = 'news'`) en curiosidades: sincroniza estrictamente con `kind`.
    try {
      await env.DB.prepare("DROP INDEX IF EXISTS idx_articles_feed_fast").run();
      await env.DB.prepare(
        "CREATE INDEX IF NOT EXISTS idx_articles_feed_fast ON articles (has_explainer, kind, published_at DESC, importance_score DESC)"
      ).run();
    } catch {
      // Non-fatal
    }
    try {
      await env.DB.prepare(
        `UPDATE articles
         SET content_type = CASE WHEN kind = 'evergreen' THEN 'curiosidad' ELSE 'noticia' END,
             has_explainer = CASE WHEN explainer_data IS NOT NULL AND length(explainer_data) > 60 THEN 1 ELSE 0 END,
             politics_type_fast = CASE
               WHEN category = 'politica' THEN COALESCE(NULLIF(json_extract(politics_data, '$.type'), ''), 'espana')
               ELSE ''
             END`
      ).run();

      const impRowsRes = await env.DB.prepare(
        `SELECT id, category, headline, summary_beats, takeaway, source_name, source_url, canonical_url,
                published_at, is_breakthrough, politics_type_fast
         FROM articles
         WHERE importance_reason IS NULL OR importance_reason = ''
         ORDER BY published_at DESC LIMIT 600`
      ).all();
      const impRows = impRowsRes.results || [];
      if (impRows.length > 0) {
        const impStmts = impRows.map((r) => {
          const beats = safeJsonParse(r.summary_beats, []);
          const imp = computeEditorialImportance({
            headline: r.headline,
            summary_beats: Array.isArray(beats) ? beats : [],
            takeaway: r.takeaway,
            category: r.category,
            source_name: r.source_name,
            canonical_url: r.canonical_url || r.source_url,
            published_at: r.published_at,
            politics_type: r.politics_type_fast || "",
          });
          return env.DB.prepare(
            "UPDATE articles SET importance_score = ?, importance_tier = ?, importance_reason = ? WHERE id = ?"
          ).bind(imp.importance_score, imp.importance_tier, imp.importance_reason, r.id);
        });
        for (let i = 0; i < impStmts.length; i += 40) {
          await env.DB.batch(impStmts.slice(i, i + 40));
        }
      }
    } catch {
      // Non-fatal
    }

    // Purgar cualquier audio no-Gemini (sin respaldo robótico en artículos ni en saludos de Ajustes)
    try {
      await env.DB.prepare(
        "DELETE FROM story_audio WHERE provider != 'gemini' OR content_type NOT LIKE '%wav%'"
      ).run();
    } catch {
      // No interrumpir el arranque
    }

    try {
      await env.DB.prepare(
        "INSERT OR REPLACE INTO voice_library_cache (cache_key, payload_json, updated_at) VALUES (?, ?, ?)"
      )
        .bind(DB_SCHEMA_MARKER, JSON.stringify({ version: DB_SCHEMA_MARKER }), new Date().toISOString())
        .run();
    } catch {
      // Non-fatal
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
  if (!raw) return { ...DEFAULT_WEIGHTS };
  const parsed = safeJsonParse(raw, null);
  if (!parsed || typeof parsed !== "object") return { ...DEFAULT_WEIGHTS };
  const explicit = {};
  let positiveCount = 0;
  for (const [k, v] of Object.entries(parsed)) {
    const cat = normalizeCategory(k);
    const num = Number(v);
    if (Number.isFinite(num)) {
      const clamped = Math.max(0, Math.min(100, num));
      explicit[cat] = clamped;
      if (clamped > 0) positiveCount += 1;
    }
  }
  if (positiveCount === 0) {
    return { ...DEFAULT_WEIGHTS };
  }
  // Strict mode: any category omitted from `weights` gets 0 (NOT default weight!)
  const strict = {};
  for (const k of Object.keys(DEFAULT_WEIGHTS)) {
    strict[k] = 0;
  }
  for (const [cat, val] of Object.entries(explicit)) {
    strict[cat] = val;
  }
  return strict;
}

function seededUnitFloat(seedNum, keyStr) {
  let h = (Number(seedNum) | 0) ^ 0x9e3779b9;
  const s = String(keyStr || "");
  for (let i = 0; i < s.length; i += 1) {
    h = Math.imul(h ^ s.charCodeAt(i), 0x85ebca6b);
    h ^= h >>> 13;
  }
  h = Math.imul(h ^ (h >>> 16), 0xc2b2ae35);
  h ^= h >>> 16;
  return ((h >>> 0) + 1) / 4294967298; // strictly inside (0, 1)
}

function rankAndFilterArticles(allItems, params, options = {}) {
  const now = options?.now instanceof Date ? options.now : new Date();
  const { spainToday, spainYesterday } = getSpainDates(now);
  const spainTwoDaysAgo = getSpainDateString(-2, now);
  const spainThreeDaysAgo = getSpainDateString(-3, now);
  const spainWeekStart = getSpainDateString(-7, now);
  const spainMonthStart = getSpainDateString(-30, now);
  const contentMode = normalizeContentMode(params.get("content_mode"));
  const newsRange = normalizeNewsRange(params.get("news_range"));
  const level = normalizeExplanationLevel(params.get("level") || params.get("explanation_level"));
  const weights = parseWeightsParam(params.get("weights"));
  const rawPoliticsTypes = parseListParam(params.get("politics_types"))
    .map((t) => parsePoliticsTypeSlug(t))
    .filter(Boolean);
  const uniquePoliticsTypes = [...new Set(rawPoliticsTypes)];
  const activePoliticsTypes =
    uniquePoliticsTypes.length > 0 && uniquePoliticsTypes.length < VALID_POLITICS_TYPES.size
      ? new Set(uniquePoliticsTypes)
      : null;
  const customTopics = parseListParam(params.get("custom")).map(normalizeText).filter(Boolean);
  const blockedWords = parseListParam(params.get("blocked")).map(normalizeText).filter(Boolean);
  const excludeIds = new Set(parseListParam(params.get("exclude")));
  const dislikedIds = new Set(parseListParam(params.get("disliked")));
  const likedSet = new Set(parseListParam(params.get("liked")));
  const seenSet = new Set(parseListParam(params.get("seen")));
  const seedRaw = Number.parseInt(params.get("seed") || "", 10);
  const useRandomSeed = Number.isFinite(seedRaw) && seedRaw > 0;
  const lastFirstId = String(params.get("last_first") || "").trim();

  const hasPositiveFilter = Object.values(weights).some((v) => v > 0);
  const totalPositiveWeight = Object.values(weights).reduce((s, v) => s + (v > 0 ? v : 0), 0) || 1;

  const passesNonCategoryFilters = (item) => {
    if (excludeIds.has(item.id) || dislikedIds.has(item.id)) return false;
    if (blockedWords.length > 0) {
      const haystack = normalizeText(
        `${item.headline || ""} ${Array.isArray(item.summary_beats) ? item.summary_beats.join(" ") : ""} ${item.takeaway || ""} ${Array.isArray(item.tags) ? item.tags.join(" ") : ""} ${item.category_label || ""} ${item.source_name || ""} ${item.importance_reason || ""} ${item.politics?.type_label || ""}`
      );
      if (blockedWords.some((word) => word && haystack.includes(word))) return false;
    }
    return true;
  };

  const baseEligibleAll = allItems
    .filter(passesNonCategoryFilters)
    .map((item) => decorateArticleContentFields(item, { spainToday, spainYesterday, level }));

  const userEligible = [];
  const hiddenByZeroWeight = [];
  const seenEligibleIds = new Set();
  const seenEligibleTitles = new Set();
  for (const item of baseEligibleAll) {
    const dedupId = String(item.id || "").trim();
    const dedupTitle = normalizeText(item.headline || "");
    if (dedupId && seenEligibleIds.has(dedupId)) continue;
    if (dedupTitle && dedupTitle.length >= 16 && seenEligibleTitles.has(dedupTitle)) continue;
    if (hasPositiveFilter && (weights[item.category] ?? 0) <= 0) {
      if (item.importance_score >= IMPORTANCE_MAJOR_THRESHOLD) {
        hiddenByZeroWeight.push(item);
      }
      continue;
    }
    if (item.category === "politica" && activePoliticsTypes) {
      const pType = normalizePoliticsType(item.politics_type || item.politics?.type);
      if (!activePoliticsTypes.has(pType)) continue;
    }
    if (dedupId) seenEligibleIds.add(dedupId);
    if (dedupTitle && dedupTitle.length >= 16) seenEligibleTitles.add(dedupTitle);
    userEligible.push(item);
  }

  const isStrictNewsItem = (i) => i.kind === "news" && i.content_type === "noticia";
  const isStrictCuriosityItem = (i) =>
    i.kind === "evergreen" &&
    i.content_type === "curiosidad" &&
    !isDisallowedInCuriosities(i).disallowed;

  const isDatedNewsOrBreakthrough = (i) =>
    isStrictNewsItem(i) && /^\d{4}-\d{2}-\d{2}$/.test(i.published_at || "");

  const exactDailyItems = userEligible.filter((i) => isStrictNewsItem(i) && i.published_at === spainYesterday);
  let dailyItems = exactDailyItems;
  let dailyWindowDays = 1;
  // Si el día tiene < 10 piezas únicas en Diarias, amplía la ventana a 2-3 días
  // preservando la fecha original real de publicación de cada pieza (NUNCA repite ni mete Curiosidades).
  if (dailyItems.length < 10) {
    const twoDayItems = userEligible.filter(
      (i) => isDatedNewsOrBreakthrough(i) && i.published_at >= spainTwoDaysAgo && i.published_at <= spainYesterday
    );
    dailyItems = twoDayItems;
    dailyWindowDays = 2;
    if (dailyItems.length < 10) {
      const threeDayItems = userEligible.filter(
        (i) => isDatedNewsOrBreakthrough(i) && i.published_at >= spainThreeDaysAgo && i.published_at <= spainYesterday
      );
      dailyItems = threeDayItems;
      dailyWindowDays = 3;
    }
  }
  const dailyMinDate = dailyWindowDays === 1 ? spainYesterday : dailyWindowDays === 2 ? spainTwoDaysAgo : spainThreeDaysAgo;

  const matchesActiveRange = (i) => {
    if (contentMode === "curiosidades") return false;
    if (contentMode !== "nuevas") return isStrictNewsItem(i);
    if (newsRange === "semanales") {
      return isDatedNewsOrBreakthrough(i) && i.published_at >= spainWeekStart && i.published_at <= spainToday;
    }
    if (newsRange === "mensuales") {
      return isDatedNewsOrBreakthrough(i) && i.published_at >= spainMonthStart && i.published_at <= spainToday;
    }
    return isDatedNewsOrBreakthrough(i) && i.published_at >= dailyMinDate && i.published_at <= spainYesterday;
  };

  const weeklyItems = userEligible.filter(
    (i) => isDatedNewsOrBreakthrough(i) && i.published_at >= spainWeekStart && i.published_at <= spainToday
  );
  const monthlyItems = userEligible.filter(
    (i) => isDatedNewsOrBreakthrough(i) && i.published_at >= spainMonthStart && i.published_at <= spainToday
  );
  const curiosityItems = userEligible.filter(isStrictCuriosityItem);

  const hiddenMajorInRange =
    contentMode === "curiosidades"
      ? []
      : hiddenByZeroWeight
          .filter(matchesActiveRange)
          .sort(
            (a, b) =>
              b.importance_score - a.importance_score ||
              String(b.published_at || "").localeCompare(String(a.published_at || "")) ||
              String(a.id || "").localeCompare(String(b.id || ""))
          );

  const hiddenMajorStories =
    contentMode === "curiosidades"
      ? []
      : hiddenMajorInRange.slice(0, 3).map((item) => ({
          id: item.id,
          headline: item.headline,
          category: item.category,
          category_label: item.category_label || CATEGORY_LABELS[item.category] || "",
          published_at: item.published_at,
          source_name: item.source_name || "",
          importance_score: item.importance_score,
          importance_reason: item.importance_reason || "Noticia destacada de alto impacto",
        }));

  const feedMeta = {
    content_mode: contentMode,
    news_range: newsRange,
    level,
    spain_today: spainToday,
    spain_yesterday: spainYesterday,
    daily_count: dailyItems.length,
    daily_exact_yesterday_count: exactDailyItems.length,
    daily_window_days: dailyWindowDays,
    weekly_count: weeklyItems.length,
    monthly_count: monthlyItems.length,
    curiosities_count: curiosityItems.length,
    total_archive_count: userEligible.length,
    hidden_major_count: contentMode === "curiosidades" ? 0 : hiddenMajorInRange.length,
    hidden_major_stories: contentMode === "curiosidades" ? [] : hiddenMajorStories,
  };

  let eligible = userEligible;
  if (contentMode === "curiosidades") {
    // STRICT curiosidades: SOLO kind==='evergreen' && content_type==='curiosidad', CERO noticias/política actual/hackeos
    eligible = curiosityItems;
  } else if (contentMode === "nuevas") {
    if (newsRange === "semanales") {
      eligible = weeklyItems;
    } else if (newsRange === "mensuales") {
      eligible = monthlyItems;
    } else {
      // STRICT diarias: ONLY news published yesterday in Spain timezone; ZERO filler, ZERO evergreen!
      eligible = dailyItems;
    }
  }

  const newsDates = eligible
    .filter((i) => i.published_at)
    .map((i) => i.published_at)
    .sort()
    .reverse();
  const latestDate = newsDates[0] || eligible[0]?.published_at || spainYesterday;
  const latestTs = latestDate ? Date.parse(`${latestDate}T00:00:00Z`) : now.getTime();

  const scheduleTierProportionally = (tierItems, tierSeedSalt = "") => {
    if (!tierItems.length) return [];
    const buckets = new Map();
    for (const item of tierItems) {
      const isNew = Boolean(item.is_new);
      const rawW = weights[item.category] ?? 0;
      const sharePct = Math.round((rawW / totalPositiveWeight) * 100);
      let reason = `Tu feed: ${item.category_label} (${sharePct} %)`;

      const haystack = normalizeText(
        `${item.headline || ""} ${Array.isArray(item.tags) ? item.tags.join(" ") : ""} ${item.category_label || ""} ${item.takeaway || ""} ${item.source_name || ""} ${item.importance_reason || ""}`
      );
      let topicBoost = 0;
      for (const topic of customTopics) {
        if (haystack.includes(topic)) {
          topicBoost = 25;
          reason = `Coincide con tu tema «${topic}» · ${item.category_label} (${sharePct} %)`;
          break;
        }
      }

      const dateBasis = item.published_at || item.ingested_at;
      const itemTs = Date.parse(`${dateBasis}T00:00:00Z`);
      const ageDays = Number.isFinite(itemTs) ? Math.max(0, (latestTs - itemTs) / 86_400_000) : 5;
      reason = `${item.content_type_label} · ${reason}`;

      const impScore = Number.isFinite(Number(item.importance_score)) ? Number(item.importance_score) : 50;
      const isMajor = impScore >= IMPORTANCE_MAJOR_THRESHOLD;
      const isHigh = impScore >= IMPORTANCE_HIGH_THRESHOLD;
      const impBoost = isMajor ? 40 + (impScore - IMPORTANCE_MAJOR_THRESHOLD) : isHigh ? 18 + (impScore - IMPORTANCE_HIGH_THRESHOLD) * 0.5 : impScore * 0.25;

      const wasSeenBefore = seenSet.has(item.id);
      const inBucketWeight = Math.max(
        1,
        (isNew ? 1.8 : 1.0) +
          (isMajor ? 4.2 : isHigh ? 1.6 : 0) +
          (item.is_breakthrough ? 0.8 : 0) +
          (likedSet.has(item.id) ? 0.5 : 0) +
          (topicBoost > 0 ? 1.5 : 0)
      );
      const randKey = useRandomSeed
        ? Math.pow(seededUnitFloat(seedRaw, `${tierSeedSalt}${item.id}`), 1 / inBucketWeight)
        : impScore * 1_000_000_000 +
          (topicBoost > 0 ? 500_000_000 : 0) +
          (item.is_breakthrough ? 200_000_000 : 0) +
          (Number.isFinite(itemTs) ? Math.round(itemTs / 1000) : 0);

      const enriched = {
        ...item,
        is_new: isNew,
        was_seen: wasSeenBefore,
        score: Math.round((sharePct + topicBoost + impBoost + Math.max(0, 14 - ageDays * 0.4)) * 10) / 10,
        _randKey: randKey,
        reason,
      };
      if (!buckets.has(item.category)) buckets.set(item.category, []);
      buckets.get(item.category).push(enriched);
    }

    for (const list of buckets.values()) {
      list.sort(
        (a, b) =>
          b._randKey - a._randKey ||
          (b.importance_score || 0) - (a.importance_score || 0) ||
          a.id.localeCompare(b.id)
      );
    }

    const tierCombined = [];
    const pickedPerCat = {};
    let pickedTotal = 0;
    while (buckets.size > 0) {
      const activeCats = Array.from(buckets.keys());
      let activeWeightSum = 0;
      for (const c of activeCats) activeWeightSum += Math.max(0.01, weights[c] || 0);

      let maxDef = -1e9;
      const defs = {};
      for (const c of activeCats) {
        const targetRatio = (weights[c] || 0) / activeWeightSum;
        const def = targetRatio * (pickedTotal + 1) - (pickedPerCat[c] || 0);
        defs[c] = def;
        if (def > maxDef) maxDef = def;
      }

      let chosenCat = activeCats[0];
      if (useRandomSeed && activeCats.length > 1) {
        const candidates = activeCats.filter((c) => defs[c] >= maxDef - 0.55);
        if (candidates.length === 1) {
          chosenCat = candidates[0];
        } else {
          const cWeights = candidates.map((c) => Math.max(0.05, defs[c] + 0.65));
          const cSum = cWeights.reduce((a, b) => a + b, 0);
          let roll = seededUnitFloat(seedRaw, `${tierSeedSalt}slot:${pickedTotal}`) * cSum;
          chosenCat = candidates[candidates.length - 1];
          for (let k = 0; k < candidates.length; k += 1) {
            roll -= cWeights[k];
            if (roll <= 0) {
              chosenCat = candidates[k];
              break;
            }
          }
        }
      } else {
        for (const c of activeCats) {
          if (defs[c] > defs[chosenCat]) chosenCat = c;
        }
      }

      const q = buckets.get(chosenCat);
      const nextItem = q.shift();
      if (q.length === 0) buckets.delete(chosenCat);
      pickedPerCat[chosenCat] = (pickedPerCat[chosenCat] || 0) + 1;
      pickedTotal += 1;
      tierCombined.push(nextItem);
    }
    return tierCombined;
  };

  const scheduleProportionally = (tierItems, tierSeedSalt = "") => {
    if (!tierItems.length) return [];
    // Impulso real a importancia editorial: las piezas `major` (>= 78) dentro de la fecha/rango suben arriba
    const majorItems = [];
    const regularItems = [];
    for (const item of tierItems) {
      if ((item.importance_score ?? 50) >= IMPORTANCE_MAJOR_THRESHOLD) {
        majorItems.push(item);
      } else {
        regularItems.push(item);
      }
    }
    if (!majorItems.length) return scheduleTierProportionally(regularItems, tierSeedSalt);
    if (!regularItems.length) return scheduleTierProportionally(majorItems, `${tierSeedSalt}major:`);
    return [
      ...scheduleTierProportionally(majorItems, `${tierSeedSalt}major:`),
      ...scheduleTierProportionally(regularItems, `${tierSeedSalt}rest:`),
    ];
  };

  let combined = [];
  if (contentMode === "curiosidades") {
    combined = scheduleTierProportionally(eligible, `curiosidades:`);
  } else if (contentMode === "nuevas" && (newsRange === "semanales" || newsRange === "mensuales")) {
    // Semanales / Mensuales: ordenadas por fecha original descendente, preservando reparto proporcional dentro de cada día
    const byDate = new Map();
    for (const item of eligible) {
      const dayKey = item.published_at || "0000-00-00";
      if (!byDate.has(dayKey)) byDate.set(dayKey, []);
      byDate.get(dayKey).push(item);
    }
    const sortedDates = Array.from(byDate.keys()).sort((a, b) => b.localeCompare(a));
    for (const dayKey of sortedDates) {
      combined.push(...scheduleProportionally(byDate.get(dayKey), `${newsRange}:${dayKey}:`));
    }
  } else {
    combined = scheduleProportionally(eligible, `${contentMode}:${newsRange}:`);
  }

  // Avoid repeating the previous round's last card as this round's first card (preserving date-desc & freshness tier)
  if (lastFirstId && combined.length >= 2 && combined[0].id === lastFirstId) {
    const firstIsNew = combined[0].is_new;
    const firstDate = combined[0].published_at;
    const lockDate = contentMode === "nuevas" && (newsRange === "semanales" || newsRange === "mensuales");
    let swapIdx = combined.findIndex(
      (it, idx) =>
        idx >= 1 &&
        it.id !== lastFirstId &&
        it.category === combined[0].category &&
        it.is_new === firstIsNew &&
        (!lockDate || it.published_at === firstDate)
    );
    if (swapIdx === -1) {
      swapIdx = combined.findIndex(
        (it, idx) =>
          idx >= 1 &&
          it.id !== lastFirstId &&
          it.is_new === firstIsNew &&
          (!lockDate || it.published_at === firstDate)
      );
    }
    if (swapIdx >= 1) {
      const tmp = combined[0];
      combined[0] = combined[swapIdx];
      combined[swapIdx] = tmp;
    }
  }

  // Decluster adjacent voices ONLY within the SAME category, same freshness tier, and same date (for semanales/mensuales)
  const lockDateForVoice = contentMode === "nuevas" && (newsRange === "semanales" || newsRange === "mensuales");
  for (let i = 1; i < combined.length; i += 1) {
    if (combined[i].voice_name && combined[i].voice_name === combined[i - 1].voice_name) {
      for (let j = i + 1; j < Math.min(i + 8, combined.length); j += 1) {
        if (
          combined[j].category === combined[i].category &&
          combined[j].is_new === combined[i].is_new &&
          (!lockDateForVoice || combined[j].published_at === combined[i].published_at) &&
          combined[j].voice_name !== combined[i - 1].voice_name
        ) {
          const tmp = combined[i];
          combined[i] = combined[j];
          combined[j] = tmp;
          break;
        }
      }
    }
  }

  // Regla estricta sin duplicados en una sola pasada de feed
  const finalUnique = [];
  const finalSeenIds = new Set();
  const finalSeenTitles = new Set();
  for (const item of combined) {
    const did = String(item.id || "").trim();
    const dt = normalizeText(item.headline || "");
    if (did && finalSeenIds.has(did)) continue;
    if (dt && dt.length >= 16 && finalSeenTitles.has(dt)) continue;
    if (did) finalSeenIds.add(did);
    if (dt && dt.length >= 16) finalSeenTitles.add(dt);
    finalUnique.push(item);
  }

  return {
    ordered: finalUnique.map(({ _randKey, ...rest }) => rest),
    latestDate,
    feedMeta,
  };
}

async function handleGetFeed(request, env) {
  const url = new URL(request.url);
  const limitRaw = Number.parseInt(url.searchParams.get("limit") || "10", 10);
  const limit = Number.isFinite(limitRaw) ? Math.max(1, Math.min(30, limitRaw)) : 10;
  const { offset } = decodeCursor(url.searchParams.get("cursor"));
  const requestedContentMode = normalizeContentMode(url.searchParams.get("content_mode"));
  const requestedLevel = normalizeExplanationLevel(
    url.searchParams.get("level") || url.searchParams.get("explanation_level")
  );
  const requestedVoice = VOICE_CATALOG_MAP[String(url.searchParams.get("voice") || "").trim()]?.id || "";
  const levelAudioVersion = buildAudioVersionForLevel(AUDIO_VERSION_CURRENT, requestedLevel);

  let allItems = [];
  let storageMode = "assets";
  let lastRun = null;

  if (env.DB) {
    await ensureDbInitialized(env, url.origin);
    storageMode = "d1";
    // Stage 1: pure scalar columns only via idx_articles_feed_fast (has_explainer, kind, published_at, importance_score) -> <1 ms CPU, ZERO HTTP 503!
    const stage1Where =
      requestedContentMode === "curiosidades"
        ? "WHERE has_explainer = 1 AND kind = 'evergreen' AND content_type = 'curiosidad'"
        : requestedContentMode === "nuevas"
          ? "WHERE has_explainer = 1 AND kind = 'news' AND content_type = 'noticia'"
          : "WHERE has_explainer = 1";
    const lightRes = await env.DB.prepare(
      `SELECT id, kind, content_type, category, headline, published_at, voice_name, is_breakthrough,
              importance_score, importance_tier, importance_reason, politics_type_fast,
              created_at, source_name
       FROM articles
       ${stage1Where}
       ORDER BY published_at DESC, importance_score DESC, created_at DESC
       LIMIT 600`
    ).all();
    allItems = (lightRes.results || []).map((row) => {
      const headline = String(row.headline || "");
      const sourceName = String(row.source_name || "");
      const cat = refineArticleCategory(row.category, headline, "", sourceName);
      const kind = row.kind === "evergreen" ? "evergreen" : "news";
      const contentType =
        row.content_type === "curiosidad" || row.content_type === "noticia"
          ? row.content_type
          : kind === "evergreen"
            ? "curiosidad"
            : "noticia";
      const pType = row.politics_type_fast ? normalizePoliticsType(row.politics_type_fast) : "";
      const impScore = Number.isFinite(Number(row.importance_score))
        ? Math.max(0, Math.min(100, Math.round(Number(row.importance_score))))
        : 50;
      const impTier = ["major", "high", "normal"].includes(String(row.importance_tier || ""))
        ? String(row.importance_tier)
        : importanceTierFromScore(impScore);
      return {
        id: String(row.id || ""),
        kind,
        content_type: contentType,
        category: cat,
        category_label: CATEGORY_LABELS[cat] || "",
        headline: String(row.headline || ""),
        source_name: String(row.source_name || ""),
        published_at: String(row.published_at || ""),
        voice_name: String(row.voice_name || ""),
        is_breakthrough: kind === "evergreen" ? false : Boolean(Number(row.is_breakthrough || 0)),
        importance_score: impScore,
        importance_tier: impTier,
        importance_reason: String(row.importance_reason || ""),
        created_at: String(row.created_at || ""),
        politics_type: cat === "politica" ? pType || "espana" : "",
      };
    });
    lastRun = await env.DB.prepare(
      `SELECT id, trigger_source, scheduled_cron, started_at, finished_at, status, added_count, images_generated, images_pending
       FROM pipeline_runs ORDER BY id DESC LIMIT 1`
    ).first();
  } else {
    const loaded = await loadArchiveFromAssets(env, url.origin);
    const curatedAll = [...CURATED_POLITICS_ARTICLES, ...CURATED_DAILY_COVERAGE_ARTICLES]
      .map(normalizeArticleRecord)
      .filter(Boolean);
    const curatedIds = new Set(curatedAll.map((it) => it.id));
    const remainingLoaded = loaded.items
      .filter((it) => !curatedIds.has(it.id))
      .map((it) => {
        if (Array.isArray(it.explainer?.scenes) && it.explainer.scenes.length >= 3) return it;
        const dual = buildDeterministicDualMode(it, "normal");
        return dual ? { ...it, explainer: dual.explainer, study: dual.study } : it;
      });
    allItems = [...curatedAll, ...remainingLoaded];
    lastRun = await fetchAssetJson(env, url.origin, "/data/status.json");
  }

  const { ordered, latestDate, feedMeta } = rankAndFilterArticles(allItems, url.searchParams);
  let rawSlice = ordered.slice(offset, offset + limit);
  const sliceIds = rawSlice.map((it) => it.id);
  const commentCounts = new Map();
  const levelVariantMap = new Map();
  const voiceAlignmentMap = new Map();
  const legacyAlignmentMap = new Map();

  if (env.DB && sliceIds.length > 0) {
    try {
      const placeholders = sliceIds.map(() => "?").join(",");
      // Stage 2: hydrate full JSON columns ONLY for the exact page slice (<= 30 rows)!
      const fullRowsRes = await env.DB.prepare(
        `SELECT * FROM articles WHERE id IN (${placeholders})`
      )
        .bind(...sliceIds)
        .all();
      const fullById = new Map();
      for (const row of fullRowsRes.results || []) {
        const norm = normalizeArticleRecord(row);
        if (norm) fullById.set(norm.id, norm);
      }
      rawSlice = rawSlice
        .map((rankedItem) => {
          const full = fullById.get(rankedItem.id);
          if (!full) return null;
          return {
            ...full,
            is_new: rankedItem.is_new,
            was_seen: rankedItem.was_seen,
            score: rankedItem.score,
            reason: rankedItem.reason,
            importance_score: full.importance_score ?? rankedItem.importance_score,
            importance_tier: full.importance_tier || rankedItem.importance_tier,
            importance_reason: full.importance_reason || rankedItem.importance_reason,
          };
        })
        .filter(Boolean);

      const queries = [
        env.DB.prepare(
          `SELECT article_id, COUNT(*) AS cnt FROM article_comments
           WHERE deleted_at IS NULL AND article_id IN (${placeholders})
           GROUP BY article_id`
        )
          .bind(...sliceIds)
          .all(),
        env.DB.prepare(
          `SELECT article_id, voice_name, audio_version, script_hash, duration_sec, aligner, match_ratio, scenes_json, words_json
           FROM audio_voice_alignments
           WHERE article_id IN (${placeholders}) AND audio_version = ?`
        )
          .bind(...sliceIds, levelAudioVersion)
          .all(),
      ];
      if (requestedLevel !== "normal") {
        queries.push(
          env.DB.prepare(
            `SELECT article_id, explainer_data, study_data, script_hash
             FROM article_level_variants
             WHERE article_id IN (${placeholders}) AND level = ?`
          )
            .bind(...sliceIds, requestedLevel)
            .all()
        );
      } else {
        queries.push(
          env.DB.prepare(
            `SELECT article_id, voice_name, script_hash, duration_sec, aligner, match_ratio, scenes_json, words_json
             FROM audio_alignments
             WHERE article_id IN (${placeholders})`
          )
            .bind(...sliceIds)
            .all()
        );
      }
      const [cntRes, voiceAlignRes, thirdRes] = await Promise.all(queries);
      for (const r of cntRes.results || []) {
        commentCounts.set(r.article_id, Number(r.cnt || 0));
      }
      for (const r of voiceAlignRes.results || []) {
        const formatted = formatAlignmentRow(r);
        if (formatted) {
          voiceAlignmentMap.set(`${r.article_id}:${r.voice_name}`, formatted);
        }
      }
      if (requestedLevel !== "normal") {
        for (const r of thirdRes.results || []) {
          const exp = safeJsonParse(r.explainer_data, null);
          const stu = safeJsonParse(r.study_data, null);
          if (exp?.scenes?.length && stu) {
            levelVariantMap.set(r.article_id, { explainer: exp, study: stu, script_hash: r.script_hash || "" });
          }
        }
      } else {
        for (const r of thirdRes.results || []) {
          const formatted = formatAlignmentRow(r);
          if (formatted) legacyAlignmentMap.set(r.article_id, formatted);
        }
      }
    } catch {
      // Non-fatal
    }
  }

  const slice = rawSlice.map((item) => {
    let activeExplainer = item.explainer;
    let activeStudy = item.study;
    let levelReady = true;

    if (requestedLevel !== "normal") {
      const storedVariant = levelVariantMap.get(item.id);
      if (storedVariant) {
        activeExplainer = storedVariant.explainer;
        activeStudy = storedVariant.study;
        levelReady = true;
      } else {
        // Immediate faithful deterministic variant so frontend NEVER shows text from another level
        const detVariant = buildLevelVariantDeterministic(item, requestedLevel);
        if (detVariant) {
          activeExplainer = detVariant.explainer;
          activeStudy = detVariant.study;
        }
        levelReady = false;
      }
    }

    const canon = activeExplainer ? buildCanonicalScript(activeExplainer, requestedLevel === "normal" ? item.story : null) : null;
    const effectiveVoice = requestedVoice || item.voice_name || "Kore";
    const voiceAligned = voiceAlignmentMap.get(`${item.id}:${effectiveVoice}`) || null;
    const legacyAligned = requestedLevel === "normal" ? legacyAlignmentMap.get(item.id) || null : null;
    const candidateSync = voiceAligned || (legacyAligned && (!requestedVoice || legacyAligned.voice_name === effectiveVoice) ? legacyAligned : null);
    const validSync = canon && candidateSync && candidateSync.script_hash === canon.scriptHash ? candidateSync : null;
    const normalizedExplainer =
      canon && canon.scenes.length > 0
        ? { ...activeExplainer, level: requestedLevel, scenes: canon.scenes }
        : activeExplainer
          ? { ...activeExplainer, level: requestedLevel }
          : null;
    const normalizedStudy = activeStudy ? { ...activeStudy, level: requestedLevel } : null;

    return {
      ...item,
      explanation_level: requestedLevel,
      level_ready: levelReady,
      explainer: normalizedExplainer,
      study: normalizedStudy,
      audio_sync: validSync,
      comment_count: commentCounts.get(item.id) || 0,
      // 3D characters permanently disabled in feed responses; legacy story_data preserved in D1 without deletion
      story: null,
    };
  });
  const nextOffset = offset + slice.length;
  const hasMore = nextOffset < ordered.length;
  const nextCursor = hasMore ? encodeCursor({ offset: nextOffset, v: 1 }) : null;

  return jsonResponse({
    items: slice,
    next_cursor: nextCursor,
    has_more: hasMore,
    total_count: ordered.length,
    latest_date: latestDate,
    feed_meta: feedMeta,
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
  // Desactivada por defecto en v7.5 para reservar los 10.000 Neurons/día gratuitos a TTS Aura-2 ES y resúmenes.
  if (env.AI && String(env.ENABLE_FLUX_IMAGES || "").toLowerCase() === "true") {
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
    voice_catalog: VOICE_CATALOG.map(({ id, gender, tone, label }) => ({ id, gender, tone, label })),
    voice_rotation: true,
    storage_mode: env.DB ? "d1" : "assets",
    total_articles: 0,
    latest_article_date: "",
    ready_images: 0,
    pending_images: 0,
    video_diagrams_ready: 0,
    tekia_ready: 0,
    tekia_pending: 0,
    text_flashcards_ready: 0,
    both_modes_ready: 0,
    pending_conversion: 0,
    stories_ready: 0,
    stories_pending: 0,
    full_audio_ready: 0,
    full_audio_gemini: 0,
    full_audio_workers_ai: 0,
    priority_queue_count: 0,
    mixed_audio_articles: 0,
    voice_previews_ready: 0,
    password_reset_email: getEmailProviderInfo(env),
    recommendations_email: getRecommendationEmailInfo(env),
    audio_quota_plan: {
      strategy: "Solo voz Gemini TTS (1 audio continuo por pieza, sin respaldo robótico; cola prioritaria si se agota la cuota)",
      pieces_per_day: 15,
      gemini_calls_per_day: 15,
      gemini_free_rpd_approx: 20,
      fits_in_free_tier: true,
      monthly_cost_eur: 0,
    },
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
           SUM(CASE WHEN explainer_data LIKE '%"tekia-short"%' AND explainer_data NOT LIKE '%pregunta-respuesta%' AND explainer_data NOT LIKE '%LA CLAVE%' AND explainer_data NOT LIKE '%CONTEXTO%' THEN 1 ELSE 0 END) AS tekia_ready,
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
    baseStatus.tekia_ready = Number(totals?.tekia_ready || 0);
    baseStatus.tekia_pending = Math.max(0, baseStatus.total_articles - baseStatus.tekia_ready);
    baseStatus.text_flashcards_ready = Number(totals?.text_flashcards_ready || 0);
    baseStatus.both_modes_ready = Number(totals?.both_modes_ready || 0);
    baseStatus.pending_conversion = Math.max(0, baseStatus.total_articles - baseStatus.both_modes_ready);
    baseStatus.stories_ready = Number(totals?.stories_ready || 0);
    baseStatus.stories_pending = Math.max(0, baseStatus.total_articles - baseStatus.stories_ready);
    try {
      const [fullRow, mixedRow, prevRow, prioRow] = await Promise.all([
        env.DB.prepare(
          `SELECT
             COUNT(DISTINCT article_id) AS full_ready,
             COUNT(DISTINCT CASE WHEN provider = 'gemini' THEN article_id END) AS full_gemini,
             COUNT(DISTINCT CASE WHEN provider = 'workers-ai' THEN article_id END) AS full_workers
           FROM story_audio
           WHERE shot_id = 'full' AND article_id != '__voice_preview__'`
        ).first(),
        env.DB.prepare(
          `SELECT COUNT(*) AS cnt FROM (
             SELECT article_id
             FROM story_audio
             WHERE article_id != '__voice_preview__'
             GROUP BY article_id
             HAVING COUNT(DISTINCT content_type) > 1
                 OR COUNT(DISTINCT speaker) > 1
                 OR COUNT(DISTINCT COALESCE(NULLIF(provider, ''), CASE WHEN content_type LIKE '%wav%' THEN 'gemini' ELSE 'workers-ai' END)) > 1
           )`
        ).first(),
        env.DB.prepare(
          "SELECT COUNT(*) AS cnt FROM story_audio WHERE article_id = '__voice_preview__'"
        ).first(),
        env.DB.prepare(
          "SELECT COUNT(*) AS cnt FROM articles WHERE audio_priority_at IS NOT NULL AND audio_priority_at != ''"
        ).first(),
      ]);
      baseStatus.full_audio_ready = Number(fullRow?.full_ready || 0);
      baseStatus.full_audio_gemini = Number(fullRow?.full_gemini || 0);
      baseStatus.full_audio_workers_ai = Number(fullRow?.full_workers || 0);
      baseStatus.gemini_audio_pending = Math.max(0, baseStatus.total_articles - baseStatus.full_audio_gemini);
      baseStatus.priority_queue_count = Number(prioRow?.cnt || 0);
      baseStatus.workers_ai_removed = true;
      baseStatus.mixed_audio_articles = Number(mixedRow?.cnt || 0);
      baseStatus.voice_previews_ready = Number(prevRow?.cnt || 0);
      baseStatus.gemini_reset_spain_time = "~09:00 hora de España";
      try {
        const alignStatRow = await env.DB.prepare(
          "SELECT COUNT(*) AS synced FROM audio_alignments"
        ).first();
        baseStatus.audio_synced_count = Number(alignStatRow?.synced || 0);
        baseStatus.audio_sync_pending = Math.max(0, baseStatus.total_articles - baseStatus.audio_synced_count);
        baseStatus.audio_unaligned_existing = Math.max(0, baseStatus.full_audio_gemini - baseStatus.audio_synced_count);
      } catch {
        baseStatus.audio_synced_count = 0;
        baseStatus.audio_sync_pending = baseStatus.total_articles;
        baseStatus.audio_unaligned_existing = baseStatus.full_audio_gemini;
      }
    } catch {
      // Non-fatal audio stats
    }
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

const REAL_PHOTO_ALLOWED_HOSTS = new Set([
  "upload.wikimedia.org",
  "thumb.wikimedia.org",
  "images-assets.nasa.gov",
  "www.nasa.gov",
  "science.nasa.gov",
  "svs.gsfc.nasa.gov",
  "cdn.britannica.com",
  "www.sciencedaily.com",
  "huggingface.co",
  "github.blog",
  "blog.google",
  "storage.googleapis.com",
]);

function isAllowedRealPhotoUrl(rawUrl) {
  try {
    const u = new URL(String(rawUrl || "").trim());
    if (u.protocol !== "https:") return false;
    const host = u.hostname.toLowerCase();
    if (!REAL_PHOTO_ALLOWED_HOSTS.has(host)) return false;
    const lowerPath = u.pathname.toLowerCase();
    // Reject SVGs (including PNG-rendered SVG thumbnails like foo.svg/960px-foo.svg.png), ICO and GIF
    if (lowerPath.includes(".svg") || /\.(ico|gif)$/i.test(lowerPath)) return false;
    // Check filename/path blacklist only (never hostname, so wikimedia.org is allowed!)
    if (/(?:_logo|logo_|flag_of_|icon_|badge_|placeholder|commons-logo|wikimedia-logo|disambig|gifanimation)/i.test(lowerPath)) return false;
    return true;
  } catch {
    return false;
  }
}

function buildRealPhotoProxyPath(rawUrl) {
  return `/api/real-photo?u=${encodeURIComponent(String(rawUrl || "").trim())}`;
}

function extractRssImageUrl(block) {
  const patterns = [
    /<media:content[^>]*url=["'](https:\/\/[^"']+)["'][^>]*>/i,
    /<media:thumbnail[^>]*url=["'](https:\/\/[^"']+)["'][^>]*>/i,
    /<enclosure[^>]*type=["']image\/(?:jpeg|jpg|png|webp)["'][^>]*url=["'](https:\/\/[^"']+)["'][^>]*>/i,
    /<enclosure[^>]*url=["'](https:\/\/[^"']+)["'][^>]*type=["']image\/(?:jpeg|jpg|png|webp)["'][^>]*>/i,
  ];
  for (const re of patterns) {
    const m = String(block || "").match(re);
    if (m && m[1] && isAllowedRealPhotoUrl(m[1])) {
      return m[1].trim();
    }
  }
  return "";
}

function parsePubDateIso(raw) {
  const today = getSpainDateString(0);
  if (!raw) return today;
  const cleaned = stripXmlText(raw, 80);
  if (/^\d{4}-\d{2}-\d{2}$/.test(cleaned)) return cleaned;
  const ts = Date.parse(cleaned);
  if (Number.isFinite(ts)) return getSpainDateKey(new Date(ts));
  const direct = cleaned.match(/(\d{4}-\d{2}-\d{2})/);
  if (direct) return direct[1];
  return today;
}

function parseHtmlChangelogEntries(htmlText, source) {
  const entries = [];
  const category = normalizeCategory(source.category);
  const sourceName = String(source.name || source.id || "Changelog oficial").trim();
  const baseUrl = String(source.site_url || source.rss_url || "").trim();
  const cleaned = String(htmlText || "")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ");
  const headingRe = /<(h2|h3)[^>]*>([\s\S]*?)<\/\1>([\s\S]{0,900}?)(?=<(?:h2|h3)[^>]*>|$)/gi;
  let m;
  while ((m = headingRe.exec(cleaned)) && entries.length < 4) {
    const title = stripXmlText(m[2], 140);
    const snippet = stripXmlText(m[3], 900);
    if (!title || title.length < 6 || snippet.length < 30) continue;
    if (/^(table of contents|on this page|navigation|changelog|release notes)$/i.test(title)) continue;
    const pubDate = parsePubDateIso(title + " " + snippet);
    const slug = normalizeText(title).replace(/\s+/g, "-").slice(0, 48);
    const canonical = normalizeUrl(`${baseUrl}#${slug}`);
    entries.push({
      raw_title: `${sourceName}: ${title}`.slice(0, 180),
      canonical_url: canonical,
      excerpt: snippet,
      published_at: pubDate,
      source_name: sourceName,
      category,
      category_label: CATEGORY_LABELS[category],
      language: source.language || "en",
    });
  }
  return entries;
}

function extractHighSignalExcerpt(rawInput, maxChars = 1800) {
  const decoded = String(rawInput || "")
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<(?:li|br|p|\/p|\/li|h[1-6]|\/h[1-6]|tr|\/tr)[^>]*>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/\r/g, "");
  const cleanLines = decoded
    .split(/\n+|\s+-\s+(?=[A-Z`])/)
    .map((l) => l.replace(/\s+/g, " ").replace(/^[-*•]\s*/, "").trim())
    .filter((l) => l.length >= 16);
  const full = cleanLines.join("\n").trim();
  if (!full) return "";
  if (full.length <= maxChars) return full;

  const TIER1_RE = /(subagent|nesting|depth|hook|confirm|permission|security|breaking|limit|maximum|quota|pricing|price|cost|token-budget|rate.?limit|sandbox|block|deprecated|removed|require)/gi;
  const TIER2_RE = /(model|api|cli|sdk|agent|tool|mcp|plugin|workflow|remote|diff|session)/gi;
  const UI_MINOR_RE = /(terminal title|mouse click|hover highlight|scroll overflow|color|theme|font|icon|display label|show headless|opt-in.*setting)/i;

  const ranked = cleanLines.map((line, idx) => {
    const t1Matches = new Set((line.match(TIER1_RE) || []).map((m) => m.toLowerCase()));
    const t2Matches = line.match(TIER2_RE) || [];
    let score = t1Matches.size * 10 + Math.min(t2Matches.length * 3, 9);
    if (UI_MINOR_RE.test(line) && t1Matches.size === 0) {
      score -= 8;
    }
    return { line, idx, score };
  });

  ranked.sort((a, b) => (b.score !== a.score ? b.score - a.score : a.idx - b.idx));

  const chosen = [];
  let len = 0;
  for (const item of ranked) {
    const addition = item.line.length + 3;
    if (len + addition > maxChars && chosen.length >= 2) break;
    if (len + addition > maxChars) continue;
    chosen.push(`- ${item.line}`);
    len += addition;
  }
  return chosen.join("\n").slice(0, maxChars).trim();
}

function parseRssOrAtomEntries(xmlText, source) {
  if (source?.parser === "html-changelog" && !/<(item|entry)[\s>]/i.test(xmlText)) {
    return parseHtmlChangelogEntries(xmlText, source);
  }
  const entries = [];
  const isAtom = /<feed[\s>]/i.test(xmlText) && /<entry[\s>]/i.test(xmlText);
  const blockRe = isAtom ? /<entry[\s>][\s\S]*?<\/entry>/gi : /<item[\s>][\s\S]*?<\/item>/gi;
  const category = normalizeCategory(source.category);
  const sourceName = String(source.name || source.id || "Fuente oficial").trim();

  const matches = xmlText.match(blockRe) || [];
  const cleanSourceName = sourceName.replace(/\s*\(Releases\)\s*/i, "").trim();
  for (const block of matches.slice(0, 6)) {
    let rawTitle = stripXmlText(extractXmlTag(block, ["title"]), 200);
    const rawLink = isAtom
      ? extractAtomHref(block)
      : stripXmlText(extractXmlTag(block, ["link", "guid"]), 400);
    const canonical = normalizeUrl(rawLink);
    if (!rawTitle || !canonical) continue;

    // Bare GitHub Release tags like "1.6.4" must carry the product name so the LLM never misattributes them.
    const looksBareVersion = /^v?\d+\.\d+/i.test(rawTitle) || rawTitle.length < 18;
    if (looksBareVersion && cleanSourceName && !normalizeText(rawTitle).includes(normalizeText(cleanSourceName))) {
      rawTitle = `${cleanSourceName}: ${rawTitle}`.slice(0, 200);
    }

    const rawExcerptTag = extractXmlTag(block, ["content:encoded", "summary", "description", "content"]);
    const excerpt = rawExcerptTag.length > 1500
      ? extractHighSignalExcerpt(rawExcerptTag, 1800)
      : stripXmlText(rawExcerptTag, 1400);
    const rawPubTag = extractXmlTag(block, ["pubDate", "published", "updated", "dc:date"]);
    const pubDate = parsePubDateIso(rawPubTag);
    const rssImageUrl = extractRssImageUrl(block);
    const contentKind = ["news", "evergreen", "both"].includes(String(source.content_kind || "").trim().toLowerCase())
      ? String(source.content_kind).trim().toLowerCase()
      : "news";
    entries.push({
      raw_title: rawTitle,
      canonical_url: canonical,
      excerpt,
      published_at: pubDate,
      has_pub_date: Boolean(rawPubTag && stripXmlText(rawPubTag, 80)),
      source_id: String(source.id || "").trim(),
      source_name: sourceName,
      category,
      category_label: CATEGORY_LABELS[category],
      content_kind: contentKind,
      breakthrough_source: Boolean(source.breakthrough_source),
      source_tier: source.source_tier,
      domain_tags: Array.isArray(source.domain_tags) ? source.domain_tags : [],
      bias: String(source.bias || "").trim().toLowerCase(),
      politics_type: String(source.politics_type || "").trim().toLowerCase(),
      site_url: String(source.site_url || "").trim(),
      rss_image_url: rssImageUrl,
    });
  }
  return entries;
}

const CURATED_SHOWCASE_DUAL_MODE = {
  "ia-gemini-helium-antigravity": {
    "explainer": {
      "version": 3,
      "revision": 11,
      "format": "diagram-2d",
      "style": "tekia-short",
      "hook_banner": "2× MÁS RÁPIDO · 40 % MENOS TOKENS",
      "level": "normal",
      "total_duration": 15.6,
      "hook_question": "¿Y si tu agente terminara el doble de rápido gastando 40 % menos tokens?",
      "scenes": [
        {
          "id": "sc1",
          "role": "hook",
          "duration": 3.8,
          "diagram_type": "medidor",
          "is_qualitative": false,
          "badge": "Velocidad real",
          "title": "Gemini Helium acelera hasta 2×",
          "teaches_visually": "Medidor subiendo a 2× cuando la voz dice 'dos', con logos reales de Google, Gemini y Antigravity apareciendo al nombrarlos.",
          "voice_text": "Google lanzó Gemini Helium dentro de Antigravity para ejecutar código hasta dos veces más rápido que un modelo pesado.",
          "subtitle": "Google lanzó Gemini Helium dentro de Antigravity para ejecutar código hasta dos veces más rápido que un modelo pesado.",
          "trigger_word": "dos",
          "focus_id": "m1",
          "callout": "Hasta 2× más rápido ejecutando código",
          "logos": [
            {
              "key": "google",
              "cue_word": "Google"
            },
            {
              "key": "gemini",
              "cue_word": "Gemini"
            },
            {
              "key": "antigravity",
              "cue_word": "Antigravity"
            }
          ],
          "elements": [
            {
              "id": "m1",
              "label": "Velocidad frente a un modelo pesado",
              "value": "2×",
              "num": 88,
              "max_num": 100,
              "from_num": 0,
              "detail": "Ejecuta código hasta el doble de rápido dentro de Antigravity.",
              "group": "right",
              "date": "",
              "x": 50,
              "y": 50,
              "highlight": true,
              "logo": "",
              "cue_word": "dos"
            },
            {
              "id": "m2",
              "label": "Activo en Antigravity",
              "value": "EN VIVO",
              "num": null,
              "detail": "Optimizado para subagentes rápidos sin perder calidad.",
              "group": "right",
              "date": "",
              "x": 50,
              "y": 85,
              "highlight": false,
              "logo": "",
              "cue_word": "Antigravity"
            }
          ],
          "links": []
        },
        {
          "id": "sc2",
          "role": "build",
          "duration": 4.2,
          "diagram_type": "rejilla-puntos",
          "is_qualitative": false,
          "badge": "Ahorro real",
          "title": "54 de cada 100 relecturas fuera",
          "teaches_visually": "Rejilla 10×10 iluminando 54 puntos en coral al decir '54%' y badge '-40 % tokens' al decir '40%'.",
          "voice_text": "Importa por el ahorro real: baja un 54% las relecturas inútiles de archivos y gasta más de un 40% menos tokens de salida.",
          "subtitle": "Importa por el ahorro real: baja un 54% las relecturas inútiles de archivos y gasta más de un 40% menos tokens de salida.",
          "trigger_word": "54%",
          "focus_id": "g1",
          "callout": "-40 % tokens de salida",
          "logos": [
            {
              "key": "gemini",
              "cue_word": "ahorro"
            }
          ],
          "elements": [
            {
              "id": "g1",
              "label": "relecturas inútiles de archivos eliminadas",
              "value": "54 %",
              "num": 54,
              "detail": "Recorta un 54 % las lecturas repetidas de archivos al editar código.",
              "group": "right",
              "date": "",
              "x": 50,
              "y": 50,
              "highlight": true,
              "logo": "",
              "cue_word": "54%"
            },
            {
              "id": "g2",
              "label": "Tokens de salida",
              "value": "-40 %",
              "num": 40,
              "detail": "Iguala puntuaciones punteras gastando más de un 40 % menos tokens de salida.",
              "group": "right",
              "date": "",
              "x": 50,
              "y": 85,
              "highlight": false,
              "logo": "",
              "cue_word": "40%"
            }
          ],
          "links": []
        },
        {
          "id": "sc3",
          "role": "compare",
          "duration": 3.8,
          "diagram_type": "antes-despues-visual",
          "is_qualitative": false,
          "badge": "Control",
          "title": "De potencia fija a 4 niveles",
          "teaches_visually": "Tacha el 1 (potencia fija) y sube el contador a 4 niveles ajustables en Antigravity.",
          "voice_text": "Si construyes con IA, ya no vas a potencia fija: Antigravity ofrece cuatro niveles ajustables de pensamiento según la tarea.",
          "subtitle": "Si construyes con IA, ya no vas a potencia fija: Antigravity ofrece cuatro niveles ajustables de pensamiento según la tarea.",
          "trigger_word": "cuatro",
          "focus_id": "a1",
          "callout": "Subes el esfuerzo solo cuando hace falta",
          "logos": [
            {
              "key": "antigravity",
              "cue_word": "Antigravity"
            }
          ],
          "elements": [
            {
              "id": "b1",
              "label": "Potencia fija para todo",
              "value": "ANTES",
              "num": 1,
              "detail": "Antes pagabas latencia y tokens máximos incluso en cambios sencillos.",
              "group": "left",
              "date": "",
              "x": 50,
              "y": 30,
              "highlight": false,
              "logo": "",
              "cue_word": "fija"
            },
            {
              "id": "a1",
              "label": "niveles ajustables de pensamiento",
              "value": "AHORA · HELIUM",
              "num": 4,
              "from_num": 1,
              "detail": "Antigravity te deja elegir entre cuatro niveles de razonamiento según la dificultad.",
              "group": "right",
              "date": "",
              "x": 50,
              "y": 72,
              "highlight": true,
              "logo": "antigravity",
              "cue_word": "cuatro"
            }
          ],
          "links": []
        },
        {
          "id": "sc4",
          "role": "closing",
          "duration": 3.8,
          "diagram_type": "escena-imagen",
          "is_qualitative": false,
          "badge": "La pregunta",
          "image_url": "/assets/generated/ia-gemini-helium-antigravity.jpg",
          "title": "¿Usas el modelo correcto?",
          "teaches_visually": "Imagen editorial verificada de Gemini Helium con zoom suave, logos Gemini y Antigravity al nombrarlos, y pregunta de cierre completa.",
          "voice_text": "Qué hacer hoy: deja la arquitectura al modelo grande, asigna Helium a tus subagentes de código y ahorra ese 40% de tokens.",
          "subtitle": "Qué hacer hoy: deja la arquitectura al modelo grande, asigna Helium a tus subagentes de código y ahorra ese 40% de tokens.",
          "trigger_word": "subagentes",
          "focus_id": "k1",
          "callout": "Ahorra 40 % tokens en subagentes",
          "logos": [
            {
              "key": "gemini",
              "cue_word": "Helium"
            },
            {
              "key": "antigravity",
              "cue_word": "subagentes"
            }
          ],
          "elements": [
            {
              "id": "k1",
              "label": "¿Sigues usando un modelo gigante para tareas que Helium hace 2× más rápido?",
              "value": "AHORRA 40 % TOKENS",
              "num": 40,
              "detail": "Asigna Helium a subagentes de ejecución y deja el modelo grande para diseñar.",
              "group": "right",
              "date": "",
              "x": 50,
              "y": 50,
              "highlight": true,
              "logo": "",
              "cue_word": "Helium"
            }
          ],
          "links": []
        }
      ]
    },
    "study": {
      "version": 1,
      "level": "normal",
      "summary_sentences": [
        "Google lanzó Gemini Helium dentro de Antigravity para ejecutar código hasta 2× más rápido que un modelo pesado.",
        "Recorta un 54 % las relecturas inútiles de archivos y gasta más de un 40 % menos tokens de salida manteniendo la calidad.",
        "Antigravity permite elegir entre cuatro niveles ajustables de pensamiento en vez de usar siempre potencia fija.",
        "Qué puedes hacer hoy: deja la arquitectura al modelo grande y asigna Helium a tus subagentes de ejecución."
      ],
      "simple_summary": [
        "Helium es un modelo rápido de Gemini hecho para programar sin esperar tanto.",
        "Ahorra un 54 % de relecturas de archivos y más de un 40 % de tokens.",
        "Úsalo en tareas repetitivas y deja el modelo grande para pensar la estrategia."
      ],
      "steps": [
        {
          "scene_id": "sc1",
          "title": "Gemini Helium acelera hasta 2×",
          "body": "Ejecuta flujos de código hasta el doble de rápido dentro de Antigravity.",
          "diagram_type": "medidor",
          "is_qualitative": false,
          "logo": "gemini",
          "elements": [
            {
              "id": "m1",
              "label": "Velocidad Helium",
              "value": "2×",
              "num": 88,
              "max_num": 100,
              "detail": "2× más rápido.",
              "group": "right",
              "x": 50,
              "y": 50,
              "highlight": true,
              "logo": "gemini"
            }
          ],
          "links": []
        },
        {
          "scene_id": "sc2",
          "title": "54 de cada 100 relecturas fuera",
          "body": "Baja un 54 % las relecturas innecesarias y un 40 % los tokens de salida.",
          "diagram_type": "rejilla-puntos",
          "is_qualitative": false,
          "logo": "gemini",
          "elements": [
            {
              "id": "g1",
              "label": "Relecturas eliminadas",
              "value": "54 %",
              "num": 54,
              "detail": "-54 % relecturas.",
              "group": "right",
              "x": 50,
              "y": 50,
              "highlight": true,
              "logo": "gemini"
            }
          ],
          "links": []
        },
        {
          "scene_id": "sc3",
          "title": "4 niveles ajustables",
          "body": "Cambia de potencia fija a cuatro niveles de pensamiento según la dificultad.",
          "diagram_type": "antes-despues-visual",
          "is_qualitative": false,
          "logo": "antigravity",
          "elements": [
            {
              "id": "b1",
              "label": "Potencia fija",
              "value": "ANTES",
              "num": 1,
              "detail": "Esfuerzo único.",
              "group": "left",
              "x": 50,
              "y": 30,
              "highlight": false
            },
            {
              "id": "a1",
              "label": "4 niveles ajustables",
              "value": "AHORA",
              "num": 4,
              "from_num": 1,
              "detail": "Escala según tarea.",
              "group": "right",
              "x": 50,
              "y": 72,
              "highlight": true,
              "logo": "antigravity"
            }
          ],
          "links": []
        }
      ],
      "flashcards": [
        {
          "id": "fc1",
          "tag": "Velocidad",
          "front": "¿Cuánto acelera Gemini Helium en flujos con agentes?",
          "back": "Hasta 2× más rápido en ejecución de código dentro de Antigravity."
        },
        {
          "id": "fc2",
          "tag": "Ahorro",
          "front": "¿Qué dos métricas reduce Helium?",
          "back": "54 % menos relecturas inútiles de archivos y más de un 40 % menos tokens de salida."
        },
        {
          "id": "fc3",
          "tag": "Control",
          "front": "¿Cuántos niveles de pensamiento ofrece?",
          "back": "Cuatro niveles ajustables según la complejidad de la tarea."
        },
        {
          "id": "fc4",
          "tag": "Qué hacer hoy",
          "front": "¿Cómo combinar Helium con un modelo grande?",
          "back": "Deja la arquitectura al modelo grande y asigna Helium a tus subagentes de código."
        }
      ]
    }
  },
  "actualizacion-de-swipe-1-6-4-mejoras-en-la-exper-23f475c5": {
    "explainer": {
      "version": 3,
      "revision": 13,
      "format": "diagram-2d",
      "style": "tekia-short",
      "hook_banner": "SUBAGENTES: DE 10 A 5 NIVELES",
      "level": "normal",
      "total_duration": 15.2,
      "hook_question": "¿Tus subagentes locales superan ahora el nuevo límite de 5 niveles?",
      "scenes": [
        {
          "id": "sc1",
          "role": "hook",
          "duration": 3.8,
          "diagram_type": "antes-despues-visual",
          "is_qualitative": false,
          "badge": "Cambio clave",
          "title": "Límite de subagentes: a la mitad",
          "teaches_visually": "Tacha únicamente el número 10 antiguo y baja en vivo el contador hasta 5 niveles locales con logo Antigravity.",
          "voice_text": "Antigravity CLI 1.6.4 baja a la mitad el máximo de subagentes locales anidados: pasa de diez niveles a solo cinco.",
          "subtitle": "Antigravity CLI 1.6.4 baja a la mitad el máximo de subagentes locales anidados: pasa de diez niveles a solo cinco.",
          "trigger_word": "cinco",
          "focus_id": "a1",
          "callout": "Llamadas desde nivel 5 fallan por límite",
          "logos": [
            {
              "key": "antigravity",
              "cue_word": "Antigravity"
            }
          ],
          "elements": [
            {
              "id": "b1",
              "label": "niveles de subagentes locales",
              "value": "ANTES · MÁXIMO",
              "num": 10,
              "detail": "Antes un agente local podía lanzar subagentes hasta 10 niveles de profundidad.",
              "group": "left",
              "date": "",
              "x": 50,
              "y": 30,
              "highlight": false,
              "logo": "antigravity",
              "cue_word": "diez"
            },
            {
              "id": "a1",
              "label": "niveles de subagentes locales",
              "value": "AHORA · CLI 1.6.4",
              "num": 5,
              "from_num": 10,
              "detail": "A partir de 1.6.4 las llamadas desde nivel 5 fallan por límite de anidamiento.",
              "group": "right",
              "date": "",
              "x": 50,
              "y": 72,
              "highlight": true,
              "logo": "antigravity",
              "cue_word": "cinco"
            }
          ],
          "links": []
        },
        {
          "id": "sc2",
          "role": "build",
          "duration": 3.8,
          "diagram_type": "antes-despues-visual",
          "is_qualitative": false,
          "badge": "Seguridad /plugin",
          "title": "Ya no basta Enter: exige tecla Y",
          "teaches_visually": "Compara antes/ahora real sin cifras inventadas: pulsar Enter tachado -> confirmar explícitamente con tecla Y.",
          "voice_text": "También refuerza permisos: para activar hooks de un plugin ya no vale pulsar Enter, ahora exige confirmar pulsando la tecla Y.",
          "subtitle": "También refuerza permisos: para activar hooks de un plugin ya no vale pulsar Enter, ahora exige confirmar pulsando la tecla Y.",
          "trigger_word": "tecla",
          "focus_id": "a1",
          "callout": "Bloquea además symlinks fuera del workspace",
          "logos": [
            {
              "key": "antigravity",
              "cue_word": "plugin"
            },
            {
              "key": "github",
              "cue_word": "permisos"
            }
          ],
          "elements": [
            {
              "id": "b1",
              "label": "Enter o Ctrl+S accidental",
              "value": "ANTES · RIESGO",
              "num": null,
              "detail": "Un Enter repetido podía confirmar e instalar un plugin con hooks sin querer.",
              "group": "left",
              "date": "",
              "x": 50,
              "y": 30,
              "highlight": false,
              "logo": "",
              "cue_word": "Enter"
            },
            {
              "id": "a1",
              "label": "Confirmar pulsando tecla Y",
              "value": "AHORA · SEGURO",
              "num": null,
              "detail": "El paso de revisión /plugin hooks exige pulsar y/Y explícitamente.",
              "group": "right",
              "date": "",
              "x": 50,
              "y": 72,
              "highlight": true,
              "logo": "antigravity",
              "cue_word": "tecla"
            }
          ],
          "links": []
        },
        {
          "id": "sc3",
          "role": "build",
          "duration": 3.8,
          "diagram_type": "escala-visual",
          "is_qualitative": false,
          "badge": "Límite 20.000 tok",
          "title": "Qué se recorta primero en contexto",
          "teaches_visually": "Barras comparando qué parte del contexto se recorta antes al superar 20.000 tokens.",
          "voice_text": "Y si pasas del presupuesto de 20.000 tokens, primero recorta resúmenes de skills y subagentes antes que tus herramientas MCP.",
          "subtitle": "Y si pasas del presupuesto de 20.000 tokens, primero recorta resúmenes de skills y subagentes antes que tus herramientas MCP.",
          "trigger_word": "20.000",
          "focus_id": "ctx1",
          "callout": "Skills y subagentes salen antes al superar 20.000 tok",
          "logo": "antigravity",
          "elements": [
            {
              "id": "ctx1",
              "label": "Resúmenes de skills y subagentes",
              "value": "1º en salir",
              "num": 100,
              "detail": "Se recortan primero cuando se supera el presupuesto de 20.000 tokens.",
              "highlight": true,
              "logo": "antigravity",
              "cue_word": "skills"
            },
            {
              "id": "ctx2",
              "label": "Instrucciones principales",
              "value": "Se conservan",
              "num": 38,
              "detail": "Las instrucciones clave permanecen más tiempo en el contexto.",
              "highlight": false,
              "cue_word": "tokens"
            }
          ],
          "links": []
        },
        {
          "id": "sc4",
          "role": "closing",
          "duration": 3.8,
          "diagram_type": "cierre",
          "is_qualitative": false,
          "badge": "La pregunta",
          "title": "Revisa antes de actualizar",
          "teaches_visually": "Pregunta directa final sobre la profundidad de tus flujos locales con logos oficiales.",
          "voice_text": "Antes de actualizar hoy a 1.6.4, comprueba si algún script encadena más de cinco subagentes o depende de pulsar Enter en plugins.",
          "subtitle": "Antes de actualizar hoy a 1.6.4, comprueba si algún script encadena más de cinco subagentes o depende de pulsar Enter en plugins.",
          "trigger_word": "cinco",
          "focus_id": "k1",
          "callout": "Fuente oficial: GitHub Releases 1.6.4",
          "logos": [
            {
              "key": "antigravity",
              "cue_word": "1.6.4"
            },
            {
              "key": "github",
              "cue_word": "plugins"
            }
          ],
          "elements": [
            {
              "id": "k1",
              "label": "¿Tus subagentes pasan de 5 niveles? Revísalos hoy antes de subir a 1.6.4.",
              "value": "LÍMITE 10 → 5",
              "num": 5,
              "detail": "Evita errores de profundidad de anidamiento y revisa los permisos de /plugin.",
              "group": "right",
              "date": "",
              "x": 50,
              "y": 50,
              "highlight": true,
              "logo": "antigravity",
              "cue_word": "1.6.4"
            },
            {
              "id": "k2",
              "label": "GitHub Releases",
              "value": "OFICIAL",
              "num": null,
              "detail": "https://github.com/google-antigravity/antigravity-cli/releases/tag/1.6.4",
              "group": "right",
              "date": "",
              "x": 50,
              "y": 50,
              "highlight": false,
              "logo": "github",
              "cue_word": "plugins"
            }
          ],
          "links": []
        }
      ]
    },
    "study": {
      "version": 1,
      "level": "normal",
      "summary_sentences": [
        "Google Antigravity CLI 1.6.4 reduce a la mitad la profundidad máxima de subagentes locales anidados: de 10 a 5 niveles.",
        "En la revisión de hooks de /plugin ya no basta pulsar Enter: ahora exige confirmar explícitamente con la tecla Y.",
        "Además bloquea enlaces simbólicos de reglas fuera del workspace y recorta skills/subagentes antes que herramientas MCP al superar 20.000 tokens.",
        "Qué puedes hacer hoy: revisa tus scripts y enjambres locales para asegurar que no encadenen más de 5 niveles antes de actualizar."
      ],
      "simple_summary": [
        "Antigravity CLI 1.6.4 baja el máximo de subagentes anidados de 10 a 5.",
        "Para activar hooks de plugins ahora tienes que pulsar Y (no sirve Enter).",
        "Protege mejor tus herramientas MCP cuando superas 20.000 tokens."
      ],
      "steps": [
        {
          "scene_id": "sc1",
          "title": "Límite de subagentes: 10 → 5",
          "body": "Las llamadas invoke_subagent en nivel 5 fallan por límite de anidamiento.",
          "diagram_type": "antes-despues-visual",
          "is_qualitative": false,
          "logo": "antigravity",
          "elements": [
            {
              "id": "b1",
              "label": "10 niveles",
              "value": "ANTES",
              "num": 10,
              "detail": "Antiguo límite.",
              "group": "left",
              "x": 50,
              "y": 30,
              "highlight": false
            },
            {
              "id": "a1",
              "label": "5 niveles",
              "value": "AHORA",
              "num": 5,
              "from_num": 10,
              "detail": "Nuevo límite.",
              "group": "right",
              "x": 50,
              "y": 72,
              "highlight": true,
              "logo": "antigravity"
            }
          ],
          "links": []
        },
        {
          "scene_id": "sc2",
          "title": "Hooks de /plugin exigen Y",
          "body": "Evita confirmaciones accidentales con Enter o atajos de envío.",
          "diagram_type": "antes-despues-visual",
          "is_qualitative": false,
          "logo": "antigravity",
          "elements": [
            {
              "id": "b1",
              "label": "Enter accidental",
              "value": "ANTES",
              "num": null,
              "detail": "Permitía Enter.",
              "group": "left",
              "highlight": false
            },
            {
              "id": "a1",
              "label": "Confirmar con Y",
              "value": "AHORA",
              "num": null,
              "detail": "Exige Y.",
              "group": "right",
              "highlight": true,
              "logo": "antigravity"
            }
          ],
          "links": []
        }
      ],
      "flashcards": [
        {
          "id": "fc1",
          "tag": "Límite",
          "front": "¿Cuál es el nuevo máximo de subagentes locales en CLI 1.6.4?",
          "back": "5 niveles de profundidad (antes eran 10)."
        },
        {
          "id": "fc2",
          "tag": "Permisos",
          "front": "¿Qué tecla exige ahora /plugin para confirmar hooks?",
          "back": "La tecla y (o Y); ya no acepta Enter ni Ctrl+S."
        },
        {
          "id": "fc3",
          "tag": "Tokens",
          "front": "¿Qué recorta primero al superar 20.000 tokens de personalizaciones?",
          "back": "Resúmenes de skills, workflows y subagentes antes que las herramientas MCP."
        },
        {
          "id": "fc4",
          "tag": "Acción",
          "front": "¿Qué debes comprobar antes de actualizar?",
          "back": "Que tus flujos locales no encadenen más de 5 subagentes seguidos."
        }
      ]
    }
  },
  "hubble-ayuda-a-descifrar-el-interior-de-haumea-fe800b1f": {
    "explainer": {
      "version": 3,
      "revision": 13,
      "format": "diagram-2d",
      "style": "tekia-short",
      "hook_banner": "UN PLANETA ENANO CON FORMA DE BALÓN",
      "level": "normal",
      "total_duration": 14.0,
      "hook_question": "¿Cómo sabe Hubble qué esconde el interior de Haumea sin viajar hasta allí?",
      "scenes": [
        {
          "id": "sc1",
          "role": "hook",
          "duration": 4.6,
          "diagram_type": "dato-clave",
          "is_qualitative": true,
          "badge": "NASA / Hubble",
          "title": "El telescopio Hubble revela el interior de Haumea",
          "teaches_visually": "Cifra y capas del planeta enano Haumea con el logo oficial de la NASA.",
          "voice_text": "El telescopio espacial Hubble ayudó a descifrar cómo es por dentro Haumea, un planeta enano más allá de Neptuno que gira tan rápido que tiene forma alargada.",
          "subtitle": "El telescopio espacial Hubble ayudó a descifrar cómo es por dentro Haumea, un planeta enano más allá de Neptuno que gira tan rápido que tiene forma alargada.",
          "trigger_word": "Haumea",
          "focus_id": "h1",
          "callout": "Fuente: NASA Science / Hubble",
          "logo": "nasa",
          "elements": [
            {
              "id": "h1",
              "label": "Planeta enano alargado en el cinturón de Kuiper",
              "value": "Haumea",
              "num": null,
              "detail": "Estudiado mediante datos y luz reflejada captada por el telescopio Hubble.",
              "highlight": true,
              "logo": "nasa",
              "cue_word": "Hubble"
            }
          ],
          "links": []
        },
        {
          "id": "sc2",
          "role": "build",
          "duration": 4.6,
          "diagram_type": "red",
          "is_qualitative": true,
          "badge": "Estructura",
          "title": "Cómo se deduce su interior desde la Tierra",
          "teaches_visually": "Red de observación: luz de Hubble, giro rápido, forma y pistas del interior rocoso.",
          "voice_text": "Midiendo cómo varía su brillo al girar y comparándolo con modelos físicos, los astrónomos distinguen su corteza helada de un interior mucho más denso.",
          "subtitle": "Midiendo cómo varía su brillo al girar y comparándolo con modelos físicos, los astrónomos distinguen su corteza helada de un interior mucho más denso.",
          "trigger_word": "brillo",
          "focus_id": "n2",
          "callout": "Datos abiertos de NASA Hubble",
          "elements": [
            {
              "id": "n1",
              "label": "Luz en Hubble",
              "value": "",
              "num": null,
              "detail": "Observaciones del telescopio espacial Hubble.",
              "highlight": false,
              "logo": "nasa",
              "cue_word": "brillo"
            },
            {
              "id": "n2",
              "label": "Interior denso",
              "value": "",
              "num": null,
              "detail": "Las mediciones apuntan a un núcleo mucho más compacto bajo el hielo.",
              "highlight": true,
              "cue_word": "denso"
            },
            {
              "id": "n3",
              "label": "Corteza helada",
              "value": "",
              "num": null,
              "detail": "Capa exterior reflectante detectada en su espectro.",
              "highlight": false,
              "cue_word": "helada"
            },
            {
              "id": "n4",
              "label": "Giro rápido",
              "value": "",
              "num": null,
              "detail": "Su rotación estira la forma del planeta enano.",
              "highlight": false,
              "cue_word": "girar"
            }
          ],
          "links": [
            {
              "from": "n1",
              "to": "n2"
            },
            {
              "from": "n2",
              "to": "n3"
            },
            {
              "from": "n4",
              "to": "n2"
            }
          ]
        },
        {
          "id": "sc3",
          "role": "closing",
          "duration": 4.8,
          "diagram_type": "escena-imagen",
          "is_qualitative": true,
          "badge": "Ciencia abierta",
          "title": "Archivos públicos de Hubble para explorar hoy",
          "teaches_visually": "Imagen verificada de Haumea con cierre y logo NASA.",
          "voice_text": "Lo mejor es que los archivos de Hubble son públicos en NASA Science: cualquiera puede consultar estos datos reales desde casa.",
          "subtitle": "Lo mejor es que los archivos de Hubble son públicos en NASA Science: cualquiera puede consultar estos datos reales desde casa.",
          "trigger_word": "públicos",
          "focus_id": "img1",
          "image_url": "/api/image/hubble-ayuda-a-descifrar-el-interior-de-haumea-fe800b1f",
          "callout": "Datos abiertos en NASA Science",
          "logos": [
            {
              "key": "nasa",
              "cue_word": "NASA"
            }
          ],
          "elements": [
            {
              "id": "img1",
              "label": "Explora datos reales del telescopio Hubble en los archivos abiertos de NASA Science.",
              "value": "QUÉDATE CON ESTO",
              "num": null,
              "detail": "Fuente: NASA Science / Hubble.",
              "highlight": true,
              "logo": "nasa",
              "cue_word": "NASA"
            }
          ],
          "links": []
        }
      ]
    },
    "study": {
      "version": 1,
      "level": "normal",
      "summary_sentences": [
        "Qué pasó: astrónomos usaron datos del telescopio espacial Hubble de la NASA para confirmar que el planeta enano ovalado Haumea (cinturón de Kuiper) tiene un interior diferenciado en capas.",
        "Por qué importa: desmonta la idea de una simple mezcla uniforme de roca y hielo y prueba que mundos helados más allá de Neptuno tienen historia geológica por densidad.",
        "Qué cambia si estudias informática o IA: es un caso real de problema inverso, donde se combinan observaciones indirectas con modelos físicos para deducir una estructura invisible.",
        "Qué puedes hacer hoy: consultar la fuente oficial de NASA Science y explorar sus datasets abiertos de Hubble para practicar modelado con datos científicos reales."
      ],
      "simple_summary": [
        "Haumea es un planeta enano con forma de huevo más allá de Neptuno.",
        "Con datos del telescopio Hubble, la NASA confirmó que no es una masa uniforme: tiene corteza helada, manto y núcleo denso.",
        "Sirve hoy como ejemplo real de cómo usar modelos para deducir lo oculto a partir de datos lejanos."
      ],
      "steps": [
        {
          "scene_id": "sc1",
          "title": "Hubble confirma capas dentro de Haumea",
          "body": "La NASA usó datos del Hubble para confirmar corteza helada, manto distinto y núcleo denso en Haumea.",
          "diagram_type": "capas-corte",
          "is_qualitative": true,
          "logo": "nasa",
          "elements": [
            {
              "id": "l1",
              "label": "Corteza helada",
              "value": "Exterior",
              "num": null,
              "detail": "Superficie helada.",
              "group": "left",
              "x": 35,
              "y": 40,
              "highlight": false
            },
            {
              "id": "l2",
              "label": "Manto distinto",
              "value": "Intermedio",
              "num": null,
              "detail": "Capas por densidad.",
              "group": "left",
              "x": 35,
              "y": 50,
              "highlight": false
            },
            {
              "id": "l3",
              "label": "Núcleo denso",
              "value": "Confirmado",
              "num": null,
              "detail": "Confirmado con Hubble.",
              "group": "right",
              "x": 35,
              "y": 60,
              "highlight": true
            }
          ],
          "links": []
        },
        {
          "scene_id": "sc2",
          "title": "No era una mezcla: evolucionó por dentro",
          "body": "Se asumía roca y hielo mezclados al azar; Hubble prueba una separación interna real por densidad.",
          "diagram_type": "antes-despues-visual",
          "is_qualitative": true,
          "logo": "nasa",
          "elements": [
            {
              "id": "b1",
              "label": "Mezcla al azar",
              "value": "SE PENSABA",
              "num": null,
              "detail": "Hipótesis previa.",
              "group": "left",
              "x": 50,
              "y": 30,
              "highlight": false
            },
            {
              "id": "a1",
              "label": "Capas por densidad",
              "value": "HUBBLE · NASA",
              "num": null,
              "detail": "Hallazgo confirmado.",
              "group": "right",
              "x": 50,
              "y": 72,
              "highlight": true,
              "logo": "nasa"
            }
          ],
          "links": []
        },
        {
          "scene_id": "sc3",
          "title": "Inferir lo oculto desde datos indirectos",
          "body": "Un ejemplo de problema inverso: señal lejana + modelos físicos para deducir estructura interna sin aterrizar.",
          "diagram_type": "linea-tiempo",
          "is_qualitative": true,
          "logo": "nasa",
          "elements": [
            {
              "id": "t1",
              "label": "Señal óptica lejana",
              "value": "Datos",
              "date": "Paso 1",
              "num": null,
              "detail": "Sin sonda aterrizada.",
              "group": "left",
              "x": 50,
              "y": 30,
              "highlight": false
            },
            {
              "id": "t2",
              "label": "Modelos de densidad",
              "value": "Modelo",
              "date": "Paso 2",
              "num": null,
              "detail": "Ajuste físico.",
              "group": "right",
              "x": 50,
              "y": 55,
              "highlight": false,
              "logo": "nasa"
            },
            {
              "id": "t3",
              "label": "Capas confirmadas",
              "value": "Resultado",
              "date": "Paso 3",
              "num": null,
              "detail": "Inferencia indirecta.",
              "group": "right",
              "x": 50,
              "y": 80,
              "highlight": true
            }
          ],
          "links": []
        },
        {
          "scene_id": "sc4",
          "title": "Usa datasets abiertos de NASA y Hubble",
          "body": "Abre el enlace de NASA Science y aprovecha sus archivos abiertos de Hubble para practicar análisis real.",
          "diagram_type": "flujo",
          "is_qualitative": true,
          "logo": "nasa",
          "elements": [
            {
              "id": "f1",
              "label": "Estudio NASA",
              "value": "Fuente",
              "num": null,
              "detail": "Enlace verificado.",
              "group": "left",
              "x": 18,
              "y": 50,
              "highlight": false,
              "logo": "nasa"
            },
            {
              "id": "f2",
              "label": "Archivos Hubble",
              "value": "Abierto",
              "num": null,
              "detail": "Datos reales.",
              "group": "right",
              "x": 50,
              "y": 50,
              "highlight": true,
              "logo": "nasa"
            },
            {
              "id": "f3",
              "label": "Practicar inferencia",
              "value": "Hoy",
              "num": null,
              "detail": "Proyecto real.",
              "group": "right",
              "x": 82,
              "y": 50,
              "highlight": false
            }
          ],
          "links": [
            {
              "from": "f1",
              "to": "f2",
              "label": ""
            },
            {
              "from": "f2",
              "to": "f3",
              "label": ""
            }
          ]
        }
      ],
      "flashcards": [
        {
          "id": "fc1",
          "tag": "Qué pasó",
          "front": "¿Qué confirmó el telescopio Hubble (NASA) sobre Haumea?",
          "back": "Que su interior no es uniforme: está diferenciado en capas (corteza helada, manto y núcleo denso)."
        },
        {
          "id": "fc2",
          "tag": "Por qué importa",
          "front": "¿Por qué sorprendió encontrar un interior en capas tan lejos?",
          "back": "Porque se pensaba que cuerpos del cinturón de Kuiper eran simples mezclas de roca y hielo sin evolución interna."
        },
        {
          "id": "fc3",
          "tag": "Datos/IA",
          "front": "¿Qué paralelismo tiene este hallazgo con la ciencia de datos?",
          "back": "Es un problema inverso: inferir estructura interna oculta combinando observaciones indirectas con modelos."
        },
        {
          "id": "fc4",
          "tag": "Acción hoy",
          "front": "¿Dónde puedes practicar con datos reales similares?",
          "back": "En los archivos públicos y abiertos de Hubble en NASA Science."
        }
      ]
    }
  },
  "dunesday-avengers-doomsday-dune-3-taquilla": {
    "explainer": {
      "version": 3,
      "revision": 11,
      "format": "diagram-2d",
      "style": "tekia-short",
      "hook_banner": "75 M$ VS 20 M$ EN UN SOLO DÍA",
      "level": "normal",
      "total_duration": 15.2,
      "hook_question": "¿Cómo movió Dunesday 95 M$ en preestrenos con una sala exclusiva en juego?",
      "scenes": [
        {
          "id": "sc1",
          "role": "hook",
          "duration": 3.8,
          "diagram_type": "pilas-monedas",
          "is_qualitative": false,
          "badge": "Taquilla real",
          "title": "Avengers Doomsday abrió con 75 M$",
          "teaches_visually": "Pila de monedas cayendo hasta 75 M$ en la palabra '75' con logo Marvel en la palabra 'Marvel'.",
          "voice_text": "El 18 de diciembre de 2026, Avengers Doomsday de Marvel logró 75 millones de dólares solo en preestrenos del jueves en Estados Unidos.",
          "subtitle": "El 18 de diciembre de 2026, Avengers Doomsday de Marvel logró 75 millones de dólares solo en preestrenos del jueves en Estados Unidos.",
          "trigger_word": "75",
          "focus_id": "c1",
          "callout": "Preestrenos del jueves 18 dic 2026 (EE. UU.)",
          "logos": [
            {
              "key": "marvel",
              "cue_word": "Marvel"
            }
          ],
          "elements": [
            {
              "id": "c1",
              "label": "Avengers Doomsday (jueves)",
              "value": "75 M$",
              "num": 75,
              "detail": "Recaudación real en preestrenos del jueves 18 de diciembre de 2026 en EE. UU.",
              "group": "right",
              "date": "",
              "x": 50,
              "y": 50,
              "highlight": true,
              "logo": "marvel",
              "cue_word": "75"
            }
          ],
          "links": []
        },
        {
          "id": "sc2",
          "role": "compare",
          "duration": 4.0,
          "diagram_type": "pilas-monedas",
          "is_qualitative": false,
          "badge": "Cara a cara",
          "title": "75 M$ frente a 20 M$ el mismo día",
          "teaches_visually": "Dos pilas proporcionales (75 M$ Marvel vs 20 M$ Warner Bros) y logo AMC al nombrar el récord diario.",
          "voice_text": "Ese mismo día, llamado Dunesday, Dune Parte Tres de Warner Bros sumó 20 millones: casi cuatro veces menos, pero AMC batió récord diario.",
          "subtitle": "Ese mismo día, llamado Dunesday, Dune Parte Tres de Warner Bros sumó 20 millones: casi cuatro veces menos, pero AMC batió récord diario.",
          "trigger_word": "20",
          "focus_id": "c1",
          "callout": "Récord histórico diario en cines AMC",
          "logos": [
            {
              "key": "amc",
              "cue_word": "AMC"
            }
          ],
          "elements": [
            {
              "id": "c1",
              "label": "Avengers Doomsday",
              "value": "75 M$",
              "num": 75,
              "detail": "Casi 3,75 veces más recaudación inicial que Dune Parte Tres.",
              "group": "left",
              "date": "",
              "x": 30,
              "y": 50,
              "highlight": true,
              "logo": "marvel",
              "cue_word": "Dunesday"
            },
            {
              "id": "c2",
              "label": "Dune Parte Tres",
              "value": "20 M$",
              "num": 20,
              "detail": "Warner Bros sumó 20 millones en el mismo jueves de preestrenos.",
              "group": "right",
              "date": "",
              "x": 70,
              "y": 50,
              "highlight": false,
              "logo": "warnerbros",
              "cue_word": "Warner"
            }
          ],
          "links": []
        },
        {
          "id": "sc3",
          "role": "build",
          "duration": 3.8,
          "diagram_type": "antes-despues-visual",
          "is_qualitative": false,
          "badge": "La jugada",
          "title": "El truco fue IMAX exclusivo",
          "teaches_visually": "Tacha el 0 (Avengers sin IMAX) y sube a 3 semanas exclusivas IMAX de Dune 3 al decir 'tres'.",
          "voice_text": "La clave estratégica: Avengers salió sin salas IMAX, mientras Warner Bros aseguró tres semanas exclusivas en IMAX para Dune Tres.",
          "subtitle": "La clave estratégica: Avengers salió sin salas IMAX, mientras Warner Bros aseguró tres semanas exclusivas en IMAX para Dune Tres.",
          "trigger_word": "tres",
          "focus_id": "a1",
          "callout": "Canal exclusivo = ventaja competitiva",
          "logos": [
            {
              "key": "warnerbros",
              "cue_word": "Warner"
            },
            {
              "key": "imax",
              "cue_word": "IMAX"
            }
          ],
          "elements": [
            {
              "id": "b1",
              "label": "semanas en salas IMAX (Avengers)",
              "value": "MARVEL · SIN IMAX",
              "num": 0,
              "detail": "Avengers Doomsday se estrenó sin acceso a pantallas IMAX.",
              "group": "left",
              "date": "",
              "x": 50,
              "y": 30,
              "highlight": false,
              "logo": "marvel",
              "cue_word": "Avengers"
            },
            {
              "id": "a1",
              "label": "semanas exclusivas en IMAX (Dune 3)",
              "value": "WARNER · IMAX",
              "num": 3,
              "from_num": 0,
              "detail": "Warner Bros aseguró tres semanas exclusivas en pantallas IMAX para Dune Parte Tres.",
              "group": "right",
              "date": "",
              "x": 50,
              "y": 72,
              "highlight": true,
              "logo": "imax",
              "cue_word": "tres"
            }
          ],
          "links": []
        },
        {
          "id": "sc4",
          "role": "closing",
          "duration": 3.6,
          "diagram_type": "escena-imagen",
          "is_qualitative": false,
          "badge": "La pregunta",
          "image_url": "/assets/generated/dunesday-avengers-doomsday-dune-3-taquilla.jpg",
          "title": "¿Tráfico o canal exclusivo?",
          "teaches_visually": "Imagen editorial verificada de Dunesday con zoom suave, logos IMAX y AMC al nombrarlos, y pregunta de cierre completa.",
          "voice_text": "Si lanzas un producto o app de IA, recuerda Dunesday: ganar el canal exclusivo pesa tanto como tener el mayor público inicial.",
          "subtitle": "Si lanzas un producto o app de IA, recuerda Dunesday: ganar el canal exclusivo pesa tanto como tener el mayor público inicial.",
          "trigger_word": "exclusivo",
          "focus_id": "k1",
          "callout": "Distribución > ruido inicial",
          "logos": [
            {
              "key": "imax",
              "cue_word": "canal"
            },
            {
              "key": "amc",
              "cue_word": "público"
            }
          ],
          "elements": [
            {
              "id": "k1",
              "label": "¿Audiencia gigante o canal exclusivo? En productos e IA, la distribución pesa tanto como el tráfico.",
              "value": "LECCIÓN DUNESDAY",
              "num": null,
              "detail": "Incluso ante un rival casi 4× mayor en volumen, asegurar el formato premium gana margen.",
              "group": "right",
              "date": "",
              "x": 50,
              "y": 50,
              "highlight": true,
              "logo": "",
              "cue_word": "Dunesday"
            }
          ],
          "links": []
        }
      ]
    },
    "study": {
      "version": 1,
      "level": "normal",
      "summary_sentences": [
        "El 18 de diciembre de 2026, Avengers Doomsday (Marvel) recaudó 75 M$ en preestrenos del jueves en EE. UU.",
        "Ese mismo día («Dunesday»), Dune Parte Tres (Warner Bros) sumó 20 M$ —casi cuatro veces menos—, pero AMC batió récord diario.",
        "La clave estratégica estuvo en la distribución: Avengers salió sin IMAX y Dune Tres aseguró 3 semanas exclusivas en esas salas.",
        "Qué puedes aplicar: al lanzar una app o producto de IA, asegurar un canal exclusivo pesa tanto como el volumen inicial."
      ],
      "simple_summary": [
        "Avengers Doomsday hizo 75 M$ y Dune Parte Tres 20 M$ el mismo jueves.",
        "Sumados batieron récord diario en los cines AMC.",
        "Dune Tres jugó la carta IMAX exclusiva durante 3 semanas."
      ],
      "steps": [
        {
          "scene_id": "sc1",
          "title": "75 M$ vs 20 M$",
          "body": "Comparativa de preestrenos en el mismo jueves de diciembre.",
          "diagram_type": "pilas-monedas",
          "is_qualitative": false,
          "logo": "marvel",
          "elements": [
            {
              "id": "c1",
              "label": "Avengers",
              "value": "75 M$",
              "num": 75,
              "detail": "Marvel.",
              "group": "left",
              "highlight": true,
              "logo": "marvel"
            },
            {
              "id": "c2",
              "label": "Dune 3",
              "value": "20 M$",
              "num": 20,
              "detail": "Warner Bros.",
              "group": "right",
              "highlight": false,
              "logo": "warnerbros"
            }
          ],
          "links": []
        },
        {
          "scene_id": "sc2",
          "title": "3 semanas exclusivas IMAX",
          "body": "Distribución premium asegurada por Warner Bros.",
          "diagram_type": "antes-despues-visual",
          "is_qualitative": false,
          "logo": "imax",
          "elements": [
            {
              "id": "b1",
              "label": "0 semanas IMAX",
              "value": "AVENGERS",
              "num": 0,
              "detail": "Sin IMAX.",
              "group": "left",
              "highlight": false
            },
            {
              "id": "a1",
              "label": "3 semanas IMAX",
              "value": "DUNE 3",
              "num": 3,
              "from_num": 0,
              "detail": "Exclusiva IMAX.",
              "group": "right",
              "highlight": true,
              "logo": "imax"
            }
          ],
          "links": []
        }
      ],
      "flashcards": [
        {
          "id": "fc1",
          "tag": "Taquilla",
          "front": "¿Cuánto recaudó Avengers Doomsday en preestrenos el 18 dic 2026?",
          "back": "75 millones de dólares en EE. UU."
        },
        {
          "id": "fc2",
          "tag": "Comparativa",
          "front": "¿Cuánto sumó Dune Parte Tres ese mismo jueves?",
          "back": "20 millones de dólares (casi cuatro veces menos)."
        },
        {
          "id": "fc3",
          "tag": "Estrategia",
          "front": "¿Qué canal exclusivo aseguró Warner Bros para Dune Tres?",
          "back": "3 semanas exclusivas en salas IMAX."
        },
        {
          "id": "fc4",
          "tag": "Lección",
          "front": "¿Qué enseñanza deja Dunesday para productos digitales e IA?",
          "back": "Asegurar un canal de distribución exclusivo pesa tanto como el tamaño del lanzamiento."
        }
      ]
    }
  },
  "ia-en-juegos-de-guerra-modelos-de-lenguaje-como--079ee172": {
    "explainer": {
      "version": 3,
      "revision": 13,
      "format": "diagram-2d",
      "style": "tekia-short",
      "hook_banner": "UN LLM QUE CITA LA REGLA ANTES DE ACTUAR",
      "level": "normal",
      "total_duration": 14.4,
      "hook_question": "¿Cómo auditas las decisiones de un agente LLM que lee reglas reales?",
      "scenes": [
        {
          "id": "sc1",
          "role": "hook",
          "duration": 4.8,
          "diagram_type": "antes-despues-visual",
          "is_qualitative": true,
          "badge": "arXiv 2612.35591",
          "title": "De guiones rígidos a reglas citadas en texto",
          "teaches_visually": "Contraste directo entre fuerzas preprogramadas y un LLM que cita cláusulas reales.",
          "voice_text": "El estudio arXiv 2612.35591 cambia guiones rígidos en juegos de guerra por un modelo de lenguaje que lee doctrina y cita la cláusula antes de mover.",
          "subtitle": "El estudio arXiv 2612.35591 cambia guiones rígidos en juegos de guerra por un modelo de lenguaje que lee doctrina y cita la cláusula antes de mover.",
          "trigger_word": "doctrina",
          "focus_id": "a1",
          "callout": "Fuente: arXiv cs.AI · 2612.35591",
          "logo": "arxiv",
          "elements": [
            {
              "id": "b1",
              "label": "Reglas fijas preprogramadas sin razonar",
              "value": "ANTES",
              "num": null,
              "detail": "Guiones rígidos que no leen documentos nuevos.",
              "highlight": false,
              "cue_word": "guiones"
            },
            {
              "id": "a1",
              "label": "LLM que lee doctrina y cita cada cláusula",
              "value": "AHORA",
              "num": null,
              "detail": "Cada acción queda justificada frente a la norma.",
              "highlight": true,
              "logo": "arxiv",
              "cue_word": "doctrina"
            }
          ],
          "links": []
        },
        {
          "id": "sc2",
          "role": "build",
          "duration": 4.8,
          "diagram_type": "red",
          "is_qualitative": true,
          "badge": "Arquitectura",
          "title": "Mando en dos capas auditables",
          "teaches_visually": "Red de 4 nodos mostrando decisión, terreno real, cita en JSON y ejecución.",
          "voice_text": "El sistema divide la tarea en dos niveles: primero razona sobre el terreno real y después emite la orden citando la norma exacta.",
          "subtitle": "El sistema divide la tarea en dos niveles: primero razona sobre el terreno real y después emite la orden citando la norma exacta.",
          "trigger_word": "niveles",
          "focus_id": "w2",
          "callout": "Solo probado a escala de pelotón en banco interno",
          "elements": [
            {
              "id": "w1",
              "label": "Doctrina escrita",
              "value": "",
              "num": null,
              "detail": "Normas en lenguaje natural.",
              "highlight": false,
              "logo": "arxiv",
              "cue_word": "norma"
            },
            {
              "id": "w2",
              "label": "Capa de decisión",
              "value": "",
              "num": null,
              "detail": "Razona sobre terreno y cita la regla aplicable.",
              "highlight": true,
              "cue_word": "niveles"
            },
            {
              "id": "w3",
              "label": "Terreno real",
              "value": "",
              "num": null,
              "detail": "Contexto geoespacial del escenario.",
              "highlight": false,
              "cue_word": "terreno"
            },
            {
              "id": "w4",
              "label": "Orden auditable",
              "value": "",
              "num": null,
              "detail": "Acción trazable lista para revisar.",
              "highlight": false,
              "cue_word": "orden"
            }
          ],
          "links": [
            {
              "from": "w1",
              "to": "w2"
            },
            {
              "from": "w3",
              "to": "w2"
            },
            {
              "from": "w2",
              "to": "w4"
            }
          ]
        },
        {
          "id": "sc3",
          "role": "closing",
          "duration": 4.8,
          "diagram_type": "cierre",
          "is_qualitative": true,
          "badge": "Patrón útil hoy",
          "title": "Copia este patrón en tus propios agentes",
          "teaches_visually": "Idea práctica con el logo oficial de arXiv.",
          "voice_text": "Para tus propios proyectos de IA, copia el patrón: separa decisión y ejecución y obliga al modelo a citar la regla en JSON antes de actuar.",
          "subtitle": "Para tus propios proyectos de IA, copia el patrón: separa decisión y ejecución y obliga al modelo a citar la regla en JSON antes de actuar.",
          "trigger_word": "JSON",
          "focus_id": "k1",
          "callout": "Separa decisión y ejecución con citas trazables",
          "logo": "arxiv",
          "elements": [
            {
              "id": "k1",
              "label": "Obliga a tu agente a citar la regla exacta en JSON antes de ejecutar una acción",
              "value": "QUÉDATE CON ESTO",
              "num": null,
              "detail": "Fuente: arXiv cs.AI 2612.35591.",
              "highlight": true,
              "logo": "arxiv",
              "cue_word": "JSON"
            }
          ],
          "links": []
        }
      ]
    },
    "study": {
      "version": 1,
      "level": "normal",
      "summary_sentences": [
        "Qué pasó: el estudio arXiv 2612.35591 (cs.AI) reemplaza guiones rígidos en juegos de guerra tácticos por un LLM que lee doctrina en texto plano y cita cláusulas al mover.",
        "Por qué importa: combina razonamiento geoespacial sobre terreno real con una jerarquía de mando de dos niveles, logrando decisiones justificables en lugar de reglas fijas.",
        "Qué cambia si programas con IA: ofrece un patrón directo para agentes auditables (separar capa de decisión/ejecución y exigir la cláusula citada antes de actuar).",
        "Límite y qué hacer hoy: solo se ha probado a nivel de pelotón en banco interno; hoy puedes leer el paper 2612.35591 y añadir un campo de cita verificable en el JSON de tus agentes."
      ],
      "simple_summary": [
        "El estudio arXiv 2612.35591 usa una IA para jugar simulaciones tácticas leyendo reglas en texto y citando por qué hace cada jugada.",
        "Divide el mando en 2 niveles y cruza el texto con el mapa real, un patrón muy útil para hacer agentes de IA auditables.",
        "Límite claro: solo se ha probado en grupos pequeños (pelotón), pero hoy puedes copiar su idea de exigir citas en tus agentes."
      ],
      "steps": [
        {
          "scene_id": "sc1",
          "title": "LLM que lee doctrina y cita cláusulas",
          "body": "El paper arXiv 2612.35591 sustituye guiones rígidos por un LLM que justifica cada acción citando doctrina.",
          "diagram_type": "antes-despues-visual",
          "is_qualitative": true,
          "logo": "arxiv",
          "elements": [
            {
              "id": "b1",
              "label": "Guiones rígidos",
              "value": "ANTES",
              "num": null,
              "detail": "Reglas fijas.",
              "group": "left",
              "x": 50,
              "y": 30,
              "highlight": false
            },
            {
              "id": "a1",
              "label": "Lee doctrina y cita cláusulas",
              "value": "ARXIV · LLM",
              "num": null,
              "detail": "Acción justificada.",
              "group": "right",
              "x": 50,
              "y": 72,
              "highlight": true,
              "logo": "arxiv"
            }
          ],
          "links": []
        },
        {
          "scene_id": "sc2",
          "title": "Doctrina + mapa real + mando en 2 niveles",
          "body": "Cruza texto doctrinal con terreno geoespacial real mediante una jerarquía de mando en dos niveles.",
          "diagram_type": "flujo",
          "is_qualitative": true,
          "logo": "arxiv",
          "elements": [
            {
              "id": "f1",
              "label": "Doctrina texto",
              "value": "Reglas",
              "num": null,
              "detail": "Entrada.",
              "group": "left",
              "x": 18,
              "y": 50,
              "highlight": false,
              "logo": "arxiv"
            },
            {
              "id": "f2",
              "label": "Terreno real",
              "value": "Mapa",
              "num": null,
              "detail": "Geoespacial.",
              "group": "right",
              "x": 50,
              "y": 50,
              "highlight": false
            },
            {
              "id": "f3",
              "label": "Mando 2 niveles",
              "value": "Jerarquía",
              "num": null,
              "detail": "Ejecución.",
              "group": "right",
              "x": 82,
              "y": 50,
              "highlight": true
            }
          ],
          "links": [
            {
              "from": "f1",
              "to": "f2",
              "label": ""
            },
            {
              "from": "f2",
              "to": "f3",
              "label": ""
            }
          ]
        },
        {
          "scene_id": "sc3",
          "title": "Sin citas vs agente auditable en 2 capas",
          "body": "Separar estrategia/ejecución y exigir citas convierte un agente opaco en un sistema auditable.",
          "diagram_type": "comparativa",
          "is_qualitative": true,
          "logo": "arxiv",
          "elements": [
            {
              "id": "c1",
              "label": "Agente único sin citas",
              "value": "OPACO",
              "num": null,
              "detail": "Difícil de depurar.",
              "group": "left",
              "x": 28,
              "y": 50,
              "highlight": false
            },
            {
              "id": "c2",
              "label": "2 capas con citas",
              "value": "AUDITABLE",
              "num": null,
              "detail": "Rastro claro.",
              "group": "right",
              "x": 72,
              "y": 50,
              "highlight": true,
              "logo": "arxiv"
            }
          ],
          "links": []
        },
        {
          "scene_id": "sc4",
          "title": "Límite real: solo nivel de pelotón",
          "body": "Solo probado a nivel de pelotón en banco interno. Acción hoy: exige citas verificables en el JSON de tus agentes.",
          "diagram_type": "antes-despues-visual",
          "is_qualitative": true,
          "logo": "arxiv",
          "elements": [
            {
              "id": "q1",
              "label": "¿Escala validada hasta ahora?",
              "value": "LÍMITE REAL",
              "num": null,
              "detail": "Banco interno.",
              "group": "left",
              "x": 50,
              "y": 30,
              "highlight": false
            },
            {
              "id": "a1",
              "label": "Solo nivel pelotón · Exige citas",
              "value": "QUÉ HACER HOY",
              "num": null,
              "detail": "Patrón práctico.",
              "group": "right",
              "x": 50,
              "y": 70,
              "highlight": true,
              "logo": "arxiv"
            }
          ],
          "links": []
        }
      ],
      "flashcards": [
        {
          "id": "fc1",
          "tag": "Qué pasó",
          "front": "¿Qué hace el sistema del estudio arXiv 2612.35591?",
          "back": "Sustituye guiones rígidos por un LLM que lee doctrina en texto plano y cita cláusulas concretas al mover."
        },
        {
          "id": "fc2",
          "tag": "Arquitectura",
          "front": "¿Cómo estructura las decisiones sobre terreno real?",
          "back": "Combina razonamiento geoespacial con una jerarquía de mando de dos niveles."
        },
        {
          "id": "fc3",
          "tag": "Límite real",
          "front": "¿Hasta qué escala se ha probado el paper?",
          "back": "Únicamente a nivel de pelotón en un banco de pruebas interno."
        },
        {
          "id": "fc4",
          "tag": "Acción hoy",
          "front": "¿Qué patrón práctico puedes copiar en tus propios agentes?",
          "back": "Dividir decisión/ejecución en dos capas y obligar al modelo a citar la regla en JSON antes de actuar."
        }
      ]
    }
  },
  "github-disena-un-agente-de-datos-que-aprende-ent-a4b0cfc6": {
    "explainer": {
      "version": 3,
      "revision": 12,
      "format": "diagram-2d",
      "style": "tekia-short",
      "hook_banner": "ESTE AGENTE APRENDE DE SUS ERRORES",
      "level": "normal",
      "total_duration": 14.8,
      "hook_question": "¿Cómo logra Qubot responder antes sin rebuscar meses de historial cada vez?",
      "scenes": [
        {
          "id": "sc1",
          "role": "hook",
          "duration": 4.8,
          "diagram_type": "escala-visual",
          "is_qualitative": true,
          "badge": "Esquema",
          "title": "Menos trabajo repetido en cada consulta",
          "teaches_visually": "Barras comparativas entre rebuscar meses de historial y reutilizar contexto guardado por Qubot con logo de GitHub.",
          "voice_text": "GitHub creó Qubot, un agente de datos basado en Copilot que revisa sus propios errores en un ciclo aparte y guarda contexto reutilizable.",
          "subtitle": "GitHub creó Qubot, un agente de datos basado en Copilot que revisa sus propios errores en un ciclo aparte y guarda contexto reutilizable.",
          "trigger_word": "Qubot",
          "focus_id": "b2",
          "callout": "Fuente: GitHub Blog — AI & ML",
          "logo": "github",
          "elements": [
            {
              "id": "b1",
              "label": "Consulta clásica (meses)",
              "value": "Más carga",
              "num": 100,
              "detail": "Volver a rastrear meses de historial en cada pregunta parecida.",
              "highlight": false,
              "cue_word": "GitHub"
            },
            {
              "id": "b2",
              "label": "Qubot (contexto guardado)",
              "value": "Menos carga",
              "num": 22,
              "detail": "Reutiliza artefactos generados al analizar sus propios errores aparte.",
              "highlight": true,
              "logo": "github",
              "cue_word": "Qubot"
            }
          ],
          "links": []
        },
        {
          "id": "sc2",
          "role": "compare",
          "duration": 5.0,
          "diagram_type": "antes-despues-visual",
          "is_qualitative": true,
          "badge": "Antes / Ahora",
          "title": "Sin rebuscar meses en cada petición",
          "teaches_visually": "Contraste visual entre rastrear todo el historial cada vez y reutilizar el aprendizaje previo.",
          "voice_text": "Antes cada consulta repetida volvía a rastrear meses de historial. Ahora aprende en segundo plano y reduce demoras y costes.",
          "subtitle": "Antes cada consulta repetida volvía a rastrear meses de historial. Ahora aprende en segundo plano y reduce demoras y costes.",
          "trigger_word": "costes",
          "focus_id": "a1",
          "callout": "Menos latencia y menos tokens repetidos",
          "logo": "github",
          "elements": [
            {
              "id": "b1",
              "label": "Rebuscar meses de historial en cada petición",
              "value": "ANTES",
              "num": null,
              "detail": "Más espera y mayor coste en cada pregunta parecida.",
              "group": "left",
              "highlight": false,
              "cue_word": "meses"
            },
            {
              "id": "a1",
              "label": "Aprende de logs aparte y responde antes",
              "value": "AHORA",
              "num": null,
              "detail": "Usa artefactos de contexto generados de forma asíncrona.",
              "group": "right",
              "highlight": true,
              "logo": "github",
              "cue_word": "segundo"
            }
          ],
          "links": []
        },
        {
          "id": "sc3",
          "role": "closing",
          "duration": 5.0,
          "diagram_type": "cierre",
          "is_qualitative": true,
          "badge": "Úsalo hoy",
          "title": "Saca el análisis de logs de tu bucle principal",
          "teaches_visually": "Idea práctica final con el logo oficial de GitHub.",
          "voice_text": "Si construyes agentes, copia esa idea hoy: procesa los registros y errores en un proceso asíncrono para que tu agente mejore sin hacerse lento.",
          "subtitle": "Si construyes agentes, copia esa idea hoy: procesa los registros y errores en un proceso asíncrono para que tu agente mejore sin hacerse lento.",
          "trigger_word": "asíncrono",
          "focus_id": "k1",
          "callout": "Procesa logs fuera de la inferencia principal",
          "logo": "github",
          "elements": [
            {
              "id": "k1",
              "label": "Saca los logs a un bucle asíncrono y reutiliza el contexto generado",
              "value": "QUÉDATE CON ESTO",
              "num": null,
              "detail": "Fuente: GitHub Blog — AI & ML (22 dic 2026).",
              "highlight": true,
              "logo": "github",
              "cue_word": "asíncrono"
            }
          ],
          "links": []
        }
      ]
    },
    "study": {
      "version": 1,
      "simple_summary": [
        "GitHub presentó Qubot, un agente interno de datos basado en Copilot.",
        "En lugar de revisar meses de historial en cada pregunta, analiza sus fallos en un proceso aparte.",
        "Ese proceso crea contexto reutilizable para responder más rápido y barato.",
        "La idea sirve para cualquier agente de IA que construyas hoy."
      ],
      "summary_sentences": [
        "Qubot es el agente de analítica de GitHub basado en Copilot que responde preguntas sobre su almacén de datos.",
        "Su clave técnica está en aprender de errores pasados mediante un bucle secundario que corre fuera de cada consulta.",
        "Así evita repetir búsquedas largas sobre meses de historial y baja tanto la latencia como el coste por petición.",
        "Para quienes estudian informática o crean agentes, el patrón es directo: guarda resúmenes de fallos como contexto reutilizable."
      ],
      "steps": [
        {
          "title": "Qubot procesa errores fuera de la consulta",
          "text": "Separa la respuesta en tiempo real del análisis de logs y fallos.",
          "diagram_type": "escala-visual"
        },
        {
          "title": "Sin rebuscar meses en cada petición",
          "text": "Aprender en segundo plano reduce esperas y costes repetidos.",
          "diagram_type": "antes-despues-visual"
        },
        {
          "title": "Qué puedes copiar hoy",
          "text": "Diseña una tarea asíncrona que resuma errores y actualice el contexto de tu agente.",
          "diagram_type": "cierre"
        }
      ],
      "flashcards": [
        {
          "id": "fc1",
          "tag": "Qué pasó",
          "front": "¿Qué es Qubot?",
          "back": "El agente interno de datos de GitHub basado en Copilot que aprende de errores entre peticiones."
        },
        {
          "id": "fc2",
          "tag": "Por qué importa",
          "front": "¿Qué problema evita?",
          "back": "Volver a rastrear meses de historial en cada consulta repetida, ahorrando tiempo y coste."
        },
        {
          "id": "fc3",
          "tag": "Acción hoy",
          "front": "¿Qué patrón puedes aplicar en tus agentes?",
          "back": "Analizar logs y errores en un bucle asíncrono fuera de la inferencia principal."
        }
      ]
    }
  },
  "ciencia-tardigrados-supervivencia-marte": {
    "explainer": {
      "version": 3,
      "revision": 12,
      "format": "diagram-2d",
      "style": "tekia-short",
      "hook_banner": "1.000 AÑOS VIVOS EN MARTE",
      "level": "normal",
      "total_duration": 14.4,
      "hook_question": "¿Cómo puede un animal microscópico aguantar más de un milenio en Marte?",
      "scenes": [
        {
          "id": "sc1",
          "role": "hook",
          "duration": 4.6,
          "diagram_type": "dato-clave",
          "is_qualitative": false,
          "badge": "Estudio Astrobiology",
          "title": "Más de 1.000 años en estado latente",
          "teaches_visually": "Contador en vivo subiendo hasta 1.000 años según el estudio de Penn State.",
          "voice_text": "Un estudio de Penn State calcula que los tardígrados podrían sobrevivir más de 1.000 años en Marte en estado latente si quedan protegidos.",
          "subtitle": "Un estudio de Penn State calcula que los tardígrados podrían sobrevivir más de 1.000 años en Marte en estado latente si quedan protegidos.",
          "trigger_word": "1.000",
          "focus_id": "d1",
          "callout": "Fuente: Penn State / Astrobiology",
          "elements": [
            {
              "id": "d1",
              "label": "Supervivencia estimada bajo protección",
              "value": "1.000 años",
              "num": 1000,
              "detail": "Estimación del estudio publicado en Astrobiology (ScienceDaily, 18 dic 2026).",
              "highlight": true,
              "cue_word": "1.000"
            }
          ],
          "links": []
        },
        {
          "id": "sc2",
          "role": "compare",
          "duration": 5.0,
          "diagram_type": "escala-visual",
          "is_qualitative": true,
          "badge": "Esquema",
          "title": "El escudo del suelo decide su supervivencia",
          "teaches_visually": "Barras proporcionales comparando resistencia bajo escudo del suelo frente a exposición directa a luz UV.",
          "voice_text": "Pero hay una condición crítica: sin escudo frente a la luz ultravioleta y los minerales reactivos del suelo, su supervivencia cae en picado.",
          "subtitle": "Pero hay una condición crítica: sin escudo frente a la luz ultravioleta y los minerales reactivos del suelo, su supervivencia cae en picado.",
          "trigger_word": "ultravioleta",
          "focus_id": "s1",
          "callout": "La radiación UV y el suelo reactivo son el límite",
          "elements": [
            {
              "id": "s1",
              "label": "Con escudo frente a UV",
              "value": "+1.000 años",
              "num": 100,
              "detail": "Estimación de Penn State en estado latente bajo protección.",
              "highlight": true,
              "cue_word": "supervivencia"
            },
            {
              "id": "s2",
              "label": "Expuestos a luz UV",
              "value": "Cae rápido",
              "num": 16,
              "detail": "Sin escudo, la luz UV y minerales reactivos reducen su resistencia.",
              "highlight": false,
              "cue_word": "ultravioleta"
            }
          ],
          "links": []
        },
        {
          "id": "sc3",
          "role": "closing",
          "duration": 4.8,
          "diagram_type": "escena-imagen",
          "is_qualitative": true,
          "badge": "Protección planetaria",
          "title": "Por qué esterilizan cada sonda espacial",
          "teaches_visually": "Imagen verificada de tardígrados en Marte con la conclusión sobre protección planetaria.",
          "voice_text": "Por eso cada sonda que viaja a Marte se esteriliza a fondo: un organismo diminuto de la Tierra podría contaminar el planeta durante siglos.",
          "subtitle": "Por eso cada sonda que viaja a Marte se esteriliza a fondo: un organismo diminuto de la Tierra podría contaminar el planeta durante siglos.",
          "trigger_word": "sonda",
          "focus_id": "img1",
          "image_url": "/api/image/ciencia-tardigrados-supervivencia-marte",
          "callout": "Esterilizar naves evita contaminar Marte",
          "elements": [
            {
              "id": "img1",
              "label": "Esterilizar cada sonda evita llevar vida terrestre que resista siglos en Marte.",
              "value": "QUÉDATE CON ESTO",
              "num": null,
              "detail": "Fuente: ScienceDaily / Penn State (Astrobiology, 18 dic 2026).",
              "highlight": true,
              "cue_word": "sonda"
            }
          ],
          "links": []
        }
      ]
    },
    "study": {
      "version": 1,
      "simple_summary": [
        "Científicos de Penn State estudiaron cuánto aguantarían los tardígrados en Marte.",
        "Si están protegidos de la radiación ultravioleta, podrían superar 1.000 años en estado latente.",
        "En la superficie expuesta a la luz UV y minerales reactivos mueren mucho antes.",
        "Por eso es obligatorio esterilizar las sondas espaciales para no contaminar Marte."
      ],
      "summary_sentences": [
        "Un estudio de Penn State en la revista Astrobiology analizó la resistencia de los tardígrados en condiciones marcianas.",
        "Protegidos de la radiación ultravioleta, estos animales microscópicos podrían sobrevivir más de 1.000 años latentes.",
        "Sin ese escudo, la luz UV y los minerales reactivos del suelo reducen su supervivencia drásticamente.",
        "Esto refuerza los protocolos de protección planetaria y esterilización en cada misión espacial."
      ],
      "steps": [
        {
          "title": "Más de 1.000 años en estado latente",
          "text": "Cifra estimada por Penn State si quedan resguardados de la radiación.",
          "diagram_type": "dato-clave"
        },
        {
          "title": "La luz UV decide si resisten o mueren",
          "text": "Expuestos a la UV y minerales reactivos su resistencia cae rápido.",
          "diagram_type": "escala-visual"
        },
        {
          "title": "Protección planetaria",
          "text": "Las naves espaciales se esterilizan para no alterar futuros estudios de vida marciana.",
          "diagram_type": "escena-imagen"
        }
      ],
      "flashcards": [
        {
          "id": "fc1",
          "tag": "Dato clave",
          "front": "¿Cuánto podrían sobrevivir los tardígrados en Marte según Penn State?",
          "back": "Más de 1.000 años en estado latente si están protegidos de la radiación UV."
        },
        {
          "id": "fc2",
          "tag": "Límite",
          "front": "¿Qué destruye su supervivencia en Marte?",
          "back": "La radiación ultravioleta y los minerales reactivos del suelo marciano."
        },
        {
          "id": "fc3",
          "tag": "Por qué importa",
          "front": "¿Qué obliga a hacer este hallazgo en las misiones espaciales?",
          "back": "Extremar la esterilización de sondas para evitar contaminar Marte con vida terrestre."
        }
      ]
    }
  },
  "historia-piedra-rosetta-jeroglificos": {
    "explainer": {
      "version": 3,
      "revision": 12,
      "format": "diagram-2d",
      "style": "tekia-short",
      "hook_banner": "UNA PIEDRA DESBLOQUEÓ 3.000 AÑOS",
      "level": "normal",
      "total_duration": 14.4,
      "hook_question": "¿Cómo se descifró un idioma que nadie entendía desde hacía siglos?",
      "scenes": [
        {
          "id": "sc1",
          "role": "hook",
          "duration": 4.8,
          "diagram_type": "dato-clave",
          "is_qualitative": false,
          "badge": "Estela trilingüe",
          "title": "El griego antiguo abrió las otras dos escrituras",
          "teaches_visually": "Contador en vivo 1 → 3 escrituras grabadas con el mismo decreto en la Piedra de Rosetta.",
          "voice_text": "La Piedra de Rosetta repite el mismo decreto en tres escrituras: griego antiguo, demótico y jeroglíficos. El griego fue la llave.",
          "subtitle": "La Piedra de Rosetta repite el mismo decreto en tres escrituras: griego antiguo, demótico y jeroglíficos. El griego fue la llave.",
          "trigger_word": "tres",
          "focus_id": "r1",
          "callout": "Griego antiguo · Demótico · Jeroglíficos",
          "elements": [
            {
              "id": "r1",
              "label": "Mismo decreto en 3 escrituras",
              "value": "3 escrituras",
              "num": 3,
              "detail": "Griego antiguo (la llave legible), demótico y jeroglíficos egipcios.",
              "highlight": true,
              "cue_word": "griego"
            }
          ],
          "links": []
        },
        {
          "id": "sc2",
          "role": "build",
          "duration": 4.6,
          "diagram_type": "dato-clave",
          "is_qualitative": false,
          "badge": "Impacto histórico",
          "title": "Tres milenios de historia de vuelta",
          "teaches_visually": "Contador subiendo hasta 3.000 años de textos egipcios recuperados.",
          "voice_text": "Al cruzar nombres reales entre las tres versiones, los investigadores abrieron de golpe 3.000 años de historia, leyes y literatura egipcia.",
          "subtitle": "Al cruzar nombres reales entre las tres versiones, los investigadores abrieron de golpe 3.000 años de historia, leyes y literatura egipcia.",
          "trigger_word": "3.000",
          "focus_id": "d1",
          "callout": "Un mismo texto en 3 escrituras",
          "elements": [
            {
              "id": "d1",
              "label": "Años de civilización que volvieron a leerse",
              "value": "3.000 años",
              "num": 3000,
              "detail": "Historia, ciencia, leyes y literatura del Antiguo Egipto.",
              "highlight": true,
              "cue_word": "3.000"
            }
          ],
          "links": []
        },
        {
          "id": "sc3",
          "role": "closing",
          "duration": 5.0,
          "diagram_type": "escena-imagen",
          "is_qualitative": true,
          "badge": "Idea clave",
          "title": "Un punto en común desbloquea códigos",
          "teaches_visually": "Imagen verificada de la Piedra de Rosetta con la conclusión final.",
          "voice_text": "La lección sigue viva: incluso en informática o ciencia, encontrar una referencia compartida permite descifrar sistemas que parecían cerrados.",
          "subtitle": "La lección sigue viva: incluso en informática o ciencia, encontrar una referencia compartida permite descifrar sistemas que parecían cerrados.",
          "trigger_word": "referencia",
          "focus_id": "img1",
          "image_url": "/api/image/historia-piedra-rosetta-jeroglificos",
          "callout": "Una referencia común abre problemas complejos",
          "elements": [
            {
              "id": "img1",
              "label": "Encontrar una referencia compartida desbloquea problemas que parecían imposibles durante siglos.",
              "value": "QUÉDATE CON ESTO",
              "num": null,
              "detail": "Fuente: Encyclopædia Britannica — Rosetta Stone.",
              "highlight": true,
              "cue_word": "referencia"
            }
          ],
          "links": []
        }
      ]
    },
    "study": {
      "version": 1,
      "simple_summary": [
        "Durante siglos nadie podía leer los jeroglíficos egipcios.",
        "La Piedra de Rosetta contenía el mismo decreto en tres escrituras distintas.",
        "Como el griego antiguo sí se entendía, sirvió para comparar nombres reales y signos.",
        "Así se recuperaron 3.000 años de historia, leyes y literatura egipcia."
      ],
      "summary_sentences": [
        "Los jeroglíficos permanecieron indescifrables durante siglos hasta el hallazgo de la Piedra de Rosetta.",
        "La estela grabó un mismo decreto oficial en jeroglífico, demótico y griego antiguo.",
        "Al leer el griego y emparejar nombres reales repetidos, los expertos descifraron su valor fonético y simbólico.",
        "El método permitió acceder directamente a 3.000 años de cultura egipcia."
      ],
      "steps": [
        {
          "title": "El griego abrió los jeroglíficos",
          "text": "El texto trilingüe permitió comparar signos conocidos y desconocidos.",
          "diagram_type": "dato-clave"
        },
        {
          "title": "3.000 años de historia",
          "text": "La traducción abrió leyes, ciencia y literatura del Antiguo Egipto.",
          "diagram_type": "dato-clave"
        },
        {
          "title": "Idea clave",
          "text": "Una referencia compartida permite resolver problemas que parecían imposibles.",
          "diagram_type": "escena-imagen"
        }
      ],
      "flashcards": [
        {
          "id": "fc1",
          "tag": "Qué pasó",
          "front": "¿Qué tres escrituras tiene la Piedra de Rosetta?",
          "back": "Jeroglífico, demótico y griego antiguo."
        },
        {
          "id": "fc2",
          "tag": "Método",
          "front": "¿Por qué el griego permitió descifrar los jeroglíficos?",
          "back": "Porque sí se sabía leer y repetía el mismo decreto y los mismos nombres reales."
        },
        {
          "id": "fc3",
          "tag": "Impacto",
          "front": "¿Cuántos años de historia egipcia ayudó a descifrar?",
          "back": "Unos 3.000 años de textos, leyes y literatura."
        }
      ]
    }
  },
  "britannica-piedra-rosetta-decreto-egipcio": {
    "explainer": {
      "version": 3,
      "revision": 12,
      "format": "diagram-2d",
      "style": "tekia-short",
      "hook_banner": "NO ERA PROFECÍA: ERAN IMPUESTOS",
      "level": "normal",
      "total_duration": 14.8,
      "hook_question": "¿Qué dice realmente el famoso texto de la Piedra Rosetta?",
      "scenes": [
        {
          "id": "sc1",
          "role": "hook",
          "duration": 5.0,
          "diagram_type": "linea-tiempo",
          "is_qualitative": false,
          "badge": "Cronología real",
          "title": "De un decreto fiscal al desciframiento",
          "teaches_visually": "Línea de tiempo real: 196 a. C., 1799 y años 1820.",
          "voice_text": "No era una profecía sagrada. En 196 antes de Cristo se grabó un decreto fiscal. En 1799 apareció en Egipto y en 1822 Champollion lo descifró.",
          "subtitle": "No era una profecía sagrada. En 196 antes de Cristo se grabó un decreto fiscal. En 1799 apareció en Egipto y en 1822 Champollion lo descifró.",
          "trigger_word": "1799",
          "focus_id": "t3",
          "callout": "Fuente: Encyclopædia Britannica",
          "elements": [
            {
              "id": "t1",
              "label": "Decreto fiscal de Ptolomeo V",
              "value": "196 a. C.",
              "date": "196 a. C.",
              "num": null,
              "detail": "Exenciones de impuestos y privilegios sacerdotales.",
              "highlight": false,
              "cue_word": "196"
            },
            {
              "id": "t2",
              "label": "Hallada en la expedición de Napoleón",
              "value": "1799",
              "date": "1799",
              "num": null,
              "detail": "Descubierta en Egipto cerca de Rosetta.",
              "highlight": false,
              "cue_word": "1799"
            },
            {
              "id": "t3",
              "label": "Descifrada en los años 1820",
              "value": "1820s",
              "date": "1822",
              "num": null,
              "detail": "Thomas Young y Jean-François Champollion resolvieron la escritura.",
              "highlight": true,
              "cue_word": "Champollion"
            }
          ],
          "links": [
            {
              "from": "t1",
              "to": "t2"
            },
            {
              "from": "t2",
              "to": "t3"
            }
          ]
        },
        {
          "id": "sc2",
          "role": "build",
          "duration": 4.8,
          "diagram_type": "mapa",
          "is_qualitative": true,
          "badge": "Ruta histórica",
          "title": "De Rosetta en Egipto al estudio europeo",
          "teaches_visually": "Mapa 2D mostrando el viaje desde Rosetta en Egipto hacia Europa.",
          "voice_text": "La estela salió de Rosetta, en Egipto, rumbo a Europa. Allí Young y Champollion compararon sus tres versiones hasta leer los jeroglíficos.",
          "subtitle": "La estela salió de Rosetta, en Egipto, rumbo a Europa. Allí Young y Champollion compararon sus tres versiones hasta leer los jeroglíficos.",
          "trigger_word": "Rosetta",
          "focus_id": "m1",
          "callout": "Egipto → Europa",
          "elements": [
            {
              "id": "m1",
              "label": "Rosetta, Egipto",
              "value": "",
              "num": null,
              "detail": "Lugar donde se encontró la piedra en 1799.",
              "x": 61,
              "y": 46,
              "highlight": true,
              "cue_word": "Rosetta"
            },
            {
              "id": "m2",
              "label": "Estudio en Europa",
              "value": "",
              "num": null,
              "detail": "Estudiada en Londres y París en los años 1820.",
              "x": 45,
              "y": 24,
              "highlight": false,
              "cue_word": "Europa"
            }
          ],
          "links": [
            {
              "from": "m1",
              "to": "m2"
            }
          ]
        },
        {
          "id": "sc3",
          "role": "closing",
          "duration": 5.0,
          "diagram_type": "escena-imagen",
          "is_qualitative": true,
          "badge": "Dato curioso",
          "title": "Un trámite fiscal salvó una civilización",
          "teaches_visually": "Imagen verificada del decreto egipcio de la Piedra Rosetta con el cierre.",
          "voice_text": "Lo más curioso es que el documento que devolvió la voz a 3.000 años de Egipto era un trámite de impuestos y estatuas reales.",
          "subtitle": "Lo más curioso es que el documento que devolvió la voz a 3.000 años de Egipto era un trámite de impuestos y estatuas reales.",
          "trigger_word": "impuestos",
          "focus_id": "img1",
          "image_url": "/api/image/britannica-piedra-rosetta-decreto-egipcio",
          "callout": "Un decreto burocrático repetido en 3 escrituras",
          "elements": [
            {
              "id": "img1",
              "label": "El texto que devolvió la voz a Egipto no era una profecía, sino un decreto fiscal en tres escrituras.",
              "value": "QUÉDATE CON ESTO",
              "num": null,
              "detail": "Fuente: Encyclopædia Britannica (14 sep 2023).",
              "highlight": true,
              "cue_word": "impuestos"
            }
          ],
          "links": []
        }
      ]
    },
    "study": {
      "version": 1,
      "simple_summary": [
        "La Piedra Rosetta no guarda un poema sagrado, sino un decreto de impuestos.",
        "Se talló en 196 a. C. en honor del joven faraón Ptolomeo V.",
        "Fue hallada en 1799 y descifrada en los años 1820 por Young y Champollion.",
        "Su valor nació de repetir exactamente el mismo trámite en tres escrituras."
      ],
      "summary_sentences": [
        "Tallada en 196 a. C., la Piedra Rosetta detalla exenciones fiscales, privilegios sacerdotales y estatuas reales de Ptolomeo V.",
        "Se encontró en 1799 durante la expedición de Napoleón en Egipto.",
        "Thomas Young y Jean-François Champollion usaron el griego para descifrar los jeroglíficos en los años 1820.",
        "A veces un trámite administrativo repetido en varios idiomas basta para rescatar milenios de cultura."
      ],
      "steps": [
        {
          "title": "De un decreto fiscal al desciframiento",
          "text": "196 a. C. (tallada) → 1799 (hallada) → años 1820 (descifrada).",
          "diagram_type": "linea-tiempo"
        },
        {
          "title": "De Rosetta al estudio europeo",
          "text": "Viajó desde Egipto hasta Europa, donde se estudiaron las tres escrituras.",
          "diagram_type": "mapa"
        },
        {
          "title": "Un trámite que resucitó Egipto",
          "text": "Su importancia no está en el contenido burocrático sino en la triple copia.",
          "diagram_type": "escena-imagen"
        }
      ],
      "flashcards": [
        {
          "id": "fc1",
          "tag": "Fecha",
          "front": "¿En qué año se talló la Piedra Rosetta y para quién?",
          "back": "En 196 a. C., en honor del faraón Ptolomeo V."
        },
        {
          "id": "fc2",
          "tag": "Mito vs realidad",
          "front": "¿Qué contenía realmente la piedra?",
          "back": "Un decreto administrativo con exenciones fiscales, privilegios y órdenes de estatuas."
        },
        {
          "id": "fc3",
          "tag": "Protagonistas",
          "front": "¿Quiénes lograron descifrar los jeroglíficos en los años 1820?",
          "back": "Thomas Young y Jean-François Champollion."
        }
      ]
    }
  },
  "control-agente-de-microduck-en-isaac-sim-y-nvidi-52890464": {
    "explainer": {
      "version": 3,
      "revision": 12,
      "format": "diagram-2d",
      "style": "tekia-short",
      "hook_banner": "DE UN PROMPT A UN ROBOT REAL",
      "level": "normal",
      "total_duration": 14.8,
      "hook_question": "¿Cómo pasa una orden en texto a mover un robot físico en pocos pasos?",
      "scenes": [
        {
          "id": "sc1",
          "role": "hook",
          "duration": 5.0,
          "diagram_type": "red",
          "is_qualitative": true,
          "badge": "Sim2Real",
          "title": "De lenguaje natural a NVIDIA Jetson",
          "teaches_visually": "Red animada de nodos conectados con logos oficiales de Hugging Face y NVIDIA encendiéndose en cadena.",
          "voice_text": "Hugging Face publicó un flujo para controlar el robot Microduck: un modelo traduce texto en comandos de Python y ROS, se prueba en Isaac Sim y pasa a una NVIDIA Jetson.",
          "subtitle": "Hugging Face publicó un flujo para controlar el robot Microduck: un modelo traduce texto en comandos de Python y ROS, se prueba en Isaac Sim y pasa a una NVIDIA Jetson.",
          "trigger_word": "Isaac",
          "focus_id": "m3",
          "callout": "Fuente: Hugging Face Blog",
          "logos": [
            {
              "key": "huggingface",
              "cue_word": "Hugging"
            },
            {
              "key": "nvidia",
              "cue_word": "NVIDIA"
            }
          ],
          "elements": [
            {
              "id": "m1",
              "label": "Prompt en texto",
              "value": "",
              "num": null,
              "detail": "El usuario describe qué acción quiere que haga Microduck.",
              "highlight": false,
              "logo": "huggingface",
              "cue_word": "Hugging"
            },
            {
              "id": "m2",
              "label": "Python y ROS",
              "value": "",
              "num": null,
              "detail": "Un modelo de lenguaje y visión traduce la orden a código robótico.",
              "highlight": false,
              "cue_word": "Python"
            },
            {
              "id": "m3",
              "label": "Isaac Sim",
              "value": "",
              "num": null,
              "detail": "Se valida primero en el simulador de NVIDIA sin riesgo físico.",
              "highlight": true,
              "logo": "nvidia",
              "cue_word": "Isaac"
            },
            {
              "id": "m4",
              "label": "Jetson Nano",
              "value": "",
              "num": null,
              "detail": "Se ejecuta finalmente en hardware real.",
              "highlight": false,
              "logo": "nvidia",
              "cue_word": "Jetson"
            }
          ],
          "links": [
            {
              "from": "m1",
              "to": "m2"
            },
            {
              "from": "m2",
              "to": "m3"
            },
            {
              "from": "m3",
              "to": "m4"
            }
          ]
        },
        {
          "id": "sc2",
          "role": "compare",
          "duration": 4.8,
          "diagram_type": "antes-despues-visual",
          "is_qualitative": true,
          "badge": "Sim2Real",
          "title": "Primero simular, luego mover hardware real",
          "teaches_visually": "Paso de Isaac Sim al robot Microduck físico mediante Sim2Real.",
          "voice_text": "Ese puente se llama Sim2Real: pruebas las órdenes en simulación y luego las transfieres al robot Microduck sin programar cada movimiento a mano.",
          "subtitle": "Ese puente se llama Sim2Real: pruebas las órdenes en simulación y luego las transfieres al robot Microduck sin programar cada movimiento a mano.",
          "trigger_word": "Sim2Real",
          "focus_id": "a1",
          "callout": "Menos riesgo al probar agentes robóticos",
          "logos": [
            {
              "key": "nvidia",
              "cue_word": "simulación"
            }
          ],
          "elements": [
            {
              "id": "b1",
              "label": "Probar y ajustar en Isaac Sim",
              "value": "SIMULADOR",
              "num": null,
              "detail": "Entorno virtual para detectar fallos de navegación.",
              "group": "left",
              "highlight": false,
              "logo": "nvidia",
              "cue_word": "simulación"
            },
            {
              "id": "a1",
              "label": "Ejecutar en robot Microduck real",
              "value": "HARDWARE",
              "num": null,
              "detail": "Despliegue directo en placa NVIDIA Jetson Orin Nano.",
              "group": "right",
              "highlight": true,
              "logo": "huggingface",
              "cue_word": "Microduck"
            }
          ],
          "links": []
        },
        {
          "id": "sc3",
          "role": "closing",
          "duration": 5.0,
          "diagram_type": "cierre",
          "is_qualitative": true,
          "badge": "Pruébalo hoy",
          "title": "Repositorio abierto para experimentar en ROS",
          "teaches_visually": "Cierre práctico con los logos oficiales de Hugging Face y NVIDIA.",
          "voice_text": "Si estudias informática o robótica, ya puedes clonar el repositorio de Hugging Face y probar estos flujos de visión y lenguaje en una Jetson Orin Nano.",
          "subtitle": "Si estudias informática o robótica, ya puedes clonar el repositorio de Hugging Face y probar estos flujos de visión y lenguaje en una Jetson Orin Nano.",
          "trigger_word": "repositorio",
          "focus_id": "k1",
          "callout": "Python + ROS + Isaac Sim + Jetson Orin Nano",
          "elements": [
            {
              "id": "k1",
              "label": "Clona el repo de Hugging Face y prueba control por texto en ROS",
              "value": "QUÉDATE CON ESTO",
              "num": null,
              "detail": "Fuente: Hugging Face Blog (21 dic 2026).",
              "highlight": true,
              "logo": "huggingface",
              "cue_word": "Hugging"
            },
            {
              "id": "k2",
              "label": "NVIDIA Jetson Orin Nano",
              "value": "",
              "num": null,
              "detail": "Hardware objetivo para el despliegue Sim2Real.",
              "highlight": false,
              "logo": "nvidia",
              "cue_word": "Jetson"
            }
          ],
          "links": []
        }
      ]
    },
    "study": {
      "version": 1,
      "simple_summary": [
        "Hugging Face publicó cómo controlar el robot Microduck con IA usando lenguaje natural.",
        "Un modelo traduce texto a comandos de Python y ROS.",
        "Todo se valida primero en Isaac Sim antes de pasar al robot físico (Sim2Real).",
        "Puedes clonar el repositorio oficial y probarlo en una NVIDIA Jetson Orin Nano."
      ],
      "summary_sentences": [
        "El flujo publicado en Hugging Face une modelos de lenguaje y visión con robótica real mediante Sim2Real.",
        "La orden escrita se convierte en instrucciones de Python y ROS para navegación autónoma.",
        "Antes de tocar hardware real, las acciones se comprueban dentro de NVIDIA Isaac Sim.",
        "El repositorio oficial permite experimentar en una NVIDIA Jetson Orin Nano."
      ],
      "steps": [
        {
          "title": "De lenguaje natural a NVIDIA Jetson",
          "text": "Prompt → LLM (Python/ROS) → Isaac Sim → Jetson Orin Nano.",
          "diagram_type": "red"
        },
        {
          "title": "Sim2Real",
          "text": "Valida en simulación antes de mover el robot Microduck físico.",
          "diagram_type": "antes-despues-visual"
        },
        {
          "title": "Acción hoy",
          "text": "Clona el repositorio de Hugging Face y adapta el flujo en ROS.",
          "diagram_type": "cierre"
        }
      ],
      "flashcards": [
        {
          "id": "fc1",
          "tag": "Concepto",
          "front": "¿Qué es Sim2Real en el flujo de Microduck?",
          "back": "Probar las órdenes de IA primero en Isaac Sim y luego llevarlas al robot físico."
        },
        {
          "id": "fc2",
          "tag": "Stack",
          "front": "¿A qué lenguajes traduce el LLM la orden en texto?",
          "back": "A comandos de Python y ROS para navegación autónoma."
        },
        {
          "id": "fc3",
          "tag": "Hardware",
          "front": "¿En qué placa recomienda probarlo la guía?",
          "back": "En una NVIDIA Jetson Orin Nano."
        }
      ]
    }
  },
  "economia-interes-compuesto-crecimiento-exponencial": {
    "explainer": {
      "version": 3,
      "revision": 11,
      "format": "diagram-2d",
      "style": "tekia-short",
      "hook_banner": "EMPEZAR PRONTO GANA A PONER MÁS",
      "level": "normal",
      "total_duration": 14.4,
      "hook_question": "¿Por qué unos años de ventaja pesan tanto al ahorrar o en una deuda?",
      "scenes": [
        {
          "id": "sc1",
          "role": "hook",
          "duration": 4.8,
          "diagram_type": "lineas",
          "is_qualitative": true,
          "badge": "Esquema",
          "title": "El interés sobre intereses acelera la curva",
          "teaches_visually": "Curva cualitativa mostrando crecimiento acelerado con el tiempo frente a una línea recta.",
          "voice_text": "El interés compuesto suma intereses sobre intereses ya acumulados. Al principio parece lento, pero con los años la curva se acelera sola.",
          "subtitle": "El interés compuesto suma intereses sobre intereses ya acumulados. Al principio parece lento, pero con los años la curva se acelera sola.",
          "trigger_word": "acelera",
          "focus_id": "l4",
          "callout": "Curva ilustrativa (no son importes reales)",
          "elements": [
            {
              "id": "l1",
              "label": "Inicio",
              "value": "",
              "num": null,
              "detail": "Los primeros periodos crecen despacio.",
              "highlight": false,
              "cue_word": "principio"
            },
            {
              "id": "l2",
              "label": "Medio",
              "value": "",
              "num": null,
              "detail": "Los intereses ya generan nuevos intereses.",
              "highlight": false,
              "cue_word": "intereses"
            },
            {
              "id": "l3",
              "label": "Años",
              "value": "",
              "num": null,
              "detail": "La diferencia frente al interés simple se ensancha.",
              "highlight": false,
              "cue_word": "años"
            },
            {
              "id": "l4",
              "label": "Largo plazo",
              "value": "",
              "num": null,
              "detail": "El tiempo multiplica el efecto exponencial.",
              "highlight": true,
              "cue_word": "acelera"
            }
          ],
          "links": [
            {
              "from": "l1",
              "to": "l2"
            },
            {
              "from": "l2",
              "to": "l3"
            },
            {
              "from": "l3",
              "to": "l4"
            }
          ]
        },
        {
          "id": "sc2",
          "role": "compare",
          "duration": 4.8,
          "diagram_type": "pilas-monedas",
          "is_qualitative": true,
          "badge": "Esquema",
          "title": "Más tiempo suele ganar a aportar tarde",
          "teaches_visually": "Dos pilas cualitativas de monedas: empezar pronto (alta) vs empezar tarde (baja).",
          "voice_text": "Por eso en ahorro el ingrediente clave es el tiempo: empezar pronto suele pesar más que intentar compensar tarde poniendo más dinero.",
          "subtitle": "Por eso en ahorro el ingrediente clave es el tiempo: empezar pronto suele pesar más que intentar compensar tarde poniendo más dinero.",
          "trigger_word": "tiempo",
          "focus_id": "c1",
          "callout": "Comparación conceptual · sin cifras inventadas",
          "elements": [
            {
              "id": "c1",
              "label": "Empezar pronto (más años)",
              "value": "Más efecto",
              "num": 10,
              "detail": "Cada año extra permite que los intereses se acumulen sobre una base mayor.",
              "group": "left",
              "highlight": true,
              "cue_word": "pronto"
            },
            {
              "id": "c2",
              "label": "Empezar tarde (menos tiempo)",
              "value": "Menos efecto",
              "num": 4,
              "detail": "Menos años dejan menos margen para el crecimiento exponencial.",
              "group": "right",
              "highlight": false,
              "cue_word": "tarde"
            }
          ],
          "links": []
        },
        {
          "id": "sc3",
          "role": "closing",
          "duration": 4.8,
          "diagram_type": "escena-imagen",
          "is_qualitative": true,
          "badge": "Ojo con deudas",
          "title": "El mismo efecto multiplica deudas caras",
          "teaches_visually": "Imagen verificada sobre interés compuesto con aviso final de tarjetas y préstamos.",
          "voice_text": "Cuidado con su cara opuesta: en tarjetas o préstamos caros, el interés compuesto juega en tu contra y dispara la deuda si no amortizas.",
          "subtitle": "Cuidado con su cara opuesta: en tarjetas o préstamos caros, el interés compuesto juega en tu contra y dispara la deuda si no amortizas.",
          "trigger_word": "deuda",
          "focus_id": "img1",
          "image_url": "/api/image/economia-interes-compuesto-crecimiento-exponencial",
          "callout": "Pon el tiempo a tu favor, nunca en deudas caras",
          "elements": [
            {
              "id": "img1",
              "label": "Úsalo a tu favor empezando pronto y evítalo en tarjetas o préstamos con interés alto.",
              "value": "QUÉDATE CON ESTO",
              "num": null,
              "detail": "Fuente: Encyclopædia Britannica — Compound interest.",
              "highlight": true,
              "cue_word": "deuda"
            }
          ],
          "links": []
        }
      ]
    },
    "study": {
      "version": 1,
      "simple_summary": [
        "El interés compuesto genera intereses sobre el capital y sobre intereses anteriores.",
        "A diferencia del interés simple, crece en curva exponencial con el paso de los años.",
        "Empezar pronto suele pesar más que hacer grandes aportes tardíos.",
        "En tarjetas o préstamos caros ocurre igual, pero jugando en tu contra."
      ],
      "summary_sentences": [
        "El interés compuesto suma intereses no solo sobre el dinero inicial sino sobre los intereses ya ganados.",
        "Frente al crecimiento en línea recta del interés simple, despega de forma exponencial a largo plazo.",
        "El tiempo es la variable más fuerte: unos años de ventaja pesan más que aportar tarde.",
        "En deudas caras, ese mismo mecanismo hace crecer lo que debes rápidamente."
      ],
      "steps": [
        {
          "title": "Interés sobre intereses",
          "text": "La curva arranca despacio y se acelera con los años.",
          "diagram_type": "lineas"
        },
        {
          "title": "Empezar pronto pesa más",
          "text": "Más años de acumulación multiplican el resultado conceptual.",
          "diagram_type": "pilas-monedas"
        },
        {
          "title": "Cara opuesta: la deuda",
          "text": "Evita que el interés compuesto trabaje en tu contra en tarjetas caras.",
          "diagram_type": "escena-imagen"
        }
      ],
      "flashcards": [
        {
          "id": "fc1",
          "tag": "Definición",
          "front": "¿En qué se diferencia el interés compuesto del simple?",
          "back": "El compuesto calcula intereses también sobre los intereses ya acumulados."
        },
        {
          "id": "fc2",
          "tag": "Clave",
          "front": "¿Qué factor pesa más a largo plazo?",
          "back": "El tiempo: empezar pronto da más ventaja que compensar más tarde."
        },
        {
          "id": "fc3",
          "tag": "Riesgo",
          "front": "¿Cuándo juega en tu contra?",
          "back": "En tarjetas o préstamos caros que no se amortizan a tiempo."
        }
      ]
    }
  },
  "lfm3-se-ejecuta-hasta-4-5-veces-mas-rapido-en-la-67626c11": {
    "explainer": {
      "version": 3,
      "revision": 11,
      "format": "diagram-2d",
      "style": "tekia-short",
      "hook_banner": "IA LOCAL 4,5× MÁS RÁPIDA EN MÓVIL",
      "level": "normal",
      "total_duration": 14.4,
      "hook_question": "¿Cuánta velocidad extra gana LFM3 en portátil o móvil con DFlash2?",
      "scenes": [
        {
          "id": "sc1",
          "role": "hook",
          "duration": 4.8,
          "diagram_type": "medidor",
          "is_qualitative": false,
          "badge": "Velocidad real",
          "title": "LFM3 acelera hasta 4,5× con DFlash2",
          "teaches_visually": "Medidor subiendo hasta 4,5× con el logo oficial de Hugging Face.",
          "voice_text": "Hugging Face publicó un borrador de DFlash2 que acelera el modelo LFM3 hasta 4,5 veces directamente en portátiles y teléfonos móviles.",
          "subtitle": "Hugging Face publicó un borrador de DFlash2 que acelera el modelo LFM3 hasta 4,5 veces directamente en portátiles y teléfonos móviles.",
          "trigger_word": "4,5",
          "focus_id": "g1",
          "callout": "Fuente: Hugging Face Blog · LiquidAI",
          "logo": "huggingface",
          "elements": [
            {
              "id": "g1",
              "label": "Aceleración con DFlash2",
              "value": "4,5×",
              "num": 4.5,
              "max_num": 5,
              "detail": "Hasta 4,5 veces más rápido en local según Hugging Face Blog (21 dic 2026).",
              "highlight": true,
              "logo": "huggingface",
              "cue_word": "4,5"
            }
          ],
          "links": []
        },
        {
          "id": "sc2",
          "role": "compare",
          "duration": 4.8,
          "diagram_type": "antes-despues-visual",
          "is_qualitative": false,
          "badge": "Local vs Nube",
          "title": "Más IA en tu dispositivo, menos latencia",
          "teaches_visually": "Antes 1× o dependiendo de servidores vs ahora 4,5× ejecutado en local.",
          "voice_text": "Frente a ejecutarlo sin acelerador o depender siempre de servidores externos, LFM3 hasta 4,5 veces más rápido baja la latencia y el coste.",
          "subtitle": "Frente a ejecutarlo sin acelerador o depender siempre de servidores externos, LFM3 hasta 4,5 veces más rápido baja la latencia y el coste.",
          "trigger_word": "latencia",
          "focus_id": "a1",
          "callout": "Ideal para apps móviles en local",
          "logo": "huggingface",
          "elements": [
            {
              "id": "b1",
              "label": "Sin borrador DFlash2 o en la nube",
              "value": "1×",
              "num": 1,
              "detail": "Referencia base antes de acelerar con DFlash2.",
              "group": "left",
              "highlight": false,
              "cue_word": "servidores"
            },
            {
              "id": "a1",
              "label": "LFM3 + DFlash2 en portátil o móvil",
              "value": "4,5×",
              "num": 4.5,
              "detail": "Menor latencia y menor coste en inferencia local.",
              "group": "right",
              "highlight": true,
              "logo": "huggingface",
              "cue_word": "4,5"
            }
          ],
          "links": []
        },
        {
          "id": "sc3",
          "role": "closing",
          "duration": 4.8,
          "diagram_type": "cierre",
          "is_qualitative": true,
          "badge": "Acción hoy",
          "title": "Descárgalo y pruébalo en tus apps",
          "teaches_visually": "Cierre práctico con el logo oficial de Hugging Face.",
          "voice_text": "Si desarrollas apps móviles o herramientas locales con IA, ya puedes descargar el borrador DFlash2 en Hugging Face y medir la mejora en tu propio equipo.",
          "subtitle": "Si desarrollas apps móviles o herramientas locales con IA, ya puedes descargar el borrador DFlash2 en Hugging Face y medir la mejora en tu propio equipo.",
          "trigger_word": "descargar",
          "focus_id": "k1",
          "callout": "LFM3 + DFlash2 en Hugging Face",
          "logo": "huggingface",
          "elements": [
            {
              "id": "k1",
              "label": "Prueba el borrador DFlash2 con LFM3 en local para bajar latencia y coste",
              "value": "QUÉDATE CON ESTO",
              "num": null,
              "detail": "Fuente: Hugging Face Blog / LiquidAI (21 dic 2026).",
              "highlight": true,
              "logo": "huggingface",
              "cue_word": "Hugging"
            }
          ],
          "links": []
        }
      ]
    },
    "study": {
      "version": 1,
      "simple_summary": [
        "Hugging Face publicó un borrador de DFlash2 para el modelo LFM3.",
        "Acelera LFM3 hasta 4,5 veces en portátiles y teléfonos móviles.",
        "Permite usar IA local con menos latencia y sin depender siempre de la nube.",
        "Puedes descargarlo hoy para probarlo en tus propias apps."
      ],
      "summary_sentences": [
        "El borrador DFlash2 publicado en Hugging Face acelera el modelo LFM3 hasta 4,5 veces en hardware local.",
        "Esto facilita correr modelos de IA directamente en móviles y portátiles.",
        "Para desarrolladores, significa menor latencia y ahorro en servidores externos.",
        "El borrador ya está disponible para probarlo e integrarlo en aplicaciones propias."
      ],
      "steps": [
        {
          "title": "LFM3 acelera hasta 4,5×",
          "text": "DFlash2 multiplica la velocidad de ejecución local hasta 4,5 veces.",
          "diagram_type": "medidor"
        },
        {
          "title": "Menos latencia en local",
          "text": "Reduce la dependencia de servidores externos para apps móviles.",
          "diagram_type": "antes-despues-visual"
        },
        {
          "title": "Pruébalo hoy",
          "text": "Descarga el borrador en Hugging Face y mídelo en tu dispositivo.",
          "diagram_type": "cierre"
        }
      ],
      "flashcards": [
        {
          "id": "fc1",
          "tag": "Dato clave",
          "front": "¿Cuánto acelera DFlash2 al modelo LFM3?",
          "back": "Hasta 4,5 veces en portátiles y teléfonos móviles."
        },
        {
          "id": "fc2",
          "tag": "Ventaja",
          "front": "¿Qué mejora ofrece ejecutar IA en local?",
          "back": "Menor latencia y menor coste al no depender siempre de servidores externos."
        },
        {
          "id": "fc3",
          "tag": "Acción hoy",
          "front": "¿Dónde se puede probar el borrador?",
          "back": "En el blog y repositorio oficial de Hugging Face (LiquidAI)."
        }
      ]
    }
  },
  "ee-uu-y-china-pactan-prorroga-de-6-meses-a-su-tr-820c6c02": {
    "explainer": {
      "version": 3,
      "revision": 13,
      "format": "diagram-2d",
      "style": "tekia-short",
      "hook_banner": "6 MESES DE RESPIRO EN CHIPS Y SERVIDORES",
      "level": "normal",
      "total_duration": 14.4,
      "hook_question": "¿Cómo afecta la prórroga de 6 meses entre EE. UU. y China a tu hardware de IA?",
      "scenes": [
        {
          "id": "sc1",
          "role": "hook",
          "duration": 4.8,
          "diagram_type": "dato-clave",
          "is_qualitative": false,
          "badge": "Acuerdo 6 meses",
          "title": "Prórroga a la tregua comercial tecnológica",
          "teaches_visually": "Contador en vivo de 0 a 6 meses de aranceles bajos y exportación más estable.",
          "voice_text": "Estados Unidos y China pactaron prorrogar seis meses su tregua comercial, manteniendo aranceles bajos y relajando límites a la exportación.",
          "subtitle": "Estados Unidos y China pactaron prorrogar seis meses su tregua comercial, manteniendo aranceles bajos y relajando límites a la exportación.",
          "trigger_word": "seis",
          "focus_id": "d1",
          "callout": "Fuente: NPR Business (24 dic 2026)",
          "elements": [
            {
              "id": "d1",
              "label": "Meses de prórroga con aranceles bajos",
              "value": "6 meses",
              "num": 6,
              "detail": "Estabilidad temporal en componentes clave y tierras raras.",
              "highlight": true,
              "cue_word": "seis"
            }
          ],
          "links": []
        },
        {
          "id": "sc2",
          "role": "build",
          "duration": 4.8,
          "diagram_type": "mapa",
          "is_qualitative": true,
          "badge": "Cadena global",
          "title": "Ruta crítica de chips y tierras raras",
          "teaches_visually": "Mapa mundial conectando EE. UU. y China con el arco de suministro comercial.",
          "voice_text": "Este puente da aire temporal al precio de servidores, chips y tierras raras que sostienen los sistemas de inteligencia artificial.",
          "subtitle": "Este puente da aire temporal al precio de servidores, chips y tierras raras que sostienen los sistemas de inteligencia artificial.",
          "trigger_word": "chips",
          "focus_id": "p2",
          "callout": "Suministro predecible a corto plazo",
          "elements": [
            {
              "id": "p1",
              "label": "EE. UU.",
              "value": "",
              "num": null,
              "detail": "Diseño de chips, servidores y centros de datos.",
              "x": 22,
              "y": 34,
              "highlight": false,
              "cue_word": "servidores"
            },
            {
              "id": "p2",
              "label": "China",
              "value": "",
              "num": null,
              "detail": "Producción de componentes y tierras raras.",
              "x": 79,
              "y": 38,
              "highlight": true,
              "cue_word": "tierras"
            }
          ],
          "links": [
            {
              "from": "p1",
              "to": "p2"
            }
          ]
        },
        {
          "id": "sc3",
          "role": "closing",
          "duration": 4.8,
          "diagram_type": "cierre",
          "is_qualitative": true,
          "badge": "Planifica hoy",
          "title": "Ventana de seis meses para compras de hardware",
          "teaches_visually": "Cierre práctico sin imagen falsa ni cuadros vacíos.",
          "voice_text": "Si estudias informática o compras servidores para IA, aprovecha esta ventana de seis meses para planificar hardware antes de que vuelvan cambios de aranceles.",
          "subtitle": "Si estudias informática o compras servidores para IA, aprovecha esta ventana de seis meses para planificar hardware antes de que vuelvan cambios de aranceles.",
          "trigger_word": "hardware",
          "focus_id": "k1",
          "callout": "Planifica compras a 6 meses vista",
          "elements": [
            {
              "id": "k1",
              "label": "Planifica compras de servidores y chips a 6 meses vista aprovechando precios estables",
              "value": "QUÉDATE CON ESTO",
              "num": null,
              "detail": "Fuente: NPR Business (24 dic 2026).",
              "highlight": true,
              "cue_word": "hardware"
            }
          ],
          "links": []
        }
      ]
    },
    "study": {
      "version": 1,
      "summary_sentences": [
        "EE. UU. y China prorrogaron seis meses su tregua comercial manteniendo aranceles bajos.",
        "También relajan restricciones de exportación en componentes y tierras raras.",
        "Esto estabiliza temporalmente el coste de chips y servidores para IA.",
        "Conviene planificar adquisiciones de hardware en esa ventana de seis meses."
      ],
      "simple_summary": [
        "EE. UU. y China alargan seis meses la pausa en aranceles.",
        "Los chips, servidores y tierras raras tienen precios más estables a corto plazo.",
        "Buen momento para planificar compras de hardware a seis meses vista."
      ],
      "steps": [
        {
          "title": "Prórroga de 6 meses",
          "text": "Mantiene aranceles bajos y relaja límites de exportación.",
          "diagram_type": "dato-clave"
        },
        {
          "title": "Cadena EE. UU. ↔ China",
          "text": "Estabiliza temporalmente componentes clave y tierras raras.",
          "diagram_type": "mapa"
        },
        {
          "title": "Planifica hardware",
          "text": "Organiza tus compras de servidores a seis meses vista.",
          "diagram_type": "cierre"
        }
      ],
      "flashcards": [
        {
          "id": "fc1",
          "tag": "Cifra clave",
          "front": "¿Cuánto dura la prórroga comercial pactada?",
          "back": "Seis meses."
        },
        {
          "id": "fc2",
          "tag": "Impacto IA",
          "front": "¿Qué hardware se beneficia a corto plazo?",
          "back": "Servidores, chips, componentes críticos y tierras raras."
        },
        {
          "id": "fc3",
          "tag": "Acción hoy",
          "front": "¿Qué recomienda planificar este escenario?",
          "back": "Compras de hardware y servidores a seis meses vista."
        }
      ]
    }
  },
  "rapida-prototipificacion-de-modelos-de-ia-con-mo-ea2f6250": {
    "explainer": {
      "version": 3,
      "revision": 13,
      "format": "diagram-2d",
      "style": "tekia-short",
      "hook_banner": "MODELOS A MEDIDA SIN EMPEZAR DE CERO",
      "level": "normal",
      "total_duration": 14.2,
      "hook_question": "¿Cómo acelera Google Research la creación de modelos de IA especializados?",
      "scenes": [
        {
          "id": "sc1",
          "role": "hook",
          "duration": 4.8,
          "diagram_type": "red",
          "is_qualitative": true,
          "badge": "Google Research",
          "title": "Model Specializer optimiza modelos existentes",
          "teaches_visually": "Red animada conectando modelo base, Model Specializer, tarea concreta y despliegue con logo oficial de Google.",
          "voice_text": "Google Research creó Model Specializer para acelerar la creación de prototipos de IA adaptando modelos que ya existen a tareas concretas.",
          "subtitle": "Google Research creó Model Specializer para acelerar la creación de prototipos de IA adaptando modelos que ya existen a tareas concretas.",
          "trigger_word": "Specializer",
          "focus_id": "g2",
          "callout": "Fuente: Google Research Blog (18 dic 2026)",
          "elements": [
            {
              "id": "g1",
              "label": "Modelo base",
              "value": "",
              "num": null,
              "detail": "Parte de un modelo de IA ya entrenado.",
              "highlight": false,
              "logo": "google",
              "cue_word": "Google"
            },
            {
              "id": "g2",
              "label": "Model Specializer",
              "value": "",
              "num": null,
              "detail": "Optimiza el modelo para un uso específico.",
              "highlight": true,
              "logo": "google",
              "cue_word": "Specializer"
            },
            {
              "id": "g3",
              "label": "Prototipo rápido",
              "value": "",
              "num": null,
              "detail": "Menos espera para validar una idea real.",
              "highlight": false,
              "cue_word": "prototipos"
            },
            {
              "id": "g4",
              "label": "Tarea concreta",
              "value": "",
              "num": null,
              "detail": "Mejor ajuste a cada aplicación.",
              "highlight": false,
              "cue_word": "tareas"
            }
          ],
          "links": [
            {
              "from": "g1",
              "to": "g2"
            },
            {
              "from": "g2",
              "to": "g3"
            },
            {
              "from": "g2",
              "to": "g4"
            }
          ]
        },
        {
          "id": "sc2",
          "role": "compare",
          "duration": 4.6,
          "diagram_type": "antes-despues-visual",
          "is_qualitative": true,
          "badge": "Enfoque práctico",
          "title": "Especializar antes que entrenar desde cero",
          "teaches_visually": "Contraste claro entre entrenar un modelo propio lento y optimizar uno existente.",
          "voice_text": "En lugar de construir un modelo entero desde cero, este enfoque optimiza uno existente para ganar velocidad y rendimiento en aplicaciones específicas.",
          "subtitle": "En lugar de construir un modelo entero desde cero, este enfoque optimiza uno existente para ganar velocidad y rendimiento en aplicaciones específicas.",
          "trigger_word": "optimiza",
          "focus_id": "a1",
          "logo": "google",
          "elements": [
            {
              "id": "b1",
              "label": "Entrenar modelos personalizados desde cero",
              "value": "ANTES",
              "num": null,
              "detail": "Más lento y más costoso al prototipar.",
              "highlight": false,
              "cue_word": "cero"
            },
            {
              "id": "a1",
              "label": "Optimizar un modelo existente para cada caso",
              "value": "AHORA",
              "num": null,
              "detail": "Prototipado más ágil y mejor rendimiento en la tarea.",
              "highlight": true,
              "logo": "google",
              "cue_word": "optimiza"
            }
          ],
          "links": []
        },
        {
          "id": "sc3",
          "role": "closing",
          "duration": 4.8,
          "diagram_type": "escena-imagen",
          "is_qualitative": true,
          "badge": "Google Research",
          "title": "Prototipos rápidos para tus proyectos",
          "teaches_visually": "Imagen verificada de Model Specializer junto al logo oficial de Google.",
          "voice_text": "La clave práctica: al validar una app con IA, empieza siempre ajustando y optimizando un modelo existente antes de complicarte con entrenamientos largos.",
          "subtitle": "La clave práctica: al validar una app con IA, empieza siempre ajustando y optimizando un modelo existente antes de complicarte con entrenamientos largos.",
          "trigger_word": "existente",
          "focus_id": "img1",
          "image_url": "/api/image/rapida-prototipificacion-de-modelos-de-ia-con-mo-ea2f6250",
          "callout": "Ajusta modelos existentes antes de entrenar desde cero",
          "logos": [
            {
              "key": "google",
              "cue_word": "Google"
            }
          ],
          "elements": [
            {
              "id": "img1",
              "label": "Optimiza modelos existentes para prototipar rápido antes de invertir en entrenamientos largos.",
              "value": "QUÉDATE CON ESTO",
              "num": null,
              "detail": "Fuente: Google Research Blog (18 dic 2026).",
              "highlight": true,
              "logo": "google",
              "cue_word": "Google"
            }
          ],
          "links": []
        }
      ]
    },
    "study": {
      "version": 1,
      "summary_sentences": [
        "Google Research presentó Model Specializer para acelerar el prototipado de modelos de IA.",
        "Permite adaptar y optimizar modelos existentes para tareas concretas.",
        "Evita construir un modelo desde cero durante las primeras pruebas.",
        "Mejora la velocidad de iteración en aplicaciones específicas."
      ],
      "simple_summary": [
        "Model Specializer de Google adapta modelos de IA que ya existen.",
        "Acelera crear prototipos para un problema concreto.",
        "Mejor optimizar un modelo existente que entrenar uno desde cero."
      ],
      "steps": [
        {
          "title": "Model Specializer en acción",
          "text": "Optimiza un modelo base para una tarea específica.",
          "diagram_type": "red"
        },
        {
          "title": "Antes vs Ahora",
          "text": "De entrenar desde cero a especializar modelos existentes.",
          "diagram_type": "antes-despues-visual"
        },
        {
          "title": "Idea clave",
          "text": "Prototipa más rápido adaptando modelos ya entrenados.",
          "diagram_type": "escena-imagen"
        }
      ],
      "flashcards": [
        {
          "id": "fc1",
          "tag": "Qué pasó",
          "front": "¿Quién desarrolló Model Specializer?",
          "back": "Google Research."
        },
        {
          "id": "fc2",
          "tag": "Objetivo",
          "front": "¿Para qué sirve principalmente?",
          "back": "Para acelerar el prototipado optimizando modelos de IA existentes."
        },
        {
          "id": "fc3",
          "tag": "Consejo",
          "front": "¿Qué conviene hacer al validar una idea de IA?",
          "back": "Optimizar un modelo existente en vez de entrenar uno desde cero."
        }
      ]
    }
  },
  "nasa-bennu-trifosfato-bloques-vida": {
    "explainer": {
      "version": 3,
      "revision": 13,
      "format": "diagram-2d",
      "style": "tekia-short",
      "hook_banner": "FÓSFORO VITAL EN EL POLVO DE UN ASTEROIDE",
      "level": "normal",
      "total_duration": 14.4,
      "hook_question": "¿Qué halló la NASA en el polvo del asteroide Bennu traído por OSIRIS-REx?",
      "scenes": [
        {
          "id": "sc1",
          "role": "hook",
          "duration": 4.8,
          "diagram_type": "red",
          "is_qualitative": true,
          "badge": "NASA OSIRIS-REx",
          "title": "Trifosfato extraterrestre detectado en Bennu",
          "teaches_visually": "Red conectando la misión OSIRIS-REx, el polvo de Bennu, el trifosfato y el ATP celular con logo oficial de NASA.",
          "voice_text": "La NASA detectó por primera vez trifosfato en polvo del asteroide Bennu, la pieza clave de la energía ATP que mueve cada célula viva.",
          "subtitle": "La NASA detectó por primera vez trifosfato en polvo del asteroide Bennu, la pieza clave de la energía ATP que mueve cada célula viva.",
          "trigger_word": "trifosfato",
          "focus_id": "b2",
          "callout": "Fuente: NASA Science (11 dic 2026)",
          "elements": [
            {
              "id": "b1",
              "label": "OSIRIS-REx",
              "value": "",
              "num": null,
              "detail": "Misión de la NASA que trajo polvo real de Bennu.",
              "highlight": false,
              "logo": "nasa",
              "cue_word": "NASA"
            },
            {
              "id": "b2",
              "label": "Trifosfato",
              "value": "",
              "num": null,
              "detail": "Columna vertebral energética del ATP celular.",
              "highlight": true,
              "logo": "nasa",
              "cue_word": "trifosfato"
            },
            {
              "id": "b3",
              "label": "Enlaces C-O-P",
              "value": "",
              "num": null,
              "detail": "Enlaces carbono-oxígeno-fósforo hallados en la muestra.",
              "highlight": false,
              "cue_word": "Bennu"
            },
            {
              "id": "b4",
              "label": "Energía ATP",
              "value": "",
              "num": null,
              "detail": "Combustible energético de las células vivas.",
              "highlight": false,
              "cue_word": "ATP"
            }
          ],
          "links": [
            {
              "from": "b1",
              "to": "b2"
            },
            {
              "from": "b1",
              "to": "b3"
            },
            {
              "from": "b2",
              "to": "b4"
            }
          ]
        },
        {
          "id": "sc2",
          "role": "build",
          "duration": 4.8,
          "diagram_type": "linea-tiempo",
          "is_qualitative": true,
          "badge": "Origen prebiótico",
          "title": "Del espacio profundo a la Tierra joven",
          "teaches_visually": "Secuencia desde la formación en el espacio hasta la llegada por asteroides a la Tierra primitiva.",
          "voice_text": "Esto demuestra que moléculas delicadas para la vida se forman solas en el espacio y pudieron llegar en asteroides como Bennu a la Tierra joven.",
          "subtitle": "Esto demuestra que moléculas delicadas para la vida se forman solas en el espacio y pudieron llegar en asteroides como Bennu a la Tierra joven.",
          "trigger_word": "espacio",
          "focus_id": "t3",
          "callout": "Anunciado por NASA Science · 11 dic 2026",
          "logo": "nasa",
          "elements": [
            {
              "id": "t1",
              "label": "Moléculas creadas en el espacio",
              "value": "Origen",
              "date": "Paso 1",
              "num": null,
              "detail": "Trifosfato y enlaces C-O-P formados fuera de la Tierra.",
              "highlight": false,
              "cue_word": "moléculas"
            },
            {
              "id": "t2",
              "label": "Impactos en la Tierra primitiva",
              "value": "Entrega",
              "date": "Paso 2",
              "num": null,
              "detail": "Asteroides primitivos aportaron un kit prebiótico completo.",
              "highlight": false,
              "cue_word": "asteroides"
            },
            {
              "id": "t3",
              "label": "Anuncio oficial con muestras reales",
              "value": "11 dic 2026",
              "date": "11 dic 2026",
              "num": null,
              "detail": "Hallazgo confirmado en polvo traído por OSIRIS-REx.",
              "highlight": true,
              "logo": "nasa",
              "cue_word": "Bennu"
            }
          ],
          "links": [
            {
              "from": "t1",
              "to": "t2"
            },
            {
              "from": "t2",
              "to": "t3"
            }
          ]
        },
        {
          "id": "sc3",
          "role": "closing",
          "duration": 4.8,
          "diagram_type": "escena-imagen",
          "is_qualitative": true,
          "badge": "NASA Science",
          "title": "Ingredientes de tus células ya flotaban en el espacio",
          "teaches_visually": "Imagen verificada del asteroide Bennu junto al logo oficial de la NASA.",
          "voice_text": "Quédate con esa idea: los bloques químicos que hoy dan energía a tus células ya existían en asteroides antes de que naciera la vida en la Tierra.",
          "subtitle": "Quédate con esa idea: los bloques químicos que hoy dan energía a tus células ya existían en asteroides antes de que naciera la vida en la Tierra.",
          "trigger_word": "células",
          "focus_id": "img1",
          "image_url": "/api/image/nasa-bennu-trifosfato-bloques-vida",
          "callout": "Muestra real traída por OSIRIS-REx",
          "logos": [
            {
              "key": "nasa",
              "cue_word": "NASA"
            }
          ],
          "elements": [
            {
              "id": "img1",
              "label": "Los bloques químicos de la energía celular ya existían en asteroides como Bennu antes de la vida en la Tierra.",
              "value": "QUÉDATE CON ESTO",
              "num": null,
              "detail": "Fuente: NASA Science (11 dic 2026).",
              "highlight": true,
              "logo": "nasa",
              "cue_word": "NASA"
            }
          ],
          "links": []
        }
      ]
    },
    "study": {
      "version": 1,
      "summary_sentences": [
        "El 11 de diciembre de 2026 la NASA anunció trifosfato en muestras del asteroide Bennu traídas por OSIRIS-REx.",
        "Es la primera detección en material extraterrestre de la pieza energética del ATP celular y enlaces carbono-oxígeno-fósforo.",
        "Confirma que ingredientes químicos delicados pueden formarse en el espacio profundo.",
        "Impactos de asteroides primitivos pudieron enriquecer la Tierra joven con bloques prebióticos."
      ],
      "simple_summary": [
        "La NASA halló trifosfato en polvo real del asteroide Bennu.",
        "Es la pieza clave del ATP que da energía a tus células.",
        "Esos ingredientes ya existían en el espacio antes de la vida en la Tierra."
      ],
      "steps": [
        {
          "title": "Trifosfato en Bennu",
          "text": "Detectado por primera vez en polvo extraterrestre de OSIRIS-REx.",
          "diagram_type": "red"
        },
        {
          "title": "Del espacio a la Tierra",
          "text": "Asteroides primitivos pudieron traer bloques prebióticos.",
          "diagram_type": "linea-tiempo"
        },
        {
          "title": "Idea clave",
          "text": "La química energética celular ya existía en asteroides.",
          "diagram_type": "escena-imagen"
        }
      ],
      "flashcards": [
        {
          "id": "fc1",
          "tag": "Qué pasó",
          "front": "¿Qué halló la NASA en el polvo del asteroide Bennu?",
          "back": "Trifosfato y enlaces carbono-oxígeno-fósforo por primera vez en material extraterrestre."
        },
        {
          "id": "fc2",
          "tag": "Misión",
          "front": "¿Qué misión trajo las muestras de Bennu?",
          "back": "OSIRIS-REx de la NASA."
        },
        {
          "id": "fc3",
          "tag": "Por qué importa",
          "front": "¿Con qué molécula biológica se relaciona el trifosfato?",
          "back": "Con el ATP, la columna energética de las células."
        }
      ]
    }
  }
};

const CURATED_POLITICS_ARTICLES = [
  {
    id: "politica-espana-presupuestos-prorrogados",
    canonical_url: "https://elpais.com/espana/presupuestos-prorrogados-regla-fiscal",
    kind: "news",
    category: "politica",
    category_label: "Política",
    politics_type: "espana",
    headline: "Presupuestos prorrogados en España: estabilidad social o freno inversor",
    summary_beats: [
      "El artículo 134.4 de la Constitución prorroga automáticamente las cuentas si el Congreso no aprueba nuevos presupuestos antes del 1 de enero.",
      "Según medios de centro-izquierda, la prórroga permite sostener partidas sociales y fondos europeos mientras se negocian mayorías parlamentarias.",
      "Medios de centro-derecha señalan que gobernar sin cuentas nuevas refleja debilidad parlamentaria y frena nuevas inversiones plurianuales.",
      "El plan fiscal europeo exige cuadrar gasto y deuda pública con independencia de si las cuentas están prorrogadas o aprobadas."
    ],
    takeaway: "Quédate con esto: la prórroga garantiza el gasto ordinario del Estado, pero limita reformas fiscales e inversiones nuevas.",
    voice_script: "En España, el artículo 134.4 de la Constitución prorroga automáticamente los Presupuestos si no hay acuerdo parlamentario. Según medios de centro-izquierda, esto permite proteger partidas sociales mientras se negocia; en cambio, medios de centro-derecha advierten de falta de estabilidad y freno a nuevas inversiones. El dato verificable: las cuentas prorrogadas mantienen créditos ordinarios, pero dificultan programas plurianuales nuevos.",
    source_name: "El País / elDiario.es / El Mundo",
    source_url: "https://elpais.com/espana/",
    published_at: "2026-12-28",
    tags: ["politica", "espana", "presupuestos", "constitucion"],
    image_url: "/api/image/politica-espana-presupuestos-prorrogados",
    image_prompt: "Editorial architectural illustration of Spain parliament building facade at dusk with balanced warm amber and slate tones, clean modern magazine style, no text, no letters, no watermark",
    image_alt: "Fachada institucional representando el debate sobre Presupuestos en España",
    image_status: "pending",
    interaction_type: "parallax",
    voice_name: "Kore",
    created_at: "2026-12-28T07:25:00Z",
    politics: {
      type: "espana",
      type_label: "España",
      ground_news_url: "https://ground.news/",
      bias_distribution: { left: 36, center: 28, right: 36 },
      perspectives: [
        {
          side: "izquierda",
          side_label: "Enfoque izquierda",
          outlet: "elDiario.es",
          bias_label: "Izquierda / Centro-izquierda",
          framing: "Destaca que la prórroga presupuestaria permite sostener el escudo social, pensiones y fondos europeos sin ceder a recortes estructurales.",
          url: "https://www.eldiario.es/"
        },
        {
          side: "centro",
          side_label: "Enfoque centro",
          outlet: "El País",
          bias_label: "Centro",
          framing: "Enfoca el equilibrio técnico entre mantener la ejecución ordinaria y cumplir la senda fiscal comprometida con la Comisión Europea.",
          url: "https://elpais.com/espana/"
        },
        {
          side: "derecha",
          side_label: "Enfoque derecha",
          outlet: "El Mundo",
          bias_label: "Derecha / Centro-derecha",
          framing: "Subraya que prorrogar cuentas evidencia falta de mayoría parlamentaria, resta previsibilidad a empresas y retrasa rebajas fiscales.",
          url: "https://www.elmundo.es/espana.html"
        }
      ],
      fact_check: {
        status: "Verificado",
        summary: "El artículo 134.4 de la Constitución Española establece la prórroga automática de los Presupuestos Generales del Estado hasta la aprobación de los nuevos, manteniendo créditos ordinarios pero no nuevas inversiones plurianuales.",
        source_name: "Newtral",
        url: "https://www.newtral.es/"
      },
      sources: [
        { name: "elDiario.es", bias: "izquierda", bias_label: "Izquierda / Centro-izquierda", url: "https://www.eldiario.es/" },
        { name: "El País", bias: "centro", bias_label: "Centro", url: "https://elpais.com/espana/" },
        { name: "El Mundo", bias: "derecha", bias_label: "Derecha / Centro-derecha", url: "https://www.elmundo.es/espana.html" },
        { name: "Newtral", bias: "fact_check", bias_label: "Verificación independiente", url: "https://www.newtral.es/" },
        { name: "Ground News", bias: "agregador", bias_label: "Agregador de sesgos", url: "https://ground.news/" }
      ]
    },
    explainer: {
      version: 3,
      revision: 12,
      format: "diagram-2d",
      style: "tekia-short",
      hook_banner: "ART. 134.4 · DOS LECTURAS",
      level: "normal",
      total_duration: 15.6,
      hook_question: "¿Qué pasa realmente en España cuando se prorrogan los Presupuestos del Estado?",
      scenes: [
        {
          id: "sc1",
          role: "hook",
          duration: 3.9,
          diagram_type: "dato-clave",
          is_qualitative: false,
          badge: "Dato constitucional",
          title: "Art. 134.4: prórroga automática",
          teaches_visually: "Muestra el artículo 134.4 de la Constitución activando la prórroga del presupuesto anterior el 1 de enero.",
          voice_text: "Si el Congreso no aprueba nuevos Presupuestos antes del uno de enero, el artículo 134.4 de la Constitución prorroga automáticamente los anteriores.",
          subtitle: "Si el Congreso no aprueba nuevos Presupuestos antes del uno de enero, el artículo 134.4 de la Constitución prorroga automáticamente los anteriores.",
          trigger_word: "134.4",
          focus_id: "e1",
          callout: "Regla automática en la Constitución",
          elements: [
            { id: "e1", label: "Artículo constitucional", value: "Art. 134.4", num: 134, detail: "Evita el cierre administrativo del Estado el 1 de enero.", group: "left", date: "1978", x: 50, y: 45, highlight: true, logo: "", cue_word: "134.4" },
            { id: "e2", label: "Gasto cubierto", value: "Ordinario", num: null, detail: "Mantiene salarios públicos, pensiones y servicios ya aprobados.", group: "right", date: "", x: 50, y: 78, highlight: false, logo: "", cue_word: "prorroga" }
          ],
          links: []
        },
        {
          id: "sc2",
          role: "compare",
          duration: 4.1,
          diagram_type: "antes-despues-visual",
          is_qualitative: true,
          badge: "Contraste",
          title: "Izquierda y derecha discrepan",
          teaches_visually: "Compara el enfoque de medios de centro-izquierda y centro-derecha en igualdad visual.",
          voice_text: "Según medios de centro-izquierda, la prórroga sostiene partidas sociales mientras se negocia; en cambio, medios de centro-derecha advierten de debilidad parlamentaria y menos inversión.",
          subtitle: "Según medios de centro-izquierda, la prórroga sostiene partidas sociales mientras se negocia; en cambio, medios de centro-derecha advierten de debilidad parlamentaria y menos inversión.",
          trigger_word: "centro-derecha",
          focus_id: "p2",
          callout: "Contraste de enfoques editoriales",
          elements: [
            { id: "p1", label: "Enfoque izquierda (elDiario.es)", value: "Sostiene gasto social", num: null, detail: "Prioriza continuidad de servicios públicos y fondos europeos.", group: "left", date: "", x: 50, y: 30, highlight: false, logo: "", cue_word: "centro-izquierda" },
            { id: "p2", label: "Enfoque derecha (El Mundo)", value: "Frena previsibilidad", num: null, detail: "Señala incertidumbre fiscal y bloqueo de nuevas inversiones.", group: "right", date: "", x: 50, y: 72, highlight: true, logo: "", cue_word: "centro-derecha" }
          ],
          links: []
        },
        {
          id: "sc3",
          role: "build",
          duration: 3.8,
          diagram_type: "escala-visual",
          is_qualitative: false,
          badge: "Fact-check",
          title: "Reparto equilibrado de cobertura",
          teaches_visually: "Escala mostrando la distribución de cobertura y el dato verificado por Newtral.",
          voice_text: "Los verificadores aclaran que la prórroga no congela el Estado, pero obliga a usar decretos para cambios extraordinarios bajo las reglas fiscales de Bruselas.",
          subtitle: "Los verificadores aclaran que la prórroga no congela el Estado, pero obliga a usar decretos para cambios extraordinarios bajo las reglas fiscales de Bruselas.",
          trigger_word: "Bruselas",
          focus_id: "b2",
          callout: "Dato verificado · Newtral",
          elements: [
            { id: "b1", label: "Cobertura izquierda", value: "36 %", num: 36, detail: "Foco en protección social.", group: "left", date: "", x: 25, y: 50, highlight: false, logo: "", cue_word: "verificadores" },
            { id: "b2", label: "Cobertura centro", value: "28 %", num: 28, detail: "Foco técnico en reglas fiscales europeas.", group: "center", date: "", x: 50, y: 50, highlight: true, logo: "", cue_word: "Bruselas" },
            { id: "b3", label: "Cobertura derecha", value: "36 %", num: 36, detail: "Foco en control de gasto e inversión.", group: "right", date: "", x: 75, y: 50, highlight: false, logo: "", cue_word: "decretos" }
          ],
          links: []
        },
        {
          id: "sc4",
          role: "closing",
          duration: 3.8,
          diagram_type: "cierre",
          is_qualitative: true,
          badge: "Contraste abierto",
          title: "Compara fuentes antes de concluir",
          teaches_visually: "Cierre invitando a revisar las fuentes de izquierda, centro, derecha y Ground News en modo Texto.",
          voice_text: "Quédate con esto: la prórroga mantiene el funcionamiento diario, pero limita reformas nuevas. En modo Texto puedes contrastar cada medio y Ground News.",
          subtitle: "Quédate con esto: la prórroga mantiene el funcionamiento diario, pero limita reformas nuevas. En modo Texto puedes contrastar cada medio y Ground News.",
          trigger_word: "Ground News",
          focus_id: "c1",
          callout: "Abre Texto para ver las 3 versiones",
          elements: [
            { id: "c1", label: "Contrasta izquierda, centro y derecha", value: "GROUND NEWS", num: null, detail: "Todas las fuentes y su sesgo editorial en la ficha de estudio.", group: "right", date: "", x: 50, y: 50, highlight: true, logo: "", cue_word: "Ground News" }
          ],
          links: []
        }
      ]
    },
    study: {
      version: 1,
      level: "normal",
      summary_sentences: [
        "El artículo 134.4 de la Constitución prorroga automáticamente los Presupuestos Generales del Estado si no se aprueban antes del 1 de enero.",
        "Medios de centro-izquierda destacan que el mecanismo protege partidas sociales y fondos europeos mientras continúan las negociaciones.",
        "Medios de centro-derecha critican la debilidad parlamentaria y advierten de menor margen para nuevas inversiones plurianuales.",
        "En ambos casos, España sigue sujeta a la senda de gasto y reducción de déficit pactada con la Comisión Europea."
      ],
      simple_summary: [
        "Si no hay Presupuestos nuevos, siguen funcionando los del año anterior por mandato constitucional.",
        "La izquierda valora mantener el gasto social; la derecha critica la falta de estabilidad y nuevas inversiones.",
        "El Estado no se paraliza, pero aprobar grandes cambios resulta más complejo."
      ],
      steps: [
        { scene_id: "sc1", title: "Art. 134.4: prórroga automática", body: "Mantiene el gasto ordinario del Estado sin cierre administrativo.", diagram_type: "dato-clave", is_qualitative: false, elements: [], links: [] },
        { scene_id: "sc2", title: "Dos lecturas enfrentadas", body: "Continuidad social frente a estabilidad inversora y mayoría parlamentaria.", diagram_type: "antes-despues-visual", is_qualitative: true, elements: [], links: [] },
        { scene_id: "sc3", title: "Dato verificado", body: "Las reglas fiscales europeas siguen aplicando igual con cuentas prorrogadas.", diagram_type: "escala-visual", is_qualitative: false, elements: [], links: [] }
      ],
      flashcards: [
        { id: "fc1", tag: "Constitución", front: "¿Qué artículo regula la prórroga automática de los Presupuestos en España?", back: "El artículo 134.4 de la Constitución Española." },
        { id: "fc2", tag: "Enfoque izquierda", front: "¿Qué destacan medios de centro-izquierda sobre la prórroga?", back: "Que permite mantener partidas sociales y fondos europeos mientras se negocia una mayoría." },
        { id: "fc3", tag: "Enfoque derecha", front: "¿Qué critican medios de centro-derecha sobre gobernar con prórroga?", back: "La debilidad parlamentaria, menor previsibilidad inversora y dificultad para nuevas rebajas o inversiones." },
        { id: "fc4", tag: "Fact-check", front: "¿Paraliza la prórroga los salarios públicos o pensiones?", back: "No; mantiene los créditos ordinarios vigentes, aunque limita partidas nuevas plurianuales." }
      ]
    }
  },
  {
    id: "politica-internacional-defensa-ue-otan",
    canonical_url: "https://www.bbc.com/news/politics/europe-defense-nato-2-percent",
    kind: "news",
    category: "politica",
    category_label: "Política",
    politics_type: "internacional",
    headline: "Gasto en defensa en la UE: autonomía estratégica frente a gasto social",
    summary_beats: [
      "Los países europeos debaten cómo elevar la inversión en defensa por encima del umbral del 2 % del PIB pactado en la OTAN.",
      "Según medios progresistas europeos, priorizar presupuestos militares puede restar recursos a cohesión social y transición climática.",
      "Según medios conservadores, reforzar la disuasión propia es urgente para reducir la dependencia militar de Estados Unidos.",
      "La Comisión Europea estudia compras conjuntas y flexibilidad fiscal, aunque cada Parlamento nacional controla su presupuesto."
    ],
    takeaway: "Quédate con esto: el 2 % del PIB es una guía política de la OTAN, pero su financiación divide a socios del norte, este y sur europeo.",
    voice_script: "Europa debate cómo financiar un mayor gasto en defensa por encima del dos por ciento del PIB. Medios de centro-izquierda advierten de que desviar fondos puede debilitar programas sociales y climáticos; medios de centro-derecha defienden que invertir más en disuasión reduce la dependencia militar de Estados Unidos. El dato verificado: cada Estado decide su propio presupuesto nacional.",
    source_name: "BBC News / The Guardian / The Telegraph",
    source_url: "https://www.bbc.com/news/politics",
    published_at: "2026-12-28",
    tags: ["politica", "internacional", "ue", "otan", "defensa"],
    image_url: "/api/image/politica-internacional-defensa-ue-otan",
    image_prompt: "Editorial illustration of European Union diplomatic summit table with minimalist globe and balanced warm slate and amber lighting, clean magazine style, no text, no letters, no watermark",
    image_alt: "Ilustración editorial sobre la cumbre europea de defensa y política internacional",
    image_status: "pending",
    interaction_type: "parallax",
    voice_name: "Charon",
    created_at: "2026-12-28T07:20:00Z",
    politics: {
      type: "internacional",
      type_label: "Internacional",
      ground_news_url: "https://ground.news/",
      bias_distribution: { left: 33, center: 34, right: 33 },
      perspectives: [
        {
          side: "izquierda",
          side_label: "Enfoque izquierda",
          outlet: "The Guardian",
          bias_label: "Izquierda / Centro-izquierda",
          framing: "Advierte del riesgo de recortar fondos sociales, sanitarios y climáticos si el rearme europeo se financia sin nuevos ingresos fiscales ni control parlamentario.",
          url: "https://www.theguardian.com/politics"
        },
        {
          side: "centro",
          side_label: "Enfoque centro",
          outlet: "BBC News",
          bias_label: "Centro",
          framing: "Explica las diferencias geográficas y fiscales entre países fronterizos del este y economías más endeudadas del sur sobre compras conjuntas.",
          url: "https://www.bbc.com/news/politics"
        },
        {
          side: "derecha",
          side_label: "Enfoque derecha",
          outlet: "The Telegraph",
          bias_label: "Derecha / Centro-derecha",
          framing: "Sostiene que superar el 2 % del PIB en defensa es imprescindible para garantizar la seguridad europea y reducir la dependencia estratégica de Washington.",
          url: "https://www.telegraph.co.uk/politics/"
        }
      ],
      fact_check: {
        status: "Verificado",
        summary: "La meta del 2 % del PIB en defensa es una directriz política acordada por la OTAN en la cumbre de Gales (2014), no un impuesto recaudado por la alianza; cada país fija su presupuesto.",
        source_name: "Full Fact",
        url: "https://fullfact.org/"
      },
      sources: [
        { name: "The Guardian", bias: "izquierda", bias_label: "Izquierda / Centro-izquierda", url: "https://www.theguardian.com/politics" },
        { name: "BBC News", bias: "centro", bias_label: "Centro", url: "https://www.bbc.com/news/politics" },
        { name: "The Telegraph", bias: "derecha", bias_label: "Derecha / Centro-derecha", url: "https://www.telegraph.co.uk/politics/" },
        { name: "Full Fact", bias: "fact_check", bias_label: "Verificación independiente", url: "https://fullfact.org/" },
        { name: "Ground News", bias: "agregador", bias_label: "Agregador de sesgos", url: "https://ground.news/" }
      ]
    },
    explainer: {
      version: 3,
      revision: 12,
      format: "diagram-2d",
      style: "tekia-short",
      hook_banner: "2 % DEL PIB · DEBATE EUROPEO",
      level: "normal",
      total_duration: 15.6,
      hook_question: "¿Cómo divide a Europa la meta de superar el 2 % del PIB en defensa?",
      scenes: [
        {
          id: "sc1",
          role: "hook",
          duration: 3.9,
          diagram_type: "dato-clave",
          is_qualitative: false,
          badge: "Referencia OTAN",
          title: "El umbral del 2 % del PIB",
          teaches_visually: "Destaca la cifra del 2 % del PIB pactada en la cumbre de Gales de 2014.",
          voice_text: "La Unión Europea y los aliados de la OTAN debaten cómo superar el objetivo del dos por ciento del PIB en defensa acordado desde 2014.",
          subtitle: "La Unión Europea y los aliados de la OTAN debaten cómo superar el objetivo del dos por ciento del PIB en defensa acordado desde 2014.",
          trigger_word: "dos",
          focus_id: "e1",
          callout: "Directriz de la cumbre de Gales (2014)",
          elements: [
            { id: "e1", label: "Objetivo de referencia OTAN", value: "2 % PIB", num: 2, detail: "Cada Parlamento nacional aprueba su propio presupuesto.", group: "left", date: "2014", x: 50, y: 48, highlight: true, logo: "", cue_word: "dos" }
          ],
          links: []
        },
        {
          id: "sc2",
          role: "compare",
          duration: 4.1,
          diagram_type: "antes-despues-visual",
          is_qualitative: true,
          badge: "Dos prioridades",
          title: "Cohesión social o disuasión",
          teaches_visually: "Contrasta las posturas de The Guardian (izquierda) y The Telegraph (derecha).",
          voice_text: "Según The Guardian, aumentar gasto militar sin nuevos ingresos amenaza partidas sociales y verdes; según The Telegraph, no invertir suficiente compromete la seguridad europea.",
          subtitle: "Según The Guardian, aumentar gasto militar sin nuevos ingresos amenaza partidas sociales y verdes; según The Telegraph, no invertir suficiente compromete la seguridad europea.",
          trigger_word: "Telegraph",
          focus_id: "p2",
          callout: "Izquierda vs. Derecha en Europa",
          elements: [
            { id: "p1", label: "The Guardian (Izquierda)", value: "Proteger gasto social", num: null, detail: "Pide control democrático y evitar recortes sociales.", group: "left", date: "", x: 50, y: 30, highlight: false, logo: "", cue_word: "Guardian" },
            { id: "p2", label: "The Telegraph (Derecha)", value: "Priorizar disuasión", num: null, detail: "Defiende mayor inversión y autonomía frente a EE. UU.", group: "right", date: "", x: 50, y: 72, highlight: true, logo: "", cue_word: "Telegraph" }
          ],
          links: []
        },
        {
          id: "sc3",
          role: "build",
          duration: 3.8,
          diagram_type: "escala-visual",
          is_qualitative: false,
          badge: "Fact-check",
          title: "Cada país controla su presupuesto",
          teaches_visually: "Muestra la cobertura equilibrada y el dato verificado por Full Fact.",
          voice_text: "Full Fact recuerda que la OTAN no cobra ese dos por ciento como cuota fija: cada gobierno decide cuánto destina y cómo lo financia.",
          subtitle: "Full Fact recuerda que la OTAN no cobra ese dos por ciento como cuota fija: cada gobierno decide cuánto destina y cómo lo financia.",
          trigger_word: "Full Fact",
          focus_id: "c2",
          callout: "Verificado · Full Fact",
          elements: [
            { id: "c1", label: "Izquierda", value: "33 %", num: 33, detail: "Foco en cohesión y clima.", group: "left", date: "", x: 25, y: 50, highlight: false, logo: "", cue_word: "OTAN" },
            { id: "c2", label: "Centro", value: "34 %", num: 34, detail: "Foco en compras conjuntas UE.", group: "center", date: "", x: 50, y: 50, highlight: true, logo: "", cue_word: "Full Fact" },
            { id: "c3", label: "Derecha", value: "33 %", num: 33, detail: "Foco en disuasión y soberanía.", group: "right", date: "", x: 75, y: 50, highlight: false, logo: "", cue_word: "gobierno" }
          ],
          links: []
        },
        {
          id: "sc4",
          role: "closing",
          duration: 3.8,
          diagram_type: "cierre",
          is_qualitative: true,
          badge: "Contraste abierto",
          title: "Explora todas las versiones",
          teaches_visually: "Invita a consultar las fuentes internacionales y Ground News en la vista Texto.",
          voice_text: "Quédate con esto: la discusión europea ya no es solo cuánto gastar, sino si se financia con deuda común o presupuestos nacionales.",
          subtitle: "Quédate con esto: la discusión europea ya no es solo cuánto gastar, sino si se financia con deuda común o presupuestos nacionales.",
          trigger_word: "deuda",
          focus_id: "k1",
          callout: "Fuentes y sesgos en modo Texto",
          elements: [
            { id: "k1", label: "Deuda común vs. gasto nacional", value: "GROUND NEWS", num: null, detail: "Consulta enlaces a BBC, Guardian, Telegraph y Full Fact.", group: "right", date: "", x: 50, y: 50, highlight: true, logo: "", cue_word: "deuda" }
          ],
          links: []
        }
      ]
    },
    study: {
      version: 1,
      level: "normal",
      summary_sentences: [
        "La Unión Europea debate cómo financiar un aumento del gasto en defensa por encima del 2 % del PIB marcado como guía en la OTAN.",
        "Medios de centro-izquierda alertan del impacto sobre el Estado del bienestar y la inversión climática.",
        "Medios de centro-derecha consideran urgente reforzar la capacidad militar europea para reducir la dependencia de Estados Unidos.",
        "Cada Parlamento nacional conserva la soberanía sobre su presupuesto, mientras Bruselas negocia mecanismos de compras conjuntas."
      ],
      simple_summary: [
        "Europa discute si aumentar el presupuesto militar con deuda común o con fondos de cada país.",
        "Un lado teme recortes sociales; el otro advierte de vulnerabilidad geopolítica.",
        "El 2 % del PIB es una meta política de la OTAN, no un pago directo a la alianza."
      ],
      steps: [
        { scene_id: "sc1", title: "Umbral del 2 % del PIB", body: "Acordado en la cumbre de la OTAN en Gales (2014).", diagram_type: "dato-clave", is_qualitative: false, elements: [], links: [] },
        { scene_id: "sc2", title: "Cohesión social o disuasión", body: "Contraste entre prioridades sociales y seguridad estratégica.", diagram_type: "antes-despues-visual", is_qualitative: true, elements: [], links: [] },
        { scene_id: "sc3", title: "Soberanía presupuestaria", body: "Cada Estado miembro fija su gasto anual.", diagram_type: "escala-visual", is_qualitative: false, elements: [], links: [] }
      ],
      flashcards: [
        { id: "fc1", tag: "Origen", front: "¿Cuándo fijó la OTAN la referencia del 2 % del PIB en defensa?", back: "En la cumbre de Gales de 2014." },
        { id: "fc2", tag: "Enfoque izquierda", front: "¿Cuál es la principal preocupación de medios progresistas europeos?", back: "Que el rearme desplace financiación destinada a servicios públicos y transición climática." },
        { id: "fc3", tag: "Enfoque derecha", front: "¿Qué argumentan los medios conservadores europeos?", back: "Que superar el 2 % del PIB es necesario para la disuasión propia y menor dependencia de EE. UU." },
        { id: "fc4", tag: "Fact-check", front: "¿Recauda la OTAN directamente el 2 % del PIB de cada país?", back: "No; es una guía de gasto nacional aprobada por cada Parlamento." }
      ]
    }
  },
  {
    id: "politica-economia-aranceles-comercio-global",
    canonical_url: "https://es.euronews.com/economia-politica-aranceles-comercio-global",
    kind: "news",
    category: "politica",
    category_label: "Política",
    politics_type: "economia_politica",
    headline: "Aranceles y política industrial: proteger empleo local o encarecer precios",
    summary_beats: [
      "Las subidas de aranceles entre grandes bloques comerciales reabren el choque entre proteccionismo industrial y libre comercio.",
      "Según medios de centro-izquierda, apoyar la industria local exige condiciones laborales y transición verde, pero los aranceles masivos encarecen la cesta básica.",
      "Según medios de centro-derecha, reducir regulaciones impulsa la competitividad, aunque sectores conservadores respaldan aranceles selectivos frente a subsidios extranjeros.",
      "En aduana, el arancel lo paga la empresa importadora del país comprador y suele repercutir parcialmente en el precio final."
    ],
    takeaway: "Quédate con esto: un arancel no lo abona el gobierno exportador, sino el importador local, con efecto directo en precios y márgenes.",
    voice_script: "Las tensiones arancelarias entre Estados Unidos, Europa y Asia dividen el debate económico. Medios de centro-izquierda piden política industrial con empleo de calidad y temen subidas en la cesta de la compra; medios de centro-derecha discrepan entre defender el libre comercio sin trabas o usar aranceles selectivos. El dato clave: en aduana paga el importador local.",
    source_name: "Euronews / elDiario.es / The Telegraph",
    source_url: "https://es.euronews.com/",
    published_at: "2026-12-27",
    tags: ["politica", "economia_politica", "aranceles", "comercio"],
    image_url: "/api/image/politica-economia-aranceles-comercio-global",
    image_prompt: "Editorial illustration of international shipping containers and balanced economic scales in warm charcoal and amber light, clean modern magazine style, no text, no letters, no watermark",
    image_alt: "Contenedores comerciales simbolizando el debate político sobre aranceles",
    image_status: "pending",
    interaction_type: "parallax",
    voice_name: "Puck",
    created_at: "2026-12-27T07:25:00Z",
    politics: {
      type: "economia_politica",
      type_label: "Economía política",
      ground_news_url: "https://ground.news/",
      bias_distribution: { left: 34, center: 32, right: 34 },
      perspectives: [
        {
          side: "izquierda",
          side_label: "Enfoque izquierda",
          outlet: "elDiario.es",
          bias_label: "Izquierda / Centro-izquierda",
          framing: "Defiende inversión industrial pública vinculada a derechos laborales y descarbonización, alertando de que los aranceles generalizados actúan como un impuesto regresivo al consumo.",
          url: "https://www.eldiario.es/"
        },
        {
          side: "centro",
          side_label: "Enfoque centro",
          outlet: "Euronews",
          bias_label: "Centro",
          framing: "Analiza cómo la combinación de aranceles y subvenciones transforma las cadenas de suministro entre EE. UU., la Unión Europea y Asia.",
          url: "https://es.euronews.com/"
        },
        {
          side: "derecha",
          side_label: "Enfoque derecha",
          outlet: "The Telegraph",
          bias_label: "Derecha / Centro-derecha",
          framing: "Critica el exceso regulatorio y advierte del daño de las guerras comerciales al crecimiento, mientras sectores soberanistas respaldan aranceles selectivos para proteger fábricas locales.",
          url: "https://www.telegraph.co.uk/politics/"
        }
      ],
      fact_check: {
        status: "En contexto",
        summary: "Un arancel se recauda en la aduana del país importador y lo abona la empresa que importa el bien; cuánto se traslada al consumidor final depende de la competencia y elasticidad de cada producto.",
        source_name: "Maldita.es",
        url: "https://maldita.es/"
      },
      sources: [
        { name: "elDiario.es", bias: "izquierda", bias_label: "Izquierda / Centro-izquierda", url: "https://www.eldiario.es/" },
        { name: "Euronews España", bias: "centro", bias_label: "Centro", url: "https://es.euronews.com/" },
        { name: "The Telegraph", bias: "derecha", bias_label: "Derecha / Centro-derecha", url: "https://www.telegraph.co.uk/politics/" },
        { name: "Maldita.es", bias: "fact_check", bias_label: "Verificación independiente", url: "https://maldita.es/" },
        { name: "Ground News", bias: "agregador", bias_label: "Agregador de sesgos", url: "https://ground.news/" }
      ]
    },
    explainer: {
      version: 3,
      revision: 12,
      format: "diagram-2d",
      style: "tekia-short",
      hook_banner: "ARANCELES · QUIÉN PAGA",
      level: "normal",
      total_duration: 15.6,
      hook_question: "¿Quién paga realmente un arancel cuando sube la tensión comercial?",
      scenes: [
        {
          id: "sc1",
          role: "hook",
          duration: 3.9,
          diagram_type: "red",
          is_qualitative: true,
          badge: "Mecanismo real",
          title: "El arancel se paga en aduana",
          teaches_visually: "Red conectando exportador, aduana local, importador y consumidor final.",
          voice_text: "Cuando un país impone un arancel, no cobra al gobierno extranjero: el impuesto lo abona en aduana la empresa importadora local.",
          subtitle: "Cuando un país impone un arancel, no cobra al gobierno extranjero: el impuesto lo abona en aduana la empresa importadora local.",
          trigger_word: "importadora",
          focus_id: "n2",
          callout: "Recaudado en la frontera local",
          elements: [
            { id: "n1", label: "Producto importado", value: "Origen", num: null, detail: "Llega a frontera con precio base.", group: "left", date: "", x: 24, y: 45, highlight: false, logo: "", cue_word: "arancel" },
            { id: "n2", label: "Empresa importadora", value: "PAGA EN ADUANA", num: null, detail: "Liquida el arancel ante Hacienda local.", group: "right", date: "", x: 52, y: 45, highlight: true, logo: "", cue_word: "importadora" },
            { id: "n3", label: "Precio al consumidor", value: "Repercusión", num: null, detail: "Puede absorber margen o subir el precio final.", group: "right", date: "", x: 80, y: 45, highlight: false, logo: "", cue_word: "local" }
          ],
          links: [{ from: "n1", to: "n2", label: "aduana" }, { from: "n2", to: "n3", label: "coste" }]
        },
        {
          id: "sc2",
          role: "compare",
          duration: 4.1,
          diagram_type: "antes-despues-visual",
          is_qualitative: true,
          badge: "Dos lecturas",
          title: "Protección laboral vs. libre mercado",
          teaches_visually: "Contrasta los argumentos económicos de izquierda y derecha.",
          voice_text: "Medios de centro-izquierda temen un encarecimiento regresivo para familias; en el bloque conservador chocan la defensa del libre comercio y el proteccionismo industrial selectivo.",
          subtitle: "Medios de centro-izquierda temen un encarecimiento regresivo para familias; en el bloque conservador chocan la defensa del libre comercio y el proteccionismo industrial selectivo.",
          trigger_word: "conservador",
          focus_id: "p2",
          callout: "Debate abierto en todo el espectro",
          elements: [
            { id: "p1", label: "Enfoque izquierda (elDiario.es)", value: "Impacto en familias", num: null, detail: "Pide política industrial verde sin encarecer básicos.", group: "left", date: "", x: 50, y: 30, highlight: false, logo: "", cue_word: "centro-izquierda" },
            { id: "p2", label: "Enfoque derecha (Telegraph)", value: "Competitividad", num: null, detail: "Debate entre libre mercado y defensa de fábricas locales.", group: "right", date: "", x: 50, y: 72, highlight: true, logo: "", cue_word: "conservador" }
          ],
          links: []
        },
        {
          id: "sc3",
          role: "build",
          duration: 3.8,
          diagram_type: "escala-visual",
          is_qualitative: false,
          badge: "Cobertura",
          title: "Tres ópticas sobre el comercio",
          teaches_visually: "Escala mostrando la distribución de fuentes contrastadas.",
          voice_text: "Según Euronews y verificadores como Maldita, el efecto real en inflación depende de si existen fabricantes alternativos dentro del propio bloque.",
          subtitle: "Según Euronews y verificadores como Maldita, el efecto real en inflación depende de si existen fabricantes alternativos dentro del propio bloque.",
          trigger_word: "inflación",
          focus_id: "e2",
          callout: "En contexto · Maldita.es",
          elements: [
            { id: "e1", label: "Izquierda", value: "34 %", num: 34, detail: "Foco en consumo y empleo.", group: "left", date: "", x: 25, y: 50, highlight: false, logo: "", cue_word: "Euronews" },
            { id: "e2", label: "Centro", value: "32 %", num: 32, detail: "Foco en cadenas de suministro.", group: "center", date: "", x: 50, y: 50, highlight: true, logo: "", cue_word: "inflación" },
            { id: "e3", label: "Derecha", value: "34 %", num: 34, detail: "Foco en regulación y competencia.", group: "right", date: "", x: 75, y: 50, highlight: false, logo: "", cue_word: "bloque" }
          ],
          links: []
        },
        {
          id: "sc4",
          role: "closing",
          duration: 3.8,
          diagram_type: "cierre",
          is_qualitative: true,
          badge: "Contraste abierto",
          title: "Revisa ambas caras económicas",
          teaches_visually: "Cierre remitiendo a la comparativa de medios y Ground News.",
          voice_text: "Quédate con esto: detrás de cada arancel hay un equilibrio entre proteger producción interna y evitar subidas de precios. Contrasta las fuentes en Texto.",
          subtitle: "Quédate con esto: detrás de cada arancel hay un equilibrio entre proteger producción interna y evitar subidas de precios. Contrasta las fuentes en Texto.",
          trigger_word: "precios",
          focus_id: "c1",
          callout: "Ver fuentes y fact-check en Texto",
          elements: [
            { id: "c1", label: "Producción interna vs. coste final", value: "GROUND NEWS", num: null, detail: "Enlaces directos a medios de izquierda, centro y derecha.", group: "right", date: "", x: 50, y: 50, highlight: true, logo: "", cue_word: "precios" }
          ],
          links: []
        }
      ]
    },
    study: {
      version: 1,
      level: "normal",
      summary_sentences: [
        "Los aranceles aduaneros enfrentan la protección de sectores industriales estratégicos con el riesgo de inflación para consumidores.",
        "Medios de centro-izquierda priorizan empleo de calidad y temen que las barreras generalizadas encarezcan bienes básicos.",
        "Medios de centro-derecha debaten entre menos regulación y libre comercio frente a aranceles selectivos ante competencia subsidiada.",
        "En términos técnicos, el arancel lo paga la empresa importadora en la aduana del país comprador."
      ],
      simple_summary: [
        "Un arancel es un impuesto de aduana que paga quien importa un producto del extranjero.",
        "Puede proteger fábricas locales, pero también subir el precio que pagas en tienda.",
        "Cada espectro político pone el acento en empleos, regulación o coste de vida."
      ],
      steps: [
        { scene_id: "sc1", title: "Quién paga en aduana", body: "La empresa importadora local liquida el impuesto.", diagram_type: "red", is_qualitative: true, elements: [], links: [] },
        { scene_id: "sc2", title: "Contraste económico", body: "Impacto en familias frente a competitividad y protección industrial.", diagram_type: "antes-despues-visual", is_qualitative: true, elements: [], links: [] },
        { scene_id: "sc3", title: "Efecto en precios", body: "Depende de si existen sustitutos locales competitivos.", diagram_type: "escala-visual", is_qualitative: false, elements: [], links: [] }
      ],
      flashcards: [
        { id: "fc1", tag: "Fact-check", front: "¿Quién abona directamente un arancel en aduana?", back: "La empresa importadora del país comprador, no el gobierno extranjero." },
        { id: "fc2", tag: "Enfoque izquierda", front: "¿Qué riesgo destacan medios de centro-izquierda sobre aranceles masivos?", back: "Que actúan como un coste regresivo que encarece bienes básicos para las familias." },
        { id: "fc3", tag: "Enfoque derecha", front: "¿Qué tensiones aparecen en el enfoque de centro-derecha?", back: "Entre defender el libre comercio sin trabas y aplicar aranceles selectivos para proteger la industria nacional." },
        { id: "fc4", tag: "Inflación", front: "¿De qué depende que un arancel suba el precio final?", back: "De la elasticidad del producto y de si existen fabricantes locales alternativos." }
      ]
    }
  },
  {
    id: "politica-elecciones-ley-dhondt-circunscripciones",
    canonical_url: "https://www.politico.eu/article/spain-dhondt-electoral-districts-analysis",
    kind: "news",
    category: "politica",
    category_label: "Política",
    politics_type: "elecciones",
    headline: "Sistema D'Hondt y provincias: por qué un escaño no cuesta los mismos votos",
    summary_beats: [
      "En España, los 350 escaños del Congreso se reparten por provincias con un mínimo inicial de dos diputados por circunscripción.",
      "Según medios de centro-izquierda, el tamaño reducido de muchas provincias penaliza a partidos estatales menores frente a una circunscripción más proporcional.",
      "Según medios de centro-derecha, el modelo provincial garantiza voz a territorios despoblados y facilita mayorías parlamentarias más estables.",
      "Los análisis electorales coinciden en que el factor más determinante no es la fórmula D'Hondt, sino el pequeño número de escaños por provincia."
    ],
    takeaway: "Quédate con esto: en el Congreso influye más el tamaño de cada provincia (mínimo 2 escaños) que la regla matemática D'Hondt.",
    voice_script: "¿Por qué un escaño no cuesta los mismos votos en toda España? Según medios de centro-izquierda, las circunscripciones pequeñas perjudican la proporcionalidad de partidos estatales medianos; según medios de centro-derecha, protegen la representación territorial y la gobernabilidad. El dato verificado: la clave es el mínimo de dos escaños por provincia fijado por la LOREG.",
    source_name: "Politico Europe / Público / ABC",
    source_url: "https://www.politico.eu/",
    published_at: "2026-12-27",
    tags: ["politica", "elecciones", "dhondt", "congreso"],
    image_url: "/api/image/politica-elecciones-ley-dhondt-circunscripciones",
    image_prompt: "Editorial geometric illustration of ballot box and balanced parliamentary hemicycle seats in warm slate and terracotta lighting, clean magazine style, no text, no letters, no watermark",
    image_alt: "Hemiciclo y urna simbolizando el debate sobre el sistema electoral",
    image_status: "pending",
    interaction_type: "parallax",
    voice_name: "Sulafat",
    created_at: "2026-12-27T07:15:00Z",
    politics: {
      type: "elecciones",
      type_label: "Elecciones",
      ground_news_url: "https://ground.news/",
      bias_distribution: { left: 35, center: 30, right: 35 },
      perspectives: [
        {
          side: "izquierda",
          side_label: "Enfoque izquierda",
          outlet: "Público",
          bias_label: "Izquierda / Centro-izquierda",
          framing: "Señala que las circunscripciones provinciales pequeñas generan un sesgo mayoritario que resta representación a fuerzas estatales terceras y cuartas.",
          url: "https://www.publico.es/"
        },
        {
          side: "centro",
          side_label: "Enfoque centro",
          outlet: "Politico Europe",
          bias_label: "Centro",
          framing: "Compara el sistema español con otras democracias europeas y muestra cómo la magnitud del distrito pesa más que la fórmula D'Hondt.",
          url: "https://www.politico.eu/"
        },
        {
          side: "derecha",
          side_label: "Enfoque derecha",
          outlet: "ABC",
          bias_label: "Derecha / Centro-derecha",
          framing: "Defiende el reparto provincial como garantía de equilibrio territorial frente a las grandes urbes y herramienta para evitar bloqueos por hiperfragmentación.",
          url: "https://www.abc.es/espana/"
        }
      ],
      fact_check: {
        status: "Verificado",
        summary: "La LOREG asigna 350 diputados con un mínimo inicial de 2 por provincia (1 en Ceuta y 1 en Melilla) y reparte los 248 restantes según población; ese mínimo explica la principal diferencia de votos por escaño.",
        source_name: "Maldita.es",
        url: "https://maldita.es/"
      },
      sources: [
        { name: "Público", bias: "izquierda", bias_label: "Izquierda / Centro-izquierda", url: "https://www.publico.es/" },
        { name: "Politico Europe", bias: "centro", bias_label: "Centro", url: "https://www.politico.eu/" },
        { name: "ABC", bias: "derecha", bias_label: "Derecha / Centro-derecha", url: "https://www.abc.es/espana/" },
        { name: "Maldita.es", bias: "fact_check", bias_label: "Verificación independiente", url: "https://maldita.es/" },
        { name: "Ground News", bias: "agregador", bias_label: "Agregador de sesgos", url: "https://ground.news/" }
      ]
    },
    explainer: {
      version: 3,
      revision: 12,
      format: "diagram-2d",
      style: "tekia-short",
      hook_banner: "350 ESCAÑOS · FACTOR PROVINCIA",
      level: "normal",
      total_duration: 15.6,
      hook_question: "¿Es la fórmula D'Hondt o el reparto por provincias lo que cambia el valor de cada escaño?",
      scenes: [
        {
          id: "sc1",
          role: "hook",
          duration: 3.9,
          diagram_type: "dato-clave",
          is_qualitative: false,
          badge: "Dato LOREG",
          title: "350 escaños y mínimo 2 por provincia",
          teaches_visually: "Destaca los 350 diputados del Congreso y el suelo fijo de 2 por provincia.",
          voice_text: "El Congreso tiene 350 escaños, pero la ley asigna primero dos diputados fijos a cada provincia antes de repartir el resto por población.",
          subtitle: "El Congreso tiene 350 escaños, pero la ley asigna primero dos diputados fijos a cada provincia antes de repartir el resto por población.",
          trigger_word: "350",
          focus_id: "e1",
          callout: "2 escaños fijos por provincia (LOREG)",
          elements: [
            { id: "e1", label: "Diputados del Congreso", value: "350 escaños", num: 350, detail: "102 fijos territoriales y 248 por población.", group: "left", date: "", x: 50, y: 45, highlight: true, logo: "", cue_word: "350" },
            { id: "e2", label: "Mínimo provincial", value: "2 fijos", num: 2, detail: "1 en Ceuta y 1 en Melilla.", group: "right", date: "", x: 50, y: 78, highlight: false, logo: "", cue_word: "dos" }
          ],
          links: []
        },
        {
          id: "sc2",
          role: "compare",
          duration: 4.1,
          diagram_type: "antes-despues-visual",
          is_qualitative: true,
          badge: "Debate electoral",
          title: "Proporcionalidad vs. territorio",
          teaches_visually: "Contrasta las visiones de Público (izquierda) y ABC (derecha).",
          voice_text: "Medios de centro-izquierda como Público piden mayor proporcionalidad para partidos estatales; medios de centro-derecha como ABC defienden la voz de provincias despobladas y mayor estabilidad.",
          subtitle: "Medios de centro-izquierda como Público piden mayor proporcionalidad para partidos estatales; medios de centro-derecha como ABC defienden la voz de provincias despobladas y mayor estabilidad.",
          trigger_word: "ABC",
          focus_id: "p2",
          callout: "Dos principios democráticos en tensión",
          elements: [
            { id: "p1", label: "Público (Izquierda)", value: "Más proporcionalidad", num: null, detail: "Critica que partidos estatales pierdan escaños en distritos pequeños.", group: "left", date: "", x: 50, y: 30, highlight: false, logo: "", cue_word: "Público" },
            { id: "p2", label: "ABC (Derecha)", value: "Peso territorial", num: null, detail: "Destaca representación rural y gobiernos menos fragmentados.", group: "right", date: "", x: 50, y: 72, highlight: true, logo: "", cue_word: "ABC" }
          ],
          links: []
        },
        {
          id: "sc3",
          role: "build",
          duration: 3.8,
          diagram_type: "escala-visual",
          is_qualitative: false,
          badge: "Fact-check",
          title: "El tamaño del distrito pesa más",
          teaches_visually: "Compara el reparto de cobertura y el consenso técnico verificado por Maldita.es.",
          voice_text: "Los verificadores coinciden en que el reparto desigual nace sobre todo del tamaño de las provincias, más que de la regla matemática D'Hondt.",
          subtitle: "Los verificadores coinciden en que el reparto desigual nace sobre todo del tamaño de las provincias, más que de la regla matemática D'Hondt.",
          trigger_word: "D'Hondt",
          focus_id: "e2",
          callout: "Verificado · Maldita.es",
          elements: [
            { id: "e1", label: "Izquierda", value: "35 %", num: 35, detail: "Foco en proporcionalidad estatal.", group: "left", date: "", x: 25, y: 50, highlight: false, logo: "", cue_word: "verificadores" },
            { id: "e2", label: "Centro", value: "30 %", num: 30, detail: "Comparativa técnica europea.", group: "center", date: "", x: 50, y: 50, highlight: true, logo: "", cue_word: "D'Hondt" },
            { id: "e3", label: "Derecha", value: "35 %", num: 35, detail: "Foco en equilibrio territorial.", group: "right", date: "", x: 75, y: 50, highlight: false, logo: "", cue_word: "provincias" }
          ],
          links: []
        },
        {
          id: "sc4",
          role: "closing",
          duration: 3.8,
          diagram_type: "cierre",
          is_qualitative: true,
          badge: "Contraste abierto",
          title: "Compara argumentos en modo Texto",
          teaches_visually: "Cierre invitando a revisar las fuentes y flashcards sobre elecciones.",
          voice_text: "Quédate con esto: reformar el sistema electoral implica elegir cuánto pesar a cada votante frente a cada territorio. Contrasta ambas posturas en Texto.",
          subtitle: "Quédate con esto: reformar el sistema electoral implica elegir cuánto pesar a cada votante frente a cada territorio. Contrasta ambas posturas en Texto.",
          trigger_word: "territorio",
          focus_id: "c1",
          callout: "Ver fuentes y fact-check en Texto",
          elements: [
            { id: "c1", label: "Voto proporcional vs. representación territorial", value: "GROUND NEWS", num: null, detail: "Consulta Público, Politico Europe, ABC y Maldita.es.", group: "right", date: "", x: 50, y: 50, highlight: true, logo: "", cue_word: "territorio" }
          ],
          links: []
        }
      ]
    },
    study: {
      version: 1,
      level: "normal",
      summary_sentences: [
        "La ley electoral española reparte 350 escaños asignando un mínimo inicial de 2 por provincia y distribuyendo los 248 restantes según población.",
        "Medios de centro-izquierda defienden ampliar la proporcionalidad para no penalizar a fuerzas estatales terceras y cuartas.",
        "Medios de centro-derecha valoran la representación garantizada a provincias menos pobladas y la mayor estabilidad de mayorías.",
        "El consenso técnico confirma que el tamaño pequeño de las circunscripciones influye más que la propia regla D'Hondt."
      ],
      simple_summary: [
        "Cada provincia empieza con 2 escaños fijos antes de repartir el resto por población.",
        "Eso da más peso territorial a provincias pequeñas y exige menos votos por escaño allí.",
        "El debate enfrenta proporcionalidad pura frente a equilibrio territorial y estabilidad."
      ],
      steps: [
        { scene_id: "sc1", title: "350 escaños y mínimo 2", body: "102 escaños territoriales fijos y 248 según población.", diagram_type: "dato-clave", is_qualitative: false, elements: [], links: [] },
        { scene_id: "sc2", title: "Proporcionalidad vs. territorio", body: "Dos valores legítimos en debate electoral.", diagram_type: "antes-despues-visual", is_qualitative: true, elements: [], links: [] },
        { scene_id: "sc3", title: "Tamaño del distrito", body: "Influye más en el resultado que la fórmula D'Hondt.", diagram_type: "escala-visual", is_qualitative: false, elements: [], links: [] }
      ],
      flashcards: [
        { id: "fc1", tag: "LOREG", front: "¿Cuántos escaños fijos recibe cada provincia inicialmente en el Congreso?", back: "2 escaños fijos por provincia (y 1 en Ceuta y 1 en Melilla)." },
        { id: "fc2", tag: "Fact-check", front: "¿Qué factor pesa más en la diferencia de votos por escaño: D'Hondt o el tamaño provincial?", back: "El tamaño reducido de las circunscripciones provinciales." },
        { id: "fc3", tag: "Enfoque izquierda", front: "¿Qué reforma suelen apoyar medios de centro-izquierda?", back: "Sistemas más proporcionales que reduzcan la penalización a partidos estatales medianos." },
        { id: "fc4", tag: "Enfoque derecha", front: "¿Qué ventaja destacan medios de centro-derecha en el modelo provincial?", back: "Garantizar representación a la España despoblada y favorecer mayorías más estables." }
      ]
    }
  },
  {
    id: "politica-instituciones-independencia-judicial-ue",
    canonical_url: "https://elpais.com/espana/estado-de-derecho-consejos-judiciales-ue",
    kind: "news",
    category: "politica",
    category_label: "Política",
    politics_type: "instituciones",
    headline: "Cómo se eligen los consejos judiciales en la UE y qué recomienda Bruselas",
    summary_beats: [
      "El Informe anual sobre el Estado de Derecho de la Comisión Europea evalúa cómo cada país garantiza la independencia de sus órganos judiciales.",
      "Según medios de centro-izquierda, la elección parlamentaria por mayoría reforzada aporta legitimidad democrática y evita el corporativismo judicial.",
      "Según medios de centro-derecha, que al menos la mitad de los vocales sean elegidos por los propios jueces reduce la influencia partidista.",
      "Bruselas recomienda que al menos la mitad sean jueces elegidos por sus pares, dejando a cada Estado diseñar la reforma legal."
    ],
    takeaway: "Quédate con esto: Europa pide estándares de independencia y evitar bloqueos, pero cada país decide su modelo constitucional.",
    voice_script: "¿Quién debe elegir a los miembros de los consejos judiciales? Según medios de centro-izquierda, la intervención parlamentaria por mayoría cualificada aporta legitimidad democrática; según medios de centro-derecha, los jueces deben elegir directamente a sus vocales para frenar el partidismo. La Comisión Europea recomienda que al menos la mitad sean elegidos por sus pares.",
    source_name: "El País / Público / ABC",
    source_url: "https://elpais.com/espana/",
    published_at: "2026-12-26",
    tags: ["politica", "instituciones", "justicia", "ue"],
    image_url: "/api/image/politica-instituciones-independencia-judicial-ue",
    image_prompt: "Editorial architectural illustration of classical justice courthouse columns and balanced scales in warm dusk lighting, clean modern magazine aesthetic, no text, no letters, no watermark",
    image_alt: "Columnas institucionales simbolizando el debate sobre independencia judicial en Europa",
    image_status: "pending",
    interaction_type: "parallax",
    voice_name: "Aoede",
    created_at: "2026-12-26T07:25:00Z",
    politics: {
      type: "instituciones",
      type_label: "Instituciones",
      ground_news_url: "https://ground.news/",
      bias_distribution: { left: 35, center: 30, right: 35 },
      perspectives: [
        {
          side: "izquierda",
          side_label: "Enfoque izquierda",
          outlet: "Público",
          bias_label: "Izquierda / Centro-izquierda",
          framing: "Defiende que la participación parlamentaria por mayoría cualificada vincula el gobierno judicial a la soberanía popular y evita un órgano cerrado corporativo.",
          url: "https://www.publico.es/"
        },
        {
          side: "centro",
          side_label: "Enfoque centro",
          outlet: "El País",
          bias_label: "Centro",
          framing: "Detalla las recomendaciones del Informe sobre el Estado de Derecho de la Comisión Europea y la necesidad de pactos que impidan bloqueos prolongados.",
          url: "https://elpais.com/espana/"
        },
        {
          side: "derecha",
          side_label: "Enfoque derecha",
          outlet: "ABC",
          bias_label: "Derecha / Centro-derecha",
          framing: "Reclama que los jueces elijan directamente a los vocales judiciales siguiendo los estándares europeos para reducir cuotas partidistas.",
          url: "https://www.abc.es/espana/"
        }
      ],
      fact_check: {
        status: "Verificado",
        summary: "El Informe sobre el Estado de Derecho de la Comisión Europea (basado en estándares del Consejo de Europa) recomienda que al menos la mitad de los miembros de los consejos judiciales sean jueces elegidos por sus pares.",
        source_name: "Newtral",
        url: "https://www.newtral.es/"
      },
      sources: [
        { name: "Público", bias: "izquierda", bias_label: "Izquierda / Centro-izquierda", url: "https://www.publico.es/" },
        { name: "El País", bias: "centro", bias_label: "Centro", url: "https://elpais.com/espana/" },
        { name: "ABC", bias: "derecha", bias_label: "Derecha / Centro-derecha", url: "https://www.abc.es/espana/" },
        { name: "Newtral", bias: "fact_check", bias_label: "Verificación independiente", url: "https://www.newtral.es/" },
        { name: "Ground News", bias: "agregador", bias_label: "Agregador de sesgos", url: "https://ground.news/" }
      ]
    },
    explainer: {
      version: 3,
      revision: 12,
      format: "diagram-2d",
      style: "tekia-short",
      hook_banner: "ESTADO DE DERECHO · MODELOS UE",
      level: "normal",
      total_duration: 15.6,
      hook_question: "¿Cómo recomienda Europa elegir a los órganos de gobierno de los jueces?",
      scenes: [
        {
          id: "sc1",
          role: "hook",
          duration: 3.9,
          diagram_type: "rejilla-puntos",
          is_qualitative: false,
          badge: "Estándar europeo",
          title: "Al menos 50 % elegidos por jueces",
          teaches_visually: "Rejilla 10×10 iluminando el 50 % recomendado por el Consejo de Europa y la Comisión Europea.",
          voice_text: "El Informe de Estado de Derecho de la Comisión Europea recomienda que al menos el cincuenta por ciento de los consejos judiciales sean jueces elegidos por sus pares.",
          subtitle: "El Informe de Estado de Derecho de la Comisión Europea recomienda que al menos el cincuenta por ciento de los consejos judiciales sean jueces elegidos por sus pares.",
          trigger_word: "cincuenta",
          focus_id: "g1",
          callout: "Recomendación anual de Bruselas",
          elements: [
            { id: "g1", label: "Mínimo recomendado por pares", value: "50 %", num: 50, detail: "Estándar del Consejo de Europa citado por la Comisión Europea.", group: "right", date: "", x: 50, y: 50, highlight: true, logo: "", cue_word: "cincuenta" }
          ],
          links: []
        },
        {
          id: "sc2",
          role: "compare",
          duration: 4.1,
          diagram_type: "antes-despues-visual",
          is_qualitative: true,
          badge: "Dos modelos",
          title: "Parlamento o elección entre pares",
          teaches_visually: "Contrasta los argumentos institucionales de izquierda y derecha.",
          voice_text: "Medios de centro-izquierda defienden el filtro parlamentario para evitar corporativismo; medios de centro-derecha piden voto directo de jueces para cortar la influencia partidista.",
          subtitle: "Medios de centro-izquierda defienden el filtro parlamentario para evitar corporativismo; medios de centro-derecha piden voto directo de jueces para cortar la influencia partidista.",
          trigger_word: "partidista",
          focus_id: "p2",
          callout: "Legitimidad democrática vs. autonomía",
          elements: [
            { id: "p1", label: "Público (Izquierda)", value: "Filtro parlamentario", num: null, detail: "Vincula el órgano a la mayoría reforzada elegida en urnas.", group: "left", date: "", x: 50, y: 30, highlight: false, logo: "", cue_word: "corporativismo" },
            { id: "p2", label: "ABC (Derecha)", value: "Voto entre jueces", num: null, detail: "Busca reducir el reparto por cuotas entre partidos.", group: "right", date: "", x: 50, y: 72, highlight: true, logo: "", cue_word: "partidista" }
          ],
          links: []
        },
        {
          id: "sc3",
          role: "build",
          duration: 3.8,
          diagram_type: "escala-visual",
          is_qualitative: false,
          badge: "Fact-check",
          title: "Recomendación, no ley única",
          teaches_visually: "Muestra el equilibrio de fuentes y la precisión verificada por Newtral.",
          voice_text: "Newtral precisa que Bruselas emite recomendaciones anuales de Estado de Derecho, pero deja en manos de cada Parlamento nacional el diseño legal.",
          subtitle: "Newtral precisa que Bruselas emite recomendaciones anuales de Estado de Derecho, pero deja en manos de cada Parlamento nacional el diseño legal.",
          trigger_word: "Newtral",
          focus_id: "e2",
          callout: "Verificado · Newtral",
          elements: [
            { id: "e1", label: "Izquierda", value: "35 %", num: 35, detail: "Foco en soberanía parlamentaria.", group: "left", date: "", x: 25, y: 50, highlight: false, logo: "", cue_word: "Bruselas" },
            { id: "e2", label: "Centro", value: "30 %", num: 30, detail: "Foco en pactos antibloqueo.", group: "center", date: "", x: 50, y: 50, highlight: true, logo: "", cue_word: "Newtral" },
            { id: "e3", label: "Derecha", value: "35 %", num: 35, detail: "Foco en despolitización judicial.", group: "right", date: "", x: 75, y: 50, highlight: false, logo: "", cue_word: "Parlamento" }
          ],
          links: []
        },
        {
          id: "sc4",
          role: "closing",
          duration: 3.8,
          diagram_type: "cierre",
          is_qualitative: true,
          badge: "Contraste abierto",
          title: "Consulta las tres versiones",
          teaches_visually: "Invita a revisar fuentes y sesgos en modo Texto.",
          voice_text: "Quédate con esto: en toda Europa el reto institucional es combinar independencia judicial real con mecanismos que impidan bloqueos. Explora las fuentes en Texto.",
          subtitle: "Quédate con esto: en toda Europa el reto institucional es combinar independencia judicial real con mecanismos que impidan bloqueos. Explora las fuentes en Texto.",
          trigger_word: "independencia",
          focus_id: "c1",
          callout: "Fuentes y fact-check en Texto",
          elements: [
            { id: "c1", label: "Independencia y antibloqueo", value: "GROUND NEWS", num: null, detail: "Enlaces directos a Público, El País, ABC y Newtral.", group: "right", date: "", x: 50, y: 50, highlight: true, logo: "", cue_word: "independencia" }
          ],
          links: []
        }
      ]
    },
    study: {
      version: 1,
      level: "normal",
      summary_sentences: [
        "La Comisión Europea publica cada año un Informe sobre el Estado de Derecho que revisa los sistemas de gobierno judicial en los 27 países.",
        "Medios de centro-izquierda defienden la intervención parlamentaria por mayoría reforzada para garantizar legitimidad democrática.",
        "Medios de centro-derecha proponen que los jueces elijan directamente a sus vocales para reducir la influencia de los partidos.",
        "El estándar europeo recomienda al menos un 50 % de vocales elegidos por pares, respetando el procedimiento constitucional de cada país."
      ],
      simple_summary: [
        "Bruselas recomienda que al menos la mitad de los consejos judiciales sean elegidos por jueces.",
        "Un bloque teme corporativismo si el Parlamento sale del proceso; el otro teme politización si deciden los partidos.",
        "Cada Estado miembro diseña su propia ley respetando los estándares de independencia."
      ],
      steps: [
        { scene_id: "sc1", title: "Estándar del 50 %", body: "Recomendación del Consejo de Europa recogida por Bruselas.", diagram_type: "rejilla-puntos", is_qualitative: false, elements: [], links: [] },
        { scene_id: "sc2", title: "Parlamento o pares", body: "Contraste entre legitimidad parlamentaria y autonomía judicial.", diagram_type: "antes-despues-visual", is_qualitative: true, elements: [], links: [] },
        { scene_id: "sc3", title: "Competencia nacional", body: "Cada país concreta su ley sin un único molde obligatorio.", diagram_type: "escala-visual", is_qualitative: false, elements: [], links: [] }
      ],
      flashcards: [
        { id: "fc1", tag: "Bruselas", front: "¿Qué porcentaje mínimo de jueces elegidos por pares recomienda la Comisión Europea?", back: "Al menos el 50 % de los miembros de los consejos judiciales." },
        { id: "fc2", tag: "Enfoque izquierda", front: "¿Por qué defienden medios de centro-izquierda la participación parlamentaria?", back: "Para mantener vínculo con la soberanía popular y evitar corporativismo." },
        { id: "fc3", tag: "Enfoque derecha", front: "¿Qué buscan los medios de centro-derecha con el voto directo entre jueces?", back: "Reducir la influencia de los partidos políticos en los nombramientos judiciales." },
        { id: "fc4", tag: "Fact-check", front: "¿Impone Bruselas una ley idéntica para todos los países de la UE?", back: "No; emite recomendaciones anuales y cada Parlamento diseña su marco legal." }
      ]
    }
  },
  {
    id: "politica-factcheck-desinformacion-ia-electoral",
    canonical_url: "https://maldita.es/fact-check-reglamento-europeo-ia-deepfakes",
    kind: "news",
    category: "politica",
    category_label: "Política",
    politics_type: "fact_check",
    headline: "Deepfakes en política: qué exige el Reglamento Europeo de IA y qué no",
    summary_beats: [
      "El Reglamento Europeo de IA (UE 2024/1689) obliga a etiquetar de forma transparente audios, imágenes y vídeos manipulados con IA (deepfakes).",
      "Según medios de centro-izquierda, exigir responsabilidad y sanciones a plataformas digitales es clave para frenar campañas coordinadas de bulos.",
      "Según medios de centro-derecha, endurecer controles sobre contenidos digitales exige salvaguardas estrictas para evitar censura sobre opiniones políticas.",
      "Verificadores como Maldita.es confirman que la norma regula la transparencia técnica del contenido sintético, sin prohibir la crítica ni la sátira política."
    ],
    takeaway: "Quédate con esto: la ley europea exige avisar cuando un vídeo o audio es sintético, no censurar opiniones políticas.",
    voice_script: "¿Prohíbe Europa las opiniones en redes con la ley de inteligencia artificial? No: el Reglamento Europeo de IA exige etiquetar audios y vídeos manipulados con IA. Medios de centro-izquierda reclaman sanciones firmes contra campañas de bulos; medios de centro-derecha alertan del riesgo de censura. El dato verificado: la norma regula transparencia técnica y protege la sátira.",
    source_name: "Maldita.es / elDiario.es / El Mundo",
    source_url: "https://maldita.es/",
    published_at: "2026-12-26",
    tags: ["politica", "fact_check", "desinformacion", "ai_act"],
    image_url: "/api/image/politica-factcheck-desinformacion-ia-electoral",
    image_prompt: "Editorial illustration of magnifying glass verifying synthetic digital media waveform and official document seal in warm charcoal and amber studio lighting, clean magazine style, no text, no letters, no watermark",
    image_alt: "Lupa verificando contenido digital sintético y fuentes primarias",
    image_status: "pending",
    interaction_type: "parallax",
    voice_name: "Fenrir",
    created_at: "2026-12-26T07:15:00Z",
    politics: {
      type: "fact_check",
      type_label: "Fact-check",
      ground_news_url: "https://ground.news/",
      bias_distribution: { left: 33, center: 34, right: 33 },
      perspectives: [
        {
          side: "izquierda",
          side_label: "Enfoque izquierda",
          outlet: "elDiario.es",
          bias_label: "Izquierda / Centro-izquierda",
          framing: "Pide mayor rendición de cuentas y sanciones efectivas a grandes plataformas para frenar campañas coordinadas de desinformación en ciclos electorales.",
          url: "https://www.eldiario.es/"
        },
        {
          side: "centro",
          side_label: "Enfoque centro",
          outlet: "BBC News",
          bias_label: "Centro",
          framing: "Explica el despliegue técnico de etiquetas de procedencia y cómo las redacciones independientes contrastan vídeos virales con fuentes primarias.",
          url: "https://www.bbc.com/news/politics"
        },
        {
          side: "derecha",
          side_label: "Enfoque derecha",
          outlet: "El Mundo",
          bias_label: "Derecha / Centro-derecha",
          framing: "Advierte de que una supervisión estatal mal diseñada sobre qué se considera desinformación puede derivar en restricciones a la libertad de expresión.",
          url: "https://www.elmundo.es/espana.html"
        }
      ],
      fact_check: {
        status: "Verificado",
        summary: "El artículo 50 del Reglamento Europeo de IA (Reglamento UE 2024/1689) obliga a revelar de forma clara cuando un audio, imagen o vídeo constituye un deepfake, con excepciones expresas para sátira y obras artísticas.",
        source_name: "Maldita.es",
        url: "https://maldita.es/"
      },
      sources: [
        { name: "Maldita.es", bias: "fact_check", bias_label: "Verificación independiente", url: "https://maldita.es/" },
        { name: "elDiario.es", bias: "izquierda", bias_label: "Izquierda / Centro-izquierda", url: "https://www.eldiario.es/" },
        { name: "BBC News", bias: "centro", bias_label: "Centro", url: "https://www.bbc.com/news/politics" },
        { name: "El Mundo", bias: "derecha", bias_label: "Derecha / Centro-derecha", url: "https://www.elmundo.es/espana.html" },
        { name: "Ground News", bias: "agregador", bias_label: "Agregador de sesgos", url: "https://ground.news/" }
      ]
    },
    explainer: {
      version: 3,
      revision: 12,
      format: "diagram-2d",
      style: "tekia-short",
      hook_banner: "FACT-CHECK · AI ACT ART. 50",
      level: "normal",
      total_duration: 15.6,
      hook_question: "¿Qué exige realmente el Reglamento Europeo de IA sobre deepfakes políticos?",
      scenes: [
        {
          id: "sc1",
          role: "hook",
          duration: 3.9,
          diagram_type: "dato-clave",
          is_qualitative: false,
          badge: "Dato verificado",
          title: "Art. 50: etiquetar deepfakes",
          teaches_visually: "Destaca el artículo 50 del Reglamento UE 2024/1689 exigiendo transparencia en contenido sintético.",
          voice_text: "El artículo cincuenta del Reglamento Europeo de IA obliga a avisar de forma clara cuando un vídeo, foto o audio ha sido generado o manipulado como deepfake.",
          subtitle: "El artículo cincuenta del Reglamento Europeo de IA obliga a avisar de forma clara cuando un vídeo, foto o audio ha sido generado o manipulado como deepfake.",
          trigger_word: "cincuenta",
          focus_id: "e1",
          callout: "Reglamento UE 2024/1689 · Transparencia",
          elements: [
            { id: "e1", label: "Reglamento Europeo de IA", value: "Art. 50", num: 50, detail: "Obliga a etiquetar contenido sintético manipulado.", group: "left", date: "2024", x: 50, y: 45, highlight: true, logo: "", cue_word: "cincuenta" },
            { id: "e2", label: "Sátira y crítica política", value: "PROTEGIDAS", num: null, detail: "No crea censura previa sobre opiniones.", group: "right", date: "", x: 50, y: 78, highlight: false, logo: "", cue_word: "deepfake" }
          ],
          links: []
        },
        {
          id: "sc2",
          role: "compare",
          duration: 4.1,
          diagram_type: "antes-despues-visual",
          is_qualitative: true,
          badge: "Dos enfoques",
          title: "Control a plataformas o libertad",
          teaches_visually: "Contrasta las preocupaciones de medios de centro-izquierda y centro-derecha.",
          voice_text: "Medios de centro-izquierda piden sanciones firmes a redes que amplifican bulos; medios de centro-derecha exigen límites claros para que ningún gobierno censure críticas.",
          subtitle: "Medios de centro-izquierda piden sanciones firmes a redes que amplifican bulos; medios de centro-derecha exigen límites claros para que ningún gobierno censure críticas.",
          trigger_word: "censure",
          focus_id: "p2",
          callout: "Seguridad informativa vs. expresión",
          elements: [
            { id: "p1", label: "elDiario.es (Izquierda)", value: "Frenar bulos", num: null, detail: "Reclama responsabilidad legal a grandes plataformas.", group: "left", date: "", x: 50, y: 30, highlight: false, logo: "", cue_word: "bulos" },
            { id: "p2", label: "El Mundo (Derecha)", value: "Evitar censura", num: null, detail: "Alerta contra controles estatales sobre opinión política.", group: "right", date: "", x: 50, y: 72, highlight: true, logo: "", cue_word: "censure" }
          ],
          links: []
        },
        {
          id: "sc3",
          role: "build",
          duration: 3.8,
          diagram_type: "escala-visual",
          is_qualitative: false,
          badge: "Verificación",
          title: "Transparencia técnica verificada",
          teaches_visually: "Muestra el equilibrio de cobertura y la verificación de Maldita.es.",
          voice_text: "Maldita y BBC subrayan la clave práctica: comprobar el origen del archivo y contrastarlo en varios medios antes de compartir un clip viral.",
          subtitle: "Maldita y BBC subrayan la clave práctica: comprobar el origen del archivo y contrastarlo en varios medios antes de compartir un clip viral.",
          trigger_word: "origen",
          focus_id: "e2",
          callout: "Verificado · Maldita.es",
          elements: [
            { id: "e1", label: "Izquierda", value: "33 %", num: 33, detail: "Foco en regulación de plataformas.", group: "left", date: "", x: 25, y: 50, highlight: false, logo: "", cue_word: "Maldita" },
            { id: "e2", label: "Centro", value: "34 %", num: 34, detail: "Foco en verificación técnica.", group: "center", date: "", x: 50, y: 50, highlight: true, logo: "", cue_word: "origen" },
            { id: "e3", label: "Derecha", value: "33 %", num: 33, detail: "Foco en libertad de expresión.", group: "right", date: "", x: 75, y: 50, highlight: false, logo: "", cue_word: "viral" }
          ],
          links: []
        },
        {
          id: "sc4",
          role: "closing",
          duration: 3.8,
          diagram_type: "cierre",
          is_qualitative: true,
          badge: "Contraste abierto",
          title: "Verifica antes de reenviar",
          teaches_visually: "Cierre remitiendo a la ficha de verificación y fuentes contrastadas en modo Texto.",
          voice_text: "Quédate con esto: exigir etiquetas a vídeos sintéticos busca transparencia, no silenciar debates. En modo Texto tienes el fact-check y todas las fuentes.",
          subtitle: "Quédate con esto: exigir etiquetas a vídeos sintéticos busca transparencia, no silenciar debates. En modo Texto tienes el fact-check y todas las fuentes.",
          trigger_word: "transparencia",
          focus_id: "c1",
          callout: "Ver fuentes y Ground News en Texto",
          elements: [
            { id: "c1", label: "Transparencia técnica verificada", value: "GROUND NEWS", num: null, detail: "Consulta Maldita.es, elDiario.es, BBC, El Mundo y Ground News.", group: "right", date: "", x: 50, y: 50, highlight: true, logo: "", cue_word: "transparencia" }
          ],
          links: []
        }
      ]
    },
    study: {
      version: 1,
      level: "normal",
      summary_sentences: [
        "El artículo 50 del Reglamento Europeo de IA (UE 2024/1689) exige etiquetar de forma clara los deepfakes de audio, imagen y vídeo.",
        "Medios de centro-izquierda defienden mayor responsabilidad de las plataformas frente a campañas coordinadas de desinformación.",
        "Medios de centro-derecha advierten del riesgo de que organismos públicos o privados limiten la libertad de expresión bajo el paraguas antibulos.",
        "La norma fija obligaciones de transparencia técnica e incluye salvaguardas para sátira y obras artísticas."
      ],
      simple_summary: [
        "La ley europea obliga a avisar cuando un vídeo o audio político es un deepfake creado con IA.",
        "No prohíbe opinar ni hacer sátira, sino ocultar que el archivo está manipulado.",
        "El debate público enfrenta frenar campañas de bulos frente a evitar cualquier censura."
      ],
      steps: [
        { scene_id: "sc1", title: "Artículo 50 del AI Act", body: "Exige etiquetar contenidos sintéticos manipulados.", diagram_type: "dato-clave", is_qualitative: false, elements: [], links: [] },
        { scene_id: "sc2", title: "Bulos vs. libertad", body: "Contraste entre regular plataformas y proteger la expresión.", diagram_type: "antes-despues-visual", is_qualitative: true, elements: [], links: [] },
        { scene_id: "sc3", title: "Método de verificación", body: "Buscar fuente primaria y contrastar varios medios.", diagram_type: "escala-visual", is_qualitative: false, elements: [], links: [] }
      ],
      flashcards: [
        { id: "fc1", tag: "Normativa", front: "¿Qué exige el artículo 50 del Reglamento Europeo de IA sobre deepfakes?", back: "Informar de forma clara de que el audio, imagen o vídeo ha sido generado o manipulado artificialmente." },
        { id: "fc2", tag: "Fact-check", front: "¿Prohíbe el AI Act la sátira o la crítica política?", back: "No; regula la transparencia técnica del contenido sintético y contempla excepciones para sátira." },
        { id: "fc3", tag: "Enfoque izquierda", front: "¿Qué reclaman medios de centro-izquierda ante los bulos electorales?", back: "Mayor responsabilidad legal y sanciones efectivas a las plataformas digitales." },
        { id: "fc4", tag: "Enfoque derecha", front: "¿Qué preocupación destacan medios de centro-derecha?", back: "Que controles excesivos sobre desinformación puedan derivar en censura de opiniones políticas." }
      ]
    }
  },
  {
    id: "politica-curiosidad-filibusterismo-parlamento",
    canonical_url: "https://www.bbc.com/news/politics/filibuster-parliamentary-rules-explained",
    kind: "evergreen",
    category: "politica",
    category_label: "Política",
    politics_type: "instituciones",
    headline: "Filibusterismo parlamentario: por qué un discurso puede frenar una ley",
    summary_beats: [
      "En el Senado de Estados Unidos, la Regla XXII exige 60 votos de 100 para cerrar el debate (cloture), permitiendo bloquear leyes mediante obstrucción parlamentaria.",
      "El discurso ininterrumpido más largo registrado duró 24 horas y 18 minutos en 1957; en contraste, el Congreso de España tasa los tiempos de intervención por grupo.",
      "Según medios de centro-izquierda, el filibusterismo bloquea reformas sociales y derechos civiles que ya cuentan con mayoría simple.",
      "Según medios de centro-derecha, esta regla protege a las minorías institucionales y obliga a negociar consensos amplios entre partidos."
    ],
    takeaway: "Quédate con esto: las reglas de tiempo en un Parlamento deciden tanto como los votos si una ley se aprueba o queda bloqueada.",
    voice_script: "¿Cómo puede un solo discurso frenar una ley durante horas? En el Senado de Estados Unidos, la Regla veintidós exige sesenta votos para cerrar el debate, un mecanismo conocido como filibusterismo. Medios de centro-izquierda advierten de que bloquea reformas con mayoría simple; medios de centro-derecha defienden que protege a las minorías y obliga a pactar. En España, el Congreso limita el tiempo de cada grupo.",
    source_name: "BBC News / The Guardian / The Telegraph",
    source_url: "https://www.bbc.com/news/politics",
    published_at: "2026-12-28",
    tags: ["politica", "instituciones", "parlamento", "filibusterismo"],
    image_url: "/api/image/politica-curiosidad-filibusterismo-parlamento",
    image_prompt: "Editorial architectural illustration of a classic parliamentary chamber podium with an hourglass glowing in warm amber and slate studio light, clean magazine style, no text, no letters, no watermark",
    image_alt: "Tribuna parlamentaria con reloj de arena simbolizando el filibusterismo institucional",
    image_status: "pending",
    interaction_type: "parallax",
    voice_name: "Sulafat",
    created_at: "2026-12-29T07:25:00Z",
    politics: {
      type: "instituciones",
      type_label: "Instituciones",
      ground_news_url: "https://ground.news/",
      bias_distribution: { left: 34, center: 33, right: 33 },
      perspectives: [
        {
          side: "izquierda",
          side_label: "Enfoque izquierda",
          outlet: "The Guardian",
          bias_label: "Izquierda / Centro-izquierda",
          framing: "Señala que exigir supermayorías de 60 votos paraliza la agenda legislativa y frustra reformas sociales respaldadas por la mayoría de votantes.",
          url: "https://www.theguardian.com/politics"
        },
        {
          side: "centro",
          side_label: "Enfoque centro",
          outlet: "BBC News",
          bias_label: "Centro",
          framing: "Compara las reglas procedimentales del Senado estadounidense con parlamentos europeos que fijan tiempos tasados por grupo parlamentario.",
          url: "https://www.bbc.com/news/politics"
        },
        {
          side: "derecha",
          side_label: "Enfoque derecha",
          outlet: "The Telegraph",
          bias_label: "Derecha / Centro-derecha",
          framing: "Destaca que el filibusterismo actúa como contrapeso institucional, frena cambios bruscos y fuerza consensos bipartidistas duraderos.",
          url: "https://www.telegraph.co.uk/politics/"
        }
      ],
      fact_check: {
        status: "Verificado",
        summary: "La Regla XXII del Senado de EE. UU. fija actualmente en 60 senadores (tres quintos) el umbral para cerrar el debate, mientras que el Reglamento del Congreso de los Diputados en España asigna turnos cronometrados por grupo.",
        source_name: "BBC News / Ground News",
        url: "https://ground.news/"
      },
      sources: [
        { name: "The Guardian", bias: "izquierda", bias_label: "Izquierda / Centro-izquierda", url: "https://www.theguardian.com/politics" },
        { name: "BBC News", bias: "centro", bias_label: "Centro", url: "https://www.bbc.com/news/politics" },
        { name: "The Telegraph", bias: "derecha", bias_label: "Derecha / Centro-derecha", url: "https://www.telegraph.co.uk/politics/" },
        { name: "Ground News", bias: "agregador", bias_label: "Agregador de sesgos", url: "https://ground.news/" }
      ]
    },
    explainer: {
      version: 3,
      revision: 12,
      format: "diagram-2d",
      style: "tekia-short",
      hook_banner: "CURIOSIDAD · REGLA XXII",
      level: "normal",
      total_duration: 15.6,
      hook_question: "¿Cómo puede un discurso parlamentario frenar una ley entera?",
      scenes: [
        {
          id: "sc1",
          role: "hook",
          duration: 3.9,
          diagram_type: "dato-clave",
          is_qualitative: false,
          badge: "Curiosidad institucional",
          title: "60 votos para cerrar el debate",
          teaches_visually: "Muestra el umbral de 60 sobre 100 senadores de la Regla XXII frente a la mayoría simple de 51.",
          voice_text: "En el Senado de Estados Unidos no basta con cincuenta y un votos para votar una ley: la Regla veintidós exige sesenta senadores para cerrar el debate.",
          subtitle: "En el Senado de Estados Unidos no basta con cincuenta y un votos para votar una ley: la Regla veintidós exige sesenta senadores para cerrar el debate.",
          trigger_word: "sesenta",
          focus_id: "e1",
          callout: "Regla XXII · Cloture = 60/100",
          elements: [
            { id: "e1", label: "Cerrar debate (Cloture)", value: "60 votos", num: 60, detail: "Tres quintos del Senado necesarios para pasar a votación.", group: "left", date: "", x: 50, y: 42, highlight: true, logo: "", cue_word: "sesenta" },
            { id: "e2", label: "Mayoría simple", value: "51 votos", num: 51, detail: "Suficiente para aprobar la ley una vez cerrado el debate.", group: "right", date: "", x: 50, y: 76, highlight: false, logo: "", cue_word: "ley" }
          ],
          links: []
        },
        {
          id: "sc2",
          role: "compare",
          duration: 4.0,
          diagram_type: "antes-despues-visual",
          is_qualitative: true,
          badge: "Dos lecturas",
          title: "Bloqueo mayoritario o contrapeso",
          teaches_visually: "Contrasta la postura de medios de centro-izquierda y centro-derecha sobre el filibusterismo.",
          voice_text: "Medios de centro-izquierda denuncian que bloquea reformas con mayoría social; medios de centro-derecha defienden que protege a las minorías y fuerza pactos.",
          subtitle: "Medios de centro-izquierda denuncian que bloquea reformas con mayoría social; medios de centro-derecha defienden que protege a las minorías y fuerza pactos.",
          trigger_word: "minorías",
          focus_id: "p2",
          callout: "Reforma ágil vs. consenso amplio",
          elements: [
            { id: "p1", label: "The Guardian (Izquierda)", value: "Frena reformas", num: null, detail: "Critica que una minoría paralice leyes con respaldo mayoritario.", group: "left", date: "", x: 50, y: 30, highlight: false, logo: "", cue_word: "reformas" },
            { id: "p2", label: "The Telegraph (Derecha)", value: "Obliga a pactar", num: null, detail: "Defiende el contrapeso frente a mayorías ajustadas.", group: "right", date: "", x: 50, y: 72, highlight: true, logo: "", cue_word: "minorías" }
          ],
          links: []
        },
        {
          id: "sc3",
          role: "build",
          duration: 3.9,
          diagram_type: "escala-visual",
          is_qualitative: false,
          badge: "Comparativa",
          title: "24 h 18 min frente a turnos tasados",
          teaches_visually: "Compara el récord histórico de 24 horas y 18 minutos en 1957 con los tiempos reglados del Congreso español.",
          voice_text: "El récord histórico alcanzó veinticuatro horas y dieciocho minutos en el Senado; en cambio, el Congreso de España limita los minutos de cada grupo.",
          subtitle: "El récord histórico alcanzó veinticuatro horas y dieciocho minutos en el Senado; en cambio, el Congreso de España limita los minutos de cada grupo.",
          trigger_word: "veinticuatro",
          focus_id: "e1",
          callout: "EE. UU. vs. Congreso de España",
          elements: [
            { id: "e1", label: "Récord Senado EE. UU.", value: "24 h 18 m", num: 24, detail: "Discurso continuo registrado en 1957.", group: "left", date: "1957", x: 30, y: 50, highlight: true, logo: "", cue_word: "veinticuatro" },
            { id: "e2", label: "Congreso España", value: "Turnos tasados", num: 15, detail: "El Reglamento fija tiempos estrictos por grupo parlamentario.", group: "right", date: "", x: 70, y: 50, highlight: false, logo: "", cue_word: "España" }
          ],
          links: []
        },
        {
          id: "sc4",
          role: "closing",
          duration: 3.8,
          diagram_type: "cierre",
          is_qualitative: true,
          badge: "Curiosidad política",
          title: "El reglamento también legisla",
          teaches_visually: "Cierre invitando a revisar las fuentes contrastadas y flashcards en modo Texto.",
          voice_text: "Quédate con esto: en democracia, las normas de tiempo y cierre de debate pesan tanto como los escaños. En modo Texto tienes el contraste y Ground News.",
          subtitle: "Quédate con esto: en democracia, las normas de tiempo y cierre de debate pesan tanto como los escaños. En modo Texto tienes el contraste y Ground News.",
          trigger_word: "escaños",
          focus_id: "c1",
          callout: "Ver contraste y fuentes en Texto",
          elements: [
            { id: "c1", label: "Reglas parlamentarias verificadas", value: "GROUND NEWS", num: null, detail: "Consulta The Guardian, BBC, The Telegraph y Ground News.", group: "right", date: "", x: 50, y: 50, highlight: true, logo: "", cue_word: "escaños" }
          ],
          links: []
        }
      ]
    },
    study: {
      version: 1,
      level: "normal",
      summary_sentences: [
        "La Regla XXII del Senado de EE. UU. exige 60 votos de 100 para cerrar el debate (cloture) y pasar a votar la mayoría de leyes.",
        "El discurso de filibusterismo más largo documentado duró 24 horas y 18 minutos en 1957.",
        "Medios de centro-izquierda critican que bloquea reformas con mayoría simple, mientras medios de centro-derecha lo defienden como protección de minorías.",
        "En España, el Reglamento del Congreso asigna tiempos cerrados por grupo parlamentario, impidiendo discursos ilimitados."
      ],
      simple_summary: [
        "El filibusterismo consiste en alargar o bloquear el debate para impedir que una ley se vote.",
        "En EE. UU. hacen falta 60 senadores para cortar el debate; en España cada grupo tiene minutos tasados.",
        "Unos lo ven como un freno a la mayoría y otros como una garantía de consenso."
      ],
      steps: [
        { scene_id: "sc1", title: "Umbral de 60 votos", body: "Regla XXII del Senado para cerrar el debate.", diagram_type: "dato-clave", is_qualitative: false, elements: [], links: [] },
        { scene_id: "sc2", title: "Contraste político", body: "Bloqueo de reformas frente a protección de minorías.", diagram_type: "antes-despues-visual", is_qualitative: true, elements: [], links: [] },
        { scene_id: "sc3", title: "EE. UU. vs. España", body: "Debate ilimitado frente a turnos cronometrados.", diagram_type: "escala-visual", is_qualitative: false, elements: [], links: [] }
      ],
      flashcards: [
        { id: "fc1", tag: "Senado EE. UU.", front: "¿Cuántos votos exige la Regla XXII para cerrar un debate (cloture)?", back: "60 senadores de 100 (tres quintos de la cámara)." },
        { id: "fc2", tag: "Historia", front: "¿Cuánto duró el discurso de filibusterismo individual más largo registrado?", back: "24 horas y 18 minutos, pronunciado en el Senado en 1957." },
        { id: "fc3", tag: "España", front: "¿Por qué no funciona igual el filibusterismo en el Congreso español?", back: "Porque su Reglamento establece tiempos de intervención tasados para cada grupo." },
        { id: "fc4", tag: "Contraste", front: "¿Qué defiende cada espectro sobre el filibusterismo?", back: "Centro-izquierda alerta del bloqueo a mayorías; centro-derecha defiende la protección de minorías y el pacto." }
      ]
    }
  }
];
const CURATED_POLITICS_IDS = CURATED_POLITICS_ARTICLES.map((a) => a.id);

const CURATED_DAILY_COVERAGE_ARTICLES = [
  {
    id: "cumple-tus-propositos-de-2027-con-google-search-2962f1a0",
    canonical_url: "https://blog.google/products-and-platforms/products/search/new-years-resolutions-tips-2027",
    kind: "news",
    category: "ia",
    category_label: "IA y tecnología",
    headline: "Google Search reúne seis funciones con IA para organizar propósitos de 2027",
    summary_beats: [
      "Google publicó seis formas prácticas de usar Search y herramientas con IA para planificar hábitos y metas de 2027.",
      "Combina búsquedas conversacionales, planificación de rutinas y comparación rápida de recursos desde la propia barra de búsqueda.",
      "Permite convertir objetivos generales en pasos semanales concretos sin cambiar de aplicación.",
      "La guía oficial está disponible de forma gratuita directamente en Google Search."
    ],
    takeaway: "Quédate con esto: divide cada propósito de 2027 en consultas concretas dentro de Search para convertir ideas en un plan semanal.",
    voice_script: "Google ha publicado seis formas prácticas de usar su buscador con inteligencia artificial para organizar propósitos de dos mil veintisiete. La guía combina búsquedas conversacionales, seguimiento de rutinas y comparación rápida de recursos directamente desde la barra de búsqueda. Quédate con esto: transformar un objetivo amplio en pasos semanales concretos multiplica las opciones de cumplirlo.",
    source_name: "Google Blog — AI",
    source_url: "https://blog.google/products-and-platforms/products/search/new-years-resolutions-tips-2027",
    published_at: "2026-12-28",
    tags: ["ia", "google", "search", "productividad"],
    image_url: "/api/image/cumple-tus-propositos-de-2027-con-google-search-2962f1a0",
    image_prompt: "Editorial digital illustration of a sleek glowing search bar organizing calendar milestones for 2027 in warm studio lighting, clean magazine style, no text, no letters, no watermark",
    image_alt: "Barra de búsqueda de Google organizando metas y rutinas para 2027",
    image_status: "pending",
    interaction_type: "parallax",
    voice_name: "Puck",
    created_at: "2026-12-29T07:25:00Z",
    explainer: {
      version: 3,
      revision: 12,
      format: "diagram-2d",
      style: "tekia-short",
      hook_banner: "GOOGLE SEARCH · 6 CLAVES IA",
      level: "normal",
      total_duration: 15.2,
      hook_question: "¿Cómo propone Google usar Search con IA para cumplir propósitos en 2027?",
      scenes: [
        {
          id: "sc1",
          role: "hook",
          duration: 3.8,
          diagram_type: "dato-clave",
          is_qualitative: false,
          badge: "1 · Qué anunció",
          logo: "google",
          title: "6 usos de Search para 2027",
          teaches_visually: "Destaca las 6 técnicas oficiales publicadas por Google Blog para convertir propósitos en acciones.",
          voice_text: "Google ha reunido seis formas prácticas de usar el buscador con inteligencia artificial para preparar y seguir tus propósitos de dos mil veintisiete.",
          subtitle: "Google ha reunido seis formas prácticas de usar el buscador con inteligencia artificial para preparar y seguir tus propósitos de dos mil veintisiete.",
          trigger_word: "seis",
          focus_id: "e1",
          callout: "Google Blog · 28 dic 2026",
          elements: [
            { id: "e1", label: "Guía Google Search", value: "6 claves", num: 6, detail: "Métodos prácticos desde la barra de búsqueda.", group: "left", date: "2026-12-28", x: 50, y: 45, highlight: true, logo: "google", cue_word: "seis" },
            { id: "e2", label: "Acceso gratuito", value: "Search + IA", num: null, detail: "Disponible sin instalar apps adicionales.", group: "right", date: "", x: 50, y: 78, highlight: false, logo: "gemini", cue_word: "inteligencia" }
          ],
          links: []
        },
        {
          id: "sc2",
          role: "build",
          duration: 3.8,
          diagram_type: "flujo",
          is_qualitative: true,
          badge: "2 · Cómo funciona",
          logo: "gemini",
          title: "De meta vaga a plan semanal",
          teaches_visually: "Muestra el flujo de consulta conversacional a pasos semanales accionables.",
          voice_text: "En lugar de búsquedas sueltas, puedes pedir planes paso a paso, comparar opciones y ajustar horarios directamente desde la misma ventana.",
          subtitle: "En lugar de búsquedas sueltas, puedes pedir planes paso a paso, comparar opciones y ajustar horarios directamente desde la misma ventana.",
          trigger_word: "planes",
          focus_id: "f2",
          callout: "Consulta -> Plan -> Seguimiento",
          elements: [
            { id: "f1", label: "Meta inicial", value: "1 consulta", num: null, detail: "Defines objetivo, nivel y tiempo disponible.", group: "left", date: "", x: 25, y: 50, highlight: false, logo: "google", cue_word: "búsquedas" },
            { id: "f2", label: "Plan por semanas", value: "Pasos claros", num: null, detail: "La IA organiza hitos medibles y comparativas.", group: "right", date: "", x: 75, y: 50, highlight: true, logo: "gemini", cue_word: "planes" }
          ],
          links: []
        },
        {
          id: "sc3",
          role: "compare",
          duration: 3.8,
          diagram_type: "antes-despues-visual",
          is_qualitative: true,
          badge: "3 · Qué cambia",
          logo: "google",
          title: "Menos fricción al empezar",
          teaches_visually: "Compara abrir decenas de pestañas frente a centralizar la planificación en Search.",
          voice_text: "Así evitas abrir veinte pestañas distintas para investigar: recibes un resumen estructurado y enlaces directos a las fuentes oficiales.",
          subtitle: "Así evitas abrir veinte pestañas distintas para investigar: recibes un resumen estructurado y enlaces directos a las fuentes oficiales.",
          trigger_word: "pestañas",
          focus_id: "c2",
          callout: "Resumen + enlaces verificables",
          elements: [
            { id: "c1", label: "Búsqueda dispersa", value: "20 pestañas", num: 20, detail: "Comparar guías manualmente consume tiempo.", group: "left", date: "", x: 50, y: 30, highlight: false, logo: "", cue_word: "pestañas" },
            { id: "c2", label: "Search asistido", value: "1 guía", num: 1, detail: "Plan resumido con enlaces a fuentes originales.", group: "right", date: "", x: 50, y: 72, highlight: true, logo: "google", cue_word: "resumen" }
          ],
          links: []
        },
        {
          id: "sc4",
          role: "closing",
          duration: 3.8,
          diagram_type: "cierre",
          is_qualitative: true,
          badge: "Quédate con esto",
          logo: "google",
          title: "Convierte metas en pasos",
          teaches_visually: "Cierre práctico para aplicar la función hoy mismo.",
          voice_text: "Quédate con esto: escribe tu meta con plazo y tiempo diario en Search para empezar enero con un plan realista y medible.",
          subtitle: "Quédate con esto: escribe tu meta con plazo y tiempo diario en Search para empezar enero con un plan realista y medible.",
          trigger_word: "plazo",
          focus_id: "end1",
          callout: "Fuente oficial: Google Blog",
          elements: [
            { id: "end1", label: "Plan medible en Search", value: "2027", num: 2027, detail: "Define objetivo, plazo y horas semanales.", group: "right", date: "", x: 50, y: 50, highlight: true, logo: "google", cue_word: "plazo" }
          ],
          links: []
        }
      ]
    },
    study: {
      version: 1,
      level: "normal",
      summary_sentences: [
        "Google publicó el 28 de diciembre de 2026 una guía con 6 formas de usar Search y herramientas de IA para propósitos de 2027.",
        "El enfoque prioriza consultas conversacionales que devuelven planes semanales y comparativas rápidas.",
        "Reduce la fricción de investigar en decenas de pestañas al agrupar pasos y enlaces en un solo sitio.",
        "Todas las funciones están integradas directamente en el buscador gratuito."
      ],
      simple_summary: [
        "Google explica 6 trucos con su buscador para cumplir propósitos en 2027.",
        "Puedes pedir planes paso a paso según tu tiempo disponible.",
        "Ayuda a pasar de una idea general a tareas semanales concretas."
      ],
      steps: [
        { scene_id: "sc1", title: "6 claves oficiales", body: "Guía de Google Blog publicada el 28 dic 2026.", diagram_type: "dato-clave", is_qualitative: false, elements: [], links: [] },
        { scene_id: "sc2", title: "Plan semanal", body: "Convierte objetivos amplios en hitos concretos.", diagram_type: "flujo", is_qualitative: true, elements: [], links: [] },
        { scene_id: "sc3", title: "Menos pestañas", body: "Centraliza comparativas con enlaces a fuentes.", diagram_type: "antes-despues-visual", is_qualitative: true, elements: [], links: [] }
      ],
      flashcards: [
        { id: "fc1", tag: "Google Search", front: "¿Cuántas formas prácticas presenta Google en su guía para propósitos de 2027?", back: "Seis formas prácticas integradas directamente en Google Search." },
        { id: "fc2", tag: "Aplicación", front: "¿Qué información conviene incluir en una consulta de planificación con IA?", back: "El objetivo concreto, el plazo deseado y el tiempo real disponible cada semana." },
        { id: "fc3", tag: "Ventaja", front: "¿Qué problema reduce usar consultas estructuradas en Search?", back: "Evita dispersarse abriendo decenas de pestañas y agrupa pasos junto a enlaces verificables." },
        { id: "fc4", tag: "Coste", front: "¿Requiere instalar software de pago esta guía de Search?", back: "No; utiliza funciones integradas gratuitamente en el buscador." }
      ]
    }
  },
  {
    id: "ia-curiosidad-ventana-contexto-atencion",
    canonical_url: "https://research.google/blog/why-transformer-context-windows-scale-quadratically",
    kind: "evergreen",
    category: "ia",
    category_label: "IA y tecnología",
    headline: "Por qué duplicar el contexto de una IA cuesta cuatro veces más cálculo",
    summary_beats: [
      "En la arquitectura Transformer clásica, cada token compara su relevancia con todos los demás tokens de la ventana mediante atención (self-attention).",
      "Esa comparación todos-contra-todos hace que el cálculo crezca de forma cuadrática: al duplicar la longitud, las operaciones se multiplican por cuatro.",
      "Técnicas como FlashAttention y la caché clave-valor (KV-cache) optimizan cómo se leen los bloques en memoria de la GPU para acelerar respuestas largas.",
      "Por eso enviar solo el contexto relevante en un prompt ahorra latencia, memoria y cuota de tokens."
    ],
    takeaway: "Quédate con esto: en modelos de lenguaje, duplicar el texto enviado cuadruplica las comparaciones de atención; ser conciso mejora velocidad y precisión.",
    voice_script: "¿Por qué una inteligencia artificial tarda mucho más cuando le pegas un documento gigante? En un Transformer clásico, cada palabra o token se compara con todos los demás mediante atención. Si duplicas el texto, esas comparaciones no se duplican: se multiplican por cuatro. Técnicas como FlashAttention y la caché clave-valor aceleran la memoria, pero enviar solo el contexto relevante siempre ahorra tiempo y cuota.",
    source_name: "Google Research Blog",
    source_url: "https://research.google/blog/",
    published_at: "2026-12-28",
    tags: ["ia", "transformers", "atencion", "contexto"],
    image_url: "/api/image/ia-curiosidad-ventana-contexto-atencion",
    image_prompt: "Editorial visual of a glowing geometric matrix grid expanding from 2x2 to 4x4 luminous nodes representing transformer attention scaling, warm dark studio aesthetic, no text, no letters, no watermark",
    image_alt: "Matriz luminosa ilustrando el crecimiento cuadrático de la atención en IA",
    image_status: "pending",
    interaction_type: "parallax",
    voice_name: "Aoede",
    created_at: "2026-12-29T07:25:00Z",
    explainer: {
      version: 3,
      revision: 12,
      format: "diagram-2d",
      style: "tekia-short",
      hook_banner: "CURIOSIDAD IA · COSTO O(N²)",
      level: "normal",
      total_duration: 15.2,
      hook_question: "¿Por qué duplicar el texto de un prompt cuadruplica el coste de atención?",
      scenes: [
        {
          id: "sc1",
          role: "hook",
          duration: 3.8,
          diagram_type: "dato-clave",
          is_qualitative: false,
          badge: "Curiosidad IA",
          logo: "google",
          title: "2× texto = 4× comparaciones",
          teaches_visually: "Ilustra el salto cuadrático de atención: duplicar tokens multiplica por 4 los pares comparados.",
          voice_text: "En un modelo Transformer clásico, duplicar el texto que envías no duplica el trabajo de atención: lo multiplica por cuatro.",
          subtitle: "En un modelo Transformer clásico, duplicar el texto que envías no duplica el trabajo de atención: lo multiplica por cuatro.",
          trigger_word: "cuatro",
          focus_id: "e1",
          callout: "Complejidad cuadrática O(n²)",
          elements: [
            { id: "e1", label: "Longitud 2×", value: "4× cálculo", num: 4, detail: "Cada token atiende a todos los demás tokens.", group: "left", date: "", x: 50, y: 44, highlight: true, logo: "google", cue_word: "cuatro" },
            { id: "e2", label: "Longitud 10×", value: "100× pares", num: 100, detail: "Crece como el cuadrado del número de tokens.", group: "right", date: "", x: 50, y: 78, highlight: false, logo: "", cue_word: "texto" }
          ],
          links: []
        },
        {
          id: "sc2",
          role: "build",
          duration: 3.8,
          diagram_type: "escala-visual",
          is_qualitative: false,
          badge: "Mecanismo",
          logo: "",
          title: "Todos contra todos (Self-Attention)",
          teaches_visually: "Compara el número de pares de atención entre 1.000 y 2.000 tokens.",
          voice_text: "Esto pasa porque cada token calcula su relación con cada otro token de la ventana, formando una tabla cuadrada que crece muy rápido.",
          subtitle: "Esto pasa porque cada token calcula su relación con cada otro token de la ventana, formando una tabla cuadrada que crece muy rápido.",
          trigger_word: "cuadrada",
          focus_id: "b2",
          callout: "Matriz n × n en memoria",
          elements: [
            { id: "b1", label: "1.000 tokens", value: "1 M pares", num: 25, detail: "1.000 × 1.000 relaciones de atención.", group: "left", date: "", x: 30, y: 50, highlight: false, logo: "", cue_word: "token" },
            { id: "b2", label: "2.000 tokens", value: "4 M pares", num: 100, detail: "2.000 × 2.000: cuatro millones de comparaciones.", group: "right", date: "", x: 70, y: 50, highlight: true, logo: "", cue_word: "cuadrada" }
          ],
          links: []
        },
        {
          id: "sc3",
          role: "compare",
          duration: 3.8,
          diagram_type: "antes-despues-visual",
          is_qualitative: true,
          badge: "Optimización",
          logo: "nvidia",
          title: "FlashAttention y KV-cache",
          teaches_visually: "Explica cómo el hardware moderno procesa bloques en memoria rápida para acelerar contextos largos.",
          voice_text: "Para domar ese coste, los modelos usan FlashAttention y caché clave-valor, que reutilizan cálculos previos y evitan cuellos de botella en la GPU.",
          subtitle: "Para domar ese coste, los modelos usan FlashAttention y caché clave-valor, que reutilizan cálculos previos y evitan cuellos de botella en la GPU.",
          trigger_word: "reutilizan",
          focus_id: "o2",
          callout: "Bloques en SRAM + caché KV",
          elements: [
            { id: "o1", label: "Atención ingenua", value: "Recalcula todo", num: null, detail: "Mueve matrices enormes entre memoria lenta y GPU.", group: "left", date: "", x: 50, y: 30, highlight: false, logo: "", cue_word: "coste" },
            { id: "o2", label: "FlashAttention + KV", value: "Por bloques", num: null, detail: "Reutiliza claves/valores previos en memoria ultrarrápida.", group: "right", date: "", x: 50, y: 72, highlight: true, logo: "nvidia", cue_word: "reutilizan" }
          ],
          links: []
        },
        {
          id: "sc4",
          role: "closing",
          duration: 3.8,
          diagram_type: "cierre",
          is_qualitative: true,
          badge: "Uso práctico",
          logo: "gemini",
          title: "Contexto limpio = IA más rápida",
          teaches_visually: "Cierre práctico para ahorrar latencia y cuota al trabajar con modelos de IA.",
          voice_text: "Quédate con esto: pasar solo los archivos y datos que importan reduce latencia, ahorra cuota y mejora la precisión de cualquier modelo.",
          subtitle: "Quédate con esto: pasar solo los archivos y datos que importan reduce latencia, ahorra cuota y mejora la precisión de cualquier modelo.",
          trigger_word: "precisión",
          focus_id: "end1",
          callout: "Menos ruido -> Mejor atención",
          elements: [
            { id: "end1", label: "Prompts enfocados", value: "O(n²) bajo control", num: null, detail: "Menos tokens irrelevantes significa respuestas más rápidas.", group: "right", date: "", x: 50, y: 50, highlight: true, logo: "gemini", cue_word: "precisión" }
          ],
          links: []
        }
      ]
    },
    study: {
      version: 1,
      level: "normal",
      summary_sentences: [
        "En la atención estándar de un Transformer, cada token se compara con todos los demás, generando complejidad cuadrática O(n²).",
        "Duplicar la longitud del contexto multiplica por cuatro el número de pares de atención.",
        "FlashAttention y KV-cache reducen el cuello de botella de memoria procesando bloques en SRAM y reutilizando tokens ya calculados.",
        "Mantener prompts concisos ahorra latencia, memoria y cuota de tokens."
      ],
      simple_summary: [
        "Si doblas el texto que envías a una IA, las comparaciones internas se multiplican por cuatro.",
        "Trucos como FlashAttention y KV-cache lo hacen mucho más rápido.",
        "Enviar solo lo relevante mejora tanto la velocidad como la calidad de la respuesta."
      ],
      steps: [
        { scene_id: "sc1", title: "Escala O(n²)", body: "Duplicar tokens cuadruplica comparaciones.", diagram_type: "dato-clave", is_qualitative: false, elements: [], links: [] },
        { scene_id: "sc2", title: "Self-Attention", body: "Matriz cuadrada de relaciones entre tokens.", diagram_type: "escala-visual", is_qualitative: false, elements: [], links: [] },
        { scene_id: "sc3", title: "FlashAttention + KV", body: "Reutilización de caché y bloques rápidos.", diagram_type: "antes-despues-visual", is_qualitative: true, elements: [], links: [] }
      ],
      flashcards: [
        { id: "fc1", tag: "Transformers", front: "¿Por qué la atención estándar tiene coste cuadrático O(n²)?", back: "Porque cada uno de los n tokens calcula su relación con todos los demás n tokens." },
        { id: "fc2", tag: "Cálculo", front: "Si pasas de 1.000 a 2.000 tokens, ¿cuánto aumentan los pares de atención?", back: "Se multiplican por 4: pasan de 1 millón a 4 millones de pares." },
        { id: "fc3", tag: "Optimización", front: "¿Para qué sirve la KV-cache durante la generación de texto?", back: "Para reutilizar claves y valores de tokens anteriores sin recalcularlos en cada paso." },
        { id: "fc4", tag: "Práctica", front: "¿Por qué conviene enviar solo el contexto relevante en un prompt?", back: "Reduce latencia, consume menos cuota de tokens y evita distraer la atención del modelo." }
      ]
    }
  },
  {
    id: "servicio-desagregado-para-modelos-moe-glm-5-3-fl-19e5bf25",
    canonical_url: "https://developers.googleblog.com/disaggregated-serving-for-hybrid-moe-models-scaling-glm-53-flash-on-ironwood-tpu-with-sglang-torchtpu",
    kind: "news",
    is_breakthrough: true,
    category: "ia",
    category_label: "IA y tecnología",
    headline: "Servicio desagregado en TPU Ironwood acelera modelos MoE hasta 45.000 tok/s",
    summary_beats: [
      "Google Developers Blog detalló cómo servir el modelo híbrido MoE GLM-5.3-Flash separando prefill y decode en chips Ironwood TPU con SGLang-TorchTPU.",
      "Al separar la lectura inicial del prompt (prefill) de la generación token a token (decode) con fusiones XLA, evitan cuellos de botella de memoria.",
      "En sus pruebas, esta arquitectura alcanza hasta 45.000 tokens por segundo por chip, entre un 15 % y un 62 % más rendimiento que configuraciones juntas.",
      "Límite claro: el rendimiento medido depende de clústeres Ironwood TPU específicos y cargas de inferencia a gran escala, no de GPUs domésticas."
    ],
    takeaway: "Quédate con esto: separar prefill y decode en hardware especializado desbloquea hasta un 62 % más de rendimiento en modelos MoE a escala.",
    voice_script: "Google ha publicado cómo escalar el modelo híbrido MoE GLM cinco punto tres Flash en chips Ironwood TPU separando la fase de lectura del texto de la fase de generación. Con fusiones XLA y SGLang TorchTPU alcanzan hasta cuarenta y cinco mil tokens por segundo por chip, entre un quince y un sesenta y dos por ciento más que los despliegues tradicionales. Eso sí, el avance está probado en infraestructura Ironwood de centro de datos, no en equipos domésticos.",
    source_name: "Google Developers Blog",
    source_url: "https://developers.googleblog.com/disaggregated-serving-for-hybrid-moe-models-scaling-glm-53-flash-on-ironwood-tpu-with-sglang-torchtpu",
    published_at: "2026-12-29",
    tags: ["ia", "google", "tpu", "moe", "hardware"],
    image_url: "/api/image/servicio-desagregado-para-modelos-moe-glm-5-3-fl-19e5bf25",
    image_prompt: "Editorial visual illustration of next-generation Ironwood TPU compute clusters splitting prefill and decode light streams, dark atmospheric studio lighting, no text, no letters, no watermark",
    image_alt: "Arquitectura desagregada de chips TPU procesando inferencia de IA",
    image_status: "pending",
    interaction_type: "parallax",
    voice_name: "Fenrir",
    created_at: "2026-12-29T18:52:09Z",
    explainer: {
      version: 3,
      revision: 13,
      format: "diagram-2d",
      style: "tekia-short",
      hook_banner: "45K TOK/S · TPU DESAGREGADO",
      level: "normal",
      total_duration: 16.0,
      hook_question: "¿Cómo alcanza Google 45.000 tokens por segundo por chip en modelos MoE?",
      scenes: [
        {
          id: "sc1",
          role: "hook",
          duration: 4.0,
          diagram_type: "medidor",
          is_qualitative: false,
          badge: "1 · Clave",
          logo: "google",
          title: "45.000 tok/s por chip Ironwood",
          teaches_visually: "Medidor mostrando el pico de 45.000 tokens/s por chip y la mejora de 15 % a 62 %.",
          voice_text: "Google ha logrado servir el modelo GLM cinco punto tres Flash a cuarenta y cinco mil tokens por segundo por chip Ironwood TPU.",
          subtitle: "Google ha logrado servir el modelo GLM cinco punto tres Flash a cuarenta y cinco mil tokens por segundo por chip Ironwood TPU.",
          trigger_word: "cuarenta",
          focus_id: "e1",
          callout: "Google Developers · 29 dic 2026",
          elements: [
            { id: "e1", label: "Ironwood TPU desagregado", value: "45k tok/s", num: 45, max_num: 50, detail: "Rendimiento máximo por chip en pruebas de Google con SGLang-TorchTPU.", group: "left", date: "2026-12-29", x: 50, y: 45, highlight: true, logo: "google", cue_word: "cuarenta" }
          ],
          links: []
        },
        {
          id: "sc2",
          role: "build",
          duration: 4.0,
          diagram_type: "red",
          is_qualitative: true,
          badge: "Mecanismo por capas",
          logo: "google",
          title: "Separar prefill y decode",
          teaches_visually: "Red de 3 bloques mostrando cómo separar lectura (prefill) y escritura (decode) evita atascos.",
          voice_text: "El truco está en separar la lectura inicial del mensaje, llamada prefill, de la generación palabra a palabra, usando fusiones XLA específicas.",
          subtitle: "El truco está en separar la lectura inicial del mensaje, llamada prefill, de la generación palabra a palabra, usando fusiones XLA específicas.",
          trigger_word: "separar",
          focus_id: "m2",
          callout: "SGLang-TorchTPU + fusiones XLA",
          elements: [
            { id: "m1", label: "Prefill (lectura)", value: "Cómputo puro", num: null, detail: "Procesa el prompt completo en nodos dedicados.", group: "left", date: "", x: 25, y: 45, highlight: false, logo: "google", cue_word: "lectura" },
            { id: "m2", label: "Decode (respuesta)", value: "Ancho banda", num: null, detail: "Genera tokens sin competir con prompts nuevos.", group: "right", date: "", x: 75, y: 45, highlight: true, logo: "google", cue_word: "generación" },
            { id: "m3", label: "Fusiones XLA", value: "Menos latencia", num: null, detail: "Compactan operaciones de expertos MoE en el compilador.", group: "right", date: "", x: 50, y: 78, highlight: false, logo: "", cue_word: "fusiones" }
          ],
          links: [{ from: "m1", to: "m2", label: "KV" }, { from: "m2", to: "m3", label: "XLA" }]
        },
        {
          id: "sc3",
          role: "compare",
          duration: 4.0,
          diagram_type: "antes-despues-visual",
          is_qualitative: false,
          badge: "Frente a lo clásico",
          logo: "google",
          title: "Hasta 62 % más rendimiento",
          teaches_visually: "Compara despliegues colocados tradicionales frente al servicio desagregado.",
          voice_text: "Frente a servidores tradicionales que mezclan ambas fases en el mismo chip, esta topología gana entre un quince y un sesenta y dos por ciento de rendimiento.",
          subtitle: "Frente a servidores tradicionales que mezclan ambas fases en el mismo chip, esta topología gana entre un quince y un sesenta y dos por ciento de rendimiento.",
          trigger_word: "sesenta",
          focus_id: "c2",
          callout: "+15 % a +62 % en throughput",
          elements: [
            { id: "c1", label: "Despliegue colocado", value: "Fases mezcladas", num: 100, detail: "Prefill bloquea la latencia de los usuarios en decode.", group: "left", date: "", x: 50, y: 30, highlight: false, logo: "", cue_word: "mezclan" },
            { id: "c2", label: "Servicio desagregado", value: "+15 % a +62 %", num: 162, detail: "Escala cada fase según su cuello de botella real.", group: "right", date: "", x: 50, y: 72, highlight: true, logo: "google", cue_word: "sesenta" }
          ],
          links: []
        },
        {
          id: "sc4",
          role: "closing",
          duration: 4.0,
          diagram_type: "cierre",
          is_qualitative: true,
          badge: "Límites claros",
          logo: "google",
          title: "Solo a escala Ironwood TPU",
          teaches_visually: "Deja claro el alcance real del avance: centros de datos con TPU Ironwood.",
          voice_text: "El límite está claro: las cifras corresponden a centros de datos con TPU Ironwood y modelos MoE grandes, no a ordenadores domésticos.",
          subtitle: "El límite está claro: las cifras corresponden a centros de datos con TPU Ironwood y modelos MoE grandes, no a ordenadores domésticos.",
          trigger_word: "límite",
          focus_id: "end1",
          callout: "Fuente: Google Developers Blog",
          elements: [
            { id: "end1", label: "Alcance real: infraestructura cloud TPU", value: "29 dic 2026", num: null, detail: "Requiere red rápida entre nodos prefill y decode.", group: "right", date: "2026-12-29", x: 50, y: 50, highlight: true, logo: "google", cue_word: "límite" }
          ],
          links: []
        }
      ]
    },
    study: {
      version: 1,
      level: "normal",
      summary_sentences: [
        "Google Developers Blog publicó el 29 de diciembre de 2026 una arquitectura de servicio desagregado para el modelo híbrido MoE GLM-5.3-Flash sobre Ironwood TPU.",
        "Mediante SGLang-TorchTPU y fusiones XLA específicas, separa la fase de prefill (lectura del prompt) de decode (generación token a token).",
        "Alcanza hasta 45.000 tokens por segundo por chip, logrando entre un 15 % y un 62 % más rendimiento frente a configuraciones colocadas.",
        "Su límite principal es que está validado en clústeres de centro de datos Ironwood TPU y requiere transferencias rápidas entre nodos."
      ],
      simple_summary: [
        "Google separa en dos tipos de chips la lectura del texto y la escritura de la respuesta de una IA.",
        "Con ese truco consigue hasta un 62 % más de velocidad en centros de datos con chips TPU Ironwood."
      ],
      steps: [
        { scene_id: "sc1", title: "45.000 tok/s por chip", body: "Pico medido en Ironwood TPU para GLM-5.3-Flash.", diagram_type: "medidor", is_qualitative: false, elements: [], links: [] },
        { scene_id: "sc2", title: "Prefill y decode separados", body: "SGLang-TorchTPU y fusiones XLA evitan cuellos de botella.", diagram_type: "red", is_qualitative: true, elements: [], links: [] },
        { scene_id: "sc3", title: "+15 % a +62 % frente a clásico", body: "Supera despliegues colocados donde ambas fases compiten.", diagram_type: "antes-despues-visual", is_qualitative: false, elements: [], links: [] },
        { scene_id: "sc4", title: "Límite de infraestructura", body: "Probado en centros de datos Ironwood, no en GPUs domésticas.", diagram_type: "cierre", is_qualitative: true, elements: [], links: [] }
      ],
      flashcards: [
        { id: "fc1", tag: "Mecanismo", front: "¿Qué dos fases separa el servicio desagregado de Google en Ironwood TPU?", back: "Separa prefill (lectura inicial del prompt) de decode (generación secuencial de tokens)." },
        { id: "fc2", tag: "Rendimiento", front: "¿Qué ganancia logra frente a despliegues colocados tradicionales?", back: "Entre un 15 % y un 62 % más rendimiento, alcanzando hasta 45.000 tok/s por chip." },
        { id: "fc3", tag: "Software", front: "¿Qué pila de software y compilación usa el experimento?", back: "SGLang-TorchTPU junto con heurísticas de ejecución y fusiones del compilador XLA." },
        { id: "fc4", tag: "Límites", front: "¿Qué limitación clave tiene este avance para usuarios individuales?", back: "Está diseñado y probado en clústeres cloud de TPU Ironwood, no en equipos domésticos." }
      ]
    }
  },
  {
    id: "abascal-confirma-el-apoyo-a-feijoo-en-cualquier--c3a41e77",
    canonical_url: "https://www.eldiario.es/politica/abascal-confirma-reapaldo-feijoo-verse-rey-pide-comprension-secretismo-negociaciones-pp_1_13763951.html",
    kind: "news",
    is_breakthrough: false,
    category: "politica",
    category_label: "Política",
    politics_type: "espana",
    politics: {
      type: "espana",
      type_label: "España",
      ground_news_url: "https://ground.news/",
      bias_distribution: { left: 36, center: 30, right: 34 },
      perspectives: [
        {
          side: "izquierda",
          side_label: "Enfoque izquierda",
          outlet: "elDiario.es — Política",
          bias_label: "Izquierda / Centro-izquierda",
          framing: "Según medios de centro-izquierda, el compromiso sin pacto previo de los 52 diputados de Vox evidencia la dependencia parlamentaria del PP y el secretismo en las negociaciones.",
          url: "https://www.eldiario.es/politica/abascal-confirma-reapaldo-feijoo-verse-rey-pide-comprension-secretismo-negociaciones-pp_1_13763951.html"
        },
        {
          side: "derecha",
          side_label: "Enfoque derecha",
          outlet: "Cobertura centro-derecha (Ground News)",
          bias_label: "Derecha / Centro-derecha",
          framing: "Según medios de centro-derecha, la confirmación del voto favorable facilita la estabilidad de la investidura tras la ronda con Felipe VI, manteniendo discreción mientras se cierran flecos de política exterior.",
          url: "https://ground.news/"
        }
      ],
      fact_check: {
        status: "Verificado",
        summary: "Vox dispone de 52 escaños en el Congreso y Santiago Abascal confirmó el 29 de diciembre de 2026 su voto favorable a la investidura tras la ronda de contactos con el rey Felipe VI.",
        source_name: "elDiario.es / Ground News",
        url: "https://ground.news/"
      },
      sources: [
        { name: "elDiario.es — Política", bias: "izquierda", bias_label: "Izquierda / Centro-izquierda", url: "https://www.eldiario.es/politica/abascal-confirma-reapaldo-feijoo-verse-rey-pide-comprension-secretismo-negociaciones-pp_1_13763951.html" },
        { name: "Ground News", bias: "agregador", bias_label: "Agregador de sesgos", url: "https://ground.news/" }
      ]
    },
    headline: "Abascal confirma el apoyo de sus 52 diputados a Feijóo en la investidura",
    summary_beats: [
      "Tras reunirse con el rey Felipe VI el 29 de diciembre de 2026, Santiago Abascal confirmó que los 52 diputados de Vox votarán a favor de investir a Alberto Núñez Feijóo.",
      "El respaldo se mantiene incluso sin un acuerdo programático cerrado mientras siguen abiertas las conversaciones entre PP y Vox.",
      "Según medios de centro-izquierda el énfasis recae en el secretismo y la dependencia parlamentaria; medios de centro-derecha destacan la disposición a desbloquear la investidura.",
      "Persisten discrepancias concretas en política exterior que ambos partidos mantienen bajo reserva."
    ],
    takeaway: "Quédate con esto: Vox asegura 52 votos para la investidura de Feijóo aunque las negociaciones con el PP siguen abiertas y sin acuerdo público cerrado.",
    voice_script: "El líder de Vox, Santiago Abascal, confirmó el veintinueve de diciembre tras reunirse con el rey Felipe Sexto que sus cincuenta y dos diputados votarán a favor de la investidura de Alberto Núñez Feijóo incluso sin pacto cerrado. Según medios de centro-izquierda, el foco está en el secretismo y la dependencia del PP, mientras que medios de centro-derecha subrayan la voluntad de facilitar la investidura pese a las diferencias en política exterior.",
    source_name: "elDiario.es — Política",
    source_url: "https://www.eldiario.es/politica/abascal-confirma-reapaldo-feijoo-verse-rey-pide-comprension-secretismo-negociaciones-pp_1_13763951.html",
    published_at: "2026-12-29",
    tags: ["politica", "espana", "investidura", "congreso"],
    image_url: "/api/image/abascal-confirma-el-apoyo-a-feijoo-en-cualquier--c3a41e77",
    image_prompt: "Editorial neutral architectural illustration of the Spanish Congress of Deputies facade at dusk in warm studio tones, balanced journalistic mood, no text, no letters, no watermark",
    image_alt: "Congreso de los Diputados en Madrid durante las negociaciones de investidura",
    image_status: "pending",
    interaction_type: "parallax",
    voice_name: "Charon",
    created_at: "2026-12-29T18:52:19Z",
    explainer: {
      version: 3,
      revision: 13,
      format: "diagram-2d",
      style: "tekia-short",
      hook_banner: "POLÍTICA · 52 VOTOS INVESTIDURA",
      level: "normal",
      total_duration: 15.6,
      hook_question: "¿Qué confirmó Santiago Abascal tras la ronda con Felipe VI?",
      scenes: [
        {
          id: "sc1",
          role: "hook",
          duration: 3.9,
          diagram_type: "dato-clave",
          is_qualitative: false,
          badge: "Política · España",
          logo: "",
          title: "52 diputados confirman el sí",
          teaches_visually: "Dato verificado: 52 escaños de Vox comprometidos para la investidura tras la ronda real.",
          voice_text: "Tras reunirse con el rey Felipe Sexto el veintinueve de diciembre, Santiago Abascal confirmó que los cincuenta y dos diputados de Vox votarán a favor de investir a Feijóo.",
          subtitle: "Tras reunirse con el rey Felipe Sexto el veintinueve de diciembre, Santiago Abascal confirmó que los cincuenta y dos diputados de Vox votarán a favor de investir a Feijóo.",
          trigger_word: "cincuenta",
          focus_id: "e1",
          callout: "Ronda de contactos · 29 dic 2026",
          elements: [
            { id: "e1", label: "Escaños de Vox confirmados", value: "52 votos", num: 52, detail: "Respaldo anunciado incluso sin pacto cerrado con el PP.", group: "left", date: "2026-12-29", x: 50, y: 48, highlight: true, logo: "", cue_word: "cincuenta" }
          ],
          links: []
        },
        {
          id: "sc2",
          role: "compare",
          duration: 3.9,
          diagram_type: "antes-despues-visual",
          is_qualitative: true,
          badge: "Dos lecturas",
          logo: "",
          title: "Contraste de cobertura",
          teaches_visually: "Presenta de forma equilibrada la lectura de medios de centro-izquierda y centro-derecha.",
          voice_text: "Medios de centro-izquierda señalan el secretismo y la dependencia del Partido Popular, mientras que medios de centro-derecha destacan la voluntad de dar estabilidad a la investidura.",
          subtitle: "Medios de centro-izquierda señalan el secretismo y la dependencia del Partido Popular, mientras que medios de centro-derecha destacan la voluntad de dar estabilidad a la investidura.",
          trigger_word: "secretismo",
          focus_id: "p2",
          callout: "Contraste en Ground News",
          elements: [
            { id: "p1", label: "Centro-izquierda: secretismo y dependencia", value: "Izquierda", num: null, detail: "Cuestiona negociaciones cerradas sin pacto transparente.", group: "left", date: "", x: 50, y: 30, highlight: false, logo: "", cue_word: "secretismo" },
            { id: "p2", label: "Centro-derecha: estabilidad e investidura", value: "Derecha", num: null, detail: "Valora desbloquear el voto mientras se cierran detalles.", group: "right", date: "", x: 50, y: 72, highlight: true, logo: "", cue_word: "estabilidad" }
          ],
          links: []
        },
        {
          id: "sc3",
          role: "build",
          duration: 3.9,
          diagram_type: "red",
          is_qualitative: true,
          badge: "Qué sigue abierto",
          logo: "",
          title: "Política exterior sin cerrar",
          teaches_visually: "Muestra los tres factores abiertos: ronda real, voto confirmado y flecos exteriores.",
          voice_text: "Pese al voto asegurado, las conversaciones entre Partido Popular y Vox siguen encalladas en política exterior y bajo petición de discreción.",
          subtitle: "Pese al voto asegurado, las conversaciones entre Partido Popular y Vox siguen encalladas en política exterior y bajo petición de discreción.",
          trigger_word: "exterior",
          focus_id: "n2",
          callout: "Negociación en curso",
          elements: [
            { id: "n1", label: "Voto investidura", value: "Confirmado", num: null, detail: "52 diputados a favor.", group: "left", date: "", x: 25, y: 45, highlight: false, logo: "", cue_word: "asegurado" },
            { id: "n2", label: "Política exterior", value: "Discrepancias", num: null, detail: "Principal escollo abierto entre ambos partidos.", group: "right", date: "", x: 75, y: 45, highlight: true, logo: "", cue_word: "exterior" },
            { id: "n3", label: "Discreción", value: "Sin pacto público", num: null, detail: "Piden comprensión por el secretismo de las charlas.", group: "right", date: "", x: 50, y: 78, highlight: false, logo: "", cue_word: "discreción" }
          ],
          links: [{ from: "n1", to: "n2", label: "tensión" }, { from: "n2", to: "n3", label: "reserva" }]
        },
        {
          id: "sc4",
          role: "closing",
          duration: 3.9,
          diagram_type: "cierre",
          is_qualitative: true,
          badge: "Dato verificado",
          logo: "",
          title: "Apoyo asegurado, pacto pendiente",
          teaches_visually: "Resumen neutral verificable con enlace de contraste a Ground News.",
          voice_text: "Quédate con esto: el voto de los cincuenta y dos diputados está confirmado, pero el contenido final del acuerdo entre ambos partidos sigue sin conocerse.",
          subtitle: "Quédate con esto: el voto de los cincuenta y dos diputados está confirmado, pero el contenido final del acuerdo entre ambos partidos sigue sin conocerse.",
          trigger_word: "confirmado",
          focus_id: "end1",
          callout: "Contraste: Ground News",
          elements: [
            { id: "end1", label: "52 votos confirmados · negociación abierta", value: "29 dic 2026", num: 52, detail: "Contrasta enfoques en elDiario.es y Ground News.", group: "right", date: "2026-12-29", x: 50, y: 50, highlight: true, logo: "", cue_word: "confirmado" }
          ],
          links: []
        }
      ]
    },
    study: {
      version: 1,
      level: "normal",
      summary_sentences: [
        "El 29 de diciembre de 2026, Santiago Abascal confirmó tras reunirse con Felipe VI que los 52 diputados de Vox votarán a favor de la investidura de Alberto Núñez Feijóo.",
        "El apoyo se mantendrá incluso sin un pacto previo cerrado, mientras siguen las conversaciones con el PP.",
        "Medios de centro-izquierda ponen el foco en el secretismo y la dependencia parlamentaria; medios de centro-derecha destacan la disposición a desbloquear la investidura.",
        "Las diferencias en política exterior siguen siendo uno de los puntos pendientes en la negociación."
      ],
      simple_summary: [
        "Vox confirma que sus 52 diputados votarán a favor de investir a Feijóo incluso sin acuerdo cerrado.",
        "Las negociaciones entre PP y Vox siguen abiertas con diferencias en política exterior."
      ],
      steps: [
        { scene_id: "sc1", title: "52 diputados confirmados", body: "Anuncio tras la ronda de contactos con Felipe VI el 29 dic 2026.", diagram_type: "dato-clave", is_qualitative: false, elements: [], links: [] },
        { scene_id: "sc2", title: "Cobertura contrastada", body: "Enfoque izquierda vs enfoque derecha atribuido en Ground News.", diagram_type: "antes-despues-visual", is_qualitative: true, elements: [], links: [] },
        { scene_id: "sc3", title: "Escollo exterior", body: "Persisten discrepancias de política exterior bajo reserva.", diagram_type: "red", is_qualitative: true, elements: [], links: [] },
        { scene_id: "sc4", title: "Conclusión neutral", body: "Voto asegurado, términos del acuerdo todavía pendientes.", diagram_type: "cierre", is_qualitative: true, elements: [], links: [] }
      ],
      flashcards: [
        { id: "fc1", tag: "Dato verificado", front: "¿Cuántos diputados de Vox ha confirmado Abascal para la investidura de Feijóo?", back: "52 diputados, confirmados el 29 de diciembre de 2026 tras reunirse con el rey Felipe VI." },
        { id: "fc2", tag: "Negociación", front: "¿Requiere Vox tener un acuerdo cerrado antes de votar a favor?", back: "Según lo declarado por su líder, votarán a favor incluso sin acuerdo previo cerrado." },
        { id: "fc3", tag: "Escollos", front: "¿Qué área genera actualmente las principales diferencias entre PP y Vox?", back: "La política exterior, además del debate sobre el secretismo de las conversaciones." },
        { id: "fc4", tag: "Contraste", front: "¿Cómo difieren las lecturas editoriales sobre este anuncio?", back: "Centro-izquierda destaca secretismo y dependencia parlamentaria; centro-derecha subraya la estabilidad para la investidura." }
      ]
    }
  }
];
const CURATED_DAILY_COVERAGE_IDS = CURATED_DAILY_COVERAGE_ARTICLES.map((a) => a.id);

function buildPoliticsPromptRules(entry) {
  const srcBiasLabel = POLITICS_BIAS_LABELS[entry.bias] || "No especificado";
  const suggestedType = normalizePoliticsType(entry.politics_type, inferPoliticsType(entry.raw_title, entry.politics_type, entry.bias));
  return (
    "REGLAS ESTRICTAS DE POLÍTICA (NEUTRALIDAD Y CONTRASTE OBLIGATORIO):\n" +
    "- Redacta de forma estrictamente neutral, equilibrada y atribuida (ej.: 'Según medios de centro-izquierda…, mientras que medios de centro-derecha destacan…').\n" +
    "- JAMÁS tomes partido ni uses adjetivos valorativos; presenta ambas versiones contrastadas (izquierda y derecha, y centro si aplica) indicando explícitamente el sesgo de cada medio.\n" +
    "- Incluye un fact-check neutral con dato verificable y enlace a Ground News (https://ground.news/).\n" +
    `- Sesgo conocido de la fuente principal: ${srcBiasLabel}. Subtipo sugerido: ${suggestedType} (valores válidos: espana, internacional, economia_politica, elecciones, instituciones, fact_check).\n` +
    '- Incluye obligatoriamente el objeto "politics" con esta estructura exacta:\n' +
    '  {"type":"espana","type_label":"España","ground_news_url":"https://ground.news/","bias_distribution":{"left":35,"center":30,"right":35},"perspectives":[{"side":"izquierda","side_label":"Enfoque izquierda","outlet":"...","bias_label":"Izquierda / Centro-izquierda","framing":"...","url":"https://..."},{"side":"derecha","side_label":"Enfoque derecha","outlet":"...","bias_label":"Derecha / Centro-derecha","framing":"...","url":"https://..."}],"fact_check":{"status":"Verificado"|"En contexto"|"Disputado","summary":"...","source_name":"Maldita.es / Newtral / Ground News","url":"https://..."},"sources":[{"name":"...","bias":"izquierda"|"centro"|"derecha"|"fact_check"|"agregador","bias_label":"...","url":"https://..."}]}\n'
  );
}

function buildSummaryPrompt(entry, lane = "general") {
  const isAiLane = lane === "ia";
  const isPolitics = lane === "politica" || entry.category === "politica";
  const qualityGateText = isAiLane
    ? "FILTRO DE UTILIDAD (CARRIL IA):\n" +
      'Pregúntate: "¿Esto cambia cómo trabaja hoy en España alguien que estudia informática y construye con IA (límites, permisos, modelos, cuotas, funciones CLI/API/SDK)?"\n' +
      "- APRUEBA (pass_quality=true) lanzamientos/cambios usables de Antigravity, Gemini, Claude, OpenAI, Meta AI, xAI, Hugging Face, GitHub, seguridad IA o papers prácticos.\n" +
      "- DESCARTA (pass_quality=false) si requiere invitación cerrada, cuenta enterprise aprobada, hardware enorme imposible o es puro anuncio vacío.\n"
    : isPolitics
      ? "FILTRO DE UTILIDAD (CARRIL POLÍTICA CONTRASTADA):\n" +
        "- APRUEBA (pass_quality=true) SOLO noticias de actualidad política, economía política, elecciones, instituciones o fact-check con hechos verificables que permitan contrastar versiones con neutralidad.\n" +
        "- DESCARTA (pass_quality=false) columnas de opinión pura, insultos, ruido partidista sin hechos verificables o clickbait.\n" +
        buildPoliticsPromptRules(entry)
      : "FILTRO DE UTILIDAD (CARRIL GENERAL):\n" +
        "- APRUEBA (pass_quality=true) SOLO si aporta hechos concretos verificables (cifras, fechas, nombres o límites reales) y se puede explicar de forma clara y útil.\n" +
        "- DESCARTA (pass_quality=false) si es clickbait, anuncio comercial vacío o no contiene datos concretos.\n";

  return (
    "Eres redactor de divulgación tecnológica y científica en español. Escribe claro, llano y directo, como explicándole la noticia a un amigo listo.\n" +
    qualityGateText +
    "REGLAS DE CLARIDAD (obligatorias — si no puedes cumplirlas, pon pass_quality=false):\n" +
    "0. Usa siempre el nombre exacto del producto o proyecto de la fuente; NUNCA escribas 'Swipe' como nombre del producto de la noticia.\n" +
    "PRIORIDAD EN HERRAMIENTAS Y RELEASES (CLI, API, SDK, plugins, modelos): cuenta SIEMPRE primero los cambios que afectan a cómo trabajas (límites, profundidad de subagentes, permisos, confirmaciones de seguridad, hooks, cuotas, modelos, precios o breaking changes) con sus cifras exactas. Deja fuera o al final novedades menores de interfaz (títulos de terminal, ratón, colores, iconos o avisos visuales).\n" +
    "1. summary_beats[0] = QUÉ HA PASADO en lenguaje llano. Si la fuente usa un tecnicismo o sigla, explícalo en 3-5 palabras la primera vez; NUNCA añadas siglas que no aparezcan en la fuente.\n" +
    "2. summary_beats[1] = POR QUÉ IMPORTA con datos concretos reales de la fuente (cifras, fechas, nombres, cuotas o límites).\n" +
    "3. summary_beats[2] = QUÉ CAMBIA si estudias informática o construyes con IA (impacto práctico real, sin exagerar).\n" +
    "4. summary_beats[3] = QUÉ PUEDES HACER HOY (acción concreta y verificable).\n" +
    "PROHIBIDO: relleno, metáforas forzadas, repetir el titular literal, frases vagas ('esto podría cambiar el futuro', 'revolucionará el mundo', 'marca un antes y un después'), muletillas ('eh', 'o sea', 'bueno'), pausas fingidas ('...') o inventar datos que la fuente no dice.\n" +
    `Categoría: ${entry.category_label} (${entry.category})\n` +
    `Fuente: ${entry.source_name}\n` +
    `Fecha: ${entry.published_at}\n` +
    `Titular original: ${entry.raw_title}\n` +
    `Extracto: ${entry.excerpt || "(sin extracto)"}\n\n` +
    "Devuelve EXCLUSIVAMENTE un JSON válido con:\n" +
    '- "pass_quality": true o false\n' +
    '- "reject_reason": motivo breve en español si pass_quality=false (si no, "")\n' +
    '- "headline": titular claro en español con el dato principal (máx 75 caracteres)\n' +
    '- "summary_beats": array de EXACTAMENTE 4 frases completas y claras (terminan en punto)\n' +
    '- "takeaway": 1 frase accionable empezando por "Qué puedes hacer hoy: "\n' +
    '- "action_tip": 1 línea práctica empezando por "Qué puedes hacer hoy: "\n' +
    '- "voice_script": guion fluido en español con la misma claridad y cifras que summary_beats (máx 580 caracteres)\n' +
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

  const politics =
    entry.category === "politica"
      ? sanitizePoliticsMetadata(summaryObj.politics, {
          sourceName: entry.source_name,
          sourceUrl: entry.canonical_url,
          sourceBias: entry.bias || "",
          fallbackType: entry.politics_type || "",
          headline,
        })
      : null;

  const computedImp = computeEditorialImportance({
    ...entry,
    headline,
    summary_beats: beats,
    takeaway,
    politics_type: politics ? politics.type : "",
  });
  const refinedCategory = refineArticleCategory(
    entry.category,
    headline,
    `${beats.join(" ")} ${takeaway}`,
    entry.source_name || ""
  );
  const refinedCategoryLabel = CATEGORY_LABELS[refinedCategory] || entry.category_label;
  const refinedPolitics =
    refinedCategory === "politica"
      ? politics ||
        sanitizePoliticsMetadata(summaryObj.politics, {
          sourceName: entry.source_name,
          sourceUrl: entry.canonical_url,
          sourceBias: entry.bias || "",
          fallbackType: entry.politics_type || "",
          headline,
        })
      : null;
  const impScore = Number.isFinite(Number(entry.importance_score))
    ? Math.max(0, Math.min(100, Math.round(Number(entry.importance_score))))
    : computedImp.importance_score;
  const impTier = ["major", "high", "normal"].includes(String(entry.importance_tier || ""))
    ? String(entry.importance_tier)
    : importanceTierFromScore(impScore);
  const impReason = String(entry.importance_reason || computedImp.importance_reason || "").trim().slice(0, 110);

  return normalizeArticleRecord({
    id,
    canonical_url: entry.canonical_url,
    title_hash: titleHash,
    kind: entry.target_kind === "evergreen" ? "evergreen" : "news",
    is_breakthrough: Boolean(entry.is_breakthrough),
    importance_score: impScore,
    importance_tier: impTier,
    importance_reason: impReason,
    source_tier: entry.source_tier,
    category: refinedCategory,
    category_label: refinedCategoryLabel,
    politics_type: refinedPolitics ? refinedPolitics.type : null,
    politics: refinedPolitics,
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
    .replace(/\bAQ\.[0-9A-Za-z._-]{12,}/g, "[REDACTED_KEY]")
    .replace(/key=[^&\s"']+/gi, "key=[REDACTED]")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 160);
}

function sanitizeSpeechText(raw) {
  let s = String(raw || "").trim();
  if (!s) return "";
  // Remove fake hesitations / filler words / staged stutters
  s = s
    .replace(/\u2026|\.{2,}/g, ". ")
    .replace(/\b(?:eh+|em+|mmm+|o\s+sea|bueno|pues\s+nada|digamos\s+que|la\s+verdad\s+es\s+que)\b[,\s]*/gi, "")
    .replace(/\b([a-záéíóúüñ]{2,})\s+\1\b/gi, "$1")
    .replace(/\s+([,.;:!?])/g, "$1")
    .replace(/([.!?])\s*[.!?]+/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
  return s;
}

function buildPcmWavHeader(dataLen, sampleRate) {
  const header = new Uint8Array(44);
  const view = new DataView(header.buffer);
  const writeStr = (off, str) => {
    for (let i = 0; i < str.length; i += 1) header[off + i] = str.charCodeAt(i);
  };
  writeStr(0, "RIFF");
  view.setUint32(4, 36 + dataLen, true);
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
  view.setUint32(40, dataLen, true);
  return header;
}

function downsamplePcmWavIfNeeded(wavBytes, maxBytes = 880000) {
  if (!wavBytes || wavBytes.length <= maxBytes || wavBytes.length < 48) return wavBytes;
  if (wavBytes[0] !== 0x52 || wavBytes[1] !== 0x49 || wavBytes[2] !== 0x46 || wavBytes[3] !== 0x46) {
    return wavBytes;
  }
  try {
    const view = new DataView(wavBytes.buffer, wavBytes.byteOffset, wavBytes.byteLength);
    const audioFormat = view.getUint16(20, true);
    const channels = view.getUint16(22, true);
    const srcRate = view.getUint32(24, true);
    const bitsPerSample = view.getUint16(34, true);
    if (audioFormat !== 1 || channels !== 1 || bitsPerSample !== 16 || srcRate < 12000) {
      return wavBytes;
    }
    // Locate data chunk safely
    let offset = 12;
    let dataOffset = 44;
    let dataSize = wavBytes.length - 44;
    while (offset + 8 <= wavBytes.length) {
      const id = String.fromCharCode(wavBytes[offset], wavBytes[offset + 1], wavBytes[offset + 2], wavBytes[offset + 3]);
      const sz = view.getUint32(offset + 4, true);
      if (id === "data") {
        dataOffset = offset + 8;
        dataSize = Math.min(sz, wavBytes.length - dataOffset);
        break;
      }
      offset += 8 + sz + (sz % 2);
    }
    const srcSamples = Math.floor(dataSize / 2);
    if (srcSamples < 64) return wavBytes;
    const pcmSrc = new Int16Array(wavBytes.buffer, wavBytes.byteOffset + dataOffset, srcSamples);

    const targets = [16000, 12000, 10000];
    for (const dstRate of targets) {
      if (dstRate >= srcRate) continue;
      const ratio = srcRate / dstRate;
      const dstSamples = Math.floor(srcSamples / ratio);
      const outPcm = new Int16Array(dstSamples);
      for (let i = 0; i < dstSamples; i += 1) {
        const srcPos = i * ratio;
        const i0 = Math.floor(srcPos);
        const i1 = Math.min(srcSamples - 1, i0 + 1);
        const frac = srcPos - i0;
        outPcm[i] = Math.round(pcmSrc[i0] * (1 - frac) + pcmSrc[i1] * frac);
      }
      const pcmBytes = new Uint8Array(outPcm.buffer);
      const hdr = buildPcmWavHeader(pcmBytes.byteLength, dstRate);
      const out = new Uint8Array(44 + pcmBytes.byteLength);
      out.set(hdr, 0);
      out.set(pcmBytes, 44);
      if (out.byteLength <= maxBytes || dstRate === targets[targets.length - 1]) {
        return out;
      }
    }
  } catch {
    return wavBytes;
  }
  return wavBytes;
}

function ensurePlayableAudioBytes(bytes, mimeType = "audio/wav") {
  if (!bytes || bytes.length < 32) return null;
  // RIFF WAV nativo (24 kHz Gemini sin compresión ni aliasing; se trocea en D1 si >800 KB)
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
  const header = buildPcmWavHeader(bytes.length, sampleRate);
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

let _cachedEsEsVoiceMap = null;
let _cachedEsEsVoiceMapAt = 0;

function scoreEsEsCandidateVoice(v, slot) {
  let score = 0;
  const lang = String(v?.language_code || "").toLowerCase();
  const region = String(v?.region_code || "").toUpperCase();
  const accent = String(v?.accent || "").toLowerCase();
  const desc = `${v?.display_name || ""} ${v?.description || ""} ${v?.persona || ""} ${v?.context || ""}`.toLowerCase();
  const gender = String(v?.gender || "").toLowerCase();

  if (lang === "es-es") score += 100;
  if (region === "ES") score += 80;
  if (/(spain|spanish|castilian|castellano|peninsular|madrid|european|iberian)/i.test(accent) || /(spain|castilian|castellano|peninsular|madrid|european)/i.test(desc)) {
    score += 60;
  }
  if (/(latin|mexic|colomb|argentin|peru|chile|venezuel|latam|es-419|es-mx|es-us)/i.test(`${lang} ${accent} ${desc}`)) {
    score -= 120;
  }
  if (slot.gender === "F" && gender === "female") score += 45;
  if (slot.gender === "M" && gender === "male") score += 45;
  if (/(news|conversational|audiobook|narrator|podcast|informative)/i.test(desc)) score += 15;

  if (slot.id === "Kore" && /(firm|confident|clear|authoritative|crisp|news)/i.test(desc)) score += 20;
  if (slot.id === "Puck" && /(upbeat|energetic|lively|bright|young|dynamic)/i.test(desc)) score += 20;
  if (slot.id === "Aoede" && /(warm|friendly|breezy|natural|conversational)/i.test(desc)) score += 20;
  if (slot.id === "Charon" && /(informative|serious|deep|low|documentary|mature)/i.test(desc)) score += 20;
  if (slot.id === "Sulafat" && /(calm|soft|warm|smooth|gentle|relaxed)/i.test(desc)) score += 20;
  if (slot.id === "Fenrir" && /(dynamic|enthusiastic|expressive|clear|engaging)/i.test(desc)) score += 20;

  return score;
}

async function resolveEsEsGeminiVoiceMap(env, apiKey, { forceRefresh = false } = {}) {
  const now = Date.now();
  if (!forceRefresh && _cachedEsEsVoiceMap && now - _cachedEsEsVoiceMapAt < 6 * 3600_000) {
    return _cachedEsEsVoiceMap;
  }

  if (!forceRefresh && env?.DB) {
    try {
      const row = await env.DB.prepare(
        "SELECT payload_json, updated_at FROM voice_library_cache WHERE cache_key = 'es-ES:v1' LIMIT 1"
      ).first();
      if (row?.payload_json && row?.updated_at) {
        const ageMs = now - Date.parse(row.updated_at);
        if (Number.isFinite(ageMs) && ageMs < 24 * 3600_000) {
          const parsed = safeJsonParse(row.payload_json, null);
          if (parsed?.slots && Object.keys(parsed.slots).length > 0) {
            _cachedEsEsVoiceMap = parsed;
            _cachedEsEsVoiceMapAt = now;
            return parsed;
          }
        }
      }
    } catch {
      // Non-fatal
    }
  }

  const effectiveKey = String(apiKey || env?.GEMINI_API_KEY || "").trim();
  const fallbackResult = {
    source: "fallback-prebuilt",
    language_code: "es-ES",
    library_count: 0,
    slots: Object.fromEntries(
      VOICE_CATALOG.map((v) => [
        v.id,
        {
          slot_id: v.id,
          gemini_voice_id: v.id,
          display_name: v.id,
          language_code: "es-ES",
          accent: "Peninsular Spanish (es-ES)",
          gender: v.gender === "F" ? "female" : "male",
          native_es_es: false,
        },
      ])
    ),
    available_es_es: [],
  };
  if (!effectiveKey) return fallbackResult;

  const queries = [
    `${GEMINI_VOICES_URL}?language_code=es-ES&type=prebuilt&page_size=100`,
    `${GEMINI_VOICES_URL}?region_code=ES&type=prebuilt&page_size=100`,
  ];
  const collected = [];
  const seenVoiceIds = new Set();
  const fetchErrors = [];

  for (const qUrl of queries) {
    try {
      const res = await fetch(qUrl, {
        method: "GET",
        headers: { "x-goog-api-key": effectiveKey },
      });
      if (!res.ok) {
        const txt = await res.text().catch(() => "");
        fetchErrors.push(`HTTP ${res.status}: ${sanitizeDiagMsg(txt)}`);
        continue;
      }
      const data = await res.json();
      for (const v of data?.voices || []) {
        const vid = String(v?.id || "").trim();
        if (!vid || seenVoiceIds.has(vid)) continue;
        seenVoiceIds.add(vid);
        collected.push(v);
      }
      if (collected.length >= 6) break;
    } catch (err) {
      fetchErrors.push(sanitizeDiagMsg(err?.message || err));
    }
  }

  const esEsVoices = collected.filter((v) => {
    const lang = String(v?.language_code || "").toLowerCase();
    const region = String(v?.region_code || "").toUpperCase();
    const accent = String(v?.accent || "").toLowerCase();
    const isLatam = /(latin|mexic|colomb|argentin|peru|chile|venezuel|latam|es-419|es-mx|es-us)/i.test(`${lang} ${accent}`);
    return !isLatam && (lang === "es-es" || region === "ES" || /(spain|castilian|peninsular|madrid)/i.test(accent));
  });

  if (esEsVoices.length === 0) {
    fallbackResult.fetch_errors = fetchErrors.slice(0, 3);
    return fallbackResult;
  }

  const usedIds = new Set();
  const slots = {};
  for (const slot of VOICE_CATALOG) {
    const ranked = esEsVoices
      .slice()
      .sort((a, b) => scoreEsEsCandidateVoice(b, slot) - scoreEsEsCandidateVoice(a, slot));
    const pick = ranked.find((v) => !usedIds.has(v.id)) || ranked[0];
    usedIds.add(pick.id);
    slots[slot.id] = {
      slot_id: slot.id,
      gemini_voice_id: String(pick.id),
      display_name: String(pick.display_name || pick.id),
      language_code: String(pick.language_code || "es-ES"),
      accent: String(pick.accent || "Castilian Spanish (Spain)"),
      gender: String(pick.gender || (slot.gender === "F" ? "female" : "male")),
      description: String(pick.description || "").slice(0, 140),
      native_es_es: true,
    };
  }

  const resolved = {
    source: "gemini-extended-voice-library",
    language_code: "es-ES",
    library_count: esEsVoices.length,
    slots,
    available_es_es: esEsVoices.slice(0, 20).map((v) => ({
      id: v.id,
      display_name: v.display_name || v.id,
      language_code: v.language_code || "",
      region_code: v.region_code || "",
      accent: v.accent || "",
      gender: v.gender || "",
      context: v.context || "",
    })),
  };

  _cachedEsEsVoiceMap = resolved;
  _cachedEsEsVoiceMapAt = now;
  if (env?.DB) {
    try {
      await env.DB.prepare(
        "INSERT OR REPLACE INTO voice_library_cache (cache_key, payload_json, updated_at) VALUES ('es-ES:v1', ?, ?)"
      )
        .bind(JSON.stringify(resolved), new Date(now).toISOString())
        .run();
    } catch {
      // Non-fatal
    }
  }
  return resolved;
}

async function synthesizeWithGeminiTts(apiKey, dialogue, speakerKey, voiceStyle, diagErrors = null, explicitVoiceName = "", env = null) {
  if (!apiKey || !dialogue) return null;
  const catalogEntry = explicitVoiceName ? VOICE_CATALOG_MAP[explicitVoiceName] : null;
  const slotId = catalogEntry?.id || GEMINI_SPEAKER_VOICES[speakerKey] || "Kore";
  const esMap = await resolveEsEsGeminiVoiceMap(env, apiKey);
  const slotResolved = esMap?.slots?.[slotId] || null;
  const geminiVoiceId = slotResolved?.gemini_voice_id || slotId;
  const isNativeEsEs = Boolean(slotResolved?.native_es_es);
  const styleCue =
    catalogEntry?.style ||
    voiceStyle ||
    "clear, articulate, confident delivery with smooth pacing";

  // 1) Gemini 3.8 TTS vía Interactions API (esquema oficial actual: user_input + response_format + voz nativa es-ES)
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
                      style: isNativeEsEs
                        ? styleCue
                        : `${styleCue}, European Spanish from Spain (es-ES, Castilian accent from Madrid)`,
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
            speech_config: [{ voice: geminiVoiceId }],
          },
        }),
      });
      if (!res.ok) {
        const errText = await res.text().catch(() => "");
        if (diagErrors) {
          diagErrors.push(`${model}(${geminiVoiceId}) HTTP ${res.status}: ${sanitizeDiagMsg(errText)}`);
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
          geminiVoiceId,
          nativeEsEs: isNativeEsEs,
          lang: VOICE_LANGUAGE_CODE,
        };
      }
    } catch (err) {
      if (diagErrors) {
        diagErrors.push(`${model} red: ${sanitizeDiagMsg(err?.message || err)}`);
      }
    }
  }

  // 2) Respaldo Gemini classic generateContent TTS (PCM 24kHz -> WAV RIFF para iPhone, explícitamente es-ES)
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
          contents: [
            {
              parts: [
                {
                  text: `Lee en español de España (castellano peninsular, es-ES, acento y entonación de Madrid/España, sin acento latinoamericano): ${dialogue}`,
                },
              ],
            },
          ],
          generationConfig: {
            responseModalities: ["AUDIO"],
            speechConfig: {
              voiceConfig: {
                prebuiltVoiceConfig: { voiceName: slotId },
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
          geminiVoiceId: slotId,
          nativeEsEs: false,
          lang: VOICE_LANGUAGE_CODE,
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

async function synthesizeWithWorkersAiTts(env, dialogue, speakerKey, diagErrors = null, explicitAuraVoice = "") {
  if (!env.AI || !dialogue) return null;
  const baseCandidates = SPEAKER_VOICE_FALLBACKS[speakerKey] || [SPEAKER_VOICES[speakerKey] || "celeste", "diana"];
  const candidates = explicitAuraVoice
    ? [explicitAuraVoice, ...baseCandidates.filter((v) => v !== explicitAuraVoice)]
    : baseCandidates;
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

  // Swipe v13.9: 100% Gemini-only natural voice (ZERO robotic Workers AI fallback).
  // If GEMINI_API_KEY is missing or quota is exhausted, return null so the item queues cleanly.
  if (env.GEMINI_API_KEY) {
    return await synthesizeWithGeminiTts(
      env.GEMINI_API_KEY,
      dialogue,
      speakerKey,
      shot?.voice_style
    );
  }
  return null;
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
  return {
    configured: "gemini",
    active: "gemini",
    label: env?.GEMINI_API_KEY
      ? "Gemini TTS natural (única voz · capa gratuita)"
      : "Gemini TTS (pendiente de GEMINI_API_KEY · sin respaldo robótico)",
    monthlyCostEur: 0,
  };
}

async function synthesizeVoiceForScene(env, dialogue, voiceStyle = "", speakerKey = "cora", diagErrors = null, explicitVoiceName = "", opts = {}) {
  const text = sanitizeSpeechText(dialogue);
  if (!text) return null;

  // Swipe v9.0 + v13.0 BYOK: 100% Gemini-only voice (uses user's key if connected, otherwise Swipe's).
  const effectiveKey = String(opts?.apiKeyOverride || env?.GEMINI_API_KEY || "").trim();
  if (effectiveKey) {
    const gAudio = await synthesizeWithGeminiTts(effectiveKey, text, speakerKey, voiceStyle, diagErrors, explicitVoiceName, env);
    if (Array.isArray(diagErrors)) {
      for (let i = 0; i < diagErrors.length; i += 1) {
        diagErrors[i] = redactGeminiKeys(diagErrors[i]);
      }
    }
    if (gAudio) return { ...gAudio, provider: "gemini" };
  }
  return null;
}

// ---------------------------------------------------------------------------
// Generación automática Dual-Mode: Vídeo de Gráficas 2D + Texto con Flashcards
// (1 sola llamada Llama/Gemini por pieza -> ~50 Neurons -> caben todas hoy gratis)
// ---------------------------------------------------------------------------

function detectArticleLogos(article) {
  const hay = `${article?.headline || ""} ${(article?.summary_beats || []).join(" ")} ${article?.source_name || ""} ${article?.source_url || ""}`.toLowerCase();
  const rules = [
    ["antigravity", /\bantigravity\b/i],
    ["gemini", /\bgemini\b/i],
    ["google", /\bgoogle\b|\bdeepmind\b|\bironwood\b/i],
    ["nasa", /\bnasa\b|\bhubble\b|\bosiris-rex\b|\bwebb\b/i],
    ["arxiv", /\barxiv\b/i],
    ["github", /\bgithub\b|\bcopilot\b/i],
    ["huggingface", /\bhugging\s*face\b|\bliquidai\b/i],
    ["nvidia", /\bnvidia\b|\bjetson\b|\bisaac\s*sim\b/i],
    ["anthropic", /\banthropic\b/i],
    ["claude", /\bclaude\b/i],
    ["openai", /\bopenai\b|\bchatgpt\b|\bcodex\b/i],
    ["cloudflare", /\bcloudflare\b/i],
    ["meta", /\bmeta\s*ai\b|\bllama\b|\bmeta\b/i],
    ["apple", /\bapple\b|\biphone\b|\bsiri\b/i],
    ["marvel", /\bmarvel\b|\bavengers\b/i],
    ["warnerbros", /\bwarner\s*bros\b|\bdune\b/i],
    ["imax", /\bimax\b/i],
    ["amc", /\bamc\b/i],
  ];
  const matched = [];
  for (const [key, rx] of rules) {
    if (rx.test(hay) && !matched.includes(key)) {
      matched.push(key);
      if (matched.length >= 2) break;
    }
  }
  return matched;
}

function detectArticlePlaces(article) {
  const hay = `${article?.headline || ""} ${(article?.summary_beats || []).join(" ")}`;
  const catalog = [
    { label: "EE. UU.", rx: /\b(ee\.?\s*uu\.?|estados\s+unidos|nasa|california|pent[aá]gono)\b/i, x: 22, y: 34 },
    { label: "China", rx: /\bchina\b|\bpek[ií]n\b|\bshanghai\b/i, x: 79, y: 38 },
    { label: "Europa", rx: /\beuropa\b|\bun[ií][oó]n\s+europea\b|\bue\b/i, x: 48, y: 26 },
    { label: "España", rx: /\bespa[ñn]a\b|\bmadrid\b|\bbarcelona\b/i, x: 44, y: 33 },
    { label: "Reino Unido", rx: /\breino\s+unido\b|\blondres\b|\boxford\b|\bcambridge\b/i, x: 45, y: 22 },
    { label: "Francia", rx: /\bfrancia\b|\bpar[ií]s\b/i, x: 47, y: 27 },
    { label: "Alemania", rx: /\balemania\b|\bberl[ií]n\b|\bmaguncia\b/i, x: 51, y: 25 },
    { label: "Egipto", rx: /\begipto\b|\brosetta\b|\bcairo\b/i, x: 58, y: 45 },
    { label: "Japón", rx: /\bjap[oó]n\b|\btokio\b/i, x: 88, y: 36 },
    { label: "India", rx: /\bindia\b/i, x: 71, y: 48 },
    { label: "África", rx: /\b[aá]frica\b/i, x: 52, y: 58 },
    { label: "Antártida", rx: /\bant[aá]rtida\b/i, x: 52, y: 82 },
    { label: "América Latina", rx: /\bam[eé]rica\s+latina\b|\blatinoam[eé]rica\b|\bm[eé]xico\b|\bbrasil\b|\bargentina\b/i, x: 28, y: 62 },
  ];
  const found = [];
  for (const p of catalog) {
    if (p.rx.test(hay) && !found.some((f) => f.label === p.label)) {
      found.push({ label: p.label, x: p.x, y: p.y });
      if (found.length >= 3) break;
    }
  }
  return found;
}

function extractVerifiedDates(text) {
  const s = String(text || "");
  const out = [];
  const bcMatch = s.match(/\b(\d{2,4}\s*a\.?\s*C\.?)/gi) || [];
  for (const m of bcMatch) {
    const clean = m.replace(/\s+/g, " ").trim();
    if (!out.includes(clean)) out.push(clean);
  }
  const yrMatches = s.match(/\b(1[4-9]\d{2}|20[0-3]\d)\b/g) || [];
  for (const y of yrMatches) {
    if (!out.includes(y)) out.push(y);
  }
  return out.slice(0, 3);
}

function buildDualModePrompt(article, level = "normal") {
  const normLevel = normalizeExplanationLevel(level);
  const levelGuide =
    normLevel === "superficial"
      ? "Nivel SUPERFICIAL: idea principal en lenguaje llano de España (es-ES), EXACTAMENTE 3 escenas cortas y directas, cero jerga sin explicar, pocos datos, resumen claro de 2-3 frases y 3 flashcards sencillas de idea clave."
      : normLevel === "tecnico"
        ? "Nivel TÉCNICO: mecanismo paso a paso en español de España (es-ES), términos técnicos explicados con claridad, cifras exactas presentes en la fuente (JAMÁS inventes cifras nuevas), comparación con lo conocido y límites/matices explícitos; EXACTAMENTE 4 escenas técnicas, resumen técnico de 4-5 frases y 4 flashcards técnicas."
        : "Nivel NORMAL: explica como un colega listo en español de España (es-ES) que hace fácil lo complejo con ejemplos reales.";

  return (
    "Eres director editorial de Swipe (shorts animados estilo tekia: gráficas que dibujan el dato en vivo + tarjetas de estudio en español).\n" +
    `${levelGuide}\n` +
    "REGLAS ESTRICTAS:\n" +
    "1. Usa SOLO hechos verificados de la noticia. JAMÁS inventes cifras, porcentajes ni fechas.\n" +
    "2. Incluye 'hook_banner' corto en MAYÚSCULAS (máx 34 chars, SIN puntos suspensivos).\n" +
    "3. Título de escena = LA IDEA CLAVE (máx 44 chars, SIN puntos suspensivos). PROHIBIDO: 'El punto de partida', 'Comparativa', 'Esquema', 'Resumen', 'Proceso', 'Cómo encajan las piezas', 'El contraste clave'.\n" +
    "4. PROHIBIDO ABSOLUTO usar 'pregunta-respuesta', 'flujo' (cajas con flechas), ni etiquetas 'LA CLAVE', 'RESPUESTA', 'CONTEXTO', 'NOVEDAD', 'Causa', 'Mecanismo', 'Efecto'.\n" +
    "5. Usa SOLO gráficas visuales reales:\n" +
    "   - medidor (velocidad/multiplicador ej. 2×, 4,5×)\n" +
    "   - rejilla-puntos (porcentaje 10×10)\n" +
    "   - pilas-monedas (precios/dinero)\n" +
    "   - dato-clave (cifra protagonista verificada)\n" +
    "   - escala-visual (barras proporcionales comparando)\n" +
    "   - linea-tiempo (2-3 fechas reales)\n" +
    "   - mapa (solo si hay lugares reales)\n" +
    "   - red (3-4 conceptos conectados)\n" +
    "   - antes-despues-visual (transformación real ANTES/AHORA)\n" +
    "   - cierre (idea final práctica)\n" +
    "6. 3-4 escenas de 3.2-4.8 s. Cero muletillas ('eh', 'o sea'). Mismo contenido en voice_text y study.summary_sentences.\n" +
    "7. LOGOS REALES (solo si aplican del catálogo): google, gemini, antigravity, nasa, arxiv, marvel, warnerbros, imax, amc, github, anthropic, claude, openai, huggingface, cloudflare, meta, nvidia, apple.\n\n" +
    `NOTICIA VERIFICADA:\n- Categoría: ${article.category_label}\n- Titular: ${article.headline}\n- Puntos reales: ${(article.summary_beats || []).join(" | ")}\n- Quédate con esto: ${article.takeaway}\n- Fuente: ${article.source_name}\n\n` +
    "Devuelve EXCLUSIVAMENTE un JSON válido:\n" +
    '{"hook_banner":"GANCHO CORTO","explainer_scenes":[{"id":"sc1","role":"hook","duration":4.2,"diagram_type":"dato-clave","is_qualitative":false,"badge":"Datos reales","title":"Idea concreta","teaches_visually":"Qué enseña la gráfica","voice_text":"Frase natural hablada","trigger_word":"palabra","focus_id":"e1","callout":"Dato breve","logo":"","elements":[{"id":"e1","label":"Etiqueta","value":"6 meses","num":6,"detail":"Explicación","group":"left","date":""}],"links":[]}],"summary_sentences":["frase 1","frase 2","frase 3"],"simple_summary":["fácil 1","fácil 2"],"flashcards":[{"id":"fc1","tag":"Qué pasó","front":"Pregunta","back":"Respuesta"}]}'
  );
}

function stripEllipsisClean(val) {
  return String(val || "").replace(/\s*…+\s*/g, " ").replace(/\.{3,}/g, "").replace(/\s+/g, " ").trim();
}

function validateDualModeWorker(parsed, article, level = "normal") {
  if (!parsed || typeof parsed !== "object") return null;
  const rawScenes = Array.isArray(parsed.explainer_scenes)
    ? parsed.explainer_scenes
    : Array.isArray(parsed.scenes)
      ? parsed.scenes
      : [];
  if (rawScenes.length < 3) return null;

  const detectedLogos = detectArticleLogos(article);
  const primaryLogo = detectedLogos[0] || "";
  const scenes = [];
  let sumDur = 0;

  for (let i = 0; i < rawScenes.length && scenes.length < 7; i += 1) {
    const sc = rawScenes[i];
    if (!sc || typeof sc !== "object") continue;

    const PLACEHOLDER_ECHO_RE = /(frase natural hablada|idea concreta|etiqueta corta|dato breve|explicaci[oó]n al tocar|qu[eé] enseña la imagen)/i;
    const voiceRaw = sanitizeSpeechText(sc.voice_text || sc.subtitle || sc.dialogue || "");
    if (!voiceRaw || PLACEHOLDER_ECHO_RE.test(voiceRaw)) continue;
    const words = voiceRaw.split(/\s+/).filter(Boolean);
    if (words.length < 4) continue;
    let voiceText = trimAtSentenceBoundary(voiceRaw, 38, 44);
    if (/\s+(de|del|la|el|los|las|un|una|como|para|por|con|sin|que|y|o|se)$/i.test(voiceText) && Array.isArray(article.summary_beats) && article.summary_beats[scenes.length]) {
      voiceText = trimAtSentenceBoundary(sanitizeSpeechText(article.summary_beats[scenes.length]), 38, 44);
    }

    let diagramType = String(sc.diagram_type || sc.type || (i === rawScenes.length - 1 ? "cierre" : "red"))
      .trim()
      .toLowerCase();
    // Strictly eliminate legacy text-box formats in ALL new robot pieces!
    if (diagramType === "pregunta-respuesta") diagramType = "antes-despues-visual";
    if (diagramType === "flujo") diagramType = "red";
    if (!VALID_DIAGRAM_2D_TYPES.has(diagramType)) diagramType = "red";

    const roleRaw = String(sc.role || (i === 0 ? "hook" : i === rawScenes.length - 1 ? "closing" : "build"))
      .trim()
      .toLowerCase();
    const role = ["hook", "build", "compare", "zoom", "closing"].includes(roleRaw) ? roleRaw : "build";

    const BANNED_TAG_VALS = /^(la\s+clave|respuesta|contexto|novedad)$/i;
    const rawEls = Array.isArray(sc.elements) ? sc.elements : [];
    const elements = [];
    const seenElIds = new Set();
    for (let j = 0; j < rawEls.length && elements.length < 4; j += 1) {
      const e = rawEls[j];
      if (!e || typeof e !== "object") continue;
      const label = stripEllipsisClean(e.label || e.title || "").slice(0, 56);
      if (!label) continue;
      const eid = String(e.id || `e${elements.length + 1}`).trim().slice(0, 20);
      if (seenElIds.has(eid)) continue;
      seenElIds.add(eid);
      const numRaw = e.num !== undefined && e.num !== null && e.num !== "" ? Number(e.num) : null;
      const num = numRaw !== null && Number.isFinite(numRaw) ? numRaw : null;
      let val = stripEllipsisClean(e.value ?? (num !== null ? String(num) : "")).slice(0, 26);
      if (BANNED_TAG_VALS.test(val)) {
        val = diagramType === "antes-despues-visual" ? (j === 0 ? "ANTES" : "AHORA") : "";
      }
      elements.push({
        id: eid,
        label,
        value: val,
        num,
        detail: stripEllipsisClean(e.detail || label).slice(0, 160),
        group: String(e.group || (j % 2 === 0 ? "left" : "right")).trim().toLowerCase().slice(0, 12),
        date: String(e.date || "").trim().slice(0, 16),
        x: Number.isFinite(Number(e.x)) ? Math.max(12, Math.min(88, Number(e.x))) : 24 + (elements.length % 3) * 26,
        y: Number.isFinite(Number(e.y)) ? Math.max(18, Math.min(82, Number(e.y))) : 36 + Math.floor(elements.length / 3) * 30,
        highlight: Boolean(e.highlight),
        logo: String(e.logo || e.logo_key || (j === 0 && primaryLogo ? primaryLogo : "")).trim().toLowerCase().slice(0, 32),
        logo_domain: String(e.logo_domain || "").trim().toLowerCase().slice(0, 80),
        cue_word: String(e.cue_word || e.reveal_word || "").trim().slice(0, 36),
      });
    }

    if (elements.length === 0) {
      elements.push({
        id: "e1",
        label: shortenIdea(sc.title || article.headline, 54),
        value: diagramType === "cierre" ? "QUÉDATE CON ESTO" : "",
        num: null,
        detail: voiceText.slice(0, 150),
        group: "left",
        date: "",
        x: 50,
        y: 50,
        highlight: true,
        logo: primaryLogo,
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
            return { from, to, label: stripEllipsisClean(l.label || "").slice(0, 24) };
          })
          .filter(Boolean)
          .slice(0, 6)
      : [];

    const hasNumeric = elements.some((e) => e.num !== null);
    const isQualitative =
      !hasNumeric || Boolean(sc.is_qualitative && !(diagramType === "barras" || diagramType === "lineas"));
    const badge = isQualitative ? "Esquema" : "Datos reales";

    const durRaw = Number(sc.duration);
    const estDur = Math.max(3.2, Math.min(4.8, Math.round((words.length * 0.27 + 0.85) * 10) / 10));
    const duration = Number.isFinite(durRaw) ? Math.max(3.0, Math.min(5.0, Math.round(durRaw * 10) / 10)) : estDur;
    sumDur += duration;

    const focusRaw = String(sc.focus_id || "").trim();
    const focusId = seenElIds.has(focusRaw) ? focusRaw : elements[0].id;
    const triggerWord =
      String(sc.trigger_word || "").trim().slice(0, 32) ||
      (words.find((w) => w.replace(/[^a-záéíóúüñ0-9]/gi, "").length >= 4) || words[0]).replace(
        /[^a-záéíóúüñ0-9]/gi,
        ""
      );

    const BANNED_TITLES_RE = /^(el\s+punto\s+de\s+partida|punto\s+de\s+partida|comparativa|esquema|resumen|diagrama|gr[aá]fica|inicio|proceso|c[oó]mo\s+encajan\s+las\s+piezas|el\s+contraste\s+clave|lupa\s+al\s+detalle\s+clave|c[oó]mo\s+se\s+conecta\s+el\s+sistema)$/i;
    const BANNED_LABELS_RE = /^(causa|mecanismo|efecto|alcance|punto\s+de\s+partida|qu[eé]\s+cambia|resultado|origen|impacto|paso\s*\d+|lo\s+que\s+pasaba|situaci[oó]n\s+previa|inicio|proceso)$/i;
    if (elements.length >= 2) {
      const placeholderHits = elements.filter((el) => BANNED_LABELS_RE.test(String(el.label || "").trim())).length;
      if (placeholderHits / elements.length >= 0.5) continue;
    }

    const rawTitle = stripEllipsisClean(sc.title || "").slice(0, 52);
    if (BANNED_TITLES_RE.test(rawTitle)) continue;

    scenes.push({
      id: `sc${scenes.length + 1}`,
      role,
      duration,
      diagram_type: diagramType,
      is_qualitative: isQualitative,
      badge,
      title: rawTitle || shortenIdea(article.headline, 44),
      teaches_visually: stripEllipsisClean(sc.teaches_visually || sc.visual_goal || "").slice(0, 120),
      voice_text: voiceText,
      subtitle: voiceText,
      trigger_word: triggerWord,
      focus_id: focusId,
      zoom_target: diagramType === "zoom" ? focusId : "",
      callout: stripEllipsisClean(sc.callout || "").slice(0, 80),
      logo: String(sc.logo || sc.brand_logo || primaryLogo).trim().toLowerCase().slice(0, 32),
      logo_domain: String(sc.logo_domain || "").trim().toLowerCase().slice(0, 80),
      image_url: "",
      elements,
      links,
    });
  }

  if (scenes.length < 3) return null;

  // Upgrade closing scene to escena-imagen ONLY when a real verified image is ready!
  if (article?.image_status === "ready" && article?.id) {
    const lastSc = scenes[scenes.length - 1];
    lastSc.diagram_type = "escena-imagen";
    lastSc.image_url = `/api/image/${article.id}`;
    if (primaryLogo) {
      lastSc.logos = detectedLogos.map((k) => ({ key: k, cue_word: "" }));
    }
  }

  const hookBanner = shortenIdea(stripEllipsisClean(parsed.hook_banner || article.headline), 36).toUpperCase();
  const explainer = {
    version: 3,
    revision: 13,
    format: "diagram-2d",
    style: "tekia-short",
    hook_banner: hookBanner,
    level,
    total_duration: Math.round(sumDur * 10) / 10,
    hook_question: scenes[0].voice_text,
    scenes,
  };

  const rawSummary = Array.isArray(parsed.summary_sentences) ? parsed.summary_sentences : [];
  let summarySentences = rawSummary
    .map((s) => stripEllipsisClean(s).slice(0, 210))
    .filter((s) => s.length >= 12)
    .slice(0, 6);
  if (summarySentences.length < 3) {
    summarySentences = [...(article.summary_beats || []), article.takeaway].filter(Boolean).slice(0, 5);
  }

  const rawSimple = Array.isArray(parsed.simple_summary) ? parsed.simple_summary : [];
  let simpleSummary = rawSimple
    .map((s) => stripEllipsisClean(s).slice(0, 190))
    .filter((s) => s.length >= 10)
    .slice(0, 4);
  if (simpleSummary.length < 2) {
    simpleSummary = [
      `En pocas palabras: ${summarySentences[0] || article.headline}`,
      summarySentences[summarySentences.length - 1] || article.takeaway,
    ].filter(Boolean);
  }

  const rawFlashcards = Array.isArray(parsed.flashcards) ? parsed.flashcards : [];
  const flashcards = [];
  for (let i = 0; i < rawFlashcards.length && flashcards.length < 5; i += 1) {
    const fc = rawFlashcards[i];
    if (!fc || typeof fc !== "object") continue;
    const front = stripEllipsisClean(fc.front || fc.question || "").slice(0, 150);
    const back = stripEllipsisClean(fc.back || fc.answer || "").slice(0, 220);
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
    if (beats[0]) flashcards.push({ id: `fc${flashcards.length + 1}`, tag: "Qué pasó", front: `¿Qué explica principalmente «${shortenIdea(article.headline, 60)}»?`, back: beats[0] });
    if (beats[1]) flashcards.push({ id: `fc${flashcards.length + 1}`, tag: "Por qué importa", front: "¿Qué dato clave sostiene esta noticia?", back: beats[1] });
    if (article.takeaway) flashcards.push({ id: `fc${flashcards.length + 1}`, tag: "Acción hoy", front: "¿Cuál es la conclusión práctica?", back: String(article.takeaway).replace(/^qu[eé]date con esto:\s*/i, "") });
  }

  const steps = scenes.map((sc, idx) => ({
    scene_id: sc.id,
    title: sc.title || shortenIdea(sc.voice_text || article.headline, 44) || `Clave ${idx + 1}`,
    body: sc.voice_text,
    diagram_type: sc.diagram_type,
    is_qualitative: sc.is_qualitative,
    elements: sc.elements,
    links: sc.links,
  }));

  return {
    explainer,
    study: { version: 1, level, summary_sentences: summarySentences, simple_summary: simpleSummary, steps, flashcards },
  };
}

function extractVerifiedNumber(text) {
  const s = String(text || "");
  const parseEs = (numStr) => {
    const clean = String(numStr || "").trim();
    if (/^\d{1,3}(?:\.\d{3})+(?:,\d+)?$/.test(clean)) {
      return Number(clean.replace(/\./g, "").replace(",", "."));
    }
    return Number(clean.replace(",", "."));
  };
  const pctMatch = s.match(/(\d+(?:[.,]\d+)?)\s*%/);
  if (pctMatch) {
    const n = parseEs(pctMatch[1]);
    if (Number.isFinite(n) && n > 0 && n <= 100) {
      return { value: `${pctMatch[1]} %`, num: n, kind: "percent" };
    }
  }
  const speedMatch = s.match(/(\d+(?:[.,]\d+)?)\s*(×|x\b|veces(?:\s+m[aá]s)?|tok\/s|tps)/i);
  if (speedMatch) {
    const n = parseEs(speedMatch[1]);
    if (Number.isFinite(n) && n > 0) {
      const unit = /tok\/s|tps/i.test(speedMatch[2]) ? "tok/s" : "×";
      return { value: `${speedMatch[1]}${unit === "×" ? "×" : " tok/s"}`, num: n, kind: "speed" };
    }
  }
  const moneyMatch = s.match(/(\d{1,3}(?:\.\d{3})+|\d+(?:[.,]\d+)?)\s*(M\$|M€|€|\$|millones\s+de\s+(?:d[oó]lares|euros)|mil\s+millones\s+de\s+(?:d[oó]lares|euros))/i);
  if (moneyMatch) {
    const n = parseEs(moneyMatch[1]);
    if (Number.isFinite(n) && n > 0) {
      let unit = moneyMatch[2].replace(/\s+/g, " ");
      if (/millones\s+de\s+d/i.test(unit)) unit = "M$";
      else if (/millones\s+de\s+e/i.test(unit)) unit = "M€";
      return { value: `${moneyMatch[1]} ${unit}`.slice(0, 14), num: n, kind: "money" };
    }
  }
  const unitMatch = s.match(/(\d{1,3}(?:\.\d{3})+|\d+(?:[.,]\d+)?)\s*(meses|semanas|d[ií]as|a[ñn]os|horas|minutos|km\/h|km|ms|GB|MB|GW|MW|°C|ºC|millones)/i);
  if (unitMatch) {
    const n = parseEs(unitMatch[1]);
    if (Number.isFinite(n) && n > 0) {
      return { value: `${unitMatch[1]} ${unitMatch[2]}`.slice(0, 16), num: n, kind: "stat" };
    }
  }
  return null;
}

function shortenIdea(text, maxChars = 46) {
  const clean = stripEllipsisClean(text)
    .replace(/^\s*qu[eé]\s+(?:puedes\s+hacer\s+hoy|date\s+con\s+esto)\s*:\s*/i, "")
    .replace(/[.;:,]+$/, "")
    .trim();
  if (clean.length <= maxChars) return clean;
  // Prefer stopping at a natural clause boundary instead of appending ellipsis
  const slice = clean.slice(0, maxChars);
  const clauseIdx = Math.max(slice.lastIndexOf(":"), slice.lastIndexOf(" — "), slice.lastIndexOf(","));
  if (clauseIdx > 16) return slice.slice(0, clauseIdx).trim();
  const lastSpace = slice.lastIndexOf(" ");
  return (lastSpace > 14 ? slice.slice(0, lastSpace) : slice)
    .replace(/\s+(de|del|la|el|los|las|un|una|en|con|sin|para|por|a|y|o|que)$/i, "")
    .trim();
}

function extractConceptNodes(article, primaryLogo = "") {
  const source = `${article?.headline || ""}. ${(article?.summary_beats || []).slice(0, 2).join(" ")}`;
  const stop = new Set([
    "para", "como", "esta", "este", "estos", "estas", "sobre", "desde", "hasta", "entre",
    "donde", "cuando", "porque", "aunque", "todos", "todas", "mucho", "menos", "mejor",
    "puede", "pueden", "permite", "permiten", "ahora", "antes", "hacia", "sobre", "según",
    "haber", "tiene", "tienen", "hacen", "hace", "están", "parte", "FORMA", "cada", "solo",
    "más", "como", "pero", "tras", "bajo", "años", "días", "meses", "nuevo", "nueva", "nuevos",
    "nuevas", "mundo", "forma", "datos", "clave", "quienes", "estudian", "informática",
  ]);
  const phrases = [];
  // Pick capitalized entities/terms first (e.g. "Model Specializer", "OSIRIS-REx", "Google Research")
  const entityHits = source.match(/\b[A-ZÁÉÍÓÚÑ][A-Za-zÁÉÍÓÚÑáéíóúñ0-9-]+(?:\s+[A-ZÁÉÍÓÚÑ][A-Za-zÁÉÍÓÚÑáéíóúñ0-9-]+){0,1}\b/g) || [];
  for (const e of entityHits) {
    const clean = e.trim();
    if (clean.length >= 4 && clean.length <= 20 && !stop.has(clean.toLowerCase()) && !/^(Este|Esto|Para|Cómo|Cuando|Donde|Desde|Tras|Pero|Según|Aunque|Quienes|Esta|Estos|Estas|Una|Un|Los|Las|Del|Por|Con|Sin)$/i.test(clean)) {
      if (!phrases.some((p) => p.toLowerCase() === clean.toLowerCase())) phrases.push(clean);
    }
    if (phrases.length >= 4) break;
  }
  // Fill remaining slots with clean short noun chunks from beats
  if (phrases.length < 3) {
    const words = source.split(/\s+/).map((w) => w.replace(/[^a-záéíóúüñA-ZÁÉÍÓÚÑ0-9-]/g, ""));
    for (const w of words) {
      if (w.length >= 6 && w.length <= 18 && !stop.has(w.toLowerCase()) && !phrases.some((p) => p.toLowerCase() === w.toLowerCase())) {
        phrases.push(w.charAt(0).toUpperCase() + w.slice(1));
      }
      if (phrases.length >= 4) break;
    }
  }
  while (phrases.length < 3) {
    phrases.push(phrases.length === 0 ? shortenIdea(article.headline, 16) : article.category_label || "Resultado");
  }
  return phrases.slice(0, 4).map((lbl, idx) => ({
    id: `n${idx + 1}`,
    label: lbl.slice(0, 20),
    value: "",
    num: null,
    detail: String((article.summary_beats || [])[idx] || article.headline).slice(0, 160),
    group: idx % 2 === 0 ? "left" : "right",
    date: "",
    x: 50,
    y: 50,
    highlight: idx === 1,
    logo: idx === 0 || idx === 1 ? primaryLogo : "",
    cue_word: lbl.split(/\s+/)[0] || "",
  }));
}

function buildDeterministicDualMode(article, level = "normal", { preserveVoiceTexts = null } = {}) {
  if (!article) return null;
  const beats = Array.isArray(article.summary_beats) ? article.summary_beats.filter(Boolean) : [];
  const takeawayClean = stripEllipsisClean(
    String(article.takeaway || "").replace(/^\s*qu[eé]date\s+con\s+esto\s*:\s*/i, "")
  );
  const compare = article.compare && typeof article.compare === "object" ? article.compare : null;
  const logos = detectArticleLogos(article);
  const primaryLogo = logos[0] || "";
  const secondaryLogo = logos[1] || "";
  const places = detectArticlePlaces(article);
  const allText = [article.headline || "", ...beats, takeawayClean].join(" ");
  const realNum = extractVerifiedNumber(allText);
  const dates = extractVerifiedDates(allText);
  const hasReadyImage = article.image_status === "ready" && Boolean(article.id);

  const pickVoice = (idx, fallback) => {
    if (Array.isArray(preserveVoiceTexts) && preserveVoiceTexts[idx] && String(preserveVoiceTexts[idx]).trim().length >= 8) {
      return String(preserveVoiceTexts[idx]).trim();
    }
    const raw = sanitizeSpeechText(String(fallback || article.headline || "").trim());
    return trimAtSentenceBoundary(raw, 38, 44);
  };

  const firstTrigger = (txt) =>
    (String(txt || "").split(/\s+/).find((w) => w.replace(/[^a-záéíóúüñ0-9]/gi, "").length >= 5) || "dato").replace(
      /[^a-záéíóúüñ0-9]/gi,
      ""
    );

  const scenes = [];
  let usedMap = false;
  let usedTimeline = false;

  // SCENE 1 (Hook): Real Tekia visual matched to actual content — NEVER pregunta-respuesta / LA CLAVE!
  const v1 = pickVoice(0, beats[0] || article.headline);
  if (realNum && realNum.kind === "percent") {
    scenes.push({
      id: "sc1", role: "hook", duration: 4.5, diagram_type: "rejilla-puntos", is_qualitative: false,
      badge: "Porcentaje real", title: shortenIdea(article.headline, 44),
      teaches_visually: `Rejilla 10×10 iluminando ${realNum.value}.`,
      voice_text: v1, subtitle: v1, trigger_word: firstTrigger(v1), focus_id: "d1", zoom_target: "",
      callout: shortenIdea(beats[0] || article.headline, 62), logo: primaryLogo,
      elements: [{ id: "d1", label: shortenIdea(beats[0] || article.headline, 48), value: realNum.value, num: realNum.num, detail: stripEllipsisClean(beats[0] || article.headline).slice(0, 160), group: "left", date: "", x: 50, y: 50, highlight: true, logo: primaryLogo, cue_word: String(realNum.num) }],
      links: [],
    });
  } else if (realNum && realNum.kind === "speed") {
    scenes.push({
      id: "sc1", role: "hook", duration: 4.5, diagram_type: "medidor", is_qualitative: false,
      badge: "Velocidad real", title: shortenIdea(article.headline, 44),
      teaches_visually: `Medidor subiendo hasta ${realNum.value}.`,
      voice_text: v1, subtitle: v1, trigger_word: firstTrigger(v1), focus_id: "d1", zoom_target: "",
      callout: shortenIdea(beats[0] || article.headline, 62), logo: primaryLogo,
      elements: [{ id: "d1", label: shortenIdea(beats[0] || article.headline, 44), value: realNum.value, num: realNum.num, max_num: Math.max(realNum.num * 1.15, 5), detail: stripEllipsisClean(beats[0] || article.headline).slice(0, 160), group: "left", date: "", x: 50, y: 50, highlight: true, logo: primaryLogo, cue_word: firstTrigger(v1) }],
      links: [],
    });
  } else if (realNum && realNum.kind === "money") {
    scenes.push({
      id: "sc1", role: "hook", duration: 4.5, diagram_type: "pilas-monedas", is_qualitative: false,
      badge: "Cifra real", title: shortenIdea(article.headline, 44),
      teaches_visually: `Pila de monedas animada hasta ${realNum.value}.`,
      voice_text: v1, subtitle: v1, trigger_word: firstTrigger(v1), focus_id: "d1", zoom_target: "",
      callout: shortenIdea(beats[0] || article.headline, 62), logo: primaryLogo,
      elements: [{ id: "d1", label: shortenIdea(beats[0] || article.headline, 42), value: realNum.value, num: realNum.num, detail: stripEllipsisClean(beats[0] || article.headline).slice(0, 160), group: "left", date: "", x: 50, y: 50, highlight: true, logo: primaryLogo, cue_word: firstTrigger(v1) }],
      links: [],
    });
  } else if (realNum) {
    scenes.push({
      id: "sc1", role: "hook", duration: 4.5, diagram_type: "dato-clave", is_qualitative: false,
      badge: "Datos reales", title: shortenIdea(article.headline, 44),
      teaches_visually: `Contador en vivo hasta ${realNum.value}.`,
      voice_text: v1, subtitle: v1, trigger_word: firstTrigger(v1), focus_id: "d1", zoom_target: "",
      callout: `${article.source_name || "Fuente verificada"}`, logo: primaryLogo,
      elements: [{ id: "d1", label: shortenIdea(beats[0] || article.headline, 52), value: realNum.value, num: realNum.num, detail: stripEllipsisClean(beats[0] || article.headline).slice(0, 160), group: "left", date: "", x: 50, y: 50, highlight: true, logo: primaryLogo, cue_word: firstTrigger(v1) }],
      links: [],
    });
  } else if (places.length >= 2) {
    usedMap = true;
    scenes.push({
      id: "sc1", role: "hook", duration: 4.6, diagram_type: "mapa", is_qualitative: true,
      badge: "Mapa real", title: shortenIdea(article.headline, 44),
      teaches_visually: `Mapa mundial conectando ${places[0].label} y ${places[1].label}.`,
      voice_text: v1, subtitle: v1, trigger_word: places[0].label, focus_id: "p2", zoom_target: "",
      callout: `${places[0].label} ↔ ${places[1].label}`, logo: primaryLogo,
      elements: places.slice(0, 3).map((p, idx) => ({ id: `p${idx + 1}`, label: p.label, value: "", num: null, detail: stripEllipsisClean(beats[idx] || beats[0] || article.headline).slice(0, 150), group: idx === 0 ? "left" : "right", date: "", x: p.x, y: p.y, highlight: idx === 1, cue_word: p.label })),
      links: [{ from: "p1", to: "p2", label: "" }],
    });
  } else {
    const nodes = extractConceptNodes(article, primaryLogo);
    const links = nodes.slice(1).map((n) => ({ from: nodes[0].id, to: n.id, label: "" }));
    scenes.push({
      id: "sc1", role: "hook", duration: 4.6, diagram_type: "red", is_qualitative: true,
      badge: primaryLogo ? (article.source_name || "Tema clave").slice(0, 22) : "Mapa de ideas",
      title: shortenIdea(article.headline, 44),
      teaches_visually: "Red de conceptos clave extraídos de la noticia encendiéndose en cadena.",
      voice_text: v1, subtitle: v1, trigger_word: firstTrigger(v1), focus_id: nodes[1]?.id || nodes[0].id, zoom_target: "",
      callout: `${article.source_name || "Fuente verificada"}`, logo: primaryLogo,
      elements: nodes, links,
    });
  }

  // SCENE 2 (Compare / Map / Timeline): ZERO CONTEXTO / NOVEDAD labels!
  const v2 = pickVoice(1, beats[1] || beats[0] || takeawayClean);
  if (!usedMap && places.length >= 2) {
    scenes.push({
      id: "sc2", role: "build", duration: 4.6, diagram_type: "mapa", is_qualitative: true,
      badge: "Ubicación real", title: `${places[0].label} y ${places[1].label} en la noticia`,
      teaches_visually: `Mapa conectando ${places[0].label} y ${places[1].label}.`,
      voice_text: v2, subtitle: v2, trigger_word: places[1].label, focus_id: "p2", zoom_target: "",
      callout: `${places[0].label} ↔ ${places[1].label}`, logo: primaryLogo,
      elements: places.slice(0, 3).map((p, idx) => ({ id: `p${idx + 1}`, label: p.label, value: "", num: null, detail: stripEllipsisClean(beats[idx] || beats[1] || article.headline).slice(0, 150), group: idx === 0 ? "left" : "right", date: "", x: p.x, y: p.y, highlight: idx === 1, cue_word: p.label })),
      links: [{ from: "p1", to: "p2", label: "" }],
    });
  } else if (!usedTimeline && dates.length >= 2) {
    usedTimeline = true;
    scenes.push({
      id: "sc2", role: "build", duration: 4.6, diagram_type: "linea-tiempo", is_qualitative: false,
      badge: "Cronología", title: shortenIdea(beats[1] || article.headline, 44),
      teaches_visually: `Línea de tiempo real: ${dates.join(" → ")}.`,
      voice_text: v2, subtitle: v2, trigger_word: dates[0], focus_id: `t${dates.length}`, zoom_target: "",
      callout: `${dates.join(" → ")}`, logo: primaryLogo,
      elements: dates.map((d, idx) => ({ id: `t${idx + 1}`, label: shortenIdea(beats[idx] || article.headline, 36), value: d, date: d, num: null, detail: stripEllipsisClean(beats[idx] || beats[0] || article.headline).slice(0, 150), group: idx === 0 ? "left" : "right", x: 50, y: 50, highlight: idx === dates.length - 1, logo: idx === dates.length - 1 ? primaryLogo : "", cue_word: d })),
      links: dates.slice(1).map((_, idx) => ({ from: `t${idx + 1}`, to: `t${idx + 2}`, label: "" })),
    });
  } else {
    const beforeTxt = shortenIdea(compare?.before_note || beats[0] || article.headline, 54);
    const afterTxt = shortenIdea(compare?.after_note || beats[1] || takeawayClean || beats[0], 54);
    scenes.push({
      id: "sc2", role: "compare", duration: 4.6, diagram_type: "antes-despues-visual", is_qualitative: true,
      badge: "Antes / Ahora", title: shortenIdea(afterTxt, 44),
      teaches_visually: "Contraste directo entre la situación anterior y lo que cambia ahora.",
      voice_text: v2, subtitle: v2, trigger_word: firstTrigger(v2), focus_id: "a1", zoom_target: "",
      callout: "", logo: primaryLogo,
      elements: [
        { id: "b1", label: beforeTxt, value: "ANTES", num: null, detail: stripEllipsisClean(compare?.before_note || beats[0] || "").slice(0, 160), group: "left", date: "", x: 50, y: 30, highlight: false },
        { id: "a1", label: afterTxt, value: "AHORA", num: null, detail: stripEllipsisClean(compare?.after_note || beats[1] || takeawayClean).slice(0, 160), group: "right", date: "", x: 50, y: 72, highlight: true, logo: primaryLogo },
      ],
      links: [],
    });
  }

  // SCENE 3 (Closing): Verified real image (`escena-imagen`) ONLY if `image_status === "ready"`, else clean `cierre`!
  const v3 = pickVoice(2, takeawayClean || beats[beats.length - 1] || article.headline);
  const closeLabel = shortenIdea(takeawayClean || beats[beats.length - 1] || article.headline, 92);
  if (hasReadyImage) {
    scenes.push({
      id: "sc3", role: "closing", duration: 4.8, diagram_type: "escena-imagen", is_qualitative: true,
      badge: article.category_label || "Idea clave", title: shortenIdea(takeawayClean || article.headline, 44),
      teaches_visually: "Imagen verificada de la pieza junto al dato clave final.",
      voice_text: v3, subtitle: v3, trigger_word: firstTrigger(v3), focus_id: "img1", zoom_target: "",
      callout: shortenIdea(takeawayClean || article.headline, 66),
      image_url: `/api/image/${article.id}`,
      logos: logos.map((k) => ({ key: k, cue_word: "" })),
      elements: [{ id: "img1", label: closeLabel, value: "QUÉDATE CON ESTO", num: null, detail: `${takeawayClean} (${article.source_name || ""})`.slice(0, 160), group: "right", date: "", x: 50, y: 50, highlight: true, logo: primaryLogo }],
      links: [],
    });
  } else {
    scenes.push({
      id: "sc3", role: "closing", duration: 4.8, diagram_type: "cierre", is_qualitative: true,
      badge: "Idea clave", title: shortenIdea(takeawayClean || article.headline, 44),
      teaches_visually: "Cierre directo sin recuadros ni imágenes vacías.",
      voice_text: v3, subtitle: v3, trigger_word: firstTrigger(v3), focus_id: "k1", zoom_target: "",
      callout: shortenIdea(takeawayClean || article.headline, 66), logo: primaryLogo,
      elements: [
        { id: "k1", label: closeLabel, value: "QUÉDATE CON ESTO", num: null, detail: `${takeawayClean} (${article.source_name || ""})`.slice(0, 160), group: "right", date: "", x: 50, y: 50, highlight: true, logo: primaryLogo },
        ...(secondaryLogo ? [{ id: "k2", label: secondaryLogo.toUpperCase(), value: "", num: null, detail: "", group: "right", date: "", x: 50, y: 50, highlight: false, logo: secondaryLogo }] : []),
      ],
      links: [],
    });
  }

  const hookBanner = (realNum ? `${realNum.value} · ${shortenIdea(article.headline, 24)}` : shortenIdea(article.headline, 34)).toUpperCase();
  const explainer = {
    version: 3,
    revision: 13,
    format: "diagram-2d",
    style: "tekia-short",
    hook_banner: hookBanner.slice(0, 42),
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
    flashcards.push({ id: "fc1", tag: "Qué pasó", front: `¿Qué explica principalmente «${shortenIdea(article.headline, 62)}»?`, back: beats[0] });
  }
  if (beats[1]) {
    flashcards.push({ id: "fc2", tag: "Por qué importa", front: "¿Qué dato clave sostiene esta noticia?", back: beats[1] });
  }
  if (takeawayClean) {
    flashcards.push({ id: "fc3", tag: "Idea clave", front: "¿Cuál es la conclusión práctica que conviene recordar?", back: takeawayClean });
  }
  const steps = scenes.map((sc, idx) => ({
    scene_id: sc.id,
    title: sc.title || shortenIdea(sc.voice_text || article.headline, 44) || `Clave ${idx + 1}`,
    body: sc.voice_text,
    diagram_type: sc.diagram_type,
    is_qualitative: sc.is_qualitative,
    elements: sc.elements,
    links: sc.links,
  }));

  return {
    explainer,
    study: { version: 1, level, summary_sentences: summarySentences, simple_summary: simpleSummary, steps, flashcards },
  };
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

// ---------------------------------------------------------------------------
// 3 niveles reales de explicación: `superficial` | `normal` | `tecnico`
// ---------------------------------------------------------------------------

function simplifySentenceForSuperficial(raw) {
  let s = stripEllipsisClean(String(raw || ""))
    .replace(/\([^)]{18,}\)/g, "")
    .replace(/\b(SGLang-TorchTPU|XLA|KV-cache|FlashAttention|self-attention|throughput|prefill|decode)\b/gi, (m) => {
      const low = m.toLowerCase();
      if (low === "prefill") return "lectura inicial";
      if (low === "decode") return "escritura de la respuesta";
      if (low === "throughput") return "velocidad total";
      if (low === "kv-cache") return "memoria rápida";
      if (low === "flashattention") return "atención rápida";
      if (low === "self-attention") return "atención interna";
      if (low === "xla") return "optimización interna";
      return "software optimizado";
    })
    .replace(/\s+/g, " ")
    .trim();
  s = trimAtSentenceBoundary(s, 22, 26);
  return s;
}

function buildLevelVariantDeterministic(article, rawLevel) {
  const level = normalizeExplanationLevel(rawLevel);
  if (!article) return null;

  const baseDual =
    article.explainer?.scenes?.length >= 3 && article.study
      ? { explainer: article.explainer, study: article.study }
      : buildDeterministicDualMode(article, "normal");
  if (!baseDual) return null;
  if (level === "normal") {
    return {
      explainer: { ...baseDual.explainer, level: "normal" },
      study: { ...baseDual.study, level: "normal" },
    };
  }

  const beats = Array.isArray(article.summary_beats) ? article.summary_beats.filter(Boolean) : [];
  const baseScenes = Array.isArray(baseDual.explainer?.scenes) ? baseDual.explainer.scenes : [];
  const takeawayClean = stripEllipsisClean(
    String(article.takeaway || "").replace(/^\s*qu[eé]date\s+con\s+esto\s*:\s*/i, "")
  );
  const logos = detectArticleLogos(article);
  const primaryLogo = logos[0] || "";
  const sourceName = String(article.source_name || "la fuente original").trim();
  const publishedAt = String(article.published_at || "").slice(0, 10);
  const isPolitics = article.category === "politica" && article.politics;
  const allFactText = [article.headline || "", ...beats, takeawayClean].join(" ");
  const realNum = extractVerifiedNumber(allFactText);
  const verifiedDates = extractVerifiedDates(allFactText);
  const concepts = extractConceptNodes(article, primaryLogo);
  const firstTrig = (txt) =>
    (String(txt || "").split(/\s+/).find((w) => w.replace(/[^a-záéíóúüñ0-9]/gi, "").length >= 4) || "clave").replace(
      /[^a-záéíóúüñ0-9]/gi,
      ""
    );

  if (level === "superficial") {
    const simpleBase = Array.isArray(baseDual.study?.simple_summary) && baseDual.study.simple_summary.length >= 2
      ? baseDual.study.simple_summary.map((s) => simplifySentenceForSuperficial(s)).filter(Boolean)
      : [];

    const s1Raw = String(simpleBase[0] || beats[0] || article.headline).replace(/^(?:En\s+pocas\s+palabras|En\s+sencillo|En\s+resumen)\s*:\s*/i, "");
    const s1Text = simplifySentenceForSuperficial(`En sencillo: ${s1Raw}`);
    const s2Source = isPolitics
      ? `Hay dos lecturas distintas según el medio: ${article.politics.perspectives?.[0]?.side_label || "izquierda"} y ${article.politics.perspectives?.[1]?.side_label || "derecha"} ponen el foco en aspectos diferentes.`
      : simpleBase[1] || beats[1] || beats[0] || takeawayClean || article.headline;
    const s2Text = simplifySentenceForSuperficial(`Por qué importa: ${s2Source}`);
    const s3Text = simplifySentenceForSuperficial(
      `Lo esencial: ${takeawayClean || simpleBase[simpleBase.length - 1] || beats[beats.length - 1] || article.headline}`
    );

    const baseSc1 = baseScenes[0] || {};
    const scenes = [
      {
        id: "sc1",
        role: "hook",
        duration: 3.4,
        diagram_type: realNum ? "dato-clave" : "red",
        is_qualitative: !realNum,
        badge: "En 10 segundos",
        title: shortenIdea(article.headline, 38),
        teaches_visually: "Idea principal sin tecnicismos.",
        voice_text: s1Text,
        subtitle: s1Text,
        trigger_word: firstTrig(s1Text),
        focus_id: "sup1",
        zoom_target: "",
        callout: `Idea clave · ${article.category_label || "Swipe"}`,
        logo: primaryLogo || baseSc1.logo || "",
        image_url: "",
        elements: [
          {
            id: "sup1",
            label: shortenIdea(article.headline, 44),
            value: realNum ? realNum.value : "En sencillo",
            num: realNum ? realNum.num : null,
            detail: s1Text.slice(0, 140),
            group: "left",
            date: publishedAt,
            x: 50,
            y: 48,
            highlight: true,
            logo: primaryLogo,
            cue_word: firstTrig(s1Text),
          },
        ],
        links: [],
      },
      {
        id: "sc2",
        role: "compare",
        duration: 3.4,
        diagram_type: "antes-despues-visual",
        is_qualitative: true,
        badge: "Qué cambia",
        title: isPolitics ? "Dos puntos de vista" : "Por qué te importa",
        teaches_visually: "Contraste sencillo sin jerga.",
        voice_text: s2Text,
        subtitle: s2Text,
        trigger_word: firstTrig(s2Text),
        focus_id: "sup2b",
        zoom_target: "",
        callout: isPolitics ? "Cobertura contrastada" : sourceName,
        logo: primaryLogo,
        image_url: "",
        elements: [
          {
            id: "sup2a",
            label: shortenIdea(isPolitics ? (article.politics.perspectives?.[0]?.framing || "Enfoque izquierda") : (beats[0] || article.headline), 46),
            value: isPolitics ? "Enfoque 1" : "Antes",
            num: null,
            detail: s1Text.slice(0, 140),
            group: "left",
            date: "",
            x: 50,
            y: 30,
            highlight: false,
            logo: "",
            cue_word: firstTrig(s1Text),
          },
          {
            id: "sup2b",
            label: shortenIdea(isPolitics ? (article.politics.perspectives?.[1]?.framing || "Enfoque derecha") : (beats[1] || takeawayClean || article.headline), 46),
            value: isPolitics ? "Enfoque 2" : "Ahora",
            num: null,
            detail: s2Text.slice(0, 140),
            group: "right",
            date: "",
            x: 50,
            y: 72,
            highlight: true,
            logo: primaryLogo,
            cue_word: firstTrig(s2Text),
          },
        ],
        links: [],
      },
      {
        id: "sc3",
        role: "closing",
        duration: 3.4,
        diagram_type: "cierre",
        is_qualitative: true,
        badge: "Lo esencial",
        title: "Quédate con una idea",
        teaches_visually: "Resumen de una sola idea fácil de recordar.",
        voice_text: s3Text,
        subtitle: s3Text,
        trigger_word: firstTrig(s3Text),
        focus_id: "sup3",
        zoom_target: "",
        callout: `Fuente: ${sourceName}`,
        logo: primaryLogo,
        image_url: "",
        elements: [
          {
            id: "sup3",
            label: shortenIdea(takeawayClean || article.headline, 64),
            value: "IDEA CLAVE",
            num: null,
            detail: s3Text.slice(0, 140),
            group: "right",
            date: publishedAt,
            x: 50,
            y: 50,
            highlight: true,
            logo: primaryLogo,
            cue_word: firstTrig(s3Text),
          },
        ],
        links: [],
      },
    ];

    const summarySentences = [s1Text, s2Text, s3Text].filter(Boolean).slice(0, 3);
    const flashcards = [
      {
        id: "fc1",
        tag: "Idea clave",
        front: `En una frase sencilla, ¿de qué trata «${shortenIdea(article.headline, 54)}»?`,
        back: s1Text.replace(/^En sencillo:\s*/i, ""),
      },
      {
        id: "fc2",
        tag: "En la práctica",
        front: "¿Por qué importa esta noticia en el día a día?",
        back: s2Text.replace(/^Por qué importa:\s*/i, ""),
      },
      {
        id: "fc3",
        tag: "Resumen rápido",
        front: "¿Cuál es la única idea que merece la pena recordar?",
        back: s3Text.replace(/^Lo esencial:\s*/i, ""),
      },
    ];
    const steps = scenes.map((sc) => ({
      scene_id: sc.id,
      title: sc.title,
      body: sc.voice_text,
      diagram_type: sc.diagram_type,
      is_qualitative: sc.is_qualitative,
      elements: sc.elements,
      links: sc.links,
    }));

    return {
      explainer: {
        version: 3,
        revision: 14,
        format: "diagram-2d",
        style: "tekia-short",
        hook_banner: `EN SENCILLO · ${shortenIdea(article.headline, 24)}`.toUpperCase().slice(0, 42),
        level: "superficial",
        total_duration: 10.2,
        hook_question: s1Text,
        scenes,
      },
      study: {
        version: 1,
        level: "superficial",
        summary_sentences: summarySentences,
        simple_summary: summarySentences.slice(0, 2),
        steps,
        flashcards,
      },
    };
  }

  // NIVEL TÉCNICO: mecanismo paso a paso, conceptos explicados, cifras exactas presentes en la fuente, comparativa y límites claros
  const exactMetricNote = realNum
    ? `La fuente registra la cifra verificable de ${realNum.value}`
    : verifiedDates.length
      ? `La referencia documentada sitúa el marco temporal en ${verifiedDates.join(" y ")}`
      : `Los hechos verificados proceden directamente de ${sourceName}`;

  const t1Text = trimAtSentenceBoundary(
    sanitizeSpeechText(
      `Análisis técnico de ${sourceName} (${publishedAt || "fecha original"}): ${beats[0] || article.headline} ${exactMetricNote}.`
    ),
    42,
    46
  );
  const t2Text = trimAtSentenceBoundary(
    sanitizeSpeechText(
      isPolitics
        ? `Mecanismo institucional y atribución: ${beats[1] || beats[0] || article.headline} La cobertura se reparte en ${article.politics.bias_distribution?.left ?? 35} % izquierda, ${article.politics.bias_distribution?.center ?? 30} % centro y ${article.politics.bias_distribution?.right ?? 35} % derecha.`
        : `Mecanismo paso a paso: ${beats[1] || beats[0] || article.headline} Los conceptos clave (${concepts.slice(0, 3).map((c) => c.label).join(", ")}) actúan de forma encadenada según lo publicado.`
    ),
    42,
    46
  );
  const t3Text = trimAtSentenceBoundary(
    sanitizeSpeechText(
      isPolitics
        ? `Comparativa de marcos editoriales: ${article.politics.perspectives?.[0]?.outlet || "centro-izquierda"} señala «${shortenIdea(article.politics.perspectives?.[0]?.framing || "", 90)}», frente a ${article.politics.perspectives?.[1]?.outlet || "centro-derecha"}, que destaca «${shortenIdea(article.politics.perspectives?.[1]?.framing || "", 90)}».`
        : `Comparación con lo conocido: ${beats[2] || takeawayClean || beats[1] || article.headline} Frente al enfoque anterior, el cambio concreto documentado se apoya solo en las evidencias citadas por ${sourceName}.`
    ),
    42,
    46
  );
  const t4Text = trimAtSentenceBoundary(
    sanitizeSpeechText(
      isPolitics
        ? `Verificación y límites (${article.politics.fact_check?.status || "En contexto"}): ${article.politics.fact_check?.summary || takeawayClean} Contraste trazable en ${article.politics.fact_check?.source_name || "Ground News"}.`
        : `Límites y alcance verificable: ${beats[3] || takeawayClean || article.headline} Conviene interpretar estos resultados dentro del alcance y condiciones exactas recogidas por ${sourceName}, sin extrapolar cifras no publicadas.`
    ),
    42,
    46
  );

  const techScenes = [
    {
      id: "sc1",
      role: "hook",
      duration: 4.5,
      diagram_type: realNum ? (realNum.kind === "speed" ? "medidor" : realNum.kind === "percent" ? "rejilla-puntos" : "dato-clave") : "dato-clave",
      is_qualitative: !realNum,
      badge: "Análisis técnico",
      title: shortenIdea(`Cifras y fuente: ${article.headline}`, 44),
      teaches_visually: "Sitúa el hecho verificado, la fecha original y los datos exactos de la fuente.",
      voice_text: t1Text,
      subtitle: t1Text,
      trigger_word: firstTrig(t1Text),
      focus_id: "tec1",
      zoom_target: "",
      callout: `${sourceName} · ${publishedAt}`,
      logo: primaryLogo,
      image_url: "",
      elements: [
        {
          id: "tec1",
          label: shortenIdea(article.headline, 48),
          value: realNum ? realNum.value : publishedAt || "Fuente primaria",
          num: realNum ? realNum.num : null,
          max_num: realNum && realNum.kind === "speed" ? Math.max(realNum.num * 1.15, 5) : undefined,
          detail: t1Text.slice(0, 160),
          group: "left",
          date: publishedAt,
          x: 50,
          y: 46,
          highlight: true,
          logo: primaryLogo,
          cue_word: firstTrig(t1Text),
        },
      ],
      links: [],
    },
    {
      id: "sc2",
      role: "build",
      duration: 4.5,
      diagram_type: "red",
      is_qualitative: true,
      badge: "Mecanismo por capas",
      title: "Cómo funciona paso a paso",
      teaches_visually: "Descompone los componentes y términos técnicos del proceso en una red causal.",
      voice_text: t2Text,
      subtitle: t2Text,
      trigger_word: firstTrig(t2Text),
      focus_id: concepts[1]?.id || concepts[0]?.id || "n1",
      zoom_target: "",
      callout: "Componentes verificados",
      logo: primaryLogo,
      image_url: "",
      elements: concepts,
      links: concepts.slice(1).map((c) => ({ from: concepts[0].id, to: c.id, label: "" })),
    },
    {
      id: "sc3",
      role: "compare",
      duration: 4.5,
      diagram_type: "antes-despues-visual",
      is_qualitative: true,
      badge: "Comparativa técnica",
      title: isPolitics ? "Marcos y sesgos atribuidos" : "Frente a lo conocido",
      teaches_visually: "Contrasta el estado previo con el avance o marcos documentados en la fuente.",
      voice_text: t3Text,
      subtitle: t3Text,
      trigger_word: firstTrig(t3Text),
      focus_id: "tec3b",
      zoom_target: "",
      callout: isPolitics ? "Ground News · Contraste" : "Línea base vs cambio",
      logo: primaryLogo,
      image_url: "",
      elements: [
        {
          id: "tec3a",
          label: shortenIdea(isPolitics ? (article.politics.perspectives?.[0]?.framing || "Enfoque izquierda") : (beats[0] || "Estado previo"), 52),
          value: isPolitics ? "Izquierda" : "BASE PREVIA",
          num: null,
          detail: stripEllipsisClean(isPolitics ? (article.politics.perspectives?.[0]?.framing || "") : (beats[0] || "")).slice(0, 160),
          group: "left",
          date: "",
          x: 50,
          y: 30,
          highlight: false,
          logo: "",
          cue_word: firstTrig(t3Text),
        },
        {
          id: "tec3b",
          label: shortenIdea(isPolitics ? (article.politics.perspectives?.[1]?.framing || "Enfoque derecha") : (beats[2] || beats[1] || takeawayClean), 52),
          value: isPolitics ? "Derecha" : "NUEVO ENFOQUE",
          num: null,
          detail: stripEllipsisClean(isPolitics ? (article.politics.perspectives?.[1]?.framing || "") : (beats[2] || beats[1] || takeawayClean)).slice(0, 160),
          group: "right",
          date: publishedAt,
          x: 50,
          y: 72,
          highlight: true,
          logo: primaryLogo,
          cue_word: firstTrig(t3Text),
        },
      ],
      links: [],
    },
    {
      id: "sc4",
      role: "closing",
      duration: 4.5,
      diagram_type: "cierre",
      is_qualitative: true,
      badge: "Límites y matices",
      title: "Alcance y verificación",
      teaches_visually: "Explicita límites, fase de evidencia y trazabilidad a la fuente original.",
      voice_text: t4Text,
      subtitle: t4Text,
      trigger_word: firstTrig(t4Text),
      focus_id: "tec4",
      zoom_target: "",
      callout: `Trazabilidad: ${sourceName}`,
      logo: primaryLogo,
      image_url: "",
      elements: [
        {
          id: "tec4",
          label: shortenIdea(t4Text.replace(/^Límites y alcance verificable:\s*/i, ""), 78),
          value: "LÍMITES",
          num: null,
          detail: t4Text.slice(0, 160),
          group: "right",
          date: publishedAt,
          x: 50,
          y: 50,
          highlight: true,
          logo: primaryLogo,
          cue_word: firstTrig(t4Text),
        },
      ],
      links: [],
    },
  ];

  const techSummary = [t1Text, t2Text, t3Text, t4Text].filter(Boolean);
  const techFlashcards = [
    {
      id: "fc1",
      tag: "Mecanismo",
      front: `¿Cuál es el mecanismo técnico central descrito por ${sourceName} en «${shortenIdea(article.headline, 48)}»?`,
      back: t2Text.replace(/^Mecanismo (?:paso a paso|institucional y atribución):\s*/i, ""),
    },
    {
      id: "fc2",
      tag: "Datos exactos",
      front: "¿Qué cifras, fechas o hechos verificables respaldan esta pieza?",
      back: t1Text.replace(/^Análisis técnico de [^:]+:\s*/i, ""),
    },
    {
      id: "fc3",
      tag: "Comparativa",
      front: isPolitics
        ? "¿Cómo contrastan los distintos enfoques editoriales sobre este tema?"
        : "¿Qué cambia exactamente frente al enfoque o conocimiento previo?",
      back: t3Text.replace(/^Compar(?:ación con lo conocido|ativa de marcos editoriales):\s*/i, ""),
    },
    {
      id: "fc4",
      tag: "Límites y matices",
      front: "¿Qué límites, condiciones o matices de verificación impone la fuente?",
      back: t4Text.replace(/^(?:Límites y alcance verificable|Verificación y límites [^:]*):\s*/i, ""),
    },
  ];
  const techSteps = techScenes.map((sc) => ({
    scene_id: sc.id,
    title: sc.title,
    body: sc.voice_text,
    diagram_type: sc.diagram_type,
    is_qualitative: sc.is_qualitative,
    elements: sc.elements,
    links: sc.links,
  }));

  return {
    explainer: {
      version: 3,
      revision: 14,
      format: "diagram-2d",
      style: "tekia-short",
      hook_banner: `TÉCNICO · ${shortenIdea(article.headline, 26)}`.toUpperCase().slice(0, 42),
      level: "tecnico",
      total_duration: 18.0,
      hook_question: t1Text,
      scenes: techScenes,
    },
    study: {
      version: 1,
      level: "tecnico",
      summary_sentences: techSummary,
      simple_summary: [t1Text, t4Text],
      steps: techSteps,
      flashcards: techFlashcards,
    },
  };
}

function buildLevelVariantPrompt(article, level) {
  const normLevel = normalizeExplanationLevel(level);
  const normalBeats = (article.summary_beats || []).join(" | ");
  const normalScript = article.explainer ? buildCanonicalScript(article.explainer).fullText : "";
  const politicsHint =
    article.category === "politica" && article.politics
      ? `\nCONTEXTO POLÍTICA (MANTÉN ESTRICTA NEUTRALIDAD): Enfoque izquierda: ${article.politics.perspectives?.[0]?.framing || ""}. Enfoque derecha: ${article.politics.perspectives?.[1]?.framing || ""}. Fact-check: ${article.politics.fact_check?.summary || ""}.\n`
      : "";

  if (normLevel === "superficial") {
    return (
      "Eres editor divulgativo de Swipe en español de España (es-ES). Reescribe esta misma noticia en NIVEL SUPERFICIAL.\n" +
      "REGLAS ESTRICTAS NIVEL SUPERFICIAL:\n" +
      "1. Idea principal en lenguaje totalmente llano y directo, CERO jerga técnica sin explicar, pocos datos (solo lo imprescindible).\n" +
      "2. EXACTAMENTE 3 escenas cortas y directas (`sc1`, `sc2`, `sc3`, 12–22 palabras cada voice_text), claramente más breves y distintas del guion normal.\n" +
      "3. `summary_sentences`: 2 o 3 frases llanas y cortas.\n" +
      "4. `flashcards`: EXACTAMENTE 3 flashcards sencillas de idea clave (preguntas fáciles y respuestas de 1 frase).\n" +
      "5. 100 % fiel a los hechos de la noticia; JAMÁS inventes datos, cifras ni nombres nuevos.\n" +
      politicsHint +
      `\nNOTICIA EXACTA (${article.published_at} · ${article.source_name}):\n` +
      `Titular: ${article.headline}\nPuntos: ${normalBeats}\nTakeaway: ${article.takeaway}\nGuion nivel normal (NO lo copies literal, hazlo mucho más sencillo): ${normalScript.slice(0, 650)}\n\n` +
      'Devuelve EXCLUSIVAMENTE JSON válido: {"hook_banner":"EN SENCILLO · ...","explainer_scenes":[{"id":"sc1","role":"hook","duration":3.4,"diagram_type":"dato-clave","is_qualitative":true,"badge":"En 10 segundos","title":"Idea clara","teaches_visually":"...","voice_text":"...","trigger_word":"...","focus_id":"e1","callout":"...","logo":"","elements":[{"id":"e1","label":"...","value":"...","num":null,"detail":"...","group":"left","date":""}],"links":[]}],"summary_sentences":["...","..."],"simple_summary":["...","..."],"flashcards":[{"id":"fc1","tag":"Idea clave","front":"...","back":"..."}]}'
    );
  }

  return (
    "Eres editor científico-técnico de Swipe en español de España (es-ES). Reescribe esta misma noticia en NIVEL TÉCNICO.\n" +
    "REGLAS ESTRICTAS NIVEL TÉCNICO:\n" +
    "1. Explica el mecanismo paso a paso y por capas, aclarando cada término técnico con precisión y rigor.\n" +
    "2. Incluye las cifras, fechas y entidades exactas presentes en la fuente (JAMÁS inventes cifras, porcentajes ni muestras fuera de la fuente).\n" +
    "3. Incluye comparación explícita con lo conocido y límites/matices claros (fase preliminar, alcance, condiciones o verificación).\n" +
    "4. EXACTAMENTE 4 escenas técnicas (`sc1`..`sc4`, 24–40 palabras cada voice_text), claramente más profundas y distintas del guion normal.\n" +
    "5. `summary_sentences`: 4 o 5 frases rigurosas y claras.\n" +
    "6. `flashcards`: EXACTAMENTE 4 flashcards técnicas (Mecanismo, Datos exactos, Comparativa, Límites y matices).\n" +
    politicsHint +
    `\nNOTICIA EXACTA (${article.published_at} · ${article.source_name}):\n` +
    `Titular: ${article.headline}\nPuntos: ${normalBeats}\nTakeaway: ${article.takeaway}\nGuion nivel normal (profundiza con mecanismo, comparativa y límites): ${normalScript.slice(0, 650)}\n\n` +
    'Devuelve EXCLUSIVAMENTE JSON válido: {"hook_banner":"TÉCNICO · ...","explainer_scenes":[{"id":"sc1","role":"hook","duration":4.5,"diagram_type":"dato-clave","is_qualitative":false,"badge":"Análisis técnico","title":"Mecanismo y cifras","teaches_visually":"...","voice_text":"...","trigger_word":"...","focus_id":"e1","callout":"...","logo":"","elements":[{"id":"e1","label":"...","value":"...","num":null,"detail":"...","group":"left","date":""}],"links":[]}],"summary_sentences":["...","...","...","..."],"simple_summary":["...","..."],"flashcards":[{"id":"fc1","tag":"Mecanismo","front":"...","back":"..."}]}'
  );
}

async function generateLevelVariantWithAi(article, level, env, apiKeyOverride = "") {
  const normLevel = normalizeExplanationLevel(level);
  if (normLevel === "normal" || !article) return null;
  const apiKey = apiKeyOverride || env?.GEMINI_API_KEY || "";
  if (!apiKey) return null;

  const prompt = buildLevelVariantPrompt(article, normLevel);
  const normalHash = article.explainer ? buildCanonicalScript(article.explainer).scriptHash : "";
  const models = [env?.GEMINI_MODEL, ...GEMINI_FALLBACK_MODELS].filter(
    (m, i, arr) => m && arr.indexOf(m) === i
  );

  for (const model of models) {
    try {
      const res = await fetch(`${GEMINI_API_BASE}/${encodeURIComponent(model)}:generateContent`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json; charset=utf-8",
          "x-goog-api-key": apiKey,
        },
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: { temperature: 0.35, responseMimeType: "application/json" },
        }),
        signal: AbortSignal.timeout(18_000),
      });
      if (!res.ok) {
        if (res.status === 401 || res.status === 403 || res.status === 429) break;
        continue;
      }
      const body = await res.json();
      const text = (body?.candidates?.[0]?.content?.parts || []).map((p) => p.text || "").join("");
      const parsed = extractJsonObjectFromText(text);
      const validated = parsed ? validateDualModeWorker(parsed, article, normLevel) : null;
      if (!validated) continue;

      // Enforce exact structural expectations per level
      if (normLevel === "superficial") {
        validated.explainer.scenes = validated.explainer.scenes.slice(0, 3);
        validated.study.steps = validated.study.steps.slice(0, 3);
        validated.study.summary_sentences = validated.study.summary_sentences.slice(0, 3);
        validated.study.flashcards = validated.study.flashcards.slice(0, 3);
        if (validated.explainer.scenes.length < 3 || validated.study.flashcards.length < 3) continue;
      } else if (normLevel === "tecnico") {
        if (validated.explainer.scenes.length < 4 || validated.study.flashcards.length < 4) continue;
        validated.explainer.scenes = validated.explainer.scenes.slice(0, 4);
        validated.study.steps = validated.study.steps.slice(0, 4);
        validated.study.flashcards = validated.study.flashcards.slice(0, 4);
      }

      const canon = buildCanonicalScript(validated.explainer);
      if (!canon.words.length || (normalHash && canon.scriptHash === normalHash)) {
        continue;
      }
      validated.explainer.scenes = canon.scenes;
      validated.explainer.level = normLevel;
      validated.study.level = normLevel;
      return {
        explainer: validated.explainer,
        study: validated.study,
        script_hash: canon.scriptHash,
        source: "gemini",
      };
    } catch {
      // Try next model or fall back deterministically
    }
  }
  return null;
}

async function getOrCreateArticleLevelVariant(
  article,
  rawLevel,
  env,
  { allowAi = true, persist = true, apiKeyOverride = "" } = {}
) {
  const level = normalizeExplanationLevel(rawLevel);
  if (!article) return null;

  if (level === "normal") {
    const baseDual =
      article.explainer?.scenes?.length >= 3 && article.study
        ? { explainer: article.explainer, study: article.study }
        : buildDeterministicDualMode(article, "normal");
    if (!baseDual) return null;
    const canon = buildCanonicalScript(baseDual.explainer, article.story);
    const normExp = canon.scenes.length > 0 ? { ...baseDual.explainer, level: "normal", scenes: canon.scenes } : { ...baseDual.explainer, level: "normal" };
    return {
      level: "normal",
      explainer: normExp,
      study: { ...baseDual.study, level: "normal" },
      script_hash: canon.scriptHash,
      source: "base",
    };
  }

  // 1) Check saved variant in D1 (`article_level_variants`)
  if (env?.DB) {
    try {
      const row = await env.DB.prepare(
        "SELECT explainer_data, study_data, script_hash FROM article_level_variants WHERE article_id = ? AND level = ? LIMIT 1"
      )
        .bind(article.id, level)
        .first();
      if (row?.explainer_data && row?.study_data) {
        const exp = safeJsonParse(row.explainer_data, null);
        const stu = safeJsonParse(row.study_data, null);
        if (exp?.scenes?.length >= 3 && stu) {
          const canon = buildCanonicalScript(exp);
          return {
            level,
            explainer: { ...exp, level, scenes: canon.scenes.length > 0 ? canon.scenes : exp.scenes },
            study: { ...stu, level },
            script_hash: row.script_hash || canon.scriptHash,
            source: "d1",
          };
        }
      }
    } catch {
      // Fall through to generation
    }
  }

  // 2) Generate via Gemini if allowed, else faithful deterministic transformation
  let generated = allowAi ? await generateLevelVariantWithAi(article, level, env, apiKeyOverride) : null;
  if (!generated) {
    const det = buildLevelVariantDeterministic(article, level);
    if (!det) return null;
    const canon = buildCanonicalScript(det.explainer);
    generated = {
      explainer: { ...det.explainer, level, scenes: canon.scenes.length > 0 ? canon.scenes : det.explainer.scenes },
      study: { ...det.study, level },
      script_hash: canon.scriptHash,
      source: "deterministic",
    };
  }

  // 3) Persist in D1 `article_level_variants`
  if (persist && env?.DB) {
    try {
      await env.DB.prepare(
        `INSERT OR REPLACE INTO article_level_variants
          (article_id, level, explainer_data, study_data, script_hash, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
        .bind(
          article.id,
          level,
          JSON.stringify(generated.explainer),
          JSON.stringify(generated.study),
          generated.script_hash,
          new Date().toISOString()
        )
        .run();
    } catch {
      // Non-fatal
    }
  }

  return {
    level,
    explainer: generated.explainer,
    study: generated.study,
    script_hash: generated.script_hash,
    source: generated.source,
  };
}

async function loadArticleByIdForApi(env, origin, articleId) {
  if (env?.DB) {
    await ensureDbInitialized(env, origin);
    const row = await env.DB.prepare("SELECT * FROM articles WHERE id = ? LIMIT 1").bind(articleId).first();
    if (row) return normalizeArticleRecord(row);
  }
  const curatedHit = [...CURATED_POLITICS_ARTICLES, ...CURATED_DAILY_COVERAGE_ARTICLES].find((a) => a.id === articleId);
  if (curatedHit) return normalizeArticleRecord(curatedHit);
  if (env?.ASSETS) {
    const loaded = await loadArchiveFromAssets(env, origin);
    const hit = (loaded.items || []).find((it) => it.id === articleId);
    if (hit) return hit;
  }
  return null;
}

async function handleGetArticleLevel(request, env, rawArticleId) {
  const articleId = decodeURIComponent(String(rawArticleId || "")).trim();
  if (!articleId || articleId.length > 120 || !/^[a-zA-Z0-9._-]+$/.test(articleId)) {
    return jsonResponse({ ok: false, error: "invalid_article_id" }, 400);
  }

  const url = new URL(request.url);
  const level = normalizeExplanationLevel(url.searchParams.get("level"));
  const reqVoiceRaw = String(url.searchParams.get("voice") || "").trim();
  const article = await loadArticleByIdForApi(env, url.origin, articleId);
  if (!article) {
    return jsonResponse({ ok: false, error: "not_found" }, 404);
  }

  const authUser = env.DB ? await requireAuth(request, env.DB, url).catch(() => null) : null;
  const effKey = env.DB ? await resolveEffectiveGeminiKey(request, env.DB, env, authUser) : { apiKey: env.GEMINI_API_KEY || "" };
  const variant = await getOrCreateArticleLevelVariant(article, level, env, {
    allowAi: Boolean(effKey.apiKey),
    persist: Boolean(env.DB),
    apiKeyOverride: effKey.apiKey || "",
  });
  if (!variant) {
    return jsonResponse({ ok: false, error: "level_unavailable" }, 500);
  }

  const targetVoice = VOICE_CATALOG_MAP[reqVoiceRaw]?.id || article.voice_name || SHOWCASE_VOICE_PINS[article.id] || "Kore";
  const levelAudioVersion = buildAudioVersionForLevel(AUDIO_VERSION_CURRENT, level);
  let audioSync = null;
  if (env?.DB && variant.script_hash) {
    try {
      audioSync = await readVoiceAudioAlignment(env.DB, article.id, targetVoice, levelAudioVersion, variant.script_hash);
      if (!audioSync && level === "normal") {
        audioSync = await readAudioAlignment(env.DB, article.id, variant.script_hash, targetVoice);
      }
    } catch {
      audioSync = null;
    }
  }

  return jsonResponse({
    ok: true,
    id: article.id,
    article_id: article.id,
    kind: article.kind,
    category: article.category,
    category_label: article.category_label,
    level,
    variant_source: variant.source,
    headline: article.headline,
    summary_beats: article.summary_beats || [],
    takeaway: article.takeaway || "",
    tags: article.tags || [],
    published_at: article.published_at,
    ingested_at: article.ingested_at,
    is_breakthrough: Boolean(article.is_breakthrough),
    importance_score: article.importance_score,
    importance_tier: article.importance_tier,
    importance_reason: article.importance_reason,
    source_name: article.source_name,
    source_url: article.source_url,
    image_url: article.image_url,
    image: article.image || null,
    politics_type: article.politics_type || null,
    politics: article.politics || null,
    voice_name: targetVoice,
    audio_version: levelAudioVersion,
    explainer: variant.explainer,
    study: variant.study,
    audio_sync: audioSync,
  });
}

function buildFullExplainerScript(explainer, story = null) {
  return buildCanonicalScript(explainer, story).fullText;
}


const D1_AUDIO_CHUNK_SIZE = 780_000;
const TEKIA_SHOWCASE_IDS = [
  "github-disena-un-agente-de-datos-que-aprende-ent-a4b0cfc6",
  "ciencia-tardigrados-supervivencia-marte",
  "historia-piedra-rosetta-jeroglificos",
  "britannica-piedra-rosetta-decreto-egipcio",
  "control-agente-de-microduck-en-isaac-sim-y-nvidi-52890464",
  "ia-gemini-helium-antigravity",
  "actualizacion-de-swipe-1-6-4-mejoras-en-la-exper-23f475c5",
  "dunesday-avengers-doomsday-dune-3-taquilla",
  "economia-interes-compuesto-crecimiento-exponencial",
  "lfm3-se-ejecuta-hasta-4-5-veces-mas-rapido-en-la-67626c11",
];

function getWavSampleRate(bytes) {
  if (!bytes || bytes.byteLength < 28) return 0;
  if (bytes[0] !== 0x52 || bytes[1] !== 0x49 || bytes[2] !== 0x46 || bytes[3] !== 0x46) return 0;
  try {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    return view.getUint32(24, true);
  } catch {
    return 0;
  }
}

async function writeD1AudioChunked(db, cacheKey, articleId, shotId, speaker, provider, contentType, bytes, nowIso) {
  if (!db || !bytes || bytes.byteLength === 0) return;
  if (bytes.byteLength <= D1_AUDIO_CHUNK_SIZE) {
    await db.prepare(
      `INSERT OR REPLACE INTO story_audio (
        cache_key, article_id, shot_id, speaker, provider, content_type, data, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    )
      .bind(cacheKey, articleId, shotId, speaker, provider, contentType, bytes, nowIso)
      .run();
    return;
  }
  const stmts = [];
  let partIdx = 0;
  for (let off = 0; off < bytes.byteLength; off += D1_AUDIO_CHUNK_SIZE) {
    const slice = bytes.slice(off, Math.min(bytes.byteLength, off + D1_AUDIO_CHUNK_SIZE));
    const ck = partIdx === 0 ? cacheKey : `${cacheKey}#c${partIdx}`;
    const sid = partIdx === 0 ? shotId : `${shotId}#c${partIdx}`;
    stmts.push(
      db.prepare(
        `INSERT OR REPLACE INTO story_audio (
          cache_key, article_id, shot_id, speaker, provider, content_type, data, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      ).bind(ck, articleId, sid, speaker, provider, contentType, slice, nowIso)
    );
    partIdx += 1;
  }
  for (const stmt of stmts) {
    await stmt.run();
  }
}

async function readD1AudioChunked(db, cacheKey) {
  if (!db || !cacheKey) return null;
  const prefix = `${cacheKey}#c`;
  const rowsRes = await db.prepare(
    `SELECT cache_key, content_type, data, speaker, provider
     FROM story_audio
     WHERE cache_key = ? OR (cache_key >= ? AND cache_key < ?)
     ORDER BY cache_key ASC`
  )
    .bind(cacheKey, prefix, `${prefix}\uffff`)
    .all();
  const rows = (rowsRes.results || []).filter((r) => r && r.data);
  if (rows.length === 0) return null;
  // Sort numerically by chunk index so #c10 never sorts before #c2
  rows.sort((a, b) => {
    const ai = a.cache_key.includes('#c') ? Number.parseInt(a.cache_key.split('#c')[1], 10) || 0 : 0;
    const bi = b.cache_key.includes('#c') ? Number.parseInt(b.cache_key.split('#c')[1], 10) || 0 : 0;
    return ai - bi;
  });
  const first = rows[0];
  if (rows.length === 1) {
    const bytes = first.data instanceof Uint8Array
      ? first.data
      : new Uint8Array(Array.isArray(first.data) ? first.data : first.data);
    return { content_type: first.content_type, data: bytes, speaker: first.speaker, provider: first.provider };
  }
  const parts = rows.map((r) =>
    r.data instanceof Uint8Array ? r.data : new Uint8Array(Array.isArray(r.data) ? r.data : r.data)
  );
  const totalLen = parts.reduce((sum, u) => sum + u.byteLength, 0);
  const merged = new Uint8Array(totalLen);
  let pos = 0;
  for (const part of parts) {
    merged.set(part, pos);
    pos += part.byteLength;
  }
  return { content_type: first.content_type, data: merged, speaker: first.speaker, provider: first.provider };
}

async function precacheFullArticleAudio(env, articleId, explainer, voiceName = "Kore", { forceRegenerate = false, diagErrors = null, level = "normal" } = {}) {
  if (!env.DB || !explainer?.scenes?.length) return { cached: 0, provider: "", error: "" };
  const safeVoice = VOICE_CATALOG_MAP[voiceName]?.id || "Kore";
  const normLevel = normalizeExplanationLevel(level);
  const levelKey = buildAudioVersionForLevel(AUDIO_VERSION_CURRENT, normLevel);
  const cacheKey = `${articleId}:full:${safeVoice}:${levelKey}`;

  if (!forceRegenerate) {
    try {
      const exists = await env.DB.prepare(
        "SELECT 1 AS ok, provider FROM story_audio WHERE cache_key = ? LIMIT 1"
      )
        .bind(cacheKey)
        .first();
      if (exists?.ok) return { cached: 0, provider: exists.provider || "", skipped: true };
    } catch {
      // proceed
    }
  }

  const canonical = buildCanonicalScript(explainer);
  const fullScript = canonical.fullText;
  if (!fullScript) return { cached: 0, provider: "", error: "empty_script" };

  if (canonical.changed && canonical.scenes.length > 0) {
    try {
      const updatedExp = { ...explainer, level: normLevel, scenes: canonical.scenes };
      if (normLevel === "normal") {
        await env.DB.prepare("UPDATE articles SET explainer_data = ?, has_explainer = 1 WHERE id = ?")
          .bind(JSON.stringify(updatedExp), articleId)
          .run();
      } else {
        await env.DB.prepare("UPDATE article_level_variants SET explainer_data = ?, script_hash = ? WHERE article_id = ? AND level = ?")
          .bind(JSON.stringify(updatedExp), canonical.scriptHash, articleId, normLevel)
          .run();
      }
    } catch {
      // Non-fatal
    }
  }

  const localErrs = diagErrors || [];
  // STRICT: Gemini-only natural 24 kHz audio (ZERO robotic Workers AI fallback!)
  const audio = await synthesizeVoiceForScene(
    env,
    fullScript,
    VOICE_CATALOG_MAP[safeVoice]?.style || "clear, fluent, confident Spanish narrator with zero hesitations",
    "cora",
    localErrs,
    safeVoice,
    { forcedProvider: "gemini" }
  );
  if (!audio || audio.provider !== "gemini") {
    try {
      if (normLevel === "normal") {
        await env.DB.prepare("UPDATE articles SET audio_priority_at = ? WHERE id = ?")
          .bind(new Date().toISOString(), articleId)
          .run();
      }
      await env.DB.prepare(
        `INSERT OR REPLACE INTO audio_level_queue (article_id, level, voice_name, priority, created_at)
         VALUES (?, ?, ?, ?, ?)`
      )
        .bind(articleId, normLevel, safeVoice, normLevel === "normal" ? 10 : 5, new Date().toISOString())
        .run();
    } catch {
      // Non-fatal
    }
    return { cached: 0, provider: "", queued: true, error: localErrs.slice(0, 2).join(" | ") || "gemini_quota_exhausted" };
  }

  const nowIso = new Date().toISOString();
  try {
    // Replace ONLY legacy non-v8-es rows (NEVER wipe other levels like v8-es:superficial / v8-es:tecnico!)
    await env.DB.prepare("DELETE FROM story_audio WHERE article_id = ? AND cache_key NOT LIKE ?")
      .bind(articleId, `%:${AUDIO_VERSION_CURRENT}%`)
      .run();
    await env.DB.prepare("DELETE FROM story_audio WHERE cache_key = ? OR (cache_key >= ? AND cache_key < ?)")
      .bind(cacheKey, `${cacheKey}#c`, `${cacheKey}#c\uffff`)
      .run();
    await writeD1AudioChunked(env.DB, cacheKey, articleId, "full", safeVoice, "gemini", audio.contentType, audio.bytes, nowIso);
    try {
      await env.DB.prepare("DELETE FROM audio_level_queue WHERE article_id = ? AND level = ?")
        .bind(articleId, normLevel)
        .run();
    } catch {
      // Non-fatal
    }
    // Extract REAL word-level timestamps directly from the Gemini WAV audio (0 Gemini calls!)
    let synced = false;
    let aligner = "";
    let matchRatio = 0;
    try {
      const alignment = await extractRealWordTimingsFromWav(env, audio.bytes, canonical);
      if (alignment.ok) {
        await saveVoiceAudioAlignment(env.DB, articleId, safeVoice, levelKey, alignment);
        synced = true;
        aligner = alignment.aligner;
        matchRatio = alignment.match_ratio;
      }
    } catch {
      // Audio stays cached; cron/backfill can align later
    }
    return {
      cached: 1,
      provider: "gemini",
      level: normLevel,
      audio_version: levelKey,
      lang: VOICE_LANGUAGE_CODE,
      gemini_voice_id: audio.geminiVoiceId || safeVoice,
      native_es_es: Boolean(audio.nativeEsEs),
      bytes: audio.bytes.byteLength,
      sample_rate: getWavSampleRate(audio.bytes),
      synced,
      aligner,
      match_ratio: matchRatio,
    };
  } catch (err) {
    return { cached: 0, provider: "", error: sanitizeDiagMsg(err?.message || err) };
  }
}

async function precacheInitialExplainerAudio(env, articleId, explainer, maxScenes = 6, voiceName = "Kore") {
  // Always generate 1 atomic continuous audio per full article (saves Gemini free RPD quota & prevents mixed voices!)
  const res = await precacheFullArticleAudio(env, articleId, explainer, voiceName);
  return res.cached ? 1 : 0;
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

const REPUBLICATION_PHRASE_RE = /\b(originally\s+published|first\s+published|re-?published|publicado\s+originalmente|publicado\s+por\s+primera\s+vez|republicad[oa]|reeditad[oa]|actualizado\s+(?:de|desde)\s+20\d{2}|updated\s+from\s+20\d{2}|from\s+the\s+archive|del\s+archivo|re-?run|throwback|best\s+of\s+20\d{2}|lo\s+mejor\s+de\s+20\d{2}|revisiting\s+our\s+20\d{2}|archive\s+edition)\b/i;
const REGULATION_YEAR_RE = /\b(?:ue|eu|reglamento|regulation|directive|directiva|ley|real\s+decreto|iso|ieee|rfc)\s*20\d{2}\s*\/\s*\d+/gi;
const EVERGREEN_CURIOSITY_CUE_RE = /\b(c[oó]mo\s+funciona|por\s+qu[eé]|qu[eé]\s+es|historia\s+de|origen\s+de|gu[ií]a|explicado|explicamos|curiosidad|ciencia\s+de|efecto\s+|paradoja|teorema|misterio|mecanismo|fen[oó]meno|filibusterismo|ley\s+d'?hondt|separaci[oó]n\s+de\s+poderes|constituci[oó]n|mito\s+o\s+realidad|psicolog[ií]a\s+de|cerebro|evoluci[oó]n\s+de|etimolog[ií]a|arqueolog[ií]a|civilizaci[oó]n|inter[eé]s\s+compuesto|sesgo\s+cognitivo|how\s+(?:to|the|do|does|did|our|a|an|[a-z]+\s+(?:works?|shapes?|affects?|forms?|changes?|helps?|creates?|keeps?|makes?|evolved|builds?|drives?))|why\s+(?:do|does|did|we|the|some|our|humans|animals|people|[a-z]+\s+(?:is|are|matters?|happens?|works?))|what\s+is|what\s+makes|history\s+of|origin\s+of|guide\s+to|explained|the\s+science\s+of|deep\s+dive|secret\s+history|fascinating|phenomenon|psychology\s+of|brain\s+science|cognitive|paradox|theorem|mechanism|evolution\s+of|ancient|archaeolog|etymolog|linguistic|philosophy\s+of|behind\s+the|curious|hidden\s+history|mystery\s+of|surprising\s+science|compound\s+interest)\b/i;
const EPHEMERAL_BREAKING_RE = /\b(en\s+directo|minuto\s+a\s+minuto|[uú]ltima\s+hora|breaking\s+news|live\s+updates?|marcador\s+de\s+hoy|resultados?\s+de\s+hoy|jornada\s+\d+|match\s+report)\b/i;
const CURIOSITY_ANTI_CYBER_RE = /\b(hack(?:ed|ing|eo|ers?)?|breach(?:ed)?|brecha(?:\s+de\s+(?:datos|seguridad))?|data\s+leak|fuga\s+de\s+(?:c[oó]digo|datos)|source\s+code\s+(?:leak|stolen|theft|exposed)|robo\s+de\s+c[oó]digo|filtraci[oó]n\s+de\s+(?:c[oó]digo|datos)|zero[- ]?day|ransomware|cve-\d{4}-\d+|vulnerabilit(?:y|ies)|vulnerabilidad(?:es)?|supply\s+chain\s+attack|ciberataque|cyberattack|exploit(?:ed|ation)?|backdoor|spyware|phishing|malware|trojan|botnet|ddos|security\s+(?:flaw|patch|advisory)|fallo\s+de\s+seguridad|parche\s+de\s+seguridad|alerta\s+de\s+seguridad|cibercrimen|cisa|incibe)\b/i;
const CURIOSITY_ANTI_POLITICS_CURRENT_RE = /\b(elecciones|comicios|urnas|encuesta\s+electoral|sondeo\s+electoral|campa[nñ]a\s+electoral|voto\s+por\s+correo|elecciones\s+primarias|primarias\s+(?:electorales|del\s+partido|del\s+psoe|del\s+pp|dem[oó]cratas|republicanas)|refer[eé]ndum|moci[oó]n\s+de\s+censura|investidura|consejo\s+de\s+ministros|rueda\s+de\s+prensa|dimite|dimisi[oó]n|confirma\s+el\s+apoyo|apoyo\s+parlamentario|pacto\s+de\s+gobierno|coalici[oó]n\s+de\s+gobierno|presupuestos\s+prorrogados|guerra\s+comercial|aranceles\s+(?:de|a|contra|impuestos)|sanciones\s+(?:a|contra|de)|alto\s+el\s+fuego|ataque\s+a[eé]reo|bombardeo|declaraciones\s+de|cumbre\s+de\s+la\s+otan|presidential\s+election|general\s+election|midterm\s+election|election\s+results?|poll\s+shows?|polling\s+data|prime\s+minister|white\s+house\s+(?:announces|says)|congress\s+votes?|senate\s+passes?|tariff\s+hike|sanctions\s+against|ceasefire|airstrike|cabinet\s+reshuffle|opposition\s+leader|partido\s+popular|psoe|vox|partido\s+sumar|coalici[oó]n\s+sumar|yolanda\s+d[ií]az|feij[oó]o|abascal|s[aá]nchez|trump|biden|macron|putin|zelenski|zelensky|netanyahu)\b/i;
const CURIOSITY_ANTI_SPORTS_SCORES_RE = /\b(marcador(?:\s+final|\s+de\s+hoy)?|resultado\s+del\s+partido|resultados?\s+de\s+(?:hoy|ayer)|jornada\s+\d+|golea\s+a|vence\s+a|derrota\s+a|empata\s+(?:ante|contra|con)|\b\d+\s*-\s*\d+\b\s+(?:ante|contra|en\s+la|vs)|clasificaci[oó]n\s+de\s+la\s+liga|champions\s+league|fichaje\s+de|lesi[oó]n\s+de|alineaci[oó]n\s+oficial|match\s+report|final\s+score|beats\s+\w+\s+\d+-\d+|post[- ]match|transfer\s+window|injury\s+update|box\s+score|playoffs?\s+game\s+\d+)\b/i;
const CURIOSITY_ANTI_MARKETS_RE = /\b(cotizaci[oó]n|ibex\s*35|wall\s+street|dow\s+jones|s&p\s*500|nasdaq|bolsa\s+(?:cierra|abre|sube|cae)|acciones\s+(?:suben|caen|se\s+desploman)|bitcoin\s+(?:sube|cae|supera)|precio\s+del\s+petr[oó]leo|resultados?\s+trimestral(?:es)?|earnings\s+report|quarterly\s+earnings|stock\s+(?:plunges|surges|jumps|drops|rallies)|shares\s+(?:jump|drop|slide|surge)|market\s+(?:close|rally|selloff)|q[1-4]\s+20\d{2}\s+(?:results|earnings)|ipo\s+filing)\b/i;
const CURIOSITY_ANTI_BREAKING_PRODUCT_RE = /\b(en\s+directo|minuto\s+a\s+minuto|[uú]ltima\s+hora|breaking\s+news|live\s+updates?|just\s+announced|acaba\s+de\s+(?:anunciar|lanzar|presentar)|lanzamiento\s+(?:hoy|ayer)|lanzad[oa]\s+ayer|disponible\s+hoy|press\s+release|comunicado\s+de\s+prensa|release\s+notes|changelog|notas\s+de\s+la\s+versi[oó]n|\bv?\d+\.\d+\.\d+\b|\b(?:rc\d+|alpha\d+|beta\d+|nightly)\b|pricing\s+update|now\s+available|rolling\s+out\s+today|launches\s+today|unveils\s+new\s+product|announces\s+new\s+pricing|disponible\s+desde\s+hoy)\b/i;
const CURIOSITY_ELIGIBLE_EXPLAINER_SOURCE_IDS = new Set([
  "nih-news-in-health",
  "medlineplus-new",
  "sciencedaily-health",
  "archaeology-magazine",
  "quanta-magazine",
  "the-economist-finance",
  "npr-business",
]);

function detectOldRepublication(entry, referenceDate = getSpainDateString(-1)) {
  const targetYear = Number.parseInt(String(referenceDate || "").slice(0, 4), 10) || new Date().getUTCFullYear();
  const urlStr = String(entry?.canonical_url || entry?.source_url || "").trim();
  const title = String(entry?.raw_title || entry?.headline || "").trim();
  const excerpt = String(entry?.excerpt || "").trim();
  const combined = `${title} ${excerpt}`.trim();

  if (REPUBLICATION_PHRASE_RE.test(combined)) {
    return { rejected: true, reason: "republicacion_vieja" };
  }

  if (urlStr) {
    try {
      const parsed = new URL(urlStr);
      const urlCheck = `${parsed.pathname} ${parsed.search}`;
      for (const m of urlCheck.matchAll(/(?<![0-9])(20\d{2})(?![0-9])/g)) {
        const yr = Number.parseInt(m[1], 10);
        if (yr >= 2015 && yr < targetYear) {
          return { rejected: true, reason: "republicacion_vieja" };
        }
      }
    } catch {
      // Ignore invalid URL
    }
  }

  const cleanedTitle = title.replace(REGULATION_YEAR_RE, " ");
  for (const m of cleanedTitle.matchAll(/(?<![0-9])(20\d{2})(?![0-9])/g)) {
    const yr = Number.parseInt(m[1], 10);
    if (yr >= 2015 && yr < targetYear) {
      return { rejected: true, reason: "republicacion_vieja" };
    }
  }

  const cleanedExcerpt = excerpt.replace(REGULATION_YEAR_RE, " ");
  const excerptYearRe = /(?:\b(?:en|de|desde|in|from|since|copyright|©|updated|actualizado|published|publicado)\s+|\(|\[|\b\d{1,2}[/-]\d{1,2}[/-])(20\d{2})(?![0-9])|(?<![0-9])(20\d{2})-\d{2}-\d{2}/gi;
  for (const m of cleanedExcerpt.matchAll(excerptYearRe)) {
    const yr = Number.parseInt(m[1] || m[2] || "", 10);
    if (yr >= 2015 && yr < targetYear) {
      return { rejected: true, reason: "republicacion_vieja" };
    }
  }

  return { rejected: false, reason: "" };
}

function isDisallowedInCuriosities(entry) {
  if (!entry || typeof entry !== "object") {
    return { disallowed: true, reason: "curiosidad_invalida" };
  }
  const title = String(entry.raw_title || entry.headline || "").trim();
  const beats = Array.isArray(entry.summary_beats) ? entry.summary_beats.join(" ") : "";
  const excerpt = String(entry.excerpt || beats || entry.takeaway || "").trim();
  const combined = `${title} ${excerpt}`.trim();
  const domainTags = Array.isArray(entry.domain_tags)
    ? entry.domain_tags.map((t) => String(t || "").trim().toLowerCase())
    : [];
  const category = normalizeCategory(entry.category);
  const politicsType = String(entry.politics_type || entry.politics?.type || "").trim().toLowerCase();

  if (
    domainTags.some((t) => ["cybersecurity", "hacks", "security", "ciberseguridad"].includes(t)) ||
    IMP_CYBER_RE.test(combined) ||
    CURIOSITY_ANTI_CYBER_RE.test(combined)
  ) {
    return { disallowed: true, reason: "curiosidad_rechazada_ciberseguridad" };
  }
  if (CURIOSITY_ANTI_POLITICS_CURRENT_RE.test(combined)) {
    return { disallowed: true, reason: "curiosidad_rechazada_politica_actualidad" };
  }
  if (category === "politica" && politicsType === "elecciones") {
    return { disallowed: true, reason: "curiosidad_rechazada_elecciones" };
  }
  if (CURIOSITY_ANTI_SPORTS_SCORES_RE.test(combined)) {
    return { disallowed: true, reason: "curiosidad_rechazada_deporte_resultado" };
  }
  if (CURIOSITY_ANTI_MARKETS_RE.test(combined)) {
    return { disallowed: true, reason: "curiosidad_rechazada_cotizacion" };
  }
  if (EPHEMERAL_BREAKING_RE.test(combined) || CURIOSITY_ANTI_BREAKING_PRODUCT_RE.test(combined)) {
    return { disallowed: true, reason: "curiosidad_rechazada_comunicado_ultima_hora" };
  }
  if (IMP_SOCIAL_RUMOR_RE.test(combined)) {
    return { disallowed: true, reason: "curiosidad_rechazada_rumor" };
  }
  return { disallowed: false, reason: "" };
}

function isEvergreenCuriosityCandidate(entry, source = null) {
  if (!entry || typeof entry !== "object") return false;
  const srcUrl = normalizeUrl(entry.canonical_url || entry.source_url || "");
  const srcName = String(entry.source_name || source?.name || "").trim();
  if (!srcUrl || !srcName) return false;

  // Exige fuente fiable Tier 1 o Tier 2 (sin blogs Tier 3, rumores ni redes como prueba única)
  const tier = inferSourceTier(entry, source);
  if (tier > 2) return false;

  // Filtro estricto anti-noticia: cero actualidad política, elecciones, hackeos/CVE, marcadores, cotizaciones o releases
  if (isDisallowedInCuriosities(entry).disallowed) return false;

  const contentKind = String(entry.content_kind || source?.content_kind || "news").trim().toLowerCase();
  const title = String(entry.raw_title || entry.headline || "").trim();
  const excerpt = String(entry.excerpt || "").trim();
  const combined = `${title} ${excerpt}`.trim();
  const category = normalizeCategory(entry.category || source?.category);

  if (contentKind === "evergreen") {
    if (category === "politica") return EVERGREEN_CURIOSITY_CUE_RE.test(combined);
    return true;
  }
  if (contentKind === "both") {
    return EVERGREEN_CURIOSITY_CUE_RE.test(combined);
  }
  const sourceId = String(entry.source_id || source?.id || "").trim().toLowerCase();
  if (contentKind === "news" && CURIOSITY_ELIGIBLE_EXPLAINER_SOURCE_IDS.has(sourceId)) {
    return EVERGREEN_CURIOSITY_CUE_RE.test(title);
  }
  return false;
}

async function countedFetch(url, options, subreq) {
  if (subreq) {
    if (subreq.count >= subreq.limit) {
      throw new Error(`subrequest_budget_reached (${subreq.count}/${subreq.limit})`);
    }
    subreq.count += 1;
  }
  return fetch(url, options);
}

function evaluateCandidateUtility(entry) {
  const title = String(entry?.raw_title || "").trim();
  const excerpt = String(entry?.excerpt || "").trim();
  const combined = `${title} ${excerpt}`.trim();
  if (title.length < 16 || title.split(/\s+/).filter(Boolean).length < 3) {
    return { ok: false, reason: "titular_sin_contenido" };
  }
  if (!entry?.canonical_url) return { ok: false, reason: "sin_fuente_enlazada" };
  const factCueRe = /(\d+%|\d+[.,]\d+|\b202\d\b|estudio|informe|paper|datos|ley|decreto|presupuesto|elecci|verific|fact[- ]?check|release|v\d+\.\d+|api|sdk|study|report|research)/i;
  if (excerpt.length < 24 && title.length < 38 && !factCueRe.test(title)) {
    return { ok: false, reason: "extracto_vacio_sin_datos" };
  }
  if (/\b(sponsored|patrocinad[oa]|publicidad|advertorial|branded\s+content|partner\s+content|paid\s+post|descuento|cup[oó]n|oferta\s+flash|black\s+friday|webinar\s+gratis|promo\s+code|affiliate)\b/i.test(combined)) {
    return { ok: false, reason: "publicidad_o_promo" };
  }
  if (/\b(no\s+vas\s+a\s+creer|te\s+sorprender[aá]|lo\s+que\s+nadie\s+te\s+cuenta|secreto\s+revelado|impactante|imperdible|brutal\s+truco|you\s+won'?t\s+believe|shocking|mind[- ]?blowing|doctors\s+hate)\b/i.test(title)) {
    return { ok: false, reason: "clickbait" };
  }
  const letters = title.replace(/[^A-Za-zÁÉÍÓÚÜÑáéíóúüñ]/g, "");
  if (letters.length >= 18) {
    const upper = letters.replace(/[^A-ZÁÉÍÓÚÜÑ]/g, "").length;
    if (upper / letters.length > 0.7) return { ok: false, reason: "titular_gritado_clickbait" };
  }
  if ((title.match(/!/g) || []).length >= 2) return { ok: false, reason: "exceso_exclamaciones_clickbait" };
  if ((/\b(rumor(es)?|se\s+rumorea|sin\s+confirmar|fuentes\s+an[oó]nimas|unconfirmed\s+rumor|allegedly\s+leaked)\b/i.test(combined) || IMP_SOCIAL_RUMOR_RE.test(combined)) && entry?.politics_type !== "fact_check") {
    return { ok: false, reason: "rumor_sin_fuente" };
  }
  return { ok: true, reason: "" };
}

async function classifyLaneCandidatesBatch(entries, lane, env, fatalTracker, subreq) {
  if (!entries.length) return { selected: [], rejected: [] };
  if (!env.GEMINI_API_KEY || fatalTracker.consecutiveFatal >= 2 || (subreq && subreq.count >= subreq.limit - 4)) {
    return { selected: entries, rejected: [] };
  }
  const listText = entries
    .map((e, i) => `[${i}] ${e.published_at} | ${e.source_name} | ${e.raw_title} — ${(e.excerpt || "").slice(0, 260)}`)
    .join("\n");
  const isAi = lane === "ia";
  const isPolitics = lane === "politica";
  const prompt = isAi
    ? "Filtra estas candidatas para el carril IA de Swipe (usuario en España que estudia informática y construye con IA).\n" +
      "PRIORIDAD: Antigravity, Gemini, cambios de producto que afectan al trabajo diario (límites, permisos, modelos, precios/cuotas, CLI/SDK/API).\n" +
      "DESCARTA: listas de espera por invitación, cuentas enterprise aprobadas, anuncios comerciales vacíos, modelos enormes no usables en un plan normal o notas sin datos concretos.\n" +
      `CANDIDATAS:\n${listText}\n\n` +
      'Devuelve EXCLUSIVAMENTE JSON: {"selected":[0,2],"rejected":[{"idx":1,"reason":"motivo corto en español"}]}'
    : isPolitics
      ? "Filtra estas candidatas para el carril Política de Swipe (actualidad política neutral y contrastable en España, internacional, economía política, elecciones, instituciones o fact-check).\n" +
        "PRIORIDAD: hechos institucionales, medidas legislativas, acuerdos internacionales, datos electorales o verificaciones de fact-check contrastables.\n" +
        "DESCARTA: opinión partidista sin hechos, ataques personales, clickbait o extractos vacíos.\n" +
        `CANDIDATAS:\n${listText}\n\n` +
        'Devuelve EXCLUSIVAMENTE JSON: {"selected":[0,1],"rejected":[{"idx":2,"reason":"motivo corto en español"}]}'
      : "Filtra estas candidatas para el carril General de Swipe (noticias útiles con datos concretos, explicables en español llano).\n" +
        "DESCARTA: autopromoción, avisos vacíos, clickbait o extractos sin datos concretos.\n" +
        `CANDIDATAS:\n${listText}\n\n` +
        'Devuelve EXCLUSIVAMENTE JSON: {"selected":[0,1],"rejected":[{"idx":2,"reason":"motivo corto en español"}]}';

  const model = env.GEMINI_MODEL || GEMINI_FALLBACK_MODELS[0];
  try {
    const res = await countedFetch(
      `${GEMINI_API_BASE}/${encodeURIComponent(model)}:generateContent`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json; charset=utf-8", "x-goog-api-key": env.GEMINI_API_KEY },
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: { temperature: 0.15, responseMimeType: "application/json" },
        }),
        signal: AbortSignal.timeout(12_000),
      },
      subreq
    );
    if (!res.ok) {
      fatalTracker.lastError = `Batch ${model} HTTP ${res.status}`;
      if (res.status === 401 || res.status === 403) fatalTracker.consecutiveFatal = 2;
      return { selected: entries, rejected: [] };
    }
    const body = await res.json();
    const txt = (body?.candidates?.[0]?.content?.parts || []).map((p) => p.text || "").join("");
    const parsed = extractJsonObjectFromText(txt);
    if (!parsed || !Array.isArray(parsed.selected)) return { selected: entries, rejected: [] };
    const selSet = new Set(parsed.selected.map((x) => Number(x)).filter((n) => Number.isInteger(n) && n >= 0 && n < entries.length));
    const selected = [];
    const rejMap = new Map();
    if (Array.isArray(parsed.rejected)) {
      parsed.rejected.forEach((r) => {
        if (r && Number.isInteger(Number(r.idx))) rejMap.set(Number(r.idx), String(r.reason || "baja utilidad").slice(0, 60));
      });
    }
    const rejected = [];
    entries.forEach((entry, idx) => {
      if (selSet.has(idx)) selected.push(entry);
      else rejected.push({ title: entry.raw_title, reason: rejMap.get(idx) || "no priorizada en filtro batch" });
    });
    return { selected, rejected };
  } catch (err) {
    fatalTracker.lastError = `Batch err: ${String(err?.message || err).slice(0, 70)}`;
    return { selected: entries, rejected: [] };
  }
}

function trimAtSentenceBoundary(text, softMaxWords = 38, singleSentenceMaxWords = 44) {
  const clean = String(text || "").replace(/\s+/g, " ").trim();
  if (!clean) return "";
  const allWords = clean.split(/\s+/).filter(Boolean);
  if (allWords.length <= softMaxWords) {
    return /[.!?…]$/.test(clean) ? clean : `${clean}.`;
  }
  const sentences = (clean.match(/[^.!?]+[.!?]+|[^.!?]+$/g) || [clean])
    .map((s) => s.trim())
    .filter(Boolean);
  let out = "";
  let totalWords = 0;
  for (let i = 0; i < sentences.length; i += 1) {
    const s = sentences[i];
    const sw = s.split(/\s+/).filter(Boolean).length;
    if (i === 0 && sw <= singleSentenceMaxWords) {
      out = s;
      totalWords = sw;
      continue;
    }
    if (totalWords + sw <= softMaxWords) {
      out = out ? `${out} ${s}` : s;
      totalWords += sw;
    } else {
      break;
    }
  }
  if (!out) {
    const slice = allWords.slice(0, softMaxWords).join(" ");
    const lastClause = Math.max(slice.lastIndexOf(","), slice.lastIndexOf(";"));
    out = lastClause > 24 ? slice.slice(0, lastClause) : slice;
    out = out.replace(/[\s,;:-]+(de|del|la|el|los|las|un|una|como|para|por|con|sin|que|y|o|se|en|a|al)?$/i, "").trim();
  }
  out = out.replace(/[,;:\s]+$/, "").trim();
  if (!out) return "";
  return /[.!?…]$/.test(out) ? out : `${out}.`;
}

async function generateUnifiedArticleAndDualMode(entry, env, diag, fatalTracker, lane, subreq) {
  const isCuriosity = lane === "curiosidad" || entry.target_kind === "evergreen";
  const isPolitics = !isCuriosity && (lane === "politica" || entry.category === "politica");
  const isBreakthrough = !isCuriosity && (lane === "breakthrough" || Boolean(entry.is_breakthrough));
  const politicsUnifiedBlock = (isPolitics || (isCuriosity && entry.category === "politica")) ? buildPoliticsPromptRules(entry) : "";
  const curiosityUnifiedBlock = isCuriosity
    ? "REGLAS OBLIGATORIAS «CURIOSIDAD VERIFICADA» (DIVULGACIÓN ATEMPORAL, CERO NOTICIAS DE ACTUALIDAD):\n" +
      "- Esto es una CURIOSIDAD verificada de divulgación (ciencia, historia, psicología, economía, instituciones explicadas, fenómenos, mecanismos o hallazgos culturales/científicos contrastables).\n" +
      "- Si la fuente trata de actualidad política, elecciones, hackeos, ciberataques, CVE/vulnerabilidades, resultados deportivos de ayer, cotizaciones bursátiles, lanzamientos/comunicados de producto de última hora o rumores sin fuente, DEVUELVE OBLIGATORIAMENTE pass_quality=false.\n" +
      "- Explica el fenómeno o mecanismo con gancho genuino, datos contrastables y cita fiel a la fuente Tier 1-2 sin inventar nada ni meter relleno.\n"
    : "";
  const breakthroughUnifiedBlock = isBreakthrough
    ? "REGLAS OBLIGATORIAS «NUEVO DE VERDAD» (HACKEO GRAVE / IA / CIENCIA / SALUD / INVENTO CON FUENTE PRIMARIA):\n" +
      "- 1) Gancho claro: qué se ha descubierto, hackeado o inventado exactamente según la fuente primaria.\n" +
      "- 2) Mecanismo explicado por capas: cómo funciona paso a paso sin humo ni saltos mágicos.\n" +
      "- 3) Comparación con lo conocido: qué mejora o cambia frente al estado actual.\n" +
      "- 4) Límites explícitos obligatorios: fase preliminar, tamaño de muestra o alcance real (ej. 'probado solo en ratones, aún no en humanos' o 'parche disponible pero alcance aún bajo investigación').\n" +
      "- NUNCA inventes cifras, muestras ni promesas fuera de la fuente.\n"
    : "";
  const politicsJsonField = (isPolitics || (isCuriosity && entry.category === "politica"))
    ? ',"politics":{"type":"espana","type_label":"España","ground_news_url":"https://ground.news/","bias_distribution":{"left":35,"center":30,"right":35},"perspectives":[{"side":"izquierda","side_label":"Enfoque izquierda","outlet":"Medio","bias_label":"Izquierda / Centro-izquierda","framing":"Resumen neutral","url":"https://..."},{"side":"derecha","side_label":"Enfoque derecha","outlet":"Medio","bias_label":"Derecha / Centro-derecha","framing":"Resumen neutral","url":"https://..."}],"fact_check":{"status":"En contexto","summary":"Dato verificable neutral","source_name":"Maldita.es / Ground News","url":"https://ground.news/"},"sources":[{"name":"Fuente","bias":"centro","bias_label":"Centro","url":"https://..."}]}'
    : "";
  const prompt =
    "Eres redactor de divulgación tecnológica, científica y actualidad verificada en español de España (es-ES). En UNA SOLA respuesta JSON genera el artículo completo + gráficas 2D + flashcards.\n" +
    curiosityUnifiedBlock +
    breakthroughUnifiedBlock +
    politicsUnifiedBlock +
    "ESTILO OBLIGATORIO (si no se puede explicar claro, devuelve pass_quality=false):\n" +
    "- Usa siempre el nombre exacto del producto o proyecto de la fuente; NUNCA escribas 'Swipe' como nombre del producto de la noticia.\n" +
    "- PRIORIDAD EN HERRAMIENTAS Y RELEASES (CLI, API, SDK, plugins, modelos): cuenta SIEMPRE primero los cambios que afectan a cómo trabajas (límites, profundidad de subagentes, permisos, confirmaciones de seguridad, hooks, cuotas, modelos, precios o breaking changes) con sus cifras exactas. Deja fuera o al final novedades menores de interfaz (títulos de terminal, ratón, colores, iconos o avisos visuales).\n" +
    "- Primera frase (summary_beats[0] y sc1.voice_text): QUÉ HA PASADO en lenguaje llano, como a un amigo. Si la fuente usa un tecnicismo o sigla, explícalo en 3-5 palabras la primera vez; NUNCA añadas siglas que no aparezcan en la fuente.\n" +
    (isPolitics
      ? "- En Política: contrasta SIEMPRE ambas versiones (izquierda y derecha) de forma neutral y atribuida ('Según medios de centro-izquierda…, mientras que medios de centro-derecha destacan…'), sin tomar partido, e incluye fact-check verificable y Ground News.\n"
      : "- Después: POR QUÉ IMPORTA y QUÉ CAMBIA para alguien que estudia informática y construye con IA.\n") +
    "- Cierre: QUÉ PUEDES HACER HOY / QUÉDATE CON ESTO con datos concretos (cifras, fechas, nombres, límites reales).\n" +
    "- PROHIBIDO: relleno, metáforas forzadas, repetir el titular literal, frases vagas ('cambiará el futuro'), muletillas ('eh', 'o sea'), pausas fingidas ('...'), truncar frases o copiar textos de ejemplo literalmente.\n" +
    "- Logos permitidos (opcional, solo si encaja con la fuente real): google, gemini, antigravity, nasa, arxiv, marvel, warnerbros, imax, amc, github, anthropic, claude, openai, huggingface, cloudflare, meta, nvidia, apple.\n" +
    `CARRIL: ${lane} | Categoría: ${entry.category_label} | Fuente: ${entry.source_name} | Fecha: ${entry.published_at}\n` +
    `TITULAR ORIGINAL: ${entry.raw_title}\n` +
    `EXTRACTO:\n${(entry.excerpt || "(sin extracto)").slice(0, 1800)}\n\n` +
    "Devuelve EXCLUSIVAMENTE este JSON válido (sustituye TODOS los valores por datos reales de la noticia):\n" +
    '{"pass_quality":true,"reject_reason":"","headline":"titular concreto max 75 chars","summary_beats":["fr1 llana","fr2 por que importa","fr3 impacto o contraste","fr4 cierre"],"takeaway":"Quédate con esto: ...","voice_script":"resumen fluido completo","tags":["tag1","tag2","tag3"],"explainer_scenes":[{"id":"sc1","role":"hook","duration":3.8,"diagram_type":"antes-despues-visual","is_qualitative":false,"badge":"1 · Qué pasó","logo":"","title":"título concreto","teaches_visually":"qué enseña la gráfica","voice_text":"frase completa en español llano","trigger_word":"palabra","focus_id":"e1","callout":"dato breve","elements":[{"id":"e1","label":"texto real","value":"valor real","num":null,"detail":"explicación","group":"left","logo":"","cue_word":"palabra"}],"links":[]}],"summary_sentences":["fr1","fr2","fr3","fr4"],"simple_summary":["fácil 1","fácil 2","fácil 3"],"flashcards":[{"id":"fc1","tag":"Qué pasó","front":"pregunta","back":"respuesta"}]' +
    politicsJsonField +
    "}";

  // 1) Fast Gemini call first (gemini-3.5-flash-lite is verified fast & live on v1beta!)
  if (env.GEMINI_API_KEY && fatalTracker.consecutiveFatal < 2 && (!subreq || subreq.count < subreq.limit - 2)) {
    const modelsToTry = [env.GEMINI_MODEL, "gemini-3.5-flash-lite", "gemini-3.6-flash"].filter(
      (m, idx, arr) => m && arr.indexOf(m) === idx
    );
    for (const model of modelsToTry) {
      if (subreq && subreq.count >= subreq.limit - 1) break;
      try {
        const generationConfig = { temperature: 0.3, responseMimeType: "application/json" };
        const res = await countedFetch(
          `${GEMINI_API_BASE}/${encodeURIComponent(model)}:generateContent`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json; charset=utf-8", "x-goog-api-key": env.GEMINI_API_KEY },
            body: JSON.stringify({
              contents: [{ parts: [{ text: prompt }] }],
              generationConfig,
            }),
            signal: AbortSignal.timeout(24_000),
          },
          subreq
        );
        if (res.ok) {
          const body = await res.json();
          const txt = (body?.candidates?.[0]?.content?.parts || []).map((p) => p.text || "").join("");
          const parsed = extractJsonObjectFromText(txt);
          if (parsed) {
            fatalTracker.consecutiveFatal = 0;
            parsed._model = model;
            if (diag) diag.aiModelUsed = model;
            return parsed;
          }
        } else {
          fatalTracker.lastError = `Unified ${model} HTTP ${res.status}`;
          if (res.status === 401 || res.status === 403 || res.status === 429) {
            fatalTracker.consecutiveFatal += 1;
            break;
          }
        }
      } catch (err) {
        fatalTracker.lastError = `Unified ${model} err: ${String(err?.message || err).slice(0, 70)}`;
      }
    }
  }

  // 2) Fallback: Cloudflare Workers AI (0 external HTTP subrequests! 70B first!)
  if (env.AI) {
    for (const model of WORKERS_AI_TEXT_MODELS) {
      try {
        const response = await env.AI.run(model, {
          messages: [
            { role: "system", content: "Eres redactor de divulgación tecnológica y científica en español. NUNCA uses 'Swipe' como nombre del producto de la noticia. Responde SOLO con un objeto JSON válido." },
            { role: "user", content: prompt },
          ],
          max_tokens: 1850,
          temperature: 0.25,
        });
        const raw =
          response && typeof response === "object" && "response" in response
            ? response.response
            : response?.choices?.[0]?.message?.content ?? response;
        const parsed = extractJsonObjectFromText(raw);
        if (parsed) {
          parsed._model = model;
          if (diag) diag.aiModelUsed = model;
          return parsed;
        }
      } catch (err) {
        if (diag) diag.aiErrors.push(`${model.split("/").pop()}: ${String(err?.message || err).slice(0, 60)}`);
      }
    }
  }
  return null;
}

async function executeScheduledPipeline(
  env,
  {
    triggerSource,
    scheduledCron,
    origin,
    prioritySourceId = "",
    includeMajorCatchup = false,
    includeCuriosities = true,
    curiositiesOnly = false,
    curiosityCategories = [],
  }
) {
  const startedMs = Date.now();
  const startedAt = new Date(startedMs).toISOString();
  const effectiveIncludeCuriosities = Boolean(curiositiesOnly || includeCuriosities);
  const gate =
    triggerSource === "manual"
      ? {
          run: true,
          reason: `Ejecución manual${prioritySourceId ? ` (prioridad: ${prioritySourceId})` : ""}${includeMajorCatchup ? " (major_catchup=1)" : ""}${curiositiesOnly ? " (curiosities_only=1)" : effectiveIncludeCuriosities ? " (include_curiosities=1)" : ""}`,
        }
      : shouldRunCronInSpain(scheduledCron);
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

  // Strict Cloudflare Free Tier subrequest budget guard (limit = 50 external fetches per invocation)
  const subreq = { count: 0, limit: curiositiesOnly ? 44 : 40 };
  const { spainToday, spainYesterday } = getSpainDates(new Date(startedMs));
  const spainThreeDaysAgo = getSpainDateString(-3, new Date(startedMs));
  const spainMonthStart = getSpainDateString(-30, new Date(startedMs));

  const isEveningRun = scheduledCron === "25 17 * * *";
  // Importancia Real: hasta 20 relevantes/día SIN relleno, reservando hasta 4 huecos protegidos «nuevo de verdad»
  // y priorizando globalmente hechos `major` (>= 78) aunque desplacen campos flojos.
  // Cupo SEPARADO de curiosidades: hasta 1 por campo (máx 17/día), NUNCA resta huecos a las noticias ni breakthroughs.
  const targetBreakthrough = curiositiesOnly ? 0 : prioritySourceId ? 0 : includeMajorCatchup ? 4 : isEveningRun ? 3 : 4;
  const targetAi = curiositiesOnly ? 0 : prioritySourceId ? 2 : includeMajorCatchup ? 4 : isEveningRun ? 3 : 4;
  const targetPolitics = curiositiesOnly ? 0 : prioritySourceId ? 0 : isEveningRun ? 2 : 3;
  const targetGeneral = curiositiesOnly ? 0 : prioritySourceId ? 0 : includeMajorCatchup ? 3 : 4;

  let addedBreakthrough = 0;
  let addedGeneral = 0;
  let addedPolitics = 0;
  let addedAi = 0;
  let addedMajorGlobal = 0;
  let addedCuriosities = 0;
  const curiositiesByCategory = {};
  const curiositiesAddedDetails = [];
  let discardedCuriosities = 0;
  const discardReasonsCuriosities = [];
  let discardedBreakthrough = 0;
  let discardedAi = 0;
  let discardedPolitics = 0;
  let discardedGeneral = 0;
  let republicationsRejected = 0;
  let wrongDateSkipped = 0;
  const discardReasonsBreakthrough = [];
  const discardReasonsAi = [];
  const discardReasonsPolitics = [];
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
  const notes = [gate.reason, `España hoy=${spainToday} ayer=${spainYesterday}`];

  // Control diario SEPARADO en D1:
  // - Noticias: máx 20/día sin relleno (con 4 huecos protegidos «nuevo de verdad»)
  // - Curiosidades: cupo independiente de 1/campo (máx 17/día), NUNCA resta de noticias
  const recentIngestedRows = await env.DB.prepare(
    `SELECT kind, category, created_at FROM articles ORDER BY created_at DESC LIMIT 300`
  ).all();
  let newsAddedTodayInDb = 0;
  const existingCuriositiesTodayByCat = {};
  let existingCuriositiesTodayTotal = 0;
  for (const r of recentIngestedRows.results || []) {
    const ingDay = toSpainDateKeyFromIso(r.created_at, "");
    if (ingDay !== spainToday) continue;
    if (r.kind === "evergreen") {
      const cat = normalizeCategory(r.category);
      existingCuriositiesTodayByCat[cat] = (existingCuriositiesTodayByCat[cat] || 0) + 1;
      existingCuriositiesTodayTotal += 1;
    } else {
      newsAddedTodayInDb += 1;
    }
  }
  const remainingDailyNewsQuota = curiositiesOnly ? 0 : Math.max(0, 20 - newsAddedTodayInDb);
  const remainingDailyCuriosityQuota = effectiveIncludeCuriosities
    ? Math.max(0, DEFAULT_MAX_CURIOSITIES_DAILY - existingCuriositiesTodayTotal)
    : 0;

  // 1) Cargar fuentes: incluye fuentes top de IA, ciberseguridad/hackeos, ciencia y salud sin exceder subrequests (<= 13 fetches)
  const sourcesJson = await fetchAssetJson(env, origin, "/config/sources.json");
  const allSources = (Array.isArray(sourcesJson) ? sourcesJson : sourcesJson?.sources || []).filter(
    (s) => s && s.rss_url && s.enabled !== false
  );
  const isCyberOrMajorSource = (s) => {
    const tags = Array.isArray(s.domain_tags) ? s.domain_tags.map((t) => String(t).toLowerCase()) : [];
    const idName = `${s.id || ""} ${s.name || ""} ${s.rss_url || ""}`.toLowerCase();
    return (
      tags.some((t) => ["cybersecurity", "hacks", "security", "health", "medgemma", "breakthrough"].includes(t)) ||
      /(bleepingcomputer|hackernews|krebsonsecurity|cisa|projectzero|incibe|darkreading|securityweek|statnews|who\.int|nature|science\.org|medgemma)/i.test(idName)
    );
  };
  const breakthroughSources = allSources.filter(
    (s) => (Boolean(s.breakthrough_source) || isCyberOrMajorSource(s)) && s.content_kind !== "evergreen"
  );
  const aiSources = allSources.filter((s) => (s.lane === "ia" || s.category === "ia") && s.content_kind !== "evergreen");
  const politicsSources = allSources.filter((s) => s.category === "politica" && s.content_kind !== "evergreen");
  const generalSources = allSources.filter(
    (s) =>
      s.lane !== "ia" &&
      s.category !== "ia" &&
      s.category !== "politica" &&
      !s.breakthrough_source &&
      !isCyberOrMajorSource(s) &&
      s.content_kind !== "evergreen"
  );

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

  let selectedBreakthroughSources = [];
  let selectedAiSources = [];
  let selectedPoliticsSources = [];
  let selectedGeneralSources = [];
  let effectiveTargetBreakthrough = curiositiesOnly ? 0 : Math.min(targetBreakthrough, remainingDailyNewsQuota);
  let effectiveTargetAi = curiositiesOnly ? 0 : Math.min(targetAi, Math.max(0, remainingDailyNewsQuota - effectiveTargetBreakthrough));
  let effectiveTargetPolitics = curiositiesOnly
    ? 0
    : Math.min(targetPolitics, Math.max(0, remainingDailyNewsQuota - effectiveTargetBreakthrough - effectiveTargetAi));
  let effectiveTargetGeneral = curiositiesOnly
    ? 0
    : Math.min(
        targetGeneral,
        Math.max(0, remainingDailyNewsQuota - effectiveTargetBreakthrough - effectiveTargetAi - effectiveTargetPolitics)
      );
  if (curiositiesOnly) {
    // Modo solo curiosidades: 0 subrequests en noticias
  } else if (prioritySourceId) {
    const exact = allSources.filter((s) => s.id === prioritySourceId);
    if (exact.length && exact[0].category === "politica") {
      selectedPoliticsSources = exact;
      effectiveTargetBreakthrough = 0;
      effectiveTargetAi = 0;
      effectiveTargetPolitics = Math.min(2, remainingDailyNewsQuota || 2);
      effectiveTargetGeneral = 0;
    } else if (exact.length && (exact[0].breakthrough_source || isCyberOrMajorSource(exact[0]))) {
      selectedBreakthroughSources = exact;
      effectiveTargetBreakthrough = Math.min(3, remainingDailyNewsQuota || 3);
      effectiveTargetAi = 0;
      effectiveTargetPolitics = 0;
      effectiveTargetGeneral = 0;
    } else {
      selectedAiSources = exact.length ? exact : aiSources.slice(0, 2);
      effectiveTargetBreakthrough = 0;
      effectiveTargetAi = Math.min(2, remainingDailyNewsQuota || 2);
      effectiveTargetPolitics = 0;
      effectiveTargetGeneral = 0;
    }
  } else if (includeMajorCatchup) {
    // Modo recuperación inmediata de noticias tochas (IA, ciberseguridad, ciencia, salud) sin exceder subrequests (<= 12 RSS)
    const cyberFirst = breakthroughSources.filter((s) => isCyberOrMajorSource(s));
    const btSorted = [...cyberFirst, ...breakthroughSources.filter((s) => !cyberFirst.includes(s))];
    selectedBreakthroughSources = btSorted.slice(0, 6);
    const btIds = new Set(selectedBreakthroughSources.map((s) => s.id));
    selectedAiSources = aiSources
      .filter((s) => !btIds.has(s.id))
      .sort((a, b) => (a.source_tier || 2) - (b.source_tier || 2) || (b.priority || 0) - (a.priority || 0))
      .slice(0, 4);
    selectedPoliticsSources = pickRotating(politicsSources, 1);
    selectedGeneralSources = pickRotating(generalSources, 1);
  } else {
    selectedBreakthroughSources = pickRotating(breakthroughSources, 3);
    const btIds = new Set(selectedBreakthroughSources.map((s) => s.id));
    const pinnedAi = aiSources.filter((s) => s.always_fetch && !btIds.has(s.id)).slice(0, 2);
    const pinnedIds = new Set([...btIds, ...pinnedAi.map((s) => s.id)]);
    const rotatingAi = pickRotating(aiSources.filter((s) => !pinnedIds.has(s.id)), 2);
    selectedAiSources = [...pinnedAi, ...rotatingAi];
    selectedPoliticsSources = pickRotating(politicsSources, 2);
    selectedGeneralSources = pickRotating(generalSources, 3);
  }
  const selectedSources = [
    ...selectedBreakthroughSources,
    ...selectedAiSources,
    ...selectedPoliticsSources,
    ...selectedGeneralSources,
  ];

  // Índice de deduplicación ANTES de generar (URL canónica + title_hash + similitud de titular)
  const existingRows = await env.DB.prepare(
    `SELECT canonical_url, title_hash, headline FROM articles ORDER BY published_at DESC LIMIT 1500`
  ).all();
  const seenUrls = new Set((existingRows.results || []).map((r) => r.canonical_url));
  const seenHashes = new Set((existingRows.results || []).map((r) => r.title_hash));
  const seenTitleSets = (existingRows.results || []).map((r) => titleWordSet(r.headline));

  const extraBreakthroughCandidates = [];
  const extraMajorCatchupCandidates = [];
  const extraRetryWindowCandidates = [];

  const collectLaneCandidates = async (sources, lane) => {
    const list = [];
    for (const src of sources) {
      try {
        const resp = await countedFetch(
          src.rss_url,
          {
            headers: {
              "User-Agent": USER_AGENT,
              Accept: "application/rss+xml, application/atom+xml, application/xml, text/html, text/xml;q=0.9",
            },
            signal: AbortSignal.timeout(9_000),
          },
          subreq
        );
        if (!resp.ok) {
          failedSources += 1;
          if (lane === "breakthrough") discardReasonsBreakthrough.push(`fuente_caida:${src.id}(${resp.status})`);
          else if (lane === "ia") discardReasonsAi.push(`fuente_caida:${src.id}(${resp.status})`);
          else if (lane === "politica") discardReasonsPolitics.push(`fuente_caida:${src.id}(${resp.status})`);
          continue;
        }
        const xmlText = await resp.text();
        const parsed = parseRssOrAtomEntries(xmlText, src);
        let perSource = 0;
        const maxPerSrc = includeMajorCatchup ? 3 : 2;
        for (const entry of parsed) {
          if (perSource >= maxPerSrc) break;

          const tHash = await sha256Hex(normalizeText(entry.raw_title), 32);
          if (
            seenUrls.has(entry.canonical_url) ||
            seenHashes.has(tHash) ||
            isNearDuplicateTitle(entry.raw_title, seenTitleSets)
          ) {
            duplicateIgnored += 1;
            continue;
          }

          const repubCheck = detectOldRepublication(entry, spainYesterday);
          if (repubCheck.rejected) {
            republicationsRejected += 1;
            if (lane === "breakthrough") {
              discardedBreakthrough += 1;
              discardReasonsBreakthrough.push(`republicacion_vieja:${src.id}`);
            } else if (lane === "ia") {
              discardedAi += 1;
              discardReasonsAi.push(`republicacion_vieja:${src.id}`);
            } else if (lane === "politica") {
              discardedPolitics += 1;
              discardReasonsPolitics.push(`republicacion_vieja:${src.id}`);
            } else {
              discardedGeneral += 1;
              discardReasonsGeneral.push("republicacion_vieja");
            }
            continue;
          }

          const utilCheck = evaluateCandidateUtility(entry);
          if (!utilCheck.ok) {
            if (lane === "breakthrough") {
              discardedBreakthrough += 1;
              discardReasonsBreakthrough.push(`${utilCheck.reason}:${src.id}`);
            } else if (lane === "ia") {
              discardedAi += 1;
              discardReasonsAi.push(`${utilCheck.reason}:${src.id}`);
            } else if (lane === "politica") {
              discardedPolitics += 1;
              discardReasonsPolitics.push(`${utilCheck.reason}:${src.id}`);
            } else {
              discardedGeneral += 1;
              discardReasonsGeneral.push(utilCheck.reason);
            }
            continue;
          }

          const imp = computeEditorialImportance(entry, src, { now: new Date(startedMs) });
          const isBt = isBreakthroughCandidate(entry, src);
          const isMajor = imp.importance_score >= IMPORTANCE_MAJOR_THRESHOLD;
          const pubDay = String(entry.published_at || "");
          const hasPub = entry.has_pub_date !== false && /^\d{4}-\d{2}-\d{2}$/.test(pubDay);
          const enrichedEntry = {
            ...entry,
            importance_score: imp.importance_score,
            importance_tier: imp.importance_tier,
            importance_reason: imp.importance_reason,
            source_tier: imp.source_tier,
          };

          // Noticias de ayer (Diarias): published_at === spainYesterday
          if (hasPub && pubDay === spainYesterday) {
            seenUrls.add(entry.canonical_url);
            seenHashes.add(tHash);
            seenTitleSets.push(titleWordSet(entry.raw_title));
            list.push({ ...enrichedEntry, _lane: lane, target_kind: "news", is_breakthrough: isBt });
            perSource += 1;
            continue;
          }

          // Ventana de recuperación (2–30 días) para «nuevo de verdad» o hechos `major` (>= 78):
          // conserva su `published_at` original REAL (NUNCA disfrazada de ayer) para Semanales/Mensuales
          if ((isBt || isMajor) && hasPub && pubDay >= spainMonthStart && pubDay < spainYesterday) {
            seenUrls.add(entry.canonical_url);
            seenHashes.add(tHash);
            seenTitleSets.push(titleWordSet(entry.raw_title));
            if (isBt) {
              const btEntry = { ...enrichedEntry, _lane: "breakthrough", target_kind: "news", is_breakthrough: true };
              if (lane === "breakthrough") list.push(btEntry);
              else extraBreakthroughCandidates.push(btEntry);
            } else {
              extraMajorCatchupCandidates.push({ ...enrichedEntry, _lane: lane, target_kind: "news", is_breakthrough: false });
            }
            perSource += 1;
            continue;
          }

          // Candidatas de respaldo de 2–3 días (preservando su fecha original real) por si Diarias queda < 10 piezas únicas
          if (hasPub && pubDay >= spainThreeDaysAgo && pubDay < spainYesterday) {
            seenUrls.add(entry.canonical_url);
            seenHashes.add(tHash);
            seenTitleSets.push(titleWordSet(entry.raw_title));
            extraRetryWindowCandidates.push({ ...enrichedEntry, _lane: lane, target_kind: "news", is_breakthrough: isBt });
            perSource += 1;
            continue;
          }

          wrongDateSkipped += 1;
          if (lane === "breakthrough") {
            discardedBreakthrough += 1;
            discardReasonsBreakthrough.push(`fecha_fuera_rango:${src.id}`);
          } else if (lane === "ia") {
            discardedAi += 1;
            discardReasonsAi.push(`fecha_no_ayer:${src.id}`);
          } else if (lane === "politica") {
            discardedPolitics += 1;
            discardReasonsPolitics.push(`fecha_no_ayer:${src.id}`);
          } else {
            discardedGeneral += 1;
            discardReasonsGeneral.push(`fecha_no_ayer(${entry.published_at})`);
          }
        }
      } catch (err) {
        failedSources += 1;
        if (lane === "breakthrough") discardReasonsBreakthrough.push(`err:${src.id}(${String(err?.message || "").slice(0, 28)})`);
        else if (lane === "ia") discardReasonsAi.push(`err:${src.id}(${String(err?.message || "").slice(0, 28)})`);
        else if (lane === "politica") discardReasonsPolitics.push(`err:${src.id}(${String(err?.message || "").slice(0, 28)})`);
      }
    }
    return list;
  };

  const directBtCandidates = await collectLaneCandidates(selectedBreakthroughSources, "breakthrough");
  const aiCandidates = await collectLaneCandidates(selectedAiSources, "ia");
  const politicsCandidates = await collectLaneCandidates(selectedPoliticsSources, "politica");
  const generalCandidates = await collectLaneCandidates(selectedGeneralSources, "general");

  const sortByRealImportance = (a, b) => {
    const scoreDiff = (b.importance_score || 0) - (a.importance_score || 0);
    if (scoreDiff !== 0) return scoreDiff;
    const aYest = a.published_at === spainYesterday ? 0 : 1;
    const bYest = b.published_at === spainYesterday ? 0 : 1;
    if (aYest !== bYest) return aYest - bYest;
    return String(b.published_at || "").localeCompare(String(a.published_at || ""));
  };

  // Prioriza hallazgos «nuevo de verdad» de ayer primero y por importancia real
  const breakthroughCandidates = [...directBtCandidates, ...extraBreakthroughCandidates].sort((a, b) => {
    const aYest = a.published_at === spainYesterday ? 0 : 1;
    const bYest = b.published_at === spainYesterday ? 0 : 1;
    if (aYest !== bYest) return aYest - bYest;
    return sortByRealImportance(a, b);
  });
  aiCandidates.sort(sortByRealImportance);
  politicsCandidates.sort(sortByRealImportance);
  generalCandidates.sort(sortByRealImportance);

  // Hechos `major` (>= 78) de cualquier campo (incluyendo recuperación 2–30d) tienen prioridad global sobre noticias flojas
  const btUrlSet = new Set(breakthroughCandidates.map((e) => e.canonical_url));
  const globalMajorCandidates = [
    ...extraMajorCatchupCandidates,
    ...aiCandidates.filter((e) => (e.importance_score || 0) >= IMPORTANCE_MAJOR_THRESHOLD),
    ...politicsCandidates.filter((e) => (e.importance_score || 0) >= IMPORTANCE_MAJOR_THRESHOLD),
    ...generalCandidates.filter((e) => (e.importance_score || 0) >= IMPORTANCE_MAJOR_THRESHOLD),
  ]
    .filter((e) => !btUrlSet.has(e.canonical_url))
    .sort(sortByRealImportance);
  const globalMajorUrlSet = new Set(globalMajorCandidates.map((e) => e.canonical_url));

  const remainingAiCandidates = aiCandidates.filter((e) => !globalMajorUrlSet.has(e.canonical_url));
  const remainingPolCandidates = politicsCandidates.filter((e) => !globalMajorUrlSet.has(e.canonical_url));
  const remainingGenCandidates = generalCandidates.filter((e) => !globalMajorUrlSet.has(e.canonical_url));
  const candidates = [
    ...breakthroughCandidates,
    ...globalMajorCandidates,
    ...remainingAiCandidates,
    ...remainingPolCandidates,
    ...remainingGenCandidates,
  ];

  const fatalTracker = { consecutiveFatal: 0, lastError: "" };

  // 1 llamada batch por carril para filtrar ANTES de gastar subrequests en generación
  const aiFiltered = prioritySourceId
    ? { selected: remainingAiCandidates, rejected: [] }
    : await classifyLaneCandidatesBatch(remainingAiCandidates, "ia", env, fatalTracker, subreq);
  aiFiltered.rejected.forEach((r) => {
    discardedAi += 1;
    discardReasonsAi.push(`${String(r.title || "").slice(0, 26)}: ${r.reason}`);
  });

  const polFiltered = effectiveTargetPolitics > 0
    ? (prioritySourceId
        ? { selected: remainingPolCandidates, rejected: [] }
        : await classifyLaneCandidatesBatch(remainingPolCandidates, "politica", env, fatalTracker, subreq))
    : { selected: [], rejected: [] };
  polFiltered.rejected.forEach((r) => {
    discardedPolitics += 1;
    discardReasonsPolitics.push(r.reason);
  });

  const genFiltered = effectiveTargetGeneral > 0
    ? await classifyLaneCandidatesBatch(remainingGenCandidates, "general", env, fatalTracker, subreq)
    : { selected: [], rejected: [] };
  genFiltered.rejected.forEach((r) => {
    discardedGeneral += 1;
    discardReasonsGeneral.push(r.reason);
  });

  // Rotación inteligente de voz fija
  const lastVoiceRow = await env.DB.prepare(
    "SELECT voice_name FROM articles WHERE voice_name IS NOT NULL AND voice_name != '' ORDER BY created_at DESC LIMIT 1"
  ).first();
  let nextVoiceIdx = 0;
  if (lastVoiceRow?.voice_name) {
    const foundIdx = VOICE_CATALOG.findIndex((v) => v.id === lastVoiceRow.voice_name);
    if (foundIdx >= 0) nextVoiceIdx = (foundIdx + 1) % VOICE_CATALOG.length;
  }

  const publishedUrlSet = new Set();
  const processLane = async (laneEntries, lane, maxPublish) => {
    let published = 0;
    const maxAttempts = Math.min(laneEntries.length, maxPublish + 2);
    for (let i = 0; i < maxAttempts && published < maxPublish; i += 1) {
      const entry = laneEntries[i];
      const entryLane = lane === "major" ? (entry._lane || (entry.category === "politica" ? "politica" : entry.category === "ia" ? "ia" : "general")) : lane;
      const effectivePromptLane = entry.is_breakthrough ? "breakthrough" : entryLane;
      const unified = await generateUnifiedArticleAndDualMode(entry, env, diag, fatalTracker, effectivePromptLane, subreq);
      if (!unified) continue;

      if (unified.pass_quality === false) {
        const reason = String(unified.reject_reason || "baja utilidad").slice(0, 48);
        if (entryLane === "breakthrough") {
          discardedBreakthrough += 1;
          discardReasonsBreakthrough.push(reason);
        } else if (entryLane === "ia") {
          discardedAi += 1;
          discardReasonsAi.push(`${entry.raw_title.slice(0, 24)}: ${reason}`);
        } else if (entryLane === "politica") {
          discardedPolitics += 1;
          discardReasonsPolitics.push(reason);
        } else {
          discardedGeneral += 1;
          discardReasonsGeneral.push(reason);
        }
        continue;
      }

      const article = await assembleWorkerArticle(
        { ...entry, target_kind: "news", is_breakthrough: Boolean(entry.is_breakthrough) },
        unified,
        diag
      );
      if (!article) continue;
      article.kind = "news";
      article.is_breakthrough = Boolean(entry.is_breakthrough || detectIsBreakthrough(article));
      const articleTextForCat = `${Array.isArray(article.summary_beats) ? article.summary_beats.join(" ") : ""} ${article.takeaway || ""}`.trim();
      const baseCat =
        entryLane === "politica" || article.category === "politica"
          ? "politica"
          : entryLane === "ia"
            ? "ia"
            : article.category;
      const finalCat = refineArticleCategory(baseCat, article.headline, articleTextForCat, entry.source_name || "");
      article.category = finalCat;
      article.category_label = CATEGORY_LABELS[finalCat] || article.category_label;
      if (finalCat === "politica") {
        article.politics = sanitizePoliticsMetadata(unified.politics || article.politics, {
          sourceName: entry.source_name,
          sourceUrl: entry.canonical_url,
          sourceBias: entry.bias || "",
          fallbackType: entry.politics_type || "",
          headline: article.headline,
        });
        article.politics_type = article.politics.type;
      } else {
        article.politics = null;
        article.politics_type = null;
      }

      const dual = validateDualModeWorker(unified, article, "normal") || buildDeterministicDualMode(article, "normal");
      if (dual) {
        article.explainer = dual.explainer;
        article.study = dual.study;
        if (subreq.count < 34) {
          try {
            const realPhoto = await fetchRealSubjectPhoto(
              { ...article, rss_image_url: entry.rss_image_url || "" },
              subreq
            );
            applyRealPhotoToExplainer(article.explainer, realPhoto);
          } catch {
            article.explainer.photo_checked = true;
          }
        }
        storiesGenerated += 1;
      }

      const assignedVoice = VOICE_CATALOG[nextVoiceIdx % VOICE_CATALOG.length].id;
      nextVoiceIdx = (nextVoiceIdx + 1) % VOICE_CATALOG.length;
      article.voice_name = assignedVoice;

      try {
        const insertRes = await insertArticleIntoD1(env.DB, article);
        const changes = Number(insertRes?.meta?.changes ?? 1);
        if (changes > 0) {
          published += 1;
          publishedUrlSet.add(entry.canonical_url);
        } else {
          duplicateIgnored += 1;
          continue;
        }
      } catch (err) {
        diag.insertErrors.push(`D1 insert: ${String(err?.message || err).slice(0, 90)}`);
        continue;
      }

      // Solo 1 audio continuo `full` por pieza nueva mientras quede margen de subrequests (< 36)
      if (dual?.explainer && subreq.count < 36) {
        subreq.count += 1;
        const aRes = await precacheFullArticleAudio(env, article.id, dual.explainer, assignedVoice, { level: "normal" });
        audioPrecached += aRes.cached ? 1 : 0;
      }
    }
    return published;
  };

  // 1) Hasta 4 huecos protegidos «nuevo de verdad» (señal interna, sin etiqueta visible)
  addedBreakthrough = curiositiesOnly ? 0 : await processLane(breakthroughCandidates, "breakthrough", effectiveTargetBreakthrough);
  // 2) Desplazamiento global para hechos `major` (>= 78) aunque rompan reparto por campos
  const majorQuota = curiositiesOnly
    ? 0
    : Math.max(0, Math.min(includeMajorCatchup ? 6 : 5, remainingDailyNewsQuota - addedBreakthrough));
  addedMajorGlobal = curiositiesOnly ? 0 : await processLane(globalMajorCandidates, "major", majorQuota);
  // 3) Reasignación real de huecos entre campos de noticias (si un campo no tiene noticias importantes,
  //    pasa su hueco a otro campo que sí las tenga — NUNCA rellena con repetidas ni Curiosidades).
  const remAfterMajor = curiositiesOnly ? 0 : Math.max(0, remainingDailyNewsQuota - addedBreakthrough - addedMajorGlobal);
  const unusedBtSlots = curiositiesOnly ? 0 : Math.max(0, effectiveTargetBreakthrough - addedBreakthrough);
  addedAi = curiositiesOnly ? 0 : await processLane(aiFiltered.selected, "ia", Math.min(remAfterMajor, effectiveTargetAi + unusedBtSlots));
  const remAfterAi = Math.max(0, remAfterMajor - addedAi);
  const unusedAiSlots = curiositiesOnly ? 0 : Math.max(0, effectiveTargetAi + unusedBtSlots - addedAi);
  addedPolitics = curiositiesOnly ? 0 : await processLane(polFiltered.selected, "politica", Math.min(remAfterAi, effectiveTargetPolitics + unusedAiSlots));
  const remAfterPol = Math.max(0, remAfterAi - addedPolitics);
  addedGeneral = curiositiesOnly ? 0 : await processLane(genFiltered.selected, "general", remAfterPol);

  // Segunda pasada de reasignación si aún sobran huecos de noticias porque un campo se quedó vacío
  const remAfterFirstPass = curiositiesOnly ? 0 : Math.max(0, remainingDailyNewsQuota - (addedBreakthrough + addedMajorGlobal + addedAi + addedPolitics + addedGeneral));
  if (!curiositiesOnly && remAfterFirstPass > 0 && subreq.count < subreq.limit - 4) {
    const overflowPool = [
      ...aiFiltered.selected.slice(addedAi),
      ...polFiltered.selected.slice(addedPolitics),
      ...genFiltered.selected.slice(addedGeneral),
    ]
      .filter((e) => e && e.canonical_url && !publishedUrlSet.has(e.canonical_url))
      .sort(sortByRealImportance);
    if (overflowPool.length > 0) {
      const extraRealloc = await processLane(overflowPool, "major", remAfterFirstPass);
      addedMajorGlobal += extraRealloc;
    }
  }

  // Comprobación < 10 piezas únicas en Diarias (ayer): reintento con ventana de 2–3 días
  // preservando la fecha original real de publicación de cada pieza.
  let diariasYesterdayCount = 0;
  let diariasThreeDayCount = 0;
  let diariasRetryAdded = 0;
  let diariasWindowUsedDays = 1;
  if (!curiositiesOnly && env.DB) {
    const cntRow = await env.DB.prepare(
      `SELECT
         SUM(CASE WHEN published_at = ? THEN 1 ELSE 0 END) AS yesterday_cnt,
         SUM(CASE WHEN published_at >= ? AND published_at <= ? THEN 1 ELSE 0 END) AS threeday_cnt
       FROM articles
       WHERE kind = 'news' AND content_type = 'noticia'`
    )
      .bind(spainYesterday, spainThreeDaysAgo, spainYesterday)
      .first();
    diariasYesterdayCount = Number(cntRow?.yesterday_cnt || 0);
    diariasThreeDayCount = Number(cntRow?.threeday_cnt || 0);

    if (diariasYesterdayCount < 10) {
      diariasWindowUsedDays = 3;
      const remBudgetForRetry = Math.max(
        0,
        Math.min(10 - diariasYesterdayCount, remainingDailyNewsQuota - (addedBreakthrough + addedMajorGlobal + addedAi + addedPolitics + addedGeneral))
      );
      if (remBudgetForRetry > 0 && extraRetryWindowCandidates.length > 0 && subreq.count < subreq.limit - 4) {
        const retrySorted = [...extraRetryWindowCandidates].sort(sortByRealImportance);
        diariasRetryAdded = await processLane(retrySorted, "major", remBudgetForRetry);
        addedMajorGlobal += diariasRetryAdded;
        diariasThreeDayCount += diariasRetryAdded;
      }
      notes.push(
        `diarias_bajo_umbral(<10): ayer=${diariasYesterdayCount}, ventana_3d=${diariasThreeDayCount}, reintento_2_3d=+${diariasRetryAdded}`
      );
    }
  }
  const newsAddedCount = addedBreakthrough + addedMajorGlobal + addedAi + addedPolitics + addedGeneral;

  // 4) Cupo SEPARADO de Curiosidades verificadas (1 por campo, máx 17/día, Tier 1-2, filtro estricto anti-noticia)
  //    NUNCA resta de las 20 noticias ni de los 4 huecos «nuevo de verdad».
  const curiosityCandidatesFound = [];
  let curiositySourcesFetched = 0;
  if (effectiveIncludeCuriosities && remainingDailyCuriosityQuota > 0 && subreq.count < subreq.limit - 2) {
    const requestedCatSet = new Set(
      (Array.isArray(curiosityCategories) ? curiosityCategories : [])
        .map((c) => normalizeCategory(c))
        .filter(Boolean)
    );
    const isCuriositySourceEligible = (src) => {
      if (!src || !src.rss_url || src.enabled === false) return false;
      const tier = inferSourceTier({}, src);
      if (tier > 2) return false;
      const ck = String(src.content_kind || "news").trim().toLowerCase();
      const srcId = String(src.id || "").trim().toLowerCase();
      if (ck === "evergreen" || ck === "both") return true;
      return ck === "news" && CURIOSITY_ELIGIBLE_EXPLAINER_SOURCE_IDS.has(srcId);
    };

    const curiosityPool = allSources.filter((s) => {
      if (!isCuriositySourceEligible(s)) return false;
      if (prioritySourceId && curiositiesOnly) return s.id === prioritySourceId;
      const cat = normalizeCategory(s.category);
      if (requestedCatSet.size > 0 && !requestedCatSet.has(cat)) return false;
      return (existingCuriositiesTodayByCat[cat] || 0) < DEFAULT_MAX_CURIOSITIES_PER_CAT;
    });

    // Agrupa por campo priorizando evergreen > both > explainer, y Tier 1 > Tier 2
    const sourcesByCat = new Map();
    for (const s of curiosityPool) {
      const cat = normalizeCategory(s.category);
      if (!sourcesByCat.has(cat)) sourcesByCat.set(cat, []);
      sourcesByCat.get(cat).push(s);
    }
    const kindRank = (ck) => (ck === "evergreen" ? 0 : ck === "both" ? 1 : 2);
    const orderedOpenCats = Array.from(sourcesByCat.keys()).sort();
    const rotatedCats = orderedOpenCats.length
      ? orderedOpenCats.map((_, idx) => orderedOpenCats[(idx + runIdx) % orderedOpenCats.length])
      : [];
    const selectedCuriositySources = [];
    const maxCurSources = curiositiesOnly
      ? Math.min(14, remainingDailyCuriosityQuota, rotatedCats.length)
      : Math.min(4, remainingDailyCuriosityQuota, rotatedCats.length);
    for (let i = 0; i < maxCurSources; i += 1) {
      const cat = rotatedCats[i];
      const list = (sourcesByCat.get(cat) || []).sort(
        (a, b) =>
          kindRank(String(a.content_kind || "news")) - kindRank(String(b.content_kind || "news")) ||
          inferSourceTier({}, a) - inferSourceTier({}, b) ||
          (b.priority || 0) - (a.priority || 0)
      );
      if (list.length > 0) {
        selectedCuriositySources.push(list[runIdx % list.length]);
      }
    }

    for (const src of selectedCuriositySources) {
      if (
        addedCuriosities >= remainingDailyCuriosityQuota ||
        subreq.count >= subreq.limit - 1
      ) {
        break;
      }
      const cat = normalizeCategory(src.category);
      if ((existingCuriositiesTodayByCat[cat] || 0) + (curiositiesByCategory[cat] || 0) >= DEFAULT_MAX_CURIOSITIES_PER_CAT) {
        continue;
      }
      try {
        curiositySourcesFetched += 1;
        const resp = await countedFetch(
          src.rss_url,
          {
            headers: {
              "User-Agent": USER_AGENT,
              Accept: "application/rss+xml, application/atom+xml, application/xml, text/html, text/xml;q=0.9",
            },
            signal: AbortSignal.timeout(9_000),
          },
          subreq
        );
        if (!resp.ok) {
          failedSources += 1;
          discardReasonsCuriosities.push(`fuente_caida:${src.id}(${resp.status})`);
          continue;
        }
        const xmlText = await resp.text();
        const parsed = parseRssOrAtomEntries(xmlText, src);
        let pickedEntry = null;
        for (const entry of parsed) {
          const tHash = await sha256Hex(normalizeText(entry.raw_title), 32);
          if (
            seenUrls.has(entry.canonical_url) ||
            seenHashes.has(tHash) ||
            isNearDuplicateTitle(entry.raw_title, seenTitleSets)
          ) {
            duplicateIgnored += 1;
            continue;
          }
          const utilCheck = evaluateCandidateUtility(entry);
          if (!utilCheck.ok) {
            discardedCuriosities += 1;
            discardReasonsCuriosities.push(`${utilCheck.reason}:${src.id}`);
            continue;
          }
          const antiCheck = isDisallowedInCuriosities(entry);
          if (antiCheck.disallowed) {
            discardedCuriosities += 1;
            discardReasonsCuriosities.push(`${antiCheck.reason}:${src.id}`);
            continue;
          }
          if (!isEvergreenCuriosityCandidate(entry, src)) {
            discardedCuriosities += 1;
            discardReasonsCuriosities.push(`no_curiosidad_evergreen:${src.id}`);
            continue;
          }
          pickedEntry = {
            ...entry,
            target_kind: "evergreen",
            is_breakthrough: false,
            source_tier: inferSourceTier(entry, src),
            published_at: /^\d{4}-\d{2}-\d{2}$/.test(String(entry.published_at || "")) ? entry.published_at : spainToday,
          };
          seenUrls.add(entry.canonical_url);
          seenHashes.add(tHash);
          seenTitleSets.push(titleWordSet(entry.raw_title));
          break;
        }

        if (!pickedEntry) continue;
        curiosityCandidatesFound.push(pickedEntry);

        const unified = await generateUnifiedArticleAndDualMode(pickedEntry, env, diag, fatalTracker, "curiosidad", subreq);
        if (!unified) continue;
        if (unified.pass_quality === false) {
          discardedCuriosities += 1;
          discardReasonsCuriosities.push(`${cat}: ${String(unified.reject_reason || "no_curiosidad").slice(0, 40)}`);
          continue;
        }

        const article = await assembleWorkerArticle(
          { ...pickedEntry, target_kind: "evergreen", is_breakthrough: false },
          unified,
          diag
        );
        if (!article) continue;
        article.kind = "evergreen";
        article.content_type = "curiosidad";
        article.content_type_label = "Curiosidad";
        article.is_breakthrough = false;

        // Defensa en profundidad: nunca insertar una curiosidad que tras resumir parezca noticia actual/hackeo/elecciones
        if (isDisallowedInCuriosities(article).disallowed) {
          discardedCuriosities += 1;
          discardReasonsCuriosities.push(`anti_noticia_post:${cat}`);
          continue;
        }

        if (article.category === "politica") {
          article.politics = sanitizePoliticsMetadata(unified.politics || article.politics, {
            sourceName: pickedEntry.source_name,
            sourceUrl: pickedEntry.canonical_url,
            sourceBias: pickedEntry.bias || "",
            fallbackType: pickedEntry.politics_type || "instituciones",
            headline: article.headline,
          });
          article.politics_type = article.politics.type;
        }

        const dual = validateDualModeWorker(unified, article, "normal") || buildDeterministicDualMode(article, "normal");
        if (dual) {
          article.explainer = dual.explainer;
          article.study = dual.study;
          storiesGenerated += 1;
        }

        const assignedVoice = VOICE_CATALOG[nextVoiceIdx % VOICE_CATALOG.length].id;
        nextVoiceIdx = (nextVoiceIdx + 1) % VOICE_CATALOG.length;
        article.voice_name = assignedVoice;

        try {
          const insertRes = await insertArticleIntoD1(env.DB, article);
          const changes = Number(insertRes?.meta?.changes ?? 1);
          if (changes > 0) {
            addedCuriosities += 1;
            curiositiesByCategory[article.category] = (curiositiesByCategory[article.category] || 0) + 1;
            curiositiesAddedDetails.push({
              id: article.id,
              category: article.category,
              category_label: article.category_label,
              headline: article.headline,
              source_name: article.source_name,
              source_url: article.source_url,
              source_tier: pickedEntry.source_tier,
            });
          } else {
            duplicateIgnored += 1;
          }
        } catch (err) {
          diag.insertErrors.push(`D1 curiosity insert: ${String(err?.message || err).slice(0, 90)}`);
        }
      } catch (err) {
        failedSources += 1;
        discardReasonsCuriosities.push(`err:${src.id}(${String(err?.message || "").slice(0, 28)})`);
      }
    }
  }

  const addedCount = newsAddedCount + addedCuriosities;

  const uniqueSample = (arr) => [...new Set(arr)].slice(0, 3).join("; ");
  if (!curiositiesOnly) {
    notes.push(`Nuevo de verdad=${addedBreakthrough}/${effectiveTargetBreakthrough} (descartadas=${discardedBreakthrough}${discardReasonsBreakthrough.length ? `: ${uniqueSample(discardReasonsBreakthrough)}` : ""})`);
    if (addedMajorGlobal > 0 || globalMajorCandidates.length > 0) {
      notes.push(`Major globales=${addedMajorGlobal}/${globalMajorCandidates.length}`);
    }
    notes.push(`Carril IA=${addedAi}/${effectiveTargetAi} (descartadas=${discardedAi}${discardReasonsAi.length ? `: ${uniqueSample(discardReasonsAi)}` : ""})`);
    notes.push(`Carril Política=${addedPolitics}/${effectiveTargetPolitics} (descartadas=${discardedPolitics}${discardReasonsPolitics.length ? `: ${uniqueSample(discardReasonsPolitics)}` : ""})`);
    notes.push(`Carril General=${addedGeneral}/${effectiveTargetGeneral} (descartadas=${discardedGeneral}${discardReasonsGeneral.length ? `: ${uniqueSample(discardReasonsGeneral)}` : ""})`);
  }
  if (effectiveIncludeCuriosities) {
    const curCatsStr = Object.entries(curiositiesByCategory)
      .map(([k, v]) => `${k}:${v}`)
      .join(",");
    notes.push(
      `Curiosidades=${addedCuriosities}/${remainingDailyCuriosityQuota} (${curCatsStr || "0"}; descartadas=${discardedCuriosities}${discardReasonsCuriosities.length ? `: ${uniqueSample(discardReasonsCuriosities)}` : ""})`
    );
  }
  if (republicationsRejected > 0) notes.push(`republicacion_vieja=${republicationsRejected}`);
  if (wrongDateSkipped > 0) notes.push(`fecha_no_ayer=${wrongDateSkipped}`);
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

  // Priority Gemini 24 kHz audio backfill for audio_level_queue, yesterday's news & newest pieces whenever free quota permits
  if (subreq.count < 40 && env.GEMINI_API_KEY) {
    try {
      const bf = await runGeminiAudioPriorityBackfill(env, 4);
      if (bf.generated > 0 || bf.quota_exhausted) {
        notes.push(`gemini_audio_bf=${bf.generated}${bf.upgraded_24k ? `(24k:${bf.upgraded_24k})` : ""}${bf.quota_exhausted ? " quota=429" : ""}`);
      }
    } catch {
      // Non-fatal
    }
  }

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

  const totalSourcesTried = selectedSources.length + curiositySourcesFetched;
  const totalCandidatesCount = candidates.length + curiosityCandidatesFound.length;

  let runStatus = "ok";
  if (addedCount > 0) {
    runStatus = diag.insertErrors.length > 0 ? "partial" : "ok";
  } else if (totalCandidatesCount > 0 && discardedBreakthrough + discardedAi + discardedPolitics + discardedGeneral + discardedCuriosities >= totalCandidatesCount && !fatalTracker.lastError && diag.aiErrors.length === 0) {
    runStatus = "no_new";
    notes.push("Filtro estricto descartó todas las candidatas (sin relleno)");
  } else if (totalCandidatesCount > 0) {
    // Había candidatas nuevas pero no se insertó ninguna: JAMÁS marcar "ok"
    runStatus = "error";
    if (!fatalTracker.lastError && diag.aiErrors.length === 0 && diag.parseRejects.length === 0 && diag.insertErrors.length === 0) {
      notes.push(
        !env.GEMINI_API_KEY && !env.AI
          ? "Sin modelo IA configurado (ni GEMINI_API_KEY ni binding AI)"
          : "Ninguna candidata superó el resumen/inserción"
      );
    }
  } else if (failedSources > 0 && failedSources === totalSourcesTried && totalSourcesTried > 0) {
    runStatus = "error";
    notes.push("Todas las fuentes RSS de esta tanda fallaron");
  } else if (imagesGenerated > 0 || storiesBackfilled > 0) {
    runStatus = "ok";
    notes.push("Sin artículos nuevos en estas fuentes; se convirtieron piezas 2D/Texto o imágenes pendientes");
  } else {
    runStatus = "no_new";
    notes.push("Sin artículos nuevos en las fuentes de esta tanda (ya estaban en D1)");
  }

  const details = `${notes.join(" | ")} · ${durationSec}s · fuentes=${totalSourcesTried} candidatas=${totalCandidatesCount} · subrequests=${subreq.count}/50 · pendientes_dual=${storiesPending}`;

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

  const summaryObj = {
    status: runStatus,
    trigger_source: triggerSource,
    scheduled_cron: scheduledCron || null,
    spain_today: spainToday,
    spain_yesterday: spainYesterday,
    started_at: startedAt,
    finished_at: finishedAt,
    added_count: addedCount,
    news_added_count: newsAddedCount,
    breakthroughs_added_count: addedBreakthrough,
    curiosities_added_count: addedCuriosities,
    curiosities_by_category: curiositiesByCategory,
    curiosities_added: curiositiesAddedDetails,
    curiosities_rejected: discardedCuriosities,
    curiosities_only: Boolean(curiositiesOnly),
    include_curiosities: Boolean(effectiveIncludeCuriosities),
    republications_rejected: republicationsRejected,
    wrong_date_skipped: wrongDateSkipped,
    diarias_yesterday_count: diariasYesterdayCount,
    diarias_three_day_count: diariasThreeDayCount,
    diarias_retry_added: diariasRetryAdded,
    diarias_window_used_days: diariasWindowUsedDays,
    diarias_low_volume_alert: Boolean(!curiositiesOnly && diariasYesterdayCount < 10),
    images_generated: imagesGenerated,
    images_pending: imagesPending,
    stories_generated: storiesGenerated,
    stories_backfilled: storiesBackfilled,
    stories_pending: storiesPending,
    details,
  };

  if (triggerSource === "cron") {
    if (!curiositiesOnly && diariasYesterdayCount < 10) {
      await sendLowVolumeDiariasAlertIfDue(env, { runResult: summaryObj, triggerSource }).catch((err) => {
        console.warn("[SWIPE ALERT] Error enviando alerta Gmail (<10 Diarias):", String(err?.message || err));
      });
    }
    await sendDailyRobotStatusEmailIfDue(env, { runResult: summaryObj, triggerSource }).catch(() => null);
  }

  return summaryObj;
}

async function sendLowVolumeDiariasAlertIfDue(env, { runResult, triggerSource }) {
  const spainDay = getSpainDateKey(new Date());
  const alertKey = `lowvol:${spainDay}`;
  const yCount = Number(runResult?.diarias_yesterday_count || 0);
  const d3Count = Number(runResult?.diarias_three_day_count || 0);
  const retryAdded = Number(runResult?.diarias_retry_added || 0);
  const detailsText = String(runResult?.details || "").slice(0, 700);
  const toTarget = String(env?.RECOMMENDATION_TO_EMAIL || "swipe.workers.fundator@gmail.com").trim();

  if (!String(env?.RESEND_API_KEY || "").trim()) {
    console.warn(
      `[SWIPE ALERT] Diarias bajo umbral (<10): ayer=${yCount}, ventana_3d=${d3Count}, reintento=+${retryAdded}, destino=${toTarget}. Motivo: RESEND_API_KEY no configurada. Causa: ${detailsText}`
    );
    return { sent: false, skipped: true, reason: "missing_resend_api_key", to: toTarget };
  }

  if (env.DB) {
    const existing = await env.DB.prepare("SELECT spain_day FROM robot_daily_emails WHERE spain_day = ? LIMIT 1")
      .bind(alertKey)
      .first();
    if (existing?.spain_day) {
      return { skipped: true, reason: "already_sent_today" };
    }
  }

  const subject = `[Swipe][ALERTA] Diarias < 10 piezas únicas (${yCount} ayer · ${spainDay})`;
  const text = [
    `ALERTA: El día ${runResult?.spain_yesterday || spainDay} tiene menos de 10 piezas únicas en Diarias.`,
    "",
    `Piezas únicas exactas de ayer (${runResult?.spain_yesterday || "-"}): ${yCount}`,
    `Piezas únicas en ventana ampliada de 3 días (fechas originales preservadas): ${d3Count}`,
    `Piezas rescatadas en el reintento automático (2–3 días): +${retryAdded}`,
    `Disparador: ${triggerSource}`,
    "",
    `Causa / diagnóstico técnico:`,
    detailsText || "-",
    "",
    "Coste mensual: 0 €/mes (Resend Free + Cloudflare Workers/D1 Free).",
  ].join("\n");

  const html = `<div style="font-family:system-ui,-apple-system,sans-serif;max-width:560px;margin:0 auto;padding:20px;color:#181617;background:#fff8f6;border-radius:14px;border:1px solid #f3c4bc;">
    <h2 style="margin:0 0 10px;color:#c93b4b;">Alerta Swipe · Diarias &lt; 10 piezas únicas</h2>
    <p style="margin:0 0 12px;font-size:14px;line-height:1.6;">
      El día <strong>${escMailHtml(runResult?.spain_yesterday || spainDay)}</strong> solo ha reunido <strong>${yCount}</strong> piezas únicas en Diarias.
    </p>
    <div style="background:#ffffff;padding:12px 14px;border-radius:10px;border:1px solid #e4ddd5;font-size:13px;line-height:1.7;margin-bottom:12px;">
      <strong>Exactas de ayer:</strong> ${yCount}<br />
      <strong>Ventana 3 días (fechas originales):</strong> ${d3Count}<br />
      <strong>Rescatadas en reintento 2–3 días:</strong> +${retryAdded}
    </div>
    <p style="margin:0;font-size:12px;color:#5a524d;line-height:1.6;">
      <strong>Causa / diagnóstico:</strong> ${escMailHtml(detailsText || "-")}
    </p>
  </div>`;

  const emailRes = await sendOwnerEmailViaResend(env, { subject, text, html });
  if (emailRes.sent && env.DB) {
    await env.DB.prepare(
      `INSERT OR REPLACE INTO robot_daily_emails (spain_day, sent_at, email_id, status, summary)
       VALUES (?, ?, ?, ?, ?)`
    )
      .bind(alertKey, new Date().toISOString(), emailRes.email_id || null, "sent", `ALERTA <10: ayer=${yCount}, 3d=${d3Count}, retry=+${retryAdded}`)
      .run();
  }
  return emailRes;
}

async function sendDailyRobotStatusEmailIfDue(env, { runResult, triggerSource }) {
  if (triggerSource !== "cron" || !env.DB || !String(env.RESEND_API_KEY || "").trim()) {
    return { skipped: true, reason: "not_due_or_missing_secret" };
  }

  const now = new Date();
  const spainDay = getSpainDateKey(now);
  const existing = await env.DB.prepare("SELECT spain_day FROM robot_daily_emails WHERE spain_day = ? LIMIT 1")
    .bind(spainDay)
    .first();
  if (existing?.spain_day) {
    return { skipped: true, reason: "already_sent_today" };
  }

  let totalArticles = 0;
  let latestArticleDate = "";
  let videoReady = 0;
  let textReady = 0;
  let fullAudioGemini = 0;
  let syncedCount = 0;
  let analyticsTodayUsers = 0;
  let analyticsTodayVisits = 0;
  let analyticsWeekUsers = 0;
  let analyticsWeekVisits = 0;
  let analyticsTopCountries = [];
  try {
    const totals = await env.DB.prepare(
      `SELECT
         COUNT(*) AS total_articles,
         MAX(published_at) AS latest_article_date,
         SUM(CASE WHEN explainer_data IS NOT NULL AND length(explainer_data) > 20 THEN 1 ELSE 0 END) AS video_diagrams_ready,
         SUM(CASE WHEN study_data IS NOT NULL AND length(study_data) > 20 THEN 1 ELSE 0 END) AS text_flashcards_ready
       FROM articles`
    ).first();
    totalArticles = Number(totals?.total_articles || 0);
    latestArticleDate = String(totals?.latest_article_date || "");
    videoReady = Number(totals?.video_diagrams_ready || 0);
    textReady = Number(totals?.text_flashcards_ready || 0);

    const gemRow = await env.DB.prepare(
      `SELECT COUNT(DISTINCT article_id) AS cnt
       FROM story_audio
       WHERE shot_id = 'full' AND provider = 'gemini' AND article_id != '__voice_preview__'`
    ).first();
    fullAudioGemini = Number(gemRow?.cnt || 0);

    const alignRow = await env.DB.prepare("SELECT COUNT(*) AS cnt FROM audio_alignments").first();
    syncedCount = Number(alignRow?.cnt || 0);

    const weekStartDay = getSpainDateKey(new Date(now.getTime() - 6 * 86_400_000));
    const [todayRow, weekRow, countryRows] = await Promise.all([
      env.DB.prepare(
        `SELECT COUNT(*) AS users, COALESCE(SUM(visits_count), 0) AS visits
         FROM site_analytics_visitors WHERE spain_day = ?`
      ).bind(spainDay).first(),
      env.DB.prepare(
        `SELECT COUNT(DISTINCT visitor_hash) AS users, COALESCE(SUM(visits_count), 0) AS visits
         FROM site_analytics_visitors WHERE spain_day >= ?`
      ).bind(weekStartDay).first(),
      env.DB.prepare(
        `SELECT country, COUNT(DISTINCT visitor_hash) AS users
         FROM site_analytics_visitors
         WHERE spain_day >= ?
         GROUP BY country
         ORDER BY users DESC
         LIMIT 5`
      ).bind(weekStartDay).all(),
    ]);
    analyticsTodayUsers = Number(todayRow?.users || 0);
    analyticsTodayVisits = Number(todayRow?.visits || 0);
    analyticsWeekUsers = Number(weekRow?.users || 0);
    analyticsWeekVisits = Number(weekRow?.visits || 0);
    analyticsTopCountries = (countryRows?.results || []).map((r) => `${r.country || "XX"}: ${Number(r.users || 0)}`);
  } catch {
    // Send email even if a secondary metric query fails
  }

  const lastWhenSpain = formatSpainTime(new Date(runResult?.finished_at || now));
  const lastStatus = String(runResult?.status || "ok");
  const added = Number(runResult?.added_count || 0);
  const detailsText = String(runResult?.details || "").slice(0, 500);
  const nextRunLabel = getNextScheduledSpainLabel(now);
  const pendingGemini = Math.max(0, totalArticles - fullAudioGemini);
  const countriesSummary = analyticsTopCountries.length ? analyticsTopCountries.join(", ") : "Sin datos aún";

  const subject = `[Swipe] Estado diario del robot · ${totalArticles} piezas (${spainDay})`;
  const text = [
    `Resumen diario del robot de Swipe (${spainDay}):`,
    "",
    `Piezas totales: ${totalArticles}`,
    `Última fecha de pieza: ${latestArticleDate || "-"}`,
    `Modo Vídeo (gráficas 2D): ${videoReady} / ${totalArticles}`,
    `Modo Texto (flashcards): ${textReady} / ${totalArticles}`,
    `Audio Gemini listo: ${fullAudioGemini} / ${totalArticles} (pendientes: ${pendingGemini})`,
    `Subtítulos sincronizados: ${syncedCount} / ${totalArticles}`,
    "",
    "Audiencia real (sin cookies ni IP en claro; NO son invocaciones):",
    `Hoy: ${analyticsTodayUsers} personas únicas · ${analyticsTodayVisits} visitas`,
    `Últimos 7 días: ${analyticsWeekUsers} personas únicas · ${analyticsWeekVisits} visitas`,
    `Países (7 días): ${countriesSummary}`,
    "",
    `Última ejecución: ${lastWhenSpain} · estado=${lastStatus} · +${added} piezas`,
    `Detalle: ${detailsText || "-"}`,
    `Próxima ejecución: ${nextRunLabel}`,
    "",
    "Coste mensual: 0 €/mes (Resend gratis + Cloudflare Workers/D1 Free).",
  ].join("\n");

  const html = `<div style="font-family:system-ui,-apple-system,sans-serif;max-width:560px;margin:0 auto;padding:20px;color:#181617;background:#faf8f5;border-radius:14px;border:1px solid #e4ddd5;">
    <h2 style="margin:0 0 12px;color:#ef5a6f;">Estado diario del robot · Swipe</h2>
    <div style="background:#ffffff;padding:14px 16px;border-radius:10px;border:1px solid #e4ddd5;font-size:14px;line-height:1.7;margin-bottom:14px;">
      <strong>Piezas totales:</strong> ${totalArticles}<br />
      <strong>Última fecha de pieza:</strong> ${escMailHtml(latestArticleDate || "-")}<br />
      <strong>Modo Vídeo (gráficas 2D):</strong> ${videoReady} / ${totalArticles}<br />
      <strong>Modo Texto (flashcards):</strong> ${textReady} / ${totalArticles}<br />
      <strong>Voz Gemini lista:</strong> ${fullAudioGemini} / ${totalArticles} (pendientes: ${pendingGemini})<br />
      <strong>Subtítulos sincronizados:</strong> ${syncedCount} / ${totalArticles}
    </div>
    <div style="background:#ffffff;padding:14px 16px;border-radius:10px;border:1px solid #e4ddd5;font-size:14px;line-height:1.7;margin-bottom:14px;">
      <strong style="color:#ef5a6f;">Audiencia real (sin cookies)</strong><br />
      <strong>Hoy:</strong> ${analyticsTodayUsers} personas únicas · ${analyticsTodayVisits} visitas<br />
      <strong>Últimos 7 días:</strong> ${analyticsWeekUsers} personas únicas · ${analyticsWeekVisits} visitas<br />
      <strong>Países (7 días):</strong> ${escMailHtml(countriesSummary)}
    </div>
    <p style="margin:0;font-size:13px;color:#5a524d;line-height:1.6;">
      <strong>Última ejecución:</strong> ${escMailHtml(lastWhenSpain)} · estado <code>${escMailHtml(lastStatus)}</code> · <strong>+${added}</strong> piezas<br />
      <strong>Detalle:</strong> ${escMailHtml(detailsText || "-")}<br />
      <strong>Próxima ejecución:</strong> ${escMailHtml(nextRunLabel)}
    </p>
    <p style="margin:14px 0 0;font-size:12px;color:#7d7570;">
      Coste mensual: 0 €/mes · Este informe sustituye el panel eliminado de Ajustes.
    </p>
  </div>`;

  const emailRes = await sendOwnerEmailViaResend(env, { subject, text, html });
  if (emailRes.sent) {
    await env.DB.prepare(
      `INSERT OR REPLACE INTO robot_daily_emails (spain_day, sent_at, email_id, status, summary)
       VALUES (?, ?, ?, ?, ?)`
    )
      .bind(spainDay, new Date().toISOString(), emailRes.email_id || null, "sent", `${totalArticles} piezas · +${added} · ${lastStatus}`)
      .run();
  }
  return emailRes;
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
  const prioritySourceId = String(url.searchParams.get("priority_source") || "").trim();
  const catchupRaw = String(url.searchParams.get("include_major_catchup") || "").trim().toLowerCase();
  const includeMajorCatchup = catchupRaw === "1" || catchupRaw === "true";
  const curOnlyRaw = String(url.searchParams.get("curiosities_only") || "").trim().toLowerCase();
  const curiositiesOnly = curOnlyRaw === "1" || curOnlyRaw === "true";
  const incCurRaw = String(url.searchParams.get("include_curiosities") || "").trim().toLowerCase();
  const includeCuriosities = curiositiesOnly ? true : incCurRaw === "0" || incCurRaw === "false" ? false : true;
  const curiosityCategories = parseListParam(url.searchParams.get("categories"));
  const result = await executeScheduledPipeline(env, {
    triggerSource: "manual",
    scheduledCron: null,
    origin: url.origin,
    prioritySourceId,
    includeMajorCatchup,
    includeCuriosities,
    curiositiesOnly,
    curiosityCategories,
  });
  return jsonResponse(result, 200);
}

async function handleRegenerateRecent(request, env) {
  if (env.CRON_SECRET) {
    const authHeader = request.headers.get("Authorization") || "";
    if (!constantTimeEqual(authHeader, `Bearer ${env.CRON_SECRET}`)) {
      return jsonResponse({ error: "unauthorized" }, 401);
    }
  }
  if (!env.DB) return jsonResponse({ error: "db_not_connected" }, 503);
  const url = new URL(request.url);
  await ensureDbInitialized(env, url.origin);
  const rawLimit = Number.parseInt(url.searchParams.get("limit") || "5", 10);
  const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(8, rawLimit)) : 5;
  const idsParam = (url.searchParams.get("ids") || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, 8);
  const showcaseIds = new Set([...Object.keys(CURATED_SHOWCASE_DUAL_MODE), ...CURATED_POLITICS_IDS]);
  const subreq = { count: 0, limit: 28 };
  const fatalTracker = { consecutiveFatal: 0, lastError: "" };

  let rawRows = [];
  if (idsParam.length > 0) {
    const placeholders = idsParam.map(() => "?").join(",");
    const rowsRes = await env.DB.prepare(
      `SELECT * FROM articles WHERE id IN (${placeholders})`
    )
      .bind(...idsParam)
      .all();
    const byId = new Map((rowsRes.results || []).map((r) => [r.id, r]));
    rawRows = idsParam.map((id) => byId.get(id)).filter(Boolean);
  } else {
    const rowsRes = await env.DB.prepare(
      `SELECT * FROM articles ORDER BY published_at DESC, created_at DESC LIMIT ?`
    )
      .bind(limit + 8)
      .all();
    rawRows = rowsRes.results || [];
  }

  // Never overwrite curated rev-8 showcases
  const candidates = rawRows
    .filter((r) => !showcaseIds.has(r.id))
    .slice(0, idsParam.length > 0 ? idsParam.length : limit);

  const updated = [];
  for (const row of candidates) {
    const art = normalizeArticleRecord(row);
    if (!art) continue;

    let rawTitle = art.headline;
    let excerpt = `${(art.summary_beats || []).join(" ")} ${art.takeaway || ""}`;
    let ghSource = "stored";
    const ghMatch = String(art.source_url || "").match(
      /^https:\/\/github\.com\/([^/]+)\/([^/]+)\/releases\/tag\/([^/?#]+)$/i
    );
    if (ghMatch && subreq.count < subreq.limit - 3) {
      const [, owner, repo, tag] = ghMatch;
      const cleanSrc = String(art.source_name || repo).replace(/\s*\(Releases\)\s*/i, "").trim();
      // 1) Try releases.atom first (no GitHub REST API rate limit on Cloudflare Workers IPs!)
      try {
        const atomRes = await countedFetch(
          `https://github.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/releases.atom`,
          {
            headers: { Accept: "application/atom+xml,application/xml,*/*", "User-Agent": USER_AGENT },
            signal: AbortSignal.timeout(8_000),
          },
          subreq
        );
        if (atomRes.ok) {
          const atomXml = await atomRes.text();
          const entries = atomXml.match(/<entry[\s>][\s\S]*?<\/entry>/gi) || [];
          const targetSuffix = `/releases/tag/${tag.toLowerCase()}`;
          for (const block of entries) {
            const href = extractAtomHref(block).toLowerCase();
            if (!href.endsWith(targetSuffix)) continue;
            const entryTitle = stripXmlText(extractXmlTag(block, ["title"]), 160) || tag;
            rawTitle = normalizeText(entryTitle).includes(normalizeText(cleanSrc))
              ? entryTitle
              : `${cleanSrc} ${entryTitle}`;
            const rawBody = extractXmlTag(block, ["content", "summary"]);
            const highSignal = extractHighSignalExcerpt(rawBody, 1800);
            if (highSignal) {
              excerpt = highSignal;
              ghSource = "atom";
            }
            break;
          }
        }
      } catch {
        // Fall through to GitHub REST API
      }
      // 2) Fallback: GitHub REST API if tag wasn't in latest 10 Atom entries
      if (ghSource === "stored" && subreq.count < subreq.limit - 3) {
        try {
          const ghRes = await countedFetch(
            `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/releases/tags/${encodeURIComponent(tag)}`,
            {
              headers: { Accept: "application/vnd.github+json", "User-Agent": USER_AGENT },
              signal: AbortSignal.timeout(8_000),
            },
            subreq
          );
          if (ghRes.ok) {
            const rel = await ghRes.json();
            const relName = String(rel?.name || rel?.tag_name || tag).trim();
            rawTitle = normalizeText(relName).includes(normalizeText(cleanSrc))
              ? relName
              : `${cleanSrc} ${relName}`;
            const highSignal = extractHighSignalExcerpt(rel?.body || "", 1800);
            if (highSignal) {
              excerpt = highSignal;
              ghSource = "api";
            }
          }
        } catch {
          // Keep stored text if GitHub API is unreachable
        }
      }
    }

    const entry = {
      raw_title: rawTitle,
      canonical_url: art.canonical_url,
      excerpt,
      published_at: art.published_at,
      source_name: art.source_name,
      category: art.category,
      category_label: art.category_label,
    };
    const unified = await generateUnifiedArticleAndDualMode(entry, env, null, fatalTracker, art.category === "ia" ? "ia" : "general", subreq);
    if (!unified) continue;
    const modelUsed = unified._model || "";
    const nextBeats = Array.isArray(unified.summary_beats) && unified.summary_beats.length >= 3
      ? unified.summary_beats.map((b) => sanitizeSpeechText(b)).filter(Boolean).slice(0, 4)
      : art.summary_beats;
    const nextHeadline = String(unified.headline || rawTitle || art.headline).trim().slice(0, 78);
    const nextTakeaway = String(unified.takeaway || art.takeaway).trim();
    const nextArt = { ...art, story: null, headline: nextHeadline, summary_beats: nextBeats, takeaway: nextTakeaway };
    const dual = validateDualModeWorker(unified, nextArt, "normal") || buildDeterministicDualMode(nextArt, "normal");
    if (!dual) continue;

    await env.DB.prepare(
      `UPDATE articles SET headline = ?, summary_beats = ?, takeaway = ?, voice_script = ?, explainer_data = ?, study_data = ?, has_explainer = 1 WHERE id = ?`
    )
      .bind(
        nextHeadline,
        JSON.stringify(nextBeats),
        nextTakeaway,
        buildFullExplainerScript(dual.explainer),
        JSON.stringify(dual.explainer),
        JSON.stringify(dual.study),
        art.id
      )
      .run();
    // Drop stale cached audio so playback always matches the regenerated script.
    await env.DB.prepare("DELETE FROM story_audio WHERE article_id = ?").bind(art.id).run();
    updated.push({
      id: art.id,
      model: modelUsed,
      gh_source: ghSource,
      headline: nextHeadline,
      beats: nextBeats,
      beat0: nextBeats[0],
      voice0: dual.explainer.scenes[0]?.voice_text,
      takeaway: nextTakeaway,
      source_url: art.source_url,
    });
  }

  return jsonResponse({
    ok: true,
    count: updated.length,
    subrequests: subreq.count,
    gemini_last_error: fatalTracker.lastError || "",
    updated,
  });
}

const PHOTO_STOPWORDS = new Set([
  "como", "para", "sobre", "entre", "desde", "hasta", "contra", "hacia", "segun",
  "todo", "toda", "todos", "todas", "este", "esta", "estos", "estas", "aqui",
  "pero", "porque", "cuando", "donde", "quien", "cual", "puede", "pueden",
  "hace", "hacen", "hecho", "sido", "estan", "tiene", "tienen", "nuevo",
  "nueva", "nuevos", "nuevas", "mejor", "peor", "mas", "menos", "solo", "antes",
  "despues", "ahora", "hoy", "ayer", "anos", "meses", "dias", "horas", "vida",
  "mundo", "datos", "guia", "clave", "historia", "ciencia", "salud", "estudios",
  "tecnologia", "explica", "revela", "muestra", "descubre", "ayuda", "llega",
  "lanza", "presenta", "cambios", "cambia", "cambiar", "funciona", "funcionan",
  "usar", "crear", "hacer", "ver", "saber", "tener", "parte", "partes", "forma",
  "paso", "pasos", "nivel", "tipo", "tipos", "real", "reales", "final", "primera",
  "primer", "segundo", "tercer", "millones", "miles", "ciento", "porciento",
  "the", "and", "for", "with", "from", "that", "this", "what", "how", "why", "new",
  "into", "over", "under", "after", "before", "about", "more", "less", "your",
]);

const PHOTO_SKIP_TOPICS = /\b(antigravity\s+cli|gemini\s+helium|model\s+specializer|qubot|microduck|codex|changelog|release\s+notes|api\s+de\s+gemini|cuota\s+gratuita|tarifas?\s+api|post-entrenamiento|norma\s+europea|cuidado\s+para\s+cuidadores|a[nñ]o\s+en\s+revisi[oó]n|mejores\s+libros|lo\s+mejor\s+de\s+la\s+m[uú]sica|ron\s+johnson|paradoja\s+del\s+estudio|efecto\s+generaci[oó]n|intercalado|alergia\s+a\s+la\s+carne|supervisi[oó]n\s+humana|avalanche|avalancha\s+de\s+la\s+ia|caminar\s+solo)\b/i;

function extractPhotoSubjectQueries(article) {
  const headline = String(article?.headline || "").trim();
  const hay = `${headline} ${(Array.isArray(article?.tags) ? article.tags.join(" ") : "")}`.trim();

  // Skip software release/changelog/abstract items that should use logos/diagrams instead of Wikipedia photos
  if (PHOTO_SKIP_TOPICS.test(headline)) return [];

  // Exact high-signal subjects where Wikipedia titles are unambiguous (checked BEFORE generic extraction)
  const exactMap = [
    [/\b101955\s*bennu\b|\bbennu\b/i, ["101955 Bennu"]],
    [/\bhaumea\b/i, ["Haumea (planeta enano)", "Haumea"]],
    [/\btard[ií]grado/i, ["Tardigrada"]],
    [/\bpiedra\s+(?:de\s+)?rosetta\b/i, ["Piedra de Rosetta", "Rosetta Stone"]],
    [/\bvoynich\b/i, ["Manuscrito Voynich"]],
    [/\bngc\s*2264\b/i, ["NGC 2264"]],
    [/\bgaia\b.*(estrell|galax|misi[oó]n|via\s*lactea|vía\s*láctea)/i, ["Gaia (sonda espacial)"]],
    [/\bchandra\b/i, ["Observatorio de rayos X Chandra"]],
    [/\bhubble\b/i, ["Telescopio espacial Hubble"]],
    [/\bjames\s*webb\b|\bwebb\b/i, ["Telescopio espacial James Webb"]],
    [/\bosiris-?rex\b/i, ["OSIRIS-REx"]],
    [/\bmars\s+odyssey\b|\bcuriosidad\b.*marte|\bmarte\b/i, ["Marte (planeta)"]],
    [/\balan\s+turing\b/i, ["Alan Turing"]],
    [/\banticitera\b/i, ["Mecanismo de Anticitera"]],
    [/\bbiblioteca\s+de\s+alejandr[ií]a\b/i, ["Biblioteca de Alejandría"]],
    [/\bruta\s+de\s+la\s+seda\b/i, ["Ruta de la Seda"]],
    [/\bimprenta\b/i, ["Imprenta"]],
    [/\bfosa\s+de\s+las\s+marianas\b/i, ["Fosa de las Marianas"]],
    [/\bcintur[oó]n\s+de\s+fuego\b/i, ["Cinturón de Fuego del Pacífico"]],
    [/\bcorriente\s+del\s+golfo\b/i, ["Corriente del Golfo"]],
    [/\br[ií]o\s+amazonas\b/i, ["Río Amazonas"]],
    [/\btour\s+de\s+france\b|\btour\s+de\s+francia\b/i, ["Tour de Francia"]],
    [/\bmarat[oó]n\b/i, ["Maratón"]],
    [/\bsilbo\s+gomero\b/i, ["Silbo gomero"]],
    [/\bg[oö]del\b/i, ["Teoremas de incompletitud de Gödel"]],
    [/\bfibonacci\b/i, ["Leonardo de Pisa"]],
    [/\bstradivarius\b/i, ["Stradivarius"]],
    [/\bkuleshov\b/i, ["Efecto Kuleshov"]],
    [/\bzeigarnik\b/i, ["Efecto Zeigarnik"]],
    [/\bbarco\s+de\s+teseo\b/i, ["Barco de Teseo"]],
    [/\bestoicismo\b/i, ["Estoicismo"]],
    [/\bexistencialismo\b/i, ["Existencialismo"]],
    [/\bbanco\s+central\s+europeo\b|\becb\b/i, ["Banco Central Europeo"]],
    [/\breserva\s+federal\b/i, ["Sistema de la Reserva Federal"]],
    [/\bfmi\b/i, ["Fondo Monetario Internacional"]],
    [/\bant[aá]rtida\b|\bant[aá]rtico\b/i, ["Antártida"]],
    [/\bhexenturm\b/i, ["Torre de las brujas"]],
    [/\bri[nñ]ones?\b/i, ["Riñón"]],
    [/\bhuesos?\b/i, ["Hueso"]],
    [/\bvolc[aá]n|\berupci[oó]n\s+volc[aá]nica/i, ["Volcán"]],
    [/\bj[uú]piter\b/i, ["Júpiter (planeta)"]],
    [/\bsaturno\b/i, ["Saturno (planeta)"]],
    [/\bluna\b/i, ["Luna"]],
    [/\baurora\s+boreal/i, ["Aurora polar"]],
    [/\bpir[aá]mide/i, ["Pirámides de Egipto"]],
    [/\bcrispr\b/i, ["CRISPR"]],
    [/\badn\b/i, ["ADN"]],
    [/\bmitocondri/i, ["Mitocondria"]],
    [/\bneurona|\bneuronal/i, ["Neurona"]],
    [/\bcerebro|\bcerebral/i, ["Cerebro humano"]],
    [/\bagujero\s+negro/i, ["Agujero negro"]],
    [/\bcaf[eé]\b/i, ["Café"]],
    [/\bsue[nñ]o\b|\bdormir\b|\bcircadiano|\bmelatonina/i, ["Sueño"]],
    [/\bcoraz[oó]n\b/i, ["Corazón humano"]],
    [/\bglaciar/i, ["Glaciar"]],
    [/\boc[eé]ano\b/i, ["Océano"]],
    [/\bterremoto|\bsismo/i, ["Terremoto"]],
    [/\bhurac[aá]n/i, ["Ciclón tropical"]],
    [/\bbosque|\b[aá]rbol/i, ["Bosque"]],
    [/\bantibiotic|\bantibi[oó]tico/i, ["Antibiótico"]],
    [/\bvacuna/i, ["Vacuna"]],
    [/\bdune\b/i, ["Dune (película de 2021)"]],
    [/\bspotify\b/i, ["Spotify"]],
    [/\bnature\b/i, ["Nature"]],
    [/\bguerra\s+fr[ií]a\b/i, ["Guerra Fría"]],
    [/\bjuego\s+de\s+guerra|\bjuegos\s+de\s+guerra/i, ["Juego de guerra"]],
    [/\basteroide/i, ["Asteroide"]],
    [/\beinstein\b/i, ["Albert Einstein"]],
    [/\bnewton\b/i, ["Isaac Newton"]],
    [/\btesla\b/i, ["Nikola Tesla"]],
    [/\bchina\b/i, ["República Popular China"]],
    [/\bhollywood\b/i, ["Hollywood"]],
    [/\bandroid\b/i, ["Android"]],
  ];
  for (const [rx, qs] of exactMap) {
    if (rx.test(hay)) return qs;
  }

  // Fallback: ONLY multi-word capitalized proper noun phrases (strictly avoids random single words/years)
  const BRAND_ONLY = new Set(["google", "gemini", "openai", "chatgpt", "anthropic", "claude", "meta", "llama", "apple", "iphone", "microsoft", "github", "nvidia", "cloudflare", "huggingface", "amazon", "deepseek", "ee", "uu"]);
  const words = headline
    .replace(/[«»"'“”()[\]:;,.!?¿¡—–]/g, " ")
    .split(/\s+/)
    .filter(Boolean);

  const properPhrases = [];
  let buf = [];
  for (let i = 0; i < words.length; i += 1) {
    const w = words[i];
    const norm = normalizeText(w);
    const isYearOrNum = /^\d+$/.test(w);
    const isCap = /^[A-ZÁÉÍÓÚÜÑ][a-záéíóúüñ0-9-]+$/.test(w);
    if (isCap && !isYearOrNum && !PHOTO_STOPWORDS.has(norm) && !BRAND_ONLY.has(norm)) {
      buf.push(w);
    } else if (buf.length > 0) {
      properPhrases.push(buf.join(" "));
      buf = [];
    }
  }
  if (buf.length > 0) properPhrases.push(buf.join(" "));

  const queries = [];
  for (const ph of properPhrases) {
    if (ph.split(/\s+/).length >= 2 && ph.length >= 8 && !queries.includes(ph)) {
      queries.push(ph);
      if (queries.length >= 1) break;
    }
  }
  return queries;
}

async function queryWikipediaPhoto(lang, queryText, subreq) {
  const host = lang === "en" ? "en.wikipedia.org" : "es.wikipedia.org";
  const apiUrl =
    `https://${host}/w/api.php?action=query&generator=search&gsrsearch=${encodeURIComponent(queryText)}` +
    `&gsrnamespace=0&gsrlimit=4&prop=pageimages&piprop=thumbnail&pithumbsize=720&format=json&origin=*`;
  if (subreq) subreq.count += 1;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 4500);
  try {
    const res = await fetch(apiUrl, {
      signal: controller.signal,
      headers: {
        "User-Agent": "SwipeApp/1.0 (https://swipe.lu-cor-ira.workers.dev)",
        Accept: "application/json",
      },
    });
    if (!res.ok) return null;
    const data = await res.json();
    const pages = Object.values(data?.query?.pages || {});
    if (pages.length === 0) return null;
    pages.sort((a, b) => Number(a?.index || 99) - Number(b?.index || 99));

    const qTokens = normalizeText(queryText)
      .split(/\s+/)
      .filter((t) => t.length >= 4 && !PHOTO_STOPWORDS.has(t));

    const BAD_IMG_RE = /(?:_logo|logo_|flag_of_|coat_of_arms|escudo|bandera|icon|map_|_map|mapa_|diagram|chart|graph|stamp|sello|signature|firma|emblem|symbol|disambig|question_book|commons-logo|wikimedia-logo|placeholder|blank|gifanimation)/i;

    for (const pg of pages) {
      const thumb = pg?.thumbnail;
      const rawSrc = String(thumb?.source || "").trim();
      const title = String(pg?.title || "").trim();
      if (!rawSrc) continue;
      // Strip Wikipedia tracking query params (?utm_source=...) for cleaner cache keys
      let src = rawSrc;
      let fileName = "";
      try {
        const parsed = new URL(rawSrc);
        parsed.search = "";
        src = parsed.toString();
        fileName = decodeURIComponent(parsed.pathname.split("/").pop() || "");
      } catch {
        continue;
      }
      if (!isAllowedRealPhotoUrl(src)) continue;
      if (BAD_IMG_RE.test(fileName) || BAD_IMG_RE.test(title)) continue;

      const w = Number(thumb?.width || 0);
      const h = Number(thumb?.height || 0);
      if (w < 200 || h < 120) continue;
      const ratio = w / h;
      if (ratio < 0.45 || ratio > 2.6) continue;

      // Strict match: reject bare year titles and require ALL meaningful query tokens to appear in title+filename!
      if (/^\d{4}$/.test(title.trim())) continue;
      const matchHay = normalizeText(`${title} ${fileName}`);
      const tokenHit =
        qTokens.length === 0 ||
        qTokens.every((tok) => matchHay.includes(tok) || (tok.length >= 5 && matchHay.includes(tok.slice(0, 5))));
      if (!tokenHit) continue;
      // Avoid accent-mismatch towns like "Chiná" for "China"
      if (qTokens.length === 1 && normalizeText(title) === qTokens[0] && title.toLowerCase() !== queryText.toLowerCase().trim()) {
        continue;
      }

      return {
        photo_url: buildRealPhotoProxyPath(src),
        photo_credit: `Wikipedia (${lang.toUpperCase()}) · ${title}`.slice(0, 58),
        photo_title: title,
        photo_source: `wikipedia-${lang}`,
      };
    }
    return null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchRealSubjectPhoto(article, subreq = null) {
  const rssImg = String(article?.rss_image_url || "").trim();
  if (rssImg && isAllowedRealPhotoUrl(rssImg)) {
    return {
      photo_url: buildRealPhotoProxyPath(rssImg),
      photo_credit: `Fuente: ${String(article?.source_name || "Oficial").slice(0, 38)}`,
      photo_source: "rss",
    };
  }

  const queries = extractPhotoSubjectQueries(article);
  if (queries.length === 0) return null;

  for (const q of queries) {
    const esHit = await queryWikipediaPhoto("es", q, subreq);
    if (esHit) return esHit;
  }
  const firstQ = queries[0];
  if (firstQ) {
    const enHit = await queryWikipediaPhoto("en", firstQ, subreq);
    if (enHit) return enHit;
  }
  return null;
}

function applyRealPhotoToExplainer(explainer, realPhoto) {
  if (!explainer || !Array.isArray(explainer.scenes) || explainer.scenes.length === 0) return false;
  explainer.photo_checked = true;
  explainer.photo_v = 3;
  const scenes = explainer.scenes;

  if (!realPhoto?.photo_url) {
    // Cleanly remove any stale proxy photo from earlier passes so zero wrong photos remain
    for (const sc of scenes) {
      if (!sc || typeof sc !== "object") continue;
      if (String(sc.photo_url || "").startsWith("/api/real-photo")) {
        delete sc.photo_url;
        delete sc.photo_credit;
      }
      if (sc.diagram_type === "escena-imagen" && String(sc.image_url || "").startsWith("/api/real-photo")) {
        sc.diagram_type = "cierre";
        sc.image_url = "";
        sc.badge = "Idea clave";
      }
    }
    return false;
  }

  const firstSc = scenes[0];
  if (firstSc && typeof firstSc === "object") {
    firstSc.photo_url = realPhoto.photo_url;
    firstSc.photo_credit = realPhoto.photo_credit || "Wikimedia / Wikipedia";
  }

  const lastSc = scenes[scenes.length - 1];
  if (lastSc && typeof lastSc === "object") {
    lastSc.photo_url = realPhoto.photo_url;
    lastSc.photo_credit = realPhoto.photo_credit || "Wikimedia / Wikipedia";
    // Upgrade plain closing card or old AI image scene to the verified real subject photo!
    if (lastSc.diagram_type === "cierre" || lastSc.diagram_type === "escena-imagen") {
      lastSc.diagram_type = "escena-imagen";
      lastSc.image_url = realPhoto.photo_url;
      lastSc.badge = "Imagen real";
    }
  }
  return true;
}

const ALLOWED_REAL_PHOTO_CONTENT_TYPES = new Set([
  "image/jpeg",
  "image/jpg",
  "image/png",
  "image/webp",
  "image/avif",
]);

function sniffRealPhotoContentType(bytes) {
  if (!bytes || bytes.length < 12) return "";
  // Reject SVG/XML payloads disguised as generic binary
  const headAscii = String.fromCharCode(...bytes.slice(0, Math.min(32, bytes.length))).trim().toLowerCase();
  if (headAscii.startsWith("<svg") || headAscii.startsWith("<?xml")) return "";
  // PNG: 89 50 4E 47
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return "image/png";
  // JPEG: FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  // WebP: RIFF....WEBP
  if (
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return "image/webp";
  }
  // AVIF: ....ftypavif / ....ftypavis
  if (
    bytes[4] === 0x66 &&
    bytes[5] === 0x74 &&
    bytes[6] === 0x79 &&
    bytes[7] === 0x70 &&
    bytes[8] === 0x61 &&
    bytes[9] === 0x76 &&
    bytes[10] === 0x69 &&
    (bytes[11] === 0x66 || bytes[11] === 0x73)
  ) {
    return "image/avif";
  }
  return "";
}

async function handleRealPhotoProxy(request, env, ctx, url) {
  const target = String(url.searchParams.get("u") || "").trim();
  if (!target || !isAllowedRealPhotoUrl(target)) {
    return jsonResponse({ error: "photo_host_not_allowed" }, 403);
  }

  const cache = typeof caches !== "undefined" && caches?.default ? caches.default : null;
  const cacheReq = new Request(url.toString(), { method: "GET" });
  if (cache) {
    const cached = await cache.match(cacheReq);
    if (cached) return cached;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 7000);
  try {
    const upstream = await fetch(target, {
      signal: controller.signal,
      headers: {
        "User-Agent": "SwipeApp/1.0 (https://swipe.lu-cor-ira.workers.dev)",
        Accept: "image/avif,image/webp,image/jpeg,image/png,*/*;q=0.8",
      },
    });
    if (!upstream.ok) {
      return jsonResponse({ error: "photo_upstream_failed", status: upstream.status }, 502);
    }
    const rawCt = String(upstream.headers.get("Content-Type") || "").split(";")[0].trim().toLowerCase();
    if (rawCt.includes("svg")) {
      return jsonResponse({ error: "photo_invalid_content_type", content_type: rawCt }, 415);
    }
    const buf = await upstream.arrayBuffer();
    if (!buf || buf.byteLength < 256 || buf.byteLength > 8 * 1024 * 1024) {
      return jsonResponse({ error: "photo_invalid_size" }, 415);
    }
    let resolvedCt = "";
    if (ALLOWED_REAL_PHOTO_CONTENT_TYPES.has(rawCt)) {
      resolvedCt = rawCt === "image/jpg" ? "image/jpeg" : rawCt;
    } else if (!rawCt || rawCt === "application/octet-stream" || rawCt === "binary/octet-stream") {
      // Some CDNs (e.g. blog.google / storage.googleapis.com) serve .webp images as application/octet-stream
      resolvedCt = sniffRealPhotoContentType(new Uint8Array(buf));
    }
    if (!resolvedCt || !ALLOWED_REAL_PHOTO_CONTENT_TYPES.has(resolvedCt)) {
      return jsonResponse({ error: "photo_invalid_content_type", content_type: rawCt }, 415);
    }
    const resp = new Response(buf, {
      status: 200,
      headers: {
        "Content-Type": resolvedCt,
        "Cache-Control": "public, max-age=604800, immutable",
        "X-Content-Type-Options": "nosniff",
        "X-Swipe-Photo-Source": new URL(target).hostname,
      },
    });
    if (cache && ctx?.waitUntil) {
      ctx.waitUntil(cache.put(cacheReq, resp.clone()));
    }
    return resp;
  } catch (err) {
    return jsonResponse({ error: "photo_fetch_error", message: String(err?.message || err).slice(0, 120) }, 502);
  } finally {
    clearTimeout(timer);
  }
}

async function handleEnrichPhotos(request, env) {
  if (env.CRON_SECRET) {
    const authHeader = request.headers.get("Authorization") || "";
    if (!constantTimeEqual(authHeader, `Bearer ${env.CRON_SECRET}`)) {
      return jsonResponse({ error: "unauthorized" }, 401);
    }
  }
  if (!env.DB) return jsonResponse({ error: "db_not_connected" }, 503);

  const url = new URL(request.url);
  await ensureDbInitialized(env, url.origin);

  // Curated verified Wikimedia Commons replacements for sleep & brain articles (no koala / Merck building)
  if (url.searchParams.get("fix_specific") === "1") {
    const SPECIFIC_PHOTOS = {
      "salud-ritmo-circadiano-reloj-biologico": {
        url: "https://thumb.wikimedia.org/wikipedia/commons/thumb/8/80/Suprachiasmatic_Nucleus.jpg/960px-Suprachiasmatic_Nucleus.jpg",
        credit: "Wikipedia · Núcleo supraquiasmático (reloj circadiano)",
      },
      "salud-melatonina-uso-prolongado-corazon": {
        url: "https://thumb.wikimedia.org/wikipedia/commons/thumb/4/4d/Sleep_Stage_REM.png/960px-Sleep_Stage_REM.png",
        credit: "Wikipedia · Polisomnografía sueño REM",
      },
      "mit-codigo-neuronal-comun-21-idiomas": {
        url: "https://thumb.wikimedia.org/wikipedia/commons/thumb/b/b3/Connectome.jpg/960px-Connectome.jpg",
        credit: "NIH / Wikimedia · Conectoma cerebral",
      },
      "guardian-multilinguismo-rejuvenece-cerebro": {
        url: "https://thumb.wikimedia.org/wikipedia/commons/thumb/b/b3/Connectome.jpg/960px-Connectome.jpg",
        credit: "NIH / Wikimedia · Conectoma cerebral",
      },
      "salud-nih-depresion-hipocampo-memoria": {
        url: "https://thumb.wikimedia.org/wikipedia/commons/thumb/b/b3/Connectome.jpg/960px-Connectome.jpg",
        credit: "NIH / Wikimedia · Conectoma cerebral",
      },
      "psicologia-sesgo-de-confirmacion-decisiones": {
        url: "https://thumb.wikimedia.org/wikipedia/commons/thumb/b/b3/Connectome.jpg/960px-Connectome.jpg",
        credit: "NIH / Wikimedia · Conectoma cerebral",
      },
    };
    const updated = [];
    for (const [id, info] of Object.entries(SPECIFIC_PHOTOS)) {
      const row = await env.DB.prepare("SELECT explainer_data FROM articles WHERE id = ? LIMIT 1").bind(id).first();
      if (!row?.explainer_data) continue;
      const exp = safeJsonParse(row.explainer_data, null);
      if (!exp?.scenes?.length) continue;
      const proxied = `/api/real-photo?u=${encodeURIComponent(info.url)}`;
      exp.scenes = exp.scenes.map((sc) =>
        sc && sc.photo_url ? { ...sc, photo_url: proxied, photo_credit: info.credit, photo_v: 3 } : sc
      );
      if (!exp.scenes[0]?.photo_url && exp.scenes[0]) {
        exp.scenes[0] = { ...exp.scenes[0], photo_url: proxied, photo_credit: info.credit, photo_v: 3 };
      }
      exp.photo_v = 3;
      await env.DB.prepare("UPDATE articles SET explainer_data = ? WHERE id = ?")
        .bind(JSON.stringify(exp), id)
        .run();
      updated.push({ id, credit: info.credit });
    }
    return jsonResponse({ ok: true, mode: "fix_specific", updated_count: updated.length, updated });
  }

  const rawLimit = Number.parseInt(url.searchParams.get("limit") || "8", 10);
  const batchLimit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(12, rawLimit)) : 8;
  const force = url.searchParams.get("force") === "1";

  const rowsRes = await env.DB.prepare(
    force
      ? `SELECT id, headline, tags, source_name, explainer_data FROM articles WHERE explainer_data IS NOT NULL AND length(explainer_data) > 20 ORDER BY published_at DESC, created_at DESC LIMIT ?`
      : `SELECT id, headline, tags, source_name, explainer_data FROM articles WHERE explainer_data IS NOT NULL AND length(explainer_data) > 20 AND explainer_data NOT LIKE '%"photo_v":3%' ORDER BY published_at DESC, created_at DESC LIMIT ?`
  )
    .bind(batchLimit)
    .all();

  const rows = rowsRes.results || [];
  const subreq = { count: 0 };
  let checked = 0;
  let attached = 0;
  let skippedNoMatch = 0;
  const samples = [];

  for (const row of rows) {
    if (subreq.count >= 38) break;
    const explainer = safeJsonParse(row.explainer_data, null);
    if (!explainer?.scenes?.length) {
      continue;
    }
    const tags = safeJsonParse(row.tags, []);
    const realPhoto = await fetchRealSubjectPhoto(
      { id: row.id, headline: row.headline, tags, source_name: row.source_name },
      subreq
    );
    const didAttach = applyRealPhotoToExplainer(explainer, realPhoto);
    await env.DB.prepare("UPDATE articles SET explainer_data = ? WHERE id = ?")
      .bind(JSON.stringify(explainer), row.id)
      .run();
    checked += 1;
    if (didAttach) {
      attached += 1;
      samples.push({ id: row.id, credit: realPhoto.photo_credit, source: realPhoto.photo_source });
    } else {
      skippedNoMatch += 1;
    }
  }

  const [remRow, totalWithPhotoRow] = await Promise.all([
    env.DB.prepare(
      `SELECT COUNT(*) AS cnt FROM articles WHERE explainer_data IS NOT NULL AND length(explainer_data) > 20 AND explainer_data NOT LIKE '%"photo_v":3%'`
    ).first(),
    env.DB.prepare(
      `SELECT COUNT(*) AS cnt FROM articles WHERE explainer_data LIKE '%/api/real-photo?u=%'`
    ).first(),
  ]);

  return jsonResponse({
    ok: true,
    checked,
    attached,
    skipped_no_match: skippedNoMatch,
    remaining: Number(remRow?.cnt || 0),
    total_with_real_photo: Number(totalWithPhotoRow?.cnt || 0),
    subrequests: subreq.count,
    samples: samples.slice(0, 6),
  });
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
  const modeParam = String(url.searchParams.get("mode") || "auto").trim().toLowerCase();
  const maxBatch = modeParam === "upgrade-legacy" || modeParam === "upgrade-tekia" ? 45 : 25;
  const batchLimit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(maxBatch, rawLimit)) : 12;
  const excludeSet = new Set(parseListParam(url.searchParams.get("exclude")));
  const showcaseIds = new Set([...Object.keys(CURATED_SHOWCASE_DUAL_MODE), ...CURATED_POLITICS_IDS]);

  const fetchLimit = Math.min(120, batchLimit + excludeSet.size + showcaseIds.size);
  const legacyWhere =
    modeParam === "upgrade-tekia"
      ? `(explainer_data IS NULL OR length(explainer_data) <= 20
          OR explainer_data NOT LIKE '%"tekia-short"%'
          OR explainer_data LIKE '%pregunta-respuesta%'
          OR explainer_data LIKE '%LA CLAVE%'
          OR explainer_data LIKE '%CONTEXTO%'
          OR explainer_data LIKE '%NOVEDAD%'
          OR explainer_data LIKE '%"flujo"%')`
      : modeParam === "upgrade-legacy"
        ? `(explainer_data IS NULL OR length(explainer_data) <= 20
          OR study_data IS NULL OR length(study_data) <= 20
          OR lower(explainer_data) LIKE '%punto de partida%'
          OR lower(explainer_data) LIKE '%contraste clave%'
          OR lower(explainer_data) LIKE '%encajan las piezas%'
          OR lower(explainer_data) LIKE '%lupa al detalle clave%'
          OR lower(explainer_data) LIKE '%cómo se conecta el sistema%'
          OR lower(study_data) LIKE '%punto de partida%'
          OR lower(study_data) LIKE '%contraste clave%'
          OR lower(study_data) LIKE '%encajan las piezas%'
          OR lower(study_data) LIKE '%lupa al detalle clave%')`
      : `(explainer_data IS NULL OR length(explainer_data) <= 20
          OR study_data IS NULL OR length(study_data) <= 20)`;

  const rowsRes = await env.DB.prepare(
    `SELECT * FROM articles WHERE ${legacyWhere} ORDER BY published_at DESC, created_at DESC LIMIT ?`
  )
    .bind(fetchLimit)
    .all();

  const targets = (rowsRes.results || [])
    .filter((r) => r?.id && !excludeSet.has(r.id) && !((modeParam === "upgrade-legacy" || modeParam === "upgrade-tekia") && showcaseIds.has(r.id)))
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
        if (modeParam === "transform" || modeParam === "upgrade-legacy" || modeParam === "upgrade-tekia" || diag.quotaExhausted) {
          let preserveVoiceTexts = null;
          if (modeParam === "upgrade-tekia") {
            const hasGem = await env.DB.prepare(
              "SELECT 1 AS ok FROM story_audio WHERE article_id = ? AND shot_id = 'full' AND provider = 'gemini' LIMIT 1"
            ).bind(article.id).first();
            if (hasGem?.ok && article.explainer?.scenes?.length) {
              preserveVoiceTexts = article.explainer.scenes.map((s) => s?.voice_text || s?.subtitle || "");
            }
          }
          dual = buildDeterministicDualMode(article, "normal", { preserveVoiceTexts });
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
          await env.DB.prepare("UPDATE articles SET explainer_data = ?, study_data = ?, has_explainer = 1 WHERE id = ?")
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
       SUM(CASE WHEN explainer_data IS NOT NULL AND length(explainer_data) > 20 AND study_data IS NOT NULL AND length(study_data) > 20 THEN 1 ELSE 0 END) AS both_modes_ready,
       SUM(CASE WHEN explainer_data LIKE '%"tekia-short"%' AND explainer_data NOT LIKE '%pregunta-respuesta%' AND explainer_data NOT LIKE '%LA CLAVE%' AND explainer_data NOT LIKE '%CONTEXTO%' THEN 1 ELSE 0 END) AS tekia_ready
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
    tekia_ready: Number(totals?.tekia_ready || 0),
    tekia_pending: Math.max(0, totalArticles - Number(totals?.tekia_ready || 0)),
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
  const level = normalizeExplanationLevel(url.searchParams.get("level"));
  const rawVer = (url.searchParams.get("v") || AUDIO_VERSION_CURRENT).trim();
  const baseAudioVersion = /^[a-zA-Z0-9._-]{1,16}$/.test(rawVer.replace(/:(superficial|normal|tecnico)$/i, ""))
    ? rawVer.replace(/:(superficial|normal|tecnico)$/i, "")
    : AUDIO_VERSION_CURRENT;
  const levelKey = buildAudioVersionForLevel(baseAudioVersion, level);
  const audioVersion = levelKey;
  const reqVoiceRaw = (url.searchParams.get("voice") || "").trim();
  const hasExplicitVoice = Boolean(VOICE_CATALOG_MAP[reqVoiceRaw]?.id);
  const strictVoice = (url.searchParams.get("strict_voice") === "1" || hasExplicitVoice) && hasExplicitVoice;
  const isFullArticle = shotId === "full";
  const isEsEsVersion = baseAudioVersion === AUDIO_VERSION_CURRENT || url.searchParams.get("lang") === VOICE_LANGUAGE_CODE;

  // Resolver voz fija de la pieza o voz favorita explícita solicitada por el usuario
  let resolvedVoice = VOICE_CATALOG_MAP[reqVoiceRaw]?.id || "";
  let articleRowForVoice = null;
  if (env.DB) {
    try {
      await ensureDbInitialized(env, url.origin);
      articleRowForVoice = await env.DB.prepare(
        "SELECT * FROM articles WHERE id = ?"
      )
        .bind(articleId)
        .first();
      if (!resolvedVoice) {
        const dbVoice = String(articleRowForVoice?.voice_name || "");
        resolvedVoice =
          VOICE_CATALOG_MAP[dbVoice]?.id ||
          SHOWCASE_VOICE_PINS[articleId] ||
          VOICE_CATALOG[Math.abs(hashString(articleId)) % VOICE_CATALOG.length].id;
      }
    } catch {
      // Fallback below
    }
  }
  if (!resolvedVoice) {
    resolvedVoice = SHOWCASE_VOICE_PINS[articleId] || "Kore";
  }

  const cache = caches.default;
  const cacheReq = new Request(
    `${url.origin}/api/audio/${encodeURIComponent(articleId)}/${encodeURIComponent(shotId)}?v=${encodeURIComponent(levelKey)}&level=${encodeURIComponent(level)}&voice=${encodeURIComponent(resolvedVoice)}&lang=${encodeURIComponent(VOICE_LANGUAGE_CODE)}&strict=${strictVoice ? "1" : "0"}`,
    { method: "GET" }
  );

  const buildAudioResponse = (bytes, contentType, sourceTag, providerTag = "", extraHeaders = {}) => {
    const total = bytes.byteLength;
    const rangeHeader = request.headers.get("Range") || request.headers.get("range");
    const safeProvider = providerTag || (String(contentType || "").includes("wav") ? "gemini" : "workers-ai");
    const baseHeaders = {
      "Content-Type": contentType || "audio/wav",
      "Cache-Control": "public, max-age=31536000, immutable",
      "Accept-Ranges": "bytes",
      "X-Content-Type-Options": "nosniff",
      "X-Swipe-Audio-Source": sourceTag,
      "X-Swipe-Audio-Provider": safeProvider,
      "X-Swipe-Audio-Voice": resolvedVoice,
      "X-Swipe-Audio-Lang": VOICE_LANGUAGE_CODE,
      "X-Swipe-Audio-Version": levelKey,
      "X-Swipe-Audio-Level": level,
      ...extraHeaders,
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

  // 1) Resolve explainer/story for the EXACT requested level (NEVER use `normal` script for `superficial` or `tecnico`!)
  let normalizedArt = articleRowForVoice ? normalizeArticleRecord(articleRowForVoice) : null;
  if (!normalizedArt) {
    normalizedArt = await loadArticleByIdForApi(env, url.origin, articleId);
  }
  let explainerObj = normalizedArt?.explainer || safeJsonParse(articleRowForVoice?.explainer_data, null);
  let storyObj = normalizedArt?.story || safeJsonParse(articleRowForVoice?.story_data, null);
  if (isFullArticle && level !== "normal" && normalizedArt) {
    const levelVariant = await getOrCreateArticleLevelVariant(normalizedArt, level, env, {
      allowAi: false,
      persist: Boolean(env.DB),
    });
    if (levelVariant?.explainer) {
      explainerObj = levelVariant.explainer;
      storyObj = null;
    }
  }
  const canonicalData = isFullArticle ? buildCanonicalScript(explainerObj, level === "normal" ? storyObj : null) : null;
  let existingAlignment = null;
  if (isFullArticle && env.DB && canonicalData?.scriptHash) {
    existingAlignment = await readVoiceAudioAlignment(env.DB, articleId, resolvedVoice, levelKey, canonicalData.scriptHash);
    if (!existingAlignment && level === "normal") {
      existingAlignment = await readAudioAlignment(env.DB, articleId, canonicalData.scriptHash, resolvedVoice);
    }
  }

  // 2) Edge CDN Cache — NEVER return a mismatched level, voice, or non-es-ES version!
  const cached = await cache.match(cacheReq);
  const cachedVoiceHdr = cached?.headers?.get("X-Swipe-Audio-Voice") || "";
  const cachedLangHdr = cached?.headers?.get("X-Swipe-Audio-Lang") || "";
  const cachedVerHdr = cached?.headers?.get("X-Swipe-Audio-Version") || "";
  const cachedLevelHdr = cached?.headers?.get("X-Swipe-Audio-Level") || "";
  const edgeMatches =
    Boolean(cached) &&
    cachedVoiceHdr === resolvedVoice &&
    cachedLevelHdr === level &&
    cachedLangHdr === VOICE_LANGUAGE_CODE &&
    (!isEsEsVersion || cachedVerHdr === levelKey);
  if (edgeMatches && (!isFullArticle || existingAlignment)) {
    const rangeHeader = request.headers.get("Range") || request.headers.get("range");
    if (!rangeHeader) return cached;
    const cachedBytes = new Uint8Array(await cached.arrayBuffer());
    return buildAudioResponse(
      cachedBytes,
      cached.headers.get("Content-Type") || "audio/wav",
      cached.headers.get("X-Swipe-Audio-Source") || "edge",
      cached.headers.get("X-Swipe-Audio-Provider") || "",
      cached.headers.get("X-Swipe-Audio-Gemini-Voice")
        ? { "X-Swipe-Audio-Gemini-Voice": cached.headers.get("X-Swipe-Audio-Gemini-Voice") }
        : {}
    );
  }

  const cacheKey = `${articleId}:${shotId}:${resolvedVoice}:${levelKey}`;

  // 3) Cloudflare D1 (`story_audio`) — exact cache_key first, verify real-word alignment against canonical text
  const serveD1AudioRow = (audioRow, sourceTag, syncedFlag = false, allowEdgeCache = true) => {
    const bytes =
      audioRow.data instanceof Uint8Array
        ? audioRow.data
        : new Uint8Array(Array.isArray(audioRow.data) ? audioRow.data : audioRow.data);
    const sr = getWavSampleRate(bytes);
    if (isFullArticle && env.DB && sr > 0 && sr < 20000) {
      ctx.waitUntil(
        env.DB.prepare("UPDATE articles SET audio_priority_at = ? WHERE id = ?")
          .bind(new Date().toISOString(), articleId)
          .run()
          .catch(() => {})
      );
    }
    const voiceUsed = audioRow.speaker || resolvedVoice;
    const providerUsed =
      audioRow.provider || (String(audioRow.content_type || "").includes("wav") ? "gemini" : "workers-ai");
    const extra = {
      "X-Swipe-Audio-Voice": voiceUsed,
      "X-Swipe-Audio-Level": level,
      "X-Swipe-Audio-Sample-Rate": String(sr || 0),
      "X-Swipe-Audio-Synced": syncedFlag ? "1" : "0",
    };
    const fullResp = new Response(bytes, {
      status: 200,
      headers: {
        "Content-Type": audioRow.content_type || "audio/wav",
        "Cache-Control": allowEdgeCache ? "public, max-age=31536000, immutable" : "no-store",
        "Accept-Ranges": "bytes",
        "Content-Length": String(bytes.byteLength),
        "X-Content-Type-Options": "nosniff",
        "X-Swipe-Audio-Source": sourceTag,
        "X-Swipe-Audio-Provider": providerUsed,
        "X-Swipe-Audio-Lang": VOICE_LANGUAGE_CODE,
        "X-Swipe-Audio-Version": levelKey,
        ...extra,
      },
    });
    if (allowEdgeCache && voiceUsed === resolvedVoice) {
      ctx.waitUntil(cache.put(cacheReq, fullResp.clone()));
    }
    return buildAudioResponse(bytes, audioRow.content_type || "audio/wav", sourceTag, providerUsed, extra);
  };

  let fallbackCachedRow = null;
  if (env.DB) {
    try {
      const maybeVerifyCachedRow = async (row, tag, allowEdgeCache = true) => {
        if (!isFullArticle || !canonicalData?.words?.length) {
          return serveD1AudioRow(row, tag, false, allowEdgeCache);
        }
        if (existingAlignment) {
          return serveD1AudioRow(row, tag, true, allowEdgeCache);
        }
        const rawBytes = row.data instanceof Uint8Array
          ? row.data
          : new Uint8Array(Array.isArray(row.data) ? row.data : row.data);
        const alignRes = await extractRealWordTimingsFromWav(env, rawBytes, canonicalData);
        if (alignRes.ok) {
          await saveVoiceAudioAlignment(env.DB, articleId, row.speaker || resolvedVoice, levelKey, alignRes);
          return serveD1AudioRow(row, tag, true, allowEdgeCache);
        }
        if (alignRes.mismatched) {
          await env.DB.batch([
            env.DB.prepare("DELETE FROM story_audio WHERE cache_key = ? OR (cache_key >= ? AND cache_key < ?)").bind(cacheKey, `${cacheKey}#c`, `${cacheKey}#c\uffff`),
            env.DB.prepare("DELETE FROM audio_voice_alignments WHERE article_id = ? AND voice_name = ? AND audio_version = ?").bind(articleId, resolvedVoice, levelKey),
          ]);
          return null;
        }
        return serveD1AudioRow(row, tag, false, allowEdgeCache);
      };

      const audioRow = await readD1AudioChunked(env.DB, cacheKey);
      if (audioRow?.data && (audioRow.provider === "gemini" || String(audioRow.content_type || "").includes("wav"))) {
        const resp = await maybeVerifyCachedRow(audioRow, "d1", true);
        if (resp) return resp;
      }
      if (isFullArticle && !strictVoice) {
        // STRICT: ONLY reuse another voice of the EXACT SAME levelKey (NEVER cross-level audio!)
        const reusedMeta = await env.DB.prepare(
          "SELECT cache_key, speaker, provider, content_type FROM story_audio WHERE article_id = ? AND shot_id = 'full' AND provider = 'gemini' AND cache_key LIKE ? ORDER BY created_at DESC LIMIT 1"
        )
          .bind(articleId, `%:${levelKey}`)
          .first();
        if (reusedMeta?.cache_key) {
          const reusedFull = await readD1AudioChunked(env.DB, reusedMeta.cache_key);
          if (reusedFull?.data) {
            if (!reqVoiceRaw) {
              const resp = await maybeVerifyCachedRow(reusedFull, "d1-reused", false);
              if (resp) return resp;
            }
            fallbackCachedRow = reusedFull;
          }
        }
      }
    } catch {
      // Continuar hacia generación con TTS Gemini es-ES
    }
  }

  let dialogue = "";
  let voiceStyle = "clear, articulate, confident Spanish narrator with zero hesitations or filler words";
  let speakerKey = "cora";

  if (isFullArticle) {
    dialogue = canonicalData?.fullText || "";
  } else {
    const expScenes = Array.isArray(explainerObj?.scenes) ? explainerObj.scenes : [];
    const expScene = expScenes.find((s) => s && s.id === shotId);
    if (expScene && String(expScene.voice_text || "").trim()) {
      dialogue = sanitizeSpeechText(expScene.voice_text);
    } else {
      const shots = Array.isArray(storyObj?.shots) ? storyObj.shots : [];
      const shot = shots.find((s) => s && s.id === shotId);
      dialogue = sanitizeSpeechText(shot?.dialogue || "");
      if (shot?.voice_style) voiceStyle = shot.voice_style;
      if (shot?.speaker) speakerKey = String(shot.speaker).trim().toLowerCase();
    }
  }

  const authUser = env.DB ? await requireAuth(request, env.DB, url).catch(() => null) : null;
  const effKey = await resolveEffectiveGeminiKey(request, env.DB, env, authUser);

  if (!dialogue || !effKey.apiKey) {
    if (fallbackCachedRow?.data) return serveD1AudioRow(fallbackCachedRow, "d1-fallback");
    return jsonResponse({ error: "audio_unavailable", article_id: articleId, shot_id: shotId, level, retry: true }, 503);
  }

  const diagErrors = [];
  try {
    const generated = await synthesizeVoiceForScene(
      env,
      dialogue,
      VOICE_CATALOG_MAP[resolvedVoice]?.style || voiceStyle,
      speakerKey,
      diagErrors,
      resolvedVoice,
      { forcedProvider: "gemini", apiKeyOverride: effKey.apiKey }
    );
    if (!generated || generated.provider !== "gemini" || !generated.bytes || generated.bytes.length < 128) {
      if (fallbackCachedRow?.data && !strictVoice) return serveD1AudioRow(fallbackCachedRow, "d1-fallback");
      const hitQuota = diagErrors.some((e) => /429|4006|quota|limit/i.test(e));
      const retryHint = hitQuota ? parseGeminiRetryHint(diagErrors) : null;
      if (isFullArticle && env.DB) {
        const nowIso = new Date().toISOString();
        ctx.waitUntil(
          Promise.all([
            env.DB.prepare(
              `INSERT OR REPLACE INTO audio_level_queue (article_id, level, voice_name, priority, created_at)
               VALUES (?, ?, ?, ?, ?)`
            )
              .bind(articleId, level, resolvedVoice, 1, nowIso)
              .run(),
            level === "normal"
              ? env.DB.prepare("UPDATE articles SET audio_priority_at = ? WHERE id = ?")
                  .bind(nowIso, articleId)
                  .run()
              : Promise.resolve(),
          ]).catch(() => {})
        );
      }
      return jsonResponse(
        {
          error: hitQuota ? "quota_exhausted" : "audio_generation_empty",
          pending_gemini: true,
          priority_queued: Boolean(isFullArticle && env.DB),
          level,
          audio_version: levelKey,
          remaining_today: hitQuota ? 0 : null,
          reset_spain_time: retryHint?.reset_spain_time || "",
          reset_in: retryHint?.reset_in || "",
          message: hitQuota
            ? `Sin cuota Gemini hoy (0 restantes) · Reinicio ${retryHint.reset_spain_time} · En cola`
            : `Voz Gemini (${resolvedVoice} · ${level}) en cola prioritaria.`,
          retry: true,
          voice: resolvedVoice,
          provider_errors: diagErrors.slice(0, 4),
        },
        503
      );
    }

    const providerUsed =
      generated.provider || (String(generated.contentType || "").includes("wav") ? "gemini" : "workers-ai");

    let syncedNow = false;
    if (env.DB) {
      const nowIso = new Date().toISOString();
      // NEVER wipe other levels! Replace ONLY exact cacheKey (and legacy non-v8-es rows on normal)
      await env.DB.prepare("DELETE FROM story_audio WHERE cache_key = ? OR (cache_key >= ? AND cache_key < ?)")
        .bind(cacheKey, `${cacheKey}#c`, `${cacheKey}#c\uffff`)
        .run();
      if (isFullArticle && level === "normal" && !reqVoiceRaw) {
        await env.DB.prepare("DELETE FROM story_audio WHERE article_id = ? AND cache_key NOT LIKE ?")
          .bind(articleId, `%:${AUDIO_VERSION_CURRENT}%`)
          .run();
      }
      await writeD1AudioChunked(env.DB, cacheKey, articleId, shotId, resolvedVoice, providerUsed, generated.contentType, generated.bytes, nowIso);
      try {
        await env.DB.prepare("DELETE FROM audio_level_queue WHERE article_id = ? AND level = ?")
          .bind(articleId, level)
          .run();
      } catch {
        // Non-fatal
      }
      if (isFullArticle && providerUsed === "gemini" && canonicalData?.words?.length) {
        try {
          const alignment = await extractRealWordTimingsFromWav(env, generated.bytes, canonicalData);
          if (alignment.ok) {
            await saveVoiceAudioAlignment(env.DB, articleId, resolvedVoice, levelKey, alignment);
            syncedNow = true;
          }
        } catch {
          // Non-fatal
        }
      }
      if (isFullArticle && providerUsed === "gemini" && getWavSampleRate(generated.bytes) >= 20000 && levelKey === AUDIO_VERSION_CURRENT) {
        await env.DB.prepare("UPDATE articles SET audio_priority_at = NULL WHERE id = ?").bind(articleId).run();
      }
    }

    const extraGenHeaders = {
      "X-Swipe-Audio-Key-Source": effKey.isUserKey ? "user" : "swipe",
      "X-Swipe-Audio-Synced": syncedNow ? "1" : "0",
      "X-Swipe-Audio-Level": level,
      "X-Swipe-Audio-Gemini-Voice": generated.geminiVoiceId || resolvedVoice,
      "X-Swipe-Audio-Native-EsEs": generated.nativeEsEs ? "1" : "0",
    };
    const fullResp = new Response(generated.bytes, {
      status: 200,
      headers: {
        "Content-Type": generated.contentType || "audio/wav",
        "Cache-Control": "public, max-age=31536000, immutable",
        "Accept-Ranges": "bytes",
        "Content-Length": String(generated.bytes.byteLength),
        "X-Content-Type-Options": "nosniff",
        "X-Swipe-Audio-Source": generated.sourceTag,
        "X-Swipe-Audio-Provider": providerUsed,
        "X-Swipe-Audio-Voice": resolvedVoice,
        "X-Swipe-Audio-Lang": VOICE_LANGUAGE_CODE,
        "X-Swipe-Audio-Version": levelKey,
        ...extraGenHeaders,
      },
    });
    ctx.waitUntil(cache.put(cacheReq, fullResp.clone()));
    return buildAudioResponse(generated.bytes, generated.contentType, generated.sourceTag, providerUsed, extraGenHeaders);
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

async function handleGetVoicePreview(request, env, ctx, rawVoiceId) {
  const voiceKey = decodeURIComponent(rawVoiceId || "").trim();
  const entry = VOICE_CATALOG_MAP[voiceKey];
  if (!entry) return jsonResponse({ error: "invalid_voice_id" }, 400);

  const url = new URL(request.url);
  const phrases = VOICE_PREVIEW_PHRASES[entry.id] || [`Hola, soy ${entry.id}. Así sonaré contándote las novedades de hoy.`];
  const rawIdx = Number.parseInt(url.searchParams.get("phrase") || "0", 10);
  const phraseIdx = Number.isFinite(rawIdx) ? ((rawIdx % phrases.length) + phrases.length) % phrases.length : 0;
  const text = sanitizeSpeechText(phrases[phraseIdx]);
  const shotId = `p${phraseIdx}`;
  const previewVer = (url.searchParams.get("v") || PREVIEW_VERSION_CURRENT).trim() || PREVIEW_VERSION_CURRENT;
  const cacheKey = `preview:${entry.id}:${shotId}:${previewVer}`;

  if (env.DB) await ensureDbInitialized(env, url.origin);
  const cache = caches.default;
  const cacheReq = new Request(
    `${url.origin}/api/audio/preview/${encodeURIComponent(entry.id)}?phrase=${phraseIdx}&v=${encodeURIComponent(previewVer)}&lang=${encodeURIComponent(VOICE_LANGUAGE_CODE)}`,
    { method: "GET" }
  );

  const buildResp = (bytes, contentType, sourceTag, providerTag, extra = {}) => {
    const total = bytes.byteLength;
    const rangeHeader = request.headers.get("Range") || request.headers.get("range");
    const baseHeaders = {
      "Content-Type": contentType || "audio/wav",
      "Cache-Control": "public, max-age=31536000, immutable",
      "Accept-Ranges": "bytes",
      "X-Content-Type-Options": "nosniff",
      "X-Swipe-Audio-Source": sourceTag,
      "X-Swipe-Audio-Provider": providerTag || (String(contentType || "").includes("wav") ? "gemini" : "workers-ai"),
      "X-Swipe-Audio-Voice": entry.id,
      "X-Swipe-Audio-Lang": VOICE_LANGUAGE_CODE,
      "X-Swipe-Audio-Version": previewVer,
      ...extra,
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
    return new Response(bytes, { status: 200, headers: { ...baseHeaders, "Content-Length": String(total) } });
  };

  const cached = await cache.match(cacheReq);
  if (cached) {
    const rangeHeader = request.headers.get("Range") || request.headers.get("range");
    if (!rangeHeader) return cached;
    const b = new Uint8Array(await cached.arrayBuffer());
    return buildResp(b, cached.headers.get("Content-Type"), cached.headers.get("X-Swipe-Audio-Source") || "edge", cached.headers.get("X-Swipe-Audio-Provider") || "");
  }

  if (env.DB) {
    try {
      const row = await env.DB.prepare(
        "SELECT content_type, data, provider FROM story_audio WHERE cache_key = ?"
      )
        .bind(cacheKey)
        .first();
      if (row?.data && row.provider === "gemini" && String(row.content_type || "").includes("wav")) {
        const bytes = row.data instanceof Uint8Array ? row.data : new Uint8Array(Array.isArray(row.data) ? row.data : row.data);
        const fullResp = buildResp(bytes, row.content_type || "audio/wav", "d1", "gemini");
        ctx.waitUntil(cache.put(cacheReq, fullResp.clone()));
        return fullResp;
      }
    } catch {
      // fall through
    }
  }

  const diagErrors = [];
  const generated = await synthesizeVoiceForScene(env, text, entry.style, "cora", diagErrors, entry.id, { forcedProvider: "gemini" });
  if (!generated?.bytes || generated.provider !== "gemini") {
    const hitQuota = diagErrors.some((e) => /429|4006|quota|limit/i.test(e));
    const retryHint = hitQuota ? parseGeminiRetryHint(diagErrors) : null;
    return jsonResponse(
      {
        error: hitQuota ? "quota_exhausted" : "preview_unavailable",
        voice: entry.id,
        reset_spain_time: retryHint?.reset_spain_time || "",
        message: hitQuota
          ? `Sin cuota Gemini hoy · Reinicio ${retryHint.reset_spain_time}`
          : "Vista previa Gemini no disponible ahora.",
        provider_errors: diagErrors.slice(0, 3),
      },
      503
    );
  }
  const prov = "gemini";
  if (env.DB) {
    ctx.waitUntil(
      env.DB.prepare(
        `INSERT OR REPLACE INTO story_audio (
          cache_key, article_id, shot_id, speaker, provider, content_type, data, created_at
        ) VALUES (?, '__voice_preview__', ?, ?, ?, ?, ?, ?)`
      )
        .bind(cacheKey, shotId, entry.id, prov, generated.contentType, generated.bytes, new Date().toISOString())
        .run()
    );
  }
  const fullResp = buildResp(generated.bytes, generated.contentType, generated.sourceTag, prov, {
    "X-Swipe-Audio-Gemini-Voice": generated.geminiVoiceId || entry.id,
    "X-Swipe-Audio-Native-EsEs": generated.nativeEsEs ? "1" : "0",
  });
  ctx.waitUntil(cache.put(cacheReq, fullResp.clone()));
  return fullResp;
}

async function handleGetAudioVoices(request, env) {
  const url = new URL(request.url);
  const forceRefresh = url.searchParams.get("refresh") === "1";
  if (env.DB) await ensureDbInitialized(env, url.origin);
  const esMap = await resolveEsEsGeminiVoiceMap(env, env.GEMINI_API_KEY, { forceRefresh });
  return jsonResponse({
    ok: true,
    language_code: VOICE_LANGUAGE_CODE,
    audio_version: AUDIO_VERSION_CURRENT,
    preview_version: PREVIEW_VERSION_CURRENT,
    source: esMap.source,
    library_count: esMap.library_count,
    voices: VOICE_CATALOG.map((v) => ({
      id: v.id,
      gender: v.gender,
      tone: v.tone,
      lang: VOICE_LANGUAGE_CODE,
      label: v.label,
      gemini_voice_id: esMap.slots?.[v.id]?.gemini_voice_id || v.id,
      gemini_display_name: esMap.slots?.[v.id]?.display_name || v.id,
      accent: esMap.slots?.[v.id]?.accent || "Español de España (es-ES)",
      native_es_es: Boolean(esMap.slots?.[v.id]?.native_es_es),
    })),
    available_es_es_sample: (esMap.available_es_es || []).slice(0, 12),
    fetch_errors: esMap.fetch_errors || [],
  });
}

async function handlePrewarmVoicePreviews(request, env) {
  if (env.CRON_SECRET) {
    const authHeader = request.headers.get("Authorization") || "";
    if (!constantTimeEqual(authHeader, `Bearer ${env.CRON_SECRET}`)) {
      return jsonResponse({ error: "unauthorized" }, 401);
    }
  }
  if (!env.DB) return jsonResponse({ error: "db_not_connected" }, 503);
  const url = new URL(request.url);
  await ensureDbInitialized(env, url.origin);
  const onlyPhraseRaw = url.searchParams.get("only_phrase");
  const upgradeWorkers = url.searchParams.get("upgrade_workers") === "1";
  const phraseIndices =
    onlyPhraseRaw !== null && ["0", "1", "2"].includes(onlyPhraseRaw) ? [Number(onlyPhraseRaw)] : [0, 1, 2];

  let generatedCount = 0;
  let geminiCount = 0;
  let workersCount = 0;
  let skipped = 0;
  let failed = 0;
  const errors = [];
  const nowIso = new Date().toISOString();

  for (const voice of VOICE_CATALOG) {
    const phrases = VOICE_PREVIEW_PHRASES[voice.id] || [];
    for (const pIdx of phraseIndices) {
      const text = sanitizeSpeechText(phrases[pIdx]);
      if (!text) continue;
      const shotId = `p${pIdx}`;
      const cacheKey = `preview:${voice.id}:${shotId}:v1`;
      const existing = await env.DB.prepare(
        "SELECT provider, content_type FROM story_audio WHERE cache_key = ?"
      )
        .bind(cacheKey)
        .first();
      if (existing && existing.provider === "gemini" && String(existing.content_type || "").includes("wav")) {
        skipped += 1;
        continue;
      }
      const diagErrors = [];
      const res = await synthesizeVoiceForScene(
        env,
        text,
        voice.style,
        "cora",
        diagErrors,
        voice.id,
        { forcedProvider: "gemini" }
      );
      if (!res?.bytes || res.provider !== "gemini") {
        failed += 1;
        errors.push(`${voice.id}:${shotId} -> ${diagErrors.slice(0, 1).join("")}`);
        continue;
      }
      const prov = "gemini";
      await env.DB.prepare(
        `INSERT OR REPLACE INTO story_audio (
          cache_key, article_id, shot_id, speaker, provider, content_type, data, created_at
        ) VALUES (?, '__voice_preview__', ?, ?, ?, ?, ?, ?)`
      )
        .bind(cacheKey, shotId, voice.id, prov, res.contentType, res.bytes, nowIso)
        .run();
      generatedCount += 1;
      if (prov === "gemini") geminiCount += 1;
      else workersCount += 1;
    }
  }

  return jsonResponse({
    ok: true,
    generated: generatedCount,
    gemini: geminiCount,
    workers_ai: workersCount,
    skipped,
    failed,
    errors: errors.slice(0, 6),
  });
}


function parseGeminiRetryHint(diagErrors = []) {
  const joined = Array.isArray(diagErrors) ? diagErrors.join(" ") : String(diagErrors || "");
  const m = joined.match(/retry in\s+(?:(\d+)h)?(?:(\d+)m)?(?:(\d+(?:\.\d+)?)s)?/i);
  if (!m || (!m[1] && !m[2] && !m[3])) {
    return { remaining: 0, reset_in: "", reset_spain_time: "~09:00 CET" };
  }
  const hrs = Number.parseInt(m[1] || "0", 10) || 0;
  const mins = Number.parseInt(m[2] || "0", 10) || 0;
  const secs = Math.round(Number.parseFloat(m[3] || "0") || 0);
  const totalSec = hrs * 3600 + mins * 60 + secs;
  const parts = [];
  if (hrs > 0) parts.push(`${hrs}h`);
  if (mins > 0) parts.push(`${mins}m`);
  if (!parts.length && secs > 0) parts.push(`${secs}s`);
  let spainTime = "~09:00 CET";
  if (totalSec > 0) {
    try {
      const target = new Date(Date.now() + totalSec * 1000);
      const hm = new Intl.DateTimeFormat("es-ES", {
        timeZone: "Europe/Madrid",
        hour: "2-digit",
        minute: "2-digit",
        hour12: false,
      }).format(target);
      spainTime = `~${hm} CET`;
    } catch {
      spainTime = "~09:00 CET";
    }
  }
  return { remaining: 0, reset_in: parts.join(" "), reset_spain_time: spainTime };
}

const PRIORITY_PINNED_AUDIO_IDS = [
  "github-disena-un-agente-de-datos-que-aprende-ent-a4b0cfc6",
  "ciencia-tardigrados-supervivencia-marte",
  "historia-piedra-rosetta-jeroglificos",
  "britannica-piedra-rosetta-decreto-egipcio",
  "control-agente-de-microduck-en-isaac-sim-y-nvidi-52890464",
];

async function runGeminiAudioPriorityBackfill(env, maxCount = 6) {
  if (!env.DB || !env.GEMINI_API_KEY) return { generated: 0, upgraded_24k: 0, quota_exhausted: false, details: [] };
  const details = [];
  let generated = 0;
  let upgraded24k = 0;
  let quotaExhausted = false;

  const queueItems = [];
  const seen = new Set();

  const inspectAudioNeed = async (id, missingTag, level = "normal") => {
    const levelKey = buildAudioVersionForLevel(AUDIO_VERSION_CURRENT, level);
    const row = await env.DB.prepare(
      "SELECT cache_key, data, provider FROM story_audio WHERE article_id = ? AND shot_id = 'full' AND provider = 'gemini' AND cache_key LIKE ? ORDER BY created_at DESC LIMIT 1"
    ).bind(id, `%:${levelKey}`).first();
    if (!row?.data) return missingTag;
    const b = row.data instanceof Uint8Array ? row.data : new Uint8Array(row.data);
    const sr = getWavSampleRate(b);
    const pfx = `${row.cache_key}#c`;
    const hasChunks = await env.DB.prepare(
      "SELECT 1 AS ok FROM story_audio WHERE cache_key >= ? AND cache_key < ? LIMIT 1"
    ).bind(pfx, `${pfx}\uffff`).first();
    if (!hasChunks?.ok && sr > 0 && sr < 20000) return `upgrade_${sr}hz`;
    return "";
  };

  // Priority 0: Explicit `audio_level_queue` (niveles abiertos por el usuario sin cuota en ese momento)
  try {
    const levelQRes = await env.DB.prepare(
      `SELECT article_id, level, voice_name FROM audio_level_queue
       ORDER BY priority ASC, created_at ASC
       LIMIT ?`
    ).bind(Math.max(12, maxCount * 2)).all();
    for (const r of levelQRes.results || []) {
      const normLevel = normalizeExplanationLevel(r.level);
      const dedupKey = `${r.article_id}:${normLevel}`;
      if (queueItems.length >= maxCount || seen.has(dedupKey)) continue;
      const reason = await inspectAudioNeed(r.article_id, `level_queue_${normLevel}`, normLevel);
      if (reason) {
        queueItems.push({ id: r.article_id, level: normLevel, voice: r.voice_name || "", reason });
        seen.add(dedupKey);
      } else {
        await env.DB.prepare("DELETE FROM audio_level_queue WHERE article_id = ? AND level = ?")
          .bind(r.article_id, normLevel)
          .run();
      }
    }
  } catch {
    // Table migration safety
  }

  // Priority 1: Yesterday's news (`kind='news' AND published_at = spainYesterday`) `v8-es` — SOLO voz Gemini
  const { spainYesterday } = getSpainDates();
  if (queueItems.length < maxCount) {
    try {
      const yesterdayNewsRes = await env.DB.prepare(
        `SELECT a.id FROM articles a
         WHERE a.kind = 'news'
           AND a.published_at = ?
           AND a.explainer_data IS NOT NULL AND length(a.explainer_data) > 20
         ORDER BY a.published_at DESC, a.created_at DESC
         LIMIT ?`
      ).bind(spainYesterday, Math.max(12, maxCount * 2)).all();
      for (const r of yesterdayNewsRes.results || []) {
        const dedupKey = `${r.id}:normal`;
        if (queueItems.length >= maxCount || seen.has(dedupKey)) continue;
        const reason = await inspectAudioNeed(r.id, "yesterday_news_missing", "normal");
        if (reason) {
          queueItems.push({ id: r.id, level: "normal", voice: "", reason });
          seen.add(dedupKey);
        }
      }
    } catch {
      // Non-fatal
    }
  }

  // Priority 2: Explicit top-priority pieces & user-opened pieces (`audio_priority_at DESC`)
  for (const id of PRIORITY_PINNED_AUDIO_IDS) {
    const dedupKey = `${id}:normal`;
    if (queueItems.length >= maxCount || seen.has(dedupKey)) continue;
    const reason = await inspectAudioNeed(id, "pinned_top_missing", "normal");
    if (reason) {
      queueItems.push({ id, level: "normal", voice: "", reason });
      seen.add(dedupKey);
    }
  }

  if (queueItems.length < maxCount) {
    try {
      const userPrioRes = await env.DB.prepare(
        `SELECT id FROM articles
         WHERE audio_priority_at IS NOT NULL AND audio_priority_at != ''
           AND explainer_data IS NOT NULL AND length(explainer_data) > 20
         ORDER BY audio_priority_at DESC
         LIMIT ?`
      ).bind(Math.max(12, maxCount * 2)).all();
      for (const r of userPrioRes.results || []) {
        const dedupKey = `${r.id}:normal`;
        if (queueItems.length >= maxCount || seen.has(dedupKey)) continue;
        const reason = await inspectAudioNeed(r.id, "user_priority_missing", "normal");
        if (reason) {
          queueItems.push({ id: r.id, level: "normal", voice: "", reason: reason.startsWith("upgrade_") ? `user_priority_${reason}` : reason });
          seen.add(dedupKey);
        } else {
          await env.DB.prepare("UPDATE articles SET audio_priority_at = NULL WHERE id = ?").bind(r.id).run();
        }
      }
    } catch {
      // Column migration safety
    }
  }

  // Priority 3: curated showcases & politics without v8-es Gemini full audio
  for (const id of [...CURATED_DAILY_COVERAGE_IDS, ...CURATED_POLITICS_IDS, ...TEKIA_SHOWCASE_IDS]) {
    const dedupKey = `${id}:normal`;
    if (queueItems.length >= maxCount || seen.has(dedupKey)) continue;
    const reason = await inspectAudioNeed(id, "showcase_missing", "normal");
    if (reason) {
      queueItems.push({ id, level: "normal", voice: "", reason });
      seen.add(dedupKey);
    }
  }

  // Priority 4: newest articles without es-ES (v8-es) Gemini full audio
  if (queueItems.length < maxCount) {
    const remRes = await env.DB.prepare(
      `SELECT a.id FROM articles a
       WHERE a.explainer_data IS NOT NULL AND length(a.explainer_data) > 20
         AND NOT EXISTS (
           SELECT 1 FROM story_audio s WHERE s.article_id = a.id AND s.shot_id = 'full' AND s.provider = 'gemini' AND s.cache_key LIKE ?
         )
       ORDER BY a.published_at DESC, a.created_at DESC
       LIMIT ?`
    ).bind(`%:${AUDIO_VERSION_CURRENT}`, maxCount * 2).all();
    for (const r of remRes.results || []) {
      const dedupKey = `${r.id}:normal`;
      if (queueItems.length >= maxCount) break;
      if (seen.has(dedupKey)) continue;
      queueItems.push({ id: r.id, level: "normal", voice: "", reason: "missing_recent" });
      seen.add(dedupKey);
    }
  }

  for (const item of queueItems) {
    if (quotaExhausted) break;
    const artRow = await env.DB.prepare("SELECT * FROM articles WHERE id = ?").bind(item.id).first();
    if (!artRow) continue;
    const art = normalizeArticleRecord(artRow);
    if (!art) continue;
    const level = normalizeExplanationLevel(item.level);
    let exp = art.explainer;
    if (level !== "normal") {
      const variant = await getOrCreateArticleLevelVariant(art, level, env, { allowAi: false, persist: true });
      exp = variant?.explainer || null;
    }
    if (!exp?.scenes?.length) continue;
    const voice = VOICE_CATALOG_MAP[item.voice]?.id || VOICE_CATALOG_MAP[art.voice_name]?.id || SHOWCASE_VOICE_PINS[art.id] || "Kore";
    const errs = [];
    const res = await precacheFullArticleAudio(env, art.id, exp, voice, { forceRegenerate: true, diagErrors: errs, level });
    if (res.cached && res.provider === "gemini") {
      generated += 1;
      if (item.reason.includes("upgrade_")) upgraded24k += 1;
      if (level === "normal") {
        await env.DB.prepare("UPDATE articles SET audio_priority_at = NULL WHERE id = ?").bind(art.id).run();
      }
      details.push({ id: art.id, level, voice, reason: item.reason, bytes: res.bytes, sample_rate: res.sample_rate });
    } else {
      details.push({ id: art.id, level, voice, reason: item.reason, error: res.error });
      if (/429|quota|limit/i.test(res.error || errs.join(" "))) {
        quotaExhausted = true;
      }
    }
  }
  return { generated, upgraded_24k: upgraded24k, quota_exhausted: quotaExhausted, details };
}

async function handleGetAudioSync(request, env, rawArticleId) {
  const articleId = decodeURIComponent(String(rawArticleId || "")).trim();
  if (!articleId || !env.DB) return jsonResponse({ ok: false, synced: false }, 404);
  const url = new URL(request.url);
  await ensureDbInitialized(env, url.origin);
  const level = normalizeExplanationLevel(url.searchParams.get("level"));
  const reqVoiceRaw = (url.searchParams.get("voice") || "").trim();
  const reqVoice = VOICE_CATALOG_MAP[reqVoiceRaw]?.id || "";
  const rawVer = (url.searchParams.get("v") || AUDIO_VERSION_CURRENT).trim();
  const levelKey = buildAudioVersionForLevel(rawVer, level);

  const artRow = await env.DB.prepare("SELECT * FROM articles WHERE id = ?").bind(articleId).first();
  if (!artRow) return jsonResponse({ ok: false, synced: false, error: "not_found" }, 404);
  const art = normalizeArticleRecord(artRow);
  let exp = art?.explainer || safeJsonParse(artRow.explainer_data, null);
  let st = art?.story || safeJsonParse(artRow.story_data, null);
  if (level !== "normal" && art) {
    const variant = await getOrCreateArticleLevelVariant(art, level, env, { allowAi: false, persist: false });
    if (variant?.explainer) {
      exp = variant.explainer;
      st = null;
    }
  }
  const canonical = buildCanonicalScript(exp, level === "normal" ? st : null);
  const targetVoice = reqVoice || VOICE_CATALOG_MAP[artRow.voice_name]?.id || SHOWCASE_VOICE_PINS[articleId] || "";

  let alignment = targetVoice
    ? await readVoiceAudioAlignment(env.DB, articleId, targetVoice, levelKey, canonical.scriptHash)
    : null;
  if (!alignment && targetVoice && canonical.words.length > 0) {
    const exactKey = `${articleId}:full:${targetVoice}:${levelKey}`;
    const audioRow = await readD1AudioChunked(env.DB, exactKey);
    if (audioRow?.data) {
      const wavBytes =
        audioRow.data instanceof Uint8Array
          ? audioRow.data
          : new Uint8Array(Array.isArray(audioRow.data) ? audioRow.data : audioRow.data);
      const res = await extractRealWordTimingsFromWav(env, wavBytes, canonical);
      if (res.ok) {
        await saveVoiceAudioAlignment(env.DB, articleId, targetVoice, levelKey, res);
        alignment = {
          script_hash: res.script_hash,
          duration_sec: res.duration_sec,
          aligner: res.aligner,
          match_ratio: res.match_ratio,
          voice_name: targetVoice,
          audio_version: levelKey,
          level,
          scenes: res.scenes,
          words: res.words,
        };
      }
    }
  }
  if (!alignment && level === "normal") {
    alignment = await readAudioAlignment(env.DB, articleId, canonical.scriptHash, reqVoice || "");
  }
  if (!alignment) {
    return jsonResponse({
      ok: true,
      synced: false,
      level,
      voice_name: targetVoice,
      audio_version: levelKey,
      script_hash: canonical.scriptHash,
      words: [],
      scenes: [],
    });
  }
  return jsonResponse({ ok: true, synced: true, level, ...alignment });
}

async function handleAudioSyncBackfill(request, env) {
  if (env.CRON_SECRET) {
    const authHeader = request.headers.get("Authorization") || "";
    if (!constantTimeEqual(authHeader, `Bearer ${env.CRON_SECRET}`)) {
      return jsonResponse({ error: "unauthorized" }, 401);
    }
  }
  if (!env.DB) return jsonResponse({ error: "db_not_connected" }, 503);
  const url = new URL(request.url);
  await ensureDbInitialized(env, url.origin);
  const mode = (url.searchParams.get("mode") || "align_existing").trim();
  const rawLimit = Number.parseInt(url.searchParams.get("limit") || "5", 10);
  const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(10, rawLimit)) : 5;

  const aligned = [];
  const mismatchedPurged = [];
  const regenerated = [];
  const errors = [];
  let quotaExhausted = false;
  let resetHint = null;

  if (mode === "align_existing") {
    const rowsRes = await env.DB.prepare(
      `SELECT DISTINCT a.id, a.voice_name, a.explainer_data, a.story_data,
              (SELECT s.cache_key FROM story_audio s WHERE s.article_id = a.id AND s.shot_id = 'full' AND s.provider = 'gemini' AND s.cache_key LIKE ? ORDER BY s.created_at DESC LIMIT 1) AS audio_key
       FROM articles a
       WHERE EXISTS (SELECT 1 FROM story_audio s WHERE s.article_id = a.id AND s.shot_id = 'full' AND s.provider = 'gemini' AND s.cache_key LIKE ?)
         AND NOT EXISTS (SELECT 1 FROM audio_alignments al WHERE al.article_id = a.id)
       ORDER BY (CASE WHEN a.audio_priority_at IS NOT NULL THEN 0 ELSE 1 END), a.published_at DESC
       LIMIT ?`
    ).bind(`%:${AUDIO_VERSION_CURRENT}`, `%:${AUDIO_VERSION_CURRENT}`, limit).all();

    for (const row of rowsRes.results || []) {
      if (!row.audio_key) continue;
      const exp = safeJsonParse(row.explainer_data, null);
      const st = safeJsonParse(row.story_data, null);
      const canonical = buildCanonicalScript(exp, st);
      if (!canonical.words.length) continue;

      const audioRow = await readD1AudioChunked(env.DB, row.audio_key);
      if (!audioRow?.data) continue;
      const wavBytes = audioRow.data instanceof Uint8Array
        ? audioRow.data
        : new Uint8Array(Array.isArray(audioRow.data) ? audioRow.data : audioRow.data);

      const res = await extractRealWordTimingsFromWav(env, wavBytes, canonical);
      if (res.ok) {
        if (canonical.changed && canonical.scenes.length > 0 && exp) {
          await env.DB.prepare("UPDATE articles SET explainer_data = ? WHERE id = ?")
            .bind(JSON.stringify({ ...exp, scenes: canonical.scenes }), row.id)
            .run();
        }
        await saveVoiceAudioAlignment(env.DB, row.id, audioRow.speaker || row.voice_name || "Kore", AUDIO_VERSION_CURRENT, res);
        await env.DB.prepare("UPDATE articles SET audio_priority_at = NULL WHERE id = ?").bind(row.id).run();
        aligned.push({ id: row.id, aligner: res.aligner, match_ratio: res.match_ratio, duration_sec: res.duration_sec, words: res.words.length });
      } else if (res.mismatched) {
        await env.DB.batch([
          env.DB.prepare("DELETE FROM story_audio WHERE cache_key = ? OR (cache_key >= ? AND cache_key < ?)").bind(row.audio_key, `${row.audio_key}#c`, `${row.audio_key}#c\uffff`),
          env.DB.prepare("DELETE FROM audio_alignments WHERE article_id = ?").bind(row.id),
          env.DB.prepare("UPDATE articles SET audio_priority_at = ? WHERE id = ?").bind(new Date().toISOString(), row.id),
        ]);
        mismatchedPurged.push({ id: row.id, match_ratio: res.matchRatio, aligner: res.aligner, asr_sample: res.asrSample });
      } else {
        errors.push({ id: row.id, error: res.error });
      }
    }
  } else if (mode === "regen_gemini") {
    const bf = await runGeminiAudioPriorityBackfill(env, limit);
    regenerated.push(...(bf.details || []));
    quotaExhausted = Boolean(bf.quota_exhausted);
    if (quotaExhausted) {
      resetHint = parseGeminiRetryHint(
        (bf.details || []).map((d) => String(d.error || ""))
      );
    }
  }

  const [totRow, syncRow, gemRow, esEsRow, prioRow, unalRow, lvlQRow] = await Promise.all([
    env.DB.prepare("SELECT COUNT(*) AS cnt FROM articles").first(),
    env.DB.prepare("SELECT COUNT(*) AS cnt FROM audio_alignments").first(),
    env.DB.prepare("SELECT COUNT(DISTINCT article_id) AS cnt FROM story_audio WHERE shot_id = 'full' AND provider = 'gemini'").first(),
    env.DB.prepare("SELECT COUNT(DISTINCT article_id) AS cnt FROM story_audio WHERE shot_id = 'full' AND provider = 'gemini' AND cache_key LIKE ?").bind(`%:${AUDIO_VERSION_CURRENT}`).first(),
    env.DB.prepare("SELECT COUNT(*) AS cnt FROM articles WHERE audio_priority_at IS NOT NULL AND audio_priority_at != ''").first(),
    env.DB.prepare(
      `SELECT COUNT(*) AS cnt FROM articles a
       WHERE EXISTS (SELECT 1 FROM story_audio s WHERE s.article_id = a.id AND s.shot_id = 'full' AND s.provider = 'gemini' AND s.cache_key LIKE ?)
         AND NOT EXISTS (SELECT 1 FROM audio_alignments al WHERE al.article_id = a.id)`
    ).bind(`%:${AUDIO_VERSION_CURRENT}`).first(),
    env.DB.prepare("SELECT COUNT(*) AS cnt FROM audio_level_queue").first().catch(() => ({ cnt: 0 })),
  ]);

  const totalArticles = Number(totRow?.cnt || 0);
  const syncedTotal = Number(syncRow?.cnt || 0);
  const esEsReadyCount = Number(esEsRow?.cnt || 0);

  return jsonResponse({
    ok: true,
    mode,
    audio_version: AUDIO_VERSION_CURRENT,
    language_code: VOICE_LANGUAGE_CODE,
    aligned_count: aligned.length,
    aligned,
    mismatched_purged_count: mismatchedPurged.length,
    mismatched_purged: mismatchedPurged,
    regenerated_count: regenerated.length,
    regenerated,
    errors,
    quota_exhausted: quotaExhausted,
    reset_spain_time: resetHint?.reset_spain_time || "~09:00 hora de España",
    total_articles: totalArticles,
    full_audio_gemini: Number(gemRow?.cnt || 0),
    es_es_ready_count: esEsReadyCount,
    es_es_pending_count: Math.max(0, totalArticles - esEsReadyCount),
    synced_total: syncedTotal,
    pending_total: Math.max(0, totalArticles - syncedTotal),
    unaligned_existing: Number(unalRow?.cnt || 0),
    priority_queue_count: Number(prioRow?.cnt || 0),
    level_queue_count: Number(lvlQRow?.cnt || 0),
  });
}

async function handleGeminiAudioBackfill(request, env) {
  if (env.CRON_SECRET) {
    const authHeader = request.headers.get("Authorization") || "";
    if (!constantTimeEqual(authHeader, `Bearer ${env.CRON_SECRET}`)) {
      return jsonResponse({ error: "unauthorized" }, 401);
    }
  }
  if (!env.DB) return jsonResponse({ error: "db_not_connected" }, 503);
  const url = new URL(request.url);
  await ensureDbInitialized(env, url.origin);
  const rawLimit = Number.parseInt(url.searchParams.get("limit") || "6", 10);
  const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(12, rawLimit)) : 6;
  const result = await runGeminiAudioPriorityBackfill(env, limit);
  const pendingRow = await env.DB.prepare(
    `SELECT COUNT(*) AS cnt FROM articles a
     WHERE NOT EXISTS (SELECT 1 FROM story_audio s WHERE s.article_id = a.id AND s.shot_id = 'full' AND s.provider = 'gemini')`
  ).first();
  return jsonResponse({ ok: true, ...result, gemini_audio_pending: Number(pendingRow?.cnt || 0) });
}

async function handleFixMixedAudio(request, env) {
  if (env.CRON_SECRET) {
    const authHeader = request.headers.get("Authorization") || "";
    if (!constantTimeEqual(authHeader, `Bearer ${env.CRON_SECRET}`)) {
      return jsonResponse({ error: "unauthorized" }, 401);
    }
  }
  if (!env.DB) return jsonResponse({ error: "db_not_connected" }, 503);
  const url = new URL(request.url);
  await ensureDbInitialized(env, url.origin);
  const rawLimit = Number.parseInt(url.searchParams.get("limit") || "10", 10);
  const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(20, rawLimit)) : 10;
  const includeMissing = url.searchParams.get("include_missing") === "1";
  const forceShowcases = url.searchParams.get("force_showcases") === "1";

  const mixedRes = await env.DB.prepare(
    `SELECT article_id
     FROM story_audio
     WHERE article_id != '__voice_preview__'
     GROUP BY article_id
     HAVING COUNT(DISTINCT content_type) > 1
         OR COUNT(DISTINCT speaker) > 1
         OR COUNT(DISTINCT COALESCE(NULLIF(provider, ''), CASE WHEN content_type LIKE '%wav%' THEN 'gemini' ELSE 'workers-ai' END)) > 1
     LIMIT ?`
  )
    .bind(limit)
    .all();

  const targetIds = new Set((mixedRes.results || []).map((r) => r.article_id));
  if (forceShowcases) {
    Object.keys(CURATED_SHOWCASE_DUAL_MODE).forEach((id) => targetIds.add(id));
  }
  if (includeMissing && targetIds.size < limit) {
    const missRes = await env.DB.prepare(
      `SELECT a.id FROM articles a
       WHERE a.explainer_data IS NOT NULL AND length(a.explainer_data) > 20
         AND NOT EXISTS (
           SELECT 1 FROM story_audio s WHERE s.article_id = a.id AND s.shot_id = 'full'
         )
       ORDER BY a.published_at DESC, a.created_at DESC
       LIMIT ?`
    )
      .bind(limit - targetIds.size)
      .all();
    (missRes.results || []).forEach((r) => targetIds.add(r.id));
  }

  let fixed = 0;
  let gemini = 0;
  let workersAi = 0;
  let failed = 0;
  const details = [];

  for (const articleId of targetIds) {
    const row = await env.DB.prepare(
      "SELECT id, explainer_data, voice_name FROM articles WHERE id = ?"
    )
      .bind(articleId)
      .first();
    if (!row) {
      // Orphaned mixed audio for deleted article -> clean up
      await env.DB.prepare("DELETE FROM story_audio WHERE article_id = ?").bind(articleId).run();
      continue;
    }
    const exp = safeJsonParse(row.explainer_data, null);
    if (!exp?.scenes?.length) continue;
    const voice = VOICE_CATALOG_MAP[row.voice_name]?.id || SHOWCASE_VOICE_PINS[articleId] || "Kore";
    const res = await precacheFullArticleAudio(env, articleId, exp, voice, { forceRegenerate: true });
    if (res.cached) {
      fixed += 1;
      if (res.provider === "gemini") gemini += 1;
      else workersAi += 1;
      details.push({ id: articleId, voice, provider: res.provider, bytes: res.bytes });
    } else {
      failed += 1;
      details.push({ id: articleId, voice, error: res.error });
    }
  }

  const remainingMixed = await env.DB.prepare(
    `SELECT COUNT(*) AS cnt FROM (
       SELECT article_id FROM story_audio
       WHERE article_id != '__voice_preview__'
       GROUP BY article_id
       HAVING COUNT(DISTINCT content_type) > 1
           OR COUNT(DISTINCT speaker) > 1
           OR COUNT(DISTINCT COALESCE(NULLIF(provider, ''), CASE WHEN content_type LIKE '%wav%' THEN 'gemini' ELSE 'workers-ai' END)) > 1
     )`
  ).first();

  return jsonResponse({
    ok: true,
    checked: targetIds.size,
    fixed,
    gemini,
    workers_ai: workersAi,
    failed,
    remaining_mixed: Number(remainingMixed?.cnt || 0),
    details: details.slice(0, 10),
  });
}

async function handleAudioPrewarm(request, env) {
  if (env.CRON_SECRET) {
    const authHeader = request.headers.get("Authorization") || "";
    const expected = `Bearer ${env.CRON_SECRET}`;
    if (!constantTimeEqual(authHeader, expected)) {
      return jsonResponse({ error: "unauthorized" }, 401);
    }
  }
  if (!env.DB) return jsonResponse({ error: "db_not_connected" }, 503);

  const url = new URL(request.url);
  await ensureDbInitialized(env, url.origin);
  const rawLimit = Number.parseInt(url.searchParams.get("limit") || "10", 10);
  const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(20, rawLimit)) : 10;

  const rowsRes = await env.DB.prepare(
    `SELECT id, explainer_data, voice_name FROM articles
     WHERE explainer_data IS NOT NULL AND length(explainer_data) > 20
     ORDER BY published_at DESC, created_at DESC LIMIT ?`
  )
    .bind(limit)
    .all();

  let warmed = 0;
  let skippedCached = 0;
  let failed = 0;
  let quotaExhausted = false;

  for (const row of rowsRes.results || []) {
    if (quotaExhausted) break;
    const exp = safeJsonParse(row.explainer_data, null);
    if (!exp?.scenes?.length) continue;
    const safeVoice = VOICE_CATALOG_MAP[row.voice_name]?.id || "Kore";
    const diagErrors = [];
    const res = await precacheFullArticleAudio(env, row.id, exp, safeVoice, { diagErrors });
    if (res.skipped) {
      skippedCached += 1;
    } else if (res.cached) {
      warmed += 1;
    } else {
      failed += 1;
      if (diagErrors.some((e) => /429|4006|quota|limit/i.test(e))) {
        quotaExhausted = true;
      }
    }
  }

  return jsonResponse({
    ok: true,
    warmed,
    skipped_cached: skippedCached,
    failed,
    quota_exhausted: quotaExhausted,
  });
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
      if (pathname === "/api/manifest.webmanifest" && request.method === "GET") {
        const VALID_ICONS = {
          oscuro: "#141414",
          claro: "#faf6f1",
          cristal: "#faf6f1",
          tintado: "#f7d7e0",
        };
        let rawIcon = String(url.searchParams.get("icon") || "oscuro").trim().toLowerCase();
        if (rawIcon === "cuarzo") rawIcon = "tintado";
        const variant = Object.prototype.hasOwnProperty.call(VALID_ICONS, rawIcon) ? rawIcon : "oscuro";
        const manifest = {
          id: "/",
          name: "Swipe",
          short_name: "Swipe",
          description: "Noticias útiles diarias y conocimiento verificado en formato corto con algoritmo 100 % transparente.",
          lang: "es",
          start_url: "/",
          scope: "/",
          display: "standalone",
          display_override: ["standalone", "minimal-ui"],
          orientation: "portrait-primary",
          background_color: VALID_ICONS[variant],
          theme_color: VALID_ICONS[variant],
          categories: ["news", "education", "productivity"],
          icons: [
            { src: `/assets/icons/icon-192-${variant}.png`, sizes: "192x192", type: "image/png", purpose: "any" },
            { src: `/assets/icons/icon-192-${variant}.png`, sizes: "192x192", type: "image/png", purpose: "maskable" },
            { src: `/assets/icons/icon-512-${variant}.png`, sizes: "512x512", type: "image/png", purpose: "any" },
            { src: `/assets/icons/icon-512-${variant}.png`, sizes: "512x512", type: "image/png", purpose: "maskable" },
          ],
        };
        return new Response(JSON.stringify(manifest, null, 2), {
          status: 200,
          headers: {
            "Content-Type": "application/manifest+json; charset=utf-8",
            "Cache-Control": "public, max-age=300",
            "X-Content-Type-Options": "nosniff",
          },
        });
      }

      if (pathname.startsWith("/api/chat/")) {
        await ensureDbInitialized(env, url.origin);
        return await handleChatRequest(request, env, ctx, url);
      }

      if (pathname === "/api/recommendations" || pathname.startsWith("/api/recommendations/")) {
        await ensureDbInitialized(env, url.origin);
        return await handleRecommendationsRequest(request, env, ctx, url);
      }

      if (pathname === "/api/social" || pathname.startsWith("/api/social/")) {
        await ensureDbInitialized(env, url.origin);
        return await handleSocialRequest(request, env, ctx, url);
      }

      if (pathname === "/api/community" || pathname.startsWith("/api/community/")) {
        await ensureDbInitialized(env, url.origin);
        return await handleCommunityRequest(request, env, ctx, url);
      }

      if (pathname.startsWith("/api/comments")) {
        await ensureDbInitialized(env, url.origin);
        return await handleCommentsRequest(request, env, ctx, url);
      }

      if (pathname.startsWith("/api/media/")) {
        await ensureDbInitialized(env, url.origin);
        return await handleMediaRequest(request, env, ctx, url);
      }

      if (pathname.startsWith("/api/ai-audio/")) {
        await ensureDbInitialized(env, url.origin);
        return await handleAiAudioRequest(request, env, ctx, url, {
          synthesizeWithGeminiTts,
          parseGeminiRetryHint,
          readD1AudioChunked,
          writeD1AudioChunked,
        });
      }

      if (pathname === "/api/analytics/visit" && request.method === "POST") {
        if (!env.DB) return jsonResponse({ ok: false }, 503);
        await ensureDbInitialized(env, url.origin);
        const now = new Date();
        const spainDay = getSpainDateKey(now);
        const nowIso = now.toISOString();
        const country = String(request.cf?.country || "XX").toUpperCase().replace(/[^A-Z]/g, "").slice(0, 2) || "XX";
        const ip = String(request.headers.get("CF-Connecting-IP") || "").trim();
        const ua = String(request.headers.get("User-Agent") || "").slice(0, 180);
        const visitorHash = await sha256Hex(`${spainDay}|${env.ANALYTICS_SALT || "swipe-anon-v1"}|${ip}|${ua}`, 32);
        const cutoffDay = getSpainDateKey(new Date(now.getTime() - 35 * 86_400_000));
        await env.DB.batch([
          env.DB.prepare(
            `INSERT INTO site_analytics_visitors (spain_day, visitor_hash, country, visits_count, first_seen_at, last_seen_at)
             VALUES (?, ?, ?, 1, ?, ?)
             ON CONFLICT(spain_day, visitor_hash) DO UPDATE SET
               visits_count = visits_count + 1,
               country = excluded.country,
               last_seen_at = excluded.last_seen_at`
          ).bind(spainDay, visitorHash, country, nowIso, nowIso),
          env.DB.prepare("DELETE FROM site_analytics_visitors WHERE spain_day < ?").bind(cutoffDay),
        ]);
        return jsonResponse({ ok: true });
      }

      if (pathname === "/api/feed" && request.method === "GET") {
        return await handleGetFeed(request, env);
      }

      if (pathname.startsWith("/api/article/") && pathname.endsWith("/level") && request.method === "GET") {
        const rawArtId = pathname.slice("/api/article/".length, -"/level".length);
        return await handleGetArticleLevel(request, env, rawArtId);
      }

      if (pathname.startsWith("/api/image/") && request.method === "GET") {
        const rawId = pathname.slice("/api/image/".length);
        return await handleGetImage(request, env, ctx, rawId);
      }

      if (pathname === "/api/audio/voices" && request.method === "GET") {
        return await handleGetAudioVoices(request, env);
      }

      if (pathname.startsWith("/api/audio/preview/") && request.method === "GET") {
        const rawVoiceId = pathname.slice("/api/audio/preview/".length);
        return await handleGetVoicePreview(request, env, ctx, rawVoiceId);
      }

      if (pathname.startsWith("/api/audio/") && pathname.endsWith("/sync") && request.method === "GET") {
        const rawArtId = pathname.slice("/api/audio/".length, -"/sync".length);
        return await handleGetAudioSync(request, env, rawArtId);
      }

      if (pathname === "/api/audio/sync-backfill" && request.method === "POST") {
        return await handleAudioSyncBackfill(request, env);
      }

      if (pathname.startsWith("/api/audio/") && request.method === "GET") {
        const segments = pathname.slice("/api/audio/".length).split("/").filter(Boolean);
        if (segments.length === 2) {
          return await handleGetStoryAudio(request, env, ctx, segments[0], segments[1]);
        }
        return jsonResponse({ error: "invalid_audio_path" }, 400);
      }

      if (pathname === "/api/status" || pathname === "/data/status.json") {
        return jsonResponse(
          { error: "forbidden", message: "El estado del robot se envía solo por correo privado diario." },
          403
        );
      }

      if (pathname === "/api/cron/run" && request.method === "POST") {
        return await handleManualCronRun(request, env);
      }

      if (pathname === "/api/stories/backfill" && request.method === "POST") {
        return await handleStoriesBackfill(request, env);
      }

      if (pathname === "/api/real-photo" && request.method === "GET") {
        return await handleRealPhotoProxy(request, env, ctx, url);
      }

      if (pathname === "/api/explainer/enrich-photos" && request.method === "POST") {
        return await handleEnrichPhotos(request, env);
      }

      if (pathname === "/api/explainer/backfill" && request.method === "POST") {
        return await handleExplainerBackfill(request, env);
      }

      if (pathname === "/api/audio/prewarm" && request.method === "POST") {
        return await handleAudioPrewarm(request, env);
      }

      if (pathname === "/api/audio/prewarm-previews" && request.method === "POST") {
        return await handlePrewarmVoicePreviews(request, env);
      }

      if (pathname === "/api/audio/fix-mixed" && request.method === "POST") {
        return await handleFixMixedAudio(request, env);
      }

      if (pathname === "/api/audio/gemini-backfill" && request.method === "POST") {
        return await handleGeminiAudioBackfill(request, env);
      }

      if (pathname === "/api/articles/regenerate-recent" && request.method === "POST") {
        return await handleRegenerateRecent(request, env);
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
        includeCuriosities: true,
        curiositiesOnly: false,
      })
    );
  },
};

export {
  ALLOWED_REAL_PHOTO_CONTENT_TYPES,
  CURATED_DAILY_COVERAGE_ARTICLES,
  CURATED_POLITICS_ARTICLES,
  DEFAULT_MAX_CURIOSITIES_DAILY,
  DEFAULT_MAX_CURIOSITIES_PER_CAT,
  IMPORTANCE_HIGH_THRESHOLD,
  IMPORTANCE_MAJOR_THRESHOLD,
  buildAudioVersionForLevel,
  buildLevelVariantDeterministic,
  computeEditorialImportance,
  decorateArticleContentFields,
  detectIsBreakthrough,
  detectOldRepublication,
  executeScheduledPipeline,
  getOrCreateArticleLevelVariant,
  getSpainDateString,
  getSpainDates,
  handleRealPhotoProxy,
  importanceTierFromScore,
  inferSourceTier,
  isBreakthroughCandidate,
  isDisallowedInCuriosities,
  isEvergreenCuriosityCandidate,
  normalizeArticleRecord,
  normalizeContentMode,
  normalizeExplanationLevel,
  normalizeNewsRange,
  rankAndFilterArticles,
  refineArticleCategory,
  sniffRealPhotoContentType,
  toSpainDateKeyFromIso,
};
