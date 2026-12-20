-- ============================================================================
-- Swipe — Esquema PostgreSQL completo para Supabase
-- ============================================================================
-- Cómo usar este archivo:
-- 1. Entra en tu proyecto de Supabase -> SQL Editor -> New query.
-- 2. Copia y pega todo el contenido de este archivo.
-- 3. Pulsa "Run". Es idempotente (puedes volver a ejecutarlo sin romper nada).
--
-- Seguridad aplicada:
-- - Row Level Security (RLS) activado en TODAS las tablas.
-- - `news_items`: lectura pública (anon/authenticated), escritura SOLO con `service_role`.
-- - `profiles`, `user_preferences`, `user_interactions`: acceso estrictamente
--   restringido al propio usuario (`auth.uid()`).
-- - Los campos de suscripción (`plan`, `plan_status`, `billing_customer_id`)
--   están protegidos por trigger para que ningún usuario pueda auto-cambiarse de plan.
-- ============================================================================

-- Extensión para gen_random_uuid() (ya habilitada por defecto en Supabase)
CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- ----------------------------------------------------------------------------
-- Función auxiliar: actualiza automáticamente la columna `updated_at`
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.set_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$;

-- ============================================================================
-- 1. TABLA: profiles
--    Extiende `auth.users` con datos de perfil y estado de suscripción futuro.
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.profiles (
  id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  email TEXT,
  display_name TEXT,
  plan TEXT NOT NULL DEFAULT 'free' CHECK (plan IN ('free', 'pro')),
  plan_status TEXT NOT NULL DEFAULT 'active' CHECK (
    plan_status IN ('active', 'trialing', 'past_due', 'canceled', 'inactive')
  ),
  billing_customer_id TEXT UNIQUE, -- Nullable: preparado para Stripe en el futuro (sin pagos activos ahora)
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

COMMENT ON TABLE public.profiles IS 'Perfiles de usuario de Swipe y estado de plan (preparado para suscripción futura).';
COMMENT ON COLUMN public.profiles.billing_customer_id IS 'ID de cliente de pasarela de pago futura (p. ej. Stripe). Nullable mientras la app es gratuita.';

DROP TRIGGER IF EXISTS trg_profiles_updated_at ON public.profiles;
CREATE TRIGGER trg_profiles_updated_at
  BEFORE UPDATE ON public.profiles
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

-- Protege los campos de facturación para que solo `service_role` o `postgres` puedan modificarlos
CREATE OR REPLACE FUNCTION public.protect_profile_billing_fields()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  jwt_role TEXT := COALESCE(current_setting('request.jwt.claim.role', true), '');
BEGIN
  -- Permitir cambios internos (service_role, supabase_admin, postgres / migraciones)
  IF jwt_role = 'service_role' OR current_user IN ('postgres', 'supabase_admin') THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' THEN
    NEW.plan := 'free';
    NEW.plan_status := 'active';
    NEW.billing_customer_id := NULL;
  ELSIF TG_OP = 'UPDATE' THEN
    IF NEW.plan IS DISTINCT FROM OLD.plan
       OR NEW.plan_status IS DISTINCT FROM OLD.plan_status
       OR NEW.billing_customer_id IS DISTINCT FROM OLD.billing_customer_id THEN
      RAISE EXCEPTION 'No tienes permiso para modificar los campos del plan o facturación.';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_profiles_protect_billing ON public.profiles;
CREATE TRIGGER trg_profiles_protect_billing
  BEFORE INSERT OR UPDATE ON public.profiles
  FOR EACH ROW
  EXECUTE FUNCTION public.protect_profile_billing_fields();

-- ============================================================================
-- 2. TABLA: news_items
--    Noticias y piezas diarias resumidas y deduplicadas.
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.news_items (
  id TEXT PRIMARY KEY,
  canonical_url TEXT NOT NULL UNIQUE,
  title_hash TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'news' CHECK (kind IN ('news', 'evergreen')),
  category TEXT NOT NULL CHECK (
    category IN (
      'ia', 'ciencia', 'historia', 'geografia', 'economia', 'psicologia',
      'salud', 'deporte', 'cine', 'musica', 'idiomas', 'matematicas',
      'filosofia', 'productividad', 'estudios', 'curiosidades',
      'tecnologia', 'habitos', 'desarrollo'
    )
  ),
  category_label TEXT NOT NULL,
  headline TEXT NOT NULL CHECK (char_length(trim(headline)) > 0),
  summary_beats JSONB NOT NULL DEFAULT '[]'::jsonb CHECK (
    jsonb_typeof(summary_beats) = 'array'
    AND jsonb_array_length(summary_beats) BETWEEN 1 AND 6
  ),
  takeaway TEXT NOT NULL CHECK (char_length(trim(takeaway)) > 0),
  voice_script TEXT,
  source_name TEXT NOT NULL,
  source_url TEXT NOT NULL,
  published_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  tags TEXT[] NOT NULL DEFAULT '{}',
  image JSONB,
  image_prompt TEXT,
  reveal JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Migración idempotente para instalaciones previas (v1/v2 -> v3, 16 categorías)
ALTER TABLE public.news_items ADD COLUMN IF NOT EXISTS image JSONB;
ALTER TABLE public.news_items ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT 'news';
ALTER TABLE public.news_items ADD COLUMN IF NOT EXISTS voice_script TEXT;
ALTER TABLE public.news_items ADD COLUMN IF NOT EXISTS image_prompt TEXT;
ALTER TABLE public.news_items ADD COLUMN IF NOT EXISTS reveal JSONB;
ALTER TABLE public.news_items DROP CONSTRAINT IF EXISTS news_items_category_check;
ALTER TABLE public.news_items ADD CONSTRAINT news_items_category_check CHECK (
  category IN (
    'ia', 'ciencia', 'historia', 'geografia', 'economia', 'psicologia',
    'salud', 'deporte', 'cine', 'musica', 'idiomas', 'matematicas',
    'filosofia', 'productividad', 'estudios', 'curiosidades',
    'tecnologia', 'habitos', 'desarrollo'
  )
);

COMMENT ON TABLE public.news_items IS 'Feed editorial de Swipe: noticias resumidas en español, deduplicadas por canonical_url y title_hash.';

CREATE INDEX IF NOT EXISTS idx_news_items_published_at
  ON public.news_items (published_at DESC, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_news_items_category_published
  ON public.news_items (category, published_at DESC);

CREATE INDEX IF NOT EXISTS idx_news_items_title_hash
  ON public.news_items (title_hash);

CREATE INDEX IF NOT EXISTS idx_news_items_tags_gin
  ON public.news_items USING GIN (tags);

-- ============================================================================
-- 3. TABLA: user_preferences
--    Algoritmo personalizable por usuario (pesos 0-100, modo, temas y filtros).
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.user_preferences (
  user_id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  weights JSONB NOT NULL DEFAULT '{
    "ia": 90,
    "tecnologia": 75,
    "salud": 70,
    "habitos": 65,
    "desarrollo": 65,
    "estudios": 65
  }'::jsonb CHECK (jsonb_typeof(weights) = 'object'),
  active_mode TEXT NOT NULL DEFAULT 'equilibrado',
  custom_topics TEXT[] NOT NULL DEFAULT '{}',
  blocked_words TEXT[] NOT NULL DEFAULT '{}',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

COMMENT ON TABLE public.user_preferences IS 'Preferencias del algoritmo personalizable de cada usuario (pesos 0-100 por tema, modo activo, temas extra y palabras bloqueadas).';

DROP TRIGGER IF EXISTS trg_user_preferences_updated_at ON public.user_preferences;
CREATE TRIGGER trg_user_preferences_updated_at
  BEFORE UPDATE ON public.user_preferences
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

-- ============================================================================
-- 4. TABLA: user_interactions
--    Me gusta, no me interesa y guardados por usuario y pieza.
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.user_interactions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  item_id TEXT NOT NULL REFERENCES public.news_items(id) ON DELETE CASCADE,
  liked BOOLEAN NOT NULL DEFAULT FALSE,
  disliked BOOLEAN NOT NULL DEFAULT FALSE,
  saved BOOLEAN NOT NULL DEFAULT FALSE,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT user_interactions_user_item_unique UNIQUE (user_id, item_id),
  CONSTRAINT user_interactions_like_dislike_exclusive CHECK (NOT (liked AND disliked))
);

COMMENT ON TABLE public.user_interactions IS 'Interacciones privadas del usuario (like, dislike, guardado) sobre piezas de news_items.';

CREATE INDEX IF NOT EXISTS idx_user_interactions_user_id
  ON public.user_interactions (user_id, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_user_interactions_user_saved
  ON public.user_interactions (user_id, updated_at DESC)
  WHERE saved = TRUE;

DROP TRIGGER IF EXISTS trg_user_interactions_updated_at ON public.user_interactions;
CREATE TRIGGER trg_user_interactions_updated_at
  BEFORE UPDATE ON public.user_interactions
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

-- ============================================================================
-- 5. TRIGGER AUTOMÁTICO AL REGISTRARSE EN auth.users
--    Crea la fila en `profiles` y los valores iniciales en `user_preferences`.
-- ============================================================================
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  inferred_name TEXT;
BEGIN
  inferred_name := COALESCE(
    NULLIF(trim(NEW.raw_user_meta_data ->> 'display_name'), ''),
    NULLIF(trim(NEW.raw_user_meta_data ->> 'full_name'), ''),
    NULLIF(trim(NEW.raw_user_meta_data ->> 'name'), ''),
    split_part(COALESCE(NEW.email, ''), '@', 1)
  );

  INSERT INTO public.profiles (id, email, display_name, plan, plan_status)
  VALUES (NEW.id, NEW.email, inferred_name, 'free', 'active')
  ON CONFLICT (id) DO UPDATE
    SET email = COALESCE(EXCLUDED.email, public.profiles.email);

  INSERT INTO public.user_preferences (user_id)
  VALUES (NEW.id)
  ON CONFLICT (user_id) DO NOTHING;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW
  EXECUTE FUNCTION public.handle_new_user();

-- ============================================================================
-- 6. SEGURIDAD ESTRICTA: ROW LEVEL SECURITY (RLS) Y PERMISOS
-- ============================================================================

-- Activar RLS en TODAS las tablas
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.news_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_preferences ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_interactions ENABLE ROW LEVEL SECURITY;

-- Principio de mínimo privilegio sobre tablas
REVOKE ALL ON TABLE public.profiles FROM anon, authenticated;
REVOKE ALL ON TABLE public.news_items FROM anon, authenticated;
REVOKE ALL ON TABLE public.user_preferences FROM anon, authenticated;
REVOKE ALL ON TABLE public.user_interactions FROM anon, authenticated;

-- Permisos exactos por rol
GRANT SELECT ON TABLE public.news_items TO anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE public.profiles TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.user_preferences TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.user_interactions TO authenticated;

-- ----------------------------------------------------------------------------
-- Políticas RLS: news_items
-- Lectura pública. Escritura (INSERT/UPDATE/DELETE) únicamente vía `service_role`.
-- ----------------------------------------------------------------------------
DROP POLICY IF EXISTS "news_items_public_read" ON public.news_items;
CREATE POLICY "news_items_public_read"
  ON public.news_items
  FOR SELECT
  TO anon, authenticated
  USING (true);

-- ----------------------------------------------------------------------------
-- Políticas RLS: profiles
-- Solo el propietario (`auth.uid() = id`) puede ver o editar su perfil.
-- ----------------------------------------------------------------------------
DROP POLICY IF EXISTS "profiles_select_own" ON public.profiles;
CREATE POLICY "profiles_select_own"
  ON public.profiles
  FOR SELECT
  TO authenticated
  USING (auth.uid() = id);

DROP POLICY IF EXISTS "profiles_insert_own" ON public.profiles;
CREATE POLICY "profiles_insert_own"
  ON public.profiles
  FOR INSERT
  TO authenticated
  WITH CHECK (auth.uid() = id);

DROP POLICY IF EXISTS "profiles_update_own" ON public.profiles;
CREATE POLICY "profiles_update_own"
  ON public.profiles
  FOR UPDATE
  TO authenticated
  USING (auth.uid() = id)
  WITH CHECK (auth.uid() = id);

-- ----------------------------------------------------------------------------
-- Políticas RLS: user_preferences
-- Solo el propietario (`auth.uid() = user_id`) puede leer o modificar sus preferencias.
-- ----------------------------------------------------------------------------
DROP POLICY IF EXISTS "user_preferences_select_own" ON public.user_preferences;
CREATE POLICY "user_preferences_select_own"
  ON public.user_preferences
  FOR SELECT
  TO authenticated
  USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "user_preferences_insert_own" ON public.user_preferences;
CREATE POLICY "user_preferences_insert_own"
  ON public.user_preferences
  FOR INSERT
  TO authenticated
  WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "user_preferences_update_own" ON public.user_preferences;
CREATE POLICY "user_preferences_update_own"
  ON public.user_preferences
  FOR UPDATE
  TO authenticated
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "user_preferences_delete_own" ON public.user_preferences;
CREATE POLICY "user_preferences_delete_own"
  ON public.user_preferences
  FOR DELETE
  TO authenticated
  USING (auth.uid() = user_id);

-- ----------------------------------------------------------------------------
-- Políticas RLS: user_interactions
-- Solo el propietario (`auth.uid() = user_id`) puede leer o modificar likes/guardados.
-- ----------------------------------------------------------------------------
DROP POLICY IF EXISTS "user_interactions_select_own" ON public.user_interactions;
CREATE POLICY "user_interactions_select_own"
  ON public.user_interactions
  FOR SELECT
  TO authenticated
  USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "user_interactions_insert_own" ON public.user_interactions;
CREATE POLICY "user_interactions_insert_own"
  ON public.user_interactions
  FOR INSERT
  TO authenticated
  WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "user_interactions_update_own" ON public.user_interactions;
CREATE POLICY "user_interactions_update_own"
  ON public.user_interactions
  FOR UPDATE
  TO authenticated
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "user_interactions_delete_own" ON public.user_interactions;
CREATE POLICY "user_interactions_delete_own"
  ON public.user_interactions
  FOR DELETE
  TO authenticated
  USING (auth.uid() = user_id);
