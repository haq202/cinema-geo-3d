# Báo cáo Nghiệm thu Cuối Phase 7 (`P7-CR`) — F-Ville 3 Real 1:1 & Pochacco Avatar

- **Ngày nghiệm thu:** 2026-12-24
- **Nhánh Git:** `main` @ `06979f6` (`feat(f-ville-3): generate and verify detailed 1:1 F-Ville 3 real GLB model (TASK-042) (#57)` — đã đồng bộ `git checkout main && git pull origin main`; không chỉnh sửa bất kỳ mã nguồn ứng dụng nào).
- **Trạng thái GitHub Issues nhãn `P7-CR`:** **9/9 CLOSED (`0` open)** — hoàn thành toàn bộ Phase 7 (`TASK-034` → `TASK-042`).
- **Kết quả tổng thể:** **PASS 100%**

---

## 1. Xác nhận Đồng bộ Git & GitHub Issues (`P7-CR`)

| Issue | Trạng thái | Task | Nội dung |
| :---: | :---: | :---: | :--- |
| [#40](https://github.com/haq202/cinema-geo-3d/issues/40) | **CLOSED** | `TASK-034` | Nginx Header Polish: Deduplicate `X-Content-Type-Options`, `Vary` & `X-Robots-Tag` on `/storage/*` and `/assets/*` |
| [#41](https://github.com/haq202/cinema-geo-3d/issues/41) | **CLOSED** | `TASK-035` | Full-Window Viewer (`100vw x 100vh`) & Remove Legacy Timeline/Compare/Lighting HUD on `/locations/[slug]` |
| [#42](https://github.com/haq202/cinema-geo-3d/issues/42) | **CLOSED** | `TASK-036` | Compressed `.glb` Loader (`DRACOLoader`/`KTX2Loader`) & `SceneNodeParser` (`SPAWN_POINT`, `COLLIDER_*`, `INTERACT_*`) |
| [#43](https://github.com/haq202/cinema-geo-3d/issues/43) | **CLOSED** | `TASK-037` | Game-Like `PlayerController`, Pointer Lock, 1P/3P Avatar (`V`) & `three-mesh-bvh` Capsule Collision |
| [#44](https://github.com/haq202/cinema-geo-3d/issues/44) | **CLOSED** | `TASK-038` | Environment Interaction (`[E]` Prompt & Fast-Travel Panel) & Studio Direct `.glb` Upload UI Polish |
| [#50](https://github.com/haq202/cinema-geo-3d/issues/50) | **CLOSED** | `TASK-039` | Formalize Pochacco 3D Avatar Pipeline & `PlayerController` Integration with Unit Tests |
| [#51](https://github.com/haq202/cinema-geo-3d/issues/51) | **CLOSED** | `TASK-040` | Lighting/Contrast/Shadow Calibration, Out-of-Bounds Auto-Respawn & Multi-Floor Elevator Selector (`1F–4F`) |
| [#52](https://github.com/haq202/cinema-geo-3d/issues/52) | **CLOSED** | `TASK-041` | Real-World F-Ville 3 Architectural & Campus Landscape Spec (`assets/f-ville-3/footprint.json`) |
| [#53](https://github.com/haq202/cinema-geo-3d/issues/53) | **CLOSED** | `TASK-042` | Detailed 1:1 3D F-Ville 3 Real Model Generator & Verification (`assets/f-ville-3/f-ville-3-real.glb`) |

---

## 2. Kết quả Kiểm thử Tự động & Build (Offline Deterministic Gate)

| Bộ kiểm thử | Lệnh thực thi | Kết quả | Chi tiết |
| :--- | :--- | :---: | :--- |
| **Frontend Unit Tests** | `cd apps/web && npm test` | **PASS** | `14 test files passed (14)`, `111 tests passed (111)` |
| **Frontend Production Build** | `cd apps/web && npm run build` | **PASS** | Next.js `14.2.21` compiled, linted, typechecked & generated static/dynamic routes (`0` errors) |
| **E2E & Security Script Audit** | `./scripts/test-e2e-scripts.sh` | **PASS** | `80 passed, 0 failed` (bao gồm kiểm tra `proxy_hide_header`, strict CORS, MinIO digest pinning, `0` host ports) |
| **F-Ville 3 Footprint Validator** | `python3 assets/f-ville-3/validate_footprint.py` | **PASS** | `4.4 ha` / `46,240 m²` GFA; `1F: 7,492 m²` (`-0.11%`), `2F: 6,684.62 m²` (`-0.23%`), `3F: 5,310.64 m²` (`+0.20%`), `4F: 1,729.22 m²` (`-1.19%`) |
| **F-Ville 3 Real GLB Verifier** | `.venv-ai/bin/python assets/f-ville-3/verify_fville3_real.py` | **PASS** | `1.904 MB` (`< 25 MB`), `25` nodes, `66` primitives, `78,744` rendered triangles, `21` PBR materials |

---

## 3. Trạng thái Full-Stack Docker Compose (`docker compose up --build -d`)

Đã khởi chạy lại toàn bộ stack (`docker compose up --build -d`, hoàn tất sau `34s`, exit code `0`). Toàn bộ **9/9** long-running services đạt `Up (healthy)`, `minio-init` thoát mã `0`, và **`0` port nội bộ bị expose ra host**.

| Service | Container | Trạng thái | Host Ports | Kết quả |
| :--- | :--- | :--- | :---: | :---: |
| `postgres` | `cinema-geo-3d-postgres-1` | **Up (healthy)** | *(none)* | **PASS** |
| `redis` | `cinema-geo-3d-redis-1` | **Up (healthy)** | *(none)* | **PASS** |
| `minio` | `cinema-geo-3d-minio-1` | **Up (healthy)** | *(none)* | **PASS** |
| `minio-init` | `cinema-geo-3d-minio-init-1` | **Exited (0)** | *(none)* | **PASS** |
| `pipeline-ai` | `cinema-geo-3d-pipeline-ai-1` | **Up (healthy)** | *(none)* | **PASS** |
| `api-server` | `cinema-geo-3d-api-server-1` | **Up (healthy)** | *(none)* | **PASS** |
| `recon-worker` | `cinema-geo-3d-recon-worker-1` | **Up (healthy)** | *(none)* | **PASS** |
| `web` | `cinema-geo-3d-web-1` | **Up (healthy)** | *(none)* | **PASS** |
| `gateway` | `cinema-geo-3d-gateway-1` | **Up (healthy)** | *(none)* | **PASS** |
| `cloudflared` | `cinema-geo-3d-cloudflared-1` | **Up (healthy)** | *(none)* | **PASS** |

- **API Readiness (`GET /api/v1/health/ready`):** `HTTP 200` — `{"status":"ok","service":"api-server","details":{"minio":"ok","postgres":"ok","redis":"ok"}}`.

---

## 4. Upload & Kiểm chứng `f-ville-3-real.glb` + Avatar Pochacco

### 4.1. Upload Scene Mới Mặc định (`POST /api/v1/locations/f-ville-3-hoa-lac/scenes`)
- **HTTP Status:** `201 Created`
- **Location:** `f-ville-3-hoa-lac` (`id: c45fac47-117f-41ea-b77a-97512f4e877f`)
- **Scene ID:** `6e38571d-df86-4e03-9f7d-9f749d07c53e`
- **Title:** `F-Ville 3 Real 1:1 (4-Story Organic G-L-O-B-A-L)`
- **Asset URL:** `/storage/cinema-assets/public/scenes/6e38571d-df86-4e03-9f7d-9f749d07c53e.glb`
- **Asset Size:** `1,996,720` bytes (`1.904 MB`)
- **Triangle Count:** `78,276`
- **Bounding Box:** `min: [-110.8, -1.5, -100.8]`, `max: [110.8, 17.28, 100.8]`
- **Published & Mặc định:** `is_published: true`, nằm ở vị trí `scenes[0]` trong `GET /api/v1/locations/f-ville-3-hoa-lac` (`ORDER BY created_at DESC`), trở thành scene hiển thị mặc định khi mở `/locations/f-ville-3-hoa-lac`.

### 4.2. Kiểm chứng HTTP Headers, Streaming & Avatar
| Kiểm tra | Kết quả thực tế | Trạng thái |
| :--- | :--- | :---: |
| **`HEAD /storage/.../6e38571d-...glb` (qua Quick Tunnel)** | `HTTP/2 200`, `content-type: model/gltf-binary`, `content-length: 1996720`, `accept-ranges: bytes`, `x-content-type-options: nosniff` (×1), `vary: Origin` (×1) | **PASS** |
| **Kiểm tra trực tiếp tại Nginx Gateway (`gateway`)** | `HTTP/1.1 200 OK`, `Content-Type: model/gltf-binary`, `X-Content-Type-Options: nosniff` (×1), `Vary: Origin` (×1), đã ẩn hoàn toàn `X-Robots-Tag` từ MinIO *(header `x-robots-tag: none` nhìn thấy ở ngoài là header mặc định của edge `*.trycloudflare.com`)* | **PASS** |
| **`GET /storage/.../6e38571d-...glb` Byte Integrity & GLB v2** | `HTTP 200`, `1,996,720` bytes, khớp 100% byte-for-byte (`sha256: d818869938141dcc`) với `assets/f-ville-3/f-ville-3-real.glb`; header `magic=glTF`, `version=2`, `declared_len == actual_len == 1996720` | **PASS** |
| **`HEAD /models/pochacco-avatar.glb`** | `HTTP/2 200`, `content-type: model/gltf-binary`, `content-length: 485880` (`474.5 KB`) | **PASS** |
| **SSR Viewer `GET /locations/f-ville-3-hoa-lac`** | `HTTP 200 OK` (`9,098` bytes HTML) | **PASS** |

### 4.3. Danh sách Node xác nhận trong `f-ville-3-real.glb` tải về từ `/storage/`
Tổng cộng **25 nodes**, **11 meshes**, **21 materials**:

- **Spawn Point (`1`):**
  - `SPAWN_POINT` (`[86.0, 1.7, 0.0]`)
- **Colliders (`4`):**
  - `COLLIDER_Ground`
  - `COLLIDER_Walls`
  - `COLLIDER_Stairs`
  - `COLLIDER_Boundary`
- **Interact Points — Sảnh G-L-O-B-A-L (`5`):**
  - `INTERACT_lobby_g` (`[52.0, 1.5, 0.0]`)
  - `INTERACT_auditorium_o` (`[32.43, 1.5, -35.39]`)
  - `INTERACT_lounge_b` (`[-17.22, 1.5, -41.57]`)
  - `INTERACT_reception_a` (`[-45.11, 1.5, 16.42]`)
  - `INTERACT_amenities_l` (`[15.39, 1.5, 42.29]`)
- **Interact Points — Nội thất & Khu vui chơi (`5`):**
  - `INTERACT_meeting_1f` (`[-24.5, 1.5, -42.44]`)
  - `INTERACT_meeting_2f` (`[34.65, 6.5, -34.65]`)
  - `INTERACT_pantry_1f` (`[4.18, 1.5, -47.82]`)
  - `INTERACT_pantry_2f` (`[33.94, 6.5, 33.94]`)
  - `INTERACT_recreation_zone` (`[62.0, 1.5, 68.0]`)
- **Interact Points — Thang máy đa tầng `1F–4F` (`4`):**
  - `INTERACT_elevator_1F` (`[38.2, 1.5, 5.5]`)
  - `INTERACT_elevator_2F` (`[38.2, 6.5, 5.5]`)
  - `INTERACT_elevator_3F` (`[38.2, 10.5, 5.5]`)
  - `INTERACT_elevator_4F` (`[38.2, 14.5, 5.5]`)
- **Visual Architecture & Landscape Groups (`6`):**
  - `F_Ville_3_Campus_Landscape`, `F_Ville_3_Campus_Trees`, `F_Ville_3_Exterior_Structure`, `F_Ville_3_Vertical_Cores`, `F_Ville_3_Interior_Architecture`, `F_Ville_3_Interior_Furniture`

---

## 5. Link Quick Tunnel Trực tiếp

- **Trải nghiệm 3D F-Ville 3 Hòa Lạc (`/locations/f-ville-3-hoa-lac`):** https://purse-laura-enjoying-layer.trycloudflare.com/locations/f-ville-3-hoa-lac
- **3D Studio (`/studio`):** https://purse-laura-enjoying-layer.trycloudflare.com/studio
- **Explore Catalog (`/`):** https://purse-laura-enjoying-layer.trycloudflare.com/
- **Direct Public `.glb` F-Ville 3 Real:** https://purse-laura-enjoying-layer.trycloudflare.com/storage/cinema-assets/public/scenes/6e38571d-df86-4e03-9f7d-9f749d07c53e.glb
- **Pochacco Avatar `.glb`:** https://purse-laura-enjoying-layer.trycloudflare.com/models/pochacco-avatar.glb
- **API Readiness:** https://purse-laura-enjoying-layer.trycloudflare.com/api/v1/health/ready
