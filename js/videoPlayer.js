/* ==========================================================================
   Swipe v7 — Animated 2D Diagram Video Card Player
   - Primary Video Mode: 2D Animated Editorial Diagrams (`explainer.scenes`)
     + Natural MP3 Voiceover via `/api/audio/*` (ZERO `speechSynthesis`!)
   - Fallback Mode: Interactive AI illustration + summary beats when an article
     has not yet generated its `explainer` (NEVER loads 3D characters).
   ========================================================================== */

import { clamp, prefersReducedMotion, stripTakeawayPrefix } from './utils.js?v=8.5';
import { DiagramVideoPlayer } from './diagrams/diagramPlayer.js?v=8.5';

function computeStepDurationMs(text, isTakeaway = false) {
  const words = String(text || '')
    .trim()
    .split(/\s+/)
    .filter(Boolean).length;
  if (isTakeaway) {
    return Math.round(clamp(words * 340 + 2200, 4800, 8600));
  }
  return Math.round(clamp(words * 320 + 1700, 3800, 7800));
}

const ROLE_LABELS = {
  hook: 'Inicio',
  what: 'Qué pasó',
  why: 'Por qué importa',
  closing: 'Cierre'
};

export class CardVideoPlayer {
  constructor(voiceEngine, { onStateChange, onAudioStateChange, onSceneChange, onLifecyclePause } = {}) {
    this.voice = voiceEngine;
    this.onStateChange = onStateChange || (() => {});
    this.diagramPlayer = new DiagramVideoPlayer({
      onAudioStateChange: (status) => {
        if (typeof onAudioStateChange === 'function') onAudioStateChange(status);
      },
      onSceneChange: (idx, scene) => {
        if (typeof onSceneChange === 'function') onSceneChange(idx, scene);
      },
      onLifecyclePause: () => {
        this.isPaused = true;
        this.onStateChange({ paused: true, finished: false, itemId: this.activeItem?.id, diagram2d: true });
        if (typeof onLifecyclePause === 'function') onLifecyclePause();
      }
    });

    this.activeCard = null;
    this.activeItem = null;
    this.steps = [];
    this.currentStep = 0;
    this.isPaused = false;
    this.isFinished = false;
    this.isStoryMode = false;
    this.isActedMode = false;
    this.baseSpeed = 1;

    this._timerId = null;
    this._safetyTimerId = null;
    this._stepStartedAt = 0;
    this._remainingMs = 0;
    this._waitingForSpeech = false;
    this._timerDone = false;
    this._speakingFullScript = false;
  }

  _clearTimers() {
    if (this._timerId) {
      clearTimeout(this._timerId);
      this._timerId = null;
    }
    if (this._safetyTimerId) {
      clearTimeout(this._safetyTimerId);
      this._safetyTimerId = null;
    }
  }

  _buildSteps(item) {
    const beats = (item.summary_beats || []).map((text, index) => ({
      type: 'beat',
      index,
      text,
      speechText: index === 0 ? `${item.headline}. ${text}` : text,
      durationMs: computeStepDurationMs(text, false)
    }));

    const cleanTakeaway = stripTakeawayPrefix(item.takeaway || '');
    beats.push({
      type: 'takeaway',
      index: beats.length,
      text: cleanTakeaway || item.takeaway,
      speechText: `Quédate con esto: ${cleanTakeaway || item.takeaway}`,
      durationMs: computeStepDurationMs(cleanTakeaway || item.takeaway, true)
    });

    return beats;
  }

  _buildStoryStepsV1(story) {
    return (story.beats || []).map((beat, index) => ({
      type: 'story-beat',
      role: beat.role,
      index,
      text: beat.subtitle,
      speechText: beat.voice || beat.subtitle,
      durationMs: Math.round(clamp(beat.duration * 1000, 2500, 10000)),
      storyBeat: beat
    }));
  }

