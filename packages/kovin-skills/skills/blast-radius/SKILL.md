---
name: skill-blast-radius
slug: blast-radius
description: Impact & regression boundary audit skill — inspect everything outside the current diff (callers, cross-package types, API/SSE/DB contracts, config schemas, RBAC boundaries) that could unexpectedly break, and produce a concrete verification checklist.
summary_ja: 影響範囲・波及リスク監査：diff の外側で壊れうる呼び出し元・API契約・権限境界を総点検
kind: skill
---

# Skill: Blast Radius (`/blast-radius`)

Audit what can break **outside** the edited files before merging or shipping a change.

## Procedure

1. **Enumerate Changed Surfaces**
   - Run `git status` and `git diff <base>...HEAD` (plus unstaged changes) to list every modified export, function signature, type/schema, HTTP/SSE payload, DB column/query, config option, CLI flag, or UI prop.

2. **Trace Downstream Callers & Contracts**
   - Search across all packages/modules for every caller, importer, test fixture, and runtime consumer of the changed surfaces.
   - For wide monorepo changes touching shared core packages, delegate parallel read-only caller scans via `spawn_subagent` (`readOnly: "true"`).
   - Specifically check:
     - **Serialization & Persistence**: Backwards compatibility with existing SQLite rows, persisted session events, cookies, or config files.
     - **Trust & Policy Boundaries**: RBAC, `personal` vs `team` isolation, classification checks, proxy allowlists, and secret redaction.
     - **Runtime & Build Order**: Package build order, re-exports, optional fields, and error propagation.

3. **Classify Risks & Prove Safety**
   - Report concrete affected call sites (`file:line`), risk level (`HIGH` / `MEDIUM` / `LOW`), and whether each impact is already covered by an executed test or needs an additional check.
   - When 3+ distinct impact areas exist, consider summarizing the impact matrix via `render_ui` (`Table` + `Callout`) for fast review.
   - Do NOT claim "no impact" without citing the searches or tests that proved it.
