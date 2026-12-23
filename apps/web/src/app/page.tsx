"use client";

import Link from "next/link";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import {
  ApiError,
  listLocations,
  type ListLocationsParams,
} from "@/lib/api";
import {
  DEFAULT_PAGE_LIMIT,
  MAX_GEO_RADIUS_METERS,
  computePaginationMeta,
  resolveSafeThumbnail,
  validateGeoFilter,
  type ValidatedGeoFilter,
} from "@/lib/explore";
import type { LocationDto } from "@/lib/types";

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === "AbortError";
}

function formatCoords(lat: number, lon: number): string {
  const latDir = lat >= 0 ? "N" : "S";
  const lonDir = lon >= 0 ? "E" : "W";
  return `${Math.abs(lat).toFixed(4)}° ${latDir}, ${Math.abs(lon).toFixed(4)}° ${lonDir}`;
}

export default function ExplorePage() {
  const [searchInput, setSearchInput] = useState("");
  const [latInput, setLatInput] = useState("");
  const [lonInput, setLonInput] = useState("");
  const [radiusInput, setRadiusInput] = useState("");
  const [validationError, setValidationError] = useState<string | null>(null);

  const [appliedQuery, setAppliedQuery] = useState("");
  const [appliedGeo, setAppliedGeo] = useState<ValidatedGeoFilter | null>(null);
  const [offset, setOffset] = useState(0);
  const [reloadTick, setReloadTick] = useState(0);

  const [items, setItems] = useState<LocationDto[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setErrorMessage(null);

    const params: ListLocationsParams = {
      limit: DEFAULT_PAGE_LIMIT,
      offset,
    };
    if (appliedQuery) {
      params.q = appliedQuery;
    }
    if (appliedGeo) {
      params.lat = appliedGeo.lat;
      params.lon = appliedGeo.lon;
      params.radius_m = appliedGeo.radius_m;
    }

    listLocations(params, { signal: controller.signal })
      .then((response) => {
        if (controller.signal.aborted) {
          return;
        }
        setItems(response.items);
        setTotal(response.total);
        setLoading(false);
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted || isAbortError(error)) {
          return;
        }
        const message =
          error instanceof ApiError
            ? error.message
            : error instanceof Error
              ? error.message
              : "Failed to load locations.";
        setErrorMessage(message);
        setLoading(false);
      });

    return () => {
      controller.abort();
    };
  }, [appliedQuery, appliedGeo, offset, reloadTick]);

  const handleApplyFilters = useCallback(
    (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      const geoResult = validateGeoFilter({
        lat: latInput,
        lon: lonInput,
        radiusM: radiusInput,
      });

      if (!geoResult.ok) {
        setValidationError(geoResult.error);
        return;
      }

      setValidationError(null);
      setAppliedQuery(searchInput.trim());
      setAppliedGeo(geoResult.value);
      setOffset(0);
    },
    [latInput, lonInput, radiusInput, searchInput],
  );

  const handleResetFilters = useCallback(() => {
    setSearchInput("");
    setLatInput("");
    setLonInput("");
    setRadiusInput("");
    setValidationError(null);
    setAppliedQuery("");
    setAppliedGeo(null);
    setOffset(0);
  }, []);

  const hasActiveFilters = Boolean(appliedQuery || appliedGeo);
  const pagination = computePaginationMeta(total, DEFAULT_PAGE_LIMIT, offset, items.length);

  return (
    <div className="mx-auto flex w-full max-w-7xl flex-col gap-6 px-4 py-8 sm:px-6">
      <section className="flex flex-col justify-between gap-4 border-b border-cinema-border pb-6 sm:flex-row sm:items-end">
        <div>
          <p className="text-xs font-semibold uppercase tracking-widest text-cinema-accent">
            3D Cinema Atlas
          </p>
          <h1 className="mt-1 text-2xl font-semibold tracking-tight text-cinema-text sm:text-3xl">
            Explore Film Locations
          </h1>
          <p className="mt-1.5 max-w-2xl text-sm text-cinema-muted">
            Browse real-world filming sites reconstructed in 3D, search by title or place, and
            filter by WGS84 geospatial radius.
          </p>
        </div>

        <Link
          href="/studio"
          data-testid="explore-studio-link"
          className="inline-flex h-10 shrink-0 items-center justify-center rounded-lg bg-cinema-accent px-4 text-sm font-semibold text-cinema-bg transition-colors hover:bg-cinema-accent-hover"
        >
          Open 3D Studio
        </Link>
      </section>

      <section
        aria-label="Search and geospatial filters"
        className="rounded-xl border border-cinema-border bg-cinema-surface p-4 shadow-lg"
      >
        <form onSubmit={handleApplyFilters} className="flex flex-col gap-4" noValidate>
          <div className="grid grid-cols-1 gap-3 md:grid-cols-12">
            <label className="flex flex-col gap-1.5 md:col-span-5">
              <span className="text-xs font-medium text-cinema-muted">Search</span>
              <input
                type="search"
                value={searchInput}
                onChange={(event) => setSearchInput(event.target.value)}
                placeholder="Location name, film title, or slug..."
                data-testid="explore-search-input"
                className="h-10 rounded-lg border border-cinema-border bg-cinema-bg px-3 text-sm text-cinema-text placeholder:text-cinema-muted/60 focus:border-cinema-accent focus:outline-none"
              />
            </label>

            <label className="flex flex-col gap-1.5 md:col-span-2">
              <span className="text-xs font-medium text-cinema-muted">Latitude</span>
              <input
                type="number"
                step="any"
                min={-90}
                max={90}
                value={latInput}
                onChange={(event) => setLatInput(event.target.value)}
                placeholder="35.6762"
                data-testid="explore-lat-input"
                className="h-10 rounded-lg border border-cinema-border bg-cinema-bg px-3 font-mono text-sm text-cinema-text placeholder:text-cinema-muted/60 focus:border-cinema-accent focus:outline-none"
              />
            </label>

            <label className="flex flex-col gap-1.5 md:col-span-2">
              <span className="text-xs font-medium text-cinema-muted">Longitude</span>
              <input
                type="number"
                step="any"
                min={-180}
                max={180}
                value={lonInput}
                onChange={(event) => setLonInput(event.target.value)}
                placeholder="139.6503"
                data-testid="explore-lon-input"
                className="h-10 rounded-lg border border-cinema-border bg-cinema-bg px-3 font-mono text-sm text-cinema-text placeholder:text-cinema-muted/60 focus:border-cinema-accent focus:outline-none"
              />
            </label>

            <label className="flex flex-col gap-1.5 md:col-span-3">
              <span className="text-xs font-medium text-cinema-muted">Radius (meters)</span>
              <input
                type="number"
                step="any"
                min={1}
                max={MAX_GEO_RADIUS_METERS}
                value={radiusInput}
                onChange={(event) => setRadiusInput(event.target.value)}
                placeholder="5000"
                data-testid="explore-radius-input"
                className="h-10 rounded-lg border border-cinema-border bg-cinema-bg px-3 font-mono text-sm text-cinema-text placeholder:text-cinema-muted/60 focus:border-cinema-accent focus:outline-none"
              />
            </label>
          </div>

          {validationError ? (
            <p
              role="alert"
              data-testid="explore-validation-error"
              className="rounded-lg border border-red-500/40 bg-red-950/30 px-3 py-2 text-xs text-red-300"
            >
              {validationError}
            </p>
          ) : null}

          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-xs text-cinema-muted" data-testid="explore-results-summary">
              {loading
                ? "Loading locations..."
                : total === 0
                  ? "0 locations found"
                  : `Showing ${pagination.rangeStart}–${pagination.rangeEnd} of ${total} locations`}
            </p>

            <div className="flex items-center gap-2">
              {hasActiveFilters || searchInput || latInput || lonInput || radiusInput ? (
                <button
                  type="button"
                  onClick={handleResetFilters}
                  data-testid="explore-clear-filters"
                  className="h-9 rounded-lg border border-cinema-border bg-cinema-elevated px-3 text-xs font-medium text-cinema-text transition-colors hover:border-cinema-muted"
                >
                  Clear
                </button>
              ) : null}
              <button
                type="submit"
                data-testid="explore-apply-filters"
                className="h-9 rounded-lg bg-cinema-accent px-4 text-xs font-semibold text-cinema-bg transition-colors hover:bg-cinema-accent-hover"
              >
                Apply Filters
              </button>
            </div>
          </div>
        </form>
      </section>

      {errorMessage ? (
        <section
          role="alert"
          data-testid="explore-error-state"
          className="flex flex-col items-center justify-center gap-3 rounded-xl border border-red-500/40 bg-cinema-surface p-8 text-center"
        >
          <h2 className="text-sm font-semibold uppercase tracking-wider text-red-400">
            Unable to Load Locations
          </h2>
          <p className="max-w-md text-sm text-cinema-muted">{errorMessage}</p>
          <button
            type="button"
            onClick={() => setReloadTick((tick) => tick + 1)}
            data-testid="explore-retry-button"
            className="rounded-lg bg-cinema-accent px-4 py-2 text-xs font-semibold text-cinema-bg transition-colors hover:bg-cinema-accent-hover"
          >
            Retry
          </button>
        </section>
      ) : loading ? (
        <section
          aria-label="Loading locations"
          data-testid="explore-loading-state"
          className="grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-3"
        >
          {Array.from({ length: 6 }).map((_, index) => (
            <div
              key={index}
              className="overflow-hidden rounded-xl border border-cinema-border bg-cinema-surface"
            >
              <div className="aspect-[16/10] animate-pulse bg-cinema-elevated" />
              <div className="space-y-2.5 p-4">
                <div className="h-4 w-2/3 animate-pulse rounded bg-cinema-elevated" />
                <div className="h-3 w-1/2 animate-pulse rounded bg-cinema-elevated" />
                <div className="h-3 w-full animate-pulse rounded bg-cinema-elevated" />
              </div>
            </div>
          ))}
        </section>
      ) : items.length === 0 ? (
        <section
          data-testid="explore-empty-state"
          className="flex flex-col items-center justify-center gap-3 rounded-xl border border-cinema-border bg-cinema-surface p-10 text-center"
        >
          <h2 className="text-base font-semibold text-cinema-text">No locations matched</h2>
          <p className="max-w-md text-sm text-cinema-muted">
            {hasActiveFilters
              ? "Try broadening your search query or geospatial radius."
              : "No 3D cinema locations have been added yet. Create one in Studio."}
          </p>
          {hasActiveFilters ? (
            <button
              type="button"
              onClick={handleResetFilters}
              className="rounded-lg border border-cinema-border bg-cinema-elevated px-4 py-2 text-xs font-semibold text-cinema-text transition-colors hover:border-cinema-accent hover:text-cinema-accent"
            >
              Reset Filters
            </button>
          ) : (
            <Link
              href="/studio"
              className="rounded-lg bg-cinema-accent px-4 py-2 text-xs font-semibold text-cinema-bg transition-colors hover:bg-cinema-accent-hover"
            >
              Go to Studio
            </Link>
          )}
        </section>
      ) : (
        <>
          <section
            aria-label="Location catalog"
            data-testid="explore-location-grid"
            className="grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-3"
          >
            {items.map((loc) => {
              const safeThumbnail = resolveSafeThumbnail(loc.thumbnail_url);
              return (
                <Link
                  key={loc.id}
                  href={`/locations/${loc.slug}`}
                  data-testid={`location-card-${loc.slug}`}
                  className="group flex flex-col overflow-hidden rounded-xl border border-cinema-border bg-cinema-surface transition-colors hover:border-cinema-accent/70"
                >
                  <div className="relative aspect-[16/10] w-full overflow-hidden bg-cinema-elevated">
                    {safeThumbnail ? (
                      /* eslint-disable-next-line @next/next/no-img-element */
                      <img
                        src={safeThumbnail}
                        alt={`${loc.name} thumbnail`}
                        className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-105"
                      />
                    ) : (
                      <div className="flex h-full w-full flex-col items-center justify-center gap-1 bg-gradient-to-br from-cinema-elevated to-cinema-bg px-4 text-center">
                        <span className="text-[10px] font-semibold uppercase tracking-widest text-cinema-accent">
                          3D Scene
                        </span>
                        <span className="text-xs text-cinema-muted">{loc.slug}</span>
                      </div>
                    )}
                    {loc.country_code ? (
                      <span className="absolute right-2.5 top-2.5 rounded border border-cinema-border bg-cinema-bg/85 px-2 py-0.5 font-mono text-[10px] font-semibold uppercase text-cinema-text backdrop-blur-sm">
                        {loc.country_code}
                      </span>
                    ) : null}
                  </div>

                  <div className="flex flex-1 flex-col justify-between gap-3 p-4">
                    <div>
                      <div className="flex items-start justify-between gap-2">
                        <h2 className="text-base font-semibold text-cinema-text group-hover:text-cinema-accent">
                          {loc.name}
                        </h2>
                      </div>
                      {loc.film_title ? (
                        <p className="mt-0.5 text-xs font-medium text-cinema-accent">
                          {loc.film_title}
                        </p>
                      ) : null}
                      {loc.description ? (
                        <p className="mt-2 line-clamp-2 text-xs text-cinema-muted">
                          {loc.description}
                        </p>
                      ) : null}
                    </div>

                    <div className="flex items-center justify-between border-t border-cinema-border/70 pt-2.5 font-mono text-[11px] text-cinema-muted">
                      <span>{formatCoords(loc.location.lat, loc.location.lon)}</span>
                      <span className="text-cinema-cyan group-hover:underline">View 3D →</span>
                    </div>
                  </div>
                </Link>
              );
            })}
          </section>

          <nav
            aria-label="Catalog pagination"
            data-testid="explore-pagination"
            className="flex items-center justify-between border-t border-cinema-border pt-4"
          >
            <button
              type="button"
              disabled={!pagination.hasPrev}
              onClick={() => setOffset((prev) => Math.max(0, prev - DEFAULT_PAGE_LIMIT))}
              data-testid="explore-prev-page"
              className="rounded-lg border border-cinema-border bg-cinema-surface px-3.5 py-2 text-xs font-medium text-cinema-text transition-colors hover:border-cinema-accent disabled:cursor-not-allowed disabled:opacity-40"
            >
              Previous
            </button>

            <span className="font-mono text-xs text-cinema-muted" data-testid="explore-page-info">
              Page {pagination.page} of {pagination.totalPages}
            </span>

            <button
              type="button"
              disabled={!pagination.hasNext}
              onClick={() => setOffset((prev) => prev + DEFAULT_PAGE_LIMIT)}
              data-testid="explore-next-page"
              className="rounded-lg border border-cinema-border bg-cinema-surface px-3.5 py-2 text-xs font-medium text-cinema-text transition-colors hover:border-cinema-accent disabled:cursor-not-allowed disabled:opacity-40"
            >
              Next
            </button>
          </nav>
        </>
      )}
    </div>
  );
}
