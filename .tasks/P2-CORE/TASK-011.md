# TASK-011: API Server Health & Locations Routes (`apps/api-server`)
- **Phase:** P2-CORE
- **Security Gate:** NONE
- **Target Files:** apps/api-server/src/lib.rs, apps/api-server/src/routes/mod.rs, apps/api-server/src/routes/health.rs, apps/api-server/src/routes/locations.rs

## Objective
Implement stateless Axum HTTP handlers for `/api/v1/health`, `/api/v1/health/ready`, and `/api/v1/locations` CRUD/geospatial query endpoints using parameterized runtime SQLx queries.

## Acceptance Criteria
- [ ] `apps/api-server/src/routes/health.rs` implements `GET /api/v1/health` (fast stateless `200 OK` liveness check) and `GET /api/v1/health/ready` (concurrent `tokio::try_join!` check of Postgres `SELECT 1`, Redis `PING`, and MinIO `head_bucket`, returning `503` if any dependency is unhealthy).
- [ ] `apps/api-server/src/routes/locations.rs` implements `GET /api/v1/locations` (bounded pagination `limit <= 100`, optional PostGIS `ST_DWithin` filter on validated `lat`/`lon`/`radius_m`, optional parameterized search), `GET /api/v1/locations/:slug` (returns location + published scenes without N+1 queries), and `POST /api/v1/locations` (validates slug via `shared_models` and WGS84 coordinates via `spatial_core::geo`, inserts `ST_SetSRID(ST_MakePoint($1, $2), 4326)::geography`, maps unique slug violations to `409 Conflict`).
- [ ] Security & CI `SQLX_OFFLINE=true` constraint (`SPEC.md`): Uses strictly parameterized runtime queries (`sqlx::query` / `sqlx::query_as` with `$1, $2, ...` bindings; zero string-interpolated SQL and zero compile-time `sqlx::query!` / `sqlx::query_as!` macros).
- [ ] `apps/api-server/src/routes/mod.rs` composes the `/api/v1` router without adding wildcard CORS headers (CORS remains strictly managed by the Nginx gateway per `SPEC.md`).
- [ ] Unit/router tests using `tower::ServiceExt::oneshot` verify `/api/v1/health` and request validation (invalid slug, out-of-range coordinates, pagination bounds); `SQLX_OFFLINE=true cargo fmt --all -- --check && cargo clippy --workspace --all-targets -- -D warnings && cargo test --workspace` exits `0`.
