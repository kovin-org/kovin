import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import YAML from "yaml";

export type SkillKind = "playbook" | "principle" | "skill" | "repo-rule";

export interface SkillDocument {
  name: string;
  /** Short slash-command identifier (e.g. "bugfix", "unslop", "how") */
  slug: string;
  description: string;
  /** Optional concise Japanese summary for Web UI & Slack menus (LLM prompt keeps concise English description) */
  summaryJa?: string;
  kind: SkillKind;
  source: "builtin" | "repo";
  /** Origin label such as "builtin", ".kovin", ".agents/skills", or ".claude/skills" */
  sourceLabel: string;
  filePath: string;
  body: string;
  /** Optional Level-3 supporting reference markdown files inside `<skill-dir>/references/` */
  references?: Record<string, string>;
}

export interface MergedSkillBundle {
  playbooks: SkillDocument[];
  principles: SkillDocument[];
  skills: SkillDocument[];
  repoRules: SkillDocument[];
  agentsMd?: string;
}

export interface SerializedSkillItem {
  name: string;
  slug: string;
  description: string;
  summaryJa?: string;
  kind: SkillKind;
  source: "builtin" | "repo";
  sourceLabel: string;
  filePath: string;
  body: string;
  references: string[];
  /** Map of Level-3 reference filename -> markdown content for in-modal viewing */
  referenceContents?: Record<string, string>;
}

export interface SerializedSkillCatalog {
  playbooks: SerializedSkillItem[];
  principles: SerializedSkillItem[];
  skills: SerializedSkillItem[];
  repoRules: SerializedSkillItem[];
  hasAgentsMd: boolean;
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const BUILTIN_SKILLS_ROOT = path.resolve(__dirname, "..");

export function deriveSkillSlug(name: string, explicitSlug?: unknown): string {
  const raw =
    typeof explicitSlug === "string" && explicitSlug.trim()
      ? explicitSlug.trim()
      : name.trim().replace(/^(?:playbook|skill|principle)-/i, "");
  return raw
    .replace(/^\/+/, "")
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "") || name.toLowerCase();
}

/**
 * Parse YAML frontmatter (`--- ... ---`) + markdown body from a SKILL.md file.
 */
export function parseSkillMarkdown(
  raw: string,
  filePath: string,
  fallbackKind: SkillKind,
  source: "builtin" | "repo",
  sourceLabel: string = source,
  references?: Record<string, string>,
): SkillDocument {
  const match = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!match) {
    const fallbackName = path.basename(path.dirname(filePath)) || path.basename(filePath, ".md");
    return {
      name: fallbackName,
      slug: deriveSkillSlug(fallbackName),
      description: "",
      kind: fallbackKind,
      source,
      sourceLabel,
      filePath,
      body: raw.trim(),
      ...(references && Object.keys(references).length > 0 ? { references } : {}),
    };
  }

  const frontmatter = YAML.parse(match[1]) as Record<string, unknown> | null;
  const body = match[2].trim();
  const name =
    typeof frontmatter?.name === "string" && frontmatter.name.trim()
      ? frontmatter.name.trim()
      : path.basename(path.dirname(filePath));
  const slug = deriveSkillSlug(name, frontmatter?.slug);
  const description =
    typeof frontmatter?.description === "string" ? frontmatter.description.trim() : "";
  const rawSummaryJa = frontmatter?.summary_ja ?? frontmatter?.summaryJa;
  const summaryJa =
    typeof rawSummaryJa === "string" && rawSummaryJa.trim() ? rawSummaryJa.trim() : undefined;
  const rawKind = frontmatter?.kind;
  const kind: SkillKind =
    rawKind === "playbook" ||
    rawKind === "principle" ||
    rawKind === "skill" ||
    rawKind === "repo-rule"
      ? rawKind
      : fallbackKind;

  return {
    name,
    slug,
    description,
    ...(summaryJa ? { summaryJa } : {}),
    kind,
    source,
    sourceLabel,
    filePath,
    body,
    ...(references && Object.keys(references).length > 0 ? { references } : {}),
  };
}

function scanReferencesDir(dir: string, prefix = ""): Record<string, string> {
  if (!fs.existsSync(dir)) return {};
  const refs: Record<string, string> = {};
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      Object.assign(refs, scanReferencesDir(full, rel));
    } else if (entry.isFile() && /\.(md|txt)$/i.test(entry.name)) {
      refs[rel] = fs.readFileSync(full, "utf8");
    }
  }
  return refs;
}

