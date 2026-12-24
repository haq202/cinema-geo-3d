# TASK-004: Docker Compose Infrastructure Stack & Cloudflared Quick Tunnel
- **Phase:** P1-INFRA
- **Security Gate:** [SECURITY_HITL_REQUIRED]
- **Target Files:** docker-compose.yml

## Objective
Define `docker-compose.yml` to orchestrate PostGIS 16-3.4, Redis 7, MinIO (with bucket initialization), the Nginx gateway, and the `cloudflared` Quick Tunnel on an isolated internal Docker network.

## Acceptance Criteria
- [ ] Declares core infrastructure services: `postgres` (`postgis/postgis:16-3.4`), `redis` (`redis:7-alpine`), `minio` (`minio/minio` with healthcheck and one-shot `minio-init` bucket creation), `gateway` (`nginx:alpine` mounting `./infra/nginx`), and `cloudflared` (`cloudflare/cloudflared:latest` with command `tunnel --no-autoupdate --url http://gateway:80`).
- [ ] Security constraint (`SPEC.md`): Reads all credentials and config from `.env` via `${VAR}` interpolation with zero hardcoded secrets; internal datastores (`postgres`, `redis`, `minio`) are isolated on a private bridge network without public host exposure.
- [ ] Scalability constraint (`SPEC.md`): Configures persistent named volumes (`postgres_data`, `redis_data`, `minio_data`), service healthchecks, `depends_on` with `condition: service_healthy`, and `restart: unless-stopped` for resilient service orchestration.
- [ ] Verification: `docker compose --env-file .env.example config --quiet` exits with code `0` and validates all service definitions, networks, volumes, and dependency conditions.
