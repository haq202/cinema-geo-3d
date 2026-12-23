import { sanitizeStorageAssetUrl } from "@/lib/api";

export const DEFAULT_PAGE_LIMIT = 12;
export const MAX_GEO_RADIUS_METERS = 20_000_000;

export interface GeoFilterInput {
  lat: string;
  lon: string;
  radiusM: string;
}

export interface ValidatedGeoFilter {
  lat: number;
  lon: number;
  radius_m: number;
}

export type GeoFilterValidationResult =
  | { ok: true; value: ValidatedGeoFilter | null }
  | { ok: false; error: string };

export interface PaginationMeta {
  page: number;
  totalPages: number;
  hasPrev: boolean;
  hasNext: boolean;
  rangeStart: number;
  rangeEnd: number;
}

export function resolveSafeThumbnail(url: string | null | undefined): string | null {
  if (!url || typeof url !== "string") {
    return null;
  }
  const trimmed = url.trim();
  if (!trimmed) {
    return null;
  }
  try {
    return sanitizeStorageAssetUrl(trimmed);
  } catch {
    return null;
  }
}

export function validateGeoFilter(input: GeoFilterInput): GeoFilterValidationResult {
  const latRaw = input.lat.trim();
  const lonRaw = input.lon.trim();
  const radiusRaw = input.radiusM.trim();

  if (!latRaw && !lonRaw && !radiusRaw) {
    return { ok: true, value: null };
  }

  if (!latRaw || !lonRaw || !radiusRaw) {
    return {
      ok: false,
      error: "Latitude, longitude, and radius (m) must all be provided together.",
    };
  }

  const lat = Number(latRaw);
  const lon = Number(lonRaw);
  const radius_m = Number(radiusRaw);

  if (!Number.isFinite(lat) || lat < -90 || lat > 90) {
    return {
      ok: false,
      error: "Latitude must be a finite number between -90 and 90.",
    };
  }
  if (!Number.isFinite(lon) || lon < -180 || lon > 180) {
    return {
      ok: false,
      error: "Longitude must be a finite number between -180 and 180.",
    };
  }
  if (!Number.isFinite(radius_m) || radius_m <= 0 || radius_m > MAX_GEO_RADIUS_METERS) {
    return {
      ok: false,
      error: `Radius must be between 1 and ${MAX_GEO_RADIUS_METERS.toLocaleString("en-US")} meters.`,
    };
  }

  return { ok: true, value: { lat, lon, radius_m } };
}

export function computePaginationMeta(
  total: number,
  limit: number,
  offset: number,
  itemCount: number,
): PaginationMeta {
  const safeLimit = Math.max(1, limit);
  const safeTotal = Math.max(0, total);
  const safeOffset = Math.max(0, offset);
  const totalPages = Math.max(1, Math.ceil(safeTotal / safeLimit));
  const page = Math.min(totalPages, Math.floor(safeOffset / safeLimit) + 1);
  const rangeStart = itemCount > 0 ? safeOffset + 1 : 0;
  const rangeEnd = itemCount > 0 ? safeOffset + itemCount : 0;

  return {
    page,
    totalPages,
    hasPrev: safeOffset > 0,
    hasNext: safeOffset + safeLimit < safeTotal,
    rangeStart,
    rangeEnd,
  };
}
