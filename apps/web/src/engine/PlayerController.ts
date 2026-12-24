import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { MeshBVH } from "three-mesh-bvh";
import { DEFAULT_MAX_GLB_BYTES, validateGlbBuffer } from "@/lib/api";
import { disposeObject3D } from "@/lib/dispose";
import type { ParsedInteractPoint } from "./SceneNodeParser";

export const CAPSULE_HEIGHT = 1.75;
export const CAPSULE_RADIUS = 0.35;
export const PLAYER_EYE_HEIGHT = 1.6;
export const INTERACT_DISTANCE_M = 2.5;
export const DEFAULT_WALK_SPEED = 4.5;
export const DEFAULT_SPRINT_SPEED = 8.5;
export const DEFAULT_JUMP_SPEED = 6.2;
export const DEFAULT_GRAVITY = 20.0;
export const DEFAULT_MOUSE_SENSITIVITY = 0.0022;
export const MAX_PLAYER_PITCH_RAD = Math.PI / 2 - 0.05;
export const MIN_GROUND_NORMAL_Y = 0.65;
export const THIRD_PERSON_CAMERA_DISTANCE = 3.5;
export const THIRD_PERSON_PIVOT_HEIGHT = 1.45;
export const THIRD_PERSON_MIN_DISTANCE = 0.4;
export const THIRD_PERSON_WALL_OFFSET = 0.25;
export const MAX_PLAYER_DELTA_SEC = 0.1;
export const DEFAULT_AVATAR_URL = "/models/pochacco-avatar.glb";
export const AVATAR_CROSSFADE_SEC = 0.18;
export const DEFAULT_MIN_RESPAWN_Y = -5;
export const DEFAULT_WORLD_BOUNDS_MARGIN = 6;
export const MAX_STEP_UP_HEIGHT = 0.35;
export const MIN_WALKABLE_SLOPE_NORMAL_Y = 0.75;
export const MIN_COLLISION_SUBSTEPS = 4;
export const MAX_SUBSTEPS = 16;
export const PLAYER_RESPAWN_EVENT = "player:respawn";

const MAX_SUBSTEP_SEC = 1 / 60;
const COLLIDER_SOLVER_ITERATIONS = 4;
const GROUND_STICK_DISTANCE = 0.35;
const RETICLE_ALIGN_DOT_THRESHOLD = 0.75;
const EPSILON = 1e-6;

export type CameraMode = "first-person" | "third-person";
export type AvatarAnimState = "idle" | "walk" | "run";
export type RespawnReason = "below-min-y" | "out-of-bounds";

export interface PlayerRespawnEventDetail {
  reason: RespawnReason;
  position: [number, number, number];
}

export interface WorldBoundsXZ {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

export interface AvatarAssetInput {
  scene: THREE.Object3D;
  animations?: readonly THREE.AnimationClip[];
}

export interface PlayerControllerOptions {
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  domElement: HTMLElement;
  initialMode?: CameraMode;
  walkSpeed?: number;
  sprintSpeed?: number;
  jumpSpeed?: number;
  gravity?: number;
  mouseSensitivity?: number;
  interactDistance?: number;
  thirdPersonDistance?: number;
  minY?: number;
  avatarAsset?: AvatarAssetInput | null;
  avatarUrl?: string | null;
  onPointerLockChange?: (locked: boolean) => void;
  onCameraModeChange?: (mode: CameraMode) => void;
  onNearbyInteractChange?: (interactId: string | null) => void;
  onRespawn?: (detail: PlayerRespawnEventDetail) => void;
}

interface BuiltColliderBvh {
  geometry: THREE.BufferGeometry;
  boundsTree: MeshBVH;
}

interface AvatarRigHandle {
  contentRoot: THREE.Object3D;
  mixer: THREE.AnimationMixer;
  idleAction: THREE.AnimationAction;
  walkAction: THREE.AnimationAction;
  runAction: THREE.AnimationAction;
  hasDistinctRunClip: boolean;
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) {
    return min;
  }
  return Math.min(max, Math.max(min, value));
}

function toVector3(input: THREE.Vector3 | readonly [number, number, number]): THREE.Vector3 {
  if (Array.isArray(input)) {
    return new THREE.Vector3(
      Number.isFinite(input[0]) ? input[0] : 0,
      Number.isFinite(input[1]) ? input[1] : 0,
      Number.isFinite(input[2]) ? input[2] : 0,
    );
  }
  const vec = input as THREE.Vector3;
  return new THREE.Vector3(
    Number.isFinite(vec.x) ? vec.x : 0,
    Number.isFinite(vec.y) ? vec.y : 0,
    Number.isFinite(vec.z) ? vec.z : 0,
  );
}

function isEditableElement(target: EventTarget | null): boolean {
  if (!target || typeof target !== "object") {
    return false;
  }
  const el = target as { tagName?: string; isContentEditable?: boolean };
  if (el.isContentEditable) {
    return true;
  }
  const tag = typeof el.tagName === "string" ? el.tagName.toUpperCase() : "";
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
}

function countMeshTriangles(mesh: THREE.Mesh): number {
  const geometry = mesh.geometry;
  const posAttr = geometry?.attributes?.position;
  if (!posAttr || posAttr.count <= 0) {
    return 0;
  }
  const baseTriangles = geometry.index
    ? Math.floor(geometry.index.count / 3)
    : Math.floor(posAttr.count / 3);
  if (baseTriangles <= 0) {
    return 0;
  }
  const instanced = mesh as THREE.InstancedMesh;
  if (instanced.isInstancedMesh) {
    return baseTriangles * Math.max(0, instanced.count);
  }
  return baseTriangles;
}

/**
 * Merges world-transformed triangles from all collider meshes into one static BufferGeometry
 * and generates a `MeshBVH` boundsTree on it.
 */
function buildStaticColliderBvh(meshes: readonly THREE.Mesh[]): BuiltColliderBvh | null {
  let totalTriangles = 0;
  const seenMeshes = new Set<THREE.Mesh>();
  const validMeshes: THREE.Mesh[] = [];

  for (const mesh of meshes) {
    if (!mesh || (!mesh.isMesh && !(mesh as THREE.InstancedMesh).isInstancedMesh)) {
      continue;
    }
    if (seenMeshes.has(mesh)) {
      continue;
    }
    seenMeshes.add(mesh);
    mesh.updateWorldMatrix(true, false);
    const tris = countMeshTriangles(mesh);
    if (tris > 0) {
      validMeshes.push(mesh);
      totalTriangles += tris;
    }
  }

  if (totalTriangles === 0) {
    return null;
  }

  const positions = new Float32Array(totalTriangles * 9);
  const vA = new THREE.Vector3();
  const vB = new THREE.Vector3();
  const vC = new THREE.Vector3();
  const instanceMatrix = new THREE.Matrix4();
  const worldMatrix = new THREE.Matrix4();

  let writeOffset = 0;

  const appendGeometryWithMatrix = (
    geometry: THREE.BufferGeometry,
    matrix: THREE.Matrix4,
  ): void => {
    const posAttr = geometry.attributes.position;
    if (!posAttr) {
      return;
    }
    const indexAttr = geometry.index;
    const triCount = indexAttr
      ? Math.floor(indexAttr.count / 3)
      : Math.floor(posAttr.count / 3);
    const flipWinding = matrix.determinant() < 0;

    for (let t = 0; t < triCount; t += 1) {
      const i0 = indexAttr ? indexAttr.getX(t * 3) : t * 3;
      const i1 = indexAttr ? indexAttr.getX(t * 3 + 1) : t * 3 + 1;
      const i2 = indexAttr ? indexAttr.getX(t * 3 + 2) : t * 3 + 2;

      vA.fromBufferAttribute(posAttr, i0).applyMatrix4(matrix);
      vB.fromBufferAttribute(posAttr, i1).applyMatrix4(matrix);
      vC.fromBufferAttribute(posAttr, i2).applyMatrix4(matrix);

      if (flipWinding) {
        const tmpX = vB.x;
        const tmpY = vB.y;
        const tmpZ = vB.z;
        vB.copy(vC);
        vC.set(tmpX, tmpY, tmpZ);
      }

      positions[writeOffset++] = vA.x;
      positions[writeOffset++] = vA.y;
      positions[writeOffset++] = vA.z;
      positions[writeOffset++] = vB.x;
      positions[writeOffset++] = vB.y;
      positions[writeOffset++] = vB.z;
      positions[writeOffset++] = vC.x;
      positions[writeOffset++] = vC.y;
      positions[writeOffset++] = vC.z;
    }
  };

  for (const mesh of validMeshes) {
    mesh.updateWorldMatrix(true, false);
    const instanced = mesh as THREE.InstancedMesh;
    if (instanced.isInstancedMesh) {
      for (let i = 0; i < instanced.count; i += 1) {
        instanced.getMatrixAt(i, instanceMatrix);
        worldMatrix.multiplyMatrices(mesh.matrixWorld, instanceMatrix);
        appendGeometryWithMatrix(mesh.geometry, worldMatrix);
      }
    } else {
      appendGeometryWithMatrix(mesh.geometry, mesh.matrixWorld);
    }
  }

  const mergedGeometry = new THREE.BufferGeometry();
  mergedGeometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  mergedGeometry.computeBoundingBox();
  mergedGeometry.computeBoundingSphere();

  const boundsTree = new MeshBVH(mergedGeometry);
  mergedGeometry.boundsTree = boundsTree;

  return { geometry: mergedGeometry, boundsTree };
}

