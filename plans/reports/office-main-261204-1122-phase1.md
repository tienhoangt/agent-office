# Đợt 1 — màn chính: báo cáo thực hiện

Trạng thái: xong, đã kiểm thử trên cổng 4391. Không đụng server 4317, không mở terminal/claude thật.

## File đã sửa
- `server.js`: tên session, câu trả lời của điều phối, lịch sử chat, gửi tin. Khối feature modules giữ nguyên, chỉ thêm `renameSession` vào `moduleCtx`.
- `public/index.html`: thanh chuyển màn, hàng đổi tên, thẻ "Phản hồi điều phối", thẻ intake-scheduler, công cụ của tab Log, "Vị trí hiện tại", hộp thoại chat, nút "Xem chat của phiên này" trong hộp thoại mở phiên.
- `public/app.js`: bố cục 3 phòng ở hàng trên, Phòng thông tin, bong bóng phản hồi, sidebar lồng subagent, chat, bộ lọc Log, số chỗ ở tab Phòng.
- `public/style.css`: style cho các phần mới.

## Server
- **Tên session**: `renameSession(sessionId, name)` cắt khoảng trắng, bỏ ký tự điều khiển, tối đa 60 ký tự; tên rỗng thì quay về tên mặc định. Tên lưu vào `data/names.json` (ghi ra file tạm rồi rename) và được ưu tiên hơn tiêu đề transcript. Gán được cả cho phiên chưa vào văn phòng, nên module tasks dùng được. `POST /session/rename {id, name}` chỉ nhận agent id của điều phối.
- **Câu trả lời của điều phối**: lấy ngay trong `readAssistant` khi quét transcript tăng dần như cũ, không đọc thêm file. Bỏ qua dòng sidechain và dòng `<synthetic>`. Snapshot của điều phối có thêm `reply: { text (≤300 ký tự), t }`.
- **`GET /session/messages?id=`**: cần token trang (vì chứa nội dung hội thoại). Đọc ngược từ cuối file từng khối 1 MB, tối đa 32 MB. Trả về 30 lượt chữ của người dùng và điều phối, mỗi lượt ≤2000 ký tự. Bỏ tool result, dòng meta, sidechain, lệnh slash và system-reminder; gộp các dòng của cùng một message id. `id` nhận agent id, session id, hoặc phiên vừa rời văn phòng (`recentSessions` giờ lưu thêm transcript và pid ở phía server; snapshot không lộ hai trường này).
- **`POST /session/message {id, text}`**: kiểm tra theo thứ tự:
  1. Từ chối nếu điều phối hoặc subagent nào của nó đang làm: "Phiên đang bận, đợi phiên rảnh rồi gửi".
  2. Session id phải là UUID.
  3. Chặn gửi lại trong 60 s. Phiên được giữ chỗ trước khi kiểm tra tiến trình, nên bấm Gửi hai lần cũng không mở hai terminal.
  4. Kiểm tra tiến trình: nếu claude còn chạy thì từ chối "Phiên vẫn đang mở trong terminal, hãy gõ trực tiếp ở đó".
  5. Thư mục phải tồn tại.
  6. Gọi `openSession({ dir, prompt, resume })`.
- **Log**: mỗi dòng log tạo từ PreToolUse có thêm trường `tool`, để trang lọc được Shell. Tham số thêm vào `addLog` là tùy chọn, các module cũ không phải sửa.

## Trang
- **Hàng trên**:
  - Hội trường x16 w520, vẫn 50 ghế 10×5, ghế cách nhau 48 px theo chiều ngang và 50 px theo hàng.
  - Phòng thông tin x552 w268: nhãn "Lịch Ns", 4 kênh có chấm trạng thái, bàn có robot intake-scheduler với tag Scheduler và pill, dòng "Lần quét cuối".
  - Phòng nghỉ x836 w208, 4 sofa.
