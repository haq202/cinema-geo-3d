import fs from "node:fs";
import path from "node:path";
import * as THREE from "three";
import { MeshBVH } from "three-mesh-bvh";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_MAX_GLB_BYTES } from "@/lib/api";
import {
  CAPSULE_HEIGHT,
  CAPSULE_RADIUS,
  DEFAULT_AVATAR_URL,
  MAX_STEP_UP_HEIGHT,
  MIN_COLLISION_SUBSTEPS,
  PLAYER_EYE_HEIGHT,
  PlayerController,
  type CameraMode,
  type PlayerRespawnEventDetail,
} from "@/engine/PlayerController";
import type { ParsedInteractPoint } from "@/engine/SceneNodeParser";

function createTestHarness(options: {
  initialMode?: CameraMode;
  avatarUrl?: string;
  onPointerLockChange?: (locked: boolean) => void;
  onCameraModeChange?: (mode: CameraMode) => void;
  onNearbyInteractChange?: (id: string | null) => void;
} = {}) {
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.05, 1000);
  const domElement = document.createElement("canvas");
  document.body.appendChild(domElement);

  const controller = new PlayerController({
    scene,
    camera,
    domElement,
    initialMode: options.initialMode,
    avatarUrl: options.avatarUrl,
    onPointerLockChange: options.onPointerLockChange,
    onCameraModeChange: options.onCameraModeChange,
    onNearbyInteractChange: options.onNearbyInteractChange,
  });

  return { scene, camera, domElement, controller };
}

function makeFloorMesh(width = 40, depth = 40, yTop = 0): THREE.Mesh {
  const mesh = new THREE.Mesh(
    new THREE.BoxGeometry(width, 1, depth),
    new THREE.MeshBasicMaterial(),
  );
  mesh.name = "COLLIDER_Floor";
  mesh.position.set(0, yTop - 0.5, 0);
  mesh.updateMatrixWorld(true);
  return mesh;
}

function makeWallMesh(
  centerX: number,
  centerZ: number,
  sizeX: number,
  sizeY: number,
  sizeZ: number,
): THREE.Mesh {
  const mesh = new THREE.Mesh(
    new THREE.BoxGeometry(sizeX, sizeY, sizeZ),
    new THREE.MeshBasicMaterial(),
  );
  mesh.name = "COLLIDER_Wall";
  mesh.position.set(centerX, sizeY * 0.5, centerZ);
  mesh.updateMatrixWorld(true);
  return mesh;
}

function makeInteractPoint(
  id: string,
  x: number,
  y: number,
  z: number,
): ParsedInteractPoint {
  const object = new THREE.Object3D();
  object.name = id;
  object.position.set(x, y, z);
  object.updateMatrixWorld(true);
  return {
    id,
    nodeName: id,
    label: id,
    position: [x, y, z],
    worldPosition: new THREE.Vector3(x, y, z),
    object,
  };
}

function stepFrames(controller: PlayerController, frames: number, dt = 1 / 60): void {
  for (let i = 0; i < frames; i += 1) {
    controller.update(dt);
  }
}

function createMouseMoveEvent(movementX: number, movementY: number): MouseEvent {
  const event = new MouseEvent("mousemove", { bubbles: true });
  Object.defineProperty(event, "movementX", { value: movementX });
  Object.defineProperty(event, "movementY", { value: movementY });
  return event;
}

