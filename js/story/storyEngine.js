/* ==========================================================================
   Swipe 3D — Single WebGL Three.js Engine (`storyEngine.js`)
   - Supports `version: 2` (`acted-3d`: Cora & Naro low-poly actors,
     `laboratorio`/`oficina-tech` scenarios, real camera cuts `general`/
     `medio`/`primer_plano`, progressive subtle zoom, comic FX pop tags,
     live lip-sync amplitude, and interactive 3D props `globo`/`red`/`grafica`)
   - Also supports `version: 1` (`diagram-3d`) for backwards compatibility
   - Single active `<canvas>`, full `.dispose()` on `unmount()`, 2s watchdog
     with automatic fallback to AI illustration, `touch-action: pan-y`
   - Warm editorial dark studio `#1A1614` (ZERO blue/cyan/neon)
   ========================================================================== */

import * as THREE from '../vendor/three.module.min.js';
import { prefersReducedMotion } from '../utils.js';
import { createCharacterRig } from './actors/characterRig.js';
import { createScenario } from './scenes/scenarios.js';
import { createStoryProp } from './scenes/props.js';
import { createGloboTemplate } from './templates/globo.js';
import { createGraficaTemplate } from './templates/grafica.js';
import { createRedTemplate } from './templates/red.js';

const WATCHDOG_MS = 2000;
const HORIZ_SWIPE_MIN_PX = 42;
const DRAG_THRESHOLD_PX = 10;

const V1_FACTORIES = {
  globo: createGloboTemplate,
  grafica: createGraficaTemplate,
  red: createRedTemplate
};

let cachedWebGLSupport = null;

export function isWebGLAvailable() {
  if (cachedWebGLSupport !== null) return cachedWebGLSupport;
  if (typeof document === 'undefined' || typeof window === 'undefined') {
    cachedWebGLSupport = false;
    return false;
  }
  try {
    const canvas = document.createElement('canvas');
    const gl =
      canvas.getContext('webgl2', { failIfMajorPerformanceCaveat: false }) ||
      canvas.getContext('webgl', { failIfMajorPerformanceCaveat: false }) ||
      canvas.getContext('experimental-webgl');
    const ok = Boolean(gl);
    if (gl) {
      const loseExt = gl.getExtension('WEBGL_lose_context');
      if (loseExt) loseExt.loseContext();
    }
    cachedWebGLSupport = ok;
    return ok;
  } catch {
    cachedWebGLSupport = false;
    return false;
  }
}

export class StoryEngine {
  constructor() {
    this.container = null;
    this.story = null;
    this.isActedMode = false;

    this.onFallback = null;
    this.onFirstFrame = null;
    this.onSelectObject = null;
    this.onTapBackground = null;
    this.onSwipeShot = null;
    this.onFrame = null;
    this.getAmplitude = null;

    this.renderer = null;
    this.scene = null;
    this.camera = null;

    // Acted-3D v2 entities
    this.scenario = null;
    this.activeSceneType = '';
    this.actors = null;
    this.prop = null;
    this.currentShot = null;
    this.currentShotIndex = 0;
    this.shotElapsed = 0;

    // V1 compatibility entity
    this.templateV1 = null;

    // Atmosphere & DOM overlays
    this.dustGeo = null;
    this.dustMat = null;
    this.labelsLayer = null;
    this.comicFxEl = null;
    this.detailPill = null;
    this.chipElements = new Map();

    // Lifecycle & state
    this.rafId = null;
    this.watchdogId = null;
    this.resizeObserver = null;
    this.mounted = false;
    this.firstFrameDrawn = false;
    this.isPaused = false;
    this.reducedMotion = false;
    this.elapsed = 0;
    this.lastFrameTime = 0;
    this.selectedId = '';

    // Camera framing state (real cuts + progressive gentle zoom)
    this.shotCamBasePos = new THREE.Vector3(0, 1.85, 4.6);
    this.shotCamLookAt = new THREE.Vector3(0, 1.05, 0.1);
    this.shotCamZoomDir = new THREE.Vector3(0, 0, -1);
    this.shotZoomAmount = 0.24;

    // V1 orbit camera state
    this.camTarget = { azimuth: 0.3, elevation: 0.28, distance: 5.2, drift: 0.1 };
    this.camCurrent = { azimuth: 0.3, elevation: 0.28, distance: 5.2 };
    this.userYawOffset = 0;
    this.targetUserYaw = 0;

    // Pointer / gesture state (iPhone vertical swipe safe!)
    this.pointerActive = false;
    this.pointerId = null;
    this.pointerStartX = 0;
    this.pointerStartY = 0;
    this.pointerLastX = 0;
    this.gestureMode = 'undecided';
    this.didDrag = false;
    this._suppressNextClick = false;

    this.raycaster = new THREE.Raycaster();
    this.ndc = new THREE.Vector2();
    this._tmpVec = new THREE.Vector3();

    this._onPointerDown = this._handlePointerDown.bind(this);
    this._onPointerMove = this._handlePointerMove.bind(this);
    this._onPointerUp = this._handlePointerUp.bind(this);
    this._onContextLost = this._handleContextLost.bind(this);
    this._tick = this._loop.bind(this);
  }

