# Gom nhiều máy vào một office

Phiên Claude Code ở máy khác hiện trên cùng bản đồ với phiên của máy office, kèm nhãn máy. Từ office, chủ nhân **xem**, **chat** (qua hộp thư hook) và **dừng mềm** được các phiên đó. Office không bao giờ kill, mở terminal hay `--resume` phiên ở máy khác, và không đọc file, PID hay socket nhận tin nào đến từ máy khác.

Không có dữ liệu nào đi dạng rõ qua mạng: máy kia chỉ nói chuyện với office qua **SSH tunnel** hoặc **Tailscale**. Office không mở cổng ra LAN.

## Cách hoạt động

- Mỗi máy có một **khóa riêng** (32 byte ngẫu nhiên), lưu ở `data/machines.json` trên máy office và ở `~/.claude/.office-machine-key` trên máy kia. Cả hai file chỉ user đọc được (Windows: ACL chỉ còn user hiện tại; Linux/macOS: quyền `600`).
- Hook ở máy kia ký mỗi request bằng khóa đó (cùng giao thức HMAC với hook cục bộ, xem [`lib/hook-auth.js`](../lib/hook-auth.js)) và gửi header `X-Office-Machine: <mã máy>`. Office kiểm tra chữ ký bằng khóa của đúng máy đó và ký câu trả lời bằng cùng khóa. Khóa không bao giờ đi qua mạng.
- Mã máy của một phiên lấy từ khóa đã xác thực, không lấy từ payload. Khóa phiên là `claude@<mã máy>:<session_id>` ([`lib/session-key.js`](../lib/session-key.js)), nên cùng `session_id` ở hai máy là hai agent riêng.
- Với sự kiện từ máy khác, office bỏ `transcript_path`, các header PID, launch marker và socket nhận tin; `cwd` chỉ giữ làm chữ hiển thị (tối đa 260 ký tự). Kill, Mở lại và Mở phiên mới với phiên đó trả lỗi "Phiên ở máy <tên>: chỉ hỗ trợ xem, chat, dừng mềm".
- Tin chat tới phiên ở máy khác nằm trong hộp thư hook và được giao trong câu trả lời đã ký cho đúng máy đó, ở `PostToolUse` kế tiếp hoặc khi phiên sắp dừng.
- Thứ tự sự kiện của máy khác theo thời điểm office nhận được (đồng hồ hai máy có thể lệch). Chữ ký chỉ hợp lệ trong ±30 giây quanh giờ của office, nên đồng hồ máy kia cần đồng bộ (NTP).

## Thêm một máy

1. Trên máy office, mở **Thiết lập → Máy khác** (`/machines.html`), nhập tên máy và bấm **Thêm máy**.
2. Trình duyệt tải về file `office-machine-key`. Đây là lần duy nhất office đưa khóa này ra; trang không hiện khóa và không có lệnh nào chứa khóa (để khóa không lọt vào lịch sử shell).
3. Chép file đó sang máy kia (USB, `scp`…), đặt thành `~/.claude/.office-machine-key` rồi giới hạn quyền:
   - Linux/macOS: `chmod 600 ~/.claude/.office-machine-key`
   - Windows: `icacls "%USERPROFILE%\.claude\.office-machine-key" /inheritance:r /grant:r "%USERNAME%:F"`
4. Ở máy kia, clone repo AgentOffice và cài hook Claude Code như trên máy office ([hooks-setup.md](hooks-setup.md)). Không cần chạy server ở máy kia. Khi có file khóa máy, hook luôn ký bằng khóa này thay cho hook token.
5. Chọn một đường truyền dưới đây.

## (a) SSH tunnel

Chạy trên **máy kia** (chiều `-L`: cổng cục bộ của máy kia dẫn tới office):

```
ssh -N -L 4317:127.0.0.1:4317 <office-host>
```

- Hook ở máy kia giữ đích mặc định `http://127.0.0.1:4317/event`; không cần đặt `CLAUDE_OFFICE_URL`.
- Cổng cục bộ ở máy kia **phải là 4317**: header `Host` mà office nhận là `127.0.0.1:4317`, và office chỉ nhận `Host` cục bộ đúng cổng của nó (chống DNS rebinding). Nếu 4317 ở máy kia đã bị dùng (ví dụ máy kia cũng chạy office), dùng phương án (b).
- Máy office cần chạy SSH server (Windows: OpenSSH Server).

## (b) Tailscale

- Trên máy office: đặt `CLAUDE_OFFICE_TAILNET_ADDR=100.x.y.z` (địa chỉ Tailscale của chính máy office) rồi khởi động lại server. Server mở thêm một listener ở đúng địa chỉ đó. Listener này **chỉ** nhận `POST /event` và `POST /event/ack` có chữ ký của một máy đã thêm; mọi path khác (`/`, `/events`, `/state`, `/debug`, các action của trang…) trả 404, và hook token của máy office không được nhận ở đó. Server chính trên `127.0.0.1` không đổi.
- Trên máy kia: đặt `CLAUDE_OFFICE_URL=http://100.x.y.z:4317/event`.
- Hook chỉ gửi tới địa chỉ `100.64.0.0/10` khi máy kia đang có một giao diện mạng trong dải đó (Tailscale đang chạy) và có file khóa máy. Nếu không, hook bỏ sự kiện thay vì gửi dạng rõ ra mạng của nhà mạng (dải CGNAT trùng dải Tailscale). Hook không nhận tên miền hay IP LAN thường.
- Địa chỉ trong `CLAUDE_OFFICE_TAILNET_ADDR` không thuộc dải Tailscale (hay một địa chỉ `127.x` khác `127.0.0.1`, chỉ dùng để thử trên một máy) thì server dừng với thông báo rõ ràng. Không mở được cổng ở địa chỉ đó thì server cũng dừng.

## Thu hồi

Bấm **Thu hồi** trên `/machines.html`. Từ lúc đó mọi request của máy đó bị từ chối (hook ở máy kia báo "office từ chối máy này" trên stderr). Mã máy đã thu hồi không bao giờ được cấp lại; muốn nối lại thì thêm máy mới.

## Giới hạn

- Office không đọc transcript của máy khác, nên tab chat chỉ hiện các tin gửi từ office, không hiện hội thoại; tên phiên lấy từ tên thư mục.
- Không biết PID ở máy khác, nên phiên rời bản đồ khi có `SessionEnd` hoặc sau `CLAUDE_OFFICE_STALE_MS` không có sự kiện.
- Không có thông báo nào gửi ngược tới máy kia ngoài câu trả lời của chính các hook.

## Rollback

Không đặt `CLAUDE_OFFICE_TAILNET_ADDR` và không thêm máy nào thì office chạy giống hệt trước đây.