function isSafeRelativeAvatarUrl(url: string): boolean {
  if (typeof url !== "string" || url.length === 0) {
    return false;
  }

  let decoded: string;
  try {
    decoded = decodeURIComponent(url);
  } catch {
    return false;
  }

  for (const candidate of [url, decoded]) {
    if (
      /[\x00-\x1f\x7f]/.test(candidate) ||
      candidate.includes("\\") ||
      /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(candidate) ||
      candidate.startsWith("//") ||
      !candidate.startsWith("/")
    ) {
      return false;
    }

    const clean = candidate.split(/[?#]/, 1)[0] ?? candidate;
    if (clean.split("/").some((seg) => seg === "." || seg === "..")) {
      return false;
    }
  }

  return true;
}

async function readAvatarResponseBuffer(
  response: Response,
  abortController: AbortController,
  maxBytes: number,
): Promise<ArrayBuffer> {
  const { signal } = abortController;
  const contentLengthHeader = response.headers?.get?.("content-length") ?? null;
  const parsedLength = contentLengthHeader ? Number.parseInt(contentLengthHeader, 10) : 0;
  const total = Number.isFinite(parsedLength) && parsedLength > 0 ? parsedLength : 0;

  if (total > maxBytes) {
    await response.body?.cancel?.().catch(() => undefined);
    abortController.abort();
    throw new Error(
      `Avatar payload (${total} bytes) exceeds maximum allowed size (${maxBytes} bytes)`,
    );
  }

  if (response.body && typeof response.body.getReader === "function") {
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let loaded = 0;

    try {
      while (true) {
        if (signal.aborted) {
          await reader.cancel().catch(() => undefined);
          throw new Error("Avatar fetch aborted");
        }

        const { done, value } = await reader.read();
        if (signal.aborted) {
          await reader.cancel().catch(() => undefined);
          throw new Error("Avatar fetch aborted");
        }
        if (done) {
          break;
        }
        if (value) {
          loaded += value.byteLength;
          if (loaded > maxBytes) {
            await reader.cancel().catch(() => undefined);
            abortController.abort();
            throw new Error(
              `Avatar payload (${loaded} bytes) exceeds maximum allowed size (${maxBytes} bytes)`,
            );
          }
          chunks.push(value);
        }
      }
    } finally {
      reader.releaseLock();
    }

    const merged = new Uint8Array(loaded);
    let offset = 0;
    for (const chunk of chunks) {
      merged.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return merged.buffer;
  }

  const buffer = await response.arrayBuffer();
  if (signal.aborted) {
    throw new Error("Avatar fetch aborted");
  }
  if (buffer.byteLength > maxBytes) {
    abortController.abort();
    throw new Error(
      `Avatar payload (${buffer.byteLength} bytes) exceeds maximum allowed size (${maxBytes} bytes)`,
    );
  }
  return buffer;
}

function getResourceBasePath(url: string): string {
  const cleanPath = url.split(/[?#]/, 1)[0] ?? url;
  const lastSlash = cleanPath.lastIndexOf("/");
  return lastSlash < 0 ? "/" : cleanPath.slice(0, lastSlash + 1);
}

function createAvatarRigFromAsset(avatarAsset: AvatarAssetInput): AvatarRigHandle {
  const contentRoot = avatarAsset.scene;
  const mixer = new THREE.AnimationMixer(contentRoot);
  const clips = avatarAsset.animations ?? [];

  const idleClip =
    clips.find((clip) => /^idle$/i.test(clip.name)) ??
    clips.find((clip) => /idle/i.test(clip.name)) ??
    clips[0] ??
    new THREE.AnimationClip("Idle", 1, []);
  const walkClip =
    clips.find((clip) => /^walk$/i.test(clip.name)) ??
    clips.find((clip) => /walk|move/i.test(clip.name)) ??
    idleClip;
  const runClip =
    clips.find((clip) => /^run$/i.test(clip.name)) ??
    clips.find((clip) => /run|sprint/i.test(clip.name)) ??
    walkClip;

  const idleAction = mixer.clipAction(idleClip);
  const walkAction = mixer.clipAction(walkClip);
  const runAction = mixer.clipAction(runClip);
  idleAction.play();

  return {
    contentRoot,
    mixer,
    idleAction,
    walkAction,
    runAction,
    hasDistinctRunClip: runClip !== walkClip,
  };
}

function createProceduralAvatar(avatarAsset?: AvatarAssetInput | null): AvatarRigHandle {
  if (avatarAsset?.scene) {
    return createAvatarRigFromAsset(avatarAsset);
  }

  const contentRoot = new THREE.Group();
  contentRoot.name = "ProceduralAvatar";

  const bodyMat = new THREE.MeshStandardMaterial({
    color: 0x38bdf8,
    roughness: 0.45,
    metalness: 0.15,
  });
  const limbMat = new THREE.MeshStandardMaterial({
    color: 0x1e293b,
    roughness: 0.55,
    metalness: 0.2,
  });
  const visorMat = new THREE.MeshStandardMaterial({
    color: 0xf59e0b,
    roughness: 0.25,
    metalness: 0.3,
  });

  const bodyGroup = new THREE.Group();
  bodyGroup.name = "AvatarBody";

  const torso = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.54, 0.24), bodyMat);
  torso.name = "AvatarTorso";
  torso.position.set(0, 1.05, 0);

  const head = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.28, 0.28), bodyMat);
  head.name = "AvatarHead";
  head.position.set(0, 1.52, 0);

  const visor = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.08, 0.06), visorMat);
  visor.name = "AvatarVisor";
  visor.position.set(0, 1.54, -0.15);

  const leftArmPivot = new THREE.Group();
  leftArmPivot.name = "LeftArmPivot";
  leftArmPivot.position.set(-0.28, 1.3, 0);
  const leftArm = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.5, 0.11), limbMat);
  leftArm.position.set(0, -0.23, 0);
  leftArmPivot.add(leftArm);

  const rightArmPivot = new THREE.Group();
  rightArmPivot.name = "RightArmPivot";
  rightArmPivot.position.set(0.28, 1.3, 0);
  const rightArm = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.5, 0.11), limbMat);
  rightArm.position.set(0, -0.23, 0);
  rightArmPivot.add(rightArm);

  const leftLegPivot = new THREE.Group();
  leftLegPivot.name = "LeftLegPivot";
  leftLegPivot.position.set(-0.11, 0.78, 0);
  const leftLeg = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.78, 0.14), limbMat);
  leftLeg.position.set(0, -0.39, 0);
  leftLegPivot.add(leftLeg);

  const rightLegPivot = new THREE.Group();
  rightLegPivot.name = "RightLegPivot";
  rightLegPivot.position.set(0.11, 0.78, 0);
  const rightLeg = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.78, 0.14), limbMat);
  rightLeg.position.set(0, -0.39, 0);
  rightLegPivot.add(rightLeg);

  bodyGroup.add(torso, head, visor, leftArmPivot, rightArmPivot, leftLegPivot, rightLegPivot);
  contentRoot.add(bodyGroup);

  const mixer = new THREE.AnimationMixer(contentRoot);

  const idleClip = new THREE.AnimationClip("Idle", 1.6, [
    new THREE.NumberKeyframeTrack("AvatarBody.position[y]", [0, 0.8, 1.6], [0, 0.02, 0]),
    new THREE.NumberKeyframeTrack("AvatarBody.rotation[x]", [0, 1.6], [0, 0]),
    new THREE.NumberKeyframeTrack("LeftLegPivot.rotation[x]", [0, 1.6], [0, 0]),
    new THREE.NumberKeyframeTrack("RightLegPivot.rotation[x]", [0, 1.6], [0, 0]),
    new THREE.NumberKeyframeTrack("LeftArmPivot.rotation[x]", [0, 1.6], [0, 0]),
    new THREE.NumberKeyframeTrack("RightArmPivot.rotation[x]", [0, 1.6], [0, 0]),
  ]);

  const walkSwing = 0.55;
  const walkClip = new THREE.AnimationClip("Walk", 0.8, [
    new THREE.NumberKeyframeTrack(
      "AvatarBody.position[y]",
      [0, 0.2, 0.4, 0.6, 0.8],
      [0, 0.03, 0, 0.03, 0],
    ),
    new THREE.NumberKeyframeTrack("AvatarBody.rotation[x]", [0, 0.8], [0, 0]),
    new THREE.NumberKeyframeTrack(
      "LeftLegPivot.rotation[x]",
      [0, 0.2, 0.4, 0.6, 0.8],
      [0, walkSwing, 0, -walkSwing, 0],
    ),
    new THREE.NumberKeyframeTrack(
      "RightLegPivot.rotation[x]",
      [0, 0.2, 0.4, 0.6, 0.8],
      [0, -walkSwing, 0, walkSwing, 0],
    ),
    new THREE.NumberKeyframeTrack(
      "LeftArmPivot.rotation[x]",
      [0, 0.2, 0.4, 0.6, 0.8],
      [0, -walkSwing * 0.75, 0, walkSwing * 0.75, 0],
    ),
    new THREE.NumberKeyframeTrack(
      "RightArmPivot.rotation[x]",
      [0, 0.2, 0.4, 0.6, 0.8],
      [0, walkSwing * 0.75, 0, -walkSwing * 0.75, 0],
    ),
  ]);

  const runSwing = 0.85;
  const runClip = new THREE.AnimationClip("Run", 0.5, [
    new THREE.NumberKeyframeTrack(
      "AvatarBody.position[y]",
      [0, 0.125, 0.25, 0.375, 0.5],
      [0, 0.045, 0, 0.045, 0],
    ),
    new THREE.NumberKeyframeTrack("AvatarBody.rotation[x]", [0, 0.5], [-0.14, -0.14]),
    new THREE.NumberKeyframeTrack(
      "LeftLegPivot.rotation[x]",
      [0, 0.125, 0.25, 0.375, 0.5],
      [0, runSwing, 0, -runSwing, 0],
    ),
    new THREE.NumberKeyframeTrack(
      "RightLegPivot.rotation[x]",
      [0, 0.125, 0.25, 0.375, 0.5],
      [0, -runSwing, 0, runSwing, 0],
    ),
    new THREE.NumberKeyframeTrack(
      "LeftArmPivot.rotation[x]",
      [0, 0.125, 0.25, 0.375, 0.5],
      [0, -runSwing * 0.85, 0, runSwing * 0.85, 0],
    ),
    new THREE.NumberKeyframeTrack(
      "RightArmPivot.rotation[x]",
      [0, 0.125, 0.25, 0.375, 0.5],
      [0, runSwing * 0.85, 0, -runSwing * 0.85, 0],
    ),
  ]);

  const idleAction = mixer.clipAction(idleClip);
  const walkAction = mixer.clipAction(walkClip);
  const runAction = mixer.clipAction(runClip);
  idleAction.play();

  return {
    contentRoot,
    mixer,
    idleAction,
    walkAction,
    runAction,
    hasDistinctRunClip: true,
  };
}

