---
title: AgentOffice theo bản Stitch mới (11 màn)
status: done (đã review, đã QC)
created: 2026-12-04
---

# AgentOffice theo bản Stitch mới

Nguồn thiết kế: Stitch project 3740615477220376577 (11 màn, tải ngày 2026-12-04).

## Quyết định của chủ nhân (2026-12-04)
- Chia 3 đợt.
- Chat với điều phối: hiện tin trao đổi thật từ transcript. Chỉ gửi được khi phiên đã đóng hoặc rảnh: khi đó phiên được mở lại bằng `--resume` kèm tin nhắn, trong một cửa sổ terminal.
- Jira/GitLab/Google Chat: dùng thông tin đăng nhập sẵn có của các skill. Token không bao giờ hiện ra, cũng không được lưu qua trang.
- "Điều phối & chạy": mở một phiên claude mới trong thư mục đã chọn, dùng prompt của task. Phiên đó vào đúng phòng đã chọn và được gắn với task.

## Các đợt
| Đợt | Nội dung | Trạng thái |
|---|---|---|
| [1](phase-01-main-screen.md) | Màn chính: Phòng thông tin trên bản đồ, đổi tên session, bong bóng phản hồi, chat, tab Log có bộ lọc, tab Phòng có số chỗ | xong ([báo cáo](../reports/office-main-261204-1122-phase1.md)); thêm Gemini/agy hiện thành subagent robot, prompt dài đi qua file tạm |
| [2](phase-02-task-board.md) | Bảng công việc, Tạo công việc, Chi tiết công việc, giao phòng và chạy | xong ([báo cáo](../reports/office-tasks-261204-1122-phase2.md)) |
| [3](phase-03-sources.md) | Kết nối nguồn Jira, GitLab, Google Chat, Webhook; intake-scheduler quét định kỳ | xong ([báo cáo](../reports/office-sources-261204-1122-phase3.md)); 4 kênh để tắt, chu kỳ mặc định 60 s |

Server 4317 đã khởi động lại với bản ghép đủ 3 đợt (2026-12-04).

Review 2 lớp (Gemini + Opus) đã xong: [báo cáo](../reports/code-reviewer-261204-1359-office-review.md), gồm 3 BLOCKER, 15 WARNING, ~20 NIT. Đã sửa hết trong một lượt. QC đạt cả 9 nhóm: [báo cáo QC](../reports/tester-261204-1408-review-fix-qc.md). Token trang giữ nguyên qua các lần khởi động lại.

## Tiêu chí hoàn thành chung
- Giao diện bám theo các màn Stitch. Phần chưa có dữ liệu thật phải hiển thị trạng thái rỗng, không bịa dữ liệu.
- Mọi thao tác có tác dụng phụ đều phải qua token trang + kiểm tra origin, giống các action hiện có.
- Không lộ token hay credential nào ra trang hoặc log.
