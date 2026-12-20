import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { ARButton } from 'three/addons/webxr/ARButton.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';

// 1. Scene, Camera & Renderer
const scene = new THREE.Scene();
const studioBg = new THREE.Color(0x28303c);
scene.background = studioBg;

const camera = new THREE.PerspectiveCamera(45, window.innerWidth / window.innerHeight, 0.01, 20);
camera.position.set(0.0, 0.12, 0.72);

// Shift rendered framing upward (8% of viewport height) without moving the orbit center
const viewOffsetY = () => Math.round(window.innerHeight * 0.08);
camera.setViewOffset(
  window.innerWidth,
  window.innerHeight,
  0,
  viewOffsetY(),
  window.innerWidth,
  window.innerHeight
);

const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.xr.enabled = true;
document.body.appendChild(renderer.domElement);

// Balanced studio environment reflections
const pmremGenerator = new THREE.PMREMGenerator(renderer);
scene.environment = pmremGenerator.fromScene(new RoomEnvironment(), 0.04).texture;
scene.environmentIntensity = 0.45;
pmremGenerator.dispose();

// Native WebXR ARButton with hit-test (tap-to-place) and dom-overlay (UI & labels in AR)
const arButton = ARButton.createButton(renderer, {
  requiredFeatures: ['hit-test'],
  optionalFeatures: ['dom-overlay'],
  domOverlay: { root: document.body },
});
document.body.appendChild(arButton);

// 2. OrbitControls (desktop & non-AR mobile)
const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.target.set(0, 0, 0);

// 3. Balanced 4-Point Studio Lighting
scene.add(new THREE.HemisphereLight(0xffffff, 0x2a313c, 1.0));

const keyLight = new THREE.DirectionalLight(0xffffff, 1.3);
keyLight.position.set(1.5, 2.5, 2.5);
scene.add(keyLight);

const fillLight = new THREE.DirectionalLight(0xdbeafe, 0.55);
fillLight.position.set(-2.0, -0.5, 2.0);
scene.add(fillLight);

const rimLight = new THREE.DirectionalLight(0x7dd3fc, 0.9);
rimLight.position.set(-1.5, 1.2, -2.0);
scene.add(rimLight);

// 4. Explode Offsets & Part Labels (pivot rotates Y to left-to-right X)
const explodeOffsets = {
  rear_mount: -0.09,
  index_dot: -0.09,
  rear_element: -0.055,
  aperture_ring: -0.025,
  inner_barrel: 0,
  iris_ring: 0.02,
  mid_element: 0.045,
  focus_ring: 0.075,
  front_barrel: 0.11,
  front_element: 0.135,
  retaining_ring: 0.16,
  lens_hood: 0.195,
};

const partDisplayNames = {
  rear_mount: 'PL Mount',
  rear_element: 'Rear Glass',
  aperture_ring: 'Aperture',
  inner_barrel: 'Inner Barrel',
  iris_ring: 'Iris Ring',
  mid_element: 'Mid Glass',
  focus_ring: 'Focus Gear',
  front_barrel: 'Front Barrel',
  front_element: 'Front Glass',
  retaining_ring: 'Retaining',
  lens_hood: 'Lens Hood',
};

const labelsContainer = document.getElementById('labels-container');
const partLabels = [];
const partBox = new THREE.Box3();
const tempVec = new THREE.Vector3();

const lensParts = [];
let pivotRef = null;
let isInAR = false;
let focusRingMesh = null;
let rotateFocus = false;
let targetExplode = 0;
let currentExplode = 0;

// AR Touch State (Pinch-to-scale & 1-finger drag-to-rotate)
let arScale = 1.2;
let pinchStartDist = 0;
let pinchStartScale = 1.2;
let lastTouchX = 0;

const isTouchingUI = (e) =>
  !!e.target?.closest?.('#ui, .controls, input, button, #ARButton');

function getTouchDist(t1, t2) {
  const dx = t1.clientX - t2.clientX;
  const dy = t1.clientY - t2.clientY;
  return Math.hypot(dx, dy);
}

window.addEventListener(
  'touchstart',
  (e) => {
    if (!isInAR || !pivotRef || !lensPlaced || isTouchingUI(e)) return;
    if (e.touches.length === 2) {
      pinchStartDist = getTouchDist(e.touches[0], e.touches[1]);
      pinchStartScale = arScale;
    } else if (e.touches.length === 1) {
      lastTouchX = e.touches[0].clientX;
    }
  },
  { passive: true }
);

window.addEventListener(
  'touchmove',
  (e) => {
    if (!isInAR || !pivotRef || !lensPlaced || isTouchingUI(e)) return;
    if (e.touches.length === 2 && pinchStartDist > 0) {
      const dist = getTouchDist(e.touches[0], e.touches[1]);
      arScale = THREE.MathUtils.clamp(pinchStartScale * (dist / pinchStartDist), 0.35, 3.5);
      pivotRef.scale.setScalar(arScale);
    } else if (e.touches.length === 1) {
      const dx = e.touches[0].clientX - lastTouchX;
      lastTouchX = e.touches[0].clientX;
      pivotRef.rotation.y += dx * 0.01;
    }
  },
  { passive: true }
);

