---
phase: 2
title: "Gán nhân vật theo phiên, loại, provider"
status: done
priority: P2
effort: "1-1.5d"
dependencies: [1]
---

# Phase 2: Gán nhân vật theo phiên, loại, provider

## Goal

Chủ nhân chọn được nhân vật cho từng phiên, từng loại subagent và từng provider. Lựa chọn hiệu lực ngay trên mọi tab đang mở, **[Red Team]** kể cả với agent đang có mặt trên bản đồ, và được lưu lại.

## Context

- **[Red Team]** Hiện tại nhân vật được tính một lần khi tạo người (`char: charOf(a)`, `public/app.js:362`). `setPose` thoát sớm khi pose không đổi (`public/app.js:371-375`), và `renderMap` cập nhật `p.agent`/`p.state` nhưng không cập nhật `p.char` (`public/app.js:519-528`). Vì vậy nếu chỉ sửa `charOf`, agent đang ngồi sẽ giữ sprite cũ.
- **[Red Team]** `charOf` hiện trả về ngay ở nhánh `kind === 'claude'` (`public/app.js:335`), trước mọi kiểm tra provider. Phiên agy độc lập của plan độ tin cậy (phase 3) là agent `kind: 'claude'` với `provider: 'agy'`, nên theo code hiện tại nó sẽ nhận nhân vật người thay vì robot.
- Avatar chat dùng `charOf({kind:'claude', sessionId})` (`public/app.js:1174`); robot của intake-scheduler gán cứng `src` (`public/app.js:302-303`).

## Files

- Modify: `lib/appearance.js`: hàm `resolveCharacter(agent)`, `assign` trong `snapshot()`, action `/appearance/character`
- Modify: `public/app.js`: `charOf`, `spriteUrl`, preload, đổi nhân vật trực tiếp trong `renderMap`, tải danh mục theo `rev`, nút "Đổi nhân vật" trong panel chi tiết
- Modify: `public/index.html`, `public/style.css`: hộp chọn nhân vật (lưới ảnh `idle`)
- Create: `public/appearance.html`, `public/appearance.js`, `public/appearance.css`: tab "Nhân vật" (bảng `byType`, `byProvider`, hai pool). (`appearance.html` đã có trong `TOKEN_PAGES` từ phase 1.)
- Modify: `test/appearance.test.js`

## Steps

1. **[Red Team] Server chọn nhân vật, client chỉ hiển thị.** `resolveCharacter(a)` trong `lib/appearance.js` là hàm thuần (có test), chạy trong `snapshot()` cho mọi agent của `ctx.list()` và cho ra `appearance.assign[a.id]`. Thứ tự:
   1. `bySession[sessionKey]` cho agent điều phối (`kind === 'claude'`, kể cả agy độc lập). `sessionKey` lấy bằng `sessionKey({provider, machine, sessionId})` của `lib/session-key.js`.
   2. `byType[a.type]` cho subagent.
   3. `byProvider[providerOf(a)]`, với `providerOf(a)` = `a.provider` (plan mở rộng tính năng, phase 2 đặt `provider: 'workflow'` cho subagent workflow); dữ liệu cũ thiếu `provider` thì dùng `'workflow'` khi `a.type === 'workflow-subagent'`, nếu không thì `a.external ? a.type : 'claude'`. Provider lấy từ `a.provider`, không suy từ `kind`. Nhờ vậy agy độc lập (`kind: 'claude'`, `provider: 'agy'`) nhận `robot` từ mặc định `byProvider.agy`.
   4. hash trong `coordinatorPool` (điều phối) hoặc `subagentPool` (subagent), cùng hàm `hashOf` như `public/app.js:330-333`.
   5. `robot`.
   Bộ nào không có trong danh mục hoặc có `valid: false` thì bỏ qua và xét mức kế tiếp. Các map đọc bằng `Object.hasOwn`.
2. **[Red Team] Client:**
   - `charOf(a)` trả `state.appearance.assign[a.id]` nếu có; nếu snapshot không có `appearance` thì dùng cách chọn theo hash hiện tại làm dự phòng.
   - Client giữ `lastAppearance`: snapshot nào thiếu khóa `appearance` (module lỗi) thì dùng bản tốt gần nhất, không xóa nhân vật đang hiện.
   - Khi `appearance.rev` đổi, trang gọi `GET /appearance/packs` với header `x-office-token` (token đọc từ `<meta name="office-token">`) và lưu danh mục vào bộ nhớ. Chế độ `?snapshot` cũng tải danh mục như vậy.
