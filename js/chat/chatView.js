/* ==========================================================================
   Swipe v7.5 — Instagram Direct-Style Chat UI (`js/chat/chatView.js`)
   - Warm editorial aesthetic (NO blues, NO neons)
   - Login / Register (unique username, PBKDF2-protected backend, no card)
   - Inbox + Solicitudes pendientes (Aceptar / Bloquear)
   - 1-to-1 DMs & Groups (create, add/remove members, leave)
   - Text + compressed images (<= 550 KB) + short videos (<= 700 KB, <= 8 s)
   - Rich Shared Swipe Piece card with 1-tap "Abrir en Swipe"
   - Read receipts, timestamps, delete own msg, report msg, block/unblock
   - Profile privacy (`allow_strangers`) & avatar upload (<= 120 KB)
   ========================================================================== */

import { CHAT_LIMITS, compressImageForChat, validateVideoForChat } from './chatService.js?v=13.0';
import { getUserGeminiRequestHeaders } from '../services/userAiKey.js?v=13.0';
import {
  SWIPE_EMOJIS,
  SWIPE_GIFS,
  SWIPE_STICKERS,
  createVoiceRecorder,
  openMediaLightbox,
  renderRichAttachmentHtml,
  scanTextSafety,
  validateAndPrepareFile,
} from '../media/mediaCatalog.js?v=11.0';

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatTimeShort(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const now = new Date();
  const sameDay = d.toDateString() === now.toDateString();
  if (sameDay) {
    return d.toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' });
  }
  return d.toLocaleDateString('es-ES', { day: '2-digit', month: 'short' });
}

function avatarHtml(url, label, cls = 'chat-avatar') {
  if (url) {
    return `<img src="${esc(url)}" alt="${esc(label || 'Avatar')}" class="${cls}" loading="lazy" />`;
  }
  const initial = String(label || '?').replace(/^@/, '').trim().slice(0, 1).toUpperCase() || '?';
  return `<span class="${cls} ${cls}--fallback" aria-hidden="true">${esc(initial)}</span>`;
}

export class ChatView {
  constructor(rootEl, chatService, { onOpenArticle, onOpenProfile, onToast } = {}) {
    this.root = rootEl;
    this.service = chatService;
    this.onOpenArticle = typeof onOpenArticle === 'function' ? onOpenArticle : () => {};
    this.onOpenProfile = typeof onOpenProfile === 'function' ? onOpenProfile : () => {};
    this.onToast = typeof onToast === 'function' ? onToast : () => {};

    this.screen = 'inbox'; // 'inbox' | 'thread' | 'profile' | 'ai'
    this.authTab = 'login'; // 'login' | 'register' | 'forgot' | 'reset'
    this.resetToken = '';
    this.infoText = '';
    this.inboxTab = 'chats'; // 'chats' | 'requests'
    this.conversations = [];
    this.activeConvId = '';
    this.messages = [];
    this.aiMessages = [];
    this.aiUsage = null;
    this.aiBusy = false;
    this.aiError = '';
    this.pendingAiArticle = null;
    this.activeConvStatus = 'accepted';
    this.searchResults = [];
    this.blocks = [];
    this.showGroupForm = false;
    this.showMembersPanel = false;
    this.isSending = false;
    this.isVisible = false;
    this.lastSearchQuery = '';
    this.pendingMediaFile = null;
    this.pendingAttachment = null;
    this.chatPickerTab = '';
    this.chatPiiWarning = '';
    this.chatRecSec = 0;
    this.activeAiAudioEl = null;
    this.chatRecorder = createVoiceRecorder({
      onTick: (secs) => {
        this.chatRecSec = secs;
        const el = this.root?.querySelector('#chat-rec-timer');
        if (el) el.textContent = `${secs} s`;
      },
      onStop: (clip) => {
        this.pendingAttachment = clip;
        this._refreshChatRichUi();
      },
      onError: (msg) => {
        this.toast(msg, 'error');
        this._refreshChatRichUi();
      },
    });
    this.errorText = '';
    this._pollingBusy = false;

    this._bindEvents();
  }

  toast(msg, tone = 'neutral') {
    this.onToast(msg, tone);
  }

  async onEnter() {
    this.isVisible = true;
    if (this.screen === 'ai') {
      await this.loadAiMessages();
      this.render();
      return;
    }
    if (!this.service.isAuthenticated()) {
      this.render();
      this.service.setPollingMode('off');
      return;
    }
    this.service.setPollingMode('chat', () => this._pollActive());
    await this.loadInbox();
    if (this.screen === 'thread' && this.activeConvId) {
      await this.loadMessages(this.activeConvId, { scrollBottom: false });
    }
    this.render();
  }

  openPasswordReset(rawToken) {
    this.resetToken = String(rawToken || '').trim();
    this.authTab = 'reset';
    this.screen = 'inbox';
    this.errorText = '';
    this.infoText = '';
    this.render();
  }

  async openAiWithArticle(article = null) {
    this.pendingAiArticle = article || null;
    this.aiError = '';
    this.screen = 'ai';
    await this.loadAiMessages();
    this.render();
    this._scrollAiBottom();
  }

  async loadAiMessages({ silent = false } = {}) {
    try {
      const data = await this.service.getAiMessages();
      this.aiMessages = data.messages || [];
      this.aiUsage = data.usage || null;
    } catch (err) {
      if (!silent) this.toast(err.message || 'No se pudo cargar el asistente.');
    }
  }

  _scrollAiBottom() {
    requestAnimationFrame(() => {
      const el = this.root?.querySelector('#chat-ai-scroll');
      if (el) el.scrollTop = el.scrollHeight;
    });
  }

  _formatAiBody(rawText) {
    return esc(rawText || '')
      .replace(/^\s*[\*\-]\s+/gm, '• ')
      .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
      .replace(/\*(?=\s|$)/g, '')
      .replace(/\n/g, '<br />');
  }

  onLeave() {
    this.isVisible = false;
    if (this.service.isAuthenticated()) {
      this.service.setPollingMode('badge');
    } else {
      this.service.setPollingMode('off');
    }
  }

  async _pollActive() {
    if (!this.isVisible || !this.service.isAuthenticated() || this._pollingBusy) return;
    this._pollingBusy = true;
    try {
      await this.loadInbox({ silent: true });
      if (this.screen === 'thread' && this.activeConvId) {
        await this.loadMessages(this.activeConvId, { silent: true, scrollBottom: false });
      }
      this._patchDynamicLists();
    } catch {
      // silent polling failure
    } finally {
      this._pollingBusy = false;
    }
  }

  async loadInbox({ silent = false } = {}) {
    try {
      const data = await this.service.getConversations();
      this.conversations = data.conversations || [];
    } catch (err) {
      if (!silent) this.toast(err.message || 'No se pudieron cargar los chats.', 'error');
    }
  }

  async loadMessages(convId, { silent = false, scrollBottom = true } = {}) {
    try {
      const data = await this.service.getMessages(convId);
      this.messages = data.messages || [];
      this.activeConvStatus = data.my_status || 'accepted';
      if (scrollBottom) this._scrollToBottomSoon();
    } catch (err) {
      if (!silent) this.toast(err.message || 'No se pudieron cargar los mensajes.', 'error');
    }
  }

  async loadBlocks() {
    try {
      this.blocks = await this.service.getBlocks();
    } catch {
      this.blocks = [];
    }
  }

  getActiveConversation() {
    return this.conversations.find((c) => c.id === this.activeConvId) || null;
  }

  _scrollToBottomSoon() {
    requestAnimationFrame(() => {
      const list = this.root?.querySelector('.chat-messages-scroll');
      if (list) list.scrollTop = list.scrollHeight;
    });
  }

  _patchDynamicLists() {
    if (!this.isVisible) return;
    if (this.screen === 'inbox') {
      const listEl = this.root.querySelector('#chat-conv-list');
      if (listEl) listEl.innerHTML = this._renderConversationItems();
      const reqBadge = this.root.querySelector('[data-requests-count]');
      const reqCnt = this.conversations.filter((c) => c.my_status === 'pending').length;
      if (reqBadge) {
        reqBadge.textContent = String(reqCnt);
        reqBadge.hidden = reqCnt === 0;
      }
    } else if (this.screen === 'thread') {
      const scrollEl = this.root.querySelector('.chat-messages-scroll');
      if (scrollEl) {
        const nearBottom = scrollEl.scrollHeight - scrollEl.scrollTop - scrollEl.clientHeight < 90;
        const prevCount = scrollEl.querySelectorAll('.chat-msg-row').length;
        scrollEl.innerHTML = this._renderMessagesHtml();
        if (nearBottom || this.messages.length > prevCount) {
          scrollEl.scrollTop = scrollEl.scrollHeight;
        }
      }
    }
  }

