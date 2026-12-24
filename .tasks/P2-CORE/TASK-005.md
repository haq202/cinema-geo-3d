# TASK-005: Shared Domain Models, DTOs & Job Payloads (`crates/shared-models`)
- **Phase:** P2-CORE
- **Security Gate:** NONE
- **Target Files:** Cargo.toml, crates/shared-models/Cargo.toml, crates/shared-models/src/lib.rs, crates/shared-models/src/dto.rs, crates/shared-models/src/job.rs

## Objective
Create the foundational `crates/shared-models` workspace crate containing shared API DTOs, 3D scene/asset metadata types, and async reconstruction job payloads consumed by `spatial-core`, `asset-optimizer`, `api-server`, and `recon-worker`.

## Acceptance Criteria
- [ ] Root `Cargo.toml` registers `"crates/shared-models"` in `[workspace.members]`, adds `shared-models = { path = "crates/shared-models" }` and `chrono = { version = "0.4", features = ["serde"] }` to `[workspace.dependencies]`, and enables the `"chrono"` feature on workspace `sqlx`.
- [ ] `crates/shared-models/src/dto.rs` defines strongly typed `Serialize`/`Deserialize` models: `GeoPoint` (`lat`, `lon`), `BoundingBox` (`min: [f64; 3]`, `max: [f64; 3]`), `CameraKeyframe` (`position: [f64; 3]`, `quaternion: [f64; 4]`, `timestamp_sec: f64`, `fov: Option<f32>`), `SceneConfig`, `AssetMetadata` (`byte_size`, `triangle_count`, `mesh_count`, `node_count`, `bounding_box`, `glb_version`), `LocationDto`, `CreateLocationRequest`, `SceneDto`, `CreateSceneRequest`, `PaginatedResponse<T>`, and `HealthResponse`.
- [ ] `crates/shared-models/src/job.rs` defines `JobStatus` (`Queued`, `Processing`, `Completed`, `Failed` serialized as lowercase `snake_case`), `ReconJobPayload` (`job_id`, `location_id`, `scene_id`, `source_object_key`, `output_prefix`, `requested_at`), and `JobDto`.
- [ ] Security & Scalability constraint (`SPEC.md`): `crates/shared-models/src/lib.rs` exports strict input validators for URL-safe slugs (`^[a-z0-9]+(?:-[a-z0-9]+)*$`, bounded length) and relative public storage URL formatting (`/storage/<bucket>/public/...` with no hardcoded hostnames/ports or path traversal).
- [ ] Unit tests verify JSON round-trips for all DTOs/job payloads, `snake_case` status serialization, slug validation edge cases, and safe relative URL construction; `SQLX_OFFLINE=true cargo fmt --all -- --check && cargo clippy --workspace --all-targets -- -D warnings && cargo test --workspace` exits `0`.
