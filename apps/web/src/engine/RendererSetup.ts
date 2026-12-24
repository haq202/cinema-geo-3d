import * as THREE from "three";

export const MAX_RENDERER_PIXEL_RATIO = 2;
export const DEFAULT_TONE_MAPPING_EXPOSURE = 0.96;

export interface RendererSize {
  width: number;
  height: number;
}

export interface RendererSetupOptions {
  container: HTMLElement;
  antialias?: boolean;
  alpha?: boolean;
  powerPreference?: WebGLPowerPreference;
  maxPixelRatio?: number;
  toneMapping?: THREE.ToneMapping;
  toneMappingExposure?: number;
  shadows?: boolean;
  shadowMapType?: THREE.ShadowMapType;
  onContextLost?: (event: Event) => void;
  onContextRestored?: (event: Event) => void;
  onResize?: (width: number, height: number) => void;
  renderer?: THREE.WebGLRenderer;
}

function clampMaxPixelRatio(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value) || value <= 0) {
    return MAX_RENDERER_PIXEL_RATIO;
  }
  return Math.min(value, MAX_RENDERER_PIXEL_RATIO);
}

function getDevicePixelRatio(): number {
  if (typeof window === "undefined") {
    return 1;
  }
  const dpr = window.devicePixelRatio;
  if (!Number.isFinite(dpr) || dpr <= 0) {
    return 1;
  }
  return dpr;
}

function measureContainer(container: HTMLElement): RendererSize {
  let width = container.clientWidth;
  let height = container.clientHeight;

  if ((width <= 0 || height <= 0) && typeof container.getBoundingClientRect === "function") {
    const rect = container.getBoundingClientRect();
    if (width <= 0) {
      width = rect.width;
    }
    if (height <= 0) {
      height = rect.height;
    }
  }

  return {
    width: Math.max(1, Math.floor(width || 0)),
    height: Math.max(1, Math.floor(height || 0)),
  };
}

/**
 * Pure Three.js WebGLRenderer lifecycle manager (zero React/UI framework coupling).
 */
export class RendererSetup {
  readonly container: HTMLElement;
  readonly renderer: THREE.WebGLRenderer;
  readonly domElement: HTMLCanvasElement;

  private readonly maxPixelRatio: number;
  private readonly onContextLostCallback?: (event: Event) => void;
  private readonly onContextRestoredCallback?: (event: Event) => void;
  private readonly onResizeCallback?: (width: number, height: number) => void;

  private resizeObserver: ResizeObserver | null = null;
  private hasWindowResizeListener = false;
  private contextLost = false;
  private disposed = false;
  private currentSize: RendererSize = { width: 1, height: 1 };

  private readonly handleContextLost = (event: Event): void => {
    event.preventDefault();
    this.contextLost = true;
    this.onContextLostCallback?.(event);
  };

  private readonly handleContextRestored = (event: Event): void => {
    this.contextLost = false;
    if (!this.disposed) {
      this.resize();
    }
    this.onContextRestoredCallback?.(event);
  };

  private readonly handleResizeEvent = (): void => {
    if (!this.disposed) {
      this.resize();
    }
  };

  constructor(options: RendererSetupOptions) {
    if (!options?.container) {
      throw new Error("RendererSetup requires a container HTMLElement");
    }

    this.container = options.container;
    this.maxPixelRatio = clampMaxPixelRatio(options.maxPixelRatio);
    this.onContextLostCallback = options.onContextLost;
    this.onContextRestoredCallback = options.onContextRestored;
    this.onResizeCallback = options.onResize;

    this.renderer =
      options.renderer ??
      new THREE.WebGLRenderer({
        antialias: options.antialias ?? true,
        alpha: options.alpha ?? false,
        powerPreference: options.powerPreference ?? "high-performance",
      });

    this.domElement = this.renderer.domElement;

    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = options.toneMapping ?? THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure =
      options.toneMappingExposure ?? DEFAULT_TONE_MAPPING_EXPOSURE;

    if (this.renderer.shadowMap) {
      this.renderer.shadowMap.enabled = options.shadows ?? true;
      this.renderer.shadowMap.type = options.shadowMapType ?? THREE.PCFSoftShadowMap;
    }

    this.renderer.setPixelRatio(this.computeEffectivePixelRatio());

    if (this.domElement.parentNode !== this.container) {
      this.container.appendChild(this.domElement);
    }

    this.domElement.addEventListener("webglcontextlost", this.handleContextLost, false);
    this.domElement.addEventListener("webglcontextrestored", this.handleContextRestored, false);

    if (typeof ResizeObserver !== "undefined") {
      this.resizeObserver = new ResizeObserver(() => {
        if (!this.disposed) {
          this.resize();
        }
      });
      this.resizeObserver.observe(this.container);
    }

    if (typeof window !== "undefined") {
      window.addEventListener("resize", this.handleResizeEvent);
      this.hasWindowResizeListener = true;
    }

    this.resize();
  }

  get isContextLost(): boolean {
    return this.contextLost;
  }

  get isDisposed(): boolean {
    return this.disposed;
  }

  getEffectivePixelRatio(): number {
    return this.computeEffectivePixelRatio();
  }

  getSize(): RendererSize {
    return { ...this.currentSize };
  }

  setToneMappingExposure(exposure: number): void {
    if (this.disposed) {
      return;
    }
    if (Number.isFinite(exposure) && exposure >= 0) {
      this.renderer.toneMappingExposure = exposure;
    }
  }

  resize(width?: number, height?: number): RendererSize {
    if (this.disposed) {
      return { ...this.currentSize };
    }

    const measured = measureContainer(this.container);
    const nextWidth =
      width !== undefined && Number.isFinite(width) ? Math.max(1, Math.floor(width)) : measured.width;
    const nextHeight =
      height !== undefined && Number.isFinite(height) ? Math.max(1, Math.floor(height)) : measured.height;

    this.renderer.setPixelRatio(this.computeEffectivePixelRatio());
    this.renderer.setSize(nextWidth, nextHeight, false);
    this.currentSize = { width: nextWidth, height: nextHeight };
    this.onResizeCallback?.(nextWidth, nextHeight);

    return { ...this.currentSize };
  }

  render(scene: THREE.Scene, camera: THREE.Camera): void {
    if (this.disposed || this.contextLost) {
      return;
    }
    this.renderer.render(scene, camera);
  }

  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;

    if (this.resizeObserver) {
      this.resizeObserver.disconnect();
      this.resizeObserver = null;
    }

    if (this.hasWindowResizeListener && typeof window !== "undefined") {
      window.removeEventListener("resize", this.handleResizeEvent);
      this.hasWindowResizeListener = false;
    }

    this.domElement.removeEventListener("webglcontextlost", this.handleContextLost, false);
    this.domElement.removeEventListener("webglcontextrestored", this.handleContextRestored, false);

    this.renderer.renderLists?.dispose?.();
    this.renderer.dispose();

    if (typeof this.domElement.remove === "function") {
      this.domElement.remove();
    } else if (this.domElement.parentNode) {
      this.domElement.parentNode.removeChild(this.domElement);
    }
  }

  private computeEffectivePixelRatio(): number {
    return Math.min(getDevicePixelRatio(), this.maxPixelRatio);
  }
}
