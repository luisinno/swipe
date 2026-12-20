/* ==========================================================================
   Swipe v3 — Interactive AI Media & Mini-Quiz / Hidden Fact Reveal Engine
   - Unique AI Illustrations (`/api/image/<id>` or `/assets/generated/<id>.jpg`)
   - Category-accent shimmer while loading, clean `onerror` fallback to backdrop
   - Parallax + atmospheric floating glow + tap/button zoom lightbox (`Esc`/`×`)
   - Touchable Hotspots + Before/After Compare Slider (`touch-action: pan-y`)
   - Interactive Mini-Quiz / Hidden Fact Pill (`--reveal-*`, `--quiz-ok/err*`)
   ========================================================================== */

import { clamp, prefersReducedMotion, safeImageUrl, safeUrl } from './utils.js';

const MEDIA_ICONS = {
  expand:
    '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" y1="3" x2="14" y2="10"/><line x1="3" y1="21" x2="10" y2="14"/></svg>',
  compareArrows:
    '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="8 7 3 12 8 17"/><polyline points="16 7 21 12 16 17"/></svg>',
  sparkle:
    '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9L12 3z"/></svg>',
  zoom:
    '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><line x1="21" y1="21" x2="16.65" y2="16.65"/><line x1="11" y1="8" x2="11" y2="14"/><line x1="8" y1="11" x2="14" y2="11"/></svg>'
};

