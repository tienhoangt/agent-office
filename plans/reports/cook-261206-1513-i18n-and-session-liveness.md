# Báo cáo: nhãn qua khóa resource và phiên rời văn phòng khi terminal đóng

Ngày 2026-12-06. Hai thay đổi chủ nhân yêu cầu trực tiếp (không thuộc phase nào).

## Kết quả

- **A. Nhãn:** mọi chữ hiển thị trên `index.html`/`app.js`, `tasks.html`/`tasks.js`, `sources.html`/`sources.js` đi qua khóa `AgentOffice.<Vùng>.<Tên>`. Có ba file resource (`vi`, `en`, `kiemhiep`), mỗi file 619 khóa, bộ khóa giống hệt nhau. `sources.html` đã có ô chọn ngôn ngữ giống `index.html`. Server gửi khóa kèm chữ: `activityKey`/`activityArgs` cho hoạt động, `key`/`args` cho dòng log (snapshot, log chạy công việc, log nguồn), `errorKey`/`errorArgs` cho lỗi API. Chữ tiếng Việt vẫn được gửi làm chữ dự phòng.
- **B. Phiên rời văn phòng:** cứ 5 giây server gọi `process.kill(pid, 0)` cho mỗi coordinator Claude đã biết PID, không gọi PowerShell. Tiến trình mất thì phiên đi theo `removeSession` (subagent rời cùng), log `Terminal đã đóng, rời văn phòng` (khóa `AgentOffice.Log.TerminalClosed`), và phiên được ghi vào `endedSessions`. PID còn sống thì phiên không bao giờ bị xoá vì im lặng. Phiên chưa biết PID vẫn theo luật 30 phút.
- `npm test`: **77/77 pass** (trước là 68; thêm 4 test liveness và 5 test i18n).

## File đã sửa

Mới: `lib/labels.js`, `lib/session-liveness.js`, `test/session-liveness.test.js`.

Sửa: `server.js`, `lib/external-session.js`, `lib/tasks.js`, `lib/sources.js`, `public/i18n.js`, `public/locales/vi.js`, `public/locales/en.js`, `public/locales/kiemhiep.js`, `public/index.html`, `public/app.js`, `public/tasks.html`, `public/tasks.js`, `public/sources.html`, `public/sources.js`, `test/i18n.test.js`, `docs/labels-i18n.md`, `docs/hooks-setup.md` (thêm mục "Khi phiên rời văn phòng"), `README.md` (thêm `CLAUDE_OFFICE_STALE_MS`, `CLAUDE_OFFICE_LIVENESS_MS`).

Không đụng: `p.rs`, `~/.claude/settings.json`, config global, transcript trong `~/.claude/projects`.

## Quyết định

- Server đọc chính `public/locales/vi.js` qua `vm` (`lib/labels.js`), nên chữ tiếng Việt của server và của trang không thể lệch nhau.
- `msg(key, args)` trả `{key, args, text}`. Tham số có thể là một thông điệp có khóa lồng một cấp (tên phòng `Hội trường`, `Bảng công việc`) hoặc một danh sách (các trường đã sửa của công việc). Nội dung người dùng chỉ đi trong `args` và không bị dịch. Chuỗi trong args bị cắt 500 ký tự, danh sách tối đa 10 mục. Tham số log của nguồn được lọc bí mật như trước.
- Hoạt động mặc định của agy (`Đang xử lý yêu cầu`, `Rảnh`) được nhận ra theo chữ để gắn khóa, nên hợp đồng của test hiện có không đổi.
- Tên sản phẩm (Jira, GitLab, Google Chat, Webhook), `tokens`, tên tool trong hoạt động (`Read app.js`) giữ nguyên ở mọi ngôn ngữ.
- Kiểm tra liveness chuyển từ housekeeping 60 giây sang tick 5 giây. Một lần xoá vì im lặng cũng ghi `endedSessions`, và không ghi log "Terminal đã đóng". Không làm thêm việc đối chiếu `pidCreated`: PID bị tái sử dụng chỉ giữ agent lâu hơn, không bao giờ xoá nhầm.
- Hai biến môi trường mới cho test và máy chậm: `CLAUDE_OFFICE_STALE_MS` (mặc định 30 phút) và `CLAUDE_OFFICE_LIVENESS_MS` (mặc định 5000 ms).

## Kiểm thử

- `node --check` cho mọi file JS đã sửa: sạch.
- `test/session-liveness.test.js`:
  - `pidState` (ESRCH/EPERM/pid hỏng) và `sessionsToRemove` (hết PID, PID sống im lặng, không PID, provider khác).
  - Server thật trên cổng 4394, hook đã ký (`signedHeaders`) mang `X-Office-Claude-Pid` là PID của một tiến trình node con thật. Kill con: phiên và subagent rời sau khoảng 420 ms (tick 500 ms trong test), có dòng log mang khóa. Một SessionStart async đến muộn không kéo phiên quay lại.
  - PID sống vẫn ở lại qua thời gian im lặng đã rút ngắn, phiên không PID thì rời, và không bị báo là "Terminal đã đóng".
