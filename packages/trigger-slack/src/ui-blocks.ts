import { isSafeUiUrl, type KovinUiSpec } from "@kovin/core";
import { clipByDisplayWidth, measureDisplayWidth } from "./chart-image.js";

export type SlackBlock = Record<string, unknown>;

export const SLACK_UI_ACTION_PREFIX = "kovin_ui_btn:";
const MAX_SLACK_BLOCKS = 48;

export interface SlackUiResolvedAction {
  buttonId?: string;
  label: string;
  actorName?: string;
  source?: "web" | "slack";
}

export interface CompileSlackUiOptions {
  uiId: string;
  title: string;
  summary?: string;
  sessionUrl?: string;
  webUiBaseUrl?: string;
  resolvedAction?: SlackUiResolvedAction;
  /** Emit Slack's native `table` block for the first eligible Table element (default true). */
  useNativeTableBlock?: boolean;
  /**
   * How `Chart` elements should be represented inside the Block Kit message:
   * - `"image"`: chart PNGs are uploaded locally via `filesUploadV2`, so emit a compact caption instead of ASCII bars.
   * - `"text"` (default): render an aligned Unicode bar fallback inside the message.
   */
  chartMode?: "image" | "text";
  /** Optional text transformer for Markdown -> Slack mrkdwn. */
  formatMrkdwn?: (text: string) => string;
}

export interface CompiledSlackUiMessage {
  text: string;
  blocks: SlackBlock[];
  usedNativeTable: boolean;
  hasChart: boolean;
}

export function buildSlackUiButtonActionId(uiId: string, buttonId: string): string {
  const safeUi = uiId.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 32);
  const safeBtn = buttonId.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 64);
  return `${SLACK_UI_ACTION_PREFIX}${safeUi}:${safeBtn}`.slice(0, 255);
}

export function parseSlackUiButtonActionId(
  actionId: string,
): { uiId: string; buttonId: string } | null {
  if (!actionId.startsWith(SLACK_UI_ACTION_PREFIX)) return null;
  const rest = actionId.slice(SLACK_UI_ACTION_PREFIX.length);
  const sep = rest.indexOf(":");
  if (sep <= 0 || sep >= rest.length - 1) return null;
  return {
    uiId: rest.slice(0, sep),
    buttonId: rest.slice(sep + 1),
  };
}

function clipText(text: string, maxLen: number): string {
  const clean = text.replace(/\r\n/g, "\n").trim();
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, Math.max(1, maxLen - 1))}…`;
}

function resolveAbsoluteHttpUrl(rawUrl: string, webUiBaseUrl?: string): string | null {
  if (!isSafeUiUrl(rawUrl)) return null;
  const trimmed = rawUrl.trim();
  if (trimmed.startsWith("/")) {
    if (!webUiBaseUrl) return null;
    try {
      const resolved = new URL(trimmed, webUiBaseUrl).toString();
      return resolved.startsWith("http://") || resolved.startsWith("https://") ? resolved : null;
    } catch {
      return null;
    }
  }
  return trimmed;
}

function toneEmoji(tone?: string): string {
  switch (tone) {
    case "success":
      return "✅";
    case "warning":
      return "⚠️";
    case "danger":
      return "🚨";
    case "info":
      return "ℹ️";
    default:
      return "";
  }
}

function formatCodeTable(columns: string[], rows: string[][]): string {
  const widths = columns.map((col, idx) =>
    Math.min(
      28,
      Math.max(
        col.length,
        ...rows.map((r) => String(r[idx] ?? "").length),
      ),
    ),
  );
  const padCell = (val: string, w: number) => {
    const trimmed = val.length > w ? `${val.slice(0, Math.max(1, w - 1))}…` : val;
    return trimmed.padEnd(w, " ");
  };
  const headerLine = columns.map((c, i) => padCell(c, widths[i])).join(" | ");
  const sepLine = widths.map((w) => "-".repeat(Math.max(3, w))).join("-+-");
  const bodyLines = rows
    .slice(0, 25)
    .map((r) => columns.map((_, i) => padCell(String(r[i] ?? ""), widths[i])).join(" | "));
  const suffix = rows.length > 25 ? `\n... (+${rows.length - 25} rows)` : "";
  return `\`\`\`\n${headerLine}\n${sepLine}\n${bodyLines.join("\n")}${suffix}\n\`\`\``;
}

