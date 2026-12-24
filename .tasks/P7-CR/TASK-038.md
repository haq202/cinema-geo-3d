# TASK-038: Environment Interaction (`[E]` Prompt & Fast-Travel Panel) & Studio Direct `.glb` Upload UI (`apps/web`)
- **Phase:** P7-CR
- **Security Gate:** NONE
- **Target Files:** apps/web/src/store/viewerStore.ts, apps/web/src/components/viewer/GameHUD.tsx, apps/web/src/components/viewer/CanvasContainer.tsx, apps/web/src/app/studio/page.tsx, apps/web/src/components/viewer/__tests__/interactionAndStudio.test.ts

## Objective
Wire `[E]` proximity/reticle interaction prompts and a fast-travel action panel for `INTERACT_*` nodes into the full-window viewer HUD, and harden `/studio` direct `.glb` upload validation and viewer navigation while strictly reusing `POST /api/v1/locations/{slug}/scenes` (`100m` cap).

## Acceptance Criteria
- [ ] Pure UI store (`apps/web/src/store/viewerStore.ts`, zero Three.js imports): Add JSON-serializable player/interaction state (`isPointerLocked`, `cameraMode`, `interactPoints`, `nearbyInteractId`, `activeInteractId`, `teleportRequest`) and actions (`setPointerLocked`, `setCameraMode`, `setInteractPoints`, `setNearbyInteractId`, `openInteractPanel`, `closeInteractPanel`, `requestTeleport`), resetting cleanly on `resetForScene()` and `reset()`.
- [ ] Imperative bridge (`apps/web/src/components/viewer/CanvasContainer.tsx`): Connect `SceneManager` callbacks (`onSceneNodesParsed`, `onPointerLockChange`, `onCameraModeChange`, `onNearbyInteractChange`) to `useViewerStore.getState()` (change-only updates, zero per-frame React re-renders); subscribe to `useViewerStore` to invoke `manager.exitPointerLock()` when the interaction panel opens and `manager.teleportTo(...)` when `teleportRequest` updates.
- [ ] Game HUD `[E]` prompt & Fast-Travel panel (`apps/web/src/components/viewer/GameHUD.tsx`):
  - When `nearbyInteractId` is active (player within `2.5m` of an `INTERACT_*` node or reticle aimed at it) and the panel is closed, display a prominent game-style prompt (*"Nhấn [E] để tương tác..."* showing the point's label).
  - Pressing `E` opens the interaction info/action panel (displaying the active point's name and world coordinates, plus fast-travel teleport buttons for every `INTERACT_*` point in the loaded scene); clicking a teleport button dispatches `requestTeleport(...)` and closes the panel; pressing `Esc` or clicking Close dismisses the panel cleanly.
  - Display subtle live Pointer Lock hint (e.g. click canvas to look around / `Esc` to unlock) and current `1P` / `3P` camera mode badge (`[V]`).
- [ ] Studio direct `.glb` upload polish (`apps/web/src/app/studio/page.tsx`): Verify and harden the direct `.glb` upload workflow calling the existing `POST /api/v1/locations/{slug}/scenes` endpoint (preserving the `100m` / `100 MiB` cap with zero duplicate endpoints): enforce client-side `.glb` filename extension check alongside GLB v2 magic-byte validation (`validateGlbBuffer`), surface clear helper guidance for walkable node naming (`SPAWN_POINT`, `COLLIDER_*`, `INTERACT_*`), and show a prominent direct link to `/locations/<slug>` immediately after upload succeeds.
- [ ] Unit tests (`apps/web/src/components/viewer/__tests__/interactionAndStudio.test.ts`):
  - Test `[E]` HUD prompt appearance when `nearbyInteractId` is set, pressing `E` to open the info/action panel and triggering `exitPointerLock`, clicking another `INTERACT_*` fast-travel button to invoke `SceneManager.teleportTo(...)`, and closing the panel.
  - Test `/studio` direct `.glb` upload rejecting non-`.glb` file extensions and invalid magic bytes client-side, calling `POST /api/v1/locations/{slug}/scenes` with valid `.glb` data, and rendering the direct `/locations/<slug>` viewer link.
- [ ] Deterministic Gate verification: `cd apps/web && npm run lint && npx tsc --noEmit && npm test && npm run build` exits `0`.
- [ ] GitHub Issue linkage: The PR description MUST include `Closes #44`.
