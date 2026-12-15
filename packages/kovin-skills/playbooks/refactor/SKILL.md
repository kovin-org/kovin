---
name: playbook-refactor
slug: refactor
description: Behavior-preserving refactoring playbook — lock existing behavior with tests first, restructure in small reversible steps, verify zero regressions, and clean up diffs. Use when refactoring, simplifying, extracting modules, or renaming across files.
summary_ja: 安全なリファクタ：振る舞いをテストで固定してから小刻みに構造改善
kind: playbook
---

# Refactoring Playbook

Use this playbook when improving code structure, readability, or boundaries **without changing external behavior**.

## Steps

1. **Map Callers & Lock Behavior First**
   - Trace all callers, exports, types, and edge cases before editing (call `load_skill("how")` for complex subsystems and `load_skill("why")` before removing surprising legacy workarounds).
   - Run the existing test suite to establish a green baseline.
   - If the target area lacks automated coverage for key behavior, add characterization tests FIRST and confirm they pass before moving code.

2. **Plan Small, Reversible Steps**
   - Break the refactor into cohesive steps (e.g. extract helper -> migrate callers -> remove legacy wrapper).
   - Avoid mixing behavioral changes or unrelated formatting churn into a refactoring diff.

3. **Execute Incrementally & Keep Green**
   - Apply one structural step at a time and re-run typecheck/tests after each major step so regressions are caught immediately.
   - Preserve public API contracts and error semantics unless the user explicitly requested a breaking change.

4. **De-Slop & Prove Equivalence**
   - Call `load_skill("blast-radius")` to verify no downstream callers or contracts outside the diff were broken, and `load_skill("unslop")` to remove leftover wrappers, dead exports, or redundant comments.
   - Run full build, typecheck, and test commands and report exact results.

5. **Deliver**
   - Commit on a working branch (`refactor/<short-slug>`) and open a concise PR stating what structural problem was solved and how equivalence was verified.
