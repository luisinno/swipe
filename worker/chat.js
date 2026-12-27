/**
 * Swipe v7.5 — Modular Instagram-Style User Chat Backend (`worker/chat.js`)
 * - 100% Cloudflare D1 (`env.DB`), 0 €/mes, NO credit card, 0 npm deps
 * - Secure Web Crypto auth: PBKDF2-SHA256 (100k iter + 16B salt) + SHA-256 session tokens
 * - 1-to-1 DMs & Groups (create, add/remove members, leave)
 * - Text + Gallery Images (<= 550 KB) + Short Videos (<= 700 KB, <= 8s) + Shared Swipe Pieces
 * - Privacy & Moderation: blocks, pending message requests (`allow_strangers`), reports, delete own msg
 */

const CHAT_MAX_AVATAR_BYTES = 120 * 1024;
const CHAT_MAX_IMAGE_BYTES = 550 * 1024;
const CHAT_MAX_VIDEO_BYTES = 750 * 1024;
const CHAT_MAX_AUDIO_BYTES = 500 * 1024;
const SESSION_TTL_DAYS = 30;
const PBKDF2_ITERATIONS = 100000;

export const CHAT_INIT_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS chat_users (
    id TEXT PRIMARY KEY,
    username TEXT UNIQUE NOT NULL,
    display_name TEXT NOT NULL,
    email TEXT UNIQUE NOT NULL,
    password_hash TEXT NOT NULL,
    password_salt TEXT NOT NULL,
    avatar_data BLOB,
    avatar_type TEXT,
    allow_strangers INTEGER NOT NULL DEFAULT 0,
    recovery_code_hash TEXT,
    recovery_code_confirmed INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS chat_sessions (
    token_hash TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_chat_sessions_user ON chat_sessions (user_id)`,
  `CREATE TABLE IF NOT EXISTS chat_conversations (
    id TEXT PRIMARY KEY,
    type TEXT NOT NULL CHECK (type IN ('dm', 'group')),
    name TEXT,
    created_by TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS chat_members (
    conversation_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'member',
    status TEXT NOT NULL DEFAULT 'accepted',
    last_read_at TEXT,
    joined_at TEXT NOT NULL,
    PRIMARY KEY (conversation_id, user_id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_chat_members_user ON chat_members (user_id, status)`,
  `CREATE TABLE IF NOT EXISTS chat_messages (
    id TEXT PRIMARY KEY,
    conversation_id TEXT NOT NULL,
    sender_id TEXT NOT NULL,
    body TEXT,
    media_id TEXT,
    media_type TEXT,
    shared_article_id TEXT,
    attachment_json TEXT,
    created_at TEXT NOT NULL,
    deleted_at TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS idx_chat_messages_conv ON chat_messages (conversation_id, created_at)`,
  `CREATE TABLE IF NOT EXISTS chat_media (
    id TEXT PRIMARY KEY,
    uploader_id TEXT NOT NULL,
    conversation_id TEXT NOT NULL,
    content_type TEXT NOT NULL,
    byte_size INTEGER NOT NULL,
    data BLOB NOT NULL,
    created_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS chat_blocks (
    blocker_id TEXT NOT NULL,
    blocked_id TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (blocker_id, blocked_id)
  )`,
  `CREATE TABLE IF NOT EXISTS chat_reports (
    id TEXT PRIMARY KEY,
    reporter_id TEXT NOT NULL,
    message_id TEXT NOT NULL,
    reason TEXT NOT NULL,
    created_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS ai_assistant_messages (
    id TEXT PRIMARY KEY,
    owner_key TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
    body TEXT NOT NULL,
    article_id TEXT,
    attachment_json TEXT,
    sources_json TEXT,
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_ai_assistant_owner ON ai_assistant_messages (owner_key, created_at)`,
  `CREATE TABLE IF NOT EXISTS ai_assistant_usage (
    usage_key TEXT NOT NULL,
    day_utc TEXT NOT NULL,
    count INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (usage_key, day_utc)
  )`,
  `CREATE TABLE IF NOT EXISTS chat_password_resets (
    token_hash TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    used_at TEXT,
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_chat_pw_resets_user ON chat_password_resets (user_id)`,
  `CREATE TABLE IF NOT EXISTS chat_reset_rate_limits (
    rl_key TEXT NOT NULL,
    bucket TEXT NOT NULL,
    count INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (rl_key, bucket)
  )`,
  `CREATE TABLE IF NOT EXISTS recommendations (
    id TEXT PRIMARY KEY,
    message TEXT NOT NULL,
    contact TEXT NOT NULL DEFAULT '',
    platform TEXT NOT NULL DEFAULT '',
    user_id TEXT,
    read_at TEXT,
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_recommendations_created ON recommendations (created_at DESC)`,
  `CREATE TABLE IF NOT EXISTS user_gemini_keys (
    user_id TEXT PRIMARY KEY,
    ciphertext_b64 TEXT NOT NULL,
    iv_b64 TEXT NOT NULL,
    key_hint TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
];

const AI_GEMINI_API_BASE = 'https://generativelanguage.googleapis.com/v1beta/models';
const AI_GEMINI_TEXT_MODELS = [
  'gemini-3.5-flash-lite',
  'gemini-2.5-flash-lite',
  'gemini-2.5-flash',
  'gemini-3.8-flash',
];
const AI_LLAMA_FALLBACK_MODEL = '@cf/meta/llama-3.1-8b-instruct';
const AI_DAILY_LIMIT_USER = 20;
const AI_DAILY_LIMIT_GUEST = 5;
const AI_DAILY_LIMIT_GUEST_IP = 12;
export const AI_DAILY_LIMIT_BYOK_USER = 80;
export const AI_DAILY_LIMIT_BYOK_GUEST = 40;

const GEMINI_KEY_FORMAT_RE = /^[A-Za-z0-9._~+=-]{20,256}$/;

export function isValidGeminiKeyFormat(raw) {
  const clean = String(raw || '').trim();
  if (!clean || /^https?:\/\//i.test(clean)) return false;
  return GEMINI_KEY_FORMAT_RE.test(clean);
}

export function maskGeminiKey(raw) {
  const clean = String(raw || '').trim();
  if (clean.length < 4) return '••••';
  return `••••${clean.slice(-4)}`;
}

export function redactGeminiKeys(str) {
  return String(str || '')
    .replace(/AIza[0-9A-Za-z_-]{10,}/g, '[redacted]')
    .replace(/\bAQ\.[0-9A-Za-z._-]{12,}/g, '[redacted]');
}

function bytesToBase64(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 1) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

async function deriveUserKeyCryptoKey(env) {
  const seed = `${String(env?.USER_KEY_SECRET || env?.GEMINI_API_KEY || env?.RESEND_API_KEY || 'swipe-local-kdf').trim()}|swipe-byok-v1`;
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(seed));
  return crypto.subtle.importKey('raw', digest, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}

export async function encryptUserGeminiKey(env, plainKey) {
  const clean = String(plainKey || '').trim();
  if (!isValidGeminiKeyFormat(clean)) {
    throw new Error('invalid_gemini_key_format');
  }
  const cryptoKey = await deriveUserKeyCryptoKey(env);
  const iv = new Uint8Array(12);
  crypto.getRandomValues(iv);
  const ctBuf = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    cryptoKey,
    new TextEncoder().encode(clean)
  );
  return {
    ciphertext_b64: bytesToBase64(new Uint8Array(ctBuf)),
    iv_b64: bytesToBase64(iv),
    key_hint: maskGeminiKey(clean),
  };
}

export async function decryptUserGeminiKey(env, ciphertextB64, ivB64) {
  const cryptoKey = await deriveUserKeyCryptoKey(env);
  const iv = decodeBase64(ivB64);
  const ct = decodeBase64(ciphertextB64);
  const plainBuf = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, cryptoKey, ct);
  return new TextDecoder().decode(plainBuf).trim();
}

export async function resolveEffectiveGeminiKey(request, db, env, user = null) {
  // 1) Logged-in account encrypted key in D1
  if (db && user?.id) {
    try {
      const row = await db
        .prepare('SELECT ciphertext_b64, iv_b64, key_hint, updated_at FROM user_gemini_keys WHERE user_id = ? LIMIT 1')
        .bind(user.id)
        .first();
      if (row?.ciphertext_b64 && row?.iv_b64) {
        const plain = await decryptUserGeminiKey(env, row.ciphertext_b64, row.iv_b64);
        if (isValidGeminiKeyFormat(plain)) {
          return {
            apiKey: plain,
            isUserKey: true,
            source: 'user_account',
            keyHint: row.key_hint || maskGeminiKey(plain),
            updatedAt: row.updated_at || null,
          };
        }
      }
    } catch {
      // Fall back safely to device header or Swipe default
    }
  }

  // 2) Device-encrypted key forwarded ONLY via header (never URL)
  const hdrKey = String(
    request?.headers?.get('X-Swipe-User-Gemini-Key') ||
      request?.headers?.get('x-swipe-user-gemini-key') ||
      ''
  ).trim();
  if (isValidGeminiKeyFormat(hdrKey)) {
    return {
      apiKey: hdrKey,
      isUserKey: true,
      source: 'user_device',
      keyHint: maskGeminiKey(hdrKey),
      updatedAt: null,
    };
  }

  // 3) Swipe built-in free-tier Gemini key
  return {
    apiKey: String(env?.GEMINI_API_KEY || '').trim(),
    isUserKey: false,
    source: 'swipe',
    keyHint: '',
    updatedAt: null,
  };
}

async function validateGeminiKeyWithGoogle(apiKey) {
  const probeModels = ['gemini-2.5-flash-lite', 'gemini-3.5-flash-lite'];
  let sawModelNotFound = false;

  for (const model of probeModels) {
    try {
      const res = await fetch(`${AI_GEMINI_API_BASE}/${encodeURIComponent(model)}:generateContent`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'x-goog-api-key': apiKey,
        },
        body: JSON.stringify({
          contents: [{ role: 'user', parts: [{ text: 'ok' }] }],
          generationConfig: { maxOutputTokens: 4 },
        }),
        signal: AbortSignal.timeout(7000),
      });
      if (res.ok) return { valid: true, model };

      const errText = redactGeminiKeys(await res.text().catch(() => ''));
      if (res.status === 404) {
        sawModelNotFound = true;
        continue;
      }
      if (res.status === 400 || res.status === 401 || /API_KEY_INVALID/i.test(errText)) {
        return {
          valid: false,
          reason: 'invalid_key',
          status: res.status,
          message: 'Google no reconoce esa clave. Comprueba que la copiaste entera, sin espacios, y que no esté borrada.',
        };
      }
      if (res.status === 403) {
        return {
          valid: false,
          reason: 'forbidden',
          status: res.status,
          message: 'Google ha rechazado esa clave por permisos o restricciones (o la API de Gemini no está activa en ese proyecto). Crea una clave gratuita nueva en Google AI Studio.',
        };
      }
      if (res.status === 429) {
        return {
          valid: false,
          reason: 'quota',
          status: res.status,
          message: 'Tu clave existe, pero ahora mismo agotó su cuota gratuita de Google. Espera un rato o prueba con otra clave.',
        };
      }
      if (res.status >= 500) {
        return {
          valid: false,
          reason: 'google_unavailable',
          status: res.status,
          message: 'Los servidores de Google Gemini están teniendo problemas ahora mismo. Inténtalo de nuevo en un minuto.',
        };
      }
      return {
        valid: false,
        reason: 'unexpected',
        status: res.status,
        message: 'Google no ha permitido usar esa clave ahora mismo. Revisa que esté activa en Google AI Studio.',
      };
    } catch {
      return {
        valid: false,
        reason: 'network',
        networkError: true,
        message: 'No se pudo conectar con Google para comprobar tu clave. Inténtalo de nuevo en unos segundos.',
      };
    }
  }

  if (sawModelNotFound) {
    try {
      const res = await fetch(`${AI_GEMINI_API_BASE}?pageSize=1`, {
        method: 'GET',
        headers: { 'x-goog-api-key': apiKey },
        signal: AbortSignal.timeout(6000),
      });
      if (res.ok) {
        const data = await res.json().catch(() => ({}));
        if (Array.isArray(data?.models)) {
          return { valid: true, model: 'models-list' };
        }
      }
      if (res.status === 400 || res.status === 401) {
        return {
          valid: false,
          reason: 'invalid_key',
          status: res.status,
          message: 'Google no reconoce esa clave. Comprueba que la copiaste entera, sin espacios, y que no esté borrada.',
        };
      }
      if (res.status === 403) {
        return {
          valid: false,
          reason: 'forbidden',
          status: res.status,
          message: 'Google ha rechazado esa clave por permisos o restricciones (o la API de Gemini no está activa en ese proyecto). Crea una clave gratuita nueva en Google AI Studio.',
        };
      }
      if (res.status === 429) {
        return {
          valid: false,
          reason: 'quota',
          status: res.status,
          message: 'Tu clave existe, pero ahora mismo agotó su cuota gratuita de Google. Espera un rato o prueba con otra clave.',
        };
      }
    } catch {
      return {
        valid: false,
        reason: 'network',
        networkError: true,
        message: 'No se pudo conectar con Google para comprobar tu clave. Inténtalo de nuevo en unos segundos.',
      };
    }
  }

  return {
    valid: false,
    reason: 'google_unavailable',
    message: 'No se pudo validar tu clave con Gemini ahora mismo. Inténtalo de nuevo en un minuto.',
  };
}

const SPANISH_STOPWORDS = new Set([
  'para', 'como', 'esto', 'esta', 'este', 'sobre', 'entre', 'desde', 'hasta', 'pero',
  'porque', 'cuando', 'donde', 'quien', 'cual', 'cuales', 'tiene', 'tienen', 'puede',
  'pueden', 'hacer', 'algo', 'nada', 'todo', 'todos', 'esta', 'estan', 'esta', 'unos',
  'unas', 'mas', 'menos', 'muy', 'solo', 'hola', 'dime', 'puedes', 'ayuda', 'ayudame',
  'explica', 'explicame', 'resume', 'resumeme', 'noticia', 'pieza', 'video', 'swipe',
]);

export function getUtcDayKey() {
  return new Date().toISOString().slice(0, 10);
}

export function getSpainResetLabel() {
  // 00:00 UTC resets at 01:00 CET (winter) or 02:00 CEST (summer)
  const now = new Date();
  const nextUtc = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1, 0, 0, 0));
  const spainHour = nextUtc.toLocaleTimeString('es-ES', {
    timeZone: 'Europe/Madrid',
    hour: '2-digit',
    minute: '2-digit',
  });
  return `${spainHour} (hora de España)`;
}

function extractSearchKeywords(text) {
  const clean = String(text || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ');
  return [...new Set(clean.split(/\s+/).filter((w) => w.length >= 4 && !SPANISH_STOPWORDS.has(w)))].slice(0, 5);
}

export async function resolveAiIdentity(request, db, url) {
  const me = await requireAuth(request, db, url);
  if (me) {
    return {
      isGuest: false,
      user: me,
      ownerKey: `usr:${me.id}`,
      usageKey: `usr:${me.id}`,
      ipUsageKey: null,
      dailyLimit: AI_DAILY_LIMIT_USER,
    };
  }
  const rawGuest = (request.headers.get('X-Swipe-Guest') || request.headers.get('x-swipe-guest') || '').trim();
  const guestId = /^[a-zA-Z0-9_-]{8,48}$/.test(rawGuest) ? rawGuest : '';
  const ip = request.headers.get('CF-Connecting-IP') || request.headers.get('x-forwarded-for') || 'unknown';
  const ipHash = (await sha256Hex(`swipe-guest-ip:${ip}`)).slice(0, 20);
  const stableGuest = guestId || `ip-${ipHash}`;
  return {
    isGuest: true,
    user: null,
    ownerKey: `guest:${stableGuest}`,
    usageKey: `guest:${stableGuest}`,
    ipUsageKey: `ip:${ipHash}`,
    dailyLimit: AI_DAILY_LIMIT_GUEST,
  };
}

export async function getUsageCount(db, usageKey, dayUtc) {
  if (!usageKey) return 0;
  const row = await db
    .prepare('SELECT count FROM ai_assistant_usage WHERE usage_key = ? AND day_utc = ?')
    .bind(usageKey, dayUtc)
    .first();
  return Number(row?.count || 0);
}

export async function incrementUsageCount(db, usageKey, dayUtc) {
  if (!usageKey) return;
  const nowIso = new Date().toISOString();
  await db
    .prepare(
      `INSERT INTO ai_assistant_usage (usage_key, day_utc, count, updated_at)
       VALUES (?, ?, 1, ?)
       ON CONFLICT(usage_key, day_utc) DO UPDATE SET count = count + 1, updated_at = excluded.updated_at`
    )
    .bind(usageKey, dayUtc, nowIso)
    .run();
}

export async function buildUsagePayload(db, identity, dayUtc, usingOwnKey = false) {
  const used = await getUsageCount(db, identity.usageKey, dayUtc);
  const limit = identity.dailyLimit;
  return {
    used,
    limit,
    remaining: Math.max(0, limit - used),
    reset_spain_time: getSpainResetLabel(),
    is_guest: identity.isGuest,
    using_own_key: Boolean(usingOwnKey),
  };
}

export async function callGeminiAssistantText(env, systemInstruction, historyMsgs, userPrompt, apiKeyOverride = '') {
  const apiKey = String(apiKeyOverride || env.GEMINI_API_KEY || '').trim();
  if (!apiKey) return { reply: null, model: null, errors: ['missing_gemini_key'], invalidKey: false };

  const contents = [];
  for (const h of historyMsgs) {
    contents.push({
      role: h.role === 'assistant' ? 'model' : 'user',
      parts: [{ text: String(h.body || '').slice(0, 1200) }],
    });
  }
  contents.push({
    role: 'user',
    parts: [{ text: userPrompt }],
  });

  const errors = [];
  for (const model of AI_GEMINI_TEXT_MODELS) {
    try {
      const res = await fetch(`${AI_GEMINI_API_BASE}/${encodeURIComponent(model)}:generateContent`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'x-goog-api-key': apiKey,
        },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: systemInstruction }] },
          contents,
          generationConfig: {
            temperature: 0.45,
            maxOutputTokens: 520,
          },
        }),
        signal: AbortSignal.timeout(8000),
      });
      if (!res.ok) {
        errors.push(`${model}:${res.status}`);
        if (res.status === 401 || res.status === 403) {
          return { reply: null, model: null, errors, invalidKey: true };
        }
        continue;
      }
      const data = await res.json();
      const text = (data?.candidates?.[0]?.content?.parts || [])
        .map((p) => p?.text || '')
        .join('')
        .trim();
      if (text) return { reply: text, model, errors, invalidKey: false };
      errors.push(`${model}:empty`);
    } catch (err) {
      errors.push(`${model}:${redactGeminiKeys(String(err?.message || 'err')).slice(0, 40)}`);
    }
  }
  return { reply: null, model: null, errors, invalidKey: false };
}

