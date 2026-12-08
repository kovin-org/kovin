import { useCallback, useEffect, useRef, useState } from "react";
import { BarChart3, Bot, Coins, Cpu, Minimize2, RefreshCw, X } from "lucide-react";
import { fetchUsageAnalytics } from "./api.ts";
import type {
  SessionContextUsage,
  SessionUsageSummary,
  UsageAnalyticsResponse,
} from "./types.ts";

export function formatUsd(amount: number, precision?: number): string {
  if (!Number.isFinite(amount) || amount <= 0) return "$0.00";
  if (precision !== undefined) return `$${amount.toFixed(precision)}`;
  if (amount < 0.01) return `$${amount.toFixed(4)}`;
  if (amount < 1) return `$${amount.toFixed(3)}`;
  return `$${amount.toFixed(2)}`;
}

export function formatTokens(count: number): string {
  if (!Number.isFinite(count) || count <= 0) return "0";
  if (count >= 1_000_000) return `${(count / 1_000_000).toFixed(2)}M`;
  if (count >= 1_000) return `${(count / 1_000).toFixed(1)}k`;
  return String(Math.round(count));
}

export function calcCacheHitRate(inputTokens: number, cacheReadTokens: number): number {
  const denom = inputTokens + cacheReadTokens;
  if (denom <= 0) return 0;
  return Math.round((cacheReadTokens / denom) * 100);
}

function getContextSeverity(percent: number): {
  stroke: string;
  bar: string;
  text: string;
  badge: string;
} {
  if (percent >= 85) {
    return {
      stroke: "stroke-rose-400",
      bar: "bg-rose-500",
      text: "text-rose-300",
      badge: "border-rose-500/40 bg-rose-500/10 text-rose-200",
    };
  }
  if (percent >= 60) {
    return {
      stroke: "stroke-amber-400",
      bar: "bg-amber-400",
      text: "text-amber-300",
      badge: "border-amber-500/40 bg-amber-500/10 text-amber-200",
    };
  }
  return {
    stroke: "stroke-indigo-400",
    bar: "bg-indigo-500",
    text: "text-slate-300",
    badge: "border-slate-700/80 bg-slate-900 text-slate-300",
  };
}

/**
 * Compact circular context-window utilization ring (Remoco-style) with a click-to-open
 * upward breakdown popover showing exact used/limit/remaining tokens and a manual compact control.
 */
