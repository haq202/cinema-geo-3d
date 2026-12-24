# TASK-026: Hardened Rust Service Dockerfiles & Root `.dockerignore` (`api-server`, `recon-worker`)
- **Phase:** P5-E2E
- **Security Gate:** [SECURITY_HITL_REQUIRED]
- **Target Files:** .dockerignore, apps/api-server/Dockerfile, workers/recon-worker/Dockerfile

## Objective
Create hardened multi-stage non-root Dockerfiles for `apps/api-server` and `workers/recon-worker` (building from the root Cargo workspace) along with a root `.dockerignore` to keep secrets, build caches, and local virtualenvs out of Docker build contexts.

## Acceptance Criteria
- [ ] Security constraint (`[SECURITY_HITL_REQUIRED]`): Root `.dockerignore` excludes `.git`, `.env`, `.env.*` (except `!.env.example`), `target/`, `apps/web/node_modules/`, `apps/web/.next/`, `.venv-ai/`, `__pycache__/`, `.tasks/`, `.agents/`, and local editor artifacts so secrets never leak into Docker image layers.
- [ ] Security constraint (`[SECURITY_HITL_REQUIRED]`): `apps/api-server/Dockerfile` uses a multi-stage build (`rust:1.85-slim-bookworm` or pinned Rust 1.x `bookworm` builder -> `debian:bookworm-slim` runtime), compiles with `cargo build --release --locked --bin api-server`, installs only `ca-certificates` and `curl` (no compiler/toolchain in runtime), creates and runs as non-root `appuser`, sets `API_HOST=0.0.0.0`, `API_PORT=8080`, `RUST_LOG=info`, exposes port `8080`, defines a `HEALTHCHECK` against `http://127.0.0.1:8080/api/v1/health/ready`, and contains zero hardcoded secrets.
- [ ] Security constraint (`[SECURITY_HITL_REQUIRED]`): `workers/recon-worker/Dockerfile` uses a multi-stage build compiling `cargo build --release --locked --bin recon-worker`, runs on `debian:bookworm-slim` with `ca-certificates` only as non-root `appuser`, defines a lightweight process `HEALTHCHECK` (`grep -qa recon-worker /proc/1/cmdline`), sets `RUST_LOG=info`, and contains zero hardcoded secrets.
- [ ] Both Rust Dockerfiles copy the full workspace manifest (`Cargo.toml`, `Cargo.lock`, `crates/`, `apps/api-server/`, `workers/recon-worker/`) cleanly from `context: .` so Cargo workspace resolution succeeds without patching `Cargo.toml`.
- [ ] Deterministic Gate verification: `cargo fmt --all -- --check`, `cargo clippy --workspace --all-targets -- -D warnings`, `cargo test --workspace`, and Dockerfile syntax/build verification (`docker build --check` or dry validation) pass with exit code `0`.
