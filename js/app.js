/* ==========================================================================
   Swipe v4 — Main Application Controller (Instagram / Reels Clean Style)
   - Light Mode Default + Optional Warm Dark Mode (`swipe_theme`)
   - 5 Tabs: Inicio, Buscar, Guardados, Mi algoritmo, Cuenta
   - Full-Bleed Reels Cards + Bottom Progress Bar + Fine Right Action Rail
   - 17 Categories (incl. Política) + 6 Quick Modes + Real Cursor Pagination
   ========================================================================== */

import {
  CATEGORIES,
  CATEGORY_MAP,
  EXPLANATION_LEVEL_LABELS,
  NEWS_RANGE_LABELS,
  POLITICS_TYPES,
  POLITICS_TYPE_MAP,
  VOICE_CATALOG,
  clamp,
  debounce,
  formatDateTimeSpain,
  formatShortDate,
  getNextScheduledSpainFallback,
  getSpainDateString,
  normalizeContentMode,
  normalizeExplanationLevel,
  normalizeHiddenMajorStories,
  normalizeNewsRange,
  normalizeText,
  safeUrl,
  stripTakeawayPrefix
} from './utils.js?v=14.5';
import {
  ALGORITHM_MODES,
  ALL_POLITICS_TYPE_SLUGS,
  DISLIKE_DELTA,
  LIKE_DELTA,
  applyQuickMode,
  applyWeightDelta,
  createDefaultPreferences,
  equalizeAllWeights,
  formatWeightAdjustmentToast,
  getModeDisplayLabel,
  getTopCategory,
  migratePreferences,
  normalizeWeightsTo100,
  rankFeed,
  rebalanceWeightsTo100,
  setSingleCategoryWeight
} from './algorithm.js?v=14.7';
import { VoiceEngine } from './voice.js?v=11.0';
import { CardVideoPlayer } from './videoPlayer.js?v=14.3';
import {
  createCardMediaElement,
  createMediaLightbox,
  createRevealPillElement
} from './interactiveMedia.js?v=11.0';
import { createAuthService } from './services/authService.js?v=11.0';
import { createStorageAdapter, loadPublicConfig } from './services/storageAdapter.js?v=14.7';
import { createFlashcardStore } from './study/flashcardStore.js?v=11.0';
import { buildStudySurface } from './study/studyView.js?v=14.5';
import {
  buildFallbackStudyFromItem,
  validateExplainer,
  validateStudy
} from './diagrams/diagramSchema.js?v=11.0';
import { renderPreviewDiagram } from './diagrams/diagramEngine.js?v=13.3';
import { ChatService } from './chat/chatService.js?v=13.5';
import { CommentsSheet } from './comments/commentsSheet.js?v=13.8';
import { ChatView } from './chat/chatView.js?v=13.8';
import { CommunityView } from './community/communityView.js?v=13.8';
import { ProfileView } from './social/profileView.js?v=13.8';
import { spawnDoubleTapHeart } from './media/mediaCatalog.js?v=13.8';
import {
  clearLocalUserGeminiKey,
  getLocalUserGeminiKeyHint,
  getUserGeminiRequestHeaders,
  hasLocalUserGeminiKey,
  isValidGeminiKeyFormat,
  saveLocalUserGeminiKey,
} from './services/userAiKey.js?v=13.8';
import { createLiquidPillController } from './services/liquidPill.js?v=13.2';
import { MENU_TAB_ORDER, initTabSwipeNav } from './ui/tabSwipeNav.js?v=14.6';

const MOBILE_NAV_ORDER = MENU_TAB_ORDER;
const TAB_LABELS = {
  feed: 'Inicio',
  community: 'Comunidad',
  search: 'Buscar',
  chat: 'Chat',
  review: 'Repaso',
  saved: 'Guardados',
  account: 'Ajustes'
};
const CONTENT_MODE_ORDER = ['nuevas', 'curiosidades', 'todas'];
const NEWS_RANGE_ORDER = ['diarias', 'semanales', 'mensuales'];

const viewScrollPositions = new Map();
const viewTextCardScrollPositions = new Map();
const visitedViews = new Set(['feed']);
let tabSwipeController = null;
let feedReloadedWhileAway = false;
let lastChatAuthKey = '';
let reviewDirty = false;
let savedDirty = false;
let accountRenderedOnce = false;
let restoreSettingsStickyHeader = null;

let mobileNavPill = null;
let modeSwitchPill = null;
let themePill = null;
let appIconPill = null;

const CONTENT_MODE_COPY = {
  nuevas: {
    label: 'Noticias nuevas',
    desc: 'Solo noticias verificadas en el rango de fecha elegido.'
  },
  curiosidades: {
    label: 'Curiosidades',
    desc: 'Solo curiosidades verificadas con fuente, sin noticias de actualidad.'
  },
  todas: {
    label: 'Todas',
    desc: 'Archivo completo fechado de noticias y curiosidades en tus campos.'
  }
};

const NEWS_RANGE_COPY = {
  diarias: {
    label: 'Diarias',
    desc: 'Fecha original de ayer en hora de España.'
  },
  semanales: {
    label: 'Semanales',
    desc: 'Últimos 7 días ordenados por fecha original.'
  },
  mensuales: {
    label: 'Mensuales',
    desc: 'Últimos 30 días ordenados por fecha original.'
  }
};

const EXPLANATION_LEVEL_ORDER = ['superficial', 'normal', 'tecnico'];

const EXPLANATION_LEVEL_COPY = {
  superficial: {
    label: 'Superficial',
    desc: 'Idea principal en lenguaje claro, sin jerga.'
  },
  normal: {
    label: 'Normal',
    desc: 'Explicación equilibrada con contexto y datos clave.'
  },
  tecnico: {
    label: 'Técnico',
    desc: 'Mecanismo paso a paso, cifras y límites de la fuente.'
  }
};

const levelFetchInFlight = new Map();

let chatService = null;
let chatView = null;
let commentsSheet = null;
let communityView = null;
let profileView = null;
let profileReturnView = 'community';
let lastFeedTap = { id: '', time: 0 };
let feedSingleTapTimer = null;
let shareSheetItem = null;

const THEME_STORAGE_KEY = 'swipe_theme';
const APP_ICON_STORAGE_KEY = 'swipe_app_icon';
const VALID_APP_ICONS = ['claro', 'cristal', 'oscuro', 'tintado'];
const APP_ICON_THEME_COLORS = {
  oscuro: '#141414',
  claro: '#faf6f1',
  cristal: '#faf6f1',
  tintado: '#f7d7e0',
};
const SUPPORT_EMAIL = 'swipe.workers.fundator@gmail.com';

const ICONS = {
  heart:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"/></svg>',
  heartFilled:
    '<svg viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"/></svg>',
  thumbsDown:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M10 15v4a3 3 0 0 0 3 3l4-9V2H5.72a2 2 0 0 0-2 1.7l-1.38 9a2 2 0 0 0 2 2.3zm7-13h2.67A2.31 2.31 0 0 1 22 4v7a2.31 2.31 0 0 1-2.33 2H17"/></svg>',
  bookmark:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"/></svg>',
  bookmarkFilled:
    '<svg viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"/></svg>',
  volumeOn:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/></svg>',
  volumeOff:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><line x1="22" y1="9" x2="16" y2="15"/><line x1="16" y1="9" x2="22" y2="15"/></svg>',
  share:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><line x1="22" y1="2" x2="11" y2="13"/><polygon points="22 2 15 22 11 13 2 9 22 2"/></svg>',
  comment:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z"/></svg>',
  expand:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" y1="3" x2="14" y2="10"/><line x1="3" y1="21" x2="10" y2="14"/></svg>',
  external:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg>',
  spark:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9L12 3z"/></svg>',
  play:
    '<svg viewBox="0 0 24 24" width="28" height="28" fill="currentColor"><polygon points="7 4 20 12 7 20 7 4"/></svg>',
  pause:
    '<svg viewBox="0 0 24 24" width="28" height="28" fill="currentColor"><rect x="6" y="4" width="4" height="16" rx="1"/><rect x="14" y="4" width="4" height="16" rx="1"/></svg>',
  replay:
    '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="1 4 1 10 7 10"/><path d="M3.51 15a9 9 0 1 0 2.13-9.36L1 10"/></svg>',
  checkCircle:
    '<svg viewBox="0 0 24 24" width="32" height="32" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><polyline points="22 4 12 14.01 9 11.01"/></svg>',
  sun:
    '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4"/><line x1="12" y1="2" x2="12" y2="5"/><line x1="12" y1="19" x2="12" y2="22"/><line x1="4.93" y1="4.93" x2="7.05" y2="7.05"/><line x1="16.95" y1="16.95" x2="19.07" y2="19.07"/><line x1="2" y1="12" x2="5" y2="12"/><line x1="19" y1="12" x2="22" y2="12"/><line x1="4.93" y1="19.07" x2="7.05" y2="16.95"/><line x1="16.95" y1="7.05" x2="19.07" y2="4.93"/></svg>',
  moon:
    '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>',
  cardsMode:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="5" width="14" height="14" rx="2.5"/><path d="M17 9h2a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-8a2 2 0 0 1-2-2v-2"/></svg>',
  videoMode:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><polygon points="6 4 20 12 6 20 6 4"/></svg>'
};

const state = {
  currentView: 'feed',
  activeView: 'feed',
  theme: 'light',
  consumptionMode: 'video',
  explanationLevel: 'normal',
  reviewTab: 'due',
  activeTopicItem: null,
  cardStepMemory: new Map(),
  studySurfaces: new WeakMap(),
  loadedItemsMap: new Map(),
  rawItems: [],
  rankedItems: [],
  sessionSeenIds: new Set(),
  nextCursor: null,
  hasMore: true,
  isLoadingPage: false,
  hasEndCard: false,
  totalFeedCount: 0,
  latestDate: '',
  feedMeta: null,
  hiddenMajorDismissedKey: '',
  hiddenMajorExpanded: false,
  storageMode: 'assets',
  feedSource: '',
  blockedCount: 0,
  preferences: createDefaultPreferences(),
  interactions: {},
  profile: null,
  activeCardIndex: 0,
  savedFilter: 'all',
  searchQuery: '',
  searchCategory: 'all',
  searchArchiveLoaded: false,
  searchPool: [],
  categorySearch: '',
  authTab: 'login',
  deferredInstallPrompt: null,
  wasPausedBeforeLightbox: false
};

let authService = null;
let storage = null;
let voiceEngine = null;
let videoPlayer = null;
let mediaLightbox = null;
let flashcardStore = null;
let cardObserver = null;
let toastTimer = null;
let programmaticScrollUntil = 0;
let feedQuerySeq = 0;
let adjacentAudioPreloadTimer = null;
let adjacentAudioPreloadSeq = 0;

const dom = {
  appSplash: document.getElementById('app-splash'),
  feedFrame: document.querySelector('.feed-frame'),
  navButtons: () => document.querySelectorAll('[data-nav]'),
  views: () => document.querySelectorAll('.view-section'),
  savedBadges: () => document.querySelectorAll('[data-saved-badge]'),
  reviewBadges: () => document.querySelectorAll('[data-review-badge]'),
  feedViewport: document.getElementById('feed-viewport'),
  btnModeVideo: document.getElementById('btn-mode-video'),
  btnModeText: document.getElementById('btn-mode-text'),
  btnFeedVoice: document.getElementById('btn-feed-voice'),
  feedVoiceLabel: document.getElementById('feed-voice-label'),
  btnFeedSettings: document.getElementById('btn-feed-settings'),
  btnFeedProfile: document.getElementById('btn-feed-profile'),
  btnPrefModeVideo: document.getElementById('btn-pref-mode-video'),
  btnPrefModeText: document.getElementById('btn-pref-mode-text'),
  levelOptionBtns: () => document.querySelectorAll('[data-explanation-level], [data-level-choice]'),
  settingsLevelDesc: document.getElementById('settings-level-desc'),
  settingsContentModeGroup: document.getElementById('settings-content-mode-group'),
  settingsNewsRangeGroup: document.getElementById('settings-news-range-group'),
  feedHiddenMajorBar: document.getElementById('feed-hidden-major-bar'),
  feedPickerHiddenMajor: document.getElementById('feed-picker-hidden-major'),
  settingsNewsRangeBlock: document.getElementById('settings-news-range-block'),
  settingsNewsRangeDesc: document.getElementById('settings-news-range-desc'),
  newsRangeBtns: () => document.querySelectorAll('[data-news-range]'),
  btnReopenOnboarding: document.getElementById('btn-reopen-onboarding'),
  btnOpenFullAlgorithm: document.getElementById('btn-open-full-algorithm'),
  btnOpenSavedFlashcards: document.getElementById('btn-open-saved-flashcards'),
  accountFlashcardsCard: document.getElementById('account-flashcards-card'),
  reviewCountPill: document.getElementById('review-count-pill'),
  reviewTabsBar: document.getElementById('review-tabs-bar'),
  reviewContentArea: document.getElementById('review-content-area'),
  onboardingModal: document.getElementById('onboarding-modal'),
  onboardingStep1: document.getElementById('onboarding-step-1'),
  onboardingStep2: document.getElementById('onboarding-step-2'),
  onboardingTopicsGrid: document.getElementById('onboarding-topics-grid'),
  btnOnboardingSkip: document.getElementById('btn-onboarding-skip'),
  btnOnboardingNext: document.getElementById('btn-onboarding-next'),
  btnOnboardingBack: document.getElementById('btn-onboarding-back'),
  btnOnboardingStart: document.getElementById('btn-onboarding-start'),
  topicSheetBackdrop: document.getElementById('topic-sheet-backdrop'),
  topicSheetTitle: document.getElementById('topic-sheet-title'),
  topicSheetWeightVal: document.getElementById('topic-sheet-weight-val'),
  btnTopicSheetClose: document.getElementById('btn-topic-sheet-close'),
  btnTopicMinus: document.getElementById('btn-topic-minus'),
  btnTopicPlus: document.getElementById('btn-topic-plus'),
  btnTopicMore: document.getElementById('btn-topic-more'),
  btnTopicLess: document.getElementById('btn-topic-less'),
  topicSheetSource: document.getElementById('topic-sheet-source'),
  btnPrevCard: document.getElementById('btn-prev-card'),
  btnNextCard: document.getElementById('btn-next-card'),
  stageCounter: document.getElementById('stage-counter'),
  shortcutPauseLabel: document.getElementById('shortcut-pause-label'),
  shortcutVoiceLabel: document.getElementById('shortcut-voice-label'),
  sidebarModeLabel: document.getElementById('sidebar-mode-label'),
  sidebarFeedMeta: document.getElementById('sidebar-feed-meta'),
  btnSidebarTheme: document.getElementById('btn-sidebar-theme'),
  sidebarThemeIcon: document.getElementById('sidebar-theme-icon'),
  sidebarThemeLabel: document.getElementById('sidebar-theme-label'),
  inputSearchQuery: document.getElementById('input-search-query'),
  btnSearchClear: document.getElementById('btn-search-clear'),
  searchCategoryChips: document.getElementById('search-category-chips'),
  searchStatusText: document.getElementById('search-status-text'),
  searchResultsList: document.getElementById('search-results-list'),
  algoVisibleSummary: document.getElementById('algo-visible-summary'),
  algoTopTopicSummary: document.getElementById('algo-top-topic-summary'),
  algoActiveModePill: document.getElementById('algo-active-mode-pill'),
  algoModesGrid: document.getElementById('algo-modes-grid'),
  inputFilterCategories: document.getElementById('input-filter-categories'),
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
  btnThemeAuto: document.getElementById('btn-theme-auto'),
  btnThemeLight: document.getElementById('btn-theme-light'),
  btnThemeDark: document.getElementById('btn-theme-dark'),
  themeSystemHint: document.getElementById('theme-system-hint'),
  contentModeBtns: () => document.querySelectorAll('[data-content-mode]'),
  contentModeDesc: document.getElementById('content-mode-desc'),
  accountModeBadge: document.getElementById('account-mode-badge'),
  btnInstallPwa: document.getElementById('btn-install-pwa'),
  toastRegion: document.getElementById('toast-region')
};

/* ==========================================================================
   Theme Management (Auto / Light Default / Optional Warm Instagram Dark)
   ========================================================================== */

let osThemeMediaQuery = null;

function getOsPrefersDark() {
  try {
    return Boolean(window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches);
  } catch {
    return false;
  }
}

function normalizeThemeMode(raw) {
  if (raw === 'auto' || raw === 'dark' || raw === 'light') return raw;
  return 'light';
}

function applyTheme(nextMode, { persist = true } = {}) {
  const mode = normalizeThemeMode(nextMode);
  const resolved = mode === 'auto' ? (getOsPrefersDark() ? 'dark' : 'light') : mode;
  state.themeMode = mode;
  state.theme = resolved;
  document.documentElement.dataset.theme = resolved;

  const metaTheme = document.querySelector('meta[name="theme-color"]');
  if (metaTheme) {
    metaTheme.setAttribute('content', resolved === 'dark' ? '#111011' : '#faf8f5');
  }

  if (persist) {
    try {
      localStorage.setItem(THEME_STORAGE_KEY, mode);
    } catch {
      // Ignore private-mode storage restrictions
    }
  }

  if (dom.btnThemeAuto) {
    const isAuto = mode === 'auto';
    dom.btnThemeAuto.classList.toggle('is-active', isAuto);
    dom.btnThemeAuto.setAttribute('aria-pressed', String(isAuto));
  }
  if (dom.btnThemeLight && dom.btnThemeDark) {
    const isLight = mode === 'light';
    const isDark = mode === 'dark';
    dom.btnThemeLight.classList.toggle('is-active', isLight);
    dom.btnThemeLight.setAttribute('aria-pressed', String(isLight));
    dom.btnThemeDark.classList.toggle('is-active', isDark);
    dom.btnThemeDark.setAttribute('aria-pressed', String(isDark));
  }
  if (dom.themeSystemHint) {
    if (mode === 'auto') {
      dom.themeSystemHint.textContent = `Siguiendo tu dispositivo (ahora en modo ${resolved === 'dark' ? 'oscuro' : 'claro'}).`;
      dom.themeSystemHint.hidden = false;
    } else {
      dom.themeSystemHint.hidden = true;
    }
  }

  if (dom.sidebarThemeIcon && dom.sidebarThemeLabel) {
    if (resolved === 'dark') {
      dom.sidebarThemeIcon.innerHTML = ICONS.sun;
      dom.sidebarThemeLabel.textContent = 'Modo claro';
    } else {
      dom.sidebarThemeIcon.innerHTML = ICONS.moon;
      dom.sidebarThemeLabel.textContent = 'Modo oscuro';
    }
  }

  if (dom.feedFrame) {
    const activeItem = state.rankedItems[state.activeCardIndex];
    const hasDiagram = Boolean(activeItem?.explainer?.scenes?.length >= 3);
    dom.feedFrame.classList.toggle(
      'is-light-stage',
      resolved === 'light' && (state.consumptionMode === 'text' || hasDiagram || !activeItem)
    );
  }
  themePill?.sync({ animate: persist });
}

function getSavedAppIcon() {
  try {
    let raw = String(localStorage.getItem(APP_ICON_STORAGE_KEY) || 'oscuro').trim().toLowerCase();
    if (raw === 'cuarzo') raw = 'tintado';
    return VALID_APP_ICONS.includes(raw) ? raw : 'oscuro';
  } catch {
    return 'oscuro';
  }
}

function applyAppIcon(variant, { persist = true } = {}) {
  const norm = variant === 'cuarzo' ? 'tintado' : variant;
  const clean = VALID_APP_ICONS.includes(norm) ? norm : 'oscuro';
  if (persist) {
    try {
      localStorage.setItem(APP_ICON_STORAGE_KEY, clean);
    } catch {
      // Ignore storage errors
    }
  }

  const manifestLink = document.getElementById('pwa-manifest-link');
  const svgLink = document.getElementById('pwa-favicon-svg');
  const pngLink = document.getElementById('pwa-favicon-png');
  const appleLink = document.getElementById('pwa-apple-icon');

  if (manifestLink) manifestLink.setAttribute('href', `/api/manifest.webmanifest?icon=${clean}`);
  if (svgLink) svgLink.setAttribute('href', `assets/icons/swipe-icon-${clean}.svg`);
  if (pngLink) pngLink.setAttribute('href', `assets/icons/favicon-32-${clean}.png`);
  if (appleLink) appleLink.setAttribute('href', `assets/icons/apple-touch-icon-${clean}.png`);

  document.querySelectorAll('.feed-top-bar__logo, .sidebar-brand__logo, .app-splash__logo, .comm-topbar__logo').forEach((img) => {
    img.setAttribute('src', `assets/icons/swipe-icon-${clean}.svg`);
  });

  document.querySelectorAll('[data-icon-choice]').forEach((btn) => {
    const active = btn.dataset.iconChoice === clean;
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-pressed', String(active));
  });

  if (APP_ICON_THEME_COLORS[clean] && state.themeMode === 'light') {
    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme && clean === 'tintado') {
      metaTheme.setAttribute('content', APP_ICON_THEME_COLORS.tintado);
    }
  }
  appIconPill?.sync({ animate: persist });
}

function hideSplashScreen() {
  if (!dom.appSplash || dom.appSplash.hidden) return;
  dom.appSplash.classList.add('is-hidden');
  setTimeout(() => {
    if (dom.appSplash) dom.appSplash.hidden = true;
  }, 260);
}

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
    state.totalFeedCount || 0,
    state.rankedItems.length
  );
}

function getNextScheduleLabel() {
  return getNextScheduledSpainFallback();
}

function updateBadgesAndMeta() {
  const savedCount = getSavedCount();
  dom.savedBadges().forEach((badge) => {
    badge.textContent = String(savedCount);
    badge.hidden = savedCount === 0;
  });

  const dueCount = flashcardStore ? flashcardStore.getStats().dueCount : 0;
  dom.reviewBadges().forEach((badge) => {
    badge.textContent = String(dueCount);
    badge.hidden = dueCount === 0;
  });

  const modeLabel = getModeDisplayLabel(state.preferences.active_mode);
  if (dom.sidebarModeLabel) {
    dom.sidebarModeLabel.textContent = modeLabel;
  }
  if (dom.sidebarFeedMeta) {
    const visible = state.rankedItems.length;
    const totalArchive = getTotalArchiveCount();
    const modeTag = state.storageMode === 'd1' ? 'D1' : 'historial';
    if (state.blockedCount > 0) {
      dom.sidebarFeedMeta.textContent = `${visible} cargadas · ${totalArchive} en ${modeTag} (${state.blockedCount} filtradas)`;
    } else {
      dom.sidebarFeedMeta.textContent = `${visible} cargadas · ${totalArchive} en ${modeTag}`;
    }
  }
  if (dom.savedCountPill) {
    dom.savedCountPill.textContent =
      savedCount === 1 ? '1 guardada' : `${savedCount} guardadas`;
  }
}

