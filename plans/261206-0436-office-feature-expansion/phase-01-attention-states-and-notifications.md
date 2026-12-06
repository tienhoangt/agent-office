---
phase: 1
title: "Trạng thái cần chú ý và thông báo"
status: in-progress
priority: P1
effort: "1d"
dependencies: []
---

# Phase 1: Trạng thái cần chú ý và thông báo

## Goal

Nhìn bản đồ là biết ngay phiên nào đang chờ chủ nhân duyệt quyền, phiên nào chờ trả lời câu hỏi, phiên nào xong hoặc lỗi. Trình duyệt báo cho chủ nhân kể cả khi tab office không được mở ở trước.

## Context

- Office hiện không xử lý `Notification` hay `PermissionRequest`. Các sự kiện này rơi vào nhánh `default` của `handleEvent` (`server.js:809`), chỉ ghi log tên sự kiện. `sanitizeEvent` (`server.js:1600`) bỏ luôn `message` và `notification_type`.
- Theo tài liệu chính thức ([báo cáo research](../reports/researcher-261206-1134-claude-code-hooks.md)):
  - **`PermissionRequest`** chạy ngay khi Claude cần chủ nhân duyệt một tool. Input có `tool_name`, `tool_input`, `permission_suggestions`. Đây là tín hiệu nhanh nhất cho trạng thái "chờ duyệt".
  - **`Notification`** có `message`, `title`, `notification_type`.
    - `permission_prompt` chỉ đến sau khi hộp duyệt đã chờ khoảng 6 s.
    - `idle_prompt` đến sau khoảng 60 s phiên rảnh.
    - `elicitation_dialog` và `agent_needs_input` là lúc Claude hỏi chủ nhân.
    - Các loại `quota_auto_resume_*` báo hết hạn mức hoặc tự chạy lại.
  - Không có sự kiện riêng báo "đã duyệt xong". `PreToolUse` hoặc `PostToolUse` kế tiếp của cùng phiên cho biết phiên đã chạy tiếp.
- Office **chỉ quan sát**. Hook `PermissionRequest` không trả quyết định allow/deny, vì duyệt từ xa nằm ngoài phạm vi và rủi ro cao.

## Files

- Modify: `server.js`:
  - `sanitizeEvent`: thêm `notification_type` (tối đa 64 ký tự) và `message` (cắt còn 200 ký tự). **[Red Team]** `message` chỉ giữ trong trường riêng của server (thêm vào `PRIVATE_AGENT_FIELDS`), và trang đọc nó qua một GET cần page token. Snapshot `/state` chỉ có `attention.kind`, `since` và một nhãn ngắn như `toolDetail` hiện có;
  - `handleEvent`: thêm nhánh `PermissionRequest` và `Notification`;
  - cờ `attention` trên agent;
  - xóa cờ theo các quy tắc ở bước 2
- Modify: `hooks/send-event.cjs`: không cần sửa. **[Red Team]** `PermissionRequest` và `Notification` được đăng ký với `"async": true`. Hook async không ra được quyết định, nên an toàn hơn, và hộp duyệt quyền không phải chờ office (nếu chạy đồng bộ có thể trễ tới 3–4 s). Vì chạy async nên sự kiện có thể đến sau `PreToolUse`/`PostToolUse` của chính lượt đó. Server áp dụng quy tắc `ts` theo phiên của plan độ tin cậy, phase 1: sự kiện cũ hơn trạng thái hiện tại thì không bật lại "đang chờ duyệt". Có test cho trường hợp này.
- Modify: `public/app.js`, `public/style.css`, `public/index.html`:
  - emote và viền màu cho từng loại chú ý;
  - bộ lọc "Cần chú ý" ở sidebar;
  - đếm số phiên cần chú ý trên tiêu đề tab (`(2) AgentOffice`);
  - thông báo trình duyệt
- Create: `docs/hooks-setup.md`: thêm `PermissionRequest` và `Notification` vào danh sách hook cần đăng ký. File này do plan độ tin cậy, phase 1 tạo; phase này chỉ bổ sung.
- Create: `test/attention.test.js`

