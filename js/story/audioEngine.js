/* ==========================================================================
   Swipe 3D — Real MP3 Audio & Live Lip-Sync Engine (`audioEngine.js`)
   - ZERO `window.speechSynthesis` in acted 3D stories!
   - Single reusable `HTMLAudioElement` (`playsInline`) + `AudioContext` +
     `AnalyserNode` for live amplitude lip-sync (`0..1`)
   - One-tap global iOS unlock (plays through iPhone silent switch like TikTok)
   - Preloads `shotIdx + 1` in background for seamless cuts
   - Smooth wall-clock + synthetic syllabic fallback if offline / 503 / muted
   ========================================================================== */

import { getUserGeminiRequestHeaders, hasLocalUserGeminiKey } from '../services/userAiKey.js?v=13.8';
import { normalizeExplanationLevel } from '../utils.js?v=14.3';

const AUDIO_PREF_KEY = 'swipe_story_sound_v1';
export const AUDIO_CACHE_VERSION = 'v8-es';
export const AUDIO_VOICE_LANG = 'es-ES';
const DEFAULT_PLAYBACK_RATE = 1.0;

export class StoryAudioEngine {
  constructor({ onStateChange, onLifecyclePause } = {}) {
    this.onStateChange = typeof onStateChange === 'function' ? onStateChange : () => {};
    this.onLifecyclePause = typeof onLifecyclePause === 'function' ? onLifecyclePause : () => {};

    this.audioEl = null;
    this.audioCtx = null;
    this.analyser = null;
    this.sourceNode = null;
    this.timeData = null;

    // Warm procedural background music bed (0 € / royalty-free / auto-ducked)
    this.bgMasterGain = null;
    this.bgFilter = null;
    this.bgTimerId = null;
    this.bgStep = 0;
    this.bgRunning = false;
    this.bgDucked = false;

    this.unlocked = false;
    this.hasUserStarted = false;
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
    this.isLoadingRealAudio = false;
    this._seekLockUntil = 0;
    this._pendingSeekFrac = 0;
    this._pendingSeekTimeSec = null;
    this._loadWaitTimerId = null;
    this.shotDurationMs = 5000;
    this.elapsedMs = 0;
    this.lastTickAt = 0;
    this.onEnded = null;
    this.fallbackTimerId = null;
    this.currentArticleId = '';
    this.currentShotId = '';
    this.currentVoiceName = '';
    this.currentStrictVoice = false;
    this.currentLevel = 'normal';
    this.audioError = false;
    this.audioErrorMessage = '';
    this.retrying = false;
    this.retryTimerId = null;
    this.playbackSpeed = DEFAULT_PLAYBACK_RATE;
    this.preloadedKeys = new Set();

    this._initAudioElement();
    this._bindLifecyclePause();
  }

