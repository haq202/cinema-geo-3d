# TASK-009: API Server Crate Bootstrap, Config & Error Layer (`apps/api-server`)
- **Phase:** P2-CORE
- **Security Gate:** NONE
- **Target Files:** Cargo.toml, apps/api-server/Cargo.toml, apps/api-server/src/lib.rs, apps/api-server/src/config.rs, apps/api-server/src/error.rs

## Objective
Bootstrap the `apps/api-server` crate in the Cargo workspace with strongly typed environment configuration (`config.rs`) and structured Axum HTTP error responses (`error.rs`).

## Acceptance Criteria
- [ ] Root `Cargo.toml` adds `"apps/api-server"` to `[workspace.members]` and adds `bytes = "1"`, `http-body-util = "0.1"`, and `tower = { version = "0.5", features = ["util"] }` to `[workspace.dependencies]`; `apps/api-server/Cargo.toml` wires all required workspace crates (`shared-models`, `spatial-core`, `asset-optimizer`, `axum`, `tokio`, `sqlx`, `redis`, `aws-sdk-s3`, `tower-http`, `serde`, `serde_json`, `tracing`, `tracing-subscriber`, `thiserror`, `uuid`, `chrono`, `bytes`) and dev-dependencies (`tower`, `http-body-util`).
- [ ] Security constraint (`SPEC.md`): `apps/api-server/src/config.rs` parses all settings from environment variables matching `.env.example` (`DATABASE_URL`, `REDIS_URL`, `S3_ENDPOINT`, `S3_BUCKET`, `S3_REGION`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `S3_FORCE_PATH_STYLE`, `API_HOST`, `API_PORT`, `MAX_UPLOAD_BYTES`, `RUST_LOG`) with zero hardcoded secrets, fails fast on missing required credentials, and rejects zero/invalid `MAX_UPLOAD_BYTES`.
- [ ] `apps/api-server/src/error.rs` defines `AppError` (`thiserror`) implementing `axum::response::IntoResponse` with consistent JSON `{ "error": { "code", "message" } }` mapping (`400`, `404`, `409`, `413`, `422`, `500`, `503`), logging internal errors via `tracing::error!` without leaking SQL statements, credentials, or stack traces in HTTP 5xx payloads.
- [ ] `apps/api-server/src/lib.rs` exports `pub mod config; pub mod error;`.
- [ ] Unit tests validate env parsing (missing required vars, invalid upload cap, valid config) and `AppError` status/body sanitization; `SQLX_OFFLINE=true cargo fmt --all -- --check && cargo clippy --workspace --all-targets -- -D warnings && cargo test --workspace` exits `0`.
