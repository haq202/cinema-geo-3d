# TASK-003: Nginx Single-Entrypoint Reverse Proxy & Security Gateway
- **Phase:** P1-INFRA
- **Security Gate:** [SECURITY_HITL_REQUIRED]
- **Target Files:** infra/nginx/nginx.conf, infra/nginx/conf.d/default.conf, infra/nginx/snippets/cors.conf

## Objective
Configure the Nginx reverse proxy gateway as the single HTTP entrypoint routing `/` to `web`, `/api/*` to `api-server`, and `/storage/*` to `minio`, with strict CORS and upload size enforcement.

## Acceptance Criteria
- [ ] Single HTTP entrypoint on port `80` proxies `/` -> `http://web:3000` (with WebSocket upgrade support), `/api/` -> `http://api-server:8080`, and `/storage/` -> `http://minio:9000` while forwarding `Host`, `X-Real-IP`, `X-Forwarded-For`, and `X-Forwarded-Proto`.
- [ ] Security constraint (`SPEC.md`): `infra/nginx/snippets/cors.conf` enforces strict CORS with explicit allowed origin(s) (no wildcard `*` with credentials), restricted methods/headers, and proper `204` handling for `OPTIONS` preflight requests.
- [ ] Security constraint (`SPEC.md`): Enforces `client_max_body_size` for `.glb` uploads, disables `server_tokens`, and sets defensive headers (`X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`).
- [ ] Scalability constraint (`SPEC.md`): Configures non-blocking proxy buffering/streaming and sensible timeouts for large `.glb` downloads over `/storage/*` and stateless API calls over `/api/*`.
- [ ] Verification: `nginx -t` (via `docker run --rm -v "$(pwd)/infra/nginx:/etc/nginx:ro" nginx:alpine nginx -t` or local `nginx -t`) passes with zero syntax errors.
