---
name: shared-data-dir
description: AgentOffice test servers share data/ with the live 4317 server; a second instance can corrupt live task state
metadata:
  type: project
---

AgentOffice `server.js` hard-codes DATA_DIR to `<repo>/data` (no env override as of 2026-12-04). Every test instance (PORT=439x) reads and writes the same `tasks.json` / `sources.json` as the live server on 4317. It also runs any source scheduler that is enabled in that file.

**Why:** On 2026-12-04 a QC instance loaded a task that 4317 was dispatching at that moment. Its `check()` then wrote the task as `assigned` with a WARN. The owner had started using 4317 for real (jira and gchat enabled) during the QC run, so the lead's "restore tasks.json to seq:5 empty" rule would have wiped real data.

**How to apply:** Before starting a test server, compare `data/tasks.json` and `data/sources.json` with what the brief expects. If any channel is enabled or real tasks exist, do not start a second instance on `data/` and do not restore backups; ask the lead. Always set `CLAUDE_OFFICE_CLAUDE_EXE` to a missing `.exe`, so that no terminal can open. Use `agent:false` in Node test clients after a `spawnSync`, because the keep-alive default in Node 24 causes ECONNRESET.
