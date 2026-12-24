import * as THREE from "three";

export const SPAWN_POINT_NODE_NAME = "SPAWN_POINT";
export const COLLIDER_NODE_PREFIX = "COLLIDER_";
export const INTERACT_NODE_PREFIX = "INTERACT_";
export const NOCOL_NODE_PREFIX = "NOCOL_";
export const DEFAULT_SPAWN_HEIGHT_M = 1.75;

const AVATAR_NODE_NAMES = new Set(["PlayerAvatar", "ProceduralAvatar"]);

export interface ParsedSpawnPoint {
  found: boolean;
  nodeName: string | null;
  position: THREE.Vector3;
  quaternion: THREE.Quaternion;
  yaw: number;
  object: THREE.Object3D | null;
}

export interface ParsedInteractPoint {
  id: string;
  nodeName: string;
  label: string;
  position: [number, number, number];
  worldPosition: THREE.Vector3;
  object: THREE.Object3D;
}

export interface ParsedSceneNodes {
  spawnPoint: ParsedSpawnPoint;
  colliderMeshes: THREE.Mesh[];
  hasExplicitColliders: boolean;
  interactPoints: ParsedInteractPoint[];
}

function isMeshObject(obj: THREE.Object3D): obj is THREE.Mesh {
  return (
    (obj as THREE.Mesh).isMesh === true ||
    (obj as THREE.InstancedMesh).isInstancedMesh === true
  );
}

function isNocolNodeName(name: string): boolean {
  return (
    name.length >= NOCOL_NODE_PREFIX.length &&
    name.slice(0, NOCOL_NODE_PREFIX.length).toUpperCase() === NOCOL_NODE_PREFIX
  );
}

function isAvatarNodeName(name: string): boolean {
  return AVATAR_NODE_NAMES.has(name);
}

function createFallbackSpawnPoint(): ParsedSpawnPoint {
  return {
    found: false,
    nodeName: null,
    position: new THREE.Vector3(0, DEFAULT_SPAWN_HEIGHT_M, 0),
    quaternion: new THREE.Quaternion(),
    yaw: 0,
    object: null,
  };
}

function extractSpawnPoint(node: THREE.Object3D): ParsedSpawnPoint {
  const position = new THREE.Vector3();
  const quaternion = new THREE.Quaternion();
  node.getWorldPosition(position);
  node.getWorldQuaternion(quaternion);

  if (
    !Number.isFinite(position.x) ||
    !Number.isFinite(position.y) ||
    !Number.isFinite(position.z)
  ) {
    position.set(0, DEFAULT_SPAWN_HEIGHT_M, 0);
  }

  if (
    !Number.isFinite(quaternion.x) ||
    !Number.isFinite(quaternion.y) ||
    !Number.isFinite(quaternion.z) ||
    !Number.isFinite(quaternion.w) ||
    quaternion.lengthSq() === 0
  ) {
    quaternion.identity();
  } else {
    quaternion.normalize();
  }

  const euler = new THREE.Euler(0, 0, 0, "YXZ").setFromQuaternion(quaternion, "YXZ");
  const yaw = Number.isFinite(euler.y) ? euler.y : 0;

  return {
    found: true,
    nodeName: node.name,
    position,
    quaternion,
    yaw,
    object: node,
  };
}

/**
 * Formats an `INTERACT_*` node name into a human-readable label.
 */
export function formatInteractLabel(nodeName: string): string {
  const stripped = nodeName.startsWith(INTERACT_NODE_PREFIX)
    ? nodeName.slice(INTERACT_NODE_PREFIX.length)
    : nodeName;

  const spaced = stripped
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[_-]+/g, " ")
    .trim();

  if (!spaced) {
    return "Interaction Point";
  }

  return spaced
    .split(/\s+/)
    .map((word) => (word.length > 0 ? `${word[0]!.toUpperCase()}${word.slice(1)}` : ""))
    .join(" ");
}

