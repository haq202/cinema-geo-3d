#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DEFAULT_TIMEOUT_SECS=60
TIMEOUT_SECS="$DEFAULT_TIMEOUT_SECS"

log_info() {
  printf '[verify-tunnel] %s\n' "$*" >&2
}

log_err() {
  printf '[verify-tunnel][ERROR] %s\n' "$*" >&2
}

usage() {
  cat <<'EOF'
Usage: verify-tunnel.sh [--timeout <secs>]

Extracts the active Cloudflare Quick Tunnel URL from `docker compose logs cloudflared`,
validates it strictly against ^https://[a-z0-9-]+\.trycloudflare\.com$, verifies /healthz,
and executes scripts/e2e-smoke.sh over HTTPS.
EOF
}

parse_args() {
  while [[ $# -gt 0 ]]; do
    case "$1" in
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

  if [[ ! "$TIMEOUT_SECS" =~ ^[1-9][0-9]*$ ]]; then
    log_err "Invalid --timeout '${TIMEOUT_SECS}': must be a positive integer"
    return 1
  fi
}

# Strict anti-SSRF / anti-injection Quick Tunnel URL validator.
# Only allows exact https://<lowercase-alnum-hyphen>.trycloudflare.com with no path, port, userinfo, query, or fragment.
validate_tunnel_url() {
  local url="$1"
  if [[ -z "$url" ]]; then
    return 1
  fi
  if [[ "$url" =~ ^https://[a-z0-9-]+\.trycloudflare\.com$ ]]; then
    return 0
  fi
  return 1
}

extract_tunnel_url_from_logs() {
  local raw_logs="$1"
  printf '%s\n' "$raw_logs" \
    | grep -oE 'https://[a-z0-9-]+\.trycloudflare\.com' \
    | tail -n 1 || true
}

wait_for_tunnel_url() {
  local deadline=$(( $(date +%s) + TIMEOUT_SECS ))
  local candidate=""
  while true; do
    local logs
    logs="$(docker compose logs --no-color cloudflared 2>/dev/null || true)"
    candidate="$(extract_tunnel_url_from_logs "$logs")"
    if [[ -n "$candidate" ]] && validate_tunnel_url "$candidate"; then
      printf '%s\n' "$candidate"
      return 0
    fi
    if (( $(date +%s) >= deadline )); then
      log_err "Timed out after ${TIMEOUT_SECS}s waiting for valid Quick Tunnel URL in cloudflared logs"
      return 1
    fi
    sleep 2
  done
}

wait_for_tunnel_healthz() {
  local tunnel_url="$1"
  local deadline=$(( $(date +%s) + 30 ))
  while true; do
    local status
    status="$(curl -sS -o /dev/null -w '%{http_code}' --max-time 5 "${tunnel_url}/healthz" || echo "000")"
    if [[ "$status" == "200" ]]; then
      log_info "GET ${tunnel_url}/healthz: HTTP 200 (OK)"
      return 0
    fi
    if (( $(date +%s) >= deadline )); then
      log_err "GET ${tunnel_url}/healthz failed (last HTTP status: ${status})"
      return 1
    fi
    sleep 2
  done
}

main() {
  parse_args "$@"

  if ! command -v docker >/dev/null 2>&1; then
    log_err "docker CLI is required"
    exit 1
  fi

  log_info "Extracting Quick Tunnel URL from docker compose logs cloudflared..."
  local tunnel_url
  tunnel_url="$(wait_for_tunnel_url)"

  if ! validate_tunnel_url "$tunnel_url"; then
    log_err "Extracted tunnel URL failed strict validation: '$tunnel_url'"
    exit 1
  fi
  log_info "Validated Quick Tunnel URL: $tunnel_url"

  wait_for_tunnel_healthz "$tunnel_url"

  log_info "Running E2E smoke suite over HTTPS via Quick Tunnel..."
  "${SCRIPT_DIR}/e2e-smoke.sh" --base-url "$tunnel_url"
}

if [[ "${BASH_SOURCE[0]}" == "${0}" ]]; then
  main "$@"
fi
