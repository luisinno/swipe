/* ==========================================================================
   Swipe — Main Application Controller (v2: Block Infinite Scroll + Interactive Media)
   ========================================================================== */

import {
  CATEGORIES,
  CATEGORY_MAP,
  clamp,
  debounce,
  formatShortDate,
  normalizeText,
  safeUrl,
  stripTakeawayPrefix
} from './utils.js';
import {
  ALGORITHM_MODES,
  DISLIKE_DELTA,
  LIKE_DELTA,
  applyQuickMode,
  applyWeightDelta,
  createDefaultPreferences,
  formatWeightAdjustmentToast,
  getModeDisplayLabel,
  getTopCategory,
  rankFeed
} from './algorithm.js';
import { VoiceEngine } from './voice.js';
import { CardVideoPlayer } from './videoPlayer.js';
import { createCardMediaElement, createMediaLightbox } from './interactiveMedia.js';
import { getPlanCatalog, getUserPlanSummary } from './services/plans.js';
import { createAuthService } from './services/authService.js';
import { createStorageAdapter, loadPublicConfig } from './services/storageAdapter.js';

const ICONS = {
  heart:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"/></svg>',
  heartFilled:
    '<svg viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"/></svg>',
  thumbsDown:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10 15v4a3 3 0 0 0 3 3l4-9V2H5.72a2 2 0 0 0-2 1.7l-1.38 9a2 2 0 0 0 2 2.3zm7-13h2.67A2.31 2.31 0 0 1 22 4v7a2.31 2.31 0 0 1-2.33 2H17"/></svg>',
  bookmark:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"/></svg>',
  bookmarkFilled:
    '<svg viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"/></svg>',
  volumeOn:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/></svg>',
  volumeOff:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><line x1="23" y1="9" x2="17" y2="15"/><line x1="17" y1="9" x2="23" y2="15"/></svg>',
  share:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><line x1="8.59" y1="13.51" x2="15.42" y2="17.49"/><line x1="15.41" y1="6.51" x2="8.59" y2="10.49"/></svg>',
  external:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg>',
  spark:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9L12 3z"/></svg>',
  play:
    '<svg viewBox="0 0 24 24" width="28" height="28" fill="currentColor"><polygon points="7 4 20 12 7 20 7 4"/></svg>',
  pause:
    '<svg viewBox="0 0 24 24" width="28" height="28" fill="currentColor"><rect x="6" y="4" width="4" height="16" rx="1"/><rect x="14" y="4" width="4" height="16" rx="1"/></svg>',
  replay:
    '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="1 4 1 10 7 10"/><path d="M3.51 15a9 9 0 1 0 2.13-9.36L1 10"/></svg>',
  checkCircle:
    '<svg viewBox="0 0 24 24" width="32" height="32" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><polyline points="22 4 12 14.01 9 11.01"/></svg>'
};

const state = {
  currentView: 'feed',
  feedIndex: null,
  loadedItemsMap: new Map(),
  rawItems: [],
  rankedItems: [],
  sessionSeenIds: new Set(),
  nextBlockIdx: 0,
  isLoadingBlock: false,
  allBlocksLoaded: false,
  hasEndCard: false,
  blockedCount: 0,
  feedSource: '',
  feedUpdatedAt: '',
  preferences: createDefaultPreferences(),
  interactions: {},
  profile: null,
  activeCardIndex: 0,
  savedFilter: 'all',
  authTab: 'login',
  audioBarDismissed: false,
  deferredInstallPrompt: null,
  wasPausedBeforeLightbox: false
};

let authService = null;
let storage = null;
let voiceEngine = null;
let videoPlayer = null;
let mediaLightbox = null;
let cardObserver = null;
let toastTimer = null;

// Cached DOM references
const dom = {
  navButtons: () => document.querySelectorAll('[data-nav]'),
  views: () => document.querySelectorAll('.view-section'),
  savedBadges: () => document.querySelectorAll('[data-saved-badge]'),
  feedViewport: document.getElementById('feed-viewport'),
  audioUnlockBar: document.getElementById('audio-unlock-bar'),
  btnUnlockAudio: document.getElementById('btn-unlock-audio'),
  btnDismissAudioBar: document.getElementById('btn-dismiss-audio-bar'),
  btnPrevCard: document.getElementById('btn-prev-card'),
  btnNextCard: document.getElementById('btn-next-card'),
  stageCounter: document.getElementById('stage-counter'),
  shortcutPauseLabel: document.getElementById('shortcut-pause-label'),
  shortcutVoiceLabel: document.getElementById('shortcut-voice-label'),
  sidebarModeLabel: document.getElementById('sidebar-mode-label'),
  sidebarFeedMeta: document.getElementById('sidebar-feed-meta'),
  algoVisibleSummary: document.getElementById('algo-visible-summary'),
  algoTopTopicSummary: document.getElementById('algo-top-topic-summary'),
  algoActiveModePill: document.getElementById('algo-active-mode-pill'),
  algoModesGrid: document.getElementById('algo-modes-grid'),
  algoSlidersList: document.getElementById('algo-sliders-list'),
  formCustomTopic: document.getElementById('form-custom-topic'),
  inputCustomTopic: document.getElementById('input-custom-topic'),
  listCustomTopics: document.getElementById('list-custom-topics'),
  formBlockedWord: document.getElementById('form-blocked-word'),
  inputBlockedWord: document.getElementById('input-blocked-word'),
  listBlockedWords: document.getElementById('list-blocked-words'),
  btnResetAlgorithm: document.getElementById('btn-reset-algorithm'),
  btnAlgoGoFeed: document.getElementById('btn-algo-go-feed'),
  savedCountPill: document.getElementById('saved-count-pill'),
  savedCategoryFilters: document.getElementById('saved-category-filters'),
  savedList: document.getElementById('saved-list'),
  accountModeBadge: document.getElementById('account-mode-badge'),
  accountAuthCard: document.getElementById('account-auth-card'),
  plansGrid: document.getElementById('plans-grid'),
  btnInstallPwa: document.getElementById('btn-install-pwa'),
  toastRegion: document.getElementById('toast-region')
};

/* ==========================================================================
   Toast & Small UI Helpers
   ========================================================================== */

function showToast(message, durationMs = 2700) {
  if (!dom.toastRegion || !message) return;
  clearTimeout(toastTimer);
  dom.toastRegion.replaceChildren();

  const el = document.createElement('div');
  el.className = 'toast';
  el.textContent = message;
  dom.toastRegion.appendChild(el);

  toastTimer = setTimeout(() => {
    if (el.parentNode === dom.toastRegion) {
      el.remove();
    }
  }, durationMs);
}

function isTypingElement(el) {
  if (!el) return false;
  const tag = el.tagName;
  return (
    tag === 'INPUT' ||
    tag === 'TEXTAREA' ||
    tag === 'SELECT' ||
    el.isContentEditable
  );
}

function pulseButton(btn) {
  if (!btn) return;
  btn.classList.remove('is-popping');
  void btn.offsetWidth;
  btn.classList.add('is-popping');
}

function getSavedCount() {
  return Object.values(state.interactions).filter((entry) => entry?.saved).length;
}

function getTotalArchiveCount() {
  return Math.max(
    state.feedIndex?.total_items || 0,
    state.rawItems.length
  );
}

function getLatestDate() {
  return state.feedIndex?.latest_date || '';
}

function updateBadgesAndMeta() {
  const savedCount = getSavedCount();
  dom.savedBadges().forEach((badge) => {
    badge.textContent = String(savedCount);
    badge.hidden = savedCount === 0;
  });

  const modeLabel = getModeDisplayLabel(state.preferences.active_mode);
  if (dom.sidebarModeLabel) {
    dom.sidebarModeLabel.textContent = modeLabel;
  }
  if (dom.sidebarFeedMeta) {
    const visible = state.rankedItems.length;
    const totalArchive = getTotalArchiveCount();
    if (state.blockedCount > 0) {
      dom.sidebarFeedMeta.textContent = `${visible} visibles · ${totalArchive} en historial (${state.blockedCount} filtradas)`;
    } else {
      dom.sidebarFeedMeta.textContent = `${visible} cargadas · ${totalArchive} en historial`;
    }
  }
  if (dom.savedCountPill) {
    dom.savedCountPill.textContent =
      savedCount === 1 ? '1 guardada' : `${savedCount} guardadas`;
  }
}

function updateVoiceUI() {
  const supported = voiceEngine.isSupported();
  const enabled = voiceEngine.isEnabled();

  if (dom.audioUnlockBar) {
    dom.audioUnlockBar.hidden =
      !supported || enabled || state.audioBarDismissed || state.currentView !== 'feed';
  }

  if (dom.shortcutVoiceLabel) {
    dom.shortcutVoiceLabel.textContent = !supported
      ? 'Sin voz'
      : enabled
        ? 'Voz on'
        : 'Voz off';
  }

  document.querySelectorAll('[data-action="voice"]').forEach((btn) => {
    btn.classList.toggle('is-voice-on', enabled);
    btn.setAttribute('aria-pressed', String(enabled));
    btn.setAttribute(
      'aria-label',
      enabled ? 'Silenciar voz en off (M)' : 'Activar voz en off en español (M)'
    );
    btn.innerHTML = enabled ? ICONS.volumeOn : ICONS.volumeOff;
  });
}

function getTotalRenderedSlots() {
  return state.rankedItems.length + (state.hasEndCard ? 1 : 0);
}

