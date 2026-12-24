/**
 * Procedural 3D Pochacco Avatar Generator
 *
 * Generates `apps/web/public/models/pochacco-avatar.glb` using Three.js geometry
 * and GLTFExporter (glTF 2.0 binary).
 *
 * Conventions matching `apps/web/src/engine/PlayerController.ts`:
 * - +Y Up, -Z Forward (face), +X Right, -X Left
 * - Feet rest cleanly on Y = 0, centered on X = 0, Z = 0
 * - Total height ~1.35m (chibi proportions for 1 unit = 1m world scale)
 * - Packed AnimationClips: "Idle", "Walk", "Run"
 *
 * Usage:
 *   node assets/avatar/generate_pochacco.mjs
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Minimal FileReader polyfill for Node.js so Three.js GLTFExporter binary mode works without a browser DOM
if (typeof globalThis.FileReader === "undefined") {
  globalThis.FileReader = class NodeFileReader {
    readAsArrayBuffer(blob) {
      blob
        .arrayBuffer()
        .then((buf) => {
          this.result = buf;
          if (typeof this.onloadend === "function") {
            this.onloadend({ target: this });
          }
          if (typeof this.onload === "function") {
            this.onload({ target: this });
          }
        })
        .catch((err) => {
          if (typeof this.onerror === "function") {
            this.onerror(err);
          }
        });
    }

    readAsDataURL(blob) {
      blob
        .arrayBuffer()
        .then((buf) => {
          const base64 = Buffer.from(buf).toString("base64");
          const mime = blob.type || "application/octet-stream";
          this.result = `data:${mime};base64,${base64}`;
          if (typeof this.onloadend === "function") {
            this.onloadend({ target: this });
          }
          if (typeof this.onload === "function") {
            this.onload({ target: this });
          }
        })
        .catch((err) => {
          if (typeof this.onerror === "function") {
            this.onerror(err);
          }
        });
    }
  };
}

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, "../..");
const THREE_PATH = path.join(REPO_ROOT, "apps/web/node_modules/three/build/three.module.js");
const EXPORTER_PATH = path.join(
  REPO_ROOT,
  "apps/web/node_modules/three/examples/jsm/exporters/GLTFExporter.js",
);
const LOADER_PATH = path.join(
  REPO_ROOT,
  "apps/web/node_modules/three/examples/jsm/loaders/GLTFLoader.js",
);
const OUTPUT_GLB_PATH = path.join(REPO_ROOT, "apps/web/public/models/pochacco-avatar.glb");

const THREE = await import(THREE_PATH);
const { GLTFExporter } = await import(EXPORTER_PATH);
const { GLTFLoader } = await import(LOADER_PATH);

function smoothstep(edge0, edge1, x) {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

/**
 * Creates Pochacco's cute rounded chibi head with chubby lower cheeks and gentle muzzle bulge (-Z).
 */
function createHeadGeometry() {
  const geo = new THREE.SphereGeometry(0.3, 44, 32);
  const pos = geo.attributes.position;

  for (let i = 0; i < pos.count; i += 1) {
    let x = pos.getX(i);
    let y = pos.getY(i);
    let z = pos.getZ(i);

    const ny = y / 0.3; // -1..1
    const nx = x / 0.3;
    const nz = z / 0.3;

    // Slightly wider, chubbier lower cheeks
    const cheekFactor = smoothstep(0.25, -0.55, ny) * (0.14 * Math.abs(nx));
    x *= 1.07 + cheekFactor;
    y *= 0.92;
    z *= 0.93;

    // Soft muzzle protrusion on front (-Z) around lower-mid face
    if (nz < 0) {
      const frontWeight = smoothstep(0.0, -0.85, nz);
      const heightWeight = Math.exp(-Math.pow((ny + 0.16) / 0.48, 2));
      const centerWeight = Math.exp(-Math.pow(nx / 0.65, 2));
      z -= 0.032 * frontWeight * heightWeight * centerWeight;
      // Puff lower cheeks gently forward
      const cheekForward =
        smoothstep(0.15, -0.5, ny) * smoothstep(0.15, 0.7, Math.abs(nx)) * frontWeight;
      z -= 0.022 * cheekForward;
    }

    pos.setXYZ(i, x, y, z);
  }

  geo.computeVertexNormals();
  return geo;
}

/**
 * Creates a smooth rounded floppy ear extending along +Y from origin (0,0,0).
 */