  mount(
    container,
    story,
    {
      onFallback,
      onFirstFrame,
      onSelectObject,
      onTapBackground,
      onSwipeShot,
      onFrame,
      getAmplitude
    } = {}
  ) {
    this.unmount();

    if (!container || !story) {
      if (typeof onFallback === 'function') onFallback('invalid-story');
      return false;
    }

    this.container = container;
    this.story = story;
    this.isActedMode = story.version === 2 && story.format === 'acted-3d';
    this.onFallback = typeof onFallback === 'function' ? onFallback : () => {};
    this.onFirstFrame = typeof onFirstFrame === 'function' ? onFirstFrame : () => {};
    this.onSelectObject = typeof onSelectObject === 'function' ? onSelectObject : () => {};
    this.onTapBackground = typeof onTapBackground === 'function' ? onTapBackground : () => {};
    this.onSwipeShot = typeof onSwipeShot === 'function' ? onSwipeShot : () => {};
    this.onFrame = typeof onFrame === 'function' ? onFrame : () => {};
    this.getAmplitude = typeof getAmplitude === 'function' ? getAmplitude : () => 0;

    if (!isWebGLAvailable()) {
      this._triggerFallback('webgl-unavailable');
      return false;
    }

    this.mounted = true;
    this.firstFrameDrawn = false;
    this.isPaused = false;
    this.reducedMotion = prefersReducedMotion();
    this.elapsed = 0;
    this.shotElapsed = 0;
    this.lastFrameTime = performance.now();
    this.selectedId = '';
    this.userYawOffset = 0;
    this.targetUserYaw = 0;

    // 2-second watchdog for first frame
    this.watchdogId = setTimeout(() => {
      if (this.mounted && !this.firstFrameDrawn) {
        this._triggerFallback('watchdog-timeout');
      }
    }, WATCHDOG_MS);

    try {
      const rect = container.getBoundingClientRect();
      const width = Math.max(240, Math.round(rect.width || container.clientWidth || 390));
      const height = Math.max(360, Math.round(rect.height || container.clientHeight || 720));

      const renderer = new THREE.WebGLRenderer({
        antialias: true,
        alpha: false,
        powerPreference: 'high-performance'
      });
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
      renderer.setSize(width, height, false);
      renderer.outputColorSpace = THREE.SRGBColorSpace;
      renderer.toneMapping = THREE.ACESFilmicToneMapping;
      renderer.toneMappingExposure = 1.1;
      renderer.domElement.className = 'story-3d-canvas';
      renderer.domElement.setAttribute('aria-hidden', 'true');
      renderer.domElement.addEventListener('webglcontextlost', this._onContextLost, false);
      this.renderer = renderer;

      // Warm dark charcoal studio (#1A1614 — ZERO blue)
      const scene = new THREE.Scene();
      scene.background = new THREE.Color('#1A1614');
      scene.fog = new THREE.FogExp2('#1A1614', 0.036);
      this.scene = scene;

      const camera = new THREE.PerspectiveCamera(42, width / height, 0.1, 45);
      this.camera = camera;

      // Warm editorial 3-point studio lighting (ZERO blue lights)
      const hemi = new THREE.HemisphereLight('#FFF6EB', '#2D2420', 1.25);
      scene.add(hemi);

      const keyLight = new THREE.DirectionalLight('#FFF3E2', 1.6);
      keyLight.position.set(3.8, 5.8, 5.2);
      scene.add(keyLight);

      const rimLight = new THREE.DirectionalLight('#F58529', 0.9);
      rimLight.position.set(-4.6, 3.2, -3.4);
      scene.add(rimLight);

      const warmFill = new THREE.DirectionalLight('#EF5A6F', 0.45);
      warmFill.position.set(2.8, 1.8, 3.4);
      scene.add(warmFill);

      this._buildWarmDust(scene);

      if (this.isActedMode) {
        this._mountActedScene(scene, story);
      } else {
        const factory = V1_FACTORIES[story.template];
        if (!factory) {
          this._triggerFallback('unsupported-template');
          return false;
        }
        this.templateV1 = factory({
          THREE,
          story,
          scene,
          reducedMotion: this.reducedMotion
        });
      }

      // Mount canvas & minimal Reels DOM overlays
      container.replaceChildren();
      container.appendChild(renderer.domElement);

      this.labelsLayer = document.createElement('div');
      this.labelsLayer.className = 'story-3d-labels';
      container.appendChild(this.labelsLayer);

      this.comicFxEl = document.createElement('div');
      this.comicFxEl.className = 'story-comic-fx';
      this.comicFxEl.hidden = true;
      container.appendChild(this.comicFxEl);

      this.detailPill = document.createElement('div');
      this.detailPill.className = 'story-detail-pill';
      this.detailPill.hidden = true;
      this.detailPill.addEventListener('click', (e) => e.stopPropagation());
      container.appendChild(this.detailPill);

      renderer.domElement.addEventListener('pointerdown', this._onPointerDown);
      renderer.domElement.addEventListener('pointermove', this._onPointerMove);
      renderer.domElement.addEventListener('pointerup', this._onPointerUp);
      renderer.domElement.addEventListener('pointercancel', this._onPointerUp);

      if (typeof ResizeObserver !== 'undefined') {
        this.resizeObserver = new ResizeObserver(() => this._handleResize());
        this.resizeObserver.observe(container);
      }

      // Initialize first shot or beat
      if (this.isActedMode && story.shots[0]) {
        this.setShot(story.shots[0], 0, { immediatePose: true });
      } else if (story.beats?.[0]) {
        const b0 = story.beats[0];
        this.camCurrent = {
          azimuth: b0.camera.azimuth,
          elevation: b0.camera.elevation,
          distance: b0.camera.distance
        };
        this.setBeat(b0, 0);
      }

      // Render synchronous first frame & verify WebGL context health
      this._renderSingleFrame(0.016);
      const glCtx = renderer.getContext();
      if (!glCtx || (typeof glCtx.isContextLost === 'function' && glCtx.isContextLost())) {
        this._triggerFallback('context-lost-init');
        return false;
      }

      this._markFirstFrameDrawn();
      this.rafId = requestAnimationFrame(this._tick);
      return true;
    } catch (err) {
      this._triggerFallback(err?.message || 'webgl-init-error');
      return false;
    }
  }

