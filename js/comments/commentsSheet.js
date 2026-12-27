/* ==========================================================================
   Swipe v10.0 — Instagram-Style Comments Sheet & Per-Piece AI Chat
   - Public read of threaded comments; login invite for guests (non-blocking)
   - Authenticated write with rich multimedia: Image/Video, Audio recorder,
     GIFs, Stickers, Emojis, HTTPS Link Previews + `@ia` thread mentions
   - Private «Preguntar a la IA» tab inside every piece (knows piece + source + comments)
   - Live PII warning (email, phone, password) & dangerous link block
   - 1-tap Gemini-only audio player on AI replies (zero robotic fallback)
   ========================================================================== */

import {
  SWIPE_EMOJIS,
  SWIPE_GIFS,
  SWIPE_STICKERS,
  createVoiceRecorder,
  extractFirstHttpsUrl,
  openMediaLightbox,
  renderRichAttachmentHtml,
  scanTextSafety,
  validateAndPrepareFile,
} from '../media/mediaCatalog.js?v=13.6';
import { getUserGeminiRequestHeaders } from '../services/userAiKey.js?v=13.0';

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function relativeTimeEs(iso) {
  if (!iso) return '';
  const ts = new Date(iso).getTime();
  if (!Number.isFinite(ts)) return '';
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return 'ahora';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)} min`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)} h`;
  return `${Math.floor(diffSec / 86400)} d`;
}

function renderAvatar(url, label, isAi = false) {
  if (isAi) {
    return '<span class="cmt-avatar cmt-avatar--ai" aria-hidden="true">✦</span>';
  }
  if (url) {
    return `<img src="${esc(url)}" alt="${esc(label)}" class="cmt-avatar" loading="lazy" />`;
  }
  const init = String(label || '?').replace(/^@/, '').trim().slice(0, 1).toUpperCase() || '?';
  return `<span class="cmt-avatar cmt-avatar--fallback" aria-hidden="true">${esc(init)}</span>`;
}

function formatAiText(raw) {
  return esc(raw || '')
    .replace(/^\s*[\*\-]\s+/gm, '• ')
    .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
    .replace(/\*(?=\s|$)/g, '')
    .replace(/\n/g, '<br />');
}

export class CommentsSheet {
  constructor(chatService, { onOpenAuth, onToast, onCountChange } = {}) {
    this.chatService = chatService;
    this.onOpenAuth = typeof onOpenAuth === 'function' ? onOpenAuth : () => {};
    this.onToast = typeof onToast === 'function' ? onToast : () => {};
    this.onCountChange = typeof onCountChange === 'function' ? onCountChange : () => {};

    this.root = null;
    this.isOpen = false;
    this.item = null;
    this.tab = 'comments'; // 'comments' | 'ai'
    this.sort = 'recent'; // 'recent' | 'featured'
    this.comments = [];
    this.totalCount = 0;
    this.isOwner = false;
    this.loadingComments = false;
    this.replyTo = null; // { id, username }

    this.aiMessages = [];
    this.aiUsage = null;
    this.loadingAi = false;
    this.aiBusy = false;

    this.pendingAttachment = null; // local prepared file or sticker/gif/link
    this.pickerTab = ''; // '' | 'gif' | 'sticker' | 'emoji' | 'link'
    this.piiWarning = '';
    this.composerError = '';
    this.isSending = false;
    this.recordingSec = 0;
    this.activeAudioEl = null;

    this.recorder = createVoiceRecorder({
      onTick: (secs) => {
        this.recordingSec = secs;
        const t = this.root?.querySelector('#cmt-rec-timer');
        if (t) t.textContent = `${secs} s`;
      },
      onStop: (clip) => {
        this.pendingAttachment = clip;
        this._refreshComposerUI();
      },
      onError: (msg) => {
        this.onToast(msg, 'error');
        this._refreshComposerUI();
      },
    });
  }

  _ensureRoot() {
    if (this.root) return this.root;
    let el = document.getElementById('comments-sheet-root');
    if (!el) {
      el = document.createElement('div');
      el.id = 'comments-sheet-root';
      document.body.appendChild(el);
    }
    this.root = el;
    this._bindEvents();
    return el;
  }

  _authHeaders(withJson = false) {
    const h = { Accept: 'application/json' };
    if (withJson) h['Content-Type'] = 'application/json';
    const tok = this.chatService?.getToken?.();
    if (tok) h.Authorization = `Bearer ${tok}`;
    try {
      const g = localStorage.getItem('swipe_ai_guest_v1');
      if (g) h['X-Swipe-Guest'] = g;
    } catch {}
    return h;
  }

