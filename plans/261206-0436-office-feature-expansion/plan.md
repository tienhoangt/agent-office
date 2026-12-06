---
title: "AgentOffice: 6 chức năng mở rộng"
description: "Gắn task vào phiên có sẵn, trạng thái cần chú ý và thông báo, lịch sử bền, thống kê chi phí, tìm kiếm, provider Codex (hoãn), gom nhiều máy"
status: in-progress
priority: P1
effort: "13.5-14.5d"
tags: [agentoffice, notifications, history, usage, search, codex, multi-machine]
created: 2026-12-06
---

# AgentOffice: 6 chức năng mở rộng

## Overview

Sáu chức năng chủ nhân chọn ngày 2026-12-06. Plan làm ở chế độ `--hard`, gồm research (2 báo cáo), scout code, red team (4 reviewer) và validate.

- Research:
  - [hook Claude Code](../reports/researcher-261206-1134-claude-code-hooks.md)
  - [Codex CLI và ccusage](../reports/researcher-261206-1134-codex-ccusage.md)
- Red team:
  - [bảo mật](../reports/red-team-261206-1134-security.md)
  - [lỗi vận hành](../reports/red-team-261206-1134-failure-modes.md)
  - [giả định](../reports/red-team-261206-1134-assumptions.md)
  - [phạm vi](../reports/red-team-261206-1134-scope.md)
- Plan liên quan: [độ tin cậy và nguồn độc lập](../261206-0414-office-reliability-and-independent-sources/plan.md) (phải làm trước), [tùy biến giao diện](../261206-0428-office-appearance-customization/plan.md)

## Quyết định của chủ nhân (2026-12-06)

- Làm cả 6 chức năng. Riêng **Codex (phase 5) hoãn**, vì chủ nhân chưa dùng Codex. Phase này chỉ bắt đầu khi có một máy đã cài Codex.
- Lịch sử giữ **30 ngày**.
- Nhiều máy nối qua **tunnel** (SSH `-L` hoặc Tailscale). Phiên ở máy khác chỉ **xem, chat và dừng mềm**.
- Khóa máy: **lưu khóa gốc, chỉ user đọc được** (chữ ký HMAC hai chiều cần khóa gốc).
- Phiên chỉ tìm thấy qua chỉ mục được **mở lại khi transcript không thay đổi trong 10 phút**; nếu không thì chỉ xem chat.
- **Bổ sung:** task (Jira, Google Chat, …) gắn được vào phiên đang chạy hoặc phiên cũ, ở chế độ **chỉ theo dõi** (việc đang làm ở phiên đó, task đồng bộ về sau). Không mở phiên, không gửi prompt. Xem phase 7.
- Task đã gắn mà được đánh dấu "Hoàn thành" **chưa** ghi ngược trạng thái về Jira hay Chat. Bỏ gắn thì task quay về trạng thái trước khi gắn.
- **Setup lần đầu** có ba dạng: wizard, lệnh `npm run setup`/`doctor`, và `docs/agent-setup.md` kèm các file trỏ `AGENTS.md`/`CLAUDE.md`/`GEMINI.md`. Hướng dẫn **trung lập với agent**, để Claude, Codex, agy và agent khác cùng làm theo được. Hook được tự ghi vào settings sau khi chủ nhân xác nhận. Tự khởi động server khi đăng nhập Windows là tùy chọn. Xem phase 8.
- Áp dụng cả 15 phát hiện của red team. Bỏ cảnh báo ngân sách, âm thanh và badge favicon, vì nằm ngoài yêu cầu.

## Phases

| # | Phase | Status |
|---|-------|--------|
| 1 | [Trạng thái cần chú ý và thông báo](./phase-01-attention-states-and-notifications.md) | Pending |
| 2 | [Giữ lịch sử qua khởi động lại và dòng thời gian phiên](./phase-02-persistent-history-and-timeline.md) | Pending |
| 3 | [Thống kê chi phí và token theo dự án, theo ngày](./phase-03-cost-and-usage-analytics.md) | Pending |
| 4 | [Tìm kiếm phiên và nội dung chat](./phase-04-session-and-transcript-search.md) | Pending |
| 5 | [Thêm Codex CLI làm provider](./phase-05-codex-cli-provider.md) | Pending (hoãn) |
| 6 | [Gom nhiều máy vào một office](./phase-06-multi-machine-office.md) | Pending |
| 7 | [Gắn task vào phiên có sẵn để theo dõi](./phase-07-link-tasks-to-existing-sessions.md) | Pending |
| 8 | [Setup lần đầu: wizard, lệnh doctor và hướng dẫn cho agent](./phase-08-first-run-setup-and-agent-guide.md) | Pending |

