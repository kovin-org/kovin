---
name: skill-learn
slug: learn
description: Distill verified project conventions, human corrections, debugging tricks, or repeatable workflows from the current session into a concise update to AGENTS.md or a reusable .kovin/ SKILL.md. Use when the user asks to remember a lesson, persist a workflow, or turn a solved procedure into a skill.
summary_ja: 手順・知見のスキル化：この会話で得た知見を AGENTS.md や .kovin/ スキルへ定着
kind: skill
---

# Skill: Learn (`/learn`)

Capture durable, high-signal lessons from the current session so future runs do not repeat the same mistakes or rediscover the same setup steps.

## Procedure

1. **Extract Only Durable, High-Signal Lessons**
   - Review what actually mattered in this session: human corrections, non-obvious repository invariants, exact verification commands, environment gotchas, or repeatable multi-step workflows.
   - Exclude one-off task requirements, transient typos, and secrets/credentials (never write tokens, URLs with secrets, or private user PII).

2. **Choose the Right Target Layer**
   - **Short always-on repo convention** (1–5 bullets, e.g., build command, style rule, security invariant) -> edit `AGENTS.md`.
   - **Always-on short engineering principle** (project-wide philosophy) -> `.kovin/principles/<slug>/SKILL.md` (`kind: principle`).
   - **On-demand repeatable procedure** (multi-step workflow, checklist, deploy/debug guide) -> `.kovin/skills/<slug>/SKILL.md` (`kind: skill`, with `slug`, `description`, `summary_ja`, and optional `references/`).
   - **End-to-end task workflow** -> `.kovin/playbooks/<slug>/SKILL.md` (`kind: playbook`).

3. **Check Existing Files & Avoid Bloat**
   - Read existing `AGENTS.md` and `.kovin/` files first. Merge into an existing section or skill rather than creating duplicates.
   - Keep rules concrete, verifiable, and concise (`principle-laziness-protocol`).

4. **Confirm or Deliver Cleanly**
   - When the user has not explicitly asked to commit/open a PR yet (or when multiple placements make sense), summarize the proposed rule/skill diff clearly (using `render_ui` with confirm buttons when helpful) before pushing.
   - When delivering to GitHub, commit on a dedicated working branch (e.g. `docs/learn-<slug>`) and open a concise PR explaining what friction this prevents.
