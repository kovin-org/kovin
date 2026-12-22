import { useCallback, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  Check,
  CheckCircle2,
  ChevronDown,
  Clock,
  ExternalLink,
  Flame,
  Loader2,
  Play,
  RefreshCw,
  Sparkles,
} from "lucide-react";
import {
  delegatePersonalTask,
  fetchPersonalTasks,
  updatePersonalTaskBucket,
} from "./api.ts";
import type {
  DelegatedChildSummary,
  PersonalTaskBucket,
  PersonalTaskRecord,
} from "./types.ts";

interface MySessionTasksPanelProps {
  actorId: string;
  sessionId: string;
  tasks: PersonalTaskRecord[];
  delegatedChildren?: DelegatedChildSummary[];
  onTasksChange: (next: PersonalTaskRecord[]) => void;
  onOpenSession: (sessionId: string) => void;
  onDelegated?: () => void;
  onError?: (message: string) => void;
}

const BUCKET_META: Record<
  PersonalTaskBucket,
  {
    label: string;
    headerCls: string;
    badgeCls: string;
    cardCls: string;
    checkCls: string;
  }
> = {
  important: {
    label: "重要",
    headerCls: "text-rose-300",
    badgeCls: "bg-rose-500/20 text-rose-200",
    cardCls: "border-rose-500/25 bg-slate-950/75 hover:border-rose-500/40",
    checkCls: "border-rose-400/60 hover:border-rose-300 hover:bg-rose-500/15",
  },
  recommended: {
    label: "推奨",
    headerCls: "text-violet-300",
    badgeCls: "bg-violet-500/20 text-violet-200",
    cardCls: "border-slate-800/90 bg-slate-950/70 hover:border-violet-500/40",
    checkCls: "border-violet-400/50 hover:border-violet-300 hover:bg-violet-500/15",
  },
  later: {
    label: "後回し可",
    headerCls: "text-slate-400",
    badgeCls: "bg-slate-800 text-slate-300",
    cardCls: "border-slate-800/70 bg-slate-950/50 hover:border-slate-700",
    checkCls: "border-slate-600 hover:border-slate-400 hover:bg-slate-800",
  },
  done: {
    label: "完了",
    headerCls: "text-emerald-300",
    badgeCls: "bg-emerald-500/15 text-emerald-300",
    cardCls: "border-slate-800/60 bg-slate-950/40 opacity-75",
    checkCls: "border-emerald-500/60 bg-emerald-500/20 text-emerald-300 hover:bg-emerald-500/30",
  },
};