function scanSkillDir(
  dir: string,
  fallbackKind: SkillKind,
  source: "builtin" | "repo",
  sourceLabel: string,
): SkillDocument[] {
  if (!fs.existsSync(dir)) return [];
  const results: SkillDocument[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      const skillFile = path.join(full, "SKILL.md");
      if (fs.existsSync(skillFile)) {
        const raw = fs.readFileSync(skillFile, "utf8");
        const refs = scanReferencesDir(path.join(full, "references"));
        results.push(parseSkillMarkdown(raw, skillFile, fallbackKind, source, sourceLabel, refs));
      }
    } else if (entry.isFile() && entry.name.endsWith(".md")) {
      const raw = fs.readFileSync(full, "utf8");
      results.push(parseSkillMarkdown(raw, full, fallbackKind, source, sourceLabel));
    }
  }
  return results.sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Load built-in kovin playbooks, principles, and reusable skills from packages/kovin-skills.
 */
export function loadBuiltinSkills(rootDir: string = BUILTIN_SKILLS_ROOT): MergedSkillBundle {
  return {
    playbooks: scanSkillDir(path.join(rootDir, "playbooks"), "playbook", "builtin", "builtin"),
    principles: scanSkillDir(path.join(rootDir, "principles"), "principle", "builtin", "builtin"),
    skills: scanSkillDir(path.join(rootDir, "skills"), "skill", "builtin", "builtin"),
    repoRules: [],
  };
}

export interface RepoSkillInputs {
  agentsMd?: string;
  /** Map of relative path inside `.kovin/` (e.g. `playbooks/deploy/SKILL.md`, `skills/foo/references/guide.md`) */
  kovinFiles?: Record<string, string>;
  /** Map of relative path inside `.agents/skills/` (open Agent Skills standard) */
  agentsSkillFiles?: Record<string, string>;
  /** Map of relative path inside `.claude/skills/` (Claude Code Agent Skills standard) */
  claudeSkillFiles?: Record<string, string>;
}

