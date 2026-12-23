import * as THREE from "three";
import { DRACOLoader } from "three/examples/jsm/loaders/DRACOLoader.js";
import { GLTFLoader, type GLTF } from "three/examples/jsm/loaders/GLTFLoader.js";
import { KTX2Loader } from "three/examples/jsm/loaders/KTX2Loader.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  AssetLoader,
  computeAssetStats,
  DEFAULT_DRACO_DECODER_PATH,
  DEFAULT_KTX2_TRANSCODER_PATH,
} from "@/engine/AssetLoader";

function makeValidGlbBuffer(payloadBytes = 16): ArrayBuffer {
  const totalLength = 12 + payloadBytes;
  const buffer = new ArrayBuffer(totalLength);
  const bytes = new Uint8Array(buffer);
  const view = new DataView(buffer);

  bytes[0] = 0x67;
  bytes[1] = 0x6c;
  bytes[2] = 0x54;
  bytes[3] = 0x46;
  view.setUint32(4, 2, true);
  view.setUint32(8, totalLength, true);

  return buffer;
}

function makeMockGltf(withGeometry = true): {
  gltf: GLTF;
  geometry: THREE.BufferGeometry;
  material: THREE.MeshStandardMaterial;
  texture: THREE.Texture;
} {
  const scene = new THREE.Group();
  const texture = new THREE.Texture();
  vi.spyOn(texture, "dispose");

  const geometry = new THREE.BoxGeometry(2, 4, 6);
  vi.spyOn(geometry, "dispose");

  const material = new THREE.MeshStandardMaterial({ map: texture });
  vi.spyOn(material, "dispose");

  if (withGeometry) {
    const mesh = new THREE.Mesh(geometry, material);
    mesh.position.set(1, 2, 3);
    scene.add(mesh);
  }

  const gltf = {
    scene,
    scenes: [scene],
    animations: [],
    cameras: [],
    asset: { version: "2.0" },
    parser: {} as GLTF["parser"],
    userData: {},
  } as GLTF;

  return { gltf, geometry, material, texture };
}

