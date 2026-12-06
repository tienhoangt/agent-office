# Cook: feature expansion, phase 8 (setup lần đầu, doctor, hướng dẫn cho agent)

## Thay đổi

- Mới: `lib/setup.js`, `lib/setup-routes.js`, `scripts/setup.cjs`, `scripts/start-hidden.vbs`, `public/settings.html|js|css`, `docs/agent-setup.md`, `AGENTS.md`, `CLAUDE.md`, `GEMINI.md`, `test/setup.test.js`.
- Sửa: `lib/hook-manifest.js` (`hookCommand`, `isOfficeHookCommand`), `server.js` (config, probe, `req` cho action module, `settings.html` vào `TOKEN_PAGES`, ctx cho module setup), `lib/tasks.js` (múi giờ qua ctx), `package.json` (script `setup`, `doctor`), `public/app.js` (banner), `public/index.html|tasks.html|sources.html` (tab Thiết lập, bỏ nút ngôn ngữ), `public/i18n.js` (bỏ `data-lang-short`), `public/style.css` (bỏ `.lang-pick`, thêm banner), ba file locale, `test/i18n.test.js` (quét `settings.js`), README, `docs/hooks-setup.md`, `docs/labels-i18n.md`.
- Yêu cầu bổ sung trong ngày: tab "Thiết lập" (vi "Thiết lập", en "Settings", kiemhiep "Nội quy môn phái") làm nơi duy nhất cho cấu hình; bỏ nút chọn ngôn ngữ trên thanh trên cùng (khóa `AgentOffice.Language.Short` bị xóa vì không còn dùng).

## Test

- `OFFICE_TEST_PORT=4440 node --test test/setup.test.js`: 34/34 đạt.
- `OFFICE_TEST_PORT=4440 npm test`: 141/141 đạt.
- `node --check` trên mọi file JS đã sửa: đạt.
- Máy thật: `server start/stop` qua VBS; `claude -p --settings <tạm>` gửi sự kiện tới 4440; doctor `ok: true`, `hook-roundtrip` đúng instance; trang Thiết lập chụp bằng Chrome headless; `agy -p` chỉ ra `docs/agent-setup.md` từ file trỏ.

## Quyết định

Xem mục "Kết quả khi làm" trong phase file: wizard nằm trong `settings.html`; cache doctor không hết hạn 30 s; hook trên Windows chạy qua Git Bash (đã xác minh); mã duyệt gắn hash của file đích; `claude.cmd` là `warn`; file trỏ viết tiếng Anh.

## Còn lại trên máy thật

- `autostart on` thật qua đăng xuất/đăng nhập (và khi dùng pin), rồi gỡ. Việc đăng ký task thử để xác minh không cần quyền admin bị chặn trong phiên này.
- Kiểm tra bằng agent theo kịch bản của phase (Claude mặc định, Claude tự động dừng ở mã 3, agy, Codex khi có).

## Lưu ý

- Live office chưa có `data/office-config.json` sẽ được chuyển tới trang Thiết lập đúng một lần ở lần mở `/` đầu tiên sau khi cập nhật.
- `server.js` bị sửa ở vài chỗ nhỏ (config, probe, ctx, `TOKEN_PAGES`, action nhận `req`, gọi `onListening`); các phase song song cũng sửa file này nên có thể cần gộp tay.
