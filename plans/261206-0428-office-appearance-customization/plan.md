---
title: "AgentOffice: tùy biến nhân vật, bộ sprite, giao diện văn phòng và phòng ban"
description: "Cho chủ nhân đổi nhân vật theo phiên/loại/provider, thêm bộ sprite riêng (upload hoặc thả thư mục), đổi theme văn phòng, đặt tên và màu phòng ban"
status: done
priority: P2
effort: "6-8d"
tags: [agentoffice, assets, appearance, ui]
created: 2026-12-06
---

# AgentOffice: tùy biến giao diện và asset

## Overview

Hiện tại asset đều cố định trong code:

- **Nhân vật** được chọn theo hash (`public/app.js:325-339`). Điều phối dùng `malePerson`/`femalePerson`; subagent lấy một trong 5 bộ theo hash của loại; workflow, Gemini và agy luôn là `robot`. **[Red Team]** Nhân vật được tính một lần khi tạo người (`public/app.js:362`).
- **Bàn ghế và đồ đạc** là các symbol SVG nhúng trong `public/index.html`. **[Red Team]** Đèn bàn dev đổi `href` của `<use>` (`public/app.js:236-240`).
- **Emote** gồm 8 PNG cố định.
- **Màu** nằm trong các biến CSS của `style.css`.
- **Phòng ban** có tên cứng `P1..P6`/`Hội trường`. **[Red Team]** Màu nền phòng lấy từ hằng client `ROOM_COLORS`/`HALL_COLOR` (`public/app.js:14-15`); `DEPT_HUES` (`server.js:41`) chỉ là vòng màu của người trong phòng.

Sprite gốc là bộ Kenney Toon (CC0): PNG 96×128, mỗi bộ 14 pose (`idle, back, think, talk, cheer0-1, walk0-7`).

## Quyết định của chủ nhân (2026-12-06)

- **Bộ nhân vật là cả một dàn nhân vật (2026-12-06):** một bộ nhân vật gồm nhiều nhân vật, không phải một nhân vật. Các nhân vật gốc hiện có (femaleAdventurer, femalePerson, maleAdventurer, malePerson, robot, zombie) là bộ `default`; sau này thêm bộ như `giangho`. Bộ người dùng nằm ở `data/assets/characters/<bộ>/<nhân vật>/<tư thế>.png`. Cấu hình có `characterSet` (bộ đang dùng); các luật gán (byType, byProvider, bySession, pool) tham chiếu nhân vật trong bộ đang dùng, nhân vật không có trong bộ mới thì rơi về pool của bộ đó theo hash ổn định. Bộ đồ đạc và bộ emote giữ nguyên (mỗi bộ là đủ các slot của loại đó), và ba loại vẫn chọn độc lập. Phase 2 áp dụng thay đổi này cho dữ liệu của phase 1; phase 3 và 5 theo bố cục bộ.

- Đổi được cả bốn nhóm: nhân vật theo phiên/loại/provider, bộ nhân vật tự thêm, giao diện văn phòng (màu, bàn ghế, sàn, emote), tên và màu phòng ban.
- Thêm asset theo **cả hai cách**: upload trên trang, và thả thư mục vào `data/assets/`.
- Sàn chỉ dùng màu và hoa văn lặp, không upload ảnh nền lớn.
- Có xuất và nhập cả bộ giao diện thành một file, để mang sang máy chạy office thật.
- **[Red Team]** Mô hình đe dọa: máy một người dùng. Sửa mọi lỗi khai thác được từ trình duyệt hoặc từ nội dung nhập/bên ngoài (XSS từ gói nhập → page token → `/session/new` là chuỗi tấn công thật). Phòng thủ trước người dùng OS khác chỉ làm khi rẻ.

## Phases

| # | Phase | Status |
|---|-------|--------|
| 1 | [Dữ liệu giao diện và phục vụ asset người dùng](./phase-01-appearance-data-and-asset-serving.md) | Pending |
| 2 | [Gán nhân vật theo phiên, loại, provider](./phase-02-character-assignment.md) | Pending |
| 3 | [Upload bộ nhân vật](./phase-03-upload-character-packs.md) | Pending |
| 4 | [Theme văn phòng, tên và màu phòng ban](./phase-04-office-theme-and-rooms.md) | Pending |
| 5 | [Xuất và nhập cả bộ giao diện thành một file](./phase-05-export-import-appearance.md) | Pending |
| 6 | [Theme Kiếm hiệp có sẵn và công tắc bộ theme](./phase-06-wuxia-theme.md) | Done |

