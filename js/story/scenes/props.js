/* ==========================================================================
   Swipe 3D — Interactive Desk/Screen Props (`props.js`)
   - Mounts the story's protagonist 3D prop (`globo`, `red`, `grafica`) on
     the scenario workbench/screen using 100% real data from `shot.prop.data`
   - Raycastable interactive meshes (`userData.storyObject`) + warm highlights
   - ZERO blues/cyans anywhere
   ========================================================================== */

import { createGloboTemplate } from '../templates/globo.js';
import { createGraficaTemplate } from '../templates/grafica.js';
import { createRedTemplate } from '../templates/red.js';

function createGenericStagePropTemplate({ THREE, propType, story, scene, reducedMotion }) {
  const group = new THREE.Group();
  scene.add(group);
  const disposables = { geometries: [], materials: [] };
  const trackG = (g) => { disposables.geometries.push(g); return g; };
  const trackM = (m) => { disposables.materials.push(m); return m; };

  const allObjs = [];
  const seen = new Set();
  for (const beat of story.beats || []) {
    for (const o of beat.objects || []) {
      if (o?.id && !seen.has(o.id)) {
        seen.add(o.id);
        allObjs.push(o);
      }
    }
  }
  const items = allObjs.slice(0, 4);
  const warmPalette = ['#EF5A6F', '#F58529', '#E59A3C', '#4E9A74', '#A64D79'];
  const entries = [];
  const interactiveMeshes = [];
  let activeIds = new Set(items.map((i) => i.id));
  let focusId = items[0]?.id || '';
  let selectedId = null;

  // Base warm stage plate
  const baseMat = trackM(new THREE.MeshStandardMaterial({ color: new THREE.Color('#2B2420'), roughness: 0.78, flatShading: true }));
  const base = new THREE.Mesh(trackG(new THREE.CylinderGeometry(1.15, 1.25, 0.12, 16)), baseMat);
  base.position.y = -0.58;
  group.add(base);

  if (propType === 'orbita') {
    // Central glowing warm body + orbiting spheres
    const coreMat = trackM(new THREE.MeshStandardMaterial({ color: new THREE.Color('#F58529'), emissive: new THREE.Color('#F58529'), emissiveIntensity: 0.45, roughness: 0.35, flatShading: true }));
    const core = new THREE.Mesh(trackG(new THREE.IcosahedronGeometry(0.32, 1)), coreMat);
    group.add(core);
    items.forEach((obj, idx) => {
      const radius = 0.62 + idx * 0.24;
      const ringMat = trackM(new THREE.MeshBasicMaterial({ color: new THREE.Color('#D99B43'), transparent: true, opacity: 0.35 }));
      const ring = new THREE.Mesh(trackG(new THREE.TorusGeometry(radius, 0.015, 6, 36)), ringMat);
      ring.rotation.x = Math.PI / 2 + idx * 0.14;
      group.add(ring);
      const col = obj.color || warmPalette[idx % warmPalette.length];
      const mat = trackM(new THREE.MeshStandardMaterial({ color: new THREE.Color(col), emissive: new THREE.Color(col), emissiveIntensity: 0.25, roughness: 0.4, flatShading: true }));
      const mesh = new THREE.Mesh(trackG(new THREE.IcosahedronGeometry(0.15, 1)), mat);
      mesh.userData.storyObject = obj;
      group.add(mesh);
      interactiveMeshes.push(mesh);
      entries.push({ obj, mesh, mat, radius, angleOffset: idx * 1.9, tilt: idx * 0.14 });
    });
  } else if (propType === 'comparativa') {
    // Side-by-side animated comparison pillars
    const pair = items.slice(0, 2);
    pair.forEach((obj, idx) => {
      const col = obj.color || (idx === 0 ? '#8E837B' : '#EF5A6F');
      const mat = trackM(new THREE.MeshStandardMaterial({ color: new THREE.Color(col), emissive: new THREE.Color(col), emissiveIntensity: 0.18, roughness: 0.45, flatShading: true }));
      const h = idx === 0 ? 0.55 : 0.95;
      const mesh = new THREE.Mesh(trackG(new THREE.BoxGeometry(0.48, h, 0.48)), mat);
      mesh.position.set(idx === 0 ? -0.45 : 0.45, -0.5 + h / 2, 0);
      mesh.userData.storyObject = obj;
      group.add(mesh);
      interactiveMeshes.push(mesh);
      entries.push({ obj, mesh, mat, baseY: -0.5 + h / 2 });
    });
  } else if (propType === 'linea-tiempo') {
    // Warm timeline rail with sequential milestone nodes
    const railMat = trackM(new THREE.MeshStandardMaterial({ color: new THREE.Color('#D99B43'), roughness: 0.5 }));
    const rail = new THREE.Mesh(trackG(new THREE.BoxGeometry(1.9, 0.05, 0.05)), railMat);
    rail.position.y = -0.15;
    group.add(rail);
    items.forEach((obj, idx) => {
      const t = items.length > 1 ? idx / (items.length - 1) : 0.5;
      const x = -0.82 + t * 1.64;
      const col = obj.color || warmPalette[idx % warmPalette.length];
      const mat = trackM(new THREE.MeshStandardMaterial({ color: new THREE.Color(col), emissive: new THREE.Color(col), emissiveIntensity: 0.22, roughness: 0.4, flatShading: true }));
      const mesh = new THREE.Mesh(trackG(new THREE.CylinderGeometry(0.11, 0.11, 0.36 + idx * 0.14, 10)), mat);
      mesh.position.set(x, -0.15 + (0.36 + idx * 0.14) / 2, 0);
      mesh.userData.storyObject = obj;
      group.add(mesh);
      interactiveMeshes.push(mesh);
      entries.push({ obj, mesh, mat, baseY: mesh.position.y });
    });
  } else {
    // `objeto`: assembled warm central sculptural monument built from primitives
    items.forEach((obj, idx) => {
      const col = obj.color || warmPalette[idx % warmPalette.length];
      const mat = trackM(new THREE.MeshStandardMaterial({ color: new THREE.Color(col), emissive: new THREE.Color(col), emissiveIntensity: 0.22, roughness: 0.42, flatShading: true }));
      const geo =
        idx % 3 === 0
          ? trackG(new THREE.BoxGeometry(0.55 - idx * 0.07, 0.24, 0.55 - idx * 0.07))
          : idx % 3 === 1
            ? trackG(new THREE.OctahedronGeometry(0.24, 0))
            : trackG(new THREE.TorusGeometry(0.26, 0.06, 8, 20));
      const mesh = new THREE.Mesh(geo, mat);
      const baseY = -0.34 + idx * 0.34;
      mesh.position.set(0, baseY, 0);
      mesh.userData.storyObject = obj;
      group.add(mesh);
      interactiveMeshes.push(mesh);
      entries.push({ obj, mesh, mat, baseY });
    });
  }

  return {
    group,
    setBeat(beat) {
      activeIds = new Set((beat?.objects || []).map((o) => o.id));
      focusId = beat?.interactive?.focus_id || beat?.objects?.[0]?.id || '';
    },
    setSelected(id) {
      selectedId = id;
    },
    update(dt, elapsed) {
      entries.forEach((e, idx) => {
        const isActive = activeIds.size === 0 || activeIds.has(e.obj.id);
        const isHighlighted = selectedId === e.obj.id || (!selectedId && focusId === e.obj.id);
        const targetScale = isActive ? (isHighlighted ? 1.18 : 1.0) : 0.45;
        e.mesh.scale.lerp(new THREE.Vector3(targetScale, targetScale, targetScale), Math.min(1, dt * 8));
        e.mat.emissiveIntensity = isHighlighted ? 0.55 : isActive ? 0.22 : 0.04;
        if (propType === 'orbita') {
          const ang = (reducedMotion ? 0 : elapsed * (0.9 - idx * 0.14)) + e.angleOffset;
          e.mesh.position.set(Math.cos(ang) * e.radius, Math.sin(ang) * e.radius * Math.sin(e.tilt), Math.sin(ang) * e.radius * Math.cos(e.tilt));
        } else if (!reducedMotion && propType === 'objeto') {
          e.mesh.rotation.y = elapsed * (0.5 + idx * 0.15);
          e.mesh.position.y = e.baseY + Math.sin(elapsed * 2.4 + idx) * 0.03;
        }
      });
    },
    getInteractiveMeshes: () => interactiveMeshes,
    getLabelAnchors() {
      const out = [];
      for (const e of entries) {
        if (activeIds.size > 0 && !activeIds.has(e.obj.id)) continue;
        const pos = new THREE.Vector3();
        e.mesh.getWorldPosition(pos);
        pos.y += 0.28;
        out.push({
          id: e.obj.id,
          label: e.obj.label || e.obj.id,
          value: e.obj.display_value || e.obj.value || '',
          detail: e.obj.detail || '',
          color: e.obj.color || '#EF5A6F',
          worldPos: pos,
          isFocus: selectedId === e.obj.id || (!selectedId && focusId === e.obj.id)
        });
      }
      return out;
    },
    dispose() {
      disposables.geometries.forEach((g) => g.dispose());
      disposables.materials.forEach((m) => m.dispose());
    }
  };
}