  _syncProgressBarSegments(cardEl, count, isStory) {
    const progressBar = cardEl?.querySelector('.card-progress');
    if (!progressBar) return;
    const existing = progressBar.querySelectorAll('.progress-segment');
    if (existing.length === count) return;

    progressBar.replaceChildren();
    for (let s = 0; s < count; s += 1) {
      const segBtn = document.createElement('button');
      segBtn.type = 'button';
      segBtn.className = 'progress-segment';
      segBtn.dataset.step = String(s);
      segBtn.setAttribute(
        'aria-label',
        isStory
          ? `Ir a la escena ${s + 1} de ${count}`
          : s === count - 1
            ? 'Ir a Quédate con esto'
            : `Ir al dato ${s + 1} de ${count - 1}`
      );
      const track = document.createElement('span');
      track.className = 'progress-segment__track';
      const fill = document.createElement('span');
      fill.className = 'progress-segment__fill';
      track.appendChild(fill);
      segBtn.appendChild(track);
      progressBar.appendChild(segBtn);
    }
  }

  isActedStoryActive() {
    return this.isActedMode && this.diagramPlayer.isActive;
  }

  getActedAudioStatus() {
    return this.diagramPlayer.getAudioStatus();
  }

  toggleActedAudio() {
    return this.diagramPlayer.toggleAudioMuted();
  }

  getCurrentSceneIndex() {
    if (this.isActedMode && this.diagramPlayer.isActive) {
      return this.diagramPlayer.getCurrentSceneIndex();
    }
    return this.currentStep || 0;
  }

  setBaseSpeed(speed) {
    this.baseSpeed = Math.min(5, Math.max(0.25, Number(speed) || 1));
    this.diagramPlayer.setBaseSpeed(this.baseSpeed);
  }

  setHoldSpeedActive(active) {
    this.diagramPlayer.setHoldSpeedActive(Boolean(active));
  }

  shouldIgnoreCardClick() {
    return this.isStoryMode && this.diagramPlayer.shouldIgnoreCardClick();
  }

  stop() {
    this._clearTimers();
    this._speakingFullScript = false;
    this.voice.stop();
    this.diagramPlayer.unmount();
    this.isStoryMode = false;
    this.isActedMode = false;
    this.diagramPlayer.setHoldSpeedActive(false);

    if (this.activeCard) {
      this.activeCard.classList.remove('is-active-card', 'is-paused');
      this.activeCard.removeAttribute('data-paused');
      const openHotspotCard = this.activeCard.querySelector('.media-hotspot-card');
      if (openHotspotCard) openHotspotCard.hidden = true;
      this.activeCard.querySelectorAll('.media-hotspot.is-active').forEach((pin) => {
        pin.classList.remove('is-active');
        pin.setAttribute('aria-expanded', 'false');
      });
    }
    this.activeCard = null;
    this.activeItem = null;
    this.steps = [];
    this.currentStep = 0;
    this.isPaused = false;
    this.isFinished = false;
    this.onStateChange({ paused: false, finished: false });
  }

  _switchToStandardFallback(cardEl, item) {
    if (this.activeCard !== cardEl || this.activeItem?.id !== item.id) return;
    this.isStoryMode = false;
    this.isActedMode = false;
    this.steps = this._buildSteps(item);
    this._syncProgressBarSegments(cardEl, this.steps.length, false);
    this.currentStep = 0;
    this.isFinished = false;
    this.isPaused = false;
    cardEl.classList.remove('is-paused', 'is-diagram-2d-active');
    cardEl.removeAttribute('data-paused');
    this._renderStep(0, { autoAdvance: true, speak: true, allowFullScript: true });
    this.onStateChange({ paused: false, finished: false, itemId: item.id, diagram2d: false });
  }

