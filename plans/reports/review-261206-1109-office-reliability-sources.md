# Review AgentOffice: Gemini, chat tới terminal, lag, kết nối nguồn

Ngày: 2026-12-06 · Chế độ: đọc code (read-only). Không chạy server: máy này không cài hook `send-event` và cổng 4317 không mở. Office thật chạy ở máy khác (D:\Project\git).

## Kết luận

Kiến trúc hiện tại (1 server Node không dependency + hook + module `lib/`) vẫn mở rộng được. Cả 4 vấn đề đều có nguyên nhân cụ thể trong code, không cần viết lại:

1. **Lag** đến chủ yếu từ việc server làm việc nặng đồng bộ trên đường đi của hook. Hook của Claude Code chạy đồng bộ, nên mỗi lần gọi tool, Claude phải chờ server trả lời (tối đa 3 s). Khi server chậm, chính terminal Claude cũng thấy giật.
2. **Gemini không được nhận ra** vì parser chỉ khớp một dạng lệnh hẹp (`gemini|agy ... -p`), còn `agy` chạy độc lập thì office không có nguồn tín hiệu nào. Thêm vào đó, khi hook timeout vì lag thì sự kiện bị mất luôn.
3. **Chat không tới terminal** là do thiết kế: chat chỉ mở một terminal **mới** bằng `claude --resume`, và bị chặn khi phiên vẫn đang mở. Có thêm vài điều kiện làm chat thất bại mà người dùng không thấy rõ lý do.
4. **Kết nối nguồn** đã gọi API trực tiếp (không chạy script của skill). Tuy vậy credential, OAuth của Google Chat, whitelist space và nội dung prompt sinh ra vẫn phụ thuộc vào skill Claude.

## 1. Lag: nguyên nhân theo mức ảnh hưởng

| # | Vị trí | Vấn đề |
|---|---|---|
| L1 | `server.js:1631-1639`, `handleEvent` → `ensureClaude` → `scanTranscript` (`server.js:95`) | Đọc transcript đồng bộ ngay trong request của hook, mỗi lần tối đa 4 MB một khúc, và lặp tới hết file. Lần quét đầu một transcript lớn chặn event loop. Mọi hook đang chờ (timeout 3 s ở `hooks/send-event.cjs:15`) sẽ chậm theo hoặc bị bỏ. |
| L2 | `broadcast()` `server.js:1486` | Mỗi sự kiện hook dựng lại **toàn bộ** snapshot (agents, 300 dòng log, snapshot của module tasks/sources) và gửi cho mọi tab, không gộp và không bỏ qua khi snapshot không đổi. Một phiên gọi nhiều tool sẽ sinh hàng chục lần serialize mỗi giây. |
| L3 | Interval 5 s ở `server.js:1155` | Quét lại mọi transcript và mọi thư mục workflow (`readdirSync`, `statSync`, đọc **lại toàn bộ** `journal.jsonl` khi file đổi, `server.js:1418`), rồi `broadcast()` vô điều kiện. |
| L4 | `findClaudePid` `server.js:938` | Spawn PowerShell `Get-CimInstance Win32_Process` cho cả máy (code ghi nhận có thể quá 10 s). Chỉ chạy khi thiếu `CLAUDE_PID`, nhưng mỗi phiên vẫn thử lại sau 60 s. |
| L5 | ccusage `server.js:1198-1283` | Mỗi 5 phút chạy ccusage (khoảng 20 s CPU). Nếu bản global cũ hơn 20.1 thì phải dùng `npx ccusage@latest`, mất hơn 1 phút mỗi lượt. Blocks chạy mỗi 60 s. |
| L6 | Hook process | Mỗi sự kiện khởi động một tiến trình `node`, trên Windows mất khoảng 60–150 ms, và Claude chờ đồng bộ. Các sự kiện không cần câu trả lời (SessionStart, UserPromptSubmit, SubagentStart, SessionEnd) vẫn chạy đồng bộ. |
| L7 | `readChatTurns` `server.js:156` | Đọc ngược đồng bộ tối đa 32 MB mỗi lần mở chat. |