function createEarGeometry(length = 0.29, maxRadius = 0.074) {
  const points = [];
  const steps = 18;
  for (let i = 0; i <= steps; i += 1) {
    const t = i / steps; // 0 (root) -> 1 (tip)
    const y = t * length;
    let r;
    if (t < 0.15) {
      // Smooth attachment taper
      r = maxRadius * (0.42 + 0.4 * smoothstep(0, 0.15, t));
    } else if (t < 0.72) {
      // Gentle plump lobe swell
      const lobe = Math.sin(((t - 0.15) / 0.57) * Math.PI * 0.72);
      r = maxRadius * (0.82 + 0.22 * lobe);
    } else {
      // Smooth hemispherical rounded tip
      const capT = (t - 0.72) / 0.28;
      r = maxRadius * 0.99 * Math.sqrt(Math.max(0, 1 - capT * capT));
    }
    points.push(new THREE.Vector2(Math.max(0.0001, r), y));
  }

  const geo = new THREE.LatheGeometry(points, 24);
  // Flatten gently front-to-back for a soft plush dog ear silhouette
  geo.scale(1.0, 1.0, 0.54);
  geo.computeVertexNormals();
  return geo;
}

/**
 * Creates one soft rounded black hair tuft extending along +Y from origin.
 */
function createHairTuftGeometry(height = 0.1, radius = 0.025) {
  const points = [];
  const steps = 12;
  for (let i = 0; i <= steps; i += 1) {
    const t = i / steps;
    const y = t * height;
    const r = radius * Math.sin((1 - t * 0.88) * Math.PI * 0.5) * (1 - 0.35 * t);
    points.push(new THREE.Vector2(Math.max(0.0001, r), y));
  }
  const geo = new THREE.LatheGeometry(points, 16);
  geo.scale(1.0, 1.0, 0.72);
  // Slight organic backward curve
  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i += 1) {
    const y = pos.getY(i);
    const t = y / height;
    pos.setZ(i, pos.getZ(i) + 0.015 * t * t);
  }
  geo.computeVertexNormals();
  return geo;
}

/**
 * Creates the bright red crew-neck t-shirt torso geometry from hem (y=0) to collar (y=0.36).
 */
function createShirtTorsoGeometry() {
  const height = 0.355;
  const points = [];
  const steps = 20;
  for (let i = 0; i <= steps; i += 1) {
    const t = i / steps; // 0 = bottom hem, 1 = neck opening
    const y = t * height;
    let r;
    if (t < 0.06) {
      // Rounded hem lip
      r = 0.195 + 0.014 * Math.sin((t / 0.06) * Math.PI * 0.5);
    } else if (t < 0.6) {
      // Chubby round belly tapering smoothly toward chest
      const mid = (t - 0.06) / 0.54;
      r = 0.209 - 0.025 * smoothstep(0, 1, mid);
    } else {
      // Shoulders to crew neckline
      const top = (t - 0.6) / 0.4;
      r = 0.184 - 0.072 * smoothstep(0, 1, top);
    }
    points.push(new THREE.Vector2(Math.max(0.001, r), y));
  }

  const geo = new THREE.LatheGeometry(points, 32);
  geo.scale(1.04, 1.0, 0.88);
  geo.computeVertexNormals();
  return geo;
}

/**
 * Creates a short red t-shirt sleeve extending downward along -Y from shoulder pivot.
 */
function createSleeveGeometry(length = 0.088) {
  const points = [];
  const steps = 12;
  for (let i = 0; i <= steps; i += 1) {
    const t = i / steps; // 0 = shoulder top, 1 = sleeve cuff
    const y = -t * length;
    let r;
    if (t < 0.35) {
      r = 0.064 * Math.sin(0.55 + (t / 0.35) * 0.9);
    } else {
      r = 0.064 + 0.01 * smoothstep(0.35, 1.0, t);
    }
    points.push(new THREE.Vector2(Math.max(0.001, r), y));
  }
  const geo = new THREE.LatheGeometry(points, 20);
  geo.computeVertexNormals();
  return geo;
}

/**
 * Creates a short white arm + rounded paw with subtle finger/thumb indentation ("khía bàn tay nhẹ").
 */
