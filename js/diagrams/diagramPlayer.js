/* ==========================================================================
   Swipe v7 — Animated 2D Diagram Video Player (`diagramPlayer.js`)
   - Orchestrates `DiagramEngine` (SVG 2D) + `StoryAudioEngine` (real MP3 via
     `/api/audio/:articleId/:sceneId?v=4`, ZERO `speechSynthesis`!)
   - Word-by-word coral subtitles, single thin progress line, keyword-synced
     element pulse, soft SFX & gentle auto-ducked background music bed
   - Supports preloading next scene AND next feed article seamlessly
   ========================================================================== */

import { DiagramEngine } from './diagramEngine.js?v=8.0';
import { StoryAudioEngine } from '../story/audioEngine.js?v=8.0';

function normalizeWord(word) {
  return String(word || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]/g, '');
}

function buildWordTimeline(text) {
  const words = String(text || '')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (words.length === 0) return [];

  const weights = words.map((w) => {
    const cleanLen = w.replace(/[^a-záéíóúüñ0-9]/gi, '').length;
    let weight = Math.max(2.1, cleanLen * 0.7 + 1.35);
    if (/[.,;:?!…]$/.test(w)) weight += 2.0;
    return weight;
  });

  const total = weights.reduce((a, b) => a + b, 0) || 1;
  let acc = 0;
  return words.map((word, idx) => {
    const start = acc / total;
    acc += weights[idx];
    const end = acc / total;
    return { text: word, start, end };
  });
}

export class DiagramVideoPlayer {
  constructor({ onAudioStateChange, onSceneChange, onLifecyclePause } = {}) {
    this.engine = new DiagramEngine();
    this.onPausedByLifecycle = typeof onLifecyclePause === 'function' ? onLifecyclePause : () => {};
    this.audio = new StoryAudioEngine({
      onStateChange: (status) => {
        this._updateAudioHintUI(status);
        if (typeof onAudioStateChange === 'function') onAudioStateChange(status);
      },
      onLifecyclePause: () => {
        if (!this.isActive) return;
        this.isPaused = true;
        this.engine.setPaused(true);
        if (this.rafId !== null) {
          cancelAnimationFrame(this.rafId);
          this.rafId = null;
        }
        if (this.activeCard) {
          this.activeCard.classList.add('is-paused');
          this.activeCard.setAttribute('data-paused', 'true');
          const lbl = this.activeCard.querySelector('.card-play-overlay__label');
          if (lbl) lbl.textContent = 'Reanudar';
        }
        this.onPausedByLifecycle();
      }
    });
    this.onSceneChange = typeof onSceneChange === 'function' ? onSceneChange : () => {};

    this.activeCard = null;
    this.activeItem = null;
    this.activeVoiceName = '';
    this.scenes = [];
    this.sceneDurations = [];
    this.sceneStartFractions = [];
    this.totalDurationSec = 1;
    this.currentSceneIndex = 0;
    this.isActive = false;
    this.isPaused = false;

    this.wordTimeline = [];
    this.wordSpans = [];
    this.lastActiveWordIdx = -1;
    this.keywordTriggered = false;
    this.rafId = null;
    this.isScrubbing = false;
    this._scrubBarEl = null;
    this._scrubHandlers = null;
    this._tick = this._loop.bind(this);
  }

  retryAudio() {
    this.audio.retryCurrentAudio();
  }

  getAudioStatus() {
    return this.audio.getStatus();
  }

  toggleAudioMuted() {
    return this.audio.toggleMuted();
  }

  unlockAudio() {
    this.audio.unlock();
  }

  getCurrentSceneIndex() {
    return this.currentSceneIndex;
  }

  preloadNextArticle(nextItem, voiceOverride = '') {
    const scenes = nextItem?.explainer?.scenes;
    if (!nextItem?.id || !Array.isArray(scenes) || !scenes.length) return;
    const v = voiceOverride || nextItem.voice_name || '';
    if (scenes[0]?.id) this.audio.preloadShot(nextItem.id, scenes[0].id, v);
    if (scenes[1]?.id) this.audio.preloadShot(nextItem.id, scenes[1].id, v);
  }

