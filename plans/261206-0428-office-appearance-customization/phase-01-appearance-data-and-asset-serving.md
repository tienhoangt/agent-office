---
phase: 1
title: "Dữ liệu giao diện và phục vụ asset người dùng"
status: done
priority: P2
effort: "1.5-2d"
dependencies: []
---

# Phase 1: Dữ liệu giao diện và phục vụ asset người dùng

## Goal

Có một nguồn sự thật duy nhất cho giao diện (`data/appearance.json`), một danh mục bộ asset gồm cả bộ gốc và bộ của người dùng, và một route phục vụ PNG của người dùng an toàn.

**[Red Team]** Phase này chỉ bắt đầu sau phase 2 bước 6 của plan [mở rộng tính năng](../261206-0436-office-feature-expansion/phase-02-persistent-history-and-timeline.md) (`lib/session-key.js`, trường `provider`/`machine` trên agent) và sau phase 1 của plan [độ tin cậy](../261206-0414-office-reliability-and-independent-sources/plan.md) (thư mục `test/` và script test). Xem mục thứ tự trong `plan.md`.

## Context

- Snapshot được dựng lại và gửi cho mọi tab ở mỗi `broadcast()` (`server.js:1454-1474`, `server.js:1486-1491`), và `GET /state` trả snapshot mà không cần token (`server.js:1848`). **[Red Team]** Vì vậy snapshot chỉ được mang dữ liệu nhỏ; danh mục bộ asset và cấu hình đầy đủ đi qua `gets` có page token.
- Khi `snapshot()` của module ném lỗi, `server.js:1471` nuốt lỗi và trộn `{}` vào, nên khóa `appearance` biến mất khỏi snapshot đó. **[Red Team]**
- `serveStatic` cache asset gốc `public, max-age=86400` vì sprite đổi nhiều lần mỗi giây (`server.js:1527-1528`); vòng khung hình 100 ms gán `src` liên tục (`public/app.js:425-440`). **[Red Team]**
- `ctx.modules` được điền cho mọi module trước khi gọi bất kỳ `init` nào (`server.js:1884-1890`), nên thứ tự đăng ký trong mảng `modules` không ảnh hưởng việc module khác tìm thấy `appearance`, miễn là module export `name: 'appearance'`.
- Các PNG gốc chỉ có các chunk `IHDR, gAMA, PLTE, tRNS, IDAT, IEND`, kích thước 96×128 (nhân vật) và 32×38 (emote), lớn nhất 4112 byte (đã quét `public/assets`).

## Files

- Create: `lib/appearance.js` (export `name: 'appearance'`)
- Modify: `server.js`:
  - thêm vào `modules`;
  - **[Red Team]** thêm `appearance.html` vào `TOKEN_PAGES` (`server.js:1511`) ngay ở phase này, vì phase 2-5 đều dùng trang này;
  - **[Red Team]** dựng map `moduleLimits` trong vòng đăng ký (`server.js:1887-1890`): `moduleLimits.set(p, Math.min(m.actionLimits?.[p] ?? PAGE_BODY_MAX, IMPORT_BODY_MAX))` với trần `IMPORT_BODY_MAX = 32 MB`, và `route()` (`server.js:1803`) dùng `moduleLimits.get(pathname) ?? PAGE_BODY_MAX` thay cho hằng `PAGE_BODY_MAX`. Phase 3 và 5 chỉ khai báo `actionLimits`.
- Create: `test/appearance.test.js`

## Steps