/**
 * Pure Three.js game-like character controller with Pointer Lock mouse-look,
 * WASD/Shift/Space/V controls, static MeshBVH Capsule Collider physics,
 * 1P/3P animated avatar mode, and 2.5m interaction proximity detection.
 */
export class PlayerController {
  readonly capsuleHeight = CAPSULE_HEIGHT;
  readonly capsuleRadius = CAPSULE_RADIUS;
  readonly eyeHeight = PLAYER_EYE_HEIGHT;

  private readonly scene: THREE.Scene;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly domElement: HTMLElement;
  private readonly walkSpeed: number;
  private readonly sprintSpeed: number;
  private readonly jumpSpeed: number;
  private readonly gravity: number;
  private readonly mouseSensitivity: number;
  private readonly interactDistance: number;
  private readonly thirdPersonDistance: number;
  private readonly minY: number;

  private onPointerLockChangeCallback?: (locked: boolean) => void;
  private onCameraModeChangeCallback?: (mode: CameraMode) => void;
  private onNearbyInteractChangeCallback?: (interactId: string | null) => void;
  private onRespawnCallback?: (detail: PlayerRespawnEventDetail) => void;

  private colliderGeometry: THREE.BufferGeometry | null = null;
  private boundsTree: MeshBVH | null = null;
  private interactPoints: ParsedInteractPoint[] = [];
  private lastNearbyInteractId: string | null = null;
  private worldBoundsXZ: WorldBoundsXZ | null = null;

  private cameraMode: CameraMode;
  private pointerLocked = false;
  private grounded = false;
  private enabled = true;
  private disposed = false;

  private yaw = 0;
  private pitch = 0;
  private readonly feetPosition = new THREE.Vector3(0, 0, 0);
  private readonly velocity = new THREE.Vector3(0, 0, 0);
  private readonly spawnPosition = new THREE.Vector3(0, 0, 0);
  private spawnYaw = 0;

  private readonly pressedKeys = new Set<string>();
  private jumpQueued = false;
  private isMovingHorizontally = false;
  private isSprinting = false;
  private actualHorizontalSpeed = 0;

  private readonly avatarRoot: THREE.Group;
  private avatar: AvatarRigHandle;
  private avatarAnimState: AvatarAnimState = "idle";
  private avatarLoadAbortController: AbortController | null = null;
  private avatarLoadPromise: Promise<void> | null = null;

  // Pre-allocated scratch math objects to eliminate per-frame allocations
  private readonly scratchSegment = new THREE.Line3();
  private readonly scratchBox = new THREE.Box3();
  private readonly scratchTriPoint = new THREE.Vector3();
  private readonly scratchCapPoint = new THREE.Vector3();
  private readonly scratchPushDelta = new THREE.Vector3();
  private readonly scratchTriNormal = new THREE.Vector3();
  private readonly scratchTriPlane = new THREE.Plane();
  private readonly scratchSegCenter = new THREE.Vector3();
  private readonly scratchForward = new THREE.Vector3();
  private readonly scratchRight = new THREE.Vector3();
  private readonly scratchMoveDir = new THREE.Vector3();
  private readonly scratchEyePos = new THREE.Vector3();
  private readonly scratchLookDir = new THREE.Vector3();
  private readonly scratchPivot = new THREE.Vector3();
  private readonly scratchEuler = new THREE.Euler(0, 0, 0, "YXZ");
  private readonly scratchRay = new THREE.Ray();
  private readonly scratchToPoint = new THREE.Vector3();

  private readonly handleCanvasClick = (): void => {
    if (this.disposed || !this.enabled || this.pointerLocked) {
      return;
    }
    this.requestPointerLock();
  };

  private readonly handlePointerLockChange = (): void => {
    if (this.disposed) {
      return;
    }
    const locked =
      typeof document !== "undefined" && document.pointerLockElement === this.domElement;
    if (locked !== this.pointerLocked) {
      this.pointerLocked = locked;
      this.onPointerLockChangeCallback?.(locked);
    }
  };

  private readonly handlePointerLockError = (): void => {
    if (this.disposed) {
      return;
    }
    if (this.pointerLocked) {
      this.pointerLocked = false;
      this.onPointerLockChangeCallback?.(false);
    }
  };

