---
phase: 3
title: "Thống kê chi phí và token theo dự án, theo ngày"
status: todo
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