## Thứ tự và phụ thuộc

1. **Làm trước:** plan độ tin cậy, gồm
   - phase 1: bỏ lag; tạo `/debug/perf`, thư mục `test/` và script test; **[Red Team]** tạo `lib/hook-manifest.js` (danh sách sự kiện, cờ `async`, provider) và `docs/hooks-setup.md`;
   - phase 4: xác thực HMAC hai chiều, hộp thư hoặc socket nhận tin.
2. Phase 1, rồi phase 2. Bước 6 của phase 2 (`sessionKey`, các trường `provider`/`machine`) là nền cho phase 4, 5 và 6.
3. Phase 4 sau phase 2. Phase 3 sau phase 2, và sau phase 4 nếu muốn có tên dự án thật.
4. Phase 7 sau phase 2, vì cần `sessionKey` và danh sách phiên đã rời lấy từ history. Có chỉ mục của phase 4 thì chọn được thêm phiên cũ hơn.
5. Phase 8 sau phase 1, vì danh sách hook cần có `PermissionRequest` và `Notification`. Có thể làm sớm ngay sau phase 1, vì phase này giúp setup máy office thật cho các phase sau.
   - **[Red Team] Hợp đồng chéo plan:** `lib/hook-manifest.js`, script `test` trong `package.json` và `docs/hooks-setup.md` đều do plan độ tin cậy, phase 1 tạo. Phase 8 chỉ mở rộng manifest (thêm `hookCommand()` và hàm nhận diện hook office), không tạo lại và không đổi danh sách sự kiện; chỉ thêm script `setup`/`doctor`; chỉ sửa `docs/hooks-setup.md` đã có.
   - **[Red Team]** Phase 8 tự thêm `server.on('error')` (thoát khi không listen được), nên **không** phụ thuộc phase 6. Phase nào làm sau (phase 6, bước 3) dùng lại handler đã có, không thêm handler thứ hai.
6. Phase 6 sau phase 1, phase 2 và HMAC của plan độ tin cậy.
7. Phase 5: hoãn. Khi làm thì cần phase 1 và phase 2.

Các phase đều sửa `server.js` và `public/app.js`, nên làm tuần tự, không chạy song song.

## Ràng buộc

- Không thêm dependency npm. Biểu đồ dùng SVG tự viết, tìm kiếm dùng `worker_threads`.
- Không đưa thêm I/O đồng bộ vào đường đi của hook. Mọi ghi đĩa mới đều gom theo lô và có xử lý lỗi.
- Nội dung nhạy cảm không vào `/state`, `/events` hay `/debug`, và cần page token khi đọc. Nội dung nhạy cảm gồm: chat, kết quả tìm kiếm, message của Notification, khóa máy, token của socket nhận tin, raw payload.
- **[Red Team] Mọi chuỗi từ bên ngoài** (tên và `cwd` của máy khác, tên dự án của ccusage, alias, kết quả tìm kiếm, message của Notification) chỉ được gán qua `textContent`, hoặc qua DOM/SVG tạo bằng `createElement(NS)`. Không đưa vào template `innerHTML`.
- Office chỉ quan sát quyền: không trả allow/deny cho `PermissionRequest`. Hook này chạy async.
- Phiên không phải `claude@local` không bao giờ được kill, mở lại hay đọc file theo đường dẫn đến từ payload.

## Success Criteria

