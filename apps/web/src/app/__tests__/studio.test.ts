import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import StudioPage from "@/app/studio/page";
import { JobQueuePanel } from "@/components/studio/JobQueuePanel";
import { DEFAULT_MAX_GLB_BYTES } from "@/lib/api";
import type { JobDto, LocationDto, PaginatedResponse, SceneDto } from "@/lib/types";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean; React?: typeof React }).IS_REACT_ACT_ENVIRONMENT =
  true;
(globalThis as { React?: typeof React }).React = React;

const LOCATION_UUID = "11111111-1111-4111-8111-111111111111";
const LOCATION_UUID_2 = "22222222-2222-4222-8222-222222222222";

function makeLocation(overrides: Partial<LocationDto> = {}): LocationDto {
  return {
    id: LOCATION_UUID,
    slug: "shibuya-crossing",
    name: "Shibuya Crossing",
    description: "Iconic Tokyo scramble crossing.",
    film_title: "Lost in Translation",
    country_code: "JP",
    location: { lat: 35.6595, lon: 139.7004 },
    thumbnail_url: "/storage/cinema-assets/public/thumbs/shibuya.jpg",
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
    ...overrides,
  };
}

function makeJob(overrides: Partial<JobDto> = {}): JobDto {
  return {
    id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    location_id: LOCATION_UUID,
    scene_id: null,
    status: "queued",
    source_object_key: "staging/jobs/aaaaaaaa/source.bin",
    result_object_key: null,
    result_asset_url: null,
    error_message: null,
    metadata: null,
    attempts: 0,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
    ...overrides,
  };
}

function makeValidGlbBytes(payloadSize = 8): Uint8Array {
  const totalLength = 12 + payloadSize;
  const buffer = new ArrayBuffer(totalLength);
  const bytes = new Uint8Array(buffer);
  const view = new DataView(buffer);
  bytes[0] = 0x67; // g
  bytes[1] = 0x6c; // l
  bytes[2] = 0x54; // T
  bytes[3] = 0x46; // F
  view.setUint32(4, 2, true);
  view.setUint32(8, totalLength, true);
  return bytes;
}

function makeFileFromBytes(bytes: Uint8Array, name: string, type = "model/gltf-binary"): File {
  const copy = Uint8Array.from(bytes);
  const file = new File([copy], name, { type });
  if (typeof file.arrayBuffer !== "function") {
    Object.defineProperty(file, "arrayBuffer", {
      value: async () => copy.buffer.slice(0),
    });
  }
  return file;
}

