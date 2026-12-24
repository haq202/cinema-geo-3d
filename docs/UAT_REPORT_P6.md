# Báo cáo Re-UAT & Kiểm thử Hồi quy Toàn trình — Phase 6 (`P6-FIX`)

- **Ngày kiểm thử:** 2026-12-23
- **Nhánh Git:** `main` @ `5c6b8a2` (đã đồng bộ mới nhất từ `origin/main`; không chỉnh sửa bất kỳ mã nguồn ứng dụng nào trong quá trình kiểm thử).
- **Trạng thái 4 GitHub Issues nhãn `P6-FIX`:** Đã đóng **4/4** (`#32` via PR `#37`, `#33` & `#35` via PR `#36`, `#34` via PR `#38`).
- **Trạng thái tổng thể:** **PASS (4/4 lỗi BUG-01..BUG-04 đã khắc phục dứt điểm, 10/10 services healthy, E2E toàn trình PASS 100%)** — còn **1 hạng mục Polish mức Low chưa merge (`TASK-033`: `/favicon.ico` / `icon.svg` trả `404` và cảnh báo platform `linux/amd64` của `postgres` trên Apple Silicon)**.

---

## 1. Trạng thái Full-Stack Boot (`docker compose up --build -d`, KHÔNG dùng `--no-deps`)

Đã chạy làm sạch `docker compose down --remove-orphans` sau đó khởi chạy chuẩn bằng đúng một lệnh `docker compose up --build -d` (hoàn tất sau `45s`, exit code `0`).

| Service | Container | Image | Trạng thái | Host Ports | Kết quả |
| :--- | :--- | :--- | :--- | :---: | :---: |
| `postgres` | `cinema-geo-3d-postgres-1` | `postgis/postgis:16-3.4` | **Up (healthy)** | *(none)* | **PASS** *(cảnh báo giả lập `linux/amd64` trên `arm64`)* |
| `redis` | `cinema-geo-3d-redis-1` | `redis:7-alpine` | **Up (healthy)** | *(none)* | **PASS** |
| `minio` | `cinema-geo-3d-minio-1` | `pgsty/minio:RELEASE.2026-08-04T00-00-00Z@sha256:b6bfe7239bfc83fb90d31612d9704d86039dd714f7904b3f1ad68f211e602372` | **Up (healthy)** | *(none)* | **PASS** |
| `minio-init` | `cinema-geo-3d-minio-init-1` | `pgsty/mc:RELEASE.2026-12-16T00-00-00Z@sha256:6dbd022bd3c11bad8242646240b8fcd28f6facc1121b3616f6d0a49771f05080` | **Exited (0)** | *(none)* | **PASS** |
| `pipeline-ai` | `cinema-geo-3d-pipeline-ai-1` | `cinema-geo-3d-pipeline-ai` | **Up (healthy)** | *(none)* | **PASS** |
| `api-server` | `cinema-geo-3d-api-server-1` | `cinema-geo-3d-api-server` | **Up (healthy)** | *(none)* | **PASS** |
| `recon-worker` | `cinema-geo-3d-recon-worker-1` | `cinema-geo-3d-recon-worker` | **Up (healthy)** | *(none)* | **PASS** |
| `web` | `cinema-geo-3d-web-1` | `cinema-geo-3d-web` | **Up (healthy)** | *(none)* | **PASS** |
| `gateway` | `cinema-geo-3d-gateway-1` | `nginx:alpine` | **Up (healthy)** | *(none)* | **PASS** |
| `cloudflared` | `cinema-geo-3d-cloudflared-1` | `cloudflare/cloudflared:latest` | **Up (healthy)** | *(none)* | **PASS** |

---

## 2. Bảng Đối chiếu Kiểm thử Hồi quy (`BUG-01` .. `BUG-04` & Polish)

