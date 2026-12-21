/* ==========================================================================
   Swipe 3D — Closed Template: `globo` (Warm Stylized 3D Globe + Pins + Arcs)
   - Zero per-article hardcoding: driven 100% by `story.beats[].objects`
   - Zero blues/cyans: charcoal oceans `#1D1917`, warm bronze continents `#5A4C41`,
     coral `#EF5A6F`, orange `#F58529`, amber `#E59A3C`, ivory `#F7F3EE`
   ========================================================================== */

const GLOBE_RADIUS = 1.52;

// Stylized simplified geographic continent polygons (lon, lat) for procedural CanvasTexture
const CONTINENT_POLYGONS = [
  // North America
  [
    [-166, 65], [-140, 70], [-110, 68], [-82, 62], [-64, 48], [-76, 35],
    [-82, 25], [-97, 26], [-92, 16], [-80, 9], [-88, 14], [-105, 20],
    [-116, 32], [-125, 48], [-145, 60]
  ],
  // Greenland
  [[-52, 60], [-42, 62], [-22, 72], [-26, 82], [-56, 80], [-60, 70]],
  // South America
  [
    [-80, 10], [-62, 10], [-50, 2], [-35, -7], [-40, -22], [-54, -35],
    [-66, -54], [-74, -48], [-72, -18], [-81, -4]
  ],
  // Europe
  [
    [-10, 36], [4, 43], [14, 45], [26, 40], [38, 46], [56, 56], [54, 68],
    [28, 71], [10, 64], [4, 53], [-5, 48], [-9, 42]
  ],
  // Africa
  [
    [-17, 15], [-6, 35], [10, 37], [32, 31], [43, 12], [51, 11], [41, -12],
    [33, -26], [20, -35], [12, -17], [9, 4], [-8, 5]
  ],
  // Asia
  [
    [36, 42], [58, 52], [68, 70], [106, 76], [146, 70], [170, 64], [144, 48],
    [130, 35], [121, 24], [106, 10], [98, 16], [88, 22], [78, 8], [68, 24],
    [54, 24], [48, 30], [36, 36]
  ],
  // Maritime SE Asia / Indonesia arc
  [[96, 5], [106, -6], [120, -9], [130, -5], [116, -2], [103, 1]],
  // Australia
  [[114, -22], [130, -12], [145, -16], [153, -28], [146, -38], [130, -33], [115, -34]],
  // Antarctica band
  [[-180, -72], [-120, -70], [-60, -66], [0, -71], [60, -68], [120, -70], [180, -72], [180, -90], [-180, -90]]
];

function latLonToVec3(THREE, lat, lon, radius = GLOBE_RADIUS) {
  const phi = (90 - lat) * (Math.PI / 180);
  const theta = (lon + 180) * (Math.PI / 180);
  const x = -radius * Math.sin(phi) * Math.cos(theta);
  const z = radius * Math.sin(phi) * Math.sin(theta);
  const y = radius * Math.cos(phi);
  return new THREE.Vector3(x, y, z);
}