  playCard(cardEl, item, { startSceneIndex = 0, nextItem = null, voiceOverride = '', strictVoice = false } = {}) {
    if (!cardEl || !item) return;

    if (this.activeCard === cardEl && this.activeItem?.id === item.id) {
      return;
    }

    this.stop();
    this.activeCard = cardEl;
    this.activeItem = item;
    this.currentStep = 0;
    this.isPaused = false;
    this.isFinished = false;

    cardEl.classList.add('is-active-card');
    cardEl.classList.remove('is-paused');
    cardEl.removeAttribute('data-paused');

    // Primary Video Mode: 2D Animated Editorial Diagrams + Natural WAV/MP3 Voice (ZERO speechSynthesis!)
    if (item.explainer && Array.isArray(item.explainer.scenes) && item.explainer.scenes.length >= 3) {
      this.voice.stop();
      this.diagramPlayer.setBaseSpeed(this.baseSpeed || 1);
      const mounted2D = this.diagramPlayer.mount(cardEl, item, {
        startSceneIndex,
        nextItem,
        voiceOverride,
        strictVoice
      });
      if (mounted2D) {
        this.isStoryMode = true;
        this.isActedMode = true;
        this.steps = [];
        this.isPaused = this.diagramPlayer.isPaused;
        this.onStateChange({
          paused: this.isPaused,
          finished: false,
          itemId: item.id,
          diagram2d: true
        });
        return;
      }
    }

    // Visible fallback: AI illustration + summary beats (NEVER silently falls back to 3D)
    this.isStoryMode = false;
    this.isActedMode = false;
    this.steps = this._buildSteps(item);
    this._syncProgressBarSegments(cardEl, this.steps.length, false);
    this._renderStep(0, { autoAdvance: true, speak: true, allowFullScript: true });
    this.onStateChange({ paused: false, finished: false, itemId: item.id, diagram2d: false });
  }

  goToStep(stepIndex) {
    if (!this.activeCard) return;
    if (this.isActedMode) {
      this.isPaused = false;
      this.isFinished = false;
      this.activeCard.classList.remove('is-paused');
      this.activeCard.removeAttribute('data-paused');
      this.diagramPlayer.goToScene(stepIndex);
      this.onStateChange({ paused: false, finished: false, itemId: this.activeItem?.id, diagram2d: true });
      return;
    }

    if (!this.steps.length) return;
    const bounded = clamp(stepIndex, 0, this.steps.length - 1);
    this.isFinished = false;
    this.isPaused = false;
    this._speakingFullScript = false;
    this.activeCard.classList.remove('is-paused');
    this.activeCard.removeAttribute('data-paused');
    if (this.isStoryMode) {
      this.diagramPlayer.setPaused(false);
    }
    this._renderStep(bounded, {
      autoAdvance: true,
      speak: true,
      allowFullScript: !this.isStoryMode && bounded === 0
    });
    this.onStateChange({ paused: false, finished: false, itemId: this.activeItem?.id });
  }

  nextStep() {
    if (this.isActedMode) {
      this.isPaused = false;
      this.activeCard?.classList.remove('is-paused');
      this.activeCard?.removeAttribute('data-paused');
      this.diagramPlayer.nextScene();
      this.onStateChange({ paused: false, finished: false, itemId: this.activeItem?.id, diagram2d: true });
      return;
    }
    if (!this.steps.length) return;
    if (this.currentStep < this.steps.length - 1) {
      this.goToStep(this.currentStep + 1);
    } else {
      this.goToStep(0);
    }
  }

  prevStep() {
    if (this.isActedMode) {
      this.isPaused = false;
      this.activeCard?.classList.remove('is-paused');
      this.activeCard?.removeAttribute('data-paused');
      this.diagramPlayer.prevScene();
      this.onStateChange({ paused: false, finished: false, itemId: this.activeItem?.id, diagram2d: true });
      return;
    }
    if (!this.steps.length) return;
    if (this.currentStep > 0) {
      this.goToStep(this.currentStep - 1);
    } else {
      this.goToStep(0);
    }
  }

  pause() {
    if (!this.activeCard || this.isPaused) return;
    this.isPaused = true;
    this._clearTimers();
    this._speakingFullScript = false;

    if (!this.isActedMode) {
      this.voice.stop();
      const elapsed = Date.now() - this._stepStartedAt;
      this._remainingMs = Math.max(450, this._remainingMs - elapsed);
    }

    if (this.isStoryMode) {
      this.diagramPlayer.setPaused(true);
    }

    this.activeCard.classList.add('is-paused');
    this.activeCard.setAttribute('data-paused', 'true');
    this.onStateChange({ paused: true, finished: this.isFinished, itemId: this.activeItem?.id });
  }