export async function callWorkersAiAssistantText(env, systemInstruction, historyMsgs, userPrompt) {
  if (!env.AI) return null;
  try {
    const messages = [{ role: 'system', content: systemInstruction }];
    for (const h of historyMsgs.slice(-4)) {
      messages.push({ role: h.role === 'assistant' ? 'assistant' : 'user', content: String(h.body || '').slice(0, 800) });
    }
    messages.push({ role: 'user', content: userPrompt });
    const res = await env.AI.run(AI_LLAMA_FALLBACK_MODEL, {
      messages,
      max_tokens: 460,
      temperature: 0.45,
    });
    const text = String(res?.response || res?.result?.response || '').trim();
    return text ? { reply: text, model: AI_LLAMA_FALLBACK_MODEL } : null;
  } catch {
    return null;
  }
}

async function fetchSwipeArticlesContext(db, articleId, userMessage) {
  const matched = [];
  if (articleId) {
    const row = await db
      .prepare(
        'SELECT id, headline, category, category_label, source_name, source_url, summary_beats, takeaway FROM articles WHERE id = ?'
      )
      .bind(articleId)
      .first();
    if (row) matched.push(row);
  }
  if (!matched.length) {
    const kws = extractSearchKeywords(userMessage);
    if (kws.length > 0) {
      const clauses = kws.map(() => '(lower(headline) LIKE ? OR lower(takeaway) LIKE ? OR lower(category_label) LIKE ?)').join(' OR ');
      const binds = [];
      for (const kw of kws) {
        binds.push(`%${kw}%`, `%${kw}%`, `%${kw}%`);
      }
      const res = await db
        .prepare(
          `SELECT id, headline, category, category_label, source_name, source_url, summary_beats, takeaway
           FROM articles WHERE ${clauses} ORDER BY published_at DESC LIMIT 3`
        )
        .bind(...binds)
        .all();
      for (const r of res.results || []) matched.push(r);
    } else if (/novedad|hoy|feed|reciente|noticias/i.test(userMessage)) {
      const res = await db
        .prepare(
          `SELECT id, headline, category, category_label, source_name, source_url, summary_beats, takeaway
           FROM articles ORDER BY published_at DESC, created_at DESC LIMIT 3`
        )
        .all();
      for (const r of res.results || []) matched.push(r);
    }
  }
  return matched;
}

function hydrateAiMessageRow(row, articleMap) {
  let sources = [];
  try {
    sources = row.sources_json ? JSON.parse(row.sources_json) : [];
  } catch {
    sources = [];
  }
  return {
    id: row.id,
    role: row.role,
    body: row.body,
    article_id: row.article_id || null,
    shared_article: row.article_id ? articleMap.get(row.article_id) || null : null,
    attachment: (() => {
      if (!row.attachment_json) return null;
      try { return JSON.parse(row.attachment_json); } catch { return null; }
    })(),
    sources: Array.isArray(sources) ? sources : [],
    can_play_audio: row.role === 'assistant',
    created_at: row.created_at,
  };
}

async function handleAiGetMessages(request, env, db, url) {
  const identity = await resolveAiIdentity(request, db, url);
  const eff = await resolveEffectiveGeminiKey(request, db, env, identity.user);
  if (eff.isUserKey) {
    identity.dailyLimit = identity.isGuest ? AI_DAILY_LIMIT_BYOK_GUEST : AI_DAILY_LIMIT_BYOK_USER;
  }
  const dayUtc = getUtcDayKey();
  const rowsRes = await db
    .prepare(
      `SELECT id, role, body, article_id, attachment_json, sources_json, created_at
       FROM ai_assistant_messages WHERE owner_key = ?
       ORDER BY created_at ASC LIMIT 60`
    )
    .bind(identity.ownerKey)
    .all();
  const rawList = rowsRes.results || [];
  const artIds = [...new Set(rawList.map((r) => r.article_id).filter(Boolean))];
  const artMap = new Map();
  for (const aid of artIds.slice(0, 20)) {
    const a = await db
      .prepare('SELECT id, headline, category, category_label, source_name, takeaway FROM articles WHERE id = ?')
      .bind(aid)
      .first();
    if (a) artMap.set(aid, a);
  }
  const usage = await buildUsagePayload(db, identity, dayUtc, eff.isUserKey);
  return chatJson({
    messages: rawList.map((r) => hydrateAiMessageRow(r, artMap)),
    usage,
    is_guest: identity.isGuest,
  });
}

async function handleAiSendMessage(request, env, db, url, ctx) {
  const identity = await resolveAiIdentity(request, db, url);
  const eff = await resolveEffectiveGeminiKey(request, db, env, identity.user);
  if (eff.isUserKey) {
    identity.dailyLimit = identity.isGuest ? AI_DAILY_LIMIT_BYOK_GUEST : AI_DAILY_LIMIT_BYOK_USER;
  }
  const dayUtc = getUtcDayKey();
  const resetLabel = getSpainResetLabel();
  const wantStream = url.searchParams.get('stream') === '1';

  const body = await readJsonBody(request);
  if (!body) return chatJson({ error: 'json_invalido' }, 400);
  const text = String(body.message || '').trim().slice(0, 900);
  const articleId = body.article_id ? String(body.article_id).trim().slice(0, 120) : null;
  const userAttachment = body.attachment && typeof body.attachment === 'object' ? body.attachment : null;
  const userAttJson = userAttachment ? JSON.stringify(userAttachment) : null;
  const wantAiAudio = Boolean(body.want_audio) || /\b(en\s+audio|nota\s+de\s+voz|l[eé]emelo|d[ií]melo\s+en\s+voz|con\s+voz|escuchar)\b/i.test(text);
  if (!text && !userAttachment) return chatJson({ error: 'mensaje_vacio', message: 'Escribe una pregunta o adjunta algo.' }, 400);

  const used = await getUsageCount(db, identity.usageKey, dayUtc);
  if (used >= identity.dailyLimit) {
    return chatJson(
      {
        error: 'daily_limit_reached',
        limit_reached: true,
        message: identity.isGuest
          ? `Has usado tus ${identity.dailyLimit} mensajes gratis de hoy. Crea una cuenta gratis para tener ${eff.isUserKey ? AI_DAILY_LIMIT_BYOK_USER : AI_DAILY_LIMIT_USER}/día o vuelve a las ${resetLabel}.`
          : `Has alcanzado tu límite diario (${identity.dailyLimit}/${identity.dailyLimit}). Se reinicia a las ${resetLabel}.`,
        usage: { used, limit: identity.dailyLimit, remaining: 0, reset_spain_time: resetLabel, is_guest: identity.isGuest, using_own_key: eff.isUserKey },
      },
      429
    );
  }

  if (!eff.isUserKey && identity.isGuest && identity.ipUsageKey) {
    const ipUsed = await getUsageCount(db, identity.ipUsageKey, dayUtc);
    if (ipUsed >= AI_DAILY_LIMIT_GUEST_IP) {
      return chatJson(
        {
          error: 'guest_ip_limit_reached',
          limit_reached: true,
          message: `Límite diario de invitado alcanzado. Crea una cuenta gratis o vuelve a las ${resetLabel}.`,
          usage: { used, limit: identity.dailyLimit, remaining: 0, reset_spain_time: resetLabel, is_guest: true, using_own_key: false },
        },
        429
      );
    }
  }

  const contextArticles = await fetchSwipeArticlesContext(db, articleId, text);
  const sources = contextArticles
    .filter((a) => a.source_name)
    .map((a) => ({ name: a.source_name, url: a.source_url || '', article_id: a.id }))
    .slice(0, 3);

  const contextBlock = contextArticles.length
    ? contextArticles
        .map((a, idx) => {
          let beats = [];
          try {
            beats = Array.isArray(a.summary_beats) ? a.summary_beats : JSON.parse(a.summary_beats || '[]');
          } catch {
            beats = [];
          }
          return `[Pieza Swipe ${idx + 1}] Título: ${a.headline} | Categoría: ${a.category_label} | Fuente: ${a.source_name} (${a.source_url || ''})\nPuntos verificados: ${beats.join(' · ')}\nIdea clave: ${a.takeaway || ''}`;
        })
        .join('\n\n')
    : '(No hay una pieza concreta adjunta para esta consulta.)';

  const historyRes = await db
    .prepare(
      `SELECT role, body FROM ai_assistant_messages
       WHERE owner_key = ? ORDER BY created_at DESC LIMIT 6`
    )
    .bind(identity.ownerKey)
    .all();
  const historyMsgs = [...(historyRes.results || [])].reverse();

  const systemInstruction =
    'Eres el Asistente de Swipe, un colega inteligente y cercano dentro de la app Swipe.\n' +
    'REGLAS:\n' +
    '- Responde siempre en español natural, claro y directo (corto: 1-3 párrafos breves o viñetas limpias).\n' +
    '- NO actúes como un buscador que pega enlaces sin explicar. Ayuda de verdad: explica fácil, resume, pon ejemplos cotidianos o haz preguntas tipo examen si te lo piden.\n' +
    '- Si el usuario pregunta por una pieza de Swipe o te compartimos contexto de Swipe abajo, básate fielmente en esos hechos verificados y cita la fuente al final (ej. «Fuente: NASA»). No inventes cifras ni fechas.\n' +
    '- Si la pregunta es de cultura general o estudio externo, responde claro y cita la fuente fiable cuando corresponda.\n' +
    '- Si no sabes algo con seguridad, dilo honestamente.';

  const fullUserPrompt = `CONTEXTO VERIFICADO DE SWIPE:\n${contextBlock}\n\nPREGUNTA DEL USUARIO:\n${text}`;

  // Fast SSE streaming path (shows tokens immediately inside chat bubble!)
  if (wantStream && eff.apiKey) {
    const contents = [];
    for (const h of historyMsgs) {
      contents.push({
        role: h.role === 'assistant' ? 'model' : 'user',
        parts: [{ text: String(h.body || '').slice(0, 1200) }],
      });
    }
    contents.push({ role: 'user', parts: [{ text: fullUserPrompt }] });

    let upstreamRes = null;
    let streamModel = null;
    for (const model of AI_GEMINI_TEXT_MODELS) {
      try {
        const res = await fetch(`${AI_GEMINI_API_BASE}/${encodeURIComponent(model)}:streamGenerateContent?alt=sse`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json; charset=utf-8',
            'x-goog-api-key': eff.apiKey,
          },
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: systemInstruction }] },
            contents,
            generationConfig: { temperature: 0.45, maxOutputTokens: 520 },
          }),
          signal: AbortSignal.timeout(12000),
        });
        if (res.ok && res.body) {
          upstreamRes = res;
          streamModel = model;
          break;
        }
      } catch {
        // try next Flash-Lite model
      }
    }

    if (upstreamRes) {
      const nowIso = new Date().toISOString();
      const assistantIso = new Date(Date.now() + 10).toISOString();
      const userMsgId = randomId('aim');
      const asstMsgId = randomId('aia');
      const primaryArticleId = articleId || contextArticles[0]?.id || null;
      const sourcesJson = sources.length ? JSON.stringify(sources) : null;
      let aiAtt = null;
      if (wantAiAudio) {
        aiAtt = { kind: 'audio', url: `/api/ai-audio/chat-ai/${asstMsgId}`, label: 'Respuesta con voz Gemini' };
      } else if (/\b(examen|pregunta|quiz|test|estudiar)\b/i.test(text)) {
        aiAtt = { kind: 'sticker', url: '/assets/stickers/modo-examen.svg', label: 'Modo examen' };
      } else if (/\b(brutal|incre[ií]ble|wow|flipo|genial)\b/i.test(text)) {
        aiAtt = { kind: 'gif', url: '/assets/gifs/brutal.gif', label: '¡Brutal!' };
      } else if (sources[0]?.url && /^https:\/\//i.test(sources[0].url)) {
        let dom = 'fuente';
        try { dom = new URL(sources[0].url).hostname.replace(/^www\./, ''); } catch {}
        aiAtt = { kind: 'link', url: sources[0].url, domain: dom, title: `${sources[0].name} · ${contextArticles[0]?.headline || 'Fuente verificada'}`.slice(0, 100) };
      }
      const aiAttJson = aiAtt ? JSON.stringify(aiAtt) : null;
      const sharedArt = primaryArticleId && contextArticles[0]
        ? {
            id: contextArticles[0].id,
            headline: contextArticles[0].headline,
            category: contextArticles[0].category,
            category_label: contextArticles[0].category_label,
            source_name: contextArticles[0].source_name,
            takeaway: contextArticles[0].takeaway,
          }
        : null;

      const { readable, writable } = new TransformStream();
      const writer = writable.getWriter();
      const encoder = new TextEncoder();
      const decoder = new TextDecoder();
      const sendSse = async (obj) => {
        await writer.write(encoder.encode(`data: ${JSON.stringify(obj)}\n\n`));
      };

      const streamTask = (async () => {
        let fullText = '';
        let buf = '';
        try {
          await sendSse({
            type: 'meta',
            model_used: streamModel,
            user_message: { id: userMsgId, role: 'user', body: text, article_id: articleId, shared_article: null, sources: [], created_at: nowIso },
            assistant_id: asstMsgId,
            shared_article: sharedArt,
            sources,
            created_at: assistantIso,
          });
          const reader = upstreamRes.body.getReader();
          while (true) {
            const { value, done } = await reader.read();
            if (done) break;
            buf += decoder.decode(value, { stream: true });
            const lines = buf.split('\n');
            buf = lines.pop() || '';
            for (const line of lines) {
              const trimmed = line.trim();
              if (!trimmed.startsWith('data:')) continue;
              const payloadStr = trimmed.slice(5).trim();
              if (!payloadStr || payloadStr === '[DONE]') continue;
              try {
                const parsed = JSON.parse(payloadStr);
                const chunk = (parsed?.candidates?.[0]?.content?.parts || [])
                  .map((p) => p?.text || '')
                  .join('');
                if (chunk) {
                  fullText += chunk;
                  await sendSse({ type: 'delta', text: chunk });
                }
              } catch {
                // ignore malformed SSE chunk
              }
            }
          }
          const finalReply = fullText.trim();
          if (finalReply) {
            await db.batch([
              db
                .prepare(
                  `INSERT INTO ai_assistant_messages (id, owner_key, role, body, article_id, attachment_json, sources_json, created_at)
                   VALUES (?, ?, 'user', ?, ?, ?, NULL, ?)`
                )
                .bind(userMsgId, identity.ownerKey, text, articleId, userAttJson, nowIso),
              db
                .prepare(
                  `INSERT INTO ai_assistant_messages (id, owner_key, role, body, article_id, attachment_json, sources_json, created_at)
                   VALUES (?, ?, 'assistant', ?, ?, ?, ?, ?)`
                )
                .bind(asstMsgId, identity.ownerKey, finalReply, primaryArticleId, aiAttJson, sourcesJson, assistantIso),
            ]);
            await incrementUsageCount(db, identity.usageKey, dayUtc);
            if (identity.isGuest && identity.ipUsageKey) {
              await incrementUsageCount(db, identity.ipUsageKey, dayUtc);
            }
          }
          const nextUsage = await buildUsagePayload(db, identity, dayUtc, eff.isUserKey);
          await sendSse({
            type: 'done',
            usage: nextUsage,
            model_used: streamModel,
            assistant_message: {
              id: asstMsgId,
              role: 'assistant',
              body: finalReply,
              article_id: primaryArticleId,
              shared_article: sharedArt,
              attachment: aiAtt,
              can_play_audio: true,
              sources,
              created_at: assistantIso,
            },
          });
        } catch (err) {
          await sendSse({ type: 'error', message: String(err?.message || 'Error en streaming').slice(0, 120) }).catch(() => {});
        } finally {
          await writer.close().catch(() => {});
        }
      })();
      if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(streamTask);

      return new Response(readable, {
        status: 200,
        headers: {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          'X-Content-Type-Options': 'nosniff',
        },
      });
    }
  }

  let result = await callGeminiAssistantText(env, systemInstruction, historyMsgs, fullUserPrompt, eff.apiKey);
  if (!result.reply && eff.isUserKey && result.invalidKey) {
    return chatJson(
      {
        error: 'invalid_user_gemini_key',
        message: 'Tu clave de Google AI Studio no es válida o fue revocada. Revísala o desconéctala en Ajustes.',
        usage: await buildUsagePayload(db, identity, dayUtc, true),
      },
      400
    );
  }
  if (!result.reply) {
    const llama = await callWorkersAiAssistantText(env, systemInstruction, historyMsgs, fullUserPrompt);
    if (llama?.reply) result = { reply: llama.reply, model: llama.model, errors: result.errors };
  }

  if (!result.reply) {
    return chatJson(
      {
        error: 'ai_quota_exhausted',
        limit_reached: true,
        message: `La cuota gratuita del asistente está temporalmente agotada. Vuelve a intentarlo a partir de las ${resetLabel}.`,
        usage: await buildUsagePayload(db, identity, dayUtc, eff.isUserKey),
      },
      429
    );
  }

  const nowIso = new Date().toISOString();
  const assistantIso = new Date(Date.now() + 10).toISOString();
  const userMsgId = randomId('aim');
  const asstMsgId = randomId('aia');
  const primaryArticleId = articleId || contextArticles[0]?.id || null;
  const sourcesJson = sources.length ? JSON.stringify(sources) : null;
  let aiAttFallback = null;
  if (wantAiAudio) {
    aiAttFallback = { kind: 'audio', url: `/api/ai-audio/chat-ai/${asstMsgId}`, label: 'Respuesta con voz Gemini' };
  } else if (/\b(examen|pregunta|quiz|test|estudiar)\b/i.test(text)) {
    aiAttFallback = { kind: 'sticker', url: '/assets/stickers/modo-examen.svg', label: 'Modo examen' };
  } else if (/\b(brutal|incre[ií]ble|wow|flipo|genial)\b/i.test(text)) {
    aiAttFallback = { kind: 'gif', url: '/assets/gifs/brutal.gif', label: '¡Brutal!' };
  } else if (sources[0]?.url && /^https:\/\//i.test(sources[0].url)) {
    let dom = 'fuente';
    try { dom = new URL(sources[0].url).hostname.replace(/^www\./, ''); } catch {}
    aiAttFallback = { kind: 'link', url: sources[0].url, domain: dom, title: `${sources[0].name} · ${contextArticles[0]?.headline || 'Fuente verificada'}`.slice(0, 100) };
  }
  const aiAttFallbackJson = aiAttFallback ? JSON.stringify(aiAttFallback) : null;

  await db.batch([
    db
      .prepare(
        `INSERT INTO ai_assistant_messages (id, owner_key, role, body, article_id, attachment_json, sources_json, created_at)
         VALUES (?, ?, 'user', ?, ?, ?, NULL, ?)`
      )
      .bind(userMsgId, identity.ownerKey, text, articleId, userAttJson, nowIso),
    db
      .prepare(
        `INSERT INTO ai_assistant_messages (id, owner_key, role, body, article_id, attachment_json, sources_json, created_at)
         VALUES (?, ?, 'assistant', ?, ?, ?, ?, ?)`
      )
      .bind(asstMsgId, identity.ownerKey, result.reply, primaryArticleId, aiAttFallbackJson, sourcesJson, assistantIso),
  ]);

  await incrementUsageCount(db, identity.usageKey, dayUtc);
  if (identity.isGuest && identity.ipUsageKey) {
    await incrementUsageCount(db, identity.ipUsageKey, dayUtc);
  }

  const artMap = new Map();
  for (const a of contextArticles) {
    artMap.set(a.id, {
      id: a.id,
      headline: a.headline,
      category: a.category,
      category_label: a.category_label,
      source_name: a.source_name,
      takeaway: a.takeaway,
    });
  }

  const usage = await buildUsagePayload(db, identity, dayUtc, eff.isUserKey);
  return chatJson({
    user_message: hydrateAiMessageRow(
      { id: userMsgId, role: 'user', body: text, article_id: articleId, attachment_json: userAttJson, sources_json: null, created_at: nowIso },
      artMap
    ),
    assistant_message: hydrateAiMessageRow(
      { id: asstMsgId, role: 'assistant', body: result.reply, article_id: primaryArticleId, attachment_json: aiAttFallbackJson, sources_json: sourcesJson, created_at: assistantIso },
      artMap
    ),
    usage,
    model_used: result.model,
  });
}

