---
phase: 2
title: "Giữ lịch sử qua khởi động lại và dòng thời gian phiên"
status: done
priority: P1
effort: "1.5d"
dependencies: [1]
---

# Phase 2: Giữ lịch sử qua khởi động lại và dòng thời gian phiên

## Goal

Khởi động lại server không làm mất log, danh sách phiên vừa rời hay các phiên đang mở. Mỗi phiên có một dòng thời gian xem lại được trong 30 ngày.

## Context

Hiện mọi thứ chỉ nằm trong RAM:

- `log` tối đa 300 dòng (`server.js:33`, `addLog` ở `server.js:696`);
- `recentSessions` tối đa 20 mục (`server.js:833-846`);
- `agents` (`server.js:274`).

Khởi động lại server thì bản đồ trống cho tới sự kiện kế tiếp của từng phiên, và mọi lịch sử đều mất.

Quyết định của chủ nhân: **giữ 30 ngày**.

## Files

- Create: `lib/history.js`: ghi `data/history/YYYY-MM-DD.jsonl`, dọn file cũ, đọc theo phiên và theo khoảng ngày
- Modify: `server.js`: `addLog` ghi thêm vào history; lưu và khôi phục `recentSessions` cùng các điều phối khi khởi động; action và get cho dòng thời gian
- Modify: `public/app.js`, `public/index.html`: tab "Dòng thời gian" trong panel chi tiết; Log tab có nút "Tải thêm" để đọc lịch sử cũ hơn
- Create: `test/history.test.js`
- Create: `lib/session-key.js`, `test/session-key.test.js` **[Red Team]**
- Modify: `lib/tasks.js`, `public/tasks.js`: dùng `sessionKey` **[Red Team]**

## Steps

1. **Ghi lịch sử.**
   - Mỗi dòng log được thêm một bản ghi `{t, sessionId, agentId, who, kind, text, status, tool, machine?}` vào file của ngày hiện tại, theo múi giờ `CLAUDE_OFFICE_TZ`.
   - Ghi bằng một `fs.createWriteStream` (append) duy nhất, gom theo lô mỗi 1 s, để không thêm I/O đồng bộ vào đường đi của hook (yêu cầu của plan độ tin cậy, phase 1). Qua ngày mới thì đổi sang file mới.
   - Không ghi prompt đầy đủ. Chỉ ghi `text` đã được `short()` như log hiện nay.
2. **Dọn file cũ:** khi khởi động và mỗi 6 giờ, xóa các `data/history/*.jsonl` cũ hơn `CLAUDE_OFFICE_HISTORY_DAYS`, mặc định 30.
3. **Khôi phục khi khởi động.**
   - Lưu `recentSessions` và các điều phối đang có (`sessionId, name, cwd, transcript, pid, pidCreated, dept, pinHall, joinedAt, lastSeen`) vào `data/office-state.json`. Ghi khi có thay đổi, gộp mỗi 5 s, theo kiểu atomic.
   - Khi khởi động, khôi phục những điều phối có `lastSeen` trong `STALE_SESSION_MS` gần nhất với trạng thái `idle` và activity "Khôi phục sau khi khởi động lại", rồi để sự kiện thật kế tiếp cập nhật. Khôi phục cả phòng ban họ đang ngồi.
   - Subagent không được khôi phục, vì không biết chúng còn chạy hay không.
   - `log` trong RAM được nạp lại 300 dòng cuối từ history.
4. **Dòng thời gian:** `GET /session/timeline?id=&before=` (cần page token) trả tối đa 200 bản ghi của phiên đó, mới nhất trước, đọc ngược các file theo ngày. Mỗi lần đọc tối đa 7 file để giới hạn I/O.
5. **Giao diện:**
   - Panel chi tiết có tab "Dòng thời gian": các mốc nhận prompt, giao việc cho subagent, gọi gemini, chờ duyệt (phase 1), lỗi, hoàn thành; có lọc theo loại.
   - Log tab có nút "Tải thêm" để đọc lịch sử cũ hơn.
   - Danh sách "Phiên đã rời" dài hơn 20 mục (lấy từ history) và có phân trang.

