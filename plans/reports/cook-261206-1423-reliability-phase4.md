# Cook: phase 4 (hộp thư chat qua hook cho phiên đang mở), plan office-reliability

Ngày 2026-12-06. Trạng thái phase: `in-progress` (chỉ còn hai mục kiểm chứng trên máy thật).

## Thay đổi

- `lib/hook-auth.js` (mới): ký request `req`/ts/nonce/sha256(body), ký reply `res`/nonce/sha256(body), chống phát lại (±30 s, trước lúc khởi động, nonce 60 s), kiểm tra pipe cục bộ `\\.\pipe\[LOCAL\]<tên>`.
- `hooks/send-event.cjs`: không gửi token thô; chỉ in output khi reply có chữ ký đúng; whitelist ba dạng theo tên sự kiện từ stdin; ack sau khi flush; gửi địa chỉ socket chỉ sau câu trả lời SessionStart đã ký có `socket: true`; 403 thì exit 1 + dòng stderr.
- `lib/session-inbox.js` (mới): hộp thư RAM, trạng thái hai pha, trả lại hàng, failed/expired/resume/reopened; câu bọc `(#id)` và hàm đọc mã.
- `server.js`: `/event`, `/event/socket`, `/event/ack` đã ký; giao tin ở PostToolUse/Stop; Map `messagingSockets`; ghi pipe; xác nhận socket qua UserPromptSubmit hoặc transcript; `/session/message` phân nhánh phiên mở/đã đóng/PID chết, `reopen`; `GET /session/inbox`; snapshot chỉ thêm số đếm và cờ; `CLAUDE_OFFICE_INBOX=0`, `CLAUDE_OFFICE_SOCKET=0`; lỗi thư mục kèm cách sửa.
- `lib/claude-launch.js` (mới): giải `claude.cmd` ra `bin\claude.exe` (shim npm hiện nay) hoặc `node.exe` + `cli.js` (shim cũ); launcher tách ra để test, không đổi hành vi.
- `lib/transcript-scan.js`: thu mã `#id` của tin trong dòng `user`.
- `public/app.js`: trạng thái tin trong chat, nút "Mở lại bằng --resume", ghi chú phiên rảnh, bỏ chặn "phiên bận" khi hộp thư bật. Đã giữ nguyên thay đổi i18n của controller.
- `docs/hooks-setup.md`, `lib/hook-manifest.js` (ghi chú), `scripts/simulate-events.cjs` (chú thích), ghi nhớ threat model code-reviewer.
- Test: 4 file mới; `test/hook-order.test.js` và `test/external-session.test.js` đổi sang request đã ký (hợp đồng `/event` đổi có chủ đích).

## Test

- `node --test test/session-inbox.test.js test/hook-auth.test.js test/claude-launch.test.js test/chat-inbox.test.js`: 33/33 qua.
- `npm test`: 68/68 qua.
- `node --check` cho mọi file JS đã sửa: qua.
- Trang qua server 4394: HTML và `app.js` trả 200, Edge headless không có lỗi console.

## Kiểm chứng máy thật

Xem phần "Kết quả khi làm" của phase và [báo cáo spike](spike-261206-1423-claude-messaging-socket.md). Đã chạy: (a) đường hook và đường socket khi phiên bận, (b) giao ở Stop, (c) phiên rảnh qua socket và qua hook, (e) đóng cứng phiên PID chưa biết → `cần mở lại` sau ~2 phút, khởi chạy `claude.cmd` đã giải qua `/session/new` thật với prompt chứa `"%&|<>^!`.

## Quyết định

- Pipe `\\.\pipe\LOCAL\<tên>` được chấp nhận (dạng Claude Code thật dùng).
- Giới hạn output hook 4200 ký tự (một tin 4000 + câu bọc).
- Tin socket `đã giao` theo UserPromptSubmit hoặc transcript; không giao lại qua socket.
- Thêm `test/chat-inbox.test.js` cho luồng server đầu-cuối.

## Còn chờ trên máy thật

- Spike phiên bypass permissions (lệnh bị bộ phân loại auto mode từ chối trong phiên này).
- (d) `--resume` phiên đã đóng: terminal mở đúng đối số nhưng chưa thấy câu trả lời trong transcript sau 60 s (có thể đang chờ hộp thoại); cần chủ nhân nhìn cửa sổ.

## Lưu ý

- Các phiên thử để lại transcript trong `~/.claude/projects/N--claude-office/` (48de7365…, 5aa170fd…, 9ecd26b4…, 2a5934e5…, f27124a3…, 2f1c4166…, 7e291c2d…, a51568fb… nếu có). Không xóa vì đây là dữ liệu của Claude Code; chủ nhân có thể xóa.
- Server ghi cảnh báo `DEP0190` từ đường ccusage qua npx (có từ trước, không thuộc phase này).
