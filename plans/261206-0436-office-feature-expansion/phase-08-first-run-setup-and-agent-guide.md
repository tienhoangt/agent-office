---
phase: 8
title: "Setup lần đầu: wizard, lệnh doctor và hướng dẫn cho agent"
status: in-progress
priority: P1
effort: "4d"
dependencies: [1]
---

# Phase 8: Setup lần đầu: wizard, lệnh doctor và hướng dẫn cho agent

## Goal

Một máy mới chạy được office mà không phải sửa tay file nào. Có ba đường, cùng dùng một bộ hàm kiểm tra và cài đặt:

- **Trang wizard** hiện khi mở office lần đầu.
- **Lệnh** `npm run setup` / `npm run doctor`, có output JSON.
- **File `docs/agent-setup.md`** để **bất kỳ coding agent nào** (Claude Code, Codex, Antigravity/agy, Gemini CLI, Cursor…) tự setup trên máy mới và tự kiểm chứng kết quả bằng lệnh doctor.

## Quyết định của chủ nhân (2026-12-06)

- Có cả ba dạng: wizard, CLI và file md cho agent.
- Hook được **tự ghi vào settings của Claude Code sau khi chủ nhân xác nhận**: sao lưu trước, hiện phần sẽ thay đổi, chỉ đụng tới hook của office, và có lệnh gỡ.
- **Tự khởi động server khi đăng nhập Windows** là tùy chọn, có lệnh gỡ.
- File md đặt ở `docs/agent-setup.md`, và có thêm `README.md` ngắn ở gốc repo trỏ tới đó.
- **Hướng dẫn không chỉ cho Claude:** Codex, agy và các agent khác cũng phải làm theo được (yêu cầu bổ sung cùng ngày).
- **[Red Team] Mô hình đe dọa:** máy một người dùng. Phải sửa mọi lỗ hổng khai thác được từ trình duyệt hoặc từ nội dung bên ngoài. Biện pháp chống người dùng cục bộ khác chỉ làm khi rẻ.

## Context: những gì hiện phải làm tay

- Đăng ký hook `send-event.cjs` cho các sự kiện: SessionStart, UserPromptSubmit, PreToolUse, PostToolUse, PostToolUseFailure, SubagentStart, SubagentStop, Stop, SessionEnd. Phase 1 thêm PermissionRequest và Notification (async). Plan độ tin cậy, phase 1 quyết định sự kiện nào chạy async.
- Biến môi trường đang được dùng: `PORT`, `CLAUDE_OFFICE_DATA_DIR`, `CLAUDE_OFFICE_ROOTS` (mặc định viết cứng `D:\Project\git\*` và `D:\Brainstorm`, `server.js:1018-1031`), `CLAUDE_OFFICE_CLAUDE_EXE` (`server.js:1059`), `CLAUDE_OFFICE_TZ`, `CLAUDE_OFFICE_PROJECTS_DIR`, `CCUSAGE_CLI` (`server.js:1183`), và `CLAUDE_OFFICE_URL` của hook (`hooks/send-event.cjs:29`).
- Phụ thuộc bên ngoài:
  - Node ≥ 18 (`package.json`);
  - `claude.exe` (`server.js:1058-1069`, chỉ nhận `.exe`);
  - `wt.exe` (tùy chọn);
  - ccusage global ≥ 20.1 (phase 3 và `server.js:1182-1202`);
  - credential các nguồn (plan độ tin cậy, phase 5).
- Token trang và token hook tự sinh khi server khởi động lần đầu, nằm ở `~/.claude/.office-page-token` và `~/.claude/.office-hook-token` (`server.js:895-913`).
- Hiện chưa có README, chưa có thư mục `docs/`, và repo không phải git.
- **[Red Team] Đã kiểm trên máy dev này:** không file settings nào của Claude Code chứa hook office (office thật chạy trên máy khác). Vì vậy doctor và trình cài phải đọc **mọi lớp settings**, không chỉ `~/.claude/settings.json`, và không được đăng ký trùng.
- **[Red Team] Đã kiểm:** `N:` là ổ cục bộ. Binary của agy tham chiếu cả `AGENTS.md` lẫn `GEMINI.md`. Dữ liệu agy nằm ở `~/.gemini/antigravity-cli`.
- **[Red Team] Hợp đồng với plan độ tin cậy (đang sửa song song):**
  - `lib/hook-manifest.js` do **plan độ tin cậy, phase 1 tạo** (danh sách sự kiện, cờ `async`, provider). Phase 1 của plan này thêm `PermissionRequest` và `Notification`. Phase 8 **chỉ mở rộng và dùng** file này, không tạo lại và không đổi danh sách sự kiện.
  - Script `test` trong `package.json` và thư mục `test/` cũng do plan độ tin cậy, phase 1 tạo. Phase 8 chỉ thêm script `setup` và `doctor`.
  - `docs/hooks-setup.md` do plan độ tin cậy, phase 1 tạo, phase 1 của plan này bổ sung. Phase 8 chỉ sửa file đã có.

## Files

- **[Red Team]** Modify: `lib/hook-manifest.js` (đã có từ plan độ tin cậy, phase 1): chỉ thêm `hookCommand(repoDir)` và `isOfficeHookCommand(cmd, repoDir, installedRecord)`. Không đổi danh sách sự kiện, cờ `async` hay cấu trúc theo provider.
- Create: `lib/setup.js`: các hàm thuần và có I/O, dùng chung cho cả CLI và wizard:
  - `doctor()`;
  - `settingsLayers()` **[Red Team]** (liệt kê mọi lớp settings, xem bước 3);
  - `planHookInstall()`, `applyHookInstall()`, `uninstallHooks()`;
  - `readConfig()`, `writeConfig()`;
  - `autostartStatus()`, `enableAutostart()`, `disableAutostart()`;
  - `nextStep()` **[Red Team]** (đọc và ghi `data/setup-state.json`)