describe("PlayerController", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    document.body.innerHTML = "";
    Object.defineProperty(document, "pointerLockElement", {
      configurable: true,
      value: null,
    });
  });

  it("builds static MeshBVH from world-transformed colliders and disposes previous BVH on switch and dispose()", () => {
    const { controller, domElement } = createTestHarness();

    const parent = new THREE.Group();
    parent.position.set(10, 0, -5);
    const meshA = new THREE.Mesh(
      new THREE.BoxGeometry(4, 1, 4),
      new THREE.MeshBasicMaterial(),
    );
    meshA.position.set(0, -0.5, 0);
    parent.add(meshA);
    parent.updateMatrixWorld(true);

    controller.setColliders([meshA]);
    const geomA = controller.getColliderGeometry();
    const bvhA = controller.getBoundsTree();
    expect(geomA).not.toBeNull();
    expect(bvhA).toBeInstanceOf(MeshBVH);
    expect(geomA?.boundsTree).toBe(bvhA);

    const bbox = new THREE.Box3();
    bvhA!.getBoundingBox(bbox);
    expect(bbox.min.x).toBeCloseTo(8, 4);
    expect(bbox.max.x).toBeCloseTo(12, 4);
    expect(bbox.min.z).toBeCloseTo(-7, 4);
    expect(bbox.max.z).toBeCloseTo(-3, 4);

    const disposeGeomASpy = vi.spyOn(geomA!, "dispose");

    // Switching scenes disposes old BVH and geometry before building new one
    const meshB = makeFloorMesh(10, 10, 0);
    controller.setColliders([meshB]);
    expect(disposeGeomASpy).toHaveBeenCalledTimes(1);
    expect(geomA?.boundsTree).toBeUndefined();

    const geomB = controller.getColliderGeometry();
    expect(geomB).not.toBe(geomA);
    const disposeGeomBSpy = vi.spyOn(geomB!, "dispose");

    controller.dispose();
    expect(disposeGeomBSpy).toHaveBeenCalledTimes(1);
    expect(controller.getBoundsTree()).toBeNull();
    expect(controller.getColliderGeometry()).toBeNull();
    expect(controller.isDisposed).toBe(true);
    domElement.remove();
  });

  it("enforces Capsule Collider (1.75m x 0.35m) gravity landing without floor fall-through", () => {
    const { controller, camera } = createTestHarness();
    expect(controller.capsuleHeight).toBe(CAPSULE_HEIGHT);
    expect(controller.capsuleRadius).toBe(CAPSULE_RADIUS);
    expect(CAPSULE_HEIGHT).toBe(1.75);
    expect(CAPSULE_RADIUS).toBe(0.35);

    controller.setColliders([makeFloorMesh(40, 40, 0)]);
    controller.spawnAt([0, 4.0, 0], 0);
    expect(controller.isGrounded).toBe(false);

    // Simulate ~1.5s of gravity
    stepFrames(controller, 90, 1 / 60);

    expect(controller.isGrounded).toBe(true);
    expect(controller.getPosition().y).toBeCloseTo(0, 2);
    expect(camera.position.y).toBeCloseTo(PLAYER_EYE_HEIGHT, 2);

    controller.dispose();
  });

  it("traverses walkable slopes smoothly up and down", () => {
    const { controller } = createTestHarness();

    const floor = makeFloorMesh(40, 40, 0);
    // Walkable ~16.7 degree ramp rising along -Z (forward when yaw = 0)
    const rampGeom = new THREE.BoxGeometry(6, 0.4, 10);
    const ramp = new THREE.Mesh(rampGeom, new THREE.MeshBasicMaterial());
    ramp.rotation.x = 0.28; // ~16 deg slope rising toward -Z
    ramp.position.set(0, 1.2, -7);
    ramp.updateMatrixWorld(true);

    controller.setColliders([floor, ramp]);
    controller.spawnAt([0, 0, 0], 0);
    expect(controller.isGrounded).toBe(true);

    // Walk forward up the ramp
    window.dispatchEvent(new KeyboardEvent("keydown", { code: "KeyW" }));
    stepFrames(controller, 100, 1 / 60);
    window.dispatchEvent(new KeyboardEvent("keyup", { code: "KeyW" }));

    const peakPos = controller.getPosition();
    expect(peakPos.z).toBeLessThan(-4);
    expect(peakPos.y).toBeGreaterThan(0.5);
    expect(controller.isGrounded).toBe(true);

    // Walk backward down the ramp while sticking to the slope
    window.dispatchEvent(new KeyboardEvent("keydown", { code: "KeyS" }));
    stepFrames(controller, 40, 1 / 60);
    window.dispatchEvent(new KeyboardEvent("keyup", { code: "KeyS" }));

    const descendedPos = controller.getPosition();
    expect(descendedPos.z).toBeGreaterThan(peakPos.z);
    expect(descendedPos.y).toBeLessThan(peakPos.y);
    expect(controller.isGrounded).toBe(true);

    controller.dispose();
  });

  it("blocks horizontal penetration through vertical walls", () => {
    const { controller } = createTestHarness();
    const floor = makeFloorMesh(40, 40, 0);
    // Vertical wall spanning z = -10..10 at x = [2.0, 3.0]
    const wall = makeWallMesh(2.5, 0, 1.0, 4.0, 20.0);

    controller.setColliders([floor, wall]);
    // yaw = -PI/2 faces +X toward the wall
    controller.spawnAt([0, 0, 0], -Math.PI / 2);

    window.dispatchEvent(new KeyboardEvent("keydown", { code: "KeyW" }));
    stepFrames(controller, 120, 1 / 60);
    window.dispatchEvent(new KeyboardEvent("keyup", { code: "KeyW" }));

    const pos = controller.getPosition();
    expect(pos.x).toBeLessThanOrEqual(2.0 - CAPSULE_RADIUS + 0.02);
    expect(pos.x).toBeGreaterThan(1.4);

    controller.dispose();
  });

  it("moves relative to camera yaw with WASD and boosts speed with Shift", () => {
    const { controller } = createTestHarness();
    controller.setColliders([makeFloorMesh(80, 80, 0)]);

    // Face -X (yaw = +PI/2)
    controller.spawnAt([0, 0, 0], Math.PI / 2);
    window.dispatchEvent(new KeyboardEvent("keydown", { code: "KeyW" }));
    stepFrames(controller, 30, 1 / 60);
    window.dispatchEvent(new KeyboardEvent("keyup", { code: "KeyW" }));

    const afterWalk = controller.getPosition();
    expect(afterWalk.x).toBeLessThan(-1.5);
    expect(Math.abs(afterWalk.z)).toBeLessThan(0.05);
    const walkDistance = Math.abs(afterWalk.x);

    // Strafe right (KeyD) when facing -X moves toward -Z
    window.dispatchEvent(new KeyboardEvent("keydown", { code: "KeyD" }));
    stepFrames(controller, 30, 1 / 60);
    window.dispatchEvent(new KeyboardEvent("keyup", { code: "KeyD" }));
    expect(controller.getPosition().z).toBeLessThan(-1.5);

    // Sprint (Shift + W) from origin covers significantly more distance than walk
    controller.spawnAt([0, 0, 0], Math.PI / 2);
    window.dispatchEvent(new KeyboardEvent("keydown", { code: "ShiftLeft" }));
    window.dispatchEvent(new KeyboardEvent("keydown", { code: "KeyW" }));
    stepFrames(controller, 30, 1 / 60);
    window.dispatchEvent(new KeyboardEvent("keyup", { code: "KeyW" }));
    window.dispatchEvent(new KeyboardEvent("keyup", { code: "ShiftLeft" }));

    const sprintDistance = Math.abs(controller.getPosition().x);
    expect(sprintDistance).toBeGreaterThan(walkDistance * 1.5);

    controller.dispose();
  });

  it("jumps with Space only when grounded and ignores mid-air jump presses", () => {
    const { controller } = createTestHarness();
    controller.setColliders([makeFloorMesh(40, 40, 0)]);
    controller.spawnAt([0, 0, 0], 0);
    expect(controller.isGrounded).toBe(true);

    // Grounded jump succeeds
    window.dispatchEvent(new KeyboardEvent("keydown", { code: "Space" }));
    stepFrames(controller, 10, 1 / 60);
    window.dispatchEvent(new KeyboardEvent("keyup", { code: "Space" }));

    const midAirY = controller.getPosition().y;
    expect(midAirY).toBeGreaterThan(0.3);
    expect(controller.isGrounded).toBe(false);

    // Mid-air Space press does not prevent falling back to ground
    window.dispatchEvent(new KeyboardEvent("keydown", { code: "Space" }));
    stepFrames(controller, 60, 1 / 60);
    window.dispatchEvent(new KeyboardEvent("keyup", { code: "Space" }));

    expect(controller.isGrounded).toBe(true);
    expect(controller.getPosition().y).toBeCloseTo(0, 2);

    controller.dispose();
  });

  it("handles Pointer Lock request, mousemove look clamping, and Esc / exitPointerLock transitions", () => {
    const lockEvents: boolean[] = [];
    const { controller, domElement, camera } = createTestHarness({
      onPointerLockChange: (locked) => lockEvents.push(locked),
    });

    const requestLockMock = vi.fn(async () => {
      Object.defineProperty(document, "pointerLockElement", {
        configurable: true,
        value: domElement,
      });
      document.dispatchEvent(new Event("pointerlockchange"));
    });
    domElement.requestPointerLock = requestLockMock;

    const exitLockMock = vi.fn(() => {
      Object.defineProperty(document, "pointerLockElement", {
        configurable: true,
        value: null,
      });
      document.dispatchEvent(new Event("pointerlockchange"));
    });
    Object.defineProperty(document, "exitPointerLock", {
      configurable: true,
      value: exitLockMock,
    });

    // Unlocked mousemove is ignored
    document.dispatchEvent(createMouseMoveEvent(100, 50));
    expect(controller.getYaw()).toBe(0);
    expect(controller.getPitch()).toBe(0);

    // Click requests pointer lock and fires callback
    domElement.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(requestLockMock).toHaveBeenCalledTimes(1);
    expect(controller.isPointerLocked).toBe(true);
    expect(lockEvents).toEqual([true]);

    // Locked mousemove rotates yaw and clamps pitch
    document.dispatchEvent(createMouseMoveEvent(100, -5000));
    expect(controller.getYaw()).toBeLessThan(0);
    expect(controller.getPitch()).toBeCloseTo(Math.PI / 2 - 0.05, 5);
    expect(camera.rotation.order).toBe("YXZ");

    // Exit pointer lock cleanly updates state and emits false
    controller.exitPointerLock();
    expect(exitLockMock).toHaveBeenCalledTimes(1);
    expect(controller.isPointerLocked).toBe(false);
    expect(lockEvents).toEqual([true, false]);

    controller.dispose();
  });

  it("toggles 1P <-> 3P on V key, renders/occludes avatar camera, and disposes avatar VRAM resources", () => {
    const modeEvents: CameraMode[] = [];
    const { controller, scene, camera } = createTestHarness({
      onCameraModeChange: (mode) => modeEvents.push(mode),
    });

    // Back wall behind player at z = +2.0 (player faces -Z at z = 0)
    const floor = makeFloorMesh(40, 40, 0);
    const backWall = makeWallMesh(0, 2.5, 10, 4, 1.0);
    controller.setColliders([floor, backWall]);
    controller.spawnAt([0, 0, 0], 0);

    const avatar = controller.getAvatarRoot();
    expect(scene.children).toContain(avatar);
    expect(controller.getCameraMode()).toBe("first-person");
    expect(avatar.visible).toBe(false);
    expect(camera.position.z).toBeCloseTo(0, 4);

    // Collect geometry & material dispose spies from procedural avatar
    const disposeSpies: Array<ReturnType<typeof vi.spyOn>> = [];
    avatar.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      if (mesh.isMesh) {
        disposeSpies.push(vi.spyOn(mesh.geometry, "dispose"));
        const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
        for (const mat of mats) {
          disposeSpies.push(vi.spyOn(mat, "dispose"));
        }
      }
    });
    expect(disposeSpies.length).toBeGreaterThan(0);

    // Toggle to Third-Person via V key
    window.dispatchEvent(new KeyboardEvent("keydown", { code: "KeyV" }));
    expect(controller.getCameraMode()).toBe("third-person");
    expect(modeEvents).toEqual(["third-person"]);
    expect(avatar.visible).toBe(true);
    // Camera pulled behind avatar, clamped in front of backWall (front face at z = 2.0)
    expect(camera.position.z).toBeGreaterThan(0.3);
    expect(camera.position.z).toBeLessThan(2.0);

    // Toggle back to First-Person
    window.dispatchEvent(new KeyboardEvent("keydown", { code: "KeyV" }));
    expect(controller.getCameraMode()).toBe("first-person");
    expect(modeEvents).toEqual(["third-person", "first-person"]);
    expect(avatar.visible).toBe(false);
    expect(camera.position.z).toBeCloseTo(0, 4);

    // Dispose tears down avatar geometries, materials, mixer, and detaches from scene
    const mixerStopSpy = vi.spyOn(controller.getAnimationMixer(), "stopAllAction");
    controller.dispose();
    expect(mixerStopSpy).toHaveBeenCalledTimes(1);
    expect(scene.children).not.toContain(avatar);
    for (const spy of disposeSpies) {
      expect(spy).toHaveBeenCalledTimes(1);
    }
  });

  it("detects INTERACT_* points within 2.5m (preferring reticle alignment) with change-only emissions and supports teleportTo()", () => {
    const nearbyEvents: Array<string | null> = [];
    const { controller } = createTestHarness({
      onNearbyInteractChange: (id) => nearbyEvents.push(id),
    });

    controller.setColliders([makeFloorMesh(80, 80, 0)]);
    const ptA = makeInteractPoint("INTERACT_lobby", 0, 1.6, -2.0); // 2.0m in front (-Z)
    const ptB = makeInteractPoint("INTERACT_side", 1.5, 1.6, 0); // 1.5m to the right (+X)
    const ptFar = makeInteractPoint("INTERACT_bridge", 20, 1.6, 0);
    controller.setInteractPoints([ptA, ptB, ptFar]);

    // Spawn facing -Z (yaw = 0): reticle points straight at INTERACT_lobby within 2.5m
    controller.spawnAt([0, 0, 0], 0);
    expect(nearbyEvents).toEqual(["INTERACT_lobby"]);

    // Repeated frames while standing still must NOT re-emit the same ID
    stepFrames(controller, 20, 1 / 60);
    expect(nearbyEvents).toEqual(["INTERACT_lobby"]);

    // Teleporting away clears nearby interact ID
    controller.teleportTo([10, 0, 10], 0);
    expect(controller.getPosition().toArray()).toEqual([10, 0, 10]);
    expect(nearbyEvents).toEqual(["INTERACT_lobby", null]);

    // Teleporting to far point (20, 1.6, 0) snaps feet to floor y=0 and detects INTERACT_bridge
    controller.teleportTo(ptFar.worldPosition, Math.PI);
    expect(controller.getPosition().x).toBeCloseTo(20, 4);
    expect(controller.getPosition().y).toBeCloseTo(0, 4);
    expect(controller.getYaw()).toBeCloseTo(Math.PI, 4);
    expect(nearbyEvents).toEqual(["INTERACT_lobby", null, "INTERACT_bridge"]);

    controller.dispose();
  });

  it("loads default /models/pochacco-avatar.glb, crossFades Idle/Walk/Run by speed, toggles 1P/3P visibility, and disposes GLB resources", async () => {
    const glbPath = path.resolve(__dirname, "../../../public/models/pochacco-avatar.glb");
    const glbBytes = new Uint8Array(fs.readFileSync(glbPath));
    const arrayBuffer = new ArrayBuffer(glbBytes.byteLength);
    new Uint8Array(arrayBuffer).set(glbBytes);

    const fetchSpy = vi.fn(async (input: RequestInfo | URL) => {
      expect(String(input)).toBe(DEFAULT_AVATAR_URL);
      return new Response(arrayBuffer, { status: 200 });
    });
    vi.stubGlobal("fetch", fetchSpy);

    const { controller, scene } = createTestHarness({ initialMode: "third-person" });
    controller.setColliders([makeFloorMesh(80, 80, 0)]);
    controller.spawnAt([0, 0, 0], 0);

    // Wait for default Pochacco GLB to finish loading and swap in
    await controller.whenAvatarLoaded();

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const avatarRoot = controller.getAvatarRoot();
    expect(scene.children).toContain(avatarRoot);
    expect(avatarRoot.visible).toBe(true);
    expect(avatarRoot.getObjectByName("PochaccoRoot")).toBeDefined();
    expect(avatarRoot.getObjectByName("Nose")?.position.z).toBeLessThan(0);

    const glbBox = new THREE.Box3().setFromObject(avatarRoot);
    expect(glbBox.min.y).toBeCloseTo(0, 2);
    expect(glbBox.max.y - glbBox.min.y).toBeCloseTo(1.35, 2);

    // First-person hides avatar mesh; Third-person reveals it
    controller.setCameraMode("first-person");
    expect(avatarRoot.visible).toBe(false);
    controller.setCameraMode("third-person");
    expect(avatarRoot.visible).toBe(true);

    // Spy on AnimationAction.crossFadeTo via controller actions
    const {
      idle: idleAction,
      walk: walkAction,
      run: runAction,
    } = controller.getAvatarActions();
    expect(idleAction.getClip().name).toBe("Idle");
    expect(walkAction.getClip().name).toBe("Walk");
    expect(runAction.getClip().name).toBe("Run");

    const idleCrossFadeSpy = vi.spyOn(idleAction, "crossFadeTo");
    const walkCrossFadeSpy = vi.spyOn(walkAction, "crossFadeTo");
    const runCrossFadeSpy = vi.spyOn(runAction, "crossFadeTo");

    expect(controller.getAvatarAnimationState()).toBe("idle");

    // Walk with W
    window.dispatchEvent(new KeyboardEvent("keydown", { code: "KeyW" }));
    stepFrames(controller, 10, 1 / 60);
    expect(controller.getAvatarAnimationState()).toBe("walk");
    expect(idleCrossFadeSpy).toHaveBeenCalledWith(walkAction, expect.any(Number), false);

    // Sprint with Shift + W -> crossFades Walk -> Run
    window.dispatchEvent(new KeyboardEvent("keydown", { code: "ShiftLeft" }));
    stepFrames(controller, 10, 1 / 60);
    expect(controller.getAvatarAnimationState()).toBe("run");
    expect(walkCrossFadeSpy).toHaveBeenCalledWith(runAction, expect.any(Number), false);

    // Stop moving -> crossFades Run -> Idle
    window.dispatchEvent(new KeyboardEvent("keyup", { code: "KeyW" }));
    window.dispatchEvent(new KeyboardEvent("keyup", { code: "ShiftLeft" }));
    stepFrames(controller, 10, 1 / 60);
    expect(controller.getAvatarAnimationState()).toBe("idle");
    expect(runCrossFadeSpy).toHaveBeenCalledWith(idleAction, expect.any(Number), false);

    // Dispose tears down all GLB geometries & materials
    const disposeSpies: Array<ReturnType<typeof vi.spyOn>> = [];
    avatarRoot.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      if (mesh.isMesh) {
        disposeSpies.push(vi.spyOn(mesh.geometry, "dispose"));
        const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
        for (const mat of mats) {
          disposeSpies.push(vi.spyOn(mat, "dispose"));
        }
      }
    });
    expect(disposeSpies.length).toBeGreaterThan(0);

    controller.dispose();
    expect(scene.children).not.toContain(avatarRoot);
    for (const spy of disposeSpies) {
      expect(spy).toHaveBeenCalledTimes(1);
    }
    vi.unstubAllGlobals();
  });

  it("retains procedural fallback avatar and animates cleanly when default GLB load fails", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("Not Found", { status: 404 })),
    );

    const { controller } = createTestHarness({ initialMode: "third-person" });
    controller.setColliders([makeFloorMesh(40, 40, 0)]);
    controller.spawnAt([0, 0, 0], 0);

    await controller.whenAvatarLoaded();

    const avatarRoot = controller.getAvatarRoot();
    expect(avatarRoot.getObjectByName("ProceduralAvatar")).toBeDefined();
    expect(controller.getAvatarAnimationState()).toBe("idle");

    window.dispatchEvent(new KeyboardEvent("keydown", { code: "KeyW" }));
    stepFrames(controller, 5, 1 / 60);
    expect(controller.getAvatarAnimationState()).toBe("walk");

    window.dispatchEvent(new KeyboardEvent("keydown", { code: "ShiftLeft" }));
    stepFrames(controller, 5, 1 / 60);
    expect(controller.getAvatarAnimationState()).toBe("run");

    window.dispatchEvent(new KeyboardEvent("keyup", { code: "KeyW" }));
    window.dispatchEvent(new KeyboardEvent("keyup", { code: "ShiftLeft" }));
    controller.dispose();
    vi.unstubAllGlobals();
  });

  it("retains procedural fallback avatar and animates cleanly when GLB returns invalid bytes", async () => {
    const invalidBytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x00, 0x01, 0x02, 0x03]);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(invalidBytes, { status: 200 })),
    );

    const { controller } = createTestHarness({ initialMode: "third-person" });
    controller.setColliders([makeFloorMesh(40, 40, 0)]);
    controller.spawnAt([0, 0, 0], 0);

    await controller.whenAvatarLoaded();

    const avatarRoot = controller.getAvatarRoot();
    expect(avatarRoot.getObjectByName("ProceduralAvatar")).toBeDefined();
    expect(controller.getAvatarAnimationState()).toBe("idle");

    window.dispatchEvent(new KeyboardEvent("keydown", { code: "KeyW" }));
    stepFrames(controller, 5, 1 / 60);
    expect(controller.getAvatarAnimationState()).toBe("walk");

    window.dispatchEvent(new KeyboardEvent("keyup", { code: "KeyW" }));
    controller.dispose();
    vi.unstubAllGlobals();
  });

  it("rejects unsafe avatar URLs without calling fetch and retains procedural fallback", async () => {
    const unsafeUrls = [
      "https://evil.example/avatar.glb",
      "//evil.example/avatar.glb",
      "/models/../secret.glb",
      "/models/%2e%2e/secret.glb",
      "/models/..%2fsecret.glb",
      "/%5c/evil.example",
      "/%2f/evil.example",
      "/models/%00/avatar.glb",
      "/models/%E0%A4%A/avatar.glb",
      "javascript:alert(1)",
    ];

    for (const unsafeUrl of unsafeUrls) {
      const fetchSpy = vi.fn();
      vi.stubGlobal("fetch", fetchSpy);

      const { controller } = createTestHarness({
        initialMode: "third-person",
        avatarUrl: unsafeUrl,
      });
      await controller.whenAvatarLoaded();

      expect(fetchSpy).not.toHaveBeenCalled();
      expect(controller.getAvatarRoot().getObjectByName("ProceduralAvatar")).toBeDefined();
      controller.dispose();
      vi.unstubAllGlobals();
    }
  });

  it("rejects oversized Content-Length and cancels oversized streaming avatar responses without calling arrayBuffer()", async () => {
    const oversizedBytes = DEFAULT_MAX_GLB_BYTES + 1;
    const arrayBufferSpy = vi.fn();
    const cancelSpy = vi.fn(async () => undefined);

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        headers: new Headers({ "content-length": String(oversizedBytes) }),
        body: { cancel: cancelSpy, getReader: vi.fn() },
        arrayBuffer: arrayBufferSpy,
      })),
    );

    const { controller } = createTestHarness({
      initialMode: "third-person",
      avatarUrl: DEFAULT_AVATAR_URL,
    });
    await controller.whenAvatarLoaded();

    expect(arrayBufferSpy).not.toHaveBeenCalled();
    expect(cancelSpy).toHaveBeenCalled();
    expect(controller.getAvatarRoot().getObjectByName("ProceduralAvatar")).toBeDefined();
    controller.dispose();
    vi.unstubAllGlobals();

    const streamCancelSpy = vi.fn(async () => undefined);
    const releaseLockSpy = vi.fn();
    let reads = 0;
    const chunkSize = Math.ceil((DEFAULT_MAX_GLB_BYTES + 1024) / 2);
    let capturedSignal: AbortSignal | null | undefined;

    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init?: RequestInit) => {
        capturedSignal = init?.signal;
        return {
          ok: true,
          headers: new Headers(),
          arrayBuffer: arrayBufferSpy,
          body: {
            getReader: () => ({
              read: async () => {
                reads += 1;
                if (reads <= 2) {
                  return { done: false, value: new Uint8Array(chunkSize) };
                }
                return { done: true, value: undefined };
              },
              cancel: streamCancelSpy,
              releaseLock: releaseLockSpy,
            }),
          },
        };
      }),
    );

    const { controller: streamController } = createTestHarness({
      initialMode: "third-person",
      avatarUrl: DEFAULT_AVATAR_URL,
    });
    await streamController.whenAvatarLoaded();

    expect(arrayBufferSpy).not.toHaveBeenCalled();
    expect(streamCancelSpy).toHaveBeenCalled();
    expect(releaseLockSpy).toHaveBeenCalled();
    expect(capturedSignal?.aborted).toBe(true);
    expect(streamController.getAvatarRoot().getObjectByName("ProceduralAvatar")).toBeDefined();
    streamController.dispose();
    vi.unstubAllGlobals();
  });

  it("builds static MeshBVH with nested parent updateWorldMatrix(true, false) and InstancedMesh expansion preventing obstacle clipping", () => {
    const { controller } = createTestHarness({ avatarUrl: undefined });
    const floor = makeFloorMesh(80, 80, 0);

    // Deliberately avoid calling updateMatrixWorld on parentGroup before setColliders
    const parentGroup = new THREE.Group();
    parentGroup.position.set(10, 0, -4);
    const childGroup = new THREE.Group();
    childGroup.position.set(-2, 0, 2);
    parentGroup.add(childGroup);

    const instancedColumns = new THREE.InstancedMesh(
      new THREE.BoxGeometry(1.0, 3.5, 1.0),
      new THREE.MeshBasicMaterial(),
      2,
    );
    instancedColumns.name = "InstancedColumns";
    const dummyMatrix = new THREE.Matrix4();
    // Instance 0 at local (0, 1.75, -3) -> world (8, 1.75, -5)
    dummyMatrix.makeTranslation(0, 1.75, -3);
    instancedColumns.setMatrixAt(0, dummyMatrix);
    // Instance 1 at local (6, 1.75, -3) -> world (14, 1.75, -5)
    dummyMatrix.makeTranslation(6, 1.75, -3);
    instancedColumns.setMatrixAt(1, dummyMatrix);
    childGroup.add(instancedColumns);

    const updateWorldSpy = vi.spyOn(instancedColumns, "updateWorldMatrix");
    controller.setColliders([floor, instancedColumns]);

    expect(updateWorldSpy).toHaveBeenCalledWith(true, false);
    const geom = controller.getColliderGeometry();
    expect(geom).not.toBeNull();
    expect(Object.keys(geom?.attributes ?? {})).toEqual(["position"]);
    expect((geom?.getAttribute("position") as THREE.BufferAttribute).array).toBeInstanceOf(
      Float32Array,
    );

    // Verify both world-transformed instances are in BVH bounds
    const bvhBox = new THREE.Box3();
    controller.getBoundsTree()!.getBoundingBox(bvhBox);
    expect(bvhBox.min.x).toBeLessThanOrEqual(-40);
    expect(bvhBox.max.y).toBeGreaterThanOrEqual(3.49);

    // Walk toward instance 0 at world (8, 1.75, -5), front face at z = -4.5
    controller.spawnAt([8, 0, -1], 0);
    window.dispatchEvent(new KeyboardEvent("keydown", { code: "KeyW" }));
    stepFrames(controller, 90, 1 / 60);
    window.dispatchEvent(new KeyboardEvent("keyup", { code: "KeyW" }));
    expect(controller.getPosition().z).toBeGreaterThanOrEqual(-4.5 + CAPSULE_RADIUS - 0.03);

    // Sprint toward instance 1 at world (14, 1.75, -5), front face at z = -4.5
    controller.spawnAt([14, 0, -1], 0);
    window.dispatchEvent(new KeyboardEvent("keydown", { code: "ShiftLeft" }));
    window.dispatchEvent(new KeyboardEvent("keydown", { code: "KeyW" }));
    stepFrames(controller, 90, 1 / 60);
    window.dispatchEvent(new KeyboardEvent("keyup", { code: "KeyW" }));
    window.dispatchEvent(new KeyboardEvent("keyup", { code: "ShiftLeft" }));
    expect(controller.getPosition().z).toBeGreaterThanOrEqual(-4.5 + CAPSULE_RADIUS - 0.03);

    controller.dispose();
  });

  it("prevents tunneling through a thin 0.2m wall and solid furniture while sprinting (Shift + W)", () => {
    expect(MIN_COLLISION_SUBSTEPS).toBeGreaterThanOrEqual(4);
    expect(MAX_STEP_UP_HEIGHT).toBe(0.35);

    const { controller } = createTestHarness({ avatarUrl: undefined });
    const floor = makeFloorMesh(80, 80, 0);

    // Thin 0.2m wall spanning x=[-6, 6] at z = -3.0 (front face z = -2.9, back face z = -3.1)
    const thinWall = makeWallMesh(0, -3.0, 12.0, 3.2, 0.2);
    // Solid desk furniture (2.0m x 0.8m x 1.0m) at x = 15, z = -3.0 (front face z = -2.5)
    const solidDesk = new THREE.Mesh(
      new THREE.BoxGeometry(2.0, 0.8, 1.0),
      new THREE.MeshBasicMaterial(),
    );
    solidDesk.name = "OfficeDesk";
    solidDesk.position.set(15, 0.4, -3.0);
    solidDesk.updateMatrixWorld(true);

    controller.setColliders([floor, thinWall, solidDesk]);

    // Sprint straight into thin 0.2m wall across both 60Hz frames and large 100ms frames
    controller.spawnAt([0, 0, 0], 0);
    window.dispatchEvent(new KeyboardEvent("keydown", { code: "ShiftLeft" }));
    window.dispatchEvent(new KeyboardEvent("keydown", { code: "KeyW" }));
    stepFrames(controller, 120, 1 / 60);
    stepFrames(controller, 30, 0.1);
    window.dispatchEvent(new KeyboardEvent("keyup", { code: "KeyW" }));
    window.dispatchEvent(new KeyboardEvent("keyup", { code: "ShiftLeft" }));

    const wallPos = controller.getPosition();
    expect(wallPos.z).toBeGreaterThanOrEqual(-2.9 + CAPSULE_RADIUS - 0.03);
    expect(wallPos.y).toBeCloseTo(0, 2);

    // Sprint straight into solid desk furniture
    controller.spawnAt([15, 0, 0], 0);
    window.dispatchEvent(new KeyboardEvent("keydown", { code: "ShiftLeft" }));
    window.dispatchEvent(new KeyboardEvent("keydown", { code: "KeyW" }));
    stepFrames(controller, 120, 1 / 60);
    stepFrames(controller, 20, 0.1);
    window.dispatchEvent(new KeyboardEvent("keyup", { code: "KeyW" }));
    window.dispatchEvent(new KeyboardEvent("keyup", { code: "ShiftLeft" }));

    const deskPos = controller.getPosition();
    expect(deskPos.z).toBeGreaterThanOrEqual(-2.5 + CAPSULE_RADIUS - 0.03);
    expect(deskPos.y).toBeCloseTo(0, 2);

    controller.dispose();
  });

  it("climbs sloped ramps and discrete stairs smoothly from Y=0.0m to floor 2 (Y ~ 3.9m) and triggers Auto-Respawn at Y < -5", () => {
    const respawnEvents: PlayerRespawnEventDetail[] = [];
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.05, 1000);
    const domElement = document.createElement("canvas");
    document.body.appendChild(domElement);

    const controller = new PlayerController({
      scene,
      camera,
      domElement,
      avatarUrl: null,
      onRespawn: (detail) => respawnEvents.push(detail),
    });

    const floor1 = makeFloorMesh(60, 60, 0);

    // 1. Continuous ~28-deg sloped stair ramp rising from Y=0.0m at z=-2 to Y=3.9m at z=-9.33
    const rampRun = 7.33;
    const rampRise = 3.9;
    const rampAngle = Math.atan2(rampRise, rampRun); // ~28.0 deg
    const rampLen = Math.hypot(rampRun, rampRise);
    const ramp = new THREE.Mesh(
      new THREE.BoxGeometry(3.0, 0.25, rampLen),
      new THREE.MeshBasicMaterial(),
    );
    ramp.name = "COLLIDER_Stairs_Ramp2F";
    ramp.rotation.x = rampAngle;
    // Shift down by half-thickness along local normal so top surface meets (0, -2) and (3.9, -9.33)
    const halfThick = 0.125;
    ramp.position.set(
      0,
      rampRise * 0.5 - halfThick * Math.cos(rampAngle),
      -2.0 - rampRun * 0.5 - halfThick * Math.sin(rampAngle),
    );
    ramp.updateMatrixWorld(true);

    // Floor 2 landing slab with top surface at Y = 3.9m spanning z = [-16, -9.2]
    const floor2RampLanding = new THREE.Mesh(
      new THREE.BoxGeometry(6.0, 0.3, 6.8),
      new THREE.MeshBasicMaterial(),
    );
    floor2RampLanding.name = "Floor2_Slab_Ramp";
    floor2RampLanding.position.set(0, 3.9 - 0.15, -12.6);
    floor2RampLanding.updateMatrixWorld(true);

    // 2. Discrete stepped stairs along x = 12 (15 steps * 0.26m = 3.9m)
    const steppedColliders: THREE.Mesh[] = [floor1, ramp, floor2RampLanding];
    const numSteps = 15;
    const stepRise = 3.9 / numSteps; // 0.26m <= MAX_STEP_UP_HEIGHT (0.35m)
    const stepTread = 0.45;
    for (let i = 0; i < numSteps; i += 1) {
      const topY = (i + 1) * stepRise;
      const stepMesh = new THREE.Mesh(
        new THREE.BoxGeometry(3.0, topY, stepTread),
        new THREE.MeshBasicMaterial(),
      );
      stepMesh.name = `StairStep_${i + 1}`;
      stepMesh.position.set(12, topY * 0.5, -2.0 - i * stepTread);
      stepMesh.updateMatrixWorld(true);
      steppedColliders.push(stepMesh);
    }
    const floor2SteppedLanding = new THREE.Mesh(
      new THREE.BoxGeometry(6.0, 0.3, 6.0),
      new THREE.MeshBasicMaterial(),
    );
    floor2SteppedLanding.name = "Floor2_Slab_Steps";
    floor2SteppedLanding.position.set(12, 3.9 - 0.15, -2.0 - numSteps * stepTread - 2.8);
    floor2SteppedLanding.updateMatrixWorld(true);
    steppedColliders.push(floor2SteppedLanding);

    controller.setColliders(steppedColliders);

    // Climb sloped ramp from Y = 0.0m onto Floor 2 (Y = 3.9m)
    controller.spawnAt([0, 0, 0], 0);
    window.dispatchEvent(new KeyboardEvent("keydown", { code: "KeyW" }));
    stepFrames(controller, 180, 1 / 60);
    window.dispatchEvent(new KeyboardEvent("keyup", { code: "KeyW" }));

    const rampTop = controller.getPosition();
    expect(rampTop.y).toBeGreaterThanOrEqual(3.85);
    expect(rampTop.y).toBeCloseTo(3.9, 1);
    expect(controller.isGrounded).toBe(true);

    // Climb discrete 0.26m stairs from Y = 0.0m onto Floor 2 (Y = 3.9m)
    controller.spawnAt([12, 0, 0], 0);
    window.dispatchEvent(new KeyboardEvent("keydown", { code: "KeyW" }));
    stepFrames(controller, 180, 1 / 60);
    window.dispatchEvent(new KeyboardEvent("keyup", { code: "KeyW" }));

    const stepsTop = controller.getPosition();
    expect(stepsTop.y).toBeGreaterThanOrEqual(3.85);
    expect(stepsTop.y).toBeCloseTo(3.9, 1);
    expect(controller.isGrounded).toBe(true);

    // Auto-Respawn still triggers cleanly when falling below Y < -5
    controller.spawnAt([0, 0, 0], 0);
    controller.teleportTo([45, -4.5, 0]);
    stepFrames(controller, 40, 1 / 60);
    expect(respawnEvents.length).toBeGreaterThanOrEqual(1);
    expect(respawnEvents[0]?.reason).toBe("below-min-y");
    expect(controller.getPosition().y).toBeCloseTo(0, 2);

    controller.dispose();
  });

  it("contains zero React, Next.js, or Zustand imports in PlayerController.ts", () => {
    const source = fs.readFileSync(
      path.resolve(__dirname, "../PlayerController.ts"),
      "utf8",
    );
    expect(source).not.toMatch(
      /\bfrom\s+["'](?:react|react-dom|next(?:\/[^"']*)?|zustand(?:\/[^"']*)?)["']/,
    );
  });
});
