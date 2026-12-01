---
name: context-tighten
description: Review and reversibly tighten visibility of the attached Context project based on verified progress.
---

# Context Tighten

1. Read the attached project with `context_project` (`action: "get"`, `view: "full"`).
2. Only if verified progress makes topics redundant, call `context_project_tighten`:
   - Keep active rules, approvals, unresolved constraints, completion evidence, and governing research/design visible.
   - Use `consult_on_demand_artifacts` / `restore_artifacts` for reversible topic visibility. Brief/archive cannot be hidden or retired; context refs belong to context_link.
   - Retire artifacts (`retire_artifacts`) only when no longer governing remaining work, never automatically on merge.
   - Restoring visibility does not promote a reference/superseded topic to current. Update prose with pinned document edits, not retired findings/decision/reference fields.
3. Do not change project direction or begin further implementation. If no meaningful tightening is justified, explain briefly without writing.
