/* ==========================================================================
   Swipe 3D — Reusable Stylized Low-Poly Actor Rigs (`characterRig.js`)
   - Two original Swipe presenters: `cora` (coral jacket #EF5A6F) & `naro`
     (warm orange hoodie #F58529) — ZERO blues/cyans anywhere
   - Articulated torso, head facing (`camera|cora|naro|prop`), 6 expressions
     (`normal|sorpresa|duda|alegria|enfado|guino`), natural eye blink,
     live amplitude-driven mouth lip-sync, and 6 articulated gestures
     (`senalar|encoger_hombros|saludar|sujetar|teclear|celebrar`)
   ========================================================================== */

const ACTOR_PALETTES = {
  cora: {
    outfit: '#EF5A6F',
    shirt: '#F7F3EE',
    pants: '#272422',
    skin: '#EBC3A4',
    hair: '#2E2320',
    accent: '#F58529',
    shoe: '#F7F3EE'
  },
  naro: {
    outfit: '#F58529',
    shirt: '#FAF6F0',
    pants: '#2C2623',
    skin: '#E2B694',
    hair: '#352822',
    accent: '#EF5A6F',
    shoe: '#221D1B'
  }
};

function lerp(a, b, t) {
  return a + (b - a) * t;
}

function lerpAngle(current, target, t) {
  let diff = target - current;
  while (diff > Math.PI) diff -= Math.PI * 2;
  while (diff < -Math.PI) diff += Math.PI * 2;
  return current + diff * t;
}

