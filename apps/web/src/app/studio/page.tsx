"use client";

import Link from "next/link";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
} from "react";
import { JobQueuePanel } from "@/components/studio/JobQueuePanel";
import {
  ApiError,
  createJob,
  createLocation,
  DEFAULT_MAX_GLB_BYTES,
  listLocations,
  sanitizeStorageAssetUrl,
  uploadScene,
  validateGlbBuffer,
} from "@/lib/api";
import { isValidLocationSlug, MAX_SLUG_LENGTH } from "@/lib/slug";
import type {
  CreateLocationRequest,
  JobDto,
  LocationDto,
  SceneConfig,
  SceneDto,
} from "@/lib/types";

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const COUNTRY_CODE_REGEX = /^[A-Z]{2}$/;
const CONTROL_CHARS_REGEX = /[\x00-\x1f\x7f]/g;
const MAX_NAME_LENGTH = 200;
const MAX_FILM_TITLE_LENGTH = 200;
const MAX_DESCRIPTION_LENGTH = 4_000;
const MAX_PROMPT_LENGTH = 4_000;
const MAX_ERROR_LENGTH = 300;

type JobSubmissionMode = "prompt" | "source";

function hasGlbExtension(fileName: string): boolean {
  return fileName.trim().toLowerCase().endsWith(".glb");
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === "AbortError";
}

function sanitizeDisplayText(raw: string, fallback: string): string {
  const cleaned = raw.replace(CONTROL_CHARS_REGEX, " ").trim();
  if (!cleaned) {
    return fallback;
  }
  return cleaned.length > MAX_ERROR_LENGTH
    ? `${cleaned.slice(0, MAX_ERROR_LENGTH)}...`
    : cleaned;
}

function formatApiError(error: unknown, fallback: string): string {
  if (error instanceof ApiError) {
    return sanitizeDisplayText(error.message, fallback);
  }
  return fallback;
}

async function readBlobAsArrayBuffer(blob: Blob): Promise<ArrayBuffer> {
  if (typeof blob.arrayBuffer === "function") {
    return blob.arrayBuffer();
  }
  return new Response(blob).arrayBuffer();
}

function parseOptionalSceneConfig(rawText: string):
  | { ok: true; value: SceneConfig | null }
  | { ok: false; error: string } {
  const trimmed = rawText.trim();
  if (!trimmed) {
    return { ok: true, value: null };
  }
  if (trimmed.includes("\0")) {
    return { ok: false, error: "scene_config must not contain NUL bytes." };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return { ok: false, error: "scene_config must be valid JSON." };
  }

  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return { ok: false, error: "scene_config must be a JSON object." };
  }

  const candidate = parsed as Record<string, unknown>;
  if (
    candidate.ambient_intensity !== undefined &&
    candidate.ambient_intensity !== null &&
    (typeof candidate.ambient_intensity !== "number" ||
      !Number.isFinite(candidate.ambient_intensity) ||
      candidate.ambient_intensity < 0)
  ) {
    return {
      ok: false,
      error: "scene_config.ambient_intensity must be a non-negative finite number.",
    };
  }

  if (
    candidate.exposure !== undefined &&
    candidate.exposure !== null &&
    (typeof candidate.exposure !== "number" ||
      !Number.isFinite(candidate.exposure) ||
      candidate.exposure <= 0)
  ) {
    return {
      ok: false,
      error: "scene_config.exposure must be a positive finite number.",
    };
  }

  if (candidate.keyframes !== undefined && !Array.isArray(candidate.keyframes)) {
    return {
      ok: false,
      error: "scene_config.keyframes must be an array when provided.",
    };
  }

  return { ok: true, value: parsed as SceneConfig };
}

