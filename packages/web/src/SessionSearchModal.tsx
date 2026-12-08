import { useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  CornerDownLeft,
  FolderGit2,
  Loader2,
  Lock,
  Search,
  Users,
  X,
} from "lucide-react";
import { searchSessions } from "./api.ts";
import type { SessionSearchHit } from "./types.ts";

export interface SessionSearchModalProps {
  open: boolean;
  actorId: string;
  classificationLabels: Record<string, string>;
  onClose: () => void;
  onSelectSession: (sessionId: string) => void;
}

function eventKindBadge(hit: SessionSearchHit): { label: string; cls: string } {
  if (hit.matchType === "title") {
    return { label: "タイトル", cls: "border-indigo-500/30 bg-indigo-500/15 text-indigo-300" };
  }
  switch (hit.eventKind) {
    case "user":
      return { label: "ユーザー", cls: "border-sky-500/30 bg-sky-500/15 text-sky-300" };
    case "assistant":
      return { label: "応答", cls: "border-slate-700 bg-slate-800 text-slate-300" };
    case "tool_end":
      return { label: "ツール", cls: "border-amber-500/30 bg-amber-500/15 text-amber-300" };
    case "compaction":
      return { label: "要約圧縮", cls: "border-violet-500/30 bg-violet-500/15 text-violet-300" };
    case "error":
      return { label: "エラー", cls: "border-rose-500/30 bg-rose-500/15 text-rose-300" };
    case "subagent_end":
      return { label: "サブエージェント", cls: "border-teal-500/30 bg-teal-500/15 text-teal-300" };
    default:
      return { label: hit.eventKind ?? "イベント", cls: "border-slate-700 bg-slate-800 text-slate-300" };
  }
}

