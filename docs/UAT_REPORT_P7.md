# Báo cáo Nghiệm thu Toàn trình — Phase 7 (`P7-CR`) với Mô hình Thực tế F-Ville 3

- **Ngày kiểm thử:** 2026-12-23
- **Nhánh Git:** `main` @ `11a0b4e` (`feat(task-033): add web icon.svg, postgres amd64 platform, and Phase 6 Re-UAT verification (#39)` — đã đồng bộ `git checkout main && git pull origin main`; không chỉnh sửa bất kỳ mã nguồn ứng dụng nào).
- **Trạng thái GitHub Issues nhãn `P7-CR`:** **0 issues được tìm thấy** trên `haq202/cinema-geo-3d` (PR mới nhất đã merge là `#39` thuộc `P6-FIX` / `TASK-033`; thư mục `.tasks/` mới dừng ở `P1-INFRA`..`P6-FIX`).
- **Trạng thái tổng thể:** **PARTIAL PASS (Hạ tầng, Regression, Direct `.glb` Upload & 3D Asset Roundtrip F-Ville 3 PASS 100%; các hạng mục đặc thù Phase 7 `P7-CR` chưa được triển khai/merge lên `main`)**

---

## 1. Trạng thái Full-Stack Boot (`docker compose up --build -d`)

Đã chạy `docker compose up --build -d` (hoàn tất sau `33s`, exit code `0`). Toàn bộ **9/9** long-running services đạt `Up (healthy)`, `minio-init` thoát mã `0`, và **`0` port nội bộ bị expose ra host**.

| Service | Container | Image | Trạng thái | Host Ports | Kết quả |
| :--- | :--- | :--- | :--- | :---: | :---: |
| `postgres` | `cinema-geo-3d-postgres-1` | `postgis/postgis:16-3.4` (`linux/amd64`) | **Up (healthy)** | *(none)* | **PASS** |
| `redis` | `cinema-geo-3d-redis-1` | `redis:7-alpine` | **Up (healthy)** | *(none)* | **PASS** |
| `minio` | `cinema-geo-3d-minio-1` | `pgsty/minio:RELEASE.2026-08-04T00-00-00Z@sha256:b6bfe7239bfc83fb90d31612d9704d86039dd714f7904b3f1ad68f211e602372` | **Up (healthy)** | *(none)* | **PASS** |
| `minio-init` | `cinema-geo-3d-minio-init-1` | `pgsty/mc:RELEASE.2026-12-16T00-00-00Z@sha256:6dbd022bd3c11bad8242646240b8fcd28f6facc1121b3616f6d0a49771f05080` | **Exited (0)** | *(none)* | **PASS** |
| `pipeline-ai` | `cinema-geo-3d-pipeline-ai-1` | `cinema-geo-3d-pipeline-ai` | **Up (healthy)** | *(none)* | **PASS** |
| `api-server` | `cinema-geo-3d-api-server-1` | `cinema-geo-3d-api-server` | **Up (healthy)** | *(none)* | **PASS** |
| `recon-worker` | `cinema-geo-3d-recon-worker-1` | `cinema-geo-3d-recon-worker` | **Up (healthy)** | *(none)* | **PASS** |
| `web` | `cinema-geo-3d-web-1` | `cinema-geo-3d-web` | **Up (healthy)** | *(none)* | **PASS** |
| `gateway` | `cinema-geo-3d-gateway-1` | `nginx:alpine` | **Up (healthy)** | *(none)* | **PASS** |
| `cloudflared` | `cinema-geo-3d-cloudflared-1` | `cloudflare/cloudflared:latest` | **Up (healthy)** | *(none)* | **PASS** |

- **Health & Readiness kiểm chứng qua Quick Tunnel:**
  - `GET /healthz` -> `HTTP 200`
  - `GET /api/v1/health/ready` -> `HTTP 200` (`{"status":"ok","service":"api-server","details":{"minio":"ok","postgres":"ok","redis":"ok"}}`)
  - `GET /icon.svg` -> `HTTP 200` *(hạng mục `TASK-033` đã được khắc phục)*

---

## 2. Kết quả Kiểm thử Hồi quy, Bảo mật & Header

### 2.1. Bộ kiểm thử tự động (Offline)
| Bộ kiểm thử | Lệnh thực thi | Kết quả | Chi tiết |
| :--- | :--- | :---: | :--- |
| **E2E & Security Script Audit** | `./scripts/test-e2e-scripts.sh` | **PASS** | `74 passed, 0 failed` |
| **Frontend Unit Tests** | `cd apps/web && npm test` | **PASS** | `10 test files passed (10)`, `74 tests passed (74)` |

