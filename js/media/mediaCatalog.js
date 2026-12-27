/* ==========================================================================
   Swipe v10.0 — Shared Multimedia, Safety, Lightbox & Voice Recorder Module
   - Zero-cost local GIFs (assets/gifs/*.gif) & Stickers (assets/stickers/*.svg)
   - Safe compression & validation (NO executables/SVG/HTML uploads)
   - Live PII warning (email, phone, password/API key) & dangerous link filter
   - Voice recorder (MediaRecorder webm/opus with iOS Safari mp4 fallback)
   - Fullscreen Lightbox viewer for images & short videos
   ========================================================================== */

export const MEDIA_LIMITS = Object.freeze({
  imageMaxBytes: 450 * 1024,
  gifMaxBytes: 700 * 1024,
  videoMaxBytes: 1536 * 1024,
  videoMaxSeconds: 15,
  audioMaxBytes: 500 * 1024,
  audioMaxSeconds: 30,
});

export const SWIPE_GIFS = Object.freeze([
  { id: 'brutal', label: '¡Brutal!', url: '/assets/gifs/brutal.gif' },
  { id: 'mente', label: 'Mind blown', url: '/assets/gifs/mente.gif' },
  { id: 'dato', label: 'Datazo', url: '/assets/gifs/dato.gif' },
  { id: 'aplausos', label: 'Bravo', url: '/assets/gifs/aplausos.gif' },
  { id: 'duda', label: '¿Cómo?', url: '/assets/gifs/duda.gif' },
  { id: 'estudio', label: 'Apuntado', url: '/assets/gifs/estudio.gif' },
  { id: 'cohete', label: 'Despega', url: '/assets/gifs/cohete.gif' },
  { id: 'corazon', label: 'Me flipa', url: '/assets/gifs/corazon.gif' },
]);

export const SWIPE_STICKERS = Object.freeze([
  { id: 'idea-clave', label: 'Idea clave', url: '/assets/stickers/idea-clave.svg' },
  { id: 'verificado', label: 'Verificado', url: '/assets/stickers/verificado.svg' },
  { id: 'modo-examen', label: 'Modo examen', url: '/assets/stickers/modo-examen.svg' },
  { id: 'ia-power', label: 'IA Power', url: '/assets/stickers/ia-power.svg' },
  { id: 'wow', label: '¡Wow!', url: '/assets/stickers/wow.svg' },
  { id: 'apuntado', label: 'Apuntado', url: '/assets/stickers/apuntado.svg' },
  { id: 'crack', label: 'Crack', url: '/assets/stickers/crack.svg' },
  { id: 'fuego', label: 'Brutal', url: '/assets/stickers/fuego.svg' },
]);

export const SWIPE_EMOJIS = Object.freeze([
  '🔥', '🤯', '👏', '❤️', '🙌', '💡', '🚀', '✨',
  '👀', '🤔', '😂', '😮', '📚', '🧠', '🎯', '⚡',
  '✅', '❌', '📌', '🔬', '💻', '🤖', '🎧', '👍',
]);

