# TASK-028: Nginx Gateway Hardening — `/api`, `/storage` & `/assets` Routing, Rate-Limiting & Payload Limits (`infra/nginx`)
- **Phase:** P5-E2E
- **Security Gate:** [SECURITY_HITL_REQUIRED]
- **Target Files:** infra/nginx/nginx.conf, infra/nginx/conf.d/default.conf, infra/nginx/snippets/cors.conf

## Objective
Harden the Nginx single-entrypoint reverse proxy (`infra/nginx/**`) to route Next.js (`/`), Axum API (`/api/`), and MinIO public `.glb` assets (both canonical `/storage/` and `/assets/` alias) with per-zone rate/connection limiting, granular payload caps, strict `public/`-only object access, and non-wildcard CORS.

## Acceptance Criteria
- [ ] Security constraint (`[SECURITY_HITL_REQUIRED]`): `infra/nginx/nginx.conf` defines bounded `limit_req_zone` and `limit_conn_zone` zones (`api_general`, `api_upload`, `assets_stream`, `web_frontend`, `conn_per_ip`) with `limit_req_status 429` and `limit_conn_status 429`, keeps `server_tokens off`, keeps global `client_max_body_size 1m`, and retains strict non-wildcard `$cors_allowed_origin` allowlist (never `*`).
- [ ] Security constraint (`[SECURITY_HITL_REQUIRED]`): `infra/nginx/conf.d/default.conf` routes `/api/` to `http://api-server:8080` with `api_general` rate limiting and `client_max_body_size 1m`, while applying tighter `api_upload` rate limiting, `client_max_body_size 100m`, and `proxy_request_buffering off` strictly on `.glb`/job upload endpoints (`= /api/v1/jobs` and `~ ^/api/v1/locations/[a-z0-9-]+/scenes$`).
- [ ] Security constraint (`[SECURITY_HITL_REQUIRED]`): `infra/nginx/conf.d/default.conf` routes both canonical `/storage/` (per `SPEC.md` & backend `asset_url`) and `/assets/` (public `.glb` alias) to `http://minio:9000` with `limit_except GET HEAD OPTIONS { deny all; }`, `assets_stream` rate limiting, zero-buffering streaming (`proxy_buffering off`, `proxy_max_temp_file_size 0`), S3 header hiding, query-string enumeration blocking, and strict regex path enforcement allowing ONLY `<valid-bucket>/public/.+` objects (returning `403`/`404` for bare buckets or `staging/` paths).
- [ ] `infra/nginx/conf.d/default.conf` proxies `/` to `http://web:3000` with WebSocket upgrade headers and `web_frontend` rate limiting, and `infra/nginx/snippets/cors.conf` strips upstream CORS headers, enforces `403` on disallowed `OPTIONS` preflights, emits defensive headers (`X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy`, `Vary: Origin`), and never emits `Access-Control-Allow-Origin: *`.
- [ ] Deterministic validation: `nginx -t` inside `nginx:alpine` with `./infra/nginx:/etc/nginx:ro` (or equivalent syntax test) passes with exit code `0` and zero warnings/errors.
