---
name: skill-how
slug: how
description: Deep codebase walkthrough skill — trace exact execution flow, call chains, data shapes, and invariants directly from source files with file:line citations. Use when the user asks how something works, where logic lives, or before modifying unfamiliar code.
summary_ja: コード読解ガイド：処理フローと不変条件を file:line 付きで読み取り専用解説
kind: skill
---

# Skill: How (`/how`)

Explain how a feature, subsystem, or execution path works using **verified primary source code** — never guess or paraphrase from memory.

## Procedure

1. **Locate Entrypoints**: Search for routes, CLI commands, event handlers, or UI components where the flow begins.
2. **Trace End-to-End**: Follow the actual call chain step by step across module boundaries (inputs -> validation/policy -> core logic -> persistence/side effects -> outputs).
3. **Check Edge Cases & Invariants**: Note error paths, security/RBAC checks, caching, and state transitions observed in code.
4. **Present Clearly with Citations**:
   - Start with a concise 2–3 sentence overview.
   - Show the ordered call flow referencing exact `path/to/file.ts:line` symbols.
   - Highlight key data structures, configuration knobs, and gotchas found in the source.
   - Keep this skill strictly read-only unless the user also asks to make changes.
   - Do NOT run dependency installs (`pnpm install` / `npm install`), builds, or test suites during a read-only walkthrough unless the user explicitly asks for runtime verification.
