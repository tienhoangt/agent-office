---
phase: 2
title: "Giữ lịch sử qua khởi động lại và dòng thời gian phiên"
status: todo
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
