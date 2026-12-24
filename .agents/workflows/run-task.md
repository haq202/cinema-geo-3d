---
description: Chạy trọn quy trình SDD (Gemini 4 Hydrogen -> Local Gate -> Gemini Neon High -> GitHub PR -> HITL Gate) cho 1 task
---
Thực thi @.agents/antigravity-workflow.yaml cho task được chỉ định:
1. [Coder - Gemini 4 Hydrogen] Đọc @.agents/prompts/hydrogen-coder.md và @SPEC.md. Tạo nhánh `feat/<task-id>` từ `main`, viết code + test đạt đủ Acceptance Criteria.
2. [Deterministic Gate] Chạy kiểm tra local (`cargo check/test`, `tsc --noEmit`, `npm run lint`, `pytest` tùy module). Tự sửa toàn bộ lỗi biên dịch/test trước khi gọi Reviewer.
3. [Reviewer - Gemini Neon High] Đọc @.agents/prompts/neon-reviewer.md và CHỈ review `git diff`. Trả về đúng JSON schema.
   - Nếu `REQUEST_CHANGES`: trả về Gemini 4 Hydrogen sửa (tối đa 3 vòng; vượt 3 vòng thì DỪNG và báo `BLOCKED`).
   - Nếu `APPROVE`: push nhánh, dùng GitHub MCP tạo PR vào `main` và đợi CI `Deterministic Gate` xanh.
4. [Security HITL Gate] Nếu diff chạm vùng nhạy cảm (`docker-compose.yml`, `infra/nginx/**`, `migrations`, `.env*`) hoặc `hitl_required: true`: DỪNG LẠI xin tôi xác nhận trước khi merge. Ngược lại, dùng GitHub MCP auto-merge vào `main`.