function createArmAndHandGeometry(sideSign) {
  // Extends from y = -0.05 (inside sleeve) down to y = -0.185 (paw tip)
  const topY = -0.05;
  const length = 0.135;
  const points = [];
  const steps = 18;
  for (let i = 0; i <= steps; i += 1) {
    const t = i / steps; // 0 (top) -> 1 (paw tip)
    const y = topY - t * length;
    let r;
    if (t < 0.52) {
      r = 0.044 + 0.004 * smoothstep(0, 0.52, t);
    } else if (t < 0.82) {
      // Plump rounded paw
      r = 0.048 + 0.008 * Math.sin(((t - 0.52) / 0.3) * Math.PI);
    } else {
      const capT = (t - 0.82) / 0.18;
      r = 0.048 * Math.sqrt(Math.max(0, 1 - capT * capT));
    }
    points.push(new THREE.Vector2(Math.max(0.0001, r), y));
  }

  const geo = new THREE.LatheGeometry(points, 24);
  const pos = geo.attributes.position;

  // Add subtle thumb/finger crease on the inner-front face of the paw
  for (let i = 0; i < pos.count; i += 1) {
    let x = pos.getX(i);
    let y = pos.getY(i);
    let z = pos.getZ(i);

    const t = (topY - y) / length;
    if (t > 0.62) {
      const pawDepth = smoothstep(0.62, 0.85, t);
      // Slight flatten on inner/outer axis
      x *= 0.92;
      // Subtle finger crease on bottom-front (-Z) and inner-side thumb notch
      const frontCrease = Math.exp(-Math.pow((x - 0.008 * -sideSign) / 0.011, 2)) *
        smoothstep(0.0, -0.035, z);
      const thumbGroove =
        Math.exp(-Math.pow((z + 0.018) / 0.012, 2)) *
        smoothstep(0.0, -sideSign * 0.035, x);

      const indent = 0.0075 * pawDepth * (frontCrease * 0.75 + thumbGroove * 0.85);
      const radialLen = Math.hypot(x, z) || 1;
      x -= (x / radialLen) * indent;
      z -= (z / radialLen) * indent;
    }

    pos.setXYZ(i, x, y, z);
  }

  geo.computeVertexNormals();
  return geo;
}

/**
 * Creates a short white leg + paw foot whose sole rests flat at y = -pivotY (world Y = 0).
 */
function createLegAndFootGeometry(pivotY = 0.24) {
  const geo = new THREE.Group();
  geo.name = "LegGeometryParts";

  // Smooth rounded leg column from y=0 down to y=-pivotY + 0.045
  const legHeight = pivotY - 0.035;
  const legPoints = [];
  const steps = 14;
  for (let i = 0; i <= steps; i += 1) {
    const t = i / steps;
    const y = -t * legHeight;
    const r = 0.072 - 0.008 * smoothstep(0, 1, t);
    legPoints.push(new THREE.Vector2(Math.max(0.001, r), y));
  }
  const legGeo = new THREE.LatheGeometry(legPoints, 22);
  legGeo.computeVertexNormals();

  // Cute rounded paw foot sitting at y = -pivotY (sole flattened at exact -pivotY)
  const footGeo = new THREE.SphereGeometry(0.075, 24, 18);
  footGeo.scale(0.95, 0.72, 1.38);
  const footPos = footGeo.attributes.position;
  const footCenterY = -pivotY + 0.046;
  const footOffsetZ = -0.028; // Extends forward toward -Z

  for (let i = 0; i < footPos.count; i += 1) {
    const x = footPos.getX(i);
    let y = footPos.getY(i) + footCenterY;
    const z = footPos.getZ(i) + footOffsetZ;

    // Flatten bottom sole cleanly onto Y = -pivotY (world Y = 0)
    if (y < -pivotY) {
      y = -pivotY;
    }
    footPos.setXYZ(i, x, y, z);
  }
  footGeo.computeVertexNormals();

  return { legGeo, footGeo };
}

/**
 * Creates a small curved black tail extending backward (+Z) and slightly upward (+Y).
 */
function createTailGeometry() {
  const curve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(0, 0, 0),
    new THREE.Vector3(0, 0.022, 0.048),
    new THREE.Vector3(0, 0.068, 0.082),
    new THREE.Vector3(0, 0.105, 0.078),
  ]);
  const tubeGeo = new THREE.TubeGeometry(curve, 16, 0.024, 14, false);
  const tipGeo = new THREE.SphereGeometry(0.024, 14, 10);
  tipGeo.translate(0, 0.105, 0.078);
  return { tubeGeo, tipGeo };
}

/**
 * Builds the complete Pochacco rig and returns { root, pivots }.
 */
