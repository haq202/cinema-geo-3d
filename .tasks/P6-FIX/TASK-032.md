# TASK-032: Nginx Dynamic Strict CORS via `envsubst` Template & `CORS_ALLOWED_ORIGIN` Wiring (`infra/nginx`, `docker-compose.yml`)
- **Phase:** P6-FIX
- **Security Gate:** [SECURITY_HITL_REQUIRED]
- **Target Files:** docker-compose.yml, infra/nginx/nginx.conf, infra/nginx/nginx.conf.template, .env.example, scripts/test-e2e-scripts.sh

## Objective
Fix **BUG-03** (Issue #34) by wiring `CORS_ALLOWED_ORIGIN` (and an explicit dev/UAT Quick Tunnel opt-in flag) into the `gateway` service and rendering Nginx strict CORS configuration via `envsubst` template instead of hardcoding `https://change-me.example.com`.

## Acceptance Criteria
- [ ] Security constraint (`[SECURITY_HITL_REQUIRED]`): Wire `CORS_ALLOWED_ORIGIN` (and an explicit opt-in boolean flag such as `CORS_ALLOW_TRYCLOUDFLARE_DEV` defaulting to `false`, never enabled implicitly) into the `gateway` service in `docker-compose.yml` and document it cleanly in `.env.example`.
- [ ] Security constraint (`[SECURITY_HITL_REQUIRED]`): Convert static `infra/nginx/nginx.conf` to an `envsubst`-rendered template (`infra/nginx/nginx.conf.template`), removing the hardcoded `"https://change-me.example.com"` placeholder completely. Render the template at container startup into a writable runtime path (e.g., `/tmp/nginx.conf` launched via `nginx -c /tmp/nginx.conf -g 'daemon off;'` or equivalent while keeping `./infra/nginx` bind-mounted read-only `:ro`), and strictly validate `CORS_ALLOWED_ORIGIN` before substitution (`^https?://[A-Za-z0-9.-]+(:[0-9]{1,5})?$`, rejecting empty/wildcard/quotes/semicolons/newlines/spaces to prevent Nginx config injection).
- [ ] Security constraint (`[SECURITY_HITL_REQUIRED]`): Enforce strict exact-match CORS in `map $http_origin $cors_allowed_origin`: never emit wildcard `Access-Control-Allow-Origin: *`, reject disallowed origins (e.g. `Origin: https://evil.example.com`) with `HTTP 403` and no `Access-Control-Allow-Origin` header, allow exact `$CORS_ALLOWED_ORIGIN` (plus loopback `http://localhost` / `http://localhost:3000` if retained), and ONLY when the explicit dev/UAT opt-in flag is enabled allow strict regex `~^https://[a-z0-9-]+\.trycloudflare\.com$`. Preserve all existing security headers, rate-limit zones, payload caps, and `/storage`/`/assets` `public/`-only guards.
- [ ] `scripts/test-e2e-scripts.sh` updates static Nginx audits to validate `infra/nginx/nginx.conf.template` (asserting zero hardcoded `change-me.example.com`, zero wildcard CORS, rate-limit zones present, `CORS_ALLOWED_ORIGIN` wired into `gateway` in `docker-compose.yml`) and verifies `nginx -t` compatibility on a rendered config (offline if `envsubst` is available).
- [ ] Deterministic Gate verification: `docker compose --env-file .env.example config --quiet` exits `0`, rendered Nginx config passes `nginx -t`, and `./scripts/test-e2e-scripts.sh` exits `0`.
- [ ] GitHub Issue linkage: The PR description MUST include `Closes #34`.