6. **[Red Team] Định danh phiên thống nhất. Đây là nền cho phase 5 và 6; làm trước mọi bước khác của phase này.**
   - Thêm `lib/session-key.js` với hàm `sessionKey({provider='claude', machine='local', sessionId})`. Module này export thêm `parseSessionKey(key)` và `isSessionKey(key)`, để các module khác (ví dụ plan giao diện) kiểm tra khóa mà không chép regex. `provider` nhận một trong `claude|gemini|agy|codex|workflow`; subagent của workflow mang `provider: 'workflow'`.
     - Phiên Claude ở máy cục bộ giữ đúng dạng cũ `claude:<id>`.
     - Các phiên khác có dạng `<provider>@<machine>:<id>`. Tên máy chỉ gồm `[a-z0-9-]`, nên các id không bao giờ trùng nhau.
   - Mọi agent và mọi bản ghi phiên đều có thêm `provider` và `machine`.
   - Thay các chỗ đang dùng id thô:
     - `claudeId` (`server.js:290`);
     - khóa subagent `sub:${agent_id}` đổi thành `sub:<sessionKey>:<agent_id>` (`server.js:713, 738, 779`), và việc tìm subagent theo `agent_id` (`server.js:710, 772, 787`) chỉ tìm trong cùng `sessionKey`;
     - `removeSession` (`server.js:847`);
     - `recentSessions` và `lastResumeAt`;
     - hộp thư chat;
     - `lib/tasks.js:98, 393`;
     - `public/app.js:1130, 1164` và `public/tasks.js:131`.
   - `names.json` vẫn dùng session id thô cho phiên Claude cục bộ, và dùng `sessionKey` cho các phiên khác.
   - Test: cùng một `session_id` mà khác `machine` hoặc `provider` thì ra hai agent tách biệt. `SessionEnd` của bên này không xóa được agent của bên kia.
7. **[Red Team] Bản ghi lịch sử đủ trường.**
   - Mỗi bản ghi có thêm `provider`, `machine` và `kind`. `addLog` nhận thêm tham số `kind`: `prompt`, `tool`, `delegate`, `external`, `attention`, `error`, `done`, `session`.
   - Khi một phiên rời đi, ghi thêm một bản ghi `session-left` gồm `cwd`, `transcript`, `provider`, `machine`, `name`. Danh sách "Phiên đã rời" được dựng lại từ các bản ghi này (bỏ giới hạn 20, phân trang 20 mục mỗi trang).
   - Chỉ phiên có `provider: claude` và `machine: local` mới có nút Mở lại.
8. **[Red Team] Ghi file bền vững.**
   - Write stream có handler `'error'`. Khi lỗi thì ghi log một lần, tạo lại stream ở lô kế tiếp (thử lại theo khoảng tăng dần), và hiện cảnh báo "Không ghi được lịch sử" trên trang.
   - Gọi flush đồng bộ khi nhận `SIGINT`, `SIGTERM` và `beforeExit`.
   - `seq` (`server.js:279`) được khôi phục bằng `max(id)` của các dòng đã nạp, để id log mới không trùng với dòng cũ.
9. **[Red Team] Thứ tự khi khởi động.**
   - Khôi phục `office-state.json` **trước** `server.listen`, để một hook đến sớm không tạo ra điều phối trùng.
   - Khi kiểm tra PID của phiên được khôi phục, dùng `claudeProcessState(pid, pidCreated)` (có đối chiếu thời điểm tạo tiến trình), không dùng `process.kill(pid, 0)` trần.
   - Phiên ở máy khác hoặc không phải Claude thì không có PID.

## Verification

- `node --test test/history.test.js`. Phải phủ:
  - ghi theo lô;
  - đổi file khi qua ngày (giả lập đồng hồ);
  - dọn file cũ hơn 30 ngày nhưng giữ file 29 ngày;
  - đọc ngược đúng thứ tự;
  - `office-state.json` hỏng thì khởi động với trạng thái rỗng, không crash.
- Instance 4394: chạy `npm run demo`, tắt server, bật lại. Các điều phối vẫn ở đúng phòng, Log còn đủ, dòng thời gian của phiên đầy đủ.
- `/debug/perf` (plan độ tin cậy, phase 1): p95 của `handleEvent` không tăng quá 1 ms so với trước khi có ghi history.

## Risk / Rollback

- Rủi ro: dung lượng đĩa. Ước lượng khoảng 2–5 MB mỗi ngày với nhiều phiên; 30 ngày là dưới 150 MB. `/debug/perf` hiển thị thêm dung lượng của `data/history`.
- Rủi ro: khôi phục một phiên đã thực sự đóng. Housekeeping vẫn xóa phiên này sau `STALE_SESSION_MS`. Nếu biết PID thì kiểm tra một lần bằng `process.kill(pid, 0)`.
- Rollback: đặt `CLAUDE_OFFICE_HISTORY_DAYS=0` để tắt ghi và khôi phục; office quay về chế độ chỉ dùng RAM.

