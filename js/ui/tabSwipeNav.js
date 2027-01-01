/**
 * Swipe v14.5 — Smooth Horizontal Tab Swipe Navigation
 *
 * Supports:
 * - Touch drag (mobile & iPad) with 60fps finger tracking, elastic edge bounce
 *   and strict axis lock so vertical scroll / vertical Reels swipe / taps /
 *   double-taps / 2x hold / scrubbers / flashcards / horizontal chips never break.
 * - Horizontal trackpad swipe (`wheel`) with strict horizontal dominance,
 *   accumulation threshold and cooldown — never blocks vertical wheel scroll.
 * - Desktop mouse drag on non-selectable empty/header areas (never interferes
 *   with text selection or interactive controls).
 * - Discreet Liquid Glass 7-dot + label indicator (`.tab-swipe-indicator`) that
 *   never captures pointer events or covers video/subtitles/actions.
 */

export const MENU_TAB_ORDER = [
  'feed',
  'community',
  'search',
  'chat',
  'review',
  'saved',
  'account'
];

const DEFAULT_TAB_LABELS = {
  feed: 'Inicio',
  community: 'Comunidad',
  search: 'Buscar',
  chat: 'Chat',
  review: 'Repaso',
  saved: 'Guardados',
  account: 'Ajustes'
};

// Interactive controls & gestures that tab-swipe must NEVER hijack
const INTERACTIVE_EXCLUDE_SELECTOR = [
  'input',
  'textarea',
  'select',
  'option',
  '[contenteditable="true"]',
  '[contenteditable=""]',
  '[type="range"]',
  '.slider-row',
  '.feed-picker-slider',
  '.speed-slider-row',
  '.speed-range',
  '.video-progress',
  '.video-progress-bar',
  '.video-scrubber',
  '.acted-progress-bar',
  '.scrubber',
  '.compare-slider',
  '.flashcard',
  '.flashcards-stage',
  '.study-flashcards',
  '.study-flashcards-list',
  '.study-flashcards-section',
  '.flashcard-flip-card',
  '.card-flashcards',
  '.carousel',
  '.filter-chips',
  '.filter-chips-bar',
  '.filter-bar',
  '.chips-row',
  '.politics-submenu',
  '.segmented-pill',
  '.theme-segmented',
  '.level-segmented',
  '.mode-pill-switch',
  '.comm-mode-switch',
  '.card-action-rail',
  '.comm-rail',
  '.feed-header-island',
  '#view-account .panel-header',
  '[data-no-tab-swipe]'
].join(', ');

// Additional elements excluded for desktop mouse dragging so text selection
// and normal clicks work 100% naturally
const MOUSE_SELECTABLE_EXCLUDE_SELECTOR = [
  'p',
  'span',
  'h1',
  'h2',
  'h3',
  'h4',
  'li',
  'a',
  'button',
  'label',
  'code',
  'pre',
  'input',
  'textarea',
  'select',
  'summary',
  'strong',
  'em',
  '.chat-bubble',
  '.study-body',
  '.card-title',
  '.card-headline',
  '.card-summary',
  '.study-summary',
  '.study-takeaway',
  '.flashcard-text'
].join(', ');

const AXIS_CHECK_DISTANCE = 10;
const AXIS_LOCK_MIN_DX = 14;
const AXIS_HORIZONTAL_RATIO = 1.5;
const MAX_HOLD_BEFORE_LOCK_MS = 260;

const COMMIT_VELOCITY_PX_MS = 0.40;
const COMMIT_VELOCITY_MIN_DX = 28;
const COMMIT_DISTANCE_RATIO = 0.20;
const COMMIT_DISTANCE_CAP_PX = 76;

const EDGE_RESISTANCE = 0.24;
const EDGE_MAX_OFFSET_PX = 48;

