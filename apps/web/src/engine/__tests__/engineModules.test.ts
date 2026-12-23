import fs from "node:fs";
import path from "node:path";
import * as THREE from "three";
import type { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import type { EffectComposer } from "three/examples/jsm/postprocessing/EffectComposer.js";
import type { OutputPass } from "three/examples/jsm/postprocessing/OutputPass.js";
import type { Pass } from "three/examples/jsm/postprocessing/Pass.js";
import type { RenderPass } from "three/examples/jsm/postprocessing/RenderPass.js";
import type { SMAAPass } from "three/examples/jsm/postprocessing/SMAAPass.js";
import type { UnrealBloomPass } from "three/examples/jsm/postprocessing/UnrealBloomPass.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AnimationRig } from "@/engine/AnimationRig";
import { LightingEnvironment } from "@/engine/LightingEnvironment";
import { PostProcessing } from "@/engine/PostProcessing";
import { RaycastPicker, type RaycastHit } from "@/engine/RaycastPicker";
import type { CameraKeyframe } from "@/lib/types";

describe("AnimationRig", () => {
  it("handles 0- and 1-keyframe configs gracefully without throwing", () => {
    const camera = new THREE.PerspectiveCamera(50, 16 / 9, 0.1, 100);
    camera.position.set(9, 8, 7);

    const emptyRig = new AnimationRig([]);
    expect(emptyRig.getDurationSec()).toBe(0);
    expect(emptyRig.getProgress()).toBe(0);
    emptyRig.play();
    expect(emptyRig.isPlaying).toBe(false);
    emptyRig.seek(0.5);
    expect(emptyRig.getProgress()).toBe(0);
    emptyRig.update(0.016, camera);
    expect(camera.position.toArray()).toEqual([9, 8, 7]);
    emptyRig.dispose();

    const singleKf: CameraKeyframe[] = [
      {
        position: [1, 2, 3],
        quaternion: [0, 0, 0, 2], // unnormalized on purpose
        timestamp_sec: 5,
        fov: 35,
      },
    ];
    const singleRig = new AnimationRig(singleKf);
    expect(singleRig.getDurationSec()).toBe(0);
    expect(singleRig.getProgress()).toBe(0);
    singleRig.play();
    expect(singleRig.isPlaying).toBe(false);
    singleRig.seek(0.75);
    expect(singleRig.getProgress()).toBe(0);
    singleRig.update(0.5, camera);
    expect(camera.position.toArray()).toEqual([1, 2, 3]);
    expect(camera.quaternion.length()).toBeCloseTo(1, 6);
    expect(camera.fov).toBe(35);
    singleRig.dispose();
  });

  it("sorts keyframes by timestamp_sec and interpolates spline position, unit quaternion slerp, and FOV", () => {
    const qStart = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), 0);
    const qMid = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI / 2);
    const qEnd = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI);

    // Intentionally unsorted input with non-zero starting timestamp
    const keyframes: CameraKeyframe[] = [
      {
        position: [10, 0, 0],
        quaternion: [qEnd.x, qEnd.y, qEnd.z, qEnd.w],
        timestamp_sec: 6,
        fov: 70,
      },
      {
        position: [0, 0, 0],
        quaternion: [qStart.x, qStart.y, qStart.z, qStart.w],
        timestamp_sec: 2,
        fov: 30,
      },
      {
        position: [5, 4, 0],
        quaternion: [qMid.x, qMid.y, qMid.z, qMid.w],
        timestamp_sec: 4,
        fov: 50,
      },
    ];

    const rig = new AnimationRig(keyframes);
    const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 100);
    const projSpy = vi.spyOn(camera, "updateProjectionMatrix");

    expect(rig.getDurationSec()).toBe(4);
    expect(rig.getProgress()).toBe(0);

    // Seek clamping
    rig.seek(-2);
    expect(rig.getProgress()).toBe(0);
    rig.update(0, camera);
    expect(camera.position.x).toBeCloseTo(0, 4);
    expect(camera.position.y).toBeCloseTo(0, 4);
    expect(camera.fov).toBeCloseTo(30, 4);
    expect(projSpy).toHaveBeenCalled();

    rig.seek(2.5);
    expect(rig.getProgress()).toBe(1);
    rig.update(0, camera);
    expect(camera.position.x).toBeCloseTo(10, 4);
    expect(camera.fov).toBeCloseTo(70, 4);

    // Quarter-way interpolation (between keyframe 0 and 1, alpha = 0.5)
    rig.seek(0.25);
    rig.update(0, camera);
    expect(camera.quaternion.length()).toBeCloseTo(1, 6);
    const expectedQuarterQ = new THREE.Quaternion().slerpQuaternions(qStart, qMid, 0.5).normalize();
    expect(Math.abs(camera.quaternion.dot(expectedQuarterQ))).toBeCloseTo(1, 5);
    expect(camera.fov).toBeCloseTo(40, 4);
    expect(camera.position.x).toBeGreaterThan(0);
    expect(camera.position.x).toBeLessThan(5);
    expect(camera.position.y).toBeGreaterThan(0);

    // Playback progression + pause + stop at end
    rig.seek(0);
    rig.play();
    expect(rig.isPlaying).toBe(true);

    rig.update(2, camera);
    expect(rig.getProgress()).toBeCloseTo(0.5, 6);
    expect(camera.position.x).toBeCloseTo(5, 4);
    expect(camera.position.y).toBeCloseTo(4, 4);
    expect(camera.fov).toBeCloseTo(50, 4);
    expect(camera.quaternion.length()).toBeCloseTo(1, 6);

    rig.pause();
    expect(rig.isPlaying).toBe(false);
    rig.update(1, camera);
    expect(rig.getProgress()).toBeCloseTo(0.5, 6);

    rig.play();
    rig.update(10, camera);
    expect(rig.getProgress()).toBe(1);
    expect(rig.isPlaying).toBe(false);
    expect(camera.position.x).toBeCloseTo(10, 4);
    expect(camera.fov).toBeCloseTo(70, 4);

    rig.dispose();
  });
});

