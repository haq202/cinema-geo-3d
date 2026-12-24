import fs from "node:fs";
import path from "node:path";
import * as THREE from "three";
import type { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AnimationRig } from "@/engine/AnimationRig";
import { AssetLoader, type LoadedAsset, type LoadAssetOptions } from "@/engine/AssetLoader";
import type { LightingEnvironment } from "@/engine/LightingEnvironment";
import type { CameraMode, PlayerController } from "@/engine/PlayerController";
import type { PostProcessing } from "@/engine/PostProcessing";
import type { RaycastHit, RaycastPicker } from "@/engine/RaycastPicker";
import { RendererSetup } from "@/engine/RendererSetup";
import { MAX_DELTA_TIME_SEC, SceneManager, type SceneLoadState } from "@/engine/SceneManager";
import type { ParsedSceneNodes } from "@/engine/SceneNodeParser";

interface FakeRafHarness {
  pending: Map<number, FrameRequestCallback>;
  requestSpy: ReturnType<typeof vi.fn>;
  cancelSpy: ReturnType<typeof vi.fn>;
  step: (timestampMs: number) => void;
}

function installFakeRaf(): FakeRafHarness {
  let nextId = 1;
  const pending = new Map<number, FrameRequestCallback>();

  const requestSpy = vi.fn((cb: FrameRequestCallback) => {
    const id = nextId++;
    pending.set(id, cb);
    return id;
  });

  const cancelSpy = vi.fn((id: number) => {
    pending.delete(id);
  });

  vi.stubGlobal("requestAnimationFrame", requestSpy);
  vi.stubGlobal("cancelAnimationFrame", cancelSpy);

  const step = (timestampMs: number): void => {
    const entries = [...pending.entries()];
    pending.clear();
    for (const [, cb] of entries) {
      cb(timestampMs);
    }
  };

  return { pending, requestSpy, cancelSpy, step };
}

function createMockSubsystems(disposalOrder?: string[]) {
  const domElement = document.createElement("canvas");
  const mockRenderer = {
    toneMappingExposure: 1.0,
    domElement,
  } as unknown as THREE.WebGLRenderer;

  const rendererSetup = {
    renderer: mockRenderer,
    domElement,
    isContextLost: false,
    isDisposed: false,
    getSize: vi.fn(() => ({ width: 1280, height: 720 })),
    getEffectivePixelRatio: vi.fn(() => 2),
    resize: vi.fn(() => ({ width: 1280, height: 720 })),
    dispose: vi.fn(() => {
      disposalOrder?.push("rendererSetup");
    }),
  } as unknown as RendererSetup;

  const assetLoader = {
    load: vi.fn(),
    abortPendingLoads: vi.fn(),
    detectKtx2Support: vi.fn(),
    dispose: vi.fn(() => {
      disposalOrder?.push("assetLoader");
    }),
  } as unknown as AssetLoader;

  const lightingEnvironment = {
    applySceneConfig: vi.fn(),
    setExposure: vi.fn(),
    setAmbientIntensity: vi.fn(),
    dispose: vi.fn(() => {
      disposalOrder?.push("lightingEnvironment");
    }),
  } as unknown as LightingEnvironment;

  const postProcessing = {
    render: vi.fn(),
    setSize: vi.fn(),
    setBloomEnabled: vi.fn(),
    setEnabled: vi.fn(),
    dispose: vi.fn(() => {
      disposalOrder?.push("postProcessing");
    }),
  } as unknown as PostProcessing;

  const controls = {
    enabled: true,
    target: new THREE.Vector3(),
    minDistance: 0,
    maxDistance: Infinity,
    update: vi.fn(),
    dispose: vi.fn(() => {
      disposalOrder?.push("controls");
    }),
  } as unknown as OrbitControls;

  const playerController = {
    isDisposed: false,
    setColliders: vi.fn(),
    clearColliders: vi.fn(),
    setInteractPoints: vi.fn(),
    spawnAt: vi.fn(),
    teleportTo: vi.fn(),
    exitPointerLock: vi.fn(),
    setCameraMode: vi.fn(),
    clearInputState: vi.fn(),
    update: vi.fn(),
    dispose: vi.fn(() => {
      disposalOrder?.push("playerController");
    }),
  } as unknown as PlayerController;

  let hitHandler: ((hit: RaycastHit | null) => void) | undefined;
  const raycastPicker = {
    setTargets: vi.fn(),
    clearTargets: vi.fn(),
    setOnHit: vi.fn((cb) => {
      hitHandler = cb;
    }),
    dispose: vi.fn(() => {
      disposalOrder?.push("raycastPicker");
    }),
    emitHit: (hit: RaycastHit | null) => hitHandler?.(hit),
  } as unknown as RaycastPicker & { emitHit: (hit: RaycastHit | null) => void };

  return {
    rendererSetup,
    assetLoader,
    lightingEnvironment,
    postProcessing,
    controls,
    playerController,
    raycastPicker,
  };
}