  render() {
    if (!this.root) return;
    if (this.screen === 'ai') {
      this.root.innerHTML = this._renderAiThreadView();
      this._scrollAiBottom();
      return;
    }
    if (!this.service.isAuthenticated() || this.authTab === 'reset') {
      this.root.innerHTML = this._renderAuthView();
      return;
    }
    if (this.service.pendingRecoveryCode) {
      this.root.innerHTML = this._renderRecoveryCodeGate();
      return;
    }
    if (this.screen === 'profile') {
      this.root.innerHTML = this._renderProfileView();
      return;
    }
    if (this.screen === 'thread' && this.activeConvId) {
      this.root.innerHTML = this._renderThreadView();
      this._scrollToBottomSoon();
      return;
    }
    this.screen = 'inbox';
    this.root.innerHTML = this._renderInboxView();
  }

  _renderAiThreadView() {
    const usage = this.aiUsage;
    const quotaText = usage ? `${usage.remaining}/${usage.limit} hoy` : this.service.isAuthenticated() ? '20/20 hoy' : '5/5 hoy';
    const art = this.pendingAiArticle;
    const messagesHtml = this.aiMessages.length
      ? this.aiMessages
          .map((m) => {
            const isUser = m.role === 'user';
            const artCard = m.shared_article
              ? `<button type="button" class="chat-shared-card" data-chat-open-article="${esc(m.shared_article.id)}">
                  <span class="chat-shared-card__eyebrow">${esc(m.shared_article.category_label || m.shared_article.category || 'Swipe')}</span>
                  <strong class="chat-shared-card__title">${esc(m.shared_article.headline || 'Pieza de Swipe')}</strong>
                  <span class="chat-shared-card__cta">Abrir en Swipe →</span>
                </button>`
              : '';
            const sourcesHtml = !isUser && Array.isArray(m.sources) && m.sources.length
              ? `<div class="chat-ai-sources">${m.sources
                  .map((s) =>
                    s.url && /^https?:\/\//i.test(s.url)
                      ? `<a class="chat-ai-source-pill" href="${esc(s.url)}" target="_blank" rel="noopener noreferrer">Fuente: ${esc(s.name)} ↗</a>`
                      : `<span class="chat-ai-source-pill">Fuente: ${esc(s.name)}</span>`
                  )
                  .join('')}</div>`
              : '';
            const attHtml = m.attachment ? renderRichAttachmentHtml(m.attachment) : '';
            const aiAudioBtn = !isUser && m.id && !String(m.id).startsWith('tmp-')
              ? `<button type="button" class="ai-audio-btn" data-chat-play-ai="${esc(m.id)}">🔊 Escuchar (Gemini)</button>`
              : '';
            return `
              <div class="chat-msg-row ${isUser ? 'is-mine' : 'is-theirs'}">
                ${!isUser ? '<span class="chat-msg-sender">Asistente Swipe · IA</span>' : ''}
                <div class="chat-bubble">
                  ${artCard}
                  ${m.body ? `<div class="chat-bubble__text">${isUser ? esc(m.body) : this._formatAiBody(m.body)}</div>` : ''}
                  ${attHtml}
                  ${sourcesHtml}
                  ${aiAudioBtn}
                  <div class="chat-bubble__meta"><span>${esc(formatTimeShort(m.created_at))}</span></div>
                </div>
              </div>
            `;
          })
          .join('')
      : `
        <div class="chat-empty-state">
          <strong>¡Hola! Soy el Asistente de Swipe</strong>
          <p>Pregúntame cualquier duda, pídeme que te explique una noticia más fácil, un resumen rápido o preguntas tipo examen.</p>
          <div class="chat-ai-chips chat-ai-chips--welcome">
            <button type="button" class="chat-ai-chip" data-ai-prompt="¿Qué novedades de IA hay hoy en Swipe?">¿Qué novedades de IA hay hoy?</button>
            <button type="button" class="chat-ai-chip" data-ai-prompt="Hazme un resumen fácil de lo último sobre Haumea">Explícame lo de Haumea</button>
            <button type="button" class="chat-ai-chip" data-ai-prompt="Ayúdame a estudiar Gemini Helium con 2 preguntas tipo examen">Estudiar con preguntas</button>
          </div>
        </div>
      `;

    return `
      <div class="chat-thread-layout">
        <header class="chat-topbar chat-topbar--thread">
          <button type="button" class="chat-back-btn" data-chat-action="back-inbox" aria-label="Volver">←</button>
          <div class="chat-thread-head">
            <span class="chat-avatar chat-avatar--sm chat-avatar--fallback chat-ai-avatar" aria-hidden="true">✦</span>
            <div>
              <strong class="chat-thread-head__name">Asistente Swipe</strong>
              <span class="chat-thread-head__meta">IA · Respuestas con contexto</span>
            </div>
          </div>
          <div class="chat-topbar__actions">
            <span class="chat-ai-quota-pill" id="chat-ai-quota">${esc(quotaText)}</span>
            <button type="button" class="btn btn-ghost btn-sm" data-chat-action="clear-ai" title="Borrar historial">Borrar</button>
          </div>
        </header>

        <div class="chat-ai-disclaimer">
          Soy una IA y puedo equivocarme · Verifica datos importantes${!this.service.isAuthenticated() ? ' · Sin cuenta: 5/día' : ''}
        </div>

        <div class="chat-messages-scroll" id="chat-ai-scroll">
          ${messagesHtml}
          ${this.aiBusy ? '<div class="chat-ai-typing">Asistente Swipe está pensando…</div>' : ''}
          ${this.aiError ? `<p class="chat-form-error" role="alert">${esc(this.aiError)}</p>` : ''}
        </div>

        ${
          art
            ? `
          <div class="chat-ai-attached">
            <span>Pieza:</span>
            <strong>${esc(art.headline || 'Pieza de Swipe')}</strong>
            <button type="button" data-chat-action="detach-ai-article" aria-label="Quitar pieza">×</button>
          </div>
          <div class="chat-ai-chips">
            <button type="button" class="chat-ai-chip" data-ai-prompt="Explícame esta pieza de forma muy simple en 3 frases.">Más simple</button>
            <button type="button" class="chat-ai-chip" data-ai-prompt="Hazme 3 preguntas tipo examen con respuestas cortas sobre esta pieza.">3 preguntas</button>
            <button type="button" class="chat-ai-chip" data-ai-prompt="Resúmelo en 3 puntos clave con su fuente.">Resumen en 3 puntos</button>
            <button type="button" class="chat-ai-chip" data-ai-prompt="Dame 3 ideas relacionadas para seguir aprendiendo sobre este tema.">Ideas relacionadas</button>
          </div>
        `
            : ''
        }

        ${this._renderRichComposerShell('ai')}
      </div>
    `;
  }

  _renderChatPendingAttHtml() {
    const p = this.pendingAttachment;
    if (!p) return '';
    const thumb = (p.kind === 'image' || p.kind === 'gif' || p.kind === 'sticker')
      ? `<img src="${esc(p.previewUrl || p.url)}" alt="${esc(p.label || p.kind)}" />`
      : `<span class="att-prev-chip__ico">${p.kind === 'video' ? '🎬' : p.kind === 'audio' ? '🎤' : '🔗'}</span>`;
    const sz = p.byteSize ? ` · ${Math.round(p.byteSize / 1024)} KB` : '';
    return `<div class="att-prev-chip">${thumb}<span class="att-prev-chip__label">${esc(p.label || p.title || p.kind)}${sz}</span><button type="button" class="att-prev-chip__del" data-chat-rich="cancel-att" aria-label="Quitar adjunto">×</button></div>`;
  }

  _renderChatPickerHtml() {
    if (this.chatPickerTab === 'gif') {
      return `<div class="media-picker-grid">${SWIPE_GIFS.map((g) => `<button type="button" class="media-picker-item" data-chat-pick-gif="${esc(g.id)}"><img src="${esc(g.url)}" alt="${esc(g.label)}" loading="lazy" /><span>${esc(g.label)}</span></button>`).join('')}</div>`;
    }
    if (this.chatPickerTab === 'sticker') {
      return `<div class="media-picker-grid">${SWIPE_STICKERS.map((s) => `<button type="button" class="media-picker-item" data-chat-pick-sticker="${esc(s.id)}"><img src="${esc(s.url)}" alt="${esc(s.label)}" loading="lazy" /><span>${esc(s.label)}</span></button>`).join('')}</div>`;
    }
    if (this.chatPickerTab === 'emoji') {
      return `<div class="emoji-picker-grid">${SWIPE_EMOJIS.map((e) => `<button type="button" class="emoji-picker-btn" data-chat-pick-emoji="${esc(e)}">${e}</button>`).join('')}</div>`;
    }
    if (this.chatPickerTab === 'link') {
      return `<div class="link-picker-row"><input type="url" id="chat-link-input" placeholder="https://..." inputmode="url" /><button type="button" class="btn btn-primary btn-sm" data-chat-rich="fetch-link">Vista previa</button></div>`;
    }
    return '';
  }

