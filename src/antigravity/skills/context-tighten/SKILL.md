---
name: context-tighten
description: Review and reversibly tighten visibility of the attached Context project based on verified progress.
---

# Context Tighten

1. Read the attached project with `context_project` (`action: "get"`, `view: "full"`).
2. Only if verified progress makes older records redundant, call `context_project_tighten`:
   - Keep active rules, approvals, unresolved constraints, completion evidence, and governing research/design visible.
   - Use `consult_on_demand_decisions` / `consult_on_demand_artifacts` and `restore_*` for reversible visibility changes.
   - Retire artifacts (`retire_artifacts`) only when no longer governing remaining work, never automatically on merge.
   - Curate evidence by ID (`add`, `update`, `remove`); never write `current_state`.
3. Do not change project direction or begin further implementation. If no meaningful tightening is justified, explain briefly without writing.
