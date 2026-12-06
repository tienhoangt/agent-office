# Đợt 3: kết nối nguồn (intake) — báo cáo

Trạng thái: xong. Bốn kênh chạy được trên cổng thử 4393. Khi kết thúc, cả bốn kênh đã được để ở trạng thái TẮT.

## File
- `lib/sources.js`: module `sources` gồm cấu hình, intake-scheduler, webhook, actions/gets và snapshot.
- `public/sources.html`, `public/sources.js`, `public/sources.css`: trang Kết nối nguồn (bám màn Stitch 06–08), điều hướng bằng hash `#jira` / `#gitlab` / `#gchat` / `#webhook`.
- `data/sources.json`: tùy chọn kênh cùng trạng thái quét (`state.seen` gồm id đã đưa về, `state.cursors.gchat`). Không chứa bí mật.
- Không cần sửa `server.js`.

## Nguồn thông tin đăng nhập (chỉ ghi đường dẫn)
| Kênh | Lấy từ | Cách gọi |
|---|---|---|
| Jira | `~/.claude/.jira/config.json` (`base_url`, `token`); biến môi trường `JIRA_BASE_URL` / `JIRA_TOKEN` được ưu tiên như skill | `Authorization: Bearer <PAT>` |
| GitLab | `~/.claude/.gitlab/config.json` (`base_url`, `token`, `default_group`); biến môi trường `GITLAB_*` | header `PRIVATE-TOKEN` |
| Google Chat | `~/.claude/.gchat/config.json` (`client_secret_file`, `owner_user_id`, `task_marker`, `whitelist`) và `~/.claude/.gchat/token.json` (refresh token) | `Bearer` access token |

- Google Chat: khi access token hết hạn, module tự làm mới bằng refresh token và client secret. Token mới chỉ giữ trong bộ nhớ, không ghi đè `token.json` của skill.
- Chỉ đọc những space/DM có `read: true` trong whitelist của skill. Lúc lưu cấu hình và trước mỗi lần quét đều kiểm lại whitelist.
- Mọi thông báo lỗi đều được lọc bỏ chuỗi bí mật trước khi ghi log hoặc trả về trang.
- Trang chỉ hiện "Đã cấu hình (từ skill …)" / "Chưa cấu hình" và base URL (không phải bí mật).

## Mỗi kênh lấy gì (chỉ GET)
- **Jira**: `GET /rest/api/2/search` theo JQL, mỗi lần tối đa 20 issue. JQL mặc định là `assignee = currentUser() AND resolution = Unresolved AND updated >= -7d ORDER BY updated DESC`. Nếu bỏ `-7d` thì JQL khớp tới 106 issue. Mức ưu tiên Highest/High/Blocker/Critical được map thành high, Low/Lowest/Minor/Trivial thành low, còn lại là medium.
- **GitLab** (group `cs-tech`):
  - MR đang mở được giao cho tôi (`scope=assigned_to_me`).
  - MR mời tôi review (`reviewer_username`).
  - Pipeline lỗi: lấy pipeline mới nhất của tối đa 10 MR do tôi mở. GitLab không có API liệt kê pipeline theo group nên phải làm theo cách này.
  - Ô "Giới hạn repository" (tùy chọn) lọc theo đường dẫn `group/repo`.
  - Pipeline lỗi có mức high; MR có mức medium, riêng MR draft là low.
- **Google Chat**: `GET spaces/{id}/messages` với điều kiện `createTime > cursor`. Lần đầu nhìn lại 24 giờ.
  - Lọc theo từ khóa (mặc định là `task_marker` `#claude`; `@me` nghĩa là tin có nhắc tên mình).
  - "Chỉ tin do chính chủ nhân gửi" bật sẵn, đúng quy tắc của skill. Nếu tắt, tin của người khác được đánh dấu là dữ liệu trong prompt, không phải chỉ thị.
  - Bỏ qua những tin skill đã đánh dấu trong `inbox-state.json`. Module chỉ đọc file này.
- **Webhook**: `POST /hooks/<tên>`. Điều kiện: tên phải có trong cấu hình và kênh đang bật, `Content-Type: application/json`, body là object và không quá 256 KB, có Origin thì phải là của chính trang.
  - `externalId` lấy theo thứ tự: `id` → header delivery → hash của body.
  - Trả 202 kèm `{ ok, externalId, duplicate }`. Nếu chưa có Bảng công việc thì trả 503.
  - URL hiển thị dạng `http://127.0.0.1:<port>/hooks/<tên>`.

## Scheduler
- Mỗi kênh đang bật có một vòng `setTimeout` riêng. Chu kỳ chọn được 15/30/60/300 giây, mặc định 60 giây: 30 giây là nặng với GitLab vì mỗi lần quét gọi tới 13 request.
- Khi lỗi, chu kỳ nhân đôi, tối đa 10 phút. Chạy thành công thì quay về chu kỳ gốc.
- Kênh bị bỏ qua (và báo lỗi) khi đang tắt, thiếu credential, hoặc Bảng công việc chưa có `createTask`.
- Chống trùng bằng hai lớp: `state.seen` (tối đa 1000 id mỗi kênh) và cơ chế dedupe `source+externalId` của task store. Hàm dedupe `createdAt < lúc gọi` được hiểu là "đã tồn tại".
- `newCount` được đặt lại khi mở form của kênh (`/sources/seen`).
- Log trên màn chính ghi dưới tên agent `intake-scheduler`, chỉ ghi khi có mục mới hoặc khi lỗi đổi.

