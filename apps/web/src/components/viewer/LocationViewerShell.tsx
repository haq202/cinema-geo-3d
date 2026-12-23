"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  CanvasContainer,
  type CanvasContainerProps,
} from "@/components/viewer/CanvasContainer";
import { CompareOverlay } from "@/components/viewer/CompareOverlay";
import { TimelineHUD } from "@/components/viewer/TimelineHUD";
import { ApiError, getLocationBySlug, sanitizeStorageAssetUrl } from "@/lib/api";
import type { BoundingBox, LocationWithScenesDto, SceneDto } from "@/lib/types";
import { useViewerStore } from "@/store/viewerStore";

export interface LocationViewerShellProps {
  slug: string;
  createSceneManager?: CanvasContainerProps["createSceneManager"];
}

const LOCATION_SLUG_REGEX = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const MAX_SLUG_LENGTH = 100;

export function isValidLocationSlug(slug: unknown): slug is string {
  return (
    typeof slug === "string" &&
    slug.length > 0 &&
    slug.length <= MAX_SLUG_LENGTH &&
    LOCATION_SLUG_REGEX.test(slug)
  );
}

export function formatAssetSizeBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) {
    return "0 B";
  }
  if (bytes < 1024) {
    return `${Math.round(bytes)} B`;
  }
  const units = ["KB", "MB", "GB", "TB"];
  let value = bytes / 1024;
  let unitIndex = 0;
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }
  return `${value.toFixed(value >= 100 ? 0 : value >= 10 ? 1 : 2)} ${units[unitIndex]}`;
}

export function formatTriangleCount(count: number): string {
  if (!Number.isFinite(count) || count < 0) {
    return "0";
  }
  return Math.round(count).toLocaleString("en-US");
}

export function formatBoundingBox(bbox: BoundingBox | null | undefined): string {
  if (!bbox) {
    return "N/A";
  }
  const dx = Math.abs(bbox.max[0] - bbox.min[0]);
  const dy = Math.abs(bbox.max[1] - bbox.min[1]);
  const dz = Math.abs(bbox.max[2] - bbox.min[2]);
  if (![dx, dy, dz].every((n) => Number.isFinite(n))) {
    return "N/A";
  }
  return `${dx.toFixed(1)}m × ${dy.toFixed(1)}m × ${dz.toFixed(1)}m`;
}

