import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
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
  Sparkles,
  Trash2,
  Users,
  X,
} from "lucide-react";
import {
  createScheduledJob,
  deleteScheduledJob,
  fetchGitHubRepos,
  fetchScheduledJobs,
  fetchSlackChannels,
  runScheduledJobNow,
  updateScheduledJob,
} from "./api.ts";
import { RepoPicker } from "./RepoPicker.tsx";
import { SlashSkillMenu, getSlashSkillCandidates } from "./SkillWidgets.tsx";
import type {
  GitHubRepoOption,
  KovinMeta,
  ScheduledJobRecord,
  SlackChannelOption,
} from "./types.ts";

const CRON_PRESETS = [
  { label: "毎朝 9:00", expr: "0 9 * * *" },
  { label: "平日 9:00", expr: "0 9 * * 1-5" },
  { label: "毎週月曜 9:00", expr: "0 9 * * 1" },
  { label: "毎時 0 分", expr: "0 * * * *" },
  { label: "15分おき", expr: "*/15 * * * *" },
] as const;

function formatScheduleLabel(cronExpr: string): string {
  const matched = CRON_PRESETS.find((p) => p.expr === cronExpr.trim());
  return matched ? matched.label : cronExpr;
}

interface RoutineTemplate {
  id: string;
  label: string;
  badge: string;
  name: string;
  cronExpr: string;
  prompt: string;
}

const ROUTINE_TEMPLATES: readonly RoutineTemplate[] = [
  {
    id: "outer-loop-daily",
    label: "日次振り返り & ルール改善 PR",
    badge: "リポ改善",
    name: "日次振り返り & AGENTS.md 改善",
    cronExpr: "0 9 * * 1-5",
    prompt: [
      "`playbook-outer-loop`（Product-repo mode）に従って、直近 24 時間のセッションを振り返ってください。",
      "",
      "1. `list_past_sessions`（sinceHours: 24）で直近のセッションを確認し、複数ターンの人間からの修正指摘やツールエラー（toolErrorCount > 0）があるセッションを優先して `read_session_transcript` / `search_past_sessions` で分析してください。",
      "2. 再発防止や今後の作業効率化に効く知見だけを抽出してください（一度きりの機能要望や些細なノイズは除外）。",
      "3. リポジトリが接続されており明確な改善余地がある場合のみ、既存の `AGENTS.md` / `.kovin/` を確認したうえで作業ブランチを切り、最小限の差分をコミットしてレビュー用 PR を作成してください（改善不要なら PR は作らず「変更不要」と明記）。",
      "4. 最後に、分析したセッション数・主な気づき（セッション ID 付き）・PR リンク（または変更不要の理由）を簡潔な日本語レポートでまとめてください。",
    ].join("\n"),
  },
  {
    id: "outer-loop-weekly",
    label: "週次振り返りレポート",
    badge: "レポート",
    name: "週次振り返りレポート",
    cronExpr: "0 9 * * 1",
    prompt: [
      "`playbook-outer-loop` に従って、直近 7 日間（sinceHours: 168）のセッションを横断分析し、週次の振り返りレポートを作成してください。",
      "",
      "- `list_past_sessions` と `search_past_sessions` / `read_session_transcript` を使い、繰り返された人間の修正指摘・ツールエラー・環境上の詰まりポイントを整理してください。",
      "- PR の作成は行わず、次回以降の `AGENTS.md` / `.kovin/` やワークフロー改善の候補を優先度つきで 3〜5 点にまとめて報告してください（各項目に関連セッション ID を添える）。",
    ].join("\n"),
  },
  {
    id: "outer-loop-self-improve",
    label: "kovin 本体・スキル改善 PR",
    badge: "セルフ改善",
    name: "kovin 本体・スキル自律改善",
    cronExpr: "0 9 * * 1-5",
    prompt: [
      "`playbook-outer-loop`（Self-improvement mode）に従って、直近 24 時間の全 kovin セッションを振り返り、`kovin` 自身を改善するレビュー用 PR を検討してください。",
      "",
      "1. `list_past_sessions`（sinceHours: 24）で直近セッションを横断確認し、複数ターンの人間からの修正指摘・ツールエラー（toolErrorCount > 0）・失敗セッションを優先して `read_session_transcript` / `search_past_sessions` で分析する（必要に応じて読み取り専用サブエージェントで並列分析）。",
      "2. 再現性が高く `kovin` 全体の品質や使い勝手を上げる改善点だけを 1〜2 件に絞って選定する：",
      "   - 全リポ共通の振る舞い改善 → `packages/kovin-skills/playbooks/` または `principles/`、`AGENTS.md`",
      "   - 明確なツール・サーバー・Slack・UI のバグや摩擦 → 該当パッケージの最小限の修正 + ユニットテスト",
      "   - セキュリティ境界（ゼロクレデンシャル・RBAC・情報区分・個人隔離）を弱める変更は絶対にしない。",
      "3. 有意義な改善点がある場合のみ、作業ブランチ（例: `kovin/outer-loop-YYYYMMDD`）を作成し、修正後に `pnpm build` / `pnpm typecheck` / `pnpm test` の全通過を確認してから、根拠となる過去セッション ID を明記した PR を作成する（改善不要なら PR は作らず「変更不要」と明記）。",
      "4. 最後に、分析したセッション数・見つかった摩擦パターン（セッション ID 付き）・PR リンク（または変更不要の理由）を簡潔な日本語で報告してください。",
    ].join("\n"),
  },
];