async function handleAiClearHistory(request, db, url) {
  const identity = await resolveAiIdentity(request, db, url);
  await db.prepare('DELETE FROM ai_assistant_messages WHERE owner_key = ?').bind(identity.ownerKey).run();
  return chatJson({ ok: true });
}

export function chatJson(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

function bytesToHex(bytes) {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function hexToBytes(hex) {
  const clean = String(hex || '').trim();
  const out = new Uint8Array(Math.floor(clean.length / 2));
  for (let i = 0; i < out.length; i += 1) {
    out[i] = Number.parseInt(clean.slice(i * 2, i * 2 + 2), 16) || 0;
  }
  return out;
}

export function decodeBase64(b64) {
  const cleaned = String(b64 || '').replace(/^data:[^;]+;base64,/, '').replace(/\s+/g, '');
  const bin = atob(cleaned);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
  return out;
}

function constantTimeEq(a, b) {
  const sa = String(a || '');
  const sb = String(b || '');
  if (sa.length !== sb.length) return false;
  let diff = 0;
  for (let i = 0; i < sa.length; i += 1) diff |= sa.charCodeAt(i) ^ sb.charCodeAt(i);
  return diff === 0;
}

async function sha256Hex(text) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(text || '')));
  return bytesToHex(new Uint8Array(digest));
}

async function hashPassword(password, saltHex = null) {
  const saltBytes = saltHex ? hexToBytes(saltHex) : crypto.getRandomValues(new Uint8Array(16));
  const keyMat = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(String(password)),
    'PBKDF2',
    false,
    ['deriveBits']
  );
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt: saltBytes, iterations: PBKDF2_ITERATIONS, hash: 'SHA-256' },
    keyMat,
    256
  );
  return {
    saltHex: bytesToHex(saltBytes),
    hashHex: bytesToHex(new Uint8Array(bits)),
  };
}

export function randomId(prefix) {
  const rand = crypto.getRandomValues(new Uint8Array(10));
  return `${prefix}-${bytesToHex(rand)}`;
}

function sanitizeUsername(raw) {
  return String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/^@+/, '');
}

function isValidUsername(u) {
  return /^[a-z0-9._]{3,24}$/.test(u);
}

function isValidEmail(e) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) && e.length <= 160;
}

export function detectImageContentType(bytes, fallback = 'image/jpeg') {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || 0);
  if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) {
    return 'image/png';
  }
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) {
    return 'image/jpeg';
  }
  if (
    b.length >= 12 &&
    b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 &&
    b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50
  ) {
    return 'image/webp';
  }
  if (b.length >= 4 && b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x38) {
    return 'image/gif';
  }
  const cleanFallback = String(fallback || '').toLowerCase().split(';')[0].trim();
  if (/^image\/(jpeg|png|webp)$/.test(cleanFallback)) return cleanFallback;
  return 'image/jpeg';
}

export function buildUserAvatarUrl(row) {
  const uid = row?.id || row?.user_id || row?.sender_id;
  const hasAvatar = Boolean(row?.has_avatar || row?.avatar_type || row?.sender_avatar_type);
  if (!uid || !hasAvatar) return '';
  const ver = String(row?.avatar_updated_at || row?.sender_avatar_updated_at || '1').trim() || '1';
  return `/api/chat/avatar/${encodeURIComponent(uid)}?v=${encodeURIComponent(ver)}`;
}

export function buildUserBannerUrl(row) {
  if (!row?.id || !row?.banner_type) return null;
  const ver = String(row.banner_updated_at || '1').trim() || '1';
  return `/api/social/banner/${encodeURIComponent(row.id)}?v=${encodeURIComponent(ver)}`;
}

const SOCIAL_LINK_HOSTS = {
  instagram: new Set(['instagram.com', 'www.instagram.com', 'm.instagram.com', 'instagr.am']),
  x: new Set(['x.com', 'www.x.com', 'twitter.com', 'www.twitter.com', 'mobile.twitter.com']),
  tiktok: new Set(['tiktok.com', 'www.tiktok.com', 'm.tiktok.com', 'vm.tiktok.com']),
  youtube: new Set(['youtube.com', 'www.youtube.com', 'm.youtube.com', 'youtu.be']),
};

const SOCIAL_LINK_LABELS = {
  instagram: 'Instagram',
  x: 'X',
  tiktok: 'TikTok',
  youtube: 'YouTube',
  website: 'Web',
};

function isPrivateOrLocalHostname(host) {
  const h = String(host || '').toLowerCase().replace(/\.$/, '');
  if (!h || !h.includes('.')) return true;
  if (h.startsWith('[') || h.endsWith(']')) return true;
  if (h === 'localhost' || h.endsWith('.local') || h.endsWith('.localhost')) return true;
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(h)) {
    const parts = h.split('.').map(Number);
    if (parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) return true;
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 192 && b === 168) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
  }
  return false;
}

export function sanitizeSocialLinks(raw, { strict = false } = {}) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const links = {};
  for (const key of ['instagram', 'x', 'tiktok', 'youtube', 'website']) {
    const rawVal = src[key];
    if (rawVal === undefined || rawVal === null) continue;
    const val = String(rawVal).trim();
    if (!val) continue;
    const label = SOCIAL_LINK_LABELS[key] || key;

    if (val.length > 240 || /[\u0000-\u001f\u007f\s]/.test(val)) {
      if (strict) {
        return { ok: false, error: 'enlace_invalido', message: `El enlace de ${label} no es válido (máx. 240 caracteres, sin espacios).` };
      }
      continue;
    }
    if (!/^https:\/\//i.test(val)) {
      if (strict) {
        return { ok: false, error: 'solo_https', message: `El enlace de ${label} debe empezar por https://.` };
      }
      continue;
    }
    let parsed;
    try {
      parsed = new URL(val);
    } catch {
      if (strict) {
        return { ok: false, error: 'enlace_invalido', message: `El enlace de ${label} no es una URL válida.` };
      }
      continue;
    }
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password) {
      if (strict) {
        return { ok: false, error: 'enlace_invalido', message: `Solo se permiten enlaces seguros https:// en ${label}.` };
      }
      continue;
    }
    const host = String(parsed.hostname || '').toLowerCase();
    if (isPrivateOrLocalHostname(host)) {
      if (strict) {
        return { ok: false, error: 'host_no_permitido', message: `El dominio del enlace de ${label} no está permitido.` };
      }
      continue;
    }
    if (SOCIAL_LINK_HOSTS[key] && !SOCIAL_LINK_HOSTS[key].has(host)) {
      if (strict) {
        return { ok: false, error: 'dominio_red_invalido', message: `Introduce un enlace oficial de ${label} (https://).` };
      }
      continue;
    }
    links[key] = parsed.toString();
  }
  return { ok: true, links };
}

export function parseStoredSocialLinks(rawJson) {
  if (!rawJson || typeof rawJson !== 'string') return {};
  try {
    const parsed = JSON.parse(rawJson);
    return sanitizeSocialLinks(parsed, { strict: false }).links;
  } catch {
    return {};
  }
}

function publicUserDto(row) {
  if (!row) return null;
  return {
    id: row.id,
    username: row.username,
    display_name: row.display_name,
    bio: row.bio || '',
    has_avatar: Boolean(row.has_avatar || row.avatar_type),
    avatar_url: buildUserAvatarUrl(row),
    banner_url: buildUserBannerUrl(row),
    social_links: parseStoredSocialLinks(row.social_links_json),
  };
}

function selfUserDto(row) {
  if (!row) return null;
  return {
    ...publicUserDto(row),
    email: row.email,
    allow_strangers: Boolean(row.allow_strangers),
    created_at: row.created_at,
  };
}