  resume() {
    if (!this.activeCard) return;
    if (this.isActedMode) {
      if (!this.isPaused && this.diagramPlayer.audio.hasUserStarted) return;
      this.isPaused = false;
      this.activeCard.classList.remove('is-paused', 'is-awaiting-play');
      this.activeCard.removeAttribute('data-paused');
      if (!this.diagramPlayer.audio.hasUserStarted) {
        this.diagramPlayer.startFromUserTap();
      } else {
        this.diagramPlayer.setPaused(false);
      }
      this.onStateChange({ paused: false, finished: false, itemId: this.activeItem?.id, diagram2d: true });
      return;
    }

    if (!this.steps.length) return;
    if (this.isFinished) {
      this.goToStep(0);
      return;
    }
    if (!this.isPaused) return;

    this.isPaused = false;
    this.activeCard.classList.remove('is-paused');
    this.activeCard.removeAttribute('data-paused');

    if (this.isStoryMode) {
      this.diagramPlayer.setPaused(false);
    }

    const step = this.steps[this.currentStep];
    this._scheduleAdvance(step, this._remainingMs || step.durationMs, {
      speak: true,
      allowFullScript: !this.isStoryMode && this.currentStep === 0
    });
    this.onStateChange({ paused: false, finished: false, itemId: this.activeItem?.id });
  }

  togglePause() {
    if (!this.activeCard) return false;
    if (this.isFinished && !this.isActedMode) {
      this.goToStep(0);
      return false;
    }
    if (this.isPaused) {
      this.resume();
      return false;
    }
    this.pause();
    return true;
  }

  handleVoiceToggle(enabled) {
    if (!this.activeCard) return;
    if (this.isActedMode) {
      // 2D Diagram mode uses MP3 audio engine, never speechSynthesis
      this.voice.stop();
      return;
    }
    if (!this.steps.length) return;
    if (!enabled) {
      this._speakingFullScript = false;
      this.voice.stop();
      this._waitingForSpeech = false;
      if (this._timerDone && !this.isPaused && !this.isFinished) {
        this._advanceAfterStep();
      }
      return;
    }

    if (!this.isPaused) {
      const step = this.steps[this.currentStep];
      if (!step) return;
      if (this.isFinished) {
        this.goToStep(0);
        return;
      }
      this._speakCurrentStep(step, !this.isStoryMode && this.currentStep === 0);
    }
  }

  _renderStep(index, { autoAdvance = true, speak = true, allowFullScript = false } = {}) {
    if (!this.activeCard || !this.steps[index]) return;
    this._clearTimers();

    if (!this._speakingFullScript) {
      this.voice.stop();
    }

    this.currentStep = index;
    const step = this.steps[index];
    const total = this.steps.length;
    const reduced = prefersReducedMotion();

    const segments = this.activeCard.querySelectorAll('.progress-segment');
    segments.forEach((seg, idx) => {
      const fill = seg.querySelector('.progress-segment__fill');
      seg.classList.remove('is-complete', 'is-active');
      seg.setAttribute('aria-current', idx === index ? 'step' : 'false');

      if (fill) {
        fill.style.animation = 'none';
      }

      if (idx < index) {
        seg.classList.add('is-complete');
      } else if (idx === index) {
        seg.classList.add('is-active');
        seg.style.setProperty('--beat-duration', `${step.durationMs}ms`);
        if (fill) {
          void fill.offsetWidth;
          fill.style.animation = '';
        }
      }
    });

    const beatWrap = this.activeCard.querySelector('.card-beat-stage');
    const beatTextEl = this.activeCard.querySelector('.card-beat-text');
    const beatCounterEl = this.activeCard.querySelector('.card-beat-counter');
    const takeawayEl = this.activeCard.querySelector('.card-takeaway');
    const takeawayBodyEl = this.activeCard.querySelector('.card-takeaway__body');
    const replayBtn = this.activeCard.querySelector('.card-replay-btn');
    const storyReplayBtn = this.activeCard.querySelector('.card-story-replay-inline');

    if (beatCounterEl) {
      if (step.type === 'story-beat') {
        const roleTag = ROLE_LABELS[step.role] || 'Escena';
        beatCounterEl.textContent = `${roleTag} · ${index + 1}/${total}`;
      } else {
        beatCounterEl.textContent =
          step.type === 'takeaway' ? 'Clave final' : `Dato ${index + 1} de ${total - 1}`;
      }
    }

    if (step.type === 'beat' || step.type === 'story-beat') {
      if (beatWrap) beatWrap.hidden = false;
      if (takeawayEl) takeawayEl.hidden = true;
      if (replayBtn) replayBtn.hidden = true;
      if (storyReplayBtn) storyReplayBtn.hidden = !(step.type === 'story-beat');

      if (beatTextEl) {
        beatTextEl.textContent = step.text;
        beatTextEl.classList.remove('is-animating');
        if (!reduced) {
          void beatTextEl.offsetWidth;
          beatTextEl.classList.add('is-animating');
        }
      }
    } else {
      if (beatWrap) beatWrap.hidden = true;
      if (storyReplayBtn) storyReplayBtn.hidden = true;
      if (takeawayEl) {
        takeawayEl.hidden = false;
        takeawayEl.classList.remove('is-revealing');
        if (!reduced) {
          void takeawayEl.offsetWidth;
          takeawayEl.classList.add('is-revealing');
        }
      }
      if (takeawayBodyEl) {
        takeawayBodyEl.textContent = step.text;
      }
      if (replayBtn) replayBtn.hidden = true;
    }

    if (autoAdvance) {
      this._scheduleAdvance(step, step.durationMs, {
        speak: speak && !this._speakingFullScript,
        allowFullScript
      });
    }
  }

