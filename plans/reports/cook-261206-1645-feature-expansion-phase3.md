# Cook: feature expansion, phase 3 (thống kê chi phí và token)

Plan: [phase-03](../261206-0436-office-feature-expansion/phase-03-cost-and-usage-analytics.md). Nhánh `worktree-agent-a6a517ee5c57ec2ce`, dựng trên main `3ce97fb` (đã có chỉ mục phiên của phase 4).

## Thay đổi
- `lib/ccusage.js` (mới): phần ccusage chuyển nguyên từ `server.js` cho làn live; thêm `runAnalytics('claude'|'codex', …)` cho làn analytics: bắt buộc ccusage ≥ 20.1, chạy bằng `node`, không `npx`/`shell`, timeout 120 s.
- `lib/usage-analytics.js` (mới): parse báo cáo, tổng hợp 30 ngày, làn analytics (một tiến trình, chờ làn live rảnh), cache `data/usage-cache.json`, alias `data/usage-aliases.json`, ánh xạ tên thư mục mã hóa → `cwd` qua chỉ mục phiên, module `GET /usage`, `POST /usage/refresh`, `POST /usage/alias`.
- `server.js`: dùng `createCcusage`, đăng ký module usage, `usage.html` vào `TOKEN_PAGES` (sửa nhỏ, −49/+12 dòng).
- `public/usage.html|js|css` (mới), nút "Chi phí" trên điều hướng của `index`, `tasks`, `sources`, `settings`, `machines`, `appearance`; 51 khóa ở `vi`/`en`/`kiemhiep`; `test/i18n.test.js` quét thêm `usage.js`.
- `test/usage-analytics.test.js`, `test/fixtures/ccusage-claude-daily.json` (từ lần chạy ccusage 20.1.2 thật, đã thay tên dự án).
- README, `docs/labels-i18n.md`.

## Test
- `node --check` các file JS đã sửa: OK.
- `node --test test/usage-analytics.test.js`: 18/18 pass.
- `OFFICE_TEST_PORT=4420 npm test`: 281 test, 276 pass, 5 skip, 0 fail.
- Thử thật (cổng 4420, transcript thật, data tạm, `CCUSAGE_CLI` = bản 20.1.2 trong cache npx): 8 dự án đều có đường dẫn thật; tổng dự án khớp thẻ 30 ngày; event loop p99 ≈ 20 ms; Edge headless hiện alias `<svg onload=…>` dạng chữ.

## Quyết định
- Lấy 60 ngày để so 30 ngày với kỳ trước; trang hiện 30 ngày.
- Thẻ tổng chỉ tính Claude; Codex có thẻ riêng và một lớp trên biểu đồ.
- `CCUSAGE_CLI` cũng phải ≥ 20.1 với làn analytics.
- Chạy lúc khởi động chỉ khi cache cũ hơn 30 phút (tránh chạy lại ngay sau mỗi lần khởi động).
- Không có skill `dataviz` cài sẵn: dùng bảng màu Okabe-Ito.

## Còn lại trên máy thật
- Máy này không có ccusage global: trang usage của office thật sẽ báo "Cần cài ccusage ≥ 20.1" cho tới khi `npm i -g ccusage` (hoặc đặt `ccusageCli`).
- Chưa đo event loop khi ccusage chạy lâu (dữ liệu máy này nhỏ, một lần chạy ~0,1 s).
- Field `ccusage codex daily` khi có dữ liệu thật chưa kiểm chứng (Codex đang hoãn).

## Lưu ý
- `public/appearance.html` có thêm một dòng điều hướng; agent appearance song song có thể đụng gần đó khi merge.