// WebXR Hit-Test & Tap-to-Place State
let hitTestSource = null;
let hitTestSourceRequested = false;
let lensPlaced = false;

const reticle = new THREE.Mesh(
  new THREE.RingGeometry(0.06, 0.08, 32).rotateX(-Math.PI / 2),
  new THREE.MeshBasicMaterial({ color: 0x38bdf8, side: THREE.DoubleSide })
);
reticle.matrixAutoUpdate = false;
reticle.visible = false;
scene.add(reticle);

// Tap-to-place controller (WebXR 'select' fires when user taps the screen in AR)
const controller = renderer.xr.getController(0);
controller.addEventListener('select', () => {
  if (reticle.visible && pivotRef && !lensPlaced) {
    reticle.matrix.decompose(pivotRef.position, new THREE.Quaternion(), new THREE.Vector3());
    pivotRef.position.y += 0.08; // Lift slightly so the lens barrel rests above the table
    pivotRef.visible = true;
    pivotRef.scale.setScalar(arScale);
    lensPlaced = true;
    reticle.visible = false;
  }
});
scene.add(controller);

// Handle WebXR AR Session Start & End
renderer.xr.addEventListener('sessionstart', () => {
  isInAR = true;
  lensPlaced = false;
  hitTestSource = null;
  hitTestSourceRequested = false;
  scene.background = null; // Transparent so live camera feed shows through
  camera.clearViewOffset();
  arScale = 1.2;
  if (pivotRef) {
    pivotRef.visible = false; // Stay hidden until user taps a detected surface
    pivotRef.scale.setScalar(arScale);
  }
  if (labelsContainer) labelsContainer.style.display = 'block';
});

renderer.xr.addEventListener('sessionend', () => {
  isInAR = false;
  lensPlaced = false;
  hitTestSource = null;
  hitTestSourceRequested = false;
  reticle.visible = false;
  window.location.reload();
});

// 5. Load GLB via relative path with auto-scale, auto-center & horizontal pivot
const loader = new GLTFLoader();
loader.load(
  './models/cinema-prime-lens.glb',
  (gltf) => {
    const root = gltf.scene;

    const box = new THREE.Box3().setFromObject(root);
    const size = box.getSize(new THREE.Vector3());
    const center = box.getCenter(new THREE.Vector3());
    const maxDim = Math.max(size.x, size.y, size.z) || 1;
    const autoScale = 0.35 / maxDim;

    root.scale.setScalar(autoScale);
    root.position.copy(center).multiplyScalar(-autoScale);

    const pivot = new THREE.Group();
    pivot.rotation.z = -Math.PI / 2; // Rear mount on left, lens hood on right
    pivot.add(root);
    scene.add(pivot);
    pivotRef = pivot;

    const usedLabelKeys = new Set();
    let labelIndex = 0;

    root.traverse((child) => {
      if (!child.isMesh) return;

      const name = child.name.toLowerCase();
      const isGlass = name.includes('element');
      const isGearOrMount =
        name.includes('focus_ring') ||
        name.includes('aperture_ring') ||
        name.includes('rear_mount');

      if (!isGearOrMount && child.geometry) {
        child.geometry.computeVertexNormals();
        if (child.material) child.material.flatShading = false;
      }

      if (isGlass) {
        child.material = new THREE.MeshPhysicalMaterial({
          color: name.includes('front') ? 0x2f7ad9 : 0x2885b8,
          metalness: 0.08,
          roughness: 0.04,
          transparent: true,
          opacity: 0.42,
          reflectivity: 0.9,
          side: THREE.DoubleSide,
        });
      } else if (name.includes('rear_mount')) {
        child.material = new THREE.MeshStandardMaterial({
          color: 0x9aa3ad,
          metalness: 0.85,
          roughness: 0.32,
          side: THREE.DoubleSide,
        });
      } else if (child.material) {
        child.material.side = THREE.DoubleSide;
      }
      if (child.material) child.material.needsUpdate = true;

      if (name.includes('focus_ring')) {
        focusRingMesh = child;
      }

      for (const [key, offset] of Object.entries(explodeOffsets)) {
        if (name.includes(key)) {
          lensParts.push({
            mesh: child,
            homeY: child.position.y,
            offsetY: offset / autoScale,
          });

          if (partDisplayNames[key] && !usedLabelKeys.has(key) && labelsContainer) {
            usedLabelKeys.add(key);
            const el = document.createElement('div');
            el.className = 'part-label';
            el.textContent = partDisplayNames[key];
            labelsContainer.appendChild(el);
            partLabels.push({
              mesh: child,
              el,
              // Alternate across 4 staggered vertical tiers so mobile labels don't collide
              tier: labelIndex % 4,
            });
            labelIndex++;
          }
          break;
        }
      }
    });

    controls.target.set(0, 0, 0);
    controls.update();
  },
  undefined,
  (err) => {
    console.error('Failed to load or parse cinema-prime-lens.glb:', err);
  }
);

