# Cook: phase 3, theo dõi agy chạy độc lập (2026-12-06)

## Thay đổi

- `lib/external-session.js` (mới): `upsertExternalSession` / `removeExternalSession` dùng chung cho mọi CLI khác Claude, có kiểm tra payload.
- `lib/agy-watch.js` (mới): theo dõi `agy` bằng tiến trình `agy.exe` (truy vấn CIM nền mỗi 10 s), log riêng của từng tiến trình, kích thước `.db`/`.db-wal`, và `history.jsonl` (đọc tăng dần, offset lưu ở `data/agy-watch.json`). `fs.watch` có `on('error')`, kèm poll 3 s. Không dùng file lock và không đưa prompt lên trang.
- `server.js`: `provider: 'claude'` cho phiên Claude; chặn chat/resume/new-resume/kill/stop với phiên khác Claude ngay trong hàm; `recentSessions` chỉ nhận phiên Claude; housekeeping bỏ qua phiên khác Claude; thêm module vào `modules` và hai hàm vào `ctx`.
- `public/app.js`: sprite robot và nhãn `agy·…`; ẩn chat, ô gửi lệnh, dừng, đóng phiên, thẻ chi phí; bỏ khỏi danh sách mở lại.
- `package.json`: `npm test` chạy `--test-concurrency=1` (hai file test cùng dùng cổng 4394).
- `docs/hooks-setup.md`: mục agy và `CLAUDE_OFFICE_AGY_HOME`.
- Spike: `plans/reports/spike-261206-1305-agy-standalone-signals.md`.

## Test

- `node --test test/agy-watch.test.js`: 7/7 qua (8 lock cũ không tạo nhân vật; xuất hiện → working → idle → working → rời đi; db tăng giữ working; không phát lại history khi khởi động lại; history bị xoay vòng; chế độ dự phòng gộp theo workspace và timeout 30 phút; xóa thư mục đang watch không sập; snapshot không chứa prompt).
- `node --test test/external-session.test.js`: 4/4 qua (payload dạng agy và dạng Gemini CLI; payload sai; server thật từ chối message/kill/stop/new-resume/messages với phiên agy, rời đi không vào `recentSessions`).
- `npm test`: 32/32 qua. `node --check` các file đã sửa: qua. Trang `/`, `/app.js`, `/style.css` tải 200 qua server 4394.

## Máy thật (máy này, agy 1.5.16)

- Nhân vật hiện sau 5,9 s, đúng thư mục và model, có `working` và `idle`; rời đi 9,7 s sau `taskkill /T /F`; `agy -p` không tạo nhân vật; `/state` không chứa prompt.
- Chạy 31 phút với một phiên mở: event loop p99 16,6 ms, không đổi; RSS 53,6 → 58,2 MB; không có lỗi.
- Đã kill mọi tiến trình `agy` đã mở (kể cả tiến trình `--bg-updater` còn sót của lần `agy -p`). Cổng 4394 không còn LISTEN.

## Quyết định

- Mỗi tiến trình `agy` tương tác là một nhân vật (prompt ban đầu và `agy -p` không ghi vào `history.jsonl`, còn log riêng của tiến trình có workspace và conversation). Ghép theo `conversationId`/workspace và timeout 30 phút dùng cho dòng history và cho chế độ dự phòng khi không có danh sách tiến trình.
- Rảnh sau 20 s không có hoạt động. `CLAUDE_OFFICE_AGY_HOME=off` cũng tắt module (Windows bỏ biến rỗng).

## Còn lại / lưu ý

- Không còn mục nào cần máy thật.
- Đóng bằng nút X của terminal được kiểm bằng `taskkill /T` (cùng kết quả: tiến trình mất khỏi CIM); chưa bấm X bằng tay.
- Repo có file lạ `p.rs` ở thư mục gốc, không do phase này tạo.