## Thứ tự và phụ thuộc

1. **[Red Team] Làm trước, ở plan khác:**
   - plan [độ tin cậy](../261206-0414-office-reliability-and-independent-sources/plan.md), phase 1: thư mục `test/`, script test và `/debug/perf`;
   - plan [độ tin cậy](../261206-0414-office-reliability-and-independent-sources/plan.md), phase 3: agy độc lập (`kind: 'claude'`, `provider: 'agy'`). Phase 2 của plan này phải chọn robot cho agent đó;
   - plan [mở rộng tính năng](../261206-0436-office-feature-expansion/plan.md), phase 2 bước 6: `lib/session-key.js` với `sessionKey({provider, machine, sessionId})`, và trường `provider`/`machine` trên mọi agent. Khóa `bySession` của plan này dùng đúng định dạng đó (Claude cục bộ là `claude:<id>`, phiên khác là `<provider>@<machine>:<id>`).
2. **[Red Team] Trong plan này, làm tuần tự 1 → 2 → 3 → 4 → 5.** Phase 2 tạo `public/appearance.*` và sửa `lib/appearance.js`, phase 3 sửa đúng các file đó; phase 2 và 4 cùng sửa `public/app.js`; phase 4 cần upload/commit và `validatePng` của phase 3. Không có cặp phase nào chạy song song được mà không đụng cùng file.
3. Các plan khác cũng sửa `server.js` và `public/app.js`. Không chạy song song với chúng trên cùng các file này.

## Kiến trúc

- **Module mới** `lib/appearance.js` (`name: 'appearance'`) theo interface module có sẵn (`server.js:1867-1873`):
  - `actions`: lưu cấu hình, upload, commit, xóa, kiểm tra và commit nhập gói;
  - `actionLimits`: giới hạn body theo path; **[Red Team]** `server.js` dựng `moduleLimits` từ đây, có trần 32 MB;
  - `gets`: danh mục bộ asset, cấu hình đầy đủ, xuất gói (đều cần page token);
  - `handleRaw`: chỉ phục vụ `/user-assets/...`;
  - `snapshot()`: **[Red Team]** chỉ `{rev, rooms, theme, assign}`; `assign` là nhân vật server đã chọn cho từng agent đang có mặt. Danh mục và `bySession`/`byType` không vào snapshot, vì snapshot được gửi ở mỗi broadcast và `/state` không cần token.
- **Dữ liệu**: cấu hình ở `data/appearance.json` (có `.bak` trước mỗi lần ghi), asset người dùng ở `data/assets/{characters,furniture,emotes}/<pack>/`. Asset gốc trong `public/assets` không bao giờ bị ghi.
- **[Red Team] Một hàm kiểm tra cấu hình** `sanitizeAppearance` cho mọi đường ghi (đọc file, action, nhập gói), và **một hàm kiểm tra PNG** `validatePng` cho mọi nguồn asset (upload, bộ thả tay lúc quét danh mục, nhập gói).
- **Asset người dùng chỉ nhận PNG**, kiểm tra chữ ký, CRC từng chunk, kích thước, không frame APNG, không dữ liệu thừa. Không nhận SVG, GIF hay HTML.
- **[Red Team]** URL asset người dùng có phiên bản `?v=<mtimeMs>-<size>` và được cache `immutable`; đổi file thì URL đổi.
- **[Red Team]** Mọi thao tác ghi vào `data/assets` và `appearance.json` đi qua một khóa ghi trong module; mọi rename thư mục có thử lại khi gặp `EPERM`/`EBUSY`/`EACCES`.
- **Trang mới** `appearance.html` (cùng kiểu với `tasks.html`, `sources.html`). Thêm nút "Đổi nhân vật" nhanh trong panel chi tiết agent.

### Luồng dữ liệu

