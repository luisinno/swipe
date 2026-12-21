/* ==========================================================================
   Swipe 3D — Closed Template: `red` (3D Node Graph + Glowing Pulses)
   - Zero per-article hardcoding: driven 100% by `story.beats[].objects`
   - Nodes light up & edges stream warm pulses sequentially beat-by-beat
   - Warm editorial studio palette (ZERO blues/cyans)
   ========================================================================== */

export function createRedTemplate({ THREE, story, scene, reducedMotion }) {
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
  root.position.set(0, 0.35, 0);
  scene.add(root);

  // 1. Collect all unique nodes & edges across beats
  const allNodes = new Map();
  const allEdges = new Map();

  story.beats.forEach((beat) => {
    beat.objects.forEach((obj) => {
      if (obj.kind === 'node' && !allNodes.has(obj.id)) {
        allNodes.set(obj.id, obj);
      } else if (obj.kind === 'edge' && !allEdges.has(obj.id)) {
        allEdges.set(obj.id, obj);
      }
    });
  });

  // 2. Build 3D nodes (faceted core + subtle orbital ring)
  const coreGeo = trackGeo(new THREE.IcosahedronGeometry(1, 2));
  const ringGeo = trackGeo(new THREE.TorusGeometry(1.42, 0.05, 10, 48));
  const nodeEntries = new Map();
  const interactiveMeshes = [];

  allNodes.forEach((node, id) => {
    const color = new THREE.Color(node.color || story.palette.accent);
    const holder = new THREE.Group();
    const basePos = new THREE.Vector3(node.pos[0], node.pos[1], node.pos[2]);
    holder.position.copy(basePos);

    const coreMat = trackMat(
      new THREE.MeshStandardMaterial({
        color,
        emissive: color,
        emissiveIntensity: 0.38,
        roughness: 0.28,
        metalness: 0.18
      })
    );
    const core = new THREE.Mesh(coreGeo, coreMat);
    core.scale.setScalar(node.size || 0.34);
    core.userData.storyObject = {
      id: node.id,
      label: node.label,
      value: node.value,
      detail: node.detail,
      color: node.color
    };
    interactiveMeshes.push(core);

    const ringMat = trackMat(
      new THREE.MeshBasicMaterial({
        color: new THREE.Color('#F7F3EE'),
        transparent: true,
        opacity: 0.32
      })
    );
    const ring = new THREE.Mesh(ringGeo, ringMat);
    ring.scale.setScalar(node.size || 0.34);
    ring.rotation.x = Math.PI / 3;

    holder.add(core, ring);
    root.add(holder);

    nodeEntries.set(id, {
      data: node,
      holder,
      core,
      coreMat,
      ring,
      ringMat,
      basePos,
      baseSize: node.size || 0.34,
      scaleFactor: 0.6,
      active: false,
      isFocus: false,
      phase: (basePos.x * 1.3 + basePos.y * 0.9)
    });
  });

  // 3. Build curved tubular edges + traveling luminous pulse particles
  const pulseGeo = trackGeo(new THREE.SphereGeometry(0.068, 12, 10));
  const edgeEntries = new Map();

  allEdges.forEach((edge, id) => {
    const fromN = nodeEntries.get(edge.from_id);
    const toN = nodeEntries.get(edge.to_id);
    if (!fromN || !toN) return;

    const p0 = fromN.basePos.clone();
    const p2 = toN.basePos.clone();
    const mid = p0.clone().add(p2).multiplyScalar(0.5);
    // Subtle graceful arc in Z/Y so edges never look flat
    mid.z += 0.28;
    mid.y += 0.12;

    const curve = new THREE.QuadraticBezierCurve3(p0, mid, p2);
    const tubeGeo = trackGeo(new THREE.TubeGeometry(curve, 32, 0.026, 8, false));
    const tubeMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: new THREE.Color('#5A4C41'),
        emissive: new THREE.Color(story.palette.secondary),
        emissiveIntensity: 0.1,
        roughness: 0.45,
        transparent: true,
        opacity: 0.32
      })
    );
    const tubeMesh = new THREE.Mesh(tubeGeo, tubeMat);

    const pulseMat = trackMat(
      new THREE.MeshBasicMaterial({
        color: new THREE.Color('#F7F3EE')
      })
    );
    const pulseMesh = new THREE.Mesh(pulseGeo, pulseMat);
    pulseMesh.visible = false;

    root.add(tubeMesh, pulseMesh);
    edgeEntries.set(id, {
      data: edge,
      curve,
      tubeMesh,
      tubeMat,
      pulseMesh,
      active: false,
      offset: (edgeEntries.size * 0.27) % 1
    });
  });

  let focusId = '';
  let selectedId = '';

  function setBeat(beat, beatIndex = 0) {
    const activeNodeIds = new Set();
    const beatEdgeIds = new Set();

    beat.objects.forEach((obj) => {
      if (obj.kind === 'node') {
        activeNodeIds.add(obj.id);
        const entry = nodeEntries.get(obj.id);
        if (entry) {
          entry.data = obj;
          entry.core.userData.storyObject = {
            id: obj.id,
            label: obj.label,
            value: obj.value,
            detail: obj.detail,
            color: obj.color
          };
        }
      } else if (obj.kind === 'edge') {
        beatEdgeIds.add(obj.id);
      }
    });

    focusId = beat.interactive?.focus_id || Array.from(activeNodeIds)[0] || '';

    nodeEntries.forEach((entry, id) => {
      entry.active = activeNodeIds.has(id);
      entry.isFocus = id === focusId;
    });

    edgeEntries.forEach((entry, id) => {
      const fromActive = activeNodeIds.has(entry.data.from_id);
      const toActive = activeNodeIds.has(entry.data.to_id);
      const beatAllows =
        beatEdgeIds.has(id) ||
        (fromActive && toActive && beatIndex >= (entry.data.active_from_beat || 0));
      entry.active = beatAllows;
    });
  }

  function setSelected(objectId) {
    selectedId = objectId || '';
  }

  function update(dt, elapsed) {
    const ease = reducedMotion ? 1 : Math.min(1, dt * 6.0);

    nodeEntries.forEach((entry, id) => {
      const isSel = id === selectedId;
      const targetScale = !entry.active ? 0.52 : isSel ? 1.38 : entry.isFocus ? 1.18 : 0.96;
      entry.scaleFactor += (targetScale - entry.scaleFactor) * ease;
      const s = entry.baseSize * entry.scaleFactor;
      entry.core.scale.setScalar(s);
      entry.ring.scale.setScalar(s * (entry.isFocus || isSel ? 1.12 : 0.95));

      if (!reducedMotion) {
        entry.holder.position.y = entry.basePos.y + Math.sin(elapsed * 1.4 + entry.phase) * 0.06;
        entry.ring.rotation.z = elapsed * 0.55 + entry.phase;
        entry.ring.rotation.y = elapsed * 0.32;
      }

      entry.coreMat.emissiveIntensity = !entry.active
        ? 0.08
        : isSel
          ? 1.15
          : entry.isFocus
            ? 0.78
            : 0.36;
      entry.coreMat.opacity = entry.active ? 1 : 0.35;
      entry.coreMat.transparent = !entry.active;
      entry.ringMat.opacity = !entry.active ? 0.08 : isSel || entry.isFocus ? 0.72 : 0.25;
    });

    edgeEntries.forEach((entry) => {
      const targetOp = entry.active ? 0.92 : 0.16;
      const targetEmissive = entry.active ? 0.58 : 0.04;
      entry.tubeMat.opacity += (targetOp - entry.tubeMat.opacity) * ease;
      entry.tubeMat.emissiveIntensity += (targetEmissive - entry.tubeMat.emissiveIntensity) * ease;
      entry.tubeMat.color.set(entry.active ? story.palette.secondary : '#473D38');

      if (entry.active && !reducedMotion) {
        entry.pulseMesh.visible = true;
        const t = (elapsed * 0.55 + entry.offset) % 1;
        entry.pulseMesh.position.copy(entry.curve.getPoint(t));
      } else {
        entry.pulseMesh.visible = false;
      }
    });
  }

  function getInteractiveMeshes() {
    return interactiveMeshes.filter((m) => {
      const entry = nodeEntries.get(m.userData?.storyObject?.id);
      return Boolean(entry && entry.active);
    });
  }

  function getLabelAnchors() {
    const anchors = [];
    root.updateWorldMatrix(true, false);
    const temp = new THREE.Vector3();
    nodeEntries.forEach((entry, id) => {
      if (!entry.active) return;
      entry.holder.getWorldPosition(temp);
      anchors.push({
        id,
        label: entry.data.label,
        value: entry.data.value,
        detail: entry.data.detail,
        color: entry.data.color,
        worldPos: temp.clone().add(new THREE.Vector3(0, entry.baseSize + 0.18, 0)),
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
