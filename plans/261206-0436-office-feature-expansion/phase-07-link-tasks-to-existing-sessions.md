---
phase: 7
title: "Gắn task vào phiên có sẵn để theo dõi"
status: done
priority: P1
effort: "1.5-2d"
dependencies: [2]
---

# Phase 7: Gắn task vào phiên có sẵn để theo dõi

> **[Red Team, 2026-12-06]** Phase này đã được viết lại sau red team: 2 reviewer, 10 phát hiện sau khi gộp, chủ nhân nhận cả 10. Báo cáo: [bảo mật](../reports/red-team-261206-1156-phase7-security.md), [giả định](../reports/red-team-261206-1156-phase7-assumptions.md).

## Goal

Task từ Jira, Google Chat (và mọi nguồn khác) gắn được vào một phiên **đang chạy** hoặc **đã có từ trước**. Trường hợp điển hình: việc đã được làm ở phiên đó, còn task từ nguồn đồng bộ về sau.

Gắn ở chế độ **chỉ theo dõi**. Office không mở phiên, không gửi prompt, và không bao giờ đổi tên hay chuyển phòng phiên được theo dõi. Task chỉ ghi nhận phiên nào đang hoặc đã xử lý nó, và hiện tiến độ của phiên đó.

## Quyết định của chủ nhân (2026-12-06)

- Chế độ chỉ theo dõi: không mở phiên, không gửi prompt, không đổi tên, không chuyển phòng.
- Đánh dấu "Hoàn thành" **chưa** ghi ngược trạng thái về Jira hay Google Chat. Mọi kết nối nguồn vẫn chỉ đọc.
- Bỏ gắn thì task **quay về trạng thái trước khi gắn**. Task đã "Hoàn thành" vẫn giữ "Hoàn thành".

## Context: các chỗ trong code hiện tại

- Task chỉ gắn với phiên **do chính nó mở** qua `/tasks/dispatch`, bằng marker ngẫu nhiên (`lib/tasks.js:268-300`).
- `pushTask` dừng ngay nếu `externalId` đã có trong danh sách đã thấy của kênh (`lib/sources.js:414`), trước khi gọi `createTask` (`:416`). Vì vậy hiện nay **không có đồng bộ lại nào** tới được task.
- `createTask` bỏ qua cập nhật khi task đang `running` hoặc `done` (`lib/tasks.js:220`).
- `check()` đưa mọi task `running` không có `sessionId` và không có dispatch chờ về `assigned`, kèm cảnh báo "Mất liên kết" (`lib/tasks.js:330-336`).
- `coordinatorOf` (`lib/tasks.js:98`) được `/tasks/update` dùng để đổi tên phiên (`:456-460`), và `/tasks/assign` dùng để chuyển phòng (`:473-477`).
- `/tasks/dispatch` chỉ từ chối khi phiên đang có mặt (`lib/tasks.js:495-496`).
- `runLog` chỉ lấy log sau `task.receivedAt` (`:397`), từ log trong RAM tối đa 300 dòng (`server.js:33`). `/tasks/get` gọi `runLog` mỗi lần trang tải lại chi tiết (`public/tasks.js:671-672`).

## Files

- Modify: `lib/tasks.js`:
  - trường `link`;
  - tách `ownedCoordinator` và `trackedCoordinator`;
  - action `/tasks/link`, `/tasks/unlink`, và GET `/tasks/linkable-sessions`;
  - sửa `normalizeTask`, `createTask`, `check()`, `runLog`, `sessionInfo`, `/tasks/dispatch`, `/tasks/update`, `/tasks/assign`
- Modify: `lib/sources.js`: `pushTask` dùng dấu vân tay nội dung thay cho danh sách externalId đã thấy
- Modify: `server.js`: `moduleCtx.findSession(sessionKey)` và `moduleCtx.searchSessions({q, limit})`, chỉ trả metadata (`sessionKey, name, cwd, provider, machine, lastAt, present, startedAt`)
- Modify: `public/tasks.html`, `public/tasks.js`, `public/tasks.css`: nút "Gắn vào phiên có sẵn", hộp chọn phiên, chip phiên trên thẻ, nút "Bỏ gắn"
- Modify: `public/app.js`: mục "Task đang theo dõi" trong panel chi tiết của điều phối, đọc qua GET cần page token
- Create: `test/task-link.test.js`

## Steps

