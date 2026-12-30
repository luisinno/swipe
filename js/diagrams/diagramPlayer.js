/* ==========================================================================
   Swipe v7 — Animated 2D Diagram Video Player (`diagramPlayer.js`)
   - Orchestrates `DiagramEngine` (SVG 2D) + `StoryAudioEngine` (real MP3 via
     `/api/audio/:articleId/:sceneId?v=4`, ZERO `speechSynthesis`!)
   - Word-by-word coral subtitles, single thin progress line, keyword-synced
     element pulse, soft SFX & gentle auto-ducked background music bed
   - Supports preloading next scene AND next feed article seamlessly
   ========================================================================== */

import { DiagramEngine, renderPreviewDiagram } from './diagramEngine.js?v=13.3';
import { AUDIO_CACHE_VERSION, StoryAudioEngine } from '../story/audioEngine.js?v=14.3';
import { normalizeExplanationLevel } from '../utils.js?v=14.3';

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

function buildSubtitleChunks(wordTimeline, maxCharsPerChunk = 58, maxWordsPerChunk = 10) {
  if (!Array.isArray(wordTimeline) || !wordTimeline.length) return [];
  const chunks = [];
  let startIdx = 0;
  let charCount = 0;
  let wordCount = 0;

  for (let i = 0; i < wordTimeline.length; i += 1) {
    const txt = String(wordTimeline[i]?.text || '');
    const addedChars = (wordCount > 0 ? 1 : 0) + txt.length;
    if (wordCount > 0 && (charCount + addedChars > maxCharsPerChunk || wordCount >= maxWordsPerChunk)) {
      chunks.push({ startIdx, endIdx: i });
      startIdx = i;
      charCount = txt.length;
      wordCount = 1;
    } else {
      charCount += addedChars;
      wordCount += 1;
    }
    const isLast = i === wordTimeline.length - 1;
    const isPunctBreak = !isLast && /[.,;:?!…]$/.test(txt) && charCount >= 32;
    if (isPunctBreak) {
      chunks.push({ startIdx, endIdx: i + 1 });
      startIdx = i + 1;
      charCount = 0;
      wordCount = 0;
    }
  }
  if (startIdx < wordTimeline.length) {
    chunks.push({ startIdx, endIdx: wordTimeline.length });
  }
  return chunks;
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
    this.activeStrictVoice = false;
    this.activeLevel = 'normal';
    this.scenes = [];
    this.sceneDurations = [];
    this.sceneStartFractions = [];
    this.totalDurationSec = 1;
    this.currentSceneIndex = 0;
    this.isActive = false;
    this.isPaused = false;

    this.wordTimeline = [];
    this.subtitleChunks = [];
    this.activeSubtitleChunkIdx = -1;
    this.wordSpans = [];
    this.realSync = null;
    this.lastActiveWordIdx = -1;
    this.keywordTriggered = false;
    this.rafId = null;
    this.isScrubbing = false;
    this._wasPausedBeforeScrub = false;
    this._lastLocalFrac = 0;
    this._lockedFeedViewport = null;
    this._lastScrubFrac = 0;
    this._scrubPointerId = null;
    this.baseSpeed = 1;
    this.holdSpeedActive = false;
    this.sceneEndFractions = [];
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

  getEffectiveSpeed() {
    if (this.holdSpeedActive) {
      return this.baseSpeed >= 2 ? Math.min(5, Math.round(this.baseSpeed * 2 * 4) / 4) : 2;
    }
    return Math.min(5, Math.max(0.25, Number(this.baseSpeed) || 1));
  }

  _formatSpeedBadge(speed) {
    const num = Number(speed) || 1;
    return `${String(num % 1 === 0 ? num.toFixed(0) : num.toFixed(2).replace(/0$/, '')).replace('.', ',')}×`;
  }

  _applyEffectiveSpeed() {
    const eff = this.getEffectiveSpeed();
    this.audio.setPlaybackSpeed(eff);
    this.engine.setPlaybackSpeed(eff);
    if (this.activeCard) {
      const badge = this.activeCard.querySelector('.speed-hold-badge');
      if (badge) {
        if (this.holdSpeedActive) {
          badge.textContent = `${this._formatSpeedBadge(eff)} ▶▶`;
          badge.hidden = false;
        } else {
          badge.hidden = true;
        }
      }
    }
  }

  setBaseSpeed(speed) {
    this.baseSpeed = Math.min(5, Math.max(0.25, Number(speed) || 1));
    this._applyEffectiveSpeed();
  }

  setHoldSpeedActive(active) {
    const next = Boolean(active);
    if (next === this.holdSpeedActive) return;
    this.holdSpeedActive = next;
    this._applyEffectiveSpeed();
  }

  preloadNextArticle(nextItem, voiceOverride = '', strictVoice = false, level = this.activeLevel) {
    const scenes = nextItem?.explainer?.scenes;
    if (!nextItem?.id || !Array.isArray(scenes) || !scenes.length) return;
    const v = voiceOverride || nextItem.voice_name || '';
    this.audio.preloadArticleFull(nextItem.id, v, strictVoice, normalizeExplanationLevel(level));
  }

  _syncMatchesCurrent(syncObj, voiceName = this.activeVoiceName, level = this.activeLevel) {
    if (
      !syncObj ||
      !Array.isArray(syncObj.words) ||
      syncObj.words.length === 0 ||
      !Array.isArray(syncObj.scenes) ||
      syncObj.scenes.length === 0
    ) {
      return false;
    }
    const cleanLevel = normalizeExplanationLevel(level);
    const expectedVersion =
      cleanLevel === 'normal' ? AUDIO_CACHE_VERSION : `${AUDIO_CACHE_VERSION}:${cleanLevel}`;
    const voiceOk = !voiceName || String(syncObj.voice_name || '') === String(voiceName);
    const syncVer = String(syncObj.audio_version || '');
    const inferredLevel = syncObj.level
      ? normalizeExplanationLevel(syncObj.level)
      : syncVer.includes(':')
        ? normalizeExplanationLevel(syncVer.split(':')[1])
        : 'normal';
    const levelOk = inferredLevel === cleanLevel;
    const versionOk =
      syncVer === expectedVersion ||
      (syncVer === AUDIO_CACHE_VERSION && (cleanLevel === 'normal' || Boolean(syncObj.level && levelOk)));
    return voiceOk && levelOk && versionOk;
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

  mount(
    cardEl,
    item,
    {
      startSceneIndex = 0,
      nextItem = null,
      voiceOverride = '',
      strictVoice = false,
      level = 'normal',
      onTapBackground
    } = {}
  ) {
    this.unmount();
    const explainer = item?.explainer;
    if (!cardEl || !explainer?.scenes?.length) return false;

    const stage = cardEl.querySelector('.diagram-2d-stage');
    if (!stage) return false;

    this.activeCard = cardEl;
    this.activeItem = item;
    this.activeVoiceName = voiceOverride || item.voice_name || '';
    this.activeStrictVoice = Boolean(strictVoice && voiceOverride);
    this.activeLevel = normalizeExplanationLevel(level || item.explanation_level || explainer.level || 'normal');
    this.scenes = explainer.scenes;
    this.realSync = null;
    const syncMatchesActive = this._syncMatchesCurrent(
      item.audio_sync,
      this.activeVoiceName,
      this.activeLevel
    );
    if (syncMatchesActive) {
      this._setRealSyncState(item.audio_sync);
    } else {
      const sceneWeights = this.scenes.map((s) => {
        const text = String(s.voice_text || s.subtitle || '').trim();
        const words = text.split(/\s+/).filter(Boolean);
        const wSum = words.reduce((sum, w) => {
          const len = w.replace(/[^a-záéíóúüñ0-9]/gi, '').length;
          return sum + Math.max(2.0, len * 0.65 + 1.3) + (/[.,;:?!…]$/.test(w) ? 2.1 : 0);
        }, 0);
        return Math.max(12, wSum);
      });
      const totalW = sceneWeights.reduce((a, b) => a + b, 0) || 1;
      this.sceneDurations = this.scenes.map((s) => Math.max(2.4, Number(s.duration) || 3.6));
      this.totalDurationSec = this.sceneDurations.reduce((a, b) => a + b, 0) || 14;
      let acc = 0;
      this.sceneStartFractions = [];
      this.sceneEndFractions = [];
      sceneWeights.forEach((w) => {
        this.sceneStartFractions.push(acc / totalW);
        acc += w;
        this.sceneEndFractions.push(acc / totalW);
      });
    }

    stage.hidden = false;
    const ok = this.engine.mount(stage, explainer, {
      initialRender: false,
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
    this.currentSceneIndex = -1;
    this._lastLocalFrac = 0;
    const isTekia = explainer.style === 'tekia-short';
    const awaitingTap = !this.audio.hasUserStarted;
    this.isPaused = awaitingTap;
    cardEl.classList.add('is-diagram-2d-active');
    cardEl.classList.toggle('is-tekia-short', isTekia);
    document.body.classList.toggle('is-tekia-stage-active', isTekia);
    cardEl.classList.toggle('is-awaiting-play', awaitingTap);
    cardEl.classList.toggle('is-paused', awaitingTap);
    if (awaitingTap) {
      cardEl.setAttribute('data-paused', 'true');
      const lbl = cardEl.querySelector('.card-play-overlay__label');
      if (lbl) lbl.textContent = 'Tocar para reproducir';
    }
    this._bindScrubBar(cardEl);
    this._applyEffectiveSpeed();
    this._updateAudioHintUI(this.audio.getStatus());
    if (!awaitingTap) {
      this.audio.startBgBed();
    }

    if (nextItem) {
      this.preloadNextArticle(nextItem, voiceOverride, this.activeStrictVoice, this.activeLevel);
    }

    const boundedStart = Math.max(0, Math.min(this.scenes.length - 1, Number(startSceneIndex) || 0));
    const startTotalFrac = this.sceneStartFractions[boundedStart] || 0;
    this._showSceneVisual(boundedStart, {
      stayPaused: awaitingTap,
      startLocalFrac: 0,
      forceRender: true,
      isColdStart: awaitingTap
    });
    this._setProgress(startTotalFrac);
    const mountedArtId = this.activeItem?.id;
    const mountedLevel = this.activeLevel;
    this.audio.playFullArticle({
      articleId: mountedArtId,
      totalDurationSec: this.totalDurationSec,
      startFrac: startTotalFrac,
      voiceName: this.activeVoiceName,
      strictVoice: this.activeStrictVoice,
      level: mountedLevel,
      onAudioReady: () => {
        if (!this.isActive || this.activeItem?.id !== mountedArtId || this.activeLevel !== mountedLevel) return;
        const needVoiceSync = !this._syncMatchesCurrent(
          this.realSync,
          this.activeVoiceName,
          mountedLevel
        );
        if (needVoiceSync) this._fetchRealAudioSync(mountedArtId, this.activeVoiceName, mountedLevel);
      },
      onEnded: () => {
        if (!this.isActive || this.isPaused || this.isScrubbing) return;
        this._setProgress(1);
        this.goToScene(0, { skipSfx: true });
      }
    });
    this.rafId = requestAnimationFrame(this._tick);
    return true;
  }

  _setRealSyncState(syncData) {
    if (!syncData || !Array.isArray(syncData.scenes) || !Array.isArray(syncData.words) || !syncData.words.length) return false;
    const dur = Math.max(0.5, Number(syncData.duration_sec) || this.totalDurationSec || 14);
    this.realSync = syncData;
    this.totalDurationSec = dur;
    this.sceneStartFractions = syncData.scenes.map((sc) => Math.max(0, Math.min(0.999, Number(sc.start || 0) / dur)));
    this.sceneEndFractions = syncData.scenes.map((sc) => Math.max(0.01, Math.min(1, Number(sc.end || dur) / dur)));
    this.sceneDurations = syncData.scenes.map((sc) => Math.max(0.4, Number(sc.end || dur) - Number(sc.start || 0)));
    return true;
  }

  async _fetchRealAudioSync(articleId, voiceName = '', level = this.activeLevel) {
    if (!articleId) return;
    const targetVoice = voiceName || this.activeVoiceName || '';
    const targetLevel = normalizeExplanationLevel(level);
    try {
      const qs = new URLSearchParams({ v: AUDIO_CACHE_VERSION, level: targetLevel });
      if (targetVoice) qs.set('voice', targetVoice);
      const res = await fetch(`/api/audio/${encodeURIComponent(articleId)}/sync?${qs.toString()}`, { cache: 'no-store' });
      if (!res.ok) return;
      const data = await res.json().catch(() => null);
      if (!data?.synced || !this.isActive || this.activeItem?.id !== articleId) return;
      if (targetVoice && this.activeVoiceName && targetVoice !== this.activeVoiceName) return;
      if (this.activeLevel !== targetLevel) return;
      const enrichedSync = {
        ...data,
        level: normalizeExplanationLevel(data.level || targetLevel),
        audio_version:
          data.audio_version ||
          (targetLevel === 'normal' ? AUDIO_CACHE_VERSION : `${AUDIO_CACHE_VERSION}:${targetLevel}`)
      };
      if (this._setRealSyncState(enrichedSync)) {
        if (this.activeItem) {
          this.activeItem.audio_sync = enrichedSync;
          if (this.activeItem._levelVariants?.[targetLevel]) {
            this.activeItem._levelVariants[targetLevel].audio_sync = enrichedSync;
          }
        }
        const curSc = this.scenes[this.currentSceneIndex];
        if (curSc) {
          this._renderSubtitle(curSc, this.currentSceneIndex);
          this.engine.prepareVoiceTimeline(this.wordTimeline, curSc);
        }
        this._updateAudioHintUI(this.audio.getStatus());
      }
    } catch {
      // Non-fatal
    }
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
        : status.audioErrorMessage || 'Audio no disponible · Toca para reintentar';
      pill.classList.add('is-error');
    } else if (!status.hasUserStarted) {
      // Cold-start Play overlay is already displayed cleanly — no duplicate pill
      pill.hidden = true;
    } else if (!status.unlocked) {
      pill.hidden = false;
      pill.textContent = 'Toca para activar voz natural';
    } else if (this.isActive && !this.realSync) {
      pill.hidden = false;
      pill.textContent = 'En cola de sincronización voz-subtítulos';
    } else {
      pill.hidden = true;
    }
  }

  _setViewportScrollLock(locked) {
    if (locked) {
      const vp = this.activeCard?.closest('.feed-viewport');
      if (vp) {
        this._lockedFeedViewport = vp;
        vp.style.overflowY = 'hidden';
      }
    } else if (this._lockedFeedViewport) {
      this._lockedFeedViewport.style.overflowY = '';
      this._lockedFeedViewport = null;
    }
  }

  _unbindScrubBar() {
    this._setViewportScrollLock(false);
    this.engine.setScrubbing(false);
    if (this._scrubBarEl && this._scrubHandlers) {
      const el = this._scrubBarEl;
      el.removeEventListener('pointerdown', this._scrubHandlers.down);
      el.removeEventListener('pointermove', this._scrubHandlers.move);
      el.removeEventListener('pointerup', this._scrubHandlers.up);
      el.removeEventListener('pointercancel', this._scrubHandlers.cancel);
      el.removeEventListener('touchstart', this._scrubHandlers.touchBlock);
      el.removeEventListener('touchmove', this._scrubHandlers.touchBlock);
      el.removeEventListener('click', this._scrubHandlers.click);
      el.classList.remove('is-scrubbing');
    }
    this._scrubBarEl = null;
    this._scrubHandlers = null;
    this._scrubPointerId = null;
    this.isScrubbing = false;
  }

  _mapFractionToScene(totalFrac) {
    const f = Math.min(0.999, Math.max(0, Number(totalFrac) || 0));
    let targetIdx = 0;
    for (let i = 0; i < this.sceneStartFractions.length; i += 1) {
      if (f >= this.sceneStartFractions[i]) targetIdx = i;
    }
    const start = this.sceneStartFractions[targetIdx] || 0;
    const end = this.sceneEndFractions[targetIdx] || 1;
    const weight = Math.max(0.001, end - start);
    const localFrac = Math.min(0.995, Math.max(0, (f - start) / weight));
    return { sceneIndex: targetIdx, localFrac };
  }

  _showSceneVisual(
    sceneIndex,
    { stayPaused = false, startLocalFrac = 0, forceRender = true, realTimeSec = null, isColdStart = false, instant = false } = {}
  ) {
    const bounded = Math.max(0, Math.min(this.scenes.length - 1, sceneIndex));
    const sameScene = bounded === this.currentSceneIndex && !forceRender && Boolean(this.engine.svg);
    this.currentSceneIndex = bounded;
    this.keywordTriggered = startLocalFrac >= 0.56;
    this._lastLocalFrac = Math.max(0, startLocalFrac);
    const scene = this.scenes[bounded];
    if (!scene) return;
    this.engine.setPaused(stayPaused);
    if (!sameScene) {
      this.engine.renderScene(scene, bounded, { instant });
      this._renderSubtitle(scene, bounded);
      this.engine.prepareVoiceTimeline(this.wordTimeline, scene);
      this.onSceneChange(bounded, scene);
    }
    const visualProg = isColdStart && stayPaused ? 0.85 : Math.max(0, startLocalFrac);
    this.engine.syncToProgress(visualProg, { allowRewind: true, instant });
    if (this.wordTimeline.length > 0) {
      this._highlightWordAtProgress(Math.max(0, startLocalFrac), realTimeSec);
    }
  }

  _mapFracToSyncOrFraction(frac) {
    const f = Math.min(0.999, Math.max(0, Number(frac) || 0));
    if (this.realSync?.scenes?.length) {
      const exactSec = f * Math.max(0.5, this.totalDurationSec);
      let idx = 0;
      for (let i = 0; i < this.realSync.scenes.length; i += 1) {
        if (exactSec >= Number(this.realSync.scenes[i].start || 0)) idx = i;
      }
      const sc = this.realSync.scenes[idx];
      const scStart = Number(sc.start || 0);
      const scSpan = Math.max(0.1, Number(sc.end || this.totalDurationSec) - scStart);
      const localFrac = Math.min(0.995, Math.max(0, (exactSec - scStart) / scSpan));
      return { sceneIndex: idx, localFrac, exactSec };
    }
    const { sceneIndex, localFrac } = this._mapFractionToScene(f);
    return { sceneIndex, localFrac, exactSec: f * Math.max(0.5, this.totalDurationSec) };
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
      const { sceneIndex, localFrac, exactSec } = this._mapFracToSyncOrFraction(frac);
      if (sceneIndex !== this.currentSceneIndex && this.scenes[sceneIndex]) {
        this._showSceneVisual(sceneIndex, {
          stayPaused: true,
          startLocalFrac: localFrac,
          forceRender: true,
          realTimeSec: this.realSync ? exactSec : null,
          isColdStart: false,
          instant: true
        });
      } else {
        this._lastLocalFrac = localFrac;
        this.engine.syncToProgress(localFrac, { allowRewind: true, instant: true });
        this._highlightWordAtProgress(localFrac, this.realSync ? exactSec : null);
      }
    };

    const down = (ev) => {
      if (!this.isActive) return;
      ev.stopPropagation();
      ev.preventDefault();
      if (this._scrubPointerId !== null && ev.pointerId !== this._scrubPointerId) return;
      this.isScrubbing = true;
      this._scrubPointerId = ev.pointerId;
      this._wasPausedBeforeScrub = this.isPaused;
      this._setViewportScrollLock(true);
      this.engine.setScrubbing(true);
      bar.classList.add('is-scrubbing');
      if (bar.setPointerCapture) {
        try { bar.setPointerCapture(ev.pointerId); } catch {}
      }
      this.audio.pause();
      const frac = getFracFromEvent(ev);
      this._lastScrubFrac = frac;
      previewAtFrac(frac);
    };

    const move = (ev) => {
      if (!this.isScrubbing || (this._scrubPointerId !== null && ev.pointerId !== this._scrubPointerId)) return;
      ev.stopPropagation();
      ev.preventDefault();
      const frac = getFracFromEvent(ev);
      this._lastScrubFrac = frac;
      previewAtFrac(frac);
    };

    const finishScrub = (ev, useLastFrac = false) => {
      if (!this.isScrubbing || (this._scrubPointerId !== null && ev.pointerId !== this._scrubPointerId)) return;
      ev.stopPropagation();
      ev.preventDefault();
      this.isScrubbing = false;
      this._scrubPointerId = null;
      bar.classList.remove('is-scrubbing');
      this._setViewportScrollLock(false);
      this.engine.setScrubbing(false);
      if (bar.releasePointerCapture) {
        try { bar.releasePointerCapture(ev.pointerId); } catch {}
      }
      const frac = useLastFrac ? this._lastScrubFrac : getFracFromEvent(ev);
      this._lastScrubFrac = frac;
      const { sceneIndex, localFrac, exactSec } = this._mapFracToSyncOrFraction(frac);
      this.goToScene(sceneIndex, {
        startFrac: localFrac,
        skipSfx: true,
        targetSec: this.realSync ? exactSec : null,
        respectColdStart: this._wasPausedBeforeScrub && !this.audio.hasUserStarted
      });
    };

    const up = (ev) => finishScrub(ev, false);
    const cancel = (ev) => finishScrub(ev, true);

    const touchBlock = (ev) => {
      if (!this.isActive) return;
      ev.preventDefault();
      ev.stopPropagation();
    };

    const click = (ev) => {
      ev.stopPropagation();
    };

    bar.addEventListener('pointerdown', down);
    bar.addEventListener('pointermove', move);
    bar.addEventListener('pointerup', up);
    bar.addEventListener('pointercancel', cancel);
    bar.addEventListener('touchstart', touchBlock, { passive: false });
    bar.addEventListener('touchmove', touchBlock, { passive: false });
    bar.addEventListener('click', click);
    this._scrubBarEl = bar;
    this._scrubHandlers = { down, move, up, cancel, touchBlock, click };
  }

  _highlightWordAtProgress(prog, realTimeSec = null) {
    if (!this.wordTimeline.length) return -1;
    // Honest sync: when real word timestamps are not ready yet, never fake karaoke highlighting
    if (!this.realSync || !this.wordTimeline[0]?.isRealSec) {
      if (this.activeSubtitleChunkIdx !== 0) {
        this._renderSubtitleChunk(0);
      }
      return -1;
    }
    let activeIdx = 0;
    if (realTimeSec !== null && this.wordTimeline[0]?.isRealSec) {
      // Exact word-level timestamp lookup from actual Gemini WAV alignment!
      const t = realTimeSec + 0.04;
      activeIdx = 0;
      for (let i = 0; i < this.wordTimeline.length; i += 1) {
        if (t >= this.wordTimeline[i].s) {
          activeIdx = i;
        } else {
          break;
        }
      }
    } else {
      activeIdx = this.wordTimeline.length - 1;
      for (let i = 0; i < this.wordTimeline.length; i += 1) {
        if (prog <= this.wordTimeline[i].end) {
          activeIdx = i;
          break;
        }
      }
    }

    const targetChunk = this.wordTimeline[activeIdx]?.chunkIdx ?? 0;
    if (targetChunk !== this.activeSubtitleChunkIdx) {
      this._renderSubtitleChunk(targetChunk);
      this.lastActiveWordIdx = -1;
    }

    if (activeIdx !== this.lastActiveWordIdx) {
      this.lastActiveWordIdx = activeIdx;
      this.wordSpans.forEach((entry) => {
        entry.el.classList.toggle('is-active-word', entry.globalIdx === activeIdx);
        entry.el.classList.toggle('is-spoken-word', entry.globalIdx < activeIdx);
      });
    }
    return activeIdx;
  }

  goToScene(sceneIndex, { startFrac = 0, skipSfx = false, respectColdStart = false, targetSec = null } = {}) {
    if (!this.isActive || !this.scenes.length) return;
    const bounded = Math.max(0, Math.min(this.scenes.length - 1, sceneIndex));
    const stayPaused = respectColdStart && !this.audio.hasUserStarted;
    if (!stayPaused && !this.audio.hasUserStarted) {
      this.audio.confirmUserStart();
    }
    this.isPaused = stayPaused;

    if (!stayPaused) {
      this.activeCard?.classList.remove('is-paused', 'is-awaiting-play');
      this.activeCard?.removeAttribute('data-paused');
    }

    const startTotal = this.sceneStartFractions[bounded] || 0;
    const endTotal = this.sceneEndFractions[bounded] || 1;
    const safeLocalFrac = Math.min(0.99, Math.max(0, Number(startFrac) || 0));
    const targetTotalFrac = Math.min(0.995, Math.max(0, startTotal + safeLocalFrac * (endTotal - startTotal)));
    const exactSec =
      targetSec !== null && Number.isFinite(Number(targetSec))
        ? Math.max(0, Number(targetSec))
        : this.realSync?.scenes?.[bounded]
          ? Number(this.realSync.scenes[bounded].start || 0) +
            safeLocalFrac * Math.max(0.1, Number(this.realSync.scenes[bounded].end || this.totalDurationSec) - Number(this.realSync.scenes[bounded].start || 0))
          : targetTotalFrac * Math.max(0.5, this.totalDurationSec);

    const sameScene = bounded === this.currentSceneIndex && Boolean(this.engine.svg);
    this._showSceneVisual(bounded, {
      stayPaused,
      startLocalFrac: safeLocalFrac,
      forceRender: !sameScene,
      realTimeSec: this.realSync ? exactSec : null
    });
    const barFrac = this.realSync ? Math.min(1, Math.max(0, exactSec / Math.max(0.5, this.totalDurationSec))) : targetTotalFrac;
    this._setProgress(barFrac);

    if (!stayPaused && bounded > 0 && !skipSfx) {
      this.audio.playSfx('whoosh');
    }
    this.audio.setBgDucked(true);

    if (this.audio.isPlaying && this.audio.currentShotId === 'full') {
      this.audio.seekAndPlay({
        frac: barFrac,
        timeSec: this.realSync ? exactSec : null,
        resume: !stayPaused
      });
    } else {
      this.audio.playFullArticle({
        articleId: this.activeItem?.id,
        totalDurationSec: this.totalDurationSec,
        startFrac: barFrac,
        voiceName: this.activeVoiceName,
        strictVoice: this.activeStrictVoice,
        level: this.activeLevel,
        onEnded: () => {
          if (!this.isActive || this.isPaused || this.isScrubbing) return;
          this._setProgress(1);
          this.goToScene(0, { skipSfx: true });
        }
      });
    }

    if (this.isActive && !stayPaused && this.rafId === null) {
      this.rafId = requestAnimationFrame(this._tick);
    }
  }

  nextScene() {
    if (!this.scenes.length) return;
    this.goToScene(this.currentSceneIndex < this.scenes.length - 1 ? this.currentSceneIndex + 1 : 0);
  }

  prevScene() {
    if (!this.scenes.length) return;
    this.goToScene(this.currentSceneIndex > 0 ? this.currentSceneIndex - 1 : 0);
  }

  _renderSubtitleChunk(chunkIdx) {
    if (!this.activeCard || !this.subtitleChunks.length) return;
    const subEl = this.activeCard.querySelector('.acted-subtitle-line');
    const bounded = Math.max(0, Math.min(this.subtitleChunks.length - 1, Number(chunkIdx) || 0));
    const chunk = this.subtitleChunks[bounded];
    this.activeSubtitleChunkIdx = bounded;
    this.wordSpans = [];

    if (!subEl || !chunk) return;
    subEl.replaceChildren();
    const frag = document.createDocumentFragment();
    for (let i = chunk.startIdx; i < chunk.endIdx; i += 1) {
      const entry = this.wordTimeline[i];
      if (!entry) continue;
      if (i > chunk.startIdx) frag.appendChild(document.createTextNode(' '));
      const span = document.createElement('span');
      span.className = 'acted-word';
      span.textContent = entry.text;
      this.wordSpans.push({ el: span, globalIdx: i });
      frag.appendChild(span);
    }
    subEl.appendChild(frag);
  }

  _renderSubtitle(scene, sceneIndex = this.currentSceneIndex) {
    if (!this.activeCard || !scene) return;
    const syncSc = this.realSync?.scenes?.[sceneIndex];
    if (syncSc && Array.isArray(this.realSync?.words) && syncSc.wordEnd > syncSc.wordStart) {
      const scWords = this.realSync.words.slice(syncSc.wordStart, syncSc.wordEnd);
      const scStart = Number(syncSc.start || 0);
      const scSpan = Math.max(0.1, Number(syncSc.end || this.totalDurationSec) - scStart);
      this.wordTimeline = scWords.map((w) => ({
        text: w.t,
        s: Number(w.s || 0),
        e: Number(w.e || w.s || 0),
        start: Math.max(0, (Number(w.s || 0) - scStart) / scSpan),
        end: Math.min(1, (Number(w.e || w.s || 0) - scStart) / scSpan),
        isRealSec: true,
        chunkIdx: 0,
      }));
    } else {
      this.wordTimeline = buildWordTimeline(scene.voice_text || scene.subtitle).map((w) => ({
        ...w,
        chunkIdx: 0,
      }));
    }

    this.subtitleChunks = buildSubtitleChunks(this.wordTimeline);
    this.subtitleChunks.forEach((ch, cIdx) => {
      for (let i = ch.startIdx; i < ch.endIdx; i += 1) {
        if (this.wordTimeline[i]) this.wordTimeline[i].chunkIdx = cIdx;
      }
    });

    this.activeSubtitleChunkIdx = -1;
    this.wordSpans = [];
    this.lastActiveWordIdx = -1;

    if (this.subtitleChunks.length > 0) {
      this._renderSubtitleChunk(0);
    } else {
      const subEl = this.activeCard.querySelector('.acted-subtitle-line');
      if (subEl) subEl.replaceChildren();
    }
    const subElSync = this.activeCard.querySelector('.acted-subtitle-line');
    if (subElSync) {
      subElSync.classList.toggle('is-sync-pending', !this.realSync);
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
    const totalProg = this.audio.getProgress();
    const realTimeSec = this.realSync && this.audio.usingRealAudio ? this.audio.getCurrentTimeSec() : null;
    let sceneIndex = 0;
    let localFrac = 0;

    if (realTimeSec !== null && this.realSync?.scenes?.length) {
      for (let i = 0; i < this.realSync.scenes.length; i += 1) {
        if (realTimeSec >= this.realSync.scenes[i].start) sceneIndex = i;
      }
      const sc = this.realSync.scenes[sceneIndex];
      const scSpan = Math.max(0.1, Number(sc.end) - Number(sc.start));
      localFrac = Math.min(1, Math.max(0, (realTimeSec - Number(sc.start)) / scSpan));
    } else {
      const mapped = this._mapFractionToScene(totalProg);
      sceneIndex = mapped.sceneIndex;
      localFrac = mapped.localFrac;
    }

    if (sceneIndex !== this.currentSceneIndex && !this.isPaused) {
      this._showSceneVisual(sceneIndex, {
        stayPaused: false,
        startLocalFrac: localFrac,
        forceRender: true,
        realTimeSec
      });
      if (sceneIndex > 0) this.audio.playSfx('whoosh');
    }

    const barFrac = realTimeSec !== null ? Math.min(1, Math.max(0, realTimeSec / Math.max(0.5, this.totalDurationSec))) : totalProg;
    this._setProgress(barFrac);
    const didRewind = localFrac < this._lastLocalFrac - 0.02;
    this.engine.syncToProgress(localFrac, { allowRewind: didRewind });
    this._lastLocalFrac = localFrac;

    if (this.wordTimeline.length > 0) {
      const prevIdx = this.lastActiveWordIdx;
      const activeIdx = this._highlightWordAtProgress(localFrac, realTimeSec);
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
      if (curScene && !this.keywordTriggered && localFrac >= 0.56) {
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
    const prevCard = this.activeCard;
    const prevItem = this.activeItem;
    this._unbindScrubBar();
    this.holdSpeedActive = false;
    if (prevCard) {
      const badge = prevCard.querySelector('.speed-hold-badge');
      if (badge) badge.hidden = true;
    }
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    this.audio.stopBgBed();
    this.audio.stop();
    this.engine.unmount();

    if (prevCard) {
      prevCard.classList.remove('is-diagram-2d-active', 'is-awaiting-play');
      if (prevCard.isConnected && prevItem?.explainer?.scenes?.[0]) {
        const stage = prevCard.querySelector('.diagram-2d-stage');
        if (stage) {
          renderPreviewDiagram(prevItem.explainer.scenes[0], stage, prevItem.explainer);
        }
      }
    }
    document.body.classList.remove('is-tekia-stage-active');

    this.activeCard = null;
    this.activeItem = null;
    this.scenes = [];
    this.wordTimeline = [];
    this.subtitleChunks = [];
    this.activeSubtitleChunkIdx = -1;
    this.wordSpans = [];
    this.realSync = null;
    this.currentSceneIndex = -1;
    this._lastLocalFrac = 0;
    this.lastActiveWordIdx = -1;
    this.isActive = false;
    this.isPaused = false;
  }
}
