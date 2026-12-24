# Hướng dẫn sử dụng Web — Cinema Geo 3D

Tài liệu này hướng dẫn chi tiết cách sử dụng nền tảng **Cinema Geo 3D** trên trình duyệt: từ tìm kiếm địa điểm, trải nghiệm khám phá không gian 3D chuẩn 1:1 (như khuôn viên **FPT F-Ville 3 Campus — Hòa Lạc**) đến việc tạo địa điểm mới, dựng 3D tự động bằng AI hoặc tải trực tiếp mô hình `.glb` lên hệ thống qua **Location Studio**.

---

## Phần 1: Yêu cầu trình duyệt & Truy cập hệ thống

### 1.1. Trình duyệt & thiết bị khuyến nghị
- **Trình duyệt hỗ trợ WebGL2 và Pointer Lock API:**
  - Google Chrome `115+` hoặc Microsoft Edge `115+` (khuyến nghị tốt nhất cho WebGL2 & hiệu năng khung hình).
  - Safari `16.4+` (macOS) hoặc Mozilla Firefox `115+`.
- **Thiết bị:** Máy tính (Windows/macOS/Linux) có bàn phím và chuột rời (hoặc trackpad) để xoay góc nhìn và điều khiển đi bộ mượt mà.
- **Phần cứng:** Bật tăng tốc phần cứng (**Hardware Acceleration**) trong cài đặt trình duyệt để khung hình 3D ổn định `60 fps`.

### 1.2. Cách truy cập
- Mở đường dẫn hệ thống (ví dụ đường dẫn HTTPS Quick Tunnel dạng `https://<subdomain>.trycloudflare.com` hoặc tên miền triển khai nội bộ).
- Trên thanh điều hướng phía trên cùng (`CINEMA GEO 3D`), bạn luôn có 2 mục chính:
  - **`Explore`** (`/`): Danh mục khám phá các địa điểm 3D đã có.
  - **`Studio`** (`/studio`): Khu vực tạo địa điểm, tải file `.glb` và khởi chạy tác vụ tái dựng 3D bằng AI.

---

## Phần 2: Khám phá danh mục địa điểm (Trang chủ `/`)

Trang **Explore Film Locations** (`/`) hiển thị toàn bộ các địa điểm 3D đang có trong hệ thống dưới dạng lưới thẻ trực quan.

1. **Tìm kiếm nhanh theo từ khóa:**
   - Nhập tên địa điểm, tên phim hoặc `slug` vào ô **`Search`** (ví dụ: `f-ville-3` hoặc `Hoa Lac`).
2. **Lọc theo tọa độ địa lý WGS84 (tùy chọn):**
   - Nhập đồng thời 3 trường **`Latitude`** (vĩ độ `-90` đến `90`), **`Longitude`** (kinh độ `-180` đến `180`) và **`Radius (meters)`** (bán kính tính bằng mét).
   - Nhấn nút **`Apply Filters`** để lọc danh sách theo khoảng cách thực tế trên PostGIS.
   - Nhấn **`Clear`** để xóa nhanh toàn bộ bộ lọc đang áp dụng.
3. **Mở trình xem không gian 3D:**
   - Mỗi thẻ địa điểm hiển thị ảnh đại diện (nếu có), mã quốc gia, tên địa điểm, mô tả và tọa độ WGS84.
   - Click trực tiếp vào thẻ (dòng **`View 3D →`**) để mở không gian 3D toàn màn hình tại `/locations/<slug>`.
4. **Phân trang & chuyển sang Studio:**
   - Dùng hai nút **`Previous`** / **`Next`** ở cuối trang khi danh mục có nhiều địa điểm.
   - Nhấn nút **`Open 3D Studio`** ở góc trên phải (hoặc mục **`Studio`** trên thanh menu) để chuyển sang trang quản lý tài nguyên 3D.

---

## Phần 3: Hướng dẫn trải nghiệm Không gian 3D (`/locations/<slug>`)

Khi mở một địa điểm (ví dụ `/locations/f-ville-3-hoa-lac`), trình xem 3D sẽ chiếm trọn cửa sổ trình duyệt (`100vw × 100vh`) và tải mô hình với thanh tiến trình `Loading 3D Scene`. Sau khi tải xong, nhân vật sẽ xuất hiện tại vị trí **`SPAWN_POINT`** (ví dụ đại lộ phía Tây Nam nhìn thẳng vào Sảnh chính G của F-Ville 3).