1. **Schema của `data/appearance.json`:**
   ```json
   {
     "version": 1,
     "characters": {
       "coordinatorPool": ["malePerson", "femalePerson"],
       "subagentPool": ["maleAdventurer", "femaleAdventurer", "zombie", "malePerson", "femalePerson"],
       "byProvider": { "gemini": "robot", "agy": "robot", "workflow": "robot" },
       "byType": {},
       "bySession": {}
     },
     "rooms": {
       "hall":  { "name": "Hội trường", "color": null },
       "dept0": { "name": "P1", "color": null }
     },
     "theme": { "preset": "default", "vars": {}, "floor": "plain", "furniture": null, "emotes": null }
   }
   ```
   File thiếu thì dùng mặc định trên, đúng với hành vi hiện tại.
   - **[Red Team] Khóa `bySession`** là `sessionKey` của plan mở rộng tính năng: phiên Claude cục bộ là `claude:<id>`, phiên khác là `<provider>@<machine>:<id>`. Kiểm tra bằng `isSessionKey()` của `lib/session-key.js` (plan mở rộng tính năng, phase 2 export hàm này), không chép regex. Không dùng `SESSION_ID` (`server.js:1574`), vì regex đó không nhận `@` và `:`.
   - **[Red Team] Khóa `byProvider`** thuộc tập provider đã biết `claude|gemini|agy|codex|workflow`, khai báo một lần trong `lib/appearance.js` (`PROVIDERS`).
   - **[Red Team] Màu phòng:** mỗi phòng (6 phòng ban và hội trường) có đúng một biểu diễn `{name, color}`, với `color` là `#RRGGBB` hoặc `null`. `null` nghĩa là dùng màu mặc định trong code (`ROOM_COLORS`/`HALL_COLOR` ở client, `DEPT_HUES` cho vòng màu người ở server), nên mặc định không đổi hành vi. Bỏ trường `hue` riêng; phase 4 suy hue từ `color`.
   - **[Red Team] `theme.furniture`** là id một bộ đồ đạc trong `data/assets/furniture/<pack>/` hoặc `null`, cùng mẫu với `theme.emotes` (xem câu hỏi mở trong `plan.md`).
2. **[Red Team] Một hàm kiểm tra duy nhất `sanitizeAppearance(raw)`** (hàm thuần, có test) dùng cho cả ba đường ghi: đọc file khi khởi động, mọi action thay đổi cấu hình (phase 2, 4), và nhập gói (phase 5). Chỉ bản đã làm sạch được lưu vào bộ nhớ, ghi đĩa và đưa vào snapshot. Giá trị sai bị bỏ theo từng mục, không bỏ cả file; riêng phase 5 gọi hàm này ở chế độ nghiêm (`{strict: true}`), khi đó mục sai đầu tiên làm hàm ném lỗi:
   - tên bộ: khớp `^[a-z0-9][a-z0-9-]{0,39}$` hoặc là tên một bộ gốc. **[Red Team]** Từ chối tên thiết bị Windows `^(con|prn|aux|nul|com\d|lpt\d)$`. Bộ người dùng trùng tên bộ gốc khi so không phân biệt hoa thường (`maleperson` và `malePerson`) cũng bị từ chối.
   - **[Red Team]** tên bộ chỉ được kiểm tra theo hình dạng, không theo việc bộ đó có trong danh mục hay không. Việc bộ còn tồn tại được xét lúc chọn nhân vật (phase 2), để một bộ thả tay chưa được quét lúc khởi động không bị xóa khỏi cấu hình.
   - màu phải là `#RRGGBB` (`^#[0-9a-fA-F]{6}$`) hoặc `null`;
   - tên phòng dài 1-30 ký tự sau khi trim, không có ký tự điều khiển;
   - **[Red Team]** `bySession` tối đa 500 khóa, `byType` tối đa 200 khóa; khóa `byType` khớp `^[\w:.-]{1,64}$`. Từ chối các khóa `__proto__`, `constructor`, `prototype` ở mọi map. Map được dựng bằng `Object.create(null)` và đọc bằng `Object.hasOwn`, không bao giờ gán `out[k] = v` thẳng từ kết quả `JSON.parse`.