  _renderRichComposerShell(mode) {
    const isAi = mode === 'ai';
    return `
      <div class="rich-composer-wrap">
        <div id="chat-pii-warn" class="pii-warning-bar" ${this.chatPiiWarning ? '' : 'hidden'}>${esc(this.chatPiiWarning)}</div>
        <div id="chat-att-preview">${this._renderChatPendingAttHtml()}</div>
        <div id="chat-rec-bar" class="voice-rec-bar" ${this.chatRecorder.isRecording() ? '' : 'hidden'}>
          <span class="voice-rec-dot"></span> Grabando voz (<span id="chat-rec-timer">${this.chatRecSec} s</span> / 30 s)
          <button type="button" class="btn btn-ghost btn-sm" data-chat-rich="rec-cancel">Cancelar</button>
          <button type="button" class="btn btn-primary btn-sm" data-chat-rich="rec-stop">Usar</button>
        </div>
        <div id="chat-picker-box" class="media-picker-popover" ${this.chatPickerTab ? '' : 'hidden'}>${this._renderChatPickerHtml()}</div>
        <div class="rich-toolbar">
          <input type="file" id="chat-rich-file-input" accept="image/jpeg,image/png,image/webp,image/gif,video/mp4,video/webm,video/quicktime,audio/*" hidden />
          <button type="button" class="rich-tool-btn" data-chat-rich="pick-file" title="Foto o vídeo">📷</button>
          <button type="button" class="rich-tool-btn" data-chat-rich="toggle-rec" title="Grabar audio">🎤</button>
          <button type="button" class="rich-tool-btn" data-chat-picker="gif" title="GIF">GIF</button>
          <button type="button" class="rich-tool-btn" data-chat-picker="sticker" title="Sticker">✨</button>
          <button type="button" class="rich-tool-btn" data-chat-picker="emoji" title="Emoji">😊</button>
          <button type="button" class="rich-tool-btn" data-chat-picker="link" title="Enlace">🔗</button>
          ${isAi ? `<button type="button" class="rich-tool-btn rich-tool-btn--ai" data-chat-rich="ai-audio" title="Pedir respuesta en voz Gemini">🔊 Voz</button>` : ''}
        </div>
        <form class="chat-composer" id="${isAi ? 'chat-ai-form' : 'chat-composer-form'}">
          <input type="text" id="${isAi ? 'chat-ai-input' : 'chat-composer-input'}" class="chat-composer__input" placeholder="${isAi ? 'Pregúntame cualquier cosa…' : 'Escribe un mensaje…'}" maxlength="${isAi ? '900' : '1200'}" autocomplete="off" />
          <button type="submit" class="chat-send-btn" ${(isAi ? this.aiBusy : this.isSending) ? 'disabled' : ''}>${(isAi ? this.aiBusy : this.isSending) ? '…' : 'Enviar'}</button>
        </form>
      </div>
    `;
  }

  _refreshChatRichUi() {
    const pBox = this.root?.querySelector('#chat-att-preview');
    if (pBox) pBox.innerHTML = this._renderChatPendingAttHtml();
    const pii = this.root?.querySelector('#chat-pii-warn');
    if (pii) {
      pii.textContent = this.chatPiiWarning;
      pii.hidden = !this.chatPiiWarning;
    }
    const rec = this.root?.querySelector('#chat-rec-bar');
    if (rec) rec.hidden = !this.chatRecorder.isRecording();
    const pk = this.root?.querySelector('#chat-picker-box');
    if (pk) {
      pk.innerHTML = this._renderChatPickerHtml();
      pk.hidden = !this.chatPickerTab;
    }
  }

  _renderRecoveryCodeGate() {
    const code = this.service.pendingRecoveryCode || '';
    return `
      <div class="chat-auth-wrap">
        <div class="panel-card chat-auth-card chat-recovery-card">
          <div class="chat-auth-brand">
            <img src="assets/icons/swipe-icon.svg" alt="Swipe" width="42" height="42" />
            <div>
              <span class="panel-eyebrow">Paso importante de seguridad</span>
              <h1 class="chat-auth-title">Guarda tu código</h1>
            </div>
          </div>
          <p class="panel-card__desc">
            Este código de recuperación se muestra <strong>una sola vez</strong>. Si olvidas tu contraseña, lo necesitarás junto con tu usuario para entrar sin correo.
          </p>
          <div class="chat-recovery-code-box" id="chat-recovery-code-text">${esc(code)}</div>
          <button type="button" class="btn btn-ghost" data-chat-action="copy-recovery-code">Copiar código</button>
          <button type="button" class="btn btn-primary chat-submit-btn" data-chat-action="confirm-recovery-code">
            Ya lo he guardado
          </button>
          <p class="chat-limits-note">
            Solo guardamos el hash cifrado de este código en la base de datos. Si cierras la app antes de pulsar «Ya lo he guardado», te generaremos uno nuevo al volver.
          </p>
        </div>
      </div>
    `;
  }

  _renderAuthView() {
    const isReg = this.authTab === 'register';
    const isForgot = this.authTab === 'forgot';
    const isReset = this.authTab === 'reset';

    let bodyHtml = '';
    if (isForgot) {
      // Recovery via unique code (email screen kept in code but hidden while email service is inactive)
      bodyHtml = `
        <h2 class="chat-auth-subtitle">Recuperar con código</h2>
        <p class="panel-card__desc">
          Introduce tu usuario (o correo) y el código de recuperación que guardaste al crear tu cuenta. Al usarlo se quemará y recibirás uno nuevo.
        </p>
        ${this.errorText ? `<p class="chat-form-error" role="alert">${esc(this.errorText)}</p>` : ''}
        ${this.infoText ? `<p class="chat-form-info" role="status">${esc(this.infoText)}</p>` : ''}
        <form class="chat-auth-form" id="chat-recover-code-form">
          <label class="chat-field">
            <span>Usuario o correo</span>
            <input type="text" name="identifier" class="text-input" placeholder="@usuario o tu@correo.com" autocomplete="username" required />
          </label>
          <label class="chat-field">
            <span>Código de recuperación</span>
            <input type="text" name="recovery_code" class="text-input chat-code-input" placeholder="SWP-XXXX-XXXX-XXXX" autocomplete="off" required />
          </label>
          <label class="chat-field">
            <span>Nueva contraseña (mín. 8 caracteres)</span>
            <input type="password" name="new_password" class="text-input" placeholder="••••••••" minlength="8" autocomplete="new-password" required />
          </label>
          <label class="chat-field">
            <span>Repite la nueva contraseña</span>
            <input type="password" name="confirm_password" class="text-input" placeholder="••••••••" minlength="8" autocomplete="new-password" required />
          </label>
          <button type="submit" class="btn btn-primary chat-submit-btn">Cambiar contraseña y entrar</button>
        </form>
        <button type="button" class="chat-forgot-link" data-chat-auth-tab="login">← Volver a iniciar sesión</button>
      `;
    } else if (isReset) {
      bodyHtml = `
        <h2 class="chat-auth-subtitle">Nueva contraseña</h2>
        <p class="panel-card__desc">
          Elige una contraseña segura (mínimo 8 caracteres). Al guardarla cerrarás sesiones anteriores y entrarás directamente.
        </p>
        ${this.errorText ? `<p class="chat-form-error" role="alert">${esc(this.errorText)}</p>` : ''}
        <form class="chat-auth-form" id="chat-reset-form">
          <label class="chat-field">
            <span>Nueva contraseña (mín. 8 caracteres)</span>
            <input type="password" name="new_password" class="text-input" placeholder="••••••••" minlength="8" autocomplete="new-password" required />
          </label>
          <label class="chat-field">
            <span>Repite la nueva contraseña</span>
            <input type="password" name="confirm_password" class="text-input" placeholder="••••••••" minlength="8" autocomplete="new-password" required />
          </label>
          <button type="submit" class="btn btn-primary chat-submit-btn">Guardar contraseña y entrar</button>
        </form>
        <button type="button" class="chat-forgot-link" data-chat-auth-tab="forgot">Pedir otro enlace de recuperación</button>
      `;
    } else {
      bodyHtml = `
        <div class="chat-auth-tabs" role="tablist">
          <button type="button" class="filter-chip ${!isReg ? 'is-active' : ''}" data-chat-auth-tab="login">Entrar</button>
          <button type="button" class="filter-chip ${isReg ? 'is-active' : ''}" data-chat-auth-tab="register">Crear cuenta</button>
        </div>

        ${this.errorText ? `<p class="chat-form-error" role="alert">${esc(this.errorText)}</p>` : ''}
        ${this.infoText ? `<p class="chat-form-info" role="status">${esc(this.infoText)}</p>` : ''}

        <form class="chat-auth-form" id="chat-auth-form">
          ${
            isReg
              ? `
            <label class="chat-field">
              <span>Nombre de usuario único</span>
              <input type="text" name="username" class="text-input" placeholder="ej. user" maxlength="24" autocomplete="username" required />
            </label>
            <label class="chat-field">
              <span>Nombre visible</span>
              <input type="text" name="display_name" class="text-input" placeholder="user" maxlength="40" />
            </label>
            <label class="chat-field">
              <span>Correo electrónico</span>
              <input type="email" name="email" class="text-input" placeholder="tu@correo.com" autocomplete="email" required />
            </label>
          `
              : `
            <label class="chat-field">
              <span>Usuario o correo</span>
              <input type="text" name="identifier" class="text-input" placeholder="@usuario o tu@correo.com" autocomplete="username" required />
            </label>
          `
          }
          <label class="chat-field">
            <span>Contraseña ${isReg ? '(mín. 8 caracteres)' : ''}</span>
            <input type="password" name="password" class="text-input" placeholder="••••••••" minlength="8" autocomplete="${isReg ? 'new-password' : 'current-password'}" required />
          </label>
          <button type="submit" class="btn btn-primary chat-submit-btn">
            ${isReg ? 'Crear cuenta y entrar' : 'Iniciar sesión'}
          </button>
        </form>
        ${!isReg ? '<button type="button" class="chat-forgot-link" data-chat-auth-tab="forgot">He olvidado mi contraseña</button>' : ''}
      `;
    }

    return `
      <div class="chat-auth-wrap">
        <button type="button" class="chat-ai-pinned-card" data-chat-action="open-ai">
          <span class="chat-avatar chat-avatar--fallback chat-ai-avatar" aria-hidden="true">✦</span>
          <div class="chat-ai-pinned-card__body">
            <span class="chat-ai-pinned-card__title">Asistente Swipe <span class="chat-ai-pin-badge">Fijado · IA</span></span>
            <span class="chat-ai-pinned-card__desc">Pruébalo gratis sin cuenta (5 mensajes/día): resume, explica y resuelve dudas.</span>
          </div>
          <span class="btn btn-primary btn-sm">Abrir</span>
        </button>

        <div class="panel-card chat-auth-card">
          <div class="chat-auth-brand">
            <img src="assets/icons/swipe-icon.svg" alt="Swipe" width="42" height="42" />
            <div>
              <span class="panel-eyebrow">Mensajes · 0 €/mes</span>
              <h1 class="chat-auth-title">Chat de Swipe</h1>
            </div>
          </div>
          <p class="panel-card__desc">
            Habla 1 a 1 o en grupo y comparte piezas de Swipe con un toque. El feed y el asistente IA funcionan también sin cuenta.
          </p>

          ${bodyHtml}

          <p class="chat-limits-note">
            Seguridad: contraseñas cifradas (PBKDF2-SHA256) y sesiones privadas en D1. Tu correo nunca es visible para otros usuarios.
          </p>
        </div>
      </div>
    `;
  }