  private readonly handleMouseMove = (event: MouseEvent): void => {
    if (this.disposed || !this.enabled) {
      return;
    }
    const isLocked =
      this.pointerLocked ||
      (typeof document !== "undefined" && document.pointerLockElement === this.domElement);
    if (!isLocked) {
      return;
    }

    const dx = Number.isFinite(event.movementX) ? event.movementX : 0;
    const dy = Number.isFinite(event.movementY) ? event.movementY : 0;
    if (dx === 0 && dy === 0) {
      return;
    }

    this.yaw -= dx * this.mouseSensitivity;
    this.pitch = clamp(
      this.pitch - dy * this.mouseSensitivity,
      -MAX_PLAYER_PITCH_RAD,
      MAX_PLAYER_PITCH_RAD,
    );
    this.syncCameraAndAvatar();
  };

  private readonly handleKeyDown = (event: KeyboardEvent): void => {
    if (this.disposed || !this.enabled || isEditableElement(event.target)) {
      return;
    }

    const token = this.normalizeKeyToken(event);
    if (token) {
      this.pressedKeys.add(token);
      if (token === "jump" && !event.repeat) {
        this.jumpQueued = true;
      }
    }

    if (
      (event.code === "KeyV" || event.key === "v" || event.key === "V") &&
      !event.repeat &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.altKey
    ) {
      this.toggleCameraMode();
    }
  };

  private readonly handleKeyUp = (event: KeyboardEvent): void => {
    if (this.disposed) {
      return;
    }
    const token = this.normalizeKeyToken(event);
    if (token) {
      this.pressedKeys.delete(token);
    }
  };

  private readonly handleWindowBlur = (): void => {
    this.clearInputState();
  };

  constructor(options: PlayerControllerOptions) {
    this.scene = options.scene;
    this.camera = options.camera;
    this.domElement = options.domElement;

    this.walkSpeed = options.walkSpeed ?? DEFAULT_WALK_SPEED;
    this.sprintSpeed = options.sprintSpeed ?? DEFAULT_SPRINT_SPEED;
    this.jumpSpeed = options.jumpSpeed ?? DEFAULT_JUMP_SPEED;
    this.gravity = options.gravity ?? DEFAULT_GRAVITY;
    this.mouseSensitivity = options.mouseSensitivity ?? DEFAULT_MOUSE_SENSITIVITY;
    this.interactDistance = options.interactDistance ?? INTERACT_DISTANCE_M;
    this.thirdPersonDistance = options.thirdPersonDistance ?? THIRD_PERSON_CAMERA_DISTANCE;
    this.minY =
      options.minY !== undefined && Number.isFinite(options.minY)
        ? options.minY
        : DEFAULT_MIN_RESPAWN_Y;

    this.onPointerLockChangeCallback = options.onPointerLockChange;
    this.onCameraModeChangeCallback = options.onCameraModeChange;
    this.onNearbyInteractChangeCallback = options.onNearbyInteractChange;
    this.onRespawnCallback = options.onRespawn;

    this.cameraMode = options.initialMode ?? "first-person";
    this.avatarRoot = new THREE.Group();
    this.avatarRoot.name = "PlayerAvatar";
    this.avatar = createProceduralAvatar(options.avatarAsset);
    this.avatarRoot.add(this.avatar.contentRoot);
    this.avatarRoot.visible = this.cameraMode === "third-person";
    this.scene.add(this.avatarRoot);

    if (!options.avatarAsset?.scene && options.avatarUrl !== null) {
      const targetUrl = options.avatarUrl ?? DEFAULT_AVATAR_URL;
      this.avatarLoadPromise = this.loadDefaultAvatarAsync(targetUrl);
    }

    this.domElement.addEventListener("click", this.handleCanvasClick);
    if (typeof document !== "undefined") {
      document.addEventListener("pointerlockchange", this.handlePointerLockChange);
      document.addEventListener("pointerlockerror", this.handlePointerLockError);
      document.addEventListener("mousemove", this.handleMouseMove);
    }
    if (typeof window !== "undefined") {
      window.addEventListener("keydown", this.handleKeyDown);
      window.addEventListener("keyup", this.handleKeyUp);
      window.addEventListener("blur", this.handleWindowBlur);
    }

    this.syncCameraAndAvatar();
  }

  get isDisposed(): boolean {
    return this.disposed;
  }

  get isGrounded(): boolean {
    return this.grounded;
  }

  get isPointerLocked(): boolean {
    return this.pointerLocked;
  }

  getCameraMode(): CameraMode {
    return this.cameraMode;
  }

  getBoundsTree(): MeshBVH | null {
    return this.boundsTree;
  }

  getColliderGeometry(): THREE.BufferGeometry | null {
    return this.colliderGeometry;
  }

  getAvatarRoot(): THREE.Group {
    return this.avatarRoot;
  }

  getAnimationMixer(): THREE.AnimationMixer {
    return this.avatar.mixer;
  }

  getAvatarActions(): {
    idle: THREE.AnimationAction;
    walk: THREE.AnimationAction;
    run: THREE.AnimationAction;
  } {
    return {
      idle: this.avatar.idleAction,
      walk: this.avatar.walkAction,
      run: this.avatar.runAction,
    };
  }

  getAvatarAnimationState(): AvatarAnimState {
    return this.avatarAnimState;
  }

  whenAvatarLoaded(): Promise<void> {
    return this.avatarLoadPromise ?? Promise.resolve();
  }

  getPosition(target: THREE.Vector3 = new THREE.Vector3()): THREE.Vector3 {
    return target.copy(this.feetPosition);
  }

  getEyePosition(target: THREE.Vector3 = new THREE.Vector3()): THREE.Vector3 {
    return target.set(
      this.feetPosition.x,
      this.feetPosition.y + this.eyeHeight,
      this.feetPosition.z,
    );
  }

  getYaw(): number {
    return this.yaw;
  }

  getPitch(): number {
    return this.pitch;
  }

  getNearbyInteractId(): string | null {
    return this.lastNearbyInteractId;
  }

  requestPointerLock(): void {
    if (this.disposed) {
      return;
    }
    const fn = this.domElement.requestPointerLock as
      | (() => Promise<void> | void)
      | undefined;
    if (typeof fn !== "function") {
      return;
    }
    try {
      const result = fn.call(this.domElement);
      if (result && typeof (result as Promise<void>).catch === "function") {
        (result as Promise<void>).catch(() => {
          // Ignore browser gesture/lock rejections
        });
      }
    } catch {
      // Ignore environments that disallow Pointer Lock
    }
  }

  exitPointerLock(): void {
    if (this.disposed) {
      return;
    }
    if (
      typeof document !== "undefined" &&
      document.pointerLockElement === this.domElement &&
      typeof document.exitPointerLock === "function"
    ) {
      try {
        document.exitPointerLock();
      } catch {
        // Ignore browser exitPointerLock errors
      }
    }
    const stillLocked =
      typeof document !== "undefined" && document.pointerLockElement === this.domElement;
    if (this.pointerLocked && !stillLocked) {
      this.pointerLocked = false;
      this.onPointerLockChangeCallback?.(false);
    }
  }

  setCameraMode(mode: CameraMode): void {
    if (this.disposed || mode === this.cameraMode) {
      return;
    }
    this.cameraMode = mode;
    this.avatarRoot.visible = mode === "third-person";
    if (mode === "third-person") {
      const active = this.getAvatarAction(this.avatarAnimState);
      for (const candidate of [this.avatar.idleAction, this.avatar.walkAction, this.avatar.runAction]) {
        if (candidate !== active) {
          candidate.stop();
        }
      }
      active.enabled = true;
      active.stopFading();
      active.setEffectiveWeight(1);
      active.play();
      this.avatar.mixer.update(0);
    }
    this.syncCameraAndAvatar();
    this.onCameraModeChangeCallback?.(mode);
  }

  toggleCameraMode(): CameraMode {
    const next: CameraMode =
      this.cameraMode === "first-person" ? "third-person" : "first-person";
    this.setCameraMode(next);
    return this.cameraMode;
  }

  clearInputState(): void {
    this.pressedKeys.clear();
    this.jumpQueued = false;
    this.isMovingHorizontally = false;
    this.isSprinting = false;
    this.actualHorizontalSpeed = 0;
  }

  setEnabled(enabled: boolean): void {
    if (this.disposed) {
      return;
    }
    const next = Boolean(enabled);
    if (next === this.enabled) {
      return;
    }
    this.enabled = next;
    if (!next) {
      this.clearInputState();
      this.exitPointerLock();
    }
  }

