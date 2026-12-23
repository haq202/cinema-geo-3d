import * as THREE from "three";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RendererSetup } from "@/engine/RendererSetup";
import {
  disposeMaterial,
  disposeObject3D,
  disposeRenderTarget,
  disposeScene,
  disposeTexture,
  MATERIAL_TEXTURE_SLOTS,
} from "@/lib/dispose";

function makeTrackedTexture(): THREE.Texture {
  const tex = new THREE.Texture();
  vi.spyOn(tex, "dispose");
  return tex;
}

describe("dispose utilities", () => {
  it("disposes textures idempotently and ignores nullish values", () => {
    const tex = makeTrackedTexture();

    disposeTexture(null);
    disposeTexture(undefined);
    disposeTexture(tex);
    disposeTexture(tex);

    expect(tex.dispose).toHaveBeenCalledTimes(1);
  });

  it("disposes all standard material texture slots, multi-material arrays, and shader uniforms", () => {
    const slotTextures: Record<string, THREE.Texture> = {};
    const standardMat = new THREE.MeshPhysicalMaterial();

    for (const slot of MATERIAL_TEXTURE_SLOTS) {
      const tex = makeTrackedTexture();
      slotTextures[slot] = tex;
      (standardMat as unknown as Record<string, unknown>)[slot] = tex;
    }
    vi.spyOn(standardMat, "dispose");

    const uniformTex = makeTrackedTexture();
    const uniformArrayTex1 = makeTrackedTexture();
    const uniformArrayTex2 = makeTrackedTexture();
    const shaderMat = new THREE.ShaderMaterial({
      uniforms: {
        uColorMap: { value: uniformTex },
        uExtraMaps: { value: [uniformArrayTex1, uniformArrayTex2] },
        uShared: { value: slotTextures.map },
      },
    });
    vi.spyOn(shaderMat, "dispose");

    disposeMaterial([standardMat, shaderMat]);
    disposeMaterial([standardMat, shaderMat]);

    expect(standardMat.dispose).toHaveBeenCalledTimes(1);
    expect(shaderMat.dispose).toHaveBeenCalledTimes(1);

    for (const tex of Object.values(slotTextures)) {
      expect(tex.dispose).toHaveBeenCalledTimes(1);
    }
    expect(uniformTex.dispose).toHaveBeenCalledTimes(1);
    expect(uniformArrayTex1.dispose).toHaveBeenCalledTimes(1);
    expect(uniformArrayTex2.dispose).toHaveBeenCalledTimes(1);
  });

  it("recursively disposes Object3D subtrees, multi-materials, skeletons, and detaches children", () => {
    const root = new THREE.Group();
    const childGroup = new THREE.Group();

    const sharedTex = makeTrackedTexture();
    const normalTex = makeTrackedTexture();

    const geom1 = new THREE.BoxGeometry(1, 1, 1);
    vi.spyOn(geom1, "dispose");
    const mat1 = new THREE.MeshStandardMaterial({ map: sharedTex, normalMap: normalTex });
    vi.spyOn(mat1, "dispose");
    const mesh1 = new THREE.Mesh(geom1, mat1);

    const geom2 = new THREE.SphereGeometry(0.5, 8, 8);
    vi.spyOn(geom2, "dispose");
    const mat2a = new THREE.MeshBasicMaterial({ map: sharedTex });
    const mat2b = new THREE.MeshBasicMaterial({ alphaMap: makeTrackedTexture() });
    vi.spyOn(mat2a, "dispose");
    vi.spyOn(mat2b, "dispose");

    const bone = new THREE.Bone();
    const skeleton = new THREE.Skeleton([bone]);
    const boneTex = makeTrackedTexture();
    skeleton.boneTexture = boneTex as unknown as THREE.DataTexture;
    vi.spyOn(skeleton, "dispose");

    const skinned = new THREE.SkinnedMesh(geom2, [mat2a, mat2b]);
    skinned.bind(skeleton);

    childGroup.add(mesh1, skinned);
    root.add(childGroup);

    disposeObject3D(root);
    disposeObject3D(root);

    expect(geom1.dispose).toHaveBeenCalledTimes(1);
    expect(geom2.dispose).toHaveBeenCalledTimes(1);
    expect(mat1.dispose).toHaveBeenCalledTimes(1);
    expect(mat2a.dispose).toHaveBeenCalledTimes(1);
    expect(mat2b.dispose).toHaveBeenCalledTimes(1);
    expect(sharedTex.dispose).toHaveBeenCalledTimes(1);
    expect(normalTex.dispose).toHaveBeenCalledTimes(1);
    expect(skeleton.dispose).toHaveBeenCalledTimes(1);
    expect(boneTex.dispose).toHaveBeenCalledTimes(1);

    expect(root.children).toHaveLength(0);
    expect(childGroup.children).toHaveLength(0);
    expect(childGroup.parent).toBeNull();
    expect(mesh1.parent).toBeNull();
    expect(skinned.parent).toBeNull();
  });

  it("disposes WebGLRenderTarget and its textures idempotently", () => {
    const depthTex = new THREE.DepthTexture(16, 16);
    vi.spyOn(depthTex, "dispose");

    const rt = new THREE.WebGLRenderTarget(16, 16, { depthTexture: depthTex });
    vi.spyOn(rt, "dispose");
    vi.spyOn(rt.texture, "dispose");

    disposeRenderTarget(rt);
    disposeRenderTarget(rt);

    expect(rt.dispose).toHaveBeenCalledTimes(1);
    expect(rt.texture.dispose).toHaveBeenCalledTimes(1);
    expect(depthTex.dispose).toHaveBeenCalledTimes(1);
  });

  it("disposes Scene background, environment, overrideMaterial, and stays reusable across clears", () => {
    const scene = new THREE.Scene();
    const bgTex = makeTrackedTexture();
    const envTex = makeTrackedTexture();
    const overrideMat = new THREE.MeshNormalMaterial();
    vi.spyOn(overrideMat, "dispose");

    scene.background = bgTex;
    scene.environment = envTex;
    scene.overrideMaterial = overrideMat;

    const geom1 = new THREE.BoxGeometry(1, 1, 1);
    vi.spyOn(geom1, "dispose");
    scene.add(new THREE.Mesh(geom1, new THREE.MeshBasicMaterial()));

    disposeScene(scene);

    expect(bgTex.dispose).toHaveBeenCalledTimes(1);
    expect(envTex.dispose).toHaveBeenCalledTimes(1);
    expect(overrideMat.dispose).toHaveBeenCalledTimes(1);
    expect(geom1.dispose).toHaveBeenCalledTimes(1);
    expect(scene.background).toBeNull();
    expect(scene.environment).toBeNull();
    expect(scene.overrideMaterial).toBeNull();
    expect(scene.children).toHaveLength(0);

    // Reusing the same Scene instance for a second load still disposes new children
    const geom2 = new THREE.BoxGeometry(2, 2, 2);
    vi.spyOn(geom2, "dispose");
    scene.add(new THREE.Mesh(geom2, new THREE.MeshBasicMaterial()));

    disposeScene(scene);

    expect(geom2.dispose).toHaveBeenCalledTimes(1);
    expect(scene.children).toHaveLength(0);
  });
});