// 6. UI Controls
const slider = document.getElementById('explodeSlider');
const toggleFocusBtn = document.getElementById('toggleFocusBtn');
const resetViewBtn = document.getElementById('resetViewBtn');

slider?.addEventListener('input', (e) => {
  targetExplode = parseFloat(e.target.value);
});

toggleFocusBtn?.addEventListener('click', () => {
  rotateFocus = !rotateFocus;
  toggleFocusBtn.classList.toggle('active', rotateFocus);
});

resetViewBtn?.addEventListener('click', () => {
  targetExplode = 0;
  if (slider) slider.value = '0';
  rotateFocus = false;
  toggleFocusBtn?.classList.remove('active');
  if (isInAR && pivotRef) {
    // Allow user to re-place the lens on a new spot in AR
    lensPlaced = false;
    pivotRef.visible = false;
    arScale = 1.2;
    pivotRef.rotation.set(0, 0, -Math.PI / 2);
    pivotRef.scale.setScalar(arScale);
  } else {
    camera.position.set(0.0, 0.12, 0.72);
    controls.target.set(0, 0, 0);
    controls.update();
  }
});

// 7. Resize Handling
window.addEventListener('resize', () => {
  const w = window.innerWidth;
  const h = window.innerHeight;
  camera.aspect = w / h;
  if (!isInAR) {
    camera.setViewOffset(w, h, 0, viewOffsetY(), w, h);
  }
  camera.updateProjectionMatrix();
  renderer.setSize(w, h);
});

// 8. WebXR Render Loop (hit-test + live XR camera label projection with per-tier spacing)
renderer.setAnimationLoop((timestamp, frame) => {
  if (frame && isInAR && !lensPlaced) {
    const referenceSpace = renderer.xr.getReferenceSpace();
    const session = renderer.xr.getSession();

    if (!hitTestSourceRequested) {
      session.requestReferenceSpace('viewer').then((viewerSpace) => {
        session.requestHitTestSource({ space: viewerSpace }).then((source) => {
          hitTestSource = source;
        });
      });
      hitTestSourceRequested = true;
    }

    if (hitTestSource) {
      const hitTestResults = frame.getHitTestResults(hitTestSource);
      if (hitTestResults.length > 0) {
        const hit = hitTestResults[0];
        reticle.visible = true;
        reticle.matrix.fromArray(hit.getPose(referenceSpace).transform.matrix);
      } else {
        reticle.visible = false;
      }
    }
  }

  currentExplode += (targetExplode - currentExplode) * 0.1;

  for (const part of lensParts) {
    part.mesh.position.y = part.homeY + part.offsetY * currentExplode;
  }

  if (rotateFocus && focusRingMesh) {
    focusRingMesh.rotation.y += 0.015;
  }

  const activeCamera = isInAR ? renderer.xr.getCamera(camera) : camera;
  const showLabels = currentExplode > 0.15 && (!isInAR || lensPlaced);
  const cw = renderer.domElement.clientWidth || window.innerWidth;
  const ch = renderer.domElement.clientHeight || window.innerHeight;
  const isMobile = cw < 600;
  const padX = isMobile ? 42 : 58;
  const minGap = isMobile ? 76 : 96; // Minimum horizontal spacing between labels on the same row
  const tierOffsets = isMobile
    ? [0.13, -0.12, 0.21, -0.19]
    : [0.12, -0.11, 0.19, -0.18];

  const rows = [[], [], [], []];

  for (const { mesh, el, tier } of partLabels) {
    if (!showLabels) {
      el.style.opacity = '0';
      continue;
    }

    partBox.setFromObject(mesh);
    partBox.getCenter(tempVec);
    tempVec.y += tierOffsets[tier] * (isInAR ? arScale : 1);
    tempVec.project(activeCamera);

    const isVisible = tempVec.z >= -1 && tempVec.z <= 1;
    el.style.opacity = isVisible ? '1' : '0';
    if (!isVisible) continue;

    const rawX = (tempVec.x * 0.5 + 0.5) * cw;
    const rawY = (-tempVec.y * 0.5 + 0.5) * ch;
    const clampedY = Math.max(24, Math.min(ch - 140, rawY));
    rows[tier].push({ el, x: rawX, y: clampedY });
  }

  // Push any labels on the same vertical tier apart horizontally
  for (const row of rows) {
    row.sort((a, b) => a.x - b.x);
    for (let i = 1; i < row.length; i++) {
      if (row[i].x - row[i - 1].x < minGap) {
        row[i].x = row[i - 1].x + minGap;
      }
    }
    // Keep the rightmost label inside the screen edge
    for (let i = row.length - 1; i >= 0; i--) {
      if (row[i].x > cw - padX) {
        row[i].x = cw - padX;
        if (i > 0 && row[i].x - row[i - 1].x < minGap) {
          row[i - 1].x = row[i].x - minGap;
        }
      }
    }
    for (const item of row) {
      const clampedX = Math.max(padX, Math.min(cw - padX, item.x));
      item.el.style.left = `${clampedX}px`;
      item.el.style.top = `${item.y}px`;
    }
  }

  if (!isInAR) {
    controls.update();
  }

  renderer.render(scene, camera);
});