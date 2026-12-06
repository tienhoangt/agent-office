---
phase: 2
title: "Nhận diện gemini/agy khi Claude gọi qua shell"
status: in-progress
priority: P1
effort: "1d"
dependencies: [1]
---

# Phase 2: Nhận diện gemini/agy khi Claude gọi qua shell

## Goal

Mọi cách gọi `gemini`/`agy` không tương tác (non-interactive) mà Claude dùng trong Bash/PowerShell đều tạo nhân vật robot. Các lệnh trông giống mà không khớp được ghi lại dưới dạng "hình dạng" (không có nội dung) để học thêm dạng mới.

## Context

Hiện tại `GEMINI_COMMAND` + `PROMPT_FLAG` (`server.js:512-570`) bắt buộc lệnh phải có `-p` và lệnh phải đứng đầu segment. Các dạng bị lọt được liệt kê ở mục 2 của báo cáo review.

**[Red Team]** `rawEvents` là vòng 200 mục trong RAM, mỗi sự kiện hook thêm một mục (`server.js:704-706`), nên mẫu near-miss bị đẩy ra trong vài phút. Regex hiện tại chấp nhận tiền tố gán biến môi trường không ngoặc (`server.js:512`), nên một lệnh như `GEMINI_API_KEY=... gemini ...` có thể chứa khóa ở dạng không ngoặc.

## Files

- Create: `lib/external-cli.js`: chuyển `cliArg`, `commandSegments`, `geminiCall` ra đây (hàm thuần, không có side effect), để test được; **[Red Team]** thêm hàm `commandShape(cmd)` trả về chữ ký hình dạng
- Modify: `server.js`: import từ `lib/external-cli.js`; **[Red Team]** giữ near-miss trong một danh sách riêng (không dùng `rawEvents`) và ghi thêm vào `data/near-miss.jsonl`
- Create: `test/external-cli.test.js`

## Steps

1. **Thu dạng lệnh thật trước.**
   - **[Red Team]** Chỉ coi là ứng viên khi `gemini` hoặc `agy` là một token nguyên vẹn ở vị trí lệnh của một segment (sau khi bóc tiền tố), không khớp chuỗi con (tránh `strategy`, `--legacy`).
   - **[Red Team]** Khi `geminiCall` trả về null, không lưu văn bản lệnh. Chỉ lưu chữ ký hình dạng: từ lệnh, các cờ, và loại của từng đối số (`CMD`/`FLAG`/`STR`/`WORD`/`ENV=`), không có giá trị nào. Ví dụ `ENV= CMD WORD WORD`.
   - **[Red Team]** Lưu vào một danh sách riêng tối đa 100 hình dạng, khử trùng lặp theo hình dạng và có bộ đếm; đồng thời ghi thêm vào `data/near-miss.jsonl` để sống qua khởi động lại. Danh sách xem qua `/debug` (đã có page token từ phase 1).
   - Chạy 1–2 ngày trên máy thật, rồi đưa các dạng thu được vào bảng test.
2. Tách parser sang `lib/external-cli.js`, giữ nguyên hành vi, và viết test cho các dạng đang chạy được trước khi mở rộng.
3. Mở rộng parser. Mỗi dạng thêm vào phải có test kèm theo:
   - Prompt không cần `-p`: chấp nhận đối số positional đầu tiên không phải cờ, hoặc stdin pipe (`... | gemini`, segment trước là `|`) làm dấu hiệu không tương tác. Bỏ qua `gemini` khi không có đối số nào (phiên tương tác), và bỏ qua `--version`, `--help`, `mcp`, `extensions`.
   - **[Red Team]** Bỏ qua các lời gọi có cờ làm phiên thành tương tác, ít nhất `-i`/`--prompt-interactive`, và cờ tiếp tục phiên `-r`/`--resume` nếu nó mở phiên tương tác. Xác nhận danh sách bằng `gemini --help` trên máy thật trước khi chốt.
   - Tiền tố lệnh: `$x =`, `$x +=`, `(`, `&`, `.`, `env`, `timeout N`, `time`, `cmd /c`, `call`.
   - Wrapper: `npx [-y] @google/gemini-cli`, `node <path>/gemini(.js)`, `Start-Process [-FilePath] gemini|agy -ArgumentList ...`.
   - Shell lồng nhau: `pwsh|powershell [-NoProfile] -Command|-c "<inner>"`, `bash|sh -c '<inner>'`. Bóc chuỗi bên trong rồi phân tích đệ quy, tối đa 2 cấp.
