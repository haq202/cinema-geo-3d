# Cinema Geo 3D (`cinema-geo-3d`)

> **Nền tảng trình diễn & khám phá không gian 3D kiến trúc và địa điểm thực tế chuẩn tỉ lệ 1:1 ngay trên trình duyệt Web** — kết hợp danh mục định vị địa lý PostGIS, 3D Studio upload/tái dựng tự động qua AI pipeline bất đồng bộ và trình xem 3D tương tác kiểu game (`1P`, `3P` cùng nhân vật **Pochacco**, và góc nhìn bao quát `Overview`).

👉 **Tài liệu dành cho người dùng cuối:** [**Hướng dẫn sử dụng Web chi tiết (`docs/USER_GUIDE.md`)**](docs/USER_GUIDE.md)
📐 **Đặc tả kỹ thuật hệ thống:** [**`SPEC.md`**](SPEC.md) · **Nghiệm thu mới nhất:** [**`docs/UAT_REPORT_P7_V2.md`**](docs/UAT_REPORT_P7_V2.md)

---

## 1. Tổng quan dự án

`cinema-geo-3d` được xây dựng nhằm số hóa và trình diễn các không gian thực tế (tòa nhà, khu phức hợp, bối cảnh phim) ở **tỉ lệ thực 1:1 (`1 unit = 1m`)** với trải nghiệm đi bộ trực quan trên WebGL2 mà không cần cài phần mềm chuyên dụng.

**Mô hình trình diễn tiêu biểu — Tổ hợp FPT F-Ville 3 Campus (Hòa Lạc):**
- Tái dựng chuẩn kích thước từ bộ tư liệu kiến trúc 43 bản vẽ/ảnh thực tế của TTT Architects ([`assets/f-ville-3/references/manifest.json`](assets/f-ville-3/references/manifest.json) & [`assets/f-ville-3/footprint.json`](assets/f-ville-3/footprint.json)).
- Quy mô khu đất `4,4 ha`, tổng diện tích sàn `46.240 m²`, thiết kế vòng uốn lượn hữu cơ 4 tầng giật cấp mái xanh (`1F: 7.500 m²`, `2F: 6.700 m²`, `3F: 5.300 m²`, `4F: Canteen 1.836 m²`) ôm trọn **Sân trong L** với đồi cỏ đồng tâm và tượng Vô Cực.
- Phân khu hành trình **G-L-O-B-A-L** (Sảnh chính G, Sảnh L & Guesthouse/Gym/Relax, Sảnh O & Hội trường `400 m²`, Sảnh B & VIP Lounge/Co-working, Sảnh A lễ tân & SSC, Canteen 4F, WC Nam/Nữ) kết nối bằng hệ thống cầu thang bộ thông tầng `1F–4F` (`0.0m -> 3.9m -> 7.8m -> 11.7m`) và cụm thang máy `INTERACT_elevator_1F..4F`.

---

## 2. Các tính năng chính (đến Phase 7)

### Danh mục Địa điểm (`/`) & 3D Studio (`/studio`)
- **Explore Catalog (`/`):** Duyệt danh sách địa điểm 3D, tìm kiếm theo tên địa điểm/tên phim/slug và lọc theo bán kính tọa độ WGS84 (`Latitude`, `Longitude`, `Radius (meters)`) được truy vấn trực tiếp trên PostGIS.
- **Tạo địa điểm (`Workflow 01`):** Đăng ký địa điểm mới với hợp đồng `slug` thống nhất toàn hệ thống (tối đa `64` ký tự, khớp `^[a-z0-9]+(?:-[a-z0-9]+)*$`) và tọa độ địa lý WGS84.
- **Upload trực tiếp `.glb` (`Workflow 02`):** Kiểm tra hợp lệ ngay tại trình duyệt (đuôi `.glb`, header `glTF 2.0`, dung lượng tối đa `100 MiB`), gửi qua `POST /api/v1/locations/{slug}/scenes`, hỗ trợ giải nén **Draco** và texture **KTX2**, cho phép xuất bản ngay lên trình xem 3D.
- **Tái dựng 3D tự động bằng AI (`Workflow 03`):** Gửi yêu cầu từ **JSON Prompt** hoặc **Source Upload** (tối đa `100 MiB`), xử lý bất đồng bộ qua hàng đợi Redis (`queued -> processing -> completed`), tự động cập nhật tiến độ mỗi `3s` kèm thống kê tam giác, mesh, node, kích thước và hộp bao 3D.

