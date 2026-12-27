/**
 * Swipe v10.0 — Instagram-Style Comments, Piece AI Assistant, Rich Media & Moderation (`worker/comments.js`)
 * - 100% Cloudflare D1 (`env.DB`), 0 €/mes, NO credit card, 0 npm deps
 * - Public read of threaded comments; authenticated write with flood rate-limit
 * - Safe uploads (`/api/media/upload`, `/api/media/:id` with Range support) — NO executables/HTML/SVG
 * - Link preview proxy (`/api/media/link-preview`) blocking localhost / private IPs
 * - `@ia` / `@swipe` mentions reply directly in the thread citing the verified source
 * - Private per-piece «Preguntar a la IA» thread knowing article + source + live comments
 * - Owner-only report moderation queue (`/api/comments/moderation/reports`)
 * - 100% Gemini-only voice audio for AI messages (`/api/ai-audio/:scope/:msgId`) — ZERO robotic fallback
 */

import {
  AI_DAILY_LIMIT_BYOK_GUEST,
  AI_DAILY_LIMIT_BYOK_USER,
  buildUsagePayload,
  callGeminiAssistantText,
  callWorkersAiAssistantText,
  chatJson,
  checkAndBumpResetRateLimit,
  decodeBase64,
  escMailHtml,
  getSpainResetLabel,
  getUsageCount,
  getUtcDayKey,
  incrementUsageCount,
  isRecommendationOwner,
  randomId,
  readJsonBody,
  requireAuth,
  resolveAiIdentity,
  resolveEffectiveGeminiKey,
  sendOwnerEmailViaResend,
} from './chat.js';

export const SHARED_MEDIA_LIMITS = {
  image: 450 * 1024,
  gif: 700 * 1024,
  video: 1536 * 1024,
  audio: 500 * 1024,
};

const MEDIA_CHUNK_SIZE = 240 * 1024;

