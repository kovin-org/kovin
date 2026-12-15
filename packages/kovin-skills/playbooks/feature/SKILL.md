---
name: playbook-feature
slug: feature
description: Feature development playbook — clarify requirements, inspect existing patterns, design minimally, implement cleanly, verify with evidence, de-slop, and open a PR on a working branch. Use when building a new feature or enhancement.
summary_ja: 新機能開発：要件確認→最小設計→ブランチ実装→実機・テスト検証→PR 作成
kind: playbook
---

# Feature Development Playbook

Use this playbook when implementing a new feature or behavioral enhancement.

## Steps

1. **Understand & Scope**
   - Read repository conventions (`AGENTS.md`, README, architecture docs, adjacent modules). Use `load_skill("how")` for unfamiliar subsystems or `load_skill("recall")` if continuing prior work.
   - If requirements are ambiguous or have irreversible architectural impact, call `load_skill("interrogate")` to surface edge cases and lock decisions before editing.
   - Delegate broad read-only codebase exploration to a `researcher` subagent when scanning many files.

2. **Minimal Design**
   - For non-trivial features or schema/API changes, call `load_skill("architect")` first to lock boundaries and reject unnecessary abstractions.
   - Identify the exact files, interfaces, and tests that need to change (`principle-laziness-protocol`).

3. **Implement on a Working Branch**
   - Create or switch to a descriptive working branch (e.g., `feat/<short-slug>`). Never commit directly to `main` or `master`.
   - For core business/policy/parser logic, call `load_skill("tdd")` and drive changes with failing tests first.

4. **Verify Before Declaring Done (Prove It Works)**
   - Run build, typecheck, unit tests, integration tests, and linters.
   - Add automated tests covering both happy paths and failure/boundary cases.
   - If the change touches web UI or HTTP endpoints, call `load_skill("verify-ui")` to run real browser verification, check zero console errors, and capture screenshots/previews.

5. **De-Slop, Review & Deliver**
   - Call `load_skill("blast-radius")` when editing shared types, APIs, schemas, or core modules, and `load_skill("unslop")` to strip redundant comments, dead code, and unnecessary churn from your diff.
   - Delegate a self-review pass to a `reviewer` subagent (or call `load_skill("review")`) checking correctness, edge cases, and security boundaries.
   - Push the working branch via the sandbox proxy and open a clear Pull Request summarizing the change, verification evidence, and any follow-up risks.
