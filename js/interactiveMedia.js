/* ==========================================================================
   Swipe — Interactive Legal Media Engine (Progressive HD, Parallax,
   Hotspots, Before/After Compare Slider & Lightbox Modal)
   ========================================================================== */

import { clamp, prefersReducedMotion, safeUrl } from './utils.js';

const MEDIA_ICONS = {
  expand:
    '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" y1="3" x2="14" y2="10"/><line x1="3" y1="21" x2="10" y2="14"/></svg>',
  compareArrows:
    '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="8 7 3 12 8 17"/><polyline points="16 7 21 12 16 17"/></svg>'
};

/**
 * Initializes the shared full-screen image lightbox modal for the "Ampliar" button.
 */
export function createMediaLightbox({ onOpen, onClose } = {}) {
  let modal = document.getElementById('media-lightbox');
  if (!modal) {
    modal = document.createElement('div');
    modal.id = 'media-lightbox';
    modal.className = 'media-lightbox';
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-modal', 'true');
    modal.setAttribute('aria-label', 'Imagen ampliada');
    modal.hidden = true;

    const backdrop = document.createElement('div');
    backdrop.className = 'media-lightbox__backdrop';

    const dialog = document.createElement('div');
    dialog.className = 'media-lightbox__dialog';

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'media-lightbox__close';
    closeBtn.setAttribute('aria-label', 'Cerrar imagen ampliada (Esc)');
    closeBtn.textContent = '×';

    const imgWrap = document.createElement('div');
    imgWrap.className = 'media-lightbox__img-wrap';

    const img = document.createElement('img');
    img.className = 'media-lightbox__img';
    img.decoding = 'async';
    imgWrap.appendChild(img);

    const meta = document.createElement('div');
    meta.className = 'media-lightbox__meta';

    const caption = document.createElement('p');
    caption.className = 'media-lightbox__caption';

    const creditRow = document.createElement('div');
    creditRow.className = 'media-lightbox__credit-row';

    meta.append(caption, creditRow);
    dialog.append(closeBtn, imgWrap, meta);
    modal.append(backdrop, dialog);
    document.body.appendChild(modal);
  }

  const closeBtn = modal.querySelector('.media-lightbox__close');
  const backdrop = modal.querySelector('.media-lightbox__backdrop');
  const imgEl = modal.querySelector('.media-lightbox__img');
  const captionEl = modal.querySelector('.media-lightbox__caption');
  const creditRow = modal.querySelector('.media-lightbox__credit-row');

  let lastFocus = null;
  let isOpen = false;

  function close() {
    if (!isOpen) return;
    isOpen = false;
    modal.hidden = true;
    imgEl.removeAttribute('src');
    if (lastFocus && typeof lastFocus.focus === 'function') {
      try {
        lastFocus.focus();
      } catch {
        // Ignore if trigger is no longer in DOM
      }
    }
    lastFocus = null;
    if (typeof onClose === 'function') onClose();
  }

  function open(image, triggerEl = null) {
    if (!image?.url) return;
    const validUrl = safeUrl(image.url);
    if (!validUrl) return;

    lastFocus = triggerEl || document.activeElement;
    isOpen = true;

    imgEl.src = validUrl;
    imgEl.alt = image.alt || 'Imagen de la noticia';
    captionEl.textContent = image.alt || '';

    creditRow.replaceChildren();
    const sourcePage = safeUrl(image.source_page);
    if (sourcePage) {
      const link = document.createElement('a');
      link.className = 'media-lightbox__credit-link';
      link.href = sourcePage;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.textContent = image.credit || 'Wikimedia Commons';
      creditRow.appendChild(link);
    } else {
      const span = document.createElement('span');
      span.className = 'media-lightbox__credit-text';
      span.textContent = image.credit || 'Wikimedia Commons';
      creditRow.appendChild(span);
    }

    modal.hidden = false;
    closeBtn.focus();
    if (typeof onOpen === 'function') onOpen();
  }

  closeBtn.addEventListener('click', close);
  backdrop.addEventListener('click', close);
  document.addEventListener('keydown', (event) => {
    if (isOpen && event.key === 'Escape') {
      event.preventDefault();
      close();
    }
  });

  return {
    open,
    close,
    isOpen: () => isOpen
  };
}

