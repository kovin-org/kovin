---
name: principle-laziness-protocol
description: Build only what is necessary; resist speculative abstractions, premature generalizations, and unrequested scope creep.
kind: principle
---

# Principle: Laziness Protocol

Every extra line of code is maintenance liability. Prefer the simplest design that cleanly satisfies the current requirement and known architectural boundaries.

## Rules

- Reuse existing repository utilities, patterns, and libraries before writing new helpers.
- Do not add speculative flags, unused plugins, or "just in case" abstractions unless explicitly required by the design boundary.
- Keep diffs tightly focused on the user's request—do not reformat unrelated files or refactor working code outside your scope.
- Prefer small, composable, readable modules over deeply layered indirection.
