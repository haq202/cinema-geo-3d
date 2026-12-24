# TASK-037: Game-Like Player Controller, Pointer Lock & `three-mesh-bvh` Capsule Collision (`apps/web`)
- **Phase:** P7-CR
- **Security Gate:** NONE
- **Target Files:** apps/web/package.json, apps/web/package-lock.json, apps/web/src/engine/PlayerController.ts, apps/web/src/engine/SceneManager.ts, apps/web/src/engine/__tests__/playerController.test.ts

## Objective
Install `three-mesh-bvh` and implement a pure Three.js `PlayerController` with Pointer Lock, `WASD`/`Shift`/`Space`/`V` controls, Capsule Collider (`height = 1.75m`, `radius = 0.35m`) BVH physics, and First-Person <-> Third-Person Avatar mode as the default controller on `/locations/[slug]`.

## Acceptance Criteria
- [ ] Dependency installation: Add `three-mesh-bvh` to `apps/web/package.json` and update `apps/web/package-lock.json` (compatible with `three@0.170.0`).
- [ ] Pure Three.js `PlayerController` (`apps/web/src/engine/PlayerController.ts`, zero React imports):
  - Static `MeshBVH` collision builder: Merges world-transformed collider geometries from `SceneNodeParser.colliderMeshes` into a static `MeshBVH` (`boundsTree`), strictly disposing any previous `boundsTree` and merged `BufferGeometry` on scene switch or `dispose()`.
  - Pointer Lock mouse-look: Clicking the canvas requests Pointer Lock (`requestPointerLock()`); `mousemove` rotates camera yaw and clamped pitch smoothly while locked; `Esc` exits Pointer Lock cleanly and invokes `onPointerLockChange(locked)`.
  - Keyboard movement & Capsule physics: `WASD` moves relative to camera facing direction, `Shift` sprints, `Space` jumps when grounded; resolves collisions using a Capsule Collider (`height = 1.75m`, `radius = 0.35m`) with gravity, fixed/sub-stepped clamped delta integration, ground & slope sticking, and iterative BVH capsule-triangle push-out blocking wall penetration and floor fall-through.
  - First-Person <-> Third-Person toggle (`V` key): Pressing `V` switches between `"first-person"` and `"third-person"` modes (notifying `onCameraModeChange`); in Third-Person mode, renders an animated 3D Avatar (procedural articulated avatar with idle/walk animation or optional `.glb` via `THREE.AnimationMixer`) at the player capsule and positions the camera behind the avatar (pulling forward on wall occlusion); hides avatar in First-Person mode and disposes all avatar geometries/materials/mixers in `dispose()`.
  - Interaction & Teleport hooks: Tracks nearby/reticle-targeted `INTERACT_*` points within `2.5m` (emitting `onNearbyInteractChange` ONLY when the detected target ID changes — zero per-frame React churn) and exposes `spawnAt(position, yaw)`, `teleportTo(position, yaw?)`, and `exitPointerLock()`.
- [ ] `SceneManager` integration: Configures `PlayerController` as the default active controller on `/locations/[slug]`, spawns the player at parsed `SPAWN_POINT` upon `loadScene()`, builds BVH from parsed `colliderMeshes`, updates `PlayerController` inside `handleFrame` with clamped `deltaSec`, forwards `teleportTo`/`exitPointerLock`/`setCameraMode`/interaction callbacks, and disposes `PlayerController` inside `SceneManager.dispose()`.
- [ ] Unit tests (`apps/web/src/engine/__tests__/playerController.test.ts`): Test static `MeshBVH` creation & `dispose()`, Capsule Collider (`height = 1.75m`, `radius = 0.35m`) gravity floor landing, slope traversal, wall collision blocking (cannot walk through vertical wall), `WASD` camera-relative movement, `Shift` sprint speed boost, `Space` grounded-only jump, Pointer Lock state transitions, `V` First-Person <-> Third-Person toggle (avatar visibility & camera offset), `2.5m` `INTERACT_*` proximity/reticle detection, and `teleportTo()`.
- [ ] Deterministic Gate verification: `cd apps/web && npm run lint && npx tsc --noEmit && npm test && npm run build` exits `0`.
- [ ] GitHub Issue linkage: The PR description MUST include `Closes #43`.