| Mã lỗi / Hạng mục | GitHub Issue | Mức độ | Kết quả Re-UAT | Bằng chứng kiểm chứng thực tế |
| :--- | :---: | :---: | :---: | :--- |
| **BUG-01:** MinIO mirror, digest pinning & API readiness | `#32` (`closed`) | Critical | **PASS** | `minio` và `minio-init` đều pin digest `@sha256:<64-hex>` (không còn `minio/minio`, `minio/mc`, không dùng `:latest`). `minio` đạt `Up (healthy)` với `mc ready local`, `minio-init` thoát mã `0`. `GET /api/v1/health/ready` trả `HTTP 200` với `{"status":"ok","service":"api-server","details":{"minio":"ok","postgres":"ok","redis":"ok"}}`. `0` port nội bộ bị expose ra host. |
| **BUG-02:** 3D Viewer Production SSR `/locations/[slug]` | `#33` (`closed`) | Critical | **PASS** | Hàm thuần `isValidLocationSlug` đã tách sang `apps/web/src/lib/slug.ts` (không có `"use client"`). `GET /locations/e2e-smoke-1798010892-48270` trả `HTTP 200`; `GET /locations/INVALID_UPPER` trả `HTTP 404`. Log `web-1` sạch (`Ready in 88ms`), không còn `TypeError: a is not a function`. |
| **BUG-03:** Nginx Dynamic Strict CORS (`envsubst`) | `#34` (`closed`) | High | **PASS** | Đã thay `infra/nginx/nginx.conf` bằng `infra/nginx/nginx.conf.template`, render qua `envsubst` vào `/tmp/nginx.conf`, loại bỏ hoàn toàn `https://change-me.example.com`.<br>- `OPTIONS /api/v1/locations` với `Origin: http://localhost` (khớp `CORS_ALLOWED_ORIGIN` trong `.env`): `HTTP 204`, `Access-Control-Allow-Origin: http://localhost`, `Access-Control-Allow-Credentials: true`.<br>- `OPTIONS /api/v1/locations` với `Origin: https://evil.example.com`: `HTTP 403 Forbidden`, không có `Access-Control-Allow-Origin`, không có wildcard `*`.<br>- `OPTIONS /api/v1/locations` với Quick Tunnel origin khi cờ mặc định `CORS_ALLOW_TRYCLOUDFLARE_DEV=false`: `HTTP 403` (safe-by-default). Unit tests trong `test-e2e-scripts.sh` xác nhận bật `CORS_ALLOW_TRYCLOUDFLARE_DEV=true` kích hoạt regex nghiêm ngặt `~^https://[a-z0-9-]+\.trycloudflare\.com$`. |
| **BUG-04:** Đồng bộ giới hạn slug 64 ký tự | `#35` (`closed`) | Medium | **PASS** | `MAX_SLUG_LENGTH = 64` đồng nhất tại `apps/web/src/lib/slug.ts`, `lib/api.ts`, `app/studio/page.tsx`, `LocationViewerShell.tsx`, `crates/shared-models/src/lib.rs` và `0001_init.sql`.<br>- Unit test frontend (`npm test`): **10/10 files, 74/74 tests PASS** (`slug.test.ts` test biên 64/65 ký tự PASS).<br>- Live API & SSR qua Quick Tunnel:<br>&nbsp;&nbsp;• Slug **64 ký tự** (`uat-1798010945-a...`): `POST /api/v1/locations` -> `HTTP 201`, `GET /locations/<64-char>` -> `HTTP 200`.<br>&nbsp;&nbsp;• Slug **65 ký tự** (`uat-1798010945-a...x`): `POST /api/v1/locations` -> `HTTP 422` (`"invalid slug: exceeds maximum length of 64"`), `GET /locations/<65-char>` -> `HTTP 404`. |
| **Polish (`TASK-033`):** Favicon & `postgres` platform | *(chưa merge)* | Low | **FAIL (Chưa triển khai)** | Nhánh `main` mới dừng ở PR `#38` (`TASK-032`), chưa merge `TASK-033`: `GET /favicon.ico` trả `HTTP 404`, `GET /icon.svg` trả `HTTP 404` (chưa có `apps/web/src/app/icon.svg` hoặc `apps/web/public/favicon.ico`), và `postgres` vẫn xuất cảnh báo nền tảng `linux/amd64` trên macOS Apple Silicon (`arm64`). |

