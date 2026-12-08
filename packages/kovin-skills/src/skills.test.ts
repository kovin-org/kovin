import { describe, expect, it } from "vitest";
import { loadBuiltinSkills, mergeSkillsWithRepo, renderSkillBundlePrompt } from "./index.js";

describe("@kovin/skills", () => {
  it("loads built-in pstack playbooks and principles", () => {
    const bundle = loadBuiltinSkills();
    expect(bundle.playbooks.map((p) => p.name)).toEqual([
      "playbook-bugfix",
      "playbook-feature",
      "playbook-outer-loop",
      "playbook-research",
      "playbook-review",
    ]);
    expect(bundle.principles.map((p) => p.name)).toEqual([
      "principle-laziness-protocol",
      "principle-prove-it-works",
      "principle-security-boundaries",
    ]);
  });

  it("merges repository AGENTS.md and .kovin/ overrides cleanly", () => {
    const builtin = loadBuiltinSkills();
    const merged = mergeSkillsWithRepo(builtin, {
      agentsMd: "# Repo Conventions\nAlways run pnpm test before PR.",
      kovinFiles: {
        "principles/principle-laziness-protocol/SKILL.md": `---
name: principle-laziness-protocol
description: Custom repo override
kind: principle
---
Prefer boring SQL over ORMs.`,
        "playbooks/deploy/SKILL.md": `---
name: playbook-deploy
description: Custom deploy playbook
kind: playbook
---
Run smoke tests first.`,
      },
    });

    expect(merged.playbooks.some((p) => p.name === "playbook-deploy" && p.source === "repo")).toBe(true);
    const overridden = merged.principles.find((p) => p.name === "principle-laziness-protocol");
    expect(overridden?.source).toBe("repo");
    expect(overridden?.body).toContain("Prefer boring SQL");

    const prompt = renderSkillBundlePrompt(merged);
    expect(prompt).toContain("Target Repository AGENTS.md");
    expect(prompt).toContain("Always run pnpm test before PR.");
    expect(prompt).toContain("playbook-deploy");
  });
});
