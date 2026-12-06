---
phase: 3
title: "Theo dõi agy chạy độc lập"
status: done
priority: P2
effort: "1.5-2d"
dependencies: [1]
---

# Phase 3: Theo dõi agy chạy độc lập

## Goal

Một phiên Antigravity CLI (`agy`) mà chủ nhân tự mở trong terminal riêng xuất hiện trên bản đồ như một nhân vật điều phối có `provider: 'agy'`, có trạng thái làm việc hoặc rảnh, và rời đi khi phiên đóng. Không cần Claude và không cần hook. **[Red Team]** Hàm dùng chung `upsertExternalSession` là sản phẩm bắt buộc của phase này, kể cả khi spike agy thất bại.

## Context

`agy` không có hệ thống hook. **[Red Team]** Kiểm tra `~/.gemini/antigravity-cli/` trên máy này (agy 1.5.16, ngày 2026-12-06, không có tiến trình `agy.exe` nào đang chạy) cho thấy:

- `history.jsonl`: các khóa là `display, timestamp, workspace`, có khi thêm `conversationId`, và chỉ dòng slash command mới có `type=slash_command`. Prompt thường không có `type`. Một số dòng không có `conversationId`, nên không phải lúc nào cũng nối được prompt với phiên.
- `presence/` có 8 file `<uuid>.lock` rỗng, ngày 12–24/11, trong khi không có agy nào chạy. **Lock không bị xóa khi phiên kết thúc**, nên "lock biến mất" không phải tín hiệu rời đi.
- `conversations/` chỉ có `.db`, `.db-shm`, `.db-wal`, không có `<uuid>.lock`.
- Thời gian sửa của `.db-shm` bị tiến trình khác chạm vào, nên mtime không phải tín hiệu hoạt động theo phiên.
- `cli.log` (symlink tới `log/cli-*.log`).

Vì vậy tín hiệu "đang mở" phải dựa vào **sự có mặt của tiến trình `agy.exe`** (thư mục làm việc hoặc dòng lệnh), kết hợp với hoạt động mới trong `history.jsonl`/`conversations/*.db`. Spike ở bước 1 xác nhận điều này.

**[Red Team]** Server hiện chọn điều phối chỉ theo `kind === 'claude'` (`ownerOf` `server.js:1653`, `coordinatorOf` `:1657`, `chatSession` `:1665`), và `removeSession` đưa mọi phiên có `cwd` vào `recentSessions` (`server.js:834-848`). Một id agy là UUID nên qua được kiểm tra của `resumeSession` (`server.js:1679`).

## Files

- Create: `lib/agy-watch.js`: module theo interface có sẵn (`init(ctx)`, `snapshot()`)
- Modify: `server.js`:
  - thêm module vào danh sách `modules`;
  - **[Red Team]** thêm hàm `upsertExternalSession({provider, sessionId, cwd, status, activity, model})` và `removeExternalSession(id)` vào `ctx`;
  - **[Red Team]** gán `provider: 'claude'` cho mọi phiên Claude; thêm kiểm tra `provider === 'claude'` ngay trong `chatSession`, `resumeSession`, `openSession` (khi có `resume`), `killSession` (`server.js:1125`) và nhánh `/session/stop` (`server.js:1739`); `removeSession` không đưa phiên khác Claude vào `recentSessions`
- Modify: `public/app.js`: sprite và nhãn theo `provider: 'agy'`; ẩn nút chat, kill, stop và resume cho loại này (chỉ là giao diện; chặn thật nằm ở server)
- Create: `test/agy-watch.test.js`, **[Red Team]** `test/external-session.test.js`

## Steps

1. **[Red Team] Làm `upsertExternalSession` trước, độc lập với agy.** Hàm tạo hoặc cập nhật một nhân vật điều phối với `provider` khác `'claude'`, dùng chung logic xếp chỗ phòng ban, và xóa nhân vật khi được gọi `removeExternalSession`. Viết test bằng dữ liệu giả (một payload dạng agy và một payload dạng Gemini CLI viết tay). Hàm này được giao dù các bước sau có dừng lại hay không, vì plan feature-expansion phase 5 phụ thuộc vào nó và vì phiên gemini qua shell cũng dùng được.
2. **[Red Team] Chặn hành động chỉ dành cho Claude ở server.** Trong từng hàm nêu ở mục Files, nếu `provider !== 'claude'` thì ném lỗi "Hành động này chỉ dành cho phiên Claude". Không dựa vào việc trang ẩn nút. Phiên khác Claude không vào `recentSessions`, nên không có mục "mở lại" cho chúng.
3. **Spike, nửa ngày, trên máy thật.** Mở và đóng 2 phiên `agy` song song. Ghi lại:
   - **[Red Team]** tiến trình `agy.exe` có xuất hiện qua một truy vấn CIM (`Win32_Process` với `CommandLine`, và lấy được thư mục làm việc không), và có biến mất khi đóng terminal hoặc khi bị kill không;
   - `history.jsonl` ghi gì mỗi lượt, có `conversationId` không;
   - `conversations/<uuid>.db` có tăng kích thước khi có lượt mới không;
   - `cli.log` có dòng bắt đầu/kết thúc lượt không.

   Kết quả ghi vào `plans/reports/`. **Nếu spike không tìm được tín hiệu đáng tin cho "đang mở", dừng phần watcher ở đây và báo lại.** Khi đó chỉ hiện "hoạt động gần đây" theo `history.jsonl`. Bước 1 và 2 vẫn được giao.
