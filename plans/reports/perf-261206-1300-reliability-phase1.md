# Số đo phase 1: đường đi của hook (instance thử 4394)

Đo ngày 2026-12-06 trên máy dev (Windows 11, Node 26), bằng script tải tạm trong scratchpad. Script không thuộc repo.

## Kịch bản

- Instance thử ở cổng 4394. Thư mục home, data và projects đều tạm.
- Một transcript chính 40 MB, và một workflow có 24 transcript agent, mỗi cái 2 MB.
- Một trang xem qua SSE, để server thật sự dựng và gửi snapshot.
- 3000 sự kiện hook (UserPromptSubmit, PreToolUse, PostToolUse) chia cho 6 phiên, gửi liên tục trong khoảng 1,4 s.
- 20 lần chạy hook thật (`node hooks/send-event.cjs`), đo riêng.

## Kết quả (sau khi sửa)

| Chỉ số | Kết quả | Ngưỡng trong plan |
|---|---|---|
| `handleEvent` p95 | 0,04 ms (max 0,23 ms) | < 5 ms |
| Round-trip hook thật, p95 (tính cả khởi động `node`) | 43 ms (p50 28 ms) | < 50 ms |
| Round-trip phía server khi tải, p95 | 2 ms | — |
| Event loop p99 (độ phân giải 10 ms) | 34–35 ms | < 100 ms |
| Byte đọc trong một nhịp quét, max | 4 MB (4 194 304) | ≤ 4 MB |
| Thời gian một nhịp quét, p95 | 22,6 ms | — |
| Số broadcast trong một phút (3000 sự kiện) | 17 | ≤ ~7 mỗi giây |
| Kích thước snapshot | ~40 KB | — |

- Model và context của phiên chính có ngay sau nhịp quét đầu tiên.
- Output của workflow (240 token) đúng sau khi quét xong khoảng 56 MB, tức khoảng 15–20 s với 4 MB mỗi giây. Plan đã chấp nhận độ trễ này.

## Tìm PID

- Phép đi ngược cây tiến trình trong hook SessionStart tìm đúng `claude.exe` sau 623 ms, chạy từ một phiên Claude Code thật trên máy này.
- Bản phía server (truy vấn theo từng PID) mất 671 ms, thay cho việc liệt kê toàn bộ tiến trình như trước. Bản cũ có thể mất hơn 10 s trên máy bận.

## Số "trước"

Bản code cũ không có công cụ đo. Theo cách đo bằng tay trong báo cáo review, mỗi sự kiện phải đọc phần transcript mới một cách đồng bộ (tới 4 MB mỗi lần), và mỗi sự kiện gửi một snapshot đầy đủ.

## Còn phải làm trên máy office thật

- Chạy `/debug/perf?reset=1`, làm việc bình thường 15 phút, rồi đọc `/debug/perf`. Mục tiêu: round-trip hook p95 < 50 ms, event loop p99 < 100 ms, kể cả khi có workflow.
- Cập nhật hook theo `docs/hooks-setup.md`: chỉ SessionStart chạy async (in lại khối cấu hình bằng `node lib/hook-manifest.js`). Sau đó khởi động lại server.
- Kiểm tra phiên bản ccusage global. Máy dev không cài ccusage global, nên trang hiện cảnh báo dùng `npx`.
