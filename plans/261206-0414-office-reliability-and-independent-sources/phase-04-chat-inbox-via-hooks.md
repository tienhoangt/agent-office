---
phase: 4
title: "Hộp thư chat qua hook cho phiên đang mở"
status: in-progress
priority: P1
effort: "2.5-3d"
dependencies: [1]
---

# Phase 4: Hộp thư chat qua hook cho phiên đang mở

## Goal

Tin chủ nhân gửi từ trang tới một phiên Claude **đang mở** được giao vào chính phiên đó ở ranh giới tool hoặc lượt kế tiếp. Phiên đã đóng vẫn mở lại bằng `--resume` như cũ. Hook chỉ in ra output khi chắc chắn câu trả lời đến từ office thật. **[Red Team]** Không có bí mật nào (hook token thô, messaging token) rời khỏi hook trước khi server chứng minh được nó biết hook token. Trang chỉ báo `đã giao` khi hook xác nhận đã in tin ra.

## Context

- Hiện tại `resumeSession` (`server.js:1679`) từ chối phiên còn mở, phiên đang bận, phiên có thư mục ngoài roots, và khi không tìm thấy `claude.exe`.
- Cơ chế hook của Claude Code dùng cho việc giao tin (cần xác nhận lại trên tài liệu hiện hành ở bước 1):
  - `Stop`: trả `{"decision":"block","reason":"…"}` thì Claude chưa dừng, mà làm tiếp với `reason` như chỉ dẫn.
  - `PostToolUse`: trả `{"hookSpecificOutput":{"hookEventName":"PostToolUse","additionalContext":"…"}}` thì nội dung được đưa vào ngữ cảnh ngay giữa lượt.
- Giới hạn: phiên **đang rảnh chờ người gõ** thì không có hook nào chạy. Tin nằm trong hộp thư cho tới lượt kế tiếp. Trang phải hiển thị rõ điều này.
- **[Cập nhật sau research 2026-12-06]** Đã xác nhận trên tài liệu chính thức ([báo cáo](../reports/researcher-261206-1134-claude-code-hooks.md)):
  - Stop `decision:block` + `reason` chạy đúng như mô tả. Input có `stop_hook_active`.
  - PostToolUse `additionalContext` chạy đúng như mô tả, giới hạn 10.000 ký tự.
  - Có thêm một đường chính thức: mỗi phiên mở một **socket nhận tin** (`CLAUDE_CODE_MESSAGING_SOCKET`, kèm `CLAUDE_CODE_MESSAGING_TOKEN`; trên Windows là named pipe, cần Claude Code từ v2.1.234). Hook nhận được hai biến này ngay từ SessionStart.
    - Phiên rảnh: tin mở một lượt mới.
    - Phiên bận: Claude đọc tin giữa hai lần gọi tool.
    - Phiên có nhận tin hay không do setting `crossSessionInbound` quyết định.
  - **Hướng ưu tiên mới:** dùng socket để giao tin. Như vậy gửi được tới **cả phiên đang rảnh**, xóa được giới hạn ở trên. Hộp thư qua hook giữ làm đường dự phòng khi socket không dùng được.
  - Tài liệu chưa mô tả format của dòng tin sau dòng auth, và chưa nói rõ một tiến trình không phải tiến trình con của phiên có được tin hay không. Bước 3 bên dưới phải làm rõ hai điểm này.
- **Không có `CLAUDE_PID`** trong tài liệu hook. **[Red Team]** Phase 1 bước 6 chuyển việc đi ngược cây tiến trình vào hook SessionStart, nên PID có thể vẫn là `unknown` với phiên mở trước khi nâng cấp. Bước 7 xử lý trường hợp này.
- An ninh: hook hiện gửi token thô trong header (`X-Office-Hook-Token`, `hooks/send-event.cjs:93`), và chỉ kiểm tra đích là loopback (`hooks/send-event.cjs:32`), nên một listener giả trên 4317 (khi office đang tắt) nhận được mọi thứ hook gửi đi. Bản review ngày 04/12 (W1) đã thu hẹp output của hook vì rủi ro này. Mở rộng output thì phải có xác thực hai chiều.
- **[Red Team]** HMAC chỉ chứng minh ai gửi, không che nội dung. Messaging token cho phép chèn prompt vào phiên đang mở (tài liệu research: trên Windows, có token là đủ). Vì vậy token này không bao giờ được đặt trong body của một sự kiện hook thông thường (quyết định của chủ nhân 2026-12-06, xem plan.md).