- `test/i18n.test.js`:
  - ba file có cùng khóa và cùng chỗ giữ chỗ `{...}`;
  - mọi khóa `data-i18n*` trong ba trang (hơn 100) và mọi khóa viết nguyên văn trong script trang, `server.js`, `lib/` (hơn 300) đều có trong `vi`;
  - `en` không còn chữ tiếng Việt;
  - server thật gửi khóa cho SessionStarted, PromptReceived (prompt nằm nguyên trong args), hoạt động ToolFile, Delegated, LeftOffice và lỗi API (`errorKey`, chữ dự phòng tiếng Việt).
- `npm test`: 77/77 pass.

## Kiểm tra bằng Edge headless (server test trên 4394)

Bốn màn hình (sơ đồ `?snapshot`, bảng công việc, chi tiết công việc `#TASK-1`, kết nối nguồn), mỗi màn hình ở ba ngôn ngữ. Kết quả quét chữ tiếng Việt trong DOM bản `en` (chữ, `title`, `placeholder`, `aria-label`): **0 chỗ còn sót** ở cả bốn màn hình. Bản `vi` hiện đúng chữ cũ. Bản `kiemhiep` đã rút ngắn các nhãn bị tràn: nút `Dừng` / `Phế công` / `Dời`, `Đọc bí kíp`, `Thám đường`, `Cả phái`.

Ghi chú: `--dump-dom`/`--screenshot` chụp ngay ở sự kiện load, có lúc trước khi trang tải xong danh sách. Script tự chụp lại tới khi nội dung đã có (tối đa 3 lần). Đây là chuyện thời điểm chụp, không phải lỗi trang.

Ảnh chụp:

- `C:\Users\Hoang\AppData\Local\Temp\claude\s\484502856765\scratchpad\shots\index-vi.png`, `index-en.png`, `index-kiemhiep.png`
- `C:\Users\Hoang\AppData\Local\Temp\claude\s\484502856765\scratchpad\shots\tasks-vi.png`, `tasks-en.png`, `tasks-kiemhiep.png`
- `C:\Users\Hoang\AppData\Local\Temp\claude\s\484502856765\scratchpad\shots\detail-vi.png`, `detail-en.png`, `detail-kiemhiep.png`
- `C:\Users\Hoang\AppData\Local\Temp\claude\s\484502856765\scratchpad\shots\sources-vi.png`, `sources-en.png`, `sources-kiemhiep.png`

## Kiểm tra trên máy thật

`claude` 2.1.x chạy trong một cửa sổ console mới. Hook được trỏ tới server test 4394 qua `--settings <file tạm>`, kèm một wrapper đặt home tạm chỉ cho tiến trình hook (để dùng token của server test). Không sửa `~/.claude/settings.json`.

- Lần chạy tương tác: phiên dừng ở hộp thoại tin cậy thư mục ("hooks not loaded until workspace trust is accepted"), nên không có hook nào chạy. Đã chuyển sang `claude -p` (bỏ qua hộp thoại này), model haiku, chạy một lệnh `sleep 300` để phiên sống và đang làm việc.
- Kết quả: agent hiện với đúng PID của `claude.exe` (cha là `cmd.exe` của cửa sổ). Nó ở lại 12 giây trong lúc tiến trình sống. Sau khi đóng cửa sổ bằng `taskkill /T /F` cây tiến trình, agent **rời sau 2,2 giây**, có log `AgentOffice.Log.TerminalClosed / Terminal đã đóng, rời văn phòng`.
- Dọn dẹp: đã dừng server, các cửa sổ claude/cmd và một `sleep.exe` mồ côi (con của bash trong claude, không bị `taskkill /T` bắt vì cha đã chết trước). Đã xoá các thư mục tạm `office-*`. `netstat -ano | grep ":4394 " | grep LISTEN` trả về rỗng. Lần chạy `-p` để lại một transcript trong `~/.claude/projects/N--claude-office`; transcript này được giữ nguyên, không xoá.

## Còn lại và lưu ý

- Chưa có khóa: thông báo kiểm tra kết nối và lỗi nhập liệu của `lib/sources.js`, lỗi kiểm tra dữ liệu của `lib/tasks.js`, lỗi của `getJson` (`Phản hồi quá lớn`...). Các thông báo này hiện qua `Error.Raw`, tức vẫn là tiếng Việt khi chọn `en`. Đã ghi trong `docs/labels-i18n.md`.
- `stopReason: 'Dừng từ AgentOffice'` gửi cho Claude, không hiện trên trang, nên giữ nguyên.
- Nhãn `en` dùng số nhiều cố định ("{n} sources", "Waiting for {n} subagents"); riêng bảng công việc dùng "task(s)".
- Chưa kiểm tra trên máy thật đường đóng cửa sổ bằng nút X của một phiên tương tác ở thư mục đã tin cậy. Phần lõi giống hệt nhau: tiến trình `claude.exe` mất thì `process.kill(pid, 0)` trả ESRCH.