describe("RaycastPicker", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  function createPickerFixture() {
    const domElement = document.createElement("div");
    vi.spyOn(domElement, "getBoundingClientRect").mockReturnValue({
      left: 100,
      top: 50,
      width: 200,
      height: 100,
      right: 300,
      bottom: 150,
      x: 100,
      y: 50,
      toJSON: () => ({}),
    } as DOMRect);

    const camera = new THREE.PerspectiveCamera(60, 2, 0.1, 100);
    camera.position.set(0, 0, 5);
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld();

    const targetGroup = new THREE.Group();
    const box = new THREE.Mesh(
      new THREE.BoxGeometry(2, 2, 2),
      new THREE.MeshBasicMaterial(),
    );
    box.name = "HeroBuilding";
    box.position.set(0, 0, 0);
    box.updateMatrixWorld();
    targetGroup.add(box);

    const hits: Array<RaycastHit | null> = [];
    const picker = new RaycastPicker({
      domElement,
      camera,
      targets: [targetGroup],
      onHit: (hit) => hits.push(hit),
    });

    return { domElement, camera, targetGroup, box, hits, picker };
  }

  it("computes accurate NDC coordinates from client coordinates", () => {
    const { picker, domElement } = createPickerFixture();

    const center = picker.clientToNdc(200, 100);
    expect(center?.x).toBeCloseTo(0, 6);
    expect(center?.y).toBeCloseTo(0, 6);

    const topLeft = picker.clientToNdc(100, 50);
    expect(topLeft?.x).toBeCloseTo(-1, 6);
    expect(topLeft?.y).toBeCloseTo(1, 6);

    const bottomRight = picker.clientToNdc(300, 150);
    expect(bottomRight?.x).toBeCloseTo(1, 6);
    expect(bottomRight?.y).toBeCloseTo(-1, 6);

    vi.spyOn(domElement, "getBoundingClientRect").mockReturnValue({
      left: 0,
      top: 0,
      width: 0,
      height: 0,
      right: 0,
      bottom: 0,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    } as DOMRect);
    expect(picker.clientToNdc(10, 10)).toBeNull();

    picker.dispose();
  });

  it("intersects visible meshes, emits plain hit payloads, and emits null on miss", () => {
    const { box, hits, picker } = createPickerFixture();

    // Center ray hits the front face of the 2x2x2 box at z = 1 (distance 4 from z = 5)
    const hit = picker.pick(200, 100);
    expect(hit).not.toBeNull();
    expect(hit?.meshName).toBe("HeroBuilding");
    expect(hit?.point[0]).toBeCloseTo(0, 4);
    expect(hit?.point[1]).toBeCloseTo(0, 4);
    expect(hit?.point[2]).toBeCloseTo(1, 4);
    expect(hit?.distance).toBeCloseTo(4, 4);
    expect(hits).toHaveLength(1);
    expect(hits[0]).toEqual(hit);

    // Corner miss
    const miss = picker.pick(100, 50);
    expect(miss).toBeNull();
    expect(hits).toHaveLength(2);
    expect(hits[1]).toBeNull();

    // Hidden mesh is ignored
    box.visible = false;
    const hiddenMiss = picker.pick(200, 100);
    expect(hiddenMiss).toBeNull();

    picker.dispose();
  });

  it("picks on pointer click, ignores orbit drags, and removes listeners on dispose()", () => {
    const { domElement, hits, picker } = createPickerFixture();
    const removeSpy = vi.spyOn(domElement, "removeEventListener");

    // Click (same client coordinates) triggers pick
    domElement.dispatchEvent(
      new MouseEvent("pointerdown", { clientX: 200, clientY: 100, button: 0 }),
    );
    domElement.dispatchEvent(
      new MouseEvent("pointerup", { clientX: 201, clientY: 101, button: 0 }),
    );
    expect(hits).toHaveLength(1);
    expect(hits[0]?.meshName).toBe("HeroBuilding");

    // Drag (> 5px) is ignored
    domElement.dispatchEvent(
      new MouseEvent("pointerdown", { clientX: 200, clientY: 100, button: 0 }),
    );
    domElement.dispatchEvent(
      new MouseEvent("pointerup", { clientX: 230, clientY: 100, button: 0 }),
    );
    expect(hits).toHaveLength(1);

    picker.dispose();
    expect(picker.isDisposed).toBe(true);
    expect(removeSpy).toHaveBeenCalledWith("pointerdown", expect.any(Function));
    expect(removeSpy).toHaveBeenCalledWith("pointerup", expect.any(Function));
    expect(removeSpy).toHaveBeenCalledWith("pointercancel", expect.any(Function));

    // Subsequent events or pick calls do nothing
    domElement.dispatchEvent(
      new MouseEvent("pointerdown", { clientX: 200, clientY: 100, button: 0 }),
    );
    domElement.dispatchEvent(
      new MouseEvent("pointerup", { clientX: 200, clientY: 100, button: 0 }),
    );
    expect(picker.pick(200, 100)).toBeNull();
    expect(hits).toHaveLength(1);
  });
});

