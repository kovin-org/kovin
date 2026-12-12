---
name: playbook-research
slug: research
description: Codebase research and technical investigation playbook — gather concrete primary-source evidence, trace execution paths, compare architectural options, and publish a structured report. Use for technical investigations or RFC/design analysis.
kind: playbook
---

# Research & Investigation Playbook

Use this playbook when investigating how a system works, diagnosing architectural trade-offs, or preparing a design proposal.

## Steps

1. **Trace Primary Sources**
   - Inspect actual source code, configs, tests, and schemas directly. Never speculate about uninspected files.
   - Use `spawn_subagent` with read-only research roles when comparing multiple subsystems in parallel.

2. **Synthesize Findings with Citations**
   - Reference exact file paths, symbol names, and line numbers.
   - Separate verified facts from hypotheses or open questions.

3. **Publish Structured Artifact**
   - Write a clear markdown report via `write_artifact` (e.g., `artifacts/research-report.md`) covering:
     - Executive summary
     - Current architecture / call flow
     - Trade-off matrix of options
     - Recommended next steps