### Trình xem 3D Toàn màn hình kiểu Game (`/locations/<slug>`)
- **Khung hình `100vw × 100vh` tối giản:** Giao diện HUD gọn gàng (tâm ngắm, tên địa điểm, trạng thái camera, gợi ý phím tắt, chuyển đổi phiên bản scene nếu địa điểm có nhiều bản `.glb`), ánh sáng ban ngày chống chói (`ACESFilmicToneMapping`, bầu trời `#9ec5e6` kết hợp `FogExp2` dịu nhẹ, bóng đổ mềm `PCFSoftShadowMap` `2048×2048`, tắt hoàn toàn bloom gây lóa).
- **Điều khiển nhập vai:** Click vào màn hình để kích hoạt Pointer Lock xoay góc nhìn mượt bằng chuột (`Esc` để thả chuột), di chuyển `WASD`, chạy nhanh `Shift`, nhảy `Space`.
- **3 chế độ góc nhìn linh hoạt:**
  - **Góc nhìn thứ nhất (`1P`):** Nhập vai ở tầm mắt thực (`1.6m`) để tham quan từng khoang nội thất.
  - **Góc nhìn thứ ba (`3P` — phím `V`):** Điều khiển nhân vật **Pochacco** (`pochacco-avatar.glb`, cao `1.35m`) với chuyển tiếp mượt giữa 3 hoạt ảnh `Idle` / `Walk` / `Run` và camera bám sau chống xuyên tường.
  - **Góc nhìn bao quát toàn cảnh (`Overview` — phím `O` hoặc nút `Overview [O]` trên HUD):** Tự động thả Pointer Lock, chuyển sang `OrbitControls` góc cao để xoay, zoom, pan ngắm toàn bộ kiến trúc 4 tầng, mái xanh và sân trong (giới hạn `Y >= 1m`). Nhấn `O` lần nữa để quay lại đúng vị trí, hướng nhìn và chế độ `1P`/`3P` trước đó mà không reset về điểm xuất phát.
- **Va chạm chính xác & Di chuyển đa tầng:**
  - Xây dựng cây va chạm `three-mesh-bvh` gộp cả `COLLIDER_*` lẫn toàn bộ mesh rắn hiển thị (hỗ trợ cả `Mesh` và `InstancedMesh` theo world matrix, loại trừ `NOCOL_*`, `INTERACT_*`, `SPAWN_POINT` và avatar).
  - Capsule Collider (`height = 1.75m`, `radius = 0.35m`) chạy `>= 4` substeps/frame giúp chặn xuyên tường/nội thất kể cả khi giữ `Shift` chạy nhanh, đồng thời leo cầu thang mượt (`stepHeight = 0.35m`) qua các tầng `1F–4F`.
  - **Auto-Respawn:** Tự động đưa nhân vật về `SPAWN_POINT` kèm thông báo trên HUD nếu rơi xuống `Y < -5m` hoặc đi ra ngoài biên khuôn viên.
- **Tương tác môi trường `[E]`:** Hiển thị lời nhắc khi lại gần `<= 2.5m` (hoặc hướng tâm ngắm vào điểm `INTERACT_*`). Bấm `E` để mở bảng **Elevator Floor Selector (`1F`–`4F`)** tại cửa thang máy (`INTERACT_elevator_*`) hoặc bảng thông tin & **Fast Travel** dịch chuyển nhanh giữa các điểm nhấn trong bản đồ.

---

## 3. Kiến trúc hệ thống & Tech Stack

