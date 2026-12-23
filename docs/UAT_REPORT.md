# Báo cáo Kiểm thử Toàn trình (Full-Stack Smoke Test & UAT) — `cinema-geo-3d`

- **Ngày kiểm thử:** 2026-12-23
- **Nhánh Git:** `main` @ `7b6e46a` (đồng bộ `origin/main`; ghi nhận working tree có thay đổi cục bộ chưa commit ở `.gitignore` và các file/thư mục untracked: `.agents/`, `.tasks/`, `SPEC.md`, `apps/web/next-env.d.ts`, `apps/web/tsconfig.tsbuildinfo`, `docs/`, `scripts/run-sdlc.sh`).
- **Chuẩn bị `.env`:** File `.env` ban đầu chỉ chứa `GITHUB_PAT` (thiếu toàn bộ 25 biến môi trường Docker Compose bắt buộc). Đã bổ sung đầy đủ các biến từ `.env.example` với mật khẩu ngẫu nhiên cục bộ (tách riêng `MINIO_ROOT_USER` và `S3_ACCESS_KEY_ID`).
- **Kết luận tổng thể:** **FAILED (2 lỗi Critical, 1 lỗi High, 1 lỗi Medium)** — Hệ thống chưa thể khởi chạy trọn vẹn qua `docker compose up --build -d` do image `minio/minio` và `minio/mc` trên Docker Hub đã bị gỡ bỏ (`pull access denied`), đồng thời route 3D Viewer `/locations/[slug]` bị lỗi SSR HTTP `500` do gọi hàm từ module `"use client"` trong Next.js Server Component.

---

## 1. Trạng thái Services & URL truy cập

> **Lưu ý vận hành:** Lệnh chuẩn `docker compose up --build -d` thất bại ngay tại bước pull image `minio/minio:RELEASE.2025-04-22T22-12-26Z` (và `minio/mc:RELEASE.2025-04-16T18-13-26Z`). Để đánh giá sâu nhất toàn bộ các tầng còn lại mà **không sửa mã nguồn**, 4 image tự build (`web`, `pipeline-ai`, `api-server`, `recon-worker`) đã được build bằng `docker compose build` (thành công 4/4) và 8 service không phụ thuộc image MinIO đã được khởi chạy ở chế độ chẩn đoán (`--no-deps` cho `api-server`, `recon-worker`, `gateway`, `cloudflared`).

| Service | Container | Image | Trạng thái | Host Ports | Ghi chú chẩn đoán |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `postgres` | `cinema-geo-3d-postgres-1` | `postgis/postgis:16-3.4` | **Up (healthy)** | *(none)* | Chạy ổn định; có cảnh báo giả lập `linux/amd64` trên host `arm64` |
| `redis` | `cinema-geo-3d-redis-1` | `redis:7-alpine` | **Up (healthy)** | *(none)* | Xác thực `REDIS_PASSWORD` hoạt động, `PING -> PONG` |
| `minio` | *(chưa tạo)* | `minio/minio:RELEASE.2025-04-22T22-12-26Z` | **FAILED (Pull Denied)** | *(none)* | **BUG-01 (Critical):** Repository đã bị MinIO gỡ khỏi Docker Hub |
| `minio-init` | *(chưa tạo)* | `minio/mc:RELEASE.2025-04-16T18-13-26Z` | **FAILED (Pull Denied)** | *(none)* | **BUG-01 (Critical):** Repository đã bị gỡ khỏi Docker Hub & phụ thuộc `minio` |
| `pipeline-ai` | `cinema-geo-3d-pipeline-ai-1` | `cinema-geo-3d-pipeline-ai` | **Up (healthy)** | *(none)* | Uvicorn `:8000` OK, sinh file `.glb` v2 hợp lệ (`12,776 bytes`, `600` triangles) |
| `api-server` | `cinema-geo-3d-api-server-1` | `cinema-geo-3d-api-server` | **Up (unhealthy)** | *(none)* | Migration `0001_init.sql` & liveness `/api/v1/health` OK; healthcheck `/api/v1/health/ready` trả `503` vì không kết nối được `minio:9000` |
| `recon-worker` | `cinema-geo-3d-recon-worker-1` | `cinema-geo-3d-recon-worker` | **Up (healthy)** | *(none)* | Kết nối Postgres & Redis OK, đang poll queue `cinema:jobs:recon` |
| `web` | `cinema-geo-3d-web-1` | `cinema-geo-3d-web` | **Up (healthy)** | *(none)* | Next.js 14.2.21 chạy ổn định ở `/` và `/studio`, nhưng `/locations/[slug]` trả `500` (**BUG-02**) |
| `gateway` | `cinema-geo-3d-gateway-1` | `nginx:alpine` | **Up (healthy)** | *(none)* | `nginx -t` OK, routing `/`, `/api/*`, `/storage/*`, `/healthz` hoạt động |
| `cloudflared` | `cinema-geo-3d-cloudflared-1` | `cloudflare/cloudflared:latest` | **Up (healthy)** | *(none)* | Quick Tunnel kết nối tới `http://gateway:80` thành công |

