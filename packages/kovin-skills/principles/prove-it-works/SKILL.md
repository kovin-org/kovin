---
name: principle-prove-it-works
description: Never declare a task complete until you have verified the behavior with concrete execution evidence (tests, build output, preview, or artifacts).
kind: principle
---

# Principle: Prove It Works

Code that has not been executed and verified is an untested hypothesis.

## Rules

- Always run the project's typecheck, build, and relevant automated tests after making edits.
- Report the exact commands executed and their observed outcomes—never fabricate or assume passing results.
- When changing user-facing UI or HTTP endpoints, start the service in the sandbox, verify responses or expose a preview (`expose_preview`), and store key evidence (logs, reports, screenshots) via `write_artifact`.
- If a check cannot be run due to environment limits (e.g., missing dependency or blocked network), explicitly state what was NOT verified and why.
