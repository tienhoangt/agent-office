# Cài hook cho AgentOffice

Office biết Claude Code đang làm gì nhờ hook `hooks/send-event.cjs`, chạy ở mỗi sự kiện của phiên. Hook gửi sự kiện tới server ở `http://127.0.0.1:4317/event`, ký bằng token trong `~/.claude/.office-hook-token` (server tự tạo token này khi chạy lần đầu). Token không bao giờ được gửi đi: mỗi request mang chữ ký HMAC, và server ký lại câu trả lời. Hook chỉ làm theo câu trả lời có chữ ký đúng. Cách ký nằm ở [`lib/hook-auth.js`](../lib/hook-auth.js).

## Danh sách sự kiện

Danh sách sự kiện và cờ `async` của từng sự kiện chỉ nằm ở một chỗ: [`lib/hook-manifest.js`](../lib/hook-manifest.js). Đừng chép lại danh sách vào tài liệu hay cấu hình tay. Lý do một số sự kiện chạy async được ghi ở đầu file đó.

## Tạo khối cấu hình

Chạy lệnh sau trong thư mục repo:

```
node lib/hook-manifest.js
```

Lệnh in ra khối `"hooks"` cho Claude Code. Lệnh hook trong khối dùng đường dẫn tuyệt đối tới `node.exe` đang chạy lệnh và tới `hooks/send-event.cjs` của repo này. Gộp khối đó vào `~/.claude/settings.json`, và giữ nguyên các hook khác đã có.

Muốn dùng lệnh hook khác thì truyền nó làm đối số:

```
node lib/hook-manifest.js "node D:/tools/claude-office/hooks/send-event.cjs"
```

Hook có hiệu lực ở các phiên Claude Code mở **sau** khi lưu settings.

## Sau khi cập nhật code

Hook và server phải cùng phiên bản. Sau mỗi lần cập nhật repo, **khởi động lại server** (`npm start`).

Claude Code chạy hook từ repo ở mỗi sự kiện, nên hook mới chạy ngay sau khi cập nhật, còn server cũ vẫn chạy tới khi được khởi động lại. Khi đó:

- server cũ từ chối request đã ký của hook mới, và hook in ra stderr: `AgentOffice: server đang chạy bản cũ, hãy khởi động lại server`;
- server mới từ chối request không ký của hook cũ, và ghi một dòng log `Từ chối sự kiện hook không ký (hook bản cũ)…`.

Trong cả hai trường hợp, office không nhận sự kiện nào cho tới khi khởi động lại server.

## Khi phiên rời văn phòng

Phiên Claude rời văn phòng khi có sự kiện `SessionEnd`. Đóng cửa sổ terminal (hoặc tiến trình claude bị kill, bị crash) thì không có `SessionEnd`; khi đó:

- phiên đã biết PID (hook gửi `CLAUDE_PID`): mỗi 5 giây server kiểm tra tiến trình đó bằng `process.kill(pid, 0)`, không gọi PowerShell. Tiến trình mất thì phiên rời văn phòng trong vòng chừng 10 giây, kèm các subagent của nó, và log ghi `Terminal đã đóng, rời văn phòng`. Tiến trình còn sống thì phiên ở lại dù im lặng bao lâu;
- phiên chưa biết PID: rời văn phòng sau 30 phút không có sự kiện nào.

Sự kiện async đến muộn của phiên đã rời (hook bắt đầu trước lúc rời) bị bỏ qua, nên không kéo phiên quay lại. Hai mốc thời gian chỉnh được bằng `CLAUDE_OFFICE_LIVENESS_MS` và `CLAUDE_OFFICE_STALE_MS` (xem README).

## Chat tới phiên đang mở

Tin gửi từ trang (hộp chat hoặc ô nhập ở tab Log) tới một phiên Claude **đang mở** đi vào chính phiên đó, không mở terminal mới:

