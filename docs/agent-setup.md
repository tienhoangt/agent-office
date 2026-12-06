# Setup AgentOffice trên máy mới (cho coding agent)

**Chỉ làm theo tài liệu này khi chủ nhân yêu cầu setup office.** Nếu chủ nhân giao việc khác trong repo này, bỏ qua file này.

Tài liệu viết cho mọi coding agent (Claude Code, Codex, Antigravity/agy, Gemini CLI, Cursor…) và cho người. Mọi bước là lệnh chạy được trong PowerShell hoặc bash, từ thư mục gốc của repo. Không bước nào cần tool riêng của một agent.

## Mục tiêu và điều kiện dừng

Setup xong khi:

```
npm run -s setup -- next --json
```

trả `"status": "done"`. Điều này tương đương với `npm run -s doctor -- --json` trả `"ok": true` và các mục "nên có" (`roots`, `ccusage`) đã đạt hoặc đã được chủ nhân từ chối.

Dùng `npm run -s` (hoặc `node scripts/setup.cjs …`) để npm không in thêm dòng tiêu đề vào stdout, nhờ vậy output là JSON thuần.

## Vòng lặp cho agent

1. Chạy `npm run -s setup -- next --json`.
2. Có `argv` thì chạy đúng mảng đó (mỗi phần tử là một tham số, không ghép thành chuỗi shell), rồi quay lại bước 1.
3. `needsHuman: true` thì **dừng**, đưa `humanAction` cho chủ nhân và chờ.
4. `status: "done"` thì xong. Chạy `verify.argv` để xác nhận lần cuối.

`next` không bao giờ lặp vô hạn: cùng một bước trả về lần thứ hai với cùng kết quả kiểm tra thì thành `status: "blocked"` (bộ đếm ở `data/setup-state.json`, tự xóa khi bước đó đạt).

## Các bước theo thứ tự

Mỗi bước kèm lệnh và cách kiểm chứng.

1. **Node.** `node --version` phải từ v18 trở lên. Kiểm chứng: mục `node` của doctor là `pass`.
2. **Xem hiện trạng.** `npm run -s doctor -- --json`. Mã thoát 0 khi không mục bắt buộc nào `fail`.
3. **Khởi động server.** `npm run -s setup -- server start`. Lệnh tự hỏi danh tính server trên cổng (mặc định 4317, theo `PORT`): office đang chạy thì không làm gì; cổng trống thì chạy server ẩn (Windows: `scripts/start-hidden.vbs`, nơi khác: tiến trình nền), log ở `data/logs/`. Cổng bị tiến trình khác giữ thì trả mã 3 và **không** đụng tới tiến trình đó. Kiểm chứng: `npm run -s setup -- server status` trả mã 0.
4. **Hook.** `npm run -s setup -- install-hooks --dry-run`, cho chủ nhân xem danh sách thay đổi. Muốn ghi phải có mã duyệt của chủ nhân:
   - chủ nhân mở trang **Thiết lập** (`http://127.0.0.1:4317/settings.html`), bước "Hook", bấm "Cho phép agent làm bước này" và đưa mã 6 ký tự cho agent;
   - agent chạy `npm run -s setup -- install-hooks --yes --plan-hash <planHash từ dry-run> --approval <mã> --json`.
   Chủ nhân cũng có thể tự bấm "Cài hook" trên trang. Kiểm chứng: mục `hooks` và `hook-roundtrip` của doctor là `pass`.
5. **Thư mục gốc.** Chủ nhân chọn; agent chỉ chạy lệnh với giá trị chủ nhân đưa: `npm run -s setup -- config set roots=D:\work\a;D:\work\b`. Kiểm chứng: mục `roots` là `pass`.
6. **Phiên mới.** Hook chỉ có hiệu lực ở phiên Claude Code mở **sau** khi cài. Phiên đang mở có thể còn giữ settings cũ trong bộ nhớ; mở phiên mới rồi chạy lại doctor.
7. **Tự khởi động** (chỉ khi chủ nhân muốn, chỉ Windows): `npm run -s setup -- autostart on --yes --approval <mã>`, với mã lấy ở bước "Tự khởi động" của trang. Kiểm chứng: mục `autostart` là `pass` sau lần đăng nhập Windows kế tiếp.
8. **Kiểm tra lần cuối.** `npm run -s doctor -- --json` trả `ok: true`, và `next` trả `done`.