function buildPochaccoAvatar() {
  const whiteMat = new THREE.MeshStandardMaterial({
    name: "PochaccoWhite",
    color: 0xfaf9f6,
    roughness: 0.62,
    metalness: 0.02,
  });

  const softBlackMat = new THREE.MeshStandardMaterial({
    name: "PochaccoSoftBlack",
    color: 0x19191e,
    roughness: 0.52,
    metalness: 0.03,
  });

  const glossBlackMat = new THREE.MeshStandardMaterial({
    name: "PochaccoGlossBlack",
    color: 0x111115,
    roughness: 0.12,
    metalness: 0.08,
  });

  const redShirtMat = new THREE.MeshStandardMaterial({
    name: "PochaccoRedShirt",
    color: 0xd92b2b,
    roughness: 0.68,
    metalness: 0.02,
  });

  const root = new THREE.Group();
  root.name = "PochaccoRoot";

  const bodyRig = new THREE.Group();
  bodyRig.name = "BodyRig";
  root.add(bodyRig);

  // --- Lower Body (White hips/shorts area) ---
  const hipsGeo = new THREE.SphereGeometry(0.19, 28, 20);
  hipsGeo.scale(1.04, 0.72, 0.9);
  hipsGeo.computeVertexNormals();
  const hipsMesh = new THREE.Mesh(hipsGeo, whiteMat);
  hipsMesh.name = "LowerBody";
  hipsMesh.position.set(0, 0.3, 0);
  bodyRig.add(hipsMesh);

  // --- Red Crew-Neck T-Shirt ---
  const shirtMesh = new THREE.Mesh(createShirtTorsoGeometry(), redShirtMat);
  shirtMesh.name = "RedTShirt";
  shirtMesh.position.set(0, 0.31, 0);
  bodyRig.add(shirtMesh);

  const collarGeo = new THREE.TorusGeometry(0.112, 0.02, 14, 28);
  collarGeo.rotateX(Math.PI / 2);
  collarGeo.scale(1.04, 1.0, 0.9);
  collarGeo.computeVertexNormals();
  const collarMesh = new THREE.Mesh(collarGeo, redShirtMat);
  collarMesh.name = "ShirtCollar";
  collarMesh.position.set(0, 0.662, 0);
  bodyRig.add(collarMesh);

  // Short white neck connector
  const neckMesh = new THREE.Mesh(new THREE.CylinderGeometry(0.095, 0.105, 0.07, 20), whiteMat);
  neckMesh.name = "Neck";
  neckMesh.position.set(0, 0.67, 0);
  bodyRig.add(neckMesh);

  // --- Legs & Feet (Y = 0 contact) ---
  const legPivotY = 0.24;
  const { legGeo: leftLegGeo, footGeo: leftFootGeo } = createLegAndFootGeometry(legPivotY);
  const leftLegPivot = new THREE.Group();
  leftLegPivot.name = "LeftLegPivot";
  leftLegPivot.position.set(-0.098, legPivotY, 0);
  const leftLegMesh = new THREE.Mesh(leftLegGeo, whiteMat);
  leftLegMesh.name = "LeftLeg";
  const leftFootMesh = new THREE.Mesh(leftFootGeo, whiteMat);
  leftFootMesh.name = "LeftFoot";
  leftLegPivot.add(leftLegMesh, leftFootMesh);
  bodyRig.add(leftLegPivot);

  const { legGeo: rightLegGeo, footGeo: rightFootGeo } = createLegAndFootGeometry(legPivotY);
  const rightLegPivot = new THREE.Group();
  rightLegPivot.name = "RightLegPivot";
  rightLegPivot.position.set(0.098, legPivotY, 0);
  const rightLegMesh = new THREE.Mesh(rightLegGeo, whiteMat);
  rightLegMesh.name = "RightLeg";
  const rightFootMesh = new THREE.Mesh(rightFootGeo, whiteMat);
  rightFootMesh.name = "RightFoot";
  rightLegPivot.add(rightLegMesh, rightFootMesh);
  bodyRig.add(rightLegPivot);

  // --- Arms & Short Sleeves ---
  const armRestAngle = 0.34; // outward flare

  const leftArmPivot = new THREE.Group();
  leftArmPivot.name = "LeftArmPivot";
  leftArmPivot.position.set(-0.185, 0.59, 0);
  leftArmPivot.rotation.set(0, 0, -armRestAngle);
  const leftShoulderCap = new THREE.Mesh(new THREE.SphereGeometry(0.06, 16, 12), redShirtMat);
  leftShoulderCap.name = "LeftSleeveCap";
  const leftSleeve = new THREE.Mesh(createSleeveGeometry(0.088), redShirtMat);
  leftSleeve.name = "LeftSleeve";
  const leftArm = new THREE.Mesh(createArmAndHandGeometry(-1), whiteMat);
  leftArm.name = "LeftArm";
  leftArmPivot.add(leftShoulderCap, leftSleeve, leftArm);
  bodyRig.add(leftArmPivot);

  const rightArmPivot = new THREE.Group();
  rightArmPivot.name = "RightArmPivot";
  rightArmPivot.position.set(0.185, 0.59, 0);
  rightArmPivot.rotation.set(0, 0, armRestAngle);
  const rightShoulderCap = new THREE.Mesh(new THREE.SphereGeometry(0.06, 16, 12), redShirtMat);
  rightShoulderCap.name = "RightSleeveCap";
  const rightSleeve = new THREE.Mesh(createSleeveGeometry(0.088), redShirtMat);
  rightSleeve.name = "RightSleeve";
  const rightArm = new THREE.Mesh(createArmAndHandGeometry(1), whiteMat);
  rightArm.name = "RightArm";
  rightArmPivot.add(rightShoulderCap, rightSleeve, rightArm);
  bodyRig.add(rightArmPivot);

  // --- Tail (Small curved black tail on +Z back) ---
  const tailPivot = new THREE.Group();
  tailPivot.name = "TailPivot";
  tailPivot.position.set(0, 0.305, 0.16);
  const { tubeGeo: tailTubeGeo, tipGeo: tailTipGeo } = createTailGeometry();
  const tailTube = new THREE.Mesh(tailTubeGeo, softBlackMat);
  tailTube.name = "Tail";
  const tailTip = new THREE.Mesh(tailTipGeo, softBlackMat);
  tailTip.name = "TailTip";
  tailPivot.add(tailTube, tailTip);
  bodyRig.add(tailPivot);

  // --- Head & Facial Features ---
  const headPivot = new THREE.Group();
  headPivot.name = "HeadPivot";
  headPivot.position.set(0, 0.675, 0);
  bodyRig.add(headPivot);

  const headMesh = new THREE.Mesh(createHeadGeometry(), whiteMat);
  headMesh.name = "Head";
  headMesh.position.set(0, 0.285, 0);
  headPivot.add(headMesh);

  // 2 Vertical oval glossy black eyes (-Z face)
  const eyeGeo = new THREE.SphereGeometry(1, 22, 16);
  eyeGeo.scale(0.032, 0.046, 0.022);
  eyeGeo.computeVertexNormals();

  const leftEye = new THREE.Mesh(eyeGeo, glossBlackMat);
  leftEye.name = "LeftEye";
  leftEye.position.set(-0.115, 0.275, -0.258);
  leftEye.rotation.set(0.06, 0.26, 0);

  const rightEye = new THREE.Mesh(eyeGeo.clone(), glossBlackMat);
  rightEye.name = "RightEye";
  rightEye.position.set(0.115, 0.275, -0.258);
  rightEye.rotation.set(0.06, -0.26, 0);
  headPivot.add(leftEye, rightEye);

  // 1 Horizontal oval glossy black nose (-Z face)
  const noseGeo = new THREE.SphereGeometry(1, 22, 16);
  noseGeo.scale(0.047, 0.031, 0.027);
  noseGeo.computeVertexNormals();
  const nose = new THREE.Mesh(noseGeo, glossBlackMat);
  nose.name = "Nose";
  nose.position.set(0, 0.232, -0.286);
  nose.rotation.set(0.1, 0, 0);
  headPivot.add(nose);

  // 3 Small black hair tufts on crown of head
  const tuftCenter = new THREE.Mesh(createHairTuftGeometry(0.115, 0.026), softBlackMat);
  tuftCenter.name = "HairTuftCenter";
  tuftCenter.position.set(0, 0.545, -0.01);

  const tuftLeft = new THREE.Mesh(createHairTuftGeometry(0.095, 0.022), softBlackMat);
  tuftLeft.name = "HairTuftLeft";
  tuftLeft.position.set(-0.042, 0.54, 0);
  tuftLeft.rotation.set(0.05, 0, 0.36);

  const tuftRight = new THREE.Mesh(createHairTuftGeometry(0.095, 0.022), softBlackMat);
  tuftRight.name = "HairTuftRight";
  tuftRight.position.set(0.042, 0.54, 0);
  tuftRight.rotation.set(0.05, 0, -0.36);
  headPivot.add(tuftCenter, tuftLeft, tuftRight);

  // 2 Long rounded black ears:
  // Left ear (-X) tilted diagonally upward; Right ear (+X) perked sideways
  const leftEarPivot = new THREE.Group();
  leftEarPivot.name = "LeftEarPivot";
  leftEarPivot.position.set(-0.25, 0.43, 0.01);
  leftEarPivot.rotation.set(0.06, 0.08, 0.68);
  const leftEarMesh = new THREE.Mesh(createEarGeometry(0.285, 0.072), softBlackMat);
  leftEarMesh.name = "LeftEar";
  leftEarMesh.position.set(0, -0.03, 0);
  leftEarPivot.add(leftEarMesh);
  headPivot.add(leftEarPivot);

  const rightEarPivot = new THREE.Group();
  rightEarPivot.name = "RightEarPivot";
  rightEarPivot.position.set(0.275, 0.34, 0.01);
  rightEarPivot.rotation.set(0.05, -0.08, -1.36);
  const rightEarMesh = new THREE.Mesh(createEarGeometry(0.295, 0.074), softBlackMat);
  rightEarMesh.name = "RightEar";
  rightEarMesh.position.set(0, -0.03, 0);
  rightEarPivot.add(rightEarMesh);
  headPivot.add(rightEarPivot);

  // Normalize exact scale so total height === 1.35m and min.y === 0
  root.updateMatrixWorld(true);
  const rawBox = new THREE.Box3().setFromObject(root);
  const rawHeight = rawBox.max.y - rawBox.min.y;
  const targetHeight = 1.35;
  const scaleFactor = targetHeight / rawHeight;

  root.scale.setScalar(scaleFactor);
  root.updateMatrixWorld(true);
  const scaledBox = new THREE.Box3().setFromObject(root);
  // Keep spine/torso centered at X = 0, Z = 0 and rest soles cleanly on Y = 0
  root.position.set(0, -scaledBox.min.y, 0);
  root.updateMatrixWorld(true);

  return {
    root,
    restPoses: {
      bodyPos: bodyRig.position.clone(),
      bodyQuat: bodyRig.quaternion.clone(),
      headQuat: headPivot.quaternion.clone(),
      leftEarQuat: leftEarPivot.quaternion.clone(),
      rightEarQuat: rightEarPivot.quaternion.clone(),
      leftArmQuat: leftArmPivot.quaternion.clone(),
      rightArmQuat: rightArmPivot.quaternion.clone(),
      leftLegQuat: leftLegPivot.quaternion.clone(),
      rightLegQuat: rightLegPivot.quaternion.clone(),
      tailQuat: tailPivot.quaternion.clone(),
    },
  };
}