## Files

- Modify: `hooks/send-event.cjs`: xác thực HMAC hai chiều có `ts`; whitelist output theo từng sự kiện; **[Red Team]** bắt tay server-chứng-minh-trước cho messaging socket; gửi xác nhận (ack) sau khi in tin
- Modify: `server.js`: hộp thư theo phiên, xác thực HMAC ở `/event`, **[Red Team]** `/event/socket` và `/event/ack`, giao tin trong `handleEvent`, `/session/message` phân nhánh giữa phiên mở và phiên đóng, endpoint đọc hộp thư, **[Red Team]** giải `claude.cmd` sang `node` + `cli.js`
- Modify: `public/app.js`: hiển thị trạng thái tin `chờ` / `đã phát, chưa xác nhận` / `đã giao` / `hết hạn` / `cần mở lại`, kèm ghi chú về phiên rảnh
- Create: `lib/session-inbox.js`: hàng đợi thuần (thêm, phát, xác nhận, trả lại hàng, hết hạn, giới hạn), để test được
- Create: `test/session-inbox.test.js`, `test/hook-auth.test.js`, **[Red Team]** `test/claude-launch.test.js`
- Modify: `lib/hook-manifest.js` (tạo ở phase 1): Stop, PostToolUse, PreToolUse phải đồng bộ; `docs/hooks-setup.md` chỉ trỏ tới manifest

## Steps

**[Red Team]** Thứ tự bước được đổi: xác thực hai chiều (bước 2) phải xong trước spike socket (bước 3), vì spike dùng kênh đó.

1. **Xác nhận cơ chế.** Đọc tài liệu hook hiện hành của Claude Code để xác nhận dạng output của Stop (`decision/reason`), PostToolUse (`additionalContext`) và trường `stop_hook_active`. Nếu khác với mô tả ở trên, sửa các bước 5–6 trước khi code.
2. **Xác thực hai chiều.**
   - Hook không gửi token thô nữa. Hook tạo `nonce` ngẫu nhiên, lấy `ts = Date.now()`, và gửi `X-Office-Hook-Nonce`, `X-Office-Hook-Ts`, `X-Office-Hook-Proto: 2`, cùng **[Red Team]** `X-Office-Hook-Auth = HMAC-SHA256(token, "req\n" + ts + "\n" + nonce + "\n" + sha256(body))`.
   - Server kiểm tra HMAC (so sánh timing-safe). **[Red Team]** Từ chối khi `|now - ts| > 30 s`, khi `ts` nhỏ hơn thời điểm server khởi động (nên bản ghi bắt được trước khi khởi động lại không phát lại được), và khi nonce đã dùng trong cửa sổ 60 s gần nhất. Bộ nhớ nonce chỉ cần giữ trong cửa sổ đó.
   - Server ký câu trả lời: **[Red Team]** `X-Office-Reply-Auth = HMAC(token, "res\n" + nonce + "\n" + sha256(responseBody))`. Tiền tố `req`/`res` khác nhau nên một listener không thể phản chiếu chữ ký của request thành chữ ký của reply. Hook chỉ in output khi chữ ký đúng.
   - **[Red Team]** Hộp thư chỉ được rút cho `session_id` nằm trong body đã ký của chính request đó.
   - **[Red Team] Lệch phiên bản.** Hook được Claude Code chạy lại từ repo ở mỗi sự kiện, nên sau `git pull` thì hook mới chạy ngay, còn server cũ vẫn chạy tới khi khởi động lại. Không giữ đường lùi gửi token thô (đường đó lại đưa token cho listener giả). Thay vào đó:
     - hook mới nhận 403 thì thoát với mã khác 0 và in một dòng ra stderr: "AgentOffice: server đang chạy bản cũ, hãy khởi động lại server", để lỗi hiện ra thay vì im lặng;
     - server mới gặp request không có `X-Office-Hook-Proto: 2` thì từ chối và ghi log một lần, rõ ràng;
     - `docs/hooks-setup.md` ghi "khởi động lại server sau mỗi lần cập nhật".
   - Bỏ cờ `CLAUDE_OFFICE_LEGACY_HOOK_AUTH`: cờ phía server không giúp được trường hợp lệch thật sự xảy ra (hook mới, server cũ).
