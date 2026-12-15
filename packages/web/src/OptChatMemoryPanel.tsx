import { useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowLeft,
  ChevronRight,
  GitMerge,
  MessageSquare,
  RefreshCw,
  Search,
  Sparkles,
  X,
} from "lucide-react";
import {
  fetchOptChatMemory,
  searchOptChatMemory,
  zoomOptChatMemory,
} from "./api.ts";
import type {
  OptChatMemorySnapshot,
  OptChatSearchHit,
  OptChatZoomResult,
} from "./types.ts";

interface OptChatMemoryPanelProps {
  actorId: string;
  sessionId: string;
  memory?: OptChatMemorySnapshot;
  slackDmEnabled?: boolean;
  onMemoryChange: (next: OptChatMemorySnapshot) => void;
  onError?: (message: string) => void;
}

interface ZoomFrame {
  label: string;
  startSeq: number;
  endSeq: number;
  result: OptChatZoomResult;
}

function formatRangeTag(startSeq: number, endSeq: number): string {
  return startSeq === endSeq ? `#${startSeq}` : `#${startSeq}-${endSeq}`;
}

function formatShortTime(iso: string): string {
  if (!iso) return "";
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso.slice(0, 16).replace("T", " ");
    return d.toLocaleString("ja-JP", {
      month: "numeric",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return iso.slice(0, 16).replace("T", " ");
  }
}

export function OptChatMemoryPanel({
  actorId,
  sessionId,
  memory,
  slackDmEnabled,
  onMemoryChange,
  onError,
}: OptChatMemoryPanelProps) {
  const [loading, setLoading] = useState(false);
  const [zoomLoading, setZoomLoading] = useState(false);
  const [zoomStack, setZoomStack] = useState<ZoomFrame[]>([]);
  const [searchQuery, setSearchQuery] = useState("");
  const [searching, setSearching] = useState(false);
  const [searchHits, setSearchHits] = useState<OptChatSearchHit[] | null>(null);

  const onMemoryChangeRef = useRef(onMemoryChange);
  onMemoryChangeRef.current = onMemoryChange;
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;

  // Reset local zoom/search state when switching sessions
  useEffect(() => {
    setZoomStack([]);
    setSearchQuery("");
    setSearchHits(null);
  }, [sessionId]);

  const handleRefresh = useCallback(async () => {
    setLoading(true);
    try {
      const next = await fetchOptChatMemory(actorId, sessionId);
      onMemoryChangeRef.current(next);
    } catch (err) {
      onErrorRef.current?.(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [actorId, sessionId]);

  const handleZoom = useCallback(
    async (startSeq: number, endSeq: number, resetStack = false) => {
      setZoomLoading(true);
      try {
        const result = await zoomOptChatMemory(actorId, sessionId, startSeq, endSeq);
        const frame: ZoomFrame = {
          label: formatRangeTag(result.startSeq, result.endSeq),
          startSeq: result.startSeq,
          endSeq: result.endSeq,
          result,
        };
        setZoomStack((prev) => (resetStack ? [frame] : [...prev, frame]));
      } catch (err) {
        onErrorRef.current?.(err instanceof Error ? err.message : String(err));
      } finally {
        setZoomLoading(false);
      }
    },
    [actorId, sessionId],
  );

  const handleSearch = useCallback(
    async (rawQuery: string) => {
      const q = rawQuery.trim();
      if (!q) {
        setSearchHits(null);
        return;
      }
      setSearching(true);
      try {
        const res = await searchOptChatMemory(actorId, sessionId, q, 20);
        setSearchHits(res.hits);
      } catch (err) {
        onErrorRef.current?.(err instanceof Error ? err.message : String(err));
      } finally {
        setSearching(false);
      }
    },
    [actorId, sessionId],
  );

  const currentZoom = zoomStack.length > 0 ? zoomStack[zoomStack.length - 1] : null;
  const totalEntries = memory?.totalEntries ?? 0;
  const totalNodes = memory?.totalNodes ?? 0;
  const frontierCount = memory?.frontier.length ?? 0;
  const recentWindow = memory?.recentWindow ?? 6;

  return (
    <div className="space-y-3.5 text-xs">
      {/* Header Summary Card */}
      <div className="rounded-xl border border-indigo-500/30 bg-indigo-950/25 p-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-1.5 font-semibold text-indigo-200">
            <GitMerge className="h-3.5 w-3.5 shrink-0 text-indigo-400" />
            <span className="truncate">OptChat 二分木記憶</span>
          </div>
          <button
            type="button"
            onClick={() => void handleRefresh()}
            disabled={loading}
            title="記憶ツリーを最新化"
            className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-slate-700/80 bg-slate-900/90 px-2 py-0.5 text-[11px] text-slate-300 transition hover:border-indigo-500/50 hover:text-white disabled:opacity-50"
          >
            <RefreshCw className={`h-3 w-3 ${loading ? "animate-spin" : ""}`} />
            更新
          </button>
        </div>

        <div className="mt-2 grid grid-cols-3 gap-1.5 text-center">
          <div className="rounded-lg border border-slate-800/90 bg-slate-950/70 px-2 py-1.5">
            <div className="font-mono text-sm font-semibold text-white">{totalEntries}</div>
            <div className="text-[10px] text-slate-400">総記憶</div>
          </div>
          <div className="rounded-lg border border-slate-800/90 bg-slate-950/70 px-2 py-1.5">
            <div className="font-mono text-sm font-semibold text-indigo-300">{frontierCount}</div>
            <div className="text-[10px] text-slate-400">フロンティア</div>
          </div>
          <div className="rounded-lg border border-slate-800/90 bg-slate-950/70 px-2 py-1.5">
            <div className="font-mono text-sm font-semibold text-sky-300">{totalNodes}</div>
            <div className="text-[10px] text-slate-400">要約ノード</div>
          </div>
        </div>

        <p className="mt-2 text-[11px] leading-relaxed text-slate-400">
          全会話を追記ログ＋二分木要約で永続保持し、毎ターン <code className="font-mono text-indigo-300">O(log N)</code> の軽量コンテキストで実行します。
          {slackDmEnabled ? " Web UI と Slack DM で同じ記憶を共有します。" : ""}
        </p>
      </div>

      {/* Search Box */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void handleSearch(searchQuery);
        }}
        className="relative flex items-center"
      >
        <Search className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-slate-500" />
        <input
          type="text"
          value={searchQuery}
          onChange={(e) => {
            const val = e.target.value;
            setSearchQuery(val);
            if (!val.trim()) setSearchHits(null);
          }}
          placeholder="全記憶からキーワード検索..."
          className="w-full rounded-lg border border-slate-800 bg-slate-950 py-1.5 pr-14 pl-8 text-xs text-slate-200 placeholder:text-slate-500 focus:border-indigo-500 focus:outline-none"
        />
        <div className="absolute right-1.5 flex items-center gap-1">
          {searchQuery && (
            <button
              type="button"
              aria-label="検索クリア"
              onClick={() => {
                setSearchQuery("");
                setSearchHits(null);
              }}
              className="rounded p-0.5 text-slate-500 hover:text-slate-200"
            >
              <X className="h-3 w-3" />
            </button>
          )}
          <button
            type="submit"
            disabled={searching || !searchQuery.trim()}
            className="shrink-0 whitespace-nowrap rounded bg-slate-800 px-1.5 py-0.5 text-[10px] font-medium text-slate-200 hover:bg-indigo-600 hover:text-white disabled:opacity-40"
          >
            {searching ? "…" : "検索"}
          </button>
        </div>
      </form>

      {/* Search Results */}
      {searchHits !== null && (
        <div className="space-y-1.5 rounded-xl border border-slate-800 bg-slate-950/70 p-2.5">
          <div className="flex items-center justify-between text-[11px] text-slate-400">
            <span>検索結果 ({searchHits.length} 件)</span>
            <button
              type="button"
              onClick={() => {
                setSearchQuery("");
                setSearchHits(null);
              }}
              className="text-indigo-400 hover:text-indigo-300"
            >
              閉じる
            </button>
          </div>
          {searchHits.length === 0 ? (
            <div className="py-3 text-center text-[11px] text-slate-500">
              一致する記憶はありませんでした。
            </div>
          ) : (
            <div className="space-y-1.5">
              {searchHits.map((hit) => (
                <button
                  key={hit.seq}
                  type="button"
                  onClick={() => void handleZoom(hit.seq, hit.seq, true)}
                  className="block w-full rounded-lg border border-slate-800/90 bg-slate-900/80 p-2 text-left transition hover:border-indigo-500/50 hover:bg-slate-900"
                >
                  <div className="flex items-center justify-between gap-1.5">
                    <div className="flex items-center gap-1.5">
                      <span className="shrink-0 rounded bg-indigo-500/15 px-1.5 py-0.5 font-mono text-[10px] font-medium text-indigo-300">
                        #{hit.seq}
                      </span>
                      <span className="shrink-0 text-[10px] text-slate-400">
                        {hit.role === "user" ? "ユーザー" : "AI"}
                      </span>
                      {hit.source === "slack_dm" && (
                        <span className="shrink-0 whitespace-nowrap rounded bg-emerald-500/15 px-1 py-0.5 text-[9px] text-emerald-300">
                          Slack DM
                        </span>
                      )}
                    </div>
                    <span className="shrink-0 text-[10px] text-slate-500">
                      {formatShortTime(hit.createdAt)}
                    </span>
                  </div>
                  <p className="mt-1 line-clamp-2 text-[11px] leading-snug text-slate-300">
                    {hit.snippet}
                  </p>
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Interactive Zoom Drill-Down View */}
      {currentZoom ? (
        <div className="space-y-2.5 rounded-xl border border-indigo-500/35 bg-slate-950/80 p-3">
          {/* Breadcrumbs */}
          <div className="flex flex-wrap items-center gap-1 text-[11px]">
            <button
              type="button"
              onClick={() => setZoomStack([])}
              className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded bg-slate-800 px-1.5 py-0.5 text-slate-200 hover:bg-slate-700"
            >
              <ArrowLeft className="h-3 w-3" /> ルート
            </button>
            {zoomStack.map((frame, idx) => {
              const isLast = idx === zoomStack.length - 1;
              return (
                <span key={`${frame.startSeq}-${frame.endSeq}-${idx}`} className="inline-flex items-center gap-1">
                  <ChevronRight className="h-3 w-3 text-slate-600" />
                  <button
                    type="button"
                    disabled={isLast}
                    onClick={() => setZoomStack((prev) => prev.slice(0, idx + 1))}
                    className={`rounded px-1.5 py-0.5 font-mono text-[10px] ${
                      isLast
                        ? "bg-indigo-500/20 font-semibold text-indigo-200"
                        : "bg-slate-900 text-slate-400 hover:text-white"
                    }`}
                  >
                    {frame.label}
                  </button>
                </span>
              );
            })}
          </div>

          {currentZoom.result.summary && (
            <div className="rounded-lg border border-slate-800 bg-slate-900/70 p-2 text-[11px] text-slate-300">
              <div className="mb-0.5 text-[10px] font-medium text-indigo-300">要約</div>
              {currentZoom.result.summary}
            </div>
          )}

          {zoomLoading ? (
            <div className="py-4 text-center text-[11px] text-slate-400">読み込み中…</div>
          ) : currentZoom.result.kind === "nodes" ? (
            <div className="space-y-1.5">
              <div className="text-[10px] font-medium text-slate-400">
                子ノード（クリックでさらに展開）
              </div>
              {currentZoom.result.children.map((child) => (
                <button
                  key={`${child.level}-${child.startSeq}-${child.endSeq}`}
                  type="button"
                  onClick={() => void handleZoom(child.startSeq, child.endSeq)}
                  className="group block w-full rounded-lg border border-slate-800 bg-slate-900/80 p-2.5 text-left transition hover:border-indigo-500/50 hover:bg-slate-900"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5">
                      <span className="shrink-0 whitespace-nowrap rounded bg-indigo-500/15 px-1.5 py-0.5 font-mono text-[10px] font-medium text-indigo-300">
                        {formatRangeTag(child.startSeq, child.endSeq)}
                      </span>
                      <span className="shrink-0 whitespace-nowrap rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-slate-400">
                        Lv.{child.level}
                      </span>
                    </div>
                    <ChevronRight className="h-3.5 w-3.5 shrink-0 text-slate-500 transition group-hover:translate-x-0.5 group-hover:text-indigo-300" />
                  </div>
                  <p className="mt-1.5 text-[11px] leading-snug text-slate-200">{child.summary}</p>
                </button>
              ))}
            </div>
          ) : (
            <div className="space-y-2">
              <div className="text-[10px] font-medium text-emerald-300">原文メッセージ（完全保存）</div>
              {currentZoom.result.entries.length === 0 ? (
                <div className="py-3 text-center text-[11px] text-slate-500">
                  該当するメッセージが見つかりませんでした。
                </div>
              ) : (
                currentZoom.result.entries.map((entry) => (
                  <div
                    key={entry.seq}
                    className="rounded-lg border border-slate-800 bg-slate-900/90 p-2.5"
                  >
                    <div className="mb-1.5 flex items-center justify-between gap-1.5">
                      <div className="flex items-center gap-1.5">
                        <span className="shrink-0 rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-indigo-300">
                          #{entry.seq}
                        </span>
                        <span
                          className={`shrink-0 whitespace-nowrap rounded px-1.5 py-0.5 text-[10px] font-medium ${
                            entry.role === "user"
                              ? "bg-sky-500/15 text-sky-300"
                              : "bg-violet-500/15 text-violet-300"
                          }`}
                        >
                          {entry.role === "user" ? "ユーザー" : "AI"}
                        </span>
                        {entry.source === "slack_dm" && (
                          <span className="shrink-0 whitespace-nowrap rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] text-emerald-300">
                            Slack DM
                          </span>
                        )}
                      </div>
                      <span className="shrink-0 text-[10px] text-slate-500">
                        {formatShortTime(entry.createdAt)}
                      </span>
                    </div>
                    <pre className="max-h-60 overflow-y-auto whitespace-pre-wrap break-words font-sans text-[11px] leading-relaxed text-slate-200">
                      {entry.content}
                    </pre>
                  </div>
                ))
              )}
            </div>
          )}
        </div>
      ) : (
        <>
          {/* Compressed Frontier Blocks */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-slate-300">
                <Sparkles className="h-3.5 w-3.5 text-indigo-400" />
                圧縮フロンティア（クリックで展開）
              </span>
              <span className="font-mono text-[10px] text-slate-500">
                {frontierCount} ブロック
              </span>
            </div>

            {!memory || memory.frontier.length === 0 ? (
              <div className="rounded-xl border border-dashed border-slate-800 bg-slate-950/40 px-3 py-4 text-center text-[11px] text-slate-500">
                {totalEntries === 0
                  ? "まだ記憶が記録されていません。会話を始めると自動で二分木が構築されます。"
                  : `まだ直近 ${recentWindow} 件以内のため、全件が原文のままコンテキストに展開されます。`}
              </div>
            ) : (
              <div className="space-y-1.5">
                {memory.frontier.map((item) => (
                  <button
                    key={`${item.level}-${item.startSeq}-${item.endSeq}`}
                    type="button"
                    disabled={zoomLoading}
                    onClick={() => void handleZoom(item.startSeq, item.endSeq, true)}
                    className="group block w-full rounded-xl border border-slate-800/90 bg-slate-950/70 p-2.5 text-left transition hover:border-indigo-500/50 hover:bg-slate-900/90"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5">
                        <span className="shrink-0 whitespace-nowrap rounded bg-indigo-500/15 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-indigo-300">
                          {formatRangeTag(item.startSeq, item.endSeq)}
                        </span>
                        <span className="shrink-0 whitespace-nowrap rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-slate-400">
                          {item.level === 0 ? "原文" : `Lv.${item.level} (${1 << item.level}件)`}
                        </span>
                      </div>
                      <ChevronRight className="h-3.5 w-3.5 shrink-0 text-slate-500 transition group-hover:translate-x-0.5 group-hover:text-indigo-300" />
                    </div>
                    <p className="mt-1.5 line-clamp-2 text-[11px] leading-snug text-slate-300">
                      {item.summary}
                    </p>
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Recent Verbatim Window */}
          {memory && memory.recentEntries.length > 0 && (
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-slate-300">
                  <MessageSquare className="h-3.5 w-3.5 text-sky-400" />
                  直近の記憶（原文保持）
                </span>
                <span className="font-mono text-[10px] text-slate-500">
                  最新 {memory.recentEntries.length} 件
                </span>
              </div>

              <div className="space-y-1.5">
                {[...memory.recentEntries].reverse().map((entry) => (
                  <button
                    key={entry.seq}
                    type="button"
                    onClick={() => void handleZoom(entry.seq, entry.seq, true)}
                    className="block w-full rounded-xl border border-slate-800/80 bg-slate-950/60 p-2.5 text-left transition hover:border-sky-500/40 hover:bg-slate-900/80"
                  >
                    <div className="flex items-center justify-between gap-1.5">
                      <div className="flex items-center gap-1.5">
                        <span className="shrink-0 rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-slate-300">
                          #{entry.seq}
                        </span>
                        <span
                          className={`shrink-0 whitespace-nowrap rounded px-1.5 py-0.5 text-[10px] font-medium ${
                            entry.role === "user"
                              ? "bg-sky-500/15 text-sky-300"
                              : "bg-violet-500/15 text-violet-300"
                          }`}
                        >
                          {entry.role === "user" ? "ユーザー" : "AI"}
                        </span>
                        {entry.source === "slack_dm" && (
                          <span className="shrink-0 whitespace-nowrap rounded bg-emerald-500/15 px-1 py-0.5 text-[9px] text-emerald-300">
                            Slack DM
                          </span>
                        )}
                      </div>
                      <span className="shrink-0 text-[10px] text-slate-500">
                        {formatShortTime(entry.createdAt)}
                      </span>
                    </div>
                    <p className="mt-1 line-clamp-2 text-[11px] leading-snug text-slate-300">
                      {entry.content}
                    </p>
                  </button>
                ))}
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}
