/* ==========================================================================
   Swipe v13.6 — Reusable Interactive Zoom & Pan Image Cropper
   - Supports `shape: 'circle'` (256x256, <= 115 KB) for Avatar & Highlight Cover
   - Supports `shape: 'banner'` (900x300, 3:1, <= 235 KB) for Profile Banner
   - Pointer drag/pan + 2-finger pinch zoom + mouse wheel + slider & +/-/Centrar
   - Outer-only dimming mask (ZERO darkening inside the crop frame!)
   - Strict cover boundary clamping (no empty corners ever)
   - Solid #ffffff base before JPEG fallback so transparent PNGs never turn dark
   - Real `blob.type` verification for iOS Safari WebP->PNG quirk
   ========================================================================== */

import { blobToBase64 } from './mediaCatalog.js?v=13.8';

const FORBIDDEN_EXT_RE = /\.(exe|msi|bat|cmd|ps1|sh|js|mjs|cjs|html?|htm|xhtml|svg|php|py|rb|jar|apk|ipa|dmg|scr|vbs|dll|zip|rar)$/i;
const VALID_IMG_MIME_RE = /^image\/(jpeg|jpg|png|webp|heic|heif)$/i;
const VALID_IMG_EXT_RE = /\.(jpe?g|png|webp|heic|heif)$/i;

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function loadImageFromFile(file) {
  return new Promise((resolve, reject) => {
    const objectUrl = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => resolve({ img, objectUrl });
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      reject(new Error('No se pudo abrir esa imagen. Prueba con JPG, PNG o WebP.'));
    };
    img.src = objectUrl;
  });
}

async function encodeCanvas(canvas, maxBytes) {
  const qualities = [0.86, 0.74, 0.62, 0.50];
  for (const q of qualities) {
    const webp = await new Promise((res) => canvas.toBlob(res, 'image/webp', q));
    if (webp && webp.type === 'image/webp' && webp.size > 0 && webp.size <= maxBytes) {
      return {
        contentType: 'image/webp',
        base64: await blobToBase64(webp),
        byteSize: webp.size,
        previewUrl: URL.createObjectURL(webp),
      };
    }
    const jpg = await new Promise((res) => canvas.toBlob(res, 'image/jpeg', q));
    if (jpg && jpg.size > 0 && jpg.size <= maxBytes) {
      const realType = jpg.type === 'image/png' || jpg.type === 'image/webp' ? jpg.type : 'image/jpeg';
      return {
        contentType: realType,
        base64: await blobToBase64(jpg),
        byteSize: jpg.size,
        previewUrl: URL.createObjectURL(jpg),
      };
    }
  }
  throw new Error(`La imagen recortada supera ${Math.round(maxBytes / 1024)} KB. Prueba con otra foto.`);
}