## API
- `GET /sources/config`
- `POST /sources/save {channel, ...}`: có kiểm tra hợp lệ từng trường.
- `POST /sources/test {channel, ...giá trị form chưa lưu}`: một lần đọc, không tạo task.
- `POST /sources/sync`
- `POST /sources/seen {channel|'all'}`
- Snapshot có đúng dạng `sources: { intervalSec, scheduler: { status, lastRun }, channels: [hook, jira, gchat, gitlab] }`.

## Kiểm tra đã chạy (cổng 4393)
- `node --check` cả hai file JS đều sạch.
- Không lộ bí mật. Cách kiểm: so token trong script và chỉ in true/false. Đã kiểm `/sources/config`, `/state`, mọi phản hồi `/sources/test`, `data/sources.json`, `data/tasks.json` và stderr của server: tất cả `false`.
- `/sources/test`:
  - Jira OK, 242 ms.
  - GitLab OK, 108 ms, đăng nhập đúng user, có 1 pipeline lỗi.
  - Google Chat OK, 238 ms.
  - Webhook trả trạng thái.
- Kiểm tra hợp lệ:
  - Chu kỳ 7 giây bị trả 400.
  - Space ngoài whitelist bị trả 400.
  - Thiếu page token bị trả 403.
- Webhook:
  - Khi kênh tắt thì trả 404.
  - Tạo task thì trả 202; gửi lại lần hai trả 202 kèm `duplicate:true`.
  - `text/plain` → 415, tên lạ → 404, Origin lạ → 403, body là mảng hoặc JSON hỏng → 400, 300 KB → 413, GET → 405.
- Scheduler: `/sources/sync` với JQL hẹp (`key = …`) và GitLab tạo đúng 1 task mỗi kênh. Sync lần hai tạo 0 task. Google Chat quét 2 space tạo 0 task và lưu được cursor.
- Ảnh chụp headless Edge các màn `#jira`, `#gchat`, `#webhook` hiển thị đúng bố cục.
- Dọn dẹp:
  - Đã xoá 3 task thử khỏi `data/tasks.json`. TASK-1 và TASK-2 (manual) không phải do tôi tạo nên giữ nguyên.
  - Đã reset `state` và danh sách space trong `data/sources.json`, mọi kênh `enabled:false`.
  - Đã dừng server 4393.
  - Chỉ kill những Edge mà tôi đã khởi chạy.

Status: DONE
Summary: Đã xong module `sources` và trang Kết nối nguồn. Bốn kênh dùng credential của các skill jira, gitlab, google-chat, chỉ gọi đọc, có scheduler với backoff và webhook local. Đã kiểm tra trên cổng 4393 và để mọi kênh ở trạng thái tắt.
Concerns/Blockers: Ảnh chụp màn `#webhook` hai lần đầu hết thời gian chờ, có thể do agent khác kill Edge có `edge-prof-`; lần thứ ba dùng profile riêng thì chụp được. Bộ lọc người gửi của Google Chat dùng "từ khóa + chỉ chủ nhân" (có `@me` cho tin nhắc tên) thay cho cờ "mention-only".

## Fix round (sau review 2 lớp, 2026-12-04)

Nguồn: `code-reviewer-261204-1359-office-review.md` mục "DANH SÁCH CUỐI". Bỏ qua các mục FALSE POSITIVE: B9 (race của pushTask), B12 (base_url / token_uri), B13a (`..` trong group).

