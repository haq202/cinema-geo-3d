import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ApiError,
  checkHealth,
  createJob,
  createLocation,
  DEFAULT_MAX_GLB_BYTES,
  getApiBaseUrl,
  getJobById,
  getLocationBySlug,
  getSceneById,
  getStorageBaseUrl,
  listJobs,
  listLocations,
  listLocationScenes,
  resolveRelativeBaseUrl,
  sanitizeStorageAssetUrl,
  uploadScene,
  validateGlbBuffer,
} from "@/lib/api";
import type {
  CreateLocationRequest,
  HealthResponse,
  JobDto,
  LocationDto,
  LocationWithScenesDto,
  PaginatedResponse,
  SceneDto,
} from "@/lib/types";

function makeValidGlbBuffer(payloadBytes = 8): ArrayBuffer {
  const totalLength = 12 + payloadBytes;
  const buffer = new ArrayBuffer(totalLength);
  const bytes = new Uint8Array(buffer);
  const view = new DataView(buffer);

  // Magic: "glTF"
  bytes[0] = 0x67;
  bytes[1] = 0x6c;
  bytes[2] = 0x54;
  bytes[3] = 0x46;
  // Version: 2
  view.setUint32(4, 2, true);
  // Total declared length
  view.setUint32(8, totalLength, true);

  return buffer;
}

function mockJsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("base URL resolution & relative path enforcement", () => {
  const originalApiBase = process.env.NEXT_PUBLIC_API_BASE_URL;
  const originalStorageBase = process.env.NEXT_PUBLIC_STORAGE_BASE_URL;

  afterEach(() => {
    if (originalApiBase === undefined) {
      delete process.env.NEXT_PUBLIC_API_BASE_URL;
    } else {
      process.env.NEXT_PUBLIC_API_BASE_URL = originalApiBase;
    }
    if (originalStorageBase === undefined) {
      delete process.env.NEXT_PUBLIC_STORAGE_BASE_URL;
    } else {
      process.env.NEXT_PUBLIC_STORAGE_BASE_URL = originalStorageBase;
    }
  });

  it("defaults to /api/v1 and /storage and normalizes trailing slashes", () => {
    delete process.env.NEXT_PUBLIC_API_BASE_URL;
    delete process.env.NEXT_PUBLIC_STORAGE_BASE_URL;
    expect(getApiBaseUrl()).toBe("/api/v1");
    expect(getStorageBaseUrl()).toBe("/storage");

    expect(resolveRelativeBaseUrl("/api/v2/", "/api/v1")).toBe("/api/v2");
  });

  it("rejects external, protocol-relative, backslash, and traversal base URLs", () => {
    const invalid = [
      "https://api.example.com/api/v1",
      "http://localhost:8080/api/v1",
      "//evil.example.com/api/v1",
      "javascript:alert(1)",
      "api/v1",
      "/api/../secret",
      "/api/%2e%2e/secret",
      "/api\\v1",
      "/api/v1\n",
      "   ",
    ];
    for (const candidate of invalid) {
      expect(() => resolveRelativeBaseUrl(candidate, "/api/v1")).toThrow();
    }

    process.env.NEXT_PUBLIC_API_BASE_URL = "https://evil.example.com/api";
    expect(() => getApiBaseUrl()).toThrow();
  });
});

describe("sanitizeStorageAssetUrl", () => {
  beforeEach(() => {
    delete process.env.NEXT_PUBLIC_STORAGE_BASE_URL;
  });

  it("allows valid relative /storage/... asset paths", () => {
    const url = "/storage/cinema-assets/public/scenes/shibuya.glb";
    expect(sanitizeStorageAssetUrl(url)).toBe(url);
  });

  it("rejects external schemes, traversal, backslashes, control chars, and non-storage paths", () => {
    const invalid = [
      "",
      "/storage",
      "/storage/",
      "/api/v1/locations",
      "https://minio.local/storage/a.glb",
      "http://localhost:9000/storage/a.glb",
      "//evil.example.com/storage/a.glb",
      "javascript:alert(1)",
      "/storage/../../etc/passwd",
      "/storage/%2e%2e/secret.glb",
      "/storage/bucket\\file.glb",
      "/storage/bucket/file.glb\x00",
      "/storage/bucket/file.glb\n",
    ];
    for (const candidate of invalid) {
      expect(() => sanitizeStorageAssetUrl(candidate)).toThrow();
    }
  });
});

