---
phase: 5
title: "Kết nối nguồn độc lập với skill"
status: in-progress
priority: P1
effort: "2.5d"
dependencies: []
---

# Phase 5: Kết nối nguồn độc lập với skill

## Goal

Jira, GitLab và Google Chat chạy được trên một máy không cài skill Claude nào. Credential, OAuth, whitelist và trạng thái do office tự quản lý. Prompt sinh ra tự đủ ngữ cảnh, không bắt phiên Claude phải dùng skill. **[Red Team]** Credential đã lưu không thể bị gửi tới một máy khác chỉ bằng cách đổi `baseUrl` hay `token_uri`, và trang callback OAuth không phản chiếu nội dung nào từ URL.

## Context

Các phụ thuộc S1–S7 được liệt kê ở mục 4 của [báo cáo review](../reports/review-261206-1109-office-reliability-sources.md). Phần gọi API đã độc lập (REST trực tiếp). Phần cần tách là nơi lấy credential, OAuth của Google Chat, whitelist và state, nội dung prompt, và các thông báo lỗi.

**[Red Team]** Hiện trạng cần biết:

- `/sources/test` **đã có** và nhận override chưa lưu (`lib/sources.js:1081`). Bước 4 mở rộng action này, không tạo action thứ hai.
- Refresh token Google dùng `section.token_uri` lấy từ file (`lib/sources.js:595`), nên file client JSON quyết định nơi nhận client secret và refresh token.
- `baseUrl` hiện không có quy tắc scheme nào; `http://` cũng qua.
- Cơ chế phân quyền file duy nhất hiện nay là `mode: 0o600` (`server.js:910`, `:1099`). Trên Windows, Node bỏ qua mọi bit của `mode` trừ read-only, nên nó không giới hạn ai đọc được file.
- `processed` của skill (`lib/sources.js:677`) đang được dùng để bỏ qua tin Chat đã xử lý.

## Files

- Create: `lib/connector-store.js`: đọc và ghi kho credential của office; nhập một lần từ file của skill
- Create: `lib/gchat-oauth.js`: luồng OAuth loopback (PKCE + state) và refresh token
- Modify: `lib/sources.js`: thay `jiraCreds/gitlabCreds/gchatCreds` bằng kho mới; whitelist và state chuyển về `data/sources.json`; viết lại prompt; **[Red Team]** mở rộng action `/sources/test` có sẵn
- Modify: `public/sources.html`, `public/sources.js`, `public/sources.css`: form nhập credential (chỉ ghi, không đọc lại), nút "Kiểm tra kết nối", nút "Đăng nhập Google", nút "Nhập từ skill"
- Modify: `server.js`: route callback OAuth `GET /oauth/gchat/callback` (cùng host check)
- Create: `test/connector-store.test.js`, `test/gchat-oauth.test.js`
- Create: `docs/sources-setup.md` (cách cấu hình từng nguồn)

## Steps

1. **Kho credential** (`lib/connector-store.js`):
   - **[Red Team]** File `%LOCALAPPDATA%\claude-office\connectors.json` (không dùng `%APPDATA%`, vì Roaming có thể bị đồng bộ lên máy chủ file trên máy công ty). Trên máy khác Windows là `~/.config/claude-office/` với quyền `0600`. Nằm ngoài `data/` và ngoài repo.
   - **[Red Team]** Trên Windows, sau khi tạo thư mục và file, chạy `icacls <path> /inheritance:r /grant:r "<user hiện tại>:F"` qua `execFile` (không qua shell), rồi đọc lại `icacls <path>` để kiểm tra chỉ còn đúng một ACE của user hiện tại. Nếu kiểm tra thất bại thì ghi log cảnh báo và hiện cảnh báo trên trang nguồn. Tên user lấy từ `os.userInfo().username` kèm domain từ `USERDOMAIN`. Không ghi câu "chỉ user hiện tại đọc được" vào tài liệu nếu bước kiểm tra này chưa qua.
   - Thứ tự lấy credential: biến môi trường (`JIRA_*`, `GITLAB_*`, `GCHAT_CLIENT_ID/SECRET`) → kho của office. **Không** đọc file của skill nữa, trừ khi chủ nhân bấm "Nhập từ skill".
   - Trả về cùng dạng `{configured, baseUrl, token, …, from}` như hiện tại, để phần fetch không phải đổi. `from` đổi thành `env` / `office` / `imported`.
   - Ghi file theo kiểu atomic (tmp rồi rename), và mọi giá trị vào `rememberSecret` như cũ.
   - **[Red Team]** Mọi lần ghi đi qua một hàng đợi ghi duy nhất trong tiến trình (đọc–sửa–ghi nằm trọn trong một lượt của hàng đợi), để callback OAuth (có `await` đổi token) và `/sources/credentials` không ghi đè lên nhau.
