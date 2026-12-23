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

function svgEl(tag, attrs = {}, textContent = null) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v !== undefined && v !== null) node.setAttribute(k, String(v));
  }
  if (textContent !== null) node.textContent = String(textContent);
  return node;
}

function wrapLines(text, maxChars = 16, maxLines = 2) {
  const words = String(text || '').trim().split(/\s+/).filter(Boolean);
  if (!words.length) return [''];
  const lines = [];
  let cur = '';
  let truncated = false;
  for (let i = 0; i < words.length; i += 1) {
    const w = words[i];
    const cand = cur ? `${cur} ${w}` : w;
    if (cand.length <= maxChars) {
      cur = cand;
    } else if (lines.length < maxLines - 1) {
      if (cur) lines.push(cur);
      cur = w.length > maxChars ? `${w.slice(0, maxChars - 1)}…` : w;
    } else {
      truncated = true;
      break;
    }
  }
  if (cur && lines.length < maxLines) {
    lines.push(truncated ? (cur.length >= maxChars ? `${cur.slice(0, maxChars - 1)}…` : `${cur}…`) : cur);
  }
  return lines;
}

function appendMultilineText(parent, x, y, text, { maxChars = 16, maxLines = 2, lineHeight = 15, cls = 'diag-node-label', anchor = 'middle' } = {}) {
  const lines = wrapLines(text, maxChars, maxLines);
  const startY = y - ((lines.length - 1) * lineHeight) / 2;
  const t = svgEl('text', { x, y: startY, 'text-anchor': anchor, class: cls });
  lines.forEach((line, idx) => {
    const sp = svgEl('tspan', { x, dy: idx === 0 ? '0' : String(lineHeight) }, line);
    t.appendChild(sp);
  });
  parent.appendChild(t);
  return t;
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

function animateNumberText(textEl, targetStr, durationMs = 760) {
  if (!textEl || typeof requestAnimationFrame !== 'function') return;
  const raw = String(targetStr || '').trim();
  const match = raw.match(/^([^\d\-+]*)([\-+]?\d+(?:[.,]\d+)?)(.*)$/);
  if (!match) return;
  const [, prefix, numPart, suffix] = match;
  const targetNum = parseFloat(numPart.replace(',', '.'));
  if (!Number.isFinite(targetNum) || targetNum === 0) return;
  const hasDecimals = /[.,]\d+/.test(numPart);
  const useComma = numPart.includes(',');

  const start = performance.now();
  const tick = (now) => {
    if (!textEl.isConnected) return;
    const t = Math.min(1, (now - start) / durationMs);
    const eased = 1 - Math.pow(1 - t, 3);
    const cur = targetNum * eased;
    let formatted = hasDecimals ? cur.toFixed(1) : String(Math.round(cur));
    if (useComma) formatted = formatted.replace('.', ',');
    textEl.textContent = `${prefix}${formatted}${suffix}`;
    if (t < 1) requestAnimationFrame(tick);
    else textEl.textContent = raw;
  };
  requestAnimationFrame(tick);
}

function drawSceneContent(root, scene, uid, { interactive = true, onSelect = null, compact = false } = {}) {
  const type = scene.diagram_type || 'flujo';
  const elements = Array.isArray(scene.elements) ? scene.elements : [];
  const links = Array.isArray(scene.links) ? scene.links : [];
  const focusId = scene.focus_id || elements[0]?.id || '';
  const elGroups = new Map();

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

  // Subtle top editorial title & qualitative/data badge inside SVG stage
  if (!compact) {
    if (scene.badge) {
      const badgeW = Math.max(76, scene.badge.length * 7.2 + 22);
      const badgeG = svgEl('g', { class: 'diag-fade-in', style: '--d: 0ms' });
      badgeG.append(
        svgEl('rect', {
          x: 18,
          y: 14,
          width: badgeW,
          height: 24,
          rx: 12,
          class: scene.is_qualitative ? 'diag-badge-soft' : 'diag-badge-data'
        }),
        svgEl('text', { x: 18 + badgeW / 2, y: 30, 'text-anchor': 'middle', class: 'diag-badge-text' }, scene.badge)
      );
      root.appendChild(badgeG);
    }

    if (scene.title) {
      const titleG = svgEl('g', { class: 'diag-fade-in', style: '--d: 50ms' });
      appendMultilineText(titleG, 180, 62, scene.title, {
        maxChars: 30,
        maxLines: 2,
        lineHeight: 19,
        cls: 'diag-scene-title'
      });
      root.appendChild(titleG);
    }
  }

  const contentLayer = svgEl('g', { class: 'diag-content-layer' });
  root.appendChild(contentLayer);

  const topOffset = compact ? 18 : 96;

  // ------------------------------------------------------------------------
  // 1) FLUJO: Step-by-step connected boxes with animated curved arrows
  // ------------------------------------------------------------------------
  if (type === 'flujo') {
    const items = elements.slice(0, 4);
    const count = Math.max(1, items.length);
    const gapY = compact ? 54 : count <= 3 ? 88 : 70;
    const boxW = compact ? 236 : 244;
    const boxH = compact ? 40 : count <= 3 ? 56 : 48;
    const startY = topOffset + (compact ? 10 : count <= 3 ? 22 : 6);

    items.forEach((el, idx) => {
      const isFocus = el.id === focusId || el.highlight;
      const x = (360 - boxW) / 2;
      const y = startY + idx * gapY;

      if (idx > 0) {
        const prevY = startY + (idx - 1) * gapY + boxH;
        const path = svgEl('path', {
          d: `M 180 ${prevY + 2} L 180 ${y - 6}`,
          class: 'diag-connector diag-flow-moving',
          'marker-end': `url(#arrowCoral-${uid})`,
          style: `--d: ${idx * 170 - 60}ms`
        });
        contentLayer.appendChild(path);
      }

      const g = svgEl('g', {
        class: `diag-box-node diag-pop-in${isFocus ? ' is-focus' : ''}`,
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

      // Step number circle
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

      appendMultilineText(g, x + 44, y + boxH / 2 + 4, el.label, {
        maxChars: el.value ? 18 : 24,
        maxLines: 2,
        lineHeight: 14,
        cls: 'diag-node-label',
        anchor: 'start'
      });

      if (el.value && el.value.toLowerCase() !== el.label.toLowerCase()) {
        g.appendChild(
          svgEl('text', { x: x + boxW - 14, y: y + boxH / 2 + 4, 'text-anchor': 'end', class: 'diag-val-accent' }, el.value)
        );
      }

      attachInteractive(g, el);
      contentLayer.appendChild(g);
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
      const colG = svgEl('g', { class: 'diag-pop-in', style: `--d: ${isRight ? 160 : 40}ms` });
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
      contentLayer.appendChild(colG);

      list.slice(0, 3).forEach((el, idx) => {
        const itemY = y0 + 26 + idx * (compact ? 64 : 74);
        const itemG = svgEl('g', { class: `diag-pop-in${el.id === focusId ? ' is-focus' : ''}`, style: `--d: ${idx * 130 + (isRight ? 180 : 60)}ms` });
        if (el.value) {
          itemG.appendChild(
            svgEl('text', { x: x + colW / 2, y: itemY, 'text-anchor': 'middle', class: isRight ? 'diag-val-accent' : 'diag-val-muted' }, String(el.value).slice(0, 18))
          );
        }
        appendMultilineText(itemG, x + colW / 2, itemY + (el.value ? 34 : 18), el.label, {
          maxChars: 16,
          maxLines: 3,
          lineHeight: 14,
          cls: 'diag-node-label'
        });
        attachInteractive(itemG, el);
        contentLayer.appendChild(itemG);
      });
    };

    renderCol(colA, 18, false);
    renderCol(colB, 194, true);
    contentLayer.appendChild(vsG);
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
      const g = svgEl('g', { class: `diag-pop-in${isFocus ? ' is-focus' : ''}`, style: `--d: ${idx * 160}ms` });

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
      appendMultilineText(g, railX + 32, y + 4, el.label, {
        maxChars: 26,
        maxLines: 2,
        lineHeight: 14,
        cls: 'diag-node-label',
        anchor: 'start'
      });

      attachInteractive(g, el);
      contentLayer.appendChild(g);
    });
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

    mapped.forEach(({ el, x, y }, idx) => {
      const isFocus = el.id === focusId || el.highlight;
      const g = svgEl('g', { class: `diag-pop-in${isFocus ? ' is-focus' : ''}`, style: `--d: ${idx * 150 + 100}ms` });
      if (isFocus) {
        g.appendChild(svgEl('circle', { cx: x, cy: y, r: 15, class: 'diag-pin-pulse' }));
      }
      g.appendChild(svgEl('circle', { cx: x, cy: y, r: isFocus ? 7.5 : 5.5, class: isFocus ? 'diag-dot-focus' : 'diag-dot' }));

      const labelY = y < mapY + 46 ? y + 20 : y - 13;
      const pillW = Math.min(130, Math.max(66, el.label.length * 6.5 + 18));
      const pillX = Math.max(24, Math.min(336 - pillW, x - pillW / 2));
      g.appendChild(
        svgEl('rect', { x: pillX, y: labelY - 12, width: pillW, height: 20, rx: 10, class: isFocus ? 'diag-card-focus' : 'diag-card-box' })
      );
      g.appendChild(
        svgEl('text', { x: pillX + pillW / 2, y: labelY + 2, 'text-anchor': 'middle', class: 'diag-map-label' }, el.label.slice(0, 18))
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
    const cy = topOffset + (compact ? 84 : 132);
    const radiusX = compact ? 105 : 112;
    const radiusY = compact ? 54 : 88;

    const coords = items.map((el, idx) => {
      if (idx === 0 && items.length >= 3) {
        return { el, x: 180, y: cy };
      }
      const ringIdx = items.length >= 3 ? idx - 1 : idx;
      const ringCount = items.length >= 3 ? items.length - 1 : items.length;
      const angle = -Math.PI / 2 + (ringIdx / Math.max(1, ringCount)) * Math.PI * 2;
      return {
        el,
        x: Math.round(180 + Math.cos(angle) * radiusX),
        y: Math.round(cy + Math.sin(angle) * radiusY)
      };
    });

    const nodeMap = new Map(coords.map((c) => [c.el.id, c]));
    const edges =
      links.length > 0
        ? links.map((l) => ({ a: nodeMap.get(l.from), b: nodeMap.get(l.to), label: l.label })).filter((e) => e.a && e.b)
        : coords.slice(1).map((c) => ({ a: coords[0], b: c, label: '' }));

    edges.forEach(({ a, b }, idx) => {
      contentLayer.appendChild(
        svgEl('line', {
          x1: a.x,
          y1: a.y,
          x2: b.x,
          y2: b.y,
          class: 'diag-connector diag-draw-stroke',
          'marker-end': `url(#arrowCoral-${uid})`,
          style: `--d: ${idx * 140 + 100}ms`
        })
      );
    });

    coords.forEach(({ el, x, y }, idx) => {
      const isFocus = el.id === focusId || el.highlight;
      const g = svgEl('g', { class: `diag-pop-in${isFocus ? ' is-focus' : ''}`, style: `--d: ${idx * 140}ms` });
      const r = isFocus ? (compact ? 32 : 40) : compact ? 27 : 33;
      g.appendChild(
        svgEl('circle', {
          cx: x,
          cy: y,
          r,
          class: isFocus ? 'diag-card-focus' : 'diag-card-box'
        })
      );
      appendMultilineText(g, x, y + (el.value ? -5 : 3), el.label, {
        maxChars: 10,
        maxLines: 2,
        lineHeight: 11,
        cls: 'diag-node-label-sm'
      });
      if (el.value) {
        g.appendChild(svgEl('text', { x, y: y + 17, 'text-anchor': 'middle', class: 'diag-val-accent-sm' }, String(el.value).slice(0, 11)));
      }
      attachInteractive(g, el);
      contentLayer.appendChild(g);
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
    const cardY = topOffset + (compact ? 12 : 24);
    const cardH = compact ? 142 : 226;
    const g = svgEl('g', { class: 'diag-zoom-in is-focus', style: '--d: 40ms' });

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

    const heroVal = String(mainEl.value || mainEl.label || '').slice(0, 14);
    const heroFontCls = heroVal.length > 7 ? 'diag-hero-stat diag-hero-stat--md' : 'diag-hero-stat';
    const heroTextEl = svgEl('text', { x: 180, y: cardY + (compact ? 62 : 94), 'text-anchor': 'middle', class: heroFontCls }, heroVal);
    g.appendChild(heroTextEl);
    if (!compact) animateNumberText(heroTextEl, heroVal, 780);

    appendMultilineText(g, 180, cardY + (compact ? 96 : 142), mainEl.label || scene.callout || '', {
      maxChars: 24,
      maxLines: 2,
      lineHeight: 20,
      cls: 'diag-zoom-title'
    });

    const pillText = subEl ? `${subEl.value ? `${subEl.value} · ` : ''}${subEl.label}` : scene.callout;
    if (pillText) {
      const py = cardY + cardH - (compact ? 36 : 52);
      g.appendChild(svgEl('rect', { x: 28, y: py, width: 304, height: compact ? 28 : 38, rx: 14, class: 'diag-callout-box' }));
      appendMultilineText(g, 180, py + (compact ? 18 : 22), String(pillText), {
        maxChars: 34,
        maxLines: 2,
        lineHeight: 13,
        cls: 'diag-callout-text'
      });
    }

    attachInteractive(g, mainEl);
    contentLayer.appendChild(g);
  }

  // ------------------------------------------------------------------------
  // 8c) PREGUNTA-RESPUESTA: Clear question card -> coral arrow -> direct answer
  // ------------------------------------------------------------------------
  else if (type === 'pregunta-respuesta') {
    const qEl = elements[0] || { id: 'q1', label: scene.title || '¿Qué cambia?', value: 'PREGUNTA', detail: scene.subtitle };
    const aEl = elements[1] || { id: 'a1', label: scene.callout || scene.subtitle, value: 'RESPUESTA', detail: scene.voice_text };
    const qY = topOffset + (compact ? 10 : 20);
    const qH = compact ? 58 : 88;
    const aY = qY + qH + (compact ? 22 : 38);
    const aH = compact ? 68 : 112;

    const qG = svgEl('g', { class: 'diag-pop-in', style: '--d: 40ms' });
    qG.appendChild(svgEl('rect', { x: 24, y: qY, width: 312, height: qH, rx: 18, class: 'diag-card-box' }));
    qG.appendChild(svgEl('text', { x: 180, y: qY + 20, 'text-anchor': 'middle', class: 'diag-val-muted' }, String(qEl.value || 'PREGUNTA').toUpperCase().slice(0, 22)));
    appendMultilineText(qG, 180, qY + (compact ? 42 : 56), qEl.label, {
      maxChars: 28,
      maxLines: 2,
      lineHeight: 16,
      cls: 'diag-node-label'
    });
    attachInteractive(qG, qEl);
    contentLayer.appendChild(qG);

    contentLayer.appendChild(
      svgEl('path', {
        d: `M 180 ${qY + qH + 2} L 180 ${aY - 6}`,
        class: 'diag-connector diag-draw-stroke',
        'marker-end': `url(#arrowCoral-${uid})`,
        style: '--d: 180ms'
      })
    );

    const aG = svgEl('g', { class: 'diag-zoom-in is-focus', style: '--d: 260ms' });
    aG.appendChild(svgEl('rect', { x: 24, y: aY, width: 312, height: aH, rx: 20, class: 'diag-card-focus' }));
    aG.appendChild(svgEl('text', { x: 180, y: aY + 22, 'text-anchor': 'middle', class: 'diag-val-accent' }, String(aEl.value || 'RESPUESTA').toUpperCase().slice(0, 22)));
    appendMultilineText(aG, 180, aY + (compact ? 46 : 66), aEl.label, {
      maxChars: 24,
      maxLines: 3,
      lineHeight: 19,
      cls: 'diag-zoom-title'
    });
    attachInteractive(aG, aEl);
    contentLayer.appendChild(aG);
  }

  // ------------------------------------------------------------------------
  // 8d) ESCALA-VISUAL: Proportional horizontal race/scale bars + ratio badge
  // ------------------------------------------------------------------------
  else if (type === 'escala-visual') {
    const items = elements.slice(0, 3);
    const maxNum = Math.max(...items.map((e) => Math.max(0.1, Number(e.num) || 1)), 1);
    const trackX = 24;
    const trackW = 312;
    const startY = topOffset + (compact ? 14 : 26);
    const rowGap = compact ? 52 : 76;
    const barH = compact ? 22 : 30;

    items.forEach((el, idx) => {
      const isFocus = el.id === focusId || el.highlight;
      const ratio = Math.max(0.14, Math.min(1, (Number(el.num) || 1) / maxNum));
      const fillW = Math.round(trackW * ratio);
      const ry = startY + idx * rowGap;
      const g = svgEl('g', { class: `diag-pop-in${isFocus ? ' is-focus' : ''}`, style: `--d: ${idx * 160}ms` });

      g.appendChild(svgEl('text', { x: trackX, y: ry, class: isFocus ? 'diag-node-label' : 'diag-axis-label' }, String(el.label || '').slice(0, 26)));
      if (el.value) {
        const valEl = svgEl('text', { x: trackX + trackW, y: ry, 'text-anchor': 'end', class: isFocus ? 'diag-val-accent' : 'diag-val-muted' }, String(el.value).slice(0, 14));
        g.appendChild(valEl);
        if (!compact && isFocus) animateNumberText(valEl, el.value, 720);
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
    });

    if (scene.callout && !compact) {
      const cy = startY + items.length * rowGap + 14;
      const cg = svgEl('g', { class: 'diag-fade-in', style: '--d: 420ms' });
      cg.appendChild(svgEl('rect', { x: 24, y: cy, width: 312, height: 42, rx: 14, class: 'diag-callout-box' }));
      appendMultilineText(cg, 180, cy + 25, scene.callout, { maxChars: 34, maxLines: 2, lineHeight: 14, cls: 'diag-callout-text' });
      contentLayer.appendChild(cg);
    }
  }

  // ------------------------------------------------------------------------
  // 8e) ANILLO-PROGRESO: Animated circular percentage gauge + secondary bar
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

    const g = svgEl('g', { class: 'diag-zoom-in is-focus', style: '--d: 60ms' });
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
    if (!compact) animateNumberText(valNode, centerVal, 820);

    appendMultilineText(g, cx, cy + r + (compact ? 22 : 28), mainEl.label, {
      maxChars: 28,
      maxLines: 2,
      lineHeight: 16,
      cls: 'diag-node-label'
    });
    attachInteractive(g, mainEl);
    contentLayer.appendChild(g);

    if (subEl && !compact) {
      const sy = cy + r + 58;
      const sg = svgEl('g', { class: 'diag-pop-in', style: '--d: 320ms' });
      sg.appendChild(svgEl('rect', { x: 28, y: sy, width: 304, height: 48, rx: 14, class: 'diag-callout-box' }));
      sg.appendChild(svgEl('text', { x: 44, y: sy + 29, class: 'diag-node-label' }, String(subEl.label || '').slice(0, 24)));
      if (subEl.value) {
        sg.appendChild(svgEl('text', { x: 316, y: sy + 29, 'text-anchor': 'end', class: 'diag-val-accent' }, String(subEl.value).slice(0, 12)));
      }
      attachInteractive(sg, subEl);
      contentLayer.appendChild(sg);
    }
  }

  // ------------------------------------------------------------------------
  // 8f) CAPAS-CORTE: Animated cross-section cutaway (oval/layered interior)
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
      const ellG = svgEl('g', { class: 'diag-zoom-in', style: `--d: ${idx * 220}ms` });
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

      // Leader line + clean label column on the right (ZERO overlap!)
      const lx = compact ? 204 : 244;
      const ly = topOffset + (compact ? 38 + idx * 42 : 66 + idx * 62);
      const targetX = cx + Math.round(rxBase * sc * 0.72);
      const targetY = cy - Math.round(ryBase * sc * (idx === 0 ? 0.55 : idx === 1 ? 0.1 : -0.35));

      const lblG = svgEl('g', { class: 'diag-fade-in', style: `--d: ${idx * 220 + 180}ms` });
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
    });

    if (scene.callout && !compact) {
      const cyCall = topOffset + 232;
      const cg = svgEl('g', { class: 'diag-pop-in', style: '--d: 580ms' });
      cg.appendChild(svgEl('rect', { x: 24, y: cyCall, width: 312, height: 38, rx: 14, class: 'diag-callout-box' }));
      cg.appendChild(svgEl('text', { x: 180, y: cyCall + 23, 'text-anchor': 'middle', class: 'diag-callout-text' }, String(scene.callout).slice(0, 42)));
      contentLayer.appendChild(cg);
    }
  }

  // ------------------------------------------------------------------------
  // 8g) ANTES-DESPUES-VISUAL: Structural transformation (top -> coral arrow -> bottom)
  // ------------------------------------------------------------------------
  else if (type === 'antes-despues-visual') {
    const beforeEl = elements[0] || { id: 'b1', label: 'Antes', value: 'ANTES', detail: '' };
    const afterEl = elements[1] || { id: 'a1', label: 'Ahora', value: 'AHORA', detail: '' };
    const topY = topOffset + (compact ? 6 : 16);
    const boxH = compact ? 64 : 96;

    // BEFORE state card with calm muted schematic blocks
    const bG = svgEl('g', { class: 'diag-pop-in', style: '--d: 40ms' });
    bG.appendChild(svgEl('rect', { x: 22, y: topY, width: 316, height: boxH, rx: 18, class: 'diag-card-box' }));
    bG.appendChild(svgEl('text', { x: 40, y: topY + 24, class: 'diag-val-muted' }, String(beforeEl.value || 'ANTES').toUpperCase().slice(0, 20)));
    appendMultilineText(bG, 40, topY + (compact ? 45 : 60), beforeEl.label, { maxChars: 24, maxLines: 2, lineHeight: 16, cls: 'diag-node-label', anchor: 'start' });
    // Mini visual glyph: rigid single block
    bG.appendChild(svgEl('rect', { x: 264, y: topY + (compact ? 18 : 28), width: 54, height: compact ? 28 : 40, rx: 8, fill: 'var(--diag-bar-muted)' }));
    attachInteractive(bG, beforeEl);
    contentLayer.appendChild(bG);

    // Animated coral transition arrow
    const arrowY1 = topY + boxH + 4;
    const arrowY2 = arrowY1 + (compact ? 22 : 34);
    contentLayer.appendChild(
      svgEl('path', {
        d: `M 180 ${arrowY1} L 180 ${arrowY2}`,
        class: 'diag-connector diag-flow-moving',
        'marker-end': `url(#arrowCoral-${uid})`
      })
    );

    // AFTER state card with stepped coral bars visual glyph
    const botY = arrowY2 + 6;
    const aG = svgEl('g', { class: 'diag-zoom-in is-focus', style: '--d: 260ms' });
    aG.appendChild(svgEl('rect', { x: 22, y: botY, width: 316, height: boxH + (compact ? 4 : 12), rx: 20, class: 'diag-card-focus' }));
    aG.appendChild(svgEl('text', { x: 40, y: botY + 24, class: 'diag-val-accent' }, String(afterEl.value || 'AHORA').toUpperCase().slice(0, 20)));
    appendMultilineText(aG, 40, botY + (compact ? 48 : 66), afterEl.label, { maxChars: 23, maxLines: 2, lineHeight: 17, cls: 'diag-node-label', anchor: 'start' });
    // Mini visual glyph: 4 stepped coral bars showing flexibility / transformation
    [12, 22, 32, 42].forEach((bh, i) => {
      aG.appendChild(
        svgEl('rect', {
          x: 260 + i * 15,
          y: botY + (compact ? 54 : 78) - bh * (compact ? 0.7 : 1),
          width: 10,
          height: bh * (compact ? 0.7 : 1),
          rx: 4,
          fill: i === 3 ? `url(#swipeGrad-${uid})` : 'rgba(239, 90, 111, 0.52)',
          class: 'diag-bar-grow',
          style: `transform-origin: ${265 + i * 15}px ${botY + (compact ? 54 : 78)}px; --d: ${300 + i * 90}ms`
        })
      );
    });
    attachInteractive(aG, afterEl);
    contentLayer.appendChild(aG);
  }

  // ------------------------------------------------------------------------
  // 9) CIERRE: Big key takeaway visual card
  // ------------------------------------------------------------------------
  else {
    const mainEl = elements[0] || { id: 'key', label: scene.callout || scene.subtitle, value: 'IDEA CLAVE', detail: scene.voice_text };
    const cardY = topOffset + (compact ? 16 : 36);
    const cardH = compact ? 132 : 210;
    const g = svgEl('g', { class: 'diag-zoom-in is-focus', style: '--d: 60ms' });

    g.appendChild(
      svgEl('rect', {
        x: 24,
        y: cardY,
        width: 312,
        height: cardH,
        rx: 24,
        class: 'diag-closing-card'
      })
    );

    // Top accent bar
    g.appendChild(
      svgEl('rect', {
        x: 132,
        y: cardY + 18,
        width: 96,
        height: 5,
        rx: 3,
        fill: `url(#swipeGrad-${uid})`
      })
    );

    g.appendChild(
      svgEl('text', { x: 180, y: cardY + 46, 'text-anchor': 'middle', class: 'diag-val-accent' }, mainEl.value || 'QUÉDATE CON ESTO')
    );

    appendMultilineText(g, 180, cardY + (compact ? 82 : 108), mainEl.label || scene.callout || scene.subtitle, {
      maxChars: 22,
      maxLines: 4,
      lineHeight: 22,
      cls: 'diag-closing-headline'
    });

    attachInteractive(g, mainEl);
    contentLayer.appendChild(g);
  }

  return elGroups;
}

let uidSeq = 1;

/**
 * Renders a full-stage static preview of scene 0 for preloading upcoming feed cards
 * so swiping shows the 2D diagram instantaneously on frame 0 (ZERO blank/image flash!).
 */
export function renderPreviewDiagram(scene, container) {
  if (!container || !scene) return null;
  const uid = `p${uidSeq++}`;
  const svg = svgEl('svg', {
    viewBox: '0 0 360 390',
    class: 'diag-svg diag-svg--stage is-paused',
    'data-diagram-type': scene.diagram_type || 'flujo',
    role: 'img',
    'aria-label': scene.title || 'Vista previa de gráfica'
  });
  svg.appendChild(createDefs(uid));
  svg.appendChild(svgEl('rect', { x: 0, y: 0, width: 360, height: 390, fill: `url(#dotGrid-${uid})`, class: 'diag-bg-dots' }));
  drawSceneContent(svg, scene, uid, { interactive: false, compact: false });
  container.replaceChildren(svg);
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
    this.detailPill = null;
    this.elGroups = new Map();
    this.selectedId = '';
    this.mounted = false;
    this.isPaused = false;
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

  mount(container, explainer, { onSelectElement, onTapBackground, onSwipeScene } = {}) {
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

    this.renderScene(explainer.scenes[0], 0);
    return true;
  }

  renderScene(scene, sceneIndex = 0) {
    if (!this.mounted || !this.container || !scene) return;
    this.clearSelection();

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

    this.elGroups = drawSceneContent(svg, scene, uid, {
      interactive: true,
      compact: false,
      onSelect: (elObj) => this.selectElement(elObj)
    });

    if (this.svg && this.svg.parentNode === this.container) {
      this.container.replaceChild(svg, this.svg);
    } else {
      this.container.insertBefore(svg, this.detailPill);
    }
    this.svg = svg;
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
    if (this.container) {
      this.container.removeEventListener('pointerdown', this._onPointerDown);
      this.container.removeEventListener('pointerup', this._onPointerUp);
      this.container.replaceChildren();
    }
    this.svg = null;
    this.detailPill = null;
    this.elGroups.clear();
    this.container = null;
    this.explainer = null;
    this.selectedId = '';
  }
}