### 3.1. Bảng phím tắt & thao tác chuột đầy đủ

| Phím / Thao tác | Chức năng | Ghi chú |
| :--- | :--- | :--- |
| **Click chuột trái vào khung 3D** | Khóa chuột (**Pointer Lock**) & xoay góc nhìn | HUD góc trên phải chuyển từ `Click canvas to look around` sang `Mouse Locked · Esc to unlock`. |
| **`W` `A` `S` `D`** | Di chuyển Tiến / Trái / Lùi / Phải | Di chuyển theo hướng nhìn hiện tại của camera (tốc độ đi bộ `4.5 m/s`). |
| **Giữ `Shift` + `WASD`** | Chạy nhanh (**Sprint**) | Tăng tốc độ lên `8.5 m/s`; hệ thống va chạm vẫn chặn xuyên tường và nội thất. |
| **`Space`** | Nhảy (**Jump**) | Nhảy qua gờ thấp hoặc di chuyển linh hoạt ngoài sân vườn. |
| **`V`** | Chuyển góc nhìn **`1P`** ↔ **`3P`** | Hiển thị trạng thái `1P [V]` hoặc `3P [V]` trên HUD góc trên phải. |
| **`O`** *(hoặc nút `Overview [O]`)* | Bật / tắt chế độ **Bao quát toàn cảnh (`Overview`)** | Tự thoát khóa chuột để xoay/zoom/pan toàn bản đồ; nhấn lại để quay đúng vị trí cũ. |
| **`E`** | Tương tác (**Interact**) | Hoạt động khi hiện lời nhắc `Nhấn [E] để tương tác · <Tên điểm>`. |
| **`Esc`** | Mở khóa chuột / Đóng bảng tương tác | Thoát Pointer Lock để bấm nút trên HUD hoặc đóng hộp thoại đang mở (`Close [Esc]`). |

> Thanh nhắc phím tắt nhỏ luôn hiển thị ở mép dưới màn hình: `WASD Move · Shift Sprint · Space Jump · V 1P/3P · O Overview · E Interact · Esc Unlock`.

---

### 3.2. Hướng dẫn chuyển đổi 3 chế độ góc nhìn

Trình xem hỗ trợ 3 chế độ góc nhìn phục vụ từng nhu cầu tham quan:

1. **Góc nhìn thứ nhất (`1P` — mặc định):**
   - Camera đặt ở tầm mắt người thực (`1.6m`), ẩn hình khối nhân vật để tầm nhìn thoáng nhất.
   - Phù hợp khi đi sâu vào từng khoang nội thất (văn phòng, phòng họp VIP, sảnh lễ tân, hội trường, khu vệ sinh WC, Canteen).
2. **Góc nhìn thứ ba (`3P` — nhấn phím `V`):**
   - Camera lùi ra sau lưng nhân vật (`3.5m`) và tự co gần khi gặp tường để không bị che khuất.
   - Hiển thị nhân vật **Pochacco** với chuyển động hoạt ảnh tự động khớp theo tốc độ di chuyển: đứng yên (**`Idle`**), đi bộ (**`Walk`**) và giữ `Shift` chạy nhanh (**`Run`**).
3. **Góc nhìn bao quát toàn cảnh (`Overview` — nhấn phím `O` hoặc bấm nút `Overview [O]` trên HUD góc trên phải):**
   - Tự động thoát Pointer Lock, ẩn tâm ngắm và đưa camera lên góc cao bao quát toàn bộ khối kiến trúc 4 tầng giật cấp mái xanh và **Sân trong L**.
   - Trạng thái trên HUD đổi thành `Aerial Orbit · Drag to rotate, Scroll to zoom` và nút chuyển đổi hiển thị **`Walk [O]`**.
   - **Thao tác chuột trong chế độ `Overview`:**
     - **Kéo chuột trái:** Xoay quỹ đạo quan sát 360° quanh công trình.
     - **Cuộn con lăn chuột:** Phóng to / thu nhỏ (zoom).
     - **Kéo chuột phải:** Di chuyển mặt phẳng quan sát (pan).
     - Camera được giới hạn không chui xuống dưới mặt đất (`Y >= 1m`).
   - **Quay lại đi bộ:** Nhấn lại phím **`O`** (hoặc bấm nút **`Walk [O]`**). Hệ thống sẽ khôi phục **chính xác vị trí, hướng nhìn và chế độ `1P`/`3P`** của bạn trước khi mở `Overview` (không bị đưa ngược về điểm xuất phát ban đầu).