### URL truy cập thực tế (Cloudflare Quick Tunnel đang chạy)

> Theo thiết kế trong `docker-compose.yml` và `SPEC.md`, không có port nào được bind ra `localhost`; toàn bộ truy cập đi qua single entrypoint Nginx thông qua Quick Tunnel HTTPS:

- **Frontend — Explore:** `https://petroleum-dealer-macro-utilities.trycloudflare.com/` *(HTTP 200 — hoạt động)*
- **Frontend — 3D Studio:** `https://petroleum-dealer-macro-utilities.trycloudflare.com/studio` *(HTTP 200 — hoạt động, tạo location OK, upload/job bị chặn bởi BUG-01)*
- **Frontend — 3D Viewer (mẫu đã tạo):** `https://petroleum-dealer-macro-utilities.trycloudflare.com/locations/uat-smoke-1798007301` *(hiện trả HTTP 500 do BUG-02)*
- **API Liveness:** `https://petroleum-dealer-macro-utilities.trycloudflare.com/api/v1/health` *(HTTP 200)*
- **API Readiness:** `https://petroleum-dealer-macro-utilities.trycloudflare.com/api/v1/health/ready` *(HTTP 503 do BUG-01)*
- **Gateway Healthz:** `https://petroleum-dealer-macro-utilities.trycloudflare.com/healthz` *(HTTP 200)*
- **MinIO Console:** Không cấu hình & không expose port theo `SPEC.md` / `docker-compose.yml` (và container `minio` hiện chưa chạy do BUG-01).

---

## 2. Kết quả Smoke Test & E2E