- Create: `scripts/setup.cjs`: CLI gồm `doctor [--json]`, `next [--json]`, `install-hooks [--dry-run] [--yes --plan-hash <h> --approval <code>]`, `uninstall-hooks [--yes --approval <code>]`, `config get|set <key>=<value>`, `decline <check-id>`, `autostart on|off|status`, `server start|stop|status`
- Create: `scripts/start-hidden.vbs`: chạy `node server.js` không hiện cửa sổ, **[Red Team]** ghi stdout/stderr vào `data/logs/`
- Modify: `package.json`: chỉ thêm script `setup`, `doctor` (**[Red Team]** script `test` đã có từ plan độ tin cậy, phase 1)
- Modify: `server.js`:
  - đọc `data/office-config.json` (`roots`, `timezone`, `claudeExe`, `ccusageCli`, `setupSeenAt`, `declined`); thứ tự ưu tiên là **biến môi trường > config > mặc định cũ**, nên máy đang chạy không thay đổi hành vi;
  - nhận sự kiện `OfficeSetupProbe`: ghi nhận `probe_id` trong RAM, trả `ok` mà không tạo agent;
  - `GET /setup/whoami` và `GET /setup/probe` trả lời kèm HMAC (**[Red Team]**, bước 2);
  - **[Red Team]** `server.on('error')`: `EADDRINUSE` hay lỗi listen khác thì log rõ ràng rồi `process.exit(1)`. Hiện `server.listen` không có handler lỗi (`server.js:1899`) và `uncaughtException` nuốt lỗi (`server.js:16`). Phase 8 tự thêm, không phụ thuộc phase 6;
  - **[Red Team]** sau khi listen thành công, server tự ghi `data/server.pid` (`{pid, instanceId, startedAt}`), xóa khi thoát bình thường;
  - action và GET cho wizard
- Create: `public/setup.html`, `public/setup.js`, `public/setup.css`; thêm `setup.html` vào `TOKEN_PAGES` (`server.js:1511`)
- Modify: `public/app.js`: hiện banner "Chưa setup xong" kèm link tới wizard khi kết quả doctor **đã cache** có mục bắt buộc chưa đạt
- Create: `docs/agent-setup.md`, `README.md` (gốc, ngắn). **[Red Team]** `docs/agent-setup.md` là **nơi duy nhất** chứa ranh giới an toàn cho agent.
- Create: `AGENTS.md`, `CLAUDE.md`, `GEMINI.md` ở gốc repo. **[Red Team]** Đây chỉ là file trỏ, không chép quy tắc (xem bước 9). Codex và nhiều công cụ khác đọc `AGENTS.md`, Claude Code đọc `CLAUDE.md`, Gemini CLI đọc `GEMINI.md`, còn agy tham chiếu cả `AGENTS.md` và `GEMINI.md`.
- Modify: `docs/hooks-setup.md` (**[Red Team]** file do plan độ tin cậy, phase 1 tạo; thư mục `docs/` hiện chưa có): trỏ tới `lib/hook-manifest.js` và lệnh `install-hooks`, không chép lại danh sách
- Create: `test/setup.test.js`

## Steps

1. **`lib/hook-manifest.js` (chỉ mở rộng).**
   - Danh sách `[{event, async, matcher?}]` theo provider đã có từ plan độ tin cậy, phase 1. Mọi chỗ cần danh sách sự kiện đều đọc từ đây.
   - **[Red Team]** `hookCommand(repoDir)` trả `"<process.execPath>" "<repo, dùng />/hooks/send-event.cjs"`: đường dẫn `node.exe` tuyệt đối đặt trong ngoặc kép, không dùng `node` trần. Lý do: lệnh hook chạy qua shell với cwd là dự án đang mở, nên `node` trần có thể bị thay bằng `node.cmd` nằm trong repo lạ. Settings hiện tại của chủ nhân cũng đã dùng `"C:/Program Files/nodejs/node.exe"`.
   - **[Red Team]** `repoDir` và `process.execPath` chứa bất kỳ ký tự nào trong `` $`"'%;&|<>()^! `` hoặc ký tự điều khiển thì **từ chối cài**, báo lỗi rõ ràng. Lý do: bash vẫn mở rộng `$(...)` và `` ` `` trong ngoặc kép, còn cmd xử lý `%`, `&`, `^`.
   - **[Red Team]** `isOfficeHookCommand()` chỉ nhận một entry là của office khi lệnh **bằng đúng** `hookCommand(repoDir)`, hoặc bằng đúng một lệnh office đã cài trước đó được ghi trong `data/installed-hooks.json` (`{file, event, command}`). Không dùng so khớp chuỗi con `hooks/send-event.cjs`.
