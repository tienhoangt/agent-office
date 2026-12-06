---
title: Cook ba plan AgentOffice song song bằng worktree
date: 2026-12-06
summary: "Gộp toàn bộ phase còn lại của ba plan (trừ Codex) qua worktree song song, cộng theme kiếm hiệp; 299 test qua"
---

# Cook ba plan AgentOffice song song bằng worktree

## Chuyện gì đã xảy ra
- Làm hết các phase còn lại của ba plan (độ tin cậy 1-6, giao diện 1-6, mở rộng 1-4, 6-8; Codex hoãn). Mỗi phase chạy trong một git worktree riêng với cổng test riêng (4410/4420/4430/4440), gộp `--no-ff` vào main, chạy toàn bộ test rồi push lên tienhoangt/agent-office.
- Xung đột gộp chủ yếu ở README, file locale, `server.js` (hai nhánh cùng thêm hàm `searchSessions`, đổi tên bản của phần tìm kiếm thành `searchIndexedSessions`) và danh sách file của test i18n.
- Scratchpad dùng chung làm hai agent ghi đè script trùng tên (`add-keys.py`); từ đó mỗi agent dùng thư mục con riêng và tự kiểm `git diff`.
- Node 22 không còn nhận thư mục làm đối số `--test`: `npm test` chuyển sang glob `"test/*.test.js"`, engines `>=22`.
- Test chập chờn ở kho credential: cache chỉ so mtime nên hai lần ghi trong cùng một tick đọc dữ liệu cũ; giờ so mtime + size + inode.
- Tông sáng có màu pastel ghi cứng cho nền tối; chuyển sang biến theo tông (`--err-text`, `--ok-text`, `--hover`, `--term-bg`).

## Quyết định
- Bộ nhân vật là cả một dàn (`data/assets/characters/<bộ>/<nhân vật>/<tư thế>.png`); bộ đồ đạc và emote chọn nguyên bộ theo từng loại, thiếu slot thì dùng hình gốc.
- Theme kiếm hiệp ship trong repo: tông màu, sàn đá, bộ đồ đạc SVG tự vẽ, tên phòng môn phái, công tắc "Mặc định | Kiếm hiệp". Nhân vật và emote người dùng tự thả/nhập sau.

## Bước tiếp
- Kiểm tra cần máy/tài khoản thật: Jira, Google Chat, GitLab, máy Mac, máy thứ hai qua SSH/Tailscale, autostart, chạy setup bằng agent thật.
- Máy office thật: sao lưu `data/tasks.json`, `data/sources.json` trước khi cập nhật; cài ccusage ≥ 20.1; gộp lại hook rồi khởi động lại server.

> Historical work record — not durable authority. Prefer docs/specs/ADRs for current decisions.