export function formatGeoCoordinates(lat: number, lon: number): string {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
    return "N/A";
  }
  return `${lat.toFixed(5)}, ${lon.toFixed(5)}`;
}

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
  const [resetTrigger, setResetTrigger] = useState(0);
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

  const handleResetCamera = useCallback(() => {
    setResetTrigger((prev) => prev + 1);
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

  return (
    <div
      data-testid="viewer-shell"
      className="mx-auto flex w-full max-w-7xl flex-col gap-4 px-4 py-6 sm:px-6"
    >
      {/* Header & Scene Selector Tabs */}
      <div className="flex flex-col justify-between gap-4 border-b border-cinema-border pb-4 lg:flex-row lg:items-end">
        <div>
          <div className="flex flex-wrap items-center gap-2 text-xs text-cinema-muted">
            <Link href="/" className="hover:text-cinema-accent">
              Explore
            </Link>
            <span aria-hidden="true">/</span>
            <span className="font-mono text-cinema-text">{location.slug}</span>
          </div>
          <h1 className="mt-1 text-2xl font-semibold text-cinema-text" data-testid="viewer-location-name">
            {location.name}
          </h1>
          {location.description ? (
            <p className="mt-1 max-w-3xl text-sm text-cinema-muted">{location.description}</p>
          ) : null}
        </div>

        {publishedScenes.length > 0 ? (
          <div
            role="tablist"
            aria-label="Published 3D scenes"
            data-testid="viewer-scene-tabs"
            className="flex flex-wrap items-center gap-1.5"
          >
            {publishedScenes.map((scene) => {
              const isSelected = rawActiveScene?.id === scene.id;
              return (
                <button
                  key={scene.id}
                  type="button"
                  role="tab"
                  aria-selected={isSelected}
                  data-testid={`scene-tab-${scene.id}`}
                  onClick={() => handleSelectScene(scene.id)}
                  className={`rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors ${
                    isSelected
                      ? "border-cinema-accent bg-cinema-accent text-cinema-bg"
                      : "border-cinema-border bg-cinema-surface text-cinema-muted hover:border-cinema-muted hover:text-cinema-text"
                  }`}
                >
                  {scene.title}
                </button>
              );
            })}
          </div>
        ) : null}
      </div>

      {/* Main 3D Viewport or Empty-Scene State */}
      {publishedScenes.length === 0 ? (
        <section
          data-testid="viewer-empty-scenes-state"
          className="flex flex-col items-center justify-center gap-3 rounded-xl border border-cinema-border bg-cinema-surface p-12 text-center"
        >
          <h2 className="text-base font-semibold text-cinema-text">
            No Published 3D Scenes Yet
          </h2>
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
              Browse Locations
            </Link>
          </div>
        </section>
      ) : !activeScene ? (
        <section
          role="alert"
          data-testid="viewer-invalid-asset-state"
          className="flex flex-col items-center justify-center gap-3 rounded-xl border border-red-500/40 bg-cinema-surface p-12 text-center"
        >
          <h2 className="text-base font-semibold text-red-400">
            Scene Asset URL Blocked
          </h2>
          <p className="max-w-md text-sm text-cinema-muted">
            The selected scene references an invalid or unsafe storage asset path.
          </p>
        </section>
      ) : (
        <div className="flex flex-col gap-3">
          <div className="relative h-[62vh] min-h-[420px] w-full overflow-hidden rounded-xl border border-cinema-border bg-cinema-bg shadow-2xl">
            <CanvasContainer
              scene={activeScene}
              resetTrigger={resetTrigger}
              createSceneManager={createSceneManager}
            />
            <CompareOverlay
              thumbnailUrl={location.thumbnail_url}
              filmTitle={location.film_title}
              locationName={location.name}
            />
          </div>

          <TimelineHUD scene={activeScene} onResetCamera={handleResetCamera} />
        </div>
      )}

      {/* Technical Metadata Bar */}
      <section
        aria-label="Scene technical metadata"
        data-testid="viewer-metadata-panel"
        className="grid grid-cols-2 gap-3 rounded-xl border border-cinema-border bg-cinema-surface p-4 sm:grid-cols-3 lg:grid-cols-5"
      >
        <div>
          <dt className="text-[11px] uppercase tracking-wider text-cinema-muted">Film Title</dt>
          <dd className="mt-1 text-sm font-medium text-cinema-text" data-testid="meta-film-title">
            {location.film_title ?? "—"}
          </dd>
        </div>

        <div>
          <dt className="text-[11px] uppercase tracking-wider text-cinema-muted">
            Coordinates (WGS84)
          </dt>
          <dd className="mt-1 font-mono text-xs text-cinema-text" data-testid="meta-coordinates">
            {formatGeoCoordinates(location.location.lat, location.location.lon)}
          </dd>
        </div>

        <div>
          <dt className="text-[11px] uppercase tracking-wider text-cinema-muted">Triangles</dt>
          <dd className="mt-1 font-mono text-xs text-cinema-text" data-testid="meta-triangles">
            {rawActiveScene ? formatTriangleCount(rawActiveScene.triangle_count) : "—"}
          </dd>
        </div>

        <div>
          <dt className="text-[11px] uppercase tracking-wider text-cinema-muted">Asset Size</dt>
          <dd className="mt-1 font-mono text-xs text-cinema-text" data-testid="meta-asset-size">
            {rawActiveScene ? formatAssetSizeBytes(rawActiveScene.asset_size_bytes) : "—"}
          </dd>
        </div>

        <div>
          <dt className="text-[11px] uppercase tracking-wider text-cinema-muted">Bounding Box</dt>
          <dd className="mt-1 font-mono text-xs text-cinema-text" data-testid="meta-bounding-box">
            {rawActiveScene ? formatBoundingBox(rawActiveScene.bounding_box) : "—"}
          </dd>
        </div>
      </section>
    </div>
  );
}
