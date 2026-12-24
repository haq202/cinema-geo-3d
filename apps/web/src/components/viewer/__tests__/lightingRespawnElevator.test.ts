import fs from "node:fs";
import path from "node:path";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import * as THREE from "three";
import type { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import type { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import type { EffectComposer } from "three/examples/jsm/postprocessing/EffectComposer.js";
import type { OutputPass } from "three/examples/jsm/postprocessing/OutputPass.js";
import type { Pass } from "three/examples/jsm/postprocessing/Pass.js";
import type { RenderPass } from "three/examples/jsm/postprocessing/RenderPass.js";
import type { SMAAPass } from "three/examples/jsm/postprocessing/SMAAPass.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CanvasContainer } from "@/components/viewer/CanvasContainer";
import {
  GameHUD,
  PLAYER_RESPAWN_EVENT,
  RESPAWN_TOAST_DURATION_MS,
  VIEWER_TOGGLE_OVERVIEW_EVENT,
  VIEWER_VIEW_MODE_CHANGE_EVENT,
  extractElevatorFloor,
  isElevatorNodeName,
} from "@/components/viewer/GameHUD";
import { AssetLoader, type LoadedAsset } from "@/engine/AssetLoader";
import {
  DEFAULT_AMBIENT_INTENSITY,
  DEFAULT_EXPOSURE,
  DEFAULT_FOG_DENSITY,
  DEFAULT_HEMISPHERE_INTENSITY,
  DEFAULT_KEY_LIGHT_INTENSITY,
  DEFAULT_SHADOW_MAP_SIZE,
  DEFAULT_SKY_COLOR,
  LightingEnvironment,
  MAX_ENV_MAP_INTENSITY,
  MAX_MATERIAL_METALNESS,
  MIN_MATERIAL_ROUGHNESS,
  normalizeSceneMaterialsAndShadows,
} from "@/engine/LightingEnvironment";
import {
  CAPSULE_RADIUS,
  PlayerController,
  type PlayerRespawnEventDetail,
} from "@/engine/PlayerController";
import { PostProcessing } from "@/engine/PostProcessing";
import type { RendererSetup } from "@/engine/RendererSetup";
import { SceneManager, type SceneManagerOptions } from "@/engine/SceneManager";
import type { SceneDto } from "@/lib/types";
import { useViewerStore } from "@/store/viewerStore";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean; React?: typeof React }).IS_REACT_ACT_ENVIRONMENT =
  true;
(globalThis as { React?: typeof React }).React = React;

function createLightingFixtures() {
  const scene = new THREE.Scene();
  const renderer = {
    toneMapping: THREE.NoToneMapping,
    toneMappingExposure: 1.5,
    shadowMap: {
      enabled: false,
      type: THREE.BasicShadowMap,
    },
  } as unknown as THREE.WebGLRenderer;

  const envTexture = new THREE.Texture();
  const envRenderTarget = {
    texture: envTexture,
    depthTexture: null,
    dispose: vi.fn(),
  } as unknown as THREE.WebGLRenderTarget;

  const pmremGenerator = {
    compileEquirectangularShader: vi.fn(),
    fromScene: vi.fn(() => envRenderTarget),
    dispose: vi.fn(),
  } as unknown as THREE.PMREMGenerator;

  const roomEnvironment = {
    dispose: vi.fn(),
  } as unknown as RoomEnvironment;

  return { scene, renderer, envTexture, envRenderTarget, pmremGenerator, roomEnvironment };
}

function makeFloorCollider(width = 40, depth = 40, yTop = 0): THREE.Mesh {
  const mesh = new THREE.Mesh(
    new THREE.BoxGeometry(width, 1, depth),
    new THREE.MeshBasicMaterial(),
  );
  mesh.name = "COLLIDER_Ground";
  mesh.position.set(0, yTop - 0.5, 0);
  mesh.updateMatrixWorld(true);
  return mesh;
}

function stepFrames(controller: PlayerController, frames: number, dt = 1 / 60): void {
  for (let i = 0; i < frames; i += 1) {
    controller.update(dt);
  }
}

function makeSceneDto(overrides: Partial<SceneDto> = {}): SceneDto {
  return {
    id: "scene-fville3",
    location_id: "loc-fville3",
    title: "F-Ville 3 Campus",
    asset_object_key: "public/scenes/f-ville-3.glb",
    asset_url: "/storage/cinema-assets/public/scenes/f-ville-3.glb",
    asset_size_bytes: 4096,
    triangle_count: 1200,
    bounding_box: null,
    scene_config: null,
    is_published: true,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
    ...overrides,
  };
}

