---
phase: 6
title: "Theme Kiếm hiệp có sẵn và công tắc bộ theme"
status: done
priority: P2
effort: "0.5-1d"
dependencies: [4, 5]
---

# Phase 6: Theme Kiếm hiệp có sẵn và công tắc bộ theme

## Goal

Một giao diện kiếm hiệp đi kèm mã nguồn (máy nào cũng có, như giao diện gốc): bộ màu `kiemhiep`, sàn `stone`, bộ đồ đạc có sẵn `kiemhiep` vẽ bằng SVG, và một công tắc "Bộ theme: Mặc định | Kiếm hiệp" ở đầu tab "Văn phòng" để chuyển qua lại cả bộ trong một lần.

## Quyết định của chủ nhân (2026-12-06)

- Theme kiếm hiệp **nằm trong repo**, không phải gói người dùng.
- Chỉ vẽ bằng code những gì hôm nay đang vẽ bằng code: đồ đạc (10 slot của `FURNITURE_SLOTS`) và màu/sàn CSS.
- **Không** vẽ nhân vật và emote: chủ nhân sẽ thả hoặc nhập bộ nhân vật (ví dụ `giangho`) và bộ emote sau. Công tắc không đụng `characterSet`, gán nhân vật hay bộ emote.
- Phải có **chỗ chuyển qua lại rõ ràng** giữa bộ mặc định và bộ kiếm hiệp, hiện bộ nào đang dùng; sửa gì sau đó thì hiện "Tùy chỉnh". "Mặc định" trả lại giao diện gốc hoàn toàn (preset `default`, sàn `plain`, đồ đạc gốc, tên và màu phòng mặc định). Cả hai đi qua một action server dưới khóa ghi, trang hỏi xác nhận trước khi ghi đè tên/màu phòng. Trang Thiết lập có lối tới công tắc.

## Files

- Modify: `lib/appearance.js`: `PRESETS`, `FLOORS`, mục danh mục có sẵn cho bộ đồ đạc, chặn tên bộ có sẵn, `BUNDLES`/`bundleOf`, action `/appearance/bundle`, `bundle` trong `GET /appearance/config`
- Create: `public/assets/furniture/kiemhiep/<slot>.svg` (10 file)
- Modify: `public/style.css` (`:root.theme-kiemhiep`, `.floor-stone`), `public/office-theme.js`
- Modify: `public/appearance.html`, `public/appearance.js`, `public/appearance.css`, `public/settings.html`
- Modify: `public/locales/{vi,en,kiemhiep}.js`, `README.md`
- Create: `test/theme-bundle.test.js`

## Steps

1. Bộ màu `kiemhiep` trong `style.css`, đặt mọi biến mà `theme-light` đặt; chữ và màu trạng thái đạt 4.5:1 trên mọi nền.
2. Sàn `stone` (đá lát so le) thêm vào `FLOORS`, `OFFICE_FLOORS` và ô chọn sàn.
3. Bộ đồ đạc `kiemhiep`: 10 SVG gốc, cùng viewBox với symbol trong `index.html`; vào danh mục như mục `builtin` với URL có phiên bản; chọn được trong tab "Văn phòng"; không xóa được, không tính quota, không xuất; gói nhập nêu tên `kiemhiep` dùng bộ có sẵn.
4. Công tắc bộ theme + action `/appearance/bundle`.
5. Khóa i18n ba ngôn ngữ, README một dòng, test.

## Success Criteria

- [x] Chọn "Kiếm hiệp": bản đồ đổi màu, sàn, bàn ghế, tên và màu phòng trong một lần; chữ vẫn đọc rõ.
- [x] Chọn "Mặc định": về đúng giao diện gốc. Nhân vật và emote không đổi ở cả hai chiều.
- [x] Sửa một thứ sau khi chọn bộ: công tắc hiện "Tùy chỉnh".
- [x] Xuất rồi nhập một giao diện dùng `kiemhiep`: không mang file, máy nhập dùng bộ có sẵn.

