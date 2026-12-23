import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import {
  AMBIENT_INTENSITY_MAX,
  AMBIENT_INTENSITY_MIN,
  COMPARE_SPLIT_MAX,
  COMPARE_SPLIT_MIN,
  EXPOSURE_MAX,
  EXPOSURE_MIN,
  INITIAL_VIEWER_STATE,
  useViewerStore,
  type ViewerState,
} from "@/store/viewerStore";

function extractDataState(): ViewerState {
  const state = useViewerStore.getState();
  return {
    activeSceneId: state.activeSceneId,
    isPlaying: state.isPlaying,
    timelineProgress: state.timelineProgress,
    durationSec: state.durationSec,
    exposure: state.exposure,
    ambientIntensity: state.ambientIntensity,
    bloomEnabled: state.bloomEnabled,
    compareMode: state.compareMode,
    compareSplit: state.compareSplit,
    selectedHit: state.selectedHit,
    loadState: state.loadState,
    loadProgress: state.loadProgress,
    errorMessage: state.errorMessage,
    isPointerLocked: state.isPointerLocked,
    cameraMode: state.cameraMode,
    interactPoints: state.interactPoints,
    nearbyInteractId: state.nearbyInteractId,
    activeInteractId: state.activeInteractId,
    teleportRequest: state.teleportRequest,
  };
}

describe("viewerStore", () => {
  beforeEach(() => {
    useViewerStore.getState().reset();
  });

  it("initializes with expected default UI state", () => {
    expect(extractDataState()).toEqual(INITIAL_VIEWER_STATE);
    expect(INITIAL_VIEWER_STATE).toEqual({
      activeSceneId: null,
      isPlaying: false,
      timelineProgress: 0,
      durationSec: 0,
      exposure: 1.0,
      ambientIntensity: 0.5,
      bloomEnabled: true,
      compareMode: "off",
      compareSplit: 50,
      selectedHit: null,
      loadState: "idle",
      loadProgress: 0,
      errorMessage: null,
      isPointerLocked: false,
      cameraMode: "first-person",
      interactPoints: [],
      nearbyInteractId: null,
      activeInteractId: null,
      teleportRequest: null,
    });
  });

  it("clamps bounded numeric fields and guards against NaN/Infinity", () => {
    const store = useViewerStore.getState();

    store.setTimelineProgress(-0.5);
    expect(useViewerStore.getState().timelineProgress).toBe(0);
    store.setTimelineProgress(1.8);
    expect(useViewerStore.getState().timelineProgress).toBe(1);
    store.setTimelineProgress(0.42);
    store.setTimelineProgress(Number.NaN);
    expect(useViewerStore.getState().timelineProgress).toBe(0.42);

    store.setExposure(0);
    expect(useViewerStore.getState().exposure).toBe(EXPOSURE_MIN);
    store.setExposure(10);
    expect(useViewerStore.getState().exposure).toBe(EXPOSURE_MAX);
    store.setExposure(1.75);
    store.setExposure(Number.NaN);
    expect(useViewerStore.getState().exposure).toBe(1.75);

    store.setAmbientIntensity(-1);
    expect(useViewerStore.getState().ambientIntensity).toBe(AMBIENT_INTENSITY_MIN);
    store.setAmbientIntensity(99);
    expect(useViewerStore.getState().ambientIntensity).toBe(AMBIENT_INTENSITY_MAX);

    store.setCompareSplit(-10);
    expect(useViewerStore.getState().compareSplit).toBe(COMPARE_SPLIT_MIN);
    store.setCompareSplit(150);
    expect(useViewerStore.getState().compareSplit).toBe(COMPARE_SPLIT_MAX);

    store.setLoadProgress(-5);
    expect(useViewerStore.getState().loadProgress).toBe(0);
    store.setLoadProgress(125);
    expect(useViewerStore.getState().loadProgress).toBe(100);

    store.setDurationSec(-4);
    expect(useViewerStore.getState().durationSec).toBe(0);
    store.setDurationSec(12.5);
    expect(useViewerStore.getState().durationSec).toBe(12.5);
  });

  it("handles setter actions, scene reset, and full reset cleanly", () => {
    const store = useViewerStore.getState();

    store.setActiveSceneId("scene-1");
    store.setIsPlaying(true);
    expect(useViewerStore.getState().isPlaying).toBe(true);
    store.togglePlaying();
    expect(useViewerStore.getState().isPlaying).toBe(false);

    store.setExposure(2.1);
    store.setAmbientIntensity(1.2);
    store.setBloomEnabled(false);
    store.setCompareMode("split");
    store.setCompareSplit(65);
    store.setTimelineProgress(0.75);
    store.setDurationSec(18);
    store.setSelectedHit({
      meshName: "Facade",
      point: [1.5, 2.5, -3.5],
      distance: 14.2,
    });
    store.setLoadState("error", "Network failure");
    expect(useViewerStore.getState().loadState).toBe("error");
    expect(useViewerStore.getState().errorMessage).toBe("Network failure");

    // Transitioning out of error clears stale errorMessage
    store.setLoadState("loading");
    expect(useViewerStore.getState().errorMessage).toBeNull();

    // resetForScene clears per-scene playback/selection/load state while preserving viewer settings
    store.resetForScene("scene-2");
    expect(useViewerStore.getState()).toMatchObject({
      activeSceneId: "scene-2",
      isPlaying: false,
      timelineProgress: 0,
      durationSec: 0,
      selectedHit: null,
      loadState: "idle",
      loadProgress: 0,
      errorMessage: null,
      exposure: 2.1,
      ambientIntensity: 1.2,
      bloomEnabled: false,
      compareMode: "split",
      compareSplit: 65,
    });

    // Full reset restores INITIAL_VIEWER_STATE
    store.reset();
    expect(extractDataState()).toEqual(INITIAL_VIEWER_STATE);
  });

  it("maintains strict JSON round-trip serializability across state updates", () => {
    const store = useViewerStore.getState();

    store.setActiveSceneId("scene-json");
    store.setIsPlaying(true);
    store.setTimelineProgress(0.35);
    store.setDurationSec(24);
    store.setExposure(1.6);
    store.setAmbientIntensity(0.9);
    store.setBloomEnabled(false);
    store.setCompareMode("overlay");
    store.setCompareSplit(40);
    store.setSelectedHit({
      meshName: "RoofArch",
      point: [2, 8, -1],
      distance: 9.5,
    });
    store.setLoadState("ready");
    store.setLoadProgress(100);

    const rawState = useViewerStore.getState();
    const roundTripped = JSON.parse(JSON.stringify(rawState)) as ViewerState;

    expect(roundTripped).toEqual(extractDataState());
  });

  it("contains zero Three.js or engine imports in viewerStore.ts", () => {
    const storePath = path.resolve(__dirname, "..", "viewerStore.ts");
    const source = fs.readFileSync(storePath, "utf8");

    expect(source).not.toMatch(/\bfrom\s+["']three(?:\/[^"']*)?["']/);
    expect(source).not.toMatch(/\bfrom\s+["']@\/engine\//);
  });
});