---

### 3.3. Di chuyển đa tầng & Tương tác môi trường `[E]`

#### Leo cầu thang bộ liên tầng (`1F` – `4F`)
- Trong các bản đồ nhiều tầng như **F-Ville 3**, hệ thống cầu thang bộ nối liền các tầng `1F (0.0m) -> 2F (+3.9m) -> 3F (+7.8m) -> 4F (+11.7m)` có lỗ thông tầng thoáng đầu và mặt dốc va chạm mượt.
- Bạn chỉ cần đi thẳng bằng phím `WASD` (hoặc giữ `Shift`) lên hoặc xuống các bậc thang giữa các tầng mà không cần nhảy.

#### Sử dụng thang máy chuyển tầng (`INTERACT_elevator_*`)
1. Di chuyển lại gần cụm cửa thang máy trong vòng **`2.5m`** (hoặc hướng tâm ngắm giữa màn hình vào biển thang máy).
2. Khi lời nhắc **`Nhấn [E] để tương tác · Elevator ...`** xuất hiện ở phía dưới màn hình, nhấn phím **`E`**.
3. Chuột sẽ tự mở khóa và hộp thoại **`Elevator Floor Selector (1F–4F)`** hiện ra với 4 nút tầng **`1F`**, **`2F`**, **`3F`**, **`4F`** (tầng bạn đang đứng có nhãn **`Current`**).
4. Click chọn tầng muốn đến để dịch chuyển tức thì sang sảnh thang máy tầng đó (hoặc bấm **`Close [Esc]`** / phím `Esc` để đóng).

#### Khám phá điểm nhấn & Dịch chuyển nhanh (**Fast Travel**)
1. Khi đến gần các điểm nhấn kiến trúc (ví dụ tại F-Ville 3: **Sảnh chính G**, **Sảnh L & Amenities**, **Sảnh O & Hội trường**, **Sảnh B & VIP Lounge / Co-working**, **Sảnh A lễ tân & SSC**, **Phòng họp 1F/2F**, **Pantry 1F/2F**, **Canteen 4F**, **Sân trong L**, **Khu thể thao ngoài trời**), lời nhắc **`Nhấn [E] để tương tác`** sẽ xuất hiện.
2. Nhấn **`E`** để xem tên khu vực, mã node, tọa độ `XYZ` và danh sách **`Fast Travel`** liệt kê toàn bộ các điểm tương tác trong bản đồ.
3. Click vào bất kỳ điểm nào trong danh sách **Fast Travel** để dịch chuyển nhanh đến vị trí đó mà không cần đi bộ đường dài.

---

### 3.4. Cơ chế tự động đưa về điểm xuất phát (Auto-Respawn)
- Nếu trong quá trình nhảy hoặc di chuyển bạn vô tình rơi xuống dưới mức cho phép (`Y < -5m`) hoặc vượt ra ngoài đường biên khuôn viên (`XZ`), hệ thống sẽ **tự động đưa nhân vật về `SPAWN_POINT`**, đặt lại vận tốc về `0` và hiện thông báo màu hổ phách ở đầu màn hình trong `3` giây:
  - *"Bạn đã rơi ra khỏi bản đồ — đã đưa về điểm xuất phát"* (nếu rơi quá độ sâu tối thiểu), hoặc
  - *"Bạn đã ra ngoài khu vực cho phép — đã đưa về điểm xuất phát"* (nếu vượt biên ngang).

---

### 3.5. Chuyển đổi phiên bản Scene & Quay lại trang chủ
- **Chuyển đổi phiên bản `.glb`:** Nếu địa điểm có từ 2 bản `.glb` đã xuất bản (`is_published = true`) trở lên, thanh tab tên các Scene sẽ xuất hiện ở góc trên bên phải HUD. Click vào tên từng tab để tải và chuyển đổi giữa các phiên bản mô hình của cùng một địa điểm.
- **Quay lại danh mục:** Nhấn `Esc` để thả chuột (nếu đang khóa chuột), sau đó click nút **`← Explore`** ở góc trên bên trái HUD.

---

## Phần 4: Hướng dẫn tạo địa điểm & tải lên bản đồ 3D trên Studio (`/studio`)

