# QC sau fix round review 2 lớp — AgentOffice

Ngày 2026-12-04, chạy bởi tester (office-qc). Không sửa file nào của dự án. Script QC nằm ở
`C:\Users\hoang.tran8\AppData\Local\Temp\claude\c9319926dc72ac23\e1edd7aa-9309-4dc9-aeb0-8205caf99813\scratchpad\qc\`.

## Kết luận

- Cả 9 nhóm acceptance đều đạt chức năng. Không thấy lỗi sản phẩm nào chặn release.
- Có một sự cố môi trường cần lead quyết định:
  - Server test của em ghi vào `data/tasks.json` dùng chung đúng lúc 4317 đang được dùng thật.
  - Vì vậy em không khôi phục `data/` về backup (xem mục "Sự cố dữ liệu dùng chung").
- Nguyên nhân gốc là `DATA_DIR` hard-code (`server.js:1865`). Mọi instance test đều đọc và ghi chung `data/` với server live.

## Bảng check

| # | Check | Kết quả | Bằng chứng |
|---|---|---|---|
| 1 | Crash resistance | PASS | `/%ff`, `/%00`, `//[::1`, `/%E0%A4%A` trả 400. `/assets/..%2findex.html` trả 200 `no-store`. `/INDEX.HTML` trả 200, có token. Body 2 MB vào `/event` và 200 KB vào page action đều trả 413. JSON hỏng hoặc mảng trả 400. `transcript_path` là số, UNC, device, ngoài projects hay traversal đều trả 200 và field bị bỏ. Server vẫn sống sau vòng rescan 5 s. `srv-err.log` rỗng. |
| 2 | `/event` auth | PASS | Thiếu token hoặc sai token trả 403. text/plain trả 415. Có Origin (kể cả origin của chính server) hoặc Sec-Fetch-Site cross-site trả 403. Event bị chặn không tạo agent. Event hợp lệ trả 200 và `claude:qc-auth-ok` có trong `/state`. Host lạ trả 403. |
| 3 | Page auth + headers | PASS | 17 page/module action không có token đều trả 403. Sai token trả 403. Origin lạ trả 403. text/plain trả 415. `/tasks/list`, `/tasks/get`, `/sources/config`, `/session/messages` không có token trả 403, có token trả 200. `X-Frame-Options: DENY`, `frame-ancestors 'none'`, `nosniff` có trên `/`, `/tasks.html`, `/sources.html`, 404 và `/state`. |
| 4 | Hook output | PASS (10/10) | Stub 4396 trả `permissionDecision:"allow"` kèm `continue:false`: hook chỉ in `{"continue":false,"stopReason":"x"}`. Stub chỉ trả allow: hook không in gì. `stopReason` dài bị cắt còn 200 ký tự, field lạ bị bỏ. Không có file token (`USERPROFILE` trỏ vào thư mục trống), URL không phải loopback, server tắt, status khác 200, body không phải JSON, stdin rỗng: tất cả đều exit 0 và không in gì. Hook gửi đúng token và không gửi Origin. |
| 5 | Pseudo-subagent | PASS | `agy -p "x" --output-format json` tạo `ext:qc-tu-1` (agy, working). PostToolUse đưa nó về done, `waiting` về 0. `gemini ... -p` không có `tool_use_id` rồi `Stop`: robot về done. 6 lệnh dễ khớp nhầm không tạo robot: `git commit -m "fix gemini -p"`, `echo 'agy -p x'`, `Get-Content gemini.md`, `grep "gemini -p"`, `node scripts/agy-parse.js -p`, `Write-Host "run agy -p later"`. Hai lệnh thật vẫn được nhận: `& "C:\tools\agy.exe" -p`, `cd ...; gemini -p`. |
| 6 | Tasks | PASS | Tạo, sửa, gán, xóa qua API đều đạt. Update sai bị từ chối và không áp dở dang. List không có `prompt` hay dòng 2 của mô tả, chỉ có `descriptionLine` và `hasPrompt`. Dispatch prompt 4001 ký tự hoặc thư mục ngoài roots bị từ chối. Dispatch khi thiếu claude.exe báo lỗi sạch và task về `assigned`. Trên server thật, SessionStart không marker, marker lạ hoặc marker rác đều không bind, và marker không lộ trong `/state`. Bind theo marker kiểm bằng mock ctx (`qc-marker.cjs` 9/9): marker 24 hex khớp regex server. Không marker, marker khác hoặc marker viết hoa không bind. Marker đúng thì bind. Phiên thứ hai mang cùng marker không cướp được. |
| 7 | Sources | PASS (có ghi chú) | `/sources/test` jira ok (494 ms), gitlab ok (118 ms). gchat với cấu hình đã lưu trả `ok:false` "Chưa chọn space nào" vì lúc đó `spaces: []`. Thử lại với một space whitelist truyền trong body (chưa lưu) thì ok, 330 ms. Webhook `qc-hook` tạo TASK-8 (202). Gửi trùng trả `duplicate:true`, không thêm task. Request 3–30 trả 202, request thứ 31 trả 429. Tên hook không bật trả 404. Origin lạ trả 403. text/plain trả 415. Prompt webhook nằm trong khối `UNTRUSTED-<24hex>`. Đã xóa task và tắt webhook. |
| 8 | Validate `/session/new` và `/session/message` | PASS | Prompt 4001 ký tự trả "Prompt dài quá 4000 ký tự". Dir chứa `;`, `%`, `"`, ngoài roots hoặc UNC đều bị từ chối. Resume với UUID lạ trả "Không tìm thấy phiên". Id sai dạng hoặc prompt không phải string bị từ chối. Message với id lạ, text dài hơn 4000 hoặc text rỗng bị từ chối. Thêm: phiên có cwd nằm trong root nhưng chứa `;`, `%`, `"` thì cả resume lẫn message đều nhận "Thư mục không hợp lệ" (`checkLaunchDir`). |
| 9 | Script của các agent | Xem bảng dưới | |

