#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
TEST_TMP_DIR="$(mktemp -d)"

test_cleanup() {
  rm -rf "$TEST_TMP_DIR"
}
trap test_cleanup EXIT

PASS_COUNT=0
FAIL_COUNT=0

pass() {
  PASS_COUNT=$((PASS_COUNT + 1))
  printf '[PASS] %s\n' "$*"
}

fail() {
  FAIL_COUNT=$((FAIL_COUNT + 1))
  printf '[FAIL] %s\n' "$*" >&2
}

assert_ok() {
  local desc="$1"
  shift
  if "$@"; then
    pass "$desc"
  else
    fail "$desc"
  fi
}

assert_fail() {
  local desc="$1"
  shift
  if "$@"; then
    fail "$desc (expected failure, got success)"
  else
    pass "$desc"
  fi
}

main() {
  local e2e_script="${SCRIPT_DIR}/e2e-smoke.sh"
  local tunnel_script="${SCRIPT_DIR}/verify-tunnel.sh"
  local compose_file="${REPO_ROOT}/docker-compose.yml"
  local nginx_dir="${REPO_ROOT}/infra/nginx"
  local nginx_conf="${nginx_dir}/nginx.conf"
  local nginx_template="${nginx_dir}/nginx.conf.template"
  local nginx_default="${nginx_dir}/conf.d/default.conf"
  local nginx_cors="${nginx_dir}/snippets/cors.conf"

  # 1. Syntax & executable permission checks
  assert_ok "e2e-smoke.sh is executable" test -x "$e2e_script"
  assert_ok "verify-tunnel.sh is executable" test -x "$tunnel_script"
  assert_ok "e2e-smoke.sh passes bash -n" bash -n "$e2e_script"
  assert_ok "verify-tunnel.sh passes bash -n" bash -n "$tunnel_script"

  # Source functions from both scripts without executing main()
  # shellcheck source=scripts/e2e-smoke.sh
  source "$e2e_script"
  # shellcheck source=scripts/verify-tunnel.sh
  source "$tunnel_script"

  # 2. Unit tests: GLB v2 magic-byte validator
  local valid_glb="${TEST_TMP_DIR}/valid.glb"
  # 12-byte GLB v2 header: "glTF" + version 2 (LE) + length 12 (LE)
  printf 'glTF\x02\x00\x00\x00\x0c\x00\x00\x00' > "$valid_glb"
  assert_ok "GLB v2 validator accepts valid 12-byte GLB v2 header" validate_glb_v2_file "$valid_glb"

  local valid_glb_body="${TEST_TMP_DIR}/valid_body.glb"
  printf 'glTF\x02\x00\x00\x00\x14\x00\x00\x00JSON{}  ' > "$valid_glb_body"
  assert_ok "GLB v2 validator accepts valid GLB v2 with payload" validate_glb_v2_file "$valid_glb_body"

  local empty_glb="${TEST_TMP_DIR}/empty.glb"
  : > "$empty_glb"
  assert_fail "GLB v2 validator rejects empty file" validate_glb_v2_file "$empty_glb"

  local short_glb="${TEST_TMP_DIR}/short.glb"
  printf 'glTF\x02\x00\x00\x00' > "$short_glb"
  assert_fail "GLB v2 validator rejects truncated (<12 bytes) file" validate_glb_v2_file "$short_glb"

  local glb_v1="${TEST_TMP_DIR}/v1.glb"
  printf 'glTF\x01\x00\x00\x00\x0c\x00\x00\x00' > "$glb_v1"
  assert_fail "GLB v2 validator rejects GLB v1" validate_glb_v2_file "$glb_v1"

  local glb_v3="${TEST_TMP_DIR}/v3.glb"
  printf 'glTF\x03\x00\x00\x00\x0c\x00\x00\x00' > "$glb_v3"
  assert_fail "GLB v2 validator rejects GLB v3" validate_glb_v2_file "$glb_v3"

  local html_fake="${TEST_TMP_DIR}/fake.glb"
  printf '<html><body>502 Bad Gateway</body></html>' > "$html_fake"
  assert_fail "GLB v2 validator rejects HTML error response" validate_glb_v2_file "$html_fake"

  assert_fail "GLB v2 validator rejects missing file" validate_glb_v2_file "${TEST_TMP_DIR}/does-not-exist.glb"

  # 3. Unit tests: Quick Tunnel URL validator (positive & negative/SSRF cases)
  assert_ok "Tunnel validator accepts standard trycloudflare URL" \
    validate_tunnel_url "https://autumn-river-1234.trycloudflare.com"
  assert_ok "Tunnel validator accepts alphanumeric subdomain" \
    validate_tunnel_url "https://a1b2c3.trycloudflare.com"

  assert_fail "Tunnel validator rejects empty string" validate_tunnel_url ""
  assert_fail "Tunnel validator rejects plain http://" validate_tunnel_url "http://autumn-river.trycloudflare.com"
  assert_fail "Tunnel validator rejects trailing slash" validate_tunnel_url "https://autumn-river.trycloudflare.com/"
  assert_fail "Tunnel validator rejects path injection" validate_tunnel_url "https://autumn-river.trycloudflare.com/api/v1"
  assert_fail "Tunnel validator rejects port override" validate_tunnel_url "https://autumn-river.trycloudflare.com:8443"
  assert_fail "Tunnel validator rejects userinfo SSRF" validate_tunnel_url "https://user@autumn-river.trycloudflare.com"
  assert_fail "Tunnel validator rejects suffix spoofing" validate_tunnel_url "https://autumn-river.trycloudflare.com.evil.com"
  assert_fail "Tunnel validator rejects IMDS IP SSRF" validate_tunnel_url "https://169.254.169.254/latest/meta-data"
  assert_fail "Tunnel validator rejects localhost" validate_tunnel_url "https://localhost"
  assert_fail "Tunnel validator rejects uppercase characters" validate_tunnel_url "https://Autumn-River.trycloudflare.com"
  assert_fail "Tunnel validator rejects shell metacharacters" validate_tunnel_url "https://autumn-river.trycloudflare.com;id"

  local sample_logs
  sample_logs=$'2026-12-23T00:00:01Z INF +--------------------------------------------------------------------------------------------+\n2026-12-23T00:00:01Z INF |  Your quick Tunnel has been created! Visit it at (it may take some time to be reachable):  |\n2026-12-23T00:00:01Z INF |  https://cinema-demo-99.trycloudflare.com                                                  |\n'
  local extracted
  extracted="$(extract_tunnel_url_from_logs "$sample_logs")"
  assert_ok "Tunnel log extractor finds expected URL" test "$extracted" = "https://cinema-demo-99.trycloudflare.com"

  # 4. Static audit: docker-compose.yml & infra/nginx/** invariants
  assert_fail "docker-compose.yml has zero host port mappings (ports:)" \
    grep -qE '^[[:space:]]+ports:' "$compose_file"

  assert_fail "docker-compose.yml has zero CHANGE_ME placeholders" \
    grep -q 'CHANGE_ME_' "$compose_file"

  assert_fail "infra/nginx/** has zero CHANGE_ME placeholders" \
    grep -rq 'CHANGE_ME_' "$nginx_dir"

  assert_fail "docker-compose.yml has zero hardcoded secret literals" \
    grep -qE '^[[:space:]]+(POSTGRES_PASSWORD|REDIS_PASSWORD|MINIO_ROOT_PASSWORD|S3_SECRET_ACCESS_KEY):[[:space:]]*[^$[:space:]]' "$compose_file"

  assert_fail "infra/nginx/** has zero wildcard Access-Control-Allow-Origin" \
    grep -rqE 'Access-Control-Allow-Origin[[:space:]]+["'\'']?\*["'\'']?' "$nginx_dir"

  assert_ok "infra/nginx/conf.d/default.conf enforces public/-only regex on /storage and /assets" \
    grep -qF 'location ~ "^/(?:storage|assets)/([a-z0-9][a-z0-9.-]{1,61}[a-z0-9]/public/.+)$"' "$nginx_default"

  assert_ok "infra/nginx/conf.d/default.conf blocks non-public /storage/ fallback with 403" \
    grep -qE 'location /storage/ \{[^}]*return 403' <(tr '\n' ' ' < "$nginx_default")

  assert_ok "infra/nginx/conf.d/default.conf blocks non-public /assets/ fallback with 403" \
    grep -qE 'location /assets/ \{[^}]*return 403' <(tr '\n' ' ' < "$nginx_default")

  assert_ok "infra/nginx/conf.d/default.conf blocks bare /storage/ with 404" \
    grep -qE 'location = /storage/ \{[^}]*return 404' <(tr '\n' ' ' < "$nginx_default")

  assert_fail "static infra/nginx/nginx.conf is removed in favor of nginx.conf.template" \
    test -e "$nginx_conf"

  assert_ok "infra/nginx/nginx.conf.template exists" \
    test -f "$nginx_template"

  assert_fail "infra/nginx/** has zero hardcoded change-me.example.com" \
    grep -rq 'change-me\.example\.com' "$nginx_dir"

  assert_ok "infra/nginx/nginx.conf.template defines limit_req_zone" \
    grep -q 'limit_req_zone' "$nginx_template"

  assert_ok "infra/nginx/nginx.conf.template defines limit_conn_zone" \
    grep -q 'limit_conn_zone' "$nginx_template"

  assert_ok "infra/nginx/nginx.conf.template sets limit_req_status 429" \
    grep -q 'limit_req_status 429' "$nginx_template"

  assert_ok "infra/nginx/nginx.conf.template references CORS_ALLOWED_ORIGIN" \
    grep -qF '${CORS_ALLOWED_ORIGIN}' "$nginx_template"

  assert_ok "infra/nginx/nginx.conf.template references CORS_TRYCLOUDFLARE_MAP_RULE" \
    grep -qF '${CORS_TRYCLOUDFLARE_MAP_RULE}' "$nginx_template"

  assert_ok "infra/nginx/snippets/cors.conf rejects disallowed non-empty Origin with 403" \
    grep -qF 'if ($cors_reject = "OD")' "$nginx_cors"

  local gateway_block
  gateway_block="$(awk '/^  gateway:/{flag=1; next} /^  [a-zA-Z0-9_-]+:/{flag=0} flag' "$compose_file")"
  assert_ok "docker-compose.yml wires CORS_ALLOWED_ORIGIN into gateway" \
    grep -q 'CORS_ALLOWED_ORIGIN:' <<< "$gateway_block"
  assert_ok "docker-compose.yml wires CORS_ALLOW_TRYCLOUDFLARE_DEV into gateway" \
    grep -q 'CORS_ALLOW_TRYCLOUDFLARE_DEV:' <<< "$gateway_block"

  if command -v envsubst >/dev/null 2>&1; then
    local rendered_false="${TEST_TMP_DIR}/nginx-false.conf"
    local rendered_true="${TEST_TMP_DIR}/nginx-true.conf"

    CORS_ALLOWED_ORIGIN="https://app.example.com" \
    CORS_TRYCLOUDFLARE_MAP_RULE='# trycloudflare.com dev origin disabled (CORS_ALLOW_TRYCLOUDFLARE_DEV=false)' \
      envsubst '${CORS_ALLOWED_ORIGIN} ${CORS_TRYCLOUDFLARE_MAP_RULE}' < "$nginx_template" > "$rendered_false"

    assert_ok "rendered nginx.conf (dev=false) contains CORS_ALLOWED_ORIGIN" \
      grep -qF '"https://app.example.com"' "$rendered_false"
    assert_fail "rendered nginx.conf (dev=false) does not enable trycloudflare regex" \
      grep -qE '^[^#]*trycloudflare\\\.com' "$rendered_false"
    assert_fail "rendered nginx.conf (dev=false) has no unrendered CORS placeholders" \
      grep -qE '\$\{CORS_' "$rendered_false"

    CORS_ALLOWED_ORIGIN="https://app.example.com" \
    CORS_TRYCLOUDFLARE_MAP_RULE='~^https://[a-z0-9-]+\.trycloudflare\.com$ $http_origin;' \
      envsubst '${CORS_ALLOWED_ORIGIN} ${CORS_TRYCLOUDFLARE_MAP_RULE}' < "$nginx_template" > "$rendered_true"

    assert_ok "rendered nginx.conf (dev=true) enables strict trycloudflare regex" \
      grep -qF '~^https://[a-z0-9-]+\.trycloudflare\.com$ $http_origin;' "$rendered_true"

    if command -v nginx >/dev/null 2>&1; then
      local local_check_conf="${TEST_TMP_DIR}/nginx-local-check.conf"
      sed -e "s|/etc/nginx/|${nginx_dir}/|g" -e '/^user /d' "$rendered_false" > "$local_check_conf"
      assert_ok "rendered nginx.conf passes local nginx -t" \
        nginx -t -c "$local_check_conf" -p "$TEST_TMP_DIR"
    elif command -v docker >/dev/null 2>&1 && docker image inspect nginx:alpine >/dev/null 2>&1; then
      assert_ok "rendered nginx.conf (dev=false) passes nginx -t in nginx:alpine" \
        docker run --rm --entrypoint nginx -v "${nginx_dir}:/etc/nginx:ro" -v "${rendered_false}:/tmp/nginx.conf:ro" nginx:alpine -t -c /tmp/nginx.conf
      assert_ok "rendered nginx.conf (dev=true) passes nginx -t in nginx:alpine" \
        docker run --rm --entrypoint nginx -v "${nginx_dir}:/etc/nginx:ro" -v "${rendered_true}:/tmp/nginx.conf:ro" nginx:alpine -t -c /tmp/nginx.conf
    fi
  fi

  assert_fail "docker-compose.yml does not reference removed minio/minio image" \
    grep -qE 'image:[[:space:]]*minio/minio(:|@|[[:space:]]|$)' "$compose_file"

  assert_fail "docker-compose.yml does not reference removed minio/mc image" \
    grep -qE 'image:[[:space:]]*minio/mc(:|@|[[:space:]]|$)' "$compose_file"

  local minio_image
  minio_image="$(awk '/^  minio:/{flag=1; next} /^  [a-zA-Z0-9_-]+:/{flag=0} flag && $1 == "image:" {print $2; exit}' "$compose_file")"
  assert_ok "minio image is pinned with @sha256:<64-hex>" \
    grep -qE '^[^:]+(:[^@]+)?@sha256:[0-9a-f]{64}$' <<< "$minio_image"
  assert_fail "minio image does not use :latest" \
    grep -qE ':latest(@|$)' <<< "$minio_image"

  local minio_init_image
  minio_init_image="$(awk '/^  minio-init:/{flag=1; next} /^  [a-zA-Z0-9_-]+:/{flag=0} flag && $1 == "image:" {print $2; exit}' "$compose_file")"
  assert_ok "minio-init image is pinned with @sha256:<64-hex>" \
    grep -qE '^[^:]+(:[^@]+)?@sha256:[0-9a-f]{64}$' <<< "$minio_init_image"
  assert_fail "minio-init image does not use :latest" \
    grep -qE ':latest(@|$)' <<< "$minio_init_image"

  printf '\nSummary: %d passed, %d failed\n' "$PASS_COUNT" "$FAIL_COUNT"
  if (( FAIL_COUNT > 0 )); then
    exit 1
  fi
}

main "$@"
