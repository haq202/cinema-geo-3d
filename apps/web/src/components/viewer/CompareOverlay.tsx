"use client";

import { useCallback, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { sanitizeStorageAssetUrl } from "@/lib/api";
import {
  COMPARE_SPLIT_MAX,
  COMPARE_SPLIT_MIN,
  useViewerStore,
  type CompareMode,
} from "@/store/viewerStore";

export interface CompareOverlayProps {
  thumbnailUrl?: string | null;
  filmTitle?: string | null;
  locationName?: string | null;
  className?: string;
}

const KEYBOARD_STEP_NORMAL = 2;
const KEYBOARD_STEP_FAST = 10;

export function resolveSafeThumbnailUrl(
  thumbnailUrl: string | null | undefined,
): string | null {
  if (!thumbnailUrl || typeof thumbnailUrl !== "string") {
    return null;
  }
  const trimmed = thumbnailUrl.trim();
  if (!trimmed) {
    return null;
  }
  try {
    return sanitizeStorageAssetUrl(trimmed);
  } catch {
    return null;
  }
}

export function clampComparePercent(value: number, fallback = 50): number {
  if (!Number.isFinite(value)) {
    return fallback;
  }
  return Math.min(COMPARE_SPLIT_MAX, Math.max(COMPARE_SPLIT_MIN, value));
}

export function computeSplitClipPath(splitPercent: number): string {
  const clamped = clampComparePercent(splitPercent);
  const rightInset = Math.max(0, Math.min(100, 100 - clamped));
  return `inset(0 ${rightInset}% 0 0)`;
}

export function computeOverlayOpacity(blendPercent: number): number {
  const clamped = clampComparePercent(blendPercent);
  return Number((clamped / 100).toFixed(4));
}

export function computeSplitFromPointer(
  clientX: number,
  rectLeft: number,
  rectWidth: number,
): number {
  if (!Number.isFinite(clientX) || !Number.isFinite(rectLeft) || !Number.isFinite(rectWidth)) {
    return 50;
  }
  if (rectWidth <= 0) {
    return 50;
  }
  const rawPercent = ((clientX - rectLeft) / rectWidth) * 100;
  return clampComparePercent(rawPercent);
}

export function computeNextSplitOnKey(
  currentSplit: number,
  key: string,
  shiftKey = false,
): number | null {
  const step = shiftKey ? KEYBOARD_STEP_FAST : KEYBOARD_STEP_NORMAL;
  const current = clampComparePercent(currentSplit);

  switch (key) {
    case "ArrowLeft":
    case "ArrowDown":
      return clampComparePercent(current - step);
    case "ArrowRight":
    case "ArrowUp":
      return clampComparePercent(current + step);
    case "Home":
      return COMPARE_SPLIT_MIN;
    case "End":
      return COMPARE_SPLIT_MAX;
    default:
      return null;
  }
}

const COMPARE_MODES: ReadonlyArray<{ mode: CompareMode; label: string }> = [
  { mode: "off", label: "Off" },
  { mode: "split", label: "Split" },
  { mode: "overlay", label: "Overlay" },
];

/**
 * Cinema reference still comparison overlay supporting off, draggable/keyboard split,
 * and adjustable opacity blend modes with strict /storage/* URL sanitization.
 */
export function CompareOverlay({
  thumbnailUrl = null,
  filmTitle = null,
  locationName = null,
  className = "",
}: CompareOverlayProps) {
  const compareMode = useViewerStore((state) => state.compareMode);
  const compareSplit = useViewerStore((state) => state.compareSplit);
  const setCompareMode = useViewerStore((state) => state.setCompareMode);
  const setCompareSplit = useViewerStore((state) => state.setCompareSplit);

  const stageRef = useRef<HTMLDivElement | null>(null);
  const [isDragging, setIsDragging] = useState(false);

  const safeThumbnailUrl = resolveSafeThumbnailUrl(thumbnailUrl);
  const clampedSplit = clampComparePercent(compareSplit);
  const displayTitle = filmTitle?.trim() || locationName?.trim() || "Cinema Reference";

  const updateSplitFromClientX = useCallback(
    (clientX: number) => {
      const stage = stageRef.current;
      if (!stage) {
        return;
      }
      const rect = stage.getBoundingClientRect();
      setCompareSplit(computeSplitFromPointer(clientX, rect.left, rect.width));
    },
    [setCompareSplit],
  );

  const handleDividerPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    setIsDragging(true);
    if (typeof event.currentTarget.setPointerCapture === "function") {
      try {
        event.currentTarget.setPointerCapture(event.pointerId);
      } catch {
        // Ignore capture errors in synthetic test environments.
      }
    }
    updateSplitFromClientX(event.clientX);
  };

  const handleDividerPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    if (!isDragging) {
      return;
    }
    updateSplitFromClientX(event.clientX);
  };

  const handleDividerPointerUp = (event: PointerEvent<HTMLDivElement>) => {
    if (!isDragging) {
      return;
    }
    setIsDragging(false);
    if (typeof event.currentTarget.releasePointerCapture === "function") {
      try {
        event.currentTarget.releasePointerCapture(event.pointerId);
      } catch {
        // Ignore capture errors in synthetic test environments.
      }
    }
  };

  const handleDividerKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const next = computeNextSplitOnKey(clampedSplit, event.key, event.shiftKey);
    if (next !== null) {
      event.preventDefault();
      setCompareSplit(next);
    }
  };

  return (
    <div
      ref={stageRef}
      className={`pointer-events-none absolute inset-0 z-10 overflow-hidden ${className}`.trim()}
      data-testid="compare-overlay-root"
    >
      {/* Active comparison layer */}
      {compareMode !== "off" ? (
        <div
          className="pointer-events-none absolute inset-0"
          style={
            compareMode === "split"
              ? { clipPath: computeSplitClipPath(clampedSplit) }
              : { opacity: computeOverlayOpacity(clampedSplit) }
          }
          data-testid="compare-reference-layer"
        >
          {safeThumbnailUrl ? (
            /* eslint-disable-next-line @next/next/no-img-element */
            <img
              src={safeThumbnailUrl}
              alt={`${displayTitle} cinema reference still`}
              draggable={false}
              className="h-full w-full select-none object-cover"
              data-testid="compare-reference-image"
            />
          ) : (
            <div
              className="flex h-full w-full flex-col items-center justify-center bg-cinema-surface/80 p-6 text-center backdrop-blur-sm"
              data-testid="compare-placeholder"
            >
              <span className="rounded border border-cinema-border bg-cinema-elevated px-2.5 py-1 text-[11px] font-semibold uppercase tracking-wider text-cinema-accent">
                {displayTitle}
              </span>
              <p className="mt-2 max-w-xs text-xs text-cinema-muted">
                No verified cinema reference still is available for this location.
              </p>
            </div>
          )}

          <div className="absolute left-3 top-3 rounded-md border border-cinema-border bg-cinema-bg/80 px-2.5 py-1 text-xs font-medium text-cinema-text backdrop-blur-sm">
            <span className="mr-1.5 text-[10px] uppercase tracking-wider text-cinema-accent">
              Ref
            </span>
            <span>{displayTitle}</span>
          </div>
        </div>
      ) : null}

      {/* Draggable / keyboard-accessible split divider */}
      {compareMode === "split" ? (
        <div
          role="slider"
          tabIndex={0}
          aria-label="Reference comparison split position"
          aria-orientation="horizontal"
          aria-valuemin={COMPARE_SPLIT_MIN}
          aria-valuemax={COMPARE_SPLIT_MAX}
          aria-valuenow={Math.round(clampedSplit)}
          aria-valuetext={`${Math.round(clampedSplit)}% reference`}
          onPointerDown={handleDividerPointerDown}
          onPointerMove={handleDividerPointerMove}
          onPointerUp={handleDividerPointerUp}
          onPointerCancel={handleDividerPointerUp}
          onKeyDown={handleDividerKeyDown}
          style={{ left: `${clampedSplit}%` }}
          data-testid="compare-split-divider"
          className="pointer-events-auto absolute inset-y-0 z-20 w-5 -translate-x-1/2 cursor-ew-resize select-none focus-visible:outline-none"
        >
          <div className="mx-auto h-full w-0.5 bg-cinema-accent shadow-[0_0_10px_rgba(229,169,59,0.75)]" />
          <div className="absolute left-1/2 top-1/2 flex h-9 w-5 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border border-cinema-accent bg-cinema-bg/95 text-[10px] font-bold text-cinema-accent shadow-lg">
            ||
          </div>
        </div>
      ) : null}

      {/* Mode switcher & opacity slider bar */}
      <div
        className="pointer-events-auto absolute right-3 top-3 z-30 flex flex-wrap items-center gap-2 rounded-lg border border-cinema-border bg-cinema-surface/90 px-2.5 py-1.5 text-xs shadow-xl backdrop-blur-md"
        data-testid="compare-controls"
      >
        <div className="flex items-center gap-1" role="group" aria-label="Compare mode">
          {COMPARE_MODES.map(({ mode, label }) => {
            const active = compareMode === mode;
            return (
              <button
                key={mode}
                type="button"
                onClick={() => setCompareMode(mode)}
                aria-pressed={active}
                data-testid={`compare-mode-${mode}`}
                className={`rounded px-2 py-1 text-[11px] font-medium transition-colors ${
                  active
                    ? "bg-cinema-accent text-cinema-bg"
                    : "text-cinema-muted hover:bg-cinema-elevated hover:text-cinema-text"
                }`}
              >
                {label}
              </button>
            );
          })}
        </div>

        {compareMode === "overlay" ? (
          <label className="flex items-center gap-2 border-l border-cinema-border pl-2">
            <span className="text-[11px] text-cinema-muted">Opacity</span>
            <input
              type="range"
              min={COMPARE_SPLIT_MIN}
              max={COMPARE_SPLIT_MAX}
              step={1}
              value={clampedSplit}
              onChange={(event) =>
                setCompareSplit(clampComparePercent(Number.parseFloat(event.target.value)))
              }
              aria-label="Reference overlay opacity"
              data-testid="compare-opacity-slider"
              className="cinema-range w-20"
            />
            <span className="w-8 text-right font-mono text-[11px] text-cinema-text">
              {Math.round(clampedSplit)}%
            </span>
          </label>
        ) : null}
      </div>
    </div>
  );
}