  _renderInboxView() {
    const me = this.service.getUser();
    const pendingCount = this.conversations.filter((c) => c.my_status === 'pending').length;
    return `
      <div class="chat-layout">
        <header class="chat-topbar">
          <div class="chat-topbar__left">
            <h1 class="chat-topbar__title">Chat</h1>
            <span class="chat-handle-pill">@${esc(me?.username || '')}</span>
          </div>
          <div class="chat-topbar__actions">
            <button type="button" class="btn btn-ghost btn-sm" data-chat-action="toggle-group">+ Grupo</button>
            <button type="button" class="chat-icon-btn" data-chat-action="open-profile" aria-label="Perfil y privacidad">
              ${avatarHtml(me?.avatar_url, me?.display_name || me?.username, 'chat-avatar chat-avatar--sm')}
            </button>
          </div>
        </header>

        <div class="chat-search-box">
          <input
            type="search"
            id="chat-user-search"
            class="text-input text-input--compact"
            placeholder="Buscar @usuario para iniciar chat…"
            value="${esc(this.lastSearchQuery)}"
            autocomplete="off"
          />
          <div id="chat-user-results">${this._renderSearchResults()}</div>
        </div>

        ${
          this.showGroupForm
            ? `
          <form class="panel-card chat-group-form" id="chat-group-form">
            <h2 class="panel-card__title panel-card__title--sm">Crear grupo nuevo</h2>
            <input type="text" name="group_name" class="text-input text-input--compact" placeholder="Nombre del grupo (ej. Club IA)" maxlength="48" required />
            <input type="text" name="group_members" class="text-input text-input--compact" placeholder="Usuarios separados por coma (ej. ana, mario)" />
            <div class="chat-group-form__actions">
              <button type="button" class="btn btn-ghost btn-sm" data-chat-action="toggle-group">Cancelar</button>
              <button type="submit" class="btn btn-primary btn-sm">Crear grupo</button>
            </div>
          </form>
        `
            : ''
        }

        <div class="chat-inbox-tabs" role="tablist">
          <button type="button" class="filter-chip ${this.inboxTab === 'chats' ? 'is-active' : ''}" data-chat-inbox-tab="chats">
            Conversaciones
          </button>
          <button type="button" class="filter-chip ${this.inboxTab === 'requests' ? 'is-active' : ''}" data-chat-inbox-tab="requests">
            Solicitudes <span class="chat-tab-count" data-requests-count ${pendingCount === 0 ? 'hidden' : ''}>${pendingCount}</span>
          </button>
        </div>

        <div class="chat-conv-list" id="chat-conv-list">
          ${this._renderConversationItems()}
        </div>

        <p class="chat-limits-note">
          Imágenes máx. ${Math.round(CHAT_LIMITS.imageMaxBytes / 1024)} KB · Vídeos máx. ${Math.round(CHAT_LIMITS.videoMaxBytes / 1024)} KB / ${CHAT_LIMITS.videoMaxSeconds} s · Actualización inteligente cada 3,5 s (0 €/mes).
        </p>
      </div>
    `;
  }

  _renderSearchResults() {
    if (!this.searchResults.length) return '';
    return `
      <div class="chat-search-results">
        ${this.searchResults
          .map(
            (u) => `
          <button type="button" class="chat-search-item" data-chat-start-dm="${esc(u.id)}">
            ${avatarHtml(u.avatar_url, u.display_name || u.username, 'chat-avatar chat-avatar--sm')}
            <div class="chat-search-item__info">
              <strong>${esc(u.display_name || u.username)}</strong>
              <span>@${esc(u.username)}</span>
            </div>
            <span class="btn btn-primary btn-sm">Escribir</span>
          </button>
        `
          )
          .join('')}
      </div>
    `;
  }

  _renderConversationItems() {
    const pinnedAiHtml =
      this.inboxTab === 'chats'
        ? `
      <button type="button" class="chat-conv-row chat-ai-conv-row" data-chat-action="open-ai">
        <span class="chat-avatar chat-avatar--fallback chat-ai-avatar" aria-hidden="true">✦</span>
        <div class="chat-conv-row__body">
          <div class="chat-conv-row__top">
            <strong class="chat-conv-row__name">Asistente Swipe <span class="chat-ai-pin-badge">Fijado · IA</span></strong>
            <span class="chat-conv-row__time">Siempre</span>
          </div>
          <div class="chat-conv-row__bottom">
            <span class="chat-conv-row__preview">Resume, explica fácil, haz preguntas o resuelve dudas</span>
          </div>
        </div>
      </button>
    `
        : '';

    const filtered = this.conversations.filter((c) =>
      this.inboxTab === 'requests' ? c.my_status === 'pending' : c.my_status === 'accepted'
    );
    if (!filtered.length) {
      return `${pinnedAiHtml}
        <div class="chat-empty-state">
          <strong>${this.inboxTab === 'requests' ? 'Sin solicitudes pendientes' : 'Todavía no tienes chats con personas'}</strong>
          <p>${this.inboxTab === 'requests' ? 'Aquí aparecerán mensajes nuevos de personas que no tienes aceptadas.' : 'Busca un @usuario arriba o comparte una pieza de Swipe desde el feed.'}</p>
        </div>
      `;
    }
    return (
      pinnedAiHtml +
      filtered
        .map(
          (c) => `
      <button type="button" class="chat-conv-row" data-chat-open-conv="${esc(c.id)}">
        ${avatarHtml(c.avatar_url, c.name, 'chat-avatar')}
        <div class="chat-conv-row__body">
          <div class="chat-conv-row__top">
            <strong class="chat-conv-row__name">${esc(c.name)}</strong>
            <span class="chat-conv-row__time">${esc(formatTimeShort(c.last_message_at))}</span>
          </div>
          <div class="chat-conv-row__bottom">
            <span class="chat-conv-row__preview">${esc(c.last_message_preview || c.handle || 'Sin mensajes aún')}</span>
            ${c.unread_count > 0 ? `<span class="chat-unread-pill">${c.unread_count > 99 ? '99+' : c.unread_count}</span>` : ''}
          </div>
        </div>
      </button>
    `
        )
        .join('')
    );
  }

