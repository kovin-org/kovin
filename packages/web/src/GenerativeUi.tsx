import { createContext, useContext, useMemo, useState } from "react";
import { JSONUIProvider, Renderer, defineRegistry } from "@json-render/react";
import {
  isSafeUiUrl,
  kovinUiCatalog,
  type KovinUiActionEventPayload,
  type KovinUiSpec,
} from "@kovin/core/ui-catalog";
import {
  AlertTriangle,
  BarChart3,
  Check,
  CheckCircle2,
  ExternalLink,
  Info,
  Loader2,
  ShieldAlert,
  Sparkles,
} from "lucide-react";
import { MarkdownView } from "./MarkdownView.tsx";

interface UiCardRuntimeContextValue {
  uiId: string;
  resolvedAction?: KovinUiActionEventPayload;
  submittingButtonId: string | null;
  disabled: boolean;
  onButtonPress: (btn: { id: string; label: string; value?: string }) => void;
}

const UiCardRuntimeContext = createContext<UiCardRuntimeContextValue | null>(null);

const CHART_PALETTE = [
  "#6366f1", // indigo
  "#38bdf8", // sky
  "#34d399", // emerald
  "#fbbf24", // amber
  "#a78bfa", // violet
  "#fb7185", // rose
  "#2dd4bf", // teal
  "#f97316", // orange
];

function toneBorderAccent(tone?: string): string {
  switch (tone) {
    case "info":
      return "border-sky-500/35";
    case "success":
      return "border-emerald-500/35";
    case "warning":
      return "border-amber-500/35";
    case "danger":
      return "border-rose-500/35";
    default:
      return "border-slate-700/90";
  }
}

function toneBadgeStyle(tone?: string): string {
  switch (tone) {
    case "info":
      return "border-sky-500/35 bg-sky-500/15 text-sky-300";
    case "success":
      return "border-emerald-500/35 bg-emerald-500/15 text-emerald-300";
    case "warning":
      return "border-amber-500/35 bg-amber-500/15 text-amber-300";
    case "danger":
      return "border-rose-500/35 bg-rose-500/15 text-rose-300";
    default:
      return "border-slate-700 bg-slate-800 text-slate-300";
  }
}

