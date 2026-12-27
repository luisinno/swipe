/* ==========================================================================
   Swipe v11.0 — Comunidad Feed (`js/community/communityView.js`)
   - User-created vertical Reels/Flashcards feed alongside Inicio
   - Exact same format: Vídeo/Imagen ↔ Texto con flashcards per piece
   - Same interactions: likes, comments (`CommentsSheet` + `@ia`), save, share
   - Auth-gated publish; guests can browse freely
   - Moderation: report, block author (`chat_blocks`), delete own
   - Clear free upload limits: Image ≤ 450 KB (auto-compressed),
     GIF ≤ 700 KB, Video MP4/WebM ≤ 1.5 MB & ≤ 15 s (no executables/SVG)
   ========================================================================== */

import { CATEGORIES, safeUrl } from '../utils.js?v=11.0';
import {
  MEDIA_LIMITS,
  openMediaLightbox,
  scanTextSafety,
  spawnDoubleTapHeart,
  validateAndPrepareFile,
} from '../media/mediaCatalog.js?v=13.5';

const SAVED_STORAGE_KEY = 'swipe_community_saved_v1';

const ICONS = {
  heart: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"/></svg>',
  heartFilled: '<svg viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"/></svg>',
  comment: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z"/></svg>',
  bookmark: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"/></svg>',
  bookmarkFilled: '<svg viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"/></svg>',
  share: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><line x1="22" y1="2" x2="11" y2="13"/><polygon points="22 2 15 22 11 13 2 9 22 2"/></svg>',
  more: '<svg viewBox="0 0 24 24" fill="currentColor"><circle cx="12" cy="5" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="12" cy="19" r="2"/></svg>',
  plus: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>',
  volumeOn: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/></svg>',
  volumeOff: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><line x1="22" y1="9" x2="16" y2="15"/><line x1="16" y1="9" x2="22" y2="15"/></svg>',
};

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

function readSavedSet() {
  try {
    const raw = JSON.parse(localStorage.getItem(SAVED_STORAGE_KEY) || '[]');
    return new Set(Array.isArray(raw) ? raw : []);
  } catch {
    return new Set();
  }
}

function writeSavedSet(set) {
  try {
    localStorage.setItem(SAVED_STORAGE_KEY, JSON.stringify([...set]));
  } catch {
    // ignore
  }
}

export class CommunityView {
  constructor(root, chatService, { onOpenComments, onOpenAuth, onToast, onOpenProfile, onOpenStory, onAddStory, onSavedChange, flashcardStore } = {}) {
    this.root = root;
    this.chatService = chatService;
    this.onOpenComments = typeof onOpenComments === 'function' ? onOpenComments : () => {};
    this.onOpenAuth = typeof onOpenAuth === 'function' ? onOpenAuth : () => {};
    this.onToast = typeof onToast === 'function' ? onToast : () => {};
    this.onOpenProfile = typeof onOpenProfile === 'function' ? onOpenProfile : () => {};
    this.onOpenStory = typeof onOpenStory === 'function' ? onOpenStory : () => {};
    this.onAddStory = typeof onAddStory === 'function' ? onAddStory : () => {};
    this.onSavedChange = typeof onSavedChange === 'function' ? onSavedChange : () => {};
    this.flashcardStore = flashcardStore || null;

    this.items = [];
    this.creators = [];
    this.storyGroups = [];
    this.feedTab = 'videos'; // 'videos' | 'following' | 'creators'
    this.searchQuery = '';
    this.searchTab = 'videos'; // 'videos' | 'people'
    this.searchVideos = [];
    this.searchPeople = [];
    this.searchLoading = false;
    this._searchTimer = null;
    this.lastTapInfo = { id: '', time: 0 };
    this.singleTapTimer = null;
    this.nextCursor = null;
    this.hasMore = false;
    this.loading = false;
    this.mode = 'video'; // 'video' | 'text'
    this.cardModes = new Map(); // per-piece mode override
    this.savedIds = readSavedSet();
    this.activeIndex = 0;
    this.muted = true;
    this.openMenuId = null;
    this.isActive = false;

    // Create modal state
    this.modalOpen = false;
    this.createFormat = 'video';
    this.pendingMedia = null;
    this.createFlashcards = [{ tag: 'Clave', front: '', back: '' }];
    this.createError = '';
    this.createPiiWarning = '';
    this.publishing = false;

    this._renderShell();
    this._bindEvents();
  }

  _authHeaders(withJson = false) {
    const h = { Accept: 'application/json' };
    if (withJson) h['Content-Type'] = 'application/json';
    const tok = this.chatService?.getToken?.();
    if (tok) h.Authorization = `Bearer ${tok}`;
    return h;
  }

  _isLoggedIn() {
    return Boolean(this.chatService?.getToken?.());
  }

  _getCardMode(item) {
    return this.cardModes.get(item.id) || this.mode || item.format || 'video';
  }

  async onEnter() {
    this.isActive = true;
    await Promise.all([
      this.loadStoriesBar(),
      this.feedTab === 'creators' ? this.loadCreators() : this.loadFeed({ reset: this.items.length === 0 }),
    ]);
    this._syncActiveVideoPlayback();
  }

  async loadStoriesBar() {
    try {
      const res = await fetch('/api/social/stories/feed', { headers: this._authHeaders(), cache: 'no-store' });
      const data = res.ok ? await res.json().catch(() => null) : null;
      this.storyGroups = Array.isArray(data?.groups) ? data.groups : [];
      this._renderStoriesBar();
    } catch {
      // non-fatal
    }
  }

  async loadCreators() {
    try {
      const res = await fetch('/api/social/users', { headers: this._authHeaders(), cache: 'no-store' });
      const data = res.ok ? await res.json().catch(() => null) : null;
      this.creators = Array.isArray(data?.users) ? data.users : [];
    } catch {
      this.creators = [];
    }
    this._renderFeedList();
  }

  openCreateModal() {
    this._openCreateModal();
  }

  switchToCreatorsTab() {
    this.feedTab = 'creators';
    this._renderFeedTabs();
    this.loadCreators();
  }

  jumpToPost(postObj) {
    if (!postObj?.id) return;
    this.feedTab = 'videos';
    this.items = [postObj, ...this.items.filter((x) => x.id !== postObj.id)];
    this._renderFeedTabs();
    this._renderFeedList();
    const vp = this.root?.querySelector('#comm-viewport');
    if (vp) vp.scrollTop = 0;
    this._syncActiveVideoPlayback();
  }

  onLeave() {
    this.isActive = false;
    this.openMenuId = null;
    this.root?.querySelectorAll('video').forEach((v) => {
      try { v.pause(); } catch {}
    });
  }

  getSavedIds() {
    return [...this.savedIds];
  }

  setSavedIds(idsArr) {
    if (!Array.isArray(idsArr)) return;
    this.savedIds = new Set(idsArr.filter((x) => typeof x === 'string' && x));
    writeSavedSet(this.savedIds);
    if (this.isActive && !this.searchQuery && this.feedTab !== 'creators') {
      const vp = this.root?.querySelector('#comm-viewport');
      const sc = vp ? vp.scrollTop : 0;
      this._renderFeedList();
      if (vp) vp.scrollTop = sc;
    }
  }

  updateCommentCount(postId, count) {
    const target = this.items.find((it) => it.id === postId);
    if (target) target.comment_count = Number(count || 0);
    const label = this.root?.querySelector(`[data-cmt-post="${CSS.escape(postId)}"] .comm-rail-label`);
    if (label) label.textContent = count > 0 ? String(count) : 'Comentar';
  }