function updateDesktopStageControls() {
  const articleTotal = state.rankedItems.length;
  const totalSlots = getTotalRenderedSlots();
  const onEndCard = state.hasEndCard && state.activeCardIndex >= articleTotal;

  if (dom.stageCounter) {
    if (articleTotal === 0) {
      dom.stageCounter.textContent = '0 / 0';
    } else if (onEndCard) {
      dom.stageCounter.textContent = `Fin · ${articleTotal}`;
    } else {
      const current = clamp(state.activeCardIndex + 1, 1, articleTotal);
      dom.stageCounter.textContent = `${current} / ${articleTotal}`;
    }
  }

  if (dom.btnPrevCard) {
    dom.btnPrevCard.disabled = totalSlots === 0 || state.activeCardIndex <= 0;
  }
  if (dom.btnNextCard) {
    dom.btnNextCard.disabled =
      totalSlots === 0 || state.activeCardIndex >= totalSlots - 1;
  }
}

/* ==========================================================================
   Navigation Across the 4 Views
   ========================================================================== */

function switchView(nextView) {
  if (!['feed', 'algorithm', 'saved', 'account'].includes(nextView)) return;
  const prevView = state.currentView;
  state.currentView = nextView;

  dom.views().forEach((section) => {
    const isMatch = section.dataset.view === nextView;
    section.hidden = !isMatch;
  });

  dom.navButtons().forEach((btn) => {
    const isMatch = btn.dataset.nav === nextView;
    btn.classList.toggle('is-active', isMatch);
    if (isMatch) {
      btn.setAttribute('aria-current', 'page');
    } else {
      btn.removeAttribute('aria-current');
    }
  });

  if (nextView !== 'feed') {
    videoPlayer.stop();
  } else if (prevView !== 'feed') {
    requestAnimationFrame(() => {
      playCardAtIndex(state.activeCardIndex);
    });
  }

  if (nextView === 'algorithm') {
    renderAlgorithmView();
  } else if (nextView === 'saved') {
    renderSavedView();
  } else if (nextView === 'account') {
    renderAccountView();
  }

  updateVoiceUI();
}

/* ==========================================================================
   Feed Rendering, Interactive Media Cards & End-of-History Card
   ========================================================================== */

function createRailAction({ action, label, iconHtml, href, pressed, extraClass }) {
  const wrap = document.createElement('div');
  wrap.className = 'rail-action';

  let control;
  if (href) {
    control = document.createElement('a');
    control.href = href;
    control.target = '_blank';
    control.rel = 'noopener noreferrer';
    control.className = `rail-btn${extraClass ? ` ${extraClass}` : ''}`;
    control.setAttribute('aria-label', `${label} (abre en pestaña nueva)`);
  } else {
    control = document.createElement('button');
    control.type = 'button';
    control.dataset.action = action;
    control.className = `rail-btn${extraClass ? ` ${extraClass}` : ''}`;
    control.setAttribute('aria-label', label);
    if (pressed !== undefined) {
      control.setAttribute('aria-pressed', String(Boolean(pressed)));
    }
  }

  control.innerHTML = iconHtml;

  const caption = document.createElement('span');
  caption.className = 'rail-label';
  caption.textContent = label;

  wrap.append(control, caption);
  return wrap;
}

function buildSwipeCard(item, index) {
  const interaction = state.interactions[item.id] || {};
  const validSourceUrl = safeUrl(item.source_url) || '#';
  const totalSegments = (item.summary_beats?.length || 1) + 1;

  const article = document.createElement('article');
  article.className = `swipe-card cat-${item.category}`;
  article.dataset.category = item.category;
  article.dataset.itemId = item.id;
  article.dataset.index = String(index);

  // 1. Animated Backdrop (Design System Tokens)
  const backdrop = document.createElement('div');
  backdrop.className = 'video-backdrop';
  backdrop.setAttribute('aria-hidden', 'true');
  const wave = document.createElement('div');
  wave.className = 'video-backdrop__wave';
  const particles = document.createElement('div');
  particles.className = 'video-backdrop__particles';
  backdrop.append(wave, particles);

  // 2. Scrims
  const scrimTop = document.createElement('div');
  scrimTop.className = 'card-scrim-top';
  scrimTop.setAttribute('aria-hidden', 'true');
  const scrimBottom = document.createElement('div');
  scrimBottom.className = 'card-scrim-bottom';
  scrimBottom.setAttribute('aria-hidden', 'true');

  // 3. Top Segmented Progress Bar (Reels / Stories style)
  const progressBar = document.createElement('div');
  progressBar.className = 'card-progress';
  progressBar.setAttribute('role', 'tablist');
  progressBar.setAttribute('aria-label', 'Progreso de la noticia');

  for (let s = 0; s < totalSegments; s += 1) {
    const segBtn = document.createElement('button');
    segBtn.type = 'button';
    segBtn.className = 'progress-segment';
    segBtn.dataset.step = String(s);
    segBtn.setAttribute(
      'aria-label',
      s === totalSegments - 1
        ? 'Ir a Quédate con esto'
        : `Ir al dato ${s + 1} de ${totalSegments - 1}`
    );

    const track = document.createElement('span');
    track.className = 'progress-segment__track';
    const fill = document.createElement('span');
    fill.className = 'progress-segment__fill';
    track.appendChild(fill);
    segBtn.appendChild(track);
    progressBar.appendChild(segBtn);
  }

  // Paused status badge + center tap feedback pulse
  const pausedBadge = document.createElement('div');
  pausedBadge.className = 'card-paused-badge';
  pausedBadge.textContent = 'En pausa';

  const tapFeedback = document.createElement('div');
  tapFeedback.className = 'card-tap-feedback';
  tapFeedback.setAttribute('aria-hidden', 'true');

  // 4. Editorial Content Layer
  const content = document.createElement('div');
  content.className = 'card-content';

  // Header: category pill + optional "Nuevo" badge + date + headline
  const header = document.createElement('header');
  header.className = 'card-header';

  const meta = document.createElement('div');
  meta.className = 'card-meta';

  const catPill = document.createElement('span');
  catPill.className = 'category-pill';
  catPill.textContent =
    item.category_label || CATEGORY_MAP[item.category]?.label || item.category;

  meta.appendChild(catPill);

  if (item.isNew) {
    const newBadge = document.createElement('span');
    newBadge.className = 'new-badge';
    newBadge.textContent = 'Nuevo';
    meta.appendChild(newBadge);
  }

  const dateEl = document.createElement('span');
  dateEl.className = 'card-date';
  dateEl.textContent = formatShortDate(item.published_at) || 'Verificada';
  meta.appendChild(dateEl);

  const headline = document.createElement('h2');
  headline.className = 'card-headline';
  headline.textContent = item.headline;

  header.append(meta, headline);

  // Interactive visual media slot (cleanly placed between headline and subtitles)
  const mediaEl = createCardMediaElement(item, {
    onOpenLightbox: (image, triggerBtn) => {
      mediaLightbox.open(image, triggerBtn);
    }
  });
  if (!mediaEl) {
    article.classList.add('card--no-media');
  }

  // Middle synchronized beat / takeaway stage
  const stageMiddle = document.createElement('div');
  stageMiddle.className = 'card-stage-middle';

  const beatToolbar = document.createElement('div');
  beatToolbar.className = 'card-beat-toolbar';

  const beatCounter = document.createElement('span');
  beatCounter.className = 'card-beat-counter';
  beatCounter.textContent = `Dato 1 de ${totalSegments - 1}`;

  const prevBeatBtn = document.createElement('button');
  prevBeatBtn.type = 'button';
  prevBeatBtn.className = 'beat-step-btn';
  prevBeatBtn.dataset.beatNav = 'prev';
  prevBeatBtn.setAttribute('aria-label', 'Dato anterior');
  prevBeatBtn.textContent = '‹';

  const nextBeatBtn = document.createElement('button');
  nextBeatBtn.type = 'button';
  nextBeatBtn.className = 'beat-step-btn';
  nextBeatBtn.dataset.beatNav = 'next';
  nextBeatBtn.setAttribute('aria-label', 'Siguiente dato');
  nextBeatBtn.textContent = '›';

  beatToolbar.append(beatCounter, prevBeatBtn, nextBeatBtn);

  const beatStage = document.createElement('div');
  beatStage.className = 'card-beat-stage';

  const beatText = document.createElement('p');
  beatText.className = 'card-beat-text';
  beatText.textContent = item.summary_beats[0] || '';
  beatStage.appendChild(beatText);

  const takeawayBox = document.createElement('div');
  takeawayBox.className = 'card-takeaway';
  takeawayBox.hidden = true;

  const takeawayEyebrow = document.createElement('span');
  takeawayEyebrow.className = 'card-takeaway__eyebrow';
  takeawayEyebrow.textContent = 'QUÉDATE CON ESTO';

  const takeawayBody = document.createElement('p');
  takeawayBody.className = 'card-takeaway__body';
  takeawayBody.textContent = stripTakeawayPrefix(item.takeaway);

  const replayBtn = document.createElement('button');
  replayBtn.type = 'button';
  replayBtn.className = 'card-replay-btn';
  replayBtn.dataset.action = 'replay';
  replayBtn.hidden = true;
  const replayIcon = document.createElement('span');
  replayIcon.innerHTML = ICONS.replay;
  replayIcon.setAttribute('aria-hidden', 'true');
  const replayLabel = document.createElement('span');
  replayLabel.textContent = 'Repetir';
  replayBtn.append(replayIcon, replayLabel);

  takeawayBox.append(takeawayEyebrow, takeawayBody, replayBtn);
  stageMiddle.append(beatToolbar, beatStage, takeawayBox);

  // Footer: transparent "Por qué te sale" + verified source link
  const footer = document.createElement('footer');
  footer.className = 'card-footer';

  const whyEl = document.createElement('p');
  whyEl.className = 'card-why';
  const whyIcon = document.createElement('span');
  whyIcon.innerHTML = ICONS.spark;
  whyIcon.setAttribute('aria-hidden', 'true');
  const whyText = document.createElement('span');
  whyText.className = 'card-why__text';
  whyText.textContent = item.whyShown || '';
  whyEl.append(whyIcon, whyText);

  const sourceRow = document.createElement('div');
  sourceRow.className = 'card-source-row';

  const sourceLink = document.createElement('a');
  sourceLink.className = 'source-chip';
  sourceLink.href = validSourceUrl;
  sourceLink.target = '_blank';
  sourceLink.rel = 'noopener noreferrer';

  const sourceLabel = document.createElement('span');
  sourceLabel.className = 'source-chip__label';
  sourceLabel.textContent = `Fuente: ${item.source_name}`;
  const sourceExtIcon = document.createElement('span');
  sourceExtIcon.innerHTML = ICONS.external;
  sourceExtIcon.setAttribute('aria-hidden', 'true');
  sourceLink.append(sourceLabel, sourceExtIcon);

  sourceRow.appendChild(sourceLink);

  if (index === 0 && (state.rankedItems.length > 1 || !state.allBlocksLoaded)) {
    const hint = document.createElement('span');
    hint.className = 'swipe-hint';
    hint.textContent = 'Desliza ↑';
    sourceRow.appendChild(hint);
  }

  footer.append(whyEl, sourceRow);

  if (mediaEl) {
    content.append(header, mediaEl, stageMiddle, footer);
  } else {
    content.append(header, stageMiddle, footer);
  }

  // 5. Right Action Rail
  const rail = document.createElement('div');
  rail.className = 'card-action-rail';
  rail.setAttribute('aria-label', 'Acciones de la noticia');

  const voiceOn = voiceEngine.isEnabled();
  rail.append(
    createRailAction({
      action: 'like',
      label: 'Me gusta',
      iconHtml: interaction.liked ? ICONS.heartFilled : ICONS.heart,
      pressed: Boolean(interaction.liked),
      extraClass: interaction.liked ? 'is-liked' : ''
    }),
    createRailAction({
      action: 'dislike',
      label: 'No interesa',
      iconHtml: ICONS.thumbsDown,
      pressed: Boolean(interaction.disliked),
      extraClass: interaction.disliked ? 'is-disliked' : ''
    }),
    createRailAction({
      action: 'save',
      label: 'Guardar',
      iconHtml: interaction.saved ? ICONS.bookmarkFilled : ICONS.bookmark,
      pressed: Boolean(interaction.saved),
      extraClass: interaction.saved ? 'is-saved' : ''
    }),
    createRailAction({
      action: 'voice',
      label: 'Voz',
      iconHtml: voiceOn ? ICONS.volumeOn : ICONS.volumeOff,
      pressed: voiceOn,
      extraClass: voiceOn ? 'is-voice-on' : ''
    }),
    createRailAction({
      action: 'share',
      label: 'Compartir',
      iconHtml: ICONS.share
    }),
    createRailAction({
      label: 'Fuente',
      iconHtml: ICONS.external,
      href: validSourceUrl
    })
  );

  article.append(
    backdrop,
    scrimTop,
    scrimBottom,
    progressBar,
    pausedBadge,
    tapFeedback,
    content,
    rail
  );

  return article;
}

