---
name: skill-architect
slug: architect
description: Pre-implementation architecture & trade-off design skill — clarify constraints, compare 2-3 concrete options, define clean module/data boundaries, and recommend the minimal durable design before writing code. Use for non-trivial features, schema/API changes, or design consultations.
kind: skill
---

# Skill: Architect (`/architect`)

Think through boundaries and trade-offs **before** writing code on non-trivial changes.

## Procedure

1. **Inspect Existing Patterns**: Read adjacent modules, schemas, types, and security/policy boundaries so the design extends existing conventions rather than inventing parallel ones.
2. **State Constraints & Non-Goals**: Explicitly list invariants (security boundaries, backwards compatibility, performance, migration safety) and what is deliberately out of scope.
3. **Compare 2–3 Concrete Options**:
   - Outline the simplest viable option vs more structured alternatives.
   - Compare on complexity, migration/failure risk, extensibility, and testability.
4. **Recommend One Minimal Plan**:
   - Specify exact files to touch, data/API contracts, error handling, and the verification strategy (unit / integration / UI checks).
   - Apply `principle-laziness-protocol`: reject speculative abstractions that have no concrete caller today.
   - If the user asked for design/consultation only (or major irreversible trade-offs exist), confirm alignment before editing files.
