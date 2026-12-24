# TASK-027: Full-Stack Docker Compose Orchestration & Service Healthchecks (`docker-compose.yml`)
- **Phase:** P5-E2E
- **Security Gate:** [SECURITY_HITL_REQUIRED]
- **Target Files:** docker-compose.yml, .env.example

## Objective
Wire all platform services (`postgres`, `redis`, `minio`, `minio-init`, `pipeline-ai`, `api-server`, `recon-worker`, `web`, `gateway`, `cloudflared`) in `docker-compose.yml` with least-privilege isolated internal networks, complete healthchecks, dependency startup ordering, and synchronized `.env.example` variables.

## Acceptance Criteria
- [ ] Security constraint (`[SECURITY_HITL_REQUIRED]`): `docker-compose.yml` wires `pipeline-ai` (`./pipeline-ai`), `api-server` (root context, `apps/api-server/Dockerfile`), `recon-worker` (root context, `workers/recon-worker/Dockerfile`), and `web` (`./apps/web` with build args `NEXT_PUBLIC_API_BASE_URL=/api/v1` and `NEXT_PUBLIC_STORAGE_BASE_URL=/storage`) alongside existing `postgres`, `redis`, `minio`, `minio-init`, `gateway`, and `cloudflared` services.
- [ ] Security constraint (`[SECURITY_HITL_REQUIRED]`): Enforces least-privilege internal Docker network segmentation with zero host port bindings (`ports:` omitted everywhere; single ingress via `cloudflared -> gateway:80`): `cinema_db` (`postgres`, `redis`, `api-server`, `recon-worker`), `cinema_storage` (`minio`, `minio-init`, `api-server`, `recon-worker`, `gateway`), `cinema_ai` (`pipeline-ai`, `recon-worker` only), `cinema_edge` (`gateway`, `web`, `api-server`, `cloudflared`), and `cinema_egress` (`cloudflared` only).
- [ ] Every long-running service defines an explicit `healthcheck`, `restart: unless-stopped`, `security_opt: [no-new-privileges:true]`, `mem_limit`, `cpus`, and `*default-logging`; `depends_on` enforces startup readiness (`api-server` waits for `postgres`, `redis`, `minio`, `minio-init`; `recon-worker` waits for `postgres`, `redis`, `minio`, `minio-init`, `pipeline-ai`; `gateway` waits for `minio`, `minio-init`, `api-server`, `web`; `cloudflared` waits for `gateway`).
- [ ] Security constraint (`[SECURITY_HITL_REQUIRED]`): All credentials are injected strictly via required `${VAR:?...}` interpolation (zero hardcoded secrets or default passwords); `.env.example` documents every variable required by `docker-compose.yml` (including `WORKER_QUEUE_KEY`, `WORKER_POLL_TIMEOUT_SECS`, `AI_PIPELINE_TIMEOUT_SECS`, `NEXT_PUBLIC_API_BASE_URL`, `NEXT_PUBLIC_STORAGE_BASE_URL`) with safe `CHANGE_ME_*` placeholders.
- [ ] Deterministic validation: `docker compose --env-file .env.example config --quiet` (or equivalent Compose schema validation) passes with exit code `0`, and existing CI checks (`cargo`, `web-check`, `pytest`) remain green.