const FORBIDDEN_EXT_RE = /\.(exe|msi|bat|cmd|sh|ps1|vbs|js|mjs|html|htm|svg|php|py|apk|ipa|jar|dll|scr|zip|rar|7z|tar|gz)$/i;
const DANGEROUS_LINK_RE = /(javascript:|data:text\/html|vbscript:|file:\/\/|https?:\/\/[^\s]*\.(?:exe|msi|bat|cmd|sh|ps1|vbs|apk|scr|dll)(?:$|[?#]))/i;
const EMAIL_RE = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/;
const PHONE_RE = /(?:\+?\d[\s\-().]?){9,15}/;
const SECRET_RE = /(?:contrase[nñ]a|password|passwd|clave\s*[:=]|api[_\s-]?key|token\s*[:=]|AIza[0-9A-Za-z_-]{16,}|\bAQ\.[0-9A-Za-z._-]{20,}|sk-[A-Za-z0-9]{16,}|ghp_[A-Za-z0-9]{16,})/i;
const URL_IN_TEXT_RE = /https:\/\/[^\s<>"{}|\\^`[\]]{4,320}/i;

function escHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function extractFirstHttpsUrl(text) {
  const m = String(text || '').match(URL_IN_TEXT_RE);
  return m ? m[0].replace(/[.,;:!?)]+$/, '') : '';
}

export function scanTextSafety(rawText) {
  const text = String(rawText || '');
  if (!text.trim()) return { blocked: false, reason: '', piiWarning: '' };

  if (DANGEROUS_LINK_RE.test(text)) {
    return {
      blocked: true,
      reason: 'Por seguridad, no se permiten enlaces peligrosos ni archivos ejecutables.',
      piiWarning: '',
    };
  }

  const warnings = [];
  if (SECRET_RE.test(text)) warnings.push('contraseña o clave privada');
  if (EMAIL_RE.test(text)) warnings.push('correo electrónico');
  if (PHONE_RE.test(text)) warnings.push('teléfono');

  return {
    blocked: false,
    reason: '',
    piiWarning: warnings.length
      ? `Aviso de privacidad: parece que vas a compartir un ${warnings.join(' / ')}. Mejor no publiques datos privados.`
      : '',
  };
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

export function blobToBase64(blob) {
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
      reject(new Error('No se pudo abrir esa imagen.'));
    };
    img.src = url;
  });
}

function probeVideoDuration(file) {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const v = document.createElement('video');
    v.preload = 'metadata';
    v.muted = true;
    v.onloadedmetadata = () => {
      const dur = Number.isFinite(v.duration) ? v.duration : 0;
      URL.revokeObjectURL(url);
      resolve(dur);
    };
    v.onerror = () => {
      URL.revokeObjectURL(url);
      resolve(0);
    };
    v.src = url;
  });
}