export function ContextWindowRing({
  context,
  compacting = false,
  disabled = false,
  onCompact,
}: {
  context?: SessionContextUsage;
  compacting?: boolean;
  disabled?: boolean;
  onCompact?: (instructions?: string) => Promise<{ compacted: boolean; reason?: string }>;
}) {
  const [open, setOpen] = useState(false);
  const [focusText, setFocusText] = useState("");
  const [feedback, setFeedback] = useState<{ kind: "ok" | "info" | "err"; message: string } | null>(
    null,
  );
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onMouseDown = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onMouseDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onMouseDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  if (!context) return null;

  const hasWindow = Boolean(context.contextWindow && context.contextWindow > 0);
  const rawPct =
    context.percentUsed !== undefined
      ? context.percentUsed
      : hasWindow
        ? Math.round((context.usedTokens / context.contextWindow!) * 1000) / 10
        : 0;
  const clampedPct = Math.min(100, Math.max(0, rawPct));
  const severity = getContextSeverity(rawPct);

  const size = 18;
  const strokeWidth = 2.4;
  const radius = (size - strokeWidth) / 2;
  const circumference = 2 * Math.PI * radius;
  const dashOffset = circumference * (1 - clampedPct / 100);
  const remaining = hasWindow
    ? Math.max(0, context.contextWindow! - context.usedTokens)
    : undefined;
  const displayPct = rawPct >= 10 || rawPct === 0 ? `${Math.round(rawPct)}%` : `${rawPct.toFixed(1)}%`;

  const tooltip = compacting
    ? "コンテキストを要約圧縮中..."
    : hasWindow
      ? `コンテキスト使用率 ${rawPct.toFixed(1)}% (${formatTokens(context.usedTokens)} / ${formatTokens(context.contextWindow!)} tokens)`
      : `直近ターン使用量: ${formatTokens(context.usedTokens)} tokens`;

  const handleManualCompact = async () => {
    if (!onCompact || compacting || disabled) return;
    setFeedback(null);
    try {
      const res = await onCompact(focusText.trim() || undefined);
      if (res.compacted) {
        setFocusText("");
        setFeedback({ kind: "ok", message: "コンテキストを要約圧縮しました。" });
      } else {
        setFeedback({
          kind: "info",
          message: res.reason ?? "圧縮対象がありませんでした。",
        });
      }
    } catch (err) {
      setFeedback({
        kind: "err",
        message: err instanceof Error ? err.message : String(err),
      });
    }
  };

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        onClick={() => {
          setOpen((v) => !v);
          setFeedback(null);
        }}
        title={tooltip}
        aria-label={tooltip}
        className={`inline-flex items-center gap-1.5 rounded-lg border px-2 py-1 text-[11px] transition hover:border-slate-600 hover:text-white ${
          compacting
            ? "border-sky-500/50 bg-sky-500/15 text-sky-200"
            : severity.badge
        }`}
      >
        <svg
          width={size}
          height={size}
          viewBox={`0 0 ${size} ${size}`}
          className={`-rotate-90 shrink-0 ${compacting ? "animate-spin" : ""}`}
          aria-hidden="true"
        >
          <circle
            cx={size / 2}
            cy={size / 2}
            r={radius}
            fill="none"
            strokeWidth={strokeWidth}
            className="stroke-slate-700/80"
          />
          {hasWindow && (
            <circle
              cx={size / 2}
              cy={size / 2}
              r={radius}
              fill="none"
              strokeWidth={strokeWidth}
              strokeDasharray={circumference}
              strokeDashoffset={compacting ? circumference * 0.65 : dashOffset}
              strokeLinecap="round"
              className={`${compacting ? "stroke-sky-400" : severity.stroke} transition-[stroke-dashoffset] duration-300`}
            />
          )}
        </svg>
        <span className={`font-mono font-medium ${compacting ? "text-sky-200" : severity.text}`}>
          {compacting
            ? "圧縮中..."
            : hasWindow
              ? displayPct
              : `${formatTokens(context.usedTokens)} tok`}
        </span>
      </button>

      {open && (
        <div className="absolute right-0 bottom-full z-40 mb-2 w-72 rounded-xl border border-slate-700/90 bg-slate-900 p-3.5 text-xs shadow-2xl">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              <span className="font-semibold text-white">コンテキストウィンドウ</span>
              {context.compacted && (
                <span className="rounded-full border border-sky-500/30 bg-sky-500/15 px-1.5 py-0.5 text-[9px] text-sky-300">
                  圧縮済
                </span>
              )}
            </div>
            {hasWindow && (
              <span className={`font-mono text-xs font-semibold ${severity.text}`}>
                {rawPct.toFixed(1)}%
              </span>
            )}
          </div>

          {hasWindow && (
            <>
              <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-slate-800">
                <div
                  className={`h-full rounded-full transition-all duration-300 ${severity.bar}`}
                  style={{ width: `${clampedPct}%` }}
                />
              </div>
              <div className="mt-1.5 flex items-center justify-between font-mono text-[10px] text-slate-400">
                <span>
                  {formatTokens(context.usedTokens)} / {formatTokens(context.contextWindow!)}
                </span>
                <span>残り {formatTokens(remaining ?? 0)}</span>
              </div>
            </>
          )}

          <div className="mt-2.5 grid grid-cols-3 gap-1.5 border-t border-slate-800 pt-2.5 text-[10px]">
            <div className="rounded-md bg-slate-950 px-2 py-1">
              <div className="text-slate-500">Input</div>
              <div className="font-mono text-slate-200">{formatTokens(context.inputTokens)}</div>
            </div>
            <div className="rounded-md bg-slate-950 px-2 py-1">
              <div className="text-slate-500">Cache</div>
              <div className="font-mono text-emerald-300">
                {formatTokens(context.cacheReadTokens)}
              </div>
            </div>
            <div className="rounded-md bg-slate-950 px-2 py-1">
              <div className="text-slate-500">Output</div>
              <div className="font-mono text-sky-300">{formatTokens(context.outputTokens)}</div>
            </div>
          </div>

          {onCompact && (
            <div className="mt-3 space-y-2 border-t border-slate-800 pt-2.5">
              <input
                type="text"
                value={focusText}
                onChange={(e) => setFocusText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    void handleManualCompact();
                  }
                }}
                disabled={compacting || disabled}
                placeholder="残したい要点（任意・空欄OK）"
                className="w-full rounded-lg border border-slate-800 bg-slate-950 px-2.5 py-1.5 text-[11px] text-white placeholder:text-slate-500 focus:border-indigo-500 focus:outline-none disabled:opacity-50"
              />
              <button
                type="button"
                disabled={compacting || disabled}
                onClick={() => void handleManualCompact()}
                className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-indigo-500/40 bg-indigo-500/15 px-3 py-1.5 text-[11px] font-medium text-indigo-200 transition hover:bg-indigo-500/25 hover:text-white disabled:opacity-40"
              >
                <Minimize2 className={`h-3.5 w-3.5 ${compacting ? "animate-pulse" : ""}`} />
                <span>{compacting ? "要約圧縮を実行中..." : "今すぐコンテキストを圧縮"}</span>
              </button>
              {feedback && (
                <div
                  className={`rounded-lg border px-2.5 py-1.5 text-[10px] leading-relaxed ${
                    feedback.kind === "ok"
                      ? "border-emerald-500/30 bg-emerald-950/40 text-emerald-200"
                      : feedback.kind === "err"
                        ? "border-rose-500/30 bg-rose-950/40 text-rose-200"
                        : "border-amber-500/30 bg-amber-950/40 text-amber-200"
                  }`}
                >
                  {feedback.message}
                </div>
              )}
            </div>
          )}

          <div className="mt-2.5 flex items-center justify-between text-[10px] text-slate-500">
            <span className="truncate font-mono">{context.modelId}</span>
            <span>{context.compacted ? "圧縮後の推定値" : "直近メインターン"}</span>
          </div>
        </div>
      )}
    </div>
  );
}