Chủ nhân không muốn một mục thì từ chối, mục đó sẽ thành `warn` kèm `declined: true` và không chặn `done`: `npm run -s setup -- decline hooks|roots|ccusage|autostart` (thêm `--undo` để bỏ từ chối).

## Ranh giới cho agent

- Không in hay đọc giá trị token (`~/.claude/.office-*-token`) hay bất kỳ credential nào. Doctor chỉ báo token có hay không.
- Không tự nhập credential của nguồn (Jira, GitLab, Google Chat). Chủ nhân làm việc đó trên trang Kết nối nguồn.
- Không kill tiến trình đang giữ cổng mà không hỏi chủ nhân. `server stop` chỉ dừng đúng server office của repo này, sau khi đã xác minh danh tính.
- Không sửa phần nào khác của file settings ngoài hook của office. Không sửa file settings bằng tay: dùng `install-hooks` / `uninstall-hooks`.
- Không tự tạo, đoán hay tìm mã duyệt. Không cài gói npm global (kể cả `ccusage`).
- Việc cần người: cấp mã duyệt, chọn thư mục gốc, cài `ccusage` global, đăng nhập Google, nhập token Jira/GitLab, và duyệt `/hooks` của Codex (khi Codex được hỗ trợ).

**Giới hạn của mã duyệt:** mã duyệt chặn một agent chạy ở chế độ tự động (auto, bypass, full-auto) lỡ tay ghi settings hay bật tự khởi động. Nó không chặn được một agent cố ý phá, vì agent có shell vốn đã sửa được file trực tiếp.

## Hợp đồng lệnh

Mã thoát của mọi lệnh:

| Mã | Nghĩa |
|---|---|
| `0` | Đạt, hoặc thao tác xong |
| `1` | Có mục bắt buộc chưa đạt, hoặc thao tác thất bại |
| `2` | Sai tham số |
| `3` | Cần người. Luôn đi cùng `needsHuman: true` trong JSON, và ngược lại |

Lệnh có tác dụng phụ cần `--yes`; không có `--yes` thì chỉ in kế hoạch. Ngoại lệ duy nhất có tương tác: `--yes` mà không có `--approval` trên một terminal tương tác thì CLI in thay đổi và yêu cầu gõ lại một mã ngẫu nhiên vừa in; không phải terminal thì trả mã 3.

| Lệnh | Việc |
|---|---|
| `npm run -s doctor -- [--json]` | Mọi mục kiểm tra |
| `npm run -s setup -- next [--json]` | Đúng một việc kế tiếp |
| `npm run -s setup -- install-hooks [--dry-run] [--yes --plan-hash <h> --approval <mã>] [--provider claude]` | Cài hook office |
| `npm run -s setup -- uninstall-hooks [--yes [--plan-hash <h>] --approval <mã>]` | Gỡ hook office |
| `npm run -s setup -- config get` / `config set <key>=<value> …` | `roots`, `timezone`, `claudeExe`, `ccusageCli` (giá trị rỗng để xóa) |
| `npm run -s setup -- decline <id> [--undo]` | Từ chối một mục |
| `npm run -s setup -- autostart on\|off\|status [--dry-run] [--yes --approval <mã>]` | Tự khởi động khi đăng nhập Windows |
| `npm run -s setup -- server start\|stop\|status` | Server chạy nền |

`--settings-file <file>` chỉ dùng cho test: thay file settings đích (mặc định `~/.claude/settings.json`).

### `doctor --json` (schemaVersion 1)

```
{ schemaVersion: 1, ok: boolean,
  checks: [{ id, level: 'required'|'recommended'|'optional', status: 'pass'|'warn'|'fail', declined?: true,
             message, messageKey, messageArgs?, fix, fixKey?, fixArgs? }] }
```

`ok` là true khi không mục `required` nào `fail`. `message`/`fix` là tiếng Việt; `messageKey`/`fixKey` là khóa resource cho trang. Mục `hooks` có thêm `file` (lớp settings đang chứa hook office) và `foreign` (số hook `send-event.cjs` khác) khi có.

### `next --json` (schemaVersion 1)

```
{ schemaVersion: 1, status: 'todo'|'needs-human'|'blocked'|'done', step, why,
  argv?: string[], needsHuman: boolean, humanAction?, reason?,
  verify: { argv: string[] }, attempts: number, gating: string[] }
```

