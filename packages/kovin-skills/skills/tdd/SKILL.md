---
name: skill-tdd
slug: tdd
description: Strict Red-Green-Refactor test-driven development skill — write a failing test encoding the exact requirement or bug first, implement the minimal passing change, then refactor cleanly. Use for bug fixes, policy/business logic, parsers, and API contracts.
summary_ja: テスト駆動開発：失敗テスト（Red）→最小実装（Green）→整理（Refactor）で実装
kind: skill
---

# Skill: TDD (`/tdd`)

Drive implementation through deterministic automated tests using a strict **Red -> Green -> Refactor** loop.

## Procedure

1. **RED — Write a Real Failing Test First**
   - Identify the existing test file and runner (`vitest`, `jest`, `pytest`, etc.).
   - Write a focused test asserting real observable behavior (happy path + key boundary/failure case). Never write tautological assertions or mock away the unit under test.
   - Run the test and **confirm it fails for the expected reason** before writing production code.

2. **GREEN — Minimal Implementation**
   - Write the smallest clean code change needed to make the failing test pass.
   - Re-run the targeted test and verify it passes.

3. **REFACTOR — Clean Up While Green**
   - Remove duplication, clarify naming, and tighten types without altering behavior.
   - Run the full relevant test suite and typecheck to verify zero regressions.
   - Report the observed Red -> Green test evidence in your final summary.
