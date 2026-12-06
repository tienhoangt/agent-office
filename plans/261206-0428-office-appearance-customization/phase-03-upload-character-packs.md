---
phase: 3
title: "Upload bộ nhân vật"
status: done
priority: P2
effort: "1-1.5d"
dependencies: [1, 2]
---

# Phase 3: Upload bộ nhân vật

## Goal

Tạo hoặc cập nhật một bộ nhân vật ngay trên trang. Có thể chọn từng PNG hoặc cả thư mục, xem trước, rồi lưu. Server kiểm tra mọi file. Cách thả thư mục tay (phase 1) vẫn chạy song song và **[Red Team]** dùng chung đúng các kiểm tra của phase này.

## Context

- Mọi action đi qua `readJson(req, res, PAGE_BODY_MAX, …)` (`server.js:1803`) và được nối bằng `broadcast()` (`server.js:1805`). Phase 1 đã thêm `moduleLimits`, nên phase này chỉ khai báo `actionLimits`.
- **[Red Team]** Phase 2 tạo `public/appearance.*` và sửa `lib/appearance.js`, nên phase này làm sau phase 2, không song song.

## Files

- Modify: `lib/appearance.js`: `actionLimits`, action `/assets/upload`, `/assets/commit`, `/assets/delete`; hàm thuần `validatePng`
- Modify: `public/appearance.html`, `public/appearance.js`: tab "Bộ nhân vật"
- Modify: `test/appearance.test.js`

## Steps

1. **Giới hạn body theo action:** `actionLimits: { '/assets/upload': 1024 * 1024 }`. Các action khác giữ 64 KB. Trần 32 MB nằm ở `server.js` (phase 1).
2. **[Red Team] Upload theo lô có commit, không bao giờ lộ bộ dở dang:**
   - Trang tạo một `uploadId` ngẫu nhiên (`^[a-z0-9]{16}$`). Mỗi request `/assets/upload` gửi một file: `{kind, pack, uploadId, file:'<pose>.png', data:'<base64>'}`. Server kiểm tra file bằng `validatePng` rồi ghi vào `data/assets/<kind>/.staging-<uploadId>/`. Danh mục không quét thư mục bắt đầu bằng dấu chấm, nên bộ dở dang không bao giờ hiện ra.
   - Sau file cuối, trang gửi `/assets/commit {kind, pack, uploadId}`. Dưới khóa ghi của phase 1, server kiểm tra lại cả bộ (đủ 4 pose bắt buộc với nhân vật, quota trên kết quả sau khi gộp = hiện có − bộ bị thay + bộ mới), rồi:
     - nếu bộ chưa có: rename `.staging-<uploadId>` → `<pack>`;
     - nếu bộ đã có: trước hết chép sang thư mục staging các pose của bộ cũ mà lần này không upload (cập nhật một phần giữ nguyên pose cũ), rồi rename bộ cũ → `.trash-<uploadId>`, rename bộ mới vào chỗ, và xóa `.trash-<uploadId>`; lỗi ở bước rename thứ hai thì rename bộ cũ trở lại.
   - Mọi rename dùng chung hàm `renameRetry` (thử lại tối đa 10 lần, chờ 50-200 ms tăng dần, khi gặp `EPERM`/`EBUSY`/`EACCES`), cũng dùng ở phase 5. Hết lượt thì báo "Đóng Explorer hoặc ứng dụng đang mở `data/assets` rồi thử lại".
   - Sau commit: gọi quét lại danh mục ngay (phase 1, bước 4), tăng `rev`.
   - Thư mục `.staging-*` và `.trash-*` cũ hơn 1 giờ bị xóa lúc khởi động và ở mỗi lượt quét.
