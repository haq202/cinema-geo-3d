import * as THREE from "three";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import { disposeRenderTarget, disposeTexture } from "@/lib/dispose";
import type { SceneConfig } from "@/lib/types";

export const DEFAULT_AMBIENT_INTENSITY = 0.5;
export const DEFAULT_EXPOSURE = 1.0;
export const DEFAULT_KEY_LIGHT_INTENSITY = 2.0;
export const DEFAULT_HEMISPHERE_INTENSITY = 0.6;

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
  pmremGenerator?: THREE.PMREMGenerator;
  roomEnvironment?: RoomEnvironment;
}

function sanitizeNonNegative(value: number, fallback: number): number {
  if (!Number.isFinite(value) || value < 0) {
    return fallback;
  }
  return value;
}

function removeAndDisposeLight(light: THREE.Light | null): void {
  if (!light) {
    return;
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
 * Pure Three.js studio lighting & PMREM environment rig with strict VRAM disposal.
 */
export class LightingEnvironment {
  readonly scene: THREE.Scene;
  readonly renderer: THREE.WebGLRenderer;
  readonly keyLight: THREE.DirectionalLight;
  readonly hemisphereLight: THREE.HemisphereLight;
  readonly ambientLight: THREE.AmbientLight;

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

    this.pmremGenerator = options.pmremGenerator ?? new THREE.PMREMGenerator(this.renderer);
    this.pmremGenerator.compileEquirectangularShader?.();

    this.roomEnvironment = options.roomEnvironment ?? new RoomEnvironment();
    this.envRenderTarget = this.pmremGenerator.fromScene(this.roomEnvironment, 0.04);
    this.environmentTexture = this.envRenderTarget?.texture ?? null;
    this.scene.environment = this.environmentTexture;

    const keyIntensity = sanitizeNonNegative(
      options.keyLightIntensity ?? DEFAULT_KEY_LIGHT_INTENSITY,
      DEFAULT_KEY_LIGHT_INTENSITY,
    );
    const hemiIntensity = sanitizeNonNegative(
      options.hemisphereIntensity ?? DEFAULT_HEMISPHERE_INTENSITY,
      DEFAULT_HEMISPHERE_INTENSITY,
    );
    const ambientIntensity = sanitizeNonNegative(
      options.ambientIntensity ?? DEFAULT_AMBIENT_INTENSITY,
      DEFAULT_AMBIENT_INTENSITY,
    );

    this.keyLight = new THREE.DirectionalLight(0xffffff, keyIntensity);
    const [kx, ky, kz] = options.keyLightPosition ?? [8, 14, 10];
    this.keyLight.position.set(kx, ky, kz);

    const castShadows = options.castShadows ?? true;
    this.keyLight.castShadow = castShadows;
    if (castShadows && this.keyLight.shadow) {
      const shadowSize = Math.max(256, Math.floor(options.shadowMapSize ?? 1024));
      this.keyLight.shadow.mapSize.set(shadowSize, shadowSize);
      this.keyLight.shadow.bias = -0.0005;
    }

    this.hemisphereLight = new THREE.HemisphereLight(0xdbeafe, 0x334155, hemiIntensity);
    this.ambientLight = new THREE.AmbientLight(0xffffff, ambientIntensity);

    this.scene.add(this.keyLight, this.hemisphereLight, this.ambientLight);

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