## Kết quả khi làm (2026-12-06)

Đã làm đủ phạm vi, kể cả yêu cầu bổ sung của chủ nhân (công tắc hai chiều, trạng thái "Tùy chỉnh", lối từ trang Thiết lập).

- **Server** (`lib/appearance.js`):
  - `PRESETS` thêm `kiemhiep`, `FLOORS` thêm `stone`.
  - Bộ đồ đạc có sẵn: `builtinFurniture('kiemhiep')` đọc một lần lúc nạp module (không I/O trên đường snapshot), tạo mục `{ kind: 'furniture', id: 'kiemhiep', builtin: true, source: 'builtin', urls }` với URL `/assets/furniture/kiemhiep/<slot>.svg?v=<mtime>-<size>` (route tĩnh cache `/assets/` một ngày, nên URL đổi khi file đổi). Client dùng đúng đường `urls` → `<img>` như bộ PNG của người dùng, nên `app.js` không phải sửa; slot thiếu vẫn rơi về symbol.
  - `BUILTIN_IDS` + `userPackOk(kind, id)`: tên `kiemhiep` bị chặn cho bộ đồ đạc của người dùng ở upload (`checkTarget`), quét thư mục thả tay (liệt kê `reason: 'name'`, không phục vụ, vẫn xóa được), và nhập gói (asset hoặc manifest mang `furniture/kiemhiep` làm cả gói bị từ chối). Emote và bộ nhân vật vẫn đặt tên `kiemhiep` được.
  - `packUsable` nhận cả mục có sẵn, nên `/appearance/theme { furniture: 'kiemhiep' }` hợp lệ; `sanitizeAppearance` đã nhận tên này từ trước. Xuất bỏ qua mục `builtin` như bộ `default`; `importSummary` thấy bộ có sẵn nên không cảnh báo thiếu.
  - `BUNDLES` (`default`, `kiemhiep`), `bundleOf(config)` (khớp chính xác preset, sàn, đồ đạc, không ghi đè màu, đủ 7 tên và màu phòng; không thì `null`), action `/appearance/bundle { bundle }` ghi một lần qua `updateConfig` (khóa ghi, `.bak`), xóa ghi đè màu, đổi hue phòng ban có màu mới (`ctx.rehueDept`). `GET /appearance/config` trả thêm `bundle`.
  - Bộ kiếm hiệp: preset `kiemhiep`, sàn `stone`, đồ đạc `kiemhiep`; Đại sảnh `#d8c08e`, P1..P6: Thiếu Lâm `#e3b86a`, Võ Đang `#b9c7c9`, Nga Mi `#e2c1c0`, Cái Bang `#cbb08c`, Hoa Sơn `#b8cfa6`, Côn Lôn `#d5dde2`.
- **SVG** (`public/assets/furniture/kiemhiep/`): bàn điều phối sơn son viền vàng có cuộn trục, ấn triện, nghiên mực, bút lông và bồ đoàn đỏ; bàn viết gỗ có giấy chữ, nghiên, bút, đế nến (bản `desk-dev-active` có nến cháy và quầng sáng); bồ đoàn tròn; giá cuộn trục và sách đóng chỉ; bảng cáo thị; giá binh khí (thương, kiếm, đao, côn); bonsai tùng chậu men lam; trường kỷ gỗ đệm đỏ; bàn trà có ấm và chén. Toàn bộ là hình vẽ gốc, chỉ có hình khối (không script, không link ngoài), cùng viewBox với symbol.
- **CSS**: `:root.theme-kiemhiep` (giấy cũ/gỗ, chữ mực, son đỏ, ngọc, vàng; đặt đủ các biến của `theme-light` cộng `--ink`); nút disabled `opacity: .6` như light. `.floor-stone`: SVG data URL đá lát so le phủ lên `--floor`.
- **Trang**: thẻ "Bộ theme" đầu tab "Văn phòng" (hai nút `aria-pressed`, dòng trạng thái "Đang dùng: …" hoặc "Tùy chỉnh…", `confirm` trước khi đổi). Ô chọn bộ đồ đạc có mục "Kiếm hiệp (có sẵn)"; danh sách bộ có nút Xóa chỉ gồm bộ người dùng. Trang Thiết lập, thẻ Giao diện: nút "Đổi bộ theme: Mặc định / Kiếm hiệp →" tới `/appearance.html#office`.
- **i18n**: 12 khóa mới ở cả ba locale (`Office.Preset.Kiemhiep`, `Office.Floor.Stone`, `Pack.Builtin.Kiemhiep`, `Bundle.*`, `Error.BadBundle`, `Settings.Appearance.Bundle`). README thêm một dòng.

