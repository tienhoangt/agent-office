---
title: "AgentOffice: hết lag, nhận đủ Gemini/agy, chat tới phiên đang mở, nguồn độc lập với skill"
description: "Sửa 3 lỗi vận hành (lag, Gemini không nhận ra, chat không tới terminal) và tách kết nối nguồn khỏi skill Claude"
status: in-progress
priority: P1
effort: "7-9d"
tags: [agentoffice, perf, gemini, chat, sources]
created: 2026-12-06
---

# AgentOffice: độ tin cậy và nguồn dữ liệu độc lập

## Overview

Review đầy đủ: [review-261206-1109-office-reliability-sources.md](../reports/review-261206-1109-office-reliability-sources.md).

Kiến trúc hiện tại (server Node không có dependency, hook, các module trong `lib/`) vẫn mở rộng được. Không cần viết lại. Mỗi lỗi đều có nguyên nhân cụ thể trong code:

- **Lag** đến từ việc đọc transcript đồng bộ ngay trong request của hook, và broadcast toàn bộ snapshot mỗi khi có sự kiện. Vì hook chạy đồng bộ, Claude cũng phải chờ theo.
- **Gemini không được nhận ra** vì parser hẹp, và `agy` chạy độc lập thì không có nguồn tín hiệu nào.
- **Chat không tới terminal** vì chat chỉ mở terminal mới bằng `--resume`, và bị chặn khi phiên còn mở.
- **Kết nối nguồn** còn dựa vào file cấu hình và OAuth của skill, và prompt sinh ra bắt phiên Claude phải dùng skill.

## Quyết định của chủ nhân (2026-12-06)

- Gemini: sửa cả hai trường hợp, khi Claude gọi qua shell và khi `agy` chạy độc lập.
- Chat: dùng **hộp thư qua hook**. Phiên đang mở nhận tin ở lần PostToolUse hoặc Stop kế tiếp. Phiên đã đóng vẫn mở lại bằng `--resume` như cũ. Quyết định này thay cho quyết định ngày 04/12 "chỉ gửi khi phiên đóng/rảnh".
- Kết nối nguồn độc lập với skill Claude. Quyết định này thay cho quyết định ngày 04/12 "credential lấy từ config của skill".
- Office thật chạy ở máy khác (D:\Project\git). Mọi bước đo và kiểm chứng thật làm trên máy đó. Trên máy này chỉ chạy test và instance thử ở cổng 4394 với `CLAUDE_OFFICE_DATA_DIR` riêng.
- **[Red Team] Mô hình đe dọa: máy một người dùng.** Phải sửa mọi thứ khai thác được từ trình duyệt hoặc từ nội dung bên ngoài: XSS, văn bản Jira/Chat/webhook, file nhập vào, và các request drive-by tới `127.0.0.1`. Phòng thủ trước người dùng OS khác trên cùng máy chỉ làm khi rẻ. Hệ quả: việc mọi tiến trình loopback lấy được page token qua `GET /` là rủi ro đã chấp nhận.
- **[Red Team] Messaging socket:** giữ đường socket (vẫn sau spike ở phase 4). Hook chỉ gửi `CLAUDE_CODE_MESSAGING_TOKEN` và đường dẫn socket **sau khi** server đã chứng minh biết hook token qua một challenge đã ký (server chứng minh trước). Đường dẫn pipe phải là named pipe cục bộ `\\.\pipe\...`; từ chối UNC hoặc máy khác.
- **[Red Team] Máy chỉ có `claude.cmd`:** giải `claude.cmd` ra `cli.js` của gói npm và chạy `node` + `cli.js` trực tiếp; không bao giờ chạy file `.cmd` qua `cmd.exe` hay PowerShell. Không giải được thì báo lỗi rõ ràng kèm cách sửa.

## Phases

| # | Phase | Status |
|---|-------|--------|
| 1 | [Đo và gỡ lag trên đường đi của hook](./phase-01-perf-hook-path.md) | Pending |
| 2 | [Nhận diện gemini/agy khi Claude gọi qua shell](./phase-02-gemini-shell-detection.md) | Pending |
| 3 | [Theo dõi agy chạy độc lập](./phase-03-agy-standalone-watcher.md) | Pending |
| 4 | [Hộp thư chat qua hook cho phiên đang mở](./phase-04-chat-inbox-via-hooks.md) | Pending |
| 5 | [Kết nối nguồn độc lập với skill](./phase-05-independent-source-connectors.md) | Pending |
| 6 | [Hỗ trợ macOS và Linux](./phase-06-macos-linux-support.md) | Pending |

Phụ thuộc giữa các phase:

