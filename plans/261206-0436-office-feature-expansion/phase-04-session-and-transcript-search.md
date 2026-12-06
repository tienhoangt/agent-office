---
phase: 4
title: "Tìm kiếm phiên và nội dung chat"
status: done
priority: P2
effort: "1.5d"
dependencies: [2]
---

# Phase 4: Tìm kiếm phiên và nội dung chat

## Goal

Tìm phiên cũ theo tên, thư mục, ngày hoặc nội dung chat, kể cả phiên chưa từng vào office. Mở chat hoặc mở lại phiên ngay từ kết quả tìm. Việc tìm không được làm server giật.

## Context

- Transcript nằm trong `~/.claude/projects/<thư-mục>/<session>.jsonl`. Máy này chỉ có khoảng 6 MB (7 file); máy thật có thể lên vài GB. **[Red Team]** Con số 63 MB trước đó là kích thước cả thư mục, không phải transcript.
- Đã có sẵn: `chatTurn` và `messageText` để lấy lượt chat (`server.js:65, 196`), `resumeSession` để mở lại phiên, và giới hạn path `PROJECTS_DIR`.
- Office chỉ biết các phiên đã gửi hook tới. Phiên cũ hơn hoặc phiên ở thư mục chưa cài hook chỉ có trong transcript.

## Files

- Create: `lib/session-index.js`: chỉ mục metadata của phiên, cập nhật tăng dần
- Create: `lib/search-worker.js`: tìm nội dung trong `worker_threads`
- Modify: `server.js`: `gets['/search/sessions']`, `gets['/search/text']`; dùng lại `chatTurn`, chuyển nó sang `lib/transcript.js` để worker và server dùng chung
- Create: `lib/transcript.js`: `messageText`, `chatTurn`, `NOT_TYPED` được chuyển ra từ `server.js`
- Modify: `public/index.html`, `public/app.js`: ô tìm kiếm ở header, hộp kết quả, các nút Mở chat và Mở lại phiên
- Create: `test/session-index.test.js`, `test/search.test.js`

## Steps

1. **Chỉ mục metadata** lưu ở `data/session-index.json`. Mỗi phiên gồm `{sessionId, transcript, cwd, title, firstPrompt (≤ 200 ký tự), startedAt, lastAt, size, mtime}`.
   - Quét `PROJECTS_DIR` khi khởi động và mỗi 10 phút, trong worker để không chặn event loop.
   - Chỉ đọc lại file có `mtime` hoặc `size` thay đổi. `title` lấy dòng `custom-title` cuối cùng; **[Red Team]** `cwd` và `startedAt` lấy từ dòng **đầu tiên có field đó**, đọc tối đa 64 KB đầu file. Transcript thật bắt đầu bằng dòng `last-prompt`, và `cwd` chỉ xuất hiện ở khoảng dòng thứ 7; `firstPrompt` là lượt user đầu tiên qua `chatTurn`.
   - Bỏ thư mục `subagents/`.
2. **Tìm metadata:** `GET /search/sessions?q=&from=&to=&cwd=` (cần page token). Lọc trong RAM theo tên, `firstPrompt`, thư mục và tên đặt trong `names.json`. Trả tối đa 50 kết quả, mới nhất trước.
3. **Tìm nội dung:** `GET /search/text?q=&from=&to=&cwd=`, `q` dài 2–200 ký tự, không phân biệt hoa thường, so khớp chuỗi thường (không dùng regex của người dùng, để tránh ReDoS).
   - **[Red Team]** Mỗi yêu cầu chạy trong một worker riêng, tối đa 2 worker cùng lúc trên toàn server. Yêu cầu mới của **cùng một tab** (có `requestId` riêng) hủy yêu cầu cũ của tab đó, để tab này không chặn tab khác. Chỉ mục metadata và tìm nội dung dùng chung một file worker `lib/search-worker.js`, phân biệt bằng loại job.
   - Duyệt các file trong khoảng ngày, mặc định 30 ngày, đọc từng dòng qua stream. Chỉ xét các lượt `user` và `assistant` dạng text (cùng quy tắc với chat). Dừng khi đủ 100 kết quả hoặc sau 10 s.
   - Mỗi kết quả gồm `{sessionId, t, role, snippet (±80 ký tự quanh chỗ khớp)}`. Trả kèm `partial: true` nếu dừng vì hết giờ.
