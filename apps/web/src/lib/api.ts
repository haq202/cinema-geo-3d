import type {
  ApiErrorBody,
  CreateJobJsonRequest,
  CreateLocationRequest,
  HealthResponse,
  JobDto,
  JobStatus,
  LocationDto,
  LocationWithScenesDto,
  PaginatedResponse,
  SceneConfig,
  SceneDto,
} from "./types";

export const DEFAULT_API_BASE_URL = "/api/v1";
export const DEFAULT_STORAGE_BASE_URL = "/storage";
export const DEFAULT_MAX_GLB_BYTES = 104_857_600; // 100 MiB

const GLB_MAGIC_BYTES = [0x67, 0x6c, 0x54, 0x46] as const; // "glTF"
const GLB_VERSION_2 = 2;
const GLB_HEADER_BYTES = 12;

const SLUG_REGEX = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const SAFE_ID_REGEX = /^[a-zA-Z0-9-]+$/;
const CONTROL_CHAR_REGEX = /[\x00-\x1f\x7f]/;
const SCHEME_REGEX = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;

export interface RequestOptions {
  signal?: AbortSignal;
}

export interface ListLocationsParams {
  limit?: number;
  offset?: number;
  lat?: number;
  lon?: number;
  radius_m?: number;
  q?: string;
}

export interface ListJobsParams {
  limit?: number;
  offset?: number;
  location_id?: string;
  status?: JobStatus;
}

export interface UploadSceneInput {
  title: string;
  file: Blob | File;
  filename?: string;
  scene_config?: SceneConfig | null;
  is_published?: boolean;
}

export interface CreateJobMultipartInput {
  location_id: string;
  file: Blob | File;
  filename?: string;
}

export interface GlbValidationResult {
  version: number;
  byteLength: number;
}

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly body?: unknown;

  constructor(status: number, code: string, message: string, body?: unknown) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.body = body;
  }
}

function hasPathTraversal(path: string): boolean {
  let decoded = path;
  try {
    decoded = decodeURIComponent(path);
  } catch {
    return true;
  }

  for (const candidate of [path, decoded]) {
    if (candidate.includes("\\") || CONTROL_CHAR_REGEX.test(candidate)) {
      return true;
    }
    const segments = candidate.split("/");
    if (segments.some((seg) => seg === "." || seg === "..")) {
      return true;
    }
  }
  return false;
}

export function resolveRelativeBaseUrl(
  rawValue: string | undefined,
  fallback: string,
): string {
  if (rawValue !== undefined && CONTROL_CHAR_REGEX.test(rawValue)) {
    throw new Error(`Base URL must not contain control characters`);
  }
  const value = (rawValue ?? fallback).trim();
  if (!value) {
    throw new Error("Base URL must not be empty");
  }
  if (
    SCHEME_REGEX.test(value) ||
    value.startsWith("//") ||
    !value.startsWith("/") ||
    hasPathTraversal(value)
  ) {
    throw new Error(`Base URL must be a safe same-origin relative path: "${value}"`);
  }
  return value.length > 1 ? value.replace(/\/+$/, "") : value;
}

export function getApiBaseUrl(): string {
  return resolveRelativeBaseUrl(
    process.env.NEXT_PUBLIC_API_BASE_URL,
    DEFAULT_API_BASE_URL,
  );
}

export function getStorageBaseUrl(): string {
  return resolveRelativeBaseUrl(
    process.env.NEXT_PUBLIC_STORAGE_BASE_URL,
    DEFAULT_STORAGE_BASE_URL,
  );
}

