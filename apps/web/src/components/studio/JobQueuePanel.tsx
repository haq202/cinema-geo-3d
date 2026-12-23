"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { ApiError, listJobs, sanitizeStorageAssetUrl } from "@/lib/api";
import type { BoundingBox, JobDto, JobStatus, LocationDto } from "@/lib/types";

export const MIN_JOB_POLL_INTERVAL_MS = 3_000;
export const DEFAULT_JOB_POLL_INTERVAL_MS = 3_000;

export type JobStatusFilter = "all" | JobStatus;

export interface JobQueuePanelProps {
  locations?: LocationDto[];
  refreshKey?: number;
  pollIntervalMs?: number;
}

const SLUG_REGEX = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const CONTROL_CHARS_REGEX = /[\x00-\x1f\x7f]/g;
const MAX_ERROR_MESSAGE_LENGTH = 300;

const STATUS_FILTERS: ReadonlyArray<{ value: JobStatusFilter; label: string }> = [
  { value: "all", label: "All" },
  { value: "queued", label: "Queued" },
  { value: "processing", label: "Processing" },
  { value: "completed", label: "Completed" },
  { value: "failed", label: "Failed" },
];

const STATUS_BADGE_CLASSES: Record<JobStatus, string> = {
  queued: "border-cinema-border bg-cinema-elevated text-cinema-muted",
  processing: "border-cinema-cyan/40 bg-sky-950/40 text-cinema-cyan",
  completed: "border-emerald-500/40 bg-emerald-950/40 text-emerald-300",
  failed: "border-red-500/40 bg-red-950/40 text-red-300",
};

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === "AbortError";
}

function sanitizeText(raw: string, fallback: string): string {
  const cleaned = raw.replace(CONTROL_CHARS_REGEX, " ").trim();
  if (!cleaned) {
    return fallback;
  }
  return cleaned.length > MAX_ERROR_MESSAGE_LENGTH
    ? `${cleaned.slice(0, MAX_ERROR_MESSAGE_LENGTH)}...`
    : cleaned;
}

function formatSafeApiError(error: unknown, fallback: string): string {
  if (error instanceof ApiError) {
    return sanitizeText(error.message, fallback);
  }
  return fallback;
}

function isValidSlug(slug: string | undefined): slug is string {
  return typeof slug === "string" && slug.length > 0 && slug.length <= 100 && SLUG_REGEX.test(slug);
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) {
    return "0 B";
  }
  if (bytes < 1024) {
    return `${Math.round(bytes)} B`;
  }
  const units = ["KB", "MB", "GB", "TB"] as const;
  let value = bytes / 1024;
  let index = 0;
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024;
    index += 1;
  }
  const unit = units[index] ?? "TB";
  return `${value.toFixed(value >= 100 ? 0 : value >= 10 ? 1 : 2)} ${unit}`;
}

function formatBoundingBox(bbox: BoundingBox): string {
  const dx = Math.abs(bbox.max[0] - bbox.min[0]);
  const dy = Math.abs(bbox.max[1] - bbox.min[1]);
  const dz = Math.abs(bbox.max[2] - bbox.min[2]);
  if (![dx, dy, dz].every((n) => Number.isFinite(n))) {
    return "N/A";
  }
  return `${dx.toFixed(1)}m × ${dy.toFixed(1)}m × ${dz.toFixed(1)}m`;
}

function resolveSafeResultUrl(url: string | null): string | null {
  if (!url) {
    return null;
  }
  try {
    return sanitizeStorageAssetUrl(url);
  } catch {
    return null;
  }
}