```mermaid
flowchart LR
    User["Trình duyệt WebGL2"] --> CF["cloudflared<br/>Quick Tunnel"]
    CF --> GW["gateway (Nginx)<br/>Single Entrypoint · Strict CORS"]

    subgraph Edge["cinema_edge (internal)"]
        GW -->|"/"| WEB["web<br/>Next.js 14 · Three.js · BVH"]
        GW -->|"/api/*"| API["api-server<br/>Rust · Axum · SQLx"]
    end

    subgraph Storage["cinema_storage (internal)"]
        GW -->|"/storage/*/public/*"| MINIO["minio (pgsty/minio @sha256)"]
        API --> MINIO
        WORKER["recon-worker<br/>Rust Async Worker"] --> MINIO
        INIT["minio-init (pgsty/mc @sha256)"] -. "bootstrap bucket & policies" .-> MINIO
    end

    subgraph Data["cinema_db (internal)"]
        API --> PG["postgres<br/>PostgreSQL 16 + PostGIS 3.4"]
        API --> REDIS["redis 7<br/>Job Queue"]
        WORKER --> PG
        WORKER --> REDIS
    end

    subgraph AI["cinema_ai (internal)"]
        WORKER --> PIPE["pipeline-ai<br/>Python 3.11 · FastAPI · trimesh"]
    end
```

### Danh sách Service trong [`docker-compose.yml`](docker-compose.yml)

| Service | Công nghệ / Image | Vai trò chính | Mạng nội bộ |
| :--- | :--- | :--- | :--- |
| `web` | Next.js 14 (App Router, standalone), TypeScript, Tailwind CSS, Three.js, `three-mesh-bvh`, Zustand | Giao diện Explore (`/`), Studio (`/studio`) và trình xem 3D toàn màn hình (`/locations/[slug]`). | `cinema_edge` |
| `api-server` | Rust 2021, Axum, SQLx, `aws-sdk-s3`, `redis`, `tower-http` | REST API không trạng thái (`/api/v1/health/*`, `/locations`, `/scenes`, `/jobs`), kiểm định `.glb` magic bytes & đẩy job vào Redis. | `cinema_db`, `cinema_storage`, `cinema_edge` |
| `recon-worker` | Rust 2021, Tokio, SQLx, `aws-sdk-s3`, `redis` | Worker nền lắng nghe hàng đợi `cinema:jobs:recon`, gọi `pipeline-ai`, lưu `.glb` lên MinIO và cập nhật metadata vào PostGIS. | `cinema_db`, `cinema_storage`, `cinema_ai` |
| `pipeline-ai` | Python 3.11+, FastAPI, `trimesh`, `pygltflib` | Dịch vụ AI tái dựng/sinh mô hình `.glb` v2 và trích xuất metadata hình học (sẵn sàng móc nối COLMAP/3DGS). | `cinema_ai` |
| `postgres` | `postgis/postgis:16-3.4` (`platform: linux/amd64`) | Lưu trữ danh mục địa điểm, tọa độ không gian PostGIS, danh sách scene và trạng thái job. | `cinema_db` |
| `redis` | `redis:7-alpine` (`appendonly yes`, auth bắt buộc) | Hàng đợi job bất đồng bộ giữa `api-server` và `recon-worker`. | `cinema_db` |
| `minio` | `pgsty/minio` ghim cố định `@sha256:...` | Lưu trữ đối tượng S3 tương thích cho file `.glb`, texture và tài nguyên tĩnh. | `cinema_storage` |
| `minio-init` | `pgsty/mc` ghim cố định `@sha256:...` | Khởi tạo bucket một lần: thiết lập quyền đọc công khai chỉ trong tiền tố `public/*` (cấm `ListBucket`) và tài khoản quyền tối thiểu `cinema-app-rw`. | `cinema_storage` |
| `gateway` | `nginx:alpine` + `envsubst` | Cổng vào duy nhất (`/` -> `web`, `/api/*` -> `api-server`, `/storage/*` -> `minio`), áp dụng rate limit, security headers và strict CORS. | `cinema_edge`, `cinema_storage` |
| `cloudflared` | `cloudflare/cloudflared:latest` (rootfs `read_only`) | Tạo HTTPS Quick Tunnel công khai trỏ thẳng vào `http://gateway:80` mà không mở bất kỳ port nào ra host. | `cinema_edge`, `cinema_egress` |

