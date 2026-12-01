---
name: context-recap
description: Synthesize a concise, read-only status card for the currently attached Context project.
---

# Context Recap

1. Call `context_project_recap` for the attached project.
2. Synthesize its returned evidence with relevant conversation into the shared status card:

```markdown
## Status — <project title>

<one-sentence current state>
### This session
- Work supported by this conversation and session evidence.
### Preserved understanding
- Brief understanding and uncertainty, with scoped agreement provenance from owning topics when consulted; historical archive is not current agreement.
### Artifacts to know
- Document title/purpose plus `context_project_artifact` read target or stable reference.
### Remaining
- Pending work/decisions (not execution permission).
```

3. Use one or two high-signal bullets per nonempty section, omit empty sections, and deduplicate.
4. Keep this strictly read-only: do not save, refresh, acknowledge, attach, or start implementation.
