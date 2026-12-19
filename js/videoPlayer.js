/* ==========================================================================
   Swipe — Animated Short-Video Card Player (Beats + Progress + Voice Sync)
   ========================================================================== */

import { clamp, prefersReducedMotion, stripTakeawayPrefix } from './utils.js';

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

export class CardVideoPlayer {
  constructor(voiceEngine, { onStateChange } = {}) {
    this.voice = voiceEngine;
    this.onStateChange = onStateChange || (() => {});

    this.activeCard = null;
    this.activeItem = null;
    this.steps = [];
    this.currentStep = 0;
    this.isPaused = false;
    this.isFinished = false;

    this._timerId = null;
    this._safetyTimerId = null;
    this._stepStartedAt = 0;
    this._remainingMs = 0;
    this._waitingForSpeech = false;
    this._timerDone = false;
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

  stop() {
    this._clearTimers();
    this.voice.stop();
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

  playCard(cardEl, item) {
    if (!cardEl || !item) return;

    // Avoid restarting if already playing this exact card
    if (this.activeCard === cardEl && this.activeItem?.id === item.id) {
      if (this.isPaused) {
        this.resume();
      }
      return;
    }

    this.stop();
    this.activeCard = cardEl;
    this.activeItem = item;
    this.steps = this._buildSteps(item);
    this.currentStep = 0;
    this.isPaused = false;
    this.isFinished = false;

    cardEl.classList.add('is-active-card');
    cardEl.classList.remove('is-paused');
    cardEl.removeAttribute('data-paused');

    this._renderStep(0, { autoAdvance: true, speak: true });
    this.onStateChange({ paused: false, finished: false, itemId: item.id });
  }

  goToStep(stepIndex) {
    if (!this.activeCard || !this.steps.length) return;
    const bounded = clamp(stepIndex, 0, this.steps.length - 1);
    this.isFinished = false;
    this.isPaused = false;
    this.activeCard.classList.remove('is-paused');
    this.activeCard.removeAttribute('data-paused');
    this._renderStep(bounded, { autoAdvance: true, speak: true });
    this.onStateChange({ paused: false, finished: false, itemId: this.activeItem?.id });
  }

  nextStep() {
    if (!this.steps.length) return;
    if (this.currentStep < this.steps.length - 1) {
      this.goToStep(this.currentStep + 1);
    } else {
      // Loop back to first beat on explicit next tap at end
      this.goToStep(0);
    }
  }

  prevStep() {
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
    this.voice.stop();

    const elapsed = Date.now() - this._stepStartedAt;
    this._remainingMs = Math.max(450, this._remainingMs - elapsed);

    this.activeCard.classList.add('is-paused');
    this.activeCard.setAttribute('data-paused', 'true');
    this.onStateChange({ paused: true, finished: this.isFinished, itemId: this.activeItem?.id });
  }

  resume() {
    if (!this.activeCard || !this.steps.length) return;
    if (this.isFinished) {
      this.goToStep(0);
      return;
    }
    if (!this.isPaused) return;

    this.isPaused = false;
    this.activeCard.classList.remove('is-paused');
    this.activeCard.removeAttribute('data-paused');

    const step = this.steps[this.currentStep];
    this._scheduleAdvance(step, this._remainingMs || step.durationMs, { speak: true });
    this.onStateChange({ paused: false, finished: false, itemId: this.activeItem?.id });
  }

  togglePause() {
    if (!this.activeCard) return false;
    if (this.isFinished) {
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
    if (!this.activeCard || !this.steps.length) return;
    if (!enabled) {
      this.voice.stop();
      this._waitingForSpeech = false;
      if (this._timerDone && !this.isPaused && !this.isFinished) {
        this._advanceAfterStep();
      }
      return;
    }

    // Voice was just turned ON -> speak the currently visible step if not paused
    if (!this.isPaused) {
      const step = this.steps[this.currentStep];
      if (!step) return;
      if (this.isFinished) {
        this.goToStep(0);
        return;
      }
      this._speakCurrentStep(step);
    }
  }

  _renderStep(index, { autoAdvance = true, speak = true } = {}) {
    if (!this.activeCard || !this.steps[index]) return;
    this._clearTimers();
    this.voice.stop();

    this.currentStep = index;
    const step = this.steps[index];
    const total = this.steps.length;
    const reduced = prefersReducedMotion();

    // 1. Update segmented top progress bar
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
          // Force reflow so the fill animation starts cleanly from 0
          void fill.offsetWidth;
          fill.style.animation = '';
        }
      }
    });

    // 2. Update beat/takeaway visual stage
    const beatWrap = this.activeCard.querySelector('.card-beat-stage');
    const beatTextEl = this.activeCard.querySelector('.card-beat-text');
    const beatCounterEl = this.activeCard.querySelector('.card-beat-counter');
    const takeawayEl = this.activeCard.querySelector('.card-takeaway');
    const takeawayBodyEl = this.activeCard.querySelector('.card-takeaway__body');
    const replayBtn = this.activeCard.querySelector('.card-replay-btn');

    if (beatCounterEl) {
      beatCounterEl.textContent =
        step.type === 'takeaway' ? 'Clave final' : `Dato ${index + 1} de ${total - 1}`;
    }

    if (step.type === 'beat') {
      if (beatWrap) beatWrap.hidden = false;
      if (takeawayEl) takeawayEl.hidden = true;
      if (replayBtn) replayBtn.hidden = true;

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
      this._scheduleAdvance(step, step.durationMs, { speak });
    }
  }

  _speakCurrentStep(step) {
    if (!this.voice.isEnabled()) {
      this._waitingForSpeech = false;
      return;
    }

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

  _scheduleAdvance(step, durationMs, { speak = true } = {}) {
    this._clearTimers();
    this._stepStartedAt = Date.now();
    this._remainingMs = durationMs;
    this._timerDone = false;
    this._waitingForSpeech = false;

    if (speak) {
      this._speakCurrentStep(step);
    }

    this._timerId = setTimeout(() => {
      this._timerDone = true;
      if (!this._waitingForSpeech) {
        this._advanceAfterStep();
      }
    }, durationMs);

    // Safety cap so a silent/broken SpeechSynthesis onend never freezes the card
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
      this._renderStep(this.currentStep + 1, { autoAdvance: true, speak: true });
    } else {
      // Completed final takeaway segment: hold smoothly on takeaway and reveal Replay button
      this.isFinished = true;
      const lastSeg = this.activeCard.querySelectorAll('.progress-segment')[this.currentStep];
      if (lastSeg) {
        lastSeg.classList.remove('is-active');
        lastSeg.classList.add('is-complete');
      }
      const replayBtn = this.activeCard.querySelector('.card-replay-btn');
      if (replayBtn) replayBtn.hidden = false;
      this.onStateChange({ paused: false, finished: true, itemId: this.activeItem?.id });
    }
  }
}