  _speakCurrentStep(step, allowFullScript = false) {
    if (this.isActedMode || !this.voice.isEnabled()) {
      this._waitingForSpeech = false;
      return;
    }

    const fluentScript = !this.isStoryMode ? this.activeItem?.voice_script : '';
    if (allowFullScript && fluentScript) {
      this._speakingFullScript = true;
      this._waitingForSpeech = false;
      const started = this.voice.speak(fluentScript, {
        onEnd: () => {
          this._speakingFullScript = false;
        },
        onError: () => {
          this._speakingFullScript = false;
        }
      });
      if (!started) this._speakingFullScript = false;
      return;
    }

    this._speakingFullScript = false;
    this._waitingForSpeech = true;
    const started = this.voice.speak(step.speechText, {
      onEnd: () => {
        this._waitingForSpeech = false;
        if (this._timerDone && !this.isPaused && !this.isFinished) {
          this._clearTimers();
          this._timerId = setTimeout(() => this._advanceAfterStep(), 320);
        }
      },
      onError: () => {
        this._waitingForSpeech = false;
        if (this._timerDone && !this.isPaused && !this.isFinished) {
          this._advanceAfterStep();
        }
      }
    });

    if (!started) {
      this._waitingForSpeech = false;
    }
  }

  _scheduleAdvance(step, durationMs, { speak = true, allowFullScript = false } = {}) {
    this._clearTimers();
    this._stepStartedAt = Date.now();
    this._remainingMs = durationMs;
    this._timerDone = false;
    this._waitingForSpeech = false;

    if (speak) {
      this._speakCurrentStep(step, allowFullScript);
    }

    this._timerId = setTimeout(() => {
      this._timerDone = true;
      if (!this._waitingForSpeech) {
        this._advanceAfterStep();
      }
    }, durationMs);

    if (this._waitingForSpeech) {
      this._safetyTimerId = setTimeout(() => {
        this._waitingForSpeech = false;
        if (!this.isPaused && !this.isFinished) {
          this._advanceAfterStep();
        }
      }, Math.max(durationMs + 5500, 11000));
    }
  }

  _advanceAfterStep() {
    if (!this.activeCard || this.isPaused) return;
    this._clearTimers();

    if (this.currentStep < this.steps.length - 1) {
      this._renderStep(this.currentStep + 1, {
        autoAdvance: true,
        speak: true,
        allowFullScript: false
      });
    } else {
      this.isFinished = true;
      const lastSeg = this.activeCard.querySelectorAll('.progress-segment')[this.currentStep];
      if (lastSeg) {
        lastSeg.classList.remove('is-active');
        lastSeg.classList.add('is-complete');
      }
      if (this.isStoryMode) {
        const storyReplayBtn = this.activeCard.querySelector('.card-story-replay-inline');
        if (storyReplayBtn) {
          storyReplayBtn.hidden = false;
          storyReplayBtn.classList.add('is-highlighted');
        }
      } else {
        const replayBtn = this.activeCard.querySelector('.card-replay-btn');
        if (replayBtn) replayBtn.hidden = false;
      }
      this.onStateChange({ paused: false, finished: true, itemId: this.activeItem?.id });
    }
  }
}
