# TASK-020: Pure Three.js VRAM Cleanup, Renderer Setup & `.glb` Asset Loader (`engine/`)
- **Phase:** P4-WEB
- **Security Gate:** NONE
- **Target Files:** apps/web/src/lib/dispose.ts, apps/web/src/engine/RendererSetup.ts, apps/web/src/engine/AssetLoader.ts, apps/web/src/engine/__tests__/dispose.test.ts, apps/web/src/engine/__tests__/assetLoader.test.ts

## Objective
Build the foundational React-free Three.js rendering and `.glb` loading layer with exhaustive VRAM `dispose()`, WebGL context-loss handling, and safe GLTF/DRACO/KTX2 asset loading over relative `/storage/*` URLs.

## Acceptance Criteria
- [ ] `apps/web/src/lib/dispose.ts` exports exhaustive, idempotent VRAM cleanup utilities (`disposeTexture`, `disposeMaterial`, `disposeObject3D`, `disposeRenderTarget`, `disposeScene`) that traverse `Object3D` trees, dispose every `BufferGeometry`, single or multi-material array, and all material texture slots (`map`, `normalMap`, `roughnessMap`, `metalnessMap`, `emissiveMap`, `aoMap`, `alphaMap`, `bumpMap`, `displacementMap`, `envMap`, `lightMap`, etc.), and detach children.
- [ ] `apps/web/src/engine/RendererSetup.ts` encapsulates pure Three.js `WebGLRenderer` setup (zero React imports): capped pixel ratio (`<= 2`), `SRGBColorSpace`, `ACESFilmicToneMapping`, shadow maps, container resize handling, `webglcontextlost` (`preventDefault()`) / `webglcontextrestored` lifecycle hooks with listener cleanup, and complete `dispose()` releasing renderer resources and removing its canvas from the DOM.
- [ ] `apps/web/src/engine/AssetLoader.ts` wraps `GLTFLoader` with optional `DRACOLoader` and `KTX2Loader` configured strictly with relative decoder paths (zero hardcoded external CDN URLs), validates every requested asset URL via `sanitizeStorageAssetUrl` (relative `/storage/*` only), supports `AbortSignal`/cancellation and progress callbacks, disposes stale/aborted scenes immediately via `disposeObject3D`, computes scene `Box3` & mesh statistics, and calls `dracoLoader.dispose()` + `ktx2Loader.dispose()` on teardown.
- [ ] Scalability & Decoupling constraint (`SPEC.md`): Zero `react`, `react-dom`, `next`, or `zustand` imports anywhere in `apps/web/src/lib/dispose.ts`, `RendererSetup.ts`, or `AssetLoader.ts`.
- [ ] `apps/web/src/engine/__tests__/dispose.test.ts` and `assetLoader.test.ts` verify recursive geometry/material/texture/render-target disposal, idempotency, relative `/storage/*` URL enforcement (rejecting `http(s)://`, `data:`, `javascript:`, `..`), abort cleanup, and loader worker disposal; `npm test`, `npm run lint`, and `npx tsc --noEmit` pass with exit code `0`.
