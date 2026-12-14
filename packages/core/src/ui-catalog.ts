import {
  autoFixSpec,
  defineCatalog,
  defineSchema,
  formatSpecIssues,
  validateSpec,
  type Spec,
} from "@json-render/core";
import { z } from "zod";

/**
 * Shared `@json-render/core` schema compatible with `@json-render/react`'s `<Renderer />`
 * and Slack Block Kit compilation, with zero React or Node-only dependencies so it can be
 * imported from both backend packages and the browser Web UI.
 */
export const kovinUiSchema = defineSchema(
  (s) => ({
    spec: s.object({
      root: s.string(),
      elements: s.record(
        s.object({
          type: s.ref("catalog.components"),
          props: s.propsOf("catalog.components"),
          children: s.array(s.string()),
          slots: { ...s.record(s.array(s.string())), ...s.optional() },
          on: { ...s.eventsOf("catalog.components"), ...s.optional() },
          visible: { ...s.any(), ...s.optional() },
          repeat: { ...s.any(), ...s.optional() },
          watch: { ...s.any(), ...s.optional() },
        }),
      ),
    }),
    catalog: s.object({
      components: s.map({
        props: s.zod(),
        slots: s.array(s.string()),
        events: s.array(s.string()),
        description: s.string(),
        example: s.any(),
      }),
      actions: s.map({
        params: s.zod(),
        description: s.string(),
      }),
    }),
  }),
  {
    defaultRules: [
      "Every element MUST include a `children` array (use `[]` for leaf elements).",
      "Every key referenced in `children` MUST exist in `elements`.",
      "Use `Card` as the root element and compose only components listed in the catalog.",
      "Keep cards concise and scannable so they render cleanly in both Web UI and Slack Block Kit.",
    ],
  },
);

const toneEnum = z.enum(["default", "info", "success", "warning", "danger"]);
const calloutToneEnum = z.enum(["info", "success", "warning", "danger"]);
const chartDatumSchema = z.object({
  label: z.string().min(1).max(60),
  value: z.number().finite(),
  color: z.string().max(32).optional(),
});

