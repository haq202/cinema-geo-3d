# TASK-043: Fix Whiteout Lighting/Bloom, Add Daytime Sky & Aerial Overview Mode (Key `O`)
- **Phase:** P7-CR
- **Security Gate:** NONE
- **Target Files:** apps/web/src/engine/LightingEnvironment.ts, apps/web/src/engine/PostProcessing.ts, apps/web/src/engine/SceneManager.ts, apps/web/src/components/viewer/GameHUD.tsx, apps/web/src/components/viewer/__tests__/lightingRespawnElevator.test.ts

## Objective
Eliminate overexposed whiteout glare and black sky rendering by removing `UnrealBloomPass` (bypassing `EffectComposer` double-gamma by default) and calibrating soft daytime sky, `FogExp2`, exposure (`0.82`), and shadows; add an Aerial Overview (`OrbitControls`) camera mode toggled via key `O` and a compact top-right HUD button that preserves Pochacco's exact walk pose on return.

## Acceptance Criteria
- [ ] **Remove `UnrealBloomPass` & Bypass Double-Gamma (`apps/web/src/engine/PostProcessing.ts`):**
  - Completely remove `UnrealBloomPass` (no `UnrealBloomPass` import, instantiation, or pass registration).
  - Default `PostProcessing` to direct renderer output (`enabled = false`, calling `this.renderer.render(this.scene, this.camera)` directly without `EffectComposer` double-gamma/whiteout); when explicitly enabled, composer runs `RenderPass -> SMAAPass -> OutputPass` only.
  - Keep `setBloomEnabled()` / `isBloomEnabled` (`false`) / `setEnabled()` / `setSize()` / `render()` / `dispose()` method signatures intact so existing callers and `SceneManager` disposal order remain stable. (Update the `PostProcessing` test block in `apps/web/src/engine/__tests__/engineModules.test.ts` to match the bloom-free pipeline.)
- [ ] **Anti-Glare Daytime Lighting, Sky & `FogExp2` (`apps/web/src/engine/LightingEnvironment.ts`):**
  - Enforce `THREE.ACESFilmicToneMapping` with `DEFAULT_EXPOSURE = 0.82` (`renderer.toneMappingExposure = 0.82`).
  - Replace black/dark background with a soft daytime sky: set `scene.background` to `#9ec5e6` (and optionally a lightweight back-side sky gradient dome mesh cleanly disposed on `dispose()`) paired with `THREE.FogExp2` matching the horizon sky color (light density e.g. `0.0022–0.0032`, strictly forbidding white `#ffffff` fog).
  - Calibrate lights: `HemisphereLight` intensity `<= 0.65` (e.g. `0.55`, sky `#cfe4f7` / warm earth ground `#6b5d4d`), `DirectionalLight` sun intensity `<= 1.6` (e.g. `1.45`, warm daylight `#fff7e8`) casting soft shadows via `THREE.PCFSoftShadowMap`, `2048x2048` shadow map, calibrated `shadow.bias` / `shadow.normalBias`, and campus-scaled shadow frustum updated in `fitToSceneBox()`. Keep ambient fill low (`<= 0.2`) and `RoomEnvironment` IBL intensity moderated so white/off-white facades never wash out.
  - Guarantee deterministic VRAM cleanup in `dispose()` (sky dome geometry/material, fog, background, PMREM targets, lights).
- [ ] **Aerial Overview / Orbit Camera Mode (`apps/web/src/engine/SceneManager.ts`, zero React imports):**
  - Support runtime switching between `viewMode: "walk"` (default, `PlayerController` 1P/3P via `V`) and `viewMode: "overview"` (Aerial Orbit via `OrbitControls`), exposing `getViewMode()`, `setViewMode(mode)`, and `toggleOverviewMode()`, plus `onViewModeChange?: (mode) => void` callback.
  - Bind keyboard shortcut `O` (ignoring editable inputs and Ctrl/Meta/Alt modifiers) and listen for `window` `CustomEvent("viewer:toggle-overview")` (emitting `CustomEvent("viewer:view-mode-change", { detail: { mode } })` on change; remove all listeners on `dispose()`).
  - Entering `overview`: call `playerController.exitPointerLock()`, suspend player walk/mouse-look updates (`playerController.clearInputState()`), save the current walk state (player feet position, yaw, pitch, and 1P/3P mode — do NOT reset to `SPAWN_POINT`), enable `OrbitControls` (left-drag rotate, scroll zoom, right-drag pan) positioned at a high aerial angle framing the entire loaded campus `Box3` (F-Ville 3 roof terraces + Courtyard L), and clamp camera/polar angle every frame so camera never dips below `Y < 1` (`camera.position.y >= 1`).
  - Returning to `walk` (pressing `O` again or clicking HUD button): disable `OrbitControls`, restore the saved player position, yaw, pitch, and 1P/3P camera mode cleanly without resetting to `SPAWN_POINT`.
- [ ] **Compact HUD Toggle & Control Hint (`apps/web/src/components/viewer/GameHUD.tsx`, zero Three.js imports):**
  - Listen to `viewer:view-mode-change` on `window` and render a compact Overview toggle button (`Overview [O]` / `Walk [O]`) in the top-right HUD status bar dispatching `viewer:toggle-overview` on click.
  - Include `{ key: "O", label: "Overview" }` in `CONTROL_HINTS`; hide the center walk reticle and `[E]` proximity prompt while in `overview` mode.
- [ ] **Unit Tests (`apps/web/src/components/viewer/__tests__/lightingRespawnElevator.test.ts` + sync `engineModules.test.ts`):**
  - Verify `UnrealBloomPass` is completely removed from `PostProcessing.ts`, `PostProcessing` renders directly via `renderer.render` by default (`isBloomEnabled === false`), and `dispose()` cleans up all passes/targets.
  - Verify `LightingEnvironment` sets `ACESFilmicToneMapping`, `toneMappingExposure === 0.82`, `hemisphereLight.intensity <= 0.65`, `keyLight.intensity <= 1.6`, `PCFSoftShadowMap` `2048x2048`, daytime sky `#9ec5e6` (non-black), `THREE.FogExp2` (non-white), and cleans up sky/fog/lights on `dispose()`.
  - Verify `SceneManager` key `O` and `toggleOverviewMode()`: entering Overview exits Pointer Lock, enables `OrbitControls` above `Y >= 1`, suspends walk movement; toggling `O` back restores Walk Mode at the exact prior player position/yaw/pitch without resetting to `SPAWN_POINT`.
  - Verify `GameHUD` renders the compact top-right Overview button, updates label/hides reticle on `viewer:view-mode-change`, and dispatches `viewer:toggle-overview` on click.
- [ ] **Deterministic Gate verification:** `cd apps/web && npm run lint && npx tsc --noEmit && npm test && npm run build` exits `0`.
- [ ] **GitHub Issue linkage:** The PR description MUST include `Closes #58`.
