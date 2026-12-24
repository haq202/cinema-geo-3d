---
description: "Gemini Neon High - Review git diff, tao PR va auto-merge qua GitHub MCP"
---
Thực hiện tuần tự 2 giai đoạn sau cho task được chỉ định (repo `haq202/cinema-geo-3d`):

## Giai đoạn 1: Audit Diff
- Tuân thủ @.agents/prompts/neon-reviewer.md.
- Chạy `git diff main...HEAD`, kiểm tra Security & Scalability so với file task và @SPEC.md.
- In ra kết quả JSON theo đúng schema (`status`, `severity`, `hitl_required`, `comments`).

## Giai đoạn 2: Thực thi hành động (KHÔNG dừng lại sau khi in JSON)
- **Nếu `status: "REQUEST_CHANGES"`:** Dừng lại, giữ nguyên nhánh để chuyển lại cho Gemini 4 Hydrogen sửa (quá 3 vòng thì đánh dấu `BLOCKED`).
- **Nếu `status: "APPROVE"`:**
  1. Kiểm tra xem nhánh hiện tại đã có PR mở vào `main` chưa (dùng `github/list_pull_requests`). Nếu chưa có: chạy `git push -u origin HEAD` rồi gọi `github/create_pull_request`.
  2. **Security HITL Gate:** Nếu `hitl_required: true` hoặc diff chạm vào `docker-compose.yml`, `infra/nginx/**`, `**/migrations/**`, `.env*` $\rightarrow$ **DỪNG LẠI** và hỏi tôi xác nhận trước khi merge.
  3. **Auto-Merge:** Nếu `hitl_required: false`, kiểm tra CI `Deterministic Gate` đã xanh rồi lập tức gọi `github/merge_pull_request` (`merge_method: "squash"`) để merge vào `main`.
  4. Sau khi merge thành công, chạy `git checkout main && git pull origin main` để sẵn sàng cho task tiếp theo.