function padDisplayRight(text: string, targetUnits: number): string {
  const clipped = clipByDisplayWidth(text, targetUnits);
  const used = measureDisplayWidth(clipped);
  const padSpaces = Math.max(0, Math.round(targetUnits - used));
  return `${clipped}${" ".repeat(padSpaces)}`;
}

function isNumericCell(value: string): boolean {
  return /^[+-]?[$¥€£]?\d[\d,]*(?:\.\d+)?(?:\s*(?:%|ms|s|pt|点|件|円|KB|MB|GB))?$/i.test(
    value.trim(),
  );
}

function formatBlockquote(text: string): string {
  return text
    .split("\n")
    .map((line) => (line.trim() ? `> ${line}` : ">"))
    .join("\n");
}

function formatVisualChartMrkdwn(props: {
  title?: string;
  type?: string;
  unit?: string;
  data: Array<{ label: string; value: number }>;
}): string {
  const maxVal = Math.max(
    ...props.data.map((d) => Math.abs(Number(d.value) || 0)),
    0.0001,
  );
  const totalVal = props.data.reduce((acc, d) => acc + Math.max(0, Number(d.value) || 0), 0);
  const labelUnits = Math.min(
    30,
    Math.max(...props.data.map((d) => Math.ceil(measureDisplayWidth(d.label))), 6),
  );
  const barWidth = 12;
  const lines = props.data.map((d) => {
    const val = Number(d.value) || 0;
    const filled = Math.max(0, Math.min(barWidth, Math.round((Math.abs(val) / maxVal) * barWidth)));
    const bar = `${"█".repeat(filled)}${"░".repeat(barWidth - filled)}`;
    const lbl = padDisplayRight(d.label, labelUnits);
    const unitStr = props.unit ? ` ${props.unit}` : "";
    const pctStr =
      props.type === "pie" && totalVal > 0 ? ` (${Math.round((Math.max(0, val) / totalVal) * 100)}%)` : "";
    return `${lbl}  ${bar}  ${val}${unitStr}${pctStr}`;
  });
  const header = props.title ? `📊 *${props.title}*\n` : "";
  return `${header}\`\`\`\n${lines.join("\n")}\n\`\`\``;
}

/**
 * Find the full button props inside a persisted `KovinUiSpec` by `buttonId`.
 */
export function findButtonPropsInUiSpec(
  spec: KovinUiSpec,
  buttonId: string,
): { id: string; label: string; value?: string } | null {
  for (const el of Object.values(spec.elements ?? {})) {
    if (el?.type === "Button" && el.props && typeof el.props.id === "string" && el.props.id === buttonId) {
      return {
        id: el.props.id,
        label: typeof el.props.label === "string" ? el.props.label : el.props.id,
        value: typeof el.props.value === "string" ? el.props.value : undefined,
      };
    }
  }
  return null;
}

/**
 * Compile a validated `@json-render/core` `KovinUiSpec` into native Slack Block Kit blocks,
 * honoring Slack's block count, text length, field count, table limit, and button limits.
 */
