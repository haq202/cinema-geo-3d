"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import type { SceneDto } from "@/lib/types";
import { useViewerStore, type ViewerInteractPoint } from "@/store/viewerStore";

export const PLAYER_RESPAWN_EVENT = "player:respawn";
export const VIEWER_TOGGLE_OVERVIEW_EVENT = "viewer:toggle-overview";
export const VIEWER_VIEW_MODE_CHANGE_EVENT = "viewer:view-mode-change";
export const RESPAWN_TOAST_DURATION_MS = 3000;
export const ELEVATOR_FLOORS = ["1F", "2F", "3F", "4F"] as const;
export type ElevatorFloor = (typeof ELEVATOR_FLOORS)[number];
export type ViewerMode = "walk" | "overview";

export interface PlayerRespawnNoticeDetail {
  reason?: "below-min-y" | "out-of-bounds";
  position?: [number, number, number];
}

export interface ViewerModeChangeDetail {
  mode?: ViewerMode;
}

export interface GameHUDProps {
  locationName: string;
  scenes: SceneDto[];
  activeSceneId: string | null;
  onSelectScene: (sceneId: string) => void;
}

const CONTROL_HINTS = [
  { key: "WASD", label: "Move" },
  { key: "Shift", label: "Sprint" },
  { key: "Space", label: "Jump" },
  { key: "V", label: "1P/3P" },
  { key: "O", label: "Overview" },
  { key: "E", label: "Interact" },
  { key: "Esc", label: "Unlock" },
] as const;

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) {
    return false;
  }
  const tag = target.tagName;
  return (
    tag === "INPUT" ||
    tag === "TEXTAREA" ||
    tag === "SELECT" ||
    target.isContentEditable
  );
}

function formatCoord(value: number): string {
  return Number.isFinite(value) ? value.toFixed(2) : "0.00";
}

export function isElevatorNodeName(nodeName: string): boolean {
  return /^INTERACT_elevator_/i.test(nodeName.trim());
}

export function extractElevatorFloor(
  nodeName: string,
  label?: string,
): ElevatorFloor | null {
  const candidates = [nodeName, label ?? ""];
  for (const raw of candidates) {
    const text = raw.trim();
    if (!text) {
      continue;
    }
    const fSuffixMatch = text.match(/(?:^|[_\-\s])([1-4])\s*f(?:$|[_\-\s])/i);
    if (fSuffixMatch?.[1]) {
      return `${fSuffixMatch[1]}F` as ElevatorFloor;
    }
    const fPrefixMatch = text.match(
      /(?:^|[_\-\s])(?:floor|fl|f)[_\-\s]*([1-4])(?:$|[_\-\s])/i,
    );
    if (fPrefixMatch?.[1]) {
      return `${fPrefixMatch[1]}F` as ElevatorFloor;
    }
    const trailingDigitMatch = text.match(/(?:^|[_\-\s])([1-4])$/);
    if (trailingDigitMatch?.[1]) {
      return `${trailingDigitMatch[1]}F` as ElevatorFloor;
    }
  }
  return null;
}

function extractElevatorBankKey(nodeName: string): string {
  return nodeName
    .trim()
    .replace(/^INTERACT_elevator_/i, "")
    .replace(/(?:^|[_\-\s])([1-4])\s*f(?:$|[_\-\s])/gi, " ")
    .replace(/(?:^|[_\-\s])(?:floor|fl|f)[_\-\s]*([1-4])(?:$|[_\-\s])/gi, " ")
    .replace(/(?:^|[_\-\s])([1-4])$/gi, " ")
    .replace(/[_\-\s]+/g, " ")
    .trim()
    .toLowerCase();
}

export interface ElevatorFloorOption {
  floor: ElevatorFloor;
  point: ViewerInteractPoint | null;
  isCurrent: boolean;
}

