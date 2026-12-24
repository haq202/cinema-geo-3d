# TASK-016: FastAPI Reconstruction Endpoints & Non-Blocking Executor (`pipeline-ai`)
- **Phase:** P3-AI
- **Security Gate:** NONE
- **Target Files:** pipeline-ai/app/main.py, pipeline-ai/tests/test_api.py

## Objective
Implement the FastAPI application in `pipeline-ai/app/main.py` exposing `/health`, `/generate`, and `/reconstruct` endpoints compatible with `workers/recon-worker` and `crates/shared-models`, running CPU-bound mesh generation off the event loop.

## Acceptance Criteria
- [ ] `pipeline-ai/app/main.py` exposes `GET /health` returning `200 OK` `HealthResponse` JSON (`status: "ok"`, service name, available engines).
- [ ] `pipeline-ai/app/main.py` exposes `POST /generate` matching `workers/recon-worker/src/processor.rs`: accepts `ReconJobPayload` JSON and returns `200 OK` raw GLB v2 binary bytes (`Content-Type: model/gltf-binary`, `X-Content-Type-Options: nosniff`, `X-GLB-Triangle-Count`, `X-GLB-Byte-Size`, `X-Pipeline-Engine`).
- [ ] `pipeline-ai/app/main.py` exposes `POST /reconstruct` accepting `ReconJobPayload` (with optional `engine` query param defaulting to `procedural`) and returning `200 OK` `ReconstructResponse` JSON with `AssetMetadata` matching `crates/shared-models` (or raw `model/gltf-binary` if `Accept: model/gltf-binary` is requested), and returning `501` sanitized JSON when an unprovisioned `colmap`/`gaussian_splatting` hook is selected.
- [ ] Scalability & Security constraint (`SPEC.md`): Runs all CPU-bound `trimesh`/`pygltflib` generation inside a bounded `ThreadPoolExecutor` (`loop.run_in_executor`) guarded by an `asyncio.Semaphore` concurrency cap managed via FastAPI `lifespan` so the event loop is never blocked; enforces a strict request body size limit (`64 KiB`) returning `413`, zero wildcard CORS, and sanitized JSON error payloads `{ "error": { "code", "message" } }` without leaking tracebacks or internal paths.
- [ ] `pipeline-ai/tests/test_api.py` uses FastAPI `TestClient` to test `GET /health`, `POST /generate` (verifying `model/gltf-binary` + `b"glTF"` magic bytes + headers), `POST /reconstruct` (JSON `AssetMetadata` & `Accept: model/gltf-binary`), `422`/`413` rejection of path traversal/SSRF/oversized payloads, `501` for unprovisioned hooks, and non-blocking execution; `pytest` passes with exit code `0`.