export async function openImageCropper(file, opts = {}) {
  if (!file) return null;
  const name = String(file.name || '').trim();
  const type = String(file.type || '').toLowerCase();
  if (FORBIDDEN_EXT_RE.test(name) || (!VALID_IMG_MIME_RE.test(type) && !VALID_IMG_EXT_RE.test(name))) {
    throw new Error('Usa una imagen JPG, PNG o WebP válida.');
  }

  const shape = opts.shape === 'banner' ? 'banner' : 'circle';
  const title = opts.title || (shape === 'banner' ? 'Ajustar banner del perfil' : 'Ajustar imagen');
  const outWidth = Number(opts.outWidth) || (shape === 'banner' ? 900 : 256);
  const outHeight = Number(opts.outHeight) || (shape === 'banner' ? 300 : 256);
  const maxBytes = Number(opts.maxBytes) || (shape === 'banner' ? 235 * 1024 : 115 * 1024);

  const { img, objectUrl } = await loadImageFromFile(file);
  const natW = Math.max(1, img.naturalWidth || 1);
  const natH = Math.max(1, img.naturalHeight || 1);

  return new Promise((resolve, reject) => {
    const existing = document.getElementById('swipe-cropper-root');
    if (existing) existing.remove();

    const root = document.createElement('div');
    root.id = 'swipe-cropper-root';
    root.className = 'swipe-cropper-backdrop';
    root.innerHTML = `
      <div class="swipe-cropper-card" role="dialog" aria-modal="true" aria-label="${esc(title)}">
        <header class="swipe-cropper-head">
          <h3>${esc(title)}</h3>
          <button type="button" class="comm-modal-close" data-crop-cancel="1" aria-label="Cancelar">×</button>
        </header>
        <p class="swipe-cropper-hint">Arrastra para encuadrar y usa el zoom o pellizca con dos dedos.</p>
        <div class="swipe-cropper-stage" data-crop-stage="1">
          <img src="${objectUrl}" alt="Recorte" class="swipe-cropper-img" draggable="false" />
          <div class="swipe-cropper-hole swipe-cropper-hole--${shape}" data-crop-hole="1" aria-hidden="true"></div>
        </div>
        <div class="swipe-cropper-controls">
          <button type="button" class="swipe-cropper-step" data-crop-step="-0.15" aria-label="Alejar">−</button>
          <input type="range" class="swipe-cropper-range" id="swipe-cropper-zoom" min="1" max="3.5" step="0.02" value="1" aria-label="Zoom" />
          <button type="button" class="swipe-cropper-step" data-crop-step="0.15" aria-label="Acercar">+</button>
          <span class="swipe-cropper-zoom-val" id="swipe-cropper-zoom-val">100%</span>
          <button type="button" class="btn btn-ghost btn-sm swipe-cropper-reset" data-crop-reset="1">Centrar</button>
        </div>
        <div class="swipe-cropper-error" id="swipe-cropper-error" hidden></div>
        <footer class="swipe-cropper-actions">
          <button type="button" class="btn btn-primary" data-crop-apply="1">Aplicar recorte</button>
          <button type="button" class="btn btn-ghost" data-crop-cancel="1">Cancelar</button>
        </footer>
      </div>
    `;
    document.body.appendChild(root);

    const stage = root.querySelector('[data-crop-stage]');
    const hole = root.querySelector('[data-crop-hole]');
    const imgEl = root.querySelector('.swipe-cropper-img');
    const zoomInput = root.querySelector('#swipe-cropper-zoom');
    const zoomVal = root.querySelector('#swipe-cropper-zoom-val');
    const applyBtn = root.querySelector('[data-crop-apply]');
    const errEl = root.querySelector('#swipe-cropper-error');

    let frameW = shape === 'banner' ? 320 : 240;
    let frameH = shape === 'banner' ? 106.67 : 240;
    let baseScale = 1;
    let zoom = 1;
    let offsetX = 0;
    let offsetY = 0;
    let closed = false;

    const pointers = new Map();
    let dragStart = null;
    let pinchStart = null;

    const measureFrame = () => {
      const hr = hole.getBoundingClientRect();
      if (hr.width > 10 && hr.height > 10) {
        frameW = hr.width;
        frameH = hr.height;
      }
      baseScale = Math.max(frameW / natW, frameH / natH);
    };

    const clampOffsets = () => {
      const scale = baseScale * zoom;
      const dispW = natW * scale;
      const dispH = natH * scale;
      const maxX = Math.max(0, (dispW - frameW) / 2);
      const maxY = Math.max(0, (dispH - frameH) / 2);
      offsetX = Math.max(-maxX, Math.min(maxX, offsetX));
      offsetY = Math.max(-maxY, Math.min(maxY, offsetY));
    };

    const paint = () => {
      clampOffsets();
      const scale = baseScale * zoom;
      const dispW = natW * scale;
      const dispH = natH * scale;
      imgEl.style.width = `${dispW}px`;
      imgEl.style.height = `${dispH}px`;
      imgEl.style.transform = `translate(-50%, -50%) translate3d(${offsetX}px, ${offsetY}px, 0)`;
      zoomInput.value = String(zoom.toFixed(2));
      zoomVal.textContent = `${Math.round(zoom * 100)}%`;
    };

    const setZoom = (nextZoom, anchorX = 0, anchorY = 0) => {
      const clamped = Math.max(1, Math.min(3.5, Number(nextZoom) || 1));
      const ratio = clamped / zoom;
      if (Number.isFinite(ratio) && ratio > 0) {
        offsetX = anchorX + (offsetX - anchorX) * ratio;
        offsetY = anchorY + (offsetY - anchorY) * ratio;
      }
      zoom = clamped;
      paint();
    };

    const cleanup = () => {
      if (closed) return;
      closed = true;
      document.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('resize', onResize);
      try { root.remove(); } catch {}
      try { URL.revokeObjectURL(objectUrl); } catch {}
    };

    const onKeyDown = (ev) => {
      if (ev.key === 'Escape') {
        cleanup();
        resolve(null);
      }
    };

    const onResize = () => {
      measureFrame();
      paint();
    };

    document.addEventListener('keydown', onKeyDown);
    window.addEventListener('resize', onResize);

    // Measure after layout
    measureFrame();
    paint();
    requestAnimationFrame(() => {
      if (!closed) {
        measureFrame();
        paint();
      }
    });

    // Drag & Pinch
    const onPointerDown = (ev) => {
      if (closed) return;
      stage.setPointerCapture?.(ev.pointerId);
      pointers.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
      if (pointers.size === 1) {
        dragStart = { x: ev.clientX, y: ev.clientY, ox: offsetX, oy: offsetY };
        pinchStart = null;
      } else if (pointers.size === 2) {
        const [a, b] = [...pointers.values()];
        pinchStart = {
          dist: Math.max(1, Math.hypot(b.x - a.x, b.y - a.y)),
          zoom,
        };
        dragStart = null;
      }
    };

    const onPointerMove = (ev) => {
      if (!pointers.has(ev.pointerId) || closed) return;
      pointers.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
      if (pointers.size === 2 && pinchStart) {
        const [a, b] = [...pointers.values()];
        const dist = Math.max(1, Math.hypot(b.x - a.x, b.y - a.y));
        setZoom(pinchStart.zoom * (dist / pinchStart.dist));
      } else if (pointers.size === 1 && dragStart) {
        offsetX = dragStart.ox + (ev.clientX - dragStart.x);
        offsetY = dragStart.oy + (ev.clientY - dragStart.y);
        paint();
      }
    };

    const onPointerEnd = (ev) => {
      pointers.delete(ev.pointerId);
      if (pointers.size === 1) {
        const [remaining] = [...pointers.values()];
        dragStart = { x: remaining.x, y: remaining.y, ox: offsetX, oy: offsetY };
        pinchStart = null;
      } else if (pointers.size === 0) {
        dragStart = null;
        pinchStart = null;
      }
    };

    stage.addEventListener('pointerdown', onPointerDown);
    stage.addEventListener('pointermove', onPointerMove);
    stage.addEventListener('pointerup', onPointerEnd);
    stage.addEventListener('pointercancel', onPointerEnd);

    stage.addEventListener(
      'wheel',
      (ev) => {
        ev.preventDefault();
        const delta = ev.deltaY < 0 ? 0.12 : -0.12;
        setZoom(zoom + delta);
      },
      { passive: false }
    );

    zoomInput.addEventListener('input', () => {
      setZoom(Number(zoomInput.value));
    });

    root.addEventListener('click', async (ev) => {
      const t = ev.target;
      if (t === root || t.closest('[data-crop-cancel]')) {
        cleanup();
        resolve(null);
        return;
      }
      const stepBtn = t.closest('[data-crop-step]');
      if (stepBtn) {
        setZoom(zoom + Number(stepBtn.dataset.cropStep || 0));
        return;
      }
      if (t.closest('[data-crop-reset]')) {
        zoom = 1;
        offsetX = 0;
        offsetY = 0;
        paint();
        return;
      }
      if (t.closest('[data-crop-apply]')) {
        errEl.hidden = true;
        applyBtn.disabled = true;
        applyBtn.textContent = 'Recortando…';
        try {
          measureFrame();
          clampOffsets();
          const scale = baseScale * zoom;
          const sw = Math.min(natW, frameW / scale);
          const sh = Math.min(natH, frameH / scale);
          const centerX = natW / 2 - offsetX / scale;
          const centerY = natH / 2 - offsetY / scale;
          const sx = Math.max(0, Math.min(natW - sw, centerX - sw / 2));
          const sy = Math.max(0, Math.min(natH - sh, centerY - sh / 2));

          const canvas = document.createElement('canvas');
          canvas.width = outWidth;
          canvas.height = outHeight;
          const ctx = canvas.getContext('2d');
          if (!ctx) throw new Error('No se pudo generar el recorte.');
          // White base ensures transparent PNGs never turn dark on JPEG fallback
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, outWidth, outHeight);
          ctx.imageSmoothingEnabled = true;
          ctx.imageSmoothingQuality = 'high';
          ctx.drawImage(img, sx, sy, sw, sh, 0, 0, outWidth, outHeight);

          const result = await encodeCanvas(canvas, maxBytes);
          cleanup();
          resolve(result);
        } catch (err) {
          applyBtn.disabled = false;
          applyBtn.textContent = 'Aplicar recorte';
          errEl.textContent = err?.message || 'Error al recortar la imagen.';
          errEl.hidden = false;
        }
      }
    });

    // Expose safe error rejection hook unused unless caller throws synchronously
    void reject;
  });
}