3. **[Red Team] Ghi cấu hình an toàn:**
   - Đọc file bị lỗi parse thì đổi tên thành `appearance.json.corrupt-<ts>`, ghi log một dòng, rồi mới dùng mặc định. Như vậy lần lưu kế tiếp không đè mất cấu hình hỏng.
   - Trước mỗi lần ghi, chép file hiện có sang `appearance.json.bak`.
   - Ghi kiểu atomic (tmp rồi rename) như `names.json` (`server.js:231-235`), nhưng mọi lần ghi đi qua khóa ghi của module (bước 6), nên tên tmp cố định không bị hai lần ghi tranh nhau.
   - Mỗi lần cấu hình đổi thì tăng `rev`.
4. **Danh mục bộ asset:** quét `public/assets/characters/*` (bộ gốc, `builtin: true`) và `data/assets/{characters,furniture,emotes}/*` (bộ người dùng). Một bộ nhân vật hợp lệ khi có ít nhất 4 pose bắt buộc hợp lệ: `idle`, `back`, `think`, `talk`. Các pose còn thiếu được ánh xạ: `cheer0/1` → `idle`, `walkN` → `walk0`, nếu không có thì → `idle`. File `manifest.json` (`{name, license}`) là tùy chọn, chỉ để hiển thị.
   - **[Red Team] Quét ngoài đường đi của snapshot:** danh mục nằm trong bộ nhớ và được làm mới bằng `setInterval` 10 s (`.unref()`), dùng `fs.promises`. `snapshot()` chỉ đọc bản trong bộ nhớ, không bao giờ chạm đĩa. Upload commit, xóa và nhập gói (phase 3, 5) gọi quét lại ngay. Lần quét nào cho ra danh mục khác lần trước thì tăng `rev`.
   - **[Red Team] Bộ thả thư mục được kiểm tra như bộ upload:** mọi file đều qua `validatePng` của phase 3 (chữ ký, chunk, kích thước, không có frame APNG, không có dữ liệu thừa sau `IEND`). Kết quả kiểm tra được nhớ theo `path + mtimeMs + size`, nên chỉ file mới hoặc vừa đổi mới bị đọc lại. File sửa trong 2 s gần nhất được bỏ qua ở lượt quét này (đang chép dở).
   - **[Red Team] Không cho thoát khỏi `data/assets`:** mục nào có `lstat` là symlink hoặc junction (reparse point) thì bị bỏ. Path thật (`fs.realpath`) của từng bộ và từng file phải nằm trong `realpath(data/assets)`.
   - **[Red Team] Quota áp cho cả bộ thả tay:** tối đa 50 bộ người dùng và 20 MB cho toàn `data/assets`, tính trên mọi bộ hợp lệ, xét theo tên bộ tăng dần. Bộ làm vượt quota bị đánh dấu `valid: false, reason: 'quota'`.
   - Bộ hoặc file không hợp lệ vẫn có trong danh mục cho trang quản lý, kèm `valid: false` và lý do, để chủ nhân xóa được. Chúng không được phục vụ và không được chọn làm nhân vật.
   - Thư mục bắt đầu bằng dấu chấm (thư mục tạm của phase 3 và 5) không được quét.
   - **[Red Team] URL có phiên bản:** URL của mỗi pose là `/user-assets/<kind>/<pack>/<file>.png?v=<mtimeMs>-<size>`. Đổi file thì URL đổi ở lượt quét sau, và mọi tab thấy ảnh mới qua `rev` mà không cần hỏi lại server.
5. **Route** `GET /user-assets/<kind>/<pack>/<file>.png` qua `handleRaw`:
   - `kind` thuộc `characters|furniture|emotes`; tên bộ và tên file khớp regex;
   - **[Red Team]** chỉ phục vụ file đang có trong danh mục với `valid: true`, và `size`/`mtimeMs` hiện tại phải khớp bản ghi trong danh mục; không khớp thì 404 cho tới lượt quét sau. Nhờ vậy không bao giờ đọc một file lớn chưa được kiểm tra (file đã kiểm tra tối đa 512 KB);
   - path sau khi resolve phải nằm trong `data/assets`;
   - **[Red Team]** trả `Content-Type: image/png` và `Cache-Control: public, max-age=31536000, immutable`. Tham số `v` không được server đọc, chỉ để đổi URL. Bỏ `no-cache` và ETag;
   - tên bộ người dùng trùng tên bộ gốc (không phân biệt hoa thường) thì bị từ chối;
   - `handleRaw` chỉ trả lời path bắt đầu bằng `/user-assets/`. **[Red Team]** Không có endpoint nào khác của module đi qua `handleRaw`, vì `handleRaw` không kiểm tra token (`server.js:1847`).
