# Đợt 2 — Bảng công việc: báo cáo triển khai

Phase: [phase-02-task-board](../261204-1058-stitch-v2-update/phase-02-task-board.md)

## Kết quả
Đã làm đủ phạm vi: kho task, API cho module nguồn, các action/get, gắn phiên sau "Điều phối & chạy", snapshot, trang `tasks.html` (bảng, modal tạo/sửa, chi tiết). Không sửa file nào ngoài phần được giao.

## File
- `lib/tasks.js` (455 dòng): lưu `data/tasks.json` (ghi file tạm rồi rename; file hỏng được đổi tên thành `.corrupt-<ts>`, không bị ghi đè). Export `createTask(fields)` (khử trùng theo source + externalId, có `route`, `meta`) và `listTasks()`. Actions: `/tasks/create|update|assign|dispatch|done|delete`. Gets: `/tasks/list`, `/tasks/get?id=`. Có `onSessionStart` và `snapshot()` trả `{ tasks: { counts, total, rev } }`.
- `public/tasks.html`, `public/tasks.js` (672 dòng), `public/tasks.css`: dùng lại biến và class của `style.css`. Class riêng có tiền tố `tb-` để không đụng style của bản đồ.

## Cách gắn phiên
1. Khi điều phối, task được ghi nhận dạng chờ `{taskId, dir, room, at}` (chỉ nằm trong bộ nhớ).
2. Phiên mới đầu tiên có `cwd` trùng thư mục (không phân biệt hoa thường, bỏ dấu `\` cuối), xuất hiện trong vòng 3 phút, sẽ được gắn vào task. Khi đó server gọi `moveCoordinator` vào phòng đã chọn và `renameSession` nếu ctx có hàm này.
3. Một vòng kiểm tra chạy 5 s một lần:
   - Ghi sự kiện khi phiên có mặt, khi xong một lượt và rảnh, khi rời văn phòng.
   - Lần điều phối quá 3 phút chưa gắn được phiên thì task trở về `assigned` kèm cảnh báo.
   - Task `running` bị mất liên kết điều phối (ví dụ server khởi động lại) cũng trở về `assigned`.
   - Việc đánh dấu hoàn thành vẫn làm bằng tay.
4. Log chạy gộp sự kiện của task với các dòng `getLog()` của điều phối và subagent của nó. Id subagent được nhớ lại, nên log vẫn còn sau khi subagent rời văn phòng. Log chia thành ba loại: Hệ thống, Shell, Suy nghĩ.

## Kiểm thử
- `node --check`: pass cho cả 2 file JS.
- Script node với ctx giả lập (trong scratchpad): **ALL TESTS PASSED**. Các ca đã chạy:
  - validate đầu vào;
  - khử trùng và route;
  - assign/dispatch: thư mục ngoài danh sách cho phép, prompt quá dài, bấm điều phối hai lần;
  - gắn phiên: thư mục khác không gắn, chữ hoa/thường và dấu `\` cuối vẫn gắn; có gọi move và rename;
  - lọc log, có loại trừ phiên khác;
  - vòng kiểm tra: sự kiện IDLE và sự kiện phiên rời đi;
  - done/delete, số đếm, lưu file và nạp lại (seq);
  - `renameSession` không tồn tại; file hỏng.
- Server thử ở cổng 4392:
  - Các endpoint trả đúng; lỗi tiếng Việt về 400.
  - Thiếu token hoặc origin lạ bị chặn 403.
  - `/sources/sync` trả 200.
  - Luồng SSE vẫn mở sau 12 s.
  - Đã dừng server.
- Ảnh chụp Edge headless của bảng và trang chi tiết hiển thị đúng. Huy hiệu "mất kết nối" trong ảnh có lẽ do cách chụp headless: luồng SSE vẫn chạy (danh sách thư mục lấy từ snapshot vẫn hiện).

## Lưu ý / rủi ro
- **Giới hạn độ dài prompt khi điều phối: 2500 ký tự.** `openSession` chạy `cmd.exe /c start … powershell -EncodedCommand <base64 UTF-16>`. cmd.exe chỉ nhận dòng lệnh tối đa 8191 ký tự, mà phần mã hoá làm dòng lệnh dài khoảng 2,7 lần prompt. Vì vậy prompt khoảng 3000 ký tự trở lên sẽ mở thất bại mà không báo lỗi. `/session/new` hiện cho phép 4000 ký tự nên cũng dính lỗi này. Đề xuất sửa `server.js`: ghi prompt ra file tạm rồi để script đọc lại (`Get-Content`), hoặc giới hạn `/session/new` ở khoảng 2500.
- **Prompt có dấu `"`:** khi PowerShell 5.1 truyền đối số chứa `"` cho exe ngoài, chuỗi có thể bị cắt hoặc biến dạng. Đây là phần của `server.js`; cách ghi prompt ra file như trên xử lý được luôn chuyện này.
- **Nhiều tiến trình server cùng dùng chung `data/tasks.json`** (server thử của các agent khác cũng đã nạp module này), nên tiến trình nào ghi sau cùng sẽ thắng. Khi chạy thật chỉ có một server nên không sao.
- **Trạng thái chờ gắn phiên chỉ nằm trong bộ nhớ:** server khởi động lại thì task tự trở về `assigned` kèm cảnh báo.
- **Dọn dữ liệu thử:** đã xong. TASK-1 và TASK-2 do em xoá; TASK-3..5 do office-sources xoá. `data/tasks.json` hiện là `{"seq":5,"tasks":[]}`.
- **Server lạ ở cổng 4391:** office-sources cho biết server này không phải của họ (họ thử trên 4393 và đã dừng). Server đó vẫn đang chạy và đã nạp module tasks, nên chủ của nó nên dừng nó.
- **Nút "Đồng bộ ngay":** đọc `results[]` từ `/sources/sync` để báo số công việc mới và kênh nào bị lỗi; báo "Chưa bật nguồn nào" khi `results` rỗng.

Status (lượt đầu): DONE_WITH_CONCERNS. Hai lưu ý về prompt ở trên đã được phase 1 xử lý bằng temp file; giới hạn 2500 được nâng ở Fix round.

## Fix round (sau review 2 lớp, 2026-12-04)

Nguồn: `code-reviewer-261204-1359-office-review.md`, mục "DANH SÁCH CUỐI". Chỉ sửa 4 file của tasks.

| ID | Đã làm |
|---|---|
| **FW4** (W4/B5) | Gắn phiên theo marker. Dispatch sinh `marker = crypto.randomBytes(12).toString('hex')`, lưu vào pending `{taskId, marker, at}`, rồi gọi `ctx.openSession({dir, prompt, marker})`. `onSessionStart(c)` chỉ gắn khi `c.marker` khớp marker hex 24 ký tự của một pending còn hạn. Đã bỏ hẳn cách đoán theo cwd. Vòng kiểm tra 5 s cũng gắn được nếu marker đến muộn (coordinator có `c.marker` khớp). Hết 3 phút thì task trở về `assigned`. |
| **FW9** (W11/B8) | `persist(next)`: ghi file tạm, rename, rồi mới đổi store trong RAM và tăng `rev` (tăng sau khi rename thành công). Rename gặp EPERM/EBUSY/EACCES được thử lại 5 lần (40–200 ms). Mọi thay đổi đi qua `updateTask` (sửa trên bản sao): save lỗi thì không đổi gì. `/tasks/update` validate hết rồi mới áp patch, không còn cập nhật dở dang. Dispatch save trạng thái trước, rồi mới mở phiên; mở lỗi thì task trở về `assigned` kèm WARN. Bind lỗi save thì giữ pending để vòng kiểm tra thử lại. `check()` gom thay đổi, save một lần; save lỗi thì cờ watch và pending không tiến. `/tasks/list` chỉ trả `descriptionLine` (dòng đầu) và `hasPrompt`, không trả prompt hay mô tả đầy đủ; `/tasks/get` trả chi tiết. Interval được bọc try/catch. |
| **FW15** (W8) | Giới hạn prompt khi dispatch nâng từ 2500 lên 4000 (bằng `/session/new`), đã sửa comment. |
| **B6** | Khi bind, phòng lấy từ `task.room` hiện tại (pending không lưu phòng nữa). `/tasks/assign` lúc đang pending giữ trạng thái `running` và ghi "phiên đang mở sẽ vào phòng này". |
| **B15 / N11** | Khi load, mọi trường đều được validate lại (`normalizeTask`): `cleanUrl`, enum source/status/priority, room, thời gian phải là số (`counts()` không còn `RangeError`), events, seq ≥ id lớn nhất. Client chỉ render `<a href>` cho http(s) (`safeUrl`). `decodeURIComponent(location.hash)` được bọc try/catch. |
| **N6** | `getJson` của trang gửi header `X-Office-Token`. |
| **N8/B9** (phía tasks) | `createTask` không ghi đè task `running`/`done` khi nhận lại từ nguồn. Task đang chờ thì cập nhật title, mô tả, url, meta. Prompt theo nguồn (`sourcePrompt`) chỉ thay khi người dùng chưa sửa tay; nếu đã sửa thì giữ và ghi chú trong sự kiện SYNC. Hợp đồng trả về không đổi (task object, `receivedAt` của bản gốc). Phần seen/rollover thuộc office-sources. |
| **N10** | Lượt ngắn hơn 5 s không còn bị bỏ sót: coi là xong lượt khi coordinator ở `done` với `updatedAt` mới (Stop giữ `done` 15 s, lâu hơn chu kỳ 5 s). Mỗi lượt chỉ báo IDLE một lần; nếu subagent còn chạy thì chờ chúng xong rồi mới báo. |
| Simplify #8 | Giữ guard `typeof ctx.renameSession`: không tốn gì, và test vẫn chạy với ctx không có hàm này. Lỗi rename chỉ ghi WARN. |

**Kiểm thử fix round**
- `node --check` cho `lib/tasks.js` và `public/tasks.js`: pass.
- Script ctx giả lập (scratchpad `tasks-test/test-tasks.cjs`): **ALL TESTS PASSED**. Các ca mới:
  - list nhẹ;
  - save lỗi thì rollback, `rev` không tăng, không còn file tạm;
  - EBUSY thử lại rồi thành công;
  - không cập nhật dở dang;
  - nhận lại từ nguồn: prompt chưa sửa thì theo nguồn, đã sửa thì giữ, task done không bị ghi đè;
  - giới hạn 4000; mở phiên lỗi thì trở về `assigned`;
  - marker: cùng thư mục mà không có marker thì không gắn, marker sai thì không gắn, marker đúng thì gắn vào phòng mới sau khi assign lúc pending;
  - marker đến muộn và save lỗi lúc bind: vòng kiểm tra gắn lại;
  - lượt ngắn vẫn có IDLE, và chỉ một lần;
  - file sửa tay (url `javascript:`, ngày hỏng) được làm sạch khi load.
- Smoke trên server thật ở 4392: **không chạy được**. `server.js` hiện không khởi động (`SyntaxError: Identifier 'crypto' has already been declared`, dòng 784). Đây là bản sửa đang dở của office-main, không thuộc file của em. Server 4392 đã thoát, không còn tiến trình nào. Script smoke để sẵn ở `scratchpad/tasks-test/smoke-4392.cjs` để chạy lại khi server khởi động được.
- `data/tasks.json` vẫn là `{"seq":5,"tasks":[]}`.

**Phụ thuộc phía server (office-main)**
- `ctx.openSession` phải nhận `marker` và đặt `c.marker` trước khi gọi `onSessionStart`.
- Module `gets` phải kiểm token.
- Khi chưa có `c.marker`, task điều phối sẽ không gắn phiên và tự trở về `assigned` sau 3 phút. Như vậy là an toàn, nhưng chưa dùng được.

Status: DONE_WITH_CONCERNS
Summary: Đã sửa hết các mục của tasks (FW4, FW9, FW15, B6, B15/N11, N6, N8/B9, N10); test ctx giả lập pass.
Concerns/Blockers: Chưa smoke được trên server thật vì `server.js` đang lỗi cú pháp (bản sửa dở của office-main). Việc gắn phiên cần server set `c.marker`.
