# Nhãn hiển thị và file resource

Mọi chữ người dùng thấy trên các trang (`index.html`, `tasks.html`, `sources.html`, `appearance.html`, `settings.html`, `machines.html`, `usage.html`) đi qua khóa resource dạng `AgentOffice.<Vùng>.<Tên>`. Trang tra khóa rồi hiện chữ của ngôn ngữ đang chọn. Nội dung của người dùng (prompt, tên phiên, tên công việc, đường dẫn, mô tả subagent) không bao giờ bị dịch.

- Bộ tra khóa: [`public/i18n.js`](../public/i18n.js).
- File resource: [`public/locales/`](../public/locales/): `vi.js` (mặc định), `en.js` và `kiemhiep.js` (giọng kiếm hiệp cho vui). Ba file có đúng cùng một bộ khóa.
- Chọn ngôn ngữ: mục **Ngôn ngữ** của trang Thiết lập (`/settings.html`, ô `<select data-lang-picker>` liệt kê tên đầy đủ của từng file resource), hoặc thêm `?lang=en` vào URL. Trình duyệt nhớ lựa chọn này (`localStorage`). Thanh trên cùng không còn nút chọn ngôn ngữ.
- Khóa thiếu ở một ngôn ngữ thì lấy chữ tiếng Việt; tool chưa có khóa thì hiện đúng tên tool.

## Chữ tĩnh trong HTML

`applyI18n()` (mỗi file script của trang gọi nó đầu tiên) điền chữ theo thuộc tính:

| Thuộc tính | Điền vào |
|---|---|
| `data-i18n` | nội dung chữ của phần tử |
| `data-i18n-title` | `title` |
| `data-i18n-placeholder` | `placeholder` |
| `data-i18n-aria-label` | `aria-label` |
| `data-i18n-alt` / `data-i18n-quick` | `alt` / `data-quick` (câu trả lời nhanh trong chat) |

Chữ tiếng Việt viết sẵn trong HTML chỉ là chữ dự phòng khi script chưa chạy.

## Chữ do JavaScript dựng

- `t(key, vars, fallback)`: tra khóa, thay `{tên}` bằng `vars.tên`. Giá trị trong `vars` có thể là chữ, số, một thông điệp có khóa (`{key, args}`) hoặc một danh sách (nối bằng ", ").
- `keyedText(obj, field)`: chữ của một mục server gửi về (xem dưới), theo ngôn ngữ đang chọn.
- `i18nLocale()`: locale dùng để định dạng ngày giờ (`AgentOffice.Language.Locale`).
- `actionKey(tool)` / `actionLabel(tool)`: nhãn ngắn của tool (`AgentOffice.Agent.Action.<Tool>`, mọi tool MCP dùng `...Action.Mcp`).

## Chữ do server gửi

Server đọc chính `public/locales/vi.js` (qua [`lib/labels.js`](../lib/labels.js)), nên chữ tiếng Việt của server và của trang luôn giống nhau. Mỗi chữ hiển thị server tạo ra đi kèm khóa và tham số; chữ tiếng Việt vẫn được gửi làm chữ dự phòng:

| Ở đâu | Trường |
|---|---|
| Hoạt động của agent (snapshot) | `activity`, `activityKey`, `activityArgs` |
| Dòng log (snapshot `log`, log chạy của công việc, log kết nối nguồn) | `text`, `key`, `args` |
| Lỗi chi phí, hạn mức, nhãn hạn mức | `error`/`errorKey`/`errorArgs`, `warning`/`warningKey`/`warningArgs`, `label`/`labelKey`/`labelArgs` |
| Báo cáo chi phí 30 ngày (`GET /usage`) | `error`/`errorKey`/`errorArgs`, `codexError`/`codexErrorKey`/`codexErrorArgs` |
| Lỗi API trả cho trang | `error`, `errorKey`, `errorArgs` |
| Trang callback đăng nhập Google (`/oauth/gchat/callback`) | chữ tiếng Việt cố định của các khóa `AgentOffice.Sources.OAuth.*`; không chèn gì từ URL |
| Mục kiểm tra của doctor (`/setup/doctor`, `npm run doctor -- --json`) | `message`/`messageKey`/`messageArgs`, `fix`/`fixKey`/`fixArgs` |

`args` chỉ chứa nội dung người dùng hoặc giá trị kỹ thuật (tên phòng, số, tên tool, đường dẫn), không chứa token hay bí mật. Chưa có khóa: thông báo kiểm tra kết nối và lỗi nhập liệu của `lib/sources.js`, lỗi kiểm tra dữ liệu của `lib/tasks.js`; chúng vẫn hiện tiếng Việt.

## Thêm khóa

1. Thêm khóa vào cả ba file trong `public/locales/`, giữ đúng các chỗ `{tên}` như `vi.js`.
2. Dùng khóa: `data-i18n*` trong HTML, `t('...')` trong script trang, `msg('...')` hoặc `labelError('...')` ở server.
3. Chạy `node --test test/i18n.test.js`. Test kiểm tra: ba file có cùng bộ khóa và cùng chỗ giữ chỗ; mọi khóa trong `data-i18n*` và mọi khóa viết nguyên văn trong script trang, `server.js`, `lib/` đều có trong `vi.js`; `en.js` không còn chữ tiếng Việt; server gửi khóa kèm hoạt động, log và lỗi API.

## Thêm ngôn ngữ

1. Chép `public/locales/vi.js` thành `public/locales/<mã>.js` và đổi `window.OFFICE_LOCALES.vi` thành `window.OFFICE_LOCALES['<mã>']`.
2. Dịch các giá trị, giữ nguyên khóa và chỗ giữ chỗ `{...}`. Nhãn nên ngắn như bản tiếng Việt (nút, chip, bong bóng có chỗ hẹp).
3. Thêm `<script src="/locales/<mã>.js"></script>` vào `public/index.html`, `public/tasks.html`, `public/sources.html`, `public/appearance.html`, `public/settings.html`, `public/machines.html` và `public/usage.html`, sau `i18n.js`.
4. Chạy `node --test test/i18n.test.js`.