Quyết định khi làm:
- Phòng thông tin và phòng nghỉ không có trong `ROOM_KEYS` (không đổi tên được từ trang), nên bộ không đặt tên cho chúng; tên của chúng theo ngôn ngữ nhãn (giọng `kiemhiep` đã là "Thám đường"/"Tịnh thất"). Mở rộng `ROOM_KEYS` nằm ngoài phạm vi.
- Tên phòng của bộ kiếm hiệp là dữ liệu tiếng Việt (ghi vào `appearance.json`), không đổi theo ngôn ngữ nhãn, giống tên do chủ nhân gõ.
- Cả hai chiều công tắc đều xóa ghi đè màu (`vars`), để bộ màu hiện đúng; emote, nhân vật, `characterSet` giữ nguyên.
- Trước đây chưa có nút "Về giao diện mặc định" cho cả văn phòng (chỉ có nút đặt lại nhân vật và đặt lại phòng ban); nút "Mặc định" của công tắc là lối quay về đó, không thêm nút riêng.

Kiểm thử:
- `test/theme-bundle.test.js` (8 test): 10 SVG cùng viewBox với symbol và không có script/link; mục có sẵn trong danh mục với URL có phiên bản, thư mục thả tay tên `kiemhiep` bị đánh dấu `name`, upload bị từ chối, xóa chỉ xóa thư mục thả tay; theme nhận `kiemhiep`/`stone`/đồ đạc có sẵn và từ chối giá trị lạ; bộ màu đặt đủ biến của light và mọi màu chữ/trạng thái đạt ≥ 4.5:1 trên 8 nền, chữ phòng trên 7 màu phòng của bộ; chuyển sang kiếm hiệp rồi về mặc định (emote, gán nhân vật, `characterSet` giữ nguyên, đổi hue 6 phòng, `roomName`), sửa sau khi chọn thì `bundle: null`, bộ sai/`__proto__` bị từ chối; `bundleOf` chỉ nhận khớp chính xác; xuất giao diện dùng `kiemhiep` không có asset, nhập vào office trống không cảnh báo, `bundle` là `kiemhiep`, không ghi thư mục nào; gói mang file hoặc manifest dưới tên đó bị từ chối cả gói; trang có công tắc, `confirm` và khóa ở ba locale.
- `OFFICE_TEST_PORT=4410 npm test`: 304 test, 299 pass, 0 fail, 5 skip (các test chỉ chạy trên macOS/Linux, có từ trước).
- Máy thật, cổng 4410, Edge headless: server với thư mục tạm, `POST /appearance/bundle {bundle: 'kiemhiep'}` qua HTTP (page token), ba phiên Claude giả qua `/event` có chữ ký; chụp bản đồ, tab "Văn phòng" và trang Thiết lập rồi xem lại: chữ phòng, pill, sidebar, nút đọc rõ; đèn nến ở bàn có người. Ảnh: [`office-map-kiemhiep.png`](../reports/images/wuxia-theme/office-map-kiemhiep.png), [`appearance-bundle-switch.png`](../reports/images/wuxia-theme/appearance-bundle-switch.png).

Không còn việc chờ máy thật. Ghi chú: trang Thiết lập, Chi phí và Máy khác chưa áp bộ màu (cả light/night trước đây cũng vậy), nên vẫn giữ nền tối mặc định.