Mở **`Studio`** từ thanh menu trên cùng hoặc nút **`Open 3D Studio`** ở trang chủ. Giao diện **Location Studio** gồm 3 quy trình song song và bảng theo dõi hàng đợi ở phía dưới.

### 4.1. Workflow 01 — Tạo địa điểm mới (`Create Location`)
1. **`Slug *`** *(bắt buộc)*: Mã định danh xuất hiện trên URL (`/locations/<slug>`).
   - **Quy tắc bắt buộc:** Độ dài **`1–64` ký tự**, chỉ gồm chữ cái thường không dấu (`a-z`), chữ số (`0-9`) và dấu gạch ngang đơn (`-`) ngăn cách các từ; không bắt đầu hoặc kết thúc bằng dấu `-` (ví dụ hợp lệ: `f-ville-3-hoa-lac`, `shibuya-crossing`).
2. **`Location Name *`** *(bắt buộc)*: Tên hiển thị của địa điểm (tối đa `200` ký tự).
3. **`Latitude *` & `Longitude *`** *(bắt buộc)*: Tọa độ địa lý WGS84 (`Latitude` trong khoảng `-90..90`, `Longitude` trong khoảng `-180..180`).
4. **Các trường tùy chọn:**
   - **`Film Title`**: Tên phim hoặc dự án liên quan (tối đa `200` ký tự).
   - **`ISO Country`**: Mã quốc gia 2 chữ cái viết hoa (ví dụ `VN`, `JP`, `US`).
   - **`Thumbnail Path (optional)`**: Đường dẫn ảnh đại diện nội bộ hợp lệ dạng `/storage/...`.
   - **`Description`**: Mô tả chi tiết về địa điểm (tối đa `4.000` ký tự).
5. Nhấn **`Create Location`**. Khi thành công, địa điểm mới sẽ tự động được chọn sẵn cho Workflow 02 & 03, đồng thời hiện liên kết **`Open Viewer →`**.

---

### 4.2. Cách 1: Tái dựng 3D tự động qua AI Pipeline (`Workflow 03 — AI 3D Reconstruction`)
1. Chọn địa điểm đích tại mục **`Target Location *`**.
2. Chọn **`Input Mode`**:
   - **`JSON Prompt`:** Nhập mô tả chi tiết không gian cần dựng vào ô **`Reconstruction Prompt *`** (tối đa `4.000` ký tự).
   - **`Source Upload`:** Chọn tệp tư liệu nguồn (`.zip`, `.tar`, `.gz`, `.mp4`, `.mov`, `.jpg`, `.jpeg`, `.png`, `.glb`, `.bin` — tối đa **`100 MiB`**).
3. Nhấn **`Launch Reconstruction Job`** để đưa tác vụ vào hàng đợi bất đồng bộ.
4. **Theo dõi tiến độ tại bảng `Reconstruction Queue` bên dưới:**
   - Có thể lọc theo trạng thái: **`All`**, **`Queued`**, **`Processing`**, **`Completed`**, **`Failed`**.
   - Khi có job ở trạng thái `queued` hoặc `processing`, bảng tự động bật chế độ **`Live polling (3s)`** cập nhật liên tục (hoặc bấm **`Refresh`** để làm mới ngay).
   - Khi trạng thái chuyển sang **`completed`**, thẻ job hiển thị đầy đủ thông số mô hình sinh ra (`Triangles`, `Meshes`, `Nodes`, `Asset Size`, `Bounds`, `Format: GLB v2`) cùng nút **`Open 3D Viewer →`** để mở xem ngay.

---

### 4.3. Cách 2: Upload trực tiếp file `.glb` từ máy tính (`Workflow 02 — Upload .glb Scene`)
1. Chọn địa điểm đích ở mục **`Target Location *`**.
2. Nhập tên phiên bản mô hình ở mục **`Scene Title *`** (ví dụ: `F-Ville 3 Real 1:1 Architectural Model`).
3. Chọn file `.glb` tại mục **`GLB v2 Asset *`**:
   - **Yêu cầu định dạng:** Bắt buộc là file nhị phân **`glTF 2.0` (`.glb`)**, không rỗng, dung lượng tối đa **`100 MiB`** (`104.857.600` bytes). Trình duyệt sẽ kiểm tra phần mở rộng, dung lượng và header `glTF` v2 ngay trước khi tải lên.
   - **Khuyến nghị tối ưu:** Nén lưới hình học bằng **Draco** và nén ảnh bề mặt bằng **KTX2** để tải nhanh và mượt trên web.
   - **Khuyến nghị đặt tên node trong phần mềm 3D (Blender/Maya/3ds Max):**
     - `SPAWN_POINT`: Điểm xuất phát và hướng mặt ban đầu của người chơi.
     - `COLLIDER_*`: Khối va chạm ẩn (sàn, tường, cầu thang dốc `COLLIDER_Stairs`, ranh giới ngoài trời).
     - `NOCOL_*`: Vật thể trang trí muốn bỏ qua va chạm.
     - `INTERACT_*`: Điểm tương tác `[E]` và dịch chuyển nhanh (**Fast Travel**).
     - `INTERACT_elevator_1F` .. `INTERACT_elevator_4F`: Điểm thang máy kích hoạt bảng chọn tầng `1F–4F`.
