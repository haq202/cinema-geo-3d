import * as THREE from "three";
import { DRACOLoader } from "three/examples/jsm/loaders/DRACOLoader.js";
import { GLTFLoader, type GLTF } from "three/examples/jsm/loaders/GLTFLoader.js";
import { KTX2Loader } from "three/examples/jsm/loaders/KTX2Loader.js";
import {
  DEFAULT_MAX_GLB_BYTES,
  resolveRelativeBaseUrl,
  sanitizeStorageAssetUrl,
  validateGlbBuffer,
} from "@/lib/api";
import { disposeObject3D, MATERIAL_TEXTURE_SLOTS } from "@/lib/dispose";

export const DEFAULT_DRACO_DECODER_PATH = "/draco/";
export const DEFAULT_KTX2_TRANSCODER_PATH = "/basis/";

export interface AssetLoaderOptions {
  enableDraco?: boolean;
  dracoDecoderPath?: string;
  enableKtx2?: boolean;
  ktx2TranscoderPath?: string;
  renderer?: THREE.WebGLRenderer;
  loadingManager?: THREE.LoadingManager;
  maxGlbBytes?: number;
  gltfLoader?: GLTFLoader;
  dracoLoader?: DRACOLoader;
  ktx2Loader?: KTX2Loader;
}

export interface AssetLoadProgress {
  loaded: number;
  total: number;
  lengthComputable: boolean;
  progress: number;
}

export interface LoadAssetOptions {
  signal?: AbortSignal;
  onProgress?: (progress: AssetLoadProgress) => void;
  cancelPrevious?: boolean;
  maxGlbBytes?: number;
  validateGlb?: boolean;
}

export interface AssetStats {
  boundingBox: THREE.Box3;
  size: THREE.Vector3;
  center: THREE.Vector3;
  meshCount: number;
  nodeCount: number;
  triangleCount: number;
  vertexCount: number;
  materialCount: number;
  textureCount: number;
}

export interface LoadedAsset {
  url: string;
  scene: THREE.Group;
  scenes: THREE.Group[];
  animations: THREE.AnimationClip[];
  cameras: THREE.Camera[];
  stats: AssetStats;
  gltf: GLTF;
}

function normalizeRelativeDecoderPath(rawPath: string | undefined, fallback: string): string {
  const clean = resolveRelativeBaseUrl(rawPath, fallback);
  return clean === "/" ? "/" : `${clean}/`;
}

function createAbortError(message = "Asset load aborted"): Error {
  if (typeof DOMException !== "undefined") {
    return new DOMException(message, "AbortError");
  }
  const error = new Error(message);
  error.name = "AbortError";
  return error;
}

