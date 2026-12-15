---
name: skill-interrogate
slug: interrogate
description: Adversarial spec, design, and diff interrogation skill — challenge weak assumptions, uncover hidden edge cases, race conditions, security gaps, and removable complexity before or after implementation.
summary_ja: 仕様・設計・diff の徹底尋問：曖昧な前提・エッジケース・削れる複雑さを鋭く炙り出す
kind: skill
---

# Skill: Interrogate (`/interrogate`)

Pressure-test a specification, design proposal, or code diff by questioning every assumption instead of rubber-stamping it.

## Procedure

1. **Identify Mode**
   - **Pre-Implementation (Spec / Design Interrogation)**: Challenge requirements and boundaries before writing code.
   - **Post-Implementation (Diff / PR Interrogation)**: Stress-test an existing branch diff or plan for subtle failure modes.

2. **Attack the Hard Questions**
   - **Simplification / Deletion**: What part of this requirement or abstraction can be deleted without losing user value (`principle-laziness-protocol`)?
   - **Failure & Edge Modes**: What happens on empty/malformed inputs, retries, duplicate events, partial failures, process restarts, or concurrent requests?
   - **Boundaries & Invariants**: Which trust, RBAC, classification, or persistence invariants could silently drift or break?
   - **Hidden Coupling**: Does this introduce implicit ordering, silent fallbacks, or hard-to-reverse migrations?

3. **Surface Sharp Findings & Decisions**
   - Cite exact `file:line` references for every code-level challenge; avoid vague hypotheticals.
   - Keep questions high-signal and concrete (3–6 sharpest points, ordered by impact) with a recommended default for each.
   - In pre-implementation mode when user decisions are needed before editing, present key trade-offs with `render_ui` (`Table` / `Callout` + `Actions` choice buttons, `awaitResponse: true`) so the user can lock decisions in one click.