  _mountActedScene(scene, story) {
    this.activeSceneType = story.scene || 'oficina-tech';
    this.scenario = createScenario({
      THREE,
      type: this.activeSceneType
    });
    scene.add(this.scenario.group);

    const cora = createCharacterRig({
      THREE,
      id: 'cora',
      reducedMotion: this.reducedMotion
    });
    const naro = createCharacterRig({
      THREE,
      id: 'naro',
      reducedMotion: this.reducedMotion
    });
    scene.add(cora.group, naro.group);
    this.actors = { cora, naro };

    this.prop = createStoryProp({
      THREE,
      story,
      scene,
      anchorPos: this.scenario.propAnchorPos,
      reducedMotion: this.reducedMotion
    });
  }

  _buildWarmDust(scene) {
    const count = 40;
    const positions = new Float32Array(count * 3);
    for (let i = 0; i < count; i += 1) {
      const angle = (i / count) * Math.PI * 2 * 2.7;
      const radius = 3.0 + (i % 6) * 0.6;
      positions[i * 3] = Math.cos(angle) * radius;
      positions[i * 3 + 1] = 0.6 + (i % 9) * 0.36;
      positions[i * 3 + 2] = Math.sin(angle) * radius - 1.2;
    }
    this.dustGeo = new THREE.BufferGeometry();
    this.dustGeo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    this.dustMat = new THREE.PointsMaterial({
      color: new THREE.Color('#E59A3C'),
      size: 0.04,
      transparent: true,
      opacity: 0.24
    });
    scene.add(new THREE.Points(this.dustGeo, this.dustMat));
  }

  _markFirstFrameDrawn() {
    if (this.firstFrameDrawn) return;
    this.firstFrameDrawn = true;
    if (this.watchdogId) {
      clearTimeout(this.watchdogId);
      this.watchdogId = null;
    }
    this.onFirstFrame();
  }

  _triggerFallback(reason) {
    const cb = this.onFallback;
    this.unmount();
    if (typeof cb === 'function') cb(reason);
  }

  _handleContextLost(event) {
    if (event && typeof event.preventDefault === 'function') {
      event.preventDefault();
    }
    this._triggerFallback('webglcontextlost');
  }

  _handleResize() {
    if (!this.mounted || !this.container || !this.renderer || !this.camera) return;
    const rect = this.container.getBoundingClientRect();
    const width = Math.max(240, Math.round(rect.width || this.container.clientWidth || 390));
    const height = Math.max(360, Math.round(rect.height || this.container.clientHeight || 720));
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(width, height, false);
    if (this.isActedMode && this.currentShot) {
      this._applyCameraCut(this.currentShot);
    }
  }