describe("RendererSetup", () => {
  const originalDpr = window.devicePixelRatio;
  const originalResizeObserver = globalThis.ResizeObserver;

  afterEach(() => {
    Object.defineProperty(window, "devicePixelRatio", {
      configurable: true,
      value: originalDpr,
    });
    globalThis.ResizeObserver = originalResizeObserver;
    vi.restoreAllMocks();
  });

  function createMockRenderer() {
    const canvas = document.createElement("canvas");
    const renderListsDispose = vi.fn();
    const renderer = {
      domElement: canvas,
      outputColorSpace: "",
      toneMapping: THREE.NoToneMapping,
      toneMappingExposure: 1,
      shadowMap: {
        enabled: false,
        type: THREE.BasicShadowMap,
      },
      renderLists: {
        dispose: renderListsDispose,
      },
      setPixelRatio: vi.fn(),
      setSize: vi.fn(),
      render: vi.fn(),
      dispose: vi.fn(),
    } as unknown as THREE.WebGLRenderer;

    return { renderer, canvas, renderListsDispose };
  }

  it("configures color space, tone mapping, shadows, capped pixel ratio, and resize observer", () => {
    Object.defineProperty(window, "devicePixelRatio", {
      configurable: true,
      value: 3,
    });

    const observe = vi.fn();
    const disconnect = vi.fn();
    const observerHolder: { callback: ResizeObserverCallback | null } = { callback: null };
    globalThis.ResizeObserver = class MockResizeObserver {
      constructor(cb: ResizeObserverCallback) {
        observerHolder.callback = cb;
      }
      observe = observe;
      unobserve = vi.fn();
      disconnect = disconnect;
    } as unknown as typeof ResizeObserver;

    const container = document.createElement("div");
    let width = 800;
    let height = 600;
    Object.defineProperty(container, "clientWidth", { configurable: true, get: () => width });
    Object.defineProperty(container, "clientHeight", { configurable: true, get: () => height });

    const { renderer, canvas } = createMockRenderer();
    const onResize = vi.fn();

    const setup = new RendererSetup({
      container,
      renderer,
      maxPixelRatio: 4, // must be clamped to <= 2
      onResize,
    });

    expect(canvas.parentNode).toBe(container);
    expect(renderer.outputColorSpace).toBe(THREE.SRGBColorSpace);
    expect(renderer.toneMapping).toBe(THREE.ACESFilmicToneMapping);
    expect(renderer.shadowMap.enabled).toBe(true);
    expect(renderer.shadowMap.type).toBe(THREE.PCFSoftShadowMap);
    expect(setup.getEffectivePixelRatio()).toBe(2);
    expect(renderer.setPixelRatio).toHaveBeenCalledWith(2);
    expect(renderer.setSize).toHaveBeenCalledWith(800, 600, false);
    expect(observe).toHaveBeenCalledWith(container);
    expect(onResize).toHaveBeenCalledWith(800, 600);

    width = 1024;
    height = 768;
    observerHolder.callback?.([], {} as ResizeObserver);

    expect(renderer.setSize).toHaveBeenLastCalledWith(1024, 768, false);
    expect(setup.getSize()).toEqual({ width: 1024, height: 768 });

    setup.dispose();
    expect(disconnect).toHaveBeenCalledTimes(1);
  });

  it("handles webglcontextlost/restored lifecycle and cleans up DOM & listeners on dispose", () => {
    const container = document.createElement("div");
    const { renderer, canvas, renderListsDispose } = createMockRenderer();
    const onContextLost = vi.fn();
    const onContextRestored = vi.fn();

    const setup = new RendererSetup({
      container,
      renderer,
      onContextLost,
      onContextRestored,
    });

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera();

    setup.render(scene, camera);
    expect(renderer.render).toHaveBeenCalledTimes(1);

    const lostEvent = new Event("webglcontextlost", { cancelable: true });
    canvas.dispatchEvent(lostEvent);

    expect(lostEvent.defaultPrevented).toBe(true);
    expect(setup.isContextLost).toBe(true);
    expect(onContextLost).toHaveBeenCalledTimes(1);

    // Render is skipped while context is lost
    setup.render(scene, camera);
    expect(renderer.render).toHaveBeenCalledTimes(1);

    const restoredEvent = new Event("webglcontextrestored");
    canvas.dispatchEvent(restoredEvent);

    expect(setup.isContextLost).toBe(false);
    expect(onContextRestored).toHaveBeenCalledTimes(1);

    setup.render(scene, camera);
    expect(renderer.render).toHaveBeenCalledTimes(2);

    setup.dispose();
    setup.dispose(); // idempotent

    expect(setup.isDisposed).toBe(true);
    expect(renderer.dispose).toHaveBeenCalledTimes(1);
    expect(renderListsDispose).toHaveBeenCalledTimes(1);
    expect(canvas.parentNode).toBeNull();

    // Listeners were removed on dispose
    canvas.dispatchEvent(new Event("webglcontextlost", { cancelable: true }));
    expect(onContextLost).toHaveBeenCalledTimes(1);
  });
});
