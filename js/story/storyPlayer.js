/* ==========================================================================
   Swipe 3D — Acted Story Player Controller (`storyPlayer.js`)
   - Orchestrates `StoryEngine` (WebGL) + `StoryAudioEngine` (real MP3 via
     `/api/audio/:articleId/:shotId`, ZERO `speechSynthesis` in acted 3D!)
   - Renders word-by-word coral subtitles (NO box behind!) synced to audio
     progress + single continuous 3px bottom progress line
   - Seamless zero-blank fallback to AI interactive illustration on WebGL fail
   ========================================================================== */

import { StoryEngine, isWebGLAvailable } from './storyEngine.js';
import { StoryAudioEngine } from './audioEngine.js';

function normalizeWordForMatch(word) {
  return String(word || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]/g, '');
}

function buildWordTimeline(dialogue) {
  const words = String(dialogue || '')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (words.length === 0) return [];

  const weights = words.map((w) => {
    const cleanLen = w.replace(/[^a-záéíóúüñ0-9]/gi, '').length;
    let weight = Math.max(2.2, cleanLen * 0.72 + 1.4);
    if (/[.,;:?!…]$/.test(w)) weight += 2.2;
    return weight;
  });

  const total = weights.reduce((a, b) => a + b, 0) || 1;
  let acc = 0;
  return words.map((text, idx) => {
    const start = acc / total;
    acc += weights[idx];
    const end = acc / total;
    return { text, start, end };
  });
}

export class StoryPlayer {
  constructor({ onAudioStateChange } = {}) {
    this.engine = new StoryEngine();
    this.audio = new StoryAudioEngine({
      onStateChange: (status) => {
        this._updateAudioHintUI(status);
        if (typeof onAudioStateChange === 'function') {
          onAudioStateChange(status);
        }
      }
    });

    this.activeCard = null;
    this.activeItem = null;
    this.isActive = false;
    this.isActedMode = false;
    this.didFallback = false;
    this.isPaused = false;

    this.shots = [];
    this.shotStartFractions = [];
    this.shotDurations = [];
    this.totalDurationSec = 1;
    this.currentShotIndex = 0;
    this.wordTimeline = [];
    this.wordSpans = [];
    this.lastActiveWordIdx = -1;
    this.keywordTriggered = false;
    this.onShotFinishedAll = null;
  }

