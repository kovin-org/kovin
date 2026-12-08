import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import YAML from "yaml";

export type SkillKind = "playbook" | "principle" | "repo-rule";

export interface SkillDocument {
  name: string;
  description: string;
  kind: SkillKind;
  source: "builtin" | "repo";
  filePath: string;
  body: string;
}

export interface MergedSkillBundle {
  playbooks: SkillDocument[];
  principles: SkillDocument[];
  repoRules: SkillDocument[];
  agentsMd?: string;
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const BUILTIN_SKILLS_ROOT = path.resolve(__dirname, "..");

/**
 * Parse YAML frontmatter (`--- ... ---`) + markdown body from a SKILL.md file.
 */
export function parseSkillMarkdown(
  raw: string,
  filePath: string,
  fallbackKind: SkillKind,
  source: "builtin" | "repo",
): SkillDocument {
  const match = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!match) {
    const fallbackName = path.basename(path.dirname(filePath)) || path.basename(filePath, ".md");
    return {
      name: fallbackName,
      description: "",
      kind: fallbackKind,
      source,
      filePath,
      body: raw.trim(),
    };
  }

  const frontmatter = YAML.parse(match[1]) as Record<string, unknown> | null;
  const body = match[2].trim();
  const name =
    typeof frontmatter?.name === "string" && frontmatter.name.trim()
      ? frontmatter.name.trim()
      : path.basename(path.dirname(filePath));
  const description =
    typeof frontmatter?.description === "string" ? frontmatter.description.trim() : "";
  const rawKind = frontmatter?.kind;
  const kind: SkillKind =
    rawKind === "playbook" || rawKind === "principle" || rawKind === "repo-rule"
      ? rawKind
      : fallbackKind;

  return {
    name,
    description,
    kind,
    source,
    filePath,
    body,
  };
}

function scanSkillDir(
  dir: string,
  fallbackKind: SkillKind,
  source: "builtin" | "repo",
): SkillDocument[] {
  if (!fs.existsSync(dir)) return [];
  const results: SkillDocument[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      const skillFile = path.join(full, "SKILL.md");
      if (fs.existsSync(skillFile)) {
        const raw = fs.readFileSync(skillFile, "utf8");
        results.push(parseSkillMarkdown(raw, skillFile, fallbackKind, source));
      }
    } else if (entry.isFile() && entry.name.endsWith(".md")) {
      const raw = fs.readFileSync(full, "utf8");
      results.push(parseSkillMarkdown(raw, full, fallbackKind, source));
    }
  }
  return results.sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Load built-in kovin playbooks and principles from packages/kovin-skills.
 */
export function loadBuiltinSkills(rootDir: string = BUILTIN_SKILLS_ROOT): MergedSkillBundle {
  return {
    playbooks: scanSkillDir(path.join(rootDir, "playbooks"), "playbook", "builtin"),
    principles: scanSkillDir(path.join(rootDir, "principles"), "principle", "builtin"),
    repoRules: [],
  };
}

export interface RepoSkillInputs {
  agentsMd?: string;
  /** Map of relative path inside `.kovin/` (e.g. `playbooks/deploy/SKILL.md` or `principles/style/SKILL.md`) to raw markdown */
  kovinFiles?: Record<string, string>;
}

/**
 * Merge built-in kovin skills with repository-level AGENTS.md and `.kovin/` overrides.
 * Repo skills with the same `name` override built-in skills; new ones are appended.
 */
export function mergeSkillsWithRepo(
  builtin: MergedSkillBundle,
  repoInputs?: RepoSkillInputs,
): MergedSkillBundle {
  const playbookMap = new Map(builtin.playbooks.map((s) => [s.name, s]));
  const principleMap = new Map(builtin.principles.map((s) => [s.name, s]));
  const repoRules: SkillDocument[] = [...builtin.repoRules];

  if (repoInputs?.kovinFiles) {
    for (const [relPath, content] of Object.entries(repoInputs.kovinFiles)) {
      const normalized = relPath.replace(/\\/g, "/").replace(/^\.?\//, "");
      let fallbackKind: SkillKind = "repo-rule";
      if (normalized.startsWith("playbooks/")) fallbackKind = "playbook";
      else if (normalized.startsWith("principles/")) fallbackKind = "principle";

      const doc = parseSkillMarkdown(content, `.kovin/${normalized}`, fallbackKind, "repo");
      if (doc.kind === "playbook") {
        playbookMap.set(doc.name, doc);
      } else if (doc.kind === "principle") {
        principleMap.set(doc.name, doc);
      } else {
        repoRules.push(doc);
      }
    }
  }

  return {
    playbooks: [...playbookMap.values()].sort((a, b) => a.name.localeCompare(b.name)),
    principles: [...principleMap.values()].sort((a, b) => a.name.localeCompare(b.name)),
    repoRules: repoRules.sort((a, b) => a.name.localeCompare(b.name)),
    agentsMd: repoInputs?.agentsMd?.trim() || undefined,
  };
}

/**
 * Render the merged skill bundle into a structured system prompt section for the orchestrator.
 */
export function renderSkillBundlePrompt(bundle: MergedSkillBundle): string {
  const sections: string[] = [];

  sections.push(
    [
      "# kovin Agent Operating System (pstack Playbooks & Principles)",
      "Follow all Principles strictly across every task. Select and execute the Playbook(s) that match the user's request. Delegate read-only exploration or independent code reviews to subagents via `spawn_subagent` when helpful.",
    ].join("\n"),
  );

  if (bundle.principles.length > 0) {
    sections.push("## Principles (Always Apply)");
    for (const p of bundle.principles) {
      sections.push(`### ${p.name} [${p.source}]\n${p.description ? `_${p.description}_\n\n` : ""}${p.body}`);
    }
  }

  if (bundle.playbooks.length > 0) {
    sections.push("## Playbooks (Task Procedures)");
    for (const pb of bundle.playbooks) {
      sections.push(`### ${pb.name} [${pb.source}]\n${pb.description ? `_${pb.description}_\n\n` : ""}${pb.body}`);
    }
  }

  if (bundle.repoRules.length > 0) {
    sections.push("## Repository-Specific Rules (.kovin/)");
    for (const r of bundle.repoRules) {
      sections.push(`### ${r.name}\n${r.body}`);
    }
  }

  if (bundle.agentsMd) {
    sections.push(`## Target Repository AGENTS.md\n\n${bundle.agentsMd}`);
  }

  return sections.join("\n\n---\n\n");
}
