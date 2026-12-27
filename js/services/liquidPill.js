/* ==========================================================================
   Swipe v13.1 — Apple-Style Liquid Glass Sliding & Elastic Stretch Pill
   - Smoothly glides & stretches between active buttons in a control group
   - Uses Web Animations API (`transform` + `width` + `height` + GPU layer)
   - Respects `prefers-reduced-motion` and hidden containers (zero jumps)
   ========================================================================== */

function prefersReducedMotion() {
  try {
    return Boolean(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  } catch {
    return false;
  }
}

export function createLiquidPillController(
  container,
  { itemSelector, activeClass = 'is-active', pillClass = '' } = {}
) {
  if (!container || !itemSelector) return null;

  container.classList.add('has-lg-pill');
  let pill = container.querySelector(`:scope > .lg-slider-pill`);
  if (!pill) {
    pill = document.createElement('span');
    pill.className = `lg-slider-pill${pillClass ? ` ${pillClass}` : ''}`;
    pill.setAttribute('aria-hidden', 'true');
    container.prepend(pill);
  }

  let lastRect = null;
  let activeAnim = null;

  const measureActive = () => {
    const active = container.querySelector(`${itemSelector}.${activeClass}`);
    if (!active) return null;
    const cW = container.clientWidth;
    const cH = container.clientHeight;
    if (cW === 0 || cH === 0) return null;
    const x = active.offsetLeft;
    const y = active.offsetTop;
    const w = active.offsetWidth;
    const h = active.offsetHeight;
    if (w === 0 || h === 0) return null;
    return { x, y, w, h };
  };

  const snapTo = (rect) => {
    if (activeAnim) {
      try { activeAnim.cancel(); } catch {}
      activeAnim = null;
    }
    pill.style.width = `${rect.w}px`;
    pill.style.height = `${rect.h}px`;
    pill.style.transform = `translate3d(${rect.x}px, ${rect.y}px, 0) scale(1, 1)`;
    pill.style.opacity = '1';
    lastRect = rect;
  };

  const sync = ({ animate = true } = {}) => {
    const next = measureActive();
    if (!next) {
      if (!lastRect) pill.style.opacity = '0';
      return;
    }

    if (
      !animate ||
      !lastRect ||
      prefersReducedMotion() ||
      typeof pill.animate !== 'function' ||
      (Math.abs(next.x - lastRect.x) < 1 &&
        Math.abs(next.y - lastRect.y) < 1 &&
        Math.abs(next.w - lastRect.w) < 1 &&
        Math.abs(next.h - lastRect.h) < 1)
    ) {
      snapTo(next);
      return;
    }

    const prev = lastRect;
    lastRect = next;
    if (activeAnim) {
      try { activeAnim.cancel(); } catch {}
      activeAnim = null;
    }

    const dx = next.x - prev.x;
    const dy = next.y - prev.y;
    const dist = Math.hypot(dx, dy);
    const horizontal = Math.abs(dx) >= Math.abs(dy);
    const stretch = Math.min(1.24, 1.12 + dist / 900);
    const squash = 1 / Math.sqrt(stretch) * 0.99;
    const overshoot = Math.min(4.5, Math.max(2, dist * 0.035));
    const dirX = dx === 0 ? 0 : dx > 0 ? 1 : -1;
    const dirY = dy === 0 ? 0 : dy > 0 ? 1 : -1;

    const midX = prev.x + dx * 0.56;
    const midY = prev.y + dy * 0.56;
    const overX = next.x + dirX * overshoot;
    const overY = next.y + dirY * overshoot;

    const scaleMidX = horizontal ? stretch : squash;
    const scaleMidY = horizontal ? squash : stretch;
    const scaleOverX = horizontal ? 0.96 : 1.025;
    const scaleOverY = horizontal ? 1.025 : 0.96;

    // Set final geometry and animate smoothly via GPU transform + width/height
    pill.style.opacity = '1';
    pill.style.width = `${next.w}px`;
    pill.style.height = `${next.h}px`;
    pill.style.transform = `translate3d(${next.x}px, ${next.y}px, 0) scale(1, 1)`;

    activeAnim = pill.animate(
      [
        {
          width: `${prev.w}px`,
          height: `${prev.h}px`,
          transform: `translate3d(${prev.x}px, ${prev.y}px, 0) scale(1, 1)`,
          filter: 'brightness(1)',
        },
        {
          offset: 0.42,
          width: `${Math.round((prev.w + next.w) / 2)}px`,
          height: `${Math.round((prev.h + next.h) / 2)}px`,
          transform: `translate3d(${midX}px, ${midY}px, 0) scale(${scaleMidX.toFixed(3)}, ${scaleMidY.toFixed(3)})`,
          filter: 'brightness(1.09)',
        },
        {
          offset: 0.76,
          width: `${next.w}px`,
          height: `${next.h}px`,
          transform: `translate3d(${overX}px, ${overY}px, 0) scale(${scaleOverX.toFixed(3)}, ${scaleOverY.toFixed(3)})`,
          filter: 'brightness(1.02)',
        },
        {
          width: `${next.w}px`,
          height: `${next.h}px`,
          transform: `translate3d(${next.x}px, ${next.y}px, 0) scale(1, 1)`,
          filter: 'brightness(1)',
        },
      ],
      {
        duration: 380,
        easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
        fill: 'none',
      }
    );
    activeAnim.onfinish = () => {
      activeAnim = null;
    };
  };

  let resizeObserver = null;
  if (typeof ResizeObserver !== 'undefined') {
    resizeObserver = new ResizeObserver(() => {
      const m = measureActive();
      if (m) snapTo(m);
    });
    resizeObserver.observe(container);
  } else {
    window.addEventListener('resize', () => sync({ animate: false }));
  }

  const setDragTarget = (targetEl, stretch = 1.12) => {
    if (!targetEl) return;
    if (activeAnim) {
      try { activeAnim.cancel(); } catch {}
      activeAnim = null;
    }
    const x = targetEl.offsetLeft;
    const y = targetEl.offsetTop;
    const w = targetEl.offsetWidth;
    const h = targetEl.offsetHeight;
    if (w === 0 || h === 0) return;
    const sx = Math.max(1, Math.min(1.25, Number(stretch) || 1.12));
    const sy = 1 / Math.sqrt(sx);
    pill.style.opacity = '1';
    pill.style.width = `${w}px`;
    pill.style.height = `${h}px`;
    pill.style.transform = `translate3d(${x}px, ${y}px, 0) scale(${sx.toFixed(3)}, ${sy.toFixed(3)})`;
    lastRect = { x, y, w, h };
  };

  const clearDrag = ({ animate = true } = {}) => {
    sync({ animate });
  };

  const bounceEdge = (dir = 1) => {
    const rect = lastRect || measureActive();
    if (!rect || prefersReducedMotion() || typeof pill.animate !== 'function') return;
    if (activeAnim) {
      try { activeAnim.cancel(); } catch {}
      activeAnim = null;
    }
    const shift = (dir >= 0 ? 1 : -1) * 6;
    activeAnim = pill.animate(
      [
        { transform: `translate3d(${rect.x}px, ${rect.y}px, 0) scale(1, 1)` },
        { offset: 0.45, transform: `translate3d(${rect.x + shift}px, ${rect.y}px, 0) scale(1.06, 0.96)` },
        { transform: `translate3d(${rect.x}px, ${rect.y}px, 0) scale(1, 1)` },
      ],
      { duration: 220, easing: 'cubic-bezier(0.22, 1, 0.36, 1)', fill: 'none' }
    );
    activeAnim.onfinish = () => {
      activeAnim = null;
    };
  };

  return {
    sync,
    setDragTarget,
    clearDrag,
    bounceEdge,
    destroy: () => {
      if (resizeObserver) resizeObserver.disconnect();
      if (activeAnim) {
        try { activeAnim.cancel(); } catch {}
      }
    },
  };
}