- **Dữ liệu Phòng thông tin**: đọc theo contract của `state.sources`. Không có dữ liệu thì mọi kênh hiện xám và ghi "Chưa kết nối"; không bịa số liệu. Module sources hiện đã trả `scheduler.status: 'off'`, nên phòng đang hiện "Tắt" và 0/1.
- **Sidebar**:
  - Có mục "Phòng thông tin n/1".
  - Thẻ intake-scheduler đứng đầu, chọn được. Khi chọn, panel phải hiện trạng thái, lịch quét, lần quét cuối và các kênh; ẩn các nút thao tác phiên và nút đổi tên.
  - Subagent lồng dưới điều phối của nó, viền trái 2px, viền đổi màu primary khi đang chọn một subagent con. Dòng phụ của điều phối có con: "Điều phối · P1 (N con)".
  - Danh sách phòng và danh sách agent chỉ dựng lại khi chữ ký dữ liệu thay đổi.
- **Bong bóng 💬** cạnh bàn điều phối: hiện khoảng 18 ký tự đầu câu trả lời, chấm cam nếu có tin mới; bấm vào thì mở chat. Thẻ "Phản hồi điều phối" có nhãn "Có tin mới" (so với thời điểm mở chat lần cuối, lưu ở localStorage `office.chatSeen`) và nút "Mở chat với điều phối".
- **Chat**:
  - Header, tin nhắn, 3 câu gợi ý (bấm vào thì điền sẵn vào ô nhập), ô nhập và nút Gửi.
  - Nút Gửi bị khóa khi phiên bận, có dòng giải thích. Khi biết PID thì có gợi ý: nếu terminal còn mở thì hãy gõ trực tiếp ở đó.
  - Đang mở chat mà có câu trả lời mới thì tải lại hội thoại.
  - Phiên đã rời văn phòng mở chat được từ hộp thoại "Tiếp tục phiên cũ".
- **Tab Log**: bộ lọc Tất cả/Shell/Suy nghĩ, nhãn Live/Offline theo kết nối SSE, kiểu terminal xếp cũ trước mới sau, tự cuộn xuống dòng mới nhất. Ô "Gửi lệnh hoặc ghi chú..." dùng chung luật gửi với chat.
- **Tab Phòng**: "Vị trí hiện tại" (ví dụ "P2 · AdminSetup · Bàn #1"); danh sách phòng đích có số chỗ "(2/7 chỗ)"; Hội trường "(n/50 chỗ)".
- **Thanh trên cùng**: thêm bộ chuyển Sơ đồ phòng | Bảng công việc | Kết nối nguồn. Dưới 1500 px chỉ còn icon; thanh vẫn một dòng, các chip cuộn ngang.
- **Sửa thêm**: class `.empty` dùng chung khiến các hàng phòng trống trong sidebar bị căn giữa (lỗi có từ trước), đã đổi tên thành `.vacant`.

## Kiểm thử
- `node --check` cho `server.js` và `public/app.js`: đạt.
- Server chạy cổng 4391, nạp sự kiện giả và một transcript giả 3 MB (để đọc ngược phải qua nhiều khối):
  - Thiếu token: `/session/messages`, `/session/rename`, `/session/message` đều trả 403. Origin lạ trả 403.
  - Đổi tên subagent trả 400. Tên dài bị cắt còn 60 ký tự. Tên rỗng xóa mục trong `names.json`.
  - Gửi tin: tin rỗng, điều phối bận, subagent bận, id lạ, thư mục không tồn tại đều bị từ chối đúng câu. Phiên gắn PID claude.exe thật bị từ chối "vẫn đang mở"; lần kiểm tra này mất 15 s vì tasklist chậm.
  - Chat trả đúng 3 lượt chữ, không có tool result, dòng meta hay lệnh slash.
- Chụp bằng Edge headless (`?snapshot`) và điều khiển qua DevTools protocol cho các trạng thái: màn chính, hộp thoại chat, tab Log (lọc Shell còn 1 dòng), tab Phòng, hàng đổi tên, panel scheduler. Bố cục đúng theo mockup.
- Đã dừng server 4391 và các tiến trình Edge có `edge-prof-`. Đã xóa `data/names.json` sinh ra trong lúc test.