  restorePose(
    position: THREE.Vector3 | readonly [number, number, number],
    yaw: number,
    pitch: number,
    cameraMode?: CameraMode,
  ): void {
    if (this.disposed) {
      return;
    }
    const target = toVector3(position);
    this.feetPosition.copy(target);
    this.velocity.set(0, 0, 0);
    this.jumpQueued = false;
    this.actualHorizontalSpeed = 0;
    if (Number.isFinite(yaw)) {
      this.yaw = yaw;
    }
    if (Number.isFinite(pitch)) {
      this.pitch = clamp(pitch, -MAX_PLAYER_PITCH_RAD, MAX_PLAYER_PITCH_RAD);
    }
    if (cameraMode) {
      this.setCameraMode(cameraMode);
    }
    this.syncCameraAndAvatar();
    this.updateNearbyInteract();
  }

  setColliders(meshes: readonly THREE.Mesh[]): void {
    if (this.disposed) {
      return;
    }
    this.clearColliders();
    const built = buildStaticColliderBvh(meshes);
    if (built) {
      this.colliderGeometry = built.geometry;
      this.boundsTree = built.boundsTree;
    }
  }

  clearColliders(): void {
    if (this.colliderGeometry) {
      if (typeof this.colliderGeometry.disposeBoundsTree === "function") {
        this.colliderGeometry.disposeBoundsTree();
      }
      this.colliderGeometry.boundsTree = undefined;
      this.colliderGeometry.dispose();
      this.colliderGeometry = null;
    }
    this.boundsTree = null;
  }

  setInteractPoints(points: readonly ParsedInteractPoint[]): void {
    if (this.disposed) {
      return;
    }
    this.interactPoints = [...points];
    this.updateNearbyInteract();
  }

  setWorldBounds(
    box: THREE.Box3 | null | undefined,
    margin: number = DEFAULT_WORLD_BOUNDS_MARGIN,
  ): void {
    if (this.disposed) {
      return;
    }
    if (
      !box ||
      box.isEmpty() ||
      !Number.isFinite(box.min.x) ||
      !Number.isFinite(box.max.x) ||
      !Number.isFinite(box.min.z) ||
      !Number.isFinite(box.max.z)
    ) {
      this.worldBoundsXZ = null;
      return;
    }
    const safeMargin = Number.isFinite(margin) && margin >= 0 ? margin : 0;
    this.worldBoundsXZ = {
      minX: box.min.x - safeMargin,
      maxX: box.max.x + safeMargin,
      minZ: box.min.z - safeMargin,
      maxZ: box.max.z + safeMargin,
    };
  }

  clearWorldBounds(): void {
    this.worldBoundsXZ = null;
  }

  getWorldBounds(): WorldBoundsXZ | null {
    return this.worldBoundsXZ ? { ...this.worldBoundsXZ } : null;
  }

  getSpawnPoint(): { position: THREE.Vector3; yaw: number } {
    return {
      position: this.spawnPosition.clone(),
      yaw: this.spawnYaw,
    };
  }

  spawnAt(position: THREE.Vector3 | readonly [number, number, number], yaw = 0): void {
    if (this.disposed) {
      return;
    }
    this.placeAt(position, yaw);
    this.spawnPosition.copy(this.feetPosition);
    this.spawnYaw = this.yaw;
  }

  teleportTo(position: THREE.Vector3 | readonly [number, number, number], yaw?: number): void {
    if (this.disposed) {
      return;
    }
    this.placeAt(position, yaw);
  }

  update(deltaSec: number): void {
    if (this.disposed) {
      return;
    }
    const clampedDelta = Number.isFinite(deltaSec)
      ? Math.min(Math.max(0, deltaSec), MAX_PLAYER_DELTA_SEC)
      : 0;

    if (clampedDelta > 0) {
      this.stepSimulation(clampedDelta);
    }

    this.checkAndHandleOutOfBounds();
    this.updateAvatarAnimation(clampedDelta);
    this.syncCameraAndAvatar();
    this.updateNearbyInteract();
  }

  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;

    this.exitPointerLock();
    this.clearInputState();

    this.domElement.removeEventListener("click", this.handleCanvasClick);
    if (typeof document !== "undefined") {
      document.removeEventListener("pointerlockchange", this.handlePointerLockChange);
      document.removeEventListener("pointerlockerror", this.handlePointerLockError);
      document.removeEventListener("mousemove", this.handleMouseMove);
    }
    if (typeof window !== "undefined") {
      window.removeEventListener("keydown", this.handleKeyDown);
      window.removeEventListener("keyup", this.handleKeyUp);
      window.removeEventListener("blur", this.handleWindowBlur);
    }

    this.clearColliders();

    if (this.avatarLoadAbortController) {
      this.avatarLoadAbortController.abort();
      this.avatarLoadAbortController = null;
    }

    this.avatar.mixer.stopAllAction();
    this.avatar.mixer.uncacheRoot(this.avatar.contentRoot);
    this.avatar.mixer.uncacheRoot(this.avatarRoot);
    if (this.avatarRoot.parent) {
      this.avatarRoot.parent.remove(this.avatarRoot);
    }
    disposeObject3D(this.avatarRoot);