## Kết quả khi làm (2026-12-06)

Đã làm đủ phạm vi, gồm mọi mục **[Red Team]**. Mọi bước kiểm chứng đã chạy trên máy này; không còn việc chờ máy thật.

**Đã làm**

- **Định danh phiên** (`lib/session-key.js` đã có từ plan giao diện, dùng lại, không tạo bản thứ hai):
  - id của điều phối chính là `sessionKey` (`claude:<id>` cho Claude cục bộ, `<provider>@<machine>:<id>` cho phiên khác). Mọi agent có thêm `provider`, `machine`, `sessionKey`;
  - subagent có id `sub:<sessionKey>:<agent_id|tool_use_id>`, lần gọi gemini/agy là `sub:<sessionKey>:ext:<id>`. Tìm subagent theo `agent_id` chỉ trong cùng `sessionKey`. Subagent của workflow mang `provider: 'workflow'`, lần gọi gemini/agy mang `provider` của CLI đó;
  - `removeSession`, `endedSessions`, hộp thư chat, socket nhận tin, giới hạn tin mỗi phút, `recentSessions`, `lastResumeAt` đều theo `sessionKey`. `provider`/`machine` của sự kiện hook do server gán (`sanitizeEvent`: `claude@local`), không lấy từ payload;
  - phiên agy (`lib/external-session.js`) có id `agy@local:<id>`; `remove()` vẫn nhận dạng cũ `agy:<id>`, nên `lib/agy-watch.js` không phải sửa;
  - `names.json`: Claude cục bộ vẫn dùng session id thô, phiên khác dùng `sessionKey`. `renameSession` nhận cả hai;
  - `requireClaude` chặn mọi phiên không phải `claude@local` (chat, mở lại, kill, dừng);
  - `lib/tasks.js`, `public/tasks.js`, `public/app.js` (chat, danh sách mở lại) dùng `sessionKey`.
- **`lib/history.js`** (mới):
  - `createHistory`: `append()` chỉ đưa vào bộ đệm; một write stream (append) ghi theo lô mỗi 1 s vào `data/history/YYYY-MM-DD.jsonl` theo `CLAUDE_OFFICE_TZ`, qua ngày thì đổi file. Stream lỗi thì ghi log một lần, thử lại sau 1 s, 2 s, … tối đa 60 s, không mất bản ghi; `status().error` lên snapshot (`history.error`) và trang hiện "⚠ Không ghi được lịch sử". `flushSync()` chạy khi `SIGINT`, `SIGTERM`, `beforeExit`;
  - đọc: `page()` đọc ngược theo ngày, tối đa 7 file mỗi lần, con trỏ `<t>-<id>` hoặc `d:<ngày>`, gộp cả bản ghi chưa xuống đĩa, bỏ dòng hỏng và dòng trùng id; `recentSync()` dùng lúc khởi động;
  - `prune()`: khi khởi động và mỗi 6 giờ, xóa file từ 30 ngày tuổi trở lên (giữ hôm nay và 29 ngày trước);
  - chỉ mục `session-left` (đọc nền lúc khởi động, cập nhật khi có phiên rời);
  - `loadOfficeState` (kiểm từng trường; file hỏng thì trạng thái rỗng) và `createStateSaver` (gộp 5 s, ghi file tạm rồi rename, chỉ ghi khi nội dung đổi).
- **`server.js`**:
  - `addLog(agent, text, status, tool, kind)`: `kind` thuộc `prompt|tool|delegate|external|attention|error|done|session`. Mỗi dòng log được ghi thêm vào history kèm `sessionKey, sessionId, provider, machine`; text vẫn là chữ đã `short()`. Tool lỗi (có cờ lỗi) nay có thêm một dòng log `error`;
  - phiên rời (Claude hoặc agy) ghi bản ghi `session-left` gồm `cwd, transcript, provider, machine, name` (và `pid` khi có);
  - `restoreOffice()` chạy **trước** `server.listen`: nạp 300 dòng log cuối, đặt `seq = max(id đã nạp, seq đã lưu)`, nạp `recentSessions`, và các điều phối có `lastSeen` trong `STALE_SESSION_MS` ở trạng thái `idle`, activity "Khôi phục sau khi khởi động lại", đúng phòng cũ (ghim Sảnh vẫn giữ). Không khôi phục subagent. Phiên cục bộ có PID được kiểm một lần bằng `claudeProcessState(pid, pidCreated)`;
  - `GET /session/timeline?id=&before=&kinds=` (tối đa 200 bản ghi), `GET /log/history?agent=&before=` (100 dòng), `GET /session/left?page=` (20 mục mỗi trang, `canReopen` chỉ cho `claude@local`). Cả ba cần page token;
  - `/debug/perf` có thêm `historyBytes`;
  - `CLAUDE_OFFICE_HISTORY_DAYS=0` tắt ghi lịch sử và khôi phục. `CLAUDE_OFFICE_STATE_SAVE_MS` chỉ dùng cho test.