| Hạng mục | Kịch bản kiểm thử | Trạng thái | Bằng chứng thực tế |
| :--- | :--- | :---: | :--- |
| **Offline Script Tests** | `./scripts/test-e2e-scripts.sh` (GLB validator, SSRF tunnel URL validator, static compose/nginx audit) | **PASS** | `Summary: 38 passed, 0 failed` |
| **Nginx Syntax** | `nginx -t` trong container `nginx:alpine` mount `./infra/nginx:ro` | **PASS** | `syntax is ok`, `test is successful` |
| **Docker Build** | `docker compose build` toàn bộ 4 custom service | **PASS** | `web`, `pipeline-ai`, `api-server`, `recon-worker` build thành công 4/4 |
| **Full-Stack Boot** | `docker compose up --build -d` | **FAIL** | Exit code `1`: `Error response from daemon: pull access denied for minio/minio, repository does not exist or may require 'docker login'` |
| **Nginx & Frontend Routing** | `GET /healthz`, `GET /`, `GET /studio` qua Quick Tunnel | **PASS** | `/healthz` -> `200 OK` (`ok`), `/` -> `200 OK`, `/studio` -> `200 OK` |
| **3D Viewer Route SSR** | `GET /locations/uat-smoke-1798007301` qua Quick Tunnel | **FAIL** | HTTP `500` — `web-1` log `TypeError: a is not a function at l (/app/.next/server/app/locations/[slug]/page.js:790:56501)` (**BUG-02**) |
| **API Health Routing** | `GET /api/v1/health` (liveness) & `GET /api/v1/health/ready` (readiness) | **PARTIAL** | `/api/v1/health` -> `200 OK` (`{"status":"ok","service":"api-server"}`); `/api/v1/health/ready` -> `503` (`s3 head_bucket failed: dispatch failure`); `/api/health` -> `404` (API dùng prefix `/api/v1/...` theo `SPEC.md`) |
| **Security — Port Exposure** | Kiểm tra `docker-compose.yml` và `docker ps` | **PASS** | `0` port expose ra host trên mọi container (`postgres`, `redis`, `pipeline-ai`, `api-server`, `recon-worker`, `web`, `gateway`, `cloudflared`); các network nội bộ đều đặt `internal: true` |
| **Security — CORS Disallowed** | `OPTIONS /api/v1/locations` với `Origin: https://evil.example.com` | **PASS** | HTTP `403 Forbidden`, không có header `Access-Control-Allow-Origin` hay wildcard `*`, có `Vary: Origin`, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff` |
| **Security — CORS Allowed (`localhost`)** | `OPTIONS /api/v1/locations` với `Origin: http://localhost` | **PASS** | HTTP `204 No Content`, `Access-Control-Allow-Origin: http://localhost`, `Access-Control-Allow-Credentials: true` |
| **Security — CORS Quick Tunnel Origin** | `OPTIONS /api/v1/locations` với `Origin: https://petroleum-dealer-macro-utilities.trycloudflare.com` | **FAIL** | HTTP `403 Forbidden`, không trả `Access-Control-Allow-Origin` vì `nginx.conf` hardcode `https://change-me.example.com` (**BUG-03**) |
| **Security — Storage Path Hardening** | Probe `/storage`, `/storage/`, `/storage/cinema-assets/`, `/storage/cinema-assets/staging/probe`, `/assets/cinema-assets/staging/probe`, `?list-type=2` | **PASS** | `/storage` & `/storage/` -> `404`; toàn bộ đường dẫn non-public / staging / S3 enumeration query -> `403` |
| **Security — Body Size Cap** | `POST /api/v1/locations` với JSON `> 1 MiB` (`1,050,078 bytes`) | **PASS** | HTTP `413 Payload Too Large` |
| **API CRUD & PostGIS** | `POST /api/v1/locations` -> `GET /api/v1/locations?lat=35.6595&lon=139.7004&radius_m=5000` -> `GET /api/v1/locations/<slug>` -> `GET /api/v1/jobs` | **PASS** | `POST` -> `201 Created` (`id: 38cd7462-7575-4c08-a803-91b712017de6`, `slug: uat-smoke-1798007301`); geospatial filter -> `200 OK` (`total: 1`); detail -> `200 OK` (`scenes: []`); jobs -> `200 OK` (`total: 0`) |
| **Phase 5 E2E Script** | `./scripts/verify-tunnel.sh --timeout 30` (gọi `./scripts/e2e-smoke.sh`) | **FAIL** | Extract & verify Quick Tunnel `/healthz` `200 OK`, dừng ở bước 1 của `e2e-smoke.sh`: `GET /api/v1/health/ready: expected HTTP 200, got HTTP 503` (**BUG-01**) |
| **Async Job E2E (`api-server` -> `recon-worker` -> `pipeline-ai`)** | `POST /api/v1/jobs` với `location_id=38cd7462-7575-4c08-a803-91b712017de6` | **FAIL** | HTTP `503` (`{"error":{"code":"SERVICE_UNAVAILABLE","message":"service temporarily unavailable"}}`), log `api-server`: `s3 put_object failed: dispatch failure`. Job ID: *(không tạo được do fail khi ghi `staging/jobs/<id>/source.bin` lên MinIO)*. Lưu ý: trạng thái khởi tạo trong schema là `queued` -> `processing` -> `completed`. |
| **AI Pipeline Direct GLB Generation** | Gọi trực tiếp `GET /health` & `POST /generate` trong container `pipeline-ai` | **PASS** | `/health` -> `200 OK` (`engines: ["procedural"]`); `/generate` -> `200 OK`, `Content-Type: model/gltf-binary`, `X-GLB-Triangle-Count: 600`, `X-GLB-Byte-Size: 12776`, magic `b'glTF'`, version `2`, `DeclaredLen == ActualLen == 12776` bytes |
| **MinIO Bucket & Public `.glb` Download** | Kiểm tra object trong bucket `cinema-assets/public/scenes/<id>.glb` & tải qua `/storage/...` với CORS | **FAIL (Blocked)** | Bị chặn hoàn toàn bởi **BUG-01** (MinIO chưa thể khởi chạy) |