function buildEndOfHistoryCard() {
  const article = document.createElement('article');
  article.className = 'swipe-card swipe-card--end';
  article.dataset.endCard = 'true';
  article.dataset.index = String(state.rankedItems.length);

  const backdrop = document.createElement('div');
  backdrop.className = 'video-backdrop';
  backdrop.setAttribute('aria-hidden', 'true');
  const wave = document.createElement('div');
  wave.className = 'video-backdrop__wave';
  backdrop.appendChild(wave);

  const inner = document.createElement('div');
  inner.className = 'end-card-inner';

  const icon = document.createElement('div');
  icon.className = 'end-card-icon';
  icon.setAttribute('aria-hidden', 'true');
  icon.innerHTML = ICONS.checkCircle;

  const badge = document.createElement('span');
  badge.className = 'status-pill status-pill--success';
  badge.textContent = 'Historial completo';

  const title = document.createElement('h2');
  title.className = 'end-card-title';
  title.textContent = 'Has llegado al final del historial';

  const stats = document.createElement('p');
  stats.className = 'end-card-stats';
  stats.id = 'end-card-stats-text';
  const seenCount = Math.max(state.sessionSeenIds.size, state.rankedItems.length);
  const totalArchive = getTotalArchiveCount();
  stats.textContent = `Has recorrido ${seenCount} de ${totalArchive} piezas disponibles en Swipe.`;

  const schedule = document.createElement('p');
  schedule.className = 'end-card-schedule';
  schedule.textContent =
    'Próxima actualización automática mañana a las 07:23 (hora de España).';

  const actions = document.createElement('div');
  actions.className = 'end-card-actions';

  const restartBtn = document.createElement('button');
  restartBtn.type = 'button';
  restartBtn.className = 'btn btn-primary';
  restartBtn.dataset.endAction = 'restart';
  restartBtn.textContent = 'Volver a empezar';

  const savedBtn = document.createElement('button');
  savedBtn.type = 'button';
  savedBtn.className = 'btn';
  savedBtn.dataset.endAction = 'saved';
  savedBtn.textContent = 'Ver guardados';

  actions.append(restartBtn, savedBtn);
  inner.append(icon, badge, title, stats, schedule, actions);
  article.append(backdrop, inner);

  return article;
}

function updateEndCardStats() {
  const statsEl = dom.feedViewport.querySelector('#end-card-stats-text');
  if (!statsEl) return;
  const seenCount = Math.min(
    Math.max(state.sessionSeenIds.size, 1),
    Math.max(state.rankedItems.length, 1)
  );
  const totalArchive = getTotalArchiveCount();
  statsEl.textContent = `Has recorrido ${seenCount} de ${totalArchive} piezas disponibles en Swipe.`;
}

function ensureEndCardMounted() {
  if (!state.allBlocksLoaded || state.rankedItems.length === 0) return;
  let existing = dom.feedViewport.querySelector('.swipe-card--end');
  if (existing) {
    existing.dataset.index = String(state.rankedItems.length);
    updateEndCardStats();
    state.hasEndCard = true;
    return;
  }

  const endCard = buildEndOfHistoryCard();
  dom.feedViewport.appendChild(endCard);
  state.hasEndCard = true;
  if (cardObserver) {
    cardObserver.observe(endCard);
  }
  updateDesktopStageControls();
}

let programmaticScrollUntil = 0;

function setupCardObserver() {
  if (cardObserver) {
    cardObserver.disconnect();
  }

  cardObserver = new IntersectionObserver(
    (entries) => {
      if (state.currentView !== 'feed') return;
      let bestEntry = null;
      entries.forEach((entry) => {
        if (entry.isIntersecting && entry.intersectionRatio >= 0.6) {
          if (!bestEntry || entry.intersectionRatio > bestEntry.intersectionRatio) {
            bestEntry = entry;
          }
        }
      });

      if (!bestEntry) return;
      const target = bestEntry.target;
      const observedIdx =
        target.dataset.endCard === 'true'
          ? state.rankedItems.length
          : Number(target.dataset.index);

      // Ignore transient intermediate cards during rapid ArrowDown/ArrowUp smooth scrolling
      if (Date.now() < programmaticScrollUntil && observedIdx !== state.activeCardIndex) {
        return;
      }

      // End-of-history card snapped into view
      if (target.dataset.endCard === 'true') {
        state.activeCardIndex = state.rankedItems.length;
        videoPlayer.stop();
        updateEndCardStats();
        updateDesktopStageControls();
        return;
      }

      const idx = observedIdx;
      if (!Number.isNaN(idx) && state.rankedItems[idx]) {
        const item = state.rankedItems[idx];
        state.activeCardIndex = idx;
        state.sessionSeenIds.add(item.id);
        updateDesktopStageControls();
        videoPlayer.playCard(target, item);

        // Lazy-load next block of 10 when within <= 3 cards of the end
        if (idx >= state.rankedItems.length - 3) {
          maybeLoadNextBlock();
        }
      }
    },
    {
      root: dom.feedViewport,
      threshold: [0.6, 0.85]
    }
  );

  dom.feedViewport.querySelectorAll('.swipe-card').forEach((card) => {
    cardObserver.observe(card);
  });
}

function playCardAtIndex(index) {
  if (state.currentView !== 'feed') return;
  const cards = dom.feedViewport.querySelectorAll('.swipe-card');
  if (!cards.length) {
    videoPlayer.stop();
    return;
  }
  const safeIndex = clamp(index, 0, cards.length - 1);
  state.activeCardIndex = safeIndex;
  const target = cards[safeIndex];
  updateDesktopStageControls();

  if (target.dataset.endCard === 'true') {
    videoPlayer.stop();
    updateEndCardStats();
    return;
  }

  const item = state.rankedItems[safeIndex];
  if (item) {
    state.sessionSeenIds.add(item.id);
    videoPlayer.playCard(target, item);
    if (safeIndex >= state.rankedItems.length - 3) {
      maybeLoadNextBlock();
    }
  }
}

