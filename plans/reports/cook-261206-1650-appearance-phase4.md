# Báo cáo: appearance phase 4, theme văn phòng, tên và màu phòng ban

Phase: [phase-04-office-theme-and-rooms.md](../261206-0428-office-appearance-customization/phase-04-office-theme-and-rooms.md). Trạng thái: done.

## Thay đổi

- `lib/appearance.js`: action `/appearance/theme` và `/appearance/rooms` (qua `updateConfig`: khóa ghi, sanitize strict, tăng `rev`), `roomName`, `roomHue`, `hueOf`; gọi `ctx.rehueDept(k)` cho phòng ban đổi màu. Bộ đồ đạc và emote upload qua `/appearance/assets/{upload,commit,delete}` có sẵn; cảnh báo 3:4 chỉ cho nhân vật.
- `server.js` (khoảng 20 dòng): `roomName`, `deptHue`, `rehueDept`, `giveDept` dùng `deptHue`, log "Chuyển sang …" dùng tên phòng, `capacity.hues` suy từ cấu hình, `ctx.roomName`/`ctx.rehueDept`.
- `lib/tasks.js` (`roomLabel`), `lib/sources.js` (`routeLabel`) gọi `ctx.roomName` lúc chạy; `lib/labels.js` bỏ `roomArg` (không còn dùng).
- `public/office-theme.js` (mới, dùng chung bốn trang): tên/màu phòng, áp preset và biến màu, class sàn, `officeFurnitureNode`, `officeEmoteUrl`.
- `public/app.js`: `furnitureNode`/`setSlot`/`sym`/`setSeatOn`, vẽ lại đồ đạc và emote khi bộ đổi, tiêu đề phòng không còn nội suy trong template, `renderRoomLooks`, chấm sidebar qua `style.background`, mọi tên phòng qua `roomName`.
- `public/tasks.js`, `public/sources.js`: tên và màu từ `state.appearance`, áp theme.
- `public/style.css`: `--floor`, `--wall`, preset `light`/`night`, hoa văn `tile`/`wood`/`check`, `.sym img`.
- `public/appearance.{html,js,css}`: tab "Văn phòng" và "Phòng ban".
- Locale: 51 khóa mới ở `vi`, `en`, `kiemhiep`. README: mục "Office look".
- Test: `test/appearance.test.js` (+5 test), `test/task-link.test.js` (ctx giả có `roomName`), `test/i18n.test.js` (quét `office-theme.js`).

## Kiểm thử

- `node --test test/appearance.test.js` (cổng 4410): 38/38 pass.
- `OFFICE_TEST_PORT=4410 npm test`: 268 test, 263 pass, 0 fail, 5 skip (test chỉ cho macOS/Linux, có từ trước).
- `node --check` cho mọi file JS đã sửa: sạch.
- Máy thật (server cổng 4410, Chrome headless, `?snapshot`):
  - theme `night`, bộ đồ đạc `test-desks` chỉ có `desk-dev`, P2 thành "Backend" màu `#E8A87C`;
  - nền P2 và chấm sidebar đổi; hue điều phối P2 và subagent của nó 140 → 24; `capacity.hues[1]` = 24;
  - log "Chuyển sang Backend"; trang Nguồn có "Backend"; trang Công việc tải được; khởi động lại vẫn giữ tên, màu, preset, bộ đồ đạc;
  - tên `<img src=x onerror=alert(1)>`: 0 thẻ `<img>` trong `#rooms`, tên hiện thành chữ trên bản đồ và sidebar;
  - chỉ có `desk-dev`: bàn đang làm việc là SVG sáng đèn, 35 bàn còn lại là PNG; chỉ có `desk-dev-active`: ngược lại. Không thấy lỗi console trong log stderr của Chrome.
- Ảnh chụp: [map-default](images/appearance-phase4/map-default.png), [map-light](images/appearance-phase4/map-light.png), [map-night](images/appearance-phase4/map-night.png), [tab Văn phòng](images/appearance-phase4/appearance-office.png), [tab Phòng ban](images/appearance-phase4/appearance-rooms.png).

## Quyết định

- Helper dùng chung đặt trong file mới `public/office-theme.js` thay vì chép vào bốn trang (tên và màu mặc định của phòng, `OFFICE_VIEWBOX`, dựng nút đồ đạc, URL emote).
- Theme áp cho bản đồ, Công việc, Nguồn và Giao diện (các trang có snapshot). Thiết lập và Máy khác không đọc snapshot nên giữ bộ màu mặc định.
- `--wall` mặc định không đặt (viền phòng giữ đúng `rgba` cũ), `--floor` mặc định bằng màu gỗ cũ, nên preset `default` cho ra đúng giao diện trước đây.
- Action `/appearance/theme` từ chối cả thay đổi khi có một biến sai (lỗi rõ cho trang); nạp file hoặc import không strict thì bỏ từng biến sai, như yêu cầu "bị bỏ".
- Tên phòng rỗng gửi lên được coi là `null` (về tên mặc định).
- Trang Giao diện lấy sheet symbol SVG từ trang bản đồ (DOMParser, chỉ lấy `<svg><defs>`) để xem trước, nên symbol vẫn chỉ nằm trong `index.html`.
- `Error.Empty` ("Bộ không có nhân vật nào") vẫn được dùng khi commit một bộ đồ đạc/emote rỗng; câu chữ hơi lệch nhưng không đổi hợp đồng của phase 3.

## Còn chờ máy thật

Không có.

## Lưu ý

- Preset `light` chỉ đổi các biến màu; vài màu viết cứng trong CSS cũ (nhãn "mất kết nối", nút bị tắt) trông nhạt trên nền sáng.
- `test/task-link.test.js` được sửa vì ctx của module có thêm `roomName` (hợp đồng mới của phase này).
