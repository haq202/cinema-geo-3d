#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DEFAULT_BASE_URL="http://gateway:80"
DEFAULT_BUCKET="${S3_BUCKET:-cinema-assets}"
DEFAULT_TIMEOUT_SECS=90

BASE_URL=""
BUCKET="$DEFAULT_BUCKET"
TIMEOUT_SECS="$DEFAULT_TIMEOUT_SECS"
TMP_DIR="${TMP_DIR:-}"

cleanup() {
  if [[ -n "$TMP_DIR" && -d "$TMP_DIR" ]]; then
    rm -rf "$TMP_DIR"
  fi
}

log_info() {
  printf '[e2e-smoke] %s\n' "$*" >&2
}

log_err() {
  printf '[e2e-smoke][ERROR] %s\n' "$*" >&2
}

usage() {
  cat <<'EOF'
Usage: e2e-smoke.sh [--base-url <url>] [--bucket <name>] [--timeout <secs>]

Runs full-stack E2E smoke tests and security assertions against the Cinema Geo 3D
platform gateway. When --base-url is omitted, defaults to http://gateway:80
inside the cinema_edge Docker network.
EOF
}

parse_args() {
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --base-url)
        [[ $# -ge 2 ]] || { log_err "--base-url requires a value"; return 1; }
        BASE_URL="${2%/}"
        shift 2
        ;;
      --bucket)
        [[ $# -ge 2 ]] || { log_err "--bucket requires a value"; return 1; }
        BUCKET="$2"
        shift 2
        ;;
      --timeout)
        [[ $# -ge 2 ]] || { log_err "--timeout requires a value"; return 1; }
        TIMEOUT_SECS="$2"
        shift 2
        ;;
      -h|--help)
        usage
        exit 0
        ;;
      *)
        log_err "Unknown argument: $1"
        usage >&2
        return 1
        ;;
    esac
  done

  if [[ ! "$BUCKET" =~ ^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$ ]]; then
    log_err "Invalid --bucket '${BUCKET}': must match ^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$"
    return 1
  fi
  if [[ ! "$TIMEOUT_SECS" =~ ^[1-9][0-9]*$ ]]; then
    log_err "Invalid --timeout '${TIMEOUT_SECS}': must be a positive integer"
    return 1
  fi
}

# Validates that a file is a valid GLB v2 binary:
# - At least 12 bytes (GLB header)
# - Magic bytes 0..3 == "glTF" (67 6c 54 46)
# - Version bytes 4..7 == uint32_le(2) (02 00 00 00)
validate_glb_v2_file() {
  local file_path="$1"
  if [[ ! -f "$file_path" ]]; then
    return 1
  fi

  local file_size
  file_size="$(wc -c < "$file_path" | tr -d '[:space:]')"
  if [[ -z "$file_size" ]] || (( file_size < 12 )); then
    return 1
  fi

  local header_hex
  header_hex="$(od -An -tx1 -N8 "$file_path" | tr -d '[:space:]')"
  if [[ "$header_hex" != "676c544602000000" ]]; then
    return 1
  fi

  return 0
}

json_get_field() {
  local json_file="$1"
  local field="$2"
  if command -v python3 >/dev/null 2>&1; then
    python3 - "$json_file" "$field" <<'PY'
import json, sys
with open(sys.argv[1], "r", encoding="utf-8") as fh:
    data = json.load(fh)
val = data.get(sys.argv[2], "")
print("" if val is None else val)
PY
    return 0
  fi
  if command -v jq >/dev/null 2>&1; then
    jq -r --arg k "$field" '.[$k] // empty' "$json_file"
    return 0
  fi
  sed -nE "s/.*\"${field}\"[[:space:]]*:[[:space:]]*\"([^\"]*)\".*/\1/p" "$json_file" | head -n 1
}

json_has_nonempty_scenes() {
  local json_file="$1"
  if command -v python3 >/dev/null 2>&1; then
    python3 - "$json_file" <<'PY'
import json, sys
with open(sys.argv[1], "r", encoding="utf-8") as fh:
    data = json.load(fh)
scenes = data.get("scenes")
sys.exit(0 if isinstance(scenes, list) and len(scenes) > 0 else 1)
PY
    return $?
  fi
  if command -v jq >/dev/null 2>&1; then
    jq -e '(.scenes | type == "array") and (.scenes | length > 0)' "$json_file" >/dev/null
    return $?
  fi
  grep -qE '"scenes"[[:space:]]*:[[:space:]]*\[' "$json_file" && ! grep -qE '"scenes"[[:space:]]*:[[:space:]]*\[\s*\]' "$json_file"
}

assert_http_status() {
  local expected="$1"
  local actual="$2"
  local label="$3"
  if [[ "$actual" != "$expected" ]]; then
    log_err "$label: expected HTTP $expected, got HTTP $actual"
    return 1
  fi
  log_info "$label: HTTP $actual (OK)"
}

resolve_cinema_edge_network() {
  docker network ls --format '{{.Name}}' | grep -E '(^|_)cinema_edge$' | head -n 1
}

maybe_exec_in_docker_network() {
  if [[ -n "$BASE_URL" ]]; then
    return 1
  fi
  # If gateway resolves directly (we are already inside the Docker network), run locally.
  if curl -fsS --connect-timeout 2 --max-time 2 "${DEFAULT_BASE_URL}/healthz" >/dev/null 2>&1; then
    BASE_URL="$DEFAULT_BASE_URL"
    return 1
  fi
  if ! command -v docker >/dev/null 2>&1; then
    log_err "gateway is not reachable and docker CLI is not available"
    exit 1
  fi
  local edge_net
  edge_net="$(resolve_cinema_edge_network)"
  if [[ -z "$edge_net" ]]; then
    log_err "Could not find cinema_edge Docker network. Start the stack with docker compose up -d first."
    exit 1
  fi
  log_info "No host port bound; executing smoke test inside Docker network '$edge_net' against $DEFAULT_BASE_URL"
  docker run --rm \
    --network "$edge_net" \
    -v "${SCRIPT_DIR}:/scripts:ro" \
    buildpack-deps:bookworm-curl \
    /scripts/e2e-smoke.sh --base-url "$DEFAULT_BASE_URL" --bucket "$BUCKET" --timeout "$TIMEOUT_SECS"
  exit $?
}

verify_glb_download() {
  local url_path="$1"
  local label="$2"
  local hdr_file="${TMP_DIR}/${label}.headers"
  local glb_file="${TMP_DIR}/${label}.glb"

  local status
  status="$(curl -sS --connect-timeout 10 --max-time 30 -D "$hdr_file" -o "$glb_file" -w '%{http_code}' "${BASE_URL}${url_path}")"
  assert_http_status "200" "$status" "GET ${url_path}"

  local content_type
  content_type="$(grep -i '^content-type:' "$hdr_file" | head -n 1 | tr -d '\r' | tr '[:upper:]' '[:lower:]' || true)"
  if [[ "$content_type" != *"model/gltf-binary"* ]]; then
    log_err "GET ${url_path}: expected Content-Type model/gltf-binary, got '${content_type}'"
    return 1
  fi
  log_info "GET ${url_path}: Content-Type model/gltf-binary (OK)"

  if ! validate_glb_v2_file "$glb_file"; then
    log_err "GET ${url_path}: invalid GLB v2 magic bytes or truncated file"
    return 1
  fi
  local size_bytes
  size_bytes="$(wc -c < "$glb_file" | tr -d '[:space:]')"
  log_info "GET ${url_path}: valid GLB v2 (${size_bytes} bytes)"
}

run_security_checks() {
  log_info "Running gateway security assertions..."

  # 1. Disallowed CORS preflight must return 403 without wildcard Access-Control-Allow-Origin
  local cors_hdr="${TMP_DIR}/cors.headers"
  local cors_status
  cors_status="$(curl -sS --connect-timeout 10 --max-time 30 -D "$cors_hdr" -o /dev/null -w '%{http_code}' \
    -X OPTIONS \
    -H "Origin: https://evil.example.com" \
    -H "Access-Control-Request-Method: POST" \
    "${BASE_URL}/api/v1/locations")"
  assert_http_status "403" "$cors_status" "Disallowed CORS preflight"

  if grep -qiE '^access-control-allow-origin:[[:space:]]*\*$' <(tr -d '\r' < "$cors_hdr"); then
    log_err "Disallowed CORS preflight returned wildcard Access-Control-Allow-Origin: *"
    return 1
  fi
  if grep -qiE '^access-control-allow-origin:[[:space:]]*https://evil\.example\.com' <(tr -d '\r' < "$cors_hdr"); then
    log_err "Disallowed CORS preflight echoed untrusted origin"
    return 1
  fi

  # 2. Private staging prefix and bare bucket listing must be blocked (403/404)
  local staging_status
  staging_status="$(curl -sS --connect-timeout 10 --max-time 30 -o /dev/null -w '%{http_code}' "${BASE_URL}/storage/${BUCKET}/staging/probe")"
  if [[ "$staging_status" != "403" && "$staging_status" != "404" ]]; then
    log_err "GET /storage/${BUCKET}/staging/probe: expected 403 or 404, got $staging_status"
    return 1
  fi
  log_info "GET /storage/${BUCKET}/staging/probe: HTTP $staging_status (blocked)"

  local bucket_list_status
  bucket_list_status="$(curl -sS --connect-timeout 10 --max-time 30 -o /dev/null -w '%{http_code}' "${BASE_URL}/storage/${BUCKET}/")"
  if [[ "$bucket_list_status" != "403" && "$bucket_list_status" != "404" ]]; then
    log_err "GET /storage/${BUCKET}/: expected 403 or 404, got $bucket_list_status"
    return 1
  fi
  log_info "GET /storage/${BUCKET}/: HTTP $bucket_list_status (blocked)"

  # 3. Oversized > 1 MiB JSON posted to /api/v1/locations must return 413
  local big_json="${TMP_DIR}/oversized.json"
  {
    printf '{"slug":"oversized-probe","name":"Oversized","description":"'
    head -c 1050000 /dev/zero | tr '\0' 'a'
    printf '","location":{"lat":0.0,"lon":0.0}}'
  } > "$big_json"

  local big_status
  big_status="$(curl -sS --connect-timeout 10 --max-time 30 -o /dev/null -w '%{http_code}' \
    -X POST \
    -H "Content-Type: application/json" \
    --data-binary "@${big_json}" \
    "${BASE_URL}/api/v1/locations")"
  assert_http_status "413" "$big_status" "Oversized >1 MiB JSON POST /api/v1/locations"
}

