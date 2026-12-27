/* ==========================================================================
   Swipe v7 — Animated 2D Editorial Diagram Engine (`diagramEngine.js`)
   - Clean, step-by-step animated SVG explainer diagrams (inspired by modern
     whiteboard/editorial explainer reels, styled 100% in Swipe brand palette)
   - Warm off-white (#FAF9F7) in Light Mode / Soft charcoal (#121213) in Dark
     Mode, coral-orange accents (#EF5A6F / #F58529), ZERO blues/neons!
   - Supports ALL 9 diagram types:
     1) `flujo`        2) `barras`       3) `lineas`
     4) `comparativa`  5) `linea-tiempo` 6) `mapa`
     7) `red`          8) `zoom`         9) `cierre`
   - Touch/click any element to highlight it & inspect its short explanation
   - Reusable `renderStaticMiniDiagram()` for inline mini-diagrams in Text Mode
   ========================================================================== */

const SVG_NS = 'http://www.w3.org/2000/svg';

// Official brand logos stored locally in /assets/logos/ (zero invented logos)
const BRAND_LOGO_ASSETS = {
  google: '/assets/logos/google.svg?v=8.0',
  gemini: '/assets/logos/gemini.svg?v=8.0',
  antigravity: '/assets/logos/antigravity.png?v=8.0',
  nasa: '/assets/logos/nasa.svg?v=8.0',
  arxiv: '/assets/logos/arxiv.svg?v=8.0',
  marvel: '/assets/logos/marvel.png?v=8.0',
  warnerbros: '/assets/logos/warnerbros.png?v=8.0',
  imax: '/assets/logos/imax.png?v=8.0',
  amc: '/assets/logos/amc.png?v=8.0',
  github: '/assets/logos/github.svg?v=8.0',
  anthropic: '/assets/logos/anthropic.svg?v=8.0',
  claude: '/assets/logos/claude.svg?v=8.0',
  openai: '/assets/logos/openai.png?v=8.0',
  huggingface: '/assets/logos/huggingface.svg?v=8.0',
  cloudflare: '/assets/logos/cloudflare.svg?v=8.0',
  meta: '/assets/logos/meta.svg?v=8.0',
  nvidia: '/assets/logos/nvidia.svg?v=8.0',
  apple: '/assets/logos/apple.svg?v=8.0'
};

function resolveBrandLogoUrl(logoKey, logoDomain = '') {
  const key = String(logoKey || '').trim().toLowerCase();
  if (key && BRAND_LOGO_ASSETS[key]) return BRAND_LOGO_ASSETS[key];
  const domain = String(logoDomain || '').trim().toLowerCase();
  if (domain && /^[a-z0-9.-]+\.[a-z]{2,}$/.test(domain)) {
    return `https://www.google.com/s2/favicons?sz=128&domain=${encodeURIComponent(domain)}`;
  }
  return '';
}

function appendBrandLogo(parent, cx, cy, size, logoKey, logoDomain, uid, { highlight = false, cls = '' } = {}) {
  const href = resolveBrandLogoUrl(logoKey, logoDomain);
  if (!href) return null;
  const r = size / 2;
  const clipId = `logoClip-${uid}-${Math.round(cx)}-${Math.round(cy)}-${Math.round(size)}`;
  const g = svgEl('g', { class: `diag-logo-medallion${highlight ? ' is-highlight' : ''}${cls ? ` ${cls}` : ''}` });

  const defs = svgEl('defs');
  const cp = svgEl('clipPath', { id: clipId });
  cp.appendChild(svgEl('circle', { cx, cy, r: r - 3.5 }));
  defs.appendChild(cp);
  g.appendChild(defs);

  g.appendChild(
    svgEl('circle', {
      cx,
      cy,
      r,
      fill: '#ffffff',
      stroke: highlight ? `url(#swipeGrad-${uid})` : 'var(--diag-border)',
      'stroke-width': highlight ? 2.6 : 1.4,
      class: 'diag-logo-ring'
    })
  );

  const imgSize = Math.round(size * 0.64);
  const img = svgEl('image', {
    href,
    x: cx - imgSize / 2,
    y: cy - imgSize / 2,
    width: imgSize,
    height: imgSize,
    preserveAspectRatio: 'xMidYMid meet',
    'clip-path': `url(#${clipId})`,
    class: 'diag-brand-img'
  });
  img.addEventListener('error', () => {
    g.remove();
  }, { once: true });
  g.appendChild(img);
  parent.appendChild(g);
  return g;
}

function appendSubjectPhotoMedallion(parent, cx, cy, size, photoUrl, uid, { highlight = true, cls = '' } = {}) {
  const href = String(photoUrl || '').trim();
  if (!href) return null;
  const r = size / 2;
  const clipId = `subjClip-${uid}-${Math.round(cx)}-${Math.round(cy)}-${Math.round(size)}`;
  const g = svgEl('g', { class: `diag-subject-photo-ring${cls ? ` ${cls}` : ''}` });

  const defs = svgEl('defs');
  const cp = svgEl('clipPath', { id: clipId });
  cp.appendChild(svgEl('circle', { cx, cy, r: r - 2.5 }));
  defs.appendChild(cp);
  g.appendChild(defs);

  g.appendChild(
    svgEl('circle', {
      cx,
      cy,
      r,
      style: 'fill: var(--tekia-surface, #1c1819)',
      stroke: highlight ? `url(#swipeGrad-${uid})` : 'var(--diag-border)',
      'stroke-width': highlight ? 2.6 : 1.4
    })
  );

  const img = svgEl('image', {
    href,
    x: cx - r + 2,
    y: cy - r + 2,
    width: size - 4,
    height: size - 4,
    preserveAspectRatio: 'xMidYMid slice',
    'clip-path': `url(#${clipId})`
  });
  img.addEventListener('error', () => {
    g.remove();
  }, { once: true });
  g.appendChild(img);
  parent.appendChild(g);
  return g;
}

function normalizeCueWord(word) {
  return String(word || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]/g, '');
}

function svgEl(tag, attrs = {}, textContent = null) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v !== undefined && v !== null) node.setAttribute(k, String(v));
  }
  if (textContent !== null) node.textContent = String(textContent);
  return node;
}

function wrapLines(text, maxChars = 16, maxLines = 2) {
  const raw = String(text || '').replace(/…+$/g, '').replace(/\s+/g, ' ').trim();
  if (!raw) return [''];
  const limit = Math.max(4, Math.floor(Number(maxChars) || 16));
  const tokens = raw.split(' ');
  const words = [];
  for (const tok of tokens) {
    if (tok.length <= limit) {
      words.push(tok);
    } else {
      for (let i = 0; i < tok.length; i += limit) {
        words.push(tok.slice(i, i + limit));
      }
    }
  }
  const lines = [];
  let cur = '';
  for (let i = 0; i < words.length; i += 1) {
    const w = words[i];
    const cand = cur ? `${cur} ${w}` : w;
    if (cand.length <= limit) {
      cur = cand;
    } else {
      if (cur) lines.push(cur);
      if (lines.length >= maxLines) {
        cur = '';
        break;
      }
      cur = w.slice(0, limit);
    }
  }
  if (cur && lines.length < maxLines) {
    lines.push(cur.slice(0, limit).trim());
  }
  return lines.length ? lines : [raw.slice(0, limit).trim()];
}

function appendMultilineText(
  parent,
  x,
  y,
  text,
  { maxChars = 16, maxLines = 2, lineHeight = 15, cls = 'diag-node-label', anchor = 'middle', valign = 'middle' } = {}
) {
  const lines = wrapLines(text, maxChars, maxLines);
  const startY = valign === 'top' ? y : y - ((lines.length - 1) * lineHeight) / 2;
  const t = svgEl('text', { x, y: startY, 'text-anchor': anchor, class: cls });
  lines.forEach((line, idx) => {
    const sp = svgEl('tspan', { x, dy: idx === 0 ? '0' : String(lineHeight) }, line);
    t.appendChild(sp);
  });
  parent.appendChild(t);
  return t;
}

/**
 * Universal runtime guard (scene-scoped & idempotent):
 * Measures rendered SVG <text> nodes mapped into SVG viewBox coordinates via
 * `getBoundingClientRect()`, restores original `y`/`fontSize` before each pass,
 * gently shrinks overflowing lines to stay inside [8, 352] / parent card rect,
 * and pushes apart any remaining vertically overlapping text pairs.
 */
function resolveSvgTextOverlaps(scopeEl, svgOverride = null) {
  const root = scopeEl;
  const svg = svgOverride || (root && root.tagName && root.tagName.toLowerCase() === 'svg' ? root : root?.ownerSVGElement);
  if (!root || !svg || !svg.isConnected || typeof root.querySelectorAll !== 'function') return;

  const svgRect = svg.getBoundingClientRect();
  if (!svgRect || svgRect.width < 10 || svgRect.height < 10) return;
  const vb = svg.viewBox && svg.viewBox.baseVal ? svg.viewBox.baseVal : null;
  const vbX = vb && vb.width > 0 ? vb.x : 0;
  const vbY = vb && vb.height > 0 ? vb.y : 0;
  const vbW = vb && vb.width > 0 ? vb.width : 360;
  const vbH = vb && vb.height > 0 ? vb.height : 410;
  const scaleX = vbW / svgRect.width;
  const scaleY = vbH / svgRect.height;

  const textNodes = Array.from(root.querySelectorAll('text')).filter((node) => {
    if (!node.textContent || !node.textContent.trim()) return false;
    if (node.closest('.is-hidden')) return false;
    const style = window.getComputedStyle ? window.getComputedStyle(node) : null;
    if (style && (style.display === 'none' || style.visibility === 'hidden')) return false;
    return true;
  });
  if (!textNodes.length) return;

  // Restore original geometry so repeated calls are 100% idempotent
  textNodes.forEach((node) => {
    if (node.dataset.origY === undefined) {
      node.dataset.origY = String(node.getAttribute('y') ?? '');
    } else if (node.dataset.origY !== '') {
      node.setAttribute('y', node.dataset.origY);
    }
    if (node.dataset.origFs === undefined) {
      node.dataset.origFs = String(node.style.fontSize || '');
    } else {
      node.style.fontSize = node.dataset.origFs;
    }
  });

  const getBox = (node) => {
    try {
      const r = node.getBoundingClientRect();
      if (!r || (r.width === 0 && r.height === 0)) return null;
      const x = vbX + (r.left - svgRect.left) * scaleX;
      const y = vbY + (r.top - svgRect.top) * scaleY;
      const w = r.width * scaleX;
      const h = r.height * scaleY;
      return { x, y, w, h, right: x + w, bottom: y + h };
    } catch {
      return null;
    }
  };

  // Pass 1: keep every text node inside [8, 352] and inside its immediate card <rect> if present
  textNodes.forEach((node) => {
    const b = getBox(node);
    if (!b) return;
    let maxW = 344;
    let minX = 8;
    let maxX = 352;
    const parentG = node.parentElement;
    if (parentG && parentG.tagName && parentG.tagName.toLowerCase() === 'g') {
      const rect = parentG.querySelector(':scope > rect');
      if (rect) {
        const rx = Number(rect.getAttribute('x'));
        const rw = Number(rect.getAttribute('width'));
        if (Number.isFinite(rx) && Number.isFinite(rw) && rw >= 48 && rw <= 340) {
          minX = Math.max(8, rx + 8);
          maxX = Math.min(352, rx + rw - 8);
          maxW = Math.max(36, maxX - minX);
        }
      }
    }
    const overflowsHoriz = b.w > maxW + 1 || b.x < minX - 1 || b.right > maxX + 1;
    if (overflowsHoriz) {
      const cs = window.getComputedStyle ? parseFloat(window.getComputedStyle(node).fontSize) : 13;
      const baseFs = Number.isFinite(cs) && cs > 4 ? cs : 13;
      const ratio = Math.max(0.76, Math.min(0.96, maxW / Math.max(b.w, 1)));
      node.style.fontSize = `${(baseFs * ratio).toFixed(1)}px`;
    }
  });

  // Pass 2: detect pairwise text collisions within scopeEl & push lower down
  const entries = textNodes
    .map((node) => ({ node, box: getBox(node) }))
    .filter((e) => e.box && e.box.h > 2);
  entries.sort((a, b) => a.box.y - b.box.y);

  for (let i = 0; i < entries.length; i += 1) {
    const a = entries[i];
    for (let j = i + 1; j < entries.length; j += 1) {
      const b = entries[j];
      const ox = Math.min(a.box.right, b.box.right) - Math.max(a.box.x, b.box.x);
      const oy = Math.min(a.box.bottom, b.box.bottom) - Math.max(a.box.y, b.box.y);
      if (ox > 2 && oy > 2) {
        const shift = Math.min(28, Math.ceil(oy) + 3);
        const curY = parseFloat(b.node.getAttribute('y') || '0');
        const nextY = Math.min(vbY + vbH - 14 - b.box.h, curY + shift);
        if (nextY > curY + 0.5) {
          b.node.setAttribute('y', nextY.toFixed(1));
          const updated = getBox(b.node);
          if (updated) b.box = updated;
        }
      }
    }
  }
}

function createDefs(uid) {
  const defs = svgEl('defs');

  // Coral -> Orange Swipe accent gradient
  const grad = svgEl('linearGradient', { id: `swipeGrad-${uid}`, x1: '0%', y1: '0%', x2: '100%', y2: '100%' });
  grad.append(
    svgEl('stop', { offset: '0%', 'stop-color': '#EF5A6F' }),
    svgEl('stop', { offset: '100%', 'stop-color': '#F58529' })
  );
  defs.appendChild(grad);

  // Warm ambient glow orbs (Tekia soft-black cinema backdrop, zero blues!)
  const orbA = svgEl('radialGradient', { id: `tekiaOrbA-${uid}`, cx: '50%', cy: '50%', r: '50%' });
  orbA.append(
    svgEl('stop', { offset: '0%', 'stop-color': '#EF5A6F', 'stop-opacity': '0.26' }),
    svgEl('stop', { offset: '65%', 'stop-color': '#EF5A6F', 'stop-opacity': '0.06' }),
    svgEl('stop', { offset: '100%', 'stop-color': '#EF5A6F', 'stop-opacity': '0' })
  );
  defs.appendChild(orbA);

  const orbB = svgEl('radialGradient', { id: `tekiaOrbB-${uid}`, cx: '50%', cy: '50%', r: '50%' });
  orbB.append(
    svgEl('stop', { offset: '0%', 'stop-color': '#F58529', 'stop-opacity': '0.22' }),
    svgEl('stop', { offset: '65%', 'stop-color': '#F58529', 'stop-opacity': '0.05' }),
    svgEl('stop', { offset: '100%', 'stop-color': '#F58529', 'stop-opacity': '0' })
  );
  defs.appendChild(orbB);

  // Coin face gradient (warm coral-gold top / bronze side)
  const coinTop = svgEl('linearGradient', { id: `coinTop-${uid}`, x1: '0%', y1: '0%', x2: '100%', y2: '100%' });
  coinTop.append(
    svgEl('stop', { offset: '0%', 'stop-color': '#FF7E67' }),
    svgEl('stop', { offset: '100%', 'stop-color': '#F59E0B' })
  );
  defs.appendChild(coinTop);

  const coinSide = svgEl('linearGradient', { id: `coinSide-${uid}`, x1: '0%', y1: '0%', x2: '100%', y2: '0%' });
  coinSide.append(
    svgEl('stop', { offset: '0%', 'stop-color': '#B83A4E' }),
    svgEl('stop', { offset: '50%', 'stop-color': '#EF5A6F' }),
    svgEl('stop', { offset: '100%', 'stop-color': '#C2621A' })
  );
  defs.appendChild(coinSide);

  const coinMutedTop = svgEl('linearGradient', { id: `coinMutedTop-${uid}`, x1: '0%', y1: '0%', x2: '100%', y2: '100%' });
  coinMutedTop.append(
    svgEl('stop', { offset: '0%', 'stop-color': '#6F6863' }),
    svgEl('stop', { offset: '100%', 'stop-color': '#4B4642' })
  );
  defs.appendChild(coinMutedTop);

  const coinMutedSide = svgEl('linearGradient', { id: `coinMutedSide-${uid}`, x1: '0%', y1: '0%', x2: '100%', y2: '0%' });
  coinMutedSide.append(
    svgEl('stop', { offset: '0%', 'stop-color': '#2E2B29' }),
    svgEl('stop', { offset: '50%', 'stop-color': '#48433F' }),
    svgEl('stop', { offset: '100%', 'stop-color': '#2A2725' })
  );
  defs.appendChild(coinMutedSide);

  // Soft vertical area fill for line charts
  const areaGrad = svgEl('linearGradient', { id: `swipeArea-${uid}`, x1: '0%', y1: '0%', x2: '0%', y2: '100%' });
  areaGrad.append(
    svgEl('stop', { offset: '0%', 'stop-color': '#EF5A6F', 'stop-opacity': '0.28' }),
    svgEl('stop', { offset: '100%', 'stop-color': '#F58529', 'stop-opacity': '0.02' })
  );
  defs.appendChild(areaGrad);

  // Arrowhead marker (coral)
  const arrow = svgEl('marker', {
    id: `arrowCoral-${uid}`,
    viewBox: '0 0 10 10',
    refX: '8',
    refY: '5',
    markerWidth: '6',
    markerHeight: '6',
    orient: 'auto-start-reverse'
  });
  arrow.appendChild(svgEl('path', { d: 'M 0 1.5 L 8.5 5 L 0 8.5 z', fill: '#EF5A6F' }));
  defs.appendChild(arrow);

  // Arrowhead marker (warm neutral)
  const arrowMuted = svgEl('marker', {
    id: `arrowMuted-${uid}`,
    viewBox: '0 0 10 10',
    refX: '8',
    refY: '5',
    markerWidth: '5.5',
    markerHeight: '5.5',
    orient: 'auto-start-reverse'
  });
  arrowMuted.appendChild(svgEl('path', { d: 'M 0 1.5 L 8.5 5 L 0 8.5 z', class: 'diag-arrow-muted' }));
  defs.appendChild(arrowMuted);

  // Subtle editorial dot grid pattern
  const pat = svgEl('pattern', { id: `dotGrid-${uid}`, width: '20', height: '20', patternUnits: 'userSpaceOnUse' });
  pat.appendChild(svgEl('circle', { cx: '2', cy: '2', r: '1', class: 'diag-grid-dot' }));
  defs.appendChild(pat);

  return defs;
}

