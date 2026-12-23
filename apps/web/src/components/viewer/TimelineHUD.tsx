"use client";

import { useMemo } from "react";
import type { CameraKeyframe, SceneDto } from "@/lib/types";
import {
  AMBIENT_INTENSITY_MAX,
  AMBIENT_INTENSITY_MIN,
  EXPOSURE_MAX,
  EXPOSURE_MIN,
  useViewerStore,
} from "@/store/viewerStore";

export interface KeyframeMarker {
  index: number;
  label: string;
  timestampSec: number;
  relativeSec: number;
  progress: number;
}

export interface TimelineHUDProps {
  scene?: Pick<SceneDto, "id" | "title" | "scene_config"> | null;
  onResetCamera?: () => void;
  className?: string;
}

export function clampScrubberProgress(value: number): number {
  if (!Number.isFinite(value)) {
    return 0;
  }
  if (value <= 0) {
    return 0;
  }
  if (value >= 1) {
    return 1;
  }
  return value;
}

export function deriveKeyframeMarkers(
  keyframes: readonly CameraKeyframe[] | null | undefined,
): KeyframeMarker[] {
  if (!Array.isArray(keyframes) || keyframes.length === 0) {
    return [];
  }

  const valid = keyframes.filter(
    (kf) =>
      kf !== null &&
      kf !== undefined &&
      typeof kf.timestamp_sec === "number" &&
      Number.isFinite(kf.timestamp_sec),
  );
  if (valid.length === 0) {
    return [];
  }

  const sorted = [...valid].sort((a, b) => a.timestamp_sec - b.timestamp_sec);
  const first = sorted[0];
  const last = sorted[sorted.length - 1];
  const startSec = first ? first.timestamp_sec : 0;
  const endSec = last ? last.timestamp_sec : startSec;
  const spanSec = Math.max(0, endSec - startSec);

  return sorted.map((kf, index) => {
    const relativeSec = Math.max(0, kf.timestamp_sec - startSec);
    const progress =
      sorted.length >= 2 && spanSec > 0 ? clampScrubberProgress(relativeSec / spanSec) : 0;
    return {
      index,
      label: `KF ${index + 1}`,
      timestampSec: kf.timestamp_sec,
      relativeSec,
      progress,
    };
  });
}

export function formatTimecode(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) {
    return "00:00.0";
  }
  const mins = Math.floor(seconds / 60);
  const secs = seconds - mins * 60;
  const minsStr = String(mins).padStart(2, "0");
  const secsStr = secs.toFixed(1).padStart(4, "0");
  return `${minsStr}:${secsStr}`;
}

/**
 * Cinema playback, keyframe jump, lighting controls, and raycast hit inspector HUD.
 */
