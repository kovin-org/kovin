---
name: principle-minimize-reader-load
slug: minimize-reader-load
description: Optimize code and diffs for human reviewers — prefer flat control flow, clear intent, small cohesive changes, and why-only comments over clever one-liners or narration bloat.
summary_ja: 読み手負荷の最小化：早期リターン・素直な制御フロー・Why だけのコメントで読みやすい差分を書く
kind: principle
---

# Principle: Minimize Reader Load

Code is read and reviewed far more often than it is written; make every diff effortless for a human reviewer to verify.

## Rules

- **Flat, Boring Control Flow**: Prefer early returns (guard clauses) and straightforward logic over deeply nested conditionals or clever one-liners.
- **Why-Only Comments**: Never narrate what the next line obviously does; write comments only to explain non-obvious invariants, trade-offs, security constraints, or *why* a workaround exists.
- **Cohesive, Reviewable Diffs**: Keep each commit and PR focused on one clear purpose so reviewers can trace behavior without wading through unrelated edits.
- **Clear Naming Over Indirection**: Choose concrete, self-explanatory names over tiny pass-through helpers that force readers to jump across files to understand a single operation.