function SvgChart({
  title,
  type,
  unit,
  data,
}: {
  title?: string;
  type: "bar" | "line" | "pie";
  unit?: string;
  data: Array<{ label: string; value: number; color?: string }>;
}) {
  const unitSuffix = unit ? ` ${unit}` : "";

  if (type === "bar") {
    const maxVal = Math.max(...data.map((d) => Math.abs(d.value)), 0.0001);
    return (
      <div className="rounded-lg border border-slate-800 bg-slate-950/75 p-3">
        {title && (
          <div className="mb-2.5 flex items-center gap-1.5 text-[11px] font-semibold text-slate-200">
            <BarChart3 className="h-3.5 w-3.5 text-indigo-400" />
            <span>{title}</span>
          </div>
        )}
        <div className="space-y-2">
          {data.map((item, idx) => {
            const pct = Math.max(2, Math.min(100, (Math.abs(item.value) / maxVal) * 100));
            const fill = item.color || CHART_PALETTE[idx % CHART_PALETTE.length];
            return (
              <div key={`${item.label}-${idx}`} className="space-y-1">
                <div className="flex items-center justify-between gap-2 text-[11px]">
                  <span className="truncate text-slate-300">{item.label}</span>
                  <span className="shrink-0 font-mono text-[11px] font-medium text-slate-100">
                    {item.value.toLocaleString()}
                    {unitSuffix}
                  </span>
                </div>
                <div className="h-2 w-full overflow-hidden rounded-full bg-slate-800/90">
                  <div
                    className="h-full rounded-full transition-all duration-300"
                    style={{ width: `${pct}%`, backgroundColor: fill }}
                  />
                </div>
              </div>
            );
          })}
        </div>
      </div>
    );
  }

  if (type === "pie") {
    const positive = data.map((d, idx) => ({
      ...d,
      val: Math.max(0, d.value),
      fill: d.color || CHART_PALETTE[idx % CHART_PALETTE.length],
    }));
    const total = positive.reduce((sum, d) => sum + d.val, 0) || 1;
    const size = 128;
    const strokeWidth = 20;
    const r = (size - strokeWidth) / 2;
    const circ = 2 * Math.PI * r;
    let offset = 0;

    return (
      <div className="rounded-lg border border-slate-800 bg-slate-950/75 p-3">
        {title && (
          <div className="mb-2.5 flex items-center gap-1.5 text-[11px] font-semibold text-slate-200">
            <BarChart3 className="h-3.5 w-3.5 text-indigo-400" />
            <span>{title}</span>
          </div>
        )}
        <div className="flex flex-wrap items-center gap-4">
          <div className="relative flex shrink-0 items-center justify-center">
            <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} className="-rotate-90">
              <circle
                cx={size / 2}
                cy={size / 2}
                r={r}
                fill="none"
                stroke="#1e293b"
                strokeWidth={strokeWidth}
              />
              {positive.map((slice, idx) => {
                const segLen = (slice.val / total) * circ;
                const dashOffset = -offset;
                offset += segLen;
                return (
                  <circle
                    key={`${slice.label}-${idx}`}
                    cx={size / 2}
                    cy={size / 2}
                    r={r}
                    fill="none"
                    stroke={slice.fill}
                    strokeWidth={strokeWidth}
                    strokeDasharray={`${segLen} ${circ - segLen}`}
                    strokeDashoffset={dashOffset}
                  >
                    <title>
                      {slice.label}: {slice.val.toLocaleString()}
                      {unitSuffix} ({Math.round((slice.val / total) * 100)}%)
                    </title>
                  </circle>
                );
              })}
            </svg>
            <div className="pointer-events-none absolute text-center">
              <div className="font-mono text-xs font-semibold text-white">
                {total.toLocaleString()}
              </div>
              {unit && <div className="text-[9px] text-slate-400">{unit}</div>}
            </div>
          </div>

          <div className="min-w-36 flex-1 space-y-1.5 text-[11px]">
            {positive.map((slice, idx) => (
              <div key={`${slice.label}-${idx}`} className="flex items-center justify-between gap-2">
                <span className="flex min-w-0 items-center gap-1.5 text-slate-300">
                  <span
                    className="h-2.5 w-2.5 shrink-0 rounded-xs"
                    style={{ backgroundColor: slice.fill }}
                  />
                  <span className="truncate">{slice.label}</span>
                </span>
                <span className="shrink-0 font-mono text-[10px] text-slate-300">
                  {slice.val.toLocaleString()}
                  {unitSuffix} ({Math.round((slice.val / total) * 100)}%)
                </span>
              </div>
            ))}
          </div>
        </div>
      </div>
    );
  }

  // Line chart
  const width = 440;
  const height = 148;
  const padX = 28;
  const padY = 18;
  const plotW = width - padX * 2;
  const plotH = height - padY * 2 - 18;
  const values = data.map((d) => d.value);
  const minV = Math.min(...values, 0);
  const maxV = Math.max(...values, minV + 1);
  const range = maxV - minV || 1;
  const points = data.map((d, idx) => {
    const x = data.length === 1 ? padX + plotW / 2 : padX + (idx / (data.length - 1)) * plotW;
    const y = padY + plotH - ((d.value - minV) / range) * plotH;
    return { x, y, ...d };
  });
  const linePoints = points.map((p) => `${p.x},${p.y}`).join(" ");
  const areaPath =
    points.length > 1
      ? `M ${points[0].x},${padY + plotH} L ${points.map((p) => `${p.x},${p.y}`).join(" L ")} L ${points[points.length - 1].x},${padY + plotH} Z`
      : "";

  return (
    <div className="rounded-lg border border-slate-800 bg-slate-950/75 p-3">
      {title && (
        <div className="mb-2 flex items-center justify-between gap-2 text-[11px] font-semibold text-slate-200">
          <span className="inline-flex items-center gap-1.5">
            <BarChart3 className="h-3.5 w-3.5 text-sky-400" />
            <span>{title}</span>
          </span>
          {unit && <span className="font-mono text-[10px] font-normal text-slate-400">{unit}</span>}
        </div>
      )}
      <svg viewBox={`0 0 ${width} ${height}`} className="h-auto w-full">
        <line x1={padX} y1={padY} x2={width - padX} y2={padY} stroke="#1e293b" strokeDasharray="3 3" />
        <line
          x1={padX}
          y1={padY + plotH / 2}
          x2={width - padX}
          y2={padY + plotH / 2}
          stroke="#1e293b"
          strokeDasharray="3 3"
        />
        <line
          x1={padX}
          y1={padY + plotH}
          x2={width - padX}
          y2={padY + plotH}
          stroke="#334155"
        />
        {areaPath && <path d={areaPath} fill="#38bdf8" fillOpacity={0.12} />}
        {points.length > 1 && (
          <polyline
            fill="none"
            stroke="#38bdf8"
            strokeWidth={2}
            strokeLinecap="round"
            strokeLinejoin="round"
            points={linePoints}
          />
        )}
        {points.map((p, idx) => (
          <g key={`${p.label}-${idx}`}>
            <circle cx={p.x} cy={p.y} r={3.5} fill="#38bdf8" stroke="#0f172a" strokeWidth={1.5}>
              <title>
                {p.label}: {p.value.toLocaleString()}
                {unitSuffix}
              </title>
            </circle>
            <text
              x={p.x}
              y={height - 4}
              textAnchor="middle"
              fill="#94a3b8"
              fontSize={9}
            >
              {p.label.length > 10 ? `${p.label.slice(0, 9)}…` : p.label}
            </text>
          </g>
        ))}
      </svg>
    </div>
  );
}