/**
 * Shared full-screen lightbox modal ("Ampliar") with zoom toggle and `Esc` close.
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

    const toolbar = document.createElement('div');
    toolbar.className = 'media-lightbox__toolbar';

    const zoomBtn = document.createElement('button');
    zoomBtn.type = 'button';
    zoomBtn.className = 'media-lightbox__tool-btn';
    zoomBtn.setAttribute('aria-pressed', 'false');
    zoomBtn.setAttribute('aria-label', 'Alternar zoom de la imagen');
    zoomBtn.innerHTML = `${MEDIA_ICONS.zoom}<span>Zoom</span>`;

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'media-lightbox__close';
    closeBtn.setAttribute('aria-label', 'Cerrar imagen ampliada (Esc)');
    closeBtn.textContent = '×';

    toolbar.append(zoomBtn, closeBtn);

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
    dialog.append(toolbar, imgWrap, meta);
    modal.append(backdrop, dialog);
    document.body.appendChild(modal);
  }

  const closeBtn = modal.querySelector('.media-lightbox__close');
  const zoomBtn = modal.querySelector('.media-lightbox__tool-btn');
  const backdrop = modal.querySelector('.media-lightbox__backdrop');
  const imgWrap = modal.querySelector('.media-lightbox__img-wrap');
  const imgEl = modal.querySelector('.media-lightbox__img');
  const captionEl = modal.querySelector('.media-lightbox__caption');
  const creditRow = modal.querySelector('.media-lightbox__credit-row');

  let lastFocus = null;
  let isOpen = false;
  let isZoomed = false;

  function setZoom(next) {
    isZoomed = Boolean(next);
    imgWrap.classList.toggle('is-zoomed', isZoomed);
    zoomBtn?.setAttribute('aria-pressed', String(isZoomed));
  }

  function close() {
    if (!isOpen) return;
    isOpen = false;
    setZoom(false);
    modal.hidden = true;
    imgEl.removeAttribute('src');
    if (lastFocus && typeof lastFocus.focus === 'function') {
      try {
        lastFocus.focus();
      } catch {
        // Ignore detached focus target
      }
    }
    lastFocus = null;
    if (typeof onClose === 'function') onClose();
  }

  function open(image, triggerEl = null) {
    const validUrl = safeImageUrl(image?.url || '');
    if (!validUrl) return;

    lastFocus = triggerEl || document.activeElement;
    isOpen = true;
    setZoom(false);

    imgEl.src = validUrl;
    imgEl.alt = image.alt || 'Ilustración editorial de Swipe';
    captionEl.textContent = image.alt || '';

    creditRow.replaceChildren();
    const creditText = image.credit || 'Ilustración generada por IA · Swipe';
    const sourcePage = safeUrl(image.source_page);
    if (sourcePage) {
      const link = document.createElement('a');
      link.className = 'media-lightbox__credit-link';
      link.href = sourcePage;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.textContent = creditText;
      creditRow.appendChild(link);
    } else {
      const span = document.createElement('span');
      span.className = 'media-lightbox__credit-text';
      span.textContent = creditText;
      creditRow.appendChild(span);
    }

    modal.hidden = false;
    closeBtn.focus();
    if (typeof onOpen === 'function') onOpen();
  }

  zoomBtn?.addEventListener('click', () => setZoom(!isZoomed));
  imgEl.addEventListener('click', () => setZoom(!isZoomed));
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

function createProgressiveImage(image, { extraClass = '', onFailed, onLoaded } = {}) {
  const hdUrl = safeImageUrl(image.url);
  const thumbUrl = safeImageUrl(image.thumb_url);
  const hasDistinctThumb = Boolean(thumbUrl && thumbUrl !== hdUrl);

  const elements = [];
  let thumbOk = false;
  let thumbFailed = !hasDistinctThumb;
  let hdFailed = false;

  const checkFailure = () => {
    if (hdFailed && thumbFailed && typeof onFailed === 'function') {
      onFailed();
    }
  };

  let thumbImg = null;
  if (hasDistinctThumb) {
    thumbImg = document.createElement('img');
    thumbImg.className = `card-media__img card-media__thumb${extraClass ? ` ${extraClass}` : ''}`;
    thumbImg.alt = '';
    thumbImg.setAttribute('aria-hidden', 'true');
    thumbImg.decoding = 'async';
    thumbImg.loading = 'eager';
    thumbImg.src = thumbUrl;

    thumbImg.addEventListener('load', () => {
      thumbOk = true;
    });
    thumbImg.addEventListener('error', () => {
      thumbFailed = true;
      checkFailure();
    });
    elements.push(thumbImg);
  }

  const hdImg = document.createElement('img');
  hdImg.className = `card-media__img card-media__hd${extraClass ? ` ${extraClass}` : ''}`;
  hdImg.alt = image.alt || 'Ilustración editorial de Swipe';
  hdImg.loading = 'lazy';
  hdImg.decoding = 'async';
  hdImg.src = hdUrl;

  const markLoaded = () => {
    if (typeof onLoaded === 'function') onLoaded();
  };

  hdImg.addEventListener('load', markLoaded);
  hdImg.addEventListener('error', () => {
    hdFailed = true;
    if (thumbImg && thumbOk) {
      thumbImg.classList.add('is-sharp-fallback');
      hdImg.hidden = true;
      markLoaded();
    } else {
      checkFailure();
    }
  });

  if (hdImg.complete && hdImg.naturalWidth > 0) {
    queueMicrotask(markLoaded);
  }

  elements.push(hdImg);
  return elements;
}

function attachDesktopParallax(containerEl, stageEl, atmosphereEl) {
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
    if (atmosphereEl) {
      atmosphereEl.style.setProperty('--atmo-x', `${(-targetX * 1.4).toFixed(2)}px`);
      atmosphereEl.style.setProperty('--atmo-y', `${(-targetY * 1.4).toFixed(2)}px`);
    }
  };

  containerEl.addEventListener('pointermove', (event) => {
    if (event.pointerType !== 'mouse') return;
    const rect = containerEl.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const normX = ((event.clientX - rect.left) / rect.width - 0.5) * 2;
    const normY = ((event.clientY - rect.top) / rect.height - 0.5) * 2;
    targetX = clamp(normX * -7, -7, 7);
    targetY = clamp(normY * -5, -5, 5);
    if (!rafId) rafId = requestAnimationFrame(apply);
  });

  containerEl.addEventListener('pointerleave', () => {
    targetX = 0;
    targetY = 0;
    if (!rafId) rafId = requestAnimationFrame(apply);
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

function buildCompareLayer(mediaEl, stageEl, image, onFailed, onLoaded) {
  const { compare } = image;
  mediaEl.style.setProperty('--split', '50%');

  const afterLayer = document.createElement('div');
  afterLayer.className = 'compare-layer compare-layer--after';
  afterLayer.append(...createProgressiveImage(image, { onFailed, onLoaded }));

  const beforeLayer = document.createElement('div');
  beforeLayer.className = 'compare-layer compare-layer--before';
  beforeLayer.append(
    ...createProgressiveImage(image, { extraClass: 'is-before-filter' })
  );

  stageEl.append(afterLayer, beforeLayer);

  const beforeBadge = document.createElement('span');
  beforeBadge.className = 'compare-pill compare-pill--before';
  beforeBadge.textContent = compare.before_label || 'Antes';

  const afterBadge = document.createElement('span');
  afterBadge.className = 'compare-pill compare-pill--after';
  afterBadge.textContent = compare.after_label || 'Ahora';

  const divider = document.createElement('div');
  divider.className = 'compare-divider';
  divider.setAttribute('aria-hidden', 'true');

  const handle = document.createElement('span');
  handle.className = 'compare-handle';
  handle.innerHTML = MEDIA_ICONS.compareArrows;
  divider.appendChild(handle);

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

  slider.addEventListener('click', (event) => event.stopPropagation());
  readout.addEventListener('click', (event) => event.stopPropagation());

  mediaEl.append(beforeBadge, afterBadge, divider, slider, readout);
}

/**
 * Builds the dedicated `.card-media` container for a feed item.
 * On `onerror` or missing URL, hides cleanly so `.video-backdrop` serves as fallback.
 */