  _renderThreadView() {
    const conv = this.getActiveConversation();
    if (!conv) {
      this.screen = 'inbox';
      return this._renderInboxView();
    }
    const isGroup = conv.type === 'group';
    const isPending = this.activeConvStatus === 'pending' || conv.my_status === 'pending';

    return `
      <div class="chat-thread-layout">
        <header class="chat-topbar chat-topbar--thread">
          <button type="button" class="chat-back-btn" data-chat-action="back-inbox" aria-label="Volver al buzón">←</button>
          ${
            !isGroup && conv.other_user
              ? `<button type="button" class="chat-thread-head chat-thread-head--link" data-chat-open-profile="${esc(conv.other_user.username || conv.other_user.id)}" aria-label="Ver perfil de @${esc(conv.other_user.username)}">
                  ${avatarHtml(conv.avatar_url, conv.name, 'chat-avatar chat-avatar--sm')}
                  <div>
                    <strong class="chat-thread-head__name">${esc(conv.name)}</strong>
                    <span class="chat-thread-head__meta">${esc(conv.handle || '')}</span>
                  </div>
                </button>`
              : `<div class="chat-thread-head">
                  ${avatarHtml(conv.avatar_url, conv.name, 'chat-avatar chat-avatar--sm')}
                  <div>
                    <strong class="chat-thread-head__name">${esc(conv.name)}</strong>
                    <span class="chat-thread-head__meta">${esc(conv.handle || '')}</span>
                  </div>
                </div>`
          }
          <div class="chat-topbar__actions">
            ${
              isGroup
                ? `<button type="button" class="btn btn-ghost btn-sm" data-chat-action="toggle-members">Miembros</button>`
                : conv.other_user
                  ? `<button type="button" class="btn btn-danger-soft btn-sm" data-chat-block-user="${esc(conv.other_user.id)}">Bloquear</button>`
                  : ''
            }
          </div>
        </header>

        ${
          this.showMembersPanel && isGroup
            ? this._renderGroupMembersPanel(conv)
            : ''
        }

        <div class="chat-messages-scroll" id="chat-messages-scroll">
          ${this._renderMessagesHtml()}
        </div>

        ${
          isPending
            ? `
          <div class="chat-request-bar">
            <p>Solicitud de mensaje. ¿Quieres aceptar esta conversación?</p>
            <div class="chat-request-bar__btns">
              <button type="button" class="btn btn-primary btn-sm" data-chat-action="accept-conv">Aceptar</button>
              ${conv.other_user ? `<button type="button" class="btn btn-danger-soft btn-sm" data-chat-block-user="${esc(conv.other_user.id)}">Bloquear</button>` : ''}
            </div>
          </div>
        `
            : this._renderRichComposerShell('chat')
        }
      </div>
    `;
  }

  _renderGroupMembersPanel(conv) {
    const me = this.service.getUser();
    const isAdmin = conv.my_role === 'admin';
    return `
      <div class="chat-members-panel">
        <div class="chat-members-panel__head">
          <strong>Miembros (${conv.members.length})</strong>
          <button type="button" class="btn btn-danger-soft btn-sm" data-chat-action="leave-group">Salir del grupo</button>
        </div>
        <div class="chat-members-list">
          ${conv.members
            .map(
              (m) => `
            <div class="chat-member-row">
              <button type="button" class="chat-member-link" data-chat-open-profile="${esc(m.username || m.id)}">@${esc(m.username)} ${m.role === 'admin' ? '· admin' : ''}</button>
              ${isAdmin && m.id !== me?.id ? `<button type="button" class="btn btn-ghost btn-sm" data-chat-remove-member="${esc(m.id)}">Quitar</button>` : ''}
            </div>
          `
            )
            .join('')}
        </div>
        <form class="chat-add-member-form" id="chat-add-member-form">
          <input type="text" name="username" class="text-input text-input--compact" placeholder="Añadir @usuario…" required />
          <button type="submit" class="btn btn-primary btn-sm">Añadir</button>
        </form>
      </div>
    `;
  }

  _renderMessagesHtml() {
    if (!this.messages.length) {
      return `<div class="chat-empty-state"><p>Aún no hay mensajes. ¡Empieza la conversación o comparte una pieza de Swipe!</p></div>`;
    }
    return this.messages
      .map((m) => {
        const cls = `chat-msg-row ${m.is_mine ? 'is-mine' : 'is-theirs'}`;
        if (m.deleted) {
          return `<div class="${cls}"><div class="chat-bubble is-deleted"><em>Mensaje eliminado</em></div></div>`;
        }
        const mediaSrc = m.media_url ? this.service.buildMediaUrl(m.media_url) : '';
        const isVideo = String(m.media_type || '').startsWith('video/');
        const receipt = m.is_mine ? (m.status === 'read' ? ' · Leído' : ' · Enviado') : '';
        const art = m.shared_article;

        return `
          <div class="${cls}" data-msg-id="${esc(m.id)}">
            ${!m.is_mine ? `<span class="chat-msg-sender">@${esc(m.sender_username)}</span>` : ''}
            <div class="chat-bubble">
              ${
                mediaSrc
                  ? isVideo
                    ? `<div class="rich-att rich-att--video"><video src="${esc(mediaSrc)}" class="chat-msg-media" controls playsinline preload="metadata"></video><button type="button" class="rich-att__fs-btn" data-lightbox-type="video" data-lightbox-src="${esc(mediaSrc)}" aria-label="Ampliar vídeo">⤢</button></div>`
                    : String(m.media_type || '').startsWith('audio/')
                      ? `<div class="rich-att rich-att--audio"><audio src="${esc(mediaSrc)}" controls preload="none"></audio></div>`
                      : `<button type="button" class="rich-att rich-att--image" data-lightbox-type="image" data-lightbox-src="${esc(mediaSrc)}" aria-label="Ampliar imagen"><img src="${esc(mediaSrc)}" class="chat-msg-media" alt="Imagen compartida" loading="lazy" /></button>`
                  : ''
              }
              ${m.attachment ? renderRichAttachmentHtml(m.attachment) : ''}
              ${
                art
                  ? `
                <button type="button" class="chat-shared-card" data-chat-open-article="${esc(art.id)}">
                  <span class="chat-shared-card__eyebrow">${esc(art.category_label || art.category || 'Swipe')}</span>
                  <strong class="chat-shared-card__title">${esc(art.headline || 'Pieza de Swipe')}</strong>
                  <span class="chat-shared-card__cta">Abrir en Swipe →</span>
                </button>
              `
                  : ''
              }
              ${m.body ? `<p class="chat-bubble__text">${esc(m.body)}</p>` : ''}
              <div class="chat-bubble__meta">
                <span>${esc(formatTimeShort(m.created_at))}${receipt}</span>
                ${
                  m.is_mine
                    ? `<button type="button" class="chat-msg-action" data-chat-delete-msg="${esc(m.id)}" title="Borrar mensaje">Borrar</button>`
                    : `<button type="button" class="chat-msg-action" data-chat-report-msg="${esc(m.id)}" title="Reportar mensaje">Reportar</button>`
                }
              </div>
            </div>
          </div>
        `;
      })
      .join('');
  }

  _renderProfileView() {
    const me = this.service.getUser();
    return `
      <div class="chat-layout">
        <header class="chat-topbar">
          <button type="button" class="chat-back-btn" data-chat-action="back-inbox" aria-label="Volver al chat">←</button>
          <h1 class="chat-topbar__title">Perfil y privacidad</h1>
          <button type="button" class="btn btn-danger-soft btn-sm" data-chat-action="logout">Salir</button>
        </header>

        <div class="panel-card chat-profile-card">
          <div class="chat-profile-head">
            ${avatarHtml(me?.avatar_url, me?.display_name || me?.username, 'chat-avatar chat-avatar--lg')}
            <div>
              <strong>${esc(me?.display_name || me?.username)}</strong>
              <span>@${esc(me?.username)}</span>
              <span class="chat-profile-email">${esc(me?.email || '')} (solo visible para ti)</span>
            </div>
          </div>
          <label class="btn btn-ghost btn-sm chat-avatar-upload-btn">
            Cambiar foto (máx. 120 KB)
            <input type="file" id="chat-avatar-input" accept="image/jpeg,image/png,image/webp" hidden />
          </label>
        </div>

        <div class="panel-card">
          <label class="chat-privacy-toggle">
            <div>
              <strong>Aceptar mensajes de cualquiera</strong>
              <p class="panel-card__desc">Desactivado: los nuevos contactos van primero a «Solicitudes».</p>
            </div>
            <input type="checkbox" id="chat-allow-strangers" ${me?.allow_strangers ? 'checked' : ''} />
          </label>
        </div>

        <div class="panel-card">
          <h2 class="panel-card__title panel-card__title--sm">Usuarios bloqueados (${this.blocks.length})</h2>
          ${
            this.blocks.length
              ? this.blocks
                  .map(
                    (b) => `
              <div class="chat-member-row">
                <span>@${esc(b.username)}</span>
                <button type="button" class="btn btn-ghost btn-sm" data-chat-unblock-user="${esc(b.id)}">Desbloquear</button>
              </div>
            `
                  )
                  .join('')
              : '<p class="panel-card__desc">No tienes usuarios bloqueados.</p>'
          }
        </div>
      </div>
    `;
  }