function scrollToCardIndex(index, smooth = true) {
  const cards = dom.feedViewport.querySelectorAll('.swipe-card');
  if (!cards.length) return;
  const targetIdx = clamp(index, 0, cards.length - 1);
  state.activeCardIndex = targetIdx;
  if (smooth) {
    programmaticScrollUntil = Date.now() + 450;
  }
  updateDesktopStageControls();

  const target = cards[targetIdx];
  target.scrollIntoView({
    behavior: smooth ? 'smooth' : 'auto',
    block: 'start'
  });

  if (target.dataset.endCard === 'true') {
    videoPlayer.stop();
    updateEndCardStats();
    return;
  }

  if (targetIdx >= state.rankedItems.length - 3) {
    maybeLoadNextBlock();
  }

  if (state.rankedItems[targetIdx]) {
    state.sessionSeenIds.add(state.rankedItems[targetIdx].id);
    videoPlayer.playCard(target, state.rankedItems[targetIdx]);
  }
}

/* ==========================================================================
   Block-by-Block Lazy Loader (10 en 10, Zero Repeats, Preserves Scroll)
   ========================================================================== */

function registerLoadedItems(items) {
  let added = 0;
  items.forEach((item) => {
    if (item?.id && !state.loadedItemsMap.has(item.id)) {
      state.loadedItemsMap.set(item.id, item);
      added += 1;
    }
  });
  state.rawItems = Array.from(state.loadedItemsMap.values());
  return added;
}

async function maybeLoadNextBlock() {
  if (state.isLoadingBlock || state.allBlocksLoaded) return false;
  const totalBlocks = state.feedIndex?.blocks?.length || 0;
  if (state.nextBlockIdx >= totalBlocks) {
    state.allBlocksLoaded = true;
    ensureEndCardMounted();
    updateBadgesAndMeta();
    updateDesktopStageControls();
    return false;
  }

  state.isLoadingBlock = true;
  let appendedCount = 0;

  try {
    while (state.nextBlockIdx < totalBlocks) {
      const idxToFetch = state.nextBlockIdx;
      state.nextBlockIdx += 1;

      const blockItems = await storage.loadBlockByIndex(idxToFetch);
      registerLoadedItems(blockItems);

      // Build exclusion set of everything already rendered or seen this session
      const alreadyShownOrSeen = new Set(state.sessionSeenIds);
      state.rankedItems.forEach((entry) => alreadyShownOrSeen.add(entry.id));

      const { rankedItems: nextRanked, blockedCount } = rankFeed(
        blockItems,
        state.preferences,
        state.interactions,
        {
          latestDate: getLatestDate(),
          excludeIds: alreadyShownOrSeen
        }
      );

      state.blockedCount += blockedCount;

      if (nextRanked.length > 0) {
        const startIdx = state.rankedItems.length;
        const fragment = document.createDocumentFragment();
        const newCardEls = [];

        nextRanked.forEach((item, offset) => {
          const cardIdx = startIdx + offset;
          state.rankedItems.push(item);
          const cardEl = buildSwipeCard(item, cardIdx);
          newCardEls.push(cardEl);
          fragment.appendChild(cardEl);
        });

        // Insert before end card if one existed, without disturbing scroll position
        const existingEnd = dom.feedViewport.querySelector('.swipe-card--end');
        if (existingEnd) {
          dom.feedViewport.insertBefore(fragment, existingEnd);
          existingEnd.dataset.index = String(state.rankedItems.length);
        } else {
          dom.feedViewport.appendChild(fragment);
        }

        if (cardObserver) {
          newCardEls.forEach((el) => cardObserver.observe(el));
        }

        appendedCount += nextRanked.length;
        // Loaded a fresh batch of cards cleanly; stop until user nears the new end
        break;
      }
    }

    if (state.nextBlockIdx >= totalBlocks) {
      state.allBlocksLoaded = true;
      ensureEndCardMounted();
    }

    updateDesktopStageControls();
    updateBadgesAndMeta();
    updateAlgorithmSummary();
  } finally {
    state.isLoadingBlock = false;
  }

  return appendedCount > 0;
}

async function ensureAllBlocksLoaded() {
  const totalBlocks = state.feedIndex?.blocks?.length || 0;
  while (state.nextBlockIdx < totalBlocks) {
    const idx = state.nextBlockIdx;
    state.nextBlockIdx += 1;
    const items = await storage.loadBlockByIndex(idx);
    registerLoadedItems(items);
  }
  state.allBlocksLoaded = true;
}

function renderFeed({ preserveItemId = null, resetToTop = false } = {}) {
  const { rankedItems, blockedCount } = rankFeed(
    state.rawItems,
    state.preferences,
    state.interactions,
    { latestDate: getLatestDate() }
  );
  state.rankedItems = rankedItems;
  state.blockedCount = blockedCount;
  state.hasEndCard = false;

  videoPlayer.stop();
  dom.feedViewport.replaceChildren();

  if (rankedItems.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'feed-empty-card';

    const title = document.createElement('h2');
    title.textContent =
      state.blockedCount > 0
        ? 'Tus palabras bloqueadas ocultaron las noticias cargadas'
        : 'No hay noticias disponibles ahora mismo';

    const desc = document.createElement('p');
    desc.textContent =
      state.blockedCount > 0
        ? 'Quita alguna palabra bloqueada o restablece tu algoritmo para volver a ver el feed completo.'
        : 'Comprueba tu conexión o recarga la app para sincronizar las noticias del día.';

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn btn-primary';
    btn.textContent = state.blockedCount > 0 ? 'Ajustar mi algoritmo' : 'Reintentar';
    btn.addEventListener('click', () => {
      if (state.blockedCount > 0) {
        switchView('algorithm');
      } else {
        window.location.reload();
      }
    });

    empty.append(title, desc, btn);
    dom.feedViewport.appendChild(empty);
    state.activeCardIndex = 0;
    updateDesktopStageControls();
    updateBadgesAndMeta();
    return;
  }

  const fragment = document.createDocumentFragment();
  rankedItems.forEach((item, idx) => {
    fragment.appendChild(buildSwipeCard(item, idx));
  });

  if (state.allBlocksLoaded) {
    fragment.appendChild(buildEndOfHistoryCard());
    state.hasEndCard = true;
  }

  dom.feedViewport.appendChild(fragment);
  setupCardObserver();

  let targetIdx = 0;
  if (!resetToTop && preserveItemId) {
    const found = rankedItems.findIndex((item) => item.id === preserveItemId);
    if (found !== -1) targetIdx = found;
  }

  state.activeCardIndex = targetIdx;
  updateDesktopStageControls();
  updateBadgesAndMeta();
  updateVoiceUI();

  if (state.currentView === 'feed') {
    scrollToCardIndex(targetIdx, false);
  } else {
    dom.feedViewport.scrollTop = 0;
  }
}

/* ==========================================================================
   Card Interactions (Tap to Pause, Like, Dislike, Save, Share, Voice, End Card)
   ========================================================================== */

function triggerTapFeedback(cardEl, paused) {
  const feedback = cardEl?.querySelector('.card-tap-feedback');
  if (!feedback) return;
  feedback.innerHTML = paused ? ICONS.pause : ICONS.play;
  feedback.classList.remove('is-pulsing');
  void feedback.offsetWidth;
  feedback.classList.add('is-pulsing');
}

function updateCardWhyLines() {
  const { rankedItems } = rankFeed(
    state.rawItems,
    state.preferences,
    state.interactions,
    { latestDate: getLatestDate() }
  );
  const byId = new Map(rankedItems.map((i) => [i.id, i.whyShown]));
  dom.feedViewport.querySelectorAll('.swipe-card:not(.swipe-card--end)').forEach((card) => {
    const why = byId.get(card.dataset.itemId);
    const el = card.querySelector('.card-why__text');
    if (why && el) {
      el.textContent = why;
    }
  });
}

async function handleLike(cardEl, item, btn) {
  const prev = state.interactions[item.id] || { liked: false, disliked: false, saved: false };
  const nextLiked = !prev.liked;
  const nextEntry = {
    liked: nextLiked,
    disliked: false,
    saved: Boolean(prev.saved),
    updated_at: new Date().toISOString()
  };

  state.interactions[item.id] = nextEntry;

  btn.classList.toggle('is-liked', nextLiked);
  btn.setAttribute('aria-pressed', String(nextLiked));
  btn.innerHTML = nextLiked ? ICONS.heartFilled : ICONS.heart;
  pulseButton(btn);

  const dislikeBtn = cardEl.querySelector('[data-action="dislike"]');
  if (dislikeBtn) {
    dislikeBtn.classList.remove('is-disliked');
    dislikeBtn.setAttribute('aria-pressed', 'false');
  }

  if (nextLiked) {
    const result = applyWeightDelta(state.preferences, item.category, LIKE_DELTA);
    state.preferences = result.nextPreferences;
    showToast(
      formatWeightAdjustmentToast(
        result.categoryLabel,
        LIKE_DELTA,
        result.appliedDelta,
        result.newWeight
      )
    );
    await storage.savePreferences(state.preferences);
  } else {
    showToast('Me gusta quitado');
  }

  await storage.saveInteraction(item.id, nextEntry, state.interactions);
  updateCardWhyLines();
  updateBadgesAndMeta();
}

