# Red Team (Security Adversary + Fact Check): office-appearance-customization

Plan: `N:\claude-office\plans\261206-0428-office-appearance-customization\`
Date: 2026-12-06 (Asia/Bangkok)
Lens: upload abuse, path traversal, quota, bundle import, XSS, serving user files, token/Origin, drive-by on 127.0.0.1:4317.

## Finding 1: The export endpoint cannot be built as specified, so it will probably be built without authentication or with the token in the URL
- **Severity:** High
- **Location:** phase-05, Files (`gets['/appearance/export']`) + Steps 2 ("cần page token ... Content-Disposition: attachment")
- **Flaw:** Module `gets` cannot set response headers. `route()` sends their result with `sendJson(res, 200, out)` (server.js:1840-1845), which always writes `Content-Type: application/json` and nothing else (server.js:1504-1508). So `Content-Disposition` is impossible through `gets`. A browser download through `<a href>` also cannot send the `x-office-token` header that `gets` require (server.js:1842). The plan does not say how the button sends the token.
- **Failure scenario:** The implementer gets around this in one of two easy ways. (a) Move export into `handleRaw`. That handler runs with no token or Origin check (server.js:1847), so any local process or user can download the whole appearance plus the opt-in `bySession` session ids. (b) Put the token in the query string (`/appearance/export?token=...`). The page token then lands in browser history, the download manager record and any proxy log. That token unlocks `/session/new` and `/session/kill` (server.js:1645, 1793-1799), which spawn and kill processes.
- **Evidence:** server.js:1840-1845 (gets go through sendJson only), server.js:1504-1508, server.js:1847 (handleRaw has no auth), server.js:1793-1797 (the token protects process-spawning actions).
- **Suggested fix:** State the contract explicitly. The page calls `fetch('/appearance/export', {headers: {'x-office-token': ...}})`, builds a Blob and downloads it with `URL.createObjectURL` plus `a.download`, and the server returns plain JSON through `gets`. Remove the `Content-Disposition` requirement. Forbid tokens in query strings and add a test that `handleRaw` never answers `/appearance/export`.

## Finding 2: Atomic import replaces all of `data/assets`, has no lock, and fails on Windows
- **Severity:** High
- **Location:** phase-05, Steps 3 (`onConflict: keep|overwrite`) and Steps 5 (import-tmp → rename to `.bak` → rename tmp to `data/assets`)
- **Flaw:** Step 5 builds `data/assets.import-tmp/` from the bundle alone, then puts it in place of the live directory. Any existing user pack that is not in the bundle disappears, including hand-dropped folders from phase 1. That contradicts the merge semantics of `onConflict: keep` and the "số bộ mới / số bộ trùng tên" preview. The 20 MB / 50-pack quota is only defined for the bundle, not for bundle plus kept packs. There is no mutex: `/assets/upload`, which writes into `data/assets`, can run between the temp build and the rename. Its file then ends up in `.bak` and is silently lost. On Windows, which is this project's platform (N: drive), `rename` of a directory fails with EPERM/EBUSY while any file inside is open. That happens while `/user-assets` streams a sprite or antivirus scans a new PNG. The rollback path runs exactly in that state.
- **Failure scenario:** The owner imports a bundle from a colleague that holds one pack, with `onConflict: keep`. All 12 local packs are moved to `.bak`. All assignments now point at missing packs, and every agent falls back to the pool. After three more imports the 3-backup rotation deletes the originals for good.
- **Evidence:** phase-05 Steps 5 text; the plan's own constraint "Asset gốc ... không bao giờ bị ghi" covers only `public/assets`. readJson actions run concurrently with no serialization (server.js:1803-1807).
- **Suggested fix:** Copy the existing tree into the temp directory first and apply the bundle on top according to `onConflict`. Check quota on the merged result. Serialize every action that writes `data/assets` through one promise-chain lock in `lib/appearance.js`. On Windows, retry the rename with backoff, or swap per pack instead of swapping the root directory.

## Finding 3: Hand-dropped assets skip every PNG and size check but are still served and exported
- **Severity:** High
- **Location:** phase-01 Steps 2-3 (folder-drop catalog + `/user-assets` route); phase-03 Steps 3 (quota); phase-05 Context ("file tối đa khoảng 27 MB") and Steps 1
- **Flaw:** The signature, IHDR, 512×512 and 512 KB checks exist only in the upload action (phase 3). The phase 1 catalog accepts any file named `<pose>.png`, and the route serves any `.png` that passes the regex. The containment check is `path.resolve` (lexical), not `fs.realpath`. A junction or symlink inside a dropped pack, for example from an extracted third-party pack, escapes `data/assets`. The 20 MB quota is checked only at upload, so dropped files are not counted. Export takes "asset của người dùng", which includes dropped ones.
- **Failure scenario:** (a) A downloaded "character pack" folder contains a 1.5 GB `idle.png`. The route, built like `serveStatic` with `fs.readFile` of the whole file (server.js:1522), or the export, which base64-encodes every file into one JSON string, exhausts memory and crashes the office. (b) A pack folder holds a junction `walk0.png -> C:\Users\...\some.png`. The lexical check passes and the file is served and exported. (c) Export works, but the target machine's import rejects the whole bundle because a dropped file fails validation or the total exceeds 20 MB / 32 MB. "Giống hệt" then cannot be met.
- **Evidence:** server.js:1518-1522 (existing static serving: lexical `path.resolve` plus `fs.readFile` of the whole file); phase-01 Step 3 lists only regex, a lexical resolve and an extension check; phase-03 Step 3 applies the PNG check to upload only.
- **Suggested fix:** Run the same pure `validatePng` when the catalog is built. Files that fail are not listed and not served, and the reason is shown on the page. Reject entries whose `lstat` is a symlink or reparse point, and compare `fs.realpath` against `realpath(data/assets)`. Count dropped files in the quota. Make export refuse, with a clear message, when the result would exceed the import limit.

## Finding 4: Untrusted names reach existing `innerHTML` sinks; the plan's textContent rule does not cover them
- **Severity:** High
- **Location:** phase-04 Steps 5 ("Nhãn tên phòng chỉ gán qua textContent") + Files (app.js lines 117-121, 281, 627, 635, 755, 1176); phase-03 Step 6 (license from `manifest.json`); phase-02 Step 5 (subagent types from `log`)
- **Flaw:** Two of the lines the plan asks to convert to `roomLabel(k)` are `innerHTML` templates. app.js:281 passes `` `<span class="room-title">P${k + 1} · ...` `` into `box()`, which sets `el.innerHTML = html` (app.js:216-223). app.js:649 interpolates `${r.color}` into an `innerHTML` `style` attribute. The obvious refactor, `P${k+1}` → `${roomLabel(k)}` inside that template, is stored XSS. Phase 1 validates "khi đọc" (on file read) only. Nothing says the in-memory config is validated on write before `broadcast()`, so a bad `color` reaches app.js:649 until the next restart. The new `appearance.js` also renders `manifest.json` name and license (folder-drop: any content) and subagent types seen in hook events, with no rule about how. The existing sibling page uses template `innerHTML` heavily (sources.js:77, 240), so copying that style is likely.
- **Failure scenario:** The owner imports a bundle from an untrusted source (phase 5 goal) with `rooms.dept1.name = "<img src=x onerror=...>"`. The board renders it through the app.js:281 template. Script in a token-bearing page reads `<meta name="office-token">` and POSTs `/session/new`, so an attacker can run a process from a bundle file.
- **Evidence:** public/app.js:216-223, 280-282, 649; server.js:1524-1525 (token injected into the page DOM); server.js:1645 (process actions).
- **Suggested fix:** In phase 4, rewrite app.js:281 so the title `<span>` is created empty and filled with `textContent`. Build the room-list dot style through `el.style.background`. Require that every user-controlled string in `appearance.js` (room names, pack ids, manifest fields, subagent types) be rendered through `textContent` or `esc()`. Validate the config with the same function on read, on action and on import, and broadcast only the cleaned copy. Add a test that loads the board with a `<img onerror>` room name and asserts no element is created.

## Finding 5: Pack-name regex allows Windows device names; built-in collision check ignores case
- **Severity:** Medium
- **Location:** phase-01 Steps 1 (regex `^[a-z0-9][a-z0-9-]{0,39}$`) and Steps 3 ("tên bộ người dùng trùng tên bộ gốc thì bị từ chối"); phase-03 Step 2 (directory created on the first file)
- **Flaw:** The regex accepts `con`, `nul`, `aux`, `prn`, `com1`-`com9` and `lpt1`-`lpt9`. On Windows, `mkdir data/assets/characters/con` either fails oddly or, when libuv adds the `\\?\` prefix, creates a folder Explorer cannot delete. The built-in names are camelCase (`malePerson`, `femaleAdventurer`). User names are lowercase-only, so a case-sensitive equality check never matches. `maleperson` is accepted and shows in the picker as a look-alike of the built-in.
- **Failure scenario:** A bundle with pack `aux` or `nul` is imported or uploaded. The write goes to a device, or the import fails half-way into the Finding 2 rollback path. Separately, a bundle ships `maleperson`, which shows up next to `malePerson` and can be confused with it.
- **Evidence:** public/assets/characters contains `femaleAdventurer femalePerson maleAdventurer malePerson robot zombie`; the plan's regex has no reserved-name exclusion.
- **Suggested fix:** Reject `/^(con|prn|aux|nul|com\d|lpt\d)$/`. Compare against built-ins with `toLowerCase()`. Test both in `test/appearance.test.js`.

## Finding 6: `byType` has no limit and accepts prototype keys; an untrusted bundle can bloat every SSE broadcast
- **Severity:** Medium
- **Location:** phase-01 Steps 1 (only `bySession` capped at 500) + Steps 4 (`snapshot()` includes `characters`); phase-02 Step 3 (type key `^[\w:.-]{1,64}$`); phase-05 Steps 4
- **Flaw:** `byType` (and `byProvider`, beyond the 3 allowed keys on import) has no key limit. The full `appearance.characters` goes into `snapshot()`, which is serialized on every `broadcast()` to every SSE client (server.js:1817-1821) and returned without a token by `GET /state` (server.js:1848). The type regex also accepts `__proto__`, `constructor` and `toString`. Plain-object lookups such as `byType[a.type]` then return inherited functions, and an import sanitizer written as `out[k] = v` over a `JSON.parse` result that has an own `__proto__` key changes the output object's prototype.
- **Failure scenario:** A 30 MB bundle (under the 32 MB limit) holds 300k `byType` entries. After import, every hook event re-serializes a multi-MB snapshot to every tab, and the board and CPU stall. An agent of type `constructor` makes `charOf` read `Object` as a pack id.
- **Evidence:** server.js:1817-1821, 1848; phase-01 Step 1 caps `bySession` only.
- **Suggested fix:** Cap `byType` (for example 200 keys). Restrict `byProvider` keys to `gemini|agy|workflow` on read. Build maps with `Object.create(null)` and look them up with `Object.hasOwn`. Reject `__proto__`, `constructor` and `prototype` as keys.

## Finding 7: The PNG check reads only the header, so a small file can still be heavy to display (APNG frames, non-image data)
- **Severity:** Medium
- **Location:** phase-03 Steps 3 (signature + IHDR + 16-512 px + 512 KB); phase-04 "Extension trace" (APNG named as the next variant)
- **Flaw:** The check stops at IHDR. An APNG (`acTL` chunk) of 512×512 can declare thousands of tiny `fdAT` frames within 512 KB. Every open tab decodes and animates them, once for each agent using the pack. Trailing data after `IEND`, or `tEXt`/`zTXt` chunks carrying HTML or JS, also passes. `nosniff` plus `image/png` keeps that harmless in the browser, but the bundle then carries arbitrary payloads to another machine under a "validated" label.
- **Failure scenario:** An imported emote or sprite APNG with 20k frames pins the CPU on every viewer and freezes the board, a denial of service on the target office.
- **Evidence:** phase-03 Step 3 lists only the signature, IHDR and size checks; server.js:1500 (`nosniff` is the only reason polyglots are inert).
- **Suggested fix:** Walk all chunks: verify each length and CRC, require `IEND` as the final chunk with no trailing bytes, reject `acTL`/`fcTL`/`fdAT` until APNG is in scope, and allow only critical chunks plus a small ancillary allow-list.

## Finding 8: `Cache-Control: no-cache` on user sprites conflicts with frame-by-frame sprite swapping
- **Severity:** Medium
- **Location:** phase-01 Steps 3 ("`Cache-Control: no-cache` cùng ETag theo mtime")
- **Flaw:** The existing code caches built-in sprites for a day on purpose: "Sprites swap many times a second while agents animate: they must come from the browser cache" (server.js:1527-1528). The walk loop assigns `p.sprite.src = spriteUrl(...)` on every frame (app.js:374). With `no-cache`, the browser may send a conditional request on each assignment it does not serve from the in-document memory cache. That traffic hits the unauthenticated `handleRaw` path, which stats files under `data/assets`.
- **Failure scenario:** Twenty animated agents on custom packs times several tabs generate hundreds of 304 round-trips per second to 127.0.0.1:4317. That competes with hook POSTs and SSE and adds file-system load on Windows Defender-scanned paths.
- **Evidence:** server.js:1527-1528; public/app.js:374, 380.
- **Suggested fix:** Serve user assets with long `max-age` under a content-versioned URL (`?v=<mtime-or-hash>` from the catalog). The 10 s catalog refresh then changes the URL when a file changes, so pages still pick up new art without revalidation storms.

## Finding 9: The 32 MB import body is fully buffered, parsed twice and broadcast; the per-action limit design has no ceiling
- **Severity:** Medium
- **Location:** phase-03 Step 1 (`actionLimits`); phase-05 Files (32 MB) + Steps 3 (`dryRun` then real import, each with the full `bundle`)
- **Flaw:** `readJson` buffers the whole body, concatenates it, converts it to a UTF-8 string and runs `JSON.parse` (server.js:1561-1562). That is roughly 3-4× the body size in memory, plus a base64 decode for every asset. The two-step flow uploads and parses the same 32 MB twice. `route()` calls `broadcast()` after every action, including `dryRun` (server.js:1805). The plan lets any module declare any limit, with no upper bound in `server.js`, and the over-limit drain still allows `limit + DRAIN_MAX` bytes (server.js:1553).
- **Failure scenario:** The page holds the token; with XSS from Finding 4 any script can do the same. It sends 32 MB imports in parallel. Each costs about 130 MB of heap, and a few concurrent ones crash the single-process server that also serves the hooks.
- **Evidence:** server.js:1541-1565, 1803-1807.
- **Suggested fix:** Clamp `actionLimits` in `server.js` (for example to ≤ 32 MB) and allow only one import in flight (429 otherwise). Have `dryRun` return a digest and a server-held staging id so the second call does not resend the bundle. Skip `broadcast()` for dry runs.

## Finding 10: Fact-check errors in the plan's code references
- **Severity:** Medium
- **Location:** plan.md Overview ("Màu lấy từ `DEPT_HUES` (`server.js:41`)"); phase-04 Files (`roomLabel` "dòng 38"; app.js "117-121"); phase-04 Steps 5 ("Server đọc hue ... Khi đổi hue ... cập nhật màu")
- **Flaw:** (a) Room colors on the map and in the room list come from client `ROOM_COLORS` (app.js:14, 282, 638), not `DEPT_HUES`. `DEPT_HUES` only sets the coordinator's `c.hue` (server.js:320). Changing `rooms.deptN.hue` in the server alone leaves room colors unchanged, and the implementer may then add a new, unvalidated color path into the app.js:282/649 sinks. (b) `roomLabel` is at lib/tasks.js:37, not 38. It is a module-level pure function with no access to `ctx`, and its output is stored permanently inside task event strings (tasks.js:260, 276, 485, 501), so renamed rooms do not change old history. (c) app.js:117-121 is `deptLabel`/`Hội trường` logic; the innerHTML room title is at app.js:281.
- **Failure scenario:** Phase 4's verification ("Bản đồ ... đều đổi" after setting hue 20) fails, or is "fixed" ad hoc by interpolating a config value into the `innerHTML` template.
- **Evidence:** public/app.js:14, 117-121, 280-282, 638, 649; server.js:41, 320; lib/tasks.js:37, 260, 276, 485, 501.
- **Suggested fix:** Correct the line references. Derive `ROOM_COLORS` on the client from the validated `rooms.deptN.hue` (`hsl()` computed in code, never a raw string). Pass the room-label resolver into `lib/tasks.js` through `ctx`, and state explicitly that past task events keep the old names.

---

Status: DONE_WITH_CONCERNS
Summary: 10 findings (4 High, 6 Medium). The main risks are an export endpoint that cannot be implemented securely as specified, an import that wipes or races existing assets, unvalidated hand-dropped assets that are served and exported, and untrusted bundle strings reaching existing `innerHTML` sinks in a page that holds the token.
Concerns/Blockers: Findings 1-4 should be fixed in the plan before implementation; Finding 4 can lead to running a process (session spawn) from an imported bundle.
