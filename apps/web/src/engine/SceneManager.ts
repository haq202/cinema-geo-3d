import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { disposeObject3D, disposeScene } from "@/lib/dispose";
import type { BoundingBox, SceneDto } from "@/lib/types";
import { AnimationRig } from "./AnimationRig";
import { AssetLoader, type LoadedAsset } from "./AssetLoader";
import {
  LightingEnvironment,
  normalizeSceneMaterialsAndShadows,
} from "./LightingEnvironment";
import {
  PlayerController,
  type CameraMode,
  type PlayerRespawnEventDetail,
} from "./PlayerController";
import { PostProcessing } from "./PostProcessing";
import { RaycastPicker, type RaycastHit } from "./RaycastPicker";
import { RendererSetup } from "./RendererSetup";
import { parseSceneNodes, type ParsedSceneNodes } from "./SceneNodeParser";

export const MAX_DELTA_TIME_SEC = 0.1;
export const MAX_TIMELINE_EMIT_HZ = 15;
export const MIN_TIMELINE_EMIT_INTERVAL_MS = 1000 / MAX_TIMELINE_EMIT_HZ;
export const DEFAULT_TIMELINE_EMIT_INTERVAL_MS = Math.ceil(MIN_TIMELINE_EMIT_INTERVAL_MS);
export const VIEWER_TOGGLE_OVERVIEW_EVENT = "viewer:toggle-overview";
export const VIEWER_VIEW_MODE_CHANGE_EVENT = "viewer:view-mode-change";
export const OVERVIEW_MIN_CAMERA_Y = 1;

export type SceneLoadState = "idle" | "loading" | "ready" | "error";
export type SceneControllerMode = "player" | "orbit";
export type SceneViewMode = "walk" | "overview";

export interface SceneLoadInput {
  id?: string;
  asset_url: string;
  bounding_box?: BoundingBox | null;
  scene_config?: SceneDto["scene_config"];
}

export interface SceneManagerOptions {
  container: HTMLElement;
  autoStart?: boolean;
  timelineThrottleMs?: number;
  controllerMode?: SceneControllerMode;
  fov?: number;
  near?: number;
  far?: number;
  scene?: THREE.Scene;
  camera?: THREE.PerspectiveCamera;
  renderer?: THREE.WebGLRenderer;
  rendererSetup?: RendererSetup;
  assetLoader?: AssetLoader;
  dracoDecoderPath?: string;
  ktx2TranscoderPath?: string;
  animationRig?: AnimationRig;
  lightingEnvironment?: LightingEnvironment;
  postProcessing?: PostProcessing;
  raycastPicker?: RaycastPicker;
  controls?: OrbitControls;
  playerController?: PlayerController;
  onLoadState?: (state: SceneLoadState, errorMessage?: string | null) => void;
  onProgress?: (progressPercent: number) => void;
  onHit?: (hit: RaycastHit | null) => void;
  onTimelineProgress?: (progress: number, isPlaying: boolean, durationSec: number) => void;
  onPlaybackChange?: (isPlaying: boolean) => void;
  onSceneNodesParsed?: (parsed: ParsedSceneNodes) => void;
  onSceneLoaded?: (asset: LoadedAsset, scene: SceneLoadInput) => void;
  onPointerLockChange?: (locked: boolean) => void;
  onCameraModeChange?: (mode: CameraMode) => void;
  onViewModeChange?: (mode: SceneViewMode) => void;
  onNearbyInteractChange?: (interactId: string | null) => void;
  onRespawn?: (detail: PlayerRespawnEventDetail) => void;
  onContextLost?: (event: Event) => void;
  onContextRestored?: (event: Event) => void;
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) {
    return 0;
  }
  return Math.min(1, Math.max(0, value));
}

function isAbortError(error: unknown): boolean {
  if (!error || typeof error !== "object") {
    return false;
  }
  const name = (error as { name?: unknown }).name;
  return name === "AbortError";
}

function isDocumentHidden(): boolean {
  return typeof document !== "undefined" && document.hidden === true;
}