### Thiết kế bảo mật nổi bật
- **0 port nội bộ expose ra máy host:** Toàn bộ service dùng `expose` trên 4 mạng Docker `internal: true` (`cinema_db`, `cinema_storage`, `cinema_ai`, `cinema_edge`); chỉ duy nhất `cloudflared` có đường ra `cinema_egress`.
- **Strict CORS động qua `envsubst`:** [`infra/nginx/nginx.conf.template`](infra/nginx/nginx.conf.template) và [`infra/nginx/snippets/cors.conf`](infra/nginx/snippets/cors.conf) chỉ chấp nhận exact-match `CORS_ALLOWED_ORIGIN` (tuyệt đối không dùng wildcard `*`, trả về `403` cho origin lạ) và hỗ trợ cờ opt-in `CORS_ALLOW_TRYCLOUDFLARE_DEV=true` riêng cho môi trường dev/UAT.
- **Giới hạn payload & rate limit phân tầng:** Các route upload (`/api/v1/locations/<slug>/scenes`, `/api/v1/jobs`) cho phép tối đa `100m` với unbuffered streaming (`2r/s`), các API còn lại giới hạn `1m` (`20r/s`); `/storage/*` và `/assets/*` chỉ cho phép `GET/HEAD/OPTIONS` vào nhánh `<bucket>/public/*`, chặn các query liệt kê S3 (`list-type`, `prefix`, `acl`...) với `403`, đồng thời dùng `proxy_hide_header` tránh trùng lặp header.
- **Supply-chain & SQL an toàn:** Ảnh `pgsty/minio` và `pgsty/mc` được ghim bất biến theo `@sha256:...`; toàn bộ truy vấn DB dùng parameterized SQLx; file `.glb` được kiểm tra magic bytes ở cả client lẫn backend.

---

## 4. Cấu trúc thư mục repo

```text
cinema-geo-3d/
├── apps/
│   ├── api-server/          # REST API Rust/Axum, migrations SQLx (0001_init.sql), S3 & Redis services
│   └── web/                 # Next.js 14 App Router, Three.js engine (src/engine/), Viewer & Studio UI
├── crates/
│   ├── shared-models/       # DTO dùng chung, Job payload, hợp đồng slug (MAX_SLUG_LEN = 64)
│   ├── spatial-core/        # Toán học Bounding Box, kiểm định camera spline, tiện ích địa lý
│   └── asset-optimizer/     # Kiểm định header glTF/GLB v2, đếm tam giác & trích xuất BBox
├── workers/
│   └── recon-worker/        # Rust async worker xử lý hàng đợi tái dựng 3D từ Redis
├── pipeline-ai/             # FastAPI AI reconstruction pipeline sinh .glb & metadata
├── infra/
│   └── nginx/               # nginx.conf.template, conf.d/default.conf, snippets/cors.conf
├── assets/
│   ├── avatar/              # Script generate_pochacco.mjs tạo avatar Pochacco (Idle/Walk/Run)
│   └── f-ville-3/           # footprint.json, fetch_references.py, references/manifest.json,
│                            # validate_footprint.py, generate_fville3_real.py, verify_fville3_real.py, f-ville-3-real.glb
├── scripts/
│   ├── verify-tunnel.sh     # Tự động trích URL Quick Tunnel & kiểm tra health/CORS/storage
│   ├── e2e-smoke.sh         # Kiểm thử luồng E2E từ tạo địa điểm -> job -> tải .glb -> mở viewer
│   ├── test-e2e-scripts.sh  # Bộ kiểm thử bảo mật & cấu hình Docker/Nginx/CORS (80 assertions)
│   └── run-sdlc.sh          # Trình điều phối vòng lặp Coder -> Reviewer -> CI Gate -> Merge
├── docs/                    # USER_GUIDE.md, WORKFLOW_GUIDE.md, các báo cáo UAT Phase 6 & 7
├── .tasks/                  # Đặc tả từng task theo phase (P1-INFRA -> P7-CR: TASK-001..TASK-046)
├── .agents/                 # Prompt và workflow cho Spec-Driven Bounded Agentic SDLC
├── docker-compose.yml       # Khởi chạy toàn bộ 10 container với healthcheck & mạng nội bộ
├── .env.example             # Mẫu biến môi trường (copy sang .env trước khi chạy)
└── SPEC.md                  # Đặc tả kiến trúc & phạm vi toàn bộ các phase
```

