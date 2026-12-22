/* ==========================================================================
   Swipe 3D — Warm Low-Poly Studio Scenarios (`scenarios.js`)
   - Two reusable editorial sets: `laboratorio` and `oficina-tech`
   - Warm wood, charcoal stone, brass lamps, amber/sage accents (ZERO blues!)
   ========================================================================== */

export function createScenario({ THREE, type = 'oficina-tech' }) {
  const disposables = { geometries: [], materials: [] };
  const trackGeo = (g) => {
    disposables.geometries.push(g);
    return g;
  };
  const trackMat = (m) => {
    disposables.materials.push(m);
    return m;
  };

  const makeMat = (hex, roughness = 0.72, metalness = 0.06, extra = {}) =>
    trackMat(
      new THREE.MeshStandardMaterial({
        color: new THREE.Color(hex),
        roughness,
        metalness,
        flatShading: true,
        ...extra
      })
    );

  const root = new THREE.Group();

  // Shared warm studio floor & backdrop wall (ZERO blues)
  const floorMat = makeMat('#211C1A', 0.88, 0.04);
  const floor = new THREE.Mesh(trackGeo(new THREE.CylinderGeometry(5.5, 5.5, 0.12, 24)), floorMat);
  floor.position.set(0, -0.06, 0);
  root.add(floor);

  const backWallMat = makeMat('#26201D', 0.9, 0.02);
  const backWall = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(9.2, 4.8, 0.16)), backWallMat);
  backWall.position.set(0, 2.3, -1.65);
  root.add(backWall);

  // Subtle warm wainscoting trim along back wall
  const trimMat = makeMat('#3B312B', 0.76, 0.08);
  const trim = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(9.2, 0.08, 0.2)), trimMat);
  trim.position.set(0, 1.05, -1.56);
  root.add(trim);

  const oakMat = makeMat('#7E5A40', 0.68, 0.04);
  const darkWoodMat = makeMat('#3E3028', 0.74, 0.06);
  const stoneMat = makeMat('#2B2523', 0.82, 0.08);
  const brassMat = makeMat('#D99B43', 0.35, 0.55);
  const coralMat = makeMat('#EF5A6F', 0.48, 0.08);
  const orangeMat = makeMat('#F58529', 0.48, 0.08);
  const sageMat = makeMat('#4E9A74', 0.55, 0.06);
  const ivoryMat = makeMat('#F2ECE4', 0.65, 0.02);
  const plumMat = makeMat('#A64D79', 0.55, 0.06);
  const lampGlowMat = trackMat(
    new THREE.MeshBasicMaterial({
      color: new THREE.Color('#FDE2B8')
    })
  );

  // Reusable desk lamp builder
  function addDeskLamp(x, y, z, rotY) {
    const lamp = new THREE.Group();
    lamp.position.set(x, y, z);
    lamp.rotation.y = rotY;
    const base = new THREE.Mesh(trackGeo(new THREE.CylinderGeometry(0.11, 0.13, 0.04, 10)), brassMat);
    base.position.y = 0.02;
    const arm1 = new THREE.Mesh(trackGeo(new THREE.CylinderGeometry(0.018, 0.018, 0.38, 6)), brassMat);
    arm1.position.set(0, 0.2, 0);
    arm1.rotation.z = -0.22;
    const shade = new THREE.Mesh(trackGeo(new THREE.ConeGeometry(0.13, 0.16, 10)), coralMat);
    shade.position.set(0.09, 0.38, 0);
    shade.rotation.z = 0.45;
    const bulb = new THREE.Mesh(trackGeo(new THREE.SphereGeometry(0.048, 8, 8)), lampGlowMat);
    bulb.position.set(0.1, 0.34, 0);
    lamp.add(base, arm1, shade, bulb);
    root.add(lamp);
  }

  let propAnchorPos = new THREE.Vector3(0, 1.38, 0.22);

  if (type === 'laboratorio') {
    // Sleek central lab workbench positioned cleanly between Cora (-0.95) & Naro (+0.95) — zero clipping
    const benchTop = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(1.16, 0.09, 0.58)), stoneMat);
    benchTop.position.set(0, 0.86, 0.48);
    root.add(benchTop);

    const benchRim = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(1.2, 0.04, 0.62)), oakMat);
    benchRim.position.set(0, 0.8, 0.48);
    root.add(benchRim);

    const legGeo = trackGeo(new THREE.BoxGeometry(0.08, 0.8, 0.08));
    [
      [-0.5, 0.4, 0.72],
      [0.5, 0.4, 0.72],
      [-0.5, 0.4, 0.24],
      [0.5, 0.4, 0.24]
    ].forEach(([lx, ly, lz]) => {
      const leg = new THREE.Mesh(legGeo, darkWoodMat);
      leg.position.set(lx, ly, lz);
      root.add(leg);
    });

    // Glowing amber & botanical sage lab flasks on workbench corners
    const glassMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: new THREE.Color('#F7F3EE'),
        roughness: 0.15,
        metalness: 0.1,
        transparent: true,
        opacity: 0.36
      })
    );
    const amberLiqMat = makeMat('#E59A3C', 0.3, 0.05, {
      emissive: new THREE.Color('#E59A3C'),
      emissiveIntensity: 0.42
    });
    const sageLiqMat = makeMat('#4E9A74', 0.3, 0.05, {
      emissive: new THREE.Color('#4E9A74'),
      emissiveIntensity: 0.38
    });

    // Left conical flask (amber)
    const flask1 = new THREE.Group();
    flask1.position.set(-0.46, 0.91, 0.64);
    const f1Body = new THREE.Mesh(trackGeo(new THREE.ConeGeometry(0.09, 0.2, 10)), glassMat);
    f1Body.position.y = 0.1;
    const f1Liq = new THREE.Mesh(trackGeo(new THREE.ConeGeometry(0.075, 0.11, 10)), amberLiqMat);
    f1Liq.position.y = 0.06;
    const f1Neck = new THREE.Mesh(trackGeo(new THREE.CylinderGeometry(0.028, 0.032, 0.1, 8)), glassMat);
    f1Neck.position.y = 0.22;
    flask1.add(f1Body, f1Liq, f1Neck);
    root.add(flask1);

    // Right cylindrical beaker (sage)
    const flask2 = new THREE.Group();
    flask2.position.set(0.46, 0.91, 0.64);
    const f2Body = new THREE.Mesh(trackGeo(new THREE.CylinderGeometry(0.068, 0.068, 0.18, 10)), glassMat);
    f2Body.position.y = 0.09;
    const f2Liq = new THREE.Mesh(trackGeo(new THREE.CylinderGeometry(0.056, 0.056, 0.11, 10)), sageLiqMat);
    f2Liq.position.y = 0.06;
    flask2.add(f2Body, f2Liq);
    root.add(flask2);

    // Warm desk lamp on side counter behind Cora
    addDeskLamp(-1.55, 1.09, -1.25, -0.35);

    // Back wall laboratory shelf with warm books & jars
    const shelf = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(2.6, 0.08, 0.32)), oakMat);
    shelf.position.set(0, 2.05, -1.42);
    root.add(shelf);

    const bookMats = [coralMat, orangeMat, sageMat, ivoryMat, plumMat];
    for (let i = 0; i < 5; i += 1) {
      const b = new THREE.Mesh(
        trackGeo(new THREE.BoxGeometry(0.12, 0.28 + (i % 2) * 0.06, 0.2)),
        bookMats[i]
      );
      b.position.set(-0.98 + i * 0.14, 2.23, -1.4);
      root.add(b);
    }

    const sampleJar = new THREE.Mesh(trackGeo(new THREE.CylinderGeometry(0.09, 0.09, 0.24, 10)), amberLiqMat);
    sampleJar.position.set(0.86, 2.21, -1.4);
    root.add(sampleJar);

    propAnchorPos = new THREE.Vector3(0, 1.46, 0.46);
  } else if (type === 'espacio') {
    // Warm cosmic observation deck (deep warm obsidian + amber/coral nebula rings, ZERO blue)
    backWallMat.color.set('#141110');
    floorMat.color.set('#1C1716');
    const deckPedestal = new THREE.Mesh(trackGeo(new THREE.CylinderGeometry(0.58, 0.68, 0.78, 12)), stoneMat);
    deckPedestal.position.set(0, 0.39, 0.48);
    root.add(deckPedestal);
    const deckRing = new THREE.Mesh(trackGeo(new THREE.TorusGeometry(0.56, 0.025, 8, 24)), orangeMat);
    deckRing.rotation.x = Math.PI / 2;
    deckRing.position.set(0, 0.8, 0.48);
    root.add(deckRing);
    // Warm golden stars on backdrop
    const starGeo = trackGeo(new THREE.OctahedronGeometry(0.035, 0));
    [
      [-2.1, 2.7, -1.45], [-1.3, 3.1, -1.45], [-0.4, 2.85, -1.45], [0.7, 3.2, -1.45],
      [1.8, 2.9, -1.45], [2.4, 2.3, -1.45], [-1.7, 1.9, -1.45], [1.4, 1.8, -1.45]
    ].forEach(([sx, sy, sz], idx) => {
      const s = new THREE.Mesh(starGeo, idx % 2 === 0 ? lampGlowMat : coralMat);
      s.position.set(sx, sy, sz);
      s.scale.setScalar(0.65 + (idx % 3) * 0.25);
      root.add(s);
    });
    const nebulaRing = new THREE.Mesh(trackGeo(new THREE.TorusGeometry(1.55, 0.03, 8, 32)), plumMat);
    nebulaRing.position.set(0.2, 2.15, -1.35);
    nebulaRing.rotation.set(0.35, 0.2, -0.25);
    root.add(nebulaRing);
    propAnchorPos = new THREE.Vector3(0, 1.46, 0.46);
  } else if (type === 'ciudad') {
    // Warm terracotta/sand stylized low-poly city terrace (sunset skyline, ZERO blue)
    backWallMat.color.set('#271E1B');
    const ledge = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(1.16, 0.1, 0.56)), stoneMat);
    ledge.position.set(0, 0.84, 0.48);
    root.add(ledge);
    const pillar = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.65, 0.78, 0.42)), darkWoodMat);
    pillar.position.set(0, 0.39, 0.48);
    root.add(pillar);
    // Low-poly skyline towers behind terrace
    const towers = [
      [-2.2, 1.65, 0.58, 1.4, '#3B2F2A'],
      [-1.5, 1.95, 0.52, 2.0, '#4A3830'],
      [-0.8, 1.55, 0.46, 1.2, '#352B27'],
      [0.9, 1.85, 0.54, 1.8, '#46352E'],
      [1.65, 2.1, 0.58, 2.3, '#3D2F2A'],
      [2.3, 1.6, 0.5, 1.3, '#4B3A32']
    ];
    towers.forEach(([tx, ty, tw, th, hex]) => {
      const bldg = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(tw, th, 0.32)), makeMat(hex, 0.82, 0.05));
      bldg.position.set(tx, ty, -1.35);
      root.add(bldg);
      const win = new THREE.Mesh(trackGeo(new THREE.PlaneGeometry(tw * 0.42, 0.08)), lampGlowMat);
      win.position.set(tx, ty + th * 0.22, -1.18);
      root.add(win);
    });
    propAnchorPos = new THREE.Vector3(0, 1.45, 0.46);
  } else if (type === 'naturaleza') {
    // Warm sunset ridge & sage low-poly trees (ZERO blue)
    floorMat.color.set('#28211B');
    backWallMat.color.set('#2A1F1A');
    const stump = new THREE.Mesh(trackGeo(new THREE.CylinderGeometry(0.42, 0.48, 0.82, 10)), oakMat);
    stump.position.set(0, 0.41, 0.48);
    root.add(stump);
    const treePositions = [[-1.95, -1.15, 1.0], [-1.35, -1.32, 0.78], [1.55, -1.25, 0.92], [2.15, -1.1, 1.12]];
    treePositions.forEach(([tx, tz, sc]) => {
      const trunk = new THREE.Mesh(trackGeo(new THREE.CylinderGeometry(0.06 * sc, 0.09 * sc, 0.85 * sc, 6)), darkWoodMat);
      trunk.position.set(tx, 0.42 * sc, tz);
      const crown1 = new THREE.Mesh(trackGeo(new THREE.ConeGeometry(0.38 * sc, 0.78 * sc, 7)), sageMat);
      crown1.position.set(tx, 1.05 * sc, tz);
      const crown2 = new THREE.Mesh(trackGeo(new THREE.ConeGeometry(0.28 * sc, 0.62 * sc, 7)), makeMat('#669E75', 0.7, 0.03));
      crown2.position.set(tx, 1.48 * sc, tz);
      root.add(trunk, crown1, crown2);
    });
    const sunDisc = new THREE.Mesh(trackGeo(new THREE.CircleGeometry(0.58, 20)), orangeMat);
    sunDisc.position.set(0, 2.35, -1.52);
    root.add(sunDisc);
    propAnchorPos = new THREE.Vector3(0, 1.44, 0.46);
  } else if (type === 'aula') {
    // Warm editorial classroom (dark warm chalkboard + oak lectern + stacked books)
    const boardFrame = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(2.85, 1.45, 0.08)), oakMat);
    boardFrame.position.set(0, 1.92, -1.44);
    const boardInner = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(2.65, 1.25, 0.09)), makeMat('#242823', 0.86, 0.02));
    boardInner.position.set(0, 1.92, -1.42);
    root.add(boardFrame, boardInner);
    const deskTop = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(1.16, 0.08, 0.56)), oakMat);
    deskTop.position.set(0, 0.84, 0.48);
    const deskBody = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.92, 0.78, 0.42)), darkWoodMat);
    deskBody.position.set(0, 0.41, 0.48);
    root.add(deskTop, deskBody);
    const book1 = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.24, 0.06, 0.18)), coralMat);
    book1.position.set(-0.42, 0.91, 0.6);
    const book2 = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.22, 0.05, 0.16)), orangeMat);
    book2.position.set(-0.41, 0.965, 0.6);
    book2.rotation.y = 0.2;
    root.add(book1, book2);
    addDeskLamp(1.52, 1.09, -1.24, 0.4);
    propAnchorPos = new THREE.Vector3(0, 1.44, 0.46);
  } else if (type === 'neutro') {
    // Sleek minimalist warm podcast/editorial studio (spotlight ring + round table)
    const tableTop = new THREE.Mesh(trackGeo(new THREE.CylinderGeometry(0.56, 0.56, 0.08, 18)), oakMat);
    tableTop.position.set(0, 0.84, 0.48);
    const tableStem = new THREE.Mesh(trackGeo(new THREE.CylinderGeometry(0.08, 0.12, 0.8, 10)), stoneMat);
    tableStem.position.set(0, 0.42, 0.48);
    const ringBg = new THREE.Mesh(trackGeo(new THREE.TorusGeometry(1.38, 0.032, 8, 36)), coralMat);
    ringBg.position.set(0, 1.85, -1.42);
    root.add(tableTop, tableStem, ringBg);
    propAnchorPos = new THREE.Vector3(0, 1.44, 0.46);
  } else {
    // `oficina-tech` sleek central presenter desk cleanly between Cora (-0.95) & Naro (+0.95)
    const deskTop = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(1.18, 0.08, 0.56)), oakMat);
    deskTop.position.set(0, 0.84, 0.48);
    root.add(deskTop);

    const deskLegGeo = trackGeo(new THREE.BoxGeometry(0.075, 0.8, 0.075));
    [
      [-0.51, 0.4, 0.7],
      [0.51, 0.4, 0.7],
      [-0.51, 0.4, 0.26],
      [0.51, 0.4, 0.26]
    ].forEach(([lx, ly, lz]) => {
      const leg = new THREE.Mesh(deskLegGeo, stoneMat);
      leg.position.set(lx, ly, lz);
      root.add(leg);
    });

    // Editorial dark-charcoal studio backdrop screen frame (frames 3D red/grafica props)
    const screenFrame = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(2.55, 1.52, 0.08)), stoneMat);
    screenFrame.position.set(0, 1.85, -1.36);
    root.add(screenFrame);

    const screenTrim = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(2.61, 0.04, 0.1)), orangeMat);
    screenTrim.position.set(0, 1.09, -1.35);
    root.add(screenTrim);

    // Low-poly laptop on right front corner of desk
    const laptop = new THREE.Group();
    laptop.position.set(0.42, 0.89, 0.62);
    laptop.rotation.y = -0.35;
    const base = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.3, 0.022, 0.2)), stoneMat);
    const lid = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.3, 0.19, 0.02)), stoneMat);
    lid.position.set(0, 0.095, -0.095);
    lid.rotation.x = -0.22;
    const glow = new THREE.Mesh(
      trackGeo(new THREE.PlaneGeometry(0.26, 0.15)),
      trackMat(
        new THREE.MeshBasicMaterial({
          color: new THREE.Color('#F58529'),
          transparent: true,
          opacity: 0.35
        })
      )
    );
    glow.position.set(0, 0.095, -0.082);
    glow.rotation.x = -0.22;
    laptop.add(base, lid, glow);
    root.add(laptop);

    // Coral ceramic coffee mug on left front corner of desk
    const mug = new THREE.Mesh(trackGeo(new THREE.CylinderGeometry(0.055, 0.05, 0.12, 10)), coralMat);
    mug.position.set(-0.46, 0.94, 0.63);
    root.add(mug);

    // Warm desk lamp on back studio ledge
    addDeskLamp(-1.55, 1.09, -1.25, -0.4);

    // Potted botanical sage plant on side shelf (terracotta pot)
    const pot = new THREE.Mesh(trackGeo(new THREE.CylinderGeometry(0.14, 0.1, 0.2, 8)), orangeMat);
    pot.position.set(1.65, 1.15, -1.32);
    const plant = new THREE.Mesh(trackGeo(new THREE.DodecahedronGeometry(0.18, 0)), sageMat);
    plant.position.set(1.65, 1.38, -1.32);
    root.add(pot, plant);

    propAnchorPos = new THREE.Vector3(0, 1.44, 0.44);
  }

  function dispose() {
    disposables.geometries.forEach((g) => g.dispose());
    disposables.materials.forEach((m) => m.dispose());
  }

  return {
    type,
    group: root,
    propAnchorPos,
    dispose
  };
}
