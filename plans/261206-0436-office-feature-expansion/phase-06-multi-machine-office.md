---
phase: 6
title: "Gom nhiều máy vào một office"
status: todo
priority: P2
effort: "2-2.5d"
dependencies: [1, 2]
---

# Phase 6: Gom nhiều máy vào một office

> **[Red Team, 2026-12-06]** Phase này đã được viết lại sau red team. Các thay đổi chính: lưu khóa gốc thay vì hash, sửa chiều của SSH tunnel, cô lập phiên máy khác khỏi file, PID và lệnh mở lại phiên của máy office, listener tailnet chỉ phục vụ `/event`, và chặn XSS từ chuỗi đến từ máy khác.

## Goal

Các phiên Claude ở máy khác hiện trên cùng một office, mỗi phiên có nhãn máy. Từ office, chủ nhân xem được, chat được (qua hộp thư hook) và dừng mềm được các phiên đó. Không có dữ liệu nào đi dạng rõ qua mạng. Một máy khác không bao giờ đụng được tới phiên, file hay tiến trình của máy office.

## Context và quyết định của chủ nhân

- **Đường truyền là tunnel:** SSH tunnel hoặc Tailscale. Office không mở cổng ra LAN.
- **Thao tác với phiên ở máy khác:** chỉ xem, chat và dừng mềm. Không kill, không mở terminal, không `--resume`.
- **Khóa máy:** lưu khóa gốc trong `data/machines.json`, chỉ user đọc được, giống cách hook token hiện được lưu (chủ nhân chọn ngày 2026-12-06). Lý do: chữ ký HMAC hai chiều cần khóa gốc ở cả hai phía.
- **Code hiện tại chặn cả hai phía:**
  - hook chỉ gửi tới loopback (`hooks/send-event.cjs:21, 33`);
  - server chỉ nhận `Host` cục bộ (`LOCAL_HOSTS` ở `server.js:1644`, được kiểm tra ở `server.js:1786`);
  - mọi máy dùng chung một hook token.
- **Phụ thuộc:**
  - phase 2 của plan này, cho `sessionKey` và các trường `provider`/`machine`;
  - plan độ tin cậy, phase 4, cho xác thực HMAC hai chiều và hộp thư chat.

## Files

- Create: `lib/machines.js`: danh sách máy, khóa từng máy, kiểm tra HMAC theo máy
- Modify: `hooks/send-event.cjs`:
  - cho phép đích tailnet khi có giao diện Tailscale (bước 2);
  - gửi `X-Office-Machine`;
  - đọc khóa từ `~/.claude/.office-machine-key`;
  - không gửi PID hay biến của socket nhận tin khi đích không phải loopback của chính máy này
- Modify: `server.js`:
  - listener tailnet riêng, chỉ phục vụ `POST /event` (`LOCAL_HOSTS` **không đổi**);
  - xác thực theo máy;
  - `sanitizeEvent` loại các trường nguy hiểm khi sự kiện đến từ máy khác;
  - chặn trong chính `resumeSession` và `killSession`;
  - `server.on('error')` khi không mở được cổng
- Modify: `public/app.js`: nhãn máy, bộ lọc theo máy; ẩn Kill và Mở lại; mọi chuỗi đến từ máy khác chỉ gán qua `textContent`
- Create: `public/machines.html`, `public/machines.js`; thêm `machines.html` vào `TOKEN_PAGES` (`server.js:1511`)
- Create: `docs/multi-machine.md`
- Create: `test/machines.test.js`

## Steps

1. **Khóa theo máy.**
   - `data/machines.json` gồm `{id, name, key, createdAt, lastSeen, revoked}`. `id` khớp `^[a-z0-9-]{1,32}$` và không được là `local`.
   - Ghi file theo kiểu atomic; ACL chỉ cho user hiện tại (trên Windows dùng `icacls /inheritance:r /grant:r <user>:F` khi tạo file).
   - Khóa 32 byte ngẫu nhiên. Trang chỉ hiện khóa **một lần**, dưới dạng **file tải về** (`office-machine-key`) để chép sang máy kia, không in ra trong lệnh, để khóa không lọt vào lịch sử shell.
   - Thu hồi có hiệu lực ngay.
2. **Đích cho phép trong hook.**
   - SSH tunnel: đích là loopback như bình thường.
   - Tailscale: đích là IP `100.64.0.0/10` **chỉ khi** `os.networkInterfaces()` của máy đó có một địa chỉ trong dải này. Đó là dấu hiệu giao diện Tailscale đang chạy. Nếu không có, hook bỏ sự kiện thay vì gửi dạng rõ ra mạng ISP (dải CGNAT trùng với dải này).
   - Không nhận tên miền hay IP LAN thường.
