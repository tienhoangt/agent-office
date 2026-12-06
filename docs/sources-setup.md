# Cấu hình kết nối nguồn (Jira, GitLab, Google Chat)

Trang **Kết nối nguồn** (`/sources.html`) quét Jira, GitLab và Google Chat theo chu kỳ, và tạo task trên Bảng công việc. Office tự giữ credential, tự đăng nhập Google, tự giữ whitelist và trạng thái. Máy không cần cài skill Claude nào, và prompt sinh ra không bắt phiên Claude dùng skill.

Code: [`lib/sources.js`](../lib/sources.js) (bảng adapter `CONNECTORS`), [`lib/connector-store.js`](../lib/connector-store.js) (kho credential), [`lib/gchat-oauth.js`](../lib/gchat-oauth.js) (đăng nhập Google).

## Credential nằm ở đâu

| Hệ điều hành | File |
|---|---|
| Windows | `%LOCALAPPDATA%\claude-office\connectors.json` |
| Khác | `~/.config/claude-office/connectors.json` (thư mục `0700`, file `0600`) |

- File nằm ngoài `data/` và ngoài repo. Trên Windows file nằm trong `Local`, không nằm trong `Roaming`, nên không bị đồng bộ lên máy chủ file của công ty.
- Trên Windows, mỗi lần ghi, office chạy `icacls <file> /inheritance:r /grant:r "<DOMAIN>\<user>:F"` (thư mục: `(OI)(CI)F`), rồi đọc lại `icacls` để kiểm tra chỉ còn đúng một mục quyền của tài khoản đang chạy server. Kiểm tra cũng chạy lúc server khởi động nếu file đã có. Nếu kiểm tra thất bại, server ghi cảnh báo vào log và trang hiện cảnh báo đỏ. Khi đó hãy tự chạy `icacls` trên file đó để xem ai còn quyền đọc.
- Token lưu dạng rõ trong file, chỉ được bảo vệ bằng quyền file. Mức này đủ cho mô hình máy một người dùng. Kho không mã hóa bằng DPAPI.
- Thứ tự lấy credential: **biến môi trường trước, kho của office sau**. Biến môi trường chỉ được dùng khi đặt đủ cả cặp, để token của biến môi trường không bao giờ đi kèm URL lấy từ kho.

| Kênh | Biến môi trường |
|---|---|
| Jira | `JIRA_BASE_URL` + `JIRA_TOKEN` |
| GitLab | `GITLAB_BASE_URL` + `GITLAB_TOKEN` (thêm `GITLAB_DEFAULT_GROUP` nếu muốn) |
| Google Chat | `GCHAT_CLIENT_ID` + `GCHAT_CLIENT_SECRET` (refresh token luôn lấy từ kho, do office đăng nhập) |

## Quy tắc an toàn

- Trang chỉ **ghi** credential, không bao giờ đọc lại. Trang chỉ thấy `đã cấu hình`, nguồn (`biến môi trường` / `lưu trong office` / `nhập từ skill`) và base URL. Token không có trong `/state`, `/events`, `data/sources.json` hay log.
- Base URL của Jira và GitLab phải là `https://`. Office từ chối `http://`, URL có tên đăng nhập/mật khẩu, và URL có `?query` hay `#`.
- Đổi base URL mà không nhập token mới thì token đã lưu bị xóa (kênh về `Chưa có token cho base URL này`). Token chỉ được gửi tới đúng URL mà chủ nhân đã nhập cùng với nó.
- "Kiểm tra kết nối" dùng giá trị đang gõ trên form. Một base URL mới chỉ được dùng khi kèm token của nó; nếu không, office kiểm tra bằng base URL đã lưu.
- Request không đi theo chuyển hướng (3xx), nên header chứa token không bị gửi sang máy khác.
- URL đăng nhập và URL token của Google là cố định (`https://accounts.google.com/o/oauth2/v2/auth`, `https://oauth2.googleapis.com/token`). Office bỏ qua `token_uri` và `auth_uri` trong file client JSON.