function formatShortDate(iso?: string): string {
  if (!iso) return "";
  try {
    return new Date(iso).toLocaleString("ja-JP", {
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return iso;
  }
}

export function SessionSearchModal({
  open,
  actorId,
  classificationLabels,
  onClose,
  onSelectSession,
}: SessionSearchModalProps) {
  const [query, setQuery] = useState("");
  const [onlyErrors, setOnlyErrors] = useState(false);
  const [hits, setHits] = useState<SessionSearchHit[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [activeIndex, setActiveIndex] = useState(0);

  const inputRef = useRef<HTMLInputElement | null>(null);
  const reqIdRef = useRef(0);

  useEffect(() => {
    if (!open) return;
    setActiveIndex(0);
    const timer = window.setTimeout(() => {
      inputRef.current?.focus();
    }, 20);
    return () => window.clearTimeout(timer);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const trimmed = query.trim();
    if (!trimmed) {
      reqIdRef.current += 1;
      setHits([]);
      setLoading(false);
      setError(null);
      setActiveIndex(0);
      return;
    }

    const myReqId = ++reqIdRef.current;
    setLoading(true);
    setError(null);

    const timer = window.setTimeout(() => {
      void searchSessions(actorId, {
        query: trimmed,
        onlyErrors,
        limit: 25,
      })
        .then((res) => {
          if (reqIdRef.current !== myReqId) return;
          setHits(res.hits);
          setActiveIndex(0);
        })
        .catch((err) => {
          if (reqIdRef.current !== myReqId) return;
          setError(err instanceof Error ? err.message : String(err));
          setHits([]);
        })
        .finally(() => {
          if (reqIdRef.current === myReqId) {
            setLoading(false);
          }
        });
    }, 180);

    return () => window.clearTimeout(timer);
  }, [open, actorId, query, onlyErrors]);

  if (!open) return null;

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      onClose();
      return;
    }
    if (hits.length === 0) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActiveIndex((prev) => (prev + 1) % hits.length);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActiveIndex((prev) => (prev - 1 + hits.length) % hits.length);
    } else if (e.key === "Enter") {
      e.preventDefault();
      const chosen = hits[activeIndex];
      if (chosen) {
        onSelectSession(chosen.sessionId);
        onClose();
      }
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/70 px-4 pt-20 backdrop-blur-xs"
      onClick={onClose}
      onKeyDown={handleKeyDown}
    >
      <div
        className="w-full max-w-2xl overflow-hidden rounded-2xl border border-slate-700/90 bg-slate-900 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Search Header */}
        <div className="flex items-center gap-2.5 border-b border-slate-800 px-4 py-3">
          {loading ? (
            <Loader2 className="h-4 w-4 shrink-0 animate-spin text-indigo-400" />
          ) : (
            <Search className="h-4 w-4 shrink-0 text-slate-400" />
          )}
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="過去セッションのメッセージ・ツールエラー・要約を横断検索..."
            className="min-w-0 flex-1 bg-transparent text-sm text-white placeholder:text-slate-500 focus:outline-none"
          />
          <button
            type="button"
            onClick={() => setOnlyErrors((v) => !v)}
            title="ツールエラー・失敗ログのみに絞る"
            className={`inline-flex shrink-0 items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-medium transition ${
              onlyErrors
                ? "border-rose-500/50 bg-rose-500/15 text-rose-200"
                : "border-slate-700 bg-slate-950 text-slate-400 hover:text-slate-200"
            }`}
          >
            <AlertTriangle className="h-3 w-3" />
            <span>エラーのみ</span>
          </button>
          <button
            type="button"
            onClick={onClose}
            aria-label="閉じる"
            className="rounded-md p-1 text-slate-400 hover:bg-slate-800 hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Results */}
        <div className="max-h-[60vh] overflow-y-auto p-2">
          {error && (
            <div className="m-2 rounded-lg border border-rose-500/40 bg-rose-950/40 px-3 py-2 text-xs text-rose-200">
              {error}
            </div>
          )}

          {!query.trim() ? (
            <div className="px-4 py-8 text-center text-xs text-slate-400">
              <p className="font-medium text-slate-300">
                閲覧権限のあるすべての過去セッションを全文検索できます
              </p>
              <p className="mt-1.5 text-[11px] text-slate-500">
                スペース区切りで AND 検索に対応（例: <code className="rounded bg-slate-800 px-1.5 py-0.5 text-slate-300">playwright timeout</code>）。情報区分・パーソナル隔離は自動で適用されます。
              </p>
            </div>
          ) : loading && hits.length === 0 ? (
            <div className="px-4 py-8 text-center text-xs text-slate-400">検索中...</div>
          ) : hits.length === 0 ? (
            <div className="px-4 py-8 text-center text-xs text-slate-400">
              「{query.trim()}」に一致するセッション履歴は見つかりませんでした。
            </div>
          ) : (
            <ul className="space-y-1">
              {hits.map((hit, idx) => {
                const badge = eventKindBadge(hit);
                const selected = idx === activeIndex;
                return (
                  <li key={`${hit.sessionId}:${hit.matchType}:${hit.eventSeq ?? idx}`}>
                    <button
                      type="button"
                      onMouseEnter={() => setActiveIndex(idx)}
                      onClick={() => {
                        onSelectSession(hit.sessionId);
                        onClose();
                      }}
                      className={`w-full rounded-xl px-3 py-2.5 text-left transition ${
                        selected
                          ? "bg-indigo-600/20 ring-1 ring-indigo-500/40"
                          : "hover:bg-slate-800/70"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex min-w-0 items-center gap-2">
                          <span className="truncate text-xs font-semibold text-white">
                            {hit.sessionTitle}
                          </span>
                          <span
                            className={`shrink-0 rounded border px-1.5 py-0.5 text-[10px] font-medium ${badge.cls}`}
                          >
                            {badge.label}
                          </span>
                        </div>
                        <span className="shrink-0 font-mono text-[10px] text-slate-500">
                          {formatShortDate(hit.eventCreatedAt ?? hit.updatedAt)}
                        </span>
                      </div>
                      <p className="mt-1 line-clamp-2 text-[11px] leading-relaxed text-slate-300">
                        {hit.snippet}
                      </p>
                      <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[10px] text-slate-500">
                        {hit.repo && (
                          <span className="inline-flex items-center gap-1 font-mono text-slate-400">
                            <FolderGit2 className="h-2.5 w-2.5 text-indigo-400" />
                            {hit.repo}
                          </span>
                        )}
                        <span className="inline-flex items-center gap-1">
                          {hit.visibility === "personal" ? (
                            <Lock className="h-2.5 w-2.5" />
                          ) : (
                            <Users className="h-2.5 w-2.5" />
                          )}
                          {classificationLabels[hit.classification] ?? hit.classification}
                        </span>
                        <span>{hit.ownerName}</span>
                      </div>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        {/* Footer Hints */}
        <div className="flex items-center justify-between border-t border-slate-800 bg-slate-950/60 px-4 py-2 text-[10px] text-slate-500">
          <div className="flex items-center gap-3">
            <span className="inline-flex items-center gap-1">
              <kbd className="rounded border border-slate-700 bg-slate-900 px-1 font-mono text-slate-300">↑↓</kbd>
              選択
            </span>
            <span className="inline-flex items-center gap-1">
              <CornerDownLeft className="h-3 w-3" />
              開く
            </span>
            <span className="inline-flex items-center gap-1">
              <kbd className="rounded border border-slate-700 bg-slate-900 px-1 font-mono text-slate-300">Esc</kbd>
              閉じる
            </span>
          </div>
          {hits.length > 0 && <span>{hits.length} 件ヒット</span>}
        </div>
      </div>
    </div>
  );
}
