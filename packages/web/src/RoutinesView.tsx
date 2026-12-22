import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  formatCronHumanJa,
  parseCronToScheduleDraft,
  type ScheduleDraft,
} from "@kovin/core/cron";
import {
  AlertTriangle,
  Bot,
  CalendarClock,
  CheckCircle2,
  ChevronDown,
  Clock,
  ExternalLink,
  FolderGit2,
  GitBranch,
  Hash,
  Lock,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Repeat,
  Shield,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Users,
  X,
} from "lucide-react";
import {
  createScheduledJob,
  deleteScheduledJob,
  fetchGitHubBranches,
  fetchGitHubRepos,
  fetchScheduledJobs,
  fetchSlackChannels,
  runScheduledJobNow,
  updateScheduledJob,
} from "./api.ts";
import { formatModelDisplayName } from "./displayLabels.ts";
import { RepoPicker } from "./RepoPicker.tsx";
import {
  COMMON_TIMEZONES,
  ScheduleBuilder,
  evaluateScheduleDraft,
  formatCompactDateTime,
  formatScheduleDateTime,
} from "./ScheduleBuilder.tsx";
import { SlashSkillMenu, getSlashSkillCandidates } from "./SkillWidgets.tsx";
import type {
  GitHubRepoOption,
  KovinMeta,
  ScheduledJobRecord,
  SlackChannelOption,
} from "./types.ts";

interface RoutineTemplate {
  id: string;
  label: string;
  description: string;
  name: string;
  cronExpr: string;
  prompt: string;
}

const ROUTINE_TEMPLATES: readonly RoutineTemplate[] = [
  {
    id: "daily-improve-pr",
    label: "日々の振り返り & 改善 PR",
    description: "直近のつまずきから AGENTS.md やルールの改善 PR を提案します",
    name: "日々の振り返り & ルール改善",
    cronExpr: "0 9 * * 1-5",
    prompt:
      "/outer-loop 直近 24 時間のセッションを振り返り、繰り返された修正指摘や詰まりポイントがあれば、最小限のルール改善 PR（AGENTS.md 等）を作成してください。改善不要であれば PR は作らず結果だけ簡潔にまとめてください。",
  },
  {
    id: "weekly-report",
    label: "週次振り返りレポート",
    description: "1週間の作業ログを横断して改善ポイントをまとめます",
    name: "週次振り返りレポート",
    cronExpr: "0 9 * * 1",
    prompt:
      "/outer-loop 直近 1 週間のセッションを横断して振り返り、改善候補を優先度つきで 3〜5 点にまとめた日本語レポートを作成してください（PR の作成は不要です）。",
  },
  {
    id: "pr-code-watch",
    label: "PR・コード定期チェック",
    description: "対象リポジトリの未解決 PR や懸念点を定期的に確認します",
    name: "PR・コード定期チェック",
    cronExpr: "0 9 * * 1-5",
    prompt:
      "/review 対象リポジトリのオープン中の PR や直近の変更を確認し、見落としやすいバグ・テスト不足・依存関係の懸念点を簡潔にまとめて報告してください。",
  },
];

export interface RoutinesViewProps {
  actorId: string;
  meta: KovinMeta;
  initialJobs?: ScheduledJobRecord[];
  onSelectSession: (sessionId: string) => void;
  onJobsChanged?: (jobs: ScheduledJobRecord[]) => void;
}

