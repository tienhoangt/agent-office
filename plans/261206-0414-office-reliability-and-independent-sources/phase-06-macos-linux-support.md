---
phase: 6
title: "Hỗ trợ macOS và Linux"
status: todo
priority: P2
effort: "2-3d"
dependencies: [3, 4]
---

# Phase 6: Hỗ trợ macOS và Linux

## Goal

Mọi tính năng đang chạy trên Windows cũng chạy trên macOS và Linux:
- mở terminal mới;
- tìm PID của `claude`, và cho agent rời bản đồ ngay khi terminal đóng;
- đóng phiên;
- chat qua kênh nhận tin của phiên;
- theo dõi agy chạy độc lập.

Hành vi trên Windows giữ nguyên.

## Context

Quyết định của chủ nhân (2026-12-06): làm thành một phase riêng, sau khi rà các chỗ phụ thuộc hệ điều hành. Hiện trạng:

| Chỗ | Hiện tại | Vị trí |
|---|---|---|
| Mở terminal (phiên mới, resume, giao việc) | chỉ có `cmd.exe` → Windows Terminal/PowerShell `-EncodedCommand` | `server.js` (`openTerminal`/`launch…`), `lib/claude-launch.js` |
| Dò PID khi thiếu `CLAUDE_PID` | đi ngược cây tiến trình bằng PowerShell CIM | `hooks/send-event.cjs` `claudePidByWalk`, `server.js` `findClaudePid` |
| Thông tin tiến trình trước khi kill hoặc mở lại | PowerShell `Get-CimInstance` | `server.js` `processInfo` / `claudeProcessState` |
| Kiểm tra tiến trình còn sống | `process.kill(pid, 0)`, đã chạy trên mọi OS | `lib/session-liveness.js` |
| Kênh nhận tin | chỉ nhận named pipe `\\.\pipe\...`; `SOCKET_ON` tắt khi không phải win32 | `server.js`, `hooks/send-event.cjs` |
| Liệt kê tiến trình agy | CIM; ngoài Windows chỉ có chế độ dự phòng theo lịch sử/thư mục (30 phút im lặng) | `lib/agy-watch.js` |
| ccusage qua npx | `shell: true` chỉ trên win32 | `server.js` |

## Files

- Create: `lib/platform-process.js`. Các hàm thuần cùng adapter theo OS:
  - liệt kê tiến trình (pid, ppid, tên, dòng lệnh, thời điểm bắt đầu);
  - đi ngược từ một pid tới tiến trình `claude`;
  - lấy thông tin một pid.
  - Windows giữ cách dùng CIM hiện có. macOS và Linux dùng `ps -A -o pid=,ppid=,lstart=,comm=,args=`. Linux có thể đọc `/proc` trước.
- Create: `lib/terminal-launch.js`, hoặc mở rộng `lib/claude-launch.js`. Mỗi OS dựng một lệnh mở terminal:
  - **macOS:** `osascript` mở Terminal.app. Nếu có iTerm và người dùng chọn nó thì dùng iTerm.
  - **Linux:** chọn theo thứ tự `$TERMINAL`, `x-terminal-emulator`, `gnome-terminal`, `konsole`, `kitty`, `alacritty`, `xterm`.
  - Prompt luôn được đọc từ file tạm, giống cách Windows đang làm. Prompt không bao giờ được nối vào chuỗi lệnh shell.
- Modify: `server.js`. Dùng hai lib trên thay cho các nhánh Windows. Bật `SOCKET_ON` trên mọi OS.
- Modify: `hooks/send-event.cjs`. Dò PID qua `lib/platform-process.js` (hoặc bản rút gọn không cần require server), và nhận Unix domain socket.
- Modify: `lib/agy-watch.js`. Liệt kê tiến trình agy bằng `ps` trên macOS và Linux.
- Modify: `README.md` (tiếng Anh). Thêm bảng hỗ trợ theo OS.
- Modify: `docs/hooks-setup.md`. Thêm ghi chú cho macOS và Linux.
- Create: `test/platform-process.test.js`, `test/terminal-launch.test.js`.

## Steps

1. **Khảo sát thật trước khi viết.**
   - Đọc tài liệu Claude Code hiện hành để xác nhận ba điều trên macOS/Linux:
     - hook có nhận `CLAUDE_PID` không;
     - `CLAUDE_CODE_MESSAGING_SOCKET` có dạng đường dẫn Unix socket không;
     - token đi kèm socket được dùng thế nào.
   - Xác nhận tên tiến trình của Claude Code trên macOS/Linux: `claude`, hoặc `node` kèm `cli.js`.
