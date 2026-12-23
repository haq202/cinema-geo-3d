"use client";

import { useEffect } from "react";
import Link from "next/link";
import type { SceneDto } from "@/lib/types";
import { useViewerStore } from "@/store/viewerStore";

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

  const nearbyPoint =
    nearbyInteractId !== null
      ? (interactPoints.find((point) => point.id === nearbyInteractId) ?? null)
      : null;

  const activePoint =
    activeInteractId !== null
      ? (interactPoints.find((point) => point.id === activeInteractId) ?? null)
      : null;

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
              {isPointerLocked
                ? "Mouse Locked · Esc to unlock"
                : "Click canvas to look around"}
            </span>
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

      {/* Center Reticle */}
      <div
        aria-hidden="true"
        data-testid="game-hud-reticle"
        className="pointer-events-none fixed left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2"
      >
        <div className="h-2.5 w-2.5 rounded-full border border-white/80 bg-white/25 shadow-[0_0_4px_rgba(0,0,0,0.85)]" />
      </div>

      {/* [E] Proximity / Reticle Interaction Prompt */}
      {nearbyPoint && !activePoint ? (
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

      {/* Interaction Info & Fast-Travel Action Panel */}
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