async function createSession(db, userId) {
  const tokenBytes = crypto.getRandomValues(new Uint8Array(32));
  const rawToken = bytesToHex(tokenBytes);
  const tokenHash = await sha256Hex(rawToken);
  const now = new Date();
  const expires = new Date(now.getTime() + SESSION_TTL_DAYS * 86_400_000);
  await db
    .prepare('INSERT INTO chat_sessions (token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)')
    .bind(tokenHash, userId, expires.toISOString(), now.toISOString())
    .run();
  return { token: rawToken, expires_at: expires.toISOString() };
}

function extractToken(request, url) {
  const auth = request.headers.get('Authorization') || request.headers.get('authorization') || '';
  if (auth.toLowerCase().startsWith('bearer ')) {
    return auth.slice(7).trim();
  }
  // Allow query token ONLY on private media GET endpoints (`<img>` / `<video>`)
  if (url?.pathname?.startsWith('/api/chat/media/')) {
    return (url.searchParams.get('t') || '').trim();
  }
  return '';
}

const RECOVERY_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function generateRecoveryCode() {
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  let raw = '';
  for (let i = 0; i < 12; i += 1) {
    raw += RECOVERY_ALPHABET[bytes[i] % RECOVERY_ALPHABET.length];
  }
  return `SWP-${raw.slice(0, 4)}-${raw.slice(4, 8)}-${raw.slice(8, 12)}`;
}