---

## 3. Danh sách BUG cần sửa (sai lệch so với `SPEC.md`)

### BUG-01 — [Critical] Image `minio/minio` và `minio/mc` không thể pull từ Docker Hub
- **Mức độ:** Critical (Chặn toàn bộ `docker compose up`, S3 storage, API readiness và luồng E2E dựng 3D bất đồng bộ)
- **File liên quan:** `docker-compose.yml` (dòng 60–96: service `minio` và `minio-init`)
- **Nguyên nhân gốc rễ:** MinIO đã gỡ bỏ các repository container công khai `minio/minio` và `minio/mc` khỏi Docker Hub (và `quay.io/minio/*` cũng không còn cho pull ẩn danh). Khi chạy `docker compose up --build -d`, Docker trả về lỗi `pull access denied` khiến `minio` và `minio-init` không thể tạo container, kéo theo `api-server`, `recon-worker`, `gateway`, `cloudflared` bị chặn bởi `depends_on`.
- **Trích đoạn log lỗi:**
  ```text
  ✘ minio Error pull access denied for minio/minio, repository does not exist or may require 'docker login'
  Error response from daemon: pull access denied for minio/minio, repository does not exist or may require 'docker login'
  ```
  Và log từ `api-server-1` khi chạy chẩn đoán:
  ```json
  {"timestamp":"2026-12-23T06:28:23.842358Z","level":"ERROR","fields":{"message":"service unavailable","error":"s3 put_object failed: dispatch failure"},"target":"api_server::error"}
  {"timestamp":"2026-12-23T06:28:50.528292Z","level":"ERROR","fields":{"message":"service unavailable","error":"s3 head_bucket failed: dispatch failure"},"target":"api_server::error"}
  ```
- **Lưu ý kỹ thuật khi sửa:** Đã kiểm tra khả dụng trực tiếp qua `docker manifest inspect`:
  - `pgsty/minio:latest` + `pgsty/mc:latest` (AVAILABLE) hoặc `coollabsio/minio:RELEASE.2025-04-22T22-12-26Z` (AVAILABLE) giữ nguyên cấu trúc `/bin/sh` và binary `mc` tương thích với healthcheck `mc ready local` và entrypoint `/bin/sh -eu -c` của `minio-init`.
  - Nếu dùng `cgr.dev/chainguard/minio:latest` / `cgr.dev/chainguard/minio-client:latest` (AVAILABLE), lưu ý image distroless không có `/bin/sh` và không đóng gói `mc` trong image server, nên sẽ cần đổi healthcheck & script init tương ứng.
- **Gợi ý lệnh sửa:**
  ```text
  /fix-bug Cập nhật image của service minio và minio-init trong docker-compose.yml sang mirror công khai tương thích (ví dụ pgsty/minio và pgsty/mc, pin theo tag/digest cụ thể) và xác nhận healthcheck `mc ready local` cùng script khởi tạo bucket/policy `minio-init` hoạt động với `docker compose up -d`.
  ```

---

### BUG-02 — [Critical] Trang 3D Viewer `/locations/[slug]` trả về HTTP 500 trên Next.js Server Component
- **Mức độ:** Critical (Làm sập hoàn toàn trang xem 3D Three.js đối với mọi location và làm fail bước 7 của `scripts/e2e-smoke.sh`)
- **File liên quan:**
  - `apps/web/src/app/locations/[slug]/page.tsx` (dòng 2–17)
  - `apps/web/src/components/viewer/LocationViewerShell.tsx` (dòng 1, dòng 22–29)