describe("AssetLoader", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("configures DRACOLoader and KTX2Loader with relative decoder paths and rejects external CDN URLs", () => {
    const dracoLoader = new DRACOLoader();
    const ktx2Loader = new KTX2Loader();
    const gltfLoader = new GLTFLoader();

    const dracoSetPathSpy = vi.spyOn(dracoLoader, "setDecoderPath");
    const ktx2SetPathSpy = vi.spyOn(ktx2Loader, "setTranscoderPath");

    const loader = new AssetLoader({ gltfLoader, dracoLoader, ktx2Loader });

    expect(loader.dracoDecoderPath).toBe(DEFAULT_DRACO_DECODER_PATH);
    expect(loader.ktx2TranscoderPath).toBe(DEFAULT_KTX2_TRANSCODER_PATH);
    expect(dracoSetPathSpy).toHaveBeenCalledWith("/draco/");
    expect(ktx2SetPathSpy).toHaveBeenCalledWith("/basis/");

    loader.dispose();

    expect(() =>
      new AssetLoader({ dracoDecoderPath: "https://cdn.example.com/draco/" }),
    ).toThrow();
    expect(() =>
      new AssetLoader({ ktx2TranscoderPath: "//cdn.example.com/basis/" }),
    ).toThrow();
    expect(() =>
      new AssetLoader({ dracoDecoderPath: "/draco/../escape/" }),
    ).toThrow();
  });

  it("enforces relative /storage/* URLs and rejects unsafe schemes and traversal before fetch", async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);

    const loader = new AssetLoader();

    const invalidUrls = [
      "",
      "https://evil.example.com/storage/model.glb",
      "http://localhost:9000/storage/model.glb",
      "//evil.example.com/storage/model.glb",
      "data:model/gltf-binary;base64,AAAA",
      "javascript:alert(1)",
      "/storage/../secret.glb",
      "/storage/%2e%2e/secret.glb",
      "/api/v1/scenes/1.glb",
      "/storage/",
    ];

    for (const url of invalidUrls) {
      await expect(loader.load(url)).rejects.toThrow();
    }

    expect(fetchSpy).not.toHaveBeenCalled();
    loader.dispose();
  });

  it("loads /storage/*.glb, emits progress, validates GLB buffer, and computes Box3 & mesh stats", async () => {
    const glbBuffer = makeValidGlbBuffer(20);
    const chunkA = new Uint8Array(glbBuffer.slice(0, 16));
    const chunkB = new Uint8Array(glbBuffer.slice(16));

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(chunkA);
        controller.enqueue(chunkB);
        controller.close();
      },
    });

    const fetchSpy = vi.fn().mockResolvedValue(
      new Response(stream, {
        status: 200,
        headers: { "Content-Length": String(glbBuffer.byteLength) },
      }),
    );
    vi.stubGlobal("fetch", fetchSpy);

    const gltfLoader = new GLTFLoader();
    const { gltf } = makeMockGltf(true);
    const parseSpy = vi.spyOn(gltfLoader, "parseAsync").mockResolvedValue(gltf);

    const loader = new AssetLoader({ gltfLoader });
    const progressEvents: number[] = [];

    const result = await loader.load("/storage/scenes/scene-1/model.glb", {
      onProgress: (p) => progressEvents.push(p.progress),
    });

    expect(fetchSpy).toHaveBeenCalledWith(
      "/storage/scenes/scene-1/model.glb",
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(parseSpy).toHaveBeenCalledWith(expect.any(ArrayBuffer), "/storage/scenes/scene-1/");
    expect(progressEvents.length).toBeGreaterThanOrEqual(2);
    expect(progressEvents[progressEvents.length - 1]).toBe(1);

    expect(result.url).toBe("/storage/scenes/scene-1/model.glb");
    expect(result.stats.meshCount).toBe(1);
    expect(result.stats.nodeCount).toBe(2);
    expect(result.stats.triangleCount).toBe(12); // BoxGeometry has 12 triangles
    expect(result.stats.vertexCount).toBe(24);
    expect(result.stats.materialCount).toBe(1);
    expect(result.stats.textureCount).toBe(1);
    expect(result.stats.size.x).toBeCloseTo(2);
    expect(result.stats.size.y).toBeCloseTo(4);
    expect(result.stats.size.z).toBeCloseTo(6);
    expect(result.stats.center.x).toBeCloseTo(1);
    expect(result.stats.center.y).toBeCloseTo(2);
    expect(result.stats.center.z).toBeCloseTo(3);

    loader.dispose();
  });

  it("rejects invalid GLB payloads before invoking GLTFLoader.parseAsync", async () => {
    const invalidBytes = new TextEncoder().encode("not-a-glb-file");
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(invalidBytes, {
          status: 200,
        }),
      ),
    );

    const gltfLoader = new GLTFLoader();
    const parseSpy = vi.spyOn(gltfLoader, "parseAsync");
    const loader = new AssetLoader({ gltfLoader });

    await expect(loader.load("/storage/scenes/bad.glb")).rejects.toThrow(/Invalid GLB magic bytes/);
    expect(parseSpy).not.toHaveBeenCalled();

    loader.dispose();
  });

  it("disposes aborted/stale scenes immediately via disposeObject3D", async () => {
    const glbBuffer = makeValidGlbBuffer();
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(glbBuffer, {
          status: 200,
        }),
      ),
    );

    let resolveParse!: (value: GLTF) => void;
    const gltfLoader = new GLTFLoader();
    vi.spyOn(gltfLoader, "parseAsync").mockImplementation(
      () =>
        new Promise<GLTF>((resolve) => {
          resolveParse = resolve;
        }),
    );

    const { gltf, geometry, material, texture } = makeMockGltf(true);
    const loader = new AssetLoader({ gltfLoader });
    const abortController = new AbortController();

    const loadPromise = loader.load("/storage/scenes/aborted.glb", {
      signal: abortController.signal,
    });

    // Wait a tick until parseAsync has been entered
    await vi.waitFor(() => {
      expect(resolveParse).toBeTypeOf("function");
    });

    abortController.abort();
    await expect(loadPromise).rejects.toMatchObject({ name: "AbortError" });

    // Late resolution of parseAsync must immediately dispose the stale scene
    resolveParse(gltf);
    await Promise.resolve();
    await Promise.resolve();

    expect(geometry.dispose).toHaveBeenCalledTimes(1);
    expect(material.dispose).toHaveBeenCalledTimes(1);
    expect(texture.dispose).toHaveBeenCalledTimes(1);
    expect(gltf.scene.children).toHaveLength(0);

    loader.dispose();
  });

  it("cancels pre-aborted signals without fetching and disposes DRACO + KTX2 workers on teardown", async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);

    const dracoLoader = new DRACOLoader();
    const ktx2Loader = new KTX2Loader();
    const gltfLoader = new GLTFLoader();

    const dracoDisposeSpy = vi.spyOn(dracoLoader, "dispose");
    const ktx2DisposeSpy = vi.spyOn(ktx2Loader, "dispose");

    const loader = new AssetLoader({ gltfLoader, dracoLoader, ktx2Loader });

    const controller = new AbortController();
    controller.abort();
    await expect(
      loader.load("/storage/scenes/pre-aborted.glb", { signal: controller.signal }),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(fetchSpy).not.toHaveBeenCalled();

    loader.dispose();
    loader.dispose(); // idempotent

    expect(loader.isDisposed).toBe(true);
    expect(dracoDisposeSpy).toHaveBeenCalledTimes(1);
    expect(ktx2DisposeSpy).toHaveBeenCalledTimes(1);

    await expect(loader.load("/storage/scenes/after-dispose.glb")).rejects.toThrow(/disposed/);
  });

  it("computes empty Box3 stats safely for empty Object3D scenes", () => {
    const empty = new THREE.Group();
    const stats = computeAssetStats(empty);

    expect(stats.boundingBox.isEmpty()).toBe(true);
    expect(stats.meshCount).toBe(0);
    expect(stats.nodeCount).toBe(1);
    expect(stats.triangleCount).toBe(0);
    expect(stats.size.toArray()).toEqual([0, 0, 0]);
    expect(stats.center.toArray()).toEqual([0, 0, 0]);
  });
});
