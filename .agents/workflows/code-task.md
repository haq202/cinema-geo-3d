---
description: "Gemini 4 Hydrogen - Checkout branch, viet code + test va chay Deterministic Gate local"
---
Tuân thủ nghiêm ngặt @.agents/prompts/hydrogen-coder.md và @SPEC.md để thực thi task được chỉ định:

1. **Branching:**
   - Nếu là lần đầu làm task: checkout nhánh mới `feat/<task-id>` từ `main`.
   - Nếu đang sửa theo feedback `REQUEST_CHANGES` từ Gemini Neon High: giữ nguyên nhánh hiện tại và CHỈ sửa các lỗi được chỉ ra.
2. **Implementation & Tests:** Viết code và unit/integration tests đáp ứng đủ toàn bộ Acceptance Criteria trong file task.
3. **Deterministic Gate (Bắt buộc trước khi dừng):**
   - Rust: `cargo fmt --all -- --check && cargo clippy --workspace --all-targets -- -D warnings && cargo test --workspace`
   - Web (nếu có): `cd apps/web && npm run lint && npx tsc --noEmit`
   - Python (nếu có): `cd pipeline-ai && pytest`
   - Tự sửa toàn bộ lỗi biên dịch/test (tối đa 3 lần).
4. **Hoàn tất:** Commit toàn bộ thay đổi trên nhánh hiện tại (KHÔNG push, KHÔNG tự review, KHÔNG tạo PR) và thông báo đã sẵn sàng cho bước `/review-task`.
EOF
