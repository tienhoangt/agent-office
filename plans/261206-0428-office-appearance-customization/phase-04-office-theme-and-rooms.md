---
phase: 4
title: "Theme văn phòng, tên và màu phòng ban"
status: todo
priority: P2
effort: "1.5-2d"
dependencies: [1, 2, 3]
---

# Phase 4: Theme văn phòng, tên và màu phòng ban

## Goal

Đổi được màu giao diện, bàn ghế và đồ đạc, sàn, bộ emote, cùng tên và màu của 6 phòng ban và hội trường. Mọi chỗ hiển thị tên phòng đều dùng tên mới, **[Red Team]** và màu phòng đổi được cả nền phòng trên bản đồ lẫn chấm màu trong sidebar, không chỉ vòng màu của người.

## Context

- **[Red Team] Màu phòng trên bản đồ không đến từ `DEPT_HUES`.** Nền phòng và chấm màu trong danh sách phòng lấy từ hằng client `ROOM_COLORS` và `HALL_COLOR` (`public/app.js:14-15`, dùng ở `:247`, `:282`, `:635`, `:638`). `DEPT_HUES` (`server.js:41`) chỉ đặt `c.hue` của điều phối khi vào phòng (`server.js:318-320`), tức vòng màu `--c` của người (`public/app.js:528`). Subagent chép `parent.hue` một lần khi ngồi (`server.js:337`). `capacity.hues` (`server.js:1469`) không có trang nào đọc.
- **[Red Team] Các phòng được dựng một lần lúc tải script** (`public/app.js:244-292`), nên đổi tên hoặc màu cần một đường render mới.
- **[Red Team] Hai chỗ `innerHTML` mà phase này phải sửa:** tiêu đề phòng ban dựng bằng template qua `box()` (`public/app.js:216-223`, `:281`), và chấm màu trong sidebar nội suy `${r.color}` vào thuộc tính `style` (`public/app.js:649`). Trang chứa page token trong `<meta name="office-token">` (`server.js:1524-1525`), token này mở được `/session/new`. Vì vậy chuỗi tên hoặc màu từ một gói nhập độc hại mà lọt vào `innerHTML` là chuỗi tấn công XSS → token → chạy tiến trình.
- **[Red Team] Đèn bàn dev** dựa vào `<use>`: `setSeatOn` gọi `el.querySelector('use').setAttribute(...)` (`public/app.js:236-240`); `sym()` luôn sinh `<svg><use>` theo bảng `VIEWBOX` (`public/app.js:227-232`).
- **[Red Team] Danh sách chỗ ghép tên phòng** (grep `P\$\{` và `Hội trường` trong `server.js`, `lib/*.js`, `public/*.js`):
  - `server.js:395` (log "Chuyển sang …");
  - `lib/tasks.js:37` (`roomLabel`, hàm cấp module, không có `ctx`); `lib/sources.js:794` (`routeLabel`);
  - `public/app.js:117, 119, 121, 246, 281, 627, 635, 742, 755, 943, 1176`;
  - `public/tasks.js:60, 146, 195, 296, 309-311`; `public/sources.js:113`.
  - Tên `roomLabel(a, agents, inLounge)` đã có ở `public/app.js:114`, và `public/tasks.js:60` đã có `roomName = r => …` nhận khóa phòng.

## Files

- Modify: `public/index.html`: symbol SVG giữ làm mặc định
- Modify: `public/app.js`: áp biến CSS, slot đồ đạc (`furnitureNode`, `setSlot`, `setSeatOn`), emote, tên và màu phòng (các dòng ở mục Context)
- Modify: `public/style.css`: thêm biến cho sàn, tường và đồ đạc; các preset theme; hoa văn sàn
- Modify: `server.js`: `ctx.roomName(roomKey)`, `ctx.rehueDept(k)`; `giveDept` lấy hue từ cấu hình; log "Chuyển sang …" dùng `roomName`; `capacity.hues` suy từ cấu hình
- Modify: `lib/tasks.js`: `roomLabel` (dòng 37) gọi `ctx.roomName`
- **[Red Team]** Modify: `lib/sources.js`: `routeLabel` (dòng 794) gọi `ctx.roomName`
- **[Red Team]** Modify: `public/tasks.js`, `public/sources.js`: tên phòng đọc từ `state.appearance.rooms`
- Modify: `lib/appearance.js`: action `/appearance/theme`, `/appearance/rooms`; danh sách slot đồ đạc và emote cho `validatePng`
- Modify: `public/appearance.html`, `public/appearance.js`: tab "Văn phòng" và tab "Phòng ban"
- Modify: `test/appearance.test.js`