export function TimelineHUD({
  scene = null,
  onResetCamera,
  className = "",
}: TimelineHUDProps) {
  const isPlaying = useViewerStore((state) => state.isPlaying);
  const timelineProgress = useViewerStore((state) => state.timelineProgress);
  const durationSec = useViewerStore((state) => state.durationSec);
  const exposure = useViewerStore((state) => state.exposure);
  const ambientIntensity = useViewerStore((state) => state.ambientIntensity);
  const bloomEnabled = useViewerStore((state) => state.bloomEnabled);
  const selectedHit = useViewerStore((state) => state.selectedHit);

  const togglePlaying = useViewerStore((state) => state.togglePlaying);
  const setIsPlaying = useViewerStore((state) => state.setIsPlaying);
  const setTimelineProgress = useViewerStore((state) => state.setTimelineProgress);
  const setExposure = useViewerStore((state) => state.setExposure);
  const setAmbientIntensity = useViewerStore((state) => state.setAmbientIntensity);
  const setBloomEnabled = useViewerStore((state) => state.setBloomEnabled);
  const setSelectedHit = useViewerStore((state) => state.setSelectedHit);

  const keyframeMarkers = useMemo(
    () => deriveKeyframeMarkers(scene?.scene_config?.keyframes),
    [scene?.scene_config?.keyframes],
  );

  const clampedProgress = clampScrubberProgress(timelineProgress);
  const hasAnimation = keyframeMarkers.length >= 2 || durationSec > 0;
  const effectiveDuration =
    durationSec > 0
      ? durationSec
      : (keyframeMarkers[keyframeMarkers.length - 1]?.relativeSec ?? 0);
  const currentTimeSec = clampedProgress * effectiveDuration;

  const handleScrubChange = (rawValue: string) => {
    const parsed = Number.parseFloat(rawValue);
    setTimelineProgress(clampScrubberProgress(parsed));
  };

  const handleJumpToKeyframe = (marker: KeyframeMarker) => {
    setIsPlaying(false);
    setTimelineProgress(clampScrubberProgress(marker.progress));
  };

  return (
    <section
      aria-label="Cinema timeline and lighting controls"
      className={`pointer-events-auto flex flex-col gap-3 rounded-xl border border-cinema-border bg-cinema-surface/90 p-3.5 text-cinema-text shadow-2xl backdrop-blur-md ${className}`.trim()}
      data-testid="timeline-hud"
    >
      {/* Playback + Timeline Scrubber */}
      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          onClick={togglePlaying}
          disabled={!hasAnimation}
          aria-label={isPlaying ? "Pause camera animation" : "Play camera animation"}
          aria-pressed={isPlaying}
          data-testid="hud-play-pause"
          className="inline-flex h-8 min-w-[4.5rem] items-center justify-center rounded-md bg-cinema-accent px-3 text-xs font-semibold text-cinema-bg transition-colors hover:bg-cinema-accent-hover disabled:cursor-not-allowed disabled:bg-cinema-elevated disabled:text-cinema-muted"
        >
          {isPlaying ? "Pause" : "Play"}
        </button>

        <div className="flex min-w-[10rem] flex-1 items-center gap-2.5">
          <input
            type="range"
            min={0}
            max={1}
            step={0.001}
            value={clampedProgress}
            disabled={!hasAnimation}
            onChange={(event) => handleScrubChange(event.target.value)}
            aria-label="Camera timeline scrubber"
            data-testid="hud-scrubber"
            className="cinema-range disabled:cursor-not-allowed disabled:opacity-50"
          />
          <span
            className="shrink-0 font-mono text-[11px] text-cinema-muted"
            data-testid="hud-timecode"
          >
            {formatTimecode(currentTimeSec)} / {formatTimecode(effectiveDuration)}
          </span>
        </div>

        <button
          type="button"
          onClick={() => onResetCamera?.()}
          aria-label="Reset camera view"
          data-testid="hud-reset-camera"
          className="inline-flex h-8 items-center rounded-md border border-cinema-border bg-cinema-elevated px-2.5 text-xs font-medium text-cinema-text transition-colors hover:border-cinema-accent hover:text-cinema-accent"
        >
          Reset Camera
        </button>
      </div>

      {/* Keyframe Jump Buttons */}
      {keyframeMarkers.length > 0 ? (
        <div
          className="flex flex-wrap items-center gap-1.5"
          role="group"
          aria-label="Camera keyframes"
          data-testid="hud-keyframes"
        >
          <span className="mr-1 text-[11px] font-medium uppercase tracking-wider text-cinema-muted">
            Keyframes
          </span>
          {keyframeMarkers.map((marker) => {
            const isActive = Math.abs(clampedProgress - marker.progress) < 0.02;
            return (
              <button
                key={`${marker.index}-${marker.timestampSec}`}
                type="button"
                onClick={() => handleJumpToKeyframe(marker)}
                aria-label={`Jump to ${marker.label} at ${marker.relativeSec.toFixed(1)}s`}
                data-testid={`hud-keyframe-${marker.index}`}
                className={`rounded border px-2 py-0.5 font-mono text-[11px] transition-colors ${
                  isActive
                    ? "border-cinema-accent bg-cinema-accent/20 text-cinema-accent"
                    : "border-cinema-border bg-cinema-elevated text-cinema-muted hover:border-cinema-muted hover:text-cinema-text"
                }`}
              >
                {marker.label} ({marker.relativeSec.toFixed(1)}s)
              </button>
            );
          })}
        </div>
      ) : null}

      {/* Lighting & Post-Processing Controls */}
      <div className="grid grid-cols-1 gap-3 border-t border-cinema-border/70 pt-2.5 sm:grid-cols-3 sm:items-center">
        <label className="flex flex-col gap-1">
          <span className="flex items-center justify-between text-[11px] text-cinema-muted">
            <span>Exposure</span>
            <span className="font-mono text-cinema-text">{exposure.toFixed(2)}</span>
          </span>
          <input
            type="range"
            min={EXPOSURE_MIN}
            max={EXPOSURE_MAX}
            step={0.05}
            value={exposure}
            onChange={(event) => setExposure(Number.parseFloat(event.target.value))}
            aria-label="Exposure"
            data-testid="hud-exposure-slider"
            className="cinema-range"
          />
        </label>

        <label className="flex flex-col gap-1">
          <span className="flex items-center justify-between text-[11px] text-cinema-muted">
            <span>Ambient</span>
            <span className="font-mono text-cinema-text">{ambientIntensity.toFixed(2)}</span>
          </span>
          <input
            type="range"
            min={AMBIENT_INTENSITY_MIN}
            max={AMBIENT_INTENSITY_MAX}
            step={0.05}
            value={ambientIntensity}
            onChange={(event) => setAmbientIntensity(Number.parseFloat(event.target.value))}
            aria-label="Ambient intensity"
            data-testid="hud-ambient-slider"
            className="cinema-range"
          />
        </label>

        <div className="flex items-center justify-between sm:justify-end sm:gap-3">
          <span className="text-[11px] text-cinema-muted">Bloom</span>
          <button
            type="button"
            role="switch"
            aria-checked={bloomEnabled}
            aria-label="Toggle bloom post-processing"
            data-testid="hud-bloom-toggle"
            onClick={() => setBloomEnabled(!bloomEnabled)}
            className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border transition-colors ${
              bloomEnabled
                ? "border-cinema-accent bg-cinema-accent"
                : "border-cinema-border bg-cinema-elevated"
            }`}
          >
            <span
              className={`inline-block h-4 w-4 transform rounded-full bg-cinema-bg transition-transform ${
                bloomEnabled ? "translate-x-6" : "translate-x-1"
              }`}
            />
          </button>
        </div>
      </div>

      {/* Compact Raycast Hit Inspector */}
      <div
        className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-cinema-border/70 bg-cinema-bg/60 px-2.5 py-1.5 text-[11px]"
        data-testid="hud-hit-inspector"
      >
        {selectedHit ? (
          <>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono">
              <span className="font-semibold text-cinema-cyan">
                {selectedHit.meshName || "(unnamed mesh)"}
              </span>
              <span className="text-cinema-muted">
                [{selectedHit.point.map((coord) => coord.toFixed(2)).join(", ")}]
              </span>
              <span className="text-cinema-text">{selectedHit.distance.toFixed(2)} m</span>
            </div>
            <button
              type="button"
              onClick={() => setSelectedHit(null)}
              aria-label="Clear selected hit"
              className="rounded px-1.5 py-0.5 text-[10px] text-cinema-muted transition-colors hover:bg-cinema-elevated hover:text-cinema-text"
            >
              Clear
            </button>
          </>
        ) : (
          <span className="text-cinema-muted">
            Click any mesh in the 3D viewport to inspect coordinates.
          </span>
        )}
      </div>
    </section>
  );
}
