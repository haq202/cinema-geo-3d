# TASK-013: Async 3D Reconstruction Worker (`workers/recon-worker`)
- **Phase:** P2-CORE
- **Security Gate:** NONE
- **Target Files:** Cargo.toml, workers/recon-worker/Cargo.toml, workers/recon-worker/src/config.rs, workers/recon-worker/src/processor.rs, workers/recon-worker/src/main.rs

## Objective
Implement the standalone async Rust `workers/recon-worker` service that consumes reconstruction jobs from Redis, invokes `pipeline-ai` over HTTP, validates the generated `.glb`, publishes it to MinIO `public/`, and updates PostgreSQL job and scene records.

## Acceptance Criteria
- [ ] Root `Cargo.toml` registers `"workers/recon-worker"` in `[workspace.members]` and adds `reqwest = { version = "0.12", default-features = false, features = ["json", "rustls-tls"] }` to `[workspace.dependencies]`.
- [ ] Security constraint (`SPEC.md`): `workers/recon-worker/src/config.rs` loads all credentials and settings from env vars matching `.env.example` (`DATABASE_URL`, `REDIS_URL`, `S3_*`, `AI_PIPELINE_URL`, `MAX_UPLOAD_BYTES`, `RUST_LOG`, plus bounded defaults for `WORKER_QUEUE_KEY="cinema:jobs:recon"`, `WORKER_POLL_TIMEOUT_SECS`, `AI_PIPELINE_TIMEOUT_SECS`), validates `AI_PIPELINE_URL` (`http`/`https` only) to prevent SSRF (never calling user-supplied URLs), and contains zero hardcoded secrets.
- [ ] `workers/recon-worker/src/processor.rs` processes a `ReconJobPayload`: transitions `jobs` to `processing` (incrementing `attempts`), calls `AI_PIPELINE_URL` with bounded timeout and response size capped at `MAX_UPLOAD_BYTES`, validates returned `.glb` via `tokio::task::spawn_blocking` calling `asset_optimizer::validate_and_inspect_glb`, uploads validated `.glb` to MinIO `public/scenes/<scene_id>.glb`, and atomically creates/updates `scenes` and marks `jobs` `completed` with relative `/storage/<bucket>/public/...` URL and `AssetMetadata` JSONB (or marks `failed` with sanitized, truncated `error_message` on failure).
- [ ] Scalability & CI `SQLX_OFFLINE=true` constraint (`SPEC.md`): Uses strictly parameterized runtime SQLx queries (`sqlx::query` / `sqlx::query_as`, never `sqlx::query!` / `sqlx::query_as!`); `workers/recon-worker/src/main.rs` consumes `cinema:jobs:recon` using a dedicated async Redis connection for bounded-timeout `BRPOP` (never holding a shared `ConnectionManager`) with exponential backoff reconnect and graceful shutdown (`tokio::select!` on `SIGINT`/`SIGTERM`) that finishes in-flight work.
- [ ] Unit tests cover config validation (SSRF URL guard, missing secrets), payload deserialization, bounded response/error sanitization, and public asset URL generation; `SQLX_OFFLINE=true cargo fmt --all -- --check && cargo clippy --workspace --all-targets -- -D warnings && cargo test --workspace` exits `0`.