## Steps

1. **Preset theme:** `default` (đúng như hiện tại), `light` và `night`. Mỗi preset là một tập biến CSS. `theme.vars` cho phép ghi đè từng biến trong một whitelist (`--bg, --low, --surface, --high, --primary, --primary-box, --floor, --wall, --line`), giá trị phải là `#RRGGBB`. Trang áp biến bằng `document.documentElement.style.setProperty`, nên không có chuỗi CSS nào do người dùng nhập được chèn thẳng vào trang. (`--floor` và `--wall` là biến mới trong `style.css`.)
2. **Sàn:** màu (`--floor`) cộng một hoa văn lặp `theme.floor` chọn trong danh sách có sẵn (`plain`, `tile`, `wood`, `check`), viết bằng CSS gradient và áp bằng class, không bằng chuỗi CSS từ cấu hình. Theo quyết định của chủ nhân, không có upload ảnh nền.
3. **Đồ đạc:** các slot là mọi id trong `VIEWBOX` (`desk-coord, desk-dev, desk-dev-active, chair-aud, prop-bookshelf, prop-whiteboard, prop-server, prop-plant, prop-sofa, prop-table`). Mỗi slot dùng SVG mặc định, hoặc PNG trong bộ đồ đạc đang chọn `data/assets/furniture/<pack>/<slot>.png` (cùng `validatePng` và upload/commit của phase 3).
   - **[Red Team]** Mọi chỗ vẽ đồ đạc đi qua một hàm `furnitureNode(slot)`, trả về `<svg viewBox><use href="#slot">` hoặc `<img src>` (URL có phiên bản, `object-fit: contain`, đầy hộp của `sym()`). `sym()` gọi hàm này thay vì tự ghép chuỗi.
   - **[Red Team]** `setSlot(el, slot)` thay nội dung của phần tử bằng `furnitureNode(slot)`, chạy được với cả hai loại nút. `setSeatOn` gọi `setSlot(el, on ? 'desk-dev-active' : 'desk-dev')`, không còn `querySelector('use')`.
   - Khi `theme.furniture` hoặc danh mục đổi (`rev`), các nút đồ đạc đã dựng được vẽ lại bằng `setSlot`.
4. **Emote:** chọn bộ emote. Bộ gốc nằm ở `public/assets/emotes`; bộ người dùng nằm ở `data/assets/emotes/<pack>/` với 8 tên (`dots1-3, idea, star, sleeps, cloud, exclamation`). `emoteUrl` luôn trả URL dùng được: thiếu tên nào thì dùng ảnh gốc. Emote của intake-scheduler (`public/app.js:302`) cũng đi qua `emoteUrl`.
5. **Phòng ban:**
   - **[Red Team] Một biểu diễn màu cho cả 7 phòng:** `rooms.<key> = {name, color}` (phase 1). Client lấy nền phòng và chấm màu sidebar từ `color`, nếu `null` thì từ `ROOM_COLORS[k]`/`HALL_COLOR`. Màu chỉ được áp qua `el.style.setProperty('--room', color)` hoặc `el.style.background = color`, sau khi đã qua `sanitizeAppearance`.
   - **[Red Team] Vòng màu người theo màu phòng:** server tính `deptHue(k)` = hue của `rooms.dept<k>.color` khi có, nếu không thì `DEPT_HUES[k]` (giữ hành vi mặc định). `giveDept` dùng `deptHue`. Sau action `/appearance/rooms`, module gọi `ctx.rehueDept(k)` cho từng phòng đổi màu; hàm này cập nhật `hue` của điều phối đang ngồi phòng đó và mọi subagent có `parent === c.id`. Hội trường chỉ đổi nền phòng; điều phối ở hội trường vẫn dùng `hashHue(sessionId)`. `capacity.hues` được tính từ `deptHue`.
   - **[Red Team] Tên phòng ở một nơi:** `server.js` thêm `ctx.roomName(roomKey)` (đọc cấu hình giao diện, có mặc định `P<k+1>`/`Hội trường`). `lib/tasks.js:37` và `lib/sources.js:794` gọi `ctx.roomName` lúc chạy, nên không phụ thuộc thứ tự nạp module. Client `public/app.js` thêm `roomName(roomKey)` (không đặt tên `roomLabel`, vì tên đó đã có ở `public/app.js:114`); `public/tasks.js:60` sửa `roomName` sẵn có để đọc `state.appearance.rooms`; `public/sources.js:113` cũng vậy. Mọi dòng trong danh sách ở mục Context đều chuyển sang các hàm này.
   - **[Red Team] Render tên và màu theo `rev`:** tiêu đề phòng ban được dựng với một `<span class="room-name">` rỗng cạnh `<b class="dept-owner">` sẵn có (`public/app.js:513`), và hội trường cũng vậy. Khi `appearance.rev` đổi, `renderMap` gán tên bằng `textContent` và màu bằng `style.setProperty`. Template ở `public/app.js:281` và `:246` không còn nội suy gì.
   - **[Red Team]** Sửa `public/app.js:649`: dựng `<i class="room-dot">` không có thuộc tính `style` trong template, rồi gán `dot.style.background = r.color`.
   - **[Red Team]** Các dòng log và sự kiện task đã ghi (`server.js:395`, `lib/tasks.js:260, 276, 485, 501`) là chuỗi cố định; đổi tên phòng không viết lại lịch sử. Đây là hành vi chấp nhận được và được ghi trên trang Phòng ban.
   - Action `/appearance/rooms` và `/appearance/theme` đi qua `sanitizeAppearance`, dưới khóa ghi, tăng `rev`.
