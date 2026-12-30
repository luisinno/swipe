/* ==========================================================================
   Swipe v7 — Text Mode + Interactive Flashcards Renderer (`studyView.js`)
   - Designed for silent reading & study (class, bus, quick review)
   - Zero audio needed, instant render inside the feed card
   - Includes:
     * Touchable category pill -> opens Topic Weight / Source Bottom Sheet
     * "Explícamelo más simple" instant toggle per piece
     * Clear 4-6 sentence summary
     * Step-by-step explanation synced to Video scenes + touchable 2D mini-diagrams
     * 3-5 flippable study flashcards with "Repasar" / "La sé" & "Guardar flashcards"
   ========================================================================== */

import { renderStaticMiniDiagram } from '../diagrams/diagramEngine.js?v=13.3';
import { buildFallbackStudyFromItem } from '../diagrams/diagramSchema.js?v=11.0';
import {
  EXPLANATION_LEVEL_LABELS,
  POLITICS_TYPE_MAP,
  formatShortDate,
  normalizeExplanationLevel,
  resolveContentMeta,
  safeUrl
} from '../utils.js?v=14.4';

function buildPoliticsContrastBlock(politics) {
  if (!politics || typeof politics !== 'object') return null;

  const hasBias = Boolean(politics.bias_distribution);
  const perspectives = Array.isArray(politics.perspectives) ? politics.perspectives : [];
  const factCheck = politics.fact_check && typeof politics.fact_check === 'object' ? politics.fact_check : null;
  const sources = Array.isArray(politics.sources) ? politics.sources : [];

  if (!hasBias && perspectives.length === 0 && !factCheck && sources.length === 0) {
    return null;
  }

  const section = document.createElement('section');
  section.className = 'politics-contrast-card';
  section.setAttribute('aria-label', 'Cobertura contrastada de Política');

  // Header: "Cobertura contrastada" + attributed Ground News link
  const head = document.createElement('div');
  head.className = 'politics-contrast-head';

  const titleWrap = document.createElement('div');
  titleWrap.className = 'politics-contrast-head__left';

  const eyebrow = document.createElement('span');
  eyebrow.className = 'study-section-eyebrow politics-contrast-eyebrow';
  eyebrow.textContent = 'Cobertura contrastada';
  titleWrap.appendChild(eyebrow);

  if (politics.type_label) {
    const subTag = document.createElement('span');
    subTag.className = 'politics-contrast-subtag';
    subTag.textContent = politics.type_label;
    titleWrap.appendChild(subTag);
  }

  head.appendChild(titleWrap);

  const gnUrl = safeUrl(politics.ground_news_url) || 'https://ground.news/';
  const gnLink = document.createElement('a');
  gnLink.className = 'politics-gn-link';
  gnLink.href = gnUrl;
  gnLink.target = '_blank';
  gnLink.rel = 'noopener noreferrer';
  gnLink.textContent = 'Ground News ↗';
  gnLink.addEventListener('click', (e) => e.stopPropagation());
  head.appendChild(gnLink);

  section.appendChild(head);

  // Bias distribution bar (Izquierda / Centro / Derecha)
  if (hasBias) {
    const { left = 0, center = 0, right = 0 } = politics.bias_distribution;
    const distWrap = document.createElement('div');
    distWrap.className = 'politics-bias-wrap';

    const bar = document.createElement('div');
    bar.className = 'politics-bias-bar';
    bar.setAttribute('role', 'img');
    bar.setAttribute(
      'aria-label',
      `Distribución de cobertura: Izquierda ${left} %, Centro ${center} %, Derecha ${right} %`
    );

    const segLeft = document.createElement('span');
    segLeft.className = 'politics-bias-bar__seg politics-bias-bar__seg--left';
    segLeft.style.width = `${left}%`;

    const segCenter = document.createElement('span');
    segCenter.className = 'politics-bias-bar__seg politics-bias-bar__seg--center';
    segCenter.style.width = `${center}%`;

    const segRight = document.createElement('span');
    segRight.className = 'politics-bias-bar__seg politics-bias-bar__seg--right';
    segRight.style.width = `${right}%`;

    bar.append(segLeft, segCenter, segRight);

    const legend = document.createElement('div');
    legend.className = 'politics-bias-legend';

    const items = [
      { cls: 'left', label: `Izquierda ${left} %` },
      { cls: 'center', label: `Centro ${center} %` },
      { cls: 'right', label: `Derecha ${right} %` }
    ];
    items.forEach(({ cls, label }) => {
      const span = document.createElement('span');
      span.className = `politics-bias-legend__item politics-bias-legend__item--${cls}`;
      const dot = document.createElement('span');
      dot.className = 'politics-bias-legend__dot';
      dot.setAttribute('aria-hidden', 'true');
      const txt = document.createElement('span');
      txt.textContent = label;
      span.append(dot, txt);
      legend.appendChild(span);
    });

    distWrap.append(bar, legend);
    section.appendChild(distWrap);
  }

  // Perspectives grid (both versions side-by-side / stacked)
  if (perspectives.length > 0) {
    const grid = document.createElement('div');
    grid.className = 'politics-perspectives-grid';

    perspectives.forEach((p) => {
      const card = document.createElement('article');
      card.className = `politics-perspective-card politics-perspective-card--${p.side || 'centro'}`;

      const top = document.createElement('div');
      top.className = 'politics-perspective-card__top';

      const sideEl = document.createElement('span');
      sideEl.className = 'politics-perspective-side';
      sideEl.textContent = p.side_label || 'Enfoque';

      const badge = document.createElement('span');
      badge.className = `politics-bias-badge politics-bias-badge--${p.side || 'centro'}`;
      badge.textContent = p.bias_label || '';

      top.append(sideEl);
      if (badge.textContent) top.appendChild(badge);
      card.appendChild(top);

      if (p.outlet || p.url) {
        const outletRow = document.createElement('div');
        outletRow.className = 'politics-perspective-outlet-row';

        if (p.outlet) {
          const outletEl = document.createElement('strong');
          outletEl.className = 'politics-perspective-outlet';
          outletEl.textContent = p.outlet;
          outletRow.appendChild(outletEl);
        }

        const safePerspectiveUrl = safeUrl(p.url);
        if (safePerspectiveUrl) {
          const link = document.createElement('a');
          link.className = 'politics-perspective-link';
          link.href = safePerspectiveUrl;
          link.target = '_blank';
          link.rel = 'noopener noreferrer';
          link.textContent = 'Fuente ↗';
          link.addEventListener('click', (e) => e.stopPropagation());
          outletRow.appendChild(link);
        }

        card.appendChild(outletRow);
      }

      if (p.framing) {
        const framingEl = document.createElement('p');
        framingEl.className = 'politics-perspective-framing';
        framingEl.textContent = p.framing;
        card.appendChild(framingEl);
      }

      grid.appendChild(card);
    });

    section.appendChild(grid);
  }

  // Fact-check box
  if (factCheck && (factCheck.summary || factCheck.status)) {
    const fcBox = document.createElement('div');
    fcBox.className = 'politics-factcheck-box';

    const fcHead = document.createElement('div');
    fcHead.className = 'politics-factcheck-head';

    const fcTitle = document.createElement('span');
    fcTitle.className = 'politics-factcheck-label';
    fcTitle.textContent = 'Fact-check';

    const fcStatus = document.createElement('span');
    fcStatus.className = 'politics-factcheck-status';
    fcStatus.textContent = factCheck.status || 'Verificación';

    fcHead.append(fcTitle, fcStatus);
    fcBox.appendChild(fcHead);

    if (factCheck.summary) {
      const fcSummary = document.createElement('p');
      fcSummary.className = 'politics-factcheck-summary';
      fcSummary.textContent = factCheck.summary;
      fcBox.appendChild(fcSummary);
    }

    const safeFcUrl = safeUrl(factCheck.url);
    if (safeFcUrl || factCheck.source_name) {
      const fcFoot = document.createElement('div');
      fcFoot.className = 'politics-factcheck-foot';
      if (safeFcUrl) {
        const fcLink = document.createElement('a');
        fcLink.className = 'politics-factcheck-link';
        fcLink.href = safeFcUrl;
        fcLink.target = '_blank';
        fcLink.rel = 'noopener noreferrer';
        fcLink.textContent = `Verificación: ${factCheck.source_name || 'Abrir fuente'} ↗`;
        fcLink.addEventListener('click', (e) => e.stopPropagation());
        fcFoot.appendChild(fcLink);
      } else {
        const fcSrc = document.createElement('span');
        fcSrc.className = 'politics-factcheck-src';
        fcSrc.textContent = `Verificación: ${factCheck.source_name}`;
        fcFoot.appendChild(fcSrc);
      }
      fcBox.appendChild(fcFoot);
    }

    section.appendChild(fcBox);
  }

  // Compact list of all sources with bias badges
  if (sources.length > 0) {
    const srcWrap = document.createElement('div');
    srcWrap.className = 'politics-sources-wrap';

    const srcTitle = document.createElement('span');
    srcTitle.className = 'politics-sources-title';
    srcTitle.textContent = 'Todas las fuentes';

    const srcList = document.createElement('div');
    srcList.className = 'politics-sources-list';

    sources.forEach((src) => {
      const validUrl = safeUrl(src.url);
      const itemEl = document.createElement(validUrl ? 'a' : 'span');
      itemEl.className = 'politics-source-item';
      if (validUrl) {
        itemEl.href = validUrl;
        itemEl.target = '_blank';
        itemEl.rel = 'noopener noreferrer';
        itemEl.addEventListener('click', (e) => e.stopPropagation());
      }

      const nameEl = document.createElement('span');
      nameEl.className = 'politics-source-item__name';
      nameEl.textContent = validUrl ? `${src.name} ↗` : src.name;

      const biasEl = document.createElement('span');
      biasEl.className = `politics-bias-badge politics-bias-badge--${src.bias || 'centro'}`;
      biasEl.textContent = src.bias_label || src.bias || '';

      itemEl.append(nameEl);
      if (biasEl.textContent) itemEl.appendChild(biasEl);
      srcList.appendChild(itemEl);
    });

    srcWrap.append(srcTitle, srcList);
    section.appendChild(srcWrap);
  }

  return section;
}