---

## 3. Kết quả Bộ kiểm thử Tự động & Bằng chứng E2E Toàn trình

### 3.1. Kết quả các bộ test tự động
| Bộ kiểm thử | Lệnh thực thi | Trạng thái | Chi tiết |
| :--- | :--- | :---: | :--- |
| **Offline E2E & Security Script Audit** | `./scripts/test-e2e-scripts.sh` | **PASS** | `Summary: 74 passed, 0 failed` (GLB v2 validator, SSRF Quick Tunnel validator, CORS `envsubst` renderer `dev=false`/`dev=true`, MinIO digest pinning audit, zero host ports audit). |
| **Frontend Unit Tests** | `cd apps/web && npm test` | **PASS** | `Test Files: 10 passed (10)`, `Tests: 74 passed (74)` (bao gồm `src/lib/__tests__/slug.test.ts` biên 64/65 ký tự). |
| **Quick Tunnel E2E Smoke Suite** | `./scripts/verify-tunnel.sh` (gọi `./scripts/e2e-smoke.sh --base-url <tunnel>`) | **PASS** | Exit code `0` trong `13s`, vượt qua toàn bộ bước tạo location, submit async job, poll `completed`, tải & kiểm chứng `.glb` qua `/storage/` & `/assets/`, SSR `/locations/<slug>`, và gateway security checks. |

### 3.2. Bằng chứng E2E chi tiết (trên Quick Tunnel sống)
- **Quick Tunnel Base URL:** `https://carried-lucy-abilities-emotions.trycloudflare.com`
- **Health & Readiness:**
  - `GET /healthz` -> `HTTP 200 OK`
  - `GET /api/v1/health/ready` -> `HTTP 200 OK` (`{"status":"ok","service":"api-server","details":{"minio":"ok","postgres":"ok","redis":"ok"}}`)
- **Luồng bất đồng bộ (`api-server` -> Redis -> `recon-worker` -> `pipeline-ai` -> MinIO):**
  - **Location ID:** `cba69ae0-6fda-41cd-8273-2afd85353995`
  - **Location Slug:** `e2e-smoke-1798010892-48270` (`POST /api/v1/locations` -> `HTTP 201`)
  - **Job ID:** `8230bda1-db27-4d15-896d-a8ce58fbb289` (`POST /api/v1/jobs` -> `HTTP 202`, trạng thái `queued -> processing -> completed`, `attempts: 1`, hoàn tất trong ~`66ms`)
  - **Scene ID:** `df78b2ec-3570-4fcc-b719-77ba92c12a1d` (`is_published: true`)
  - **MinIO Object Path:** `cinema-assets/public/scenes/df78b2ec-3570-4fcc-b719-77ba92c12a1d.glb` *(đã xác nhận tồn tại vật lý trong container `minio` tại `/data/cinema-assets/public/scenes/`)*
- **Kiểm chứng tải `.glb` & 3D Viewer:**
  - `GET /storage/cinema-assets/public/scenes/df78b2ec-3570-4fcc-b719-77ba92c12a1d.glb` -> `HTTP 200 OK`, `Content-Type: model/gltf-binary`, `Content-Length: 7500` bytes (`336` triangles, header `glTF` v2 hợp lệ `676c544602000000`, `Accept-Ranges: bytes`, `ETag: "54f60a5da0a3a4add0a6f20029623c72"`)
  - `GET /assets/cinema-assets/public/scenes/df78b2ec-3570-4fcc-b719-77ba92c12a1d.glb` -> `HTTP 200 OK`, `Content-Type: model/gltf-binary`, `7500` bytes (valid GLB v2)
  - `GET /locations/e2e-smoke-1798010892-48270` -> `HTTP 200 OK`
  - `GET /api/v1/locations/e2e-smoke-1798010892-48270` -> `HTTP 200 OK` (chứa mảng `scenes` với scene vừa dựng)