export function JobQueuePanel({
  locations = [],
  refreshKey = 0,
  pollIntervalMs = DEFAULT_JOB_POLL_INTERVAL_MS,
}: JobQueuePanelProps) {
  const [statusFilter, setStatusFilter] = useState<JobStatusFilter>("all");
  const [jobs, setJobs] = useState<JobDto[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [manualTick, setManualTick] = useState(0);

  const effectivePollMs = Number.isFinite(pollIntervalMs)
    ? Math.max(MIN_JOB_POLL_INTERVAL_MS, pollIntervalMs)
    : MIN_JOB_POLL_INTERVAL_MS;

  const locationById = useMemo(() => {
    const map = new Map<string, LocationDto>();
    for (const loc of locations) {
      map.set(loc.id, loc);
    }
    return map;
  }, [locations]);

  const hasActiveJobs = useMemo(
    () => jobs.some((job) => job.status === "queued" || job.status === "processing"),
    [jobs],
  );

  useEffect(() => {
    let isMounted = true;
    let pollTimerId: ReturnType<typeof setTimeout> | null = null;
    let activeController: AbortController | null = null;

    const clearPollTimer = () => {
      if (pollTimerId !== null) {
        clearTimeout(pollTimerId);
        pollTimerId = null;
      }
    };

    const fetchJobsPage = async (isInitialLoad: boolean) => {
      if (!isMounted) {
        return;
      }

      clearPollTimer();
      activeController?.abort();

      const controller = new AbortController();
      activeController = controller;

      if (isInitialLoad) {
        setLoading(true);
        setErrorMessage(null);
      }

      try {
        const response = await listJobs(
          {
            limit: 20,
            offset: 0,
            status: statusFilter === "all" ? undefined : statusFilter,
          },
          { signal: controller.signal },
        );

        if (!isMounted || controller.signal.aborted) {
          return;
        }

        setJobs(response.items);
        setTotal(response.total);
        setErrorMessage(null);
        setLoading(false);

        const activePresent = response.items.some(
          (job) => job.status === "queued" || job.status === "processing",
        );

        if (activePresent) {
          pollTimerId = setTimeout(() => {
            void fetchJobsPage(false);
          }, effectivePollMs);
        }
      } catch (error: unknown) {
        if (!isMounted || controller.signal.aborted || isAbortError(error)) {
          return;
        }
        setErrorMessage(formatSafeApiError(error, "Unable to load reconstruction jobs."));
        setLoading(false);
      }
    };

    void fetchJobsPage(true);

    return () => {
      isMounted = false;
      clearPollTimer();
      activeController?.abort();
      activeController = null;
    };
  }, [statusFilter, refreshKey, manualTick, effectivePollMs]);

  return (
    <section
      aria-label="Reconstruction job queue"
      data-testid="job-queue-panel"
      className="flex flex-col gap-4 rounded-xl border border-cinema-border bg-cinema-surface p-5 shadow-lg"
    >
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-cinema-border pb-4">
        <div>
          <div className="flex items-center gap-2.5">
            <h2 className="text-base font-semibold text-cinema-text">Reconstruction Queue</h2>
            {hasActiveJobs ? (
              <span
                data-testid="job-polling-indicator"
                className="inline-flex items-center gap-1.5 rounded-full border border-cinema-cyan/40 bg-sky-950/40 px-2.5 py-0.5 text-[11px] font-medium text-cinema-cyan"
              >
                <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-cinema-cyan" />
                Live polling ({Math.round(effectivePollMs / 1000)}s)
              </span>
            ) : null}
          </div>
          <p className="mt-0.5 text-xs text-cinema-muted">
            {loading ? "Loading jobs..." : `${total} job${total === 1 ? "" : "s"}`}
          </p>
        </div>

        <button
          type="button"
          onClick={() => setManualTick((t) => t + 1)}
          data-testid="job-queue-refresh"
          className="h-8 rounded-lg border border-cinema-border bg-cinema-elevated px-3 text-xs font-medium text-cinema-text transition-colors hover:border-cinema-accent hover:text-cinema-accent"
        >
          Refresh
        </button>
      </div>

      <div
        role="group"
        aria-label="Filter jobs by status"
        className="flex flex-wrap items-center gap-1.5"
      >
        {STATUS_FILTERS.map((filter) => {
          const isActive = statusFilter === filter.value;
          return (
            <button
              key={filter.value}
              type="button"
              aria-pressed={isActive}
              onClick={() => setStatusFilter(filter.value)}
              data-testid={`job-filter-${filter.value}`}
              className={`rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors ${
                isActive
                  ? "border-cinema-accent bg-cinema-accent/15 text-cinema-accent"
                  : "border-cinema-border bg-cinema-bg text-cinema-muted hover:border-cinema-muted hover:text-cinema-text"
              }`}
            >
              {filter.label}
            </button>
          );
        })}
      </div>

      {errorMessage ? (
        <div
          role="alert"
          data-testid="job-queue-error"
          className="flex items-center justify-between gap-3 rounded-lg border border-red-500/40 bg-red-950/30 px-3.5 py-2.5 text-xs text-red-300"
        >
          <span>{errorMessage}</span>
          <button
            type="button"
            onClick={() => setManualTick((t) => t + 1)}
            className="shrink-0 rounded border border-red-400/40 px-2.5 py-1 font-medium text-red-200 hover:bg-red-900/40"
          >
            Retry
          </button>
        </div>
      ) : null}

      {loading && jobs.length === 0 ? (
        <div data-testid="job-queue-loading" className="space-y-3">
          {Array.from({ length: 3 }).map((_, idx) => (
            <div
              key={idx}
              className="h-24 animate-pulse rounded-lg border border-cinema-border bg-cinema-elevated/60"
            />
          ))}
        </div>
      ) : jobs.length === 0 ? (
        <div
          data-testid="job-queue-empty"
          className="rounded-lg border border-dashed border-cinema-border bg-cinema-bg/50 px-4 py-8 text-center text-xs text-cinema-muted"
        >
          No reconstruction jobs match the selected filter.
        </div>
      ) : (
        <ul data-testid="job-queue-list" className="space-y-3">
          {jobs.map((job) => {
            const location = locationById.get(job.location_id);
            const safeSlug = location && isValidSlug(location.slug) ? location.slug : null;
            const safeResultUrl = resolveSafeResultUrl(job.result_asset_url);

            return (
              <li
                key={job.id}
                data-testid={`job-item-${job.id}`}
                className="flex flex-col gap-3 rounded-lg border border-cinema-border bg-cinema-bg p-4"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        data-testid={`job-status-${job.id}`}
                        className={`rounded border px-2 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-wider ${STATUS_BADGE_CLASSES[job.status]}`}
                      >
                        {job.status}
                      </span>
                      <span className="truncate font-mono text-xs text-cinema-text">
                        {location ? location.name : job.location_id}
                      </span>
                    </div>
                    <p className="mt-1 truncate font-mono text-[11px] text-cinema-muted">
                      Job {job.id} · Attempt {job.attempts}
                    </p>
                  </div>

                  {job.status === "completed" && safeSlug ? (
                    <Link
                      href={`/locations/${safeSlug}`}
                      data-testid={`job-viewer-link-${job.id}`}
                      className="inline-flex h-8 shrink-0 items-center rounded-lg bg-cinema-accent px-3 text-xs font-semibold text-cinema-bg transition-colors hover:bg-cinema-accent-hover"
                    >
                      Open 3D Viewer →
                    </Link>
                  ) : null}
                </div>

                {job.status === "completed" && job.metadata ? (
                  <dl
                    data-testid={`job-metadata-${job.id}`}
                    className="grid grid-cols-2 gap-2 rounded-lg border border-cinema-border/70 bg-cinema-surface p-3 text-xs sm:grid-cols-3 lg:grid-cols-6"
                  >
                    <div>
                      <dt className="text-[10px] uppercase tracking-wider text-cinema-muted">
                        Triangles
                      </dt>
                      <dd className="mt-0.5 font-mono font-medium text-cinema-text">
                        {job.metadata.triangle_count.toLocaleString("en-US")}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-[10px] uppercase tracking-wider text-cinema-muted">
                        Meshes
                      </dt>
                      <dd className="mt-0.5 font-mono font-medium text-cinema-text">
                        {job.metadata.mesh_count}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-[10px] uppercase tracking-wider text-cinema-muted">
                        Nodes
                      </dt>
                      <dd className="mt-0.5 font-mono font-medium text-cinema-text">
                        {job.metadata.node_count}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-[10px] uppercase tracking-wider text-cinema-muted">
                        Asset Size
                      </dt>
                      <dd className="mt-0.5 font-mono font-medium text-cinema-text">
                        {formatBytes(job.metadata.byte_size)}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-[10px] uppercase tracking-wider text-cinema-muted">
                        Bounds
                      </dt>
                      <dd className="mt-0.5 font-mono font-medium text-cinema-text">
                        {formatBoundingBox(job.metadata.bounding_box)}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-[10px] uppercase tracking-wider text-cinema-muted">
                        Format
                      </dt>
                      <dd className="mt-0.5 font-mono font-medium text-cinema-text">
                        GLB v{job.metadata.glb_version}
                      </dd>
                    </div>
                  </dl>
                ) : null}

                {safeResultUrl && job.status === "completed" ? (
                  <p className="truncate font-mono text-[11px] text-cinema-muted">
                    Asset: {safeResultUrl}
                  </p>
                ) : null}

                {job.status === "failed" && job.error_message ? (
                  <p
                    role="status"
                    data-testid={`job-error-${job.id}`}
                    className="rounded border border-red-500/30 bg-red-950/20 px-2.5 py-1.5 text-xs text-red-300"
                  >
                    {sanitizeText(job.error_message, "Reconstruction failed.")}
                  </p>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