const { registry: kovinUiRegistry } = defineRegistry(kovinUiCatalog, {
  components: {
    Card: ({ props, children }) => {
      const ctx = useContext(UiCardRuntimeContext);
      return (
        <div
          className={`overflow-hidden rounded-xl border bg-slate-900/80 shadow-md ${toneBorderAccent(props.tone)}`}
        >
          {(props.title || props.subtitle) && (
            <div className="flex items-start justify-between gap-2 border-b border-slate-800/90 bg-slate-950/60 px-4 py-2.5">
              <div className="min-w-0">
                {props.title && (
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-white">
                    <Sparkles className="h-3.5 w-3.5 shrink-0 text-indigo-400" />
                    <span className="truncate">{props.title}</span>
                  </div>
                )}
                {props.subtitle && (
                  <p className="mt-0.5 text-[11px] text-slate-400">{props.subtitle}</p>
                )}
              </div>
              {ctx?.resolvedAction && (
                <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-emerald-500/35 bg-emerald-500/15 px-2 py-0.5 text-[10px] font-medium text-emerald-300">
                  <Check className="h-2.5 w-2.5" />
                  選択済み
                </span>
              )}
            </div>
          )}
          <div className="space-y-3 p-4">{children}</div>
        </div>
      );
    },

    Section: ({ props, children }) => (
      <div className="space-y-2">
        {props.title && (
          <div className="text-[11px] font-semibold tracking-wide text-slate-300">
            {props.title}
          </div>
        )}
        <div className="space-y-2">{children}</div>
      </div>
    ),

    Text: ({ props }) => {
      if (props.style === "code") {
        return (
          <pre className="overflow-x-auto rounded-lg border border-slate-800 bg-slate-950 p-2.5 font-mono text-[11px] leading-relaxed text-slate-200">
            {props.content}
          </pre>
        );
      }
      if (props.style === "muted") {
        return <p className="text-[11px] leading-relaxed text-slate-400">{props.content}</p>;
      }
      if (props.style === "bold") {
        return <p className="text-xs font-semibold text-slate-100">{props.content}</p>;
      }
      return <MarkdownView content={props.content} />;
    },

    Callout: ({ props }) => {
      const tone = props.tone ?? "info";
      const styles =
        tone === "success"
          ? "border-emerald-500/35 bg-emerald-950/25 text-emerald-100"
          : tone === "warning"
            ? "border-amber-500/35 bg-amber-950/25 text-amber-100"
            : tone === "danger"
              ? "border-rose-500/35 bg-rose-950/25 text-rose-100"
              : "border-sky-500/35 bg-sky-950/25 text-sky-100";
      const Icon =
        tone === "success"
          ? CheckCircle2
          : tone === "warning"
            ? AlertTriangle
            : tone === "danger"
              ? ShieldAlert
              : Info;
      const iconCls =
        tone === "success"
          ? "text-emerald-400"
          : tone === "warning"
            ? "text-amber-400"
            : tone === "danger"
              ? "text-rose-400"
              : "text-sky-400";
      return (
        <div className={`flex items-start gap-2 rounded-lg border px-3 py-2 text-xs ${styles}`}>
          <Icon className={`mt-0.5 h-3.5 w-3.5 shrink-0 ${iconCls}`} />
          <div className="min-w-0 flex-1 space-y-0.5">
            {props.title && <div className="font-semibold">{props.title}</div>}
            <div className="text-[11px] leading-relaxed opacity-90">{props.message}</div>
          </div>
        </div>
      );
    },

    Fields: ({ props, children }) => {
      const cols =
        props.columns === 1
          ? "grid-cols-1"
          : props.columns === 3
            ? "grid-cols-1 sm:grid-cols-3"
            : "grid-cols-1 sm:grid-cols-2";
      return <div className={`grid gap-2 ${cols}`}>{children}</div>;
    },

    Field: ({ props }) => (
      <div className="rounded-lg border border-slate-800/90 bg-slate-950/75 px-3 py-2">
        <div className="text-[10px] font-medium text-slate-400">{props.label}</div>
        <div className="mt-0.5 flex flex-wrap items-center gap-1.5">
          <span className="text-xs font-semibold text-slate-100">{props.value}</span>
          {props.badge && (
            <span
              className={`rounded-full border px-1.5 py-0.5 text-[10px] font-medium ${toneBadgeStyle(props.tone)}`}
            >
              {props.badge}
            </span>
          )}
        </div>
      </div>
    ),

    Table: ({ props }) => (
      <div className="space-y-1.5">
        {props.caption && (
          <div className="text-[11px] font-medium text-slate-400">{props.caption}</div>
        )}
        <div className="overflow-x-auto rounded-lg border border-slate-800 bg-slate-950/70">
          <table className="w-full border-collapse text-left text-[11px]">
            <thead className="bg-slate-950 text-slate-300">
              <tr>
                {props.columns.map((col, idx) => (
                  <th
                    key={`${col}-${idx}`}
                    className="border-b border-slate-800 px-3 py-2 font-semibold whitespace-nowrap"
                  >
                    {col}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70 text-slate-200">
              {props.rows.map((row, rIdx) => (
                <tr key={rIdx} className="hover:bg-slate-900/60">
                  {row.map((cell, cIdx) => (
                    <td key={cIdx} className="px-3 py-2 align-top">
                      {cell}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    ),

    Chart: ({ props }) => (
      <SvgChart
        title={props.title}
        type={props.type}
        unit={props.unit}
        data={props.data}
      />
    ),

    Divider: () => <hr className="border-slate-800" />,

    Actions: ({ props, children }) => {
      const ctx = useContext(UiCardRuntimeContext);
      return (
        <div className="space-y-2 border-t border-slate-800/80 pt-3">
          {props.prompt && !ctx?.resolvedAction && (
            <div className="text-[11px] font-medium text-slate-300">{props.prompt}</div>
          )}
          <div className="flex flex-wrap items-stretch gap-2">{children}</div>
          {ctx?.resolvedAction && (
            <div className="flex items-center gap-1.5 rounded-lg border border-emerald-500/30 bg-emerald-950/25 px-3 py-1.5 text-[11px] text-emerald-200">
              <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
              <span>
                「{ctx.resolvedAction.label}」を選択しました
                {ctx.resolvedAction.source === "slack" ? "（Slack）" : ""}
              </span>
            </div>
          )}
        </div>
      );
    },

    Button: ({ props, emit }) => {
      const ctx = useContext(UiCardRuntimeContext);
      const resolved = ctx?.resolvedAction;
      const isChosen = resolved?.buttonId === props.id;
      const isSubmitting = ctx?.submittingButtonId === props.id;
      const isDisabled = Boolean(ctx?.disabled || resolved || ctx?.submittingButtonId);
      const style = props.style ?? (props.recommended ? "primary" : "default");

      const baseCls = isChosen
        ? "border-emerald-500/60 bg-emerald-600/25 text-emerald-100 ring-1 ring-emerald-500/40"
        : style === "primary"
          ? "border-indigo-500/60 bg-indigo-600 text-white hover:bg-indigo-500"
          : style === "danger"
            ? "border-rose-500/50 bg-rose-600/20 text-rose-200 hover:bg-rose-600/30"
            : "border-slate-700 bg-slate-950 text-slate-200 hover:border-indigo-500/50 hover:bg-slate-800 hover:text-white";

      return (
        <button
          type="button"
          disabled={isDisabled}
          onClick={() => {
            emit("press");
            ctx?.onButtonPress({
              id: props.id,
              label: props.label,
              value: props.value,
            });
          }}
          className={`inline-flex flex-col items-start rounded-lg border px-3 py-2 text-left text-xs transition disabled:cursor-default ${
            resolved && !isChosen ? "opacity-45" : "disabled:opacity-50"
          } ${baseCls}`}
        >
          <span className="inline-flex items-center gap-1.5 font-medium">
            {isSubmitting ? (
              <Loader2 className="h-3 w-3 animate-spin" />
            ) : isChosen ? (
              <Check className="h-3 w-3 text-emerald-300" />
            ) : null}
            <span>{props.label}</span>
            {props.recommended && !isChosen && (
              <span className="rounded bg-white/15 px-1.5 py-0.5 text-[9px] font-semibold">
                推奨
              </span>
            )}
          </span>
          {props.description && (
            <span className="mt-0.5 text-[10px] font-normal opacity-80">{props.description}</span>
          )}
        </button>
      );
    },

    LinkButton: ({ props }) => {
      if (!isSafeUiUrl(props.url)) return null;
      const cls =
        props.style === "primary"
          ? "border-indigo-500/50 bg-indigo-500/15 text-indigo-200 hover:bg-indigo-500/25"
          : "border-slate-700 bg-slate-950 text-slate-300 hover:border-slate-600 hover:text-white";
      return (
        <a
          href={props.url}
          target="_blank"
          rel="noreferrer"
          className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-medium transition ${cls}`}
        >
          <span>{props.label}</span>
          <ExternalLink className="h-3 w-3 shrink-0" />
        </a>
      );
    },
  },
  actions: {
    respond: async () => {
      // Handled synchronously via UiCardRuntimeContext.onButtonPress so both explicit `on.press`
      // bindings and direct Button props execute exactly once.
    },
  },
});

export interface GenerativeUiCardProps {
  uiId: string;
  spec: KovinUiSpec;
  resolvedAction?: KovinUiActionEventPayload;
  disabled?: boolean;
  onRespond: (input: {
    uiId: string;
    buttonId: string;
    label: string;
    value?: string;
  }) => Promise<void>;
}

export function GenerativeUiCard({
  uiId,
  spec,
  resolvedAction,
  disabled = false,
  onRespond,
}: GenerativeUiCardProps) {
  const [submittingButtonId, setSubmittingButtonId] = useState<string | null>(null);

  const ctxValue = useMemo<UiCardRuntimeContextValue>(
    () => ({
      uiId,
      resolvedAction,
      submittingButtonId,
      disabled,
      onButtonPress: (btn) => {
        if (resolvedAction || submittingButtonId || disabled) return;
        setSubmittingButtonId(btn.id);
        void onRespond({
          uiId,
          buttonId: btn.id,
          label: btn.label,
          value: btn.value,
        }).finally(() => {
          setSubmittingButtonId(null);
        });
      },
    }),
    [uiId, resolvedAction, submittingButtonId, disabled, onRespond],
  );

  return (
    <UiCardRuntimeContext.Provider value={ctxValue}>
      <JSONUIProvider
        registry={kovinUiRegistry}
        initialState={
          spec.state && typeof spec.state === "object"
            ? (spec.state as Record<string, unknown>)
            : undefined
        }
      >
        <Renderer spec={spec} registry={kovinUiRegistry} />
      </JSONUIProvider>
    </UiCardRuntimeContext.Provider>
  );
}
