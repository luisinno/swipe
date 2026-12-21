/* ==========================================================================
   Swipe 3D — Real MP3 Audio & Live Lip-Sync Engine (`audioEngine.js`)
   - ZERO `window.speechSynthesis` in acted 3D stories!
   - Single reusable `HTMLAudioElement` (`playsInline`) + `AudioContext` +
     `AnalyserNode` for live amplitude lip-sync (`0..1`)
   - One-tap global iOS unlock (plays through iPhone silent switch like TikTok)
   - Preloads `shotIdx + 1` in background for seamless cuts
   - Smooth wall-clock + synthetic syllabic fallback if offline / 503 / muted
   ========================================================================== */

const AUDIO_PREF_KEY = 'swipe_story_sound_v1';

export class StoryAudioEngine {
  constructor({ onStateChange } = {}) {
    this.onStateChange = typeof onStateChange === 'function' ? onStateChange : () => {};

    this.audioEl = null;
    this.audioCtx = null;
    this.analyser = null;
    this.sourceNode = null;
    this.timeData = null;

    this.unlocked = false;
    this.muted = false;
    try {
      this.muted = localStorage.getItem(AUDIO_PREF_KEY) === 'muted';
    } catch {
      this.muted = false;
    }

    this.currentRequestId = 0;
    this.isPlaying = false;
    this.isPaused = false;
    this.usingRealAudio = false;
    this.shotDurationMs = 5000;
    this.elapsedMs = 0;
    this.lastTickAt = 0;
    this.onEnded = null;
    this.fallbackTimerId = null;
    this.currentArticleId = '';
    this.currentShotId = '';
    this.preloadedKeys = new Set();

    this._initAudioElement();
    this._bindGlobalUnlock();
  }

  _initAudioElement() {
    if (typeof document === 'undefined') return;
    const el = document.createElement('audio');
    el.playsInline = true;
    el.setAttribute('playsinline', '');
    el.setAttribute('webkit-playsinline', '');
    el.preload = 'auto';
    el.crossOrigin = 'anonymous';
    el.addEventListener('ended', () => {
      if (!this.isPlaying || this.isPaused) return;
      this.usingRealAudio = false;
      this._clearFallbackTimer();
      const cb = this.onEnded;
      this.onEnded = null;
      if (typeof cb === 'function') cb();
    });
    el.addEventListener('error', () => {
      if (!this.isPlaying) return;
      this._enterFallbackTiming();
    });
    this.audioEl = el;
  }

  _bindGlobalUnlock() {
    if (typeof window === 'undefined') return;
    const handleFirstGesture = () => {
      this.unlock();
    };
    window.addEventListener('pointerdown', handleFirstGesture, { passive: true, capture: true });
    window.addEventListener('touchstart', handleFirstGesture, { passive: true, capture: true });
    window.addEventListener('keydown', handleFirstGesture, { passive: true, capture: true });
  }

  _ensureAudioContext() {
    if (typeof window === 'undefined' || !this.audioEl) return;
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return;
    try {
      if (!this.audioCtx) {
        this.audioCtx = new Ctx();
        this.analyser = this.audioCtx.createAnalyser();
        this.analyser.fftSize = 256;
        this.analyser.smoothingTimeConstant = 0.65;
        this.timeData = new Uint8Array(this.analyser.fftSize);
        this.sourceNode = this.audioCtx.createMediaElementSource(this.audioEl);
        this.sourceNode.connect(this.analyser);
        this.analyser.connect(this.audioCtx.destination);
      }
      if (this.audioCtx.state === 'suspended') {
        this.audioCtx.resume().catch(() => {});
      }
    } catch {
      // Analyser unavailable (non-fatal; HTMLAudioElement still plays + synthetic lip-sync works)
      this.analyser = null;
    }
  }

  unlock() {
    const wasUnlocked = this.unlocked;
    this.unlocked = true;
    this._ensureAudioContext();

    // If a shot is currently running in fallback only because audio wasn't unlocked yet,
    // seamlessly kick off real MP3 playback if not muted!
    if (!wasUnlocked) {
      this.onStateChange(this.getStatus());
      if (this.isPlaying && !this.isPaused && !this.muted && !this.usingRealAudio && this.currentArticleId && this.currentShotId) {
        this._tryPlayMp3(this.currentArticleId, this.currentShotId, this.currentRequestId);
      }
    }
  }