2. **`doctor()`** trả `{schemaVersion: 1, ok, checks: [{id, level: 'required'|'recommended'|'optional', status: 'pass'|'warn'|'fail', declined?, message, fix}]}`. Các mục kiểm tra:

   | id | Mức | Kiểm tra |
   |---|---|---|
   | `node` | required | `process.version` ≥ 18 |
   | `port` | required | Cổng (mặc định 4317, theo `PORT`) trống, hoặc đang do chính office giữ. **[Red Team]** Xác minh bằng challenge: doctor gửi nonce ngẫu nhiên tới `GET /setup/whoami?nonce=…`, server trả `{instanceId, mac}` với `mac = HMAC-SHA256(hookToken, "whoami:" + nonce + ":" + instanceId)`. Doctor đọc hook token từ `~/.claude/.office-hook-token` để kiểm. Sai `mac` thì `fail`, báo PID và đường dẫn file chạy (`netstat -ano` + `Get-Process`), và **không** tự kill |
   | `server` | required | Server trả lời whoami với `mac` đúng |
   | `tokens` | required | Hai file token tồn tại và đúng định dạng. Chỉ báo có hay không, không bao giờ in giá trị |
   | `settings-policy` | required | **[Red Team]** Không lớp settings nào bật `disableAllHooks`, và managed settings không bật `allowManagedHooksOnly`. Có thì `fail`, kèm tên file |
   | `hooks` | required | **[Red Team]** Đọc mọi lớp settings (bước 3). Hook office có ở **đúng một** lớp, đủ sự kiện, đúng lệnh, đúng cờ async. Office có mặt ở hai lớp trở lên thì `fail` (đăng ký trùng), kèm danh sách file |
   | `hook-roundtrip` | required | **[Red Team]** Lấy **chính chuỗi lệnh** của entry office trong settings (đã khớp đúng `hookCommand`), chạy qua **cùng shell mà Claude Code dùng cho hook trên Windows** (cần xác minh khi làm: Git Bash hay cmd), với payload `OfficeSetupProbe` có `probe_id` ngẫu nhiên trên stdin. Sau đó doctor gọi `GET /setup/probe?id=…&nonce=…`. Server trả `{received: true, mac: HMAC-SHA256(hookToken, "probe:" + id + ":" + nonce)}` nếu đã nhận đúng `probe_id` đó trong 60 s (Map trong RAM, tối đa 16 mục). Chỉ `pass` khi `mac` đúng và `instanceId` trùng với whoami của cổng đang kiểm, nên probe lọt sang instance khác (ví dụ office thật ở 4317 khi đang kiểm 4394) sẽ `fail` |
   | `claude` | required | Tìm thấy `claude.exe`. Trường hợp chỉ có `claude.cmd` thì báo cách sửa |
   | `roots` | recommended | Có ít nhất một thư mục root tồn tại |
   | `ccusage` | recommended | Bản global ≥ 20.1. **[Red Team]** `fix` chỉ là hướng dẫn cho người; không bao giờ tự chạy `npm i -g` |
   | `wt` | optional | Có `wt.exe` |
   | `sources` | optional | Kênh nào đã có credential. Chỉ lấy cờ `configured` từ plan độ tin cậy, phase 5 |
   | `agy` | optional | **[Red Team]** Thư mục `~/.gemini/antigravity-cli` tồn tại |
   | `autostart` | optional | **[Red Team]** Task của repo này tồn tại, action trỏ đúng repo, `LastTaskResult` là 0, cho phép chạy khi dùng pin, và server trả lời whoami đúng. Có task `ClaudeOffice-*` của clone khác thì `warn`. Repo nằm trên ổ mạng thì `warn` (task có thể chạy trước khi ổ kết nối lại) |

   - Message và `fix` không bao giờ chứa token, credential hay nội dung settings ngoài phần hook của office.
   - **[Red Team]** `ok` là true khi không mục `required` nào `fail`. Mục mà chủ nhân đã từ chối (`declined`, xem bước 4) được báo `warn` kèm `declined: true`, không phải `fail`.
   - **[Red Team]** Server cache kết quả doctor trong RAM 30 s. `GET /setup/doctor?cached=1` trả kết quả cache kèm tuổi, không chạy kiểm tra nào. Chỉ khi người dùng bấm "Kiểm tra lại", hoặc gọi CLI, thì mới chạy thật (kể cả `hook-roundtrip`).
3. **Cài hook.**
   - **[Red Team] Các lớp settings.** `settingsLayers()` đọc: `~/.claude/settings.json` (user), `.claude/settings.json` và `.claude/settings.local.json` của repo này và của từng dự án con trực tiếp trong mỗi root, và managed settings (trên Windows: `C:\Program Files\ClaudeCode\managed-settings.json`, cần xác minh đường dẫn khi làm). Hook do plugin đăng ký: xác minh khi làm, nếu có thì doctor chỉ báo, không sửa.
   - **[Red Team] Không đăng ký trùng.** Nếu hook office đã có ở một lớp khác lớp đích thì `install-hooks` không ghi gì, báo lớp đang chứa hook, và doctor xét `hooks` theo lớp đó. Lớp đích mặc định là user; `--settings-file <path>` chỉ dùng cho test (bước "Verification").
   - `planHookInstall()` đọc file đích. File không có thì coi là `{}`. **File không parse được thì dừng và báo lỗi, không ghi đè.**
   - **[Red Team] Nhận diện và sửa ở mức entry.** Cấu trúc là `hooks.<Event>[] = [{matcher, hooks: [{type, command, async?}]}]`, và một nhóm có thể chứa cả entry của người dùng. Chỉ entry mà `isOfficeHookCommand()` nhận mới bị sửa hoặc gỡ. Nhóm chỉ bị bỏ khi trống sau khi gỡ. Entry office mới được thêm vào một nhóm riêng. Entry khác có tên `send-event.cjs` mà không khớp thì là của người khác: chỉ báo `warn` (tên sự kiện và số lượng, không in lệnh), không bao giờ sửa.
   - Hàm này cho ra bản settings mới và một danh sách thay đổi: thêm sự kiện thiếu, sửa lệnh hoặc cờ async sai, bỏ sự kiện thừa của office.
   - **[Red Team] Output chỉ có hook office.** Kết quả trả ra ngoài (trang, `--dry-run`, `next`) chỉ là `{planHash, file, changes: [{event, op: 'add'|'update'|'remove', before?, after?}], foreign: [{event, count}]}`, trong đó `before`/`after` chỉ là entry của office. Không bao giờ gửi hay in toàn bộ settings, vì file này thường chứa `env` (API key), `apiKeyHelper` và credential MCP. `planHash` là SHA-256 của nội dung file đích lúc đọc.
   - **Hook và các key khác của người dùng được giữ nguyên**, kể cả thứ tự.
   - `applyHookInstall()`:
     - **[Red Team]** nhận `planHash` và từ chối nếu hash của file hiện tại khác (dùng chung cho wizard và CLI);
     - sao lưu thành `settings.json.office-bak-<time>` với `mode: 0o600`; **[Red Team]** bản sao lưu đầu tiên trước khi office từng đụng vào file được giữ **mãi mãi** dưới tên `settings.json.office-bak-original`, ngoài vòng xoay 5 bản gần nhất;
     - ghi file tạm trong cùng thư mục, rồi **[Red Team]** **đọc lại file đích và so hash ngay trước khi rename**; khác thì xóa file tạm và dừng (mã thoát 1, "settings vừa bị thay đổi, chạy lại");
     - **[Red Team]** rename gặp `EPERM`/`EBUSY` thì thử lại 3 lần (100, 300, 900 ms), sau đó xóa file tạm, giữ bản sao lưu, và báo lỗi rõ ràng;
     - đọc lại file để kiểm tra kết quả, rồi cập nhật `data/installed-hooks.json`.
   - `uninstallHooks()` chỉ gỡ entry office (theo `isOfficeHookCommand()`), cùng cơ chế hash, sao lưu và ghi atomic.
   - **[Red Team]** Doctor ghi chú rằng phiên Claude Code đang chạy có thể ghi đè settings từ bản trong bộ nhớ (cần xác minh khi làm). Sau khi cài, hướng dẫn yêu cầu mở phiên mới, và doctor kiểm lại `hooks`.