export const kovinUiCatalog = defineCatalog(kovinUiSchema, {
  components: {
    Card: {
      props: z.object({
        title: z.string().max(140).optional(),
        subtitle: z.string().max(240).optional(),
        tone: toneEnum.optional(),
      }),
      slots: ["default"],
      description:
        "Top-level card container rendered natively in Web UI and as a Slack Block Kit card.",
      example: { title: "認証方式の比較", subtitle: "OAuth と API Key のトレードオフ" },
    },
    Section: {
      props: z.object({
        title: z.string().max(120).optional(),
      }),
      slots: ["default"],
      description: "Logical grouping section inside a Card with an optional heading.",
      example: { title: "主な比較ポイント" },
    },
    Text: {
      props: z.object({
        content: z.string().min(1).max(3000),
        style: z.enum(["plain", "muted", "bold", "code"]).optional(),
      }),
      slots: [],
      description: "Text or Markdown paragraph block.",
      example: { content: "以下から採用する方針を選択してください。", style: "plain" },
    },
    Callout: {
      props: z.object({
        title: z.string().max(120).optional(),
        message: z.string().min(1).max(1500),
        tone: calloutToneEnum.optional(),
      }),
      slots: [],
      description: "Highlighted notice, recommendation, warning, or status summary box.",
      example: { title: "推奨方針", message: "案 A が既存設定への影響が最小です。", tone: "info" },
    },
    Fields: {
      props: z.object({
        columns: z.union([z.literal(1), z.literal(2), z.literal(3)]).optional(),
      }),
      slots: ["default"],
      description: "Responsive key-value / KPI grid holding Field children.",
      example: { columns: 2 },
    },
    Field: {
      props: z.object({
        label: z.string().min(1).max(80),
        value: z.string().min(1).max(200),
        badge: z.string().max(40).optional(),
        tone: toneEnum.optional(),
      }),
      slots: [],
      description: "Single labeled metric or key-value entry inside Fields.",
      example: { label: "テスト通過率", value: "54 / 54", badge: "100%", tone: "success" },
    },
    Table: {
      props: z.object({
        caption: z.string().max(120).optional(),
        columns: z.array(z.string().min(1).max(80)).min(1).max(10),
        rows: z.array(z.array(z.string().max(300)).min(1).max(10)).min(1).max(40),
      }),
      slots: [],
      description: "Structured comparison or summary table (renders as native table in Web UI and Slack).",
      example: {
        columns: ["案", "工数", "リスク"],
        rows: [
          ["案 A: 既存拡張", "小", "低"],
          ["案 B: 全面刷新", "大", "中"],
        ],
      },
    },
    Chart: {
      props: z.object({
        title: z.string().max(120).optional(),
        type: z.enum(["bar", "line", "pie"]),
        unit: z.string().max(24).optional(),
        data: z.array(chartDatumSchema).min(1).max(16),
      }),
      slots: [],
      description:
        "Data visualization chart (bar, line, or pie). Renders as SVG chart in Web UI and visual bar summary in Slack.",
      example: {
        title: "パッケージ別ビルド時間",
        type: "bar",
        unit: "ms",
        data: [
          { label: "core", value: 420 },
          { label: "server", value: 860 },
          { label: "web", value: 2100 },
        ],
      },
    },
    Divider: {
      props: z.object({}),
      slots: [],
      description: "Horizontal visual separator between sections.",
      example: {},
    },
    Actions: {
      props: z.object({
        prompt: z.string().max(200).optional(),
      }),
      slots: ["default"],
      description: "Row of interactive Button and/or LinkButton controls.",
      example: { prompt: "進める方針を選んでください" },
    },
    Button: {
      props: z.object({
        id: z.string().min(1).max(64),
        label: z.string().min(1).max(75),
        value: z.string().max(500).optional(),
        description: z.string().max(160).optional(),
        style: z.enum(["primary", "default", "danger"]).optional(),
        recommended: z.boolean().optional(),
      }),
      slots: [],
      events: ["press"],
      description:
        "Interactive choice or confirmation button. Clicking sends `value` (or `label`) back into the session in both Web UI and Slack.",
      example: {
        id: "opt_a",
        label: "案 A で進める",
        value: "案 A（既存拡張）で実装を進めてください。",
        style: "primary",
        recommended: true,
      },
    },
    LinkButton: {
      props: z.object({
        label: z.string().min(1).max(75),
        url: z.string().min(1).max(1000),
        style: z.enum(["primary", "default"]).optional(),
      }),
      slots: [],
      description: "Safe external link button (http://, https://, or relative / path only).",
      example: { label: "PR を確認", url: "https://github.com/kovin-org/kovin" },
    },
  },
  actions: {
    respond: {
      params: z.object({
        message: z.string().min(1).max(1000),
        choiceId: z.string().max(64).optional(),
        choiceLabel: z.string().max(120).optional(),
      }),
      description: "Send the user's selected choice or confirmation back to the kovin session.",
    },
  },
});

export type KovinUiCatalog = typeof kovinUiCatalog;
export type KovinUiSpec = Spec;

export interface KovinUiEventPayload {
  uiId: string;
  title: string;
  summary?: string;
  awaitResponse: boolean;
  hasInteractiveButtons: boolean;
  spec: KovinUiSpec;
}

export interface KovinUiActionEventPayload {
  uiId: string;
  buttonId: string;
  label: string;
  value?: string;
  actorId: string;
  actorName: string;
  source: "web" | "slack";
}

export const MAX_UI_SPEC_BYTES = 64 * 1024;
export const MAX_UI_ELEMENTS = 60;
export const MAX_UI_DEPTH = 12;

export function isSafeUiUrl(rawUrl: string): boolean {
  const trimmed = rawUrl.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith("/") && !trimmed.startsWith("//")) return true;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

export type KovinUiValidationResult =
  | {
      ok: true;
      spec: KovinUiSpec;
      hasInteractiveButtons: boolean;
    }
  | {
      ok: false;
      error: string;
    };

