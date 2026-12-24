# TASK-014: Pipeline AI Scaffold, Container & Validated Schemas (`pipeline-ai`)
- **Phase:** P3-AI
- **Security Gate:** SECURITY_HITL_REQUIRED
- **Target Files:** pipeline-ai/requirements.txt, pipeline-ai/Dockerfile, pipeline-ai/app/__init__.py, pipeline-ai/app/schemas.py, pipeline-ai/tests/test_schemas.py

## Objective
Bootstrap the Python 3.11+ `pipeline-ai` service with pinned dependencies, a hardened non-root Dockerfile, and strict Pydantic v2 DTO/validation schemas aligned with `crates/shared-models` and `workers/recon-worker`.

## Acceptance Criteria
- [ ] `pipeline-ai/requirements.txt` pins Python 3.11-compatible versions for `fastapi`, `uvicorn[standard]`, `pydantic`, `trimesh`, `numpy`, `pygltflib`, and `httpx` (for FastAPI `TestClient` tests) so GitHub Actions `python-check` installs cleanly without compiling native C++ toolchains.
- [ ] Security constraint (`[SECURITY_HITL_REQUIRED]`): `pipeline-ai/Dockerfile` uses `python:3.11-slim`, creates and runs as a non-root user (`appuser`), sets `PYTHONDONTWRITEBYTECODE=1` and `PYTHONUNBUFFERED=1`, defines a `HEALTHCHECK` against `http://127.0.0.1:8000/health`, exposes port `8000`, contains zero hardcoded secrets, and starts `uvicorn app.main:app --host 0.0.0.0 --port 8000` without `--reload`.
- [ ] `pipeline-ai/app/schemas.py` defines Pydantic v2 models with `extra="forbid"` matching `crates/shared-models`: `ReconJobPayload` (`job_id`, `location_id`, `scene_id`, `source_object_key`, `output_prefix`, `requested_at`), `BoundingBox` (`min`, `max` finite 3-float tuples with `min <= max`), `AssetMetadata` (`byte_size`, `triangle_count`, `mesh_count`, `node_count`, `bounding_box`, `glb_version`), `PipelineEngine` (`procedural`, `colmap`, `gaussian_splatting`), `HealthResponse`, and `ReconstructResponse`.
- [ ] Security constraint (`SPEC.md`): `schemas.py` enforces strict anti-path-traversal and anti-SSRF validation on `source_object_key` (must start with `staging/`) and `output_prefix` (must start with `public/`), rejecting empty strings, `> 512` chars, leading `/`, `..` segments, backslashes `\`, control characters, whitespace, and URL schemes (`http://`, `https://`, `file://`, `ftp://`, `data:`).
- [ ] `pipeline-ai/tests/test_schemas.py` verifies `ReconJobPayload` JSON round-trip compatibility with Rust `shared-models`, `BoundingBox`/`AssetMetadata` finite bounds validation, and rejection of path traversal, SSRF URL payloads, wrong key prefixes, and unknown fields; `pytest` passes with exit code `0`.