export async function validateAndPrepareFile(file) {
  if (!file) throw new Error('No se seleccionó ningún archivo.');
  const name = String(file.name || '').trim();
  const type = String(file.type || '').toLowerCase();

  if (FORBIDDEN_EXT_RE.test(name)) {
    throw new Error('Formato no permitido por seguridad (no se admiten ejecutables, scripts, HTML ni SVG).');
  }

  // Animated GIF
  if (type === 'image/gif' || /\.gif$/i.test(name)) {
    if (file.size > MEDIA_LIMITS.gifMaxBytes) {
      throw new Error(`El GIF supera el límite gratuito (${Math.round(MEDIA_LIMITS.gifMaxBytes / 1024)} KB).`);
    }
    return {
      kind: 'gif',
      contentType: 'image/gif',
      base64: await blobToBase64(file),
      byteSize: file.size,
      previewUrl: URL.createObjectURL(file),
      label: name || 'GIF',
    };
  }

  // Raster image (compressed via Canvas to <= 450 KB)
  if (/^image\/(jpeg|jpg|png|webp|heic|heif)$/i.test(type) || /\.(jpe?g|png|webp)$/i.test(name)) {
    const img = await loadImageElement(file);
    const maxDim = 1080;
    const scale = Math.min(1, maxDim / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
    let w = Math.max(1, Math.round((img.naturalWidth || 1) * scale));
    let h = Math.max(1, Math.round((img.naturalHeight || 1) * scale));
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Tu navegador no permite comprimir imágenes.');

    for (let pass = 0; pass < 3; pass += 1) {
      canvas.width = w;
      canvas.height = h;
      ctx.clearRect(0, 0, w, h);
      ctx.drawImage(img, 0, 0, w, h);
      for (const q of [0.82, 0.68, 0.54, 0.42]) {
        const webp = await new Promise((res) => canvas.toBlob(res, 'image/webp', q));
        if (webp && webp.size <= MEDIA_LIMITS.imageMaxBytes) {
          return {
            kind: 'image',
            contentType: 'image/webp',
            base64: await blobToBase64(webp),
            byteSize: webp.size,
            previewUrl: URL.createObjectURL(webp),
            label: name || 'Imagen',
          };
        }
        const jpg = await new Promise((res) => canvas.toBlob(res, 'image/jpeg', q));
        if (jpg && jpg.size <= MEDIA_LIMITS.imageMaxBytes) {
          return {
            kind: 'image',
            contentType: 'image/jpeg',
            base64: await blobToBase64(jpg),
            byteSize: jpg.size,
            previewUrl: URL.createObjectURL(jpg),
            label: name || 'Imagen',
          };
        }
      }
      w = Math.max(240, Math.round(w * 0.72));
      h = Math.max(240, Math.round(h * 0.72));
    }
    throw new Error(`La imagen sigue superando ${Math.round(MEDIA_LIMITS.imageMaxBytes / 1024)} KB tras comprimirla.`);
  }

  // Short Video (MP4 / WebM / MOV)
  if (/^video\/(mp4|webm|quicktime)$/i.test(type)) {
    if (file.size > MEDIA_LIMITS.videoMaxBytes) {
      throw new Error(`El vídeo supera el límite gratuito (${Math.round(MEDIA_LIMITS.videoMaxBytes / 1024)} KB · máx. ${MEDIA_LIMITS.videoMaxSeconds} s).`);
    }
    const dur = await probeVideoDuration(file);
    if (dur > MEDIA_LIMITS.videoMaxSeconds + 0.6) {
      throw new Error(`El vídeo dura ${Math.round(dur)} s (máx. ${MEDIA_LIMITS.videoMaxSeconds} s gratis).`);
    }
    return {
      kind: 'video',
      contentType: type,
      base64: await blobToBase64(file),
      byteSize: file.size,
      durationSec: Math.round(dur * 10) / 10,
      previewUrl: URL.createObjectURL(file),
      label: name || 'Vídeo corto',
    };
  }

  // Audio clip
  if (/^audio\/(webm|mp4|mpeg|ogg|wav|x-m4a)$/i.test(type)) {
    if (file.size > MEDIA_LIMITS.audioMaxBytes) {
      throw new Error(`El audio supera el límite gratuito (${Math.round(MEDIA_LIMITS.audioMaxBytes / 1024)} KB · máx. ${MEDIA_LIMITS.audioMaxSeconds} s).`);
    }
    const normType = type === 'audio/x-m4a' ? 'audio/mp4' : type;
    return {
      kind: 'audio',
      contentType: normType,
      base64: await blobToBase64(file),
      byteSize: file.size,
      previewUrl: URL.createObjectURL(file),
      label: name || 'Audio',
    };
  }

  throw new Error('Usa JPG, PNG, WebP, GIF, vídeo MP4/WebM o audio corto (sin ejecutables).');
}

export function createVoiceRecorder({ onTick, onStop, onError } = {}) {
  let mediaRecorder = null;
  let stream = null;
  let chunks = [];
  let timerId = null;
  let startedAt = 0;
  let active = false;
  let cancelled = false;

  const cleanup = () => {
    if (timerId) {
      clearInterval(timerId);
      timerId = null;
    }
    if (stream) {
      stream.getTracks().forEach((t) => {
        try { t.stop(); } catch {}
      });
      stream = null;
    }
    mediaRecorder = null;
    active = false;
  };

  return {
    isRecording() {
      return active;
    },
    async start() {
      if (active) return false;
      if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
        if (onError) onError('Tu navegador no permite grabar audio aquí.');
        return false;
      }
      cancelled = false;
      chunks = [];
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        const mimeCandidates = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus'];
        const chosenMime = mimeCandidates.find((m) => MediaRecorder.isTypeSupported?.(m)) || '';
        mediaRecorder = chosenMime ? new MediaRecorder(stream, { mimeType: chosenMime, audioBitsPerSecond: 32000 }) : new MediaRecorder(stream);
        startedAt = Date.now();
        active = true;

        mediaRecorder.ondataavailable = (ev) => {
          if (ev.data && ev.data.size > 0) chunks.push(ev.data);
        };
        mediaRecorder.onstop = async () => {
          const durationSec = Math.max(1, Math.round((Date.now() - startedAt) / 1000));
          const mime = (mediaRecorder?.mimeType || chosenMime || 'audio/webm').split(';')[0].trim().toLowerCase();
          const safeMime = /^audio\/(webm|mp4|ogg|mpeg|wav)$/.test(mime) ? mime : 'audio/webm';
          const blob = new Blob(chunks, { type: safeMime });
          const wasCancelled = cancelled;
          cleanup();
          if (wasCancelled) return;
          if (!blob.size) {
            if (onError) onError('No se capturó audio. Inténtalo de nuevo.');
            return;
          }
          if (blob.size > MEDIA_LIMITS.audioMaxBytes) {
            if (onError) onError(`El audio supera ${Math.round(MEDIA_LIMITS.audioMaxBytes / 1024)} KB.`);
            return;
          }
          const base64 = await blobToBase64(blob);
          if (onStop) {
            onStop({
              kind: 'audio',
              contentType: safeMime,
              base64,
              byteSize: blob.size,
              durationSec,
              previewUrl: URL.createObjectURL(blob),
              label: `Nota de voz (${durationSec} s)`,
            });
          }
        };

        mediaRecorder.start(250);
        if (onTick) onTick(0);
        timerId = setInterval(() => {
          const secs = Math.floor((Date.now() - startedAt) / 1000);
          if (onTick) onTick(secs);
          if (secs >= MEDIA_LIMITS.audioMaxSeconds && active && mediaRecorder?.state === 'recording') {
            mediaRecorder.stop();
          }
        }, 500);
        return true;
      } catch {
        cleanup();
        if (onError) onError('Permite el micrófono para grabar una nota de voz.');
        return false;
      }
    },
    stop() {
      if (mediaRecorder && mediaRecorder.state === 'recording') {
        mediaRecorder.stop();
      } else {
        cleanup();
      }
    },
    cancel() {
      cancelled = true;
      if (mediaRecorder && mediaRecorder.state === 'recording') {
        mediaRecorder.stop();
      } else {
        cleanup();
      }
    },
  };
}