async function handleDislike(cardEl, item, btn) {
  const prev = state.interactions[item.id] || { liked: false, disliked: false, saved: false };
  const nextEntry = {
    liked: false,
    disliked: true,
    saved: Boolean(prev.saved),
    updated_at: new Date().toISOString()
  };

  state.interactions[item.id] = nextEntry;
  btn.classList.add('is-disliked');
  btn.setAttribute('aria-pressed', 'true');
  pulseButton(btn);

  const result = applyWeightDelta(state.preferences, item.category, DISLIKE_DELTA);
  state.preferences = result.nextPreferences;

  showToast(
    formatWeightAdjustmentToast(
      result.categoryLabel,
      DISLIKE_DELTA,
      result.appliedDelta,
      result.newWeight
    )
  );

  const currentIdx = state.rankedItems.findIndex((entry) => entry.id === item.id);
  const nextItem =
    currentIdx >= 0 && currentIdx + 1 < state.rankedItems.length
      ? state.rankedItems[currentIdx + 1]
      : null;

  await storage.savePreferences(state.preferences);
  await storage.saveInteraction(item.id, nextEntry, state.interactions);

  renderFeed({ preserveItemId: nextItem ? nextItem.id : null, resetToTop: !nextItem });
}

async function handleSave(item, btn) {
  const prev = state.interactions[item.id] || { liked: false, disliked: false, saved: false };
  const nextSaved = !prev.saved;
  const nextEntry = {
    liked: Boolean(prev.liked),
    disliked: Boolean(prev.disliked),
    saved: nextSaved,
    updated_at: new Date().toISOString()
  };

  state.interactions[item.id] = nextEntry;
  storage.saveItemSnapshot(item, nextSaved);

  if (btn) {
    btn.classList.toggle('is-saved', nextSaved);
    btn.setAttribute('aria-pressed', String(nextSaved));
    btn.innerHTML = nextSaved ? ICONS.bookmarkFilled : ICONS.bookmark;
    pulseButton(btn);
  }

  showToast(nextSaved ? 'Guardado en tu lista' : 'Quitado de guardados');
  await storage.saveInteraction(item.id, nextEntry, state.interactions);
  updateBadgesAndMeta();
}

async function handleShare(item) {
  const url = safeUrl(item.source_url) || window.location.href;
  const shareText = `${item.headline} — ${stripTakeawayPrefix(item.takeaway)}`;

  if (typeof navigator.share === 'function') {
    try {
      await navigator.share({
        title: `Swipe · ${item.headline}`,
        text: shareText,
        url
      });
      return;
    } catch (err) {
      if (err && err.name === 'AbortError') return;
    }
  }

  if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
    try {
      await navigator.clipboard.writeText(`${item.headline}\n${url}`);
      showToast('Enlace copiado al portapapeles');
      return;
    } catch {
      // Fall through
    }
  }

  showToast(`Fuente: ${item.source_name}`);
}

function handleVoiceToggle(fromUnlockBanner = false) {
  if (!voiceEngine.isSupported()) {
    showToast('Tu navegador no soporta voz en off automática');
    return;
  }

  let enabled;
  if (fromUnlockBanner) {
    enabled = voiceEngine.unlockAndEnable();
  } else {
    enabled = voiceEngine.toggle();
  }

  if (enabled) {
    state.audioBarDismissed = true;
    showToast(`Voz activada (${voiceEngine.getVoiceName()})`);
  } else {
    showToast('Voz en off silenciada');
  }

  updateVoiceUI();
  videoPlayer.handleVoiceToggle(enabled);
}

function restartFromBeginning() {
  state.sessionSeenIds.clear();
  renderFeed({ resetToTop: true });
  showToast('Feed reiniciado desde el principio');
}

function bindFeedInteractions() {
  // Also trigger lazy block loading on scroll proximity (smooth wheel / swipe safeguard)
  const handleScrollNearEnd = debounce(() => {
    if (state.currentView !== 'feed' || state.allBlocksLoaded || state.isLoadingBlock) return;
    const vp = dom.feedViewport;
    if (!vp || vp.clientHeight <= 0) return;
    const approxIndex = Math.round(vp.scrollTop / vp.clientHeight);
    if (approxIndex >= state.rankedItems.length - 3) {
      maybeLoadNextBlock();
    }
  }, 120);

  dom.feedViewport.addEventListener('scroll', handleScrollNearEnd, { passive: true });

  dom.feedViewport.addEventListener('click', (event) => {
    // End-of-history card buttons
    const endActionBtn = event.target.closest('[data-end-action]');
    if (endActionBtn) {
      event.stopPropagation();
      const action = endActionBtn.dataset.endAction;
      if (action === 'restart') {
        restartFromBeginning();
      } else if (action === 'saved') {
        switchView('saved');
      }
      return;
    }

    const cardEl = event.target.closest('.swipe-card');
    if (!cardEl || cardEl.dataset.endCard === 'true') return;
    const itemId = cardEl.dataset.itemId;
    const item = state.rankedItems.find((entry) => entry.id === itemId);
    if (!item) return;

    // 1. Progress segment tap -> jump to beat
    const segBtn = event.target.closest('.progress-segment');
    if (segBtn) {
      event.stopPropagation();
      const step = Number(segBtn.dataset.step);
      if (!Number.isNaN(step)) {
        if (videoPlayer.activeCard !== cardEl) {
          videoPlayer.playCard(cardEl, item);
        }
        videoPlayer.goToStep(step);
      }
      return;
    }

    // 2. Prev / Next beat arrows
    const beatNavBtn = event.target.closest('[data-beat-nav]');
    if (beatNavBtn) {
      event.stopPropagation();
      if (videoPlayer.activeCard !== cardEl) {
        videoPlayer.playCard(cardEl, item);
      }
      if (beatNavBtn.dataset.beatNav === 'prev') {
        videoPlayer.prevStep();
      } else {
        videoPlayer.nextStep();
      }
      return;
    }

    // 3. Action buttons (like, dislike, save, voice, share, replay)
    const actionBtn = event.target.closest('[data-action]');
    if (actionBtn) {
      event.stopPropagation();
      const action = actionBtn.dataset.action;
      if (action === 'like') handleLike(cardEl, item, actionBtn);
      else if (action === 'dislike') handleDislike(cardEl, item, actionBtn);
      else if (action === 'save') handleSave(item, actionBtn);
      else if (action === 'voice') handleVoiceToggle(false);
      else if (action === 'share') handleShare(item);
      else if (action === 'replay') videoPlayer.goToStep(0);
      return;
    }

    // 4. Ignore clicks inside interactive media controls or external links
    if (
      event.target.closest('a') ||
      event.target.closest('.media-hotspot') ||
      event.target.closest('.media-hotspot-card') ||
      event.target.closest('.media-expand-btn') ||
      event.target.closest('.compare-slider') ||
      event.target.closest('.compare-readout')
    ) {
      return;
    }

    // 5. Center tap anywhere else on card -> pause / resume
    if (videoPlayer.activeCard !== cardEl) {
      videoPlayer.playCard(cardEl, item);
      return;
    }
    const paused = videoPlayer.togglePause();
    triggerTapFeedback(cardEl, paused);
  });
}

/* ==========================================================================
   View 2: "Mi algoritmo" (Modes, 6 Sliders, Custom Topics, Blocked Words)
   ========================================================================== */

const savePreferencesDebounced = debounce(async () => {
  await storage.savePreferences(state.preferences);
}, 220);

function updateAlgorithmSummary() {
  const visible = state.rankedItems.length;
  const totalArchive = getTotalArchiveCount();
  const top = getTopCategory(state.preferences.weights);

  if (dom.algoVisibleSummary) {
    const blockedText =
      state.blockedCount > 0 ? ` · ${state.blockedCount} bloqueadas` : '';
    dom.algoVisibleSummary.textContent = `${visible} cargadas (${totalArchive} en historial)${blockedText}`;
  }
  if (dom.algoTopTopicSummary) {
    dom.algoTopTopicSummary.textContent = `Tema principal: ${top.category.label} (${top.weight} %)`;
  }
  if (dom.algoActiveModePill) {
    dom.algoActiveModePill.textContent = getModeDisplayLabel(state.preferences.active_mode);
  }
}

function renderTagChips(container, items, { blocked = false, onRemove }) {
  container.replaceChildren();
  if (!items.length) {
    const empty = document.createElement('span');
    empty.className = 'tag-chips__empty';
    empty.textContent = blocked
      ? 'No hay palabras bloqueadas todavía.'
      : 'Sin temas personalizados todavía.';
    container.appendChild(empty);
    return;
  }

  items.forEach((word) => {
    const chip = document.createElement('span');
    chip.className = `tag-chip${blocked ? ' tag-chip--blocked' : ''}`;

    const label = document.createElement('span');
    label.textContent = word;

    const removeBtn = document.createElement('button');
    removeBtn.type = 'button';
    removeBtn.className = 'tag-chip__remove';
    removeBtn.setAttribute('aria-label', `Quitar ${word}`);
    removeBtn.textContent = '×';
    removeBtn.addEventListener('click', () => onRemove(word));

    chip.append(label, removeBtn);
    container.appendChild(chip);
  });
}

