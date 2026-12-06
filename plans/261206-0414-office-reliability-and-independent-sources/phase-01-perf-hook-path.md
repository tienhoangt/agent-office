---
phase: 1
title: "Đo và gỡ lag trên đường đi của hook"
status: in-progress
priority: P1
effort: "1.5-2d"
dependencies: []
---

# Phase 1: Đo và gỡ lag trên đường đi của hook

## Goal

Hook trả lời trong vài mili-giây, không phụ thuộc kích thước transcript. Server chỉ broadcast khi trạng thái thật sự đổi, và có số đo để chứng minh.

## Context

Nguyên nhân được xếp hạng ở mục 1 của [báo cáo review](../reports/review-261206-1109-office-reliability-sources.md) (L1–L7). Hook của Claude Code chạy đồng bộ, nên mỗi mili-giây server tốn trong `handleEvent` là một mili-giây Claude phải chờ.

**[Red Team]** Việc quét transcript không nằm ở `handleHookPost` mà nằm trong `handleEvent`: `ensureClaude` gọi `scanTranscript` ở mỗi sự kiện (`server.js:417`), và `refreshSubagent` cũng gọi (`server.js:450`). `handleHookPost` chỉ gọi `sendJson` sau khi `handleEvent` trả về (`server.js:1632-1638`). Timer 5 s thoát ngay khi không có trang nào mở (`server.js:1156`), và `scanWorkflowRun` quét từng `agent-*.jsonl` (`server.js:1434`).

## Files

- Modify: `server.js` (ensureClaude, refreshSubagent, scanTranscript, handleHookPost, broadcast, interval 5 s, scanWorkflowRun, findClaudePid, route `/debug`, `server.on('error')`)
- Modify: `hooks/send-event.cjs`: **[Red Team]** gửi thêm header `X-Office-Hook-T0` (thời điểm tiến trình hook bắt đầu) để đo round-trip; không đổi hành vi khác
- Create: `lib/hook-manifest.js`: **[Red Team]** nguồn sự thật duy nhất cho danh sách sự kiện hook, cờ `async` của từng sự kiện và `provider`. Plan feature-expansion phase 8 sẽ mở rộng file này, không tạo lại
- Create: `docs/hooks-setup.md`: cách cấu hình hook; **[Red Team]** trỏ tới `lib/hook-manifest.js` thay vì chép lại danh sách sự kiện, và ghi "khởi động lại server sau khi cập nhật"
- Modify: `package.json`: **[Red Team]** thêm `"test": "node --test test/"`
- Create: `test/transcript-scan.test.js`, **[Red Team]** `test/hook-order.test.js`

## Steps

1. **Đo trước khi sửa.** Thêm `perf_hooks.monitorEventLoopDelay()`, đo thời gian `handleEvent` (p50/p95/max), số lần broadcast mỗi phút và kích thước snapshot. Trả các số này qua `GET /debug/perf`. Chạy 15 phút trên máy thật khi một phiên đang làm việc bình thường, rồi ghi số liệu vào báo cáo.
   - **[Red Team]** Round-trip của hook được định nghĩa là từ lúc tiến trình hook bắt đầu (`performance.timeOrigin`, gửi trong `X-Office-Hook-T0`) tới lúc server gửi xong phản hồi. Thời gian khởi động `node` được tính vào. Server tính và gộp p95 vào `/debug/perf`, không cần thêm tiến trình hay file.
   - **[Red Team]** Số đo "trước" trên máy thật lấy bằng bản code hiện tại cộng riêng phần đo này (không đổi logic nào khác). Báo cáo ghi rõ điều đó.
   - **[Red Team]** `/debug` và `/debug/perf` phải có page token (cùng cách kiểm tra như `/session/messages`), không chỉ kiểm tra Host như `/debug` hiện nay (`server.js:1849`). Dữ liệu trả về được che bí mật: chuỗi trong ngoặc, và cả các phép gán biến môi trường dạng `KEY=...` không có ngoặc.