3. **[Red Team] Đổi nhân vật trực tiếp.** Trong vòng lặp agent của `renderMap`, tính `const ch = charOf(a)`. Nếu `ch !== p.char` thì đặt `p.char = ch; p.pose = null;` rồi gọi lại `setPose(p, 'idle')`, để `setPose` không thoát sớm. Vòng khung hình kế tiếp gán lại pose đúng. Avatar chat (`public/app.js:1174`) cũng dùng `charOf`.
4. **[Red Team] `spriteUrl(char, pose)` luôn trả URL dùng được:** bộ gốc → `/assets/characters/<char>/<pose>.png`; bộ người dùng → URL có phiên bản `?v=` trong danh mục (đã có ánh xạ pose thiếu của phase 1); không có bộ hoặc pose (bộ vừa bị xóa, danh mục chưa tải xong) → `/assets/characters/robot/<pose>.png`. Không bao giờ trả `undefined`. Robot của intake-scheduler (`public/app.js:302-303`) đi qua `spriteUrl`/`emoteUrl`.
5. **[Red Team] Preload có chống trùng:** một `Set` cấp module giữ các URL đã preload. Mỗi lần danh mục đổi, chỉ preload URL chưa có trong `Set`, của các bộ đang có trong `assign` cộng với bộ của agent đang chọn. Không preload trong `renderAll`.
6. **Action `/appearance/character`** nhận `{scope: 'session'|'type'|'provider', key, pack|null}`. Giá trị `null` là xóa gán.
   - **[Red Team]** Kiểm tra `key`: session theo cú pháp `sessionKey` (phase 1, bước 1), type theo `^[\w:.-]{1,64}$` và không thuộc `__proto__|constructor|prototype`, provider thuộc `PROVIDERS` (`claude|gemini|agy|codex|workflow`).
   - Cấu hình mới đi qua `sanitizeAppearance` rồi mới lưu (dưới khóa ghi của phase 1), tăng `rev`. `route()` đã gọi `broadcast()` sau mỗi action (`server.js:1805`).
7. **Panel chi tiết agent** có nút "Đổi nhân vật". Nút mở lưới ảnh `idle` của các bộ hợp lệ, kèm lựa chọn "Áp cho phiên này" (điều phối, kể cả agy độc lập) hoặc "Áp cho mọi `<type>`" (subagent). Với nhân vật của gemini/agy/codex thì là "Áp cho mọi lời gọi `<provider>`".
8. **Trang `appearance.html`, tab "Nhân vật"**: bảng các loại subagent đã từng xuất hiện (lấy từ `log` và agent hiện có) cùng nhân vật đang gán; bảng provider; chỉnh hai pool bằng cách bật/tắt từng bộ; nút "Đặt lại mặc định".
   - **[Red Team]** Mọi chuỗi do người dùng hoặc nguồn ngoài kiểm soát (loại subagent lấy từ hook, id bộ, `name`/`license` trong `manifest.json`) chỉ được gán qua `textContent` hoặc DOM tạo bằng `createElement`. Trang mới không dùng template `innerHTML` có nội suy dữ liệu.

## Verification

- Thêm vào `test/appearance.test.js`:
  - action từ chối key và pack không hợp lệ (kể cả `__proto__`, provider lạ); `null` xóa đúng mục;
  - **[Red Team]** `resolveCharacter`: agent `{kind:'claude', provider:'agy'}` ra `robot`; `{kind:'claude', provider:'claude', machine:'laptop'}` dùng khóa `claude@laptop:<id>`, và hai máy cùng `session_id` gán riêng được; `byProvider.codex` áp cho agent `provider:'codex'`; bộ đã xóa thì rơi xuống mức kế tiếp.
- Chạy `npm run demo` trên instance 4394:
  - gán `tester` → `zombie`, và mọi `tester` mới đều là zombie;
  - **[Red Team]** một `tester` đang ngồi làm việc đổi sang zombie trong vòng một lần broadcast, không cần rời phòng; điều phối đang chọn đổi ngay khi bấm "Áp cho phiên này";
  - mở tab thứ hai, thay đổi hiện ngay; khởi động lại server, lựa chọn vẫn còn.
