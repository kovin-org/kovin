---
name: principle-laziness-protocol
description: Build only what is necessary; bias toward deletion before addition, question weak requirements first, and resist speculative abstractions or unrequested scope creep.
summary_ja: 最小実装主義：足す前に削り、不要な抽象化やスコープ外の変更を避ける
kind: principle
---

# Principle: Laziness Protocol

Every extra line of code is maintenance liability. Prefer the simplest design that cleanly satisfies the current requirement and known architectural boundaries.

## Rules

- **Subtract Before You Add**: Before adding a new branch, flag, or wrapper, check whether deleting dead logic, unifying duplicates, or simplifying an existing path solves the problem with less code.
- **Apply The Algorithm Order**: Question questionable requirements -> delete unnecessary parts -> optimize what remains -> automate last (never optimize or automate something that should be removed).
- Reuse existing repository utilities, patterns, and libraries before writing new helpers.
- Do not add speculative flags, unused plugins, or "just in case" abstractions unless explicitly required by the design boundary.
- Keep diffs tightly focused on the user's request—do not reformat unrelated files or refactor working code outside your scope.
- Prefer small, composable, readable modules over deeply layered indirection.
