-- ============================================================================
-- Swipe v3 — Esquema SQLite para Cloudflare D1 (0 €/mes, 500 MB, sin tarjeta)
-- ============================================================================
-- Cómo aplicarlo (opcional: `worker/index.js` también crea estas tablas al arrancar):
--   Cloudflare Dashboard -> D1 -> swipe-db -> Console -> pegar y ejecutar
--   o vía CLI: wrangler d1 execute swipe-db --remote --file=./d1/schema.sql
-- ============================================================================

PRAGMA foreign_keys = ON;

-- ----------------------------------------------------------------------------
-- 1. Artículos y piezas de conocimiento (16 categorías, news + evergreen)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS articles (
  id TEXT PRIMARY KEY,
  canonical_url TEXT UNIQUE NOT NULL,
  title_hash TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'news' CHECK (kind IN ('news', 'evergreen')),
  category TEXT NOT NULL,
  category_label TEXT NOT NULL,
  headline TEXT NOT NULL,
  summary_beats TEXT NOT NULL,            -- JSON array de 3-4 frases
  takeaway TEXT NOT NULL,
  voice_script TEXT NOT NULL,
  source_name TEXT NOT NULL,
  source_url TEXT NOT NULL,
  published_at TEXT NOT NULL,             -- YYYY-MM-DD
  tags TEXT NOT NULL DEFAULT '[]',        -- JSON array de strings
  image_url TEXT,
  image_prompt TEXT,
  image_alt TEXT,
  image_status TEXT NOT NULL DEFAULT 'pending' CHECK (image_status IN ('pending', 'ready', 'failed')),
  interaction_type TEXT NOT NULL DEFAULT 'parallax' CHECK (interaction_type IN ('hotspots', 'compare', 'parallax')),
  hotspots TEXT DEFAULT '[]',             -- JSON array de puntos interactivos
  compare_data TEXT,                      -- JSON object {before_label, after_label, before_note, after_note} o NULL
  reveal_data TEXT,                       -- JSON object {type, prompt, options, correct_index, answer} o NULL
  story_data TEXT,                        -- JSON legado 3D conservado sin borrar datos
  explainer_data TEXT,                    -- JSON v3 Modo Vídeo: gráficas y diagramas animados 2D
  study_data TEXT,                        -- JSON v1 Modo Texto: resumen, pasos y flashcards de estudio
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_articles_published_at
  ON articles (published_at DESC, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_articles_category
  ON articles (category, published_at DESC);

CREATE INDEX IF NOT EXISTS idx_articles_image_status
  ON articles (image_status, published_at DESC);

CREATE INDEX IF NOT EXISTS idx_articles_title_hash
  ON articles (title_hash);

-- ----------------------------------------------------------------------------
-- 2. Imágenes generadas por IA (Cloudflare Workers AI flux-1-schnell)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS article_images (
  article_id TEXT PRIMARY KEY REFERENCES articles(id) ON DELETE CASCADE,
  content_type TEXT NOT NULL,
  data BLOB NOT NULL,
  model TEXT NOT NULL,
  created_at TEXT NOT NULL
);

-- ----------------------------------------------------------------------------
-- 2b. Audio TTS natural MP3 por plano (Cloudflare Workers AI Deepgram Aura-2 ES)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS story_audio (
  cache_key TEXT PRIMARY KEY,
  article_id TEXT NOT NULL,
  shot_id TEXT NOT NULL,
  speaker TEXT NOT NULL,
  content_type TEXT NOT NULL,
  data BLOB NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_story_audio_article
  ON story_audio (article_id);

-- ----------------------------------------------------------------------------
-- 3. Registro real de ejecuciones del pipeline / cron (auditoría `/api/status`)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS pipeline_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  trigger_source TEXT NOT NULL,           -- 'cron' | 'manual' | 'github-actions'
  scheduled_cron TEXT,                    -- ej. '25 6 * * *' o NULL si manual
  started_at TEXT NOT NULL,
  finished_at TEXT NOT NULL,
  status TEXT NOT NULL,                   -- 'ok' | 'partial' | 'skipped' | 'error'
  added_count INTEGER NOT NULL DEFAULT 0,
  images_generated INTEGER NOT NULL DEFAULT 0,
  images_pending INTEGER NOT NULL DEFAULT 0,
  details TEXT
);

CREATE INDEX IF NOT EXISTS idx_pipeline_runs_started_at
  ON pipeline_runs (started_at DESC);

-- ----------------------------------------------------------------------------
-- 4. Tablas futuras preparadas para cuentas y suscripción (sin pagos activos)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS user_profiles (
  id TEXT PRIMARY KEY,
  email TEXT UNIQUE,
  display_name TEXT,
  plan TEXT NOT NULL DEFAULT 'free' CHECK (plan IN ('free', 'pro')),
  plan_status TEXT NOT NULL DEFAULT 'active' CHECK (
    plan_status IN ('active', 'trialing', 'past_due', 'canceled', 'inactive')
  ),
  billing_customer_id TEXT UNIQUE,        -- Nullable: preparado para Stripe futuro
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS user_preferences (
  user_id TEXT PRIMARY KEY REFERENCES user_profiles(id) ON DELETE CASCADE,
  weights TEXT NOT NULL DEFAULT '{}',     -- JSON {categoria: 0..100}
  active_mode TEXT NOT NULL DEFAULT 'equilibrado',
  custom_topics TEXT NOT NULL DEFAULT '[]',
  blocked_words TEXT NOT NULL DEFAULT '[]',
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS user_interactions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES user_profiles(id) ON DELETE CASCADE,
  item_id TEXT NOT NULL REFERENCES articles(id) ON DELETE CASCADE,
  liked INTEGER NOT NULL DEFAULT 0 CHECK (liked IN (0, 1)),
  disliked INTEGER NOT NULL DEFAULT 0 CHECK (disliked IN (0, 1)),
  saved INTEGER NOT NULL DEFAULT 0 CHECK (saved IN (0, 1)),
  updated_at TEXT NOT NULL,
  UNIQUE (user_id, item_id),
  CHECK (NOT (liked = 1 AND disliked = 1))
);

CREATE INDEX IF NOT EXISTS idx_user_interactions_user
  ON user_interactions (user_id, updated_at DESC);