function createProgressiveImagePair(image, { extraClass = '', onBothFailed, onHdLoaded } = {}) {
  const thumbUrl = safeUrl(image.thumb_url) || safeUrl(image.url);
  const hdUrl = safeUrl(image.url);

  let thumbOk = false;
  let thumbFailed = false;
  let hdFailed = false;

  const checkFailure = () => {
    if (hdFailed && (thumbFailed || thumbUrl === hdUrl)) {
      if (typeof onBothFailed === 'function') onBothFailed();
    }
  };

  const thumbImg = document.createElement('img');
  thumbImg.className = `card-media__img card-media__thumb${extraClass ? ` ${extraClass}` : ''}`;
  thumbImg.alt = '';
  thumbImg.setAttribute('aria-hidden', 'true');
  thumbImg.decoding = 'async';
  thumbImg.loading = 'eager';
  thumbImg.referrerPolicy = 'no-referrer';
  thumbImg.src = thumbUrl;

  thumbImg.addEventListener('load', () => {
    thumbOk = true;
  });
  thumbImg.addEventListener('error', () => {
    thumbFailed = true;
    checkFailure();
  });

  const hdImg = document.createElement('img');
  hdImg.className = `card-media__img card-media__hd${extraClass ? ` ${extraClass}` : ''}`;
  hdImg.alt = image.alt || '';
  hdImg.loading = 'lazy';
  hdImg.decoding = 'async';
  hdImg.referrerPolicy = 'no-referrer';
  hdImg.src = hdUrl;

  const markLoaded = () => {
    if (typeof onHdLoaded === 'function') onHdLoaded();
  };

  hdImg.addEventListener('load', markLoaded);
  hdImg.addEventListener('error', () => {
    hdFailed = true;
    if (thumbOk && thumbUrl !== hdUrl) {
      thumbImg.classList.add('is-sharp-fallback');
      hdImg.hidden = true;
    } else {
      checkFailure();
    }
  });

  if (hdImg.complete && hdImg.naturalWidth > 0) {
    queueMicrotask(markLoaded);
  }

  return { thumbImg, hdImg };
}

function attachDesktopParallax(containerEl, stageEl) {
  if (
    prefersReducedMotion() ||
    typeof window === 'undefined' ||
    (typeof window.matchMedia === 'function' && !window.matchMedia('(pointer: fine)').matches)
  ) {
    return;
  }

  let rafId = null;
  let targetX = 0;
  let targetY = 0;

  const apply = () => {
    rafId = null;
    const parentCard = containerEl.closest('.swipe-card');
    if (parentCard?.classList.contains('is-paused')) return;
    stageEl.style.setProperty('--parallax-x', `${targetX.toFixed(2)}px`);
    stageEl.style.setProperty('--parallax-y', `${targetY.toFixed(2)}px`);
  };

  containerEl.addEventListener('pointermove', (event) => {
    if (event.pointerType !== 'mouse') return;
    const rect = containerEl.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const normX = ((event.clientX - rect.left) / rect.width - 0.5) * 2;
    const normY = ((event.clientY - rect.top) / rect.height - 0.5) * 2;
    targetX = clamp(normX * -6, -6, 6);
    targetY = clamp(normY * -5, -5, 5);
    if (!rafId) {
      rafId = requestAnimationFrame(apply);
    }
  });

  containerEl.addEventListener('pointerleave', () => {
    targetX = 0;
    targetY = 0;
    if (!rafId) {
      rafId = requestAnimationFrame(apply);
    }
  });
}

