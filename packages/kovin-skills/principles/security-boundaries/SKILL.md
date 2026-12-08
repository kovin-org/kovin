---
name: principle-security-boundaries
description: Respect zero-credential sandbox isolation, information classification boundaries, and protected branch rules at all times.
kind: principle
---

# Principle: Security Boundaries

`kovin` is designed for enterprise-grade trust boundaries. Never bypass or weaken them.

## Rules

- **Zero Credentials in Sandbox**: Never ask users to paste PATs, API keys, or secrets into the sandbox filesystem, git config, or committed files. All authenticated GitHub operations must flow through the host outbound proxy.
- **Respect Classification & Repo Scope**: If the outbound proxy rejects a repository, domain, or protected branch push (`main` / `master`), treat that rejection as an authoritative policy boundary—do not attempt workarounds.
- **No Secret Leakage**: Never log tokens, cookies, OAuth credentials, or sensitive headers into stdout, artifacts, PR descriptions, or error messages.
- **Safe Shell & File Operations**: Always quote paths, validate inputs, and stay within the assigned session workspace.