4. Viết `lib/agy-watch.js`:
   - Dùng `fs.watch` trên thư mục, có fallback poll 3 s (vì `fs.watch` trên Windows không bắt được mọi thay đổi).
   - **[Red Team]** Gắn `watcher.on('error', …)`: đóng watcher và chuyển sang poll. Một `'error'` không được xử lý sẽ làm sập cả server, và try/catch không bắt được. Mỗi nhịp poll được bọc try/catch.
   - **[Red Team]** Đọc `history.jsonl` tăng dần theo offset. Lần chạy đầu tiên bắt đầu ở EOF hiện tại, không phát lại lịch sử. Offset được lưu vào `data/agy-watch.json` để sống qua khởi động lại; nếu file ngắn hơn offset (bị xoay vòng) thì quay về EOF.
   - **[Red Team]** Kiểm tra tiến trình `agy.exe` bằng một truy vấn CIM gộp mỗi 10 s, chạy nền, có timeout. Không dùng `presence/*.lock` làm tín hiệu sống.
5. **Ánh xạ trạng thái (theo kết quả spike):**
   - Có prompt mới trong `history.jsonl` → `working`; không còn ghi gì sau N giây → `idle`.
   - **[Red Team]** Phiên được ghép theo `conversationId` nếu có, nếu không thì theo `workspace`. Hai phiên cùng workspace mà không có `conversationId` được gộp thành một nhân vật; ghi rõ giới hạn này.
   - **[Red Team]** Rời văn phòng khi không còn tiến trình `agy.exe` nào khớp với workspace đó, hoặc khi không có hoạt động nào trong 30 phút (timeout cứng, phòng khi không đọc được dòng lệnh tiến trình).
   - Nhân vật dùng cách xếp chỗ phòng ban như điều phối, qua `upsertExternalSession` với `provider: 'agy'`.
6. **[Red Team]** Snapshot không chứa `display`. `activity` của nhân vật agy là một nhãn cố định ("Đang xử lý yêu cầu" / "Rảnh"), vì `display` chứa prompt thô và đường dẫn tạm, và ràng buộc của plan cấm đưa prompt vào `/state`.
7. Cho phép tắt module qua biến môi trường `CLAUDE_OFFICE_AGY_HOME`, đặt rỗng để tắt. Cùng biến này dùng để trỏ thư mục giả khi test.

## Extension trace

- Contract giữ nguyên: object agent trong snapshot (`id, kind, status, activity, room, seat, model, provider`), interface module, và **[Red Team]** chữ ký `upsertExternalSession` (plan feature-expansion phase 5 dùng hàm này).
- Phần phải thay đổi cho biến thể kế tiếp là **Gemini CLI** (`gemini`, có hệ thống hook riêng): chỉ cần một adapter ánh xạ payload hook của Gemini CLI sang `upsertExternalSession`, cùng một endpoint `/event?source=gemini` dùng chung xác thực hook. Không cần registry.
- Cách chứng minh: `test/external-session.test.js` gọi `upsertExternalSession` với payload dạng agy và payload dạng Gemini CLI viết tay. Adapter Gemini CLI thật nằm ngoài phạm vi.

## Verification

- **[Red Team]** `node --test test/external-session.test.js`: tạo, cập nhật và xóa nhân vật với `provider` khác Claude; mọi hành động chỉ dành cho Claude (chat, resume, new với resume, kill, stop) gọi với id agy đều bị server từ chối; phiên agy rời đi không xuất hiện trong `recentSessions`.
- `node --test test/agy-watch.test.js`: thư mục giả có history; tiến trình được giả lập qua một hàm liệt kê tiến trình tiêm vào. Nhân vật xuất hiện, chuyển `working` → `idle`, rồi rời đi khi tiến trình giả biến mất. **[Red Team]** Thêm các ca: 8 file lock cũ mà không có tiến trình thì không có nhân vật nào; xóa thư mục đang được watch thì server không sập và chuyển sang poll; khởi động lại thì không phát lại các dòng cũ của `history.jsonl`; snapshot không chứa nội dung `display`.
- Máy thật: mở `agy`, nhân vật xuất hiện trong ≤ 10 s; đóng `agy` (kể cả đóng bằng nút X của terminal), nhân vật rời đi trong ≤ 15 s. Chạy 30 phút cùng 1 phiên agy mà `/debug/perf` (phase 1) không tăng đáng kể.

## Risk / Rollback

