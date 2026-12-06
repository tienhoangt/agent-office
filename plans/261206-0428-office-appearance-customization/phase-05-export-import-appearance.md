---
phase: 5
title: "Xuất và nhập cả bộ giao diện thành một file"
status: done
priority: P2
effort: "1-1.5d"
dependencies: [1, 3, 4]
---

# Phase 5: Xuất và nhập cả bộ giao diện thành một file

## Goal

Từ trang `appearance.html`, chủ nhân tải về một file `.json` chứa toàn bộ giao diện: cấu hình, bộ nhân vật, đồ đạc và emote của người dùng. Mang file đó sang máy chạy office thật rồi nhập vào, và giao diện ở máy đó giống hệt máy gốc. **[Red Team]** Nhập là **gộp** vào `data/assets` theo lựa chọn khi trùng tên; bộ cục bộ không có trong gói luôn được giữ nguyên.

## Context

- Không có dependency nên không đóng ZIP. Một file JSON chứa các PNG dạng base64 là đủ. Quota 20 MB cho toàn bộ asset (phase 1, áp cho cả bộ thả tay) cho file tối đa khoảng 27 MB.
- Gán theo phiên (`bySession`) gắn với `sessionKey` của máy gốc, nên khi sang máy khác thì thường vô nghĩa. Lúc xuất mặc định bỏ phần này, và có ô tick để giữ lại.
- **[Red Team]** `gets` của module luôn trả qua `sendJson` với `Content-Type: application/json` (`server.js:1504-1508`, `:1841-1845`), không đặt được `Content-Disposition`. Token chỉ được nhận từ header `x-office-token` (`server.js:1842`), nên một thẻ `<a href>` tải trực tiếp không xác thực được. `handleRaw` không kiểm tra token (`server.js:1847`).
- **[Red Team]** `readJson` gom cả body rồi `JSON.parse` đồng bộ (`server.js:1543-1565`), và mọi action đều chạy đồng thời, không có khóa (`server.js:1803-1806`). Một body 32 MB tốn khoảng 100 MB bộ nhớ tạm và chặn event loop, trong lúc hook `/event` vẫn đang đến.
- **[Red Team]** Trên Windows, rename một thư mục thất bại với `EPERM`/`EBUSY` khi Explorer, Defender hay chính server đang giữ handle bên trong. Vì vậy không đổi chỗ cả cây `data/assets`.

## Files

- Modify: `lib/appearance.js`: `gets['/appearance/export']`, action `/appearance/import/check`, `/appearance/import/commit`, hàm kiểm tra gói, `actionLimits` cho hai action này
- Modify: `public/appearance.html`, `public/appearance.js`: tab "Sao lưu" gồm nút Xuất, nút Nhập và phần xem trước
- Modify: `test/appearance.test.js`

(`server.js` không phải sửa ở phase này: `moduleLimits` và trần 32 MB đã có từ phase 1.)

## Steps

1. **Định dạng gói:**
   ```json
   { "format": "claude-office-appearance", "version": 1, "exportedAt": "...",
     "config": { ...appearance.json, không có bySession trừ khi chọn giữ... },
     "assets": [ { "kind": "characters", "pack": "my-person", "file": "idle.png", "data": "<base64>" } ],
     "manifests": [ { "kind": "characters", "pack": "my-person", "data": { "name": "...", "license": "..." } } ] }
   ```
   Chỉ chứa asset của người dùng. Bộ gốc trong `public/assets` không được đưa vào, vì máy nào cũng có sẵn. **[Red Team]** `manifests` giữ license (ví dụ CC-BY) khi mang sang máy khác; mỗi manifest là JSON hợp lệ, tối đa 4 KB, chỉ có `name` và `license` dạng chuỗi.
2. **[Red Team] Xuất, không có token trong URL:**
   - `gets['/appearance/export']` nhận `?sessions=0|1` và trả JSON của gói qua `sendJson` như mọi `gets` khác. Không dùng `handleRaw`, không đặt `Content-Disposition`.
   - Trang gọi `fetch('/appearance/export?sessions=0', { headers: { 'x-office-token': token } })`, tạo `Blob` từ phản hồi, rồi tải về bằng `URL.createObjectURL` và một thẻ `a` có `download = 'office-appearance-YYYYMMDD.json'`, sau đó `revokeObjectURL`.
   - Page token không bao giờ nằm trong query string.
   - **[Red Team]** Gói chỉ gồm asset có `valid: true` trong danh mục. Asset bị bỏ được liệt kê trong phản hồi (`skipped: [{kind, pack, file, reason}]`) và hiện trên trang. Nếu kích thước ước tính của gói vượt giới hạn nhập 32 MB thì từ chối xuất kèm thông báo rõ.