2. **Nhập từ skill (một lần, có xác nhận):** action `/sources/import-skill` đọc `~/.claude/.jira|.gitlab|.gchat` (chỉ đọc), chép vào kho của office, rồi trả về danh sách kênh đã nhập. Không trả giá trị credential nào. Sau đó office không đọc file của skill nữa.
   - **[Red Team]** Khi nhập Google Chat, chép thêm các id `processed` của skill vào `state.seen.gchat`, và chuyển khóa cursor từ dạng e-mail (DM) sang tên `spaces/…` đã phân giải, để không tạo lại task skill đã xử lý.
   - **[Red Team]** `token_uri` và `auth_uri` trong file client được bỏ qua (xem bước 5).
3. **Nhập credential trên trang:** action `/sources/credentials` nhận `{channel, baseUrl, token}`, cần page token và Origin hợp lệ. Trang không bao giờ đọc lại token, chỉ thấy `configured` và `baseUrl`. Có nút xóa.
   - **[Red Team]** `baseUrl` của Jira và GitLab phải là `https:`; từ chối `http:` và scheme khác.
   - **[Red Team]** Nếu `baseUrl` đổi mà request không kèm `token` mới thì token đã lưu bị xóa (`configured:false`). Credential không bao giờ được gửi tới một `baseUrl` mà chủ nhân chưa nhập lại token cho nó.
   - **[Red Team]** Mọi lần ghi credential Google xóa `gchatCache` (access token đang cache), để đổi tài khoản hay client thì có hiệu lực ngay.
4. **Kiểm tra kết nối:** **[Red Team]** mở rộng action `/sources/test` có sẵn (`lib/sources.js:1081`), không thêm action mới. Gọi một endpoint nhẹ: Jira `/rest/api/2/myself`, GitLab `/api/v4/user`, Google Chat `spaces?pageSize=1`. Trả `ok` hoặc thông báo lỗi đã qua `httpMessage`, không kèm credential. **[Red Team]** Override `baseUrl` chưa lưu chỉ được dùng khi request kèm luôn token của nó; nếu không thì dùng `baseUrl` đã lưu, cùng quy tắc `https:` như bước 3.
5. **OAuth Google Chat riêng** (`lib/gchat-oauth.js`):
   - Chủ nhân nhập client id/secret (loại "Desktop app"), hoặc chọn file client JSON để nhập.
   - **[Red Team]** URL token cố định là `https://oauth2.googleapis.com/token` và URL consent cố định là `https://accounts.google.com/o/oauth2/v2/auth`. `token_uri`/`auth_uri` trong file client hay trong file của skill không được dùng.
   - Nút "Đăng nhập Google" mở URL consent với **[Red Team]** `redirect_uri=http://127.0.0.1:<PORT>/oauth/gchat/callback`, trong đó `<PORT>` là cổng server đang chạy thật (4317 trên máy thật, 4394 khi thử), `code_challenge` (S256) và `state` ngẫu nhiên, sống 10 phút.
   - **[Red Team]** `state` chỉ dùng một lần: bị xóa ngay lần đầu callback dùng tới, dù thành công hay thất bại. `state` gắn với đúng PKCE verifier của lần đăng nhập đó.
   - Scope chỉ đọc: `chat.spaces.readonly`, `chat.messages.readonly`, cộng thêm scope cần cho `findDirectMessage` nếu có (xác nhận trên tài liệu Google Chat API).
   - Callback kiểm tra `state`, đổi `code` lấy token, lưu `refresh_token` vào kho, rồi hiện trang "đã kết nối, đóng tab này".
   - **[Red Team]** Trang callback (cả nhánh thành công lẫn nhánh lỗi) là HTML cố định, không bao giờ chèn giá trị nào từ query (`error`, `error_description`, `state`, `code`). Lỗi chỉ hiện bằng một thông báo cố định chọn theo mã nội bộ, và chi tiết lỗi (nếu cần) được ghi vào log server dưới dạng văn bản. Response gửi kèm `Content-Security-Policy: default-src 'none'` và `Content-Type: text/html; charset=utf-8`.
   - Office tự refresh access token như hiện nay (`gchatAccessToken`), nhưng đọc refresh token từ kho của office.
   - **[Red Team]** Khi refresh trả `invalid_grant`, xóa refresh token khỏi kho, đặt nguồn về trạng thái "cần đăng nhập lại", và trang hiện nút "Đăng nhập lại Google".
   - Thông báo lỗi hướng về nút "Đăng nhập Google", không nhắc `gchat.py` (thay các câu ở `lib/sources.js:599` và `:670`).