## Steps

1. **Mô hình dữ liệu.** `agent.attention` có dạng `null | { kind, since, detail }`, với `kind` là một trong:
   - `permission`: chờ duyệt quyền;
   - `question`: chờ trả lời câu hỏi (elicitation, agent_needs_input);
   - `idle`: rảnh lâu;
   - `quota`: báo hết hạn mức hoặc tự chạy lại;
   - `error`: tool lỗi, hoặc subagent kết thúc với lỗi.
   `detail` là `toolDetail(tool_name, tool_input)` hoặc `short(message, 80)`, không bao giờ là nội dung đầy đủ của lệnh.
2. **Ánh xạ sự kiện:**
   - `PermissionRequest` → `permission`, gán cho subagent nếu có `agent_id`, ngược lại cho điều phối.
   - `Notification`: `permission_prompt` → `permission` (nếu đã có thì giữ nguyên); `elicitation_*` và `agent_needs_input` → `question`; `idle_prompt` → `idle`; `quota_*` → `quota`; các loại khác chỉ ghi log.
   - **[Red Team]** `PreToolUse` chạy **trước** `PermissionRequest`, nên không dùng `PreToolUse` để xóa cờ. Cờ `permission` hoặc `question` được xóa khi có bất kỳ sự kiện nào khác của cùng agent: `PostToolUse` hoặc `PostToolUseFailure` (đã duyệt hoặc bị từ chối), `PreToolUse` của tool **kế tiếp**, `Stop` (Esc hoặc từ chối kết thúc lượt), `UserPromptSubmit`, `SubagentStop` hoặc `SessionEnd`. Như vậy một tool đã duyệt mà chạy lâu vẫn hiện "chờ duyệt" cho tới khi tool đó xong. Lúc này trang đổi nhãn thành "đã duyệt?" sau 10 s, vì không có sự kiện nào báo "vừa duyệt xong".
   - Cờ `idle` bị xóa khi có `UserPromptSubmit`, hoặc bất kỳ sự kiện nào khác của phiên.
   - `PostToolUseFailure` và `setStatus(…, error=true)` đã có sẵn. Thêm `attention: error` để thông báo, và xóa cờ này sau 2 phút hoặc khi có sự kiện mới.
3. **Hiển thị trên bản đồ:**
   - `permission`: emote `exclamation`, nhấp nháy, viền đỏ cam;
   - `question`: emote `idea`;
   - `idle`: `sleeps`;
   - `quota`: `cloud`.
   Thẻ agent ở sidebar hiện chip "Chờ duyệt: Bash git push" cùng thời gian chờ.
4. **Thông báo trình duyệt:**
   - Nút "Bật thông báo" gọi `Notification.requestPermission()` và lưu lựa chọn vào `localStorage`.
   - Gửi thông báo khi một agent chuyển **sang** `permission`, `question` hoặc `error`, và khi một điều phối chuyển sang `done`. Mỗi phiên tối đa 1 thông báo mỗi 30 s.
   - Bấm vào thông báo thì focus tab và chọn đúng agent đó.
   - **[Red Team]** Chống trùng khi mở nhiều tab bằng thuộc tính `tag` của Notification (`${agentId}:${kind}:${since}`): trình duyệt tự thay thông báo cùng tag. Không cần chọn tab leader.
   - Mặc định nội dung thông báo là chung chung ("P2 · tên phiên đang chờ duyệt"), không chứa lệnh, vì thông báo còn hiện ở Notification Center và màn hình khóa.
5. **Tiêu đề tab** hiện số phiên cần chú ý. **[Red Team]** Đã bỏ badge trên favicon và âm thanh, vì hai thứ này nằm ngoài yêu cầu.

## Verification

