import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SceneManager, SceneManagerOptions } from "@/engine/SceneManager";
import type { LocationDto, LocationWithScenesDto, PaginatedResponse } from "@/lib/types";
import { INITIAL_VIEWER_STATE, useViewerStore } from "@/store/viewerStore";
import ExplorePage from "@/app/page";
import {
  computePaginationMeta,
  resolveSafeThumbnail,
  validateGeoFilter,
} from "@/lib/explore";
import {
  LocationViewerShell,
  isValidLocationSlug,
} from "@/components/viewer/LocationViewerShell";

const mockNotFound = vi.fn(() => {
  throw new Error("NEXT_NOT_FOUND");
});

vi.mock("next/navigation", () => ({
  notFound: () => mockNotFound(),
}));

import LocationPage from "@/app/locations/[slug]/page";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean; React?: typeof React }).IS_REACT_ACT_ENVIRONMENT =
  true;
(globalThis as { React?: typeof React }).React = React;

function createMockSceneManagerFactory() {
  const loadScene = vi.fn().mockResolvedValue(null);
  const dispose = vi.fn();

  const createSceneManager = (options: SceneManagerOptions): SceneManager => {
    void options;
    return {
      get isDisposed() {
        return false;
      },
      loadScene,
      play: vi.fn(),
      pause: vi.fn(),
      setPlaying: vi.fn(),
      seek: vi.fn(),
      setExposure: vi.fn(),
      setAmbientIntensity: vi.fn(),
      setBloomEnabled: vi.fn(),
      resize: vi.fn(),
      frameCameraToBox3: vi.fn(),
      getCurrentAsset: vi.fn(() => null),
      dispose,
    } as unknown as SceneManager;
  };

  return { createSceneManager, loadScene, dispose };
}

function makeLocation(overrides: Partial<LocationDto> = {}): LocationDto {
  return {
    id: "loc-1",
    slug: "shibuya-crossing",
    name: "Shibuya Crossing",
    description: "Iconic Tokyo intersection.",
    film_title: "Lost in Translation",
    country_code: "JP",
    location: { lat: 35.6595, lon: 139.7004 },
    thumbnail_url: "/storage/thumbnails/shibuya.jpg",
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
    ...overrides,
  };
}

function makeLocationWithScenes(
  overrides: Partial<LocationWithScenesDto> = {},
): LocationWithScenesDto {
  return {
    ...makeLocation(),
    scenes: [
      {
        id: "scene-1",
        location_id: "loc-1",
        title: "Dusk Flythrough",
        asset_object_key: "scenes/shibuya-dusk.glb",
        asset_url: "/storage/scenes/shibuya-dusk.glb",
        asset_size_bytes: 2_621_440,
        triangle_count: 48_500,
        bounding_box: { min: [-10, 0, -10], max: [10, 12, 10] },
        scene_config: { exposure: 1.2, ambient_intensity: 0.7 },
        is_published: true,
        created_at: "2026-01-01T00:00:00Z",
        updated_at: "2026-01-01T00:00:00Z",
      },
      {
        id: "scene-2",
        location_id: "loc-1",
        title: "Night Rain",
        asset_object_key: "scenes/shibuya-night.glb",
        asset_url: "/storage/scenes/shibuya-night.glb",
        asset_size_bytes: 5_242_880,
        triangle_count: 92_100,
        bounding_box: { min: [-15, 0, -15], max: [15, 18, 15] },
        scene_config: { exposure: 0.9, ambient_intensity: 0.4 },
        is_published: true,
        created_at: "2026-01-01T00:00:00Z",
        updated_at: "2026-01-01T00:00:00Z",
      },
      {
        id: "scene-draft",
        location_id: "loc-1",
        title: "Unpublished Draft",
        asset_object_key: "scenes/shibuya-draft.glb",
        asset_url: "/storage/scenes/shibuya-draft.glb",
        asset_size_bytes: 1_000_000,
        triangle_count: 10_000,
        bounding_box: null,
        scene_config: null,
        is_published: false,
        created_at: "2026-01-01T00:00:00Z",
        updated_at: "2026-01-01T00:00:00Z",
      },
    ],
    ...overrides,
  };
}