6. **Whitelist và state:**
   - `channels.gchat.spaces` trên trang trở thành whitelist duy nhất, và chủ nhân chọn từ danh sách lấy được qua API `spaces.list`.
   - Bỏ việc đọc `readable` và `inbox-state.json` của skill. Tin đã xử lý đi vào `state.seen` (đã có sẵn).
   - Khi chạy lần đầu sau nâng cấp, nếu `state.seen.gchat` rỗng thì dùng cursor hiện có, để không tạo lại task cũ. **[Red Team]** Kết hợp với việc nhập `processed` và chuyển khóa cursor ở bước 2.
7. **Prompt tự đủ ngữ cảnh:**
   - Bỏ các câu "dùng skill jira/gitlab/google-chat" (`lib/sources.js:464, 512, 531, 657`). Thay bằng câu trung tính: "Đọc chi tiết qua công cụ chỉ đọc sẵn có (MCP/CLI/API) nếu cần".
   - Đưa thêm vào khối `UNTRUSTED` các dữ liệu office đã lấy được: mô tả issue (≤ 1500 ký tự), trạng thái và URL pipeline, 10 tin gần nhất của thread Chat. Như vậy task làm được ngay cả khi phiên không có công cụ nào.
   - Giữ nguyên các câu cấm ghi ("không sửa/merge/gửi khi chưa duyệt").
8. **Adapter nhỏ, không phải registry:** gom ba kênh vào một bảng `CONNECTORS = { jira: {creds, test, fetch}, gitlab: {...}, gchat: {...} }` trong `lib/sources.js`, thay cho các chuỗi `if (channel === …)` đang rải rác. Chỉ làm vì đã có ba trường hợp thật. Không thêm cơ chế nạp động.
9. **[Red Team] Tài liệu Google Cloud** trong `docs/sources-setup.md`:
   - Màn hình consent ở trạng thái "Testing" chỉ cấp refresh token sống 7 ngày. Phải chuyển app sang "In production" (dùng nội bộ, không cần Google xác minh), hoặc dùng loại người dùng "Internal" nếu là tài khoản Workspace.
   - Các bước bật Google Chat API và cấu hình Chat app trong Cloud console nếu API yêu cầu (xác nhận trên tài liệu Google hiện hành khi viết).
   - Redirect URI phải khớp cổng server đang chạy.
10. Cập nhật ghi nhớ threat model: credential do office quản lý; dòng "creds come from ~/.claude skill configs" được thay.

## Extension trace

- Contract giữ nguyên: mỗi connector có `creds() → {configured,…}`, `test()`, `fetch(opts, state) → {items:[{key,title,url,prompt}], cursors}`; dữ liệu ngoài luôn đi qua `framedPrompt`.
- Biến thể kế tiếp có khả năng cao là **GitHub Issues/PR** (hoặc Linear). Cần thêm: một entry trong `CONNECTORS`, field `github` trong kho, và một khối trên trang. Không phải đổi scheduler, `tasks.js` hay snapshot.
- Cách chứng minh: test của `connector-store` chạy với một kênh giả `dummy`, và một test kiểm tra rằng scheduler chỉ gọi `CONNECTORS[ch].fetch`. Không thêm connector thật nào ngoài ba kênh hiện có.

## Verification

- `node --test test/connector-store.test.js test/gchat-oauth.test.js`. Phải phủ:
  - thứ tự env → office; kho thiếu hoặc hỏng thì ra `configured:false`, không crash; `state` OAuth sai hoặc hết hạn bị từ chối; PKCE verifier khớp với challenge; credential không xuất hiện trong `snapshot()`, `data/sources.json` hay log (grep sau test);
  - **[Red Team]** đổi `baseUrl` không kèm token thì `configured:false`; `baseUrl` dạng `http://` bị từ chối; `/sources/test` với `baseUrl` lạ mà không kèm token không gửi credential đã lưu đi đâu (server giả ghi lại header);
  - **[Red Team]** file client JSON có `token_uri` lạ: refresh vẫn gọi `oauth2.googleapis.com`;
  - **[Red Team]** callback với `?error=<img src=x onerror=alert(1)>`: body không chứa chuỗi đó, có header CSP `default-src 'none'`; dùng lại cùng `state` lần hai bị từ chối;
  - **[Red Team]** refresh trả `invalid_grant` thì refresh token bị xóa và trạng thái là "cần đăng nhập lại";
  - **[Red Team]** hai lần ghi kho đồng thời (callback OAuth và `/sources/credentials`) đều được giữ;
  - **[Red Team]** `redirect_uri` dựng theo `PORT` thật.