- [ ] Chờ duyệt quyền hiện trên bản đồ trong ≤ 1 s, và cờ tắt sau `PostToolUse`, `Stop` hoặc tool kế tiếp. Có thông báo trình duyệt, nội dung chung chung, mở nhiều tab không bị trùng.
- [ ] Khởi động lại server không mất điều phối, phòng ban, log hay dòng thời gian; id log không bị trùng; file history cũ hơn 30 ngày tự bị xóa.
- [ ] Cùng một `session_id` ở hai máy, hoặc ở hai provider, là hai agent riêng.
- [ ] Trang chi phí hiện 30 ngày theo dự án và theo model trong ≤ 1 s nhờ cache. Block 5 giờ vẫn cập nhật mỗi 60 s trong lúc báo cáo chạy.
- [ ] Tìm nội dung trên 60 MB transcript tổng hợp mất < 3 s, và event loop p99 < 100 ms trong lúc tìm.
- [ ] Phiên ở máy thứ hai (qua `ssh -L`) hiện kèm nhãn máy; chat và dừng mềm chạy được; Kill và Mở lại bị chặn ở server; khóa đã thu hồi bị từ chối; listener tailnet chỉ trả lời `/event`.
- [ ] (Khi Codex không còn bị hoãn) Phiên Codex hiện trên bản đồ, dừng mềm chặn được tool kế tiếp, chat chạy được.
- [ ] Task từ Jira hoặc Chat gắn được vào một phiên đang chạy hoặc đã rời, mà không mở phiên hay gửi prompt. Lần đồng bộ sau cập nhật tiêu đề và mô tả. Nhật ký có cả phần việc phiên đã làm trước khi gắn.
- [ ] Máy mới chạy được office qua wizard, qua `npm run setup`, hoặc qua một agent (Claude, agy; Codex khi có) đọc hướng dẫn trong repo. `doctor --json` trả `ok: true`. Hook của người dùng trong `settings.json` không bị đổi.
- [ ] `node --test test/` qua hết.

## Red Team Review

### Session — 2026-12-06
**Findings:** 15 sau khi gộp từ 38 phát hiện gốc (15 nhận, 0 từ chối)
**Severity breakdown:** 3 Critical, 8 High, 4 Medium

| # | Finding | Severity | Disposition | Applied To |
|---|---------|----------|-------------|------------|
| 1 | Server chỉ giữ hash của khóa máy thì không kiểm tra hay ký được HMAC | Critical | Accept (lưu khóa gốc, có ACL) | Phase 6 |
| 2 | Id phiên chỉ có tiền tố ở điều phối; subagent, `removeSession`, tasks và page vẫn dùng id thô | Critical | Accept | Phase 2 (bước 6), 5, 6 |
| 3 | Phiên ở máy khác đụng được tới transcript, PID và lệnh mở lại phiên cục bộ | Critical | Accept | Phase 6 (bước 4) |
| 4 | Lệnh SSH `-R` ngược chiều; header `Host` sai khi đổi cổng; listen lỗi mà không thoát | High | Accept | Phase 6 |
| 5 | Listener tailnet mâu thuẫn với `LOCAL_HOSTS`; dải CGNAT; khóa lọt vào lịch sử shell; thiếu `TOKEN_PAGES` | High | Accept | Phase 6 |
| 6 | Codex bỏ qua `continue:false` trên sự kiện tool, nên trang báo đã dừng mà phiên vẫn chạy | High | Accept | Phase 5 |
| 7 | Cờ "chờ duyệt" xóa theo `PreToolUse` (đến trước) và không xóa khi `Stop` | High | Accept | Phase 1 |
| 8 | Message, lệnh và raw payload lọt vào `/state`, `/debug` và thông báo hệ điều hành | High | Accept | Phase 1, 5 |
| 9 | Chuỗi bên ngoài mới (cwd từ xa, tên dự án, alias) có thể gây XSS, dẫn tới lộ page token và chạy tiến trình | High | Accept | plan.md, phase 3, 6 |
| 10 | Hàng đợi ccusage chung làm nghẽn số liệu live; "ghim 20.1" sai vì code vẫn fallback sang `npx` | High | Accept | Phase 3 |
| 11 | Chỉ mục đọc `cwd` ở dòng 1 (thực tế ở khoảng dòng 7); dữ liệu test 63 MB không tồn tại; mở lại phiên chỉ có trong chỉ mục; worker dùng chung | High | Accept (quyết định của chủ nhân về điều kiện mở lại) | Phase 4 |
| 12 | History thiếu `cwd`/`transcript`/`kind`; stream không xử lý lỗi; `seq` trùng; khôi phục sau khi `listen` | High | Accept | Phase 2 |
| 13 | Ngân sách, alias ở hai nơi, `attention` gắn vào thẻ chi phí: ngoài yêu cầu | Medium | Accept (bỏ) | Phase 3 |
| 14 | Chọn tab leader, âm thanh, favicon: thừa | Medium | Accept (dùng `tag`, bỏ phần thừa) | Phase 1 |
| 15 | Phụ thuộc thiếu: phase 3 → 2/4, phase 6 → 2, nền test và `/debug/perf` từ plan độ tin cậy, máy có Codex | Medium | Accept | plan.md, phase 3, 5, 6 |