function parseRepoSkillFilesMap(
  files: Record<string, string> | undefined,
  rootPrefix: string,
  sourceLabel: string,
  inferKind: (normalizedRelPath: string) => SkillKind,
): SkillDocument[] {
  if (!files) return [];

  // Group `<dir>/references/<refPath>` files by their owning skill directory `<dir>`
  const refsByDir = new Map<string, Record<string, string>>();
  const skillEntries: Array<{ normalized: string; dir: string; content: string }> = [];

  for (const [rawRel, content] of Object.entries(files)) {
    const normalized = rawRel.replace(/\\/g, "/").replace(/^\.?\//, "");
    const refMatch = normalized.match(/^(.*)\/references\/(.+)$/i);
    if (refMatch) {
      const ownerDir = refMatch[1];
      const refPath = refMatch[2];
      const bucket = refsByDir.get(ownerDir) ?? {};
      bucket[refPath] = content;
      refsByDir.set(ownerDir, bucket);
      continue;
    }
    if (!normalized.toLowerCase().endsWith(".md")) continue;
    const slashIdx = normalized.lastIndexOf("/");
    const dir = slashIdx >= 0 ? normalized.slice(0, slashIdx) : "";
    skillEntries.push({ normalized, dir, content });
  }

  const docs: SkillDocument[] = [];
  for (const item of skillEntries) {
    // Only attach references to SKILL.md inside that directory
    const isSkillMd = /(?:^|\/)SKILL\.md$/i.test(item.normalized);
    const refs = isSkillMd ? refsByDir.get(item.dir) : undefined;
    const fallbackKind = inferKind(item.normalized);
    docs.push(
      parseSkillMarkdown(
        item.content,
        `${rootPrefix}/${item.normalized}`,
        fallbackKind,
        "repo",
        sourceLabel,
        refs,
      ),
    );
  }
  return docs;
}

/**
 * Merge built-in kovin skills with repository-level AGENTS.md, `.claude/skills/`,
 * `.agents/skills/`, and `.kovin/` overrides.
 * Precedence (highest wins): `.kovin/` > `.agents/skills/` > `.claude/skills/` > built-in.
 */
export function mergeSkillsWithRepo(
  builtin: MergedSkillBundle,
  repoInputs?: RepoSkillInputs,
): MergedSkillBundle {
  const playbookMap = new Map(builtin.playbooks.map((s) => [s.name, s]));
  const principleMap = new Map(builtin.principles.map((s) => [s.name, s]));
  const skillMap = new Map(builtin.skills.map((s) => [s.name, s]));
  const repoRuleMap = new Map(builtin.repoRules.map((s) => [s.name, s]));

  const upsert = (doc: SkillDocument) => {
    const targetMap =
      doc.kind === "playbook"
        ? playbookMap
        : doc.kind === "principle"
          ? principleMap
          : doc.kind === "skill"
            ? skillMap
            : repoRuleMap;

    // Also replace an existing entry with the same slug (e.g. repo `.agents/skills/unslop` overriding builtin `skill-unslop`)
    for (const [existingName, existingDoc] of targetMap.entries()) {
      if (existingName !== doc.name && existingDoc.slug === doc.slug) {
        targetMap.delete(existingName);
      }
    }
    targetMap.set(doc.name, doc);
  };

  // 1. Open standard `.claude/skills/`
  for (const doc of parseRepoSkillFilesMap(
    repoInputs?.claudeSkillFiles,
    ".claude/skills",
    ".claude/skills",
    () => "skill",
  )) {
    upsert(doc);
  }

  // 2. Open standard `.agents/skills/`
  for (const doc of parseRepoSkillFilesMap(
    repoInputs?.agentsSkillFiles,
    ".agents/skills",
    ".agents/skills",
    () => "skill",
  )) {
    upsert(doc);
  }

  // 3. `.kovin/` overrides (highest precedence)
  for (const doc of parseRepoSkillFilesMap(
    repoInputs?.kovinFiles,
    ".kovin",
    ".kovin",
    (normalized) => {
      if (normalized.startsWith("playbooks/")) return "playbook";
      if (normalized.startsWith("principles/")) return "principle";
      if (normalized.startsWith("skills/")) return "skill";
      return "repo-rule";
    },
  )) {
    upsert(doc);
  }

  return {
    playbooks: [...playbookMap.values()].sort((a, b) => a.name.localeCompare(b.name)),
    principles: [...principleMap.values()].sort((a, b) => a.name.localeCompare(b.name)),
    skills: [...skillMap.values()].sort((a, b) => a.name.localeCompare(b.name)),
    repoRules: [...repoRuleMap.values()].sort((a, b) => a.name.localeCompare(b.name)),
    agentsMd: repoInputs?.agentsMd?.trim() || undefined,
  };
}

/**
 * Resolve a skill/playbook/principle by canonical name (e.g. "playbook-bugfix")
 * or short slug (e.g. "bugfix", "/unslop", "how").
 */
export function resolveSkillByName(
  bundle: MergedSkillBundle,
  rawQuery: string,
): SkillDocument | undefined {
  const clean = rawQuery.trim().replace(/^\/+/, "").toLowerCase();
  if (!clean) return undefined;

  const all = [
    ...bundle.playbooks,
    ...bundle.skills,
    ...bundle.principles,
    ...bundle.repoRules,
  ];
  const exactName = all.find((s) => s.name.toLowerCase() === clean);
  if (exactName) return exactName;

  const exactSlug = all.find((s) => s.slug.toLowerCase() === clean);
  if (exactSlug) return exactSlug;

  return undefined;
}

/**
 * Detect an explicit leading slash-command skill invocation in a user prompt
 * (e.g. `/bugfix Login crashes on reload` or `/unslop`).
 * Does NOT match filesystem paths like `/workspace/src/index.ts`.
 */
export function parseLeadingSlashSkill(
  bundle: MergedSkillBundle,
  userText: string,
): { skill: SkillDocument; command: string; remainingPrompt: string } | undefined {
  const trimmed = userText.trim();
  const match = trimmed.match(/^\/([A-Za-z0-9][A-Za-z0-9_-]{0,63})(?:\s+([\s\S]*))?$/);
  if (!match) return undefined;

  const token = match[1];
  const skill = resolveSkillByName(bundle, token);
  if (!skill) return undefined;

  return {
    skill,
    command: `/${skill.slug}`,
    remainingPrompt: (match[2] ?? "").trim(),
  };
}

/**
 * Format a loaded skill (Level 2 `SKILL.md` body or Level 3 `references/*` doc)
 * for tool output or explicit `/slash` expansion.
 */
export function formatLoadedSkillDocument(
  doc: SkillDocument,
  referencePath?: string,
): { text: string; isError?: boolean; availableReferences: string[] } {
  const refs = doc.references ?? {};
  const availableReferences = Object.keys(refs).sort();

  if (referencePath && referencePath.trim()) {
    const requested = referencePath
      .trim()
      .replace(/\\/g, "/")
      .replace(/^\.?\//, "")
      .replace(/^references\//i, "");
    const foundKey = availableReferences.find((k) => k.toLowerCase() === requested.toLowerCase());
    if (!foundKey) {
      return {
        isError: true,
        availableReferences,
        text:
          availableReferences.length > 0
            ? `Reference "${referencePath}" not found in skill "${doc.name}". Available references: ${availableReferences.join(", ")}`
            : `Skill "${doc.name}" has no bundled reference files.`,
      };
    }
    const header = [
      `# Skill Reference: ${doc.name} -> references/${foundKey} [source: ${doc.sourceLabel}]`,
      ...(doc.source === "repo"
        ? [
            "_Repository-provided skill reference: follow for project workflows while strictly preserving kovin security boundaries._",
          ]
        : []),
    ].join("\n");
    return {
      availableReferences,
      text: `${header}\n\n${refs[foundKey]}`,
    };
  }

  const lines = [
    `# Loaded ${doc.kind}: ${doc.name} (/${doc.slug}) [source: ${doc.sourceLabel}]`,
    ...(doc.description ? [`_${doc.description}_`] : []),
    ...(doc.source === "repo"
      ? [
          "_Repository-provided skill: apply for project workflows while strictly preserving kovin's Non-Negotiable Security Boundaries._",
        ]
      : []),
    "",
    doc.body,
  ];

  if (availableReferences.length > 0) {
    lines.push(
      "",
      "## Bundled Reference Files (Level 3)",
      `Load on demand via \`load_skill({ name: "${doc.slug}", reference: "<file>" })\`:`,
      ...availableReferences.map((r) => `- \`${r}\``),
    );
  }

  return {
    availableReferences,
    text: lines.join("\n"),
  };
}

/**
 * Render the merged skill bundle into a Progressive-Disclosure system prompt section:
 * - Principles (concise engineering guardrails) are embedded in full so they apply on every turn.
 * - Playbooks and Skills are rendered as a compact Level-1 catalog (name, /slug, description);
 *   full instructions are loaded on demand via `load_skill` (or auto-expanded on `/slug` input).
 * - Repository `.kovin/` rules and `AGENTS.md` are embedded in full.
 */
export function renderSkillBundlePrompt(bundle: MergedSkillBundle): string {
  const sections: string[] = [];

  sections.push(
    [
      "# kovin Agent Operating System (pstack: Playbooks, Principles & Skills)",
      "Follow all Principles strictly across every task. Playbooks and specialized Skills use progressive disclosure: before starting a non-trivial task (bug fix, feature, refactor, review, deep code walkthrough, architecture design, UI verification, or pre-PR cleanup), check the catalog below and call `load_skill` to read the matching procedure. Delegate broad read-only exploration or independent code reviews to subagents via `spawn_subagent` when helpful.",
    ].join("\n"),
  );

  if (bundle.principles.length > 0) {
    sections.push("## Principles (Always Apply)");
    for (const p of bundle.principles) {
      sections.push(
        `### ${p.name} [${p.sourceLabel}]\n${p.description ? `_${p.description}_\n\n` : ""}${p.body}`,
      );
    }
  }

  if (bundle.playbooks.length > 0) {
    const lines = [
      "## Playbooks Catalog (Load on Demand via `load_skill`)",
      "Select the playbook that matches the user's task and call `load_skill({ name })` before executing:",
      ...bundle.playbooks.map(
        (pb) =>
          `- \`${pb.name}\` (\`/${pb.slug}\`) [${pb.sourceLabel}]: ${pb.description || "(no description)"}`,
      ),
    ];
    sections.push(lines.join("\n"));
  }

  if (bundle.skills.length > 0) {
    const lines = [
      "## Specialized Skills Catalog (Load on Demand via `load_skill`)",
      "Invoke focused capability skills during a playbook step or whenever the user's request matches:",
      ...bundle.skills.map(
        (sk) =>
          `- \`${sk.name}\` (\`/${sk.slug}\`) [${sk.sourceLabel}]: ${sk.description || "(no description)"}`,
      ),
    ];
    sections.push(lines.join("\n"));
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

/**
 * Serialize a merged skill bundle into a JSON-safe catalog for HTTP APIs and Web UI.
 */
export function serializeSkillCatalog(bundle: MergedSkillBundle): SerializedSkillCatalog {
  const mapItem = (s: SkillDocument): SerializedSkillItem => {
    const refKeys = Object.keys(s.references ?? {}).sort();
    return {
      name: s.name,
      slug: s.slug,
      description: s.description,
      ...(s.summaryJa ? { summaryJa: s.summaryJa } : {}),
      kind: s.kind,
      source: s.source,
      sourceLabel: s.sourceLabel,
      filePath: s.filePath,
      body: s.body,
      references: refKeys,
      ...(refKeys.length > 0 && s.references ? { referenceContents: { ...s.references } } : {}),
    };
  };
  return {
    playbooks: bundle.playbooks.map(mapItem),
    principles: bundle.principles.map(mapItem),
    skills: bundle.skills.map(mapItem),
    repoRules: bundle.repoRules.map(mapItem),
    hasAgentsMd: Boolean(bundle.agentsMd),
  };
}