- Rủi ro: format file của `agy` đổi theo phiên bản. Module phải chịu được lỗi đọc (try/catch, tắt tạm và ghi log một lần), và không được làm sập server.
- **[Red Team]** Rủi ro: truy vấn CIM tốn 0,5–1 s. Chạy nền mỗi 10 s, không chặn event loop, và bỏ qua nhịp nếu nhịp trước chưa xong.
- **[Red Team]** Rủi ro: nhân vật agy chiếm một trong 6 phòng ban. Chấp nhận; nếu thiếu chỗ thì phiên mới vào sảnh như hiện nay.
- Rollback: bỏ module khỏi danh sách `modules`. `upsertExternalSession` và các kiểm tra `provider` ở lại vì không đổi hành vi của phiên Claude.

## Kết quả khi làm (2026-12-06)

**Đã xây:**

- `lib/external-session.js`: `upsertExternalSession({provider, sessionId, cwd, status, activity, model})` và `removeExternalSession(id)`, kiểm tra payload, xếp chỗ như điều phối, id dạng `<provider>:<sessionId>`. Server đưa hai hàm vào `ctx` của module.
- `server.js`: phiên Claude có `provider: 'claude'`. `chatSession`, `resumeSession`, `openSession` (khi có `resume`), `killSession` và `/session/stop` từ chối phiên khác Claude với lỗi "Hành động này chỉ dành cho phiên Claude". `removeSession` chỉ đưa phiên Claude vào `recentSessions`. Housekeeping 30 phút không đụng phiên khác Claude (module của chúng tự quản lý). Đổi tên áp dụng được cho mọi điều phối. Module `lib/agy-watch.js` nằm trong `modules`.
- `lib/agy-watch.js`: truy vấn CIM gộp mỗi 10 s (chạy nền, timeout 15 s, bỏ nhịp nếu nhịp trước chưa xong), `fs.watch` đệ quy có `on('error')` và poll 3 s, mỗi nhịp bọc try/catch. Đọc `history.jsonl` tăng dần, offset lưu ở `data/agy-watch.json`, lần đầu bắt đầu ở EOF, file ngắn hơn offset thì về EOF. Snapshot chỉ có nhãn cố định, không có `display`. Snapshot thêm `agyWatch: {enabled, mode, sessions, watching}`.
- `public/app.js`: điều phối khác Claude dùng sprite robot, nhãn `agy·<tên>`, dòng model ghi provider; ẩn chat, ô gửi lệnh, dừng, đóng phiên, thẻ chi phí, và bỏ khỏi danh sách mở lại.
- `docs/hooks-setup.md`: mục về agy và biến `CLAUDE_OFFICE_AGY_HOME`.
- Spike thật: [spike-261206-1305-agy-standalone-signals.md](../reports/spike-261206-1305-agy-standalone-signals.md).

**Quyết định:**

- Spike cho thấy mỗi tiến trình `agy` có file log riêng chứa workspace và conversation, còn prompt ban đầu và `agy -p` không ghi vào `history.jsonl`. Vì vậy khi có danh sách tiến trình, **mỗi tiến trình `agy` tương tác là một nhân vật** (sessionId `<pid>-<giờ khởi động>`), rời đi khi tiến trình mất. Dòng history được ghép vào tiến trình theo `conversationId`, nếu không có thì theo workspace. Cách ghép theo `conversationId`/workspace của plan, cùng timeout 30 phút, dùng ở chế độ dự phòng "hoạt động gần đây" khi không có danh sách tiến trình (không phải Windows, hoặc truy vấn lỗi 3 lần liên tiếp).
- Bỏ qua tiến trình có cha là `agy.exe` (helper, `--bg-updater`), lệnh `-p/--print/--prompt` (đã hiện thành lần gọi của phiên Claude) và subcommand.
- Rảnh sau 20 s không có hoạt động (dòng `Sending user message`/`streamGenerateContent` trong log, `.db`/`.db-wal` tăng kích thước, dòng history mới).
- `CLAUDE_OFFICE_AGY_HOME=off` cũng tắt module, vì Windows bỏ biến môi trường rỗng. `CLAUDE_OFFICE_AGY_PROCESS_FILE` chỉ dùng cho test (thay truy vấn CIM).
- `/session/new` với resume là id agy bị từ chối bởi kiểm tra UUID (id theo tiến trình không phải UUID); kiểm tra provider trong `openSession` vẫn có cho id UUID ở chế độ dự phòng.
- `npm test` chạy `--test-concurrency=1`, vì hai file test cùng mở server ở cổng 4394.

**Test:** `test/agy-watch.test.js` 7 ca, `test/external-session.test.js` 4 ca (gồm một ca server thật), `npm test` 32/32 qua.

**Máy thật (máy này):** nhân vật hiện sau 5,9 s, đúng thư mục và model, chuyển `working` → `idle`, rời đi 9,7 s sau khi kill cả cây tiến trình; `agy -p` không tạo nhân vật; `/state` không chứa prompt. Chạy 31 phút cùng một phiên `agy` mở: độ trễ event loop p99 giữ ở 16,6 ms (max 25,6 ms), RSS server tăng từ 53,6 MB lên 58,2 MB, không có lỗi trong log server.

**Còn lại:** không.
