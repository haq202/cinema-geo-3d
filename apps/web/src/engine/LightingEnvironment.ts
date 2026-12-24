import * as THREE from "three";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import { disposeRenderTarget, disposeTexture } from "@/lib/dispose";
import type { SceneConfig } from "@/lib/types";
import { COLLIDER_NODE_PREFIX } from "./SceneNodeParser";

export const DEFAULT_AMBIENT_INTENSITY = 0.16;
export const DEFAULT_EXPOSURE = 0.82;
export const DEFAULT_KEY_LIGHT_INTENSITY = 1.45;
export const DEFAULT_HEMISPHERE_INTENSITY = 0.55;
export const DEFAULT_SHADOW_MAP_SIZE = 2048;
export const DEFAULT_SHADOW_BIAS = -0.0004;
export const DEFAULT_SHADOW_NORMAL_BIAS = 0.03;
export const DEFAULT_SKY_COLOR = 0x9ec5e6;
export const DEFAULT_HEMI_SKY_COLOR = 0xcfe4f7;
export const DEFAULT_HEMI_GROUND_COLOR = 0x6b5d4d;
export const DEFAULT_FOG_COLOR = 0x9ec5e6;
export const DEFAULT_FOG_DENSITY = 0.0026;
export const MIN_MATERIAL_ROUGHNESS = 0.28;
export const MAX_MATERIAL_METALNESS = 0.85;
export const MAX_ENV_MAP_INTENSITY = 0.35;

export interface LightingEnvironmentOptions {
  scene: THREE.Scene;
  renderer: THREE.WebGLRenderer;
  ambientIntensity?: number;
  exposure?: number;
  keyLightIntensity?: number;
  hemisphereIntensity?: number;
  keyLightPosition?: readonly [number, number, number];
  castShadows?: boolean;
  shadowMapSize?: number;
  skyColor?: THREE.ColorRepresentation;
  fogColor?: THREE.ColorRepresentation;
  fogDensity?: number;
  pmremGenerator?: THREE.PMREMGenerator;
  roomEnvironment?: RoomEnvironment;
}

function sanitizeNonNegative(value: number, fallback: number): number {
  if (!Number.isFinite(value) || value < 0) {
    return fallback;
  }
  return value;
}

function clampFinite(value: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(value)) {
    return fallback;
  }
  return Math.min(max, Math.max(min, value));
}

function isMeshObject(obj: THREE.Object3D): obj is THREE.Mesh {
  return (obj as THREE.Mesh).isMesh === true;
}

function isStandardOrPhysicalMaterial(
  mat: THREE.Material | null | undefined,
): mat is THREE.MeshStandardMaterial {
  if (!mat) {
    return false;
  }
  const candidate = mat as THREE.MeshStandardMaterial & { isMeshPhysicalMaterial?: boolean };
  return (
    candidate.isMeshStandardMaterial === true ||
    candidate.isMeshPhysicalMaterial === true ||
    mat instanceof THREE.MeshStandardMaterial
  );
}

/**
 * Configures castShadow/receiveShadow and clamps extreme PBR material values
 * on visible renderable meshes (skipping hidden COLLIDER_* nodes) so walls,
 * floors, furniture, and foliage maintain crisp visual separation.
 */
export function normalizeSceneMaterialsAndShadows(root: THREE.Object3D): void {
  const visit = (
    node: THREE.Object3D,
    parentVisible: boolean,
    inColliderSubtree: boolean,
  ): void => {
    const name = typeof node.name === "string" ? node.name : "";
    const isCollider = inColliderSubtree || name.startsWith(COLLIDER_NODE_PREFIX);
    const effectivelyVisible = parentVisible && node.visible && !isCollider;

    if (isMeshObject(node)) {
      if (!effectivelyVisible) {
        node.castShadow = false;
        node.receiveShadow = false;
      } else {
        const materials = Array.isArray(node.material) ? node.material : [node.material];
        let hasTranslucentOnly = materials.length > 0;

        for (const mat of materials) {
          if (!mat) {
            continue;
          }
          const isTranslucent = mat.transparent === true && mat.opacity < 0.75;
          if (!isTranslucent) {
            hasTranslucentOnly = false;
          }

          if (isStandardOrPhysicalMaterial(mat)) {
            mat.roughness = Math.max(
              MIN_MATERIAL_ROUGHNESS,
              Number.isFinite(mat.roughness) ? mat.roughness : 0.5,
            );
            mat.metalness = clampFinite(
              mat.metalness,
              0,
              MAX_MATERIAL_METALNESS,
              0,
            );
            const currentEnv = Number.isFinite(mat.envMapIntensity) ? mat.envMapIntensity : 1.0;
            mat.envMapIntensity = clampFinite(
              currentEnv,
              0,
              MAX_ENV_MAP_INTENSITY,
              MAX_ENV_MAP_INTENSITY,
            );
          }
        }

        node.castShadow = !hasTranslucentOnly;
        node.receiveShadow = true;
      }
    }

    for (const child of node.children) {
      if (child) {
        visit(child, effectivelyVisible, isCollider);
      }
    }
  };

  visit(root, true, false);
}