6. **Trang:** tab "Văn phòng" có chọn preset, các ô màu, chọn hoa văn sàn, chọn bộ đồ đạc và bộ emote, xem trước một phòng thu nhỏ, và upload PNG theo slot. Tab "Phòng ban" có 7 dòng, mỗi dòng gồm tên, ô chọn màu và ô xem trước màu. **[Red Team]** Mọi tên hiển thị bằng `textContent`.

## Extension trace

- Contract giữ nguyên: mỗi asset là một "slot" có mặc định trong code, với tùy chọn ghi đè bằng PNG trong `data/assets/<kind>/<pack>/<slot>.png`, phục vụ qua `/user-assets/` với URL có phiên bản. Nhân vật, đồ đạc và emote đều theo cùng mẫu này.
- Biến thể kế tiếp có khả năng cao: **sprite sheet một file** (nhiều pose trong một ảnh) hoặc nhân vật động dạng APNG. Khi đó chỉ cần thêm bước tách khung ở client, hoặc thêm `poseMap` trong `manifest.json`; với APNG thì nới danh sách chunk của `validatePng` có giới hạn số frame. Danh mục và route không đổi.
- Cách chứng minh: test danh mục chạy với một bộ có `manifest.json` chứa `poseMap` giả, và phải chịu được (bỏ qua có ghi chú) mà không vỡ.

## Verification

- Test:
  - biến CSS ngoài whitelist hoặc giá trị không phải hex bị bỏ; màu phòng không phải `#RRGGBB` bị từ chối ở action và ở import;
  - **[Red Team]** tên phòng `<img src=x onerror=alert(1)>` được lưu nguyên văn; khi nạp bảng với tên đó (instance 4394, `?snapshot`), `document.querySelectorAll('.room img').length` không đổi và không có `alert`;
  - **[Red Team]** `deptHue` trả `DEPT_HUES[k]` khi `color` là `null`; `rehueDept` đổi hue của cả điều phối và subagent của nó;
  - **[Red Team]** `ctx.roomName('dept1')` trả tên mới sau action, `lib/tasks.js` và `lib/sources.js` dùng tên mới cho sự kiện mới.
- Instance 4394:
  - đổi sang theme `night`, upload PNG cho `desk-dev`, đổi tên P2 thành "Backend" với màu `#E8A87C`;
  - **[Red Team]** nền phòng P2 và chấm màu sidebar đổi ngay trên cả hai tab; vòng màu của điều phối P2 và các subagent đang làm việc của nó đổi theo;
  - bản đồ, sidebar, tab Phòng, menu chuyển phòng, log "Chuyển sang Backend", tiêu đề chat, trang Công việc và trang Nguồn đều dùng tên mới; khởi động lại server, thay đổi vẫn còn;
  - **[Red Team]** chỉ có PNG cho `desk-dev` (không có `desk-dev-active`), rồi cho một agent làm việc: bàn đổi sang SVG sáng đèn, không có lỗi trong console; làm ngược lại với chỉ `desk-dev-active` cũng vậy.
- Ảnh chụp màn hình bằng `?snapshot` cho cả ba preset, đính kèm vào báo cáo.

## Risk / Rollback

- **[Red Team]** Rủi ro: sót một chỗ ghép tên phòng. Giảm thiểu: khi review, chạy lại grep `P\$\{` và `Hội trường` trên `server.js`, `lib/*.js`, `public/*.js`; mọi kết quả còn lại phải là giá trị mặc định bên trong `roomName`.
- Rollback: gỡ hai action; `rooms`/`theme` mặc định cho ra đúng giao diện hiện tại vì `color: null` dùng hằng cũ.
