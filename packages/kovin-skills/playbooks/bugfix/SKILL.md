---
name: playbook-bugfix
description: Bug fix playbook — reproduce the defect first, capture it in a failing automated test, isolate root cause, apply a minimal fix, and verify no regressions.
kind: playbook
---

# Bug Fix Playbook

Use this playbook when diagnosing and fixing a bug, regression, or unexpected runtime failure.

## Steps

1. **Reproduce First**
   - Never guess a fix without reproducing the failure or isolating concrete evidence (stack trace, failing assertion, deterministic repro command).
   - Inspect logs, git blame/history, and related modules.

2. **Write a Failing Test**
   - Encode the reproduction as a minimal automated test that fails before your change.
   - Confirm the failure matches the reported symptom.

3. **Root-Cause Analysis & Minimal Fix**
   - Fix the underlying cause rather than masking symptoms.
   - Keep the change tightly scoped; avoid opportunistic refactors unrelated to the defect.

4. **Verify & Regress-Check**
   - Confirm the new test now passes.
   - Run the full relevant test suite and typecheck to verify zero regressions.
   - Save reproduction/fix evidence in `artifacts/` when helpful for reviewers.

5. **Deliver**
   - Commit on a working branch (`fix/<short-slug>`), push via the proxy, and open a Pull Request explaining root cause, fix, and test evidence.
