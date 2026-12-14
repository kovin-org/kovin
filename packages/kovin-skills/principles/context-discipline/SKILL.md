---
name: principle-context-discipline
slug: context-discipline
description: Protect the main context window — load playbooks/skills on demand with load_skill and delegate wide exploration or independent reviews to subagents.
summary_ja: コンテキスト節約：手順は load_skill で必要時に読み込み、広い探索はサブエージェントへ委譲
kind: principle
---

# Principle: Context Discipline

Attention and context capacity are finite; keep the main orchestrator focused on decisions and synthesis.

## Rules

- **Load Before Acting**: Check the Playbooks & Skills catalog first and call `load_skill` when a task matches, rather than guessing procedures.
- **Delegate Broad Scans**: When inspecting many files, comparing multiple subsystems, or triaging several past sessions, spawn read-only subagents (`spawn_subagent` with `readOnly: "true"`) so raw search output stays out of the main thread.
- **Read Surgically**: Prefer bounded line ranges (`startLine` / `endLine`) and targeted searches over dumping entire large files or verbose build logs.