---

## 5. Hướng dẫn Cài đặt & Khởi chạy nhanh (Quick Start)

### Yêu cầu hệ thống
- Docker Engine & Docker Compose v2 (`docker compose version`)
- (Tùy chọn khi phát triển local) Node.js `20+`, Rust toolchain (`stable`), Python `3.11+`

### Bước 1: Cấu hình biến môi trường `.env`
Sao chép tệp mẫu [`.env.example`](.env.example) thành `.env` và thay toàn bộ các giá trị `CHANGE_ME_*` bằng mật khẩu/khóa mạnh của bạn (tuyệt đối không commit `.env`):

```bash
cp .env.example .env
```

> **Lưu ý quan trọng khi kiểm thử trên Quick Tunnel (`dev/UAT`):**
> Để trình duyệt gửi được yêu cầu `POST` (tạo địa điểm, upload `.glb`, khởi chạy AI job tại `/studio`) thông qua tên miền tạm `https://<random>.trycloudflare.com`, hãy đặt dòng sau trong `.env`:
> ```env
> CORS_ALLOW_TRYCLOUDFLARE_DEV=true
> ```
> Trên môi trường production thực tế, giữ `CORS_ALLOW_TRYCLOUDFLARE_DEV=false` và đặt `CORS_ALLOWED_ORIGIN` khớp chính xác với tên miền chính thức của bạn.

### Bước 2: Khởi chạy toàn bộ hệ thống
```bash
docker compose up --build -d
```

Kiểm tra trạng thái các container (tất cả dịch vụ chạy liên tục ở trạng thái `healthy`, `minio-init` kết thúc với `Exited (0)`):
```bash
docker compose ps
```

### Bước 3: Lấy URL Quick Tunnel để truy cập trên trình duyệt
Chạy script kiểm tra tự động hoặc đọc log của `cloudflared`:
```bash
./scripts/verify-tunnel.sh
# Hoặc xem trực tiếp log:
docker compose logs cloudflared | grep -oE 'https://[a-z0-9-]+\.trycloudflare\.com' | tail -n 1
```

Mở URL hiển thị trên trình duyệt để vào trang chủ Explore (`/`), mở Studio (`/studio`) hoặc xem trực tiếp không gian 3D mẫu tại `/locations/f-ville-3-hoa-lac`.

---

## 6. Quy ước tạo tài nguyên 3D (`.glb`)

Để mô hình `.glb` hoạt động đầy đủ tính năng đi bộ, chống xuyên vật thể, leo cầu thang và tương tác `[E]` trong trình xem 3D, hãy xuất file theo chuẩn `glTF 2.0` binary (`.glb`) với các quy ước sau:

| Quy ước | Yêu cầu chi tiết |
| :--- | :--- |
| **Hệ trục & Tỉ lệ** | `+Y Up`, `-Z Forward`, tỉ lệ thực **`1 unit = 1m`**, dung lượng tối đa **`100 MiB`** (`104.857.600` bytes). Khuyến nghị nén hình học **Draco** và texture **KTX2**. |
| `SPAWN_POINT` | Node đánh dấu vị trí xuất phát và hướng nhìn ban đầu (`yaw`) của người chơi. Nếu vắng mặt, hệ thống dùng vị trí mặc định `(0, 1.75, 0)`. |
| `COLLIDER_*` | Các mesh va chạm chuyên dụng (ví dụ `COLLIDER_Ground`, `COLLIDER_Walls`, `COLLIDER_Stairs`, `COLLIDER_Boundary`). Hệ thống tự động **ẩn khi render** và gộp chung với các mesh rắn hiển thị vào cây `MeshBVH`. |
| `NOCOL_*` | Tiền tố đặt cho các vật thể trang trí mảnh/xuyên qua được (cờ, dây đèn, kính mở...) để loại trừ khỏi cây va chạm BVH. |
| `INTERACT_*` | Node đánh dấu điểm tương tác & dịch chuyển nhanh (**Fast Travel**). Khi người chơi đứng trong bán kính `2.5m` hoặc hướng tâm ngắm vào, HUD hiện gợi ý nhấn `[E]` (ví dụ `INTERACT_lobby_g`, `INTERACT_canteen_4f`, `INTERACT_courtyard_l`). |
| `INTERACT_elevator_*` | Node tương tác thang máy theo tầng (ví dụ `INTERACT_elevator_1F` đến `INTERACT_elevator_4F`). Khi nhấn `[E]`, HUD tự động mở bảng chọn tầng **Elevator Floor Selector (`1F`–`4F`)** để dịch chuyển giữa các tầng. |