function updateVoiceUI() {
  const onActed = Boolean(videoPlayer && videoPlayer.isActedStoryActive());
  const actedStatus = onActed ? videoPlayer.getActedAudioStatus() : null;
  const supported = onActed ? true : voiceEngine.isSupported();
  const enabled = onActed ? !actedStatus.muted : voiceEngine.isEnabled();

  if (dom.btnFeedVoice) {
    dom.btnFeedVoice.hidden = !supported || state.consumptionMode === 'text';
    dom.btnFeedVoice.classList.toggle('is-active', enabled);
    dom.btnFeedVoice.setAttribute('aria-pressed', String(enabled));
    dom.btnFeedVoice.setAttribute(
      'aria-label',
      enabled ? 'Silenciar voz (M)' : 'Activar voz en español (M)'
    );
    const svg = dom.btnFeedVoice.querySelector('svg');
    if (svg) {
      svg.outerHTML = enabled
        ? '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/></svg>'
        : '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><line x1="22" y1="9" x2="16" y2="15"/><line x1="16" y1="9" x2="22" y2="15"/></svg>';
    }
    if (dom.feedVoiceLabel) {
      dom.feedVoiceLabel.textContent = enabled ? 'Voz on' : 'Voz';
    }
  }

  if (dom.shortcutVoiceLabel) {
    dom.shortcutVoiceLabel.textContent = !supported
      ? 'Sin voz'
      : enabled
        ? 'Voz on'
        : 'Voz off';
  }

  document.querySelectorAll('[data-action="voice"]').forEach((btn) => {
    if (btn.classList.contains('acted-sound-pill')) return;
    btn.classList.toggle('is-voice-on', enabled);
    btn.setAttribute('aria-pressed', String(enabled));
    btn.setAttribute(
      'aria-label',
      enabled ? 'Silenciar voz (M)' : 'Activar voz en español (M)'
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
   Navigation Across the 5 Views (Inicio, Buscar, Guardados, Mi algoritmo, Cuenta)
   ========================================================================== */

function resetViewportPosition() {
  if (typeof window === 'undefined') return;
  try {
    window.scrollTo(0, 0);
  } catch {
    // ignore
  }
  if (document.documentElement) document.documentElement.scrollTop = 0;
  if (document.body) document.body.scrollTop = 0;
  const shell = document.getElementById('app-shell');
  if (shell) shell.scrollTop = 0;
}

function isAnyModalOrSheetOpen() {
  if (isSimpleOverlayOpen()) return true;
  if (mediaLightbox?.isOpen?.()) return true;
  if (commentsSheet?.isOpen) return true;
  if (dom.onboardingModal && !dom.onboardingModal.hidden) return true;
  if (dom.topicSheetBackdrop && !dom.topicSheetBackdrop.hidden) return true;
  const shareSheet = document.getElementById('share-sheet-backdrop');
  if (shareSheet && !shareSheet.hidden) return true;
  const accSwitchRoot = document.getElementById('account-switch-modal-root');
  if (accSwitchRoot && accSwitchRoot.childElementCount > 0) return true;
  if (communityView?.modalOpen) return true;
  if (document.querySelector('.comm-modal-backdrop, .prof-modal-backdrop, .prof-story-viewer, .swipe-lightbox.is-open, .comments-sheet-backdrop')) {
    return true;
  }
  return false;
}

function getViewScrollContainer(viewName) {
  if (viewName === 'feed') return dom.feedViewport;
  if (viewName === 'community') {
    return document.querySelector('#view-community #comm-viewport') || document.querySelector('#view-community .comm-viewport');
  }
  if (viewName === 'chat') {
    return (
      document.querySelector('#view-chat #chat-ai-scroll') ||
      document.querySelector('#view-chat .chat-messages-scroll') ||
      document.querySelector('#view-chat .chat-inbox-list') ||
      document.querySelector('#view-chat .panel-scroll') ||
      document.getElementById('chat-view-root')
    );
  }
  if (viewName === 'profile') {
    return document.querySelector('#view-profile .prof-scroll') || document.getElementById('profile-view-root');
  }
  return document.querySelector(`#view-${viewName} .panel-scroll`);
}

function restoreViewScroll(viewName) {
  const savedTop = viewScrollPositions.get(viewName);
  if (typeof savedTop !== 'number') return;
  const scroller = getViewScrollContainer(viewName);
  if (scroller) {
    scroller.scrollTop = savedTop;
  }
}

function switchView(nextView, { focusSearch = false, fromSwipe = false } = {}) {
  if (!['feed', 'community', 'profile', 'search', 'chat', 'review', 'saved', 'algorithm', 'account'].includes(nextView)) return;
  const prevView = state.currentView;

  if (prevView === nextView) {
    tabSwipeController?.syncActive?.(nextView);
    mobileNavPill?.sync({ animate: false });
    if (nextView === 'search' && focusSearch && !fromSwipe) {
      requestAnimationFrame(() => dom.inputSearchQuery?.focus());
    }
    return;
  }

  // Save outgoing view's exact scroll position before hiding it
  const prevScroller = getViewScrollContainer(prevView);
  if (prevScroller) {
    viewScrollPositions.set(prevView, prevScroller.scrollTop);
  }
  if (prevView === 'feed') {
    const activeCard = dom.feedViewport?.querySelector(`.swipe-card[data-index="${state.activeCardIndex}"]`);
    const activeItem = state.rankedItems[state.activeCardIndex];
    const studySurf = activeCard ? state.studySurfaces.get(activeCard) : null;
    if (studySurf?.scroller && activeItem?.id) {
      viewTextCardScrollPositions.set(activeItem.id, studySurf.scroller.scrollTop);
    }
  }

  state.currentView = nextView;
  state.activeView = nextView;

  // Blur focused input on view change without clearing its value (keeps iOS viewport aligned)
  const activeEl = document.activeElement;
  if (activeEl && typeof activeEl.blur === 'function' && ['INPUT', 'TEXTAREA'].includes(activeEl.tagName)) {
    activeEl.blur();
  }
  resetViewportPosition();

  dom.views().forEach((section) => {
    const isMatch = section.dataset.view === nextView;
    section.hidden = !isMatch;
  });

  dom.navButtons().forEach((btn) => {
    const isMatch = btn.dataset.nav === nextView
      || (nextView === 'algorithm' && btn.dataset.nav === 'account')
      || (nextView === 'profile' && btn.dataset.nav === 'community');
    btn.classList.toggle('is-active', isMatch);
    if (isMatch) {
      btn.setAttribute('aria-current', 'page');
    } else {
      btn.removeAttribute('aria-current');
    }
  });
  mobileNavPill?.sync({ animate: prevView !== nextView });
  tabSwipeController?.syncActive?.(nextView);

  if (prevView === 'chat' && nextView !== 'chat') {
    chatView?.onLeave();
  }
  if (prevView === 'community' && nextView !== 'community') {
    communityView?.onLeave();
  }

  if (prevView === 'feed' && nextView !== 'feed') {
    cancelScheduledAudioPreload();
    // Pause in place (do NOT stop/unmount!) so piece & exact playback second are preserved
    videoPlayer.pause();
  } else if (nextView === 'feed' && prevView !== 'feed') {
    requestAnimationFrame(() => {
      resetViewportPosition();
      const savedTop = viewScrollPositions.get('feed');
      programmaticScrollUntil = Date.now() + 260;
      if (dom.feedViewport) {
        if (typeof savedTop === 'number' && !feedReloadedWhileAway) {
          dom.feedViewport.scrollTop = savedTop;
        } else if (dom.feedViewport.clientHeight > 0) {
          dom.feedViewport.scrollTop = state.activeCardIndex * dom.feedViewport.clientHeight;
        }
      }
      const activeCard = dom.feedViewport?.querySelector(`.swipe-card[data-index="${state.activeCardIndex}"]`);
      const activeItem = state.rankedItems[state.activeCardIndex];
      if (state.consumptionMode === 'text' && activeCard && activeItem) {
        const surf = ensureStudySurfaceOnCard(activeCard, activeItem);
        if (surf?.scroller) {
          const savedTextTop = viewTextCardScrollPositions.get(activeItem.id);
          if (typeof savedTextTop === 'number' && !feedReloadedWhileAway) {
            surf.scroller.scrollTop = savedTextTop;
          }
        }
      } else if (
        feedReloadedWhileAway ||
        !videoPlayer.activeCard ||
        videoPlayer.activeCard !== activeCard ||
        videoPlayer.activeItem?.id !== activeItem?.id
      ) {
        playCardAtIndex(state.activeCardIndex);
      }
      feedReloadedWhileAway = false;
      modeSwitchPill?.sync({ animate: false });
    });
  }

  if (nextView === 'search') {
    if (!visitedViews.has('search') || !state.searchArchiveLoaded || !dom.searchResultsList?.childElementCount) {
      ensureSearchPoolAndRender();
    }
    requestAnimationFrame(() => {
      restoreViewScroll('search');
      if (focusSearch && !fromSwipe) dom.inputSearchQuery?.focus();
    });
  } else if (nextView === 'community') {
    if (
      !visitedViews.has('community') ||
      (communityView && communityView.items.length === 0 && communityView.feedTab !== 'creators')
    ) {
      communityView?.onEnter();
    } else if (communityView) {
      communityView.isActive = true;
      requestAnimationFrame(() => {
        restoreViewScroll('community');
        communityView._syncActiveVideoPlayback?.();
      });
    }
  } else if (nextView === 'chat') {
    const authKey = chatService?.getUser?.()?.id || '';
    const chatRoot = document.getElementById('chat-view-root');
    if (!visitedViews.has('chat') || authKey !== lastChatAuthKey || !chatRoot?.childElementCount) {
      lastChatAuthKey = authKey;
      chatView?.onEnter();
    } else if (chatView) {
      chatView.isVisible = true;
      if (chatService?.isAuthenticated?.()) {
        chatService.setPollingMode('chat', () => chatView._pollActive());
      }
      requestAnimationFrame(() => restoreViewScroll('chat'));
    }
  } else if (nextView === 'review') {
    if (!visitedViews.has('review') || reviewDirty || !dom.reviewContentArea?.childElementCount) {
      reviewDirty = false;
      renderReviewView();
    }
    requestAnimationFrame(() => restoreViewScroll('review'));
  } else if (nextView === 'algorithm') {
    renderAlgorithmView();
    requestAnimationFrame(() => restoreViewScroll('algorithm'));
  } else if (nextView === 'saved') {
    if (!visitedViews.has('saved') || savedDirty || !dom.savedList?.childElementCount) {
      savedDirty = false;
      renderSavedView();
    }
    requestAnimationFrame(() => restoreViewScroll('saved'));
  } else if (nextView === 'account') {
    if (!accountRenderedOnce) {
      renderVoicePreferencesUI();
      renderSpeedPreferencesUI();
      renderAccountView();
      accountRenderedOnce = true;
    } else {
      syncContentModeUI({ animate: false });
      syncModeAndLevelUI();
      syncAllWeightSlidersInPlace(state.preferences.weights);
      syncPoliticsTypesUI();
      renderSavedFlashcardsSummary();
      syncAccountModeBadge();
    }
    preloadVoicePreviewAudio();
    requestAnimationFrame(() => {
      restoreViewScroll('account');
      const accScroller = document.querySelector('#view-account .panel-scroll');
      if (accScroller && accScroller.scrollTop <= 10) {
        restoreSettingsStickyHeader?.();
      }
      themePill?.sync({ animate: false });
      appIconPill?.sync({ animate: false });
    });
  }

  visitedViews.add(nextView);
  updateVoiceUI();
}

/* ==========================================================================
   Full-Bleed Reels Card Construction (Zero XSS via textContent)
   ========================================================================== */

function createRailAction({ action, label, iconHtml, pressed, extraClass }) {
  const wrap = document.createElement('div');
  wrap.className = 'rail-action';

  const control = document.createElement('button');
  control.type = 'button';
  control.dataset.action = action;
  control.className = `rail-btn${extraClass ? ` ${extraClass}` : ''}`;
  control.setAttribute('aria-label', label);
  if (pressed !== undefined) {
    control.setAttribute('aria-pressed', String(Boolean(pressed)));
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
  const hasExplainer = Boolean(item.explainer && item.explainer.scenes?.length >= 3);
  const totalSegments = (item.summary_beats?.length || 1) + 1;
  const isTextMode = state.consumptionMode === 'text';

  const article = document.createElement('article');
  article.className = `swipe-card cat-${item.category}${hasExplainer ? ' has-diagram-2d is-diagram-2d-active' : ' is-diagram-fallback'}${isTextMode ? ' is-text-mode' : ''}`;
  article.dataset.category = item.category;
  article.dataset.kind = item.kind || 'news';
  article.dataset.itemId = item.id;
  article.dataset.index = String(index);
  if (hasExplainer && item.explainer?.style === 'tekia-short') {
    article.classList.add('is-tekia-short');
  }

  // 1. Clean 2D Animated Diagram Stage (ZERO legacy AI image in Video mode — no flash!)
  let diagramStage = null;
  let edgePrev = null;
  let edgeNext = null;
  let actedSoundPill = null;
  if (hasExplainer) {
    diagramStage = document.createElement('div');
    diagramStage.className = 'diagram-2d-stage';
    diagramStage.hidden = false;
    // Immediately pre-paint Scene 0 so swiping shows the 2D graphic on frame 0
    renderPreviewDiagram(item.explainer.scenes[0], diagramStage, item.explainer);

    edgePrev = document.createElement('button');
    edgePrev.type = 'button';
    edgePrev.className = 'story-edge-nav story-edge-nav--prev';
    edgePrev.dataset.beatNav = 'prev';
    edgePrev.setAttribute('aria-label', 'Escena anterior');

    edgeNext = document.createElement('button');
    edgeNext.type = 'button';
    edgeNext.className = 'story-edge-nav story-edge-nav--next';
    edgeNext.dataset.beatNav = 'next';
    edgeNext.setAttribute('aria-label', 'Siguiente escena');

    actedSoundPill = document.createElement('button');
    actedSoundPill.type = 'button';
    actedSoundPill.className = 'acted-sound-pill';
    actedSoundPill.dataset.action = 'voice';
    actedSoundPill.hidden = true;
    actedSoundPill.textContent = 'Toca para activar voz natural';
  } else {
    diagramStage = document.createElement('div');
    diagramStage.className = 'diagram-2d-stage diagram-2d-stage--skeleton';
    diagramStage.innerHTML =
      '<div class="diagram-skeleton"><img src="assets/icons/swipe-icon.svg" alt="" width="40" height="40" class="diagram-skeleton__logo" /><div class="diagram-skeleton__bar"></div><div class="diagram-skeleton__bar diagram-skeleton__bar--short"></div><span class="diagram-skeleton__label">Gráficas en preparación · Resumen verificado</span></div>';
  }

  // Paused status badge + centered Play/Reanudar overlay (shown on cold start & pause)
  const pausedBadge = document.createElement('div');
  pausedBadge.className = 'card-paused-badge';
  pausedBadge.textContent = 'En pausa';

  const speedHoldBadge = document.createElement('div');
  speedHoldBadge.className = 'speed-hold-badge';
  speedHoldBadge.hidden = true;
  speedHoldBadge.textContent = '2× ▶▶';

  const playOverlay = document.createElement('button');
  playOverlay.type = 'button';
  playOverlay.className = 'card-play-overlay';
  playOverlay.dataset.action = 'play-resume';
  playOverlay.setAttribute('aria-label', 'Reproducir vídeo con voz');
  playOverlay.innerHTML =
    '<span class="card-play-overlay__ring" aria-hidden="true"><svg viewBox="0 0 24 24" width="28" height="28" fill="currentColor"><polygon points="8 5 20 12 8 19 8 5" /></svg></span><span class="card-play-overlay__label">Tocar para reproducir</span>';

  const tapFeedback = document.createElement('div');
  tapFeedback.className = 'card-tap-feedback';
  tapFeedback.setAttribute('aria-hidden', 'true');

  // 4. Bottom Clean Content (Touchable topic pill, short headline, word-by-word subtitle, "Más simple")
  const content = document.createElement('div');
  content.className = 'card-content';

  const header = document.createElement('header');
  header.className = 'card-header';

  const meta = document.createElement('div');
  meta.className = 'card-meta';

  const catPill = document.createElement('button');
  catPill.type = 'button';
  catPill.className = 'category-pill category-pill--interactive';
  catPill.dataset.action = 'topic-sheet';
  const baseCatLabel =
    item.category_label || CATEGORY_MAP[item.category]?.label || item.category;
  const politicsTypeLabel =
    item.category === 'politica'
      ? item.politics?.type_label ||
        (item.politics_type ? POLITICS_TYPE_MAP[item.politics_type]?.label : '')
      : '';
  catPill.textContent = politicsTypeLabel
    ? `${baseCatLabel} · ${politicsTypeLabel}`
    : baseCatLabel;
  catPill.setAttribute('aria-label', `Ajustar tema ${baseCatLabel} y ver fuente`);
  meta.appendChild(catPill);

  const activeLvl = normalizeExplanationLevel(state.explanationLevel);
  const levelPill = document.createElement('button');
  levelPill.type = 'button';
  levelPill.className = `card-level-pill card-level-pill--${activeLvl}`;
  levelPill.dataset.action = 'cycle-level';
  levelPill.textContent = EXPLANATION_LEVEL_LABELS[activeLvl];
  levelPill.setAttribute(
    'aria-label',
    `Nivel de explicación: ${EXPLANATION_LEVEL_LABELS[activeLvl]}. Toca para cambiar`
  );
  meta.appendChild(levelPill);

  const simplePill = document.createElement('button');
  simplePill.type = 'button';
  simplePill.className = 'card-simple-pill';
  simplePill.dataset.action = 'toggle-simple';
  simplePill.textContent = 'Más simple';
  meta.appendChild(simplePill);

  const headline = document.createElement('h2');
  headline.className = 'card-headline';
  headline.textContent = item.headline;

  if (item._outsideFilterMeta) {
    const outsideBanner = document.createElement('div');
    outsideBanner.className = 'outside-filter-banner';
    outsideBanner.setAttribute('role', 'status');
    outsideBanner.textContent = 'Fuera de tu filtro (campo al 0 %) — tu configuración no ha cambiado';
    header.appendChild(outsideBanner);
  }

  header.append(meta, headline);

  // Beat subtitles / Takeaway (used ONLY when falling back to AI image without 2D diagram)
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

  const storyReplayInline = document.createElement('button');
  storyReplayInline.type = 'button';
  storyReplayInline.className = 'card-story-replay-inline';
  storyReplayInline.dataset.action = 'replay';
  storyReplayInline.hidden = true;

  beatToolbar.append(beatCounter, prevBeatBtn, nextBeatBtn, storyReplayInline);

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
  replayBtn.textContent = 'Repetir';

  takeawayBox.append(takeawayEyebrow, takeawayBody, replayBtn);
  stageMiddle.append(beatToolbar, beatStage, takeawayBox);

  const revealEl = createRevealPillElement(item);
  if (revealEl) {
    stageMiddle.appendChild(revealEl);
  }

  // Clean word-by-word coral subtitle for 2D Video mode (NO text box behind!)
  let actedSubtitleEl = null;
  if (hasExplainer) {
    actedSubtitleEl = document.createElement('p');
    actedSubtitleEl.className = 'acted-subtitle-line';
    actedSubtitleEl.setAttribute('aria-live', 'polite');
    actedSubtitleEl.textContent = item.explainer.scenes?.[0]?.subtitle || '';
  }

  const footer = document.createElement('footer');
  footer.className = 'card-footer';

  const sourceRow = document.createElement('div');
  sourceRow.className = 'card-source-row';

  const sourceLink = document.createElement('a');
  sourceLink.className = 'source-chip';
  sourceLink.href = validSourceUrl;
  sourceLink.target = '_blank';
  sourceLink.rel = 'noopener noreferrer';

  const sourceLabel = document.createElement('span');
  sourceLabel.className = 'source-chip__label';
  sourceLabel.textContent = item.source_name;
  const sourceExtIcon = document.createElement('span');
  sourceExtIcon.innerHTML = ICONS.external;
  sourceExtIcon.setAttribute('aria-hidden', 'true');
  sourceLink.append(sourceLabel, sourceExtIcon);
  sourceRow.appendChild(sourceLink);

  if (
    item.category === 'politica' &&
    item.politics &&
    (item.politics.perspectives?.length > 0 ||
      item.politics.fact_check ||
      item.politics.bias_distribution ||
      item.politics.sources?.length > 0)
  ) {
    const contrastBtn = document.createElement('button');
    contrastBtn.type = 'button';
    contrastBtn.className = 'politics-contrast-chip';
    contrastBtn.dataset.action = 'open-politics-contrast';
    contrastBtn.textContent = 'Ver contraste';
    contrastBtn.setAttribute(
      'aria-label',
      'Abrir cobertura contrastada y fuentes en modo Texto'
    );
    sourceRow.appendChild(contrastBtn);
  }

  const pubShort = formatShortDate(item.published_at);
  footer.append(sourceRow);
  if (pubShort) {
    const datesRow = document.createElement('p');
    datesRow.className = 'card-dates-row';
    datesRow.textContent = pubShort;
    footer.appendChild(datesRow);
  }
  content.append(header);
  if (actedSubtitleEl) content.append(actedSubtitleEl);
  content.append(stageMiddle, footer);

  // 5. Minimal Right Action Rail: Me gusta, Guardar, Compartir, No interesa + 1-tap Mode toggle
  const rail = document.createElement('div');
  rail.className = 'card-action-rail';
  rail.setAttribute('aria-label', 'Acciones de la pieza');

  rail.append(
    createRailAction({
      action: 'like',
      label: 'Me gusta',
      iconHtml: interaction.liked ? ICONS.heartFilled : ICONS.heart,
      pressed: Boolean(interaction.liked),
      extraClass: interaction.liked ? 'is-liked' : ''
    }),
    createRailAction({
      action: 'comment',
      label: Number(item.comment_count || 0) > 0 ? String(item.comment_count) : 'Comentar',
      iconHtml: ICONS.comment,
      extraClass: 'rail-btn--comment'
    }),
    createRailAction({
      action: 'save',
      label: 'Guardar',
      iconHtml: interaction.saved ? ICONS.bookmarkFilled : ICONS.bookmark,
      pressed: Boolean(interaction.saved),
      extraClass: interaction.saved ? 'is-saved' : ''
    }),
    createRailAction({
      action: 'share',
      label: 'Compartir',
      iconHtml: ICONS.share
    }),
    createRailAction({
      action: 'dislike',
      label: 'No interesa',
      iconHtml: ICONS.thumbsDown,
      pressed: Boolean(interaction.disliked),
      extraClass: interaction.disliked ? 'is-disliked' : ''
    }),
    createRailAction({
      action: 'toggle-mode',
      label: isTextMode ? 'Vídeo' : 'Texto',
      iconHtml: isTextMode ? ICONS.videoMode : ICONS.cardsMode
    })
  );

  // 6. Progress Bar (fallback segmented bar hidden in 2D Video; single thin progress line active in 2D Video)
  const progressBar = document.createElement('div');
  progressBar.className = 'card-progress';
  progressBar.setAttribute('role', 'tablist');
  progressBar.setAttribute('aria-label', 'Progreso de la pieza');

  for (let s = 0; s < totalSegments; s += 1) {
    const segBtn = document.createElement('button');
    segBtn.type = 'button';
    segBtn.className = 'progress-segment';
    segBtn.dataset.step = String(s);
    const track = document.createElement('span');
    track.className = 'progress-segment__track';
    const fill = document.createElement('span');
    fill.className = 'progress-segment__fill';
    track.appendChild(fill);
    segBtn.appendChild(track);
    progressBar.appendChild(segBtn);
  }

  let actedProgressBar = null;
  if (hasExplainer) {
    actedProgressBar = document.createElement('div');
    actedProgressBar.className = 'acted-progress-bar';
    actedProgressBar.setAttribute('role', 'slider');
    actedProgressBar.setAttribute('aria-label', 'Barra de reproducción arrastrable');
    actedProgressBar.setAttribute('aria-valuemin', '0');
    actedProgressBar.setAttribute('aria-valuemax', '100');
    const track = document.createElement('div');
    track.className = 'acted-progress-bar__track';
    const fill = document.createElement('div');
    fill.className = 'acted-progress-bar__fill';
    const thumb = document.createElement('div');
    thumb.className = 'acted-progress-bar__thumb';
    track.append(fill, thumb);
    actedProgressBar.appendChild(track);
  }

  if (diagramStage) article.append(diagramStage);
  if (edgePrev && edgeNext) article.append(edgePrev, edgeNext);
  if (actedSoundPill) article.append(actedSoundPill);
  article.append(pausedBadge, speedHoldBadge, playOverlay, tapFeedback, content, rail, progressBar);
  if (actedProgressBar) article.append(actedProgressBar);

  if (isTextMode) {
    ensureStudySurfaceOnCard(article, item);
  }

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
  schedule.id = 'end-card-schedule-text';
  schedule.textContent = `Próxima tanda automática: ${getNextScheduleLabel()}.`;

  const actions = document.createElement('div');
  actions.className = 'end-card-actions';

  const restartBtn = document.createElement('button');
  restartBtn.type = 'button';
  restartBtn.className = 'btn btn-primary';
  restartBtn.dataset.endAction = 'restart';
  restartBtn.textContent = 'Volver a empezar';

  const savedBtn = document.createElement('button');
  savedBtn.type = 'button';
  savedBtn.className = 'btn btn-end-secondary';
  savedBtn.dataset.endAction = 'saved';
  savedBtn.textContent = 'Ver guardados';

  actions.append(restartBtn, savedBtn);
  inner.append(icon, badge, title, stats, schedule, actions);
  article.append(backdrop, inner);

  return article;
}

function updateEndCardStats() {
  const statsEl = dom.feedViewport.querySelector('#end-card-stats-text');
  if (statsEl) {
    const passTotal = state.rankedItems.length;
    statsEl.textContent =
      passTotal === 1
        ? 'Has visto la única pieza única disponible en esta pasada.'
        : `Has recorrido las ${passTotal} piezas únicas disponibles en esta pasada.`;
  }
  const schedEl = dom.feedViewport.querySelector('#end-card-schedule-text');
  if (schedEl) {
    schedEl.textContent = `Próxima tanda automática: ${getNextScheduleLabel()}.`;
  }
}

function ensureEndCardMounted() {
  if (state.rankedItems.length === 0) {
    const staleEnd = dom.feedViewport?.querySelector('.swipe-card--end');
    if (staleEnd) staleEnd.remove();
    state.hasEndCard = false;
    return;
  }
  const existing = dom.feedViewport.querySelector('.swipe-card--end');
  if (existing) {
    existing.dataset.index = String(state.rankedItems.length);
    updateEndCardStats();
    state.hasEndCard = true;
    return;
  }
  const endCard = buildEndOfHistoryCard();
  dom.feedViewport.appendChild(endCard);
  state.hasEndCard = true;
  if (cardObserver) cardObserver.observe(endCard);
  updateEndCardStats();
  updateDesktopStageControls();
}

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

      if (Date.now() < programmaticScrollUntil && observedIdx !== state.activeCardIndex) {
        return;
      }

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
        // Do NOT auto-resume if this exact card is already mounted and explicitly paused
        if (videoPlayer.activeCard === target && videoPlayer.isPaused && state.consumptionMode !== 'text') {
          return;
        }
        activateCardForMode(target, item, idx);

        if (idx >= state.rankedItems.length - 3) {
          maybeLoadNextPage();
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
    activateCardForMode(target, item, safeIndex);
    if (safeIndex >= state.rankedItems.length - 3) {
      maybeLoadNextPage();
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

  if (state.rankedItems[targetIdx]) {
    state.sessionSeenIds.add(state.rankedItems[targetIdx].id);
    activateCardForMode(target, state.rankedItems[targetIdx], targetIdx);
  }

  if (targetIdx >= state.rankedItems.length - 3) {
    maybeLoadNextPage();
  }
}

/* ==========================================================================
   Cursor-Based Infinite Pagination (`/api/feed` -> fallback `data/blocks/*`)
   ========================================================================== */

function registerLoadedItems(items) {
  items.forEach((item) => {
    if (item?.id) {
      state.loadedItemsMap.set(item.id, item);
    }
  });
  state.rawItems = Array.from(state.loadedItemsMap.values());
}

function renderEmptyFeedState() {
  const empty = document.createElement('div');
  empty.className = 'feed-empty-card';

  const contentMode = normalizeContentMode(state.preferences?.content_mode);
  const newsRange = normalizeNewsRange(state.preferences?.news_range);
  const hasBlockedOnly =
    state.preferences.blocked_words.length > 0 && state.blockedCount > 0;

  if (!hasBlockedOnly && contentMode === 'curiosidades') {
    const title = document.createElement('h2');
    title.textContent = 'Sin curiosidades disponibles para tu selección';

    const desc = document.createElement('p');
    desc.textContent =
      'Solo mostramos curiosidades verificadas en tus campos activos, sin noticias de actualidad.';

    const actions = document.createElement('div');
    actions.className = 'feed-empty-actions';

    const btnNuevas = document.createElement('button');
    btnNuevas.type = 'button';
    btnNuevas.className = 'btn btn-primary btn-sm';
    btnNuevas.textContent = 'Ver Noticias nuevas';
    btnNuevas.addEventListener('click', () => {
      setContentMode('nuevas');
    });

    const btnTodas = document.createElement('button');
    btnTodas.type = 'button';
    btnTodas.className = 'btn btn-ghost btn-sm';
    btnTodas.textContent = 'Cambiar a Todas';
    btnTodas.addEventListener('click', () => {
      setContentMode('todas');
    });

    const btnElegir = document.createElement('button');
    btnElegir.type = 'button';
    btnElegir.className = 'btn btn-ghost btn-sm';
    btnElegir.textContent = 'Elegir feed';
    btnElegir.addEventListener('click', () => {
      navigateToElegirFeed();
    });

    actions.append(btnNuevas, btnTodas, btnElegir);
    empty.append(title, desc, actions);
    dom.feedViewport.appendChild(empty);
    return;
  }

  if (!hasBlockedOnly && contentMode === 'nuevas') {
    const yesterdayIso = state.feedMeta?.spain_yesterday || getSpainDateString(-1);
    const yesterdayLabel = formatShortDate(yesterdayIso) || yesterdayIso;
    const rangeLabel = NEWS_RANGE_LABELS[newsRange] || 'Diarias';

    const badge = document.createElement('span');
    badge.className = 'feed-empty-badge';
    badge.textContent = `Noticias nuevas · ${rangeLabel}`;

    const title = document.createElement('h2');
    if (newsRange === 'diarias') {
      title.textContent = `Sin noticias de ayer (${yesterdayLabel}) para tu selección — no añadimos relleno`;
    } else if (newsRange === 'semanales') {
      title.textContent = 'Sin noticias de los últimos 7 días para tu selección';
    } else {
      title.textContent = 'Sin noticias de los últimos 30 días para tu selección';
    }

    const desc = document.createElement('p');
    desc.textContent =
      newsRange === 'diarias'
        ? 'En Diarias solo mostramos noticias con fecha original de ayer en hora de España en tus campos activos. Puedes ampliar a Semanales, Mensuales o Todas al instante.'
        : 'Solo mostramos piezas verificadas con fecha original real dentro de este rango. Puedes ampliar el rango, cambiar a Todas o ajustar tu selección en Elegir feed.';

    const actions = document.createElement('div');
    actions.className = 'feed-empty-actions';

    if (newsRange === 'diarias') {
      const btnSem = document.createElement('button');
      btnSem.type = 'button';
      btnSem.className = 'btn btn-primary btn-sm';
      btnSem.textContent = 'Ver Semanales';
      btnSem.addEventListener('click', () => {
        setNewsRange('semanales');
      });
      actions.appendChild(btnSem);
    } else if (newsRange === 'semanales') {
      const btnMen = document.createElement('button');
      btnMen.type = 'button';
      btnMen.className = 'btn btn-primary btn-sm';
      btnMen.textContent = 'Ver Mensuales';
      btnMen.addEventListener('click', () => {
        setNewsRange('mensuales');
      });
      actions.appendChild(btnMen);
    }

    const btnTodas = document.createElement('button');
    btnTodas.type = 'button';
    btnTodas.className = newsRange === 'mensuales' ? 'btn btn-primary btn-sm' : 'btn btn-ghost btn-sm';
    btnTodas.textContent = 'Cambiar a Todas';
    btnTodas.addEventListener('click', () => {
      setContentMode('todas');
    });

    const btnElegir = document.createElement('button');
    btnElegir.type = 'button';
    btnElegir.className = 'btn btn-ghost btn-sm';
    btnElegir.textContent = 'Elegir feed';
    btnElegir.addEventListener('click', () => {
      switchView('account');
      requestAnimationFrame(() => {
        document
          .getElementById('settings-feed-picker-card')
          ?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      });
    });

    actions.append(btnTodas, btnElegir);
    empty.append(badge, title, desc, actions);
    dom.feedViewport.appendChild(empty);
    return;
  }

  const title = document.createElement('h2');
  title.textContent =
    state.preferences.blocked_words.length > 0
      ? 'Tus palabras bloqueadas ocultaron las noticias disponibles'
      : 'No hay noticias disponibles ahora mismo';

  const desc = document.createElement('p');
  desc.textContent =
    state.preferences.blocked_words.length > 0
      ? 'Quita alguna palabra bloqueada o restablece tu algoritmo para volver a ver el feed completo.'
      : 'Comprueba tu conexión o recarga la app para sincronizar las noticias del día.';

  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'btn btn-primary';
  btn.textContent =
    state.preferences.blocked_words.length > 0 ? 'Ajustar mi algoritmo' : 'Reintentar';
  btn.addEventListener('click', () => {
    if (state.preferences.blocked_words.length > 0) {
      switchView('algorithm');
    } else {
      window.location.reload();
    }
  });

  empty.append(title, desc, btn);
  dom.feedViewport.appendChild(empty);
}

const SEEN_HISTORY_KEY = 'swipe_seen_history_v1';
const LAST_FIRST_KEY = 'swipe_last_first_id_v1';
let currentRoundSeed = Math.floor(Math.random() * 2147483640) + 1;
let roundNumber = 1;
let currentRoundIds = new Set();
let currentRoundUrls = new Set();

function normalizeClientDedupUrl(rawUrl) {
  const raw = String(rawUrl || '').trim();
  if (!raw || raw === '#') return '';
  try {
    const u = new URL(raw);
    const path = u.pathname.replace(/\/+$/, '');
    if (!path || path === '/') return '';
    u.hash = '';
    ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content', 'fbclid', 'gclid', 'ref']
      .forEach((p) => u.searchParams.delete(p));
    const host = u.hostname.toLowerCase().replace(/^www\./, '');
    const search = u.searchParams.toString();
    return `${host}${path}${search ? `?${search}` : ''}`;
  } catch {
    return '';
  }
}

function matchesActiveContentMode(item, contentMode) {
  if (!item?.id) return false;
  const isEvergreen = item.kind === 'evergreen';
  if (contentMode === 'curiosidades') return isEvergreen;
  if (contentMode === 'nuevas') return !isEvergreen;
  return true;
}

function filterUniqueForCurrentPass(items, contentMode) {
  const out = [];
  (Array.isArray(items) ? items : []).forEach((item) => {
    if (!matchesActiveContentMode(item, contentMode)) return;
    if (currentRoundIds.has(item.id)) return;
    const dedupUrl = normalizeClientDedupUrl(item.source_url);
    if (dedupUrl && currentRoundUrls.has(dedupUrl)) return;
    currentRoundIds.add(item.id);
    if (dedupUrl) currentRoundUrls.add(dedupUrl);
    out.push(item);
  });
  return out;
}

function makeFreshRoundSeed(prevSeed = 0) {
  let next = Math.floor(Math.random() * 2147483640) + 1;
  if (next === prevSeed) next = (next % 2147483600) + 7;
  return next;
}

function readSeenHistoryIds() {
  try {
    const parsed = JSON.parse(localStorage.getItem(SEEN_HISTORY_KEY) || '{}');
    if (parsed && typeof parsed === 'object') {
      return new Set(Object.keys(parsed));
    }
  } catch {
    // ignore
  }
  return new Set();
}

function recordSeenHistoryId(id) {
  if (!id) return;
  try {
    const parsed = JSON.parse(localStorage.getItem(SEEN_HISTORY_KEY) || '{}');
    const obj = parsed && typeof parsed === 'object' ? parsed : {};
    obj[id] = Date.now();
    const entries = Object.entries(obj).sort((a, b) => Number(b[1]) - Number(a[1])).slice(0, 400);
    localStorage.setItem(SEEN_HISTORY_KEY, JSON.stringify(Object.fromEntries(entries)));
  } catch {
    // ignore storage limits
  }
}

async function reloadFeedFromStart({ preserveItemId = null } = {}) {
  const seq = ++feedQuerySeq;
  cancelScheduledAudioPreload();
  state.isLoadingPage = true;
  state.nextCursor = null;
  state.hasMore = true;
  state.hasEndCard = false;
  state.blockedCount = 0;
  state.hiddenMajorExpanded = false;

  // Fresh random round seed on every feed reload / weight change
  currentRoundSeed = makeFreshRoundSeed(currentRoundSeed);
  roundNumber = 1;
  currentRoundIds = new Set();
  currentRoundUrls = new Set();

  let lastFirstId = '';
  try {
    lastFirstId = localStorage.getItem(LAST_FIRST_KEY) || '';
  } catch {
    lastFirstId = '';
  }
  const seenIds = readSeenHistoryIds();

  try {
    const page = await storage.fetchFeedPage({
      limit: 10,
      cursor: null,
      preferences: state.preferences,
      interactions: state.interactions,
      seed: currentRoundSeed,
      seenIds,
      lastFirstId
    });

    if (seq !== feedQuerySeq) return;

    state.nextCursor = page.next_cursor;
    state.hasMore = Boolean(page.has_more);
    state.totalFeedCount = page.total_count;
    state.latestDate = page.latest_date || state.latestDate;
    state.feedMeta = page.feed_meta || null;
    state.storageMode = page.storage_mode || state.storageMode;
    state.feedSource = page.source || state.feedSource;
    state.blockedCount = page.blocked_count || 0;

    registerLoadedItems(page.items);
    const activeContentMode = normalizeContentMode(state.preferences?.content_mode);
    state.rankedItems = filterUniqueForCurrentPass(page.items, activeContentMode);
    if (state.rankedItems[0]?.id) {
      try {
        localStorage.setItem(LAST_FIRST_KEY, state.rankedItems[0].id);
      } catch {
        // ignore
      }
      recordSeenHistoryId(state.rankedItems[0].id);
    }

    videoPlayer.stop();
    dom.feedViewport.replaceChildren();
    renderFeedHiddenMajorBar();
    renderFeedPickerHiddenMajorNotices();

    if (state.rankedItems.length === 0) {
      renderEmptyFeedState();
      state.activeCardIndex = 0;
      updateDesktopStageControls();
      updateBadgesAndMeta();
      updateAlgorithmSummary();
      return;
    }

    const fragment = document.createDocumentFragment();
    state.rankedItems.forEach((item, idx) => {
      fragment.appendChild(buildSwipeCard(item, idx));
    });

    dom.feedViewport.appendChild(fragment);
    if (!state.hasMore || !state.nextCursor) {
      ensureEndCardMounted();
    }
    setupCardObserver();

    let targetIdx = 0;
    if (preserveItemId) {
      const found = state.rankedItems.findIndex((i) => i.id === preserveItemId);
      if (found !== -1) targetIdx = found;
    }

    state.activeCardIndex = targetIdx;
    updateDesktopStageControls();
    updateBadgesAndMeta();
    updateAlgorithmSummary();
    updateVoiceUI();

    if (state.currentView === 'feed') {
      feedReloadedWhileAway = false;
      scrollToCardIndex(targetIdx, false);
    } else {
      feedReloadedWhileAway = true;
      viewScrollPositions.set('feed', 0);
      dom.feedViewport.scrollTop = 0;
    }
  } finally {
    if (seq === feedQuerySeq) {
      state.isLoadingPage = false;
    }
  }
}

async function maybeLoadNextPage() {
  if (state.isLoadingPage) return false;
  if (!state.hasMore || !state.nextCursor) {
    if (state.rankedItems.length > 0) {
      ensureEndCardMounted();
    }
    return false;
  }

  const seq = feedQuerySeq;
  state.isLoadingPage = true;
  let appended = 0;

  try {
    const page = await storage.fetchFeedPage({
      limit: 10,
      cursor: state.nextCursor,
      preferences: state.preferences,
      interactions: state.interactions,
      seed: currentRoundSeed,
      seenIds: readSeenHistoryIds()
    });

    if (seq !== feedQuerySeq) return false;

    state.nextCursor = page.next_cursor;
    state.hasMore = Boolean(page.has_more);
    if (page.total_count) state.totalFeedCount = page.total_count;
    state.blockedCount += page.blocked_count || 0;

    registerLoadedItems(page.items);
    const activeContentMode = normalizeContentMode(state.preferences?.content_mode);
    const freshItems = filterUniqueForCurrentPass(page.items, activeContentMode);
    if (freshItems.length > 0) {
      const staleEnd = dom.feedViewport?.querySelector('.swipe-card--end');
      const startIdx = state.rankedItems.length;
      const fragment = document.createDocumentFragment();
      const newCardEls = [];
      freshItems.forEach((item, offset) => {
        const cardIdx = startIdx + offset;
        state.rankedItems.push(item);
        const cardEl = buildSwipeCard(item, cardIdx);
        newCardEls.push(cardEl);
        fragment.appendChild(cardEl);
      });
      if (staleEnd) {
        dom.feedViewport.insertBefore(fragment, staleEnd);
        staleEnd.dataset.index = String(state.rankedItems.length);
      } else {
        dom.feedViewport.appendChild(fragment);
      }
      if (cardObserver) newCardEls.forEach((el) => cardObserver.observe(el));
      appended += freshItems.length;
    }

    // Strict single pass: once the cursor is exhausted, show the end card instead of repeating items.
    // User can explicitly tap "Volver a empezar" to start a fresh reshuffled pass.
    if (!state.hasMore || !state.nextCursor) {
      ensureEndCardMounted();
    } else {
      const staleEnd = dom.feedViewport?.querySelector('.swipe-card--end');
      if (staleEnd) staleEnd.remove();
      state.hasEndCard = false;
    }
    updateDesktopStageControls();
    updateBadgesAndMeta();
    updateAlgorithmSummary();
  } finally {
    if (seq === feedQuerySeq) {
      state.isLoadingPage = false;
    }
  }

  return appended > 0;
}

/**
 * Jumps directly to a specific article from Search or Saved,
 * cleanly appending it to the feed if it isn't in loaded pages yet.
 */
async function openItemInFeed(item, { isOutsideFilter = false } = {}) {
  if (!item?.id) return;
  registerLoadedItems([item]);
  let idx = state.rankedItems.findIndex((entry) => entry.id === item.id);

  if (idx === -1 && !isOutsideFilter) {
    // Load next pages if available to find it cleanly inside ranked order
    let safety = 0;
    while (idx === -1 && state.hasMore && safety < 8) {
      safety += 1;
      await maybeLoadNextPage();
      idx = state.rankedItems.findIndex((entry) => entry.id === item.id);
    }
  }

  if (idx === -1) {
    // Still not present (e.g. blocked or outside current filter): append it directly
    const emptyEl = dom.feedViewport.querySelector('.feed-empty-card');
    const wasEmpty = Boolean(emptyEl);
    if (emptyEl) emptyEl.remove();

    const enriched = {
      ...item,
      whyShown: item.whyShown || `Seleccionada desde tu búsqueda (${item.category_label})`
    };
    idx = state.rankedItems.length;
    state.rankedItems.push(enriched);
    const cardEl = buildSwipeCard(enriched, idx);
    const existingEnd = dom.feedViewport.querySelector('.swipe-card--end');
    if (existingEnd) {
      dom.feedViewport.insertBefore(cardEl, existingEnd);
      existingEnd.dataset.index = String(state.rankedItems.length);
    } else {
      dom.feedViewport.appendChild(cardEl);
    }
    if (wasEmpty || !cardObserver) {
      setupCardObserver();
    } else {
      cardObserver.observe(cardEl);
    }
    updateDesktopStageControls();
  } else if (isOutsideFilter && item._outsideFilterMeta) {
    const existingItem = state.rankedItems[idx];
    existingItem._outsideFilterMeta = item._outsideFilterMeta;
    const cardEl = dom.feedViewport.querySelector(`.swipe-card[data-index="${idx}"]`);
    if (cardEl && !cardEl.querySelector('.outside-filter-banner')) {
      const header = cardEl.querySelector('.card-header');
      if (header) {
        const outsideBanner = document.createElement('div');
        outsideBanner.className = 'outside-filter-banner';
        outsideBanner.setAttribute('role', 'status');
        outsideBanner.textContent = 'Fuera de tu filtro (campo al 0 %) — tu configuración no ha cambiado';
        header.prepend(outsideBanner);
      }
    }
    const oldSurf = cardEl ? state.studySurfaces.get(cardEl) : null;
    if (oldSurf?.root?.parentNode) {
      oldSurf.root.remove();
      state.studySurfaces.delete(cardEl);
      if (state.consumptionMode === 'text') {
        ensureStudySurfaceOnCard(cardEl, existingItem);
      }
    }
  }

  viewScrollPositions.delete('feed');
  feedReloadedWhileAway = false;
  switchView('feed');
  requestAnimationFrame(() => scrollToCardIndex(idx, false));

  // Refresh comment count when opened from Buscar (or stale cached item)
  fetch(`/api/comments/${encodeURIComponent(item.id)}?sort=recent`, { cache: 'no-store' })
    .then((r) => (r.ok ? r.json() : null))
    .then((d) => {
      if (!d || !Number.isFinite(Number(d.total_count))) return;
      const cnt = Number(d.total_count);
      const tItem = state.loadedItemsMap.get(item.id) || state.rankedItems.find((e) => e.id === item.id);
      if (tItem) tItem.comment_count = cnt;
      document.querySelectorAll(`.swipe-card[data-item-id="${CSS.escape(item.id)}"] .rail-btn--comment`).forEach((btn) => {
        const cap = btn.parentElement?.querySelector('.rail-label');
        if (cap) cap.textContent = cnt > 0 ? String(cnt) : 'Comentar';
      });
    })
    .catch(() => {});
}

function getHiddenMajorData() {
  const contentMode = normalizeContentMode(state.preferences?.content_mode);
  if (contentMode === 'curiosidades') {
    return { count: 0, stories: [], key: '' };
  }
  const meta = state.feedMeta;
  if (!meta || typeof meta !== 'object') {
    return { count: 0, stories: [], key: '' };
  }
  const normalized = normalizeHiddenMajorStories(meta.hidden_major_stories);
  const weights = state.preferences?.weights || {};
  const stories = normalized.filter((s) => Math.round(Number(weights[s.category] ?? 0)) === 0);
  if (stories.length === 0) {
    return { count: 0, stories: [], key: '' };
  }
  const rawCount = Number(meta.hidden_major_count);
  const count =
    stories.length === normalized.length && Number.isFinite(rawCount) && rawCount >= stories.length
      ? Math.trunc(rawCount)
      : stories.length;
  const newsRange = normalizeNewsRange(state.preferences?.news_range);
  const key = `${contentMode}:${newsRange}:${stories.map((s) => s.id).join(',')}`;
  return { count, stories, key };
}

function navigateToElegirFeed() {
  switchView('account');
  requestAnimationFrame(() => {
    document
      .getElementById('settings-feed-picker-card')
      ?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
}

async function openHiddenMajorStory(story) {
  if (!story?.id) return;
  const activeLevel = normalizeExplanationLevel(state.explanationLevel);
  const catLabel =
    story.category_label || CATEGORY_MAP[story.category]?.label || story.category || 'este campo';

  let resolvedItem =
    state.rankedItems.find((x) => x.id === story.id) ||
    state.loadedItemsMap.get(story.id) ||
    state.searchPool.find((x) => x.id === story.id) ||
    null;

  const hasCurrentLevel =
    resolvedItem &&
    normalizeExplanationLevel(resolvedItem.explanation_level || 'normal') === activeLevel &&
    (resolvedItem.explainer?.scenes?.length >= 3 || resolvedItem.study);

  if (!hasCurrentLevel) {
    showToast('Abriendo noticia destacada…', 1800);
    const fetched = await storage.fetchArticleById(story.id, {
      level: activeLevel,
      fallbackMeta: story
    });
    if (fetched) {
      resolvedItem = fetched;
    }
  }

  if (!resolvedItem) {
    showToast('No se pudo abrir esta noticia ahora mismo');
    return;
  }

  const enriched = {
    ...resolvedItem,
    importance_score: resolvedItem.importance_score ?? story.importance_score ?? 82,
    importance_tier: 'major',
    importance_reason: resolvedItem.importance_reason || story.importance_reason || '',
    _outsideFilterMeta: {
      category: story.category || resolvedItem.category,
      categoryLabel: catLabel
    },
    whyShown: `Fuera de tu filtro (${catLabel} al 0 %) — tu configuración no ha cambiado`
  };

  state.hiddenMajorExpanded = false;
  renderFeedHiddenMajorBar();
  await openItemInFeed(enriched, { isOutsideFilter: true });
}

function renderFeedHiddenMajorBar() {
  const bar = dom.feedHiddenMajorBar;
  if (!bar) return;

  const { count, stories, key } = getHiddenMajorData();
  const isDismissed = Boolean(key && state.hiddenMajorDismissedKey === key);

  if (stories.length === 0 || isDismissed) {
    bar.hidden = true;
    bar.replaceChildren();
    dom.feedFrame?.classList.remove('has-hidden-major-bar');
    return;
  }

  const top = stories[0];
  const pill = document.createElement('div');
  pill.className = `feed-hidden-major-pill${state.hiddenMajorExpanded ? ' is-expanded' : ''}`;

  const topRow = document.createElement('div');
  topRow.className = 'feed-hidden-major-pill__row';

  const dot = document.createElement('span');
  dot.className = 'feed-hidden-major-pill__dot';
  dot.setAttribute('aria-hidden', 'true');

  const textEl = document.createElement('p');
  textEl.className = 'feed-hidden-major-pill__text';
  const countPrefix =
    count === 1
      ? '1 noticia muy importante fuera de tu filtro'
      : `${count} noticias muy importantes fuera de tu filtro`;
  textEl.textContent = `${countPrefix} (${top.category_label} al 0 %): «${top.headline}»`;
  textEl.title = top.importance_reason
    ? `${top.headline} — ${top.importance_reason}`
    : top.headline;

  const actions = document.createElement('div');
  actions.className = 'feed-hidden-major-pill__actions';

  const viewBtn = document.createElement('button');
  viewBtn.type = 'button';
  viewBtn.className = 'feed-hidden-major-btn feed-hidden-major-btn--primary';
  viewBtn.textContent = 'Ver';
  viewBtn.setAttribute('aria-label', `Ver noticia: ${top.headline}`);
  viewBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    openHiddenMajorStory(top);
  });
  actions.appendChild(viewBtn);

  if (stories.length > 1) {
    const toggleBtn = document.createElement('button');
    toggleBtn.type = 'button';
    toggleBtn.className = 'feed-hidden-major-btn';
    toggleBtn.textContent = state.hiddenMajorExpanded ? 'Plegar' : `+${stories.length - 1}`;
    toggleBtn.setAttribute('aria-expanded', String(state.hiddenMajorExpanded));
    toggleBtn.setAttribute(
      'aria-label',
      state.hiddenMajorExpanded
        ? 'Plegar lista de noticias importantes fuera de tu filtro'
        : `Ver ${stories.length - 1} más fuera de tu filtro`
    );
    toggleBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      state.hiddenMajorExpanded = !state.hiddenMajorExpanded;
      renderFeedHiddenMajorBar();
    });
    actions.appendChild(toggleBtn);
  }

  const filterBtn = document.createElement('button');
  filterBtn.type = 'button';
  filterBtn.className = 'feed-hidden-major-btn';
  filterBtn.textContent = 'Elegir feed';
  filterBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    navigateToElegirFeed();
  });
  actions.appendChild(filterBtn);

  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'feed-hidden-major-close';
  closeBtn.textContent = '×';
  closeBtn.setAttribute('aria-label', 'Ocultar aviso');
  closeBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    state.hiddenMajorDismissedKey = key;
    state.hiddenMajorExpanded = false;
    renderFeedHiddenMajorBar();
  });
  actions.appendChild(closeBtn);

  topRow.append(dot, textEl, actions);
  pill.appendChild(topRow);

  if (state.hiddenMajorExpanded && stories.length > 1) {
    const list = document.createElement('ul');
    list.className = 'feed-hidden-major-list';
    stories.forEach((story) => {
      const li = document.createElement('li');
      li.className = 'feed-hidden-major-list__item';

      const info = document.createElement('div');
      info.className = 'feed-hidden-major-list__info';

      const metaLine = document.createElement('span');
      metaLine.className = 'feed-hidden-major-list__meta';
      const dateShort = formatShortDate(story.published_at);
      metaLine.textContent = dateShort
        ? `${story.category_label} (0 %) · ${dateShort}`
        : `${story.category_label} (0 %)`;

      const titleLine = document.createElement('span');
      titleLine.className = 'feed-hidden-major-list__headline';
      titleLine.textContent = `«${story.headline}»`;

      info.append(metaLine, titleLine);

      const itemBtn = document.createElement('button');
      itemBtn.type = 'button';
      itemBtn.className = 'feed-hidden-major-btn feed-hidden-major-btn--primary';
      itemBtn.textContent = 'Ver';
      itemBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        openHiddenMajorStory(story);
      });

      li.append(info, itemBtn);
      list.appendChild(li);
    });
    pill.appendChild(list);
  }

  bar.replaceChildren(pill);
  bar.hidden = false;
  dom.feedFrame?.classList.add('has-hidden-major-bar');
}