export function compileUiSpecToSlackBlocks(
  spec: KovinUiSpec,
  options: CompileSlackUiOptions,
): CompiledSlackUiMessage {
  const fmt = options.formatMrkdwn ?? ((s: string) => s);
  const blocks: SlackBlock[] = [];
  let usedNativeTable = false;
  let hasChart = false;
  let hasInteractiveButtons = false;
  const visited = new Set<string>();

  const pushBlock = (block: SlackBlock) => {
    if (blocks.length < MAX_SLACK_BLOCKS) {
      blocks.push(block);
    }
  };

  const pushDivider = () => {
    const last = blocks[blocks.length - 1];
    if (last && last.type === "divider") return;
    pushBlock({ type: "divider" });
  };

  const renderNode = (key: string) => {
    if (visited.has(key) || blocks.length >= MAX_SLACK_BLOCKS) return;
    const el = spec.elements[key];
    if (!el) return;
    visited.add(key);

    const props = (el.props ?? {}) as Record<string, unknown>;
    const children = Array.isArray(el.children) ? el.children : [];

    switch (el.type) {
      case "Card": {
        const isRoot = key === spec.root;
        const explicitTitle = typeof props.title === "string" ? props.title.trim() : "";
        const title = explicitTitle || (isRoot ? options.title.trim() : "");
        const subtitle = typeof props.subtitle === "string" ? props.subtitle.trim() : "";
        const prefix = toneEmoji(typeof props.tone === "string" ? props.tone : undefined);
        if (isRoot) {
          pushBlock({ type: "divider" });
        }
        if (title) {
          pushBlock({
            type: "header",
            text: {
              type: "plain_text",
              text: clipText(prefix ? `${prefix} ${title}` : title, 150),
              emoji: true,
            },
          });
        }
        if (subtitle) {
          pushBlock({
            type: "context",
            elements: [{ type: "mrkdwn", text: clipText(fmt(subtitle), 2900) }],
          });
        }
        for (const childKey of children) {
          renderNode(childKey);
        }
        break;
      }

      case "Section": {
        const title = typeof props.title === "string" ? props.title.trim() : "";
        if (title) {
          pushBlock({
            type: "section",
            text: { type: "mrkdwn", text: `*${clipText(title, 2900)}*` },
          });
        }
        for (const childKey of children) {
          renderNode(childKey);
        }
        break;
      }

      case "Text": {
        const content = typeof props.content === "string" ? props.content.trim() : "";
        const style = typeof props.style === "string" ? props.style : "plain";
        if (!content) break;
        if (style === "muted") {
          pushBlock({
            type: "context",
            elements: [{ type: "mrkdwn", text: clipText(fmt(content), 2900) }],
          });
        } else {
          const text =
            style === "code"
              ? `\`\`\`\n${clipText(content, 2900)}\n\`\`\``
              : style === "bold"
                ? `*${clipText(content, 2900)}*`
                : clipText(fmt(content), 2950);
          pushBlock({
            type: "section",
            text: { type: "mrkdwn", text },
          });
        }
        break;
      }

      case "Callout": {
        const title = typeof props.title === "string" ? props.title.trim() : "";
        const message = typeof props.message === "string" ? props.message.trim() : "";
        const emoji = toneEmoji(typeof props.tone === "string" ? props.tone : "info") || "ℹ️";
        const body = title ? `${emoji} *${title}*\n${fmt(message)}` : `${emoji} ${fmt(message)}`;
        pushBlock({
          type: "section",
          text: { type: "mrkdwn", text: clipText(formatBlockquote(body), 2950) },
        });
        break;
      }

      case "Fields": {
        const fieldItems: Array<{ type: "mrkdwn"; text: string }> = [];
        for (const childKey of children) {
          const child = spec.elements[childKey];
          if (!child || child.type !== "Field") continue;
          visited.add(childKey);
          const fp = (child.props ?? {}) as Record<string, unknown>;
          const label = typeof fp.label === "string" ? fp.label : "";
          const value = typeof fp.value === "string" ? fp.value : "";
          const badge = typeof fp.badge === "string" && fp.badge.trim() ? ` \`${fp.badge.trim()}\`` : "";
          const emoji = toneEmoji(typeof fp.tone === "string" ? fp.tone : undefined);
          const prefix = emoji ? `${emoji} ` : "";
          if (label || value) {
            fieldItems.push({
              type: "mrkdwn",
              text: clipText(`*${label}*\n${prefix}${value}${badge}`, 1950),
            });
          }
        }
        // Slack allows max 10 fields per section block
        for (let i = 0; i < fieldItems.length; i += 10) {
          pushBlock({
            type: "section",
            fields: fieldItems.slice(i, i + 10),
          });
        }
        break;
      }

      case "Field": {
        const label = typeof props.label === "string" ? props.label : "";
        const value = typeof props.value === "string" ? props.value : "";
        const badge = typeof props.badge === "string" && props.badge.trim() ? ` \`${props.badge.trim()}\`` : "";
        pushBlock({
          type: "section",
          text: { type: "mrkdwn", text: clipText(`*${label}*: ${value}${badge}`, 2950) },
        });
        break;
      }

      case "Table": {
        const caption = typeof props.caption === "string" ? props.caption.trim() : "";
        const columns = Array.isArray(props.columns) ? props.columns.map(String) : [];
        const rows = Array.isArray(props.rows)
          ? (props.rows as unknown[][]).map((r) => r.map(String))
          : [];
        if (columns.length === 0) break;
        if (caption) {
          pushBlock({
            type: "context",
            elements: [{ type: "mrkdwn", text: `*${clipText(caption, 140)}*` }],
          });
        }
        const canUseNative =
          options.useNativeTableBlock !== false &&
          !usedNativeTable &&
          columns.length <= 20 &&
          rows.length + 1 <= 100;
        if (canUseNative) {
          usedNativeTable = true;
          const columnSettings = columns.map((_, colIdx) => {
            const nonEmpty = rows.map((r) => String(r[colIdx] ?? "").trim()).filter(Boolean);
            const numericCol = nonEmpty.length > 0 && nonEmpty.every((v) => isNumericCell(v));
            return {
              align: numericCol ? "right" : "left",
              is_wrapped: true,
            };
          });
          const rawRows = [
            columns.map((c) => ({ type: "raw_text", text: clipText(c, 200) })),
            ...rows.map((r) =>
              columns.map((_, i) => ({ type: "raw_text", text: clipText(String(r[i] ?? ""), 200) })),
            ),
          ];
          pushBlock({
            type: "table",
            column_settings: columnSettings,
            rows: rawRows,
          });
        } else {
          pushBlock({
            type: "section",
            text: { type: "mrkdwn", text: clipText(formatCodeTable(columns, rows), 2950) },
          });
        }
        break;
      }

      case "Chart": {
        hasChart = true;
        const data = Array.isArray(props.data)
          ? (props.data as Array<{ label: string; value: number }>)
          : [];
        if (data.length === 0) break;
        const chartTitle = typeof props.title === "string" ? props.title.trim() : "";
        if (options.chartMode === "image") {
          const note = chartTitle
            ? `📊 グラフ「${clipText(chartTitle, 80)}」は下の画像に表示しています`
            : "📊 グラフは下の画像に表示しています";
          pushBlock({
            type: "context",
            elements: [{ type: "mrkdwn", text: note }],
          });
        } else {
          const text = formatVisualChartMrkdwn({
            title: chartTitle || undefined,
            type: typeof props.type === "string" ? props.type : "bar",
            unit: typeof props.unit === "string" ? props.unit : undefined,
            data,
          });
          pushBlock({
            type: "section",
            text: { type: "mrkdwn", text: clipText(text, 2950) },
          });
        }
        break;
      }

      case "Divider": {
        pushDivider();
        break;
      }

      case "Actions": {
        const prompt = typeof props.prompt === "string" ? props.prompt.trim() : "";
        const interactiveBtns: SlackBlock[] = [];
        const linkBtns: SlackBlock[] = [];

        for (const childKey of children) {
          const child = spec.elements[childKey];
          if (!child) continue;
          visited.add(childKey);
          const cp = (child.props ?? {}) as Record<string, unknown>;

          if (child.type === "Button") {
            hasInteractiveButtons = true;
            const btnId = typeof cp.id === "string" ? cp.id : childKey;
            const rawLabel = typeof cp.label === "string" ? cp.label : btnId;
            const recommended = cp.recommended === true;
            const style = typeof cp.style === "string" ? cp.style : undefined;
            const btnValue = typeof cp.value === "string" ? cp.value : undefined;

            const encodedValue = JSON.stringify({
              uiId: options.uiId,
              buttonId: btnId,
              label: rawLabel.slice(0, 120),
              ...(btnValue ? { value: btnValue.slice(0, 400) } : {}),
            }).slice(0, 1950);

            const btnBlock: SlackBlock = {
              type: "button",
              action_id: buildSlackUiButtonActionId(options.uiId, btnId),
              text: {
                type: "plain_text",
                text: clipText(recommended ? `★ ${rawLabel}` : rawLabel, 75),
                emoji: true,
              },
              value: encodedValue,
            };
            if (style === "primary" || (!style && recommended)) {
              btnBlock.style = "primary";
            } else if (style === "danger") {
              btnBlock.style = "danger";
            }
            interactiveBtns.push(btnBlock);
          } else if (child.type === "LinkButton") {
            const rawLabel = typeof cp.label === "string" ? cp.label : "開く";
            const rawUrl = typeof cp.url === "string" ? cp.url : "";
            const absUrl = resolveAbsoluteHttpUrl(rawUrl, options.webUiBaseUrl);
            if (!absUrl) continue;
            const linkBlock: SlackBlock = {
              type: "button",
              text: { type: "plain_text", text: clipText(rawLabel, 75), emoji: true },
              url: absUrl,
            };
            if (cp.style === "primary") {
              linkBlock.style = "primary";
            }
            linkBtns.push(linkBlock);
          }
        }

        if (interactiveBtns.length > 0 || linkBtns.length > 0) {
          pushDivider();
        }
        if (options.resolvedAction && interactiveBtns.length > 0) {
          const who = options.resolvedAction.actorName ? `（${options.resolvedAction.actorName}）` : "";
          const via = options.resolvedAction.source === "web" ? " [Web UI]" : "";
          pushBlock({
            type: "context",
            elements: [
              {
                type: "mrkdwn",
                text: `✅ *選択済み*: 「${options.resolvedAction.label}」${who}${via}`,
              },
            ],
          });
          // Keep link buttons clickable even after interactive decision is resolved
          for (let i = 0; i < linkBtns.length; i += 5) {
            pushBlock({ type: "actions", elements: linkBtns.slice(i, i + 5) });
          }
        } else {
          if (prompt && (interactiveBtns.length > 0 || linkBtns.length > 0)) {
            pushBlock({
              type: "context",
              elements: [{ type: "mrkdwn", text: clipText(prompt, 2900) }],
            });
          }
          const combined = [...interactiveBtns, ...linkBtns];
          for (let i = 0; i < combined.length; i += 5) {
            pushBlock({ type: "actions", elements: combined.slice(i, i + 5) });
          }
        }
        break;
      }

      default: {
        for (const childKey of children) {
          renderNode(childKey);
        }
      }
    }
  };

  if (spec.elements[spec.root]?.type !== "Card") {
    pushBlock({ type: "divider" });
    if (options.title.trim()) {
      pushBlock({
        type: "header",
        text: { type: "plain_text", text: clipText(options.title, 150), emoji: true },
      });
    }
  }

  renderNode(spec.root);

  if (blocks.length === 0) {
    pushBlock({
      type: "section",
      text: {
        type: "mrkdwn",
        text: `*${clipText(options.title, 200)}*${options.summary ? `\n${options.summary}` : ""}`,
      },
    });
  }

  if (options.sessionUrl) {
    const hints: string[] = [];
    if (hasChart && options.chartMode !== "image") {
      hints.push("インタラクティブなグラフは Web UI で閲覧できます");
    }
    if (hasInteractiveButtons && !options.resolvedAction) {
      hints.push("スレッドへの自由記述返信でも回答できます");
    }
    const hintPrefix = hints.length > 0 ? `${hints.join(" · ")} · ` : "";
    pushBlock({
      type: "context",
      elements: [
        {
          type: "mrkdwn",
          text: `${hintPrefix}<${options.sessionUrl}|Web UI で開く>`,
        },
      ],
    });
  }

  const fallbackText = options.summary
    ? `${options.title} — ${options.summary}`
    : options.title;

  return {
    text: clipText(fallbackText, 3000),
    blocks,
    usedNativeTable,
    hasChart,
  };
}
