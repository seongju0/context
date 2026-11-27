---
name: context-checkpoint
description: Checkpoint consequential unsaved understanding for the currently attached Context project.
---

# Context Checkpoint

1. Confirm the attached project (`context` `action: "status"`). If none is attached, report that no project is attached and stop.
2. Review what changed in this session that a fresh session must know without reopening code, history, or reports: causal findings, choices/reasons/rejected alternatives, constraints, uncertainty, and consequential completion implications.
3. Update substantial `research` or `design` documents via `context_project_artifact` only when future work needs the body (not every output or QA receipt).
4. Commit structured changes atomically via `context_project_checkpoint` using ID-addressed `evidence: { add, update, remove }`.
5. If nothing meaningful changed, call `context_project_ack` with `reason: "no_change"` instead of an empty checkpoint.
6. Do not begin further implementation after checkpointing.