export function renderRichAttachmentHtml(att, { allowLightbox = true } = {}) {
  if (!att || typeof att !== 'object') return '';
  const kind = String(att.kind || '').toLowerCase();
  const url = String(att.url || '').trim();
  const label = String(att.label || att.title || '').trim();
  const safeUrl = /^(\/api\/|\/assets\/|https:\/\/)/i.test(url) ? url : '';

  if (kind === 'sticker' && safeUrl) {
    return `<div class="rich-att rich-att--sticker"><img src="${escHtml(safeUrl)}" alt="${escHtml(label || 'Sticker')}" loading="lazy" /></div>`;
  }
  if (kind === 'gif' && safeUrl) {
    return `<div class="rich-att rich-att--gif"${allowLightbox ? ` data-lightbox-type="image" data-lightbox-src="${escHtml(safeUrl)}" data-lightbox-caption="${escHtml(label || 'GIF')}"` : ''}><img src="${escHtml(safeUrl)}" alt="${escHtml(label || 'GIF')}" loading="lazy" /><span class="rich-att__tag">GIF</span></div>`;
  }
  if (kind === 'image' && safeUrl) {
    return `<button type="button" class="rich-att rich-att--image"${allowLightbox ? ` data-lightbox-type="image" data-lightbox-src="${escHtml(safeUrl)}" data-lightbox-caption="${escHtml(label || 'Imagen')}"` : ''} aria-label="Ver imagen a pantalla completa"><img src="${escHtml(safeUrl)}" alt="${escHtml(label || 'Imagen adjunta')}" loading="lazy" /></button>`;
  }
  if (kind === 'video' && safeUrl) {
    return `<div class="rich-att rich-att--video"><video src="${escHtml(safeUrl)}" controls playsinline preload="metadata"></video>${allowLightbox ? `<button type="button" class="rich-att__fs-btn" data-lightbox-type="video" data-lightbox-src="${escHtml(safeUrl)}" data-lightbox-caption="${escHtml(label || 'Vídeo corto')}" aria-label="Ampliar vídeo">⤢</button>` : ''}</div>`;
  }
  if (kind === 'audio' && safeUrl) {
    const dur = att.duration_sec ? `<span class="rich-att__dur">${escHtml(String(att.duration_sec))} s</span>` : '';
    return `<div class="rich-att rich-att--audio"><audio src="${escHtml(safeUrl)}" controls preload="none"></audio>${dur}</div>`;
  }
  if (kind === 'link' && /^https:\/\//i.test(url)) {
    const domain = escHtml(att.domain || (() => { try { return new URL(url).hostname; } catch { return 'enlace'; } })());
    const title = escHtml(att.title || label || domain);
    const desc = att.description ? `<span class="link-preview-card__desc">${escHtml(String(att.description).slice(0, 110))}</span>` : '';
    return `<a class="link-preview-card" href="${escHtml(url)}" target="_blank" rel="noopener noreferrer">
      <span class="link-preview-card__domain">🔗 ${domain}</span>
      <strong class="link-preview-card__title">${title}</strong>
      ${desc}
    </a>`;
  }
  return '';
}

