# TASK-031: Replace Removed MinIO Images with Digest-Pinned Compatible Mirrors (`docker-compose.yml`)
- **Phase:** P6-FIX
- **Security Gate:** [SECURITY_HITL_REQUIRED]
- **Target Files:** docker-compose.yml, scripts/test-e2e-scripts.sh

## Objective
Fix **BUG-01** (Issue #32) by replacing the removed Docker Hub `minio/minio` and `minio/mc` images in `docker-compose.yml` with compatible public mirrors strictly pinned by immutable `@sha256:...` digests while preserving healthchecks, bucket/policy bootstrap, and zero-host-port isolation.

## Acceptance Criteria
- [ ] Security constraint (`[SECURITY_HITL_REQUIRED]`): Replace `minio/minio` and `minio/mc` in `docker-compose.yml` with compatible public mirrors (preferring `pgsty/minio` and `pgsty/mc`) strictly pinned by immutable `@sha256:<64-hex>` manifest-list digest (never `:latest` or mutable tags alone), verified pullable via `docker manifest inspect` / `docker compose pull minio minio-init`.
- [ ] Preserve `minio` command (`server /data --address :9000`), `healthcheck` (`["CMD", "mc", "ready", "local"]`), and the complete `minio-init` bootstrap script (validating `S3_BUCKET`, refusing `S3_ACCESS_KEY_ID == MINIO_ROOT_USER`, setting `public/*`-only `s3:GetObject` anonymous policy with zero `s3:ListBucket`, and provisioning least-privilege `cinema-app-rw` user/policy).
- [ ] Security constraint (`[SECURITY_HITL_REQUIRED]`): Maintain zero host port bindings (`ports:` omitted everywhere), zero hardcoded secrets (`${VAR:?...}` required interpolation only), `security_opt: [no-new-privileges:true]`, resource caps (`mem_limit`, `cpus`), and `cinema_storage` internal network isolation.
- [ ] `scripts/test-e2e-scripts.sh` adds static audit assertions verifying that `minio` and `minio-init` images in `docker-compose.yml` do not reference removed `minio/minio` or `minio/mc`, do not use `:latest`, and are strictly pinned with `@sha256:[0-9a-f]{64}`.
- [ ] Deterministic Gate verification: `docker compose --env-file .env.example config --quiet` exits `0`, `./scripts/test-e2e-scripts.sh` exits `0`, and `minio` (`healthy`) + `minio-init` (`Exited (0)`) start cleanly with no pull errors.
- [ ] GitHub Issue linkage: The PR description MUST include `Closes #32`.