const WHEEL_RATIO = 1.8;
const WHEEL_MIN_EVENT_DX = 18;
const WHEEL_COMMIT_ACC_PX = 70;
const WHEEL_COOLDOWN_MS = 520;
const WHEEL_IDLE_RESET_MS = 220;
const TRANSITION_LOCK_FALLBACK_MS = 360;

const ENTER_CLASSES = [
  'tab-swipe-enter-from-right',
  'tab-swipe-enter-from-left',
  'tab-swipe-enter-right',
  'tab-swipe-enter-left'
];

function clamp(val, min, max) {
  return Math.max(min, Math.min(max, val));
}

function prefersReducedMotion() {
  try {
    return Boolean(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  } catch {
    return false;
  }
}

function isExcludedTarget(target) {
  const el = target instanceof Element ? target : target?.parentElement || null;
  if (!el) return false;
  return Boolean(el.closest(INTERACTIVE_EXCLUDE_SELECTOR));
}

function isMouseSelectableTarget(target) {
  const el = target instanceof Element ? target : target?.parentElement || null;
  if (!el) return true;
  if (el.closest(INTERACTIVE_EXCLUDE_SELECTOR)) return true;
  return Boolean(el.closest(MOUSE_SELECTABLE_EXCLUDE_SELECTOR));
}

/**
 * Returns true if any ancestor between `target` and `rootEl` is horizontally
 * scrollable (`overflow-x: auto|scroll`, `scrollWidth > clientWidth + 6`)
 * and still has room to scroll in the direction of `dx`.
 * - `dx < 0`: finger moves left / user scrolls right -> needs scrollLeft < max
 * - `dx > 0`: finger moves right / user scrolls left -> needs scrollLeft > 0
 */
function canScrollHorizontallyInDirection(target, rootEl, dx) {
  if (!dx) return false;
  let el = target instanceof Element ? target : target?.parentElement || null;
  while (el && el !== rootEl && el !== document.body && el !== document.documentElement) {
    if (el.scrollWidth > el.clientWidth + 6) {
      const style = window.getComputedStyle(el);
      const ox = style.overflowX;
      if (ox === 'auto' || ox === 'scroll') {
        const maxScroll = el.scrollWidth - el.clientWidth;
        if (dx < 0 && el.scrollLeft < maxScroll - 2) return true;
        if (dx > 0 && el.scrollLeft > 2) return true;
      }
    }
    el = el.parentElement;
  }
  return false;
}

export function initTabSwipeNav({
  mainEl,
  getActiveView,
  onSwitchView,
  isBlocked,
  getTabLabel
} = {}) {
  if (!mainEl || typeof onSwitchView !== 'function') {
    return {
      syncActive() {},
      destroy() {}
    };
  }

  const labelFor = (viewName) => {
    if (typeof getTabLabel === 'function') {
      const custom = getTabLabel(viewName);
      if (custom) return custom;
    }
    return DEFAULT_TAB_LABELS[viewName] || viewName || '';
  };

  const isNavBlocked = () => {
    if (document.body?.classList?.contains('is-simple-overlay-open')) return true;
    try {
      return Boolean(typeof isBlocked === 'function' && isBlocked());
    } catch {
      return false;
    }
  };

  const getCurrentViewName = () => {
    try {
      return typeof getActiveView === 'function' ? getActiveView() : '';
    } catch {
      return '';
    }
  };

  const getViewSection = (viewName) => {
    if (viewName) {
      const exact = mainEl.querySelector(`.view-section[data-view="${viewName}"]`);
      if (exact) return exact;
    }
    return mainEl.querySelector('.view-section:not([hidden])');
  };

  // -------------------------------------------------------------------------
  // Discreet Liquid Glass Indicator (7 dots + brief label)
  // -------------------------------------------------------------------------
  const indicatorEl = document.createElement('div');
  indicatorEl.className = 'tab-swipe-indicator';
  indicatorEl.setAttribute('aria-hidden', 'true');

  const indicatorLabelEl = document.createElement('span');
  indicatorLabelEl.className = 'tab-swipe-indicator__label';

  const indicatorDotsEl = document.createElement('span');
  indicatorDotsEl.className = 'tab-swipe-indicator__dots';

  const dotEls = MENU_TAB_ORDER.map((tabName) => {
    const dot = document.createElement('span');
    dot.className = 'tab-swipe-indicator__dot';
    dot.dataset.tab = tabName;
    indicatorDotsEl.appendChild(dot);
    return dot;
  });

  indicatorEl.appendChild(indicatorLabelEl);
  indicatorEl.appendChild(indicatorDotsEl);
  mainEl.appendChild(indicatorEl);

  let indicatorHideTimer = null;
  let lastKnownView = getCurrentViewName();

  function updateIndicatorVisual(viewName, { previewView = null, dragging = false, flash = false, edge = '' } = {}) {
    const idx = MENU_TAB_ORDER.indexOf(viewName);
    if (idx === -1) {
      indicatorEl.hidden = true;
      indicatorEl.classList.remove('is-dragging', 'is-visible', 'is-edge-left', 'is-edge-right');
      return;
    }

    indicatorEl.hidden = false;
    indicatorEl.dataset.activeView = viewName;

    const highlightedView = previewView && MENU_TAB_ORDER.includes(previewView) ? previewView : viewName;
    indicatorLabelEl.textContent = labelFor(highlightedView);

    for (let i = 0; i < dotEls.length; i += 1) {
      const tab = MENU_TAB_ORDER[i];
      dotEls[i].classList.toggle('is-active', tab === viewName);
      dotEls[i].classList.toggle('is-preview', Boolean(previewView && tab === previewView && tab !== viewName));
    }

    indicatorEl.classList.toggle('is-dragging', dragging);
    indicatorEl.classList.toggle('is-edge-left', edge === 'left');
    indicatorEl.classList.toggle('is-edge-right', edge === 'right');

    if (dragging) {
      if (indicatorHideTimer) {
        clearTimeout(indicatorHideTimer);
        indicatorHideTimer = null;
      }
      indicatorEl.classList.add('is-visible');
    } else if (flash) {
      indicatorEl.classList.add('is-visible');
      if (indicatorHideTimer) clearTimeout(indicatorHideTimer);
      indicatorHideTimer = setTimeout(() => {
        indicatorHideTimer = null;
        indicatorEl.classList.remove('is-visible', 'is-edge-left', 'is-edge-right');
      }, 1050);
    } else {
      indicatorEl.classList.remove('is-edge-left', 'is-edge-right');
    }
  }

  // -------------------------------------------------------------------------
  // Animation & Transform Cleanup Helpers
  // -------------------------------------------------------------------------
  const activeTimers = new Set();
  let suppressClickUntil = 0;
  let isTransitionLocked = false;
  let transitionLockTimer = null;

  function unlockTransition() {
    if (transitionLockTimer) {
      clearTimeout(transitionLockTimer);
      transitionLockTimer = null;
    }
    isTransitionLocked = false;
  }

  function lockTransition(ms = TRANSITION_LOCK_FALLBACK_MS) {
    unlockTransition();
    isTransitionLocked = true;
    transitionLockTimer = setTimeout(() => {
      transitionLockTimer = null;
      isTransitionLocked = false;
    }, ms);
  }

  function scheduleTimer(fn, ms) {
    const id = setTimeout(() => {
      activeTimers.delete(id);
      fn();
    }, ms);
    activeTimers.add(id);
    return id;
  }

  function clearSectionAnimState(section) {
    if (!section) return;
    section.classList.remove('tab-swipe-dragging', 'tab-swipe-settling', ...ENTER_CLASSES);
    section.style.transform = '';
  }

  function settleSectionBack(section) {
    if (!section) return;
    section.classList.remove('tab-swipe-dragging', ...ENTER_CLASSES);
    if (prefersReducedMotion()) {
      section.style.transform = '';
      return;
    }
    section.classList.add('tab-swipe-settling');
    // Force layout flush so the transition to translate3d(0,0,0) always runs cleanly
    void section.offsetWidth;
    section.style.transform = 'translate3d(0, 0, 0)';

    let finished = false;
    const cleanup = () => {
      if (finished) return;
      finished = true;
      section.removeEventListener('transitionend', onEnd);
      section.classList.remove('tab-swipe-settling');
      section.style.transform = '';
    };
    const onEnd = (ev) => {
      if (ev.target === section && ev.propertyName === 'transform') {
        cleanup();
      }
    };
    section.addEventListener('transitionend', onEnd);
    scheduleTimer(cleanup, 320);
  }

  function playEnterAnimation(targetView, directionStep) {
    if (prefersReducedMotion()) {
      lockTransition(180);
      return;
    }
    const incoming = getViewSection(targetView);
    if (!incoming) {
      lockTransition(180);
      return;
    }
    lockTransition(TRANSITION_LOCK_FALLBACK_MS);
    clearSectionAnimState(incoming);
    // step > 0 (dx < 0, advancing right) -> new view enters from right
    // step < 0 (dx > 0, going back left) -> new view enters from left
    const enterCls = directionStep > 0 ? 'tab-swipe-enter-from-right' : 'tab-swipe-enter-from-left';
    void incoming.offsetWidth;
    incoming.classList.add(enterCls);

    let finished = false;
    const cleanup = () => {
      if (finished) return;
      finished = true;
      incoming.removeEventListener('animationend', onEnd);
      incoming.classList.remove(enterCls);
      unlockTransition();
    };
    const onEnd = (ev) => {
      if (ev.target === incoming) cleanup();
    };
    incoming.addEventListener('animationend', onEnd);
    scheduleTimer(cleanup, TRANSITION_LOCK_FALLBACK_MS);
  }

  function pulseEdgeNudge(section, viewName, directionStep) {
    lockTransition(320);
    updateIndicatorVisual(viewName, {
      flash: true,
      edge: directionStep < 0 ? 'left' : 'right'
    });
    if (!section || prefersReducedMotion()) return;
    clearSectionAnimState(section);
    const nudgePx = directionStep < 0 ? 18 : -18;
    section.classList.add('tab-swipe-dragging');
    section.style.transform = `translate3d(${nudgePx}px, 0, 0)`;
    requestAnimationFrame(() => {
      settleSectionBack(section);
    });
  }

  function commitSwitch(outgoingSection, currentView, targetView, directionStep) {
    if (isTransitionLocked) return;
    clearSectionAnimState(outgoingSection);
    suppressClickUntil = Date.now() + 260;
    onSwitchView(targetView);
    lastKnownView = targetView;
    updateIndicatorVisual(targetView, { flash: true });
    playEnterAnimation(targetView, directionStep);
  }

  // -------------------------------------------------------------------------
  // Shared Drag Session State (used by Touch & Desktop Mouse)
  // -------------------------------------------------------------------------
  const drag = {
    active: false,
    source: '', // 'touch' | 'mouse'
    id: null,
    axis: '', // '' | 'x' | 'y'
    startX: 0,
    startY: 0,
    lastX: 0,
    lastDx: 0,
    startTime: 0,
    prevMoveX: 0,
    prevMoveTime: 0,
    recentVx: 0,
    startTarget: null,
    viewName: '',
    viewIndex: -1,
    sectionEl: null,
    rafId: 0,
    pendingAppliedDx: 0
  };

  function cancelPendingRaf() {
    if (drag.rafId) {
      cancelAnimationFrame(drag.rafId);
      drag.rafId = 0;
    }
  }

  function resetDragState() {
    cancelPendingRaf();
    drag.active = false;
    drag.source = '';
    drag.id = null;
    drag.axis = '';
    drag.startTarget = null;
    drag.sectionEl = null;
    drag.viewName = '';
    drag.viewIndex = -1;
    drag.lastDx = 0;
    drag.recentVx = 0;
  }

  function computeAppliedDx(rawDx, viewIndex) {
    const isAtLeftEdge = viewIndex === 0 && rawDx > 0;
    const isAtRightEdge = viewIndex === MENU_TAB_ORDER.length - 1 && rawDx < 0;
    if (isAtLeftEdge || isAtRightEdge) {
      return clamp(rawDx * EDGE_RESISTANCE, -EDGE_MAX_OFFSET_PX, EDGE_MAX_OFFSET_PX);
    }
    const vw = mainEl.clientWidth || window.innerWidth || 390;
    return clamp(rawDx, -vw, vw);
  }

  function flushDragFrame() {
    drag.rafId = 0;
    if (!drag.active || drag.axis !== 'x' || !drag.sectionEl) return;
    drag.sectionEl.style.transform = `translate3d(${drag.pendingAppliedDx}px, 0, 0)`;
  }

  function startDrag(source, id, clientX, clientY, target) {
    if (isNavBlocked() || isTransitionLocked) return false;
    const curView = getCurrentViewName();
    const curIdx = MENU_TAB_ORDER.indexOf(curView);
    if (curIdx === -1) return false;

    if (source === 'mouse') {
      if (isMouseSelectableTarget(target)) return false;
    } else if (isExcludedTarget(target)) {
      return false;
    }

    const sectionEl = getViewSection(curView);
    if (!sectionEl) return false;

    const now = Date.now();
    drag.active = true;
    drag.source = source;
    drag.id = id;
    drag.axis = '';
    drag.startX = clientX;
    drag.startY = clientY;
    drag.lastX = clientX;
    drag.lastDx = 0;
    drag.startTime = now;
    drag.prevMoveX = clientX;
    drag.prevMoveTime = now;
    drag.recentVx = 0;
    drag.startTarget = target;
    drag.viewName = curView;
    drag.viewIndex = curIdx;
    drag.sectionEl = sectionEl;
    return true;
  }

  function moveDrag(clientX, clientY) {
    if (!drag.active || drag.axis === 'y') return false;

    const now = Date.now();
    const dx = clientX - drag.startX;
    const dy = clientY - drag.startY;
    const absDx = Math.abs(dx);
    const absDy = Math.abs(dy);

    if (drag.axis === '') {
      // Wait for initial movement threshold
      if (absDx < AXIS_CHECK_DISTANCE && absDy < AXIS_CHECK_DISTANCE) {
        return false;
      }
      // If vertical dominates at all, abandon immediately for native vertical scroll / Reels
      if (absDy >= absDx) {
        drag.axis = 'y';
        return false;
      }
      // Respect long-press (2x speed hold on video in Inicio) before horizontal lock
      if (drag.viewName === 'feed' && now - drag.startTime > MAX_HOLD_BEFORE_LOCK_MS) {
        drag.axis = 'y';
        return false;
      }
      // Require clear horizontal dominance before locking
      if (absDx < AXIS_LOCK_MIN_DX || absDx <= absDy * AXIS_HORIZONTAL_RATIO) {
        return false;
      }
      // Re-check blocked state & horizontal scroll containers in this exact direction
      if (isNavBlocked() || canScrollHorizontallyInDirection(drag.startTarget, mainEl, dx)) {
        drag.axis = 'y';
        return false;
      }

      drag.axis = 'x';
      clearSectionAnimState(drag.sectionEl);
      drag.sectionEl.classList.add('tab-swipe-dragging');
      if (drag.source === 'mouse') {
        try {
          window.getSelection?.()?.removeAllRanges?.();
        } catch {}
      }
    }

    // Track instantaneous horizontal velocity (px/ms)
    const dt = now - drag.prevMoveTime;
    if (dt >= 12) {
      drag.recentVx = (clientX - drag.prevMoveX) / dt;
      drag.prevMoveX = clientX;
      drag.prevMoveTime = now;
    }

    drag.lastX = clientX;
    drag.lastDx = dx;
    drag.pendingAppliedDx = computeAppliedDx(dx, drag.viewIndex);

    if (!drag.rafId) {
      drag.rafId = requestAnimationFrame(flushDragFrame);
    }

    // Update discreet indicator with target preview or edge state
    const step = dx < 0 ? 1 : -1;
    const nextIdx = drag.viewIndex + step;
    const isEdge = nextIdx < 0 || nextIdx >= MENU_TAB_ORDER.length;
    const previewView = !isEdge && absDx >= 22 ? MENU_TAB_ORDER[nextIdx] : drag.viewName;
    updateIndicatorVisual(drag.viewName, {
      previewView,
      dragging: true,
      edge: isEdge ? (dx > 0 ? 'left' : 'right') : ''
    });

    return true;
  }

  function finishDrag(cancelled = false) {
    if (!drag.active) return;

    const wasHorizontal = drag.axis === 'x';
    const sectionEl = drag.sectionEl;
    const viewName = drag.viewName;
    const viewIndex = drag.viewIndex;
    const dx = drag.lastDx;
    const elapsed = Math.max(1, Date.now() - drag.startTime);
    const avgVx = dx / elapsed;
    const vx = Math.abs(drag.recentVx) > 0.02 ? drag.recentVx : avgVx;

    resetDragState();

    if (!wasHorizontal || !sectionEl) return;

    if (cancelled || isNavBlocked()) {
      settleSectionBack(sectionEl);
      updateIndicatorVisual(viewName, { flash: false });
      indicatorEl.classList.remove('is-visible', 'is-dragging', 'is-edge-left', 'is-edge-right');
      return;
    }

    const vw = mainEl.clientWidth || window.innerWidth || 390;
    const distanceThreshold = Math.min(vw * COMMIT_DISTANCE_RATIO, COMMIT_DISTANCE_CAP_PX);
    const absDx = Math.abs(dx);
    const velocitySameDir = vx * dx >= 0;
    const passesDistance = absDx >= distanceThreshold;
    const passesVelocity = velocitySameDir && Math.abs(vx) >= COMMIT_VELOCITY_PX_MS && absDx >= COMMIT_VELOCITY_MIN_DX;

    const step = dx < 0 ? 1 : -1;
    const targetIdx = viewIndex + step;
    const canSwitch = targetIdx >= 0 && targetIdx < MENU_TAB_ORDER.length;

    if (canSwitch && (passesDistance || passesVelocity)) {
      const targetView = MENU_TAB_ORDER[targetIdx];
      commitSwitch(sectionEl, viewName, targetView, step);
    } else {
      // Snap back smoothly (including elastic edge bounce)
      suppressClickUntil = Date.now() + 200;
      settleSectionBack(sectionEl);
      const isEdge = !canSwitch && absDx >= 18;
      updateIndicatorVisual(viewName, {
        flash: isEdge,
        edge: isEdge ? (dx > 0 ? 'left' : 'right') : ''
      });
      if (!isEdge) {
        indicatorEl.classList.remove('is-visible', 'is-dragging', 'is-edge-left', 'is-edge-right');
      }
    }
  }

  // -------------------------------------------------------------------------
  // 1. Touch Events (Mobile & iPad)
  // -------------------------------------------------------------------------
  function findTouchById(touchList, id) {
    for (let i = 0; i < touchList.length; i += 1) {
      if (touchList[i].identifier === id) return touchList[i];
    }
    return null;
  }

  function onTouchStart(e) {
    // Multi-touch (pinch/zoom): cancel any ongoing drag immediately
    if (e.touches.length > 1) {
      if (drag.active && drag.source === 'touch') {
        finishDrag(true);
      }
      return;
    }
    if (drag.active) return;
    const t = e.touches[0];
    if (!t) return;
    startDrag('touch', t.identifier, t.clientX, t.clientY, e.target);
  }

  function onTouchMove(e) {
    if (!drag.active || drag.source !== 'touch') return;
    if (e.touches.length > 1) {
      finishDrag(true);
      return;
    }
    const t = findTouchById(e.touches, drag.id);
    if (!t) return;

    const lockedHorizontal = moveDrag(t.clientX, t.clientY);
    // Only preventDefault AFTER horizontal axis is confirmed so vertical
    // scrolling and native Reels swiping stay 100% smooth
    if (lockedHorizontal && e.cancelable) {
      e.preventDefault();
    }
  }

  function onTouchEnd(e) {
    if (!drag.active || drag.source !== 'touch') return;
    const ended = findTouchById(e.changedTouches, drag.id);
    if (!ended) return;
    finishDrag(false);
  }

  function onTouchCancel() {
    if (!drag.active || drag.source !== 'touch') return;
    finishDrag(true);
  }

  // -------------------------------------------------------------------------
  // 2. Desktop Mouse Pointer Drag (only on non-selectable areas)
  // -------------------------------------------------------------------------
  function onPointerDown(e) {
    if (e.pointerType !== 'mouse' || e.button !== 0) return;
    if (drag.active) return;
    startDrag('mouse', e.pointerId, e.clientX, e.clientY, e.target);
  }

  function onPointerMove(e) {
    if (!drag.active || drag.source !== 'mouse' || e.pointerId !== drag.id) return;
    if ((e.buttons & 1) === 0) {
      finishDrag(true);
      return;
    }
    moveDrag(e.clientX, e.clientY);
  }

  function onPointerUp(e) {
    if (!drag.active || drag.source !== 'mouse' || e.pointerId !== drag.id) return;
    finishDrag(false);
  }

  function onPointerCancel(e) {
    if (!drag.active || drag.source !== 'mouse' || e.pointerId !== drag.id) return;
    finishDrag(true);
  }

  // -------------------------------------------------------------------------
  // 3. Horizontal Trackpad Swipe (`wheel`, always passive — never blocks Y)
  // -------------------------------------------------------------------------
  let wheelAccX = 0;
  let wheelLastTime = 0;
  let wheelCooldownUntil = 0;
  let wheelGestureConsumed = false;
  let wheelGestureStep = 0;

  function onWheel(e) {
    const absX = Math.abs(e.deltaX);
    const absY = Math.abs(e.deltaY);

    // Strictly ignore vertical or weak horizontal wheel events
    if (absX < WHEEL_MIN_EVENT_DX || absX <= absY * WHEEL_RATIO) {
      return;
    }

    const now = Date.now();
    // Reset gesture state only after a genuine quiet gap (no inertial tail)
    if (now - wheelLastTime > WHEEL_IDLE_RESET_MS) {
      wheelAccX = 0;
      wheelGestureConsumed = false;
      wheelGestureStep = 0;
    }
    // Always extend the silence window while horizontal wheel events continue arriving
    wheelLastTime = now;

    // One gesture = strictly one section: block while animation lock or cooldown is active
    if (isTransitionLocked || now < wheelCooldownUntil) {
      wheelAccX = 0;
      return;
    }

    const eventStep = e.deltaX > 0 ? 1 : -1;
    // Ignore same-direction inertial tail even after cooldown expires until quiet gap
    if (wheelGestureConsumed && eventStep === wheelGestureStep) {
      wheelAccX = 0;
      return;
    }

    // Reversing direction after cooldown starts a fresh gesture
    if (wheelGestureConsumed && eventStep !== wheelGestureStep) {
      wheelGestureConsumed = false;
      wheelGestureStep = 0;
      wheelAccX = 0;
    }

    if (isNavBlocked() || isExcludedTarget(e.target)) {
      wheelAccX = 0;
      return;
    }

    const curView = getCurrentViewName();
    const curIdx = MENU_TAB_ORDER.indexOf(curView);
    if (curIdx === -1) {
      wheelAccX = 0;
      return;
    }

    // Trackpad deltaX > 0 means scrolling right (equivalent to finger dragging left, dx < 0)
    if (canScrollHorizontallyInDirection(e.target, mainEl, -e.deltaX)) {
      wheelAccX = 0;
      return;
    }

    if (wheelAccX !== 0 && Math.sign(wheelAccX) !== Math.sign(e.deltaX)) {
      wheelAccX = 0;
    }
    wheelAccX += e.deltaX;

    if (Math.abs(wheelAccX) >= WHEEL_COMMIT_ACC_PX) {
      const step = wheelAccX > 0 ? 1 : -1;
      wheelAccX = 0;
      wheelGestureConsumed = true;
      wheelGestureStep = step;
      wheelCooldownUntil = now + WHEEL_COOLDOWN_MS;

      const targetIdx = curIdx + step;
      const sectionEl = getViewSection(curView);
      if (targetIdx < 0 || targetIdx >= MENU_TAB_ORDER.length) {
        pulseEdgeNudge(sectionEl, curView, step);
        return;
      }

      const targetView = MENU_TAB_ORDER[targetIdx];
      commitSwitch(sectionEl, curView, targetView, step);
    }
  }

  // -------------------------------------------------------------------------
  // Suppress accidental click immediately after a committed horizontal drag
  // -------------------------------------------------------------------------
  function onClickCapture(e) {
    if (Date.now() < suppressClickUntil) {
      e.preventDefault();
      e.stopPropagation();
    }
  }

  function onWindowBlur() {
    if (drag.active) finishDrag(true);
  }

  // Bind listeners
  mainEl.addEventListener('touchstart', onTouchStart, { passive: true });
  mainEl.addEventListener('touchmove', onTouchMove, { passive: false });
  mainEl.addEventListener('touchend', onTouchEnd, { passive: true });
  mainEl.addEventListener('touchcancel', onTouchCancel, { passive: true });

  mainEl.addEventListener('pointerdown', onPointerDown, { passive: true });
  window.addEventListener('pointermove', onPointerMove, { passive: true });
  window.addEventListener('pointerup', onPointerUp, { passive: true });
  window.addEventListener('pointercancel', onPointerCancel, { passive: true });

  mainEl.addEventListener('wheel', onWheel, { passive: true });
  mainEl.addEventListener('click', onClickCapture, true);
  window.addEventListener('blur', onWindowBlur);

  // Sync initial indicator state
  updateIndicatorVisual(lastKnownView, { flash: false });

  return {
    syncActive(viewName) {
      const resolved = viewName || getCurrentViewName();
      lastKnownView = resolved;
      updateIndicatorVisual(resolved, { flash: false });
    },
    destroy() {
      if (drag.active) finishDrag(true);
      cancelPendingRaf();
      if (indicatorHideTimer) {
        clearTimeout(indicatorHideTimer);
        indicatorHideTimer = null;
      }
      unlockTransition();
      activeTimers.forEach((id) => clearTimeout(id));
      activeTimers.clear();

      mainEl.removeEventListener('touchstart', onTouchStart);
      mainEl.removeEventListener('touchmove', onTouchMove);
      mainEl.removeEventListener('touchend', onTouchEnd);
      mainEl.removeEventListener('touchcancel', onTouchCancel);

      mainEl.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerCancel);

      mainEl.removeEventListener('wheel', onWheel);
      mainEl.removeEventListener('click', onClickCapture, true);
      window.removeEventListener('blur', onWindowBlur);

      indicatorEl.remove();
    }
  };
}