1. **Mô hình dữ liệu.**
   - `task.link = null | { mode: 'track', sessionKey, linkedAt, sessionStartedAt, prevStatus }`.
   - `task.sessionId` chỉ dùng cho luồng dispatch như hiện nay.
   - **[Red Team]** `normalizeTask` phải đưa `link` vào danh sách field được giữ, và kiểm tra `sessionKey` theo `lib/session-key.js` (phase 2). Một phiên gắn được nhiều task; một task chỉ gắn với một phiên.
2. **[Red Team] Tách phiên sở hữu và phiên theo dõi.**
   - `ownedCoordinator(task)` thay cho `coordinatorOf` hiện tại, và chỉ dựa vào `task.sessionId` (phiên do dispatch mở).
   - `trackedCoordinator(task)` dựa vào `task.link.sessionKey`.
   - `/tasks/update` (đổi tên) và `/tasks/assign` (chuyển phòng) **chỉ** gọi `ownedCoordinator`. Task đang gắn mà đổi phòng chỉ đổi `task.room`, không đụng tới phiên.
   - `sessionInfo`, `runLog` và `check()` dùng phiên sở hữu nếu có, ngược lại dùng phiên theo dõi.
3. **Action `/tasks/link` nhận `{id, sessionKey}`.**
   - Kiểm tra phiên qua `ctx.findSession(sessionKey)`, tra trực tiếp theo key, không lọc trong một danh sách giới hạn. Phiên phải có mặt trong office, trong history hoặc trong chỉ mục.
   - **[Red Team]** Từ chối khi task có dispatch đang chờ (`hasPending`) **hoặc** đang có `sessionId`, tức là đang sở hữu một phiên. Lỗi: "Công việc đang có phiên điều phối riêng".
   - Lưu `prevStatus` là trạng thái hiện tại. Trạng thái mới: task `done` vẫn giữ `done`; các trạng thái khác chuyển thành `running`.
   - `sessionStartedAt` = `startedAt` của phiên lấy từ history hoặc chỉ mục. Nếu không có thì dùng `joinedAt` của điều phối đang có mặt. Nếu vẫn không có thì dùng `linkedAt`.
   - **[Red Team]** Khởi tạo sẵn trạng thái theo dõi `watch` cho task, giống `bind()` (`lib/tasks.js:291`), để vòng kiểm tra đầu tiên không ghi thêm một sự kiện `SESSION` thừa.
   - Không gọi `openSession`, `renameSession` hay `moveCoordinator`, và không gửi gì vào phiên.
   - Ghi sự kiện `LINK`: "Gắn để theo dõi phiên <tên> (không gửi prompt)".
4. **Action `/tasks/unlink`:** khôi phục `status = link.prevStatus` (task `done` giữ `done`), xóa `link`, xóa `watch` của task, ghi sự kiện `UNLINK`.
5. **[Red Team] Dispatch và gắn loại trừ nhau ở phía server.**
   - `/tasks/dispatch` từ chối khi task có `link`, với lỗi "Đang gắn để theo dõi phiên khác; bỏ gắn để điều phối". Điều này đúng kể cả khi phiên theo dõi đã rời.
   - `bind()` không gắn phiên vào task có `link`.
   - Giao diện tắt nút tương ứng, nhưng server mới là nơi chặn.
6. **[Red Team] `check()` cho task đã gắn.**
   - Task có `link` không bao giờ rơi vào nhánh "mất liên kết dispatch".
   - Phiên có mặt hoặc rời đi thì ghi `SESSION` như hiện nay.
   - Task `done` đã gắn không bị đổi trạng thái.
7. **[Red Team] Đồng bộ lại từ nguồn.**
   - `pushTask` lưu `{externalId → fingerprint}`, trong đó fingerprint là sha256 của tiêu đề, mô tả, url và meta. Thay cho danh sách chỉ có externalId; `MAX_SEEN` giữ như cũ.
   - Item đã thấy mà fingerprint không đổi thì bỏ qua như hiện nay. Fingerprint khác thì gọi `createTask`.
   - Trong `createTask`, task có `link` (kể cả đang `running`) chỉ được cập nhật **tiêu đề, mô tả, url và meta**, kèm sự kiện `SYNC`.
   - **Prompt và `sourcePrompt` không bao giờ thay đổi** khi task đang gắn. Vì vậy nội dung độc chèn qua webhook, Jira hay Chat trong lúc gắn không thể bị gửi đi khi bỏ gắn rồi điều phối.
   - Task không gắn giữ đúng hành vi hiện có.
   - Kiểm tra `state.seen` cũ khi đọc: phần tử dạng chuỗi được chuyển thành `{id, fp: null}`, nghĩa là đồng bộ lần kế tiếp coi như đã đổi một lần.