3. **Spike socket nhận tin, nửa ngày, trên máy thật** (sau bước 2).
   - **[Red Team] Bắt tay server-chứng-minh-trước.** Hook SessionStart (async) gửi sự kiện đã ký như bình thường, **không** kèm socket hay messaging token. Chỉ khi chữ ký `X-Office-Reply-Auth` của câu trả lời đúng (tức server đã chứng minh biết hook token qua nonce do hook chọn), hook mới gửi một request đã ký thứ hai tới `POST /event/socket` với `{session_id, socket, token}`. Nếu chữ ký sai, thiếu, hoặc request lỗi thì hook không gửi gì thêm.
   - **[Red Team] Kiểm tra đường dẫn pipe** ở cả hook và server: chỉ nhận named pipe cục bộ dạng `\\.\pipe\<tên>` với tên chỉ gồm `[A-Za-z0-9._-]`. Từ chối đường dẫn UNC hoặc máy khác (`\\host\...`), đường dẫn có `/`, `..`, hay ký tự khác. Server không bao giờ `net.connect` tới đường dẫn chưa qua kiểm tra này (tránh lộ NTLM qua SMB).
   - **[Red Team]** Server lưu hai giá trị trong một `Map` riêng theo phiên (`messagingSockets`), **không** gắn vào object agent (vì `publicAgent` là danh sách loại trừ, `server.js:1447-1451`, nên một field mới quên khai báo sẽ lộ qua `/state`). Không lưu ra đĩa, không đưa vào snapshot hay log. Xóa khỏi `Map` khi phiên rời đi.
   - Từ server, kết nối pipe, gửi dòng auth rồi thử các format tin, bắt đầu bằng `{"type":"message","text":…}` và đối chiếu với `/status` cùng tài liệu cross-session messaging.
   - **[Red Team]** Chạy spike với setting mặc định của chủ nhân, gồm cả một phiên ở chế độ bypass permissions, để biết tin từ tiến trình không phải tiến trình con có bị giữ lại chờ duyệt (`crossSessionInbound`) hay không. Plan không tự đổi setting của chủ nhân.
   - Ghi kết quả vào `plans/reports/`, gồm format đúng, hành vi khi phiên rảnh và khi phiên bận, và ảnh hưởng của `crossSessionInbound`.
   - **Nếu spike chạy được:** `/session/message` cho phiên đang mở đi qua socket trước, hộp thư hook chỉ là dự phòng. **[Red Team]** Ghi pipe thành công không có nghĩa là đã giao: tin qua socket ở trạng thái `issued` ("đã gửi, chưa xác nhận") cho tới khi lần quét transcript thấy mã tin (xem bước 4).
   - **Nếu không chạy được, hoặc tin bị giữ lại chờ duyệt:** giữ nguyên các bước dưới đây, và không gửi messaging token đi đâu cả.