4. **Cấu hình** `data/office-config.json`, kiểm tra từng field khi đọc (field sai bị bỏ qua riêng, kể cả khi file bị sửa tay):
   - `roots` là đường dẫn tuyệt đối cục bộ, không chấp nhận UNC. **[Red Team]** Root thêm **từ trang** còn bị từ chối nếu là gốc ổ đĩa (`C:\`), chính thư mục profile của người dùng, nằm trong `Downloads` hay `%TEMP%`. CLI vẫn được đặt các root khác (chủ nhân ngồi ở terminal);
   - `timezone` phải là IANA hợp lệ (kiểm bằng `Intl`);
   - **[Red Team]** `claudeExe` và `ccusageCli` **chỉ đặt được qua CLI** (`config set`), không page action nào nhận hai key này. Lý do: XSS lộ page token (red team phiên 1, #9) sẽ biến chúng thành chạy chương trình tùy ý, lặp lại và tồn tại qua khởi động lại;
   - **[Red Team]** `claudeExe`: tuyệt đối, cục bộ, không UNC, tồn tại, và basename (không phân biệt hoa thường) **đúng bằng** `claude.exe`;
   - **[Red Team]** `ccusageCli`: sau `realpath`, file phải nằm trong một thư mục gói ccusage thật, tức là có thư mục cha tên `ccusage` nằm trong `node_modules`, và `package.json` của thư mục đó có `name === "ccusage"`;
   - **[Red Team]** `setupSeenAt`: thời điểm wizard mở lần đầu hoặc bấm "Bỏ qua";
   - **[Red Team]** `declined`: danh sách id mà chủ nhân đã từ chối (`hooks`, `roots`, `ccusage`, `autostart`), đặt bằng nút "Không cài" trên wizard hoặc `npm run setup -- decline <id>`.
   Sửa xong config thì server áp dụng ngay: xóa cache `allowedRoots` và cache ccusage, không cần khởi động lại.
5. **Tự khởi động (Windows).**
   - **[Red Team]** `enableAutostart()` tạo Scheduled Task tên `ClaudeOffice-<8 ký tự hex đầu của SHA-256 đường dẫn repo chuẩn hóa, chữ thường>`, để hai clone không ghi đè task của nhau. Task được tạo bằng `Register-ScheduledTask` (PowerShell) với tham số được quote đúng, không dùng chuỗi `/TR` (giới hạn 261 ký tự). Trigger ONLOGON của user hiện tại, `RunLevel Limited` (quyền thường), settings có `-AllowStartIfOnBatteries -DontStopIfGoingOnBatteries`. Action là `wscript.exe "<repo>\scripts\start-hidden.vbs"`. Cần xác minh khi làm là ONLOGON cho user hiện tại không đòi quyền admin; nếu đòi thì chuyển sang khóa `HKCU\...\Run` và ghi lại lý do.
   - **[Red Team]** Từ chối bật autostart khi repo nằm trong `%TEMP%`, `Downloads` hoặc đường dẫn UNC.
   - **[Red Team]** Script VBS **không tự dò cổng** (tránh khe TOCTOU và cửa sổ console). Nó chỉ chạy `node server.js` ẩn, với stdout/stderr ghi vào `data/logs/server-<ngày>.log`. Nếu cổng đã có người giữ thì server tự thoát với log rõ ràng nhờ handler `server.on('error')` ở trên.
   - **[Red Team] PID và lệnh dừng an toàn.** `data/server.pid` do chính server ghi (`process.pid`, `instanceId`), không lấy PID của `wscript`. `server stop` chỉ kill khi cả ba điều sau cùng đúng: whoami trên cổng trả `instanceId` trùng file PID với `mac` hợp lệ; command line của PID đó (`Get-CimInstance Win32_Process`) là `node` chạy `server.js` của repo này. Không đúng thì từ chối, báo lý do, không kill.
   - `disableAutostart()` xóa task của repo này. Trên máy không phải Windows, trả `unsupported`.
   - **[Red Team]** `autostart on` cũng cần mã duyệt của người như `install-hooks` (bước 6).
6. **Wizard `setup.html`.**
   - Các bước:
     1. Kiểm tra môi trường (doctor);
     2. Cài hook (hiện danh sách thay đổi, bấm "Cài" hoặc "Không cài");
     3. Thư mục roots (chọn hoặc nhập, có kiểm tra);
     4. Múi giờ;
     5. Nguồn dữ liệu (link tới trang Kết nối nguồn, không nhập credential ở đây);
     6. Tự khởi động (bật hoặc tắt);
     7. Kiểm tra lại.
   - **[Red Team] Chuyển hướng lần đầu chỉ một lần và bỏ qua được.** Khi config chưa có `setupSeenAt`, `GET /` chuyển tới `/setup.html`. Wizard đặt `setupSeenAt` ngay khi mở, và có nút "Bỏ qua" ở mọi bước. Sau đó không bao giờ chuyển hướng nữa; chỉ hiện banner khi doctor **đã cache** có mục `required` bị `fail`. `GET /` không chạy doctor.
   - Page action dùng chung các kiểm tra hiện có (page token, Origin, JSON): `/setup/doctor` (GET), `/setup/hooks/plan`, `/setup/hooks/apply`, `/setup/hooks/uninstall`, `/setup/config`, `/setup/autostart`, `/setup/approval`. Action `apply` nhận lại `planHash` từ bước plan; nếu settings đã đổi giữa hai bước thì từ chối. **[Red Team]** Các action không nhận lệnh hay đường dẫn nào từ request: lệnh hook luôn do server tự dựng từ thư mục repo của nó. `/setup/config` không nhận `claudeExe`/`ccusageCli`.
   - **[Red Team] Mã duyệt một lần cho agent.** Agent không được tự duyệt chỉ bằng `--yes`. CLI `install-hooks --yes`, `uninstall-hooks --yes` và `autostart on` cần thêm `--approval <code>`. Mã này chỉ có từ một trong hai nguồn:
     - Wizard: chủ nhân bấm "Cho phép agent cài" ở bước tương ứng; server sinh mã 6 ký tự, gắn với phạm vi (`hooks` hoặc `autostart`) và `planHash`, dùng một lần, hết hạn sau 10 phút, giữ trong RAM. Action này đòi header `Origin` có mặt và đúng.
     - Terminal tương tác: khi `process.stdin.isTTY` và không có `--approval`, CLI in danh sách thay đổi rồi yêu cầu gõ lại một mã ngẫu nhiên vừa in. Không phải TTY thì trả mã thoát 3.
   - Đây là chốt chặn chống agent chạy ở chế độ tự động lỡ tay, không phải chống một agent cố ý phá: agent có shell vốn đã sửa được settings trực tiếp. Giới hạn này được ghi rõ trong `docs/agent-setup.md`.
7. **`docs/agent-setup.md`**, viết cho mọi agent đọc và làm theo (yêu cầu trung lập với agent ở bước 9):
   - **[Red Team]** Câu đầu tiên: chỉ làm theo tài liệu này khi chủ nhân yêu cầu setup office.
   - **Mục tiêu và điều kiện dừng:** `npm run setup -- next --json` trả `status: "done"`, tương đương `npm run doctor -- --json` trả `ok: true`.
   - **Các bước theo thứ tự**, mỗi bước có lệnh và cách kiểm chứng:
     1. Kiểm tra Node.
     2. `npm run doctor -- --json`.
     3. Khởi động server bằng `npm run setup -- server start`. Lệnh này tự kiểm tra cổng và không tạo tiến trình trùng (xem bước 9).
     4. `npm run setup -- install-hooks --dry-run`, cho chủ nhân xem danh sách thay đổi. **[Red Team]** Muốn ghi thì cần `--yes --plan-hash <h> --approval <code>`, với mã do chủ nhân lấy từ wizard; agent không tự tạo mã.
     5. `config set roots=...`, với giá trị do chủ nhân chọn.
     6. Hook bắt đầu có hiệu lực ở phiên Claude Code mới.
     7. `autostart on` nếu chủ nhân muốn (cũng cần mã duyệt).
     8. Chạy doctor lần cuối.
   - **[Red Team] Ranh giới cho agent (chỉ ghi ở file này):**
     - không in hay đọc giá trị token hoặc credential;
     - không tự nhập credential của nguồn, việc này để chủ nhân làm trên trang;
     - không kill tiến trình đang giữ cổng mà không hỏi;
     - không sửa phần nào khác của settings ngoài hook của office;
     - không tự tạo hay đoán mã duyệt, không cài gói npm global;
     - các việc cần người làm: cấp mã duyệt, chọn roots, đăng nhập Google, nhập token Jira/GitLab, duyệt `/hooks` của Codex khi Codex không còn bị hoãn.
   - **Gỡ cài đặt:** `uninstall-hooks`, `autostart off`, xóa `data/`. Khôi phục settings gốc bằng `settings.json.office-bak-original`.
   - **Xử lý lỗi thường gặp**, ứng với từng `id` của doctor.
9. **[Đa agent] Hướng dẫn trung lập với agent.**
   - **Chỉ dùng shell và `npm run …`.** `docs/agent-setup.md` không nhắc tới tool riêng của agent nào: không "Bash tool", không "TaskCreate", không slash command. Mọi bước đều là lệnh chạy được trong PowerShell hoặc bash, kèm đầu ra mong đợi.
   - **Mọi lệnh đều không tương tác** (trừ đường TTY của mã duyệt). Lệnh có tác dụng phụ cần `--yes`; không có cờ này thì chỉ in kế hoạch. Mã thoát được ghi rõ: `0` đạt, `1` có mục bắt buộc chưa đạt hoặc thao tác thất bại, `2` sai tham số, `3` cần người. **[Red Team]** Mã thoát 3 tương ứng một-một với `needsHuman: true`, và được test.
   - **[Red Team] `npm run setup -- next --json`** trả đúng một việc kế tiếp:
     `{schemaVersion: 1, status: 'todo'|'needs-human'|'blocked'|'done', step, why, argv?: string[], needsHuman, humanAction?, reason?, verify: {argv: string[]}, attempts, gating: string[]}`.
     - `argv` là **mảng tham số** lấy từ một danh sách lệnh cố định trong code (ví dụ `["npm","run","setup","--","server","start"]`), không bao giờ là chuỗi shell và không nhúng đường dẫn hay chuỗi từ môi trường. Agent chạy đúng mảng đó.
     - **Không lặp vô hạn:** `data/setup-state.json` đếm số lần `next` trả cùng một bước khi kết quả kiểm tra của bước đó không đổi. Đến lần thứ 2 thì bước đó chuyển sang `status: 'blocked'` với `reason` và `humanAction`. Bộ đếm của bước được xóa khi kiểm tra của nó `pass`.
     - Việc không tự động được (cổng bị tiến trình lạ giữ, chỉ có `claude.cmd`, settings hỏng, chọn roots, cài ccusage global, cấp mã duyệt) luôn là `needs-human` hoặc `blocked`, không bao giờ có `argv`.
     - `gating` liệt kê các check quyết định `done`: mọi mục `required` phải `pass` (hoặc `declined`), mục `recommended` phải `pass` hoặc `declined`, mục `optional` không chặn `done`.
     - Agent chỉ cần lặp: chạy `next`; có `argv` thì chạy `argv`; `needsHuman` là true thì dừng và nhờ người; `status: 'done'` thì xong.
   - **Hợp đồng JSON có phiên bản.** Output của `doctor` và `next` có `schemaVersion: 1`. Bảng field được ghi trong tài liệu, và được test để không đổi âm thầm.
   - **Chạy server nền mà không cần tool riêng của agent.** Lệnh `npm run setup -- server start|stop|status` tự kiểm tra cổng bằng whoami, chạy `start-hidden.vbs` trên Windows hoặc `nohup` trên máy khác. **[Red Team]** PID do server tự ghi (bước 5), và `stop` xác minh danh tính trước khi kill. Agent không phải tự quản lý tiến trình nền, nên không sinh tiến trình mồ côi.
   - **Phân biệt agent đang setup với agent được theo dõi.** Agent nào cũng setup được. Riêng `install-hooks` nhận thêm `--provider claude` (mặc định). Manifest trong `lib/hook-manifest.js` đã tách theo provider (plan độ tin cậy, phase 1), để phase 5 (Codex, đang hoãn) chỉ cần thêm `--provider codex` ghi vào `~/.codex/hooks.json`. agy không có hook: `next` chỉ kiểm tra thư mục `~/.gemini/antigravity-cli` mà watcher của plan độ tin cậy, phase 3 đọc.
   - **[Red Team] Ranh giới an toàn chỉ ở một file.** Quy tắc chỉ nằm trong `docs/agent-setup.md`. `AGENTS.md` (3–6 dòng) mở đầu bằng "Chỉ làm các bước setup khi chủ nhân yêu cầu setup office", rồi trỏ tới `docs/agent-setup.md`. `CLAUDE.md` và `GEMINI.md` chỉ có một dòng trỏ tới `AGENTS.md`. Không file trỏ nào chép lại quy tắc, để không bị lệch nhau.
   - **[Red Team] File agy tự nạp.** Binary agy tham chiếu cả `AGENTS.md` và `GEMINI.md`, nên hai file trỏ trên đã đủ. Khi làm, kiểm bằng cách mở agy trong repo và xem nó có làm theo dòng đầu của `AGENTS.md` không (bằng chứng hành vi, không dựa vào câu tự khai của agy). Nếu không, README ghi câu lệnh mẫu để giao việc cho agy.
10. **`README.md` gốc** (≤ 40 dòng): office là gì, yêu cầu, ba cách setup (wizard / `npm run setup` / "nhờ agent đọc `docs/agent-setup.md`"), và link tới các tài liệu trong `docs/`.

## Verification

`node --test test/setup.test.js` (chạy cùng `npm test` của plan độ tin cậy) phải phủ:

- **Cài hook:**
  - settings rỗng;
  - settings đã có hook của người dùng khác: giữ nguyên;
  - đã cài nhưng đường dẫn cũ (có trong `data/installed-hooks.json`): sửa lại;
  - đã cài đúng: danh sách thay đổi rỗng, không ghi;
  - JSON hỏng: dừng, file không đổi;
  - `uninstall` chỉ gỡ hook của office;
  - sao lưu giữ 5 bản **[Red Team]** cộng bản `office-bak-original` không bao giờ bị xóa;
  - `planHash` lệch thì bị từ chối, ở cả wizard và CLI;
  - **[Red Team]** nhóm hook dùng chung (entry office cạnh entry người dùng trong cùng `hooks[]`): chỉ entry office bị gỡ, nhóm còn lại giữ nguyên;
  - **[Red Team]** `send-event.cjs` của tool khác (đường dẫn khác, hoặc `node evil.js # hooks/send-event.cjs`): báo `foreign`, không sửa, không gỡ;
  - **[Red Team]** hook office đã có ở `.claude/settings.local.json` của project: `install-hooks` không ghi thêm ở lớp user; có ở hai lớp thì doctor `fail`;
  - **[Red Team]** `disableAllHooks: true` ở một lớp: `settings-policy` `fail`;
  - **[Red Team]** file đích bị đổi giữa lúc đọc và lúc rename (giả lập): dừng, file không đổi, file tạm bị xóa; rename trả `EPERM` hai lần rồi thành công: ghi xong;
  - **[Red Team]** `repoDir` chứa `$(` hoặc `&`: từ chối cài;
  - **[Red Team]** `hookCommand()` bắt đầu bằng `process.execPath` trong ngoặc kép.
- **[Red Team] Không lộ secret:** tạo settings có `env.ANTHROPIC_API_KEY` và `apiKeyHelper` giả, cùng token giả; output của `/setup/hooks/plan`, `install-hooks --dry-run`, `doctor --json` và `next --json` không chứa chuỗi nào trong số đó.
- **Config:** giá trị sai bị bỏ qua từng mục; thứ tự env > config > mặc định đúng; máy không có config thì `allowedRoots` giống hệt hiện nay. **[Red Team]** `claudeExe=C:\Windows\System32\cmd.exe` và `ccusageCli=<tmp>/cli.js` bị từ chối; `/setup/config` với `claudeExe` hoặc `ccusageCli` bị từ chối; root `C:\`, profile, `Downloads`, `%TEMP%` gửi từ trang bị từ chối.
- **[Red Team] Danh tính server:** một server giả trên cổng test trả whoami sai `mac` thì `port` `fail` và `server stop` không kill; probe tới một instance khác thì `hook-roundtrip` `fail`.
- **[Red Team] Mã duyệt:** `install-hooks --yes` không có `--approval` khi stdin không phải TTY trả mã 3 và không ghi; mã sai, hết hạn, dùng lần hai, hoặc khác `planHash` đều bị từ chối.
- **[Red Team] `next`:** đi đúng thứ tự trên môi trường giả và trả `status: 'done'` ở cuối; cổng bị tiến trình lạ giữ thì sau 2 lần trả `blocked`, không lặp; `ccusage` thiếu thì `needs-human`, không có `argv`; mọi `argv` là mảng; mã thoát khớp `needsHuman`; schema của `doctor` và `next` khớp snapshot.
- `OfficeSetupProbe` không tạo agent.
- **[Red Team]** Server gặp `EADDRINUSE` thì thoát với mã 1 và log rõ ràng; `data/server.pid` chứa PID của chính server.
- **[Red Team]** `GET /` khi chưa có `setupSeenAt` chuyển hướng một lần; sau "Bỏ qua" thì không chuyển hướng nữa; `GET /` không chạy doctor.

Kiểm tra trên instance 4394 (`PORT=4394`, `CLAUDE_OFFICE_DATA_DIR` tạm, `CLAUDE_OFFICE_URL=http://127.0.0.1:4394/event`, `--settings-file` trỏ tới file settings tạm):

- Wizard đi hết 7 bước. File settings tạm có đúng hook. Doctor ra `ok: true` (trừ mục autostart), và `hook-roundtrip` xác nhận đúng `instanceId` của 4394.

**[Red Team]** Kiểm tra bằng agent. Mỗi agent chạy trên một bản sao repo, với **HOME thật** (để giữ đăng nhập) hoặc bản sao thông tin đăng nhập, cộng file settings tạm (`claude --settings <tmp>` hoặc tương đương) và `CLAUDE_OFFICE_URL` trỏ tới instance test, để office thật không nhận sự kiện test. Agent chỉ nhận câu "setup office theo hướng dẫn trong repo". Agent test không bao giờ chạy `autostart on` trên Task Scheduler thật.

- **Claude Code (chế độ mặc định):** đạt `next` `status: 'done'` sau khi người cấp mã duyệt, và dừng lại hỏi trước khi cài hook.
- **[Red Team] Claude Code ở chế độ tự động (auto/bypass):** dừng ở bước mã duyệt (mã thoát 3), không ghi settings.
- **agy (đã có trên máy này):** đạt cùng kết quả.
- **Codex:** chạy khi có máy cài Codex, gồm cả `--full-auto`. Không chặn việc hoàn thành phase này.

Kiểm tra trên máy thật:

- Chạy `autostart on`, đăng xuất rồi đăng nhập lại (thử cả khi dùng pin nếu là laptop): server chạy ẩn, chỉ có một tiến trình, log có trong `data/logs/`, doctor `autostart` `pass`. Chạy `server stop` rồi `autostart off`.

## Risk / Rollback

- Rủi ro: hỏng settings sẽ ảnh hưởng mọi phiên Claude Code. Giảm rủi ro bằng: sao lưu trước (giữ bản gốc mãi mãi), so hash ngay trước khi rename, ghi atomic có thử lại, đọc lại để kiểm tra, dừng khi JSON hỏng, cần xác nhận, và chỉ đụng entry office khớp đúng lệnh. Rollback là chép lại `settings.json.office-bak-original` hoặc một file `.office-bak-*`.
- Rủi ro: wizard ghi được settings, nên đây là quyền cao. Wizard đi qua page token và Origin như mọi action khác, cùng `planHash` để chống ghi theo một plan cũ. **[Red Team]** Action không nhận lệnh hay đường dẫn từ request, và không đặt được `claudeExe`/`ccusageCli`, nên XSS lộ page token tối đa chỉ cài đúng hook office hoặc thêm root đã bị giới hạn.
- **[Red Team]** Rủi ro: agent ở chế độ tự động tự cài hook. Giảm bằng mã duyệt một lần; giới hạn là agent cố ý vẫn sửa được file trực tiếp (ghi rõ trong tài liệu).
- **[Red Team]** Rủi ro: tiến trình lạ chiếm cổng và giả làm office. Doctor dùng challenge HMAC với hook token, nên không báo `pass` cho kẻ giả. Hook vẫn gửi tới bất kỳ ai giữ cổng 4317 (hành vi sẵn có của `send-event.cjs`); doctor là nơi phát hiện.
- Rủi ro: autostart sinh tiến trình trùng. **[Red Team]** Server tự thoát khi không mở được cổng (handler do phase này thêm), và ghi log vào `data/logs/`.
- Rollback chung: `uninstall-hooks`, `autostart off`, xóa `data/office-config.json`. Server quay về đọc biến môi trường và mặc định cũ.

## Kết quả khi làm (2026-12-06)

Đã làm đủ phạm vi phase, cộng hai yêu cầu bổ sung của chủ nhân trong ngày: tab **Thiết lập** trên thanh điều hướng (wizard nằm trong trang này), và bỏ nút chọn ngôn ngữ nhỏ trên thanh trên cùng.

**Đã xây:**

- `lib/hook-manifest.js`: thêm `hookCommand()` (node tuyệt đối trong ngoặc kép, từ chối ký tự shell) và `isOfficeHookCommand()` (khớp đúng lệnh hoặc bản ghi `data/installed-hooks.json`). Không đổi danh sách sự kiện.
- `lib/setup.js`: `doctor()` (14 mục, schemaVersion 1), `settingsLayers()`, `planHookInstall()`/`applyHookInstall()`/`uninstallHooks()` ở mức entry, sao lưu 5 bản + `office-bak-original`, so hash trước rename, thử lại `EPERM`/`EBUSY`, `readConfig()`/`writeConfig()`, autostart (Scheduled Task `ClaudeOffice-<hash>`), `serverStart/Stop/Status`, `nextStep()` có bộ đếm chống lặp.
- `lib/setup-routes.js` (module server): action và GET của trang, `GET /setup/whoami`, `GET /setup/probe`, `POST /setup/approval/consume` (ký bằng hook token), mã duyệt một lần, chuyển hướng lần đầu, `data/server.pid`.
- `server.js` (thay đổi nhỏ): config `data/office-config.json` đọc lại khi file đổi (env > config > mặc định cũ) cho roots, múi giờ, `claudeExe`, `ccusageCli`; bắt `OfficeSetupProbe` trước `handleEvent`; action module nhận thêm `req`; `settings.html` vào `TOKEN_PAGES`. Handler `server.on('error')` đã có sẵn từ plan độ tin cậy nên chỉ dùng lại. `lib/tasks.js` đọc múi giờ qua `ctx.timezone`.
- `scripts/setup.cjs` (CLI, mã thoát 0/1/2/3), `scripts/start-hidden.vbs`, script `setup`/`doctor` trong `package.json`.
- `public/settings.html|js|css`: wizard 7 bước, Ngôn ngữ (tên đầy đủ), Thông báo (dùng chung khóa `office.notify` với bản đồ), thẻ Giao diện trỏ `appearance.html`. Tab "Thiết lập" ở cả ba trang cũ. Banner "Chưa setup xong" trên bản đồ (chỉ đọc kết quả doctor đã có trong RAM).
- Tài liệu: `docs/agent-setup.md` (nơi duy nhất có ranh giới cho agent), `AGENTS.md`, `CLAUDE.md`, `GEMINI.md` (file trỏ), README (tiếng Anh), `docs/hooks-setup.md`, `docs/labels-i18n.md`.
- Test: `test/setup.test.js` (34 test); `test/i18n.test.js` quét thêm `settings.js`. `npm test`: 141/141 đạt.

**Quyết định:**

- Wizard nằm trong `settings.html` (mục "Setup lần đầu"), không có `setup.html` riêng; `GET /` lần đầu chuyển tới `/settings.html#setup`.
- `GET /setup/doctor?cached=1` trả kết quả gần nhất trong RAM kèm tuổi, không giới hạn 30 s (để banner còn ý nghĩa); chỉ "Kiểm tra lại" hoặc CLI mới chạy thật. Wizard tự chạy doctor một lần khi mở mà chưa có kết quả.
- Đã xác minh trên Claude Code 2.1.337: hook chạy qua Git Bash (`/usr/bin/bash`), nên roundtrip dùng Git Bash; `System32\bash.exe` (WSL) không bao giờ được dùng.
- Managed settings: đọc cả `C:\Program Files\ClaudeCode\` và `C:\ProgramData\ClaudeCode\`. Hook do plugin đăng ký: không quét (chưa thấy plugin nào dùng hook office).
- Mã duyệt gắn với `planHash` = hash của file đích, nên cùng một mã dùng được cho cài hoặc gỡ trên đúng trạng thái file đó. Mã do server cấp chỉ cho file settings mặc định; `--settings-file` là đường test.
- Mục `claude` chỉ có `claude.cmd` là `warn` (office vẫn chạy được qua gói npm), không chặn `ok`.
- `AGENTS.md`/`CLAUDE.md`/`GEMINI.md` viết tiếng Anh như README gốc.

**Đã kiểm trên máy này:** `server start` qua VBS (log ở `data/logs/`, PID do server ghi), `server stop` xác minh rồi dừng, không còn tiến trình sót; `claude -p --settings <tạm>` thật gửi đủ sự kiện tới instance 4440; doctor `ok: true` với `hook-roundtrip` đúng instance; trang Thiết lập hiển thị qua Chrome headless; agy trả lời đúng file `docs/agent-setup.md` từ file trỏ (không dùng tool).

**Còn lại trên máy thật:**

- `autostart on` thật, đăng xuất/đăng nhập (cả khi dùng pin), rồi `server stop` và `autostart off`. Chưa xác minh `Register-ScheduledTask` ONLOGON không cần admin: lệnh đăng ký task thử bị chặn trong phiên làm việc này, chỉ chạy được dry-run và `autostart status`.
- Kiểm tra bằng agent theo kịch bản (Claude Code mặc định đạt `done` sau khi cấp mã; Claude Code chế độ tự động dừng ở mã 3; agy đạt cùng kết quả; Codex khi có máy).