4. **Model của agy:** khi không có `-m`, đọc khóa `model` trong `~/.gemini/antigravity-cli/settings.json`, cache 60 s. Nếu không đọc được thì để `null`, không viết cứng `'Gemini 4 Neon'`.
5. Trước khi chốt các cờ của `agy` 1.5.16, chạy `agy --help` trên máy thật để xác nhận cờ prompt và cờ không tương tác. Hiện trên máy này lệnh đó không in gì.

## Verification

- `node --test test/external-cli.test.js` có ít nhất 20 trường hợp dương và 10 trường hợp âm. Trường hợp âm gồm: `gemini` không có đối số, `git commit -m "gemini"`, `echo gemini`, `grep agy file`, `agy --version`, đường dẫn chứa `gemini` nhưng không phải lệnh, **[Red Team]** `gemini -i "x"`, `gemini --prompt-interactive "x"`, `strategy run`, `npm run build --legacy`.
- **[Red Team]** Test `commandShape`: `GEMINI_API_KEY=abc gemini fix the export for ACME` cho ra hình dạng không chứa `abc`, `fix` hay `ACME`.
- Instance thử ở 4394: gửi PreToolUse giả (giống `scripts/simulate-events.cjs`) với 5 dạng mới, và thấy 5 nhân vật robot xuất hiện.
- **[Red Team]** Máy thật: sau 1 ngày, `data/near-miss.jsonl` (không phải `rawEvents`) không có hình dạng nào là cách gọi gemini thật mà parser bỏ sót. Đọc file này mới là bằng chứng, vì nó không bị vòng 200 mục đẩy ra.

## Kết quả khi làm (2026-12-06)

- Parser ở `lib/external-cli.js`, server chỉ import. `test/external-cli.test.js`: 31 dạng dương, 17 dạng âm, test `commandShape`/`nearMissShape` không chứa giá trị. Toàn bộ `npm test`: 21/21 qua.
- Test tích hợp trên instance 4394: 5 dạng mới (positional, pipe, npx, pwsh -Command, Start-Process) tạo đủ 5 robot; một lệnh không nhận ra được ghi vào `/debug` (mục `nearMiss`) và `data/near-miss.jsonl` dưới dạng hình dạng.
- `agy --help` (1.5.16) đã chạy được trên máy dev: cờ prompt là `-p`/`--print`/`--prompt`; `-i`/`--prompt-interactive` là tương tác; subcommand gồm `acp`, `agent(s)`, `changelog`, `help`, `install`, `mcp`, `mic-serve`, `models`. Bước 5 xong.
- Model mặc định của agy đọc từ khóa `model` trong `~/.gemini/antigravity-cli/settings.json` (cache 60 s), không còn viết cứng.
- `/debug` giờ trả `{ events, nearMiss }` thay vì một mảng.
- Còn lại trên máy thật: chạy 1–2 ngày, đọc `data/near-miss.jsonl`, đưa dạng bị sót vào bảng test; xác nhận cờ của `gemini --help` (máy dev không cài gemini).

## Risk / Rollback

- Rủi ro báo nhầm: một lệnh có chữ `gemini` nhưng không phải lời gọi CLI. Giảm rủi ro bằng cách bắt buộc lệnh phải là command word của segment, và có test âm.
- **[Red Team]** Rủi ro lộ dữ liệu: near-miss chỉ chứa hình dạng, không chứa giá trị, nên `data/near-miss.jsonl` không chứa prompt hay khóa.
- Rollback: quay `lib/external-cli.js` về bản tách nguyên trạng ở bước 2. Xóa `data/near-miss.jsonl` nếu không cần.