### 2.2. Kiểm thử Trần Payload & Header trên Stack Sống
| Hạng mục kiểm thử | Yêu cầu kỳ vọng | Kết quả thực tế | Trạng thái |
| :--- | :--- | :--- | :---: |
| `POST /api/v1/locations` với JSON `> 1 MiB` (`1.1 MiB`) | `HTTP 413` | `HTTP 413 Request Entity Too Large` (chặn tại Nginx `client_max_body_size 1m`) | **PASS** |
| `POST /api/v1/locations/f-ville-3-hoa-lac/scenes` với file giả mạo không phải header `glTF` v2 | Từ chối (`4xx`) | `HTTP 422 Unprocessable Entity` (`"invalid GLB header: invalid glTF magic bytes"`) | **PASS** |
| `POST /api/v1/locations/f-ville-3-hoa-lac/scenes` với file `51 MiB` sai header | Từ chối (`413` / `422`) | `HTTP 422 Unprocessable Entity` (`"invalid GLB header: invalid glTF magic bytes"`) | **PASS** |
| `POST /api/v1/locations/f-ville-3-hoa-lac/scenes` với file `.glb` hợp lệ `51 MiB` (`> 50 MB`) | Từ chối `> 50 MB` (`HTTP 413`) | `HTTP 201 Created` (`id: f32fda73-5be9-4c52-853f-ff28c861f302`, `is_published: false`). Do `main @ 11a0b4e` vẫn đang giữ ngưỡng `100m` ở `infra/nginx/conf.d/default.conf` và `MAX_UPLOAD_BYTES=104857600` (`100 MiB`) trong `.env`. | **FAIL (Chưa áp ngưỡng 50 MB)** |
| `HEAD /storage/.../e0c7683d-3a31-4dc0-bc07-faca13ef3035.glb` — kiểm tra trùng lặp header | Không lặp `X-Content-Type-Options` / `Vary` | Vẫn lặp:<br>• `x-content-type-options: nosniff` (×2)<br>• `Vary: Origin, Accept-Encoding, Origin`<br>• `X-Robots-Tag: none` (×2)<br>Do `infra/nginx/conf.d/default.conf` chưa có `proxy_hide_header X-Content-Type-Options;` / `proxy_hide_header Vary;` (P7 Task 1 chưa merge). | **FAIL (Chưa merge Task 1)** |

---

## 3. Nghiệm thu Địa điểm **F-Ville 3 Hòa Lạc** & Upload `f-ville-3-blockout.glb`

### 3.1. Tạo Location & Upload trực tiếp `.glb`
- **Tạo Location (`POST /api/v1/locations` -> `HTTP 201 Created`):**
  - **Location ID:** `c45fac47-117f-41ea-b77a-97512f4e877f`
  - **Slug:** `f-ville-3-hoa-lac` (khớp `assets/f-ville-3/footprint.json`)
  - **Name:** `F-Ville 3 Hòa Lạc`
  - **Coordinates:** `lat: 21.00745, lon: 105.53655` (khớp `assets/f-ville-3/footprint.json`)
- **Upload trực tiếp `.glb` (`POST /api/v1/locations/f-ville-3-hoa-lac/scenes` -> `HTTP 201 Created`):**
  - **Scene ID:** `e0c7683d-3a31-4dc0-bc07-faca13ef3035`
  - **Title:** `F-Ville 3 Blockout 1:1 (Infinity Campus)`
  - **Object Key:** `public/scenes/e0c7683d-3a31-4dc0-bc07-faca13ef3035.glb`
  - **Asset URL:** `/storage/cinema-assets/public/scenes/e0c7683d-3a31-4dc0-bc07-faca13ef3035.glb`
  - **Asset Size:** `354,024` bytes (`345.73 KB`)
  - **Triangle Count:** `8,192` (`<= 50,000`)
  - **Bounding Box:** `min: [-125.0, -1.6, -125.0]`, `max: [125.0, 18.1, 125.0]`
  - **Published:** `true` (đính kèm 4 camera keyframes đi theo lộ trình `SPAWN_POINT` -> `INTERACT_main_lobby` -> `INTERACT_courtyard_north` -> `INTERACT_infinity_bridge`).

### 3.2. Xác nhận Lưu trữ MinIO, Streaming Nginx & SSR
| Kiểm tra | Bằng chứng thực tế | Kết quả |
| :--- | :--- | :---: |
| **Lưu vật lý trong MinIO** | `docker compose exec -T minio ls -lh /data/cinema-assets/public/scenes/e0c7683d-3a31-4dc0-bc07-faca13ef3035.glb` xác nhận tồn tại object (`xl.meta` + erasure part). | **PASS** |
| **Tải qua Nginx (`HEAD` & `GET`)** | `HTTP 200 OK`, `Content-Type: model/gltf-binary`, `Content-Length: 354024`, `Accept-Ranges: bytes`, `ETag: "6c914a769d605e754953ec103bb4cbc7"`. Byte tải về khớp 100% (`matches_local_glb: true`) với `assets/f-ville-3/f-ville-3-blockout.glb`. | **PASS** |
| **SSR Viewer `/locations/f-ville-3-hoa-lac`** | `GET /locations/f-ville-3-hoa-lac` -> `HTTP 200 OK` (`9,098` bytes HTML); `GET /studio` -> `HTTP 200 OK`; `GET /` -> `HTTP 200 OK`. | **PASS** |

