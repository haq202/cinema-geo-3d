# TASK-036: Compressed `.glb` Loader (`DRACOLoader`/`KTX2Loader`) & Scene Node Parser (`apps/web`)
- **Phase:** P7-CR
- **Security Gate:** NONE
- **Target Files:** apps/web/src/engine/SceneNodeParser.ts, apps/web/src/engine/AssetLoader.ts, apps/web/src/engine/SceneManager.ts, apps/web/src/engine/__tests__/sceneNodeParser.test.ts, apps/web/src/engine/__tests__/sceneManager.test.ts

## Objective
Harden `DRACOLoader` and `KTX2Loader` integration and VRAM disposal in `SceneManager`/`AssetLoader`, and implement a pure Three.js `SceneNodeParser` that extracts `SPAWN_POINT`, `COLLIDER_*`, and `INTERACT_*` nodes from loaded `.glb` scenes.

## Acceptance Criteria
- [ ] Compressed `.glb` loader wiring & VRAM hygiene: Ensure `apps/web/src/engine/SceneManager.ts` and `apps/web/src/engine/AssetLoader.ts` integrate `DRACOLoader` and `KTX2Loader` cleanly (supporting optional relative decoder path overrides, calling `detectKtx2Support(renderer)` on init, enforcing same-origin relative decoder paths, and calling `setDRACOLoader(null)`, `setKTX2Loader(null)`, `dracoLoader.dispose()`, and `ktx2Loader.dispose()` alongside full scene/renderer teardown in `dispose()`).
- [ ] Pure Three.js `SceneNodeParser` (`apps/web/src/engine/SceneNodeParser.ts`, zero React/DOM imports):
  - Calls `root.updateMatrixWorld(true)` before extracting transforms.
  - Parses `SPAWN_POINT`: extracts world position (`THREE.Vector3`), world quaternion (`THREE.Quaternion`), and spawn yaw angle (`number`); returns a deterministic safe fallback when `SPAWN_POINT` is missing.
  - Parses `COLLIDER_*` (nodes whose name starts with `COLLIDER_`): hides those nodes/meshes during rendering (`visible = false`) and collects their meshes into `colliderMeshes`; when no `COLLIDER_*` meshes are present in the `.glb`, falls back to collecting visible renderable meshes (`isMesh && visible`) so unannotated models remain collidable.
  - Parses `INTERACT_*` (nodes whose name starts with `INTERACT_`): extracts an ordered array of interaction points with `id`, `nodeName`, formatted human-readable `label`, world coordinates (`position: [number, number, number]` and `worldPosition: THREE.Vector3`), and `object` reference.
- [ ] `SceneManager` integration: Runs `parseSceneNodes(asset.scene)` during `loadScene()`, caches the result via `getParsedSceneNodes()`, invokes optional `onSceneNodesParsed(parsed)` callback, and clears references on scene switch and `dispose()`.
- [ ] Unit tests:
  - Create `apps/web/src/engine/__tests__/sceneNodeParser.test.ts` testing `SPAWN_POINT` world position/yaw (including nested parent transforms and missing fallback), `COLLIDER_*` visibility hiding + mesh collection, fallback to visible meshes when `COLLIDER_*` is absent, `INTERACT_*` world coordinates & label extraction, and `DRACOLoader`/`KTX2Loader` initialization + `dispose()` cleanup.
  - Update `apps/web/src/engine/__tests__/sceneManager.test.ts` verifying `loadScene()` parses scene nodes, invokes `onSceneNodesParsed`, and cleanly releases references on scene switch and `dispose()`.
- [ ] Deterministic Gate verification: `cd apps/web && npm run lint && npx tsc --noEmit && npm test && npm run build` exits `0`.
- [ ] GitHub Issue linkage: The PR description MUST include `Closes #42`.