  startFromUserTap() {
    if (!this.isActive) return;
    this.audio.confirmUserStart();
    this.isPaused = false;
    if (this.activeCard) {
      this.activeCard.classList.remove('is-paused', 'is-awaiting-play');
      this.activeCard.removeAttribute('data-paused');
    }
    this.engine.setPaused(false);
    this.audio.startBgBed();
    const curScene = this.scenes[this.currentSceneIndex];
    if (curScene) {
      this.audio.resume();
    }
    if (this.isActive && this.rafId === null) {
      this.rafId = requestAnimationFrame(this._tick);
    }
    this._updateAudioHintUI(this.audio.getStatus());
  }

  mount(cardEl, item, { startSceneIndex = 0, nextItem = null, voiceOverride = '', onTapBackground } = {}) {
    this.unmount();
    const explainer = item?.explainer;
    if (!cardEl || !explainer?.scenes?.length) return false;

    const stage = cardEl.querySelector('.diagram-2d-stage');
    if (!stage) return false;

    this.activeCard = cardEl;
    this.activeItem = item;
    this.activeVoiceName = voiceOverride || item.voice_name || '';
    this.scenes = explainer.scenes;
    this.sceneDurations = this.scenes.map((s) => Math.max(2.0, Number(s.duration) || 3.2));
    this.totalDurationSec = this.sceneDurations.reduce((a, b) => a + b, 0) || 1;

    let acc = 0;
    this.sceneStartFractions = this.sceneDurations.map((d) => {
      const f = acc / this.totalDurationSec;
      acc += d;
      return f;
    });

    stage.hidden = false;
    const ok = this.engine.mount(stage, explainer, {
      onTapBackground: (ev) => {
        if (typeof onTapBackground === 'function') onTapBackground(ev);
      },
      onSwipeScene: (dir) => {
        if (!this.isActive) return;
        if (dir === 'next') this.nextScene();
        else this.prevScene();
      }
    });

    if (!ok) return false;

    this.isActive = true;
    const awaitingTap = !this.audio.hasUserStarted;
    this.isPaused = awaitingTap;
    cardEl.classList.add('is-diagram-2d-active');
    cardEl.classList.toggle('is-awaiting-play', awaitingTap);
    cardEl.classList.toggle('is-paused', awaitingTap);
    if (awaitingTap) {
      cardEl.setAttribute('data-paused', 'true');
      const lbl = cardEl.querySelector('.card-play-overlay__label');
      if (lbl) lbl.textContent = 'Tocar para reproducir';
    }
    this._bindScrubBar(cardEl);
    this._updateAudioHintUI(this.audio.getStatus());
    if (!awaitingTap) {
      this.audio.startBgBed();
    }

    if (nextItem) {
      this.preloadNextArticle(nextItem, voiceOverride);
    }
    // Preload ALL scenes of the active article so mid-video cuts are instant
    this.scenes.slice(1).forEach((sc) => {
      if (sc?.id) this.audio.preloadShot(item.id, sc.id, this.activeVoiceName);
    });

    const boundedStart = Math.max(0, Math.min(this.scenes.length - 1, Number(startSceneIndex) || 0));
    this.goToScene(boundedStart, { skipSfx: awaitingTap, respectColdStart: true });
    this.rafId = requestAnimationFrame(this._tick);
    return true;
  }