function buildHotspotsLayer(mediaEl, hotspots) {
  const badge = document.createElement('span');
  badge.className = 'media-mode-badge';
  badge.textContent = 'Toca los puntos';

  const pinsLayer = document.createElement('div');
  pinsLayer.className = 'media-hotspots-layer';

  const card = document.createElement('div');
  card.className = 'media-hotspot-card';
  card.hidden = true;

  const cardHeader = document.createElement('div');
  cardHeader.className = 'media-hotspot-card__head';

  const cardTitle = document.createElement('strong');
  cardTitle.className = 'media-hotspot-card__title';

  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'media-hotspot-card__close';
  closeBtn.setAttribute('aria-label', 'Cerrar detalle');
  closeBtn.textContent = '×';

  cardHeader.append(cardTitle, closeBtn);

  const cardDetail = document.createElement('p');
  cardDetail.className = 'media-hotspot-card__detail';

  card.append(cardHeader, cardDetail);

  let activeIdx = -1;
  const pinButtons = [];

  function setActive(index) {
    if (index === activeIdx) {
      activeIdx = -1;
      card.hidden = true;
      pinButtons.forEach((b) => {
        b.classList.remove('is-active');
        b.setAttribute('aria-expanded', 'false');
      });
      return;
    }
    activeIdx = index;
    const point = hotspots[index];
    if (!point) return;

    pinButtons.forEach((b, i) => {
      const match = i === index;
      b.classList.toggle('is-active', match);
      b.setAttribute('aria-expanded', String(match));
    });

    cardTitle.textContent = point.label;
    cardDetail.textContent = point.detail;
    card.hidden = false;
  }

  closeBtn.addEventListener('click', (event) => {
    event.stopPropagation();
    setActive(activeIdx);
  });

  card.addEventListener('click', (event) => {
    event.stopPropagation();
  });

  hotspots.forEach((point, idx) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'media-hotspot';
    btn.style.left = `${clamp(point.x, 12, 88)}%`;
    btn.style.top = `${clamp(point.y, 16, 78)}%`;
    btn.setAttribute('aria-label', `${point.label}: ver detalle`);
    btn.setAttribute('aria-expanded', 'false');

    const pulse = document.createElement('span');
    pulse.className = 'media-hotspot__pulse';
    pulse.setAttribute('aria-hidden', 'true');

    const dot = document.createElement('span');
    dot.className = 'media-hotspot__dot';
    dot.textContent = String(idx + 1);

    btn.append(pulse, dot);
    btn.addEventListener('click', (event) => {
      event.stopPropagation();
      setActive(idx);
    });

    pinButtons.push(btn);
    pinsLayer.appendChild(btn);
  });

  mediaEl.append(badge, pinsLayer, card);
}

function buildCompareLayer(mediaEl, stageEl, image, onBothFailed, onHdLoaded) {
  const { compare } = image;
  mediaEl.style.setProperty('--split', '50%');

  // After (vibrant base layer)
  const afterLayer = document.createElement('div');
  afterLayer.className = 'compare-layer compare-layer--after';
  const afterPair = createProgressiveImagePair(image, {
    onBothFailed,
    onHdLoaded
  });
  afterLayer.append(afterPair.thumbImg, afterPair.hdImg);

  // Before (dimmed/desaturated clipped left layer)
  const beforeLayer = document.createElement('div');
  beforeLayer.className = 'compare-layer compare-layer--before';
  const beforePair = createProgressiveImagePair(image, {
    extraClass: 'is-before-filter'
  });
  beforeLayer.append(beforePair.thumbImg, beforePair.hdImg);

  stageEl.append(afterLayer, beforeLayer);

  // Top Before / After labels
  const beforeBadge = document.createElement('span');
  beforeBadge.className = 'compare-pill compare-pill--before';
  beforeBadge.textContent = compare.before_label || 'Antes';

  const afterBadge = document.createElement('span');
  afterBadge.className = 'compare-pill compare-pill--after';
  afterBadge.textContent = compare.after_label || 'Ahora';

  // Divider line + handle
  const divider = document.createElement('div');
  divider.className = 'compare-divider';
  divider.setAttribute('aria-hidden', 'true');

  const handle = document.createElement('span');
  handle.className = 'compare-handle';
  handle.innerHTML = MEDIA_ICONS.compareArrows;
  divider.appendChild(handle);

  // Dynamic compact note readout
  const readout = document.createElement('div');
  readout.className = 'compare-readout';

  const readoutTag = document.createElement('strong');
  readoutTag.className = 'compare-readout__tag';
  const readoutText = document.createElement('span');
  readoutText.className = 'compare-readout__text';
  readout.append(readoutTag, readoutText);

  function updateReadout(pct) {
    const showBefore = pct > 56;
    if (showBefore) {
      readoutTag.textContent = `${compare.before_label || 'Antes'}:`;
      readoutText.textContent = compare.before_note || '';
      readout.dataset.side = 'before';
    } else {
      readoutTag.textContent = `${compare.after_label || 'Ahora'}:`;
      readoutText.textContent = compare.after_note || '';
      readout.dataset.side = 'after';
    }
  }

  updateReadout(50);

  // Accessible range slider positioned cleanly along handle strip (preserves pan-y on card)
  const slider = document.createElement('input');
  slider.type = 'range';
  slider.className = 'compare-slider';
  slider.min = '12';
  slider.max = '88';
  slider.value = '50';
  slider.step = '1';
  slider.setAttribute(
    'aria-label',
    `Comparar ${compare.before_label || 'Antes'} y ${compare.after_label || 'Ahora'}`
  );

  slider.addEventListener('input', (event) => {
    event.stopPropagation();
    const val = Math.round(clamp(slider.value, 12, 88));
    mediaEl.style.setProperty('--split', `${val}%`);
    updateReadout(val);
  });

  // Prevent tapping/dragging slider from triggering card center-tap pause
  slider.addEventListener('click', (event) => event.stopPropagation());
  readout.addEventListener('click', (event) => event.stopPropagation());

  mediaEl.append(beforeBadge, afterBadge, divider, slider, readout);
}