6. **[Red Team] Khóa ghi của module:** một chuỗi promise duy nhất trong `lib/appearance.js` tuần tự hóa mọi thao tác ghi vào `data/assets` và `appearance.json` (commit upload, xóa bộ, lưu cấu hình, commit nhập gói). Phase 3 và 5 dùng lại khóa này.
7. **`snapshot()`** chỉ trả dữ liệu nhỏ:
   ```json
   { "appearance": { "rev": 12, "rooms": { ... 7 phòng ... }, "theme": { ... }, "assign": { "<agentId>": "<packId>" } } }
   ```
   - **[Red Team]** `assign` là nhân vật đã được server chọn cho từng agent đang có mặt (thuật toán ở phase 2, bước 1). Snapshot không mang danh mục, `byType` hay `bySession`.
   - `snapshot()` bọc toàn bộ trong `try`, và chỉ đọc dữ liệu trong bộ nhớ, nên không ném lỗi vì I/O.
8. **`gets`** (cần page token, trả JSON qua `sendJson`):
   - `'/appearance/packs'`: danh mục đầy đủ, gồm cả bộ không hợp lệ cùng lý do;
   - **[Red Team]** `'/appearance/config'`: cấu hình đầy đủ cho trang quản lý.

## Verification

- `node --test test/appearance.test.js`. Phải phủ:
  - mặc định khi thiếu file; file hỏng được đổi tên thành `.corrupt-<ts>` và không bị đè; `.bak` được tạo trước mỗi lần ghi;
  - giá trị sai bị bỏ theo từng mục (không bỏ cả file); tên bộ chưa có trong danh mục vẫn được giữ;
  - **[Red Team]** `sanitizeAppearance` từ chối `con`, `nul`, `com1`, `maleperson`, khóa `__proto__`/`constructor`, `byType` quá 200 khóa, màu không phải hex, khóa `bySession` sai cú pháp `sessionKey`; nhận `claude:abc` và `gemini@laptop:abc`;
  - ánh xạ pose thiếu;
  - **[Red Team]** danh mục: PNG giả, PNG quá 512×512, PNG có dữ liệu thừa sau `IEND`, file 0 byte trong bộ thả tay đều bị đánh dấu không hợp lệ và không được phục vụ; bộ vượt quota bị đánh dấu `quota`; junction trỏ ra ngoài `data/assets` bị bỏ (tạo bằng `fs.symlinkSync(target, link, 'junction')`);
  - route từ chối `..`, `%2e%2e`, `.svg`, tên in hoa, tên trùng bộ gốc; trả `immutable`;
  - **[Red Team]** `snapshot()` không đọc đĩa (đếm lời gọi `fs` bằng stub) và không chứa `bySession`/`byType`.
- Instance thử ở 4394 với `CLAUDE_OFFICE_DATA_DIR` tạm: chép một bộ gốc vào `data/assets/characters/test-pack`, và `/appearance/packs` liệt kê bộ đó với `valid: true` trong ≤ 10 s.
- **[Red Team]** Trên instance 4394, đo `/debug/perf` (plan độ tin cậy, phase 1) với 50 bộ thả tay: p99 của event loop không tăng so với trước khi bật module.

## Risk / Rollback

- **[Red Team]** Rủi ro: quét và kiểm tra PNG của 50 bộ có thể tốn vài trăm ms. Giảm thiểu: chạy bất đồng bộ ngoài snapshot, và chỉ đọc lại file đổi `mtime`/`size`.
- Rollback: bỏ module khỏi `modules`. Trang quay về `charOf` cũ, vì phase 2 giữ cách chọn theo hash làm phương án dự phòng khi snapshot không có `appearance`.