function isSafeLinkUrl(url?: string): boolean {
  if (!url) return false;
  const trimmed = url.trim();
  if (trimmed.startsWith("/")) return true;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

function BucketIcon({ bucket }: { bucket: PersonalTaskBucket }) {
  if (bucket === "important") {
    return <Flame className="h-3.5 w-3.5 shrink-0 text-rose-400" />;
  }
  if (bucket === "recommended") {
    return <Sparkles className="h-3.5 w-3.5 shrink-0 text-violet-400" />;
  }
  if (bucket === "later") {
    return <Clock className="h-3.5 w-3.5 shrink-0 text-slate-400" />;
  }
  return <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-400" />;
}

export function MySessionTasksPanel({
  actorId,
  sessionId,
  tasks,
  delegatedChildren,
  onTasksChange,
  onOpenSession,
  onDelegated,
  onError,
}: MySessionTasksPanelProps) {
  const [refreshing, setRefreshing] = useState(false);
  const [togglingIds, setTogglingIds] = useState<Record<string, boolean>>({});
  const [delegatingIds, setDelegatingIds] = useState<Record<string, boolean>>({});

  const onTasksChangeRef = useRef(onTasksChange);
  onTasksChangeRef.current = onTasksChange;
  const onOpenSessionRef = useRef(onOpenSession);
  onOpenSessionRef.current = onOpenSession;
  const onDelegatedRef = useRef(onDelegated);
  onDelegatedRef.current = onDelegated;
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;

  const childMap = useMemo(() => {
    const map = new Map<string, DelegatedChildSummary>();
    for (const c of delegatedChildren ?? []) {
      map.set(c.id, c);
    }
    return map;
  }, [delegatedChildren]);

  const grouped = useMemo(() => {
    const byBucket: Record<PersonalTaskBucket, PersonalTaskRecord[]> = {
      important: [],
      recommended: [],
      later: [],
      done: [],
    };
    for (const t of tasks) {
      byBucket[t.bucket]?.push(t);
    }
    return byBucket;
  }, [tasks]);

  const openCount =
    grouped.important.length + grouped.recommended.length + grouped.later.length;

  const handleRefresh = useCallback(async () => {
    setRefreshing(true);
    try {
      const res = await fetchPersonalTasks(actorId, sessionId);
      onTasksChangeRef.current(res.tasks);
    } catch (err) {
      onErrorRef.current?.(err instanceof Error ? err.message : String(err));
    } finally {
      setRefreshing(false);
    }
  }, [actorId, sessionId]);

  const handleToggleDone = useCallback(
    async (task: PersonalTaskRecord) => {
      const nextBucket: PersonalTaskBucket = task.bucket === "done" ? "recommended" : "done";
      setTogglingIds((prev) => ({ ...prev, [task.id]: true }));
      try {
        const res = await updatePersonalTaskBucket(actorId, sessionId, task.id, nextBucket);
        const listRes = await fetchPersonalTasks(actorId, sessionId).catch(() => null);
        if (listRes) {
          onTasksChangeRef.current(listRes.tasks);
        } else {
          onTasksChangeRef.current(
            tasks.map((item) => (item.id === task.id ? res.task : item)),
          );
        }
      } catch (err) {
        onErrorRef.current?.(err instanceof Error ? err.message : String(err));
      } finally {
        setTogglingIds((prev) => {
          const next = { ...prev };
          delete next[task.id];
          return next;
        });
      }
    },
    [actorId, sessionId, tasks],
  );

  const handleDelegate = useCallback(
    async (task: PersonalTaskRecord) => {
      setDelegatingIds((prev) => ({ ...prev, [task.id]: true }));
      try {
        const res = await delegatePersonalTask(actorId, sessionId, task.id);
        onTasksChangeRef.current(
          tasks.map((item) => (item.id === task.id ? res.task : item)),
        );
        onDelegatedRef.current?.();
      } catch (err) {
        onErrorRef.current?.(err instanceof Error ? err.message : String(err));
      } finally {
        setDelegatingIds((prev) => {
          const next = { ...prev };
          delete next[task.id];
          return next;
        });
      }
    },
    [actorId, sessionId, tasks],
  );

  const renderTaskCard = (task: PersonalTaskRecord) => {
    const meta = BUCKET_META[task.bucket];
    const isDone = task.bucket === "done";
    const isToggling = Boolean(togglingIds[task.id]);
    const isDelegating = Boolean(delegatingIds[task.id]);
    const linkedChild = task.linkedSessionId ? childMap.get(task.linkedSessionId) : undefined;
    const isLinkedRunning = linkedChild?.status === "running";
    const isLinkedFailed = linkedChild?.status === "failed";
    const safeUrl = isSafeLinkUrl(task.url) ? task.url : undefined;

    return (
      <div
        key={task.id}
        className={`rounded-xl border p-2.5 transition ${meta.cardCls}`}
      >
        <div className="flex items-start gap-2">
          <button
            type="button"
            disabled={isToggling}
            onClick={() => void handleToggleDone(task)}
            title={isDone ? "未完了に戻す" : "完了にする"}
            aria-label={isDone ? `「${task.title}」を未完了に戻す` : `「${task.title}」を完了にする`}
            className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border transition disabled:opacity-50 ${meta.checkCls}`}
          >
            {isToggling ? (
              <Loader2 className="h-2.5 w-2.5 animate-spin text-slate-300" />
            ) : isDone ? (
              <Check className="h-2.5 w-2.5" />
            ) : null}
          </button>

          <div className="min-w-0 flex-1">
            <div
              className={`text-xs leading-snug font-medium ${
                isDone ? "text-slate-400 line-through" : "text-slate-100"
              }`}
            >
              {task.title}
            </div>

            {task.reason && (
              <p className="mt-1 line-clamp-2 text-[11px] leading-relaxed text-slate-400">
                {task.reason}
              </p>
            )}

            <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
              {task.repo && (
                <span className="max-w-full truncate rounded border border-slate-800 bg-slate-900 px-1.5 py-0.5 font-mono text-[10px] text-slate-300">
                  {task.repo}
                </span>
              )}

              {safeUrl && (
                <a
                  href={safeUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex shrink-0 items-center gap-0.5 whitespace-nowrap rounded border border-slate-800 bg-slate-900 px-1.5 py-0.5 text-[10px] text-sky-300 hover:border-sky-500/40 hover:text-sky-200"
                >
                  <ExternalLink className="h-2.5 w-2.5 shrink-0" />
                  <span>開く</span>
                </a>
              )}

              {task.linkedSessionId && (
                <button
                  type="button"
                  onClick={() => onOpenSessionRef.current(task.linkedSessionId!)}
                  className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded border px-1.5 py-0.5 text-[10px] font-medium transition ${
                    isLinkedRunning
                      ? "border-sky-500/40 bg-sky-500/15 text-sky-200 hover:bg-sky-500/25"
                      : isLinkedFailed
                        ? "border-rose-500/40 bg-rose-500/15 text-rose-200 hover:bg-rose-500/25"
                        : "border-violet-500/35 bg-violet-500/10 text-violet-200 hover:bg-violet-500/20"
                  }`}
                >
                  {isLinkedRunning ? (
                    <>
                      <span className="inline-block h-1.5 w-1.5 animate-pulse rounded-full bg-sky-400" />
                      <span>裏で実行中</span>
                    </>
                  ) : isLinkedFailed ? (
                    <>
                      <AlertCircle className="h-2.5 w-2.5 shrink-0" />
                      <span>エラーを確認</span>
                    </>
                  ) : (
                    <span>作業を見る</span>
                  )}
                </button>
              )}

              {!isDone && !isLinkedRunning && (
                <button
                  type="button"
                  disabled={isDelegating}
                  onClick={() => void handleDelegate(task)}
                  title="このタスクをバックグラウンド作業として自動で進める"
                  className="ml-auto inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-violet-500/40 bg-violet-500/10 px-2 py-0.5 text-[10px] font-medium text-violet-200 transition hover:bg-violet-500/20 disabled:opacity-50"
                >
                  {isDelegating ? (
                    <Loader2 className="h-2.5 w-2.5 animate-spin" />
                  ) : (
                    <Play className="h-2.5 w-2.5" />
                  )}
                  <span>{isDelegating ? "開始中..." : "裏で任せる"}</span>
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    );
  };

  return (
    <div className="space-y-3 text-xs">
      {/* Compact Header */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <span className="font-semibold text-slate-200">タスク</span>
          <span className="shrink-0 whitespace-nowrap text-[11px] text-slate-500">
            (未完了 {openCount}件)
          </span>
        </div>
        <button
          type="button"
          onClick={() => void handleRefresh()}
          disabled={refreshing}
          title="タスクを最新化"
          aria-label="タスクを最新化"
          className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-slate-800 bg-slate-900 px-2 py-0.5 text-[11px] text-slate-400 transition hover:border-slate-700 hover:text-white disabled:opacity-50"
        >
          <RefreshCw className={`h-3 w-3 ${refreshing ? "animate-spin" : ""}`} />
          更新
        </button>
      </div>

      {tasks.length === 0 ? (
        <div className="rounded-xl border border-dashed border-slate-800 bg-slate-950/40 px-3 py-5 text-center text-[11px] leading-relaxed text-slate-500">
          まだタスクはありません。
          <br />
          会話でやり残しを伝えたり、定期チェックを実行すると
          <br />
          「重要 / 推奨 / 後回し可 / 完了」に自動で仕分けされます。
        </div>
      ) : (
        <div className="space-y-3.5">
          {(["important", "recommended", "later"] as const).map((bucket) => {
            const list = grouped[bucket];
            if (list.length === 0) return null;
            const meta = BUCKET_META[bucket];
            return (
              <section key={bucket} className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <div className={`flex items-center gap-1.5 text-[11px] font-semibold ${meta.headerCls}`}>
                    <BucketIcon bucket={bucket} />
                    <span>{meta.label}</span>
                  </div>
                  <span
                    className={`shrink-0 whitespace-nowrap rounded-full px-1.5 py-0.5 font-mono text-[10px] ${meta.badgeCls}`}
                  >
                    {list.length}
                  </span>
                </div>
                <div className="space-y-1.5">{list.map(renderTaskCard)}</div>
              </section>
            );
          })}

          {grouped.done.length > 0 && (
            <details
              open={openCount === 0}
              className="group rounded-xl border border-slate-800/80 bg-slate-950/40"
            >
              <summary className="flex cursor-pointer list-none items-center justify-between gap-2 px-3 py-2 text-[11px] font-semibold text-emerald-300 select-none hover:text-emerald-200">
                <span className="inline-flex items-center gap-1.5">
                  <BucketIcon bucket="done" />
                  <span>完了</span>
                  <span className="rounded-full bg-emerald-500/15 px-1.5 py-0.5 font-mono text-[10px] text-emerald-300">
                    {grouped.done.length}
                  </span>
                </span>
                <ChevronDown className="h-3.5 w-3.5 text-slate-400 transition group-open:rotate-180" />
              </summary>
              <div className="space-y-1.5 border-t border-slate-800/70 p-2">
                {grouped.done.map(renderTaskCard)}
              </div>
            </details>
          )}

          <p className="text-[10px] leading-relaxed text-slate-500">
            追加・優先度変更・整理はチャットでそのまま伝えられます。
          </p>
        </div>
      )}
    </div>
  );
}
