# Báo cáo: tùy biến giao diện, phase 5 (xuất và nhập cả bộ giao diện)

Phase: [phase-05-export-import-appearance.md](../261206-0428-office-appearance-customization/phase-05-export-import-appearance.md), trạng thái `done`.

## Thay đổi

- `lib/appearance.js`:
  - `GET /appearance/export?sessions=0|1` (page token ở header, JSON qua `sendJson`). Gói chỉ có bộ hợp lệ, đọc và kiểm tra lại từng file; phần bị bỏ nằm trong `skipped`. Gói ước tính trên 32 MB thì bị từ chối.
  - `POST /appearance/import/check` (giới hạn 32 MB): kiểm tra cả gói theo lô 20 PNG, giữ gói dưới `importId` 5 phút. Đang có một lần nhập thì trả 409.
  - `POST /appearance/import/commit` (`onConflict: keep|overwrite`, `scope: all|assets`): gộp từng bộ qua thư mục `.import-*`, có nhật ký rename và đảo ngược khi lỗi. Bộ bị ghi đè được cất vào `data/assets/.bak/<importId>` (giữ 3 bản mới nhất). Cấu hình ghi sau cùng. `importId` sai hoặc hết hạn thì trả 410.
  - `POST /appearance/import/cancel`.
  - `fitsQuotaAll` dùng chung với upload. Lượt quét dọn cả thư mục `.import-*` cũ.
- `public/appearance.{html,js,css}`: tab "Sao lưu" gồm phần Xuất (tải về qua Blob, token không bao giờ nằm trong URL) và phần Nhập (đọc file một lần, xem trước, chọn cách xử lý bộ trùng tên, "Chỉ nhập asset", Nhập/Hủy).
- `public/locales/{vi,en,kiemhiep}.js`: 48 khóa mới.
- `README.md`: thêm mục "Export and import the look".
- `test/appearance.test.js`: 10 test mới.

## Kiểm thử

- Test hẹp `--test-name-pattern="import|export"`: 10/10 pass.
- `OFFICE_TEST_PORT=4410 npm test`: 296 test, 291 pass, 0 fail, 5 skip. Năm test bị skip chỉ chạy trên macOS/Linux và đã có từ trước.
- `node --check` chạy sạch trên `lib/appearance.js`, `public/appearance.js`, ba file locale và `test/appearance.test.js`.
- Kiểm tra trên máy thật, cổng 4410, Chrome headless điều khiển qua DevTools protocol (cổng 4411):
  - Office A xuất gói qua HTTP.
  - Office B nhập gói qua ô chọn file thật trên tab "Sao lưu". Xem trước hiện đúng, sau khi bấm Nhập thì `/state` (rooms, theme, characterSet, scheduler) giống office A.
  - Nút "Xuất file" tải về được file `office-appearance-20261206.json`.
  - Console không có lỗi.
  - Ảnh: `images/appearance-phase5/backup-preview.png`.
- Event loop: check một gói khoảng 25 MB đo bằng `monitorEventLoopDelay` không có lần chặn nào từ 100 ms trở lên. Bước `JSON.parse` của body vẫn đồng bộ; plan đã chấp nhận điểm này.
- Cổng 4410 và 4411 đã được giải phóng. Mọi tiến trình server và Chrome đã khởi động đều đã dừng.

## Quyết định

- Thêm action `/appearance/import/cancel`. Nếu không có nó, luật 409 sẽ chặn việc chọn file khác trong 5 phút.
- Mã 409/410 được trả qua `{status, body}` của module, nên `server.js` không phải sửa.
- Bộ nhập vào được đánh dấu `.uploaded`.
- Manifest được ghi lại ở dạng chuẩn `{name, license}`.
- Với `keep`, bộ trùng tên không được ghi ra thư mục tạm.
- File có tên lạ (ví dụ `interact.png`) không được liệt kê trong `skipped`.

## Còn chờ máy thật

Không có.

## Lưu ý

- `main` có commit e26858a (biến CSS `--err-text`/`--ok-text`) sau điểm nhánh này rẽ ra. CSS mới của phase chỉ dùng biến có sẵn (`--t-orange`, `--line`, `--outline`), không có mã màu cố định, nên không xung đột.