export function buildElevatorFloorOptions(
  activePoint: ViewerInteractPoint,
  interactPoints: readonly ViewerInteractPoint[],
): ElevatorFloorOption[] {
  const currentFloor = extractElevatorFloor(activePoint.nodeName, activePoint.label);
  const activeBankKey = extractElevatorBankKey(activePoint.nodeName);
  const elevatorPoints = interactPoints.filter((point) =>
    isElevatorNodeName(point.nodeName),
  );

  return ELEVATOR_FLOORS.map((floor) => {
    const matchingFloor = elevatorPoints.filter(
      (point) => extractElevatorFloor(point.nodeName, point.label) === floor,
    );
    const sameBankMatch =
      activeBankKey.length > 0
        ? matchingFloor.find(
            (point) => extractElevatorBankKey(point.nodeName) === activeBankKey,
          )
        : undefined;
    const targetPoint = sameBankMatch ?? matchingFloor[0] ?? null;
    const isCurrent =
      currentFloor === floor || (targetPoint !== null && targetPoint.id === activePoint.id);

    return {
      floor,
      point: targetPoint,
      isCurrent,
    };
  });
}

/**
 * Minimal game-like HUD overlaid on the full-window 3D viewport.
 * Pure React UI component with zero Three.js imports.
 */
export function GameHUD({
  locationName,
  scenes,
  activeSceneId,
  onSelectScene,
}: GameHUDProps) {
  const isPointerLocked = useViewerStore((state) => state.isPointerLocked);
  const cameraMode = useViewerStore((state) => state.cameraMode);
  const interactPoints = useViewerStore((state) => state.interactPoints);
  const nearbyInteractId = useViewerStore((state) => state.nearbyInteractId);
  const activeInteractId = useViewerStore((state) => state.activeInteractId);
  const openInteractPanel = useViewerStore((state) => state.openInteractPanel);
  const closeInteractPanel = useViewerStore((state) => state.closeInteractPanel);
  const requestTeleport = useViewerStore((state) => state.requestTeleport);

  const [respawnNotice, setRespawnNotice] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<ViewerMode>("walk");

  const nearbyPoint =
    nearbyInteractId !== null
      ? (interactPoints.find((point) => point.id === nearbyInteractId) ?? null)
      : null;

  const activePoint =
    activeInteractId !== null
      ? (interactPoints.find((point) => point.id === activeInteractId) ?? null)
      : null;

  const isElevatorPanel =
    activePoint !== null && isElevatorNodeName(activePoint.nodeName);

  const elevatorFloorOptions = useMemo(() => {
    if (!activePoint || !isElevatorPanel) {
      return [];
    }
    return buildElevatorFloorOptions(activePoint, interactPoints);
  }, [activePoint, isElevatorPanel, interactPoints]);

  useEffect(() => {
    let dismissTimer: ReturnType<typeof setTimeout> | null = null;

    const handleRespawn = (event: Event) => {
      const detail = (event as CustomEvent<PlayerRespawnNoticeDetail | undefined>).detail;
      const reason = detail?.reason;
      const message =
        reason === "below-min-y"
          ? "Bạn đã rơi ra khỏi bản đồ — đã đưa về điểm xuất phát"
          : "Bạn đã ra ngoài khu vực cho phép — đã đưa về điểm xuất phát";

      setRespawnNotice(message);
      if (dismissTimer !== null) {
        clearTimeout(dismissTimer);
      }
      dismissTimer = setTimeout(() => {
        setRespawnNotice(null);
        dismissTimer = null;
      }, RESPAWN_TOAST_DURATION_MS);
    };

    window.addEventListener(PLAYER_RESPAWN_EVENT, handleRespawn);
    return () => {
      window.removeEventListener(PLAYER_RESPAWN_EVENT, handleRespawn);
      if (dismissTimer !== null) {
        clearTimeout(dismissTimer);
      }
    };
  }, []);

  useEffect(() => {
    const handleViewModeChange = (event: Event) => {
      const detail = (event as CustomEvent<ViewerModeChangeDetail | undefined>).detail;
      if (detail?.mode === "overview" || detail?.mode === "walk") {
        setViewMode(detail.mode);
      }
    };

    window.addEventListener(VIEWER_VIEW_MODE_CHANGE_EVENT, handleViewModeChange);
    return () => {
      window.removeEventListener(VIEWER_VIEW_MODE_CHANGE_EVENT, handleViewModeChange);
    };
  }, []);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || isEditableTarget(event.target)) {
        return;
      }

      if (
        (event.key === "e" || event.key === "E") &&
        !event.repeat &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.altKey
      ) {
        if (activeInteractId === null && nearbyPoint !== null) {
          event.preventDefault();
          openInteractPanel(nearbyPoint.id);
        }
        return;
      }

      if (event.key === "Escape" && activeInteractId !== null) {
        event.preventDefault();
        closeInteractPanel();
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [activeInteractId, nearbyPoint, openInteractPanel, closeInteractPanel]);

  const cameraBadgeLabel = cameraMode === "third-person" ? "3P" : "1P";
  const isOverviewMode = viewMode === "overview";

  const handleToggleOverviewClick = () => {
    window.dispatchEvent(new CustomEvent(VIEWER_TOGGLE_OVERVIEW_EVENT));
  };

  return (
    <div
      data-testid="game-hud"
      className="pointer-events-none fixed inset-0 z-20 flex flex-col justify-between p-4 sm:p-5"
    >
      {/* Top Bar: Back button, Location Name, Status Badges, and optional compact scene pills */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="pointer-events-auto flex items-center gap-3 rounded-lg border border-cinema-border/80 bg-cinema-surface/80 px-3 py-2 backdrop-blur-md">
          <Link
            href="/"
            data-testid="game-hud-back-link"
            className="inline-flex items-center gap-1.5 rounded-md border border-cinema-border bg-cinema-elevated/90 px-2.5 py-1 text-xs font-medium text-cinema-text transition-colors hover:border-cinema-accent hover:text-cinema-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cinema-accent"
          >
            <span aria-hidden="true">←</span>
            <span>Explore</span>
          </Link>
          <h1
            data-testid="viewer-location-name"
            className="text-sm font-semibold tracking-wide text-cinema-text sm:text-base"
          >
            {locationName}
          </h1>
        </div>

        <div className="flex flex-wrap items-center justify-end gap-2">
          <div className="flex items-center gap-2 rounded-lg border border-cinema-border/80 bg-cinema-surface/80 px-3 py-1.5 text-xs backdrop-blur-md">
            <span
              data-testid="game-hud-camera-mode"
              className="inline-flex items-center gap-1 font-mono font-semibold text-cinema-accent"
            >
              <span>{cameraBadgeLabel}</span>
              <span className="text-[10px] font-normal text-cinema-muted">[V]</span>
            </span>
            <span className="h-3 w-px bg-cinema-border" aria-hidden="true" />
            <span
              data-testid="game-hud-pointer-lock-hint"
              className="text-[11px] text-cinema-muted"
            >
              {isOverviewMode
                ? "Aerial Orbit · Drag to rotate, Scroll to zoom"
                : isPointerLocked
                  ? "Mouse Locked · Esc to unlock"
                  : "Click canvas to look around"}
            </span>
            <span className="h-3 w-px bg-cinema-border" aria-hidden="true" />
            <button
              type="button"
              data-testid="game-hud-overview-toggle"
              aria-pressed={isOverviewMode}
              onClick={handleToggleOverviewClick}
              className={`pointer-events-auto inline-flex items-center gap-1 rounded border px-2 py-0.5 text-[11px] font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cinema-accent ${
                isOverviewMode
                  ? "border-cinema-accent bg-cinema-accent/20 text-cinema-accent"
                  : "border-cinema-border bg-cinema-elevated/90 text-cinema-text hover:border-cinema-accent hover:text-cinema-accent"
              }`}
            >
              {isOverviewMode ? "Walk [O]" : "Overview [O]"}
            </button>
          </div>

          {scenes.length > 1 ? (
            <div
              role="tablist"
              aria-label="Published 3D scenes"
              data-testid="viewer-scene-tabs"
              className="pointer-events-auto flex flex-wrap items-center gap-1.5 rounded-lg border border-cinema-border/80 bg-cinema-surface/80 p-1.5 backdrop-blur-md"
            >
              {scenes.map((scene) => {
                const isSelected = activeSceneId === scene.id;
                return (
                  <button
                    key={scene.id}
                    type="button"
                    role="tab"
                    aria-selected={isSelected}
                    data-testid={`scene-tab-${scene.id}`}
                    onClick={() => onSelectScene(scene.id)}
                    className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                      isSelected
                        ? "bg-cinema-accent text-cinema-bg"
                        : "text-cinema-muted hover:bg-cinema-elevated hover:text-cinema-text"
                    }`}
                  >
                    {scene.title}
                  </button>
                );
              })}
            </div>
          ) : null}
        </div>
      </div>

      {/* Out-of-Bounds Auto-Respawn Toast */}
      {respawnNotice ? (
        <div
          role="status"
          aria-live="polite"
          data-testid="game-hud-respawn-notice"
          className="pointer-events-none fixed left-1/2 top-16 z-30 -translate-x-1/2"
        >
          <div className="rounded-lg border border-amber-400/60 bg-cinema-surface/90 px-4 py-2 text-xs font-medium text-amber-200 shadow-lg backdrop-blur-md">
            {respawnNotice}
          </div>
        </div>
      ) : null}

      {/* Center Reticle */}
      {!isOverviewMode ? (
        <div
          aria-hidden="true"
          data-testid="game-hud-reticle"
          className="pointer-events-none fixed left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2"
        >
          <div className="h-2.5 w-2.5 rounded-full border border-white/80 bg-white/25 shadow-[0_0_4px_rgba(0,0,0,0.85)]" />
        </div>
      ) : null}

      {/* [E] Proximity / Reticle Interaction Prompt */}
      {!isOverviewMode && nearbyPoint && !activePoint ? (
        <div
          role="status"
          aria-live="polite"
          data-testid="game-hud-interact-prompt"
          className="pointer-events-none fixed bottom-20 left-1/2 z-30 -translate-x-1/2"
        >
          <div className="flex items-center gap-2.5 rounded-full border border-cinema-accent/70 bg-cinema-surface/90 px-4 py-2 text-xs font-medium text-cinema-text shadow-lg backdrop-blur-md">
            <kbd className="rounded border border-cinema-accent bg-cinema-accent/20 px-1.5 py-0.5 font-mono text-[11px] font-bold text-cinema-accent">
              E
            </kbd>
            <span>
              Nhấn [E] để tương tác ·{" "}
              <strong className="font-semibold text-cinema-accent">
                {nearbyPoint.label}
              </strong>
            </span>
          </div>
        </div>
      ) : null}

      {/* Interaction Info, Elevator Floor Selector, or Fast-Travel Action Panel */}
      {activePoint ? (
        <div
          role="dialog"
          aria-modal="false"
          aria-label={`Interaction point: ${activePoint.label}`}
          data-testid="game-hud-interact-panel"
          className="pointer-events-auto fixed left-1/2 top-1/2 z-40 w-[92vw] max-w-md -translate-x-1/2 -translate-y-1/2 rounded-xl border border-cinema-border bg-cinema-surface/95 p-5 shadow-2xl backdrop-blur-md"
        >
          <div className="flex items-start justify-between gap-3 border-b border-cinema-border pb-3">
            <div>
              <p className="font-mono text-[10px] uppercase tracking-widest text-cinema-accent">
                {activePoint.nodeName}
              </p>
              <h2
                data-testid="interact-panel-title"
                className="mt-0.5 text-base font-semibold text-cinema-text"
              >
                {activePoint.label}
              </h2>
              <p
                data-testid="interact-panel-coords"
                className="mt-1 font-mono text-[11px] text-cinema-muted"
              >
                XYZ ({formatCoord(activePoint.position[0])},{" "}
                {formatCoord(activePoint.position[1])},{" "}
                {formatCoord(activePoint.position[2])})
              </p>
            </div>
            <button
              type="button"
              onClick={closeInteractPanel}
              data-testid="interact-panel-close"
              aria-label="Close interaction panel"
              className="rounded-md border border-cinema-border bg-cinema-elevated px-2.5 py-1 text-xs font-medium text-cinema-text transition-colors hover:border-cinema-accent hover:text-cinema-accent"
            >
              Close [Esc]
            </button>
          </div>

          {isElevatorPanel ? (
            <div className="mt-4" data-testid="elevator-floor-selector">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-cinema-muted">
                Elevator Floor Selector (1F–4F)
              </p>
              <div className="mt-2 grid grid-cols-2 gap-2">
                {elevatorFloorOptions.map(({ floor, point, isCurrent }) => (
                  <button
                    key={floor}
                    type="button"
                    disabled={!point}
                    aria-current={isCurrent ? "true" : undefined}
                    data-current={isCurrent ? "true" : "false"}
                    data-testid={`elevator-floor-btn-${floor}`}
                    onClick={() => {
                      if (point) {
                        requestTeleport(point.position, point.id);
                      }
                    }}
                    className={`flex flex-col items-start rounded-lg border px-3 py-2.5 text-left transition-colors ${
                      !point
                        ? "cursor-not-allowed border-cinema-border/40 bg-cinema-bg/40 text-cinema-muted/50"
                        : isCurrent
                          ? "border-cinema-accent bg-cinema-accent/20 text-cinema-text ring-1 ring-cinema-accent/60"
                          : "border-cinema-border bg-cinema-bg/70 text-cinema-text hover:border-cinema-accent hover:bg-cinema-elevated"
                    }`}
                  >
                    <div className="flex w-full items-center justify-between gap-2">
                      <span className="font-mono text-sm font-bold text-cinema-accent">
                        {floor}
                      </span>
                      {isCurrent ? (
                        <span className="rounded bg-cinema-accent/25 px-1.5 py-0.5 text-[10px] font-semibold uppercase text-cinema-accent">
                          Current
                        </span>
                      ) : null}
                    </div>
                    <span className="mt-1 truncate text-xs font-medium">
                      {point ? point.label : "Unavailable"}
                    </span>
                    {point ? (
                      <span className="mt-0.5 font-mono text-[10px] text-cinema-muted">
                        ({formatCoord(point.position[0])}, {formatCoord(point.position[1])},{" "}
                        {formatCoord(point.position[2])})
                      </span>
                    ) : null}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <div className="mt-4">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-cinema-muted">
                Fast Travel ({interactPoints.length})
              </p>
              <div className="mt-2 flex max-h-52 flex-col gap-1.5 overflow-y-auto pr-1">
                {interactPoints.map((point) => {
                  const isCurrent = point.id === activePoint.id;
                  return (
                    <button
                      key={point.id}
                      type="button"
                      data-testid={`fast-travel-btn-${point.id}`}
                      onClick={() => requestTeleport(point.position, point.id)}
                      className={`flex items-center justify-between rounded-lg border px-3 py-2 text-left text-xs transition-colors ${
                        isCurrent
                          ? "border-cinema-accent/60 bg-cinema-accent/15 text-cinema-text"
                          : "border-cinema-border bg-cinema-bg/70 text-cinema-text hover:border-cinema-accent hover:bg-cinema-elevated"
                      }`}
                    >
                      <span className="font-medium">{point.label}</span>
                      <span className="font-mono text-[10px] text-cinema-muted">
                        ({formatCoord(point.position[0])}, {formatCoord(point.position[1])},{" "}
                        {formatCoord(point.position[2])})
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      ) : null}

      {/* Bottom Controls Hint */}
      <div className="flex justify-center">
        <div
          data-testid="game-hud-controls-hint"
          className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1 rounded-full border border-cinema-border/80 bg-cinema-surface/75 px-4 py-1.5 text-[11px] text-cinema-muted backdrop-blur-md"
        >
          {CONTROL_HINTS.map((hint) => (
            <span key={hint.key} className="inline-flex items-center gap-1">
              <kbd className="rounded border border-cinema-border bg-cinema-elevated px-1.5 py-0.5 font-mono text-[10px] font-semibold text-cinema-text">
                {hint.key}
              </kbd>
              <span>{hint.label}</span>
            </span>
          ))}
        </div>
      </div>
    </div>
  );
}
