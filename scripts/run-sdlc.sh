#!/usr/bin/env bash
set -euo pipefail

TASK_FILE="${1:-}"
if [[ -z "$TASK_FILE" || ! -f "$TASK_FILE" ]]; then
  echo "Usage: ./scripts/run-sdlc.sh .tasks/.../TASK-XXX.md"
  exit 1
fi

if ! command -v gh >/dev/null 2>&1; then
  echo "❌ Cần cài GitHub CLI để tự động chờ CI & merge: brew install gh && gh auth login"
  exit 1
fi

CODER_MODEL="${CODER_MODEL:-gemini-4-hydrogen}"
CODER_EFFORT="${CODER_EFFORT:-medium}"
REVIEWER_MODEL="${REVIEWER_MODEL:-gemini-4-neon}"
REVIEWER_EFFORT="${REVIEWER_EFFORT:-high}"
MAX_ROUNDS=3
FEEDBACK=""

for ROUND in $(seq 1 $MAX_ROUNDS); do
  echo "=========================================="
  echo "▶ ROUND $ROUND/$MAX_ROUNDS: CODING ($CODER_MODEL / effort: $CODER_EFFORT)"
  echo "=========================================="

  CODER_PROMPT="Đọc .agents/prompts/hydrogen-coder.md, SPEC.md và $TASK_FILE. Thực thi .agents/workflows/code-task.md."
  if [[ -n "$FEEDBACK" ]]; then
    CODER_PROMPT="$CODER_PROMPT Giữ nguyên nhánh hiện tại và CHỈ sửa các lỗi sau từ Reviewer (vòng $((ROUND-1))): $FEEDBACK"
  fi

  agy --model "$CODER_MODEL" --effort "$CODER_EFFORT" --print "$CODER_PROMPT"

  echo "=========================================="
  echo "▶ ROUND $ROUND/$MAX_ROUNDS: REVIEWING ($REVIEWER_MODEL / effort: $REVIEWER_EFFORT)"
  echo "=========================================="

  REVIEW_OUT=$(agy --model "$REVIEWER_MODEL" --effort "$REVIEWER_EFFORT" --print "Đọc .agents/prompts/neon-reviewer.md và $TASK_FILE. Thực thi .agents/workflows/review-task.md. Nếu APPROVE, chỉ cần push nhánh và tạo PR (không cần chờ CI hay merge, script sẽ tự xử lý).")
  echo "$REVIEW_OUT"

  if echo "$REVIEW_OUT" | grep -q '"status": *"APPROVE"'; then
    if echo "$REVIEW_OUT" | grep -q '"hitl_required": *true'; then
      echo "⚠️  SECURITY HITL GATE: Task đã APPROVE nhưng cần bạn xác nhận trước khi merge."
      read -rp "Gõ 'yes' để chờ CI xanh và squash-merge PR vào main: " CONFIRM
      if [[ "$CONFIRM" != "yes" ]]; then
        echo "🛑 Đã hủy merge theo yêu cầu. PR vẫn đang mở trên GitHub."
        exit 0
      fi
    fi

    echo "⏳ Đang chờ GitHub Actions (Deterministic Gate) báo xanh..."
    sleep 10
    if gh pr checks --watch --fail-fast; then
      echo "🚀 CI đã xanh! Đang squash-merge vào main..."
      gh pr merge --squash --delete-branch
      git checkout main && git pull origin main
      echo "✅ HOÀN TẤT $TASK_FILE!"
      exit 0
    else
      echo "❌ CI trên GitHub thất bại! Hãy kiểm tra log CI trên PR."
      exit 1
    fi
  fi

  echo "🔁 Reviewer yêu cầu sửa (REQUEST_CHANGES). Chuyển feedback về Coder..."
  FEEDBACK="$REVIEW_OUT"
done

echo "�� CIRCUIT BREAKER: Quá $MAX_ROUNDS vòng review không đạt. Đánh dấu BLOCKED và dừng lại!"
exit 1