## Bổ sung 1: lệnh gọi Gemini CLI / Antigravity CLI hiện thành subagent riêng
- Cách phát hiện: khi PreToolUse là Bash hoặc PowerShell, server soi `tool_input.command` bằng regex của brief. Lệnh không có `-p`/`--prompt` (ví dụ `agy models`, `--version`, `--print-timeout`) bị bỏ qua.
- Mỗi lệnh gọi thành một subagent giả gắn với điều phối (`external: true`, key `ext:<tool_use_id>`):
  - type `gemini` hoặc `agy`, tên kiểu `agy-a5ef`.
  - Model lấy từ `--model`/`-m`. agy không ghi model thì dùng "Gemini 4 Neon"; gemini không ghi thì để trống.
  - Mô tả là khoảng 80 ký tự đầu của prompt. Đọc được prompt đặt trong `"..."`, `'...'`, here-string `@'...'@` và từ đơn.
  - Ngồi bàn trong phòng của điều phối theo luật seat thường.
- Kết thúc:
  - Chạy thường: PostToolUse thì "Hoàn thành"; PostToolUseFailure thì "Gặp lỗi". Sau đó rời văn phòng như subagent thường.
  - Chạy nền (`run_in_background`): lấy đường dẫn file output trong `tool_response`. Tìm trong chuỗi, trong các trường `stdout`/`output`/`result`/`message`, và trong JSON của cả object.
  - File output được kiểm tra 5 giây một lần: chỉ xem kích thước, khi đổi mới đọc 4 KB cuối. Gặp `[exited with code N]` thì kết thúc; N khác 0 thì hiện "Lỗi (exit N)". Quá 20 phút thì kết thúc kèm ghi chú.
  - Không tìm được đường dẫn thì ghi hình dạng của response một lần (chỉ tên khóa, kiểu dữ liệu và độ dài, không có nội dung) rồi kết thúc kèm ghi chú.
  - Vì endpoint hook không cần token, server chỉ chấp nhận file nằm trong thư mục temp hoặc `~/.claude`.
- Subagent giả không bao giờ bị SubagentStart hay SubagentStop gắn nhầm.
- Trang: sprite robot, tag `gemini`/`agy`; sidebar, cây điều phối và chip lọc xử lý như subagent thường; không có chi phí.
- Đã thử bằng sự kiện giả trên cổng 4391:
  - agy chạy thường kết thúc "Hoàn thành"; gemini `-m` lỗi thì "Gặp lỗi"; `agy models` và `gemini --version` không tạo gì.
  - agy chạy nền (prompt here-string, `--model`) ra exit 0, kết thúc "Hoàn thành". gemini chạy nền (response là chuỗi) ra exit 2, hiện "Lỗi (exit 2)".
  - Response thiếu đường dẫn: log ghi `{"isImage":"boolean","backgroundTaskId":"string(2)"}`, agent kết thúc kèm ghi chú.
  - Sau 20 giây các agent đã xong rời văn phòng. Ảnh chụp: robot tag `agy` ngồi bàn ở P1; sidebar hiện "Điều phối · P1 (1 con)".
- Hình dạng thật của `tool_response` khi chạy nền chưa thấy lần nào. Lần chạy nền thật đầu tiên mà không đọc được đường dẫn sẽ in hình dạng này ra stdout của server.

## Bổ sung 2: `openSession` với prompt dài hoặc có dấu "
- Nguyên nhân: lệnh đi qua cmd.exe, mà cmd.exe giới hạn dòng lệnh 8191 ký tự. EncodedCommand UTF-16 base64 dài khoảng 2,7 lần prompt, nên prompt quá ~3000 ký tự là hỏng. Ngoài ra PowerShell 5.1 không escape dấu " bên trong tham số truyền cho chương trình.
- Cách sửa:
  - Prompt được ghi ra `os.tmpdir()/claude-office-prompt-<16 hex>.txt` (UTF-8).
  - Script trong EncodedCommand chỉ còn ngắn: đọc file bằng `Get-Content -Raw -Encoding UTF8 -ErrorAction Stop`, xóa file ngay, rồi tự escape theo luật tham số Windows (`\"`, nhân đôi backslash đứng trước dấu nháy và ở cuối chuỗi) trước khi truyền cho claude thành đúng một tham số.
  - Nếu terminal không bao giờ mở, server tự xóa file sau 10 phút.
  - Giới hạn 4000 ký tự của `/session/new` giữ nguyên.