8. **[Red Team] Nhật ký chạy có giới hạn.**
   - Task đã gắn lấy log từ `link.sessionStartedAt`.
   - Phiên có mặt: lấy log trong RAM cộng với history của phase 2, tối đa 7 file theo ngày (cùng giới hạn của phase 2) và 250 dòng.
   - Kết quả cache theo `(task.id, rev, ngày mới nhất của history)`, để các lần tải lại `/tasks/get` không đọc lại đĩa.
   - Các dòng có thời điểm trước `linkedAt` được đánh dấu "trước khi gắn".
9. **[Red Team] Danh sách phiên để chọn chỉ qua GET có token.**
   - `GET /tasks/linkable-sessions?q=&taskId=` cần page token như các module GET khác. Danh sách này không bao giờ vào snapshot, `/state` hay `/events`.
   - Gợi ý gắn: xếp lên đầu các phiên có tên hoặc `cwd` chứa `externalId` của task (ví dụ `ABC-123`, so khớp `includes` không phân biệt hoa thường). Không dùng từ trong tiêu đề, vì tiêu đề do nguồn ngoài kiểm soát. Không dùng `firstPrompt`.
   - Gợi ý chỉ để xếp thứ tự và luôn có nhãn "gợi ý". Không bao giờ tự gắn.
10. **[Red Team] Phiên ở máy khác.** Gắn được, vì chỉ để theo dõi. Các sự kiện `SESSION` và `IDLE` của phiên đó ghi rõ "theo báo cáo từ máy <tên>", và không có câu "Bấm Hoàn thành" như với phiên cục bộ.
11. **Giao diện.**
    - Nút "Gắn vào phiên có sẵn" nằm cạnh "Giao phòng".
    - Hộp chọn có ô tìm, hai nhóm "Đang có mặt" và "Đã rời (30 ngày)", nhãn máy, và lần hoạt động cuối.
    - Thẻ task có chip "🔗 <tên phiên>" kèm trạng thái.
    - Panel điều phối có mục "Task đang theo dõi".
    - Mọi chuỗi chỉ gán qua `textContent`.

## Verification

`node --test test/task-link.test.js` phải phủ các trường hợp sau:

- Gắn vào phiên có mặt: trạng thái thành `running`; spy xác nhận không có lời gọi `openSession`, `renameSession` hay `moveCoordinator`. **[Red Team]** Sau đó `/tasks/update` đổi tên session và `/tasks/assign` đổi phòng vẫn không gọi `renameSession` hay `moveCoordinator` lên phiên được theo dõi.
- **[Red Team]** Chạy `check()` 3 lần liên tiếp không làm mất liên kết và không ghi "Mất liên kết".
- `sessionKey` không tồn tại thì bị từ chối. Task đang có dispatch chờ, hoặc đang có `sessionId`, thì bị từ chối.
- **[Red Team]** `/tasks/dispatch` trên task đã gắn bị từ chối, kể cả khi phiên theo dõi đã rời.
- **[Red Team]** Đồng bộ lại qua **đường thật** (`pushTask`):
  - cùng `externalId`, tiêu đề mới: task đã gắn được cập nhật tiêu đề và có `SYNC`;
  - cùng nội dung: bỏ qua;
  - prompt mới từ nguồn: `prompt` và `sourcePrompt` của task đã gắn không đổi;
  - task không gắn giữ hành vi cũ;
  - `state.seen` dạng cũ (mảng chuỗi) được đọc đúng.
- `runLog` có dòng từ trước `receivedAt`, đọc tối đa 7 file history, và gọi lần thứ hai thì lấy từ cache (đếm số lần đọc file).
- Bỏ gắn: task `assigned` quay về `assigned`; task `done` giữ `done`.
- `link` còn nguyên sau khi lưu rồi đọc lại (`normalizeTask`).

Kiểm tra trên instance 4394:

- Chạy `npm run demo` để có phiên.
- Tạo task qua webhook, rồi gắn vào phiên.
- Gửi lại cùng `externalId` với tiêu đề mới. Bảng công việc hiện tiêu đề mới, chip phiên và nhật ký có phần trước khi gắn.

## Risk / Rollback