### 3.3. Danh sách Node & Vật liệu xác nhận trong `.glb` tải về từ MinIO/Nginx
Kiểm tra trực tiếp chunk JSON của file `.glb` v2 (`magic: glTF`, `version: 2`, `declared_len == actual_len == 354,024`) sau khi tải về qua `/storage/`:
- **Node bắt buộc cho Phase 7 (`7/7` có mặt đầy đủ):**
  - `SPAWN_POINT` *(empty node tại `[74.0, 1.7, 0.0]`, `yaw = 90°` hướng `-X` vào cổng sảnh chính)*
  - `COLLIDER_Ground` *(mặt đất `Y = 0` và sàn cầu tầng 2 `Y = 5.5`)*
  - `COLLIDER_Walls` *(tường bao 4 tầng có khoét cổng chính `12m × 4.5m` và 2 lối vào sân trong)*
  - `COLLIDER_Courtyard` *(mặt sân trong Bắc & Nam tại `Y = 0`)*
  - `INTERACT_main_lobby` *(cọc mốc `1.5m` tại `[20.0, 1.6, 0.0]`)*
  - `INTERACT_courtyard_north` *(cọc mốc `1.5m` tại `[0.0, 1.6, -53.0]`)*
  - `INTERACT_infinity_bridge` *(cọc mốc `1.5m` tại `[0.0, 7.1, 0.0]`)*
- **Node hình khối hiển thị (`5/5`):** `F_Ville_3_Ground`, `F_Ville_3_Courtyard_Grass`, `F_Ville_3_Lobby_Walkway`, `F_Ville_3_Concrete_Structure`, `F_Ville_3_Glass_Facade`.
- **Vật liệu PBR (`5/5`):** `Mat_Concrete`, `Mat_Glass`, `Mat_Ground`, `Mat_Grass`, `Mat_ColliderInvisible`.

---

## 4. Link Quick Tunnel Trực tiếp

- **3D Viewer F-Ville 3 Hòa Lạc (`/locations/f-ville-3-hoa-lac`):** https://carried-lucy-abilities-emotions.trycloudflare.com/locations/f-ville-3-hoa-lac
- **3D Studio (`/studio`):** https://carried-lucy-abilities-emotions.trycloudflare.com/studio
- **Explore Catalog (`/`):** https://carried-lucy-abilities-emotions.trycloudflare.com/
- **Direct Public `.glb` F-Ville 3:** https://carried-lucy-abilities-emotions.trycloudflare.com/storage/cinema-assets/public/scenes/e0c7683d-3a31-4dc0-bc07-faca13ef3035.glb
- **API Readiness:** https://carried-lucy-abilities-emotions.trycloudflare.com/api/v1/health/ready

---

## 5. Các Hạng mục Tồn đọng (`P7-CR`) Cần Hoàn thiện & Merge Trước khi Đóng Phase 7

1. **[Blocker — Chưa merge `P7-CR` lên `main`]:** Nhánh `origin/main` hiện đang ở `11a0b4e` (cuối Phase 6 `TASK-033`) và chưa có GitHub Issue / PR nào mang nhãn `P7-CR`.
2. **[Missing — P7 First-Person Walkthrough & BVH Collision trong `apps/web/src/engine/`]:** Trình xem `/locations/f-ville-3-hoa-lac` hiện tải và hiển thị trọn vẹn mô hình 3D F-Ville 3 theo chế độ Orbit / Cinematic Keyframes (từ `SPAWN_POINT` đi qua sảnh vào sân trong và cầu vô cực), nhưng **chưa có engine đi bộ WASD + BVH Collision + HUD tương tác tự động đọc `SPAWN_POINT`, `COLLIDER_*`, `INTERACT_*`**.
3. **[Gap — Ngưỡng trần upload `.glb` 50 MB]:** Cần hạ `client_max_body_size` trên `location ~ ^/api/v1/locations/[a-z0-9-]+/scenes$` (và `MAX_UPLOAD_BYTES` mặc định cho route upload) từ `100m` xuống `50m` nếu yêu cầu Phase 7 bắt buộc chặn file `> 50 MB` bằng `HTTP 413`.
4. **[Low — Lặp header trên `/storage/*.glb`]:** Cần thêm `proxy_hide_header X-Content-Type-Options;`, `proxy_hide_header Vary;`, và `proxy_hide_header X-Robots-Tag;` vào block `/storage/` của `infra/nginx/conf.d/default.conf` (P7 Task 1) để loại bỏ cảnh báo lặp header.