- Instance thử ở 4394 với `HOME`/`LOCALAPPDATA` trỏ vào thư mục tạm **không có** `~/.claude/.jira|.gitlab|.gchat`: nhập credential qua trang, "Kiểm tra kết nối" trả lỗi mạng hoặc 401 có nghĩa (không phải "Chưa cấu hình (skill …)"). **[Red Team]** `icacls` của file kho chỉ có một ACE của user hiện tại.
- Máy thật: bấm "Nhập từ skill" một lần, rồi đổi tên tạm `~/.claude/.jira` để chắc office không còn đọc file đó; quét Jira, GitLab, Chat vẫn ra task, **[Red Team]** và không có task Chat nào bị tạo lại từ tin skill đã xử lý. Đăng nhập Google qua luồng của office thành công, refresh token sau 1 giờ vẫn chạy, **[Red Team]** và sau ≥ 8 ngày vẫn chạy (xác nhận app đã ở "In production").
- `grep -n "skill" lib/sources.js` chỉ còn ở phần "Nhập từ skill".

## Risk / Rollback

- Rủi ro: Google yêu cầu OAuth client loại Desktop cho redirect loopback. Client của skill có thể là loại khác. Tài liệu hướng dẫn tạo client mới; nút "Nhập từ skill" vẫn giữ refresh token cũ nếu client khớp.
- **[Red Team]** Rủi ro: token lưu dạng rõ trong `%LOCALAPPDATA%`, được bảo vệ bằng ACL qua `icacls`. Theo mô hình máy một người dùng (plan.md), mức này đủ; DPAPI không làm trong plan này.
- **[Red Team]** Rủi ro: chủ nhân không chuyển app Google sang "In production" thì Chat ngừng chạy sau 7 ngày. Lỗi `invalid_grant` hiện rõ trên trang kèm nút đăng nhập lại và trỏ tới tài liệu.
- Rollback: các file của skill không bị sửa hay xóa, nên quay về bản cũ của `lib/sources.js` là chạy lại được ngay.

## Kết quả khi làm (2026-12-06)

Đã làm đủ 10 bước, gồm mọi mục **[Red Team]**. Còn lại chỉ các bước cần tài khoản thật (xem cuối mục).

**Đã xây:**