export function sanitizeStorageAssetUrl(url: string): string {
  if (typeof url !== "string" || url.length === 0) {
    throw new Error("Storage asset URL must be a non-empty string");
  }
  if (
    CONTROL_CHAR_REGEX.test(url) ||
    url.includes("\\") ||
    SCHEME_REGEX.test(url) ||
    url.startsWith("//") ||
    hasPathTraversal(url)
  ) {
    throw new Error(`Unsafe storage asset URL: "${url}"`);
  }

  const storageBase = getStorageBaseUrl();
  const requiredPrefix = `${storageBase}/`;
  if (!url.startsWith(requiredPrefix) || url.length <= requiredPrefix.length) {
    throw new Error(`Storage asset URL must start with "${requiredPrefix}"`);
  }

  return url;
}

export function validateGlbBuffer(
  buffer: ArrayBuffer | Uint8Array,
  maxBytes: number = DEFAULT_MAX_GLB_BYTES,
): GlbValidationResult {
  if (!Number.isFinite(maxBytes) || maxBytes <= 0) {
    throw new Error("maxBytes must be a positive number");
  }

  const bytes =
    buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);

  if (bytes.byteLength === 0) {
    throw new Error("GLB payload is empty");
  }
  if (bytes.byteLength > maxBytes) {
    throw new Error(
      `GLB payload (${bytes.byteLength} bytes) exceeds maximum allowed size (${maxBytes} bytes)`,
    );
  }
  if (bytes.byteLength < GLB_HEADER_BYTES) {
    throw new Error("GLB payload is shorter than the 12-byte header");
  }

  for (let i = 0; i < GLB_MAGIC_BYTES.length; i += 1) {
    if (bytes[i] !== GLB_MAGIC_BYTES[i]) {
      throw new Error("Invalid GLB magic bytes (expected 'glTF')");
    }
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const version = view.getUint32(4, true);
  if (version !== GLB_VERSION_2) {
    throw new Error(`Unsupported GLB version: ${version} (expected 2)`);
  }

  const declaredLength = view.getUint32(8, true);
  if (declaredLength !== bytes.byteLength) {
    throw new Error(
      `Declared GLB length (${declaredLength}) does not match buffer size (${bytes.byteLength})`,
    );
  }

  return {
    version,
    byteLength: bytes.byteLength,
  };
}

function validateSlug(slug: string): string {
  if (
    typeof slug !== "string" ||
    slug.length === 0 ||
    slug.length > 100 ||
    !SLUG_REGEX.test(slug)
  ) {
    throw new Error(`Invalid location slug: "${slug}"`);
  }
  return slug;
}

function validateId(id: string): string {
  if (
    typeof id !== "string" ||
    id.length === 0 ||
    id.length > 128 ||
    !SAFE_ID_REGEX.test(id)
  ) {
    throw new Error(`Invalid resource identifier: "${id}"`);
  }
  return id;
}

function buildQueryString(
  params: Record<string, string | number | undefined>,
): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined) {
      search.set(key, String(value));
    }
  }
  const serialized = search.toString();
  return serialized ? `?${serialized}` : "";
}

function isApiErrorBody(value: unknown): value is ApiErrorBody {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const candidate = value as { error?: unknown };
  if (typeof candidate.error !== "object" || candidate.error === null) {
    return false;
  }
  const err = candidate.error as { code?: unknown; message?: unknown };
  return typeof err.code === "string" && typeof err.message === "string";
}

async function requestJson<T>(
  path: string,
  init: RequestInit = {},
): Promise<T> {
  const url = `${getApiBaseUrl()}${path}`;
  const response = await fetch(url, init);

  if (!response.ok) {
    let parsedBody: unknown;
    try {
      parsedBody = await response.json();
    } catch {
      parsedBody = undefined;
    }

    if (isApiErrorBody(parsedBody)) {
      throw new ApiError(
        response.status,
        parsedBody.error.code,
        parsedBody.error.message,
        parsedBody,
      );
    }

    throw new ApiError(
      response.status,
      `HTTP_${response.status}`,
      response.statusText || `Request failed with status ${response.status}`,
      parsedBody,
    );
  }

  return (await response.json()) as T;
}

