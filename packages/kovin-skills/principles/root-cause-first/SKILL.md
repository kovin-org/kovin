---
name: principle-root-cause-first
slug: root-cause-first
description: Fix underlying root causes instead of masking failures with silent fallbacks, arbitrary retries, or superficial symptom patches.
summary_ja: 根本原因優先：空 catch や場当たり回避ではなく原因そのものを修正
kind: principle
---

# Principle: Root Cause First

Never patch over symptoms when the real fault is elsewhere.

## Rules

- Trace failures to their originating invariant or state transition before editing code.
- Never silence errors with empty `catch {}` blocks, arbitrary `sleep` delays, or lax type casts (`as any`) just to make a test or UI appear green.
- If a fix requires touching a constraint outside your scope, explain the root cause and trade-offs explicitly instead of hiding the problem behind a brittle workaround.