4. **Kết quả liên kết với chat có sẵn.**
   - `chatSession` hiện chỉ biết phiên trong office hoặc trong `recentSessions`. Mở rộng để tra thêm chỉ mục, với điều kiện transcript nằm dưới `PROJECTS_DIR` và `cwd` nằm trong roots cho phép, rồi dùng lại `readChatTurns` và `resumeSession`.
   - Mọi kiểm tra hiện có của `resumeSession` giữ nguyên.
   - **[Red Team, quyết định của chủ nhân 2026-12-06]** Phiên chỉ có trong chỉ mục (office chưa từng thấy qua hook, nên không biết PID) chỉ được **mở lại khi transcript không thay đổi (mtime) trong 10 phút gần nhất**. Nếu không thì chỉ cho xem chat, và nút Mở lại hiện "Phiên có vẻ vẫn đang mở". Phiên ở máy khác hoặc provider khác không bao giờ được mở lại.
5. **Giao diện:**
   - Ô tìm ở header, phím tắt `/`.
   - Hai tab kết quả "Phiên" và "Nội dung", mỗi kết quả có tên phiên, thư mục, ngày và đoạn trích có tô đậm chỗ khớp. Đoạn trích chỉ gán qua `textContent` và `<mark>` tạo bằng DOM, không qua `innerHTML`.
   - Nút "Mở chat" và "Mở lại phiên".

## Verification

- Test:
  - chỉ mục chỉ đọc lại file đã đổi (đếm số lần đọc);
  - `chatTurn` sau khi chuyển file cho kết quả giống hệt (test với dòng mẫu thật);
  - tìm nội dung bỏ lượt `tool_result` và `<system-reminder>`;
  - hủy yêu cầu cũ khi có yêu cầu mới;
  - `q` chứa ký tự regex vẫn được tìm như chuỗi thường.
- **[Red Team]** Máy này chỉ có khoảng 6 MB transcript. Bộ dữ liệu test được sinh ra: một script trong `scripts/` tạo khoảng 60 MB transcript tổng hợp, theo đúng format thật, vào thư mục tạm.
- Instance 4394 với `CLAUDE_OFFICE_PROJECTS_DIR` là thư mục tổng hợp 60 MB đó: tìm nội dung trả kết quả trong < 3 s, và độ trễ event loop p99 (đo bằng `/debug/perf`) vẫn < 100 ms trong lúc tìm.

## Risk / Rollback

- Rủi ro: nội dung chat là dữ liệu nhạy cảm. Cả hai endpoint cần page token như `/session/messages`, và kết quả không bao giờ đi vào snapshot.
- Rủi ro: tìm trên vài GB mất nhiều thời gian. Có giới hạn khoảng ngày, giới hạn 10 s và cờ `partial`.
- Rollback: gỡ hai endpoint và ô tìm. Việc chuyển `chatTurn` sang `lib/transcript.js` không đổi hành vi nên giữ lại được.

## Kết quả khi làm (2026-12-06)

**Đã làm**

- `lib/transcript.js`: `messageText`, `chatTurn`, `NOT_TYPED` chuyển ra từ `server.js` (và `lib/transcript-scan.js` dùng lại `messageText`). `chatTurn(line, maxChars)` thêm tham số độ dài, mặc định 2000 như cũ; tìm kiếm đọc cả lượt (`Infinity`).
- `lib/session-index.js`:
  - `readSessionMeta`: `cwd` và `startedAt` lấy từ dòng đầu tiên có field trong 64 KB đầu, `firstPrompt` (≤ 200 ký tự) là lượt user đầu tiên qua `chatTurn`, `title` là `custom-title` cuối cùng, `lastAt` là timestamp cuối.
  - `scanProjects`: chỉ duyệt `<projects>/<thư-mục>/*.jsonl`, bỏ `subagents/`, chỉ đọc lại file đổi `size`/`mtime`. File chỉ dài thêm thì chỉ đọc phần mới (transcript chỉ ghi nối).
  - `createWorkerPool`: mỗi job một worker, tối đa 2 worker toàn server, hàng chờ tối đa 8. Job mới cùng `tab` hủy job cũ của tab đó, kể cả khi đang chạy (terminate worker).
  - `createSessionIndex`: lưu `data/session-index.json` (ghi tmp rồi rename), quét khi khởi động và mỗi 10 phút trong worker.
- `lib/search-worker.js`: file worker chung cho job `index` và `text`. `searchText` so khớp chuỗi thường, không phân biệt hoa thường, đọc từng dòng qua stream, chỉ xét lượt `user`/`assistant` theo quy tắc của chat. Dừng ở 100 kết quả hoặc 10 s (`partial: true`). Snippet ±80 ký tự, kèm `hit: [vị trí, độ dài]`.
- `server.js`:
  - `GET /search/sessions?q=&from=&to=&cwd=` (tối đa 50, mới nhất trước, lọc theo tên trong `names.json`, title, `firstPrompt`, thư mục).
  - `GET /search/text?q=&from=&to=&cwd=&tab=&requestId=` (`q` 2–200 ký tự, mặc định 30 ngày, ngày theo `CLAUDE_OFFICE_TZ`).
  - Cả hai cần page token, đi qua map `HISTORY_GETS` có sẵn.
  - `chatSession` tra thêm chỉ mục, với điều kiện transcript dưới `PROJECTS_DIR` và `cwd` trong roots cho phép.
  - `resumeSession` giữ mọi kiểm tra cũ, rồi thêm `checkIndexedQuiet`: phiên chỉ có trong chỉ mục bị từ chối với `AgentOffice.Error.SessionMaybeOpen` nếu transcript đổi trong 10 phút gần nhất.