function normalizeRecoveryCode(raw) {
  const cleaned = String(raw || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  return cleaned.startsWith('SWP') ? cleaned : `SWP${cleaned}`;
}

async function hashRecoveryCode(rawCode) {
  return sha256Hex(`swipe-rc:${normalizeRecoveryCode(rawCode)}`);
}

async function issueNewRecoveryCode(db, userId) {
  const code = generateRecoveryCode();
  const codeHash = await hashRecoveryCode(code);
  await db
    .prepare('UPDATE chat_users SET recovery_code_hash = ?, recovery_code_confirmed = 0 WHERE id = ?')
    .bind(codeHash, userId)
    .run();
  return code;
}

export async function requireAuth(request, db, url) {
  const rawToken = extractToken(request, url);
  if (!rawToken || rawToken.length < 24) return null;
  const tokenHash = await sha256Hex(rawToken);
  const row = await db
    .prepare(
      `SELECT u.id, u.username, u.display_name, u.bio, u.email, u.avatar_type, u.avatar_updated_at, u.banner_type, u.banner_updated_at, u.social_links_json, u.allow_strangers,
              u.recovery_code_hash, u.recovery_code_confirmed, u.created_at,
              s.expires_at, s.token_hash
       FROM chat_sessions s
       JOIN chat_users u ON u.id = s.user_id
       WHERE s.token_hash = ?`
    )
    .bind(tokenHash)
    .first();
  if (!row) return null;
  if (Date.parse(row.expires_at) <= Date.now()) {
    await db.prepare('DELETE FROM chat_sessions WHERE token_hash = ?').bind(tokenHash).run();
    return null;
  }
  return row;
}

async function isBlockedBetween(db, userA, userB) {
  const row = await db
    .prepare(
      `SELECT 1 AS hit FROM chat_blocks
       WHERE (blocker_id = ? AND blocked_id = ?) OR (blocker_id = ? AND blocked_id = ?)
       LIMIT 1`
    )
    .bind(userA, userB, userB, userA)
    .first();
  return Boolean(row?.hit);
}

export async function readJsonBody(request) {
  try {
    return await request.json();
  } catch {
    return null;
  }
}

async function handleChatRegister(request, db) {
  const body = await readJsonBody(request);
  if (!body) return chatJson({ error: 'json_invalido' }, 400);

  const username = sanitizeUsername(body.username);
  const email = String(body.email || '').trim().toLowerCase();
  const displayName = String(body.display_name || username).trim().slice(0, 40) || username;
  const password = String(body.password || '');

  if (!isValidUsername(username)) {
    return chatJson({ error: 'usuario_invalido', message: 'El usuario debe tener 3-24 caracteres (letras, números, . o _).' }, 400);
  }
  if (!isValidEmail(email)) {
    return chatJson({ error: 'email_invalido', message: 'Introduce un correo válido.' }, 400);
  }
  if (password.length < 8) {
    return chatJson({ error: 'password_corta', message: 'La contraseña debe tener al menos 8 caracteres.' }, 400);
  }

  const existing = await db
    .prepare('SELECT id, username, email FROM chat_users WHERE username = ? OR email = ? LIMIT 1')
    .bind(username, email)
    .first();
  if (existing) {
    return chatJson(
      {
        error: existing.username === username ? 'usuario_ocupado' : 'email_ocupado',
        message: existing.username === username ? 'Ese nombre de usuario ya existe.' : 'Ese correo ya está registrado.',
      },
      409
    );
  }

  const userId = randomId('usr');
  const { saltHex, hashHex } = await hashPassword(password);
  const nowIso = new Date().toISOString();
  const recoveryCode = generateRecoveryCode();
  const recoveryHash = await hashRecoveryCode(recoveryCode);

  await db
    .prepare(
      `INSERT INTO chat_users (id, username, display_name, email, password_hash, password_salt, allow_strangers, recovery_code_hash, recovery_code_confirmed, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 0, ?, 0, ?)`
    )
    .bind(userId, username, displayName, email, hashHex, saltHex, recoveryHash, nowIso)
    .run();

  const session = await createSession(db, userId);
  return chatJson(
    {
      token: session.token,
      expires_at: session.expires_at,
      recovery_code: recoveryCode,
      user: selfUserDto({ id: userId, username, display_name: displayName, email, avatar_type: null, allow_strangers: 0, created_at: nowIso }),
    },
    201
  );
}

async function handleChatLogin(request, db) {
  const body = await readJsonBody(request);
  if (!body) return chatJson({ error: 'json_invalido' }, 400);

  const identifier = String(body.identifier || body.email || body.username || '').trim().toLowerCase().replace(/^@+/, '');
  const password = String(body.password || '');
  if (!identifier || !password) {
    return chatJson({ error: 'credenciales_incompletas', message: 'Introduce usuario/correo y contraseña.' }, 400);
  }

  const user = await db
    .prepare(
      `SELECT id, username, display_name, bio, email, password_hash, password_salt, avatar_type, avatar_updated_at, banner_type, banner_updated_at, social_links_json, allow_strangers,
              recovery_code_hash, recovery_code_confirmed, created_at
       FROM chat_users WHERE email = ? OR username = ? LIMIT 1`
    )
    .bind(identifier, identifier)
    .first();
  if (!user) {
    return chatJson({ error: 'credenciales_invalidas', message: 'Usuario o contraseña incorrectos.' }, 401);
  }

  const check = await hashPassword(password, user.password_salt);
  if (!constantTimeEq(check.hashHex, user.password_hash)) {
    return chatJson({ error: 'credenciales_invalidas', message: 'Usuario o contraseña incorrectos.' }, 401);
  }

  // Generate a new recovery code if the legacy account has none or never pressed "Ya lo he guardado"
  let pendingRecoveryCode = null;
  if (!user.recovery_code_hash || Number(user.recovery_code_confirmed || 0) !== 1) {
    pendingRecoveryCode = await issueNewRecoveryCode(db, user.id);
  }

  const session = await createSession(db, user.id);
  return chatJson({
    token: session.token,
    expires_at: session.expires_at,
    ...(pendingRecoveryCode ? { pending_recovery_code: pendingRecoveryCode } : {}),
    user: selfUserDto(user),
  });
}

async function handleConfirmRecoveryCode(db, me) {
  await db
    .prepare('UPDATE chat_users SET recovery_code_confirmed = 1 WHERE id = ? AND recovery_code_hash IS NOT NULL')
    .bind(me.id)
    .run();
  return chatJson({ ok: true });
}

async function handleRecoverWithCode(request, db) {
  const ip = request.headers.get('CF-Connecting-IP') || request.headers.get('x-forwarded-for') || 'unknown';
  const ipKey = `rc-ip:${(await sha256Hex(`swipe-rc-ip:${ip}`)).slice(0, 24)}`;
  if (!(await checkAndBumpResetRateLimit(db, ipKey, 6))) {
    return chatJson(
      { error: 'rate_limited', message: 'Demasiados intentos desde tu conexión. Espera una hora y vuelve a probar.' },
      429
    );
  }

  const body = await readJsonBody(request);
  if (!body) return chatJson({ error: 'json_invalido' }, 400);

  const identifier = String(body.identifier || body.username || body.email || '').trim().toLowerCase().replace(/^@+/, '');
  const rawCode = String(body.recovery_code || '').trim();
  const newPassword = String(body.new_password || '');
  if (!identifier || !rawCode) {
    return chatJson({ error: 'datos_incompletos', message: 'Introduce usuario y código de recuperación.' }, 400);
  }
  if (newPassword.length < 8) {
    return chatJson({ error: 'password_corta', message: 'La nueva contraseña debe tener al menos 8 caracteres.' }, 400);
  }

  const idKey = `rc-id:${(await sha256Hex(`swipe-rc-id:${identifier}`)).slice(0, 24)}`;
  if (!(await checkAndBumpResetRateLimit(db, idKey, 5))) {
    return chatJson(
      { error: 'rate_limited', message: 'Demasiados intentos para esa cuenta. Espera una hora y vuelve a probar.' },
      429
    );
  }

  const uniformErr = 'Usuario o código de recuperación incorrectos.';
  const user = await db
    .prepare(
      `SELECT id, username, display_name, bio, email, avatar_type, avatar_updated_at, banner_type, banner_updated_at, social_links_json, allow_strangers, recovery_code_hash, created_at
       FROM chat_users WHERE email = ? OR username = ? LIMIT 1`
    )
    .bind(identifier, identifier)
    .first();
  if (!user || !user.recovery_code_hash) {
    return chatJson({ error: 'codigo_invalido', message: uniformErr }, 401);
  }

  const codeHash = await hashRecoveryCode(rawCode);
  if (!constantTimeEq(codeHash, user.recovery_code_hash)) {
    return chatJson({ error: 'codigo_invalido', message: uniformErr }, 401);
  }

  // Burn old code, generate a NEW one (unconfirmed until user clicks "Ya lo he guardado"), update password & revoke ALL old sessions
  const newRecoveryCode = generateRecoveryCode();
  const newRecoveryHash = await hashRecoveryCode(newRecoveryCode);
  const { saltHex, hashHex } = await hashPassword(newPassword);

  const upd = await db
    .prepare(
      `UPDATE chat_users
       SET password_hash = ?, password_salt = ?, recovery_code_hash = ?, recovery_code_confirmed = 0
       WHERE id = ? AND recovery_code_hash = ?`
    )
    .bind(hashHex, saltHex, newRecoveryHash, user.id, user.recovery_code_hash)
    .run();
  if (Number(upd?.meta?.changes || 0) !== 1) {
    return chatJson({ error: 'codigo_invalido', message: uniformErr }, 401);
  }

  await db.prepare('DELETE FROM chat_sessions WHERE user_id = ?').bind(user.id).run();
  const session = await createSession(db, user.id);

  return chatJson({
    ok: true,
    token: session.token,
    expires_at: session.expires_at,
    recovery_code: newRecoveryCode,
    user: selfUserDto(user),
  });
}

// ---------------------------------------------------------------------------
// Password Reset Flow (Brevo Free 300/day or Resend Free 100/day, 0 €/mes)
// ---------------------------------------------------------------------------

const RESET_TOKEN_TTL_MIN = 15;
const RESET_RL_FORGOT_IP_PER_HOUR = 6;
const RESET_RL_FORGOT_EMAIL_PER_HOUR = 3;
const RESET_RL_CONFIRM_IP_PER_HOUR = 10;

export function getEmailProviderInfo(env) {
  const brevoKey = String(env?.BREVO_API_KEY || '').trim();
  const fromEmail = String(env?.MAIL_FROM_EMAIL || '').trim();
  if (brevoKey && fromEmail) {
    return {
      configured: true,
      provider: 'brevo',
      daily_limit: 300,
      monthly_cost_eur: 0,
      reset_ttl_minutes: RESET_TOKEN_TTL_MIN,
    };
  }
  const resendKey = String(env?.RESEND_API_KEY || '').trim();
  if (resendKey && fromEmail) {
    return {
      configured: true,
      provider: 'resend',
      daily_limit: 100,
      monthly_cost_eur: 0,
      reset_ttl_minutes: RESET_TOKEN_TTL_MIN,
    };
  }
  return {
    configured: false,
    provider: 'none',
    daily_limit: 300,
    recommended_provider: 'brevo',
    missing_secrets: ['BREVO_API_KEY', 'MAIL_FROM_EMAIL'],
    monthly_cost_eur: 0,
    reset_ttl_minutes: RESET_TOKEN_TTL_MIN,
  };
}

export async function checkAndBumpResetRateLimit(db, rlKey, maxPerHour) {
  const bucket = new Date().toISOString().slice(0, 13); // YYYY-MM-DDTHH (UTC hour)
  const row = await db
    .prepare('SELECT count FROM chat_reset_rate_limits WHERE rl_key = ? AND bucket = ?')
    .bind(rlKey, bucket)
    .first();
  const current = Number(row?.count || 0);
  if (current >= maxPerHour) return false;
  await db
    .prepare(
      `INSERT INTO chat_reset_rate_limits (rl_key, bucket, count, updated_at)
       VALUES (?, ?, 1, ?)
       ON CONFLICT(rl_key, bucket) DO UPDATE SET count = count + 1, updated_at = excluded.updated_at`
    )
    .bind(rlKey, bucket, new Date().toISOString())
    .run();
  return true;
}

async function sendPasswordResetEmail(env, { toEmail, resetUrl }) {
  const info = getEmailProviderInfo(env);
  if (!info.configured) return { ok: false, reason: 'email_not_configured' };

  const fromEmail = String(env.MAIL_FROM_EMAIL).trim();
  const fromName = String(env.MAIL_FROM_NAME || 'Swipe').trim();
  const subject = 'Restablece tu contraseña de Swipe';
  const textBody = [
    'Has solicitado restablecer tu contraseña en Swipe.',
    '',
    'Abre este enlace para elegir una contraseña nueva (caduca en 15 minutos y solo funciona una vez):',
    resetUrl,
    '',
    'Si no has pedido este cambio, puedes ignorar este correo. Tu contraseña actual sigue segura.',
  ].join('\n');
  const htmlBody = `
    <div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;max-width:480px;margin:0 auto;padding:24px;background:#faf9f7;color:#121213;border-radius:16px;">
      <h2 style="margin:0 0 12px;font-size:20px;">Restablecer contraseña en Swipe</h2>
      <p style="margin:0 0 16px;font-size:15px;line-height:1.5;color:#3a3a3d;">
        Pulsa el botón para elegir una contraseña nueva. Este enlace caduca en <strong>15 minutos</strong> y es de <strong>un solo uso</strong>.
      </p>
      <p style="margin:24px 0;">
        <a href="${resetUrl}" style="display:inline-block;padding:12px 22px;border-radius:999px;background:#ef5a6f;color:#ffffff;font-weight:700;text-decoration:none;">
          Crear contraseña nueva
        </a>
      </p>
      <p style="margin:16px 0 0;font-size:12px;color:#6e6e73;word-break:break-all;">
        Si el botón no abre, copia este enlace:<br>${resetUrl}
      </p>
      <p style="margin:18px 0 0;font-size:12px;color:#6e6e73;">
        Si no has pedido este cambio, ignora este correo: tu cuenta sigue protegida.
      </p>
    </div>
  `.trim();

  if (info.provider === 'brevo') {
    const res = await fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'api-key': String(env.BREVO_API_KEY).trim(),
      },
      body: JSON.stringify({
        sender: { name: fromName, email: fromEmail },
        to: [{ email: toEmail }],
        subject,
        htmlContent: htmlBody,
        textContent: textBody,
      }),
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) {
      return { ok: false, reason: `brevo_http_${res.status}` };
    }
    return { ok: true, provider: 'brevo' };
  }

  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${String(env.RESEND_API_KEY).trim()}`,
    },
    body: JSON.stringify({
      from: `${fromName} <${fromEmail}>`,
      to: [toEmail],
      subject,
      html: htmlBody,
      text: textBody,
    }),
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) {
    return { ok: false, reason: `resend_http_${res.status}` };
  }
  return { ok: true, provider: 'resend' };
}

async function handleForgotPassword(request, env, db, url) {
  // Fail before querying users if email provider is not configured (never leaks account existence)
  if (!getEmailProviderInfo(env).configured) {
    return chatJson(
      {
        error: 'email_not_configured',
        message: 'El envío de correos de recuperación aún no está activado en el servidor.',
      },
      503
    );
  }

  const body = await readJsonBody(request);
  if (!body) return chatJson({ error: 'json_invalido' }, 400);

  const email = String(body.email || '').trim().toLowerCase();
  if (!isValidEmail(email)) {
    return chatJson({ error: 'email_invalido', message: 'Introduce un correo electrónico válido.' }, 400);
  }

  const ip = request.headers.get('CF-Connecting-IP') || request.headers.get('x-forwarded-for') || 'unknown';
  const ipKey = `fp-ip:${(await sha256Hex(`swipe-pw-ip:${ip}`)).slice(0, 24)}`;
  const emailKey = `fp-em:${(await sha256Hex(`swipe-pw-em:${email}`)).slice(0, 24)}`;

  const ipOk = await checkAndBumpResetRateLimit(db, ipKey, RESET_RL_FORGOT_IP_PER_HOUR);
  if (!ipOk) {
    return chatJson(
      { error: 'rate_limited', message: 'Demasiados intentos desde tu conexión. Espera una hora y vuelve a probar.' },
      429
    );
  }
  const emOk = await checkAndBumpResetRateLimit(db, emailKey, RESET_RL_FORGOT_EMAIL_PER_HOUR);
  if (!emOk) {
    return chatJson(
      { error: 'rate_limited', message: 'Ya se han enviado varios correos recientes. Espera un poco antes de reintentar.' },
      429
    );
  }

  const uniformMessage =
    'Si existe una cuenta asociada a ese correo, recibirás en unos instantes un enlace de recuperación válido durante 15 minutos y de un solo uso.';

  const user = await db.prepare('SELECT id, email FROM chat_users WHERE email = ? LIMIT 1').bind(email).first();
  if (user?.id) {
    const now = new Date();
    const nowIso = now.toISOString();
    const expiresIso = new Date(now.getTime() + RESET_TOKEN_TTL_MIN * 60_000).toISOString();
    const rawToken = bytesToHex(crypto.getRandomValues(new Uint8Array(32)));
    const tokenHash = await sha256Hex(rawToken);

    // Invalidate any previous unused reset tokens for this user
    await db
      .prepare('UPDATE chat_password_resets SET used_at = ? WHERE user_id = ? AND used_at IS NULL')
      .bind(nowIso, user.id)
      .run();

    await db
      .prepare(
        `INSERT INTO chat_password_resets (token_hash, user_id, expires_at, used_at, created_at)
         VALUES (?, ?, ?, NULL, ?)`
      )
      .bind(tokenHash, user.id, expiresIso, nowIso)
      .run();

    // Opaque token only — zero password, email or username in URL
    const resetUrl = `${url.origin}/?reset_token=${rawToken}`;
    const sendRes = await sendPasswordResetEmail(env, { toEmail: user.email, resetUrl });
    if (!sendRes.ok && /_http_429/.test(String(sendRes.reason || ''))) {
      return chatJson(
        {
          error: 'email_quota_reached',
          message: 'Se ha alcanzado el límite diario gratuito de correos. Inténtalo mañana o pide ayuda al administrador.',
        },
        429
      );
    }
  }

  // Uniform response regardless of whether account exists (prevents email enumeration)
  return chatJson({ ok: true, message: uniformMessage }, 200);
}

async function handleResetPassword(request, db) {
  const ip = request.headers.get('CF-Connecting-IP') || request.headers.get('x-forwarded-for') || 'unknown';
  const ipKey = `rp-ip:${(await sha256Hex(`swipe-pw-ip:${ip}`)).slice(0, 24)}`;
  const ipOk = await checkAndBumpResetRateLimit(db, ipKey, RESET_RL_CONFIRM_IP_PER_HOUR);
  if (!ipOk) {
    return chatJson(
      { error: 'rate_limited', message: 'Demasiados intentos. Espera una hora y vuelve a intentarlo.' },
      429
    );
  }

  const body = await readJsonBody(request);
  if (!body) return chatJson({ error: 'json_invalido' }, 400);

  const rawToken = String(body.token || '').trim().toLowerCase();
  const newPassword = String(body.new_password || '');
  if (!/^[a-f0-9]{64}$/.test(rawToken)) {
    return chatJson(
      { error: 'token_invalido', message: 'El enlace de recuperación no es válido o ha caducado. Pide uno nuevo.' },
      400
    );
  }
  if (newPassword.length < 8) {
    return chatJson(
      { error: 'password_corta', message: 'La nueva contraseña debe tener al menos 8 caracteres.' },
      400
    );
  }

  const nowIso = new Date().toISOString();
  const tokenHash = await sha256Hex(rawToken);
  const resetRow = await db
    .prepare(
      `SELECT token_hash, user_id, expires_at, used_at
       FROM chat_password_resets WHERE token_hash = ? LIMIT 1`
    )
    .bind(tokenHash)
    .first();

  if (!resetRow || resetRow.used_at || resetRow.expires_at <= nowIso) {
    return chatJson(
      { error: 'token_invalido', message: 'El enlace de recuperación no es válido o ha caducado. Pide uno nuevo.' },
      400
    );
  }

  // Consume atomically (strictly single-use even under concurrent requests)
  const consumeRes = await db
    .prepare('UPDATE chat_password_resets SET used_at = ? WHERE token_hash = ? AND used_at IS NULL')
    .bind(nowIso, tokenHash)
    .run();
  if (Number(consumeRes?.meta?.changes || 0) !== 1) {
    return chatJson(
      { error: 'token_usado', message: 'Este enlace ya se ha utilizado. Pide uno nuevo si lo necesitas.' },
      400
    );
  }

  const { saltHex, hashHex } = await hashPassword(newPassword);
  await db
    .prepare('UPDATE chat_users SET password_hash = ?, password_salt = ? WHERE id = ?')
    .bind(hashHex, saltHex, resetRow.user_id)
    .run();

  // Revoke ALL prior sessions so old devices/passwords lose access immediately
  await db.prepare('DELETE FROM chat_sessions WHERE user_id = ?').bind(resetRow.user_id).run();

  const user = await db
    .prepare(
      `SELECT id, username, display_name, bio, email, avatar_type, avatar_updated_at, allow_strangers, created_at
       FROM chat_users WHERE id = ? LIMIT 1`
    )
    .bind(resetRow.user_id)
    .first();
  if (!user) {
    return chatJson({ error: 'cuenta_no_encontrada', message: 'No se encontró la cuenta asociada.' }, 404);
  }

  const session = await createSession(db, user.id);
  return chatJson({
    ok: true,
    token: session.token,
    expires_at: session.expires_at,
    user: selfUserDto(user),
  });
}

async function handleGetConversations(db, me) {
  const rows = await db
    .prepare(
      `SELECT c.id, c.type, c.name, c.created_by, c.created_at, c.updated_at,
              m.role AS my_role, m.status AS my_status, m.last_read_at AS my_last_read_at
       FROM chat_members m
       JOIN chat_conversations c ON c.id = m.conversation_id
       WHERE m.user_id = ?
       ORDER BY c.updated_at DESC
       LIMIT 60`
    )
    .bind(me.id)
    .all();

  const conversations = [];
  let totalUnread = 0;

  for (const c of rows.results || []) {
    const membersRes = await db
      .prepare(
        `SELECT u.id, u.username, u.display_name, u.bio, u.avatar_type, u.avatar_updated_at, m.role, m.status, m.last_read_at
         FROM chat_members m
         JOIN chat_users u ON u.id = m.user_id
         WHERE m.conversation_id = ?`
      )
      .bind(c.id)
      .all();
    const members = (membersRes.results || []).map((mr) => ({
      ...publicUserDto(mr),
      role: mr.role,
      status: mr.status,
      last_read_at: mr.last_read_at,
    }));

    const other = c.type === 'dm' ? members.find((m) => m.id !== me.id) : null;
    if (other && (await isBlockedBetween(db, me.id, other.id))) {
      continue;
    }

    const lastMsg = await db
      .prepare(
        `SELECT id, sender_id, body, media_type, shared_article_id, created_at, deleted_at
         FROM chat_messages WHERE conversation_id = ? ORDER BY created_at DESC LIMIT 1`
      )
      .bind(c.id)
      .first();

    const unreadRow = await db
      .prepare(
        `SELECT COUNT(*) AS cnt FROM chat_messages
         WHERE conversation_id = ? AND sender_id != ? AND deleted_at IS NULL
           AND (? IS NULL OR created_at > ?)`
      )
      .bind(c.id, me.id, c.my_last_read_at || null, c.my_last_read_at || null)
      .first();
    const unreadCount = Number(unreadRow?.cnt || 0);
    if (c.my_status === 'accepted') totalUnread += unreadCount;

    let preview = '';
    if (lastMsg) {
      if (lastMsg.deleted_at) preview = 'Mensaje eliminado';
      else if (lastMsg.shared_article_id) preview = 'Compartió una pieza de Swipe';
      else if (lastMsg.media_type?.startsWith('video/')) preview = 'Vídeo corto';
      else if (lastMsg.media_type?.startsWith('image/')) preview = 'Imagen';
      else preview = String(lastMsg.body || '').slice(0, 72);
    }

    conversations.push({
      id: c.id,
      type: c.type,
      name: c.type === 'group' ? c.name || 'Grupo' : other?.display_name || other?.username || 'Chat',
      handle: c.type === 'dm' && other ? `@${other.username}` : `${members.length} miembros`,
      avatar_url: c.type === 'dm' ? other?.avatar_url || '' : '',
      other_user: other || null,
      members,
      my_role: c.my_role,
      my_status: c.my_status,
      unread_count: unreadCount,
      last_message_preview: preview,
      last_message_at: lastMsg?.created_at || c.updated_at,
      updated_at: c.updated_at,
    });
  }

  return chatJson({ conversations, total_unread: totalUnread });
}

async function handleCreateConversation(request, db, me) {
  const body = await readJsonBody(request);
  if (!body) return chatJson({ error: 'json_invalido' }, 400);

  const type = body.type === 'group' ? 'group' : 'dm';
  const nowIso = new Date().toISOString();

  if (type === 'dm') {
    let targetUser = null;
    if (body.target_user_id) {
      targetUser = await db
        .prepare('SELECT id, username, display_name, bio, avatar_type, avatar_updated_at, allow_strangers FROM chat_users WHERE id = ?')
        .bind(String(body.target_user_id))
        .first();
    } else if (body.target_username) {
      targetUser = await db
        .prepare('SELECT id, username, display_name, bio, avatar_type, avatar_updated_at, allow_strangers FROM chat_users WHERE username = ?')
        .bind(sanitizeUsername(body.target_username))
        .first();
    }
    if (!targetUser) return chatJson({ error: 'usuario_no_encontrado', message: 'No existe ese usuario.' }, 404);
    if (targetUser.id === me.id) return chatJson({ error: 'auto_chat', message: 'Elige a otro usuario.' }, 400);
    if (await isBlockedBetween(db, me.id, targetUser.id)) {
      return chatJson({ error: 'blocked', message: 'No puedes escribir a este usuario.' }, 403);
    }

    // Reuse existing DM if present
    const existingDm = await db
      .prepare(
        `SELECT c.id FROM chat_conversations c
         JOIN chat_members m1 ON m1.conversation_id = c.id AND m1.user_id = ?
         JOIN chat_members m2 ON m2.conversation_id = c.id AND m2.user_id = ?
         WHERE c.type = 'dm' LIMIT 1`
      )
      .bind(me.id, targetUser.id)
      .first();
    if (existingDm?.id) {
      return chatJson({ id: existingDm.id, reused: true });
    }

    const convId = randomId('dm');
    const recipientStatus = targetUser.allow_strangers ? 'accepted' : 'pending';
    await db.batch([
      db
        .prepare('INSERT INTO chat_conversations (id, type, name, created_by, created_at, updated_at) VALUES (?, ?, NULL, ?, ?, ?)')
        .bind(convId, 'dm', me.id, nowIso, nowIso),
      db
        .prepare('INSERT INTO chat_members (conversation_id, user_id, role, status, last_read_at, joined_at) VALUES (?, ?, ?, ?, ?, ?)')
        .bind(convId, me.id, 'owner', 'accepted', nowIso, nowIso),
      db
        .prepare('INSERT INTO chat_members (conversation_id, user_id, role, status, last_read_at, joined_at) VALUES (?, ?, ?, ?, NULL, ?)')
        .bind(convId, targetUser.id, 'member', recipientStatus, nowIso),
    ]);
    return chatJson({ id: convId, status: recipientStatus }, 201);
  }

  // Group creation
  const groupName = String(body.name || '').trim().slice(0, 48);
  if (groupName.length < 2) {
    return chatJson({ error: 'nombre_grupo_invalido', message: 'Pon un nombre al grupo (mín. 2 caracteres).' }, 400);
  }
  const rawHandles = Array.isArray(body.member_usernames) ? body.member_usernames : [];
  const rawIds = Array.isArray(body.member_ids) ? body.member_ids : [];
  const addedIds = new Set();

  for (const h of rawHandles.slice(0, 15)) {
    const clean = sanitizeUsername(h);
    if (!clean) continue;
    const u = await db.prepare('SELECT id FROM chat_users WHERE username = ?').bind(clean).first();
    if (u && u.id !== me.id && !(await isBlockedBetween(db, me.id, u.id))) {
      addedIds.add(u.id);
    }
  }
  for (const uid of rawIds.slice(0, 15)) {
    const u = await db.prepare('SELECT id FROM chat_users WHERE id = ?').bind(String(uid)).first();
    if (u && u.id !== me.id && !(await isBlockedBetween(db, me.id, u.id))) {
      addedIds.add(u.id);
    }
  }

  const convId = randomId('grp');
  const stmts = [
    db
      .prepare('INSERT INTO chat_conversations (id, type, name, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
      .bind(convId, 'group', groupName, me.id, nowIso, nowIso),
    db
      .prepare('INSERT INTO chat_members (conversation_id, user_id, role, status, last_read_at, joined_at) VALUES (?, ?, ?, ?, ?, ?)')
      .bind(convId, me.id, 'admin', 'accepted', nowIso, nowIso),
  ];
  for (const memberId of addedIds) {
    stmts.push(
      db
        .prepare('INSERT OR IGNORE INTO chat_members (conversation_id, user_id, role, status, last_read_at, joined_at) VALUES (?, ?, ?, ?, NULL, ?)')
        .bind(convId, memberId, 'member', 'accepted', nowIso)
    );
  }
  await db.batch(stmts);
  return chatJson({ id: convId, members_added: addedIds.size }, 201);
}

async function handleGetMessages(db, me, convId, url) {
  const member = await db
    .prepare('SELECT status, role, last_read_at FROM chat_members WHERE conversation_id = ? AND user_id = ?')
    .bind(convId, me.id)
    .first();
  if (!member) return chatJson({ error: 'forbidden' }, 403);

  const after = (url.searchParams.get('after') || '').trim();
  const rows = after
    ? await db
        .prepare(
          `SELECT m.id, m.conversation_id, m.sender_id, m.body, m.media_id, m.media_type,
                  m.shared_article_id, m.attachment_json, m.created_at, m.deleted_at,
                  u.username AS sender_username, u.display_name AS sender_display_name, u.avatar_type AS sender_avatar_type,
                  u.avatar_updated_at AS sender_avatar_updated_at
           FROM chat_messages m
           JOIN chat_users u ON u.id = m.sender_id
           WHERE m.conversation_id = ? AND m.created_at > ?
           ORDER BY m.created_at ASC LIMIT 80`
        )
        .bind(convId, after)
        .all()
    : await db
        .prepare(
          `SELECT m.id, m.conversation_id, m.sender_id, m.body, m.media_id, m.media_type,
                  m.shared_article_id, m.attachment_json, m.created_at, m.deleted_at,
                  u.username AS sender_username, u.display_name AS sender_display_name, u.avatar_type AS sender_avatar_type,
                  u.avatar_updated_at AS sender_avatar_updated_at
           FROM chat_messages m
           JOIN chat_users u ON u.id = m.sender_id
           WHERE m.conversation_id = ?
           ORDER BY m.created_at DESC LIMIT 80`
        )
        .bind(convId)
        .all();

  const rawList = after ? rows.results || [] : [...(rows.results || [])].reverse();

  // Hydrate shared Swipe articles in one clean batch query
  const articleIds = [...new Set(rawList.map((m) => m.shared_article_id).filter(Boolean))];
  const articleMap = new Map();
  for (const aid of articleIds.slice(0, 20)) {
    const art = await db
      .prepare('SELECT id, headline, category, category_label, source_name, takeaway FROM articles WHERE id = ?')
      .bind(aid)
      .first();
    if (art) articleMap.set(aid, art);
  }

  // Update my last_read_at only when conversation is accepted (so pending requests stay marked until accepted)
  const nowIso = new Date().toISOString();
  if (member.status === 'accepted') {
    await db
      .prepare('UPDATE chat_members SET last_read_at = ? WHERE conversation_id = ? AND user_id = ?')
      .bind(nowIso, convId, me.id)
      .run();
  }

  // Get other members' read timestamps for "Leído" receipts
  const othersRes = await db
    .prepare('SELECT user_id, last_read_at FROM chat_members WHERE conversation_id = ? AND user_id != ?')
    .bind(convId, me.id)
    .all();
  const othersRead = (othersRes.results || []).map((o) => o.last_read_at).filter(Boolean);
  const maxOtherReadAt = othersRead.sort().reverse()[0] || null;

  const messages = rawList.map((m) => {
    const isMine = m.sender_id === me.id;
    const isRead = isMine && maxOtherReadAt ? maxOtherReadAt >= m.created_at : false;
    return {
      id: m.id,
      conversation_id: m.conversation_id,
      sender_id: m.sender_id,
      sender_username: m.sender_username,
      sender_display_name: m.sender_display_name,
      sender_avatar_url: buildUserAvatarUrl({ id: m.sender_id, avatar_type: m.sender_avatar_type, avatar_updated_at: m.sender_avatar_updated_at }),
      is_mine: isMine,
      body: m.deleted_at ? '' : m.body || '',
      media_id: m.deleted_at ? null : m.media_id || null,
      media_type: m.deleted_at ? null : m.media_type || null,
      media_url: !m.deleted_at && m.media_id ? `/api/chat/media/${encodeURIComponent(m.media_id)}` : '',
      attachment: !m.deleted_at && m.attachment_json ? (() => { try { return JSON.parse(m.attachment_json); } catch { return null; } })() : null,
      shared_article: !m.deleted_at && m.shared_article_id ? articleMap.get(m.shared_article_id) || null : null,
      created_at: m.created_at,
      deleted: Boolean(m.deleted_at),
      status: isMine ? (isRead ? 'read' : 'sent') : 'received',
    };
  });

  return chatJson({ messages, my_status: member.status, max_other_read_at: maxOtherReadAt });
}

async function handleSendMessage(request, db, me, convId) {
  const member = await db
    .prepare('SELECT status FROM chat_members WHERE conversation_id = ? AND user_id = ?')
    .bind(convId, me.id)
    .first();
  if (!member) return chatJson({ error: 'forbidden' }, 403);

  const conv = await db
    .prepare('SELECT id, type FROM chat_conversations WHERE id = ?')
    .bind(convId)
    .first();
  if (!conv) return chatJson({ error: 'not_found' }, 404);

  if (conv.type === 'dm') {
    const other = await db
      .prepare('SELECT user_id, status FROM chat_members WHERE conversation_id = ? AND user_id != ? LIMIT 1')
      .bind(convId, me.id)
      .first();
    if (other) {
      if (await isBlockedBetween(db, me.id, other.user_id)) {
        return chatJson({ error: 'blocked', message: 'Conversación bloqueada.' }, 403);
      }
      if (other.status === 'pending') {
        const sentCnt = await db
          .prepare('SELECT COUNT(*) AS cnt FROM chat_messages WHERE conversation_id = ? AND sender_id = ? AND deleted_at IS NULL')
          .bind(convId, me.id)
          .first();
        if (Number(sentCnt?.cnt || 0) >= 1) {
          return chatJson(
            { error: 'waiting_accept', message: 'Espera a que acepte tu solicitud para seguir escribiendo.' },
            403
          );
        }
      }
    }
  }

  const body = await readJsonBody(request);
  if (!body) return chatJson({ error: 'json_invalido' }, 400);

  const text = String(body.body || '').trim().slice(0, 1200);
  const mediaId = body.media_id ? String(body.media_id).trim() : null;
  const mediaType = body.media_type ? String(body.media_type).trim() : null;
  const sharedArticleId = body.shared_article_id ? String(body.shared_article_id).trim() : null;
  const attachmentObj = body.attachment && typeof body.attachment === 'object' ? body.attachment : null;
  const attachmentJson = attachmentObj ? JSON.stringify(attachmentObj) : null;

  if (/(javascript:|data:text\/html|vbscript:|https?:\/\/[^\s]*\.(?:exe|msi|bat|cmd|sh|ps1|vbs|apk|scr|dll)(?:$|[?#]))/i.test(text)) {
    return chatJson({ error: 'unsafe_link', message: 'Por seguridad, no se permiten enlaces peligrosos ni ejecutables.' }, 400);
  }

  if (!text && !mediaId && !sharedArticleId && !attachmentJson) {
    return chatJson({ error: 'mensaje_vacio' }, 400);
  }

  if (mediaId) {
    const mediaRow = await db
      .prepare('SELECT id, uploader_id, conversation_id, content_type FROM chat_media WHERE id = ?')
      .bind(mediaId)
      .first();
    if (!mediaRow || mediaRow.uploader_id !== me.id || mediaRow.conversation_id !== convId) {
      return chatJson({ error: 'media_invalida' }, 400);
    }
  }

  if (sharedArticleId) {
    const art = await db.prepare('SELECT id FROM articles WHERE id = ?').bind(sharedArticleId).first();
    if (!art) return chatJson({ error: 'articulo_no_encontrado' }, 404);
  }

  const msgId = randomId('msg');
  const nowIso = new Date().toISOString();

  await db.batch([
    db
      .prepare(
        `INSERT INTO chat_messages (id, conversation_id, sender_id, body, media_id, media_type, shared_article_id, attachment_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .bind(msgId, convId, me.id, text || null, mediaId, mediaType, sharedArticleId, attachmentJson, nowIso),
    db.prepare('UPDATE chat_conversations SET updated_at = ? WHERE id = ?').bind(nowIso, convId),
    db
      .prepare('UPDATE chat_members SET last_read_at = ?, status = ? WHERE conversation_id = ? AND user_id = ?')
      .bind(nowIso, 'accepted', convId, me.id),
  ]);

  return chatJson({ id: msgId, created_at: nowIso, status: 'sent' }, 201);
}