- Cấu hình: action (page token) → `sanitizeAppearance` → ghi `appearance.json` (dưới khóa, sau `.bak`) → `rev++` → `broadcast()` → client so `rev` → áp tên/màu phòng, theme, nhân vật.
- Asset: upload từng file vào `.staging-*` → commit (rename) → quét lại danh mục (async) → `rev++` → client `GET /appearance/packs` → URL có phiên bản → `<img>` cache lâu dài.
- Bộ thả tay: Explorer chép vào `data/assets/<kind>/<pack>/` → lượt quét 10 s kiểm tra PNG, quota, realpath → hợp lệ thì vào danh mục và `rev++`.
- Nhập: file → `import/check` (parse một lần, kiểm tra theo lô, giữ trong bộ nhớ dưới `importId`) → `import/commit {importId, onConflict}` → gộp từng bộ → ghi cấu hình sau cùng.

## Ràng buộc

- Không thêm dependency npm. Không giải nén ZIP: upload theo từng file PNG, hoặc chọn cả thư mục bằng `webkitdirectory` và gửi từng file một.
- Mọi action có tác dụng phụ đi qua page token và kiểm tra Origin như hiện có. **[Red Team]** Page token không bao giờ nằm trong URL; không endpoint nào trả dữ liệu cấu hình qua `handleRaw`.
- **[Red Team] Mọi chuỗi do người dùng hoặc nguồn ngoài kiểm soát** (tên phòng, id bộ, trường `manifest.json`, loại subagent, nội dung gói nhập) chỉ được gán qua `textContent` hoặc DOM tạo bằng `createElement`; màu chỉ qua `style.setProperty`/`style.background` sau khi kiểm tra `#RRGGBB`. Không nội suy vào template `innerHTML`, và sửa hai chỗ hiện có mà plan đụng tới (`public/app.js:281`, `:649`).
- **[Red Team]** Không thêm I/O đồng bộ vào đường đi của hook hay của `snapshot()`.
- Một bộ asset hỏng hoặc thiếu file không được làm vỡ trang. Thiếu pose nào thì dùng pose thay thế; thiếu cả bộ thì quay về bộ gốc. **[Red Team]** `spriteUrl`/`emoteUrl` luôn trả URL dùng được, và client giữ `appearance` tốt gần nhất khi snapshot thiếu khóa này.

## Success Criteria

- [ ] Gán nhân vật cho một phiên, một loại subagent (ví dụ `tester`) và provider `gemini`. Hiệu lực ngay trên mọi tab, **[Red Team]** kể cả agent đang có mặt trên bản đồ (đổi sprite trong một lần broadcast), và còn nguyên sau khi khởi động lại server.
- [ ] **[Red Team]** Phiên agy độc lập (`kind: 'claude'`, `provider: 'agy'`) mặc định là robot. Cùng một `session_id` ở hai máy gán được hai nhân vật khác nhau.
- [ ] Upload một bộ 14 PNG trên trang, hoặc chép thư mục vào `data/assets/characters/<tên>`: bộ đó hiện trong danh sách trong ≤ 10 s và dùng được ngay. **[Red Team]** Bộ đang upload dở không bao giờ hiện ra.
- [ ] File không phải PNG, PNG quá 512×512 hoặc quá 512 KB, PNG có frame APNG hoặc dữ liệu thừa, tên bộ hoặc tên pose không hợp lệ (kể cả `aux`, `maleperson`): bị từ chối với thông báo rõ. **[Red Team]** Bộ thả tay có các file như vậy bị đánh dấu không hợp lệ, không được phục vụ và không được xuất.
- [ ] Đổi theme (màu, bàn ghế, sàn, emote) và tên/màu của 6 phòng ban cùng hội trường. Bản đồ, sidebar, chat, trang Công việc và trang Nguồn đều dùng tên mới; **[Red Team]** nền phòng và chấm màu đổi theo màu mới; PNG cho chỉ một trong hai `desk-dev`/`desk-dev-active` không làm lỗi đèn bàn.
- [ ] **[Red Team]** Tên phòng `<img src=x onerror=...>` (từ trang hoặc từ gói nhập) hiển thị dạng văn bản, không tạo phần tử nào.
- [ ] Xuất giao diện thành một file, nhập vào một office khác: giao diện giống hệt. Gói hỏng bị từ chối cả gói, không nhập một phần. **[Red Team]** Bộ cục bộ không có trong gói vẫn còn sau khi nhập; rename thất bại thì `data/assets` và `appearance.json` giữ nguyên trạng thái trước.
- [ ] `node --test test/appearance.test.js` qua hết.