4. **Hộp thư** (`lib/session-inbox.js`): theo sessionId, tối đa 5 tin, mỗi tin ≤ 4000 ký tự, TTL 30 phút. Mỗi tin có `id`, `t`, `text`, `status`. Giữ trong RAM. Nếu server khởi động lại thì tin đang chờ bị mất, và trang báo "mất khi khởi động lại". Không lưu ra đĩa, vì đây là nội dung nhạy cảm.
   - **[Red Team] Trạng thái hai pha:** `queued` → `issued` (ghi kèm nonce của request đã nhận tin) → `delivered`. Một tin chỉ thành `delivered` khi hook gửi xác nhận (bước 6). Nếu không có xác nhận trong 15 s, tin trở về `queued` để giao lại; sau 3 lần phát không được xác nhận thì thành `failed`. Hết TTL thì `expired`.
   - **[Red Team]** Mỗi tin được bọc kèm mã `#<id>`, nên nếu xác nhận bị mất mà tin vẫn tới Claude thì lần giao lại có thể nhận ra là trùng. Giao ít nhất một lần (at-least-once) được chọn thay cho mất tin im lặng.
5. **Giao tin trong `handleEvent`:**
   - `PostToolUse` hoặc `PostToolUseFailure` của luồng chính (không có `agent_id`): lấy các tin `queued`, ghép lại, trả `additionalContext`, và chuyển chúng sang `issued`. **[Red Team]** Body trả về có thêm `inboxIds` để hook biết cần xác nhận tin nào; hook không in trường này.
   - `Stop` của luồng chính: nếu còn tin thì trả `decision:block` + `reason`. Nếu `stop_hook_active` là true và hộp thư rỗng thì không làm gì, để tránh vòng lặp. **[Red Team]** Khi trả `block`, trạng thái nhân vật giữ `working` ("Đọc tin của chủ nhân"), không đặt `done`/"Xong task!" như nhánh Stop hiện nay (`server.js:800`).
   - Nội dung tin được bọc bằng một câu cố định: "Tin nhắn của chủ nhân gửi qua AgentOffice lúc HH:MM (#id): …". Đây là chỉ dẫn hợp lệ từ chủ nhân, không phải dữ liệu bên ngoài.
   - Soft-stop (`continue:false`) được ưu tiên hơn hộp thư.
6. **Whitelist trong hook:** `outputFor(event, hook)` chỉ cho ra ba dạng: `continue:false` + `stopReason`; Stop `decision:block` + `reason` (≤ 4000 ký tự); PostToolUse `hookSpecificOutput.additionalContext` (≤ 4000 ký tự). Mọi thứ khác bị bỏ. Hook đọc tên sự kiện từ chính payload stdin của nó, không tin tên sự kiện do server trả về.
   - **[Red Team] Xác nhận:** sau khi `stdout.write` của output đã flush (callback của write), hook gửi một request đã ký tới `POST /event/ack` với `{session_id, ids}`, timeout 500 ms, rồi mới thoát. Nếu output không được in (chữ ký sai, quá giới hạn, timeout) thì không gửi xác nhận, và server sẽ trả tin về hàng đợi.
7. **`/session/message`:**
   - **[Red Team]** Phiên đang có mặt trong office, PID đã biết và `claudeProcessState` là `'claude'`: xếp vào hộp thư (hoặc gửi qua socket nếu bước 3 thành công), trả `{queued:true, idle: status!=='working'}`.
   - **[Red Team]** PID đã biết mà tiến trình đã chết: đi thẳng luồng `--resume`.
   - **[Red Team]** PID chưa biết: xếp vào hộp thư. Nếu sau 2 phút không có sự kiện hook nào từ phiên đó, tin chuyển sang trạng thái `cần mở lại` và trang hiện nút "Mở lại bằng --resume" kèm nội dung tin. Như vậy phiên đóng bằng nút X mà không có SessionEnd không làm mất tin trong 30 phút.
   - Phiên đã rời đi: giữ luồng `--resume` như cũ.
   - Bỏ lỗi "Phiên đang bận" cho phiên đang mở, vì tin sẽ được giao ở ranh giới tool.
   - **[Red Team]** Phiên đang mở vẫn phải qua `underAllowedRoot(c.cwd)` như luồng resume. Giới hạn tối đa 6 tin mỗi phút cho mỗi phiên. Mỗi tin xếp vào hộp thư hoặc gửi qua socket đều ghi một dòng vào log của phiên trên trang ("Tin từ trang lúc HH:MM, #id"), để chủ nhân luôn thấy tin nào đã được đưa vào phiên.
   - **[Red Team]** Chỉ phiên có `provider === 'claude'` (phase 3) được nhận tin.