`argv` chỉ lấy từ một danh sách lệnh cố định trong code (`lib/setup.js`, `ARGV`), không bao giờ chứa đường dẫn hay chuỗi từ môi trường. `gating` liệt kê các mục quyết định `done`: mọi mục `required` không được `fail`, mọi mục `recommended` phải `pass` hoặc đã từ chối; mục `optional` không chặn.

## Gỡ cài đặt

1. `npm run -s setup -- uninstall-hooks --yes --approval <mã>` (hoặc nút "Gỡ hook office" trên trang).
2. `npm run -s setup -- autostart off --yes`.
3. `npm run -s setup -- server stop`.
4. Xóa thư mục `data/`.

Mỗi lần ghi settings, office sao lưu file thành `settings.json.office-bak-<thời điểm>` (giữ 5 bản mới nhất). Bản sao lưu đầu tiên, trước khi office từng đụng vào file, được giữ mãi dưới tên `settings.json.office-bak-original`. Muốn khôi phục settings gốc thì chép file đó đè lên `settings.json`.

## Xử lý lỗi theo mục của doctor

| `id` | Khi `fail`/`warn` |
|---|---|
| `node` | Cài Node.js 18 trở lên. |
| `port` | Cổng bị tiến trình khác giữ (doctor báo PID và đường dẫn chương trình), hoặc một server office bản cũ chưa có `/setup/whoami`. Hỏi chủ nhân: dừng tiến trình đó, hoặc đặt `PORT` khác (khi đó hook cần `CLAUDE_OFFICE_URL` trỏ cùng cổng). |
| `server` | `npm run -s setup -- server start`, xem log ở `data/logs/`. |
| `tokens` | Server tạo token ở `~/.claude/` khi chạy lần đầu; nếu vẫn thiếu, kiểm tra quyền ghi thư mục đó. |
| `settings-policy` | Một file settings đặt `disableAllHooks: true`, hoặc managed settings đặt `allowManagedHooksOnly: true`. Chủ nhân (hoặc quản trị máy) phải bỏ. |
| `hooks` | Chưa cài: xem bước 4. Có ở hai lớp settings trở lên (sự kiện sẽ gửi trùng): gỡ ở các lớp thừa. File settings hỏng JSON: sửa tay, office không ghi đè file hỏng. Sai lệnh hay cờ async: chạy lại `install-hooks`. |
| `hook-roundtrip` | Lệnh hook đã đăng ký không tới được server đang kiểm. Kiểm tra `CLAUDE_OFFICE_URL`, khởi động lại server sau khi cập nhật repo. Trên Windows, Claude Code chạy hook bằng Git Bash: cần Git for Windows (hoặc `CLAUDE_CODE_GIT_BASH_PATH`). |
| `claude` | Không có `claude.exe`: cài bản native (`claude install`) hoặc `config set claudeExe=<đường dẫn claude.exe>`. Chỉ có `claude.cmd` (bản npm): office vẫn chạy được qua chương trình bên trong gói, nhưng nên cài bản native. |
| `roots` | Bước 5. |
| `ccusage` | Chủ nhân tự cài `npm i -g ccusage@latest` (cần 20.1 trở lên), hoặc từ chối. |
| `wt` | Tùy chọn: không có Windows Terminal thì office mở cửa sổ PowerShell. |
| `sources` | Tùy chọn: cấu hình ở trang Kết nối nguồn. |
| `agy` | Tùy chọn: chỉ báo thư mục `~/.gemini/antigravity-cli` có hay không. agy không có hook, không cần cài gì. |
| `autostart` | Tùy chọn. `warn` khi chưa bật, task trỏ sai repo, task chưa chạy hay chạy lỗi, không chạy khi dùng pin, server không trả lời, repo nằm trên ổ mạng, hoặc có task `ClaudeOffice-*` của clone khác. |

## Agent đang setup và agent được theo dõi

Agent nào cũng setup được. Việc cài hook hiện chỉ dành cho Claude Code (`--provider claude`, mặc định); danh sách sự kiện nằm ở [`lib/hook-manifest.js`](../lib/hook-manifest.js). agy không có hook: office đọc thư mục dữ liệu của nó. Chi tiết về hook: [docs/hooks-setup.md](hooks-setup.md).