2. **[Red Team] Trả lời hook trước, quét transcript sau, ở đúng chỗ.** Bỏ lời gọi `scanTranscript` khỏi `ensureClaude` và `refreshSubagent`. Hai hàm này chỉ đưa file vào một hàng đợi quét (theo đường dẫn, không trùng lặp) và dùng `info` đã cache để lấy tên phiên. Một timer nền rút hàng đợi **dù có hay không có trang đang mở**. Timer 5 s vẫn chạy phần quét khi `clients.size === 0`; chỉ phần broadcast phụ thuộc vào client. Phản hồi soft-stop và hộp thư (phase 4) chỉ dựa trên trạng thái trong RAM.
3. **Giới hạn số byte quét.**
   - **[Red Team]** Ngân sách là toàn cục cho mỗi nhịp, không phải cho mỗi file: tối đa `SCAN_BUDGET_BYTES` (4 MB) mỗi nhịp, chia vòng tròn (round-robin) giữa các file trong hàng đợi.
   - Lần đầu gặp một transcript lớn của **phiên chính** thì bắt đầu từ `max(0, size - 8 MB)` để lấy model, context và reply. **[Red Team]** Khi bắt đầu giữa file thì đặt `skipping = true` để bỏ dòng bị cắt. Không áp dụng điểm bắt đầu này cho `agent-*.jsonl` của workflow, vì tổng output của chúng dùng `outDone` (`server.js:1434-1436`).
   - `title` vẫn lấy được vì dòng `custom-title` được ghi lại mỗi khi đổi tên. Nếu không có thì dùng tên thư mục.
   - **[Red Team]** Phần dòng dài chưa hết được giữ trong một mảng buffer và chỉ nối một lần khi gặp xuống dòng, thay cho `info.rest + buf.toString()` ở mỗi lần gọi.
4. **Gộp broadcast.** `broadcast()` chỉ đặt cờ dirty. Một timer 150 ms dựng snapshot một lần, so chuỗi JSON với lần trước, và chỉ gửi khi khác. Các nơi gọi `broadcast()` giữ nguyên. Kết nối SSE mới vẫn nhận snapshot ngay.
5. **Interval 5 s chỉ broadcast khi có thay đổi.** Đây là hệ quả tự nhiên của bước 4. Thêm vào đó, `scanWorkflowRun` đọc `journal.jsonl` tăng dần theo offset thay vì đọc lại toàn bộ file.
6. **Tìm PID nhẹ hơn.** `findClaudePid` dùng một script PowerShell duy nhất, đi ngược cây tiến trình bằng `Get-CimInstance -Filter "ProcessId=N"` tối đa 6 bước, thay vì liệt kê toàn bộ tiến trình.
   - **[Red Team]** Vì hook giờ trả lời trong vài mili-giây, chuỗi tiến trình của hook đã biến mất trước khi PowerShell của server kịp chạy (`server.js:935-936`). Phép đi ngược cây được chuyển vào **hook SessionStart** (chạy async, xem bước 8), lúc chuỗi tiến trình còn sống. Hook gửi `{pid, created}` của `claude.exe` trong sự kiện. Server chỉ tự tra khi sự kiện không có PID, và ghi `pid: unknown` thay vì đoán.
7. **ccusage.** Log một lần khi phải dùng `npx` (bản global cũ hơn 20.1), và hiển thị cảnh báo đó trên trang. Không đổi chu kỳ chạy. Trên máy thật, kiểm tra phiên bản ccusage global và ghi vào báo cáo.
8. **[Red Team] Cấu hình hook async và thứ tự sự kiện.**
   - Kiểm tra trên tài liệu Claude Code hiện hành xem command hook có hỗ trợ `"async": true` không.
   - **[Review khi làm, 2026-12-06]** Chỉ **SessionStart** chạy async. SessionEnd giữ đồng bộ, vì Claude Code kill hook async khi một lần chạy `claude -p` kết thúc, nên SessionEnd async sẽ không tới và phiên chiếm chỗ 30 phút. ~~Chỉ SessionStart và SessionEnd được chạy async.~~ UserPromptSubmit, SubagentStart, SubagentStop, PreToolUse, PostToolUse và Stop giữ đồng bộ. Lý do: `handleEvent` phụ thuộc thứ tự. UserPromptSubmit đặt `working` và xóa `stopRequested` (`server.js:731-733`, `:816-817`); SubagentStart nằm trong `STOPPABLE_EVENTS` (`server.js:830`) và là nơi duy nhất gắn subagent đang chờ với `agent_id` (`server.js:770-779`). Các sự kiện này rẻ khi bước 2 đã bỏ việc quét khỏi đường đi của hook.
   - Hook gửi thêm `ts` (ms) của mỗi sự kiện, qua header `X-Office-Hook-T0`. Server giữ `lastEventTs` theo phiên. **[Review khi làm]** Chỉ sự kiện **async** (lấy từ `lib/hook-manifest.js`) mới bị bỏ qua khi có `ts` cũ hơn sự kiện mới nhất của phiên, hoặc cũ hơn lúc phiên kết thúc (server nhớ thời điểm `SessionEnd` trong 10 phút, nên `SessionStart` đến trễ không dựng lại phiên đã đóng). Sự kiện đồng bộ luôn được áp dụng, vì Claude Code bắn `PreToolUse`/`PostToolUse` của các lệnh gọi tool song song cùng lúc, theo thứ tự bất kỳ. PID của sự kiện bị bỏ qua vẫn được ghi nhận.
   - Ghi danh sách sự kiện, cờ async và provider vào `lib/hook-manifest.js`. `docs/hooks-setup.md` chỉ trỏ tới file đó.