- `node --test test/attention.test.js`. Phải phủ:
  - `PermissionRequest` gán `permission`; `PreToolUse` của **cùng** tool không xóa cờ; `PostToolUse` hoặc `Stop` thì xóa cờ;
  - snapshot không chứa `message`;
  - `Notification` với từng `notification_type` cho đúng `kind`;
  - `permission_prompt` đến sau `PermissionRequest` không tạo thông báo thứ hai;
  - `message` dài bị cắt còn 200 ký tự.
- `scripts/simulate-events.cjs` có thêm kịch bản chờ duyệt. Trên instance 4394: emote hiện đúng, thông báo trình duyệt hiện một lần, mở hai tab vẫn chỉ có một thông báo.
- Máy thật: chạy một lệnh cần duyệt, office hiện "chờ duyệt" trong ≤ 1 s. Duyệt xong thì cờ mất.

## Risk / Rollback

- Rủi ro: nếu hook `PermissionRequest` in ra bất cứ gì thì Claude Code có thể coi đó là quyết định. `send-event.cjs` hiện chỉ in khi có `continue:false`, và `continue:false` an toàn với `PermissionRequest` vì sự kiện này không nằm trong `STOPPABLE_EVENTS` (`server.js:830`). **[Red Team]** Hook được đăng ký async, nên output của nó cũng bị bỏ qua. Có test khẳng định hook không in gì cho sự kiện này.
- Rollback: bỏ đăng ký hai hook. Office quay về hành vi cũ.

## Kết quả khi làm (2026-12-06)

Đã làm đủ phạm vi, gồm các mục **[Red Team]**. Chỉ còn hai việc phải có người bấm trên máy thật (cuối mục này).

**Đã làm**

- `lib/attention.js` (mới) giữ quy tắc thuần:
  - ánh xạ `notification_type` sang `kind`;
  - `toolKey` nhận diện lần gọi tool bằng tên tool cộng nhãn ngắn, vì `PermissionRequest` không có `tool_use_id`;
  - `endsAttention` quyết định sự kiện nào tắt cờ. `PreToolUse` của chính lần gọi đó không tắt cờ.
- `server.js`:
  - `agent.attention = { kind, since, detail, detailKey, detailArgs }` nằm trong snapshot. `attentionMessage` (message của Notification, cắt còn 200 ký tự) và `attentionCall` nằm trong `PRIVATE_AGENT_FIELDS`;
  - `GET /session/attention?id=` cần page token;
  - `sanitizeEvent` giữ thêm `notification_type` (≤ 64 ký tự), `message` (≤ 200 ký tự) và `is_interrupt`;
  - thêm nhánh `PermissionRequest` và `Notification`. `permission_prompt` giữ nguyên cờ đã có, cùng `since`, nên không có thông báo thứ hai;
  - cờ lỗi bật khi tool lỗi, khi subagent hoặc lần gọi gemini/agy kết thúc với lỗi. Cờ tắt khi có sự kiện mới, hoặc sau 2 phút (`CLAUDE_OFFICE_ERROR_ATTENTION_MS`);
  - `Stop` của điều phối tắt cờ của chính nó và của các subagent foreground.
- Sự kiện async đến muộn: `PermissionRequest` và `Notification` được so `ts` với sự kiện mới nhất **của chính agent đó** (`eventTs`), không so với cả phiên. Nhờ vậy, sự kiện mới hơn của một subagent chạy song song không làm rơi báo cáo của điều phối, và ngược lại.
- `lib/hook-manifest.js`: thêm `PermissionRequest` và `Notification`, đều `async: true`, kèm giải thích ở đầu file.
- Trang:
  - `public/attention.js` (mới, thuần) đếm số phiên cần chú ý cho tiêu đề tab, chọn thông báo cần gửi (tag `${agentId}:${kind}:${since}`, mỗi phiên tối đa 1 thông báo / 30 s), và đổi nhãn thành "Đã duyệt?" sau 10 s;
  - `public/app.js`:
    - emote và viền: chờ duyệt dùng `exclamation` nhấp nháy, viền đỏ cam; câu hỏi dùng `idea`, rảnh lâu dùng `sleeps`, hạn mức dùng `cloud`;
    - chip "Chờ duyệt · Bash: git push · 12s" trên thẻ sidebar, nút lọc "Cần chú ý (n)";
    - thẻ "Cần chú ý" ở panel chi tiết, đọc message bằng page token;
    - tiêu đề tab `(n) AgentOffice`;
    - nút "Bật thông báo"; bấm vào thông báo thì focus tab và chọn đúng agent;
  - `public/index.html`, `public/style.css`;
  - 24 khóa mới trong cả ba file `public/locales/*.js`.