function makeLoadedAsset(url: string, center: [number, number, number] = [0, 0, 0]): {
  asset: LoadedAsset;
  geometry: THREE.BoxGeometry;
  material: THREE.MeshStandardMaterial;
  texture: THREE.Texture;
} {
  const group = new THREE.Group();
  const texture = new THREE.Texture();
  const geometry = new THREE.BoxGeometry(4, 2, 4);
  const material = new THREE.MeshStandardMaterial({ map: texture });

  vi.spyOn(texture, "dispose");
  vi.spyOn(geometry, "dispose");
  vi.spyOn(material, "dispose");

  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = "TestMesh";
  mesh.position.set(center[0], center[1], center[2]);
  group.add(mesh);
  group.updateMatrixWorld(true);

  const boundingBox = new THREE.Box3().setFromObject(group);
  const size = boundingBox.getSize(new THREE.Vector3());
  const boxCenter = boundingBox.getCenter(new THREE.Vector3());

  const asset: LoadedAsset = {
    url,
    scene: group,
    scenes: [group],
    animations: [],
    cameras: [],
    stats: {
      boundingBox,
      size,
      center: boxCenter,
      meshCount: 1,
      nodeCount: 2,
      triangleCount: 12,
      vertexCount: 24,
      materialCount: 1,
      textureCount: 1,
    },
    gltf: {
      scene: group,
      scenes: [group],
      animations: [],
      cameras: [],
      asset: { version: "2.0" },
      parser: {} as LoadedAsset["gltf"]["parser"],
      userData: {},
    },
  };

  return { asset, geometry, material, texture };
}

