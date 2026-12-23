import { create } from "zustand";

export type CompareMode = "off" | "split" | "overlay";
export type ViewerLoadState = "idle" | "loading" | "ready" | "error";
export type ViewerCameraMode = "first-person" | "third-person";

export interface SelectedHit {
  meshName: string;
  point: [number, number, number];
  distance: number;
}

export interface ViewerInteractPoint {
  id: string;
  nodeName: string;
  label: string;
  position: [number, number, number];
}

export interface TeleportRequest {
  position: [number, number, number];
  interactId: string | null;
  nonce: number;
}

export interface ViewerState {
  activeSceneId: string | null;
  isPlaying: boolean;
  timelineProgress: number;
  durationSec: number;
  exposure: number;
  ambientIntensity: number;
  bloomEnabled: boolean;
  compareMode: CompareMode;
  compareSplit: number;
  selectedHit: SelectedHit | null;
  loadState: ViewerLoadState;
  loadProgress: number;
  errorMessage: string | null;
  isPointerLocked: boolean;
  cameraMode: ViewerCameraMode;
  interactPoints: ViewerInteractPoint[];
  nearbyInteractId: string | null;
  activeInteractId: string | null;
  teleportRequest: TeleportRequest | null;
}

export interface ViewerActions {
  setActiveSceneId: (sceneId: string | null) => void;
  setIsPlaying: (isPlaying: boolean) => void;
  togglePlaying: () => void;
  setTimelineProgress: (progress: number) => void;
  setDurationSec: (durationSec: number) => void;
  setExposure: (exposure: number) => void;
  setAmbientIntensity: (intensity: number) => void;
  setBloomEnabled: (enabled: boolean) => void;
  setCompareMode: (mode: CompareMode) => void;
  setCompareSplit: (split: number) => void;
  setSelectedHit: (hit: SelectedHit | null) => void;
  setLoadState: (loadState: ViewerLoadState, errorMessage?: string | null) => void;
  setLoadProgress: (progress: number) => void;
  setErrorMessage: (message: string | null) => void;
  setPointerLocked: (isPointerLocked: boolean) => void;
  setCameraMode: (cameraMode: ViewerCameraMode) => void;
  setInteractPoints: (points: ViewerInteractPoint[]) => void;
  setNearbyInteractId: (nearbyInteractId: string | null) => void;
  openInteractPanel: (interactId?: string | null) => void;
  closeInteractPanel: () => void;
  requestTeleport: (
    position: readonly [number, number, number],
    interactId?: string | null,
  ) => void;
  resetForScene: (sceneId?: string | null) => void;
  reset: () => void;
}

export type ViewerStore = ViewerState & ViewerActions;

export const EXPOSURE_MIN = 0.1;
export const EXPOSURE_MAX = 3.0;
export const AMBIENT_INTENSITY_MIN = 0;
export const AMBIENT_INTENSITY_MAX = 3.0;
export const COMPARE_SPLIT_MIN = 0;
export const COMPARE_SPLIT_MAX = 100;

export const INITIAL_VIEWER_STATE: ViewerState = {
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
};

function sanitizePoint3(
  point: readonly [number, number, number],
): [number, number, number] {
  return [
    Number.isFinite(point[0]) ? point[0] : 0,
    Number.isFinite(point[1]) ? point[1] : 0,
    Number.isFinite(point[2]) ? point[2] : 0,
  ];
}

function sanitizeInteractPoints(points: ViewerInteractPoint[]): ViewerInteractPoint[] {
  return points.map((pt) => ({
    id: String(pt.id),
    nodeName: String(pt.nodeName),
    label: String(pt.label),
    position: sanitizePoint3(pt.position),
  }));
}

function clampFinite(value: number, min: number, max: number, fallback: number): number {
  if (Number.isNaN(value)) {
    return fallback;
  }
  return Math.min(max, Math.max(min, value));
}

function sanitizeNonNegative(value: number, fallback: number): number {
  if (!Number.isFinite(value)) {
    return fallback;
  }
  return Math.max(0, value);
}

function sanitizeHit(hit: SelectedHit | null): SelectedHit | null {
  if (!hit) {
    return null;
  }
  const x = Number.isFinite(hit.point[0]) ? hit.point[0] : 0;
  const y = Number.isFinite(hit.point[1]) ? hit.point[1] : 0;
  const z = Number.isFinite(hit.point[2]) ? hit.point[2] : 0;
  return {
    meshName: String(hit.meshName),
    point: [x, y, z],
    distance: Number.isFinite(hit.distance) ? hit.distance : 0,
  };
}