  isUnlocked() {
    return this.unlocked;
  }

  isMuted() {
    return this.muted;
  }

  setMuted(nextMuted) {
    this.muted = Boolean(nextMuted);
    try {
      localStorage.setItem(AUDIO_PREF_KEY, this.muted ? 'muted' : 'on');
    } catch {
      // Ignore storage quota errors
    }

    if (this.audioEl) {
      this.audioEl.muted = this.muted;
      if (this.muted) {
        try {
          this.audioEl.pause();
        } catch {
          // Ignore
        }
        this.usingRealAudio = false;
        if (this.isPlaying && !this.isPaused) {
          this._scheduleFallbackRemaining();
        }
      } else {
        this.unlock();
        if (this.isPlaying && !this.isPaused && this.currentArticleId && this.currentShotId) {
          this._tryPlayMp3(this.currentArticleId, this.currentShotId, this.currentRequestId);
        }
      }
    }
    this.onStateChange(this.getStatus());
  }

  toggleMuted() {
    if (!this.unlocked) {
      this.unlock();
      if (this.muted) {
        this.setMuted(false);
        return false;
      }
      this.onStateChange(this.getStatus());
      return false;
    }
    this.setMuted(!this.muted);
    return this.muted;
  }

  getStatus() {
    return {
      unlocked: this.unlocked,
      muted: this.muted,
      usingRealAudio: this.usingRealAudio,
      playing: this.isPlaying && !this.isPaused
    };
  }

  _clearFallbackTimer() {
    if (this.fallbackTimerId) {
      clearTimeout(this.fallbackTimerId);
      this.fallbackTimerId = null;
    }
  }

  _scheduleFallbackRemaining() {
    this._clearFallbackTimer();
    const remaining = Math.max(250, this.shotDurationMs - this.elapsedMs);
    this.lastTickAt = performance.now();
    this.fallbackTimerId = setTimeout(() => {
      if (!this.isPlaying || this.isPaused || this.usingRealAudio) return;
      const cb = this.onEnded;
      this.onEnded = null;
      if (typeof cb === 'function') cb();
    }, remaining);
  }

  _enterFallbackTiming() {
    this.usingRealAudio = false;
    if (this.isPlaying && !this.isPaused) {
      this._scheduleFallbackRemaining();
    }
  }

  preloadShot(articleId, shotId) {
    if (!articleId || !shotId || typeof fetch !== 'function') return;
    const key = `${articleId}:${shotId}`;
    if (this.preloadedKeys.has(key)) return;
    this.preloadedKeys.add(key);
    const url = `/api/audio/${encodeURIComponent(articleId)}/${encodeURIComponent(shotId)}`;
    fetch(url, { method: 'GET', cache: 'force-cache' }).catch(() => {
      this.preloadedKeys.delete(key);
    });
  }

  async _tryPlayMp3(articleId, shotId, reqId) {
    if (!this.audioEl || this.muted) {
      this._enterFallbackTiming();
      return;
    }
    const url = `/api/audio/${encodeURIComponent(articleId)}/${encodeURIComponent(shotId)}`;

    try {
      this._ensureAudioContext();
      this.audioEl.muted = false;
      if (this.audioEl.dataset.audioUrl !== url) {
        this.audioEl.src = url;
        this.audioEl.dataset.audioUrl = url;
      } else {
        this.audioEl.currentTime = 0;
      }

      const playPromise = this.audioEl.play();
      if (playPromise && typeof playPromise.then === 'function') {
        await playPromise;
      }

      if (reqId !== this.currentRequestId || !this.isPlaying || this.isPaused) {
        this.audioEl.pause();
        return;
      }

      this.unlocked = true;
      this.usingRealAudio = true;
      this._clearFallbackTimer();
      // Safety timer in case `ended` event is ever dropped on mobile Safari
      const safetyMs = Math.max(this.shotDurationMs + 6000, 14000);
      this.fallbackTimerId = setTimeout(() => {
        if (reqId === this.currentRequestId && this.isPlaying && !this.isPaused) {
          const cb = this.onEnded;
          this.onEnded = null;
          if (typeof cb === 'function') cb();
        }
      }, safetyMs);
      this.onStateChange(this.getStatus());
    } catch {
      if (reqId !== this.currentRequestId) return;
      this._enterFallbackTiming();
    }
  }

