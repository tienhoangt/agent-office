# Báo cáo: gắn task vào phiên có sẵn để theo dõi (phase 7)

## Thay đổi

- `lib/tasks.js`: trường `link`; tách `ownedCoordinator`/`trackedCoordinator`; action `/tasks/link`, `/tasks/unlink`; GET `/tasks/linkable-sessions`, `/tasks/tracked`; dispatch và `bind()` từ chối task gắn; `check()` không coi task gắn là "mất liên kết", phiên máy khác ghi "theo báo cáo từ máy <tên>"; `runLog` đọc history có giới hạn (7 file, 250 dòng) và cache; `createTask` cho task gắn chỉ đổi tiêu đề, mô tả, url, meta.
- `lib/sources.js`: `state.seen` = `[{id, fp}]`, đọc được định dạng chuỗi cũ; `pushTask` so dấu vân tay, mục đổi nội dung chỉ cập nhật task có sẵn.
- `server.js` (ít, cục bộ): `findSession`, `searchSessions`, `history` trong `moduleCtx`; `startedAt` trong bản ghi `session-left`.
- `public/tasks.html`, `public/tasks.js`, `public/tasks.css`, `public/app.js`, ba file locale.
- `docs/sources-setup.md`, `README.md`.
- Test: `test/task-link.test.js` (mới), `test/connector-store.test.js` (một dòng, theo định dạng `state.seen` mới).

## Test

- `node --test test/task-link.test.js`: 11/11 pass.
- `OFFICE_TEST_PORT=4440 npm test`: 226 test, 221 pass, 0 fail, 5 skip (theo nền tảng).
- `node --check` các file JS đã sửa: sạch.
- Chạy thật: server cổng 4440 với home tạm, `claude -p --setting-sources project --settings <file tạm>` trong thư mục `ABC-123-demo`; webhook, gắn, đồng bộ lại, log trước khi gắn, dispatch bị từ chối, khởi động lại vẫn giữ link, bỏ gắn. Trang `tasks.html`, `tasks.js`, `app.js` tải được. File tạm đã xoá, cổng 4440 đã trả.

## Quyết định

- Mục đã thấy mà nội dung đổi chỉ cập nhật task có sẵn, không tạo lại task đã xoá.
- Task đã gắn phiên khác phải bỏ gắn trước.
- Gợi ý cho task webhook so khớp phần id sau `<hook>:`.
- `sessionStartedAt`: `startedAt` từ history (trường mới của `session-left`), rồi `joinedAt`, rồi `linkedAt`.

## Việc chờ máy thật

Không có.

## Lưu ý

- Trước khi triển khai lên office thật: sao lưu `data/tasks.json` và `data/sources.json` thành `*.pre-link.bak` (bản cũ không hiểu `link` và `{id, fp}`).
- Google Chat: `gchatFetch` vẫn bỏ qua tin đã giao, nên tin Chat không đồng bộ lại; chỉ Jira, GitLab và webhook có đồng bộ lại.
