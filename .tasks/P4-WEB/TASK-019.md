# TASK-019: Typed Relative API Client, Shared DTOs & Client `.glb` Validator (`apps/web`)
- **Phase:** P4-WEB
- **Security Gate:** NONE
- **Target Files:** apps/web/vitest.config.ts, apps/web/src/lib/types.ts, apps/web/src/lib/api.ts, apps/web/src/lib/__tests__/api.test.ts

## Objective
Implement the typed frontend API client in `apps/web/src/lib/api.ts` matching `crates/shared-models` and `apps/api-server` over strictly relative `/api/v1` and `/storage` paths, together with client-side `.glb` magic-byte/size preflight validation and Vitest configuration.

## Acceptance Criteria
- [ ] `apps/web/vitest.config.ts` configures Vitest with the `@` -> `./src` alias matching `tsconfig.json` so `npm test` runs cleanly across all `src/**/__tests__/*.test.{ts,tsx}` suites.
- [ ] `apps/web/src/lib/types.ts` defines strict TypeScript interfaces matching `crates/shared-models` (`dto.rs`, `job.rs`) and `apps/api-server`: `GeoPoint`, `BoundingBox`, `CameraKeyframe`, `SceneConfig`, `AssetMetadata`, `LocationDto`, `CreateLocationRequest`, `LocationWithScenesDto`, `SceneDto`, `CreateSceneRequest`, `JobStatus`, `JobDto`, `CreateJobJsonRequest`, `PaginatedResponse<T>`, `HealthResponse`, and `ApiErrorBody`.
- [ ] `apps/web/src/lib/api.ts` resolves base paths from `NEXT_PUBLIC_API_BASE_URL` (default `"/api/v1"`) and `NEXT_PUBLIC_STORAGE_BASE_URL` (default `"/storage"`), strictly enforcing same-origin relative paths (rejecting absolute `http(s)://`, protocol-relative `//`, or path-traversal slugs), and exposes typed methods for `checkHealth`, `listLocations`, `getLocationBySlug`, `createLocation`, `listLocationScenes`, `getSceneById`, `uploadScene` (multipart fields `file`, `title`, optional `scene_config`, `is_published`), `listJobs`, `getJobById`, and `createJob` (JSON `{ location_id, prompt? }` or multipart `location_id` + `file`) with `AbortSignal` support and typed `ApiError` parsing `{ error: { code, message } }`.
- [ ] Security constraint (`SPEC.md`): `apps/web/src/lib/api.ts` exports `validateGlbBuffer(buffer, maxBytes = 104_857_600)` verifying `.glb` header `glTF` magic bytes (`0x67 0x6C 0x54 0x46`), GLB version `2`, exact declared length, and `<= 100 MiB` cap, plus `sanitizeStorageAssetUrl(url)` allowing only relative `/storage/...` paths without `..`, backslashes, control chars, or external schemes.
- [ ] `apps/web/src/lib/__tests__/api.test.ts` tests every API method via mocked `fetch`, error payload parsing, invalid slug / external base-URL rejection, `.glb` magic-byte/version/size validation, and `/storage/` URL sanitization; `npm test`, `npm run lint`, and `npx tsc --noEmit` all pass with exit code `0`.
