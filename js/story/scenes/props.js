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

const PROP_FACTORIES = {
  globo: createGloboTemplate,
  grafica: createGraficaTemplate,
  red: createRedTemplate
};

/**
 * Wraps the 3 closed data-driven templates (`globo`, `grafica`, `red`) so they
 * mount cleanly as an interactive tabletop / studio display prop inside an
 * acted 3D scene alongside Cora and Naro.
 */
export function createStoryProp({ THREE, story, scene, anchorPos, reducedMotion = false }) {
  const propType = story.shots?.find((s) => s.prop?.type)?.prop?.type || story.template || 'globo';
  const factory = PROP_FACTORIES[propType];
  if (!factory) return null;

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
  const templateCtrl = factory({
    THREE,
    story: syntheticStory,
    scene: holder,
    reducedMotion
  });

  // Scale each prop tastefully so it fits between Cora (-0.95) and Naro (+0.95) without clipping!
  if (propType === 'globo') {
    templateCtrl.group.scale.setScalar(0.35);
    templateCtrl.group.position.set(0, 0.08, 0);
  } else if (propType === 'grafica') {
    templateCtrl.group.scale.setScalar(0.31);
    templateCtrl.group.position.set(0, -0.50, -0.02);
  } else if (propType === 'red') {
    templateCtrl.group.scale.setScalar(0.28);
    templateCtrl.group.position.set(0, 0.08, 0);
  }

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
    update,
    getInteractiveMeshes,
    getLabelAnchors,
    dispose
  };
}