8. **Đọc trạng thái hộp thư:** `GET /session/inbox?id=` (cần page token) trả về danh sách tin cùng trạng thái. Snapshot chỉ có `inboxCount`, không có nội dung.
9. **Lý do thất bại ở luồng resume:** gộp các lỗi về thư mục ngoài roots và không có `claude.exe`.
   - **[Red Team] Máy chỉ có `claude.cmd` (bản npm).** Không bao giờ chạy file `.cmd` qua `cmd.exe` hay PowerShell, vì `cmd.exe` phân tích lại prompt (lỗi loại BatBadBut, CVE-2024-27980) và nội dung Jira/Chat đi vào prompt qua `/tasks/dispatch` (`lib/tasks.js:507`). Thay vào đó, giải `claude.cmd` ra gói npm thật: tìm `node_modules\@anthropic-ai\claude-code\cli.js` tương đối với thư mục chứa `claude.cmd` (xác nhận đường dẫn bằng cách đọc nội dung shim trên máy thật), kiểm tra file tồn tại, là đường dẫn tuyệt đối cục bộ (không UNC, không ký tự điều khiển hay ngoặc kép, giống kiểm tra ở `server.js:1064`). Rồi chạy `node.exe` (chính `process.execPath` của server) với `cli.js` làm đối số đầu, theo cùng đường khởi chạy và cùng cách thoát đối số như `claude.exe` hiện nay (`server.js:1088-1110`), để prompt chỉ đi vào argv của một file `.exe`.
   - **Quyết định của chủ nhân (2026-12-06): giữ launcher hiện có.** Dòng lệnh `cmd.exe` chỉ chứa tiêu đề cố định và script PowerShell đã mã hóa base64 (`-EncodedCommand`). Prompt được đọc từ file tạm bên trong script, rồi chuyển cho `& <exe> [cli.js] -- $prompt`. Nội dung từ Jira hay Chat không bao giờ nằm trên dòng lệnh mà `cmd.exe` hay PowerShell phân tích. Không viết launcher mới; chỉ cho `openSession` nhận thêm `cli.js` làm đối số đầu khi chạy bằng `node.exe`.
   - Nếu không giải được thì báo lỗi rõ ràng kèm cách sửa: cài bản `claude.exe` native, hoặc đặt `CLAUDE_OFFICE_CLAUDE_EXE`, hoặc thêm root qua `CLAUDE_OFFICE_ROOTS`.
10. Cập nhật ghi nhớ threat model của code-reviewer (`.claude/agent-memory/code-reviewer/project_agentoffice-threat-model.md`) theo quyết định mới, **[Red Team]** gồm mô hình máy một người dùng (plan.md, Context).

## Verification

- `node --test test/session-inbox.test.js test/hook-auth.test.js test/claude-launch.test.js`. Phải phủ:
  - hết hạn, giới hạn 5 tin, chữ ký sai thì hook không in gì, nonce dùng lại bị từ chối, output ngoài whitelist bị bỏ;
  - **[Red Team]** `ts` lệch quá 30 s bị từ chối; request có `ts` trước thời điểm server khởi động bị từ chối (phát lại sau khởi động lại); chữ ký request chép sang header reply không qua được kiểm tra của hook;
  - **[Red Team]** tin `issued` không có xác nhận trong 15 s quay về `queued`; hook timeout thì tin được giao lại; xác nhận đúng thì `delivered`; 3 lần không xác nhận thì `failed`;
  - **[Red Team]** Stop trả `block` thì trạng thái nhân vật vẫn `working`;
  - **[Red Team]** đường dẫn pipe `\\host\pipe\x`, `\\.\pipe\..\x`, `C:\x` bị từ chối ở cả hook và server;
  - **[Red Team]** giải `claude.cmd` ra `node` + `cli.js` với một cây thư mục giả; một prompt chứa `"%&|<>^!` đi nguyên vẹn vào argv của tiến trình con và không có tiến trình `cmd.exe` nào phân tích nó; `.cmd` không giải được thì báo lỗi có cách sửa; dòng lệnh `cmd.exe` mà `openSession` tạo ra chỉ gồm tiêu đề cố định và base64, không chứa chuỗi nào của prompt hay của đường dẫn `cli.js`.
