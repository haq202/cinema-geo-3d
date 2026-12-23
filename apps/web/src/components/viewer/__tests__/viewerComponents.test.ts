import fs from "node:fs";
import path from "node:path";
import React from "react";
import { createRoot, type Root } from "react-dom/client";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SceneManager, SceneManagerOptions } from "@/engine/SceneManager";
import type { SceneDto } from "@/lib/types";
import { useViewerStore } from "@/store/viewerStore";
import {
  CanvasContainer,
  type CanvasContainerHandle,
} from "@/components/viewer/CanvasContainer";
import {
  CompareOverlay,
  clampComparePercent,
  computeNextSplitOnKey,
  computeOverlayOpacity,
  computeSplitClipPath,
  computeSplitFromPointer,
  resolveSafeThumbnailUrl,
} from "@/components/viewer/CompareOverlay";
import {
  TimelineHUD,
  clampScrubberProgress,
  deriveKeyframeMarkers,
  formatTimecode,
} from "@/components/viewer/TimelineHUD";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean; React?: typeof React }).IS_REACT_ACT_ENVIRONMENT = true;
(globalThis as { React?: typeof React }).React = React;

interface MockSceneManagerRecord {
  instance: SceneManager;
  options: SceneManagerOptions;
  mocks: {
    loadScene: ReturnType<typeof vi.fn>;
    play: ReturnType<typeof vi.fn>;
    pause: ReturnType<typeof vi.fn>;
    setPlaying: ReturnType<typeof vi.fn>;
    seek: ReturnType<typeof vi.fn>;
    setExposure: ReturnType<typeof vi.fn>;
    setAmbientIntensity: ReturnType<typeof vi.fn>;
    setBloomEnabled: ReturnType<typeof vi.fn>;
    resize: ReturnType<typeof vi.fn>;
    frameCameraToBox3: ReturnType<typeof vi.fn>;
    getCurrentAsset: ReturnType<typeof vi.fn>;
    dispose: ReturnType<typeof vi.fn>;
  };
}

function createMockSceneManager(options: SceneManagerOptions): MockSceneManagerRecord {
  let disposed = false;
  const loadScene = vi.fn().mockResolvedValue(null);
  const play = vi.fn();
  const pause = vi.fn();
  const setPlaying = vi.fn();
  const seek = vi.fn();
  const setExposure = vi.fn();
  const setAmbientIntensity = vi.fn();
  const setBloomEnabled = vi.fn();
  const resize = vi.fn();
  const frameCameraToBox3 = vi.fn();
  const getCurrentAsset = vi.fn(() => null);
  const dispose = vi.fn(() => {
    disposed = true;
  });

  const instance = {
    get isDisposed() {
      return disposed;
    },
    loadScene,
    play,
    pause,
    setPlaying,
    seek,
    setExposure,
    setAmbientIntensity,
    setBloomEnabled,
    resize,
    frameCameraToBox3,
    getCurrentAsset,
    dispose,
  } as unknown as SceneManager;

  return {
    instance,
    options,
    mocks: {
      loadScene,
      play,
      pause,
      setPlaying,
      seek,
      setExposure,
      setAmbientIntensity,
      setBloomEnabled,
      resize,
      frameCameraToBox3,
      getCurrentAsset,
      dispose,
    },
  };
}

function makeScene(overrides: Partial<SceneDto> = {}): SceneDto {
  return {
    id: "scene-1",
    location_id: "loc-1",
    title: "Neon Alley",
    asset_object_key: "scenes/neon-alley.glb",
    asset_url: "/storage/scenes/neon-alley.glb",
    asset_size_bytes: 2048,
    triangle_count: 512,
    bounding_box: { min: [-2, 0, -2], max: [2, 4, 2] },
    scene_config: {
      exposure: 1.25,
      ambient_intensity: 0.75,
      keyframes: [
        {
          position: [0, 1, 5],
          quaternion: [0, 0, 0, 1],
          timestamp_sec: 10,
          fov: 50,
        },
        {
          position: [2, 2, 4],
          quaternion: [0, 0, 0, 1],
          timestamp_sec: 15,
          fov: 45,
        },
        {
          position: [4, 3, 2],
          quaternion: [0, 0, 0, 1],
          timestamp_sec: 20,
          fov: 40,
        },
      ],
    },
    is_published: true,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
    ...overrides,
  };
}

function setInputRangeValue(input: HTMLInputElement, value: string): void {
  const nativeSetter = Object.getOwnPropertyDescriptor(
    window.HTMLInputElement.prototype,
    "value",
  )?.set;
  nativeSetter?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
  input.dispatchEvent(new Event("change", { bubbles: true }));
}