export function createCharacterRig({ THREE, id = 'cora', reducedMotion = false }) {
  const palette = ACTOR_PALETTES[id] || ACTOR_PALETTES.cora;
  const disposables = { geometries: [], materials: [] };
  const trackGeo = (g) => {
    disposables.geometries.push(g);
    return g;
  };
  const trackMat = (m) => {
    disposables.materials.push(m);
    return m;
  };

  const makeMat = (hex, roughness = 0.62, metalness = 0.05) =>
    trackMat(
      new THREE.MeshStandardMaterial({
        color: new THREE.Color(hex),
        roughness,
        metalness,
        flatShading: true
      })
    );

  const outfitMat = makeMat(palette.outfit, 0.56, 0.06);
  const shirtMat = makeMat(palette.shirt, 0.72, 0.02);
  const pantsMat = makeMat(palette.pants, 0.78, 0.04);
  const skinMat = makeMat(palette.skin, 0.52, 0.02);
  const hairMat = makeMat(palette.hair, 0.65, 0.08);
  const accentMat = makeMat(palette.accent, 0.45, 0.12);
  const shoeMat = makeMat(palette.shoe, 0.6, 0.05);
  const eyeWhiteMat = makeMat('#FFFFFF', 0.25, 0.0);
  const pupilMat = makeMat('#1D1917', 0.18, 0.08);
  const mouthInnerMat = makeMat('#4A1C24', 0.85, 0.0);
  const blushMat = trackMat(
    new THREE.MeshBasicMaterial({
      color: new THREE.Color('#EF5A6F'),
      transparent: true,
      opacity: 0.22
    })
  );

  const root = new THREE.Group();

  // Legs & shoes (grounded at y = 0)
  const legGeo = trackGeo(new THREE.CylinderGeometry(0.11, 0.095, 0.62, 8));
  const shoeGeo = trackGeo(new THREE.BoxGeometry(0.18, 0.1, 0.28));

  const leftLeg = new THREE.Mesh(legGeo, pantsMat);
  leftLeg.position.set(-0.14, 0.36, 0);
  const rightLeg = new THREE.Mesh(legGeo, pantsMat);
  rightLeg.position.set(0.14, 0.36, 0);

  const leftShoe = new THREE.Mesh(shoeGeo, shoeMat);
  leftShoe.position.set(-0.14, 0.05, 0.04);
  const rightShoe = new THREE.Mesh(shoeGeo, shoeMat);
  rightShoe.position.set(0.14, 0.05, 0.04);

  root.add(leftLeg, rightLeg, leftShoe, rightShoe);

  // Upper body pivot (breathing & posture lean)
  const bodyPivot = new THREE.Group();
  bodyPivot.position.set(0, 0.66, 0);
  root.add(bodyPivot);

  // Torso (jacket / hoodie)
  const torsoGeo = trackGeo(new THREE.CylinderGeometry(0.24, 0.21, 0.62, 10));
  const torsoMesh = new THREE.Mesh(torsoGeo, outfitMat);
  torsoMesh.position.set(0, 0.31, 0);
  bodyPivot.add(torsoMesh);

  // Inner shirt front panel (stylized jacket opening for Cora / collar & strings for Naro)
  const chestGeo = trackGeo(new THREE.BoxGeometry(0.18, 0.44, 0.12));
  const chestMesh = new THREE.Mesh(chestGeo, shirtMat);
  chestMesh.position.set(0, 0.34, 0.16);
  bodyPivot.add(chestMesh);

  if (id === 'naro') {
    // Cozy hoodie collar ring + drawstrings
    const hoodGeo = trackGeo(new THREE.TorusGeometry(0.2, 0.065, 8, 14));
    const hood = new THREE.Mesh(hoodGeo, outfitMat);
    hood.rotation.x = Math.PI / 2;
    hood.position.set(0, 0.61, -0.02);
    bodyPivot.add(hood);

    const stringGeo = trackGeo(new THREE.CylinderGeometry(0.012, 0.012, 0.22, 6));
    const sL = new THREE.Mesh(stringGeo, shirtMat);
    sL.position.set(-0.06, 0.48, 0.23);
    const sR = new THREE.Mesh(stringGeo, shirtMat);
    sR.position.set(0.06, 0.48, 0.23);
    bodyPivot.add(sL, sR);
  } else {
    // Cora's clean coral jacket lapels
    const lapelGeo = trackGeo(new THREE.BoxGeometry(0.07, 0.44, 0.06));
    const lapL = new THREE.Mesh(lapelGeo, outfitMat);
    lapL.position.set(-0.1, 0.34, 0.21);
    lapL.rotation.z = 0.08;
    const lapR = new THREE.Mesh(lapelGeo, outfitMat);
    lapR.position.set(0.1, 0.34, 0.21);
    lapR.rotation.z = -0.08;
    bodyPivot.add(lapL, lapR);
  }

  // Neck
  const neckGeo = trackGeo(new THREE.CylinderGeometry(0.08, 0.09, 0.14, 8));
  const neck = new THREE.Mesh(neckGeo, skinMat);
  neck.position.set(0, 0.66, 0);
  bodyPivot.add(neck);

  // Head pivot
  const headPivot = new THREE.Group();
  headPivot.position.set(0, 0.74, 0);
  bodyPivot.add(headPivot);

  // Stylized low-poly head
  const headGeo = trackGeo(new THREE.IcosahedronGeometry(0.28, 2));
  const headMesh = new THREE.Mesh(headGeo, skinMat);
  headMesh.position.set(0, 0.22, 0);
  headMesh.scale.set(0.95, 1.04, 0.96);
  headPivot.add(headMesh);

  // Ears
  const earGeo = trackGeo(new THREE.SphereGeometry(0.055, 8, 8));
  const earL = new THREE.Mesh(earGeo, skinMat);
  earL.position.set(-0.26, 0.21, -0.01);
  const earR = new THREE.Mesh(earGeo, skinMat);
  earR.position.set(0.26, 0.21, -0.01);
  headPivot.add(earL, earR);

  // Hair styles (distinct silhouettes for Cora & Naro)
  const hairCapGeo = trackGeo(new THREE.SphereGeometry(0.295, 12, 10, 0, Math.PI * 2, 0, Math.PI * 0.58));
  const hairCap = new THREE.Mesh(hairCapGeo, hairMat);
  hairCap.position.set(0, 0.25, -0.02);
  headPivot.add(hairCap);

  if (id === 'cora') {
    // Clean stylized high bun + warm orange headband
    const bunGeo = trackGeo(new THREE.IcosahedronGeometry(0.13, 1));
    const bun = new THREE.Mesh(bunGeo, hairMat);
    bun.position.set(0, 0.53, -0.11);
    headPivot.add(bun);

    const bandGeo = trackGeo(new THREE.TorusGeometry(0.095, 0.024, 6, 12));
    const band = new THREE.Mesh(bandGeo, accentMat);
    band.position.set(0, 0.47, -0.09);
    band.rotation.x = Math.PI / 2.6;
    headPivot.add(band);

    const sideBangGeo = trackGeo(new THREE.BoxGeometry(0.14, 0.16, 0.08));
    const bangL = new THREE.Mesh(sideBangGeo, hairMat);
    bangL.position.set(-0.21, 0.33, 0.12);
    bangL.rotation.z = 0.28;
    const bangR = new THREE.Mesh(sideBangGeo, hairMat);
    bangR.position.set(0.21, 0.33, 0.12);
    bangR.rotation.z = -0.28;
    headPivot.add(bangL, bangR);
  } else {
    // Naro's geometric swept fringe
    const fringeGeo = trackGeo(new THREE.ConeGeometry(0.16, 0.26, 6));
    const fringe1 = new THREE.Mesh(fringeGeo, hairMat);
    fringe1.position.set(-0.08, 0.45, 0.18);
    fringe1.rotation.set(0.55, 0.2, -0.52);
    const fringe2 = new THREE.Mesh(fringeGeo, hairMat);
    fringe2.position.set(0.09, 0.47, 0.15);
    fringe2.rotation.set(0.45, -0.2, -0.35);
    fringe2.scale.setScalar(0.82);
    headPivot.add(fringe1, fringe2);
  }

  // Eyes (with blink & wink support)
  const eyeGeo = trackGeo(new THREE.SphereGeometry(0.046, 10, 10));
  const pupilGeo = trackGeo(new THREE.SphereGeometry(0.028, 10, 10));
  const shineGeo = trackGeo(new THREE.SphereGeometry(0.011, 6, 6));

  function buildEye(xPos) {
    const group = new THREE.Group();
    group.position.set(xPos, 0.24, 0.235);
    const sclera = new THREE.Mesh(eyeGeo, eyeWhiteMat);
    sclera.scale.set(1, 1.05, 0.65);
    const pupil = new THREE.Mesh(pupilGeo, pupilMat);
    pupil.position.set(0, 0, 0.022);
    const shine = new THREE.Mesh(shineGeo, eyeWhiteMat);
    shine.position.set(0.012, 0.014, 0.044);
    group.add(sclera, pupil, shine);
    headPivot.add(group);
    return group;
  }

  const eyeL = buildEye(-0.095);
  const eyeR = buildEye(0.095);

  // Eyebrows (key driver of all 6 expressions!)
  const browGeo = trackGeo(new THREE.BoxGeometry(0.095, 0.022, 0.024));
  const browL = new THREE.Mesh(browGeo, hairMat);
  browL.position.set(-0.095, 0.325, 0.248);
  const browR = new THREE.Mesh(browGeo, hairMat);
  browR.position.set(0.095, 0.325, 0.248);
  headPivot.add(browL, browR);

  // Subtle nose & warm cheeks
  const noseGeo = trackGeo(new THREE.ConeGeometry(0.028, 0.06, 6));
  const nose = new THREE.Mesh(noseGeo, skinMat);
  nose.position.set(0, 0.19, 0.27);
  nose.rotation.x = Math.PI / 2;
  headPivot.add(nose);

  const cheekGeo = trackGeo(new THREE.CircleGeometry(0.042, 10));
  const cheekL = new THREE.Mesh(cheekGeo, blushMat);
  cheekL.position.set(-0.155, 0.17, 0.228);
  cheekL.rotation.y = -0.35;
  const cheekR = new THREE.Mesh(cheekGeo, blushMat);
  cheekR.position.set(0.155, 0.17, 0.228);
  cheekR.rotation.y = 0.35;
  headPivot.add(cheekL, cheekR);

  // Animated mouth (live lip-sync driven by voice amplitude `0..1`)
  const mouthGeo = trackGeo(new THREE.SphereGeometry(0.055, 10, 8));
  const mouthMesh = new THREE.Mesh(mouthGeo, mouthInnerMat);
  mouthMesh.position.set(0, 0.115, 0.245);
  mouthMesh.scale.set(1.15, 0.26, 0.35);
  headPivot.add(mouthMesh);

  // Articulated arms (shoulder -> upper arm -> elbow -> forearm -> hand)
  const upperArmGeo = trackGeo(new THREE.CylinderGeometry(0.068, 0.058, 0.3, 8));
  upperArmGeo.translate(0, -0.15, 0);
  const foreArmGeo = trackGeo(new THREE.CylinderGeometry(0.056, 0.048, 0.27, 8));
  foreArmGeo.translate(0, -0.135, 0);
  const handGeo = trackGeo(new THREE.SphereGeometry(0.058, 10, 8));

  function buildArm(side) {
    const shoulder = new THREE.Group();
    shoulder.position.set(side * 0.29, 0.55, 0);
    const upper = new THREE.Mesh(upperArmGeo, outfitMat);
    const elbow = new THREE.Group();
    elbow.position.set(0, -0.29, 0);
    const fore = new THREE.Mesh(foreArmGeo, outfitMat);
    const hand = new THREE.Mesh(handGeo, skinMat);
    hand.position.set(0, -0.27, 0);
    elbow.add(fore, hand);
    shoulder.add(upper, elbow);
    bodyPivot.add(shoulder);
    return { shoulder, elbow };
  }

  const armL = buildArm(-1);
  const armR = buildArm(1);

  // Pose & animation state
  const state = {
    targetPos: new THREE.Vector3(id === 'cora' ? -0.95 : 0.95, 0, 0.18),
    facing: 'camera',
    expression: 'normal',
    gesture: 'saludar',
    isSpeaking: false,
    mouthOpen: 0,
    blinkTimer: 2.0 + (id === 'cora' ? 0.5 : 1.4),
    blinkPhase: 0,
    emphasisTimer: 0
  };
  root.position.copy(state.targetPos);

  function setState({ pos, facing, expression, gesture } = {}, immediate = false) {
    if (Array.isArray(pos) && pos.length >= 3) {
      state.targetPos.set(pos[0], pos[1], pos[2]);
      if (immediate) root.position.copy(state.targetPos);
    }
    if (facing) state.facing = facing;
    if (expression) state.expression = expression;
    if (gesture) state.gesture = gesture;
  }

  function setSpeaking(isSpeaking, amplitude = 0) {
    state.isSpeaking = Boolean(isSpeaking);
    state.mouthOpen = Math.max(0, Math.min(1, amplitude));
  }

  function triggerEmphasis() {
    if (!reducedMotion) {
      state.emphasisTimer = 0.45;
    }
  }

  function applyExpression(dt) {
    // Automatic blink
    state.blinkTimer -= dt;
    if (state.blinkTimer <= 0) {
      state.blinkPhase = 0.15;
      state.blinkTimer = 2.6 + Math.random() * 2.2;
    }
    const blinking = !reducedMotion && state.blinkPhase > 0;
    if (state.blinkPhase > 0) state.blinkPhase = Math.max(0, state.blinkPhase - dt);

    let bLY = 0.325;
    let bRY = 0.325;
    let bLR = 0;
    let bRR = 0;
    let eLY = blinking ? 0.1 : 1.0;
    let eRY = blinking ? 0.1 : 1.0;
    let cheekOp = 0.2;
    let mouthBaseW = 1.1;
    let mouthBaseH = 0.24;

    switch (state.expression) {
      case 'sorpresa':
        bLY = 0.365;
        bRY = 0.365;
        eLY = blinking ? 0.12 : 1.24;
        eRY = blinking ? 0.12 : 1.24;
        mouthBaseW = 0.72;
        mouthBaseH = 0.72;
        break;
      case 'duda':
        bLY = 0.355;
        bRY = 0.308;
        bLR = 0.22;
        bRR = 0.16;
        mouthBaseW = 0.85;
        mouthBaseH = 0.22;
        break;
      case 'alegria':
        bLY = 0.348;
        bRY = 0.348;
        bLR = -0.14;
        bRR = 0.14;
        cheekOp = 0.45;
        mouthBaseW = 1.38;
        mouthBaseH = 0.42;
        break;
      case 'enfado':
        bLY = 0.305;
        bRY = 0.305;
        bLR = -0.36;
        bRR = 0.36;
        eLY = blinking ? 0.1 : 0.82;
        eRY = blinking ? 0.1 : 0.82;
        mouthBaseW = 0.92;
        mouthBaseH = 0.22;
        break;
      case 'guino':
        bLY = 0.35;
        bRY = 0.315;
        eRY = 0.12;
        cheekOp = 0.38;
        mouthBaseW = 1.3;
        mouthBaseH = 0.34;
        break;
      default:
        break;
    }

    const k = Math.min(1, dt * 12);
    browL.position.y = lerp(browL.position.y, bLY, k);
    browR.position.y = lerp(browR.position.y, bRY, k);
    browL.rotation.z = lerp(browL.rotation.z, bLR, k);
    browR.rotation.z = lerp(browR.rotation.z, bRR, k);
    eyeL.scale.y = lerp(eyeL.scale.y, eLY, Math.min(1, dt * 22));
    eyeR.scale.y = lerp(eyeR.scale.y, eRY, Math.min(1, dt * 22));
    blushMat.opacity = lerp(blushMat.opacity, cheekOp, k);

    // Live mouth aperture from voice amplitude
    const speakBoost = state.isSpeaking ? state.mouthOpen : 0;
    const targetMH = mouthBaseH + speakBoost * 0.78;
    const targetMW = mouthBaseW * (1 - speakBoost * 0.18);
    mouthMesh.scale.y = lerp(mouthMesh.scale.y, targetMH, Math.min(1, dt * 24));
    mouthMesh.scale.x = lerp(mouthMesh.scale.x, targetMW, Math.min(1, dt * 20));
  }

  function applyGesture(dt, elapsed) {
    const wave = reducedMotion ? 0 : Math.sin(elapsed * 5.2);
    const fast = reducedMotion ? 0 : Math.sin(elapsed * 14.0);
    const speakPulse = state.isSpeaking && !reducedMotion ? Math.sin(elapsed * 6.5) * 0.12 : 0;

    let lSX = 0.08;
    let lSZ = 0.14;
    let lEX = -0.25;
    let rSX = 0.08;
    let rSZ = -0.14;
    let rEX = -0.25;

    switch (state.gesture) {
      case 'senalar':
        // Point inward toward central prop
        if (id === 'cora') {
          rSX = -1.15 + speakPulse;
          rSZ = 0.38;
          rEX = -0.22;
          lSX = -0.25;
          lEX = -0.65;
        } else {
          lSX = -1.15 + speakPulse;
          lSZ = -0.38;
          lEX = -0.22;
          rSX = -0.25;
          rEX = -0.65;
        }
        break;
      case 'encoger_hombros':
        lSX = -0.42;
        lSZ = 0.62 + wave * 0.05;
        lEX = -1.25;
        rSX = -0.42;
        rSZ = -0.62 - wave * 0.05;
        rEX = -1.25;
        break;
      case 'saludar':
        rSX = -2.45;
        rSZ = -0.35 + wave * 0.22;
        rEX = -0.35 + wave * 0.18;
        lSX = 0.08;
        lSZ = 0.16;
        lEX = -0.2;
        break;
      case 'sujetar':
        lSX = -0.95 + speakPulse * 0.5;
        lSZ = -0.22;
        lEX = -0.78;
        rSX = -0.95 + speakPulse * 0.5;
        rSZ = 0.22;
        rEX = -0.78;
        break;
      case 'teclear':
        lSX = -0.82;
        lSZ = -0.12;
        lEX = -0.95 + fast * 0.12;
        rSX = -0.82;
        rSZ = 0.12;
        rEX = -0.95 - fast * 0.12;
        break;
      case 'celebrar':
        lSX = -2.65 + wave * 0.12;
        lSZ = 0.42;
        lEX = -0.25;
        rSX = -2.65 - wave * 0.12;
        rSZ = -0.42;
        rEX = -0.25;
        break;
      default:
        break;
    }

    const k = Math.min(1, dt * 8.5);
    armL.shoulder.rotation.x = lerp(armL.shoulder.rotation.x, lSX, k);
    armL.shoulder.rotation.z = lerp(armL.shoulder.rotation.z, lSZ, k);
    armL.elbow.rotation.x = lerp(armL.elbow.rotation.x, lEX, k);
    armR.shoulder.rotation.x = lerp(armR.shoulder.rotation.x, rSX, k);
    armR.shoulder.rotation.z = lerp(armR.shoulder.rotation.z, rSZ, k);
    armR.elbow.rotation.x = lerp(armR.elbow.rotation.x, rEX, k);
  }

  function update(dt, elapsed, lookTargets = {}) {
    const posEase = reducedMotion ? 1 : Math.min(1, dt * 6.0);
    root.position.lerp(state.targetPos, posEase);
    if (state.emphasisTimer > 0) state.emphasisTimer = Math.max(0, state.emphasisTimer - dt);

    const emphasisKick = state.emphasisTimer > 0 ? Math.sin((state.emphasisTimer / 0.45) * Math.PI) : 0;

    // Lively breathing + energetic talking bounce + subtle listener life (NEVER frozen!)
    const phaseOff = id === 'cora' ? 0 : 1.9;
    const breath = reducedMotion ? 0 : Math.sin(elapsed * 2.8 + phaseOff) * 0.018;
    const speakBounce =
      state.isSpeaking && !reducedMotion
        ? Math.abs(Math.sin(elapsed * 7.2 + phaseOff)) * (0.02 + state.mouthOpen * 0.032)
        : 0;
    const celebrateBounce =
      state.gesture === 'celebrar' && !reducedMotion
        ? Math.abs(Math.sin(elapsed * 6.8)) * 0.065
        : 0;
    const listenSway =
      !state.isSpeaking && !reducedMotion
        ? Math.sin(elapsed * 2.1 + phaseOff) * 0.012
        : 0;

    bodyPivot.position.y = 0.66 + breath + speakBounce + celebrateBounce + emphasisKick * 0.045;
    bodyPivot.rotation.z = reducedMotion
      ? 0
      : state.isSpeaking
        ? Math.sin(elapsed * 3.8 + phaseOff) * 0.038
        : listenSway * 1.4;
    bodyPivot.rotation.x = reducedMotion ? 0 : (state.isSpeaking ? 0.045 : 0.015) + emphasisKick * 0.07;

    // Facing orientation: speaker faces target crisply; listener occasionally glances at prop & speaker!
    let activeTarget = lookTargets[state.facing] || lookTargets.camera;
    if (!state.isSpeaking && !reducedMotion && lookTargets.prop && Math.sin(elapsed * 1.3 + phaseOff) > 0.65) {
      activeTarget = lookTargets.prop;
    }
    if (activeTarget) {
      const dx = activeTarget.x - root.position.x;
      const dz = activeTarget.z - root.position.z;
      const desiredYaw = Math.atan2(dx, dz);
      const bodyYaw = desiredYaw * 0.56;
      root.rotation.y = lerpAngle(root.rotation.y, bodyYaw, Math.min(1, dt * 6.2));
      const headRelYaw = Math.max(-0.74, Math.min(0.74, desiredYaw - root.rotation.y));
      headPivot.rotation.y = lerp(headPivot.rotation.y, headRelYaw, Math.min(1, dt * 10.5));
    }

    // Expressive head nod / tilt (lively for speaker AND responsive listening nods!)
    const targetPitch = reducedMotion
      ? 0
      : state.isSpeaking
        ? Math.sin(elapsed * 6.4 + phaseOff) * (0.065 + state.mouthOpen * 0.04) + emphasisKick * 0.14
        : state.expression === 'enfado'
          ? 0.09
          : Math.sin(elapsed * 2.6 + phaseOff) > 0.55
            ? 0.06
            : -0.01;
    const targetRoll =
      state.expression === 'duda'
        ? 0.16
        : state.expression === 'guino'
          ? -0.11
          : state.expression === 'sorpresa'
            ? -0.06
            : state.isSpeaking && !reducedMotion
              ? Math.sin(elapsed * 3.6 + phaseOff) * 0.055
              : !reducedMotion
                ? Math.sin(elapsed * 1.6 + phaseOff) * 0.035
                : 0;
    headPivot.rotation.x = lerp(headPivot.rotation.x, targetPitch, Math.min(1, dt * 9.5));
    headPivot.rotation.z = lerp(headPivot.rotation.z, targetRoll, Math.min(1, dt * 9.5));

    applyExpression(dt);
    applyGesture(dt, elapsed);
  }

  function getHeadWorldPos(outVec = new THREE.Vector3()) {
    headPivot.updateWorldMatrix(true, false);
    headPivot.getWorldPosition(outVec);
    outVec.y += 0.38;
    return outVec;
  }

  function dispose() {
    disposables.geometries.forEach((g) => g.dispose());
    disposables.materials.forEach((m) => m.dispose());
  }

  return {
    id,
    group: root,
    setState,
    setSpeaking,
    triggerEmphasis,
    update,
    getHeadWorldPos,
    dispose
  };
}
