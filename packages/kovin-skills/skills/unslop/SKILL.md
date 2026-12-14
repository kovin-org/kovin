---
name: skill-unslop
slug: unslop
description: Pre-PR diff cleanup skill — audit git diff on the current branch to strip AI-generated slop (obvious/redundant comments, dead code, speculative wrappers, unused exports, unnecessary defensive branches, unrelated churn) while preserving behavior and tests. Use before opening a PR or when cleaning up a branch.
summary_ja: PR 前の diff 清掃：冗長コメント・死んだコード・過剰な分岐を削って綺麗に整形
kind: skill
---

# Skill: Unslop (`/unslop`)

Audit your branch diff with a ruthless editorial eye and remove low-value code bloat without changing intended behavior.

## Procedure

1. **Inspect the Full Diff**
   - Run `git status` and `git diff <base>...HEAD` (plus unstaged changes) to review every changed line.

2. **Eliminate Slop Patterns**
   - **Obvious narration comments**: Remove comments that merely restate what the next line of code does (`// increment counter`, `// return result`). Keep comments ONLY when explaining non-obvious invariants, security constraints, or "why".
   - **Dead code & unused symbols**: Remove unused imports, unused parameters, unreachable branches, and leftover debug logs.
   - **Speculative abstractions**: Inline single-use pass-through wrappers, unused config flags, or premature interfaces with only one implementation.
   - **Impossible defensive checks**: Remove redundant null/type guards on already-validated internal types unless sitting at an untrusted external boundary.
   - **Unrelated churn**: Revert accidental reformatting or edits to untouched code outside the task scope.

3. **Re-Verify After Cleanup**
   - Re-run build, typecheck, and tests (`principle-prove-it-works`) to prove the cleanup broke nothing.
   - Summarize what was trimmed and confirm tests still pass.