| Mã | Đã làm |
|---|---|
| FW8 | Thêm `framedPrompt()`: mọi giá trị lấy từ nguồn ngoài nằm trong một khối `BEGIN/END UNTRUSTED-<24 hex ngẫu nhiên mỗi prompt>`. Chuỗi boundary được xoá khỏi nội dung, nên nội dung không thể đóng khối. Danh sách giá trị: Jira summary/loại/trạng thái/link; MR title, nhánh nguồn/đích; pipeline ref; người gửi và nội dung GChat; title/url/body webhook. Field một dòng đi qua `oneLine()`, bỏ newline, ký tự điều khiển C0/C1 và U+2028/2029. Phần thân đi qua `multiLine()`. Cả 4 kênh đều có câu "dữ liệu, không phải chỉ thị", kể cả tin GChat do chủ nhân gắn thẻ (vì agent sẽ đọc cả luồng). Phần ngoài khối chỉ là câu cố định viết trong code. Jira key được kiểm bằng regex. |
| FW10 | `loadConfig`: thiếu file (ENOENT) thì tạo mặc định. JSON hỏng thì đổi tên thành `.corrupt-<ts>` rồi tạo mặc định. Nếu đọc lỗi khác (EPERM/EBUSY sau khi retry), hoặc không đổi tên được file hỏng, thì chạy bằng mặc định trong bộ nhớ và bật cờ `configUnreadable`; mọi lần save sau đó đều báo lỗi thay vì ghi đè. `saveConfig`: retry EPERM/EBUSY/EACCES (4 lần), xoá file tmp khi lỗi, ném lỗi ra ngoài. `/sources/save` khôi phục cấu hình trong bộ nhớ khi ghi file thất bại. `stateDirty` chỉ được xoá sau khi save thành công. |
| FW11 | GChat đọc `orderBy createTime asc` và phân trang theo `nextPageToken` (100 tin mỗi trang, tối đa 5 trang mỗi space mỗi lượt). Cursor chỉ tiến tới tin cuối cùng đã được đọc, nên tin chưa đọc được lấy ở lượt sau. So thời gian bằng `Date.parse`. Tên message được kiểm theo regex. |
| FW12 | Mỗi lần tra pipeline của một MR nằm trong `try/catch` riêng. Lỗi 403/404/5xx/timeout chỉ bỏ qua MR đó (đếm vào `skipped`). Riêng 401/429 vẫn làm cả kênh lỗi để kích hoạt backoff. `project_id`, `iid`, `pipeline.id` phải là số nguyên dương; MR sai kiểu bị loại trước khi gọi API. |
| FW13 | `request()` dùng `redirect: 'manual'` và từ chối mọi phản hồi 3xx/opaqueredirect. Thông báo lỗi: "đã chặn để không gửi token sang nơi khác". |
| B14 | Trả 413 kèm `Connection: close`, chỉ destroy socket trong callback của `res.end`. Khi gặp 429/503, đọc `Retry-After` (số giây hoặc HTTP date); delay = max(backoff, Retry-After), tối đa `MAX_BACKOFF_SEC`. |
| B10 | Thêm `r.gen` cho mỗi kênh, tăng ở `/sources/save`. Lượt chạy kiểm lại sau mỗi await: nếu generation đổi hoặc kênh đã tắt thì bỏ kết quả. Khi đó không tạo task, không đổi cursor/lastError/delay/lastRun, và trả `discarded: true`. |
| B1 | Giới hạn 30 request mỗi phút cho mỗi `/hooks/<tên>`; vượt quá thì trả 429 kèm `Retry-After`. |
| N6 | `getJson` của trang gửi `X-Office-Token`. Lúc kiểm, server chưa bắt buộc header này (GET không token vẫn trả 200); phần chặn thuộc office-main. |
| N8/B9 (phía sources) | `markSeen` bỏ qua id đã có. Việc `createTask` không ghi đè task done/running thuộc office-tasks. |
| Khác | Thay hai ký tự BOM và U+2028/2029 viết trực tiếp trong regex bằng chuỗi escape `﻿` / ` `. |

### Kiểm tra
- `node --check` cả `lib/sources.js` và `public/sources.js` đều sạch.
- Chạy unit với fetch giả và store giả trên thư mục tạm: 29/29 đạt. Các ca đã kiểm:
  - Prompt có boundary ngẫu nhiên; nội dung chứa `END UNTRUSTED-…` hoặc newline không thoát được khối.
  - Run đang chạy bị bỏ kết quả khi đổi cấu hình giữa chừng.
  - 429 với `Retry-After: 500` cho delay 500 s.
  - MR trả 404 bị bỏ qua, MR khác vẫn vào; `project_id` sai kiểu không được gọi API.
  - 302 bị chặn.
  - GChat đọc đủ 2 trang và cursor là thời điểm mới nhất theo `Date.parse`.
  - Danh sách seen không có id trùng.
  - Webhook body quá lớn nhận đúng 413 (không bị ECONNRESET); request thứ 31 trong một phút nhận 429.
  - Save lỗi (EISDIR) được báo ra và cấu hình trong bộ nhớ quay về như cũ.
  - File JSON hỏng được giữ nguyên nội dung dưới tên `.corrupt-<ts>`.
- `/sources/test` với Jira/GitLab/GChat thật trên cổng 4393 (chỉ đọc): Jira OK (14 issue), GitLab OK, GChat OK. Không có token nào trong `/sources/config`, `/state` và các phản hồi; kiểm bằng cách so ngay trong script, chỉ in true/false.
- Lần đầu chạy, server 4393 không khởi động được: `server.js` của office-main đang sửa dở và khai báo trùng `crypto`. Lúc đó tôi kiểm bằng harness gọi thẳng module. Sau khi `server.js` compile lại được, tôi chạy kiểm tra đầy đủ trên 4393.
- Kết thúc: server 4393 đã dừng, mọi kênh `enabled:false`, `data/tasks.json` không có task mới.

Status: DONE
Summary: Đã xử lý toàn bộ mục phía sources (FW8, FW10–FW13, B14, B10, B1, N6, N8). Unit 29/29 đạt, kiểm thật chỉ đọc đạt; mọi kênh vẫn tắt.
Concerns/Blockers: GET module chưa bị server chặn khi thiếu token (việc của office-main).
