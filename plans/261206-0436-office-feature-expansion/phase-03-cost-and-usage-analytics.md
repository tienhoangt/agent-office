---
phase: 3
title: "Thống kê chi phí và token theo dự án, theo ngày"
status: done
priority: P2
effort: "1.5d"
dependencies: [2, 4]  # chỉ để ánh xạ tên dự án; nếu chưa có thì hiện tên mã hóa
---

# Phase 3: Thống kê chi phí và token theo dự án, theo ngày

## Goal

Có trang "Chi phí" cho xem chi phí và token theo ngày, theo dự án và theo model trong 30 ngày, kèm phần của Codex. Số liệu lấy từ ccusage, chạy ngầm, và không làm office giật.

## Context

- Hiện tại (`server.js:1166-1283`) office chạy `ccusage daily --since today`, `session` và `blocks`. Trang chỉ có con số hôm nay, block 5 giờ và chi phí từng phiên đang mở.
- Theo [research](../reports/researcher-261206-1134-codex-ccusage.md), đã chạy thử ccusage 20.1.2:
  - `ccusage claude daily --instances --json` trả về `{"projects": {"<tên-thư-mục-mã-hóa>": [{date, project, totalCost, inputTokens, outputTokens, cacheCreationTokens, cacheReadTokens, totalTokens, modelsUsed, modelBreakdowns}]}}`. Tên dự án ở dạng mã hóa (ví dụ `N--claude-office`), không phải đường dẫn thật.
  - `ccusage codex daily --json` có số liệu Codex nhưng **không tách theo dự án**. Field JSON chưa được kiểm chứng.
  - Báo cáo chung `ccusage daily` gộp khoảng 20 loại agent, nên office hiện phải lọc model `claude-*` (`claudeCost`, `server.js:1272`).
- Một lần chạy ccusage mất khoảng 20 s CPU. Không được chạy thêm theo kiểu "mỗi lần mở trang".

## Files

- Create: `lib/usage-analytics.js`: chạy và cache báo cáo 30 ngày; ánh xạ tên dự án mã hóa sang đường dẫn thật
- Modify: `server.js`: dùng chung `runCcusage`, chuyển nó sang `lib/ccusage.js` để hai nơi cùng gọi
- Create: `lib/ccusage.js`: `runCcusage`, `ccusageCommand`, kiểm tra phiên bản (chuyển nguyên từ `server.js`); **[Red Team] làn analytics bắt buộc có ccusage global từ 20.1 trở lên** (vì cần subcommand `claude`). Thiếu thì trang usage báo "Cần cài ccusage ≥ 20.1 (npm i -g ccusage)". Làn analytics không bao giờ fallback sang `npx` với `shell: true` (`server.js:1203`)
- Create: `public/usage.html`, `public/usage.js`, `public/usage.css`
- Modify: `server.js`: thêm `usage.html` vào `TOKEN_PAGES`
- Create: `test/usage-analytics.test.js`

## Steps

1. **Chuyển phần ccusage sang `lib/ccusage.js`**, giữ nguyên hành vi. Thêm tham số chọn agent (`claude` hoặc `codex`), để gọi được `ccusage claude daily …` và `ccusage codex daily …`.
2. **Báo cáo 30 ngày:**
   - Chạy `claude daily --instances --since <30 ngày> --json --offline -z <TZ>`, và `codex daily --since … --json` nếu có dữ liệu Codex.
   - Chạy ngầm khi khởi động, sau đó mỗi 30 phút, chỉ khi có người xem trang usage hoặc trang chính. Thêm nút "Làm mới" có chống bấm lặp.
   - Kết quả cache vào `data/usage-cache.json`, để khởi động lại vẫn có số ngay.
   - **[Red Team]** Có hai làn chạy riêng. Làn "live" giữ nguyên `refreshCosts` và `refreshBlock` như hiện nay, kể cả việc chạy song song. Làn "analytics" chạy tối đa một tiến trình, với timeout 120 s, và chỉ chạy khi làn live không bận. Như vậy báo cáo 30 ngày không bao giờ làm số liệu hôm nay hay block 5 giờ đứng hình.