Không lần chạy nào mở được terminal: mọi server test đều chạy với `CLAUDE_OFFICE_CLAUDE_EXE` trỏ tới một file không tồn tại.

### Script của các agent (mục 9)

| Script | Kết quả |
|---|---|
| `fixround/check-boundary.js` (4391, fixture transcript tạo tạm rồi xóa) | 65/65 |
| `fixround/check-flows.js` (4391) | 29/32. Ba ca fail là lỗi của harness, không phải lỗi sản phẩm (xem dưới). |
| `fixround/check-hook.js` (stub 4392) | 15/15 |
| `fixround/check-process-state.js` | 10/10. Truy vấn CIM thật mất 19,7 s. |
| `tasks-test/test-tasks.cjs` (mock ctx) | ALL TESTS PASSED. Log EPERM/corrupt là các ca được dựng có chủ ý. |
| `tasks-test/smoke-4392.cjs` (chạy bản copy đổi sang cổng 4391) | Đạt: list không token 403, list không có prompt, update sai bị từ chối, dispatch 4001 bị từ chối, delete 200 |
| `unit-sources-fixround.cjs` | 29/29 |
| `fixround/check-launch.js` | **Không chạy**: script mở cửa sổ PowerShell thật (dùng ArgsDump), trái với ràng buộc không mở cửa sổ |

QC tự viết: `qc-main.cjs` 98/98, `qc-extra.cjs` 21/22 (ca gchat như đã ghi ở mục 7), `qc-hook.cjs` 10/10, `qc-marker.cjs` 9/9.

### Ba ca fail của check-flows: lỗi harness

```
FAIL live-claude test session created (0 ECONNRESET)
FAIL /session/new resume refused while claude.exe runs ({"error":"Không tìm thấy phiên"})
FAIL /session/message refused while claude.exe runs ({"error":"Không tìm thấy phiên"})
```

- Nguyên nhân: `check-flows.js:148` gọi `spawnSync('powershell.exe', ...)`, lệnh này chặn event loop của client vài giây.
  - `request()` dùng global agent, mà trên Node 24 agent này mặc định `keepAlive: true`.
  - Trong lúc client bị chặn, server đóng socket idle (keepAliveTimeout 5 s). Client sau đó ghi lên socket chết nên nhận ECONNRESET.
  - Event không tới server, nên hai ca sau báo "Không tìm thấy phiên".
- Kiểm chứng bằng `qc/repro-flows.cjs` và `qc/repro-msg.cjs` với `agent:false`:
  - Event trả 200.
  - `/session/new` resume và `/session/message` (hai lần) đều nhận "Phiên vẫn đang mở trong terminal". Server phải chạy với `CLAUDE_OFFICE_ROOTS` có thư mục test.
- Ghi chú hiệu năng: guard này chậm, mất 4,7–23 s vì truy vấn CIM. Có một lần dưới tải nó trả "Không kiểm tra được tiến trình claude của phiên". Đây là hướng an toàn (vẫn từ chối), nhưng câu báo khiến người dùng khó hiểu.

## Sự cố dữ liệu dùng chung

Dòng thời gian (giờ máy):