function formatThousandsEs(intStr) {
  return String(intStr).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
}

function cancelNumberAnim(textEl) {
  if (textEl && textEl._numRafId) {
    cancelAnimationFrame(textEl._numRafId);
    textEl._numRafId = 0;
  }
}

function animateNumberText(textEl, targetStr, durationMs = 760, startNumOverride = null) {
  if (!textEl || typeof requestAnimationFrame !== 'function') return;
  cancelNumberAnim(textEl);
  const raw = String(targetStr || '').trim();
  const match = raw.match(/^([^\d\-+]*)([\-+]?\d{1,3}(?:\.\d{3})+(?:,\d+)?|[\-+]?\d+(?:[.,]\d+)?)(.*)$/);
  if (!match) return;
  const [, prefix, numPart, suffix] = match;
  const sign = numPart.startsWith('-') ? '-' : numPart.startsWith('+') ? '+' : '';
  const absPart = sign ? numPart.slice(1) : numPart;
  const usesEsThousands = /^\d{1,3}(?:\.\d{3})+(?:,\d+)?$/.test(absPart);
  const normalized = usesEsThousands
    ? absPart.replace(/\./g, '').replace(',', '.')
    : absPart.replace(',', '.');
  const parsed = parseFloat(normalized);
  if (!Number.isFinite(parsed)) return;
  const targetNum = sign === '-' ? -parsed : parsed;
  const startNum = startNumOverride !== null && Number.isFinite(Number(startNumOverride)) ? Number(startNumOverride) : 0;
  if (targetNum === startNum) return;
  const hasDecimals = usesEsThousands ? /,\d+/.test(absPart) : /[.,]\d+/.test(absPart);
  const useComma = absPart.includes(',');

  const start = performance.now();
  const tick = (now) => {
    if (!textEl.isConnected) {
      textEl._numRafId = 0;
      return;
    }
    const t = Math.min(1, Math.max(0, (now - start) / durationMs));
    const eased = 1 - Math.pow(1 - t, 3);
    const cur = startNum + (targetNum - startNum) * eased;
    const neg = cur < 0 ? '-' : '';
    const absCur = Math.abs(cur);
    let formatted;
    if (hasDecimals) {
      const [intPart, decPart] = absCur.toFixed(1).split('.');
      const grouped = usesEsThousands ? formatThousandsEs(intPart) : intPart;
      formatted = `${neg}${grouped}${useComma ? ',' : '.'}${decPart}`;
    } else {
      const intPart = String(Math.round(absCur));
      formatted = `${neg}${usesEsThousands ? formatThousandsEs(intPart) : intPart}`;
    }
    textEl.textContent = `${prefix}${formatted}${suffix}`;
    if (t < 1) {
      textEl._numRafId = requestAnimationFrame(tick);
    } else {
      textEl.textContent = raw;
      textEl._numRafId = 0;
    }
  };
  textEl._numRafId = requestAnimationFrame(tick);
}

function drawTekiaAmbientBackdrop(svg, uid) {
  const bg = svgEl('g', { class: 'tekia-backdrop' });
  bg.appendChild(svgEl('rect', { x: 0, y: 0, width: 360, height: 410, style: 'fill: var(--tekia-bg, #111011)' }));
  bg.appendChild(svgEl('circle', { cx: 84, cy: 112, r: 165, fill: `url(#tekiaOrbA-${uid})`, class: 'tekia-orb-a' }));
  bg.appendChild(svgEl('circle', { cx: 292, cy: 290, r: 175, fill: `url(#tekiaOrbB-${uid})`, class: 'tekia-orb-b' }));
  bg.appendChild(svgEl('rect', { x: -20, y: -20, width: 400, height: 450, fill: `url(#dotGrid-${uid})`, class: 'tekia-grid-drift' }));
  svg.appendChild(bg);
}

function drawTekiaHookBanner(parent, hookText) {
  const clean = String(hookText || '').trim();
  if (!clean) return null;
  const g = svgEl('g', { class: 'tekia-hook-banner' });
  appendMultilineText(g, 180, 46, clean.toUpperCase(), {
    maxChars: 30,
    maxLines: 2,
    lineHeight: 17,
    cls: 'tekia-hook-text',
    valign: 'top'
  });
  parent.appendChild(g);
  return g;
}

