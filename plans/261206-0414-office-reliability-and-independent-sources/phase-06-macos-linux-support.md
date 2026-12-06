---
phase: 6
title: "Hỗ trợ macOS và Linux"
status: in-progress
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

## Kết quả khi làm (2026-12-06)

**Đã làm**

- `lib/platform-process.js` (mới): liệt kê tiến trình, đi ngược tới `claude`, thông tin một PID, trạng thái trước khi kill hoặc mở lại, `killTree`, kiểm tra địa chỉ kênh nhận tin.
  - Windows giữ nguyên các truy vấn CIM, chỉ chuyển từ `server.js` và hook sang đây.
  - Linux đọc `/proc`. macOS, hoặc Linux không có `/proc`, chạy `ps`.
  - `ps` chạy hai lần (`pid,ppid,pgid,lstart,args` và `pid,comm`) rồi ghép theo PID. Lý do: `comm` có thể chứa khoảng trắng (macOS in cả đường dẫn), nên không tách an toàn được một dòng có cả `comm` lẫn `args`.
  - Nhận diện `claude`: tên `claude`/`claude.exe`, file trong `~/.local/share/claude/versions/`, hoặc `node`/`bun` chạy `@anthropic-ai/claude-code`.
  - "Cùng tiến trình" = PID + thời điểm bắt đầu (epoch ms trên Unix, FILETIME trên Windows).
- `lib/terminal-launch.js` (mới):
  - Linux: `CLAUDE_OFFICE_TERMINAL`, rồi `$TERMINAL`, `x-terminal-emulator`, `gnome-terminal`, `konsole`, `kitty`, `alacritty`, `xterm`.
  - macOS: `osascript` mở Terminal.app; dùng iTerm khi chọn `CLAUDE_OFFICE_TERMINAL=iterm` và iTerm đã cài.
  - `CLAUDE_OFFICE_TERMINAL` nhận tên, đường dẫn hoặc mẫu argv JSON có đúng một `"{cmd}"`.
  - Terminal chạy một script `/bin/sh` cố định. Script nhận thư mục, file prompt, marker và argv của claude qua tham số vị trí; đọc rồi xóa file prompt (`0600`), sau đó `exec` claude. Prompt không bao giờ nằm trên argv.
  - Tìm `claude` theo thứ tự: `CLAUDE_OFFICE_CLAUDE_EXE`, `~/.local/bin/claude`, `~/.claude/local/claude`, rồi `PATH`.
  - Thêm khóa lỗi `AgentOffice.Error.NoTerminal` và `AgentOffice.Error.BadTerminal` vào cả 3 file locale.
- `server.js`:
  - Dùng hai lib trên thay cho các nhánh Windows: `findClaudePid`, `processInfo`, `claudeProcessState`, `openSession`, `killSession`.
  - `SOCKET_ON` bật trên mọi OS. Kết nối socket bằng `net.connect({ path })`.
  - `underAllowedRoot` phân biệt chữ hoa, chữ thường trên Linux.
- `hooks/send-event.cjs`: dò PID qua `findClaudePidSync`. Nhận Unix socket (`lstat`: phải là socket, đúng uid, không nhận symlink).
- `lib/agy-watch.js`: trên macOS/Linux liệt kê tiến trình `agy` qua `listProcesses()`.
- Tài liệu: thêm bảng tính năng × OS vào `README.md`, thêm mục "macOS và Linux" vào `docs/hooks-setup.md`.
- Test:
  - Thêm `test/platform-process.test.js` (12 test) và `test/terminal-launch.test.js` (7 test).
  - Sửa 3 test cũ đang giả định Windows. Hợp đồng đổi có chủ ý: trên Unix, kênh nhận tin là Unix socket.
    - `hook-auth`: địa chỉ kênh lấy theo OS.
    - `chat-inbox`: test socket chạy trên cả Unix.
    - `claude-launch`: test `node.exe` + `cli.js` chỉ chạy trên Windows.

**Khảo sát**

- Claude Code 2.1.337 cài bằng npm trong container Linux chạy với tên tiến trình `claude` (`comm` = `claude`, `args` = `claude`).
- Trong binary, địa chỉ kênh nhận tin là `\.\pipe\...` trên Windows và một đường dẫn file ở nơi khác. `CLAUDE_PID` có trong danh sách biến môi trường và các script shell của Claude Code. Chưa chạy được hook của Claude thật trên Linux vì container không có tài khoản, nên hook vẫn giữ đường đi ngược cây tiến trình làm dự phòng.

**Kiểm**

- Windows: `npm test` qua 121, bỏ qua 5, lỗi 0. Đã chạy thật `findClaudePid`, `findClaudePidSync`, `processInfo` và `processState` trên chính phiên Claude đang chạy: đúng PID, `claude.exe`; start time sai cho ra `other`.
- Linux thật (Docker, `node:22`, chạy bằng user `node`): bộ test qua 124, bỏ qua 2, lỗi 0. Lưu ý: Node 22 không nhận `node --test test/` nên lệnh đã chạy là `node --test test/*.test.js`.
- Linux end-to-end với server thật trên cổng 4431 trong container, qua cả 7 bước:
  1. `/session/new` qua `x-terminal-emulator` giả: argv không có prompt; claude giả nhận đúng `-- <prompt>`, đúng thư mục; file prompt đã bị xóa.
  2. Hook không có `CLAUDE_PID` đi ngược `/proc` và tìm đúng PID.
  3. Hook gửi địa chỉ Unix socket.
  4. `/session/message` đi qua socket (`via: socket`).
  5. Tiến trình `agy` giả được thấy (`mode: process`, 1 phiên).
  6. `/session/kill` kết thúc tiến trình, agent rời văn phòng.
  7. Kill -9 claude giả: agent rời sau khoảng 4 giây.
- Đã dừng và xóa container cùng image `node:22`, rồi tắt Docker Desktop (do agent bật).

**Quyết định**

- `ps` chạy hai lần thay vì một (lý do ở trên).
- Linux dùng `/proc` trước, đổi `starttime` ra epoch ms với `USER_HZ = 100`.
- Unix chỉ gửi tín hiệu cho cả nhóm tiến trình khi `pgid == pid` của claude. Nếu không, nhóm đó là job của shell người dùng.
- Không thêm thư mục gốc mặc định cho macOS/Linux: phải đặt `CLAUDE_OFFICE_ROOTS`.
- Thư mục dữ liệu `agy` trên macOS/Linux giữ là `~/.gemini/antigravity-cli`, chưa xác nhận. Nếu sai thì module tự rơi về chế độ theo hoạt động gần đây.

**Chờ máy Mac**

- Mở Terminal.app và iTerm thật qua `osascript`.
- `ps` thật: dò PID, kill theo nhóm.
- Kênh nhận tin Unix socket với Claude Code thật.
- Thư mục và tên tiến trình của `agy`.

**Chờ Linux có desktop và tài khoản Claude**

- Mở terminal thật (gnome-terminal, ...).
- Hook của Claude Code thật: `CLAUDE_PID`, `CLAUDE_CODE_MESSAGING_SOCKET`.
