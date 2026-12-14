---
name: playbook-research
slug: research
description: Codebase research and technical investigation playbook — gather concrete primary-source evidence, trace execution paths, compare architectural options, and publish a structured report. Use for technical investigations or RFC/design analysis.
summary_ja: コード・技術調査：一次ソースを根拠に現状分析・比較表・推奨案を整理
kind: playbook
---

# Research & Investigation Playbook

Use this playbook when investigating how a system works, diagnosing architectural trade-offs, or preparing a design proposal.

## Steps

1. **Trace Primary Sources**
   - Inspect actual source code, configs, tests, and schemas directly. Never speculate about uninspected files.
   - Use `spawn_subagent` with read-only research roles when comparing multiple subsystems in parallel.
   - Do NOT run dependency installs (`pnpm install`), full builds, or test suites during a read-only investigation unless runtime measurements are explicitly requested.

2. **Synthesize Findings with Citations**
   - Reference exact file paths, symbol names, and line numbers.
   - Separate verified facts from hypotheses or open questions.

3. **Present Structured Results**
   - When comparing 2+ options or presenting quantitative metrics/findings, use `render_ui` (`Table`, `Chart`, `Callout`, and optional `Actions` buttons if a user decision is needed) so both Web UI and Slack users can scan trade-offs instantly.
   - For deep reports, write a clear markdown report via `write_artifact` (e.g., `artifacts/research-report.md`) covering executive summary, architecture/call flow, trade-off matrix, and recommended next steps.