  _initAudioElement() {
    if (typeof document === 'undefined') return;
    const el = document.createElement('audio');
    el.playsInline = true;
    el.setAttribute('playsinline', '');
    el.setAttribute('webkit-playsinline', '');
    el.preload = 'auto';
    el.playbackRate = DEFAULT_PLAYBACK_RATE;
    if ('preservesPitch' in el) el.preservesPitch = true;
    if ('mozPreservesPitch' in el) el.mozPreservesPitch = true;
    if ('webkitPreservesPitch' in el) el.webkitPreservesPitch = true;
    el.addEventListener('loadedmetadata', () => {
      if (!this.isPlaying || !this.usingRealAudio) return;
      if (Number.isFinite(el.duration) && el.duration > 0.25) {
        const realMs = Math.round(el.duration * 1000);
        if (realMs > this.shotDurationMs) this.shotDurationMs = realMs;
        if (this._pendingSeekTimeSec !== null) {
          try {
            el.currentTime = Math.min(el.duration - 0.05, Math.max(0, this._pendingSeekTimeSec));
          } catch {}
        } else if (this._pendingSeekFrac > 0.005) {
          try {
            el.currentTime = Math.min(el.duration - 0.05, Math.max(0, this._pendingSeekFrac * el.duration));
          } catch {}
        }
        if (this.isPaused) return;
        this._clearFallbackTimer();
        const remainingMs = Math.max(0, (el.duration - el.currentTime) * 1000);
        const safetyMs = Math.max(Math.round(remainingMs / Math.max(0.25, this.playbackSpeed || 1)) + 8000, 12000);
        const reqId = this.currentRequestId;
        this._scheduleRealSafetyTimer(reqId, safetyMs);
      }
    });
    el.addEventListener('seeked', () => {
      this._seekLockUntil = 0;
      this._pendingSeekTimeSec = null;
    });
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
      this._handleAudioFailure(this.currentRequestId);
    });
    this.audioEl = el;
  }

  _bindLifecyclePause() {
    if (typeof window === 'undefined' || typeof document === 'undefined') return;
    // STRICT: Pause immediately on phone lock, app switch, focus loss, tab hide or pagehide.
    // NEVER auto-resume when returning — user stays in control!
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) {
        this._forceBackgroundPause();
      }
    });
    window.addEventListener('blur', () => this._forceBackgroundPause());
    window.addEventListener('pagehide', () => this._forceBackgroundPause());
    document.addEventListener('freeze', () => this._forceBackgroundPause());
  }

  _applyPlaybackRateToElement() {
    if (!this.audioEl) return;
    const desired = Math.min(5, Math.max(0.25, Number(this.playbackSpeed) || 1));
    try {
      this.audioEl.playbackRate = desired;
    } catch {
      try {
        this.audioEl.playbackRate = Math.min(4, Math.max(0.5, desired));
      } catch {
        // Ignore browser clamp errors
      }
    }
    if ('preservesPitch' in this.audioEl) this.audioEl.preservesPitch = true;
    if ('mozPreservesPitch' in this.audioEl) this.audioEl.mozPreservesPitch = true;
    if ('webkitPreservesPitch' in this.audioEl) this.audioEl.webkitPreservesPitch = true;
  }

  setPlaybackSpeed(speed) {
    const next = Math.min(5, Math.max(0.25, Number(speed) || 1));
    const prev = this.playbackSpeed || 1;
    if (Math.abs(next - prev) < 0.001) return;
    if (this.isPlaying && !this.isPaused && !this.usingRealAudio) {
      this.elapsedMs += Math.max(0, performance.now() - this.lastTickAt) * prev;
      this.lastTickAt = performance.now();
    }
    this.playbackSpeed = next;
    this._applyPlaybackRateToElement();
    if (this.isPlaying && !this.isPaused && !this.usingRealAudio) {
      this._scheduleFallbackRemaining();
    }
  }

  _forceBackgroundPause() {
    this.stopBgBed();
    if (this.audioEl) {
      try {
        this.audioEl.pause();
      } catch {
        // Ignore
      }
    }
    if (this.audioCtx && this.audioCtx.state === 'running') {
      try {
        this.audioCtx.suspend().catch(() => {});
      } catch {
        // Ignore
      }
    }
    this._clearFallbackTimer();
    this._clearRetryTimer();
    if (this.isPlaying) {
      const wasPaused = this.isPaused;
      this.isPaused = true;
      if (!wasPaused) {
        this.elapsedMs += Math.max(0, performance.now() - this.lastTickAt) * (this.playbackSpeed || 1);
      }
      this.onStateChange(this.getStatus());
      this.onLifecyclePause();
    }
  }

  confirmUserStart() {
    this.hasUserStarted = true;
    this.unlocked = true;
    this._ensureAudioContext();
    this.onStateChange(this.getStatus());
  }

  _ensureAudioContext() {
    // IMPORTANT for iPhone: NEVER attach `createMediaElementSource(this.audioEl)`!
    // Routing HTMLAudioElement through AudioContext puts it on the Ambient channel,
    // which gets muted by iPhone's hardware silent switch. Keeping `<audio>` native
    // ensures voiceover plays even when iPhone is on silent mode (like TikTok/YouTube).
    if (typeof window === 'undefined') return;
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return;
    try {
      if (!this.audioCtx) {
        this.audioCtx = new Ctx();
      }
      if (this.audioCtx.state === 'suspended') {
        this.audioCtx.resume().catch(() => {});
      }
    } catch {
      this.audioCtx = null;
    }
  }

  unlock() {
    const wasUnlocked = this.unlocked;
    this.unlocked = true;
    this._ensureAudioContext();

    if (!wasUnlocked) {
      this.onStateChange(this.getStatus());
      if (!this.muted && this.bgRunning && this.hasUserStarted && !this.isPaused) {
        this._ensureBgNodes();
      }
      if (
        this.hasUserStarted &&
        this.isPlaying &&
        !this.isPaused &&
        !this.muted &&
        !this.usingRealAudio &&
        this.currentArticleId &&
        this.currentShotId
      ) {
        this._tryPlayMp3(
          this.currentArticleId,
          this.currentShotId,
          this.currentRequestId,
          this.getProgress(),
          false,
          this.currentVoiceName,
          this.currentStrictVoice,
          this.currentLevel
        );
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
        this._muteBgImmediate();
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
        if (this.bgRunning) this._ensureBgNodes();
        if (this.isPlaying && !this.isPaused && this.currentArticleId && this.currentShotId) {
          this._tryPlayMp3(
            this.currentArticleId,
            this.currentShotId,
            this.currentRequestId,
            this.getProgress(),
            false,
            this.currentVoiceName,
            this.currentStrictVoice,
            this.currentLevel
          );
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
      hasUserStarted: this.hasUserStarted,
      muted: this.muted,
      usingRealAudio: this.usingRealAudio,
      audioError: this.audioError,
      audioErrorMessage: this.audioErrorMessage || '',
      retrying: this.retrying,
      playing: this.isPlaying && !this.isPaused
    };
  }

  _clearRetryTimer() {
    if (this.retryTimerId) {
      clearTimeout(this.retryTimerId);
      this.retryTimerId = null;
    }
  }

  _clearLoadWaitTimer() {
    if (this._loadWaitTimerId) {
      clearTimeout(this._loadWaitTimerId);
      this._loadWaitTimerId = null;
    }
  }

  _handleAudioFailure(reqId) {
    if (reqId !== this.currentRequestId || this.muted || !this.hasUserStarted || this.isPaused) return;
    if (this.audioError && !this.usingRealAudio && !this.isLoadingRealAudio) return;
    this.isLoadingRealAudio = false;
    this._clearLoadWaitTimer();
    this._clearRetryTimer();
    this.usingRealAudio = false;
    this.retrying = false;
    this.audioError = true;
    this.lastTickAt = performance.now();
    this._enterFallbackTiming();

    // Probe JSON error body ONCE immediately so user always sees the REAL reason & reset time (no mid-sentence retry loop!)
    if (typeof fetch === 'function' && this.currentArticleId && this.currentShotId) {
      const probeUrl = this._buildAudioUrl(
        this.currentArticleId,
        this.currentShotId,
        this.currentVoiceName,
        false,
        this.currentStrictVoice,
        this.currentLevel
      );
      this._buildAudioAuthHeaders()
        .then((hdrs) => fetch(probeUrl, { method: 'GET', cache: 'no-store', headers: hdrs }))
        .then(async (r) => {
          if (!r.ok && (r.headers.get('content-type') || '').includes('json')) {
            const j = await r.json().catch(() => null);
            if (j?.message && reqId === this.currentRequestId) {
              this.audioErrorMessage = String(j.message).slice(0, 120);
              this.onStateChange(this.getStatus());
            }
          }
        })
        .catch(() => {});
    }
    this.onStateChange(this.getStatus());
  }

  retryCurrentAudio() {
    if (!this.currentArticleId || !this.currentShotId || this.muted) return;
    this.audioError = false;
    this.retrying = false;
    this._clearRetryTimer();
    this.confirmUserStart();
    this.isPaused = false;
    if (this.audioEl) {
      try {
        delete this.audioEl.dataset.audioUrl;
      } catch {
        // Ignore
      }
    }
    this._tryPlayMp3(
      this.currentArticleId,
      this.currentShotId,
      this.currentRequestId,
      this.getProgress(),
      true,
      this.currentVoiceName,
      this.currentStrictVoice,
      this.currentLevel
    );
    this.onStateChange(this.getStatus());
  }

  seekToFraction(frac) {
    const f = Math.min(0.995, Math.max(0, Number(frac) || 0));
    const durSec = this.getRealDurationSec() || (this.shotDurationMs / 1000) || 1;
    const targetSec = f * Math.max(0.25, durSec);
    this._pendingSeekFrac = f;
    this._pendingSeekTimeSec = targetSec;
    this._seekLockUntil = performance.now() + 450;
    this.elapsedMs = Math.round(targetSec * 1000);
    this.lastTickAt = performance.now();

    if (this.audioEl && this.usingRealAudio && Number.isFinite(this.audioEl.duration) && this.audioEl.duration > 0.25) {
      const clampedSec = Math.min(this.audioEl.duration - 0.05, Math.max(0, f * this.audioEl.duration));
      try {
        this.audioEl.currentTime = clampedSec;
      } catch {
        // Ignore seek errors while metadata loads
      }
      if (!this.isPaused) {
        const remMs = Math.max(0, (this.audioEl.duration - clampedSec) * 1000);
        const safetyMs = Math.max(Math.round(remMs / Math.max(0.25, this.playbackSpeed || 1)) + 8000, 12000);
        this._scheduleRealSafetyTimer(this.currentRequestId, safetyMs);
      }
    } else if (this.isPlaying && !this.isPaused) {
      this._scheduleFallbackRemaining();
    }
  }

  _scheduleRealSafetyTimer(reqId, delayMs) {
    this._clearFallbackTimer();
    this.fallbackTimerId = setTimeout(() => {
      if (reqId !== this.currentRequestId || !this.isPlaying || this.isPaused) return;
      // NEVER cut off real Gemini audio mid-sentence!
      if (
        this.usingRealAudio &&
        this.audioEl &&
        !this.audioEl.ended &&
        !this.audioEl.paused &&
        Number.isFinite(this.audioEl.duration) &&
        this.audioEl.duration > 0.5 &&
        this.audioEl.currentTime < this.audioEl.duration - 0.35
      ) {
        const remMs = Math.max(0, (this.audioEl.duration - this.audioEl.currentTime) * 1000);
        const nextDelay = Math.max(2500, Math.round(remMs / Math.max(0.25, this.playbackSpeed || 1)) + 2000);
        this._scheduleRealSafetyTimer(reqId, nextDelay);
        return;
      }
      const cb = this.onEnded;
      this.onEnded = null;
      if (typeof cb === 'function') cb();
    }, delayMs);
  }

  _clearFallbackTimer() {
    if (this.fallbackTimerId) {
      clearTimeout(this.fallbackTimerId);
      this.fallbackTimerId = null;
    }
  }

  _scheduleFallbackRemaining() {
    this._clearFallbackTimer();
    const speed = Math.max(0.25, this.playbackSpeed || 1);
    const remaining = Math.max(250, Math.round((this.shotDurationMs - this.elapsedMs) / speed));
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

  _buildAudioUrl(
    articleId,
    shotId,
    voiceName = '',
    bustCache = false,
    strictVoice = false,
    level = 'normal'
  ) {
    const cleanLevel = normalizeExplanationLevel(level);
    const vParam = voiceName ? `&voice=${encodeURIComponent(voiceName)}` : '';
    const sParam = strictVoice && voiceName ? '&strict_voice=1' : '';
    const lParam = `&lang=${encodeURIComponent(AUDIO_VOICE_LANG)}`;
    const lvlParam = `&level=${encodeURIComponent(cleanLevel)}`;
    const rParam = bustCache ? `&r=${Date.now()}` : '';
    return `/api/audio/${encodeURIComponent(articleId)}/${encodeURIComponent(shotId)}?v=${AUDIO_CACHE_VERSION}${vParam}${sParam}${lParam}${lvlParam}${rParam}`;
  }

  resetForVoiceChange() {
    this.preloadedKeys.clear();
    this.stop();
    if (this.audioEl) {
      try {
        this.audioEl.pause();
        this.audioEl.removeAttribute('src');
        delete this.audioEl.dataset.audioUrl;
        this.audioEl.load();
      } catch {
        // Ignore
      }
    }
    this._revokeActiveBlobUrl();
  }

  preloadShot(articleId, shotId, voiceName = '', strictVoice = false, level = 'normal') {
    if (!articleId || !shotId || typeof fetch !== 'function') return;
    const cleanLevel = normalizeExplanationLevel(level);
    const key = `${articleId}:${shotId}:${voiceName || 'auto'}:${strictVoice ? 's' : 'v'}:${cleanLevel}:${AUDIO_CACHE_VERSION}`;
    if (this.preloadedKeys.has(key)) return;
    this.preloadedKeys.add(key);
    const url = this._buildAudioUrl(articleId, shotId, voiceName, false, strictVoice, cleanLevel);
    fetch(url, { method: 'GET', cache: 'default' })
      .then((res) => {
        const ct = res?.headers?.get('content-type') || '';
        if (!res.ok || !ct.startsWith('audio/')) {
          this.preloadedKeys.delete(key);
        }
      })
      .catch(() => {
        this.preloadedKeys.delete(key);
      });
  }

  /**
   * Short Web Audio synthesized SFX (`pop`, `whoosh`, `ding`, `boing`)
   * 0 KB asset overhead, 0 €/mes, strictly respectful of mute & unlock state.
   */
  playSfx(kind = 'pop') {
    if (this.muted || !this.unlocked) return;
    this._ensureAudioContext();
    const ctx = this.audioCtx;
    if (!ctx || ctx.state !== 'running') return;

    try {
      const now = ctx.currentTime;
      if (kind === 'whoosh') {
        const bufSize = Math.floor(ctx.sampleRate * 0.14);
        const buf = ctx.createBuffer(1, bufSize, ctx.sampleRate);
        const data = buf.getChannelData(0);
        for (let i = 0; i < bufSize; i += 1) {
          data[i] = (Math.random() * 2 - 1) * Math.sin((i / bufSize) * Math.PI);
        }
        const src = ctx.createBufferSource();
        src.buffer = buf;
        const filter = ctx.createBiquadFilter();
        filter.type = 'bandpass';
        filter.frequency.setValueAtTime(520, now);
        filter.frequency.exponentialRampToValueAtTime(1650, now + 0.13);
        filter.Q.value = 1.6;
        const gain = ctx.createGain();
        gain.gain.setValueAtTime(0.001, now);
        gain.gain.linearRampToValueAtTime(0.085, now + 0.045);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.14);
        src.connect(filter);
        filter.connect(gain);
        gain.connect(ctx.destination);
        src.start(now);
        src.stop(now + 0.15);
      } else if (kind === 'ding') {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(784, now);
        osc.frequency.setValueAtTime(1046.5, now + 0.055);
        gain.gain.setValueAtTime(0.001, now);
        gain.gain.linearRampToValueAtTime(0.11, now + 0.015);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.28);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now);
        osc.stop(now + 0.3);
      } else if (kind === 'boing') {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(220, now);
        osc.frequency.exponentialRampToValueAtTime(520, now + 0.09);
        osc.frequency.exponentialRampToValueAtTime(340, now + 0.22);
        gain.gain.setValueAtTime(0.001, now);
        gain.gain.linearRampToValueAtTime(0.12, now + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.24);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now);
        osc.stop(now + 0.25);
      } else {
        // Default crisp comic `pop`
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(340, now);
        osc.frequency.exponentialRampToValueAtTime(760, now + 0.075);
        gain.gain.setValueAtTime(0.001, now);
        gain.gain.linearRampToValueAtTime(0.13, now + 0.012);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.1);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now);
        osc.stop(now + 0.11);
      }
    } catch {
      // Non-fatal audio synthesis error
    }
  }

  _ensureBgNodes() {
    if (this.muted || !this.unlocked) return;
    this._ensureAudioContext();
    const ctx = this.audioCtx;
    if (!ctx) return;

    if (!this.bgMasterGain) {
      this.bgFilter = ctx.createBiquadFilter();
      this.bgFilter.type = 'lowpass';
      this.bgFilter.frequency.value = 680;

      this.bgMasterGain = ctx.createGain();
      this.bgMasterGain.gain.value = 0.001;

      this.bgFilter.connect(this.bgMasterGain);
      this.bgMasterGain.connect(ctx.destination);
    }

    const targetGain = this.bgDucked ? 0.012 : 0.022;
    try {
      this.bgMasterGain.gain.cancelScheduledValues(ctx.currentTime);
      this.bgMasterGain.gain.setTargetAtTime(targetGain, ctx.currentTime, 0.18);
    } catch {
      // Ignore
    }

    if (!this.bgTimerId) {
      const chords = [
        [220.0, 277.18, 329.63], // A maj warm
        [196.0, 246.94, 293.66], // G maj warm
        [146.83, 220.0, 277.18], // D maj7 warm
        [164.81, 246.94, 329.63] // E sus warm
      ];
      const playChord = () => {
        if (!this.bgRunning || this.muted || !this.unlocked || !this.audioCtx || !this.bgFilter) return;
        if (this.audioCtx.state !== 'running') return;
        const c = this.audioCtx;
        const now = c.currentTime;
        const notes = chords[this.bgStep % chords.length];
        this.bgStep += 1;

        notes.forEach((freq, idx) => {
          const osc = c.createOscillator();
          const noteGain = c.createGain();
          osc.type = idx === 0 ? 'triangle' : 'sine';
          osc.frequency.setValueAtTime(freq, now);
          noteGain.gain.setValueAtTime(0.0001, now);
          noteGain.gain.linearRampToValueAtTime(idx === 0 ? 0.42 : 0.26, now + 0.16);
          noteGain.gain.exponentialRampToValueAtTime(0.0001, now + 2.05);
          osc.connect(noteGain);
          noteGain.connect(this.bgFilter);
          osc.start(now);
          osc.stop(now + 2.1);
        });
      };
      playChord();
      this.bgTimerId = setInterval(playChord, 2000);
    }
  }

  _muteBgImmediate() {
    if (this.bgTimerId) {
      clearInterval(this.bgTimerId);
      this.bgTimerId = null;
    }
    if (this.bgMasterGain && this.audioCtx) {
      try {
        this.bgMasterGain.gain.cancelScheduledValues(this.audioCtx.currentTime);
        this.bgMasterGain.gain.setTargetAtTime(0.0001, this.audioCtx.currentTime, 0.06);
      } catch {
        // Ignore
      }
    }
  }

  startBgBed() {
    this.bgRunning = true;
    if (!this.muted && this.unlocked) {
      this._ensureBgNodes();
    }
  }

  stopBgBed() {
    this.bgRunning = false;
    this._muteBgImmediate();
  }

  setBgDucked(isSpeaking) {
    this.bgDucked = Boolean(isSpeaking);
    if (this.bgRunning && !this.muted && this.bgMasterGain && this.audioCtx) {
      const target = this.bgDucked ? 0.012 : 0.022;
      try {
        this.bgMasterGain.gain.setTargetAtTime(target, this.audioCtx.currentTime, 0.15);
      } catch {
        // Ignore
      }
    }
  }

  async _buildAudioAuthHeaders() {
    const hdrs = await getUserGeminiRequestHeaders();
    try {
      const tok = localStorage.getItem('swipe_chat_token_v1') || '';
      if (tok) hdrs.Authorization = `Bearer ${tok}`;
    } catch {
      // Ignore
    }
    return hdrs;
  }

  _revokeActiveBlobUrl() {
    if (this._activeBlobUrl) {
      try {
        URL.revokeObjectURL(this._activeBlobUrl);
      } catch {
        // Ignore
      }
      this._activeBlobUrl = '';
    }
  }

  async _tryPlayMp3(
    articleId,
    shotId,
    reqId,
    startFrac = 0,
    bustCache = false,
    voiceName = '',
    strictVoice = false,
    level = this.currentLevel
  ) {
    const isUnfocused =
      typeof document !== 'undefined' &&
      (document.hidden || (typeof document.hasFocus === 'function' && !document.hasFocus()));
    if (!this.audioEl || this.muted || !this.hasUserStarted || this.isPaused || isUnfocused) {
      if (this.hasUserStarted && !this.isPaused && !isUnfocused) this._enterFallbackTiming();
      return;
    }
    if (reqId !== this.currentRequestId) return;
    const url = this._buildAudioUrl(articleId, shotId, voiceName, bustCache, strictVoice, level);

    try {
      this.audioEl.muted = false;
      if (this.audioEl.dataset.audioUrl !== url) {
        const useAuthFetch = hasLocalUserGeminiKey() || Boolean((() => {
          try { return localStorage.getItem('swipe_chat_token_v1'); } catch { return ''; }
        })());
        if (useAuthFetch && typeof fetch === 'function') {
          const hdrs = await this._buildAudioAuthHeaders();
          const res = await fetch(url, { method: 'GET', headers: hdrs, cache: 'default' });
          if (reqId !== this.currentRequestId || !this.isPlaying || this.isPaused) return;
          if (!res.ok) {
            let errMsg = '';
            try {
              const j = await res.json();
              errMsg = String(j?.message || '').slice(0, 120);
            } catch {}
            if (errMsg) this.audioErrorMessage = errMsg;
            this._handleAudioFailure(reqId);
            return;
          }
          const blob = await res.blob();
          if (reqId !== this.currentRequestId || !this.isPlaying || this.isPaused) return;
          this._revokeActiveBlobUrl();
          this._activeBlobUrl = URL.createObjectURL(blob);
          this.audioEl.src = this._activeBlobUrl;
        } else {
          this._revokeActiveBlobUrl();
          this.audioEl.src = url;
        }
        this.audioEl.dataset.audioUrl = url;
      } else {
        if (this.audioEl.readyState >= 1 && Number.isFinite(this.audioEl.duration) && this.audioEl.duration > 0.25) {
          const targetSec = Math.min(this.audioEl.duration - 0.05, Math.max(0, startFrac * this.audioEl.duration));
          try {
            this.audioEl.currentTime = targetSec;
          } catch {}
        }
      }
      this._applyPlaybackRateToElement();

      const playPromise = this.audioEl.play();
      if (playPromise && typeof playPromise.then === 'function') {
        await playPromise;
      }

      const nowUnfocused =
        typeof document !== 'undefined' &&
        (document.hidden || (typeof document.hasFocus === 'function' && !document.hasFocus()));
      if (
        reqId !== this.currentRequestId ||
        !this.isPlaying ||
        this.isPaused ||
        !this.hasUserStarted ||
        this.muted ||
        nowUnfocused
      ) {
        try {
          this.audioEl.pause();
        } catch {
          // Ignore
        }
        return;
      }

      if (startFrac > 0.005 && Number.isFinite(this.audioEl.duration) && this.audioEl.duration > 0.25) {
        const desiredSec = Math.min(this.audioEl.duration - 0.05, Math.max(0, startFrac * this.audioEl.duration));
        if (Math.abs((this.audioEl.currentTime || 0) - desiredSec) > 0.25) {
          try {
            this.audioEl.currentTime = desiredSec;
          } catch {}
        }
      }

      this.unlocked = true;
      this.isLoadingRealAudio = false;
      this._clearLoadWaitTimer();
      this.usingRealAudio = true;
      this.audioError = false;
      this.retrying = false;
      this._pendingSeekFrac = startFrac;
      this._pendingSeekTimeSec = null;
      this._clearRetryTimer();
      this._clearFallbackTimer();
      // Safety timer driven by REAL `<audio>` duration when available (never cuts off mid-piece!)
      const knownDurMs =
        this.audioEl && Number.isFinite(this.audioEl.duration) && this.audioEl.duration > 0.5
          ? Math.round((this.audioEl.duration - Math.max(0, this.audioEl.currentTime || 0)) * 1000)
          : Math.max(this.shotDurationMs, 38000);
      const safetyMs = Math.max(Math.round(knownDurMs / Math.max(0.25, this.playbackSpeed || 1)) + 8000, 14000);
      this._scheduleRealSafetyTimer(reqId, safetyMs);
      if (typeof this.onAudioReadyCb === 'function') {
        const cb = this.onAudioReadyCb;
        this.onAudioReadyCb = null;
        try { cb({ articleId, durationSec: this.getRealDurationSec() }); } catch {}
      }
      this.onStateChange(this.getStatus());
    } catch (err) {
      if (reqId !== this.currentRequestId || !this.hasUserStarted || this.isPaused) return;
      const name = String(err?.name || '');
      if (name === 'NotAllowedError') {
        this.unlocked = false;
        this._enterFallbackTiming();
        this.onStateChange(this.getStatus());
      } else if (name === 'AbortError') {
        // Rapid swipe aborted previous track — do NOT show error!
        return;
      } else {
        this._handleAudioFailure(reqId);
      }
    }
  }

  playShot({
    articleId,
    shotId,
    nextShotId = null,
    durationSec = 5.0,
    startFrac = 0,
    voiceName = '',
    strictVoice = false,
    level = 'normal',
    onEnded
  } = {}) {
    this.stop();

    this.currentRequestId += 1;
    const reqId = this.currentRequestId;
    this.currentArticleId = articleId || '';
    this.currentShotId = shotId || '';
    this.currentVoiceName = voiceName || '';
    this.currentStrictVoice = Boolean(strictVoice && voiceName);
    this.currentLevel = normalizeExplanationLevel(level);
    this.audioErrorMessage = '';
    this.shotDurationMs = Math.max(1400, Math.round(Number(durationSec || 3.2) * 1000));
    const safeFrac = Math.min(0.95, Math.max(0, Number(startFrac) || 0));
    this._pendingSeekFrac = safeFrac;
    this._pendingSeekTimeSec = null;
    this._seekLockUntil = 0;
    this.elapsedMs = Math.round(safeFrac * this.shotDurationMs);
    this.lastTickAt = performance.now();
    this.isPlaying = true;
    this.usingRealAudio = false;
    this.isLoadingRealAudio = false;
    this.audioError = false;
    this.retrying = false;
    this.onEnded = typeof onEnded === 'function' ? onEnded : null;

    if (nextShotId && articleId && !this.muted) {
      this.preloadShot(articleId, nextShotId, voiceName, this.currentStrictVoice, this.currentLevel);
    }

    // STRICT COLD-START RULE: nothing sounds or auto-advances until first explicit tap!
    if (!this.hasUserStarted) {
      this.isPaused = true;
      this.onStateChange(this.getStatus());
      return;
    }

    this.isPaused = false;
    if (this.muted || !articleId || !shotId) {
      this._scheduleFallbackRemaining();
      return;
    }

    // Hold progress steady while buffering real Gemini WAV so second 0 NEVER jumps or cuts!
    this.isLoadingRealAudio = true;
    this._clearLoadWaitTimer();
    this._loadWaitTimerId = setTimeout(() => {
      if (reqId !== this.currentRequestId || !this.isPlaying || this.isPaused || this.usingRealAudio) return;
      this.isLoadingRealAudio = false;
      this.lastTickAt = performance.now();
      this._scheduleFallbackRemaining();
    }, 2400);
    this._tryPlayMp3(
      articleId,
      shotId,
      reqId,
      safeFrac,
      false,
      voiceName,
      this.currentStrictVoice,
      this.currentLevel
    );
  }

  preloadArticleFull(articleId, voiceName = '', strictVoice = false, level = 'normal') {
    this.preloadShot(articleId, 'full', voiceName, strictVoice, level);
  }

  getRealDurationSec() {
    if (this.audioEl && Number.isFinite(this.audioEl.duration) && this.audioEl.duration > 0.25) {
      return this.audioEl.duration;
    }
    return 0;
  }

  getCurrentTimeSec() {
    if (this.isLoadingRealAudio && !this.usingRealAudio) {
      return this._pendingSeekTimeSec !== null ? this._pendingSeekTimeSec : Math.max(0, this.elapsedMs / 1000);
    }
    if (
      this._pendingSeekTimeSec !== null &&
      (this._seekLockUntil > performance.now() || Boolean(this.audioEl?.seeking))
    ) {
      return Math.max(0, this._pendingSeekTimeSec);
    }
    if (this.usingRealAudio && this.audioEl && Number.isFinite(this.audioEl.currentTime)) {
      return Math.max(0, this.audioEl.currentTime);
    }
    const currentElapsed = this.isPaused
      ? this.elapsedMs
      : this.elapsedMs + Math.max(0, performance.now() - this.lastTickAt) * (this.playbackSpeed || 1);
    return Math.max(0, currentElapsed / 1000);
  }

  seekToTimeSec(sec) {
    const t = Math.max(0, Number(sec) || 0);
    const dur = this.getRealDurationSec() || (this.shotDurationMs / 1000) || 1;
    const f = Math.min(0.995, Math.max(0, t / Math.max(0.25, dur)));
    this._pendingSeekFrac = f;
    this._pendingSeekTimeSec = t;
    this._seekLockUntil = performance.now() + 450;
    this.elapsedMs = Math.round(t * 1000);
    this.lastTickAt = performance.now();
    if (this.audioEl && this.usingRealAudio && Number.isFinite(this.audioEl.duration) && this.audioEl.duration > 0.25) {
      const clampedSec = Math.min(this.audioEl.duration - 0.05, Math.max(0, t));
      try {
        this.audioEl.currentTime = clampedSec;
      } catch {
        // Ignore seek errors while loading
      }
      if (!this.isPaused) {
        const remMs = Math.max(0, (this.audioEl.duration - clampedSec) * 1000);
        const safetyMs = Math.max(Math.round(remMs / Math.max(0.25, this.playbackSpeed || 1)) + 8000, 12000);
        this._scheduleRealSafetyTimer(this.currentRequestId, safetyMs);
      }
    } else if (this.isPlaying && !this.isPaused) {
      this._scheduleFallbackRemaining();
    }
  }

  playFullArticle({
    articleId,
    totalDurationSec = 14.0,
    startFrac = 0,
    voiceName = '',
    strictVoice = false,
    level = 'normal',
    onEnded,
    onAudioReady
  } = {}) {
    this.onAudioReadyCb = typeof onAudioReady === 'function' ? onAudioReady : null;
    this.playShot({
      articleId,
      shotId: 'full',
      nextShotId: null,
      durationSec: Math.max(4, Number(totalDurationSec) || 14),
      startFrac,
      voiceName,
      strictVoice,
      level,
      onEnded
    });
  }

  pause() {
    if (!this.isPlaying || this.isPaused) return;
    this.isPaused = true;
    this.isLoadingRealAudio = false;
    this._clearLoadWaitTimer();
    this.elapsedMs += Math.max(0, performance.now() - this.lastTickAt) * (this.playbackSpeed || 1);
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

  seekAndPlay({ frac = 0, timeSec = null, resume = true } = {}) {
    const dur = this.getRealDurationSec() || (this.shotDurationMs / 1000) || 1;
    const targetSec =
      timeSec !== null && Number.isFinite(Number(timeSec))
        ? Math.max(0, Math.min(Math.max(0.25, dur - 0.05), Number(timeSec)))
        : Math.max(0, Math.min(0.995, Number(frac) || 0)) * Math.max(0.25, dur);
    const targetFrac = Math.min(0.995, Math.max(0, targetSec / Math.max(0.25, dur)));

    this._pendingSeekFrac = targetFrac;
    this._pendingSeekTimeSec = targetSec;
    this._seekLockUntil = performance.now() + 450;
    this.elapsedMs = Math.round(targetSec * 1000);
    this.lastTickAt = performance.now();
    this._clearFallbackTimer();

    if (this.usingRealAudio && this.audioEl && Number.isFinite(this.audioEl.duration) && this.audioEl.duration > 0.25) {
      const clampedSec = Math.min(this.audioEl.duration - 0.05, Math.max(0, targetSec));
      try {
        this.audioEl.currentTime = clampedSec;
      } catch {
        // Ignore seek errors while metadata loads
      }
      if (resume) {
        if (!this.hasUserStarted) this.confirmUserStart();
        this.isPaused = false;
        this.audioEl.play().catch(() => {
          this._handleAudioFailure(this.currentRequestId);
        });
        const remMs = Math.max(0, (this.audioEl.duration - clampedSec) * 1000);
        const safetyMs = Math.max(Math.round(remMs / Math.max(0.25, this.playbackSpeed || 1)) + 8000, 12000);
        this._scheduleRealSafetyTimer(this.currentRequestId, safetyMs);
      } else {
        this.isPaused = true;
        try {
          this.audioEl.pause();
        } catch {}
      }
    } else {
      if (this.audioError || this.muted) {
        this.isLoadingRealAudio = false;
        this._clearLoadWaitTimer();
      }
      this.isPaused = !resume;
      this.lastTickAt = performance.now();
      if (resume) {
        if (!this.hasUserStarted) this.confirmUserStart();
        if (this.audioError || this.muted || !this.currentArticleId || !this.currentShotId) {
          this._scheduleFallbackRemaining();
        } else if (!this.isLoadingRealAudio) {
          const reqId = this.currentRequestId;
          this.isLoadingRealAudio = true;
          this._clearLoadWaitTimer();
          this._loadWaitTimerId = setTimeout(() => {
            if (reqId !== this.currentRequestId || !this.isPlaying || this.isPaused || this.usingRealAudio) return;
            this.isLoadingRealAudio = false;
            this.lastTickAt = performance.now();
            this._scheduleFallbackRemaining();
          }, 2400);
          this._tryPlayMp3(
            this.currentArticleId,
            this.currentShotId,
            reqId,
            targetFrac,
            false,
            this.currentVoiceName,
            this.currentStrictVoice,
            this.currentLevel
          );
        }
      }
    }
    this.onStateChange(this.getStatus());
  }

  resume() {
    if (!this.isPlaying || !this.isPaused) return;
    if (!this.hasUserStarted) this.confirmUserStart();
    this.isPaused = false;
    this.lastTickAt = performance.now();

    if (this.audioEl && this.usingRealAudio && !this.muted) {
      if (this._pendingSeekTimeSec !== null && Number.isFinite(this.audioEl.duration) && this.audioEl.duration > 0.25) {
        try {
          this.audioEl.currentTime = Math.min(this.audioEl.duration - 0.05, Math.max(0, this._pendingSeekTimeSec));
        } catch {}
      }
      this.audioEl.play().catch(() => {
        this._handleAudioFailure(this.currentRequestId);
      });
      if (Number.isFinite(this.audioEl.duration) && this.audioEl.duration > 0.25) {
        const remMs = Math.max(0, (this.audioEl.duration - (this.audioEl.currentTime || 0)) * 1000);
        const safetyMs = Math.max(Math.round(remMs / Math.max(0.25, this.playbackSpeed || 1)) + 8000, 12000);
        this._scheduleRealSafetyTimer(this.currentRequestId, safetyMs);
      }
    } else if (!this.audioError && !this.muted && this.currentArticleId && this.currentShotId) {
      const resumeReqId = this.currentRequestId;
      const resumeFrac = this.getProgress();
      this.isLoadingRealAudio = true;
      this._clearLoadWaitTimer();
      this._loadWaitTimerId = setTimeout(() => {
        if (resumeReqId !== this.currentRequestId || !this.isPlaying || this.isPaused || this.usingRealAudio) return;
        this.isLoadingRealAudio = false;
        this.lastTickAt = performance.now();
        this._scheduleFallbackRemaining();
      }, 2400);
      this._tryPlayMp3(
        this.currentArticleId,
        this.currentShotId,
        resumeReqId,
        resumeFrac,
        false,
        this.currentVoiceName,
        this.currentStrictVoice,
        this.currentLevel
      );
    } else {
      this.isLoadingRealAudio = false;
      this._clearLoadWaitTimer();
      this._scheduleFallbackRemaining();
    }
    this.onStateChange(this.getStatus());
  }

  stop() {
    this.currentRequestId += 1;
    this.isPlaying = false;
    this.isPaused = false;
    this.usingRealAudio = false;
    this.isLoadingRealAudio = false;
    this._seekLockUntil = 0;
    this._pendingSeekFrac = 0;
    this._pendingSeekTimeSec = null;
    this.audioError = false;
    this.retrying = false;
    this.onEnded = null;
    this._clearFallbackTimer();
    this._clearRetryTimer();
    this._clearLoadWaitTimer();
    if (this.audioEl) {
      try {
        this.audioEl.pause();
        this.audioEl.currentTime = 0;
        this.audioEl.removeAttribute('src');
        delete this.audioEl.dataset.audioUrl;
        this._revokeActiveBlobUrl();
        this.audioEl.load();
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
    if (this.isLoadingRealAudio && !this.usingRealAudio) {
      return this._pendingSeekFrac;
    }
    if (this._seekLockUntil > performance.now() || Boolean(this.audioEl?.seeking)) {
      return this._pendingSeekFrac;
    }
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
      : this.elapsedMs + Math.max(0, performance.now() - this.lastTickAt) * (this.playbackSpeed || 1);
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