export function openMediaLightbox({ type = 'image', src = '', caption = '' } = {}) {
  const safeSrc = String(src || '').trim();
  if (!safeSrc || !/^(\/api\/|\/assets\/|https:\/\/|blob:)/i.test(safeSrc)) return;
  let root = document.getElementById('media-lightbox-root');
  if (!root) {
    root = document.createElement('div');
    root.id = 'media-lightbox-root';
    document.body.appendChild(root);
  }
  root.className = 'swipe-lightbox is-open';
  root.innerHTML = `
    <div class="swipe-lightbox__backdrop" data-lb-close></div>
    <div class="swipe-lightbox__dialog" role="dialog" aria-modal="true" aria-label="${escHtml(caption || 'Vista ampliada')}">
      <button type="button" class="swipe-lightbox__close" data-lb-close aria-label="Cerrar">×</button>
      ${type === 'video'
        ? `<video src="${escHtml(safeSrc)}" controls autoplay playsinline class="swipe-lightbox__media"></video>`
        : `<img src="${escHtml(safeSrc)}" alt="${escHtml(caption || 'Imagen')}" class="swipe-lightbox__media" />`}
      ${caption ? `<p class="swipe-lightbox__caption">${escHtml(caption)}</p>` : ''}
    </div>
  `;
  const close = () => {
    root.className = 'swipe-lightbox';
    root.innerHTML = '';
    document.removeEventListener('keydown', onKey);
  };
  const onKey = (ev) => {
    if (ev.key === 'Escape') close();
  };
  document.addEventListener('keydown', onKey);
  root.querySelectorAll('[data-lb-close]').forEach((el) => el.addEventListener('click', close));
}

export function spawnDoubleTapHeart(containerEl, clientX, clientY) {
  if (!containerEl || typeof document === 'undefined') return;
  const rect = containerEl.getBoundingClientRect();
  const x = Number.isFinite(clientX) ? clientX - rect.left : rect.width / 2;
  const y = Number.isFinite(clientY) ? clientY - rect.top : rect.height / 2;
  const el = document.createElement('span');
  el.className = 'swipe-dbltap-heart';
  el.setAttribute('aria-hidden', 'true');
  el.style.left = `${Math.max(24, Math.min(rect.width - 24, x))}px`;
  el.style.top = `${Math.max(24, Math.min(rect.height - 24, y))}px`;
  el.innerHTML = '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"/></svg>';
  containerEl.appendChild(el);
  setTimeout(() => {
    try { el.remove(); } catch {}
  }, 760);
}

export async function compressAvatarImage(file) {
  if (!file) throw new Error('Selecciona una imagen.');
  const name = String(file.name || '').trim();
  const type = String(file.type || '').toLowerCase();
  const extOk = /\.(jpe?g|png|webp|heic|heif)$/i.test(name);
  if (FORBIDDEN_EXT_RE.test(name) || (!/^image\/(jpeg|jpg|png|webp|heic|heif)$/i.test(type) && !extOk)) {
    throw new Error('Usa una imagen JPG, PNG o WebP válida para tu perfil.');
  }
  const img = await loadImageElement(file);
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('No se pudo comprimir la foto.');
  const minSide = Math.min(img.naturalWidth || 1, img.naturalHeight || 1);
  const sx = ((img.naturalWidth || 1) - minSide) / 2;
  const sy = ((img.naturalHeight || 1) - minSide) / 2;
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, size, size);
  ctx.drawImage(img, sx, sy, minSide, minSide, 0, 0, size, size);
  for (const q of [0.84, 0.68, 0.52]) {
    const blob = await new Promise((res) => canvas.toBlob(res, 'image/webp', q));
    if (blob && blob.type === 'image/webp' && blob.size <= 115 * 1024) {
      return { contentType: 'image/webp', base64: await blobToBase64(blob), byteSize: blob.size, previewUrl: URL.createObjectURL(blob) };
    }
    const jpg = await new Promise((res) => canvas.toBlob(res, 'image/jpeg', q));
    if (jpg && jpg.size <= 115 * 1024) {
      const realType = jpg.type === 'image/png' || jpg.type === 'image/webp' ? jpg.type : 'image/jpeg';
      return { contentType: realType, base64: await blobToBase64(jpg), byteSize: jpg.size, previewUrl: URL.createObjectURL(jpg) };
    }
  }
  throw new Error('La foto de perfil supera 120 KB.');
}