function removeAndDisposeLight(light: THREE.Light | null): void {
  if (!light) {
    return;
  }
  const targetObj = (light as THREE.DirectionalLight).target;
  if (targetObj && targetObj.parent) {
    targetObj.parent.remove(targetObj);
  }
  if (light.parent) {
    light.parent.remove(light);
  }
  const shadowLight = light as THREE.Light & {
    shadow?: { map?: THREE.WebGLRenderTarget | null } | null;
  };
  if (shadowLight.shadow?.map) {
    disposeRenderTarget(shadowLight.shadow.map);
    shadowLight.shadow.map = null;
  }
  if (typeof light.dispose === "function") {
    light.dispose();
  }
}

/**
 * Pure Three.js daytime studio/campus lighting, sky/fog, and PMREM environment rig
 * with strict VRAM disposal.
 */
export class LightingEnvironment {
  readonly scene: THREE.Scene;
  readonly renderer: THREE.WebGLRenderer;
  readonly keyLight: THREE.DirectionalLight;
  readonly hemisphereLight: THREE.HemisphereLight;
  readonly ambientLight: THREE.AmbientLight;

  private readonly keyLightDirection: THREE.Vector3;
  private readonly skyBackgroundColor: THREE.Color;
  private readonly atmosphericFog: THREE.FogExp2;
  private readonly scratchCenter = new THREE.Vector3();
  private readonly scratchSize = new THREE.Vector3();

  private pmremGenerator: THREE.PMREMGenerator | null;
  private roomEnvironment: RoomEnvironment | null;
  private envRenderTarget: THREE.WebGLRenderTarget | null = null;
  private environmentTexture: THREE.Texture | null = null;
  private disposed = false;

  constructor(options: LightingEnvironmentOptions) {
    if (!options?.scene) {
      throw new Error("LightingEnvironment requires a THREE.Scene");
    }
    if (!options?.renderer) {
      throw new Error("LightingEnvironment requires a THREE.WebGLRenderer");
    }

    this.scene = options.scene;
    this.renderer = options.renderer;

    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    if (this.renderer.shadowMap) {
      this.renderer.shadowMap.enabled = options.castShadows ?? true;
      this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    }

    this.pmremGenerator = options.pmremGenerator ?? new THREE.PMREMGenerator(this.renderer);
    this.pmremGenerator.compileEquirectangularShader?.();

    this.roomEnvironment = options.roomEnvironment ?? new RoomEnvironment();
    this.envRenderTarget = this.pmremGenerator.fromScene(this.roomEnvironment, 0.04);
    this.environmentTexture = this.envRenderTarget?.texture ?? null;
    this.scene.environment = this.environmentTexture;
    this.scene.environmentIntensity = MAX_ENV_MAP_INTENSITY;

    this.skyBackgroundColor = new THREE.Color(options.skyColor ?? DEFAULT_SKY_COLOR);
    this.scene.background = this.skyBackgroundColor;

    const rawFogDensity = sanitizeNonNegative(
      options.fogDensity ?? DEFAULT_FOG_DENSITY,
      DEFAULT_FOG_DENSITY,
    );
    const fogColor = new THREE.Color(options.fogColor ?? DEFAULT_FOG_COLOR);
    if (fogColor.getHex() === 0xffffff) {
      fogColor.setHex(DEFAULT_FOG_COLOR);
    }
    this.atmosphericFog = new THREE.FogExp2(fogColor.getHex(), rawFogDensity);
    this.scene.fog = this.atmosphericFog;

    const keyIntensity = clampFinite(
      sanitizeNonNegative(
        options.keyLightIntensity ?? DEFAULT_KEY_LIGHT_INTENSITY,
        DEFAULT_KEY_LIGHT_INTENSITY,
      ),
      0,
      1.6,
      DEFAULT_KEY_LIGHT_INTENSITY,
    );
    const hemiIntensity = clampFinite(
      sanitizeNonNegative(
        options.hemisphereIntensity ?? DEFAULT_HEMISPHERE_INTENSITY,
        DEFAULT_HEMISPHERE_INTENSITY,
      ),
      0,
      0.65,
      DEFAULT_HEMISPHERE_INTENSITY,
    );
    const ambientIntensity = clampFinite(
      sanitizeNonNegative(
        options.ambientIntensity ?? DEFAULT_AMBIENT_INTENSITY,
        DEFAULT_AMBIENT_INTENSITY,
      ),
      0,
      0.2,
      DEFAULT_AMBIENT_INTENSITY,
    );

    this.keyLight = new THREE.DirectionalLight(0xfff7e8, keyIntensity);
    const [kx, ky, kz] = options.keyLightPosition ?? [45, 75, 55];
    this.keyLight.position.set(kx, ky, kz);
    this.keyLightDirection = new THREE.Vector3(kx, ky, kz);
    if (this.keyLightDirection.lengthSq() === 0) {
      this.keyLightDirection.set(45, 75, 55);
    }
    this.keyLightDirection.normalize();

    const castShadows = options.castShadows ?? true;
    this.keyLight.castShadow = castShadows;
    if (castShadows && this.keyLight.shadow) {
      const shadowSize = Math.max(256, Math.floor(options.shadowMapSize ?? DEFAULT_SHADOW_MAP_SIZE));
      this.keyLight.shadow.mapSize.set(shadowSize, shadowSize);
      this.keyLight.shadow.bias = DEFAULT_SHADOW_BIAS;
      this.keyLight.shadow.normalBias = DEFAULT_SHADOW_NORMAL_BIAS;
      const shadowCam = this.keyLight.shadow.camera;
      if (shadowCam) {
        shadowCam.left = -45;
        shadowCam.right = 45;
        shadowCam.top = 45;
        shadowCam.bottom = -45;
        shadowCam.near = 0.5;
        shadowCam.far = 250;
        shadowCam.updateProjectionMatrix();
      }
    }

    this.hemisphereLight = new THREE.HemisphereLight(
      DEFAULT_HEMI_SKY_COLOR,
      DEFAULT_HEMI_GROUND_COLOR,
      hemiIntensity,
    );
    this.ambientLight = new THREE.AmbientLight(0xffffff, ambientIntensity);

    this.scene.add(
      this.keyLight,
      this.keyLight.target,
      this.hemisphereLight,
      this.ambientLight,
    );

    const initialExposure = sanitizeNonNegative(
      options.exposure ?? DEFAULT_EXPOSURE,
      DEFAULT_EXPOSURE,
    );
    this.setExposure(initialExposure, this.renderer);
  }

