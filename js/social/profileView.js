/* ==========================================================================
   Swipe v12.0 — Instagram-Style Profile, 24h Stories & Highlights (`profileView.js`)
   - Photo, display name, bio, posts / followers / following counts
   - Follow / Unfollow between users (auth-gated)
   - Upload 24h Stories (image/GIF/video ≤ 1.5 MB) with optional pin to Highlight
   - Highlights (Destacadas) persist permanently beyond 24h
   - Posts | Vídeos 3-column grid; tapping opens post in Comunidad
   - Full-screen Story Viewer + Report / Block / Delete own moderation
   ========================================================================== */

import {
  MEDIA_LIMITS,
  scanTextSafety,
  validateAndPrepareFile,
} from '../media/mediaCatalog.js?v=13.8';
import { openImageCropper } from '../media/imageCropper.js?v=13.8';

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function hoursLeftLabel(expiresIso) {
  if (!expiresIso) return 'Destacada';
  const diffMs = new Date(expiresIso).getTime() - Date.now();
  if (diffMs <= 0) return 'Destacada';
  const hrs = Math.ceil(diffMs / 3600000);
  if (hrs >= 1) return `Caduca en ${hrs} h`;
  const mins = Math.max(1, Math.ceil(diffMs / 60000));
  return `Caduca en ${mins} min`;
}

function renderAvatar(user, cls = 'prof-avatar') {
  if (user?.avatar_url) {
    return `<img src="${esc(user.avatar_url)}" alt="@${esc(user.username || 'usuario')}" class="${cls}" />`;
  }
  const init = String(user?.username || user?.display_name || 'U').replace(/^@/, '').slice(0, 1).toUpperCase();
  return `<span class="${cls} ${cls}--fallback" aria-hidden="true">${esc(init)}</span>`;
}

const SOCIAL_NETWORKS = [
  {
    key: 'instagram',
    label: 'Instagram',
    placeholder: 'https://instagram.com/tuusuario',
    hosts: new Set(['instagram.com', 'www.instagram.com', 'm.instagram.com', 'instagr.am']),
    icon: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="5"/><circle cx="12" cy="12" r="4"/><circle cx="17.5" cy="6.5" r="1" fill="currentColor" stroke="none"/></svg>',
  },
  {
    key: 'x',
    label: 'X',
    placeholder: 'https://x.com/tuusuario',
    hosts: new Set(['x.com', 'www.x.com', 'twitter.com', 'www.twitter.com', 'mobile.twitter.com']),
    icon: '<svg viewBox="0 0 24 24" width="15" height="15" fill="currentColor"><path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z"/></svg>',
  },
  {
    key: 'tiktok',
    label: 'TikTok',
    placeholder: 'https://tiktok.com/@tuusuario',
    hosts: new Set(['tiktok.com', 'www.tiktok.com', 'm.tiktok.com', 'vm.tiktok.com']),
    icon: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 12a4 4 0 1 0 4 4V4a5 5 0 0 0 5 5"/></svg>',
  },
  {
    key: 'youtube',
    label: 'YouTube',
    placeholder: 'https://youtube.com/@tucanal',
    hosts: new Set(['youtube.com', 'www.youtube.com', 'm.youtube.com', 'youtu.be']),
    icon: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2.5" y="5" width="19" height="14" rx="4"/><polygon points="10,9 16,12 10,15" fill="currentColor" stroke="none"/></svg>',
  },
  {
    key: 'website',
    label: 'Web',
    placeholder: 'https://tuweb.com',
    hosts: null,
    icon: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M3 12h18"/><path d="M12 3a14 14 0 0 1 0 18a14 14 0 0 1 0-18"/></svg>',
  },
];

function isPrivateHostClient(host) {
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

function validateSocialLinkClient(net, raw) {
  const val = String(raw || '').trim();
  if (!val) return { ok: true, value: '' };
  if (val.length > 240 || /[\u0000-\u001f\u007f\s]/.test(val)) {
    return { ok: false, message: `El enlace de ${net.label} no es válido.` };
  }
  if (!/^https:\/\//i.test(val)) {
    return { ok: false, message: `El enlace de ${net.label} debe empezar por https://.` };
  }
  let parsed;
  try { parsed = new URL(val); } catch {
    return { ok: false, message: `El enlace de ${net.label} no es una URL válida.` };
  }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) {
    return { ok: false, message: `Solo se permiten enlaces seguros https:// en ${net.label}.` };
  }
  const host = String(parsed.hostname || '').toLowerCase();
  if (isPrivateHostClient(host)) {
    return { ok: false, message: `El dominio del enlace de ${net.label} no está permitido.` };
  }
  if (net.hosts && !net.hosts.has(host)) {
    return { ok: false, message: `Introduce un enlace oficial de ${net.label} (https://).` };
  }
  return { ok: true, value: parsed.toString() };
}