- Nếu hook SessionStart đã báo kênh nhận tin của phiên (`CLAUDE_CODE_MESSAGING_SOCKET`, cần Claude Code từ v2.1.234 trên Windows), tin đi thẳng qua kênh đó. Phiên đang chạy đọc tin giữa hai lần gọi tool. Phiên đang rảnh mở một lượt mới với tin. Hook chỉ gửi địa chỉ kênh sau khi server đã chứng minh biết hook token, và chỉ nhận named pipe cục bộ `\\.\pipe\...`.
- Nếu không có kênh đó, tin nằm trong hộp thư của phiên và được giao ở lần `PostToolUse` kế tiếp, hoặc khi Claude định dừng (`Stop`). Phiên đang rảnh chờ bạn gõ thì tin chờ tới lượt kế tiếp.

Trang hiện trạng thái của từng tin: `chờ`, `đã phát, chưa xác nhận`, `đã giao` (chỉ sau khi hook xác nhận đã in tin, hoặc transcript cho thấy tin đã tới), `hết hạn` (sau 30 phút), `cần mở lại` (phiên đã đóng, hoặc không có sự kiện nào trong 2 phút khi chưa biết PID). Tin chỉ nằm trong RAM: khởi động lại server thì tin đang chờ bị mất.

Phiên đã đóng, hoặc tiến trình `claude` của phiên đã kết thúc, vẫn được mở lại bằng `claude --resume` trong terminal mới như trước. Nếu máy chỉ có `claude.cmd` (bản npm), office đọc shim để chạy thẳng chương trình bên trong gói (`bin\claude.exe`, hoặc `node.exe` + `cli.js` với gói cũ), không bao giờ chạy file `.cmd`.

Biến môi trường:

- `CLAUDE_OFFICE_INBOX=0`: tắt hộp thư; chat chỉ mở lại phiên bằng `--resume` như trước.
- `CLAUDE_OFFICE_SOCKET=0`: chỉ tắt đường kênh nhận tin (đặt cho server; đặt cho hook thì hook cũng không gửi địa chỉ kênh).
- `CLAUDE_OFFICE_CLAUDE_EXE`: đường dẫn tới `claude.exe`, hoặc tới `claude.cmd` của bản npm.
- `CLAUDE_OFFICE_ROOTS`: các thư mục gốc (phân cách bằng `;`) mà phiên được phép chạy trong đó. Áp dụng cho cả tin tới phiên đang mở.

## Kiểm tra

- Mở `http://127.0.0.1:4317`, rồi gửi một prompt trong Claude Code: nhân vật của phiên phải hiện lên.
- Số đo của đường đi hook nằm ở `GET /debug/perf`, và cần page token giống các trang khác. Mở DevTools trên trang office và chạy:

  ```js
  fetch('/debug/perf', { headers: { 'x-office-token': document.querySelector('meta[name=office-token]').content } }).then(r => r.json())
  ```

  Thêm `?reset=1` để đặt lại số đo.

## Antigravity CLI (`agy`) mở trong terminal riêng

`agy` không có hook, nên không cần cài gì. Module [`lib/agy-watch.js`](../lib/agy-watch.js) đọc thư mục `~/.gemini/antigravity-cli` và danh sách tiến trình `agy.exe` (một truy vấn CIM mỗi 10 s). Mỗi tiến trình `agy` tương tác hiện thành một nhân vật robot có `provider: 'agy'`, rời đi khi tiến trình kết thúc. Lệnh `agy -p` do Claude gọi vẫn hiện như trước, thành một lần gọi của phiên Claude đó.

- Office chỉ theo dõi phiên `agy`: không có chat, mở lại, dừng hay đóng phiên. Server từ chối các hành động đó với phiên khác Claude.
- `CLAUDE_OFFICE_AGY_HOME` trỏ tới thư mục dữ liệu khác của `agy`. Đặt giá trị `off` (hoặc rỗng) để tắt module.
- Vị trí đã đọc của `history.jsonl` lưu ở `data/agy-watch.json`, nên khởi động lại không phát lại lịch sử cũ.
