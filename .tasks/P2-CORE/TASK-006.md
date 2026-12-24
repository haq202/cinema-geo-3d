# TASK-006: Spatial BBox Math, Camera Spline & Geo Utilities (`crates/spatial-core`)
- **Phase:** P2-CORE
- **Security Gate:** NONE
- **Target Files:** Cargo.toml, crates/spatial-core/Cargo.toml, crates/spatial-core/src/lib.rs, crates/spatial-core/src/bbox.rs, crates/spatial-core/src/spline.rs

## Objective
Implement pure-Rust 3D bounding-box operations, camera spline validation/interpolation, and WGS84 geographic utilities in `crates/spatial-core` building on `shared-models`.

## Acceptance Criteria
- [ ] Root `Cargo.toml` registers `"crates/spatial-core"` in `[workspace.members]` and adds `spatial-core = { path = "crates/spatial-core" }` to `[workspace.dependencies]`.
- [ ] `crates/spatial-core/src/bbox.rs` provides validated operations on `shared_models::BoundingBox`: construction from 3D points, finite & non-inverted (`min <= max`) validation, union/merge, `center()`, `extents()`, `diagonal()`, and `volume()`.
- [ ] `crates/spatial-core/src/spline.rs` validates `CameraKeyframe` sequences (finite coordinates, non-zero unit-norm quaternion within tolerance, strictly increasing `timestamp_sec >= 0.0`, optional FOV bounds) and implements Catmull-Rom position interpolation + shortest-arc quaternion slerp sampling.
- [ ] `crates/spatial-core/src/lib.rs` defines `SpatialError` (`thiserror`) and `pub mod geo` providing strict WGS84 validation (`lat ∈ [-90, 90]`, `lon ∈ [-180, 180]`, finite only), Haversine distance in meters, and radius bounds validation (rejecting NaN/Inf/negative values to prevent PostGIS query errors).
- [ ] Zero `unsafe` code; unit tests cover valid cases and edge cases (NaN/Inf, inverted BBox, zero/non-unit quaternions, duplicate/unsorted timestamps, poles/antimeridian Haversine); `cargo fmt --all -- --check && cargo clippy --workspace --all-targets -- -D warnings && cargo test --workspace` exits `0`.