  async loadFeed({ reset = false } = {}) {
    if (this.loading) return;
    this.loading = true;
    if (reset) {
      this.nextCursor = null;
      this.hasMore = false;
      this._renderFeedList();
    }
    try {
      const qs = new URLSearchParams({ limit: '10' });
      if (this.feedTab === 'following') qs.set('filter', 'following');
      if (!reset && this.nextCursor) qs.set('cursor', this.nextCursor);
      const res = await fetch(`/api/community/feed?${qs.toString()}`, {
        headers: this._authHeaders(),
        cache: 'no-store',
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.message || 'No se pudo cargar Comunidad.');
      const incoming = Array.isArray(data.items) ? data.items : [];
      if (reset) {
        this.items = incoming;
      } else {
        const seen = new Set(this.items.map((x) => x.id));
        incoming.forEach((x) => {
          if (!seen.has(x.id)) this.items.push(x);
        });
      }
      this.nextCursor = data.next_cursor || null;
      this.hasMore = Boolean(data.has_more);
    } catch (err) {
      this.onToast(err?.message || 'Error al cargar Comunidad.');
    } finally {
      this.loading = false;
      this._renderFeedList();
      this._syncActiveVideoPlayback();
    }
  }

  _renderShell() {
    this.root.innerHTML = `
      <div class="comm-frame">
        <header class="comm-topbar" aria-label="Cabecera de Comunidad">
          <div class="comm-topbar__brand">
            <img src="assets/icons/swipe-icon.svg" alt="Swipe" width="22" height="22" class="comm-topbar__logo" />
            <span class="comm-topbar__title">Comunidad</span>
          </div>
          <div class="comm-mode-switch" role="group" aria-label="Modo de Comunidad">
            <button type="button" class="comm-mode-btn is-active" data-comm-mode="video" aria-pressed="true">Vídeo</button>
            <button type="button" class="comm-mode-btn" data-comm-mode="text" aria-pressed="false">Texto</button>
          </div>
          <div class="comm-topbar__actions">
            <button type="button" class="comm-publish-btn" id="btn-comm-open-create" aria-label="Crear vídeo o pieza">
              ${ICONS.plus}
              <span>Crear</span>
            </button>
            <button type="button" class="comm-profile-btn" id="btn-comm-open-profile" aria-label="Mi perfil">
              <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg>
            </button>
          </div>
        </header>

        <div class="comm-subbar">
          <div class="comm-search-wrap">
            <input type="search" id="comm-search-input" class="comm-search-input" placeholder="Buscar vídeos o personas…" autocomplete="off" aria-label="Buscar en Comunidad" />
            <button type="button" id="btn-comm-search-clear" class="comm-search-clear" aria-label="Limpiar búsqueda" hidden>×</button>
          </div>
          <div class="comm-feed-tabs" role="tablist" aria-label="Explorar Comunidad">
            <button type="button" class="comm-feed-tab is-active" data-comm-tab="videos" role="tab">Vídeos</button>
            <button type="button" class="comm-feed-tab" data-comm-tab="following" role="tab">Siguiendo</button>
            <button type="button" class="comm-feed-tab" data-comm-tab="creators" role="tab">Creadores</button>
          </div>
          <div class="comm-stories-bar" id="comm-stories-bar" aria-label="Historias activas 24 h"></div>
        </div>

        <div class="comm-viewport" id="comm-viewport" role="feed" aria-label="Piezas de la comunidad"></div>
      </div>
      <div id="comm-modal-host"></div>
    `;
    this._renderStoriesBar();
  }

  _renderFeedTabs() {
    this.root.querySelectorAll('[data-comm-tab]').forEach((b) => {
      b.classList.toggle('is-active', b.dataset.commTab === this.feedTab);
    });
  }

  _renderStoriesBar() {
    const bar = this.root?.querySelector('#comm-stories-bar');
    if (!bar) return;
    const addBtn = `
      <button type="button" class="comm-story-pill is-add" data-comm-add-story="1" aria-label="Subir historia">
        <span class="comm-story-ring is-add">＋</span>
        <span class="comm-story-name">Historia</span>
      </button>
    `;
    const groupsHtml = (this.storyGroups || [])
      .map(
        (g) => `
        <button type="button" class="comm-story-pill" data-comm-open-story="${esc(g.user.id)}" aria-label="Historia de @${esc(g.user.username)}">
          <span class="comm-story-ring has-story">
            ${g.user.avatar_url ? `<img src="${esc(g.user.avatar_url)}" alt="@${esc(g.user.username)}" />` : `<span>${esc((g.user.username || 'U').slice(0, 1).toUpperCase())}</span>`}
          </span>
          <span class="comm-story-name">${esc(g.is_me ? 'Tú' : g.user.username)}</span>
        </button>`
      )
      .join('');
    bar.innerHTML = addBtn + groupsHtml;
  }

  async runSearch(rawQuery) {
    const q = String(rawQuery || '').trim();
    this.searchQuery = q;
    const clearBtn = this.root?.querySelector('#btn-comm-search-clear');
    if (clearBtn) clearBtn.hidden = !q;
    if (!q) {
      this.searchVideos = [];
      this.searchPeople = [];
      this.searchLoading = false;
      this._renderFeedList();
      this._syncActiveVideoPlayback();
      return;
    }
    this.searchLoading = true;
    this._renderFeedList();
    try {
      const [vRes, pRes] = await Promise.all([
        fetch(`/api/community/feed?limit=20&q=${encodeURIComponent(q)}`, { headers: this._authHeaders(), cache: 'no-store' }),
        fetch(`/api/social/users?q=${encodeURIComponent(q)}`, { headers: this._authHeaders(), cache: 'no-store' }),
      ]);
      const vData = vRes.ok ? await vRes.json().catch(() => null) : null;
      const pData = pRes.ok ? await pRes.json().catch(() => null) : null;
      if (this.searchQuery !== q) return;
      this.searchVideos = Array.isArray(vData?.items) ? vData.items : [];
      this.searchPeople = Array.isArray(pData?.users) ? pData.users : [];
    } catch {
      this.searchVideos = [];
      this.searchPeople = [];
    } finally {
      this.searchLoading = false;
      this._renderFeedList();
    }
  }

  _renderFeedList() {
    const vp = this.root.querySelector('#comm-viewport');
    if (!vp) return;

    this.root.querySelectorAll('[data-comm-mode]').forEach((btn) => {
      const act = btn.dataset.commMode === this.mode;
      btn.classList.toggle('is-active', act);
      btn.setAttribute('aria-pressed', String(act));
    });

    this._renderFeedTabs();

    // Comunidad Search Results Panel (Vídeos | Personas)
    if (this.searchQuery) {
      const tabsHtml = `
        <div class="comm-search-tabs" role="tablist" aria-label="Resultados de búsqueda">
          <button type="button" class="comm-search-tab${this.searchTab === 'videos' ? ' is-active' : ''}" data-comm-search-tab="videos" role="tab">Vídeos (${this.searchVideos.length})</button>
          <button type="button" class="comm-search-tab${this.searchTab === 'people' ? ' is-active' : ''}" data-comm-search-tab="people" role="tab">Personas (${this.searchPeople.length})</button>
        </div>
      `;
      if (this.searchLoading) {
        vp.innerHTML = `<div class="comm-search-panel">${tabsHtml}<div class="comm-empty"><div class="comm-spinner"></div><p>Buscando «${esc(this.searchQuery)}»…</p></div></div>`;
        return;
      }
      if (this.searchTab === 'people') {
        vp.innerHTML = `<div class="comm-search-panel">${tabsHtml}${
          this.searchPeople.length
            ? `<div class="comm-creators-list">
                ${this.searchPeople
                  .map(
                    (u) => `
                    <article class="comm-creator-card">
                      <button type="button" class="comm-creator-main" data-comm-open-profile="${esc(u.username)}">
                        <span class="comm-story-ring${u.has_active_stories ? ' has-story' : ''}">
                          ${u.avatar_url ? `<img src="${esc(u.avatar_url)}" alt="@${esc(u.username)}" />` : `<span>${esc((u.username || 'U').slice(0, 1).toUpperCase())}</span>`}
                        </span>
                        <div class="comm-creator-info">
                          <strong>${esc(u.display_name)}</strong>
                          <span>@${esc(u.username)} · ${u.posts_count} posts · ${u.followers_count} seg.</span>
                        </div>
                      </button>
                      ${u.is_me ? '' : `<button type="button" class="btn ${u.is_following ? 'btn-ghost' : 'btn-primary'} btn-sm" data-comm-follow-user="${esc(u.id)}">${u.is_following ? 'Siguiendo' : 'Seguir'}</button>`}
                    </article>`
                  )
                  .join('')}
               </div>`
            : `<div class="comm-empty"><p>No se encontraron personas para «${esc(this.searchQuery)}».</p></div>`
        }</div>`;
      } else {
        vp.innerHTML = `<div class="comm-search-panel">${tabsHtml}${
          this.searchVideos.length
            ? `<div class="comm-search-videos">
                ${this.searchVideos
                  .map(
                    (it) => `
                    <button type="button" class="comm-search-video-card" data-comm-open-search-post="${esc(it.id)}">
                      <span class="comm-sv-thumb">
                        ${
                          it.media_kind === 'video'
                            ? `<video src="${esc(it.media_url)}" muted playsinline preload="metadata"></video><span class="prof-grid-badge">▶</span>`
                            : it.media_url && it.media_kind !== 'none'
                              ? `<img src="${esc(it.media_url)}" alt="${esc(it.headline)}" loading="lazy" />`
                              : `<span class="comm-sv-txt">TXT</span>`
                        }
                      </span>
                      <span class="comm-sv-info">
                        <strong>${esc(it.headline)}</strong>
                        <span>@${esc(it.author?.username || 'usuario')} · ${esc(it.category_label || 'Comunidad')} · ♥ ${Number(it.likes_count || 0)}</span>
                      </span>
                    </button>`
                  )
                  .join('')}
               </div>`
            : `<div class="comm-empty"><p>No se encontraron vídeos ni piezas para «${esc(this.searchQuery)}».</p></div>`
        }</div>`;
      }
      return;
    }

    if (this.feedTab === 'creators') {
      vp.innerHTML = this.creators.length
        ? `<div class="comm-creators-list">
            ${this.creators
              .map(
                (u) => `
                <article class="comm-creator-card">
                  <button type="button" class="comm-creator-main" data-comm-open-profile="${esc(u.username)}">
                    <span class="comm-story-ring${u.has_active_stories ? ' has-story' : ''}">
                      ${u.avatar_url ? `<img src="${esc(u.avatar_url)}" alt="@${esc(u.username)}" />` : `<span>${esc((u.username || 'U').slice(0, 1).toUpperCase())}</span>`}
                    </span>
                    <div class="comm-creator-info">
                      <strong>${esc(u.display_name)}</strong>
                      <span>@${esc(u.username)} · ${u.posts_count} posts · ${u.followers_count} seg.</span>
                    </div>
                  </button>
                  ${u.is_me ? '' : `<button type="button" class="btn ${u.is_following ? 'btn-ghost' : 'btn-primary'} btn-sm" data-comm-follow-user="${esc(u.id)}">${u.is_following ? 'Siguiendo' : 'Seguir'}</button>`}
                </article>`
              )
              .join('')}
           </div>`
        : `<div class="comm-empty"><p>Todavía no hay creadores registrados.</p></div>`;
      return;
    }

    if (this.loading && this.items.length === 0) {
      vp.innerHTML = `
        <div class="comm-empty">
          <div class="comm-spinner" aria-hidden="true"></div>
          <p>Cargando Comunidad…</p>
        </div>
      `;
      return;
    }

    if (this.items.length === 0) {
      vp.innerHTML = `
        <div class="comm-empty">
          <span class="comm-empty__badge">Nuevo feed</span>
          <h2>Estrena Comunidad</h2>
          <p>Sube vídeos cortos, imágenes o resúmenes con flashcards para que la comunidad los comente y guarde.</p>
          <button type="button" class="btn btn-primary" data-comm-trigger-create="1">Publicar la primera pieza</button>
        </div>
      `;
      return;
    }

    vp.innerHTML = this.items.map((item, idx) => this._renderCardHtml(item, idx)).join('');
  }

  _renderCardHtml(item, idx) {
    const cardMode = this._getCardMode(item);
    const isText = cardMode === 'text';
    const isSaved = this.savedIds.has(item.id);
    const author = item.author || {};
    const handle = `@${esc(author.username || 'usuario')}`;
    const avatarHtml = author.avatar_url
      ? `<img src="${esc(author.avatar_url)}" alt="${handle}" class="comm-author-avatar" loading="lazy" />`
      : `<span class="comm-author-avatar comm-author-avatar--fallback">${esc((author.username || 'U').slice(0, 1).toUpperCase())}</span>`;
    const beats = Array.isArray(item.summary_beats) ? item.summary_beats : [];
    const flashcards = Array.isArray(item.flashcards) ? item.flashcards : [];
    const validSrc = safeUrl(item.source_url);
    const hasMedia = item.media_url && item.media_kind !== 'none';
    const isMenuOpen = this.openMenuId === item.id;
    const isDeckSaved = Boolean(this.flashcardStore?.isDeckSaved?.(item.id));

    let mediaHtml = '';
    if (hasMedia && (item.media_kind === 'image' || item.media_kind === 'gif')) {
      mediaHtml = `<img src="${esc(item.media_url)}" alt="${esc(item.headline)}" class="comm-media-el" loading="${idx < 2 ? 'eager' : 'lazy'}" data-comm-lightbox="${esc(item.media_url)}" data-comm-lb-kind="image" data-comm-lb-title="${esc(item.headline)}" />`;
    } else if (hasMedia && item.media_kind === 'video') {
      mediaHtml = `
        <video
          src="${esc(item.media_url)}"
          class="comm-media-el comm-video-el"
          playsinline
          webkit-playsinline
          loop
          ${this.muted ? 'muted' : ''}
          preload="${idx < 2 ? 'auto' : 'metadata'}"
          data-comm-video-id="${esc(item.id)}"
        ></video>
        <button type="button" class="comm-mute-pill" data-comm-toggle-mute="1" aria-label="${this.muted ? 'Activar sonido' : 'Silenciar'}">
          ${this.muted ? ICONS.volumeOff : ICONS.volumeOn}
          <span>${this.muted ? 'Silenciado' : 'Sonido'}</span>
        </button>
      `;
    } else {
      mediaHtml = `
        <div class="comm-media-fallback">
          <span class="comm-cat-pill">${esc(item.category_label || 'Comunidad')}</span>
          <p class="comm-fallback-hook">${esc(item.headline)}</p>
        </div>
      `;
    }

    const cardsHtml = flashcards.length
      ? flashcards
          .map(
            (fc) => `
            <button type="button" class="comm-fc" data-comm-fc-flip="1" aria-label="Girar flashcard">
              <div class="comm-fc__inner">
                <div class="comm-fc__face comm-fc__front">
                  <span class="comm-fc__tag">${esc(fc.tag || 'Clave')}</span>
                  <strong>${esc(fc.front)}</strong>
                  <small>Toca para ver respuesta</small>
                </div>
                <div class="comm-fc__face comm-fc__back">
                  <span class="comm-fc__tag">Respuesta</span>
                  <p>${esc(fc.back)}</p>
                </div>
              </div>
            </button>`
          )
          .join('')
      : `<div class="comm-fc-empty">Esta pieza aún no incluye flashcards.</div>`;

    return `
      <article class="comm-card${isText ? ' is-text-mode' : ''}" data-comm-id="${esc(item.id)}" data-comm-index="${idx}">
        <div class="comm-stage">
          ${
            isText
              ? `
            <div class="comm-text-surface">
              <div class="comm-text-head">
                <span class="comm-cat-pill">${esc(item.category_label || 'Comunidad')}</span>
                <span class="comm-time">${esc(relativeTimeEs(item.created_at))}</span>
              </div>
              <h2 class="comm-text-headline">${esc(item.headline)}</h2>
              <ul class="comm-beats-list">
                ${beats.map((b) => `<li>${esc(b)}</li>`).join('')}
              </ul>
              ${item.takeaway ? `<div class="comm-takeaway-box"><strong>Quédate con esto</strong><p>${esc(item.takeaway)}</p></div>` : ''}
              ${
                flashcards.length
                  ? `
                <div class="comm-fc-section">
                  <div class="comm-fc-section__head">
                    <span>Flashcards (${flashcards.length})</span>
                    <button type="button" class="btn btn-ghost btn-sm" data-comm-save-deck="${esc(item.id)}">${isDeckSaved ? 'Guardado en Repaso' : 'Guardar mazo'}</button>
                  </div>
                  <div class="comm-fc-grid">${cardsHtml}</div>
                </div>`
                  : ''
              }
              ${validSrc ? `<a href="${esc(validSrc)}" target="_blank" rel="noopener noreferrer" class="comm-source-link">Ver fuente verificada ↗</a>` : ''}
            </div>
          `
              : `
            <div class="comm-media-wrap">
              ${mediaHtml}
              <div class="comm-scrim" aria-hidden="true"></div>
              <div class="comm-overlay-info">
                <div class="comm-author-row">
                  <button type="button" class="comm-author-btn" data-comm-open-profile="${esc(author.username || author.id || '')}" aria-label="Ver perfil de ${handle}">
                    ${avatarHtml}
                    <span class="comm-author-handle">${handle}</span>
                  </button>
                  <span class="comm-time">· ${esc(relativeTimeEs(item.created_at))}</span>
                  <span class="comm-cat-pill">${esc(item.category_label || 'Comunidad')}</span>
                </div>
                <h2 class="comm-headline">${esc(item.headline)}</h2>
                ${beats[0] ? `<p class="comm-beat-preview">${esc(beats[0])}</p>` : ''}
                ${item.takeaway ? `<p class="comm-takeaway-inline"><strong>Clave:</strong> ${esc(item.takeaway)}</p>` : ''}
                ${validSrc ? `<a href="${esc(validSrc)}" target="_blank" rel="noopener noreferrer" class="comm-source-pill">Fuente ↗</a>` : ''}
              </div>
            </div>
          `
          }
        </div>

        <aside class="comm-rail" aria-label="Acciones de la pieza">
          <button type="button" class="comm-rail-btn${item.liked_by_me ? ' is-liked' : ''}" data-comm-like="${esc(item.id)}" aria-label="Me gusta" aria-pressed="${Boolean(item.liked_by_me)}">
            ${item.liked_by_me ? ICONS.heartFilled : ICONS.heart}
            <span class="comm-rail-label">${Number(item.likes_count || 0)}</span>
          </button>

          <button type="button" class="comm-rail-btn" data-cmt-post="${esc(item.id)}" data-comm-comment="${esc(item.id)}" aria-label="Comentar">
            ${ICONS.comment}
            <span class="comm-rail-label">${Number(item.comment_count || 0) > 0 ? Number(item.comment_count) : 'Comentar'}</span>
          </button>

          <button type="button" class="comm-rail-btn${isSaved ? ' is-saved' : ''}" data-comm-save="${esc(item.id)}" aria-label="Guardar" aria-pressed="${isSaved}">
            ${isSaved ? ICONS.bookmarkFilled : ICONS.bookmark}
            <span class="comm-rail-label">${isSaved ? 'Guardado' : 'Guardar'}</span>
          </button>

          <button type="button" class="comm-rail-btn" data-comm-share="${esc(item.id)}" aria-label="Compartir">
            ${ICONS.share}
            <span class="comm-rail-label">Enviar</span>
          </button>

          <button type="button" class="comm-rail-btn comm-rail-toggle" data-comm-card-mode="${esc(item.id)}" aria-label="${isText ? 'Ver vídeo' : 'Ver texto'}">
            <span class="comm-rail-chip">${isText ? 'Vídeo' : 'Texto'}</span>
          </button>

          <div class="comm-menu-wrap">
            <button type="button" class="comm-rail-btn" data-comm-menu="${esc(item.id)}" aria-label="Más opciones">
              ${ICONS.more}
            </button>
            ${
              isMenuOpen
                ? `
              <div class="comm-popover" role="menu">
                ${item.is_mine ? `<button type="button" role="menuitem" class="is-danger" data-comm-delete="${esc(item.id)}">Borrar pieza</button>` : ''}
                <button type="button" role="menuitem" data-comm-report="${esc(item.id)}">Reportar pieza</button>
                ${!item.is_mine && author.id ? `<button type="button" role="menuitem" class="is-danger" data-comm-block="${esc(author.id)}" data-comm-block-name="${esc(author.username || 'usuario')}">Bloquear @${esc(author.username || 'usuario')}</button>` : ''}
              </div>`
                : ''
            }
          </div>
        </aside>
      </article>
    `;
  }

  _syncActiveVideoPlayback() {
    if (!this.isActive || this.modalOpen) {
      this.root?.querySelectorAll('video').forEach((v) => { try { v.pause(); } catch {} });
      return;
    }
    const vp = this.root?.querySelector('#comm-viewport');
    if (!vp) return;
    const h = vp.clientHeight || 1;
    const idx = Math.max(0, Math.round(vp.scrollTop / h));
    this.activeIndex = idx;

    this.root.querySelectorAll('.comm-card').forEach((card, i) => {
      const v = card.querySelector('video');
      if (!v) return;
      v.muted = this.muted;
      if (i === idx && !card.classList.contains('is-text-mode')) {
        const p = v.play();
        if (p && typeof p.catch === 'function') p.catch(() => {});
      } else {
        try { v.pause(); } catch {}
      }
    });

    if (this.hasMore && !this.loading && idx >= this.items.length - 3) {
      this.loadFeed({ reset: false });
    }
  }

  _openCreateModal() {
    this.modalOpen = true;
    this.createError = '';
    this.createPiiWarning = '';
    this.pendingMedia = null;
    this.createFormat = this.mode === 'text' ? 'text' : 'video';
    this.createFlashcards = [{ tag: 'Clave', front: '', back: '' }];
    this._syncActiveVideoPlayback();
    this._renderCreateModal();
  }

  _closeCreateModal() {
    this.modalOpen = false;
    if (this.pendingMedia?.previewUrl) {
      try { URL.revokeObjectURL(this.pendingMedia.previewUrl); } catch {}
    }
    this.pendingMedia = null;
    const host = this.root.querySelector('#comm-modal-host');
    if (host) host.innerHTML = '';
    this._syncActiveVideoPlayback();
  }

  _renderCreateModal() {
    const host = this.root.querySelector('#comm-modal-host');
    if (!host) return;

    if (!this._isLoggedIn()) {
      host.innerHTML = `
        <div class="comm-modal-backdrop" data-comm-close-modal="1">
          <div class="comm-modal-card" role="dialog" aria-modal="true" aria-label="Inicia sesión para publicar">
            <div class="comm-modal-head">
              <h3>Publicar en Comunidad</h3>
              <button type="button" class="comm-modal-close" data-comm-close-modal="1" aria-label="Cerrar">×</button>
            </div>
            <p class="comm-modal-note">Para subir piezas propias, comentar o moderar en Comunidad necesitas una cuenta gratuita de Swipe. Ver el feed es siempre abierto sin cuenta.</p>
            <div class="comm-modal-actions">
              <button type="button" class="btn btn-primary" data-comm-go-auth="1">Iniciar sesión / Crear cuenta</button>
              <button type="button" class="btn btn-ghost" data-comm-close-modal="1">Seguir mirando</button>
            </div>
          </div>
        </div>
      `;
      return;
    }

    const catOptions = CATEGORIES.map(
      (c) => `<option value="${esc(c.slug)}">${esc(c.label)}</option>`
    ).join('');

    const previewHtml = this.pendingMedia
      ? `
        <div class="comm-upload-preview">
          ${
            this.pendingMedia.kind === 'video'
              ? `<video src="${esc(this.pendingMedia.previewUrl)}" muted playsinline loop autoplay controls class="comm-upload-thumb"></video>`
              : `<img src="${esc(this.pendingMedia.previewUrl)}" alt="Vista previa" class="comm-upload-thumb" />`
          }
          <div class="comm-upload-meta">
            <span>${this.pendingMedia.kind.toUpperCase()} · ${Math.round(this.pendingMedia.byteSize / 1024)} KB${this.pendingMedia.durationSec ? ` · ${this.pendingMedia.durationSec} s` : ''}</span>
            <button type="button" class="btn btn-ghost btn-sm" data-comm-clear-media="1">Quitar</button>
          </div>
        </div>
      `
      : '';

    const fcRowsHtml = this.createFlashcards
      .map(
        (fc, i) => `
        <div class="comm-fc-editor-row" data-fc-idx="${i}">
          <div class="comm-fc-editor-top">
            <span>Flashcard ${i + 1}</span>
            ${this.createFlashcards.length > 1 ? `<button type="button" class="comm-fc-remove" data-comm-fc-del="${i}">Quitar</button>` : ''}
          </div>
          <input type="text" class="text-input" data-fc-field="front" data-fc-idx="${i}" maxlength="180" value="${esc(fc.front)}" placeholder="Pregunta o concepto…" />
          <input type="text" class="text-input" data-fc-field="back" data-fc-idx="${i}" maxlength="320" value="${esc(fc.back)}" placeholder="Respuesta corta…" />
        </div>
      `
      )
      .join('');

    host.innerHTML = `
      <div class="comm-modal-backdrop" data-comm-close-modal="1">
        <div class="comm-modal-card" role="dialog" aria-modal="true" aria-label="Crear pieza en Comunidad">
          <div class="comm-modal-head">
            <h3>Nueva pieza en Comunidad</h3>
            <button type="button" class="comm-modal-close" data-comm-close-modal="1" aria-label="Cerrar">×</button>
          </div>

          <form id="comm-create-form" class="comm-create-form" novalidate>
            <div class="comm-format-pills" role="group" aria-label="Formato inicial">
              <button type="button" class="comm-format-pill${this.createFormat === 'video' ? ' is-active' : ''}" data-comm-create-fmt="video">Vídeo / Imagen</button>
              <button type="button" class="comm-format-pill${this.createFormat === 'text' ? ' is-active' : ''}" data-comm-create-fmt="text">Texto con flashcards</button>
            </div>

            <label class="comm-field">
              <span>Tema *</span>
              <select id="comm-input-cat" class="text-input">${catOptions}</select>
            </label>

            <label class="comm-field">
              <span>Titular gancho *</span>
              <input type="text" id="comm-input-headline" class="text-input" maxlength="120" required placeholder="Ej.: Cómo recuerdo fórmulas en 2 minutos" />
            </label>

            <label class="comm-field">
              <span>Explicación / puntos clave (1 por línea) *</span>
              <textarea id="comm-input-summary" class="text-input" rows="3" maxlength="1200" required placeholder="Idea principal…&#10;Ejemplo o dato concreto…"></textarea>
            </label>

            <label class="comm-field">
              <span>Quédate con esto (opcional)</span>
              <input type="text" id="comm-input-takeaway" class="text-input" maxlength="220" placeholder="La conclusión en una frase" />
            </label>

            <label class="comm-field">
              <span>Enlace de fuente https:// (opcional)</span>
              <input type="url" id="comm-input-source" class="text-input" maxlength="420" placeholder="https://…" />
            </label>

            <div class="comm-field">
              <span>Imagen o vídeo propio (opcional · 0 €/mes)</span>
              <label class="comm-file-drop">
                <input type="file" id="comm-input-file" accept="image/jpeg,image/png,image/webp,image/gif,video/mp4,video/webm,video/quicktime" hidden />
                <span>Elegir imagen, GIF o vídeo corto</span>
              </label>
              <small class="comm-limits-note">
                Límites gratis: imagen ≤ ${Math.round(MEDIA_LIMITS.imageMaxBytes / 1024)} KB (se comprime sola) · GIF ≤ ${Math.round(MEDIA_LIMITS.gifMaxBytes / 1024)} KB · vídeo MP4/WebM ≤ ${(MEDIA_LIMITS.videoMaxBytes / 1024 / 1024).toFixed(1)} MB y ≤ ${MEDIA_LIMITS.videoMaxSeconds} s. Sin ejecutables ni SVG.
              </small>
              <div id="comm-upload-preview-slot">${previewHtml}</div>
            </div>

            <div class="comm-field">
              <div class="comm-fc-header">
                <span>Flashcards (opcional, máx. 5)</span>
                ${this.createFlashcards.length < 5 ? '<button type="button" class="btn btn-ghost btn-sm" id="btn-comm-add-fc">+ Añadir</button>' : ''}
              </div>
              <div id="comm-fc-editor-list">${fcRowsHtml}</div>
            </div>

            <div id="comm-pii-warning" class="comm-pii-warning" ${this.createPiiWarning ? '' : 'hidden'}>${esc(this.createPiiWarning)}</div>
            <div id="comm-create-error" class="comm-create-error" ${this.createError ? '' : 'hidden'}>${esc(this.createError)}</div>

            <div class="comm-modal-actions">
              <button type="submit" class="btn btn-primary" id="btn-comm-submit" ${this.publishing ? 'disabled' : ''}>
                ${this.publishing ? 'Publicando…' : 'Publicar pieza'}
              </button>
              <button type="button" class="btn btn-ghost" data-comm-close-modal="1">Cancelar</button>
            </div>
          </form>
        </div>
      </div>
    `;
  }

  _updatePiiBanner() {
    const h = this.root.querySelector('#comm-input-headline')?.value || '';
    const s = this.root.querySelector('#comm-input-summary')?.value || '';
    const t = this.root.querySelector('#comm-input-takeaway')?.value || '';
    const scan = scanTextSafety(`${h} ${s} ${t}`);
    this.createPiiWarning = scan.piiWarning || '';
    const warnEl = this.root.querySelector('#comm-pii-warning');
    if (warnEl) {
      warnEl.textContent = scan.blocked ? scan.reason : this.createPiiWarning;
      warnEl.hidden = !scan.blocked && !this.createPiiWarning;
    }
  }

  async _handleCreateSubmit(form) {
    if (this.publishing) return;
    const headline = form.querySelector('#comm-input-headline')?.value?.trim() || '';
    const summary = form.querySelector('#comm-input-summary')?.value?.trim() || '';
    const takeaway = form.querySelector('#comm-input-takeaway')?.value?.trim() || '';
    const sourceUrl = form.querySelector('#comm-input-source')?.value?.trim() || '';
    const category = form.querySelector('#comm-input-cat')?.value || 'curiosidades';

    const scan = scanTextSafety(`${headline} ${summary} ${takeaway} ${sourceUrl}`);
    if (scan.blocked) {
      this._showCreateError(scan.reason);
      return;
    }
    if (headline.length < 4) {
      this._showCreateError('Escribe un titular claro (mínimo 4 caracteres).');
      return;
    }
    const beats = summary.split(/\n+/).map((x) => x.trim()).filter(Boolean).slice(0, 5);
    if (!beats.length) {
      this._showCreateError('Añade al menos una línea de explicación.');
      return;
    }

    const flashcards = this.createFlashcards
      .map((fc, i) => ({
        id: `cfc_${i + 1}`,
        tag: fc.tag || 'Clave',
        front: String(fc.front || '').trim(),
        back: String(fc.back || '').trim(),
      }))
      .filter((fc) => fc.front && fc.back);

    this.publishing = true;
    const btn = form.querySelector('#btn-comm-submit');
    if (btn) { btn.disabled = true; btn.textContent = 'Publicando…'; }
    this._showCreateError('');

    try {
      let mediaPayload = { kind: 'none', url: '' };
      if (this.pendingMedia) {
        const upRes = await fetch('/api/media/upload', {
          method: 'POST',
          headers: this._authHeaders(true),
          body: JSON.stringify({
            scope: 'community',
            scope_id: 'new',
            content_type: this.pendingMedia.contentType,
            data_base64: this.pendingMedia.base64,
          }),
        });
        const upData = await upRes.json().catch(() => ({}));
        if (!upRes.ok) throw new Error(upData.message || 'No se pudo subir el archivo.');
        mediaPayload = {
          kind: this.pendingMedia.kind,
          url: upData.url,
          duration_sec: this.pendingMedia.durationSec || null,
        };
      }

      const res = await fetch('/api/community/posts', {
        method: 'POST',
        headers: this._authHeaders(true),
        body: JSON.stringify({
          format: this.createFormat,
          category,
          headline,
          summary_beats: beats,
          takeaway,
          source_url: sourceUrl,
          media: mediaPayload,
          flashcards,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.message || 'No se pudo publicar la pieza.');

      if (data.item) {
        this.items.unshift(data.item);
        this.cardModes.set(data.item.id, data.item.format);
      }
      this._closeCreateModal();
      this._renderFeedList();
      const vp = this.root.querySelector('#comm-viewport');
      if (vp) vp.scrollTop = 0;
      this._syncActiveVideoPlayback();
      this.onToast('Pieza publicada en Comunidad');
    } catch (err) {
      this._showCreateError(err?.message || 'Error al publicar.');
    } finally {
      this.publishing = false;
      if (btn) { btn.disabled = false; btn.textContent = 'Publicar pieza'; }
    }
  }

  _showCreateError(msg) {
    this.createError = msg;
    const el = this.root.querySelector('#comm-create-error');
    if (el) {
      el.textContent = msg;
      el.hidden = !msg;
    }
  }

  _bindEvents() {
    this.root.addEventListener('click', async (ev) => {
      const target = ev.target;

      // Mode switcher (top bar)
      const modeBtn = target.closest('[data-comm-mode]');
      if (modeBtn) {
        this.mode = modeBtn.dataset.commMode === 'text' ? 'text' : 'video';
        this.cardModes.clear();
        this._renderFeedList();
        this._syncActiveVideoPlayback();
        return;
      }

      // Open own Profile
      if (target.closest('#btn-comm-open-profile')) {
        this.onOpenProfile('me');
        return;
      }

      // Open author or creator Profile
      const profLink = target.closest('[data-comm-open-profile]');
      if (profLink) {
        const key = profLink.dataset.commOpenProfile;
        if (key) this.onOpenProfile(key);
        return;
      }

      // Stories bar actions
      if (target.closest('[data-comm-add-story]')) {
        this.onAddStory();
        return;
      }
      const stoBtn = target.closest('[data-comm-open-story]');
      if (stoBtn) {
        const g = this.storyGroups.find((x) => x.user.id === stoBtn.dataset.commOpenStory);
        if (g) this.onOpenStory(g);
        return;
      }

      // Comunidad feed tabs (Vídeos / Siguiendo / Creadores)
      const tabBtn = target.closest('[data-comm-tab]');
      if (tabBtn) {
        const nextTab = tabBtn.dataset.commTab;
        if (nextTab === this.feedTab && nextTab !== 'creators') return;
        this.feedTab = nextTab;
        this._renderFeedTabs();
        if (nextTab === 'creators') this.loadCreators();
        else this.loadFeed({ reset: true });
        return;
      }

      // Clear Comunidad search
      if (target.closest('#btn-comm-search-clear')) {
        const inp = this.root.querySelector('#comm-search-input');
        if (inp) inp.value = '';
        this.runSearch('');
        return;
      }

      // Search result tabs (Vídeos / Personas)
      const sTabBtn = target.closest('[data-comm-search-tab]');
      if (sTabBtn) {
        this.searchTab = sTabBtn.dataset.commSearchTab === 'people' ? 'people' : 'videos';
        this._renderFeedList();
        return;
      }

      // Open video/piece from search results
      const sPostBtn = target.closest('[data-comm-open-search-post]');
      if (sPostBtn) {
        const found = this.searchVideos.find((x) => x.id === sPostBtn.dataset.commOpenSearchPost);
        if (found) {
          this.searchQuery = '';
          const inp = this.root.querySelector('#comm-search-input');
          if (inp) inp.value = '';
          const clearBtn = this.root.querySelector('#btn-comm-search-clear');
          if (clearBtn) clearBtn.hidden = true;
          this.jumpToPost(found);
        }
        return;
      }

      // Follow button inside Creators list or Search Personas list
      const flwBtn = target.closest('[data-comm-follow-user]');
      if (flwBtn) {
        if (!this._isLoggedIn()) {
          this.onToast('Inicia sesión para seguir a usuarios.');
          this.onOpenAuth();
          return;
        }
        const uid = flwBtn.dataset.commFollowUser;
        const res = await fetch(`/api/social/follow/${encodeURIComponent(uid)}`, {
          method: 'POST',
          headers: this._authHeaders(),
        }).catch(() => null);
        const data = res?.ok ? await res.json().catch(() => null) : null;
        if (data?.ok) {
          for (const arr of [this.creators, this.searchPeople]) {
            const u = arr.find((x) => x.id === uid);
            if (u) { u.is_following = Boolean(data.following); u.followers_count = Number(data.followers_count || 0); }
          }
          this._renderFeedList();
          this.onToast(data.following ? 'Siguiendo al creador' : 'Dejaste de seguir');
        }
        return;
      }

      // Open create modal
      if (target.closest('#btn-comm-open-create') || target.closest('[data-comm-trigger-create]')) {
        this._openCreateModal();
        return;
      }

      // Close modal (ONLY backdrop click itself or explicit close/cancel buttons!)
      if (target.hasAttribute('data-comm-close-modal')) {
        this._closeCreateModal();
        return;
      }
      if (target.closest('[data-comm-go-auth]')) {
        this._closeCreateModal();
        this.onOpenAuth();
        return;
      }

      // Format pills in modal
      const fmtBtn = target.closest('[data-comm-create-fmt]');
      if (fmtBtn) {
        this.createFormat = fmtBtn.dataset.commCreateFmt === 'text' ? 'text' : 'video';
        this.root.querySelectorAll('[data-comm-create-fmt]').forEach((b) => {
          b.classList.toggle('is-active', b.dataset.commCreateFmt === this.createFormat);
        });
        return;
      }

      // Clear selected media in modal
      if (target.closest('[data-comm-clear-media]')) {
        if (this.pendingMedia?.previewUrl) {
          try { URL.revokeObjectURL(this.pendingMedia.previewUrl); } catch {}
        }
        this.pendingMedia = null;
        const slot = this.root.querySelector('#comm-upload-preview-slot');
        if (slot) slot.innerHTML = '';
        return;
      }

      // Add / remove flashcard row in modal
      if (target.closest('#btn-comm-add-fc')) {
        if (this.createFlashcards.length < 5) {
          this.createFlashcards.push({ tag: 'Clave', front: '', back: '' });
          const list = this.root.querySelector('#comm-fc-editor-list');
          if (list) {
            list.innerHTML = this.createFlashcards
              .map(
                (fc, i) => `
                <div class="comm-fc-editor-row" data-fc-idx="${i}">
                  <div class="comm-fc-editor-top">
                    <span>Flashcard ${i + 1}</span>
                    ${this.createFlashcards.length > 1 ? `<button type="button" class="comm-fc-remove" data-comm-fc-del="${i}">Quitar</button>` : ''}
                  </div>
                  <input type="text" class="text-input" data-fc-field="front" data-fc-idx="${i}" maxlength="180" value="${esc(fc.front)}" placeholder="Pregunta o concepto…" />
                  <input type="text" class="text-input" data-fc-field="back" data-fc-idx="${i}" maxlength="320" value="${esc(fc.back)}" placeholder="Respuesta corta…" />
                </div>`
              )
              .join('');
          }
          if (this.createFlashcards.length >= 5) target.closest('#btn-comm-add-fc').remove();
        }
        return;
      }
      const delFc = target.closest('[data-comm-fc-del]');
      if (delFc) {
        const i = Number(delFc.dataset.commFcDel);
        this.createFlashcards.splice(i, 1);
        delFc.closest('.comm-fc-editor-row')?.remove();
        return;
      }

      // Mute / unmute video
      if (target.closest('[data-comm-toggle-mute]')) {
        this.muted = !this.muted;
        this._renderFeedList();
        this._syncActiveVideoPlayback();
        return;
      }

      // Lightbox on community image
      const lb = target.closest('[data-comm-lightbox]');
      if (lb) {
        openMediaLightbox({ type: 'image', src: lb.dataset.commLightbox, caption: lb.dataset.commLbTitle || 'Comunidad' });
        return;
      }

      // Tap / Double-Tap on Comunidad video or media card (double-tap gives LIKE with animated heart & NEVER unlikes!)
      const cardEl = target.closest('.comm-card');
      if (
        cardEl &&
        !cardEl.classList.contains('is-text-mode') &&
        !target.closest('button') &&
        !target.closest('a') &&
        !target.closest('.comm-rail') &&
        !target.closest('.comm-popover') &&
        !target.closest('[data-comm-lightbox]')
      ) {
        const id = cardEl.dataset.commId;
        const now = Date.now();
        if (this.lastTapInfo.id === id && now - this.lastTapInfo.time < 320) {
          clearTimeout(this.singleTapTimer);
          this.singleTapTimer = null;
          this.lastTapInfo = { id: '', time: 0 };
          spawnDoubleTapHeart(cardEl, ev.clientX, ev.clientY);
          if (!this._isLoggedIn()) {
            this.onToast('Crea una cuenta gratis para dar me gusta.');
            return;
          }
          const it = this.items.find((x) => x.id === id);
          if (it && !it.liked_by_me) {
            const res = await fetch(`/api/community/posts/${encodeURIComponent(id)}/like`, {
              method: 'POST',
              headers: this._authHeaders(),
            }).catch(() => null);
            const data = res?.ok ? await res.json().catch(() => null) : null;
            if (data?.ok) {
              it.liked_by_me = Boolean(data.liked);
              it.likes_count = Number(data.likes_count || 0);
              const likeBtn = cardEl.querySelector(`[data-comm-like="${CSS.escape(id)}"]`);
              if (likeBtn) {
                likeBtn.classList.toggle('is-liked', Boolean(data.liked));
                likeBtn.setAttribute('aria-pressed', String(Boolean(data.liked)));
                likeBtn.innerHTML = `${data.liked ? ICONS.heartFilled : ICONS.heart}<span class="comm-rail-label">${Number(data.likes_count || 0)}</span>`;
              }
            }
          }
          return;
        }
        this.lastTapInfo = { id, time: now };
        clearTimeout(this.singleTapTimer);
        const videoEl = target.classList?.contains('comm-video-el') ? target : null;
        if (videoEl) {
          this.singleTapTimer = setTimeout(() => {
            this.singleTapTimer = null;
            if (videoEl.paused) videoEl.play().catch(() => {});
            else videoEl.pause();
          }, 240);
        }
        return;
      }

      // Flashcard flip
      const fcBtn = target.closest('[data-comm-fc-flip]');
      if (fcBtn) {
        fcBtn.classList.toggle('is-flipped');
        return;
      }

      // Save deck to local Repaso SRS
      const deckBtn = target.closest('[data-comm-save-deck]');
      if (deckBtn && this.flashcardStore) {
        const it = this.items.find((x) => x.id === deckBtn.dataset.commSaveDeck);
        if (it) {
          const saved = this.flashcardStore.toggleSaveDeck(it, it.flashcards || []);
          deckBtn.textContent = saved ? 'Guardado en Repaso' : 'Guardar mazo';
          this.onToast(saved ? 'Mazo guardado en Repaso' : 'Mazo quitado de Repaso');
        }
        return;
      }

      // Per-card Vídeo/Texto toggle
      const cmBtn = target.closest('[data-comm-card-mode]');
      if (cmBtn) {
        const id = cmBtn.dataset.commCardMode;
        const it = this.items.find((x) => x.id === id);
        if (it) {
          const next = this._getCardMode(it) === 'text' ? 'video' : 'text';
          this.cardModes.set(id, next);
          const vp = this.root.querySelector('#comm-viewport');
          const scroll = vp ? vp.scrollTop : 0;
          this._renderFeedList();
          if (vp) vp.scrollTop = scroll;
          this._syncActiveVideoPlayback();
        }
        return;
      }

      // Like toggle
      const likeBtn = target.closest('[data-comm-like]');
      if (likeBtn) {
        if (!this._isLoggedIn()) {
          this.onToast('Crea cuenta gratis para dar me gusta.');
          this.onOpenAuth();
          return;
        }
        const id = likeBtn.dataset.commLike;
        const res = await fetch(`/api/community/posts/${encodeURIComponent(id)}/like`, {
          method: 'POST',
          headers: this._authHeaders(),
        }).catch(() => null);
        const data = res ? await res.json().catch(() => ({})) : null;
        if (res?.ok && data) {
          const it = this.items.find((x) => x.id === id);
          if (it) {
            it.liked_by_me = Boolean(data.liked);
            it.likes_count = Number(data.likes_count || 0);
          }
          likeBtn.classList.toggle('is-liked', Boolean(data.liked));
          likeBtn.innerHTML = `${data.liked ? ICONS.heartFilled : ICONS.heart}<span class="comm-rail-label">${Number(data.likes_count || 0)}</span>`;
        }
        return;
      }

      // Open Comments Sheet (`CommentsSheet` reused!)
      const cmtBtn = target.closest('[data-comm-comment]');
      if (cmtBtn) {
        const it = this.items.find((x) => x.id === cmtBtn.dataset.commComment);
        if (it) this.onOpenComments(it);
        return;
      }

      // Local save
      const saveBtn = target.closest('[data-comm-save]');
      if (saveBtn) {
        const id = saveBtn.dataset.commSave;
        if (this.savedIds.has(id)) this.savedIds.delete(id);
        else this.savedIds.add(id);
        writeSavedSet(this.savedIds);
        this.onSavedChange([...this.savedIds]);
        const saved = this.savedIds.has(id);
        saveBtn.classList.toggle('is-saved', saved);
        saveBtn.innerHTML = `${saved ? ICONS.bookmarkFilled : ICONS.bookmark}<span class="comm-rail-label">${saved ? 'Guardado' : 'Guardar'}</span>`;
        this.onToast(saved ? 'Pieza guardada en este dispositivo' : 'Quitada de guardados');
        return;
      }

      // Share
      const shareBtn = target.closest('[data-comm-share]');
      if (shareBtn) {
        const it = this.items.find((x) => x.id === shareBtn.dataset.commShare);
        if (it) {
          const shareUrl = `${window.location.origin}/#comunidad/${it.id}`;
          if (navigator.share) {
            navigator.share({ title: it.headline, text: it.takeaway || it.headline, url: shareUrl }).catch(() => {});
          } else {
            navigator.clipboard?.writeText(shareUrl).catch(() => {});
            this.onToast('Enlace copiado');
          }
        }
        return;
      }

      // Overflow menu
      const menuBtn = target.closest('[data-comm-menu]');
      if (menuBtn) {
        const id = menuBtn.dataset.commMenu;
        this.openMenuId = this.openMenuId === id ? null : id;
        const vp = this.root.querySelector('#comm-viewport');
        const scroll = vp ? vp.scrollTop : 0;
        this._renderFeedList();
        if (vp) vp.scrollTop = scroll;
        return;
      }

      // Delete own post
      const delBtn = target.closest('[data-comm-delete]');
      if (delBtn) {
        const id = delBtn.dataset.commDelete;
        this.openMenuId = null;
        const res = await fetch(`/api/community/posts/${encodeURIComponent(id)}`, {
          method: 'DELETE',
          headers: this._authHeaders(),
        }).catch(() => null);
        if (res?.ok) {
          this.items = this.items.filter((x) => x.id !== id);
          this._renderFeedList();
          this.onToast('Pieza borrada');
        } else {
          this.onToast('No se pudo borrar la pieza.');
        }
        return;
      }

      // Report post
      const repBtn = target.closest('[data-comm-report]');
      if (repBtn) {
        if (!this._isLoggedIn()) {
          this.onToast('Inicia sesión para reportar piezas.');
          this.onOpenAuth();
          return;
        }
        const id = repBtn.dataset.commReport;
        this.openMenuId = null;
        const res = await fetch(`/api/community/posts/${encodeURIComponent(id)}/report`, {
          method: 'POST',
          headers: this._authHeaders(true),
          body: JSON.stringify({ reason: 'contenido inapropiado' }),
        }).catch(() => null);
        this.onToast(res?.ok ? 'Reporte enviado a moderación' : 'No se pudo enviar el reporte.');
        this._renderFeedList();
        return;
      }

      // Block author (reuses chat_blocks)
      const blkBtn = target.closest('[data-comm-block]');
      if (blkBtn) {
        if (!this._isLoggedIn()) {
          this.onToast('Inicia sesión para bloquear usuarios.');
          this.onOpenAuth();
          return;
        }
        const authorId = blkBtn.dataset.commBlock;
        const handle = blkBtn.dataset.commBlockName || 'usuario';
        this.openMenuId = null;
        const res = await fetch('/api/chat/block', {
          method: 'POST',
          headers: this._authHeaders(true),
          body: JSON.stringify({ user_id: authorId }),
        }).catch(() => null);
        if (res?.ok) {
          this.items = this.items.filter((x) => x.author?.id !== authorId);
          this._renderFeedList();
          this.onToast(`@${handle} bloqueado`);
        } else {
          this.onToast('No se pudo bloquear al usuario.');
        }
        return;
      }

      // Dismiss menu when clicking elsewhere
      if (this.openMenuId && !target.closest('.comm-menu-wrap')) {
        this.openMenuId = null;
        const vp = this.root.querySelector('#comm-viewport');
        const scroll = vp ? vp.scrollTop : 0;
        this._renderFeedList();
        if (vp) vp.scrollTop = scroll;
      }
    });

    this.root.addEventListener('change', async (ev) => {
      if (ev.target.id === 'comm-input-file') {
        const file = ev.target.files?.[0];
        ev.target.value = '';
        if (!file) return;
        this._showCreateError('');
        try {
          const prepared = await validateAndPrepareFile(file);
          if (prepared.kind === 'audio') {
            throw new Error('Para Comunidad usa una imagen, GIF o vídeo corto (MP4/WebM).');
          }
          if (this.pendingMedia?.previewUrl) {
            try { URL.revokeObjectURL(this.pendingMedia.previewUrl); } catch {}
          }
          this.pendingMedia = prepared;
          const slot = this.root.querySelector('#comm-upload-preview-slot');
          if (slot) {
            slot.innerHTML = `
              <div class="comm-upload-preview">
                ${
                  prepared.kind === 'video'
                    ? `<video src="${esc(prepared.previewUrl)}" muted playsinline loop autoplay controls class="comm-upload-thumb"></video>`
                    : `<img src="${esc(prepared.previewUrl)}" alt="Vista previa" class="comm-upload-thumb" />`
                }
                <div class="comm-upload-meta">
                  <span>${prepared.kind.toUpperCase()} · ${Math.round(prepared.byteSize / 1024)} KB${prepared.durationSec ? ` · ${prepared.durationSec} s` : ''}</span>
                  <button type="button" class="btn btn-ghost btn-sm" data-comm-clear-media="1">Quitar</button>
                </div>
              </div>
            `;
          }
        } catch (err) {
          this._showCreateError(err?.message || 'Archivo no permitido.');
        }
      }
    });

    this.root.addEventListener('input', (ev) => {
      if (ev.target.id === 'comm-search-input') {
        const val = ev.target.value;
        const clearBtn = this.root.querySelector('#btn-comm-search-clear');
        if (clearBtn) clearBtn.hidden = !String(val || '').trim();
        clearTimeout(this._searchTimer);
        this._searchTimer = setTimeout(() => this.runSearch(val), 220);
        return;
      }
      if (ev.target.dataset?.fcField) {
        const i = Number(ev.target.dataset.fcIdx);
        if (this.createFlashcards[i]) {
          this.createFlashcards[i][ev.target.dataset.fcField] = ev.target.value;
        }
      }
      if (['comm-input-headline', 'comm-input-summary', 'comm-input-takeaway'].includes(ev.target.id)) {
        this._updatePiiBanner();
      }
    });

    this.root.addEventListener('submit', (ev) => {
      if (ev.target.id === 'comm-create-form') {
        ev.preventDefault();
        this._handleCreateSubmit(ev.target);
      }
    });

    // Snap scroll handler (debounced lightly)
    let scrollTimer = null;
    this.root.addEventListener(
      'scroll',
      (ev) => {
        if (ev.target?.id === 'comm-viewport') {
          clearTimeout(scrollTimer);
          scrollTimer = setTimeout(() => this._syncActiveVideoPlayback(), 90);
        }
      },
      true
    );
  }
}