3. **[Red Team] Nhập, hai bước, gói chỉ gửi và parse một lần:**
   - `/appearance/import/check` (`actionLimits` 32 MB) nhận `{bundle}`. Nếu đang có một lần nhập chưa xong (đang kiểm tra hoặc đang chờ commit) thì trả 409. Server kiểm tra toàn bộ gói theo bước 4, xử lý từng lô 20 asset rồi nhường event loop bằng `setImmediate`. Gói đã kiểm tra (PNG đã decode) được giữ trong bộ nhớ dưới một `importId` ngẫu nhiên, hết hạn sau 5 phút. Phản hồi gồm `importId` và tóm tắt: số bộ mới, số bộ trùng tên, cấu hình thay đổi những gì, và các cảnh báo (ví dụ một bộ được gán nhưng không có trong gói, cũng không có trên máy).
   - Chủ nhân chọn cách xử lý bộ trùng tên: "ghi đè" (`overwrite`) hoặc "giữ bản hiện có" (`keep`). Sau đó gửi `/appearance/import/commit {importId, onConflict, scope}`. **Quyết định của chủ nhân (2026-12-06):** `scope` là `all` (mặc định: asset và cấu hình) hoặc `assets` (chỉ nhập các bộ asset, giữ nguyên `appearance.json` của máy này). Trang có lựa chọn "Chỉ nhập asset, giữ cấu hình máy này". (giới hạn 64 KB mặc định). `importId` sai hoặc đã hết hạn thì trả 410.
   - Gói lỗi bị từ chối ngay ở bước check, trước khi có gì được ghi.
4. **Kiểm tra gói:** dùng lại đúng các hàm của phase 1 và 3, không viết lại.
   - `format` và `version` phải đúng;
   - từng PNG phải qua `validatePng` (chữ ký, CRC, chunk, kích thước, tên pose hoặc slot);
   - tên bộ theo quy tắc của phase 1 (kể cả tên thiết bị Windows, trùng bộ gốc không phân biệt hoa thường);
   - cấu hình đi qua `sanitizeAppearance` của phase 1, nhưng ở đây mục nào sai thì từ chối cả gói thay vì bỏ từng mục (cùng hàm, chế độ nghiêm);
   - **[Red Team]** quota 50 bộ và 20 MB tính trên kết quả sau khi gộp: hiện có − bộ sẽ bị ghi đè + bộ mới, theo `onConflict`. Check tính cho cả hai lựa chọn; commit tính lại vì `data/assets` có thể đã đổi.
   Bất kỳ mục nào sai thì từ chối **cả gói**, không nhập một phần.
5. **[Red Team] Commit kiểu gộp theo từng bộ, dưới khóa ghi của phase 1:**
   - Chép `appearance.json` sang `appearance.json.bak` (bước này là một bước riêng, không chỉ nhắc trong Rollback).
   - Với từng bộ trong gói: ghi file vào `data/assets/<kind>/.import-<importId>-<pack>/`.
   - Rồi lần lượt từng bộ:
     - bộ chưa có trên máy: rename thư mục tạm → `<pack>`;
     - bộ đã có và `onConflict: keep`: bỏ qua, xóa thư mục tạm;
     - bộ đã có và `onConflict: overwrite`: rename bộ cũ → `data/assets/.bak/<importId>/<kind>/<pack>`, rồi rename thư mục tạm → `<pack>`.
   - Mọi rename dùng `renameRetry` của phase 3. Mỗi rename thành công được ghi vào một nhật ký trong bộ nhớ. Nếu một bước thất bại hẳn, server đảo ngược đúng các rename trong nhật ký (cũng bằng `renameRetry`), xóa các thư mục tạm, giữ nguyên `appearance.json`, và báo "Đóng Explorer hoặc ứng dụng đang mở `data/assets` rồi thử lại".
   - Ghi `appearance.json` **sau cùng**, chỉ khi `scope: all`: cấu hình của gói thay cấu hình hiện tại, trừ `bySession`, được giữ từ máy này khi gói không có. Với `scope: assets` thì không ghi `appearance.json` và không tạo `.bak` cho file này.
   - Chỉ giữ 3 thư mục `data/assets/.bak/<importId>` gần nhất.