function validateLocationFormInputs(fields: {
  slug: string;
  name: string;
  lat: string;
  lon: string;
  filmTitle: string;
  countryCode: string;
  thumbnailUrl: string;
  description: string;
}): { ok: true; payload: CreateLocationRequest } | { ok: false; error: string } {
  const slug = fields.slug.trim();
  if (!isValidLocationSlug(slug)) {
    return {
      ok: false,
      error:
        `Slug must be 1–${MAX_SLUG_LENGTH} lowercase alphanumeric characters separated by single hyphens (e.g. shibuya-crossing).`,
    };
  }

  const nameRaw = fields.name;
  if (nameRaw.includes("\0")) {
    return { ok: false, error: "Location name must not contain NUL bytes." };
  }
  const name = nameRaw.trim();
  if (!name || name.length > MAX_NAME_LENGTH) {
    return {
      ok: false,
      error: `Location name must be between 1 and ${MAX_NAME_LENGTH} characters.`,
    };
  }

  const latTrimmed = fields.lat.trim();
  const lonTrimmed = fields.lon.trim();
  if (!latTrimmed || !lonTrimmed) {
    return { ok: false, error: "WGS84 latitude and longitude are required." };
  }

  const lat = Number(latTrimmed);
  const lon = Number(lonTrimmed);
  if (!Number.isFinite(lat) || lat < -90 || lat > 90) {
    return { ok: false, error: "Latitude must be a finite number between -90 and 90." };
  }
  if (!Number.isFinite(lon) || lon < -180 || lon > 180) {
    return { ok: false, error: "Longitude must be a finite number between -180 and 180." };
  }

  if (fields.filmTitle.includes("\0")) {
    return { ok: false, error: "Film title must not contain NUL bytes." };
  }
  const filmTitle = fields.filmTitle.trim();
  if (filmTitle.length > MAX_FILM_TITLE_LENGTH) {
    return {
      ok: false,
      error: `Film title must not exceed ${MAX_FILM_TITLE_LENGTH} characters.`,
    };
  }

  const countryCode = fields.countryCode.trim().toUpperCase();
  if (countryCode && !COUNTRY_CODE_REGEX.test(countryCode)) {
    return {
      ok: false,
      error: "Country code must be a 2-letter uppercase ISO code (e.g. JP).",
    };
  }

  if (fields.description.includes("\0")) {
    return { ok: false, error: "Description must not contain NUL bytes." };
  }
  const description = fields.description.trim();
  if (description.length > MAX_DESCRIPTION_LENGTH) {
    return {
      ok: false,
      error: `Description must not exceed ${MAX_DESCRIPTION_LENGTH} characters.`,
    };
  }

  let thumbnailUrl: string | null = null;
  const rawThumb = fields.thumbnailUrl.trim();
  if (rawThumb) {
    try {
      thumbnailUrl = sanitizeStorageAssetUrl(rawThumb);
    } catch {
      return {
        ok: false,
        error: "Thumbnail URL must be a valid relative /storage/... path.",
      };
    }
  }

  return {
    ok: true,
    payload: {
      slug,
      name,
      film_title: filmTitle || null,
      country_code: countryCode || null,
      description: description || null,
      thumbnail_url: thumbnailUrl,
      location: { lat, lon },
    },
  };
}