async function handleUploadMedia(request, db, me) {
  const body = await readJsonBody(request);
  if (!body) return chatJson({ error: 'json_invalido' }, 400);

  const convId = String(body.conversation_id || '').trim();
  const contentType = String(body.content_type || '').trim().toLowerCase();
  const dataB64 = String(body.data_base64 || '');

  const member = await db
    .prepare('SELECT 1 AS ok FROM chat_members WHERE conversation_id = ? AND user_id = ?')
    .bind(convId, me.id)
    .first();
  if (!member) return chatJson({ error: 'forbidden' }, 403);

  const isImg = /^image\/(jpeg|png|webp|gif)$/.test(contentType);
  const isVid = /^video\/(mp4|webm|quicktime)$/.test(contentType);
  const isAud = /^audio\/(webm|mp4|ogg|mpeg|wav)$/.test(contentType);
  if (!isImg && !isVid && !isAud) {
    return chatJson({ error: 'formato_no_soportado', message: 'Usa JPG, PNG, WebP, GIF, vídeo MP4/WebM o audio corto.' }, 400);
  }

  let bytes;
  try {
    bytes = decodeBase64(dataB64);
  } catch {
    return chatJson({ error: 'base64_invalido' }, 400);
  }

  const maxBytes = isImg ? CHAT_MAX_IMAGE_BYTES : isAud ? CHAT_MAX_AUDIO_BYTES : CHAT_MAX_VIDEO_BYTES;
  if (!bytes.byteLength || bytes.byteLength > maxBytes) {
    return chatJson(
      {
        error: 'archivo_demasiado_grande',
        message: isImg
          ? `La imagen supera el límite gratuito (${Math.round(CHAT_MAX_IMAGE_BYTES / 1024)} KB).`
          : `El vídeo corto supera el límite gratuito (${Math.round(CHAT_MAX_VIDEO_BYTES / 1024)} KB / máx. 8 s).`,
      },
      413
    );
  }

  const mediaId = randomId('med');
  const nowIso = new Date().toISOString();
  await db
    .prepare(
      'INSERT INTO chat_media (id, uploader_id, conversation_id, content_type, byte_size, data, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
    )
    .bind(mediaId, me.id, convId, contentType, bytes.byteLength, bytes, nowIso)
    .run();

  return chatJson({ id: mediaId, content_type: contentType, byte_size: bytes.byteLength }, 201);
}

