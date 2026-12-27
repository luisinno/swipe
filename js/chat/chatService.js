/* ==========================================================================
   Swipe v7.5 — Chat API Client (`js/chat/chatService.js`)
   - Token persistence (`swipe_chat_token_v1`)
   - Secure `/api/chat/*` wrapper with Bearer token
   - Client-side Canvas image compression (<= 550 KB chat, <= 120 KB avatar)
   - Short video validation (<= 700 KB, <= 8 s)
   - Smart adaptive polling (3.5s inside open Chat, 25s badge outside, 0 hidden)
   ========================================================================== */

const TOKEN_STORAGE_KEY = 'swipe_chat_token_v1';
const AI_GUEST_STORAGE_KEY = 'swipe_ai_guest_v1';
import { getUserGeminiRequestHeaders } from '../services/userAiKey.js?v=13.0';

function readOrCreateGuestId() {
  try {
    let id = localStorage.getItem(AI_GUEST_STORAGE_KEY) || '';
    if (!/^[a-zA-Z0-9_-]{8,48}$/.test(id)) {
      const rand = new Uint8Array(10);
      crypto.getRandomValues(rand);
      id = `g_${Array.from(rand).map((b) => b.toString(16).padStart(2, '0')).join('')}`;
      localStorage.setItem(AI_GUEST_STORAGE_KEY, id);
    }
    return id;
  } catch {
    return 'g_anon_fallback';
  }
}

export const CHAT_LIMITS = Object.freeze({
  avatarMaxBytes: 120 * 1024,
  imageMaxBytes: 550 * 1024,
  videoMaxBytes: 700 * 1024,
  videoMaxSeconds: 8,
  activePollMs: 3500,
  badgePollMs: 25000,
});

function readStoredToken() {
  try {
    return localStorage.getItem(TOKEN_STORAGE_KEY) || '';
  } catch {
    return '';
  }
}

function writeStoredToken(token) {
  try {
    if (token) localStorage.setItem(TOKEN_STORAGE_KEY, token);
    else localStorage.removeItem(TOKEN_STORAGE_KEY);
  } catch {
    // ignore storage errors
  }
}

function arrayBufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function blobToBase64(blob) {
  return blob.arrayBuffer().then((buf) => arrayBufferToBase64(buf));
}

function loadImageElement(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('No se pudo leer la imagen.'));
    };
    img.src = url;
  });
}

function probeVideoDuration(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const video = document.createElement('video');
    video.preload = 'metadata';
    video.muted = true;
    video.onloadedmetadata = () => {
      const dur = Number.isFinite(video.duration) ? video.duration : 0;
      URL.revokeObjectURL(url);
      resolve(dur);
    };
    video.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('No se pudo leer el vídeo.'));
    };
    video.src = url;
  });
}