3. **Kiểm tra PNG `validatePng(buf, kind)`** (hàm thuần, có test; phase 1 dùng cho bộ thả tay, phase 5 dùng cho gói nhập):
   - 8 byte chữ ký PNG; chunk đầu là `IHDR`; chiều rộng và cao từ 16 đến 512;
   - dung lượng tối đa 512 KB;
   - **[Red Team]** duyệt mọi chunk: độ dài hợp lệ và CRC đúng (bảng CRC32 viết trong module, không dựa vào `zlib.crc32` vì `engines` là `node >=18`); `IEND` là chunk cuối và không có byte thừa sau nó; từ chối `acTL`/`fcTL`/`fdAT` (APNG chưa thuộc phạm vi); chỉ nhận chunk bắt buộc (`IHDR, PLTE, IDAT, IEND`) cùng danh sách phụ `tRNS, gAMA, cHRM, sRGB, iCCP, pHYs, tEXt, iTXt, zTXt`, với tổng chunk văn bản tối đa 4 KB. Bộ gốc chỉ dùng `gAMA, PLTE, tRNS`, nên đều qua;
   - tên file nằm trong danh sách pose (`idle, back, think, talk, cheer0, cheer1, walk0..walk7`), với furniture và emotes thì nằm trong danh sách slot của phase 4;
   - tên bộ theo quy tắc của phase 1 (kể cả tên thiết bị Windows và trùng bộ gốc không phân biệt hoa thường).
4. **Gợi ý kích thước:** nếu ảnh không cùng tỉ lệ 3:4 với bộ gốc (96×128) thì vẫn nhận, nhưng trả kèm cảnh báo. Trang hiển thị bằng `object-fit: contain` để không méo hình.
5. **Xóa bộ:** `/assets/delete` nhận `{kind, pack}`, chỉ xóa bộ người dùng, **[Red Team]** kể cả bộ `valid: false` (bộ thả tay hỏng, bộ vượt quota), dưới khóa ghi, bằng rename sang `.trash-*` rồi xóa. Các mục gán đang trỏ tới bộ bị xóa cũng được gỡ khỏi `appearance.json`. Sau đó quét lại danh mục và tăng `rev`.
6. **Trang, tab "Bộ nhân vật":**
   - nút chọn file (`multiple`, `accept="image/png"`) và nút chọn thư mục (`webkitdirectory`);
   - lưới 14 ô pose, ô nào thiếu hiện "dùng thay: idle";
   - xem trước animation đi bộ và ăn mừng bằng chính đồng hồ khung hình của bản đồ;
   - nút "Lưu bộ" gửi lần lượt từng file, hiện tiến độ, rồi gửi commit. Đóng tab giữa chừng thì bộ cũ vẫn nguyên, phần dở dang bị dọn sau 1 giờ;
   - danh sách bộ hiện có, kèm nguồn (gốc / upload / thư mục), license nếu có `manifest.json`, **[Red Team]** và trạng thái `không hợp lệ: <lý do>` cùng nút xóa;
   - **[Red Team]** id bộ, lý do lỗi và các trường `manifest.json` chỉ được gán qua `textContent`.

## Verification

- Test:
  - từ chối PNG giả (đổi đuôi từ JPG), PNG 1024×1024, tên pose lạ, tên bộ trùng bộ gốc (kể cả `maleperson`), tên `aux`, vượt quota; ghi đúng file khi hợp lệ;
  - **[Red Team]** từ chối PNG có CRC sai, có byte thừa sau `IEND`, có chunk `acTL`; nhận mọi PNG gốc trong `public/assets`;
  - **[Red Team]** trước khi commit, danh mục không có bộ mới; upload lại một bộ đã gán chỉ đổi URL sau commit, không có lúc nào chỉ còn 4 pose;
  - **[Red Team]** `renameRetry` với hàm rename giả ném `EBUSY` hai lần rồi thành công thì commit thành công; ném mãi thì bộ cũ còn nguyên.
- Instance 4394: upload thư mục `femalePerson` dưới tên `my-person`, bộ đó hiện trong danh sách và gán được ở phase 2. Upload chỉ 4 pose bắt buộc, nhân vật vẫn đi lại được (dùng `walk0` hoặc `idle` thay).
- Gửi body 2 MB tới `/assets/upload` thì nhận 413. Body 2 MB gửi tới `/move` vẫn bị giới hạn 64 KB như cũ.

## Risk / Rollback

- Rủi ro: dữ liệu base64 làm tăng dung lượng khoảng 33%. Giới hạn 512 KB mỗi PNG cộng body 1 MB đã tính phần này.
- **[Red Team]** Rủi ro: Windows Defender hoặc Explorer giữ handle làm rename thất bại. Giảm thiểu: `renameRetry`, và bộ cũ luôn được khôi phục khi thất bại.
- Rollback: gỡ ba action. Bộ đã commit vẫn nằm trong `data/assets` và dùng được như bộ thả thư mục.