  _updateAudioHintUI(status) {
    if (!this.activeCard) return;
    const pill = this.activeCard.querySelector('.acted-sound-pill');
    if (!pill) return;
    pill.classList.remove('is-muted', 'is-error');
    if (status.muted) {
      pill.hidden = false;
      pill.textContent = 'Sonido desactivado · Toca para activar';
      pill.classList.add('is-muted');
    } else if (status.audioError) {
      pill.hidden = false;
      pill.textContent = status.retrying
        ? 'Audio temporalmente no disponible · Reintentando…'
        : 'Audio no disponible · Toca para reintentar';
      pill.classList.add('is-error');
    } else if (!status.hasUserStarted) {
      // Cold-start Play overlay is already displayed cleanly — no duplicate pill
      pill.hidden = true;
    } else if (!status.unlocked) {
      pill.hidden = false;
      pill.textContent = 'Toca para activar voz natural';
    } else {
      pill.hidden = true;
    }
  }

  _unbindScrubBar() {
    if (this._scrubBarEl && this._scrubHandlers) {
      const el = this._scrubBarEl;
      el.removeEventListener('pointerdown', this._scrubHandlers.down);
      el.removeEventListener('pointermove', this._scrubHandlers.move);
      el.removeEventListener('pointerup', this._scrubHandlers.up);
      el.removeEventListener('pointercancel', this._scrubHandlers.up);
      el.removeEventListener('click', this._scrubHandlers.click);
      el.classList.remove('is-scrubbing');
    }
    this._scrubBarEl = null;
    this._scrubHandlers = null;
    this.isScrubbing = false;
  }

  _mapFractionToScene(totalFrac) {
    const f = Math.min(0.999, Math.max(0, Number(totalFrac) || 0));
    let targetIdx = 0;
    for (let i = 0; i < this.sceneStartFractions.length; i += 1) {
      if (f >= this.sceneStartFractions[i]) targetIdx = i;
    }
    const start = this.sceneStartFractions[targetIdx] || 0;
    const weight = (this.sceneDurations[targetIdx] || 3) / Math.max(0.1, this.totalDurationSec);
    const localFrac = Math.min(0.98, Math.max(0, (f - start) / Math.max(0.001, weight)));
    return { sceneIndex: targetIdx, localFrac };
  }

  _bindScrubBar(cardEl) {
    this._unbindScrubBar();
    const bar = cardEl.querySelector('.acted-progress-bar');
    if (!bar) return;

    const getFracFromEvent = (ev) => {
      const rect = bar.getBoundingClientRect();
      if (!rect.width) return 0;
      return Math.min(1, Math.max(0, (ev.clientX - rect.left) / rect.width));
    };

    const previewAtFrac = (frac) => {
      this._setProgress(frac);
      const { sceneIndex, localFrac } = this._mapFractionToScene(frac);
      if (sceneIndex !== this.currentSceneIndex && this.scenes[sceneIndex]) {
        this.currentSceneIndex = sceneIndex;
        const scene = this.scenes[sceneIndex];
        this.engine.renderScene(scene, sceneIndex);
        this._renderSubtitle(scene);
        this.engine.prepareVoiceTimeline(this.wordTimeline, scene);
        this.onSceneChange(sceneIndex, scene);
      }
      this.engine.syncToProgress(localFrac);
      this._highlightWordAtProgress(localFrac);
    };

    const down = (ev) => {
      if (!this.isActive) return;
      ev.stopPropagation();
      ev.preventDefault();
      this.isScrubbing = true;
      bar.classList.add('is-scrubbing');
      if (bar.setPointerCapture) {
        try { bar.setPointerCapture(ev.pointerId); } catch {}
      }
      this.audio.pause();
      previewAtFrac(getFracFromEvent(ev));
    };

    const move = (ev) => {
      if (!this.isScrubbing) return;
      ev.stopPropagation();
      ev.preventDefault();
      previewAtFrac(getFracFromEvent(ev));
    };

    const up = (ev) => {
      if (!this.isScrubbing) return;
      ev.stopPropagation();
      ev.preventDefault();
      this.isScrubbing = false;
      bar.classList.remove('is-scrubbing');
      if (bar.releasePointerCapture) {
        try { bar.releasePointerCapture(ev.pointerId); } catch {}
      }
      const frac = getFracFromEvent(ev);
      const { sceneIndex, localFrac } = this._mapFractionToScene(frac);
      this.goToScene(sceneIndex, { startFrac: localFrac, skipSfx: true });
    };

    const click = (ev) => {
      ev.stopPropagation();
    };

    bar.addEventListener('pointerdown', down);
    bar.addEventListener('pointermove', move);
    bar.addEventListener('pointerup', up);
    bar.addEventListener('pointercancel', up);
    bar.addEventListener('click', click);
    this._scrubBarEl = bar;
    this._scrubHandlers = { down, move, up, click };
  }