- Thêm biến môi trường `CLAUDE_OFFICE_CLAUDE_EXE` để thay executable của claude. Chỉ dùng khi kiểm thử, để thử cả chuỗi khởi động mà không mở claude thật.
- Đã thử:
  - Harness chạy đúng mã nguồn `openSession` lấy từ server.js, với một chương trình C# nhỏ (`ArgsDump`) ghi lại tham số nhận được, đứng thay claude.exe.
  - Prompt 5000 ký tự gồm tiếng Việt, cả hai loại dấu nháy, `\"`, `$env:`, `%PATH%`, `&|^!`, xuống dòng, backslash ở cuối: dòng lệnh cmd.exe chỉ còn 2049 ký tự, `ArgsDump` nhận prompt nguyên vẹn thành một tham số, file prompt bị xóa sau khi đọc.
  - Thêm 2 ca: prompt không có khoảng trắng (`a"b\"c\\"d\`) và prompt ngắn: đều nguyên vẹn.
  - Toàn chuỗi qua Windows Terminal trên server test: `POST /session/new` với prompt 4000 ký tự (mức tối đa qua HTTP), cửa sổ WT mở, `ArgsDump` nhận đủ 4000 ký tự nguyên vẹn, không còn file prompt sót lại. Sau đó đã đóng shell test.
  - Chưa mở claude thật: chỉ thay executable, còn đường cmd → wt → powershell → script là giống hệt.
- Đã dừng server 4391 (không còn giữ `data/tasks.json` trong bộ nhớ) và không đụng file đó.

## Cập nhật sau khi lead duyệt (2026-12-04)
- (a) Phiên chưa biết PID: giữ nguyên là vẫn cho gửi, đúng theo brief. Kiểm tra "phiên đóng hoặc rảnh" vẫn áp dụng.
- (b) Đường Đóng phiên: trong server.js hiện tại, `isClaudeProcess` đã bị bỏ. `killSession` nay dùng `claudeProcessState` (timeout 30 s) và khi timeout thì báo "Không xác định được tiến trình, thử lại sau". Thay đổi này do người khác ghi vào server.js lúc 13:29, không phải em. Còn sót một dòng comment cũ ở `server.js:805` mô tả hàm đã bỏ; em không sửa vì file đang có người khác chỉnh.
- Hai mục Gemini/agy và openSession có trong server.js từ trước tin nhắn này (hai tin nhắn gửi chéo nhau). Đã chạy lại cả hai bài thử trên bản server.js mới nhất: prompt 5000 ký tự vẫn nguyên vẹn, dòng lệnh cmd.exe 2049 ký tự; các ca Gemini/agy cho kết quả giống lần trước. Đã dừng server 4391 và không ghi `data/tasks.json`.

## Vấn đề còn mở
- Trên máy này `tasklist` mất khoảng 12 s khi gọi từ node. `isClaudeProcess` có sẵn (dùng cho Đóng phiên) có timeout 8 s, nên báo nhầm "Tiến trình không còn là claude.exe". Lỗi này an toàn (không đóng gì) nhưng câu báo sai. Đường gửi tin dùng hàm mới `claudeProcessState`: timeout 30 s, và nếu không xác định được thì từ chối chứ không coi là tiến trình đã đóng. Có thể cân nhắc tăng timeout cho Đóng phiên.
- Khi chưa biết PID của phiên (Claude Code cũ không gửi CLAUDE_PID), server không biết terminal còn mở hay không, nên một điều phối đang rảnh vẫn được mở lại bằng `--resume`, đúng theo brief. Có nên từ chối luôn trong trường hợp này không?
- Trên bản đồ, nhãn "Lịch 30s" là giá trị mặc định khi `sources` chưa có `intervalSec`.

## Fix round sau review 2 lớp (2026-12-04)

Nguồn: mục "DANH SÁCH CUỐI" trong [review](code-reviewer-261204-1359-office-review.md). File đã sửa: `server.js`, `hooks/send-event.cjs`, `scripts/simulate-events.cjs`, `public/app.js`. Không đụng `lib/*`, `public/tasks.*`, `public/sources.*`, `index.html`, `style.css`.

### BLOCKER
- **FB1** (crash bằng GET):
  - Handler bọc try/catch toàn bộ (`route()`). `new URL` lỗi trả 400. `decodeURIComponent` lỗi hoặc path có `\0` trả 400.
  - `sendJson` không làm gì khi header đã gửi, nên không còn chuyện trả lời hai lần.
  - Phần tìm PID sau khi trả lời tách thành `trackClaudePid()`, chạy nền có `.catch`.
  - Thêm `process.on('uncaughtException'/'unhandledRejection')`: chỉ ghi log, server vẫn chạy.
  - Thêm `req.on('error')` và `res.on('error')` cho mọi request.
- **FB2** (CSRF `/event`):
  - Khi khởi động, server tạo `~/.claude/.office-hook-token` nếu chưa có. Token là 32 byte hex và không bao giờ được ghi ra log.
  - Hook đọc file này và gửi header `X-Office-Hook-Token`. Server so bằng `crypto.timingSafeEqual`.
  - `/event` từ chối các trường hợp sau: content type không phải JSON (415), có header `Origin`, có `Sec-Fetch-Site` khác `none` (403).
  - Hook im lặng, exit 0 khi không có file token, khi URL không phải loopback (token không rời máy), hoặc khi server tắt.
  - `simulate-events.cjs` đi qua hook nên tự có token. Nếu chưa có file token, script báo rõ rồi dừng. Script xóa `CLAUDE_OFFICE_MARKER` để phiên demo không bao giờ gắn vào task.
- **FB3** (payload không validate):
  - `sanitizeEvent()` kiểm mọi field. Field chữ phải là string, có giới hạn độ dài.
  - `session_id` phải khớp `^[\w.-]{1,128}$`, sai thì trả 400. `agent_id` phải khớp `^[\w-]{1,128}$`, sai thì trả 400.
  - `transcript_path` chỉ nhận file `.jsonl` nằm dưới `~/.claude/projects`, không phải UNC hay device path. Sai thì bỏ field, event vẫn nhận.
  - `cwd` là UNC thì bị bỏ.
  - `tool_input` chỉ giữ các key server dùng, và chỉ khi là string. Nhờ đó `prettyModel` không còn crash; bản thân `prettyModel` cũng tự chặn input không phải string.
  - Dòng transcript dài quá 16 MB (hoặc file không có `\n`) bị bỏ qua, không còn tích vào `info.rest`.
  - Đã bọc try/catch: interval 60 s (`housekeeping`), rescan 5 s (theo từng agent), poll output nền, và `scanWorkflows` (theo từng run, tách ra `scanWorkflowRun`).
  - Biến môi trường `CLAUDE_OFFICE_PROJECTS_DIR` thay thư mục projects. Chỉ dùng khi test.

### WARNING
- **FW1**: hook chỉ in `{continue:false, stopReason}`, với `stopReason` là string cắt còn 200 ký tự. Mọi field khác bị bỏ. Hook chỉ đọc trả lời khi status 200, tối đa 64 KB, và chỉ exit sau khi stdout đã ghi xong.
- **FW2** (`openSession`):
  - Bỏ `-d` và title động trên dòng `wt` (title cố định "Claude Office"). Thư mục do script đặt.
  - `checkLaunchDir()` yêu cầu đường dẫn tuyệt đối, không UNC, không chứa `; % "` hay ký tự điều khiển, tồn tại và là thư mục.
  - Luôn resolve ra `claude.exe`: lấy `CLAUDE_OFFICE_CLAUDE_EXE` (chỉ dùng khi test), rồi `~/.local/bin/claude.exe`, rồi `claude.exe` trên PATH. Không thấy thì báo "Không tìm thấy claude.exe". Không còn fallback `claude` trần.
  - Thêm `--` trước prompt. Đã đo: PS 5.1 chuyển nguyên `--` sang exe. Prompt bắt đầu bằng `--dangerously-skip-permissions` đến tay exe như một prompt.
  - Cwd khi resume hoặc chat phải nằm trong `allowedRoots()` (`underAllowedRoot`, so chuỗi trước khi chạm đĩa).
- **FW3** (sub mồ côi):
  - So `toolUseId` bằng `sameToolUse` (null và undefined coi là bằng nhau) và giới hạn trong cùng session.
  - `Stop` của điều phối (không có `agent_id`) kết thúc các sub Task foreground và các lệnh gemini/agy foreground còn working. Sub chạy nền giữ nguyên.
  - Lệnh foreground quá `EXTERNAL_MAX_MS` (20 phút) được `housekeeping` kết thúc.
  - Tạo lại cùng key thì gỡ timer và watch cũ.
  - Số watch tối đa là 50.
- **FW5** (PID):
  - Có `X-Office-Claude-Pid` mới và dùng được thì thay PID cũ (đã bỏ `if (claude.pid) return`).
  - Lấy creation time qua CIM (`processInfo`) và chỉ gán nếu PID chưa đổi trong lúc chờ. Đường fallback `findClaudePid` cũng kiểm lại trước khi gán.
  - `claudeProcessState(pid, created)` trả `'other'` khi một claude.exe khác đang dùng lại PID đó. Hàm nay dùng một truy vấn CIM (khoảng 4–5 s trên máy này) thay cho `tasklist` (khoảng 12 s). Timeout 30 s; truy vấn lỗi trả `'unknown'`.
  - `recentSessions` lưu thêm `pidCreated`.
- **FW6**: `resumeSession()` dùng chung cho nhánh resume của `/session/new` và `/session/message`. Hàm kiểm: phiên rảnh, UUID hợp lệ, cwd trong roots, khóa 60 s (`lastResumeAt`), và `claudeProcessState`. Phiên chưa biết PID vẫn được gửi, đúng quyết định của chủ nhân.
- **FW7**: mọi response có `X-Frame-Options: DENY`, `Content-Security-Policy: frame-ancestors 'none'` và `X-Content-Type-Options: nosniff`.
- **FW14**: `getJson` chỉ settle một lần, kể cả khi `res` báo `error`, `aborted` hay `close` trước khi xong. Thêm giới hạn body 1 MB và giới hạn tổng 30 s. `plan.running` luôn được trả về false trong `finally`.
- **FW15**: `/session/new` từ chối prompt dài hơn 4000 ký tự với câu "Prompt dài quá 4000 ký tự, hãy rút gọn", không còn cắt im lặng. Prompt không phải string bị từ chối.
- FW4 và FW8–FW13 thuộc `lib/*`, không nằm trong phạm vi của em. Riêng contract marker của FW4 đã làm phần server (xem bên dưới).

### Contract marker (cho `lib/tasks.js`)
- `openSession({ dir, prompt, resume, marker })`: khi `marker` khớp `^[a-f0-9]{16,64}$`, dòng đầu script là `$env:CLAUDE_OFFICE_MARKER = '<marker>'`. Khi không có marker, dòng đầu là `Remove-Item Env:\CLAUDE_OFFICE_MARKER`, để phiên không thừa hưởng marker cũ.
- Hook forward `CLAUDE_OFFICE_MARKER` (đúng regex) thành header `X-Office-Marker`.
- `/event` kiểm lại header bằng cùng regex. Server gán `claude.marker` một lần (giá trị đầu tiên được giữ), trước `emitModules(claude)`.
- `marker`, `pidCreated`, `transcript` và vài field nội bộ khác không xuất hiện trong snapshot.

### NIT
- **N1**: `allowedRoots()` cache 30 s và trả về bản copy.
- **N2/A8**: bỏ regex `GEMINI_CALL` cũ.
  - `commandSegments()` tách lệnh theo `; & | xuống dòng` nằm ngoài nháy đơn, nháy kép và here-string. Line continuation được nối trước khi tách.
  - CLI phải là từ đầu của đoạn. Cho phép thêm `&` gọi lệnh, biến `VAR=x`, dấu nháy, và đường dẫn đầy đủ hoặc tương đối.
  - Flag `-p` và `-m` chỉ được đọc trong đúng đoạn đó.
- **N5**: server đặt cờ `agent.error`: khi tool lỗi, sub kết thúc lỗi, hoặc gemini/agy có exit khác 0. `setStatus` xóa cờ ở trạng thái kế tiếp. `app.js` dùng `a.error` thay cho regex `/lỗi/`.
- **N6**: `moduleGets` yêu cầu `X-Office-Token`. `/session/messages` cũng so token bằng `timingSafeEqual`. `/state` và `/debug` giữ như cũ, không cần token, vì nội dung giống SSE.
- **N7/A14**:
  - Body quá giới hạn thì trả 413 ngay với `Connection: close`, rồi đọc bỏ phần còn lại để client nhận được 413. Upload vượt thêm 4 MB hoặc kéo dài quá 5 s thì bị cắt.
  - Page action có cùng cơ chế ở mức 64 KB. Body không phải object JSON trả 400.
  - SSE: tối đa 20 client (client thứ 21 nhận 503). Từ chối `Origin` lạ và `Sec-Fetch-Site` khác `same-origin`/`none`. Client lỗi bị gỡ ra.
  - `broadcast` và ping không còn ném lỗi.
- **N9/A12**: `housekeeping` dọn mỗi 60 s:
  - `lastResumeAt` quá 60 s.
  - Cache transcript không còn agent nào dùng và quá 10 phút.
  - `workflowRuns` của phiên đã rời, hoặc run đã xong quá 11 phút.
  - `pendingWorkflows` quá 2 phút (dọn trong `scanWorkflows`).
  - Token chỉ được chèn vào `index.html`, `tasks.html` và `sources.html`.
- **N10**: vòng poll bận 5 s nằm trong `public/tasks.js`, không thuộc file của em. Phía server đã có cờ `error` và cập nhật `waiting`/`status` theo từng event qua SSE. Trang task có thể nghe SSE thay vì poll; việc này xin chuyển cho người giữ `tasks.js`.
- **N11**: `app.js` không dùng `decodeURIComponent` nên không có gì để sửa. Phần trong `tasks.js` thuộc agent khác.
- **A7**: `alive()` coi EPERM là còn sống. `killSession` có khóa `c.killing` (lần bấm thứ hai trả "Đang đóng phiên này") và dùng một PID cố định suốt quá trình.
- **A9.4**:
  - Regex output-file dừng ở dấu `"` hoặc ở `\r`/`\n` dạng escape của JSON, nên đường fallback `JSON.stringify` tìm được file.
  - Đường dẫn phải tuyệt đối và không UNC.
  - Không dùng `realpath` chống junction, vì file chỉ được đọc 4 KB cuối để tìm dòng `[exited with code N]` và nội dung không đi đâu cả.
- **A10.3**: `refreshBlock` có cờ `blockRunning`. Các lần refresh chạy nền đều có `.catch`. SSE reconnect chỉ thử lại cost/plan theo `attemptAt` (mỗi lần thử, kể cả thất bại, đều được tính), không lặp liên tục.
- **A11**:
  - Hook đọc stdin tối đa 64 MB và có `stdin.on('error')`.
  - Payload trên 900 KB được thu gọn: giữ metadata, field chữ dài giữ 4 KB đầu và 4 KB cuối.
  - Nếu vẫn lớn, hook bỏ `tool_response` và chỉ giữ các key server cần trong `tool_input`.
- **A13**: `serveStatic` quyết định trên đường dẫn đã resolve, viết thường. `/assets/..%2findex.html` không còn được cache dài. `/INDEX.HTML` được trả đúng là html có token.
- **A15**: khi event đầu tiên là `SessionEnd`, server không gọi `emitModules` và không tìm PID (kiểm `agents.has(claude.id)`).

### Kiểm thử (server test 4391, script trong scratchpad `fixround/`)
- `node --check` cả 4 file đều sạch.
- `check-boundary.js`: 65/65 đạt.
  - Các vector crash `/%ff`, `/%00`, `//[::1`, `%E0%A4%A` đều trả 400 và server vẫn sống.
  - Đủ 3 header bảo mật, kể cả trên 404.
  - Static được normalize. Host lạ bị chặn.
  - `/event`: text/plain, thiếu token, sai token, có Origin, cross-site đều bị chặn.
  - Payload sai kiểu: 400, hoặc bị bỏ field mà không crash.
  - Transcript UNC, device path hoặc nằm ngoài projects không được đọc. Bài này có đối chứng: transcript hợp lệ thì có đọc.
  - Đã chạy lại sau 5 s rescan với giá trị lạ trong state, server không crash.
  - Kiểm 413 cho `/event` lẫn page action, cả client upload xong rồi dừng giữa chừng.
  - `/tasks/list` không có token trả 403.
  - Prompt 4001 ký tự bị từ chối.
  - SSE: client thứ 21 nhận 503, slot được trả lại sau khi đóng, Origin lạ bị chặn.
- `check-hook.js`: 15/15 đạt. Hook gửi đúng token, marker, PID. Output chỉ còn `continue` và `stopReason`, câu trả lời kiểu `permissionDecision` bị bỏ. Payload 2 MB được thu gọn còn 8 KB, giữ id và đường output. Không có file token, URL không phải loopback, hoặc server tắt: đều exit 0 im lặng.
- `check-flows.js`: 32/32 đạt.
  - Gemini/agy dùng token: 9 lệnh thật tạo sub, 6 ca dễ khớp nhầm không tạo gì. Đường dẫn đầy đủ, `&`, `VAR=`, line continuation, here-string, và `-m` của đúng đoạn đều nhận đúng.
  - Output nền tìm được qua fallback JSON. Exit 2 có cờ lỗi.
  - Sub không có `tool_use_id` vẫn khớp được.
  - `Stop` dọn sub foreground, giữ sub chạy nền.
  - PID mới thay PID cũ. PID của session khác không bị lấy. Field nội bộ không lộ ra snapshot.
  - Kill một PID không phải claude bị từ chối. Bấm kill song song bị khóa.
  - Resume và message bị từ chối khi claude.exe đang chạy (chỉ kiểm tra, không kill). Resume ngoài roots hoặc phiên đang bận bị từ chối.
  - Soft stop đi qua hook thật.
- `check-launch.js`: 14/14 đạt. Hai cửa sổ PowerShell chạy `ArgsDump.exe` thay cho claude; máy này không có alias `wt.exe` nên đi nhánh `start` thường.
  - Resume qua `/session/new`: nhận đúng `--resume id -- prompt`. Lần thứ hai và `/session/message` ngay sau đó đều bị khóa 60 s.
  - Dispatch task: script đặt marker, hook thật forward marker, task gắn đúng phiên và phiên chuyển vào P2. Một phiên khác mang cùng marker không cướp được.
  - Đã đóng cả hai cửa sổ test. Không còn file prompt tạm.
- `check-process-state.js`: 10/10 đạt. Kiểm creation time khác (PID bị dùng lại), EPERM, truy vấn lỗi, và `processInfo` thật.
- Harness `openSession` (5000 ký tự, nospace, short, dash): prompt đến nguyên vẹn, dòng cmd.exe dài 2194 ký tự. Validate từ chối đủ 11 ca sai.
- Demo `simulate-events.cjs` qua hook có token tới 4391: đủ 6 điều phối.
- Dọn dẹp: đã dừng 4391. Đã trả `data/tasks.json` về `{"seq":5,"tasks":[]}` (bài dispatch làm `seq` tăng). `sources.json` không đổi. Đã xóa fixture. Không đụng 4317.

### Lưu ý cho lead
- File token đã có sẵn (tạo lúc 14:56, đúng định dạng). Hook mới đã nằm trên đĩa và được chạy lại ở mỗi event. Server 4317 bản cũ bỏ qua các header mới nên vẫn chạy được với hook mới. Sau khi restart, server mới đọc cùng file token này nên không cần làm gì thêm.
- `public/tasks.js` và `public/sources.js` phải gửi `X-Office-Token` cho mọi GET module (`/tasks/list`, `/tasks/get`, ...). Nếu không, các GET này sẽ nhận 403.
- `openSession` nay đồng bộ và ném lỗi khi input sai. `lib/tasks.js` đã `await` trong try/catch nên tương thích.
- Trên Windows, mode `0o600` của file token không có tác dụng. File nằm trong profile của user nên ACL mặc định chỉ user đó đọc được.
- Page token nay được lưu trong `~/.claude/.office-page-token` (24 byte hex, tách riêng khỏi hook token, không ghi ra log), nên restart server không làm hỏng tab đang mở. Nếu vẫn gặp 403 `bad token` (ví dụ file token bị xóa), `app.js`, `tasks.js` và `sources.js` hiện câu "Server đã khởi động lại, tải lại trang (F5)" và không tự tải lại trang. Đã kiểm trên 4391: token giữ nguyên qua một lần restart, và action dùng token cũ vẫn được nhận.
- Không có README nói về cài hook trong repo này (không tìm thấy file `.md` nào nhắc tới `send-event`), nên không có tài liệu nào phải sửa.