describe("SceneManager", () => {
  beforeEach(() => {
    Object.defineProperty(document, "hidden", {
      configurable: true,
      value: false,
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("manages a single RAF loop, clamps delta-time <= 0.1s, and auto-pauses on document.hidden", () => {
    const raf = installFakeRaf();
    const container = document.createElement("div");
    const subs = createMockSubsystems();
    const animationRig = new AnimationRig([
      { position: [0, 0, 10], quaternion: [0, 0, 0, 1], timestamp_sec: 0 },
      { position: [10, 0, 10], quaternion: [0, 0, 0, 1], timestamp_sec: 10 },
    ]);
    const updateSpy = vi.spyOn(animationRig, "update");

    const manager = new SceneManager({
      container,
      controllerMode: "orbit",
      ...subs,
      animationRig,
    });

    expect(manager.isRunning).toBe(true);
    expect(raf.requestSpy).toHaveBeenCalledTimes(1);
    expect(raf.pending.size).toBe(1);

    // Calling start() again must not schedule duplicate loops
    manager.start();
    expect(raf.requestSpy).toHaveBeenCalledTimes(1);

    // First frame establishes timestamp (delta = 0)
    raf.step(1000);
    expect(subs.postProcessing.render).toHaveBeenLastCalledWith(0);
    expect(subs.controls.update).toHaveBeenCalledTimes(1);
    expect(raf.pending.size).toBe(1);

    // Large timestamp jump (+5000ms) is clamped to <= 0.1s
    manager.play();
    raf.step(6000);
    expect(updateSpy).toHaveBeenLastCalledWith(MAX_DELTA_TIME_SEC, manager.camera);
    expect(subs.postProcessing.render).toHaveBeenLastCalledWith(MAX_DELTA_TIME_SEC);

    // Auto-pause when tab becomes hidden
    Object.defineProperty(document, "hidden", {
      configurable: true,
      value: true,
    });
    document.dispatchEvent(new Event("visibilitychange"));
    expect(raf.cancelSpy).toHaveBeenCalledTimes(1);
    expect(raf.pending.size).toBe(0);
    expect(animationRig.isPlaying).toBe(false);

    // Resume RAF when tab becomes visible again
    Object.defineProperty(document, "hidden", {
      configurable: true,
      value: false,
    });
    document.dispatchEvent(new Event("visibilitychange"));
    expect(raf.pending.size).toBe(1);

    // Explicit stop cancels RAF and clears running state
    manager.stop();
    expect(manager.isRunning).toBe(false);
    expect(raf.pending.size).toBe(0);

    manager.dispose();
  });

  it("throttles timeline progress updates to <= 15 Hz during 60fps playback", () => {
    const raf = installFakeRaf();
    const container = document.createElement("div");
    const subs = createMockSubsystems();
    const animationRig = new AnimationRig([
      { position: [0, 0, 5], quaternion: [0, 0, 0, 1], timestamp_sec: 0 },
      { position: [10, 0, 5], quaternion: [0, 0, 0, 1], timestamp_sec: 2 },
    ]);

    const timelineEvents: Array<{ progress: number; isPlaying: boolean }> = [];
    const manager = new SceneManager({
      container,
      ...subs,
      animationRig,
      onTimelineProgress: (progress, isPlaying) => {
        timelineEvents.push({ progress, isPlaying });
      },
    });

    manager.play();
    const countAfterPlay = timelineEvents.length;

    // Simulate 60 frames (~1 second at 16.67ms/frame) starting from current performance.now()
    const baseMs = performance.now();
    for (let i = 0; i < 60; i += 1) {
      raf.step(baseMs + i * 16.67);
    }

    const playbackEmits = timelineEvents.length - countAfterPlay;
    expect(playbackEmits).toBeLessThanOrEqual(15);
    expect(playbackEmits).toBeGreaterThanOrEqual(10);

    // Non-monotonic rAF timestamp (earlier than lastTimelineEmitMs) must not suppress emission
    const countBeforeEarlierFrame = timelineEvents.length;
    raf.step(baseMs - 500);
    expect(timelineEvents.length).toBe(countBeforeEarlierFrame + 1);

    manager.dispose();
  });

  it("constructs with a real RendererSetup without crashing and avoids redundant viewport sync on resize", () => {
    installFakeRaf();
    const container = document.createElement("div");
    vi.spyOn(container, "clientWidth", "get").mockReturnValue(1280);
    vi.spyOn(container, "clientHeight", "get").mockReturnValue(720);

    const canvas = document.createElement("canvas");
    const mockRenderer = {
      domElement: canvas,
      outputColorSpace: THREE.SRGBColorSpace,
      toneMapping: THREE.ACESFilmicToneMapping,
      toneMappingExposure: 1.0,
      shadowMap: { enabled: true, type: THREE.PCFSoftShadowMap },
      setPixelRatio: vi.fn(),
      setSize: vi.fn(),
      dispose: vi.fn(),
      renderLists: { dispose: vi.fn() },
    } as unknown as THREE.WebGLRenderer;

    const subs = createMockSubsystems();
    const manager = new SceneManager({
      container,
      renderer: mockRenderer,
      assetLoader: subs.assetLoader,
      lightingEnvironment: subs.lightingEnvironment,
      postProcessing: subs.postProcessing,
      controls: subs.controls,
      raycastPicker: subs.raycastPicker,
    });

    expect(manager.rendererSetup).toBeInstanceOf(RendererSetup);
    expect(manager.camera.aspect).toBeCloseTo(1280 / 720, 5);
    expect(subs.postProcessing.setSize).not.toHaveBeenCalled();

    manager.resize(800, 600);
    expect(manager.camera.aspect).toBeCloseTo(800 / 600, 5);
    expect(subs.postProcessing.setSize).toHaveBeenCalledTimes(1);
    expect(subs.postProcessing.setSize).toHaveBeenCalledWith(800, 600, expect.any(Number));

    // Repeated resize with identical dimensions/DPR must not re-sync postProcessing targets
    manager.resize(800, 600);
    expect(subs.postProcessing.setSize).toHaveBeenCalledTimes(1);

    manager.dispose();
  });

  it("cancels in-flight loads, disposes previous scene VRAM before mounting new scene, and frames Box3", async () => {
    installFakeRaf();
    const container = document.createElement("div");
    const subs = createMockSubsystems();
    const loadStates: Array<{ state: SceneLoadState; err: string | null | undefined }> = [];
    const progressValues: number[] = [];
    const hits: Array<RaycastHit | null> = [];

    const first = makeLoadedAsset("/storage/scenes/scene-a.glb", [10, 0, 0]);
    const second = makeLoadedAsset("/storage/scenes/scene-b.glb", [-5, 4, 2]);
    const stale = makeLoadedAsset("/storage/scenes/scene-stale.glb", [0, 0, 0]);

    let firstAbortSignal: AbortSignal | undefined;
    let resolveStale!: (value: LoadedAsset) => void;

    const loadMock = vi.fn((url: string, opts?: LoadAssetOptions) => {
      if (url.includes("scene-a")) {
        firstAbortSignal = opts?.signal;
        opts?.onProgress?.({ loaded: 50, total: 100, lengthComputable: true, progress: 0.5 });
        return Promise.resolve(first.asset);
      }
      if (url.includes("scene-stale")) {
        return new Promise<LoadedAsset>((resolve) => {
          resolveStale = resolve;
        });
      }
      return Promise.resolve(second.asset);
    });
    subs.assetLoader.load = loadMock;

    const manager = new SceneManager({
      container,
      controllerMode: "orbit",
      ...subs,
      onLoadState: (state, err) => loadStates.push({ state, err }),
      onProgress: (pct) => progressValues.push(pct),
      onHit: (hit) => hits.push(hit),
    });

    // Load scene A
    const loadedA = await manager.loadScene({
      id: "scene-a",
      asset_url: "/storage/scenes/scene-a.glb",
      scene_config: {
        ambient_intensity: 0.9,
        exposure: 1.4,
        keyframes: [
          { position: [0, 1, 5], quaternion: [0, 0, 0, 1], timestamp_sec: 0 },
          { position: [5, 1, 5], quaternion: [0, 0, 0, 1], timestamp_sec: 4 },
        ],
      },
    });

    expect(loadedA).toBe(first.asset);
    expect(firstAbortSignal?.aborted).toBe(false);
    expect(manager.scene.children).toContain(first.asset.scene);
    expect(subs.controls.target.x).toBeCloseTo(10, 4);
    expect(subs.lightingEnvironment.applySceneConfig).toHaveBeenCalledTimes(1);
    expect(subs.raycastPicker.setTargets).toHaveBeenCalledWith(first.asset.scene);
    expect(loadStates).toEqual([
      { state: "loading", err: null },
      { state: "ready", err: null },
    ]);
    expect(progressValues).toContain(50);
    expect(progressValues[progressValues.length - 1]).toBe(100);

    // Raycast hit callback propagates
    subs.raycastPicker.emitHit({ meshName: "TestMesh", point: [10, 0, 2], distance: 3 });
    expect(hits).toEqual([{ meshName: "TestMesh", point: [10, 0, 2], distance: 3 }]);

    // Start loading stale scene, then immediately swap to scene B before stale resolves
    const stalePromise = manager.loadScene({
      id: "scene-stale",
      asset_url: "/storage/scenes/scene-stale.glb",
    });

    // Previous scene A must already be disposed when switching scenes
    expect(first.geometry.dispose).toHaveBeenCalledTimes(1);
    expect(first.material.dispose).toHaveBeenCalledTimes(1);
    expect(first.texture.dispose).toHaveBeenCalledTimes(1);
    expect(manager.scene.children).not.toContain(first.asset.scene);

    const loadedB = await manager.loadScene({
      id: "scene-b",
      asset_url: "/storage/scenes/scene-b.glb",
    });

    expect(subs.assetLoader.abortPendingLoads).toHaveBeenCalled();
    expect(loadedB).toBe(second.asset);
    expect(manager.scene.children).toContain(second.asset.scene);
    expect(subs.controls.target.x).toBeCloseTo(-5, 4);
    expect(subs.controls.target.y).toBeCloseTo(4, 4);
    expect(subs.controls.target.z).toBeCloseTo(2, 4);

    // Late resolution of stale load must be disposed and never mounted
    resolveStale(stale.asset);
    expect(await stalePromise).toBeNull();
    expect(stale.geometry.dispose).toHaveBeenCalledTimes(1);
    expect(stale.material.dispose).toHaveBeenCalledTimes(1);
    expect(stale.texture.dispose).toHaveBeenCalledTimes(1);
    expect(manager.scene.children).toContain(second.asset.scene);

    manager.dispose();
  });

  it("disposes RAF, document listeners, and all subsystems in deterministic order", async () => {
    const raf = installFakeRaf();
    const container = document.createElement("div");
    const disposalOrder: string[] = [];
    const subs = createMockSubsystems(disposalOrder);

    const scene = new THREE.Scene();
    const mounted = makeLoadedAsset("/storage/scenes/final.glb");
    subs.assetLoader.load = vi.fn().mockResolvedValue(mounted.asset);

    const animationRig = new AnimationRig();
    vi.spyOn(animationRig, "dispose").mockImplementation(() => {
      disposalOrder.push("animationRig");
    });

    const removeDocListenerSpy = vi.spyOn(document, "removeEventListener");

    const manager = new SceneManager({
      container,
      scene,
      ...subs,
      animationRig,
    });

    await manager.loadScene({
      id: "final",
      asset_url: "/storage/scenes/final.glb",
    });

    expect(raf.pending.size).toBe(1);

    manager.dispose();
    manager.dispose(); // idempotent

    expect(manager.isDisposed).toBe(true);
    expect(raf.cancelSpy).toHaveBeenCalledTimes(1);
    expect(raf.pending.size).toBe(0);
    expect(removeDocListenerSpy).toHaveBeenCalledWith("visibilitychange", expect.any(Function));

    expect(mounted.geometry.dispose).toHaveBeenCalledTimes(1);
    expect(mounted.material.dispose).toHaveBeenCalledTimes(1);
    expect(mounted.texture.dispose).toHaveBeenCalledTimes(1);
    expect(scene.children).toHaveLength(0);

    expect(disposalOrder).toEqual([
      "raycastPicker",
      "playerController",
      "controls",
      "animationRig",
      "postProcessing",
      "lightingEnvironment",
      "assetLoader",
      "rendererSetup",
    ]);
  });

  it("parses scene nodes during loadScene, invokes onSceneNodesParsed, and clears references on switch and dispose", async () => {
    installFakeRaf();
    const container = document.createElement("div");
    const subs = createMockSubsystems();
    const parsedEvents: ParsedSceneNodes[] = [];

    const first = makeLoadedAsset("/storage/scenes/annotated.glb", [0, 0, 0]);
    const testSolidMesh = first.asset.scene.getObjectByName("TestMesh") as THREE.Mesh;
    const spawn = new THREE.Object3D();
    spawn.name = "SPAWN_POINT";
    spawn.position.set(12, 1.7, 0);
    spawn.rotation.y = Math.PI / 2;
    const collider = new THREE.Mesh(new THREE.BoxGeometry(8, 0.5, 8), new THREE.MeshBasicMaterial());
    collider.name = "COLLIDER_Ground";
    const instancedColumn = new THREE.InstancedMesh(
      new THREE.BoxGeometry(1, 3, 1),
      new THREE.MeshBasicMaterial(),
      2,
    );
    instancedColumn.name = "ColumnInstances";
    const nocolVoid = new THREE.Mesh(new THREE.BoxGeometry(2, 2.5, 0.5), new THREE.MeshBasicMaterial());
    nocolVoid.name = "NOCOL_DoorwayVoid";
    const interact = new THREE.Object3D();
    interact.name = "INTERACT_main_lobby";
    interact.position.set(20, 1.6, 0);
    const interactMarker = new THREE.Mesh(new THREE.BoxGeometry(0.5, 1, 0.5), new THREE.MeshBasicMaterial());
    interactMarker.name = "KioskMarker";
    interact.add(interactMarker);
    const hiddenHelper = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial());
    hiddenHelper.name = "HiddenHelper";
    hiddenHelper.visible = false;
    first.asset.scene.add(spawn, collider, instancedColumn, nocolVoid, interact, hiddenHelper);

    const second = makeLoadedAsset("/storage/scenes/second.glb", [0, 0, 0]);

    subs.assetLoader.load = vi.fn((url: string) => {
      if (url.includes("annotated")) {
        return Promise.resolve(first.asset);
      }
      return Promise.resolve(second.asset);
    });

    const manager = new SceneManager({
      container,
      ...subs,
      onSceneNodesParsed: (parsed) => parsedEvents.push(parsed),
    });

    expect(subs.assetLoader.detectKtx2Support).toHaveBeenCalledWith(subs.rendererSetup.renderer);
    expect(manager.getParsedSceneNodes()).toBeNull();

    await manager.loadScene({
      id: "annotated",
      asset_url: "/storage/scenes/annotated.glb",
    });

    const cached = manager.getParsedSceneNodes();
    expect(cached).not.toBeNull();
    expect(cached?.spawnPoint.found).toBe(true);
    expect(cached?.spawnPoint.position.toArray()).toEqual([12, 1.7, 0]);
    expect(cached?.spawnPoint.yaw).toBeCloseTo(Math.PI / 2, 5);
    expect(cached?.hasExplicitColliders).toBe(true);
    expect(cached?.colliderMeshes).toEqual([testSolidMesh, collider, instancedColumn]);
    expect(cached?.colliderMeshes).not.toContain(nocolVoid);
    expect(cached?.colliderMeshes).not.toContain(interactMarker);
    expect(cached?.colliderMeshes).not.toContain(hiddenHelper);
    expect(collider.visible).toBe(false);
    expect(cached?.interactPoints).toHaveLength(1);
    expect(cached?.interactPoints[0]?.label).toBe("Main Lobby");
    expect(parsedEvents).toHaveLength(1);
    expect(parsedEvents[0]).toBe(cached);

    // Switching scenes clears old references and parses the new scene
    let resolveSecond!: (value: LoadedAsset) => void;
    subs.assetLoader.load = vi.fn(
      () =>
        new Promise<LoadedAsset>((resolve) => {
          resolveSecond = resolve;
        }),
    );
    const secondPromise = manager.loadScene({
      id: "second",
      asset_url: "/storage/scenes/second.glb",
    });
    expect(manager.getParsedSceneNodes()).toBeNull();

    resolveSecond(second.asset);
    await secondPromise;
    expect(manager.getParsedSceneNodes()?.interactPoints).toEqual([]);
    expect(manager.getParsedSceneNodes()?.hasExplicitColliders).toBe(false);
    expect(parsedEvents).toHaveLength(2);

    manager.dispose();
    expect(manager.getParsedSceneNodes()).toBeNull();
  });

  it("forwards custom decoder paths and initializes default AssetLoader with KTX2 support", () => {
    installFakeRaf();
    const container = document.createElement("div");
    const canvas = document.createElement("canvas");
    const mockRenderer = {
      domElement: canvas,
      outputColorSpace: THREE.SRGBColorSpace,
      toneMapping: THREE.ACESFilmicToneMapping,
      toneMappingExposure: 1.0,
      shadowMap: { enabled: true, type: THREE.PCFSoftShadowMap },
      extensions: {
        has: vi.fn(() => false),
        get: vi.fn(),
      },
      setPixelRatio: vi.fn(),
      setSize: vi.fn(),
      dispose: vi.fn(),
      renderLists: { dispose: vi.fn() },
    } as unknown as THREE.WebGLRenderer;

    const subs = createMockSubsystems();
    const manager = new SceneManager({
      container,
      renderer: mockRenderer,
      dracoDecoderPath: "/custom-draco",
      ktx2TranscoderPath: "/custom-basis",
      lightingEnvironment: subs.lightingEnvironment,
      postProcessing: subs.postProcessing,
      controls: subs.controls,
      raycastPicker: subs.raycastPicker,
    });

    expect(manager.assetLoader).toBeInstanceOf(AssetLoader);
    expect(manager.assetLoader.dracoDecoderPath).toBe("/custom-draco/");
    expect(manager.assetLoader.ktx2TranscoderPath).toBe("/custom-basis/");
    expect(mockRenderer.extensions.has).toHaveBeenCalledWith("WEBGL_compressed_texture_astc");

    manager.dispose();
    expect(manager.assetLoader.isDisposed).toBe(true);
  });

  it("defaults to PlayerController, spawns at SPAWN_POINT, updates with clamped delta, and forwards interaction hooks", async () => {
    const raf = installFakeRaf();
    const container = document.createElement("div");
    const subs = createMockSubsystems();
    const pointerLockEvents: boolean[] = [];
    const cameraModeEvents: CameraMode[] = [];
    const interactEvents: Array<string | null> = [];

    const annotated = makeLoadedAsset("/storage/scenes/walkable.glb", [0, 0, 0]);
    const spawn = new THREE.Object3D();
    spawn.name = "SPAWN_POINT";
    spawn.position.set(10, 1.7, -3);
    spawn.rotation.y = Math.PI / 2;
    const collider = new THREE.Mesh(
      new THREE.BoxGeometry(20, 0.5, 20),
      new THREE.MeshBasicMaterial(),
    );
    collider.name = "COLLIDER_Ground";
    collider.position.set(0, -0.25, 0);
    const interact = new THREE.Object3D();
    interact.name = "INTERACT_courtyard_north";
    interact.position.set(10, 1.6, -4);
    annotated.asset.scene.add(spawn, collider, interact);

    subs.assetLoader.load = vi.fn().mockResolvedValue(annotated.asset);

    const manager = new SceneManager({
      container,
      rendererSetup: subs.rendererSetup,
      assetLoader: subs.assetLoader,
      lightingEnvironment: subs.lightingEnvironment,
      postProcessing: subs.postProcessing,
      controls: subs.controls,
      raycastPicker: subs.raycastPicker,
      onPointerLockChange: (locked) => pointerLockEvents.push(locked),
      onCameraModeChange: (mode) => cameraModeEvents.push(mode),
      onNearbyInteractChange: (id) => interactEvents.push(id),
    });

    expect(subs.controls.enabled).toBe(false);
    expect(manager.playerController.isDisposed).toBe(false);

    await manager.loadScene({
      id: "walkable",
      asset_url: "/storage/scenes/walkable.glb",
    });

    expect(manager.playerController.getBoundsTree()).not.toBeNull();
    expect(manager.playerController.getPosition().x).toBeCloseTo(10, 4);
    expect(manager.playerController.getPosition().y).toBeCloseTo(0, 4);
    expect(manager.playerController.getPosition().z).toBeCloseTo(-3, 4);
    expect(manager.playerController.getYaw()).toBeCloseTo(Math.PI / 2, 4);
    expect(interactEvents).toEqual(["INTERACT_courtyard_north"]);

    // Frame loop updates PlayerController with clamped delta <= 0.1s and never calls OrbitControls.update
    const updateSpy = vi.spyOn(manager.playerController, "update");
    raf.step(1000);
    raf.step(6000);
    expect(updateSpy).toHaveBeenLastCalledWith(MAX_DELTA_TIME_SEC);
    expect(subs.controls.update).not.toHaveBeenCalled();

    // Forwarded API methods
    manager.setCameraMode("third-person");
    expect(cameraModeEvents).toEqual(["third-person"]);

    manager.teleportTo([0, 0, 0], 0);
    expect(manager.playerController.getPosition().toArray()).toEqual([0, 0, 0]);
    expect(interactEvents).toEqual(["INTERACT_courtyard_north", null]);

    manager.exitPointerLock();
    expect(pointerLockEvents).toEqual([]);

    manager.dispose();
    expect(manager.playerController.isDisposed).toBe(true);
  });

  it("contains zero React, Next.js, or Zustand imports across all src/engine files", () => {
    const engineDir = path.resolve(__dirname, "..");
    const files = fs.readdirSync(engineDir).filter((file) => file.endsWith(".ts"));
    const forbiddenImportPattern =
      /\bfrom\s+["'](?:react|react-dom|next(?:\/[^"']*)?|zustand(?:\/[^"']*)?)["']/;

    expect(files).toContain("SceneManager.ts");
    for (const fileName of files) {
      const source = fs.readFileSync(path.join(engineDir, fileName), "utf8");
      expect(source).not.toMatch(forbiddenImportPattern);
    }
  });
});