function drawSceneContent(root, scene, uid, { interactive = true, onSelect = null, compact = false, voiceSynced = false, voiceSteps = null, timelineMeta = null, tekia = false, hasHookBanner = false } = {}) {
  const type = scene.diagram_type || 'flujo';
  const elements = Array.isArray(scene.elements) ? scene.elements : [];
  const links = Array.isArray(scene.links) ? scene.links : [];
  const focusId = scene.focus_id || elements[0]?.id || '';
  const elGroups = new Map();
  const sceneLogo = scene.logo || '';
  const sceneLogoDomain = scene.logo_domain || '';

  const registerStep = (node, elObj = null, { fallbackAt = 0.1, numEl = null, numTarget = '', kind = 'node' } = {}) => {
    if (!voiceSynced || !voiceSteps || !node) return node;
    node.classList.add('diag-voice-step');
    voiceSteps.push({
      node,
      elObj,
      fallbackAt,
      revealAt: fallbackAt,
      revealed: false,
      numEl,
      numTarget,
      kind
    });
    return node;
  };

  const attachInteractive = (g, elObj) => {
    g.dataset.elementId = elObj.id;
    elGroups.set(elObj.id, g);
    if (!interactive) return;
    g.classList.add('diag-interactive');
    g.setAttribute('role', 'button');
    g.setAttribute('tabindex', '0');
    g.setAttribute('aria-label', `${elObj.label}${elObj.value ? `: ${elObj.value}` : ''}`);
    const activate = (ev) => {
      ev.stopPropagation();
      if (typeof onSelect === 'function') onSelect(elObj, g);
    };
    g.addEventListener('click', activate);
    g.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter' || ev.key === ' ') {
        ev.preventDefault();
        activate(ev);
      }
    });
  };

  // Unified Non-Overlapping Header Lanes:
  //   Row 1 (y: 8..36): left = badge (capped <= 155px), right = deduplicated media strip (<= 28px icons)
  //   Row 2 (y: 44..80): single clean title (either hook_banner on scene 0 OR scene.title, never both!)
  if (!compact) {
    if (scene.badge && !(tekia && hasHookBanner)) {
      const badgeLabel = String(scene.badge).slice(0, 20);
      const badgeW = Math.min(155, Math.max(76, badgeLabel.length * 6.8 + 20));
      const badgeG = svgEl('g', { class: 'diag-fade-in', style: '--d: 0ms' });
      badgeG.append(
        svgEl('rect', {
          x: 18,
          y: 10,
          width: badgeW,
          height: 22,
          rx: 11,
          class: scene.is_qualitative ? 'diag-badge-soft' : 'diag-badge-data'
        }),
        svgEl('text', { x: 18 + badgeW / 2, y: 25, 'text-anchor': 'middle', class: 'diag-badge-text' }, badgeLabel)
      );
      root.appendChild(badgeG);
    }

    // Build deduplicated Row 1 right media strip (logos + optional subject photo)
    const row1Items = [];
    const seenLogoKeys = new Set(
      elements.map((e) => String(e?.logo || '').trim().toLowerCase()).filter(Boolean)
    );
    if (sceneLogo || sceneLogoDomain) {
      const sKey = String(sceneLogo || sceneLogoDomain).trim().toLowerCase();
      seenLogoKeys.add(sKey);
      row1Items.push({ kind: 'logo', key: sceneLogo, domain: sceneLogoDomain, cue_word: '' });
    }
    if (type !== 'escena-imagen' && Array.isArray(scene.logos)) {
      scene.logos.forEach((lg) => {
        if (!lg) return;
        const k = String(lg.key || lg.domain || '').trim().toLowerCase();
        if (!k || seenLogoKeys.has(k) || !resolveBrandLogoUrl(lg.key, lg.domain)) return;
        seenLogoKeys.add(k);
        row1Items.push({ kind: 'logo', key: lg.key, domain: lg.domain, cue_word: lg.cue_word || '' });
      });
    }
    if (
      type !== 'escena-imagen' &&
      type !== 'dato-clave' &&
      type !== 'medidor' &&
      String(scene.photo_url || '').trim() &&
      row1Items.length <= 1
    ) {
      row1Items.push({ kind: 'photo', url: String(scene.photo_url).trim(), credit: scene.photo_credit || 'Foto real' });
    }

    row1Items.slice(0, 3).forEach((media, idx) => {
      const mx = 330 - idx * 34;
      const my = 21;
      if (media.kind === 'photo') {
        const pWrap = svgEl('g', { class: voiceSynced ? 'tekia-cue-logo' : 'diag-fade-in' });
        appendSubjectPhotoMedallion(pWrap, mx, my, 28, media.url, uid, { highlight: true });
        root.appendChild(pWrap);
        registerStep(pWrap, { id: 'sc-subject-photo', cue_word: '', label: media.credit }, { fallbackAt: 0.06, kind: 'logo' });
      } else {
        const lWrap = svgEl('g', { class: voiceSynced ? 'tekia-cue-logo' : 'diag-fade-in' });
        appendBrandLogo(lWrap, mx, my, 28, media.key, media.domain, uid, { highlight: true });
        root.appendChild(lWrap);
        registerStep(lWrap, { id: `sc-logo-${idx}`, cue_word: media.cue_word, label: media.key || '' }, { fallbackAt: Math.min(0.68, 0.08 + idx * 0.2), kind: 'logo' });
      }
    });

    if (scene.title && !(tekia && hasHookBanner)) {
      const titleG = svgEl('g', { class: 'diag-fade-in', style: '--d: 50ms' });
      appendMultilineText(titleG, 180, 52, scene.title, {
        maxChars: 33,
        maxLines: 2,
        lineHeight: 18,
        cls: 'diag-scene-title',
        valign: 'top'
      });
      root.appendChild(titleG);
    }
  }

  const contentLayer = svgEl('g', { class: 'diag-content-layer' });
  root.appendChild(contentLayer);

  const topOffset = compact ? 18 : 94;

  // ------------------------------------------------------------------------
  // 1) FLUJO: Step-by-step connected boxes with animated curved arrows
  // ------------------------------------------------------------------------
  if (type === 'flujo') {
    const items = elements.slice(0, 4);
    const count = Math.max(1, items.length);
    const gapY = compact ? 54 : count <= 3 ? 88 : 70;
    const boxW = compact ? 236 : 300;
    const boxH = compact ? 40 : count <= 3 ? 58 : 48;
    const startY = topOffset + (compact ? 10 : count <= 3 ? 22 : 6);

    items.forEach((el, idx) => {
      const isFocus = el.id === focusId || el.highlight;
      const x = (360 - boxW) / 2;
      const y = startY + idx * gapY;

      if (idx > 0) {
        const prevY = startY + (idx - 1) * gapY + boxH;
        const path = svgEl('path', {
          d: `M 180 ${prevY + 2} L 180 ${y - 6}`,
          class: voiceSynced ? 'diag-connector diag-flow-moving' : 'diag-connector diag-flow-moving',
          'marker-end': `url(#arrowCoral-${uid})`,
          style: `--d: ${idx * 170 - 60}ms`
        });
        contentLayer.appendChild(path);
        registerStep(path, el, { fallbackAt: Math.max(0.06, idx * 0.28 - 0.05), kind: 'connector' });
      }

      const g = svgEl('g', {
        class: `diag-box-node${voiceSynced ? '' : ' diag-pop-in'}${isFocus ? ' is-focus' : ''}`,
        style: `--d: ${idx * 170}ms`
      });

      g.appendChild(
        svgEl('rect', {
          x,
          y,
          width: boxW,
          height: boxH,
          rx: 14,
          class: isFocus ? 'diag-card-focus' : 'diag-card-box'
        })
      );

      // Official brand logo medallion if available, otherwise clean step circle
      const hasLogo = Boolean(resolveBrandLogoUrl(el.logo, el.logo_domain));
      if (hasLogo) {
        appendBrandLogo(g, x + 26, y + boxH / 2, compact ? 26 : 32, el.logo, el.logo_domain, uid, { highlight: isFocus });
      } else {
        g.appendChild(
          svgEl('circle', {
            cx: x + 22,
            cy: y + boxH / 2,
            r: 11,
            fill: isFocus ? `url(#swipeGrad-${uid})` : 'var(--diag-pill)'
          })
        );
        g.appendChild(
          svgEl(
            'text',
            {
              x: x + 22,
              y: y + boxH / 2 + 4,
              'text-anchor': 'middle',
              class: isFocus ? 'diag-num-inverse' : 'diag-num-muted'
            },
            String(idx + 1)
          )
        );
      }

      appendMultilineText(g, x + (hasLogo ? 50 : 44), y + boxH / 2 + 4, el.label, {
        maxChars: el.value ? 15 : 24,
        maxLines: 2,
        lineHeight: 14,
        cls: 'diag-node-label',
        anchor: 'start',
        valign: 'middle'
      });

      if (el.value && el.value.toLowerCase() !== el.label.toLowerCase()) {
        g.appendChild(
          svgEl('text', { x: x + boxW - 14, y: y + boxH / 2 + 4, 'text-anchor': 'end', class: 'diag-val-accent' }, el.value)
        );
      }

      attachInteractive(g, el);
      contentLayer.appendChild(g);
      registerStep(g, el, { fallbackAt: idx === 0 ? 0.04 : Math.min(0.75, idx * 0.28) });
    });
  }

  // ------------------------------------------------------------------------
  // 2) BARRAS: Animated growing vertical bars with real values (or Esquema)
  // ------------------------------------------------------------------------
  else if (type === 'barras') {
    const items = elements.slice(0, 5);
    const hasNumeric = items.some((e) => e.num !== null && e.num > 0);
    const maxVal = hasNumeric
      ? Math.max(...items.map((e) => Math.max(0, Number(e.num) || 0)), 1)
      : Math.max(items.length, 1);

    const chartTop = topOffset + 34;
    const chartBottom = compact ? 182 : 318;
    const chartH = chartBottom - chartTop;
    const leftPad = 36;
    const rightPad = 36;
    const availW = 360 - leftPad - rightPad;
    const slotW = availW / Math.max(1, items.length);
    const barW = Math.min(54, slotW * 0.62);

    // Subtle horizontal grid lines + baseline
    for (let r = 0; r <= 3; r += 1) {
      const gy = chartTop + (chartH * r) / 3;
      contentLayer.appendChild(
        svgEl('line', {
          x1: leftPad - 8,
          y1: gy,
          x2: 360 - rightPad + 8,
          y2: gy,
          class: r === 3 ? 'diag-axis-line' : 'diag-grid-line'
        })
      );
    }

    items.forEach((el, idx) => {
      const isFocus = el.id === focusId || el.highlight;
      const ratio = hasNumeric
        ? Math.max(0.12, (Number(el.num) || 0) / maxVal)
        : 0.34 + ((idx + 1) / (items.length + 1)) * 0.56;
      const h = Math.round(chartH * ratio);
      const bx = leftPad + slotW * idx + (slotW - barW) / 2;
      const by = chartBottom - h;

      const g = svgEl('g', {
        class: `diag-bar-group${isFocus ? ' is-focus' : ''}`,
        style: `--d: ${idx * 130}ms`
      });

      const barRect = svgEl('rect', {
        x: bx,
        y: by,
        width: barW,
        height: h,
        rx: 10,
        fill: isFocus ? `url(#swipeGrad-${uid})` : 'var(--diag-bar-muted)',
        class: 'diag-bar-grow',
        style: `transform-origin: ${bx + barW / 2}px ${chartBottom}px; --d: ${idx * 130}ms`
      });
      g.appendChild(barRect);

      const topLabel = el.value || (hasNumeric && el.num !== null ? String(el.num) : '');
      if (topLabel) {
        g.appendChild(
          svgEl(
            'text',
            {
              x: bx + barW / 2,
              y: by - 8,
              'text-anchor': 'middle',
              class: `diag-fade-in ${isFocus ? 'diag-val-accent' : 'diag-val-muted'}`,
              style: `--d: ${idx * 130 + 220}ms`
            },
            topLabel
          )
        );
      }

      appendMultilineText(g, bx + barW / 2, chartBottom + 18, el.label, {
        maxChars: items.length >= 4 ? 10 : 14,
        maxLines: 2,
        lineHeight: 13,
        cls: 'diag-axis-label'
      });

      attachInteractive(g, el);
      contentLayer.appendChild(g);
    });
  }

  // ------------------------------------------------------------------------
  // 3) LINEAS: Progressive drawn curve + warm translucent area + touch points
  // ------------------------------------------------------------------------
  else if (type === 'lineas') {
    const items = elements.slice(0, 5);
    const hasNumeric = items.some((e) => e.num !== null);
    const nums = items.map((e, i) => (hasNumeric && e.num !== null ? e.num : (i + 1) * 20));
    const minV = Math.min(...nums, 0);
    const maxV = Math.max(...nums, 1);
    const span = Math.max(maxV - minV, 1);

    const chartTop = topOffset + 32;
    const chartBottom = compact ? 176 : 308;
    const chartH = chartBottom - chartTop;
    const leftX = 44;
    const rightX = 316;

    for (let r = 0; r <= 3; r += 1) {
      const gy = chartTop + (chartH * r) / 3;
      contentLayer.appendChild(
        svgEl('line', {
          x1: leftX - 8,
          y1: gy,
          x2: rightX + 8,
          y2: gy,
          class: r === 3 ? 'diag-axis-line' : 'diag-grid-line'
        })
      );
    }

    const pts = items.map((el, idx) => {
      const x = items.length === 1 ? 180 : leftX + ((rightX - leftX) * idx) / (items.length - 1);
      const norm = (nums[idx] - minV) / span;
      const y = chartBottom - 12 - norm * (chartH - 28);
      return { el, x, y };
    });

    if (pts.length >= 2) {
      let d = `M ${pts[0].x} ${pts[0].y}`;
      for (let i = 1; i < pts.length; i += 1) {
        const cx = (pts[i - 1].x + pts[i].x) / 2;
        d += ` C ${cx} ${pts[i - 1].y}, ${cx} ${pts[i].y}, ${pts[i].x} ${pts[i].y}`;
      }
      const areaD = `${d} L ${pts[pts.length - 1].x} ${chartBottom} L ${pts[0].x} ${chartBottom} Z`;
      contentLayer.appendChild(svgEl('path', { d: areaD, fill: `url(#swipeArea-${uid})`, class: 'diag-fade-in', style: '--d: 260ms' }));
      contentLayer.appendChild(
        svgEl('path', {
          d,
          fill: 'none',
          stroke: `url(#swipeGrad-${uid})`,
          'stroke-width': '4',
          'stroke-linecap': 'round',
          class: 'diag-draw-line'
        })
      );
    }

    pts.forEach(({ el, x, y }, idx) => {
      const isFocus = el.id === focusId || el.highlight;
      const g = svgEl('g', { class: `diag-pop-in${isFocus ? ' is-focus' : ''}`, style: `--d: ${idx * 150 + 140}ms` });
      g.appendChild(svgEl('circle', { cx: x, cy: y, r: isFocus ? 9 : 6.5, class: isFocus ? 'diag-dot-focus' : 'diag-dot' }));
      if (el.value) {
        g.appendChild(svgEl('text', { x, y: y - 14, 'text-anchor': 'middle', class: isFocus ? 'diag-val-accent' : 'diag-val-muted' }, el.value));
      }
      appendMultilineText(g, x, chartBottom + 18, el.label, {
        maxChars: 11,
        maxLines: 2,
        lineHeight: 13,
        cls: 'diag-axis-label'
      });
      attachInteractive(g, el);
      contentLayer.appendChild(g);
    });
  }

  // ------------------------------------------------------------------------
  // 4) COMPARATIVA: Two clean side-by-side columns (Neutral vs Coral Highlight)
  // ------------------------------------------------------------------------
  else if (type === 'comparativa') {
    const leftEls = elements.filter((e) => e.group === 'left');
    const rightEls = elements.filter((e) => e.group === 'right');
    const colA = leftEls.length ? leftEls : elements.filter((_, i) => i % 2 === 0);
    const colB = rightEls.length ? rightEls : elements.filter((_, i) => i % 2 === 1);

    const colW = 148;
    const colH = compact ? 150 : 232;
    const y0 = topOffset + 16;

    // Divider VS pill
    const vsG = svgEl('g', { class: 'diag-pop-in', style: '--d: 180ms' });
    vsG.append(
      svgEl('circle', { cx: 180, cy: y0 + colH / 2, r: 16, fill: `url(#swipeGrad-${uid})` }),
      svgEl('text', { x: 180, y: y0 + colH / 2 + 4, 'text-anchor': 'middle', class: 'diag-num-inverse' }, 'VS')
    );

    const renderCol = (list, x, isRight) => {
      const colG = svgEl('g', { class: voiceSynced ? '' : 'diag-pop-in', style: `--d: ${isRight ? 160 : 40}ms` });
      colG.appendChild(
        svgEl('rect', {
          x,
          y: y0,
          width: colW,
          height: colH,
          rx: 18,
          class: isRight ? 'diag-card-focus' : 'diag-card-box'
        })
      );
      const headEl = list[0];
      const hasColLogo = Boolean(headEl && resolveBrandLogoUrl(headEl.logo, headEl.logo_domain));
      if (hasColLogo) {
        appendBrandLogo(colG, x + colW / 2, y0 + 30, compact ? 30 : 38, headEl.logo, headEl.logo_domain, uid, { highlight: isRight });
      }
      contentLayer.appendChild(colG);
      registerStep(colG, headEl || null, { fallbackAt: isRight ? 0.34 : 0.04 });

      const textTopOffset = hasColLogo ? (compact ? 64 : 74) : 26;
      list.slice(0, 3).forEach((el, idx) => {
        const itemY = y0 + textTopOffset + idx * (compact ? 48 : 64);
        const itemG = svgEl('g', { class: `${voiceSynced ? '' : 'diag-pop-in'}${el.id === focusId ? ' is-focus' : ''}`, style: `--d: ${idx * 130 + (isRight ? 180 : 60)}ms` });
        if (el.value) {
          itemG.appendChild(
            svgEl('text', { x: x + colW / 2, y: itemY, 'text-anchor': 'middle', class: isRight ? 'diag-val-accent' : 'diag-val-muted' }, String(el.value).slice(0, 16))
          );
        }
        appendMultilineText(itemG, x + colW / 2, itemY + (el.value ? 18 : 6), el.label, {
          maxChars: 15,
          maxLines: 3,
          lineHeight: 14,
          cls: 'diag-node-label',
          valign: 'top'
        });
        attachInteractive(itemG, el);
        contentLayer.appendChild(itemG);
        registerStep(itemG, el, { fallbackAt: isRight ? Math.min(0.75, 0.38 + idx * 0.16) : Math.min(0.32, 0.08 + idx * 0.12) });
      });
    };

    renderCol(colA, 18, false);
    renderCol(colB, 194, true);
    contentLayer.appendChild(vsG);
    registerStep(vsG, null, { fallbackAt: 0.24 });
  }

  // ------------------------------------------------------------------------
  // 5) LINEA-TIEMPO: Vertical editorial timeline with animated rail & dates
  // ------------------------------------------------------------------------
  else if (type === 'linea-tiempo') {
    const items = elements.slice(0, 4);
    const railX = 72;
    const startY = topOffset + 22;
    const stepY = compact ? 44 : items.length <= 3 ? 82 : 66;
    const endY = startY + Math.max(1, items.length - 1) * stepY;

    contentLayer.appendChild(
      svgEl('line', {
        x1: railX,
        y1: startY,
        x2: railX,
        y2: endY,
        stroke: `url(#swipeGrad-${uid})`,
        'stroke-width': '3.5',
        'stroke-linecap': 'round',
        class: 'diag-draw-line'
      })
    );

    items.forEach((el, idx) => {
      const y = startY + idx * stepY;
      const isFocus = el.id === focusId || el.highlight;
      const g = svgEl('g', { class: `${voiceSynced ? '' : 'diag-pop-in'}${isFocus ? ' is-focus' : ''}`, style: `--d: ${idx * 160}ms` });

      // Date / milestone on left
      g.appendChild(
        svgEl('text', { x: railX - 16, y: y + 4, 'text-anchor': 'end', class: isFocus ? 'diag-val-accent' : 'diag-val-muted' }, el.date || el.value || `#${idx + 1}`)
      );
      g.appendChild(svgEl('circle', { cx: railX, cy: y, r: isFocus ? 9 : 6.5, class: isFocus ? 'diag-dot-focus' : 'diag-dot' }));

      // Card on right
      const cardH = compact ? 34 : 48;
      g.appendChild(
        svgEl('rect', {
          x: railX + 18,
          y: y - cardH / 2,
          width: 248,
          height: cardH,
          rx: 12,
          class: isFocus ? 'diag-card-focus' : 'diag-card-box'
        })
      );
      const hasRowLogo = Boolean(resolveBrandLogoUrl(el.logo, el.logo_domain));
      if (hasRowLogo && !compact) {
        appendBrandLogo(g, railX + 38, y, 26, el.logo, el.logo_domain, uid, { highlight: isFocus });
      }
      appendMultilineText(g, railX + (hasRowLogo && !compact ? 58 : 32), y + 4, el.label, {
        maxChars: hasRowLogo && !compact ? 22 : 26,
        maxLines: 2,
        lineHeight: 14,
        cls: 'diag-node-label',
        anchor: 'start'
      });

      attachInteractive(g, el);
      contentLayer.appendChild(g);
      registerStep(g, el, { fallbackAt: idx === 0 ? 0.04 : Math.min(0.75, idx * 0.25) });
    });

    // Moving brand logo token riding down the timeline rail in sync with voice progress
    const riderLogo = sceneLogo || items.find((it) => it.logo)?.logo || '';
    const riderDomain = sceneLogoDomain || items.find((it) => it.logo_domain)?.logo_domain || '';
    if (!compact && (riderLogo || riderDomain) && timelineMeta) {
      const mover = svgEl('g', { class: 'diag-timeline-mover', transform: `translate(0, 0)` });
      appendBrandLogo(mover, railX, startY, 26, riderLogo, riderDomain, uid, { highlight: true });
      contentLayer.appendChild(mover);
      timelineMeta.moverEl = mover;
      timelineMeta.startY = startY;
      timelineMeta.endY = endY;
    }
  }

  // ------------------------------------------------------------------------
  // 6) MAPA: Clean stylized warm 2D world map with pulsing pins & arcs
  // ------------------------------------------------------------------------
  else if (type === 'mapa') {
    const mapY = topOffset + 12;
    const mapH = compact ? 150 : 226;
    const mapBox = svgEl('g', { class: 'diag-fade-in', style: '--d: 0ms' });
    mapBox.appendChild(
      svgEl('rect', { x: 16, y: mapY, width: 328, height: mapH, rx: 18, class: 'diag-map-ocean' })
    );

    // Stylized minimal continent silhouettes (warm stone, zero blue)
    const scaleY = mapH / 220;
    const continents = [
      // Americas
      `M 48 ${mapY + 34 * scaleY} Q 84 ${mapY + 26 * scaleY} 102 ${mapY + 66 * scaleY} Q 92 ${mapY + 98 * scaleY} 112 ${mapY + 132 * scaleY} Q 124 ${mapY + 178 * scaleY} 96 ${mapY + 198 * scaleY} Q 74 ${mapY + 172 * scaleY} 72 ${mapY + 124 * scaleY} Q 42 ${mapY + 84 * scaleY} 48 ${mapY + 34 * scaleY} Z`,
      // Europe + Africa
      `M 152 ${mapY + 38 * scaleY} Q 192 ${mapY + 30 * scaleY} 206 ${mapY + 62 * scaleY} Q 194 ${mapY + 86 * scaleY} 214 ${mapY + 114 * scaleY} Q 210 ${mapY + 168 * scaleY} 184 ${mapY + 186 * scaleY} Q 158 ${mapY + 154 * scaleY} 154 ${mapY + 104 * scaleY} Q 144 ${mapY + 68 * scaleY} 152 ${mapY + 38 * scaleY} Z`,
      // Asia + Oceania
      `M 212 ${mapY + 34 * scaleY} Q 286 ${mapY + 28 * scaleY} 312 ${mapY + 72 * scaleY} Q 302 ${mapY + 118 * scaleY} 266 ${mapY + 126 * scaleY} Q 232 ${mapY + 112 * scaleY} 212 ${mapY + 78 * scaleY} Z`,
      `M 274 ${mapY + 148 * scaleY} Q 306 ${mapY + 142 * scaleY} 316 ${mapY + 168 * scaleY} Q 300 ${mapY + 190 * scaleY} 274 ${mapY + 176 * scaleY} Z`
    ];
    continents.forEach((d) => mapBox.appendChild(svgEl('path', { d, class: 'diag-map-land' })));
    contentLayer.appendChild(mapBox);

    const mapped = elements.slice(0, 5).map((el, idx) => {
      const px = 32 + ((el.x || 25 + idx * 22) / 100) * 296;
      const py = mapY + 22 + ((el.y || 45) / 100) * (mapH - 44);
      return { el, x: px, y: py };
    });

    // Draw animated arcs between linked or sequential pins
    const pinMap = new Map(mapped.map((m) => [m.el.id, m]));
    const arcPairs =
      links.length > 0
        ? links.map((l) => [pinMap.get(l.from), pinMap.get(l.to)]).filter(([a, b]) => a && b)
        : mapped.length >= 2
          ? [[mapped[0], mapped[1]]]
          : [];

    arcPairs.forEach(([a, b], idx) => {
      const mx = (a.x + b.x) / 2;
      const my = Math.min(a.y, b.y) - 34;
      contentLayer.appendChild(
        svgEl('path', {
          d: `M ${a.x} ${a.y} Q ${mx} ${my} ${b.x} ${b.y}`,
          fill: 'none',
          stroke: '#EF5A6F',
          'stroke-width': '2.5',
          'stroke-dasharray': '5 4',
          class: 'diag-draw-line',
          style: `--d: ${idx * 180 + 180}ms`
        })
      );
    });

    // Runtime pill de-overlap so nearby pins never collide
    const placedPills = [];
    mapped.forEach(({ el, x, y }, idx) => {
      const isFocus = el.id === focusId || el.highlight;
      const g = svgEl('g', { class: `diag-pop-in${isFocus ? ' is-focus' : ''}`, style: `--d: ${idx * 150 + 100}ms` });
      if (isFocus) {
        g.appendChild(svgEl('circle', { cx: x, cy: y, r: 15, class: 'diag-pin-pulse' }));
      }
      g.appendChild(svgEl('circle', { cx: x, cy: y, r: isFocus ? 7.5 : 5.5, class: isFocus ? 'diag-dot-focus' : 'diag-dot' }));

      let labelY = y < mapY + 46 ? y + 22 : y - 15;
      const shortLbl = String(el.label || '').slice(0, 18);
      const pillW = Math.min(130, Math.max(66, shortLbl.length * 6.5 + 18));
      const pillX = Math.max(24, Math.min(336 - pillW, x - pillW / 2));
      for (const prev of placedPills) {
        const ox = Math.min(pillX + pillW, prev.x + prev.w) - Math.max(pillX, prev.x);
        const oy = Math.min(labelY + 8, prev.y + 8) - Math.max(labelY - 12, prev.y - 12);
        if (ox > 0 && oy > 0) {
          labelY = labelY + 24 <= mapY + mapH - 12 ? labelY + 24 : Math.max(mapY + 22, labelY - 24);
        }
      }
      placedPills.push({ x: pillX, y: labelY, w: pillW });
      g.appendChild(
        svgEl('rect', { x: pillX, y: labelY - 12, width: pillW, height: 20, rx: 10, class: isFocus ? 'diag-card-focus' : 'diag-card-box' })
      );
      g.appendChild(
        svgEl('text', { x: pillX + pillW / 2, y: labelY + 2, 'text-anchor': 'middle', class: 'diag-map-label' }, shortLbl)
      );
      attachInteractive(g, el);
      contentLayer.appendChild(g);
    });
  }

  // ------------------------------------------------------------------------
  // 7) RED: Connected node graph lighting up in chain (cause -> effect)
  // ------------------------------------------------------------------------
  else if (type === 'red') {
    const items = elements.slice(0, 5);
    const cy = topOffset + (compact ? 84 : 136);
    const radiusX = compact ? 105 : 112;
    const radiusY = compact ? 54 : 92;

    const coords = items.map((el, idx) => {
      if (idx === 0 && items.length >= 3) {
        return { el, x: 180, y: cy };
      }
      const ringIdx = items.length >= 3 ? idx - 1 : idx;
      const ringCount = items.length >= 3 ? items.length - 1 : items.length;
      const angle = -Math.PI / 2 + (ringIdx / Math.max(1, ringCount)) * Math.PI * 2;
      const rx = Math.round(180 + Math.cos(angle) * radiusX);
      const ry = Math.round(cy + Math.sin(angle) * radiusY);
      return {
        el,
        x: Math.max(44, Math.min(316, rx)),
        y: compact ? ry : Math.max(topOffset + 42, Math.min(362, ry))
      };
    });

    const getNodeR = (el) => {
      const isF = el.id === focusId || el.highlight;
      return isF ? (compact ? 32 : 38) : compact ? 27 : 36;
    };

    const nodeMap = new Map(coords.map((c) => [c.el.id, c]));
    const edges =
      links.length > 0
        ? links.map((l) => ({ a: nodeMap.get(l.from), b: nodeMap.get(l.to), label: l.label })).filter((e) => e.a && e.b)
        : coords.slice(1).map((c) => ({ a: coords[0], b: c, label: '' }));

    edges.forEach(({ a, b }, idx) => {
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const dist = Math.hypot(dx, dy) || 1;
      const ux = dx / dist;
      const uy = dy / dist;
      const rA = getNodeR(a.el) + 2;
      const rB = getNodeR(b.el) + 7;
      const x1 = dist > rA + rB + 4 ? a.x + ux * rA : a.x;
      const y1 = dist > rA + rB + 4 ? a.y + uy * rA : a.y;
      const x2 = dist > rA + rB + 4 ? b.x - ux * rB : b.x;
      const y2 = dist > rA + rB + 4 ? b.y - uy * rB : b.y;
      const edgeLine = svgEl('line', {
        x1: x1.toFixed(1),
        y1: y1.toFixed(1),
        x2: x2.toFixed(1),
        y2: y2.toFixed(1),
        class: 'diag-connector diag-draw-stroke',
        'marker-end': `url(#arrowCoral-${uid})`,
        style: `--d: ${idx * 140 + 100}ms`
      });
      contentLayer.appendChild(edgeLine);
      registerStep(edgeLine, b.el, { fallbackAt: Math.min(0.75, 0.14 + idx * 0.22), kind: 'connector' });
    });

    coords.forEach(({ el, x, y }, idx) => {
      const isFocus = el.id === focusId || el.highlight;
      const g = svgEl('g', { class: `${voiceSynced ? '' : 'diag-pop-in'}${isFocus ? ' is-focus' : ''}`, style: `--d: ${idx * 140}ms` });
      const r = isFocus ? (compact ? 32 : 38) : compact ? 27 : 36;
      g.appendChild(
        svgEl('circle', {
          cx: x,
          cy: y,
          r,
          class: isFocus ? 'diag-card-focus' : 'diag-card-box'
        })
      );
      const hasLogo = Boolean(resolveBrandLogoUrl(el.logo, el.logo_domain));
      if (hasLogo && !compact) {
        appendBrandLogo(g, x, y - r - 6, 24, el.logo, el.logo_domain, uid, { highlight: isFocus });
      }
      appendMultilineText(g, x, y + (el.value ? -4 : 3), el.label, {
        maxChars: 11,
        maxLines: el.value ? 2 : 3,
        lineHeight: 11.5,
        cls: 'diag-node-label-sm',
        valign: 'middle'
      });
      if (el.value) {
        g.appendChild(svgEl('text', { x, y: y + 18, 'text-anchor': 'middle', class: 'diag-val-accent-sm' }, String(el.value).slice(0, 11)));
      }
      attachInteractive(g, el);
      contentLayer.appendChild(g);
      registerStep(g, el, { fallbackAt: idx === 0 ? 0.0 : Math.min(0.76, idx * 0.21) });
    });
  }

  // ------------------------------------------------------------------------
  // 8) ZOOM: Highlighted focal zoom card + animated callout pointer
  // ------------------------------------------------------------------------
  else if (type === 'zoom') {
    const mainEl = elements.find((e) => e.id === (scene.zoom_target || focusId)) || elements[0];
    const sideEls = elements.filter((e) => e.id !== mainEl?.id).slice(0, 2);

    // Subtle background context chips
    sideEls.forEach((el, idx) => {
      const cx = idx === 0 ? 72 : 288;
      const cy = topOffset + 38;
      const g = svgEl('g', { class: 'diag-fade-in diag-muted-context', style: '--d: 40ms' });
      g.appendChild(svgEl('rect', { x: cx - 52, y: cy - 18, width: 104, height: 36, rx: 12, class: 'diag-card-box' }));
      g.appendChild(svgEl('text', { x: cx, y: cy + 4, 'text-anchor': 'middle', class: 'diag-axis-label' }, el.label.slice(0, 14)));
      attachInteractive(g, el);
      contentLayer.appendChild(g);
    });

    if (mainEl) {
      const boxY = topOffset + (compact ? 26 : 82);
      const boxH = compact ? 92 : 124;
      const g = svgEl('g', { class: 'diag-zoom-in is-focus', style: '--d: 90ms' });

      // Coral focus lens ring
      g.appendChild(
        svgEl('rect', {
          x: 34,
          y: boxY,
          width: 292,
          height: boxH,
          rx: 22,
          class: 'diag-card-focus diag-zoom-ring'
        })
      );
      if (mainEl.value) {
        g.appendChild(
          svgEl('text', { x: 180, y: boxY + 34, 'text-anchor': 'middle', class: 'diag-hero-value' }, mainEl.value)
        );
      }
      appendMultilineText(g, 180, boxY + (mainEl.value ? 64 : 46), mainEl.label, {
        maxChars: 24,
        maxLines: 2,
        lineHeight: 19,
        cls: 'diag-zoom-title'
      });
      if (mainEl.detail && !compact) {
        appendMultilineText(g, 180, boxY + boxH - 22, mainEl.detail, {
          maxChars: 36,
          maxLines: 2,
          lineHeight: 14,
          cls: 'diag-axis-label'
        });
      }
      attachInteractive(g, mainEl);
      contentLayer.appendChild(g);

      if (scene.callout && !compact) {
        const callY = boxY + boxH + 34;
        const callG = svgEl('g', { class: 'diag-pop-in', style: '--d: 320ms' });
        callG.appendChild(
          svgEl('path', {
            d: `M 180 ${boxY + boxH + 4} L 180 ${callY - 12}`,
            class: 'diag-connector diag-draw-stroke',
            'marker-end': `url(#arrowCoral-${uid})`,
            style: '--d: 260ms'
          })
        );
        callG.appendChild(svgEl('rect', { x: 44, y: callY - 8, width: 272, height: 42, rx: 14, class: 'diag-callout-box' }));
        appendMultilineText(callG, 180, callY + 16, scene.callout, {
          maxChars: 34,
          maxLines: 2,
          lineHeight: 14,
          cls: 'diag-callout-text'
        });
        contentLayer.appendChild(callG);
      }
    }
  }

  // ------------------------------------------------------------------------
  // 8b) DATO-CLAVE: Single huge coral hero figure understood in 1 second
  // ------------------------------------------------------------------------
  else if (type === 'dato-clave') {
    const mainEl = elements[0] || { id: 'e1', label: scene.title || scene.subtitle, value: scene.callout || 'CLAVE', detail: scene.voice_text };
    const subEl = elements[1] || null;
    const cardY = topOffset + (compact ? 12 : 18);
    const cardH = compact ? 142 : 224;
    const g = svgEl('g', { class: `${voiceSynced ? '' : 'diag-zoom-in'} is-focus`, style: '--d: 40ms' });

    g.appendChild(
      svgEl('rect', {
        x: 22,
        y: cardY,
        width: 316,
        height: cardH,
        rx: 24,
        class: 'diag-card-focus'
      })
    );

    const hasHeroLogo = Boolean(resolveBrandLogoUrl(mainEl.logo || sceneLogo, mainEl.logo_domain || sceneLogoDomain));
    const scenePhotoUrl = !hasHeroLogo && !compact ? String(scene.photo_url || '').trim() : '';
    if (hasHeroLogo) {
      appendBrandLogo(g, 180, cardY + (compact ? 26 : 34), compact ? 32 : 40, mainEl.logo || sceneLogo, mainEl.logo_domain || sceneLogoDomain, uid, { highlight: true });
    } else if (scenePhotoUrl) {
      // Slightly smaller medallion with clean clearance above the hero number & away from top headline
      appendSubjectPhotoMedallion(g, 180, cardY + 30, 40, scenePhotoUrl, uid, { highlight: true });
    }

    const heroVal = String(mainEl.value || mainEl.label || '').slice(0, 14);
    const heroFontCls = heroVal.length <= 6
      ? 'diag-hero-stat'
      : heroVal.length <= 10
        ? 'diag-hero-stat diag-hero-stat--md'
        : 'diag-hero-value';
    const hasTopBadge = hasHeroLogo || Boolean(scenePhotoUrl);
    const heroTextEl = svgEl(
      'text',
      { x: 180, y: cardY + (compact ? (hasHeroLogo ? 74 : 62) : (hasTopBadge ? 96 : 76)), 'text-anchor': 'middle', class: heroFontCls },
      heroVal
    );
    g.appendChild(heroTextEl);
    if (!compact && !voiceSynced) animateNumberText(heroTextEl, heroVal, 780);

    appendMultilineText(g, 180, cardY + (compact ? 92 : (hasTopBadge ? 118 : 98)), mainEl.label || scene.callout || '', {
      maxChars: 27,
      maxLines: 3,
      lineHeight: 17,
      cls: 'diag-zoom-title',
      valign: 'top'
    });

    const pillText = subEl ? `${subEl.value ? `${subEl.value} · ` : ''}${subEl.label}` : scene.callout;
    if (pillText) {
      const py = cardY + cardH - (compact ? 36 : 46);
      const pillG = svgEl('g', { class: voiceSynced ? '' : 'diag-fade-in' });
      pillG.appendChild(svgEl('rect', { x: 28, y: py, width: 304, height: compact ? 28 : 36, rx: 14, class: 'diag-callout-box' }));
      appendMultilineText(pillG, 180, py + (compact ? 18 : 21), String(pillText), {
        maxChars: 34,
        maxLines: 2,
        lineHeight: 13,
        cls: 'diag-callout-text'
      });
      g.appendChild(pillG);
    }

    attachInteractive(g, mainEl);
    contentLayer.appendChild(g);
    registerStep(g, mainEl, { fallbackAt: 0.04, numEl: heroTextEl, numTarget: heroVal });
  }

  // ------------------------------------------------------------------------
  // 8c) PREGUNTA-RESPUESTA: Clear question card -> coral arrow -> direct answer
  // ------------------------------------------------------------------------
  else if (type === 'pregunta-respuesta') {
    const qEl = elements[0] || { id: 'q1', label: scene.title || '¿Qué cambia?', value: 'PREGUNTA', detail: scene.subtitle };
    const aEl = elements[1] || { id: 'a1', label: scene.callout || scene.subtitle, value: 'RESPUESTA', detail: scene.voice_text };
    const qY = topOffset + (compact ? 10 : 14);
    const qH = compact ? 58 : 80;
    const aY = qY + qH + (compact ? 22 : 28);
    const aH = compact ? 68 : 104;

    const qG = svgEl('g', { class: voiceSynced ? '' : 'diag-pop-in', style: '--d: 40ms' });
    qG.appendChild(svgEl('rect', { x: 24, y: qY, width: 312, height: qH, rx: 18, class: 'diag-card-box' }));
    qG.appendChild(svgEl('text', { x: 180, y: qY + 20, 'text-anchor': 'middle', class: 'diag-val-muted' }, String(qEl.value || 'PREGUNTA').toUpperCase().slice(0, 22)));
    appendMultilineText(qG, 180, qY + (compact ? 36 : 38), qEl.label, {
      maxChars: 28,
      maxLines: 2,
      lineHeight: 16,
      cls: 'diag-node-label',
      valign: 'top'
    });
    attachInteractive(qG, qEl);
    contentLayer.appendChild(qG);
    registerStep(qG, qEl, { fallbackAt: 0.04 });

    const arrEl = svgEl('path', {
      d: `M 180 ${qY + qH + 2} L 180 ${aY - 6}`,
      class: 'diag-connector diag-draw-stroke',
      'marker-end': `url(#arrowCoral-${uid})`,
      style: '--d: 180ms'
    });
    contentLayer.appendChild(arrEl);
    registerStep(arrEl, aEl, { fallbackAt: 0.34, kind: 'connector' });

    const aG = svgEl('g', { class: `${voiceSynced ? '' : 'diag-zoom-in'} is-focus`, style: '--d: 260ms' });
    aG.appendChild(svgEl('rect', { x: 24, y: aY, width: 312, height: aH, rx: 20, class: 'diag-card-focus' }));
    const hasAnsLogo = Boolean(resolveBrandLogoUrl(aEl.logo || sceneLogo, aEl.logo_domain || sceneLogoDomain));
    if (hasAnsLogo && !compact) {
      appendBrandLogo(aG, 52, aY + 28, 30, aEl.logo || sceneLogo, aEl.logo_domain || sceneLogoDomain, uid, { highlight: true });
    }
    aG.appendChild(svgEl('text', { x: 180, y: aY + 24, 'text-anchor': 'middle', class: 'diag-val-accent' }, String(aEl.value || 'RESPUESTA').toUpperCase().slice(0, 22)));
    appendMultilineText(aG, 180, aY + (compact ? 38 : 42), aEl.label, {
      maxChars: 24,
      maxLines: 3,
      lineHeight: 18,
      cls: 'diag-zoom-title',
      valign: 'top'
    });
    attachInteractive(aG, aEl);
    contentLayer.appendChild(aG);
    registerStep(aG, aEl, { fallbackAt: 0.42 });
  }

  // ------------------------------------------------------------------------
  // 8d) ESCALA-VISUAL: Proportional horizontal race/scale bars + brand logos
  // ------------------------------------------------------------------------
  else if (type === 'escala-visual') {
    const items = elements.slice(0, 3);
    const maxNum = Math.max(...items.map((e) => Math.max(0.1, Number(e.num) || 1)), 1);
    const anyLogo = items.some((e) => Boolean(resolveBrandLogoUrl(e.logo, e.logo_domain)));
    const trackX = anyLogo ? 68 : 24;
    const trackW = anyLogo ? 268 : 312;
    const startY = topOffset + (compact ? 14 : 26);
    const rowGap = compact ? 52 : 76;
    const barH = compact ? 22 : 30;

    items.forEach((el, idx) => {
      const isFocus = el.id === focusId || el.highlight;
      const ratio = Math.max(0.14, Math.min(1, (Number(el.num) || 1) / maxNum));
      const fillW = Math.round(trackW * ratio);
      const ry = startY + idx * rowGap;
      const g = svgEl('g', { class: `${voiceSynced ? '' : 'diag-pop-in'}${isFocus ? ' is-focus' : ''}`, style: `--d: ${idx * 160}ms` });

      if (anyLogo) {
        const logoKey = el.logo || '';
        const logoDom = el.logo_domain || '';
        if (resolveBrandLogoUrl(logoKey, logoDom)) {
          appendBrandLogo(g, 40, ry + 18, compact ? 28 : 36, logoKey, logoDom, uid, { highlight: isFocus });
        } else {
          g.appendChild(svgEl('circle', { cx: 40, cy: ry + 18, r: compact ? 13 : 16, fill: 'var(--diag-pill)', stroke: 'var(--diag-border)', 'stroke-width': 1.2 }));
          g.appendChild(svgEl('text', { x: 40, y: ry + 22, 'text-anchor': 'middle', class: 'diag-num-muted' }, String(idx + 1)));
        }
      }

      const valStr = el.value ? String(el.value).slice(0, 14) : '';
      const safeLabelChars = Math.max(12, Math.floor((trackW - (valStr ? valStr.length * 8.2 + 16 : 0)) / 7.4));
      g.appendChild(svgEl('text', { x: trackX, y: ry, class: isFocus ? 'diag-node-label' : 'diag-axis-label' }, String(el.label || '').slice(0, safeLabelChars)));
      let valEl = null;
      if (valStr) {
        valEl = svgEl('text', { x: trackX + trackW, y: ry, 'text-anchor': 'end', class: isFocus ? 'diag-val-accent' : 'diag-val-muted' }, valStr);
        g.appendChild(valEl);
        if (!compact && !voiceSynced && isFocus) animateNumberText(valEl, valStr, 720);
      }

      // Track rail
      g.appendChild(svgEl('rect', { x: trackX, y: ry + 8, width: trackW, height: barH, rx: barH / 2, class: 'diag-scale-track' }));
      // Animated proportional bar
      g.appendChild(
        svgEl('rect', {
          x: trackX,
          y: ry + 8,
          width: fillW,
          height: barH,
          rx: barH / 2,
          fill: isFocus ? `url(#swipeGrad-${uid})` : 'var(--diag-bar-muted)',
          class: 'diag-scale-fill',
          style: `transform-origin: ${trackX}px ${ry + 8 + barH / 2}px; --d: ${idx * 180 + 80}ms`
        })
      );
      if (isFocus && fillW > 30) {
        g.appendChild(
          svgEl('circle', {
            cx: trackX + fillW - barH / 2,
            cy: ry + 8 + barH / 2,
            r: 5,
            fill: '#ffffff',
            class: 'diag-fade-in',
            style: `--d: ${idx * 180 + 480}ms`
          })
        );
      }
      attachInteractive(g, el);
      contentLayer.appendChild(g);
      registerStep(g, el, {
        fallbackAt: idx === 0 ? 0.04 : Math.min(0.72, idx * 0.32),
        numEl: isFocus ? valEl : null,
        numTarget: isFocus ? el.value : ''
      });
    });

    if (scene.callout && !compact) {
      const cy = startY + items.length * rowGap + 14;
      const cg = svgEl('g', { class: voiceSynced ? '' : 'diag-fade-in', style: '--d: 420ms' });
      cg.appendChild(svgEl('rect', { x: 24, y: cy, width: 312, height: 42, rx: 14, class: 'diag-callout-box' }));
      appendMultilineText(cg, 180, cy + 25, scene.callout, { maxChars: 34, maxLines: 2, lineHeight: 14, cls: 'diag-callout-text' });
      contentLayer.appendChild(cg);
      registerStep(cg, null, { fallbackAt: 0.72, kind: 'callout' });
    }
  }

  // ------------------------------------------------------------------------
  // 8e) ANILLO-PROGRESO: Animated circular percentage gauge + brand logo + bar
  // ------------------------------------------------------------------------
  else if (type === 'anillo-progreso') {
    const mainEl = elements[0] || { id: 'e1', label: scene.title || '', value: '50 %', num: 50, detail: scene.voice_text };
    const subEl = elements[1] || null;
    const pct = Math.max(4, Math.min(100, Math.abs(Number(mainEl.num) || 50)));
    const cx = 180;
    const cy = topOffset + (compact ? 64 : 102);
    const r = compact ? 48 : 74;
    const circ = 2 * Math.PI * r;
    const offset = circ * (1 - pct / 100);

    const g = svgEl('g', { class: `${voiceSynced ? '' : 'diag-zoom-in'} is-focus`, style: '--d: 60ms' });
    g.appendChild(svgEl('circle', { cx, cy, r, fill: 'none', stroke: 'var(--diag-border)', 'stroke-width': compact ? 11 : 14 }));
    const ring = svgEl('circle', {
      cx,
      cy,
      r,
      fill: 'none',
      stroke: `url(#swipeGrad-${uid})`,
      'stroke-width': compact ? 11 : 14,
      'stroke-linecap': 'round',
      'stroke-dasharray': String(circ.toFixed(2)),
      'stroke-dashoffset': String(offset.toFixed(2)),
      transform: `rotate(-90 ${cx} ${cy})`,
      class: 'diag-ring-animate',
      style: `--ring-circ: ${circ.toFixed(2)}px; --ring-end: ${offset.toFixed(2)}px`
    });
    g.appendChild(ring);

    const centerVal = String(mainEl.value || `${Math.round(pct)} %`).slice(0, 10);
    const valNode = svgEl('text', { x: cx, y: cy + (compact ? 6 : 8), 'text-anchor': 'middle', class: compact ? 'diag-hero-value' : 'diag-hero-stat--ring' }, centerVal);
    g.appendChild(valNode);
    if (!compact && !voiceSynced) animateNumberText(valNode, centerVal, 820);

    const ringLogoKey = mainEl.logo || sceneLogo;
    const ringLogoDom = mainEl.logo_domain || sceneLogoDomain;
    if (!compact && resolveBrandLogoUrl(ringLogoKey, ringLogoDom)) {
      appendBrandLogo(g, cx + r - 8, cy - r + 10, 34, ringLogoKey, ringLogoDom, uid, { highlight: true });
    }

    appendMultilineText(g, cx, cy + r + (compact ? 22 : 28), mainEl.label, {
      maxChars: 28,
      maxLines: 2,
      lineHeight: 16,
      cls: 'diag-node-label'
    });
    attachInteractive(g, mainEl);
    contentLayer.appendChild(g);
    registerStep(g, mainEl, { fallbackAt: 0.04, numEl: valNode, numTarget: centerVal });

    if (subEl && !compact) {
      const sy = cy + r + 58;
      const sg = svgEl('g', { class: voiceSynced ? '' : 'diag-pop-in', style: '--d: 320ms' });
      sg.appendChild(svgEl('rect', { x: 28, y: sy, width: 304, height: 48, rx: 14, class: 'diag-callout-box' }));
      const hasSubLogo = Boolean(resolveBrandLogoUrl(subEl.logo, subEl.logo_domain));
      if (hasSubLogo) {
        appendBrandLogo(sg, 50, sy + 24, 26, subEl.logo, subEl.logo_domain, uid, { highlight: false });
      }
      sg.appendChild(svgEl('text', { x: hasSubLogo ? 70 : 44, y: sy + 29, class: 'diag-node-label' }, String(subEl.label || '').slice(0, 22)));
      let subValNode = null;
      if (subEl.value) {
        subValNode = svgEl('text', { x: 316, y: sy + 29, 'text-anchor': 'end', class: 'diag-val-accent' }, String(subEl.value).slice(0, 12));
        sg.appendChild(subValNode);
      }
      attachInteractive(sg, subEl);
      contentLayer.appendChild(sg);
      registerStep(sg, subEl, { fallbackAt: 0.48, numEl: subValNode, numTarget: subEl.value || '' });
    }
  }

  // ------------------------------------------------------------------------
  // 8f) CAPAS-CORTE: Animated cross-section cutaway + scanner logo
  // ------------------------------------------------------------------------
  else if (type === 'capas-corte') {
    const items = elements.slice(0, 3);
    const cx = compact ? 115 : 132;
    const cy = topOffset + (compact ? 76 : 124);
    const rxBase = compact ? 74 : 96;
    const ryBase = compact ? 48 : 64;
    const layerFills = ['var(--diag-pill)', 'var(--diag-bar-muted)', `url(#swipeGrad-${uid})`];
    const layerScales = [1.0, 0.68, 0.36];

    // Cross-section ellipses ordered outer -> inner
    items.forEach((el, idx) => {
      const sc = layerScales[idx] ?? 0.35;
      const isFocus = el.id === focusId || idx === items.length - 1;
      const ellG = svgEl('g', { class: voiceSynced ? '' : 'diag-zoom-in', style: `--d: ${idx * 220}ms` });
      ellG.appendChild(
        svgEl('ellipse', {
          cx,
          cy,
          rx: Math.round(rxBase * sc),
          ry: Math.round(ryBase * sc),
          fill: isFocus ? `url(#swipeGrad-${uid})` : layerFills[idx] || 'var(--diag-pill)',
          stroke: isFocus ? '#ffffff' : 'var(--diag-border)',
          'stroke-width': isFocus ? 2.5 : 1.5
        })
      );
      attachInteractive(ellG, el);
      contentLayer.appendChild(ellG);
      registerStep(ellG, el, { fallbackAt: idx === 0 ? 0.04 : Math.min(0.68, idx * 0.28) });

      // Leader line + clean label column on the right (ZERO overlap!)
      const lx = compact ? 204 : 244;
      const ly = topOffset + (compact ? 38 + idx * 42 : 66 + idx * 62);
      const targetX = cx + Math.round(rxBase * sc * 0.72);
      const targetY = cy - Math.round(ryBase * sc * (idx === 0 ? 0.55 : idx === 1 ? 0.1 : -0.35));

      const lblG = svgEl('g', { class: voiceSynced ? '' : 'diag-fade-in', style: `--d: ${idx * 220 + 180}ms` });
      lblG.appendChild(
        svgEl('path', {
          d: `M ${targetX} ${targetY} L ${lx - 8} ${ly}`,
          stroke: isFocus ? '#ef5a6f' : 'var(--diag-muted)',
          'stroke-width': isFocus ? 2 : 1.3,
          fill: 'none'
        })
      );
      lblG.appendChild(svgEl('circle', { cx: targetX, cy: targetY, r: 3.5, fill: isFocus ? '#ef5a6f' : 'var(--diag-muted)' }));
      if (el.value) {
        lblG.appendChild(svgEl('text', { x: lx, y: ly - 4, class: isFocus ? 'diag-val-accent' : 'diag-val-muted' }, String(el.value).slice(0, 14)));
      }
      appendMultilineText(lblG, lx, ly + 12, el.label, { maxChars: 13, maxLines: 2, lineHeight: 13, cls: 'diag-node-label-sm', anchor: 'start' });
      attachInteractive(lblG, el);
      contentLayer.appendChild(lblG);
      registerStep(lblG, el, { fallbackAt: idx === 0 ? 0.08 : Math.min(0.72, idx * 0.28 + 0.04) });
    });

    if (scene.callout && !compact) {
      const cyCall = topOffset + 232;
      const cg = svgEl('g', { class: voiceSynced ? '' : 'diag-pop-in', style: '--d: 580ms' });
      cg.appendChild(svgEl('rect', { x: 24, y: cyCall, width: 312, height: 38, rx: 14, class: 'diag-callout-box' }));
      cg.appendChild(svgEl('text', { x: 180, y: cyCall + 23, 'text-anchor': 'middle', class: 'diag-callout-text' }, String(scene.callout).slice(0, 42)));
      contentLayer.appendChild(cg);
      registerStep(cg, null, { fallbackAt: 0.74, kind: 'callout' });
    }
  }

  // ------------------------------------------------------------------------
  // 8g) ANTES-DESPUES-VISUAL: Structural transformation + brand logos
  // ------------------------------------------------------------------------
  else if (type === 'antes-despues-visual') {
    const beforeEl = elements[0] || { id: 'b1', label: 'Antes', value: 'ANTES', detail: '' };
    const afterEl = elements[1] || { id: 'a1', label: 'Ahora', value: 'AHORA', detail: '' };

    // BEFORE state card (give full width whenever no numeric callout is drawn!)
    const topY = topOffset + (compact ? 6 : 4);
    const boxH = compact ? 70 : tekia ? 116 : 112;
    const bG = svgEl('g', { class: voiceSynced ? '' : 'diag-pop-in', style: '--d: 40ms' });
    bG.appendChild(svgEl('rect', { x: 20, y: topY, width: 320, height: boxH, rx: 18, class: 'diag-card-box' }));
    const hasBLogo = Boolean(resolveBrandLogoUrl(beforeEl.logo, beforeEl.logo_domain));
    if (hasBLogo) {
      appendBrandLogo(bG, 52, topY + boxH / 2, compact ? 28 : 38, beforeEl.logo, beforeEl.logo_domain, uid, { highlight: false });
    }
    const bxText = hasBLogo ? 80 : 36;
    const hasBNum = beforeEl.num !== null && beforeEl.num !== undefined && Number.isFinite(Number(beforeEl.num));
    const hasBigBefore = tekia && !compact && hasBNum;
    const pickFullText = (el) => {
      const lbl = String(el?.label || '').trim();
      const det = String(el?.detail || '').trim();
      if (det && lbl && det.toLowerCase().startsWith(lbl.toLowerCase()) && det.length > lbl.length && det.length <= 135) {
        return det;
      }
      return lbl || det;
    };
    const bFull = pickFullText(beforeEl);
    const aFull = pickFullText(afterEl);
    bG.appendChild(svgEl('text', { x: bxText, y: topY + 22, class: 'diag-val-muted' }, String(beforeEl.value || 'ANTES').toUpperCase().slice(0, 22)));
    appendMultilineText(bG, bxText, topY + (compact ? 36 : 40), bFull, {
      maxChars: hasBigBefore ? (hasBLogo ? 18 : 22) : (hasBLogo ? 28 : 34),
      maxLines: compact ? 2 : 4,
      lineHeight: 14.5,
      cls: 'diag-node-label',
      anchor: 'start',
      valign: 'top'
    });
    if (hasBigBefore) {
      bG.appendChild(svgEl('text', { x: 318, y: topY + boxH / 2 + 12, 'text-anchor': 'end', class: 'tekia-before-num' }, String(beforeEl.num)));
      const nStrLen = String(beforeEl.num).length;
      const strikeLeft = Math.max(256, 318 - Math.max(36, nStrLen * 24 + 8));
      bG.appendChild(svgEl('line', { x1: strikeLeft, y1: topY + boxH / 2 + 2, x2: 324, y2: topY + boxH / 2 - 4, stroke: '#EF5A6F', 'stroke-width': 3.2, 'stroke-linecap': 'round', class: 'tekia-strike-line' }));
    }
    attachInteractive(bG, beforeEl);
    contentLayer.appendChild(bG);
    registerStep(bG, beforeEl, { fallbackAt: 0.04 });

    // Animated coral transition arrow
    const arrowY1 = topY + boxH + 3;
    const arrowY2 = arrowY1 + (compact ? 20 : 26);
    const arrowPath = svgEl('path', {
      d: `M 180 ${arrowY1} L 180 ${arrowY2}`,
      class: 'diag-connector diag-flow-moving',
      'marker-end': `url(#arrowCoral-${uid})`
    });
    contentLayer.appendChild(arrowPath);
    registerStep(arrowPath, afterEl, { fallbackAt: 0.36, kind: 'connector' });

    // AFTER state card (give full width whenever no animated after-number is rendered!)
    const botY = arrowY2 + 5;
    const afterH = compact ? boxH + 4 : 128;
    const aG = svgEl('g', { class: `${voiceSynced ? '' : 'diag-zoom-in'} is-focus`, style: '--d: 260ms' });
    aG.appendChild(svgEl('rect', { x: 20, y: botY, width: 320, height: afterH, rx: 20, class: 'diag-card-focus' }));
    const hasALogo = Boolean(resolveBrandLogoUrl(afterEl.logo || sceneLogo, afterEl.logo_domain || sceneLogoDomain));
    if (hasALogo) {
      appendBrandLogo(aG, 52, botY + afterH / 2, compact ? 30 : 40, afterEl.logo || sceneLogo, afterEl.logo_domain || sceneLogoDomain, uid, { highlight: true });
    }
    const axText = hasALogo ? 82 : 36;
    const hasANum = afterEl.num !== null && afterEl.num !== undefined && Number.isFinite(Number(afterEl.num));
    const hasBigAfter = tekia && !compact && hasANum && afterEl.from_num !== null && afterEl.from_num !== undefined;
    aG.appendChild(svgEl('text', { x: axText, y: botY + 22, class: 'diag-val-accent' }, String(afterEl.value || 'AHORA').toUpperCase().slice(0, 22)));
    appendMultilineText(aG, axText, botY + (compact ? 36 : 40), aFull, {
      maxChars: hasBigAfter ? (hasALogo ? 18 : 22) : (hasALogo ? 28 : 34),
      maxLines: compact ? 2 : 4,
      lineHeight: 14.5,
      cls: 'diag-node-label',
      anchor: 'start',
      valign: 'top'
    });

    let afterNumEl = null;
    if (hasBigAfter) {
      afterNumEl = svgEl('text', { x: 318, y: botY + afterH / 2 + 16, 'text-anchor': 'end', class: 'tekia-after-num' }, String(afterEl.num));
      aG.appendChild(afterNumEl);
      if (!voiceSynced) animateNumberText(afterNumEl, String(afterEl.num), 720, afterEl.from_num);
    }
    attachInteractive(aG, afterEl);
    contentLayer.appendChild(aG);
    registerStep(aG, afterEl, {
      fallbackAt: 0.44,
      numEl: afterNumEl,
      numTarget: hasANum ? String(afterEl.num) : '',
      startNum: afterEl.from_num !== null && afterEl.from_num !== undefined ? afterEl.from_num : 0
    });
  }

  // ------------------------------------------------------------------------
  // 8h) MEDIDOR: Animated semicircular gauge (speed, security, risk, quota)
  // ------------------------------------------------------------------------
  else if (type === 'medidor') {
    const mainEl = elements[0] || { id: 'm1', label: scene.title || '', value: '2×', num: 80, max_num: 100, detail: scene.voice_text };
    const subEl = elements[1] || null;
    const maxVal = Math.max(0.1, Number(mainEl.max_num) || 100);
    const ratio = Math.max(0.08, Math.min(1, Math.abs(Number(mainEl.num) || 0) / maxVal));
    const cx = 180;
    const cy = topOffset + (compact ? 112 : 136);
    const r = compact ? 70 : 96;
    const arcLen = Math.PI * r;
    const arcEnd = arcLen * (1 - ratio);
    const targetDeg = -90 + ratio * 180;

    const gaugeG = svgEl('g', { class: `${voiceSynced ? '' : 'diag-zoom-in'} is-focus`, style: '--d: 40ms' });

    // Background arc track
    const arcD = `M ${cx - r} ${cy} A ${r} ${r} 0 0 1 ${cx + r} ${cy}`;
    gaugeG.appendChild(
      svgEl('path', {
        d: arcD,
        fill: 'none',
        style: tekia ? 'stroke: var(--tekia-gauge-track, rgba(255,255,255,0.12))' : 'stroke: var(--diag-border)',
        'stroke-width': compact ? 14 : 20,
        'stroke-linecap': 'round'
      })
    );

    // Subtle radial tick marks around arc
    if (!compact) {
      for (let t = 0; t <= 10; t += 1) {
        const ang = Math.PI + (t / 10) * Math.PI;
        const rIn = r - 20;
        const rOut = r - 12;
        gaugeG.appendChild(
          svgEl('line', {
            x1: (cx + Math.cos(ang) * rIn).toFixed(1),
            y1: (cy + Math.sin(ang) * rIn).toFixed(1),
            x2: (cx + Math.cos(ang) * rOut).toFixed(1),
            y2: (cy + Math.sin(ang) * rOut).toFixed(1),
            style: t >= 7 ? 'stroke: #EF5A6F' : 'stroke: var(--tekia-gauge-tick, rgba(250,247,244,0.22))',
            'stroke-width': t % 5 === 0 ? 2.5 : 1.4,
            'stroke-linecap': 'round'
          })
        );
      }
    }

    // Active sweeping coral-orange arc
    gaugeG.appendChild(
      svgEl('path', {
        d: arcD,
        fill: 'none',
        stroke: `url(#swipeGrad-${uid})`,
        'stroke-width': compact ? 14 : 20,
        'stroke-linecap': 'round',
        'stroke-dasharray': arcLen.toFixed(2),
        'stroke-dashoffset': arcEnd.toFixed(2),
        class: 'tekia-gauge-arc',
        style: `--gauge-len: ${arcLen.toFixed(2)}px; --gauge-end: ${arcEnd.toFixed(2)}px`
      })
    );

    // Rotating needle centered at (cx, cy)
    const needleG = svgEl('g', {
      class: 'tekia-gauge-needle',
      style: `transform-origin: ${cx}px ${cy}px; --needle-deg: ${targetDeg.toFixed(1)}deg`
    });
    needleG.appendChild(
      svgEl('line', {
        x1: cx,
        y1: cy,
        x2: cx,
        y2: cy - r + (compact ? 18 : 26),
        style: tekia ? 'stroke: var(--tekia-needle, #FAF7F4)' : 'stroke: #262321',
        'stroke-width': 3.5,
        'stroke-linecap': 'round'
      })
    );
    needleG.appendChild(svgEl('circle', { cx, cy, r: 8, fill: '#EF5A6F', style: tekia ? 'stroke: var(--tekia-bg, #111011)' : 'stroke: #FFFFFF', 'stroke-width': 2.5 }));
    gaugeG.appendChild(needleG);

    // Live-ticking hero readout below needle hub
    const heroVal = String(mainEl.value || `${Math.round(ratio * 100)} %`).slice(0, 12);
    const valEl = svgEl('text', { x: cx, y: cy + (compact ? 30 : 40), 'text-anchor': 'middle', class: compact ? 'diag-hero-value' : 'diag-hero-stat' }, heroVal);
    gaugeG.appendChild(valEl);
    if (!compact && !voiceSynced) animateNumberText(valEl, heroVal, 860, mainEl.from_num);

    appendMultilineText(gaugeG, cx, cy + (compact ? 44 : 60), mainEl.label, {
      maxChars: 28,
      maxLines: 2,
      lineHeight: 15,
      cls: 'diag-node-label',
      valign: 'top'
    });

    // Side logo medallions (or verified real subject photo) popping cleanly around gauge
    const leftLogo = mainEl.logo || sceneLogo;
    const leftDomain = mainEl.logo_domain || sceneLogoDomain;
    if (!compact && resolveBrandLogoUrl(leftLogo, leftDomain)) {
      appendBrandLogo(gaugeG, 36, cy - 58, 32, leftLogo, leftDomain, uid, { highlight: true });
    } else if (!compact && String(scene.photo_url || '').trim()) {
      appendSubjectPhotoMedallion(gaugeG, 36, cy - 58, 38, scene.photo_url, uid, { highlight: true });
    }
    if (!compact && subEl && resolveBrandLogoUrl(subEl.logo, subEl.logo_domain)) {
      appendBrandLogo(gaugeG, 324, cy - 58, 32, subEl.logo, subEl.logo_domain, uid, { highlight: true });
    }

    attachInteractive(gaugeG, mainEl);
    contentLayer.appendChild(gaugeG);
    registerStep(gaugeG, mainEl, { fallbackAt: 0.04, numEl: valEl, numTarget: heroVal, startNum: mainEl.from_num });

    if (subEl && !compact) {
      const sy = cy + 104;
      const sg = svgEl('g', { class: voiceSynced ? '' : 'diag-pop-in', style: '--d: 360ms' });
      sg.appendChild(svgEl('rect', { x: 24, y: sy, width: 312, height: 40, rx: 14, class: 'diag-callout-box' }));
      sg.appendChild(svgEl('text', { x: 40, y: sy + 25, class: 'diag-callout-text' }, String(subEl.label || '').slice(0, 20)));
      if (subEl.value) {
        sg.appendChild(svgEl('text', { x: 320, y: sy + 25, 'text-anchor': 'end', class: 'diag-val-accent' }, String(subEl.value).slice(0, 14)));
      }
      attachInteractive(sg, subEl);
      contentLayer.appendChild(sg);
      registerStep(sg, subEl, { fallbackAt: 0.52, kind: 'callout' });
    }
  }

  // ------------------------------------------------------------------------
  // 8i) REJILLA-PUNTOS: 10×10 animated dot grid for percentages
  // ------------------------------------------------------------------------
  else if (type === 'rejilla-puntos') {
    const mainEl = elements[0] || { id: 'g1', label: scene.title || '', value: '50 %', num: 50, detail: scene.voice_text };
    const subEl = elements[1] || null;
    const pct = Math.max(0, Math.min(100, Math.round(Math.abs(Number(mainEl.num) || 50))));

    const gridG = svgEl('g', { class: `${voiceSynced ? '' : 'diag-pop-in'} is-focus`, style: '--d: 40ms' });
    const cols = 10;
    const cell = compact ? 14 : 16;
    const dotR = compact ? 4.4 : 5.0;
    const gridW = (cols - 1) * cell;
    const gx0 = compact ? 114 : 180 - gridW / 2;
    const gy0 = topOffset + (compact ? 18 : 6);

    // Big live-ticking percentage + logo header above grid on full stage
    const heroVal = String(mainEl.value || `${pct} %`).slice(0, 10);
    const valEl = svgEl(
      'text',
      { x: compact ? 286 : 180, y: compact ? gy0 + 48 : gy0 + 180, 'text-anchor': 'middle', class: compact ? 'diag-hero-value' : 'diag-hero-stat' },
      heroVal
    );

    for (let i = 0; i < 100; i += 1) {
      const col = i % cols;
      const row = Math.floor(i / cols);
      const isLit = i < pct;
      const dot = svgEl('circle', {
        cx: gx0 + col * cell,
        cy: gy0 + row * cell,
        r: dotR,
        class: isLit ? 'tekia-dot tekia-dot--lit' : 'tekia-dot',
        style: isLit ? `--dot-d: ${Math.round(i * 11)}ms` : ''
      });
      gridG.appendChild(dot);
    }

    if (!compact && resolveBrandLogoUrl(mainEl.logo || sceneLogo, mainEl.logo_domain || sceneLogoDomain)) {
      appendBrandLogo(gridG, 44, gy0 + 72, 34, mainEl.logo || sceneLogo, mainEl.logo_domain || sceneLogoDomain, uid, { highlight: true });
    }

    gridG.appendChild(valEl);
    if (!compact && !voiceSynced) animateNumberText(valEl, heroVal, 920, 0);

    if (!compact) {
      appendMultilineText(gridG, 180, gy0 + 200, mainEl.label, {
        maxChars: 34,
        maxLines: 2,
        lineHeight: 15,
        cls: 'diag-node-label',
        valign: 'top'
      });
    }

    attachInteractive(gridG, mainEl);
    contentLayer.appendChild(gridG);
    registerStep(gridG, mainEl, { fallbackAt: 0.04, numEl: valEl, numTarget: heroVal, startNum: 0 });

    if (subEl && !compact) {
      const sy = gy0 + 240;
      const sg = svgEl('g', { class: voiceSynced ? '' : 'diag-pop-in', style: '--d: 360ms' });
      sg.appendChild(svgEl('rect', { x: 24, y: sy, width: 312, height: 34, rx: 12, class: 'diag-callout-box' }));
      sg.appendChild(svgEl('text', { x: 40, y: sy + 22, class: 'diag-callout-text' }, String(subEl.label || '').slice(0, 20)));
      if (subEl.value) {
        sg.appendChild(svgEl('text', { x: 320, y: sy + 22, 'text-anchor': 'end', class: 'diag-val-accent' }, String(subEl.value).slice(0, 12)));
      }
      attachInteractive(sg, subEl);
      contentLayer.appendChild(sg);
      registerStep(sg, subEl, { fallbackAt: 0.48, kind: 'callout' });
    }
  }

  // ------------------------------------------------------------------------
  // 8j) PILAS-MONEDAS: Animated 3D coin stacks for prices, budgets & money
  // ------------------------------------------------------------------------
  else if (type === 'pilas-monedas') {
    const items = elements.slice(0, 3);
    const maxNum = Math.max(...items.map((e) => Math.max(0.1, Number(e.num) || 1)), 1);
    const baseY = compact ? 168 : topOffset + 174;
    const coinRx = items.length === 1 ? 48 : items.length === 2 ? 42 : 34;
    const coinRy = items.length === 1 ? 13 : 11;
    const coinStep = compact ? 9 : 11.5;
    const maxCoins = compact ? 7 : 10;

    // Subtle ground baseline
    contentLayer.appendChild(
      svgEl('line', { x1: 28, y1: baseY + coinRy + 4, x2: 332, y2: baseY + coinRy + 4, class: 'diag-axis-line' })
    );

    items.forEach((el, idx) => {
      const isFocus = el.id === focusId || el.highlight || items.length === 1;
      const count = items.length === 1
        ? (compact ? 6 : 10)
        : Math.max(2, Math.round(((Number(el.num) || 0) / maxNum) * maxCoins));
      const cx = items.length === 1 ? 180 : items.length === 2 ? (idx === 0 ? 112 : 248) : 76 + idx * 104;

      const stackG = svgEl('g', { class: `${voiceSynced ? '' : 'diag-pop-in'}${isFocus ? ' is-focus' : ''}` });
      for (let c = 0; c < count; c += 1) {
        const cy = baseY - c * coinStep;
        const coinG = svgEl('g', { class: 'tekia-coin', style: `--coin-i: ${c}` });
        coinG.appendChild(
          svgEl('path', {
            d: `M ${cx - coinRx} ${cy} L ${cx - coinRx} ${cy + coinStep - 2} A ${coinRx} ${coinRy} 0 0 0 ${cx + coinRx} ${cy + coinStep - 2} L ${cx + coinRx} ${cy} Z`,
            fill: isFocus ? `url(#coinSide-${uid})` : `url(#coinMutedSide-${uid})`
          })
        );
        coinG.appendChild(
          svgEl('ellipse', {
            cx,
            cy,
            rx: coinRx,
            ry: coinRy,
            fill: isFocus ? `url(#coinTop-${uid})` : `url(#coinMutedTop-${uid})`,
            stroke: isFocus ? 'rgba(255,255,255,0.45)' : 'rgba(255,255,255,0.16)',
            'stroke-width': 1
          })
        );
        stackG.appendChild(coinG);
      }

      const topY = baseY - (count - 1) * coinStep;
      const valText = String(el.value || (el.num !== null ? String(el.num) : '')).slice(0, 14);
      const valEl = svgEl(
        'text',
        { x: cx, y: topY - coinRy - 12, 'text-anchor': 'middle', class: isFocus ? 'tekia-coin-stat' : 'tekia-coin-stat tekia-coin-stat--muted' },
        valText
      );
      stackG.appendChild(valEl);
      if (!compact && !voiceSynced) animateNumberText(valEl, valText, 820, 0);

      // Brand logo medallion floating cleanly above stack value
      if (!compact && resolveBrandLogoUrl(el.logo || (items.length === 1 ? sceneLogo : ''), el.logo_domain || (items.length === 1 ? sceneLogoDomain : ''))) {
        appendBrandLogo(stackG, cx, topY - coinRy - 50, 34, el.logo || sceneLogo, el.logo_domain || sceneLogoDomain, uid, { highlight: isFocus });
      }

      // Label under baseline
      appendMultilineText(stackG, cx, baseY + coinRy + 20, el.label, {
        maxChars: items.length === 1 ? 28 : 14,
        maxLines: 2,
        lineHeight: 14,
        cls: isFocus ? 'diag-node-label' : 'diag-axis-label',
        valign: 'top'
      });

      attachInteractive(stackG, el);
      contentLayer.appendChild(stackG);
      registerStep(stackG, el, {
        fallbackAt: idx === 0 ? 0.04 : Math.min(0.68, idx * 0.34),
        numEl: valEl,
        numTarget: valText,
        startNum: 0
      });
    });

    if (scene.callout && !compact) {
      const cyCall = baseY + coinRy + 52;
      const cg = svgEl('g', { class: voiceSynced ? '' : 'diag-fade-in', style: '--d: 320ms' });
      cg.appendChild(svgEl('rect', { x: 20, y: cyCall, width: 320, height: 38, rx: 12, class: 'diag-callout-box' }));
      appendMultilineText(cg, 180, cyCall + 19, String(scene.callout), {
        maxChars: 34,
        maxLines: 2,
        lineHeight: 13,
        cls: 'diag-callout-text'
      });
      contentLayer.appendChild(cg);
      registerStep(cg, null, { fallbackAt: 0.34, kind: 'callout' });
    }
  }

  // ------------------------------------------------------------------------
  // 8k) ESCENA-IMAGEN: Verified real subject photo + Ken Burns + credit pill
  // ------------------------------------------------------------------------
  else if (type === 'escena-imagen' && String(scene.photo_url || scene.image_url || '').trim()) {
    const mainEl = elements[0] || { id: 'img1', label: scene.callout || scene.subtitle, value: scene.badge || 'CLAVE', detail: scene.voice_text };
    const imgY = topOffset + (compact ? 6 : 8);
    const imgH = compact ? 112 : 162;
    const imgUrl = String(scene.photo_url || scene.image_url || '').trim();
    const photoCredit = String(scene.photo_credit || '').trim();
    const imgClipId = `imgFrame-${uid}`;

    const frameG = svgEl('g', { class: `${voiceSynced ? '' : 'diag-zoom-in'} is-focus` });
    const defs = svgEl('defs');
    const cp = svgEl('clipPath', { id: imgClipId });
    cp.appendChild(svgEl('rect', { x: 18, y: imgY, width: 324, height: imgH, rx: 18 }));
    defs.appendChild(cp);
    frameG.appendChild(defs);

    const bgRect = svgEl('rect', { x: 18, y: imgY, width: 324, height: imgH, rx: 18, style: 'fill: var(--tekia-surface, #1c1819)', stroke: 'rgba(239,90,111,0.5)', 'stroke-width': 2 });
    frameG.appendChild(bgRect);
    const imgNode = svgEl('image', {
      href: imgUrl,
      x: 18,
      y: imgY,
      width: 324,
      height: imgH,
      preserveAspectRatio: 'xMidYMid slice',
      'clip-path': `url(#${imgClipId})`,
      class: compact ? '' : 'tekia-ken-burns'
    });
    const imgLogos = Array.isArray(scene.logos) && scene.logos.length > 0
      ? scene.logos.slice(0, 3)
      : elements
          .filter((e) => resolveBrandLogoUrl(e.logo, e.logo_domain))
          .slice(0, 3)
          .map((e) => ({ key: e.logo, domain: e.logo_domain, cue_word: e.cue_word || '' }));

    const sheenRect = svgEl('rect', { x: 18, y: imgY + imgH - 46, width: 324, height: 46, rx: 16, fill: 'rgba(17,16,17,0.34)', 'clip-path': `url(#${imgClipId})` });
    let creditG = null;
    if (!compact && photoCredit) {
      const shortCredit = photoCredit.replace(/^Wikipedia\s*\(ES\)\s*·\s*/i, 'Wikipedia · ').replace(/\s*\([^)]*\)\s*$/, '');
      let creditLabel = `Foto: ${shortCredit}`;
      if (creditLabel.length > 48) {
        creditLabel = creditLabel.slice(0, 48).replace(/\s+\S*$/, '').trim();
      }
      const pillW = Math.min(308, Math.max(96, creditLabel.length * 5.05 + 24));
      const pillX = Math.max(22, 336 - pillW);
      // Place credit pill top-right when bottom-left brand logos exist so they NEVER overlap!
      const pillY = imgLogos.length > 0 ? imgY + 8 : imgY + imgH - 26;
      creditG = svgEl('g', {});
      creditG.appendChild(svgEl('rect', { x: pillX, y: pillY, width: pillW, height: 19, rx: 9.5, class: 'diag-photo-credit-pill' }));
      creditG.appendChild(svgEl('text', { x: pillX + pillW / 2, y: pillY + 13, 'text-anchor': 'middle', class: 'diag-photo-credit-text' }, creditLabel));
    }
    imgNode.addEventListener('error', () => {
      // Remove frame cleanly instead of showing a broken/empty grey box!
      frameG.remove();
      if (creditG) creditG.remove();
    }, { once: true });
    frameG.appendChild(imgNode);
    frameG.appendChild(sheenRect);
    if (creditG) frameG.appendChild(creditG);
    contentLayer.appendChild(frameG);
    registerStep(frameG, mainEl, { fallbackAt: 0.02 });

    if (!compact && imgLogos.length > 0) {
      imgLogos.forEach((lg, idx) => {
        const lx = 48 + idx * 44;
        const ly = imgY + imgH - 22;
        const lgWrap = svgEl('g', { class: 'tekia-cue-logo' });
        appendBrandLogo(lgWrap, lx, ly, 32, lg.key, lg.domain, uid, { highlight: true });
        contentLayer.appendChild(lgWrap);
        registerStep(lgWrap, { id: `cue-img-logo-${idx}`, cue_word: lg.cue_word || '', label: lg.key || '' }, { fallbackAt: Math.min(0.68, 0.14 + idx * 0.24) });
      });
    }

    // Crisp bottom closing question / takeaway card (full text, zero truncation or overlap!)
    if (!compact) {
      const cardY = imgY + imgH + 12;
      const cardH = 114;
      const cardG = svgEl('g', { class: `${voiceSynced ? '' : 'diag-pop-in'} is-focus` });
      cardG.appendChild(svgEl('rect', { x: 18, y: cardY, width: 324, height: cardH, rx: 18, class: 'diag-closing-card' }));
      cardG.appendChild(svgEl('text', { x: 180, y: cardY + 22, 'text-anchor': 'middle', class: 'diag-val-accent' }, String(mainEl.value || 'QUÉDATE CON ESTO').slice(0, 26)));
      appendMultilineText(cardG, 180, cardY + 40, mainEl.label || scene.callout || scene.subtitle, {
        maxChars: 33,
        maxLines: 4,
        lineHeight: 16,
        cls: 'diag-callout-text',
        valign: 'top'
      });
      attachInteractive(cardG, mainEl);
      contentLayer.appendChild(cardG);
      registerStep(cardG, mainEl, { fallbackAt: 0.2 });
    }
  }

  // ------------------------------------------------------------------------
  // 9) CIERRE: Big key takeaway / sticky question visual card
  // ------------------------------------------------------------------------
  else {
    const mainEl = elements[0] || { id: 'key', label: scene.callout || scene.subtitle, value: 'IDEA CLAVE', detail: scene.voice_text };
    const cardY = topOffset + (compact ? 16 : 14);
    const cardH = compact ? 132 : tekia ? 240 : 220;
    const g = svgEl('g', { class: `${voiceSynced ? '' : 'diag-zoom-in'} is-focus`, style: '--d: 60ms' });

    g.appendChild(
      svgEl('rect', {
        x: 22,
        y: cardY,
        width: 316,
        height: cardH,
        rx: 24,
        class: 'diag-closing-card'
      })
    );

    // Top accent bar (pulsing gently on Tekia dark cinema!)
    g.appendChild(
      svgEl('rect', {
        x: 124,
        y: cardY + 20,
        width: 112,
        height: 5,
        rx: 3,
        fill: `url(#swipeGrad-${uid})`,
        class: tekia ? 'tekia-closing-pulse' : ''
      })
    );

    const closeLogos = [
      { key: mainEl.logo || sceneLogo, dom: mainEl.logo_domain || sceneLogoDomain },
      elements[1] ? { key: elements[1].logo, dom: elements[1].logo_domain } : null
    ].filter((x) => x && resolveBrandLogoUrl(x.key, x.dom));

    if (!compact && closeLogos.length > 0) {
      closeLogos.forEach((lg, idx) => {
        const lx = closeLogos.length === 1 ? 180 : 156 + idx * 48;
        appendBrandLogo(g, lx, cardY + 56, 36, lg.key, lg.dom, uid, { highlight: true });
      });
    }

    const labelTop = !compact && closeLogos.length > 0 ? cardY + 96 : cardY + 46;
    g.appendChild(
      svgEl('text', { x: 180, y: labelTop, 'text-anchor': 'middle', class: 'diag-val-accent' }, mainEl.value || 'QUÉDATE CON ESTO')
    );

    appendMultilineText(g, 180, labelTop + (compact ? 22 : 26), mainEl.label || scene.callout || scene.subtitle, {
      maxChars: 27,
      maxLines: 5,
      lineHeight: 19,
      cls: 'diag-closing-headline',
      valign: 'top'
    });

    attachInteractive(g, mainEl);
    contentLayer.appendChild(g);
    registerStep(g, mainEl, { fallbackAt: 0.04 });
  }

  return elGroups;
}