- Test listener giả: một server giả trên cổng tạm trả `{hook:{decision:'block',reason:'x'}}` mà không có chữ ký đúng. `send-event.cjs` (với `CLAUDE_OFFICE_URL` trỏ tới server giả) không in gì, và listener giả không nhận được token thô. **[Red Team]** Chạy cả với một sự kiện SessionStart có đặt `CLAUDE_CODE_MESSAGING_SOCKET` và `CLAUDE_CODE_MESSAGING_TOKEN` giả: listener giả không nhận được messaging token hay đường dẫn socket trong bất kỳ request nào.
- **[Red Team]** Test lệch phiên bản: hook mới gặp server trả 403 thì thoát mã khác 0 và in dòng hướng dẫn ra stderr.
- **[Red Team]** Test server: `/session/message` tới phiên đang mở có `cwd` ngoài roots bị từ chối; tin thứ 7 trong một phút bị từ chối; tin tới id agy bị từ chối.
- Máy thật:
  - (a) Phiên đang chạy một task dài, gửi tin từ trang: tin được giao ở PostToolUse kế tiếp, Claude phản hồi theo tin, và trang chuyển sang `đã giao` sau khi có xác nhận.
  - (b) Phiên vừa xong lượt: tin được giao ở Stop, Claude chạy tiếp, nhân vật không hiện "Xong task!" trong lúc đó.
  - (c) Phiên rảnh: trang hiện "chờ lượt kế tiếp" (hoặc tin mở lượt mới nếu socket chạy được).
  - (d) Phiên đã đóng: resume như cũ. **[Red Team]** (e) Đóng terminal bằng nút X rồi gửi tin: trong ≤ 2 phút trang hiện "Mở lại bằng --resume".

## Risk / Rollback

- Rủi ro: Stop-block làm Claude chạy thêm một lượt, tốn token. Chỉ xảy ra khi có tin. **[Red Team]** Vì giao ít nhất một lần, một tin có thể tới hai lần nếu xác nhận bị mất; mã `#id` giúp nhận ra trùng.
- **[Red Team]** Rủi ro: lệch phiên bản hook/server làm mọi sự kiện bị từ chối cho tới khi khởi động lại server. Lỗi hiện ra qua stderr của hook và log server, không còn im lặng.
- **[Red Team]** Rủi ro chấp nhận theo mô hình một người dùng: tiến trình nào gọi được `GET /` trên loopback cũng lấy được page token. Trên máy một người dùng, tiến trình đó đã có quyền của chủ nhân. Phòng thủ cho người dùng OS khác chỉ làm khi rẻ (`underAllowedRoot`, giới hạn tần suất, log hiển thị).
- **[Red Team]** Rủi ro: spike cho thấy tin socket bị giữ chờ duyệt ở phiên bypass. Khi đó dùng hộp thư hook, không đổi setting của chủ nhân.
- Rollback: tắt hộp thư bằng biến môi trường `CLAUDE_OFFICE_INBOX=0`, để `/session/message` quay về hành vi cũ. **[Red Team]** Tắt riêng đường socket bằng `CLAUDE_OFFICE_SOCKET=0`; khi đó server bỏ qua `/event/socket` và hook không gửi gì thêm sau SessionStart. Giải `claude.cmd` có thể bỏ riêng mà không ảnh hưởng luồng `claude.exe`.


## Kết quả khi làm (2026-12-06)

**Đã làm**

