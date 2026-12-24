# TASK-007: glTF/GLB Binary Header Validator & Metadata Extractor (`crates/asset-optimizer`)
- **Phase:** P2-CORE
- **Security Gate:** NONE
- **Target Files:** Cargo.toml, crates/asset-optimizer/Cargo.toml, crates/asset-optimizer/src/lib.rs, crates/asset-optimizer/src/glb.rs, crates/asset-optimizer/src/metadata.rs

## Objective
Implement `crates/asset-optimizer` to strictly validate uploaded `.glb` binary containers (magic bytes, header/chunk bounds, size limits) and extract mesh polycount and 3D bounding box metadata.

## Acceptance Criteria
- [ ] Root `Cargo.toml` registers `"crates/asset-optimizer"` in `[workspace.members]` and adds `asset-optimizer = { path = "crates/asset-optimizer" }` to `[workspace.dependencies]`.
- [ ] Security constraint (`SPEC.md`): `crates/asset-optimizer/src/glb.rs` enforces caller-provided `max_bytes` before parsing, validates the 12-byte GLB v2 header (`b"glTF"` magic bytes, `version == 2`, exact total length), validates JSON (`0x4E4F534A`) and optional BIN (`0x004E4942`) chunk bounds using checked arithmetic (no overflow/panics), caps JSON chunk size against JSON-bomb DoS, and rejects external/path-traversal `uri` references in buffers/images.
- [ ] `crates/asset-optimizer/src/metadata.rs` extracts `shared_models::AssetMetadata` (`byte_size`, `glb_version`, `mesh_count`, `node_count`, `triangle_count` handling TRIANGLES/TRIANGLE_STRIP/TRIANGLE_FAN primitives via checked arithmetic, and aggregated `BoundingBox` from `POSITION` accessors via `spatial_core::bbox`).
- [ ] `crates/asset-optimizer/src/lib.rs` exports `validate_and_inspect_glb(bytes: &[u8], max_bytes: usize) -> Result<AssetMetadata, AssetError>` with zero `unsafe` code.
- [ ] Unit tests construct valid and malformed synthetic `.glb` fixtures covering valid triangle meshes, wrong magic bytes, unsupported GLB v1, truncated/overflowing chunk lengths, oversized payloads, and external URI rejection; `cargo fmt --all -- --check && cargo clippy --workspace --all-targets -- -D warnings && cargo test --workspace` exits `0`.