  _bindEvents() {
    if (!this.root) return;

    this.root.addEventListener('click', async (ev) => {
      const authTabBtn = ev.target.closest('[data-chat-auth-tab]');
      if (authTabBtn) {
        this.authTab = authTabBtn.dataset.chatAuthTab;
        if (this.authTab !== 'reset') this.resetToken = '';
        this.errorText = '';
        this.infoText = '';
        this.render();
        return;
      }

      const inboxTabBtn = ev.target.closest('[data-chat-inbox-tab]');
      if (inboxTabBtn) {
        this.inboxTab = inboxTabBtn.dataset.chatInboxTab;
        this.render();
        return;
      }

      const openArt = ev.target.closest('[data-chat-open-article]');
      if (openArt) {
        this.onOpenArticle(openArt.dataset.chatOpenArticle);
        return;
      }

      const startDm = ev.target.closest('[data-chat-start-dm]');
      if (startDm) {
        try {
          const res = await this.service.createDm({ target_user_id: startDm.dataset.chatStartDm });
          this.searchResults = [];
          this.lastSearchQuery = '';
          await this.loadInbox();
          this.activeConvId = res.id;
          this.screen = 'thread';
          await this.loadMessages(res.id);
          this.render();
        } catch (err) {
          this.toast(err.message || 'No se pudo iniciar el chat.', 'error');
        }
        return;
      }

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

      const playAiBtn = ev.target.closest('[data-chat-play-ai]');
      if (playAiBtn) {
        const msgId = playAiBtn.dataset.chatPlayAi;
        if (this.activeAiAudioEl) {
          try { this.activeAiAudioEl.pause(); } catch {}
          this.activeAiAudioEl = null;
        }
        const prev = playAiBtn.textContent;
        playAiBtn.disabled = true;
        playAiBtn.textContent = 'Cargando voz…';
        try {
          const hdrs = await getUserGeminiRequestHeaders();
          const tok = this.chatService?.getToken?.();
          if (tok) hdrs.Authorization = `Bearer ${tok}`;
          const r = await fetch(`/api/ai-audio/chat-ai/${encodeURIComponent(msgId)}`, { headers: hdrs });
          if (!r.ok) {
            const d = await r.json().catch(() => ({}));
            this.toast(d.message || 'Voz Gemini no disponible hoy.', 'error');
            playAiBtn.textContent = prev;
            playAiBtn.disabled = false;
            return;
          }
          const url = URL.createObjectURL(await r.blob());
          const a = new Audio(url);
          this.activeAiAudioEl = a;
          playAiBtn.textContent = '⏸ Reproduciendo…';
          playAiBtn.disabled = false;
          a.onended = () => { URL.revokeObjectURL(url); playAiBtn.textContent = '🔊 Escuchar (Gemini)'; this.activeAiAudioEl = null; };
          await a.play();
        } catch {
          playAiBtn.textContent = prev;
          playAiBtn.disabled = false;
        }
        return;
      }

      const chatPickerBtn = ev.target.closest('[data-chat-picker]');
      if (chatPickerBtn) {
        const tab = chatPickerBtn.dataset.chatPicker;
        this.chatPickerTab = this.chatPickerTab === tab ? '' : tab;
        this._refreshChatRichUi();
        return;
      }

      const gifBtn = ev.target.closest('[data-chat-pick-gif]');
      if (gifBtn) {
        const g = SWIPE_GIFS.find((x) => x.id === gifBtn.dataset.chatPickGif);
        if (g) { this.pendingAttachment = { kind: 'gif', url: g.url, label: g.label }; this.chatPickerTab = ''; this._refreshChatRichUi(); }
        return;
      }
      const stkBtn = ev.target.closest('[data-chat-pick-sticker]');
      if (stkBtn) {
        const s = SWIPE_STICKERS.find((x) => x.id === stkBtn.dataset.chatPickSticker);
        if (s) { this.pendingAttachment = { kind: 'sticker', url: s.url, label: s.label }; this.chatPickerTab = ''; this._refreshChatRichUi(); }
        return;
      }
      const emoBtn = ev.target.closest('[data-chat-pick-emoji]');
      if (emoBtn) {
        const inp = this.root.querySelector(this.screen === 'ai' ? '#chat-ai-input' : '#chat-composer-input');
        if (inp) { inp.value = `${inp.value}${emoBtn.dataset.chatPickEmoji}`; inp.focus(); }
        return;
      }

      const richAct = ev.target.closest('[data-chat-rich]');
      if (richAct) {
        const ra = richAct.dataset.chatRich;
        if (ra === 'cancel-att') { this.pendingAttachment = null; this._refreshChatRichUi(); }
        else if (ra === 'pick-file') { this.root.querySelector('#chat-rich-file-input')?.click(); }
        else if (ra === 'toggle-rec') { if (this.chatRecorder.isRecording()) this.chatRecorder.stop(); else await this.chatRecorder.start(); this._refreshChatRichUi(); }
        else if (ra === 'rec-stop') { this.chatRecorder.stop(); }
        else if (ra === 'rec-cancel') { this.chatRecorder.cancel(); this._refreshChatRichUi(); }
        else if (ra === 'ai-audio') { await this._submitAiPrompt('Resúmelo brevemente en voz.', { wantAudio: true }); }
        else if (ra === 'fetch-link') {
          const urlVal = String(this.root.querySelector('#chat-link-input')?.value || '').trim();
          if (urlVal) {
            try {
              const prev = await this.service.fetchLinkPreview(urlVal);
              if (prev) { this.pendingAttachment = prev; this.chatPickerTab = ''; this._refreshChatRichUi(); }
            } catch (err) { this.toast(err.message || 'Enlace no permitido.', 'error'); }
          }
        }
        return;
      }

      const openProf = ev.target.closest('[data-chat-open-profile]');
      if (openProf) {
        const key = openProf.dataset.chatOpenProfile;
        if (key) this.onOpenProfile(key);
        return;
      }

      const openConv = ev.target.closest('[data-chat-open-conv]');
      if (openConv) {
        this.activeConvId = openConv.dataset.chatOpenConv;
        this.showMembersPanel = false;
        this.screen = 'thread';
        await this.loadMessages(this.activeConvId);
        await this.loadInbox({ silent: true });
        this.render();
        return;
      }

      const delMsg = ev.target.closest('[data-chat-delete-msg]');
      if (delMsg) {
        try {
          await this.service.deleteMessage(delMsg.dataset.chatDeleteMsg);
          await this.loadMessages(this.activeConvId, { scrollBottom: false });
          this._patchDynamicLists();
          this.toast('Mensaje eliminado.');
        } catch (err) {
          this.toast(err.message || 'Error al borrar.', 'error');
        }
        return;
      }

      const repMsg = ev.target.closest('[data-chat-report-msg]');
      if (repMsg) {
        try {
          await this.service.reportMessage(repMsg.dataset.chatReportMsg, 'contenido_inapropiado');
          this.toast('Mensaje reportado. Gracias por cuidar Swipe.', 'success');
        } catch (err) {
          this.toast(err.message || 'Error al reportar.', 'error');
        }
        return;
      }

      const blkBtn = ev.target.closest('[data-chat-block-user]');
      if (blkBtn) {
        try {
          await this.service.blockUser(blkBtn.dataset.chatBlockUser);
          this.toast('Usuario bloqueado.', 'success');
          this.activeConvId = '';
          this.screen = 'inbox';
          await this.loadInbox();
          this.render();
        } catch (err) {
          this.toast(err.message || 'No se pudo bloquear.', 'error');
        }
        return;
      }

      const unblkBtn = ev.target.closest('[data-chat-unblock-user]');
      if (unblkBtn) {
        try {
          await this.service.unblockUser(unblkBtn.dataset.chatUnblockUser);
          await this.loadBlocks();
          this.render();
          this.toast('Usuario desbloqueado.');
        } catch (err) {
          this.toast(err.message || 'No se pudo desbloquear.', 'error');
        }
        return;
      }

      const rmMem = ev.target.closest('[data-chat-remove-member]');
      if (rmMem) {
        try {
          await this.service.removeGroupMember(this.activeConvId, rmMem.dataset.chatRemoveMember);
          await this.loadInbox();
          this.render();
          this.toast('Miembro eliminado.');
        } catch (err) {
          this.toast(err.message || 'No se pudo quitar.', 'error');
        }
        return;
      }

      const aiPromptBtn = ev.target.closest('[data-ai-prompt]');
      if (aiPromptBtn) {
        const promptText = aiPromptBtn.dataset.aiPrompt || '';
        if (promptText && !this.aiBusy) {
          await this._submitAiPrompt(promptText);
        }
        return;
      }

      const act = ev.target.closest('[data-chat-action]')?.dataset?.chatAction;
      if (!act) return;

      if (act === 'copy-recovery-code') {
        const code = this.service.pendingRecoveryCode || '';
        if (code && navigator.clipboard?.writeText) {
          await navigator.clipboard.writeText(code).catch(() => {});
        }
        this.toast('Código copiado. Guárdalo en un sitio seguro.', 'success');
      } else if (act === 'confirm-recovery-code') {
        try {
          await this.service.confirmRecoveryCode();
          this.screen = 'inbox';
          await this.loadInbox();
          this.render();
          this.toast('Código confirmado. ¡Bienvenido a Swipe!', 'success');
        } catch (err) {
          this.toast(err.message || 'No se pudo confirmar el código.', 'error');
        }
      } else if (act === 'open-ai') {
        this.aiError = '';
        this.screen = 'ai';
        await this.loadAiMessages();
        this.render();
        this._scrollAiBottom();
      } else if (act === 'detach-ai-article') {
        this.pendingAiArticle = null;
        this.render();
      } else if (act === 'clear-ai') {
        try {
          await this.service.clearAiHistory();
          this.aiMessages = [];
          this.aiError = '';
          this.render();
          this.toast('Historial del asistente borrado.');
        } catch (err) {
          this.toast(err.message || 'No se pudo borrar.');
        }
      } else if (act === 'toggle-group') {
        this.showGroupForm = !this.showGroupForm;
        this.render();
      } else if (act === 'toggle-members') {
        this.showMembersPanel = !this.showMembersPanel;
        this.render();
      } else if (act === 'back-inbox') {
        this.screen = 'inbox';
        this.activeConvId = '';
        this.showMembersPanel = false;
        await this.loadInbox();
        this.render();
      } else if (act === 'open-profile') {
        this.screen = 'profile';
        await this.loadBlocks();
        this.render();
      } else if (act === 'logout') {
        await this.service.logout();
        this.screen = 'inbox';
        this.activeConvId = '';
        this.conversations = [];
        this.messages = [];
        this.render();
        this.toast('Sesión cerrada.');
      } else if (act === 'accept-conv') {
        await this.service.acceptConversation(this.activeConvId);
        this.activeConvStatus = 'accepted';
        await this.loadInbox();
        await this.loadMessages(this.activeConvId);
        this.render();
        this.toast('Conversación aceptada.', 'success');
      } else if (act === 'leave-group') {
        const me = this.service.getUser();
        if (!me) return;
        await this.service.removeGroupMember(this.activeConvId, me.id);
        this.activeConvId = '';
        this.screen = 'inbox';
        this.showMembersPanel = false;
        await this.loadInbox();
        this.render();
        this.toast('Has salido del grupo.');
      }
    });

    this.root.addEventListener('submit', async (ev) => {
      const form = ev.target;
      if (form.id === 'chat-recover-code-form') {
        ev.preventDefault();
        const fd = new FormData(form);
        const pw1 = String(fd.get('new_password') || '');
        const pw2 = String(fd.get('confirm_password') || '');
        if (pw1 !== pw2) {
          this.errorText = 'Las contraseñas no coinciden.';
          this.render();
          return;
        }
        this.errorText = '';
        try {
          await this.service.recoverWithCode({
            identifier: fd.get('identifier'),
            recovery_code: fd.get('recovery_code'),
            new_password: pw1,
          });
          this.authTab = 'login';
          this.infoText = '';
          this.service.setPollingMode('chat', () => this._pollActive());
          await this.loadInbox();
          this.render();
          this.toast('Contraseña cambiada. Guarda tu nuevo código de recuperación.', 'success');
        } catch (err) {
          this.errorText = err.message || 'Usuario o código de recuperación incorrectos.';
          this.render();
        }
        return;
      }

      if (form.id === 'chat-forgot-form') {
        ev.preventDefault();
        const fd = new FormData(form);
        this.errorText = '';
        this.infoText = '';
        try {
          const res = await this.service.forgotPassword(fd.get('email'));
          this.infoText = res?.message || 'Si existe una cuenta con ese correo, recibirás un enlace de recuperación.';
          this.render();
        } catch (err) {
          this.errorText = err.message || 'No se pudo enviar el enlace.';
          this.render();
        }
        return;
      }

      if (form.id === 'chat-reset-form') {
        ev.preventDefault();
        const fd = new FormData(form);
        const pw1 = String(fd.get('new_password') || '');
        const pw2 = String(fd.get('confirm_password') || '');
        if (pw1 !== pw2) {
          this.errorText = 'Las contraseñas no coinciden.';
          this.render();
          return;
        }
        this.errorText = '';
        try {
          await this.service.resetPassword({ token: this.resetToken, new_password: pw1 });
          this.resetToken = '';
          this.authTab = 'login';
          this.infoText = '';
          this.service.setPollingMode('chat', () => this._pollActive());
          await this.loadInbox();
          this.render();
          this.toast('Contraseña actualizada. Ya has iniciado sesión.', 'success');
        } catch (err) {
          this.errorText = err.message || 'El enlace no es válido o ha caducado.';
          this.render();
        }
        return;
      }

      if (form.id === 'chat-auth-form') {
        ev.preventDefault();
        const fd = new FormData(form);
        this.errorText = '';
        try {
          if (this.authTab === 'register') {
            await this.service.register({
              username: fd.get('username'),
              display_name: fd.get('display_name'),
              email: fd.get('email'),
              password: fd.get('password'),
            });
            this.toast('¡Cuenta creada en Swipe!', 'success');
          } else {
            await this.service.login({
              identifier: fd.get('identifier'),
              password: fd.get('password'),
            });
            this.toast('Sesión iniciada.', 'success');
          }
          this.service.setPollingMode('chat', () => this._pollActive());
          await this.loadInbox();
          this.render();
        } catch (err) {
          this.errorText = err.message || 'No se pudo completar.';
          this.render();
        }
        return;
      }

      if (form.id === 'chat-group-form') {
        ev.preventDefault();
        const fd = new FormData(form);
        const name = String(fd.get('group_name') || '').trim();
        const rawMembers = String(fd.get('group_members') || '')
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);
        try {
          const res = await this.service.createGroup({ name, member_usernames: rawMembers });
          this.showGroupForm = false;
          await this.loadInbox();
          this.activeConvId = res.id;
          this.screen = 'thread';
          await this.loadMessages(res.id);
          this.render();
          this.toast('Grupo creado.', 'success');
        } catch (err) {
          this.toast(err.message || 'Error al crear grupo.', 'error');
        }
        return;
      }

      if (form.id === 'chat-add-member-form') {
        ev.preventDefault();
        const fd = new FormData(form);
        try {
          await this.service.addGroupMember(this.activeConvId, fd.get('username'));
          await this.loadInbox();
          this.render();
          this.toast('Miembro añadido.', 'success');
        } catch (err) {
          this.toast(err.message || 'No se pudo añadir.', 'error');
        }
        return;
      }

      if (form.id === 'chat-ai-form') {
        ev.preventDefault();
        const input = form.querySelector('#chat-ai-input');
        const msg = String(input?.value || '').trim();
        if ((!msg && !this.pendingAttachment) || this.aiBusy) return;
        const safety = scanTextSafety(msg);
        if (safety.blocked) { this.toast(safety.reason, 'error'); return; }
        if (input) input.value = '';
        await this._submitAiPrompt(msg);
        return;
      }

      if (form.id === 'chat-composer-form') {
        ev.preventDefault();
        const input = form.querySelector('#chat-composer-input');
        const body = String(input?.value || '').trim();
        if ((!body && !this.pendingAttachment) || this.isSending) return;
        const safety = scanTextSafety(body);
        if (safety.blocked) { this.toast(safety.reason, 'error'); return; }
        this.isSending = true;
        try {
          let attachment = null;
          if (this.pendingAttachment) {
            if (this.pendingAttachment.base64) {
              const up = await this.service.uploadSharedMedia({
                scope: 'chat',
                scopeId: this.activeConvId,
                contentType: this.pendingAttachment.contentType,
                base64: this.pendingAttachment.base64,
              });
              attachment = { kind: this.pendingAttachment.kind, url: up.url, label: this.pendingAttachment.label || '', duration_sec: this.pendingAttachment.durationSec || null };
            } else {
              attachment = this.pendingAttachment;
            }
          }
          await this.service.sendMessage(this.activeConvId, { body, attachment });
          this.pendingAttachment = null;
          this.chatPickerTab = '';
          this.chatPiiWarning = '';
          if (input) input.value = '';
          await this.loadMessages(this.activeConvId, { scrollBottom: true });
          await this.loadInbox({ silent: true });
          this._patchDynamicLists();
          this._refreshChatRichUi();
        } catch (err) {
          this.toast(err.message || 'No se pudo enviar.', 'error');
        } finally {
          this.isSending = false;
        }
      }
    });