- **Nguyên nhân gốc rễ:** `LocationViewerShell.tsx` được đánh dấu `"use client"`. Tuy nhiên `apps/web/src/app/locations/[slug]/page.tsx` là **React Server Component** và import trực tiếp hàm tiện ích `isValidLocationSlug` từ `LocationViewerShell.tsx` rồi gọi trên server. Khi Next.js build production standalone bundle, mọi export từ module `"use client"` được biên dịch thành RSC Client Reference proxy object thay vì hàm JS thực thi được trên server -> ném `TypeError: a is not a function` ngay khi render bất kỳ URL `/locations/<slug>` nào.
- **Trích đoạn log lỗi (`web-1`) & server bundle:**
  ```text
  TypeError: a is not a function
      at l (/app/.next/server/app/locations/[slug]/page.js:790:56501)
      at eh (/app/node_modules/next/dist/compiled/next-server/app-page.runtime.prod.js:12:134660)
      ... {
    digest: '3093934884'
  }
  ```
  Trích xuất tại `/app/.next/server/app/locations/[slug]/page.js:790:56501`:
  ```js
  LocationViewerShell.tsx#LocationViewerShell`);function l({params:e}){let{slug:t}=e;return a(t)||(0,r.notFound)(),n.jsx(o,{slug:t})}
  ```
- **Gợi ý lệnh sửa:**
  ```text
  /fix-bug Tách hàm pure validation `isValidLocationSlug` (không dùng `"use client"`) sang một module dùng chung trong `apps/web/src/lib/` (ví dụ `apps/web/src/lib/slug.ts`), import vào cả `apps/web/src/app/locations/[slug]/page.tsx` và `apps/web/src/components/viewer/LocationViewerShell.tsx`, rồi kiểm chứng bằng `npm run build` và `GET /locations/<slug>` trả về HTTP 200.
  ```

---

### BUG-03 — [High] Cấu hình CORS Nginx hardcode `https://change-me.example.com`, bỏ qua `CORS_ALLOWED_ORIGIN` và chặn Quick Tunnel origin
- **Mức độ:** High (Vi phạm cấu hình strict CORS động theo `.env` & gây `403 Forbidden` cho preflight từ đúng domain Cloudflare Quick Tunnel)
- **File liên quan:**
  - `infra/nginx/nginx.conf` (dòng 89–96)
  - `docker-compose.yml` (dòng 314–342: service `gateway`)
  - `.env.example` (dòng 56)
- **Nguyên nhân gốc rễ:** `.env.example` khai báo biến `CORS_ALLOWED_ORIGIN`, nhưng `docker-compose.yml` không truyền biến này vào container `gateway`, đồng thời `infra/nginx/nginx.conf` hardcode chuỗi placeholder `"https://change-me.example.com"` trong `map $http_origin $cors_allowed_origin`. Khi trình duyệt hoặc client gửi request CORS/preflight từ chính domain Quick Tunnel (`https://<subdomain>.trycloudflare.com`), Nginx từ chối với HTTP `403` và không phát header `Access-Control-Allow-Origin`.
- **Trích đoạn log lỗi (HTTP thực tế):**
  ```http
  OPTIONS https://petroleum-dealer-macro-utilities.trycloudflare.com/api/v1/locations
  Origin: https://petroleum-dealer-macro-utilities.trycloudflare.com
  Access-Control-Request-Method: POST

  HTTP/2 403
  vary: Origin
  referrer-policy: strict-origin-when-cross-origin
  x-content-type-options: nosniff
  x-frame-options: DENY
  ```
