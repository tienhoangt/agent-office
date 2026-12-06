---
phase: 5
title: "Xuất và nhập cả bộ giao diện thành một file"
status: todo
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
