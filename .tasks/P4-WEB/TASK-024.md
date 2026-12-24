# TASK-024: Explore Locations & Dynamic Location 3D Viewer Pages (`apps/web`)
- **Phase:** P4-WEB
- **Security Gate:** NONE
- **Target Files:** apps/web/src/app/page.tsx, apps/web/src/app/locations/[slug]/page.tsx, apps/web/src/components/viewer/LocationViewerShell.tsx, apps/web/src/app/__tests__/exploreAndViewer.test.ts

## Objective
Implement the `/` Explore catalog page and `/locations/[slug]` 3D viewer page backed by the relative `/api/v1` client and composed with `CanvasContainer`, `TimelineHUD`, and `CompareOverlay`.

## Acceptance Criteria
- [ ] `apps/web/src/app/page.tsx` (`'use client'`) fetches locations via `listLocations` (relative `/api/v1/locations`), supports search query (`q`), optional WGS84 geospatial radius filtering (`lat`, `lon`, `radius_m` validated before request), pagination (`limit`/`offset`), sanitized `/storage/*` card thumbnails, empty/loading/error states, and links to `/locations/[slug]` and `/studio`.
- [ ] `apps/web/src/components/viewer/LocationViewerShell.tsx` (`'use client'`) coordinates fetching `getLocationBySlug(slug)` (with `AbortController` cleanup), renders published scene selector tabs, composes `CanvasContainer`, `TimelineHUD`, and `CompareOverlay`, displays scene technical metadata (`triangle_count`, formatted `asset_size_bytes`, `bounding_box`, `film_title`, `lat`/`lon`), handles `404` / empty-scene states cleanly, and resets `viewerStore` on slug change or unmount.
- [ ] `apps/web/src/app/locations/[slug]/page.tsx` validates the route `slug` parameter and renders `LocationViewerShell` without invoking Three.js or browser globals during SSR/static prerendering.
- [ ] Security & Scalability constraint (`SPEC.md`): All API and 3D asset requests use strictly relative `/api/v1/...` and `/storage/...` paths (no hardcoded hosts/ports), thumbnails and `.glb` URLs pass `sanitizeStorageAssetUrl`, and in-flight requests abort cleanly on navigation/unmount.
- [ ] `apps/web/src/app/__tests__/exploreAndViewer.test.ts` tests Explore query/geo-filter validation and pagination state, Viewer slug validation / `404` handling, and `LocationViewerShell` scene switching & store reset; `npm test`, `npm run lint`, `npx tsc --noEmit`, and `npm run build` all pass with exit code `0`.
