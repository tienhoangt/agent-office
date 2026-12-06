# Báo cáo: phase 1 của plan mở rộng: trạng thái cần chú ý và thông báo

Plan: [phase-01](../261206-0436-office-feature-expansion/phase-01-attention-states-and-notifications.md). Trạng thái: `in-progress`. Code đã xong và đã kiểm tra; chỉ còn hai việc cần người bấm trên máy thật.

## Thay đổi

- `lib/attention.js` (mới): quy tắc thuần, gồm ánh xạ `notification_type` sang `kind`, cách nhận diện lần gọi tool, và sự kiện nào tắt cờ.
- `server.js`:
  - cờ `agent.attention` trong snapshot;
  - message của Notification (≤ 200 ký tự) chỉ nằm ở server, đọc qua `GET /session/attention`, cần page token;
  - thêm nhánh `PermissionRequest` và `Notification`;
  - cờ lỗi tự tắt sau 2 phút;
  - sự kiện async được so `ts` với sự kiện mới nhất của chính agent đó.
- `lib/hook-manifest.js`: thêm `PermissionRequest` và `Notification`, đều `async: true`.
- Trang:
  - `public/attention.js` (mới, thuần): đếm số phiên cho tiêu đề tab, chọn thông báo có `tag` chống trùng, giới hạn 30 s mỗi phiên;
  - `public/app.js`, `index.html`, `style.css`: emote và viền, nút lọc "Cần chú ý", chip thời gian chờ, thẻ chi tiết, nút "Bật thông báo", tiêu đề `(n) AgentOffice`;
  - 24 khóa mới ở cả ba file locale.
- `scripts/simulate-events.cjs attention`; `docs/hooks-setup.md`; `README.md`.
- `test/attention.test.js` (mới, 15 test).

## Kiểm tra

- `node --check` qua trên mọi file JS đã sửa.
- `node --test test/attention.test.js`: 15/15 qua.
- `OFFICE_TEST_PORT=4420 npm test`: 92/92 qua.
- Kịch bản `attention` trên server thử ở cổng 4420: cờ hiện và tắt đúng; lời nhắc sau 6 s không đổi `since`; message không lọt vào `/state`.
- Chrome headless, trang `/?snapshot`, cả ba ngôn ngữ: tiêu đề `(3) AgentOffice`, chip, nút và `data-attn` đều đúng, không lỗi JS.
- Máy thật: chạy `claude -p` (v2.1.337) với `--settings` tạm trỏ hook về cổng 4420 (qua wrapper đặt HOME tạm) và `--setting-sources project`. Không đụng `~/.claude/settings.json`, file tạm đã xóa. Kết quả:
  - `PermissionRequest` tới server 200 ms sau `PreToolUse`;
  - hook in 0 byte;
  - cờ tắt ở `Stop`.

## Quyết định

- `elicitation_complete` và `elicitation_response` tắt cờ "question", không bật cờ.
- Cờ đến từ Notification không có `detail` trong snapshot, vì red team yêu cầu message chỉ nằm ở server.
- `PostToolUseFailure` ngay sau một cờ chờ duyệt được coi là bị từ chối, nên không bật cờ lỗi. Esc (`is_interrupt`) cũng vậy.
- Cờ `quota` tắt theo quy tắc của `idle`.
- Mở trang hoặc kết nối lại không gửi thông báo cho cờ đã có từ trước.
- Tiêu đề tab đếm mọi loại cờ.

## Còn lại trên máy thật

- Popup thông báo thật của Windows/trình duyệt. Chạy `npm run demo -- attention`, rồi kiểm tra:
  - thông báo hiện một lần;
  - mở hai tab vẫn chỉ có một thông báo;
  - bấm vào thông báo thì chọn đúng agent.
- Phiên Claude tương tác: bấm duyệt một lệnh, và xem cờ tắt khi tool chạy xong. `claude -p` tự từ chối nên không thử được bước này.

## Lưu ý

- Hook trong `~/.claude/settings.json` của chủ nhân chưa có hai sự kiện mới. Cần gộp lại khối do `node lib/hook-manifest.js` in ra, rồi khởi động lại server.
- Hook `PermissionRequest` không có `tool_use_id`, nên lần gọi được nhận diện bằng tên tool cộng nhãn ngắn. Hai lần gọi song song cùng tên và cùng nhãn sẽ không phân biệt được. Với cách Claude Code chạy tool cần duyệt (tuần tự) thì trường hợp này hiếm.