  _highlightWordAtProgress(prog) {
    if (!this.wordTimeline.length || !this.wordSpans.length) return -1;
    let activeIdx = this.wordTimeline.length - 1;
    for (let i = 0; i < this.wordTimeline.length; i += 1) {
      if (prog <= this.wordTimeline[i].end) {
        activeIdx = i;
        break;
      }
    }
    if (activeIdx !== this.lastActiveWordIdx) {
      this.lastActiveWordIdx = activeIdx;
      this.wordSpans.forEach((span, idx) => {
        span.classList.toggle('is-active-word', idx === activeIdx);
        span.classList.toggle('is-spoken-word', idx < activeIdx);
      });
    }
    return activeIdx;
  }

  goToScene(sceneIndex, { startFrac = 0, skipSfx = false, respectColdStart = false } = {}) {
    if (!this.isActive || !this.scenes.length) return;
    const bounded = Math.max(0, Math.min(this.scenes.length - 1, sceneIndex));
    this.currentSceneIndex = bounded;
    const stayPaused = respectColdStart && !this.audio.hasUserStarted;
    if (!stayPaused && !this.audio.hasUserStarted) {
      this.audio.confirmUserStart();
    }
    this.isPaused = stayPaused;
    this.keywordTriggered = false;

    if (!stayPaused) {
      this.activeCard?.classList.remove('is-paused', 'is-awaiting-play');
      this.activeCard?.removeAttribute('data-paused');
    }

    const scene = this.scenes[bounded];
    const nextScene = this.scenes[bounded + 1] || null;

    this.engine.setPaused(stayPaused);
    this.engine.renderScene(scene, bounded);
    this._renderSubtitle(scene);
    this.engine.prepareVoiceTimeline(this.wordTimeline, scene);
    // On cold-start pause, reveal frame 0 content cleanly so the stage is immediately informative!
    this.engine.syncToProgress(stayPaused ? 0.55 : Math.max(0.08, startFrac));

    if (!stayPaused && bounded > 0 && !skipSfx) {
      this.audio.playSfx('whoosh');
    }
    this.audio.setBgDucked(true);
    this.onSceneChange(bounded, scene);

    this.audio.playShot({
      articleId: this.activeItem?.id,
      shotId: scene.id,
      nextShotId: nextScene?.id || null,
      durationSec: scene.duration,
      startFrac,
      voiceName: this.activeVoiceName,
      onEnded: () => {
        if (!this.isActive || this.isPaused || this.isScrubbing) return;
        if (this.currentSceneIndex < this.scenes.length - 1) {
          this.goToScene(this.currentSceneIndex + 1);
        } else {
          this._setProgress(1);
          this.goToScene(0);
        }
      }
    });
  }

  nextScene() {
    if (!this.scenes.length) return;
    this.goToScene(this.currentSceneIndex < this.scenes.length - 1 ? this.currentSceneIndex + 1 : 0);
  }

  prevScene() {
    if (!this.scenes.length) return;
    this.goToScene(this.currentSceneIndex > 0 ? this.currentSceneIndex - 1 : 0);
  }

