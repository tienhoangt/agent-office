---
phase: 4
title: "Tìm kiếm phiên và nội dung chat"
status: todo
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