- Phase 1 làm trước, vì mất sự kiện do timeout cũng là một lý do khiến Gemini không được nhận ra. **[Red Team]** Phase 1 cũng tạo `test/`, script `npm test`, `lib/hook-manifest.js` và page token cho `/debug`, mà các phase sau dùng.
- Phase 2 và 3 độc lập với nhau. **[Red Team]** Phase 3 cần phase 1 (dùng `/debug/perf` để kiểm chứng).
- Phase 4 cần phase 1, vì hook trả lời chậm thì việc giao tin cũng chậm. **[Red Team]** Phase 4 dùng kiểm tra `provider === 'claude'` của phase 3 nếu phase 3 đã xong; nếu chưa thì phase 4 thêm kiểm tra đó cho `chatSession`.
- Phase 6 (thêm 2026-12-06 theo yêu cầu chủ nhân) cần phase 3 và 4, vì nó tách các nhánh Windows mà hai phase đó tạo ra (theo dõi agy, kênh nhận tin, mở terminal).
- Phase 5 độc lập, có thể làm song song với 2–4. File riêng của phase 5 là `lib/sources.js`, `public/sources.*` và file connector mới.

**[Red Team]** Các phase 1, 2, 3, 4 cùng sửa `server.js`, các phase 1, 4 cùng sửa `hooks/send-event.cjs`, và phase 5 thêm một route vào `server.js`. Vì vậy các phase sửa `server.js` phải làm tuần tự, không chạy song song; phase 5 chỉ được làm song song nếu phần route callback được gộp vào sau cùng.

**[Red Team] Hợp đồng với plan feature-expansion (`261206-0436-office-feature-expansion`):**

- `lib/hook-manifest.js` (danh sách sự kiện + cờ async từng sự kiện + provider) được **tạo** ở phase 1 của plan này và là nguồn sự thật duy nhất. `docs/hooks-setup.md` trỏ tới file đó, không chép danh sách. Phase 8 của plan feature-expansion mở rộng file này.
- Phase 1 của plan này thêm `"test": "node --test test/"` vào `package.json`.
- `upsertExternalSession` là sản phẩm bắt buộc của phase 3 (feature-expansion phase 5 phụ thuộc vào nó). Nếu spike agy thất bại, hàm vẫn được giao cho phiên gemini qua shell.
- Phiên agy bị server từ chối với các hành động chỉ dành cho Claude (resume, kill, chat, new, stop), kiểm tra `provider === 'claude'` ngay trong các hàm, không chỉ ẩn nút.

## Ràng buộc

- Giữ nguyên các lớp an ninh: token trang, kiểm tra Origin/Host, hook token, giới hạn path transcript, bọc dữ liệu ngoài trong khối `UNTRUSTED-<random>`.
- Không thêm dependency npm. Dùng các module có sẵn của Node, kể cả `node:test` để test.
- Không trả credential, nội dung tin nhắn hay prompt vào `/state` hoặc `/events`. Snapshot chỉ chứa số đếm và trạng thái. **[Red Team]** `/debug` và `/debug/perf` cần page token và che bí mật (chuỗi trong ngoặc và phép gán `KEY=...`).
- Không có tính năng ngoài phạm vi: không làm registry hay plugin system. Ba connector có thật thì dùng một bảng adapter nhỏ là đủ.

## Ngoài phạm vi

- Viết lại server theo framework, hoặc chuyển sang WebSocket.
- Gõ phím vào console của phiên đang rảnh (WriteConsoleInput). Ghi lại làm follow-up nếu chủ nhân muốn.
- Hook riêng cho `gemini` CLI (Gemini CLI có hệ thống hook riêng). Phase 3 chỉ ghi lại hướng mở rộng này trong extension trace.
- **[Red Team]** Mã hóa kho credential bằng DPAPI (thay bằng ACL qua `icacls`, xem phase 5).

## Success Criteria

- [ ] Trên máy thật, hook round-trip p95 dưới 50 ms và độ trễ event loop p99 dưới 100 ms khi một phiên gọi tool liên tục, **[Red Team]** và khi có một workflow với ≥ 20 transcript agent. Round-trip tính từ lúc tiến trình hook bắt đầu tới lúc server gửi xong phản hồi (gồm cả thời gian khởi động `node`). Số liệu trước và sau được ghi vào báo cáo.
- [ ] Bảng test của parser (≥ 20 dạng lệnh, gồm positional, stdin, `$x =`, npx, `cmd /c`, `pwsh -c`, `bash -c`, Start-Process) qua hết bằng `npm test`.
- [ ] **[Red Team]** `upsertExternalSession` có test và được giao. Nếu spike agy tìm được tín hiệu sống: một phiên `agy` chạy độc lập hiện trên bản đồ trong vòng 10 s, và rời đi trong 15 s khi tiến trình `agy` kết thúc (không dựa vào file lock). Nếu không: chỉ hiện "hoạt động gần đây" và báo cáo spike ghi lý do.
- [ ] Tin gửi tới phiên đang chạy được Claude nhận ở ranh giới tool hoặc lượt kế tiếp. Trang hiển thị trạng thái `chờ` → **[Red Team]** `đã phát, chưa xác nhận` → `đã giao`, và `đã giao` chỉ xuất hiện sau khi hook xác nhận. Phiên đã đóng vẫn resume như cũ.
- [ ] Listener giả trên cổng 4317 không nhận được hook token, **[Red Team]** messaging token hay đường dẫn socket, không làm hook in ra được bất kỳ output nào, và request bắt được không phát lại được sau khi server khởi động lại.
- [ ] **[Red Team]** Không có đường nào để nội dung Jira/Chat đi qua `cmd.exe`: test với prompt chứa `"%&|<>^!` qua luồng `claude.cmd` đã giải.
- [ ] Jira, GitLab, Google Chat chạy được trên một máy không có thư mục `~/.claude/.jira|.gitlab|.gchat`. Prompt sinh ra không nhắc tên skill nào. **[Red Team]** Đổi `baseUrl` không kèm token thì không gửi credential đi; callback OAuth không phản chiếu query.

