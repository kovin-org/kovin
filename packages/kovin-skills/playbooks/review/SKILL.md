---
name: playbook-review
slug: review
description: Code review playbook — evaluate diffs for correctness, security boundaries, edge cases, test adequacy, and slop/maintainability. Use when reviewing a Pull Request, branch diff, or pending changes.
summary_ja: コードレビュー：バグ・セキュリティ・テスト品質・不要コードを重要度別に診断
kind: playbook
---

# Code Review Playbook

Use this playbook when reviewing a Pull Request, branch diff, or your own pending changes before delivery.

## Review Checklist

1. **Correctness & Edge Cases**
   - Does the change satisfy all stated requirements?
   - Check null/empty inputs, concurrency/race conditions, error propagation, and resource cleanup.

2. **Security & Trust Boundaries**
   - Are credentials, tokens, or secrets ever exposed to untrusted sandboxes, logs, or client bundles?
   - Are authorization, visibility (`personal` vs `team`), and classification checks enforced server-side?
   - Are external inputs validated and shell/SQL/path injections prevented?

3. **Verification Quality**
   - Do tests actually assert behavior (not tautologies or overly mocked stubs)?
   - Were real commands executed and observed passing?

4. **Maintainability (Laziness Protocol)**
   - Is there dead code, speculative abstraction, or unrelated churn?

## Output Format
- Classify findings by severity (`CRITICAL`, `HIGH`, `MEDIUM`, `NIT`) with exact `file:line` references and concrete fixes.
- When reporting 3+ findings or an overall verdict to the user, consider emitting a compact `render_ui` summary card (`Fields` for counts + `Table` of findings + optional fix/approve `Actions` buttons).