main() {
  parse_args "$@"
  maybe_exec_in_docker_network || true

  TMP_DIR="$(mktemp -d)"
  trap cleanup EXIT

  log_info "Target gateway: $BASE_URL"

  # 1. Health & readiness
  local status
  status="$(curl -sS --connect-timeout 10 --max-time 30 -o /dev/null -w '%{http_code}' "${BASE_URL}/healthz")"
  assert_http_status "200" "$status" "GET /healthz"

  local ready_json="${TMP_DIR}/ready.json"
  status="$(curl -sS --connect-timeout 10 --max-time 30 -o "$ready_json" -w '%{http_code}' "${BASE_URL}/api/v1/health/ready")"
  assert_http_status "200" "$status" "GET /api/v1/health/ready"

  # 2. Next.js SSR routes
  status="$(curl -sS --connect-timeout 10 --max-time 30 -o /dev/null -w '%{http_code}' "${BASE_URL}/")"
  assert_http_status "200" "$status" "GET /"

  status="$(curl -sS --connect-timeout 10 --max-time 30 -o /dev/null -w '%{http_code}' "${BASE_URL}/studio")"
  assert_http_status "200" "$status" "GET /studio"

  # 3. Create unique test location
  local unique_suffix
  unique_suffix="$(date +%s)-$$"
  local slug="e2e-smoke-${unique_suffix}"
  local loc_resp="${TMP_DIR}/location.json"
  local loc_payload
  loc_payload="$(printf '{"slug":"%s","name":"E2E Smoke %s","description":"Automated E2E test","film_title":"Smoke Test","country_code":"US","location":{"lat":34.0522,"lon":-118.2437}}' "$slug" "$unique_suffix")"

  status="$(curl -sS --connect-timeout 10 --max-time 30 -o "$loc_resp" -w '%{http_code}' \
    -X POST \
    -H "Content-Type: application/json" \
    -d "$loc_payload" \
    "${BASE_URL}/api/v1/locations")"
  if [[ "$status" != "201" && "$status" != "200" ]]; then
    log_err "POST /api/v1/locations failed with HTTP $status: $(cat "$loc_resp")"
    return 1
  fi
  local location_id
  location_id="$(json_get_field "$loc_resp" "id")"
  if [[ -z "$location_id" ]]; then
    log_err "Could not parse location id from response: $(cat "$loc_resp")"
    return 1
  fi
  log_info "Created location id=${location_id} slug=${slug} (HTTP ${status})"

  # 4. Submit async reconstruction job
  local job_resp="${TMP_DIR}/job_create.json"
  local job_payload
  job_payload="$(printf '{"location_id":"%s","prompt":"E2E smoke test 3D scene"}' "$location_id")"

  status="$(curl -sS --connect-timeout 10 --max-time 30 -o "$job_resp" -w '%{http_code}' \
    -X POST \
    -H "Content-Type: application/json" \
    -d "$job_payload" \
    "${BASE_URL}/api/v1/jobs")"
  if [[ "$status" != "202" && "$status" != "201" && "$status" != "200" ]]; then
    log_err "POST /api/v1/jobs failed with HTTP $status: $(cat "$job_resp")"
    return 1
  fi
  local job_id
  job_id="$(json_get_field "$job_resp" "id")"
  if [[ -z "$job_id" ]]; then
    log_err "Could not parse job id from response: $(cat "$job_resp")"
    return 1
  fi
  log_info "Submitted job id=${job_id} (HTTP ${status})"

  # 5. Poll job until completed
  local deadline=$(( $(date +%s) + TIMEOUT_SECS ))
  local job_poll="${TMP_DIR}/job_poll.json"
  local job_status=""
  local result_asset_url=""

  while true; do
    status="$(curl -sS --connect-timeout 10 --max-time 30 -o "$job_poll" -w '%{http_code}' "${BASE_URL}/api/v1/jobs/${job_id}" || echo "000")"
    if [[ "$status" == "200" ]]; then
      job_status="$(json_get_field "$job_poll" "status")"
      if [[ "$job_status" == "completed" ]]; then
        result_asset_url="$(json_get_field "$job_poll" "result_asset_url")"
        break
      elif [[ "$job_status" == "failed" ]]; then
        local err_msg
        err_msg="$(json_get_field "$job_poll" "error_message")"
        log_err "Job ${job_id} failed: ${err_msg}"
        return 1
      fi
    else
      log_info "GET /api/v1/jobs/${job_id}: transient HTTP ${status}, retrying..."
    fi
    if (( $(date +%s) >= deadline )); then
      log_err "Timed out after ${TIMEOUT_SECS}s waiting for job ${job_id} (last HTTP: ${status}, last status: ${job_status})"
      return 1
    fi
    sleep 2
  done

  if [[ -z "$result_asset_url" ]]; then
    log_err "Completed job ${job_id} has empty result_asset_url"
    return 1
  fi
  log_info "Job ${job_id} completed; result_asset_url=${result_asset_url}"

  # 6. Download GLB via both /storage/... and /assets/...
  local storage_path assets_path
  if [[ "$result_asset_url" == /storage/* ]]; then
    storage_path="$result_asset_url"
    assets_path="/assets/${result_asset_url#/storage/}"
  elif [[ "$result_asset_url" == /assets/* ]]; then
    assets_path="$result_asset_url"
    storage_path="/storage/${result_asset_url#/assets/}"
  else
    log_err "Unexpected result_asset_url format: $result_asset_url"
    return 1
  fi

  verify_glb_download "$storage_path" "storage_glb"
  verify_glb_download "$assets_path" "assets_glb"

  # 7. Verify viewer page and API location-with-scenes
  status="$(curl -sS --connect-timeout 10 --max-time 30 -o /dev/null -w '%{http_code}' "${BASE_URL}/locations/${slug}")"
  assert_http_status "200" "$status" "GET /locations/${slug}"

  local loc_detail="${TMP_DIR}/loc_detail.json"
  status="$(curl -sS --connect-timeout 10 --max-time 30 -o "$loc_detail" -w '%{http_code}' "${BASE_URL}/api/v1/locations/${slug}")"
  assert_http_status "200" "$status" "GET /api/v1/locations/${slug}"
  if ! json_has_nonempty_scenes "$loc_detail"; then
    log_err "GET /api/v1/locations/${slug} returned no scenes: $(cat "$loc_detail")"
    return 1
  fi
  log_info "Location ${slug} has published scene(s) in API response (OK)"

  # 8. Security verification
  run_security_checks

  log_info "All E2E smoke tests and security checks passed!"
}

if [[ "${BASH_SOURCE[0]}" == "${0}" ]]; then
  main "$@"
fi