- Bước 1: đối chiếu tài liệu hook và cross-session messaging hiện hành: Stop `decision:block` + `reason`, PostToolUse `additionalContext`, `stop_hook_active` đúng như mô tả. Không phải sửa bước 5–6.
- Bước 2: [`lib/hook-auth.js`](../../lib/hook-auth.js) (mới). Hook không gửi token thô nữa: request ký HMAC (`req`/`ts`/nonce/sha256 body), header `X-Office-Hook-Proto: 2`. Server kiểm tra timing-safe, từ chối `ts` lệch > 30 s, `ts` trước lúc server khởi động, nonce dùng lại trong 60 s. Câu trả lời 200 có `X-Office-Reply-Auth` (tiền tố `res`). Hook nhận 403 thì thoát mã 1 và in "AgentOffice: server đang chạy bản cũ, hãy khởi động lại server". Server gặp request không có proto 2 thì từ chối và ghi log một lần. Không còn đường lùi token thô.
- Bước 3: spike socket trên máy thật, xem [báo cáo spike](../reports/spike-261206-1423-claude-messaging-socket.md). Socket chạy được (phiên bận và phiên rảnh), nên socket là đường chính, hộp thư hook là dự phòng. Bắt tay server-chứng-minh-trước: câu trả lời đã ký của SessionStart có `socket: true` thì hook mới gửi `POST /event/socket`. Server giữ địa chỉ trong `messagingSockets` (Map riêng), xóa khi phiên rời đi.
- Bước 4: [`lib/session-inbox.js`](../../lib/session-inbox.js) (mới): 5 tin/phiên, 4000 ký tự, TTL 30 phút, `queued → issued → delivered`, trả lại hàng sau 15 s không ack, `failed` sau 3 lần, `resume` khi phiên đi mất hoặc im 2 phút (PID chưa biết), `reopened`. Chỉ trong RAM.
- Bước 5: `handleEvent` giao tin ở PostToolUse/PostToolUseFailure của luồng chính và ở Stop (`decision:block`, nhân vật giữ `working` "Đọc tin của chủ nhân"). Soft-stop được ưu tiên. Mỗi tin được bọc câu cố định có `(#id)`.
- Bước 6: hook chỉ in ba dạng (`outputFor`), tên sự kiện lấy từ stdin; sau khi flush thì gửi `POST /event/ack` (timeout 500 ms).
- Bước 7: `/session/message` phân nhánh: phiên mở có PID sống hoặc chưa biết thì vào phiên (socket hoặc hộp thư); PID đã chết thì đi `--resume`; phiên đã rời đi giữ `--resume`; `{reopen: id}` mở lại phiên với tin ở trạng thái `cần mở lại`. Giữ `underAllowedRoot`, 6 tin/phút/phiên, ghi log "Tin từ trang lúc HH:MM, #id", chỉ phiên `provider === 'claude'`. Bỏ lỗi "Phiên đang bận" khi hộp thư bật.
- Bước 8: `GET /session/inbox?id=` (page token). Snapshot chỉ thêm `inboxCount`, `inboxSocket` (boolean) và `inboxEnabled`.
- Bước 9: [`lib/claude-launch.js`](../../lib/claude-launch.js) (mới). Shim npm thật (đọc từ bản cài `@anthropic-ai/claude-code` 2.1.337 vào thư mục tạm) chạy `node_modules\@anthropic-ai\claude-code\bin\claude.exe`, không phải `cli.js`: office chạy thẳng exe đó; shim kiểu cũ trỏ tới `cli.js` thì chạy `node.exe` (chính `process.execPath`) + `cli.js`. Không bao giờ chạy `.cmd`. Lỗi kèm cách sửa (`claude install`, `CLAUDE_OFFICE_CLAUDE_EXE`; lỗi thư mục kèm `CLAUDE_OFFICE_ROOTS`). Launcher giữ nguyên, chỉ tách ra lib để test.
- Bước 10: cập nhật ghi nhớ threat model của code-reviewer.
- Trang (`public/app.js`): trạng thái từng tin `chờ` / `đã phát, chưa xác nhận` / `đã giao` / `hết hạn` / `không giao được` / `cần mở lại` (nút "Mở lại bằng --resume") / `mất khi khởi động lại`, ghi chú phiên rảnh "chờ lượt kế tiếp". `docs/hooks-setup.md` thêm mục lệch phiên bản và chat tới phiên đang mở.

