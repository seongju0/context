---
name: context-checkpoint
description: Checkpoint consequential unsaved understanding for the currently attached Context project.
---

# Context Checkpoint

1. Confirm the attached project (`context_session` `action: "status"`). If none is attached, report that no project is attached and stop.
2. Review what changed in this session that a fresh session must know without reopening code, history, or reports: causal findings, choices/reasons/rejected alternatives, constraints, uncertainty, and consequential completion implications.
3. Update the intrinsic Brief for concise understanding and pointers; update owning research/design topics for detailed rules, reasons and scoped approval provenance. Use `context_document` (`action: "save"`) with current owner revision and expected_version in every existing-update mode; omit unchanged metadata and kind for Brief. Reconcile affected claims without inventing approval. Topic/archive bodies are read on demand, not injected by the index. The source archive is immutable historical provenance, not a decision register or editable document.
4. Use `context_project action=update` only for title/outcome/status/depends_on/questions/external_links. Outcome changes need actual current-request approval evidence; saved sign-off is not action authority. Retired evidence/decision/reference writes reject. Each write is atomic, not the whole multi-document maintenance pass; inspect catalog/body after uncertain writes before retrying.
5. If no unsaved understanding remains (including after document saves already made), call `context_session action=acknowledge` with `reason: "no_change"` instead of an empty checkpoint.
6. If approval is missing, acknowledge `needs_approval` and ask; this records an unresolved question, never approval or completion. Do not begin further implementation after preserving.