### Session 2 (phase 7) — 2026-12-06
**Findings:** 10 sau khi gộp từ 14 phát hiện gốc của 2 reviewer (10 nhận, 0 từ chối)
**Severity breakdown:** 3 Critical, 4 High, 3 Medium

| # | Finding | Severity | Disposition | Applied To |
|---|---------|----------|-------------|------------|
| 1 | Đổi tên và đổi phòng tác động lên phiên đang được theo dõi | Critical | Accept (tách phiên sở hữu và phiên theo dõi) | Phase 7, bước 2 |
| 2 | `check()` gỡ mọi liên kết sau 5 s | Critical | Accept | Phase 7, bước 6 |
| 3 | Đồng bộ lại bị chặn bởi danh sách đã thấy của `pushTask` | Critical | Accept (dấu vân tay nội dung) | Phase 7, bước 7 |
| 4 | Prompt độc chèn qua nguồn ngoài trong lúc gắn, rồi bị gửi đi sau khi bỏ gắn | High | Accept (task đã gắn không đổi prompt) | Phase 7, bước 7 |
| 5 | Dispatch và gắn chỉ loại trừ nhau ở giao diện | High | Accept | Phase 7, bước 3, 5 |
| 6 | Nhật ký chạy không có phần việc trước khi gắn, và đọc lịch sử không giới hạn | High | Accept | Phase 7, bước 8 |
| 7 | Danh sách phiên có thể lọt vào `/state`; gợi ý dựa trên tiêu đề do nguồn ngoài kiểm soát | High | Accept | Phase 7, bước 9 |
| 8 | Máy khác báo giả "rảnh" để dụ bấm Hoàn thành | Medium | Accept | Phase 7, bước 10 |
| 9 | Chưa rõ trạng thái khi bỏ gắn và khi task đã Hoàn thành | Medium | Accept (quyết định của chủ nhân: quay về trạng thái trước) | Phase 7, bước 1, 4 |
| 10 | Phần rollback ghi sai: bản cũ sẽ xóa liên kết | Medium | Accept (sao lưu trước khi triển khai) | Phase 7, Risk |

### Session 3 (phase 8) — 2026-12-06
**Findings:** 13 sau khi gộp từ 15 phát hiện gốc của 2 reviewer ([bảo mật](../reports/red-team-261206-1206-phase8-security.md), [lỗi vận hành](../reports/red-team-261206-1206-phase8-failure-modes.md)); 13 nhận, 0 từ chối cả finding. Hai ý phụ không áp dụng: rủi ro `N:` là ổ mạng (đã kiểm là ổ cục bộ, chỉ giữ cảnh báo cho máy khác), và bước "`config confirm`" cho roots (chủ nhân chọn giới hạn roots từ trang thay thế).
**Severity breakdown:** 2 Critical, 7 High, 4 Medium

