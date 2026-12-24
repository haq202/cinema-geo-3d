# TASK-012: API Server Scenes (.glb Upload), Jobs Routes & Binary Entrypoint (`apps/api-server`)
- **Phase:** P2-CORE
- **Security Gate:** NONE
- **Target Files:** apps/api-server/src/lib.rs, apps/api-server/src/routes/mod.rs, apps/api-server/src/routes/scenes.rs, apps/api-server/src/routes/jobs.rs, apps/api-server/src/main.rs

## Objective
Complete `apps/api-server` with validated `.glb` scene upload/retrieval endpoints, async reconstruction job submission/polling endpoints, HTTP middleware limits, and the graceful-shutdown binary entrypoint.

## Acceptance Criteria
- [ ] `apps/api-server/src/routes/scenes.rs` implements `GET /api/v1/locations/:slug/scenes`, `GET /api/v1/scenes/:id`, and `POST /api/v1/locations/:slug/scenes` (multipart `.glb` upload + `title` + optional `scene_config`): reads multipart chunks strictly capped at `config.max_upload_bytes` (`413 Payload Too Large` on exceed), validates `.glb` magic bytes/chunks and extracts metadata via `tokio::task::spawn_blocking` calling `asset_optimizer::validate_and_inspect_glb`, validates optional camera spline via `spatial_core::spline`, uploads to `public/scenes/<id>.glb`, persists relative `/storage/<bucket>/public/...` URL in Postgres, and rolls back the MinIO object if the DB insert fails.
- [ ] `apps/api-server/src/routes/jobs.rs` implements `POST /api/v1/jobs` (multipart or JSON source upload capped at `max_upload_bytes`, stored in private `staging/jobs/<job_id>/...`, inserts `jobs` row as `queued`, enqueues `ReconJobPayload` to Redis, marks `failed` and returns `503` if enqueue fails, else returns `202 Accepted`), `GET /api/v1/jobs/:id`, and paginated `GET /api/v1/jobs` (`limit <= 100`).
- [ ] Security & CI `SQLX_OFFLINE=true` constraint (`SPEC.md`): All DB operations use strictly parameterized runtime queries (`sqlx::query` / `sqlx::query_as`, never `sqlx::query!` / `sqlx::query_as!`); `routes/mod.rs` enforces `DefaultBodyLimit::max(config.max_upload_bytes)` and `tower_http::trace::TraceLayer` with zero wildcard CORS middleware.
- [ ] `apps/api-server/src/main.rs` initializes structured JSON `tracing_subscriber` (`RUST_LOG`), loads `AppConfig::from_env()`, initializes `AppState`, runs `run_migrations()`, binds `(api_host, api_port)`, and serves `build_router(state)` with graceful shutdown on `SIGINT`/`SIGTERM`.
- [ ] Unit/router tests verify multipart upload size enforcement, `.glb` magic-byte rejection on invalid payloads, and route wiring without requiring live DB/MinIO/Redis; `SQLX_OFFLINE=true cargo fmt --all -- --check && cargo clippy --workspace --all-targets -- -D warnings && cargo test --workspace` exits `0`.