## Kết quả khi làm (2026-12-06)

**Đã làm**
- `lib/appearance.js` (module `appearance`): `sanitizeAppearance` (chế độ thường bỏ từng mục sai, `{strict: true}` ném lỗi ở mục sai đầu tiên), `validatePng` (chữ ký, CRC từng chunk tự viết, IHDR 16-512, allow-list chunk, chặn `acTL/fcTL/fdAT`, chunk văn bản ≤ 4 KB, `IEND` cuối và không dữ liệu thừa, ≤ 512 KB), `poseMap`, khóa ghi `withWriteLock`, `renameRetry`, `saveConfig` (`.bak` → tmp → rename, `rev++`), đọc file hỏng thì đổi tên `.corrupt-<ts>`.
- Danh mục: bộ gốc liệt kê một lần lúc nạp; bộ người dùng quét async bằng `fs.promises` mỗi 10 s (`unref`), cache kết quả PNG theo `path|mtimeMs|size`, bỏ file sửa trong 2 s (giữ bản cũ của bộ đó), bỏ thư mục chấm, symlink/junction và path thật ra ngoài `realpath(data/assets)`, quota 50 bộ / 20 MB theo tên tăng dần, URL `?v=<mtimeMs>-<size>`. Danh mục đổi thì `rev++` và `broadcast()`.
- Route `/user-assets/<kind>/<pack>/<file>.png` qua `handleRaw`: chỉ file `valid` trong danh mục, `size`/`mtimeMs` phải khớp, kiểm tra lại realpath, `immutable`, không ETag. `gets`: `/appearance/packs`, `/appearance/config` (page token).
- `snapshot()` chỉ `{rev, rooms, theme, assign}` từ bộ nhớ.
- `server.js`: thêm module, `appearance.html` vào `TOKEN_PAGES`, `moduleLimits` từ `actionLimits` với trần `IMPORT_BODY_MAX` 32 MB.
- `lib/session-key.js`: `sessionKey`, `parseSessionKey`, `isSessionKey`, `PROVIDERS` theo đúng đặc tả bước 6 phase 2 plan mở rộng tính năng (xem Quyết định).
- README: một dòng về `data/appearance.json` và `data/assets/`.

**Test**: `test/appearance.test.js` 15 test (gồm một server thật trên cổng test); `npm test` 92/92 qua.
Đo `/debug/perf` với 50 bộ thả tay (chép bộ robot 50 lần trong lúc server chạy): p99 event loop 19.8 và 23.2 ms, so với 23.7 và 17.5 ms khi không có bộ nào (dao động của timer Windows, không tăng).

**Quyết định**
- `lib/session-key.js` chưa có (phase 2 plan mở rộng tính năng chưa làm), nên tạo luôn theo đặc tả của phase đó; phase đó chỉ cần dùng lại. `PROVIDERS` khai báo một lần ở đây và `lib/appearance.js` export lại.
- `validatePng` và danh sách slot đồ đạc/emote viết ngay ở phase này (phase 3, 4 dùng lại), vì danh mục cần kiểm tra bộ thả tay.
- Tên phòng mặc định là `null` (không phải chuỗi "Hội trường"/"P1"), giống `color: null`: client dùng tên mặc định đã dịch, nên trang tiếng Anh không bị đổi.
- File có tên ngoài danh sách pose/slot (ví dụ `interact.png` của bộ gốc) chỉ bị đánh dấu `reason: 'name'` và không được phục vụ, không làm hỏng cả bộ; PNG hỏng thì cả bộ `valid: false` (`bad-file`).
- `assign` trong snapshot là `{}` cho tới khi phase 2 thêm `resolveCharacter`.
- `test/hook-auth.test.js`: chờ server thoát trước khi xóa thư mục tạm (một lần chạy bị `ENOTEMPTY` trên Windows).

**Còn lại trên máy thật**: không.