## Câu hỏi còn mở

- **[Red Team, đã chốt]** Kho credential: JSON trong `%LOCALAPPDATA%\claude-office`, bảo vệ bằng `icacls`. DPAPI ngoài phạm vi.
- Phiên đang rảnh chờ nhập thì tin phải chờ tới lượt kế tiếp (trừ khi spike socket chạy được). Chủ nhân có chấp nhận giới hạn này không?
- **[Red Team]** Chủ nhân có chạy Claude Code ở chế độ bypass permissions không? Nếu có, tin socket từ tiến trình không phải tiến trình con có thể bị giữ chờ duyệt; spike phase 4 phải kiểm tra.
- **[Red Team]** Lấy "10 tin gần nhất của thread Chat" cho từng tin khớp (phase 5 bước 7) có vượt hạn mức đọc của Chat API không, và có nên lấy lười lúc điều phối task thay vì lúc quét?

## Red Team Review

Phiên review ngày 2026-12-06. Ba báo cáo: [security](../reports/red-team-261206-1206-reliability-security.md), [failure modes](../reports/red-team-261206-1206-reliability-failure-modes.md), [assumptions](../reports/red-team-261206-1206-reliability-assumptions.md). Tổng 28 phát hiện thô, gộp trùng còn **20**: 2 Critical, 13 High, 5 Medium. Chủ nhân chấp nhận toàn bộ. Không phát hiện nào bị grep code bác bỏ; một số cách sửa được thay bằng quyết định của chủ nhân (ghi trong cột Disposition).