- **Gateway Security Assertions:**
  - `OPTIONS /api/v1/locations` (`Origin: https://evil.example.com`) -> `HTTP 403`
  - `GET /storage/cinema-assets/staging/probe` -> `HTTP 403`
  - `GET /storage/cinema-assets/` -> `HTTP 403`
  - `POST /api/v1/locations` (> 1 MiB JSON) -> `HTTP 413`

---

## 4. Link Quick Tunnel Trực tiếp để Trải nghiệm trên Trình duyệt

> **Lưu ý cấu hình CORS cho `/studio`:** File `.env` hiện tại đang đặt `CORS_ALLOWED_ORIGIN=http://localhost` và mặc định `CORS_ALLOW_TRYCLOUDFLARE_DEV=false`. Do đó trang **Explore (`/`)** và **3D Viewer (`/locations/<slug>`)** tải và render mô hình 3D bình thường ngay lập tức. Nếu muốn gửi form `POST` tạo location / submit job trực tiếp trên `/studio` qua trình duyệt bằng domain `*.trycloudflare.com`, hãy thêm `CORS_ALLOW_TRYCLOUDFLARE_DEV=true` vào `.env` và chạy `docker compose up -d gateway` (chỉ dùng khi dev/UAT).

- **Explore Catalog (`/`):** https://carried-lucy-abilities-emotions.trycloudflare.com/
- **3D Studio (`/studio`):** https://carried-lucy-abilities-emotions.trycloudflare.com/studio
- **3D Viewer có sẵn `.glb` (`/locations/<slug>`):** https://carried-lucy-abilities-emotions.trycloudflare.com/locations/e2e-smoke-1798010892-48270
- **API Readiness:** https://carried-lucy-abilities-emotions.trycloudflare.com/api/v1/health/ready
- **Direct Public `.glb` Asset:** https://carried-lucy-abilities-emotions.trycloudflare.com/storage/cinema-assets/public/scenes/df78b2ec-3570-4fcc-b719-77ba92c12a1d.glb

---

## 5. Vấn đề tồn đọng / Ghi nhận trước khi sang Phase 7

1. **[Low — Pending `TASK-033`] Thiếu favicon (`GET /favicon.ico` -> `404`, `GET /icon.svg` -> `404`):**
   - **Nguyên nhân:** `TASK-033` (Polish) chưa được thực thi/merge lên `main` nên chưa có `apps/web/src/app/icon.svg` (hoặc `apps/web/public/favicon.ico`) và `docker-compose.yml` chưa khai báo tùy chọn `platform: linux/amd64` cho `postgres`.
   - **Bằng chứng HTTP:**
     ```text
     GET /favicon.ico -> HTTP 404
     GET /icon.svg -> HTTP 404
     ```
   - **Khuyến nghị:** Chạy `TASK-033` trước khi khép hoàn toàn Phase 6 (hoặc chuyển sang Phase 7 nếu chấp nhận bỏ qua).
2. **[Low — Cosmetic] Lặp header `x-content-type-options: nosniff` và `vary: Origin` trên response `/storage/*.glb`:**
   - **Bằng chứng HTTP (`HEAD /storage/.../*.glb`):**
     ```http
     vary: Origin, Accept-Encoding, Origin
     x-content-type-options: nosniff
     x-content-type-options: nosniff
     ```
   - **Nguyên nhân:** MinIO trả sẵn `X-Content-Type-Options: nosniff` & `Vary: Origin`, đồng thời Nginx `infra/nginx/snippets/cors.conf` phát thêm lớp header này (không ảnh hưởng bảo mật hay Three.js loader; có thể thêm `proxy_hide_header X-Content-Type-Options;` / `proxy_hide_header Vary;` nếu muốn làm sạch header ở phase sau).
3. **[Lưu ý vận hành `.env` khi UAT trình duyệt trên `/studio`]:**
   - Không phải bug (đây là thiết kế safe-by-default của `BUG-03`), nhưng cần nhớ bật `CORS_ALLOW_TRYCLOUDFLARE_DEV=true` trong `.env` nếu thực hiện `POST` trên `/studio` thông qua Quick Tunnel.