describe("LightingEnvironment", () => {
  it("configures PMREM, lights, dynamic ambient/exposure controls, and disposes all VRAM resources", () => {
    const scene = new THREE.Scene();
    const renderer = { toneMappingExposure: 1.0 } as unknown as THREE.WebGLRenderer;

    const envTexture = new THREE.Texture();
    const envTexDisposeSpy = vi.spyOn(envTexture, "dispose");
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

    const lighting = new LightingEnvironment({
      scene,
      renderer,
      pmremGenerator,
      roomEnvironment,
    });

    expect(scene.environment).toBe(envTexture);
    expect(scene.children).toContain(lighting.keyLight);
    expect(scene.children).toContain(lighting.hemisphereLight);
    expect(scene.children).toContain(lighting.ambientLight);

    const keyDisposeSpy = vi.spyOn(lighting.keyLight, "dispose");
    const hemiDisposeSpy = vi.spyOn(lighting.hemisphereLight, "dispose");
    const ambientDisposeSpy = vi.spyOn(lighting.ambientLight, "dispose");

    lighting.setAmbientIntensity(1.4);
    expect(lighting.ambientLight.intensity).toBe(1.4);

    lighting.setExposure(1.75, renderer);
    expect(renderer.toneMappingExposure).toBe(1.75);

    lighting.applySceneConfig({ ambient_intensity: 0.8, exposure: 1.25 }, renderer);
    expect(lighting.ambientLight.intensity).toBe(0.8);
    expect(renderer.toneMappingExposure).toBe(1.25);

    lighting.dispose();
    lighting.dispose(); // idempotent

    expect(lighting.isDisposed).toBe(true);
    expect(scene.environment).toBeNull();
    expect(scene.children).toHaveLength(0);
    expect(envRenderTarget.dispose).toHaveBeenCalledTimes(1);
    expect(envTexDisposeSpy).toHaveBeenCalledTimes(1);
    expect(pmremGenerator.dispose).toHaveBeenCalledTimes(1);
    expect(roomEnvironment.dispose).toHaveBeenCalledTimes(1);
    expect(keyDisposeSpy).toHaveBeenCalledTimes(1);
    expect(hemiDisposeSpy).toHaveBeenCalledTimes(1);
    expect(ambientDisposeSpy).toHaveBeenCalledTimes(1);
  });
});