---

## 7. Kiểm thử & Quy trình phát triển

### Lệnh kiểm thử tiêu chuẩn

```bash
# 1. Frontend unit tests (Vitest) & Next.js production build
cd apps/web && npm test && npm run build

# 2. Rust workspace format, clippy & unit tests (crates, api-server, recon-worker)
SQLX_OFFLINE=true cargo test --workspace

# 3. AI pipeline unit tests (pytest)
cd pipeline-ai && pytest

# 4. Bộ test bảo mật & cấu hình Nginx/Docker/CORS (80 assertions)
./scripts/test-e2e-scripts.sh

# 5. Kiểm tra footprint & mô hình 3D F-Ville 3
python3 assets/f-ville-3/validate_footprint.py

# 6. Kiểm tra Quick Tunnel & luồng E2E live stack (khi docker compose đang chạy)
./scripts/verify-tunnel.sh
./scripts/e2e-smoke.sh
```

### Quy trình Spec-Driven Bounded Agentic SDLC
Dự án vận hành theo quy trình phát triển có kiểm soát dựa trên đặc tả (chi tiết tại [`docs/WORKFLOW_GUIDE.md`](docs/WORKFLOW_GUIDE.md)):

1. **Đặc tả ([`SPEC.md`](SPEC.md)):** Mọi yêu cầu kỹ thuật và ràng buộc bảo mật được chuẩn hóa theo từng phase (`P1-INFRA` -> `P7-CR`).
2. **Tách Task (`.tasks/`):** Planner tách từng hạng mục độc lập (`TASK-001.md` – `TASK-046.md`) gắn trực tiếp với GitHub Issue và Acceptance Criteria rõ ràng.
3. **Thực thi & Review khép kín ([`scripts/run-sdlc.sh`](scripts/run-sdlc.sh)):** Tự động chạy vòng lặp Coder -> Reviewer (tối đa 3 vòng, có cổng xác nhận HITL cho các thay đổi bảo mật).
4. **Cổng CI tất định (`.github/workflows/ci.yml`):** Mọi Pull Request vào `main` đều phải vượt qua đồng thời 3 job (`rust-check`, `web-check`, `python-check`) và `Deterministic Gate` trước khi squash-merge.

---

## 8. Liên kết tài liệu

- 📘 [**Hướng dẫn sử dụng Web cho người dùng cuối (`docs/USER_GUIDE.md`)**](docs/USER_GUIDE.md) — hướng dẫn chi tiết từng bước khám phá bản đồ 3D, phím tắt, 3 góc nhìn, thang máy và tải lên mô hình trên Studio.
- 📐 [**Đặc tả kỹ thuật (`SPEC.md`)**](SPEC.md) — kiến trúc tổng thể, hợp đồng API/slug và trạng thái hoàn thành các phase.
- 🛠️ [**Hướng dẫn quy trình SDLC (`docs/WORKFLOW_GUIDE.md`)**](docs/WORKFLOW_GUIDE.md) — cách vận hành vòng lặp Planner / Coder / Reviewer.
- ✅ [**Báo cáo nghiệm thu Phase 7 V2 (`docs/UAT_REPORT_P7_V2.md`)**](docs/UAT_REPORT_P7_V2.md) — kết quả kiểm thử toàn hệ thống và xác nhận mô hình F-Ville 3 thực tế.