  /**
   * Acted-3D v2: cuts cleanly to the new shot (actors, prop, camera cut, comic FX).
   */
  setShot(shot, shotIndex = 0, { immediatePose = false } = {}) {
    if (!this.mounted || !this.isActedMode || !shot) return;
    this.currentShot = shot;
    this.currentShotIndex = shotIndex;
    this.shotElapsed = 0;

    if (shot.scene && shot.scene !== this.activeSceneType && this.scene) {
      if (this.scenario) {
        this.scene.remove(this.scenario.group);
        try {
          this.scenario.dispose();
        } catch {
          // Ignore
        }
      }
      this.activeSceneType = shot.scene;
      this.scenario = createScenario({ THREE, type: shot.scene });
      this.scene.add(this.scenario.group);
    }

    if (this.actors) {
      this.actors.cora.setState(shot.characters.cora, immediatePose);
      this.actors.naro.setState(shot.characters.naro, immediatePose);
    }

    if (this.prop && shot.prop) {
      this.prop.setShot(shot, shotIndex);
    }

    // Real instant camera cut (`general`, `medio`, `primer_plano`)
    this._applyCameraCut(shot);

    // Comic FX pop badge (`¡BOOM!`, `¿QUÉ?`, `¡2X!`, etc.)
    this._renderComicFx(shot.comic_fx);

    // Render cut frame immediately so camera, chips & comic FX never flash 1 frame stale
    if (this.firstFrameDrawn) {
      this._renderSingleFrame(0.016);
    }
  }

  /**
   * Fires exact keyword-synced visual reaction on the active actor & 3D prop.
   */
  triggerKeywordCue(objectId = null, speakerId = null) {
    if (!this.mounted || !this.isActedMode) return;
    if (this.prop && typeof this.prop.triggerPulse === 'function') {
      this.prop.triggerPulse(objectId);
    }
    const actor = speakerId && this.actors ? this.actors[speakerId] : null;
    if (actor && typeof actor.triggerEmphasis === 'function') {
      actor.triggerEmphasis();
    }
  }

  _applyCameraCut(shot) {
    if (!this.camera) return;
    const aspect = this.camera.aspect || 0.52;
    const portraitBoost = aspect < 0.72 ? Math.min(1.82, 0.88 / Math.max(aspect, 0.44)) : 1.0;

    const speakerKey = shot.speaker === 'naro' ? 'naro' : 'cora';
    const speakerPose = shot.characters?.[speakerKey]?.pos || [speakerKey === 'cora' ? -0.95 : 0.95, 0, 0.18];
    const sx = speakerPose[0];
    const sz = speakerPose[2];

    // Shift lookAt slightly lower so the subject sits cleanly in the upper-middle 9:16 window
    // above the bottom word-by-word subtitles and below the top Swipe header!
    const yFrameOffset = aspect < 0.72 ? -0.34 : -0.18;

    if (shot.camera_shot === 'primer_plano') {
      // Expressive close-up on active speaker's face & shoulders
      this.shotCamLookAt.set(sx * 0.88, 1.46 + yFrameOffset * 0.52, sz);
      this.shotCamBasePos.set(
        sx * 0.78,
        1.66,
        sz + 2.35 * Math.min(1.34, portraitBoost)
      );
      this.shotZoomAmount = 0.18;
    } else if (shot.camera_shot === 'medio') {
      // Medium shot framing active speaker + central 3D prop without clipping
      const midX = sx * 0.30;
      this.shotCamLookAt.set(midX, 1.24 + yFrameOffset * 0.85, 0.18);
      this.shotCamBasePos.set(
        midX + (speakerKey === 'cora' ? -0.18 : 0.18),
        1.68,
        3.55 * portraitBoost
      );
      this.shotZoomAmount = 0.24;
    } else {
      // `general`: wide two-shot framing Cora, Naro, workbench & central 3D prop cleanly inside 9:16
      this.shotCamLookAt.set(0, 1.18 + yFrameOffset, 0.16);
      this.shotCamBasePos.set(0, 1.84, 4.32 * portraitBoost);
      this.shotZoomAmount = 0.26;
    }

    this.shotCamZoomDir
      .copy(this.shotCamLookAt)
      .sub(this.shotCamBasePos)
      .normalize();

    this.camera.position.copy(this.shotCamBasePos);
    this.camera.lookAt(this.shotCamLookAt);
  }

  _renderComicFx(comicFx) {
    if (!this.comicFxEl) return;
    if (!comicFx || !comicFx.text) {
      this.comicFxEl.hidden = true;
      this.comicFxEl.textContent = '';
      return;
    }
    this.comicFxEl.textContent = comicFx.text;
    this.comicFxEl.style.setProperty('--comic-color', comicFx.color || '#EF5A6F');
    this.comicFxEl.hidden = false;
    this.comicFxEl.classList.remove('is-popping');
    void this.comicFxEl.offsetWidth;
    this.comicFxEl.classList.add('is-popping');
  }

