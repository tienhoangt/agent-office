# Báo cáo: feature-expansion phase 2, lịch sử bền và dòng thời gian phiên

Phase: [phase-02-persistent-history-and-timeline.md](../261206-0436-office-feature-expansion/phase-02-persistent-history-and-timeline.md). Trạng thái: **done**.

## Thay đổi

- `lib/history.js` (mới): ghi `data/history/YYYY-MM-DD.jsonl` theo lô mỗi 1 s bằng một write stream; đổi file khi qua ngày; stream lỗi thì thử lại với khoảng tăng dần và báo trên trang; `flushSync` khi thoát; đọc ngược theo ngày (tối đa 7 file mỗi lần); dọn file từ 30 ngày tuổi; chỉ mục phiên đã rời; đọc và lưu `data/office-state.json` (atomic, gộp 5 s).
- `server.js`:
  - `sessionKey` thay id thô ở điều phối, subagent (`sub:<sessionKey>:<id>`), `removeSession`, hộp thư, socket, `recentSessions`, `lastResumeAt`;
  - `addLog` có thêm `kind` và ghi vào history; phiên rời ghi `session-left`;
  - khôi phục trước `listen`, kiểm PID bằng `claudeProcessState`;
  - `GET /session/timeline`, `/log/history`, `/session/left` (page token); `historyBytes` trong `/debug/perf`.
- `lib/external-session.js`: id `agy@local:<id>`, vẫn nhận dạng cũ khi xóa, báo phiên rời. `lib/tasks.js`, `public/tasks.js`: dùng `sessionKey`.
- Trang: tab "Dòng thời gian" có lọc theo loại và "Tải thêm"; Log tab có "↑ Tải thêm"; danh sách tiếp tục phiên lấy từ history, phân trang 20 mục; cảnh báo "Không ghi được lịch sử". 27 khóa mới trong ba file locale.
- `README.md`: tính năng, `CLAUDE_OFFICE_HISTORY_DAYS`, dữ liệu history.

## Test đã chạy

- `node --test test/history.test.js`: 12/12 qua.
- `node --test test/session-key.test.js`: 4/4 qua.
- `node --test test/external-session.test.js`: 5/5 qua (id mong đợi đổi sang `sessionKey`, có chủ đích).
- `OFFICE_TEST_PORT=4420 npm test`: 124/124 qua.
- `node --check` cho mọi file JS đã sửa.
- Trên máy này (cổng 4420, data tạm):
  - demo rồi khởi động lại: 6 điều phối về đúng phòng, 84 dòng log còn đủ với cùng id;
  - p95 của `handleEvent`: 0,21 ms khi có history, 0,22 ms khi tắt;
  - `claude -p` thật với hook trỏ vào server thử: history, danh sách phiên đã rời và dòng thời gian còn sau khi khởi động lại;
  - Chrome headless: các tab và nút mới chạy, không có lỗi JavaScript.

## Quyết định

- Test "khác máy" ở server chưa làm được vì chưa có đường nhận sự kiện từ máy khác (phase 6). Server test dùng hai provider; "khác máy" kiểm ở mức `sessionKey`.
- Chỉ lưu điều phối do hook tạo; phiên agy do module của nó đưa lại.
- Xóa file từ 30 ngày tuổi trở lên (giữ đúng 30 ngày tính cả hôm nay).
- Bản ghi history giữ thêm `id`, `key`, `args` để nạp lại log và hiện đúng ngôn ngữ.

## Còn chờ máy thật

Không có.

## Lưu ý

- Id của phiên agy đổi từ `agy:<id>` sang `agy@local:<id>`, và id subagent đổi sang `sub:<sessionKey>:<id>`. Appearance phase 2 (chạy song song) nên tra nhân vật theo `agent.sessionKey`, vì trường này nay có trên mọi agent.
- Khóa `chatSeen` trong localStorage đổi sang `sessionKey`, nên dấu "đã xem" của chat cũ mất một lần.
