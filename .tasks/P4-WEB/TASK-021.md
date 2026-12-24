# TASK-021: Pure Three.js Animation Rig, Lighting, Post-Processing & Raycast Picker (`engine/`)
- **Phase:** P4-WEB
- **Security Gate:** NONE
- **Target Files:** apps/web/src/engine/AnimationRig.ts, apps/web/src/engine/LightingEnvironment.ts, apps/web/src/engine/PostProcessing.ts, apps/web/src/engine/RaycastPicker.ts, apps/web/src/engine/__tests__/engineModules.test.ts

## Objective
Implement the remaining pure Three.js engine subsystems—camera spline animation (`CatmullRomCurve3` + Quaternion `slerp`), PMREM lighting environment, Bloom/SMAA post-processing, and raycast mesh picking—with zero React coupling and strict VRAM cleanup.

## Acceptance Criteria
- [ ] `apps/web/src/engine/AnimationRig.ts` consumes `CameraKeyframe[]` (sorted by `timestamp_sec`), constructs a `THREE.CatmullRomCurve3` for camera positions, interpolates camera rotation via normalized `THREE.Quaternion.slerpQuaternions` and optional `fov`, exposes `play()`, `pause()`, `seek(normalizedT)`, `update(deltaSec, camera)`, `getDurationSec()`, and `getProgress()`, handles 0- or 1-keyframe configs gracefully, and uses pre-allocated scratch `Vector3`/`Quaternion` instances to avoid per-frame GC allocations.
- [ ] `apps/web/src/engine/LightingEnvironment.ts` sets up `PMREMGenerator` + `RoomEnvironment`, key directional light, and ambient/hemisphere fill lighting, supports dynamic `setAmbientIntensity(v)` and `setExposure(v, renderer)` matching `SceneConfig`, and strictly disposes the PMREM generator, generated `WebGLRenderTarget`/environment texture, and scene lights in `dispose()`.
- [ ] `apps/web/src/engine/PostProcessing.ts` configures `EffectComposer` with `RenderPass`, `UnrealBloomPass`, `SMAAPass`, and `OutputPass`, exposes `setEnabled(bool)`, `setSize(width, height, dpr)`, `render()`, and strictly disposes all composer render targets and passes in `dispose()`.
- [ ] `apps/web/src/engine/RaycastPicker.ts` converts pointer client coordinates into NDC using pre-allocated `THREE.Vector2` and `THREE.Raycaster`, intersects loaded scene meshes, emits plain `{ meshName, point: [number, number, number], distance }` hit payloads via callback (no React coupling), and cleans up listeners/references on `dispose()`.
- [ ] `apps/web/src/engine/__tests__/engineModules.test.ts` unit-tests `AnimationRig` (CatmullRom spline interpolation, unit-length Quaternion slerp, FOV interpolation, clamped seek, 0/1-keyframe fallback) and `RaycastPicker` (NDC math, mesh hit/miss, disposal) and verifies zero React/Next/Zustand imports in all 4 engine modules; `npm test`, `npm run lint`, and `npx tsc --noEmit` pass with exit code `0`.
