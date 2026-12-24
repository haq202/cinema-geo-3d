# TASK-034: Nginx Header Polish — Deduplicate `/storage/*` and `/assets/*` Response Headers (`infra/nginx`)
- **Phase:** P7-CR
- **Security Gate:** [SECURITY_HITL_REQUIRED]
- **Target Files:** infra/nginx/conf.d/default.conf, infra/nginx/nginx.conf.template, scripts/test-e2e-scripts.sh

## Objective
Eliminate duplicate `X-Content-Type-Options`, `Vary`, and `X-Robots-Tag` headers on `/storage/*` and `/assets/*` responses proxied from MinIO while preserving the existing `POST /api/v1/locations/{slug}/scenes` upload endpoint (`100m` cap), strict dynamic CORS, and `public/`-only asset guards.

## Acceptance Criteria
- [ ] Security constraint (`[SECURITY_HITL_REQUIRED]`): In `infra/nginx/conf.d/default.conf`, inside the `/storage/*` and `/assets/*` public streaming block (`location ~ "^/(?:storage|assets)/([a-z0-9][a-z0-9.-]{1,61}[a-z0-9]/public/.+)$"`), add `proxy_hide_header X-Content-Type-Options;`, `proxy_hide_header Vary;`, and `proxy_hide_header X-Robots-Tag;` so upstream MinIO headers do not collide with gateway headers (emit at most a single `X-Content-Type-Options: nosniff`, single `Vary: Origin`, and at most one `X-Robots-Tag` header).
- [ ] Security constraint (`[SECURITY_HITL_REQUIRED]`): Audit `infra/nginx/nginx.conf.template` and `infra/nginx/conf.d/default.conf` to prevent `gzip_vary` from injecting duplicate `Vary` tokens on `/storage/*` and `/assets/*` binary asset responses (e.g. `gzip off;` inside the binary streaming location block if needed) while keeping gzip active for text/JSON/SVG/glTF-JSON routes.
- [ ] Security constraint (`[SECURITY_HITL_REQUIRED]`): Strictly preserve the existing `.glb` upload endpoint `location ~ ^/api/v1/locations/[a-z0-9-]+/scenes$` with `client_max_body_size 100m;` (do NOT create duplicate upload endpoints and do NOT alter the `100m` ceiling), preserve `envsubst`-rendered strict CORS (`never *`), rate-limit zones, and `public/`-only MinIO access guards.
- [ ] Header audit tests: Update `scripts/test-e2e-scripts.sh` to assert that `infra/nginx/conf.d/default.conf` defines `proxy_hide_header X-Content-Type-Options`, `proxy_hide_header Vary`, and `proxy_hide_header X-Robots-Tag` inside the `/storage|/assets` streaming block, preserves `client_max_body_size 100m` on `/api/v1/locations/.../scenes`, and passes `nginx -t` on all rendered CORS config variants.
- [ ] Deterministic Gate verification: `./scripts/test-e2e-scripts.sh` and `docker compose --env-file .env.example config --quiet` exit `0`.
- [ ] GitHub Issue linkage: The PR description MUST include `Closes #40`.