  _positionComicFx() {
    if (!this.comicFxEl || this.comicFxEl.hidden || !this.currentShot?.comic_fx || !this.actors || !this.camera || !this.container) {
      return;
    }
    const targetActor = this.actors[this.currentShot.comic_fx.target] || this.actors.cora;
    if (!targetActor) return;
    const rect = this.container.getBoundingClientRect();
    const w = rect.width || this.container.clientWidth || 390;
    const h = rect.height || this.container.clientHeight || 720;

    targetActor.getHeadWorldPos(this._tmpVec);
    this._tmpVec.y += 0.22;
    this._tmpVec.project(this.camera);

    const px = Math.min(w - 86, Math.max(76, (this._tmpVec.x * 0.5 + 0.5) * w));
    const py = Math.min(h * 0.36, Math.max(78, (-this._tmpVec.y * 0.5 + 0.5) * h));
    this.comicFxEl.style.transform = `translate3d(${Math.round(px)}px, ${Math.round(py)}px, 0) translate(-50%, -50%) rotate(-5deg)`;
  }

  // V1 backwards-compatible beat setter
  setBeat(beat, beatIndex = 0) {
    if (!this.mounted || this.isActedMode || !beat) return;
    this.camTarget = {
      azimuth: beat.camera.azimuth,
      elevation: beat.camera.elevation,
      distance: beat.camera.distance,
      drift: beat.camera.drift
    };
    if (this.templateV1) {
      this.templateV1.setBeat(beat, beatIndex);
    }
  }

  setPaused(paused) {
    this.isPaused = Boolean(paused);
  }

  selectObject(storyObj) {
    if (!this.mounted || !storyObj?.id) return;
    if (this.selectedId === storyObj.id) {
      this.clearSelection();
      return;
    }

    this.selectedId = storyObj.id;
    if (this.prop) this.prop.setSelected(this.selectedId);
    if (this.templateV1) this.templateV1.setSelected(this.selectedId);

    this._renderDetailPill(storyObj);
    this._syncChipSelection();
    this.onSelectObject(storyObj);
  }

  clearSelection() {
    this.selectedId = '';
    if (this.prop) this.prop.setSelected('');
    if (this.templateV1) this.templateV1.setSelected('');
    if (this.detailPill) {
      this.detailPill.hidden = true;
      this.detailPill.replaceChildren();
    }
    this._syncChipSelection();
  }