- Rủi ro: gắn nhầm phiên. Có "Bỏ gắn", và việc gắn không có tác dụng phụ nào lên phiên.
- Rủi ro: phiên cũ đã quá 30 ngày nên không còn trong history. Chip hiện "phiên không còn dữ liệu", task vẫn giữ `link`.
- **[Red Team] Rollback.**
  - Bản cũ đọc `tasks.json` sẽ bỏ `link`, rồi `check()` cũ đưa task về `assigned`, làm mất liên kết vĩnh viễn.
  - Vì vậy trước khi triển khai phải sao lưu `data/tasks.json` và `data/sources.json` thành `*.pre-link.bak`. Rollback là khôi phục hai file này cùng với code cũ.
  - Phần đổi format `state.seen` cũng nằm trong `sources.json` nên được bản sao lưu này bao gồm.

## Kết quả khi làm (2026-12-06)

Đã làm đủ 11 bước, kể cả mọi mục **[Red Team]**.

- `lib/tasks.js`: trường `link` (`{mode:'track', sessionKey, name, linkedAt, sessionStartedAt, prevStatus}`), `normalizeTask` giữ và kiểm tra `link` bằng `isSessionKey`. `coordinatorOf` tách thành `ownedCoordinator` (chỉ `sessionId`) và `trackedCoordinator` (`link.sessionKey`). `/tasks/update` và `/tasks/assign` chỉ dùng phiên sở hữu; task đang gắn đổi phòng chỉ đổi `task.room`, giữ trạng thái. Action `/tasks/link`, `/tasks/unlink`; GET `/tasks/linkable-sessions` và `/tasks/tracked` (page token). `/tasks/dispatch` và `bind()` từ chối task có `link`. `check()` không đưa task gắn vào nhánh "mất liên kết"; phiên máy khác dùng câu "theo báo cáo từ máy <tên>". `runLog` của task gắn đọc history từ `sessionStartedAt` (tối đa 7 file, 250 dòng), cache theo (task, rev, ngày), luôn ghép log RAM; dòng trước `linkedAt` có `beforeLink`. `createTask` với task gắn chỉ cập nhật tiêu đề, mô tả, url, meta (sự kiện `SYNC`), không đổi `prompt`/`sourcePrompt`.
- `lib/sources.js`: `state.seen` thành `[{id, fp}]` (fp = sha256 của tiêu đề, mô tả, url, meta); phần tử chuỗi cũ đọc thành `{id, fp:null}`.
- `server.js`: `findSession`, `searchSessions` (chỉ metadata), `history` trong `moduleCtx`; bản ghi `session-left` có thêm `startedAt`.
- Giao diện: `public/tasks.html/js/css` (nút "🔗 Gắn vào phiên có sẵn", hộp chọn có ô tìm, nhóm "Đang có mặt"/"Đã rời (30 ngày)", nhãn máy, lần hoạt động cuối, nhãn "gợi ý"; chip phiên trên thẻ; nút "Bỏ gắn"; dòng log "trước khi gắn"); `public/app.js` mục "Task đang theo dõi" trong panel điều phối. Khóa mới có ở cả `vi`, `en`, `kiemhiep`.
- Tài liệu: `docs/sources-setup.md` (đồng bộ lại, gắn phiên, sao lưu `*.pre-link.bak` trước khi lên bản), `README.md`.
- Test: `test/task-link.test.js` 11 test (gồm một server thật đi qua webhook `pushTask`); sửa `test/connector-store.test.js` một dòng vì định dạng `state.seen` đổi có chủ đích. `npm test`: 226 test, 221 pass, 0 fail, 5 skip (theo nền tảng).
- Chạy thật trên máy này (cổng test 4440, home tạm): một phiên `claude -p` thật trong thư mục `ABC-123-demo`, webhook tạo task, hộp chọn gợi ý đúng phiên, gắn được, gửi lại cùng nội dung thì bỏ qua, gửi tiêu đề mới thì task đổi tiêu đề và có `SYNC`, prompt không đổi, dispatch bị từ chối, log có 5 dòng "trước khi gắn"; khởi động lại server vẫn giữ link và log; bỏ gắn về `new`.

Quyết định thêm:
- Đồng bộ lại một mục đã thấy chỉ cập nhật task có sẵn (`createTask(..., {updateOnly:true})`), không tạo lại task chủ nhân đã xóa, để giữ hành vi cũ.
- Một task đã gắn phiên khác thì phải bỏ gắn trước khi gắn phiên mới.
- Gợi ý cho task webhook so khớp cả phần id sau tiền tố `<hook>:`.
- Phiên được lấy `startedAt` từ bản ghi `session-left` (thêm trường mới), không có thì dùng `joinedAt`, rồi `linkedAt`.

Không còn việc chờ máy thật.