describe("validateGlbBuffer", () => {
  it("accepts a valid GLB v2 buffer", () => {
    const buffer = makeValidGlbBuffer(16);
    expect(validateGlbBuffer(buffer)).toEqual({
      version: 2,
      byteLength: 28,
    });
  });

  it("rejects empty, truncated, bad-magic, bad-version, length-mismatch, and oversized buffers", () => {
    expect(() => validateGlbBuffer(new ArrayBuffer(0))).toThrow(/empty/i);
    expect(() => validateGlbBuffer(new ArrayBuffer(8))).toThrow(/12-byte/i);

    const badMagic = makeValidGlbBuffer(4);
    new Uint8Array(badMagic)[0] = 0x00;
    expect(() => validateGlbBuffer(badMagic)).toThrow(/magic/i);

    const badVersion = makeValidGlbBuffer(4);
    new DataView(badVersion).setUint32(4, 1, true);
    expect(() => validateGlbBuffer(badVersion)).toThrow(/version/i);

    const badLength = makeValidGlbBuffer(4);
    new DataView(badLength).setUint32(8, 999, true);
    expect(() => validateGlbBuffer(badLength)).toThrow(/length/i);

    const tooLarge = makeValidGlbBuffer(20);
    expect(() => validateGlbBuffer(tooLarge, 16)).toThrow(/exceeds/i);
    expect(DEFAULT_MAX_GLB_BYTES).toBe(104_857_600);
  });
});