- `scripts/simulate-events.cjs attention` (`npm run demo -- attention`): kịch bản chờ duyệt (kèm nhắc lại sau 6 s), câu hỏi, tool lỗi, rảnh lâu.
- Tài liệu: `docs/hooks-setup.md` có mục mới "Chờ duyệt quyền, câu hỏi và thông báo"; `README.md` thêm tính năng, biến môi trường và ghi chú bảo mật.

**Kiểm tra**

- `test/attention.test.js`: 15 test, phủ đủ các mục ở phần Verification, cùng các trường hợp sau:
  - sự kiện muộn;
  - subagent chạy song song;
  - từ chối quyền hoặc bấm Esc không bật cờ lỗi;
  - cờ lỗi hết hạn;
  - hook thật không in gì cho `PermissionRequest`/`Notification` dù đang có lệnh dừng mềm.
- `OFFICE_TEST_PORT=4420 npm test`: 92/92 qua.
- Chạy kịch bản `attention` trên server thử ở cổng 4420: cờ hiện đúng, `since` của Alpha giữ nguyên sau lời nhắc 6 s, `/state` không chứa message.
- Chrome headless (`/?snapshot`, cả ba ngôn ngữ): tiêu đề `(3) AgentOffice`, chip, nút lọc, nút thông báo và `data-attn` đều đúng.
- Máy thật: chạy `claude -p --settings <file tạm> --setting-sources project --permission-mode manual` với lệnh `git init` cần duyệt. Kết quả:
  - `PermissionRequest` tới server 200 ms sau `PreToolUse`;
  - hook không in gì;
  - cờ tắt ở `Stop`;
  - payload thật có `session_id, transcript_path, cwd, prompt_id, permission_mode, effort, hook_event_name, tool_name, tool_input, permission_suggestions` và không có `tool_use_id`.

**Quyết định**

- `elicitation_complete` và `elicitation_response` không bật cờ "question"; chúng tắt cờ đó. Các loại khác chỉ ghi log.
- Snapshot không có `short(message, 80)`. Red team yêu cầu message chỉ ở server, nên cờ từ Notification không có `detail`, và trang đọc message qua GET cần token.
- Cờ `quota` tắt theo quy tắc của `idle`: phiên có sự kiện mới là đã chạy tiếp.
- `PostToolUseFailure` ngay sau một cờ chờ duyệt được coi là bị từ chối, nên không bật cờ lỗi. `is_interrupt` (Esc) cũng không bật cờ lỗi.
- Trang không thông báo cho những gì đã có cờ lúc mở trang hoặc lúc kết nối lại; chỉ thông báo khi có chuyển trạng thái mới.
- Tiêu đề tab đếm mọi loại cờ, kể cả rảnh lâu và hạn mức. Chỉ chờ duyệt, chờ trả lời, lỗi và xong việc mới gửi thông báo trình duyệt.

**Còn lại trên máy thật (cần người bấm)**

- Popup thông báo thật của Windows/trình duyệt: bấm "Bật thông báo", cho phép, chạy `npm run demo -- attention` (hoặc một phiên thật). Kiểm tra:
  - thông báo hiện một lần;
  - mở hai tab vẫn chỉ có một thông báo;
  - bấm vào thông báo thì chọn đúng agent.
- Phiên Claude tương tác: chạy một lệnh cần duyệt, bấm duyệt, và xem cờ "Chờ duyệt" tắt khi tool chạy xong. `claude -p` tự từ chối nên không thử được bước duyệt.
