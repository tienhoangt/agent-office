# Đợt 3: kết nối nguồn

Màn Stitch tham chiếu: 06 (Jira), 07 (GitLab), 08 (Google Chat & Webhook).

- intake-scheduler quét định kỳ (mặc định 30 giây) và đưa mục mới vào Bảng công việc hoặc giao thẳng cho một phòng.
- Thông tin đăng nhập lấy từ cấu hình sẵn có của các skill jira, gitlab, google-chat. Form trên trang chỉ chỉnh JQL/bộ lọc, chu kỳ quét và hướng điều phối. Token chỉ hiện dạng "đã cấu hình" và không bao giờ đi qua trang.
- Webhook: endpoint local `/hooks/<tên>` nhận POST JSON và tạo task.
- Mỗi nguồn có nút "Kiểm tra kết nối".