function formatDateTime(iso?: string): string {
  if (!iso) return "—";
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
  const [jobs, setJobs] = useState<ScheduledJobRecord[]>(initialJobs ?? []);
  const [loading, setLoading] = useState(!initialJobs);
  const [error, setError] = useState<string | null>(null);
  const [busyJobId, setBusyJobId] = useState<string | null>(null);

  // Create / edit form state
  const [formOpen, setFormOpen] = useState(false);
  const [editingJobId, setEditingJobId] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [cronExpr, setCronExpr] = useState("0 9 * * 1-5");
  const [timezone, setTimezone] = useState("Asia/Tokyo");
  const [enabled, setEnabled] = useState(true);
  const [repo, setRepo] = useState("");
  const [baseBranch, setBaseBranch] = useState("main");
  const [visibility, setVisibility] = useState<"personal" | "team">("team");
  const allowedClassifications = meta.classifications.filter((c) =>
    meta.actor.classifications.includes(c.id),
  );
  const defaultCls =
    allowedClassifications[allowedClassifications.length - 1]?.id ??
    meta.actor.classifications[0] ??
    "partner";
  const [classification, setClassification] = useState(defaultCls);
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

  const routineSlash = useMemo(
    () => getSlashSkillCandidates(meta.skills, prompt),
    [meta.skills, prompt],
  );
  useEffect(() => {
    setSlashIdx(0);
    setSlashDismissed(false);
  }, [prompt]);

  // Repo picker state inside form
  const [repos, setRepos] = useState<GitHubRepoOption[]>([]);
  const [reposConfigured, setReposConfigured] = useState(true);
  const [reposLoading, setReposLoading] = useState(false);
  const [reposError, setReposError] = useState<string | null>(null);

  const clsLabelMap = new Map(meta.classifications.map((c) => [c.id, c.label]));
  const onJobsChangedRef = useRef(onJobsChanged);
  onJobsChangedRef.current = onJobsChanged;
  const actorClassificationsKey = meta.actor.classifications.join(",");

  const loadJobs = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetchScheduledJobs(actorId);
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
    if (formOpen) {
      void loadRepos(false);
      void loadSlackChannels(false);
    }
  }, [formOpen, loadRepos, loadSlackChannels]);

  const openCreateForm = () => {
    setEditingJobId(null);
    setName("");
    setCronExpr("0 9 * * 1-5");
    setTimezone("Asia/Tokyo");
    setEnabled(true);
    setRepo("");
    setBaseBranch("main");
    setVisibility("team");
    setClassification(defaultCls);
    setSlackChannelId("");
    setSlackChannelName("");
    setSlackManualMode(false);
    setPrompt("");
    setError(null);
    setFormOpen(true);
  };

  const applyTemplate = (tpl: RoutineTemplate) => {
    setEditingJobId(null);
    setName(tpl.name);
    setCronExpr(tpl.cronExpr);
    setTimezone("Asia/Tokyo");
    setEnabled(true);
    setPrompt(tpl.prompt);
    setError(null);
    setFormOpen(true);
  };

  const openEditForm = (job: ScheduledJobRecord) => {
    setEditingJobId(job.id);
    setName(job.name);
    setCronExpr(job.cronExpr);
    setTimezone(job.timezone);
    setEnabled(job.enabled);
    setRepo(job.repo ?? "");
    setBaseBranch(job.baseBranch || "main");
    setVisibility(job.visibility);
    setClassification(job.classification);
    setSlackChannelId(job.slackChannelId ?? "");
    setSlackChannelName(job.slackChannelName ?? "");
    setSlackManualMode(false);
    setPrompt(job.prompt);
    setError(null);
    setFormOpen(true);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || !cronExpr.trim() || !prompt.trim()) return;
    setSaving(true);
    setError(null);
    try {
      const cleanSlackId = slackChannelId.trim();
      const matchedChannel = slackChannels.find((c) => c.id === cleanSlackId);
      const cleanSlackName = cleanSlackId
        ? matchedChannel?.name || slackChannelName.trim() || undefined
        : "";

      if (editingJobId) {
        await updateScheduledJob(actorId, editingJobId, {
          name: name.trim(),
          cronExpr: cronExpr.trim(),
          timezone: timezone.trim() || "Asia/Tokyo",
          enabled,
          repo: repo.trim(),
          baseBranch: baseBranch.trim() || "main",
          visibility,
          classification,
          slackChannelId: cleanSlackId,
          slackChannelName: cleanSlackName ?? "",
          prompt: prompt.trim(),
        });
      } else {
        await createScheduledJob(actorId, {
          name: name.trim(),
          cronExpr: cronExpr.trim(),
          timezone: timezone.trim() || "Asia/Tokyo",
          enabled,
          repo: repo.trim() || undefined,
          baseBranch: baseBranch.trim() || "main",
          visibility,
          classification,
          slackChannelId: cleanSlackId || undefined,
          slackChannelName: cleanSlackName || undefined,
          prompt: prompt.trim(),
        });
      }
      setFormOpen(false);
      await loadJobs();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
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

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-slate-950">
      {/* Page Header */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-slate-800/90 bg-slate-900/40 px-6 py-4">
        <div>
          <div className="flex items-center gap-2">
            <Repeat className="h-4 w-4 text-indigo-400" />
            <h1 className="text-base font-semibold text-white">ルーティン</h1>
            <span className="rounded-full border border-slate-700 bg-slate-900 px-2 py-0.5 text-[11px] text-slate-300">
              {enabledCount} / {jobs.length} 有効
            </span>
          </div>
          <p className="mt-1 text-xs text-slate-400">
            定期スケジュールで自動的にセッションを起動し、調査・保守・PR 作成を実行します。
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
          {!formOpen && (
            <button
              type="button"
              onClick={openCreateForm}
              className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white shadow-sm hover:bg-indigo-500"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>新規ルーティン</span>
            </button>
          )}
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

          {formOpen && (
            <form
              onSubmit={handleSave}
              className="space-y-4 rounded-2xl border border-indigo-500/40 bg-slate-900/70 p-5 shadow-xl"
            >
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-semibold text-white">
                  {editingJobId ? "ルーティンを編集" : "新しいルーティンを作成"}
                </h2>
                <button
                  type="button"
                  onClick={() => setFormOpen(false)}
                  className="text-slate-400 hover:text-white"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              {!editingJobId && (
                <div className="rounded-xl border border-slate-800 bg-slate-950/60 px-3 py-2.5">
                  <div className="mb-1.5 flex items-center gap-1.5 text-[11px] font-medium text-slate-300">
                    <Sparkles className="h-3.5 w-3.5 text-indigo-400" />
                    <span>テンプレートから入力</span>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {ROUTINE_TEMPLATES.map((tpl) => (
                      <button
                        key={tpl.id}
                        type="button"
                        onClick={() => applyTemplate(tpl)}
                        className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[11px] transition ${
                          name === tpl.name
                            ? "border-indigo-400/60 bg-indigo-500/20 text-indigo-100"
                            : "border-slate-700/80 bg-slate-900 text-slate-300 hover:border-indigo-500/40 hover:text-white"
                        }`}
                      >
                        <span className="rounded bg-indigo-500/20 px-1 py-0.5 text-[9px] text-indigo-300">
                          {tpl.badge}
                        </span>
                        <span>{tpl.label}</span>
                      </button>
                    ))}
                  </div>
                </div>
              )}

              <div>
                <label className="mb-1 block text-[11px] font-medium text-slate-400">
                  ルーティン名
                </label>
                <input
                  type="text"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="例: 毎週の依存ライブラリ更新チェック"
                  className="w-full rounded-lg border border-slate-800 bg-slate-950 px-3 py-2 text-xs text-white placeholder:text-slate-500 focus:border-indigo-500 focus:outline-none"
                />
              </div>

              <div>
                <label className="mb-1.5 block text-[11px] font-medium text-slate-400">
                  実行スケジュール
                </label>
                <div className="mb-2 flex flex-wrap gap-1.5">
                  {CRON_PRESETS.map((preset) => (
                    <button
                      key={preset.expr}
                      type="button"
                      onClick={() => setCronExpr(preset.expr)}
                      className={`rounded-md border px-2.5 py-1 text-[11px] transition ${
                        cronExpr.trim() === preset.expr
                          ? "border-indigo-500/50 bg-indigo-500/15 font-medium text-indigo-200"
                          : "border-slate-800 bg-slate-950 text-slate-400 hover:text-white"
                      }`}
                    >
                      {preset.label}
                    </button>
                  ))}
                </div>
                <details className="group rounded-lg border border-slate-800 bg-slate-950/50">
                  <summary className="flex cursor-pointer list-none items-center justify-between gap-2 px-3 py-2 text-[11px] text-slate-400 select-none hover:text-slate-200">
                    <span>
                      カスタム Cron / タイムゾーン{" "}
                      <code className="ml-1 text-[10px] text-slate-500">
                        ({cronExpr} · {timezone})
                      </code>
                    </span>
                    <ChevronDown className="h-3.5 w-3.5 transition group-open:rotate-180" />
                  </summary>
                  <div className="grid grid-cols-1 gap-2 border-t border-slate-800/80 p-2.5 sm:grid-cols-3">
                    <input
                      type="text"
                      required
                      aria-label="Cron 式"
                      value={cronExpr}
                      onChange={(e) => setCronExpr(e.target.value)}
                      placeholder="0 9 * * 1-5"
                      className="rounded-lg border border-slate-800 bg-slate-950 px-3 py-1.5 font-mono text-xs text-white focus:border-indigo-500 focus:outline-none sm:col-span-2"
                    />
                    <input
                      type="text"
                      aria-label="タイムゾーン"
                      value={timezone}
                      onChange={(e) => setTimezone(e.target.value)}
                      placeholder="Asia/Tokyo"
                      className="rounded-lg border border-slate-800 bg-slate-950 px-3 py-1.5 font-mono text-xs text-white focus:border-indigo-500 focus:outline-none"
                    />
                  </div>
                </details>
              </div>

              {/* Target repository, branch, visibility, classification */}
              <div className="flex flex-wrap items-center gap-2">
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
                  <div className="inline-flex items-center gap-1 rounded-lg border border-slate-800 bg-slate-950 px-2 py-1">
                    <GitBranch className="h-3 w-3 text-slate-400" />
                    <input
                      type="text"
                      value={baseBranch}
                      onChange={(e) => setBaseBranch(e.target.value)}
                      placeholder="main"
                      className="w-24 bg-transparent font-mono text-[11px] text-white focus:outline-none"
                    />
                  </div>
                )}

                <div className="inline-flex rounded-lg border border-slate-800 bg-slate-950 p-0.5 text-[11px]">
                  <button
                    type="button"
                    onClick={() => setVisibility("team")}
                    className={`inline-flex items-center gap-1 rounded-md px-2 py-1 ${
                      visibility === "team" ? "bg-indigo-600 text-white" : "text-slate-400"
                    }`}
                  >
                    <Users className="h-3 w-3" /> チーム
                  </button>
                  <button
                    type="button"
                    onClick={() => setVisibility("personal")}
                    className={`inline-flex items-center gap-1 rounded-md px-2 py-1 ${
                      visibility === "personal" ? "bg-indigo-600 text-white" : "text-slate-400"
                    }`}
                  >
                    <Lock className="h-3 w-3" /> 個人
                  </button>
                </div>

                {allowedClassifications.length > 1 && (
                  <div className="inline-flex items-center gap-1 rounded-lg border border-slate-800 bg-slate-950 px-2 py-1 text-[11px] text-slate-200">
                    <Shield className="h-3 w-3 text-indigo-400" />
                    <select
                      aria-label="情報区分"
                      value={classification}
                      onChange={(e) => setClassification(e.target.value)}
                      className="bg-transparent text-[11px] font-medium text-slate-100 focus:outline-none"
                    >
                      {allowedClassifications.map((c) => (
                        <option key={c.id} value={c.id} className="bg-slate-900 text-slate-100">
                          {c.label}
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                <label className="ml-auto inline-flex cursor-pointer items-center gap-1.5 text-[11px] text-slate-300">
                  <input
                    type="checkbox"
                    checked={enabled}
                    onChange={(e) => setEnabled(e.target.checked)}
                    className="rounded border-slate-700 bg-slate-950 text-indigo-500"
                  />
                  有効にする
                </label>
              </div>

              {/* Optional Slack Channel Notification Target (only shown when Slack is connected or already set) */}
              {(slackConnected || slackChannelId) && (
                <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-3">
                  <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
                    <label className="flex items-center gap-1.5 text-[11px] font-medium text-slate-300">
                      <Hash className="h-3.5 w-3.5 text-emerald-400" />
                      <span>Slack 通知先チャンネル（任意）</span>
                    </label>
                    <div className="flex items-center gap-2">
                      {slackConnected && slackChannels.length > 0 && (
                        <button
                          type="button"
                          onClick={() => setSlackManualMode((v) => !v)}
                          className="text-[10px] text-slate-400 hover:text-slate-200"
                        >
                          {slackManualMode ? "一覧から選択" : "ID を直接入力"}
                        </button>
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
                            className={`h-3 w-3 ${slackChannelsLoading ? "animate-spin" : ""}`}
                          />
                        </button>
                      )}
                    </div>
                  </div>

                  {slackConnected && !slackManualMode && slackChannels.length > 0 ? (
                    <select
                      aria-label="Slack 投稿先チャンネル"
                      value={slackChannelId}
                      onChange={(e) => {
                        const id = e.target.value;
                        setSlackChannelId(id);
                        const ch = slackChannels.find((c) => c.id === id);
                        setSlackChannelName(ch?.name ?? "");
                      }}
                      className="w-full rounded-lg border border-slate-800 bg-slate-900 px-3 py-1.5 text-xs text-white focus:border-indigo-500 focus:outline-none"
                    >
                      <option value="">投稿しない（Web UI のみ）</option>
                      {slackChannelId &&
                        !slackChannels.some((c) => c.id === slackChannelId) && (
                          <option value={slackChannelId}>
                            {slackChannelName
                              ? `#${slackChannelName} (${slackChannelId})`
                              : slackChannelId}
                          </option>
                        )}
                      {slackChannels.map((ch) => (
                        <option key={ch.id} value={ch.id}>
                          {ch.isPrivate ? "🔒 " : "#"}
                          {ch.name}
                          {ch.isMember ? "（参加済）" : "（要招待）"}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <input
                      type="text"
                      value={slackChannelId}
                      onChange={(e) => {
                        setSlackChannelId(e.target.value);
                        setSlackChannelName("");
                      }}
                      placeholder="投稿しない場合は空欄 / チャンネル ID（例: C0123456789）"
                      className="w-full rounded-lg border border-slate-800 bg-slate-900 px-3 py-1.5 font-mono text-xs text-white placeholder:text-slate-500 focus:border-indigo-500 focus:outline-none"
                    />
                  )}

                  {slackChannelsError && (
                    <p className="mt-1 text-[10px] text-amber-300/90">
                      チャンネル一覧を取得できませんでした（{slackChannelsError}）。
                    </p>
                  )}
                </div>
              )}

              <div>
                <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
                  <label className="text-[11px] font-medium text-slate-400">
                    実行するプロンプト指示（先頭に <code className="text-slate-300">/</code> でスキル補完）
                  </label>
                  <div className="flex flex-wrap items-center gap-1">
                    {["outer-loop", "review", "research"].map((slug) => (
                      <button
                        key={slug}
                        type="button"
                        onClick={() => {
                          setPrompt((prev) => {
                            const stripped = prev.replace(/^\/[A-Za-z0-9_-]*\s*/, "");
                            return `/${slug} ${stripped}`;
                          });
                          setSlashDismissed(true);
                          promptRef.current?.focus();
                        }}
                        className="rounded-md border border-slate-800 bg-slate-900 px-1.5 py-0.5 font-mono text-[10px] text-indigo-300 hover:border-indigo-500/50 hover:text-white"
                      >
                        /{slug}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="relative">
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
                          (prev) => (prev - 1 + routineSlash.items.length) % routineSlash.items.length,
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
                    placeholder="例: /outer-loop 直近24時間のセッションを振り返って AGENTS.md の改善 PR を提案してください。"
                    className="w-full resize-y rounded-lg border border-slate-800 bg-slate-950 px-3 py-2 text-xs leading-relaxed text-white placeholder:text-slate-500 focus:border-indigo-500 focus:outline-none"
                  />
                </div>
              </div>

              <div className="flex justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setFormOpen(false)}
                  className="rounded-lg border border-slate-700 bg-slate-900 px-3.5 py-1.5 text-xs text-slate-300 hover:bg-slate-800"
                >
                  キャンセル
                </button>
                <button
                  type="submit"
                  disabled={saving || !name.trim() || !cronExpr.trim() || !prompt.trim()}
                  className="rounded-lg bg-indigo-600 px-4 py-1.5 text-xs font-medium text-white hover:bg-indigo-500 disabled:opacity-40"
                >
                  {saving ? "保存中..." : editingJobId ? "更新する" : "ルーティンを登録"}
                </button>
              </div>
            </form>
          )}

          {/* Routine List */}
          {loading && jobs.length === 0 ? (
            <div className="py-12 text-center text-slate-400">読み込み中...</div>
          ) : jobs.length === 0 && !formOpen ? (
            <div className="rounded-2xl border border-dashed border-slate-800 bg-slate-900/30 p-10 text-center">
              <Repeat className="mx-auto h-9 w-9 text-slate-600" />
              <p className="mt-3 text-sm font-medium text-slate-200">
                まだルーティンは登録されていません
              </p>
              <p className="mx-auto mt-1 max-w-md text-xs leading-relaxed text-slate-500">
                毎朝の巡回調査や毎週の依存ライブラリ更新チェックなどを登録すると、時間になったら自動でセッションを起動して結果を残します。
              </p>
              <div className="mt-5 flex justify-center">
                <button
                  type="button"
                  onClick={openCreateForm}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-2 text-xs font-medium text-white hover:bg-indigo-500"
                >
                  <Plus className="h-3.5 w-3.5" />
                  最初のルーティンを作成
                </button>
              </div>
            </div>
          ) : (
            <div className="space-y-3">
              {jobs.map((job) => {
                const canManage =
                  job.ownerId === meta.actor.id || meta.actor.role === "admin";
                const isBusy = busyJobId === job.id;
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
                          <span
                            className={`rounded-full border px-2 py-0.5 text-[10px] font-medium ${
                              job.enabled
                                ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-300"
                                : "border-slate-700 bg-slate-800 text-slate-400"
                            }`}
                          >
                            {job.enabled ? "有効" : "停止中"}
                          </span>
                          <span
                            title={`${job.cronExpr} (${job.timezone})`}
                            className="rounded border border-sky-500/30 bg-sky-500/10 px-1.5 py-0.5 text-[10px] text-sky-300"
                          >
                            {formatScheduleLabel(job.cronExpr)}
                          </span>
                        </div>

                        <div className="mt-1.5 flex flex-wrap items-center gap-2.5 text-[11px] text-slate-400">
                          <span className="inline-flex items-center gap-1 font-mono text-slate-300">
                            <FolderGit2 className="h-3 w-3 text-indigo-400" />
                            {job.repo ? `${job.repo}@${job.baseBranch}` : "リポジトリ指定なし"}
                          </span>
                          <span className="inline-flex items-center gap-1">
                            {job.visibility === "personal" ? (
                              <Lock className="h-3 w-3" />
                            ) : (
                              <Users className="h-3 w-3 text-indigo-400" />
                            )}
                            {job.visibility === "personal" ? "個人" : "チーム"}
                          </span>
                          <span className="inline-flex items-center gap-1">
                            <Shield className="h-3 w-3 text-indigo-400" />
                            {clsLabelMap.get(job.classification) ?? job.classification}
                          </span>
                          {job.slackChannelId && (
                            <span
                              title={`Slack チャンネル ID: ${job.slackChannelId}`}
                              className="inline-flex items-center gap-1 rounded-md border border-emerald-500/30 bg-emerald-500/10 px-1.5 py-0.5 font-mono text-[10px] text-emerald-300"
                            >
                              <Hash className="h-2.5 w-2.5" />
                              {job.slackChannelName || job.slackChannelId}
                            </span>
                          )}
                          <span className="text-slate-500">作成: {job.ownerName}</span>
                        </div>
                      </div>

                      <div className="flex shrink-0 items-center gap-1.5">
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleRunNow(job)}
                          title="今すぐ新しいセッションとして手動実行"
                          className="inline-flex items-center gap-1 rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-2.5 py-1 text-[11px] font-medium text-emerald-200 hover:bg-emerald-500/20 disabled:opacity-40"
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
                              className="rounded-lg border border-slate-700 bg-slate-900 px-2 py-1 text-[11px] text-slate-300 hover:border-slate-600 hover:text-white disabled:opacity-40"
                            >
                              {job.enabled ? "一時停止" : "有効化"}
                            </button>
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => openEditForm(job)}
                              title="編集"
                              className="rounded-lg border border-slate-800 bg-slate-900 p-1.5 text-slate-400 hover:text-white disabled:opacity-40"
                            >
                              <Pencil className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handleDelete(job)}
                              title="削除"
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
                          次回予定:{" "}
                          <strong className="font-mono text-slate-200">
                            {job.enabled ? formatDateTime(job.nextRunAt) : "停止中"}
                          </strong>
                        </span>
                        <span>
                          前回実行:{" "}
                          <strong className="font-mono text-slate-300">
                            {formatDateTime(job.lastRunAt)}
                          </strong>
                        </span>
                      </div>
                      {job.lastSessionId && (
                        <button
                          type="button"
                          onClick={() => onSelectSession(job.lastSessionId!)}
                          className="inline-flex items-center gap-1 text-sky-400 hover:text-sky-300"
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
                              title={run.error ?? run.sessionId ?? ""}
                              className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[10px] transition ${
                                run.status === "started"
                                  ? "border-slate-700 bg-slate-950 text-slate-300 hover:border-sky-500/50 hover:text-white"
                                  : "border-rose-500/30 bg-rose-950/30 text-rose-300"
                              } disabled:cursor-default`}
                            >
                              {run.status === "started" ? (
                                <CheckCircle2 className="h-2.5 w-2.5 text-emerald-400" />
                              ) : (
                                <AlertTriangle className="h-2.5 w-2.5 text-rose-400" />
                              )}
                              <span className="font-mono">{formatDateTime(run.createdAt)}</span>
                              <span className="text-slate-500">
                                ({run.trigger === "manual" ? "手動" : "定期"})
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
    </div>
  );
}