## Kết quả khi làm (2026-12-06)

Làm theo bố cục bộ của phase 2: một lần upload tạo hoặc cập nhật cả một bộ `data/assets/characters/<bộ>/<nhân vật>/<pose>.png`.

**Đã làm**
- `lib/appearance.js`:
  - `actionLimits: { '/appearance/assets/upload': 1 MB }`; mọi action khác vẫn 64 KB (trần 32 MB ở `server.js`, phase 1).
  - `/appearance/assets/upload {kind, pack, uploadId, file, data}`: `file` là `<nhân vật>/<pose>.png` với bộ nhân vật, `<slot>.png` với đồ đạc/emote (phase 4 dùng lại). Kiểm tra tên bộ (`userPackNameOk`: chữ thường, không `default` kể cả khác hoa thường, không tên thiết bị Windows), tên nhân vật (`charIdOk`), tên pose trong danh sách 14 pose, base64, rồi `validatePng` (chữ ký, CRC từng chunk, 16-512 px, ≤ 512 KB, không APNG, không byte thừa sau `IEND`, allow-list chunk, chữ ≤ 4 KB). Ghi vào `data/assets/characters/.staging-<uploadId>/` dưới khóa ghi; tối đa 4 lần upload mở cùng lúc, 20 MB mỗi lần; hai tên nhân vật chỉ khác hoa thường bị từ chối. Ảnh không theo tỉ lệ 3:4 vẫn nhận, phản hồi kèm `warning`/`warningKey`.
  - `/appearance/assets/commit {kind, pack, uploadId, replace}` dưới khóa ghi: nếu bộ đã có và không `replace` thì chép sang staging các pose/nhân vật cũ không gửi lại và `manifest.json`; kiểm tra cả bộ bằng chính `scanSet`/`scanPack` của danh mục (mỗi nhân vật upload phải đủ `idle/back/think/talk`); quét lại rồi kiểm tra quota trên danh mục sau khi gộp bằng chính `applyQuota` (không đẩy bộ hợp lệ nào ra ngoài); rename vào chỗ (bộ cũ → `.trash-<uploadId>`, bộ mới vào, lỗi thì rename bộ cũ trở lại); dọn staging khi lỗi; quét lại ngay, `rev++`. Bộ vừa commit được tin là đã chép xong (không chờ cửa sổ 2 s), nên hiện ngay.
  - Rename qua `renameRetry` (10 lần, 50-200 ms); hết lượt khi `EPERM/EBUSY/EACCES` thì báo "đóng Explorer hoặc ứng dụng đang mở data/assets rồi thử lại".
  - `/appearance/assets/delete {kind, pack}`: xóa mọi bộ người dùng danh mục liệt kê, kể cả bộ không hợp lệ (tên sai, thiếu pose, vượt quota), bằng rename sang `.trash-*` rồi xóa, dưới khóa ghi. Bộ đang dùng bị xóa thì `characterSet` về `default`; pack đồ đạc/emote đang dùng thì `theme.<kind>` về `null`. Quét lại, `rev++`.
  - Lượt quét 10 s chạy dưới khóa ghi (không bao giờ thấy bộ đang giữa hai rename); mỗi lượt quét (và lúc khởi động) xóa `.staging-*`/`.trash-*` cũ hơn 1 giờ (trừ upload đang gửi).
  - Danh mục có thêm `source`: `builtin`, `upload` (file đánh dấu `.uploaded` do commit ghi), `folder`.
  - Lỗi trả khóa resource (`AgentOffice.Appearance.Error.*`, lý do PNG `AgentOffice.Appearance.Png.*`).
- `public/appearance.{html,js,css}` (tab "Nhân vật"): khung "Tải lên bộ nhân vật": tên bộ (gợi ý từ tên thư mục bộ, danh sách bộ hiện có), tên nhân vật cho file chọn lẻ, nút chọn file (`multiple`, `accept="image/png"`) và chọn thư mục (`webkitdirectory`; thư mục chứa file là nhân vật), bỏ qua file không phải pose (ví dụ `interact.png`) hoặc quá 512 KB kèm danh sách; mỗi nhân vật một lưới 14 ô (ô thiếu ghi "dùng thay: idle/walk0"), xem trước đi bộ và ăn mừng theo đúng đồng hồ khung hình 100 ms của bản đồ; ô "Thay toàn bộ bộ cũ"; "Lưu bộ" gửi lần lượt từng file, hiện tiến độ, rồi commit, hiện cảnh báo tỉ lệ. Thẻ bộ hiện nguồn, license, lý do không hợp lệ, số nhân vật hỏng, nút "Tải thêm" và "Xóa" (có xác nhận). Mọi chuỗi đi qua `textContent`/`createElement`.
- 58 khóa mới trong cả ba file locale; README (mục dữ liệu) mô tả upload và xóa.