export default function StudioPage() {
  const [locations, setLocations] = useState<LocationDto[]>([]);
  const [locationsLoading, setLocationsLoading] = useState(true);
  const [locationsError, setLocationsError] = useState<string | null>(null);

  // Workflow 1: Create Location state
  const [locSlug, setLocSlug] = useState("");
  const [locName, setLocName] = useState("");
  const [locLat, setLocLat] = useState("");
  const [locLon, setLocLon] = useState("");
  const [locFilmTitle, setLocFilmTitle] = useState("");
  const [locCountryCode, setLocCountryCode] = useState("");
  const [locThumbnailUrl, setLocThumbnailUrl] = useState("");
  const [locDescription, setLocDescription] = useState("");
  const [locSubmitting, setLocSubmitting] = useState(false);
  const [locError, setLocError] = useState<string | null>(null);
  const [locSuccess, setLocSuccess] = useState<LocationDto | null>(null);

  // Workflow 2: Upload .glb Scene state
  const [sceneSlug, setSceneSlug] = useState("");
  const [sceneTitle, setSceneTitle] = useState("");
  const [sceneFile, setSceneFile] = useState<File | null>(null);
  const [sceneConfigText, setSceneConfigText] = useState("");
  const [sceneIsPublished, setSceneIsPublished] = useState(true);
  const [sceneSubmitting, setSceneSubmitting] = useState(false);
  const [sceneError, setSceneError] = useState<string | null>(null);
  const [sceneSuccess, setSceneSuccess] = useState<{ scene: SceneDto; slug: string } | null>(null);

  // Workflow 3: AI Reconstruction Job state
  const [jobLocationId, setJobLocationId] = useState("");
  const [jobMode, setJobMode] = useState<JobSubmissionMode>("prompt");
  const [jobPrompt, setJobPrompt] = useState("");
  const [jobSourceFile, setJobSourceFile] = useState<File | null>(null);
  const [jobSubmitting, setJobSubmitting] = useState(false);
  const [jobError, setJobError] = useState<string | null>(null);
  const [jobSuccess, setJobSuccess] = useState<JobDto | null>(null);
  const [jobRefreshKey, setJobRefreshKey] = useState(0);

  const isMountedRef = useRef(true);
  const locationSubmitControllerRef = useRef<AbortController | null>(null);
  const sceneSubmitControllerRef = useRef<AbortController | null>(null);
  const jobSubmitControllerRef = useRef<AbortController | null>(null);
  const sceneFileInputRef = useRef<HTMLInputElement | null>(null);
  const jobFileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    isMountedRef.current = true;
    const controller = new AbortController();

    setLocationsLoading(true);
    setLocationsError(null);

    listLocations({ limit: 100, offset: 0 }, { signal: controller.signal })
      .then((response) => {
        if (!isMountedRef.current || controller.signal.aborted) {
          return;
        }
        setLocations(response.items);
        if (response.items.length > 0) {
          const first = response.items[0];
          if (first) {
            setSceneSlug((prev) => prev || first.slug);
            setJobLocationId((prev) => prev || first.id);
          }
        }
        setLocationsLoading(false);
      })
      .catch((error: unknown) => {
        if (!isMountedRef.current || controller.signal.aborted || isAbortError(error)) {
          return;
        }
        setLocationsError(formatApiError(error, "Unable to load existing locations."));
        setLocationsLoading(false);
      });

    return () => {
      isMountedRef.current = false;
      controller.abort();
      locationSubmitControllerRef.current?.abort();
      sceneSubmitControllerRef.current?.abort();
      jobSubmitControllerRef.current?.abort();
    };
  }, []);

  const handleCreateLocation = useCallback(
    async (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      setLocError(null);
      setLocSuccess(null);

      const validation = validateLocationFormInputs({
        slug: locSlug,
        name: locName,
        lat: locLat,
        lon: locLon,
        filmTitle: locFilmTitle,
        countryCode: locCountryCode,
        thumbnailUrl: locThumbnailUrl,
        description: locDescription,
      });

      if (!validation.ok) {
        setLocError(validation.error);
        return;
      }

      locationSubmitControllerRef.current?.abort();
      const controller = new AbortController();
      locationSubmitControllerRef.current = controller;
      setLocSubmitting(true);

      try {
        const created = await createLocation(validation.payload, { signal: controller.signal });
        if (!isMountedRef.current || controller.signal.aborted) {
          return;
        }
        setLocations((prev) => [created, ...prev.filter((item) => item.id !== created.id)]);
        setSceneSlug(created.slug);
        setJobLocationId(created.id);
        setLocSuccess(created);
        setLocSlug("");
        setLocName("");
        setLocLat("");
        setLocLon("");
        setLocFilmTitle("");
        setLocCountryCode("");
        setLocThumbnailUrl("");
        setLocDescription("");
      } catch (error: unknown) {
        if (!isMountedRef.current || controller.signal.aborted || isAbortError(error)) {
          return;
        }
        setLocError(formatApiError(error, "Failed to create location."));
      } finally {
        if (isMountedRef.current && locationSubmitControllerRef.current === controller) {
          setLocSubmitting(false);
          locationSubmitControllerRef.current = null;
        }
      }
    },
    [
      locCountryCode,
      locDescription,
      locFilmTitle,
      locLat,
      locLon,
      locName,
      locSlug,
      locThumbnailUrl,
    ],
  );

  const handleSceneFileChange = useCallback((event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0] ?? null;
    setSceneFile(file);
    setSceneError(null);
    setSceneSuccess(null);
  }, []);

  const handleUploadScene = useCallback(
    async (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      setSceneError(null);
      setSceneSuccess(null);

      const targetSlug = sceneSlug.trim();
      if (!isValidLocationSlug(targetSlug)) {
        setSceneError("Select a valid target location before uploading a .glb scene.");
        return;
      }

      if (sceneTitle.includes("\0")) {
        setSceneError("Scene title must not contain NUL bytes.");
        return;
      }
      const trimmedTitle = sceneTitle.trim();
      if (!trimmedTitle || trimmedTitle.length > MAX_NAME_LENGTH) {
        setSceneError(`Scene title must be between 1 and ${MAX_NAME_LENGTH} characters.`);
        return;
      }

      const configCheck = parseOptionalSceneConfig(sceneConfigText);
      if (!configCheck.ok) {
        setSceneError(configCheck.error);
        return;
      }

      if (!sceneFile) {
        setSceneError("Select a binary .glb file to upload.");
        return;
      }

      if (!hasGlbExtension(sceneFile.name)) {
        setSceneError("Selected file must have a .glb extension.");
        return;
      }

      if (sceneFile.size === 0) {
        setSceneError("Selected .glb file is empty.");
        return;
      }

      if (sceneFile.size > DEFAULT_MAX_GLB_BYTES) {
        setSceneError(
          `GLB file (${sceneFile.size.toLocaleString("en-US")} bytes) exceeds the 100 MiB (${DEFAULT_MAX_GLB_BYTES.toLocaleString("en-US")} bytes) limit.`,
        );
        return;
      }

      try {
        const buffer = await readBlobAsArrayBuffer(sceneFile);
        validateGlbBuffer(buffer, DEFAULT_MAX_GLB_BYTES);
      } catch (error: unknown) {
        const message =
          error instanceof Error ? error.message : "Invalid .glb file header or size.";
        setSceneError(sanitizeDisplayText(message, "Invalid .glb file."));
        return;
      }

      sceneSubmitControllerRef.current?.abort();
      const controller = new AbortController();
      sceneSubmitControllerRef.current = controller;
      setSceneSubmitting(true);

      try {
        const uploaded = await uploadScene(
          targetSlug,
          {
            title: trimmedTitle,
            file: sceneFile,
            scene_config: configCheck.value,
            is_published: sceneIsPublished,
          },
          { signal: controller.signal },
        );
        if (!isMountedRef.current || controller.signal.aborted) {
          return;
        }
        setSceneSuccess({ scene: uploaded, slug: targetSlug });
        setSceneTitle("");
        setSceneFile(null);
        setSceneConfigText("");
        if (sceneFileInputRef.current) {
          sceneFileInputRef.current.value = "";
        }
      } catch (error: unknown) {
        if (!isMountedRef.current || controller.signal.aborted || isAbortError(error)) {
          return;
        }
        setSceneError(formatApiError(error, "Failed to upload .glb scene."));
      } finally {
        if (isMountedRef.current && sceneSubmitControllerRef.current === controller) {
          setSceneSubmitting(false);
          sceneSubmitControllerRef.current = null;
        }
      }
    },
    [sceneConfigText, sceneFile, sceneIsPublished, sceneSlug, sceneTitle],
  );

  const handleJobFileChange = useCallback((event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0] ?? null;
    setJobSourceFile(file);
    setJobError(null);
    setJobSuccess(null);
  }, []);

  const handleLaunchJob = useCallback(
    async (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      setJobError(null);
      setJobSuccess(null);

      const targetLocationId = jobLocationId.trim();
      if (!UUID_REGEX.test(targetLocationId)) {
        setJobError("Select a valid target location before launching a reconstruction job.");
        return;
      }

      if (jobMode === "prompt") {
        if (jobPrompt.includes("\0")) {
          setJobError("Prompt must not contain NUL bytes.");
          return;
        }
        const trimmedPrompt = jobPrompt.trim();
        if (!trimmedPrompt) {
          setJobError("Enter a reconstruction prompt describing the location scene.");
          return;
        }
        if (trimmedPrompt.length > MAX_PROMPT_LENGTH) {
          setJobError(`Prompt must not exceed ${MAX_PROMPT_LENGTH} characters.`);
          return;
        }

        jobSubmitControllerRef.current?.abort();
        const controller = new AbortController();
        jobSubmitControllerRef.current = controller;
        setJobSubmitting(true);

        try {
          const created = await createJob(
            { location_id: targetLocationId, prompt: trimmedPrompt },
            { signal: controller.signal },
          );
          if (!isMountedRef.current || controller.signal.aborted) {
            return;
          }
          setJobSuccess(created);
          setJobPrompt("");
          setJobRefreshKey((k) => k + 1);
        } catch (error: unknown) {
          if (!isMountedRef.current || controller.signal.aborted || isAbortError(error)) {
            return;
          }
          setJobError(formatApiError(error, "Failed to queue reconstruction job."));
        } finally {
          if (isMountedRef.current && jobSubmitControllerRef.current === controller) {
            setJobSubmitting(false);
            jobSubmitControllerRef.current = null;
          }
        }
        return;
      }

      if (!jobSourceFile) {
        setJobError("Select a source capture file to upload.");
        return;
      }
      if (jobSourceFile.size === 0) {
        setJobError("Selected source file is empty.");
        return;
      }
      if (jobSourceFile.size > DEFAULT_MAX_GLB_BYTES) {
        setJobError(
          `Source file exceeds the 100 MiB (${DEFAULT_MAX_GLB_BYTES.toLocaleString("en-US")} bytes) limit.`,
        );
        return;
      }

      jobSubmitControllerRef.current?.abort();
      const controller = new AbortController();
      jobSubmitControllerRef.current = controller;
      setJobSubmitting(true);

      try {
        const created = await createJob(
          { location_id: targetLocationId, file: jobSourceFile },
          { signal: controller.signal },
        );
        if (!isMountedRef.current || controller.signal.aborted) {
          return;
        }
        setJobSuccess(created);
        setJobSourceFile(null);
        if (jobFileInputRef.current) {
          jobFileInputRef.current.value = "";
        }
        setJobRefreshKey((k) => k + 1);
      } catch (error: unknown) {
        if (!isMountedRef.current || controller.signal.aborted || isAbortError(error)) {
          return;
        }
        setJobError(formatApiError(error, "Failed to upload reconstruction source."));
      } finally {
        if (isMountedRef.current && jobSubmitControllerRef.current === controller) {
          setJobSubmitting(false);
          jobSubmitControllerRef.current = null;
        }
      }
    },
    [jobLocationId, jobMode, jobPrompt, jobSourceFile],
  );

  return (
    <div className="mx-auto flex w-full max-w-7xl flex-col gap-8 px-4 py-8 sm:px-6">
      <header className="flex flex-col justify-between gap-4 border-b border-cinema-border pb-6 sm:flex-row sm:items-end">
        <div>
          <p className="text-xs font-semibold uppercase tracking-widest text-cinema-accent">
            3D Production Workspace
          </p>
          <h1 className="mt-1 text-2xl font-semibold tracking-tight text-cinema-text sm:text-3xl">
            Location Studio
          </h1>
          <p className="mt-1.5 max-w-2xl text-sm text-cinema-muted">
            Register real-world filming locations, upload preflight-validated binary{" "}
            <span className="font-mono text-cinema-text">.glb</span> scenes, and launch async AI
            3D reconstruction jobs.
          </p>
        </div>

        <Link
          href="/"
          className="inline-flex h-10 shrink-0 items-center justify-center rounded-lg border border-cinema-border bg-cinema-surface px-4 text-sm font-medium text-cinema-text transition-colors hover:border-cinema-accent hover:text-cinema-accent"
        >
          ← Back to Explore
        </Link>
      </header>

      {locationsError ? (
        <div
          role="alert"
          data-testid="studio-locations-error"
          className="rounded-lg border border-red-500/40 bg-red-950/30 px-4 py-3 text-xs text-red-300"
        >
          {locationsError}
        </div>
      ) : null}

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        {/* 1. Create Location Form */}
        <section
          aria-label="Create Location"
          className="flex flex-col gap-4 rounded-xl border border-cinema-border bg-cinema-surface p-5 shadow-lg"
        >
          <div className="border-b border-cinema-border pb-3">
            <p className="font-mono text-[11px] uppercase tracking-wider text-cinema-accent">
              Workflow 01
            </p>
            <h2 className="mt-0.5 text-base font-semibold text-cinema-text">Create Location</h2>
            <p className="mt-0.5 text-xs text-cinema-muted">
              Register a location slug and WGS84 coordinates.
            </p>
          </div>

          <form
            onSubmit={handleCreateLocation}
            data-testid="create-location-form"
            className="flex flex-1 flex-col gap-3"
            noValidate
          >
            <label className="flex flex-col gap-1">
              <span className="text-xs font-medium text-cinema-muted">Slug *</span>
              <input
                type="text"
                value={locSlug}
                onChange={(e) => setLocSlug(e.target.value)}
                placeholder="shibuya-crossing"
                data-testid="location-slug-input"
                className="h-9 rounded-lg border border-cinema-border bg-cinema-bg px-3 font-mono text-xs text-cinema-text placeholder:text-cinema-muted/60 focus:border-cinema-accent focus:outline-none"
              />
            </label>

            <label className="flex flex-col gap-1">
              <span className="text-xs font-medium text-cinema-muted">Location Name *</span>
              <input
                type="text"
                value={locName}
                onChange={(e) => setLocName(e.target.value)}
                placeholder="Shibuya Crossing"
                data-testid="location-name-input"
                className="h-9 rounded-lg border border-cinema-border bg-cinema-bg px-3 text-xs text-cinema-text placeholder:text-cinema-muted/60 focus:border-cinema-accent focus:outline-none"
              />
            </label>

            <div className="grid grid-cols-2 gap-2.5">
              <label className="flex flex-col gap-1">
                <span className="text-xs font-medium text-cinema-muted">Latitude *</span>
                <input
                  type="number"
                  step="any"
                  min={-90}
                  max={90}
                  value={locLat}
                  onChange={(e) => setLocLat(e.target.value)}
                  placeholder="35.6595"
                  data-testid="location-lat-input"
                  className="h-9 rounded-lg border border-cinema-border bg-cinema-bg px-3 font-mono text-xs text-cinema-text placeholder:text-cinema-muted/60 focus:border-cinema-accent focus:outline-none"
                />
              </label>

              <label className="flex flex-col gap-1">
                <span className="text-xs font-medium text-cinema-muted">Longitude *</span>
                <input
                  type="number"
                  step="any"
                  min={-180}
                  max={180}
                  value={locLon}
                  onChange={(e) => setLocLon(e.target.value)}
                  placeholder="139.7004"
                  data-testid="location-lon-input"
                  className="h-9 rounded-lg border border-cinema-border bg-cinema-bg px-3 font-mono text-xs text-cinema-text placeholder:text-cinema-muted/60 focus:border-cinema-accent focus:outline-none"
                />
              </label>
            </div>

            <div className="grid grid-cols-3 gap-2.5">
              <label className="col-span-2 flex flex-col gap-1">
                <span className="text-xs font-medium text-cinema-muted">Film Title</span>
                <input
                  type="text"
                  value={locFilmTitle}
                  onChange={(e) => setLocFilmTitle(e.target.value)}
                  placeholder="Lost in Translation"
                  data-testid="location-film-input"
                  className="h-9 rounded-lg border border-cinema-border bg-cinema-bg px-3 text-xs text-cinema-text placeholder:text-cinema-muted/60 focus:border-cinema-accent focus:outline-none"
                />
              </label>

              <label className="flex flex-col gap-1">
                <span className="text-xs font-medium text-cinema-muted">ISO Country</span>
                <input
                  type="text"
                  maxLength={2}
                  value={locCountryCode}
                  onChange={(e) => setLocCountryCode(e.target.value)}
                  placeholder="JP"
                  data-testid="location-country-input"
                  className="h-9 rounded-lg border border-cinema-border bg-cinema-bg px-3 font-mono text-xs uppercase text-cinema-text placeholder:text-cinema-muted/60 focus:border-cinema-accent focus:outline-none"
                />
              </label>
            </div>

            <label className="flex flex-col gap-1">
              <span className="text-xs font-medium text-cinema-muted">
                Thumbnail Path (optional)
              </span>
              <input
                type="text"
                value={locThumbnailUrl}
                onChange={(e) => setLocThumbnailUrl(e.target.value)}
                placeholder="/storage/cinema-assets/public/thumbs/site.jpg"
                data-testid="location-thumbnail-input"
                className="h-9 rounded-lg border border-cinema-border bg-cinema-bg px-3 font-mono text-xs text-cinema-text placeholder:text-cinema-muted/60 focus:border-cinema-accent focus:outline-none"
              />
            </label>

            <label className="flex flex-col gap-1">
              <span className="text-xs font-medium text-cinema-muted">Description</span>
              <textarea
                rows={2}
                value={locDescription}
                onChange={(e) => setLocDescription(e.target.value)}
                placeholder="Production notes or architectural context..."
                data-testid="location-description-input"
                className="rounded-lg border border-cinema-border bg-cinema-bg px-3 py-2 text-xs text-cinema-text placeholder:text-cinema-muted/60 focus:border-cinema-accent focus:outline-none"
              />
            </label>

            {locError ? (
              <p
                role="alert"
                data-testid="location-form-error"
                className="rounded-lg border border-red-500/40 bg-red-950/30 px-3 py-2 text-xs text-red-300"
              >
                {locError}
              </p>
            ) : null}

            {locSuccess ? (
              <div
                data-testid="location-form-success"
                className="flex items-center justify-between gap-2 rounded-lg border border-emerald-500/40 bg-emerald-950/30 px-3 py-2 text-xs text-emerald-300"
              >
                <span>Created {locSuccess.name}</span>
                <Link
                  href={`/locations/${locSuccess.slug}`}
                  className="font-semibold underline hover:text-emerald-200"
                >
                  Open Viewer →
                </Link>
              </div>
            ) : null}

            <button
              type="submit"
              disabled={locSubmitting}
              data-testid="location-submit-button"
              className="mt-auto h-9 rounded-lg bg-cinema-accent px-4 text-xs font-semibold text-cinema-bg transition-colors hover:bg-cinema-accent-hover disabled:cursor-not-allowed disabled:opacity-50"
            >
              {locSubmitting ? "Creating Location..." : "Create Location"}
            </button>
          </form>
        </section>

        {/* 2. Direct .glb Scene Upload Form */}
        <section
          aria-label="Upload GLB Scene"
          className="flex flex-col gap-4 rounded-xl border border-cinema-border bg-cinema-surface p-5 shadow-lg"
        >
          <div className="border-b border-cinema-border pb-3">
            <p className="font-mono text-[11px] uppercase tracking-wider text-cinema-accent">
              Workflow 02
            </p>
            <h2 className="mt-0.5 text-base font-semibold text-cinema-text">
              Upload .glb Scene
            </h2>
            <p className="mt-0.5 text-xs text-cinema-muted">
              Client-verified GLB v2 binary upload (max 100 MiB).
            </p>
          </div>

          <form
            onSubmit={handleUploadScene}
            data-testid="upload-scene-form"
            className="flex flex-1 flex-col gap-3"
            noValidate
          >
            <label className="flex flex-col gap-1">
              <span className="text-xs font-medium text-cinema-muted">Target Location *</span>
              <select
                value={sceneSlug}
                onChange={(e) => setSceneSlug(e.target.value)}
                disabled={locationsLoading}
                data-testid="scene-location-select"
                className="h-9 rounded-lg border border-cinema-border bg-cinema-bg px-3 text-xs text-cinema-text focus:border-cinema-accent focus:outline-none"
              >
                {locations.length === 0 ? (
                  <option value="">
                    {locationsLoading ? "Loading locations..." : "Create a location first"}
                  </option>
                ) : (
                  locations.map((loc) => (
                    <option key={loc.id} value={loc.slug}>
                      {loc.name} ({loc.slug})
                    </option>
                  ))
                )}
              </select>
            </label>

            <label className="flex flex-col gap-1">
              <span className="text-xs font-medium text-cinema-muted">Scene Title *</span>
              <input
                type="text"
                value={sceneTitle}
                onChange={(e) => setSceneTitle(e.target.value)}
                placeholder="Golden Hour Dolly Pass"
                data-testid="scene-title-input"
                className="h-9 rounded-lg border border-cinema-border bg-cinema-bg px-3 text-xs text-cinema-text placeholder:text-cinema-muted/60 focus:border-cinema-accent focus:outline-none"
              />
            </label>

            <label className="flex flex-col gap-1">
              <span className="text-xs font-medium text-cinema-muted">GLB v2 Asset *</span>
              <input
                ref={sceneFileInputRef}
                type="file"
                accept=".glb,model/gltf-binary"
                onChange={handleSceneFileChange}
                data-testid="scene-file-input"
                className="block w-full cursor-pointer rounded-lg border border-cinema-border bg-cinema-bg px-2.5 py-1.5 text-xs text-cinema-muted file:mr-3 file:rounded file:border-0 file:bg-cinema-elevated file:px-2.5 file:py-1 file:text-xs file:font-medium file:text-cinema-text"
              />
            </label>

            <label className="flex flex-col gap-1">
              <span className="text-xs font-medium text-cinema-muted">
                Scene Config JSON (optional)
              </span>
              <textarea
                rows={3}
                value={sceneConfigText}
                onChange={(e) => setSceneConfigText(e.target.value)}
                placeholder='{"exposure": 1.15, "ambient_intensity": 0.65}'
                data-testid="scene-config-input"
                className="rounded-lg border border-cinema-border bg-cinema-bg px-3 py-2 font-mono text-xs text-cinema-text placeholder:text-cinema-muted/60 focus:border-cinema-accent focus:outline-none"
              />
            </label>

            <div
              data-testid="scene-walkable-node-guide"
              className="rounded-lg border border-cinema-border/80 bg-cinema-bg/70 px-3 py-2 text-[11px] text-cinema-muted"
            >
              <p className="font-medium text-cinema-text">Walkable .glb Node Conventions</p>
              <ul className="mt-1 space-y-0.5">
                <li>
                  <code className="font-mono text-cinema-accent">SPAWN_POINT</code> — player start
                  position &amp; facing direction
                </li>
                <li>
                  <code className="font-mono text-cinema-accent">COLLIDER_*</code> — invisible
                  collision geometry
                </li>
                <li>
                  <code className="font-mono text-cinema-accent">INTERACT_*</code> — [E]
                  interaction &amp; fast-travel points
                </li>
              </ul>
            </div>

            <label className="flex items-center gap-2 text-xs text-cinema-text">
              <input
                type="checkbox"
                checked={sceneIsPublished}
                onChange={(e) => setSceneIsPublished(e.target.checked)}
                data-testid="scene-publish-checkbox"
                className="h-4 w-4 rounded border-cinema-border bg-cinema-bg accent-cinema-accent"
              />
              <span>Publish scene immediately to viewer</span>
            </label>

            {sceneError ? (
              <p
                role="alert"
                data-testid="scene-form-error"
                className="rounded-lg border border-red-500/40 bg-red-950/30 px-3 py-2 text-xs text-red-300"
              >
                {sceneError}
              </p>
            ) : null}

            {sceneSuccess ? (
              <div
                data-testid="scene-form-success"
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-emerald-500/50 bg-emerald-950/40 px-3 py-2.5 text-xs text-emerald-200"
              >
                <span>
                  Uploaded <strong>{sceneSuccess.scene.title}</strong>
                </span>
                <Link
                  href={`/locations/${sceneSuccess.slug}`}
                  data-testid="scene-success-viewer-link"
                  className="inline-flex items-center gap-1 rounded-md bg-emerald-500/20 px-2.5 py-1 font-semibold text-emerald-200 ring-1 ring-emerald-400/50 transition-colors hover:bg-emerald-500/30"
                >
                  Open 3D Viewer →
                </Link>
              </div>
            ) : null}

            <button
              type="submit"
              disabled={sceneSubmitting}
              data-testid="scene-submit-button"
              className="mt-auto h-9 rounded-lg bg-cinema-accent px-4 text-xs font-semibold text-cinema-bg transition-colors hover:bg-cinema-accent-hover disabled:cursor-not-allowed disabled:opacity-50"
            >
              {sceneSubmitting ? "Validating & Uploading..." : "Upload .glb Scene"}
            </button>
          </form>
        </section>

        {/* 3. AI Reconstruction Job Launcher */}
        <section
          aria-label="Launch Reconstruction Job"
          className="flex flex-col gap-4 rounded-xl border border-cinema-border bg-cinema-surface p-5 shadow-lg"
        >
          <div className="border-b border-cinema-border pb-3">
            <p className="font-mono text-[11px] uppercase tracking-wider text-cinema-accent">
              Workflow 03
            </p>
            <h2 className="mt-0.5 text-base font-semibold text-cinema-text">
              AI 3D Reconstruction
            </h2>
            <p className="mt-0.5 text-xs text-cinema-muted">
              Queue an async pipeline job from a text prompt or source capture.
            </p>
          </div>

          <form
            onSubmit={handleLaunchJob}
            data-testid="create-job-form"
            className="flex flex-1 flex-col gap-3"
            noValidate
          >
            <label className="flex flex-col gap-1">
              <span className="text-xs font-medium text-cinema-muted">Target Location *</span>
              <select
                value={jobLocationId}
                onChange={(e) => setJobLocationId(e.target.value)}
                disabled={locationsLoading}
                data-testid="job-location-select"
                className="h-9 rounded-lg border border-cinema-border bg-cinema-bg px-3 text-xs text-cinema-text focus:border-cinema-accent focus:outline-none"
              >
                {locations.length === 0 ? (
                  <option value="">
                    {locationsLoading ? "Loading locations..." : "Create a location first"}
                  </option>
                ) : (
                  locations.map((loc) => (
                    <option key={loc.id} value={loc.id}>
                      {loc.name} ({loc.slug})
                    </option>
                  ))
                )}
              </select>
            </label>

            <div className="flex flex-col gap-1">
              <span className="text-xs font-medium text-cinema-muted">Input Mode</span>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  aria-pressed={jobMode === "prompt"}
                  onClick={() => {
                    setJobMode("prompt");
                    setJobError(null);
                  }}
                  data-testid="job-mode-prompt"
                  className={`h-8 rounded-lg border text-xs font-medium transition-colors ${
                    jobMode === "prompt"
                      ? "border-cinema-accent bg-cinema-accent/15 text-cinema-accent"
                      : "border-cinema-border bg-cinema-bg text-cinema-muted hover:text-cinema-text"
                  }`}
                >
                  JSON Prompt
                </button>
                <button
                  type="button"
                  aria-pressed={jobMode === "source"}
                  onClick={() => {
                    setJobMode("source");
                    setJobError(null);
                  }}
                  data-testid="job-mode-source"
                  className={`h-8 rounded-lg border text-xs font-medium transition-colors ${
                    jobMode === "source"
                      ? "border-cinema-accent bg-cinema-accent/15 text-cinema-accent"
                      : "border-cinema-border bg-cinema-bg text-cinema-muted hover:text-cinema-text"
                  }`}
                >
                  Source Upload
                </button>
              </div>
            </div>

            {jobMode === "prompt" ? (
              <label className="flex flex-col gap-1">
                <span className="text-xs font-medium text-cinema-muted">
                  Reconstruction Prompt *
                </span>
                <textarea
                  rows={4}
                  value={jobPrompt}
                  onChange={(e) => setJobPrompt(e.target.value)}
                  placeholder="Rain-slicked neon alley with elevated crosswalk, cinema volumetric fog..."
                  data-testid="job-prompt-input"
                  className="rounded-lg border border-cinema-border bg-cinema-bg px-3 py-2 text-xs text-cinema-text placeholder:text-cinema-muted/60 focus:border-cinema-accent focus:outline-none"
                />
              </label>
            ) : (
              <label className="flex flex-col gap-1">
                <span className="text-xs font-medium text-cinema-muted">
                  Source Capture File *
                </span>
                <input
                  ref={jobFileInputRef}
                  type="file"
                  accept=".zip,.tar,.gz,.mp4,.mov,.jpg,.jpeg,.png,.glb,.bin,application/octet-stream"
                  onChange={handleJobFileChange}
                  data-testid="job-file-input"
                  className="block w-full cursor-pointer rounded-lg border border-cinema-border bg-cinema-bg px-2.5 py-1.5 text-xs text-cinema-muted file:mr-3 file:rounded file:border-0 file:bg-cinema-elevated file:px-2.5 file:py-1 file:text-xs file:font-medium file:text-cinema-text"
                />
                <span className="text-[11px] text-cinema-muted">
                  Supports capture archives, frames, or binary source payloads up to 100 MiB.
                </span>
              </label>
            )}

            {jobError ? (
              <p
                role="alert"
                data-testid="job-form-error"
                className="rounded-lg border border-red-500/40 bg-red-950/30 px-3 py-2 text-xs text-red-300"
              >
                {jobError}
              </p>
            ) : null}

            {jobSuccess ? (
              <div
                data-testid="job-form-success"
                className="rounded-lg border border-emerald-500/40 bg-emerald-950/30 px-3 py-2 text-xs text-emerald-300"
              >
                Queued job <span className="font-mono">{jobSuccess.id}</span> ({jobSuccess.status})
              </div>
            ) : null}

            <button
              type="submit"
              disabled={jobSubmitting}
              data-testid="job-submit-button"
              className="mt-auto h-9 rounded-lg bg-cinema-accent px-4 text-xs font-semibold text-cinema-bg transition-colors hover:bg-cinema-accent-hover disabled:cursor-not-allowed disabled:opacity-50"
            >
              {jobSubmitting ? "Submitting Job..." : "Launch Reconstruction Job"}
            </button>
          </form>
        </section>
      </div>

      <JobQueuePanel locations={locations} refreshKey={jobRefreshKey} />
    </div>
  );
}