function isEditableEventTarget(target: EventTarget | null): boolean {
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

function getNowMs(): number {
  if (typeof performance !== "undefined" && typeof performance.now === "function") {
    return performance.now();
  }
  return Date.now();
}

function toBox3FromDto(bbox: BoundingBox | null | undefined): THREE.Box3 | null {
  if (!bbox) {
    return null;
  }
  const minValid = bbox.min.every(Number.isFinite);
  const maxValid = bbox.max.every(Number.isFinite);
  if (!minValid || !maxValid) {
    return null;
  }
  return new THREE.Box3(
    new THREE.Vector3(bbox.min[0], bbox.min[1], bbox.min[2]),
    new THREE.Vector3(bbox.max[0], bbox.max[1], bbox.max[2]),
  );
}

/**
 * Pure Three.js orchestrator managing the render loop, scene switching,
 * camera framing, throttled timeline callbacks, and deterministic VRAM teardown.
 */
export class SceneManager {
  readonly scene: THREE.Scene;
  readonly camera: THREE.PerspectiveCamera;
  readonly rendererSetup: RendererSetup;
  readonly assetLoader: AssetLoader;
  readonly animationRig: AnimationRig;
  readonly lightingEnvironment: LightingEnvironment;
  readonly postProcessing: PostProcessing;
  readonly raycastPicker: RaycastPicker;
  readonly controls: OrbitControls;
  readonly playerController: PlayerController;

  private readonly controllerMode: SceneControllerMode;
  private readonly timelineThrottleMs: number;
  private readonly hasDocumentVisibilityListener: boolean;
  private readonly hasWindowOverviewListeners: boolean;

  private onLoadStateCallback?: (state: SceneLoadState, errorMessage?: string | null) => void;
  private onProgressCallback?: (progressPercent: number) => void;
  private onHitCallback?: (hit: RaycastHit | null) => void;
  private onTimelineProgressCallback?: (
    progress: number,
    isPlaying: boolean,
    durationSec: number,
  ) => void;
  private onPlaybackChangeCallback?: (isPlaying: boolean) => void;
  private onSceneNodesParsedCallback?: (parsed: ParsedSceneNodes) => void;
  private onSceneLoadedCallback?: (asset: LoadedAsset, scene: SceneLoadInput) => void;
  private onPointerLockChangeCallback?: (locked: boolean) => void;
  private onCameraModeChangeCallback?: (mode: CameraMode) => void;
  private onViewModeChangeCallback?: (mode: SceneViewMode) => void;
  private onNearbyInteractChangeCallback?: (interactId: string | null) => void;
  private onRespawnCallback?: (detail: PlayerRespawnEventDetail) => void;
  private onContextLostCallback?: (event: Event) => void;
  private onContextRestoredCallback?: (event: Event) => void;

  private currentSceneId: string | null = null;
  private currentModelRoot: THREE.Object3D | null = null;
  private currentAsset: LoadedAsset | null = null;
  private currentSceneBox: THREE.Box3 | null = null;
  private parsedSceneNodes: ParsedSceneNodes | null = null;
  private activeLoadAbortController: AbortController | null = null;
  private currentLoadToken = 0;

  private viewMode: SceneViewMode = "walk";
  private savedWalkPose: {
    position: THREE.Vector3;
    yaw: number;
    pitch: number;
    cameraMode: CameraMode;
  } | null = null;

  private rafId: number | null = null;
  private running = false;
  private lastTimestampMs: number | null = null;
  private lastTimelineEmitMs: number | null = null;
  private lastSyncedViewport: { width: number; height: number; dpr: number } | null = null;
  private disposed = false;

  // Scratch vectors reused during Box3 camera framing
  private readonly scratchCenter = new THREE.Vector3();
  private readonly scratchSize = new THREE.Vector3();
  private readonly scratchDirection = new THREE.Vector3(0.5, 0.35, 1).normalize();

  private readonly handleVisibilityChange = (): void => {
    if (this.disposed) {
      return;
    }
    if (isDocumentHidden()) {
      this.pauseLoopForVisibility();
    } else if (this.running) {
      this.scheduleNextFrame();
    }
  };

  private readonly handleWindowKeyDown = (event: KeyboardEvent): void => {
    if (
      this.disposed ||
      event.defaultPrevented ||
      event.repeat ||
      event.ctrlKey ||
      event.metaKey ||
      event.altKey ||
      isEditableEventTarget(event.target)
    ) {
      return;
    }
    if (event.code === "KeyO" || event.key === "o" || event.key === "O") {
      event.preventDefault();
      this.toggleOverviewMode();
    }
  };

  private readonly handleToggleOverviewEvent = (): void => {
    if (this.disposed) {
      return;
    }
    this.toggleOverviewMode();
  };

  private readonly handleFrame = (timestampMs: number): void => {
    this.rafId = null;
    if (this.disposed || !this.running || isDocumentHidden()) {
      return;
    }

    let deltaSec = 0;
    if (this.lastTimestampMs !== null && Number.isFinite(timestampMs)) {
      const rawDelta = (timestampMs - this.lastTimestampMs) / 1000;
      if (Number.isFinite(rawDelta) && rawDelta > 0) {
        deltaSec = Math.min(rawDelta, MAX_DELTA_TIME_SEC);
      }
    }
    this.lastTimestampMs = Number.isFinite(timestampMs) ? timestampMs : null;

    if (this.animationRig.isPlaying) {
      this.animationRig.update(deltaSec, this.camera);
      const stillPlaying = this.animationRig.isPlaying;
      this.emitTimelineProgress(timestampMs, !stillPlaying);
      if (!stillPlaying) {
        this.onPlaybackChangeCallback?.(false);
      }
    } else if (this.viewMode === "overview" || this.controllerMode !== "player") {
      this.controls.update();
      if (this.viewMode === "overview" && this.camera.position.y < OVERVIEW_MIN_CAMERA_Y) {
        this.camera.position.y = OVERVIEW_MIN_CAMERA_Y;
      }
    } else {
      this.playerController.update(deltaSec);
    }

    if (!this.rendererSetup.isContextLost) {
      this.postProcessing.render(deltaSec);
    }

    if (!this.disposed && this.running && !isDocumentHidden()) {
      this.scheduleNextFrame();
    }
  };

  constructor(options: SceneManagerOptions) {
    if (!options?.container) {
      throw new Error("SceneManager requires a container HTMLElement");
    }

    this.controllerMode = options.controllerMode ?? "player";
    const throttleCandidate = options.timelineThrottleMs ?? DEFAULT_TIMELINE_EMIT_INTERVAL_MS;
    this.timelineThrottleMs = Number.isFinite(throttleCandidate)
      ? Math.max(MIN_TIMELINE_EMIT_INTERVAL_MS, throttleCandidate)
      : DEFAULT_TIMELINE_EMIT_INTERVAL_MS;

    this.onLoadStateCallback = options.onLoadState;
    this.onProgressCallback = options.onProgress;
    this.onHitCallback = options.onHit;
    this.onTimelineProgressCallback = options.onTimelineProgress;
    this.onPlaybackChangeCallback = options.onPlaybackChange;
    this.onSceneNodesParsedCallback = options.onSceneNodesParsed;
    this.onSceneLoadedCallback = options.onSceneLoaded;
    this.onPointerLockChangeCallback = options.onPointerLockChange;
    this.onCameraModeChangeCallback = options.onCameraModeChange;
    this.onViewModeChangeCallback = options.onViewModeChange;
    this.onNearbyInteractChangeCallback = options.onNearbyInteractChange;
    this.onRespawnCallback = options.onRespawn;
    this.onContextLostCallback = options.onContextLost;
    this.onContextRestoredCallback = options.onContextRestored;

    this.scene = options.scene ?? new THREE.Scene();

    this.rendererSetup =
      options.rendererSetup ??
      new RendererSetup({
        container: options.container,
        renderer: options.renderer,
        onResize: (width, height) => this.syncViewport(width, height),
        onContextLost: (event) => this.onContextLostCallback?.(event),
        onContextRestored: (event) => this.onContextRestoredCallback?.(event),
      });

    const initialSize = this.rendererSetup.getSize();
    const aspect = initialSize.width / Math.max(1, initialSize.height);

    this.camera =
      options.camera ??
      new THREE.PerspectiveCamera(
        options.fov ?? 50,
        aspect,
        options.near ?? 0.1,
        options.far ?? 2000,
      );
    if (!options.camera) {
      this.camera.position.set(0, 2, 5);
    }

    this.lightingEnvironment =
      options.lightingEnvironment ??
      new LightingEnvironment({
        scene: this.scene,
        renderer: this.rendererSetup.renderer,
      });

    this.assetLoader =
      options.assetLoader ??
      new AssetLoader({
        renderer: this.rendererSetup.renderer,
        dracoDecoderPath: options.dracoDecoderPath,
        ktx2TranscoderPath: options.ktx2TranscoderPath,
      });
    if (options.assetLoader && typeof this.assetLoader.detectKtx2Support === "function") {
      this.assetLoader.detectKtx2Support(this.rendererSetup.renderer);
    }

    this.animationRig = options.animationRig ?? new AnimationRig();

    this.postProcessing =
      options.postProcessing ??
      new PostProcessing({
        renderer: this.rendererSetup.renderer,
        scene: this.scene,
        camera: this.camera,
        width: initialSize.width,
        height: initialSize.height,
        dpr: this.rendererSetup.getEffectivePixelRatio(),
      });

    this.controls =
      options.controls ?? new OrbitControls(this.camera, this.rendererSetup.domElement);
    if (!options.controls) {
      this.controls.enableDamping = true;
      this.controls.dampingFactor = 0.05;
    }
    if (this.controllerMode === "player") {
      this.controls.enabled = false;
    }

    this.playerController =
      options.playerController ??
      new PlayerController({
        scene: this.scene,
        camera: this.camera,
        domElement: this.rendererSetup.domElement,
        onPointerLockChange: (locked) => this.onPointerLockChangeCallback?.(locked),
        onCameraModeChange: (mode) => this.onCameraModeChangeCallback?.(mode),
        onNearbyInteractChange: (interactId) => this.onNearbyInteractChangeCallback?.(interactId),
        onRespawn: (detail) => this.onRespawnCallback?.(detail),
      });

    this.raycastPicker =
      options.raycastPicker ??
      new RaycastPicker({
        domElement: this.rendererSetup.domElement,
        camera: this.camera,
        onHit: (hit) => this.onHitCallback?.(hit),
      });
    if (options.raycastPicker && typeof this.raycastPicker.setOnHit === "function" && options.onHit) {
      this.raycastPicker.setOnHit((hit) => this.onHitCallback?.(hit));
    }

    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", this.handleVisibilityChange);
      this.hasDocumentVisibilityListener = true;
    } else {
      this.hasDocumentVisibilityListener = false;
    }

    if (typeof window !== "undefined") {
      window.addEventListener("keydown", this.handleWindowKeyDown);
      window.addEventListener(VIEWER_TOGGLE_OVERVIEW_EVENT, this.handleToggleOverviewEvent);
      this.hasWindowOverviewListeners = true;
    } else {
      this.hasWindowOverviewListeners = false;
    }

    if (options.autoStart !== false) {
      this.start();
    }
  }

  get isDisposed(): boolean {
    return this.disposed;
  }

  get isRunning(): boolean {
    return this.running;
  }

  getCurrentSceneId(): string | null {
    return this.currentSceneId;
  }

  getCurrentAsset(): LoadedAsset | null {
    return this.currentAsset;
  }

  getParsedSceneNodes(): ParsedSceneNodes | null {
    return this.parsedSceneNodes;
  }

  start(): void {
    if (this.disposed) {
      return;
    }
    this.running = true;
    if (!isDocumentHidden() && this.rafId === null) {
      this.scheduleNextFrame();
    }
  }

  stop(): void {
    this.running = false;
    this.cancelScheduledFrame();
    this.lastTimestampMs = null;
  }

  async loadScene(sceneInput: SceneLoadInput): Promise<LoadedAsset | null> {
    if (this.disposed) {
      return null;
    }

    const loadToken = ++this.currentLoadToken;

    this.abortInFlightLoad();
    this.clearCurrentModel();

    this.currentSceneId = sceneInput.id ?? null;
    this.animationRig.pause();
    this.animationRig.setKeyframes([]);
    this.onPlaybackChangeCallback?.(false);
    this.onTimelineProgressCallback?.(0, false, 0);

    const abortController = new AbortController();
    this.activeLoadAbortController = abortController;

    this.onLoadStateCallback?.("loading", null);
    this.onProgressCallback?.(0);

    try {
      const asset = await this.assetLoader.load(sceneInput.asset_url, {
        signal: abortController.signal,
        cancelPrevious: true,
        onProgress: (progressEvent) => {
          if (
            this.disposed ||
            loadToken !== this.currentLoadToken ||
            abortController.signal.aborted
          ) {
            return;
          }
          const pct = Math.round(clamp01(progressEvent.progress) * 100);
          this.onProgressCallback?.(pct);
        },
      });

      if (
        this.disposed ||
        loadToken !== this.currentLoadToken ||
        abortController.signal.aborted
      ) {
        disposeObject3D(asset.scene);
        return null;
      }

      this.clearCurrentModel();

      const parsedNodes = parseSceneNodes(asset.scene);
      this.parsedSceneNodes = parsedNodes;
      normalizeSceneMaterialsAndShadows(asset.scene);

      this.scene.add(asset.scene);
      this.currentModelRoot = asset.scene;
      this.currentAsset = asset;
      this.raycastPicker.setTargets(asset.scene);

      const frameBox = !asset.stats.boundingBox.isEmpty()
        ? asset.stats.boundingBox
        : toBox3FromDto(sceneInput.bounding_box);
      this.currentSceneBox = frameBox ? frameBox.clone() : null;
      this.lightingEnvironment.fitToSceneBox?.(frameBox);

      if (this.controllerMode === "player") {
        if (frameBox && !frameBox.isEmpty()) {
          frameBox.getSize(this.scratchSize);
          const maxDim = Math.max(this.scratchSize.x, this.scratchSize.y, this.scratchSize.z, 1);
          this.camera.near = 0.05;
          this.camera.far = Math.max(2000, maxDim * 20);
          this.camera.updateProjectionMatrix();
        }
        this.playerController.setColliders(parsedNodes.colliderMeshes);
        this.playerController.setWorldBounds?.(frameBox);
        this.playerController.setInteractPoints(parsedNodes.interactPoints);
        this.playerController.spawnAt(parsedNodes.spawnPoint.position, parsedNodes.spawnPoint.yaw);
      } else {
        this.frameCameraToBox3(frameBox);
      }

      if (sceneInput.scene_config) {
        this.lightingEnvironment.applySceneConfig(
          sceneInput.scene_config,
          this.rendererSetup.renderer,
        );
        const keyframes = sceneInput.scene_config.keyframes ?? [];
        this.animationRig.setKeyframes(keyframes);
      }

      this.onProgressCallback?.(100);
      this.onTimelineProgressCallback?.(
        this.animationRig.getProgress(),
        this.animationRig.isPlaying,
        this.animationRig.getDurationSec(),
      );
      this.onSceneNodesParsedCallback?.(parsedNodes);
      this.onLoadStateCallback?.("ready", null);
      this.onSceneLoadedCallback?.(asset, sceneInput);

      return asset;
    } catch (error) {
      if (
        this.disposed ||
        loadToken !== this.currentLoadToken ||
        abortController.signal.aborted ||
        isAbortError(error)
      ) {
        return null;
      }

      const message = error instanceof Error ? error.message : "Failed to load 3D scene";
      this.onLoadStateCallback?.("error", message);
      throw error;
    } finally {
      if (this.activeLoadAbortController === abortController) {
        this.activeLoadAbortController = null;
      }
    }
  }

  frameCameraToBox3(box: THREE.Box3 | null | undefined): void {
    if (this.disposed) {
      return;
    }

    if (!box || box.isEmpty()) {
      this.controls.target.set(0, 0, 0);
      this.camera.position.set(0, 2, 5);
      this.camera.lookAt(0, 0, 0);
      this.controls.update();
      return;
    }

    box.getCenter(this.scratchCenter);
    box.getSize(this.scratchSize);

    const maxDim = Math.max(this.scratchSize.x, this.scratchSize.y, this.scratchSize.z, 0.001);
    const fovRad = THREE.MathUtils.degToRad(this.camera.fov || 50);
    const aspect = Math.max(0.1, this.camera.aspect || 1);
    const halfFovV = Math.max(0.05, fovRad / 2);
    const halfFovH = Math.max(0.05, Math.atan(Math.tan(halfFovV) * aspect));

    const fitDistV = this.scratchSize.y / 2 / Math.tan(halfFovV);
    const fitDistH = this.scratchSize.x / 2 / Math.tan(halfFovH);
    const distance = Math.max(fitDistV, fitDistH, maxDim * 1.2) * 1.35 + this.scratchSize.z / 2;

    this.controls.target.copy(this.scratchCenter);
    this.camera.position
      .copy(this.scratchCenter)
      .addScaledVector(this.scratchDirection, distance);

    this.camera.near = Math.max(0.01, distance / 1000);
    this.camera.far = Math.max(1000, distance * 100);
    this.camera.updateProjectionMatrix();
    this.camera.lookAt(this.scratchCenter);

    this.controls.minDistance = Math.max(0.05, maxDim * 0.05);
    this.controls.maxDistance = Math.max(100, distance * 10);
    this.controls.update();
  }

  play(): void {
    if (this.disposed) {
      return;
    }
    this.animationRig.play();
    this.onPlaybackChangeCallback?.(this.animationRig.isPlaying);
    this.emitTimelineProgress(getNowMs(), true);
  }

  pause(): void {
    if (this.disposed) {
      return;
    }
    this.animationRig.pause();
    this.onPlaybackChangeCallback?.(false);
    this.emitTimelineProgress(getNowMs(), true);
  }

  setPlaying(playing: boolean): void {
    if (playing) {
      this.play();
    } else {
      this.pause();
    }
  }

  seek(normalizedProgress: number): void {
    if (this.disposed) {
      return;
    }
    this.animationRig.seek(clamp01(normalizedProgress));
    this.animationRig.update(0, this.camera);
    this.emitTimelineProgress(getNowMs(), true);
  }

  setExposure(exposure: number): void {
    if (this.disposed) {
      return;
    }
    this.lightingEnvironment.setExposure(exposure, this.rendererSetup.renderer);
  }

  setAmbientIntensity(intensity: number): void {
    if (this.disposed) {
      return;
    }
    this.lightingEnvironment.setAmbientIntensity(intensity);
  }

  setBloomEnabled(enabled: boolean): void {
    if (this.disposed) {
      return;
    }
    this.postProcessing.setBloomEnabled(enabled);
  }

  setPostProcessingEnabled(enabled: boolean): void {
    if (this.disposed) {
      return;
    }
    this.postProcessing.setEnabled(enabled);
  }

  setLoop(loop: boolean): void {
    if (this.disposed) {
      return;
    }
    this.animationRig.setLoop(loop);
  }

  teleportTo(
    position: THREE.Vector3 | readonly [number, number, number],
    yaw?: number,
  ): void {
    if (this.disposed) {
      return;
    }
    this.playerController.teleportTo(position, yaw);
  }

  exitPointerLock(): void {
    if (this.disposed) {
      return;
    }
    this.playerController.exitPointerLock();
  }

  setCameraMode(mode: CameraMode): void {
    if (this.disposed) {
      return;
    }
    this.playerController.setCameraMode(mode);
  }

  getViewMode(): SceneViewMode {
    return this.viewMode;
  }

  setViewMode(mode: SceneViewMode): void {
    if (this.disposed || mode === this.viewMode) {
      return;
    }

    if (mode === "overview") {
      const position =
        typeof this.playerController.getPosition === "function"
          ? this.playerController.getPosition(new THREE.Vector3())
          : new THREE.Vector3();
      const yaw =
        typeof this.playerController.getYaw === "function"
          ? this.playerController.getYaw()
          : 0;
      const pitch =
        typeof this.playerController.getPitch === "function"
          ? this.playerController.getPitch()
          : 0;
      const cameraMode =
        typeof this.playerController.getCameraMode === "function"
          ? this.playerController.getCameraMode()
          : "first-person";

      this.savedWalkPose = {
        position: position.clone(),
        yaw,
        pitch,
        cameraMode,
      };

      this.playerController.exitPointerLock();
      this.playerController.clearInputState();
      this.playerController.setEnabled?.(false);

      this.viewMode = "overview";
      this.controls.enabled = true;
      this.controls.enableRotate = true;
      this.controls.enableZoom = true;
      this.controls.enablePan = true;
      this.controls.maxPolarAngle = Math.PI / 2 - 0.03;
      this.frameOverviewCamera();
    } else {
      this.viewMode = "walk";
      if (this.controllerMode === "player") {
        this.controls.enabled = false;
      }

      if (this.savedWalkPose) {
        const { position, yaw, pitch, cameraMode } = this.savedWalkPose;
        if (typeof this.playerController.restorePose === "function") {
          this.playerController.restorePose(position, yaw, pitch, cameraMode);
        } else {
          this.playerController.teleportTo(position, yaw);
          this.playerController.setCameraMode(cameraMode);
        }
      }
      this.playerController.setEnabled?.(true);
    }

    this.onViewModeChangeCallback?.(this.viewMode);
    if (typeof window !== "undefined") {
      window.dispatchEvent(
        new CustomEvent(VIEWER_VIEW_MODE_CHANGE_EVENT, {
          detail: { mode: this.viewMode },
        }),
      );
    }
  }

  toggleOverviewMode(): SceneViewMode {
    const next: SceneViewMode = this.viewMode === "walk" ? "overview" : "walk";
    this.setViewMode(next);
    return this.viewMode;
  }

  private frameOverviewCamera(): void {
    const box =
      this.currentSceneBox && !this.currentSceneBox.isEmpty()
        ? this.currentSceneBox
        : new THREE.Box3(new THREE.Vector3(-40, 0, -40), new THREE.Vector3(40, 15, 40));

    box.getCenter(this.scratchCenter);
    box.getSize(this.scratchSize);

    const maxHoriz = Math.max(this.scratchSize.x, this.scratchSize.z, 20);
    const maxDim = Math.max(maxHoriz, this.scratchSize.y, 20);

    this.controls.target.set(
      this.scratchCenter.x,
      Math.max(0, this.scratchCenter.y * 0.4),
      this.scratchCenter.z,
    );

    const aerialHeight = Math.max(25, maxHoriz * 0.65, this.scratchSize.y * 2.2);
    this.camera.position.set(
      this.controls.target.x + maxHoriz * 0.55,
      Math.max(OVERVIEW_MIN_CAMERA_Y, this.controls.target.y + aerialHeight),
      this.controls.target.z + maxHoriz * 0.65,
    );

    this.camera.near = Math.max(0.1, maxDim * 0.002);
    this.camera.far = Math.max(2000, maxDim * 20);
    this.camera.updateProjectionMatrix();
    this.camera.lookAt(this.controls.target);

    this.controls.minDistance = Math.max(5, maxDim * 0.1);
    this.controls.maxDistance = Math.max(250, maxDim * 4);
    this.controls.update();
  }

  resize(width?: number, height?: number): void {
    if (this.disposed) {
      return;
    }
    const nextSize = this.rendererSetup.resize(width, height);
    this.syncViewport(nextSize.width, nextSize.height);
  }

  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.currentLoadToken += 1;

    this.stop();
    this.abortInFlightLoad();

    if (this.hasDocumentVisibilityListener && typeof document !== "undefined") {
      document.removeEventListener("visibilitychange", this.handleVisibilityChange);
    }
    if (this.hasWindowOverviewListeners && typeof window !== "undefined") {
      window.removeEventListener("keydown", this.handleWindowKeyDown);
      window.removeEventListener(VIEWER_TOGGLE_OVERVIEW_EVENT, this.handleToggleOverviewEvent);
    }

    this.raycastPicker.dispose();
    this.playerController.dispose();
    this.controls.dispose();
    this.animationRig.dispose();
    this.postProcessing.dispose();
    this.lightingEnvironment.dispose();
    this.assetLoader.dispose();

    this.clearCurrentModel();
    disposeScene(this.scene);

    this.rendererSetup.dispose();

    this.currentSceneId = null;
    this.onLoadStateCallback = undefined;
    this.onProgressCallback = undefined;
    this.onHitCallback = undefined;
    this.onTimelineProgressCallback = undefined;
    this.onPlaybackChangeCallback = undefined;
    this.onSceneNodesParsedCallback = undefined;
    this.onSceneLoadedCallback = undefined;
    this.onPointerLockChangeCallback = undefined;
    this.onCameraModeChangeCallback = undefined;
    this.onViewModeChangeCallback = undefined;
    this.onNearbyInteractChangeCallback = undefined;
    this.onRespawnCallback = undefined;
    this.onContextLostCallback = undefined;
    this.onContextRestoredCallback = undefined;
  }

  private scheduleNextFrame(): void {
    if (this.disposed || this.rafId !== null || typeof requestAnimationFrame !== "function") {
      return;
    }
    this.rafId = requestAnimationFrame(this.handleFrame);
  }

  private cancelScheduledFrame(): void {
    if (this.rafId !== null && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(this.rafId);
    }
    this.rafId = null;
  }

  private pauseLoopForVisibility(): void {
    this.cancelScheduledFrame();
    this.lastTimestampMs = null;
    this.playerController.clearInputState();
    if (this.animationRig.isPlaying) {
      this.animationRig.pause();
      this.onPlaybackChangeCallback?.(false);
      this.emitTimelineProgress(getNowMs(), true);
    }
  }

  private abortInFlightLoad(): void {
    if (this.activeLoadAbortController) {
      this.activeLoadAbortController.abort();
      this.activeLoadAbortController = null;
    }
    this.assetLoader.abortPendingLoads();
  }

  private clearCurrentModel(): void {
    this.raycastPicker.clearTargets();
    this.playerController.clearColliders();
    this.playerController.clearWorldBounds?.();
    this.playerController.setInteractPoints([]);
    this.parsedSceneNodes = null;
    this.currentSceneBox = null;
    if (this.currentModelRoot) {
      if (this.currentModelRoot.parent) {
        this.currentModelRoot.parent.remove(this.currentModelRoot);
      }
      disposeObject3D(this.currentModelRoot);
      this.currentModelRoot = null;
    }
    this.currentAsset = null;
  }

  private syncViewport(width: number, height: number): void {
    if (this.disposed || !this.camera || !this.postProcessing || !this.rendererSetup) {
      return;
    }
    const safeWidth = Number.isFinite(width) ? Math.max(1, width) : 1;
    const safeHeight = Number.isFinite(height) ? Math.max(1, height) : 1;
    const dpr = this.rendererSetup.getEffectivePixelRatio();
    if (
      this.lastSyncedViewport !== null &&
      this.lastSyncedViewport.width === safeWidth &&
      this.lastSyncedViewport.height === safeHeight &&
      this.lastSyncedViewport.dpr === dpr
    ) {
      return;
    }
    this.lastSyncedViewport = { width: safeWidth, height: safeHeight, dpr };
    this.camera.aspect = safeWidth / safeHeight;
    this.camera.updateProjectionMatrix();
    this.postProcessing.setSize(safeWidth, safeHeight, dpr);
  }

  private emitTimelineProgress(nowMs: number, force: boolean): void {
    if (!this.onTimelineProgressCallback) {
      return;
    }
    if (
      !force &&
      this.lastTimelineEmitMs !== null &&
      nowMs >= this.lastTimelineEmitMs &&
      nowMs - this.lastTimelineEmitMs < this.timelineThrottleMs
    ) {
      return;
    }
    this.lastTimelineEmitMs = nowMs;
    this.onTimelineProgressCallback(
      this.animationRig.getProgress(),
      this.animationRig.isPlaying,
      this.animationRig.getDurationSec(),
    );
  }
}