describe("PostProcessing", () => {
  it("wires RenderPass, UnrealBloomPass, SMAAPass, OutputPass and disposes composer targets & passes", () => {
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera();
    const renderer = {
      render: vi.fn(),
      getSize: vi.fn((out: THREE.Vector2) => out.set(800, 600)),
      getPixelRatio: vi.fn(() => 2),
    } as unknown as THREE.WebGLRenderer;

    const rt1 = { texture: new THREE.Texture(), dispose: vi.fn() } as unknown as THREE.WebGLRenderTarget;
    const rt2 = { texture: new THREE.Texture(), dispose: vi.fn() } as unknown as THREE.WebGLRenderTarget;
    const rt1TexSpy = vi.spyOn(rt1.texture, "dispose");
    const rt2TexSpy = vi.spyOn(rt2.texture, "dispose");

    const passes: Pass[] = [];
    const composer = {
      passes,
      renderTarget1: rt1,
      renderTarget2: rt2,
      copyPass: { dispose: vi.fn() },
      addPass: vi.fn((pass: Pass) => {
        passes.push(pass);
      }),
      setPixelRatio: vi.fn(),
      setSize: vi.fn(),
      render: vi.fn(),
      dispose: vi.fn(),
    } as unknown as EffectComposer;

    const renderPass = { enabled: true, dispose: vi.fn() } as unknown as RenderPass;
    const bloomPass = {
      enabled: true,
      renderTargetBright: { dispose: vi.fn() },
      renderTargetsHorizontal: [{ dispose: vi.fn() }],
      renderTargetsVertical: [{ dispose: vi.fn() }],
      dispose: vi.fn(),
    } as unknown as UnrealBloomPass;
    const smaaPass = {
      enabled: true,
      edgesRT: { dispose: vi.fn() },
      weightsRT: { dispose: vi.fn() },
      areaTexture: new THREE.Texture(),
      searchTexture: new THREE.Texture(),
      dispose: vi.fn(),
    } as unknown as SMAAPass;
    const outputPass = { enabled: true, dispose: vi.fn() } as unknown as OutputPass;

    const post = new PostProcessing({
      renderer,
      scene,
      camera,
      width: 1280,
      height: 720,
      dpr: 1.5,
      composer,
      renderPass,
      bloomPass,
      smaaPass,
      outputPass,
    });

    expect(passes).toEqual([renderPass, bloomPass, smaaPass, outputPass]);
    expect(composer.setPixelRatio).toHaveBeenCalledWith(1.5);
    expect(composer.setSize).toHaveBeenCalledWith(1280, 720);

    post.render(0.016);
    expect(composer.render).toHaveBeenCalledTimes(1);
    expect(renderer.render).not.toHaveBeenCalled();

    post.setEnabled(false);
    post.render(0.016);
    expect(renderer.render).toHaveBeenCalledTimes(1);
    expect(composer.render).toHaveBeenCalledTimes(1);

    post.setSize(640, 480, 3); // dpr capped at 2
    expect(composer.setPixelRatio).toHaveBeenLastCalledWith(2);
    expect(composer.setSize).toHaveBeenLastCalledWith(640, 480);

    post.dispose();
    post.dispose(); // idempotent

    expect(post.isDisposed).toBe(true);
    expect(renderPass.dispose).toHaveBeenCalledTimes(1);
    expect(bloomPass.dispose).toHaveBeenCalledTimes(1);
    expect(smaaPass.dispose).toHaveBeenCalledTimes(1);
    expect(outputPass.dispose).toHaveBeenCalledTimes(1);
    expect(rt1.dispose).toHaveBeenCalledTimes(1);
    expect(rt2.dispose).toHaveBeenCalledTimes(1);
    expect(rt1TexSpy).toHaveBeenCalledTimes(1);
    expect(rt2TexSpy).toHaveBeenCalledTimes(1);
    expect(composer.dispose).toHaveBeenCalledTimes(1);
    expect(passes).toHaveLength(0);
  });
});

describe("Engine module isolation", () => {
  it("contains zero React, Next.js, or Zustand imports across all 4 engine modules", () => {
    const engineDir = path.resolve(__dirname, "..");
    const targetFiles = [
      "AnimationRig.ts",
      "LightingEnvironment.ts",
      "PostProcessing.ts",
      "RaycastPicker.ts",
    ];
    const forbiddenImportPattern = /\bfrom\s+["'](?:react|react-dom|next(?:\/[^"']*)?|zustand(?:\/[^"']*)?)["']/;

    for (const fileName of targetFiles) {
      const source = fs.readFileSync(path.join(engineDir, fileName), "utf8");
      expect(source).not.toMatch(forbiddenImportPattern);
    }
  });
});