describe("TASK-040: Lighting/Contrast Calibration, Auto-Respawn, Stair Climbing & Elevator HUD", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    document.body.innerHTML = "";
  });

  describe("Lighting, Contrast, Shadows, Sky/Fog & PostProcessing Calibration", () => {
    it("enforces ACESFilmicToneMapping, calibrated exposure/ambient/hemi/shadows, sky & fog, and cleans up on dispose()", () => {
      const { scene, renderer, pmremGenerator, roomEnvironment } = createLightingFixtures();

      const lighting = new LightingEnvironment({
        scene,
        renderer,
        pmremGenerator,
        roomEnvironment,
      });

      expect(renderer.toneMapping).toBe(THREE.ACESFilmicToneMapping);
      expect(DEFAULT_EXPOSURE).toBe(0.82);
      expect(renderer.toneMappingExposure).toBeCloseTo(0.82, 4);

      expect(DEFAULT_AMBIENT_INTENSITY).toBeLessThanOrEqual(0.2);
      expect(lighting.ambientLight.intensity).toBeCloseTo(DEFAULT_AMBIENT_INTENSITY, 4);

      expect(DEFAULT_HEMISPHERE_INTENSITY).toBeLessThanOrEqual(0.65);
      expect(lighting.hemisphereLight.intensity).toBeCloseTo(DEFAULT_HEMISPHERE_INTENSITY, 4);

      expect(DEFAULT_KEY_LIGHT_INTENSITY).toBeLessThanOrEqual(1.6);
      expect(lighting.keyLight.intensity).toBeCloseTo(DEFAULT_KEY_LIGHT_INTENSITY, 4);

      expect(renderer.shadowMap.enabled).toBe(true);
      expect(renderer.shadowMap.type).toBe(THREE.PCFSoftShadowMap);
      expect(lighting.keyLight.castShadow).toBe(true);
      expect(DEFAULT_SHADOW_MAP_SIZE).toBe(2048);
      expect(lighting.keyLight.shadow.mapSize.x).toBe(2048);
      expect(lighting.keyLight.shadow.mapSize.y).toBe(2048);
      expect(lighting.keyLight.shadow.bias).toBeLessThan(0);
      expect(lighting.keyLight.shadow.normalBias).toBeGreaterThan(0);

      expect(scene.background).toBeInstanceOf(THREE.Color);
      expect((scene.background as THREE.Color).getHex()).toBe(DEFAULT_SKY_COLOR);
      expect(scene.fog).toBeInstanceOf(THREE.FogExp2);
      const fog = scene.fog as THREE.FogExp2;
      expect(fog.color.getHex()).not.toBe(0xffffff);
      expect(fog.density).toBeCloseTo(DEFAULT_FOG_DENSITY, 6);

      // Campus-scaled shadow frustum fit
      const campusBox = new THREE.Box3(
        new THREE.Vector3(-90, 0, -80),
        new THREE.Vector3(90, 22, 80),
      );
      lighting.fitToSceneBox(campusBox);
      expect(lighting.keyLight.shadow.camera.right).toBeGreaterThan(80);
      expect(lighting.keyLight.shadow.camera.left).toBeLessThan(-80);
      expect(lighting.keyLight.shadow.camera.far).toBeGreaterThan(200);

      // API compatibility for setExposure / applySceneConfig
      lighting.setExposure(1.05, renderer);
      expect(renderer.toneMappingExposure).toBe(1.05);
      lighting.applySceneConfig({ ambient_intensity: 0.18, exposure: 0.85 }, renderer);
      expect(lighting.ambientLight.intensity).toBe(0.18);
      expect(renderer.toneMappingExposure).toBe(0.85);

      lighting.dispose();
      expect(scene.background).toBeNull();
      expect(scene.fog).toBeNull();
      expect(scene.environment).toBeNull();
      expect(scene.children).toHaveLength(0);
    });

    it("removes UnrealBloomPass completely and defaults PostProcessing to direct renderer output", () => {
      const postProcessingSrc = fs.readFileSync(
        path.resolve(__dirname, "../../../engine/PostProcessing.ts"),
        "utf8",
      );
      expect(postProcessingSrc).not.toMatch(/UnrealBloomPass/);

      const scene = new THREE.Scene();
      const camera = new THREE.PerspectiveCamera();
      const renderer = {
        render: vi.fn(),
        getSize: vi.fn((out: THREE.Vector2) => out.set(800, 600)),
        getPixelRatio: vi.fn(() => 1),
      } as unknown as THREE.WebGLRenderer;

      const passes: Pass[] = [];
      const composer = {
        passes,
        addPass: vi.fn((pass: Pass) => {
          passes.push(pass);
        }),
        setPixelRatio: vi.fn(),
        setSize: vi.fn(),
        render: vi.fn(),
        dispose: vi.fn(),
      } as unknown as EffectComposer;

      const renderPass = { enabled: true, dispose: vi.fn() } as unknown as RenderPass;
      const smaaPass = { enabled: true, dispose: vi.fn() } as unknown as SMAAPass;
      const outputPass = { enabled: true, dispose: vi.fn() } as unknown as OutputPass;

      const post = new PostProcessing({
        renderer,
        scene,
        camera,
        composer,
        renderPass,
        smaaPass,
        outputPass,
      });

      expect(post.isEnabled).toBe(false);
      expect(post.isBloomEnabled).toBe(false);
      expect(passes).toEqual([renderPass, smaaPass, outputPass]);

      post.render(0.016);
      expect(renderer.render).toHaveBeenCalledTimes(1);
      expect(composer.render).not.toHaveBeenCalled();

      post.dispose();
      expect(renderPass.dispose).toHaveBeenCalledTimes(1);
      expect(smaaPass.dispose).toHaveBeenCalledTimes(1);
      expect(outputPass.dispose).toHaveBeenCalledTimes(1);
      expect(composer.dispose).toHaveBeenCalledTimes(1);
    });

    it("normalizes shadows and PBR materials on visible renderable meshes while skipping hidden COLLIDER_* meshes", async () => {
      const rootGroup = new THREE.Group();

      const wallMat = new THREE.MeshStandardMaterial({
        color: 0xffffff,
        roughness: 0.02,
        metalness: 0.99,
        envMapIntensity: 3.0,
      });
      const wallMesh = new THREE.Mesh(new THREE.BoxGeometry(4, 3, 0.3), wallMat);
      wallMesh.name = "FacadeWall";

      const glassMat = new THREE.MeshPhysicalMaterial({
        color: 0x93c5fd,
        transparent: true,
        opacity: 0.45,
        roughness: 0.05,
        metalness: 0.95,
        envMapIntensity: 2.0,
      });
      const glassMesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), glassMat);
      glassMesh.name = "CurtainGlass";

      const colliderMat = new THREE.MeshStandardMaterial({
        roughness: 0.01,
        metalness: 1.0,
        envMapIntensity: 5.0,
      });
      const colliderMesh = new THREE.Mesh(new THREE.BoxGeometry(20, 0.5, 20), colliderMat);
      colliderMesh.name = "COLLIDER_Ground";
      colliderMesh.visible = false;

      rootGroup.add(wallMesh, glassMesh, colliderMesh);
      rootGroup.updateMatrixWorld(true);

      normalizeSceneMaterialsAndShadows(rootGroup);

      expect(wallMesh.castShadow).toBe(true);
      expect(wallMesh.receiveShadow).toBe(true);
      expect(wallMat.roughness).toBeGreaterThanOrEqual(MIN_MATERIAL_ROUGHNESS);
      expect(wallMat.metalness).toBeLessThanOrEqual(MAX_MATERIAL_METALNESS);
      expect(wallMat.envMapIntensity).toBeLessThanOrEqual(MAX_ENV_MAP_INTENSITY);

      expect(glassMesh.castShadow).toBe(false);
      expect(glassMesh.receiveShadow).toBe(true);
      expect(glassMat.roughness).toBeGreaterThanOrEqual(MIN_MATERIAL_ROUGHNESS);

      expect(colliderMesh.castShadow).toBe(false);
      expect(colliderMesh.receiveShadow).toBe(false);
      expect(colliderMat.roughness).toBe(0.01);

      // Verify SceneManager.loadScene applies normalization & fitToSceneBox automatically
      const container = document.createElement("div");
      const canvas = document.createElement("canvas");
      const mockRenderer = {
        domElement: canvas,
        outputColorSpace: THREE.SRGBColorSpace,
        toneMapping: THREE.NoToneMapping,
        toneMappingExposure: 1.0,
        shadowMap: { enabled: true, type: THREE.PCFSoftShadowMap },
        extensions: { has: vi.fn(() => false), get: vi.fn() },
        setPixelRatio: vi.fn(),
        setSize: vi.fn(),
        dispose: vi.fn(),
        renderLists: { dispose: vi.fn() },
      } as unknown as THREE.WebGLRenderer;

      const { pmremGenerator, roomEnvironment } = createLightingFixtures();
      const scene = new THREE.Scene();
      const lightingEnvironment = new LightingEnvironment({
        scene,
        renderer: mockRenderer,
        pmremGenerator,
        roomEnvironment,
      });
      const fitSpy = vi.spyOn(lightingEnvironment, "fitToSceneBox");

      const assetScene = new THREE.Group();
      const loadedWallMat = new THREE.MeshStandardMaterial({
        roughness: 0.05,
        metalness: 1.0,
        envMapIntensity: 2.5,
      });
      const loadedWall = new THREE.Mesh(new THREE.BoxGeometry(30, 6, 30), loadedWallMat);
      loadedWall.name = "BuildingMain";
      assetScene.add(loadedWall);
      assetScene.updateMatrixWorld(true);

      const boundingBox = new THREE.Box3().setFromObject(assetScene);
      const asset: LoadedAsset = {
        url: "/storage/scenes/test.glb",
        scene: assetScene,
        scenes: [assetScene],
        animations: [],
        cameras: [],
        stats: {
          boundingBox,
          size: boundingBox.getSize(new THREE.Vector3()),
          center: boundingBox.getCenter(new THREE.Vector3()),
          meshCount: 1,
          nodeCount: 2,
          triangleCount: 12,
          vertexCount: 24,
          materialCount: 1,
          textureCount: 0,
        },
        gltf: {
          scene: assetScene,
          scenes: [assetScene],
          animations: [],
          cameras: [],
          asset: { version: "2.0" },
          parser: {} as LoadedAsset["gltf"]["parser"],
          userData: {},
        },
      };

      const assetLoader = {
        load: vi.fn().mockResolvedValue(asset),
        abortPendingLoads: vi.fn(),
        detectKtx2Support: vi.fn(),
        dispose: vi.fn(),
      } as unknown as AssetLoader;

      const postProcessing = {
        render: vi.fn(),
        setSize: vi.fn(),
        setBloomEnabled: vi.fn(),
        setEnabled: vi.fn(),
        dispose: vi.fn(),
      } as unknown as PostProcessing;

      const manager = new SceneManager({
        container,
        scene,
        renderer: mockRenderer,
        assetLoader,
        lightingEnvironment,
        postProcessing,
        autoStart: false,
      });

      await manager.loadScene({
        id: "test-scene",
        asset_url: "/storage/scenes/test.glb",
      });

      expect(fitSpy).toHaveBeenCalledTimes(1);
      expect(loadedWall.castShadow).toBe(true);
      expect(loadedWall.receiveShadow).toBe(true);
      expect(loadedWallMat.roughness).toBeGreaterThanOrEqual(MIN_MATERIAL_ROUGHNESS);
      expect(loadedWallMat.metalness).toBeLessThanOrEqual(MAX_MATERIAL_METALNESS);
      expect(loadedWallMat.envMapIntensity).toBeLessThanOrEqual(MAX_ENV_MAP_INTENSITY);
      expect(manager.playerController.getWorldBounds()).not.toBeNull();

      manager.dispose();
    });
  });

  describe("Out-of-Bounds Auto-Respawn & Stair/Ramp Traversal", () => {
    it("auto-respawns back to SPAWN_POINT when Y < -5 and when leaving XZ world bounds, zeroing velocity and firing callbacks/events", () => {
      const scene = new THREE.Scene();
      const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.05, 1000);
      const domElement = document.createElement("canvas");
      document.body.appendChild(domElement);

      const respawnCallbacks: PlayerRespawnEventDetail[] = [];
      const windowEvents: PlayerRespawnEventDetail[] = [];
      const listener = (ev: Event) => {
        windowEvents.push((ev as CustomEvent<PlayerRespawnEventDetail>).detail);
      };
      window.addEventListener(PLAYER_RESPAWN_EVENT, listener);

      const controller = new PlayerController({
        scene,
        camera,
        domElement,
        avatarUrl: null,
        onRespawn: (detail) => respawnCallbacks.push(detail),
      });

      // Small 10x10 floor platform centered at (0, 0, 0)
      const floor = makeFloorCollider(10, 10, 0);
      controller.setColliders([floor]);
      controller.setWorldBounds(new THREE.Box3(new THREE.Vector3(-8, 0, -8), new THREE.Vector3(8, 5, 8)), 2);
      controller.spawnAt([1, 0, 2], Math.PI / 4);

      // 1. Walk off the platform edge and fall below Y < -5
      controller.teleportTo([25, -4.5, 0]);
      // Still within bounds? Wait: x=25 > 10 triggers out-of-bounds immediately; test below-min-y at x=0, z=0 first
      controller.clearWorldBounds();
      controller.teleportTo([12, -4.2, 0]);
      stepFrames(controller, 45, 1 / 60);

      expect(respawnCallbacks.length).toBeGreaterThanOrEqual(1);
      expect(respawnCallbacks[0]?.reason).toBe("below-min-y");
      expect(controller.getPosition().x).toBeCloseTo(1, 3);
      expect(controller.getPosition().y).toBeCloseTo(0, 3);
      expect(controller.getPosition().z).toBeCloseTo(2, 3);
      expect(controller.getYaw()).toBeCloseTo(Math.PI / 4, 4);
      expect(controller.getPitch()).toBe(0);
      expect(windowEvents.length).toBeGreaterThanOrEqual(1);
      expect(windowEvents[0]?.reason).toBe("below-min-y");

      // 2. Test XZ campus boundary respawn
      respawnCallbacks.length = 0;
      windowEvents.length = 0;
      controller.setWorldBounds(
        new THREE.Box3(new THREE.Vector3(-6, 0, -6), new THREE.Vector3(6, 5, 6)),
        1,
      );
      // Face +X (yaw = -PI/2) near maxX = 7 and step across boundary in 1 frame
      controller.teleportTo([6.95, 0, 2], -Math.PI / 2);
      window.dispatchEvent(new KeyboardEvent("keydown", { code: "KeyW" }));
      stepFrames(controller, 1, 1 / 60);
      window.dispatchEvent(new KeyboardEvent("keyup", { code: "KeyW" }));

      expect(respawnCallbacks.length).toBeGreaterThanOrEqual(1);
      expect(respawnCallbacks[0]?.reason).toBe("out-of-bounds");
      expect(respawnCallbacks[0]?.position[0]).toBeCloseTo(1, 3);
      expect(respawnCallbacks[0]?.position[2]).toBeCloseTo(2, 3);
      expect(controller.getPosition().x).toBeCloseTo(1, 3);
      expect(controller.getPosition().z).toBeCloseTo(2, 3);
      expect(controller.getYaw()).toBeCloseTo(Math.PI / 4, 4);
      expect(windowEvents[0]?.reason).toBe("out-of-bounds");

      window.removeEventListener(PLAYER_RESPAWN_EVENT, listener);
      controller.dispose();
    });

    it("climbs discrete stair steps (<= 0.30m risers) and ~40-degree slopes smoothly without snagging or clipping walls", () => {
      const scene = new THREE.Scene();
      const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.05, 1000);
      const domElement = document.createElement("canvas");
      document.body.appendChild(domElement);

      const controller = new PlayerController({
        scene,
        camera,
        domElement,
        avatarUrl: null,
      });

      // Build 5 discrete stair steps (each 0.20m high, 0.70m deep) plus top landing along -Z
      const floor = makeFloorCollider(30, 30, 0);
      const steps: THREE.Mesh[] = [floor];
      for (let i = 0; i < 5; i += 1) {
        const stepHeight = (i + 1) * 0.2;
        const stepMesh = new THREE.Mesh(
          new THREE.BoxGeometry(4, stepHeight, 0.7),
          new THREE.MeshBasicMaterial(),
        );
        stepMesh.name = `COLLIDER_Stairs_Step_${i + 1}`;
        stepMesh.position.set(0, stepHeight * 0.5, -2.0 - i * 0.7);
        stepMesh.updateMatrixWorld(true);
        steps.push(stepMesh);
      }
      const topLanding = new THREE.Mesh(
        new THREE.BoxGeometry(4, 1.0, 4.0),
        new THREE.MeshBasicMaterial(),
      );
      topLanding.name = "COLLIDER_Stairs_Landing";
      topLanding.position.set(0, 0.5, -7.15);
      topLanding.updateMatrixWorld(true);
      steps.push(topLanding);

      controller.setColliders(steps);
      controller.spawnAt([0, 0, 0], 0);

      window.dispatchEvent(new KeyboardEvent("keydown", { code: "KeyW" }));
      stepFrames(controller, 80, 1 / 60);
      window.dispatchEvent(new KeyboardEvent("keyup", { code: "KeyW" }));

      const climbedPos = controller.getPosition();
      expect(climbedPos.z).toBeLessThan(-4.5);
      expect(climbedPos.y).toBeCloseTo(1.0, 2);
      expect(controller.isGrounded).toBe(true);

      // Test ~40-degree ramp ascent
      const rampGeom = new THREE.BoxGeometry(6, 0.4, 8);
      const ramp = new THREE.Mesh(rampGeom, new THREE.MeshBasicMaterial());
      ramp.name = "COLLIDER_Stairs_Ramp40";
      ramp.rotation.x = THREE.MathUtils.degToRad(40);
      ramp.position.set(0, 2.1, -5.2);
      ramp.updateMatrixWorld(true);

      controller.setColliders([floor, ramp]);
      controller.spawnAt([0, 0, 0], 0);

      window.dispatchEvent(new KeyboardEvent("keydown", { code: "KeyW" }));
      stepFrames(controller, 80, 1 / 60);
      window.dispatchEvent(new KeyboardEvent("keyup", { code: "KeyW" }));

      const rampPos = controller.getPosition();
      expect(rampPos.z).toBeLessThan(-2.5);
      expect(rampPos.y).toBeGreaterThan(0.8);

      // Ensure tall vertical walls still block horizontal penetration
      const tallWall = new THREE.Mesh(
        new THREE.BoxGeometry(10, 4, 1),
        new THREE.MeshBasicMaterial(),
      );
      tallWall.position.set(0, 2, -2.5);
      tallWall.updateMatrixWorld(true);
      controller.setColliders([floor, tallWall]);
      controller.spawnAt([0, 0, 0], 0);

      window.dispatchEvent(new KeyboardEvent("keydown", { code: "KeyW" }));
      stepFrames(controller, 90, 1 / 60);
      window.dispatchEvent(new KeyboardEvent("keyup", { code: "KeyW" }));

      expect(controller.getPosition().z).toBeGreaterThanOrEqual(-2.0 + CAPSULE_RADIUS - 0.03);

      controller.dispose();
    });
  });

  describe("GameHUD Respawn Notice & [E] Elevator Floor Selector", () => {
    let container: HTMLDivElement;
    let root: Root;

    beforeEach(() => {
      useViewerStore.getState().reset();
      container = document.createElement("div");
      document.body.appendChild(container);
      root = createRoot(container);
    });

    afterEach(async () => {
      await act(async () => {
        root.unmount();
      });
      container.remove();
    });

    it("detects INTERACT_elevator_* nodes and extracts 1F-4F floor labels", () => {
      expect(isElevatorNodeName("INTERACT_elevator_1f")).toBe(true);
      expect(isElevatorNodeName("INTERACT_Elevator_3F")).toBe(true);
      expect(isElevatorNodeName("INTERACT_main_lobby")).toBe(false);

      expect(extractElevatorFloor("INTERACT_elevator_1f")).toBe("1F");
      expect(extractElevatorFloor("INTERACT_elevator_north_2f")).toBe("2F");
      expect(extractElevatorFloor("INTERACT_Elevator_Floor_3")).toBe("3F");
      expect(extractElevatorFloor("INTERACT_elevator_4F")).toBe("4F");
    });

    it("shows non-blocking auto-dismissing respawn toast on player:respawn event", async () => {
      vi.useFakeTimers();
      const scene = makeSceneDto();

      await act(async () => {
        root.render(
          React.createElement(GameHUD, {
            locationName: "F-Ville 3",
            scenes: [scene],
            activeSceneId: scene.id,
            onSelectScene: vi.fn(),
          }),
        );
      });

      expect(container.querySelector('[data-testid="game-hud-respawn-notice"]')).toBeNull();

      await act(async () => {
        window.dispatchEvent(
          new CustomEvent<PlayerRespawnEventDetail>(PLAYER_RESPAWN_EVENT, {
            detail: { reason: "out-of-bounds", position: [0, 0, 0] },
          }),
        );
      });

      const toast = container.querySelector('[data-testid="game-hud-respawn-notice"]');
      expect(toast).not.toBeNull();
      expect(toast?.textContent).toContain("đã đưa về điểm xuất phát");

      await act(async () => {
        vi.advanceTimersByTime(RESPAWN_TOAST_DURATION_MS + 50);
      });

      expect(container.querySelector('[data-testid="game-hud-respawn-notice"]')).toBeNull();
    });

    it("opens 1F-4F Elevator Floor Selector on [E] at INTERACT_elevator_*, highlights current floor, and teleports on click", async () => {
      const teleportToSpy = vi.fn();
      const exitPointerLockSpy = vi.fn();
      const scene = makeSceneDto();
      let capturedOptions: SceneManagerOptions | null = null;

      await act(async () => {
        root.render(
          React.createElement(
            React.Fragment,
            null,
            React.createElement(CanvasContainer, {
              scene,
              createSceneManager: (opts) => {
                capturedOptions = opts;
                return {
                  isDisposed: false,
                  loadScene: vi.fn().mockResolvedValue(null),
                  resize: vi.fn(),
                  frameCameraToBox3: vi.fn(),
                  getCurrentAsset: vi.fn(() => null),
                  teleportTo: teleportToSpy,
                  exitPointerLock: exitPointerLockSpy,
                  setCameraMode: vi.fn(),
                  dispose: vi.fn(),
                } as unknown as SceneManager;
              },
            }),
            React.createElement(GameHUD, {
              locationName: "F-Ville 3",
              scenes: [scene],
              activeSceneId: scene.id,
              onSelectScene: vi.fn(),
            }),
          ),
        );
      });

      expect(capturedOptions).not.toBeNull();

      await act(async () => {
        capturedOptions?.onSceneNodesParsed?.({
          spawnPoint: {
            found: true,
            nodeName: "SPAWN_POINT",
            position: new THREE.Vector3(0, 1.6, 0),
            quaternion: new THREE.Quaternion(),
            yaw: 0,
            object: null,
          },
          colliderMeshes: [],
          hasExplicitColliders: false,
          interactPoints: [
            {
              id: "INTERACT_elevator_1f",
              nodeName: "INTERACT_elevator_1f",
              label: "Elevator 1f",
              position: [10, 0, 5],
              worldPosition: new THREE.Vector3(10, 0, 5),
              object: new THREE.Object3D(),
            },
            {
              id: "INTERACT_elevator_2f",
              nodeName: "INTERACT_elevator_2f",
              label: "Elevator 2f",
              position: [10, 4.2, 5],
              worldPosition: new THREE.Vector3(10, 4.2, 5),
              object: new THREE.Object3D(),
            },
            {
              id: "INTERACT_elevator_3f",
              nodeName: "INTERACT_elevator_3f",
              label: "Elevator 3f",
              position: [10, 8.4, 5],
              worldPosition: new THREE.Vector3(10, 8.4, 5),
              object: new THREE.Object3D(),
            },
            {
              id: "INTERACT_elevator_4f",
              nodeName: "INTERACT_elevator_4f",
              label: "Elevator 4f",
              position: [10, 12.6, 5],
              worldPosition: new THREE.Vector3(10, 12.6, 5),
              object: new THREE.Object3D(),
            },
          ],
        });
        capturedOptions?.onNearbyInteractChange?.("INTERACT_elevator_2f");
      });

      // Press [E] to open elevator selector
      await act(async () => {
        window.dispatchEvent(new KeyboardEvent("keydown", { key: "e", bubbles: true }));
      });

      expect(exitPointerLockSpy).toHaveBeenCalledTimes(1);
      const selector = container.querySelector('[data-testid="elevator-floor-selector"]');
      expect(selector).not.toBeNull();

      const btn1F = container.querySelector(
        '[data-testid="elevator-floor-btn-1F"]',
      ) as HTMLButtonElement | null;
      const btn2F = container.querySelector(
        '[data-testid="elevator-floor-btn-2F"]',
      ) as HTMLButtonElement | null;
      const btn3F = container.querySelector(
        '[data-testid="elevator-floor-btn-3F"]',
      ) as HTMLButtonElement | null;
      const btn4F = container.querySelector(
        '[data-testid="elevator-floor-btn-4F"]',
      ) as HTMLButtonElement | null;

      expect(btn1F).not.toBeNull();
      expect(btn2F).not.toBeNull();
      expect(btn3F).not.toBeNull();
      expect(btn4F).not.toBeNull();

      expect(btn2F?.getAttribute("data-current")).toBe("true");
      expect(btn2F?.getAttribute("aria-current")).toBe("true");
      expect(btn4F?.getAttribute("data-current")).toBe("false");

      // Select 4F -> dispatches requestTeleport and closes panel
      await act(async () => {
        btn4F?.click();
      });

      expect(teleportToSpy).toHaveBeenCalledWith([10, 12.6, 5]);
      expect(container.querySelector('[data-testid="game-hud-interact-panel"]')).toBeNull();
    });

    it("maintains strict Three.js / React boundary separation", () => {
      const gameHudSrc = fs.readFileSync(
        path.resolve(__dirname, "../GameHUD.tsx"),
        "utf8",
      );
      expect(gameHudSrc).not.toMatch(/\bfrom\s+["']three["']/);

      const engineDir = path.resolve(__dirname, "../../../engine");
      for (const file of [
        "LightingEnvironment.ts",
        "SceneManager.ts",
        "PlayerController.ts",
        "PostProcessing.ts",
      ]) {
        const src = fs.readFileSync(path.join(engineDir, file), "utf8");
        expect(src).not.toMatch(
          /\bfrom\s+["'](?:react|react-dom|next(?:\/[^"']*)?|zustand(?:\/[^"']*)?)["']/,
        );
      }
    });
  });

  describe("TASK-043: Aerial Overview Mode (Key O) & GameHUD Overview Toggle", () => {
    it("toggles between walk and overview via key O, clamps OrbitControls Y >= 1, and restores exact walk pose on return", () => {
      const container = document.createElement("div");
      const domElement = document.createElement("canvas");
      const scene = new THREE.Scene();
      const camera = new THREE.PerspectiveCamera(50, 1.5, 0.1, 2000);
      const { renderer, pmremGenerator, roomEnvironment } = createLightingFixtures();
      const lightingEnvironment = new LightingEnvironment({
        scene,
        renderer,
        pmremGenerator,
        roomEnvironment,
      });

      const rendererSetup = {
        renderer,
        domElement,
        isContextLost: false,
        getSize: () => ({ width: 800, height: 600 }),
        getEffectivePixelRatio: () => 1,
        resize: () => ({ width: 800, height: 600 }),
        dispose: vi.fn(),
      } as unknown as RendererSetup;

      const postProcessing = {
        setSize: vi.fn(),
        render: vi.fn(),
        setBloomEnabled: vi.fn(),
        setEnabled: vi.fn(),
        dispose: vi.fn(),
      } as unknown as PostProcessing;

      const controls = {
        enabled: true,
        enableDamping: true,
        dampingFactor: 0.05,
        enableRotate: true,
        enableZoom: true,
        enablePan: true,
        minDistance: 1,
        maxDistance: 500,
        maxPolarAngle: Math.PI,
        target: new THREE.Vector3(),
        update: vi.fn(),
        dispose: vi.fn(),
      } as unknown as OrbitControls;

      const playerController = new PlayerController({
        scene,
        camera,
        domElement,
        avatarAsset: { scene: new THREE.Group(), animations: [] },
      });
      // Spawn at origin, then move player to a distinct non-spawn pose
      playerController.spawnAt([0, 0, 0], 0);
      playerController.restorePose([18.5, 3.9, -12.25], 1.25, -0.35, "third-person");

      const exitPointerLockSpy = vi.spyOn(playerController, "exitPointerLock");
      const clearInputStateSpy = vi.spyOn(playerController, "clearInputState");
      const spawnAtSpy = vi.spyOn(playerController, "spawnAt");
      const onViewModeChange = vi.fn();

      const assetLoader = {
        load: vi.fn(),
        abortPendingLoads: vi.fn(),
        detectKtx2Support: vi.fn(),
        dispose: vi.fn(),
      } as unknown as AssetLoader;

      const manager = new SceneManager({
        container,
        autoStart: false,
        scene,
        camera,
        rendererSetup,
        assetLoader,
        lightingEnvironment,
        postProcessing,
        controls,
        playerController,
        onViewModeChange,
      });

      expect(manager.getViewMode()).toBe("walk");
      expect(controls.enabled).toBe(false);

      // Press 'O' to enter Aerial Overview mode
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "o", code: "KeyO", bubbles: true }));

      expect(manager.getViewMode()).toBe("overview");
      expect(onViewModeChange).toHaveBeenLastCalledWith("overview");
      expect(exitPointerLockSpy).toHaveBeenCalled();
      expect(clearInputStateSpy).toHaveBeenCalled();
      expect(controls.enabled).toBe(true);
      expect(camera.position.y).toBeGreaterThanOrEqual(1);

      // Simulate OrbitControls update pushing camera below Y = 1 during a frame
      controls.update = vi.fn(() => {
        camera.position.y = -4;
        return true;
      });
      (manager as unknown as { running: boolean }).running = true;
      (manager as unknown as { handleFrame: (ts: number) => void }).handleFrame(16);
      expect(camera.position.y).toBeGreaterThanOrEqual(1);

      // Press 'O' again to return to Walk Mode at exact saved pose
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "O", code: "KeyO", bubbles: true }));

      expect(manager.getViewMode()).toBe("walk");
      expect(onViewModeChange).toHaveBeenLastCalledWith("walk");
      expect(controls.enabled).toBe(false);
      expect(spawnAtSpy).not.toHaveBeenCalled();

      const restoredPos = playerController.getPosition();
      expect(restoredPos.x).toBeCloseTo(18.5, 4);
      expect(restoredPos.y).toBeCloseTo(3.9, 4);
      expect(restoredPos.z).toBeCloseTo(-12.25, 4);
      expect(playerController.getYaw()).toBeCloseTo(1.25, 4);
      expect(playerController.getPitch()).toBeCloseTo(-0.35, 4);
      expect(playerController.getCameraMode()).toBe("third-person");

      manager.dispose();
    });

    it("renders GameHUD Overview button, hides reticle/prompt in overview mode, and dispatches viewer:toggle-overview", async () => {
      useViewerStore.getState().reset();
      useViewerStore.getState().setInteractPoints([
        {
          id: "INTERACT_lobby_g",
          nodeName: "INTERACT_lobby_g",
          label: "Lobby G",
          position: [1, 0, 1],
        },
      ]);
      useViewerStore.getState().setNearbyInteractId("INTERACT_lobby_g");

      const container = document.createElement("div");
      document.body.appendChild(container);
      const root = createRoot(container);

      await act(async () => {
        root.render(
          React.createElement(GameHUD, {
            locationName: "F-Ville 3",
            scenes: [makeSceneDto()],
            activeSceneId: "scene-fville3",
            onSelectScene: vi.fn(),
          }),
        );
      });

      const toggleBtn = container.querySelector(
        '[data-testid="game-hud-overview-toggle"]',
      ) as HTMLButtonElement | null;
      expect(toggleBtn).not.toBeNull();
      expect(toggleBtn?.textContent).toContain("Overview [O]");
      expect(container.querySelector('[data-testid="game-hud-controls-hint"]')?.textContent).toContain(
        "Overview",
      );
      expect(container.querySelector('[data-testid="game-hud-reticle"]')).not.toBeNull();
      expect(container.querySelector('[data-testid="game-hud-interact-prompt"]')).not.toBeNull();

      const toggleDispatched = vi.fn();
      window.addEventListener(VIEWER_TOGGLE_OVERVIEW_EVENT, toggleDispatched);
      await act(async () => {
        toggleBtn?.click();
      });
      expect(toggleDispatched).toHaveBeenCalledTimes(1);
      window.removeEventListener(VIEWER_TOGGLE_OVERVIEW_EVENT, toggleDispatched);

      await act(async () => {
        window.dispatchEvent(
          new CustomEvent(VIEWER_VIEW_MODE_CHANGE_EVENT, { detail: { mode: "overview" } }),
        );
      });

      expect(toggleBtn?.textContent).toContain("Walk [O]");
      expect(container.querySelector('[data-testid="game-hud-reticle"]')).toBeNull();
      expect(container.querySelector('[data-testid="game-hud-interact-prompt"]')).toBeNull();

      await act(async () => {
        root.unmount();
      });
    });
  });
});