export function buildStudySurface(
  item,
  {
    globalLevel = 'normal',
    flashcardStore,
    onOpenTopicSheet,
    onCycleLevel,
    onSwitchToVideo,
    onFlashcardAction,
    onSaveDeck
  } = {}
) {
  const activeLevel = normalizeExplanationLevel(globalLevel || item.explanation_level || 'normal');
  const study = item.study || buildFallbackStudyFromItem(item);
  const root = document.createElement('div');
  root.className = 'study-surface';
  root.dataset.itemId = item.id;
  root.dataset.explanationLevel = activeLevel;

  let isSimpleLocal = false;

  // Inner smooth-scrollable reading area (keeps vertical card snap working at boundaries)
  const scroller = document.createElement('div');
  scroller.className = 'study-scroller';

  // 1) Top Meta Row: Content type pill + Touchable topic pill + Politics subtype + "Explícamelo más simple"
  const metaRow = document.createElement('div');
  metaRow.className = 'study-meta-row';

  const contentMeta = resolveContentMeta(item);
  const typePill = document.createElement('span');
  const typeLabelText = item.content_type_label || contentMeta.content_type_label;
  const typeToneClass = contentMeta.is_new
    ? contentMeta.kind === 'evergreen'
      ? 'content-type-pill--curiosity-new'
      : 'content-type-pill--news-new'
    : 'content-type-pill--archive';
  typePill.className = `content-type-pill ${typeToneClass}`;
  typePill.textContent = typeLabelText;

  const topicBtn = document.createElement('button');
  topicBtn.type = 'button';
  topicBtn.className = 'category-pill category-pill--interactive';
  topicBtn.dataset.action = 'topic-sheet';
  topicBtn.textContent = item.category_label || item.category;
  topicBtn.setAttribute('aria-label', `Ajustar peso de ${topicBtn.textContent} y ver fuente`);
  topicBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    if (typeof onOpenTopicSheet === 'function') onOpenTopicSheet(item);
  });

  const simpleBtn = document.createElement('button');
  simpleBtn.type = 'button';
  simpleBtn.className = `study-simple-btn${isSimpleLocal ? ' is-active' : ''}`;
  simpleBtn.setAttribute('aria-pressed', String(isSimpleLocal));
  simpleBtn.textContent = isSimpleLocal ? 'Modo normal' : 'Explícamelo más simple';

  metaRow.append(typePill, topicBtn);

  if (item.importance_tier === 'major') {
    const impPill = document.createElement('span');
    impPill.className = 'importance-pill importance-pill--major';
    impPill.textContent = 'Muy importante';
    if (item.importance_reason) {
      impPill.title = item.importance_reason;
    }
    metaRow.appendChild(impPill);
  }

  if (item.is_breakthrough) {
    const btPill = document.createElement('span');
    btPill.className = 'breakthrough-pill';
    btPill.textContent = 'Nuevo de verdad';
    metaRow.appendChild(btPill);
  }

  if (item.category === 'politica') {
    const typeLabel =
      item.politics?.type_label ||
      (item.politics_type ? POLITICS_TYPE_MAP[item.politics_type]?.label : '');
    if (typeLabel) {
      const pTypePill = document.createElement('span');
      pTypePill.className = 'study-politics-type-pill';
      pTypePill.textContent = typeLabel;
      metaRow.appendChild(pTypePill);
    }
  }

  metaRow.append(simpleBtn);

  // 1b) Clear Dual Dates Row: Original Source Date + Active Explanation Level Badge (+ Swipe date)
  const datesRow = document.createElement('div');
  datesRow.className = 'study-dates-row';
  const pubShort = formatShortDate(item.published_at || contentMeta.published_at);
  const ingShort = formatShortDate(item.ingested_at || contentMeta.ingested_at || item.created_at);

  const pubChip = document.createElement('span');
  pubChip.className = 'study-date-chip';
  pubChip.textContent = pubShort ? `Fuente: ${pubShort}` : 'Fuente: Verificada';
  datesRow.appendChild(pubChip);

  const levelBadge = document.createElement(typeof onCycleLevel === 'function' ? 'button' : 'span');
  if (levelBadge.tagName === 'BUTTON') {
    levelBadge.type = 'button';
    levelBadge.setAttribute('aria-label', `Nivel actual: ${EXPLANATION_LEVEL_LABELS[activeLevel]}. Toca para cambiar`);
    levelBadge.addEventListener('click', (e) => {
      e.stopPropagation();
      onCycleLevel(item, activeLevel);
    });
  }
  levelBadge.className = `study-level-badge study-level-badge--${activeLevel}`;
  levelBadge.textContent = `Nivel: ${EXPLANATION_LEVEL_LABELS[activeLevel]}`;
  datesRow.appendChild(levelBadge);

  if (ingShort) {
    const ingChip = document.createElement('span');
    ingChip.className = 'study-date-chip';
    ingChip.textContent = `En Swipe: ${ingShort}`;
    datesRow.appendChild(ingChip);
  }

  // 2) Headline
  const titleEl = document.createElement('h2');
  titleEl.className = 'study-headline';
  titleEl.textContent = item.headline;

  // 3) Clear Summary Block (4-6 short sentences, toggles with Simple version)
  const summaryBox = document.createElement('section');
  summaryBox.className = 'study-summary-card';

  const summaryLabel = document.createElement('span');
  summaryLabel.className = 'study-section-eyebrow';

  const summaryList = document.createElement('div');
  summaryList.className = 'study-summary-lines';

  const renderSummaryLines = () => {
    summaryLabel.textContent = isSimpleLocal ? 'Explicación simple' : 'Resumen claro';
    summaryList.replaceChildren();
    const lines =
      isSimpleLocal && Array.isArray(study.simple_summary) && study.simple_summary.length > 0
        ? study.simple_summary
        : study.summary_sentences || item.summary_beats || [];

    lines.forEach((line) => {
      const p = document.createElement('p');
      p.className = 'study-summary-line';
      p.textContent = line;
      summaryList.appendChild(p);
    });
  };
  renderSummaryLines();
  summaryBox.append(summaryLabel, summaryList);

  simpleBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    isSimpleLocal = !isSimpleLocal;
    simpleBtn.classList.toggle('is-active', isSimpleLocal);
    simpleBtn.setAttribute('aria-pressed', String(isSimpleLocal));
    simpleBtn.textContent = isSimpleLocal ? 'Modo normal' : 'Explícamelo más simple';
    renderSummaryLines();
  });

  // 4) Step-by-step explanation with inline touchable 2D mini-diagrams
  const stepsSection = document.createElement('section');
  stepsSection.className = 'study-steps-section';

  const stepsHead = document.createElement('div');
  stepsHead.className = 'study-section-head';
  const stepsTitle = document.createElement('h3');
  stepsTitle.className = 'study-section-title';
  stepsTitle.textContent = 'Paso a paso';
  stepsHead.appendChild(stepsTitle);
  stepsSection.appendChild(stepsHead);

  const steps = Array.isArray(study.steps) && study.steps.length > 0 ? study.steps : [];
  steps.forEach((step, idx) => {
    const stepCard = document.createElement('div');
    stepCard.className = 'study-step-card';
    stepCard.dataset.stepIndex = String(idx);
    stepCard.dataset.sceneId = step.scene_id || `sc${idx + 1}`;

    const stepHead = document.createElement('div');
    stepHead.className = 'study-step-card__head';

    const num = document.createElement('span');
    num.className = 'study-step-num';
    num.textContent = String(idx + 1);

    const stTitle = document.createElement('strong');
    stTitle.className = 'study-step-title';
    stTitle.textContent = step.title || `Paso ${idx + 1}`;

    const watchStepBtn = document.createElement('button');
    watchStepBtn.type = 'button';
    watchStepBtn.className = 'study-watch-step-btn';
    watchStepBtn.textContent = 'Ver en vídeo';
    watchStepBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (typeof onSwitchToVideo === 'function') onSwitchToVideo(idx);
    });

    stepHead.append(num, stTitle, watchStepBtn);

    const stBody = document.createElement('p');
    stBody.className = 'study-step-body';
    stBody.textContent = step.body;

    stepCard.append(stepHead, stBody);

    // Inline mini 2D diagram if step has elements (every 1st/key step or up to 3 diagrams for speed)
    if (Array.isArray(step.elements) && step.elements.length > 0 && idx < 4) {
      const diagWrap = document.createElement('div');
      diagWrap.className = 'study-mini-diagram';
      const noteEl = document.createElement('p');
      noteEl.className = 'study-mini-note';
      noteEl.hidden = true;

      renderStaticMiniDiagram(step, diagWrap, {
        onSelect: (elObj) => {
          noteEl.textContent = `${elObj.label}${elObj.value ? ` (${elObj.value})` : ''}: ${elObj.detail}`;
          noteEl.hidden = false;
        }
      });

      stepCard.append(diagWrap, noteEl);
    }

    stepsSection.appendChild(stepCard);
  });

  // 5) Study Flashcards (3-5 flippable Q&A cards + Save Deck button)
  const fcSection = document.createElement('section');
  fcSection.className = 'study-flashcards-section';

  const fcHead = document.createElement('div');
  fcHead.className = 'study-section-head';

  const fcTitle = document.createElement('h3');
  fcTitle.className = 'study-section-title';
  fcTitle.textContent = `Flashcards (${(study.flashcards || []).length})`;

  const deckSavedInitial = flashcardStore ? flashcardStore.isDeckSaved(item.id) : false;
  const saveDeckBtn = document.createElement('button');
  saveDeckBtn.type = 'button';
  saveDeckBtn.className = `study-save-deck-btn${deckSavedInitial ? ' is-saved' : ''}`;
  saveDeckBtn.setAttribute('aria-pressed', String(deckSavedInitial));
  saveDeckBtn.textContent = deckSavedInitial ? 'Flashcards guardadas' : 'Guardar flashcards';
  saveDeckBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    if (!flashcardStore) return;
    const savedNow = flashcardStore.toggleSaveDeck(item, study.flashcards || []);
    saveDeckBtn.classList.toggle('is-saved', savedNow);
    saveDeckBtn.setAttribute('aria-pressed', String(savedNow));
    saveDeckBtn.textContent = savedNow ? 'Flashcards guardadas' : 'Guardar flashcards';
    if (typeof onSaveDeck === 'function') onSaveDeck(savedNow);
  });

  fcHead.append(fcTitle, saveDeckBtn);
  fcSection.appendChild(fcHead);

  const fcList = document.createElement('div');
  fcList.className = 'study-flashcards-list';

  (study.flashcards || []).forEach((fc) => {
    const existing = flashcardStore ? flashcardStore.getCardState(item.id, fc.id) : null;
    const fcItem = document.createElement('div');
    fcItem.className = 'flashcard-item';
    if (existing?.status) fcItem.dataset.srsStatus = existing.status;

    const flipBtn = document.createElement('button');
    flipBtn.type = 'button';
    flipBtn.className = 'flashcard-flip-card';
    flipBtn.setAttribute('aria-expanded', 'false');

    const frontFace = document.createElement('div');
    frontFace.className = 'flashcard-face flashcard-face--front';
    const fTag = document.createElement('span');
    fTag.className = 'flashcard-tag';
    fTag.textContent = fc.tag || 'Clave';
    const fQ = document.createElement('p');
    fQ.className = 'flashcard-text';
    fQ.textContent = fc.front;
    const fHint = document.createElement('span');
    fHint.className = 'flashcard-hint';
    fHint.textContent = 'Toca para ver la respuesta';
    frontFace.append(fTag, fQ, fHint);

    const backFace = document.createElement('div');
    backFace.className = 'flashcard-face flashcard-face--back';
    const bTag = document.createElement('span');
    bTag.className = 'flashcard-tag flashcard-tag--answer';
    bTag.textContent = 'Respuesta';
    const bA = document.createElement('p');
    bA.className = 'flashcard-text';
    bA.textContent = fc.back;
    const bHint = document.createElement('span');
    bHint.className = 'flashcard-hint';
    bHint.textContent = 'Toca para volver a la pregunta';
    backFace.append(bTag, bA, bHint);

    flipBtn.append(frontFace, backFace);
    flipBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      const flipped = flipBtn.classList.toggle('is-flipped');
      flipBtn.setAttribute('aria-expanded', String(flipped));
    });

    const fcControls = document.createElement('div');
    fcControls.className = 'flashcard-actions';

    const reviewBtn = document.createElement('button');
    reviewBtn.type = 'button';
    reviewBtn.className = `fc-btn fc-btn--review${existing?.status === 'review' ? ' is-active' : ''}`;
    reviewBtn.textContent = existing?.status === 'review' ? 'En Repaso (hoy)' : 'Repasar';

    const knownBtn = document.createElement('button');
    knownBtn.type = 'button';
    knownBtn.className = `fc-btn fc-btn--known${existing && existing.status !== 'review' ? ' is-active' : ''}`;
    knownBtn.textContent =
      existing && existing.status !== 'review'
        ? `La sé (${flashcardStore.formatNextIntervalLabel(existing.intervalDays)})`
        : 'La sé';

    reviewBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (!flashcardStore) return;
      flashcardStore.markReview(item, fc);
      fcItem.dataset.srsStatus = 'review';
      reviewBtn.classList.add('is-active');
      reviewBtn.textContent = 'En Repaso (hoy)';
      knownBtn.classList.remove('is-active');
      knownBtn.textContent = 'La sé';
      if (typeof onFlashcardAction === 'function') onFlashcardAction('review', fc);
    });

    knownBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (!flashcardStore) return;
      const saved = flashcardStore.markKnown(item, fc);
      fcItem.dataset.srsStatus = saved?.status || 'known';
      knownBtn.classList.add('is-active');
      knownBtn.textContent = `La sé (${flashcardStore.formatNextIntervalLabel(saved?.intervalDays ?? 1)})`;
      reviewBtn.classList.remove('is-active');
      reviewBtn.textContent = 'Repasar';
      if (typeof onFlashcardAction === 'function') onFlashcardAction('known', fc);
    });

    fcControls.append(reviewBtn, knownBtn);
    fcItem.append(flipBtn, fcControls);
    fcList.appendChild(fcItem);
  });

  fcSection.appendChild(fcList);

  // 6) Source link footer
  const foot = document.createElement('div');
  foot.className = 'study-footer';
  const validSourceUrl = safeUrl(item.source_url);
  if (validSourceUrl) {
    const srcLink = document.createElement('a');
    srcLink.className = 'study-source-link';
    srcLink.href = validSourceUrl;
    srcLink.target = '_blank';
    srcLink.rel = 'noopener noreferrer';
    srcLink.textContent = `Fuente verificada: ${item.source_name} ↗`;
    srcLink.addEventListener('click', (e) => e.stopPropagation());
    foot.appendChild(srcLink);
  }

  const politicsContrastBlock =
    item.category === 'politica' && item.politics
      ? buildPoliticsContrastBlock(item.politics)
      : null;

  if (item._outsideFilterMeta) {
    const noticeBanner = document.createElement('div');
    noticeBanner.className = 'outside-filter-banner outside-filter-banner--study';
    noticeBanner.setAttribute('role', 'status');
    noticeBanner.textContent = 'Fuera de tu filtro (campo al 0 %) — tu configuración no ha cambiado';
    scroller.appendChild(noticeBanner);
  }

  scroller.append(metaRow, datesRow, titleEl);
  if (politicsContrastBlock) scroller.appendChild(politicsContrastBlock);
  scroller.append(summaryBox, stepsSection, fcSection, foot);
  root.appendChild(scroller);

  return {
    root,
    scroller,
    scrollToStep(stepIndex) {
      const idx = Math.max(0, Number(stepIndex) || 0);
      const target = scroller.querySelector(`.study-step-card[data-step-index="${idx}"]`);
      if (target) {
        target.scrollIntoView({ behavior: 'auto', block: 'center' });
        target.classList.add('is-step-highlight');
        setTimeout(() => target.classList.remove('is-step-highlight'), 1400);
      } else {
        scroller.scrollTop = 0;
      }
    },
    getVisibleStepIndex() {
      const cards = Array.from(scroller.querySelectorAll('.study-step-card'));
      if (!cards.length) return 0;
      const scrollMid = scroller.scrollTop + scroller.clientHeight * 0.4;
      let bestIdx = 0;
      let bestDist = Infinity;
      cards.forEach((el, idx) => {
        const dist = Math.abs(el.offsetTop - scrollMid);
        if (dist < bestDist) {
          bestDist = dist;
          bestIdx = idx;
        }
      });
      return bestIdx;
    }
  };
}
