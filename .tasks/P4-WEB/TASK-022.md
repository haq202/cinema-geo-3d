# TASK-022: Three.js SceneManager Orchestrator & Zustand UI-Only Store (`apps/web`)
- **Phase:** P4-WEB
- **Security Gate:** NONE
- **Target Files:** apps/web/src/engine/SceneManager.ts, apps/web/src/store/viewerStore.ts, apps/web/src/engine/__tests__/sceneManager.test.ts, apps/web/src/store/__tests__/viewerStore.test.ts

## Objective
Implement the pure Three.js `SceneManager` facade orchestrating the render loop, scene switching, and VRAM lifecycle, alongside the decoupled Zustand `viewerStore` holding strictly serializable UI state.

## Acceptance Criteria
- [ ] `apps/web/src/engine/SceneManager.ts` composes `RendererSetup`, `AssetLoader`, `AnimationRig`, `LightingEnvironment`, `PostProcessing`, `RaycastPicker`, and `OrbitControls` with zero React/Zustand imports; manages a single `requestAnimationFrame` loop with clamped delta-time (`<= 0.1s`), auto-pauses when `document.hidden`, frames the camera to the loaded scene `Box3`, and invokes imperative callbacks for discrete state transitions (`onLoadState`, `onProgress`, `onHit`) plus throttled timeline progress updates (`<= 15 Hz` during playback) so UI subscribers never re-render at 60fps.
- [ ] Scalability & VRAM constraint (`SPEC.md`): `SceneManager.loadScene(scene)` cancels any in-flight `.glb` load and disposes the previous scene's geometries/materials/textures via `disposeObject3D` before mounting the new scene; `SceneManager.dispose()` cancels `requestAnimationFrame`, removes window/document/pointer listeners, and disposes controls, post-processing, lighting, asset loader, scene graph, and WebGL renderer in deterministic order.
- [ ] `apps/web/src/store/viewerStore.ts` creates a Zustand store holding UI state ONLY (zero `three` imports, zero Three.js object references): `activeSceneId`, `isPlaying`, `timelineProgress` (clamped `0..1`), `durationSec`, `exposure` (clamped `0.1..3.0`), `ambientIntensity` (clamped `0..3.0`), `bloomEnabled`, `compareMode` (`"off" | "split" | "overlay"`), `compareSplit` (clamped `0..100`), `selectedHit` (`{ meshName, point: [number, number, number], distance } | null`), `loadState` (`"idle" | "loading" | "ready" | "error"`), `loadProgress` (`0..100`), `errorMessage`, and clean reset/setter actions.
- [ ] `apps/web/src/engine/__tests__/sceneManager.test.ts` verifies RAF start/cancel, scene-swap prior VRAM disposal, deterministic full `dispose()` teardown with injected mock subsystems, and static verification that `src/engine/` contains zero `react`/`zustand` imports.
- [ ] `apps/web/src/store/__tests__/viewerStore.test.ts` verifies initial defaults, bounds clamping, scene reset, and JSON round-trip serializability of store state; `npm test`, `npm run lint`, and `npx tsc --noEmit` pass with exit code `0`.