/**
 * Helper to sample a QuaternionKeyframeTrack from a time-varying Euler offset composed with rest quaternion.
 */
function buildQuatTrack(nodeName, duration, samples, restQuat, eulerFn) {
  const times = [];
  const values = [];
  const deltaQuat = new THREE.Quaternion();
  const finalQuat = new THREE.Quaternion();
  const euler = new THREE.Euler(0, 0, 0, "YXZ");

  for (let i = 0; i <= samples; i += 1) {
    const u = i / samples;
    const t = u * duration;
    const [rx, ry, rz] = eulerFn(u);
    euler.set(rx, ry, rz, "YXZ");
    deltaQuat.setFromEuler(euler);
    // Multiply restQuat * deltaQuat for local offset, or deltaQuat * restQuat for parent-space swing
    finalQuat.copy(deltaQuat).multiply(restQuat).normalize();
    times.push(t);
    values.push(finalQuat.x, finalQuat.y, finalQuat.z, finalQuat.w);
  }

  return new THREE.QuaternionKeyframeTrack(`${nodeName}.quaternion`, times, values);
}

/**
 * Helper to sample a VectorKeyframeTrack for position offsets.
 */
function buildPosTrack(nodeName, duration, samples, restPos, posFn) {
  const times = [];
  const values = [];
  for (let i = 0; i <= samples; i += 1) {
    const u = i / samples;
    const t = u * duration;
    const [dx, dy, dz] = posFn(u);
    times.push(t);
    values.push(restPos.x + dx, restPos.y + dy, restPos.z + dz);
  }
  return new THREE.VectorKeyframeTrack(`${nodeName}.position`, times, values);
}