function renderFeedPickerHiddenMajorNotices() {
  const { count, stories } = getHiddenMajorData();

  // 1) Compact summary strip right under "Total: 100 %" in Ajustes -> Elegir feed
  const summaryHost = dom.feedPickerHiddenMajor || document.getElementById('feed-picker-hidden-major');
  if (summaryHost) {
    if (stories.length === 0) {
      summaryHost.hidden = true;
      summaryHost.replaceChildren();
    } else {
      summaryHost.replaceChildren();

      const head = document.createElement('div');
      head.className = 'feed-picker-hidden-major__head';
      const badge = document.createElement('span');
      badge.className = 'importance-pill importance-pill--major';
      badge.textContent = count === 1 ? '1 muy importante al 0 %' : `${count} muy importantes al 0 %`;
      const hint = document.createElement('span');
      hint.className = 'feed-picker-hidden-major__hint';
      hint.textContent = 'Tu filtro al 100 % sigue intacto';
      head.append(badge, hint);
      summaryHost.appendChild(head);

      const list = document.createElement('div');
      list.className = 'feed-picker-hidden-major__list';
      stories.forEach((story) => {
        const itemRow = document.createElement('div');
        itemRow.className = 'feed-picker-hidden-major__item';

        const text = document.createElement('span');
        text.className = 'feed-picker-hidden-major__text';
        const dateShort = formatShortDate(story.published_at);
        const datePart = dateShort ? ` (${dateShort})` : '';
        text.textContent = `Fuera por tu filtro (0 % · ${story.category_label}): «${story.headline}»${datePart}`;

        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'feed-picker-hidden-major__btn';
        btn.textContent = 'Ver';
        btn.addEventListener('click', () => {
          openHiddenMajorStory(story);
        });

        itemRow.append(text, btn);
        list.appendChild(itemRow);
      });
      summaryHost.appendChild(list);
      summaryHost.hidden = false;
    }
  }

  // 2) Contextual inline notice on each affected category row at 0 % inside Elegir feed
  const pickerSliders = document.getElementById('feed-picker-sliders');
  if (!pickerSliders) return;
  const byCategory = new Map();
  stories.forEach((story) => {
    if (!byCategory.has(story.category)) byCategory.set(story.category, []);
    byCategory.get(story.category).push(story);
  });

  pickerSliders.querySelectorAll('[data-weight-row]').forEach((row) => {
    const slug = row.dataset.weightRow;
    row.querySelector('.feed-picker-row__hidden-major')?.remove();
    const catStories = byCategory.get(slug);
    if (!catStories || catStories.length === 0) return;

    const topStory = catStories[0];
    const note = document.createElement('div');
    note.className = 'feed-picker-row__hidden-major';

    const dateShort = formatShortDate(topStory.published_at);
    const datePart = dateShort ? ` (${dateShort})` : '';
    const extraPart = catStories.length > 1 ? ` (+${catStories.length - 1})` : '';

    const txt = document.createElement('span');
    txt.className = 'feed-picker-row__hidden-major-text';
    txt.textContent = `Fuera por tu filtro (0 %): «${topStory.headline}»${datePart}${extraPart}`;

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'feed-picker-hidden-major__btn';
    btn.textContent = 'Ver';
    btn.addEventListener('click', () => {
      openHiddenMajorStory(topStory);
    });

    note.append(txt, btn);
    row.appendChild(note);
  });
}

/* ==========================================================================
   Card Interactions (Tap to Pause, Like, Dislike, Save, Share, Voice, Expand)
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
    state.rankedItems,
    state.preferences,
    state.interactions,
    { latestDate: state.latestDate, newsRange: state.preferences?.news_range }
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

async function handleLike(cardEl, item, btn, { onlyAdd = false } = {}) {
  if (!chatService?.getToken?.()) {
    showToast('Crea una cuenta gratis para dar me gusta');
    return;
  }
  const prev = state.interactions[item.id] || { liked: false, disliked: false, saved: false };
  if (onlyAdd && prev.liked) {
    // Double-tap on already liked piece NEVER removes the like!
    pulseButton(btn);
    return;
  }
  const nextLiked = onlyAdd ? true : !prev.liked;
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
  scheduleAccountSyncPush();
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

  await storage.savePreferences(state.preferences);
  await storage.saveInteraction(item.id, nextEntry, state.interactions);
  updateBadgesAndMeta();

  const nextIdx = state.activeCardIndex + 1;
  if (nextIdx < getTotalRenderedSlots()) {
    scrollToCardIndex(nextIdx, true);
  } else if (state.rankedItems.length > 0) {
    await maybeLoadNextPage();
    if (nextIdx < getTotalRenderedSlots()) {
      scrollToCardIndex(nextIdx, true);
    }
  }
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

  showToast(nextSaved ? 'Guardado en tu colección' : 'Quitado de guardados');
  savedDirty = true;
  await storage.saveInteraction(item.id, nextEntry, state.interactions);
  updateBadgesAndMeta();
}

async function handleShare(item) {
  openShareSheet(item);
}

async function handleNativeOrCopyShare(item, mode = 'native') {
  const url = safeUrl(item.source_url) || window.location.href;
  const shareText = `${item.headline} — ${stripTakeawayPrefix(item.takeaway)}`;

  if (mode === 'native' && typeof navigator.share === 'function') {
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

function handleVoiceToggle(fromTopHeader = false) {
  if (videoPlayer && videoPlayer.isActedStoryActive()) {
    const status = videoPlayer.getActedAudioStatus();
    if (status?.audioError && !status.muted) {
      videoPlayer.diagramPlayer.retryAudio();
      showToast('Reintentando cargar audio…');
      updateVoiceUI();
      return;
    }
    const nowMuted = videoPlayer.toggleActedAudio();
    showToast(nowMuted ? 'Sonido silenciado' : 'Voz natural activada');
    updateVoiceUI();
    return;
  }

  if (!voiceEngine.isSupported()) {
    showToast('Tu navegador no soporta voz en off automática');
    return;
  }

  const enabled =
    fromTopHeader && !voiceEngine.isEnabled()
      ? voiceEngine.unlockAndEnable()
      : voiceEngine.toggle();

  if (enabled) {
    showToast(`Voz activada (${voiceEngine.getVoiceName()})`);
  } else {
    showToast('Voz en off silenciada');
  }

  updateVoiceUI();
  videoPlayer.handleVoiceToggle(enabled);
}

async function restartFromBeginning() {
  state.sessionSeenIds.clear();
  await reloadFeedFromStart();
  showToast('Feed reiniciado desde el principio');
}

function bindFeedInteractions() {
  const handleScrollNearEnd = debounce(() => {
    if (state.currentView !== 'feed' || !state.hasMore || state.isLoadingPage) return;
    const vp = dom.feedViewport;
    if (!vp || vp.clientHeight <= 0) return;
    const approxIndex = Math.round(vp.scrollTop / vp.clientHeight);
    if (approxIndex >= state.rankedItems.length - 3) {
      maybeLoadNextPage();
    }
  }, 120);

  dom.feedViewport.addEventListener('scroll', handleScrollNearEnd, { passive: true });

  // Hold-to-2× speed gesture (280 ms press on video stage; cancelled on swipe or interactive buttons)
  let holdTimerId = null;
  let holdStartX = 0;
  let holdStartY = 0;
  let holdActive = false;
  let hold2xSuppressClick = false;

  const clearHoldTimer = () => {
    if (holdTimerId) {
      clearTimeout(holdTimerId);
      holdTimerId = null;
    }
  };
  const endHoldSpeed = () => {
    clearHoldTimer();
    if (holdActive) {
      holdActive = false;
      videoPlayer.setHoldSpeedActive(false);
      hold2xSuppressClick = true;
      setTimeout(() => {
        hold2xSuppressClick = false;
      }, 220);
    }
  };

  dom.feedViewport.addEventListener(
    'pointerdown',
    (ev) => {
      if (ev.button > 0) return;
      const cardEl = ev.target.closest('.swipe-card');
      if (!cardEl || cardEl.dataset.endCard === 'true') return;
      if (cardEl.classList.contains('is-text-mode') || cardEl.classList.contains('is-paused')) return;
      if (
        ev.target.closest('button') ||
        ev.target.closest('a') ||
        ev.target.closest('.card-action-rail') ||
        ev.target.closest('.acted-progress-bar') ||
        ev.target.closest('.diag-interactive') ||
        ev.target.closest('.diag-detail-pill') ||
        ev.target.closest('.study-surface') ||
        ev.target.closest('.card-meta')
      ) {
        return;
      }
      holdStartX = ev.clientX;
      holdStartY = ev.clientY;
      clearHoldTimer();
      holdTimerId = setTimeout(() => {
        holdTimerId = null;
        if (videoPlayer.activeCard === cardEl && !videoPlayer.isPaused && !cardEl.classList.contains('is-text-mode')) {
          holdActive = true;
          videoPlayer.setHoldSpeedActive(true);
        }
      }, 280);
    },
    { passive: true }
  );

  dom.feedViewport.addEventListener(
    'pointermove',
    (ev) => {
      if (!holdTimerId && !holdActive) return;
      const dx = ev.clientX - holdStartX;
      const dy = ev.clientY - holdStartY;
      if (Math.hypot(dx, dy) > 10) {
        if (holdTimerId) clearHoldTimer();
        if (holdActive && Math.hypot(dx, dy) > 28) endHoldSpeed();
      }
    },
    { passive: true }
  );

  dom.feedViewport.addEventListener('pointerup', endHoldSpeed, { passive: true });
  dom.feedViewport.addEventListener('pointercancel', endHoldSpeed, { passive: true });
  window.addEventListener('blur', endHoldSpeed);

  dom.feedViewport.addEventListener('click', (event) => {
    if (hold2xSuppressClick) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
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
          const vo = getActiveVoiceOverride();
          videoPlayer.playCard(cardEl, item, {
            voiceOverride: vo,
            strictVoice: Boolean(vo),
            level: state.explanationLevel
          });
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
        const vo = getActiveVoiceOverride();
        videoPlayer.playCard(cardEl, item, {
          voiceOverride: vo,
          strictVoice: Boolean(vo),
          level: state.explanationLevel
        });
      }
      if (beatNavBtn.dataset.beatNav === 'prev') {
        videoPlayer.prevStep();
      } else {
        videoPlayer.nextStep();
      }
      return;
    }

    // 3. Action buttons (like, dislike, save, share, voice, expand, replay)
    const actionBtn = event.target.closest('[data-action]');
    if (actionBtn) {
      event.stopPropagation();
      const action = actionBtn.dataset.action;
      if (action === 'like') handleLike(cardEl, item, actionBtn);
      else if (action === 'comment') {
        if (videoPlayer && typeof videoPlayer.pause === 'function') videoPlayer.pause();
        if (commentsSheet) commentsSheet.open(item);
      }
      else if (action === 'dislike') handleDislike(cardEl, item, actionBtn);
      else if (action === 'save') handleSave(item, actionBtn);
      else if (action === 'share') handleShare(item);
      else if (action === 'voice') handleVoiceToggle(false);
      else if (action === 'play-resume') {
        const voiceOverride = getActiveVoiceOverride();
        const cardIdx = Number(cardEl.dataset.index);
        if (videoPlayer.activeCard !== cardEl) {
          videoPlayer.playCard(cardEl, item, {
            startSceneIndex: state.cardStepMemory.get(item.id) || 0,
            nextItem: null,
            voiceOverride,
            strictVoice: Boolean(voiceOverride),
            level: state.explanationLevel
          });
          if (Number.isFinite(cardIdx)) preloadAdjacentCardPreviews(cardIdx);
        }
        videoPlayer.resume();
        updateVoiceUI();
      } else if (action === 'topic-sheet') openTopicSheet(item);
      else if (action === 'cycle-level') {
        cycleExplanationLevel();
      } else if (action === 'open-politics-contrast') {
        setConsumptionMode('text', { persist: true, fromCardEl: cardEl, targetStep: 0 });
        requestAnimationFrame(() => {
          const surf = state.studySurfaces.get(cardEl);
          if (surf?.scroller) surf.scroller.scrollTop = 0;
        });
      } else if (action === 'toggle-mode') {
        const nextMode = cardEl.classList.contains('is-text-mode') ? 'video' : 'text';
        setConsumptionMode(nextMode, { persist: true, fromCardEl: cardEl });
      } else if (action === 'toggle-simple') {
        openSimpleOverlay(item);
      } else if (action === 'expand') {
        if (item.image?.url) {
          mediaLightbox.open(item.image, actionBtn);
        } else {
          showToast('Esta tarjeta no tiene ilustración ampliable');
        }
      } else if (action === 'replay') {
        const inlineBtn = cardEl.querySelector('.card-story-replay-inline');
        if (inlineBtn) inlineBtn.classList.remove('is-highlighted');
        videoPlayer.goToStep(0);
      }
      return;
    }

    // 4. Ignore clicks inside interactive media, 2D diagram nodes, study surface, reveal pill or external links
    if (
      cardEl.classList.contains('is-text-mode') ||
      videoPlayer.shouldIgnoreCardClick() ||
      event.target.closest('a') ||
      event.target.closest('.study-surface') ||
      event.target.closest('.acted-progress-bar') ||
      event.target.closest('.diag-interactive') ||
      event.target.closest('.diag-detail-pill') ||
      event.target.closest('.outside-filter-banner') ||
      event.target.closest('.card-simple-banner') ||
      event.target.closest('.card-reveal') ||
      event.target.closest('.media-hotspot') ||
      event.target.closest('.media-hotspot-card') ||
      event.target.closest('.compare-slider') ||
      event.target.closest('.compare-readout')
    ) {
      return;
    }

    // 5. Center tap / Double-tap anywhere else -> Double-tap = LIKE (with animated coral heart, never unlikes!), Single-tap = pause / resume
    const nowTap = Date.now();
    if (lastFeedTap.id === item.id && nowTap - lastFeedTap.time < 320) {
      clearTimeout(feedSingleTapTimer);
      feedSingleTapTimer = null;
      lastFeedTap = { id: '', time: 0 };
      spawnDoubleTapHeart(cardEl, event.clientX, event.clientY);
      const likeBtn = cardEl.querySelector('[data-action="like"]');
      if (likeBtn) handleLike(cardEl, item, likeBtn, { onlyAdd: true });
      return;
    }
    lastFeedTap = { id: item.id, time: nowTap };
    clearTimeout(feedSingleTapTimer);
    feedSingleTapTimer = setTimeout(() => {
      feedSingleTapTimer = null;
      if (videoPlayer.activeCard !== cardEl) {
        const vo = getActiveVoiceOverride();
        videoPlayer.playCard(cardEl, item, {
          voiceOverride: vo,
          strictVoice: Boolean(vo),
          level: state.explanationLevel
        });
        return;
      }
      const paused = videoPlayer.togglePause();
      triggerTapFeedback(cardEl, paused);
    }, 240);
  });
}

/* ==========================================================================
   View 2: "Buscar" (Live Search + 16 Category Pills -> Jump into Inicio)
   ========================================================================== */

async function ensureSearchPoolAndRender() {
  renderSearchCategoryChips();
  renderSearchResults();

  if (!state.searchArchiveLoaded) {
    const allItems = await storage.loadAllSearchableItems();
    state.searchArchiveLoaded = true;
    state.searchPool = allItems;
    renderSearchResults();
  }
}

function getSearchPool() {
  if (state.searchPool.length > 0) return state.searchPool;
  return state.rawItems;
}

function renderSearchCategoryChips() {
  if (!dom.searchCategoryChips) return;
  dom.searchCategoryChips.replaceChildren();

  const chips = [{ slug: 'all', label: `Todos (${CATEGORIES.length})` }];
  CATEGORIES.forEach((cat) => {
    chips.push({ slug: cat.slug, label: cat.label });
  });

  chips.forEach((c) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `filter-chip${state.searchCategory === c.slug ? ' is-active' : ''}`;
    btn.setAttribute('role', 'tab');
    btn.setAttribute('aria-selected', String(state.searchCategory === c.slug));
    btn.textContent = c.label;
    btn.addEventListener('click', () => {
      state.searchCategory = c.slug;
      renderSearchCategoryChips();
      renderSearchResults();
    });
    dom.searchCategoryChips.appendChild(btn);
  });
}