6. Sau khi nhập: quét lại danh mục ngay, tăng `rev`, giải phóng gói trong bộ nhớ. `route()` gọi `broadcast()` sau action, và mọi tab đang mở tải lại danh mục theo `rev` rồi áp giao diện mới.

## Verification

- Test:
  - xuất rồi nhập vào một `DATA_DIR` trống cho ra cấu hình và các file giống hệt (so sánh sha256), kể cả `manifest.json`;
  - gói có một PNG giả thì bị từ chối cả gói ở bước check, và `data/` không thay đổi;
  - **[Red Team]** máy có bộ cục bộ `a`, `b`; nhập gói chỉ có `c` với `keep`: sau nhập có `a`, `b`, `c`; với `overwrite` một bộ trùng tên: bộ cũ nằm trong `data/assets/.bak/<importId>/`;
  - `onConflict: keep` không ghi đè bộ trùng tên;
  - mặc định không xuất `bySession`;
  - `scope: assets` nhập các bộ asset mà `appearance.json` giữ nguyên từng byte;
  - **[Red Team]** hàm rename giả ném `EBUSY` mãi ở bộ thứ hai: bộ thứ nhất được đảo ngược, `appearance.json` không đổi, cây `data/assets` dùng được; ném `EBUSY` hai lần rồi thành công thì nhập thành công;
  - **[Red Team]** check thứ hai trong lúc lần trước chưa commit thì nhận 409; commit với `importId` hết hạn nhận 410;
  - **[Red Team]** bộ thả tay có PNG 1024×1024 bị bỏ khỏi gói xuất và được liệt kê trong `skipped`, nên gói xuất ra luôn nhập được;
  - **[Red Team]** `handleRaw` không trả lời `/appearance/export`; request không có header token nhận 403; phản hồi là `application/json`;
  - **[Red Team]** cấu hình trong gói có tên phòng `<img src=x onerror=...>` được nhập như văn bản, còn màu `red;background:url(...)` làm cả gói bị từ chối.
- Instance 4394: xuất từ instance A, nhập vào instance B (`DATA_DIR` khác), và ảnh chụp `?snapshot` của hai bên giống nhau.
- Gói 33 MB gửi tới `/appearance/import/check` nhận 413.
- **[Red Team]** Trong lúc check một gói 25 MB, `/debug/perf` không ghi nhận lần chặn event loop nào trên 100 ms do bước kiểm tra (bước parse JSON một lần vẫn đồng bộ, được ghi nhận riêng).

## Risk / Rollback

- Rủi ro: file lớn làm trang chậm khi đọc. Trang đọc file bằng `FileReader` một lần, và hiện cảnh báo khi file trên 10 MB.
- **[Red Team]** Rủi ro: `JSON.parse` của body 32 MB vẫn đồng bộ trong `readJson`. Chấp nhận vì chỉ xảy ra một lần mỗi lần nhập và có khóa một lần nhập; phần kiểm tra PNG đã chia lô.
- **[Red Team]** Rủi ro: gói đã kiểm tra nằm trong bộ nhớ (~20 MB) tới 5 phút. Chấp nhận vì chỉ có một gói tại một thời điểm.
- Rollback: `appearance.json.bak` và `data/assets/.bak/<importId>/` (các bộ bị ghi đè) được giữ lại sau mỗi lần nhập. Bộ không bị ghi đè thì không bao giờ bị di chuyển.

## Kết quả khi làm (2026-12-06)

Đã làm đủ phạm vi, kể cả mọi mục **[Red Team]** và quyết định `scope` của chủ nhân. Gói theo bố cục bộ: `characterSet` nằm trong `config`, asset nhân vật có `file` dạng `<nhân vật>/<tư thế>.png` (thành `characters/<bộ>/<nhân vật>/<tư thế>.png` khi nhập), bộ đồ đạc và emote đi nguyên bộ (`<slot>.png`).

