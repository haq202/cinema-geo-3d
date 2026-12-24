# TASK-001: Rust Workspace Manifest & Repo Configuration
- **Phase:** P1-INFRA
- **Security Gate:** NONE
- **Target Files:** Cargo.toml, rustfmt.toml, .gitignore

## Objective
Initialize the root Rust 2021 Cargo workspace manifest with centralized dependency definitions matching `SPEC.md` and configure repository formatting and ignore rules.

## Acceptance Criteria
- [ ] Root `Cargo.toml` defines `[workspace]` with `resolver = "2"`, `[workspace.package]` (`edition = "2021"`), and `[workspace.dependencies]` for `axum`, `tokio`, `sqlx` (Postgres + runtime-tokio), `redis`, `aws-sdk-s3`, `tower-http`, `serde`, `serde_json`, `tracing`, `tracing-subscriber`, `thiserror`, and `uuid`.
- [ ] `rustfmt.toml` enforces consistent Rust 2021 formatting compatible with `cargo fmt --all -- --check` in `.github/workflows/ci.yml`.
- [ ] `.gitignore` ignores Rust (`target/`), Node/Next.js (`node_modules/`, `.next/`), Python (`__pycache__/`, `.venv/`), and local secret files (`.env`, `.env.local`, `.agents/mcp_config.json`) while keeping `.env.example` tracked.
- [ ] Zero hardcoded secrets and zero unrequested `P2-CORE` crate scaffolding are introduced.
- [ ] Verification: `cargo metadata --no-deps --format-version 1` succeeds and `cargo fmt --all -- --check` exits with code `0`.
