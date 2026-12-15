---
name: playbook-perf
slug: perf
description: Measurement-first performance optimization playbook — capture a reproducible baseline first, profile the real bottleneck, apply a minimal behavior-preserving fix, and prove the speedup under identical conditions. Use for latency, throughput, memory, or build-speed improvements.
summary_ja: 計測ファーストの性能改善：ベースライン計測→ボトルネック特定→最小修正→同条件で再計測
kind: playbook
---

# Performance Optimization Playbook

Use this playbook whenever investigating or improving latency, throughput, memory usage, bundle size, or build/test speed. **Never optimize on guesswork.**

## Steps

1. **Define Target Metric & Capture Baseline First**
   - Establish a concrete, deterministic benchmark or timing command (latency p50/p95, runtime ms, memory MB, bundle KB, query count).
   - Run the baseline multiple times (discard cold-start noise when relevant) and record exact raw numbers before touching production code.

2. **Profile & Isolate the Real Bottleneck**
   - Measure where time/memory actually goes (trace execution via `load_skill("how")`, timing instrumentation, profiler output, or network/DB call counts).
   - Identify the single largest contributor rather than micro-optimizing cold paths.

3. **Apply Minimal, Behavior-Preserving Optimization**
   - Prefer **deleting unnecessary work** (redundant I/O, N+1 loops, duplicate fetches, avoidable re-renders) over adding complex caching or speculative layers (`principle-laziness-protocol`).
   - Add or run tests locking functional equivalence before and after the change.

4. **Re-Measure Under Identical Conditions (Prove It Works)**
   - Run the exact same benchmark command/workload after your fix and compare before vs after numbers honestly.
   - If the gain is negligible or adds disproportionate complexity, revert rather than shipping unverified optimizations.
   - When presenting clear before/after metrics, visualize them via `render_ui` (`Chart` and/or `Table`) so the improvement is immediately scannable in Web UI and Slack.

5. **Audit Impact & Deliver**
   - Call `load_skill("blast-radius")` and `load_skill("unslop")` to confirm no regressions or leftover timing instrumentation.
   - Run full build, typecheck, and test suites, then open a PR on a working branch (`perf/<short-slug>`) citing exact before/after benchmark commands and measurements.