/**
 * Pure UI state store for the 3D viewer. Holds strictly JSON-serializable state
 * and zero Three.js imports or object references.
 */
export const useViewerStore = create<ViewerStore>((set) => ({
  ...INITIAL_VIEWER_STATE,

  setActiveSceneId: (activeSceneId) => set({ activeSceneId }),

  setIsPlaying: (isPlaying) => set({ isPlaying: Boolean(isPlaying) }),

  togglePlaying: () => set((state) => ({ isPlaying: !state.isPlaying })),

  setTimelineProgress: (progress) =>
    set((state) => ({
      timelineProgress: clampFinite(progress, 0, 1, state.timelineProgress),
    })),

  setDurationSec: (durationSec) =>
    set((state) => ({
      durationSec: sanitizeNonNegative(durationSec, state.durationSec),
    })),

  setExposure: (exposure) =>
    set((state) => ({
      exposure: clampFinite(exposure, EXPOSURE_MIN, EXPOSURE_MAX, state.exposure),
    })),

  setAmbientIntensity: (ambientIntensity) =>
    set((state) => ({
      ambientIntensity: clampFinite(
        ambientIntensity,
        AMBIENT_INTENSITY_MIN,
        AMBIENT_INTENSITY_MAX,
        state.ambientIntensity,
      ),
    })),

  setBloomEnabled: (bloomEnabled) => set({ bloomEnabled: Boolean(bloomEnabled) }),

  setCompareMode: (compareMode) => set({ compareMode }),

  setCompareSplit: (compareSplit) =>
    set((state) => ({
      compareSplit: clampFinite(
        compareSplit,
        COMPARE_SPLIT_MIN,
        COMPARE_SPLIT_MAX,
        state.compareSplit,
      ),
    })),

  setSelectedHit: (selectedHit) => set({ selectedHit: sanitizeHit(selectedHit) }),

  setLoadState: (loadState, errorMessage) =>
    set({
      loadState,
      errorMessage:
        loadState === "error" ? (errorMessage ?? "Failed to load scene") : (errorMessage ?? null),
    }),

  setLoadProgress: (progress) =>
    set((state) => ({
      loadProgress: clampFinite(progress, 0, 100, state.loadProgress),
    })),

  setErrorMessage: (errorMessage) => set({ errorMessage }),

  setPointerLocked: (isPointerLocked) =>
    set((state) => {
      const next = Boolean(isPointerLocked);
      return state.isPointerLocked === next ? state : { isPointerLocked: next };
    }),

  setCameraMode: (cameraMode) =>
    set((state) => (state.cameraMode === cameraMode ? state : { cameraMode })),

  setInteractPoints: (points) =>
    set((state) => {
      const sanitized = sanitizeInteractPoints(points);
      const validIds = new Set(sanitized.map((p) => p.id));
      return {
        interactPoints: sanitized,
        nearbyInteractId:
          state.nearbyInteractId && validIds.has(state.nearbyInteractId)
            ? state.nearbyInteractId
            : null,
        activeInteractId:
          state.activeInteractId && validIds.has(state.activeInteractId)
            ? state.activeInteractId
            : null,
      };
    }),

  setNearbyInteractId: (nearbyInteractId) =>
    set((state) =>
      state.nearbyInteractId === nearbyInteractId ? state : { nearbyInteractId },
    ),

  openInteractPanel: (interactId) =>
    set((state) => {
      const targetId = interactId !== undefined ? interactId : state.nearbyInteractId;
      if (!targetId) {
        return state;
      }
      return state.activeInteractId === targetId ? state : { activeInteractId: targetId };
    }),

  closeInteractPanel: () =>
    set((state) =>
      state.activeInteractId === null ? state : { activeInteractId: null },
    ),

  requestTeleport: (position, interactId = null) =>
    set((state) => ({
      teleportRequest: {
        position: sanitizePoint3(position),
        interactId: interactId ?? null,
        nonce: (state.teleportRequest?.nonce ?? 0) + 1,
      },
      activeInteractId: null,
    })),

  resetForScene: (sceneId = null) =>
    set({
      activeSceneId: sceneId,
      isPlaying: false,
      timelineProgress: 0,
      durationSec: 0,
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
    }),

  reset: () => set({ ...INITIAL_VIEWER_STATE }),
}));