function normalizeRawSpec(raw: Record<string, unknown>): Record<string, unknown> {
  const rawElements = raw.elements;
  if (!rawElements || typeof rawElements !== "object" || Array.isArray(rawElements)) {
    return raw;
  }
  const normalizedElements: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(rawElements as Record<string, unknown>)) {
    if (val && typeof val === "object" && !Array.isArray(val)) {
      const el = val as Record<string, unknown>;
      normalizedElements[key] = {
        ...el,
        props: el.props && typeof el.props === "object" && !Array.isArray(el.props) ? el.props : {},
        children: Array.isArray(el.children) ? el.children : [],
      };
    } else {
      normalizedElements[key] = val;
    }
  }
  return {
    ...raw,
    elements: normalizedElements,
  };
}

function checkTreeDepthAndCycles(
  spec: Spec,
  maxDepth: number,
): string | null {
  const visiting = new Set<string>();

  const walk = (key: string, depth: number): string | null => {
    if (depth > maxDepth) {
      return `UI tree exceeds maximum nesting depth (${maxDepth}) at element "${key}".`;
    }
    if (visiting.has(key)) {
      return `Circular element reference detected involving "${key}".`;
    }
    const el = spec.elements[key];
    if (!el) return null;
    visiting.add(key);
    for (const childKey of el.children ?? []) {
      const err = walk(childKey, depth + 1);
      if (err) return err;
    }
    visiting.delete(key);
    return null;
  };

  return walk(spec.root, 1);
}

/**
 * Parse, auto-normalize (lossless), and strictly validate an AI-generated `@json-render/core` spec
 * against `kovinUiCatalog`. Returns structured error messages suitable for LLM self-repair.
 */
export function normalizeAndValidateKovinUiSpec(input: unknown): KovinUiValidationResult {
  let parsed: unknown = input;
  if (typeof input === "string") {
    try {
      parsed = JSON.parse(input);
    } catch (err) {
      return {
        ok: false,
        error: `spec must be valid JSON: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, error: "spec must be a JSON object with `root` and `elements`." };
  }

  const serializedBytes = new TextEncoder().encode(JSON.stringify(parsed)).length;
  if (serializedBytes > MAX_UI_SPEC_BYTES) {
    return {
      ok: false,
      error: `spec exceeds maximum size (${serializedBytes} > ${MAX_UI_SPEC_BYTES} bytes).`,
    };
  }

  const normalized = normalizeRawSpec(parsed as Record<string, unknown>);
  const fixed = autoFixSpec(normalized as unknown as Spec, { lossy: false }).spec;

  const elementCount =
    fixed.elements && typeof fixed.elements === "object" ? Object.keys(fixed.elements).length : 0;
  if (elementCount === 0) {
    return { ok: false, error: "spec.elements must contain at least one element." };
  }
  if (elementCount > MAX_UI_ELEMENTS) {
    return {
      ok: false,
      error: `spec.elements has ${elementCount} elements (max ${MAX_UI_ELEMENTS}).`,
    };
  }

  const catalogRes = kovinUiCatalog.validate(fixed);
  if (!catalogRes.success || !catalogRes.data) {
    const issueLines = catalogRes.error?.issues?.map(
      (i) => `- ${i.path.length > 0 ? i.path.join(".") : "(root)"}: ${i.message}`,
    ) ?? ["Schema validation failed."];
    return {
      ok: false,
      error: `UI spec failed catalog validation:\n${issueLines.join("\n")}`,
    };
  }

  const validSpec = catalogRes.data as unknown as Spec;
  const structRes = validateSpec(validSpec);
  if (!structRes.valid) {
    return {
      ok: false,
      error: `UI spec has structural issues:\n${formatSpecIssues(structRes.issues)}`,
    };
  }

  const depthErr = checkTreeDepthAndCycles(validSpec, MAX_UI_DEPTH);
  if (depthErr) {
    return { ok: false, error: depthErr };
  }

  let hasInteractiveButtons = false;
  const seenButtonIds = new Set<string>();
  for (const [key, el] of Object.entries(validSpec.elements)) {
    if (el.type === "LinkButton") {
      const url = typeof el.props.url === "string" ? el.props.url : "";
      if (!isSafeUiUrl(url)) {
        return {
          ok: false,
          error: `Element "${key}" (LinkButton) has an unsafe URL "${url}". Only http://, https://, or relative / paths are permitted.`,
        };
      }
    }
    if (el.type === "Table") {
      const cols = Array.isArray(el.props.columns) ? el.props.columns.length : 0;
      const rows = Array.isArray(el.props.rows) ? (el.props.rows as unknown[][]) : [];
      for (let r = 0; r < rows.length; r++) {
        if (!Array.isArray(rows[r]) || rows[r].length !== cols) {
          return {
            ok: false,
            error: `Element "${key}" (Table) row ${r} has ${Array.isArray(rows[r]) ? rows[r].length : 0} cells, expected ${cols} matching columns.`,
          };
        }
      }
    }
    if (el.type === "Button") {
      hasInteractiveButtons = true;
      const btnId = typeof el.props.id === "string" ? el.props.id : "";
      if (seenButtonIds.has(btnId)) {
        return {
          ok: false,
          error: `Duplicate Button id "${btnId}" on element "${key}". Every Button id in a spec must be unique.`,
        };
      }
      seenButtonIds.add(btnId);
    }
  }

  return {
    ok: true,
    spec: validSpec,
    hasInteractiveButtons,
  };
}