const PROP_FACTORIES = {
  globo: createGloboTemplate,
  grafica: createGraficaTemplate,
  red: createRedTemplate
};

/**
 * Mounts any of the 7 closed data-driven templates (`globo`, `grafica`, `red`,
 * `comparativa`, `linea-tiempo`, `orbita`, `objeto`) as an interactive tabletop /
 * studio display prop alongside Cora and Naro, with keyword-triggered pulse.
 */
export function createStoryProp({ THREE, story, scene, anchorPos, reducedMotion = false }) {
  const propType = story.shots?.find((s) => s.prop?.type)?.prop?.type || story.template || 'objeto';
  const factory = PROP_FACTORIES[propType];

  // Build synthetic beats view across all shots so the closed template pre-allocates
  // every marker/arc/bar/node smoothly across the entire acted story!
  const syntheticBeats = (story.shots || [])
    .filter((s) => s.prop && s.prop.type === propType && Array.isArray(s.prop.data) && s.prop.data.length > 0)
    .map((s) => ({
      id: s.id,
      objects: s.prop.data,
      interactive: { focus_id: s.prop.focus_id || '' }
    }));

  if (syntheticBeats.length === 0) return null;

  const holder = new THREE.Group();
  holder.position.copy(anchorPos);
  scene.add(holder);

  const syntheticStory = {
    version: 1,
    template: propType,
    palette: story.palette,
    beats: syntheticBeats
  };

  // Mount template inside `holder` rather than world root so we can scale & place it on the desk!
  const templateCtrl = factory
    ? factory({ THREE, story: syntheticStory, scene: holder, reducedMotion })
    : createGenericStagePropTemplate({ THREE, propType, story: syntheticStory, scene: holder, reducedMotion });

  let baseScale = 0.34;
  // Scale each prop tastefully so it fits between Cora (-0.95) and Naro (+0.95) without clipping!
  if (propType === 'globo') {
    baseScale = 0.35;
    templateCtrl.group.position.set(0, 0.08, 0);
  } else if (propType === 'grafica') {
    baseScale = 0.31;
    templateCtrl.group.position.set(0, -0.50, -0.02);
  } else if (propType === 'red') {
    baseScale = 0.28;
    templateCtrl.group.position.set(0, 0.08, 0);
  } else {
    baseScale = 0.42;
    templateCtrl.group.position.set(0, -0.18, 0);
  }
  templateCtrl.group.scale.setScalar(baseScale);

  // Subtle pedestal stand beneath tabletop globe
  const standDisposables = [];
  if (propType === 'globo') {
    const standGeo = new THREE.CylinderGeometry(0.14, 0.24, 0.12, 12);
    const standMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color('#D99B43'),
      roughness: 0.4,
      metalness: 0.45,
      flatShading: true
    });
    const stand = new THREE.Mesh(standGeo, standMat);
    stand.position.set(0, -0.52, 0);
    holder.add(stand);
    standDisposables.push(standGeo, standMat);
  }

  let focusMarkerLon = null;
  let pulseTimer = 0;

  function triggerPulse(objectId = null) {
    if (objectId) templateCtrl.setSelected(objectId);
    if (!reducedMotion) pulseTimer = 0.48;
  }

  function setShot(shot, shotIndex) {
    if (!shot?.prop || !Array.isArray(shot.prop.data) || shot.prop.data.length === 0) return;

    templateCtrl.setBeat(
      {
        id: shot.id,
        objects: shot.prop.data,
        interactive: { focus_id: shot.prop.focus_id || '' }
      },
      shotIndex
    );

    if (propType === 'globo') {
      const focusObj =
        shot.prop.data.find((o) => o.kind === 'marker' && o.id === shot.prop.focus_id) ||
        shot.prop.data.find((o) => o.kind === 'marker');
      if (focusObj && Number.isFinite(focusObj.lon)) {
        focusMarkerLon = focusObj.lon;
      }
    }
  }

  function setSelected(objectId) {
    templateCtrl.setSelected(objectId);
  }

  function update(dt, elapsed) {
    templateCtrl.update(dt, elapsed);

    // Keyword-triggered crisp elastic pop on the 3D prop!
    if (pulseTimer > 0) {
      pulseTimer = Math.max(0, pulseTimer - dt);
      const kick = Math.sin((pulseTimer / 0.48) * Math.PI) * 0.16;
      templateCtrl.group.scale.setScalar(baseScale * (1 + kick));
    } else {
      templateCtrl.group.scale.setScalar(baseScale);
    }

    // Smoothly turn tabletop globe so the active focus marker faces the studio camera (+Z)!
    if (propType === 'globo' && focusMarkerLon !== null) {
      const targetRotY = -Math.PI / 2 - (focusMarkerLon * Math.PI) / 180;
      let diff = targetRotY - templateCtrl.group.rotation.y;
      while (diff > Math.PI) diff -= Math.PI * 2;
      while (diff < -Math.PI) diff += Math.PI * 2;
      templateCtrl.group.rotation.y += diff * (reducedMotion ? 1 : Math.min(1, dt * 3.6));
    }
  }

  function getInteractiveMeshes() {
    return templateCtrl.getInteractiveMeshes();
  }

  function getLabelAnchors(camera) {
    return templateCtrl.getLabelAnchors(camera);
  }

  function dispose() {
    templateCtrl.dispose();
    standDisposables.forEach((d) => d.dispose());
    scene.remove(holder);
  }

  return {
    type: propType,
    group: holder,
    setShot,
    setSelected,
    triggerPulse,
    update,
    getInteractiveMeshes,
    getLabelAnchors,
    dispose
  };
}