function getResourceBasePath(assetUrl: string): string {
  const cleanPath = assetUrl.split(/[?#]/, 1)[0] ?? assetUrl;
  const lastSlash = cleanPath.lastIndexOf("/");
  if (lastSlash < 0) {
    return "/";
  }
  return cleanPath.slice(0, lastSlash + 1);
}

function isGlbAssetUrl(assetUrl: string): boolean {
  const cleanPath = (assetUrl.split(/[?#]/, 1)[0] ?? assetUrl).toLowerCase();
  return cleanPath.endsWith(".glb");
}

function hasGlbMagicHeader(buffer: ArrayBuffer): boolean {
  if (buffer.byteLength < 4) {
    return false;
  }
  const bytes = new Uint8Array(buffer, 0, 4);
  return bytes[0] === 0x67 && bytes[1] === 0x6c && bytes[2] === 0x54 && bytes[3] === 0x46;
}

function disposeGltfResources(gltf: GLTF | null | undefined): void {
  if (!gltf) {
    return;
  }
  if (gltf.scene) {
    disposeObject3D(gltf.scene);
  }
  if (Array.isArray(gltf.scenes)) {
    for (const scene of gltf.scenes) {
      if (scene && scene !== gltf.scene) {
        disposeObject3D(scene);
      }
    }
  }
}

function collectMaterialTextures(
  material: THREE.Material | THREE.Material[],
  materials: Set<THREE.Material>,
  textures: Set<THREE.Texture>,
): void {
  if (Array.isArray(material)) {
    for (const item of material) {
      if (item) {
        collectMaterialTextures(item, materials, textures);
      }
    }
    return;
  }

  materials.add(material);
  const record = material as unknown as Record<string, unknown>;
  for (const slot of MATERIAL_TEXTURE_SLOTS) {
    const candidate = record[slot];
    if (
      candidate &&
      typeof candidate === "object" &&
      (candidate instanceof THREE.Texture || (candidate as { isTexture?: boolean }).isTexture === true)
    ) {
      textures.add(candidate as THREE.Texture);
    }
  }
}

/**
 * Computes world-space Box3 bounds and geometry/material/texture statistics for an Object3D subtree.
 */
export function computeAssetStats(root: THREE.Object3D): AssetStats {
  root.updateMatrixWorld(true);

  const boundingBox = new THREE.Box3().setFromObject(root);
  const size = new THREE.Vector3();
  const center = new THREE.Vector3();

  if (!boundingBox.isEmpty()) {
    boundingBox.getSize(size);
    boundingBox.getCenter(center);
  }

  let meshCount = 0;
  let nodeCount = 0;
  let triangleCount = 0;
  let vertexCount = 0;

  const materials = new Set<THREE.Material>();
  const textures = new Set<THREE.Texture>();

  root.traverse((obj) => {
    nodeCount += 1;

    const mesh = obj as THREE.Mesh & { isInstancedMesh?: boolean; count?: number };
    if (!mesh.isMesh) {
      return;
    }

    meshCount += 1;
    const instanceMultiplier =
      mesh.isInstancedMesh && typeof mesh.count === "number" ? Math.max(0, mesh.count) : 1;

    const geometry = mesh.geometry as THREE.BufferGeometry | undefined;
    if (geometry) {
      const position = geometry.getAttribute?.("position");
      if (position) {
        vertexCount += position.count;
      }

      if (geometry.index) {
        triangleCount += Math.floor(geometry.index.count / 3) * instanceMultiplier;
      } else if (position) {
        triangleCount += Math.floor(position.count / 3) * instanceMultiplier;
      }
    }

    if (mesh.material) {
      collectMaterialTextures(mesh.material, materials, textures);
    }
  });

  return {
    boundingBox,
    size,
    center,
    meshCount,
    nodeCount,
    triangleCount,
    vertexCount,
    materialCount: materials.size,
    textureCount: textures.size,
  };
}

async function readResponseBuffer(
  response: Response,
  signal: AbortSignal,
  maxBytes: number,
  onProgress?: (progress: AssetLoadProgress) => void,
): Promise<ArrayBuffer> {
  const contentLengthHeader = response.headers?.get?.("content-length") ?? null;
  const parsedLength = contentLengthHeader ? Number.parseInt(contentLengthHeader, 10) : 0;
  const total = Number.isFinite(parsedLength) && parsedLength > 0 ? parsedLength : 0;

  if (total > maxBytes) {
    throw new Error(`Asset payload (${total} bytes) exceeds maximum allowed size (${maxBytes} bytes)`);
  }

  if (response.body && typeof response.body.getReader === "function") {
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let loaded = 0;

    try {
      while (true) {
        if (signal.aborted) {
          await reader.cancel().catch(() => undefined);
          throw createAbortError();
        }

        const { done, value } = await reader.read();
        if (signal.aborted) {
          await reader.cancel().catch(() => undefined);
          throw createAbortError();
        }
        if (done) {
          break;
        }
        if (value) {
          loaded += value.byteLength;
          if (loaded > maxBytes) {
            await reader.cancel().catch(() => undefined);
            throw new Error(
              `Asset payload (${loaded} bytes) exceeds maximum allowed size (${maxBytes} bytes)`,
            );
          }
          chunks.push(value);
          onProgress?.({
            loaded,
            total,
            lengthComputable: total > 0,
            progress: total > 0 ? Math.min(1, loaded / total) : 0,
          });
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

    if (total === 0) {
      onProgress?.({
        loaded,
        total: loaded,
        lengthComputable: true,
        progress: 1,
      });
    }

    return merged.buffer;
  }

  const buffer = await response.arrayBuffer();
  if (signal.aborted) {
    throw createAbortError();
  }
  if (buffer.byteLength > maxBytes) {
    throw new Error(
      `Asset payload (${buffer.byteLength} bytes) exceeds maximum allowed size (${maxBytes} bytes)`,
    );
  }
  onProgress?.({
    loaded: buffer.byteLength,
    total: total > 0 ? total : buffer.byteLength,
    lengthComputable: true,
    progress: 1,
  });
  return buffer;
}

/**
 * Pure Three.js GLTF/GLB asset loader with relative /storage/* URL enforcement,
 * relative DRACO/KTX2 decoder configuration, cancellation cleanup, and VRAM stats.
 */
export class AssetLoader {
  readonly dracoDecoderPath: string | null;
  readonly ktx2TranscoderPath: string | null;
  readonly maxGlbBytes: number;

  private readonly gltfLoader: GLTFLoader;
  private dracoLoader: DRACOLoader | null = null;
  private ktx2Loader: KTX2Loader | null = null;
  private readonly inFlightControllers = new Set<AbortController>();
  private disposed = false;

  constructor(options: AssetLoaderOptions = {}) {
    this.maxGlbBytes = options.maxGlbBytes ?? DEFAULT_MAX_GLB_BYTES;
    this.gltfLoader = options.gltfLoader ?? new GLTFLoader(options.loadingManager);

    const enableDraco = options.enableDraco ?? true;
    if (enableDraco) {
      const dracoPath = normalizeRelativeDecoderPath(
        options.dracoDecoderPath,
        DEFAULT_DRACO_DECODER_PATH,
      );
      this.dracoDecoderPath = dracoPath;
      this.dracoLoader = options.dracoLoader ?? new DRACOLoader(options.loadingManager);
      this.dracoLoader.setDecoderPath(dracoPath);
      this.gltfLoader.setDRACOLoader(this.dracoLoader);
    } else {
      this.dracoDecoderPath = null;
    }

    const enableKtx2 = options.enableKtx2 ?? true;
    if (enableKtx2) {
      const ktx2Path = normalizeRelativeDecoderPath(
        options.ktx2TranscoderPath,
        DEFAULT_KTX2_TRANSCODER_PATH,
      );
      this.ktx2TranscoderPath = ktx2Path;
      this.ktx2Loader = options.ktx2Loader ?? new KTX2Loader(options.loadingManager);
      this.ktx2Loader.setTranscoderPath(ktx2Path);
      if (options.renderer) {
        this.detectKtx2Support(options.renderer);
      }
      this.gltfLoader.setKTX2Loader(this.ktx2Loader);
    } else {
      this.ktx2TranscoderPath = null;
    }
  }

  get isDisposed(): boolean {
    return this.disposed;
  }

  detectKtx2Support(renderer: THREE.WebGLRenderer): void {
    if (this.disposed || !this.ktx2Loader) {
      return;
    }
    this.ktx2Loader.detectSupport(renderer);
  }

  abortPendingLoads(): void {
    for (const controller of this.inFlightControllers) {
      controller.abort();
    }
    this.inFlightControllers.clear();
  }

  async load(url: string, options: LoadAssetOptions = {}): Promise<LoadedAsset> {
    if (this.disposed) {
      throw new Error("AssetLoader has been disposed");
    }

    const safeUrl = sanitizeStorageAssetUrl(url);

    if (options.signal?.aborted) {
      throw createAbortError();
    }

    if (options.cancelPrevious) {
      this.abortPendingLoads();
    }

    const controller = new AbortController();
    this.inFlightControllers.add(controller);

    const onExternalAbort = (): void => {
      controller.abort();
    };
    options.signal?.addEventListener("abort", onExternalAbort, { once: true });

    const maxBytes = options.maxGlbBytes ?? this.maxGlbBytes;

    try {
      const response = await fetch(safeUrl, { signal: controller.signal });
      if (controller.signal.aborted || this.disposed) {
        throw createAbortError();
      }
      if (!response.ok) {
        throw new Error(`Failed to fetch 3D asset (${response.status}): ${safeUrl}`);
      }

      const buffer = await readResponseBuffer(
        response,
        controller.signal,
        maxBytes,
        options.onProgress,
      );

      if (controller.signal.aborted || this.disposed) {
        throw createAbortError();
      }

      const shouldValidateGlb =
        options.validateGlb ?? (isGlbAssetUrl(safeUrl) || hasGlbMagicHeader(buffer));
      if (shouldValidateGlb) {
        validateGlbBuffer(buffer, maxBytes);
      }

      const resourceBasePath = getResourceBasePath(safeUrl);
      const gltf = await this.parseWithAbortCleanup(
        buffer,
        resourceBasePath,
        controller.signal,
      );

      if (controller.signal.aborted || this.disposed) {
        disposeGltfResources(gltf);
        throw createAbortError();
      }

      const stats = computeAssetStats(gltf.scene);

      return {
        url: safeUrl,
        scene: gltf.scene,
        scenes: gltf.scenes,
        animations: gltf.animations,
        cameras: gltf.cameras,
        stats,
        gltf,
      };
    } finally {
      this.inFlightControllers.delete(controller);
      options.signal?.removeEventListener("abort", onExternalAbort);
    }
  }

  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;

    this.abortPendingLoads();

    this.gltfLoader.setDRACOLoader(null as unknown as DRACOLoader);
    this.gltfLoader.setKTX2Loader(null);

    if (this.dracoLoader) {
      this.dracoLoader.dispose();
      this.dracoLoader = null;
    }

    if (this.ktx2Loader) {
      this.ktx2Loader.dispose();
      this.ktx2Loader = null;
    }
  }

  private async parseWithAbortCleanup(
    buffer: ArrayBuffer,
    resourceBasePath: string,
    signal: AbortSignal,
  ): Promise<GLTF> {
    if (signal.aborted || this.disposed) {
      throw createAbortError();
    }

    let settled = false;
    const parsePromise = this.gltfLoader.parseAsync(buffer, resourceBasePath).then((gltf) => {
      if (signal.aborted || this.disposed) {
        disposeGltfResources(gltf);
        throw createAbortError();
      }
      return gltf;
    });

    if (signal.aborted) {
      throw createAbortError();
    }

    return await new Promise<GLTF>((resolve, reject) => {
      const onAbort = (): void => {
        if (!settled) {
          settled = true;
          reject(createAbortError());
        }
      };

      signal.addEventListener("abort", onAbort, { once: true });

      parsePromise.then(
        (gltf) => {
          signal.removeEventListener("abort", onAbort);
          if (settled) {
            disposeGltfResources(gltf);
            return;
          }
          settled = true;
          resolve(gltf);
        },
        (error) => {
          signal.removeEventListener("abort", onAbort);
          if (!settled) {
            settled = true;
            reject(error);
          }
        },
      );
    });
  }
}
