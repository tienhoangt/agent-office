---
title: Red team toàn bộ ba plan AgentOffice
date: 2026-12-06
summary: "8 reviewer red team plan độ tin cậy, giao diện, phase 7-8; áp dụng 61 phát hiện sau gộp; chốt launcher, thư mục đồ đạc, phạm vi nhập"
---

# Red team toàn bộ ba plan AgentOffice

## What happened
Red team cho phase 7 (10 phát hiện), phase 8 mới (13), plan độ tin cậy (20) và plan giao diện (18), sau khi gộp trùng. Tất cả được chấp nhận và áp dụng; ba plan đều qua `ak plan validate`.

## Decision
- Token socket nhắn tin chỉ gửi sau khi server chứng minh biết hook token.
- `claude.cmd` được giải ra `node` + `cli.js`; giữ launcher hiện có (cmd chỉ thấy tiêu đề cố định và base64, prompt đọc từ file).
- Mô hình đe dọa: máy một người dùng.
- Thư mục đồ đạc theo tên bộ tự do; nhập giao diện có `scope: assets`.
- Hợp đồng chung: `lib/hook-manifest.js` tạo ở plan độ tin cậy phase 1; `lib/session-key.js` export `isSessionKey`/`parseSessionKey`, `provider` gồm claude|gemini|agy|codex|workflow.

## Next steps
Bắt đầu `/ak-cook` từ plan độ tin cậy phase 1. Còn các điểm cần thử thật khi làm: shell Claude Code dùng cho hook trên Windows, đường managed settings, schtasks ONLOGON có cần quyền admin.

> Historical work record — not durable authority. Prefer docs/specs/ADRs for current decisions.