function renderSearchResults() {
  if (!dom.searchResultsList) return;
  const pool = getSearchPool();
  const query = normalizeText(state.searchQuery);

  if (dom.btnSearchClear) {
    dom.btnSearchClear.hidden = !state.searchQuery;
  }

  const matches = pool.filter((item) => {
    if (state.searchCategory !== 'all' && item.category !== state.searchCategory) {
      return false;
    }
    if (!query) return true;
    const hay = normalizeText(
      [
        item.headline,
        item.category_label,
        item.takeaway,
        item.source_name,
        ...(item.summary_beats || []),
        ...(item.tags || [])
      ].join(' ')
    );
    return hay.includes(query);
  });

  if (dom.searchStatusText) {
    const catName =
      state.searchCategory === 'all'
        ? ''
        : ` en ${CATEGORY_MAP[state.searchCategory]?.label || state.searchCategory}`;
    dom.searchStatusText.textContent = query
      ? `${matches.length} resultados para «${state.searchQuery.trim()}»${catName}`
      : `${matches.length} piezas disponibles${catName}`;
  }

  dom.searchResultsList.replaceChildren();

  if (matches.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'empty-state';
    const title = document.createElement('h2');
    title.textContent = 'Sin coincidencias';
    const desc = document.createElement('p');
    desc.textContent =
      `Prueba con otra palabra clave o explora otra de las ${CATEGORIES.length} categorías.`;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn btn-primary btn-sm';
    btn.textContent = 'Mostrar todo';
    btn.addEventListener('click', () => {
      state.searchQuery = '';
      state.searchCategory = 'all';
      if (dom.inputSearchQuery) dom.inputSearchQuery.value = '';
      renderSearchCategoryChips();
      renderSearchResults();
    });
    empty.append(title, desc, btn);
    dom.searchResultsList.appendChild(empty);
    return;
  }

  const fragment = document.createDocumentFragment();
  matches.forEach((item) => {
    const card = document.createElement('button');
    card.type = 'button';
    card.className = `search-result-card cat-${item.category}`;
    card.dataset.category = item.category;

    const accentBar = document.createElement('span');
    accentBar.className = 'search-result-card__accent';
    accentBar.setAttribute('aria-hidden', 'true');

    const body = document.createElement('div');
    body.className = 'search-result-card__body';

    const meta = document.createElement('div');
    meta.className = 'search-result-card__meta';

    const catPill = document.createElement('span');
    catPill.className = 'category-pill category-pill--light';
    catPill.textContent =
      item.category_label || CATEGORY_MAP[item.category]?.label || item.category;
    meta.appendChild(catPill);

    if (item.explainer && Array.isArray(item.explainer.scenes) && item.explainer.scenes.length >= 3) {
      const b2d = document.createElement('span');
      b2d.className = 'dual-mode-badge';
      b2d.textContent = 'Gráficas + Texto';
      meta.appendChild(b2d);
    }

    const title = document.createElement('h3');
    title.className = 'search-result-card__title';
    title.textContent = item.headline;

    const foot = document.createElement('span');
    foot.className = 'search-result-card__source';
    const pubDate = formatShortDate(item.published_at);
    foot.textContent = pubDate ? `${item.source_name} · ${pubDate}` : item.source_name;

    body.append(meta, title, foot);
    card.append(accentBar, body);

    card.addEventListener('click', () => {
      openItemInFeed(item);
    });

    fragment.appendChild(card);
  });

  dom.searchResultsList.appendChild(fragment);
}

function bindSearchControls() {
  dom.inputSearchQuery?.addEventListener('input', () => {
    state.searchQuery = dom.inputSearchQuery.value || '';
    ensureSearchPoolAndRender();
  });

  dom.btnSearchClear?.addEventListener('click', () => {
    state.searchQuery = '';
    if (dom.inputSearchQuery) {
      dom.inputSearchQuery.value = '';
      dom.inputSearchQuery.focus();
    }
    renderSearchResults();
  });
}

/* ==========================================================================
   View 3: "Guardados"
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

  const withSaved = [];
  const withoutSaved = [];
  CATEGORIES.forEach((cat) => {
    const count = allSaved.filter((i) => i.category === cat.slug).length;
    const entry = {
      slug: cat.slug,
      label: count > 0 ? `${cat.label} (${count})` : cat.label
    };
    if (count > 0) withSaved.push(entry);
    else withoutSaved.push(entry);
  });

  [...filters, ...withSaved, ...withoutSaved].forEach((f) => {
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
        ? 'Aún no tienes piezas guardadas'
        : 'No hay guardados en esta categoría';

    const desc = document.createElement('p');
    desc.textContent =
      allSaved.length === 0
        ? 'Pulsa el marcador en cualquier tarjeta de Inicio para consultar sus claves cuando quieras.'
        : 'Prueba con otro filtro o guarda nuevas piezas desde Inicio.';

    const cta = document.createElement('button');
    cta.type = 'button';
    cta.className = 'btn btn-primary btn-sm';
    cta.textContent = allSaved.length === 0 ? 'Explorar Inicio' : 'Ver todas las guardadas';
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
    pill.className = 'category-pill category-pill--light';
    pill.textContent =
      item.category_label || CATEGORY_MAP[item.category]?.label || item.category;

    const date = document.createElement('span');
    date.className = 'panel-date';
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
    playBtn.textContent = 'Reproducir en Inicio';
    playBtn.addEventListener('click', () => {
      openItemInFeed(item);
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
   View 4: "Mi algoritmo" (6 Quick Modes + 16 Warm Sliders)
   ========================================================================== */

const syncSliderChangesDebounced = debounce(async () => {
  await storage.savePreferences(state.preferences);
  await reloadFeedFromStart();
}, 240);

function updateAlgorithmSummary() {
  const visible = state.rankedItems.length;
  const totalArchive = getTotalArchiveCount();
  const top = getTopCategory(state.preferences.weights);

  if (dom.algoVisibleSummary) {
    const blockedText =
      state.blockedCount > 0 ? ` · ${state.blockedCount} bloqueadas` : '';
    dom.algoVisibleSummary.textContent = `${visible} cargadas (${totalArchive} disponibles)${blockedText}`;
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

function syncAllWeightSlidersInPlace(weights) {
  const sum = Object.values(weights || {}).reduce((a, b) => a + (Number(b) || 0), 0);
  const totalEl = document.getElementById('feed-picker-total');
  if (totalEl) totalEl.textContent = `Total: ${Math.round(sum)} %`;

  CATEGORIES.forEach((cat) => {
    const val = Math.round(clamp(weights?.[cat.slug] ?? 0, 0, 100));
    document.querySelectorAll(`[data-weight-slider="${cat.slug}"]`).forEach((inp) => {
      if (Number(inp.value) !== val) inp.value = String(val);
      inp.style.setProperty('--val-pct', `${val}%`);
    });
    document.querySelectorAll(`[data-weight-value="${cat.slug}"]`).forEach((sp) => {
      sp.textContent = `${val} %`;
    });
    document.querySelectorAll(`[data-weight-row="${cat.slug}"]`).forEach((row) => {
      row.classList.toggle('is-active-field', val > 0);
      row.classList.toggle('is-zero-field', val === 0);
    });
  });
  renderFeedPickerHiddenMajorNotices();
  renderFeedHiddenMajorBar();
}

function getActivePoliticsTypes() {
  const list = Array.isArray(state.preferences?.politics_types)
    ? state.preferences.politics_types
    : ALL_POLITICS_TYPE_SLUGS;
  return list.length > 0 ? list : [...ALL_POLITICS_TYPE_SLUGS];
}

function syncPoliticsTypesUI() {
  const active = getActivePoliticsTypes();
  const activeSet = new Set(active);
  const total = POLITICS_TYPES.length;
  const allSelected = activeSet.size >= total;

  document.querySelectorAll('[data-politics-count]').forEach((el) => {
    el.textContent = `Tipos de Política (${activeSet.size}/${total})`;
  });
  document.querySelectorAll('[data-politics-type]').forEach((btn) => {
    const slug = btn.dataset.politicsType;
    const isSelected = activeSet.has(slug);
    btn.classList.toggle('is-selected', isSelected);
    btn.setAttribute('aria-pressed', String(isSelected));
  });
  document.querySelectorAll('[data-politics-all]').forEach((btn) => {
    btn.classList.toggle('is-active', allSelected);
    btn.disabled = allSelected;
  });
}

function handleTogglePoliticsType(slug) {
  const current = getActivePoliticsTypes();
  const currentSet = new Set(current);
  let next;
  let restoredAll = false;

  if (currentSet.has(slug)) {
    currentSet.delete(slug);
    if (currentSet.size === 0) {
      next = [...ALL_POLITICS_TYPE_SLUGS];
      restoredAll = true;
    } else {
      next = POLITICS_TYPES.map((t) => t.slug).filter((s) => currentSet.has(s));
    }
  } else {
    currentSet.add(slug);
    next = POLITICS_TYPES.map((t) => t.slug).filter((s) => currentSet.has(s));
  }

  state.preferences = {
    ...state.preferences,
    politics_types: next
  };
  syncPoliticsTypesUI();
  syncSliderChangesDebounced();

  if (restoredAll) {
    showToast(`Política: todos los tipos activos (${POLITICS_TYPES.length}/${POLITICS_TYPES.length})`);
  }
}

function handleSelectAllPoliticsTypes() {
  state.preferences = {
    ...state.preferences,
    politics_types: [...ALL_POLITICS_TYPE_SLUGS]
  };
  syncPoliticsTypesUI();
  syncSliderChangesDebounced();
  showToast(`Política: todos los tipos activos (${POLITICS_TYPES.length}/${POLITICS_TYPES.length})`);
}

function buildPoliticsSubmenuElement(idPrefix) {
  const active = getActivePoliticsTypes();
  const activeSet = new Set(active);
  const total = POLITICS_TYPES.length;
  const panelId = `${idPrefix}-politics-types-panel`;

  const wrap = document.createElement('div');
  wrap.className = 'politics-submenu';

  const toggleBtn = document.createElement('button');
  toggleBtn.type = 'button';
  toggleBtn.className = 'politics-submenu-toggle';
  toggleBtn.setAttribute('aria-expanded', 'false');
  toggleBtn.setAttribute('aria-controls', panelId);

  const countSpan = document.createElement('span');
  countSpan.className = 'politics-submenu-toggle__count';
  countSpan.dataset.politicsCount = '1';
  countSpan.textContent = `Tipos de Política (${activeSet.size}/${total})`;

  const chevron = document.createElement('span');
  chevron.className = 'politics-submenu-toggle__chevron';
  chevron.setAttribute('aria-hidden', 'true');
  chevron.textContent = '▾';

  toggleBtn.append(countSpan, chevron);

  const panel = document.createElement('div');
  panel.className = 'politics-submenu-panel';
  panel.id = panelId;
  panel.hidden = true;

  toggleBtn.addEventListener('click', () => {
    const willOpen = panel.hidden;
    panel.hidden = !willOpen;
    toggleBtn.classList.toggle('is-open', willOpen);
    toggleBtn.setAttribute('aria-expanded', String(willOpen));
  });

  const panelHead = document.createElement('div');
  panelHead.className = 'politics-submenu-head';

  const hint = document.createElement('span');
  hint.className = 'politics-submenu-hint';
  hint.textContent = 'Elige qué subtipos ver en Política';

  const allBtn = document.createElement('button');
  allBtn.type = 'button';
  allBtn.className = `politics-submenu-all${activeSet.size >= total ? ' is-active' : ''}`;
  allBtn.dataset.politicsAll = '1';
  allBtn.textContent = 'Todos';
  allBtn.disabled = activeSet.size >= total;
  allBtn.addEventListener('click', handleSelectAllPoliticsTypes);

  panelHead.append(hint, allBtn);

  const chipsWrap = document.createElement('div');
  chipsWrap.className = 'politics-type-chips';
  chipsWrap.setAttribute('role', 'group');
  chipsWrap.setAttribute('aria-label', 'Subtipos de Política');

  POLITICS_TYPES.forEach((pType) => {
    const chip = document.createElement('button');
    chip.type = 'button';
    const selected = activeSet.has(pType.slug);
    chip.className = `politics-type-chip${selected ? ' is-selected' : ''}`;
    chip.dataset.politicsType = pType.slug;
    chip.setAttribute('aria-pressed', String(selected));
    chip.textContent = pType.label;
    chip.addEventListener('click', () => handleTogglePoliticsType(pType.slug));
    chipsWrap.appendChild(chip);
  });

  panel.append(panelHead, chipsWrap);
  wrap.append(toggleBtn, panel);
  return wrap;
}

function buildRebalancingSliderRow(cat, val, idPrefix) {
  const row = document.createElement('div');
  row.className = `slider-row feed-picker-row cat-${cat.slug}${val > 0 ? ' is-active-field' : ' is-zero-field'}`;
  row.dataset.category = cat.slug;
  row.dataset.weightRow = cat.slug;

  const top = document.createElement('div');
  top.className = 'slider-row__top';

  const label = document.createElement('label');
  label.className = 'slider-row__label';
  label.htmlFor = `${idPrefix}-${cat.slug}`;

  const dot = document.createElement('span');
  dot.className = 'slider-dot';
  dot.setAttribute('aria-hidden', 'true');

  const labelText = document.createElement('span');
  labelText.textContent = cat.label;
  label.append(dot, labelText);

  const rightGroup = document.createElement('div');
  rightGroup.className = 'feed-picker-row__right';

  const valSpan = document.createElement('span');
  valSpan.className = 'slider-row__value';
  valSpan.dataset.weightValue = cat.slug;
  valSpan.textContent = `${val} %`;

  const onlyBtn = document.createElement('button');
  onlyBtn.type = 'button';
  onlyBtn.className = 'feed-picker-quick-btn';
  onlyBtn.textContent = '100 %';
  onlyBtn.title = `Ver solo ${cat.label} al 100 %`;
  onlyBtn.addEventListener('click', () => {
    state.preferences = {
      ...state.preferences,
      active_mode: 'personalizado',
      weights: setSingleCategoryWeight(cat.slug)
    };
    syncAllWeightSlidersInPlace(state.preferences.weights);
    updateAlgorithmSummary();
    syncSliderChangesDebounced();
  });

  const zeroBtn = document.createElement('button');
  zeroBtn.type = 'button';
  zeroBtn.className = 'feed-picker-quick-btn is-muted';
  zeroBtn.textContent = '0 %';
  zeroBtn.title = `Quitar ${cat.label} del feed`;
  zeroBtn.addEventListener('click', () => {
    const nextW = rebalanceWeightsTo100(state.preferences.weights, cat.slug, 0);
    state.preferences = {
      ...state.preferences,
      active_mode: 'personalizado',
      weights: nextW
    };
    syncAllWeightSlidersInPlace(state.preferences.weights);
    updateAlgorithmSummary();
    syncSliderChangesDebounced();
  });

  rightGroup.append(valSpan, onlyBtn, zeroBtn);
  top.append(label, rightGroup);

  const input = document.createElement('input');
  input.type = 'range';
  input.id = `${idPrefix}-${cat.slug}`;
  input.className = 'algo-range';
  input.dataset.weightSlider = cat.slug;
  input.min = '0';
  input.max = '100';
  input.step = '1';
  input.value = String(val);
  input.style.setProperty('--val-pct', `${val}%`);

  input.addEventListener('input', () => {
    const nextWeights = rebalanceWeightsTo100(state.preferences.weights, cat.slug, Number(input.value));
    state.preferences = {
      ...state.preferences,
      active_mode: 'personalizado',
      weights: nextWeights
    };
    syncAllWeightSlidersInPlace(nextWeights);
    dom.algoModesGrid?.querySelectorAll('.mode-btn').forEach((b) => {
      b.classList.remove('is-active');
      b.setAttribute('aria-pressed', 'false');
    });
    updateAlgorithmSummary();
    syncSliderChangesDebounced();
  });

  row.append(top, input);
  if (cat.slug === 'politica') {
    row.appendChild(buildPoliticsSubmenuElement(idPrefix));
  }
  return row;
}

function renderFeedPickerSliders() {
  const container = document.getElementById('feed-picker-sliders');
  if (!container) return;
  const norm = normalizeWeightsTo100(state.preferences.weights);
  state.preferences.weights = norm;
  container.replaceChildren();
  CATEGORIES.forEach((cat) => {
    container.appendChild(buildRebalancingSliderRow(cat, norm[cat.slug] ?? 0, 'feed-slider'));
  });
  const totalEl = document.getElementById('feed-picker-total');
  if (totalEl) totalEl.textContent = 'Total: 100 %';
  renderFeedPickerHiddenMajorNotices();

  const eqBtn = document.getElementById('btn-feed-equalize');
  if (eqBtn && !eqBtn.dataset.bound) {
    eqBtn.dataset.bound = '1';
    eqBtn.addEventListener('click', () => {
      state.preferences = {
        ...state.preferences,
        active_mode: 'equilibrado',
        weights: equalizeAllWeights()
      };
      syncAllWeightSlidersInPlace(state.preferences.weights);
      updateAlgorithmSummary();
      syncSliderChangesDebounced();
    });
  }
  const clearOthersBtn = document.getElementById('btn-feed-clear-others');
  if (clearOthersBtn && !clearOthersBtn.dataset.bound) {
    clearOthersBtn.dataset.bound = '1';
    clearOthersBtn.addEventListener('click', () => {
      const top = getTopCategory(state.preferences.weights);
      state.preferences = {
        ...state.preferences,
        active_mode: 'personalizado',
        weights: setSingleCategoryWeight(top.category.slug)
      };
      syncAllWeightSlidersInPlace(state.preferences.weights);
      updateAlgorithmSummary();
      syncSliderChangesDebounced();
    });
  }
}

function renderCategorySliders() {
  const query = normalizeText(state.categorySearch);
  const filteredCats = query
    ? CATEGORIES.filter(
        (cat) =>
          normalizeText(cat.label).includes(query) ||
          normalizeText(cat.slug).includes(query) ||
          normalizeText(cat.description).includes(query)
      )
    : CATEGORIES;

  const norm = normalizeWeightsTo100(state.preferences.weights);
  state.preferences.weights = norm;
  dom.algoSlidersList.replaceChildren();

  if (filteredCats.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'tag-chips__empty';
    empty.textContent = 'Ningún tema coincide con esa búsqueda.';
    dom.algoSlidersList.appendChild(empty);
    return;
  }

  filteredCats.forEach((cat) => {
    dom.algoSlidersList.appendChild(buildRebalancingSliderRow(cat, norm[cat.slug] ?? 0, 'slider'));
  });
}

function renderAlgorithmView() {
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
      await reloadFeedFromStart();
      renderAlgorithmView();
      showToast(`${mode.name} activado · Feed reordenado`);
    });

    dom.algoModesGrid.appendChild(btn);
  });

  renderCategorySliders();

  renderTagChips(dom.listCustomTopics, state.preferences.custom_topics, {
    blocked: false,
    onRemove: async (word) => {
      state.preferences = {
        ...state.preferences,
        custom_topics: state.preferences.custom_topics.filter((t) => t !== word)
      };
      await storage.savePreferences(state.preferences);
      await reloadFeedFromStart();
      renderAlgorithmView();
      showToast(`Tema «${word}» eliminado`);
    }
  });

  renderTagChips(dom.listBlockedWords, state.preferences.blocked_words, {
    blocked: true,
    onRemove: async (word) => {
      state.preferences = {
        ...state.preferences,
        blocked_words: state.preferences.blocked_words.filter((w) => w !== word)
      };
      await storage.savePreferences(state.preferences);
      await reloadFeedFromStart();
      renderAlgorithmView();
      showToast(`Bloqueo «${word}» eliminado`);
    }
  });

  updateAlgorithmSummary();
}

function bindAlgorithmForms() {
  dom.inputFilterCategories?.addEventListener('input', () => {
    state.categorySearch = dom.inputFilterCategories.value || '';
    renderCategorySliders();
  });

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
    await reloadFeedFromStart();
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
    await reloadFeedFromStart();
    renderAlgorithmView();
    showToast(`Palabra bloqueada: «${raw}»`);
  });

  dom.btnResetAlgorithm.addEventListener('click', async () => {
    state.preferences = createDefaultPreferences();
    state.categorySearch = '';
    if (dom.inputFilterCategories) dom.inputFilterCategories.value = '';
    await storage.savePreferences(state.preferences);
    await reloadFeedFromStart();
    renderAlgorithmView();
    syncPoliticsTypesUI();
    syncContentModeUI();
    showToast('Algoritmo restablecido a valores equilibrados');
  });

  dom.btnAlgoGoFeed.addEventListener('click', () => {
    switchView('feed');
  });
}

/* ==========================================================================
   View 5: "Cuenta" (Appearance, Account Switch, Upcoming Features & PWA)
   ========================================================================== */

function syncAccountModeBadge(userOverride) {
  if (!dom.accountModeBadge) return;
  const user = userOverride !== undefined ? userOverride : chatService?.getUser?.();
  if (user?.username) {
    dom.accountModeBadge.textContent = `@${user.username}`;
    dom.accountModeBadge.classList.add('status-pill--success');
  } else {
    dom.accountModeBadge.textContent = 'Sin sesión';
    dom.accountModeBadge.classList.remove('status-pill--success');
  }
}

function renderAccountView() {
  syncContentModeUI({ animate: false });
  syncModeAndLevelUI();
  renderFeedPickerSliders();
  renderSavedFlashcardsSummary();
  renderInstallGuide();
  renderAccountSwitchCard();
  syncAccountModeBadge();
  refreshByokStatus();
}

/* ==========================================================================
   Swipe v13.2 — Native Mobile Swipe Gestures
   1) Horizontal swipe / drag on bottom .mobile-nav with Liquid Glass pill
   2) Swipe UP on .feed-top-bar -> collapses into Dynamic Island `+` button
   3) Swipe UP / sideways on Ajustes sticky .panel-header -> hides (no island)
   ========================================================================== */

function bindMobileNavSwipeGesture() {
  const nav = document.querySelector('.mobile-nav');
  if (!nav) return;
  const items = Array.from(nav.querySelectorAll('.mobile-nav__item'));
  if (!items.length) return;

  let active = false;
  let draggingPill = false;
  let pointerId = null;
  let startX = 0;
  let startY = 0;
  let lastHoverBtn = null;
  let suppressClickUntil = 0;

  const findBtnAtX = (clientX) => {
    for (const btn of items) {
      const r = btn.getBoundingClientRect();
      if (clientX >= r.left && clientX <= r.right) return btn;
    }
    if (clientX < items[0].getBoundingClientRect().left) return items[0];
    return items[items.length - 1];
  };

  nav.addEventListener(
    'click',
    (ev) => {
      if (Date.now() < suppressClickUntil) {
        ev.preventDefault();
        ev.stopPropagation();
      }
    },
    true
  );

  nav.addEventListener('pointerdown', (ev) => {
    if (ev.button > 0) return;
    active = true;
    draggingPill = false;
    pointerId = ev.pointerId;
    startX = ev.clientX;
    startY = ev.clientY;
    lastHoverBtn = ev.target.closest('.mobile-nav__item');
  });

  nav.addEventListener('pointermove', (ev) => {
    if (!active || ev.pointerId !== pointerId) return;
    const dx = ev.clientX - startX;
    const dy = ev.clientY - startY;
    if (!draggingPill && Math.abs(dx) > 10 && Math.abs(dx) > Math.abs(dy) * 1.15) {
      const startedOnActive = Boolean(lastHoverBtn && lastHoverBtn.classList.contains('is-active'));
      if (startedOnActive) {
        draggingPill = true;
        try { nav.setPointerCapture(ev.pointerId); } catch {}
      }
    }
    if (draggingPill) {
      const hoverBtn = findBtnAtX(ev.clientX);
      if (hoverBtn && hoverBtn !== lastHoverBtn) {
        lastHoverBtn = hoverBtn;
        mobileNavPill?.setDragTarget(hoverBtn, 1.14);
      } else if (hoverBtn) {
        mobileNavPill?.setDragTarget(hoverBtn, 1.12);
      }
    }
  });

  const finish = (ev) => {
    if (!active || ev.pointerId !== pointerId) return;
    active = false;
    const dx = ev.clientX - startX;
    const dy = ev.clientY - startY;
    if (draggingPill) {
      draggingPill = false;
      try { nav.releasePointerCapture(ev.pointerId); } catch {}
      const targetBtn = findBtnAtX(ev.clientX);
      const targetNav = targetBtn?.dataset?.nav;
      suppressClickUntil = Date.now() + 240;
      if (targetNav && targetNav !== state.currentView) {
        switchView(targetNav, { focusSearch: targetNav === 'search' });
      } else {
        mobileNavPill?.clearDrag({ animate: true });
      }
      return;
    }

    if (Math.abs(dx) >= 28 && Math.abs(dx) > Math.abs(dy) * 1.15) {
      suppressClickUntil = Date.now() + 240;
      const curView = state.currentView === 'algorithm'
        ? 'account'
        : state.currentView === 'profile'
          ? 'community'
          : state.currentView;
      const curIdx = MOBILE_NAV_ORDER.indexOf(curView);
      if (curIdx === -1) return;
      // Right-to-left (dx < 0) advances; left-to-right (dx > 0) goes back
      const nextIdx = dx < 0 ? curIdx + 1 : curIdx - 1;
      if (nextIdx < 0 || nextIdx >= MOBILE_NAV_ORDER.length) {
        mobileNavPill?.bounceEdge(dx < 0 ? 1 : -1);
        return;
      }
      const nextNav = MOBILE_NAV_ORDER[nextIdx];
      switchView(nextNav, { focusSearch: nextNav === 'search' });
    }
  };

  nav.addEventListener('pointerup', finish);
  nav.addEventListener('pointercancel', finish);
}

function bindFeedTopBarGesture() {
  const topBar = document.querySelector('.feed-top-bar');
  const feedFrame = dom.feedFrame || document.querySelector('.feed-frame');
  const islandBtn = document.getElementById('btn-feed-header-island');
  if (!topBar || !feedFrame || !islandBtn) return;

  let active = false;
  let dragging = false;
  let pointerId = null;
  let startX = 0;
  let startY = 0;
  let startTime = 0;
  let suppressClickUntil = 0;

  const collapse = () => {
    topBar.classList.remove('is-dragging');
    topBar.style.transform = '';
    topBar.style.opacity = '';
    topBar.classList.add('is-collapsed');
    feedFrame.classList.add('is-top-bar-collapsed');
    islandBtn.hidden = false;
  };

  const expand = () => {
    islandBtn.hidden = true;
    topBar.classList.remove('is-collapsed', 'is-dragging');
    topBar.style.transform = '';
    topBar.style.opacity = '';
    feedFrame.classList.remove('is-top-bar-collapsed');
    requestAnimationFrame(() => modeSwitchPill?.sync({ animate: false }));
  };

  topBar.addEventListener(
    'click',
    (ev) => {
      if (Date.now() < suppressClickUntil) {
        ev.preventDefault();
        ev.stopPropagation();
      }
    },
    true
  );

  topBar.addEventListener('pointerdown', (ev) => {
    if (ev.button > 0 || topBar.classList.contains('is-collapsed')) return;
    active = true;
    dragging = false;
    pointerId = ev.pointerId;
    startX = ev.clientX;
    startY = ev.clientY;
    startTime = Date.now();
  });

  topBar.addEventListener('pointermove', (ev) => {
    if (!active || ev.pointerId !== pointerId) return;
    const dx = ev.clientX - startX;
    const dy = ev.clientY - startY;
    if (!dragging && dy < -8 && Math.abs(dy) > Math.abs(dx) * 1.1) {
      dragging = true;
      topBar.classList.add('is-dragging');
      try { topBar.setPointerCapture(ev.pointerId); } catch {}
    }
    if (dragging) {
      const clampedY = Math.max(-84, Math.min(0, dy));
      topBar.style.transform = `translate3d(0, ${clampedY}px, 0)`;
      topBar.style.opacity = String(Math.max(0.15, 1 + clampedY / 72));
    }
  });

  const finishBar = (ev) => {
    if (!active || ev.pointerId !== pointerId) return;
    active = false;
    const dy = ev.clientY - startY;
    const elapsed = Date.now() - startTime;
    const wasDragging = dragging;
    dragging = false;
    if (wasDragging) {
      try { topBar.releasePointerCapture(ev.pointerId); } catch {}
    }
    if (dy <= -22 || (dy <= -14 && elapsed < 220)) {
      suppressClickUntil = Date.now() + 240;
      collapse();
    } else if (wasDragging) {
      topBar.classList.remove('is-dragging');
      topBar.style.transform = '';
      topBar.style.opacity = '';
    }
  };

  topBar.addEventListener('pointerup', finishBar);
  topBar.addEventListener('pointercancel', finishBar);

  // Island tap or swipe-down restores the header cleanly
  let islandStartY = 0;
  let islandDown = false;
  islandBtn.addEventListener('pointerdown', (ev) => {
    islandDown = true;
    islandStartY = ev.clientY;
  });
  islandBtn.addEventListener('pointerup', (ev) => {
    if (!islandDown) return;
    islandDown = false;
    if (ev.clientY - islandStartY >= 18) {
      expand();
    }
  });
  islandBtn.addEventListener('click', (ev) => {
    ev.stopPropagation();
    expand();
  });
}

function bindSettingsStickyHeaderGesture() {
  const header = document.querySelector('#view-account .panel-header');
  const scroller = document.querySelector('#view-account .panel-scroll');
  if (!header || !scroller) return;

  let dismissed = false;
  let waitForScrollDown = false;
  let active = false;
  let axis = '';
  let pointerId = null;
  let startX = 0;
  let startY = 0;
  let startTime = 0;

  const restore = () => {
    if (!dismissed && !header.classList.contains('is-dismissed-up') && !header.classList.contains('is-dismissed-left') && !header.classList.contains('is-dismissed-right')) {
      return;
    }
    dismissed = false;
    waitForScrollDown = false;
    header.classList.remove('is-dragging', 'is-dismissed-up', 'is-dismissed-left', 'is-dismissed-right');
    header.style.transform = '';
    header.style.opacity = '';
  };

  restoreSettingsStickyHeader = restore;

  const dismiss = (cls) => {
    header.classList.remove('is-dragging', 'is-dismissed-up', 'is-dismissed-left', 'is-dismissed-right');
    header.style.transform = '';
    header.style.opacity = '';
    header.classList.add(cls);
    dismissed = true;
    waitForScrollDown = scroller.scrollTop <= 14;
  };

  header.addEventListener('pointerdown', (ev) => {
    if (ev.button > 0 || dismissed) return;
    active = true;
    axis = '';
    pointerId = ev.pointerId;
    startX = ev.clientX;
    startY = ev.clientY;
    startTime = Date.now();
  });

  header.addEventListener('pointermove', (ev) => {
    if (!active || ev.pointerId !== pointerId) return;
    const dx = ev.clientX - startX;
    const dy = ev.clientY - startY;
    if (!axis && Math.hypot(dx, dy) > 8) {
      if (Math.abs(dx) > Math.abs(dy)) {
        axis = 'x';
      } else if (dy < 0) {
        axis = 'y';
      } else {
        active = false;
        return;
      }
      header.classList.add('is-dragging');
      try { header.setPointerCapture(ev.pointerId); } catch {}
    }
    if (axis === 'x') {
      header.style.transform = `translate3d(${dx}px, 0, 0)`;
      header.style.opacity = String(Math.max(0.18, 1 - Math.abs(dx) / 180));
    } else if (axis === 'y') {
      const cy = Math.min(0, dy);
      header.style.transform = `translate3d(0, ${cy}px, 0)`;
      header.style.opacity = String(Math.max(0.18, 1 + cy / 90));
    }
  });

  const finishHeader = (ev) => {
    if (!active || ev.pointerId !== pointerId) return;
    active = false;
    const dx = ev.clientX - startX;
    const dy = ev.clientY - startY;
    const elapsed = Date.now() - startTime;
    const lockedAxis = axis;
    axis = '';
    if (lockedAxis) {
      try { header.releasePointerCapture(ev.pointerId); } catch {}
    }
    if (lockedAxis === 'y' && (dy <= -22 || (dy <= -14 && elapsed < 220))) {
      dismiss('is-dismissed-up');
      return;
    }
    if (lockedAxis === 'x' && (Math.abs(dx) >= 40 || (Math.abs(dx) >= 24 && elapsed < 220))) {
      dismiss(dx < 0 ? 'is-dismissed-left' : 'is-dismissed-right');
      return;
    }
    if (lockedAxis) {
      header.classList.remove('is-dragging');
      header.style.transform = '';
      header.style.opacity = '';
    }
  };

  header.addEventListener('pointerup', finishHeader);
  header.addEventListener('pointercancel', finishHeader);

  scroller.addEventListener(
    'scroll',
    () => {
      if (!dismissed) return;
      if (waitForScrollDown && scroller.scrollTop > 36) {
        waitForScrollDown = false;
      }
      if (!waitForScrollDown && scroller.scrollTop <= 10) {
        restore();
      }
    },
    { passive: true }
  );
}

