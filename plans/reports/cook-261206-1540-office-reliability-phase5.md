# Báo cáo: phase 5, kết nối nguồn độc lập với skill (2026-12-06)

Plan: [261206-0414-office-reliability-and-independent-sources](../261206-0414-office-reliability-and-independent-sources/phase-05-independent-source-connectors.md). Trạng thái phase: `in-progress` (chỉ còn bước cần tài khoản thật).

## Thay đổi

- Mới: `lib/connector-store.js` (kho credential trong `%LOCALAPPDATA%\claude-office`, hàng đợi ghi, `icacls` có kiểm tra lại, nhập từ skill chỉ đọc), `lib/gchat-oauth.js` (OAuth loopback PKCE + state một lần, URL Google cố định, trang callback cố định).
- `lib/sources.js`: bảng `CONNECTORS`; credential env → kho; action `/sources/credentials`, `/sources/import-skill`, `/sources/gchat-login`, `/sources/gchat-spaces`; `/sources/test` mở rộng (endpoint nhẹ + quy tắc base URL); callback `/oauth/gchat/callback`; xử lý `invalid_grant`; whitelist Chat chọn từ `spaces.list`; prompt không nhắc skill, thêm mô tả issue/MR, trạng thái pipeline, 10 tin gần nhất của luồng.
- `public/sources.html|js|css`, ba file locale: form credential chỉ ghi, nút đăng nhập Google, tải space, nhập từ skill, cảnh báo ACL.
- `server.js`: thêm `PORT` vào `moduleCtx` (một dòng).
- Tài liệu: `docs/sources-setup.md` (mới), README, `docs/labels-i18n.md`.

## Test

- `node --test test/connector-store.test.js test/gchat-oauth.test.js`: 28/28 pass (chạy 3 lần liền, ổn định).
- `OFFICE_TEST_PORT=4400 npm test`: 105/105 pass.
- `node --check` trên mọi file JS đã sửa: qua.
- Server thử ở cổng 4400 với home tạm không có thư mục skill: Jira (URL không có server) báo ECONNREFUSED, GitLab thật (gitlab.com, token giả) báo HTTP 401, `http://` bị từ chối, `icacls` chỉ còn một ACE của user hiện tại, log không có token. Trang dựng bằng Edge headless ở vi/en/kiemhiep: không có khóa thô, không lộ secret.

## Quyết định

- Callback đi qua `handleRaw` (sau kiểm tra Host) để `server.js` chỉ đổi một dòng.
- Biến môi trường chỉ dùng khi đủ cả cặp; base URL từ env cũng phải https.
- Owner Google lấy từ `sub` của `id_token` (scope `openid`).
- Ngữ cảnh luồng Chat lấy lúc quét, chỉ cho tin chưa giao, tối đa 10 luồng mỗi lần quét.
- Không có file ghi nhớ nào chứa dòng threat model cũ; mô hình mới ghi trong `docs/sources-setup.md` và README.

## Còn chờ máy/tài khoản thật

- Jira và Google Chat/Workspace: chưa có tài khoản, mới thử bằng fetch giả.
- GitLab: không có token thật trên máy này, mới thử 401 với gitlab.com.
- "Nhập từ skill" trên máy có skill, đổi tên `~/.claude/.jira` để kiểm tra, không tạo lại task Chat cũ; refresh Google sau 1 giờ và sau ≥ 8 ngày.

## Lưu ý

- Chữ lỗi do `lib/sources.js` tạo vẫn là tiếng Việt cố định (như trước, tài liệu i18n đã ghi là chưa có khóa).
- Đổi sang client Google khác sẽ xóa refresh token cũ và yêu cầu đăng nhập lại.