export function RoutinesView({
  actorId,
  meta,
  initialJobs,
  onSelectSession,
  onJobsChanged,
}: RoutinesViewProps) {
  const [jobs, setJobs] = useState<ScheduledJobRecord[]>(() =>
    (initialJobs ?? []).filter((j) => j.targetMode !== "optchat"),
  );
  const [loading, setLoading] = useState(!initialJobs);
  const [error, setError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [busyJobId, setBusyJobId] = useState<string | null>(null);

  // Modal state
  const [formOpen, setFormOpen] = useState(false);
  const [editingJobId, setEditingJobId] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [scheduleDraft, setScheduleDraft] = useState<ScheduleDraft>(() =>
    parseCronToScheduleDraft("0 9 * * 1-5"),
  );
  const [timezone, setTimezone] = useState("Asia/Tokyo");
  const [enabled, setEnabled] = useState(true);
  const [repo, setRepo] = useState("");
  const [baseBranch, setBaseBranch] = useState("main");
  const [repoBranches, setRepoBranches] = useState<string[]>([]);
  const [visibility, setVisibility] = useState<"personal" | "team">("team");

  const allowedClassifications = useMemo(
    () => meta.classifications.filter((c) => meta.actor.classifications.includes(c.id)),
    [meta.classifications, meta.actor.classifications],
  );
  const defaultCls =
    allowedClassifications[allowedClassifications.length - 1]?.id ??
    meta.actor.classifications[0] ??
    "partner";
  const [classification, setClassification] = useState(defaultCls);
  const [modelValue, setModelValue] = useState("");

  const [slackChannelId, setSlackChannelId] = useState("");
  const [slackChannelName, setSlackChannelName] = useState("");
  const [slackManualMode, setSlackManualMode] = useState(false);
  const [slackConnected, setSlackConnected] = useState(Boolean(meta.slackConnected));
  const [slackChannels, setSlackChannels] = useState<SlackChannelOption[]>([]);
  const [slackChannelsLoading, setSlackChannelsLoading] = useState(false);
  const [slackChannelsError, setSlackChannelsError] = useState<string | null>(null);

  const [prompt, setPrompt] = useState("");
  const [saving, setSaving] = useState(false);
  const [slashIdx, setSlashIdx] = useState(0);
  const [slashDismissed, setSlashDismissed] = useState(false);
  const promptRef = useRef<HTMLTextAreaElement | null>(null);

  const [repos, setRepos] = useState<GitHubRepoOption[]>([]);
  const [reposConfigured, setReposConfigured] = useState(true);
  const [reposLoading, setReposLoading] = useState(false);
  const [reposError, setReposError] = useState<string | null>(null);

  const usableProviders = useMemo(
    () =>
      meta.providers.filter(
        (p) => (p.configured || p.id.startsWith("faux")) && p.models.length > 0,
      ),
    [meta.providers],
  );

  const routineSlash = useMemo(
    () => getSlashSkillCandidates(meta.skills, prompt),
    [meta.skills, prompt],
  );
  useEffect(() => {
    setSlashIdx(0);
    setSlashDismissed(false);
  }, [prompt]);

  const clsLabelMap = useMemo(
    () => new Map(meta.classifications.map((c) => [c.id, c.label])),
    [meta.classifications],
  );
  const onJobsChangedRef = useRef(onJobsChanged);
  onJobsChangedRef.current = onJobsChanged;
  const actorClassificationsKey = meta.actor.classifications.join(",");

  const schedulePreview = useMemo(
    () => evaluateScheduleDraft(scheduleDraft, timezone),
    [scheduleDraft, timezone],
  );

  const loadJobs = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetchScheduledJobs(actorId, { targetMode: "new_session" });
      setJobs(res.jobs);
      onJobsChangedRef.current?.(res.jobs);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [actorId]);

  const loadRepos = useCallback(
    async (refresh = false) => {
      const held = actorClassificationsKey.split(",").filter(Boolean);
      if (!held.includes(classification)) return;
      setReposLoading(true);
      try {
        const res = await fetchGitHubRepos(actorId, {
          visibility,
          classification,
          refresh,
        });
        setRepos(res.repos);
        setReposConfigured(res.configured);
        setReposError(res.error ?? null);
      } catch (err) {
        setReposError(err instanceof Error ? err.message : String(err));
      } finally {
        setReposLoading(false);
      }
    },
    [actorId, classification, actorClassificationsKey, visibility],
  );

  const loadSlackChannels = useCallback(
    async (refresh = false) => {
      setSlackChannelsLoading(true);
      try {
        const res = await fetchSlackChannels(actorId, refresh);
        setSlackConnected(res.connected);
        setSlackChannels(res.channels);
        setSlackChannelsError(res.error ?? null);
      } catch (err) {
        setSlackChannelsError(err instanceof Error ? err.message : String(err));
      } finally {
        setSlackChannelsLoading(false);
      }
    },
    [actorId],
  );

  useEffect(() => {
    void loadJobs();
  }, [loadJobs]);

  useEffect(() => {
    if (!formOpen) return;
    void loadRepos(false);
    void loadSlackChannels(false);
  }, [formOpen, loadRepos, loadSlackChannels]);

  useEffect(() => {
    if (!formOpen) return;
    const trimmed = repo.trim();
    if (!trimmed || !trimmed.includes("/")) {
      setRepoBranches([]);
      return;
    }
    let cancelled = false;
    void fetchGitHubBranches(actorId, trimmed, { visibility, classification })
      .then((res) => {
        if (!cancelled) {
          setRepoBranches(res.branches ?? []);
        }
      })
      .catch(() => {
        if (!cancelled) setRepoBranches([]);
      });
    return () => {
      cancelled = true;
    };
  }, [formOpen, actorId, repo, visibility, classification]);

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
    setScheduleDraft(parseCronToScheduleDraft("0 9 * * 1-5"));
    setTimezone("Asia/Tokyo");
    setEnabled(true);
    setRepo("");
    setBaseBranch("main");
    setRepoBranches([]);
    setVisibility("team");
    setClassification(defaultCls);
    setModelValue("");
    setSlackChannelId("");
    setSlackChannelName("");
    setSlackManualMode(false);
    setPrompt("");
    setFormError(null);
    setFormOpen(true);
    setTimeout(() => promptRef.current?.focus(), 30);
  };

  const applyTemplate = (tpl: RoutineTemplate) => {
    setEditingJobId(null);
    setName(tpl.name);
    setScheduleDraft(parseCronToScheduleDraft(tpl.cronExpr));
    setTimezone("Asia/Tokyo");
    setEnabled(true);
    setVisibility("team");
    setPrompt(tpl.prompt);
    setFormError(null);
    setFormOpen(true);
    setTimeout(() => promptRef.current?.focus(), 30);
  };

  const openEditForm = (job: ScheduledJobRecord) => {
    setEditingJobId(job.id);
    setName(job.name);
    setScheduleDraft(parseCronToScheduleDraft(job.cronExpr));
    setTimezone(job.timezone || "Asia/Tokyo");
    setEnabled(job.enabled);
    setRepo(job.repo ?? "");
    setBaseBranch(job.baseBranch || "main");
    setVisibility(job.visibility);
    setClassification(job.classification);
    setModelValue(job.provider && job.modelId ? `${job.provider}::${job.modelId}` : "");
    setSlackChannelId(job.slackChannelId ?? "");
    setSlackChannelName(job.slackChannelName ?? "");
    setSlackManualMode(false);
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
      const cleanSlackId = slackChannelId.trim();
      const matchedChannel = slackChannels.find((c) => c.id === cleanSlackId);
      const cleanSlackName = cleanSlackId
        ? matchedChannel?.name || slackChannelName.trim() || undefined
        : "";
      const [selectedProvider, selectedModelId] = modelValue ? modelValue.split("::") : ["", ""];

      if (editingJobId) {
        await updateScheduledJob(actorId, editingJobId, {
          name: name.trim(),
          cronExpr: schedulePreview.cronExpr,
          timezone: timezone.trim() || "Asia/Tokyo",
          enabled,
          targetMode: "new_session",
          notifySlackDm: false,
          silentWhenNoAction: false,
          repo: repo.trim(),
          baseBranch: baseBranch.trim() || "main",
          visibility,
          classification,
          provider: selectedProvider,
          modelId: selectedModelId,
          slackChannelId: cleanSlackId,
          slackChannelName: cleanSlackName ?? "",
          prompt: prompt.trim(),
        });
      } else {
        await createScheduledJob(actorId, {
          name: name.trim() || undefined,
          cronExpr: schedulePreview.cronExpr,
          timezone: timezone.trim() || "Asia/Tokyo",
          enabled: true,
          targetMode: "new_session",
          notifySlackDm: false,
          silentWhenNoAction: false,
          repo: repo.trim() || undefined,
          baseBranch: baseBranch.trim() || "main",
          visibility,
          classification,
          provider: selectedProvider || undefined,
          modelId: selectedModelId || undefined,
          slackChannelId: cleanSlackId || undefined,
          slackChannelName: cleanSlackName || undefined,
          prompt: prompt.trim(),
        });
      }
      setFormOpen(false);
      await loadJobs();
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
      await loadJobs();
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
      const res = await runScheduledJobNow(actorId, job.id);
      await loadJobs();
      onSelectSession(res.session.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyJobId(null);
    }
  };

  const handleDelete = async (job: ScheduledJobRecord) => {
    if (!window.confirm(`ルーティン「${job.name}」を削除しますか？`)) {
      return;
    }
    setBusyJobId(job.id);
    setError(null);
    try {
      await deleteScheduledJob(actorId, job.id);
      await loadJobs();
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
    if (modelValue) {
      const [pId, mId] = modelValue.split("::");
      if (mId) parts.push(formatModelDisplayName(meta.providers, pId, mId));
    }
    if (timezone && timezone !== "Asia/Tokyo") {
      parts.push(timezone);
    }
    if (editingJobId && !enabled) {
      parts.push("一時停止中");
    }
    return parts.length > 0 ? parts.join(" · ") : "既定のまま";
  }, [allowedClassifications.length, clsLabelMap, classification, modelValue, meta.providers, timezone, editingJobId, enabled]);

  const branchOptions = useMemo(
    () => Array.from(new Set([baseBranch || "main", ...repoBranches].filter(Boolean))),
    [baseBranch, repoBranches],
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-slate-950">
      {/* Page Header */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-slate-800/90 bg-slate-900/40 px-6 py-4">
        <div>
          <div className="flex items-center gap-2">
            <Repeat className="h-4 w-4 text-indigo-400" />
            <h1 className="text-base font-semibold text-white">ルーティン</h1>
            {jobs.length > 0 && (
              <span className="shrink-0 whitespace-nowrap rounded-full border border-slate-700 bg-slate-900 px-2 py-0.5 text-[11px] text-slate-300">
                {enabledCount} / {jobs.length} 有効
              </span>
            )}
          </div>
          <p className="mt-1 text-xs text-slate-400">
            決まった時間に新しいセッションを自動で起動し、リポジトリの調査・保守・PR 作成を実行します。
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void loadJobs()}
            disabled={loading}
            title="一覧を再読み込み"
            className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-slate-800 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-300 hover:border-slate-700 hover:text-white disabled:opacity-40"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
            <span>更新</span>
          </button>
          <button
            type="button"
            onClick={openCreateForm}
            className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white shadow-sm hover:bg-indigo-500"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>新規ルーティン</span>
          </button>
        </div>
      </div>

      {/* Scrollable Body */}
      <div className="min-h-0 flex-1 overflow-y-auto px-6 py-6">
        <div className="mx-auto max-w-4xl space-y-4 text-xs">
          {error && (
            <div className="flex items-start gap-2 rounded-xl border border-rose-500/40 bg-rose-950/40 px-3.5 py-2.5 text-rose-200">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
              <span>{error}</span>
            </div>
          )}

          {/* Routine List */}
          {loading && jobs.length === 0 ? (
            <div className="py-12 text-center text-slate-400">読み込み中...</div>
          ) : jobs.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-slate-800 bg-slate-900/30 p-8">
              <div className="text-center">
                <Repeat className="mx-auto h-8 w-8 text-slate-600" />
                <p className="mt-3 text-sm font-medium text-slate-200">
                  まだルーティンは登録されていません
                </p>
                <p className="mx-auto mt-1 max-w-md text-xs leading-relaxed text-slate-400">
                  定期的な振り返りや PR チェック・リポジトリ保守を登録しておくと、時間になったら自動でセッションを起動して結果を残します。
                </p>
              </div>

              <div className="mt-6 grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                {ROUTINE_TEMPLATES.map((tpl) => (
                  <button
                    key={tpl.id}
                    type="button"
                    onClick={() => applyTemplate(tpl)}
                    className="flex flex-col justify-between rounded-xl border border-slate-800 bg-slate-900/70 p-3.5 text-left transition hover:border-indigo-500/50 hover:bg-slate-900"
                  >
                    <div>
                      <span className="text-xs font-semibold text-white">{tpl.label}</span>
                      <p className="mt-1.5 text-[11px] leading-relaxed text-slate-400">
                        {tpl.description}
                      </p>
                    </div>
                    <div className="mt-3 flex items-center justify-between text-[10px] text-sky-300">
                      <span>{formatCronHumanJa(tpl.cronExpr)}</span>
                      <span className="text-indigo-300">使ってみる →</span>
                    </div>
                  </button>
                ))}
              </div>

              <div className="mt-5 flex justify-center">
                <button
                  type="button"
                  onClick={openCreateForm}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-4 py-2 text-xs font-medium text-slate-200 hover:border-slate-600 hover:text-white"
                >
                  <Plus className="h-3.5 w-3.5" />
                  空から作成する
                </button>
              </div>
            </div>
          ) : (
            <div className="space-y-3">
              {jobs.map((job) => {
                const canManage = job.ownerId === meta.actor.id || meta.actor.role === "admin";
                const isBusy = busyJobId === job.id;
                const isOwnJob = job.ownerId === meta.actor.id;
                return (
                  <div
                    key={job.id}
                    className={`rounded-xl border p-4 transition ${
                      job.enabled
                        ? "border-slate-800 bg-slate-900/50"
                        : "border-slate-800/60 bg-slate-900/25 opacity-75"
                    }`}
                  >
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-sm font-semibold text-white">{job.name}</span>
                          {!job.enabled && (
                            <span className="shrink-0 whitespace-nowrap rounded-full border border-slate-700 bg-slate-800 px-2 py-0.5 text-[10px] font-medium text-slate-400">
                              停止中
                            </span>
                          )}
                          <span
                            title={`${job.cronExpr} (${job.timezone})`}
                            className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-sky-500/30 bg-sky-500/10 px-2 py-0.5 text-[10px] text-sky-300"
                          >
                            <CalendarClock className="h-3 w-3 shrink-0" />
                            {formatCronHumanJa(job.cronExpr)}
                          </span>
                        </div>

                        <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[11px] text-slate-400">
                          {job.repo && (
                            <span className="inline-flex items-center gap-1 font-mono text-slate-300">
                              <FolderGit2 className="h-3 w-3 text-indigo-400" />
                              {job.repo}@{job.baseBranch}
                            </span>
                          )}
                          <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap">
                            {job.visibility === "personal" ? (
                              <Lock className="h-3 w-3" />
                            ) : (
                              <Users className="h-3 w-3 text-indigo-400" />
                            )}
                            {job.visibility === "personal" ? "個人" : "チーム"}
                          </span>
                          {job.slackChannelId && (
                            <span
                              title={job.slackChannelName ? `Slack 通知先: #${job.slackChannelName}` : "Slack 通知先"}
                              className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-emerald-500/30 bg-emerald-500/10 px-1.5 py-0.5 font-mono text-[10px] text-emerald-300"
                            >
                              <Hash className="h-2.5 w-2.5" />
                              {job.slackChannelName || job.slackChannelId}
                            </span>
                          )}
                          {job.modelId && (
                            <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap text-[10px] text-slate-400">
                              <Bot className="h-3 w-3 text-slate-500" />
                              {formatModelDisplayName(meta.providers, job.provider, job.modelId)}
                            </span>
                          )}
                          {allowedClassifications.length > 1 && (
                            <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap">
                              <Shield className="h-3 w-3 text-indigo-400" />
                              {clsLabelMap.get(job.classification) ?? job.classification}
                            </span>
                          )}
                          {!isOwnJob && (
                            <span className="text-slate-500">作成: {job.ownerName}</span>
                          )}
                        </div>
                      </div>

                      <div className="flex shrink-0 items-center gap-1.5">
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleRunNow(job)}
                          title="今すぐ新しいセッションとして手動実行"
                          className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-2.5 py-1 text-[11px] font-medium text-emerald-200 hover:bg-emerald-500/20 disabled:opacity-40"
                        >
                          <Play className="h-3 w-3" />
                          今すぐ実行
                        </button>
                        {canManage && (
                          <>
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handleToggleEnabled(job)}
                              className="shrink-0 whitespace-nowrap rounded-lg border border-slate-700 bg-slate-900 px-2 py-1 text-[11px] text-slate-300 hover:border-slate-600 hover:text-white disabled:opacity-40"
                            >
                              {job.enabled ? "一時停止" : "再開"}
                            </button>
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => openEditForm(job)}
                              title="編集"
                              aria-label={`${job.name} を編集`}
                              className="rounded-lg border border-slate-800 bg-slate-900 p-1.5 text-slate-400 hover:text-white disabled:opacity-40"
                            >
                              <Pencil className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handleDelete(job)}
                              title="削除"
                              aria-label={`${job.name} を削除`}
                              className="rounded-lg border border-slate-800 bg-slate-900 p-1.5 text-slate-400 hover:border-rose-500/40 hover:text-rose-300 disabled:opacity-40"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </>
                        )}
                      </div>
                    </div>

                    <p className="mt-2.5 line-clamp-2 rounded-lg border border-slate-800/80 bg-slate-950/70 px-3 py-2 text-[11px] leading-relaxed text-slate-300">
                      {job.prompt}
                    </p>

                    <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 text-[10px] text-slate-400">
                      <div className="flex flex-wrap items-center gap-4">
                        <span>
                          次回:{" "}
                          <strong className="font-mono text-slate-200">
                            {job.enabled ? formatScheduleDateTime(job.nextRunAt, job.timezone) : "停止中"}
                          </strong>
                        </span>
                        {job.lastRunAt && (
                          <span>
                            前回:{" "}
                            <strong className="font-mono text-slate-300">
                              {formatCompactDateTime(job.lastRunAt)}
                            </strong>
                          </span>
                        )}
                      </div>
                      {job.lastSessionId && (
                        <button
                          type="button"
                          onClick={() => onSelectSession(job.lastSessionId!)}
                          className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap text-sky-400 hover:text-sky-300"
                        >
                          <ExternalLink className="h-3 w-3" />
                          最新セッションを開く
                        </button>
                      )}
                    </div>

                    {job.lastError && (
                      <div className="mt-2 rounded-lg border border-rose-500/30 bg-rose-950/40 px-2.5 py-1.5 font-mono text-[10px] text-rose-200">
                        直近エラー: {job.lastError}
                      </div>
                    )}

                    {job.recentRuns && job.recentRuns.length > 0 && (
                      <div className="mt-2.5 border-t border-slate-800/80 pt-2">
                        <div className="mb-1 text-[10px] font-medium text-slate-500">
                          実行履歴（直近 {job.recentRuns.length} 件）
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                          {job.recentRuns.map((run) => (
                            <button
                              key={run.id}
                              type="button"
                              disabled={!run.sessionId}
                              onClick={() => {
                                if (!run.sessionId) return;
                                onSelectSession(run.sessionId);
                              }}
                              title={run.error ?? (run.sessionId ? "クリックしてセッションを開く" : "")}
                              className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[10px] transition ${
                                run.status === "failed"
                                  ? "border-rose-500/30 bg-rose-950/30 text-rose-300"
                                  : run.status === "started"
                                    ? "border-sky-500/30 bg-sky-950/30 text-sky-200"
                                    : "border-slate-700 bg-slate-950 text-slate-300 hover:border-sky-500/50 hover:text-white"
                              } disabled:cursor-default`}
                            >
                              {run.status === "failed" ? (
                                <AlertTriangle className="h-2.5 w-2.5 text-rose-400" />
                              ) : run.status === "started" ? (
                                <Clock className="h-2.5 w-2.5 text-sky-400" />
                              ) : (
                                <CheckCircle2 className="h-2.5 w-2.5 text-emerald-400" />
                              )}
                              <span className="font-mono">{formatCompactDateTime(run.createdAt)}</span>
                              <span className="text-slate-500">
                                ({run.trigger === "manual" ? "手動" : "定期"}
                                {run.status === "started" ? " · 実行中" : ""})
                              </span>
                            </button>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* Create / Edit Routine Modal */}
      {formOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="routine-modal-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 p-4 backdrop-blur-xs"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) {
              setFormOpen(false);
            }
          }}
        >
          <form
            onSubmit={handleSave}
            className="flex max-h-[90vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-slate-700/90 bg-slate-900 shadow-2xl"
          >
            {/* Modal Header */}
            <div className="flex shrink-0 items-center justify-between border-b border-slate-800 px-5 py-3.5">
              <div className="flex items-center gap-2">
                <Repeat className="h-4 w-4 text-indigo-400" />
                <h2 id="routine-modal-title" className="text-sm font-semibold text-white">
                  {editingJobId ? "ルーティンを編集" : "新しいルーティン"}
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

            {/* Modal Scrollable Body */}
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
                    <Sparkles className="h-3 w-3 text-indigo-400" />
                    ひな形:
                  </span>
                  {ROUTINE_TEMPLATES.map((tpl) => (
                    <button
                      key={tpl.id}
                      type="button"
                      onClick={() => applyTemplate(tpl)}
                      title={tpl.description}
                      className={`rounded-lg border px-2.5 py-1 text-[11px] transition ${
                        name === tpl.name && prompt.trim() === tpl.prompt.trim()
                          ? "border-indigo-400/60 bg-indigo-500/20 text-indigo-100"
                          : "border-slate-800 bg-slate-950/70 text-slate-300 hover:border-slate-600 hover:text-white"
                      }`}
                    >
                      {tpl.label}
                    </button>
                  ))}
                </div>
              )}

              {/* Prompt One-Box + Inline Repo/Visibility/Slack Bar */}
              <div>
                <div className="mb-1.5 flex items-center justify-between gap-2">
                  <label htmlFor="routine-prompt-input" className="text-[11px] font-medium text-slate-300">
                    何をしてほしいか
                  </label>
                  <span className="text-[10px] text-slate-500">
                    先頭に <code className="text-slate-400">/</code> でコマンド補完
                  </span>
                </div>

                <div className="relative rounded-xl border border-slate-700/90 bg-slate-950/90 transition focus-within:border-indigo-500/80">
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
                    id="routine-prompt-input"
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
                    placeholder="例: /review 未解決の PR や直近の変更を確認して懸念点をまとめてください。"
                    className="w-full resize-y rounded-t-xl bg-transparent px-3.5 pt-3 pb-2 text-xs leading-relaxed text-white placeholder:text-slate-500 focus:outline-none"
                  />

                  <div className="flex flex-wrap items-center gap-1.5 rounded-b-xl border-t border-slate-800/80 bg-slate-900/50 px-2.5 py-2">
                    <RepoPicker
                      value={repo}
                      repos={repos}
                      configured={reposConfigured}
                      loading={reposLoading}
                      error={reposError}
                      onSelect={(fullName, defBranch) => {
                        setRepo(fullName);
                        if (defBranch) setBaseBranch(defBranch);
                      }}
                      onRefresh={() => void loadRepos(true)}
                    />

                    {repo.trim() && (
                      <div
                        title="ベースブランチ"
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-800 bg-slate-900 px-2 py-1 text-[11px] text-slate-200"
                      >
                        <GitBranch className="h-3 w-3 shrink-0 text-slate-400" />
                        <select
                          aria-label="ベースブランチ"
                          value={baseBranch}
                          onChange={(e) => setBaseBranch(e.target.value)}
                          className="max-w-[130px] bg-transparent font-mono text-[11px] text-slate-100 focus:outline-none"
                        >
                          {branchOptions.map((branch) => (
                            <option
                              key={branch}
                              value={branch}
                              className="bg-slate-900 text-slate-100"
                            >
                              {branch}
                            </option>
                          ))}
                        </select>
                      </div>
                    )}

                    <div className="inline-flex rounded-lg border border-slate-800 bg-slate-950 p-0.5 text-[11px]">
                      <button
                        type="button"
                        onClick={() => setVisibility("team")}
                        className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md px-2 py-0.5 transition ${
                          visibility === "team"
                            ? "bg-indigo-600 text-white"
                            : "text-slate-400 hover:text-slate-200"
                        }`}
                      >
                        <Users className="h-3 w-3" /> チーム
                      </button>
                      <button
                        type="button"
                        onClick={() => setVisibility("personal")}
                        className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md px-2 py-0.5 transition ${
                          visibility === "personal"
                            ? "bg-indigo-600 text-white"
                            : "text-slate-400 hover:text-slate-200"
                        }`}
                      >
                        <Lock className="h-3 w-3" /> 個人
                      </button>
                    </div>

                    {(slackConnected || slackChannelId) && (
                      <div className="inline-flex items-center gap-1 rounded-lg border border-slate-800 bg-slate-900 px-2 py-1 text-[11px] text-slate-200">
                        <Hash className="h-3 w-3 shrink-0 text-emerald-400" />
                        {slackConnected && !slackManualMode && slackChannels.length > 0 ? (
                          <select
                            aria-label="Slack 投稿先チャンネル"
                            value={slackChannelId}
                            onChange={(e) => {
                              const val = e.target.value;
                              if (val === "__manual__") {
                                setSlackManualMode(true);
                                return;
                              }
                              setSlackChannelId(val);
                              const ch = slackChannels.find((c) => c.id === val);
                              setSlackChannelName(ch?.name ?? "");
                            }}
                            className="max-w-[170px] bg-transparent text-[11px] text-slate-100 focus:outline-none"
                          >
                            <option value="" className="bg-slate-900 text-slate-300">
                              Slack 通知なし
                            </option>
                            {slackChannelId &&
                              !slackChannels.some((c) => c.id === slackChannelId) && (
                                <option value={slackChannelId} className="bg-slate-900 text-slate-100">
                                  {slackChannelName ? `#${slackChannelName}` : slackChannelId}
                                </option>
                              )}
                            {slackChannels.map((ch) => (
                              <option
                                key={ch.id}
                                value={ch.id}
                                className="bg-slate-900 text-slate-100"
                              >
                                {ch.isPrivate ? "🔒 " : "#"}
                                {ch.name}
                                {ch.isMember ? "" : "（要招待）"}
                              </option>
                            ))}
                            {slackChannelsError && (
                              <option value="__manual__" className="bg-slate-900 text-slate-400">
                                チャンネル ID を直接入力…
                              </option>
                            )}
                          </select>
                        ) : (
                          <div className="inline-flex items-center gap-1">
                            <input
                              type="text"
                              aria-label="Slack チャンネル ID"
                              value={slackChannelId}
                              onChange={(e) => {
                                setSlackChannelId(e.target.value);
                                setSlackChannelName("");
                              }}
                              placeholder="C0123..."
                              className="w-24 bg-transparent font-mono text-[11px] text-white placeholder:text-slate-500 focus:outline-none"
                            />
                            {slackConnected && slackChannels.length > 0 && (
                              <button
                                type="button"
                                onClick={() => setSlackManualMode(false)}
                                className="text-[10px] text-slate-400 hover:text-white"
                              >
                                一覧
                              </button>
                            )}
                          </div>
                        )}
                        {slackConnected && (
                          <button
                            type="button"
                            onClick={() => void loadSlackChannels(true)}
                            disabled={slackChannelsLoading}
                            title="Slack チャンネル一覧を再取得"
                            className="rounded p-0.5 text-slate-400 hover:text-white disabled:opacity-40"
                          >
                            <RefreshCw
                              className={`h-2.5 w-2.5 ${slackChannelsLoading ? "animate-spin" : ""}`}
                            />
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                </div>
                {slackChannelsError && (
                  <p className="mt-1 text-[10px] text-amber-300/90">
                    Slack チャンネル一覧の取得に失敗しました（{slackChannelsError}）
                  </p>
                )}
              </div>

              {/* Visual Schedule Builder */}
              <ScheduleBuilder
                draft={scheduleDraft}
                timezone={timezone}
                preview={schedulePreview}
                accent="indigo"
                onChange={setScheduleDraft}
              />

              {/* Optional Name + Collapsible Advanced Settings */}
              <div className="space-y-2.5">
                <div>
                  <label htmlFor="routine-name-input" className="mb-1 block text-[11px] font-medium text-slate-400">
                    ルーティン名（任意）
                  </label>
                  <input
                    id="routine-name-input"
                    type="text"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="省略すると指示内容から自動で設定されます"
                    className="w-full rounded-lg border border-slate-800 bg-slate-950 px-3 py-1.5 text-xs text-white placeholder:text-slate-500 focus:border-indigo-500 focus:outline-none"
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
                          className="w-full rounded-lg border border-slate-800 bg-slate-900 px-2.5 py-1.5 text-xs text-white focus:border-indigo-500 focus:outline-none"
                        >
                          {allowedClassifications.map((c) => (
                            <option key={c.id} value={c.id} className="bg-slate-900 text-slate-100">
                              {c.label}
                            </option>
                          ))}
                        </select>
                      </div>
                    )}

                    {usableProviders.length > 0 && (
                      <div>
                        <label className="mb-1 block text-[10px] font-medium text-slate-400">
                          使用モデル
                        </label>
                        <select
                          aria-label="使用モデル"
                          value={modelValue}
                          onChange={(e) => setModelValue(e.target.value)}
                          className="w-full rounded-lg border border-slate-800 bg-slate-900 px-2.5 py-1.5 text-xs text-white focus:border-indigo-500 focus:outline-none"
                        >
                          <option value="" className="bg-slate-900 text-slate-300">
                            既定（{formatModelDisplayName(meta.providers, meta.defaultLlm.provider, meta.defaultLlm.modelId)}）
                          </option>
                          {usableProviders.map((p) =>
                            p.models.map((m) => (
                              <option
                                key={`${p.id}::${m.id}`}
                                value={`${p.id}::${m.id}`}
                                className="bg-slate-900 text-slate-100"
                              >
                                {usableProviders.length > 1 ? `${p.name} / ${m.name}` : m.name}
                              </option>
                            )),
                          )}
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
                        className="w-full rounded-lg border border-slate-800 bg-slate-900 px-2.5 py-1.5 text-xs text-white focus:border-indigo-500 focus:outline-none"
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
                            className="rounded border-slate-700 bg-slate-950 text-indigo-500"
                          />
                          スケジュールを有効にする
                        </label>
                      </div>
                    )}
                  </div>
                </details>
              </div>
            </div>

            {/* Modal Sticky Footer */}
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
                  className="shrink-0 whitespace-nowrap rounded-lg bg-indigo-600 px-4 py-1.5 text-xs font-medium text-white transition hover:bg-indigo-500 disabled:opacity-40"
                >
                  {saving ? "保存中..." : editingJobId ? "変更を保存" : "ルーティンを作成"}
                </button>
              </div>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