export function SessionUsageCard({ usage }: { usage?: SessionUsageSummary }) {
  if (!usage) return null;

  const cacheHitPct = calcCacheHitRate(usage.inputTokens, usage.cacheReadTokens);
  const mainCostShare =
    usage.costTotal > 0
      ? Math.round((usage.main.costTotal / usage.costTotal) * 100)
      : usage.turns > 0
        ? Math.round((usage.main.turns / usage.turns) * 100)
        : 100;

  return (
    <div>
      <div className="mb-2 flex items-center justify-between text-[11px] font-semibold tracking-wider text-slate-400 uppercase">
        <span className="inline-flex items-center gap-1.5">
          <Coins className="h-3.5 w-3.5 text-amber-400" />
          コスト・トークン
        </span>
        <span className="font-mono text-[10px] font-normal text-slate-500 normal-case">
          {usage.turns} turns
        </span>
      </div>

      <div className="space-y-3 rounded-xl border border-slate-800 bg-slate-950/60 p-3">
        {/* Headline Cost & Tokens */}
        <div className="flex items-baseline justify-between gap-2">
          <div>
            <div className="font-mono text-lg font-bold tracking-tight text-white">
              {formatUsd(usage.costTotal)}
            </div>
            <div className="text-[10px] text-slate-500">推定コスト (USD)</div>
          </div>
          <div className="text-right">
            <div className="font-mono text-xs font-semibold text-slate-200">
              {formatTokens(usage.totalTokens)} tok
            </div>
            {cacheHitPct > 0 && (
              <div className="mt-0.5 inline-block rounded-full border border-emerald-500/30 bg-emerald-500/10 px-1.5 py-0.5 text-[10px] text-emerald-300">
                キャッシュ {cacheHitPct}%
              </div>
            )}
          </div>
        </div>

        {/* Context Window Occupancy Bar */}
        {usage.context && usage.context.contextWindow && usage.context.contextWindow > 0 && (() => {
          const ctx = usage.context!;
          const pct =
            ctx.percentUsed ?? Math.round((ctx.usedTokens / ctx.contextWindow!) * 1000) / 10;
          const clamped = Math.min(100, Math.max(0, pct));
          const sev = getContextSeverity(pct);
          return (
            <div className="border-t border-slate-800/80 pt-2.5">
              <div className="mb-1 flex items-center justify-between text-[10px]">
                <span className="text-slate-400">コンテキスト使用率</span>
                <span className={`font-mono font-medium ${sev.text}`}>
                  {formatTokens(ctx.usedTokens)} / {formatTokens(ctx.contextWindow!)} ({pct.toFixed(1)}%)
                </span>
              </div>
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-800">
                <div
                  className={`h-full rounded-full transition-all duration-300 ${sev.bar}`}
                  style={{ width: `${clamped}%` }}
                />
              </div>
            </div>
          );
        })()}

        {/* Token Breakdown Grid */}
        <div className="grid grid-cols-2 gap-1.5 border-t border-slate-800/80 pt-2.5 text-[11px]">
          <div className="rounded-lg bg-slate-900/80 px-2.5 py-1.5">
            <div className="text-[10px] text-slate-500">Input</div>
            <div className="font-mono font-medium text-slate-200">
              {formatTokens(usage.inputTokens)}
            </div>
          </div>
          <div className="rounded-lg bg-slate-900/80 px-2.5 py-1.5">
            <div className="text-[10px] text-slate-500">Output</div>
            <div className="font-mono font-medium text-slate-200">
              {formatTokens(usage.outputTokens)}
            </div>
          </div>
          <div className="rounded-lg bg-slate-900/80 px-2.5 py-1.5">
            <div className="text-[10px] text-slate-500">Cache Read</div>
            <div className="font-mono font-medium text-emerald-300">
              {formatTokens(usage.cacheReadTokens)}
            </div>
          </div>
          <div className="rounded-lg bg-slate-900/80 px-2.5 py-1.5">
            <div className="text-[10px] text-slate-500">
              {usage.reasoningTokens > 0 ? "Reasoning" : "Cache Write"}
            </div>
            <div className="font-mono font-medium text-sky-300">
              {formatTokens(
                usage.reasoningTokens > 0 ? usage.reasoningTokens : usage.cacheWriteTokens,
              )}
            </div>
          </div>
        </div>

        {/* Main vs Subagent split */}
        {usage.subagents.turns > 0 && (
          <div className="border-t border-slate-800/80 pt-2.5">
            <div className="mb-1 flex justify-between text-[10px] text-slate-400">
              <span>
                メイン: {usage.main.turns}t ({formatUsd(usage.main.costTotal)})
              </span>
              <span>
                サブ: {usage.subagents.turns}t ({formatUsd(usage.subagents.costTotal)})
              </span>
            </div>
            <div className="flex h-1.5 w-full overflow-hidden rounded-full bg-slate-800">
              <div className="h-full bg-indigo-500" style={{ width: `${mainCostShare}%` }} />
              <div
                className="h-full bg-sky-400"
                style={{ width: `${100 - mainCostShare}%` }}
              />
            </div>
          </div>
        )}

        {/* Per-Model Breakdown */}
        {usage.byModel.length > 0 && (
          <div className="space-y-1 border-t border-slate-800/80 pt-2.5">
            <div className="text-[10px] font-medium text-slate-500">モデル別内訳</div>
            {usage.byModel.map((m) => (
              <div
                key={`${m.provider}/${m.modelId}`}
                className="flex items-center justify-between gap-2 text-[11px]"
              >
                <span className="truncate font-mono text-slate-300" title={`${m.provider}/${m.modelId}`}>
                  {m.modelId}
                </span>
                <span className="shrink-0 font-mono text-[10px] text-slate-400">
                  {m.turns}t · {formatUsd(m.costTotal)}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

export function UsageDashboardModal({
  actorId,
  onClose,
  onSelectSession,
}: {
  actorId: string;
  onClose: () => void;
  onSelectSession: (sessionId: string) => void;
}) {
  const [days, setDays] = useState<number>(14);
  const [data, setData] = useState<UsageAnalyticsResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetchUsageAnalytics(actorId, days);
      setData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [actorId, days]);

  useEffect(() => {
    void load();
  }, [load]);

  const maxDailyCost = Math.max(
    0.0001,
    ...(data?.daily ?? []).map((d) => d.costTotal),
  );
  const overallCacheHit = data
    ? calcCacheHitRate(data.overall.inputTokens, data.overall.cacheReadTokens)
    : 0;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs"
      onClick={onClose}
    >
      <div
        className="flex max-h-[88vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-slate-800 bg-slate-900 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-slate-800 px-5 py-3.5">
          <div className="flex items-center gap-2 font-semibold text-white">
            <BarChart3 className="h-4 w-4 text-amber-400" />
            コスト・トークン利用状況ダッシュボード
          </div>
          <div className="flex items-center gap-2">
            <div className="inline-flex rounded-lg border border-slate-800 bg-slate-950 p-0.5 text-[11px]">
              {[7, 14, 30].map((d) => (
                <button
                  key={d}
                  type="button"
                  onClick={() => setDays(d)}
                  className={`rounded-md px-2 py-0.5 font-medium transition ${
                    days === d
                      ? "bg-indigo-600 text-white"
                      : "text-slate-400 hover:text-slate-200"
                  }`}
                >
                  {d}日
                </button>
              ))}
            </div>
            <button
              type="button"
              disabled={loading}
              onClick={() => void load()}
              className="rounded-md border border-slate-800 bg-slate-950 p-1 text-slate-400 hover:text-white disabled:opacity-40"
              title="更新"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
            </button>
            <button type="button" onClick={onClose} className="text-slate-400 hover:text-white">
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        <div className="flex-1 space-y-5 overflow-y-auto p-5 text-xs">
          {error && (
            <div className="rounded-xl border border-rose-500/40 bg-rose-950/40 p-3 text-rose-200">
              {error}
            </div>
          )}

          {loading && !data ? (
            <div className="py-12 text-center text-slate-400">利用状況を集計中...</div>
          ) : data ? (
            <>
              {/* 4 KPI Summary Cards */}
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-3.5">
                  <div className="text-[11px] text-slate-400">累計コスト (閲覧可能分)</div>
                  <div className="mt-1 font-mono text-xl font-bold text-white">
                    {formatUsd(data.overall.costTotal)}
                  </div>
                  <div className="mt-0.5 text-[10px] text-slate-500">
                    In {formatUsd(data.overall.costInput)} / Out {formatUsd(data.overall.costOutput)}
                  </div>
                </div>
                <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-3.5">
                  <div className="text-[11px] text-slate-400">今日のコスト (UTC)</div>
                  <div className="mt-1 font-mono text-xl font-bold text-amber-300">
                    {formatUsd(data.today.costTotal)}
                  </div>
                  <div className="mt-0.5 text-[10px] text-slate-500">
                    {data.today.turns} turns · {formatTokens(data.today.totalTokens)} tok
                  </div>
                </div>
                <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-3.5">
                  <div className="text-[11px] text-slate-400">総トークン数</div>
                  <div className="mt-1 font-mono text-xl font-bold text-indigo-300">
                    {formatTokens(data.overall.totalTokens)}
                  </div>
                  <div className="mt-0.5 text-[10px] text-emerald-400">
                    キャッシュヒット率 {overallCacheHit}%
                  </div>
                </div>
                <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-3.5">
                  <div className="text-[11px] text-slate-400">総 LLM ターン数</div>
                  <div className="mt-1 font-mono text-xl font-bold text-sky-300">
                    {data.overall.turns}
                  </div>
                  <div className="mt-0.5 text-[10px] text-slate-500">
                    メイン＋サブエージェント合計
                  </div>
                </div>
              </div>

              {/* Daily Cost Bar Chart */}
              <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-4">
                <div className="mb-3 flex items-center justify-between">
                  <span className="font-semibold text-slate-200">
                    日別コスト推移（直近 {data.days} 日間）
                  </span>
                  <span className="font-mono text-[10px] text-slate-500">
                    Max {formatUsd(maxDailyCost)}/day
                  </span>
                </div>
                <div className="flex h-36 items-end gap-1.5 pt-4">
                  {data.daily.map((pt) => {
                    const heightPct =
                      pt.costTotal > 0 ? Math.max(6, (pt.costTotal / maxDailyCost) * 100) : 0;
                    const shortDate = pt.date.slice(5); // MM-DD
                    return (
                      <div
                        key={pt.date}
                        className="group flex h-full flex-1 flex-col items-center justify-end gap-1.5"
                        title={`${pt.date}: ${formatUsd(pt.costTotal)} · ${formatTokens(pt.totalTokens)} tok · ${pt.turns} turns`}
                      >
                        <div className="relative flex w-full flex-1 items-end justify-center">
                          <div
                            className={`w-full max-w-8 rounded-t transition-all ${
                              pt.costTotal > 0
                                ? "bg-indigo-500/85 group-hover:bg-indigo-400"
                                : "h-0.5 bg-slate-800"
                            }`}
                            style={pt.costTotal > 0 ? { height: `${heightPct}%` } : undefined}
                          />
                        </div>
                        <span className="text-[9px] text-slate-500">{shortDate}</span>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Bottom 2-column: Models & Top Sessions */}
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-4">
                  <div className="mb-2.5 flex items-center gap-1.5 font-semibold text-slate-200">
                    <Cpu className="h-3.5 w-3.5 text-indigo-400" />
                    モデル別内訳
                  </div>
                  {data.byModel.length === 0 ? (
                    <div className="py-6 text-center text-slate-500">データがありません</div>
                  ) : (
                    <div className="space-y-2">
                      {data.byModel.map((m) => (
                        <div
                          key={`${m.provider}/${m.modelId}`}
                          className="flex items-center justify-between gap-2 rounded-lg border border-slate-800/80 bg-slate-900/60 px-3 py-2"
                        >
                          <div className="min-w-0">
                            <div className="truncate font-mono text-[11px] font-medium text-white">
                              {m.modelId}
                            </div>
                            <div className="text-[10px] text-slate-500">
                              {m.provider} · {m.turns} turns · {formatTokens(m.totalTokens)} tok
                            </div>
                          </div>
                          <div className="shrink-0 font-mono text-xs font-semibold text-amber-300">
                            {formatUsd(m.costTotal)}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-4">
                  <div className="mb-2.5 flex items-center gap-1.5 font-semibold text-slate-200">
                    <Bot className="h-3.5 w-3.5 text-sky-400" />
                    コスト上位セッション
                  </div>
                  {data.topSessions.length === 0 ? (
                    <div className="py-6 text-center text-slate-500">データがありません</div>
                  ) : (
                    <div className="space-y-1.5">
                      {data.topSessions.map((s) => (
                        <button
                          key={s.sessionId}
                          type="button"
                          onClick={() => {
                            onSelectSession(s.sessionId);
                            onClose();
                          }}
                          className="flex w-full items-center justify-between gap-2 rounded-lg border border-slate-800/80 bg-slate-900/60 px-3 py-2 text-left transition hover:border-indigo-500/50 hover:bg-slate-800/80"
                        >
                          <div className="min-w-0">
                            <div className="truncate text-[11px] font-medium text-white">
                              {s.title}
                            </div>
                            <div className="text-[10px] text-slate-500">
                              {s.ownerName} · {s.turns} turns · {formatTokens(s.totalTokens)} tok
                            </div>
                          </div>
                          <div className="shrink-0 font-mono text-xs font-semibold text-amber-300">
                            {formatUsd(s.costTotal)}
                          </div>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            </>
          ) : null}
        </div>
      </div>
    </div>
  );
}
