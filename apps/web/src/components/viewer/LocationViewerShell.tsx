"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  CanvasContainer,
  type CanvasContainerProps,
} from "@/components/viewer/CanvasContainer";
import { GameHUD } from "@/components/viewer/GameHUD";
import { ApiError, getLocationBySlug, sanitizeStorageAssetUrl } from "@/lib/api";
import type { LocationWithScenesDto, SceneDto } from "@/lib/types";
import { useViewerStore } from "@/store/viewerStore";

export interface LocationViewerShellProps {
  slug: string;
  createSceneManager?: CanvasContainerProps["createSceneManager"];
}

export { isValidLocationSlug } from "@/lib/slug";

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === "AbortError";
}

function sanitizeSceneForViewer(scene: SceneDto | null): SceneDto | null {
  if (!scene) {
    return null;
  }
  try {
    const safeUrl = sanitizeStorageAssetUrl(scene.asset_url);
    return safeUrl === scene.asset_url ? scene : { ...scene, asset_url: safeUrl };
  } catch {
    return null;
  }
}

export function LocationViewerShell({
  slug,
  createSceneManager,
}: LocationViewerShellProps) {
  const [location, setLocation] = useState<LocationWithScenesDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [notFoundState, setNotFoundState] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [selectedSceneId, setSelectedSceneId] = useState<string | null>(null);
  const [reloadTick, setReloadTick] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    useViewerStore.getState().reset();
    setLocation(null);
    setSelectedSceneId(null);
    setNotFoundState(false);
    setErrorMessage(null);
    setLoading(true);

    getLocationBySlug(slug, { signal: controller.signal })
      .then((data) => {
        if (controller.signal.aborted) {
          return;
        }
        setLocation(data);
        const firstPublished = data.scenes.find((scene) => scene.is_published) ?? null;
        setSelectedSceneId(firstPublished ? firstPublished.id : null);
        setLoading(false);
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted || isAbortError(error)) {
          return;
        }
        if (error instanceof ApiError && error.status === 404) {
          setNotFoundState(true);
          setLoading(false);
          return;
        }
        const message =
          error instanceof ApiError
            ? error.message
            : error instanceof Error
              ? error.message
              : "Failed to load location.";
        setErrorMessage(message);
        setLoading(false);
      });

    return () => {
      controller.abort();
      useViewerStore.getState().reset();
    };
  }, [slug, reloadTick]);

  const publishedScenes = useMemo(
    () => (location ? location.scenes.filter((scene) => scene.is_published) : []),
    [location],
  );

  const rawActiveScene = useMemo(() => {
    if (publishedScenes.length === 0) {
      return null;
    }
    return (
      publishedScenes.find((scene) => scene.id === selectedSceneId) ??
      publishedScenes[0] ??
      null
    );
  }, [publishedScenes, selectedSceneId]);

  const activeScene = useMemo(
    () => sanitizeSceneForViewer(rawActiveScene),
    [rawActiveScene],
  );

  const handleSelectScene = useCallback((sceneId: string) => {
    setSelectedSceneId(sceneId);
    useViewerStore.getState().resetForScene(sceneId);
  }, []);

  if (loading) {
    return (
      <div
        data-testid="viewer-loading-state"
        className="mx-auto flex w-full max-w-7xl flex-col gap-4 px-4 py-8 sm:px-6"
      >
        <div className="h-8 w-64 animate-pulse rounded bg-cinema-elevated" />
        <div className="h-[60vh] w-full animate-pulse rounded-xl border border-cinema-border bg-cinema-surface" />
      </div>
    );
  }

  if (notFoundState) {
    return (
      <div
        data-testid="viewer-not-found-state"
        className="mx-auto flex max-w-xl flex-col items-center justify-center gap-4 px-4 py-20 text-center"
      >
        <span className="rounded-full border border-cinema-border bg-cinema-surface px-3 py-1 font-mono text-xs text-cinema-accent">
          404
        </span>
        <h1 className="text-2xl font-semibold text-cinema-text">Location Not Found</h1>
        <p className="text-sm text-cinema-muted">
          No 3D cinema location was found for slug{" "}
          <code className="font-mono text-cinema-text">{slug}</code>.
        </p>
        <Link
          href="/"
          className="rounded-lg bg-cinema-accent px-4 py-2 text-xs font-semibold text-cinema-bg transition-colors hover:bg-cinema-accent-hover"
        >
          Back to Explore
        </Link>
      </div>
    );
  }

  if (errorMessage || !location) {
    return (
      <div
        role="alert"
        data-testid="viewer-error-state"
        className="mx-auto flex max-w-xl flex-col items-center justify-center gap-4 px-4 py-20 text-center"
      >
        <h1 className="text-lg font-semibold text-red-400">Unable to Load Location</h1>
        <p className="text-sm text-cinema-muted">
          {errorMessage ?? "An unexpected error occurred."}
        </p>
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => setReloadTick((tick) => tick + 1)}
            data-testid="viewer-retry-button"
            className="rounded-lg bg-cinema-accent px-4 py-2 text-xs font-semibold text-cinema-bg transition-colors hover:bg-cinema-accent-hover"
          >
            Retry
          </button>
          <Link
            href="/"
            className="rounded-lg border border-cinema-border bg-cinema-surface px-4 py-2 text-xs font-medium text-cinema-text hover:border-cinema-accent"
          >
            Back to Explore
          </Link>
        </div>
      </div>
    );
  }

  if (publishedScenes.length === 0) {
    return (
      <section
        data-testid="viewer-empty-scenes-state"
        className="mx-auto my-12 flex max-w-xl flex-col items-center justify-center gap-3 rounded-xl border border-cinema-border bg-cinema-surface p-12 text-center"
      >
        <h1 className="text-base font-semibold text-cinema-text">
          No Published 3D Scenes Yet
        </h1>
        <p className="max-w-md text-sm text-cinema-muted">
          This location does not have any published 3D scenes available for viewing.
        </p>
        <div className="flex items-center gap-3">
          <Link
            href="/studio"
            className="rounded-lg bg-cinema-accent px-4 py-2 text-xs font-semibold text-cinema-bg transition-colors hover:bg-cinema-accent-hover"
          >
            Upload in Studio
          </Link>
          <Link
            href="/"
            className="rounded-lg border border-cinema-border bg-cinema-elevated px-4 py-2 text-xs font-medium text-cinema-text hover:border-cinema-accent"
          >
            Back to Explore
          </Link>
        </div>
      </section>
    );
  }

  if (!activeScene) {
    return (
      <section
        role="alert"
        data-testid="viewer-invalid-asset-state"
        className="mx-auto my-12 flex max-w-xl flex-col items-center justify-center gap-3 rounded-xl border border-red-500/40 bg-cinema-surface p-12 text-center"
      >
        <h1 className="text-base font-semibold text-red-400">
          Scene Asset URL Blocked
        </h1>
        <p className="max-w-md text-sm text-cinema-muted">
          The selected scene references an invalid or unsafe storage asset path.
        </p>
        <Link
          href="/"
          className="rounded-lg border border-cinema-border bg-cinema-elevated px-4 py-2 text-xs font-medium text-cinema-text hover:border-cinema-accent"
        >
          Back to Explore
        </Link>
      </section>
    );
  }

  return (
    <div
      data-testid="viewer-shell"
      className="fixed inset-0 z-50 h-screen w-screen overflow-hidden bg-cinema-bg"
    >
      <CanvasContainer
        scene={activeScene}
        createSceneManager={createSceneManager}
      />
      <GameHUD
        locationName={location.name}
        scenes={publishedScenes}
        activeSceneId={activeScene.id}
        onSelectScene={handleSelectScene}
      />
    </div>
  );
}
