# Đợt 1: màn chính

Màn Stitch tham chiếu: 01 (chính), 02 (tab Log), 03 (tab Phòng), 04 (lọc), 11 (chat).

## Việc cần làm
1. **Phòng thông tin trên bản đồ.** Hàng trên gồm 3 phòng: Hội trường, Phòng thông tin, Phòng nghỉ.
   - Phòng thông tin có 4 kênh (Hook, Jira, GChat, GitLab), nhãn "Lịch 30s" và bàn của intake-scheduler.
   - Ở đợt này kênh hiển thị "chưa kết nối"; dữ liệu thật thuộc đợt 3.
   - Sidebar thêm mục "Phòng thông tin 0/1".
2. **Đổi tên session.** Bấm nút bút chì ở thẻ agent để hiện ô nhập, có Lưu và Hủy. Server lưu tên vào file `data/names.json` (theo session id) và dùng tên này thay cho tên mặc định.
3. **Phản hồi điều phối.**
   - Server lấy câu trả lời văn bản cuối cùng của điều phối từ transcript.
   - Trên bản đồ: bong bóng chat cạnh bàn điều phối hiện đoạn đầu câu trả lời; bấm vào thì mở chat.
   - Ở tab Chi tiết: thẻ "Phản hồi điều phối", có nhãn "Có tin mới" và nút "Mở chat với điều phối".
4. **Hộp thoại chat.**
   - Hiện khoảng 30 lượt người/điều phối gần nhất, lấy từ transcript.
   - Có các câu gợi ý soạn sẵn.
   - Nút Gửi chỉ dùng được khi phiên đã đóng hoặc đang rảnh. Khi gửi, phiên được mở lại bằng `--resume <id> "<tin>"` trong Windows Terminal (dùng lại `openSession`).
5. **Tab Log.**
   - Bộ lọc Tất cả / Shell / Suy nghĩ.
   - Nhãn Live.
   - Ô "Gửi lệnh hoặc ghi chú" dùng cùng cơ chế gửi như chat.
6. **Tab Phòng.**
   - Hiện "Vị trí hiện tại".
   - Danh sách phòng đích có số chỗ, ví dụ "(2/7 chỗ)".
7. **Sidebar.** Subagent hiển thị lồng dưới điều phối của nó, kèm dòng "Điều phối · P1 (1 con)".

## Kiểm tra
- `node --check` cho server và app.
- Chụp headless.
- Gọi thử `/session/rename` và `/session/message`: thiếu token thì bị 403; phiên đang bận thì bị từ chối.
