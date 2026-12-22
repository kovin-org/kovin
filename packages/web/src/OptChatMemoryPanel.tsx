import { useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowLeft,
  Bookmark,
  ChevronRight,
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
import { MarkdownView } from "./MarkdownView.tsx";
import type {
  OptChatMemorySnapshot,
  OptChatSearchHit,
  OptChatZoomResult,
  PersonalMemoryCategory,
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

function formatRangeLabel(startSeq: number, endSeq: number): string {
  const count = Math.max(1, endSeq - startSeq + 1);
  return count === 1 ? "元のやり取り" : `${count}件のまとめ`;
}

function stripMarkdownPreview(raw: string): string {
  return raw
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/__([^_]+)__/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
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

function SourceBadge({ source }: { source: "web" | "slack_dm" | "proactive" }) {
  if (source === "slack_dm") {
    return (
      <span className="shrink-0 whitespace-nowrap rounded bg-emerald-500/15 px-1.5 py-0.5 text-[9px] text-emerald-300">
        Slack DM
      </span>
    );
  }
  if (source === "proactive") {
    return (
      <span className="shrink-0 whitespace-nowrap rounded bg-amber-500/15 px-1.5 py-0.5 text-[9px] text-amber-300">
        定期チェック
      </span>
    );
  }
  return null;
}

const PERSONAL_MEMORY_CATEGORY_META: Record<
  PersonalMemoryCategory,
  { label: string; badgeCls: string }
> = {
  preference: {
    label: "好み",
    badgeCls: "bg-indigo-500/15 text-indigo-300",
  },
  responsibility: {
    label: "担当",
    badgeCls: "bg-emerald-500/15 text-emerald-300",
  },
  task: {
    label: "進行中",
    badgeCls: "bg-amber-500/15 text-amber-300",
  },
  note: {
    label: "メモ",
    badgeCls: "bg-slate-700/70 text-slate-300",
  },
};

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
          label: formatRangeLabel(result.startSeq, result.endSeq),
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
  const personalMemories = memory?.personalMemories ?? [];

  return (
    <div className="space-y-3 text-xs">
      {/* Compact Header & Search */}
      <div className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0">
            <span className="text-[11px] font-semibold text-slate-200">
              記憶 ({totalEntries}件)
            </span>
            {slackDmEnabled && (
              <span className="ml-2 text-[10px] text-slate-500">Slack DM と共有</span>
            )}
          </div>
          <button
            type="button"
            onClick={() => void handleRefresh()}
            disabled={loading}
            title="記憶を最新化"
            className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-slate-800 bg-slate-900 px-2 py-0.5 text-[11px] text-slate-400 transition hover:border-slate-700 hover:text-white disabled:opacity-50"
          >
            <RefreshCw className={`h-3 w-3 ${loading ? "animate-spin" : ""}`} />
            更新
          </button>
        </div>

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
            placeholder="過去のやり取りを検索..."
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
      </div>

      {/* Search Results */}
      {searchHits !== null && (
        <div className="space-y-1.5 rounded-xl border border-slate-800 bg-slate-950/70 p-2.5">
          <div className="flex items-center justify-between text-[11px] text-slate-400">
            <span>検索結果 ({searchHits.length}件)</span>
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
              一致するやり取りは見つかりませんでした。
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
                      <span
                        className={`shrink-0 whitespace-nowrap rounded px-1.5 py-0.5 text-[10px] font-medium ${
                          hit.role === "user"
                            ? "bg-sky-500/15 text-sky-300"
                            : "bg-violet-500/15 text-violet-300"
                        }`}
                      >
                        {hit.role === "user" ? "自分" : "kovin"}
                      </span>
                      <SourceBadge source={hit.source} />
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

      {/* Always-on Structured Personal Memory (Read-Only; edited via chat) */}
      {!currentZoom && (
        <div className="space-y-1.5">
          <div className="flex items-center justify-between gap-2 text-[11px] font-semibold text-slate-300">
            <span className="inline-flex items-center gap-1.5">
              <Bookmark className="h-3.5 w-3.5 text-amber-400" />
              <span>パーソナル記憶</span>
              {personalMemories.length > 0 && (
                <span className="text-[10px] font-normal text-slate-500">
                  ({personalMemories.length}件)
                </span>
              )}
            </span>
          </div>

          {personalMemories.length === 0 ? (
            <div className="rounded-xl border border-dashed border-slate-800 bg-slate-950/40 px-3 py-2.5 text-[11px] leading-relaxed text-slate-500">
              好み・担当領域・進行中タスクをチャットで伝えると、ここに常時記憶されます。
            </div>
          ) : (
            <div className="space-y-1.5 rounded-xl border border-slate-800/90 bg-slate-950/70 p-2.5">
              {personalMemories.map((item) => {
                const meta = PERSONAL_MEMORY_CATEGORY_META[item.category] ?? PERSONAL_MEMORY_CATEGORY_META.note;
                return (
                  <div
                    key={item.id}
                    className="rounded-lg border border-slate-800/70 bg-slate-900/70 px-2.5 py-2"
                  >
                    <div className="flex items-center gap-1.5">
                      <span
                        className={`shrink-0 whitespace-nowrap rounded px-1.5 py-0.5 text-[9px] font-medium ${meta.badgeCls}`}
                      >
                        {meta.label}
                      </span>
                      <span className="truncate text-[11px] font-medium text-slate-100">
                        {item.key}
                      </span>
                    </div>
                    <p className="mt-1 text-[11px] leading-snug whitespace-pre-wrap text-slate-300">
                      {item.content}
                    </p>
                  </div>
                );
              })}
              <p className="pt-0.5 text-[10px] text-slate-500">
                追加・変更・削除はチャットでそのまま伝えられます。
              </p>
            </div>
          )}
        </div>
      )}

      {/* Drill-Down Detail View */}
      {currentZoom ? (
        <div className="space-y-2.5 rounded-xl border border-indigo-500/35 bg-slate-950/80 p-3">
          <div className="flex flex-wrap items-center gap-1 text-[11px]">
            <button
              type="button"
              onClick={() => setZoomStack([])}
              className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded bg-slate-800 px-1.5 py-0.5 text-slate-200 hover:bg-slate-700"
            >
              <ArrowLeft className="h-3 w-3" /> 一覧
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
                    className={`rounded px-1.5 py-0.5 text-[10px] ${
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
            <div className="rounded-lg border border-slate-800 bg-slate-900/70 p-2 text-[11px] leading-relaxed text-slate-300">
              {currentZoom.result.summary}
            </div>
          )}

          {zoomLoading ? (
            <div className="py-4 text-center text-[11px] text-slate-400">読み込み中…</div>
          ) : currentZoom.result.kind === "nodes" ? (
            <div className="space-y-1.5">
              <div className="text-[10px] font-medium text-slate-400">
                詳細を見る（クリックで展開）
              </div>
              {currentZoom.result.children.map((child) => (
                <button
                  key={`${child.level}-${child.startSeq}-${child.endSeq}`}
                  type="button"
                  onClick={() => void handleZoom(child.startSeq, child.endSeq)}
                  className="group block w-full rounded-lg border border-slate-800 bg-slate-900/80 p-2.5 text-left transition hover:border-indigo-500/50 hover:bg-slate-900"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="shrink-0 whitespace-nowrap rounded bg-indigo-500/15 px-1.5 py-0.5 text-[10px] font-medium text-indigo-300">
                      {formatRangeLabel(child.startSeq, child.endSeq)}
                    </span>
                    <div className="flex items-center gap-1.5">
                      {child.createdAt && (
                        <span className="text-[10px] text-slate-500">
                          {formatShortTime(child.createdAt)}
                        </span>
                      )}
                      <ChevronRight className="h-3.5 w-3.5 shrink-0 text-slate-500 transition group-hover:translate-x-0.5 group-hover:text-indigo-300" />
                    </div>
                  </div>
                  <p className="mt-1.5 text-[11px] leading-snug text-slate-200">{child.summary}</p>
                </button>
              ))}
            </div>
          ) : (
            <div className="space-y-2">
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
                        <span
                          className={`shrink-0 whitespace-nowrap rounded px-1.5 py-0.5 text-[10px] font-medium ${
                            entry.role === "user"
                              ? "bg-sky-500/15 text-sky-300"
                              : "bg-violet-500/15 text-violet-300"
                          }`}
                        >
                          {entry.role === "user" ? "自分" : "kovin"}
                        </span>
                        <SourceBadge source={entry.source} />
                      </div>
                      <span className="shrink-0 text-[10px] text-slate-500">
                        {formatShortTime(entry.createdAt)}
                      </span>
                    </div>
                    <div className="max-h-60 overflow-y-auto text-[11px] leading-relaxed text-slate-200">
                      <MarkdownView content={entry.content} />
                    </div>
                  </div>
                ))
              )}
            </div>
          )}
        </div>
      ) : totalEntries === 0 ? (
        <div className="rounded-xl border border-dashed border-slate-800 bg-slate-950/40 px-3 py-6 text-center text-[11px] leading-relaxed text-slate-500">
          まだ記憶はありません。
          <br />
          会話を続けるとここに自動で蓄積・検索できるようになります。
        </div>
      ) : (
        <>
          {/* Older Summarized History */}
          {memory && memory.frontier.length > 0 && (
            <div className="space-y-1.5">
              <div className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-300">
                <Sparkles className="h-3.5 w-3.5 text-indigo-400" />
                <span>過去のまとめ</span>
              </div>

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
                      <span className="shrink-0 whitespace-nowrap rounded bg-indigo-500/15 px-1.5 py-0.5 text-[10px] font-medium text-indigo-300">
                        {formatRangeLabel(item.startSeq, item.endSeq)}
                      </span>
                      <div className="flex items-center gap-1.5">
                        {item.createdAt && (
                          <span className="text-[10px] text-slate-500">
                            {formatShortTime(item.createdAt)}
                          </span>
                        )}
                        <ChevronRight className="h-3.5 w-3.5 shrink-0 text-slate-500 transition group-hover:translate-x-0.5 group-hover:text-indigo-300" />
                      </div>
                    </div>
                    <p className="mt-1.5 line-clamp-2 text-[11px] leading-snug text-slate-300">
                      {item.summary}
                    </p>
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Recent Messages */}
          {memory && memory.recentEntries.length > 0 && (
            <div className="space-y-1.5">
              <div className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-300">
                <MessageSquare className="h-3.5 w-3.5 text-sky-400" />
                <span>最近のやり取り</span>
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
                        <span
                          className={`shrink-0 whitespace-nowrap rounded px-1.5 py-0.5 text-[10px] font-medium ${
                            entry.role === "user"
                              ? "bg-sky-500/15 text-sky-300"
                              : "bg-violet-500/15 text-violet-300"
                          }`}
                        >
                          {entry.role === "user" ? "自分" : "kovin"}
                        </span>
                        <SourceBadge source={entry.source} />
                      </div>
                      <span className="shrink-0 text-[10px] text-slate-500">
                        {formatShortTime(entry.createdAt)}
                      </span>
                    </div>
                    <p className="mt-1 line-clamp-2 text-[11px] leading-snug text-slate-300">
                      {stripMarkdownPreview(entry.content)}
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