/**
 * Builds the 3 required AnimationClips: "Idle", "Walk", "Run".
 */
function buildAnimationClips(rest) {
  const TAU = Math.PI * 2;

  // 1. Idle: gentle bob + subtle head/ear/tail wiggle
  const idleDur = 2.0;
  const idleSamples = 24;
  const idleClip = new THREE.AnimationClip("Idle", idleDur, [
    buildPosTrack("BodyRig", idleDur, idleSamples, rest.bodyPos, (u) => [
      0,
      0.012 * (0.5 - 0.5 * Math.cos(u * TAU * 2)),
      0,
    ]),
    buildQuatTrack("HeadPivot", idleDur, idleSamples, rest.headQuat, (u) => [
      0.025 * Math.sin(u * TAU * 2),
      0.035 * Math.sin(u * TAU),
      0.03 * Math.sin(u * TAU),
    ]),
    buildQuatTrack("LeftEarPivot", idleDur, idleSamples, rest.leftEarQuat, (u) => [
      0,
      0,
      0.07 * Math.sin(u * TAU * 2),
    ]),
    buildQuatTrack("RightEarPivot", idleDur, idleSamples, rest.rightEarQuat, (u) => [
      0,
      0,
      -0.08 * Math.sin(u * TAU * 2 + 0.4),
    ]),
    buildQuatTrack("TailPivot", idleDur, idleSamples, rest.tailQuat, (u) => [
      0.04 * Math.sin(u * TAU * 2),
      0.24 * Math.sin(u * TAU * 2),
      0,
    ]),
    buildQuatTrack("LeftArmPivot", idleDur, idleSamples, rest.leftArmQuat, (u) => [
      0.04 * Math.sin(u * TAU),
      0,
      -0.03 * Math.sin(u * TAU * 2),
    ]),
    buildQuatTrack("RightArmPivot", idleDur, idleSamples, rest.rightArmQuat, (u) => [
      -0.04 * Math.sin(u * TAU),
      0,
      0.03 * Math.sin(u * TAU * 2),
    ]),
  ]);

  // 2. Walk: rhythmic limb swing + bouncy torso + waddle + ear/tail bounce
  const walkDur = 0.8;
  const walkSamples = 24;
  const walkClip = new THREE.AnimationClip("Walk", walkDur, [
    buildPosTrack("BodyRig", walkDur, walkSamples, rest.bodyPos, (u) => [
      0,
      0.026 * Math.abs(Math.sin(u * TAU)),
      0,
    ]),
    buildQuatTrack("BodyRig", walkDur, walkSamples, rest.bodyQuat, (u) => [
      -0.04, // very subtle forward engagement
      0.055 * Math.sin(u * TAU),
      0.045 * Math.sin(u * TAU),
    ]),
    buildQuatTrack("HeadPivot", walkDur, walkSamples, rest.headQuat, (u) => [
      0.03 + 0.02 * Math.cos(u * TAU * 2),
      -0.04 * Math.sin(u * TAU),
      -0.03 * Math.sin(u * TAU),
    ]),
    buildQuatTrack("LeftLegPivot", walkDur, walkSamples, rest.leftLegQuat, (u) => [
      0.52 * Math.sin(u * TAU),
      0,
      0,
    ]),
    buildQuatTrack("RightLegPivot", walkDur, walkSamples, rest.rightLegQuat, (u) => [
      -0.52 * Math.sin(u * TAU),
      0,
      0,
    ]),
    buildQuatTrack("LeftArmPivot", walkDur, walkSamples, rest.leftArmQuat, (u) => [
      -0.48 * Math.sin(u * TAU),
      0,
      0,
    ]),
    buildQuatTrack("RightArmPivot", walkDur, walkSamples, rest.rightArmQuat, (u) => [
      0.48 * Math.sin(u * TAU),
      0,
      0,
    ]),
    buildQuatTrack("LeftEarPivot", walkDur, walkSamples, rest.leftEarQuat, (u) => [
      0.06 * Math.sin(u * TAU * 2),
      0,
      0.13 * Math.sin(u * TAU * 2),
    ]),
    buildQuatTrack("RightEarPivot", walkDur, walkSamples, rest.rightEarQuat, (u) => [
      0.06 * Math.sin(u * TAU * 2 + 0.3),
      0,
      -0.14 * Math.sin(u * TAU * 2 + 0.3),
    ]),
    buildQuatTrack("TailPivot", walkDur, walkSamples, rest.tailQuat, (u) => [
      0.06 * Math.sin(u * TAU * 2),
      0.32 * Math.sin(u * TAU * 2),
      0,
    ]),
  ]);

  // 3. Run: faster cadence + forward body lean (-X rotation leans toward -Z) + wide stride
  const runDur = 0.5;
  const runSamples = 24;
  const runClip = new THREE.AnimationClip("Run", runDur, [
    buildPosTrack("BodyRig", runDur, runSamples, rest.bodyPos, (u) => [
      0,
      -0.012 + 0.044 * Math.abs(Math.sin(u * TAU)),
      0,
    ]),
    buildQuatTrack("BodyRig", runDur, runSamples, rest.bodyQuat, (u) => [
      -0.19, // forward lean toward -Z
      0.08 * Math.sin(u * TAU),
      0.065 * Math.sin(u * TAU),
    ]),
    buildQuatTrack("HeadPivot", runDur, runSamples, rest.headQuat, (u) => [
      0.14 + 0.03 * Math.cos(u * TAU * 2), // counter-pitch to look ahead
      -0.06 * Math.sin(u * TAU),
      -0.04 * Math.sin(u * TAU),
    ]),
    buildQuatTrack("LeftLegPivot", runDur, runSamples, rest.leftLegQuat, (u) => [
      0.86 * Math.sin(u * TAU),
      0,
      0,
    ]),
    buildQuatTrack("RightLegPivot", runDur, runSamples, rest.rightLegQuat, (u) => [
      -0.86 * Math.sin(u * TAU),
      0,
      0,
    ]),
    buildQuatTrack("LeftArmPivot", runDur, runSamples, rest.leftArmQuat, (u) => [
      -0.84 * Math.sin(u * TAU),
      0,
      0,
    ]),
    buildQuatTrack("RightArmPivot", runDur, runSamples, rest.rightArmQuat, (u) => [
      0.84 * Math.sin(u * TAU),
      0,
      0,
    ]),
    buildQuatTrack("LeftEarPivot", runDur, runSamples, rest.leftEarQuat, (u) => [
      0.14 + 0.1 * Math.sin(u * TAU * 2),
      0,
      0.22 * Math.sin(u * TAU * 2),
    ]),
    buildQuatTrack("RightEarPivot", runDur, runSamples, rest.rightEarQuat, (u) => [
      0.16 + 0.1 * Math.sin(u * TAU * 2 + 0.2),
      0,
      -0.22 * Math.sin(u * TAU * 2 + 0.2),
    ]),
    buildQuatTrack("TailPivot", runDur, runSamples, rest.tailQuat, (u) => [
      0.1 * Math.sin(u * TAU * 2),
      0.42 * Math.sin(u * TAU * 2),
      0,
    ]),
  ]);

  return [idleClip, walkClip, runClip];
}