/**
 * Builds the dedicated `.card-media` container for a feed item.
 * Returns null cleanly when the item has no valid image so the animated
 * category backdrop acts as fallback without leaving blank gaps.
 */
export function createCardMediaElement(item, { onOpenLightbox } = {}) {
  const image = item?.image;
  if (!image || !safeUrl(image.url)) return null;

  const interactionType = image.interaction_type || 'parallax';

  const mediaEl = document.createElement('figure');
  mediaEl.className = `card-media card-media--${interactionType}`;
  mediaEl.dataset.interaction = interactionType;

  const stageEl = document.createElement('div');
  stageEl.className = 'card-media__stage';

  const handleBothFailed = () => {
    mediaEl.hidden = true;
    const parentCard = mediaEl.closest('.swipe-card');
    if (parentCard) parentCard.classList.add('card--no-media');
  };

  const handleHdLoaded = () => {
    mediaEl.classList.add('is-loaded');
  };

  if (interactionType === 'compare' && image.compare) {
    buildCompareLayer(mediaEl, stageEl, image, handleBothFailed, handleHdLoaded);
  } else {
    const { thumbImg, hdImg } = createProgressiveImagePair(image, {
      onBothFailed: handleBothFailed,
      onHdLoaded: handleHdLoaded
    });
    stageEl.append(thumbImg, hdImg);
  }

  mediaEl.prepend(stageEl);

  // Subtle top/bottom gradient inside media for control legibility
  const mediaScrim = document.createElement('div');
  mediaScrim.className = 'card-media__scrim';
  mediaScrim.setAttribute('aria-hidden', 'true');
  mediaEl.appendChild(mediaScrim);

  // Desktop mouse parallax (disabled cleanly when paused or reduced motion)
  attachDesktopParallax(mediaEl, stageEl);

  // Hotspots interactive pins
  if (interactionType === 'hotspots' && Array.isArray(image.hotspots) && image.hotspots.length > 0) {
    buildHotspotsLayer(mediaEl, image.hotspots);
  }

  // Discreet "Ampliar" button in top-right corner
  const expandBtn = document.createElement('button');
  expandBtn.type = 'button';
  expandBtn.className = 'media-expand-btn';
  expandBtn.setAttribute('aria-label', 'Ampliar imagen y ver crédito');
  expandBtn.title = 'Ampliar';
  expandBtn.innerHTML = MEDIA_ICONS.expand;
  expandBtn.addEventListener('click', (event) => {
    event.stopPropagation();
    if (typeof onOpenLightbox === 'function') {
      onOpenLightbox(image, expandBtn);
    }
  });
  mediaEl.appendChild(expandBtn);

  // Discreet clickable legal credit (Wikimedia Commons)
  const creditWrap = document.createElement('figcaption');
  creditWrap.className = 'card-media__credit';

  const sourcePage = safeUrl(image.source_page);
  if (sourcePage) {
    const creditLink = document.createElement('a');
    creditLink.className = 'card-media__credit-link';
    creditLink.href = sourcePage;
    creditLink.target = '_blank';
    creditLink.rel = 'noopener noreferrer';
    creditLink.textContent = image.credit || 'Wikimedia Commons';
    creditLink.addEventListener('click', (event) => event.stopPropagation());
    creditWrap.appendChild(creditLink);
  } else {
    creditWrap.textContent = image.credit || 'Wikimedia Commons';
  }
  mediaEl.appendChild(creditWrap);

  return mediaEl;
}