let uidSeq = 1;

/**
 * Renders a full-stage static preview of scene 0 for preloading upcoming feed cards
 * so swiping shows the 2D diagram instantaneously on frame 0 (ZERO blank/image flash!).
 */
export function renderPreviewDiagram(scene, container, explainer = null) {
  if (!container || !scene) return null;
  const isTekia = explainer?.style === 'tekia-short';
  const uid = `p${uidSeq++}`;
  const svg = svgEl('svg', {
    viewBox: isTekia ? '0 0 360 410' : '0 0 360 390',
    class: `diag-svg diag-svg--stage is-paused${isTekia ? ' is-tekia-short' : ''}`,
    'data-diagram-type': scene.diagram_type || 'flujo',
    role: 'img',
    'aria-label': scene.title || 'Vista previa de gráfica'
  });
  svg.appendChild(createDefs(uid));
  if (isTekia) {
    drawTekiaAmbientBackdrop(svg, uid);
    const hasHook = Boolean(explainer?.hook_banner);
    if (hasHook) {
      drawTekiaHookBanner(svg, explainer.hook_banner);
    }
    const cam = svgEl('g', { class: 'tekia-camera' });
    drawSceneContent(cam, scene, uid, { interactive: false, compact: false, tekia: true, hasHookBanner: hasHook });
    svg.appendChild(cam);
  } else {
    svg.appendChild(svgEl('rect', { x: 0, y: 0, width: 360, height: 390, fill: `url(#dotGrid-${uid})`, class: 'diag-bg-dots' }));
    drawSceneContent(svg, scene, uid, { interactive: false, compact: false });
  }
  container.replaceChildren(svg);
  if (typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(() => resolveSvgTextOverlaps(svg));
  }
  return svg;
}

