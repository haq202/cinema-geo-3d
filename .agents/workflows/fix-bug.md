---
description: Tạo GitHub Issue từ mô tả lỗi, checkout nhánh fix/issue-xxx và chạy vòng lặp sửa lỗi + review
---
1. Dùng GitHub MCP tạo Issue với nhãn `bug` mô tả lỗi được cung cấp.
2. Checkout nhánh `fix/issue-<id>` từ `main`.
3. Thực thi lại đúng vòng lặp Bước 1 đến Bước 4 trong @.agents/workflows/run-task.md để sửa lỗi, thêm regression test và tạo PR liên kết với Issue đó.