| # | Finding | Severity | Disposition | Applied To |
|---|---------|----------|-------------|------------|
| 1 | Page action đặt được `claudeExe`/`ccusageCli`/`roots`, nên page token bị lộ thành chạy chương trình tùy ý, lặp lại và tồn tại qua khởi động lại | Critical | Accept (hai key chỉ đặt qua CLI, kiểm basename `claude.exe` và gói ccusage thật; roots từ trang bị giới hạn) | Phase 8, bước 4, 6 |
| 2 | Doctor báo đạt trong khi hook không bao giờ chạy: roundtrip không chạy lệnh thật, không có xác nhận đã nhận, chỉ đọc một file settings, bỏ qua `disableAllHooks`/`allowManagedHooksOnly` | Critical | Accept (đọc mọi lớp settings, chạy đúng lệnh đã đăng ký, server xác nhận theo `probe_id`) | Phase 8, bước 2, 3 |
| 3 | Đồng ý trước khi ghi settings chỉ là lời dặn; agent tự thêm `--yes`; `next` trả chuỗi shell | High | Accept (mã duyệt một lần từ wizard hoặc TTY; `argv` dạng mảng) | Phase 8, bước 6, 7, 9 |
| 4 | Tiến trình lạ trên 4317 qua được doctor và nhận hook token cùng mọi prompt | High | Accept (whoami và probe dùng nonce + HMAC với hook token) | Phase 8, bước 2 |
| 5 | Nhận diện hook office bằng chuỗi con, sửa hoặc gỡ nhầm hook của tool khác; nhóm hook dùng chung chưa xử lý | High | Accept (khớp đúng lệnh đã cài, ghi nhận ở `data/installed-hooks.json`, sửa ở mức entry) | Phase 8, bước 1, 3 |
| 6 | Ghi settings bị race với Claude Code; `EPERM` khi rename; vòng xoay đẩy mất bản sao lưu gốc | High | Accept (so hash ngay trước rename, thử lại, giữ bản gốc mãi mãi, CLI cũng dùng `planHash`) | Phase 8, bước 3 |
| 7 | Autostart: PID của `wscript`, `server stop` kill nhầm, không log, phụ thuộc phase 6, không chạy khi dùng pin, tên task cố định, doctor báo đạt sai | High | Accept (server tự ghi PID, `stop` xác minh danh tính và command line, log vào `data/logs/`, tự thêm `server.on('error')`, tên task có hash repo) | Phase 8, bước 5; plan.md mục thứ tự |
| 8 | Chuyển hướng lần đầu khóa người dùng khi có mục bắt buộc hợp lệ mà không đạt; doctor chạy ở mỗi lần tải `/` | High | Accept (chuyển hướng một lần, có "Bỏ qua", `declined`, doctor cache) | Phase 8, bước 2, 4, 6 |
| 9 | Vòng `next` không dừng, `done` không rõ, có thể cài npm global không hỏi | High | Accept (bộ đếm trong `data/setup-state.json`, trạng thái `blocked`, `gating`, mã thoát 3 ứng với `needsHuman`) | Phase 8, bước 9 |
| 10 | `hookCommand()` dùng `node` trần và đường dẫn có thể chứa ký tự shell | Medium | Accept (`process.execPath` tuyệt đối trong ngoặc kép; từ chối repo có ký tự đặc biệt) | Phase 8, bước 1 |
| 11 | Danh sách thay đổi và bản sao lưu có thể lộ secret trong settings | Medium | Accept (output chỉ có entry office; test với API key giả; sao lưu `0o600`) | Phase 8, bước 3 |
| 12 | Sai sự thật với code và plan khác: `docs/` chưa có, `hook-manifest.js` và script `test` do plan độ tin cậy tạo | Medium | Accept | Phase 8, Files; plan.md mục thứ tự |
| 13 | Kiểm chứng bằng agent không chạy được như viết (HOME tạm mất đăng nhập, probe lọt sang office thật); thư mục agy chưa đúng; ba file trỏ lặp quy tắc | Medium | Accept (HOME thật + settings tạm + `CLAUDE_OFFICE_URL`; quy tắc chỉ ở `docs/agent-setup.md`) | Phase 8, bước 2, 9, Verification |

**Whole-plan sweep:**
- Các phụ thuộc trong frontmatter khớp với mục "Thứ tự và phụ thuộc".
- Định danh phiên chỉ được định nghĩa ở một nơi (phase 2, bước 6); phase 5 và 6 tham chiếu tới đó.
- Không còn nhắc tới ngân sách, âm thanh hay favicon.
- Các success criteria đã khớp với các sửa đổi.
- Phase 5 được đánh dấu hoãn ở cả plan.md và file phase.

## Câu hỏi còn mở

Không còn câu hỏi chặn việc triển khai.

<!-- slug: office-feature-expansion -->