/**
 * Renders a lightweight static/touchable mini-diagram SVG (used in Text Mode steps).
 */
export function renderStaticMiniDiagram(step, container, { onSelect } = {}) {
  if (!container || !step) return null;
  const uid = `m${uidSeq++}`;
  const svg = svgEl('svg', {
    viewBox: '0 0 360 210',
    class: 'diag-svg diag-svg--mini',
    role: 'img',
    'aria-label': step.title || 'Diagrama explicativo'
  });
  svg.appendChild(createDefs(uid));
  drawSceneContent(svg, step, uid, { interactive: true, compact: true, onSelect });
  container.replaceChildren(svg);
  return svg;
}

/**
 * Single reusable animated 2D Diagram Engine mounted ONLY on the active feed card.
 */
export class DiagramEngine {
  constructor() {
    this.container = null;
    this.explainer = null;
    this.svg = null;
    this._tekiaCamera = null;
    this._tekiaHookEl = null;
    this._tekiaSceneLayer = null;
    this._overlapRafId = 0;
    this.detailPill = null;
    this.elGroups = new Map();
    this.voiceSteps = [];
    this.timelineMeta = null;
    this.selectedId = '';
    this.mounted = false;
    this.isPaused = false;
    this.playbackSpeed = 1;
    this.onSelectElement = null;
    this.onTapBackground = null;
    this.onSwipeScene = null;

    this.pointerActive = false;
    this.pointerStartX = 0;
    this.pointerStartY = 0;
    this._suppressClick = false;
    this._onPointerDown = this._handlePointerDown.bind(this);
    this._onPointerUp = this._handlePointerUp.bind(this);
  }