4. **(Tùy chọn) `Scene Config JSON`:** Có thể bỏ trống; nếu nhập phải là JSON object hợp lệ (ví dụ cấu hình camera `keyframes`).
5. Giữ chọn checkbox **`Publish scene immediately to viewer`** để phiên bản này hiển thị ngay cho người xem.
6. Nhấn **`Upload .glb Scene`**. Sau khi tải lên thành công, bấm nút **`Open 3D Viewer →`** để mở trực tiếp mô hình vừa tải lên.

---

## Phần 5: Xử lý sự cố thường gặp (Troubleshooting)

| Sự cố | Nguyên nhân thường gặp | Cách khắc phục |
| :--- | :--- | :--- |
| **Click vào khung 3D nhưng không khóa được chuột (Pointer Lock)** | Đang ở chế độ `Overview`, đang mở hộp thoại `[E]`, hoặc trình duyệt chặn Pointer Lock do chưa có tương tác trực tiếp. | Nhấn **`O`** (hoặc nút **`Walk [O]`**) để trở về chế độ đi bộ; đóng hộp thoại bằng **`Esc`** rồi click chuột trái trực tiếp vào giữa khung 3D. Nếu dùng Safari/Firefox, kiểm tra không có tiện ích chặn chuột đang bật. |
| **Màn hình báo `3D Viewport Unavailable` hoặc màn hình đen / lag nặng** | Trình duyệt tắt tăng tốc phần cứng, thiếu WebGL2, hoặc GPU bị mất ngữ cảnh (**WebGL graphics context was lost**). | Bật **Hardware Acceleration** trong cài đặt trình duyệt, đóng bớt các tab dùng nhiều VRAM/3D khác, nhấn nút **`Retry Load`** hoặc tải lại trang (`F5`). |
| **Lỗi tạo địa điểm hoặc upload `.glb` trên Quick Tunnel (`403 Forbidden` / lỗi CORS)** | Nginx chặn yêu cầu `POST` từ tên miền `*.trycloudflare.com` khi cờ CORS dev/UAT đang tắt. | Kiểm tra file `.env` trên máy chủ đã đặt `CORS_ALLOW_TRYCLOUDFLARE_DEV=true` chưa, sau đó khởi động lại gateway: `docker compose up -d --force-recreate gateway`. |
| **Upload file `.glb` bị từ chối ngay tại trình duyệt** | File không đúng đuôi `.glb`, file rỗng, vượt quá `100 MiB`, hoặc thực chất là `.gltf` JSON/file đổi tên không có header `glTF 2.0`. | Xuất lại đúng định dạng **glTF Binary (`.glb`, version 2.0)** trong công cụ 3D, nén Draco/KTX2 để giảm dung lượng dưới `100 MiB` rồi tải lên lại. |
| **Địa điểm báo `No Published 3D Scenes Yet`** | Địa điểm mới tạo chưa có file `.glb` nào được tải lên hoặc chưa đánh dấu xuất bản. | Nhấn nút **`Upload in Studio`**, tải file `.glb` lên ở Workflow 02 (nhớ tích **`Publish scene immediately to viewer`**) hoặc chạy Workflow 03 chờ job đạt trạng thái **`completed`**. |
| **Đường dẫn Quick Tunnel không mở được sau thời gian dài** | Phiên `cloudflared` Quick Tunnel tạm thời bị hết hạn hoặc đổi subdomain khi container khởi động lại. | Chạy `docker compose restart cloudflared` và lấy URL mới nhất bằng `./scripts/verify-tunnel.sh`. |
