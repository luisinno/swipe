/* ==========================================================================
   Swipe 3D — Story Player Controller (`storyPlayer.js`)
   - Manages mounting/unmounting the single active WebGL `StoryEngine`
   - Ensures instant, zero-blank fallback to the AI interactive illustration
     whenever WebGL is unavailable, context is lost, or 2s watchdog triggers
   - Coordinates beat sync, pause/resume, and click-suppression after 3D drags
   ========================================================================== */

import { StoryEngine, isWebGLAvailable } from './storyEngine.js';

export class StoryPlayer {
  constructor() {
    this.engine = new StoryEngine();
    this.activeCard = null;
    this.activeItem = null;
    this.isActive = false;
    this.didFallback = false;
  }

  static isSupported() {
    return isWebGLAvailable();
  }

  /**
   * Mounts the 3D scene onto the active card's `.story-3d-stage` container.
   * Returns `true` if 3D mounted and rendered its first frame cleanly,
   * or `false` if it fell back immediately to the AI illustration.
   */
  mount(cardEl, item, { onFallback, onTapBackground } = {}) {
    this.unmount();

    const story = item?.story;
    if (!cardEl || !story) return false;

    const stage = cardEl.querySelector('.story-3d-stage');
    if (!stage) return false;

    this.activeCard = cardEl;
    this.activeItem = item;
    this.didFallback = false;

    cardEl.classList.remove('is-story-fallback');
    stage.hidden = false;

    const ok = this.engine.mount(stage, story, {
      onFirstFrame: () => {
        if (this.activeCard === cardEl && !this.didFallback) {
          this.isActive = true;
          cardEl.classList.add('is-story-3d-active');
        }
      },
      onFallback: (reason) => {
        this.didFallback = true;
        this.isActive = false;
        cardEl.classList.remove('is-story-3d-active');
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
      }
    });

    if (!ok) {
      this.isActive = false;
      return false;
    }

    this.isActive = true;
    cardEl.classList.add('is-story-3d-active');
    return true;
  }

  setBeat(beat, beatIndex) {
    if (!this.isActive || !beat) return;
    this.engine.setBeat(beat, beatIndex);
  }

  setPaused(paused) {
    if (!this.isActive) return;
    this.engine.setPaused(paused);
  }

  shouldIgnoreCardClick() {
    return this.isActive && this.engine.shouldIgnoreClick();
  }

  unmount() {
    this.engine.unmount();
    if (this.activeCard) {
      this.activeCard.classList.remove('is-story-3d-active');
      const stage = this.activeCard.querySelector('.story-3d-stage');
      if (stage) {
        stage.hidden = true;
        stage.replaceChildren();
      }
    }
    this.activeCard = null;
    this.activeItem = null;
    this.isActive = false;
  }
}