Client (`public/app.js:1278`) đã throttle render 300 ms nên không phải nguồn lag chính. Dù vậy mỗi message vẫn `JSON.parse` toàn bộ snapshot.

Hiện chưa có số đo nào. Bước đầu tiên của plan là thêm số đo, gồm độ trễ event loop, thời gian xử lý mỗi hook và kích thước broadcast, để biết nguyên nhân nào chiếm phần lớn trên máy thật.

## 2. Gemini / agy không được nhận ra

Cơ chế hiện tại (`server.js:504-585`): chỉ khi Claude gọi tool Bash/PowerShell với lệnh có segment bắt đầu bằng `gemini`/`agy` **và** có cờ `-p`/`--prompt`.

Các trường hợp bị lọt:

- Prompt dạng positional (`gemini "làm X"`), hoặc prompt qua stdin (`Get-Content f | gemini`, `echo x | agy`). `PROMPT_FLAG` bắt buộc phải có `-p`.
- Gán biến trong PowerShell: `$out = gemini -p "..."`. Segment bắt đầu bằng `$out =` nên regex không khớp. Đây là dạng rất hay gặp khi Claude dùng PowerShell.
- Gọi gián tiếp: `npx @google/gemini-cli`, `node ...\gemini.js`, `cmd /c gemini ...`, `pwsh -Command "gemini ..."`, `bash -c '...'`, `Start-Process agy -ArgumentList ...`, `timeout 600 gemini ...`.
- Lệnh dài hơn 900 KB thì bị hook cắt. Phần đầu được giữ nên ảnh hưởng nhỏ.
- `agy` chạy độc lập trong terminal riêng: office không có nguồn tín hiệu nào. Máy này có `agy` 1.5.16, ghi `~/.gemini/antigravity-cli/history.jsonl` (các khóa `display, timestamp, workspace, type`) và `presence/*.lock`, `conversations/<uuid>.lock`. Đây có thể là nguồn để theo dõi, nhưng cần spike xác nhận ý nghĩa của các file lock.
- Model mặc định của agy viết cứng là `'Gemini 4 Neon'` (`server.js:569`), trong khi `~/.gemini/antigravity-cli/settings.json` có khóa `model`.
- Khi hook timeout vì lag (L1), PreToolUse bị mất, nên nhân vật gemini không bao giờ được tạo.

Repo không có test. Parser lại nằm trong `server.js` (file có side effect `listen`), nên muốn test được phải tách parser ra.

## 3. Chat không tới terminal

Luồng hiện tại: `POST /session/message` → `resumeSession` (`server.js:1679`) → `openSession` mở cửa sổ mới chạy `claude --resume <id> -- "<tin>"`.

Các điểm làm chat thất bại:

- **Phiên đang mở** (`proc === 'claude'`): bị từ chối, kèm thông báo "hãy gõ trực tiếp ở đó". Đây là trường hợp phổ biến nhất, và là quyết định thiết kế ngày 04/12. Chủ nhân đã đổi sang hướng hộp thư qua hook (06/12).
- **Phiên đang bận** (đang working, hoặc còn subagent đang working): bị từ chối.
- **Thư mục ngoài roots**: chỉ có `D:\Project\git\*` và `D:\Brainstorm` (`server.js:1018`). Phiên ở thư mục khác (ví dụ `N:\...`) không chat được.
- **Không tìm thấy claude.exe**: chỉ nhận `.exe` (ở `~/.local/bin`, hoặc trong PATH). Bản cài bằng npm (`claude.cmd`) sẽ thất bại.
- **Kiểm tra PID quá 30 s, ra `unknown`**: báo lỗi "thử lại sau".
- **Cửa sổ mở nhưng không thấy**: `start wt.exe` từ server chạy ẩn. Code đã có xử lý, nhưng chưa xác minh trên máy thật.

Cơ chế khả thi cho phiên đang mở: Claude Code cho hook trả về `decision: "block"` + `reason` ở **Stop** (Claude chạy tiếp với lý do đó như chỉ dẫn), và `hookSpecificOutput.additionalContext` ở **PostToolUse**. Như vậy tin được giao ở ranh giới lượt kế tiếp của phiên. Giới hạn: phiên đang **rảnh, chờ người gõ** thì không có hook nào chạy, nên tin chỉ tới khi có lượt mới.