  _renderSubtitle(scene) {
    if (!this.activeCard || !scene) return;
    const subEl = this.activeCard.querySelector('.acted-subtitle-line');
    this.wordTimeline = buildWordTimeline(scene.subtitle || scene.voice_text);
    this.wordSpans = [];
    this.lastActiveWordIdx = -1;

    if (subEl) {
      subEl.replaceChildren();
      const frag = document.createDocumentFragment();
      this.wordTimeline.forEach((entry, idx) => {
        if (idx > 0) frag.appendChild(document.createTextNode(' '));
        const span = document.createElement('span');
        span.className = 'acted-word';
        span.textContent = entry.text;
        this.wordSpans.push(span);
        frag.appendChild(span);
      });
      subEl.appendChild(frag);
    }
  }

  _setProgress(fraction) {
    if (!this.activeCard) return;
    const pct = `${Math.min(100, Math.max(0, fraction * 100)).toFixed(2)}%`;
    const fill = this.activeCard.querySelector('.acted-progress-bar__fill');
    if (fill) {
      fill.style.width = pct;
    }
    const thumb = this.activeCard.querySelector('.acted-progress-bar__thumb');
    if (thumb) {
      thumb.style.left = pct;
    }
  }

  _loop() {
    if (!this.isActive) return;
    if (this.isScrubbing) {
      this.rafId = requestAnimationFrame(this._tick);
      return;
    }
    const prog = this.audio.getProgress();
    const baseFrac = this.sceneStartFractions[this.currentSceneIndex] || 0;
    const weightFrac = (this.sceneDurations[this.currentSceneIndex] || 3) / this.totalDurationSec;
    this._setProgress(baseFrac + prog * weightFrac);
    this.engine.syncToProgress(prog);

    if (this.wordTimeline.length > 0 && this.wordSpans.length > 0) {
      const prevIdx = this.lastActiveWordIdx;
      const activeIdx = this._highlightWordAtProgress(prog);
      if (activeIdx !== prevIdx && activeIdx >= 0) {
        const scene = this.scenes[this.currentSceneIndex];
        if (scene && !this.keywordTriggered && scene.trigger_word) {
          const spoken = normalizeWord(this.wordTimeline[activeIdx]?.text);
          const target = normalizeWord(scene.trigger_word);
          if (target && spoken && (spoken.includes(target) || target.includes(spoken))) {
            this.keywordTriggered = true;
            this.engine.triggerKeywordPulse(scene.focus_id);
            this.audio.playSfx(scene.role === 'closing' ? 'ding' : 'pop');
          }
        }
      }

      const curScene = this.scenes[this.currentSceneIndex];
      if (curScene && !this.keywordTriggered && prog >= 0.56) {
        this.keywordTriggered = true;
        this.engine.triggerKeywordPulse(curScene.focus_id);
      }
    }

    this.rafId = requestAnimationFrame(this._tick);
  }

  setPaused(paused) {
    if (!this.isActive) return;
    this.isPaused = Boolean(paused);
    this.engine.setPaused(this.isPaused);
    if (this.isPaused) {
      this.audio.pause();
      this.audio.stopBgBed();
    } else {
      if (!this.audio.hasUserStarted) {
        this.startFromUserTap();
        return;
      }
      this.audio.resume();
      this.audio.startBgBed();
      if (this.isActive && this.rafId === null) {
        this.rafId = requestAnimationFrame(this._tick);
      }
    }
  }

  shouldIgnoreCardClick() {
    return this.isActive && this.engine.shouldIgnoreClick();
  }

  unmount() {
    this._unbindScrubBar();
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    this.audio.stopBgBed();
    this.audio.stop();
    this.engine.unmount();

    if (this.activeCard) {
      this.activeCard.classList.remove('is-diagram-2d-active', 'is-awaiting-play');
    }

    this.activeCard = null;
    this.activeItem = null;
    this.scenes = [];
    this.wordTimeline = [];
    this.wordSpans = [];
    this.lastActiveWordIdx = -1;
    this.isActive = false;
    this.isPaused = false;
  }
}