- `lib/connector-store.js`: kho `%LOCALAPPDATA%\claude-office\connectors.json` (máy khác: `~/.config/claude-office/`, `0700`/`0600`). Ghi atomic, một hàng đợi ghi duy nhất (đọc–sửa–ghi trọn trong một lượt). Sau mỗi lần ghi, `icacls /inheritance:r /grant:r <DOMAIN\user>:F` qua `execFile`, rồi đọc lại `icacls` và kiểm tra chỉ còn đúng một ACE của user; thất bại thì ghi log và trang hiện cảnh báo đỏ. File hỏng thì `configured:false`, file được giữ lại dạng `.corrupt-<ts>`. `resolve()` lấy biến môi trường khi đủ cả cặp, nếu không thì lấy kho (`from`: `env`/`office`/`imported`). `readSkill()` chỉ đọc file skill, bỏ qua `token_uri`/`auth_uri`, từ chối URL không phải https.
- `lib/gchat-oauth.js`: URL consent và URL token cố định của Google; PKCE S256; `state` ngẫu nhiên sống 10 phút, gắn với verifier và client, bị xóa ngay lần đầu callback dùng tới; `redirect_uri` dựng theo `PORT` thật (server truyền `PORT` qua `moduleCtx`); scope `openid` + `chat.spaces.readonly` + `chat.messages.readonly` (đã xác nhận trên tài liệu Google: `findDirectMessage` nhận `chat.spaces.readonly`); `invalid_grant` ra lỗi `reauth`; trang callback là HTML cố định theo mã nội bộ, CSP `default-src 'none'`.
- `lib/sources.js`: bảng `CONNECTORS = { jira, gitlab, gchat }` với `creds/test/fetch`; scheduler và action kiểm tra chỉ đi qua bảng này. Action mới `/sources/credentials` (https bắt buộc, đổi base URL không kèm token thì xóa token, ghi credential Google thì xóa cache access token, đổi client thì xóa refresh token), `/sources/import-skill`, `/sources/gchat-login`, `/sources/gchat-spaces`. `/sources/test` mở rộng: gọi endpoint nhẹ (`/rest/api/2/myself`, `/api/v4/user`, `spaces?pageSize=1`) rồi xem trước như cũ; base URL lạ chỉ dùng khi kèm token. Callback `GET /oauth/gchat/callback` đi qua `handleRaw` nên chịu cùng kiểm tra Host như mọi route. `invalid_grant` xóa refresh token và đặt `needsReauth`. Whitelist Chat là `channels.gchat.spaces` (chọn từ `spaces.list`), kèm `spaceLabels`; bỏ đọc `readable` và `inbox-state.json`. Cursor DM khóa theo e-mail được đọc rồi chuyển sang `spaces/…`. Nhập từ skill chép `processed` vào `state.seen.gchat`. Prompt không còn nhắc skill, thêm mô tả issue, mô tả MR, trạng thái và link pipeline, 10 tin gần nhất của luồng Chat (chỉ cho tin chưa giao, tối đa 10 luồng mỗi lần quét).
- `public/sources.*`: form credential chỉ ghi (base URL + token dạng password; client ID/secret hoặc file client JSON), nút Xóa, "Đăng nhập Google"/"Đăng nhập lại Google", "Tải danh sách space", "Nhập từ skill" (có xác nhận), cảnh báo ACL. Chữ mới qua khóa `AgentOffice.Sources.*` trong cả ba file locale; các khóa cũ nhắc skill đã thay.
- `server.js`: chỉ thêm `PORT` vào `moduleCtx`.
- Tài liệu: `docs/sources-setup.md` (mới), README (biến môi trường, chỗ lưu credential), `docs/labels-i18n.md` (trang callback).

**Test:** `test/connector-store.test.js` (21 test) và `test/gchat-oauth.test.js` (7 test, gồm một server thật trên cổng test) phủ đủ danh sách ở mục Verification. `OFFICE_TEST_PORT=4400 npm test`: 105/105 pass.

**Kiểm chứng trên máy này** (server thử ở cổng 4400, `HOME`/`LOCALAPPDATA` tạm, không có `~/.claude/.jira|.gitlab|.gchat`): nhập credential qua API của trang; Jira tới `https://127.0.0.1:4401` báo "Không kết nối được (ECONNREFUSED)"; GitLab thật `https://gitlab.com` với token giả báo "Token bị từ chối (HTTP 401)"; `http://` bị từ chối; `icacls` của file kho chỉ còn `ARMPC\Hoang:(F)`, thư mục chỉ còn `ARMPC\Hoang:(OI)(CI)(F)`; log server không chứa token. Trang được dựng bằng Edge headless ở ba ngôn ngữ, không còn khóa thô, không hiện secret.

**Quyết định:**

- Callback OAuth đi qua `handleRaw` của module thay vì thêm nhánh riêng trong `route()`: vẫn sau kiểm tra Host, và `server.js` chỉ đổi một dòng (giảm xung đột với các phase khác sửa `server.js`).
- Biến môi trường chỉ được dùng khi đủ cả cặp (không trộn token của env với URL của kho). Base URL từ env cũng phải https.
- Owner của Google Chat lấy từ `sub` của `id_token` (scope `openid`), hoặc từ `owner_user_id` khi nhập từ skill.
- Ngữ cảnh luồng Chat lấy lúc quét, chỉ cho tin chưa giao và tối đa 10 luồng mỗi lần quét, để không vượt hạn mức đọc (câu hỏi mở của plan).
- Bước 10: không có file ghi nhớ nào chứa dòng "creds come from ~/.claude skill configs"; mô hình mới được ghi trong `docs/sources-setup.md` và README.

**Còn lại trên máy thật / tài khoản thật:**

- Jira: chưa có tài khoản ở đây; mới thử bằng fetch giả và URL không có server.
- Google Chat/Workspace: chưa có tài khoản; luồng OAuth và quét chỉ thử bằng fetch giả. Cần: đăng nhập Google qua office, refresh sau 1 giờ, và sau ≥ 8 ngày (app ở "In production").
- GitLab: máy này không có token thật; mới thử 401 với gitlab.com thật.
- Bấm "Nhập từ skill" trên máy có skill, đổi tên tạm `~/.claude/.jira` để chắc office không đọc nữa, và xác nhận không có task Chat nào bị tạo lại.