    this.interactPoints = [];
    this.worldBoundsXZ = null;
    this.lastNearbyInteractId = null;
    this.onPointerLockChangeCallback = undefined;
    this.onCameraModeChangeCallback = undefined;
    this.onNearbyInteractChangeCallback = undefined;
    this.onRespawnCallback = undefined;
  }

  private checkAndHandleOutOfBounds(): void {
    let reason: RespawnReason | null = null;
    if (this.feetPosition.y < this.minY) {
      reason = "below-min-y";
    } else if (
      this.worldBoundsXZ !== null &&
      (this.feetPosition.x < this.worldBoundsXZ.minX ||
        this.feetPosition.x > this.worldBoundsXZ.maxX ||
        this.feetPosition.z < this.worldBoundsXZ.minZ ||
        this.feetPosition.z > this.worldBoundsXZ.maxZ)
    ) {
      reason = "out-of-bounds";
    }

    if (!reason) {
      return;
    }

    this.placeAt(this.spawnPosition, this.spawnYaw);
    this.velocity.set(0, 0, 0);
    this.actualHorizontalSpeed = 0;

    const detail: PlayerRespawnEventDetail = {
      reason,
      position: [this.feetPosition.x, this.feetPosition.y, this.feetPosition.z],
    };

    this.onRespawnCallback?.(detail);
    if (
      typeof window !== "undefined" &&
      typeof window.dispatchEvent === "function" &&
      typeof CustomEvent === "function"
    ) {
      window.dispatchEvent(
        new CustomEvent<PlayerRespawnEventDetail>(PLAYER_RESPAWN_EVENT, { detail }),
      );
    }
  }

  private placeAt(
    position: THREE.Vector3 | readonly [number, number, number],
    yaw?: number,
  ): void {
    const target = toVector3(position);
    const resolvedFeetY = this.resolveFeetHeightAt(target);
    this.feetPosition.set(target.x, resolvedFeetY, target.z);
    this.velocity.set(0, 0, 0);
    this.jumpQueued = false;
    this.actualHorizontalSpeed = 0;

    if (yaw !== undefined && Number.isFinite(yaw)) {
      this.yaw = yaw;
      this.pitch = 0;
    }

    if (this.boundsTree) {
      const hitGround = this.resolveCapsuleCollisions(false);
      this.grounded = hitGround || this.checkGroundBelow(0.08);
    } else {
      this.grounded = false;
    }

    this.syncCameraAndAvatar();
    this.updateNearbyInteract();
  }

  /**
   * Resolves whether an authored spawn/interact coordinate sits at eye height (~1.6m above floor)
   * or directly at floor level, preventing spawning under floors or falling excessively.
   */
  private resolveFeetHeightAt(target: THREE.Vector3): number {
    if (!this.boundsTree) {
      return target.y;
    }

    this.scratchRay.origin.set(target.x, target.y + 0.25, target.z);
    this.scratchRay.direction.set(0, -1, 0);
    const hit = this.boundsTree.raycastFirst(
      this.scratchRay,
      THREE.DoubleSide,
      0.05,
      this.eyeHeight + 0.75,
    );
    if (!hit) {
      return target.y;
    }

    const floorY = this.scratchRay.origin.y - hit.distance;
    const heightAboveFloor = target.y - floorY;
    const isFloorLevel = heightAboveFloor >= -0.25 && heightAboveFloor <= 0.25;
    const isEyeHeightLevel =
      heightAboveFloor >= this.eyeHeight - 0.25 && heightAboveFloor <= this.eyeHeight + 0.2;
    if (isFloorLevel || isEyeHeightLevel) {
      return floorY;
    }
    return target.y;
  }

  private normalizeKeyToken(event: KeyboardEvent): string | null {
    switch (event.code) {
      case "KeyW":
      case "ArrowUp":
        return "forward";
      case "KeyS":
      case "ArrowDown":
        return "backward";
      case "KeyA":
      case "ArrowLeft":
        return "left";
      case "KeyD":
      case "ArrowRight":
        return "right";
      case "ShiftLeft":
      case "ShiftRight":
        return "sprint";
      case "Space":
        return "jump";
      default:
        break;
    }

    switch (event.key) {
      case "w":
      case "W":
        return "forward";
      case "s":
      case "S":
        return "backward";
      case "a":
      case "A":
        return "left";
      case "d":
      case "D":
        return "right";
      case "Shift":
        return "sprint";
      case " ":
        return "jump";
      default:
        return null;
    }
  }

  private stepSimulation(deltaSec: number): void {
    const moveForward =
      (this.pressedKeys.has("forward") ? 1 : 0) - (this.pressedKeys.has("backward") ? 1 : 0);
    const moveRight =
      (this.pressedKeys.has("right") ? 1 : 0) - (this.pressedKeys.has("left") ? 1 : 0);

    this.scratchForward.set(-Math.sin(this.yaw), 0, -Math.cos(this.yaw));
    this.scratchRight.set(Math.cos(this.yaw), 0, -Math.sin(this.yaw));

    this.scratchMoveDir.set(0, 0, 0);
    if (moveForward !== 0) {
      this.scratchMoveDir.addScaledVector(this.scratchForward, moveForward);
    }
    if (moveRight !== 0) {
      this.scratchMoveDir.addScaledVector(this.scratchRight, moveRight);
    }

    this.isMovingHorizontally = this.scratchMoveDir.lengthSq() > EPSILON;
    if (this.isMovingHorizontally) {
      this.scratchMoveDir.normalize();
    }

    this.isSprinting = this.isMovingHorizontally && this.pressedKeys.has("sprint");
    const speed = this.isSprinting ? this.sprintSpeed : this.walkSpeed;

    const totalHorizontalDist = this.isMovingHorizontally ? speed * deltaSec : 0;
    const totalVerticalDist = this.boundsTree ? Math.abs(this.velocity.y) * deltaSec : 0;
    const maxStepDist = Math.max(totalHorizontalDist, totalVerticalDist);
    const minSubstepsForTime = Math.ceil(deltaSec / MAX_SUBSTEP_SEC);
    const minSubstepsForDist = Math.ceil(maxStepDist / (this.capsuleRadius * 0.35));
    const substeps = clamp(
      Math.max(MIN_COLLISION_SUBSTEPS, minSubstepsForTime, minSubstepsForDist),
      MIN_COLLISION_SUBSTEPS,
      MAX_SUBSTEPS,
    );
    const stepDt = deltaSec / substeps;

    const startX = this.feetPosition.x;
    const startZ = this.feetPosition.z;

    for (let step = 0; step < substeps; step += 1) {
      const wasGrounded = this.grounded;
      let jumpedThisStep = false;

      if (this.jumpQueued && this.grounded) {
        this.velocity.y = this.jumpSpeed;
        this.grounded = false;
        jumpedThisStep = true;
      }
      this.jumpQueued = false;

      const preMoveX = this.feetPosition.x;
      const preMoveY = this.feetPosition.y;
      const preMoveZ = this.feetPosition.z;
      const desiredDx = this.isMovingHorizontally ? this.scratchMoveDir.x * speed * stepDt : 0;
      const desiredDz = this.isMovingHorizontally ? this.scratchMoveDir.z * speed * stepDt : 0;
      const desiredDist = Math.hypot(desiredDx, desiredDz);

      if (!this.boundsTree) {
        this.velocity.y = 0;
        if (this.isMovingHorizontally) {
          this.feetPosition.x += desiredDx;
          this.feetPosition.z += desiredDz;
        }
        continue;
      }

      // Phase 1: Horizontal movement, horizontal wall pushout, and walkable slope lift
      let hitGround = false;
      if (this.isMovingHorizontally) {
        this.feetPosition.x += desiredDx;
        this.feetPosition.z += desiredDz;
      }
      if (this.resolveCapsuleCollisions(jumpedThisStep, wasGrounded)) {
        hitGround = true;
      }

      let steppedUp = false;
      if (
        wasGrounded &&
        !jumpedThisStep &&
        this.isMovingHorizontally &&
        desiredDist > EPSILON
      ) {
        const actualDist = Math.hypot(
          this.feetPosition.x - preMoveX,
          this.feetPosition.z - preMoveZ,
        );
        if (actualDist < desiredDist * 0.98) {
          steppedUp = this.tryStepUp(
            preMoveX,
            preMoveY,
            preMoveZ,
            desiredDx,
            desiredDz,
            actualDist,
            this.feetPosition.x,
            this.feetPosition.y,
            this.feetPosition.z,
            this.velocity.y,
            hitGround,
          );
          if (steppedUp) {
            hitGround = true;
            this.velocity.y = 0;
          }
        }
      }

      // Phase 2: Vertical gravity/jump integration and ground/ceiling resolution
      if (!steppedUp) {
        this.velocity.y -= this.gravity * stepDt;
        this.feetPosition.y += this.velocity.y * stepDt;

        if (this.resolveCapsuleCollisions(jumpedThisStep, true)) {
          hitGround = true;
        }

        if (!hitGround && wasGrounded && !jumpedThisStep && this.velocity.y <= 0) {
          if (this.stickToGround(GROUND_STICK_DISTANCE)) {
            hitGround = true;
            this.velocity.y = 0;
          }
        }
      }

      this.grounded = hitGround;
    }

    const movedHorizontal = Math.hypot(
      this.feetPosition.x - startX,
      this.feetPosition.z - startZ,
    );
    this.actualHorizontalSpeed = deltaSec > EPSILON ? movedHorizontal / deltaSec : 0;
  }

  private hasStepUpHeadroom(x: number, y: number, z: number, stepHeight: number): boolean {
    if (!this.boundsTree) {
      return false;
    }
    const r = this.capsuleRadius;
    const h = this.capsuleHeight;
    this.scratchRay.origin.set(x, y + h - r, z);
    this.scratchRay.direction.set(0, 1, 0);
    const hit = this.boundsTree.raycastFirst(
      this.scratchRay,
      THREE.DoubleSide,
      0.02,
      r + stepHeight + 0.05,
    );
    return hit === null;
  }

  private doesCapsuleIntersectBvh(
    x: number,
    y: number,
    z: number,
    requireWalkableTriangle = false,
  ): boolean {
    if (!this.boundsTree) {
      return false;
    }
    const r = this.capsuleRadius;
    const h = this.capsuleHeight;
    this.scratchSegment.start.set(x, y + r, z);
    this.scratchSegment.end.set(x, y + h - r, z);
    this.scratchBox.min.set(x - r - 0.02, y - 0.02, z - r - 0.02);
    this.scratchBox.max.set(x + r + 0.02, y + h + 0.02, z + r + 0.02);

    let hit = false;
    this.boundsTree.shapecast({
      intersectsBounds: (box) => box.intersectsBox(this.scratchBox),
      intersectsTriangle: (tri) => {
        const dist = tri.closestPointToSegment(
          this.scratchSegment,
          this.scratchTriPoint,
          this.scratchCapPoint,
        );
        if (dist >= r - 1e-4) {
          return false;
        }
        if (requireWalkableTriangle) {
          tri.getNormal(this.scratchTriNormal);
          if (Math.abs(this.scratchTriNormal.y) < MIN_WALKABLE_SLOPE_NORMAL_Y) {
            return false;
          }
        }
        hit = true;
        return true;
      },
    });
    return hit;
  }

  private tryStepUp(
    preMoveX: number,
    preMoveY: number,
    preMoveZ: number,
    desiredDx: number,
    desiredDz: number,
    normalActualDist: number,
    normalX: number,
    normalY: number,
    normalZ: number,
    normalVy: number,
    normalHitGround: boolean,
  ): boolean {
    if (!this.boundsTree || !this.hasStepUpHeadroom(preMoveX, preMoveY, preMoveZ, MAX_STEP_UP_HEIGHT)) {
      return false;
    }

    const restoreNormal = (): false => {
      this.feetPosition.set(normalX, normalY, normalZ);
      this.velocity.y = normalVy;
      this.grounded = normalHitGround;
      return false;
    };

    const highY = preMoveY + MAX_STEP_UP_HEIGHT;
    this.feetPosition.set(preMoveX + desiredDx, highY, preMoveZ + desiredDz);
    this.resolveCapsuleCollisions(true, false);

    if (this.feetPosition.y < highY - 0.05) {
      return restoreNormal();
    }

    const candX = this.feetPosition.x;
    const candZ = this.feetPosition.z;
    const candidateDist = Math.hypot(candX - preMoveX, candZ - preMoveZ);
    if (candidateDist <= normalActualDist + 1e-4) {
      return restoreNormal();
    }

    if (this.doesCapsuleIntersectBvh(candX, highY, candZ)) {
      return restoreNormal();
    }

    let low = preMoveY;
    let high = highY;
    if (!this.doesCapsuleIntersectBvh(candX, low, candZ)) {
      return restoreNormal();
    }

    for (let i = 0; i < 8; i += 1) {
      const mid = (low + high) * 0.5;
      if (this.doesCapsuleIntersectBvh(candX, mid, candZ)) {
        low = mid;
      } else {
        high = mid;
      }
    }

    const stepDeltaY = high - preMoveY;
    if (stepDeltaY <= 0.002 || stepDeltaY > MAX_STEP_UP_HEIGHT + 0.01) {
      return restoreNormal();
    }

    // Verify the surface supporting the capsule at the step height is walkable (not a steep wall)
    if (!this.doesCapsuleIntersectBvh(candX, Math.max(preMoveY, high - 0.008), candZ, true)) {
      return restoreNormal();
    }

    this.feetPosition.set(candX, high, candZ);
    this.resolveCapsuleCollisions(false, true);

    if (this.feetPosition.y - preMoveY > MAX_STEP_UP_HEIGHT + 0.02) {
      return restoreNormal();
    }

    return true;
  }

  private resolveCapsuleCollisions(
    ignoreGroundClamp: boolean,
    allowSlopeVerticalLift: boolean = false,
  ): boolean {
    if (!this.boundsTree) {
      return false;
    }

    let hitGround = false;
    const r = this.capsuleRadius;
    const h = this.capsuleHeight;

    for (let iter = 0; iter < COLLIDER_SOLVER_ITERATIONS; iter += 1) {
      this.scratchSegment.start.set(this.feetPosition.x, this.feetPosition.y + r, this.feetPosition.z);
      this.scratchSegment.end.set(
        this.feetPosition.x,
        this.feetPosition.y + h - r,
        this.feetPosition.z,
      );

      this.scratchBox.min.set(
        this.feetPosition.x - r - 0.05,
        this.feetPosition.y - 0.05,
        this.feetPosition.z - r - 0.05,
      );
      this.scratchBox.max.set(
        this.feetPosition.x + r + 0.05,
        this.feetPosition.y + h + 0.05,
        this.feetPosition.z + r + 0.05,
      );

      let pushedAny = false;

      this.boundsTree.shapecast({
        intersectsBounds: (box) => box.intersectsBox(this.scratchBox),
        intersectsTriangle: (tri) => {
          const dist = tri.closestPointToSegment(
            this.scratchSegment,
            this.scratchTriPoint,
            this.scratchCapPoint,
          );
          if (dist >= r - EPSILON) {
            return false;
          }

          let depth = r - dist;
          if (dist > EPSILON) {
            this.scratchPushDelta.subVectors(this.scratchCapPoint, this.scratchTriPoint).divideScalar(dist);
          } else {
            tri.getNormal(this.scratchTriNormal);
            tri.getPlane(this.scratchTriPlane);
            this.scratchSegCenter
              .addVectors(this.scratchSegment.start, this.scratchSegment.end)
              .multiplyScalar(0.5);
            const planeDist = this.scratchTriPlane.distanceToPoint(this.scratchSegCenter);
            this.scratchPushDelta.copy(this.scratchTriNormal);
            if (planeDist < 0) {
              this.scratchPushDelta.negate();
            }
            depth = Math.min(
              r * 2,
              r + Math.abs(this.scratchTriPlane.distanceToPoint(this.scratchSegment.start)),
            );
          }

          // Prevent steep non-walkable walls/overhangs from pushing the capsule vertically
          if (Math.abs(this.scratchPushDelta.y) < MIN_GROUND_NORMAL_Y) {
            const horizLenSq =
              this.scratchPushDelta.x * this.scratchPushDelta.x +
              this.scratchPushDelta.z * this.scratchPushDelta.z;
            if (horizLenSq > EPSILON) {
              const invHoriz = 1 / Math.sqrt(horizLenSq);
              this.scratchPushDelta.x *= invHoriz;
              this.scratchPushDelta.y = 0;
              this.scratchPushDelta.z *= invHoriz;
            }
          }

          let pushX = this.scratchPushDelta.x * depth;
          let pushY = this.scratchPushDelta.y * depth;
          let pushZ = this.scratchPushDelta.z * depth;

          // Lift cleanly along Y on walkable slopes so ramps don't push the player backward
          if (
            allowSlopeVerticalLift &&
            !ignoreGroundClamp &&
            this.scratchPushDelta.y >= MIN_WALKABLE_SLOPE_NORMAL_Y
          ) {
            const verticalLift = depth / this.scratchPushDelta.y;
            if (verticalLift <= MAX_STEP_UP_HEIGHT) {
              pushX = 0;
              pushY = verticalLift;
              pushZ = 0;
            }
          }

          this.feetPosition.x += pushX;
          this.feetPosition.y += pushY;
          this.feetPosition.z += pushZ;

          this.scratchSegment.start.x += pushX;
          this.scratchSegment.start.y += pushY;
          this.scratchSegment.start.z += pushZ;
          this.scratchSegment.end.x += pushX;
          this.scratchSegment.end.y += pushY;
          this.scratchSegment.end.z += pushZ;

          if (this.scratchPushDelta.y >= MIN_GROUND_NORMAL_Y) {
            hitGround = true;
            if (!ignoreGroundClamp && this.velocity.y < 0) {
              this.velocity.y = 0;
            }
          } else if (this.scratchPushDelta.y <= -MIN_GROUND_NORMAL_Y && this.velocity.y > 0) {
            this.velocity.y = 0;
          }

          pushedAny = true;
          return false;
        },
      });

      if (!pushedAny) {
        break;
      }
    }

    return hitGround;
  }

  private checkGroundBelow(maxGap: number): boolean {
    if (!this.boundsTree) {
      return false;
    }
    const probeOffset = 0.25;
    this.scratchRay.origin.set(
      this.feetPosition.x,
      this.feetPosition.y + probeOffset,
      this.feetPosition.z,
    );
    this.scratchRay.direction.set(0, -1, 0);
    const hit = this.boundsTree.raycastFirst(
      this.scratchRay,
      THREE.DoubleSide,
      0.05,
      probeOffset + maxGap,
    );
    if (!hit || !hit.face) {
      return false;
    }
    return Math.abs(hit.face.normal.y) >= MIN_GROUND_NORMAL_Y;
  }

  private stickToGround(maxSnapDistance: number): boolean {
    if (!this.boundsTree) {
      return false;
    }
    const probeOffset = 0.25;
    this.scratchRay.origin.set(
      this.feetPosition.x,
      this.feetPosition.y + probeOffset,
      this.feetPosition.z,
    );
    this.scratchRay.direction.set(0, -1, 0);
    const hit = this.boundsTree.raycastFirst(
      this.scratchRay,
      THREE.DoubleSide,
      0.05,
      probeOffset + maxSnapDistance,
    );
    if (!hit || !hit.face) {
      return false;
    }
    if (Math.abs(hit.face.normal.y) < MIN_GROUND_NORMAL_Y) {
      return false;
    }
    const groundY = this.scratchRay.origin.y - hit.distance;
    const gap = this.feetPosition.y - groundY;
    if (gap >= 0 && gap <= maxSnapDistance) {
      this.feetPosition.y = groundY;
      return true;
    }
    return false;
  }

  private getAvatarAction(state: AvatarAnimState): THREE.AnimationAction {
    switch (state) {
      case "run":
        return this.avatar.runAction;
      case "walk":
        return this.avatar.walkAction;
      default:
        return this.avatar.idleAction;
    }
  }

  private async loadDefaultAvatarAsync(avatarUrl: string): Promise<void> {
    if (this.disposed || typeof fetch !== "function" || !isSafeRelativeAvatarUrl(avatarUrl)) {
      return;
    }

    const abortController = new AbortController();
    this.avatarLoadAbortController = abortController;

    try {
      const response = await fetch(avatarUrl, { signal: abortController.signal });
      if (!response.ok || abortController.signal.aborted || this.disposed) {
        return;
      }

      const buffer = await readAvatarResponseBuffer(
        response,
        abortController,
        DEFAULT_MAX_GLB_BYTES,
      );
      if (abortController.signal.aborted || this.disposed) {
        return;
      }

      validateGlbBuffer(buffer, DEFAULT_MAX_GLB_BYTES);

      const gltfLoader = new GLTFLoader();
      const gltf = await gltfLoader.parseAsync(buffer, getResourceBasePath(avatarUrl));
      if (abortController.signal.aborted || this.disposed) {
        disposeObject3D(gltf.scene);
        return;
      }

      this.replaceAvatarAsset({
        scene: gltf.scene,
        animations: gltf.animations,
      });
    } catch {
      // Keep procedural fallback avatar when GLB fails to load or is aborted
    } finally {
      if (this.avatarLoadAbortController === abortController) {
        this.avatarLoadAbortController = null;
      }
    }
  }

  private replaceAvatarAsset(asset: AvatarAssetInput): void {
    if (this.disposed) {
      disposeObject3D(asset.scene);
      return;
    }

    const previous = this.avatar;
    previous.mixer.stopAllAction();
    previous.mixer.uncacheRoot(previous.contentRoot);
    if (previous.contentRoot.parent) {
      previous.contentRoot.parent.remove(previous.contentRoot);
    }
    disposeObject3D(previous.contentRoot);

    const next = createAvatarRigFromAsset(asset);
    this.avatar = next;
    this.avatarRoot.add(next.contentRoot);

    // Sync active animation state immediately
    next.idleAction.stop();
    const activeAction = this.getAvatarAction(this.avatarAnimState);
    activeAction.reset().setEffectiveWeight(1).play();
    next.mixer.update(0);
  }

  private updateAvatarAnimation(deltaSec: number): void {
    let nextState: AvatarAnimState = "idle";
    if (deltaSec > 0) {
      const canWalk = this.grounded || !this.boundsTree;
      if (canWalk && this.isMovingHorizontally && this.actualHorizontalSpeed > 0.25) {
        const runThreshold = (this.walkSpeed + this.sprintSpeed) * 0.5;
        const isRunningSpeed =
          this.actualHorizontalSpeed >= runThreshold ||
          (this.isSprinting && this.actualHorizontalSpeed > this.walkSpeed * 1.1);
        nextState = isRunningSpeed ? "run" : "walk";
      }
    } else if (!this.isMovingHorizontally) {
      nextState = "idle";
    } else {
      nextState = this.avatarAnimState;
    }

    if (nextState !== this.avatarAnimState) {
      const prevAction = this.getAvatarAction(this.avatarAnimState);
      const nextAction = this.getAvatarAction(nextState);
      this.avatarAnimState = nextState;

      if (nextAction !== prevAction) {
        nextAction.enabled = true;
        nextAction.stopFading();
        nextAction.reset();
        nextAction.setEffectiveWeight(1);
        nextAction.play();
        prevAction.crossFadeTo(nextAction, AVATAR_CROSSFADE_SEC, false);
      }
    }

    const activeAction = this.getAvatarAction(this.avatarAnimState);
    if (this.avatarAnimState === "walk") {
      const ratio = this.actualHorizontalSpeed / Math.max(0.1, this.walkSpeed);
      activeAction.setEffectiveTimeScale(clamp(ratio, 0.7, 1.35));
    } else if (this.avatarAnimState === "run") {
      if (this.avatar.hasDistinctRunClip) {
        const ratio = this.actualHorizontalSpeed / Math.max(0.1, this.sprintSpeed);
        activeAction.setEffectiveTimeScale(clamp(ratio, 0.8, 1.35));
      } else {
        const ratio = (this.actualHorizontalSpeed / Math.max(0.1, this.walkSpeed)) * 0.9;
        activeAction.setEffectiveTimeScale(clamp(ratio, 1.25, 1.8));
      }
    } else {
      activeAction.setEffectiveTimeScale(1);
    }

    if (this.cameraMode === "third-person" && deltaSec > 0) {
      this.avatar.mixer.update(deltaSec);
    }
  }

  private syncCameraAndAvatar(): void {
    this.avatarRoot.position.copy(this.feetPosition);
    this.avatarRoot.rotation.set(0, this.yaw, 0);
    this.avatarRoot.visible = this.cameraMode === "third-person";

    this.scratchEuler.set(this.pitch, this.yaw, 0, "YXZ");
    this.camera.rotation.copy(this.scratchEuler);

    if (this.cameraMode === "first-person") {
      this.camera.position.set(
        this.feetPosition.x,
        this.feetPosition.y + this.eyeHeight,
        this.feetPosition.z,
      );
      return;
    }

    this.scratchPivot.set(
      this.feetPosition.x,
      this.feetPosition.y + THIRD_PERSON_PIVOT_HEIGHT,
      this.feetPosition.z,
    );
    this.scratchLookDir.set(0, 0, -1).applyEuler(this.scratchEuler).normalize();

    let effectiveDist = this.thirdPersonDistance;
    if (this.boundsTree) {
      this.scratchRay.origin.copy(this.scratchPivot);
      this.scratchRay.direction.copy(this.scratchLookDir).negate();
      const hit = this.boundsTree.raycastFirst(
        this.scratchRay,
        THREE.DoubleSide,
        0.05,
        this.thirdPersonDistance + THIRD_PERSON_WALL_OFFSET,
      );
      if (hit) {
        effectiveDist = Math.max(
          THIRD_PERSON_MIN_DISTANCE,
          hit.distance - THIRD_PERSON_WALL_OFFSET,
        );
      }
    }

    this.camera.position
      .copy(this.scratchPivot)
      .addScaledVector(this.scratchLookDir, -effectiveDist);
  }

  private updateNearbyInteract(): void {
    if (this.interactPoints.length === 0) {
      if (this.lastNearbyInteractId !== null) {
        this.lastNearbyInteractId = null;
        this.onNearbyInteractChangeCallback?.(null);
      }
      return;
    }

    this.scratchEyePos.set(
      this.feetPosition.x,
      this.feetPosition.y + this.eyeHeight,
      this.feetPosition.z,
    );
    this.scratchEuler.set(this.pitch, this.yaw, 0, "YXZ");
    this.scratchLookDir.set(0, 0, -1).applyEuler(this.scratchEuler).normalize();

    const maxDistSq = this.interactDistance * this.interactDistance;

    let bestAimedId: string | null = null;
    let bestAimedDot = RETICLE_ALIGN_DOT_THRESHOLD;
    let bestClosestId: string | null = null;
    let bestClosestDistSq = Infinity;

    for (const point of this.interactPoints) {
      this.scratchToPoint.subVectors(point.worldPosition, this.scratchEyePos);
      const distSq = this.scratchToPoint.lengthSq();
      if (distSq > maxDistSq) {
        continue;
      }

      if (distSq < bestClosestDistSq) {
        bestClosestDistSq = distSq;
        bestClosestId = point.id;
      }

      if (distSq > EPSILON) {
        const invDist = 1 / Math.sqrt(distSq);
        const dot =
          (this.scratchToPoint.x * this.scratchLookDir.x +
            this.scratchToPoint.y * this.scratchLookDir.y +
            this.scratchToPoint.z * this.scratchLookDir.z) *
          invDist;
        if (dot >= bestAimedDot) {
          bestAimedDot = dot;
          bestAimedId = point.id;
        }
      }
    }

    const detectedId = bestAimedId ?? bestClosestId;
    if (detectedId !== this.lastNearbyInteractId) {
      this.lastNearbyInteractId = detectedId;
      this.onNearbyInteractChangeCallback?.(detectedId);
    }
  }
}