1. 15:51:56: server QC 4395 khởi động. Lúc này `tasks.json` là `{"seq":5,"tasks":[]}` và mọi kênh đều tắt. Các task test TASK-6/7/8 đã được tạo rồi xóa.
2. Khoảng 16:05: Jira tạo TASK-6..19 trên server live 4317 (PID cũ). Seq bắt đầu lại từ 5 vì server live không thấy task test của em.
3. 16:08:15: 4391 (lần 1) khởi động. Nó nạp `sources.json` lúc kênh jira đã bật, nên scheduler jira của nó chạy (chỉ đọc).
4. 16:08:52: 4317 được restart (PID 31024).
5. 16:13:46: GChat tạo TASK-20, `sources.json` được ghi (gchat bật, 5 space).
6. 16:14:22: 4317 dispatch TASK-20.
7. 16:14:27: 4391 (lần 2) khởi động và nạp TASK-20 ở trạng thái `running`, nhưng nó không có pending marker của task này.
8. 16:14:35: `check()` của 4391 ghi lên đĩa TASK-20 = `assigned` kèm WARN "Mất liên kết với lần điều phối trước".
9. 16:17:35: lượt smoke tạo rồi xóa TASK-21 nên `seq` trên đĩa thành 21.
10. Khoảng 16:19: em dừng 4391.

Tác động:
- TASK-20 trên đĩa đang sai so với bộ nhớ của 4317. Lần save kế tiếp của 4317 sẽ ghi đè và sửa lại. Nếu 4317 restart trước lần save đó, trạng thái dispatch của TASK-20 sẽ mất.
- `sources.json` không bị server test ghi sau 16:13:46.
- Hai lần webhook save của 4395 (khoảng 16:00) ghi cấu hình từ bộ nhớ của 4395, trong đó mọi kênh đều tắt. Nếu chủ nhân đã bật jira trên 4317 trước thời điểm đó thì file đã bị ghi đè tạm thời. Lần ghi lúc 16:13:46 của 4317 đã đưa file về đúng.

Quyết định của em:
- Không khôi phục `tasks.json` về `{"seq":5,"tasks":[]}` và không khôi phục `sources.json` về backup lúc 15:51, vì cả hai việc này đều xóa dữ liệu thật và cấu hình kênh của chủ nhân.
- Backup vẫn còn ở `scratchpad\qc\sources.json.bak` và `scratchpad\qc\tasks.json.bak`.
- Đã báo lead qua tin nhắn.

## Trạng thái dọn dẹp cuối

- Server 4395 và 4391 đã dừng. Stub 4396/4398/4399 đã đóng. Chỉ còn 4317 (PID 31024, server live) lắng nghe; em không gửi request ghi nào tới 4317.
- `data/tasks.json`: seq 21, 15 task của chủ nhân (TASK-6..20). Không còn task QC hay Smoke nào.
- `data/sources.json`: jira và gchat bật. Đây là trạng thái do chủ nhân đặt trên 4317, khác backup của em.
- `data/names.json`: không tồn tại; em không tạo entry nào.
- Fixture `fixround/projects` và `fixround/outside.jsonl` đã xóa. Không in token nào.

## Khuyến nghị

1. Thêm biến môi trường `CLAUDE_OFFICE_DATA_DIR` (hoặc tương tự) cho `DATA_DIR` ở `server.js:1865`, và quy định QC phải dùng thư mục data riêng.
2. Khi khởi động, `lib/tasks.js` `check()` hạ mọi task `running` không có pending xuống `assigned`. Điều này đúng với một instance, nhưng rất dễ làm hỏng dữ liệu khi có instance thứ hai. Nên chặn bằng file lock hoặc cảnh báo khi phát hiện instance thứ hai dùng chung thư mục data.
3. Harness `check-flows.js` nên dùng `agent:false` (hoặc chờ sau `spawnSync`) để tránh ECONNRESET do keep-alive.
4. Câu báo khi truy vấn CIM thất bại có thể gợi ý "thử lại sau vài giây". Guard mất 5–23 s, nên trang cần có trạng thái chờ.

## Câu hỏi còn mở

- Lead xác nhận việc giữ nguyên `data/` (không khôi phục về `seq:5` rỗng) là đúng, vì chủ nhân đang dùng 4317 thật.
- Có cần ép 4317 ghi lại để sửa TASK-20 trên đĩa không? Em không làm vì không được gửi request ghi tới 4317.
- `check-launch.js` (E2E dispatch qua cửa sổ thật) chưa chạy trong vòng này. Có cần chạy khi được phép mở cửa sổ không?