**Test**: `test/appearance.test.js` thêm 8 test (33 tổng): từ chối JPG đổi đuôi, PNG 1024×1024, CRC sai, byte thừa sau `IEND`, `acTL`, base64 hỏng, quá 512 KB, pose lạ, tên bộ `default`/`Default`/`aux`/`COM1`, nhân vật `con`, đường dẫn thoát; không staging gì cho file bị từ chối; trước commit danh mục không có bộ, sau commit hiện ngay và phục vụ được, pose thiếu dùng thay; upload lại bộ đang dùng chỉ đổi URL sau commit, giữ đủ 14 pose và nhân vật cũ, `replace` bỏ phần không gửi; `rename` giả ném `EBUSY` hai lần thì commit thành công, ném mãi thì bộ cũ còn nguyên, không sót staging/trash; quota 50 bộ tính trên kết quả; xóa bộ hỏng/tên sai/bộ đang dùng/pack emote đang dùng, không xóa được `default`/`..`; dọn staging/trash cũ. Test server thật (cổng test): body 2 MB tới upload và `/move` nhận 413, 100 KB tới `/move` nhận 413, 700 KB tới upload được đọc rồi bị từ chối bởi kiểm tra PNG; upload thư mục `femalePerson` dưới tên `my-person` qua HTTP, hiện ngay, dùng được và gán được; upload chỉ 4 pose thì `walk3` dùng `idle`; xóa bộ đang dùng thì về `default`. `OFFICE_TEST_PORT=4410 npm test`: 223 test, 218 pass, 5 skip (chỉ chạy trên macOS/Linux), 0 fail.

**Kiểm tra thật trên máy (server tạm cổng 4410, Chrome headless qua DevTools cổng 4411)**: trên `appearance.html`, chọn 4 file của `robot` với tên nhân vật `tinman` → lưới 14 ô, 10 ô "dùng thay: idle", lưu bộ `solo`; chọn thư mục bộ `giangho` (hai nhân vật `femalePerson`, `zombie`) → tên bộ tự điền `giangho`, 28 ô, bỏ qua 2 `interact.png`, ảnh đi bộ đổi khung theo đồng hồ; lưu xong thẻ bộ hiện "Nguồn: tải lên"; xóa `solo` qua nút trên thẻ. Không lỗi console (ngoài `favicon.ico` 404 có sẵn).

**Quyết định**
- Đường action dùng tiền tố của module `/appearance/assets/{upload,commit,delete}` (như mọi action khác của module) thay vì `/assets/...`, để không lẫn với cây file tĩnh `/assets/`.
- Commit mặc định gộp (giữ pose và nhân vật cũ không gửi lại, đúng bước 2), thêm `replace: true` (ô "Thay toàn bộ bộ cũ") vì chủ nhân muốn upload "tạo hoặc thay" cả bộ và đây là cách duy nhất để bỏ một nhân vật khỏi bộ trên trang.
- Upload chặt hơn bộ thả tay: mọi nhân vật trong lần commit phải đủ 4 pose bắt buộc (bộ thả tay chỉ cần một nhân vật hợp lệ).
- Theo bố cục bộ, tên bộ chỉ cần khác `default` (không phân biệt hoa thường vì chỉ nhận chữ thường); `maleperson` không còn là tên bộ gốc nên được nhận làm tên bộ, còn `malePerson` là tên nhân vật hợp lệ trong bộ (để chép nhân vật gốc).
- Nguồn "upload" được nhận biết bằng file `.uploaded` (danh mục bỏ qua file chấm), không cần thêm trường vào cấu hình.
- Tab hiện có tên "Nhân vật" (phase 2); khung upload nằm ngay dưới danh sách bộ trong tab này.

**Còn lại trên máy thật**: không.