3. **Tên dự án:**
   - Ánh xạ tên mã hóa sang đường dẫn thật, bằng `cwd` trong chỉ mục phiên (plan này, phase 4), hoặc trong history (phase 2). Nếu không có thì hiện tên mã hóa.
   - Tên tùy chọn do chủ nhân đặt trên trang, lưu ở một chỗ duy nhất là `data/usage-aliases.json`. **[Red Team]** Đã bỏ biến môi trường cho phần này.
4. **Codex theo dự án:** ccusage không tách Codex theo dự án, nên ở bước này chỉ hiện **tổng của Codex** theo ngày. Phần theo dự án của Codex làm ở phase 5, bằng cách đọc rollout và gộp theo `cwd`, và chỉ hiện nếu spike của phase 5 xác nhận được format.
5. **Trang `usage.html`:**
   - Thẻ tổng: hôm nay, 7 ngày, 30 ngày, so với kỳ trước.
   - Biểu đồ cột chồng theo ngày, mỗi màu một dự án; các dự án nhỏ gộp thành "khác".
   - Bảng dự án gồm chi phí, token vào và ra, cache, model chính; bấm vào một dòng để lọc biểu đồ.
   - Bảng model.
   - Chuyển giữa đơn vị USD và token.
   - Vẽ bằng SVG tự viết, không thêm thư viện. Trước khi viết biểu đồ, đọc skill `dataviz` để chọn màu và cách vẽ.
6. **[Red Team] Đã bỏ cảnh báo ngân sách**, vì nằm ngoài yêu cầu.

## Verification

- Test với JSON mẫu (lấy từ một lần chạy ccusage 20.1.2 thật, đã bỏ tên dự án): parse `projects` đúng; tổng theo ngày bằng tổng của các dự án; chỉ tính model `claude-*`; dữ liệu Codex rỗng hoặc lệnh lỗi thì phần Codex để trống, không làm hỏng phần Claude.
- Làn analytics: gọi refresh 5 lần liên tiếp chỉ tạo 1 tiến trình ccusage. Khi làn analytics đang chạy, `refreshBlock` vẫn chạy đúng mỗi 60 s.
- **[Red Team] XSS:** tên dự án hoặc alias chứa `<svg onload=…>` hiện dạng chữ thường. Nhãn trên biểu đồ được tạo bằng `createElementNS` và gán `textContent`, không bao giờ dựng từ chuỗi HTML hay SVG.
- Instance 4394: trang usage hiện số liệu trong ≤ 1 s nhờ cache; nút "Làm mới" chạy ngầm; `/debug/perf` không thấy event loop bị chặn trong lúc ccusage chạy.

## Risk / Rollback

- Rủi ro: ccusage đổi format JSON giữa các phiên bản. Office ghim tối thiểu 20.1, kiểm tra field khi đọc, và nếu thiếu field thì hiện "Không đọc được báo cáo ccusage (phiên bản X)".
- Rollback: gỡ trang usage. Phần chi phí trên trang chính vẫn chạy như cũ.

## Kết quả khi làm (2026-12-06)

