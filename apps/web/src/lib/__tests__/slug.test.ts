import { afterEach, describe, expect, it, vi } from "vitest";
import { getLocationBySlug } from "../api";
import {
  isValidLocationSlug,
  LOCATION_SLUG_REGEX,
  MAX_SLUG_LENGTH,
} from "../slug";
import type { LocationWithScenesDto } from "../types";

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
});

describe("slug validation contract", () => {
  it("exports canonical MAX_SLUG_LENGTH = 64 and regex", () => {
    expect(MAX_SLUG_LENGTH).toBe(64);
    expect(LOCATION_SLUG_REGEX).toEqual(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
  });

  it("accepts 1-char and 64-char valid slugs", () => {
    expect(isValidLocationSlug("a")).toBe(true);
    expect(isValidLocationSlug("0")).toBe(true);
    expect(isValidLocationSlug("shibuya-crossing-01")).toBe(true);
    expect(isValidLocationSlug("a".repeat(64))).toBe(true);
  });

  it("rejects 0-char and 65-char slugs", () => {
    expect(isValidLocationSlug("")).toBe(false);
    expect(isValidLocationSlug("a".repeat(65))).toBe(false);
  });

  it("rejects uppercase, path traversal, consecutive hyphens, leading/trailing hyphens, and non-strings", () => {
    expect(isValidLocationSlug("Shibuya")).toBe(false);
    expect(isValidLocationSlug("SHIBUYA-01")).toBe(false);
    expect(isValidLocationSlug("../etc/passwd")).toBe(false);
    expect(isValidLocationSlug("foo/bar")).toBe(false);
    expect(isValidLocationSlug("foo\\bar")).toBe(false);
    expect(isValidLocationSlug("foo--bar")).toBe(false);
    expect(isValidLocationSlug("-foo")).toBe(false);
    expect(isValidLocationSlug("foo-")).toBe(false);
    expect(isValidLocationSlug("-")).toBe(false);
    expect(isValidLocationSlug(null)).toBe(false);
    expect(isValidLocationSlug(undefined)).toBe(false);
    expect(isValidLocationSlug(123)).toBe(false);
  });

  it("getLocationBySlug accepts 64-char slugs and rejects 65-char slugs", async () => {
    const slug64 = "a".repeat(64);
    const slug65 = "a".repeat(65);
    const mockLocation: LocationWithScenesDto = {
      id: "loc-64",
      slug: slug64,
      name: "Boundary Location",
      film_title: null,
      country_code: null,
      description: null,
      thumbnail_url: null,
      location: { lat: 35.6595, lon: 139.7004 },
      created_at: "2026-01-01T00:00:00Z",
      updated_at: "2026-01-01T00:00:00Z",
      scenes: [],
    };

    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify(mockLocation), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
    globalThis.fetch = fetchMock as typeof fetch;

    const result = await getLocationBySlug(slug64);
    expect(result.slug).toBe(slug64);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[0]).toBe(`/api/v1/locations/${slug64}`);

    await expect(getLocationBySlug(slug65)).rejects.toThrow(/Invalid location slug/);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