9. **[Red Team] Lỗi listen.** Thêm `server.on('error')`: khi cổng đã bị chiếm (EADDRINUSE) hoặc listen lỗi, in một dòng rõ ràng (cổng nào, cách kiểm tra bằng `netstat -ano`) rồi thoát với mã 1. Không tự đổi sang cổng khác.
10. Đo lại như bước 1, rồi ghi bảng so sánh trước và sau.

## Verification

- **Đã làm (2026-12-06):** 15/15 test qua; số đo trong [báo cáo perf](../reports/perf-261206-1300-reliability-phase1.md); review trong [báo cáo review](../reports/code-reviewer-261206-1300-reliability-phase1.md) (2 High và 3 Medium đã sửa). Còn lại: đo 15 phút trên máy office thật.
- `npm test` (tức `node --test test/`) qua hết. Test quét transcript: file 50 MB tạo trong temp, mỗi nhịp đọc ≤ 4 MB tổng cộng, các nhịp nối tiếp nhau ra đúng model, context và reply. **[Red Team]** Thêm: bắt đầu giữa dòng thì dòng đầu bị bỏ; một dòng 6 MB được ghép đúng; `agent-*.jsonl` luôn quét từ đầu nên `outDone` đúng.
- **[Red Team]** `test/hook-order.test.js`: phát lại sự kiện sai thứ tự (SessionStart tới sau UserPromptSubmit; Stop tới trước một sự kiện cũ hơn) và kiểm tra trạng thái cuối vẫn đúng; soft-stop không bị xóa bởi sự kiện cũ.
- Instance thử ở cổng 4394 (`CLAUDE_OFFICE_DATA_DIR` và `CLAUDE_OFFICE_PROJECTS_DIR` tạm), chạy `npm run demo` với tốc độ cao: `/debug/perf` cho p95 của `handleEvent` dưới 5 ms, và số broadcast không vượt khoảng 7 lần mỗi giây. **[Red Team]** Thêm một kịch bản workflow có ≥ 20 transcript agent: p99 event loop vẫn dưới 100 ms và không nhịp nào đọc quá 4 MB.
- **[Red Team]** Không có page token thì `GET /debug` và `/debug/perf` trả 403. Một sự kiện có `GEMINI_API_KEY=abc gemini ...` không làm lộ `abc` qua `/debug`.
- **[Red Team]** Khởi động instance thứ hai trên cùng cổng: tiến trình in lỗi rõ ràng và thoát mã 1.
- Máy thật: hook round-trip p95 (theo định nghĩa ở bước 1) dưới 50 ms, event loop p99 dưới 100 ms, kể cả khi có workflow chạy.
- Dừng instance thử khi xong (theo quy tắc quản lý tiến trình).

## Risk / Rollback

- Rủi ro: dời quét transcript ra sau làm model/context trên trang trễ một nhịp, tối đa vài giây khi hàng đợi dài. Mức này chấp nhận được.
- Rủi ro: bỏ qua phần đầu của transcript lớn có thể mất `title` cũ. Khi đó dùng tên thư mục, và tên do chủ nhân đặt (names.json) vẫn được ưu tiên.
- **[Red Team]** Rủi ro: hook SessionStart đi ngược cây tiến trình tốn 0,5–1 s. Vì SessionStart chạy async nên Claude không phải chờ.
- **[Red Team]** Rủi ro: đồng hồ của hook và server là cùng một máy, nên so `ts` là đáng tin. Nếu `ts` thiếu (hook cũ), server áp sự kiện như hiện nay.
- Rollback: các thay đổi nằm gọn trong từng hàm. Nếu cần thì quay về hàm cũ, không có thay đổi dữ liệu nào. Cờ async trong cấu hình hook có thể bỏ mà không cần đổi server.