    this.root.addEventListener('input', async (ev) => {
      if (ev.target.id === 'chat-composer-input' || ev.target.id === 'chat-ai-input') {
        const scan = scanTextSafety(ev.target.value);
        this.chatPiiWarning = scan.piiWarning;
        const pii = this.root.querySelector('#chat-pii-warn');
        if (pii) {
          pii.textContent = this.chatPiiWarning;
          pii.hidden = !this.chatPiiWarning;
        }
        return;
      }
      if (ev.target.id === 'chat-user-search') {
        const q = String(ev.target.value || '').trim();
        this.lastSearchQuery = q;
        const box = this.root.querySelector('#chat-user-results');
        if (q.length < 2) {
          this.searchResults = [];
          if (box) box.innerHTML = '';
          return;
        }
        try {
          this.searchResults = await this.service.searchUsers(q);
          if (box) box.innerHTML = this._renderSearchResults();
        } catch {
          // ignore
        }
      }
    });

    this.root.addEventListener('change', async (ev) => {
      if (ev.target.id === 'chat-allow-strangers') {
        try {
          await this.service.updateProfile({ allow_strangers: ev.target.checked });
          this.toast(ev.target.checked ? 'Aceptas mensajes directos.' : 'Nuevos chats irán a Solicitudes.');
        } catch (err) {
          this.toast(err.message || 'Error al guardar.', 'error');
        }
        return;
      }

      if (ev.target.id === 'chat-avatar-input') {
        const file = ev.target.files?.[0];
        if (!file) return;
        try {
          const compressed = await compressImageForChat(file, {
            maxBytes: CHAT_LIMITS.avatarMaxBytes,
            maxDim: 320,
          });
          await this.service.updateProfile({
            avatar_type: compressed.contentType,
            avatar_base64: compressed.base64,
          });
          this.render();
          this.toast('Foto de perfil actualizada.', 'success');
        } catch (err) {
          this.toast(err.message || 'No se pudo subir la foto.', 'error');
        }
        return;
      }

      if (ev.target.id === 'chat-rich-file-input') {
        const file = ev.target.files?.[0];
        ev.target.value = '';
        if (!file) return;
        try {
          this.pendingAttachment = await validateAndPrepareFile(file);
          this._refreshChatRichUi();
        } catch (err) {
          this.toast(err.message || 'Archivo no válido.', 'error');
        }
        return;
      }

      if (ev.target.id === 'chat-media-input') {
        const file = ev.target.files?.[0];
        ev.target.value = '';
        if (!file || !this.activeConvId) return;
        try {
          const isVid = String(file.type || '').startsWith('video/');
          this.toast(isVid ? 'Validando vídeo corto…' : 'Comprimiendo imagen…');
          const prepared = isVid
            ? await validateVideoForChat(file)
            : await compressImageForChat(file, { maxBytes: CHAT_LIMITS.imageMaxBytes, maxDim: 1080 });
          const uploaded = await this.service.uploadMedia(this.activeConvId, prepared);
          await this.service.sendMessage(this.activeConvId, {
            media_id: uploaded.id,
            media_type: uploaded.content_type,
          });
          await this.loadMessages(this.activeConvId, { scrollBottom: true });
          await this.loadInbox({ silent: true });
          this._patchDynamicLists();
          this.toast(isVid ? 'Vídeo enviado.' : 'Imagen enviada.', 'success');
        } catch (err) {
          this.toast(err.message || 'No se pudo enviar el archivo.', 'error');
        }
      }
    });
  }

  async _submitAiPrompt(text, { wantAudio = false } = {}) {
    if ((!text && !this.pendingAttachment) || this.aiBusy) return;
    this.aiBusy = true;
    this.aiError = '';
    const attached = this.pendingAiArticle;
    let uploadedAtt = null;
    if (this.pendingAttachment) {
      if (this.pendingAttachment.base64) {
        if (!this.service.isAuthenticated()) {
          this.aiBusy = false;
          this.toast('Crea una cuenta gratis para subir archivos al asistente.', 'error');
          return;
        }
        try {
          const up = await this.service.uploadSharedMedia({
            scope: 'chat_ai',
            scopeId: 'global',
            contentType: this.pendingAttachment.contentType,
            base64: this.pendingAttachment.base64,
          });
          uploadedAtt = { kind: this.pendingAttachment.kind, url: up.url, label: this.pendingAttachment.label || '', duration_sec: this.pendingAttachment.durationSec || null };
        } catch (err) {
          this.aiBusy = false;
          this.toast(err.message || 'No se pudo subir el archivo.', 'error');
          return;
        }
      } else {
        uploadedAtt = this.pendingAttachment;
      }
      this.pendingAttachment = null;
      this.chatPickerTab = '';
      this.chatPiiWarning = '';
    }
    const tempUserId = `tmp-u-${Date.now()}`;
    const tempAsstId = `tmp-a-${Date.now()}`;
    this.aiMessages.push({
      id: tempUserId,
      role: 'user',
      body: text,
      attachment: uploadedAtt,
      article_id: attached?.id || null,
      shared_article: null,
      sources: [],
      created_at: new Date().toISOString(),
    });
    this.aiMessages.push({
      id: tempAsstId,
      role: 'assistant',
      body: '',
      article_id: attached?.id || null,
      shared_article: attached || null,
      sources: [],
      created_at: new Date().toISOString(),
    });
    this.render();
    this._scrollAiBottom();

    let accText = '';
    const liveBubbleTextEl = () => {
      const scroll = this.root?.querySelector('#chat-ai-scroll');
      const bubbles = scroll ? scroll.querySelectorAll('.chat-msg-row.is-theirs .chat-bubble__text') : [];
      return bubbles.length ? bubbles[bubbles.length - 1] : null;
    };

    try {
      const res = await this.service.sendAiMessageStream({
        message: text,
        article_id: attached?.id || null,
        attachment: uploadedAtt,
        want_audio: wantAudio,
        onMeta: (ev) => {
          const typing = this.root?.querySelector('.chat-ai-typing');
          if (typing) typing.remove();
          const uIdx = this.aiMessages.findIndex((m) => m.id === tempUserId);
          if (uIdx >= 0 && ev.user_message) this.aiMessages[uIdx] = ev.user_message;
          const aIdx = this.aiMessages.findIndex((m) => m.id === tempAsstId);
          if (aIdx >= 0) {
            this.aiMessages[aIdx].shared_article = ev.shared_article || null;
            this.aiMessages[aIdx].sources = ev.sources || [];
          }
        },
        onDelta: (chunk) => {
          accText += chunk;
          const aIdx = this.aiMessages.findIndex((m) => m.id === tempAsstId);
          if (aIdx >= 0) this.aiMessages[aIdx].body = accText;
          const el = liveBubbleTextEl();
          if (el) el.innerHTML = this._formatAiBody(accText);
          this._scrollAiBottom();
        },
        onDone: (ev) => {
          const aIdx = this.aiMessages.findIndex((m) => m.id === tempAsstId);
          if (aIdx >= 0 && ev.assistant_message) this.aiMessages[aIdx] = ev.assistant_message;
          if (ev.usage) this.aiUsage = ev.usage;
        },
      });
      if (res?.usage) this.aiUsage = res.usage;
      this.pendingAiArticle = null;
    } catch (err) {
      // Remove empty placeholder assistant bubble on failure
      this.aiMessages = this.aiMessages.filter((m) => m.id !== tempAsstId && m.id !== tempUserId);
      this.aiError = err.message || 'No se pudo contactar al asistente ahora.';
      if (err.status === 429) {
        await this.loadAiMessages({ silent: true });
      }
    } finally {
      this.aiBusy = false;
      this.render();
      this._scrollAiBottom();
    }
  }
}