export function createCardMediaElement(item, { onOpenLightbox } = {}) {
  const image = item?.image;
  if (!image || !safeImageUrl(image.url)) return null;

  const interactionType = image.interaction_type || 'parallax';

  const mediaEl = document.createElement('figure');
  mediaEl.className = `card-media card-media--${interactionType}`;
  mediaEl.dataset.interaction = interactionType;

  const stageEl = document.createElement('div');
  stageEl.className = 'card-media__stage';

  const handleFailed = () => {
    mediaEl.hidden = true;
    const parentCard = mediaEl.closest('.swipe-card');
    if (parentCard) parentCard.classList.add('card--no-media');
  };

  const handleLoaded = () => {
    mediaEl.classList.add('is-loaded');
  };

  if (interactionType === 'compare' && image.compare) {
    buildCompareLayer(mediaEl, stageEl, image, handleFailed, handleLoaded);
  } else {
    stageEl.append(
      ...createProgressiveImage(image, {
        onFailed: handleFailed,
        onLoaded: handleLoaded
      })
    );
  }

  // Floating atmospheric depth layer (moves subtly in counter-parallax)
  const atmosphereEl = document.createElement('div');
  atmosphereEl.className = 'card-media__atmosphere';
  atmosphereEl.setAttribute('aria-hidden', 'true');

  mediaEl.prepend(stageEl);
  mediaEl.appendChild(atmosphereEl);

  const mediaScrim = document.createElement('div');
  mediaScrim.className = 'card-media__scrim';
  mediaScrim.setAttribute('aria-hidden', 'true');
  mediaEl.appendChild(mediaScrim);

  attachDesktopParallax(mediaEl, stageEl, atmosphereEl);

  if (
    interactionType === 'hotspots' &&
    Array.isArray(image.hotspots) &&
    image.hotspots.length > 0
  ) {
    buildHotspotsLayer(mediaEl, image.hotspots);
  }

  // Discreet "Ampliar" button in top-right corner
  const expandBtn = document.createElement('button');
  expandBtn.type = 'button';
  expandBtn.className = 'media-expand-btn';
  expandBtn.setAttribute('aria-label', 'Ampliar ilustración');
  expandBtn.title = 'Ampliar';
  expandBtn.innerHTML = MEDIA_ICONS.expand;
  expandBtn.addEventListener('click', (event) => {
    event.stopPropagation();
    if (typeof onOpenLightbox === 'function') {
      onOpenLightbox(image, expandBtn);
    }
  });
  mediaEl.appendChild(expandBtn);

  // Double-tap / double-click on parallax photo opens lightbox zoom cleanly
  if (interactionType === 'parallax') {
    mediaEl.addEventListener('dblclick', (event) => {
      event.stopPropagation();
      if (typeof onOpenLightbox === 'function') {
        onOpenLightbox(image, expandBtn);
      }
    });
  }

  // Discreet AI illustration credit
  const creditWrap = document.createElement('figcaption');
  creditWrap.className = 'card-media__credit';
  const creditLabel = image.credit || 'Ilustración generada por IA · Swipe';
  const sourcePage = safeUrl(image.source_page);

  if (sourcePage) {
    const creditLink = document.createElement('a');
    creditLink.className = 'card-media__credit-link';
    creditLink.href = sourcePage;
    creditLink.target = '_blank';
    creditLink.rel = 'noopener noreferrer';
    creditLink.textContent = creditLabel;
    creditLink.addEventListener('click', (event) => event.stopPropagation());
    creditWrap.appendChild(creditLink);
  } else {
    const creditBadge = document.createElement('span');
    creditBadge.className = 'card-media__credit-text';
    creditBadge.textContent = creditLabel;
    creditWrap.appendChild(creditBadge);
  }
  mediaEl.appendChild(creditWrap);

  return mediaEl;
}