- **Trang** (`public/app.js`, `index.html`, `style.css`):
  - tab "⏱ Dòng thời gian" ở panel chi tiết: các mốc của cả phiên (cả subagent), mới nhất trước, lọc "Mốc chính", từng loại hoặc "Tất cả", nút "Tải thêm"; tự tải lại trang đầu khi phiên có dòng log mới;
  - Log tab có nút "↑ Tải thêm" đọc dòng cũ hơn của agent đang chọn;
  - hộp thoại mở phiên: danh sách tiếp tục lấy từ `/session/left`, phân trang 20 mục; phiên không phải `claude@local` vẫn hiện nhưng không chọn được để mở lại;
  - 27 khóa mới trong cả ba file `public/locales/*.js`.
- Tài liệu: `README.md` (tính năng, `CLAUDE_OFFICE_HISTORY_DAYS`, dữ liệu trong `data/history/` và `data/office-state.json`).

**Test**

- `test/history.test.js` (12 test): ghi theo lô; đổi file khi qua ngày (đồng hồ giả, múi giờ Asia/Bangkok); xóa file 30 và 66 ngày tuổi, giữ file 29 ngày; đọc ngược đúng thứ tự qua nhiều ngày, giới hạn 7 file; stream lỗi rồi hồi phục; `flushSync`; tắt history; chỉ mục phiên đã rời; `office-state.json` hỏng thì khởi động rỗng; server thật khởi động lại vẫn giữ điều phối, phòng, log, id không trùng, dòng thời gian, danh sách phiên đã rời; `CLAUDE_OFFICE_HISTORY_DAYS=0`.
- `test/session-key.test.js` (4 test): dạng khóa; khác máy hoặc khác provider ra khóa khác; server thật: phiên agy và phiên Claude cùng `session_id` là hai agent, `SessionEnd` của Claude không xóa agy.
- `test/external-session.test.js`: đổi id mong đợi sang dạng `sessionKey` (đổi hợp đồng có chủ đích), thêm test cho dạng id cũ và `onLeft`.
- `OFFICE_TEST_PORT=4420 npm test`: 124/124 qua.

**Kiểm trên máy này**

- `npm run demo` vào server thử (cổng 4420, data tạm), tắt rồi bật lại: 6 điều phối về đúng P1–P6, 84 dòng log còn đủ và cùng id; dòng thời gian của phiên đầu có 14 bản ghi.
- `/debug/perf` với cùng kịch bản demo: p95 của `handleEvent` là 0,21 ms khi có history, 0,22 ms khi tắt (`CLAUDE_OFFICE_HISTORY_DAYS=0`).
- `claude -p --settings <file tạm>` thật, hook trỏ vào server thử: ghi `session`, `prompt`, `done`, `session-left`. Sau khi khởi động lại, phiên vẫn ở danh sách đã rời (mở lại được) và dòng thời gian còn đủ.
- Chrome headless trên trang: tab Dòng thời gian (lọc; "Tất cả" ra 95 dòng), "Tải thêm" của Log, danh sách tiếp tục có phân trang, giọng kiếm hiệp; không có lỗi JavaScript.

**Quyết định**

- Phiên ở máy khác chưa có đường vào (thuộc phase 6), nên test "khác máy" ở server dùng hai provider (agy và Claude); "khác máy" được kiểm ở mức `sessionKey`.
- Chỉ lưu vào `office-state.json` các điều phối do hook tạo; phiên agy do module của nó tự đưa lại.
- File "từ 30 ngày tuổi trở lên" bị xóa, để luôn giữ đúng 30 ngày tính cả hôm nay.
- Bản ghi history giữ thêm `id`, `key`, `args` để nạp lại log và hiện đúng ngôn ngữ.