function setInputValue(input: HTMLInputElement, value: string): void {
  const descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value");
  descriptor?.set?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
  input.dispatchEvent(new Event("change", { bubbles: true }));
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

async function flushMicrotasks(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe("Explore & Dynamic Viewer Pages", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    useViewerStore.getState().reset();
    mockNotFound.mockClear();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    useViewerStore.getState().reset();
  });

  describe("Pure helpers: geo-filter, pagination, thumbnail & slug validation", () => {
    it("validates WGS84 geo-filter inputs before issuing API requests", () => {
      expect(validateGeoFilter({ lat: "", lon: "", radiusM: "" })).toEqual({
        ok: true,
        value: null,
      });

      expect(validateGeoFilter({ lat: "35.6", lon: "", radiusM: "1000" }).ok).toBe(false);
      expect(validateGeoFilter({ lat: "95", lon: "139", radiusM: "1000" }).ok).toBe(false);
      expect(validateGeoFilter({ lat: "35", lon: "181", radiusM: "1000" }).ok).toBe(false);
      expect(validateGeoFilter({ lat: "35", lon: "139", radiusM: "0" }).ok).toBe(false);

      expect(validateGeoFilter({ lat: "35.6595", lon: "139.7004", radiusM: "2500" })).toEqual({
        ok: true,
        value: { lat: 35.6595, lon: 139.7004, radius_m: 2500 },
      });
    });

    it("computes pagination metadata accurately", () => {
      expect(computePaginationMeta(30, 12, 0, 12)).toEqual({
        page: 1,
        totalPages: 3,
        hasPrev: false,
        hasNext: true,
        rangeStart: 1,
        rangeEnd: 12,
      });

      expect(computePaginationMeta(30, 12, 24, 6)).toEqual({
        page: 3,
        totalPages: 3,
        hasPrev: true,
        hasNext: false,
        rangeStart: 25,
        rangeEnd: 30,
      });

      expect(computePaginationMeta(0, 12, 0, 0)).toEqual({
        page: 1,
        totalPages: 1,
        hasPrev: false,
        hasNext: false,
        rangeStart: 0,
        rangeEnd: 0,
      });
    });

    it("sanitizes thumbnail URLs to relative /storage/* paths only", () => {
      expect(resolveSafeThumbnail("/storage/thumbs/a.jpg")).toBe("/storage/thumbs/a.jpg");
      expect(resolveSafeThumbnail("https://evil.example/a.jpg")).toBeNull();
      expect(resolveSafeThumbnail("//evil.example/a.jpg")).toBeNull();
      expect(resolveSafeThumbnail("/storage/../secret.jpg")).toBeNull();
      expect(resolveSafeThumbnail(null)).toBeNull();
    });

    it("validates location slugs strictly", () => {
      expect(isValidLocationSlug("shibuya-crossing")).toBe(true);
      expect(isValidLocationSlug("tokyo-01")).toBe(true);
      expect(isValidLocationSlug("")).toBe(false);
      expect(isValidLocationSlug("Shibuya")).toBe(false);
      expect(isValidLocationSlug("../etc/passwd")).toBe(false);
      expect(isValidLocationSlug("a".repeat(101))).toBe(false);
    });
  });

  describe("ExplorePage (/app/page.tsx)", () => {
    it("fetches relative /api/v1/locations, sanitizes thumbnails, validates geo-filters, and paginates", async () => {
      const page1: PaginatedResponse<LocationDto> = {
        items: [
          makeLocation({ slug: "shibuya-crossing", thumbnail_url: "/storage/thumbs/shibuya.jpg" }),
          makeLocation({
            id: "loc-2",
            slug: "unsafe-thumb",
            name: "Unsafe Thumb Site",
            thumbnail_url: "https://external.example/bad.jpg",
          }),
        ],
        total: 15,
        limit: 12,
        offset: 0,
      };
      const page2: PaginatedResponse<LocationDto> = {
        items: [makeLocation({ id: "loc-3", slug: "kyoto-alley", name: "Kyoto Alley" })],
        total: 15,
        limit: 12,
        offset: 12,
      };

      const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes("offset=12")) {
          return jsonResponse(page2);
        }
        return jsonResponse(page1);
      });
      vi.stubGlobal("fetch", fetchMock);

      await act(async () => {
        root.render(React.createElement(ExplorePage));
      });
      await flushMicrotasks();

      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(String(fetchMock.mock.calls[0]?.[0])).toBe("/api/v1/locations?limit=12&offset=0");

      const shibuyaCard = container.querySelector(
        '[data-testid="location-card-shibuya-crossing"]',
      ) as HTMLAnchorElement | null;
      expect(shibuyaCard?.getAttribute("href")).toBe("/locations/shibuya-crossing");
      expect(shibuyaCard?.querySelector("img")?.getAttribute("src")).toBe(
        "/storage/thumbs/shibuya.jpg",
      );

      const unsafeCard = container.querySelector('[data-testid="location-card-unsafe-thumb"]');
      expect(unsafeCard?.querySelector("img")).toBeNull();

      const studioLink = container.querySelector(
        '[data-testid="explore-studio-link"]',
      ) as HTMLAnchorElement | null;
      expect(studioLink?.getAttribute("href")).toBe("/studio");

      // Next page click triggers offset=12
      const nextBtn = container.querySelector(
        '[data-testid="explore-next-page"]',
      ) as HTMLButtonElement;
      await act(async () => {
        nextBtn.click();
      });
      await flushMicrotasks();

      expect(String(fetchMock.mock.calls[1]?.[0])).toBe("/api/v1/locations?limit=12&offset=12");
      expect(container.querySelector('[data-testid="location-card-kyoto-alley"]')).not.toBeNull();

      // Invalid partial geo-filter blocks request and shows validation alert
      const latInput = container.querySelector(
        '[data-testid="explore-lat-input"]',
      ) as HTMLInputElement;
      const form = latInput.closest("form") as HTMLFormElement;
      await act(async () => {
        setInputValue(latInput, "35.6");
      });
      await act(async () => {
        form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      });

      expect(container.querySelector('[data-testid="explore-validation-error"]')).not.toBeNull();
      expect(fetchMock).toHaveBeenCalledTimes(2);

      // Complete valid geo-filter + search query resets offset to 0
      const searchInput = container.querySelector(
        '[data-testid="explore-search-input"]',
      ) as HTMLInputElement;
      const lonInput = container.querySelector(
        '[data-testid="explore-lon-input"]',
      ) as HTMLInputElement;
      const radiusInput = container.querySelector(
        '[data-testid="explore-radius-input"]',
      ) as HTMLInputElement;

      await act(async () => {
        setInputValue(searchInput, "tokyo");
        setInputValue(lonInput, "139.7");
        setInputValue(radiusInput, "5000");
      });
      await act(async () => {
        form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      });
      await flushMicrotasks();

      expect(fetchMock).toHaveBeenCalledTimes(3);
      const filteredUrl = String(fetchMock.mock.calls[2]?.[0]);
      expect(filteredUrl).toContain("/api/v1/locations?");
      expect(filteredUrl).toContain("offset=0");
      expect(filteredUrl).toContain("q=tokyo");
      expect(filteredUrl).toContain("lat=35.6");
      expect(filteredUrl).toContain("lon=139.7");
      expect(filteredUrl).toContain("radius_m=5000");
    });

    it("aborts in-flight listLocations request on unmount", async () => {
      let capturedSignal: AbortSignal | null | undefined;
      const fetchMock = vi.fn((_input: RequestInfo | URL, init?: RequestInit) => {
        capturedSignal = init?.signal;
        return new Promise<Response>(() => {});
      });
      vi.stubGlobal("fetch", fetchMock);

      await act(async () => {
        root.render(React.createElement(ExplorePage));
      });

      expect(capturedSignal).toBeDefined();
      expect(capturedSignal?.aborted).toBe(false);

      await act(async () => {
        root.unmount();
      });

      expect(capturedSignal?.aborted).toBe(true);
    });
  });

  describe("LocationPage (/app/locations/[slug]/page.tsx)", () => {
    it("calls notFound() for invalid slugs and renders SSR HTML without Three.js globals for valid slugs", () => {
      expect(() => LocationPage({ params: { slug: "../invalid" } })).toThrow("NEXT_NOT_FOUND");
      expect(mockNotFound).toHaveBeenCalledTimes(1);

      const html = renderToString(LocationPage({ params: { slug: "shibuya-crossing" } }));
      expect(html).toContain("viewer-loading-state");
    });
  });

  describe("LocationViewerShell", () => {
    it("renders 404 state cleanly when getLocationBySlug returns HTTP 404", async () => {
      const fetchMock = vi.fn(async () =>
        jsonResponse({ error: { code: "NOT_FOUND", message: "Location not found" } }, 404),
      );
      vi.stubGlobal("fetch", fetchMock);

      await act(async () => {
        root.render(React.createElement(LocationViewerShell, { slug: "missing-place" }));
      });
      await flushMicrotasks();

      expect(container.querySelector('[data-testid="viewer-not-found-state"]')).not.toBeNull();
    });

    it("renders empty-scenes state when location has no published scenes", async () => {
      const fetchMock = vi.fn(async () =>
        jsonResponse(
          makeLocationWithScenes({
            scenes: [
              {
                ...makeLocationWithScenes().scenes[0]!,
                is_published: false,
              },
            ],
          }),
        ),
      );
      vi.stubGlobal("fetch", fetchMock);

      await act(async () => {
        root.render(React.createElement(LocationViewerShell, { slug: "shibuya-crossing" }));
      });
      await flushMicrotasks();

      expect(container.querySelector('[data-testid="viewer-empty-scenes-state"]')).not.toBeNull();
    });

    it("renders full-window viewport, GameHUD controls, scene pills, switches scenes, and excludes legacy HUDs", async () => {
      const { createSceneManager, loadScene } = createMockSceneManagerFactory();
      const fetchMock = vi.fn(async (_input: RequestInfo | URL) => {
        void _input;
        return jsonResponse(makeLocationWithScenes());
      });
      vi.stubGlobal("fetch", fetchMock);

      await act(async () => {
        root.render(
          React.createElement(LocationViewerShell, {
            slug: "shibuya-crossing",
            createSceneManager,
          }),
        );
      });
      await flushMicrotasks();

      expect(String(fetchMock.mock.calls[0]?.[0])).toBe("/api/v1/locations/shibuya-crossing");

      // Full-window viewport (100vw x 100vh)
      const shell = container.querySelector('[data-testid="viewer-shell"]') as HTMLDivElement | null;
      expect(shell).not.toBeNull();
      expect(shell?.className).toContain("fixed");
      expect(shell?.className).toContain("inset-0");
      expect(shell?.className).toContain("h-screen");
      expect(shell?.className).toContain("w-screen");
      expect(container.querySelector('[data-testid="canvas-container-root"]')).not.toBeNull();

      // Minimal GameHUD elements: reticle, location name, controls hint, Back to / link
      expect(container.querySelector('[data-testid="game-hud"]')).not.toBeNull();
      expect(container.querySelector('[data-testid="game-hud-reticle"]')).not.toBeNull();
      expect(container.querySelector('[data-testid="viewer-location-name"]')?.textContent).toBe(
        "Shibuya Crossing",
      );

      const backLink = container.querySelector(
        '[data-testid="game-hud-back-link"]',
      ) as HTMLAnchorElement | null;
      expect(backLink).not.toBeNull();
      expect(backLink?.getAttribute("href")).toBe("/");

      const controlsHint = container.querySelector(
        '[data-testid="game-hud-controls-hint"]',
      )?.textContent;
      expect(controlsHint).toContain("WASD");
      expect(controlsHint).toContain("Shift");
      expect(controlsHint).toContain("Space");
      expect(controlsHint).toContain("V");
      expect(controlsHint).toContain("E");
      expect(controlsHint).toContain("Esc");

      // Legacy HUDs & CompareOverlay completely removed
      expect(container.querySelector('[data-testid="compare-overlay-root"]')).toBeNull();
      expect(container.querySelector('[data-testid="timeline-hud"]')).toBeNull();
      expect(container.querySelector('[data-testid="viewer-metadata-panel"]')).toBeNull();
      const fullText = container.textContent ?? "";
      expect(fullText).not.toContain("Exposure");
      expect(fullText).not.toContain("Ambient Intensity");
      expect(fullText).not.toContain("Bloom");
      expect(fullText).not.toContain("Play");
      expect(fullText).not.toContain("Pause");
      expect(fullText).not.toContain("Overlay");
      expect(fullText).not.toContain("Split");

      // Only 2 published scenes should be shown in tabs (draft excluded)
      expect(container.querySelector('[data-testid="scene-tab-scene-1"]')).not.toBeNull();
      expect(container.querySelector('[data-testid="scene-tab-scene-2"]')).not.toBeNull();
      expect(container.querySelector('[data-testid="scene-tab-scene-draft"]')).toBeNull();
      expect(loadScene).toHaveBeenCalledTimes(1);

      // Switch scene tab -> updates activeSceneId and loads second scene
      const scene2Tab = container.querySelector(
        '[data-testid="scene-tab-scene-2"]',
      ) as HTMLButtonElement;
      await act(async () => {
        scene2Tab.click();
      });

      expect(useViewerStore.getState().activeSceneId).toBe("scene-2");
      expect(loadScene).toHaveBeenCalledTimes(2);

      // Unmount resets viewerStore completely
      await act(async () => {
        root.unmount();
      });
      expect(useViewerStore.getState()).toMatchObject(INITIAL_VIEWER_STATE);
    });

    it("hides scene-selector pills when only one published scene exists", async () => {
      const { createSceneManager } = createMockSceneManagerFactory();
      const singleSceneLocation = makeLocationWithScenes({
        scenes: [makeLocationWithScenes().scenes[0]!],
      });
      const fetchMock = vi.fn(async () => jsonResponse(singleSceneLocation));
      vi.stubGlobal("fetch", fetchMock);

      await act(async () => {
        root.render(
          React.createElement(LocationViewerShell, {
            slug: "shibuya-crossing",
            createSceneManager,
          }),
        );
      });
      await flushMicrotasks();

      expect(container.querySelector('[data-testid="viewer-shell"]')).not.toBeNull();
      expect(container.querySelector('[data-testid="game-hud"]')).not.toBeNull();
      expect(container.querySelector('[data-testid="viewer-scene-tabs"]')).toBeNull();
    });
  });
});
