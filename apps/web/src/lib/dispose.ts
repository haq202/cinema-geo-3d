import * as THREE from "three";

export const MATERIAL_TEXTURE_SLOTS = [
  "map",
  "normalMap",
  "roughnessMap",
  "metalnessMap",
  "emissiveMap",
  "aoMap",
  "alphaMap",
  "bumpMap",
  "displacementMap",
  "envMap",
  "lightMap",
  "specularMap",
  "gradientMap",
  "matcap",
  "clearcoatMap",
  "clearcoatNormalMap",
  "clearcoatRoughnessMap",
  "sheenColorMap",
  "sheenRoughnessMap",
  "transmissionMap",
  "thicknessMap",
  "specularIntensityMap",
  "specularColorMap",
  "iridescenceMap",
  "iridescenceThicknessMap",
  "anisotropyMap",
] as const;

const disposedResources = new WeakSet<object>();

interface DisposableObject {
  dispose?: () => void;
}

interface TextureLike extends DisposableObject {
  isTexture?: boolean;
}

interface GeometryLike extends DisposableObject {
  isBufferGeometry?: boolean;
}

interface SkeletonLike extends DisposableObject {
  boneTexture?: TextureLike | null;
}

interface UniformLike {
  value?: unknown;
}

interface MaterialLike extends DisposableObject {
  isMaterial?: boolean;
  uniforms?: Record<string, UniformLike | undefined>;
  [key: string]: unknown;
}

interface RenderTargetLike extends DisposableObject {
  isRenderTarget?: boolean;
  texture?: TextureLike | null;
  textures?: Array<TextureLike | null | undefined>;
  depthTexture?: TextureLike | null;
}

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isTextureLike(value: unknown, requireMarker: boolean): value is TextureLike {
  if (!isObjectRecord(value)) {
    return false;
  }
  if (value instanceof THREE.Texture || value.isTexture === true) {
    return true;
  }
  return !requireMarker && typeof value.dispose === "function";
}

function disposeOnce(resource: object, disposeFn?: unknown): void {
  if (disposedResources.has(resource)) {
    return;
  }
  disposedResources.add(resource);
  if (typeof disposeFn === "function") {
    (disposeFn as () => void).call(resource);
  }
}

function disposeGeometry(geometry: THREE.BufferGeometry | GeometryLike | null | undefined): void {
  if (!isObjectRecord(geometry)) {
    return;
  }
  disposeOnce(geometry, geometry.dispose);
}

/**
 * Disposes a Three.js Texture idempotently.
 */
export function disposeTexture(texture: THREE.Texture | TextureLike | null | undefined): void {
  if (!isObjectRecord(texture)) {
    return;
  }
  disposeOnce(texture, texture.dispose);
}

/**
 * Disposes a Three.js Material (or array of Materials) and all attached textures idempotently.
 */
export function disposeMaterial(
  material: THREE.Material | THREE.Material[] | MaterialLike | MaterialLike[] | null | undefined,
): void {
  if (!material) {
    return;
  }
  if (Array.isArray(material)) {
    for (const item of material) {
      disposeMaterial(item);
    }
    return;
  }
  if (!isObjectRecord(material) || disposedResources.has(material)) {
    return;
  }

  // Mark early to stay safe even with circular references on custom material properties.
  disposedResources.add(material);

  const record = material as MaterialLike;

  for (const slot of MATERIAL_TEXTURE_SLOTS) {
    const candidate = record[slot];
    if (isTextureLike(candidate, false)) {
      disposeTexture(candidate);
    }
  }

  for (const key of Object.keys(record)) {
    const value = record[key];
    if (isTextureLike(value, true)) {
      disposeTexture(value);
    }
  }

  if (isObjectRecord(record.uniforms)) {
    for (const uniform of Object.values(record.uniforms)) {
      if (!isObjectRecord(uniform)) {
        continue;
      }
      const uniformValue = uniform.value;
      if (isTextureLike(uniformValue, true)) {
        disposeTexture(uniformValue);
      } else if (Array.isArray(uniformValue)) {
        for (const item of uniformValue) {
          if (isTextureLike(item, true)) {
            disposeTexture(item);
          }
        }
      }
    }
  }

  if (typeof record.dispose === "function") {
    record.dispose();
  }
}

