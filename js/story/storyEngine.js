/* ==========================================================================
   Swipe 3D — Single WebGL Three.js Engine (`storyEngine.js`)
   - Renders ONLY the single active visible card
   - 2-second watchdog -> clean automatic fallback to AI image on any failure
   - Smooth camera interpolation + horizontal orbit (`touch-action: pan-y`)
   - Raycasting + 2D projected label chips in upper-middle safe zone
   - Complete `.dispose()` cleanup on `unmount()` (zero WebGL memory leaks)
   - Warm editorial dark studio `#161413` (ZERO blue/cyan/neon)
   ========================================================================== */

import * as THREE from '../vendor/three.module.min.js';
import { prefersReducedMotion } from '../utils.js';
import { createGloboTemplate } from './templates/globo.js';
import { createGraficaTemplate } from './templates/grafica.js';
import { createRedTemplate } from './templates/red.js';

const WATCHDOG_MS = 2000;
const DRAG_THRESHOLD_PX = 8;

const TEMPLATE_FACTORIES = {
  globo: createGloboTemplate,
  grafica: createGraficaTemplate,
  red: createRedTemplate
};

let cachedWebGLSupport = null;

/**
 * Checks safely whether WebGL is available in this browser without throwing.
 */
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
    this.onFallback = null;
    this.onFirstFrame = null;
    this.onSelectObject = null;
    this.onTapBackground = null;

    this.renderer = null;
    this.scene = null;
    this.camera = null;
    this.template = null;
    this.dustGeo = null;
    this.dustMat = null;
    this.labelsLayer = null;
    this.detailPill = null;
    this.hintEl = null;

    this.rafId = null;
    this.watchdogId = null;
    this.resizeObserver = null;
    this.mounted = false;
    this.firstFrameDrawn = false;
    this.isPaused = false;
    this.reducedMotion = false;

    this.elapsed = 0;
    this.lastFrameTime = 0;
    this.currentBeat = null;
    this.currentBeatIndex = 0;
    this.selectedId = '';

    // Camera spherical state
    this.camTarget = { azimuth: 0.3, elevation: 0.28, distance: 5.2, drift: 0.1 };
    this.camCurrent = { azimuth: 0.3, elevation: 0.28, distance: 5.2 };
    this.userYawOffset = 0;
    this.targetUserYaw = 0;

    // Pointer / horizontal-orbit gesture state (iPhone vertical swipe safe)
    this.pointerActive = false;
    this.pointerId = null;
    this.pointerStartX = 0;
    this.pointerStartY = 0;
    this.pointerLastX = 0;
    this.gestureMode = 'undecided'; // 'undecided' | 'horizontal' | 'vertical'
    this.didDrag = false;

    this.raycaster = new THREE.Raycaster();
    this.ndc = new THREE.Vector2();
    this.chipElements = new Map();

    this._onPointerDown = this._handlePointerDown.bind(this);
    this._onPointerMove = this._handlePointerMove.bind(this);
    this._onPointerUp = this._handlePointerUp.bind(this);
    this._onContextLost = this._handleContextLost.bind(this);
    this._tick = this._loop.bind(this);
  }

  mount(
    container,
    story,
    { onFallback, onFirstFrame, onSelectObject, onTapBackground } = {}
  ) {
    this.unmount();

    if (!container || !story || !TEMPLATE_FACTORIES[story.template]) {
      if (typeof onFallback === 'function') onFallback('invalid-story');
      return false;
    }

    this.container = container;
    this.story = story;
    this.onFallback = typeof onFallback === 'function' ? onFallback : () => {};
    this.onFirstFrame = typeof onFirstFrame === 'function' ? onFirstFrame : () => {};
    this.onSelectObject = typeof onSelectObject === 'function' ? onSelectObject : () => {};
    this.onTapBackground = typeof onTapBackground === 'function' ? onTapBackground : () => {};

    if (!isWebGLAvailable()) {
      this._triggerFallback('webgl-unavailable');
      return false;
    }

    this.mounted = true;
    this.firstFrameDrawn = false;
    this.isPaused = false;
    this.reducedMotion = prefersReducedMotion();
    this.elapsed = 0;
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
      renderer.toneMappingExposure = 1.08;
      renderer.domElement.className = 'story-3d-canvas';
      renderer.domElement.setAttribute('aria-hidden', 'true');
      renderer.domElement.addEventListener('webglcontextlost', this._onContextLost, false);

      this.renderer = renderer;

      // Scene with warm dark editorial backdrop (#161413 — ZERO blue)
      const scene = new THREE.Scene();
      scene.background = new THREE.Color('#161413');
      scene.fog = new THREE.FogExp2('#161413', 0.042);
      this.scene = scene;

      // Camera positioned so subject frames naturally in the upper-middle safe window
      const camera = new THREE.PerspectiveCamera(42, width / height, 0.1, 45);
      this.camera = camera;

      // Warm studio lighting rig (ZERO blue lights)
      const hemi = new THREE.HemisphereLight('#F7F3EE', '#2A221E', 1.15);
      scene.add(hemi);

      const keyLight = new THREE.DirectionalLight('#FFF5E8', 1.65);
      keyLight.position.set(4.5, 6.2, 5.2);
      scene.add(keyLight);

      const rimLight = new THREE.DirectionalLight('#F58529', 0.95);
      rimLight.position.set(-5.0, 2.2, -4.0);
      scene.add(rimLight);

      const fillLight = new THREE.DirectionalLight('#EF5A6F', 0.42);
      fillLight.position.set(2.5, -3.0, 3.0);
      scene.add(fillLight);

      // Subtle warm atmospheric particles
      this._buildWarmDust(scene);

      // Build closed template (`globo`, `grafica`, `red`)
      const factory = TEMPLATE_FACTORIES[story.template];
      this.template = factory({
        THREE,
        story,
        scene,
        reducedMotion: this.reducedMotion
      });

      // DOM layers inside `.story-3d-stage`
      container.replaceChildren();
      container.appendChild(renderer.domElement);

      this.labelsLayer = document.createElement('div');
      this.labelsLayer.className = 'story-3d-labels';
      container.appendChild(this.labelsLayer);

      this.hintEl = document.createElement('div');
      this.hintEl.className = 'story-3d-hint';
      this.hintEl.hidden = true;
      container.appendChild(this.hintEl);

      this.detailPill = document.createElement('div');
      this.detailPill.className = 'story-detail-pill';
      this.detailPill.hidden = true;
      this.detailPill.addEventListener('click', (e) => e.stopPropagation());
      container.appendChild(this.detailPill);

      // Pointer listeners for horizontal orbit + tap raycasting (`touch-action: pan-y`)
      renderer.domElement.addEventListener('pointerdown', this._onPointerDown);
      renderer.domElement.addEventListener('pointermove', this._onPointerMove);
      renderer.domElement.addEventListener('pointerup', this._onPointerUp);
      renderer.domElement.addEventListener('pointercancel', this._onPointerUp);

      // Responsive container resize
      if (typeof ResizeObserver !== 'undefined') {
        this.resizeObserver = new ResizeObserver(() => this._handleResize());
        this.resizeObserver.observe(container);
      }

      // Initialize beat 0 camera immediately so first frame looks crisp
      const firstBeat = story.beats[0];
      if (firstBeat) {
        this.camCurrent = {
          azimuth: firstBeat.camera.azimuth,
          elevation: firstBeat.camera.elevation,
          distance: firstBeat.camera.distance
        };
        this.setBeat(firstBeat, 0);
      }

      // Render synchronous first frame & verify WebGL context is healthy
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

  _buildWarmDust(scene) {
    const count = 48;
    const positions = new Float32Array(count * 3);
    for (let i = 0; i < count; i += 1) {
      const angle = (i / count) * Math.PI * 2 * 3.17;
      const radius = 3.2 + (i % 7) * 0.65;
      positions[i * 3] = Math.cos(angle) * radius;
      positions[i * 3 + 1] = ((i % 11) - 5) * 0.62;
      positions[i * 3 + 2] = Math.sin(angle) * radius - 1.4;
    }
    this.dustGeo = new THREE.BufferGeometry();
    this.dustGeo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    this.dustMat = new THREE.PointsMaterial({
      color: new THREE.Color('#E59A3C'),
      size: 0.045,
      transparent: true,
      opacity: 0.28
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
  }

  setBeat(beat, beatIndex = 0) {
    if (!this.mounted || !beat) return;
    this.currentBeat = beat;
    this.currentBeatIndex = beatIndex;
    this.camTarget = {
      azimuth: beat.camera.azimuth,
      elevation: beat.camera.elevation,
      distance: beat.camera.distance,
      drift: beat.camera.drift
    };

    if (this.template) {
      this.template.setBeat(beat, beatIndex);
    }

    if (this.hintEl) {
      const hintText = beat.interactive?.hint || '';
      if (hintText && !this.selectedId) {
        this.hintEl.textContent = hintText;
        this.hintEl.hidden = false;
      } else if (!hintText) {
        this.hintEl.hidden = true;
      }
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
    if (this.template) {
      this.template.setSelected(this.selectedId);
    }
    if (this.hintEl) {
      this.hintEl.hidden = true;
    }

    this._renderDetailPill(storyObj);
    this._syncChipSelection();
    this.onSelectObject(storyObj);
  }

  clearSelection() {
    this.selectedId = '';
    if (this.template) {
      this.template.setSelected('');
    }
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

    if (obj.value) {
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
      if (Math.abs(totalDx) > Math.abs(totalDy)) {
        this.gestureMode = 'horizontal';
        this.didDrag = true;
      } else {
        // Vertical gesture -> NEVER interfere with iPhone native vertical swipe!
        this.gestureMode = 'vertical';
        this.pointerActive = false;
        return;
      }
    }

    if (this.gestureMode === 'horizontal') {
      const stepDx = event.clientX - this.pointerLastX;
      this.pointerLastX = event.clientX;
      this.targetUserYaw = Math.max(
        -1.35,
        Math.min(1.35, this.targetUserYaw + stepDx * 0.0085)
      );
    }
  }

  _handlePointerUp(event) {
    if (!this.mounted || !this.pointerActive || event.pointerId !== this.pointerId) return;
    const wasTap = !this.didDrag && this.gestureMode !== 'vertical';
    this.pointerActive = false;
    this.pointerId = null;
    this.gestureMode = 'undecided';

    if (!wasTap) {
      // Suppress synthetic click right after horizontal drag
      this._suppressNextClick = true;
      setTimeout(() => {
        this._suppressNextClick = false;
      }, 60);
      return;
    }

    // Raycast tap against 3D interactive meshes
    const hit = this._raycastClientPoint(event.clientX, event.clientY);
    if (hit) {
      this._suppressNextClick = true;
      setTimeout(() => {
        this._suppressNextClick = false;
      }, 60);
      this.selectObject(hit);
      return;
    }

    // Tapped empty canvas -> dismiss open detail pill if any, otherwise let caller pause/resume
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
    if (!this.renderer || !this.camera || !this.template) return null;
    const rect = this.renderer.domElement.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;

    this.ndc.x = ((clientX - rect.left) / rect.width) * 2 - 1;
    this.ndc.y = -((clientY - rect.top) / rect.height) * 2 + 1;
    this.raycaster.setFromCamera(this.ndc, this.camera);

    const meshes = this.template.getInteractiveMeshes();
    if (!meshes.length) return null;
    const hits = this.raycaster.intersectObjects(meshes, false);
    if (hits.length > 0 && hits[0].object?.userData?.storyObject) {
      return hits[0].object.userData.storyObject;
    }
    return null;
  }

  _updateCamera(dt) {
    const ease = this.reducedMotion ? 1 : Math.min(1, dt * 3.4);
    let diffAz = this.camTarget.azimuth - this.camCurrent.azimuth;
    while (diffAz > Math.PI) diffAz -= Math.PI * 2;
    while (diffAz < -Math.PI) diffAz += Math.PI * 2;
    this.camCurrent.azimuth += diffAz * ease;
    this.camCurrent.elevation += (this.camTarget.elevation - this.camCurrent.elevation) * ease;
    this.camCurrent.distance += (this.camTarget.distance - this.camCurrent.distance) * ease;
    this.userYawOffset += (this.targetUserYaw - this.userYawOffset) * Math.min(1, dt * 8);

    const driftAmp = this.reducedMotion || this.isPaused ? 0 : this.camTarget.drift || 0.08;
    const driftAz = Math.sin(this.elapsed * 0.45) * driftAmp;
    const driftEl = Math.cos(this.elapsed * 0.35) * driftAmp * 0.32;

    const az = this.camCurrent.azimuth + this.userYawOffset + driftAz;
    const el = Math.max(-0.6, Math.min(1.15, this.camCurrent.elevation + driftEl));
    const aspect = this.camera?.aspect || 0.52;
    // Portrait 9:16 viewports narrow horizontal FOV; pull camera back so full 3D globe/bars/network stay cleanly framed
    const portraitFactor =
      aspect < 0.9 ? Math.min(2.35, Math.max(1.0, 1.08 / aspect)) : 1.0;
    const dist = this.camCurrent.distance * portraitFactor;

    // Look below world origin so the 3D subject floats in the clear upper-middle window above Reels text
    const lookY = aspect < 0.9 ? -1.18 : -0.65;
    const cosEl = Math.cos(el);
    this.camera.position.set(
      Math.sin(az) * cosEl * dist,
      Math.sin(el) * dist + lookY + 0.35,
      Math.cos(az) * cosEl * dist
    );
    this.camera.lookAt(0, lookY, 0);
  }

  _projectLabelChips() {
    if (!this.labelsLayer || !this.template || !this.camera || !this.container) return;
    const rect = this.container.getBoundingClientRect();
    const w = rect.width || this.container.clientWidth || 390;
    const h = rect.height || this.container.clientHeight || 720;

    const anchors = this.template.getLabelAnchors(this.camera);
    const activeIds = new Set();

    // Compute safe projection band so chips NEVER clip left/right edges or overlap top bar / detail pill / bottom text
    const pillBottom =
      this.detailPill && !this.detailPill.hidden
        ? this.detailPill.getBoundingClientRect().bottom - rect.top + 16
        : 0;
    const minY = Math.max(88, h * 0.14, pillBottom);
    const maxY = Math.min(h * 0.45, h - 340);
    const safeMaxY = Math.max(minY + 26, maxY);

    const projected = [];
    anchors.forEach((anchor) => {
      const p = anchor.worldPos.clone().project(this.camera);
      if (p.z > 1) return; // behind camera
      const rawX = (p.x * 0.5 + 0.5) * w;
      const py = Math.min(safeMaxY, Math.max(minY, (-p.y * 0.5 + 0.5) * h));
      projected.push({ anchor, x: rawX, y: py });
      activeIds.add(anchor.id);
    });

    // Remove stale chips
    this.chipElements.forEach((el, id) => {
      if (!activeIds.has(id)) {
        el.remove();
        this.chipElements.delete(id);
      }
    });

    // Create / update chip contents first so we can clamp with real widths
    projected.forEach((entry) => {
      const { anchor } = entry;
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
      if (dotEl && anchor.color) dotEl.style.background = anchor.color;
      const valTxt = (anchor.value || '').trim();
      const lblTxt = (anchor.label || '').trim();
      const sameText = valTxt && lblTxt && valTxt.toLowerCase() === lblTxt.toLowerCase();
      if (valEl) {
        valEl.textContent = valTxt;
        valEl.hidden = !valTxt;
      }
      if (lblEl) {
        lblEl.textContent = sameText ? '' : lblTxt;
        lblEl.hidden = Boolean(sameText || !lblTxt);
      }

      btn.classList.toggle('is-focus', Boolean(anchor.isFocus));
      btn.classList.toggle('is-selected', anchor.id === this.selectedId);
      btn.setAttribute('aria-pressed', String(anchor.id === this.selectedId));

      const halfW = Math.min(90, Math.max(46, (btn.offsetWidth || 120) / 2));
      const minX = halfW + 10;
      const maxX = Math.max(minX, w - halfW - 10);
      entry.x = Math.min(maxX, Math.max(minX, entry.x));
      entry.btn = btn;
    });

    // Lightweight anti-overlap vertical nudge between projected chips
    projected.sort((a, b) => a.y - b.y);
    for (let i = 1; i < projected.length; i += 1) {
      const prev = projected[i - 1];
      const cur = projected[i];
      if (Math.abs(cur.x - prev.x) < 126 && cur.y - prev.y < 30) {
        cur.y = Math.min(safeMaxY, prev.y + 32);
      }
    }

    projected.forEach(({ btn, x, y }) => {
      if (btn) {
        btn.style.transform = `translate3d(${Math.round(x)}px, ${Math.round(y)}px, 0) translate(-50%, -50%)`;
      }
    });
  }

  _renderSingleFrame(dt) {
    if (!this.renderer || !this.scene || !this.camera) return;
    this._updateCamera(dt);
    if (this.template) {
      this.template.update(dt, this.elapsed);
    }
    this.renderer.render(this.scene, this.camera);
    this._projectLabelChips();
  }

  _loop(now) {
    if (!this.mounted) return;
    const rawDt = (now - this.lastFrameTime) / 1000;
    this.lastFrameTime = now;
    const dt = Math.min(0.05, Math.max(0.001, rawDt));

    if (!this.isPaused) {
      this.elapsed += dt;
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

    if (this.template) {
      try {
        this.template.dispose();
      } catch {
        // Ignore disposal errors
      }
      this.template = null;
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
        // Ignore renderer dispose errors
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
    this.detailPill = null;
    this.hintEl = null;
    this.container = null;
    this.story = null;
    this.currentBeat = null;
    this.selectedId = '';
    this.firstFrameDrawn = false;
  }
}