  mount(container, explainer, { onSelectElement, onTapBackground, onSwipeScene, initialRender = true } = {}) {
    this.unmount();
    if (!container || !explainer?.scenes?.length) return false;

    this.container = container;
    this.explainer = explainer;
    this.onSelectElement = typeof onSelectElement === 'function' ? onSelectElement : () => {};
    this.onTapBackground = typeof onTapBackground === 'function' ? onTapBackground : () => {};
    this.onSwipeScene = typeof onSwipeScene === 'function' ? onSwipeScene : () => {};
    this.mounted = true;
    this.isPaused = false;
    this.selectedId = '';

    container.replaceChildren();
    this.detailPill = document.createElement('div');
    this.detailPill.className = 'diag-detail-pill';
    this.detailPill.hidden = true;
    this.detailPill.addEventListener('click', (e) => e.stopPropagation());
    container.appendChild(this.detailPill);

    container.addEventListener('pointerdown', this._onPointerDown, { passive: true });
    container.addEventListener('pointerup', this._onPointerUp, { passive: true });

    if (initialRender !== false) {
      this.renderScene(explainer.scenes[0], 0);
    }
    return true;
  }

  setScrubbing(active) {
    if (this.svg) {
      this.svg.classList.toggle('is-scrubbing-stage', Boolean(active));
    }
  }