## Quyết định bổ sung (2026-12-06)

- Thư mục đồ đạc `data/assets/furniture/<x>/` đặt theo **tên bộ tự do**; `theme.furniture` là id bộ hoặc `null`.
- Nhập bộ giao diện có lựa chọn **chỉ nhập asset, giữ cấu hình máy này** (`scope: assets`, xem phase 5).

## Red Team Review

### Session — 2026-12-06
**Findings:** 18 sau khi gộp từ 29 phát hiện gốc của 3 reviewer (bảo mật, kiểu lỗi, contract); 18 nhận, 0 từ chối cả finding. Một số khẳng định hoặc cách sửa bên trong finding bị bác hoặc thay bằng quyết định của chủ nhân (xem bên dưới bảng).
**Severity breakdown:** 1 Critical, 9 High, 7 Medium, 1 Low

| # | Finding | Severity | Disposition | Applied To |
|---|---------|----------|-------------|------------|
| 1 | Nhân vật bị đóng băng lúc tạo người và `setPose` thoát sớm, nên agent đang có mặt không đổi sprite; bộ bị xóa cho `src` rỗng | Critical | Accept (đổi trực tiếp khi `rev` đổi, `spriteUrl` luôn có URL) | Phase 2 |
| 2 | Khóa `bySession`/`byProvider` không khớp `sessionKey` và `provider`; agy độc lập nhận nhân vật người; thiếu phụ thuộc vào plan mở rộng tính năng phase 2 | High | Accept | plan.md, Phase 1, 2 |
| 3 | Xuất qua `gets` không đặt được `Content-Disposition`, dễ bị làm thành `handleRaw` không token hoặc token trong URL | High | Accept (fetch có header → Blob) | Phase 5 |
| 4 | Nhập bằng cách đổi chỗ cả `data/assets` làm mất bộ cục bộ, trái với `onConflict`, hỏng trên Windows khi có handle mở, không có khóa, không tạo `appearance.json.bak` | High | Accept (gộp từng bộ, thử lại rename, khóa ghi, nhật ký đảo ngược) | Phase 3, 5 |
| 5 | Thay `<use>` bằng `<img>` làm `setSeatOn` ném lỗi | High | Accept (`furnitureNode`/`setSlot`) | Phase 4 |
| 6 | "Màu phòng ban" trỏ vào `DEPT_HUES` thay vì `ROOM_COLORS`/`HALL_COLOR`; subagent giữ hue cũ; phòng chỉ dựng một lần | High | Accept (một trường `color` cho 7 phòng, `rehueDept`) | plan.md, Phase 1, 4 |
| 7 | Chuỗi không tin cậy đi vào `innerHTML` (`public/app.js:281`, `:649`); cấu hình chỉ được kiểm tra khi đọc file | High | Accept (`textContent`, kiểm tra trên mọi đường ghi) | plan.md, Phase 1, 2, 3, 4, 5 |
| 8 | Bộ thả tay bỏ qua kiểm tra PNG, quota và realpath nhưng vẫn được phục vụ và xuất; gói xuất ra có thể không nhập được; mất license | High | Accept | Phase 1, 3, 5 |
| 9 | Upload từng file làm lộ bộ dở dang qua cache danh mục; thư mục mồ côi không xóa được; cache không bị làm mới sau upload/xóa | High | Accept (staging + commit) | Phase 1, 3 |
| 10 | `no-cache` trên sprite người dùng gây hàng loạt request kiểm tra lại và ảnh cũ; preload không chống trùng | High | Accept (URL `?v=`, `immutable`, `Set` preload) | Phase 1, 2 |
| 11 | Danh mục nằm trong snapshot: quét đĩa đồng bộ trên đường broadcast, payload lớn; module lỗi làm mất `appearance` | Medium | Accept (snapshot chỉ `rev` + map nhỏ, quét async) | Phase 1, 2 |
| 12 | Nhập 32 MB bị gửi và parse hai lần trên event loop; `actionLimits` chưa có cơ chế trong `server.js`, không có trần, không giới hạn số lần nhập đồng thời | Medium | Accept (`importId`, kiểm tra theo lô, trần 32 MB, 409) | Phase 1, 5 |
| 13 | `appearance.json` hỏng bị thay bằng mặc định rồi bị đè ở lần lưu sau | Medium | Accept (`.corrupt-<ts>`, `.bak`) | Phase 1 |
| 14 | Danh sách chỗ ghép tên phòng thiếu và sai dòng; `lib/tasks.js:37` không có `ctx`; thiếu `lib/sources.js:794`, `public/tasks.js`, `public/sources.js`; lịch sử giữ tên cũ; trùng tên `roomLabel`; sprite intake-scheduler gán cứng | Medium | Accept (`ctx.roomName`, `roomName(key)`, danh sách theo grep) | Phase 2, 4 |
| 15 | Regex tên bộ nhận tên thiết bị Windows; so trùng bộ gốc phân biệt hoa thường nên không bao giờ khớp | Medium | Accept | Phase 1, 3, 5 |
| 16 | `byType` không giới hạn và nhận khóa prototype | Medium | Accept (200 khóa, `Object.create(null)`) | Phase 1, 2 |
| 17 | Kiểm tra PNG chỉ đọc header: APNG nhiều frame, dữ liệu thừa sau `IEND` | Medium | Accept (duyệt chunk, CRC, allow-list) | Phase 3 |
| 18 | Chưa khai báo phụ thuộc vào thư mục `test/` của plan độ tin cậy phase 1 | Low | Accept | plan.md, Phase 1 |