/**
 * Full `@json-render/core` prompt generated directly from `kovinUiCatalog`.
 */
export function buildFullUiCatalogPrompt(): string {
  return kovinUiCatalog.prompt({
    customRules: [
      "Use `render_ui` selectively when structured tables, KPI metrics, charts, or interactive decision buttons genuinely help more than plain prose.",
      "Keep every Card concise (at most 1 Table and 1-2 Charts per card) so it renders cleanly in both Web UI and Slack Block Kit.",
      "When asking the user to choose an option or confirm an action, include `Actions` with clear `Button` elements (set `recommended: true` and `style: 'primary'` on the recommended option) and set `awaitResponse: 'true'`.",
    ],
  });
}

/**
 * Compact system prompt instructions injected into kovin sessions so the agent knows
 * when and how to use `render_ui` (json-render) and Mermaid diagrams without wasting context tokens.
 */
export function buildKovinUiPromptSection(): string {
  return [
    "- Rich Visuals & Interactive UI (`render_ui` + Mermaid):",
    "  - For architecture diagrams, flows, or sequences in prose, output standard fenced ```` ```mermaid ```` code blocks (rendered automatically as SVG diagrams in Web UI).",
    "  - For structured summaries, comparison tables, KPI metrics, bar/line/pie charts, OR interactive decision/confirmation buttons (works natively in BOTH Web UI and Slack Block Kit!), call `render_ui` with `spec: { root, elements }` where every element has `{ type, props, children: [...] }` and `root` is a `Card`.",
    "  - Exact component props cheatsheet (use these exact property names so validation succeeds on the first call):",
    "    - `Card` (container): `{ title?, subtitle?, tone?: 'default'|'info'|'success'|'warning'|'danger' }`",
    "    - `Section` (container): `{ title? }`",
    "    - `Text` (leaf): `{ content: string, style?: 'plain'|'muted'|'bold'|'code' }`",
    "    - `Callout` (leaf): `{ title?, message: string, tone?: 'info'|'success'|'warning'|'danger' }`",
    "    - `Fields` (container): `{ columns?: 1|2|3 }` containing `Field` (leaf): `{ label: string, value: string, badge?, tone? }`",
    "    - `Table` (leaf): `{ caption?, columns: string[], rows: string[][] }` (every row length MUST match `columns.length`)",
    "    - `Chart` (leaf): `{ title?, type: 'bar'|'line'|'pie', unit?, data: Array<{ label: string, value: number, color?: string }> }`",
    "    - `Divider` (leaf): `{}`",
    "    - `Actions` (container): `{ prompt? }` containing `Button` (leaf): `{ id: string, label: string, value?: string, description?: string, style?: 'primary'|'default'|'danger', recommended?: boolean }` and/or `LinkButton` (leaf): `{ label: string, url: 'https://...' }`",
    "  - Do NOT spam `render_ui` on trivial text replies—use it only when visual structure, charts, tables, or clickable choices clearly improve clarity or speed.",
    "  - When asking the user to choose an option or approve a plan, set `awaitResponse: 'true'`, put clear natural-language reply text in each `Button`'s `value` (e.g. 'PostgreSQL を採用して進めてください'), and end your turn to wait for their click or reply.",
  ].join("\n");
}
