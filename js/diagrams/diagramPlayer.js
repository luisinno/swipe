/* ==========================================================================
   Swipe v7 — Animated 2D Diagram Video Player (`diagramPlayer.js`)
   - Orchestrates `DiagramEngine` (SVG 2D) + `StoryAudioEngine` (real MP3 via
     `/api/audio/:articleId/:sceneId?v=4`, ZERO `speechSynthesis`!)
   - Word-by-word coral subtitles, single thin progress line, keyword-synced
     element pulse, soft SFX & gentle auto-ducked background music bed
   - Supports preloading next scene AND next feed article seamlessly
   ========================================================================== */

import { DiagramEngine } from './diagramEngine.js';
import { StoryAudioEngine } from '../story/audioEngine.js';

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
  constructor({ onAudioStateChange, onSceneChange } = {}) {
    this.engine = new DiagramEngine();
    this.audio = new StoryAudioEngine({
      onStateChange: (status) => {
        this._updateAudioHintUI(status);
        if (typeof onAudioStateChange === 'function') onAudioStateChange(status);
      }
    });
    this.onSceneChange = typeof onSceneChange === 'function' ? onSceneChange : () => {};

    this.activeCard = null;
    this.activeItem = null;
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
    this._tick = this._loop.bind(this);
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

  preloadNextArticle(nextItem) {
    const firstSceneId = nextItem?.explainer?.scenes?.[0]?.id;
    if (nextItem?.id && firstSceneId) {
      this.audio.preloadShot(nextItem.id, firstSceneId);
    }
  }

  mount(cardEl, item, { startSceneIndex = 0, nextItem = null, onTapBackground } = {}) {
    this.unmount();
    const explainer = item?.explainer;
    if (!cardEl || !explainer?.scenes?.length) return false;

    const stage = cardEl.querySelector('.diagram-2d-stage');
    if (!stage) return false;

    this.activeCard = cardEl;
    this.activeItem = item;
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
    this.isPaused = false;
    cardEl.classList.add('is-diagram-2d-active');
    this._updateAudioHintUI(this.audio.getStatus());
    this.audio.startBgBed();

    if (nextItem) {
      this.preloadNextArticle(nextItem);
    }

    const boundedStart = Math.max(0, Math.min(this.scenes.length - 1, Number(startSceneIndex) || 0));
    this.goToScene(boundedStart);
    this.rafId = requestAnimationFrame(this._tick);
    return true;
  }

  _updateAudioHintUI(status) {
    if (!this.activeCard) return;
    const pill = this.activeCard.querySelector('.acted-sound-pill');
    if (!pill) return;
    if (status.muted) {
      pill.hidden = false;
      pill.textContent = 'Sonido desactivado · Toca para activar';
      pill.classList.add('is-muted');
    } else if (!status.unlocked) {
      pill.hidden = false;
      pill.textContent = 'Toca para activar voz natural';
      pill.classList.remove('is-muted');
    } else {
      pill.hidden = true;
    }
  }

  goToScene(sceneIndex) {
    if (!this.isActive || !this.scenes.length) return;
    const bounded = Math.max(0, Math.min(this.scenes.length - 1, sceneIndex));
    this.currentSceneIndex = bounded;
    this.isPaused = false;
    this.keywordTriggered = false;

    this.activeCard?.classList.remove('is-paused');
    this.activeCard?.removeAttribute('data-paused');

    const scene = this.scenes[bounded];
    const nextScene = this.scenes[bounded + 1] || null;

    this.engine.setPaused(false);
    this.engine.renderScene(scene, bounded);
    this._renderSubtitle(scene);

    if (bounded > 0) {
      this.audio.playSfx('whoosh');
    }
    this.audio.setBgDucked(true);
    this.onSceneChange(bounded, scene);

    this.audio.playShot({
      articleId: this.activeItem?.id,
      shotId: scene.id,
      nextShotId: nextScene?.id || null,
      durationSec: scene.duration,
      onEnded: () => {
        if (!this.isActive || this.isPaused) return;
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
    const fill = this.activeCard.querySelector('.acted-progress-bar__fill');
    if (fill) {
      fill.style.width = `${Math.min(100, Math.max(0, fraction * 100)).toFixed(2)}%`;
    }
  }

  _loop() {
    if (!this.isActive) return;
    const prog = this.audio.getProgress();
    const baseFrac = this.sceneStartFractions[this.currentSceneIndex] || 0;
    const weightFrac = (this.sceneDurations[this.currentSceneIndex] || 3) / this.totalDurationSec;
    this._setProgress(baseFrac + prog * weightFrac);

    if (this.wordTimeline.length > 0 && this.wordSpans.length > 0) {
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
      this.audio.resume();
      this.audio.startBgBed();
    }
  }

  shouldIgnoreCardClick() {
    return this.isActive && this.engine.shouldIgnoreClick();
  }

  unmount() {
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    this.audio.stopBgBed();
    this.audio.stop();
    this.engine.unmount();

    if (this.activeCard) {
      this.activeCard.classList.remove('is-diagram-2d-active');
      const stage = this.activeCard.querySelector('.diagram-2d-stage');
      if (stage) {
        stage.hidden = true;
        stage.replaceChildren();
      }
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
