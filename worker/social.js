/**
 * Swipe v12.0 — Instagram-Style Social Profiles, Follows, 24h Stories & Highlights (`worker/social.js`)
 * - 100% Cloudflare D1 (`env.DB`), 0 €/mes, NO credit card, 0 npm deps
 * - Public read of profiles, follower lists, active (< 24h) stories & highlights
 * - Authenticated write (`401` for guests): edit profile, follow/unfollow, upload story,
 *   pin/create highlights (persist beyond 24h), delete own, report & block (`chat_blocks`)
 * - Owner-only moderation queue (`/api/social/moderation/reports`)
 */

import {
  buildUserAvatarUrl,
  buildUserBannerUrl,
  chatJson,
  checkAndBumpResetRateLimit,
  decodeBase64,
  detectImageContentType,
  escMailHtml,
  isRecommendationOwner,
  parseStoredSocialLinks,
  randomId,
  readJsonBody,
  requireAuth,
  sanitizeSocialLinks,
  sendOwnerEmailViaResend,
} from './chat.js';
import { isDangerousText } from './comments.js';

export const SOCIAL_INIT_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS user_follows (
    follower_id TEXT NOT NULL,
    following_id TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (follower_id, following_id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_user_follows_following ON user_follows (following_id)`,
  `CREATE TABLE IF NOT EXISTS user_stories (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    media_kind TEXT NOT NULL CHECK (media_kind IN ('image', 'video', 'gif')),
    media_url TEXT NOT NULL,
    caption TEXT NOT NULL DEFAULT '',
    duration_sec REAL,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    deleted_at TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS idx_user_stories_user ON user_stories (user_id, expires_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_user_stories_exp ON user_stories (expires_at DESC)`,
  `CREATE TABLE IF NOT EXISTS profile_highlights (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    title TEXT NOT NULL,
    cover_url TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_profile_highlights_user ON profile_highlights (user_id, created_at DESC)`,
  `CREATE TABLE IF NOT EXISTS profile_highlight_items (
    highlight_id TEXT NOT NULL,
    story_id TEXT NOT NULL,
    added_at TEXT NOT NULL,
    PRIMARY KEY (highlight_id, story_id)
  )`,
  `CREATE TABLE IF NOT EXISTS social_reports (
    id TEXT PRIMARY KEY,
    reporter_id TEXT NOT NULL,
    target_type TEXT NOT NULL CHECK (target_type IN ('story', 'profile')),
    target_id TEXT NOT NULL,
    reason TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'open',
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_social_reports_created ON social_reports (created_at DESC)`,
  `CREATE TABLE IF NOT EXISTS user_sync_state (
    user_id TEXT PRIMARY KEY,
    preferences_json TEXT NOT NULL DEFAULT '{}',
    inicio_likes_json TEXT NOT NULL DEFAULT '{}',
    community_saved_json TEXT NOT NULL DEFAULT '[]',
    updated_at TEXT NOT NULL
  )`,
];

const MAX_AVATAR_BYTES = 120 * 1024;
const MAX_BANNER_BYTES = 260 * 1024;
const MAX_HIGHLIGHT_COVER_BYTES = 120 * 1024;
const STORY_TTL_MS = 24 * 60 * 60 * 1000;

function safeJsonParse(raw, fallback = null) {
  if (!raw || typeof raw !== 'string') return fallback;
  try { return JSON.parse(raw); } catch { return fallback; }
}

function userAvatarUrl(row) {
  return buildUserAvatarUrl(row);
}

function buildHighlightCoverUrl(hl, fallbackUrl = '') {
  if (hl?.id && hl?.cover_type) {
    const ver = String(hl.cover_updated_at || '1').trim() || '1';
    return `/api/social/highlights/${encodeURIComponent(hl.id)}/cover?v=${encodeURIComponent(ver)}`;
  }
  return hl?.cover_url || fallbackUrl || '';
}

function formatUserCard(row, { followersCount = 0, followingCount = 0, postsCount = 0, isFollowing = false, hasActiveStories = false } = {}) {
  return {
    id: row.id,
    username: row.username || 'usuario',
    display_name: row.display_name || row.username || 'Usuario',
    bio: row.bio || '',
    avatar_url: userAvatarUrl(row),
    banner_url: buildUserBannerUrl(row),
    social_links: parseStoredSocialLinks(row.social_links_json),
    followers_count: Number(followersCount || 0),
    following_count: Number(followingCount || 0),
    posts_count: Number(postsCount || 0),
    is_following: Boolean(isFollowing),
    has_active_stories: Boolean(hasActiveStories),
  };
}

async function resolveProfileUser(db, idOrUsername, viewer) {
  const key = decodeURIComponent(String(idOrUsername || '')).trim();
  if (!key) return null;
  if (key === 'me') {
    if (!viewer?.id) return null;
    return db
      .prepare('SELECT id, username, display_name, bio, avatar_type, avatar_updated_at, banner_type, banner_updated_at, social_links_json, created_at FROM chat_users WHERE id = ? LIMIT 1')
      .bind(viewer.id)
      .first();
  }
  const byId = await db
    .prepare('SELECT id, username, display_name, bio, avatar_type, avatar_updated_at, banner_type, banner_updated_at, social_links_json, created_at FROM chat_users WHERE id = ? LIMIT 1')
    .bind(key)
    .first();
  if (byId) return byId;
  return db
    .prepare('SELECT id, username, display_name, bio, avatar_type, avatar_updated_at, banner_type, banner_updated_at, social_links_json, created_at FROM chat_users WHERE lower(username) = lower(?) LIMIT 1')
    .bind(key.replace(/^@/, ''))
    .first();
}

export async function handleSocialRequest(request, env, ctx, url) {
  const db = env?.DB;
  if (!db) return chatJson({ error: 'db_missing' }, 503);
  const path = url.pathname;
  const method = request.method.toUpperCase();
  const nowIso = new Date().toISOString();

  // --- Moderation report queues disabled for all users (reports go exclusively via private email) ---
  if (path === '/api/social/moderation/reports' && method === 'GET') {
    return chatJson({ error: 'forbidden', message: 'Los reportes de historias y perfiles se envían solo por correo privado.' }, 403);
  }

  const modMatch = path.match(/^\/api\/social\/moderation\/reports\/([^/]+)\/action$/);
  if (modMatch && method === 'POST') {
    return chatJson({ error: 'forbidden', message: 'Los reportes de historias y perfiles se envían solo por correo privado.' }, 403);
  }

  // --- Per-Account Cloud Sync State (`GET / PUT /api/social/sync-state`) ---
  if (path === '/api/social/sync-state') {
    const me = await requireAuth(request, db, url);
    if (!me) return chatJson({ error: 'unauthorized', message: 'Inicia sesión para sincronizar tus datos.' }, 401);

    if (method === 'GET') {
      const row = await db
        .prepare(
          'SELECT preferences_json, inicio_likes_json, community_saved_json, updated_at FROM user_sync_state WHERE user_id = ? LIMIT 1'
        )
        .bind(me.id)
        .first();
      if (!row) {
        return chatJson({
          ok: true,
          has_cloud_state: false,
          preferences: null,
          inicio_likes: {},
          community_saved: [],
          updated_at: null,
        });
      }
      const prefs = safeJsonParse(row.preferences_json, null);
      const likes = safeJsonParse(row.inicio_likes_json, {});
      const commSaved = safeJsonParse(row.community_saved_json, []);
      return chatJson({
        ok: true,
        has_cloud_state: true,
        preferences: prefs && typeof prefs === 'object' && Object.keys(prefs).length > 0 ? prefs : null,
        inicio_likes: likes && typeof likes === 'object' ? likes : {},
        community_saved: Array.isArray(commSaved) ? commSaved : [],
        updated_at: row.updated_at,
      });
    }

    if (method === 'PUT') {
      const body = await readJsonBody(request);
      if (!body || typeof body !== 'object') return chatJson({ error: 'json_invalido' }, 400);

      const prefsJson = JSON.stringify(body.preferences && typeof body.preferences === 'object' ? body.preferences : {});
      const likesJson = JSON.stringify(body.inicio_likes && typeof body.inicio_likes === 'object' ? body.inicio_likes : {});
      const savedArr = Array.isArray(body.community_saved)
        ? body.community_saved.filter((x) => typeof x === 'string' && x.length <= 120).slice(0, 500)
        : [];
      const savedJson = JSON.stringify(savedArr);

      if (prefsJson.length > 24000 || likesJson.length > 60000 || savedJson.length > 32000) {
        return chatJson({ error: 'sync_payload_too_large' }, 413);
      }

      await db
        .prepare(
          `INSERT INTO user_sync_state (user_id, preferences_json, inicio_likes_json, community_saved_json, updated_at)
           VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(user_id) DO UPDATE SET
             preferences_json = excluded.preferences_json,
             inicio_likes_json = excluded.inicio_likes_json,
             community_saved_json = excluded.community_saved_json,
             updated_at = excluded.updated_at`
        )
        .bind(me.id, prefsJson, likesJson, savedJson, nowIso)
        .run();

      return chatJson({ ok: true, updated_at: nowIso });
    }
  }

  // --- Public profile banner delivery (`GET /api/social/banner/:userId`) ---
  const bannerGetMatch = path.match(/^\/api\/social\/banner\/([^/]+)$/);
  if (bannerGetMatch && method === 'GET') {
    const uid = decodeURIComponent(bannerGetMatch[1]).trim();
    const row = await db
      .prepare('SELECT banner_data, banner_type, banner_updated_at FROM chat_users WHERE id = ? LIMIT 1')
      .bind(uid)
      .first();
    if (!row?.banner_data || !row?.banner_type) {
      return new Response(null, {
        status: 404,
        headers: { 'Cache-Control': 'no-cache, no-store, must-revalidate' },
      });
    }
    const bytes = row.banner_data instanceof Uint8Array ? row.banner_data : new Uint8Array(row.banner_data);
    const realCt = detectImageContentType(bytes, row.banner_type);
    const etag = `"bn-${String(row.banner_updated_at || '1')}-${bytes.byteLength}"`;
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

  // --- Public highlight cover delivery (`GET /api/social/highlights/:id/cover`) ---
  const hlCoverGetMatch = path.match(/^\/api\/social\/highlights\/([^/]+)\/cover$/);
  if (hlCoverGetMatch && method === 'GET') {
    const hlId = decodeURIComponent(hlCoverGetMatch[1]).trim();
    const row = await db
      .prepare('SELECT cover_data, cover_type, cover_updated_at FROM profile_highlights WHERE id = ? LIMIT 1')
      .bind(hlId)
      .first();
    if (!row?.cover_data || !row?.cover_type) {
      return new Response(null, {
        status: 404,
        headers: { 'Cache-Control': 'no-cache, no-store, must-revalidate' },
      });
    }
    const bytes = row.cover_data instanceof Uint8Array ? row.cover_data : new Uint8Array(row.cover_data);
    const realCt = detectImageContentType(bytes, row.cover_type);
    const etag = `"hlc-${String(row.cover_updated_at || '1')}-${bytes.byteLength}"`;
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

  // --- Update own profile (`PUT /api/social/profile/me`) ---
  if (path === '/api/social/profile/me' && method === 'PUT') {
    const me = await requireAuth(request, db, url);
    if (!me) return chatJson({ error: 'unauthorized', message: 'Inicia sesión para editar tu perfil.' }, 401);
    const body = await readJsonBody(request);
    if (!body) return chatJson({ error: 'json_invalido' }, 400);

    const setParts = [];
    const bindArgs = [];

    if (body.display_name !== undefined) {
      const displayName = String(body.display_name || '').replace(/\s+/g, ' ').trim().slice(0, 48);
      if (displayName.length < 2) {
        return chatJson({ error: 'nombre_corto', message: 'El nombre debe tener al menos 2 caracteres.' }, 400);
      }
      const safetyName = isDangerousText(displayName);
      if (safetyName.blocked) return chatJson({ error: 'unsafe_content', message: safetyName.message }, 400);
      setParts.push('display_name = ?');
      bindArgs.push(displayName);
    }

    if (body.bio !== undefined) {
      const bio = String(body.bio || '').replace(/\s+/g, ' ').trim().slice(0, 160);
      const safetyBio = isDangerousText(bio);
      if (safetyBio.blocked) return chatJson({ error: 'unsafe_content', message: safetyBio.message }, 400);
      setParts.push('bio = ?');
      bindArgs.push(bio);
    }

    if (body.social_links !== undefined) {
      const sanitized = sanitizeSocialLinks(body.social_links, { strict: true });
      if (!sanitized.ok) {
        return chatJson({ error: sanitized.error || 'enlace_invalido', message: sanitized.message }, 400);
      }
      const linksJson = JSON.stringify(sanitized.links);
      const safetyLinks = isDangerousText(linksJson);
      if (safetyLinks.blocked) {
        return chatJson({ error: 'unsafe_content', message: safetyLinks.message }, 400);
      }
      setParts.push('social_links_json = ?');
      bindArgs.push(linksJson);
    }

    const stamp = Date.now().toString(36);

    if (body.avatar_base64 && body.avatar_type) {
      const ct = String(body.avatar_type || '').toLowerCase().split(';')[0].trim();
      let bytes;
      try { bytes = decodeBase64(body.avatar_base64); } catch {
        return chatJson({ error: 'avatar_corrupto' }, 400);
      }
      if (!bytes.byteLength || bytes.byteLength > MAX_AVATAR_BYTES) {
        return chatJson({ error: 'avatar_grande', message: 'La foto de perfil debe pesar ≤ 120 KB.' }, 413);
      }
      const realCt = detectImageContentType(bytes, ct);
      if (!/^image\/(jpeg|png|webp)$/.test(realCt)) {
        return chatJson({ error: 'avatar_invalido', message: 'Usa JPG, PNG o WebP para tu foto de perfil.' }, 400);
      }
      setParts.push('avatar_data = ?', 'avatar_type = ?', 'avatar_updated_at = ?');
      bindArgs.push(bytes, realCt, stamp);
    }

    if (body.banner_base64 && body.banner_type) {
      const ct = String(body.banner_type || '').toLowerCase().split(';')[0].trim();
      let bytes;
      try { bytes = decodeBase64(body.banner_base64); } catch {
        return chatJson({ error: 'banner_corrupto' }, 400);
      }
      if (!bytes.byteLength || bytes.byteLength > MAX_BANNER_BYTES) {
        return chatJson({ error: 'banner_grande', message: 'El banner debe pesar ≤ 260 KB.' }, 413);
      }
      const realCt = detectImageContentType(bytes, ct);
      if (!/^image\/(jpeg|png|webp)$/.test(realCt)) {
        return chatJson({ error: 'banner_invalido', message: 'Usa JPG, PNG o WebP para el banner.' }, 400);
      }
      setParts.push('banner_data = ?', 'banner_type = ?', 'banner_updated_at = ?');
      bindArgs.push(bytes, realCt, stamp);
    } else if (body.remove_banner === true) {
      setParts.push('banner_data = NULL', 'banner_type = NULL', "banner_updated_at = ''");
    }

    if (setParts.length > 0) {
      bindArgs.push(me.id);
      await db.prepare(`UPDATE chat_users SET ${setParts.join(', ')} WHERE id = ?`).bind(...bindArgs).run();
    }

    const updated = await db
      .prepare('SELECT id, username, display_name, bio, avatar_type, avatar_updated_at, banner_type, banner_updated_at, social_links_json FROM chat_users WHERE id = ? LIMIT 1')
      .bind(me.id)
      .first();
    return chatJson({
      ok: true,
      user: {
        id: updated.id,
        username: updated.username,
        display_name: updated.display_name,
        bio: updated.bio || '',
        avatar_url: userAvatarUrl(updated),
        banner_url: buildUserBannerUrl(updated),
        social_links: parseStoredSocialLinks(updated.social_links_json),
      },
    });
  }

  // --- Creator Directory (`GET /api/social/users?q=`) ---
  if (path === '/api/social/users' && method === 'GET') {
    const viewer = await requireAuth(request, db, url);
    const q = String(url.searchParams.get('q') || '').trim().toLowerCase();
    const blockedIds = new Set();
    const followingIds = new Set();
    if (viewer?.id) {
      const [blk, flw] = await Promise.all([
        db.prepare('SELECT blocked_id FROM chat_blocks WHERE blocker_id = ?').bind(viewer.id).all(),
        db.prepare('SELECT following_id FROM user_follows WHERE follower_id = ?').bind(viewer.id).all(),
      ]);
      (blk.results || []).forEach((r) => blockedIds.add(r.blocked_id));
      (flw.results || []).forEach((r) => followingIds.add(r.following_id));
    }

    const sql = q
      ? `SELECT u.id, u.username, u.display_name, u.bio, u.avatar_type, u.avatar_updated_at,
                (SELECT COUNT(*) FROM user_follows f WHERE f.following_id = u.id) AS followers_count,
                (SELECT COUNT(*) FROM user_follows f WHERE f.follower_id = u.id) AS following_count,
                (SELECT COUNT(*) FROM community_posts p WHERE p.user_id = u.id AND p.deleted_at IS NULL) AS posts_count,
                (SELECT COUNT(*) FROM user_stories s WHERE s.user_id = u.id AND s.deleted_at IS NULL AND s.expires_at > ?) AS active_stories_count
         FROM chat_users u
         WHERE lower(u.username) LIKE ? OR lower(u.display_name) LIKE ? OR lower(COALESCE(u.bio, '')) LIKE ?
         ORDER BY posts_count DESC, followers_count DESC, u.created_at DESC
         LIMIT 40`
      : `SELECT u.id, u.username, u.display_name, u.bio, u.avatar_type, u.avatar_updated_at,
                (SELECT COUNT(*) FROM user_follows f WHERE f.following_id = u.id) AS followers_count,
                (SELECT COUNT(*) FROM user_follows f WHERE f.follower_id = u.id) AS following_count,
                (SELECT COUNT(*) FROM community_posts p WHERE p.user_id = u.id AND p.deleted_at IS NULL) AS posts_count,
                (SELECT COUNT(*) FROM user_stories s WHERE s.user_id = u.id AND s.deleted_at IS NULL AND s.expires_at > ?) AS active_stories_count
         FROM chat_users u
         ORDER BY posts_count DESC, followers_count DESC, u.created_at DESC
         LIMIT 40`;

    const likeQ = `%${q.replace(/^@/, '')}%`;
    const rowsRes = q
      ? await db.prepare(sql).bind(nowIso, likeQ, likeQ, likeQ).all()
      : await db.prepare(sql).bind(nowIso).all();
    const users = (rowsRes.results || [])
      .filter((r) => !blockedIds.has(r.id))
      .map((r) => ({
        ...formatUserCard(r, {
          followersCount: r.followers_count,
          followingCount: r.following_count,
          postsCount: r.posts_count,
          isFollowing: followingIds.has(r.id),
          hasActiveStories: Number(r.active_stories_count || 0) > 0,
        }),
        is_me: Boolean(viewer?.id && r.id === viewer.id),
      }));
    return chatJson({ ok: true, users });
  }

  // --- Followers / Following lists ---
  const ffMatch = path.match(/^\/api\/social\/profile\/([^/]+)\/(followers|following)$/);
  if (ffMatch && method === 'GET') {
    const viewer = await requireAuth(request, db, url);
    const target = await resolveProfileUser(db, ffMatch[1], viewer);
    if (!target) return chatJson({ error: 'usuario_no_encontrado' }, 404);
    const listKind = ffMatch[2];
    const followingIds = new Set();
    if (viewer?.id) {
      const flw = await db.prepare('SELECT following_id FROM user_follows WHERE follower_id = ?').bind(viewer.id).all();
      (flw.results || []).forEach((r) => followingIds.add(r.following_id));
    }
    const sql = listKind === 'followers'
      ? `SELECT u.id, u.username, u.display_name, u.bio, u.avatar_type, u.avatar_updated_at
         FROM user_follows f JOIN chat_users u ON u.id = f.follower_id
         WHERE f.following_id = ? ORDER BY f.created_at DESC LIMIT 80`
      : `SELECT u.id, u.username, u.display_name, u.bio, u.avatar_type, u.avatar_updated_at
         FROM user_follows f JOIN chat_users u ON u.id = f.following_id
         WHERE f.follower_id = ? ORDER BY f.created_at DESC LIMIT 80`;
    const rowsRes = await db.prepare(sql).bind(target.id).all();
    return chatJson({
      ok: true,
      kind: listKind,
      users: (rowsRes.results || []).map((r) => ({
        ...formatUserCard(r, { isFollowing: followingIds.has(r.id) }),
        is_me: Boolean(viewer?.id && r.id === viewer.id),
      })),
    });
  }

  // --- Full Instagram-Style Profile (`GET /api/social/profile/:idOrUsername`) ---
  const profMatch = path.match(/^\/api\/social\/profile\/([^/]+)$/);
  if (profMatch && method === 'GET') {
    const viewer = await requireAuth(request, db, url);
    const rawKey = decodeURIComponent(profMatch[1]);
    if (rawKey === 'me' && !viewer) {
      return chatJson({ error: 'unauthorized', message: 'Inicia sesión para ver tu perfil.' }, 401);
    }
    const target = await resolveProfileUser(db, rawKey, viewer);
    if (!target) return chatJson({ error: 'usuario_no_encontrado' }, 404);

    const [followersRow, followingRow, isFollowingRow, storiesRes, highlightsRes, postsRes] = await Promise.all([
      db.prepare('SELECT COUNT(*) AS cnt FROM user_follows WHERE following_id = ?').bind(target.id).first(),
      db.prepare('SELECT COUNT(*) AS cnt FROM user_follows WHERE follower_id = ?').bind(target.id).first(),
      viewer?.id && viewer.id !== target.id
        ? db.prepare('SELECT 1 AS ok FROM user_follows WHERE follower_id = ? AND following_id = ?').bind(viewer.id, target.id).first()
        : Promise.resolve(null),
      db.prepare(
        `SELECT id, user_id, media_kind, media_url, caption, duration_sec, created_at, expires_at
         FROM user_stories
         WHERE user_id = ? AND deleted_at IS NULL AND expires_at > ?
         ORDER BY created_at ASC`
      ).bind(target.id, nowIso).all(),
      db.prepare(
        `SELECT id, user_id, title, cover_url, cover_type, cover_updated_at, created_at
         FROM profile_highlights
         WHERE user_id = ?
         ORDER BY created_at DESC`
      ).bind(target.id).all(),
      db.prepare(
        `SELECT p.*, (SELECT COUNT(*) FROM article_comments c WHERE c.article_id = p.id AND c.deleted_at IS NULL) AS comment_count
         FROM community_posts p
         WHERE p.user_id = ? AND p.deleted_at IS NULL
         ORDER BY p.created_at DESC
         LIMIT 60`
      ).bind(target.id).all(),
    ]);

    const hlRows = highlightsRes.results || [];
    const highlights = [];
    for (const hl of hlRows) {
      const itemsRes = await db
        .prepare(
          `SELECT s.id, s.user_id, s.media_kind, s.media_url, s.caption, s.duration_sec, s.created_at, s.expires_at
           FROM profile_highlight_items hi
           JOIN user_stories s ON s.id = hi.story_id
           WHERE hi.highlight_id = ? AND s.deleted_at IS NULL
           ORDER BY hi.added_at ASC`
        )
        .bind(hl.id)
        .all();
      const items = itemsRes.results || [];
      highlights.push({
        id: hl.id,
        title: hl.title,
        cover_url: buildHighlightCoverUrl(hl, items[0]?.media_url || ''),
        has_custom_cover: Boolean(hl.cover_type),
        created_at: hl.created_at,
        items,
      });
    }

    const posts = (postsRes.results || []).map((r) => ({
      id: r.id,
      is_community: true,
      format: r.format === 'text' ? 'text' : 'video',
      category: r.category,
      category_label: r.category_label,
      headline: r.headline,
      summary_beats: safeJsonParse(r.summary_beats, []),
      takeaway: r.takeaway || '',
      source_url: r.source_url || '',
      source_name: `@${target.username}`,
      media_kind: r.media_kind || 'none',
      media_url: r.media_url || '',
      media_duration_sec: r.media_duration_sec ?? null,
      flashcards: safeJsonParse(r.flashcards_json, []),
      likes_count: Number(r.likes_count || 0),
      comment_count: Number(r.comment_count || 0),
      is_mine: Boolean(viewer?.id && r.user_id === viewer.id),
      created_at: r.created_at,
      author: {
        id: target.id,
        username: target.username,
        display_name: target.display_name,
        avatar_url: userAvatarUrl(target),
      },
    }));

    const activeStories = storiesRes.results || [];
    const videosCount = posts.filter((p) => p.media_kind === 'video' || p.format === 'video').length;

    return chatJson({
      ok: true,
      user: formatUserCard(target, {
        followersCount: followersRow?.cnt || 0,
        followingCount: followingRow?.cnt || 0,
        postsCount: posts.length,
        isFollowing: Boolean(isFollowingRow?.ok),
        hasActiveStories: activeStories.length > 0,
      }),
      counts: {
        posts: posts.length,
        videos: videosCount,
        followers: Number(followersRow?.cnt || 0),
        following: Number(followingRow?.cnt || 0),
      },
      is_me: Boolean(viewer?.id && viewer.id === target.id),
      is_following: Boolean(isFollowingRow?.ok),
      active_stories: activeStories,
      highlights,
      posts,
    });
  }

  // --- Follow / Unfollow (`POST /api/social/follow/:userId`) ---
  const followMatch = path.match(/^\/api\/social\/follow\/([^/]+)$/);
  if (followMatch && method === 'POST') {
    const me = await requireAuth(request, db, url);
    if (!me) return chatJson({ error: 'unauthorized', message: 'Inicia sesión para seguir a usuarios.' }, 401);
    const targetId = decodeURIComponent(followMatch[1]);
    if (targetId === me.id) return chatJson({ error: 'self_follow', message: 'No puedes seguirte a ti mismo.' }, 400);
    const target = await db.prepare('SELECT id FROM chat_users WHERE id = ? LIMIT 1').bind(targetId).first();
    if (!target) return chatJson({ error: 'usuario_no_encontrado' }, 404);

    const existing = await db
      .prepare('SELECT 1 AS ok FROM user_follows WHERE follower_id = ? AND following_id = ?')
      .bind(me.id, targetId)
      .first();

    let following = false;
    if (existing) {
      await db.prepare('DELETE FROM user_follows WHERE follower_id = ? AND following_id = ?').bind(me.id, targetId).run();
      following = false;
    } else {
      await db.prepare('INSERT INTO user_follows (follower_id, following_id, created_at) VALUES (?, ?, ?)')
        .bind(me.id, targetId, nowIso)
        .run();
      following = true;
    }

    const [followersRow, followingRow] = await Promise.all([
      db.prepare('SELECT COUNT(*) AS cnt FROM user_follows WHERE following_id = ?').bind(targetId).first(),
      db.prepare('SELECT COUNT(*) AS cnt FROM user_follows WHERE follower_id = ?').bind(targetId).first(),
    ]);
    return chatJson({
      ok: true,
      following,
      followers_count: Number(followersRow?.cnt || 0),
      following_count: Number(followingRow?.cnt || 0),
    });
  }

  // --- Active 24h Stories Feed (`GET /api/social/stories/feed`) ---
  if (path === '/api/social/stories/feed' && method === 'GET') {
    const viewer = await requireAuth(request, db, url);
    const blockedIds = new Set();
    const followingIds = new Set();
    if (viewer?.id) {
      const [blk, flw] = await Promise.all([
        db.prepare('SELECT blocked_id FROM chat_blocks WHERE blocker_id = ?').bind(viewer.id).all(),
        db.prepare('SELECT following_id FROM user_follows WHERE follower_id = ?').bind(viewer.id).all(),
      ]);
      (blk.results || []).forEach((r) => blockedIds.add(r.blocked_id));
      (flw.results || []).forEach((r) => followingIds.add(r.following_id));
    }

    const rowsRes = await db
      .prepare(
        `SELECT s.id, s.user_id, s.media_kind, s.media_url, s.caption, s.duration_sec, s.created_at, s.expires_at,
                u.username, u.display_name, u.avatar_type, u.avatar_updated_at
         FROM user_stories s
         JOIN chat_users u ON u.id = s.user_id
         WHERE s.deleted_at IS NULL AND s.expires_at > ?
         ORDER BY s.created_at ASC
         LIMIT 120`
      )
      .bind(nowIso)
      .all();

    const groupsMap = new Map();
    for (const r of rowsRes.results || []) {
      if (blockedIds.has(r.user_id)) continue;
      if (!groupsMap.has(r.user_id)) {
        groupsMap.set(r.user_id, {
          user: {
            id: r.user_id,
            username: r.username,
            display_name: r.display_name,
            avatar_url: userAvatarUrl(r),
          },
          is_me: Boolean(viewer?.id && r.user_id === viewer.id),
          is_following: followingIds.has(r.user_id),
          stories: [],
        });
      }
      groupsMap.get(r.user_id).stories.push({
        id: r.id,
        user_id: r.user_id,
        media_kind: r.media_kind,
        media_url: r.media_url,
        caption: r.caption || '',
        duration_sec: r.duration_sec ?? null,
        created_at: r.created_at,
        expires_at: r.expires_at,
      });
    }

    const groups = [...groupsMap.values()].sort((a, b) => {
      if (a.is_me !== b.is_me) return a.is_me ? -1 : 1;
      if (a.is_following !== b.is_following) return a.is_following ? -1 : 1;
      return b.stories.length - a.stories.length;
    });

    return chatJson({ ok: true, groups });
  }

  // --- Upload 24h Story (`POST /api/social/stories`) ---
  if (path === '/api/social/stories' && method === 'POST') {
    const me = await requireAuth(request, db, url);
    if (!me) return chatJson({ error: 'unauthorized', message: 'Inicia sesión para subir historias.' }, 401);
    const allowed = await checkAndBumpResetRateLimit(db, `story:${me.id}`, 15);
    if (!allowed) return chatJson({ error: 'rate_limit', message: 'Has subido muchas historias seguidas.' }, 429);

    const body = await readJsonBody(request);
    if (!body) return chatJson({ error: 'json_invalido' }, 400);
    const mediaKind = String(body.media_kind || '').trim().toLowerCase();
    const mediaUrl = String(body.media_url || '').trim();
    const caption = String(body.caption || '').replace(/\s+/g, ' ').trim().slice(0, 140);
    const durRaw = Number(body.duration_sec ?? 0);
    const durationSec = mediaKind === 'video' && durRaw > 0 ? Math.min(20, Math.round(durRaw * 10) / 10) : null;

    if (!['image', 'video', 'gif'].includes(mediaKind) || !/^\/api\/media\/[a-z0-9_-]+$/i.test(mediaUrl)) {
      return chatJson({ error: 'media_invalida', message: 'Adjunta una imagen, GIF o vídeo corto válido.' }, 400);
    }
    const safety = isDangerousText(caption);
    if (safety.blocked) return chatJson({ error: 'unsafe_content', message: safety.message }, 400);

    const storyId = randomId('sto');
    const createdMs = Date.now();
    const createdAt = new Date(createdMs).toISOString();
    const expiresAt = new Date(createdMs + STORY_TTL_MS).toISOString();

    await db.prepare(
      `INSERT INTO user_stories (id, user_id, media_kind, media_url, caption, duration_sec, created_at, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(storyId, me.id, mediaKind, mediaUrl, caption, durationSec, createdAt, expiresAt).run();

    // Optional immediate pin to new or existing highlight so it never expires after 24h
    let highlightCreated = null;
    const hlId = String(body.highlight_id || '').trim();
    const hlTitle = String(body.highlight_title || '').replace(/\s+/g, ' ').trim().slice(0, 32);
    if (hlId) {
      const ownHl = await db.prepare('SELECT id FROM profile_highlights WHERE id = ? AND user_id = ?').bind(hlId, me.id).first();
      if (ownHl) {
        await db.prepare('INSERT OR IGNORE INTO profile_highlight_items (highlight_id, story_id, added_at) VALUES (?, ?, ?)')
          .bind(hlId, storyId, createdAt).run();
      }
    } else if (hlTitle) {
      const newHlId = randomId('hl');
      await db.batch([
        db.prepare('INSERT INTO profile_highlights (id, user_id, title, cover_url, created_at) VALUES (?, ?, ?, ?, ?)')
          .bind(newHlId, me.id, hlTitle, mediaUrl, createdAt),
        db.prepare('INSERT INTO profile_highlight_items (highlight_id, story_id, added_at) VALUES (?, ?, ?)')
          .bind(newHlId, storyId, createdAt),
      ]);
      highlightCreated = { id: newHlId, title: hlTitle, cover_url: mediaUrl };
    }

    return chatJson({
      ok: true,
      story: { id: storyId, user_id: me.id, media_kind: mediaKind, media_url: mediaUrl, caption, duration_sec: durationSec, created_at: createdAt, expires_at: expiresAt },
      highlight: highlightCreated,
    }, 201);
  }

  // --- Delete own Story (`DELETE /api/social/stories/:id`) ---
  const storyDelMatch = path.match(/^\/api\/social\/stories\/([^/]+)$/);
  if (storyDelMatch && method === 'DELETE') {
    const me = await requireAuth(request, db, url);
    if (!me) return chatJson({ error: 'unauthorized' }, 401);
    const storyId = decodeURIComponent(storyDelMatch[1]);
    const sRow = await db.prepare('SELECT id, user_id FROM user_stories WHERE id = ? AND deleted_at IS NULL').bind(storyId).first();
    if (!sRow) return chatJson({ error: 'not_found' }, 404);
    const owner = await isRecommendationOwner(db, env, me);
    if (sRow.user_id !== me.id && !owner) return chatJson({ error: 'forbidden' }, 403);
    await db.batch([
      db.prepare('UPDATE user_stories SET deleted_at = ? WHERE id = ?').bind(nowIso, storyId),
      db.prepare('DELETE FROM profile_highlight_items WHERE story_id = ?').bind(storyId),
    ]);
    return chatJson({ ok: true, id: storyId });
  }

  // --- Highlights CRUD ---
  if (path === '/api/social/highlights' && method === 'POST') {
    const me = await requireAuth(request, db, url);
    if (!me) return chatJson({ error: 'unauthorized', message: 'Inicia sesión para crear destacadas.' }, 401);
    const body = await readJsonBody(request);
    const title = String(body?.title || '').replace(/\s+/g, ' ').trim().slice(0, 32);
    if (!title) return chatJson({ error: 'titulo_vacio', message: 'Escribe un nombre para la destacada.' }, 400);
    const safety = isDangerousText(title);
    if (safety.blocked) return chatJson({ error: 'unsafe_content', message: safety.message }, 400);

    const storyId = String(body?.story_id || '').trim();
    let coverUrl = '';
    if (storyId) {
      const sRow = await db.prepare('SELECT id, media_url FROM user_stories WHERE id = ? AND user_id = ? AND deleted_at IS NULL').bind(storyId, me.id).first();
      if (!sRow) return chatJson({ error: 'historia_no_encontrada', message: 'Historia no encontrada.' }, 404);
      coverUrl = sRow.media_url;
    }

    let coverBytes = null;
    let coverType = null;
    let coverUpdatedAt = '';
    if (body?.cover_base64 && body?.cover_type) {
      const ct = String(body.cover_type || '').toLowerCase().split(';')[0].trim();
      try { coverBytes = decodeBase64(body.cover_base64); } catch {
        return chatJson({ error: 'portada_corrupta', message: 'La imagen de portada no es válida.' }, 400);
      }
      if (!coverBytes.byteLength || coverBytes.byteLength > MAX_HIGHLIGHT_COVER_BYTES) {
        return chatJson({ error: 'portada_grande', message: 'La portada de destacada debe pesar ≤ 120 KB.' }, 413);
      }
      const realCt = detectImageContentType(coverBytes, ct);
      if (!/^image\/(jpeg|png|webp)$/.test(realCt)) {
        return chatJson({ error: 'portada_invalida', message: 'Usa JPG, PNG o WebP para la portada.' }, 400);
      }
      coverType = realCt;
      coverUpdatedAt = Date.now().toString(36);
    }

    const hlId = randomId('hl');
    const stmts = [
      coverType
        ? db.prepare('INSERT INTO profile_highlights (id, user_id, title, cover_url, cover_data, cover_type, cover_updated_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
            .bind(hlId, me.id, title, coverUrl, coverBytes, coverType, coverUpdatedAt, nowIso)
        : db.prepare('INSERT INTO profile_highlights (id, user_id, title, cover_url, created_at) VALUES (?, ?, ?, ?, ?)')
            .bind(hlId, me.id, title, coverUrl, nowIso),
    ];
    if (storyId) {
      stmts.push(
        db.prepare('INSERT OR IGNORE INTO profile_highlight_items (highlight_id, story_id, added_at) VALUES (?, ?, ?)')
          .bind(hlId, storyId, nowIso)
      );
    }
    await db.batch(stmts);
    const resolvedCover = buildHighlightCoverUrl({ id: hlId, cover_type: coverType, cover_updated_at: coverUpdatedAt, cover_url: coverUrl });
    return chatJson({
      ok: true,
      highlight: {
        id: hlId,
        title,
        cover_url: resolvedCover,
        has_custom_cover: Boolean(coverType),
        created_at: nowIso,
      },
    }, 201);
  }

  const hlUpdateMatch = path.match(/^\/api\/social\/highlights\/([^/]+)$/);
  if (hlUpdateMatch && method === 'PUT') {
    const me = await requireAuth(request, db, url);
    if (!me) return chatJson({ error: 'unauthorized', message: 'Inicia sesión para editar destacadas.' }, 401);
    const hlId = decodeURIComponent(hlUpdateMatch[1]);
    const hl = await db
      .prepare('SELECT id, user_id, title, cover_url, cover_type, cover_updated_at FROM profile_highlights WHERE id = ? LIMIT 1')
      .bind(hlId)
      .first();
    if (!hl) return chatJson({ error: 'not_found', message: 'Destacada no encontrada.' }, 404);
    if (hl.user_id !== me.id) return chatJson({ error: 'forbidden', message: 'Solo puedes editar tus propias destacadas.' }, 403);

    const body = await readJsonBody(request);
    if (!body) return chatJson({ error: 'json_invalido' }, 400);

    const setParts = [];
    const bindArgs = [];
    if (body.title !== undefined) {
      const nextTitle = String(body.title || '').replace(/\s+/g, ' ').trim().slice(0, 32);
      if (!nextTitle) return chatJson({ error: 'titulo_vacio', message: 'Escribe un nombre para la destacada.' }, 400);
      const safety = isDangerousText(nextTitle);
      if (safety.blocked) return chatJson({ error: 'unsafe_content', message: safety.message }, 400);
      setParts.push('title = ?');
      bindArgs.push(nextTitle);
    }

    if (body.cover_base64 && body.cover_type) {
      const ct = String(body.cover_type || '').toLowerCase().split(';')[0].trim();
      let coverBytes;
      try { coverBytes = decodeBase64(body.cover_base64); } catch {
        return chatJson({ error: 'portada_corrupta', message: 'La imagen de portada no es válida.' }, 400);
      }
      if (!coverBytes.byteLength || coverBytes.byteLength > MAX_HIGHLIGHT_COVER_BYTES) {
        return chatJson({ error: 'portada_grande', message: 'La portada debe pesar ≤ 120 KB.' }, 413);
      }
      const realCt = detectImageContentType(coverBytes, ct);
      if (!/^image\/(jpeg|png|webp)$/.test(realCt)) {
        return chatJson({ error: 'portada_invalida', message: 'Usa JPG, PNG o WebP para la portada.' }, 400);
      }
      const stamp = Date.now().toString(36);
      setParts.push('cover_data = ?', 'cover_type = ?', 'cover_updated_at = ?');
      bindArgs.push(coverBytes, realCt, stamp);
    } else if (body.remove_cover === true) {
      setParts.push('cover_data = NULL', 'cover_type = NULL', "cover_updated_at = ''");
    }

    if (setParts.length > 0) {
      bindArgs.push(hlId);
      await db.prepare(`UPDATE profile_highlights SET ${setParts.join(', ')} WHERE id = ?`).bind(...bindArgs).run();
    }

    const updatedHl = await db
      .prepare('SELECT id, title, cover_url, cover_type, cover_updated_at, created_at FROM profile_highlights WHERE id = ? LIMIT 1')
      .bind(hlId)
      .first();
    const firstItem = await db
      .prepare(
        `SELECT s.media_url
         FROM profile_highlight_items hi
         JOIN user_stories s ON s.id = hi.story_id
         WHERE hi.highlight_id = ? AND s.deleted_at IS NULL
         ORDER BY hi.added_at ASC LIMIT 1`
      )
      .bind(hlId)
      .first();
    return chatJson({
      ok: true,
      highlight: {
        id: updatedHl.id,
        title: updatedHl.title,
        cover_url: buildHighlightCoverUrl(updatedHl, firstItem?.media_url || ''),
        has_custom_cover: Boolean(updatedHl.cover_type),
        created_at: updatedHl.created_at,
      },
    });
  }

  const hlAddMatch = path.match(/^\/api\/social\/highlights\/([^/]+)\/items$/);
  if (hlAddMatch && method === 'POST') {
    const me = await requireAuth(request, db, url);
    if (!me) return chatJson({ error: 'unauthorized' }, 401);
    const hlId = decodeURIComponent(hlAddMatch[1]);
    const body = await readJsonBody(request);
    const storyId = String(body?.story_id || '').trim();
    const hl = await db.prepare('SELECT id, cover_url FROM profile_highlights WHERE id = ? AND user_id = ?').bind(hlId, me.id).first();
    if (!hl) return chatJson({ error: 'destacada_no_encontrada' }, 404);
    const sRow = await db.prepare('SELECT id, media_url FROM user_stories WHERE id = ? AND user_id = ? AND deleted_at IS NULL').bind(storyId, me.id).first();
    if (!sRow) return chatJson({ error: 'historia_no_encontrada' }, 404);
    const stmts = [
      db.prepare('INSERT OR IGNORE INTO profile_highlight_items (highlight_id, story_id, added_at) VALUES (?, ?, ?)')
        .bind(hlId, storyId, nowIso),
    ];
    if (!hl.cover_url) {
      stmts.push(db.prepare('UPDATE profile_highlights SET cover_url = ? WHERE id = ?').bind(sRow.media_url, hlId));
    }
    await db.batch(stmts);
    return chatJson({ ok: true, highlight_id: hlId, story_id: storyId });
  }

  const hlDelMatch = path.match(/^\/api\/social\/highlights\/([^/]+)$/);
  if (hlDelMatch && method === 'DELETE') {
    const me = await requireAuth(request, db, url);
    if (!me) return chatJson({ error: 'unauthorized' }, 401);
    const hlId = decodeURIComponent(hlDelMatch[1]);
    const hl = await db.prepare('SELECT id, user_id FROM profile_highlights WHERE id = ?').bind(hlId).first();
    if (!hl) return chatJson({ error: 'not_found' }, 404);
    const owner = await isRecommendationOwner(db, env, me);
    if (hl.user_id !== me.id && !owner) return chatJson({ error: 'forbidden' }, 403);
    await db.batch([
      db.prepare('DELETE FROM profile_highlight_items WHERE highlight_id = ?').bind(hlId),
      db.prepare('DELETE FROM profile_highlights WHERE id = ?').bind(hlId),
    ]);
    return chatJson({ ok: true, id: hlId });
  }

  // --- Report Story or Profile (`POST /api/social/report`) ---
  if (path === '/api/social/report' && method === 'POST') {
    const me = await requireAuth(request, db, url);
    if (!me) return chatJson({ error: 'unauthorized', message: 'Inicia sesión para reportar.' }, 401);
    const allowed = await checkAndBumpResetRateLimit(db, `srep:${me.id}`, 15);
    if (!allowed) return chatJson({ error: 'rate_limit', message: 'Has enviado varios reportes seguidos.' }, 429);
    const body = await readJsonBody(request);
    const targetType = body?.target_type === 'story' ? 'story' : body?.target_type === 'profile' ? 'profile' : '';
    const targetId = String(body?.target_id || '').trim();
    const reason = String(body?.reason || 'contenido inapropiado').replace(/\s+/g, ' ').trim().slice(0, 200);
    if (!targetType || !targetId) return chatJson({ error: 'datos_incompletos' }, 400);
    const repId = randomId('srep');
    await db.prepare(
      'INSERT INTO social_reports (id, reporter_id, target_type, target_id, reason, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
    ).bind(repId, me.id, targetType, targetId, reason, 'open', nowIso).run();

    let targetUsername = '';
    let targetDisplayName = '';
    let storyCaption = '';
    try {
      if (targetType === 'story') {
        const sRow = await db
          .prepare(
            `SELECT s.caption, u.username, u.display_name
             FROM user_stories s
             LEFT JOIN chat_users u ON u.id = s.user_id
             WHERE s.id = ? LIMIT 1`
          )
          .bind(targetId)
          .first();
        targetUsername = sRow?.username || '';
        targetDisplayName = sRow?.display_name || '';
        storyCaption = String(sRow?.caption || '').slice(0, 400);
      } else {
        const pRow = await db
          .prepare('SELECT username, display_name FROM chat_users WHERE id = ? LIMIT 1')
          .bind(targetId)
          .first();
        targetUsername = pRow?.username || '';
        targetDisplayName = pRow?.display_name || '';
      }
    } catch {
      // Proceed even if target metadata lookup fails
    }

    const spainDate = new Date(nowIso).toLocaleString('es-ES', {
      timeZone: 'Europe/Madrid',
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
    const typeLabel = targetType === 'story' ? 'historia' : 'perfil';
    const targetLabel = targetUsername ? `@${targetUsername}` : targetId;
    const reporterLabel = me.username ? `@${me.username}` : me.id;
    const emailRes = await sendOwnerEmailViaResend(env, {
      subject: `[Swipe] Reporte de ${typeLabel} (${targetLabel})`,
      text: [
        `Nuevo reporte de ${typeLabel} en Swipe:`,
        '',
        `Objetivo: ${targetLabel}${targetDisplayName ? ` (${targetDisplayName})` : ''}`,
        ...(targetType === 'story' ? [`Texto de la historia: ${storyCaption || '(sin texto)'}`] : []),
        `Reportado por: ${reporterLabel}`,
        `Motivo: ${reason}`,
        `ID objetivo: ${targetId}`,
        `ID reporte: ${repId}`,
        `Fecha (España): ${spainDate}`,
      ].join('\n'),
      html: `<div style="font-family:system-ui,-apple-system,sans-serif;max-width:560px;margin:0 auto;padding:20px;color:#181617;background:#faf8f5;border-radius:14px;border:1px solid #e4ddd5;">
        <h2 style="margin:0 0 12px;color:#ef5a6f;">Reporte de ${escMailHtml(typeLabel)}</h2>
        ${targetType === 'story' ? `<div style="background:#ffffff;padding:14px 16px;border-radius:10px;border:1px solid #e4ddd5;font-size:15px;line-height:1.5;margin-bottom:14px;">${escMailHtml(storyCaption || '(historia sin texto)').replace(/\n/g, '<br />')}</div>` : ''}
        <p style="margin:0;font-size:13px;color:#5a524d;line-height:1.6;">
          <strong>Objetivo:</strong> ${escMailHtml(targetLabel)}${targetDisplayName ? ` (${escMailHtml(targetDisplayName)})` : ''}<br />
          <strong>Reportado por:</strong> ${escMailHtml(reporterLabel)}<br />
          <strong>Motivo:</strong> ${escMailHtml(reason)}<br />
          <strong>ID objetivo:</strong> <code>${escMailHtml(targetId)}</code><br />
          <strong>ID reporte:</strong> <code>${escMailHtml(repId)}</code><br />
          <strong>Fecha (España):</strong> ${escMailHtml(spainDate)}
        </p>
      </div>`,
    });

    return chatJson({ ok: true, id: repId, email_sent: Boolean(emailRes.sent), message: 'Reporte enviado a moderación.' }, 201);
  }

  return chatJson({ error: 'social_route_not_found' }, 404);
}