/* ==========================================================================
   Global Controls (Nav, Theme, Feed Header, Keyboard, PWA Install)
   ========================================================================== */

function bindGlobalControls() {
  dom.navButtons().forEach((btn) => {
    btn.addEventListener('click', () => {
      switchView(btn.dataset.nav, { focusSearch: btn.dataset.nav === 'search' });
    });
  });

  // Top header Mode switch, Settings & Voice buttons
  dom.btnModeVideo?.addEventListener('click', () => {
    setConsumptionMode('video', { persist: true });
  });
  dom.btnModeText?.addEventListener('click', () => {
    setConsumptionMode('text', { persist: true });
  });
  dom.btnPrefModeVideo?.addEventListener('click', () => {
    setConsumptionMode('video', { persist: true });
    showToast('Modo preferido: Vídeo de gráficas');
  });
  dom.btnPrefModeText?.addEventListener('click', () => {
    setConsumptionMode('text', { persist: true });
    showToast('Modo preferido: Texto con flashcards');
  });

  dom.levelOptionBtns().forEach((btn) => {
    btn.addEventListener('click', () => {
      setExplanationLevel(btn.dataset.explanationLevel || btn.dataset.levelChoice);
    });
  });

  dom.contentModeBtns().forEach((btn) => {
    btn.addEventListener('click', () => {
      setContentMode(btn.dataset.contentMode);
    });
  });

  dom.newsRangeBtns().forEach((btn) => {
    btn.addEventListener('click', () => {
      setNewsRange(btn.dataset.newsRange);
    });
  });

  dom.btnFeedSettings?.addEventListener('click', () => {
    switchView('account');
  });

  dom.btnReopenOnboarding?.addEventListener('click', () => {
    openOnboardingModal();
  });

  dom.btnOpenFullAlgorithm?.addEventListener('click', () => {
    switchView('algorithm');
  });

  dom.btnOpenSavedFlashcards?.addEventListener('click', () => {
    state.reviewTab = 'saved';
    reviewDirty = true;
    switchView('review');
  });

  dom.btnFeedVoice?.addEventListener('click', () => {
    handleVoiceToggle(true);
  });

  bindReviewTabs();
  bindOnboardingControls();
  bindTopicSheetControls();
  bindSimpleOverlayControls();
  bindRecommendationControls();
  bindByokControls();
  bindDataAndPrivacyControls();
  renderInstallGuide();

  // Theme switches (Sidebar + Account Appearance: Auto / Light / Dark)
  dom.btnSidebarTheme?.addEventListener('click', () => {
    const next = state.theme === 'dark' ? 'light' : 'dark';
    applyTheme(next);
    showToast(next === 'dark' ? 'Modo oscuro activado' : 'Modo claro activado');
  });

  dom.btnThemeAuto?.addEventListener('click', () => {
    applyTheme('auto');
    showToast(`Tema automático (ahora ${state.theme === 'dark' ? 'oscuro' : 'claro'})`);
  });

  dom.btnThemeLight?.addEventListener('click', () => {
    applyTheme('light');
    showToast('Modo claro activado');
  });

  dom.btnThemeDark?.addEventListener('click', () => {
    applyTheme('dark');
    showToast('Modo oscuro activado');
  });

  // 4 Selectable App Icons (Claro, Cristal, Oscuro, Tintado)
  document.querySelectorAll('[data-icon-choice]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const choice = btn.dataset.iconChoice || 'oscuro';
      applyAppIcon(choice, { persist: true });
      const labels = { claro: 'Claro', cristal: 'Cristal', oscuro: 'Oscuro', tintado: 'Tintado' };
      showToast(`Icono ${labels[choice] || choice} activado`);
    });
  });

  // Desktop stage up/down buttons
  dom.btnPrevCard?.addEventListener('click', () => {
    scrollToCardIndex(state.activeCardIndex - 1, true);
  });

  dom.btnNextCard?.addEventListener('click', () => {
    scrollToCardIndex(state.activeCardIndex + 1, true);
  });

  // Keyboard shortcuts (disabled in inputs/textareas or when lightbox is open)
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && isSimpleOverlayOpen()) {
      event.preventDefault();
      closeSimpleOverlay();
      return;
    }
    if (mediaLightbox?.isOpen()) return;
    if (isSimpleOverlayOpen()) return;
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
        const vo = getActiveVoiceOverride();
        videoPlayer.playCard(activeCard, state.rankedItems[state.activeCardIndex], {
          voiceOverride: vo,
          strictVoice: Boolean(vo),
          level: state.explanationLevel
        });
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
      dom.btnInstallPwa.hidden = isAppInstalled();
    }
    renderInstallGuide();
  });

  dom.btnInstallPwa?.addEventListener('click', async () => {
    if (!state.deferredInstallPrompt) return;
    state.deferredInstallPrompt.prompt();
    try {
      await state.deferredInstallPrompt.userChoice;
    } catch {
      // Ignore
    }
    state.deferredInstallPrompt = null;
    dom.btnInstallPwa.hidden = true;
    renderInstallGuide();
  });

  window.addEventListener('appinstalled', () => {
    state.deferredInstallPrompt = null;
    if (dom.btnInstallPwa) dom.btnInstallPwa.hidden = true;
    renderInstallGuide();
    showToast('Swipe instalada correctamente');
  });
}

/* ==========================================================================
   Smart OS-Aware PWA Install Guide (iOS, iPadOS, macOS, Windows, Android)
   ========================================================================== */

function isAppInstalled() {
  try {
    if (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) return true;
    if (window.navigator && window.navigator.standalone === true) return true;
  } catch {
    // Ignore
  }
  return false;
}

function detectInstallPlatform() {
  const ua = String(navigator.userAgent || '').toLowerCase();
  const plat = String(navigator.platform || '').toLowerCase();
  const maxTouch = Number(navigator.maxTouchPoints || 0);
  if (/ipad/.test(ua) || (plat === 'macintel' && maxTouch > 1)) return 'ios';
  if (/iphone|ipod/.test(ua)) return 'ios';
  if (/android/.test(ua)) return 'android';
  if (/macintosh|mac os x/.test(ua)) return 'macos';
  if (/win32|win64|windows/.test(ua)) return 'windows';
  return 'windows';
}

const INSTALL_ICONS = {
  share: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 12v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8"/><polyline points="16 6 12 2 8 6"/><line x1="12" y1="2" x2="12" y2="15"/></svg>',
  plus: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="4"/><line x1="12" y1="8" x2="12" y2="16"/><line x1="8" y1="12" x2="16" y2="12"/></svg>',
  menu: '<svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor" aria-hidden="true"><circle cx="12" cy="5" r="1.8"/><circle cx="12" cy="12" r="1.8"/><circle cx="12" cy="19" r="1.8"/></svg>',
  install: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>',
  check: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="#16a34a" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><polyline points="22 4 12 14.01 9 11.01"/></svg>'
};

const INSTALL_GUIDES = {
  ios: {
    label: 'iPhone / iPad',
    title: 'Añadir Swipe en iPhone o iPad (Safari)',
    steps: [
      `Abre esta web en <strong>Safari</strong> desde tu iPhone o iPad.`,
      `Pulsa el botón <strong>Compartir</strong> <span class="install-step-icon">${INSTALL_ICONS.share}</span> en la barra del navegador.`,
      `Elige <strong>«Añadir a pantalla de inicio»</strong> <span class="install-step-icon">${INSTALL_ICONS.plus}</span> y pulsa <strong>Añadir</strong>.`
    ]
  },
  macos: {
    label: 'Mac',
    title: 'Instalar Swipe en Mac (Safari o Chrome)',
    steps: [
      `En <strong>Safari</strong>: abre el menú <strong>Archivo</strong> o pulsa <strong>Compartir</strong> <span class="install-step-icon">${INSTALL_ICONS.share}</span> y elige <strong>«Añadir al Dock»</strong>.`,
      `En <strong>Chrome</strong>: pulsa el icono de instalar <span class="install-step-icon">${INSTALL_ICONS.install}</span> en la barra de direcciones.`,
      `Confirma <strong>«Instalar Swipe»</strong> para abrirla en su propia ventana sin barra del navegador.`
    ]
  },
  windows: {
    label: 'Windows',
    title: 'Instalar Swipe en Windows (Chrome o Edge)',
    steps: [
      `Abre Swipe en <strong>Chrome</strong> o <strong>Edge</strong>.`,
      `Pulsa el icono de instalar <span class="install-step-icon">${INSTALL_ICONS.install}</span> en la barra de direcciones (o abre el menú <span class="install-step-icon">${INSTALL_ICONS.menu}</span> → <strong>Aplicaciones</strong>).`,
      `Elige <strong>«Instalar Swipe»</strong> y la tendrás en tu menú Inicio y escritorio.`
    ]
  },
  android: {
    label: 'Android',
    title: 'Instalar Swipe en Android (Chrome)',
    steps: [
      `Abre Swipe en <strong>Chrome</strong> (si ves el botón coral <strong>«Instalar Swipe»</strong> arriba, tócalo directamente).`,
      `Si no aparece el botón, toca el menú <span class="install-step-icon">${INSTALL_ICONS.menu}</span> arriba a la derecha.`,
      `Elige <strong>«Instalar aplicación»</strong> o <strong>«Añadir a pantalla de inicio»</strong>.`
    ]
  }
};

function renderGuideCard(platformKey) {
  const g = INSTALL_GUIDES[platformKey] || INSTALL_GUIDES.windows;
  const wrap = document.createElement('div');
  wrap.className = 'iphone-guide';
  const h = document.createElement('h3');
  h.className = 'iphone-guide__title';
  h.textContent = g.title;
  const ol = document.createElement('ol');
  ol.className = 'iphone-steps';
  g.steps.forEach((html, idx) => {
    const li = document.createElement('li');
    const num = document.createElement('span');
    num.className = 'step-num';
    num.textContent = String(idx + 1);
    const span = document.createElement('span');
    span.innerHTML = html;
    li.append(num, span);
    ol.appendChild(li);
  });
  wrap.append(h, ol);
  return wrap;
}

function renderInstallGuide(overridePlatform = null) {
  const body = document.getElementById('install-guide-body');
  const subtitle = document.getElementById('install-guide-subtitle');
  if (!body) return;
  body.replaceChildren();

  if (isAppInstalled()) {
    if (dom.btnInstallPwa) dom.btnInstallPwa.hidden = true;
    if (subtitle) subtitle.textContent = 'Swipe se está ejecutando en modo aplicación a pantalla completa.';
    const badge = document.createElement('div');
    badge.className = 'install-installed-badge';
    badge.innerHTML = `${INSTALL_ICONS.check}<span>Swipe ya está instalada en este dispositivo.</span>`;
    body.appendChild(badge);
    return;
  }

  const detected = overridePlatform || detectInstallPlatform();
  if (dom.btnInstallPwa) {
    dom.btnInstallPwa.hidden = !state.deferredInstallPrompt;
  }
  if (subtitle) {
    subtitle.textContent = `Pasos para ${INSTALL_GUIDES[detected]?.label || 'tu dispositivo'}: ábrela a pantalla completa como una app.`;
  }

  body.appendChild(renderGuideCard(detected));

  const details = document.createElement('details');
  details.className = 'install-others';
  if (overridePlatform) details.open = true;
  const summary = document.createElement('summary');
  summary.textContent = '¿Usas otro dispositivo? Ver otros pasos';
  const tabs = document.createElement('div');
  tabs.className = 'install-tabs';
  Object.entries(INSTALL_GUIDES).forEach(([key, info]) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `install-tab-btn${key === detected ? ' is-active' : ''}`;
    btn.textContent = info.label;
    btn.addEventListener('click', () => renderInstallGuide(key));
    tabs.appendChild(btn);
  });
  details.append(summary, tabs);
  body.appendChild(details);
}

/* ==========================================================================
   Recommendations Form & Private Owner Inbox (Bottom of Ajustes)
   ========================================================================== */

function getChatBearerToken() {
  try {
    return localStorage.getItem('swipe_chat_token_v1') || '';
  } catch {
    return '';
  }
}

function bindRecommendationControls() {
  const openBtn = document.getElementById('btn-open-recommendation');
  const form = document.getElementById('recommendation-form');
  const cancelBtn = document.getElementById('btn-cancel-recommendation');
  const submitBtn = document.getElementById('btn-submit-recommendation');
  const msgInput = document.getElementById('input-rec-message');
  const contactInput = document.getElementById('input-rec-contact');
  const feedback = document.getElementById('recommendation-feedback');
  if (!openBtn || !form || !msgInput) return;

  const setOpen = (isOpen) => {
    form.hidden = !isOpen;
    openBtn.setAttribute('aria-expanded', String(isOpen));
    if (isOpen) {
      if (feedback) feedback.hidden = true;
      msgInput.focus({ preventScroll: false });
    }
  };

  openBtn.addEventListener('click', () => setOpen(form.hidden));
  cancelBtn?.addEventListener('click', () => setOpen(false));

  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const message = String(msgInput.value || '').trim();
    const contact = String(contactInput?.value || '').trim();
    if (message.length < 3) {
      if (feedback) {
        feedback.textContent = 'Escribe al menos unas palabras para tu recomendación.';
        feedback.classList.add('is-error');
        feedback.hidden = false;
      }
      return;
    }

    if (submitBtn) submitBtn.disabled = true;
    try {
      const headers = { 'Content-Type': 'application/json' };
      const token = getChatBearerToken();
      if (token) headers.Authorization = `Bearer ${token}`;
      const res = await fetch('/api/recommendations', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          message,
          contact,
          platform: detectInstallPlatform()
        })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.ok) {
        throw new Error(data?.message || 'No se pudo enviar ahora. Inténtalo de nuevo.');
      }
      msgInput.value = '';
      if (contactInput) contactInput.value = '';
      setOpen(false);
      if (feedback) {
        feedback.textContent = 'Recomendación enviada, gracias';
        feedback.classList.remove('is-error');
        feedback.hidden = false;
      }
    } catch (err) {
      if (feedback) {
        feedback.textContent = String(err?.message || 'No se pudo enviar ahora.');
        feedback.classList.add('is-error');
        feedback.hidden = false;
      }
    } finally {
      if (submitBtn) submitBtn.disabled = false;
    }
  });
}

const RECENT_ACCOUNTS_KEY = 'swipe_recent_accounts_v1';

function readRecentAccounts() {
  try {
    const arr = JSON.parse(localStorage.getItem(RECENT_ACCOUNTS_KEY) || '[]');
    return Array.isArray(arr) ? arr.filter((x) => typeof x === 'string' && x.trim()) : [];
  } catch {
    return [];
  }
}

function rememberAccountUsername(username) {
  const clean = String(username || '').trim().toLowerCase().replace(/^@/, '');
  if (!clean) return;
  try {
    const list = [clean, ...readRecentAccounts().filter((u) => u !== clean)].slice(0, 6);
    localStorage.setItem(RECENT_ACCOUNTS_KEY, JSON.stringify(list));
  } catch {
    // ignore
  }
}

function renderAccountSwitchCard() {
  const card = document.getElementById('settings-account-switch-card');
  const user = chatService?.getUser?.();
  syncAccountModeBadge(user);
  if (!card) return;
  if (user?.username) rememberAccountUsername(user.username);

  card.replaceChildren();
  const head = document.createElement('div');
  head.className = 'panel-card__head';
  const titleWrap = document.createElement('div');
  const h2 = document.createElement('h2');
  h2.className = 'panel-card__title';
  h2.textContent = 'Cambiar de cuenta';
  const p = document.createElement('p');
  p.className = 'panel-card__desc';
  p.textContent = user
    ? `Sesión activa: @${user.username}. Tus datos se conservan en la nube.`
    : 'Inicia sesión o crea una cuenta gratis para sincronizar tus datos.';
  titleWrap.append(h2, p);
  head.appendChild(titleWrap);

  const actions = document.createElement('div');
  actions.className = 'acct-switch-actions';

  const openBtn = document.createElement('button');
  openBtn.type = 'button';
  openBtn.className = 'btn btn-primary btn-sm';
  openBtn.id = 'btn-open-account-switch';
  openBtn.textContent = 'Cambiar de cuenta';
  openBtn.addEventListener('click', () => openAccountSwitchModal());
  actions.appendChild(openBtn);

  if (user) {
    const profBtn = document.createElement('button');
    profBtn.type = 'button';
    profBtn.className = 'btn btn-ghost btn-sm';
    profBtn.textContent = 'Mi perfil';
    profBtn.addEventListener('click', () => {
      profileReturnView = 'account';
      switchView('profile');
      profileView?.openProfile('me');
    });
    actions.appendChild(profBtn);

    const outBtn = document.createElement('button');
    outBtn.type = 'button';
    outBtn.className = 'btn btn-danger-soft btn-sm';
    outBtn.id = 'btn-account-switch-logout';
    outBtn.textContent = 'Cerrar sesión';
    outBtn.addEventListener('click', async () => {
      await chatService.logout();
      showToast('Sesión cerrada · Tus datos siguen guardados');
      renderAccountSwitchCard();
    });
    actions.appendChild(outBtn);
  }

  card.append(head, actions);
}

let syncPushTimer = null;
let isHydratingCloudPrefs = false;