**File:** `hooks/send-event.cjs`, `server.js`, `public/app.js`, `lib/transcript-scan.js` (thu mã `#id` trong transcript), `lib/hook-manifest.js` (ghi chú các sự kiện phải đồng bộ), `scripts/simulate-events.cjs` (chú thích), `docs/hooks-setup.md`; mới: `lib/hook-auth.js`, `lib/session-inbox.js`, `lib/claude-launch.js`, `test/hook-auth.test.js`, `test/session-inbox.test.js`, `test/claude-launch.test.js`, `test/chat-inbox.test.js`. `test/hook-order.test.js` và `test/external-session.test.js` đổi sang request đã ký (hợp đồng `/event` đổi có chủ đích).

**Test:** `npm test` 68/68 qua (phase này thêm 33 test: session-inbox 8, hook-auth 11, claude-launch 5, chat-inbox 9).

**Quyết định khi làm**

- Kiểm tra pipe chấp nhận thêm `\\.\pipe\LOCAL\<tên>`, vì Claude Code thật dùng dạng này.
- Giới hạn output của hook là 4200 ký tự (không phải 4000): một tin 4000 ký tự cộng câu bọc cố định luôn vừa; Claude Code nhận tới 10.000.
- Tin qua socket thành `đã giao` khi `UserPromptSubmit` mang `#id` (Claude Code bắn sự kiện này cho tin peer) hoặc khi transcript có `#id`; không giao lại qua socket.
- Thêm `test/chat-inbox.test.js` cho luồng server đầu-cuối (ngoài ba file test plan nêu).
- `CLAUDE_OFFICE_SOCKET=0` cũng được hook đọc (ngoài việc server không hỏi địa chỉ).

**Kiểm chứng trên máy thật** (server thử 4394, `claude -p --settings <file tạm>` / phiên tương tác trong cửa sổ riêng, hook trỏ về 4394 qua wrapper đặt home tạm):

- (a) Phiên đang chạy tool, đường hook: tin giao ở PostToolUse kế tiếp, ack về, trang `đã giao`, câu trả lời có PAPAYA. Đường socket: tin đọc giữa hai tool, `đã giao` khi UserPromptSubmit mang `#id`, câu trả lời có LYCHEE.
- (b) Tin gửi khi phiên đang trả lời không dùng tool: Stop trả `block`, nhân vật "Đọc tin của chủ nhân" (không có "Xong task!" xen giữa), Claude viết thêm MANGO.
- (c) Phiên rảnh: qua socket mở lượt mới (KIWI, `đã giao` từ transcript); đường hook trả `idle: true`, tin `chờ`.
- (e) Phiên PID chưa biết, đóng cứng (không SessionEnd): tin chuyển `cần mở lại` sau 2 phút 4 giây; nút mở lại chạy `claude --resume <id> -- "<tin>"` đúng đối số.
- `claude.cmd`: qua `/session/new` thật (cmd start → Windows Terminal → PowerShell), prompt chứa `"%&|<>^!`, `%PATH%`, `` `whoami` ``, xuống dòng tới argv của `node.exe` + `cli.js` nguyên vẹn; tiến trình cha là `powershell.exe`, không có `cmd.exe` phân tích prompt. Shim npm thật giải ra `bin\claude.exe`.
- Trang tải qua 4394 (HTML, `app.js`), Edge headless không có lỗi console.

**Còn lại trên máy thật**

- Spike với phiên ở chế độ bypass permissions (lệnh chạy bị bộ phân loại auto mode từ chối trong phiên làm việc này).
- (d) Mở lại phiên đã đóng bằng `--resume`: terminal mở với đúng đối số, nhưng trong 60 s transcript không có câu trả lời (có thể cửa sổ đang chờ một hộp thoại của Claude Code). Chủ nhân cần nhìn cửa sổ một lần để xác nhận; luồng này không đổi so với trước ngoài cách tìm chương trình.