async function main() {
  const { root, restPoses } = buildPochaccoAvatar();
  const animations = buildAnimationClips(restPoses);

  const bbox = new THREE.Box3().setFromObject(root);
  const size = bbox.getSize(new THREE.Vector3());
  const center = bbox.getCenter(new THREE.Vector3());

  const exporter = new GLTFExporter();
  const glbBuffer = await new Promise((resolve, reject) => {
    exporter.parse(
      root,
      (result) => {
        if (result instanceof ArrayBuffer) {
          resolve(result);
        } else {
          reject(new Error("Expected binary ArrayBuffer from GLTFExporter"));
        }
      },
      reject,
      { binary: true, animations },
    );
  });

  // Verify GLB v2 header
  const view = new DataView(glbBuffer);
  const magic = String.fromCharCode(
    view.getUint8(0),
    view.getUint8(1),
    view.getUint8(2),
    view.getUint8(3),
  );
  const version = view.getUint32(4, true);
  const declaredLen = view.getUint32(8, true);

  if (magic !== "glTF" || version !== 2 || declaredLen !== glbBuffer.byteLength) {
    throw new Error(
      `Invalid GLB header: magic=${magic}, version=${version}, len=${declaredLen}/${glbBuffer.byteLength}`,
    );
  }
  if (glbBuffer.byteLength >= 2 * 1024 * 1024) {
    throw new Error(`GLB exceeds 2 MB limit: ${glbBuffer.byteLength} bytes`);
  }

  fs.mkdirSync(path.dirname(OUTPUT_GLB_PATH), { recursive: true });
  fs.writeFileSync(OUTPUT_GLB_PATH, Buffer.from(glbBuffer));

  // Round-trip verification with GLTFLoader
  const loader = new GLTFLoader();
  const parsed = await loader.parseAsync(glbBuffer, "");
  const clipNames = parsed.animations.map((c) => `${c.name} (${c.duration.toFixed(2)}s, ${c.tracks.length} tracks)`);

  console.log("Generated:", OUTPUT_GLB_PATH);
  console.log("File size:", glbBuffer.byteLength, "bytes", `(${(glbBuffer.byteLength / 1024).toFixed(1)} KB)`);
  console.log("GLB header:", `${magic} v${version}, length=${declaredLen}`);
  console.log(
    "Bounds (m):",
    `min=(${bbox.min.x.toFixed(3)}, ${bbox.min.y.toFixed(3)}, ${bbox.min.z.toFixed(3)})`,
    `max=(${bbox.max.x.toFixed(3)}, ${bbox.max.y.toFixed(3)}, ${bbox.max.z.toFixed(3)})`,
    `size=(${size.x.toFixed(3)}, ${size.y.toFixed(3)}, ${size.z.toFixed(3)})`,
    `center=(${center.x.toFixed(3)}, ${center.y.toFixed(3)}, ${center.z.toFixed(3)})`,
  );
  console.log("Animations:", clipNames.join(" | "));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