describe("API client methods", () => {
  const fetchMock = vi.fn<typeof fetch>();

  beforeEach(() => {
    delete process.env.NEXT_PUBLIC_API_BASE_URL;
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("checkHealth calls GET /api/v1/health with AbortSignal", async () => {
    const payload: HealthResponse = { status: "ok", service: "api-server" };
    fetchMock.mockResolvedValueOnce(mockJsonResponse(payload));
    const controller = new AbortController();

    const res = await checkHealth({ signal: controller.signal });
    expect(res).toEqual(payload);
    expect(fetchMock).toHaveBeenCalledWith("/api/v1/health", {
      method: "GET",
      signal: controller.signal,
    });
  });

  it("listLocations serializes query parameters", async () => {
    const page: PaginatedResponse<LocationDto> = {
      items: [],
      total: 0,
      limit: 10,
      offset: 20,
    };
    fetchMock.mockResolvedValueOnce(mockJsonResponse(page));

    const res = await listLocations({
      limit: 10,
      offset: 20,
      lat: 35.6595,
      lon: 139.7004,
      radius_m: 500,
      q: "shibuya",
    });

    expect(res).toEqual(page);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe(
      "/api/v1/locations?limit=10&offset=20&lat=35.6595&lon=139.7004&radius_m=500&q=shibuya",
    );
    expect(init?.method).toBe("GET");
  });

  it("getLocationBySlug fetches location and rejects path-traversal slugs", async () => {
    const locationWithScenes: LocationWithScenesDto = {
      id: "11111111-1111-1111-1111-111111111111",
      slug: "shibuya-crossing",
      name: "Shibuya Crossing",
      description: null,
      film_title: "Lost in Translation",
      country_code: "JP",
      location: { lat: 35.6595, lon: 139.7004 },
      thumbnail_url: null,
      created_at: "2026-01-01T00:00:00Z",
      updated_at: "2026-01-01T00:00:00Z",
      scenes: [],
    };
    fetchMock.mockResolvedValueOnce(mockJsonResponse(locationWithScenes));

    const res = await getLocationBySlug("shibuya-crossing");
    expect(res).toEqual(locationWithScenes);
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/locations/shibuya-crossing",
      expect.objectContaining({ method: "GET" }),
    );

    await expect(getLocationBySlug("../admin")).rejects.toThrow(/Invalid location slug/);
    await expect(getLocationBySlug("BAD_SLUG")).rejects.toThrow(/Invalid location slug/);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("createLocation sends JSON POST /api/v1/locations", async () => {
    const reqBody: CreateLocationRequest = {
      slug: "tokyo-tower",
      name: "Tokyo Tower",
      location: { lat: 35.6586, lon: 139.7454 },
    };
    const created: LocationDto = {
      id: "22222222-2222-2222-2222-222222222222",
      slug: reqBody.slug,
      name: reqBody.name,
      description: null,
      film_title: null,
      country_code: null,
      location: reqBody.location,
      thumbnail_url: null,
      created_at: "2026-01-01T00:00:00Z",
      updated_at: "2026-01-01T00:00:00Z",
    };
    fetchMock.mockResolvedValueOnce(mockJsonResponse(created, 201));

    const res = await createLocation(reqBody);
    expect(res).toEqual(created);
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/locations",
      expect.objectContaining({
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(reqBody),
      }),
    );
  });

  it("listLocationScenes and getSceneById fetch scenes", async () => {
    const scene: SceneDto = {
      id: "33333333-3333-3333-3333-333333333333",
      location_id: "11111111-1111-1111-1111-111111111111",
      title: "Night Rain",
      asset_object_key: "public/scenes/shibuya.glb",
      asset_url: "/storage/cinema-assets/public/scenes/shibuya.glb",
      asset_size_bytes: 2048,
      triangle_count: 1200,
      bounding_box: { min: [-1, 0, -1], max: [1, 2, 1] },
      scene_config: null,
      is_published: true,
      created_at: "2026-01-01T00:00:00Z",
      updated_at: "2026-01-01T00:00:00Z",
    };
    fetchMock
      .mockResolvedValueOnce(mockJsonResponse([scene]))
      .mockResolvedValueOnce(mockJsonResponse(scene));

    const scenes = await listLocationScenes("shibuya-crossing");
    expect(scenes).toEqual([scene]);
    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      "/api/v1/locations/shibuya-crossing/scenes",
      expect.objectContaining({ method: "GET" }),
    );

    const fetched = await getSceneById(scene.id);
    expect(fetched).toEqual(scene);
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      `/api/v1/scenes/${scene.id}`,
      expect.objectContaining({ method: "GET" }),
    );

    await expect(getSceneById("../etc")).rejects.toThrow(/Invalid resource identifier/);
  });

  it("uploadScene sends multipart FormData with file, title, scene_config, and is_published", async () => {
    const scene: SceneDto = {
      id: "44444444-4444-4444-4444-444444444444",
      location_id: "11111111-1111-1111-1111-111111111111",
      title: "Dusk",
      asset_object_key: "public/scenes/dusk.glb",
      asset_url: "/storage/cinema-assets/public/scenes/dusk.glb",
      asset_size_bytes: 20,
      triangle_count: 100,
      bounding_box: null,
      scene_config: { ambient_intensity: 0.7 },
      is_published: false,
      created_at: "2026-01-01T00:00:00Z",
      updated_at: "2026-01-01T00:00:00Z",
    };
    fetchMock.mockResolvedValueOnce(mockJsonResponse(scene, 201));

    const blob = new Blob([makeValidGlbBuffer(8)], {
      type: "model/gltf-binary",
    });
    const res = await uploadScene("shibuya-crossing", {
      title: "Dusk",
      file: blob,
      filename: "dusk.glb",
      scene_config: { ambient_intensity: 0.7 },
      is_published: false,
    });

    expect(res).toEqual(scene);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe("/api/v1/locations/shibuya-crossing/scenes");
    expect(init?.method).toBe("POST");
    expect(init?.body).toBeInstanceOf(FormData);
    const form = init?.body as FormData;
    expect(form.get("title")).toBe("Dusk");
    expect(form.get("scene_config")).toBe(JSON.stringify({ ambient_intensity: 0.7 }));
    expect(form.get("is_published")).toBe("false");
    expect(form.get("file")).toBeTruthy();
  });

  it("listJobs, getJobById, and createJob (JSON & multipart) work as expected", async () => {
    const job: JobDto = {
      id: "55555555-5555-5555-5555-555555555555",
      location_id: "11111111-1111-1111-1111-111111111111",
      scene_id: null,
      status: "queued",
      source_object_key: "staging/jobs/555/input.bin",
      result_object_key: null,
      result_asset_url: null,
      error_message: null,
      metadata: null,
      attempts: 0,
      created_at: "2026-01-01T00:00:00Z",
      updated_at: "2026-01-01T00:00:00Z",
    };

    fetchMock
      .mockResolvedValueOnce(
        mockJsonResponse({ items: [job], total: 1, limit: 20, offset: 0 }),
      )
      .mockResolvedValueOnce(mockJsonResponse(job))
      .mockResolvedValueOnce(mockJsonResponse(job, 202))
      .mockResolvedValueOnce(mockJsonResponse(job, 202));

    const jobsPage = await listJobs({
      location_id: job.location_id,
      status: "queued",
    });
    expect(jobsPage.items).toEqual([job]);
    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      `/api/v1/jobs?location_id=${job.location_id}&status=queued`,
      expect.objectContaining({ method: "GET" }),
    );

    const fetchedJob = await getJobById(job.id);
    expect(fetchedJob).toEqual(job);
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      `/api/v1/jobs/${job.id}`,
      expect.objectContaining({ method: "GET" }),
    );

    const createdJson = await createJob({
      location_id: job.location_id,
      prompt: "neon rain street",
    });
    expect(createdJson).toEqual(job);
    expect(fetchMock).toHaveBeenNthCalledWith(
      3,
      "/api/v1/jobs",
      expect.objectContaining({
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          location_id: job.location_id,
          prompt: "neon rain street",
        }),
      }),
    );

    const captureBlob = new Blob([new Uint8Array([1, 2, 3, 4])]);
    const createdMultipart = await createJob({
      location_id: job.location_id,
      file: captureBlob,
      filename: "capture.mp4",
    });
    expect(createdMultipart).toEqual(job);
    const [, multipartInit] = fetchMock.mock.calls[3]!;
    expect(multipartInit?.body).toBeInstanceOf(FormData);
    const form = multipartInit?.body as FormData;
    expect(form.get("location_id")).toBe(job.location_id);
    expect(form.get("file")).toBeTruthy();
  });

  it("parses ApiErrorBody { error: { code, message } } and non-JSON error responses", async () => {
    fetchMock.mockResolvedValueOnce(
      mockJsonResponse(
        { error: { code: "NOT_FOUND", message: "location 'x' not found" } },
        404,
      ),
    );

    await expect(getLocationBySlug("missing-slug")).rejects.toMatchObject({
      name: "ApiError",
      status: 404,
      code: "NOT_FOUND",
      message: "location 'x' not found",
    });

    fetchMock.mockResolvedValueOnce(
      new Response("Bad Gateway", { status: 502, statusText: "Bad Gateway" }),
    );

    try {
      await checkHealth();
      expect.unreachable("Expected ApiError");
    } catch (err) {
      expect(err).toBeInstanceOf(ApiError);
      const apiErr = err as ApiError;
      expect(apiErr.status).toBe(502);
      expect(apiErr.code).toBe("HTTP_502");
      expect(apiErr.message).toBe("Bad Gateway");
    }
  });
});
