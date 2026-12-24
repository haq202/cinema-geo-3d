# TASK-023: 3D Viewer Client Components (`CanvasContainer`, `TimelineHUD`, `CompareOverlay`)
- **Phase:** P4-WEB
- **Security Gate:** NONE
- **Target Files:** apps/web/src/components/viewer/CanvasContainer.tsx, apps/web/src/components/viewer/TimelineHUD.tsx, apps/web/src/components/viewer/CompareOverlay.tsx, apps/web/src/components/viewer/__tests__/viewerComponents.test.ts

## Objective
Build the client-side React 3D viewport wrapper and cinema HUD overlays (`CanvasContainer`, `TimelineHUD`, `CompareOverlay`) wired cleanly to `SceneManager` and `viewerStore` without triggering per-frame React re-renders.

## Acceptance Criteria
- [ ] `apps/web/src/components/viewer/CanvasContainer.tsx` (`'use client'`) mounts `SceneManager` once into a `useRef<HTMLDivElement>` inside `useEffect`, attaches a `ResizeObserver` for responsive resizing, subscribes imperatively to `viewerStore` (`useViewerStore.subscribe(...)`) to push playback, seek, lighting, exposure, and bloom commands without React re-renders in the RAF loop, displays accessible loading progress / WebGL error fallback states, and unconditionally calls `sceneManager.dispose()` on unmount.
- [ ] `apps/web/src/components/viewer/TimelineHUD.tsx` (`'use client'`) provides cinema playback controls (play/pause, timeline scrubber, keyframe jump buttons derived from `scene.scene_config?.keyframes`, camera reset), lighting sliders (`exposure`, `ambientIntensity`, `bloomEnabled`), and a compact raycast hit inspector displaying `selectedHit` (`meshName`, world `[x, y, z]`, `distance`).
- [ ] `apps/web/src/components/viewer/CompareOverlay.tsx` (`'use client'`) provides `off`, `split` (draggable/keyboard-accessible vertical clip-path divider), and `overlay` (adjustable opacity blend) modes comparing the location's cinema reference still (`thumbnail_url` validated via `sanitizeStorageAssetUrl`) and film title against the live 3D viewport, gracefully hiding or displaying a safe placeholder if no valid `/storage/*` thumbnail exists.
- [ ] Security & Scalability constraint (`SPEC.md`): Never renders unsanitized external image URLs (`sanitizeStorageAssetUrl` enforced), never calls `setState` inside `requestAnimationFrame`, and stores zero Three.js objects in React state or Zustand.
- [ ] `apps/web/src/components/viewer/__tests__/viewerComponents.test.ts` tests `CanvasContainer` mount/unmount guaranteed `dispose()` cleanup (via jsdom + mocked `SceneManager`), imperative store subscription syncing, `TimelineHUD` keyframe/scrubber clamping, and `CompareOverlay` URL sanitization & split/opacity math; `npm test`, `npm run lint`, and `npx tsc --noEmit` pass with exit code `0`.