  renderScene(scene, sceneIndex = 0, { instant = false } = {}) {
    if (!this.mounted || !this.container || !scene) return;
    this.clearSelection();
    if (this._overlapRafId) {
      cancelAnimationFrame(this._overlapRafId);
      this._overlapRafId = 0;
    }

    const isTekia = this.explainer?.style === 'tekia-short';
    if (isTekia) {
      // Persistent single-SVG continuous cinema stage: ZERO hard slide cuts or blank frames!
      if (!this.svg || !this._tekiaCamera) {
        const shellUid = `tk${uidSeq++}`;
        const svg = svgEl('svg', {
          viewBox: '0 0 360 410',
          class: `diag-svg diag-svg--stage is-tekia-short${this.isPaused ? ' is-paused' : ''}`,
          'data-scene-index': String(sceneIndex),
          'data-diagram-type': scene.diagram_type || 'flujo',
          role: 'img',
          'aria-label': scene.title || 'Short animado de Swipe'
        });
        svg.appendChild(createDefs(shellUid));
        drawTekiaAmbientBackdrop(svg, shellUid);
        this._tekiaCamera = svgEl('g', { class: 'tekia-camera' });
        svg.appendChild(this._tekiaCamera);
        this._tekiaHookEl = this.explainer?.hook_banner
          ? drawTekiaHookBanner(svg, this.explainer.hook_banner)
          : null;
        this.container.insertBefore(svg, this.detailPill);
        this.svg = svg;
        this._tekiaSceneLayer = null;
      }

      this.svg.setAttribute('data-scene-index', String(sceneIndex));
      this.svg.setAttribute('data-diagram-type', scene.diagram_type || 'flujo');
      this.svg.style.setProperty('--swipe-speed', String(this.playbackSpeed || 1));

      if (this._tekiaHookEl) {
        this._tekiaHookEl.classList.toggle('is-hidden', sceneIndex > 0);
      }

      // CLEAR previous scene IMMEDIATELY inside the SAME living SVG — ZERO overlapping cards/text!
      this.voiceSteps.forEach((s) => cancelNumberAnim(s.numEl));
      this.voiceSteps = [];
      this.timelineMeta = { moverEl: null, startY: 0, endY: 0 };

      const sceneUid = `d${uidSeq++}`;
      const sceneLayer = svgEl('g', { class: instant ? 'tekia-scene-layer' : 'tekia-scene-layer is-entering' });
      const sceneDefs = createDefs(sceneUid);
      sceneLayer.appendChild(sceneDefs);

      this.elGroups = drawSceneContent(sceneLayer, scene, sceneUid, {
        interactive: true,
        compact: false,
        voiceSynced: true,
        voiceSteps: this.voiceSteps,
        timelineMeta: this.timelineMeta,
        tekia: true,
        hasHookBanner: Boolean(this._tekiaHookEl && sceneIndex === 0),
        onSelect: (elObj) => this.selectElement(elObj)
      });

      this._tekiaCamera.replaceChildren(sceneLayer);
      this._tekiaSceneLayer = sceneLayer;
      if (typeof requestAnimationFrame === 'function') {
        const targetSvg = this.svg;
        this._overlapRafId = requestAnimationFrame(() => {
          this._overlapRafId = 0;
          resolveSvgTextOverlaps(sceneLayer, targetSvg);
        });
      }
      return;
    }

    const uid = `d${uidSeq++}`;
    const svg = svgEl('svg', {
      viewBox: '0 0 360 390',
      class: `diag-svg diag-svg--stage${this.isPaused ? ' is-paused' : ''}`,
      'data-scene-index': String(sceneIndex),
      'data-diagram-type': scene.diagram_type || 'flujo',
      role: 'img',
      'aria-label': scene.title || 'Gráfica animada de Swipe'
    });

    svg.appendChild(createDefs(uid));
    svg.appendChild(svgEl('rect', { x: 0, y: 0, width: 360, height: 390, fill: `url(#dotGrid-${uid})`, class: 'diag-bg-dots' }));

    this.voiceSteps.forEach((s) => cancelNumberAnim(s.numEl));
    this.voiceSteps = [];
    this.timelineMeta = { moverEl: null, startY: 0, endY: 0 };

    this.elGroups = drawSceneContent(svg, scene, uid, {
      interactive: true,
      compact: false,
      voiceSynced: true,
      voiceSteps: this.voiceSteps,
      timelineMeta: this.timelineMeta,
      onSelect: (elObj) => this.selectElement(elObj)
    });

    if (this.detailPill) {
      this.container.replaceChildren(svg, this.detailPill);
    } else {
      this.container.replaceChildren(svg);
    }
    this.svg = svg;
    this.svg.style.setProperty('--swipe-speed', String(this.playbackSpeed || 1));
    if (typeof requestAnimationFrame === 'function') {
      this._overlapRafId = requestAnimationFrame(() => {
        this._overlapRafId = 0;
        resolveSvgTextOverlaps(svg, svg);
      });
    }
  }

