# Báo cáo: theme Kiếm hiệp có sẵn và công tắc bộ theme (appearance, phase 6)

Phase: [phase-06-wuxia-theme.md](../261206-0428-office-appearance-customization/phase-06-wuxia-theme.md)

## Đã làm

- Bộ màu `kiemhiep` (giấy cũ, gỗ sơn, chữ mực, son đỏ, ngọc, vàng) trong `public/style.css`, đặt đủ biến của `theme-light` (kể cả `--t-*`, `--err-text`, `--ok-text`, `--hover`, `--term-bg`) và `--ink`; mọi màu chữ/trạng thái ≥ 4.5:1 trên 8 nền (thấp nhất 4.54: `--outline` trên `--highest`).
- Sàn `stone` (đá lát so le, SVG data URL trong CSS).
- Bộ đồ đạc có sẵn `kiemhiep`: 10 SVG gốc ở `public/assets/furniture/kiemhiep/`, cùng viewBox với symbol; vào danh mục là mục `builtin` (URL có phiên bản), chọn được ở tab "Văn phòng", không xóa, không tính quota, không xuất; tên `kiemhiep` bị chặn cho bộ đồ đạc người dùng ở upload, thư mục thả tay và gói nhập.
- Công tắc "Bộ theme: Mặc định | Kiếm hiệp" đầu tab "Văn phòng": action `/appearance/bundle` (một lần ghi dưới khóa, xóa ghi đè màu, đổi hue phòng ban), `GET /appearance/config` trả `bundle` (`default`, `kiemhiep` hoặc `null` = "Tùy chỉnh"), `confirm` trước khi ghi đè tên/màu phòng. Không đụng nhân vật, `characterSet`, emote. Trang Thiết lập có nút tới công tắc.
- 12 khóa i18n mới ở vi/en/kiemhiep; README thêm dòng "Theme bundles" và cập nhật danh sách preset.

## Kiểm thử

- `node --test test/theme-bundle.test.js`: 8/8 pass.
- `OFFICE_TEST_PORT=4410 npm test`: 304 test, 299 pass, 0 fail, 5 skip (có từ trước, chỉ chạy trên macOS/Linux).
- `node --check` các file JS đã sửa: sạch.
- Edge headless, server cổng 4410 với thư mục tạm, bật bộ qua HTTP và ba phiên giả qua `/event`: đã xem ảnh bản đồ, tab "Văn phòng", trang Thiết lập; chữ đọc rõ, không vỡ bố cục. Ảnh: `images/wuxia-theme/office-map-kiemhiep.png`, `images/wuxia-theme/appearance-bundle-switch.png`.

## Quyết định

- Phòng thông tin và phòng nghỉ không đổi tên được (không thuộc `ROOM_KEYS`); tên theo ngôn ngữ nhãn.
- Tên phòng của bộ là dữ liệu tiếng Việt, không đổi theo ngôn ngữ nhãn.
- Cả hai chiều công tắc xóa ghi đè màu.
- Bộ đồ đạc có sẵn đi qua đường `urls` → `<img>` sẵn có, nên `public/app.js` không phải sửa.

## Chờ máy thật

Không có.

## Lưu ý

- Trang Thiết lập, Chi phí, Máy khác chưa áp bộ màu (đã vậy từ trước với light/night); chúng vẫn nền tối.
- Gói xuất từ office cũ có bộ đồ đạc người dùng tên `kiemhiep` giờ bị từ chối cả gói khi nhập; cần đổi tên bộ đó trước khi xuất.
