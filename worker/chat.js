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
const CHAT_MAX_VIDEO_BYTES = 700 * 1024;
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
];

function chatJson(payload, status = 200) {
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

function decodeBase64(b64) {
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

function randomId(prefix) {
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

function publicUserDto(row) {
  if (!row) return null;
  return {
    id: row.id,
    username: row.username,
    display_name: row.display_name,
    has_avatar: Boolean(row.has_avatar || row.avatar_type),
    avatar_url: row.has_avatar || row.avatar_type ? `/api/chat/avatar/${encodeURIComponent(row.id)}` : '',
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

async function requireAuth(request, db, url) {
  const rawToken = extractToken(request, url);
  if (!rawToken || rawToken.length < 24) return null;
  const tokenHash = await sha256Hex(rawToken);
  const row = await db
    .prepare(
      `SELECT u.id, u.username, u.display_name, u.email, u.avatar_type, u.allow_strangers, u.created_at,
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

async function readJsonBody(request) {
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

  await db
    .prepare(
      `INSERT INTO chat_users (id, username, display_name, email, password_hash, password_salt, allow_strangers, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 0, ?)`
    )
    .bind(userId, username, displayName, email, hashHex, saltHex, nowIso)
    .run();

  const session = await createSession(db, userId);
  return chatJson(
    {
      token: session.token,
      expires_at: session.expires_at,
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
      `SELECT id, username, display_name, email, password_hash, password_salt, avatar_type, allow_strangers, created_at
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

  const session = await createSession(db, user.id);
  return chatJson({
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
        `SELECT u.id, u.username, u.display_name, u.avatar_type, m.role, m.status, m.last_read_at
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
        .prepare('SELECT id, username, display_name, avatar_type, allow_strangers FROM chat_users WHERE id = ?')
        .bind(String(body.target_user_id))
        .first();
    } else if (body.target_username) {
      targetUser = await db
        .prepare('SELECT id, username, display_name, avatar_type, allow_strangers FROM chat_users WHERE username = ?')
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
                  m.shared_article_id, m.created_at, m.deleted_at,
                  u.username AS sender_username, u.display_name AS sender_display_name, u.avatar_type AS sender_avatar_type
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
                  m.shared_article_id, m.created_at, m.deleted_at,
                  u.username AS sender_username, u.display_name AS sender_display_name, u.avatar_type AS sender_avatar_type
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
      sender_avatar_url: m.sender_avatar_type ? `/api/chat/avatar/${encodeURIComponent(m.sender_id)}` : '',
      is_mine: isMine,
      body: m.deleted_at ? '' : m.body || '',
      media_id: m.deleted_at ? null : m.media_id || null,
      media_type: m.deleted_at ? null : m.media_type || null,
      media_url: !m.deleted_at && m.media_id ? `/api/chat/media/${encodeURIComponent(m.media_id)}` : '',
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

  if (!text && !mediaId && !sharedArticleId) {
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
        `INSERT INTO chat_messages (id, conversation_id, sender_id, body, media_id, media_type, shared_article_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .bind(msgId, convId, me.id, text || null, mediaId, mediaType, sharedArticleId, nowIso),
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
  if (!isImg && !isVid) {
    return chatJson({ error: 'formato_no_soportado', message: 'Usa JPG, PNG, WebP, GIF o vídeo MP4/WebM.' }, 400);
  }

  let bytes;
  try {
    bytes = decodeBase64(dataB64);
  } catch {
    return chatJson({ error: 'base64_invalido' }, 400);
  }

  const maxBytes = isImg ? CHAT_MAX_IMAGE_BYTES : CHAT_MAX_VIDEO_BYTES;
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

  // Public avatar delivery (safe non-sensitive image)
  if (path.startsWith('/api/chat/avatar/') && method === 'GET') {
    const uid = decodeURIComponent(path.slice('/api/chat/avatar/'.length)).trim();
    const row = await db.prepare('SELECT avatar_data, avatar_type FROM chat_users WHERE id = ?').bind(uid).first();
    if (!row?.avatar_data || !row?.avatar_type) return new Response(null, { status: 404 });
    const bytes = row.avatar_data instanceof Uint8Array ? row.avatar_data : new Uint8Array(row.avatar_data);
    return new Response(bytes, {
      status: 200,
      headers: {
        'Content-Type': row.avatar_type,
        'Cache-Control': 'private, max-age=3600',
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

  if (path === '/api/chat/me' && method === 'GET') {
    return chatJson({ user: selfUserDto(me) });
  }

  if (path === '/api/chat/me' && method === 'PATCH') {
    const body = await readJsonBody(request);
    if (!body) return chatJson({ error: 'json_invalido' }, 400);
    const displayName = body.display_name !== undefined ? String(body.display_name).trim().slice(0, 40) : me.display_name;
    const allowStrangers = body.allow_strangers !== undefined ? (body.allow_strangers ? 1 : 0) : me.allow_strangers;

    let avatarType = me.avatar_type;
    let avatarUpdated = false;
    let avatarBytes = null;
    if (body.avatar_base64 && body.avatar_type) {
      const ct = String(body.avatar_type).toLowerCase();
      if (!/^image\/(jpeg|png|webp)$/.test(ct)) {
        return chatJson({ error: 'avatar_invalido', message: 'Avatar debe ser JPG, PNG o WebP.' }, 400);
      }
      avatarBytes = decodeBase64(body.avatar_base64);
      if (avatarBytes.byteLength > CHAT_MAX_AVATAR_BYTES) {
        return chatJson({ error: 'avatar_grande', message: 'Foto de perfil máx. 120 KB.' }, 413);
      }
      avatarType = ct;
      avatarUpdated = true;
    }

    if (avatarUpdated) {
      await db
        .prepare('UPDATE chat_users SET display_name = ?, allow_strangers = ?, avatar_data = ?, avatar_type = ? WHERE id = ?')
        .bind(displayName || me.username, allowStrangers, avatarBytes, avatarType, me.id)
        .run();
    } else {
      await db
        .prepare('UPDATE chat_users SET display_name = ?, allow_strangers = ? WHERE id = ?')
        .bind(displayName || me.username, allowStrangers, me.id)
        .run();
    }

    return chatJson({
      user: selfUserDto({ ...me, display_name: displayName || me.username, allow_strangers: allowStrangers, avatar_type: avatarType }),
    });
  }

  if (path === '/api/chat/users/search' && method === 'GET') {
    const q = sanitizeUsername(url.searchParams.get('q') || '');
    if (q.length < 2) return chatJson({ users: [] });
    const rows = await db
      .prepare(
        `SELECT id, username, display_name, avatar_type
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
      const target = await db.prepare('SELECT id, username, display_name, avatar_type FROM chat_users WHERE username = ?').bind(username).first();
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
        `SELECT u.id, u.username, u.display_name, u.avatar_type, b.created_at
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

  // Reports
  if (path === '/api/chat/reports' && method === 'POST') {
    const body = await readJsonBody(request);
    const messageId = String(body?.message_id || '').trim();
    const reason = String(body?.reason || 'contenido_inapropiado').trim().slice(0, 200);
    if (!messageId) return chatJson({ error: 'mensaje_requerido' }, 400);
    const repId = randomId('rep');
    await db
      .prepare('INSERT INTO chat_reports (id, reporter_id, message_id, reason, created_at) VALUES (?, ?, ?, ?, ?)')
      .bind(repId, me.id, messageId, reason, new Date().toISOString())
      .run();
    return chatJson({ ok: true, id: repId }, 201);
  }

  return chatJson({ error: 'chat_route_not_found' }, 404);
}
