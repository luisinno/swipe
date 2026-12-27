/**
 * Swipe v11.0 — Comunidad Feed (`worker/community.js`)
 * - User-created Reels-style pieces (Video/Image + optional Text Flashcards)
 * - 100% Cloudflare D1 (`env.DB`), 0 €/mes, NO credit card, 0 npm deps
 * - Public read; authenticated write (`401` for guests)
 * - Basic moderation: report, block (reuses `chat_blocks`), delete own,
 *   owner-only reports queue for Ajustes (`/api/community/moderation/reports`)
 * - Comments, likes & `@ia` re-use `worker/comments.js` (`lookupTargetArticleOrPost`)
 */

import {
  chatJson,
  checkAndBumpResetRateLimit,
  isRecommendationOwner,
  randomId,
  readJsonBody,
  requireAuth,
} from './chat.js';
import { isDangerousText } from './comments.js';

export const COMMUNITY_INIT_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS community_posts (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    format TEXT NOT NULL CHECK (format IN ('video', 'text')),
    category TEXT NOT NULL,
    category_label TEXT NOT NULL,
    headline TEXT NOT NULL,
    summary_beats TEXT NOT NULL DEFAULT '[]',
    takeaway TEXT NOT NULL DEFAULT '',
    source_url TEXT NOT NULL DEFAULT '',
    media_kind TEXT NOT NULL DEFAULT 'none' CHECK (media_kind IN ('none', 'image', 'video', 'gif')),
    media_url TEXT NOT NULL DEFAULT '',
    media_duration_sec REAL,
    flashcards_json TEXT NOT NULL DEFAULT '[]',
    likes_count INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    deleted_at TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS idx_community_posts_created ON community_posts (created_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_community_posts_cat ON community_posts (category, created_at DESC)`,
  `CREATE TABLE IF NOT EXISTS community_likes (
    post_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (post_id, user_id)
  )`,
  `CREATE TABLE IF NOT EXISTS community_reports (
    id TEXT PRIMARY KEY,
    post_id TEXT NOT NULL,
    reporter_id TEXT NOT NULL,
    reason TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'open',
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_community_reports_created ON community_reports (created_at DESC)`,
];

const COMMUNITY_CATEGORIES = {
  ia: 'IA y tecnología',
  ciencia: 'Ciencia',
  historia: 'Historia',
  geografia: 'Geografía',
  economia: 'Economía y dinero',
  psicologia: 'Psicología',
  salud: 'Salud y hábitos',
  deporte: 'Deporte',
  cine: 'Cine',
  musica: 'Música',
  idiomas: 'Idiomas',
  matematicas: 'Matemáticas',
  filosofia: 'Filosofía',
  productividad: 'Productividad',
  estudios: 'Estudios',
  curiosidades: 'Curiosidades',
};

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

function isSafeHttpsUrl(rawUrl) {
  const s = String(rawUrl || '').trim();
  if (!s) return true;
  try {
    const u = new URL(s);
    if (u.protocol !== 'https:') return false;
    if (PRIVATE_HOST_RE.test(u.hostname)) return false;
    if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(u.hostname)) return false;
    if (FORBIDDEN_URL_EXT_RE.test(u.pathname)) return false;
    return true;
  } catch {
    return false;
  }
}

function sanitizeMediaRef(raw) {
  if (!raw || typeof raw !== 'object') return { kind: 'none', url: '', durationSec: null };
  const kind = String(raw.kind || 'none').trim().toLowerCase();
  const url = String(raw.url || '').trim();
  if (kind === 'none' || !url) return { kind: 'none', url: '', durationSec: null };
  if (!['image', 'video', 'gif'].includes(kind)) return null;
  if (!/^\/api\/media\/[a-z0-9_-]+$/i.test(url)) return null;
  const durRaw = Number(raw.duration_sec ?? raw.durationSec ?? 0);
  const durationSec = kind === 'video' && durRaw > 0 ? Math.min(20, Math.round(durRaw * 10) / 10) : null;
  return { kind, url, durationSec };
}

function sanitizeFlashcards(rawList) {
  if (!Array.isArray(rawList)) return [];
  const out = [];
  for (let i = 0; i < rawList.length && out.length < 5; i += 1) {
    const fc = rawList[i];
    if (!fc || typeof fc !== 'object') continue;
    const front = String(fc.front || '').replace(/\s+/g, ' ').trim().slice(0, 180);
    const back = String(fc.back || '').replace(/\s+/g, ' ').trim().slice(0, 320);
    const tag = String(fc.tag || 'Clave').replace(/\s+/g, ' ').trim().slice(0, 28) || 'Clave';
    if (!front || !back) continue;
    out.push({ id: `cfc_${i + 1}`, tag, front, back });
  }
  return out;
}

function buildPostDto(row, { viewer, likedSet, commentCountMap }) {
  const beats = safeJsonParse(row.summary_beats, []);
  const flashcards = safeJsonParse(row.flashcards_json, []);
  const username = row.username || 'usuario';
  return {
    id: row.id,
    is_community: true,
    format: row.format === 'text' ? 'text' : 'video',
    category: row.category || 'curiosidades',
    category_label: row.category_label || COMMUNITY_CATEGORIES[row.category] || 'Comunidad',
    headline: row.headline || '',
    summary_beats: Array.isArray(beats) ? beats : [],
    takeaway: row.takeaway || '',
    source_url: row.source_url || '',
    source_name: `@${username}`,
    media_kind: row.media_kind || 'none',
    media_url: row.media_url || '',
    media_duration_sec: row.media_duration_sec ?? null,
    flashcards: Array.isArray(flashcards) ? flashcards : [],
    likes_count: Number(row.likes_count || 0),
    liked_by_me: likedSet.has(row.id),
    comment_count: Number(commentCountMap.get(row.id) || 0),
    is_mine: Boolean(viewer?.id && row.user_id === viewer.id),
    created_at: row.created_at,
    author: {
      id: row.user_id,
      username,
      display_name: row.display_name || username,
      avatar_url: row.avatar_type ? `/api/chat/avatar/${encodeURIComponent(row.user_id)}` : '',
    },
  };
}

export async function handleCommunityRequest(request, env, ctx, url) {
  const db = env?.DB;
  if (!db) return chatJson({ error: 'db_missing' }, 503);
  const path = url.pathname;
  const method = request.method.toUpperCase();

  // --- Owner-only moderation reports ---
  if (path === '/api/community/moderation/reports' && method === 'GET') {
    const me = await requireAuth(request, db, url);
    if (!me) return chatJson({ error: 'unauthorized', is_owner: false }, 401);
    const owner = await isRecommendationOwner(db, env, me);
    if (!owner) return chatJson({ error: 'forbidden', is_owner: false }, 403);
    const rowsRes = await db
      .prepare(
        `SELECT r.id, r.post_id, r.reporter_id, r.reason, r.status, r.created_at,
                p.headline AS post_headline, p.format AS post_format, p.media_kind, p.media_url,
                p.user_id AS author_id, au.username AS author_username, ru.username AS reporter_username
         FROM community_reports r
         LEFT JOIN community_posts p ON p.id = r.post_id
         LEFT JOIN chat_users au ON au.id = p.user_id
         LEFT JOIN chat_users ru ON ru.id = r.reporter_id
         WHERE r.status = 'open'
         ORDER BY r.created_at DESC
         LIMIT 50`
      )
      .all();
    return chatJson({ ok: true, is_owner: true, reports: rowsRes.results || [] });
  }

  const modMatch = path.match(/^\/api\/community\/moderation\/reports\/([^/]+)\/action$/);
  if (modMatch && method === 'POST') {
    const me = await requireAuth(request, db, url);
    if (!me) return chatJson({ error: 'unauthorized', is_owner: false }, 401);
    const owner = await isRecommendationOwner(db, env, me);
    if (!owner) return chatJson({ error: 'forbidden', is_owner: false }, 403);
    const reportId = decodeURIComponent(modMatch[1]);
    const body = await readJsonBody(request);
    const action = String(body?.action || '').trim();
    const rep = await db
      .prepare('SELECT id, post_id FROM community_reports WHERE id = ?')
      .bind(reportId)
      .first();
    if (!rep) return chatJson({ error: 'reporte_no_encontrado' }, 404);

    if (action === 'delete_post') {
      const nowIso = new Date().toISOString();
      await db.batch([
        db.prepare('UPDATE community_posts SET deleted_at = ? WHERE id = ?').bind(nowIso, rep.post_id),
        db.prepare('UPDATE community_reports SET status = ? WHERE post_id = ?').bind('resolved_deleted', rep.post_id),
      ]);
      return chatJson({ ok: true, action: 'delete_post' });
    }
    if (action === 'block_user') {
      const pRow = await db.prepare('SELECT user_id FROM community_posts WHERE id = ?').bind(rep.post_id).first();
      if (pRow?.user_id && pRow.user_id !== me.id) {
        await db
          .prepare('INSERT OR IGNORE INTO chat_blocks (blocker_id, blocked_id, created_at) VALUES (?, ?, ?)')
          .bind(me.id, pRow.user_id, new Date().toISOString())
          .run();
      }
      await db.prepare('UPDATE community_reports SET status = ? WHERE id = ?').bind('resolved_blocked', reportId).run();
      return chatJson({ ok: true, action: 'block_user' });
    }
    if (action === 'dismiss') {
      await db.prepare('UPDATE community_reports SET status = ? WHERE id = ?').bind('dismissed', reportId).run();
      return chatJson({ ok: true, action: 'dismiss' });
    }
    return chatJson({ error: 'accion_invalida' }, 400);
  }

  // --- GET /api/community/feed ---
  if (path === '/api/community/feed' && method === 'GET') {
    const viewer = await requireAuth(request, db, url);
    const limit = Math.min(30, Math.max(1, Number.parseInt(url.searchParams.get('limit') || '10', 10) || 10));
    const offset = Math.max(0, Number.parseInt(url.searchParams.get('cursor') || '0', 10) || 0);
    const category = String(url.searchParams.get('category') || '').trim().toLowerCase();
    const filter = String(url.searchParams.get('filter') || '').trim().toLowerCase();
    const authorId = String(url.searchParams.get('author_id') || '').trim();
    const searchQ = String(url.searchParams.get('q') || '').trim().toLowerCase();

    const blockedIds = new Set();
    const followingIds = new Set();
    if (viewer?.id) {
      const [blk, flw] = await Promise.all([
        db.prepare('SELECT blocked_id FROM chat_blocks WHERE blocker_id = ?').bind(viewer.id).all(),
        filter === 'following'
          ? db.prepare('SELECT following_id FROM user_follows WHERE follower_id = ?').bind(viewer.id).all()
          : Promise.resolve({ results: [] }),
      ]);
      (blk.results || []).forEach((r) => blockedIds.add(r.blocked_id));
      (flw.results || []).forEach((r) => followingIds.add(r.following_id));
    }

    if (filter === 'following' && (!viewer?.id || followingIds.size === 0)) {
      return chatJson({ ok: true, items: [], next_cursor: null, has_more: false, total_count: 0 });
    }

    const where = ['p.deleted_at IS NULL'];
    const binds = [];
    if (category && COMMUNITY_CATEGORIES[category]) {
      where.push('p.category = ?');
      binds.push(category);
    }
    if (authorId) {
      where.push('p.user_id = ?');
      binds.push(authorId);
    }
    if (searchQ) {
      const likeQ = `%${searchQ.replace(/^@/, '')}%`;
      where.push('(lower(p.headline) LIKE ? OR lower(p.summary_beats) LIKE ? OR lower(p.takeaway) LIKE ? OR lower(p.category_label) LIKE ? OR lower(u.username) LIKE ? OR lower(u.display_name) LIKE ?)');
      binds.push(likeQ, likeQ, likeQ, likeQ, likeQ, likeQ);
    }
    if (filter === 'following' && followingIds.size > 0) {
      const ids = [...followingIds];
      where.push(`p.user_id IN (${ids.map(() => '?').join(',')})`);
      binds.push(...ids);
    }

    const sql = `SELECT p.*, u.username, u.display_name, u.avatar_type
       FROM community_posts p
       LEFT JOIN chat_users u ON u.id = p.user_id
       WHERE ${where.join(' AND ')}
       ORDER BY p.created_at DESC
       LIMIT ? OFFSET ?`;

    const rowsRes = await db.prepare(sql).bind(...binds, limit + 10, offset).all();
    const allRows = (rowsRes.results || []).filter((r) => !blockedIds.has(r.user_id));
    const pageRows = allRows.slice(0, limit);
    const hasMore = allRows.length > limit;

    const likedSet = new Set();
    const commentCountMap = new Map();
    if (pageRows.length > 0) {
      const ids = pageRows.map((r) => r.id);
      const placeholders = ids.map(() => '?').join(',');
      if (viewer?.id) {
        const lk = await db
          .prepare(`SELECT post_id FROM community_likes WHERE user_id = ? AND post_id IN (${placeholders})`)
          .bind(viewer.id, ...ids)
          .all();
        (lk.results || []).forEach((r) => likedSet.add(r.post_id));
      }
      const cc = await db
        .prepare(
          `SELECT article_id, COUNT(*) AS cnt
           FROM article_comments
           WHERE deleted_at IS NULL AND article_id IN (${placeholders})
           GROUP BY article_id`
        )
        .bind(...ids)
        .all();
      (cc.results || []).forEach((r) => commentCountMap.set(r.article_id, Number(r.cnt || 0)));
    }

    const totalRow = await db
      .prepare('SELECT COUNT(*) AS cnt FROM community_posts WHERE deleted_at IS NULL')
      .first();

    return chatJson({
      ok: true,
      items: pageRows.map((r) => buildPostDto(r, { viewer, likedSet, commentCountMap })),
      next_cursor: hasMore ? String(offset + pageRows.length) : null,
      has_more: hasMore,
      total_count: Number(totalRow?.cnt || 0),
    });
  }

  // --- POST /api/community/posts ---
  if (path === '/api/community/posts' && method === 'POST') {
    const me = await requireAuth(request, db, url);
    if (!me) {
      return chatJson({ error: 'unauthorized', message: 'Inicia sesión o crea una cuenta gratis para publicar en Comunidad.' }, 401);
    }
    const allowed = await checkAndBumpResetRateLimit(db, `cpost:${me.id}`, 12);
    if (!allowed) {
      return chatJson({ error: 'rate_limit', message: 'Has publicado varias piezas seguidas. Espera un momento.' }, 429);
    }

    const body = await readJsonBody(request);
    if (!body) return chatJson({ error: 'json_invalido' }, 400);

    const format = body.format === 'text' ? 'text' : 'video';
    const category = COMMUNITY_CATEGORIES[body.category] ? body.category : 'curiosidades';
    const categoryLabel = COMMUNITY_CATEGORIES[category];
    const headline = String(body.headline || '').replace(/\s+/g, ' ').trim().slice(0, 120);
    const takeaway = String(body.takeaway || '').replace(/\s+/g, ' ').trim().slice(0, 220);
    const sourceUrl = String(body.source_url || '').trim().slice(0, 420);

    let beats = [];
    if (Array.isArray(body.summary_beats)) {
      beats = body.summary_beats
        .map((b) => String(b || '').replace(/\s+/g, ' ').trim().slice(0, 260))
        .filter(Boolean)
        .slice(0, 5);
    } else if (typeof body.summary === 'string') {
      beats = body.summary
        .split(/\n+/)
        .map((b) => b.replace(/\s+/g, ' ').trim().slice(0, 260))
        .filter(Boolean)
        .slice(0, 5);
    }

    if (headline.length < 4) {
      return chatJson({ error: 'titular_corto', message: 'Escribe un titular claro (mínimo 4 caracteres).' }, 400);
    }
    if (!beats.length) {
      return chatJson({ error: 'resumen_vacio', message: 'Añade al menos un punto de explicación o resumen.' }, 400);
    }
    if (sourceUrl && !isSafeHttpsUrl(sourceUrl)) {
      return chatJson({ error: 'enlace_no_permitido', message: 'El enlace de fuente debe ser una URL pública https:// segura (sin ejecutables).' }, 400);
    }

    const mediaRef = sanitizeMediaRef(body.media);
    if (!mediaRef) {
      return chatJson({ error: 'media_invalida', message: 'El archivo adjunto no es válido. Súbelo desde Swipe.' }, 400);
    }

    const flashcards = sanitizeFlashcards(body.flashcards);
    const combinedText = [
      headline,
      takeaway,
      sourceUrl,
      ...beats,
      ...flashcards.flatMap((c) => [c.front, c.back]),
    ].join(' ');
    const safety = isDangerousText(combinedText);
    if (safety.blocked) {
      return chatJson({ error: 'unsafe_content', message: safety.message }, 400);
    }

    const postId = randomId('cmp');
    const nowIso = new Date().toISOString();
    await db
      .prepare(
        `INSERT INTO community_posts
          (id, user_id, format, category, category_label, headline, summary_beats, takeaway, source_url, media_kind, media_url, media_duration_sec, flashcards_json, likes_count, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`
      )
      .bind(
        postId,
        me.id,
        format,
        category,
        categoryLabel,
        headline,
        JSON.stringify(beats),
        takeaway,
        sourceUrl,
        mediaRef.kind,
        mediaRef.url,
        mediaRef.durationSec,
        JSON.stringify(flashcards),
        nowIso
      )
      .run();

    const postDto = buildPostDto(
      {
        id: postId,
        user_id: me.id,
        format,
        category,
        category_label: categoryLabel,
        headline,
        summary_beats: JSON.stringify(beats),
        takeaway,
        source_url: sourceUrl,
        media_kind: mediaRef.kind,
        media_url: mediaRef.url,
        media_duration_sec: mediaRef.durationSec,
        flashcards_json: JSON.stringify(flashcards),
        likes_count: 0,
        created_at: nowIso,
        username: me.username,
        display_name: me.display_name,
        avatar_type: me.avatar_type,
      },
      { viewer: me, likedSet: new Set(), commentCountMap: new Map() }
    );

    return chatJson({ ok: true, item: postDto }, 201);
  }

  // --- POST /api/community/posts/:id/like ---
  const likeMatch = path.match(/^\/api\/community\/posts\/([^/]+)\/like$/);
  if (likeMatch && method === 'POST') {
    const me = await requireAuth(request, db, url);
    if (!me) return chatJson({ error: 'unauthorized', message: 'Crea una cuenta gratis para dar me gusta.' }, 401);
    const postId = decodeURIComponent(likeMatch[1]);
    const pRow = await db
      .prepare('SELECT id, likes_count FROM community_posts WHERE id = ? AND deleted_at IS NULL')
      .bind(postId)
      .first();
    if (!pRow) return chatJson({ error: 'not_found' }, 404);
    const existing = await db
      .prepare('SELECT 1 AS ok FROM community_likes WHERE post_id = ? AND user_id = ?')
      .bind(postId, me.id)
      .first();
    if (existing) {
      await db.batch([
        db.prepare('DELETE FROM community_likes WHERE post_id = ? AND user_id = ?').bind(postId, me.id),
        db.prepare('UPDATE community_posts SET likes_count = MAX(0, likes_count - 1) WHERE id = ?').bind(postId),
      ]);
      return chatJson({ ok: true, liked: false, likes_count: Math.max(0, Number(pRow.likes_count || 0) - 1) });
    }
    await db.batch([
      db.prepare('INSERT INTO community_likes (post_id, user_id, created_at) VALUES (?, ?, ?)').bind(postId, me.id, new Date().toISOString()),
      db.prepare('UPDATE community_posts SET likes_count = likes_count + 1 WHERE id = ?').bind(postId),
    ]);
    return chatJson({ ok: true, liked: true, likes_count: Number(pRow.likes_count || 0) + 1 });
  }

  // --- POST /api/community/posts/:id/report ---
  const reportMatch = path.match(/^\/api\/community\/posts\/([^/]+)\/report$/);
  if (reportMatch && method === 'POST') {
    const me = await requireAuth(request, db, url);
    if (!me) return chatJson({ error: 'unauthorized', message: 'Inicia sesión para reportar piezas.' }, 401);
    const allowed = await checkAndBumpResetRateLimit(db, `cprep:${me.id}`, 15);
    if (!allowed) return chatJson({ error: 'rate_limit', message: 'Has enviado varios reportes seguidos.' }, 429);
    const postId = decodeURIComponent(reportMatch[1]);
    const pRow = await db
      .prepare('SELECT id FROM community_posts WHERE id = ? AND deleted_at IS NULL')
      .bind(postId)
      .first();
    if (!pRow) return chatJson({ error: 'not_found' }, 404);
    const body = await readJsonBody(request);
    const reason = String(body?.reason || 'contenido inapropiado').replace(/\s+/g, ' ').trim().slice(0, 200);
    const repId = randomId('cprep');
    await db
      .prepare(
        'INSERT INTO community_reports (id, post_id, reporter_id, reason, status, created_at) VALUES (?, ?, ?, ?, ?, ?)'
      )
      .bind(repId, postId, me.id, reason, 'open', new Date().toISOString())
      .run();
    return chatJson({ ok: true, id: repId, message: 'Reporte enviado a moderación. Gracias.' }, 201);
  }

  // --- DELETE /api/community/posts/:id ---
  const singleMatch = path.match(/^\/api\/community\/posts\/([^/]+)$/);
  if (singleMatch && method === 'DELETE') {
    const me = await requireAuth(request, db, url);
    if (!me) return chatJson({ error: 'unauthorized' }, 401);
    const postId = decodeURIComponent(singleMatch[1]);
    const pRow = await db
      .prepare('SELECT id, user_id FROM community_posts WHERE id = ? AND deleted_at IS NULL')
      .bind(postId)
      .first();
    if (!pRow) return chatJson({ error: 'not_found' }, 404);
    const owner = await isRecommendationOwner(db, env, me);
    if (pRow.user_id !== me.id && !owner) {
      return chatJson({ error: 'forbidden', message: 'Solo puedes borrar tus propias piezas.' }, 403);
    }
    await db
      .prepare('UPDATE community_posts SET deleted_at = ? WHERE id = ?')
      .bind(new Date().toISOString(), postId)
      .run();
    return chatJson({ ok: true, id: postId });
  }

  return chatJson({ error: 'community_route_not_found' }, 404);
}