2. **Tách phần tiến trình sang `lib/platform-process.js`.**
   - Parser output `ps` là hàm thuần và có test bằng output mẫu của cả macOS lẫn Linux. Chú ý: `lstart` có khoảng trắng, `comm` bị cắt độ dài trên macOS, `args` có khoảng trắng.
   - Nhận diện `claude`: tên `claude`, hoặc `node`/`bun` mà `args` chứa `@anthropic-ai/claude-code`.
   - "Cùng tiến trình" so bằng cặp pid và thời điểm bắt đầu, giống `pidCreated` trên Windows. PID bị dùng lại không được phép làm kill nhầm tiến trình.
3. **Mở terminal.**
   - Lệnh mở terminal của từng OS được dựng thành một mảng argv và chạy bằng `spawn` với `shell: false`.
   - Script chạy trong terminal đọc prompt từ file tạm có quyền `0600`, xóa file sau khi đọc, rồi `exec` lệnh `claude` (hoặc `claude --resume <id>`) trong thư mục của phiên.
   - Kiểm tra thư mục phiên bằng `underAllowedRoot` như hiện tại.
   - Không tìm thấy terminal nào thì trả lỗi có khóa resource, kèm hướng dẫn đặt `$TERMINAL` hoặc `CLAUDE_OFFICE_TERMINAL`.
   - Thêm biến `CLAUDE_OFFICE_TERMINAL` để người dùng tự chọn: một tên terminal, hoặc một mẫu argv dạng JSON.
4. **Kênh nhận tin trên Unix.**
   - Hook chỉ nhận đường dẫn tuyệt đối tới một socket thuộc người dùng hiện tại (`lstat`: phải là socket, `uid` trùng). Hook chỉ gửi nó sau khi server đã chứng minh trước như hiện tại.
   - Server kết nối bằng `net.connect({ path })`.
5. **agy.** Liệt kê tiến trình agy bằng `ps`. Thư mục log và settings của agy trên macOS/Linux xác nhận từ tài liệu hoặc từ máy thật. Chưa xác nhận được thì giữ chế độ dự phòng và ghi rõ.
6. **Đóng phiên.** Trên Unix gửi `SIGTERM`, chờ, rồi `SIGKILL` cả nhóm tiến trình nếu cần. Chỉ làm vậy khi pid và thời điểm bắt đầu vẫn khớp.
7. **Tài liệu.** Thêm vào README bảng tính năng × OS, ghi phần nào đã kiểm thật và phần nào chỉ có test.

## Verification

- Test thuần (chạy trên mọi máy):
  - parser `ps` với output mẫu của macOS và Linux;
  - chọn terminal theo thứ tự ưu tiên;
  - argv dựng ra không bao giờ chứa nội dung prompt;
  - từ chối socket không thuộc người dùng hoặc không phải socket;
  - kill không chạy khi thời điểm bắt đầu lệch.
- `npm test` qua trên Windows như cũ.
- **Linux thật:** máy này có Docker Desktop (hiện đang tắt) nhưng không có distro WSL nào có Node.
  - Agent được phép bật Docker Desktop, chạy một container `node:22` với repo mount vào, rồi chạy `npm test` và một server thật trong container.
  - Bên trong container, tạo một tiến trình giả tên `claude` để kiểm tra dò PID, kiểm tra còn sống và kill.
  - Kiểm tra mở terminal bằng một file `x-terminal-emulator` giả, ghi lại argv nó nhận được.
  - Xong thì dừng và xóa container. Nếu chính agent bật Docker Desktop thì tắt nó đi.
- **macOS:** máy này không có Mac. Chỉ kiểm bằng test thuần. Ghi phần chạy thật vào mục "chờ máy Mac" để chủ nhân thử.

## Risk / Rollback

- **Rủi ro chèn lệnh:** script mở terminal trên Unix nhận tham số từ người dùng. Giảm rủi ro bằng cách: prompt chỉ đi qua file tạm, argv không qua shell, thư mục phiên qua `underAllowedRoot`.
- **Rủi ro kill nhầm:** pid trên Unix bị dùng lại nhanh. Luôn so cả thời điểm bắt đầu.
- **Rollback:** các nhánh Windows giữ nguyên. Đặt `CLAUDE_OFFICE_SOCKET=0` hoặc gỡ adapter Unix là quay về hành vi cũ trên macOS/Linux, tức chỉ có bản đồ và hook.
