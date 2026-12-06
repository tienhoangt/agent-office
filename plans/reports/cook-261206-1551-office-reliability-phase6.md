# Cook: phase 6, hỗ trợ macOS và Linux

Plan: `plans/261206-0414-office-reliability-and-independent-sources/phase-06-macos-linux-support.md`. Phase để `in-progress`: phần chạy thật trên macOS còn chờ máy Mac.

## Thay đổi

- Thêm `lib/platform-process.js`:
  - liệt kê tiến trình, tìm `claude`, kiểm tra PID cùng thời điểm bắt đầu, `killTree`, kiểm tra địa chỉ kênh nhận tin;
  - Windows vẫn dùng CIM, Linux đọc `/proc`, macOS chạy `ps`.
- Thêm `lib/terminal-launch.js`:
  - chọn terminal cho Linux và macOS, có biến `CLAUDE_OFFICE_TERMINAL`;
  - terminal chạy một script `/bin/sh` cố định, script đọc rồi xóa file prompt, sau đó `exec` claude;
  - tìm chương trình `claude` trên Unix.
- `server.js`:
  - dùng hai lib trên thay cho các nhánh chỉ có trên Windows;
  - bật `SOCKET_ON` trên mọi OS;
  - trên Linux, `underAllowedRoot` phân biệt chữ hoa và chữ thường.
- `hooks/send-event.cjs`: dò PID qua lib mới, nhận Unix socket của chính người dùng.
- `lib/agy-watch.js`: trên Unix, lấy danh sách tiến trình `agy` qua lib mới.
- Khóa resource mới `AgentOffice.Error.NoTerminal` và `AgentOffice.Error.BadTerminal`, có ở cả 3 locale.
- Tài liệu: bảng OS trong `README.md`, mục "macOS và Linux" trong `docs/hooks-setup.md`.
- Test mới: `test/platform-process.test.js`, `test/terminal-launch.test.js`.
- Sửa 3 test cũ có chủ ý: trên Unix, kênh nhận tin là Unix socket. Các test là `hook-auth`, `chat-inbox`, và `claude-launch` (chỉ chạy trên Windows).

## Kiểm

- Windows, `npm test`: 126 test, 121 qua, 5 bỏ qua, 0 lỗi. Đã gọi thật `findClaudePid`, `processInfo` và `processState` trên phiên Claude đang chạy, kết quả đúng.
- Linux (Docker `node:22`, user `node`): 126 test, 124 qua, 2 bỏ qua, 0 lỗi.
- Linux end-to-end với server thật trên cổng 4431 trong container:
  - mở phiên qua `x-terminal-emulator` giả: argv không chứa prompt, file prompt bị xóa;
  - hook không có `CLAUDE_PID` vẫn đi ngược `/proc` và tìm đúng PID;
  - tin chat đi qua Unix socket;
  - office thấy tiến trình `agy` giả;
  - nút đóng phiên kill được tiến trình;
  - kill -9 thì agent rời văn phòng sau khoảng 4 giây.
- Claude Code 2.1.337 thật trong container có tên tiến trình `claude`.
- Container và image đã xóa, Docker Desktop đã tắt.

## Quyết định

- Chạy `ps` hai lần (`comm` có thể chứa khoảng trắng).
- Linux đọc `/proc` trước, coi `USER_HZ` = 100.
- Chỉ gửi tín hiệu cho cả nhóm tiến trình khi claude đứng đầu nhóm.
- macOS và Linux không có thư mục gốc mặc định, phải đặt `CLAUDE_OFFICE_ROOTS`.
- Thư mục `agy` trên Unix tạm giả định giống Windows.

## Chờ máy thật

- macOS:
  - Terminal.app và iTerm qua `osascript`;
  - `ps` thật, kill theo nhóm;
  - socket với Claude Code thật;
  - thư mục của `agy`.
- Linux có desktop và tài khoản Claude:
  - mở terminal thật;
  - `CLAUDE_PID` và `CLAUDE_CODE_MESSAGING_SOCKET` của Claude Code thật.

## Lưu ý

- `npm test` (`node --test test/`) không chạy được trên Node 22: Node 22 không nhận thư mục làm tham số. Lỗi này có từ trước phase này. Trên Node 22, chạy `node --test test/*.test.js`.
- Phase song song cũng sửa `server.js` và các file locale (khóa `Error.*`), nên khi merge có thể đụng nhau ở vùng gần `checkLaunchDir`/`openSession`.
