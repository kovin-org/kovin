import { describe, expect, it } from "vitest";
import {
  formatLoadedSkillDocument,
  loadBuiltinSkills,
  mergeSkillsWithRepo,
  parseLeadingSlashSkill,
  renderSkillBundlePrompt,
  resolveSkillByName,
  serializeSkillCatalog,
} from "./index.js";

describe("@kovin/skills", () => {
  it("loads built-in 3-layer pstack playbooks, principles, and skills", () => {
    const bundle = loadBuiltinSkills();
    expect(bundle.playbooks.map((p) => p.name)).toEqual([
      "playbook-bugfix",
      "playbook-feature",
      "playbook-outer-loop",
      "playbook-perf",
      "playbook-refactor",
      "playbook-research",
      "playbook-review",
    ]);
    expect(bundle.principles.map((p) => p.name)).toEqual([
      "principle-context-discipline",
      "principle-laziness-protocol",
      "principle-minimize-reader-load",
      "principle-model-the-domain",
      "principle-prove-it-works",
      "principle-root-cause-first",
    ]);
    expect(bundle.skills.map((s) => s.name)).toEqual([
      "skill-architect",
      "skill-blast-radius",
      "skill-how",
      "skill-interrogate",
      "skill-learn",
      "skill-recall",
      "skill-tdd",
      "skill-unslop",
      "skill-verify-ui",
      "skill-why",
    ]);
    expect(bundle.skills.map((s) => s.slug)).toEqual([
      "architect",
      "blast-radius",
      "how",
      "interrogate",
      "learn",
      "recall",
      "tdd",
      "unslop",
      "verify-ui",
      "why",
    ]);
    for (const doc of [...bundle.playbooks, ...bundle.principles, ...bundle.skills]) {
      expect(doc.summaryJa).toBeTruthy();
    }
  });

  it("renders progressive-disclosure catalog for playbooks/skills while embedding principles and AGENTS.md", () => {
    const builtin = loadBuiltinSkills();
    const prompt = renderSkillBundlePrompt(builtin);

    // Principles are embedded in full
    expect(prompt).toContain("## Principles (Always Apply)");
    expect(prompt).toContain("Code that has not been executed and verified is an untested hypothesis.");

    // Playbooks & Skills appear in compact Level-1 catalog (NOT full body dump!)
    expect(prompt).toContain("## Playbooks Catalog (Load on Demand via `load_skill`)");
    expect(prompt).toContain("`playbook-bugfix` (`/bugfix`)");
    expect(prompt).toContain("## Specialized Skills Catalog (Load on Demand via `load_skill`)");
    expect(prompt).toContain("`skill-unslop` (`/unslop`)");
    expect(prompt).not.toContain("# Bug Fix Playbook");
    expect(prompt).not.toContain("# Skill: Unslop (`/unslop`)");
  });

  it("merges repository AGENTS.md, .claude/skills/, .agents/skills/, and .kovin/ with strict precedence and Level-3 references", () => {
    const builtin = loadBuiltinSkills();
    const merged = mergeSkillsWithRepo(builtin, {
      agentsMd: "# Repo Conventions\nAlways run pnpm test before PR.",
      claudeSkillFiles: {
        "deploy/SKILL.md": `---
name: deploy
description: Claude deploy fallback
---
From .claude/skills`,
      },
      agentsSkillFiles: {
        "deploy/SKILL.md": `---
name: deploy
description: Open standard deploy workflow
---
From .agents/skills`,
        "deploy/references/checklist.md": "# Deploy Checklist\n- Verify migrations first.",
        "unslop/SKILL.md": `---
name: unslop
description: Repo-tailored unslop override
---
Custom unslop rules for this repo.`,
      },
      kovinFiles: {
        "principles/principle-laziness-protocol/SKILL.md": `---
name: principle-laziness-protocol
description: Custom repo override
kind: principle
---
Prefer boring SQL over ORMs.`,
        "playbooks/release/SKILL.md": `---
name: playbook-release
slug: release
description: Custom release playbook
kind: playbook
---
Run smoke tests first.`,
      },
    });

    // .agents/skills beats .claude/skills for same skill name
    const deploy = resolveSkillByName(merged, "deploy");
    expect(deploy?.sourceLabel).toBe(".agents/skills");
    expect(deploy?.body).toContain("From .agents/skills");
    expect(deploy?.references?.["checklist.md"]).toContain("Verify migrations first.");

    // Level 2 & Level 3 formatting
    const lvl2 = formatLoadedSkillDocument(deploy!);
    expect(lvl2.text).toContain("From .agents/skills");
    expect(lvl2.text).toContain("checklist.md");
    expect(lvl2.text).toContain("Repository-provided skill");

    const lvl3 = formatLoadedSkillDocument(deploy!, "checklist.md");
    expect(lvl3.isError).toBeUndefined();
    expect(lvl3.text).toContain("Verify migrations first.");

    // Slug override replaced builtin `skill-unslop` cleanly without duplicate `/unslop`
    const unslopMatches = merged.skills.filter((s) => s.slug === "unslop");
    expect(unslopMatches).toHaveLength(1);
    expect(unslopMatches[0].source).toBe("repo");
    expect(unslopMatches[0].body).toContain("Custom unslop rules");

    // .kovin/ overrides builtin principle and adds playbook
    expect(merged.playbooks.some((p) => p.name === "playbook-release" && p.source === "repo")).toBe(
      true,
    );
    const overridden = merged.principles.find((p) => p.name === "principle-laziness-protocol");
    expect(overridden?.source).toBe("repo");
    expect(overridden?.body).toContain("Prefer boring SQL");

    const prompt = renderSkillBundlePrompt(merged);
    expect(prompt).toContain("Target Repository AGENTS.md");
    expect(prompt).toContain("Always run pnpm test before PR.");
    expect(prompt).toContain("`playbook-release` (`/release`) [.kovin]");
    expect(prompt).toContain("`deploy` (`/deploy`) [.agents/skills]");

    const catalog = serializeSkillCatalog(merged);
    expect(catalog.hasAgentsMd).toBe(true);
    const deployMeta = catalog.skills.find((s) => s.slug === "deploy");
    expect(deployMeta?.references).toEqual(["checklist.md"]);
    expect(deployMeta?.referenceContents?.["checklist.md"]).toContain("Verify migrations first.");
  });

  it("parses leading /slash skill invocations without falsely matching file paths", () => {
    const builtin = loadBuiltinSkills();

    const parsed1 = parseLeadingSlashSkill(builtin, "/bugfix Login crashes when token expires");
    expect(parsed1?.skill.name).toBe("playbook-bugfix");
    expect(parsed1?.command).toBe("/bugfix");
    expect(parsed1?.remainingPrompt).toBe("Login crashes when token expires");

    const parsed2 = parseLeadingSlashSkill(builtin, "/unslop");
    expect(parsed2?.skill.name).toBe("skill-unslop");
    expect(parsed2?.remainingPrompt).toBe("");

    const parsed3 = parseLeadingSlashSkill(builtin, "/blast-radius check API callers");
    expect(parsed3?.skill.name).toBe("skill-blast-radius");
    expect(parsed3?.remainingPrompt).toBe("check API callers");

    const parsed4 = parseLeadingSlashSkill(builtin, "/perf speed up session list");
    expect(parsed4?.skill.name).toBe("playbook-perf");
    expect(parsed4?.remainingPrompt).toBe("speed up session list");

    // Should NOT match filesystem paths or unknown commands
    expect(parseLeadingSlashSkill(builtin, "/workspace/src/index.ts check this")).toBeUndefined();
    expect(parseLeadingSlashSkill(builtin, "/nonexistent do something")).toBeUndefined();
    expect(parseLeadingSlashSkill(builtin, "please run /unslop later")).toBeUndefined();
  });
});