**Khẳng định hoặc cách sửa bị bác, hoặc thay bằng quyết định của chủ nhân:**
- Finding 14 (contract F7) nói module `appearance` phải được đăng ký trước khi `tasks.init` đọc nó. Sai: `server.js:1884-1886` điền `ctx.modules` cho mọi module trước vòng `init` ở `server.js:1887`, nên thứ tự trong mảng không quan trọng. Vẫn dùng `ctx.roomName` vì gọn hơn.
- Finding 16 (bảo mật F6) đề nghị giới hạn khóa `byProvider` ở `gemini|agy|workflow`. Thay bằng contract của chủ nhân: `claude|gemini|agy|codex|workflow`.
- Finding 12 (bảo mật F9) đề nghị bỏ `broadcast()` sau dry run. Không áp dụng: snapshot giờ chỉ còn vài KB, nên broadcast sau `import/check` rẻ như mọi action khác, và giữ nguyên contract của `route()` (`server.js:1805`).
- Finding 12 (contract F10) đề nghị dry run ở client; Finding 4 (bảo mật F2) đề nghị chép cả cây vào thư mục tạm. Thay bằng cách chủ nhân đã chọn: dry run ở server trả `importId` dùng lại khi commit, và gộp từng bộ.
- Finding 14 (kiểu lỗi F8d) nói `public/app.js:635` và `:755` không có `P${}`. Đúng, nhưng hai dòng đó ghép tên `Hội trường`, nên vẫn nằm trong danh sách cần sửa.

**Whole-plan sweep:**
- Phase 2 và 3 trước đây ghi là chạy song song được, nhưng cùng sửa `lib/appearance.js`, `public/appearance.*` và `server.js`. Đã đổi thành tuần tự; frontmatter `dependencies` của phase 3 và 4 đã cập nhật.
- `TOKEN_PAGES` và `moduleLimits` chuyển về phase 1, để chỉ một phase sửa mỗi phần của `server.js`.
- Định danh phiên chỉ dùng `sessionKey` của plan mở rộng tính năng; plan này không định nghĩa lại.
- Các success criteria đã khớp với các sửa đổi.

## Câu hỏi còn mở

1. Thư mục đồ đạc `data/assets/furniture/<x>/` đặt theo tên preset theme (`default|light|night`) hay theo tên bộ tự do? Plan đang chọn **tên bộ tự do**, với `theme.furniture` là id bộ hoặc `null`, cùng mẫu với nhân vật và emote. Nếu chủ nhân muốn đồ đạc đi theo preset thì phase 1 bước 1 và phase 4 bước 3 phải đổi.
2. Khi nhập gói, cấu hình của gói thay toàn bộ cấu hình hiện tại (trừ `bySession`). Có cần thêm lựa chọn "chỉ nhập asset, giữ cấu hình máy này" không? Plan hiện không có, vì yêu cầu là "giống hệt".

<!-- slug: office-appearance-customization -->
