# Đợt 2: bảng công việc

Màn Stitch tham chiếu: 05 (Bảng công việc), 09 (Tạo công việc), 10 (Chi tiết công việc).

- Thanh chuyển chế độ xem: Sơ đồ phòng / Bảng công việc.
- Task lưu trong `data/tasks.json` với các trường: id, nguồn, tiêu đề, mô tả, prompt, ưu tiên, tên session, trạng thái, phòng, session gắn kèm, thời điểm nhận.
- Bảng có dải KPI, bộ lọc theo nguồn và các cột như trong mockup.
- Tạo công việc thủ công.
- Chi tiết công việc gồm:
  - Prompt, có nút sao chép.
  - Log chạy (sự kiện của task cùng log của phiên đã gắn).
  - Khung điều phối: chọn phòng, chọn thư mục, rồi bấm "Điều phối & chạy" để mở phiên claude mới với prompt. Phiên vào đúng phòng và tự gắn với task, đối chiếu qua session id đầu tiên xuất hiện từ cửa sổ vừa mở.