function renderAlgorithmView() {
  // 1. 4 Quick Modes
  dom.algoModesGrid.replaceChildren();
  ALGORITHM_MODES.forEach((mode) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `mode-btn${state.preferences.active_mode === mode.id ? ' is-active' : ''}`;
    btn.setAttribute('aria-pressed', String(state.preferences.active_mode === mode.id));

    const name = document.createElement('span');
    name.className = 'mode-btn__name';
    name.textContent = mode.name;

    const desc = document.createElement('span');
    desc.className = 'mode-btn__desc';
    desc.textContent = mode.shortDesc;

    btn.append(name, desc);
    btn.addEventListener('click', async () => {
      state.preferences = applyQuickMode(state.preferences, mode.id);
      await storage.savePreferences(state.preferences);
      renderFeed({ resetToTop: true });
      renderAlgorithmView();
      showToast(`${mode.name} activado · Feed reordenado`);
    });

    dom.algoModesGrid.appendChild(btn);
  });

  // 2. 6 Sliders (0-100)
  dom.algoSlidersList.replaceChildren();
  CATEGORIES.forEach((cat) => {
    const val = Math.round(clamp(state.preferences.weights?.[cat.slug] ?? cat.defaultWeight, 0, 100));

    const row = document.createElement('div');
    row.className = `slider-row cat-${cat.slug}`;
    row.dataset.category = cat.slug;

    const top = document.createElement('div');
    top.className = 'slider-row__top';

    const label = document.createElement('label');
    label.className = 'slider-row__label';
    label.htmlFor = `slider-${cat.slug}`;

    const dot = document.createElement('span');
    dot.className = 'slider-dot';
    dot.setAttribute('aria-hidden', 'true');

    const labelText = document.createElement('span');
    labelText.textContent = cat.label;
    label.append(dot, labelText);

    const valSpan = document.createElement('span');
    valSpan.className = 'slider-row__value';
    valSpan.textContent = `${val} %`;

    top.append(label, valSpan);

    const input = document.createElement('input');
    input.type = 'range';
    input.id = `slider-${cat.slug}`;
    input.className = 'algo-range';
    input.min = '0';
    input.max = '100';
    input.step = '1';
    input.value = String(val);

    input.addEventListener('input', () => {
      const nextVal = Math.round(clamp(input.value, 0, 100));
      valSpan.textContent = `${nextVal} %`;
      state.preferences = {
        ...state.preferences,
        active_mode: 'personalizado',
        weights: {
          ...state.preferences.weights,
          [cat.slug]: nextVal
        }
      };

      dom.algoModesGrid.querySelectorAll('.mode-btn').forEach((b) => {
        b.classList.remove('is-active');
        b.setAttribute('aria-pressed', 'false');
      });

      renderFeed({ resetToTop: true });
      updateAlgorithmSummary();
      savePreferencesDebounced();
    });

    row.append(top, input);
    dom.algoSlidersList.appendChild(row);
  });

  // 3. Custom Topics
  renderTagChips(dom.listCustomTopics, state.preferences.custom_topics, {
    blocked: false,
    onRemove: async (word) => {
      state.preferences = {
        ...state.preferences,
        custom_topics: state.preferences.custom_topics.filter((t) => t !== word)
      };
      await storage.savePreferences(state.preferences);
      renderFeed({ resetToTop: true });
      renderAlgorithmView();
      showToast(`Tema «${word}» eliminado`);
    }
  });

  // 4. Blocked Words
  renderTagChips(dom.listBlockedWords, state.preferences.blocked_words, {
    blocked: true,
    onRemove: async (word) => {
      state.preferences = {
        ...state.preferences,
        blocked_words: state.preferences.blocked_words.filter((w) => w !== word)
      };
      await storage.savePreferences(state.preferences);
      renderFeed({ resetToTop: true });
      renderAlgorithmView();
      showToast(`Bloqueo «${word}» eliminado`);
    }
  });

  updateAlgorithmSummary();
}

function bindAlgorithmForms() {
  dom.formCustomTopic.addEventListener('submit', async (event) => {
    event.preventDefault();
    const raw = dom.inputCustomTopic.value.trim();
    if (!raw) return;

    const norm = normalizeText(raw);
    const exists = state.preferences.custom_topics.some(
      (t) => normalizeText(t) === norm
    );
    if (exists) {
      dom.inputCustomTopic.value = '';
      showToast(`Ya sigues «${raw}»`);
      return;
    }

    state.preferences = {
      ...state.preferences,
      custom_topics: [...state.preferences.custom_topics, raw]
    };
    dom.inputCustomTopic.value = '';
    await storage.savePreferences(state.preferences);
    renderFeed({ resetToTop: true });
    renderAlgorithmView();
    showToast(`Tema añadido: «${raw}»`);
  });

  dom.formBlockedWord.addEventListener('submit', async (event) => {
    event.preventDefault();
    const raw = dom.inputBlockedWord.value.trim();
    if (!raw) return;

    const norm = normalizeText(raw);
    const exists = state.preferences.blocked_words.some(
      (w) => normalizeText(w) === norm
    );
    if (exists) {
      dom.inputBlockedWord.value = '';
      showToast(`«${raw}» ya estaba bloqueada`);
      return;
    }

    state.preferences = {
      ...state.preferences,
      blocked_words: [...state.preferences.blocked_words, raw]
    };
    dom.inputBlockedWord.value = '';
    await storage.savePreferences(state.preferences);
    renderFeed({ resetToTop: true });
    renderAlgorithmView();
    showToast(`Palabra bloqueada: «${raw}»`);
  });

  dom.btnResetAlgorithm.addEventListener('click', async () => {
    state.preferences = createDefaultPreferences();
    await storage.savePreferences(state.preferences);
    renderFeed({ resetToTop: true });
    renderAlgorithmView();
    showToast('Algoritmo restablecido a valores equilibrados');
  });

  dom.btnAlgoGoFeed.addEventListener('click', () => {
    switchView('feed');
  });
}

/* ==========================================================================
   View 3: "Guardados" (Category Filters, Source Link, Play in Feed, Remove)
   ========================================================================== */

function getAllSavedItems() {
  const snapshots = storage.loadSavedSnapshots();
  const merged = new Map();

  Object.entries(snapshots).forEach(([id, item]) => {
    if (state.interactions[id]?.saved) {
      merged.set(id, item);
    }
  });

  state.rawItems.forEach((item) => {
    if (state.interactions[item.id]?.saved) {
      merged.set(item.id, item);
    }
  });

  return Array.from(merged.values());
}

function renderSavedView() {
  const allSaved = getAllSavedItems();
  updateBadgesAndMeta();

  dom.savedCategoryFilters.replaceChildren();
  const filters = [{ slug: 'all', label: `Todas (${allSaved.length})` }];
  CATEGORIES.forEach((cat) => {
    const count = allSaved.filter((i) => i.category === cat.slug).length;
    filters.push({
      slug: cat.slug,
      label: count > 0 ? `${cat.label} (${count})` : cat.label
    });
  });

  filters.forEach((f) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `filter-chip${state.savedFilter === f.slug ? ' is-active' : ''}`;
    btn.setAttribute('role', 'tab');
    btn.setAttribute('aria-selected', String(state.savedFilter === f.slug));
    btn.textContent = f.label;
    btn.addEventListener('click', () => {
      state.savedFilter = f.slug;
      renderSavedView();
    });
    dom.savedCategoryFilters.appendChild(btn);
  });

  const filtered =
    state.savedFilter === 'all'
      ? allSaved
      : allSaved.filter((item) => item.category === state.savedFilter);

  dom.savedList.replaceChildren();

  if (!filtered.length) {
    const empty = document.createElement('div');
    empty.className = 'empty-state';

    const title = document.createElement('h2');
    title.textContent =
      allSaved.length === 0
        ? 'Aún no tienes noticias guardadas'
        : 'No hay guardados en esta categoría';

    const desc = document.createElement('p');
    desc.textContent =
      allSaved.length === 0
        ? 'Pulsa el botón Guardar en cualquier tarjeta del feed para consultar sus claves cuando quieras.'
        : 'Prueba con otro filtro o guarda nuevas piezas desde Para ti.';

    const cta = document.createElement('button');
    cta.type = 'button';
    cta.className = 'btn btn-primary btn-sm';
    cta.textContent = allSaved.length === 0 ? 'Explorar Para ti' : 'Ver todas las guardadas';
    cta.addEventListener('click', () => {
      if (allSaved.length === 0) {
        switchView('feed');
      } else {
        state.savedFilter = 'all';
        renderSavedView();
      }
    });

    empty.append(title, desc, cta);
    dom.savedList.appendChild(empty);
    return;
  }

  filtered.forEach((item) => {
    const card = document.createElement('article');
    card.className = `saved-item-card cat-${item.category}`;
    card.dataset.category = item.category;

    const meta = document.createElement('div');
    meta.className = 'saved-item-card__meta';

    const pill = document.createElement('span');
    pill.className = 'category-pill';
    pill.textContent =
      item.category_label || CATEGORY_MAP[item.category]?.label || item.category;

    const date = document.createElement('span');
    date.className = 'card-date';
    date.textContent = `${item.source_name} · ${formatShortDate(item.published_at)}`;

    meta.append(pill, date);

    const title = document.createElement('h2');
    title.className = 'saved-item-card__title';
    title.textContent = item.headline;

    const takeaway = document.createElement('p');
    takeaway.className = 'saved-item-card__takeaway';
    takeaway.textContent = `Quédate con esto: ${stripTakeawayPrefix(item.takeaway)}`;

    const actions = document.createElement('div');
    actions.className = 'saved-item-card__actions';

    const playBtn = document.createElement('button');
    playBtn.type = 'button';
    playBtn.className = 'btn btn-primary btn-sm';
    playBtn.textContent = 'Reproducir en feed';
    playBtn.addEventListener('click', async () => {
      let idx = state.rankedItems.findIndex((entry) => entry.id === item.id);
      if (idx === -1 && !state.allBlocksLoaded) {
        await ensureAllBlocksLoaded();
        renderFeed({ preserveItemId: item.id });
        idx = state.rankedItems.findIndex((entry) => entry.id === item.id);
      }
      if (idx === -1) {
        showToast('Esta noticia está oculta por una palabra bloqueada en tu algoritmo');
        return;
      }
      switchView('feed');
      requestAnimationFrame(() => scrollToCardIndex(idx, false));
    });

    const sourceUrl = safeUrl(item.source_url);
    if (sourceUrl) {
      const link = document.createElement('a');
      link.className = 'btn btn-sm';
      link.href = sourceUrl;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.textContent = 'Abrir fuente';
      actions.appendChild(link);
    }

    const removeBtn = document.createElement('button');
    removeBtn.type = 'button';
    removeBtn.className = 'btn btn-danger-soft btn-sm';
    removeBtn.textContent = 'Quitar';
    removeBtn.addEventListener('click', async () => {
      await handleSave(item, null);
      const feedBtn = dom.feedViewport.querySelector(
        `.swipe-card[data-item-id="${CSS.escape(item.id)}"] [data-action="save"]`
      );
      if (feedBtn) {
        feedBtn.classList.remove('is-saved');
        feedBtn.setAttribute('aria-pressed', 'false');
        feedBtn.innerHTML = ICONS.bookmark;
      }
      renderSavedView();
    });

    actions.prepend(playBtn);
    actions.appendChild(removeBtn);

    card.append(meta, title, takeaway, actions);
    dom.savedList.appendChild(card);
  });
}