- Giao diện (`public/index.html`, `app.js`, `style.css`):
  - Ô tìm ở top bar trang bản đồ, phím tắt `/`.
  - Hộp thoại có bộ lọc ngày và thư mục, hai tab "Phiên" và "Nội dung".
  - Đoạn trích tạo bằng `textContent` và `<mark>` dựng qua DOM.
  - Nút "Mở chat" (mở hộp chat có sẵn) và "Mở lại phiên" (`/session/new` với `resume`). Nút này bị khóa kèm chú thích "Phiên có vẻ vẫn đang mở" khi chưa đủ 10 phút.
  - 31 key mới trong cả 3 locale.
- `scripts/gen-transcripts.cjs`: sinh transcript tổng hợp theo format thật, gồm dòng bookkeeping, thinking, tool_use/tool_result, system-reminder, ai-title, custom-title và subagent. Mặc định 60 MB, tạo ra 68 MB / 30 file.
- README: mục tính năng, layout, dữ liệu và bảo mật.

**Test**

- `test/session-index.test.js` (5 test):
  - `chatTurn` với dòng mẫu đúng format thật;
  - metadata (`cwd` ở dòng thứ 6, title, `firstPrompt` 200 ký tự);
  - quét lại chỉ đọc file đổi (đếm `reads`), đọc phần nối thêm và giữ custom title;
  - lưu và nạp lại chỉ mục;
  - pool tối đa 2 worker, hủy job cũ cùng tab, hàng chờ đầy thì báo bận.
- `test/search.test.js` (8 test, server thật trên cổng test với 60 MB tổng hợp):
  - bỏ `tool_result`, `<system-reminder>` và subagent;
  - ký tự regex được tìm như chuỗi thường;
  - giới hạn kết quả, khoảng ngày, `partial`;
  - token và kiểm tra input;
  - tìm phiên chỉ có trong chỉ mục;
  - **tìm nội dung trên 60 MB < 3 s** (khoảng 0,3 s) và **p99 event loop < 100 ms**;
  - hủy yêu cầu cũ cùng tab;
  - mở chat và chặn mở lại trong 10 phút.
- `npm test`: 228 test, 223 pass, 0 fail, 5 skip. Các test skip là test theo nền tảng, đã skip từ trước.

**Kiểm tra trên máy thật**

- Server test cổng 4420 đọc `~/.claude/projects` thật (chỉ đọc), có 21 phiên:
  - `/search/sessions` mất 4 ms khi chỉ mục còn mới;
  - tìm nội dung trên 21 file mất 120–300 ms;
  - event loop p99 khoảng 22–25 ms.
- Chạy `claude -p` thật trong thư mục tạm, với chuỗi riêng trong prompt. Sau đó:
  - tìm nội dung ra đúng 1 lượt user;
  - `/session/messages` trả 2 lượt;
  - mở lại bị từ chối với `SessionMaybeOpen` (transcript mới đổi);
  - trang `index.html` có ô tìm và hộp thoại; JS, CSS và các locale đều trả 200.

**Quyết định**

- Không có `custom-title` thì `title` lấy `ai-title` cuối cùng. Transcript thật trên máy này chỉ có `ai-title`, nên nếu không làm vậy thì tìm theo tên gần như không ra gì.
- Chỉ mục cũ hơn 10 s thì quét lại trước khi tìm (chỉ đọc phần đổi), để phiên vừa chạy cũng tìm được ngay.
- Tab được nhận diện bằng `tab` (id ngẫu nhiên của trang) cộng `requestId`. Yêu cầu bị hủy trả `{cancelled: true}`.
- Ô tìm chỉ có ở trang bản đồ, vì chat và mở lại phiên nằm ở trang đó.
- Không mở terminal thật để thử "Mở lại phiên" với phiên chỉ có trong chỉ mục, để không nối thêm vào transcript thật. Test kiểm tra rằng yêu cầu đã qua bước 10 phút và dừng ở bước kiểm tra thư mục. Đường mở lại phía sau là `openSession` có sẵn, không đổi.

**Còn lại trên máy thật:** không.