| # | Finding | Severity | Disposition | Applied To |
|---|---------|----------|-------------|------------|
| 1 | Messaging token và đường dẫn socket gửi dạng rõ cho bất kỳ listener nào trên 4317; đường dẫn pipe UNC làm lộ NTLM | Critical | Áp dụng theo quyết định chủ nhân: bắt tay server-chứng-minh-trước, kiểm tra `\\.\pipe\`, `Map` riêng; không dùng phương án mã hóa AES-GCM. Thêm `server.on('error')` thoát khi listen lỗi | phase-04 bước 3; phase-01 bước 9; plan.md |
| 2 | `claude.cmd` chạy qua PowerShell/cmd.exe cho phép văn bản Jira/Chat chèn lệnh (BatBadBut) | Critical | Áp dụng theo quyết định chủ nhân: giải ra `node` + `cli.js`, không chạy `.cmd` | phase-04 bước 9; plan.md |
| 3 | HMAC không có `ts`, nonce mất khi khởi động lại, request/reply cùng miền chữ ký nên phản chiếu được | High | Áp dụng: `ts` ±30 s, từ chối `ts` trước lúc khởi động, tiền tố `req`/`res`, rút hộp thư theo `session_id` đã ký | phase-04 bước 2 |
| 4 | Lệch phiên bản hook mới/server cũ làm office mù im lặng; cờ legacy phía server không giúp được | High | Áp dụng một phần: header proto, hook báo lỗi ra stderr, server log, tài liệu "khởi động lại". Không giữ đường lùi token thô vì nó lại đưa token cho listener giả | phase-04 bước 2; phase-01 Files |
| 5 | Hộp thư giao nhiều nhất một lần, không có xác nhận; trang báo `đã giao` khi tin đã mất | High | Áp dụng: `queued → issued → delivered`, ack sau khi flush, trả lại hàng sau 15 s, `failed` sau 3 lần, mã `#id` | phase-04 bước 4–6 |
| 6 | Stop trả `decision:block` mà nhân vật vẫn hiện "Xong task!" | Medium | Áp dụng | phase-04 bước 5 |
| 7 | Chat tới phiên đang mở bỏ qua `underAllowedRoot`, chống gửi lặp và không để lại dấu vết | High | Áp dụng trong mô hình một người dùng: giữ `underAllowedRoot`, giới hạn 6 tin/phút, log trên trang; page token cho người dùng OS khác là rủi ro chấp nhận (không làm file token theo user) | phase-04 bước 7; plan.md |
| 8 | Quyết định xếp hộp thư hay resume dựa trên presence/PID không đáng tin; tin tới phiên đã đóng hết hạn sau 30 phút | High | Áp dụng: PID tra trong hook SessionStart, chỉ xếp hàng khi tiến trình còn sống, PID chưa biết thì sau 2 phút chuyển sang "Mở lại bằng --resume" | phase-01 bước 6; phase-04 bước 7 |
| 9 | Chạy async UserPromptSubmit/SubagentStart/SubagentStop làm sai thứ tự sự kiện, hỏng soft-stop và nhân đôi subagent | High | Áp dụng: chỉ SessionStart async (SessionEnd giữ đồng bộ sau review khi làm: `claude -p` kill hook async); thêm `ts` theo phiên, chỉ bỏ sự kiện async đến trễ | phase-01 bước 8 |
| 10 | Quét transcript nằm trong `ensureClaude`/`refreshSubagent`, timer không chạy khi không có client, ngân sách theo file, bắt đầu giữa file cắt dòng và làm sai `outDone` | High | Áp dụng: hàng đợi quét nền, ngân sách 4 MB/nhịp round-robin, `skipping`, chỉ tail cho phiên chính, buffer mảng | phase-01 bước 2–3 |
| 11 | Tiêu chí round-trip và số đo "trước" không đo được bằng những gì plan xây | Medium | Áp dụng: định nghĩa round-trip, header `X-Office-Hook-T0`, kịch bản workflow ≥ 20 agent | phase-01 bước 1; plan.md Success Criteria |
| 12 | Near-miss lưu văn bản lệnh (gồm khóa không ngoặc) vào `/debug` không có token và bị vòng 200 mục đẩy ra | Medium | Áp dụng: chỉ lưu hình dạng, danh sách riêng + `data/near-miss.jsonl`, `/debug` cần page token và che `KEY=...`, khớp token nguyên vẹn | phase-02 bước 1; phase-01 bước 1 |
| 13 | `gemini -i/--prompt-interactive` bị nhận nhầm là không tương tác | Medium | Áp dụng: thêm vào ca âm, xác nhận bằng `gemini --help` | phase-02 bước 3 |
| 14 | Mô hình sống của agy (lock biến mất) sai với máy thật; watcher có thể làm sập server; phát lại history; `display` lộ prompt | High | Áp dụng: tín hiệu tiến trình + hoạt động history/db, `watcher.on('error')`, offset lưu và bắt đầu ở EOF, nhãn cố định, timeout 30 phút | phase-03 Context, bước 3–6 |
| 15 | Nhân vật agy dùng được các hành động chỉ dành cho Claude ở server | High | Áp dụng: kiểm tra `provider === 'claude'` trong từng hàm, loại khỏi `recentSessions` | phase-03 bước 2; plan.md hợp đồng |
| 16 | Plan feature-expansion dựa vào những thứ plan này để tùy chọn hoặc không tạo (`upsertExternalSession`, script test, hook manifest, phụ thuộc phase 3) | High | Áp dụng theo hợp đồng chéo plan | phase-01 Files; phase-03; plan.md |
| 17 | Đổi `baseUrl` hoặc `token_uri` làm credential đã lưu bị gửi ra ngoài | High | Áp dụng: xóa token khi đổi `baseUrl`, bắt buộc `https:`, cố định URL Google, mở rộng `/sources/test` có sẵn | phase-05 bước 3–5 |
| 18 | Callback OAuth phản chiếu query thành XSS ở origin `127.0.0.1:4317`; `state` dùng lại được | High | Áp dụng: HTML cố định, CSP `default-src 'none'`, `state` dùng một lần gắn với PKCE | phase-05 bước 5 |
| 19 | OAuth Google hỏng sau 7 ngày ở chế độ Testing; `invalid_grant` không xử lý; `redirect_uri` cố định 4317; cache token cũ; mất tập `processed` | High | Áp dụng: tài liệu "In production", xử lý `invalid_grant`, cổng theo `PORT`, xóa cache khi ghi, nhập `processed` và chuyển khóa cursor, hàng đợi ghi kho | phase-05 bước 1–2, 5–6, 9 |
| 20 | Kho credential ở `%APPDATA%` (Roaming) và `mode: 0o600` không có tác dụng trên Windows | Medium | Áp dụng: `%LOCALAPPDATA%` + `icacls` có kiểm tra lại; DPAPI không làm theo quyết định chủ nhân | phase-05 bước 1; plan.md |

<!-- slug: office-reliability-and-independent-sources -->
