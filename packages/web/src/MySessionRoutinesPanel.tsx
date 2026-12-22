import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  createDefaultScheduleDraft,
  formatCronHumanJa,
  formatJobScheduleLabelJa,
  parseCronToScheduleDraft,
  type ScheduleDraft,
} from "@kovin/core/cron";
import {
  AlertTriangle,
  Bell,
  BellOff,
  CalendarClock,
  CheckCircle2,
  ChevronDown,
  Clock,
  Infinity as InfinityIcon,
  Pause,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import {
  createScheduledJob,
  deleteScheduledJob,
  fetchScheduledJobs,
  runScheduledJobNow,
  updateScheduledJob,
} from "./api.ts";
import {
  COMMON_TIMEZONES,
  ScheduleBuilder,
  evaluateScheduleDraft,
  formatCompactDateTime,
  formatScheduleDateTime,
} from "./ScheduleBuilder.tsx";
import { SlashSkillMenu, getSlashSkillCandidates } from "./SkillWidgets.tsx";
import type { KovinMeta, ScheduledJobRecord } from "./types.ts";

interface MyRoutineTemplate {
  id: string;
  label: string;
  description: string;
  name: string;
  cronExpr: string;
  notifySlackDm: boolean;
  silentWhenNoAction: boolean;
  prompt: string;
}

const MY_ROUTINE_TEMPLATES: readonly MyRoutineTemplate[] = [
  {
    id: "morning-briefing",
    label: "朝のブリーフィング",
    description: "未対応 PR・やり残し・今日の優先事項を毎朝まとめます",
    name: "朝のブリーフィング",
    cronExpr: "30 8 * * 1-5",
    notifySlackDm: true,
    silentWhenNoAction: false,
    prompt: [
      "今朝のブリーフィングを作成してください。",
      "- 最近の記憶から、やり残しタスクや保留事項を整理する",
      "- 関係する PR・レビュー依頼・CI 失敗を確認する",
      "- 見つかった対応事項を「重要 / 推奨 / 後回し可 / 完了」に仕分けてタスクボードを最新化する",
      "- 優先事項トップ 3 と、先回りして着手できそうな作業候補をボタン付きで提案する",
    ].join("\n"),
  },
  {
    id: "proactive-check",
    label: "重要事項の定期チェック",
    description: "CI 失敗や急ぎの依頼があるときだけ静かに通知します",
    name: "重要事項の定期チェック",
    cronExpr: "0 9-19 * * 1-5",
    notifySlackDm: true,
    silentWhenNoAction: true,
    prompt: [
      "いま確認すべき重要な異常や急ぎの依頼がないか確認してください。",
      "- 進行中タスクや関係リポジトリの CI 失敗・新規レビュー依頼を確認する",
      "- 対応が必要なものがある場合のみ、原因と対応案を整理して承認ボタン付きで提案する",
      "- 特にお知らせすべきことがなければ通知をスキップする",
    ].join("\n"),
  },
];

export interface MySessionRoutinesPanelProps {
  actorId: string;
  meta: KovinMeta;
  jobs: ScheduledJobRecord[];
  onJobsChanged: (myJobs: ScheduledJobRecord[]) => void;
  onRunTriggered?: () => void;
}

export function MySessionRoutinesPanel({
  actorId,
  meta,
  jobs,
  onJobsChanged,
  onRunTriggered,
}: MySessionRoutinesPanelProps) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busyJobId, setBusyJobId] = useState<string | null>(null);

  // Modal state
  const [formOpen, setFormOpen] = useState(false);
  const [editingJobId, setEditingJobId] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [scheduleDraft, setScheduleDraft] = useState<ScheduleDraft>(() =>
    parseCronToScheduleDraft("30 8 * * 1-5"),
  );
  const [timezone, setTimezone] = useState("Asia/Tokyo");
  const [enabled, setEnabled] = useState(true);
  const [notifySlackDm, setNotifySlackDm] = useState(true);
  const [silentWhenNoAction, setSilentWhenNoAction] = useState(false);
  const [prompt, setPrompt] = useState("");
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [slashIdx, setSlashIdx] = useState(0);
  const [slashDismissed, setSlashDismissed] = useState(false);
  const promptRef = useRef<HTMLTextAreaElement | null>(null);

  const allowedClassifications = useMemo(
    () => meta.classifications.filter((c) => meta.actor.classifications.includes(c.id)),
    [meta.classifications, meta.actor.classifications],
  );
  const defaultCls =
    allowedClassifications[allowedClassifications.length - 1]?.id ??
    meta.actor.classifications[0] ??
    "partner";
  const [classification, setClassification] = useState(defaultCls);

  const clsLabelMap = useMemo(
    () => new Map(meta.classifications.map((c) => [c.id, c.label])),
    [meta.classifications],
  );
  const onJobsChangedRef = useRef(onJobsChanged);
  onJobsChangedRef.current = onJobsChanged;
  const onRunTriggeredRef = useRef(onRunTriggered);
  onRunTriggeredRef.current = onRunTriggered;

  const routineSlash = useMemo(
    () => getSlashSkillCandidates(meta.skills, prompt),
    [meta.skills, prompt],
  );
  useEffect(() => {
    setSlashIdx(0);
    setSlashDismissed(false);
  }, [prompt]);

  const schedulePreview = useMemo(
    () =>
      evaluateScheduleDraft(scheduleDraft, timezone, {
        allowPastOnce: Boolean(editingJobId && !enabled),
      }),
    [scheduleDraft, timezone, editingJobId, enabled],
  );

  const loadMyJobs = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetchScheduledJobs(actorId, { targetMode: "optchat" });
      onJobsChangedRef.current(res.jobs);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [actorId]);

  useEffect(() => {
    void loadMyJobs();
  }, [loadMyJobs]);

  useEffect(() => {
    if (!formOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (routineSlash.active && !slashDismissed && routineSlash.items.length > 0) {
          setSlashDismissed(true);
          return;
        }
        setFormOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [formOpen, routineSlash.active, routineSlash.items.length, slashDismissed]);

  const openCreateForm = () => {
    setEditingJobId(null);
    setName("");
    setScheduleDraft(parseCronToScheduleDraft("30 8 * * 1-5"));
    setTimezone("Asia/Tokyo");
    setEnabled(true);
    setNotifySlackDm(true);
    setSilentWhenNoAction(false);
    setClassification(defaultCls);
    setPrompt("");
    setFormError(null);
    setFormOpen(true);
    setTimeout(() => promptRef.current?.focus(), 30);
  };

  const applyTemplate = (tpl: MyRoutineTemplate) => {
    setEditingJobId(null);
    setName(tpl.name);
    setScheduleDraft(parseCronToScheduleDraft(tpl.cronExpr));
    setTimezone("Asia/Tokyo");
    setEnabled(true);
    setNotifySlackDm(tpl.notifySlackDm);
    setSilentWhenNoAction(tpl.silentWhenNoAction);
    setClassification(defaultCls);
    setPrompt(tpl.prompt);
    setFormError(null);
    setFormOpen(true);
    setTimeout(() => promptRef.current?.focus(), 30);
  };

  const openEditForm = (job: ScheduledJobRecord) => {
    setEditingJobId(job.id);
    setName(job.name);
    setScheduleDraft(
      job.scheduleKind === "once"
        ? {
            ...createDefaultScheduleDraft(),
            kind: "once",
            onceRunAt: job.runAt ?? new Date(Date.now() + 60 * 60_000).toISOString(),
          }
        : parseCronToScheduleDraft(job.cronExpr),
    );
    setTimezone(job.timezone || "Asia/Tokyo");
    setEnabled(job.enabled);
    setNotifySlackDm(Boolean(job.notifySlackDm));
    setSilentWhenNoAction(Boolean(job.silentWhenNoAction));
    setClassification(job.classification);
    setPrompt(job.prompt);
    setFormError(null);
    setFormOpen(true);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!prompt.trim() || !schedulePreview.ok) return;
    setSaving(true);
    setFormError(null);
    try {
      if (editingJobId) {
        await updateScheduledJob(actorId, editingJobId, {
          name: name.trim(),
          scheduleKind: schedulePreview.scheduleKind,
          ...(schedulePreview.scheduleKind === "once"
            ? { runAt: schedulePreview.runAt }
            : { cronExpr: schedulePreview.cronExpr }),
          timezone: timezone.trim() || "Asia/Tokyo",
          enabled,
          targetMode: "optchat",
          notifySlackDm,
          silentWhenNoAction,
          visibility: "personal",
          classification,
          prompt: prompt.trim(),
        });
      } else {
        await createScheduledJob(actorId, {
          name: name.trim() || undefined,
          scheduleKind: schedulePreview.scheduleKind,
          ...(schedulePreview.scheduleKind === "once"
            ? { runAt: schedulePreview.runAt }
            : { cronExpr: schedulePreview.cronExpr }),
          timezone: timezone.trim() || "Asia/Tokyo",
          enabled: true,
          targetMode: "optchat",
          notifySlackDm,
          silentWhenNoAction,
          visibility: "personal",
          classification,
          prompt: prompt.trim(),
        });
      }
      setFormOpen(false);
      await loadMyJobs();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const handleToggleEnabled = async (job: ScheduledJobRecord) => {
    setBusyJobId(job.id);
    setError(null);
    try {
      await updateScheduledJob(actorId, job.id, { enabled: !job.enabled });
      await loadMyJobs();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyJobId(null);
    }
  };

  const handleRunNow = async (job: ScheduledJobRecord) => {
    setBusyJobId(job.id);
    setError(null);
    try {
      await runScheduledJobNow(actorId, job.id);
      await loadMyJobs();
      onRunTriggeredRef.current?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyJobId(null);
    }
  };

  const handleDelete = async (job: ScheduledJobRecord) => {
    if (!window.confirm(`定期チェック「${job.name}」を削除しますか？`)) {
      return;
    }
    setBusyJobId(job.id);
    setError(null);
    try {
      await deleteScheduledJob(actorId, job.id);
      await loadMyJobs();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyJobId(null);
    }
  };

  const enabledCount = jobs.filter((j) => j.enabled).length;
  const advancedSummary = useMemo(() => {
    const parts: string[] = [];
    if (allowedClassifications.length > 1) {
      parts.push(clsLabelMap.get(classification) ?? classification);
    }
    if (timezone && timezone !== "Asia/Tokyo") {
      parts.push(timezone);
    }
    if (editingJobId && !enabled) {
      parts.push("一時停止中");
    }
    return parts.length > 0 ? parts.join(" · ") : "既定のまま";
  }, [allowedClassifications.length, clsLabelMap, classification, timezone, editingJobId, enabled]);

  return (
    <div className="space-y-3">
      {/* Compact Header */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <span className="font-semibold text-slate-200">定期チェック</span>
          <span className="shrink-0 whitespace-nowrap text-[11px] text-slate-500">
            ({enabledCount}/{jobs.length})
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            onClick={() => void loadMyJobs()}
            disabled={loading}
            title="再読み込み"
            aria-label="定期チェックを再読み込み"
            className="rounded-md border border-slate-800 bg-slate-900 p-1 text-slate-400 hover:border-slate-700 hover:text-white disabled:opacity-40"
          >
            <RefreshCw className={`h-3 w-3 ${loading ? "animate-spin" : ""}`} />
          </button>
          <button
            type="button"
            onClick={openCreateForm}
            className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md bg-violet-600 px-2 py-1 text-[11px] font-medium text-white hover:bg-violet-500"
          >
            <Plus className="h-3 w-3" />
            追加
          </button>
        </div>
      </div>

      {error && (
        <div className="flex items-start gap-1.5 rounded-lg border border-rose-500/40 bg-rose-950/40 px-2.5 py-2 text-[11px] text-rose-200">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-400" />
          <span>{error}</span>
        </div>
      )}

      {/* List or Empty Quick-Start */}
      {jobs.length === 0 ? (
        <div className="space-y-2.5 rounded-xl border border-dashed border-slate-800 bg-slate-950/50 p-3">
          <p className="text-[11px] leading-relaxed text-slate-400">
            決まった時間に記憶を踏まえて報告・リマインドします。チャットで「毎朝8:30に〜」「30分後に〜確認して」と直接頼むこともできます。
          </p>
          <div className="space-y-1.5">
            {MY_ROUTINE_TEMPLATES.map((tpl) => (
              <button
                key={tpl.id}
                type="button"
                onClick={() => applyTemplate(tpl)}
                className="w-full rounded-lg border border-slate-800 bg-slate-900/70 p-2.5 text-left transition hover:border-violet-500/50 hover:bg-slate-900"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium text-slate-100">{tpl.label}</span>
                  <span className="shrink-0 whitespace-nowrap text-[10px] text-sky-300">
                    {formatCronHumanJa(tpl.cronExpr)}
                  </span>
                </div>
                <p className="mt-1 text-[10px] leading-relaxed text-slate-400">
                  {tpl.description}
                </p>
              </button>
            ))}
          </div>
          <button
            type="button"
            onClick={openCreateForm}
            className="w-full rounded-lg border border-slate-800 bg-slate-900 px-3 py-1.5 text-[11px] font-medium text-slate-300 hover:border-slate-700 hover:text-white"
          >
            自分で作成する
          </button>
        </div>
      ) : (
        <div className="space-y-2.5">
          {jobs.map((job) => {
            const isBusy = busyJobId === job.id;
            const latestRun = job.recentRuns?.[0];
            const isOnce = job.scheduleKind === "once";
            const isCompletedOnce = isOnce && !job.enabled && Boolean(job.lastRunAt);
            return (
              <div
                key={job.id}
                className={`rounded-xl border p-3 transition ${
                  job.enabled
                    ? "border-violet-500/25 bg-slate-950/70"
                    : "border-slate-800/70 bg-slate-950/40 opacity-70"
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="truncate font-semibold text-slate-100">{job.name}</span>
                      {isCompletedOnce ? (
                        <span className="shrink-0 whitespace-nowrap rounded-full border border-emerald-500/30 bg-emerald-500/10 px-1.5 py-0.5 text-[9px] text-emerald-300">
                          完了
                        </span>
                      ) : !job.enabled ? (
                        <span className="shrink-0 whitespace-nowrap rounded-full border border-slate-700 bg-slate-800 px-1.5 py-0.5 text-[9px] text-slate-400">
                          停止中
                        </span>
                      ) : null}
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-1.5">
                      <span
                        title={
                          isOnce
                            ? `${job.runAt ?? ""} (${job.timezone})`
                            : `${job.cronExpr} (${job.timezone})`
                        }
                        className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded border px-1.5 py-0.5 text-[10px] ${
                          isOnce
                            ? "border-amber-500/30 bg-amber-500/10 text-amber-200"
                            : "border-sky-500/30 bg-sky-500/10 text-sky-300"
                        }`}
                      >
                        <CalendarClock className="h-2.5 w-2.5 shrink-0" />
                        {formatJobScheduleLabelJa(job)}
                      </span>
                      {job.notifySlackDm && (
                        <span className="inline-flex shrink-0 items-center gap-0.5 whitespace-nowrap rounded border border-emerald-500/30 bg-emerald-500/10 px-1.5 py-0.5 text-[10px] text-emerald-300">
                          <Bell className="h-2.5 w-2.5 shrink-0" />
                          Slack DM
                        </span>
                      )}
                      {job.silentWhenNoAction && (
                        <span className="inline-flex shrink-0 items-center gap-0.5 whitespace-nowrap rounded border border-slate-700 bg-slate-800/80 px-1.5 py-0.5 text-[10px] text-slate-300">
                          <BellOff className="h-2.5 w-2.5 shrink-0" />
                          要対応時のみ
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="flex shrink-0 items-center gap-1">
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => void handleRunNow(job)}
                      title="今すぐマイセッションで実行"
                      aria-label={`${job.name} を今すぐ実行`}
                      className="rounded-md border border-emerald-500/40 bg-emerald-500/10 p-1 text-emerald-300 hover:bg-emerald-500/20 disabled:opacity-40"
                    >
                      <Play className="h-3 w-3" />
                    </button>
                    {!isCompletedOnce && (
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void handleToggleEnabled(job)}
                        title={job.enabled ? "一時停止" : "再開"}
                        aria-label={job.enabled ? `${job.name} を一時停止` : `${job.name} を再開`}
                        className="rounded-md border border-slate-800 bg-slate-900 p-1 text-slate-400 hover:border-slate-700 hover:text-white disabled:opacity-40"
                      >
                        {job.enabled ? <Pause className="h-3 w-3" /> : <RotateCcw className="h-3 w-3" />}
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => openEditForm(job)}
                      title="編集"
                      aria-label={`${job.name} を編集`}
                      className="rounded-md border border-slate-800 bg-slate-900 p-1 text-slate-400 hover:text-white disabled:opacity-40"
                    >
                      <Pencil className="h-3 w-3" />
                    </button>
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => void handleDelete(job)}
                      title="削除"
                      aria-label={`${job.name} を削除`}
                      className="rounded-md border border-slate-800 bg-slate-900 p-1 text-slate-400 hover:border-rose-500/40 hover:text-rose-300 disabled:opacity-40"
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  </div>
                </div>

                <p className="mt-2 line-clamp-2 text-[11px] leading-relaxed text-slate-400">
                  {job.prompt}
                </p>

                <div className="mt-2 flex flex-wrap items-center justify-between gap-1.5 border-t border-slate-800/70 pt-1.5 text-[10px] text-slate-500">
                  <span>
                    {isCompletedOnce ? (
                      <span className="text-emerald-300/90">実行済み</span>
                    ) : (
                      <>
                        次回:{" "}
                        <span className="font-mono text-slate-300">
                          {job.enabled ? formatScheduleDateTime(job.nextRunAt, job.timezone) : "停止中"}
                        </span>
                      </>
                    )}
                  </span>
                  {latestRun && (
                    <span className="inline-flex items-center gap-1">
                      {latestRun.status === "failed" ? (
                        <AlertTriangle className="h-2.5 w-2.5 text-rose-400" />
                      ) : latestRun.status === "started" ? (
                        <Clock className="h-2.5 w-2.5 text-sky-400" />
                      ) : latestRun.status === "skipped_silent" ? (
                        <BellOff className="h-2.5 w-2.5 text-slate-500" />
                      ) : (
                        <CheckCircle2 className="h-2.5 w-2.5 text-emerald-400" />
                      )}
                      <span className="font-mono">{formatCompactDateTime(latestRun.createdAt)}</span>
                      {latestRun.status === "skipped_silent" && <span>対応事項なし</span>}
                      {latestRun.status === "started" && <span>実行中</span>}
                    </span>
                  )}
                </div>

                {job.lastError && (
                  <div className="mt-1.5 rounded border border-rose-500/30 bg-rose-950/40 px-2 py-1 font-mono text-[10px] text-rose-200">
                    {job.lastError}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* My Session Routine Create / Edit Modal */}
      {formOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="my-routine-modal-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 p-4 backdrop-blur-xs"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) {
              setFormOpen(false);
            }
          }}
        >
          <form
            onSubmit={handleSave}
            className="flex max-h-[90vh] w-full max-w-xl flex-col overflow-hidden rounded-2xl border border-slate-700/90 bg-slate-900 shadow-2xl"
          >
            {/* Header */}
            <div className="flex shrink-0 items-center justify-between border-b border-slate-800 px-5 py-3.5">
              <div className="flex items-center gap-2">
                <InfinityIcon className="h-4 w-4 text-violet-400" />
                <h2 id="my-routine-modal-title" className="text-sm font-semibold text-white">
                  {editingJobId ? "定期チェックを編集" : "マイセッションの定期チェックを追加"}
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setFormOpen(false)}
                aria-label="閉じる"
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-800 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {/* Body */}
            <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4 text-xs">
              {formError && (
                <div className="flex items-start gap-2 rounded-xl border border-rose-500/40 bg-rose-950/40 px-3 py-2 text-rose-200">
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-400" />
                  <span>{formError}</span>
                </div>
              )}

              {!editingJobId && (
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="inline-flex items-center gap-1 text-[11px] text-slate-500">
                    <Sparkles className="h-3 w-3 text-violet-400" />
                    ひな形:
                  </span>
                  {MY_ROUTINE_TEMPLATES.map((tpl) => (
                    <button
                      key={tpl.id}
                      type="button"
                      onClick={() => applyTemplate(tpl)}
                      title={tpl.description}
                      className={`rounded-lg border px-2.5 py-1 text-[11px] transition ${
                        name === tpl.name && prompt.trim() === tpl.prompt.trim()
                          ? "border-violet-400/60 bg-violet-500/20 text-violet-100"
                          : "border-slate-800 bg-slate-950/70 text-slate-300 hover:border-slate-600 hover:text-white"
                      }`}
                    >
                      {tpl.label}
                    </button>
                  ))}
                </div>
              )}

              {/* Prompt One-Box + Notification Toggles */}
              <div>
                <div className="mb-1.5 flex items-center justify-between gap-2">
                  <label
                    htmlFor="my-routine-prompt-input"
                    className="text-[11px] font-medium text-slate-300"
                  >
                    何をしてほしいか
                  </label>
                  <span className="text-[10px] text-slate-500">
                    先頭に <code className="text-slate-400">/</code> でコマンド補完
                  </span>
                </div>

                <div className="relative rounded-xl border border-slate-700/90 bg-slate-950/90 transition focus-within:border-violet-500/80">
                  {routineSlash.active && !slashDismissed && routineSlash.items.length > 0 && (
                    <SlashSkillMenu
                      items={routineSlash.items}
                      activeIndex={slashIdx}
                      onHoverIndex={setSlashIdx}
                      onSelect={(sk) => {
                        setPrompt(`/${sk.slug} `);
                        setSlashDismissed(true);
                        promptRef.current?.focus();
                      }}
                    />
                  )}
                  <textarea
                    id="my-routine-prompt-input"
                    ref={promptRef}
                    rows={4}
                    required
                    value={prompt}
                    onChange={(e) => setPrompt(e.target.value)}
                    onKeyDown={(e) => {
                      const menuVisible =
                        routineSlash.active && !slashDismissed && routineSlash.items.length > 0;
                      if (!menuVisible) return;
                      if (e.key === "ArrowDown") {
                        e.preventDefault();
                        setSlashIdx((prev) => (prev + 1) % routineSlash.items.length);
                      } else if (e.key === "ArrowUp") {
                        e.preventDefault();
                        setSlashIdx(
                          (prev) =>
                            (prev - 1 + routineSlash.items.length) % routineSlash.items.length,
                        );
                      } else if (e.key === "Escape") {
                        e.preventDefault();
                        setSlashDismissed(true);
                      } else if (e.key === "Tab" || (e.key === "Enter" && !e.shiftKey)) {
                        e.preventDefault();
                        const chosen = routineSlash.items[slashIdx] ?? routineSlash.items[0];
                        if (chosen) {
                          setPrompt(`/${chosen.slug} `);
                          setSlashDismissed(true);
                        }
                      }
                    }}
                    placeholder="例: 毎朝、未対応の PR・CI 失敗・昨日のやり残しを整理して優先トップ3を教えて。"
                    className="w-full resize-y rounded-t-xl bg-transparent px-3.5 pt-3 pb-2 text-xs leading-relaxed text-white placeholder:text-slate-500 focus:outline-none"
                  />

                  <div className="flex flex-wrap items-center gap-1.5 rounded-b-xl border-t border-slate-800/80 bg-slate-900/50 px-2.5 py-2">
                    <button
                      type="button"
                      aria-pressed={notifySlackDm}
                      onClick={() => setNotifySlackDm((v) => !v)}
                      className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border px-2.5 py-1 text-[11px] transition ${
                        notifySlackDm
                          ? "border-emerald-500/45 bg-emerald-500/15 text-emerald-200"
                          : "border-slate-800 bg-slate-950 text-slate-400 hover:text-slate-200"
                      }`}
                    >
                      <Bell className="h-3 w-3 shrink-0" />
                      <span>Slack DM にも通知</span>
                    </button>
                    <button
                      type="button"
                      aria-pressed={silentWhenNoAction}
                      onClick={() => setSilentWhenNoAction((v) => !v)}
                      className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border px-2.5 py-1 text-[11px] transition ${
                        silentWhenNoAction
                          ? "border-violet-500/45 bg-violet-500/15 text-violet-200"
                          : "border-slate-800 bg-slate-950 text-slate-400 hover:text-slate-200"
                      }`}
                    >
                      <BellOff className="h-3 w-3 shrink-0" />
                      <span>対応が不要なら通知しない</span>
                    </button>
                  </div>
                </div>
              </div>

              {/* Visual Schedule Builder */}
              <ScheduleBuilder
                draft={scheduleDraft}
                timezone={timezone}
                preview={schedulePreview}
                accent="violet"
                allowOnce
                onChange={setScheduleDraft}
              />

              {/* Optional Name + Collapsible Advanced */}
              <div className="space-y-2.5">
                <div>
                  <label
                    htmlFor="my-routine-name-input"
                    className="mb-1 block text-[11px] font-medium text-slate-400"
                  >
                    名前（任意）
                  </label>
                  <input
                    id="my-routine-name-input"
                    type="text"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="省略すると指示内容から自動で設定されます"
                    className="w-full rounded-lg border border-slate-800 bg-slate-950 px-3 py-1.5 text-xs text-white placeholder:text-slate-500 focus:border-violet-500 focus:outline-none"
                  />
                </div>

                <details className="group rounded-xl border border-slate-800/90 bg-slate-950/50">
                  <summary className="flex cursor-pointer list-none items-center justify-between gap-2 px-3 py-2 text-[11px] text-slate-400 select-none hover:text-slate-200">
                    <span className="inline-flex items-center gap-1.5">
                      <SlidersHorizontal className="h-3.5 w-3.5 text-slate-500" />
                      <span>詳細設定</span>
                      <span className="text-[10px] text-slate-500">({advancedSummary})</span>
                    </span>
                    <ChevronDown className="h-3.5 w-3.5 transition group-open:rotate-180" />
                  </summary>
                  <div className="grid grid-cols-1 gap-3 border-t border-slate-800/80 p-3 sm:grid-cols-2">
                    {allowedClassifications.length > 1 && (
                      <div>
                        <label className="mb-1 block text-[10px] font-medium text-slate-400">
                          情報区分
                        </label>
                        <select
                          aria-label="情報区分"
                          value={classification}
                          onChange={(e) => setClassification(e.target.value)}
                          className="w-full rounded-lg border border-slate-800 bg-slate-900 px-2.5 py-1.5 text-xs text-white focus:border-violet-500 focus:outline-none"
                        >
                          {allowedClassifications.map((c) => (
                            <option key={c.id} value={c.id} className="bg-slate-900 text-slate-100">
                              {c.label}
                            </option>
                          ))}
                        </select>
                      </div>
                    )}

                    <div>
                      <label className="mb-1 block text-[10px] font-medium text-slate-400">
                        タイムゾーン
                      </label>
                      <select
                        aria-label="タイムゾーン"
                        value={timezone}
                        onChange={(e) => setTimezone(e.target.value)}
                        className="w-full rounded-lg border border-slate-800 bg-slate-900 px-2.5 py-1.5 text-xs text-white focus:border-violet-500 focus:outline-none"
                      >
                        {!COMMON_TIMEZONES.some((tz) => tz.value === timezone) && (
                          <option value={timezone} className="bg-slate-900 text-slate-100">
                            {timezone}
                          </option>
                        )}
                        {COMMON_TIMEZONES.map((tz) => (
                          <option
                            key={tz.value}
                            value={tz.value}
                            className="bg-slate-900 text-slate-100"
                          >
                            {tz.label}
                          </option>
                        ))}
                      </select>
                    </div>

                    {editingJobId && (
                      <div className="flex items-end pb-1">
                        <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-slate-300">
                          <input
                            type="checkbox"
                            checked={enabled}
                            onChange={(e) => setEnabled(e.target.checked)}
                            className="rounded border-slate-700 bg-slate-950 text-violet-500"
                          />
                          スケジュールを有効にする
                        </label>
                      </div>
                    )}
                  </div>
                </details>
              </div>
            </div>

            {/* Sticky Footer */}
            <div className="flex shrink-0 items-center justify-between gap-3 border-t border-slate-800 bg-slate-900/95 px-5 py-3">
              <div className="min-w-0 truncate text-[11px] text-slate-400">
                {schedulePreview.ok ? (
                  <span>
                    {schedulePreview.human}（次回 {formatScheduleDateTime(schedulePreview.nextRunAt, timezone)}）
                  </span>
                ) : (
                  <span className="text-rose-300">スケジュールを確認してください</span>
                )}
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <button
                  type="button"
                  onClick={() => setFormOpen(false)}
                  className="shrink-0 whitespace-nowrap rounded-lg border border-slate-700 bg-slate-900 px-3.5 py-1.5 text-xs text-slate-300 hover:bg-slate-800"
                >
                  キャンセル
                </button>
                <button
                  type="submit"
                  disabled={saving || !prompt.trim() || !schedulePreview.ok}
                  className="shrink-0 whitespace-nowrap rounded-lg bg-violet-600 px-4 py-1.5 text-xs font-medium text-white transition hover:bg-violet-500 disabled:opacity-40"
                >
                  {saving ? "保存中..." : editingJobId ? "変更を保存" : "追加する"}
                </button>
              </div>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