  async open(item, { initialTab = 'comments' } = {}) {
    if (!item?.id) return;
    this._ensureRoot();
    this.item = item;
    this.tab = initialTab;
    this.isOpen = true;
    this.replyTo = null;
    this.pendingAttachment = null;
    this.pickerTab = '';
    this.piiWarning = '';
    this.composerError = '';
    this.totalCount = Number(item.comment_count || 0);
    document.body.classList.add('is-comments-open');

    this.render();
    await Promise.all([
      this.loadComments(),
      this.tab === 'ai' ? this.loadAiThread() : Promise.resolve(),
    ]);
    this.render();
  }

  close() {
    if (!this.isOpen) return;
    this.isOpen = false;
    this.recorder.cancel();
    if (this.activeAudioEl) {
      try { this.activeAudioEl.pause(); } catch {}
      this.activeAudioEl = null;
    }
    document.body.classList.remove('is-comments-open');
    if (this.root) {
      this.root.className = 'comments-sheet-root';
      this.root.innerHTML = '';
    }
  }

  async loadComments() {
    if (!this.item?.id) return;
    this.loadingComments = true;
    try {
      const res = await fetch(
        `/api/comments/${encodeURIComponent(this.item.id)}?sort=${this.sort}`,
        { headers: this._authHeaders(), cache: 'no-store' }
      );
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        this.comments = Array.isArray(data.comments) ? data.comments : [];
        this.totalCount = Number(data.total_count ?? this.comments.length);
        this.isOwner = Boolean(data.is_owner);
        this.onCountChange(this.item.id, this.totalCount);
      }
    } catch {
      this.onToast('No se pudieron cargar los comentarios.');
    } finally {
      this.loadingComments = false;
    }
  }

  async loadAiThread() {
    if (!this.item?.id) return;
    this.loadingAi = true;
    try {
      const userKeyHdrs = await getUserGeminiRequestHeaders();
      const res = await fetch(
        `/api/comments/${encodeURIComponent(this.item.id)}/ai`,
        { headers: { ...this._authHeaders(), ...userKeyHdrs }, cache: 'no-store' }
      );
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        this.aiMessages = Array.isArray(data.messages) ? data.messages : [];
        this.aiUsage = data.usage || null;
      }
    } catch {
      // silent
    } finally {
      this.loadingAi = false;
    }
  }

  async _uploadPendingIfNeeded() {
    const p = this.pendingAttachment;
    if (!p) return null;
    if (p.url && !p.base64) return p; // already uploaded or static gif/sticker/link
    const res = await fetch('/api/media/upload', {
      method: 'POST',
      headers: this._authHeaders(true),
      body: JSON.stringify({
        scope: this.tab === 'ai' ? 'comment_ai' : 'comment',
        scope_id: this.item.id,
        content_type: p.contentType,
        data_base64: p.base64,
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.message || 'No se pudo subir el archivo.');
    return {
      kind: p.kind,
      url: data.url,
      label: p.label || '',
      duration_sec: p.durationSec || null,
    };
  }

  async submitComment(rawText) {
    if (!this.chatService.isAuthenticated()) {
      this.onOpenAuth();
      return;
    }
    const text = String(rawText || '').trim();
    const safety = scanTextSafety(text);
    if (safety.blocked) {
      this.composerError = safety.reason;
      this._refreshComposerUI();
      return;
    }
    if (!text && !this.pendingAttachment) return;

    this.isSending = true;
    this.composerError = '';
    this._refreshComposerUI();

    try {
      const attachment = await this._uploadPendingIfNeeded();
      const userKeyHdrs = await getUserGeminiRequestHeaders();
      const res = await fetch(`/api/comments/${encodeURIComponent(this.item.id)}`, {
        method: 'POST',
        headers: { ...this._authHeaders(true), ...userKeyHdrs },
        body: JSON.stringify({
          body: text,
          parent_id: this.replyTo?.id || null,
          attachment,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.message || 'No se pudo publicar el comentario.');
      }
      this.pendingAttachment = null;
      this.replyTo = null;
      this.pickerTab = '';
      this.piiWarning = '';
      this.totalCount = Number(data.total_count ?? this.totalCount + 1);
      this.onCountChange(this.item.id, this.totalCount);
      await this.loadComments();
      this.render();
      this.onToast(data.ai_reply ? 'Comentario publicado · la IA ha respondido' : 'Comentario publicado');
    } catch (err) {
      this.composerError = err.message || 'Error al publicar.';
      this._refreshComposerUI();
    } finally {
      this.isSending = false;
    }
  }

  async submitAiQuestion(rawText, { wantAudio = false } = {}) {
    const text = String(rawText || '').trim();
    const safety = scanTextSafety(text);
    if (safety.blocked) {
      this.composerError = safety.reason;
      this._refreshComposerUI();
      return;
    }
    if (!text && !this.pendingAttachment) return;

    this.aiBusy = true;
    this.composerError = '';
    this.render();

    try {
      let attachment = null;
      if (this.pendingAttachment) {
        if (this.pendingAttachment.base64 && !this.chatService.isAuthenticated()) {
          throw new Error('Crea una cuenta gratis para subir fotos/vídeos/audios al asistente.');
        }
        attachment = await this._uploadPendingIfNeeded();
      }
      const userKeyHdrs = await getUserGeminiRequestHeaders();
      const res = await fetch(`/api/comments/${encodeURIComponent(this.item.id)}/ai`, {
        method: 'POST',
        headers: { ...this._authHeaders(true), ...userKeyHdrs },
        body: JSON.stringify({ message: text, attachment, want_audio: wantAudio }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.message || 'La IA no pudo responder ahora.');
      }
      this.pendingAttachment = null;
      this.pickerTab = '';
      this.piiWarning = '';
      if (data.user_message) this.aiMessages.push(data.user_message);
      if (data.assistant_message) this.aiMessages.push(data.assistant_message);
      if (data.usage) this.aiUsage = data.usage;
    } catch (err) {
      this.composerError = err.message || 'No se pudo consultar a la IA.';
      this.onToast(this.composerError, 'error');
    } finally {
      this.aiBusy = false;
      this.render();
      requestAnimationFrame(() => {
        const sc = this.root?.querySelector('#cmt-body-scroll');
        if (sc) sc.scrollTop = sc.scrollHeight;
      });
    }
  }

  async _playAiAudio(scope, msgId, btn) {
    if (this.activeAudioEl) {
      try { this.activeAudioEl.pause(); } catch {}
      this.activeAudioEl = null;
    }
    const prevLabel = btn.textContent;
    btn.disabled = true;
    btn.textContent = 'Cargando voz…';
    try {
      const userKeyHdrs = await getUserGeminiRequestHeaders();
      const res = await fetch(`/api/ai-audio/${encodeURIComponent(scope)}/${encodeURIComponent(msgId)}`, {
        headers: { ...this._authHeaders(), ...userKeyHdrs },
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        this.onToast(data.message || 'Voz Gemini no disponible hoy.', 'error');
        btn.textContent = prevLabel;
        btn.disabled = false;
        return;
      }
      const blob = await res.blob();
      const objUrl = URL.createObjectURL(blob);
      const audio = new Audio(objUrl);
      this.activeAudioEl = audio;
      btn.textContent = '⏸ Reproduciendo…';
      btn.disabled = false;
      audio.onended = () => {
        URL.revokeObjectURL(objUrl);
        btn.textContent = '🔊 Escuchar (Gemini)';
        this.activeAudioEl = null;
      };
      audio.onerror = () => {
        URL.revokeObjectURL(objUrl);
        btn.textContent = prevLabel;
        this.activeAudioEl = null;
      };
      await audio.play();
    } catch {
      btn.textContent = prevLabel;
      btn.disabled = false;
      this.onToast('No se pudo reproducir el audio Gemini.');
    }
  }

  _refreshComposerUI() {
    if (!this.isOpen || !this.root) return;
    const prevBox = this.root.querySelector('#cmt-att-preview');
    if (prevBox) prevBox.innerHTML = this._renderPendingAttachmentHtml();
    const piiEl = this.root.querySelector('#cmt-pii-warn');
    if (piiEl) {
      piiEl.textContent = this.piiWarning;
      piiEl.hidden = !this.piiWarning;
    }
    const errEl = this.root.querySelector('#cmt-error-bar');
    if (errEl) {
      errEl.textContent = this.composerError;
      errEl.hidden = !this.composerError;
    }
    const recBar = this.root.querySelector('#cmt-rec-bar');
    if (recBar) recBar.hidden = !this.recorder.isRecording();
    const pickerEl = this.root.querySelector('#cmt-picker-box');
    if (pickerEl) {
      pickerEl.innerHTML = this._renderPickerHtml();
      pickerEl.hidden = !this.pickerTab;
    }
    const sendBtn = this.root.querySelector('#cmt-send-btn');
    if (sendBtn) sendBtn.disabled = this.isSending || this.aiBusy;
  }

  _renderPendingAttachmentHtml() {
    const p = this.pendingAttachment;
    if (!p) return '';
    let thumb = '';
    if (p.kind === 'image' || p.kind === 'gif' || p.kind === 'sticker') {
      thumb = `<img src="${esc(p.previewUrl || p.url)}" alt="${esc(p.label || p.kind)}" />`;
    } else if (p.kind === 'video') {
      thumb = `<span class="att-prev-chip__ico">🎬</span>`;
    } else if (p.kind === 'audio') {
      thumb = `<span class="att-prev-chip__ico">🎤</span>`;
    } else if (p.kind === 'link') {
      thumb = `<span class="att-prev-chip__ico">🔗</span>`;
    }
    const sizeLabel = p.byteSize ? ` · ${Math.round(p.byteSize / 1024)} KB` : '';
    return `
      <div class="att-prev-chip">
        ${thumb}
        <span class="att-prev-chip__label">${esc(p.label || p.title || p.kind)}${sizeLabel}</span>
        <button type="button" class="att-prev-chip__del" data-cmt-action="cancel-att" aria-label="Quitar adjunto">×</button>
      </div>
    `;
  }

  _renderPickerHtml() {
    if (this.pickerTab === 'gif') {
      return `<div class="media-picker-grid">${SWIPE_GIFS.map(
        (g) => `<button type="button" class="media-picker-item" data-pick-gif="${esc(g.id)}"><img src="${esc(g.url)}" alt="${esc(g.label)}" loading="lazy" /><span>${esc(g.label)}</span></button>`
      ).join('')}</div>`;
    }
    if (this.pickerTab === 'sticker') {
      return `<div class="media-picker-grid">${SWIPE_STICKERS.map(
        (s) => `<button type="button" class="media-picker-item" data-pick-sticker="${esc(s.id)}"><img src="${esc(s.url)}" alt="${esc(s.label)}" loading="lazy" /><span>${esc(s.label)}</span></button>`
      ).join('')}</div>`;
    }
    if (this.pickerTab === 'emoji') {
      return `<div class="emoji-picker-grid">${SWIPE_EMOJIS.map(
        (e) => `<button type="button" class="emoji-picker-btn" data-pick-emoji="${esc(e)}">${e}</button>`
      ).join('')}</div>`;
    }
    if (this.pickerTab === 'link') {
      return `<div class="link-picker-row">
        <input type="url" id="cmt-link-input" placeholder="https://..." inputmode="url" />
        <button type="button" class="btn btn-primary btn-sm" data-cmt-action="fetch-link">Vista previa</button>
      </div>`;
    }
    return '';
  }

  _renderCommentNode(c, isReply = false) {
    const attHtml = c.attachment ? renderRichAttachmentHtml(c.attachment) : '';
    const srcHtml = c.is_ai && Array.isArray(c.sources) && c.sources.length
      ? `<div class="chat-ai-sources">${c.sources.map((s) => s.url ? `<a class="chat-ai-source-pill" href="${esc(s.url)}" target="_blank" rel="noopener noreferrer">Fuente: ${esc(s.name)} ↗</a>` : `<span class="chat-ai-source-pill">Fuente: ${esc(s.name)}</span>`).join('')}</div>`
      : '';
    const aiAudioBtn = c.is_ai
      ? `<button type="button" class="ai-audio-btn" data-play-ai-scope="comment" data-play-ai-id="${esc(c.id)}">🔊 Escuchar (Gemini)</button>`
      : '';
    const canDelete = c.is_mine || this.isOwner;
    const isAuth = this.chatService.isAuthenticated();

    return `
      <article class="cmt-item${isReply ? ' is-reply' : ''}${c.is_ai ? ' is-ai' : ''}" data-cmt-id="${esc(c.id)}">
        ${renderAvatar(c.avatar_url, c.username, c.is_ai)}
        <div class="cmt-content">
          <div class="cmt-meta">
            <strong class="cmt-user">${c.is_ai ? 'Asistente Swipe · IA' : '@' + esc(c.username)}</strong>
            <span class="cmt-time">${esc(relativeTimeEs(c.created_at))}</span>
          </div>
          ${c.body ? `<p class="cmt-body">${c.is_ai ? formatAiText(c.body) : esc(c.body)}</p>` : ''}
          ${attHtml}
          ${srcHtml}
          ${aiAudioBtn}
          <div class="cmt-actions">
            <button type="button" class="cmt-act-btn${c.liked_by_me ? ' is-liked' : ''}" data-cmt-like="${esc(c.id)}">${c.liked_by_me ? '❤️' : '♡'} <span>${c.likes_count || 0}</span></button>
            <button type="button" class="cmt-act-btn" data-cmt-reply="${esc(c.id)}" data-cmt-reply-user="${esc(c.username)}">Responder</button>
            ${canDelete ? `<button type="button" class="cmt-act-btn is-danger" data-cmt-delete="${esc(c.id)}">Borrar</button>` : ''}
            ${isAuth && !c.is_mine && !c.is_ai ? `<button type="button" class="cmt-act-btn" data-cmt-report="${esc(c.id)}">Reportar</button>` : ''}
            ${isAuth && !c.is_mine && !c.is_ai && c.user_id ? `<button type="button" class="cmt-act-btn" data-cmt-block="${esc(c.user_id)}" data-cmt-block-user="${esc(c.username)}">Bloquear</button>` : ''}
          </div>
          ${!isReply && Array.isArray(c.replies) && c.replies.length
            ? `<div class="cmt-replies">${c.replies.map((rep) => this._renderCommentNode(rep, true)).join('')}</div>`
            : ''}
        </div>
      </article>
    `;
  }

  _renderCommentsBody() {
    const pinnedAi = `
      <div class="cmt-ai-pinned">
        <span class="cmt-avatar cmt-avatar--ai" aria-hidden="true">✦</span>
        <div class="cmt-ai-pinned__info">
          <strong>Asistente IA de esta pieza</strong>
          <span>Conoce la noticia, la fuente y los comentarios. Menciona <b>@ia</b> o abre su hilo privado.</span>
        </div>
        <button type="button" class="btn btn-primary btn-sm" data-cmt-tab="ai">Preguntar</button>
      </div>
    `;
    const listHtml = this.loadingComments
      ? '<p class="cmt-empty">Cargando comentarios…</p>'
      : this.comments.length
        ? this.comments.map((c) => this._renderCommentNode(c, false)).join('')
        : '<div class="cmt-empty"><strong>Sé la primera persona en comentar</strong><p>Comparte una opinión, imagen, GIF, audio o menciona @ia para debatir.</p></div>';

    return `
      <div class="cmt-sort-row">
        <button type="button" class="cmt-sort-pill${this.sort === 'recent' ? ' is-active' : ''}" data-cmt-sort="recent">Recientes</button>
        <button type="button" class="cmt-sort-pill${this.sort === 'featured' ? ' is-active' : ''}" data-cmt-sort="featured">Destacados</button>
      </div>
      ${pinnedAi}
      <div class="cmt-list">${listHtml}</div>
    `;
  }

  _renderAiBody() {
    const usage = this.aiUsage;
    const quotaTxt = usage ? `${usage.remaining}/${usage.limit} hoy` : this.chatService.isAuthenticated() ? '20/20 hoy' : '5/5 hoy';
    const msgsHtml = this.aiMessages.length
      ? this.aiMessages.map((m) => {
          const isUser = m.role === 'user';
          const attHtml = m.attachment ? renderRichAttachmentHtml(m.attachment) : '';
          const srcHtml = !isUser && Array.isArray(m.sources) && m.sources.length
            ? `<div class="chat-ai-sources">${m.sources.map((s) => s.url ? `<a class="chat-ai-source-pill" href="${esc(s.url)}" target="_blank" rel="noopener noreferrer">Fuente: ${esc(s.name)} ↗</a>` : `<span class="chat-ai-source-pill">Fuente: ${esc(s.name)}</span>`).join('')}</div>`
            : '';
          const audioBtn = !isUser
            ? `<button type="button" class="ai-audio-btn" data-play-ai-scope="comment-ai" data-play-ai-id="${esc(m.id)}">🔊 Escuchar (Gemini)</button>`
            : '';
          return `
            <div class="chat-msg-row ${isUser ? 'is-mine' : 'is-theirs'}">
              ${!isUser ? '<span class="chat-msg-sender">Asistente Swipe · IA</span>' : ''}
              <div class="chat-bubble">
                ${m.body ? `<div class="chat-bubble__text">${isUser ? esc(m.body) : formatAiText(m.body)}</div>` : ''}
                ${attHtml}
                ${srcHtml}
                ${audioBtn}
                <div class="chat-bubble__meta"><span>${esc(relativeTimeEs(m.created_at))}</span></div>
              </div>
            </div>
          `;
        }).join('')
      : `<div class="cmt-empty">
          <strong>Pregunta lo que quieras sobre esta pieza</strong>
          <p>Soy una IA y puedo equivocarme. Siempre te cito la fuente verificada de la noticia.</p>
        </div>`;

    return `
      <div class="cmt-ai-sticky-top">
        <div class="cmt-ai-head-info">
          <span>IA · Puede equivocarme · Conoce los comentarios</span>
          <span class="chat-ai-quota-pill">${esc(quotaTxt)}</span>
        </div>
        <div class="chat-ai-chips">
          <button type="button" class="chat-ai-chip" data-cmt-ai-prompt="Explícame esta pieza más simple en 3 frases.">Más simple</button>
          <button type="button" class="chat-ai-chip" data-cmt-ai-prompt="Resume los comentarios de la comunidad en esta pieza.">Resumir comentarios</button>
          <button type="button" class="chat-ai-chip" data-cmt-ai-prompt="Hazme 3 preguntas cortas tipo examen con respuesta sobre esta pieza.">Preguntas de estudio</button>
          <button type="button" class="chat-ai-chip" data-cmt-ai-prompt="Resúmelo en 2 frases para escucharlo." data-cmt-ai-audio="1">🔊 En audio</button>
        </div>
      </div>
      <div class="cmt-ai-thread">${msgsHtml}${this.aiBusy ? '<div class="chat-ai-typing">Asistente Swipe está pensando…</div>' : ''}</div>
    `;
  }

  _renderComposer() {
    if (this.tab === 'comments' && !this.chatService.isAuthenticated()) {
      return `
        <div class="cmt-guest-bar">
          <span>Crea una cuenta gratis para comentar, responder o subir multimedia.</span>
          <button type="button" class="btn btn-primary btn-sm" data-cmt-action="open-auth">Entrar / Crear</button>
        </div>
      `;
    }

    const isAiTab = this.tab === 'ai';
    return `
      <div class="rich-composer-wrap">
        ${this.replyTo && !isAiTab ? `<div class="cmt-reply-bar">Respondiendo a <strong>@${esc(this.replyTo.username)}</strong><button type="button" data-cmt-action="cancel-reply">×</button></div>` : ''}
        <div id="cmt-pii-warn" class="pii-warning-bar" ${this.piiWarning ? '' : 'hidden'}>${esc(this.piiWarning)}</div>
        <div id="cmt-error-bar" class="chat-form-error" ${this.composerError ? '' : 'hidden'}>${esc(this.composerError)}</div>
        <div id="cmt-att-preview">${this._renderPendingAttachmentHtml()}</div>
        <div id="cmt-rec-bar" class="voice-rec-bar" ${this.recorder.isRecording() ? '' : 'hidden'}>
          <span class="voice-rec-dot"></span> Grabando voz (<span id="cmt-rec-timer">${this.recordingSec} s</span> / 30 s)
          <button type="button" class="btn btn-ghost btn-sm" data-cmt-action="rec-cancel">Cancelar</button>
          <button type="button" class="btn btn-primary btn-sm" data-cmt-action="rec-stop">Usar</button>
        </div>
        <div id="cmt-picker-box" class="media-picker-popover" ${this.pickerTab ? '' : 'hidden'}>${this._renderPickerHtml()}</div>
        <div class="rich-toolbar">
          <input type="file" id="cmt-file-input" accept="image/jpeg,image/png,image/webp,image/gif,video/mp4,video/webm,video/quicktime,audio/*" hidden />
          <button type="button" class="rich-tool-btn" data-cmt-action="pick-file" title="Foto o vídeo">📷</button>
          <button type="button" class="rich-tool-btn" data-cmt-action="toggle-rec" title="Grabar audio">🎤</button>
          <button type="button" class="rich-tool-btn" data-cmt-picker="gif" title="GIF">GIF</button>
          <button type="button" class="rich-tool-btn" data-cmt-picker="sticker" title="Sticker">✨</button>
          <button type="button" class="rich-tool-btn" data-cmt-picker="emoji" title="Emoji">😊</button>
          <button type="button" class="rich-tool-btn" data-cmt-picker="link" title="Enlace">🔗</button>
          ${!isAiTab ? '<button type="button" class="rich-tool-btn rich-tool-btn--ai" data-cmt-action="insert-ia">@ia</button>' : ''}
        </div>
        <form class="chat-composer" id="cmt-composer-form">
          <input type="text" id="cmt-text-input" class="chat-composer__input" maxlength="900" placeholder="${isAiTab ? 'Pregunta a la IA sobre esta pieza…' : 'Añade un comentario… (@ia para preguntar)'}" autocomplete="off" />
          <button type="submit" id="cmt-send-btn" class="chat-send-btn" ${this.isSending || this.aiBusy ? 'disabled' : ''}>Enviar</button>
        </form>
      </div>
    `;
  }

  render() {
    if (!this.isOpen || !this.root || !this.item) return;
    this.root.className = 'comments-sheet-root is-open';
    this.root.innerHTML = `
      <div class="comments-backdrop" data-cmt-action="close"></div>
      <section class="comments-sheet" role="dialog" aria-modal="true" aria-label="Comentarios de la pieza">
        <div class="comments-handle" aria-hidden="true"></div>
        <header class="comments-header">
          <div class="comments-tabs">
            <button type="button" class="comments-tab${this.tab === 'comments' ? ' is-active' : ''}" data-cmt-tab="comments">Comentarios <span>${this.totalCount}</span></button>
            <button type="button" class="comments-tab${this.tab === 'ai' ? ' is-active' : ''}" data-cmt-tab="ai">Preguntar a la IA ✦</button>
          </div>
          <button type="button" class="comments-close-btn" data-cmt-action="close" aria-label="Cerrar comentarios">×</button>
        </header>
        <div class="comments-piece-strip">
          <strong>${esc(this.item.headline || '')}</strong>
        </div>
        <div class="comments-body-scroll" id="cmt-body-scroll">
          ${this.tab === 'ai' ? this._renderAiBody() : this._renderCommentsBody()}
        </div>
        ${this._renderComposer()}
      </section>
    `;
  }

  _bindEvents() {
    this.root.addEventListener('click', async (ev) => {
      const lbEl = ev.target.closest('[data-lightbox-src]');
      if (lbEl) {
        ev.preventDefault();
        openMediaLightbox({
          type: lbEl.dataset.lightboxType || 'image',
          src: lbEl.dataset.lightboxSrc,
          caption: lbEl.dataset.lightboxCaption || '',
        });
        return;
      }

      const tabBtn = ev.target.closest('[data-cmt-tab]');
      if (tabBtn) {
        this.tab = tabBtn.dataset.cmtTab;
        this.pickerTab = '';
        this.composerError = '';
        if (this.tab === 'ai') await this.loadAiThread();
        this.render();
        return;
      }

      const sortBtn = ev.target.closest('[data-cmt-sort]');
      if (sortBtn) {
        this.sort = sortBtn.dataset.cmtSort;
        await this.loadComments();
        this.render();
        return;
      }

      const likeBtn = ev.target.closest('[data-cmt-like]');
      if (likeBtn) {
        if (!this.chatService.isAuthenticated()) {
          this.onOpenAuth();
          return;
        }
        const cid = likeBtn.dataset.cmtLike;
        const res = await fetch(`/api/comments/${encodeURIComponent(cid)}/like`, {
          method: 'POST',
          headers: this._authHeaders(),
        });
        if (res.ok) {
          await this.loadComments();
          this.render();
        }
        return;
      }

      const replyBtn = ev.target.closest('[data-cmt-reply]');
      if (replyBtn) {
        if (!this.chatService.isAuthenticated()) {
          this.onOpenAuth();
          return;
        }
        this.replyTo = { id: replyBtn.dataset.cmtReply, username: replyBtn.dataset.cmtReplyUser || 'usuario' };
        this.render();
        this.root.querySelector('#cmt-text-input')?.focus();
        return;
      }

      const delBtn = ev.target.closest('[data-cmt-delete]');
      if (delBtn) {
        const cid = delBtn.dataset.cmtDelete;
        const res = await fetch(`/api/comments/${encodeURIComponent(cid)}`, {
          method: 'DELETE',
          headers: this._authHeaders(),
        });
        if (res.ok) {
          await this.loadComments();
          this.render();
          this.onToast('Comentario borrado');
        }
        return;
      }

      const repBtn = ev.target.closest('[data-cmt-report]');
      if (repBtn) {
        const cid = repBtn.dataset.cmtReport;
        const res = await fetch(`/api/comments/${encodeURIComponent(cid)}/report`, {
          method: 'POST',
          headers: this._authHeaders(true),
          body: JSON.stringify({ reason: 'spam o contenido inapropiado' }),
        });
        const data = await res.json().catch(() => ({}));
        this.onToast(data.message || 'Reporte enviado.');
        return;
      }

      const blkBtn = ev.target.closest('[data-cmt-block]');
      if (blkBtn) {
        const uid = blkBtn.dataset.cmtBlock;
        const uname = blkBtn.dataset.cmtBlockUser || 'usuario';
        const res = await fetch('/api/chat/blocks', {
          method: 'POST',
          headers: this._authHeaders(true),
          body: JSON.stringify({ user_id: uid }),
        });
        if (res.ok) {
          await this.loadComments();
          this.render();
          this.onToast(`@${uname} bloqueado`);
        }
        return;
      }

      const playAiBtn = ev.target.closest('[data-play-ai-id]');
      if (playAiBtn) {
        await this._playAiAudio(playAiBtn.dataset.playAiScope, playAiBtn.dataset.playAiId, playAiBtn);
        return;
      }

      const aiChip = ev.target.closest('[data-cmt-ai-prompt]');
      if (aiChip) {
        await this.submitAiQuestion(aiChip.dataset.cmtAiPrompt, { wantAudio: aiChip.dataset.cmtAiAudio === '1' });
        return;
      }

      const pickBtn = ev.target.closest('[data-cmt-picker]');
      if (pickBtn) {
        const p = pickBtn.dataset.cmtPicker;
        this.pickerTab = this.pickerTab === p ? '' : p;
        this._refreshComposerUI();
        return;
      }

      const gifBtn = ev.target.closest('[data-pick-gif]');
      if (gifBtn) {
        const g = SWIPE_GIFS.find((x) => x.id === gifBtn.dataset.pickGif);
        if (g) {
          this.pendingAttachment = { kind: 'gif', url: g.url, label: g.label };
          this.pickerTab = '';
          this._refreshComposerUI();
        }
        return;
      }

      const stkBtn = ev.target.closest('[data-pick-sticker]');
      if (stkBtn) {
        const s = SWIPE_STICKERS.find((x) => x.id === stkBtn.dataset.pickSticker);
        if (s) {
          this.pendingAttachment = { kind: 'sticker', url: s.url, label: s.label };
          this.pickerTab = '';
          this._refreshComposerUI();
        }
        return;
      }

      const emoBtn = ev.target.closest('[data-pick-emoji]');
      if (emoBtn) {
        const inp = this.root.querySelector('#cmt-text-input');
        if (inp) {
          inp.value = `${inp.value}${emoBtn.dataset.pickEmoji}`;
          inp.focus();
        }
        return;
      }

      const actionBtn = ev.target.closest('[data-cmt-action]');
      if (!actionBtn) return;
      const action = actionBtn.dataset.cmtAction;

      if (action === 'close') this.close();
      else if (action === 'open-auth') {
        this.close();
        this.onOpenAuth();
      } else if (action === 'cancel-reply') {
        this.replyTo = null;
        this.render();
      } else if (action === 'cancel-att') {
        this.pendingAttachment = null;
        this._refreshComposerUI();
      } else if (action === 'pick-file') {
        this.root.querySelector('#cmt-file-input')?.click();
      } else if (action === 'toggle-rec') {
        if (this.recorder.isRecording()) this.recorder.stop();
        else await this.recorder.start();
        this._refreshComposerUI();
      } else if (action === 'rec-stop') {
        this.recorder.stop();
      } else if (action === 'rec-cancel') {
        this.recorder.cancel();
        this._refreshComposerUI();
      } else if (action === 'insert-ia') {
        const inp = this.root.querySelector('#cmt-text-input');
        if (inp) {
          inp.value = `@ia ${inp.value.replace(/^@ia\s*/i, '')}`.trimStart();
          inp.focus();
        }
      } else if (action === 'fetch-link') {
        const linkInp = this.root.querySelector('#cmt-link-input');
        const rawUrl = String(linkInp?.value || '').trim();
        if (!rawUrl) return;
        const res = await fetch('/api/media/link-preview', {
          method: 'POST',
          headers: this._authHeaders(true),
          body: JSON.stringify({ url: rawUrl }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          this.composerError = data.message || 'Enlace no permitido.';
          this._refreshComposerUI();
          return;
        }
        this.pendingAttachment = data.preview;
        this.pickerTab = '';
        this.composerError = '';
        this._refreshComposerUI();
      }
    });

    this.root.addEventListener('change', async (ev) => {
      if (ev.target?.id === 'cmt-file-input') {
        const file = ev.target.files?.[0];
        ev.target.value = '';
        if (!file) return;
        try {
          this.pendingAttachment = await validateAndPrepareFile(file);
          this.composerError = '';
        } catch (err) {
          this.composerError = err.message || 'Archivo no válido.';
        }
        this._refreshComposerUI();
      }
    });

    this.root.addEventListener('input', (ev) => {
      if (ev.target?.id === 'cmt-text-input') {
        const scan = scanTextSafety(ev.target.value);
        this.piiWarning = scan.piiWarning;
        this.composerError = scan.blocked ? scan.reason : '';
        const piiEl = this.root.querySelector('#cmt-pii-warn');
        if (piiEl) {
          piiEl.textContent = this.piiWarning;
          piiEl.hidden = !this.piiWarning;
        }
        const errEl = this.root.querySelector('#cmt-error-bar');
        if (errEl) {
          errEl.textContent = this.composerError;
          errEl.hidden = !this.composerError;
        }
      }
    });

    this.root.addEventListener('submit', async (ev) => {
      if (ev.target?.id !== 'cmt-composer-form') return;
      ev.preventDefault();
      const inp = this.root.querySelector('#cmt-text-input');
      const val = inp?.value || '';
      if (!this.pendingAttachment && this.tab === 'comments') {
        const foundUrl = extractFirstHttpsUrl(val);
        if (foundUrl) {
          try {
            const pRes = await fetch('/api/media/link-preview', {
              method: 'POST',
              headers: this._authHeaders(true),
              body: JSON.stringify({ url: foundUrl }),
            });
            if (pRes.ok) {
              const pData = await pRes.json().catch(() => null);
              if (pData?.preview) this.pendingAttachment = pData.preview;
            }
          } catch {}
        }
      }
      if (this.tab === 'ai') {
        await this.submitAiQuestion(val);
      } else {
        await this.submitComment(val);
      }
    });
  }
}
