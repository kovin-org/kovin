---
name: principle-model-the-domain
slug: model-the-domain
description: Model data shapes, state transitions, and ownership before writing logic; validate untrusted inputs at boundaries and make illegal states unrepresentable with strong types.
summary_ja: 型・データ構造先行：処理より先にデータ構造と状態遷移を固め、不正状態を型で防ぐ
kind: principle
---

# Principle: Model the Domain First

Get the data shapes and boundaries right first; clean control flow follows naturally.

## Rules

- **Shape Before Logic**: Define explicit types, discriminated unions, and state transitions before writing branching logic — make impossible states unrepresentable instead of juggling parallel boolean flags (`isLoading` + `isError` + `isDone`).
- **Single Source of Truth**: Keep each piece of state owned in one place and derive views from it rather than synchronizing duplicate copies across modules or UI hooks.
- **Validate at Boundaries, Trust Inside**: Parse and validate untrusted external inputs (HTTP, config, CLI, LLM/MCP outputs) strictly at entry boundaries, then rely on strong internal types instead of scattering redundant null/type checks or `any` casts.
- **Explicit Contracts**: Prefer clear domain names and narrow interfaces over generic stringly-typed bags (`Record<string, unknown>`) inside core logic.
