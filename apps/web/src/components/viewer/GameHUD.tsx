"use client";

import Link from "next/link";
import type { SceneDto } from "@/lib/types";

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
  return (
    <div
      data-testid="game-hud"
      className="pointer-events-none fixed inset-0 z-20 flex flex-col justify-between p-4 sm:p-5"
    >
      {/* Top Bar: Back button, Location Name, and optional compact scene pills */}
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

      {/* Center Reticle */}
      <div
        aria-hidden="true"
        data-testid="game-hud-reticle"
        className="pointer-events-none fixed left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2"
      >
        <div className="h-2.5 w-2.5 rounded-full border border-white/80 bg-white/25 shadow-[0_0_4px_rgba(0,0,0,0.85)]" />
      </div>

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
