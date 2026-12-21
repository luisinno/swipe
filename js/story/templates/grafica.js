/* ==========================================================================
   Swipe 3D — Closed Template: `grafica` (3D Animated Bars & Optional Line)
   - Zero per-article hardcoding: driven 100% by `story.beats[].objects`
   - Animates bars cleanly from 0 to real verified values beat-by-beat
   - Warm editorial studio palette (ZERO blues/cyans)
   ========================================================================== */

const MAX_BAR_HEIGHT = 2.35;

export function createGraficaTemplate({ THREE, story, scene, reducedMotion }) {
  const disposables = { geometries: [], materials: [] };
  const trackGeo = (g) => {
    disposables.geometries.push(g);
    return g;
  };
  const trackMat = (m) => {
    disposables.materials.push(m);
    return m;
  };

  const root = new THREE.Group();
  root.position.set(0, -0.55, 0);
  scene.add(root);

  // 1. Collect all unique bars/points across all beats to preserve stable X layout
  const orderedIds = [];
  const objMeta = new Map();
  let globalMax = 1;

  story.beats.forEach((beat) => {
    beat.objects.forEach((obj) => {
      if (obj.kind !== 'bar' && obj.kind !== 'point') return;
      if (!objMeta.has(obj.id)) {
        orderedIds.push(obj.id);
        objMeta.set(obj.id, obj);
      }
      globalMax = Math.max(globalMax, obj.max_value || obj.value || 1);
    });
  });

  const count = Math.max(1, orderedIds.length);
  const spacing = Math.min(1.22, 3.4 / Math.max(count, 2));
  const totalWidth = (count - 1) * spacing;
  const barWidth = Math.min(0.62, spacing * 0.56);

  // 2. Warm studio floor plate & hairline grid (zero blue)
  const plateWidth = Math.max(3.6, totalWidth + 1.8);
  const plateGeo = trackGeo(new THREE.BoxGeometry(plateWidth, 0.08, 2.2));
  const plateMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: new THREE.Color('#221D1B'),
      roughness: 0.85,
      metalness: 0.08
    })
  );
  const plate = new THREE.Mesh(plateGeo, plateMat);
  plate.position.set(0, -0.05, 0);
  root.add(plate);

  // Back reference grid lines (25%, 50%, 75%, 100%)
  const lineMat = trackMat(
    new THREE.LineBasicMaterial({
      color: new THREE.Color('#5A4C41'),
      transparent: true,
      opacity: 0.42
    })
  );
  for (let step = 0; step <= 4; step += 1) {
    const y = (step / 4) * MAX_BAR_HEIGHT;
    const pts = [
      new THREE.Vector3(-plateWidth * 0.46, y, -0.68),
      new THREE.Vector3(plateWidth * 0.46, y, -0.68)
    ];
    const lineGeo = trackGeo(new THREE.BufferGeometry().setFromPoints(pts));
    root.add(new THREE.Line(lineGeo, lineMat));
  }

  // Warm vertical axis on left
  const axisPts = [
    new THREE.Vector3(-plateWidth * 0.46, 0, -0.68),
    new THREE.Vector3(-plateWidth * 0.46, MAX_BAR_HEIGHT + 0.25, -0.68)
  ];
  const axisGeo = trackGeo(new THREE.BufferGeometry().setFromPoints(axisPts));
  const axisMat = trackMat(
    new THREE.LineBasicMaterial({
      color: new THREE.Color('#E59A3C'),
      transparent: true,
      opacity: 0.55
    })
  );
  root.add(new THREE.Line(axisGeo, axisMat));

  // 3. Create 3D bars (or points)
  const entries = new Map();
  const interactiveMeshes = [];
  const pointCoords = [];

  const baseBarGeo = trackGeo(new THREE.BoxGeometry(barWidth, 1, barWidth));
  // Shift unit box so scaling Y grows cleanly upward from y = 0
  baseBarGeo.translate(0, 0.5, 0);

  const capGeo = trackGeo(new THREE.BoxGeometry(barWidth * 1.06, 0.06, barWidth * 1.06));
  const pedestalGeo = trackGeo(new THREE.BoxGeometry(barWidth * 1.24, 0.025, barWidth * 1.24));
  const pointGeo = trackGeo(new THREE.SphereGeometry(0.14, 20, 16));

  orderedIds.forEach((id, idx) => {
    const obj = objMeta.get(id);
    const x = -totalWidth / 2 + idx * spacing;
    const color = new THREE.Color(obj.color || story.palette.accent);
    const targetH = Math.max(0.12, (obj.value / globalMax) * MAX_BAR_HEIGHT);

    if (obj.kind === 'point') {
      const mat = trackMat(
        new THREE.MeshStandardMaterial({
          color,
          emissive: color,
          emissiveIntensity: 0.48,
          roughness: 0.3
        })
      );
      const sphere = new THREE.Mesh(pointGeo, mat);
      sphere.position.set(x, 0.05, 0);
      sphere.userData.storyObject = {
        id: obj.id,
        label: obj.label,
        value: obj.display_value,
        detail: obj.detail,
        color: obj.color
      };
      interactiveMeshes.push(sphere);
      root.add(sphere);
      pointCoords.push(new THREE.Vector3(x, targetH, 0));

      entries.set(id, {
        kind: 'point',
        data: obj,
        x,
        mesh: sphere,
        mat,
        cap: null,
        capMat: null,
        fullHeight: targetH,
        targetHeight: 0.04,
        currentHeight: 0.04,
        active: false,
        isFocus: false
      });
      return;
    }

    // Bar pedestal
    const pedMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: new THREE.Color('#322A27'),
        roughness: 0.7
      })
    );
    const ped = new THREE.Mesh(pedestalGeo, pedMat);
    ped.position.set(x, 0.006, 0);
    root.add(ped);

    // Main bar body
    const mat = trackMat(
      new THREE.MeshStandardMaterial({
        color,
        emissive: color,
        emissiveIntensity: 0.24,
        roughness: 0.34,
        metalness: 0.14
      })
    );
    const mesh = new THREE.Mesh(baseBarGeo, mat);
    mesh.position.set(x, 0.02, 0);
    mesh.scale.set(1, 0.02, 1);
    mesh.userData.storyObject = {
      id: obj.id,
      label: obj.label,
      value: obj.display_value,
      detail: obj.detail,
      color: obj.color
    };
    interactiveMeshes.push(mesh);

    // Luminous warm top cap
    const capMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: new THREE.Color('#F7F3EE'),
        emissive: color,
        emissiveIntensity: 0.65,
        roughness: 0.22
      })
    );
    const cap = new THREE.Mesh(capGeo, capMat);
    cap.position.set(x, 0.05, 0);

    root.add(mesh, cap);

    entries.set(id, {
      kind: 'bar',
      data: obj,
      x,
      mesh,
      mat,
      cap,
      capMat,
      fullHeight: targetH,
      targetHeight: 0.02,
      currentHeight: 0.02,
      active: false,
      isFocus: false
    });
  });

  // Optional connecting 3D curve when `point` series is used
  if (pointCoords.length >= 2) {
    const curve = new THREE.CatmullRomCurve3(pointCoords);
    const tubeGeo = trackGeo(new THREE.TubeGeometry(curve, 36, 0.028, 8, false));
    const tubeMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: new THREE.Color(story.palette.secondary),
        emissive: new THREE.Color(story.palette.secondary),
        emissiveIntensity: 0.4
      })
    );
    root.add(new THREE.Mesh(tubeGeo, tubeMat));
  }

  let focusId = '';
  let selectedId = '';

  function setBeat(beat) {
    const beatObjMap = new Map();
    beat.objects.forEach((obj) => {
      if (obj.kind === 'bar' || obj.kind === 'point') {
        beatObjMap.set(obj.id, obj);
      }
    });

    focusId = beat.interactive?.focus_id || Array.from(beatObjMap.keys())[0] || '';

    entries.forEach((entry, id) => {
      const beatObj = beatObjMap.get(id);
      if (beatObj) {
        entry.active = true;
        entry.data = beatObj;
        const maxRef = Math.max(globalMax, beatObj.max_value || 1);
        entry.targetHeight = Math.max(0.14, (beatObj.value / maxRef) * MAX_BAR_HEIGHT);
        entry.mesh.userData.storyObject = {
          id: beatObj.id,
          label: beatObj.label,
          value: beatObj.display_value,
          detail: beatObj.detail,
          color: beatObj.color
        };
        if (reducedMotion) {
          entry.currentHeight = entry.targetHeight;
        }
      } else {
        entry.active = false;
        entry.targetHeight = 0.04;
      }
      entry.isFocus = id === focusId;
    });
  }

  function setSelected(objectId) {
    selectedId = objectId || '';
  }

  function update(dt, elapsed) {
    const ease = reducedMotion ? 1 : Math.min(1, dt * 5.2);

    entries.forEach((entry, id) => {
      const isSel = id === selectedId;
      entry.currentHeight += (entry.targetHeight - entry.currentHeight) * ease;
      const h = Math.max(0.02, entry.currentHeight);

      if (entry.kind === 'point') {
        entry.mesh.position.y = h;
        const s = !entry.active ? 0.35 : isSel ? 1.45 : entry.isFocus ? 1.2 : 1.0;
        entry.mesh.scale.setScalar(s);
        entry.mat.emissiveIntensity = isSel ? 1.15 : entry.isFocus ? 0.75 : 0.38;
        return;
      }

      const widthBoost = isSel ? 1.14 : entry.isFocus ? 1.05 : 1.0;
      entry.mesh.scale.set(widthBoost, h, widthBoost);
      entry.cap.position.y = h + 0.045;
      entry.cap.scale.set(widthBoost, 1, widthBoost);
      entry.cap.visible = entry.active && h > 0.08;

      const pulse = !reducedMotion && (isSel || entry.isFocus) ? Math.sin(elapsed * 3.4) * 0.14 : 0;
      entry.mat.emissiveIntensity = !entry.active
        ? 0.06
        : isSel
          ? 0.82 + pulse
          : entry.isFocus
            ? 0.45 + pulse
            : 0.22;
      entry.mat.opacity = entry.active ? 1 : 0.35;
      entry.mat.transparent = !entry.active;
      entry.capMat.emissiveIntensity = isSel ? 1.2 : entry.isFocus ? 0.85 : 0.5;
    });
  }

  function getInteractiveMeshes() {
    return interactiveMeshes.filter((m) => {
      const entry = entries.get(m.userData?.storyObject?.id);
      return Boolean(entry && entry.active);
    });
  }

  function getLabelAnchors() {
    const anchors = [];
    root.updateWorldMatrix(true, false);
    const temp = new THREE.Vector3();
    entries.forEach((entry, id) => {
      if (!entry.active) return;
      temp.set(entry.x, Math.max(entry.currentHeight, entry.targetHeight) + 0.28, 0);
      temp.applyMatrix4(root.matrixWorld);
      anchors.push({
        id,
        label: entry.data.label,
        value: entry.data.display_value,
        detail: entry.data.detail,
        color: entry.data.color,
        worldPos: temp.clone(),
        isFocus: entry.isFocus || id === selectedId
      });
    });
    return anchors;
  }

  function dispose() {
    disposables.geometries.forEach((g) => g.dispose());
    disposables.materials.forEach((m) => m.dispose());
    scene.remove(root);
  }

  return {
    group: root,
    setBeat,
    setSelected,
    update,
    getInteractiveMeshes,
    getLabelAnchors,
    dispose
  };
}