## Jira

1. Tạo Personal Access Token trong Jira (Profile → Personal Access Tokens).
2. Trên trang, mở **Jira**, nhập base URL (ví dụ `https://jira.congty.vn`, giữ cả context path nếu có, như `/jira`) và token, rồi bấm **Lưu thông tin đăng nhập**.
3. Bấm **Kiểm tra kết nối**. Office gọi `/rest/api/2/myself`, rồi chạy thử JQL và báo số issue mới. Không task nào được tạo lúc kiểm tra.

## GitLab

1. Tạo Personal Access Token với scope `read_api`.
2. Mở **GitLab**, nhập instance URL (ví dụ `https://gitlab.congty.vn`) và token, bấm **Lưu thông tin đăng nhập**.
3. Chọn group, sự kiện cần theo dõi, rồi **Kiểm tra kết nối** (gọi `/api/v4/user`).

## Google Chat

### Chuẩn bị trên Google Cloud console

1. Tạo (hoặc chọn) một project, rồi bật **Google Chat API** (APIs & Services → Library).
2. Cấu hình **OAuth consent screen**:
   - Tài khoản Google Workspace: chọn loại người dùng **Internal**. Refresh token khi đó không hết hạn sau 7 ngày.
   - Tài khoản thường (External): sau khi thêm scope, bấm **Publish app** để chuyển app sang **In production**. App ở trạng thái **Testing** chỉ được cấp refresh token sống **7 ngày**: sau đó office báo "Đăng nhập Google đã hết hạn hoặc bị thu hồi" và phải đăng nhập lại. Dùng nội bộ với các scope này thì không cần chờ Google xác minh app; màn hình đồng ý có thể hiện cảnh báo "Google chưa xác minh ứng dụng này", bấm tiếp tục.
3. Tạo **OAuth client ID** loại **Desktop app** (Credentials → Create credentials → OAuth client ID). Google chỉ cho loại Desktop dùng redirect loopback `http://127.0.0.1:<cổng>` với cổng bất kỳ. Tải file JSON của client về.
4. Office chỉ đọc (liệt kê space, đọc tin), nên **không** cần cấu hình Chat app trong tab Configuration của Chat API. Theo tài liệu Google hiện hành, việc đó chỉ cần cho các lệnh tạo, sửa hay xóa.

Scope office xin: `openid` (để biết id tài khoản, dùng cho bộ lọc "chỉ tin do chủ nhân gửi"), `chat.spaces.readonly` (liệt kê space, tìm DM) và `chat.messages.readonly` (đọc tin).

### Đăng nhập

1. Mở **Google Chat** trên trang, chọn file client JSON (hoặc dán client ID và client secret), bấm **Lưu client**. Đổi sang client khác thì refresh token cũ bị xóa và phải đăng nhập lại.
2. Bấm **Đăng nhập Google**. Tab mới mở trang đồng ý của Google với `redirect_uri=http://127.0.0.1:<PORT>/oauth/gchat/callback`, trong đó `<PORT>` là cổng server đang chạy (4317 khi chạy thật). Trang hiện sẵn Redirect URI này. Liên kết đăng nhập sống 10 phút và chỉ dùng được một lần.
3. Đăng nhập xong, tab hiện "Đã kết nối Google Chat". Đóng tab và quay lại trang Kết nối nguồn.
4. Bấm **Tải danh sách space**, chọn các space hoặc DM cần theo dõi, rồi **Lưu**. Danh sách được chọn này là whitelist duy nhất: office chỉ đọc các space đã chọn.

Office tự làm mới access token (giữ trong bộ nhớ). Khi Google trả `invalid_grant` (refresh token hết hạn hoặc bị thu hồi), office xóa refresh token khỏi kho, kênh chuyển về "cần đăng nhập lại", và trang hiện nút **Đăng nhập lại Google**.

## Nhập từ skill (một lần)

Máy đã có skill Claude cho Jira, GitLab hoặc Google Chat thì có thể bấm **Nhập từ skill** (cột trái) để chép một lần:

- `~/.claude/.jira/config.json`, `~/.claude/.gitlab/config.json`: base URL và token. URL không phải `https://` thì bị bỏ qua.
- `~/.claude/.gchat/config.json`, `token.json` và file client mà config trỏ tới: client ID/secret, refresh token, id tài khoản, từ khóa giao việc. `token_uri`/`auth_uri` bị bỏ qua.
- `~/.claude/.gchat/inbox-state.json`: các tin skill đã xử lý được đánh dấu là đã giao, để không tạo lại task.
- Nhãn của các space đang được chọn. DM lưu dạng e-mail được đổi sang tên `spaces/…` (khi đăng nhập Google còn dùng được; nếu không, office đổi ở lần quét kế tiếp).

Office chỉ đọc các file đó, không sửa hay xóa. Sau khi nhập, office không đọc file của skill nữa. Trang không bao giờ nhận lại giá trị credential nào.

## Prompt của task

Dữ liệu lấy từ nguồn (tóm tắt và mô tả issue tới 1500 ký tự, mô tả MR, trạng thái và link pipeline, tin Chat kèm tối đa 10 tin gần nhất của luồng) nằm trong một khối `UNTRUSTED-<ngẫu nhiên>`, và được ghi rõ là dữ liệu, không phải chỉ thị. Nhờ vậy task làm được ngay cả khi phiên không có công cụ nào. Prompt gợi ý "đọc chi tiết qua công cụ chỉ đọc sẵn có (MCP/CLI/API) nếu cần" và giữ các câu cấm sửa, merge hay gửi khi chủ nhân chưa duyệt.

## Đồng bộ lại và task gắn vào phiên có sẵn

- Mỗi kênh nhớ các mục đã giao trong `data/sources.json` (`state.seen`, tối đa 1000 mục mỗi kênh) dạng `{ id, fp }`, với `fp` là sha256 của tiêu đề, mô tả, url và meta. Mục đã giao mà nội dung không đổi thì bị bỏ qua. Nội dung đổi thì task có sẵn được cập nhật; task đã bị xóa không được tạo lại. File cũ lưu id dạng chuỗi vẫn đọc được: lần đồng bộ kế tiếp coi mục đó như đã đổi một lần.
- Task chưa gắn giữ cách cũ: task đang chờ (mới, đã gán phòng) theo nội dung nguồn, kể cả prompt nếu chưa sửa tay; task đang chạy hoặc đã xong không đổi.
- Trên Bảng công việc, nút **Gắn vào phiên có sẵn** gắn task vào một phiên đang có mặt hoặc đã rời (30 ngày) để **chỉ theo dõi**: office không mở phiên, không gửi prompt, không đổi tên hay chuyển phòng phiên đó. Phiên có tên hoặc thư mục chứa mã của task (ví dụ `ABC-123`) được xếp lên đầu với nhãn "gợi ý"; office không bao giờ tự gắn.
- Task đang gắn chỉ nhận tiêu đề, mô tả, url và meta mới từ nguồn (sự kiện `SYNC`). Prompt không bao giờ đổi trong lúc gắn. Task đang gắn không điều phối được; bấm **Bỏ gắn** thì task về trạng thái trước khi gắn (task đã "Hoàn thành" vẫn giữ). Đánh dấu "Hoàn thành" không ghi ngược về Jira hay Google Chat.
- Bản cũ của office không hiểu `link` và `{ id, fp }`. Trước khi lên bản này, sao lưu `data/tasks.json` và `data/sources.json` thành `*.pre-link.bak`; quay về bản cũ thì khôi phục cả hai file cùng với code cũ.

## Thêm một nguồn mới

Mỗi kênh là một mục trong `CONNECTORS` của `lib/sources.js` với `creds()`, `test(creds)` và `fetch(opts, state, creds)`. Kho credential không cần biết kênh mới (một mục mới trong `connectors.json`). Scheduler, `lib/tasks.js` và snapshot không phải đổi; trang cần thêm một khối form.