/**
 * Parses `SPAWN_POINT`, `COLLIDER_*`, and `INTERACT_*` conventions from a loaded Three.js scene.
 * Merges both explicit `COLLIDER_*` meshes and visible solid meshes into `colliderMeshes`
 * while excluding `NOCOL_*`, `INTERACT_*`, `SPAWN_POINT`, avatar, and hidden nodes.
 */
export function parseSceneNodes(root: THREE.Object3D): ParsedSceneNodes {
  root.updateWorldMatrix(true, true);

  let spawnNode: THREE.Object3D | null = null;
  const explicitColliderSet = new Set<THREE.Mesh>();
  const explicitColliders: THREE.Mesh[] = [];
  const mergedColliderSet = new Set<THREE.Mesh>();
  const mergedColliders: THREE.Mesh[] = [];
  const interactPoints: ParsedInteractPoint[] = [];
  const interactIdCounts = new Map<string, number>();

  const visit = (
    node: THREE.Object3D,
    parentVisible: boolean,
    inColliderSubtree: boolean,
    inExcludedColliderSubtree: boolean,
    parentInteractName: string | null,
  ): void => {
    const name = typeof node.name === "string" ? node.name : "";
    const isExplicitColliderNode = inColliderSubtree || name.startsWith(COLLIDER_NODE_PREFIX);

    if (isExplicitColliderNode) {
      node.visible = false;
    }

    const effectivelyVisible = parentVisible && node.visible;
    const isExcludedColliderSubtree =
      inExcludedColliderSubtree ||
      isNocolNodeName(name) ||
      name.startsWith(INTERACT_NODE_PREFIX) ||
      name === SPAWN_POINT_NODE_NAME ||
      isAvatarNodeName(name);

    if (!spawnNode && name === SPAWN_POINT_NODE_NAME) {
      spawnNode = node;
    }

    if (isMeshObject(node) && !isExcludedColliderSubtree) {
      if (isExplicitColliderNode) {
        if (!explicitColliderSet.has(node)) {
          explicitColliderSet.add(node);
          explicitColliders.push(node);
        }
        if (!mergedColliderSet.has(node)) {
          mergedColliderSet.add(node);
          mergedColliders.push(node);
        }
      } else if (effectivelyVisible) {
        if (!mergedColliderSet.has(node)) {
          mergedColliderSet.add(node);
          mergedColliders.push(node);
        }
      }
    }

    let nextInteractParent = parentInteractName;
    if (name.startsWith(INTERACT_NODE_PREFIX)) {
      const isPrimitiveChild =
        parentInteractName !== null &&
        isMeshObject(node) &&
        name.startsWith(`${parentInteractName}_`);

      if (!isPrimitiveChild) {
        const seenCount = interactIdCounts.get(name) ?? 0;
        interactIdCounts.set(name, seenCount + 1);
        const id = seenCount === 0 ? name : `${name}_${seenCount + 1}`;

        const worldPosition = new THREE.Vector3();
        node.getWorldPosition(worldPosition);
        if (
          !Number.isFinite(worldPosition.x) ||
          !Number.isFinite(worldPosition.y) ||
          !Number.isFinite(worldPosition.z)
        ) {
          worldPosition.set(0, 0, 0);
        }

        interactPoints.push({
          id,
          nodeName: name,
          label: formatInteractLabel(name),
          position: [worldPosition.x, worldPosition.y, worldPosition.z],
          worldPosition,
          object: node,
        });

        nextInteractParent = name;
      }
    }

    for (const child of node.children) {
      if (child) {
        visit(
          child,
          effectivelyVisible,
          isExplicitColliderNode,
          isExcludedColliderSubtree,
          nextInteractParent,
        );
      }
    }
  };

  visit(root, true, false, false, null);

  const hasExplicitColliders = explicitColliders.length > 0;

  return {
    spawnPoint: spawnNode ? extractSpawnPoint(spawnNode) : createFallbackSpawnPoint(),
    colliderMeshes: mergedColliders,
    hasExplicitColliders,
    interactPoints,
  };
}
