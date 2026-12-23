import * as THREE from "three";
import { EffectComposer } from "three/examples/jsm/postprocessing/EffectComposer.js";
import { OutputPass } from "three/examples/jsm/postprocessing/OutputPass.js";
import type { Pass } from "three/examples/jsm/postprocessing/Pass.js";
import { RenderPass } from "three/examples/jsm/postprocessing/RenderPass.js";
import { SMAAPass } from "three/examples/jsm/postprocessing/SMAAPass.js";
import { UnrealBloomPass } from "three/examples/jsm/postprocessing/UnrealBloomPass.js";
import { disposeRenderTarget, disposeTexture } from "@/lib/dispose";

export const DEFAULT_BLOOM_STRENGTH = 0.35;
export const DEFAULT_BLOOM_RADIUS = 0.4;
export const DEFAULT_BLOOM_THRESHOLD = 0.85;
export const MAX_POST_PROCESSING_DPR = 2;

export interface PostProcessingOptions {
  renderer: THREE.WebGLRenderer;
  scene: THREE.Scene;
  camera: THREE.Camera;
  width?: number;
  height?: number;
  dpr?: number;
  enabled?: boolean;
  bloomEnabled?: boolean;
  bloomStrength?: number;
  bloomRadius?: number;
  bloomThreshold?: number;
  composer?: EffectComposer;
  renderPass?: RenderPass;
  bloomPass?: UnrealBloomPass;
  smaaPass?: SMAAPass;
  outputPass?: OutputPass;
}

function clampDimension(value: number | undefined, fallback: number): number {
  if (value === undefined || !Number.isFinite(value) || value <= 0) {
    return Math.max(1, Math.floor(fallback));
  }
  return Math.max(1, Math.floor(value));
}

function clampDpr(value: number | undefined, fallback: number): number {
  const candidate = value !== undefined && Number.isFinite(value) && value > 0 ? value : fallback;
  if (!Number.isFinite(candidate) || candidate <= 0) {
    return 1;
  }
  return Math.min(candidate, MAX_POST_PROCESSING_DPR);
}

/**
 * Pure Three.js post-processing pipeline (RenderPass -> UnrealBloomPass -> SMAAPass -> OutputPass).
 */
export class PostProcessing {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene: THREE.Scene;
  readonly camera: THREE.Camera;
  readonly composer: EffectComposer;
  readonly renderPass: RenderPass;
  readonly bloomPass: UnrealBloomPass;
  readonly smaaPass: SMAAPass;
  readonly outputPass: OutputPass;

  private enabled: boolean;
  private width: number;
  private height: number;
  private dpr: number;
  private disposed = false;

  constructor(options: PostProcessingOptions) {
    if (!options?.renderer) {
      throw new Error("PostProcessing requires a THREE.WebGLRenderer");
    }
    if (!options?.scene) {
      throw new Error("PostProcessing requires a THREE.Scene");
    }
    if (!options?.camera) {
      throw new Error("PostProcessing requires a THREE.Camera");
    }

    this.renderer = options.renderer;
    this.scene = options.scene;
    this.camera = options.camera;
    this.enabled = options.enabled ?? true;

    const rendererSize = new THREE.Vector2(1, 1);
    if (typeof this.renderer.getSize === "function") {
      this.renderer.getSize(rendererSize);
    }
    const rendererDpr =
      typeof this.renderer.getPixelRatio === "function" ? this.renderer.getPixelRatio() : 1;

    this.width = clampDimension(options.width, rendererSize.x || 1);
    this.height = clampDimension(options.height, rendererSize.y || 1);
    this.dpr = clampDpr(options.dpr, rendererDpr);

    const effectiveWidth = Math.max(1, Math.floor(this.width * this.dpr));
    const effectiveHeight = Math.max(1, Math.floor(this.height * this.dpr));

    this.composer = options.composer ?? new EffectComposer(this.renderer);
    this.renderPass = options.renderPass ?? new RenderPass(this.scene, this.camera);
    this.bloomPass =
      options.bloomPass ??
      new UnrealBloomPass(
        new THREE.Vector2(effectiveWidth, effectiveHeight),
        options.bloomStrength ?? DEFAULT_BLOOM_STRENGTH,
        options.bloomRadius ?? DEFAULT_BLOOM_RADIUS,
        options.bloomThreshold ?? DEFAULT_BLOOM_THRESHOLD,
      );
    this.bloomPass.enabled = options.bloomEnabled ?? true;
    this.smaaPass = options.smaaPass ?? new SMAAPass(effectiveWidth, effectiveHeight);
    this.outputPass = options.outputPass ?? new OutputPass();

    this.composer.addPass(this.renderPass);
    this.composer.addPass(this.bloomPass);
    this.composer.addPass(this.smaaPass);
    this.composer.addPass(this.outputPass);

    this.setSize(this.width, this.height, this.dpr);
  }

  get isEnabled(): boolean {
    return this.enabled;
  }

  get isBloomEnabled(): boolean {
    return this.bloomPass.enabled;
  }

  get isDisposed(): boolean {
    return this.disposed;
  }

  setEnabled(enabled: boolean): void {
    if (this.disposed) {
      return;
    }
    this.enabled = Boolean(enabled);
  }

  setBloomEnabled(enabled: boolean): void {
    if (this.disposed) {
      return;
    }
    this.bloomPass.enabled = Boolean(enabled);
  }

  setSize(width: number, height: number, dpr?: number): void {
    if (this.disposed) {
      return;
    }
    this.width = clampDimension(width, this.width);
    this.height = clampDimension(height, this.height);
    if (dpr !== undefined) {
      this.dpr = clampDpr(dpr, this.dpr);
    }

    this.composer.setPixelRatio(this.dpr);
    this.composer.setSize(this.width, this.height);
  }

  render(deltaTime?: number): void {
    if (this.disposed) {
      return;
    }
    if (!this.enabled) {
      this.renderer.render(this.scene, this.camera);
      return;
    }
    this.composer.render(deltaTime);
  }

  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;

    const passes = new Set<Pass>([
      ...(this.composer.passes ?? []),
      this.renderPass,
      this.bloomPass,
      this.smaaPass,
      this.outputPass,
    ]);

    for (const pass of passes) {
      if (typeof pass.dispose === "function") {
        pass.dispose();
      }
    }

    disposeRenderTarget(this.smaaPass.edgesRT);
    disposeRenderTarget(this.smaaPass.weightsRT);
    disposeTexture(this.smaaPass.areaTexture);
    disposeTexture(this.smaaPass.searchTexture);

    disposeRenderTarget(this.bloomPass.renderTargetBright);
    if (Array.isArray(this.bloomPass.renderTargetsHorizontal)) {
      for (const rt of this.bloomPass.renderTargetsHorizontal) {
        disposeRenderTarget(rt);
      }
    }
    if (Array.isArray(this.bloomPass.renderTargetsVertical)) {
      for (const rt of this.bloomPass.renderTargetsVertical) {
        disposeRenderTarget(rt);
      }
    }

    disposeRenderTarget(this.composer.renderTarget1);
    disposeRenderTarget(this.composer.renderTarget2);
    if (this.composer.copyPass && typeof this.composer.copyPass.dispose === "function") {
      this.composer.copyPass.dispose();
    }

    if (typeof this.composer.dispose === "function") {
      this.composer.dispose();
    }
    if (Array.isArray(this.composer.passes)) {
      this.composer.passes.length = 0;
    }
  }
}
