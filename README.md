# AgentOffice

Văn phòng 2D chạy trên trình duyệt, cho thấy các agent đang làm gì theo thời gian thực. Agent có thể là Claude Code, các subagent của nó, hay các lời gọi Gemini CLI / agy. Mỗi phiên là một nhân vật ngồi trong phòng. Bong bóng trên đầu cho biết agent đang làm gì (Suy nghĩ, Thực thi, Chỉnh sửa…). Bạn có thể nhắn thẳng vào phiên đang chạy, giao việc và theo dõi chi phí.

Server là Node.js thuần, không có dependency nào. Claude Code gửi sự kiện tới server qua hook.

## Tính năng

- **Sơ đồ phòng** gồm Hội trường, Phòng nghỉ, Phòng thông tin và 6 phòng P1–P6. Mỗi phiên Claude điều phối một phòng, subagent ngồi vào bàn của phòng đó. Bạn chuyển agent sang phòng khác được.
- **Trạng thái trực tiếp:** đang dùng tool gì, chờ subagent, xong, gặp lỗi. Trang còn hiện ngữ cảnh đã dùng, token mỗi phút, chi phí trong ngày và khối 5 giờ (lấy từ `ccusage`).
- **Chat với phiên đang mở:** tin nhắn từ trang đi thẳng vào phiên Claude đang chạy, qua kênh nhận tin của phiên hoặc hộp thư giao qua hook. Phiên đã đóng được mở lại bằng `claude --resume`. Trang có thể dừng mềm một phiên, đóng một phiên, hoặc mở phiên mới trong Windows Terminal.
- **Gemini CLI và agy:**
  - Khi Claude gọi `gemini`/`agy` qua Bash hoặc PowerShell, lời gọi hiện thành một robot.
  - Phiên agy bạn tự mở trong terminal riêng cũng hiện lên, nhưng chỉ để theo dõi.
- **Bảng công việc** (`/tasks.html`): giao việc cho agent và theo dõi trạng thái từng việc.
- **Kết nối nguồn** (`/sources.html`): lấy việc từ Jira, Google Chat và GitLab.
- **Nhãn theo ngôn ngữ:** chọn Tiếng Việt, English hoặc Kiếm hiệp bằng nút trên thanh trên cùng. Xem [docs/labels-i18n.md](docs/labels-i18n.md).

## Yêu cầu

- Node.js 18 trở lên.
- Windows 10/11 để dùng đầy đủ: mở terminal, tìm PID, theo dõi agy. Phần bản đồ và hook chạy được ở nơi khác.
- Claude Code. Muốn chat qua kênh nhận tin trên Windows thì cần v2.1.234 trở lên.
- Không bắt buộc: `ccusage` cài global để tính chi phí. Thiếu nó thì office dùng `npx`, chậm hơn và trang sẽ hiện cảnh báo. Có thể cài thêm `gemini` hoặc `agy`.

## Cài đặt

```
git clone https://github.com/tienhoangt/agent-office.git
cd agent-office
npm start
```

Lần chạy đầu, server tạo các token trong `~/.claude/` (`.office-hook-token`, `.office-page-token`) rồi mở ở `http://127.0.0.1:4317`.

Sau đó cài hook cho Claude Code. Lệnh sau in ra khối `"hooks"`, rồi gộp khối đó vào `~/.claude/settings.json`:

```
node lib/hook-manifest.js
```

Chi tiết, kể cả việc cập nhật phiên bản, nằm ở [docs/hooks-setup.md](docs/hooks-setup.md). Hook và server phải cùng phiên bản: **sau mỗi lần cập nhật repo, khởi động lại server**.

## Lệnh

| Lệnh | Việc |
|---|---|
| `npm start` | Chạy server (cổng 4317, chỉ nghe ở 127.0.0.1) |
| `npm test` | Chạy toàn bộ test (`node --test`). Test server dùng cổng 4394 |
| `npm run demo` | Gửi sự kiện giả để xem bản đồ hoạt động |
| `node lib/hook-manifest.js` | In khối cấu hình hook cho Claude Code |

## Biến môi trường

| Biến | Ý nghĩa |
|---|---|
| `PORT` | Cổng server (mặc định 4317) |
| `CLAUDE_OFFICE_DATA_DIR` | Thư mục dữ liệu (mặc định `data/`) |
| `CLAUDE_OFFICE_PROJECTS_DIR` | Thư mục transcript của Claude Code (mặc định `~/.claude/projects`) |
| `CLAUDE_OFFICE_ROOTS` | Các thư mục gốc được phép mở phiên, phân cách bằng `;` |
| `CLAUDE_OFFICE_CLAUDE_EXE` | Đường dẫn tới `claude.exe` hoặc `claude.cmd` |
| `CLAUDE_OFFICE_INBOX=0` | Tắt hộp thư giao tin qua hook |
| `CLAUDE_OFFICE_SOCKET=0` | Tắt đường kênh nhận tin của phiên |
| `CLAUDE_OFFICE_AGY_HOME` | Thư mục dữ liệu của agy. Đặt `off` để tắt việc theo dõi agy |
| `CLAUDE_OFFICE_TZ` | Múi giờ dùng cho lịch quét nguồn |
| `CLAUDE_OFFICE_STALE_MS` | Phiên Claude chưa biết PID rời văn phòng sau chừng này mili giây im lặng (mặc định 30 phút) |
| `CLAUDE_OFFICE_LIVENESS_MS` | Chu kỳ kiểm tra tiến trình claude còn sống (mặc định 5000 ms) |

## Cấu trúc

```
server.js            HTTP server, trạng thái agent, SSE /events, API trang
hooks/send-event.cjs Hook của Claude Code (ký HMAC, không gửi token)
lib/                 Phần tách riêng để test được: quét transcript, parser gemini/agy,
                     theo dõi agy, hộp thư phiên, ký hook, mở terminal, nguồn, việc
public/              Trang bản đồ, bảng việc, kết nối nguồn; i18n.js và locales/
test/                Test node:test (một số test chạy server thật ở cổng 4394)
docs/                Hướng dẫn cài hook và nhãn đa ngôn ngữ
plans/               Kế hoạch phát triển và báo cáo
```

## Dữ liệu và bảo mật

- Server chỉ nghe ở `127.0.0.1`. Các API của trang cần page token, server chèn token này vào trang khi phục vụ.
- Hook không bao giờ gửi token. Mỗi request mang chữ ký HMAC, và server ký lại câu trả lời.
- `data/` chứa việc, cấu hình nguồn và trạng thái theo dõi của từng máy, nên không nằm trong git.
- Trang không bao giờ nhận nội dung prompt của phiên agy. `/debug` che các giá trị giống secret.

## Kế hoạch

Các kế hoạch đang làm nằm trong `plans/`:

- `261206-0414-office-reliability-and-independent-sources`: hiệu năng, nhận diện gemini/agy, chat tới phiên, nguồn độc lập.
- `261206-0428-office-appearance-customization`: tùy biến nhân vật, giao diện phòng, nhập/xuất.
- `261206-0436-office-feature-expansion`: thông báo, lịch sử, chi phí, tìm kiếm, nhiều máy, liên kết việc, cài đặt lần đầu.