  _renderDetailPill(obj) {
    if (!this.detailPill) return;
    this.detailPill.replaceChildren();

    const head = document.createElement('div');
    head.className = 'story-detail-pill__head';

    const titleWrap = document.createElement('div');
    titleWrap.className = 'story-detail-pill__titles';

    const dot = document.createElement('span');
    dot.className = 'story-detail-pill__dot';
    if (obj.color) dot.style.background = obj.color;

    const title = document.createElement('strong');
    title.className = 'story-detail-pill__title';
    title.textContent = obj.label || '';

    titleWrap.append(dot, title);

    if (obj.value && obj.value.toLowerCase() !== (obj.label || '').toLowerCase()) {
      const val = document.createElement('span');
      val.className = 'story-detail-pill__value';
      val.textContent = obj.value;
      titleWrap.appendChild(val);
    }

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'story-detail-pill__close';
    closeBtn.setAttribute('aria-label', 'Cerrar detalle 3D');
    closeBtn.textContent = '×';
    closeBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.clearSelection();
    });

    head.append(titleWrap, closeBtn);
    this.detailPill.appendChild(head);

    if (obj.detail) {
      const desc = document.createElement('p');
      desc.className = 'story-detail-pill__desc';
      desc.textContent = obj.detail;
      this.detailPill.appendChild(desc);
    }

    this.detailPill.hidden = false;
  }

  _syncChipSelection() {
    this.chipElements.forEach((btn, id) => {
      const isSel = id === this.selectedId;
      btn.classList.toggle('is-selected', isSel);
      btn.setAttribute('aria-pressed', String(isSel));
    });
  }

  _handlePointerDown(event) {
    if (!this.mounted || event.button > 0) return;
    this.pointerActive = true;
    this.pointerId = event.pointerId;
    this.pointerStartX = event.clientX;
    this.pointerStartY = event.clientY;
    this.pointerLastX = event.clientX;
    this.gestureMode = 'undecided';
    this.didDrag = false;
  }

  _handlePointerMove(event) {
    if (!this.mounted || !this.pointerActive || event.pointerId !== this.pointerId) return;
    const totalDx = event.clientX - this.pointerStartX;
    const totalDy = event.clientY - this.pointerStartY;

    if (this.gestureMode === 'undecided') {
      if (Math.abs(totalDx) < DRAG_THRESHOLD_PX && Math.abs(totalDy) < DRAG_THRESHOLD_PX) {
        return;
      }
      if (Math.abs(totalDx) > Math.abs(totalDy) * 1.25) {
        this.gestureMode = 'horizontal';
        this.didDrag = true;
      } else {
        // Vertical gesture -> NEVER interfere with iPhone native vertical scroll-snap!
        this.gestureMode = 'vertical';
        this.pointerActive = false;
        return;
      }
    }

    if (this.gestureMode === 'horizontal' && !this.isActedMode) {
      const stepDx = event.clientX - this.pointerLastX;
      this.pointerLastX = event.clientX;
      this.targetUserYaw = Math.max(-1.35, Math.min(1.35, this.targetUserYaw + stepDx * 0.0085));
    }
  }

  _handlePointerUp(event) {
    if (!this.mounted || !this.pointerActive || event.pointerId !== this.pointerId) return;
    const totalDx = event.clientX - this.pointerStartX;
    const totalDy = event.clientY - this.pointerStartY;
    const wasHorizontal = this.gestureMode === 'horizontal';
    const wasTap = !this.didDrag && this.gestureMode !== 'vertical';

    this.pointerActive = false;
    this.pointerId = null;
    this.gestureMode = 'undecided';

    // Horizontal swipe on acted 3D changes shot (`prev` / `next`) cleanly!
    if (
      this.isActedMode &&
      wasHorizontal &&
      Math.abs(totalDx) > HORIZ_SWIPE_MIN_PX &&
      Math.abs(totalDx) > Math.abs(totalDy) * 1.4
    ) {
      this._suppressNextClick = true;
      setTimeout(() => {
        this._suppressNextClick = false;
      }, 80);
      this.onSwipeShot(totalDx < 0 ? 'next' : 'prev');
      return;
    }

    if (!wasTap) {
      this._suppressNextClick = true;
      setTimeout(() => {
        this._suppressNextClick = false;
      }, 60);
      return;
    }

    // Raycast tap against interactive 3D prop meshes
    const hit = this._raycastClientPoint(event.clientX, event.clientY);
    if (hit) {
      this._suppressNextClick = true;
      setTimeout(() => {
        this._suppressNextClick = false;
      }, 60);
      this.selectObject(hit);
      return;
    }

    if (this.selectedId) {
      this._suppressNextClick = true;
      setTimeout(() => {
        this._suppressNextClick = false;
      }, 60);
      this.clearSelection();
      return;
    }

    this.onTapBackground(event);
  }

  shouldIgnoreClick() {
    return Boolean(this._suppressNextClick);
  }

  _raycastClientPoint(clientX, clientY) {
    if (!this.renderer || !this.camera) return null;
    const targetCtrl = this.isActedMode ? this.prop : this.templateV1;
    if (!targetCtrl) return null;

    const rect = this.renderer.domElement.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;

    this.ndc.x = ((clientX - rect.left) / rect.width) * 2 - 1;
    this.ndc.y = -((clientY - rect.top) / rect.height) * 2 + 1;
    this.raycaster.setFromCamera(this.ndc, this.camera);

    const meshes = targetCtrl.getInteractiveMeshes();
    if (!meshes.length) return null;
    const hits = this.raycaster.intersectObjects(meshes, false);
    if (hits.length > 0 && hits[0].object?.userData?.storyObject) {
      return hits[0].object.userData.storyObject;
    }
    return null;
  }

  _updateCamera(dt) {
    if (this.isActedMode) {
      // Snappy progressive push-in zoom during fast 2-4s shots (respects reducedMotion & pause)
      const shotDur = Math.max(1.8, this.currentShot?.duration || 3.2);
      const t = this.reducedMotion ? 0 : Math.min(1, this.shotElapsed / shotDur);
      const zoomOffset = t * (this.shotZoomAmount + 0.04);
      this.camera.position
        .copy(this.shotCamBasePos)
        .addScaledVector(this.shotCamZoomDir, zoomOffset);
      this.camera.lookAt(this.shotCamLookAt);
      return;
    }

    // V1 spherical camera interpolation
    const ease = this.reducedMotion ? 1 : Math.min(1, dt * 3.4);
    let diffAz = this.camTarget.azimuth - this.camCurrent.azimuth;
    while (diffAz > Math.PI) diffAz -= Math.PI * 2;
    while (diffAz < -Math.PI) diffAz += Math.PI * 2;
    this.camCurrent.azimuth += diffAz * ease;
    this.camCurrent.elevation += (this.camTarget.elevation - this.camCurrent.elevation) * ease;
    this.camCurrent.distance += (this.camTarget.distance - this.camCurrent.distance) * ease;
    this.userYawOffset += (this.targetUserYaw - this.userYawOffset) * Math.min(1, dt * 8);

    const driftAmp = this.reducedMotion || this.isPaused ? 0 : this.camTarget.drift || 0.08;
    const az = this.camCurrent.azimuth + this.userYawOffset + Math.sin(this.elapsed * 0.45) * driftAmp;
    const el = Math.max(-0.6, Math.min(1.15, this.camCurrent.elevation + Math.cos(this.elapsed * 0.35) * driftAmp * 0.32));
    const aspect = this.camera.aspect || 0.52;
    const portraitFactor = aspect < 0.72 ? Math.min(1.55, 0.78 / Math.max(aspect, 0.44)) : 1.0;
    const dist = this.camCurrent.distance * portraitFactor;
    const cosEl = Math.cos(el);
    this.camera.position.set(
      Math.sin(az) * cosEl * dist,
      Math.sin(el) * dist + 0.12,
      Math.cos(az) * cosEl * dist
    );
    this.camera.lookAt(0, aspect < 0.72 ? -0.68 : -0.42, 0);
  }

  _projectLabelChips() {
    if (!this.labelsLayer || !this.camera || !this.container) return;
    const targetCtrl = this.isActedMode ? this.prop : this.templateV1;
    if (!targetCtrl) return;

    // On close-ups (`primer_plano`), keep the screen ultra clean so the actor shines!
    if (this.isActedMode && this.currentShot?.camera_shot === 'primer_plano') {
      this.chipElements.forEach((el) => el.remove());
      this.chipElements.clear();
      return;
    }

    const rect = this.container.getBoundingClientRect();
    const w = rect.width || this.container.clientWidth || 390;
    const h = rect.height || this.container.clientHeight || 720;

    let anchors = targetCtrl.getLabelAnchors(this.camera);
    // In acted-3d mode, keep only focused / key prop chips (max 2) for ultra-clean Reels screen!
    if (this.isActedMode && anchors.length > 2) {
      const focused = anchors.filter((a) => a.isFocus);
      anchors = focused.length > 0 ? focused.slice(0, 2) : anchors.slice(0, 2);
    }

    const activeIds = new Set();
    const pillOpen = Boolean(this.detailPill && !this.detailPill.hidden);
    const pillBottom = pillOpen ? this.detailPill.offsetTop + this.detailPill.offsetHeight + 14 : 0;
    const minY = Math.max(82, pillBottom, h * 0.14);
    const maxY = Math.min(h * 0.48, h - 300);
    const safeMaxY = Math.max(minY + 34, maxY);
    const leftPad = 12;
    const rightPad = 76;

    const projected = [];
    anchors.forEach((anchor) => {
      const p = anchor.worldPos.clone().project(this.camera);
      if (p.z > 1) return;
      const px = (p.x * 0.5 + 0.5) * w;
      const py = Math.min(safeMaxY, Math.max(minY, (-p.y * 0.5 + 0.5) * h));
      projected.push({ anchor, x: px, y: py });
      activeIds.add(anchor.id);
    });

    projected.sort((a, b) => a.y - b.y);
    for (let i = 1; i < projected.length; i += 1) {
      const prev = projected[i - 1];
      const cur = projected[i];
      if (Math.abs(cur.x - prev.x) < 126 && cur.y - prev.y < 32) {
        cur.y = Math.min(safeMaxY, prev.y + 34);
      }
    }

    this.chipElements.forEach((el, id) => {
      if (!activeIds.has(id)) {
        el.remove();
        this.chipElements.delete(id);
      }
    });

    projected.forEach(({ anchor, x, y }) => {
      let btn = this.chipElements.get(anchor.id);
      if (!btn) {
        btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'story-3d-chip';
        btn.dataset.objectId = anchor.id;

        const dot = document.createElement('span');
        dot.className = 'story-3d-chip__dot';
        const textWrap = document.createElement('span');
        textWrap.className = 'story-3d-chip__text';
        const valSpan = document.createElement('strong');
        valSpan.className = 'story-3d-chip__val';
        const lblSpan = document.createElement('span');
        lblSpan.className = 'story-3d-chip__lbl';

        textWrap.append(valSpan, lblSpan);
        btn.append(dot, textWrap);

        btn.addEventListener('click', (event) => {
          event.stopPropagation();
          this.selectObject({
            id: anchor.id,
            label: anchor.label,
            value: anchor.value,
            detail: anchor.detail,
            color: anchor.color
          });
        });

        this.labelsLayer.appendChild(btn);
        this.chipElements.set(anchor.id, btn);
      }

      const dotEl = btn.querySelector('.story-3d-chip__dot');
      const valEl = btn.querySelector('.story-3d-chip__val');
      const lblEl = btn.querySelector('.story-3d-chip__lbl');
      const dupText =
        anchor.value &&
        anchor.label &&
        anchor.value.trim().toLowerCase() === anchor.label.trim().toLowerCase();

      if (dotEl && anchor.color) dotEl.style.background = anchor.color;
      if (valEl) {
        valEl.textContent = dupText ? '' : anchor.value || '';
        valEl.hidden = !anchor.value || dupText;
      }
      if (lblEl) {
        lblEl.textContent = anchor.label || '';
      }

      btn.classList.toggle('is-focus', Boolean(anchor.isFocus));
      btn.classList.toggle('is-selected', anchor.id === this.selectedId);
      btn.setAttribute('aria-pressed', String(anchor.id === this.selectedId));

      const halfW = Math.max(46, (btn.offsetWidth || 120) / 2);
      const clampedX = Math.min(Math.max(leftPad + halfW, w - rightPad - halfW), Math.max(leftPad + halfW, x));
      btn.style.transform = `translate3d(${Math.round(clampedX)}px, ${Math.round(y)}px, 0) translate(-50%, -50%)`;
    });
  }

  _renderSingleFrame(dt) {
    if (!this.renderer || !this.scene || !this.camera) return;
    this._updateCamera(dt);

    if (this.isActedMode) {
      const amp = this.isPaused ? 0 : this.getAmplitude(this.elapsed);
      const speaker = this.currentShot?.speaker || 'cora';

      if (this.actors) {
        this.actors.cora.setSpeaking(speaker === 'cora' && !this.isPaused, speaker === 'cora' ? amp : 0);
        this.actors.naro.setSpeaking(speaker === 'naro' && !this.isPaused, speaker === 'naro' ? amp : 0);

        const lookTargets = {
          camera: this.camera.position,
          cora: this.actors.cora.group.position,
          naro: this.actors.naro.group.position,
          prop: this.scenario?.propAnchorPos || new THREE.Vector3(0, 1.35, 0.25)
        };
        this.actors.cora.update(dt, this.elapsed, lookTargets);
        this.actors.naro.update(dt, this.elapsed, lookTargets);
      }

      if (this.prop) {
        this.prop.update(dt, this.elapsed);
      }

      this.renderer.render(this.scene, this.camera);
      this._positionComicFx();
      this._projectLabelChips();
    } else {
      if (this.templateV1) {
        this.templateV1.update(dt, this.elapsed);
      }
      this.renderer.render(this.scene, this.camera);
      this._projectLabelChips();
    }

    this.onFrame(dt, this.elapsed);
  }

  _loop(now) {
    if (!this.mounted) return;
    const rawDt = (now - this.lastFrameTime) / 1000;
    this.lastFrameTime = now;
    const dt = Math.min(0.05, Math.max(0.001, rawDt));

    if (!this.isPaused) {
      this.elapsed += dt;
      this.shotElapsed += dt;
    }

    try {
      this._renderSingleFrame(this.isPaused ? 0.004 : dt);
      if (!this.firstFrameDrawn) {
        this._markFirstFrameDrawn();
      }
      this.rafId = requestAnimationFrame(this._tick);
    } catch (err) {
      this._triggerFallback(err?.message || 'render-loop-error');
    }
  }

  unmount() {
    this.mounted = false;

    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    if (this.watchdogId !== null) {
      clearTimeout(this.watchdogId);
      this.watchdogId = null;
    }
    if (this.resizeObserver) {
      this.resizeObserver.disconnect();
      this.resizeObserver = null;
    }

    if (this.renderer?.domElement) {
      const dom = this.renderer.domElement;
      dom.removeEventListener('pointerdown', this._onPointerDown);
      dom.removeEventListener('pointermove', this._onPointerMove);
      dom.removeEventListener('pointerup', this._onPointerUp);
      dom.removeEventListener('pointercancel', this._onPointerUp);
      dom.removeEventListener('webglcontextlost', this._onContextLost);
    }

    if (this.actors) {
      try {
        this.actors.cora.dispose();
        this.actors.naro.dispose();
      } catch {
        // Ignore
      }
      this.actors = null;
    }
    if (this.prop) {
      try {
        this.prop.dispose();
      } catch {
        // Ignore
      }
      this.prop = null;
    }
    if (this.scenario) {
      try {
        this.scenario.dispose();
      } catch {
        // Ignore
      }
      this.scenario = null;
    }
    if (this.templateV1) {
      try {
        this.templateV1.dispose();
      } catch {
        // Ignore
      }
      this.templateV1 = null;
    }
    if (this.dustGeo) {
      this.dustGeo.dispose();
      this.dustGeo = null;
    }
    if (this.dustMat) {
      this.dustMat.dispose();
      this.dustMat = null;
    }

    if (this.renderer) {
      try {
        this.renderer.dispose();
      } catch {
        // Ignore
      }
      this.renderer = null;
    }

    this.chipElements.clear();
    if (this.container) {
      this.container.replaceChildren();
    }

    this.scene = null;
    this.camera = null;
    this.labelsLayer = null;
    this.comicFxEl = null;
    this.detailPill = null;
    this.container = null;
    this.story = null;
    this.currentShot = null;
    this.selectedId = '';
    this.firstFrameDrawn = false;
  }
}
