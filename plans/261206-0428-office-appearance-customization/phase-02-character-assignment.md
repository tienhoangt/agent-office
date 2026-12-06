---
phase: 2
title: "Gán nhân vật theo phiên, loại, provider"
status: todo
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