  static isSupported() {
    return isWebGLAvailable();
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

  mount(cardEl, item, { onFallback, onTapBackground, onComplete } = {}) {
    this.unmount();

    const story = item?.story;
    if (!cardEl || !story) return false;

    const stage = cardEl.querySelector('.story-3d-stage');
    if (!stage) return false;

    this.activeCard = cardEl;
    this.activeItem = item;
    this.isActedMode = story.version === 2 && story.format === 'acted-3d';
    this.didFallback = false;
    this.isPaused = false;
    this.onShotFinishedAll = typeof onComplete === 'function' ? onComplete : null;

    if (this.isActedMode) {
      this.shots = story.shots || [];
      this.shotDurations = this.shots.map((s) => Math.max(2, Number(s.duration) || 5));
      this.totalDurationSec = this.shotDurations.reduce((a, b) => a + b, 0) || 1;
      let acc = 0;
      this.shotStartFractions = this.shotDurations.map((d) => {
        const frac = acc / this.totalDurationSec;
        acc += d;
        return frac;
      });
    } else {
      this.shots = [];
    }

    cardEl.classList.remove('is-story-fallback');
    stage.hidden = false;

    const ok = this.engine.mount(stage, story, {
      onFirstFrame: () => {
        if (this.activeCard === cardEl && !this.didFallback) {
          this.isActive = true;
          cardEl.classList.add('is-story-3d-active');
          if (this.isActedMode) {
            cardEl.classList.add('is-acted-3d');
          }
        }
      },
      onFallback: (reason) => {
        this.didFallback = true;
        this.isActive = false;
        this.audio.stop();
        cardEl.classList.remove('is-story-3d-active', 'is-acted-3d');
        cardEl.classList.add('is-story-fallback');
        stage.hidden = true;
        stage.replaceChildren();
        if (typeof onFallback === 'function') {
          onFallback(reason);
        }
      },
      onTapBackground: (event) => {
        if (typeof onTapBackground === 'function') {
          onTapBackground(event);
        }
      },
      onSwipeShot: (dir) => {
        if (!this.isActedMode || !this.isActive) return;
        if (dir === 'next') this.nextShot();
        else this.prevShot();
      },
      getAmplitude: (elapsedSec) => this.audio.getAmplitude(elapsedSec),
      onFrame: () => {
        if (this.isActedMode && this.isActive) {
          this._syncSubtitleAndProgress();
        }
      }
    });

    if (!ok) {
      this.isActive = false;
      return false;
    }

    this.isActive = true;
    cardEl.classList.add('is-story-3d-active');
    if (this.isActedMode) {
      cardEl.classList.add('is-acted-3d');
      this._updateAudioHintUI(this.audio.getStatus());
      this.audio.startBgBed();
      this.goToShot(0);
    }
    return true;
  }

  _updateAudioHintUI(status) {
    if (!this.activeCard || !this.isActedMode) return;
    const soundPill = this.activeCard.querySelector('.acted-sound-pill');
    if (!soundPill) return;
    if (status.muted) {
      soundPill.hidden = false;
      soundPill.textContent = 'Sonido desactivado · Toca para activar';
      soundPill.classList.add('is-muted');
    } else if (!status.unlocked) {
      soundPill.hidden = false;
      soundPill.textContent = 'Toca para activar voz natural';
      soundPill.classList.remove('is-muted');
    } else {
      soundPill.hidden = true;
    }
  }

  goToShot(shotIndex) {
    if (!this.isActedMode || !this.isActive || !this.shots.length) return;
    const bounded = Math.max(0, Math.min(this.shots.length - 1, shotIndex));
    this.currentShotIndex = bounded;
    this.isPaused = false;
    this.activeCard?.classList.remove('is-paused');
    this.activeCard?.removeAttribute('data-paused');

    const shot = this.shots[bounded];
    const nextShot = this.shots[bounded + 1] || null;
    this.keywordTriggered = false;

    this.engine.setPaused(false);
    this.engine.setShot(shot, bounded);
    this._renderActedShotUI(shot);

    if (bounded > 0) {
      this.audio.playSfx('whoosh');
    }
    if (shot.comic_fx?.text) {
      setTimeout(() => {
        if (this.isActive && !this.isPaused && this.currentShotIndex === bounded) {
          this.audio.playSfx(shot.sfx === 'boing' ? 'boing' : 'pop');
        }
      }, 140);
    }
    this.audio.setBgDucked(true);

    this.audio.playShot({
      articleId: this.activeItem?.id,
      shotId: shot.id,
      nextShotId: nextShot?.id || null,
      durationSec: shot.duration,
      onEnded: () => {
        if (!this.isActive || this.isPaused) return;
        if (this.currentShotIndex < this.shots.length - 1) {
          this.goToShot(this.currentShotIndex + 1);
        } else {
          // Loop gracefully or notify completion so story stays alive
          this._setContinuousProgress(1);
          if (typeof this.onShotFinishedAll === 'function') {
            this.onShotFinishedAll();
          }
          this.goToShot(0);
        }
      }
    });
  }

  nextShot() {
    if (!this.isActedMode || !this.shots.length) return;
    if (this.currentShotIndex < this.shots.length - 1) {
      this.goToShot(this.currentShotIndex + 1);
    } else {
      this.goToShot(0);
    }
  }

  prevShot() {
    if (!this.isActedMode || !this.shots.length) return;
    if (this.currentShotIndex > 0) {
      this.goToShot(this.currentShotIndex - 1);
    } else {
      this.goToShot(0);
    }
  }

  _renderActedShotUI(shot) {
    if (!this.activeCard || !shot) return;
    const speakers = this.activeItem?.story?.speakers || {};
    const spMeta = speakers[shot.speaker] || {
      name: shot.speaker === 'naro' ? 'Naro' : 'Cora',
      color: shot.speaker === 'naro' ? '#F58529' : '#EF5A6F'
    };

    // Speaker discreet pill
    const spDot = this.activeCard.querySelector('.acted-speaker-pill__dot');
    const spName = this.activeCard.querySelector('.acted-speaker-pill__name');
    if (spDot) spDot.style.background = spMeta.color;
    if (spName) spName.textContent = spMeta.name;

    // Word-by-word coral subtitle (NO text box behind!)
    const subEl = this.activeCard.querySelector('.acted-subtitle-line');
    this.wordTimeline = buildWordTimeline(shot.dialogue);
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

    this._syncSubtitleAndProgress();
  }

  _setContinuousProgress(fraction) {
    if (!this.activeCard) return;
    const fill = this.activeCard.querySelector('.acted-progress-bar__fill');
    if (fill) {
      const pct = Math.min(100, Math.max(0, fraction * 100));
      fill.style.width = `${pct.toFixed(2)}%`;
    }
  }

  _syncSubtitleAndProgress() {
    if (!this.isActedMode || !this.shots.length) return;
    const shotProg = this.audio.getProgress();

    // Update continuous single bottom progress line (`0..100%`)
    const baseFrac = this.shotStartFractions[this.currentShotIndex] || 0;
    const weightFrac = (this.shotDurations[this.currentShotIndex] || 5) / this.totalDurationSec;
    this._setContinuousProgress(baseFrac + shotProg * weightFrac);

    // Highlight active word in coral (`#EF5A6F`)
    if (this.wordTimeline.length === 0 || this.wordSpans.length === 0) return;
    let activeIdx = this.wordTimeline.length - 1;
    for (let i = 0; i < this.wordTimeline.length; i += 1) {
      if (shotProg <= this.wordTimeline[i].end) {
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

      // Exact word-locked reaction on the 3D prop & speaker!
      const shot = this.shots[this.currentShotIndex];
      if (shot && !this.keywordTriggered && shot.trigger_word) {
        const spokenClean = normalizeWordForMatch(this.wordTimeline[activeIdx]?.text);
        const targetClean = normalizeWordForMatch(shot.trigger_word);
        if (
          targetClean &&
          spokenClean &&
          (spokenClean.includes(targetClean) || targetClean.includes(spokenClean))
        ) {
          this.keywordTriggered = true;
          this.engine.triggerKeywordCue(shot.prop?.focus_id || null, shot.speaker);
          this.audio.playSfx(shot.sfx || 'ding');
        }
      }
    }

    // Fallback keyword cue if shot has trigger_word and crossed 58% without exact token match
    const curShot = this.shots[this.currentShotIndex];
    if (curShot && !this.keywordTriggered && curShot.trigger_word && shotProg >= 0.58) {
      this.keywordTriggered = true;
      this.engine.triggerKeywordCue(curShot.prop?.focus_id || null, curShot.speaker);
      if (curShot.sfx) this.audio.playSfx(curShot.sfx);
    }
  }

  // V1 beat sync
  setBeat(beat, beatIndex) {
    if (!this.isActive || this.isActedMode || !beat) return;
    this.engine.setBeat(beat, beatIndex);
  }

  setPaused(paused) {
    if (!this.isActive) return;
    this.isPaused = Boolean(paused);
    this.engine.setPaused(this.isPaused);
    if (this.isActedMode) {
      if (this.isPaused) {
        this.audio.pause();
        this.audio.stopBgBed();
      } else {
        this.audio.resume();
        this.audio.startBgBed();
      }
    }
  }

  shouldIgnoreCardClick() {
    return this.isActive && this.engine.shouldIgnoreClick();
  }

  unmount() {
    this.audio.stopBgBed();
    this.audio.stop();
    this.engine.unmount();
    if (this.activeCard) {
      this.activeCard.classList.remove('is-story-3d-active', 'is-acted-3d');
      const stage = this.activeCard.querySelector('.story-3d-stage');
      if (stage) {
        stage.hidden = true;
        stage.replaceChildren();
      }
    }
    this.activeCard = null;
    this.activeItem = null;
    this.isActive = false;
    this.isActedMode = false;
    this.isPaused = false;
    this.shots = [];
    this.wordTimeline = [];
    this.wordSpans = [];
    this.lastActiveWordIdx = -1;
  }
}