export const COMMENTS_INIT_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS article_comments (
    id TEXT PRIMARY KEY,
    article_id TEXT NOT NULL,
    parent_id TEXT,
    user_id TEXT,
    is_ai INTEGER NOT NULL DEFAULT 0,
    body TEXT NOT NULL DEFAULT '',
    attachment_json TEXT,
    sources_json TEXT,
    likes_count INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    deleted_at TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS idx_article_comments_art ON article_comments (article_id, created_at)`,
  `CREATE INDEX IF NOT EXISTS idx_article_comments_parent ON article_comments (parent_id, created_at)`,
  `CREATE TABLE IF NOT EXISTS comment_likes (
    comment_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (comment_id, user_id)
  )`,
  `CREATE TABLE IF NOT EXISTS comment_reports (
    id TEXT PRIMARY KEY,
    comment_id TEXT NOT NULL,
    article_id TEXT NOT NULL,
    reporter_id TEXT NOT NULL,
    reason TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'open',
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_comment_reports_created ON comment_reports (created_at DESC)`,
  `CREATE TABLE IF NOT EXISTS comment_ai_messages (
    id TEXT PRIMARY KEY,
    owner_key TEXT NOT NULL,
    article_id TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
    body TEXT NOT NULL DEFAULT '',
    attachment_json TEXT,
    sources_json TEXT,
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_comment_ai_owner_art ON comment_ai_messages (owner_key, article_id, created_at)`,
  `CREATE TABLE IF NOT EXISTS shared_media (
    id TEXT PRIMARY KEY,
    uploader_id TEXT NOT NULL,
    scope TEXT NOT NULL DEFAULT 'comment',
    scope_id TEXT NOT NULL DEFAULT '',
    content_type TEXT NOT NULL,
    byte_size INTEGER NOT NULL,
    data BLOB NOT NULL,
    created_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS shared_media_chunks (
    media_id TEXT NOT NULL,
    chunk_index INTEGER NOT NULL,
    data BLOB NOT NULL,
    PRIMARY KEY (media_id, chunk_index)
  )`,
];

const DANGEROUS_LINK_RE = /(javascript:|data:text\/html|vbscript:|file:\/\/|https?:\/\/[^\s]*\.(?:exe|msi|bat|cmd|sh|ps1|vbs|apk|scr|dll)(?:$|[?#]))/i;
const RAW_SECRET_RE = /(?:AIza[0-9A-Za-z_-]{24,}|sk-[A-Za-z0-9]{24,}|ghp_[A-Za-z0-9]{24,})/;
const PRIVATE_HOST_RE = /^(localhost|127\.\d+\.\d+\.\d+|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+|0\.0\.0\.0|\[::1\]|.*\.local)$/i;
const FORBIDDEN_URL_EXT_RE = /\.(exe|msi|bat|cmd|sh|ps1|vbs|apk|ipa|dll|scr|zip|rar|7z)(?:$|[?#])/i;

function safeJsonParse(raw, fallback = null) {
  if (!raw || typeof raw !== 'string') return fallback;
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

export function isDangerousText(text) {
  const s = String(text || '');
  if (DANGEROUS_LINK_RE.test(s)) return { blocked: true, message: 'Por seguridad, no se permiten enlaces peligrosos ni ejecutables.' };
  if (RAW_SECRET_RE.test(s)) return { blocked: true, message: 'Parece que pegaste una clave privada/API key. Por tu seguridad, no se envió.' };
  return { blocked: false, message: '' };
}

function isSafePublicHttpsUrl(rawUrl) {
  try {
    const u = new URL(String(rawUrl || '').trim());
    if (u.protocol !== 'https:') return false;
    if (PRIVATE_HOST_RE.test(u.hostname)) return false;
    if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(u.hostname)) return false;
    if (FORBIDDEN_URL_EXT_RE.test(u.pathname)) return false;
    return true;
  } catch {
    return false;
  }
}

export function sanitizeAttachment(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const kind = String(raw.kind || '').trim().toLowerCase();
  const url = String(raw.url || '').trim().slice(0, 420);
  const label = String(raw.label || raw.title || '').replace(/\s+/g, ' ').trim().slice(0, 120);

  if (kind === 'sticker') {
    if (!/^\/assets\/stickers\/[a-z0-9_-]+\.svg$/i.test(url)) return null;
    return { kind: 'sticker', url, label: label || 'Sticker' };
  }
  if (kind === 'gif') {
    if (!/^(\/assets\/gifs\/[a-z0-9_-]+\.gif|\/api\/media\/[a-z0-9_-]+|\/api\/chat\/media\/[a-z0-9_-]+)$/i.test(url)) return null;
    return { kind: 'gif', url, label: label || 'GIF' };
  }
  if (kind === 'image') {
    if (!/^(\/api\/media\/[a-z0-9_-]+|\/api\/chat\/media\/[a-z0-9_-]+|\/api\/real-photo\?u=|\/assets\/[a-z0-9_./-]+)$/i.test(url)) return null;
    return { kind: 'image', url, label: label || 'Imagen' };
  }
  if (kind === 'video') {
    if (!/^(\/api\/media\/[a-z0-9_-]+|\/api\/chat\/media\/[a-z0-9_-]+)$/i.test(url)) return null;
    const dur = Number(raw.duration_sec || raw.durationSec || 0);
    return { kind: 'video', url, label: label || 'Vídeo corto', duration_sec: dur > 0 ? Math.min(12, Math.round(dur * 10) / 10) : null };
  }
  if (kind === 'audio') {
    if (!/^(\/api\/media\/[a-z0-9_-]+|\/api\/chat\/media\/[a-z0-9_-]+|\/api\/ai-audio\/[a-z0-9_/-]+)$/i.test(url)) return null;
    const dur = Number(raw.duration_sec || raw.durationSec || 0);
    return { kind: 'audio', url, label: label || 'Audio', duration_sec: dur > 0 ? Math.min(60, Math.round(dur)) : null };
  }
  if (kind === 'link') {
    if (!isSafePublicHttpsUrl(url)) return null;
    let domain = '';
    try { domain = new URL(url).hostname.replace(/^www\./, ''); } catch { domain = 'enlace'; }
    const description = String(raw.description || '').replace(/\s+/g, ' ').trim().slice(0, 140);
    return { kind: 'link', url, domain, title: label || domain, description };
  }
  return null;
}

export function extractArticleRealPhoto(articleRow) {
  if (!articleRow?.explainer_data) return null;
  const exp = safeJsonParse(articleRow.explainer_data, null);
  const scenes = Array.isArray(exp?.scenes) ? exp.scenes : [];
  for (const sc of scenes) {
    const pUrl = String(sc?.photo_url || '').trim();
    if (pUrl && pUrl.startsWith('/api/real-photo?u=')) {
      return { url: pUrl, credit: String(sc?.photo_credit || articleRow.headline || 'Imagen real').slice(0, 80) };
    }
  }
  return null;
}

export function pickContextualAiAttachment(articleRow, userText, { preferSourceCard = true } = {}) {
  const q = String(userText || '').toLowerCase();
  const realPhoto = articleRow ? extractArticleRealPhoto(articleRow) : null;

  if (/\b(imagen|foto|muestra|ens[eé][nñ]ame|verla|c[oó]mo\s+es)\b/.test(q) && realPhoto) {
    return { kind: 'image', url: realPhoto.url, label: realPhoto.credit };
  }
  if (/\b(examen|pregunta|quiz|test|estudiar|repaso)\b/.test(q)) {
    return { kind: 'sticker', url: '/assets/stickers/modo-examen.svg', label: 'Modo examen' };
  }
  if (/\b(brutal|incre[ií]ble|wow|flipo|locura|genial|guay)\b/.test(q)) {
    return { kind: 'gif', url: '/assets/gifs/brutal.gif', label: '¡Brutal!' };
  }
  if (/\b(sticker|pegatina|gif|reacci[oó]n)\b/.test(q)) {
    return { kind: 'sticker', url: '/assets/stickers/idea-clave.svg', label: 'Idea clave' };
  }
  if (realPhoto && /\b(resumen|explica|simple|qu[eé]\s+pas[oó])\b/.test(q)) {
    return { kind: 'image', url: realPhoto.url, label: realPhoto.credit };
  }
  if (preferSourceCard && articleRow?.source_url && isSafePublicHttpsUrl(articleRow.source_url)) {
    let domain = '';
    try { domain = new URL(articleRow.source_url).hostname.replace(/^www\./, ''); } catch { domain = 'fuente'; }
    return {
      kind: 'link',
      url: articleRow.source_url,
      domain,
      title: `${articleRow.source_name || domain} · ${String(articleRow.headline || '').slice(0, 72)}`,
      description: String(articleRow.takeaway || '').replace(/^\s*qu[eé]date\s+con\s+esto\s*:\s*/i, '').slice(0, 120),
    };
  }
  return null;
}

export function wantsAiAudioReply(userText, explicitFlag = false) {
  if (explicitFlag) return true;
  return /\b(en\s+audio|nota\s+de\s+voz|l[eé]emelo|d[ií]melo\s+en\s+voz|con\s+voz|escuchar|h[aá]blame)\b/i.test(String(userText || ''));
}

function buildArticlePromptContext(articleRow, comments = []) {
  let beats = [];
  if (articleRow?.summary_beats) {
    const parsed = safeJsonParse(articleRow.summary_beats, []);
    beats = Array.isArray(parsed) ? parsed : [];
  }
  const artTxt = articleRow
    ? [
        `Título: ${articleRow.headline}`,
        `Categoría: ${articleRow.category_label || articleRow.category || 'Swipe'}`,
        `Fuente verificada: ${articleRow.source_name || 'Fuente oficial'} (${articleRow.source_url || ''})`,
        `Puntos verificados: ${beats.join(' · ')}`,
        `Idea clave: ${articleRow.takeaway || ''}`,
      ].join('\n')
    : 'Sin pieza adjunta.';

  const commTxt = comments.length
    ? comments
        .slice(0, 15)
        .map((c) => `- ${c.is_ai ? 'Asistente IA' : '@' + (c.username || 'usuario')}: ${String(c.body || '[adjunto multimedia]').slice(0, 180)}`)
        .join('\n')
    : '(Todavía no hay comentarios públicos en esta pieza.)';

  return `DATOS VERIFICADOS DE LA PIEZA:\n${artTxt}\n\nCOMENTARIOS RECIENTES DE LA COMUNIDAD:\n${commTxt}`;
}

function buildMediaResponse(request, bytes, contentType) {
  const total = bytes.byteLength;
  const rangeHeader = request.headers.get('Range') || request.headers.get('range');
  const baseHeaders = {
    'Content-Type': contentType || 'application/octet-stream',
    'Cache-Control': 'public, max-age=86400',
    'Accept-Ranges': 'bytes',
    'X-Content-Type-Options': 'nosniff',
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
            'Content-Range': `bytes ${start}-${end}/${total}`,
            'Content-Length': String(slice.byteLength),
          },
        });
      }
    }
  }
  return new Response(bytes, {
    status: 200,
    headers: { ...baseHeaders, 'Content-Length': String(total) },
  });
}

// ---------------------------------------------------------------------------
// 1) Shared Media Upload / Delivery / Link Preview (`/api/media/*`)
// ---------------------------------------------------------------------------

export async function handleMediaRequest(request, env, ctx, url) {
  const db = env?.DB;
  if (!db) return chatJson({ error: 'db_missing' }, 503);
  const path = url.pathname;
  const method = request.method.toUpperCase();

  // Safe Link Preview (HTTPS public URLs only; blocks localhost & private IPs)
  if (path === '/api/media/link-preview' && method === 'POST') {
    const body = await readJsonBody(request);
    const rawUrl = String(body?.url || '').trim();
    if (!isSafePublicHttpsUrl(rawUrl)) {
      return chatJson({ error: 'enlace_no_permitido', message: 'Solo se permiten enlaces públicos https:// seguros (sin ejecutables).' }, 400);
    }
    const domain = new URL(rawUrl).hostname.replace(/^www\./, '');
    let title = domain;
    let description = '';
    try {
      const res = await fetch(rawUrl, {
        method: 'GET',
        headers: { 'User-Agent': 'SwipePreview/1.0 (https://swipe.lu-cor-ira.workers.dev)', Accept: 'text/html' },
        signal: AbortSignal.timeout(3500),
      });
      if (res.ok) {
        const ct = String(res.headers.get('Content-Type') || '').toLowerCase();
        if (ct.includes('text/html')) {
          const reader = res.body?.getReader();
          let html = '';
          if (reader) {
            const dec = new TextDecoder();
            while (html.length < 32768) {
              const { value, done } = await reader.read();
              if (done) break;
              html += dec.decode(value, { stream: true });
            }
            reader.cancel().catch(() => {});
          } else {
            html = (await res.text()).slice(0, 32768);
          }
          const ogTitle = html.match(/<meta[^>]*property=["']og:title["'][^>]*content=["']([^"']{1,160})["']/i)
            || html.match(/<title[^>]*>([^<]{1,160})<\/title>/i);
          const ogDesc = html.match(/<meta[^>]*property=["']og:description["'][^>]*content=["']([^"']{1,220})["']/i)
            || html.match(/<meta[^>]*name=["']description["'][^>]*content=["']([^"']{1,220})["']/i);
          if (ogTitle?.[1]) title = ogTitle[1].replace(/\s+/g, ' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").trim().slice(0, 110);
          if (ogDesc?.[1]) description = ogDesc[1].replace(/\s+/g, ' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").trim().slice(0, 140);
        }
      }
    } catch {
      // Fall back gracefully to clean domain card
    }
    return chatJson({
      ok: true,
      preview: { kind: 'link', url: rawUrl, domain, title, description },
    });
  }

  // Upload media (auth required)
  if (path === '/api/media/upload' && method === 'POST') {
    const me = await requireAuth(request, db, url);
    if (!me) return chatJson({ error: 'unauthorized', message: 'Inicia sesión para subir archivos.' }, 401);

    const allowed = await checkAndBumpResetRateLimit(db, `media:${me.id}`, 30);
    if (!allowed) {
      return chatJson({ error: 'rate_limit', message: 'Has subido muchos archivos seguidos. Espera un momento.' }, 429);
    }

    const body = await readJsonBody(request);
    if (!body) return chatJson({ error: 'json_invalido' }, 400);

    const scope = ['comment', 'chat', 'comment_ai', 'chat_ai', 'community', 'story', 'profile'].includes(body.scope) ? body.scope : 'comment';
    const scopeId = String(body.scope_id || '').trim().slice(0, 120);
    const contentType = String(body.content_type || '').split(';')[0].trim().toLowerCase();
    const dataB64 = String(body.data_base64 || '');

    let kind = '';
    let maxBytes = 0;
    if (/^image\/(jpeg|png|webp)$/.test(contentType)) {
      kind = 'image';
      maxBytes = SHARED_MEDIA_LIMITS.image;
    } else if (contentType === 'image/gif') {
      kind = 'gif';
      maxBytes = SHARED_MEDIA_LIMITS.gif;
    } else if (/^video\/(mp4|webm|quicktime)$/.test(contentType)) {
      kind = 'video';
      maxBytes = SHARED_MEDIA_LIMITS.video;
    } else if (/^audio\/(webm|mp4|ogg|mpeg|wav)$/.test(contentType)) {
      kind = 'audio';
      maxBytes = SHARED_MEDIA_LIMITS.audio;
    } else {
      return chatJson(
        { error: 'formato_no_permitido', message: 'Formato no permitido. Usa JPG, PNG, WebP, GIF, MP4/WebM o audio corto (sin ejecutables ni SVG).' },
        400
      );
    }

    let bytes;
    try {
      bytes = decodeBase64(dataB64);
    } catch {
      return chatJson({ error: 'archivo_corrupto', message: 'No se pudo leer el archivo subido.' }, 400);
    }

    if (!bytes.byteLength || bytes.byteLength > maxBytes) {
      return chatJson(
        {
          error: 'archivo_demasiado_grande',
          message: `El archivo supera el límite gratuito para ${kind} (${Math.round(maxBytes / 1024)} KB).`,
        },
        413
      );
    }

    const mediaId = randomId('smed');
    const nowIso = new Date().toISOString();
    if (bytes.byteLength <= MEDIA_CHUNK_SIZE) {
      await db
        .prepare(
          `INSERT INTO shared_media (id, uploader_id, scope, scope_id, content_type, byte_size, data, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .bind(mediaId, me.id, scope, scopeId, contentType, bytes.byteLength, bytes, nowIso)
        .run();
    } else {
      const stmts = [
        db
          .prepare(
            `INSERT INTO shared_media (id, uploader_id, scope, scope_id, content_type, byte_size, data, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .bind(mediaId, me.id, scope, scopeId, contentType, bytes.byteLength, new Uint8Array(0), nowIso),
      ];
      let chunkIdx = 0;
      for (let off = 0; off < bytes.byteLength; off += MEDIA_CHUNK_SIZE) {
        const slice = bytes.slice(off, Math.min(bytes.byteLength, off + MEDIA_CHUNK_SIZE));
        stmts.push(
          db
            .prepare(
              'INSERT INTO shared_media_chunks (media_id, chunk_index, data) VALUES (?, ?, ?)'
            )
            .bind(mediaId, chunkIdx, slice)
        );
        chunkIdx += 1;
      }
      await db.batch(stmts);
    }

    return chatJson(
      {
        ok: true,
        id: mediaId,
        kind,
        url: `/api/media/${mediaId}`,
        content_type: contentType,
        byte_size: bytes.byteLength,
      },
      201
    );
  }

  // Serve shared media binary (Range-enabled for iOS Safari audio/video + chunked D1 reassembly)
  if (path.startsWith('/api/media/') && method === 'GET') {
    const mediaId = decodeURIComponent(path.slice('/api/media/'.length)).trim();
    if (!mediaId || mediaId.includes('/')) return chatJson({ error: 'invalid_media_id' }, 400);
    const row = await db
      .prepare('SELECT content_type, byte_size, data FROM shared_media WHERE id = ?')
      .bind(mediaId)
      .first();
    if (!row) return chatJson({ error: 'media_not_found' }, 404);
    let bytes = row.data instanceof Uint8Array ? row.data : new Uint8Array(row.data || 0);
    if (!bytes.byteLength && Number(row.byte_size || 0) > 0) {
      const chRes = await db
        .prepare('SELECT data FROM shared_media_chunks WHERE media_id = ? ORDER BY chunk_index ASC')
        .bind(mediaId)
        .all();
      const chunks = (chRes.results || [])
        .map((r) => (r.data instanceof Uint8Array ? r.data : new Uint8Array(r.data || 0)))
        .filter((u) => u.byteLength > 0);
      const totalLen = chunks.reduce((acc, u) => acc + u.byteLength, 0);
      if (!totalLen) return chatJson({ error: 'media_not_found' }, 404);
      bytes = new Uint8Array(totalLen);
      let off = 0;
      for (const ch of chunks) {
        bytes.set(ch, off);
        off += ch.byteLength;
      }
    }
    if (!bytes.byteLength) return chatJson({ error: 'media_not_found' }, 404);
    return buildMediaResponse(request, bytes, row.content_type || 'application/octet-stream');
  }

  return chatJson({ error: 'media_route_not_found' }, 404);
}

// ---------------------------------------------------------------------------
// 2) Comments, Threaded Replies, @ia Mentions, Piece AI Chat & Moderation
// ---------------------------------------------------------------------------

async function lookupTargetArticleOrPost(db, id) {
  const art = await db
    .prepare(
      'SELECT id, headline, category_label, source_name, source_url, summary_beats, takeaway, explainer_data FROM articles WHERE id = ?'
    )
    .bind(id)
    .first();
  if (art) return art;
  try {
    const cp = await db
      .prepare(
        `SELECT p.id, p.headline, p.category_label, p.source_url, p.summary_beats, p.takeaway,
                u.username
         FROM community_posts p
         LEFT JOIN chat_users u ON u.id = p.user_id
         WHERE p.id = ? AND p.deleted_at IS NULL`
      )
      .bind(id)
      .first();
    if (cp) {
      return {
        id: cp.id,
        headline: cp.headline,
        category_label: cp.category_label || 'Comunidad',
        source_name: cp.username ? `Comunidad · @${cp.username}` : 'Comunidad Swipe',
        source_url: cp.source_url || '',
        summary_beats: cp.summary_beats || '[]',
        takeaway: cp.takeaway || '',
        explainer_data: null,
        is_community: true,
      };
    }
  } catch {
    // community_posts not yet created
  }
  return null;
}

async function hydrateCommentsForArticle(db, articleId, viewer, sort = 'recent') {
  const blockedIds = new Set();
  if (viewer?.id) {
    const blk = await db
      .prepare('SELECT blocked_id FROM chat_blocks WHERE blocker_id = ?')
      .bind(viewer.id)
      .all();
    (blk.results || []).forEach((r) => blockedIds.add(r.blocked_id));
  }

  const rowsRes = await db
    .prepare(
      `SELECT c.id, c.article_id, c.parent_id, c.user_id, c.is_ai, c.body,
              c.attachment_json, c.sources_json, c.likes_count, c.created_at,
              u.username, u.display_name, u.avatar_type
       FROM article_comments c
       LEFT JOIN chat_users u ON u.id = c.user_id
       WHERE c.article_id = ? AND c.deleted_at IS NULL
       ORDER BY c.created_at ASC
       LIMIT 200`
    )
    .bind(articleId)
    .all();

  const likedSet = new Set();
  if (viewer?.id) {
    const lk = await db
      .prepare(
        `SELECT cl.comment_id FROM comment_likes cl
         JOIN article_comments ac ON ac.id = cl.comment_id
         WHERE ac.article_id = ? AND cl.user_id = ?`
      )
      .bind(articleId, viewer.id)
      .all();
    (lk.results || []).forEach((r) => likedSet.add(r.comment_id));
  }

  const filtered = (rowsRes.results || []).filter((r) => r.is_ai === 1 || !blockedIds.has(r.user_id));
  const dtoMap = new Map();
  const roots = [];

  for (const r of filtered) {
    const dto = {
      id: r.id,
      article_id: r.article_id,
      parent_id: r.parent_id || null,
      user_id: r.user_id || null,
      is_ai: r.is_ai === 1,
      username: r.is_ai === 1 ? 'swipe_ia' : (r.username || 'usuario'),
      display_name: r.is_ai === 1 ? 'Asistente Swipe · IA' : (r.display_name || r.username || 'Usuario'),
      avatar_url: r.is_ai === 1 ? '' : (r.avatar_type && r.user_id ? `/api/chat/avatar/${encodeURIComponent(r.user_id)}` : ''),
      body: r.body || '',
      attachment: safeJsonParse(r.attachment_json, null),
      sources: safeJsonParse(r.sources_json, []),
      likes_count: Number(r.likes_count || 0),
      liked_by_me: likedSet.has(r.id),
      is_mine: Boolean(viewer?.id && r.user_id === viewer.id && r.is_ai !== 1),
      created_at: r.created_at,
      replies: [],
    };
    dtoMap.set(dto.id, dto);
  }

  for (const dto of dtoMap.values()) {
    if (dto.parent_id && dtoMap.has(dto.parent_id)) {
      dtoMap.get(dto.parent_id).replies.push(dto);
    } else if (!dto.parent_id) {
      roots.push(dto);
    } else {
      // Parent deleted/blocked: surface gracefully as root reply
      roots.push(dto);
    }
  }

  if (sort === 'featured') {
    roots.sort((a, b) => {
      const scoreA = a.likes_count * 3 + a.replies.length * 2 + (a.is_ai ? 1 : 0);
      const scoreB = b.likes_count * 3 + b.replies.length * 2 + (b.is_ai ? 1 : 0);
      if (scoreB !== scoreA) return scoreB - scoreA;
      return b.created_at.localeCompare(a.created_at);
    });
  } else {
    roots.sort((a, b) => b.created_at.localeCompare(a.created_at));
  }

  return { comments: roots, total_count: filtered.length, flat: filtered };
}

export async function handleCommentsRequest(request, env, ctx, url) {
  const db = env?.DB;
  if (!db) return chatJson({ error: 'db_missing' }, 503);
  const path = url.pathname;
  const method = request.method.toUpperCase();

  // --- Moderation report queues disabled for all users (reports go exclusively via private email) ---
  if (path === '/api/comments/moderation/reports' && method === 'GET') {
    return chatJson({ error: 'forbidden', message: 'Los reportes de comentarios se envían solo por correo privado.' }, 403);
  }

  const modMatch = path.match(/^\/api\/comments\/moderation\/reports\/([^/]+)\/action$/);
  if (modMatch && method === 'POST') {
    return chatJson({ error: 'forbidden', message: 'Los reportes de comentarios se envían solo por correo privado.' }, 403);
  }

  // --- Comment Like / Delete / Report ---
  const likeMatch = path.match(/^\/api\/comments\/([^/]+)\/like$/);
  if (likeMatch && method === 'POST') {
    const me = await requireAuth(request, db, url);
    if (!me) return chatJson({ error: 'unauthorized', message: 'Crea una cuenta gratis para dar me gusta.' }, 401);
    const commentId = decodeURIComponent(likeMatch[1]);
    const cRow = await db.prepare('SELECT id, likes_count FROM article_comments WHERE id = ? AND deleted_at IS NULL').bind(commentId).first();
    if (!cRow) return chatJson({ error: 'not_found' }, 404);
    const existing = await db.prepare('SELECT 1 AS ok FROM comment_likes WHERE comment_id = ? AND user_id = ?').bind(commentId, me.id).first();
    if (existing) {
      await db.batch([
        db.prepare('DELETE FROM comment_likes WHERE comment_id = ? AND user_id = ?').bind(commentId, me.id),
        db.prepare('UPDATE article_comments SET likes_count = MAX(0, likes_count - 1) WHERE id = ?').bind(commentId),
      ]);
      return chatJson({ ok: true, liked: false, likes_count: Math.max(0, Number(cRow.likes_count || 0) - 1) });
    }
    await db.batch([
      db.prepare('INSERT INTO comment_likes (comment_id, user_id, created_at) VALUES (?, ?, ?)').bind(commentId, me.id, new Date().toISOString()),
      db.prepare('UPDATE article_comments SET likes_count = likes_count + 1 WHERE id = ?').bind(commentId),
    ]);
    return chatJson({ ok: true, liked: true, likes_count: Number(cRow.likes_count || 0) + 1 });
  }

  const reportMatch = path.match(/^\/api\/comments\/([^/]+)\/report$/);
  if (reportMatch && method === 'POST') {
    const me = await requireAuth(request, db, url);
    if (!me) return chatJson({ error: 'unauthorized', message: 'Inicia sesión para reportar comentarios.' }, 401);
    const allowed = await checkAndBumpResetRateLimit(db, `crep:${me.id}`, 15);
    if (!allowed) return chatJson({ error: 'rate_limit', message: 'Has enviado varios reportes seguidos.' }, 429);
    const commentId = decodeURIComponent(reportMatch[1]);
    const cRow = await db
      .prepare(
        `SELECT c.id, c.article_id, c.body, c.user_id, au.username AS author_username,
                COALESCE(a.headline, cp.headline) AS article_headline
         FROM article_comments c
         LEFT JOIN chat_users au ON au.id = c.user_id
         LEFT JOIN articles a ON a.id = c.article_id
         LEFT JOIN community_posts cp ON cp.id = c.article_id
         WHERE c.id = ? AND c.deleted_at IS NULL`
      )
      .bind(commentId)
      .first();
    if (!cRow) return chatJson({ error: 'not_found' }, 404);
    const body = await readJsonBody(request);
    const reason = String(body?.reason || 'contenido inapropiado').replace(/\s+/g, ' ').trim().slice(0, 200);
    const repId = randomId('crep');
    const createdAt = new Date().toISOString();
    await db.prepare(
      'INSERT INTO comment_reports (id, comment_id, article_id, reporter_id, reason, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
    )
      .bind(repId, commentId, cRow.article_id, me.id, reason, 'open', createdAt)
      .run();

    const spainDate = new Date(createdAt).toLocaleString('es-ES', {
      timeZone: 'Europe/Madrid',
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
    const authorLabel = cRow.author_username ? `@${cRow.author_username}` : '(desconocido)';
    const reporterLabel = me.username ? `@${me.username}` : me.id;
    const snippet = String(cRow.body || '[adjunto]').slice(0, 600);
    const pieceLabel = String(cRow.article_headline || cRow.article_id || 'pieza');
    const emailRes = await sendOwnerEmailViaResend(env, {
      subject: `[Swipe] Reporte de comentario (${authorLabel})`,
      text: [
        'Nuevo reporte de comentario en Swipe:',
        '',
        `Comentario: ${snippet}`,
        `Autor: ${authorLabel}`,
        `Reportado por: ${reporterLabel}`,
        `Motivo: ${reason}`,
        `Pieza: ${pieceLabel} (${cRow.article_id})`,
        `ID comentario: ${commentId}`,
        `ID reporte: ${repId}`,
        `Fecha (España): ${spainDate}`,
      ].join('\n'),
      html: `<div style="font-family:system-ui,-apple-system,sans-serif;max-width:560px;margin:0 auto;padding:20px;color:#181617;background:#faf8f5;border-radius:14px;border:1px solid #e4ddd5;">
        <h2 style="margin:0 0 12px;color:#ef5a6f;">Reporte de comentario</h2>
        <div style="background:#ffffff;padding:14px 16px;border-radius:10px;border:1px solid #e4ddd5;font-size:15px;line-height:1.5;margin-bottom:14px;">${escMailHtml(snippet).replace(/\n/g, '<br />')}</div>
        <p style="margin:0;font-size:13px;color:#5a524d;line-height:1.6;">
          <strong>Autor:</strong> ${escMailHtml(authorLabel)}<br />
          <strong>Reportado por:</strong> ${escMailHtml(reporterLabel)}<br />
          <strong>Motivo:</strong> ${escMailHtml(reason)}<br />
          <strong>Pieza:</strong> ${escMailHtml(pieceLabel)} (<code>${escMailHtml(cRow.article_id)}</code>)<br />
          <strong>ID comentario:</strong> <code>${escMailHtml(commentId)}</code><br />
          <strong>ID reporte:</strong> <code>${escMailHtml(repId)}</code><br />
          <strong>Fecha (España):</strong> ${escMailHtml(spainDate)}
        </p>
      </div>`,
    });

    return chatJson({ ok: true, id: repId, email_sent: Boolean(emailRes.sent), message: 'Reporte enviado. Gracias por avisar.' }, 201);
  }

  // --- Private Per-Piece AI Thread (`/api/comments/:articleId/ai`) ---
  const aiMatch = path.match(/^\/api\/comments\/([^/]+)\/ai$/);
  if (aiMatch) {
    const articleId = decodeURIComponent(aiMatch[1]);
    const identity = await resolveAiIdentity(request, db, url);
    const eff = await resolveEffectiveGeminiKey(request, db, env, identity.user);
    if (eff.isUserKey) {
      identity.dailyLimit = identity.isGuest ? AI_DAILY_LIMIT_BYOK_GUEST : AI_DAILY_LIMIT_BYOK_USER;
    }
    const dayUtc = getUtcDayKey();
    const resetLabel = getSpainResetLabel();

    if (method === 'GET') {
      const rowsRes = await db
        .prepare(
          `SELECT id, role, body, attachment_json, sources_json, created_at
           FROM comment_ai_messages
           WHERE owner_key = ? AND article_id = ?
           ORDER BY created_at ASC LIMIT 50`
        )
        .bind(identity.ownerKey, articleId)
        .all();
      const messages = (rowsRes.results || []).map((r) => ({
        id: r.id,
        role: r.role,
        body: r.body || '',
        attachment: safeJsonParse(r.attachment_json, null),
        sources: safeJsonParse(r.sources_json, []),
        created_at: r.created_at,
      }));
      return chatJson({
        ok: true,
        messages,
        usage: await buildUsagePayload(db, identity, dayUtc),
        is_guest: identity.isGuest,
      });
    }

    if (method === 'DELETE') {
      await db.prepare('DELETE FROM comment_ai_messages WHERE owner_key = ? AND article_id = ?')
        .bind(identity.ownerKey, articleId)
        .run();
      return chatJson({ ok: true });
    }

    if (method === 'POST') {
      const body = await readJsonBody(request);
      const userText = String(body?.message || '').trim().slice(0, 900);
      const userAttachment = sanitizeAttachment(body?.attachment);
      const wantAudioFlag = wantsAiAudioReply(userText, Boolean(body?.want_audio));

      if (!userText && !userAttachment) {
        return chatJson({ error: 'mensaje_vacio', message: 'Escribe una pregunta para la IA de esta pieza.' }, 400);
      }
      const safety = isDangerousText(userText);
      if (safety.blocked) return chatJson({ error: 'unsafe_content', message: safety.message }, 400);

      const used = await getUsageCount(db, identity.usageKey, dayUtc);
      if (used >= identity.dailyLimit) {
        return chatJson(
          {
            error: 'daily_limit_reached',
            limit_reached: true,
            message: identity.isGuest
              ? `Límite gratis de invitado alcanzado (${identity.dailyLimit}/día). Crea cuenta para 20/día o vuelve a las ${resetLabel}.`
              : `Has alcanzado tu límite diario de IA (${identity.dailyLimit}/${identity.dailyLimit}). Reinicio a las ${resetLabel}.`,
            usage: await buildUsagePayload(db, identity, dayUtc),
          },
          429
        );
      }

      const articleRow = await lookupTargetArticleOrPost(db, articleId);
      if (!articleRow) return chatJson({ error: 'articulo_no_encontrado' }, 404);

      const commRes = await db
        .prepare(
          `SELECT c.body, c.is_ai, u.username
           FROM article_comments c LEFT JOIN chat_users u ON u.id = c.user_id
           WHERE c.article_id = ? AND c.deleted_at IS NULL
           ORDER BY c.created_at DESC LIMIT 15`
        )
        .bind(articleId)
        .all();

      const histRes = await db
        .prepare(
          `SELECT role, body FROM comment_ai_messages
           WHERE owner_key = ? AND article_id = ?
           ORDER BY created_at DESC LIMIT 6`
        )
        .bind(identity.ownerKey, articleId)
        .all();
      const historyMsgs = [...(histRes.results || [])].reverse();

      const contextText = buildArticlePromptContext(articleRow, commRes.results || []);
      const systemInstruction =
        'Eres el Asistente IA integrado en los comentarios de una pieza de Swipe.\n' +
        'REGLAS:\n' +
        '- Habla en español cercano, claro y directo (máximo 2-3 párrafos cortos o viñetas).\n' +
        '- Conoces la noticia, su fuente verificada y los comentarios recientes mostrados abajo.\n' +
        '- Cada vez que afirmes algo de la noticia, cita la fuente al final (ej. «Fuente: ' + (articleRow.source_name || 'Fuente oficial') + '»).\n' +
        '- Si te piden resumir los comentarios, resume lo que dice la comunidad (si no hay comentarios, dilo).\n' +
        '- Si el usuario pregunta en tono de estudio, ofrece 2-3 preguntas cortas con respuesta breve.\n' +
        '- No inventes cifras ni fechas. Recuerda brevemente cuando proceda que eres una IA.';

      const effectivePrompt = userText || (userAttachment ? `El usuario compartió un adjunto (${userAttachment.kind}: ${userAttachment.label || ''}). Coméntalo en relación con esta pieza.` : '');
      const fullPrompt = `${contextText}\n\nMENSAJE DEL USUARIO:\n${effectivePrompt}`;

      let result = await callGeminiAssistantText(env, systemInstruction, historyMsgs, fullPrompt, eff.apiKey);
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
        const llama = await callWorkersAiAssistantText(env, systemInstruction, historyMsgs, fullPrompt);
        if (llama?.reply) result = { reply: llama.reply, model: llama.model, errors: result.errors };
      }

      if (!result.reply) {
        return chatJson(
          {
            error: 'ai_quota_exhausted',
            limit_reached: true,
            message: `Cuota gratuita de IA agotada por ahora. Los comentarios siguen funcionando. Reinicio a las ${resetLabel}.`,
            usage: await buildUsagePayload(db, identity, dayUtc, eff.isUserKey),
          },
          429
        );
      }

      const nowIso = new Date().toISOString();
      const asstIso = new Date(Date.now() + 10).toISOString();
      const userMsgId = randomId('caiu');
      const asstMsgId = randomId('caia');
      const sources = articleRow.source_name
        ? [{ name: articleRow.source_name, url: articleRow.source_url || '', article_id: articleRow.id }]
        : [];
      const sourcesJson = sources.length ? JSON.stringify(sources) : null;

      let aiAttachment = pickContextualAiAttachment(articleRow, effectivePrompt, { preferSourceCard: true });
      if (wantAudioFlag) {
        aiAttachment = { kind: 'audio', url: `/api/ai-audio/comment-ai/${asstMsgId}`, label: 'Respuesta con voz Gemini' };
      }

      await db.batch([
        db
          .prepare(
            `INSERT INTO comment_ai_messages (id, owner_key, article_id, role, body, attachment_json, sources_json, created_at)
             VALUES (?, ?, ?, 'user', ?, ?, NULL, ?)`
          )
          .bind(userMsgId, identity.ownerKey, articleId, userText, userAttachment ? JSON.stringify(userAttachment) : null, nowIso),
        db
          .prepare(
            `INSERT INTO comment_ai_messages (id, owner_key, article_id, role, body, attachment_json, sources_json, created_at)
             VALUES (?, ?, ?, 'assistant', ?, ?, ?, ?)`
          )
          .bind(asstMsgId, identity.ownerKey, articleId, result.reply, aiAttachment ? JSON.stringify(aiAttachment) : null, sourcesJson, asstIso),
      ]);

      await incrementUsageCount(db, identity.usageKey, dayUtc);
      if (identity.isGuest && identity.ipUsageKey) {
        await incrementUsageCount(db, identity.ipUsageKey, dayUtc);
      }

      return chatJson(
        {
          ok: true,
          user_message: { id: userMsgId, role: 'user', body: userText, attachment: userAttachment, sources: [], created_at: nowIso },
          assistant_message: {
            id: asstMsgId,
            role: 'assistant',
            body: result.reply,
            attachment: aiAttachment,
            sources,
            can_play_audio: true,
            created_at: asstIso,
          },
          usage: await buildUsagePayload(db, identity, dayUtc),
          model_used: result.model,
        },
        201
      );
    }
  }

  // --- DELETE own comment or Owner moderation delete (`/api/comments/:commentId`) ---
  const singleMatch = path.match(/^\/api\/comments\/([^/]+)$/);
  if (singleMatch && method === 'DELETE') {
    const me = await requireAuth(request, db, url);
    if (!me) return chatJson({ error: 'unauthorized' }, 401);
    const commentId = decodeURIComponent(singleMatch[1]);
    const cRow = await db.prepare('SELECT id, user_id FROM article_comments WHERE id = ? AND deleted_at IS NULL').bind(commentId).first();
    if (!cRow) return chatJson({ error: 'not_found' }, 404);
    const owner = await isRecommendationOwner(db, env, me);
    if (cRow.user_id !== me.id && !owner) {
      return chatJson({ error: 'forbidden', message: 'Solo puedes borrar tus propios comentarios.' }, 403);
    }
    await db.prepare('UPDATE article_comments SET deleted_at = ? WHERE id = ?').bind(new Date().toISOString(), commentId).run();
    return chatJson({ ok: true, id: commentId });
  }

  // --- GET / POST comments for an article (`/api/comments/:articleId`) ---
  if (singleMatch && method === 'GET') {
    const articleId = decodeURIComponent(singleMatch[1]);
    const sort = url.searchParams.get('sort') === 'featured' ? 'featured' : 'recent';
    const viewer = await requireAuth(request, db, url);
    const isOwner = viewer ? await isRecommendationOwner(db, env, viewer) : false;
    const art = await lookupTargetArticleOrPost(db, articleId);
    if (!art) return chatJson({ error: 'articulo_no_encontrado' }, 404);
    const hydrated = await hydrateCommentsForArticle(db, articleId, viewer, sort);
    return chatJson({
      ok: true,
      article: art,
      comments: hydrated.comments,
      total_count: hydrated.total_count,
      is_owner: isOwner,
    });
  }

  if (singleMatch && method === 'POST') {
    const me = await requireAuth(request, db, url);
    if (!me) {
      return chatJson({ error: 'unauthorized', message: 'Crea una cuenta gratis para comentar.' }, 401);
    }
    const allowed = await checkAndBumpResetRateLimit(db, `comm:${me.id}`, 20);
    if (!allowed) {
      return chatJson({ error: 'rate_limit', message: 'Has comentado muy rápido. Espera un momento.' }, 429);
    }
    const articleId = decodeURIComponent(singleMatch[1]);
    const articleRow = await lookupTargetArticleOrPost(db, articleId);
    if (!articleRow) return chatJson({ error: 'articulo_no_encontrado' }, 404);

    const body = await readJsonBody(request);
    if (!body) return chatJson({ error: 'json_invalido' }, 400);
    const text = String(body.body || '').trim().slice(0, 900);
    const parentRaw = body.parent_id ? String(body.parent_id).trim() : null;
    const attachment = sanitizeAttachment(body.attachment);

    if (!text && !attachment) {
      return chatJson({ error: 'comentario_vacio', message: 'Escribe un comentario o adjunta un archivo.' }, 400);
    }
    const safety = isDangerousText(text);
    if (safety.blocked) return chatJson({ error: 'unsafe_content', message: safety.message }, 400);

    // Flatten replies to 1 level deep (Instagram-style thread)
    let resolvedParentId = null;
    if (parentRaw) {
      const pRow = await db
        .prepare('SELECT id, parent_id FROM article_comments WHERE id = ? AND article_id = ? AND deleted_at IS NULL')
        .bind(parentRaw, articleId)
        .first();
      if (pRow) resolvedParentId = pRow.parent_id || pRow.id;
    }

    const commentId = randomId('cmt');
    const nowIso = new Date().toISOString();
    await db
      .prepare(
        `INSERT INTO article_comments (id, article_id, parent_id, user_id, is_ai, body, attachment_json, sources_json, likes_count, created_at)
         VALUES (?, ?, ?, ?, 0, ?, ?, NULL, 0, ?)`
      )
      .bind(commentId, articleId, resolvedParentId, me.id, text, attachment ? JSON.stringify(attachment) : null, nowIso)
      .run();

    // Optional @ia / @swipe mention -> reply directly in the thread citing the verified source!
    let aiReply = null;
    const mentionsAi = /@(?:ia|swipe|asistente)\b/i.test(text);
    if (mentionsAi) {
      const dayUtc = getUtcDayKey();
      const resetLabel = getSpainResetLabel();
      const identity = { usageKey: `usr:${me.id}`, dailyLimit: 20 };
      const used = await getUsageCount(db, identity.usageKey, dayUtc);
      const threadParentId = resolvedParentId || commentId;
      const aiId = randomId('cmtai');
      const aiIso = new Date(Date.now() + 20).toISOString();
      const sources = articleRow.source_name
        ? [{ name: articleRow.source_name, url: articleRow.source_url || '', article_id: articleRow.id }]
        : [];

      if (used >= identity.dailyLimit) {
        const msg = `Soy el Asistente IA de Swipe: ahora mismo se alcanzó tu límite diario gratuito (${identity.dailyLimit}/día). Vuelve a las ${resetLabel}; mientras tanto los comentarios siguen funcionando.`;
        await db
          .prepare(
            `INSERT INTO article_comments (id, article_id, parent_id, user_id, is_ai, body, attachment_json, sources_json, likes_count, created_at)
             VALUES (?, ?, ?, NULL, 1, ?, NULL, ?, 0, ?)`
          )
          .bind(aiId, articleId, threadParentId, msg, JSON.stringify(sources), aiIso)
          .run();
        aiReply = { id: aiId, is_ai: true, body: msg, parent_id: threadParentId, sources, created_at: aiIso };
      } else {
        const cleanMention = text.replace(/@(?:ia|swipe|asistente)\b/gi, '').trim() || 'Explícame esta pieza de forma breve.';
        const commRes = await db
          .prepare(
            `SELECT c.body, c.is_ai, u.username
             FROM article_comments c LEFT JOIN chat_users u ON u.id = c.user_id
             WHERE c.article_id = ? AND c.deleted_at IS NULL
             ORDER BY c.created_at DESC LIMIT 12`
          )
          .bind(articleId)
          .all();
        const contextText = buildArticlePromptContext(articleRow, commRes.results || []);
        const sysPrompt =
          'Eres el Asistente IA de Swipe respondiendo en un hilo público de comentarios.\n' +
          'Responde en español natural, directo y breve (máximo 3-4 frases).\n' +
          'Aclara brevemente que eres IA si es útil, cita siempre la fuente verificada («Fuente: ' + (articleRow.source_name || 'Fuente oficial') + '») y no inventes datos.';
        let effMention = await resolveEffectiveGeminiKey(request, db, env, me);
        let aiRes = await callGeminiAssistantText(env, sysPrompt, [], `${contextText}\n\nPREGUNTA DE @${me.username}:\n${cleanMention}`, effMention.apiKey);
        if (!aiRes.reply) {
          const llama = await callWorkersAiAssistantText(env, sysPrompt, [], `${contextText}\n\nPREGUNTA DE @${me.username}:\n${cleanMention}`);
          if (llama?.reply) aiRes = { reply: llama.reply, model: llama.model };
        }
        if (aiRes.reply) {
          const aiAtt = wantsAiAudioReply(cleanMention)
            ? { kind: 'audio', url: `/api/ai-audio/comment/${aiId}`, label: 'Respuesta con voz Gemini' }
            : pickContextualAiAttachment(articleRow, cleanMention, { preferSourceCard: true });
          await db
            .prepare(
              `INSERT INTO article_comments (id, article_id, parent_id, user_id, is_ai, body, attachment_json, sources_json, likes_count, created_at)
               VALUES (?, ?, ?, NULL, 1, ?, ?, ?, 0, ?)`
            )
            .bind(
              aiId,
              articleId,
              threadParentId,
              aiRes.reply,
              aiAtt ? JSON.stringify(aiAtt) : null,
              JSON.stringify(sources),
              aiIso
            )
            .run();
          await incrementUsageCount(db, identity.usageKey, dayUtc);
          aiReply = { id: aiId, is_ai: true, body: aiRes.reply, parent_id: threadParentId, attachment: aiAtt, sources, created_at: aiIso };
        }
      }
    }

    const totalRow = await db
      .prepare('SELECT COUNT(*) AS cnt FROM article_comments WHERE article_id = ? AND deleted_at IS NULL')
      .bind(articleId)
      .first();

    return chatJson(
      {
        ok: true,
        comment: {
          id: commentId,
          article_id: articleId,
          parent_id: resolvedParentId,
          user_id: me.id,
          is_ai: false,
          username: me.username,
          display_name: me.display_name,
          avatar_url: me.avatar_type ? `/api/chat/avatar/${encodeURIComponent(me.id)}` : '',
          body: text,
          attachment,
          sources: [],
          likes_count: 0,
          liked_by_me: false,
          is_mine: true,
          created_at: nowIso,
          replies: [],
        },
        ai_reply: aiReply,
        total_count: Number(totalRow?.cnt || 1),
      },
      201
    );
  }

  return chatJson({ error: 'comments_route_not_found' }, 404);
}

// ---------------------------------------------------------------------------
// 3) 100% Gemini-Only Voice Audio for AI Replies (`/api/ai-audio/:scope/:msgId`)
// ---------------------------------------------------------------------------

export async function handleAiAudioRequest(request, env, ctx, url, helpers) {
  const db = env?.DB;
  if (!db) return chatJson({ error: 'db_missing' }, 503);
  const parts = url.pathname.slice('/api/ai-audio/'.length).split('/').filter(Boolean);
  if (parts.length !== 2) return chatJson({ error: 'invalid_ai_audio_path' }, 400);
  const [scope, msgId] = [decodeURIComponent(parts[0]), decodeURIComponent(parts[1])];

  const cacheKey = `aiaudio:${scope}:${msgId}:v1`;
  const cache = caches.default;
  const cacheReq = new Request(url.toString(), { method: 'GET' });
  const cached = await cache.match(cacheReq);
  if (cached) {
    const b = new Uint8Array(await cached.arrayBuffer());
    return buildMediaResponse(request, b, cached.headers.get('Content-Type') || 'audio/wav');
  }

  if (helpers?.readD1AudioChunked) {
    const row = await helpers.readD1AudioChunked(db, cacheKey);
    if (row?.data && row.provider === 'gemini') {
      const bytes = row.data instanceof Uint8Array ? row.data : new Uint8Array(row.data);
      const resp = buildMediaResponse(request, bytes, row.content_type || 'audio/wav');
      ctx.waitUntil(cache.put(cacheReq, resp.clone()));
      return resp;
    }
  }

  // Locate AI reply text in D1
  let text = '';
  if (scope === 'comment-ai') {
    const r = await db.prepare("SELECT body FROM comment_ai_messages WHERE id = ? AND role = 'assistant'").bind(msgId).first();
    text = String(r?.body || '').trim();
  } else if (scope === 'comment') {
    const r = await db.prepare('SELECT body FROM article_comments WHERE id = ? AND is_ai = 1 AND deleted_at IS NULL').bind(msgId).first();
    text = String(r?.body || '').trim();
  } else if (scope === 'chat-ai') {
    const r = await db.prepare("SELECT body FROM ai_assistant_messages WHERE id = ? AND role = 'assistant'").bind(msgId).first();
    text = String(r?.body || '').trim();
  }

  if (!text) return chatJson({ error: 'ai_message_not_found' }, 404);
  const authUser = await requireAuth(request, db, url).catch(() => null);
  const eff = await resolveEffectiveGeminiKey(request, db, env, authUser);
  if (!eff.apiKey || typeof helpers?.synthesizeWithGeminiTts !== 'function') {
    return chatJson({ error: 'gemini_tts_unavailable', message: 'Voz Gemini no disponible ahora.' }, 503);
  }

  // Clean markdown / bullets for smooth speech (max ~600 chars to respect free tier)
  const cleanSpeech = text
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/https?:\/\/\S+/g, '')
    .replace(/[•✦✓★◈*_`#>]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 580);

  const diagErrors = [];
  const generated = await helpers.synthesizeWithGeminiTts(
    eff.apiKey,
    cleanSpeech,
    'cora',
    'clear, warm, natural Spanish assistant voice',
    diagErrors,
    'Kore'
  );
  if (!generated?.bytes) {
    const hitQuota = diagErrors.some((e) => /429|4006|quota|limit/i.test(e));
    const retryHint = hitQuota && typeof helpers?.parseGeminiRetryHint === 'function' ? helpers.parseGeminiRetryHint(diagErrors) : null;
    return chatJson(
      {
        error: hitQuota ? 'quota_exhausted' : 'audio_unavailable',
        message: hitQuota
          ? `Sin cuota de voz Gemini hoy · Reinicio ${retryHint?.reset_spain_time || '~09:00 CET'}`
          : 'Voz Gemini no disponible temporalmente.',
      },
      503
    );
  }

  if (typeof helpers?.writeD1AudioChunked === 'function') {
    ctx.waitUntil(
      helpers.writeD1AudioChunked(db, cacheKey, '__ai_audio__', scope, 'Kore', 'gemini', generated.contentType || 'audio/wav', generated.bytes, new Date().toISOString())
    );
  }
  const resp = buildMediaResponse(request, generated.bytes, generated.contentType || 'audio/wav');
  resp.headers.set('X-Swipe-Audio-Key-Source', eff.isUserKey ? 'user' : 'swipe');
  ctx.waitUntil(cache.put(cacheReq, resp.clone()));
  return resp;
}
