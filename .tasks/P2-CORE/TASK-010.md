# TASK-010: API Server Storage, Queue Services & App State (`apps/api-server`)
- **Phase:** P2-CORE
- **Security Gate:** NONE
- **Target Files:** apps/api-server/src/lib.rs, apps/api-server/src/state.rs, apps/api-server/src/services/mod.rs, apps/api-server/src/services/storage_service.rs, apps/api-server/src/services/queue_service.rs

## Objective
Implement the async MinIO S3 `storage_service`, Redis job `queue_service`, and shared `AppState` (including PostgreSQL pool and SQLx migration runner) for `apps/api-server`.

## Acceptance Criteria
- [ ] `apps/api-server/src/services/storage_service.rs` wraps `aws_sdk_s3::Client` configured via explicit `Credentials`, `Region`, `endpoint_url`, and `force_path_style` from `AppConfig`; enforces safe object keys (rejecting `..`, leading `/`, null bytes), writes public `.glb` assets strictly under `public/...` (returning relative `/storage/<bucket>/public/...` URLs matching `infra/nginx` and `docker-compose.yml` MinIO policy), writes raw uploads under private `staging/...`, and supports `delete_object` (for rollback) and `head_bucket` (for readiness).
- [ ] `apps/api-server/src/services/queue_service.rs` wraps non-blocking `redis::aio::ConnectionManager` (supporting authenticated `REDIS_URL`), serializes `shared_models::ReconJobPayload` to JSON and enqueues via `LPUSH` onto a shared queue key (`cinema:jobs:recon`), and exposes `ping()` for readiness checks.
- [ ] `apps/api-server/src/state.rs` defines cheaply cloneable `AppState` holding `PgPool` (bounded `max_connections` and acquire timeout via `PgPoolOptions`), `Arc<StorageService>`, `Arc<QueueService>`, and `Arc<AppConfig>`, plus `run_migrations()` using `sqlx::migrate!("./src/db/migrations")`.
- [ ] CI `SQLX_OFFLINE=true` constraint: Any SQL queries in `state.rs` or services MUST use runtime queries (`sqlx::query` / `sqlx::query_as`), NEVER compile-time `sqlx::query!` / `sqlx::query_as!` macros, so `SQLX_OFFLINE=true` builds cleanly without a live DB.
- [ ] Unit tests verify object-key traversal rejection, `public/` vs `staging/` key and relative URL formatting, and job payload serialization; `SQLX_OFFLINE=true cargo fmt --all -- --check && cargo clippy --workspace --all-targets -- -D warnings && cargo test --workspace` exits `0`.