export async function checkHealth(
  options?: RequestOptions,
): Promise<HealthResponse> {
  return requestJson<HealthResponse>("/health", {
    method: "GET",
    signal: options?.signal,
  });
}

export async function listLocations(
  params: ListLocationsParams = {},
  options?: RequestOptions,
): Promise<PaginatedResponse<LocationDto>> {
  const query = buildQueryString({
    limit: params.limit,
    offset: params.offset,
    lat: params.lat,
    lon: params.lon,
    radius_m: params.radius_m,
    q: params.q,
  });
  return requestJson<PaginatedResponse<LocationDto>>(`/locations${query}`, {
    method: "GET",
    signal: options?.signal,
  });
}

export async function getLocationBySlug(
  slug: string,
  options?: RequestOptions,
): Promise<LocationWithScenesDto> {
  const safeSlug = validateSlug(slug);
  return requestJson<LocationWithScenesDto>(`/locations/${safeSlug}`, {
    method: "GET",
    signal: options?.signal,
  });
}

export async function createLocation(
  payload: CreateLocationRequest,
  options?: RequestOptions,
): Promise<LocationDto> {
  return requestJson<LocationDto>("/locations", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify(payload),
    signal: options?.signal,
  });
}

export async function listLocationScenes(
  slug: string,
  options?: RequestOptions,
): Promise<SceneDto[]> {
  const safeSlug = validateSlug(slug);
  return requestJson<SceneDto[]>(`/locations/${safeSlug}/scenes`, {
    method: "GET",
    signal: options?.signal,
  });
}

export async function getSceneById(
  id: string,
  options?: RequestOptions,
): Promise<SceneDto> {
  const safeId = validateId(id);
  return requestJson<SceneDto>(`/scenes/${safeId}`, {
    method: "GET",
    signal: options?.signal,
  });
}

export async function uploadScene(
  slug: string,
  input: UploadSceneInput,
  options?: RequestOptions,
): Promise<SceneDto> {
  const safeSlug = validateSlug(slug);
  const formData = new FormData();
  const filename =
    input.filename ??
    (input.file instanceof File ? input.file.name : "scene.glb");

  formData.append("file", input.file, filename);
  formData.append("title", input.title);

  if (input.scene_config !== undefined && input.scene_config !== null) {
    formData.append("scene_config", JSON.stringify(input.scene_config));
  }
  if (input.is_published !== undefined) {
    formData.append("is_published", String(input.is_published));
  }

  return requestJson<SceneDto>(`/locations/${safeSlug}/scenes`, {
    method: "POST",
    body: formData,
    signal: options?.signal,
  });
}

export async function listJobs(
  params: ListJobsParams = {},
  options?: RequestOptions,
): Promise<PaginatedResponse<JobDto>> {
  const query = buildQueryString({
    limit: params.limit,
    offset: params.offset,
    location_id: params.location_id,
    status: params.status,
  });
  return requestJson<PaginatedResponse<JobDto>>(`/jobs${query}`, {
    method: "GET",
    signal: options?.signal,
  });
}

export async function getJobById(
  id: string,
  options?: RequestOptions,
): Promise<JobDto> {
  const safeId = validateId(id);
  return requestJson<JobDto>(`/jobs/${safeId}`, {
    method: "GET",
    signal: options?.signal,
  });
}

export async function createJob(
  input: CreateJobJsonRequest | CreateJobMultipartInput,
  options?: RequestOptions,
): Promise<JobDto> {
  if ("file" in input) {
    const formData = new FormData();
    const filename =
      input.filename ??
      (input.file instanceof File ? input.file.name : "capture.bin");
    formData.append("location_id", input.location_id);
    formData.append("file", input.file, filename);

    return requestJson<JobDto>("/jobs", {
      method: "POST",
      body: formData,
      signal: options?.signal,
    });
  }

  return requestJson<JobDto>("/jobs", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify(input),
    signal: options?.signal,
  });
}
