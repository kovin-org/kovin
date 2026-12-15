---
name: playbook-bugfix
slug: bugfix
description: Bug fix playbook — reproduce the defect first, capture it in a failing automated test, isolate root cause, apply a minimal fix, and verify no regressions. Use when diagnosing and fixing a bug, crash, or regression.
summary_ja: バグ修正：再現確認→失敗テスト作成→根本原因の修正→回帰検証→PR 作成
kind: playbook
---

# Bug Fix Playbook

Use this playbook when diagnosing and fixing a bug, regression, or unexpected runtime failure.

## Steps

1. **Reproduce First**
   - Never guess a fix without reproducing the failure or isolating concrete evidence (stack trace, failing assertion, deterministic repro command).
   - Inspect logs, git blame/history, and related modules (call `load_skill("how")` to trace execution paths or `load_skill("why")` to understand historical invariants).

2. **Write a Failing Test**
   - Call `load_skill("tdd")` and encode the reproduction as a minimal automated test that fails before your change.
   - Confirm the failure matches the reported symptom.

3. **Root-Cause Analysis & Minimal Fix**
   - Follow `principle-root-cause-first`: fix the underlying invariant rather than masking symptoms with silent catches or sleeps.
   - Keep the change tightly scoped; avoid opportunistic refactors unrelated to the defect.

4. **Verify & Regress-Check**
   - Confirm the new test now passes.
   - Run the full relevant test suite, build, and typecheck to verify zero regressions.
   - For UI bugs, call `load_skill("verify-ui")` to confirm the fix visually and verify zero console errors.

5. **De-Slop & Deliver**
   - Call `load_skill("blast-radius")` if the fix touches shared contracts/invariants, and `load_skill("unslop")` to ensure the diff is minimal and clean.
   - Commit on a working branch (`fix/<short-slug>`), push via the proxy, and open a Pull Request explaining root cause, fix, and test evidence.