  setPlaybackSpeed(speed) {
    this.playbackSpeed = Math.min(5, Math.max(0.25, Number(speed) || 1));
    if (this.svg) {
      this.svg.style.setProperty('--swipe-speed', String(this.playbackSpeed));
    }
  }

  prepareVoiceTimeline(wordTimeline = [], scene = null) {
    if (!this.voiceSteps.length) return;
    const words = Array.isArray(wordTimeline) ? wordTimeline : [];
    const findCueFrac = (elObj) => {
      if (!elObj || !words.length) return null;
      const cueCandidates = [];
      if (elObj.cue_word) cueCandidates.push(normalizeCueWord(elObj.cue_word));
      const labelWords = String(elObj.label || '')
        .split(/\s+/)
        .map(normalizeCueWord)
        .filter((w) => w.length >= 4);
      cueCandidates.push(...labelWords.slice(0, 2));
      for (const cue of cueCandidates) {
        if (!cue) continue;
        const hit = words.find((w) => {
          const nw = normalizeCueWord(w.text);
          return nw && (nw.includes(cue) || cue.includes(nw));
        });
        if (hit && Number.isFinite(hit.start)) {
          return Math.max(0.02, Math.min(0.76, hit.start - 0.03));
        }
      }
      return null;
    };

    const usedIds = new Map();
    const n = this.voiceSteps.length;
    let firstNodeAssigned = false;

    // Pass 1: assign reveal times to nodes/logos/callouts (NEVER treat a connector as the first node!)
    this.voiceSteps.forEach((step, idx) => {
      if (step.kind === 'connector') return;
      let target = step.fallbackAt;
      if (step.kind === 'node' && !firstNodeAssigned) {
        firstNodeAssigned = true;
        target = 0.0;
        if (step.elObj?.id) usedIds.set(step.elObj.id, 0.0);
      } else if (step.kind === 'callout') {
        target = Math.max(0.32, Math.min(0.68, step.fallbackAt));
      } else if (step.elObj) {
        const key = step.elObj.id || `${idx}`;
        if (!usedIds.has(key)) {
          const matched = findCueFrac(step.elObj);
          usedIds.set(key, matched !== null ? matched : step.fallbackAt);
        }
        target = usedIds.get(key);
      } else {
        target = n > 1 ? Math.min(0.75, (idx / n) * 0.72) : 0.05;
      }
      step.revealAt = Math.max(0.0, Math.min(0.84, Number(target) || 0.0));
      step.revealed = false;
      step.node.classList.remove('is-revealed', 'is-speaking-now');
    });

    // Pass 2: connectors appear WITH their destination node (NEVER dangling before it exists!)
    this.voiceSteps.forEach((step) => {
      if (step.kind !== 'connector') return;
      const destId = step.elObj?.id;
      const destReveal = destId && usedIds.has(destId) ? usedIds.get(destId) : step.fallbackAt;
      step.revealAt = Math.max(0.02, Math.min(0.84, Number(destReveal) || 0.08));
      step.revealed = false;
      step.node.classList.remove('is-revealed', 'is-speaking-now');
    });
  }

  syncToProgress(progressFrac = 0, { allowRewind = false, instant = false } = {}) {
    if (!this.mounted) return;
    const p = Math.max(0, Math.min(1, Number(progressFrac) || 0));

    let latestRevealedNode = null;
    let latestRevealAt = -1;

    this.voiceSteps.forEach((step) => {
      const shouldShow = p >= step.revealAt;
      if (shouldShow && !step.revealed) {
        step.revealed = true;
        step.node.classList.add('is-revealed');
        if (step.numEl && step.numTarget) {
          if (instant) {
            cancelNumberAnim(step.numEl);
            step.numEl.textContent = String(step.numTarget);
          } else {
            animateNumberText(
              step.numEl,
              step.numTarget,
              Math.max(110, Math.round(740 / Math.max(0.25, this.playbackSpeed || 1))),
              step.startNum !== undefined && step.startNum !== null ? step.startNum : null
            );
          }
        }
      } else if (allowRewind && !shouldShow && step.revealed) {
        step.revealed = false;
        step.node.classList.remove('is-revealed', 'is-speaking-now');
        cancelNumberAnim(step.numEl);
      } else if (instant && shouldShow && step.numEl && step.numTarget) {
        cancelNumberAnim(step.numEl);
        step.numEl.textContent = String(step.numTarget);
      }
      if (step.revealed && step.kind === 'node' && step.revealAt >= latestRevealAt) {
        latestRevealAt = step.revealAt;
        latestRevealedNode = step.node;
      }
    });

    this.voiceSteps.forEach((step) => {
      step.node.classList.toggle('is-speaking-now', step.node === latestRevealedNode && !this.isPaused);
    });

    // Smoothly slide brand logo along vertical timeline rail in sync with speech
    if (this.timelineMeta?.moverEl) {
      const spanY = Math.max(0, (this.timelineMeta.endY || 0) - (this.timelineMeta.startY || 0));
      const eased = Math.min(1, Math.max(0, p / 0.86));
      this.timelineMeta.moverEl.setAttribute('transform', `translate(0, ${(spanY * eased).toFixed(1)})`);
    }
    // Note: Keep foreground SVG chart rock-solid (zero per-frame transform jitter on iOS Safari!);
    // ambient CSS orbs & drifting dot-grid already keep the background continuously alive.
  }

  triggerKeywordPulse(elementId) {
    if (!this.mounted || !this.elGroups.size) return;
    const target = (elementId && this.elGroups.get(elementId)) || this.elGroups.values().next().value;
    if (!target) return;
    target.classList.remove('is-keyword-pulse');
    void target.getBoundingClientRect();
    target.classList.add('is-keyword-pulse');
  }

  selectElement(elObj) {
    if (!this.mounted || !elObj?.id) return;
    this._suppressClick = true;
    setTimeout(() => {
      this._suppressClick = false;
    }, 90);

    if (this.selectedId === elObj.id) {
      this.clearSelection();
      return;
    }

    this.selectedId = elObj.id;
    this.elGroups.forEach((g, id) => {
      g.classList.toggle('is-selected', id === this.selectedId);
    });

    if (this.detailPill) {
      this.detailPill.replaceChildren();
      const head = document.createElement('div');
      head.className = 'diag-detail-pill__head';
      const title = document.createElement('strong');
      title.textContent = elObj.label || '';
      head.appendChild(title);

      if (elObj.value && elObj.value.toLowerCase() !== (elObj.label || '').toLowerCase()) {
        const val = document.createElement('span');
        val.className = 'diag-detail-pill__val';
        val.textContent = elObj.value;
        head.appendChild(val);
      }

      const close = document.createElement('button');
      close.type = 'button';
      close.className = 'diag-detail-pill__close';
      close.setAttribute('aria-label', 'Cerrar detalle');
      close.textContent = '×';
      close.addEventListener('click', (e) => {
        e.stopPropagation();
        this.clearSelection();
      });
      head.appendChild(close);

      this.detailPill.appendChild(head);
      if (elObj.detail) {
        const desc = document.createElement('p');
        desc.className = 'diag-detail-pill__desc';
        desc.textContent = elObj.detail;
        this.detailPill.appendChild(desc);
      }
      this.detailPill.hidden = false;
    }

    this.onSelectElement(elObj);
  }

  clearSelection() {
    this.selectedId = '';
    this.elGroups.forEach((g) => g.classList.remove('is-selected'));
    if (this.detailPill) {
      this.detailPill.hidden = true;
      this.detailPill.replaceChildren();
    }
  }

  setPaused(paused) {
    this.isPaused = Boolean(paused);
    if (this.svg) {
      this.svg.classList.toggle('is-paused', this.isPaused);
    }
  }

  shouldIgnoreClick() {
    return Boolean(this._suppressClick);
  }

  _handlePointerDown(ev) {
    if (!this.mounted || ev.button > 0) return;
    this.pointerActive = true;
    this.pointerStartX = ev.clientX;
    this.pointerStartY = ev.clientY;
  }

  _handlePointerUp(ev) {
    if (!this.mounted || !this.pointerActive) return;
    this.pointerActive = false;
    const dx = ev.clientX - this.pointerStartX;
    const dy = ev.clientY - this.pointerStartY;

    // Horizontal swipe switches scene cleanly WITHOUT interfering with iPhone vertical swipe!
    if (Math.abs(dx) > 44 && Math.abs(dx) > Math.abs(dy) * 1.45) {
      this._suppressClick = true;
      setTimeout(() => {
        this._suppressClick = false;
      }, 90);
      this.onSwipeScene(dx < 0 ? 'next' : 'prev');
      return;
    }

    // Tap outside interactive SVG nodes closes detail pill or triggers background tap
    if (Math.abs(dx) < 12 && Math.abs(dy) < 12 && !ev.target.closest('.diag-interactive') && !ev.target.closest('.diag-detail-pill')) {
      if (this.selectedId) {
        this._suppressClick = true;
        setTimeout(() => {
          this._suppressClick = false;
        }, 90);
        this.clearSelection();
        return;
      }
      this.onTapBackground(ev);
    }
  }

  unmount() {
    this.mounted = false;
    if (this._overlapRafId) {
      cancelAnimationFrame(this._overlapRafId);
      this._overlapRafId = 0;
    }
    this.voiceSteps.forEach((s) => cancelNumberAnim(s.numEl));
    if (this.container) {
      this.container.removeEventListener('pointerdown', this._onPointerDown);
      this.container.removeEventListener('pointerup', this._onPointerUp);
      this.container.replaceChildren();
    }
    this.svg = null;
    this._tekiaCamera = null;
    this._tekiaHookEl = null;
    this._tekiaSceneLayer = null;
    this._overlapRafId = 0;
    this.detailPill = null;
    this.elGroups.clear();
    this.voiceSteps = [];
    this.timelineMeta = null;
    this.container = null;
    this.explainer = null;
    this.selectedId = '';
  }
}
