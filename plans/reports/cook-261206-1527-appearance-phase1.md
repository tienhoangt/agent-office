# Cook: plan giao diện, phase 1 — dữ liệu giao diện và phục vụ asset người dùng

## Thay đổi
- Tạo `lib/appearance.js`: cấu hình `data/appearance.json` (`sanitizeAppearance` thường/nghiêm, `.bak`, `.corrupt-<ts>`, ghi atomic dưới khóa ghi, `rev`), `validatePng`, danh mục bộ gốc + bộ người dùng (quét async 10 s, cache theo mtime/size, bỏ file đang chép, symlink/junction, realpath, quota 50 bộ / 20 MB), route `/user-assets/...` (`immutable`, chỉ file đã kiểm tra và còn khớp), `gets` `/appearance/packs` và `/appearance/config`, `snapshot()` nhỏ.
- Tạo `lib/session-key.js` theo đặc tả phase 2 plan mở rộng tính năng.
- `server.js`: đăng ký module, `appearance.html` trong `TOKEN_PAGES`, `moduleLimits` (trần 32 MB).
- `test/appearance.test.js` (15 test), `test/hook-auth.test.js` (chờ server thoát trước khi xóa thư mục tạm).
- README: mục Data and security thêm một dòng.

## Test
- `OFFICE_TEST_PORT=4410 node --test test/appearance.test.js`: 15/15.
- `OFFICE_TEST_PORT=4410 npm test`: 92/92 (một lần chạy trước đó `hook-auth` lỗi `ENOTEMPTY` khi xóa thư mục tạm lúc server còn đang thoát; đã sửa test để chờ tiến trình thoát).
- `node --check` cho `server.js`, `lib/appearance.js`, `lib/session-key.js`.
- Đo `/debug/perf` trên server thật cổng 4410: 50 bộ thả tay p99 19.8/23.2 ms, không có bộ nào 23.7/17.5 ms. Không tăng.

## Quyết định
- Tạo `lib/session-key.js` ngay vì phụ thuộc chưa có; đúng API `sessionKey/parseSessionKey/isSessionKey`.
- `validatePng`, danh sách slot đồ đạc và emote đặt trong `lib/appearance.js` từ phase này.
- Tên phòng mặc định `null` để giữ tên đã dịch theo ngôn ngữ trang.
- File tên lạ trong bộ chỉ bị đánh dấu, không làm hỏng cả bộ (để bộ gốc chép sang vẫn hợp lệ, đúng bước kiểm tra của phase).
- `assign` rỗng cho tới phase 2.

## Còn chờ trên máy thật
Không.

## Lưu ý
- Khi plan mở rộng tính năng làm phase 2, dùng lại `lib/session-key.js` có sẵn thay vì tạo mới (tránh xung đột khi gộp).