async function pushAccountSyncStateNow() {
  if (isHydratingCloudPrefs || !chatService?.getToken?.()) return;
  clearTimeout(syncPushTimer);
  const tok = chatService?.getToken?.();
  if (!tok) return;
  const inicioLikes = {};
  Object.entries(state.interactions || {}).forEach(([id, entry]) => {
    if (entry?.liked) inicioLikes[id] = { liked: true, updated_at: entry.updated_at || new Date().toISOString() };
  });
  const payload = {
    preferences: state.preferences,
    inicio_likes: inicioLikes,
    community_saved: communityView?.getSavedIds?.() || [],
  };
  try {
    await fetch('/api/social/sync-state', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tok}` },
      body: JSON.stringify(payload),
    });
  } catch {
    // non-fatal
  }
}

function scheduleAccountSyncPush() {
  if (isHydratingCloudPrefs || !chatService?.getToken?.()) return;
  clearTimeout(syncPushTimer);
  syncPushTimer = setTimeout(() => {
    pushAccountSyncStateNow();
  }, 450);
}

async function pullAccountSyncState() {
  const tok = chatService?.getToken?.();
  if (!tok) return;
  try {
    const res = await fetch('/api/social/sync-state', {
      headers: { Authorization: `Bearer ${tok}` },
      cache: 'no-store',
    });
    if (!res.ok) return;
    const data = await res.json().catch(() => null);
    if (!data?.ok) return;
    if (!data.has_cloud_state) {
      // First login on this account: seed cloud from current device state
      scheduleAccountSyncPush();
      return;
    }
    let changedLikes = false;
    const cloudLikes = data.inicio_likes || {};
    Object.entries(cloudLikes).forEach(([id, entry]) => {
      if (entry?.liked && !state.interactions[id]?.liked) {
        state.interactions[id] = {
          ...(state.interactions[id] || { disliked: false, saved: false }),
          liked: true,
          disliked: false,
          updated_at: entry.updated_at || new Date().toISOString(),
        };
        changedLikes = true;
      }
    });
    if (changedLikes) {
      try { localStorage.setItem('swipe_interactions_v1', JSON.stringify(state.interactions)); } catch {}
      document.querySelectorAll('.swipe-card[data-item-id]').forEach((card) => {
        const id = card.dataset.itemId;
        if (state.interactions[id]?.liked) {
          const btn = card.querySelector('[data-action="like"]');
          if (btn) {
            btn.classList.add('is-liked');
            btn.setAttribute('aria-pressed', 'true');
            btn.innerHTML = ICONS.heartFilled;
          }
        }
      });
    }
    if (Array.isArray(data.community_saved) && communityView) {
      const merged = [...new Set([...(communityView.getSavedIds() || []), ...data.community_saved])];
      communityView.setSavedIds(merged);
    }
    if (data.preferences && data.preferences.weights && typeof data.preferences.weights === 'object') {
      const prevWeightsJson = JSON.stringify(state.preferences.weights || {});
      const prevContentMode = normalizeContentMode(state.preferences.content_mode);
      const prevNewsRange = normalizeNewsRange(state.preferences.news_range);
      const prevLevel = normalizeExplanationLevel(state.preferences.explanation_level);
      const mergedCloudPrefs = { ...state.preferences, ...data.preferences };
      state.preferences = {
        ...migratePreferences(mergedCloudPrefs),
        content_mode: normalizeContentMode(mergedCloudPrefs.content_mode),
        news_range: normalizeNewsRange(mergedCloudPrefs.news_range)
      };
      state.explanationLevel = normalizeExplanationLevel(state.preferences.explanation_level);
      isHydratingCloudPrefs = true;
      try {
        await storage.savePreferences(state.preferences);
      } finally {
        isHydratingCloudPrefs = false;
      }
      const nextContentMode = normalizeContentMode(state.preferences.content_mode);
      const nextNewsRange = normalizeNewsRange(state.preferences.news_range);
      const nextLevel = normalizeExplanationLevel(state.preferences.explanation_level);
      syncContentModeUI({ animate: false });
      syncModeAndLevelUI();
      if (
        JSON.stringify(state.preferences.weights || {}) !== prevWeightsJson ||
        nextContentMode !== prevContentMode ||
        nextNewsRange !== prevNewsRange
      ) {
        syncAllWeightSlidersInPlace(state.preferences.weights);
        syncPoliticsTypesUI();
        updateAlgorithmSummary();
        storage.clearFeedCache?.();
        await reloadFeedFromStart();
      } else {
        syncPoliticsTypesUI();
        if (nextLevel !== prevLevel && state.rankedItems[state.activeCardIndex]) {
          await applyLevelToActiveCard(nextLevel);
        }
      }
    }
  } catch {
    // non-fatal
  }
}

function openAccountSwitchModal(initialTab = 'login') {
  let root = document.getElementById('account-switch-modal-root');
  if (!root) {
    root = document.createElement('div');
    root.id = 'account-switch-modal-root';
    document.body.appendChild(root);
  }
  let tab = initialTab === 'register' ? 'register' : 'login';
  let errorMsg = '';
  let infoMsg = '';
  let recoveryCodeShown = '';
  let busy = false;
  let prefillUser = '';

  const escTxt = (v) => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const close = () => { root.innerHTML = ''; };

  const draw = () => {
    const current = chatService?.getUser?.();
    const recents = readRecentAccounts();
    root.innerHTML = `
      <div class="comm-modal-backdrop" data-asw-close="1">
        <div class="comm-modal-card" role="dialog" aria-modal="true" aria-label="Cambiar de cuenta">
          <div class="comm-modal-head">
            <h3>Cambiar de cuenta</h3>
            <button type="button" class="comm-modal-close" data-asw-close="1" aria-label="Cerrar">×</button>
          </div>

          ${
            recoveryCodeShown
              ? `<div class="asw-recovery-box">
                  <strong>¡Cuenta creada! Guarda tu código de recuperación</strong>
                  <code class="asw-recovery-code">${escTxt(recoveryCodeShown)}</code>
                  <p>Se muestra una sola vez. Te servirá si olvidas tu contraseña.</p>
                  <button type="button" class="btn btn-primary btn-sm" data-asw-close="1">Listo, ya lo guardé</button>
                </div>`
              : `
            ${
              current
                ? `<div class="asw-current-row">
                    <span>Activa: <strong>@${escTxt(current.username)}</strong></span>
                    <button type="button" class="btn btn-danger-soft btn-sm" data-asw-logout="1">Cerrar sesión</button>
                  </div>`
                : ''
            }
            ${
              recents.length
                ? `<div class="asw-recents">
                    <span class="asw-recents-label">Cuentas usadas aquí:</span>
                    <div class="asw-recents-chips">
                      ${recents.map((u) => `<button type="button" class="asw-chip" data-asw-pick="${escTxt(u)}">@${escTxt(u)}</button>`).join('')}
                    </div>
                  </div>`
                : ''
            }
            <div class="comm-format-pills">
              <button type="button" class="comm-format-pill${tab === 'login' ? ' is-active' : ''}" data-asw-tab="login">Iniciar sesión</button>
              <button type="button" class="comm-format-pill${tab === 'register' ? ' is-active' : ''}" data-asw-tab="register">Crear cuenta nueva</button>
            </div>
            <p class="comm-limits-note">Cambiar de cuenta no borra los datos, posts, historias ni chats de la cuenta anterior.</p>
            <form id="asw-form" class="comm-create-form">
              ${
                tab === 'login'
                  ? `<label class="comm-field"><span>Usuario o correo</span><input type="text" name="identifier" class="text-input" required placeholder="user" value="${escTxt(prefillUser)}" autocomplete="username" /></label>
                     <label class="comm-field"><span>Contraseña</span><input type="password" name="password" class="text-input" required autocomplete="current-password" /></label>`
                  : `<label class="comm-field"><span>Usuario</span><input type="text" name="username" class="text-input" required minlength="3" maxlength="24" placeholder="user" autocomplete="username" /></label>
                     <label class="comm-field"><span>Nombre visible</span><input type="text" name="display_name" class="text-input" maxlength="48" placeholder="Tu nombre" /></label>
                     <label class="comm-field"><span>Correo</span><input type="email" name="email" class="text-input" required placeholder="correo@ejemplo.com" autocomplete="email" /></label>
                     <label class="comm-field"><span>Contraseña (mín. 8)</span><input type="password" name="password" class="text-input" required minlength="8" autocomplete="new-password" /></label>`
              }
              <div class="comm-create-error" ${errorMsg ? '' : 'hidden'}>${escTxt(errorMsg)}</div>
              <div class="comm-limits-note" ${infoMsg ? '' : 'hidden'}>${escTxt(infoMsg)}</div>
              <div class="comm-modal-actions">
                <button type="submit" class="btn btn-primary" ${busy ? 'disabled' : ''}>${busy ? 'Entrando…' : tab === 'login' ? 'Entrar' : 'Crear cuenta'}</button>
                <button type="button" class="btn btn-ghost" data-asw-close="1">Cancelar</button>
              </div>
            </form>`
          }
        </div>
      </div>
    `;
  };

  root.onclick = async (ev) => {
    const t = ev.target;
    if (t.hasAttribute('data-asw-close')) {
      if (recoveryCodeShown && chatService?.getToken?.()) {
        await chatService.confirmRecoveryCode().catch(() => {});
        chatService.pendingRecoveryCode = '';
        recoveryCodeShown = '';
      }
      close();
      return;
    }
    const tb = t.closest('[data-asw-tab]');
    if (tb) { tab = tb.dataset.aswTab; errorMsg = ''; draw(); return; }
    const pk = t.closest('[data-asw-pick]');
    if (pk) { tab = 'login'; prefillUser = pk.dataset.aswPick; errorMsg = ''; draw(); return; }
    if (t.closest('[data-asw-logout]')) {
      await chatService.logout();
      infoMsg = 'Sesión cerrada. Tus datos siguen guardados en la nube.';
      renderAccountSwitchCard();
      draw();
    }
  };

  root.onsubmit = async (ev) => {
    if (ev.target.id !== 'asw-form') return;
    ev.preventDefault();
    const fd = new FormData(ev.target);
    busy = true;
    errorMsg = '';
    draw();
    try {
      if (tab === 'login') {
        const loggedUser = await chatService.login({
          identifier: String(fd.get('identifier') || '').trim(),
          password: String(fd.get('password') || ''),
        });
        if (loggedUser?.username) rememberAccountUsername(loggedUser.username);
        showToast(`Sesión iniciada como @${loggedUser?.username || 'usuario'}`);
        close();
        renderAccountSwitchCard();
      } else {
        const createdUser = await chatService.register({
          username: String(fd.get('username') || '').trim(),
          display_name: String(fd.get('display_name') || '').trim(),
          email: String(fd.get('email') || '').trim(),
          password: String(fd.get('password') || ''),
        });
        if (createdUser?.username) rememberAccountUsername(createdUser.username);
        renderAccountSwitchCard();
        if (chatService.pendingRecoveryCode) {
          recoveryCodeShown = chatService.pendingRecoveryCode;
          chatService.pendingRecoveryCode = '';
          busy = false;
          draw();
        } else {
          showToast(`Cuenta @${createdUser?.username || 'usuario'} creada`);
          close();
        }
      }
    } catch (err) {
      errorMsg = err?.message || 'No se pudo completar la operación.';
      busy = false;
      draw();
    }
  };

  draw();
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
  const hadController = Boolean(navigator.serviceWorker.controller);
  let reloaded = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController || reloaded) return;
    try {
      if (sessionStorage.getItem('swipe_sw_reloaded') === 'v68') return;
      sessionStorage.setItem('swipe_sw_reloaded', 'v68');
    } catch {
      // Ignore private-mode storage restrictions
    }
    reloaded = true;
    window.location.reload();
  });

  let lastUpdateCheck = 0;
  const checkUpdate = (reg) => {
    if (!reg) return;
    if (reg.waiting) {
      reg.waiting.postMessage({ type: 'SKIP_WAITING' });
    }
    const now = Date.now();
    if (now - lastUpdateCheck < 30000) return;
    lastUpdateCheck = now;
    reg.update().catch(() => {});
  };

  window.addEventListener('load', () => {
    navigator.serviceWorker
      .register('./sw.js', { updateViaCache: 'none' })
      .then((reg) => {
        checkUpdate(reg);
        document.addEventListener('visibilitychange', () => {
          if (document.visibilityState === 'visible') checkUpdate(reg);
        });
      })
      .catch(() => {
        // Non-fatal
      });
  });
}

/* ==========================================================================
   Bootstrap
   ========================================================================== */

/* ==========================================================================
   What Swipe Keeps: Export Data, Delete Account/Data & Support Copy
   ========================================================================== */

function clearLocalSwipeData() {
  clearLocalUserGeminiKey();
  const keysToClear = [];
  try {
    for (let i = 0; i < localStorage.length; i += 1) {
      const k = localStorage.key(i);
      if (k && k.startsWith('swipe')) keysToClear.push(k);
    }
    keysToClear.forEach((k) => localStorage.removeItem(k));
  } catch {
    // Ignore storage issues
  }
}

async function refreshByokStatus() {
  const pill = document.getElementById('byok-status-pill');
  const box = document.getElementById('byok-connected-box');
  const meta = document.getElementById('byok-connected-meta');
  const form = document.getElementById('byok-form');
  if (!pill || !box || !form) return;

  let connected = hasLocalUserGeminiKey();
  let hint = getLocalUserGeminiKeyHint();
  let scopeLabel = 'cifrada en este dispositivo';
  let dailyLimit = 40;

  try {
    const hdrs = await getUserGeminiRequestHeaders();
    const tok = chatService?.getToken?.();
    if (tok) hdrs.Authorization = `Bearer ${tok}`;
    const res = await fetch('/api/chat/ai/key', { headers: hdrs, cache: 'no-store' });
    if (res.ok) {
      const data = await res.json().catch(() => ({}));
      if (data?.connected) {
        connected = true;
        hint = data.key_hint || hint;
        dailyLimit = Number(data.daily_limit || (tok ? 80 : 40));
        scopeLabel = data.scope === 'account' ? 'cifrada en tu cuenta y dispositivo' : 'cifrada en este dispositivo';
      } else if (tok && !hasLocalUserGeminiKey()) {
        connected = false;
      }
    }
  } catch {
    // Keep local status if offline
  }

  pill.textContent = connected ? 'Tu IA conectada' : 'Usando IA de Swipe';
  pill.classList.toggle('status-pill--success', connected);
  box.hidden = !connected;
  form.hidden = connected;
  if (meta && connected) {
    meta.textContent = `${hint || '••••'} · ${scopeLabel} · hasta ${dailyLimit}/día`;
  }
}

function bindByokControls() {
  const form = document.getElementById('byok-form');
  const input = document.getElementById('input-byok-gemini-key');
  const connectBtn = document.getElementById('btn-byok-connect');
  const disconnectBtn = document.getElementById('btn-byok-disconnect');
  const feedback = document.getElementById('byok-feedback');
  if (!form || !input) return;

  const showFb = (msg, isError = false) => {
    if (!feedback) return;
    feedback.textContent = msg;
    feedback.classList.toggle('is-error', isError);
    feedback.hidden = !msg;
  };

  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const rawKey = String(input.value || '').trim();
    input.value = '';
    if (!isValidGeminiKeyFormat(rawKey)) {
      showFb('Pega solo la clave de Google AI Studio, sin espacios ni enlaces.', true);
      return;
    }
    if (connectBtn) connectBtn.disabled = true;
    showFb('Probando tu clave con Gemini…', false);
    try {
      const hdrs = { 'Content-Type': 'application/json' };
      const tok = chatService?.getToken?.();
      if (tok) hdrs.Authorization = `Bearer ${tok}`;
      const res = await fetch('/api/chat/ai/key', {
        method: 'PUT',
        headers: hdrs,
        body: JSON.stringify({ api_key: rawKey }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.ok || !data?.validated) {
        showFb(data?.message || 'No se pudo validar tu clave con Gemini.', true);
        return;
      }
      await saveLocalUserGeminiKey(rawKey);
      showFb(
        data.stored_in_account
          ? 'Clave conectada y cifrada en tu cuenta y dispositivo.'
          : 'Clave conectada y cifrada en este dispositivo.'
      );
      await refreshByokStatus();
      showToast('Tu propia IA gratis está conectada');
    } catch {
      showFb('Error de red al validar tu clave.', true);
    } finally {
      if (connectBtn) connectBtn.disabled = false;
    }
  });

  disconnectBtn?.addEventListener('click', async () => {
    disconnectBtn.disabled = true;
    try {
      const hdrs = {};
      const tok = chatService?.getToken?.();
      if (tok) hdrs.Authorization = `Bearer ${tok}`;
      await fetch('/api/chat/ai/key', { method: 'DELETE', headers: hdrs }).catch(() => {});
      clearLocalUserGeminiKey();
      showFb('Clave desconectada y borrada. Ahora usas la IA de Swipe.');
      await refreshByokStatus();
      showToast('Clave borrada · Usando IA de Swipe');
    } finally {
      disconnectBtn.disabled = false;
    }
  });
}

function bindDataAndPrivacyControls() {
  const exportBtn = document.getElementById('btn-export-my-data');
  const deleteBtn = document.getElementById('btn-delete-my-data');
  const confirmBox = document.getElementById('delete-data-confirm-box');
  const confirmText = document.getElementById('delete-data-confirm-text');
  const usernameField = document.getElementById('delete-username-field');
  const usernameInput = document.getElementById('input-delete-confirm-username');
  const confirmBtn = document.getElementById('btn-confirm-delete-data');
  const cancelBtn = document.getElementById('btn-cancel-delete-data');
  const copyEmailBtn = document.getElementById('btn-copy-support-email');

  exportBtn?.addEventListener('click', async () => {
    exportBtn.disabled = true;
    try {
      let localFlashcards = [];
      try {
        localFlashcards = flashcardStore?.getAll?.() || JSON.parse(localStorage.getItem('swipe_flashcards_v1') || '[]');
      } catch {
        localFlashcards = [];
      }
      const bundle = {
        app: 'Swipe',
        exported_at: new Date().toISOString(),
        local_device: {
          theme_mode: state.themeMode || state.theme,
          app_icon: getSavedAppIcon(),
          preferences: state.preferences,
          interactions: state.interactions,
          flashcards: localFlashcards,
        },
        cloud_account: null,
      };
      const tok = chatService?.getToken?.();
      if (tok) {
        const res = await fetch('/api/chat/auth/export-data', {
          headers: { Authorization: `Bearer ${tok}` },
          cache: 'no-store',
        });
        if (res.ok) {
          bundle.cloud_account = await res.json();
        }
      }
      const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `swipe-mis-datos-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1500);
      showToast(tok ? 'Datos locales y de tu cuenta exportados' : 'Datos locales exportados (.json)');
    } catch {
      showToast('No se pudieron exportar los datos ahora');
    } finally {
      exportBtn.disabled = false;
    }
  });

  const refreshDeleteBoxState = () => {
    const me = chatService?.getUser?.();
    if (me?.username) {
      if (confirmText) {
        confirmText.textContent = `Se eliminará permanentemente tu cuenta @${me.username}, tus publicaciones de Comunidad, comentarios, historias, mensajes y datos guardados en este dispositivo.`;
      }
      if (usernameField) usernameField.hidden = false;
    } else {
      if (confirmText) {
        confirmText.textContent = 'No hay cuenta iniciada. Se borrarán tus preferencias, likes, guardados, flashcards e icono guardados en este dispositivo.';
      }
      if (usernameField) usernameField.hidden = true;
    }
  };

  deleteBtn?.addEventListener('click', () => {
    if (!confirmBox) return;
    const willOpen = confirmBox.hidden;
    confirmBox.hidden = !willOpen;
    deleteBtn.setAttribute('aria-expanded', String(willOpen));
    if (willOpen) {
      refreshDeleteBoxState();
      if (usernameInput) usernameInput.value = '';
    }
  });

  cancelBtn?.addEventListener('click', () => {
    if (confirmBox) confirmBox.hidden = true;
    deleteBtn?.setAttribute('aria-expanded', 'false');
    if (usernameInput) usernameInput.value = '';
  });

  confirmBtn?.addEventListener('click', async () => {
    const me = chatService?.getUser?.();
    const tok = chatService?.getToken?.();
    confirmBtn.disabled = true;
    try {
      if (me?.username && tok) {
        const typed = String(usernameInput?.value || '').trim().toLowerCase().replace(/^@/, '');
        if (typed !== String(me.username).toLowerCase()) {
          showToast(`Escribe tu usuario exacto: ${me.username}`);
          return;
        }
        const res = await fetch('/api/chat/auth/delete-self', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tok}` },
          body: JSON.stringify({ confirm_username: typed }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data?.ok) {
          showToast(data?.message || 'No se pudo eliminar la cuenta');
          return;
        }
        await chatService.logout().catch(() => {});
        clearLocalSwipeData();
        state.preferences = createDefaultPreferences();
        state.interactions = {};
        applyTheme('light', { persist: false });
        applyAppIcon('oscuro', { persist: false });
        if (confirmBox) confirmBox.hidden = true;
        deleteBtn?.setAttribute('aria-expanded', 'false');
        renderAccountView();
        showToast('Cuenta y datos eliminados');
      } else {
        clearLocalSwipeData();
        state.preferences = createDefaultPreferences();
        state.interactions = {};
        applyTheme('light', { persist: false });
        applyAppIcon('oscuro', { persist: false });
        if (confirmBox) confirmBox.hidden = true;
        deleteBtn?.setAttribute('aria-expanded', 'false');
        renderAccountView();
        showToast('Datos locales borrados de este dispositivo');
      }
    } catch {
      showToast('Error al borrar los datos. Inténtalo de nuevo.');
    } finally {
      confirmBtn.disabled = false;
    }
  });

  copyEmailBtn?.addEventListener('click', async () => {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(SUPPORT_EMAIL);
      } else {
        const ta = document.createElement('textarea');
        ta.value = SUPPORT_EMAIL;
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        ta.remove();
      }
      showToast(`Correo copiado: ${SUPPORT_EMAIL}`);
    } catch {
      showToast(SUPPORT_EMAIL);
    }
  });
}

async function init() {
  // Lightweight cookieless visit analytics ping (once per tab session; zero cookies, never blocks UI)
  try {
    if (!sessionStorage.getItem('swipe_visit_pinged_v1')) {
      sessionStorage.setItem('swipe_visit_pinged_v1', '1');
      fetch('/api/analytics/visit', { method: 'POST', keepalive: true }).catch(() => {});
    }
  } catch {
    // Ignore storage restrictions
  }
  // Initialize Theme (auto | light | dark) & saved App Icon (claro | cristal | oscuro | cuarzo)
  let savedTheme = 'light';
  try {
    savedTheme = normalizeThemeMode(localStorage.getItem(THEME_STORAGE_KEY));
  } catch {
    savedTheme = 'light';
  }
  applyTheme(savedTheme, { persist: false });
  applyAppIcon(getSavedAppIcon(), { persist: false });

  mobileNavPill = createLiquidPillController(document.querySelector('.mobile-nav'), {
    itemSelector: '.mobile-nav__item',
    pillClass: 'lg-slider-pill--nav',
  });
  modeSwitchPill = createLiquidPillController(document.querySelector('.mode-pill-switch'), {
    itemSelector: '.mode-pill-switch__btn',
    pillClass: 'lg-slider-pill--mode',
  });
  themePill = createLiquidPillController(document.querySelector('#account-theme-card .theme-segmented--3'), {
    itemSelector: '.theme-option-btn',
    pillClass: 'lg-slider-pill--theme',
  });
  appIconPill = createLiquidPillController(document.getElementById('settings-app-icon-grid'), {
    itemSelector: '.app-icon-option',
    pillClass: 'lg-slider-pill--icon',
  });
  requestAnimationFrame(() => {
    mobileNavPill?.sync({ animate: false });
    modeSwitchPill?.sync({ animate: false });
    themePill?.sync({ animate: false });
    appIconPill?.sync({ animate: false });
  });

  if (window.matchMedia) {
    osThemeMediaQuery = window.matchMedia('(prefers-color-scheme: dark)');
    const onOsThemeChange = () => {
      if (state.themeMode === 'auto') {
        applyTheme('auto', { persist: false });
      }
    };
    if (osThemeMediaQuery.addEventListener) {
      osThemeMediaQuery.addEventListener('change', onOsThemeChange);
    } else if (osThemeMediaQuery.addListener) {
      osThemeMediaQuery.addListener(onOsThemeChange);
    }
  }

  const publicConfig = await loadPublicConfig();
  authService = createAuthService(publicConfig);
  storage = createStorageAdapter(authService);
  const origSavePrefs = storage.savePreferences.bind(storage);
  storage.savePreferences = async (prefs) => {
    const out = await origSavePrefs(prefs);
    scheduleAccountSyncPush();
    return out;
  };

  flashcardStore = createFlashcardStore({
    onChange: () => {
      updateBadgesAndMeta();
      if (state.currentView === 'review') renderReviewView();
      else reviewDirty = true;
      if (state.currentView === 'account') renderSavedFlashcardsSummary();
    }
  });

  voiceEngine = new VoiceEngine();
  videoPlayer = new CardVideoPlayer(voiceEngine, {
    onStateChange: ({ paused }) => {
      if (dom.shortcutPauseLabel) {
        dom.shortcutPauseLabel.textContent = paused ? 'Reanudar' : 'Pausar';
      }
      updateVoiceUI();
    },
    onAudioStateChange: () => {
      updateVoiceUI();
    },
    onSceneChange: (sceneIdx) => {
      const activeItem = state.rankedItems[state.activeCardIndex];
      if (activeItem?.id) state.cardStepMemory.set(activeItem.id, sceneIdx);
    },
    onLifecyclePause: () => {
      if (dom.shortcutPauseLabel) dom.shortcutPauseLabel.textContent = 'Reanudar';
      updateVoiceUI();
    }
  });

  // Belt-and-suspenders background & focus-loss pause (audio + animation stop immediately, never auto-resume)
  const pauseOnBackground = () => {
    if (videoPlayer && !videoPlayer.isPaused) {
      videoPlayer.pause();
    }
  };
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) pauseOnBackground();
  });
  window.addEventListener('blur', pauseOnBackground);

  // Guard against iOS Safari / keyboard leaving the app scrolled upward
  window.addEventListener('resize', resetViewportPosition);
  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', resetViewportPosition);
    window.visualViewport.addEventListener('scroll', resetViewportPosition);
  }
  document.addEventListener('focusout', () => {
    setTimeout(resetViewportPosition, 60);
  });
  resetViewportPosition();

  // Initialize Chat Service & Instagram-style Chat View (0 €/mes D1, accounts optional for feed)
  chatService = new ChatService();
  chatService.onUnreadChange((cnt) => {
    document.querySelectorAll('[data-chat-badge]').forEach((el) => {
      el.textContent = cnt > 99 ? '99+' : String(cnt);
      el.hidden = cnt <= 0;
    });
  });
  const chatRootEl = document.getElementById('chat-view-root');
  if (chatRootEl) {
    chatView = new ChatView(chatRootEl, chatService, {
      onOpenArticle: (articleId) => openArticleFromChat(articleId),
      onOpenProfile: (key) => openProfileView(key, { returnView: 'chat' }),
      onToast: (msg) => showToast(msg)
    });
  }
  commentsSheet = new CommentsSheet(chatService, {
    onOpenAuth: () => switchView('chat'),
    onToast: (msg) => showToast(msg),
    onCountChange: (articleId, nextCount) => {
      const targetItem = state.loadedItemsMap.get(articleId);
      if (targetItem) targetItem.comment_count = nextCount;
      document.querySelectorAll(`.swipe-card[data-item-id="${articleId}"] .rail-btn--comment`).forEach((btn) => {
        const cap = btn.parentElement?.querySelector('.rail-label');
        if (cap) cap.textContent = nextCount > 0 ? String(nextCount) : 'Comentar';
      });
      communityView?.updateCommentCount(articleId, nextCount);
    }
  });
  const profileRootEl = document.getElementById('profile-view-root');
  const openProfileView = (key = 'me', { returnView = 'community' } = {}) => {
    profileReturnView = returnView;
    switchView('profile');
    profileView?.openProfile(key);
  };
  if (profileRootEl) {
    profileView = new ProfileView(profileRootEl, chatService, {
      onBack: () => switchView(profileReturnView || 'community'),
      onOpenAuth: () => switchView('chat'),
      onOpenPost: (postObj) => {
        switchView('community');
        communityView?.jumpToPost(postObj);
      },
      onOpenCreatePost: () => {
        switchView('community');
        communityView?.openCreateModal();
      },
      onOpenCreators: () => {
        switchView('community');
        communityView?.switchToCreatorsTab();
      },
      onToast: (msg) => showToast(msg)
    });
  }
  const communityRootEl = document.getElementById('community-view-root');
  if (communityRootEl) {
    communityView = new CommunityView(communityRootEl, chatService, {
      onOpenComments: (postItem) => commentsSheet?.open(postItem),
      onOpenAuth: () => switchView('chat'),
      onOpenProfile: (key) => openProfileView(key),
      onOpenStory: (group) => profileView?.openStoryViewer({ user: group.user, stories: group.stories, isHighlight: false }),
      onAddStory: () => {
        if (!chatService?.getToken?.()) {
          showToast('Inicia sesión para subir historias.');
          switchView('chat');
          return;
        }
        switchView('profile');
        profileView?.openProfile('me').then(() => profileView?.openStoryUploadModal());
      },
      onSavedChange: () => scheduleAccountSyncPush(),
      onToast: (msg) => showToast(msg),
      flashcardStore
    });
  }

  // Detect brand-new user BEFORE loading defaults (so existing users never see onboarding unprompted!)
  let hadSavedDataBefore = false;
  try {
    hadSavedDataBefore = Boolean(
      localStorage.getItem('swipe_preferences_v1') || localStorage.getItem('swipe_interactions_v1')
    );
  } catch {
    hadSavedDataBefore = false;
  }
  const forceOnboardingParam =
    typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('onboarding') === '1';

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
  state.consumptionMode = state.preferences.consumption_mode === 'text' ? 'text' : 'video';
  state.explanationLevel = normalizeExplanationLevel(state.preferences.explanation_level);
  videoPlayer.setBaseSpeed(state.preferences.playback_speed || 1);
  syncContentModeUI({ animate: false });
  syncModeAndLevelUI();

  bindGlobalControls();
  bindFeedInteractions();
  bindSearchControls();
  bindAlgorithmForms();
  bindVoicePreferencesControls();
  bindSpeedPreferencesControls();
  bindShareSheetControls();
  bindMobileNavSwipeGesture();
  bindFeedTopBarGesture();
  bindSettingsStickyHeaderGesture();
  tabSwipeController = initTabSwipeNav({
    mainEl: document.querySelector('.app-main'),
    getActiveView: () => state.activeView,
    onSwitchView: (nextView) => switchView(nextView, { focusSearch: false, fromSwipe: true }),
    isBlocked: () => isAnyModalOrSheetOpen(),
    getTabLabel: (v) => TAB_LABELS[v] || v
  });
  tabSwipeController?.syncActive?.(state.activeView);
  registerServiceWorker();

  // Restore Chat session silently in background (updates unread badge + pulls D1 sync state!)
  chatService.restoreSession().then((user) => {
    if (user) {
      if (state.currentView !== 'chat') chatService.setPollingMode('badge');
      pullAccountSyncState();
    }
  });
  chatService.onAuthChange((user) => {
    if (user) pullAccountSyncState();
    renderAccountSwitchCard();
  });
  dom.btnFeedProfile?.addEventListener('click', () => {
    openProfileView('me', { returnView: 'feed' });
  });

  if (authService.isConfigured()) {
    await authService.refreshSessionIfNeeded();
    if (authService.getUser()) {
      state.preferences = await storage.loadPreferences();
      state.interactions = await storage.loadInteractions();
      state.profile = await storage.loadProfile();
      state.consumptionMode = state.preferences.consumption_mode === 'text' ? 'text' : 'video';
      state.explanationLevel = normalizeExplanationLevel(state.preferences.explanation_level);
      syncContentModeUI({ animate: false });
      syncModeAndLevelUI();
    }
  }

  await reloadFeedFromStart();
  hideSplashScreen();

  renderAlgorithmView();
  renderSavedView();
  renderReviewView();
  renderVoicePreferencesUI();
  renderSpeedPreferencesUI();
  renderAccountView();
  accountRenderedOnce = true;
  updateVoiceUI();

  // Handle single-use password reset link (`/?reset_token=...`) safely without leaving token in URL bar
  const initParams = new URLSearchParams(window.location.search);
  const resetTokenParam = (initParams.get('reset_token') || '').trim();
  if (resetTokenParam) {
    initParams.delete('reset_token');
    const cleanQuery = initParams.toString();
    const cleanUrl = `${window.location.pathname}${cleanQuery ? `?${cleanQuery}` : ''}${window.location.hash || ''}`;
    window.history.replaceState({}, '', cleanUrl);
    switchView('chat');
    chatView?.openPasswordReset(resetTokenParam);
    return;
  }

  if (forceOnboardingParam || (!hadSavedDataBefore && !state.preferences.onboarding_completed)) {
    openOnboardingModal();
  }
}

/* ==========================================================================
   Swipe v7 — Dual Mode (Vídeo 2D / Texto + Flashcards), Repaso, Onboarding
   and Topic Weight Bottom Sheet
   ========================================================================== */

function clonePlain(obj) {
  if (obj === null || obj === undefined) return obj;
  try {
    return JSON.parse(JSON.stringify(obj));
  } catch {
    return obj;
  }
}

function seedItemLevelVariants(item) {
  if (!item || typeof item !== 'object') return;
  if (!item._levelVariants || typeof item._levelVariants !== 'object') {
    item._levelVariants = {};
  }
  const curLevel = normalizeExplanationLevel(
    item.explanation_level || item.explainer?.level || 'normal'
  );
  if (!item._levelVariants[curLevel]) {
    item._levelVariants[curLevel] = {
      explainer: item.explainer ? clonePlain(item.explainer) : null,
      study: clonePlain(item.study || buildFallbackStudyFromItem(item)),
      audio_sync: item.audio_sync ? clonePlain(item.audio_sync) : null,
      isFallback: curLevel !== 'normal' && item.level_ready === false
    };
  }
}

function shortenPlainSentence(text, maxLen = 132) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  if (clean.length <= maxLen) return clean;
  const cut = clean.slice(0, maxLen).replace(/[\s,;:-]+[^\s]*$/, '').trim();
  return `${cut || clean.slice(0, maxLen).trim()}…`;
}

function buildLocalLevelFallback(item, rawLevel) {
  const level = normalizeExplanationLevel(rawLevel);
  seedItemLevelVariants(item);
  const baseVariant =
    item._levelVariants.normal ||
    item._levelVariants[normalizeExplanationLevel(item.explanation_level || 'normal')] || {
      explainer: item.explainer ? clonePlain(item.explainer) : null,
      study: clonePlain(item.study || buildFallbackStudyFromItem(item)),
      audio_sync: null
    };

  const baseExplainer = baseVariant.explainer ? clonePlain(baseVariant.explainer) : null;
  const baseStudy = clonePlain(baseVariant.study || buildFallbackStudyFromItem(item));

  if (level === 'normal') {
    if (baseExplainer) baseExplainer.level = 'normal';
    return {
      explainer: baseExplainer,
      study: baseStudy,
      audio_sync: baseVariant.audio_sync ? clonePlain(baseVariant.audio_sync) : null,
      isFallback: !item._levelVariants.normal || Boolean(item._levelVariants.normal.isFallback)
    };
  }

  const beats = Array.isArray(item.summary_beats) ? item.summary_beats.filter(Boolean) : [];
  const takeawayClean = stripTakeawayPrefix(item.takeaway || '');
  const sourceLabel = item.source_name || 'la fuente original';

  if (level === 'superficial') {
    let explainer = null;
    if (baseExplainer && Array.isArray(baseExplainer.scenes) && baseExplainer.scenes.length >= 3) {
      const sc = baseExplainer.scenes;
      const picked = [sc[0], sc[Math.floor(sc.length / 2)], sc[sc.length - 1]].filter(Boolean);
      explainer = {
        ...baseExplainer,
        level: 'superficial',
        scenes: picked.map((scene, idx) => {
          const shortVoice = shortenPlainSentence(
            idx === 0
              ? `En pocas palabras: ${scene.voice_text || scene.subtitle}`
              : idx === picked.length - 1
                ? takeawayClean || scene.voice_text || scene.subtitle
                : scene.voice_text || scene.subtitle,
            130
          );
          return {
            ...scene,
            id: `sc${idx + 1}`,
            role: idx === 0 ? 'hook' : idx === picked.length - 1 ? 'closing' : 'build',
            duration: Math.max(2.6, Math.min(4.2, Number(scene.duration) || 3.2)),
            voice_text: shortVoice,
            subtitle: shortVoice
          };
        })
      };
    }

    const simpleSentences =
      Array.isArray(baseStudy.simple_summary) && baseStudy.simple_summary.length > 0
        ? baseStudy.simple_summary.slice(0, 3)
        : [
            shortenPlainSentence(beats[0] || item.headline, 145),
            shortenPlainSentence(beats[1] || takeawayClean || item.headline, 145),
            takeawayClean ? shortenPlainSentence(`Idea clave: ${takeawayClean}`, 145) : ''
          ].filter(Boolean);

    const baseSteps = Array.isArray(baseStudy.steps) ? baseStudy.steps : [];
    const simpleSteps = (baseSteps.length >= 3
      ? [baseSteps[0], baseSteps[Math.floor(baseSteps.length / 2)], baseSteps[baseSteps.length - 1]]
      : baseSteps
    ).map((st, idx) => ({
      ...st,
      scene_id: `sc${idx + 1}`,
      title: st.title || (idx === 0 ? 'Qué ha pasado' : idx === 1 ? 'Por qué importa' : 'Idea clave'),
      body: shortenPlainSentence(st.body, 145)
    }));

    const baseCards = Array.isArray(baseStudy.flashcards) ? baseStudy.flashcards : [];
    const simpleCards = baseCards.slice(0, 3).map((fc, idx) => ({
      ...fc,
      id: fc.id || `fc_sup_${idx + 1}`,
      tag: fc.tag || 'Idea clave',
      front: shortenPlainSentence(fc.front, 120),
      back: shortenPlainSentence(fc.back, 145)
    }));

    return {
      explainer,
      study: {
        ...baseStudy,
        summary_sentences: simpleSentences,
        simple_summary: simpleSentences,
        steps: simpleSteps,
        flashcards: simpleCards
      },
      audio_sync: null,
      isFallback: true
    };
  }

  // Technical level local fallback (factual, grounded strictly in article data)
  let explainer = null;
  if (baseExplainer && Array.isArray(baseExplainer.scenes) && baseExplainer.scenes.length >= 3) {
    const sc = baseExplainer.scenes.slice(0, 4);
    explainer = {
      ...baseExplainer,
      level: 'tecnico',
      scenes: sc.map((scene, idx) => {
        const extra =
          idx === 0
            ? `Según ${sourceLabel}: ${scene.voice_text || scene.subtitle}`
            : idx === sc.length - 1
              ? `${scene.voice_text || scene.subtitle} Contexto y alcance verificados en ${sourceLabel}.`
              : scene.voice_text || scene.subtitle;
        const cleanVoice = String(extra).replace(/\s+/g, ' ').trim().slice(0, 235);
        return {
          ...scene,
          id: scene.id || `sc${idx + 1}`,
          voice_text: cleanVoice,
          subtitle: cleanVoice
        };
      })
    };
  }

  const techSummary = [
    ...(Array.isArray(baseStudy.summary_sentences) && baseStudy.summary_sentences.length
      ? baseStudy.summary_sentences
      : beats),
    takeawayClean ? `Implicación técnica y límite práctico: ${takeawayClean}` : '',
    `Fuente primaria de verificación: ${sourceLabel}${item.published_at ? ` (${formatShortDate(item.published_at) || item.published_at})` : ''}.`
  ]
    .filter(Boolean)
    .slice(0, 6);

  const techSteps = (Array.isArray(baseStudy.steps) ? baseStudy.steps : []).map((st, idx) => ({
    ...st,
    title: st.title ? `Análisis ${idx + 1}: ${st.title}` : `Mecanismo · Paso ${idx + 1}`,
    body: st.body || beats[idx] || ''
  }));

  const techCards = [
    ...(Array.isArray(baseStudy.flashcards) ? baseStudy.flashcards : []),
    {
      id: `fc_tech_src_${item.id}`,
      tag: 'Evidencia y fuente',
      front: `¿Cuál es la fuente original y la conclusión verificable de «${shortenPlainSentence(item.headline, 72)}»?`,
      back: `${sourceLabel}${item.published_at ? ` (${formatShortDate(item.published_at) || item.published_at})` : ''}. ${takeawayClean || beats[0] || ''}`.trim()
    }
  ].slice(0, 4);

  return {
    explainer,
    study: {
      ...baseStudy,
      summary_sentences: techSummary,
      steps: techSteps,
      flashcards: techCards
    },
    audio_sync: null,
    isFallback: true
  };
}

function applyVariantToItem(item, level, variant) {
  if (!item || !variant) return;
  const cleanLevel = normalizeExplanationLevel(level);
  if (variant.explainer) {
    item.explainer = clonePlain(variant.explainer);
    item.explainer.level = cleanLevel;
  }
  if (variant.study) {
    item.study = clonePlain(variant.study);
  }
  item.audio_sync = variant.audio_sync ? clonePlain(variant.audio_sync) : null;
  item.explanation_level = cleanLevel;
}

async function ensureItemExplanationLevel(item, rawLevel, { onUpdated } = {}) {
  if (!item?.id) return { item, fromCache: false };
  const level = normalizeExplanationLevel(rawLevel);
  seedItemLevelVariants(item);

  const cached = item._levelVariants[level];
  if (cached && !cached.isFallback) {
    applyVariantToItem(item, level, cached);
    return { item, fromCache: true };
  }

  // Immediate clean local fallback so UI never blocks even offline or on slow connections
  const localVariant = cached || buildLocalLevelFallback(item, level);
  item._levelVariants[level] = localVariant;
  applyVariantToItem(item, level, localVariant);

  const flightKey = `${item.id}:${level}`;
  if (levelFetchInFlight.has(flightKey)) {
    return levelFetchInFlight.get(flightKey);
  }

  const reqPromise = (async () => {
    try {
      const res = await fetch(
        `/api/article/${encodeURIComponent(item.id)}/level?level=${encodeURIComponent(level)}`,
        { cache: 'no-store', headers: { Accept: 'application/json' } }
      );
      const ct = res.headers.get('content-type') || '';
      if (!res.ok || !ct.includes('application/json')) {
        return { item, fromCache: false, remote: false };
      }
      const data = await res.json().catch(() => null);
      if (!data?.ok || (!data.explainer && !data.study)) {
        return { item, fromCache: false, remote: false };
      }
      const validatedExplainer = data.explainer ? validateExplainer(data.explainer) : null;
      if (validatedExplainer) validatedExplainer.level = level;
      const validatedStudy = data.study ? validateStudy(data.study) : null;

      const remoteVariant = {
        explainer: validatedExplainer || localVariant.explainer,
        study: validatedStudy || localVariant.study,
        audio_sync: data.audio_sync && typeof data.audio_sync === 'object' ? data.audio_sync : null,
        isFallback: false
      };
      item._levelVariants[level] = remoteVariant;

      if (normalizeExplanationLevel(state.explanationLevel) === level) {
        applyVariantToItem(item, level, remoteVariant);
        if (typeof onUpdated === 'function') {
          onUpdated(item, level);
        }
      }
      return { item, fromCache: false, remote: true };
    } catch {
      return { item, fromCache: false, remote: false };
    } finally {
      levelFetchInFlight.delete(flightKey);
    }
  })();

  levelFetchInFlight.set(flightKey, reqPromise);
  return reqPromise;
}

function updateCardLevelPill(cardEl, level) {
  const clean = normalizeExplanationLevel(level);
  const pill = cardEl?.querySelector('.card-level-pill');
  if (!pill) return;
  pill.classList.remove(
    'card-level-pill--superficial',
    'card-level-pill--normal',
    'card-level-pill--tecnico'
  );
  pill.classList.add(`card-level-pill--${clean}`);
  pill.textContent = EXPLANATION_LEVEL_LABELS[clean];
  pill.setAttribute(
    'aria-label',
    `Nivel de explicación: ${EXPLANATION_LEVEL_LABELS[clean]}. Toca para cambiar`
  );
}

function remountCardForLevel(cardEl, item, idx) {
  if (!cardEl || !item) return;
  const activeLevel = normalizeExplanationLevel(state.explanationLevel);
  updateCardLevelPill(cardEl, activeLevel);

  const scenes = item.explainer?.scenes || [];
  const prevStep =
    state.consumptionMode === 'text'
      ? state.studySurfaces.get(cardEl)?.getVisibleStepIndex?.() ?? state.cardStepMemory.get(item.id) ?? 0
      : videoPlayer.activeCard === cardEl
        ? videoPlayer.getCurrentSceneIndex()
        : state.cardStepMemory.get(item.id) || 0;

  // Refresh subtitle & preview diagram for Video mode
  const subEl = cardEl.querySelector('.acted-subtitle-line');
  if (subEl && scenes[0]) {
    subEl.textContent = scenes[0].subtitle || scenes[0].voice_text || '';
  }

  // Always drop cached study surface so summary, steps, flashcards and level badge re-render cleanly
  const oldSurface = state.studySurfaces.get(cardEl);
  if (oldSurface?.root?.parentNode) {
    oldSurface.root.remove();
  }
  state.studySurfaces.delete(cardEl);

  const isText = state.consumptionMode === 'text';
  if (isText) {
    const surface = ensureStudySurfaceOnCard(cardEl, item);
    if (surface) {
      surface.root.hidden = false;
      const maxSteps = Math.max(0, (item.study?.steps?.length || 1) - 1);
      const boundedStep = clamp(prevStep, 0, maxSteps);
      state.cardStepMemory.set(item.id, boundedStep);
      if (boundedStep > 0) {
        requestAnimationFrame(() => surface.scrollToStep(boundedStep));
      }
    }
    return;
  }

  // Video mode: re-render preview or re-mount active player with new level audio + subtitles!
  const boundedScene = scenes.length > 0 ? clamp(prevStep, 0, scenes.length - 1) : 0;
  state.cardStepMemory.set(item.id, boundedScene);

  if (state.currentView === 'feed' && idx === state.activeCardIndex) {
    videoPlayer.diagramPlayer?.audio?.resetForVoiceChange?.();
    const voiceOverride = getActiveVoiceOverride();
    videoPlayer.playCard(cardEl, item, {
      startSceneIndex: boundedScene,
      nextItem: null,
      voiceOverride,
      strictVoice: Boolean(voiceOverride),
      level: activeLevel,
      forceRemount: true
    });
    preloadAdjacentCardPreviews(idx);
  } else if (scenes[0]) {
    const stage = cardEl.querySelector('.diagram-2d-stage');
    if (stage) {
      renderPreviewDiagram(scenes[0], stage, item.explainer);
    }
  }
}

async function applyLevelToActiveCard(level) {
  const clean = normalizeExplanationLevel(level);
  const idx = state.activeCardIndex;
  const activeItem = state.rankedItems[idx];
  const activeCard = dom.feedViewport?.querySelector(`.swipe-card[data-index="${idx}"]`);
  if (!activeItem || !activeCard) return;

  seedItemLevelVariants(activeItem);
  const alreadyRemote = Boolean(
    activeItem._levelVariants?.[clean] && !activeItem._levelVariants[clean].isFallback
  );

  // Immediately apply cached or local fallback and remount the active card cleanly
  const immediateVariant = alreadyRemote
    ? activeItem._levelVariants[clean]
    : buildLocalLevelFallback(activeItem, clean);
  if (!alreadyRemote) {
    activeItem._levelVariants[clean] = immediateVariant;
  }
  applyVariantToItem(activeItem, clean, immediateVariant);
  remountCardForLevel(activeCard, activeItem, idx);

  if (!alreadyRemote) {
    await ensureItemExplanationLevel(activeItem, clean, {
      onUpdated: (updatedItem, updatedLevel) => {
        if (
          normalizeExplanationLevel(state.explanationLevel) === updatedLevel &&
          state.rankedItems[state.activeCardIndex]?.id === updatedItem.id
        ) {
          const liveCard = dom.feedViewport?.querySelector(
            `.swipe-card[data-index="${state.activeCardIndex}"]`
          );
          if (liveCard) {
            remountCardForLevel(liveCard, updatedItem, state.activeCardIndex);
          }
        }
      }
    });
  }
}

function cycleExplanationLevel() {
  const cur = normalizeExplanationLevel(state.explanationLevel);
  const idx = EXPLANATION_LEVEL_ORDER.indexOf(cur);
  const next = EXPLANATION_LEVEL_ORDER[(idx + 1) % EXPLANATION_LEVEL_ORDER.length];
  setExplanationLevel(next);
}

function ensureStudySurfaceOnCard(cardEl, item) {
  if (!cardEl || !item) return null;
  const existing = state.studySurfaces.get(cardEl);
  const activeLevel = normalizeExplanationLevel(state.explanationLevel);
  if (existing && existing.root?.dataset?.explanationLevel === activeLevel) {
    return existing;
  }
  if (existing?.root?.parentNode) {
    existing.root.remove();
  }

  const built = buildStudySurface(item, {
    globalLevel: activeLevel,
    flashcardStore,
    onOpenTopicSheet: (it) => openTopicSheet(it),
    onCycleLevel: () => cycleExplanationLevel(),
    onSwitchToVideo: (stepIdx) => {
      setConsumptionMode('video', { persist: true, fromCardEl: cardEl, targetStep: stepIdx });
    },
    onFlashcardAction: (action) => {
      showToast(
        action === 'review'
          ? 'Añadida a Repaso para hoy'
          : 'Marcada como sabida · Retirada de hoy'
      );
    },
    onSaveDeck: (savedNow) => {
      showToast(savedNow ? 'Flashcards guardadas' : 'Flashcards quitadas de guardadas');
    }
  });
  cardEl.appendChild(built.root);
  state.studySurfaces.set(cardEl, built);
  return built;
}

function updateCardModeRailButton(cardEl, mode) {
  const modeBtn = cardEl?.querySelector('[data-action="toggle-mode"]');
  if (!modeBtn) return;
  const isText = mode === 'text';
  modeBtn.innerHTML = isText ? ICONS.videoMode : ICONS.cardsMode;
  modeBtn.setAttribute('aria-label', isText ? 'Ver en vídeo' : 'Leer con flashcards');
  const label = modeBtn.parentElement?.querySelector('.rail-label');
  if (label) label.textContent = isText ? 'Vídeo' : 'Texto';
}

function syncModeAndLevelUI() {
  const isText = state.consumptionMode === 'text';
  const isLightStage = state.theme === 'light' && (isText || true);
  const activeLevel = normalizeExplanationLevel(state.explanationLevel);

  if (dom.feedFrame) {
    dom.feedFrame.classList.toggle('is-light-stage', isLightStage);
    dom.feedFrame.dataset.consumptionMode = state.consumptionMode;
  }

  if (dom.btnModeVideo && dom.btnModeText) {
    dom.btnModeVideo.classList.toggle('is-active', !isText);
    dom.btnModeVideo.setAttribute('aria-pressed', String(!isText));
    dom.btnModeText.classList.toggle('is-active', isText);
    dom.btnModeText.setAttribute('aria-pressed', String(isText));
  }

  if (dom.btnPrefModeVideo && dom.btnPrefModeText) {
    dom.btnPrefModeVideo.classList.toggle('is-active', !isText);
    dom.btnPrefModeVideo.setAttribute('aria-pressed', String(!isText));
    dom.btnPrefModeText.classList.toggle('is-active', isText);
    dom.btnPrefModeText.setAttribute('aria-pressed', String(isText));
  }

  if (dom.btnFeedVoice) {
    dom.btnFeedVoice.hidden = isText;
  }

  dom.levelOptionBtns().forEach((btn) => {
    const btnLevel = normalizeExplanationLevel(btn.dataset.explanationLevel || btn.dataset.levelChoice);
    const active = btnLevel === activeLevel;
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-pressed', String(active));
  });

  if (dom.settingsLevelDesc && EXPLANATION_LEVEL_COPY[activeLevel]) {
    dom.settingsLevelDesc.textContent = EXPLANATION_LEVEL_COPY[activeLevel].desc;
  }

  dom.feedViewport?.querySelectorAll('.swipe-card').forEach((card) => {
    updateCardLevelPill(card, activeLevel);
  });
}

function getVisibleCardIndex() {
  const vp = dom.feedViewport;
  const total = state.rankedItems.length;
  if (!vp || vp.clientHeight <= 0 || total === 0) return clamp(state.activeCardIndex, 0, Math.max(0, total - 1));
  const approx = Math.round(vp.scrollTop / vp.clientHeight);
  return clamp(approx, 0, Math.max(0, total - 1));
}

function cancelScheduledAudioPreload() {
  if (adjacentAudioPreloadTimer) {
    clearTimeout(adjacentAudioPreloadTimer);
    adjacentAudioPreloadTimer = null;
  }
  adjacentAudioPreloadSeq += 1;
}

function preloadAdjacentCardPreviews(activeIdx) {
  cancelScheduledAudioPreload();
  const cards = dom.feedViewport ? dom.feedViewport.querySelectorAll('.swipe-card') : [];
  const activeLevel = normalizeExplanationLevel(state.explanationLevel);

  // Instant visual-only SVG preview pre-paint for immediate neighbors (-1, +1)
  [activeIdx - 1, activeIdx + 1].forEach((neighborIdx) => {
    const neighborCard = cards[neighborIdx];
    const neighborItem = state.rankedItems[neighborIdx];
    if (!neighborCard || !neighborItem?.explainer?.scenes?.[0]) return;
    const stage = neighborCard.querySelector('.diagram-2d-stage');
    if (stage && stage.children.length === 0) {
      stage.hidden = false;
      renderPreviewDiagram(neighborItem.explainer.scenes[0], stage, neighborItem.explainer);
    }
  });

  // Delayed single-card (+1) audio preload (~800 ms) so rapid Diarias/Semanales/Mensuales
  // or fast swipes never fire parallel audio bursts against the Worker.
  const nextIdx = activeIdx + 1;
  const nextItem = state.rankedItems[nextIdx];
  if (
    !nextItem?.id ||
    !(nextItem.explainer?.scenes?.length >= 3) ||
    !videoPlayer?.diagramPlayer?.audio
  ) {
    return;
  }
  const preloadSeq = adjacentAudioPreloadSeq;
  const expectedItemId = nextItem.id;
  adjacentAudioPreloadTimer = setTimeout(() => {
    adjacentAudioPreloadTimer = null;
    if (preloadSeq !== adjacentAudioPreloadSeq) return;
    if (state.currentView !== 'feed' || state.consumptionMode !== 'video') return;
    if (state.activeCardIndex !== activeIdx) return;
    const liveNext = state.rankedItems[nextIdx];
    if (!liveNext || liveNext.id !== expectedItemId) return;
    const vo = getActiveVoiceOverride();
    videoPlayer.diagramPlayer.audio.preloadArticleFull(
      liveNext.id,
      vo || liveNext.voice_name || '',
      Boolean(vo),
      normalizeExplanationLevel(state.explanationLevel)
    );
  }, 800);
}

function activateCardForMode(cardEl, item, idx) {
  if (!cardEl || !item) return;
  const activeLevel = normalizeExplanationLevel(state.explanationLevel);
  seedItemLevelVariants(item);
  updateCardLevelPill(cardEl, activeLevel);

  const itemCurLevel = normalizeExplanationLevel(item.explanation_level || 'normal');
  const needsLevelSync =
    itemCurLevel !== activeLevel ||
    !item._levelVariants?.[activeLevel] ||
    Boolean(item._levelVariants[activeLevel].isFallback);

  if (needsLevelSync) {
    const immediateVariant =
      item._levelVariants?.[activeLevel] && !item._levelVariants[activeLevel].isFallback
        ? item._levelVariants[activeLevel]
        : buildLocalLevelFallback(item, activeLevel);
    if (!item._levelVariants?.[activeLevel]) {
      item._levelVariants[activeLevel] = immediateVariant;
    }
    applyVariantToItem(item, activeLevel, immediateVariant);

    if (item._levelVariants[activeLevel]?.isFallback) {
      ensureItemExplanationLevel(item, activeLevel, {
        onUpdated: (updatedItem, updatedLevel) => {
          if (
            normalizeExplanationLevel(state.explanationLevel) === updatedLevel &&
            state.rankedItems[state.activeCardIndex]?.id === updatedItem.id &&
            state.currentView === 'feed'
          ) {
            const liveCard = dom.feedViewport?.querySelector(
              `.swipe-card[data-index="${state.activeCardIndex}"]`
            );
            if (liveCard) {
              remountCardForLevel(liveCard, updatedItem, state.activeCardIndex);
            }
          }
        }
      });
    }
  }

  const isText = state.consumptionMode === 'text';
  cardEl.classList.toggle('is-text-mode', isText);
  updateCardModeRailButton(cardEl, state.consumptionMode);

  if (dom.feedFrame) {
    dom.feedFrame.classList.toggle('is-light-stage', state.theme === 'light');
  }

  if (isText) {
    videoPlayer.stop();
    const surface = ensureStudySurfaceOnCard(cardEl, item);
    if (surface) {
      surface.root.hidden = false;
      const savedStep = state.cardStepMemory.get(item.id);
      if (typeof savedStep === 'number' && savedStep > 0) {
        requestAnimationFrame(() => surface.scrollToStep(savedStep));
      }
    }
    return;
  }

  const surface = state.studySurfaces.get(cardEl);
  if (surface) surface.root.hidden = true;
  // Record seen history so subsequent sessions lower priority while keeping content rediscoverable
  recordSeenHistoryId(item.id);
  const startStep = state.cardStepMemory.get(item.id) || 0;
  const voiceOverride = getActiveVoiceOverride();
  videoPlayer.playCard(cardEl, item, {
    startSceneIndex: startStep,
    nextItem: null,
    voiceOverride,
    strictVoice: Boolean(voiceOverride),
    level: activeLevel
  });
  preloadAdjacentCardPreviews(idx);
}

async function setConsumptionMode(nextMode, { persist = true, fromCardEl = null, targetStep = null } = {}) {
  const clean = nextMode === 'text' ? 'text' : 'video';
  const cards = dom.feedViewport ? dom.feedViewport.querySelectorAll('.swipe-card') : [];
  let activeIdx = state.activeCardIndex;
  if (fromCardEl && fromCardEl.dataset.index !== undefined) {
    const parsed = Number(fromCardEl.dataset.index);
    if (Number.isFinite(parsed) && state.rankedItems[parsed]) {
      activeIdx = parsed;
      state.activeCardIndex = parsed;
    }
  } else {
    const visibleIdx = getVisibleCardIndex();
    if (state.rankedItems[visibleIdx]) {
      activeIdx = visibleIdx;
      state.activeCardIndex = visibleIdx;
    }
  }

  const activeCard = fromCardEl || cards[activeIdx] || null;
  const activeItem = state.rankedItems[activeIdx] || null;

  // Preserve exact step/scene position when switching between Video <-> Text!
  if (activeItem?.id) {
    if (typeof targetStep === 'number') {
      state.cardStepMemory.set(activeItem.id, targetStep);
    } else if (state.consumptionMode === 'video' && clean === 'text') {
      state.cardStepMemory.set(activeItem.id, videoPlayer.getCurrentSceneIndex());
    } else if (state.consumptionMode === 'text' && clean === 'video' && activeCard) {
      const surf = state.studySurfaces.get(activeCard);
      if (surf) state.cardStepMemory.set(activeItem.id, surf.getVisibleStepIndex());
    }
  }

  state.consumptionMode = clean;
  state.preferences = { ...state.preferences, consumption_mode: clean };
  syncModeAndLevelUI();
  modeSwitchPill?.sync({ animate: true });

  // Apply to all mounted feed cards
  cards.forEach((card, idx) => {
    if (card.dataset.endCard === 'true') return;
    const item = state.rankedItems[idx];
    if (!item) return;
    card.classList.toggle('is-text-mode', clean === 'text');
    updateCardModeRailButton(card, clean);
    if (clean === 'text') {
      const surf = ensureStudySurfaceOnCard(card, item);
      if (surf) surf.root.hidden = false;
    } else {
      const surf = state.studySurfaces.get(card);
      if (surf) surf.root.hidden = true;
    }
  });

  if (state.currentView === 'feed' && activeCard && activeItem) {
    activateCardForMode(activeCard, activeItem, activeIdx);
  } else if (clean === 'text') {
    videoPlayer.stop();
  }

  if (persist) {
    await storage.savePreferences(state.preferences);
  }
}

function syncContentModeUI() {
  const activeMode = normalizeContentMode(state.preferences?.content_mode);
  const activeRange = normalizeNewsRange(state.preferences?.news_range);
  const isNewsMode = activeMode === 'nuevas';
  const modeIndex = Math.max(0, CONTENT_MODE_ORDER.indexOf(activeMode));
  const rangeIndex = Math.max(0, NEWS_RANGE_ORDER.indexOf(activeRange));
  const copy = CONTENT_MODE_COPY[activeMode] || CONTENT_MODE_COPY.nuevas;
  const rangeCopy = NEWS_RANGE_COPY[activeRange] || NEWS_RANGE_COPY.diarias;

  if (dom.settingsContentModeGroup) {
    dom.settingsContentModeGroup.dataset.activeIndex = String(modeIndex);
  }
  dom.contentModeBtns().forEach((btn) => {
    const isMatch = btn.dataset.contentMode === activeMode;
    btn.classList.toggle('is-active', isMatch);
    btn.setAttribute('aria-pressed', String(isMatch));
  });

  if (dom.contentModeDesc) {
    dom.contentModeDesc.textContent = copy.desc;
  }

  if (dom.settingsNewsRangeBlock) {
    dom.settingsNewsRangeBlock.hidden = !isNewsMode;
  }
  if (dom.settingsNewsRangeGroup) {
    dom.settingsNewsRangeGroup.dataset.activeIndex = String(rangeIndex);
  }
  if (dom.settingsNewsRangeDesc) {
    dom.settingsNewsRangeDesc.textContent = rangeCopy.desc;
  }

  dom.newsRangeBtns().forEach((btn) => {
    const isMatch = btn.dataset.newsRange === activeRange;
    btn.classList.toggle('is-active', isMatch);
    btn.setAttribute('aria-pressed', String(isMatch));
  });
}

async function setContentMode(nextMode, { persist = true } = {}) {
  const clean = normalizeContentMode(nextMode);
  const prev = normalizeContentMode(state.preferences?.content_mode);

  state.preferences = {
    ...state.preferences,
    content_mode: clean
  };
  syncContentModeUI();
  renderFeedHiddenMajorBar();
  renderFeedPickerHiddenMajorNotices();

  if (persist) {
    await storage.savePreferences(state.preferences);
    pushAccountSyncStateNow();
  }

  if (prev !== clean || state.rankedItems.length === 0) {
    cancelScheduledAudioPreload();
    storage.clearFeedCache?.();
    state.sessionSeenIds.clear();
    state.rankedItems = [];
    state.nextCursor = null;
    state.hasMore = true;
    await reloadFeedFromStart();
  }
}

async function setNewsRange(nextRange, { persist = true } = {}) {
  const clean = normalizeNewsRange(nextRange);
  const prevRange = normalizeNewsRange(state.preferences?.news_range);
  const prevMode = normalizeContentMode(state.preferences?.content_mode);

  state.preferences = {
    ...state.preferences,
    content_mode: 'nuevas',
    news_range: clean
  };
  syncContentModeUI();

  if (persist) {
    await storage.savePreferences(state.preferences);
    pushAccountSyncStateNow();
  }

  if (prevRange !== clean || prevMode !== 'nuevas' || state.rankedItems.length === 0) {
    cancelScheduledAudioPreload();
    storage.clearFeedCache?.();
    state.sessionSeenIds.clear();
    state.rankedItems = [];
    state.nextCursor = null;
    state.hasMore = true;
    await reloadFeedFromStart();
  }
}

async function setExplanationLevel(level) {
  const clean = normalizeExplanationLevel(level);
  state.explanationLevel = clean;
  state.preferences = { ...state.preferences, explanation_level: clean };
  syncModeAndLevelUI();
  await storage.savePreferences(state.preferences);

  // Reset audio engine so cached buffers/preloads from previous level never replay
  cancelScheduledAudioPreload();
  if (videoPlayer?.diagramPlayer?.audio?.resetForVoiceChange) {
    videoPlayer.diagramPlayer.audio.resetForVoiceChange();
  }
  videoPlayer.stop();

  // Clear cached study surfaces on inactive cards so they rebuild on demand with the new level
  dom.feedViewport?.querySelectorAll('.swipe-card').forEach((card, idx) => {
    if (idx !== state.activeCardIndex) {
      const surf = state.studySurfaces.get(card);
      if (surf?.root?.parentNode) surf.root.remove();
      state.studySurfaces.delete(card);
    }
  });

  showToast(`Nivel de explicación: ${EXPLANATION_LEVEL_LABELS[clean]}`);

  if (state.rankedItems[state.activeCardIndex]) {
    await applyLevelToActiveCard(clean);
  }
}

/* ==========================================================================
   Review Section ("Repaso" — Spaced Repetition Flashcards + Saved Decks)
   ========================================================================== */

function bindReviewTabs() {
  if (!dom.reviewTabsBar) return;
  dom.reviewTabsBar.querySelectorAll('[data-review-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.reviewTab = btn.dataset.reviewTab === 'saved' ? 'saved' : 'due';
      renderReviewView();
    });
  });
}

function renderReviewView() {
  if (!dom.reviewContentArea || !flashcardStore) return;
  const stats = flashcardStore.getStats();
  if (dom.reviewCountPill) {
    dom.reviewCountPill.textContent = `${stats.dueCount} para hoy`;
  }

  dom.reviewTabsBar?.querySelectorAll('[data-review-tab]').forEach((btn) => {
    const active = btn.dataset.reviewTab === state.reviewTab;
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-selected', String(active));
  });

  dom.reviewContentArea.replaceChildren();

  if (state.reviewTab === 'saved') {
    const decks = flashcardStore.getSavedDecks();
    if (!decks.length) {
      const empty = document.createElement('div');
      empty.className = 'empty-state';
      empty.innerHTML =
        '<h2>Todavía no tienes flashcards guardadas</h2><p>Cambia cualquier pieza al modo Texto y pulsa «Guardar flashcards» para tener su mazo siempre a mano.</p>';
      dom.reviewContentArea.appendChild(empty);
      return;
    }

    const list = document.createElement('div');
    list.className = 'review-cards-list';
    decks.forEach((deck) => {
      const card = document.createElement('div');
      card.className = 'review-deck-card';

      const head = document.createElement('div');
      head.className = 'review-deck-card__head';
      const cat = document.createElement('span');
      cat.className = 'category-pill';
      cat.textContent = deck.categoryLabel || deck.category;
      const count = document.createElement('span');
      count.className = 'review-deck-card__source';
      count.textContent = `${deck.flashcards.length} tarjetas`;
      head.append(cat, count);

      const h3 = document.createElement('h3');
      h3.className = 'saved-item-card__title';
      h3.textContent = deck.headline;

      const miniList = document.createElement('div');
      miniList.className = 'study-flashcards-list';
      deck.flashcards.forEach((fc) => {
        const flip = document.createElement('button');
        flip.type = 'button';
        flip.className = 'flashcard-flip-card';
        flip.innerHTML = '';
        const f = document.createElement('div');
        f.className = 'flashcard-face flashcard-face--front';
        const fTag = document.createElement('span');
        fTag.className = 'flashcard-tag';
        fTag.textContent = fc.tag || 'Clave';
        const fText = document.createElement('p');
        fText.className = 'flashcard-text';
        fText.textContent = fc.front;
        f.append(fTag, fText);

        const b = document.createElement('div');
        b.className = 'flashcard-face flashcard-face--back';
        const bTag = document.createElement('span');
        bTag.className = 'flashcard-tag flashcard-tag--answer';
        bTag.textContent = 'Respuesta';
        const bText = document.createElement('p');
        bText.className = 'flashcard-text';
        bText.textContent = fc.back;
        b.append(bTag, bText);

        flip.append(f, b);
        flip.addEventListener('click', () => flip.classList.toggle('is-flipped'));
        miniList.appendChild(flip);
      });

      const removeBtn = document.createElement('button');
      removeBtn.type = 'button';
      removeBtn.className = 'btn btn-ghost btn-sm';
      removeBtn.textContent = 'Quitar de guardadas';
      removeBtn.addEventListener('click', () => {
        flashcardStore.toggleSaveDeck({ id: deck.itemId }, []);
        showToast('Mazo quitado de guardadas');
      });

      card.append(head, h3, miniList, removeBtn);
      list.appendChild(card);
    });
    dom.reviewContentArea.appendChild(list);
    return;
  }

  // Tab 1: Due flashcards for today
  const due = flashcardStore.getDueCards();
  if (!due.length) {
    const empty = document.createElement('div');
    empty.className = 'empty-state';
    const up = stats.upcomingCount;
    empty.innerHTML = `<h2>¡Al día con tu repaso!</h2><p>${
      up > 0
        ? `Tienes ${up} tarjeta${up === 1 ? '' : 's'} programada${up === 1 ? '' : 's'} para los próximos días. Marca cualquier flashcard como «Repasar» en modo Texto para practicarla aquí.`
        : 'Cuando leas en modo Texto y marques una flashcard como «Repasar», aparecerá aquí con repetición espaciada (hoy, mañana, en 3 días).'
    }</p>`;
    const goFeed = document.createElement('button');
    goFeed.type = 'button';
    goFeed.className = 'btn btn-primary btn-sm';
    goFeed.textContent = 'Ir a leer en Texto';
    goFeed.addEventListener('click', () => {
      setConsumptionMode('text', { persist: true });
      switchView('feed');
    });
    empty.appendChild(goFeed);
    dom.reviewContentArea.appendChild(empty);
    return;
  }

  const list = document.createElement('div');
  list.className = 'review-cards-list';
  due.forEach((entry) => {
    const wrap = document.createElement('div');
    wrap.className = 'review-deck-card';

    const head = document.createElement('div');
    head.className = 'review-deck-card__head';
    const cat = document.createElement('span');
    cat.className = 'category-pill';
    cat.textContent = entry.categoryLabel || entry.category;
    const tag = document.createElement('span');
    tag.className = 'review-deck-card__source';
    tag.textContent = entry.tag || 'Repaso hoy';
    head.append(cat, tag);

    const flip = document.createElement('button');
    flip.type = 'button';
    flip.className = 'flashcard-flip-card';

    const f = document.createElement('div');
    f.className = 'flashcard-face flashcard-face--front';
    const fText = document.createElement('p');
    fText.className = 'flashcard-text';
    fText.textContent = entry.front;
    const fHint = document.createElement('span');
    fHint.className = 'flashcard-hint';
    fHint.textContent = 'Toca para girar y ver la respuesta';
    f.append(fText, fHint);

    const b = document.createElement('div');
    b.className = 'flashcard-face flashcard-face--back';
    const bTag = document.createElement('span');
    bTag.className = 'flashcard-tag flashcard-tag--answer';
    bTag.textContent = 'Respuesta';
    const bText = document.createElement('p');
    bText.className = 'flashcard-text';
    bText.textContent = entry.back;
    b.append(bTag, bText);

    flip.append(f, b);
    flip.addEventListener('click', () => flip.classList.toggle('is-flipped'));

    const actions = document.createElement('div');
    actions.className = 'flashcard-actions';

    const againBtn = document.createElement('button');
    againBtn.type = 'button';
    againBtn.className = 'fc-btn fc-btn--review';
    againBtn.textContent = 'Repasar (hoy)';
    againBtn.addEventListener('click', () => {
      flashcardStore.markReview({ id: entry.itemId, headline: entry.headline, category: entry.category, category_label: entry.categoryLabel }, { id: entry.fcId, tag: entry.tag, front: entry.front, back: entry.back });
      showToast('Se mantiene en Repaso hoy');
    });

    const knowBtn = document.createElement('button');
    knowBtn.type = 'button';
    knowBtn.className = 'fc-btn fc-btn--known';
    knowBtn.textContent = 'La sé ✓';
    knowBtn.addEventListener('click', () => {
      const updated = flashcardStore.markKnown({ id: entry.itemId, headline: entry.headline, category: entry.category, category_label: entry.categoryLabel }, { id: entry.fcId, tag: entry.tag, front: entry.front, back: entry.back });
      showToast(`¡Genial! Próximo repaso: ${flashcardStore.formatNextIntervalLabel(updated?.intervalDays ?? 1)}`);
    });

    actions.append(againBtn, knowBtn);
    wrap.append(head, flip, actions);
    list.appendChild(wrap);
  });
  dom.reviewContentArea.appendChild(list);
}

function renderSavedFlashcardsSummary() {
  if (!dom.accountFlashcardsCard || !flashcardStore) return;
  const stats = flashcardStore.getStats();
  dom.accountFlashcardsCard.replaceChildren();

  const head = document.createElement('div');
  head.className = 'panel-card__head';
  const wrap = document.createElement('div');
  const title = document.createElement('h2');
  title.className = 'panel-card__title';
  title.textContent = 'Tus flashcards y repaso';
  const desc = document.createElement('p');
  desc.className = 'panel-card__desc';
  desc.textContent = `${stats.dueCount} para repasar hoy · ${stats.savedDecksCount} mazos guardados.`;
  wrap.append(title, desc);

  const openBtn = document.createElement('button');
  openBtn.type = 'button';
  openBtn.className = 'btn btn-ghost btn-sm';
  openBtn.textContent = 'Abrir Repaso';
  openBtn.addEventListener('click', () => {
    state.reviewTab = stats.dueCount > 0 ? 'due' : 'saved';
    reviewDirty = true;
    switchView('review');
  });

  head.append(wrap, openBtn);
  dom.accountFlashcardsCard.appendChild(head);
}

/* ==========================================================================
   Onboarding Modal (PaperTok-inspired, Brand Swipe)
   ========================================================================== */

let onboardingSelectedTopics = new Set();
let onboardingChosenMode = 'video';

function openOnboardingModal() {
  if (!dom.onboardingModal || !dom.onboardingTopicsGrid) return;
  videoPlayer.stop();

  onboardingSelectedTopics = new Set();
  onboardingChosenMode = state.consumptionMode || 'video';

  // Pre-highlight any topics currently weighted >= 85% if reopening from Settings
  if (state.preferences.onboarding_completed) {
    CATEGORIES.forEach((cat) => {
      if ((state.preferences.weights?.[cat.slug] ?? 0) >= 85) {
        onboardingSelectedTopics.add(cat.slug);
      }
    });
  }

  dom.onboardingTopicsGrid.replaceChildren();
  CATEGORIES.forEach((cat) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `onboarding-topic-btn cat-${cat.slug}${onboardingSelectedTopics.has(cat.slug) ? ' is-selected' : ''}`;
    btn.dataset.topicSlug = cat.slug;
    btn.setAttribute('aria-pressed', String(onboardingSelectedTopics.has(cat.slug)));

    const dot = document.createElement('span');
    dot.className = 'onboarding-topic-dot';
    const lbl = document.createElement('span');
    lbl.textContent = cat.shortLabel || cat.label;
    btn.append(dot, lbl);

    btn.addEventListener('click', () => {
      if (onboardingSelectedTopics.has(cat.slug)) {
        onboardingSelectedTopics.delete(cat.slug);
      } else {
        onboardingSelectedTopics.add(cat.slug);
      }
      const sel = onboardingSelectedTopics.has(cat.slug);
      btn.classList.toggle('is-selected', sel);
      btn.setAttribute('aria-pressed', String(sel));
    });
    dom.onboardingTopicsGrid.appendChild(btn);
  });

  dom.onboardingModal.querySelectorAll('[data-onboarding-mode]').forEach((btn) => {
    const sel = btn.dataset.onboardingMode === onboardingChosenMode;
    btn.classList.toggle('is-selected', sel);
    btn.setAttribute('aria-pressed', String(sel));
  });

  if (dom.onboardingStep1) dom.onboardingStep1.hidden = false;
  if (dom.onboardingStep2) dom.onboardingStep2.hidden = true;
  dom.onboardingModal.hidden = false;
}

function bindOnboardingControls() {
  if (!dom.onboardingModal) return;

  dom.onboardingModal.querySelectorAll('[data-onboarding-mode]').forEach((btn) => {
    btn.addEventListener('click', () => {
      onboardingChosenMode = btn.dataset.onboardingMode === 'text' ? 'text' : 'video';
      dom.onboardingModal.querySelectorAll('[data-onboarding-mode]').forEach((b) => {
        const sel = b.dataset.onboardingMode === onboardingChosenMode;
        b.classList.toggle('is-selected', sel);
        b.setAttribute('aria-pressed', String(sel));
      });
    });
  });

  dom.btnOnboardingNext?.addEventListener('click', () => {
    if (dom.onboardingStep1) dom.onboardingStep1.hidden = true;
    if (dom.onboardingStep2) dom.onboardingStep2.hidden = false;
  });

  dom.btnOnboardingBack?.addEventListener('click', () => {
    if (dom.onboardingStep1) dom.onboardingStep1.hidden = false;
    if (dom.onboardingStep2) dom.onboardingStep2.hidden = true;
  });

  const finishOnboarding = async ({ skipped = false } = {}) => {
    let nextWeights = { ...state.preferences.weights };
    if (!skipped && onboardingSelectedTopics.size > 0) {
      const raw = {};
      CATEGORIES.forEach((cat) => {
        raw[cat.slug] = onboardingSelectedTopics.has(cat.slug) ? 1 : 0;
      });
      nextWeights = normalizeWeightsTo100(raw);
      state.preferences.active_mode = 'personalizado';
    } else if (skipped) {
      nextWeights = equalizeAllWeights();
    }
    state.preferences = {
      ...state.preferences,
      weights: nextWeights,
      consumption_mode: onboardingChosenMode,
      onboarding_completed: true
    };
    state.consumptionMode = onboardingChosenMode;
    syncModeAndLevelUI();
    dom.onboardingModal.hidden = true;

    await storage.savePreferences(state.preferences);
    renderAlgorithmView();
    renderAccountView();
    switchView('feed');
    await reloadFeedFromStart();
    showToast(
      onboardingChosenMode === 'text'
        ? '¡Listo! Feed abierto en Texto con flashcards'
        : '¡Listo! Feed personalizado en Vídeo de gráficas'
    );
  };

  dom.btnOnboardingSkip?.addEventListener('click', () => finishOnboarding({ skipped: true }));
  dom.btnOnboardingStart?.addEventListener('click', () => finishOnboarding({ skipped: false }));
}

/* ==========================================================================
   Clean Full-Screen Black Simple Summary Overlay (v8.0)
   ========================================================================== */

let simpleOverlayReturnState = { wasPlaying: false, cardEl: null, itemId: '' };

function isSimpleOverlayOpen() {
  const overlay = document.getElementById('simple-summary-overlay');
  return Boolean(overlay && !overlay.hidden);
}

function openSimpleOverlay(item) {
  const overlay = document.getElementById('simple-summary-overlay');
  if (!overlay || !item) return;

  // Pause active video/audio immediately & clear any selected diagram pill so zero layers linger
  const wasPlaying =
    Boolean(videoPlayer.activeCard) &&
    !videoPlayer.isPaused &&
    (Boolean(videoPlayer.diagramPlayer?.isActive) || Boolean(videoPlayer.isPlaying) || !videoPlayer.isFinished);
  simpleOverlayReturnState = { wasPlaying, cardEl: videoPlayer.activeCard || null, itemId: item.id || '' };
  videoPlayer.diagramPlayer?.engine?.clearSelection?.();
  if (videoPlayer.activeCard && !videoPlayer.isPaused) {
    videoPlayer.pause();
  }

  const catEl = document.getElementById('simple-overlay-category');
  const titleEl = document.getElementById('simple-overlay-title');
  const pointsEl = document.getElementById('simple-overlay-points');
  const actionBox = document.getElementById('simple-overlay-action');
  const actionText = document.getElementById('simple-overlay-action-text');
  const sourceEl = document.getElementById('simple-overlay-source');

  if (catEl) {
    catEl.textContent = item.category_label || CATEGORY_MAP[item.category]?.label || item.category || '';
  }
  if (titleEl) {
    titleEl.textContent = item.headline || 'Resumen simple';
  }

  const study = item.study || buildFallbackStudyFromItem(item);
  const rawPoints = Array.isArray(study?.simple_summary) && study.simple_summary.length > 0
    ? study.simple_summary
    : Array.isArray(study?.summary_sentences) && study.summary_sentences.length > 0
      ? study.summary_sentences.slice(0, 4)
      : Array.isArray(item.summary_beats)
        ? item.summary_beats
        : [];

  if (pointsEl) {
    pointsEl.replaceChildren();
    rawPoints.filter(Boolean).slice(0, 5).forEach((line) => {
      const li = document.createElement('li');
      li.textContent = String(line).trim();
      pointsEl.appendChild(li);
    });
  }

  const cleanTakeaway = stripTakeawayPrefix(item.takeaway || '');
  if (actionBox && actionText) {
    if (cleanTakeaway) {
      actionText.textContent = cleanTakeaway;
      actionBox.hidden = false;
    } else {
      actionBox.hidden = true;
    }
  }

  if (sourceEl) {
    const srcLabel = item.source_name || 'Fuente verificada';
    const dateLabel = formatShortDate(item.published_at);
    sourceEl.textContent = dateLabel ? `Fuente: ${srcLabel} · ${dateLabel}` : `Fuente: ${srcLabel}`;
  }

  document.body.classList.add('is-simple-overlay-open');
  overlay.setAttribute('aria-hidden', 'false');
  overlay.hidden = false;
  const closeBtn = document.getElementById('btn-close-simple-bottom');
  if (closeBtn) closeBtn.focus({ preventScroll: true });
}

function closeSimpleOverlay(ev) {
  if (ev && typeof ev.stopPropagation === 'function') {
    ev.stopPropagation();
  }
  const overlay = document.getElementById('simple-summary-overlay');
  if (!overlay || overlay.hidden) return;
  overlay.hidden = true;
  overlay.setAttribute('aria-hidden', 'true');
  document.body.classList.remove('is-simple-overlay-open');

  // Ensure the active card stage has zero stray selection pill or mixed layers
  videoPlayer.diagramPlayer?.engine?.clearSelection?.();
  if (
    simpleOverlayReturnState.wasPlaying &&
    videoPlayer.activeCard &&
    videoPlayer.isPaused &&
    (!simpleOverlayReturnState.itemId || videoPlayer.activeItem?.id === simpleOverlayReturnState.itemId)
  ) {
    videoPlayer.resume();
  }
  simpleOverlayReturnState = { wasPlaying: false, cardEl: null, itemId: '' };
}

function bindSimpleOverlayControls() {
  document.getElementById('btn-close-simple-top')?.addEventListener('click', closeSimpleOverlay);
  document.getElementById('btn-close-simple-bottom')?.addEventListener('click', closeSimpleOverlay);
}

/* ==========================================================================
   Topic Weight & Source Bottom Sheet (Tap Topic Pill on Any Piece)
   ========================================================================== */

function openTopicSheet(item) {
  if (!dom.topicSheetBackdrop || !item) return;
  state.activeTopicItem = item;
  const cat = CATEGORY_MAP[item.category];
  const weight = Math.round(state.preferences.weights?.[item.category] ?? cat?.defaultWeight ?? 70);

  if (dom.topicSheetTitle) dom.topicSheetTitle.textContent = item.category_label || cat?.label || item.category;
  if (dom.topicSheetWeightVal) dom.topicSheetWeightVal.textContent = `${weight} %`;
  if (dom.topicSheetSource) {
    const url = safeUrl(item.source_url) || '#';
    dom.topicSheetSource.href = url;
    dom.topicSheetSource.textContent = `Fuente verificada: ${item.source_name || 'Abrir enlace'} ↗`;
  }
  dom.topicSheetBackdrop.hidden = false;
}

function closeTopicSheet() {
  if (dom.topicSheetBackdrop) dom.topicSheetBackdrop.hidden = true;
  state.activeTopicItem = null;
}

function bindTopicSheetControls() {
  if (!dom.topicSheetBackdrop) return;
  dom.btnTopicSheetClose?.addEventListener('click', closeTopicSheet);
  dom.topicSheetBackdrop.addEventListener('click', (e) => {
    if (e.target === dom.topicSheetBackdrop) closeTopicSheet();
  });

  const adjustTopic = async (delta, closeAfter = false) => {
    const item = state.activeTopicItem;
    if (!item) return;
    const res = applyWeightDelta(state.preferences, item.category, delta);
    state.preferences = res.nextPreferences;
    if (dom.topicSheetWeightVal) dom.topicSheetWeightVal.textContent = `${res.newWeight} %`;
    await storage.savePreferences(state.preferences);
    renderAlgorithmView();
    updateBadgesAndMeta();
    showToast(formatWeightAdjustmentToast(res.categoryLabel, delta, res.appliedDelta, res.newWeight));
    if (closeAfter) {
      closeTopicSheet();
      await reloadFeedFromStart({ preserveItemId: item.id });
    }
  };

  dom.btnTopicMinus?.addEventListener('click', () => adjustTopic(-10, false));
  dom.btnTopicPlus?.addEventListener('click', () => adjustTopic(10, false));
  dom.btnTopicMore?.addEventListener('click', () => adjustTopic(15, true));
  dom.btnTopicLess?.addEventListener('click', () => adjustTopic(-20, true));
}

/* ==========================================================================
   Swipe v7.5 — Voice Variety Preferences (6 Verified Gemini Spanish Voices)
   ========================================================================== */

function getActiveVoiceOverride() {
  const pref = state.preferences?.voice_preference || 'varied';
  return pref === 'varied' ? '' : pref;
}

const voicePreviewState = {
  audioEl: null,
  playingVoiceId: '',
  phraseCursor: {},
  preloaded: false
};

function stopVoicePreview() {
  if (voicePreviewState.audioEl) {
    try {
      voicePreviewState.audioEl.pause();
      voicePreviewState.audioEl.currentTime = 0;
    } catch {
      // ignore
    }
  }
  voicePreviewState.playingVoiceId = '';
  document.querySelectorAll('.voice-chip__play.is-playing').forEach((btn) => {
    btn.classList.remove('is-playing');
    btn.setAttribute('aria-pressed', 'false');
    btn.innerHTML = '<svg viewBox="0 0 24 24" width="15" height="15" fill="currentColor" aria-hidden="true"><polygon points="7 5 19 12 7 19 7 5"/></svg>';
  });
}

const voicePreviewBlobCache = new Map();
const voicePreviewErrorCache = new Map();

function setVoicePreviewStatus(msg, isError = false) {
  const el = document.getElementById('voice-preview-status');
  if (!el) return;
  if (!msg) {
    el.hidden = true;
    el.textContent = '';
    el.classList.remove('is-error');
    return;
  }
  el.hidden = false;
  el.textContent = msg;
  el.classList.toggle('is-error', Boolean(isError));
}

function preloadVoicePreviewAudio() {
  if (typeof fetch !== 'function') return;
  if (voicePreviewState.preloaded) return;
  voicePreviewState.preloaded = true;
  // Preload phrase=0 for all 6 voices as Blob URLs so tapping Play on iPhone is 100% synchronous & instant!
  VOICE_CATALOG.forEach((v) => {
    [0, 1].forEach((pIdx) => {
      const key = `${v.id}:${pIdx}`;
      if (voicePreviewBlobCache.has(key)) return;
      const url = `/api/audio/preview/${encodeURIComponent(v.id)}?phrase=${pIdx}&v=v2-es&lang=es-ES`;
      fetch(url, { method: 'GET', cache: 'default' })
        .then(async (res) => {
          const ct = res.headers.get('content-type') || '';
          if (res.ok && ct.startsWith('audio/')) {
            const blob = await res.blob();
            if (blob && blob.size > 128) {
              voicePreviewBlobCache.set(key, URL.createObjectURL(blob));
              voicePreviewErrorCache.delete(key);
            }
          } else {
            const errJson = await res.json().catch(() => null);
            const reason = errJson?.message || (res.status === 503 ? 'Cuota diaria de voz agotada' : `HTTP ${res.status}`);
            voicePreviewErrorCache.set(key, reason);
          }
        })
        .catch(() => {
          voicePreviewErrorCache.set(key, 'Sin conexión para cargar el saludo');
        });
    });
  });
}

async function playVoicePreview(voiceId, btnEl) {
  if (!voiceId) return;
  if (voicePreviewState.playingVoiceId === voiceId) {
    stopVoicePreview();
    setVoicePreviewStatus('');
    return;
  }
  stopVoicePreview();
  if (videoPlayer?.activeCard && !videoPlayer.isPaused) {
    videoPlayer.pause();
  }
  const nextIdx = ((voicePreviewState.phraseCursor[voiceId] ?? -1) + 1) % 3;
  voicePreviewState.phraseCursor[voiceId] = nextIdx;
  const cacheKey = `${voiceId}:${nextIdx}`;

  if (!voicePreviewState.audioEl) {
    const a = document.createElement('audio');
    a.playsInline = true;
    a.setAttribute('playsinline', '');
    a.setAttribute('webkit-playsinline', '');
    a.preload = 'auto';
    a.addEventListener('ended', () => {
      stopVoicePreview();
      setVoicePreviewStatus('');
    });
    a.addEventListener('error', () => {
      const reason = voicePreviewErrorCache.get(cacheKey) || 'No se pudo reproducir el saludo (cuota diaria o red).';
      stopVoicePreview();
      setVoicePreviewStatus(`${voiceId}: ${reason}`, true);
      showToast(reason);
    });
    voicePreviewState.audioEl = a;
  }

  voicePreviewState.playingVoiceId = voiceId;
  if (btnEl) {
    btnEl.classList.add('is-playing');
    btnEl.setAttribute('aria-pressed', 'true');
    btnEl.innerHTML = '<svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="2"/></svg>';
  }

  const cachedBlobUrl = voicePreviewBlobCache.get(cacheKey) || voicePreviewBlobCache.get(`${voiceId}:0`);
  if (cachedBlobUrl) {
    // Synchronous Blob play inside user gesture -> works on first tap on iPhone!
    voicePreviewState.audioEl.src = cachedBlobUrl;
    setVoicePreviewStatus(`Escuchando a ${voiceId} (saludo ${voicePreviewBlobCache.has(cacheKey) ? nextIdx + 1 : 1}/3)`);
    try {
      await voicePreviewState.audioEl.play();
    } catch {
      stopVoicePreview();
      setVoicePreviewStatus(`${voiceId}: toca otra vez para activar el sonido en iPhone.`, true);
    }
    return;
  }

  const previewUrl = `/api/audio/preview/${encodeURIComponent(voiceId)}?phrase=${nextIdx}&v=v2-es&lang=es-ES`;
  setVoicePreviewStatus(`Cargando saludo de ${voiceId}…`);
  try {
    const res = await fetch(previewUrl, { method: 'GET', cache: 'default' });
    const ct = res.headers.get('content-type') || '';
    if (!res.ok || !ct.startsWith('audio/')) {
      const errJson = await res.json().catch(() => null);
      const reason = errJson?.message || (res.status === 503 ? 'Cuota diaria de voz agotada hasta mañana' : `Error HTTP ${res.status}`);
      voicePreviewErrorCache.set(cacheKey, reason);
      stopVoicePreview();
      setVoicePreviewStatus(`${voiceId}: ${reason}`, true);
      showToast(reason);
      return;
    }
    const blob = await res.blob();
    const bUrl = URL.createObjectURL(blob);
    voicePreviewBlobCache.set(cacheKey, bUrl);
    if (voicePreviewState.playingVoiceId !== voiceId) return;
    voicePreviewState.audioEl.src = bUrl;
    await voicePreviewState.audioEl.play();
    setVoicePreviewStatus(`Escuchando a ${voiceId} (saludo ${nextIdx + 1}/3)`);
  } catch {
    stopVoicePreview();
    const msg = 'No se pudo cargar el saludo (revisa conexión o cuota).';
    setVoicePreviewStatus(`${voiceId}: ${msg}`, true);
    showToast(msg);
  }
}

function formatSpeedLabel(speed) {
  const n = Number(speed) || 1;
  return `${String(n % 1 === 0 ? n.toFixed(0) : n.toFixed(2).replace(/0$/, '')).replace('.', ',')}×`;
}

function renderSpeedPreferencesUI() {
  const speed = Math.min(5, Math.max(0.25, Number(state.preferences?.playback_speed) || 1));
  const valueEl = document.getElementById('settings-speed-value');
  const rangeEl = document.getElementById('settings-speed-range');
  if (valueEl) valueEl.textContent = formatSpeedLabel(speed);
  if (rangeEl) rangeEl.value = String(speed);
  document.querySelectorAll('#settings-speed-presets [data-speed-preset]').forEach((btn) => {
    const presetVal = Number(btn.dataset.speedPreset);
    const active = Math.abs(presetVal - speed) < 0.01;
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-pressed', String(active));
  });
}

function bindSpeedPreferencesControls() {
  const rangeEl = document.getElementById('settings-speed-range');
  const presetsWrap = document.getElementById('settings-speed-presets');

  const applySpeed = async (rawVal, { toast = false } = {}) => {
    const speed = Math.min(5, Math.max(0.25, Math.round((Number(rawVal) || 1) * 4) / 4));
    state.preferences = { ...state.preferences, playback_speed: speed };
    videoPlayer.setBaseSpeed(speed);
    renderSpeedPreferencesUI();
    await storage.savePreferences(state.preferences);
    if (toast) showToast(`Velocidad de vídeo: ${formatSpeedLabel(speed)}`);
  };

  rangeEl?.addEventListener('input', () => {
    const speed = Math.min(5, Math.max(0.25, Math.round((Number(rangeEl.value) || 1) * 4) / 4));
    const valueEl = document.getElementById('settings-speed-value');
    if (valueEl) valueEl.textContent = formatSpeedLabel(speed);
    videoPlayer.setBaseSpeed(speed);
  });
  rangeEl?.addEventListener('change', () => applySpeed(rangeEl.value, { toast: true }));

  presetsWrap?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-speed-preset]');
    if (!btn) return;
    applySpeed(btn.dataset.speedPreset, { toast: true });
  });
}

function renderVoicePreferencesUI() {
  const pref = state.preferences?.voice_preference || 'varied';
  const isVaried = pref === 'varied';
  const variedBtn = document.getElementById('btn-voice-mode-varied');
  const fixedBtn = document.getElementById('btn-voice-mode-fixed');
  const chipsWrap = document.getElementById('settings-voice-chips');

  if (variedBtn) {
    variedBtn.classList.toggle('is-active', isVaried);
    variedBtn.setAttribute('aria-pressed', String(isVaried));
  }
  if (fixedBtn) {
    fixedBtn.classList.toggle('is-active', !isVaried);
    fixedBtn.setAttribute('aria-pressed', String(!isVaried));
  }
  if (!chipsWrap) return;

  chipsWrap.replaceChildren();
  VOICE_CATALOG.forEach((voice) => {
    const row = document.createElement('div');
    const selected = !isVaried && pref === voice.id;
    row.className = `voice-chip-row${selected ? ' is-selected' : ''}`;

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `voice-chip${selected ? ' is-selected' : ''}`;
    btn.dataset.voiceId = voice.id;
    btn.setAttribute('aria-pressed', String(selected));
    const title = document.createElement('strong');
    title.textContent = voice.name || voice.id;
    const meta = document.createElement('span');
    meta.textContent = `${voice.gender === 'F' ? 'Femenina' : 'Masculina'} · ${voice.tone || ''} · es-ES`;
    btn.append(title, meta);

    const playBtn = document.createElement('button');
    playBtn.type = 'button';
    playBtn.className = `voice-chip__play${voicePreviewState.playingVoiceId === voice.id ? ' is-playing' : ''}`;
    playBtn.dataset.voicePreviewId = voice.id;
    playBtn.setAttribute('aria-label', `Escuchar saludo de ${voice.id}`);
    playBtn.setAttribute('aria-pressed', String(voicePreviewState.playingVoiceId === voice.id));
    playBtn.innerHTML =
      voicePreviewState.playingVoiceId === voice.id
        ? '<svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="2"/></svg>'
        : '<svg viewBox="0 0 24 24" width="15" height="15" fill="currentColor" aria-hidden="true"><polygon points="7 5 19 12 7 19 7 5"/></svg>';

    row.append(btn, playBtn);
    chipsWrap.appendChild(row);
  });
}

function bindVoicePreferencesControls() {
  const variedBtn = document.getElementById('btn-voice-mode-varied');
  const fixedBtn = document.getElementById('btn-voice-mode-fixed');
  const chipsWrap = document.getElementById('settings-voice-chips');

  const saveVoicePref = async (nextPref, toastMsg) => {
    state.preferences = { ...state.preferences, voice_preference: nextPref, voice_language: 'es-ES' };
    renderVoicePreferencesUI();
    await storage.savePreferences(state.preferences);
    // Invalidate cached sync timings that belonged to a different voice so subtitles resync immediately
    [state.rankedItems, state.rawItems, state.searchPool].forEach((list) => {
      if (!Array.isArray(list)) return;
      list.forEach((it) => {
        if (it?.audio_sync && nextPref !== 'varied' && it.audio_sync.voice_name !== nextPref) {
          it.audio_sync = null;
        }
        if (it?._levelVariants && typeof it._levelVariants === 'object') {
          Object.values(it._levelVariants).forEach((v) => {
            if (v?.audio_sync && nextPref !== 'varied' && v.audio_sync.voice_name !== nextPref) {
              v.audio_sync = null;
            }
          });
        }
      });
    });
    // Hard-reset audio element + preload keys + Service Worker audio cache so old voice NEVER replays
    if (videoPlayer?.diagramPlayer?.audio?.resetForVoiceChange) {
      videoPlayer.diagramPlayer.audio.resetForVoiceChange();
    } else if (videoPlayer?.diagramPlayer?.audio?.preloadedKeys) {
      videoPlayer.diagramPlayer.audio.preloadedKeys.clear();
    }
    videoPlayer.stop();
    if (typeof caches !== 'undefined' && caches.keys) {
      caches.keys().then((keys) => {
        keys.filter((k) => k.startsWith('swipe-audio-')).forEach((k) => caches.delete(k).catch(() => {}));
      }).catch(() => {});
    }
    showToast(toastMsg);
    if (state.currentView === 'feed' && state.rankedItems[state.activeCardIndex]) {
      const cardEl = dom.feedViewport?.querySelector(`.swipe-card[data-index="${state.activeCardIndex}"]`);
      if (cardEl) activateCardForMode(cardEl, state.rankedItems[state.activeCardIndex], state.activeCardIndex);
    }
  };

  variedBtn?.addEventListener('click', () => saveVoicePref('varied', 'Voces variadas activadas en rotación'));
  fixedBtn?.addEventListener('click', () => {
    const current = state.preferences?.voice_preference;
    const fallbackId = current && current !== 'varied' ? current : VOICE_CATALOG[0]?.id || 'Kore';
    saveVoicePref(fallbackId, `Voz fija: ${fallbackId}`);
  });
  chipsWrap?.addEventListener('click', (e) => {
    const previewBtn = e.target.closest('[data-voice-preview-id]');
    if (previewBtn) {
      e.stopPropagation();
      playVoicePreview(previewBtn.dataset.voicePreviewId, previewBtn);
      return;
    }
    const chip = e.target.closest('[data-voice-id]');
    if (!chip) return;
    const vid = chip.dataset.voiceId;
    saveVoicePref(vid, `Voz favorita fijada: ${vid}`);
  });
}

/* ==========================================================================
   Swipe v7.5 — 1-Tap Share-to-Chat Sheet & Open Shared Piece
   ========================================================================== */

function closeShareSheet() {
  const bd = document.getElementById('share-sheet-backdrop');
  if (bd) bd.hidden = true;
  shareSheetItem = null;
}

async function openShareSheet(item) {
  const bd = document.getElementById('share-sheet-backdrop');
  const hl = document.getElementById('share-sheet-headline');
  const body = document.getElementById('share-sheet-body');
  if (!bd || !body || !item) return;

  shareSheetItem = item;
  if (hl) hl.textContent = item.headline || 'Pieza de Swipe';
  bd.hidden = false;

  const makeAiShareBtn = () => {
    const aiBtn = document.createElement('button');
    aiBtn.type = 'button';
    aiBtn.className = 'share-sheet__conv share-sheet__conv--ai';
    const aiTitle = document.createElement('strong');
    aiTitle.textContent = '✦ Asistente Swipe (IA)';
    const aiMeta = document.createElement('span');
    aiMeta.textContent = 'Preguntar';
    aiBtn.append(aiTitle, aiMeta);
    aiBtn.addEventListener('click', () => {
      closeShareSheet();
      switchView('chat');
      chatView?.openAiWithArticle(item);
    });
    return aiBtn;
  };

  if (!chatService?.isAuthenticated()) {
    body.replaceChildren(makeAiShareBtn());
    const authBox = document.createElement('div');
    authBox.className = 'share-sheet__auth';
    const p = document.createElement('p');
    p.textContent = 'O inicia sesión en Chat para enviarla a tus contactos o grupos.';
    const goBtn = document.createElement('button');
    goBtn.type = 'button';
    goBtn.className = 'btn btn-ghost btn-sm';
    goBtn.textContent = 'Ir a Chat';
    goBtn.addEventListener('click', () => {
      closeShareSheet();
      if (chatView) chatView.screen = 'inbox';
      switchView('chat');
    });
    authBox.append(p, goBtn);
    body.appendChild(authBox);
    return;
  }

  body.replaceChildren(makeAiShareBtn());
  const loadingP = document.createElement('p');
  loadingP.className = 'share-sheet__loading';
  loadingP.textContent = 'Cargando tus chats…';
  body.appendChild(loadingP);
  try {
    const data = await chatService.getConversations();
    const convs = (data.conversations || []).filter((c) => c.my_status === 'accepted');
    body.replaceChildren(makeAiShareBtn());
    if (!convs.length) {
      const emptyBox = document.createElement('div');
      emptyBox.className = 'share-sheet__auth';
      const ep = document.createElement('p');
      ep.textContent = 'Aún no tienes chats con personas. Abre Chat para buscar un @usuario.';
      emptyBox.appendChild(ep);
      body.appendChild(emptyBox);
      return;
    }

    convs.slice(0, 10).forEach((c) => {
      const row = document.createElement('button');
      row.type = 'button';
      row.className = 'share-sheet__conv';
      const nameEl = document.createElement('strong');
      nameEl.textContent = c.name || 'Chat';
      const actionEl = document.createElement('span');
      actionEl.textContent = 'Enviar';
      row.append(nameEl, actionEl);
      row.addEventListener('click', async () => {
        row.disabled = true;
        actionEl.textContent = 'Enviando…';
        try {
          await chatService.sendMessage(c.id, { shared_article_id: item.id });
          showToast(`Enviada a ${c.name || 'chat'}`);
          closeShareSheet();
        } catch (err) {
          showToast(err.message || 'No se pudo enviar');
          row.disabled = false;
          actionEl.textContent = 'Enviar';
        }
      });
      body.appendChild(row);
    });
  } catch (err) {
    const p = document.createElement('p');
    p.className = 'share-sheet__loading';
    p.textContent = err.message || 'Error al cargar chats.';
    body.replaceChildren(p);
  }
}

function bindShareSheetControls() {
  const bd = document.getElementById('share-sheet-backdrop');
  if (!bd) return;
  document.getElementById('btn-share-sheet-close')?.addEventListener('click', closeShareSheet);
  bd.addEventListener('click', (e) => {
    if (e.target === bd) closeShareSheet();
  });
  document.getElementById('btn-share-native')?.addEventListener('click', async () => {
    const it = shareSheetItem;
    closeShareSheet();
    if (it) await handleNativeOrCopyShare(it, 'native');
  });
  document.getElementById('btn-share-copy')?.addEventListener('click', async () => {
    const it = shareSheetItem;
    closeShareSheet();
    if (it) await handleNativeOrCopyShare(it, 'copy');
  });
}

async function openArticleFromChat(articleId) {
  if (!articleId) return;
  let item = state.rankedItems.find((x) => x.id === articleId);
  if (!item) {
    try {
      const res = await fetch('/api/feed?limit=100&content_mode=todas');
      if (res.ok) {
        const data = await res.json();
        item = (data.items || []).find((x) => x.id === articleId) || null;
      }
    } catch {
      // ignore
    }
  }
  if (item) {
    await openItemInFeed(item);
  } else {
    switchView('feed');
    showToast('Abriendo tu feed de Swipe');
  }
}

init();
