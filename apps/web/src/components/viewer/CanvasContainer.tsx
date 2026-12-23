"use client";

import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from "react";
import {
  SceneManager,
  type SceneLoadInput,
  type SceneManagerOptions,
} from "@/engine/SceneManager";
import type { SceneDto } from "@/lib/types";
import { useViewerStore } from "@/store/viewerStore";

export interface CanvasContainerHandle {
  resetCamera: () => void;
  resize: () => void;
}

export interface CanvasContainerProps {
  scene?: SceneDto | SceneLoadInput | null;
  className?: string;
  resetTrigger?: number;
  createSceneManager?: (options: SceneManagerOptions) => SceneManager;
}

function defaultCreateSceneManager(options: SceneManagerOptions): SceneManager {
  return new SceneManager(options);
}

function clampProgressPercent(value: number): number {
  if (!Number.isFinite(value)) {
    return 0;
  }
  return Math.min(100, Math.max(0, Math.round(value)));
}

/**
 * Client-side 3D viewport wrapper that mounts SceneManager once, syncs commands
 * imperatively via Zustand subscribe(), handles ResizeObserver, and guarantees
 * deterministic VRAM disposal on unmount without per-frame React re-renders.
 */
export const CanvasContainer = forwardRef<CanvasContainerHandle, CanvasContainerProps>(
  function CanvasContainer(
    { scene = null, className = "", resetTrigger, createSceneManager = defaultCreateSceneManager },
    ref,
  ) {
    const containerRef = useRef<HTMLDivElement | null>(null);
    const sceneManagerRef = useRef<SceneManager | null>(null);
    const latestSceneRef = useRef<SceneDto | SceneLoadInput | null>(scene);

    const [contextLost, setContextLost] = useState(false);

    const loadState = useViewerStore((state) => state.loadState);
    const loadProgress = useViewerStore((state) => state.loadProgress);
    const errorMessage = useViewerStore((state) => state.errorMessage);

    const resetCamera = useCallback(() => {
      const manager = sceneManagerRef.current;
      if (!manager || manager.isDisposed) {
        return;
      }
      useViewerStore.getState().setIsPlaying(false);
      manager.pause();
      const currentAsset = manager.getCurrentAsset();
      const box =
        currentAsset && !currentAsset.stats.boundingBox.isEmpty()
          ? currentAsset.stats.boundingBox
          : null;
      manager.frameCameraToBox3(box);
    }, []);

    const triggerResize = useCallback(() => {
      const manager = sceneManagerRef.current;
      if (!manager || manager.isDisposed) {
        return;
      }
      manager.resize();
    }, []);

    useImperativeHandle(
      ref,
      () => ({
        resetCamera,
        resize: triggerResize,
      }),
      [resetCamera, triggerResize],
    );

    useEffect(() => {
      const container = containerRef.current;
      if (!container) {
        return;
      }

      let syncingFromEngine = false;
      let manager: SceneManager | null = null;
      let resizeObserver: ResizeObserver | null = null;
      let unsubscribeStore: (() => void) | null = null;

      try {
        manager = createSceneManager({
          container,
          onLoadState: (nextState, message) => {
            useViewerStore.getState().setLoadState(nextState, message ?? null);
          },
          onProgress: (progressPercent) => {
            useViewerStore.getState().setLoadProgress(clampProgressPercent(progressPercent));
          },
          onHit: (hit) => {
            useViewerStore.getState().setSelectedHit(hit);
          },
          onTimelineProgress: (progress, isPlaying, durationSec) => {
            syncingFromEngine = true;
            try {
              const store = useViewerStore.getState();
              if (store.durationSec !== durationSec) {
                store.setDurationSec(durationSec);
              }
              if (store.timelineProgress !== progress) {
                store.setTimelineProgress(progress);
              }
              if (store.isPlaying !== isPlaying) {
                store.setIsPlaying(isPlaying);
              }
            } finally {
              syncingFromEngine = false;
            }
          },
          onPlaybackChange: (isPlaying) => {
            syncingFromEngine = true;
            try {
              const store = useViewerStore.getState();
              if (store.isPlaying !== isPlaying) {
                store.setIsPlaying(isPlaying);
              }
            } finally {
              syncingFromEngine = false;
            }
          },
          onContextLost: () => {
            setContextLost(true);
          },
          onContextRestored: () => {
            setContextLost(false);
          },
        });

        sceneManagerRef.current = manager;

        const initialState = useViewerStore.getState();
        manager.setExposure(initialState.exposure);
        manager.setAmbientIntensity(initialState.ambientIntensity);
        manager.setBloomEnabled(initialState.bloomEnabled);

        unsubscribeStore = useViewerStore.subscribe((state, prevState) => {
          if (!manager || manager.isDisposed) {
            return;
          }
          if (!syncingFromEngine) {
            if (state.isPlaying !== prevState.isPlaying) {
              manager.setPlaying(state.isPlaying);
            }
            if (state.timelineProgress !== prevState.timelineProgress) {
              manager.seek(state.timelineProgress);
            }
          }
          if (state.exposure !== prevState.exposure) {
            manager.setExposure(state.exposure);
          }
          if (state.ambientIntensity !== prevState.ambientIntensity) {
            manager.setAmbientIntensity(state.ambientIntensity);
          }
          if (state.bloomEnabled !== prevState.bloomEnabled) {
            manager.setBloomEnabled(state.bloomEnabled);
          }
        });

        if (typeof ResizeObserver !== "undefined") {
          resizeObserver = new ResizeObserver((entries) => {
            if (!manager || manager.isDisposed) {
              return;
            }
            const entry = entries[0];
            if (
              entry &&
              entry.contentRect &&
              entry.contentRect.width > 0 &&
              entry.contentRect.height > 0
            ) {
              manager.resize(
                Math.floor(entry.contentRect.width),
                Math.floor(entry.contentRect.height),
              );
            } else {
              manager.resize();
            }
          });
          resizeObserver.observe(container);
        }
      } catch (error) {
        const message =
          error instanceof Error
            ? error.message
            : "WebGL is unavailable or failed to initialize.";
        useViewerStore.getState().setLoadState("error", message);
      }

      return () => {
        if (unsubscribeStore) {
          unsubscribeStore();
          unsubscribeStore = null;
        }
        if (resizeObserver) {
          resizeObserver.disconnect();
          resizeObserver = null;
        }
        sceneManagerRef.current = null;
        if (manager) {
          manager.dispose();
        }
      };
    }, [createSceneManager]);

    useEffect(() => {
      latestSceneRef.current = scene;
      const manager = sceneManagerRef.current;
      if (!manager || manager.isDisposed || !scene) {
        return;
      }

      const store = useViewerStore.getState();
      store.resetForScene(scene.id ?? null);

      const config = scene.scene_config;
      if (config) {
        if (typeof config.exposure === "number" && Number.isFinite(config.exposure)) {
          store.setExposure(config.exposure);
        }
        if (
          typeof config.ambient_intensity === "number" &&
          Number.isFinite(config.ambient_intensity)
        ) {
          store.setAmbientIntensity(config.ambient_intensity);
        }
      }

      void manager.loadScene(scene).catch(() => {
        // Error state is propagated through SceneManager's onLoadState callback.
      });
    }, [scene]);

    useEffect(() => {
      if (resetTrigger !== undefined && resetTrigger > 0) {
        resetCamera();
      }
    }, [resetTrigger, resetCamera]);

    const handleRetry = useCallback(() => {
      const manager = sceneManagerRef.current;
      const currentScene = latestSceneRef.current;
      if (!manager || manager.isDisposed || !currentScene) {
        return;
      }
      useViewerStore.getState().resetForScene(currentScene.id ?? null);
      void manager.loadScene(currentScene).catch(() => {
        // Error state is propagated through SceneManager's onLoadState callback.
      });
    }, []);

    const clampedProgress = clampProgressPercent(loadProgress);
    const showErrorOverlay = contextLost || loadState === "error";
    const resolvedErrorMessage = contextLost
      ? "WebGL graphics context was lost. Attempting to restore viewport..."
      : (errorMessage ?? "Unable to initialize 3D viewport.");

    return (
      <div
        className={`relative h-full w-full overflow-hidden bg-cinema-bg ${className}`.trim()}
        data-testid="canvas-container-root"
      >
        <div
          ref={containerRef}
          className="h-full w-full"
          data-testid="canvas-mount-target"
          aria-label="Interactive 3D scene viewport"
        />

        {loadState === "loading" && !showErrorOverlay ? (
          <div
            role="status"
            aria-live="polite"
            className="pointer-events-none absolute inset-0 z-20 flex flex-col items-center justify-center bg-cinema-bg/75 backdrop-blur-sm"
            data-testid="canvas-loading-overlay"
          >
            <div className="w-64 max-w-[85%] rounded-lg border border-cinema-border bg-cinema-surface/95 p-4 shadow-xl">
              <div className="mb-2 flex items-center justify-between text-xs font-medium text-cinema-text">
                <span>Loading 3D Scene</span>
                <span className="font-mono text-cinema-accent">{clampedProgress}%</span>
              </div>
              <div
                role="progressbar"
                aria-label="Loading 3D scene"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={clampedProgress}
                className="h-2 w-full overflow-hidden rounded-full bg-cinema-elevated"
              >
                <div
                  className="h-full rounded-full bg-cinema-accent transition-[width] duration-150 ease-out"
                  style={{ width: `${clampedProgress}%` }}
                />
              </div>
            </div>
          </div>
        ) : null}

        {showErrorOverlay ? (
          <div
            role="alert"
            aria-live="assertive"
            className="absolute inset-0 z-30 flex items-center justify-center bg-cinema-bg/90 p-6 backdrop-blur-sm"
            data-testid="canvas-error-overlay"
          >
            <div className="max-w-md rounded-xl border border-red-500/40 bg-cinema-surface p-5 text-center shadow-2xl">
              <h2 className="text-sm font-semibold uppercase tracking-wider text-red-400">
                3D Viewport Unavailable
              </h2>
              <p className="mt-2 text-sm text-cinema-muted">{resolvedErrorMessage}</p>
              {!contextLost && scene && sceneManagerRef.current ? (
                <button
                  type="button"
                  onClick={handleRetry}
                  className="mt-4 rounded-md bg-cinema-accent px-4 py-1.5 text-xs font-semibold text-cinema-bg transition-colors hover:bg-cinema-accent-hover"
                >
                  Retry Load
                </button>
              ) : null}
            </div>
          </div>
        ) : null}
      </div>
    );
  },
);
