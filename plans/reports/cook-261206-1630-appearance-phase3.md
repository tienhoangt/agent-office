# Cook: plan giao diện, phase 3 (Upload bộ nhân vật)

Phase: [phase-03-upload-character-packs.md](../261206-0428-office-appearance-customization/phase-03-upload-character-packs.md). Trạng thái: `done`.

## Thay đổi

- `lib/appearance.js`: action `/appearance/assets/upload` (một PNG base64 mỗi request vào `.staging-<uploadId>`, `actionLimits` 1 MB), `/appearance/assets/commit` (gộp với bộ cũ hoặc `replace`, kiểm tra cả bộ bằng `scanSet`/`scanPack`, quota trên kết quả bằng `applyQuota`, đổi chỗ bằng rename có khôi phục, `renameRetry`), `/appearance/assets/delete` (xóa cả bộ hỏng, gỡ `characterSet`/`theme.<kind>` đang trỏ tới). Lượt quét chạy dưới khóa ghi, dọn `.staging-*`/`.trash-*` cũ hơn 1 giờ, tin file của bộ vừa commit (hiện ngay). Danh mục thêm `source` (`builtin`/`upload`/`folder`).
- `public/appearance.{html,js,css}`: khung "Tải lên bộ nhân vật" trong tab "Nhân vật" (chọn file/thư mục, lưới 14 pose với pose thay thế, xem trước đi bộ/ăn mừng theo đồng hồ 100 ms của bản đồ, tiến độ, cảnh báo tỉ lệ); thẻ bộ có nguồn, license, lý do lỗi, "Tải thêm", "Xóa".
- `public/locales/{vi,en,kiemhiep}.js`: 58 khóa mới. `README.md`: mô tả upload/xóa.
- `test/appearance.test.js`: 8 test mới (gồm một test server thật), tách helper `startServer`/`stopServer`/`post` dùng chung với test server cũ.

## Test

- `node --test test/appearance.test.js` (cổng 4410): 33/33.
- `node --test test/i18n.test.js`: 8/8.
- `OFFICE_TEST_PORT=4410 npm test`: 223 test, 218 pass, 5 skip (chỉ macOS/Linux), 0 fail.
- `node --check` các file JS đã sửa: sạch.
- Chrome headless (DevTools cổng 4411) trên server tạm 4410: chọn file lẻ và chọn thư mục bộ, xem trước, lưu, thẻ "Nguồn: tải lên", xóa; không lỗi console (ngoài `favicon.ico` 404 có sẵn). Cổng 4410/4411 đã trả.

## Quyết định

- Action dùng tiền tố `/appearance/assets/...` thay vì `/assets/...` (cùng không gian với các action khác của module, không lẫn với file tĩnh).
- Commit mặc định gộp; thêm `replace` để thay cả bộ (cách duy nhất bỏ một nhân vật khỏi bộ trên trang).
- Upload yêu cầu mọi nhân vật trong lần commit đủ 4 pose bắt buộc.
- `maleperson` được nhận làm tên bộ (theo bố cục bộ, chỉ `default` là tên bộ gốc).

## Còn lại trên máy thật

Không.

## Lưu ý

- Thư mục scratchpad dùng chung giữa các agent: một script `add-keys.py` của agent khác ghi đè file cùng tên của tôi và đã chèn khóa `AgentOffice.Search.*` vào locale của worktree này; tôi đã `git checkout` ba file locale rồi chạy lại script riêng (thư mục `scratchpad/aea1b81-appearance/`). Các agent khác nên dùng tên file riêng trong scratchpad.