/**
 * Builds the compact interactive Mini-Quiz (`quiz`) or Hidden Fact (`fact`) pill.
 * Uses design tokens `--reveal-*`, `--quiz-ok*`, `--quiz-err*` and stops click
 * propagation so answering never pauses or advances the card.
 */
export function createRevealPillElement(item) {
  const reveal = item?.reveal;
  if (!reveal || !reveal.answer) return null;

  const wrap = document.createElement('div');
  wrap.className = `card-reveal card-reveal--${reveal.type}`;
  wrap.dataset.revealType = reveal.type;
  wrap.addEventListener('click', (event) => event.stopPropagation());

  if (reveal.type === 'quiz' && Array.isArray(reveal.options) && reveal.options.length >= 2) {
    const header = document.createElement('div');
    header.className = 'card-reveal__quiz-head';

    const tag = document.createElement('span');
    tag.className = 'card-reveal__tag';
    tag.innerHTML = `${MEDIA_ICONS.sparkle}<span>Mini-quiz</span>`;

    const prompt = document.createElement('span');
    prompt.className = 'card-reveal__prompt';
    prompt.textContent = reveal.prompt;

    header.append(tag, prompt);

    const optionsRow = document.createElement('div');
    optionsRow.className = 'card-reveal__options';

    const answerBox = document.createElement('div');
    answerBox.className = 'card-reveal__answer';
    answerBox.hidden = true;

    const feedbackBadge = document.createElement('strong');
    feedbackBadge.className = 'card-reveal__feedback';

    const answerText = document.createElement('span');
    answerText.className = 'card-reveal__answer-text';
    answerText.textContent = reveal.answer;

    answerBox.append(feedbackBadge, answerText);

    const optButtons = [];
    let answered = false;

    reveal.options.slice(0, 2).forEach((optText, idx) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'reveal-opt-btn';
      btn.dataset.optionIndex = String(idx);
      const optLabel = document.createElement('span');
      optLabel.className = 'reveal-opt-btn__label';
      optLabel.textContent = optText;
      btn.appendChild(optLabel);

      btn.addEventListener('click', (event) => {
        event.stopPropagation();
        if (answered) return;
        answered = true;

        const isCorrect = idx === reveal.correct_index;
        wrap.classList.add('is-answered', isCorrect ? 'is-quiz-ok' : 'is-quiz-err');

        optButtons.forEach((b, i) => {
          b.disabled = true;
          if (i === reveal.correct_index) {
            b.classList.add('is-correct');
          } else if (i === idx && !isCorrect) {
            b.classList.add('is-wrong');
          }
        });

        feedbackBadge.textContent = isCorrect ? '¡Exacto! ' : 'Casi: ';
        answerBox.hidden = false;
      });

      optButtons.push(btn);
      optionsRow.appendChild(btn);
    });

    wrap.append(header, optionsRow, answerBox);
    return wrap;
  }

  // Hidden fact pill (`fact`)
  const toggleBtn = document.createElement('button');
  toggleBtn.type = 'button';
  toggleBtn.className = 'card-reveal__fact-btn';
  toggleBtn.setAttribute('aria-expanded', 'false');

  const tag = document.createElement('span');
  tag.className = 'card-reveal__tag';
  tag.innerHTML = `${MEDIA_ICONS.sparkle}<span>Dato oculto</span>`;

  const promptSpan = document.createElement('span');
  promptSpan.className = 'card-reveal__prompt';
  promptSpan.textContent = reveal.prompt || 'Toca para descubrir';

  const chevron = document.createElement('span');
  chevron.className = 'card-reveal__chevron';
  chevron.setAttribute('aria-hidden', 'true');
  chevron.textContent = '▾';

  toggleBtn.append(tag, promptSpan, chevron);

  const answerBox = document.createElement('div');
  answerBox.className = 'card-reveal__answer';
  answerBox.hidden = true;

  const answerText = document.createElement('span');
  answerText.className = 'card-reveal__answer-text';
  answerText.textContent = reveal.answer;
  answerBox.appendChild(answerText);

  toggleBtn.addEventListener('click', (event) => {
    event.stopPropagation();
    const nextOpen = answerBox.hidden;
    answerBox.hidden = !nextOpen;
    wrap.classList.toggle('is-open', nextOpen);
    toggleBtn.setAttribute('aria-expanded', String(nextOpen));
  });

  wrap.append(toggleBtn, answerBox);
  return wrap;
}