- **Server** (`lib/appearance.js`, chỉ sửa file này phía server; `server.js` không đổi):
  - `gets['/appearance/export']` (`?sessions=0|1`): trả gói qua `sendJson` như mọi `gets` (cần page token ở header, không có `Content-Disposition`). Chỉ lấy bộ có `valid: true`, đọc lại từng file dưới khóa ghi, kiểm tra kích thước/mtime khớp danh mục và chạy lại `validatePng`; file vừa đổi hoặc hỏng, bộ không hợp lệ, nhân vật thiếu pose, manifest sai được liệt kê trong `skipped: [{kind, pack, file, reason}]`. Ước tính kích thước base64 trước khi đọc; quá 32 MB thì từ chối (`AgentOffice.Appearance.Export.TooLarge`). `bySession` bị bỏ khỏi `config` trừ khi `sessions=1`. Manifest chỉ giữ `name`, `license` dạng chuỗi, không ký tự điều khiển, tối đa 4 KB.
  - `/appearance/import/check` (`actionLimits` 32 MB): một khe nhập duy nhất; khe đang kiểm tra hoặc đang giữ thì trả 409. `parseBundle` kiểm tra `format`/`version`, cấu hình qua `sanitizeAppearance(..., { strict: true })`, từng asset qua đúng các luật của upload (kind, `userPackNameOk`, mẫu `UPLOAD_FILE`, `charIdOk`, base64, `validatePng`), trùng file, trùng tên nhân vật khác hoa thường, đủ 4 pose bắt buộc cho mỗi nhân vật, manifest phải thuộc một bộ có trong gói. Cứ 20 PNG thì nhường event loop bằng `setImmediate`. Quota (50 bộ, 20 MB) tính cho cả `keep` và `overwrite` trên danh mục sau khi gộp (`fitsQuotaAll`, dùng chung với upload); cả hai đều vượt thì từ chối. Gói hợp lệ được giữ trong bộ nhớ dưới `importId` 5 phút. Phản hồi: số bộ mới/trùng tên, từng bộ (số file, dung lượng, name, license), các trường cấu hình sẽ đổi, `hasSessions`, cảnh báo bộ được dùng mà gói và máy đều không có, kết quả quota.
  - `/appearance/import/commit {importId, onConflict, scope}`: `importId` sai, đã dùng hoặc hết hạn thì 410. Dưới khóa ghi: quét lại, tính lại quota, chép `appearance.json` sang `.bak` (chỉ khi `scope: all`), ghi từng bộ vào `data/assets/<kind>/.import-<importId>-<bộ>/` rồi kiểm tra lại bằng `scanSet`/`scanPack` + `commitProblem`, sau đó rename từng bộ (`renameRetry`), bộ trùng tên khi `overwrite` được chuyển vào `data/assets/.bak/<importId>/<kind>/<bộ>`. Mỗi rename ghi vào nhật ký; lỗi thì đảo ngược đúng nhật ký, xóa thư mục tạm, giữ nguyên `appearance.json`, báo lỗi `Busy` ("đóng Explorer…"). Cấu hình ghi sau cùng; `bySession` của máy này được giữ khi gói không có. Commit lỗi thì gói vẫn được giữ để thử lại. Chỉ giữ 3 thư mục `.bak/<importId>` mới nhất. Sau nhập: quét lại, `rev++`, `route()` broadcast.
  - Thư mục `.import-*` bị bỏ lại (server chết giữa chừng) được lượt quét dọn sau 1 giờ như `.staging-*`.
- **Trang** (`public/appearance.html`, `.js`, `.css`): tab "Sao lưu". Xuất: ô "Giữ gán nhân vật theo phiên", nút "Xuất file" (fetch có header token, `Blob` + `URL.createObjectURL` + thẻ `a download="office-appearance-YYYYMMDD.json"`, rồi `revokeObjectURL`), danh sách mục bị bỏ. Nhập: chọn file, cảnh báo khi trên 10 MB, đọc bằng `FileReader` một lần, gửi nguyên văn trong `{"bundle": …}` (không parse lại trên trang), xem trước (bảng bộ mới/trùng tên, cấu hình đổi, cảnh báo, quota), chọn "Giữ bản hiện có"/"Ghi đè", ô "Chỉ nhập asset, giữ cấu hình máy này", nút "Nhập" và "Hủy". Mọi chuỗi từ gói qua `textContent`.
- **Khóa i18n**: 48 khóa mới (`AgentOffice.Appearance.Tab.Backup`, `.Export.*`, `.Import.Error.*`, `.Backup.*`) ở cả ba file locale. README thêm mục "Export and import the look".