export async function handleChatRequest(request, env, ctx, url) {
  if (!env.DB) return chatJson({ error: 'db_missing' }, 503);
  const db = env.DB;
  const path = url.pathname;
  const method = request.method;

  // Public auth endpoints
  if (path === '/api/chat/auth/register' && method === 'POST') return handleChatRegister(request, db);
  if (path === '/api/chat/auth/login' && method === 'POST') return handleChatLogin(request, db);
  if (path === '/api/chat/auth/forgot-password' && method === 'POST') return handleForgotPassword(request, env, db, url);
  if (path === '/api/chat/auth/reset-password' && method === 'POST') return handleResetPassword(request, db);
  if (path === '/api/chat/auth/recover-with-code' && method === 'POST') return handleRecoverWithCode(request, db);

  // User BYOK Gemini Key Management (encrypted AES-256-GCM in D1 for accounts; device-only otherwise)
  if (path === '/api/chat/ai/key' && method === 'GET') {
    const me = await requireAuth(request, db, url);
    if (me) {
      const row = await db
        .prepare('SELECT key_hint, updated_at FROM user_gemini_keys WHERE user_id = ? LIMIT 1')
        .bind(me.id)
        .first();
      const connected = Boolean(row?.key_hint);
      return chatJson({
        ok: true,
        connected,
        scope: 'account',
        key_hint: row?.key_hint || '',
        updated_at: row?.updated_at || null,
        daily_limit: connected ? AI_DAILY_LIMIT_BYOK_USER : AI_DAILY_LIMIT_USER,
        default_daily_limit: AI_DAILY_LIMIT_USER,
      });
    }
    const hdr = String(request.headers.get('X-Swipe-User-Gemini-Key') || '').trim();
    const connected = isValidGeminiKeyFormat(hdr);
    return chatJson({
      ok: true,
      connected,
      scope: 'device',
      key_hint: connected ? maskGeminiKey(hdr) : '',
      updated_at: null,
      daily_limit: connected ? AI_DAILY_LIMIT_BYOK_GUEST : AI_DAILY_LIMIT_GUEST,
      default_daily_limit: AI_DAILY_LIMIT_GUEST,
    });
  }

  if (path === '/api/chat/ai/key' && method === 'PUT') {
    const ip =
      request.headers.get('CF-Connecting-IP') ||
      request.headers.get('X-Forwarded-For')?.split(',')[0]?.trim() ||
      'anon';
    const allowed = await checkAndBumpResetRateLimit(db, `byok:${ip}`, 12);
    if (!allowed) {
      return chatJson({ error: 'rate_limit', message: 'Demasiados intentos seguidos. Espera un momento.' }, 429);
    }
    const body = await readJsonBody(request);
    const rawKey = String(body?.api_key || '').trim();
    if (!isValidGeminiKeyFormat(rawKey)) {
      return chatJson(
        { error: 'invalid_gemini_key_format', message: 'Pega solo la clave que te da Google AI Studio, sin espacios ni enlaces.' },
        400
      );
    }
    const check = await validateGeminiKeyWithGoogle(rawKey);
    if (!check.valid) {
      const httpCode = check.reason === 'network' || check.reason === 'google_unavailable' ? 503 : 400;
      return chatJson(
        {
          error: check.reason || (check.networkError ? 'validation_timeout' : 'invalid_gemini_key'),
          message: redactGeminiKeys(
            check.message ||
              (check.networkError
                ? 'No se pudo comprobar tu clave con Google ahora mismo. Inténtalo en unos segundos.'
                : 'Google AI Studio no reconoce esa clave. Comprueba que la copiaste entera y está activa.')
          ),
        },
        httpCode
      );
    }
    const me = await requireAuth(request, db, url);
    const hint = maskGeminiKey(rawKey);
    const nowIso = new Date().toISOString();
    if (me) {
      const enc = await encryptUserGeminiKey(env, rawKey);
      await db
        .prepare(
          `INSERT INTO user_gemini_keys (user_id, ciphertext_b64, iv_b64, key_hint, updated_at)
           VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(user_id) DO UPDATE SET
             ciphertext_b64 = excluded.ciphertext_b64,
             iv_b64 = excluded.iv_b64,
             key_hint = excluded.key_hint,
             updated_at = excluded.updated_at`
        )
        .bind(me.id, enc.ciphertext_b64, enc.iv_b64, enc.key_hint, nowIso)
        .run();
    }
    return chatJson({
      ok: true,
      connected: true,
      validated: true,
      stored_in_account: Boolean(me),
      key_hint: hint,
      updated_at: nowIso,
      daily_limit: me ? AI_DAILY_LIMIT_BYOK_USER : AI_DAILY_LIMIT_BYOK_GUEST,
    });
  }

  if (path === '/api/chat/ai/key' && method === 'DELETE') {
    const me = await requireAuth(request, db, url);
    if (me) {
      await db.prepare('DELETE FROM user_gemini_keys WHERE user_id = ?').bind(me.id).run();
    }
    return chatJson({ ok: true, connected: false });
  }

  // Pinned AI Assistant endpoints (accessible WITH account: 20/day [80 BYOK] OR guest: 5/day [40 BYOK])
  if (path === '/api/chat/ai/messages' && method === 'GET') return handleAiGetMessages(request, env, db, url);
  if (path === '/api/chat/ai/messages' && method === 'POST') return handleAiSendMessage(request, env, db, url, ctx);
  if (path === '/api/chat/ai/messages' && method === 'DELETE') return handleAiClearHistory(request, db, url);

  // Public avatar delivery (safe non-sensitive image, real MIME sniffing + versioned caching)
  if (path.startsWith('/api/chat/avatar/') && method === 'GET') {
    const uid = decodeURIComponent(path.slice('/api/chat/avatar/'.length)).trim();
    const row = await db.prepare('SELECT avatar_data, avatar_type, avatar_updated_at FROM chat_users WHERE id = ?').bind(uid).first();
    if (!row?.avatar_data || !row?.avatar_type) {
      return new Response(null, {
        status: 404,
        headers: { 'Cache-Control': 'no-cache, no-store, must-revalidate' },
      });
    }
    const bytes = row.avatar_data instanceof Uint8Array ? row.avatar_data : new Uint8Array(row.avatar_data);
    const realCt = detectImageContentType(bytes, row.avatar_type);
    const etag = `"av-${String(row.avatar_updated_at || '1')}-${bytes.byteLength}"`;
    if (request.headers.get('If-None-Match') === etag) {
      return new Response(null, { status: 304, headers: { ETag: etag } });
    }
    return new Response(bytes, {
      status: 200,
      headers: {
        'Content-Type': realCt,
        'Cache-Control': url.searchParams.has('v')
          ? 'public, max-age=300, must-revalidate'
          : 'no-cache, no-store, must-revalidate',
        ETag: etag,
        'X-Content-Type-Options': 'nosniff',
      },
    });
  }

  // Everything below requires valid session token
  const me = await requireAuth(request, db, url);
  if (!me) return chatJson({ error: 'unauthorized', message: 'Inicia sesión para usar el chat.' }, 401);

  if (path === '/api/chat/auth/logout' && method === 'POST') {
    await db.prepare('DELETE FROM chat_sessions WHERE token_hash = ?').bind(me.token_hash).run();
    return chatJson({ ok: true });
  }

  // Export ALL personal data belonging ONLY to the authenticated user (zero password/recovery hashes)
  if (path === '/api/chat/auth/export-data' && method === 'GET') {
    const uid = me.id;
    const safeAll = async (sql, ...binds) => {
      try {
        const res = await db.prepare(sql).bind(...binds).all();
        return res?.results || [];
      } catch {
        return [];
      }
    };
    const safeFirst = async (sql, ...binds) => {
      try {
        return (await db.prepare(sql).bind(...binds).first()) || null;
      } catch {
        return null;
      }
    };
    const [syncRow, posts, comments, stories, highlights, follows, chatMessages, aiMessages, ownKeyRow] = await Promise.all([
      safeFirst(
        'SELECT preferences_json, inicio_likes_json, community_saved_json, updated_at FROM user_sync_state WHERE user_id = ? LIMIT 1',
        uid
      ),
      safeAll(
        'SELECT id, format, category, headline, summary_beats, takeaway, media_kind, created_at FROM community_posts WHERE user_id = ? AND deleted_at IS NULL ORDER BY created_at DESC LIMIT 200',
        uid
      ),
      safeAll(
        'SELECT id, article_id, parent_id, body, likes_count, created_at FROM article_comments WHERE user_id = ? AND deleted_at IS NULL ORDER BY created_at DESC LIMIT 200',
        uid
      ),
      safeAll(
        'SELECT id, caption, media_kind, expires_at, created_at FROM user_stories WHERE user_id = ? AND deleted_at IS NULL ORDER BY created_at DESC LIMIT 100',
        uid
      ),
      safeAll(
        'SELECT id, title, created_at FROM profile_highlights WHERE user_id = ? ORDER BY created_at DESC LIMIT 50',
        uid
      ),
      safeAll(
        'SELECT following_id, created_at FROM user_follows WHERE follower_id = ? ORDER BY created_at DESC LIMIT 200',
        uid
      ),
      safeAll(
        'SELECT id, conversation_id, body, created_at FROM chat_messages WHERE sender_id = ? ORDER BY created_at DESC LIMIT 500',
        uid
      ),
      safeAll(
        'SELECT id, role, body, article_id, created_at FROM ai_assistant_messages WHERE owner_key = ? ORDER BY created_at DESC LIMIT 200',
        `usr:${uid}`
      ),
      safeFirst(
        'SELECT key_hint, updated_at FROM user_gemini_keys WHERE user_id = ? LIMIT 1',
        uid
      ),
    ]);

    const parseJsonSafe = (raw, fallback) => {
      if (!raw) return fallback;
      try { return JSON.parse(raw); } catch { return fallback; }
    };

    const payload = {
      ok: true,
      exported_at: new Date().toISOString(),
      account: selfUserDto(me),
      sync_state: syncRow
        ? {
            preferences: parseJsonSafe(syncRow.preferences_json, {}),
            inicio_likes: parseJsonSafe(syncRow.inicio_likes_json, {}),
            community_saved: parseJsonSafe(syncRow.community_saved_json, []),
            updated_at: syncRow.updated_at || null,
          }
        : null,
      community_posts: posts,
      comments,
      stories,
      highlights,
      follows,
      chat_messages: chatMessages,
      ai_assistant_messages: aiMessages,
      own_ai_key: ownKeyRow
        ? { connected: true, key_hint: ownKeyRow.key_hint, updated_at: ownKeyRow.updated_at || null }
        : { connected: false },
    };

    return new Response(JSON.stringify(payload, null, 2), {
      status: 200,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  }

  // Safe self-delete: removes ONLY the authenticated user's own account & all authored content
  if (path === '/api/chat/auth/delete-self' && method === 'POST') {
    const body = await readJsonBody(request);
    const confirm = String(body?.confirm_username || '').trim().toLowerCase().replace(/^@/, '');
    if (!confirm || confirm !== String(me.username || '').toLowerCase()) {
      return chatJson({ error: 'confirm_mismatch', message: 'Confirma tu nombre de usuario exacto.' }, 400);
    }
    const uid = me.id;
    const safeExec = async (sql, ...binds) => {
      try {
        await db.prepare(sql).bind(...binds).run();
      } catch {
        // Optional table may not exist yet
      }
    };
    // Shared media chunks & blobs uploaded by this user
    await safeExec('DELETE FROM shared_media_chunks WHERE media_id IN (SELECT id FROM shared_media WHERE uploader_id = ?)', uid);
    await safeExec('DELETE FROM shared_media WHERE uploader_id = ?', uid);
    // Community posts, likes & reports
    await safeExec('DELETE FROM community_reports WHERE reporter_id = ? OR post_id IN (SELECT id FROM community_posts WHERE user_id = ?)', uid, uid);
    await safeExec('DELETE FROM community_likes WHERE user_id = ? OR post_id IN (SELECT id FROM community_posts WHERE user_id = ?)', uid, uid);
    // Comments & AI notes authored by user or on user's community posts
    await safeExec('DELETE FROM comment_reports WHERE reporter_id = ? OR article_id IN (SELECT id FROM community_posts WHERE user_id = ?) OR comment_id IN (SELECT id FROM article_comments WHERE user_id = ?)', uid, uid, uid);
    await safeExec('DELETE FROM comment_likes WHERE user_id = ? OR comment_id IN (SELECT id FROM article_comments WHERE user_id = ?)', uid, uid);
    await safeExec('DELETE FROM article_comments WHERE user_id = ? OR article_id IN (SELECT id FROM community_posts WHERE user_id = ?)', uid, uid);
    await safeExec('DELETE FROM comment_ai_messages WHERE owner_key = ? OR article_id IN (SELECT id FROM community_posts WHERE user_id = ?)', `usr:${uid}`, uid);
    await safeExec('DELETE FROM community_posts WHERE user_id = ?', uid);
    // Social stories, highlights, follows & reports
    await safeExec('DELETE FROM profile_highlight_items WHERE highlight_id IN (SELECT id FROM profile_highlights WHERE user_id = ?) OR story_id IN (SELECT id FROM user_stories WHERE user_id = ?)', uid, uid);
    await safeExec('DELETE FROM profile_highlights WHERE user_id = ?', uid);
    await safeExec('DELETE FROM social_reports WHERE reporter_id = ? OR (target_type = \'profile\' AND target_id = ?) OR (target_type = \'story\' AND target_id IN (SELECT id FROM user_stories WHERE user_id = ?))', uid, uid, uid);
    await safeExec('DELETE FROM user_stories WHERE user_id = ?', uid);
    await safeExec('DELETE FROM user_follows WHERE follower_id = ? OR following_id = ?', uid, uid);
    // Chat data, sessions, password resets, blocks & user row
    await safeExec('DELETE FROM chat_reports WHERE reporter_id = ? OR message_id IN (SELECT id FROM chat_messages WHERE sender_id = ?)', uid, uid);
    await safeExec('DELETE FROM chat_media WHERE uploader_id = ?', uid);
    await safeExec('DELETE FROM chat_messages WHERE sender_id = ?', uid);
    await safeExec('DELETE FROM chat_members WHERE user_id = ?', uid);
    await safeExec('DELETE FROM chat_blocks WHERE blocker_id = ? OR blocked_id = ?', uid, uid);
    await safeExec('DELETE FROM ai_assistant_messages WHERE owner_key = ?', `usr:${uid}`);
    await safeExec('DELETE FROM chat_password_resets WHERE user_id = ?', uid);
    await safeExec('DELETE FROM chat_sessions WHERE user_id = ?', uid);
    await safeExec('DELETE FROM user_sync_state WHERE user_id = ?', uid);
    await safeExec('DELETE FROM user_gemini_keys WHERE user_id = ?', uid);
    await safeExec('DELETE FROM chat_users WHERE id = ?', uid);
    return chatJson({ ok: true, deleted_user: me.username });
  }

  if (path === '/api/chat/auth/confirm-recovery-code' && method === 'POST') {
    return handleConfirmRecoveryCode(db, me);
  }

  if (path === '/api/chat/me' && method === 'GET') {
    let pendingRecoveryCode = null;
    if (!me.recovery_code_hash || Number(me.recovery_code_confirmed || 0) !== 1) {
      pendingRecoveryCode = await issueNewRecoveryCode(db, me.id);
    }
    return chatJson({
      user: selfUserDto(me),
      ...(pendingRecoveryCode ? { pending_recovery_code: pendingRecoveryCode } : {}),
    });
  }

  if (path === '/api/chat/me' && method === 'PATCH') {
    const body = await readJsonBody(request);
    if (!body) return chatJson({ error: 'json_invalido' }, 400);
    const displayName = body.display_name !== undefined ? String(body.display_name).trim().slice(0, 48) : me.display_name;
    const bio = body.bio !== undefined ? String(body.bio || '').replace(/\s+/g, ' ').trim().slice(0, 160) : (me.bio || '');
    const allowStrangers = body.allow_strangers !== undefined ? (body.allow_strangers ? 1 : 0) : me.allow_strangers;

    let avatarType = me.avatar_type;
    let avatarUpdatedAt = me.avatar_updated_at || '';
    let avatarUpdated = false;
    let avatarBytes = null;
    if (body.avatar_base64 && body.avatar_type) {
      const ct = String(body.avatar_type).toLowerCase().split(';')[0].trim();
      avatarBytes = decodeBase64(body.avatar_base64);
      if (!avatarBytes.byteLength || avatarBytes.byteLength > CHAT_MAX_AVATAR_BYTES) {
        return chatJson({ error: 'avatar_grande', message: 'Foto de perfil máx. 120 KB.' }, 413);
      }
      const realCt = detectImageContentType(avatarBytes, ct);
      if (!/^image\/(jpeg|png|webp)$/.test(realCt)) {
        return chatJson({ error: 'avatar_invalido', message: 'Avatar debe ser JPG, PNG o WebP.' }, 400);
      }
      avatarType = realCt;
      avatarUpdatedAt = Date.now().toString(36);
      avatarUpdated = true;
    }

    if (avatarUpdated) {
      await db
        .prepare('UPDATE chat_users SET display_name = ?, bio = ?, allow_strangers = ?, avatar_data = ?, avatar_type = ?, avatar_updated_at = ? WHERE id = ?')
        .bind(displayName || me.username, bio, allowStrangers, avatarBytes, avatarType, avatarUpdatedAt, me.id)
        .run();
    } else {
      await db
        .prepare('UPDATE chat_users SET display_name = ?, bio = ?, allow_strangers = ? WHERE id = ?')
        .bind(displayName || me.username, bio, allowStrangers, me.id)
        .run();
    }

    return chatJson({
      user: selfUserDto({
        ...me,
        display_name: displayName || me.username,
        bio,
        allow_strangers: allowStrangers,
        avatar_type: avatarType,
        avatar_updated_at: avatarUpdatedAt,
      }),
    });
  }

  if (path === '/api/chat/users/search' && method === 'GET') {
    const q = sanitizeUsername(url.searchParams.get('q') || '');
    if (q.length < 2) return chatJson({ users: [] });
    const rows = await db
      .prepare(
        `SELECT id, username, display_name, bio, avatar_type, avatar_updated_at
         FROM chat_users
         WHERE id != ? AND (username LIKE ? OR lower(display_name) LIKE ?)
         ORDER BY username ASC LIMIT 12`
      )
      .bind(me.id, `%${q}%`, `%${q}%`)
      .all();
    const out = [];
    for (const u of rows.results || []) {
      if (await isBlockedBetween(db, me.id, u.id)) continue;
      out.push(publicUserDto(u));
    }
    return chatJson({ users: out });
  }

  if (path === '/api/chat/conversations' && method === 'GET') return handleGetConversations(db, me);
  if (path === '/api/chat/conversations' && method === 'POST') return handleCreateConversation(request, db, me);

  // Conversation sub-routes
  const convMatch = path.match(/^\/api\/chat\/conversations\/([^/]+)(?:\/(.*))?$/);
  if (convMatch) {
    const convId = decodeURIComponent(convMatch[1]);
    const sub = convMatch[2] || '';

    if (sub === 'accept' && method === 'POST') {
      await db
        .prepare("UPDATE chat_members SET status = 'accepted', last_read_at = ? WHERE conversation_id = ? AND user_id = ?")
        .bind(new Date().toISOString(), convId, me.id)
        .run();
      return chatJson({ ok: true });
    }

    if (sub === 'messages' && method === 'GET') return handleGetMessages(db, me, convId, url);
    if (sub === 'messages' && method === 'POST') return handleSendMessage(request, db, me, convId);

    if (sub === 'members' && method === 'POST') {
      const myMem = await db
        .prepare('SELECT role FROM chat_members WHERE conversation_id = ? AND user_id = ?')
        .bind(convId, me.id)
        .first();
      if (!myMem) return chatJson({ error: 'forbidden' }, 403);
      const conv = await db.prepare('SELECT type FROM chat_conversations WHERE id = ?').bind(convId).first();
      if (conv?.type !== 'group') return chatJson({ error: 'solo_grupos' }, 400);
      const body = await readJsonBody(request);
      const username = sanitizeUsername(body?.username || '');
      const target = await db.prepare('SELECT id, username, display_name, bio, avatar_type, avatar_updated_at FROM chat_users WHERE username = ?').bind(username).first();
      if (!target) return chatJson({ error: 'usuario_no_encontrado' }, 404);
      if (await isBlockedBetween(db, me.id, target.id)) return chatJson({ error: 'blocked' }, 403);
      await db
        .prepare("INSERT OR IGNORE INTO chat_members (conversation_id, user_id, role, status, joined_at) VALUES (?, ?, 'member', 'accepted', ?)")
        .bind(convId, target.id, new Date().toISOString())
        .run();
      return chatJson({ ok: true, user: publicUserDto(target) });
    }

    const delMemberMatch = sub.match(/^members\/([^/]+)$/);
    if (delMemberMatch && method === 'DELETE') {
      const targetUid = decodeURIComponent(delMemberMatch[1]);
      const myMem = await db
        .prepare('SELECT role FROM chat_members WHERE conversation_id = ? AND user_id = ?')
        .bind(convId, me.id)
        .first();
      if (!myMem) return chatJson({ error: 'forbidden' }, 403);
      if (targetUid !== me.id && myMem.role !== 'admin') {
        return chatJson({ error: 'solo_admin', message: 'Solo el administrador puede quitar a otros miembros.' }, 403);
      }
      await db.prepare('DELETE FROM chat_members WHERE conversation_id = ? AND user_id = ?').bind(convId, targetUid).run();
      return chatJson({ ok: true });
    }
  }

  // Delete own message (soft-delete)
  const msgDelMatch = path.match(/^\/api\/chat\/messages\/([^/]+)$/);
  if (msgDelMatch && method === 'DELETE') {
    const msgId = decodeURIComponent(msgDelMatch[1]);
    const msg = await db.prepare('SELECT id, sender_id FROM chat_messages WHERE id = ?').bind(msgId).first();
    if (!msg) return chatJson({ error: 'not_found' }, 404);
    if (msg.sender_id !== me.id) return chatJson({ error: 'forbidden' }, 403);
    await db
      .prepare('UPDATE chat_messages SET deleted_at = ?, body = NULL, media_id = NULL, shared_article_id = NULL WHERE id = ?')
      .bind(new Date().toISOString(), msgId)
      .run();
    return chatJson({ ok: true });
  }

  // Media upload & private delivery
  if (path === '/api/chat/media' && method === 'POST') return handleUploadMedia(request, db, me);
  if (path.startsWith('/api/chat/media/') && method === 'GET') {
    const mediaId = decodeURIComponent(path.slice('/api/chat/media/'.length)).trim();
    const media = await db
      .prepare('SELECT conversation_id, content_type, data FROM chat_media WHERE id = ?')
      .bind(mediaId)
      .first();
    if (!media) return new Response(null, { status: 404 });
    const isMem = await db
      .prepare('SELECT 1 AS ok FROM chat_members WHERE conversation_id = ? AND user_id = ?')
      .bind(media.conversation_id, me.id)
      .first();
    if (!isMem) return new Response(null, { status: 403 });
    const bytes = media.data instanceof Uint8Array ? media.data : new Uint8Array(media.data);
    return new Response(bytes, {
      status: 200,
      headers: {
        'Content-Type': media.content_type,
        'Cache-Control': 'private, no-store',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  }

  // Blocks
  if (path === '/api/chat/blocks' && method === 'GET') {
    const rows = await db
      .prepare(
        `SELECT u.id, u.username, u.display_name, u.bio, u.avatar_type, u.avatar_updated_at, b.created_at
         FROM chat_blocks b JOIN chat_users u ON u.id = b.blocked_id
         WHERE b.blocker_id = ? ORDER BY b.created_at DESC`
      )
      .bind(me.id)
      .all();
    return chatJson({ blocks: (rows.results || []).map(publicUserDto) });
  }

  if (path === '/api/chat/blocks' && method === 'POST') {
    const body = await readJsonBody(request);
    const targetId = String(body?.user_id || '').trim();
    if (!targetId || targetId === me.id) return chatJson({ error: 'usuario_invalido' }, 400);
    await db
      .prepare('INSERT OR IGNORE INTO chat_blocks (blocker_id, blocked_id, created_at) VALUES (?, ?, ?)')
      .bind(me.id, targetId, new Date().toISOString())
      .run();
    return chatJson({ ok: true });
  }

  const unblkMatch = path.match(/^\/api\/chat\/blocks\/([^/]+)$/);
  if (unblkMatch && method === 'DELETE') {
    const targetId = decodeURIComponent(unblkMatch[1]);
    await db.prepare('DELETE FROM chat_blocks WHERE blocker_id = ? AND blocked_id = ?').bind(me.id, targetId).run();
    return chatJson({ ok: true });
  }

  // Reports (saved in D1 + immediate email to owner Gmail via Resend)
  if (path === '/api/chat/reports' && method === 'POST') {
    const body = await readJsonBody(request);
    const messageId = String(body?.message_id || '').trim();
    const reason = String(body?.reason || 'contenido_inapropiado').trim().slice(0, 200);
    if (!messageId) return chatJson({ error: 'mensaje_requerido' }, 400);
    const repId = randomId('rep');
    const createdAt = new Date().toISOString();
    await db
      .prepare('INSERT INTO chat_reports (id, reporter_id, message_id, reason, created_at) VALUES (?, ?, ?, ?, ?)')
      .bind(repId, me.id, messageId, reason, createdAt)
      .run();

    let msgInfo = null;
    try {
      msgInfo = await db
        .prepare(
          `SELECT m.id, m.body, m.conversation_id, u.username AS author_username
           FROM chat_messages m
           LEFT JOIN chat_users u ON u.id = m.sender_id
           WHERE m.id = ? LIMIT 1`
        )
        .bind(messageId)
        .first();
    } catch {
      msgInfo = null;
    }

    const spainDate = new Date(createdAt).toLocaleString('es-ES', {
      timeZone: 'Europe/Madrid',
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
    const authorLabel = msgInfo?.author_username ? `@${msgInfo.author_username}` : '(desconocido)';
    const reporterLabel = me.username ? `@${me.username}` : me.id;
    const snippet = String(msgInfo?.body || '[adjunto o mensaje no disponible]').slice(0, 400);
    const emailRes = await sendOwnerEmailViaResend(env, {
      subject: `[Swipe] Reporte en Chat (${authorLabel})`,
      text: [
        'Nuevo reporte de mensaje en Chat de Swipe:',
        '',
        `Mensaje reportado: ${snippet}`,
        `Autor: ${authorLabel}`,
        `Reportado por: ${reporterLabel}`,
        `Motivo: ${reason}`,
        `ID mensaje: ${messageId}`,
        `ID reporte: ${repId}`,
        `Fecha (España): ${spainDate}`,
      ].join('\n'),
      html: `<div style="font-family:system-ui,-apple-system,sans-serif;max-width:560px;margin:0 auto;padding:20px;color:#181617;background:#faf8f5;border-radius:14px;border:1px solid #e4ddd5;">
        <h2 style="margin:0 0 12px;color:#ef5a6f;">Reporte en Chat</h2>
        <div style="background:#ffffff;padding:14px 16px;border-radius:10px;border:1px solid #e4ddd5;font-size:15px;line-height:1.5;margin-bottom:14px;">${escMailHtml(snippet).replace(/\n/g, '<br />')}</div>
        <p style="margin:0;font-size:13px;color:#5a524d;line-height:1.6;">
          <strong>Autor:</strong> ${escMailHtml(authorLabel)}<br />
          <strong>Reportado por:</strong> ${escMailHtml(reporterLabel)}<br />
          <strong>Motivo:</strong> ${escMailHtml(reason)}<br />
          <strong>ID mensaje:</strong> <code>${escMailHtml(messageId)}</code><br />
          <strong>ID reporte:</strong> <code>${escMailHtml(repId)}</code><br />
          <strong>Fecha (España):</strong> ${escMailHtml(spainDate)}
        </p>
      </div>`,
    });

    return chatJson({ ok: true, id: repId, email_sent: Boolean(emailRes.sent) }, 201);
  }

  return chatJson({ error: 'chat_route_not_found' }, 404);
}

export async function isRecommendationOwner(db, env, user) {
  if (!user || !user.id) return false;
  const envOwner = String(env?.OWNER_USERNAME || '').trim().toLowerCase();
  if (envOwner) {
    return String(user.username || '').trim().toLowerCase() === envOwner;
  }
  const firstUser = await db
    .prepare('SELECT id FROM chat_users ORDER BY created_at ASC LIMIT 1')
    .first();
  return Boolean(firstUser?.id && firstUser.id === user.id);
}

const DEFAULT_RECOMMENDATION_EMAIL = 'swipe.workers.fundator@gmail.com';
const DEFAULT_RECOMMENDATION_FROM = 'Swipe <onboarding@resend.dev>';

export function escMailHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function getRecommendationEmailInfo(env) {
  const key = String(env?.RESEND_API_KEY || '').trim();
  const configured = Boolean(key);
  return {
    configured,
    provider: 'resend',
    destination: String(env?.RECOMMENDATION_TO_EMAIL || DEFAULT_RECOMMENDATION_EMAIL).trim(),
    sender: String(env?.RECOMMENDATION_FROM_EMAIL || DEFAULT_RECOMMENDATION_FROM).trim(),
    daily_limit: 100,
    monthly_limit: 3000,
    monthly_cost_eur: 0,
    requires_domain: false,
    missing_secrets: configured ? [] : ['RESEND_API_KEY'],
  };
}

export async function sendOwnerEmailViaResend(env, { subject, text, html, replyTo = '' }) {
  const key = String(env?.RESEND_API_KEY || '').trim();
  if (!key) return { sent: false, error: 'missing_resend_api_key' };

  const toEmail = String(env?.RECOMMENDATION_TO_EMAIL || DEFAULT_RECOMMENDATION_EMAIL).trim();
  const fromEmail = String(env?.RECOMMENDATION_FROM_EMAIL || DEFAULT_RECOMMENDATION_FROM).trim();
  const payload = {
    from: fromEmail,
    to: [toEmail],
    subject: String(subject || '[Swipe] Aviso privado').slice(0, 180),
    text: String(text || ''),
    html: String(html || ''),
  };
  if (replyTo && isValidEmail(replyTo)) {
    payload.reply_to = replyTo;
  }

  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${key}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(5000),
    });
    const raw = await res.json().catch(() => ({}));
    if (res.ok && raw?.id) {
      return { sent: true, email_id: String(raw.id) };
    }
    const shortErr = String(raw?.message || raw?.name || `http_${res.status}`)
      .replace(/re_[A-Za-z0-9_-]+/g, '[redacted]')
      .slice(0, 140);
    return { sent: false, error: shortErr };
  } catch (err) {
    return { sent: false, error: String(err?.name || 'network_error').slice(0, 80) };
  }
}

async function sendRecommendationViaResend(env, { id, message, contact, platform, username, createdAt }) {
  const spainDate = new Date(createdAt || Date.now()).toLocaleString('es-ES', {
    timeZone: 'Europe/Madrid',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
  const who = username ? `@${username}` : 'Sin cuenta (invitado)';
  const safeMsg = escMailHtml(message).replace(/\n/g, '<br />');
  return sendOwnerEmailViaResend(env, {
    subject: `Nueva recomendación en Swipe (${platform || 'web'})`,
    text: [
      'Nueva recomendación recibida en Swipe:',
      '',
      message,
      '',
      `Usuario: ${who}`,
      `Contacto: ${contact || '(no indicado)'}`,
      `Sistema: ${platform || 'web'}`,
      `Fecha (España): ${spainDate}`,
      `ID: ${id}`,
      'Enviada desde Ajustes de Swipe (archivada en D1).',
    ].join('\n'),
    html: `<div style="font-family:system-ui,-apple-system,sans-serif;max-width:560px;margin:0 auto;padding:20px;color:#181617;background:#faf8f5;border-radius:14px;border:1px solid #e4ddd5;">
      <h2 style="margin:0 0 12px;color:#ef5a6f;">Nueva recomendación en Swipe</h2>
      <div style="background:#ffffff;padding:14px 16px;border-radius:10px;border:1px solid #e4ddd5;font-size:15px;line-height:1.5;margin-bottom:14px;">${safeMsg}</div>
      <p style="margin:0;font-size:13px;color:#5a524d;line-height:1.6;">
        <strong>Usuario:</strong> ${escMailHtml(who)}<br />
        <strong>Contacto:</strong> ${escMailHtml(contact || '(no indicado)')}<br />
        <strong>Sistema:</strong> ${escMailHtml(platform || 'web')}<br />
        <strong>Fecha (España):</strong> ${escMailHtml(spainDate)}<br />
        <strong>ID:</strong> <code>${escMailHtml(id)}</code>
      </p>
      <p style="margin:14px 0 0;font-size:12px;color:#7d7570;">
        Enviada desde Ajustes de Swipe (archivada en D1).
      </p>
    </div>`,
    replyTo: contact,
  });
}

export async function handleRecommendationsRequest(request, env, ctx, url) {
  const db = env?.DB;
  if (!db) return chatJson({ error: 'db_not_configured' }, 503);
  const path = url.pathname;
  const method = request.method.toUpperCase();

  // Public submission (saved in D1 + Resend free email to owner Gmail if RESEND_API_KEY secret is set)
  if (path === '/api/recommendations' && method === 'POST') {
    const ip =
      request.headers.get('CF-Connecting-IP') ||
      request.headers.get('X-Forwarded-For')?.split(',')[0]?.trim() ||
      'anon';
    const allowed = await checkAndBumpResetRateLimit(db, `rec:${ip}`, 12);
    if (!allowed) {
      return chatJson({ error: 'rate_limit', message: 'Has enviado varias recomendaciones seguidas. Inténtalo en un rato.' }, 429);
    }

    const body = await readJsonBody(request);
    const message = String(body?.message || '').replace(/\s+/g, ' ').trim().slice(0, 1000);
    if (message.length < 3) {
      return chatJson({ error: 'mensaje_corto', message: 'Escribe al menos unas palabras para tu recomendación.' }, 400);
    }
    const contact = String(body?.contact || '').replace(/\s+/g, ' ').trim().slice(0, 120);
    const platform = String(body?.platform || '').replace(/\s+/g, ' ').trim().slice(0, 40);

    let userId = null;
    let username = '';
    try {
      const me = await requireAuth(request, db, url);
      if (me?.id) {
        userId = me.id;
        username = me.username || '';
      }
    } catch {
      userId = null;
    }

    const id = randomId('rec');
    const createdAt = new Date().toISOString();
    await db
      .prepare(
        `INSERT INTO recommendations (id, message, contact, platform, user_id, read_at, created_at)
         VALUES (?, ?, ?, ?, ?, NULL, ?)`
      )
      .bind(id, message, contact, platform, userId, createdAt)
      .run();

    // Primary free email delivery (Resend onboarding@resend.dev -> owner Gmail, 0 €/mes, no custom domain)
    let emailResult = { sent: false, error: null, email_id: null };
    if (String(env?.RESEND_API_KEY || '').trim()) {
      emailResult = await sendRecommendationViaResend(env, { id, message, contact, platform, username, createdAt });
    }

    // Optional webhook forward (kept intact if configured)
    const webhookUrl = String(env?.RECOMMENDATION_WEBHOOK_URL || '').trim();
    if (webhookUrl && /^https:\/\//i.test(webhookUrl) && ctx && typeof ctx.waitUntil === 'function') {
      ctx.waitUntil(
        fetch(webhookUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id, message, contact, platform, user_id: userId, created_at: createdAt, app: 'Swipe' }),
        }).catch(() => {})
      );
    }

    const deliveredTo = emailResult.sent
      ? 'email+d1'
      : webhookUrl
        ? 'webhook+d1'
        : 'd1_only';

    return chatJson(
      {
        ok: true,
        id,
        created_at: createdAt,
        delivered_to: deliveredTo,
        email_sent: Boolean(emailResult.sent),
        email_provider: 'resend',
        email_id: emailResult.email_id || null,
        email_error: emailResult.sent ? null : (emailResult.error || null),
        message: 'Recomendación enviada, gracias',
      },
      201
    );
  }

  // Disabled for all users (recommendations are delivered exclusively via private owner email)
  if (path === '/api/recommendations' && method === 'GET') {
    return chatJson({ error: 'forbidden', message: 'Las recomendaciones se reciben solo por correo privado.' }, 403);
  }

  const readMatch = path.match(/^\/api\/recommendations\/([^/]+)\/read$/);
  if (readMatch && method === 'POST') {
    return chatJson({ error: 'forbidden', message: 'Las recomendaciones se reciben solo por correo privado.' }, 403);
  }

  return chatJson({ error: 'recommendations_route_not_found' }, 404);
}