function buildWarmGlobeTexture(THREE) {
  const w = 1024;
  const h = 512;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');

  // Warm charcoal ocean gradient (zero blue)
  const bgGrad = ctx.createLinearGradient(0, 0, 0, h);
  bgGrad.addColorStop(0, '#25201D');
  bgGrad.addColorStop(0.5, '#1D1917');
  bgGrad.addColorStop(1, '#25201D');
  ctx.fillStyle = bgGrad;
  ctx.fillRect(0, 0, w, h);

  // Fine warm graticule lines (lat/lon meridians)
  ctx.strokeStyle = 'rgba(229, 154, 60, 0.10)';
  ctx.lineWidth = 1;
  for (let lon = -180; lon <= 180; lon += 30) {
    const x = ((lon + 180) / 360) * w;
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, h);
    ctx.stroke();
  }
  for (let lat = -60; lat <= 60; lat += 30) {
    const y = ((90 - lat) / 180) * h;
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(w, y);
    ctx.stroke();
  }

  // Equator accent line
  ctx.strokeStyle = 'rgba(245, 133, 41, 0.18)';
  ctx.beginPath();
  ctx.moveTo(0, h / 2);
  ctx.lineTo(w, h / 2);
  ctx.stroke();

  // Warm earth / bronze continents
  ctx.fillStyle = '#5A4C41';
  ctx.strokeStyle = '#7E6A5A';
  ctx.lineWidth = 1.6;
  ctx.lineJoin = 'round';

  CONTINENT_POLYGONS.forEach((poly) => {
    ctx.beginPath();
    poly.forEach(([lon, lat], idx) => {
      const x = ((lon + 180) / 360) * w;
      const y = ((90 - lat) / 180) * h;
      if (idx === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
  });

  // Subtle warm stipple texture for tactile depth
  ctx.fillStyle = 'rgba(247, 243, 238, 0.04)';
  for (let i = 0; i < 420; i += 1) {
    const sx = (i * 97) % w;
    const sy = (i * 53) % h;
    ctx.fillRect(sx, sy, 2, 2);
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.needsUpdate = true;
  return texture;
}

export function createGloboTemplate({ THREE, story, scene, reducedMotion }) {
  const disposables = { geometries: [], materials: [], textures: [] };
  const trackGeo = (g) => {
    disposables.geometries.push(g);
    return g;
  };
  const trackMat = (m) => {
    disposables.materials.push(m);
    return m;
  };

  const root = new THREE.Group();
  root.position.set(0, 0.25, 0);
  // Align lon=0 to +Z and +lon eastward so `camera.azimuth = lon * PI/180` faces the exact marker
  root.rotation.y = -Math.PI / 2;
  scene.add(root);

  // 1. Globe body
  const globeTex = buildWarmGlobeTexture(THREE);
  disposables.textures.push(globeTex);

  const globeGeo = trackGeo(new THREE.SphereGeometry(GLOBE_RADIUS, 48, 36));
  const globeMat = trackMat(
    new THREE.MeshStandardMaterial({
      map: globeTex,
      roughness: 0.78,
      metalness: 0.12
    })
  );
  const globeMesh = new THREE.Mesh(globeGeo, globeMat);
  root.add(globeMesh);

  // Subtle warm atmosphere rim shell
  const haloGeo = trackGeo(new THREE.SphereGeometry(GLOBE_RADIUS * 1.045, 36, 28));
  const haloMat = trackMat(
    new THREE.MeshBasicMaterial({
      color: new THREE.Color('#F58529'),
      transparent: true,
      opacity: 0.08,
      side: THREE.BackSide
    })
  );
  root.add(new THREE.Mesh(haloGeo, haloMat));

  // Delicate equatorial orbital ring
  const orbitGeo = trackGeo(new THREE.TorusGeometry(GLOBE_RADIUS * 1.18, 0.006, 8, 96));
  const orbitMat = trackMat(
    new THREE.MeshBasicMaterial({
      color: new THREE.Color('#E59A3C'),
      transparent: true,
      opacity: 0.22
    })
  );
  const orbitRing = new THREE.Mesh(orbitGeo, orbitMat);
  orbitRing.rotation.x = Math.PI / 2.2;
  root.add(orbitRing);

  // 2. Gather all unique markers & arcs across beats so transitions are continuous
  const allMarkers = new Map();
  const allArcs = new Map();
  story.beats.forEach((beat) => {
    beat.objects.forEach((obj) => {
      if (obj.kind === 'marker' && !allMarkers.has(obj.id)) {
        allMarkers.set(obj.id, obj);
      } else if (obj.kind === 'arc' && !allArcs.has(obj.id)) {
        allArcs.set(obj.id, obj);
      }
    });
  });

  // Shared pin geometries
  const pinHeadGeo = trackGeo(new THREE.SphereGeometry(0.075, 20, 16));
  const pinStemGeo = trackGeo(new THREE.CylinderGeometry(0.012, 0.008, 0.18, 8));
  const pinRingGeo = trackGeo(new THREE.RingGeometry(0.09, 0.135, 28));

  const markerEntries = new Map();
  const interactiveMeshes = [];

  allMarkers.forEach((marker, id) => {
    const pos = latLonToVec3(THREE, marker.lat, marker.lon, GLOBE_RADIUS);
    const normal = pos.clone().normalize();
    const color = new THREE.Color(marker.color || story.palette.accent);

    const holder = new THREE.Group();
    holder.position.copy(pos);
    holder.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), normal);

    const stemMat = trackMat(
      new THREE.MeshStandardMaterial({
        color,
        emissive: color,
        emissiveIntensity: 0.28,
        roughness: 0.4
      })
    );
    const stem = new THREE.Mesh(pinStemGeo, stemMat);
    stem.position.y = 0.09;

    const headMat = trackMat(
      new THREE.MeshStandardMaterial({
        color,
        emissive: color,
        emissiveIntensity: 0.55,
        roughness: 0.28,
        metalness: 0.15
      })
    );
    const head = new THREE.Mesh(pinHeadGeo, headMat);
    head.position.y = 0.20;
    head.userData.storyObject = {
      id: marker.id,
      label: marker.label,
      value: marker.value,
      detail: marker.detail,
      color: marker.color
    };
    interactiveMeshes.push(head);

    const ringMat = trackMat(
      new THREE.MeshBasicMaterial({
        color,
        transparent: true,
        opacity: 0.65,
        side: THREE.DoubleSide
      })
    );
    const ring = new THREE.Mesh(pinRingGeo, ringMat);
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = 0.018;

    holder.add(stem, head, ring);
    holder.visible = false;
    root.add(holder);

    markerEntries.set(id, {
      data: marker,
      holder,
      head,
      headMat,
      ring,
      ringMat,
      surfacePos: pos,
      normal,
      active: false,
      isFocus: false,
      scaleVal: 0.01
    });
  });

  // 3. Build 3D Bézier Arcs between markers
  const beadGeo = trackGeo(new THREE.SphereGeometry(0.042, 12, 10));
  const arcEntries = new Map();

  allArcs.forEach((arc, id) => {
    const fromM = markerEntries.get(arc.from_id);
    const toM = markerEntries.get(arc.to_id);
    if (!fromM || !toM) return;

    const start = fromM.surfacePos.clone().multiplyScalar(1.015);
    const end = toM.surfacePos.clone().multiplyScalar(1.015);
    const dist = start.distanceTo(end);
    const mid = start
      .clone()
      .add(end)
      .multiplyScalar(0.5)
      .normalize()
      .multiplyScalar(GLOBE_RADIUS + Math.min(0.85, 0.28 + dist * 0.24));

    const curve = new THREE.QuadraticBezierCurve3(start, mid, end);
    const tubeGeo = trackGeo(new THREE.TubeGeometry(curve, 44, 0.019, 8, false));
    const totalIndices = tubeGeo.index ? tubeGeo.index.count : tubeGeo.attributes.position.count;
    tubeGeo.setDrawRange(0, 0);

    const color = new THREE.Color(arc.color || story.palette.secondary);
    const tubeMat = trackMat(
      new THREE.MeshStandardMaterial({
        color,
        emissive: color,
        emissiveIntensity: 0.55,
        roughness: 0.35,
        transparent: true,
        opacity: 0.92
      })
    );
    const tubeMesh = new THREE.Mesh(tubeGeo, tubeMat);
    tubeMesh.visible = false;
    tubeMesh.userData.storyObject = {
      id: arc.id,
      label: arc.label || `${fromM.data.label} → ${toM.data.label}`,
      value: 'Conexión',
      detail: arc.detail || '',
      color: arc.color
    };
    interactiveMeshes.push(tubeMesh);

    const beadMat = trackMat(
      new THREE.MeshBasicMaterial({
        color: new THREE.Color('#F7F3EE')
      })
    );
    const bead = new THREE.Mesh(beadGeo, beadMat);
    bead.visible = false;

    root.add(tubeMesh, bead);
    arcEntries.set(id, {
      data: arc,
      curve,
      tubeGeo,
      tubeMesh,
      totalIndices,
      bead,
      active: false,
      progress: 0
    });
  });

  let currentFocusId = '';
  let selectedId = '';

  function setBeat(beat) {
    const activeMarkerIds = new Set();
    const activeArcIds = new Set();

    beat.objects.forEach((obj) => {
      if (obj.kind === 'marker') {
        activeMarkerIds.add(obj.id);
        const entry = markerEntries.get(obj.id);
        if (entry) {
          entry.data = obj;
          entry.head.userData.storyObject = {
            id: obj.id,
            label: obj.label,
            value: obj.value,
            detail: obj.detail,
            color: obj.color
          };
        }
      } else if (obj.kind === 'arc') {
        activeArcIds.add(obj.id);
      }
    });

    currentFocusId = beat.interactive?.focus_id || '';
    if (!markerEntries.has(currentFocusId)) {
      currentFocusId = Array.from(activeMarkerIds)[0] || '';
    }

    markerEntries.forEach((entry, id) => {
      entry.active = activeMarkerIds.has(id);
      entry.isFocus = id === currentFocusId;
      if (entry.active) {
        entry.holder.visible = true;
      }
    });

    arcEntries.forEach((entry, id) => {
      const isNowActive = activeArcIds.has(id);
      if (isNowActive && !entry.active) {
        entry.progress = reducedMotion ? 1 : 0.04;
      }
      entry.active = isNowActive;
      entry.tubeMesh.visible = isNowActive;
      entry.bead.visible = isNowActive && !reducedMotion;
    });
  }

  function setSelected(objectId) {
    selectedId = objectId || '';
  }

  function update(dt, elapsed) {
    if (!reducedMotion) {
      orbitRing.rotation.z = elapsed * 0.14;
    }

    // Animate markers
    markerEntries.forEach((entry, id) => {
      const isSel = id === selectedId;
      const targetScale = !entry.active ? 0.001 : isSel ? 1.42 : entry.isFocus ? 1.18 : 0.94;
      entry.scaleVal += (targetScale - entry.scaleVal) * Math.min(1, dt * 7.5);
      entry.holder.scale.setScalar(Math.max(0.001, entry.scaleVal));
      if (!entry.active && entry.scaleVal < 0.02) {
        entry.holder.visible = false;
      }

      entry.headMat.emissiveIntensity = isSel ? 1.15 : entry.isFocus ? 0.78 : 0.42;

      if (entry.active) {
        const pulse = reducedMotion ? 1.0 : 1 + ((elapsed * 0.9 + entry.data.lat * 0.02) % 1) * 0.95;
        entry.ring.scale.setScalar(pulse);
        entry.ringMat.opacity = reducedMotion ? 0.45 : Math.max(0.05, (1.95 - pulse) * 0.65);
      }
    });

    // Animate arcs growth & traveling pulse bead
    arcEntries.forEach((entry) => {
      if (!entry.active) return;
      if (entry.progress < 1) {
        entry.progress = Math.min(1, entry.progress + dt * 0.95);
      }
      const drawCount = Math.floor(entry.totalIndices * entry.progress);
      entry.tubeGeo.setDrawRange(0, drawCount);

      if (!reducedMotion && entry.progress > 0.25) {
        const t = (elapsed * 0.42) % 1;
        if (t <= entry.progress) {
          entry.bead.visible = true;
          entry.bead.position.copy(entry.curve.getPoint(t));
        } else {
          entry.bead.visible = false;
        }
      }
    });
  }

  function getInteractiveMeshes() {
    return interactiveMeshes.filter((m) => m.visible && m.parent && m.parent.visible);
  }

  function getLabelAnchors(camera) {
    const anchors = [];
    root.updateWorldMatrix(true, false);
    const temp = new THREE.Vector3();
    const camDir = camera ? camera.position.clone().sub(root.position).normalize() : new THREE.Vector3(0, 0, 1);
    markerEntries.forEach((entry, id) => {
      if (!entry.active || !entry.holder.visible) return;
      entry.head.getWorldPosition(temp);
      // Only project markers on the hemisphere facing the camera
      const radial = temp.clone().sub(root.position).normalize();
      if (radial.dot(camDir) < -0.18) return;
      anchors.push({
        id,
        label: entry.data.label,
        value: entry.data.value,
        detail: entry.data.detail,
        color: entry.data.color,
        worldPos: temp.clone().add(new THREE.Vector3(0, 0.14, 0)),
        isFocus: entry.isFocus || id === selectedId
      });
    });
    return anchors;
  }

  function dispose() {
    disposables.geometries.forEach((g) => g.dispose());
    disposables.materials.forEach((m) => m.dispose());
    disposables.textures.forEach((t) => t.dispose());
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