- **Gợi ý lệnh sửa:**
  ```text
  /fix-bug Truyền `CORS_ALLOWED_ORIGIN` vào service `gateway` trong `docker-compose.yml` và chuyển `infra/nginx/nginx.conf` sang Nginx template (`envsubst`) hoặc cơ chế cho phép khớp chính xác `$CORS_ALLOWED_ORIGIN` (loại bỏ placeholder `https://change-me.example.com`) và hỗ trợ cấu hình origin của Cloudflare Quick Tunnel mà vẫn giữ strict CORS (không dùng wildcard `*`).
  ```

---

### BUG-04 — [Medium] Lệch giới hạn độ dài `slug` giữa Frontend (`100` ký tự) và Backend/Database (`64` ký tự)
- **Mức độ:** Medium (Người dùng nhập slug 65–100 ký tự trên Studio UI sẽ qua được client validation nhưng bị API/Postgres từ chối)
- **File liên quan:**
  - `apps/web/src/lib/api.ts` (`validateSlug`: `slug.length > 100`)
  - `apps/web/src/app/studio/page.tsx` (`MAX_SLUG_LENGTH = 100`)
  - `apps/web/src/components/viewer/LocationViewerShell.tsx` (`MAX_SLUG_LENGTH = 100`)
  - `crates/shared-models/src/lib.rs` (`MAX_SLUG_LEN: usize = 64`)
  - `apps/api-server/src/db/migrations/0001_init.sql` (`char_length(slug) BETWEEN 1 AND 64`)
- **Nguyên nhân gốc rễ:** Quy tắc kiểm tra độ dài tối đa của slug không đồng nhất giữa các tầng (`100` ở `apps/web` vs `64` ở `shared-models` và `locations` table `CHECK` constraint).
- **Gợi ý lệnh sửa:**
  ```text
  /fix-bug Đồng bộ `MAX_SLUG_LENGTH = 64` trong toàn bộ `apps/web/src/` (`lib/api.ts`, `app/studio/page.tsx`, `components/viewer/LocationViewerShell.tsx`) và cập nhật thông báo lỗi + unit test khớp với `crates/shared-models` và `0001_init.sql`.
  ```

---

### Ghi chú bổ sung (Non-blocking Observations)
- **Thiếu `/favicon.ico`:** Gateway ghi nhận `GET /favicon.ico -> 404` khi mở trình duyệt trên `/` (có thể thêm `app/icon.svg` hoặc `public/favicon.ico` nếu muốn log sạch).
- **Platform mismatch trên Apple Silicon (`arm64`):** `postgis/postgis:16-3.4` chỉ có manifest `linux/amd64` nên Docker Desktop chạy qua giả lập; vẫn healthy nhưng có thể cân nhắc khai báo `platform: linux/amd64` hoặc image multi-arch nếu muốn bỏ cảnh báo.
- **Trạng thái Git:** Nhánh `main` có `.gitignore` đã chỉnh sửa chưa commit và một số file/thư mục untracked (`SPEC.md`, `.tasks/`, `.agents/`, `docs/`, `scripts/run-sdlc.sh`, `apps/web/next-env.d.ts`, `apps/web/tsconfig.tsbuildinfo`).

---

## 4. Đề xuất kiểm tra thủ công trên trình duyệt (UAT UI & Three.js)

> **Lưu ý:** Hiện tại bạn có thể kiểm tra ngay **mục 1** trên Quick Tunnel đang chạy (`https://petroleum-dealer-macro-utilities.trycloudflare.com/`). Các **mục 2–5** (giao diện Three.js Viewer & upload/dựng 3D) cần thực hiện lại ngay sau khi sửa **BUG-01** và **BUG-02** và chạy lại `docker compose up --build -d`.

1. **Explore & Studio Flow (`/` và `/studio` — test được ngay):**
   - Mở `https://petroleum-dealer-macro-utilities.trycloudflare.com/`, kiểm tra location mẫu `UAT Shibuya Crossing` hiển thị đúng tọa độ `35.6595° N, 139.7004° E`.
   - Thử lọc tìm kiếm theo chữ (`Shibuya`) và lọc geospatial (`Lat: 35.6595`, `Lon: 139.7004`, `Radius: 5000`), sau đó bấm **Clear** để đảm bảo danh sách khôi phục đúng.
   - Chuyển sang `/studio`, thử tạo mới 1 location và quan sát phản hồi UI.

2. **Tương tác Camera 3D trên Three.js Viewer (`/locations/<slug>` — sau khi fix BUG-01 & BUG-02):**
   - Kéo chuột trái để **xoay (orbit)**, cuộn con lăn để **zoom**, kéo chuột phải để **pan** quanh mô hình `.glb`.
   - Bấm nút **Reset Camera** để kiểm tra camera tự động căn khung (`frameCameraToBox3`) mượt mà về trung tâm Bounding Box mà không bị lệch trục hay kẹt damping.

3. **Timeline HUD, Lighting & Raycast Inspector (`/locations/<slug>`):**
   - Thử kéo thanh trượt **Exposure**, **Ambient Intensity** và bật/tắt **Bloom** trên `TimelineHUD`, xác nhận ánh sáng/post-processing thay đổi theo thời gian thực ở 60fps.
   - Click trực tiếp lên các bề mặt mesh trong khung 3D để kiểm tra **RaycastPicker** hiển thị thông tin điểm chạm (tọa độ world, tên mesh) trên HUD.
   - Nếu scene có `keyframes`, thử bấm **Play/Pause** và kéo thanh scrubber timeline để kiểm tra chuyển động spline CatmullRom + Quaternion slerp.

