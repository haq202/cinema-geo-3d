# TASK-033: Web Favicon Polish, Optional PostGIS Platform Declaration & Full-Stack Re-UAT Gate
- **Phase:** P6-FIX
- **Security Gate:** [SECURITY_HITL_REQUIRED]
- **Target Files:** apps/web/src/app/icon.svg, docker-compose.yml, docs/UAT_REPORT.md

## Objective
Add a static app icon (`apps/web/src/app/icon.svg`) to eliminate `404` favicon noise in gateway logs, optionally declare `platform: linux/amd64` on `postgis/postgis:16-3.4` in `docker-compose.yml` for Apple Silicon hosts, and execute the Phase 6 full-stack Re-UAT verification gate across Docker Compose and Cloudflare Quick Tunnel.

## Acceptance Criteria
- [ ] `apps/web/src/app/icon.svg` provides a minimal, self-contained static SVG icon (zero external URLs, zero `<script>` tags or event handlers) recognized by Next.js App Router so browser icon requests return `HTTP 200` instead of `404`.
- [ ] Security constraint (`[SECURITY_HITL_REQUIRED]`): If modifying `docker-compose.yml` to declare `platform: linux/amd64` on `postgres` (`postgis/postgis:16-3.4`) to remove Apple Silicon (`arm64`) platform mismatch warnings, preserve all existing invariants (zero host ports, zero hardcoded secrets, `no-new-privileges:true`, resource limits, and internal network isolation).
- [ ] Full-Stack Re-UAT Checklist passes 100% end-to-end:
  - `docker compose up --build -d` brings all long-running services (`postgres`, `redis`, `minio`, `pipeline-ai`, `api-server`, `recon-worker`, `web`, `gateway`, `cloudflared`) to `Up (healthy)` and `minio-init` to `Exited (0)`.
  - `./scripts/verify-tunnel.sh` (running `./scripts/e2e-smoke.sh --base-url <tunnel_url>`) passes 100%: `/healthz` `200 OK`, `/api/v1/health/ready` `200 OK`, `/` & `/studio` `200 OK`, async job transitions `queued -> processing -> completed`, public `.glb` downloads `200 OK` with `Content-Type: model/gltf-binary` and valid GLB v2 magic bytes, `GET /locations/<slug>` returns `200 OK`, disallowed CORS origin returns `403`, allowed origin returns `204` without `*`, non-public `/storage/.../staging/...` returns `403`, and oversized `> 1 MiB` JSON returns `413`.
- [ ] Update `docs/UAT_REPORT.md` with a concise Phase 6 Re-UAT verification section recording PASS results and non-sensitive evidence (zero secrets, credentials, or tokens).
- [ ] Deterministic Gate verification: `cd apps/web && npm run lint && npx tsc --noEmit && npm test && npm run build`, `docker compose --env-file .env.example config --quiet`, and `./scripts/test-e2e-scripts.sh` all exit `0`.