/**
 * Disposes a WebGLRenderTarget / RenderTarget and its color and depth textures idempotently.
 */
export function disposeRenderTarget(
  target: THREE.RenderTarget | RenderTargetLike | null | undefined,
): void {
  if (!isObjectRecord(target) || disposedResources.has(target)) {
    return;
  }
  disposedResources.add(target);

  const record = target as RenderTargetLike;
  if (isTextureLike(record.depthTexture, false)) {
    disposeTexture(record.depthTexture);
  }
  if (Array.isArray(record.textures)) {
    for (const tex of record.textures) {
      if (isTextureLike(tex, false)) {
        disposeTexture(tex);
      }
    }
  }
  if (isTextureLike(record.texture, false)) {
    disposeTexture(record.texture);
  }

  if (typeof record.dispose === "function") {
    record.dispose();
  }
}

/**
 * Recursively traverses an Object3D subtree, disposes all geometries, materials,
 * textures, and skeletons idempotently, and detaches all children.
 */
export function disposeObject3D(root: THREE.Object3D | null | undefined): void {
  if (!root) {
    return;
  }

  const visited = new Set<THREE.Object3D>();
  const nodes: THREE.Object3D[] = [];
  const stack: THREE.Object3D[] = [root];

  while (stack.length > 0) {
    const current = stack.pop();
    if (!current || visited.has(current)) {
      continue;
    }
    visited.add(current);
    nodes.push(current);

    if (Array.isArray(current.children)) {
      for (const child of current.children) {
        if (child && !visited.has(child)) {
          stack.push(child);
        }
      }
    }
  }

  for (let i = nodes.length - 1; i >= 0; i -= 1) {
    const node = nodes[i];
    if (!node) {
      continue;
    }

    const renderable = node as THREE.Object3D & {
      geometry?: THREE.BufferGeometry | GeometryLike | null;
      material?: THREE.Material | THREE.Material[] | null;
      skeleton?: SkeletonLike | null;
      dispose?: () => void;
    };

    if (renderable.geometry) {
      disposeGeometry(renderable.geometry);
    }
    if (renderable.material) {
      disposeMaterial(renderable.material);
    }
    if (isObjectRecord(renderable.skeleton)) {
      if (typeof renderable.skeleton.dispose === "function") {
        disposeOnce(renderable.skeleton, renderable.skeleton.dispose);
      }
      if (isTextureLike(renderable.skeleton.boneTexture, false)) {
        disposeTexture(renderable.skeleton.boneTexture);
      }
    }
    if (typeof renderable.dispose === "function") {
      disposeOnce(renderable, renderable.dispose);
    }

    if (typeof node.clear === "function") {
      node.clear();
    } else if (Array.isArray(node.children)) {
      for (const child of node.children) {
        if (child) {
          child.parent = null;
        }
      }
      node.children.length = 0;
    }
  }
}

/**
 * Disposes a Three.js Scene: clears background/environment/overrideMaterial resources
 * and recursively disposes and detaches all child Object3Ds.
 */
export function disposeScene(scene: THREE.Scene | null | undefined): void {
  if (!scene) {
    return;
  }

  if (isTextureLike(scene.background, true)) {
    disposeTexture(scene.background);
  }
  scene.background = null;

  if (isTextureLike(scene.environment, true)) {
    disposeTexture(scene.environment);
  }
  scene.environment = null;

  if (scene.overrideMaterial) {
    disposeMaterial(scene.overrideMaterial);
    scene.overrideMaterial = null;
  }

  disposeObject3D(scene);
}
