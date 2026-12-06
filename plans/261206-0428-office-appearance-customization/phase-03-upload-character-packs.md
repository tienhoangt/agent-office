---
phase: 3
title: "Upload bộ nhân vật"
status: todo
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