function makeOversizedFileMock(byteSize: number, name = "huge.glb"): File {
  const file = makeFileFromBytes(makeValidGlbBytes(4), name);
  Object.defineProperty(file, "size", { value: byteSize });
  return file;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function setInputValue(
  element: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement,
  value: string,
): void {
  const proto =
    element instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : element instanceof HTMLSelectElement
        ? HTMLSelectElement.prototype
        : HTMLInputElement.prototype;
  const descriptor = Object.getOwnPropertyDescriptor(proto, "value");
  descriptor?.set?.call(element, value);
  element.dispatchEvent(new Event("input", { bubbles: true }));
  element.dispatchEvent(new Event("change", { bubbles: true }));
}

function setFileInputFiles(input: HTMLInputElement, files: File[]): void {
  const fileList = {
    length: files.length,
    item: (index: number) => files[index] ?? null,
    ...Object.fromEntries(files.map((file, index) => [index, file])),
  } as unknown as FileList;

  Object.defineProperty(input, "files", {
    value: fileList,
    configurable: true,
  });
  input.dispatchEvent(new Event("change", { bubbles: true }));
}

async function flushMicrotasks(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe("Studio Page & JobQueuePanel", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    vi.useRealTimers();
    await act(async () => {
      root.unmount();
    });
    container.remove();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  describe("GLB preflight validation & Scene Upload workflow", () => {
    it("rejects invalid magic bytes, non-v2 headers, and > 100 MiB files before calling fetch", async () => {
      const fetchMock = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
        void _init;
        const url = String(input);
        if (url.startsWith("/api/v1/locations")) {
          const payload: PaginatedResponse<LocationDto> = {
            items: [makeLocation()],
            total: 1,
            limit: 100,
            offset: 0,
          };
          return jsonResponse(payload);
        }
        if (url.startsWith("/api/v1/jobs")) {
          const payload: PaginatedResponse<JobDto> = {
            items: [],
            total: 0,
            limit: 20,
            offset: 0,
          };
          return jsonResponse(payload);
        }
        return jsonResponse({}, 404);
      });
      vi.stubGlobal("fetch", fetchMock);

      await act(async () => {
        root.render(React.createElement(StudioPage));
      });
      await flushMicrotasks();

      const baselineCalls = fetchMock.mock.calls.length;
      const titleInput = container.querySelector(
        '[data-testid="scene-title-input"]',
      ) as HTMLInputElement;
      const fileInput = container.querySelector(
        '[data-testid="scene-file-input"]',
      ) as HTMLInputElement;
      const form = container.querySelector('[data-testid="upload-scene-form"]') as HTMLFormElement;

      await act(async () => {
        setInputValue(titleInput, "Dusk Pass");
      });

      // 1. Invalid magic bytes (non-glTF) -> fetch MUST NOT be called
      const badMagicBytes = makeValidGlbBytes(8);
      badMagicBytes[0] = 0x50; // 'P'
      badMagicBytes[1] = 0x4b; // 'K'
      await act(async () => {
        setFileInputFiles(fileInput, [makeFileFromBytes(badMagicBytes, "bad-magic.glb")]);
      });
      await act(async () => {
        form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      });
      await flushMicrotasks();

      expect(fetchMock).toHaveBeenCalledTimes(baselineCalls);
      expect(container.querySelector('[data-testid="scene-form-error"]')?.textContent).toMatch(
        /magic/i,
      );

      // 2. Non-v2 GLB header -> fetch MUST NOT be called
      const badVersionBytes = makeValidGlbBytes(8);
      new DataView(badVersionBytes.buffer).setUint32(4, 1, true);
      await act(async () => {
        setFileInputFiles(fileInput, [makeFileFromBytes(badVersionBytes, "v1.glb")]);
      });
      await act(async () => {
        form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      });
      await flushMicrotasks();

      expect(fetchMock).toHaveBeenCalledTimes(baselineCalls);
      expect(container.querySelector('[data-testid="scene-form-error"]')?.textContent).toMatch(
        /version/i,
      );

      // 3. > 100 MiB (104_857_601 bytes) -> fetch MUST NOT be called
      await act(async () => {
        setFileInputFiles(fileInput, [makeOversizedFileMock(DEFAULT_MAX_GLB_BYTES + 1)]);
      });
      await act(async () => {
        form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      });
      await flushMicrotasks();

      expect(fetchMock).toHaveBeenCalledTimes(baselineCalls);
      expect(container.querySelector('[data-testid="scene-form-error"]')?.textContent).toMatch(
        /100 MiB/i,
      );

      // 4. Valid GLB v2 + scene_config JSON -> submits FormData to /api/v1/locations/:slug/scenes
      const uploadedScene: SceneDto = {
        id: "scene-99",
        location_id: LOCATION_UUID,
        title: "Dusk Pass",
        asset_object_key: "public/scenes/scene-99.glb",
        asset_url: "/storage/cinema-assets/public/scenes/scene-99.glb",
        asset_size_bytes: 20,
        triangle_count: 1200,
        bounding_box: { min: [-1, 0, -1], max: [1, 2, 1] },
        scene_config: { exposure: 1.25, ambient_intensity: 0.7 },
        is_published: false,
        created_at: "2026-01-01T00:00:00Z",
        updated_at: "2026-01-01T00:00:00Z",
      };

      fetchMock.mockImplementationOnce(async () => jsonResponse(uploadedScene, 201));

      const configInput = container.querySelector(
        '[data-testid="scene-config-input"]',
      ) as HTMLTextAreaElement;
      const publishCheckbox = container.querySelector(
        '[data-testid="scene-publish-checkbox"]',
      ) as HTMLInputElement;

      await act(async () => {
        setFileInputFiles(fileInput, [makeFileFromBytes(makeValidGlbBytes(8), "valid.glb")]);
        setInputValue(configInput, '{"exposure": 1.25, "ambient_intensity": 0.7}');
        publishCheckbox.click();
      });
      await act(async () => {
        form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      });
      await flushMicrotasks();

      expect(fetchMock).toHaveBeenCalledTimes(baselineCalls + 1);
      const uploadCall = fetchMock.mock.calls[baselineCalls];
      expect(String(uploadCall?.[0])).toBe("/api/v1/locations/shibuya-crossing/scenes");
      const uploadInit = uploadCall?.[1] as RequestInit;
      expect(uploadInit.method).toBe("POST");
      expect(uploadInit.body).toBeInstanceOf(FormData);

      const sentFormData = uploadInit.body as FormData;
      expect(sentFormData.get("title")).toBe("Dusk Pass");
      expect(sentFormData.get("scene_config")).toBe(
        JSON.stringify({ exposure: 1.25, ambient_intensity: 0.7 }),
      );
      expect(sentFormData.get("is_published")).toBe("false");
      expect(sentFormData.get("file")).toBeTruthy();

      expect(container.querySelector('[data-testid="scene-form-success"]')?.textContent).toContain(
        "Dusk Pass",
      );
    });
  });

  describe("Location creation & AI Job submission payloads", () => {
    it("validates slug/WGS84, submits location payload, and launches JSON + multipart jobs", async () => {
      const initialLocation = makeLocation();
      const createdLocation = makeLocation({
        id: LOCATION_UUID_2,
        slug: "kyoto-bamboo-grove",
        name: "Kyoto Bamboo Grove",
        film_title: "Memoirs of a Geisha",
        country_code: "JP",
        location: { lat: 35.0168, lon: 135.6713 },
      });
      const jsonJob = makeJob({
        id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
        location_id: LOCATION_UUID_2,
        status: "queued",
      });
      const multipartJob = makeJob({
        id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
        location_id: LOCATION_UUID_2,
        status: "queued",
      });

      const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? "GET";

        if (url.startsWith("/api/v1/locations") && method === "GET") {
          return jsonResponse({
            items: [initialLocation],
            total: 1,
            limit: 100,
            offset: 0,
          });
        }
        if (url === "/api/v1/locations" && method === "POST") {
          return jsonResponse(createdLocation, 201);
        }
        if (url.startsWith("/api/v1/jobs") && method === "GET") {
          return jsonResponse({
            items: [],
            total: 0,
            limit: 20,
            offset: 0,
          });
        }
        if (url === "/api/v1/jobs" && method === "POST") {
          if (typeof init?.body === "string") {
            return jsonResponse(jsonJob, 202);
          }
          return jsonResponse(multipartJob, 202);
        }
        return jsonResponse({}, 404);
      });
      vi.stubGlobal("fetch", fetchMock);

      await act(async () => {
        root.render(React.createElement(StudioPage));
      });
      await flushMicrotasks();

      // Reject invalid slug & out-of-range latitude without calling fetch
      const slugInput = container.querySelector(
        '[data-testid="location-slug-input"]',
      ) as HTMLInputElement;
      const nameInput = container.querySelector(
        '[data-testid="location-name-input"]',
      ) as HTMLInputElement;
      const latInput = container.querySelector(
        '[data-testid="location-lat-input"]',
      ) as HTMLInputElement;
      const lonInput = container.querySelector(
        '[data-testid="location-lon-input"]',
      ) as HTMLInputElement;
      const filmInput = container.querySelector(
        '[data-testid="location-film-input"]',
      ) as HTMLInputElement;
      const countryInput = container.querySelector(
        '[data-testid="location-country-input"]',
      ) as HTMLInputElement;
      const locForm = container.querySelector(
        '[data-testid="create-location-form"]',
      ) as HTMLFormElement;

      const callsBeforeLoc = fetchMock.mock.calls.length;
      await act(async () => {
        setInputValue(slugInput, "INVALID SLUG");
        setInputValue(nameInput, "Kyoto Bamboo Grove");
        setInputValue(latInput, "95");
        setInputValue(lonInput, "135.6713");
      });
      await act(async () => {
        locForm.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      });
      expect(fetchMock).toHaveBeenCalledTimes(callsBeforeLoc);
      expect(container.querySelector('[data-testid="location-form-error"]')).not.toBeNull();

      // Valid location submission
      await act(async () => {
        setInputValue(slugInput, "kyoto-bamboo-grove");
        setInputValue(latInput, "35.0168");
        setInputValue(filmInput, "Memoirs of a Geisha");
        setInputValue(countryInput, "jp");
      });
      await act(async () => {
        locForm.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      });
      await flushMicrotasks();

      const createLocCall = fetchMock.mock.calls.find(
        ([url, init]) => url === "/api/v1/locations" && init?.method === "POST",
      );
      expect(createLocCall).toBeDefined();
      expect(JSON.parse(String(createLocCall?.[1]?.body))).toEqual({
        slug: "kyoto-bamboo-grove",
        name: "Kyoto Bamboo Grove",
        film_title: "Memoirs of a Geisha",
        country_code: "JP",
        description: null,
        thumbnail_url: null,
        location: { lat: 35.0168, lon: 135.6713 },
      });
      expect(container.querySelector('[data-testid="location-form-success"]')?.textContent).toContain(
        "Kyoto Bamboo Grove",
      );

      // Submit JSON prompt job (new location auto-selected)
      const jobForm = container.querySelector('[data-testid="create-job-form"]') as HTMLFormElement;
      const promptInput = container.querySelector(
        '[data-testid="job-prompt-input"]',
      ) as HTMLTextAreaElement;

      await act(async () => {
        setInputValue(promptInput, "Morning mist filtering through tall green bamboo stalks");
      });
      await act(async () => {
        jobForm.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      });
      await flushMicrotasks();

      const jsonJobCall = fetchMock.mock.calls.find(
        ([url, init]) =>
          url === "/api/v1/jobs" && init?.method === "POST" && typeof init?.body === "string",
      );
      expect(jsonJobCall).toBeDefined();
      expect(JSON.parse(String(jsonJobCall?.[1]?.body))).toEqual({
        location_id: LOCATION_UUID_2,
        prompt: "Morning mist filtering through tall green bamboo stalks",
      });

      // Switch to multipart source mode and submit file job
      const sourceModeBtn = container.querySelector(
        '[data-testid="job-mode-source"]',
      ) as HTMLButtonElement;
      await act(async () => {
        sourceModeBtn.click();
      });

      const jobFileInput = container.querySelector(
        '[data-testid="job-file-input"]',
      ) as HTMLInputElement;
      const captureFile = makeFileFromBytes(new Uint8Array([1, 2, 3, 4]), "capture.zip", "application/zip");
      await act(async () => {
        setFileInputFiles(jobFileInput, [captureFile]);
      });
      await act(async () => {
        jobForm.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      });
      await flushMicrotasks();

      const multipartJobCall = fetchMock.mock.calls.find(
        ([url, init]) =>
          url === "/api/v1/jobs" && init?.method === "POST" && init?.body instanceof FormData,
      );
      expect(multipartJobCall).toBeDefined();
      const jobFormData = multipartJobCall?.[1]?.body as FormData;
      expect(jobFormData.get("location_id")).toBe(LOCATION_UUID_2);
      expect(jobFormData.get("file")).toBeTruthy();
    });

    it("surfaces sanitized ApiError messages when backend rejects a request", async () => {
      const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? "GET";
        if (url.startsWith("/api/v1/locations") && method === "GET") {
          return jsonResponse({ items: [makeLocation()], total: 1, limit: 100, offset: 0 });
        }
        if (url === "/api/v1/locations" && method === "POST") {
          return jsonResponse(
            { error: { code: "CONFLICT", message: "slug 'shibuya-crossing' already exists\n" } },
            409,
          );
        }
        if (url.startsWith("/api/v1/jobs") && method === "GET") {
          return jsonResponse({ items: [], total: 0, limit: 20, offset: 0 });
        }
        return jsonResponse({}, 404);
      });
      vi.stubGlobal("fetch", fetchMock);

      await act(async () => {
        root.render(React.createElement(StudioPage));
      });
      await flushMicrotasks();

      await act(async () => {
        setInputValue(
          container.querySelector('[data-testid="location-slug-input"]') as HTMLInputElement,
          "shibuya-crossing",
        );
        setInputValue(
          container.querySelector('[data-testid="location-name-input"]') as HTMLInputElement,
          "Shibuya Crossing",
        );
        setInputValue(
          container.querySelector('[data-testid="location-lat-input"]') as HTMLInputElement,
          "35.6595",
        );
        setInputValue(
          container.querySelector('[data-testid="location-lon-input"]') as HTMLInputElement,
          "139.7004",
        );
      });
      await act(async () => {
        (
          container.querySelector('[data-testid="create-location-form"]') as HTMLFormElement
        ).dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      });
      await flushMicrotasks();

      expect(container.querySelector('[data-testid="location-form-error"]')?.textContent).toBe(
        "slug 'shibuya-crossing' already exists",
      );
    });
  });

  describe("JobQueuePanel bounded polling, filtering, metadata & unmount cleanup", () => {
    it("polls >= 3000ms only while queued/processing jobs exist, stops on completion, filters status, and renders AssetMetadata + viewer links", async () => {
      vi.useFakeTimers();

      const activeJob = makeJob({
        id: "job-active-1",
        status: "processing",
        attempts: 1,
      });
      const completedJob = makeJob({
        id: "job-active-1",
        scene_id: "scene-done-1",
        status: "completed",
        result_object_key: "public/scenes/scene-done-1/scene.glb",
        result_asset_url: "/storage/cinema-assets/public/scenes/scene-done-1/scene.glb",
        attempts: 1,
        metadata: {
          byte_size: 2_621_440,
          triangle_count: 14_250,
          mesh_count: 4,
          node_count: 9,
          bounding_box: { min: [-5, 0, -5], max: [5, 8, 5] },
          glb_version: 2,
        },
      });

      let pollCount = 0;
      const fetchMock = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
        void _init;
        const url = String(input);
        if (url.includes("status=completed")) {
          return jsonResponse({ items: [completedJob], total: 1, limit: 20, offset: 0 });
        }
        pollCount += 1;
        if (pollCount === 1) {
          return jsonResponse({ items: [activeJob], total: 1, limit: 20, offset: 0 });
        }
        return jsonResponse({ items: [completedJob], total: 1, limit: 20, offset: 0 });
      });
      vi.stubGlobal("fetch", fetchMock);

      // Even if caller passes 500ms, JobQueuePanel must enforce >= 3000ms bounded interval
      await act(async () => {
        root.render(
          React.createElement(JobQueuePanel, {
            locations: [makeLocation()],
            pollIntervalMs: 500,
          }),
        );
      });
      await flushMicrotasks();

      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(container.querySelector('[data-testid="job-polling-indicator"]')).not.toBeNull();

      // Advance 2999ms -> must NOT have polled yet (interval clamped >= 3000ms)
      await act(async () => {
        vi.advanceTimersByTime(2999);
      });
      await flushMicrotasks();
      expect(fetchMock).toHaveBeenCalledTimes(1);

      // Advance remaining 1ms -> triggers second poll; returns completed job
      await act(async () => {
        vi.advanceTimersByTime(1);
      });
      await flushMicrotasks();
      expect(fetchMock).toHaveBeenCalledTimes(2);

      // Active jobs no longer exist -> polling stops completely
      expect(container.querySelector('[data-testid="job-polling-indicator"]')).toBeNull();
      await act(async () => {
        vi.advanceTimersByTime(30_000);
      });
      await flushMicrotasks();
      expect(fetchMock).toHaveBeenCalledTimes(2);

      // AssetMetadata stats and /locations/[slug] link rendered
      const metadataEl = container.querySelector('[data-testid="job-metadata-job-active-1"]');
      expect(metadataEl?.textContent).toContain("14,250");
      expect(metadataEl?.textContent).toContain("2.50 MB");
      expect(metadataEl?.textContent).toContain("10.0m × 8.0m × 10.0m");
      expect(metadataEl?.textContent).toContain("GLB v2");

      const viewerLink = container.querySelector(
        '[data-testid="job-viewer-link-job-active-1"]',
      ) as HTMLAnchorElement | null;
      expect(viewerLink?.getAttribute("href")).toBe("/locations/shibuya-crossing");

      // Status filter triggers filtered API query
      const completedFilterBtn = container.querySelector(
        '[data-testid="job-filter-completed"]',
      ) as HTMLButtonElement;
      await act(async () => {
        completedFilterBtn.click();
      });
      await flushMicrotasks();
      expect(String(fetchMock.mock.calls[2]?.[0])).toBe(
        "/api/v1/jobs?limit=20&offset=0&status=completed",
      );
    });

    it("aborts in-flight fetch and clears scheduled poll timer strictly on unmount", async () => {
      vi.useFakeTimers();

      const signals: AbortSignal[] = [];
      let callNumber = 0;

      const fetchMock = vi.fn((_input: RequestInfo | URL, init?: RequestInit) => {
        if (init?.signal) {
          signals.push(init.signal);
        }
        callNumber += 1;
        if (callNumber === 1) {
          return Promise.resolve(
            jsonResponse({
              items: [makeJob({ id: "job-queued-1", status: "queued" })],
              total: 1,
              limit: 20,
              offset: 0,
            }),
          );
        }
        // Second poll stays pending in-flight when unmounted
        return new Promise<Response>(() => {});
      });
      vi.stubGlobal("fetch", fetchMock);

      await act(async () => {
        root.render(
          React.createElement(JobQueuePanel, {
            locations: [makeLocation()],
          }),
        );
      });
      await flushMicrotasks();

      expect(fetchMock).toHaveBeenCalledTimes(1);

      // Advance 3000ms to launch the second poll (which stays pending)
      await act(async () => {
        vi.advanceTimersByTime(3000);
      });
      await flushMicrotasks();
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(signals[1]?.aborted).toBe(false);

      // Unmount while second request is in flight
      await act(async () => {
        root.unmount();
      });

      expect(signals[1]?.aborted).toBe(true);

      // Advancing timers after unmount must never fire any further requests
      await act(async () => {
        vi.advanceTimersByTime(60_000);
      });
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });
  });
});