function renderSocialLinksChips(rawLinks) {
  const obj = rawLinks && typeof rawLinks === 'object' ? rawLinks : {};
  const chips = [];
  for (const net of SOCIAL_NETWORKS) {
    const url = String(obj[net.key] || '').trim();
    if (!url || !/^https:\/\//i.test(url)) continue;
    chips.push(
      `<a class="prof-social-chip prof-social-chip--${net.key}" href="${esc(url)}" target="_blank" rel="noopener noreferrer nofollow ugc" data-prof-social-link="${net.key}">
        <span class="prof-social-chip__icon" aria-hidden="true">${net.icon}</span>
        <span>${esc(net.label)}</span>
      </a>`
    );
  }
  if (!chips.length) return '';
  return `<div class="prof-social-links" aria-label="Redes sociales">${chips.join('')}</div>`;
}

export class ProfileView {
  constructor(root, chatService, { onBack, onOpenAuth, onOpenPost, onOpenCreatePost, onOpenCreators, onToast } = {}) {
    this.root = root;
    this.chatService = chatService;
    this.onBack = typeof onBack === 'function' ? onBack : () => {};
    this.onOpenAuth = typeof onOpenAuth === 'function' ? onOpenAuth : () => {};
    this.onOpenPost = typeof onOpenPost === 'function' ? onOpenPost : () => {};
    this.onOpenCreatePost = typeof onOpenCreatePost === 'function' ? onOpenCreatePost : () => {};
    this.onOpenCreators = typeof onOpenCreators === 'function' ? onOpenCreators : () => {};
    this.onToast = typeof onToast === 'function' ? onToast : () => {};

    this.targetKey = 'me';
    this.profile = null;
    this.loading = false;
    this.error = '';
    this.activeTab = 'posts'; // 'posts' | 'videos'
    this.overflowOpen = false;
    this.modal = null; // null | 'edit' | 'story' | 'highlight' | 'edit-highlight' | 'followers' | 'following'
    this.modalUsers = [];
    this.pendingStoryMedia = null;
    this.pendingAvatar = null;
    this.pendingBanner = null;
    this.removeBanner = false;
    this.pendingHlCover = null;
    this.removeHlCover = false;
    this.hlDraft = null;
    this.editingHighlight = null;
    this.editDraft = null;
    this.modalError = '';
    this.busy = false;

    // Story Viewer overlay (attached to document.body so it works from Comunidad too!)
    this.viewerRoot = null;
    this.viewerState = null;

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

  async openProfile(idOrUsername = 'me') {
    this.targetKey = idOrUsername || 'me';
    this.activeTab = 'posts';
    this.overflowOpen = false;
    this.modal = null;
    this.error = '';
    await this.loadProfile();
  }

  async loadProfile() {
    if (this.targetKey === 'me' && !this._isLoggedIn()) {
      this.profile = null;
      this.loading = false;
      this.render();
      return;
    }
    this.loading = true;
    this.render();
    try {
      const res = await fetch(`/api/social/profile/${encodeURIComponent(this.targetKey)}`, {
        headers: this._authHeaders(),
        cache: 'no-store',
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.message || 'No se pudo cargar el perfil.');
      this.profile = data;
      this.error = '';
    } catch (err) {
      this.error = err?.message || 'Error al cargar perfil.';
      this.profile = null;
    } finally {
      this.loading = false;
      this.render();
    }
  }

  openStoryUploadModal() {
    if (!this._isLoggedIn()) {
      this.onToast('Inicia sesión para subir historias.');
      this.onOpenAuth();
      return;
    }
    this.modal = 'story';
    this.modalError = '';
    this.pendingStoryMedia = null;
    this.renderModal();
  }

  openStoryViewer({ user, stories, title = '', isHighlight = false, highlightId = '' } = {}) {
    if (!Array.isArray(stories) || stories.length === 0) return;
    if (!this.viewerRoot) {
      this.viewerRoot = document.createElement('div');
      this.viewerRoot.id = 'swipe-story-viewer-root';
      document.body.appendChild(this.viewerRoot);
      this._bindViewerEvents();
    }
    const meId = this.chatService?.getUser?.()?.id || '';
    this.viewerState = {
      user: user || this.profile?.user || { username: 'usuario' },
      stories,
      index: 0,
      title,
      isHighlight: Boolean(isHighlight),
      highlightId: highlightId || '',
      isMine: Boolean(meId && (user?.id === meId || stories[0]?.user_id === meId)),
      pinModalOpen: false,
      myHighlights: this.profile?.is_me ? (this.profile.highlights || []) : [],
    };
    this._renderViewer();
  }

  closeStoryViewer() {
    this.viewerState = null;
    if (this.viewerRoot) {
      this.viewerRoot.querySelectorAll('video').forEach((v) => { try { v.pause(); } catch {} });
      this.viewerRoot.innerHTML = '';
      this.viewerRoot.className = '';
    }
  }

  _renderViewer() {
    if (!this.viewerRoot || !this.viewerState) return;
    const st = this.viewerState;
    const cur = st.stories[st.index];
    if (!cur) { this.closeStoryViewer(); return; }
    const timeLabel = st.isHighlight ? `Destacada · ${st.title || ''}` : hoursLeftLabel(cur.expires_at);
    this.viewerRoot.className = 'story-viewer is-open';
    this.viewerRoot.innerHTML = `
      <div class="story-viewer__frame" role="dialog" aria-modal="true" aria-label="Historia">
        <div class="story-viewer__bars">
          ${st.stories.map((_, i) => `<span class="story-viewer__bar${i < st.index ? ' is-done' : i === st.index ? ' is-active' : ''}"></span>`).join('')}
        </div>
        <header class="story-viewer__head">
          <div class="story-viewer__author">
            ${renderAvatar(st.user, 'story-viewer__avatar')}
            <div>
              <strong>@${esc(st.user?.username || 'usuario')}</strong>
              <span>${esc(timeLabel)}</span>
            </div>
          </div>
          <div class="story-viewer__actions">
            ${st.isMine && st.isHighlight && st.highlightId ? `<button type="button" class="story-viewer__btn" data-sv-edit-hl="${esc(st.highlightId)}" aria-label="Editar portada de destacada">✎ Portada</button>` : ''}
            ${st.isMine && !st.isHighlight ? `<button type="button" class="story-viewer__btn" data-sv-pin="1" aria-label="Guardar en destacada">★ Destacar</button>` : ''}
            ${st.isMine ? `<button type="button" class="story-viewer__btn is-danger" data-sv-delete="${esc(cur.id)}" aria-label="Borrar historia">Borrar</button>` : `<button type="button" class="story-viewer__btn" data-sv-report="${esc(cur.id)}" aria-label="Reportar">Reportar</button>`}
            <button type="button" class="story-viewer__close" data-sv-close="1" aria-label="Cerrar">×</button>
          </div>
        </header>

        <div class="story-viewer__stage">
          ${
            cur.media_kind === 'video'
              ? `<video src="${esc(cur.media_url)}" class="story-viewer__media" playsinline webkit-playsinline autoplay loop controls></video>`
              : `<img src="${esc(cur.media_url)}" alt="${esc(cur.caption || 'Historia')}" class="story-viewer__media" />`
          }
          <button type="button" class="story-viewer__tap story-viewer__tap--prev" data-sv-nav="-1" aria-label="Anterior"></button>
          <button type="button" class="story-viewer__tap story-viewer__tap--next" data-sv-nav="1" aria-label="Siguiente"></button>
        </div>

        ${cur.caption ? `<p class="story-viewer__caption">${esc(cur.caption)}</p>` : ''}

        ${
          st.pinModalOpen
            ? `
          <div class="story-pin-sheet">
            <h4>Guardar en Destacadas (no caduca a las 24 h)</h4>
            ${
              st.myHighlights.length
                ? `<div class="story-pin-existing">
                    ${st.myHighlights.map((h) => `<button type="button" class="btn btn-ghost btn-sm" data-sv-pin-hl="${esc(h.id)}">+ ${esc(h.title)}</button>`).join('')}
                   </div>`
                : ''
            }
            <form id="sv-new-hl-form" class="story-pin-form">
              <input type="text" class="text-input" id="sv-hl-title" maxlength="32" placeholder="Nueva destacada (ej. Favoritos)" required />
              <button type="submit" class="btn btn-primary btn-sm">Crear y guardar</button>
              <button type="button" class="btn btn-ghost btn-sm" data-sv-pin-cancel="1">Cancelar</button>
            </form>
          </div>`
            : ''
        }
      </div>
    `;
  }

  _bindViewerEvents() {
    this.viewerRoot.addEventListener('click', async (ev) => {
      const t = ev.target;
      if (!this.viewerState) return;
      if (t.closest('[data-sv-close]')) { this.closeStoryViewer(); return; }
      const editHlSv = t.closest('[data-sv-edit-hl]');
      if (editHlSv) {
        const hlId = editHlSv.dataset.svEditHl;
        const hlObj = (this.profile?.highlights || []).find((h) => h.id === hlId) || {
          id: hlId,
          title: this.viewerState.title || '',
          cover_url: this.viewerState.stories?.[0]?.media_url || '',
          has_custom_cover: false,
        };
        this.closeStoryViewer();
        this._openEditHighlightModal(hlObj);
        return;
      }
      const nav = t.closest('[data-sv-nav]');
      if (nav) {
        const delta = Number(nav.dataset.svNav || 1);
        const next = this.viewerState.index + delta;
        if (next < 0) this.viewerState.index = 0;
        else if (next >= this.viewerState.stories.length) { this.closeStoryViewer(); return; }
        else this.viewerState.index = next;
        this._renderViewer();
        return;
      }
      if (t.closest('[data-sv-pin]')) {
        if (!this.viewerState.myHighlights.length && this._isLoggedIn()) {
          const pr = await fetch('/api/social/profile/me', { headers: this._authHeaders(), cache: 'no-store' }).catch(() => null);
          const pd = pr?.ok ? await pr.json().catch(() => null) : null;
          if (pd?.highlights) this.viewerState.myHighlights = pd.highlights;
        }
        this.viewerState.pinModalOpen = true;
        this._renderViewer();
        return;
      }
      if (t.closest('[data-sv-pin-cancel]')) {
        this.viewerState.pinModalOpen = false;
        this._renderViewer();
        return;
      }
      const addHl = t.closest('[data-sv-pin-hl]');
      if (addHl) {
        const cur = this.viewerState.stories[this.viewerState.index];
        const hlId = addHl.dataset.svPinHl;
        const res = await fetch(`/api/social/highlights/${encodeURIComponent(hlId)}/items`, {
          method: 'POST',
          headers: this._authHeaders(true),
          body: JSON.stringify({ story_id: cur.id }),
        }).catch(() => null);
        if (res?.ok) {
          this.onToast('Guardada en destacada (no caduca)');
          this.viewerState.pinModalOpen = false;
          this._renderViewer();
          if (this.profile?.is_me) this.loadProfile();
        }
        return;
      }
      const del = t.closest('[data-sv-delete]');
      if (del) {
        const sid = del.dataset.svDelete;
        const res = await fetch(`/api/social/stories/${encodeURIComponent(sid)}`, {
          method: 'DELETE',
          headers: this._authHeaders(),
        }).catch(() => null);
        if (res?.ok) {
          this.onToast('Historia borrada');
          this.viewerState.stories = this.viewerState.stories.filter((s) => s.id !== sid);
          if (!this.viewerState.stories.length) this.closeStoryViewer();
          else { this.viewerState.index = 0; this._renderViewer(); }
          if (this.profile) this.loadProfile();
        }
        return;
      }
      const rep = t.closest('[data-sv-report]');
      if (rep) {
        if (!this._isLoggedIn()) { this.onToast('Inicia sesión para reportar.'); this.onOpenAuth(); return; }
        const sid = rep.dataset.svReport;
        const res = await fetch('/api/social/report', {
          method: 'POST',
          headers: this._authHeaders(true),
          body: JSON.stringify({ target_type: 'story', target_id: sid, reason: 'historia inapropiada' }),
        }).catch(() => null);
        this.onToast(res?.ok ? 'Historia reportada a moderación' : 'No se pudo reportar.');
      }
    });

    this.viewerRoot.addEventListener('submit', async (ev) => {
      if (ev.target.id === 'sv-new-hl-form' && this.viewerState) {
        ev.preventDefault();
        const title = ev.target.querySelector('#sv-hl-title')?.value?.trim() || '';
        const cur = this.viewerState.stories[this.viewerState.index];
        if (!title || !cur) return;
        const res = await fetch('/api/social/highlights', {
          method: 'POST',
          headers: this._authHeaders(true),
          body: JSON.stringify({ title, story_id: cur.id }),
        }).catch(() => null);
        if (res?.ok) {
          this.onToast(`Destacada «${title}» creada`);
          this.viewerState.pinModalOpen = false;
          this._renderViewer();
          if (this.profile?.is_me) this.loadProfile();
        } else {
          this.onToast('No se pudo crear la destacada.');
        }
      }
    });
  }

  _openEditHighlightModal(hl) {
    if (!hl) return;
    this.editingHighlight = { ...hl };
    this.pendingHlCover = null;
    this.removeHlCover = false;
    this.hlDraft = { title: hl.title || '', story_id: '' };
    this.modalError = '';
    this.modal = 'edit-highlight';
    this.renderModal();
  }

  _resetModalState() {
    this.modal = null;
    this.editDraft = null;
    this.pendingAvatar = null;
    this.pendingBanner = null;
    this.removeBanner = false;
    this.pendingHlCover = null;
    this.removeHlCover = false;
    this.hlDraft = null;
    this.editingHighlight = null;
    this.modalError = '';
  }

  render() {
    if (!this.root) return;

    if (this.targetKey === 'me' && !this._isLoggedIn()) {
      this.root.innerHTML = `
        <div class="prof-shell">
          <header class="prof-topbar">
            <button type="button" class="prof-icon-btn" data-prof-back="1" aria-label="Volver">←</button>
            <strong class="prof-topbar__title">Perfil</strong>
            <span></span>
          </header>
          <div class="prof-guest-card">
            <span class="comm-empty__badge">Perfil Swipe</span>
            <h2>Tu perfil</h2>
            <p>Crea una cuenta gratis para subir vídeos, historias de 24 h, destacadas y seguir a otros creadores. Sin cuenta puedes explorar los perfiles y vídeos públicos.</p>
            <div class="prof-guest-actions">
              <button type="button" class="btn btn-primary" data-prof-auth="1">Iniciar sesión / Crear cuenta</button>
              <button type="button" class="btn btn-ghost" data-prof-creators="1">Ver creadores</button>
            </div>
          </div>
        </div>
        <div id="prof-modal-host"></div>
      `;
      return;
    }

    if (this.loading && !this.profile) {
      this.root.innerHTML = `
        <div class="prof-shell">
          <header class="prof-topbar">
            <button type="button" class="prof-icon-btn" data-prof-back="1" aria-label="Volver">←</button>
            <strong class="prof-topbar__title">Perfil</strong>
            <span></span>
          </header>
          <div class="comm-empty"><div class="comm-spinner"></div><p>Cargando perfil…</p></div>
        </div>
      `;
      return;
    }

    if (!this.profile) {
      this.root.innerHTML = `
        <div class="prof-shell">
          <header class="prof-topbar">
            <button type="button" class="prof-icon-btn" data-prof-back="1" aria-label="Volver">←</button>
            <strong class="prof-topbar__title">Perfil</strong>
            <span></span>
          </header>
          <div class="comm-empty">
            <h2>Perfil no disponible</h2>
            <p>${esc(this.error || 'No se encontró este usuario.')}</p>
            <button type="button" class="btn btn-ghost" data-prof-back="1">Volver a Comunidad</button>
          </div>
        </div>
      `;
      return;
    }

    const { user, counts, is_me: isMe, is_following: isFollowing, active_stories: stories, highlights, posts } = this.profile;
    const hasRing = Array.isArray(stories) && stories.length > 0;
    const filteredPosts = this.activeTab === 'videos'
      ? (posts || []).filter((p) => p.media_kind === 'video' || p.format === 'video')
      : (posts || []);

    const hlHtml = (highlights || [])
      .map(
        (hl) => `
        <div class="prof-hl-wrap">
          <button type="button" class="prof-hl-item" data-prof-open-hl="${esc(hl.id)}">
            <span class="prof-hl-circle">
              ${hl.cover_url ? `<img src="${esc(hl.cover_url)}" alt="${esc(hl.title)}" loading="lazy" />` : '<span>★</span>'}
            </span>
            <span class="prof-hl-label">${esc(hl.title)}</span>
          </button>
          ${isMe ? `<button type="button" class="prof-hl-edit-badge" data-prof-edit-hl="${esc(hl.id)}" aria-label="Editar destacada ${esc(hl.title)}" title="Editar portada o nombre">✎</button>` : ''}
        </div>`
      )
      .join('');

    const gridHtml = filteredPosts.length
      ? filteredPosts
          .map(
            (p) => `
            <button type="button" class="prof-grid-tile" data-prof-open-post="${esc(p.id)}" aria-label="${esc(p.headline)}">
              ${
                p.media_kind === 'video'
                  ? `<video src="${esc(p.media_url)}" muted playsinline preload="metadata" class="prof-grid-media"></video><span class="prof-grid-badge">▶</span>`
                  : p.media_url && p.media_kind !== 'none'
                    ? `<img src="${esc(p.media_url)}" alt="${esc(p.headline)}" loading="lazy" class="prof-grid-media" />`
                    : `<div class="prof-grid-text-tile"><span>${esc(p.headline)}</span></div>`
              }
              <span class="prof-grid-caption">${esc(p.headline)}</span>
            </button>`
          )
          .join('')
      : `<div class="prof-grid-empty">${isMe ? 'Todavía no has publicado piezas.' : 'Este usuario aún no tiene publicaciones.'}</div>`;

    this.root.innerHTML = `
      <div class="prof-shell">
        <header class="prof-topbar">
          <button type="button" class="prof-icon-btn" data-prof-back="1" aria-label="Volver">←</button>
          <strong class="prof-topbar__title">@${esc(user.username)}</strong>
          <div class="prof-topbar__right">
            ${
              isMe
                ? `<button type="button" class="prof-icon-btn" data-prof-create-post="1" aria-label="Crear pieza">＋</button>`
                : `<button type="button" class="prof-icon-btn" data-prof-overflow="1" aria-label="Opciones">⋮</button>`
            }
            ${
              this.overflowOpen && !isMe
                ? `
              <div class="comm-popover prof-popover" role="menu">
                <button type="button" role="menuitem" data-prof-report="1">Reportar perfil</button>
                <button type="button" role="menuitem" class="is-danger" data-prof-block="1">Bloquear @${esc(user.username)}</button>
              </div>`
                : ''
            }
          </div>
        </header>

        <div class="prof-scroll">
          <div class="prof-banner-wrap">
            ${
              user.banner_url
                ? `<img src="${esc(user.banner_url)}" alt="Banner de @${esc(user.username)}" class="prof-banner-img" />`
                : `<div class="prof-banner-placeholder" aria-hidden="true"></div>`
            }
            ${
              isMe
                ? `<label class="prof-banner-edit-btn" title="${user.banner_url ? 'Cambiar banner' : 'Añadir banner'}">
                    <span aria-hidden="true">📷</span>
                    <span>${user.banner_url ? 'Cambiar banner' : 'Añadir banner'}</span>
                    <input type="file" id="prof-banner-quick-input" accept="image/*" hidden />
                  </label>`
                : ''
            }
          </div>

          <section class="prof-hero prof-hero--with-banner">
            <button type="button" class="prof-avatar-ring${hasRing ? ' has-story' : ''}" data-prof-open-stories="1" aria-label="${hasRing ? 'Ver historias activas' : 'Avatar'}">
              ${renderAvatar(user, 'prof-avatar')}
            </button>
            <div class="prof-stats">
              <div class="prof-stat"><strong>${counts.posts}</strong><span>Posts</span></div>
              <button type="button" class="prof-stat" data-prof-list="followers"><strong>${counts.followers}</strong><span>Seguidores</span></button>
              <button type="button" class="prof-stat" data-prof-list="following"><strong>${counts.following}</strong><span>Seguidos</span></button>
            </div>
          </section>

          <section class="prof-bio">
            <h2>${esc(user.display_name)}</h2>
            ${user.bio ? `<p>${esc(user.bio)}</p>` : isMe ? `<p class="prof-bio-empty">Añade una bio para presentarte en Comunidad.</p>` : ''}
            ${renderSocialLinksChips(user.social_links)}
          </section>

          <section class="prof-actions">
            ${
              isMe
                ? `
              <button type="button" class="btn btn-ghost btn-sm" data-prof-edit="1">Editar perfil</button>
              <button type="button" class="btn btn-primary btn-sm" data-prof-add-story="1">+ Historia</button>
              <button type="button" class="btn btn-ghost btn-sm" data-prof-create-post="1">+ Pieza</button>`
                : `
              <button type="button" class="btn ${isFollowing ? 'btn-ghost' : 'btn-primary'} btn-sm" data-prof-follow="1">${isFollowing ? 'Siguiendo' : 'Seguir'}</button>
              <button type="button" class="btn btn-ghost btn-sm" data-prof-tab="videos">Vídeos (${counts.videos})</button>`
            }
          </section>

          <section class="prof-highlights" aria-label="Destacadas">
            ${
              isMe
                ? `<button type="button" class="prof-hl-item" data-prof-new-hl="1">
                    <span class="prof-hl-circle is-add">＋</span>
                    <span class="prof-hl-label">Nueva</span>
                  </button>`
                : ''
            }
            ${hlHtml}
          </section>

          <div class="prof-tabs" role="tablist">
            <button type="button" class="prof-tab${this.activeTab === 'posts' ? ' is-active' : ''}" data-prof-tab="posts" role="tab">▦ Posts</button>
            <button type="button" class="prof-tab${this.activeTab === 'videos' ? ' is-active' : ''}" data-prof-tab="videos" role="tab">▶ Vídeos</button>
          </div>

          <section class="prof-grid" aria-label="Publicaciones">${gridHtml}</section>
        </div>
      </div>
      <div id="prof-modal-host"></div>
    `;
    this.renderModal();
  }

  renderModal() {
    const host = this.root?.querySelector('#prof-modal-host');
    if (!host) return;
    if (!this.modal) { host.innerHTML = ''; return; }

    if (this.modal === 'edit' && this.profile?.user) {
      const u = this.profile.user;
      const draftName = this.editDraft ? this.editDraft.display_name : u.display_name;
      const draftBio = this.editDraft ? this.editDraft.bio : (u.bio || '');
      const draftLinks = this.editDraft?.social_links || (u.social_links && typeof u.social_links === 'object' ? u.social_links : {});
      const previewBannerUrl = this.pendingBanner
        ? this.pendingBanner.previewUrl
        : (!this.removeBanner && u.banner_url ? u.banner_url : '');
      host.innerHTML = `
        <div class="comm-modal-backdrop" data-prof-close-modal="1">
          <div class="comm-modal-card" role="dialog" aria-modal="true" aria-label="Editar perfil">
            <div class="comm-modal-head">
              <h3>Editar perfil</h3>
              <button type="button" class="comm-modal-close" data-prof-close-modal="1">×</button>
            </div>
            <form id="prof-edit-form" class="comm-create-form">
              <div class="prof-edit-banner-box">
                <span class="prof-edit-section-label">Banner del perfil (3:1)</span>
                <div class="prof-edit-banner-preview">
                  ${
                    previewBannerUrl
                      ? `<img src="${esc(previewBannerUrl)}" class="prof-edit-banner-img" alt="Vista previa del banner" />`
                      : `<div class="prof-banner-placeholder prof-banner-placeholder--sm" aria-hidden="true"><span>Sin banner</span></div>`
                  }
                </div>
                <div class="prof-edit-banner-actions">
                  <label class="btn btn-ghost btn-sm">
                    ${previewBannerUrl ? 'Cambiar banner' : 'Subir banner'}
                    <input type="file" id="prof-banner-input" accept="image/*" hidden />
                  </label>
                  ${
                    previewBannerUrl
                      ? `<button type="button" class="btn btn-ghost btn-sm" data-prof-remove-banner="1">Quitar</button>`
                      : ''
                  }
                </div>
              </div>
              <div class="prof-edit-avatar-row">
                ${this.pendingAvatar ? `<img src="${esc(this.pendingAvatar.previewUrl)}" class="prof-avatar" alt="Nueva foto" />` : renderAvatar(u, 'prof-avatar')}
                <label class="btn btn-ghost btn-sm">
                  Cambiar foto
                  <input type="file" id="prof-avatar-input" accept="image/*" hidden />
                </label>
              </div>
              <label class="comm-field">
                <span>Nombre visible *</span>
                <input type="text" id="prof-input-name" class="text-input" maxlength="48" value="${esc(draftName)}" required />
              </label>
              <label class="comm-field">
                <span>Bio (máx. 160 caracteres)</span>
                <textarea id="prof-input-bio" class="text-input" rows="3" maxlength="160" placeholder="¿Qué compartes en Swipe?">${esc(draftBio)}</textarea>
              </label>
              <div class="prof-edit-links">
                <span class="prof-edit-section-label">Enlaces a tus redes (solo https://)</span>
                ${SOCIAL_NETWORKS.map(
                  (net) => `
                  <label class="prof-edit-link-row" for="prof-link-${net.key}">
                    <span class="prof-edit-link-label">
                      <span class="prof-social-chip__icon" aria-hidden="true">${net.icon}</span>
                      <span>${esc(net.label)}</span>
                    </span>
                    <input type="url" id="prof-link-${net.key}" data-prof-link-key="${net.key}" class="text-input prof-edit-link-input" maxlength="240" value="${esc(draftLinks[net.key] || '')}" placeholder="${esc(net.placeholder)}" inputmode="url" autocapitalize="off" spellcheck="false" />
                  </label>`
                ).join('')}
              </div>
              <div class="comm-create-error" ${this.modalError ? '' : 'hidden'}>${esc(this.modalError)}</div>
              <div class="comm-modal-actions">
                <button type="submit" class="btn btn-primary" ${this.busy ? 'disabled' : ''}>${this.busy ? 'Guardando…' : 'Guardar'}</button>
                <button type="button" class="btn btn-ghost" data-prof-close-modal="1">Cancelar</button>
              </div>
            </form>
          </div>
        </div>
      `;
      return;
    }

    if (this.modal === 'story') {
      const preview = this.pendingStoryMedia
        ? `<div class="comm-upload-preview">
            ${this.pendingStoryMedia.kind === 'video'
              ? `<video src="${esc(this.pendingStoryMedia.previewUrl)}" muted playsinline loop autoplay controls class="comm-upload-thumb"></video>`
              : `<img src="${esc(this.pendingStoryMedia.previewUrl)}" class="comm-upload-thumb" alt="Vista previa" />`}
            <div class="comm-upload-meta"><span>${this.pendingStoryMedia.kind.toUpperCase()} · ${Math.round(this.pendingStoryMedia.byteSize / 1024)} KB</span></div>
          </div>`
        : '';
      host.innerHTML = `
        <div class="comm-modal-backdrop" data-prof-close-modal="1">
          <div class="comm-modal-card" role="dialog" aria-modal="true" aria-label="Subir historia 24 h">
            <div class="comm-modal-head">
              <h3>Nueva historia (24 h)</h3>
              <button type="button" class="comm-modal-close" data-prof-close-modal="1">×</button>
            </div>
            <form id="prof-story-form" class="comm-create-form">
              <label class="comm-file-drop">
                <input type="file" id="prof-story-input" accept="image/jpeg,image/png,image/webp,image/gif,video/mp4,video/webm,video/quicktime" hidden />
                <span>Elegir imagen, GIF o vídeo corto</span>
              </label>
              <small class="comm-limits-note">Caduca sola a las 24 h salvo que la guardes en Destacadas. Límites gratis: imagen ≤ ${Math.round(MEDIA_LIMITS.imageMaxBytes / 1024)} KB · GIF ≤ ${Math.round(MEDIA_LIMITS.gifMaxBytes / 1024)} KB · vídeo ≤ ${(MEDIA_LIMITS.videoMaxBytes / 1024 / 1024).toFixed(1)} MB y ≤ ${MEDIA_LIMITS.videoMaxSeconds} s.</small>
              <div id="prof-story-preview">${preview}</div>
              <label class="comm-field">
                <span>Texto breve (opcional)</span>
                <input type="text" id="prof-story-caption" class="text-input" maxlength="140" placeholder="Un resumen rápido o idea…" />
              </label>
              <label class="comm-field">
                <span>Guardar ya en destacada (opcional)</span>
                <input type="text" id="prof-story-hl" class="text-input" maxlength="32" placeholder="Ej. Apuntes, IA, Favoritos…" />
              </label>
              <div class="comm-create-error" ${this.modalError ? '' : 'hidden'}>${esc(this.modalError)}</div>
              <div class="comm-modal-actions">
                <button type="submit" class="btn btn-primary" ${this.busy ? 'disabled' : ''}>${this.busy ? 'Subiendo…' : 'Publicar historia'}</button>
                <button type="button" class="btn btn-ghost" data-prof-close-modal="1">Cancelar</button>
              </div>
            </form>
          </div>
        </div>
      `;
      return;
    }

    if (this.modal === 'highlight') {
      const ownStories = this.profile?.active_stories || [];
      const draftTitle = this.hlDraft?.title || '';
      const draftStory = this.hlDraft?.story_id || '';
      host.innerHTML = `
        <div class="comm-modal-backdrop" data-prof-close-modal="1">
          <div class="comm-modal-card" role="dialog" aria-modal="true" aria-label="Crear destacada">
            <div class="comm-modal-head">
              <h3>Nueva destacada</h3>
              <button type="button" class="comm-modal-close" data-prof-close-modal="1">×</button>
            </div>
            <form id="prof-hl-form" class="comm-create-form">
              <div class="prof-hl-cover-row">
                <span class="prof-hl-circle prof-hl-circle--preview">
                  ${this.pendingHlCover ? `<img src="${esc(this.pendingHlCover.previewUrl)}" alt="Portada destacada" />` : '<span>★</span>'}
                </span>
                <div class="prof-hl-cover-actions">
                  <label class="btn btn-ghost btn-sm">
                    ${this.pendingHlCover ? 'Cambiar portada' : 'Elegir portada'}
                    <input type="file" id="prof-hl-cover-input" accept="image/*" hidden />
                  </label>
                  ${this.pendingHlCover ? `<button type="button" class="btn btn-ghost btn-sm" data-prof-clear-hl-cover="1">Quitar</button>` : ''}
                </div>
              </div>
              <label class="comm-field">
                <span>Nombre *</span>
                <input type="text" id="prof-hl-title" class="text-input" maxlength="32" value="${esc(draftTitle)}" placeholder="Ej. Favoritos" required />
              </label>
              ${
                ownStories.length
                  ? `<label class="comm-field">
                      <span>Incluir historia activa</span>
                      <select id="prof-hl-story" class="text-input">
                        <option value="">(Solo crear carpeta)</option>
                        ${ownStories.map((s) => `<option value="${esc(s.id)}"${draftStory === s.id ? ' selected' : ''}>${esc(s.caption || s.media_kind.toUpperCase())}</option>`).join('')}
                      </select>
                    </label>`
                  : `<small class="comm-limits-note">Sube primero una historia para fijarla aquí y evitar que caduque a las 24 h.</small>`
              }
              <div class="comm-create-error" ${this.modalError ? '' : 'hidden'}>${esc(this.modalError)}</div>
              <div class="comm-modal-actions">
                <button type="submit" class="btn btn-primary" ${this.busy ? 'disabled' : ''}>${this.busy ? 'Creando…' : 'Crear destacada'}</button>
                <button type="button" class="btn btn-ghost" data-prof-close-modal="1">Cancelar</button>
              </div>
            </form>
          </div>
        </div>
      `;
      return;
    }

    if (this.modal === 'edit-highlight' && this.editingHighlight) {
      const hl = this.editingHighlight;
      const draftTitle = this.hlDraft?.title ?? hl.title ?? '';
      const coverPreview = this.pendingHlCover
        ? this.pendingHlCover.previewUrl
        : (!this.removeHlCover && hl.cover_url ? hl.cover_url : '');
      const canRemoveCover = Boolean(this.pendingHlCover || (!this.removeHlCover && hl.has_custom_cover));
      host.innerHTML = `
        <div class="comm-modal-backdrop" data-prof-close-modal="1">
          <div class="comm-modal-card" role="dialog" aria-modal="true" aria-label="Editar destacada">
            <div class="comm-modal-head">
              <h3>Editar destacada</h3>
              <button type="button" class="comm-modal-close" data-prof-close-modal="1">×</button>
            </div>
            <form id="prof-hl-edit-form" class="comm-create-form">
              <div class="prof-hl-cover-row">
                <span class="prof-hl-circle prof-hl-circle--preview">
                  ${coverPreview ? `<img src="${esc(coverPreview)}" alt="Portada destacada" />` : '<span>★</span>'}
                </span>
                <div class="prof-hl-cover-actions">
                  <label class="btn btn-ghost btn-sm">
                    Cambiar portada
                    <input type="file" id="prof-hl-edit-cover-input" accept="image/*" hidden />
                  </label>
                  ${canRemoveCover ? `<button type="button" class="btn btn-ghost btn-sm" data-prof-clear-hl-cover="1">Quitar</button>` : ''}
                </div>
              </div>
              <label class="comm-field">
                <span>Nombre *</span>
                <input type="text" id="prof-hl-edit-title" class="text-input" maxlength="32" value="${esc(draftTitle)}" required />
              </label>
              <div class="comm-create-error" ${this.modalError ? '' : 'hidden'}>${esc(this.modalError)}</div>
              <div class="comm-modal-actions">
                <button type="submit" class="btn btn-primary" ${this.busy ? 'disabled' : ''}>${this.busy ? 'Guardando…' : 'Guardar cambios'}</button>
                <button type="button" class="btn btn-ghost" data-prof-close-modal="1">Cancelar</button>
              </div>
              <button type="button" class="btn btn-ghost btn-sm prof-hl-delete-btn" data-prof-delete-hl="${esc(hl.id)}" ${this.busy ? 'disabled' : ''}>Eliminar destacada</button>
            </form>
          </div>
        </div>
      `;
      return;
    }

    if (this.modal === 'followers' || this.modal === 'following') {
      const title = this.modal === 'followers' ? 'Seguidores' : 'Seguidos';
      host.innerHTML = `
        <div class="comm-modal-backdrop" data-prof-close-modal="1">
          <div class="comm-modal-card" role="dialog" aria-modal="true" aria-label="${title}">
            <div class="comm-modal-head">
              <h3>${title}</h3>
              <button type="button" class="comm-modal-close" data-prof-close-modal="1">×</button>
            </div>
            <div class="prof-users-list">
              ${
                this.modalUsers.length
                  ? this.modalUsers
                      .map(
                        (u) => `
                        <button type="button" class="prof-user-row" data-prof-goto-user="${esc(u.username)}">
                          ${renderAvatar(u, 'prof-user-avatar')}
                          <div class="prof-user-meta"><strong>${esc(u.display_name)}</strong><span>@${esc(u.username)}</span></div>
                        </button>`
                      )
                      .join('')
                  : `<p class="comm-modal-note">Todavía no hay usuarios en esta lista.</p>`
              }
            </div>
          </div>
        </div>
      `;
    }
  }

  _captureEditDraft() {
    const nameEl = this.root.querySelector('#prof-input-name');
    const bioEl = this.root.querySelector('#prof-input-bio');
    const linkEls = this.root.querySelectorAll('[data-prof-link-key]');
    if (!nameEl && !bioEl && !linkEls.length) return;
    const links = { ...(this.editDraft?.social_links || {}) };
    linkEls.forEach((el) => {
      const k = el.dataset.profLinkKey;
      if (k) links[k] = el.value;
    });
    this.editDraft = {
      display_name: nameEl ? nameEl.value : (this.editDraft?.display_name ?? ''),
      bio: bioEl ? bioEl.value : (this.editDraft?.bio ?? ''),
      social_links: links,
    };
  }

  _bindEvents() {
    this.root.addEventListener('click', async (ev) => {
      const t = ev.target;
      if (t.hasAttribute('data-prof-close-modal')) {
        this._resetModalState();
        this.renderModal();
        return;
      }
      if (t.closest('[data-prof-remove-banner]')) {
        this.pendingBanner = null;
        this.removeBanner = true;
        this.renderModal();
        return;
      }
      if (t.closest('[data-prof-clear-hl-cover]')) {
        this.pendingHlCover = null;
        this.removeHlCover = true;
        this.renderModal();
        return;
      }
      const delHlBtn = t.closest('[data-prof-delete-hl]');
      if (delHlBtn) {
        const hlId = delHlBtn.dataset.profDeleteHl;
        if (!hlId) return;
        this.busy = true;
        this.renderModal();
        const res = await fetch(`/api/social/highlights/${encodeURIComponent(hlId)}`, {
          method: 'DELETE',
          headers: this._authHeaders(),
        }).catch(() => null);
        this.busy = false;
        if (res?.ok) {
          this._resetModalState();
          this.onToast('Destacada eliminada');
          await this.loadProfile();
        } else {
          this.modalError = 'No se pudo eliminar la destacada.';
          this.renderModal();
        }
        return;
      }
      if (t.closest('[data-prof-back]')) { this.onBack(); return; }
      if (t.closest('[data-prof-auth]')) { this.onOpenAuth(); return; }
      if (t.closest('[data-prof-creators]')) { this.onOpenCreators(); return; }
      if (t.closest('[data-prof-create-post]')) { this.onOpenCreatePost(); return; }
      if (t.closest('[data-prof-edit]')) {
        this._resetModalState();
        this.modal = 'edit';
        const curLinks = this.profile?.user?.social_links && typeof this.profile.user.social_links === 'object'
          ? { ...this.profile.user.social_links }
          : {};
        this.editDraft = {
          display_name: this.profile?.user?.display_name || '',
          bio: this.profile?.user?.bio || '',
          social_links: curLinks,
        };
        this.renderModal();
        return;
      }
      if (t.closest('[data-prof-add-story]')) { this.openStoryUploadModal(); return; }
      if (t.closest('[data-prof-new-hl]')) {
        this._resetModalState();
        this.modal = 'highlight';
        this.hlDraft = { title: '', story_id: '' };
        this.renderModal();
        return;
      }
      if (t.closest('[data-prof-overflow]')) { this.overflowOpen = !this.overflowOpen; this.render(); return; }

      const tabBtn = t.closest('[data-prof-tab]');
      if (tabBtn) {
        this.activeTab = tabBtn.dataset.profTab === 'videos' ? 'videos' : 'posts';
        this.render();
        return;
      }

      if (t.closest('[data-prof-open-stories]') && this.profile?.active_stories?.length) {
        this.openStoryViewer({ user: this.profile.user, stories: this.profile.active_stories, isHighlight: false });
        return;
      }

      // Check highlight edit badge BEFORE highlight open button
      const editHlBtn = t.closest('[data-prof-edit-hl]');
      if (editHlBtn && this.profile) {
        ev.stopPropagation();
        const hl = (this.profile.highlights || []).find((h) => h.id === editHlBtn.dataset.profEditHl);
        if (hl) this._openEditHighlightModal(hl);
        return;
      }

      const hlBtn = t.closest('[data-prof-open-hl]');
      if (hlBtn && this.profile) {
        const hl = (this.profile.highlights || []).find((h) => h.id === hlBtn.dataset.profOpenHl);
        if (hl?.items?.length) {
          this.openStoryViewer({ user: this.profile.user, stories: hl.items, title: hl.title, isHighlight: true, highlightId: hl.id });
        } else {
          this.onToast('Esta destacada aún no tiene historias.');
        }
        return;
      }

      const postBtn = t.closest('[data-prof-open-post]');
      if (postBtn && this.profile) {
        const post = (this.profile.posts || []).find((p) => p.id === postBtn.dataset.profOpenPost);
        if (post) this.onOpenPost(post);
        return;
      }

      if (t.closest('[data-prof-follow]') && this.profile?.user) {
        if (!this._isLoggedIn()) { this.onToast('Inicia sesión para seguir a usuarios.'); this.onOpenAuth(); return; }
        const res = await fetch(`/api/social/follow/${encodeURIComponent(this.profile.user.id)}`, {
          method: 'POST',
          headers: this._authHeaders(),
        }).catch(() => null);
        const data = res?.ok ? await res.json().catch(() => null) : null;
        if (data?.ok) {
          this.profile.is_following = Boolean(data.following);
          this.profile.counts.followers = Number(data.followers_count || 0);
          this.onToast(data.following ? `Siguiendo a @${this.profile.user.username}` : `Dejaste de seguir a @${this.profile.user.username}`);
          this.render();
        }
        return;
      }

      const listBtn = t.closest('[data-prof-list]');
      if (listBtn && this.profile?.user) {
        const kind = listBtn.dataset.profList === 'following' ? 'following' : 'followers';
        const res = await fetch(`/api/social/profile/${encodeURIComponent(this.profile.user.id)}/${kind}`, {
          headers: this._authHeaders(),
          cache: 'no-store',
        }).catch(() => null);
        const data = res?.ok ? await res.json().catch(() => null) : null;
        this.modalUsers = data?.users || [];
        this.modal = kind;
        this.renderModal();
        return;
      }

      const gotoUser = t.closest('[data-prof-goto-user]');
      if (gotoUser) {
        this.openProfile(gotoUser.dataset.profGotoUser);
        return;
      }

      if (t.closest('[data-prof-report]') && this.profile?.user) {
        this.overflowOpen = false;
        if (!this._isLoggedIn()) { this.onToast('Inicia sesión para reportar.'); this.onOpenAuth(); return; }
        const res = await fetch('/api/social/report', {
          method: 'POST',
          headers: this._authHeaders(true),
          body: JSON.stringify({ target_type: 'profile', target_id: this.profile.user.id, reason: 'perfil inapropiado' }),
        }).catch(() => null);
        this.onToast(res?.ok ? 'Perfil reportado a moderación' : 'No se pudo reportar.');
        this.render();
        return;
      }

      if (t.closest('[data-prof-block]') && this.profile?.user) {
        this.overflowOpen = false;
        if (!this._isLoggedIn()) { this.onToast('Inicia sesión para bloquear.'); this.onOpenAuth(); return; }
        const res = await fetch('/api/chat/block', {
          method: 'POST',
          headers: this._authHeaders(true),
          body: JSON.stringify({ user_id: this.profile.user.id }),
        }).catch(() => null);
        if (res?.ok) {
          this.onToast(`@${this.profile.user.username} bloqueado`);
          this.onBack();
        }
      }
    });

    this.root.addEventListener('input', (ev) => {
      if (
        this.modal === 'edit' &&
        (ev.target.id === 'prof-input-name' || ev.target.id === 'prof-input-bio' || ev.target.hasAttribute('data-prof-link-key'))
      ) {
        this._captureEditDraft();
      }
      if (this.modal === 'highlight' && ev.target.id === 'prof-hl-title') {
        const storyEl = this.root.querySelector('#prof-hl-story');
        this.hlDraft = {
          title: ev.target.value,
          story_id: storyEl ? storyEl.value : (this.hlDraft?.story_id || ''),
        };
      }
      if (this.modal === 'edit-highlight' && ev.target.id === 'prof-hl-edit-title') {
        this.hlDraft = { title: ev.target.value, story_id: '' };
      }
    });

    this.root.addEventListener('change', async (ev) => {
      if (ev.target.id === 'prof-hl-story' && this.modal === 'highlight') {
        const titleEl = this.root.querySelector('#prof-hl-title');
        this.hlDraft = {
          title: titleEl ? titleEl.value : (this.hlDraft?.title || ''),
          story_id: ev.target.value || '',
        };
        return;
      }
      if (ev.target.id === 'prof-banner-quick-input') {
        const file = ev.target.files?.[0];
        ev.target.value = '';
        if (!file) return;
        try {
          const cropped = await openImageCropper(file, {
            shape: 'banner',
            title: 'Ajustar banner del perfil',
          });
          if (!cropped) return;
          const res = await fetch('/api/social/profile/me', {
            method: 'PUT',
            headers: this._authHeaders(true),
            body: JSON.stringify({
              banner_base64: cropped.base64,
              banner_type: cropped.contentType,
            }),
          });
          const data = await res.json().catch(() => ({}));
          if (!res.ok) throw new Error(data.message || 'No se pudo guardar el banner.');
          if (data.user) {
            this.chatService?.syncUserPatch?.(data.user);
            if (this.profile?.user) this.profile.user = { ...this.profile.user, ...data.user };
          }
          this.onToast('Banner actualizado');
          await this.loadProfile();
        } catch (err) {
          this.onToast(err?.message || 'Error al actualizar el banner.');
        }
        return;
      }
      if (ev.target.id === 'prof-avatar-input') {
        const file = ev.target.files?.[0];
        ev.target.value = '';
        this._captureEditDraft();
        if (!file) return;
        try {
          const cropped = await openImageCropper(file, {
            shape: 'circle',
            title: 'Ajustar foto de perfil',
          });
          if (!cropped) return;
          this.pendingAvatar = cropped;
          this.modalError = '';
        } catch (err) {
          this.modalError = err?.message || 'Imagen no válida.';
        }
        this.renderModal();
        return;
      }
      if (ev.target.id === 'prof-banner-input') {
        const file = ev.target.files?.[0];
        ev.target.value = '';
        this._captureEditDraft();
        if (!file) return;
        try {
          const cropped = await openImageCropper(file, {
            shape: 'banner',
            title: 'Ajustar banner del perfil',
          });
          if (!cropped) return;
          this.pendingBanner = cropped;
          this.removeBanner = false;
          this.modalError = '';
        } catch (err) {
          this.modalError = err?.message || 'Imagen de banner no válida.';
        }
        this.renderModal();
        return;
      }
      if (ev.target.id === 'prof-hl-cover-input' || ev.target.id === 'prof-hl-edit-cover-input') {
        const isEdit = ev.target.id === 'prof-hl-edit-cover-input';
        const file = ev.target.files?.[0];
        ev.target.value = '';
        if (isEdit) {
          const tEl = this.root.querySelector('#prof-hl-edit-title');
          if (tEl) this.hlDraft = { title: tEl.value, story_id: '' };
        } else {
          const tEl = this.root.querySelector('#prof-hl-title');
          const sEl = this.root.querySelector('#prof-hl-story');
          this.hlDraft = {
            title: tEl ? tEl.value : (this.hlDraft?.title || ''),
            story_id: sEl ? sEl.value : (this.hlDraft?.story_id || ''),
          };
        }
        if (!file) return;
        try {
          const cropped = await openImageCropper(file, {
            shape: 'circle',
            title: 'Ajustar portada de destacada',
          });
          if (!cropped) return;
          this.pendingHlCover = cropped;
          this.removeHlCover = false;
          this.modalError = '';
        } catch (err) {
          this.modalError = err?.message || 'Imagen de portada no válida.';
        }
        this.renderModal();
        return;
      }
      if (ev.target.id === 'prof-story-input') {
        const file = ev.target.files?.[0];
        ev.target.value = '';
        if (!file) return;
        try {
          const prep = await validateAndPrepareFile(file);
          if (prep.kind === 'audio') throw new Error('Las historias admiten imagen, GIF o vídeo corto.');
          this.pendingStoryMedia = prep;
          this.modalError = '';
        } catch (err) {
          this.modalError = err?.message || 'Archivo no válido.';
        }
        this.renderModal();
      }
    });

    this.root.addEventListener('submit', async (ev) => {
      if (ev.target.id === 'prof-edit-form') {
        ev.preventDefault();
        this._captureEditDraft();
        const displayName = ev.target.querySelector('#prof-input-name')?.value?.trim() || '';
        const bio = ev.target.querySelector('#prof-input-bio')?.value?.trim() || '';
        const socialLinks = {};
        for (const net of SOCIAL_NETWORKS) {
          const rawVal = ev.target.querySelector(`#prof-link-${net.key}`)?.value || '';
          const check = validateSocialLinkClient(net, rawVal);
          if (!check.ok) {
            this.modalError = check.message;
            this.renderModal();
            return;
          }
          if (check.value) socialLinks[net.key] = check.value;
        }
        const safety = scanTextSafety(`${displayName} ${bio} ${Object.values(socialLinks).join(' ')}`);
        if (safety.blocked) { this.modalError = safety.reason; this.renderModal(); return; }
        this.busy = true;
        this.renderModal();
        try {
          const payload = { display_name: displayName, bio, social_links: socialLinks };
          if (this.pendingAvatar) {
            payload.avatar_base64 = this.pendingAvatar.base64;
            payload.avatar_type = this.pendingAvatar.contentType;
          }
          if (this.pendingBanner) {
            payload.banner_base64 = this.pendingBanner.base64;
            payload.banner_type = this.pendingBanner.contentType;
          } else if (this.removeBanner) {
            payload.remove_banner = true;
          }
          const res = await fetch('/api/social/profile/me', {
            method: 'PUT',
            headers: this._authHeaders(true),
            body: JSON.stringify(payload),
          });
          const data = await res.json().catch(() => ({}));
          if (!res.ok) throw new Error(data.message || 'No se pudo guardar.');
          if (data.user) {
            this.chatService?.syncUserPatch?.(data.user);
            if (this.profile?.user) {
              this.profile.user = { ...this.profile.user, ...data.user };
            }
          }
          this._resetModalState();
          this.onToast('Perfil actualizado');
          await this.loadProfile();
        } catch (err) {
          this.modalError = err?.message || 'Error al guardar.';
        } finally {
          this.busy = false;
          this.renderModal();
        }
        return;
      }

      if (ev.target.id === 'prof-story-form') {
        ev.preventDefault();
        if (!this.pendingStoryMedia) { this.modalError = 'Elige una imagen, GIF o vídeo corto.'; this.renderModal(); return; }
        const caption = ev.target.querySelector('#prof-story-caption')?.value?.trim() || '';
        const hlTitle = ev.target.querySelector('#prof-story-hl')?.value?.trim() || '';
        const safety = scanTextSafety(`${caption} ${hlTitle}`);
        if (safety.blocked) { this.modalError = safety.reason; this.renderModal(); return; }
        this.busy = true;
        this.renderModal();
        try {
          const upRes = await fetch('/api/media/upload', {
            method: 'POST',
            headers: this._authHeaders(true),
            body: JSON.stringify({
              scope: 'story',
              scope_id: 'new',
              content_type: this.pendingStoryMedia.contentType,
              data_base64: this.pendingStoryMedia.base64,
            }),
          });
          const upData = await upRes.json().catch(() => ({}));
          if (!upRes.ok) throw new Error(upData.message || 'No se pudo subir la historia.');
          const res = await fetch('/api/social/stories', {
            method: 'POST',
            headers: this._authHeaders(true),
            body: JSON.stringify({
              media_kind: this.pendingStoryMedia.kind,
              media_url: upData.url,
              duration_sec: this.pendingStoryMedia.durationSec || null,
              caption,
              highlight_title: hlTitle || undefined,
            }),
          });
          const data = await res.json().catch(() => ({}));
          if (!res.ok) throw new Error(data.message || 'No se pudo publicar la historia.');
          this.modal = null;
          this.pendingStoryMedia = null;
          this.onToast(hlTitle ? 'Historia publicada y fijada en destacada' : 'Historia publicada (24 h)');
          await this.loadProfile();
        } catch (err) {
          this.modalError = err?.message || 'Error al subir historia.';
        } finally {
          this.busy = false;
          this.renderModal();
        }
        return;
      }

      if (ev.target.id === 'prof-hl-form') {
        ev.preventDefault();
        const title = ev.target.querySelector('#prof-hl-title')?.value?.trim() || '';
        const storyId = ev.target.querySelector('#prof-hl-story')?.value || '';
        if (!title) { this.modalError = 'Escribe un nombre.'; this.renderModal(); return; }
        this.busy = true;
        this.renderModal();
        try {
          const payload = { title, story_id: storyId || undefined };
          if (this.pendingHlCover) {
            payload.cover_base64 = this.pendingHlCover.base64;
            payload.cover_type = this.pendingHlCover.contentType;
          }
          const res = await fetch('/api/social/highlights', {
            method: 'POST',
            headers: this._authHeaders(true),
            body: JSON.stringify(payload),
          });
          const data = await res.json().catch(() => ({}));
          if (!res.ok) throw new Error(data.message || 'No se pudo crear.');
          this._resetModalState();
          this.onToast(`Destacada «${title}» creada`);
          await this.loadProfile();
        } catch (err) {
          this.modalError = err?.message || 'No se pudo crear.';
        } finally {
          this.busy = false;
          this.renderModal();
        }
        return;
      }

      if (ev.target.id === 'prof-hl-edit-form' && this.editingHighlight) {
        ev.preventDefault();
        const title = ev.target.querySelector('#prof-hl-edit-title')?.value?.trim() || '';
        if (!title) { this.modalError = 'Escribe un nombre.'; this.renderModal(); return; }
        this.busy = true;
        this.renderModal();
        try {
          const payload = { title };
          if (this.pendingHlCover) {
            payload.cover_base64 = this.pendingHlCover.base64;
            payload.cover_type = this.pendingHlCover.contentType;
          } else if (this.removeHlCover) {
            payload.remove_cover = true;
          }
          const res = await fetch(`/api/social/highlights/${encodeURIComponent(this.editingHighlight.id)}`, {
            method: 'PUT',
            headers: this._authHeaders(true),
            body: JSON.stringify(payload),
          });
          const data = await res.json().catch(() => ({}));
          if (!res.ok) throw new Error(data.message || 'No se pudo actualizar.');
          this._resetModalState();
          this.onToast('Destacada actualizada');
          await this.loadProfile();
        } catch (err) {
          this.modalError = err?.message || 'Error al actualizar.';
        } finally {
          this.busy = false;
          this.renderModal();
        }
      }
    });
  }
}