**Đã làm:**
- `lib/ccusage.js`: chuyển nguyên `runCcusage`/`ccusageCommand`/kiểm tra phiên bản từ `server.js` (làn live giữ nguyên hành vi: bản global, thiếu thì `npx` kèm cảnh báo). Thêm `runAnalytics(agent, args)` cho làn analytics: chỉ `claude`/`codex`, bắt buộc ccusage (global hoặc `CCUSAGE_CLI`) có phiên bản đọc được và ≥ 20.1, chạy thẳng bằng `node`, không bao giờ `npx`/`shell`, timeout 120 s; thiếu hoặc cũ thì lỗi `AgentOffice.Usage.CcusageRequired` ("Cần cài ccusage ≥ 20.1 (npm i -g ccusage)").
- `lib/usage-analytics.js`: parse `claude daily --instances` (kiểm tra `projects`, `date`, `totalCost`; sai thì "Không đọc được báo cáo ccusage (phiên bản X)"), chỉ tính model `claude-*`; parse `codex daily` (`costUSD` hoặc `totalCost`, ngày ISO/`YYYYMMDD`/dạng chữ). Làn analytics: một tiến trình mỗi lúc (gọi trong lúc chạy thì dùng chung), chờ khi `costs.running`/`costs.blockRunning`, Claude rồi mới Codex (Codex chỉ chạy khi có `~/.codex/sessions` hoặc `CODEX_HOME`; lỗi Codex để trống phần Codex, không hỏng phần Claude). Chạy khi khởi động nếu cache cũ hơn 30 phút, sau đó mỗi 30 phút khi có trang chính (SSE) hoặc trang usage đang mở. "Làm mới" ngay sau một lần chạy (< 30 s) bị bỏ qua. Cache `data/usage-cache.json`, alias `data/usage-aliases.json` (chỉ một chỗ). Tên dự án: thư mục mã hóa → `cwd` của phiên mới nhất trong chỉ mục phiên.
- `server.js` (sửa nhỏ): dùng `createCcusage`, thêm module usage (`GET /usage`, `POST /usage/refresh`, `POST /usage/alias`, đều cần page token), `usage.html` vào `TOKEN_PAGES`.
- `public/usage.html|js|css`: thẻ hôm nay / 7 / 30 ngày so với kỳ trước, biểu đồ cột chồng SVG tự vẽ (7 dự án lớn nhất + "Khác", Codex chồng trên cùng), bảng dự án (bấm dòng để lọc, nút "Đặt tên"), bảng model, chuyển USD/token. Mọi chữ qua `textContent`/`createElementNS`. Nút "Chi phí" trên thanh điều hướng của mọi trang. 51 khóa i18n ở cả ba locale.
- README, `docs/labels-i18n.md`.

**Quyết định:**
- Lấy 60 ngày (30 ngày hiện + 30 ngày trước) để thẻ 30 ngày so được với kỳ trước; trang chỉ hiện 30 ngày.
- Thẻ tổng chỉ tính Claude; Codex có thẻ riêng và một lớp "Codex (tổng)" trên biểu đồ.
- `CCUSAGE_CLI` chỉ định rõ vẫn phải ≥ 20.1 với làn analytics (làn live vẫn dùng nó bất kể phiên bản như trước).
- Không có skill `dataviz` trong máy; bảng màu chọn theo Okabe-Ito (phân biệt được khi mù màu), "Khác" màu xám.

**Test:** `test/usage-analytics.test.js` 18 test (fixture `test/fixtures/ccusage-claude-daily.json` lấy từ một lần chạy ccusage 20.1.2 thật, tên dự án đã thay bằng `project-N`; tổng ngày = tổng các dự án; chỉ `claude-*`; Codex rỗng/lỗi/sai format; 5 lần refresh = 1 tiến trình; chờ làn live; alias `<svg onload=…>`; server thật với ccusage giả: block 5 giờ cập nhật trong lúc báo cáo 30 ngày đang chạy, khởi động lại trả cache < 1 s không chạy ccusage). `npm test` (cổng 4420): 281 test, 276 pass, 5 skip, 0 fail.

**Thử thật trên máy này:** máy không có ccusage global (chỉ có 20.1.2 trong cache npx), nên chạy server cổng 4420 với `CCUSAGE_CLI` trỏ vào bản đó, transcript thật, data tạm: 8 dự án, cả 8 ánh xạ được ra đường dẫn thật qua chỉ mục, tổng dự án = thẻ 30 ngày; "Làm mới" ngay sau lần chạy bị bỏ qua rồi chạy được sau 30 s; `/debug/perf` event loop p99 ≈ 20 ms. Edge headless: trang hiện số liệu, alias `<svg onload=alert(1)><b>x</b>` hiện dạng chữ ở bảng, chú thích và tooltip biểu đồ.

**Còn lại:** dữ liệu ccusage trên máy này nhỏ (một lần chạy ~0,1 s), nên chưa đo được event loop khi ccusage chạy lâu ~20 s trên máy nhiều transcript. Field JSON của `ccusage codex daily` khi có dữ liệu thật chưa kiểm chứng (máy chưa có Codex; Codex đang hoãn).
