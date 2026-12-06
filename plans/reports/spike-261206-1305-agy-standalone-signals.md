# Spike: tín hiệu của `agy` chạy độc lập (agy 1.5.16, máy này, 2026-12-06)

Chạy thật một lần `agy -p "reply OK"` và một phiên `agy -i "reply OK"` (mở bằng `Start-Process` trong thư mục tạm, sau đó `taskkill /T /F`). Không ghi lại nội dung log vì log của agy có email tài khoản.

## Kết quả

| Câu hỏi | Kết quả |
|---|---|
| Tiến trình có hiện qua CIM không? | Có. `Win32_Process` với `Name='agy.exe'` trả về `CommandLine` đầy đủ. Truy vấn mất khoảng 0,4–0,5 s. Không lấy được thư mục làm việc qua CIM. |
| Biến mất khi đóng hoặc kill? | Có. Sau `taskkill /T /F`, truy vấn không còn thấy tiến trình. |
| Tiến trình phụ | `agy -p` sinh một tiến trình con `agy.exe --bg-updater ...`, và tiến trình này **còn sống sau khi lệnh `-p` kết thúc**. Phiên tương tác cũng có tiến trình con. Vì vậy chỉ tính tiến trình không có cha là `agy.exe`, và bỏ `--bg-updater`, `-p/--print/--prompt`, các subcommand. |
| `history.jsonl` mỗi lượt | `agy -p` và prompt ban đầu của `-i` **không** ghi vào `history.jsonl`. Chỉ prompt gõ tay mới được ghi (theo dữ liệu cũ: có khi thiếu `conversationId`). History chỉ là tín hiệu phụ. |
| `conversations/<uuid>.db` | Mỗi phiên tạo `<uuid>.db` mới. `.db-wal` tăng từ 32 B lên khoảng 800 KB trong lúc agy trả lời. Kích thước dùng được làm tín hiệu hoạt động; mtime của `.db-shm` thì không. |
| `presence/<uuid>.lock` | Lệnh `-p` để lại thêm một lock sau khi thoát (thành 9 file). Xác nhận lock không phải tín hiệu sống. |
| `cli.log` | Mỗi tiến trình có file riêng `log/cli-YYYYMMDD_HHMMSS.log` (giờ địa phương, trùng giờ khởi động tiến trình), và `cli.log` là symlink tới file mới nhất. File log có dòng `Initializing CLI store manager for workspace <thư mục>`, `Created/Streaming conversation <uuid>`, `Sending user message to conversation <uuid>` (bắt đầu lượt) và nhãn model đang dùng. Không thấy dòng kết thúc lượt. |

## Kết luận

Có tín hiệu "đang mở" đáng tin: **tiến trình `agy.exe` tương tác trong CIM**. Thư mục làm việc và conversation lấy từ file log của chính tiến trình đó (ghép theo giờ khởi động). Trạng thái làm việc lấy từ dòng `Sending user message`, kích thước `.db`/`.db-wal` của conversation, và dòng mới của `history.jsonl`. Không có hoạt động trong 20 s thì chuyển sang rảnh.

Kiểm chứng thật với server thử ở cổng 4394 (`lib/agy-watch.js`): nhân vật hiện sau 5,9 s, đúng thư mục và model, chuyển `working` sang `idle`, và rời đi 9,7 s sau khi kill. `agy -p` không tạo nhân vật. Snapshot không chứa nội dung prompt.