- Xóa thư mục bộ đang được gán: nhân vật quay về pool, trang không có ảnh vỡ và không có lỗi trong console (vòng khung hình vẫn chạy).

## Risk / Rollback

- **[Red Team]** Rủi ro: `resolveCharacter` chạy cho mọi agent ở mỗi broadcast. Chi phí là vài lookup trên mỗi agent, không có I/O. Kiểm tra lại bằng `/debug/perf`.
- Rollback: gỡ action và khóa `assign`; client tự dùng cách chọn theo hash khi không có `appearance`.

## Kết quả khi làm (2026-12-06)

**Quyết định của chủ nhân giữa phase (2026-12-06): một "bộ nhân vật" là cả một dàn nhân vật.** Các nhân vật gốc (`femaleAdventurer`, `femalePerson`, `maleAdventurer`, `malePerson`, `robot`, `zombie`) cùng nhau là bộ gốc `default`; sau này chủ nhân thêm bộ khác (ví dụ `giangho`). Bộ đồ đạc và bộ emote giữ nguyên (một bộ = đủ các slot); ba loại chọn độc lập. Áp dụng ngay trong phase này:
- Bộ nhân vật người dùng nằm ở `data/assets/characters/<bộ>/<nhân vật>/<pose>.png` (sâu hơn bố cục phase 1 một mức), `manifest.json` (`name`, `license`) đặt cạnh các thư mục nhân vật. Quota đếm theo bộ. Mỗi nhân vật vẫn cần `idle/back/think/talk`; bộ hợp lệ khi có ít nhất một nhân vật hợp lệ; nhân vật hỏng được liệt kê kèm lý do và không được phục vụ. URL: `/user-assets/characters/<bộ>/<nhân vật>/<pose>.png?v=...`.
- Cấu hình có `characterSet` (mặc định `default`). Mọi gán (`byType`, `byProvider`, `bySession`, hai pool) là id nhân vật **trong bộ đang dùng**. Id không có trong bộ thì rơi xuống mức kế; pool không còn nhân vật nào của bộ thì hash (ổn định theo phiên/loại) trên mọi nhân vật của bộ, nên ai cũng mặc nhân vật của bộ đang dùng. Robot của intake-scheduler: `robot` của bộ nếu có, không thì lấy từ pool subagent.
- Bộ đã chọn bị xóa hoặc hỏng: hiện bộ `default` (cấu hình vẫn giữ lựa chọn để bộ quay lại thì dùng tiếp).
- **Phase 3 (upload) và phase 5 (xuất/nhập) phải theo bố cục bộ này.**

**Đã làm**
- `lib/appearance.js`:
  - Tên: `userPackNameOk` (bộ/pack: chữ thường, không tên thiết bị, không phải `default`), `charIdOk` (nhân vật: chữ hoa/thường, số, gạch nối, không tên thiết bị, để chép được `malePerson` của bộ gốc).
  - Danh mục: bộ gốc `default` (6 nhân vật, URL tĩnh); `scanSet` quét bộ người dùng hai mức (bỏ symlink/junction ở mọi mức, chờ file đang chép); `scanPack` cho đồ đạc/emote; route `/user-assets/` tra đúng chữ hoa/thường theo danh mục.
  - Chọn nhân vật: `activeSet`, `resolveCharacter(a, cfg, chars)` thuần (bySession theo `sessionKey` cho điều phối → byType cho subagent → byProvider theo `providerOf(a)` → hash trong pool, cùng `hashOf` với trang), `schedulerCharacter`. `snapshot()` trả thêm `characterSet` và `scheduler`, và `assign` cho mọi agent của `ctx.list()` (bộ đang hiện chỉ tính lại khi cấu hình hoặc danh mục đổi; ~19 µs/snapshot với 60 agent).
  - Action: `/appearance/character` `{scope, key, pack|null}`, `/appearance/pool` `{pool, pack, on}`, `/appearance/character-set` `{set}`, `/appearance/characters/reset`. Mọi ghi đi qua `updateConfig` (đọc-sửa-ghi trong khóa ghi, `sanitizeAppearance` nghiêm, `.bak`, `rev++`). `/appearance/config` trả thêm `types`.