3. **Listener tailnet chỉ nhận sự kiện.**
   - Nếu đặt `CLAUDE_OFFICE_TAILNET_ADDR` thì mở thêm một `http.createServer` riêng, bind đúng địa chỉ đó. Server này chỉ trả lời `POST /event`; mọi path khác trả 404, kể cả `/`, `/events`, `/state`, `/debug` và các page action.
   - Server chính trên `127.0.0.1` và `LOCAL_HOSTS` giữ nguyên.
   - Cả hai server đều có `on('error')`. Nếu không mở được cổng thì ghi log rõ ràng và `process.exit(1)`, không chạy tiếp mà không nghe cổng nào. **[Red Team]** Handler cho server chính do phase 8 thêm; phase này dùng lại cùng hàm cho listener tailnet. Nếu phase 6 làm trước phase 8 thì phase 6 tự thêm handler đó và phase 8 dùng lại.
4. **Cô lập phiên ở máy khác.**
   - `machine` lấy từ khóa đã được xác thực, không bao giờ lấy từ payload. Mọi khóa của agent, subagent, phiên, hộp thư, `recentSessions` và `lastResumeAt` đều đi qua `sessionKey` (phase 2).
   - Với sự kiện từ máy khác, `sanitizeEvent`:
     - bỏ `transcript_path`, nên không bao giờ đọc file theo đường dẫn từ máy khác;
     - bỏ các header PID (không chạy `trackClaudePid` hay `findClaudePid`);
     - bỏ socket path và token của socket nhận tin;
     - giữ `cwd` chỉ để hiển thị, tối đa 260 ký tự.
   - `resumeSession`, `killSession` và việc mở socket nhận tin đều kiểm tra `provider === 'claude' && machine === 'local'` **ngay bên trong hàm**, không dựa vào tên action. Như vậy cả `/session/message`, `/session/new {resume}` và kết quả tìm kiếm đều được chặn.
   - Chat tới phiên ở máy khác chỉ đi qua hộp thư hook, và tin được giao trong câu trả lời đã ký cho đúng máy đó.
5. **Thao tác:** Kill, Mở lại và Mở phiên mới trả lỗi "Phiên ở máy <tên>: chỉ hỗ trợ xem, chat, dừng mềm".
6. **Trang `machines.html`:** danh sách máy (lần cuối thấy, số phiên), nút "Thêm máy" (sinh khóa, tải file khóa, hiện hướng dẫn cài hook), nút "Thu hồi". Tên máy hiển thị bằng `textContent`.
7. **Tài liệu `docs/multi-machine.md`:**
   - (a) **SSH:** chạy trên **máy kia** lệnh `ssh -N -L 4317:127.0.0.1:4317 <office-host>`. Hook ở máy kia vẫn trỏ tới `http://127.0.0.1:4317/event`. Cổng cục bộ phải là 4317 để header `Host` khớp `LOCAL_HOSTS`. Nếu 4317 đã bị dùng ở máy kia thì dùng phương án (b).
   - (b) **Tailscale:** office đặt `CLAUDE_OFFICE_TAILNET_ADDR=100.x.y.z`, máy kia đặt `CLAUDE_OFFICE_URL=http://100.x.y.z:4317/event`.
   - Cách đặt file khóa: `~/.claude/.office-machine-key`, chỉ user đọc được.

## Verification

- `node --test test/machines.test.js`. Phải phủ:
  - khóa sai, khóa đã thu hồi, hoặc ký bằng khóa máy A mà xưng máy B: bị từ chối;
  - cùng `session_id` trên hai máy cho ra hai agent riêng; `SessionEnd` của máy B không xóa được agent cục bộ;
  - sự kiện từ máy khác có `transcript_path` trỏ vào `~/.claude/projects` cục bộ: không đọc file nào (dùng spy trên `fs.openSync`);
  - sự kiện từ máy khác có header PID: không chạy `powershell`;
  - `resumeSession` và `killSession` từ chối phiên ở máy khác, dù gọi qua `/session/message`, `/session/new` hay kết quả tìm kiếm;
  - listener tailnet trả 404 cho `/`, `/index.html`, `/events`, `/state`, `/debug` và `/session/new`;
  - hook từ chối `http://192.168.1.10:4317`, và từ chối `100.x` khi không có giao diện Tailscale (giả lập `os.networkInterfaces`);
  - `cwd` hoặc tên máy dạng `<svg onload=…>` hiển thị dạng chữ thường.
- Thử thật: máy thứ hai chạy `ssh -N -L 4317:127.0.0.1:4317 <office-host>`. Phiên ở máy đó hiện nhãn máy; chat được giao ở PostToolUse kế tiếp; dừng mềm có tác dụng; nút Kill và Mở lại bị ẩn và bị chặn ở server.
- Khởi động office khi cổng 4317 đang bị chiếm: server thoát với thông báo rõ ràng.

## Risk / Rollback

- Rủi ro: lộ file `machines.json` hoặc file khóa. Mức này tương đương hook token hiện nay. Thu hồi trên trang có hiệu lực ngay.
- Rủi ro: hai máy có đồng hồ lệch nhau. Server dùng thời điểm nó nhận sự kiện.
- Rollback: không đặt `CLAUDE_OFFICE_TAILNET_ADDR` và không thêm máy nào thì hành vi giống hệt hiện nay.
