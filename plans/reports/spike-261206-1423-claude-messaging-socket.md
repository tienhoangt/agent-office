# Spike: kênh nhận tin của phiên Claude Code (messaging socket) trên Windows

Ngày 2026-12-06, máy này, Claude Code 2.1.337 (`C:\Users\Hoang\.local\bin\claude.exe`, bản native). Setting mặc định của chủ nhân: `~/.claude/settings.json` không đặt `defaultMode`, `crossSessionInbound` hay `dialogExpiry`.

## Kết quả

- **Địa chỉ:** hook nhận `CLAUDE_CODE_MESSAGING_SOCKET` ngay từ SessionStart, dạng `\\.\pipe\LOCAL\cc-msg-<32 hex>`. Đường dẫn có thêm thư mục `LOCAL\`, nên kiểm tra pipe chấp nhận `\\.\pipe\<tên>` và `\\.\pipe\LOCAL\<tên>` (tên chỉ gồm `[A-Za-z0-9._-]`, không phải toàn dấu chấm). `CLAUDE_CODE_MESSAGING_TOKEN` là 32 ký tự hex.
- **Format đúng** (lấy từ chuỗi hướng dẫn trong chính `claude.exe`, đã chạy thử): mỗi dòng một JSON, kết thúc bằng `\n`:
  1. `{"type":"auth","token":"<CLAUDE_CODE_MESSAGING_TOKEN>"}`
  2. `{"type":"user","message":{"role":"user","content":"<văn bản>"}}`

  Rồi đóng kết nối. Pipe không trả lời gì. Trên Windows dòng auth là bắt buộc.
- **Phiên bận** (`claude -p`, đang chạy tool): tin được đọc giữa hai lần gọi tool. Claude Code bắn `UserPromptSubmit` với prompt là văn bản tin (Claude thấy tin "từ một phiên Claude khác"), và câu trả lời cuối làm theo tin (PAPAYA/GUAVA/LYCHEE trong các lần chạy).
- **Phiên rảnh** (phiên tương tác trong cửa sổ riêng, chưa có lượt nào): tin mở một lượt mới; transcript có dòng `user` "Another Claude session sent a message:\n<văn bản>" và Claude trả lời KIWI.
- **Tiến trình không phải tiến trình con** (server office) gửi được: trên Windows, kết nối mở bằng token của phiên được coi là "own-child" (tài liệu chính thức: "On native Windows, that token is the only way Claude Code verifies an own-child message"), nên tin được giao ngay, không chờ duyệt, ở chế độ prompting mặc định.
- **`crossSessionInbound` / chế độ bypass:** chưa chạy được trên máy này. Lần chạy `claude -p --permission-mode bypassPermissions` bị bộ phân loại auto mode của phiên làm việc từ chối, và không tìm cách vòng qua. Theo tài liệu, tin có token own-child vẫn được giao khi không có `crossSessionInbound` nào áp dụng; một giá trị `hold`/`refuse` trong setting sẽ giữ hoặc bỏ tin. Office không đổi setting của chủ nhân. Nếu tin bị giữ, trang hiện `đã phát, chưa xác nhận` cho tới khi hết hạn 30 phút.

## Quyết định

- Socket chạy được, nên `/session/message` tới phiên đang mở đi qua socket trước; hộp thư hook là dự phòng khi chưa có địa chỉ hoặc ghi pipe lỗi.
- Ghi pipe thành công chỉ là `issued`. Tin thành `delivered` khi `UserPromptSubmit` của phiên mang mã `#id` của tin, hoặc khi transcript có mã đó (kể cả sau khi phiên đã rời đi).
- Không bao giờ gửi lại tự động qua socket (tránh trùng).

## Còn lại

- Chạy lại với một phiên ở chế độ bypass permissions trên máy thật, để xác nhận tin có token được giao (không bị giữ chờ duyệt).
