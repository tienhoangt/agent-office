# Cook: plan giao diện, phase 2 — gán nhân vật theo phiên, loại, provider

## Quyết định của chủ nhân giữa phase: bộ nhân vật là cả một dàn
- Nhân vật gốc cùng nhau là bộ `default`. Bộ người dùng: `data/assets/characters/<bộ>/<nhân vật>/<pose>.png`, `manifest.json` cạnh các thư mục nhân vật. Đồ đạc và emote giữ nguyên (một bộ = đủ slot).
- Cấu hình có `characterSet`; mọi gán là id nhân vật trong bộ đang dùng; id không có thì rơi xuống pool của bộ (hash ổn định), nên ai cũng mặc nhân vật của bộ đang dùng; robot intake-scheduler lấy `robot` của bộ, không có thì từ pool.
- **Phase 3 (upload bộ nhân vật) và phase 5 (xuất/nhập) phải theo bố cục bộ này**: upload và staging theo `<bộ>/<nhân vật>/<pose>.png`, quota đếm theo bộ, gói xuất/nhập mang cả cây bộ và `characterSet`.

## Thay đổi
- `lib/appearance.js`: danh mục theo bộ (`builtinSet`, `scanSet`, `scanFiles`, `judge`, `scanPack` cho đồ đạc/emote), route `/user-assets/characters/<bộ>/<nhân vật>/<pose>.png`, `charIdOk`, `characterSet` trong cấu hình; `activeSet`, `resolveCharacter`, `schedulerCharacter`, `providerOf`; snapshot có `characterSet`, `scheduler`, `assign`; action `/appearance/character`, `/appearance/pool`, `/appearance/character-set`, `/appearance/characters/reset` qua `updateConfig`; `/appearance/config` trả thêm `types`.
- `public/app.js`: `charOf` theo `assign` + `lastAppearance`, tải danh mục theo `rev` (cả `?snapshot`), `spriteUrl` tra trong bộ đang hiện và luôn có URL, `emoteUrl` chỉ nhận emote có sẵn, preload chống trùng, đổi sprite tại chỗ trong `renderMap`, robot intake-scheduler theo `appearance.scheduler`, avatar chat theo agent sống, hộp chọn nhân vật (nút 🎭).
- `public/index.html`, `public/style.css`: nút và hộp chọn.
- Mới: `public/appearance.html`, `public/appearance.js`, `public/appearance.css` (tab "Nhân vật": chọn bộ, bảng loại, bảng provider, hai pool, đặt lại).
- `public/locales/{vi,en,kiemhiep}.js`: 46 khóa `AgentOffice.Appearance.*`.
- `test/appearance.test.js`: viết lại các test danh mục/quota/link/server của phase 1 theo bố cục bộ, thêm test của phase này. README: tính năng và bố cục `data/assets`. `docs/labels-i18n.md`: thêm `appearance.html`.

## Test
- `OFFICE_TEST_PORT=4410 node --test test/appearance.test.js`: 25/25.
- `OFFICE_TEST_PORT=4410 npm test`: 117/117.
- `node --check` các file JS đã sửa.
- Máy thật (server tạm cổng 4410, Chrome headless qua DevTools cổng 4411): demo 6 phiên; gán `tester` → `zombie` đổi 6 tester đang làm việc trong một broadcast, đổi tại chỗ trên hai tab; điều phối đổi ngay khi chọn "Áp cho phiên này"; loại subagent `<img src=x onerror=...>` và tên bộ có thẻ HTML hiện dạng chữ; đổi sang bộ `giangho` (không có robot): mọi agent và robot intake-scheduler mặc nhân vật của bộ; xóa thư mục bộ → về `default`, không ảnh vỡ, vòng khung hình chạy tiếp, không lỗi console (chỉ `favicon.ico` 404 có sẵn từ trước); khởi động lại server vẫn giữ lựa chọn. `snapshot()` ~19 µs với 60 agent.

## Quyết định
- Thêm action cho pool, đổi bộ và đặt lại (phase chỉ nêu action gán); đặt lại đưa cả bộ và mọi gán (kể cả theo phiên) về mặc định, có hộp xác nhận.
- Action chỉ nhận nhân vật của bộ đang dùng và bộ hợp lệ; gỡ khỏi pool nhận cả nhân vật bộ không còn; file cấu hình chỉ kiểm tra dạng id.
- Pool là danh sách chung, phần không có trong bộ đang dùng bị bỏ qua.
- Tên nhân vật trong bộ cho phép chữ hoa (để chép được `malePerson`); tên bộ vẫn chữ thường và không được là `default`.
- Hộp chọn: một phạm vi cho mỗi agent (điều phối → phiên; lời gọi gemini/agy/codex → provider; còn lại → loại).
- Danh sách loại lấy từ agent đã có mặt kể từ lúc server chạy cộng các loại đã gán.
- Không thêm tab điều hướng ở trang khác (trang Thiết lập sẽ trỏ tới `appearance.html`).

## Còn chờ trên máy thật
Không.

## Lưu ý
- Ba file locale, README và `docs/labels-i18n.md` cũng được các nhánh song song sửa: khóa mới đặt thành một khối ngay trước `AgentOffice.Sources.DocTitle` để giảm xung đột khi gộp.
- `test/i18n.test.js` chưa quét `public/appearance.js`; test của phase này tự kiểm khóa của trang đó. Khi gộp với trang Thiết lập có thể thêm `appearance.js` vào danh sách của `i18n.test.js`.
- Snapshot có thêm `characterSet` và `scheduler` ngoài `{rev, rooms, theme, assign}` của plan.