describe("viewer components", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    useViewerStore.getState().reset();
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    host.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  describe("CanvasContainer", () => {
    it("mounts SceneManager once, attaches ResizeObserver, syncs store imperatively without re-renders, and guarantees dispose() on unmount", () => {
      const records: MockSceneManagerRecord[] = [];
      let resizeCallback: ResizeObserverCallback | null = null;
      const observeSpy = vi.fn();
      const disconnectSpy = vi.fn();

      class MockResizeObserver {
        constructor(cb: ResizeObserverCallback) {
          resizeCallback = cb;
        }
        observe = observeSpy;
        unobserve = vi.fn();
        disconnect = disconnectSpy;
      }
      vi.stubGlobal("ResizeObserver", MockResizeObserver);

      const createSceneManager = vi.fn((options: SceneManagerOptions) => {
        const rec = createMockSceneManager(options);
        records.push(rec);
        return rec.instance;
      });

      const handleRef = React.createRef<CanvasContainerHandle>();
      const scene = makeScene();
      const onRender = vi.fn();

      act(() => {
        root.render(
          React.createElement(
            React.Profiler,
            { id: "canvas-container", onRender },
            React.createElement(CanvasContainer, {
              ref: handleRef,
              scene,
              createSceneManager,
            }),
          ),
        );
      });

      const initialRenderCount = onRender.mock.calls.length;
      expect(initialRenderCount).toBeGreaterThanOrEqual(1);
      expect(createSceneManager).toHaveBeenCalledTimes(1);
      expect(records).toHaveLength(1);
      const rec = records[0]!;
      expect(observeSpy).toHaveBeenCalledWith(rec.options.container);
      expect(rec.mocks.loadScene).toHaveBeenCalledWith(scene);

      // Verify initial store sync on mount
      expect(rec.mocks.setExposure).toHaveBeenCalledWith(1.25);
      expect(rec.mocks.setAmbientIntensity).toHaveBeenCalledWith(0.75);
      expect(rec.mocks.setBloomEnabled).toHaveBeenCalledWith(true);

      // ResizeObserver triggers SceneManager.resize with floor dimensions
      act(() => {
        resizeCallback?.(
          [
            {
              contentRect: { width: 1280.9, height: 720.4 },
            } as unknown as ResizeObserverEntry,
          ],
          {} as ResizeObserver,
        );
      });
      expect(rec.mocks.resize).toHaveBeenCalledWith(1280, 720);

      // Imperative store commands push directly to SceneManager without remounting
      act(() => {
        const store = useViewerStore.getState();
        store.setIsPlaying(true);
        store.setTimelineProgress(0.45);
        store.setExposure(2.1);
        store.setAmbientIntensity(1.3);
        store.setBloomEnabled(false);
      });

      expect(createSceneManager).toHaveBeenCalledTimes(1);
      expect(rec.mocks.setPlaying).toHaveBeenCalledWith(true);
      expect(rec.mocks.seek).toHaveBeenCalledWith(0.45);
      expect(rec.mocks.setExposure).toHaveBeenCalledWith(2.1);
      expect(rec.mocks.setAmbientIntensity).toHaveBeenCalledWith(1.3);
      expect(rec.mocks.setBloomEnabled).toHaveBeenCalledWith(false);

      // Engine timeline callback updates store without echoing seek/setPlaying back to SceneManager
      rec.mocks.seek.mockClear();
      rec.mocks.setPlaying.mockClear();
      act(() => {
        rec.options.onTimelineProgress?.(0.62, true, 10);
      });
      expect(useViewerStore.getState().timelineProgress).toBe(0.62);
      expect(useViewerStore.getState().durationSec).toBe(10);
      expect(rec.mocks.seek).not.toHaveBeenCalled();
      expect(rec.mocks.setPlaying).not.toHaveBeenCalled();
      expect(onRender).toHaveBeenCalledTimes(initialRenderCount);

      // Imperative handle resetCamera pauses and frames camera
      act(() => {
        handleRef.current?.resetCamera();
      });
      expect(rec.mocks.pause).toHaveBeenCalled();
      expect(rec.mocks.frameCameraToBox3).toHaveBeenCalledWith(null);
      expect(useViewerStore.getState().isPlaying).toBe(false);

      // Unmount unconditionally disposes SceneManager and disconnects ResizeObserver
      act(() => {
        root.unmount();
      });
      expect(disconnectSpy).toHaveBeenCalledTimes(1);
      expect(rec.mocks.dispose).toHaveBeenCalledTimes(1);
      expect(rec.instance.isDisposed).toBe(true);
    });

    it("renders accessible loading progress and WebGL error fallback states", () => {
      const records: MockSceneManagerRecord[] = [];
      const createSceneManager = vi.fn((options: SceneManagerOptions) => {
        const rec = createMockSceneManager(options);
        records.push(rec);
        return rec.instance;
      });

      act(() => {
        root.render(
          React.createElement(CanvasContainer, {
            scene: makeScene(),
            createSceneManager,
          }),
        );
      });

      const rec = records[0]!;
      act(() => {
        rec.options.onLoadState?.("loading", null);
        rec.options.onProgress?.(67);
      });

      const progressBar = host.querySelector('[role="progressbar"]');
      expect(progressBar).not.toBeNull();
      expect(progressBar?.getAttribute("aria-valuenow")).toBe("67");
      expect(host.textContent).toContain("67%");

      act(() => {
        rec.options.onLoadState?.("error", "GLB magic bytes invalid");
      });

      const alert = host.querySelector('[role="alert"]');
      expect(alert).not.toBeNull();
      expect(alert?.textContent).toContain("GLB magic bytes invalid");
      expect(host.querySelector('[role="progressbar"]')).toBeNull();

      // Verify WebGL initialization throw fallback
      act(() => {
        root.unmount();
      });
      root = createRoot(host);
      useViewerStore.getState().reset();

      const throwingFactory = vi.fn(() => {
        throw new Error("WebGL2 context creation failed");
      });

      act(() => {
        root.render(
          React.createElement(CanvasContainer, {
            createSceneManager: throwingFactory,
          }),
        );
      });

      const initAlert = host.querySelector('[role="alert"]');
      expect(initAlert?.textContent).toContain("WebGL2 context creation failed");
    });
  });

  describe("TimelineHUD", () => {
    it("derives sorted keyframe markers, clamps scrubber progress, and formats timecodes", () => {
      expect(clampScrubberProgress(-0.4)).toBe(0);
      expect(clampScrubberProgress(1.8)).toBe(1);
      expect(clampScrubberProgress(Number.NaN)).toBe(0);
      expect(clampScrubberProgress(Number.POSITIVE_INFINITY)).toBe(0);
      expect(clampScrubberProgress(0.35)).toBe(0.35);

      expect(formatTimecode(-5)).toBe("00:00.0");
      expect(formatTimecode(Number.NaN)).toBe("00:00.0");
      expect(formatTimecode(65.4)).toBe("01:05.4");

      const markers = deriveKeyframeMarkers([
        { position: [4, 0, 0], quaternion: [0, 0, 0, 1], timestamp_sec: 20 },
        { position: [0, 0, 0], quaternion: [0, 0, 0, 1], timestamp_sec: 10 },
        { position: [2, 0, 0], quaternion: [0, 0, 0, 1], timestamp_sec: 12.5 },
      ]);
      expect(markers).toEqual([
        { index: 0, label: "KF 1", timestampSec: 10, relativeSec: 0, progress: 0 },
        { index: 1, label: "KF 2", timestampSec: 12.5, relativeSec: 2.5, progress: 0.25 },
        { index: 2, label: "KF 3", timestampSec: 20, relativeSec: 10, progress: 1 },
      ]);

      expect(
        deriveKeyframeMarkers([
          { position: [0, 0, 0], quaternion: [0, 0, 0, 1], timestamp_sec: 5 },
        ]),
      ).toEqual([{ index: 0, label: "KF 1", timestampSec: 5, relativeSec: 0, progress: 0 }]);
      expect(deriveKeyframeMarkers(null)).toEqual([]);
    });

    it("drives playback, keyframe jumps, camera reset, lighting sliders, and hit inspector", () => {
      const scene = makeScene();
      const onResetCamera = vi.fn();

      act(() => {
        useViewerStore.getState().setDurationSec(10);
        useViewerStore.getState().setSelectedHit({
          meshName: "Facade_Brick_01",
          point: [1.234, 4.567, -2.5],
          distance: 8.42,
        });
        root.render(React.createElement(TimelineHUD, { scene, onResetCamera }));
      });

      const playBtn = host.querySelector('[data-testid="hud-play-pause"]') as HTMLButtonElement;
      expect(playBtn.disabled).toBe(false);
      act(() => {
        playBtn.click();
      });
      expect(useViewerStore.getState().isPlaying).toBe(true);

      // Jump to second keyframe (timestamp 15 -> 0.5 progress) and ensure playback pauses
      const kf1 = host.querySelector('[data-testid="hud-keyframe-1"]') as HTMLButtonElement;
      act(() => {
        kf1.click();
      });
      expect(useViewerStore.getState().isPlaying).toBe(false);
      expect(useViewerStore.getState().timelineProgress).toBe(0.5);

      // Scrubber input clamps value
      const scrubber = host.querySelector('[data-testid="hud-scrubber"]') as HTMLInputElement;
      act(() => {
        setInputRangeValue(scrubber, "0.75");
      });
      expect(useViewerStore.getState().timelineProgress).toBe(0.75);

      // Lighting sliders & bloom toggle
      const exposureSlider = host.querySelector(
        '[data-testid="hud-exposure-slider"]',
      ) as HTMLInputElement;
      const ambientSlider = host.querySelector(
        '[data-testid="hud-ambient-slider"]',
      ) as HTMLInputElement;
      const bloomToggle = host.querySelector(
        '[data-testid="hud-bloom-toggle"]',
      ) as HTMLButtonElement;

      act(() => {
        setInputRangeValue(exposureSlider, "2.4");
        setInputRangeValue(ambientSlider, "1.6");
        bloomToggle.click();
      });
      expect(useViewerStore.getState().exposure).toBe(2.4);
      expect(useViewerStore.getState().ambientIntensity).toBe(1.6);
      expect(useViewerStore.getState().bloomEnabled).toBe(false);

      // Reset camera callback
      const resetBtn = host.querySelector(
        '[data-testid="hud-reset-camera"]',
      ) as HTMLButtonElement;
      act(() => {
        resetBtn.click();
      });
      expect(onResetCamera).toHaveBeenCalledTimes(1);

      // Hit inspector displays meshName, coordinates, and distance, and clears cleanly
      const inspector = host.querySelector('[data-testid="hud-hit-inspector"]');
      expect(inspector?.textContent).toContain("Facade_Brick_01");
      expect(inspector?.textContent).toContain("[1.23, 4.57, -2.50]");
      expect(inspector?.textContent).toContain("8.42 m");

      const clearBtn = host.querySelector(
        '[aria-label="Clear selected hit"]',
      ) as HTMLButtonElement;
      act(() => {
        clearBtn.click();
      });
      expect(useViewerStore.getState().selectedHit).toBeNull();
      expect(inspector?.textContent).toContain("Click any mesh in the 3D viewport");
    });
  });

  describe("CompareOverlay", () => {
    it("sanitizes thumbnail URLs and clamps split/opacity math", () => {
      expect(resolveSafeThumbnailUrl("/storage/thumbs/blade-runner.jpg")).toBe(
        "/storage/thumbs/blade-runner.jpg",
      );
      expect(resolveSafeThumbnailUrl("https://evil.example.com/still.jpg")).toBeNull();
      expect(resolveSafeThumbnailUrl("http://localhost/storage/a.jpg")).toBeNull();
      expect(resolveSafeThumbnailUrl("javascript:alert(1)")).toBeNull();
      expect(resolveSafeThumbnailUrl("data:image/png;base64,AAAA")).toBeNull();
      expect(resolveSafeThumbnailUrl("//evil.example.com/a.jpg")).toBeNull();
      expect(resolveSafeThumbnailUrl("/storage/../etc/passwd")).toBeNull();
      expect(resolveSafeThumbnailUrl("")).toBeNull();
      expect(resolveSafeThumbnailUrl(null)).toBeNull();

      expect(clampComparePercent(-20)).toBe(0);
      expect(clampComparePercent(150)).toBe(100);
      expect(clampComparePercent(Number.NaN)).toBe(50);

      expect(computeSplitClipPath(25)).toBe("inset(0 75% 0 0)");
      expect(computeSplitClipPath(140)).toBe("inset(0 0% 0 0)");
      expect(computeOverlayOpacity(35)).toBe(0.35);
      expect(computeOverlayOpacity(-10)).toBe(0);

      expect(computeSplitFromPointer(300, 100, 400)).toBe(50);
      expect(computeSplitFromPointer(50, 100, 400)).toBe(0);
      expect(computeSplitFromPointer(900, 100, 400)).toBe(100);
      expect(computeSplitFromPointer(100, 100, 0)).toBe(50);

      expect(computeNextSplitOnKey(50, "ArrowLeft")).toBe(48);
      expect(computeNextSplitOnKey(50, "ArrowRight", true)).toBe(60);
      expect(computeNextSplitOnKey(50, "Home")).toBe(0);
      expect(computeNextSplitOnKey(50, "End")).toBe(100);
      expect(computeNextSplitOnKey(50, "Enter")).toBeNull();
    });

    it("never renders unsanitized external URLs and supports off, split, and overlay modes", () => {
      act(() => {
        root.render(
          React.createElement(CompareOverlay, {
            thumbnailUrl: "https://untrusted.example.com/ref.jpg",
            filmTitle: "Blade Runner",
          }),
        );
      });

      // Off mode hides reference layer
      expect(host.querySelector('[data-testid="compare-reference-layer"]')).toBeNull();

      // Switch to split mode: unsafe URL must render placeholder, never <img>
      const splitBtn = host.querySelector('[data-testid="compare-mode-split"]') as HTMLButtonElement;
      act(() => {
        splitBtn.click();
      });
      expect(host.querySelector('[data-testid="compare-reference-image"]')).toBeNull();
      expect(host.querySelector('[data-testid="compare-placeholder"]')?.textContent).toContain(
        "Blade Runner",
      );

      // Keyboard navigation moves split divider and updates clip-path
      const divider = host.querySelector('[data-testid="compare-split-divider"]') as HTMLDivElement;
      expect(divider.getAttribute("aria-valuenow")).toBe("50");
      act(() => {
        divider.dispatchEvent(
          new KeyboardEvent("keydown", { key: "ArrowRight", shiftKey: true, bubbles: true }),
        );
      });
      expect(useViewerStore.getState().compareSplit).toBe(60);
      const layer = host.querySelector('[data-testid="compare-reference-layer"]') as HTMLDivElement;
      expect(layer.style.clipPath).toBe("inset(0 40% 0 0)");

      // Pointer drag updates split divider position relative to stage rect
      const stage = host.querySelector('[data-testid="compare-overlay-root"]') as HTMLDivElement;
      vi.spyOn(stage, "getBoundingClientRect").mockReturnValue({
        left: 100,
        width: 400,
        top: 0,
        right: 500,
        bottom: 300,
        height: 300,
        x: 100,
        y: 0,
        toJSON: () => ({}),
      });
      act(() => {
        divider.dispatchEvent(
          new MouseEvent("pointerdown", { clientX: 200, bubbles: true }),
        );
      });
      act(() => {
        divider.dispatchEvent(
          new MouseEvent("pointermove", { clientX: 260, bubbles: true }),
        );
        divider.dispatchEvent(
          new MouseEvent("pointerup", { clientX: 260, bubbles: true }),
        );
      });
      expect(useViewerStore.getState().compareSplit).toBe(40);
      expect(layer.style.clipPath).toBe("inset(0 60% 0 0)");

      // Valid /storage/* URL renders <img> in overlay mode with adjustable opacity
      act(() => {
        root.render(
          React.createElement(CompareOverlay, {
            thumbnailUrl: "/storage/stills/bradbury.jpg",
            filmTitle: "Blade Runner",
          }),
        );
      });
      const overlayBtn = host.querySelector(
        '[data-testid="compare-mode-overlay"]',
      ) as HTMLButtonElement;
      act(() => {
        overlayBtn.click();
      });

      const img = host.querySelector('[data-testid="compare-reference-image"]') as HTMLImageElement;
      expect(img).not.toBeNull();
      expect(img.getAttribute("src")).toBe("/storage/stills/bradbury.jpg");

      const opacitySlider = host.querySelector(
        '[data-testid="compare-opacity-slider"]',
      ) as HTMLInputElement;
      act(() => {
        setInputRangeValue(opacitySlider, "30");
      });
      const overlayLayer = host.querySelector(
        '[data-testid="compare-reference-layer"]',
      ) as HTMLDivElement;
      expect(overlayLayer.style.opacity).toBe("0.3");
    });
  });

  describe("architecture & security invariants", () => {
    it("stores zero Three.js objects in viewer components and enforces sanitizeStorageAssetUrl", () => {
      const dir = path.resolve(__dirname, "..");
      const canvasSrc = fs.readFileSync(path.join(dir, "CanvasContainer.tsx"), "utf8");
      const hudSrc = fs.readFileSync(path.join(dir, "TimelineHUD.tsx"), "utf8");
      const compareSrc = fs.readFileSync(path.join(dir, "CompareOverlay.tsx"), "utf8");

      expect(canvasSrc).toContain("useViewerStore.subscribe");
      expect(canvasSrc).toContain("ResizeObserver");
      expect(canvasSrc).toContain("manager.dispose()");
      expect(canvasSrc).not.toMatch(/from\s+["']three["']/);

      expect(hudSrc).not.toMatch(/from\s+["']three["']/);
      expect(compareSrc).not.toMatch(/from\s+["']three["']/);
      expect(compareSrc).toContain("sanitizeStorageAssetUrl");
    });
  });
});
