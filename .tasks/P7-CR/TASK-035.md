# TASK-035: Full-Window Viewer (`100vw x 100vh`) & Legacy HUD Removal (`apps/web`)
- **Phase:** P7-CR
- **Security Gate:** NONE
- **Target Files:** apps/web/src/components/viewer/LocationViewerShell.tsx, apps/web/src/components/viewer/GameHUD.tsx, apps/web/src/components/viewer/CanvasContainer.tsx, apps/web/src/app/__tests__/exploreAndViewer.test.ts

## Objective
Convert `/locations/[slug]` into an immersive full-window (`100vw x 100vh`) 3D viewport, remove legacy `Exposure`, `Ambient Intensity`, `Bloom`, `Play/Pause` timeline, and `CompareOverlay` controls from the Viewer page, and replace them with a minimal game-like HUD.

## Acceptance Criteria
- [ ] Full-window viewport: On `/locations/[slug]`, `apps/web/src/components/viewer/LocationViewerShell.tsx` renders the active 3D viewport in an edge-to-edge full-window container (`fixed inset-0 z-50 h-screen w-screen overflow-hidden`) covering `100vw x 100vh` with zero unused outer padding, framing chrome, or metadata bars squeezing the canvas (preserving accessible loading, 404, error, empty-scenes, and invalid-asset fallback states with navigation back to `/`).
- [ ] Legacy HUD removal: Completely remove `TimelineHUD` (`Exposure`, `Ambient Intensity`, `Bloom`, `Play/Pause` timeline controls) and `CompareOverlay` (`Off / Split / Overlay`) from `LocationViewerShell.tsx`, and streamline `apps/web/src/components/viewer/CanvasContainer.tsx` by removing legacy lighting/timeline HUD sync bindings while preserving `ResizeObserver`, WebGL context-loss recovery, and deterministic `SceneManager.dispose()` on unmount.
- [ ] Minimal game-like HUD: Create `apps/web/src/components/viewer/GameHUD.tsx` (client component with zero Three.js imports) rendering overlaid on the full-window canvas:
  - A lightweight center reticle (`pointer-events-none`),
  - The current location name (and compact scene-selector pills only when multiple published scenes exist),
  - A concise controls hint (`WASD`, `Shift`, `Space`, `V`, `E`, `Esc`),
  - A Back to `/` link/button.
- [ ] Security & Scalability constraints: Preserve `sanitizeStorageAssetUrl` relative `/storage/*` validation, canonical `isValidLocationSlug` from `@/lib/slug`, zero Three.js imports in React components, and zero per-frame React state updates.
- [ ] Unit tests: Update `apps/web/src/app/__tests__/exploreAndViewer.test.ts` to verify full-window viewport classes (`fixed inset-0` / `h-screen w-screen`), presence of the center reticle, location name, quick controls hint (`WASD`, `Shift`, `Space`, `V`, `E`, `Esc`), and Back to `/` link, and explicitly assert complete absence of `Exposure`, `Ambient Intensity`, `Bloom`, `Play`/`Pause` timeline controls, and `CompareOverlay` (`Off`/`Split`/`Overlay`) controls on `/locations/[slug]`.
- [ ] Deterministic Gate verification: `cd apps/web && npm run lint && npx tsc --noEmit && npm test && npm run build` exits `0`.
- [ ] GitHub Issue linkage: The PR description MUST include `Closes #41`.
