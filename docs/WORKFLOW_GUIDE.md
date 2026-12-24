# Hướng dẫn vận hành Spec-Driven Agentic SDLC (`cinema-geo-3d`)

Tài liệu này mô tả quy trình phát triển tự động bằng Antigravity (`agy`), kết hợp **Deterministic Gate (CI)**, **Circuit Breaker (tối đa 3 vòng)** và **Security HITL Gate**.

---

## 1. Cấu trúc Control Plane

| Thành phần | Đường dẫn | Vai trò |
| :--- | :--- | :--- |
| **Đặc tả gốc** | `SPEC.md` | Nguồn chân lý duy nhất (Single Source of Truth) về kiến trúc & contract. |
| **Danh sách Task** | `.tasks/<PHASE>/TASK-XXX.md` | Các task độc lập (tối đa ≤ 5 file/task) kèm Acceptance Criteria. |
| **System Prompts** | `.agents/prompts/` | `neon-planner.md`, `hydrogen-coder.md`, `neon-reviewer.md`. |
| **Chat Workflows** | `.agents/workflows/` | `plan-phase.md`, `code-task.md`, `review-task.md`, `fix-bug.md`. |
| **Orchestrator Script** | `scripts/run-sdlc.sh` | Script tự động luân phiên Coder ↔ Reviewer qua `agy` CLI. |
| **Deterministic Gate** | `.github/workflows/ci.yml` | CI bắt buộc trên GitHub (`cargo`, `tsc/eslint`, `pytest`). |

---

## 2. Phân bổ Model

| Vai trò | Model mặc định | Khi cần nâng / hạ cấp |
| :--- | :--- | :--- |
| **Planner (`/plan-phase`)** | `gemini-4-neon-high` | Giữ nguyên `high` (chỉ chạy 1 lần/Phase). |
| **Coder (`/code-task`)** | `gemini-4-hydrogen-medium` | Task Rust/3D phức tạp: `gemini-4-hydrogen-high`. |
| **Reviewer (`/review-task`)** | `gemini-4-neon-high` | Task bảo mật nhạy cảm: `gemini-4-neon-xhigh`.<br>Task nhỏ/UI: `gemini-4-neon-medium`. |

---

## 3. Quy trình thực thi chuẩn

### Bước 1: Đồng bộ `main` trước khi bắt đầu Phase/Task mới
```bash
cd ~/WorkSpace/github-repos/cinema-geo-3d
git checkout main && git pull origin main