# TASK-039: Standardize Pochacco 3D Avatar Pipeline & `PlayerController` Integration (`assets/avatar`, `apps/web`)
- **Phase:** P7-CR
- **Security Gate:** NONE
- **Target Files:** assets/avatar/generate_pochacco.mjs, apps/web/public/models/pochacco-avatar.glb, apps/web/src/engine/PlayerController.ts, apps/web/src/engine/__tests__/playerController.test.ts

## Objective
Formalize the procedural Pochacco 3D avatar generator (`assets/avatar/generate_pochacco.mjs` -> `apps/web/public/models/pochacco-avatar.glb`) and its runtime integration in `PlayerController.ts` under Spec-Driven SDLC with full deterministic verification and unit tests.

## Acceptance Criteria
- [ ] Procedural avatar generator (`assets/avatar/generate_pochacco.mjs`) & artifact (`apps/web/public/models/pochacco-avatar.glb`):
  - Deterministically generates `apps/web/public/models/pochacco-avatar.glb` via `node assets/avatar/generate_pochacco.mjs` with `+Y` Up, `-Z` Forward (face/nose pointing toward `-Z`), feet resting cleanly on `Y = 0`, total height `~1.35m` (`1 unit = 1m`), and packed `AnimationClip`s named `"Idle"`, `"Walk"`, and `"Run"`.
  - Validates the exported buffer as a valid glTF 2.0 binary (`glTF` magic bytes, version `2`, declared byte length match, size `< 2 MB`) and verifies round-trip parsing with `GLTFLoader`.
- [ ] Pure Three.js `PlayerController` integration (`apps/web/src/engine/PlayerController.ts`, zero React/Next.js/Zustand imports):
  - Defaults `avatarUrl` to `DEFAULT_AVATAR_URL = "/models/pochacco-avatar.glb"`, enforcing strict same-origin relative URL validation (`isSafeRelativeAvatarUrl`, rejecting absolute/scheme/traversal paths) and `validateGlbBuffer` magic-byte & max-size validation before `GLTFLoader.parseAsync()`.
  - Displays the Pochacco avatar in Third-Person (`V` key / `"third-person"`) and hides it cleanly in First-Person (`"first-person"`).
  - Performs speed-driven `AnimationAction.crossFadeTo` transitions across `Idle`, `Walk`, and `Run` (with time-scale synchronization and immediate sync on mode toggle), while retaining the procedural fallback avatar seamlessly if fetching or parsing the `.glb` fails.
  - Deterministically aborts any in-flight avatar fetch and disposes all avatar geometries, materials, textures, and `AnimationMixer` caches (`stopAllAction`, `uncacheRoot`, `disposeObject3D`) inside `dispose()` and on asset swap.
- [ ] Comprehensive unit tests (`apps/web/src/engine/__tests__/playerController.test.ts`):
  - Load the real `apps/web/public/models/pochacco-avatar.glb` bytes via stubbed `fetch` and assert `DEFAULT_AVATAR_URL` fetch, `PochaccoRoot` presence, `-Z` forward facing (`Nose`), `Y = 0` ground contact, `~1.35m` height, 1P/3P visibility toggling, `Idle -> Walk -> Run -> Idle` `crossFadeTo` transitions, and full geometry/material `dispose()` teardown.
  - Test procedural fallback retention and animation when `/models/pochacco-avatar.glb` returns `404` or invalid bytes, plus safe URL rejection and zero React/Next.js/Zustand imports in `PlayerController.ts`.
- [ ] Deterministic Gate verification:
  - `node assets/avatar/generate_pochacco.mjs` exits `0` and produces a valid `< 2 MB` `.glb`.
  - `cd apps/web && npm run lint && npx tsc --noEmit && npm test && npm run build` exits `0`.
- [ ] GitHub Issue linkage: The PR description MUST include `Closes #50`.
