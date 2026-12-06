# Cook: phase 6, gom nhiều máy vào một office

Plan: [phase-06-multi-machine-office.md](../261206-0436-office-feature-expansion/phase-06-multi-machine-office.md)

## Thay đổi

- Mới: `lib/machines.js` (khóa từng máy, `data/machines.json` ghi atomic và có ACL chỉ user, file khóa tải về một lần, kiểm tra dải Tailscale, module trang), `public/machines.html`, `public/machines.js`, `docs/multi-machine.md`, `test/machines.test.js`.
- Sửa: `hooks/send-event.cjs` (ký bằng khóa máy, `X-Office-Machine`, đích loopback hoặc tailnet có giao diện Tailscale, không gửi PID/marker/socket khi là máy khác; bộ hẹn giờ thoát chỉ khi chạy như hook), `server.js` (xác thực theo máy, `sanitizeEvent` theo máy, chặn kill/resume ngay trong hàm, listener tailnet chỉ `/event` và `/event/ack`, `exitOnListenError` dùng chung), `public/app.js` (nhãn máy, bộ lọc theo máy, ẩn Kill và Mở lại), `public/index.html`, `public/style.css`, `public/settings.html` (mục Máy khác), ba file locale, `test/i18n.test.js` (thêm `machines.js`), README, `docs/labels-i18n.md`.

## Test

- `node --test test/machines.test.js` (cổng 4430): 16/16 pass.
- `OFFICE_TEST_PORT=4430 npm test`: 231 test, 226 pass, 5 skip, 0 fail.
- `node --check` các file JS đã sửa: sạch.
- Thử thật: `claude -p` thật với hook chạy như máy thứ hai (home riêng, file khóa riêng) gửi tới office cổng 4430: nhãn máy, không PID/transcript, chat được giao ở PostToolUse kế tiếp, dừng mềm có tác dụng, Kill bị chặn. Edge headless: chuỗi `<svg onload=…>` hiện dạng chữ.
- Cổng 4430-4439 đã được giải phóng sau khi chạy.

## Quyết định

- Listener tailnet nhận cả `/event/ack` (bắt buộc khóa máy), vì không có ack thì tin chat bị giao lặp rồi báo lỗi.
- `CLAUDE_OFFICE_TAILNET_ADDR` nhận thêm `127.x` (khác `127.0.0.1`) để thử trên một máy.
- Trang Máy khác được link từ Thiết lập, không thêm vào thanh điều hướng của mọi trang (giảm xung đột với các nhánh song song).
- Sự kiện của máy khác xếp thứ tự theo giờ office nhận.

## Còn chờ máy thật

- SSH `-L` từ một máy thứ hai thật; Tailscale thật.

## Lưu ý

- Chữ ký HMAC chỉ hợp lệ trong ±30 s, nên đồng hồ máy kia cần đồng bộ NTP (đã ghi trong docs).
- Tab chat của phiên máy khác không hiện hội thoại (office không đọc transcript của máy khác), chỉ hiện tin gửi từ office.
