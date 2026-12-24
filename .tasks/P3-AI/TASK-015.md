# TASK-015: Procedural GLB v2 Generator & COLMAP/3DGS Hooks (`pipeline-ai`)
- **Phase:** P3-AI
- **Security Gate:** NONE
- **Target Files:** pipeline-ai/app/hooks.py, pipeline-ai/app/generator.py, pipeline-ai/tests/test_generator.py

## Objective
Implement a deterministic procedural `.glb` v2 generator using `trimesh`/`pygltflib` with strict byte/triangle/memory bounds and clean structural hooks for future COLMAP and 3D Gaussian Splatting backends.

## Acceptance Criteria
- [ ] `pipeline-ai/app/hooks.py` defines a typed `ReconstructionBackend` protocol/ABC with `ColmapBackend` and `GaussianSplattingBackend` structural hooks, validating safe relative workdir paths (rejecting path traversal / absolute escapes) and raising a structured `BackendUnavailableError` when external GPU/CLI binaries are not installed (never invoking `shell=True`).
- [ ] `pipeline-ai/app/generator.py` generates a deterministic procedural 3D cinema-location `.glb` binary seeded by `scene_id` (using `trimesh` and verified/inspected with `pygltflib`/binary parser) that strictly satisfies `crates/asset-optimizer`: 12-byte GLB header with `b"glTF"` magic bytes, version `2`, exact declared total byte length, 4-byte aligned JSON and BIN chunks only, embedded binary buffer with zero external URIs, non-zero `triangle_count`, and finite `POSITION` bounding box (`min`/`max`).
- [ ] Security & Scalability constraint (`SPEC.md`): `generator.py` enforces configurable hard upper bounds on mesh complexity (`MAX_TRIANGLES`, default `50_000`) and output binary size (`MAX_UPLOAD_BYTES`, default `104_857_600`, hard capped at `536_870_912`), rejecting oversized outputs before returning to prevent memory exhaustion.
- [ ] `pipeline-ai/tests/test_generator.py` verifies GLB v2 header magic bytes, version `2`, exact declared length, 4-byte chunk alignment, zero external URIs in glTF buffers/images, deterministic output for identical `scene_id`, accurate `AssetMetadata` (`triangle_count > 0`, finite `bounding_box`), size/triangle cap enforcement, and COLMAP/3DGS hook safety; `pytest` passes with exit code `0`.