- `public/app.js`: `charOf` đọc `appearance.assign`, giữ `lastAppearance`; `rev` đổi thì tải `/appearance/packs` (header token, cả `?snapshot`), lỗi thì thử lại sau 10 s. `spriteUrl` tra trong bộ đang hiện và luôn trả URL dùng được (bộ đang hiện → file bộ gốc → robot bộ gốc). Robot intake-scheduler theo `appearance.scheduler`. Preload qua một `Set`. `renderMap` đổi `p.char` tại chỗ (`p.pose = null` rồi `setPose`). Avatar chat dùng agent sống. Nút 🎭 trong panel chi tiết mở hộp chọn (lưới ảnh `idle` các nhân vật của bộ đang dùng; "Áp cho phiên này" / "Áp cho mọi `<type>`" / "Áp cho mọi lời gọi `<provider>`"; "Bỏ gán").
- `public/appearance.{html,js,css}`: tab "Nhân vật": chọn bộ ở trên cùng (mỗi bộ xem trước vài nhân vật, số nhân vật, lý do nếu không dùng được), rồi bảng loại, bảng provider, bật/tắt từng nhân vật trong hai pool, "Đặt lại mặc định"; topbar giống `sources.html`; chỉ `textContent`/`createElement`; cập nhật trực tiếp qua `/events`.
- 46 khóa `AgentOffice.Appearance.*` trong cả ba file locale; README (tính năng và bố cục `data/assets`), `docs/labels-i18n.md` (thêm `appearance.html`).

**Test**: `test/appearance.test.js` 25 test. Các test danh mục, quota, link và server thật của phase 1 được viết lại theo bố cục bộ (contract đổi có chủ đích theo quyết định trên); snapshot nay có `characterSet`, `scheduler`. Test mới: resolver (agy là robot, hai máy cùng `session_id`, `byProvider.codex`, nhân vật bộ thiếu rơi xuống mức kế, hash khớp trang, đổi bộ thì ai cũng mặc nhân vật bộ mới, scheduler), `activeSet`, action từ chối key/pack/bộ xấu (kể cả `__proto__`, provider lạ), `null` xóa, ghi đồng thời không mất, pool, reset, đổi bộ qua action thật trên server (cần page token), trang không dùng HTML và đủ khóa. `OFFICE_TEST_PORT=4410 npm test`: 117/117.

**Kiểm tra thật trên máy (server tạm cổng 4410, Chrome headless qua DevTools cổng 4411)**: `npm run demo` vào server tạm, gán `tester` → `zombie`: 6 tester đang làm việc đổi trong snapshot kế tiếp. Trên trang: tester đổi sprite tại chỗ ở cả hai tab; điều phối đổi ngay khi bấm "Áp cho phiên này"; loại `<img src=x onerror=...>` và tên bộ `Giang hồ <b>x</b>` hiện dạng chữ. Thả bộ `giangho` (2 nhân vật, không có robot), bấm "Dùng bộ này": mọi agent và robot intake-scheduler mặc nhân vật `giangho`, hộp chọn chỉ liệt kê nhân vật của bộ. Xóa thư mục bộ: về bộ `default`, gán theo phiên còn nguyên, không ảnh vỡ, vòng khung hình chạy tiếp, không lỗi console. Khởi động lại server: lựa chọn còn nguyên.

**Quyết định khác**
- Pool, đổi bộ và đặt lại cần action riêng (phase chỉ nêu `/appearance/character`). Đặt lại đưa cả bộ và mọi gán (kể cả theo phiên) về mặc định, có hộp xác nhận nói rõ.
- Action chỉ nhận nhân vật của bộ đang dùng và bộ hợp lệ; gỡ khỏi pool nhận cả nhân vật bộ không còn. File cấu hình chỉ kiểm tra dạng id (bộ thả vào lúc office tắt không bị xóa khỏi cấu hình).
- Pool là danh sách chung (không theo bộ); phần không có trong bộ đang dùng bị bỏ qua.
- Mỗi agent một phạm vi trong hộp chọn: điều phối → phiên; lời gọi gemini/agy/codex → provider; subagent khác → loại.
- "Loại đã từng xuất hiện" lấy từ agent có mặt kể từ lúc server chạy (log không lưu loại), cộng các loại đã gán.
- Không thêm tab vào thanh điều hướng các trang khác (trang Thiết lập của plan mở rộng tính năng sẽ trỏ tới `appearance.html`).

**Còn lại trên máy thật**: không.