/* ==========================================================================
   View 4: "Cuenta" (Local Mode / Supabase Auth, Plans & iPhone PWA Guide)
   ========================================================================== */

function buildAccountStatsGrid() {
  const savedCount = getSavedCount();
  const likedCount = Object.values(state.interactions).filter((e) => e?.liked).length;
  const modeLabel = getModeDisplayLabel(state.preferences.active_mode);

  const grid = document.createElement('div');
  grid.className = 'account-stats-grid';

  const stats = [
    { val: String(savedCount), label: 'Guardadas' },
    { val: String(likedCount), label: 'Me gusta' },
    { val: modeLabel, label: 'Modo activo' }
  ];

  stats.forEach((st) => {
    const box = document.createElement('div');
    box.className = 'stat-box';
    const valEl = document.createElement('span');
    valEl.className = 'stat-box__val';
    valEl.textContent = st.val;
    const labelEl = document.createElement('span');
    labelEl.className = 'stat-box__label';
    labelEl.textContent = st.label;
    box.append(valEl, labelEl);
    grid.appendChild(box);
  });

  return grid;
}

function renderPlansGrid() {
  const catalog = getPlanCatalog();
  const userPlan = getUserPlanSummary(state.profile);
  dom.plansGrid.replaceChildren();

  catalog.forEach((plan) => {
    const isCurrent = plan.id === userPlan.id;
    const card = document.createElement('div');
    card.className = `plan-card${isCurrent ? ' plan-card--active' : ''}`;

    const head = document.createElement('div');
    head.className = 'plan-card__head';

    const name = document.createElement('h3');
    name.className = 'plan-card__name';
    name.textContent = plan.name;

    const badge = document.createElement('span');
    badge.className = `status-pill${isCurrent ? ' status-pill--success' : ''}`;
    badge.textContent = isCurrent ? 'Actual' : plan.badge;

    head.append(name, badge);

    const price = document.createElement('div');
    price.className = 'plan-card__price';
    price.textContent = plan.priceLabel;

    const sub = document.createElement('div');
    sub.className = 'plan-card__sub';
    sub.textContent = plan.priceSublabel;

    const list = document.createElement('ul');
    list.className = 'plan-features';
    plan.features.forEach((feat) => {
      const li = document.createElement('li');
      li.textContent = feat;
      list.appendChild(li);
    });

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = isCurrent ? 'btn btn-sm' : 'btn btn-ghost btn-sm';
    btn.disabled = true;
    btn.textContent = isCurrent ? 'Plan activo (0 €/mes)' : plan.ctaLabel;

    card.append(head, price, sub, list, btn);
    dom.plansGrid.appendChild(card);
  });
}

function renderAccountView() {
  const configured = authService.isConfigured();
  const user = authService.getUser();

  if (dom.accountModeBadge) {
    if (configured && user) {
      dom.accountModeBadge.textContent = 'Sincronizado';
      dom.accountModeBadge.classList.add('status-pill--success');
    } else if (configured) {
      dom.accountModeBadge.textContent = 'Nube disponible';
      dom.accountModeBadge.classList.remove('status-pill--success');
    } else {
      dom.accountModeBadge.textContent = 'Modo personal local';
      dom.accountModeBadge.classList.remove('status-pill--success');
    }
  }

  dom.accountAuthCard.replaceChildren();

  const buildAuthSection = (isCloudConfigured) => {
    const wrap = document.createDocumentFragment();

    const head = document.createElement('div');
    head.className = 'panel-card__head';

    const title = document.createElement('h2');
    title.className = 'panel-card__title';
    title.textContent = isCloudConfigured
      ? 'Sincroniza tu algoritmo y guardados'
      : 'Acceso con cuenta en la nube (opcional)';

    const tabs = document.createElement('div');
    tabs.className = 'auth-tabs';

    const tabLogin = document.createElement('button');
    tabLogin.type = 'button';
    tabLogin.className = `auth-tab${state.authTab === 'login' ? ' is-active' : ''}`;
    tabLogin.textContent = 'Iniciar sesión';
    tabLogin.addEventListener('click', () => {
      state.authTab = 'login';
      renderAccountView();
    });

    const tabRegister = document.createElement('button');
    tabRegister.type = 'button';
    tabRegister.className = `auth-tab${state.authTab === 'register' ? ' is-active' : ''}`;
    tabRegister.textContent = 'Crear cuenta';
    tabRegister.addEventListener('click', () => {
      state.authTab = 'register';
      renderAccountView();
    });

    tabs.append(tabLogin, tabRegister);
    head.append(title, tabs);

    const form = document.createElement('form');
    form.className = 'auth-form';

    if (state.authTab === 'register') {
      const nameGroup = document.createElement('div');
      nameGroup.className = 'field-group';
      const nameLabel = document.createElement('label');
      nameLabel.htmlFor = 'auth-name';
      nameLabel.textContent = 'Nombre (opcional)';
      const nameInput = document.createElement('input');
      nameInput.type = 'text';
      nameInput.id = 'auth-name';
      nameInput.className = 'text-input';
      nameInput.placeholder = 'Cómo quieres aparecer';
      nameInput.autocomplete = 'name';
      nameGroup.append(nameLabel, nameInput);
      form.appendChild(nameGroup);
    }

    const emailGroup = document.createElement('div');
    emailGroup.className = 'field-group';
    const emailLabel = document.createElement('label');
    emailLabel.htmlFor = 'auth-email';
    emailLabel.textContent = 'Correo electrónico';
    const emailInput = document.createElement('input');
    emailInput.type = 'email';
    emailInput.id = 'auth-email';
    emailInput.className = 'text-input';
    emailInput.required = true;
    emailInput.placeholder = 'tu@correo.com';
    emailInput.autocomplete = 'email';
    emailGroup.append(emailLabel, emailInput);

    const passGroup = document.createElement('div');
    passGroup.className = 'field-group';
    const passLabel = document.createElement('label');
    passLabel.htmlFor = 'auth-password';
    passLabel.textContent = 'Contraseña';
    const passInput = document.createElement('input');
    passInput.type = 'password';
    passInput.id = 'auth-password';
    passInput.className = 'text-input';
    passInput.required = true;
    passInput.minLength = 6;
    passInput.placeholder = 'Mínimo 6 caracteres';
    passInput.autocomplete = state.authTab === 'login' ? 'current-password' : 'new-password';
    passGroup.append(passLabel, passInput);

    const msgEl = document.createElement('p');
    msgEl.className = 'form-message';
    msgEl.hidden = true;

    const submitBtn = document.createElement('button');
    submitBtn.type = 'submit';
    submitBtn.className = isCloudConfigured ? 'btn btn-primary' : 'btn';
    submitBtn.textContent = state.authTab === 'login' ? 'Entrar en Swipe' : 'Crear cuenta gratis';

    form.append(emailGroup, passGroup, msgEl, submitBtn);

    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      msgEl.hidden = true;

      if (!isCloudConfigured) {
        msgEl.className = 'form-message form-message--info';
        msgEl.textContent =
          'Swipe está en modo personal local (0 €). Cuando añadas tu URL y clave pública anon de Supabase en config/public-config.json, este formulario sincronizará tu cuenta automáticamente.';
        msgEl.hidden = false;
        return;
      }

      submitBtn.disabled = true;

      try {
        if (state.authTab === 'login') {
          await authService.signIn(emailInput.value, passInput.value);
          await hydrateCloudAccount();
          showToast('Sesión iniciada · Algoritmo sincronizado');
        } else {
          const nameField = form.querySelector('#auth-name');
          const res = await authService.signUp(
            emailInput.value,
            passInput.value,
            nameField ? nameField.value : ''
          );
          if (res.needsEmailConfirmation) {
            msgEl.className = 'form-message form-message--success';
            msgEl.textContent =
              'Cuenta creada. Revisa tu correo para confirmar el acceso y luego inicia sesión.';
            msgEl.hidden = false;
          } else {
            await storage.syncAllToCloud(state.preferences, state.interactions);
            await hydrateCloudAccount();
            showToast('Cuenta creada y sincronizada');
          }
        }
      } catch (err) {
        msgEl.className = 'form-message form-message--error';
        msgEl.textContent = err?.message || 'No se pudo completar la operación.';
        msgEl.hidden = false;
      } finally {
        submitBtn.disabled = false;
      }
    });

    wrap.append(head, form);
    return wrap;
  };

  if (!configured) {
    const title = document.createElement('h2');
    title.className = 'panel-card__title';
    title.textContent = 'Modo personal local activo (0 €)';

    const desc = document.createElement('p');
    desc.className = 'panel-card__desc';
    desc.textContent =
      'No necesitas crear cuenta para disfrutar de Swipe. Tu algoritmo, gustos y noticias guardadas se conservan automáticamente en este dispositivo.';

    const note = document.createElement('div');
    note.className = 'account-note';
    note.append(
      document.createTextNode(
        'Sincronización en la nube lista cuando quieras: añade tu URL y clave pública anon de Supabase en '
      )
    );
    const code = document.createElement('code');
    code.textContent = 'config/public-config.json';
    note.append(
      code,
      document.createTextNode(' para activar registro e inicio de sesión multi-dispositivo.')
    );

    const divider = document.createElement('div');
    divider.className = 'account-auth-divider';

    dom.accountAuthCard.append(
      title,
      desc,
      buildAccountStatsGrid(),
      note,
      divider,
      buildAuthSection(false)
    );
    renderPlansGrid();
    return;
  }

  if (user) {
    const row = document.createElement('div');
    row.className = 'account-profile-row';

    const info = document.createElement('div');
    info.className = 'account-profile-info';

    const nameEl = document.createElement('strong');
    nameEl.textContent =
      state.profile?.display_name ||
      user.user_metadata?.display_name ||
      (user.email || 'Usuario Swipe').split('@')[0];

    const emailEl = document.createElement('span');
    emailEl.textContent = `${user.email || ''} · Sincronizado con Supabase`;

    info.append(nameEl, emailEl);

    const actions = document.createElement('div');
    actions.className = 'account-actions-row';

    const syncBtn = document.createElement('button');
    syncBtn.type = 'button';
    syncBtn.className = 'btn btn-primary btn-sm';
    syncBtn.textContent = 'Sincronizar ahora';
    syncBtn.addEventListener('click', async () => {
      syncBtn.disabled = true;
      await storage.syncAllToCloud(state.preferences, state.interactions);
      state.preferences = await storage.loadPreferences();
      state.interactions = await storage.loadInteractions();
      state.profile = await storage.loadProfile();
      renderFeed();
      renderAccountView();
      showToast('Datos sincronizados con tu cuenta');
    });

    const logoutBtn = document.createElement('button');
    logoutBtn.type = 'button';
    logoutBtn.className = 'btn btn-ghost btn-sm';
    logoutBtn.textContent = 'Cerrar sesión';
    logoutBtn.addEventListener('click', async () => {
      await authService.signOut();
      state.profile = null;
      renderAccountView();
      showToast('Sesión cerrada · Sigues en modo local');
    });

    actions.append(syncBtn, logoutBtn);
    row.append(info, actions);

    dom.accountAuthCard.append(row, buildAccountStatsGrid());
    renderPlansGrid();
    return;
  }

  dom.accountAuthCard.append(buildAuthSection(true), buildAccountStatsGrid());
  renderPlansGrid();
}