  playShot({ articleId, shotId, nextShotId = null, durationSec = 5.0, onEnded } = {}) {
    this.stop();

    this.currentRequestId += 1;
    const reqId = this.currentRequestId;
    this.currentArticleId = articleId || '';
    this.currentShotId = shotId || '';
    this.shotDurationMs = Math.max(1800, Math.round(Number(durationSec || 5) * 1000));
    this.elapsedMs = 0;
    this.lastTickAt = performance.now();
    this.isPlaying = true;
    this.isPaused = false;
    this.usingRealAudio = false;
    this.onEnded = typeof onEnded === 'function' ? onEnded : null;

    if (nextShotId && articleId && !this.muted) {
      this.preloadShot(articleId, nextShotId);
    }

    if (this.muted || !articleId || !shotId) {
      this._scheduleFallbackRemaining();
      return;
    }

    // Attempt real MP3 playback (works immediately once unlocked, or even on desktop)
    // Start fallback clock right away so subtitles never stall while network responds
    this._scheduleFallbackRemaining();
    this._tryPlayMp3(articleId, shotId, reqId);
  }

  pause() {
    if (!this.isPlaying || this.isPaused) return;
    this.isPaused = true;
    this.elapsedMs += Math.max(0, performance.now() - this.lastTickAt);
    this._clearFallbackTimer();
    if (this.audioEl && this.usingRealAudio) {
      try {
        this.audioEl.pause();
      } catch {
        // Ignore
      }
    }
    this.onStateChange(this.getStatus());
  }

  resume() {
    if (!this.isPlaying || !this.isPaused) return;
    this.isPaused = false;
    this.lastTickAt = performance.now();

    if (this.audioEl && this.usingRealAudio && !this.muted) {
      this.audioEl.play().catch(() => {
        this._enterFallbackTiming();
      });
    } else {
      this._scheduleFallbackRemaining();
    }
    this.onStateChange(this.getStatus());
  }

  stop() {
    this.currentRequestId += 1;
    this.isPlaying = false;
    this.isPaused = false;
    this.usingRealAudio = false;
    this.onEnded = null;
    this._clearFallbackTimer();
    if (this.audioEl) {
      try {
        this.audioEl.pause();
        this.audioEl.currentTime = 0;
      } catch {
        // Ignore
      }
    }
  }

  /**
   * Returns current shot progress `0..1` driven by real MP3 playback when active,
   * or smooth fallback wall-clock otherwise.
   */
  getProgress() {
    if (!this.isPlaying) return 0;
    if (
      this.usingRealAudio &&
      this.audioEl &&
      Number.isFinite(this.audioEl.duration) &&
      this.audioEl.duration > 0.25
    ) {
      return Math.min(1, Math.max(0, this.audioEl.currentTime / this.audioEl.duration));
    }
    const currentElapsed = this.isPaused
      ? this.elapsedMs
      : this.elapsedMs + Math.max(0, performance.now() - this.lastTickAt);
    return Math.min(1, Math.max(0, currentElapsed / Math.max(1, this.shotDurationMs)));
  }

  /**
   * Returns normalized voice amplitude `0..1` for real-time lip-sync.
   * Uses `AnalyserNode` RMS when real MP3 is playing, or natural syllabic
   * cadence envelope when muted / offline / pre-unlock.
   */
  getAmplitude(elapsedSec = 0) {
    if (!this.isPlaying || this.isPaused) return 0;

    if (this.usingRealAudio && this.analyser && this.timeData) {
      try {
        this.analyser.getByteTimeDomainData(this.timeData);
        let sumSq = 0;
        for (let i = 0; i < this.timeData.length; i += 1) {
          const v = (this.timeData[i] - 128) / 128;
          sumSq += v * v;
        }
        const rms = Math.sqrt(sumSq / this.timeData.length);
        return Math.min(1, Math.max(0, rms * 4.8));
      } catch {
        // Fall through to syllabic wave
      }
    }

    // Natural syllabic modulation (~5.5 syllables/sec with brief pauses)
    const syll = Math.max(0, Math.sin(elapsedSec * 17.5) * 0.55 + Math.sin(elapsedSec * 7.2) * 0.45);
    const phraseGate = Math.sin(elapsedSec * 2.1) > -0.68 ? 1 : 0.12;
    return Math.min(0.92, syll * phraseGate * 0.85);
  }
}