Vấn đề an ninh: bản review 04/12 (W1) đã cố ý thu hẹp output của hook về `continue:false`, vì ai chiếm được cổng 4317 thì có thể điều khiển Claude. Hiện hook gửi nguyên token trong header, nên một listener giả cũng nhận được token. Muốn mở rộng output thì phải xác thực hai chiều (HMAC trên nonce, không gửi token thô).

## 4. Kết nối nguồn: phụ thuộc vào skill Claude

Phần đã độc lập: Jira, GitLab, Google Chat đều gọi REST trực tiếp bằng `https` (`lib/sources.js`), không chạy script của skill. Jira và GitLab có fallback qua biến môi trường (`JIRA_*`, `GITLAB_*`).

Phần còn phụ thuộc:

| # | Chỗ | Phụ thuộc |
|---|---|---|
| S1 | `lib/sources.js:18-23` | Đọc credential từ file cấu hình của skill: `~/.claude/.jira`, `.gitlab`, `.gchat`. Format do skill quyết định, nên skill đổi format là office hỏng. |
| S2 | `gchatAccessToken` `lib/sources.js:587` | Refresh token Google Chat phải do `gchat.py auth` của skill tạo. Office không có luồng OAuth riêng. Khi refresh token hết hạn hoặc bị thu hồi, chỉ có thể sửa bằng skill. |
| S3 | `gchatConfig().readable` | Whitelist space được đọc nằm trong config của skill. Trang office không tự quản lý được. |
| S4 | `GCHAT_STATE_FILE` | Đọc `processed` từ `inbox-state.json` của skill, nên hai hệ thống dùng chung trạng thái. |
| S5 | Prompt sinh ra (`lib/sources.js:464, 512, 531, 657`) | Ra lệnh cho phiên Claude "dùng skill jira/gitlab/google-chat". Máy không có skill thì task không chạy được. |
| S6 | Thông báo lỗi | Hướng người dùng tới skill ("chạy gchat.py auth"). |
| S7 | Không có kiểm tra kết nối | Ngoài lần quét thử, không có nút "Test" riêng để kiểm credential khi nhập. |

Hướng đề xuất (phase 5):

- Office tự giữ kho credential riêng (biến môi trường → kho của office → nhập một lần từ file skill khi chủ nhân bấm).
- Google Chat có luồng OAuth loopback riêng (PKCE, scope chỉ đọc).
- Whitelist và trạng thái chuyển về `data/sources.json`.
- Prompt không nhắc tên skill, mà tự đưa đủ ngữ cảnh: mô tả, link, trạng thái pipeline.

Lưu ý: ghi nhớ threat model ngày 04/12 ghi "credential lấy từ config của skill" là quyết định của chủ nhân. Yêu cầu ngày 06/12 là quyết định mới, thay cho quyết định đó.

## Những điểm tốt nên giữ

- Kiểm tra an ninh đầy đủ: token trang, Origin/Host, hook token, path transcript chỉ dưới `~/.claude/projects`, prompt bên ngoài được bọc trong khối `UNTRUSTED-<random>`.
- Interface module (`init/actions/gets/snapshot/onSessionStart`) đủ dùng cho nguồn `agy` và connector mới, không cần thêm registry.
- Quét transcript tăng dần theo offset là đúng hướng, chỉ thiếu giới hạn số byte mỗi lần.

## Câu hỏi còn mở

- Kho credential của office: file JSON trong `%APPDATA%\claude-office` (chỉ có ACL của user) là đủ, hay cần mã hóa DPAPI (phải spawn PowerShell mỗi lần đọc)?
- Phiên đang rảnh chờ nhập: chấp nhận tin chờ tới lượt kế tiếp, hay muốn spike thêm cách gõ phím vào console (WriteConsoleInput)?
- Trên máy thật, ccusage global là bản nào? Nếu thấp hơn 20.1 thì L5 là nguồn lag lớn.