Quyết định khi làm:
- Thêm action nhỏ `/appearance/import/cancel {importId}` (không có trong danh sách bước): với luật 409, nếu không có nó thì chọn file khác hoặc bấm "Hủy" sẽ bị chặn 5 phút. Chỉ hủy được khi đúng `importId` đang giữ.
- 409/410 trả qua `{ status, body: { ok: false, error, errorKey } }` của module (bọc `withStatus`), nên `server.js` không phải sửa.
- Với `onConflict: keep`, bộ trùng tên không được ghi ra thư mục tạm (kết quả giống hệt bước 5, ít ghi đĩa hơn).
- Bộ nhập vào có dấu `.uploaded` (hiện nguồn "Tải lên"), vì nó đi qua cùng các bước kiểm tra như upload. Manifest được ghi lại ở dạng `JSON.stringify({name, license}, null, 2)`: sha256 giống hệt khi file gốc ở dạng đó; file gốc có định dạng khác thì nội dung (name, license) giống, byte có thể khác.
- Tên file trong mục bị bỏ (`interact.png` trong nhân vật chép từ bộ gốc) không được liệt kê trong `skipped`: chúng không bao giờ là một phần của bộ.

Kiểm thử:
- `test/appearance.test.js` thêm 10 test: xuất rồi nhập vào `DATA_DIR` trống (cấu hình giống, PNG và `manifest.json` giống sha256, `bySession` không đi theo); PNG giả và 20 kiểu mục sai khác (đường dẫn ra ngoài, tên thiết bị, `Default`, thiếu pose, trùng hoa thường, manifest lạ/quá 4 KB, PNG 1024×1024…) làm cả gói bị từ chối, `data/` không đổi; gộp `a`,`b` + `c`; `keep` không ghi đè; `overwrite` cất bộ cũ vào `.bak/<importId>`, chỉ giữ 3 `.bak`; `scope: assets` giữ `appearance.json` và `.bak` của nó từng byte; `scope: all` giữ `bySession` máy này, gói có `bySession` thì thay; `EBUSY` mãi ở bộ thứ hai: bộ thứ nhất đảo ngược, cây và cấu hình như cũ, gói vẫn giữ để thử lại; `EBUSY` hai lần rồi thành công; 409 (kể cả hai check cùng lúc), 410 cho id sai/đã hủy/hết hạn (giả `Date.now` +5 phút); bộ thả tay có PNG 1024×1024 và nhân vật 600×600 bị bỏ và liệt kê trong `skipped`, gói xuất ra nhập được; tên phòng `<img src=x onerror=...>` nhập như văn bản, màu `red;background:url(...)` và các cấu hình sai khác làm cả gói bị từ chối; check gói ~25 MB (48 PNG ~400 KB) không chặn event loop quá 100 ms (`monitorEventLoopDelay`); server thật: `handleRaw` không trả `/appearance/export`, không token hoặc token trong URL nhận 403, phản hồi `application/json` không `Content-Disposition`, body 33 MB nhận 413, xuất từ office A rồi nhập vào office B (`DATA_DIR` khác) qua HTTP cho `rooms`, `theme`, `characterSet`, `scheduler` của `/state` giống nhau và ảnh nhân vật phục vụ đúng byte.
- `OFFICE_TEST_PORT=4410 npm test`: 296 test, 291 pass, 0 fail, 5 skip (các test chỉ chạy trên macOS/Linux, có từ trước).
- Máy thật, cổng 4410 với Chrome headless qua DevTools protocol: office A có bộ `demo` và phòng P1 "Kho bí kíp" màu `#2a9d8f`, xuất qua HTTP; office B mở tab "Sao lưu", chọn file bằng ô chọn file thật, trang hiện xem trước ("1 bộ mới", "Cấu hình sẽ đổi: characterSet, rooms"), bấm "Nhập": `rooms`, `theme`, `characterSet`, `scheduler` của `/state` giống office A; nút "Xuất file" tải về `office-appearance-20261206.json`; không có lỗi nào trong console. Ảnh: [`plans/reports/images/appearance-phase5/backup-preview.png`](../reports/images/appearance-phase5/backup-preview.png).
- Bước `JSON.parse` một lần của body trong `readJson` vẫn đồng bộ (đã chấp nhận trong Risk); phép đo 100 ms ở trên chỉ tính phần kiểm tra.

Không còn việc chờ máy thật.