async function hydrateCloudAccount() {
  state.profile = await storage.loadProfile();
  state.preferences = await storage.loadPreferences();
  state.interactions = await storage.loadInteractions();
  renderFeed();
  renderAccountView();
}

/* ==========================================================================
   Global Controls (Nav, Keyboard Shortcuts, Desktop Arrows, PWA Install)
   ========================================================================== */

function bindGlobalControls() {
  dom.navButtons().forEach((btn) => {
    btn.addEventListener('click', () => {
      switchView(btn.dataset.nav);
    });
  });

  dom.btnPrevCard?.addEventListener('click', () => {
    scrollToCardIndex(state.activeCardIndex - 1, true);
  });

  dom.btnNextCard?.addEventListener('click', () => {
    scrollToCardIndex(state.activeCardIndex + 1, true);
  });

  dom.btnUnlockAudio?.addEventListener('click', () => {
    handleVoiceToggle(true);
  });

  dom.btnDismissAudioBar?.addEventListener('click', () => {
    state.audioBarDismissed = true;
    updateVoiceUI();
  });

  // Keyboard shortcuts (disabled when typing in inputs/textareas or when lightbox is open)
  document.addEventListener('keydown', (event) => {
    if (mediaLightbox?.isOpen()) return;
    if (isTypingElement(document.activeElement)) return;
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    if (state.currentView !== 'feed') return;

    if (event.key === 'ArrowDown') {
      event.preventDefault();
      scrollToCardIndex(state.activeCardIndex + 1, true);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      scrollToCardIndex(state.activeCardIndex - 1, true);
    } else if (event.code === 'Space') {
      event.preventDefault();
      const cards = dom.feedViewport.querySelectorAll('.swipe-card');
      const activeCard = cards[state.activeCardIndex];
      if (!activeCard || activeCard.dataset.endCard === 'true') return;
      if (videoPlayer.activeCard !== activeCard && state.rankedItems[state.activeCardIndex]) {
        videoPlayer.playCard(activeCard, state.rankedItems[state.activeCardIndex]);
        return;
      }
      const paused = videoPlayer.togglePause();
      triggerTapFeedback(activeCard, paused);
    } else if (event.key.toLowerCase() === 'm') {
      event.preventDefault();
      handleVoiceToggle(false);
    }
  });

  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();
    state.deferredInstallPrompt = event;
    if (dom.btnInstallPwa) {
      dom.btnInstallPwa.hidden = false;
    }
  });

  dom.btnInstallPwa?.addEventListener('click', async () => {
    if (!state.deferredInstallPrompt) return;
    state.deferredInstallPrompt.prompt();
    try {
      await state.deferredInstallPrompt.userChoice;
    } catch {
      // Ignore user dismissal errors
    }
    state.deferredInstallPrompt = null;
    dom.btnInstallPwa.hidden = true;
  });

  window.addEventListener('appinstalled', () => {
    state.deferredInstallPrompt = null;
    if (dom.btnInstallPwa) dom.btnInstallPwa.hidden = true;
    showToast('Swipe instalada correctamente');
  });
}

function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) return;
  if (
    window.location.protocol !== 'https:' &&
    window.location.hostname !== 'localhost' &&
    window.location.hostname !== '127.0.0.1'
  ) {
    return;
  }
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch(() => {
      // Non-fatal if SW cannot register in restricted environments
    });
  });
}

/* ==========================================================================
   Bootstrap (Instant Startup with Block 1 Only -> Lazy Load Next Blocks)
   ========================================================================== */

async function init() {
  const publicConfig = await loadPublicConfig();
  authService = createAuthService(publicConfig);
  storage = createStorageAdapter(authService);

  voiceEngine = new VoiceEngine();
  videoPlayer = new CardVideoPlayer(voiceEngine, {
    onStateChange: ({ paused }) => {
      if (dom.shortcutPauseLabel) {
        dom.shortcutPauseLabel.textContent = paused ? 'Reanudar' : 'Pausar';
      }
    }
  });

  mediaLightbox = createMediaLightbox({
    onOpen: () => {
      state.wasPausedBeforeLightbox = videoPlayer.isPaused;
      if (!videoPlayer.isPaused) {
        videoPlayer.pause();
      }
    },
    onClose: () => {
      if (!state.wasPausedBeforeLightbox && state.currentView === 'feed') {
        videoPlayer.resume();
      }
    }
  });

  state.preferences = storage.loadLocalPreferences();
  state.interactions = storage.loadLocalInteractions();

  bindGlobalControls();
  bindFeedInteractions();
  bindAlgorithmForms();
  registerServiceWorker();

  if (authService.isConfigured()) {
    await authService.refreshSessionIfNeeded();
    if (authService.getUser()) {
      state.preferences = await storage.loadPreferences();
      state.interactions = await storage.loadInteractions();
      state.profile = await storage.loadProfile();
    }
  }

  // Load v2 block index + ONLY Block 1 (10 items) for instant startup
  const feedIndex = await storage.loadFeedIndex();
  state.feedIndex = feedIndex;
  state.feedSource = feedIndex.source;
  state.feedUpdatedAt = feedIndex.updated_at;
  state.loadedItemsMap.clear();
  state.sessionSeenIds.clear();
  state.nextBlockIdx = 1;
  state.allBlocksLoaded = (feedIndex.blocks?.length || 0) <= 1;

  const firstBlockItems = await storage.loadBlockByIndex(0);
  registerLoadedItems(firstBlockItems);

  renderFeed({ resetToTop: true });
  renderAlgorithmView();
  renderSavedView();
  renderAccountView();
  updateVoiceUI();
}

init();