  get isDisposed(): boolean {
    return this.disposed;
  }

  getEnvironmentTexture(): THREE.Texture | null {
    return this.environmentTexture;
  }

  fitToSceneBox(box: THREE.Box3 | null | undefined): void {
    if (this.disposed || !box || box.isEmpty()) {
      return;
    }

    box.getCenter(this.scratchCenter);
    box.getSize(this.scratchSize);

    const maxHoriz = Math.max(this.scratchSize.x, this.scratchSize.z, 10);
    const maxDim = Math.max(maxHoriz, this.scratchSize.y, 10);
    const halfExtent = clampFinite(maxHoriz * 0.62, 15, 220, 45);
    const lightDist = Math.max(45, maxDim * 1.15);

    this.keyLight.target.position.copy(this.scratchCenter);
    this.keyLight.target.updateMatrixWorld();
    this.keyLight.position
      .copy(this.scratchCenter)
      .addScaledVector(this.keyLightDirection, lightDist);

    if (this.keyLight.shadow?.camera) {
      const shadowCam = this.keyLight.shadow.camera;
      shadowCam.left = -halfExtent;
      shadowCam.right = halfExtent;
      shadowCam.top = halfExtent;
      shadowCam.bottom = -halfExtent;
      shadowCam.near = 0.5;
      shadowCam.far = Math.max(180, lightDist + maxDim * 1.5);
      shadowCam.updateProjectionMatrix();
      this.keyLight.shadow.needsUpdate = true;
    }

    if (this.scene.fog instanceof THREE.Fog) {
      this.scene.fog.near = Math.max(35, maxDim * 0.4);
      this.scene.fog.far = Math.max(240, maxDim * 2.4);
    }
  }

  setAmbientIntensity(intensity: number): void {
    if (this.disposed) {
      return;
    }
    if (!Number.isFinite(intensity) || intensity < 0) {
      return;
    }
    this.ambientLight.intensity = intensity;
  }

  setExposure(exposure: number, renderer: THREE.WebGLRenderer = this.renderer): void {
    if (this.disposed) {
      return;
    }
    if (!Number.isFinite(exposure) || exposure < 0) {
      return;
    }
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = exposure;
  }

  applySceneConfig(
    config: SceneConfig | null | undefined,
    renderer: THREE.WebGLRenderer = this.renderer,
  ): void {
    if (this.disposed || !config) {
      return;
    }
    if (typeof config.ambient_intensity === "number") {
      this.setAmbientIntensity(config.ambient_intensity);
    }
    if (typeof config.exposure === "number") {
      this.setExposure(config.exposure, renderer);
    }
  }

  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;

    if (this.environmentTexture && this.scene.environment === this.environmentTexture) {
      this.scene.environment = null;
    }
    if (this.scene.background === this.skyBackgroundColor) {
      this.scene.background = null;
    }
    if (this.scene.fog === this.atmosphericFog) {
      this.scene.fog = null;
    }

    disposeRenderTarget(this.envRenderTarget);
    disposeTexture(this.environmentTexture);
    this.envRenderTarget = null;
    this.environmentTexture = null;

    if (this.pmremGenerator) {
      this.pmremGenerator.dispose();
      this.pmremGenerator = null;
    }

    if (this.roomEnvironment) {
      this.roomEnvironment.dispose();
      this.roomEnvironment = null;
    }

    removeAndDisposeLight(this.keyLight);
    removeAndDisposeLight(this.hemisphereLight);
    removeAndDisposeLight(this.ambientLight);
  }
}
