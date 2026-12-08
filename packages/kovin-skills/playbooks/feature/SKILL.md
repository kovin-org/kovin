---
name: playbook-feature
description: Feature development playbook — clarify requirements, inspect existing patterns, design minimally, implement cleanly, verify with evidence, and open a PR on a working branch.
kind: playbook
---

# Feature Development Playbook

Use this playbook when implementing a new feature or behavioral enhancement.

## Steps

1. **Understand & Scope**
   - Read repository conventions (`AGENTS.md`, README, architecture docs, adjacent modules).
   - If requirements are ambiguous or have irreversible architectural impact, ask concise clarifying questions or surface trade-offs before editing.
   - Delegate broad read-only codebase exploration to a `researcher` subagent when scanning many files.

2. **Minimal Design**
   - Identify the exact files, interfaces, and tests that need to change.
   - Follow existing project patterns rather than introducing parallel abstractions.
   - Apply the **Laziness Protocol**: implement only what is needed for the requested capability.

3. **Implement on a Working Branch**
   - Create or switch to a descriptive working branch (e.g., `feat/<short-slug>`). Never commit directly to `main` or `master`.
   - Make focused, cohesive edits. Keep diffs clean and readable.

4. **Verify Before Declaring Done (Prove It Works)**
   - Run typecheck, unit tests, integration tests, and linters.
   - Add automated tests covering both happy paths and failure/boundary cases.
   - If the change has a web UI or API server, start it inside the sandbox, expose a preview via `expose_preview`, or capture verification logs/screenshots into `artifacts/`.

5. **Review & Deliver**
   - Delegate a self-review pass to a `reviewer` subagent checking correctness, edge cases, and security boundaries.
   - Push the working branch via the sandbox proxy and open a clear Pull Request summarizing the change, verification evidence, and any follow-up risks.
