# TASK-044: Fix BVH Anti-Clipping (World Matrix, InstancedMesh, Sub-Stepping) & Smooth Multi-Floor Stair Climbing
- **Phase:** P7-CR
- **Security Gate:** NONE
- **Target Files:** apps/web/src/engine/SceneNodeParser.ts, apps/web/src/engine/PlayerController.ts, apps/web/src/engine/__tests__/sceneNodeParser.test.ts, apps/web/src/engine/__tests__/playerController.test.ts, apps/web/src/engine/__tests__/sceneManager.test.ts

## Objective
Fix wall/furniture/tree clipping bugs by merging both `COLLIDER_*` and all solid visible meshes (with updated world matrices and expanded `InstancedMesh` transforms) into a normalized non-indexed `MeshBVH`, and enforce `>= 4` collision substeps per frame with clean horizontal/vertical separation and `~0.35m` step-up for smooth multi-floor stair climbing (`0.0m -> 3.9m -> 7.8m -> 11.7m`).

## Acceptance Criteria
- [ ] **Full Solid-Mesh Collider Collection (`apps/web/src/engine/SceneNodeParser.ts`):**
  - Call `root.updateWorldMatrix(true, true)` before traversing nodes.
  - Hide `COLLIDER_*` nodes/subtrees (`node.visible = false`) and include them in `colliderMeshes` as before (`hasExplicitColliders = explicitColliders.length > 0`).
  - Merge BOTH `COLLIDER_*` meshes AND all visible solid `Mesh`/`InstancedMesh` nodes in the scene into `colliderMeshes` (deduplicated) so walls, structural columns, office partitions, desks/chairs, reception counters, and trees all participate in BVH collision.
  - Strictly exclude non-solid / special nodes & subtrees:
    - `NOCOL_*` (case-insensitive prefix, including open doorway void helpers or decorative non-colliding markers),
    - `INTERACT_*` nodes/subtrees,
    - `SPAWN_POINT` node/subtree,
    - Avatar nodes (`PlayerAvatar` / `ProceduralAvatar`),
    - Hidden non-collider helper meshes (`effectivelyVisible === false`).
- [ ] **World-Matrix & `InstancedMesh` BVH Builder (`apps/web/src/engine/PlayerController.ts`):**
  - In `buildStaticColliderBvh(meshes)`, call `mesh.updateWorldMatrix(true, false)` for every mesh before extracting triangles.
  - Support both standard `THREE.Mesh` and `THREE.InstancedMesh` (expanding every instance `0..count-1` by multiplying `mesh.matrixWorld * instanceMatrix`).
  - Apply `applyMatrix4` to every vertex into world space, respect negative-determinant winding flips, and output a single merged non-indexed `THREE.BufferGeometry` carrying ONLY the `position` attribute (`Float32Array`) before constructing `new MeshBVH(mergedGeometry)`.
  - Ensure `clearColliders()` and `dispose()` strictly dispose `boundsTree` and merged `BufferGeometry` with zero VRAM leaks.
- [ ] **Collision Sub-Stepping (`>= 4`/frame) & Smooth Multi-Floor Stair Climbing (`apps/web/src/engine/PlayerController.ts`):**
  - Enforce at least `MIN_COLLISION_SUBSTEPS = 4` substeps per frame (scaling up to `MAX_SUBSTEPS = 16` when moving fast or on larger frame deltas) for the Capsule Collider (`height = 1.75m`, `radius = 0.35m`).
  - Separate horizontal wall collision pushout from vertical ground/slope resolution and step-up (`MAX_STEP_UP_HEIGHT = 0.35` m, walkable slope up to `<= 38°` so `<= 32°` stair ramps climb effortlessly) so the player walks smoothly up and down stairs across all floors (`0.0m -> 3.9m -> 7.8m -> 11.7m`) without snagging, jittering, or falling through floor slabs.
  - Preserve existing **Out-of-Bounds Auto-Respawn** whenever `Y < -5` or the player exits the configured campus XZ boundary (resetting to `SPAWN_POINT` with zero velocity and emitting `onRespawn` / `player:respawn`).
- [ ] **Unit Tests (`sceneNodeParser.test.ts`, `playerController.test.ts`, `sceneManager.test.ts`):**
  - `sceneNodeParser.test.ts` & `sceneManager.test.ts`: verify `parseSceneNodes` merges both hidden `COLLIDER_*` meshes and visible solid meshes (including `InstancedMesh`), while excluding `NOCOL_*`, `INTERACT_*`, `SPAWN_POINT`, avatar, and hidden helpers.
  - `playerController.test.ts`:
    - Verify `buildStaticColliderBvh` respects nested parent world transforms (`updateWorldMatrix(true, false)`) and expands `InstancedMesh` obstacles so the player cannot clip through instanced columns/furniture/trees.
    - Verify **anti-clipping while sprinting (`Shift`)**: holding `W` + `Shift` for many consecutive frames into a thin wall (`0.2m` thick) and into a solid furniture mesh never tunnels past the collider boundary.
    - Verify **smooth multi-floor stair climbing**: walking continuously up a sloped ramp / stepped stair from `Y = 0.0m` reaches floor 2 elevation (`Y >= 3.85m`, `~3.9m`) smoothly without being blocked or falling through, and confirm Auto-Respawn at `Y < -5` still triggers cleanly.
- [ ] **Deterministic Gate verification:** `cd apps/web && npm run lint && npx tsc --noEmit && npm test && npm run build` exits `0`.
- [ ] **GitHub Issue linkage:** The PR description MUST include `Closes #59`.