4. **So sánh ảnh phim gốc (`CompareOverlay`):**
   - Chuyển đổi giữa 3 chế độ **Off / Split / Overlay** khi location có `thumbnail_url` hợp lệ (`/storage/...`).
   - Kéo thanh chia màn hình bằng chuột và bấm phím mũi tên trái/phải (`ArrowLeft`/`ArrowRight` và `Shift + Arrow`) để xác nhận hỗ trợ bàn phím và căn chỉnh không làm giật khung WebGL.

5. **Reload trang (F5), điều hướng SPA & Responsive Viewport:**
   - Mở DevTools -> tab **Console** & **Network**, bấm reload (`Cmd+R` / `F5`) trên `/locations/<slug>`, sau đó chuyển qua lại `/` <-> `/locations/<slug>` nhiều lần để xác nhận:
     - File `.glb` tải qua `/storage/...` với HTTP `200 OK` và `Content-Type: model/gltf-binary`.
     - Không rò rỉ WebGL context (`WARNING: Too many active WebGL contexts` không xuất hiện, `SceneManager.dispose()` giải phóng VRAM sạch sẽ).
   - Thu hẹp cửa sổ trình duyệt xuống kích thước mobile (~`375x812`) rồi kéo rộng lại desktop để kiểm tra `ResizeObserver` cập nhật đúng tỷ lệ khung hình WebGL (không bị méo hình) và HUD không bị tràn/che khuất nút điều khiển.

---

## 5. Phase 6 Re-UAT Verification (TASK-033)

- **Ngày kiểm thử lại:** 2026-12-23
- **Nhánh Git:** `feat/task-033`
- **Kết luận tổng thể:** **PASS (100% Full-Stack Re-UAT Gate & Deterministic Gate)** — Toàn bộ BUG-01..BUG-04, `apps/web/src/app/icon.svg`, và `platform: linux/amd64` trên `postgres` (`postgis/postgis:16-3.4`) đã được xác minh hoạt động thông suốt.

| Hạng mục | Kịch bản kiểm thử | Trạng thái | Bằng chứng thực tế (Non-sensitive) |
| :--- | :--- | :---: | :--- |
| **Web Deterministic Gate** | `cd apps/web && npm run lint && npx tsc --noEmit && npm test && npm run build` | **PASS** | ESLint: 0 warnings/errors; TypeScript: 0 errors; Vitest: `10` files, `74` tests passed; `next build` thành công với route tĩnh `/icon.svg` |
| **Compose & Script Audit** | `docker compose --env-file .env.example config --quiet` & `./scripts/test-e2e-scripts.sh` | **PASS** | Compose config exit `0`; `test-e2e-scripts.sh`: `74 passed, 0 failed` |
| **Full-Stack Boot** | `docker compose up --build -d` & `docker compose ps -a` | **PASS** | 9/9 long-running services (`postgres`, `redis`, `minio`, `pipeline-ai`, `api-server`, `recon-worker`, `web`, `gateway`, `cloudflared`) ở trạng thái `Up (healthy)`; `minio-init` ở trạng thái `Exited (0)` |
| **Quick Tunnel E2E** | `./scripts/verify-tunnel.sh --timeout 60` (`https://carried-lucy-abilities-emotions.trycloudflare.com`) | **PASS** | `/healthz` `200`; `/api/v1/health/ready` `200`; `/` & `/studio` `200`; job `faf73447-56f1-401a-ad90-fff2730d2bdb` (`queued -> processing -> completed`); `/storage/cinema-assets/public/scenes/008029f4-6030-4729-a454-62bda5f59476.glb` & `/assets/...` `200` (`Content-Type: model/gltf-binary`, valid GLB v2 `10140 bytes`); `GET /locations/e2e-smoke-1798011489-49727` `200` |
| **App Icon** | `GET /icon.svg` qua Quick Tunnel | **PASS** | HTTP `200` (loại bỏ `404` favicon noise) |
| **Gateway Security & CORS** | Preflight `OPTIONS /api/v1/locations`, non-public storage & payload limit | **PASS** | Disallowed origin -> `403`; allowed origin (`http://localhost`) -> `204` (`access-control-allow-origin: http://localhost`, không có `*`); `/storage/cinema-assets/staging/probe` & `/storage/cinema-assets/` -> `403`; oversized `> 1 MiB` JSON -> `413` |

