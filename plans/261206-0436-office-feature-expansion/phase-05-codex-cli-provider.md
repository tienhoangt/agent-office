---
phase: 5
title: "Thêm Codex CLI làm provider"
status: todo  # [Red Team] hoãn: chủ nhân chưa dùng Codex (2026-12-06)
priority: P2
effort: "1.5-2d"
dependencies: [1, 2]
---

# Phase 5: Thêm Codex CLI làm provider

> **Hoãn (2026-12-06):** chủ nhân chưa dùng Codex. Chỉ bắt đầu phase này khi có một máy đã cài Codex để làm spike. Các sửa đổi từ red team vẫn được ghi sẵn bên dưới.

## Goal

Phiên Codex CLI hiện trên office như một điều phối loại `codex`, với trạng thái, tool đang chạy và subagent. Office dừng mềm được và chat được với phiên Codex qua cùng cơ chế dùng cho Claude.

## Context

Theo [research](../reports/researcher-261206-1134-codex-ccusage.md):

- **Codex có hook gần như giống Claude Code.**
  - Cấu hình ở `~/.codex/hooks.json`, `.codex/hooks.json`, hoặc `[hooks]` trong `config.toml`.
  - Các sự kiện gồm `SessionStart/End`, `UserPromptSubmit`, `Pre/PostToolUse`, `PermissionRequest`, `Stop`, `SubagentStart/Stop`, `Pre/PostCompact`, `Interrupt`.
  - Input có `session_id`, `transcript_path`, `cwd`, `hook_event_name`, `model`.
  - Output hỗ trợ `continue:false`, Stop `decision:block` + `reason`, và `additionalContext`.
- **Chủ nhân phải duyệt hook bằng `/hooks` trong Codex trước khi hook chạy.** Office không thể tự bật hook.
- Rollout nằm trong `$CODEX_HOME/sessions`. Format từng dòng và cấu trúc thư mục **chưa được kiểm chứng**, vì máy này không cài Codex.

Extension trace (từ plan độ tin cậy, phase 3): contract `upsertExternalSession` và object agent giữ nguyên. Đây là biến thể thứ hai có thật sau `agy`, nên đủ lý do làm một bảng ánh xạ sự kiện nhỏ. Vẫn không làm registry.

## Files

- Modify: `hooks/send-event.cjs`: nhận đối số `--provider codex` và gửi header `X-Office-Provider` (whitelist `claude|codex`); bổ sung whitelist output cho Codex (dạng giống Claude)
- Modify: `server.js`:
  - `sanitizeEvent` gắn `provider`; id phiên `claude:codex:<id>`, hoặc qua tiền tố máy của phase 6, dùng chung một hàm `sessionKey(provider, machine, id)`;
  - `transcriptPath` cho phép thêm `CODEX_SESSIONS_DIR` (mặc định `~/.codex/sessions`) khi provider là `codex`;
  - không chạy `findClaudePid` hay `scanTranscript` (format của Claude) cho Codex
- Create: `lib/codex-rollout.js`: đọc rollout tăng dần, lấy model, context và token; dựa trên kết quả spike
- Modify: `public/app.js`: `provider` → nhân vật mặc định (dùng `byProvider` của plan giao diện), nhãn "Codex"; ẩn các nút Kill và Mở lại
- Create: `docs/codex-setup.md`: mẫu `~/.codex/hooks.json` và bước duyệt `/hooks`
- Create: `test/codex-provider.test.js`

## Steps

1. **Spike, nửa ngày, trên máy có Codex.**
   - Cài hook trỏ tới `send-event.cjs --provider codex`. **[Red Team]** Raw payload chỉ được ghi vào một file trong thư mục tạm, dưới tên `codex-spike-<time>.jsonl`, và xóa sau khi viết xong báo cáo. Không ghi vào `/debug`, vì `/debug` không có token và payload chứa prompt cùng output của tool.
   - Đọc một file rollout thật và ghi lại format dòng, vị trí `token_count`, cấu trúc thư mục.
   - Kết quả ghi vào `plans/reports/`. Các bước dưới đây sửa theo kết quả này.
2. **Ánh xạ sự kiện:** tên sự kiện của Codex trùng với Claude đi thẳng vào `handleEvent`. `Interrupt` ánh xạ thành kết thúc lượt (giống `Stop`, nhưng không có câu "Xong task"). `Pre/PostCompact` và `Pre/PostModelRequest` chỉ ghi log.
3. **Định danh:** dùng `sessionKey` mà phase 2 đã làm (**[Red Team]** chuyển phần này sang phase 2). Id có dạng `codex@<machine>:<id>`.
4. **Model và token:** lấy `model` từ payload hook. Context và token lấy từ rollout (`TokenCountEvent.info.total_token_usage`, `model_context_window`) nếu spike xác nhận được, còn không thì để trống. Dữ liệu này cũng cấp cho phase 3 để gộp chi phí Codex theo `cwd`.
5. **Thao tác:**
   - **[Red Team]** Dừng mềm: Codex chỉ nhận `continue:false` ở SessionStart, UserPromptSubmit, Stop, SubagentStop và Pre/PostCompact, còn trên các sự kiện tool thì bỏ qua. Vì vậy với Codex, office trả `PreToolUse` → `permissionDecision: "deny"` kèm lý do "Dừng từ AgentOffice" cho mọi tool kế tiếp, cho tới khi có `Stop` hoặc `Interrupt`. Trạng thái "Đã dừng" chỉ được đặt khi `Stop` hoặc `Interrupt` thật sự đến. Đổi `STOPPABLE_EVENTS` thành bảng theo provider.
   - Spike phải xác nhận dạng `permissionDecision` của Codex trước khi code.
   - Chat: Codex không có socket nhận tin, nên dùng hộp thư qua hook (plan độ tin cậy, phase 4), giao ở PostToolUse hoặc Stop.
   - Không có Kill hay Mở lại cho Codex trong phase này.
6. **Tài liệu:** `docs/codex-setup.md` gồm mẫu `hooks.json` (đăng ký các sự kiện ở bước 2) và hướng dẫn duyệt bằng `/hooks`. Ghi chú phương án dự phòng là `notify`: chỉ có `agent-turn-complete`, không có token, và không dừng được phiên.

## Verification

- Test với payload mẫu từ spike:
  - phiên Codex tạo nhân vật `provider: codex`;
  - cùng `session_id` bên Claude và bên Codex là hai nhân vật khác nhau;
  - `transcript_path` ngoài `~/.codex/sessions` bị bỏ;
  - `X-Office-Provider` lạ bị từ chối;
  - output dừng mềm cho Codex có đúng dạng.
- Máy thật: chạy một phiên Codex sau khi đã duyệt `/hooks`. Nhân vật Codex xuất hiện, tool hiện đúng; dừng mềm có tác dụng; chat được giao ở lần gọi tool kế tiếp.

## Risk / Rollback

- Rủi ro: format hook của Codex thay đổi, vì đây là tính năng mới. `sanitizeEvent` chỉ đọc các field đã biết, nên phần lạ bị bỏ qua.
- Rủi ro: chủ nhân quên duyệt `/hooks`, nên office không thấy phiên Codex. `docs/codex-setup.md` ghi rõ bước này.
- Rollback: gỡ hook trong `~/.codex/hooks.json`. Phần code cho provider không ảnh hưởng tới Claude.