export async function compressImageForChat(file, { maxBytes = CHAT_LIMITS.imageMaxBytes, maxDim = 1080 } = {}) {
  if (!file || !String(file.type || '').startsWith('image/')) {
    throw new Error('Selecciona una imagen válida (JPG, PNG o WebP).');
  }

  // Keep small animated GIFs untouched if within limit
  if (file.type === 'image/gif' && file.size <= maxBytes) {
    return {
      contentType: 'image/gif',
      base64: await blobToBase64(file),
      byteSize: file.size,
    };
  }

  const img = await loadImageElement(file);
  const scale = Math.min(1, maxDim / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
  let width = Math.max(1, Math.round((img.naturalWidth || 1) * scale));
  let height = Math.max(1, Math.round((img.naturalHeight || 1) * scale));

  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Tu navegador no permite comprimir la imagen.');

  const qualities = [0.84, 0.72, 0.6, 0.48, 0.36];
  for (let pass = 0; pass < 3; pass += 1) {
    canvas.width = width;
    canvas.height = height;
    ctx.clearRect(0, 0, width, height);
    ctx.drawImage(img, 0, 0, width, height);

    for (const q of qualities) {
      const blob = await new Promise((res) => canvas.toBlob(res, 'image/webp', q));
      if (blob && blob.type === 'image/webp' && blob.size <= maxBytes) {
        return {
          contentType: 'image/webp',
          base64: await blobToBase64(blob),
          byteSize: blob.size,
        };
      }
      const jpgBlob = await new Promise((res) => canvas.toBlob(res, 'image/jpeg', q));
      if (jpgBlob && jpgBlob.size <= maxBytes) {
        const realType = jpgBlob.type === 'image/png' || jpgBlob.type === 'image/webp' ? jpgBlob.type : 'image/jpeg';
        return {
          contentType: realType,
          base64: await blobToBase64(jpgBlob),
          byteSize: jpgBlob.size,
        };
      }
    }

    width = Math.max(240, Math.round(width * 0.74));
    height = Math.max(240, Math.round(height * 0.74));
  }

  throw new Error(`La imagen es demasiado grande (máx. ${Math.round(maxBytes / 1024)} KB).`);
}

export async function validateVideoForChat(file) {
  const ct = String(file?.type || '').toLowerCase();
  if (!/^video\/(mp4|webm|quicktime)$/.test(ct)) {
    throw new Error('Usa un vídeo corto en MP4 o WebM.');
  }
  if (file.size > CHAT_LIMITS.videoMaxBytes) {
    throw new Error(`El vídeo supera ${Math.round(CHAT_LIMITS.videoMaxBytes / 1024)} KB (límite gratuito de D1).`);
  }
  try {
    const duration = await probeVideoDuration(file);
    if (duration > CHAT_LIMITS.videoMaxSeconds + 0.5) {
      throw new Error(`El vídeo dura ${Math.round(duration)} s. Máximo ${CHAT_LIMITS.videoMaxSeconds} s en el plan gratuito.`);
    }
  } catch (err) {
    if (err?.message?.includes('Máximo')) throw err;
  }
  return {
    contentType: ct,
    base64: await blobToBase64(file),
    byteSize: file.size,
  };
}

export class ChatService {
  constructor() {
    this.token = readStoredToken();
    this.user = null;
    this.pendingRecoveryCode = '';
    this.totalUnread = 0;
    this.authListeners = new Set();
    this.unreadListeners = new Set();
    this._pollTimer = null;
    this._pollMode = 'off'; // 'off' | 'badge' | 'chat'
    this._pollHandler = null;
    this._boundVisibility = () => this._syncPolling();
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', this._boundVisibility);
    }
  }

  isAuthenticated() {
    return Boolean(this.token && this.user);
  }

  getUser() {
    return this.user;
  }

  getToken() {
    return this.token;
  }

  buildMediaUrl(mediaUrl) {
    if (!mediaUrl || !this.token) return '';
    const sep = mediaUrl.includes('?') ? '&' : '?';
    return `${mediaUrl}${sep}t=${encodeURIComponent(this.token)}`;
  }

  onAuthChange(fn) {
    this.authListeners.add(fn);
    return () => this.authListeners.delete(fn);
  }

  onUnreadChange(fn) {
    this.unreadListeners.add(fn);
    return () => this.unreadListeners.delete(fn);
  }

  _emitAuth() {
    this.authListeners.forEach((fn) => {
      try {
        fn(this.user);
      } catch {
        // ignore listener errors
      }
    });
  }

  _emitUnread(count) {
    const next = Math.max(0, Number(count) || 0);
    this.totalUnread = next;
    this.unreadListeners.forEach((fn) => {
      try {
        fn(next);
      } catch {
        // ignore listener errors
      }
    });
  }

  async _request(path, { method = 'GET', body = null, auth = true } = {}) {
    const userKeyHeaders = await getUserGeminiRequestHeaders();
    const headers = {
      Accept: 'application/json',
      'X-Swipe-Guest': readOrCreateGuestId(),
      ...userKeyHeaders,
    };
    if (body !== null) headers['Content-Type'] = 'application/json';
    if (auth && this.token) headers.Authorization = `Bearer ${this.token}`;

    const res = await fetch(path, {
      method,
      headers,
      body: body !== null ? JSON.stringify(body) : undefined,
      cache: 'no-store',
    });

    const data = await res.json().catch(() => ({}));
    if (res.status === 401 && auth && path !== '/api/chat/auth/login') {
      this._clearSession();
    }
    if (!res.ok) {
      const err = new Error(data.message || data.error || `Error ${res.status}`);
      err.status = res.status;
      err.code = data.error || 'http_error';
      throw err;
    }
    return data;
  }

  _clearSession() {
    this.token = '';
    this.user = null;
    writeStoredToken('');
    this._emitUnread(0);
    this._emitAuth();
    this._syncPolling();
  }

  async restoreSession() {
    if (!this.token) {
      this.user = null;
      this._emitAuth();
      return null;
    }
    try {
      const data = await this._request('/api/chat/me');
      this.user = data.user || null;
      if (data.pending_recovery_code) {
        this.pendingRecoveryCode = data.pending_recovery_code;
      }
      this._emitAuth();
      this.refreshUnreadCount().catch(() => {});
      return this.user;
    } catch (err) {
      // ONLY clear session on explicit HTTP 401 (invalid/expired token), never on transient network/5xx updates
      if (err?.status === 401) {
        this._clearSession();
      }
      return this.user || null;
    }
  }

  syncUserPatch(partialUser) {
    if (!partialUser || typeof partialUser !== 'object') return this.user;
    this.user = {
      ...(this.user || {}),
      ...partialUser,
      ...(partialUser.avatar_url ? { has_avatar: true } : {}),
    };
    this._emitAuth();
    return this.user;
  }

  async register({ username, display_name, email, password }) {
    const data = await this._request('/api/chat/auth/register', {
      method: 'POST',
      auth: false,
      body: { username, display_name, email, password },
    });
    this.token = data.token || '';
    this.user = data.user || null;
    if (data.recovery_code) this.pendingRecoveryCode = data.recovery_code;
    writeStoredToken(this.token);
    this._emitAuth();
    this._syncPolling();
    return this.user;
  }

  async login({ identifier, password }) {
    const data = await this._request('/api/chat/auth/login', {
      method: 'POST',
      auth: false,
      body: { identifier, password },
    });
    this.token = data.token || '';
    this.user = data.user || null;
    if (data.pending_recovery_code) this.pendingRecoveryCode = data.pending_recovery_code;
    writeStoredToken(this.token);
    this._emitAuth();
    this.refreshUnreadCount().catch(() => {});
    this._syncPolling();
    return this.user;
  }

  async confirmRecoveryCode() {
    await this._request('/api/chat/auth/confirm-recovery-code', { method: 'POST', body: {} });
    this.pendingRecoveryCode = '';
    return true;
  }

  async recoverWithCode({ identifier, recovery_code, new_password }) {
    const data = await this._request('/api/chat/auth/recover-with-code', {
      method: 'POST',
      auth: false,
      body: { identifier, recovery_code, new_password },
    });
    this.token = data.token || '';
    this.user = data.user || null;
    this.pendingRecoveryCode = data.recovery_code || '';
    writeStoredToken(this.token);
    this._emitAuth();
    this.refreshUnreadCount().catch(() => {});
    this._syncPolling();
    return data;
  }

  async forgotPassword(email) {
    return this._request('/api/chat/auth/forgot-password', {
      method: 'POST',
      auth: false,
      body: { email: String(email || '').trim() },
    });
  }

  async resetPassword({ token, new_password }) {
    const data = await this._request('/api/chat/auth/reset-password', {
      method: 'POST',
      auth: false,
      body: { token: String(token || '').trim(), new_password: String(new_password || '') },
    });
    this.token = data.token || '';
    this.user = data.user || null;
    writeStoredToken(this.token);
    this._emitAuth();
    this.refreshUnreadCount().catch(() => {});
    this._syncPolling();
    return this.user;
  }

  async logout() {
    try {
      if (this.token) {
        await this._request('/api/chat/auth/logout', { method: 'POST' });
      }
    } catch {
      // always clear local token
    }
    this._clearSession();
  }

  async updateProfile(patch) {
    const data = await this._request('/api/chat/me', { method: 'PATCH', body: patch });
    this.user = data.user || this.user;
    this._emitAuth();
    return this.user;
  }

  async searchUsers(query) {
    const q = encodeURIComponent(String(query || '').trim());
    const data = await this._request(`/api/chat/users/search?q=${q}`);
    return data.users || [];
  }

  async getConversations() {
    const data = await this._request('/api/chat/conversations');
    this._emitUnread(data.total_unread || 0);
    return data;
  }

  async refreshUnreadCount() {
    if (!this.isAuthenticated()) {
      this._emitUnread(0);
      return 0;
    }
    const data = await this.getConversations();
    return data.total_unread || 0;
  }

  async createDm({ target_user_id, target_username }) {
    return this._request('/api/chat/conversations', {
      method: 'POST',
      body: { type: 'dm', target_user_id, target_username },
    });
  }

  async createGroup({ name, member_usernames = [], member_ids = [] }) {
    return this._request('/api/chat/conversations', {
      method: 'POST',
      body: { type: 'group', name, member_usernames, member_ids },
    });
  }

  async acceptConversation(convId) {
    return this._request(`/api/chat/conversations/${encodeURIComponent(convId)}/accept`, {
      method: 'POST',
    });
  }

  async getMessages(convId, after = '') {
    const qs = after ? `?after=${encodeURIComponent(after)}` : '';
    return this._request(`/api/chat/conversations/${encodeURIComponent(convId)}/messages${qs}`);
  }

  async sendMessage(convId, payload) {
    return this._request(`/api/chat/conversations/${encodeURIComponent(convId)}/messages`, {
      method: 'POST',
      body: payload,
    });
  }

  async uploadMedia(convId, { contentType, base64 }) {
    return this._request('/api/chat/media', {
      method: 'POST',
      body: {
        conversation_id: convId,
        content_type: contentType,
        data_base64: base64,
      },
    });
  }

  async addGroupMember(convId, username) {
    return this._request(`/api/chat/conversations/${encodeURIComponent(convId)}/members`, {
      method: 'POST',
      body: { username },
    });
  }

  async removeGroupMember(convId, userId) {
    return this._request(`/api/chat/conversations/${encodeURIComponent(convId)}/members/${encodeURIComponent(userId)}`, {
      method: 'DELETE',
    });
  }

  async deleteMessage(messageId) {
    return this._request(`/api/chat/messages/${encodeURIComponent(messageId)}`, {
      method: 'DELETE',
    });
  }

  async getBlocks() {
    const data = await this._request('/api/chat/blocks');
    return data.blocks || [];
  }

  async blockUser(userId) {
    return this._request('/api/chat/blocks', {
      method: 'POST',
      body: { user_id: userId },
    });
  }

  async unblockUser(userId) {
    return this._request(`/api/chat/blocks/${encodeURIComponent(userId)}`, {
      method: 'DELETE',
    });
  }

  async reportMessage(messageId, reason = 'contenido_inapropiado') {
    return this._request('/api/chat/reports', {
      method: 'POST',
      body: { message_id: messageId, reason },
    });
  }

  async getAiMessages() {
    return this._request('/api/chat/ai/messages', { method: 'GET', auth: Boolean(this.token) });
  }

  async uploadSharedMedia({ scope = 'chat', scopeId = '', contentType, base64 }) {
    return this._request('/api/media/upload', {
      method: 'POST',
      body: {
        scope,
        scope_id: scopeId,
        content_type: contentType,
        data_base64: base64,
      },
    });
  }

  async fetchLinkPreview(rawUrl) {
    const res = await this._request('/api/media/link-preview', {
      method: 'POST',
      auth: false,
      body: { url: rawUrl },
    });
    return res.preview || null;
  }

  async sendAiMessage({ message, article_id = null, quick_action = null, attachment = null, want_audio = false }) {
    return this._request('/api/chat/ai/messages', {
      method: 'POST',
      auth: Boolean(this.token),
      body: { message, article_id, quick_action, attachment, want_audio },
    });
  }

  async clearAiHistory() {
    return this._request('/api/chat/ai/messages', { method: 'DELETE', auth: Boolean(this.token) });
  }

  async sendAiMessageStream({ message, article_id = null, attachment = null, want_audio = false, onMeta, onDelta, onDone } = {}) {
    const userKeyHeaders = await getUserGeminiRequestHeaders();
    const headers = {
      Accept: 'text/event-stream, application/json',
      'Content-Type': 'application/json',
      'X-Swipe-Guest': readOrCreateGuestId(),
      ...userKeyHeaders,
    };
    if (this.token) headers.Authorization = `Bearer ${this.token}`;

    const res = await fetch('/api/chat/ai/messages?stream=1', {
      method: 'POST',
      headers,
      body: JSON.stringify({ message, article_id, attachment, want_audio }),
      cache: 'no-store',
    });

    const ct = (res.headers.get('content-type') || '').toLowerCase();
    if (!res.ok || !ct.includes('text/event-stream') || !res.body) {
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        const err = new Error(data.message || data.error || `Error ${res.status}`);
        err.status = res.status;
        throw err;
      }
      if (data.assistant_message && typeof onDone === 'function') onDone(data);
      return data;
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = '';
    let finalPayload = null;
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      const lines = buf.split('\n');
      buf = lines.pop() || '';
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed.startsWith('data:')) continue;
        try {
          const ev = JSON.parse(trimmed.slice(5).trim());
          if (ev.type === 'meta' && typeof onMeta === 'function') onMeta(ev);
          else if (ev.type === 'delta' && typeof onDelta === 'function') onDelta(ev.text || '');
          else if (ev.type === 'done') {
            finalPayload = ev;
            if (typeof onDone === 'function') onDone(ev);
          } else if (ev.type === 'error') {
            throw new Error(ev.message || 'Error en la respuesta');
          }
        } catch (parseErr) {
          if (parseErr?.message && parseErr.message !== 'Unexpected end of JSON input') {
            throw parseErr;
          }
        }
      }
    }
    return finalPayload;
  }

  setPollingMode(mode, onTick = null) {
    this._pollMode = mode || 'off';
    if (onTick) this._pollHandler = onTick;
    this._syncPolling();
  }

  _syncPolling() {
    if (this._pollTimer) {
      clearInterval(this._pollTimer);
      this._pollTimer = null;
    }
    if (!this.isAuthenticated() || this._pollMode === 'off') return;
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;

    const intervalMs = this._pollMode === 'chat' ? CHAT_LIMITS.activePollMs : CHAT_LIMITS.badgePollMs;
    this._pollTimer = setInterval(() => {
      if (!this.isAuthenticated()) return;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      if (this._pollMode === 'chat' && typeof this._pollHandler === 'function') {
        this._pollHandler();
      } else {
        this.refreshUnreadCount().catch(() => {});
      }
    }, intervalMs);
  }
}
