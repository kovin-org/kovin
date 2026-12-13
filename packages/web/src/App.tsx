import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Archive,
  ArchiveRestore,
  BookOpen,
  Bot,
  Brain,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Coins,
  ExternalLink,
  FileCode2,
  FileText,
  Gauge,
  GitBranch,
  GitCompare,
  GitFork,
  GitPullRequest,
  Globe,
  Image as ImageIcon,
  Link2,
  ListPlus,
  Lock,
  LogIn,
  LogOut,
  MessageSquarePlus,
  Minimize2,
  Pause,
  Play,
  Plug,
  Plus,
  RefreshCw,
  Repeat,
  Search,
  Send,
  Settings2,
  Shield,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Square,
  SquarePen,
  Terminal,
  Trash2,
  Users,
  X,
  Zap,
} from "lucide-react";
import {
  ApiError,
  abortSession,
  archiveSession,
  cancelQueuedMessage,
  clearQueuedMessages,
  compactSession,
  createSession,
  deleteSession,
  fetchAuthStatus,
  fetchGitHubBranches,
  fetchGitHubRepos,
  fetchMeta,
  fetchScheduledJobs,
  fetchSessionDetail,
  fetchSessionSkills,
  fetchSessions,
  forkSession,
  pauseSandbox,
  promoteQueuedMessageToSteer,
  readArtifact,
  readWorkspaceFile,
  refreshMcpServers,
  resumeSandbox,
  sendMessage,
  sendSideChatMessage,
  unarchiveSession,
  unlinkIdentity,
  updateSessionThinkingLevel,
} from "./api.ts";
import { CodeView, DiffView } from "./DiffView.tsx";
import { MarkdownView } from "./MarkdownView.tsx";
import { RepoPicker } from "./RepoPicker.tsx";
import { RoutinesView } from "./RoutinesView.tsx";
import { SessionSearchModal } from "./SessionSearchModal.tsx";
import { SideChatPanel } from "./SideChatPanel.tsx";
import { SkillsModal, SlashSkillMenu, getSlashSkillCandidates } from "./SkillWidgets.tsx";
import {
  ContextWindowRing,
  SessionUsageCard,
  UsageDashboardModal,
  formatTokens,
  formatUsd,
} from "./UsageWidgets.tsx";
import { WorkspaceChangesPanel } from "./WorkspaceChangesPanel.tsx";
import type {
  AuthStatus,
  ForkChildSummary,
  GitHubRepoOption,
  KovinMeta,
  McpServerStatus,
  MessageDispatchMode,
  QueuedMessageRecord,
  ScheduledJobRecord,
  SessionDetail,
  SessionEventRecord,
  SessionRecord,
  SessionSkillsResponse,
  SessionUsageCompact,
  SessionUsageSummary,
  SideChatMessageRecord,
  SideChatSnapshot,
  ThinkingLevel,
  UserImageAttachmentInput,
  UserImageRef,
  WorkspaceFileContentResponse,
  WorkspaceFileDiffResponse,
} from "./types.ts";

type RightTab = "overview" | "sidechat" | "changes" | "subagents" | "outputs" | "audit";

const EFFORT_LABELS: Record<ThinkingLevel, string> = {
  off: "Off",
  minimal: "Minimal",
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "X-High",
  max: "Max",
};

const MAX_USER_IMAGES = 4;
const MAX_USER_IMAGE_BYTES = 5 * 1024 * 1024;
const ALLOWED_IMAGE_MIME_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
]);

interface DraftImage {
  id: string;
  name: string;
  mimeType: string;
  dataBase64: string;
  previewUrl: string;
  sizeBytes: number;
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ""));
    reader.onerror = () => reject(reader.error ?? new Error("ファイルの読み込みに失敗しました"));
    reader.readAsDataURL(file);
  });
}

async function readImagesFromFiles(
  fileList: FileList | File[],
  currentCount: number,
): Promise<{ accepted: DraftImage[]; error: string | null }> {
  const files = Array.from(fileList);
  const accepted: DraftImage[] = [];
  const errors: string[] = [];
  let remaining = Math.max(0, MAX_USER_IMAGES - currentCount);

  for (const file of files) {
    if (remaining <= 0) {
      errors.push(`画像は1メッセージにつき最大 ${MAX_USER_IMAGES} 枚まで添付できます。`);
      break;
    }
    const mime = file.type.toLowerCase();
    if (!ALLOWED_IMAGE_MIME_TYPES.has(mime)) {
      errors.push(`「${file.name || "画像"}」は未対応形式です（PNG / JPEG / WebP / GIF のみ対応）。`);
      continue;
    }
    if (file.size === 0) {
      errors.push(`「${file.name || "画像"}」は空のファイルです。`);
      continue;
    }
    if (file.size > MAX_USER_IMAGE_BYTES) {
      errors.push(`「${file.name || "画像"}」が上限（5 MB）を超えています。`);
      continue;
    }
    try {
      const dataUrl = await readFileAsDataUrl(file);
      const commaIdx = dataUrl.indexOf(",");
      const dataBase64 = commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : dataUrl;
      const ext =
        mime === "image/jpeg"
          ? "jpg"
          : mime === "image/webp"
            ? "webp"
            : mime === "image/gif"
              ? "gif"
              : "png";
      accepted.push({
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        name: file.name?.trim() || `screenshot-${Date.now()}.${ext}`,
        mimeType: mime,
        dataBase64,
        previewUrl: dataUrl,
        sizeBytes: file.size,
      });
      remaining -= 1;
    } catch {
      errors.push(`「${file.name || "画像"}」の読み込みに失敗しました。`);
    }
  }

  return {
    accepted,
    error: errors.length > 0 ? errors[0] : null,
  };
}

function extractClipboardImageFiles(data: DataTransfer | null): File[] {
  if (!data) return [];
  const files: File[] = [];
  for (const item of Array.from(data.items ?? [])) {
    if (item.kind === "file" && item.type.startsWith("image/")) {
      const f = item.getAsFile();
      if (f) files.push(f);
    }
  }
  return files;
}

function toImageInputs(drafts: DraftImage[]): UserImageAttachmentInput[] | undefined {
  if (drafts.length === 0) return undefined;
  return drafts.map((d) => ({
    name: d.name,
    mimeType: d.mimeType,
    dataBase64: d.dataBase64,
  }));
}

function StatusDot({ status }: { status: string }) {
  const color =
    status === "running"
      ? "bg-emerald-400 animate-pulse"
      : status === "failed" || status === "error"
        ? "bg-rose-500"
        : status === "paused"
          ? "bg-amber-400"
          : "bg-slate-400";
  return <span className={`inline-block h-2 w-2 rounded-full ${color}`} />;
}

function ClassificationBadge({
  classification,
  label,
}: {
  classification: string;
  label?: string;
}) {
  const styles =
    classification === "employee"
      ? "bg-indigo-500/15 text-indigo-300 border-indigo-500/30"
      : classification === "partner"
        ? "bg-amber-500/15 text-amber-300 border-amber-500/30"
        : "bg-emerald-500/15 text-emerald-300 border-emerald-500/30";
  return (
    <span className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border px-2 py-0.5 text-[11px] font-medium ${styles}`}>
      <Shield className="h-3 w-3 shrink-0" />
      {label ?? classification}
    </span>
  );
}

function formatTime(iso: string): string {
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

interface SessionDateGroup {
  key: string;
  label: string;
  sessions: SessionRecord[];
}

function groupSessionsByDate(sessions: SessionRecord[]): SessionDateGroup[] {
  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const DAY_MS = 24 * 60 * 60 * 1000;
  const startOfYesterday = startOfToday - DAY_MS;
  const startOfLast7Days = startOfToday - 7 * DAY_MS;
  const startOfLast30Days = startOfToday - 30 * DAY_MS;

  const buckets: SessionDateGroup[] = [
    { key: "today", label: "今日", sessions: [] },
    { key: "yesterday", label: "昨日", sessions: [] },
    { key: "last7d", label: "過去 7 日", sessions: [] },
    { key: "last30d", label: "過去 30 日", sessions: [] },
    { key: "older", label: "それ以前", sessions: [] },
  ];

  for (const s of sessions) {
    const ts = Date.parse(s.updatedAt || s.createdAt);
    if (!Number.isFinite(ts) || ts >= startOfToday) {
      buckets[0].sessions.push(s);
    } else if (ts >= startOfYesterday) {
      buckets[1].sessions.push(s);
    } else if (ts >= startOfLast7Days) {
      buckets[2].sessions.push(s);
    } else if (ts >= startOfLast30Days) {
      buckets[3].sessions.push(s);
    } else {
      buckets[4].sessions.push(s);
    }
  }

  return buckets.filter((g) => g.sessions.length > 0);
}

function readRouteFromUrl():
  | { view: "session"; sessionId: string }
  | { view: "routines" }
  | { view: "new" } {
  if (/^\/routines\/?$/.test(window.location.pathname)) {
    return { view: "routines" };
  }
  const match = window.location.pathname.match(/^\/sessions\/([^/]+)\/?$/);
  if (match) {
    return { view: "session", sessionId: decodeURIComponent(match[1]) };
  }
  return { view: "new" };
}

function syncRoutePath(nextPath: string, replace = false): void {
  if (window.location.pathname === nextPath) return;
  if (replace) {
    window.history.replaceState(null, "", nextPath);
  } else {
    window.history.pushState(null, "", nextPath);
  }
}

export default function App() {
  const initialRoute = readRouteFromUrl();
  const [authStatus, setAuthStatus] = useState<AuthStatus | null>(null);
  const [actorId, setActorId] = useState<string>("user-me");
  const [meta, setMeta] = useState<KovinMeta | null>(null);
  const [sessions, setSessions] = useState<SessionRecord[]>([]);
  const [usageBySession, setUsageBySession] = useState<Record<string, SessionUsageCompact>>({});
  const [selectedId, setSelectedId] = useState<string | null>(
    initialRoute.view === "session" ? initialRoute.sessionId : null,
  );
  const [detail, setDetail] = useState<SessionDetail | null>(null);
  const [sessionLoadError, setSessionLoadError] = useState<{ status: number; message: string } | null>(null);
  const [streamDelta, setStreamDelta] = useState<string>("");
  const [streamThinking, setStreamThinking] = useState<string>("");
  const [sideStreamDelta, setSideStreamDelta] = useState<string>("");
  const [sideStreamThinking, setSideStreamThinking] = useState<string>("");
  const [forkModal, setForkModal] = useState<{
    sessionId: string;
    parentTitle: string;
    atEntryId?: number;
    previewText?: string;
  } | null>(null);
  const [forkTitle, setForkTitle] = useState<string>("");
  const [forkVisibility, setForkVisibility] = useState<"personal" | "team">("team");
  const [forkProvider, setForkProvider] = useState<string>("");
  const [forkModelId, setForkModelId] = useState<string>("");
  const [forkThinkingLevel, setForkThinkingLevel] = useState<ThinkingLevel>("medium");
  const [forkError, setForkError] = useState<string | null>(null);
  const [forking, setForking] = useState<boolean>(false);
  const [rightTab, setRightTab] = useState<RightTab>("overview");
  const [filterVis, setFilterVis] = useState<"all" | "team" | "personal">("all");
  const [showArchived, setShowArchived] = useState<boolean>(false);
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [showCreate, setShowCreate] = useState<boolean>(initialRoute.view === "new");
  const [showRoutines, setShowRoutines] = useState<boolean>(initialRoute.view === "routines");
  const [showSearchModal, setShowSearchModal] = useState<boolean>(false);
  const [showSkills, setShowSkills] = useState<boolean>(false);
  const [sessionSkills, setSessionSkills] = useState<SessionSkillsResponse | null>(null);
  const [showMcp, setShowMcp] = useState<boolean>(false);
  const [mcpServers, setMcpServers] = useState<McpServerStatus[]>([]);
  const [refreshingMcp, setRefreshingMcp] = useState<boolean>(false);
  const [scheduledJobs, setScheduledJobs] = useState<ScheduledJobRecord[]>([]);
  const [showUsageDashboard, setShowUsageDashboard] = useState<boolean>(false);
  const [confirmDeleteSession, setConfirmDeleteSession] = useState<SessionRecord | null>(null);
  const [managingSession, setManagingSession] = useState<boolean>(false);
  const [changesRefreshNonce, setChangesRefreshNonce] = useState<number>(0);
  const [workspaceModal, setWorkspaceModal] = useState<
    | { kind: "diff"; data: WorkspaceFileDiffResponse }
    | { kind: "file"; data: WorkspaceFileContentResponse }
    | null
  >(null);
  const [artifactModal, setArtifactModal] = useState<
    | { kind: "text"; path: string; content: string }
    | { kind: "image"; path: string; title: string; rawUrl: string }
    | null
  >(null);
  const [globalError, setGlobalError] = useState<string | null>(null);
  const [copiedUrl, setCopiedUrl] = useState<boolean>(false);

  // New session state (one-box instant start + optional advanced drawer)
  const [newRepo, setNewRepo] = useState("");
  const [newBaseBranch, setNewBaseBranch] = useState("main");
  const [githubRepos, setGithubRepos] = useState<GitHubRepoOption[]>([]);
  const [githubReposConfigured, setGithubReposConfigured] = useState(true);
  const [githubReposLoading, setGithubReposLoading] = useState(false);
  const [githubReposError, setGithubReposError] = useState<string | null>(null);
  const [repoBranches, setRepoBranches] = useState<string[]>([]);
  const [newVisibility, setNewVisibility] = useState<"personal" | "team">("team");
  const [newClassification, setNewClassification] = useState<string>("employee");
  const [newProvider, setNewProvider] = useState<string>("");
  const [newModelId, setNewModelId] = useState<string>("");
  const [newThinkingLevel, setNewThinkingLevel] = useState<ThinkingLevel>("medium");
  const [updatingThinkingLevel, setUpdatingThinkingLevel] = useState<boolean>(false);
  const [newPrompt, setNewPrompt] = useState("");
  const [newImages, setNewImages] = useState<DraftImage[]>([]);
  const [newDragOver, setNewDragOver] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  // Composer state
  const [composerText, setComposerText] = useState("");
  const [composerImages, setComposerImages] = useState<DraftImage[]>([]);
  const [composerDragOver, setComposerDragOver] = useState(false);
  const [busyDispatchMode, setBusyDispatchMode] = useState<MessageDispatchMode>("steer");
  const [sending, setSending] = useState(false);
  const [compactingSession, setCompactingSession] = useState(false);
  const [newSlashIdx, setNewSlashIdx] = useState(0);
  const [newSlashDismissed, setNewSlashDismissed] = useState(false);
  const [composerSlashIdx, setComposerSlashIdx] = useState(0);
  const [composerSlashDismissed, setComposerSlashDismissed] = useState(false);

  const timelineEndRef = useRef<HTMLDivElement | null>(null);
  const newFileInputRef = useRef<HTMLInputElement | null>(null);
  const newPromptTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const composerFileInputRef = useRef<HTMLInputElement | null>(null);
  const composerTextareaRef = useRef<HTMLTextAreaElement | null>(null);

  const openSession = useCallback((sid: string, replace = false) => {
    setShowCreate(false);
    setShowRoutines(false);
    setSessionLoadError(null);
    setComposerImages([]);
    setSelectedId(sid);
    syncRoutePath(`/sessions/${encodeURIComponent(sid)}`, replace);
  }, []);

  const openNewSession = useCallback((replace = false) => {
    setCreateError(null);
    setSessionLoadError(null);
    setShowRoutines(false);
    setShowCreate(true);
    setSelectedId(null);
    syncRoutePath("/", replace);
  }, []);

  const openRoutines = useCallback((replace = false) => {
    setSessionLoadError(null);
    setShowCreate(false);
    setShowRoutines(true);
    setSelectedId(null);
    syncRoutePath("/routines", replace);
  }, []);

  // Support browser Back / Forward across /, /routines, and /sessions/:id
  useEffect(() => {
    const onPopState = () => {
      const route = readRouteFromUrl();
      setSessionLoadError(null);
      if (route.view === "routines") {
        setSelectedId(null);
        setShowCreate(false);
        setShowRoutines(true);
      } else if (route.view === "session") {
        setSelectedId(route.sessionId);
        setShowCreate(false);
        setShowRoutines(false);
      } else {
        setSelectedId(null);
        setShowCreate(true);
        setShowRoutines(false);
      }
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  const loadMetaAndSessions = useCallback(async (targetActor: string) => {
    try {
      const status = await fetchAuthStatus(targetActor);
      setAuthStatus(status);
      if (!status.authenticated) {
        setMeta(null);
        setMcpServers([]);
        setScheduledJobs([]);
        setSessions([]);
        setUsageBySession({});
        setDetail(null);
        setGlobalError(null);
        return;
      }

      const effectiveActorHeader = status.provider === "oidc" ? "" : targetActor;
      const [m, s, sched] = await Promise.all([
        fetchMeta(effectiveActorHeader),
        fetchSessions(effectiveActorHeader),
        fetchScheduledJobs(effectiveActorHeader).catch(() => ({ jobs: [] })),
      ]);
      setMeta(m);
      setMcpServers(m.mcpServers ?? []);
      setScheduledJobs(sched.jobs);
      setSessions(s.sessions);
      setUsageBySession(s.usageBySession ?? {});
      setGlobalError(null);
      // Adjust default classification for current persona if current choice isn't held
      if (!m.actor.classifications.includes(newClassification)) {
        const held = m.classifications.filter((c) => m.actor.classifications.includes(c.id));
        const highestHeld = held[held.length - 1]?.id ?? m.actor.classifications[m.actor.classifications.length - 1] ?? "partner";
        setNewClassification(highestHeld);
      }
    } catch (err) {
      setGlobalError(err instanceof Error ? err.message : String(err));
    }
  }, [newClassification]);

  const effectiveActor = authStatus?.provider === "oidc" ? "" : actorId;

  useEffect(() => {
    void loadMetaAndSessions(actorId);
  }, [actorId, loadMetaAndSessions]);

  const loadGitHubRepos = useCallback(
    async (refresh = false) => {
      if (!authStatus?.authenticated || !meta) return;
      if (!meta.actor.classifications.includes(newClassification)) return;
      setGithubReposLoading(true);
      try {
        const res = await fetchGitHubRepos(effectiveActor, {
          visibility: newVisibility,
          classification: newClassification,
          refresh,
        });
        setGithubRepos(res.repos);
        setGithubReposConfigured(res.configured);
        setGithubReposError(res.error ?? null);
      } catch (err) {
        setGithubReposError(err instanceof Error ? err.message : String(err));
      } finally {
        setGithubReposLoading(false);
      }
    },
    [authStatus?.authenticated, effectiveActor, meta, newClassification, newVisibility],
  );

  useEffect(() => {
    if (!showCreate && !detail) {
      void loadGitHubRepos(false);
      return;
    }
    if (showCreate) {
      void loadGitHubRepos(false);
    }
  }, [showCreate, detail, loadGitHubRepos]);

  useEffect(() => {
    const slug = newRepo.trim();
    if (
      !slug ||
      !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(slug) ||
      !authStatus?.authenticated ||
      !meta ||
      !meta.actor.classifications.includes(newClassification)
    ) {
      setRepoBranches([]);
      return;
    }
    let cancelled = false;
    void fetchGitHubBranches(effectiveActor, slug, {
      visibility: newVisibility,
      classification: newClassification,
    })
      .then((res) => {
        if (!cancelled) {
          setRepoBranches(res.branches);
        }
      })
      .catch(() => {
        if (!cancelled) setRepoBranches([]);
      });
    return () => {
      cancelled = true;
    };
  }, [authStatus?.authenticated, effectiveActor, meta, newClassification, newRepo, newVisibility]);

  const loadDetail = useCallback(
    async (sid: string) => {
      if (authStatus && !authStatus.authenticated) return;
      try {
        const d = await fetchSessionDetail(effectiveActor, sid);
        setDetail(d);
        setSessionLoadError(null);
        setGlobalError(null);
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) {
          setAuthStatus((prev) => (prev ? { ...prev, authenticated: false, actor: null } : prev));
          setDetail(null);
        } else if (err instanceof ApiError && (err.status === 403 || err.status === 404)) {
          setDetail(null);
          setSessionLoadError({ status: err.status, message: err.message });
        } else {
          setGlobalError(err instanceof Error ? err.message : String(err));
        }
      }
    },
    [authStatus, effectiveActor],
  );

  // Load detail + attach SSE stream for selected session
  useEffect(() => {
    if (!selectedId || !authStatus || !authStatus.authenticated) {
      setDetail(null);
      setStreamDelta("");
      setStreamThinking("");
      setSideStreamDelta("");
      setSideStreamThinking("");
      setCompactingSession(false);
      return;
    }

    setStreamDelta("");
    setStreamThinking("");
    setSideStreamDelta("");
    setSideStreamThinking("");
    setCompactingSession(false);
    void loadDetail(selectedId);

    const streamQuery = effectiveActor ? `?actor=${encodeURIComponent(effectiveActor)}` : "";
    const es = new EventSource(
      `/api/sessions/${encodeURIComponent(selectedId)}/stream${streamQuery}`,
    );

    const handleEvent = (raw: MessageEvent) => {
      try {
        const evt = JSON.parse(raw.data) as SessionEventRecord;
        if (evt.kind === "thinking_delta") {
          setStreamThinking(String(evt.payload.text ?? ""));
          return;
        }
        if (evt.kind === "assistant_delta") {
          setStreamDelta(String(evt.payload.text ?? ""));
          return;
        }
        if (evt.kind === "usage") {
          const liveUsage = evt.payload.usage as SessionUsageSummary | undefined;
          if (liveUsage) {
            setDetail((prev) =>
              prev && prev.session.id === selectedId ? { ...prev, usage: liveUsage } : prev,
            );
            setUsageBySession((prev) => ({
              ...prev,
              [selectedId]: {
                turns: liveUsage.turns,
                totalTokens: liveUsage.totalTokens,
                costTotal: liveUsage.costTotal,
              },
            }));
          }
          return;
        }
        if (evt.kind === "queue") {
          const liveQueue = evt.payload.queue as QueuedMessageRecord[] | undefined;
          const liveSteers = evt.payload.pendingSteers as QueuedMessageRecord[] | undefined;
          if (Array.isArray(liveQueue) || Array.isArray(liveSteers)) {
            setDetail((prev) =>
              prev && prev.session.id === selectedId
                ? {
                    ...prev,
                    ...(Array.isArray(liveQueue) ? { queuedMessages: liveQueue } : {}),
                    ...(Array.isArray(liveSteers) ? { pendingSteers: liveSteers } : {}),
                  }
                : prev,
            );
          }
          return;
        }
        if (evt.kind === "side_chat") {
          const kind = String(evt.payload.event ?? "");
          if (kind === "thinking_delta") {
            setSideStreamThinking(String(evt.payload.text ?? ""));
            return;
          }
          if (kind === "delta") {
            setSideStreamDelta(String(evt.payload.text ?? ""));
            return;
          }
          if (kind === "message") {
            const msg = evt.payload.message as SideChatMessageRecord | undefined;
            if (msg) {
              if (msg.role === "assistant" || msg.role === "thinking" || msg.role === "tool_end") {
                setSideStreamThinking("");
              }
              if (msg.role === "assistant" || msg.role === "error") {
                setSideStreamDelta("");
              }
              setDetail((prev) => {
                if (!prev || prev.session.id !== selectedId) return prev;
                const current = prev.sideChat ?? {
                  sessionId: selectedId,
                  active: true,
                  running: true,
                  messages: [],
                };
                const exists = current.messages.some((m) => m.id === msg.id);
                return {
                  ...prev,
                  sideChat: {
                    ...current,
                    active: true,
                    messages: exists ? current.messages : [...current.messages, msg],
                  },
                };
              });
            }
            return;
          }
          if (kind === "status") {
            const isRunning = Boolean(evt.payload.running);
            if (!isRunning) {
              setSideStreamDelta("");
              setSideStreamThinking("");
            }
            setDetail((prev) => {
              if (!prev || prev.session.id !== selectedId) return prev;
              const current = prev.sideChat ?? {
                sessionId: selectedId,
                active: true,
                running: isRunning,
                messages: [],
              };
              return {
                ...prev,
                sideChat: {
                  ...current,
                  active: true,
                  running: isRunning,
                  ...(typeof evt.payload.forkedAtEntryId === "number"
                    ? { forkedAtEntryId: evt.payload.forkedAtEntryId }
                    : {}),
                },
              };
            });
            return;
          }
          if (kind === "reset") {
            setSideStreamDelta("");
            setSideStreamThinking("");
            const nextMsgs = Array.isArray(evt.payload.messages)
              ? (evt.payload.messages as SideChatMessageRecord[])
              : [];
            setDetail((prev) => {
              if (!prev || prev.session.id !== selectedId) return prev;
              return {
                ...prev,
                sideChat: {
                  sessionId: selectedId,
                  active: Boolean(evt.payload.active),
                  running: false,
                  forkedAtEntryId:
                    typeof evt.payload.forkedAtEntryId === "number"
                      ? evt.payload.forkedAtEntryId
                      : undefined,
                  messages: nextMsgs,
                },
              };
            });
            return;
          }
          return;
        }
        if (evt.kind === "compaction_status") {
          setCompactingSession(Boolean(evt.payload.active));
          return;
        }
        if (
          evt.kind === "assistant" ||
          evt.kind === "thinking" ||
          evt.kind === "tool_start" ||
          evt.kind === "status"
        ) {
          setStreamThinking("");
        }
        if (evt.kind === "assistant" || evt.kind === "status") {
          setStreamDelta("");
        }
        setDetail((prev) => {
          if (!prev || prev.session.id !== selectedId) return prev;
          const exists = prev.events.some((e) => e.id === evt.id);
          const events = exists ? prev.events : [...prev.events, evt];
          return { ...prev, events };
        });
        if (
          evt.kind === "subagent_start" ||
          evt.kind === "subagent_end" ||
          evt.kind === "artifact" ||
          evt.kind === "pr" ||
          evt.kind === "preview" ||
          evt.kind === "policy_audit" ||
          evt.kind === "status"
        ) {
          void loadDetail(selectedId);
          void fetchSessions(effectiveActor)
            .then((r) => {
              setSessions(r.sessions);
              if (r.usageBySession) setUsageBySession(r.usageBySession);
            })
            .catch(() => {});
        }
        if (
          evt.kind === "status" ||
          (evt.kind === "tool_end" &&
            ["write_file", "edit_file", "bash"].includes(String(evt.payload.name ?? "")))
        ) {
          setChangesRefreshNonce((n) => n + 1);
        }
      } catch {
        // ignore parse errors on ping
      }
    };

    const kinds = [
      "user",
      "assistant",
      "assistant_delta",
      "thinking",
      "thinking_delta",
      "fork",
      "side_chat",
      "tool_start",
      "tool_end",
      "subagent_start",
      "subagent_end",
      "artifact",
      "pr",
      "preview",
      "policy_audit",
      "status",
      "usage",
      "queue",
      "compaction",
      "compaction_status",
      "error",
    ];
    for (const k of kinds) {
      es.addEventListener(k, handleEvent);
    }

    return () => {
      es.close();
    };
  }, [selectedId, authStatus, effectiveActor, loadDetail]);

  useEffect(() => {
    timelineEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [detail?.events.length, streamDelta, streamThinking]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setShowSearchModal((prev) => !prev);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const classificationMap = useMemo(() => {
    const map = new Map<string, { label: string }>();
    for (const c of meta?.classifications ?? []) {
      map.set(c.id, { label: c.label });
    }
    return map;
  }, [meta]);

  const classificationLabels = useMemo(() => {
    const labels: Record<string, string> = {};
    for (const c of meta?.classifications ?? []) {
      labels[c.id] = c.label;
    }
    return labels;
  }, [meta]);

  // Load merged repo skills (`.kovin/`, `.agents/skills/`, `.claude/skills/`) for the active session
  const activeSandboxStatus = detail?.session.sandboxStatus;
  useEffect(() => {
    if (!selectedId || !authStatus) {
      setSessionSkills(null);
      return;
    }
    if (authStatus.provider === "oidc" && !authStatus.authenticated) return;
    let cancelled = false;
    void fetchSessionSkills(effectiveActor, selectedId)
      .then((res) => {
        if (!cancelled) setSessionSkills(res);
      })
      .catch(() => {
        if (!cancelled) setSessionSkills(null);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedId, effectiveActor, authStatus, activeSandboxStatus]);

  const activeSkillCatalog = useMemo(() => {
    if (selectedId && sessionSkills?.sessionId === selectedId) {
      return sessionSkills.skills;
    }
    return meta?.skills;
  }, [selectedId, sessionSkills, meta?.skills]);

  const activeSkillTotalCount = useMemo(() => {
    if (!activeSkillCatalog) return 0;
    return (
      activeSkillCatalog.playbooks.length +
      (activeSkillCatalog.skills?.length ?? 0) +
      activeSkillCatalog.principles.length +
      (activeSkillCatalog.repoRules?.length ?? 0)
    );
  }, [activeSkillCatalog]);

  const newSlash = useMemo(
    () => getSlashSkillCandidates(meta?.skills, newPrompt),
    [meta?.skills, newPrompt],
  );
  const composerSlash = useMemo(
    () => getSlashSkillCandidates(activeSkillCatalog, composerText, { includeBtw: true }),
    [activeSkillCatalog, composerText],
  );

  useEffect(() => {
    setNewSlashIdx(0);
    setNewSlashDismissed(false);
  }, [newPrompt]);

  useEffect(() => {
    setComposerSlashIdx(0);
    setComposerSlashDismissed(false);
  }, [composerText]);

  const handleInsertSlashFromModal = useCallback(
    (slug: string) => {
      const prefix = `/${slug} `;
      if (selectedId && !showCreate && !showRoutines) {
        setComposerText((prev) => {
          const stripped = prev.replace(/^\/[A-Za-z0-9_-]*\s*/, "");
          return `${prefix}${stripped}`;
        });
        window.setTimeout(() => composerTextareaRef.current?.focus(), 20);
      } else {
        if (showRoutines) openNewSession();
        setNewPrompt((prev) => {
          const stripped = prev.replace(/^\/[A-Za-z0-9_-]*\s*/, "");
          return `${prefix}${stripped}`;
        });
        window.setTimeout(() => newPromptTextareaRef.current?.focus(), 20);
      }
    },
    [selectedId, showCreate, showRoutines, openNewSession],
  );

  const activeSessionsCount = useMemo(
    () => sessions.filter((s) => s.status !== "closed").length,
    [sessions],
  );
  const archivedSessionsCount = useMemo(
    () => sessions.filter((s) => s.status === "closed").length,
    [sessions],
  );

  const filteredSessions = useMemo(() => {
    return sessions.filter((s) => {
      const isArchived = s.status === "closed";
      if (showArchived ? !isArchived : isArchived) return false;
      if (filterVis !== "all" && s.visibility !== filterVis) return false;
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase();
        return (
          s.title.toLowerCase().includes(q) ||
          (s.repo ?? "").toLowerCase().includes(q) ||
          s.classification.toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [sessions, showArchived, filterVis, searchQuery]);

  const groupedSessions = useMemo(
    () => groupSessionsByDate(filteredSessions),
    [filteredSessions],
  );

  const allowedClassificationsForActor = useMemo(() => {
    if (!meta) return [];
    return meta.classifications.filter((c) => meta.actor.classifications.includes(c.id));
  }, [meta]);

  const usableProviders = useMemo(
    () => (meta?.providers ?? []).filter((p) => p.configured && p.models.length > 0),
    [meta?.providers],
  );

  const selectedProviderMeta = useMemo(
    () => usableProviders.find((p) => p.id === newProvider) ?? usableProviders[0],
    [usableProviders, newProvider],
  );

  // Keep (newProvider, newModelId) strictly within currently authenticated/usable providers & models
  const defaultLlmProvider = meta?.defaultLlm.provider;
  const defaultLlmModelId = meta?.defaultLlm.modelId;
  useEffect(() => {
    if (usableProviders.length === 0) {
      setNewProvider("");
      setNewModelId("");
      return;
    }
    const currentProv = usableProviders.find((p) => p.id === newProvider);
    if (currentProv) {
      if (!currentProv.models.some((m) => m.id === newModelId)) {
        const fallbackModel =
          currentProv.id === defaultLlmProvider &&
          defaultLlmModelId &&
          currentProv.models.some((m) => m.id === defaultLlmModelId)
            ? defaultLlmModelId
            : currentProv.models[0].id;
        setNewModelId(fallbackModel);
      }
      return;
    }
    const preferredProv =
      usableProviders.find((p) => p.id === defaultLlmProvider) ?? usableProviders[0];
    const preferredModel =
      preferredProv.id === defaultLlmProvider &&
      defaultLlmModelId &&
      preferredProv.models.some((m) => m.id === defaultLlmModelId)
        ? defaultLlmModelId
        : preferredProv.models[0].id;
    setNewProvider(preferredProv.id);
    setNewModelId(preferredModel);
  }, [usableProviders, newProvider, newModelId, defaultLlmProvider, defaultLlmModelId]);

  const selectedModelMeta = useMemo(
    () => selectedProviderMeta?.models.find((m) => m.id === newModelId),
    [selectedProviderMeta, newModelId],
  );
  const selectedModelThinkingLevels = selectedModelMeta?.thinkingLevels ?? [];
  const defaultThinkingLevel = meta?.defaultLlm.defaultThinkingLevel;

  // Keep newThinkingLevel strictly within the currently selected model's supported levels
  useEffect(() => {
    if (selectedModelThinkingLevels.length === 0) return;
    if (!selectedModelThinkingLevels.includes(newThinkingLevel)) {
      const preferred =
        defaultThinkingLevel && selectedModelThinkingLevels.includes(defaultThinkingLevel)
          ? defaultThinkingLevel
          : selectedModelThinkingLevels.includes("medium")
            ? "medium"
            : selectedModelThinkingLevels[0];
      setNewThinkingLevel(preferred);
    }
  }, [selectedModelThinkingLevels, newThinkingLevel, defaultThinkingLevel]);

  const activeSessionThinkingLevels = useMemo(() => {
    if (!detail) return [];
    if (detail.supportedThinkingLevels && detail.supportedThinkingLevels.length > 0) {
      return detail.supportedThinkingLevels;
    }
    const prov = meta?.providers.find((p) => p.id === detail.session.provider);
    return prov?.models.find((m) => m.id === detail.session.modelId)?.thinkingLevels ?? [];
  }, [detail, meta?.providers]);

  const handleChangeSessionThinkingLevel = useCallback(
    async (nextLevel: ThinkingLevel) => {
      if (!selectedId || updatingThinkingLevel) return;
      setUpdatingThinkingLevel(true);
      try {
        const res = await updateSessionThinkingLevel(effectiveActor, selectedId, nextLevel);
        setDetail((prev) =>
          prev && prev.session.id === selectedId
            ? {
                ...prev,
                session: res.session,
                supportedThinkingLevels: res.supportedThinkingLevels,
              }
            : prev,
        );
      } catch (err) {
        setGlobalError(err instanceof Error ? err.message : String(err));
      } finally {
        setUpdatingThinkingLevel(false);
      }
    },
    [selectedId, updatingThinkingLevel, effectiveActor],
  );

  const forkSelectedProviderMeta = useMemo(
    () => usableProviders.find((p) => p.id === forkProvider),
    [usableProviders, forkProvider],
  );

  const forkChildrenByEntryId = useMemo(() => {
    const map = new Map<number, ForkChildSummary[]>();
    for (const child of detail?.forkChildren ?? []) {
      if (typeof child.forkedAtEntryId === "number") {
        const list = map.get(child.forkedAtEntryId) ?? [];
        list.push(child);
        map.set(child.forkedAtEntryId, list);
      }
    }
    return map;
  }, [detail?.forkChildren]);

  const forkModelThinkingLevels = useMemo(() => {
    const prov = meta?.providers.find((p) => p.id === forkProvider);
    const levels = prov?.models.find((m) => m.id === forkModelId)?.thinkingLevels;
    if (levels && levels.length > 0) return levels;
    if (
      detail &&
      forkProvider === detail.session.provider &&
      forkModelId === detail.session.modelId
    ) {
      return activeSessionThinkingLevels;
    }
    return [];
  }, [meta?.providers, forkProvider, forkModelId, detail, activeSessionThinkingLevels]);

  const openForkModal = useCallback(
    (atEntryId?: number, previewText?: string) => {
      if (!detail) return;
      const sess = detail.session;
      const defaultTitle = sess.title.startsWith("[Fork] ")
        ? sess.title
        : `[Fork] ${sess.title}`;
      setForkTitle(defaultTitle);
      setForkVisibility(sess.visibility);
      setForkProvider(sess.provider);
      setForkModelId(sess.modelId);
      setForkThinkingLevel(
        sess.thinkingLevel ?? meta?.defaultLlm.defaultThinkingLevel ?? "medium",
      );
      setForkError(null);
      setForkModal({
        sessionId: sess.id,
        parentTitle: sess.title,
        atEntryId,
        previewText,
      });
    },
    [detail, meta?.defaultLlm.defaultThinkingLevel],
  );

  async function handleConfirmFork(e?: React.FormEvent) {
    e?.preventDefault();
    if (!forkModal || forking) return;
    setForkError(null);
    setForking(true);
    try {
      const parentSess = detail?.session;
      const changedModel =
        Boolean(forkProvider && forkModelId) &&
        (!parentSess ||
          forkProvider !== parentSess.provider ||
          forkModelId !== parentSess.modelId);
      const { session } = await forkSession(effectiveActor, forkModal.sessionId, {
        ...(forkModal.atEntryId !== undefined ? { atEntryId: forkModal.atEntryId } : {}),
        title: forkTitle.trim() || undefined,
        visibility: forkVisibility,
        ...(changedModel ? { provider: forkProvider, modelId: forkModelId } : {}),
        ...(forkModelThinkingLevels.length > 0 ? { thinkingLevel: forkThinkingLevel } : {}),
      });
      setForkModal(null);
      const updated = await fetchSessions(effectiveActor);
      setSessions(updated.sessions);
      if (updated.usageBySession) setUsageBySession(updated.usageBySession);
      setShowArchived(false);
      openSession(session.id);
    } catch (err) {
      setForkError(err instanceof Error ? err.message : String(err));
    } finally {
      setForking(false);
    }
  }

  async function handleAddNewImages(files: FileList | File[]) {
    const { accepted, error } = await readImagesFromFiles(files, newImages.length);
    if (error) setCreateError(error);
    else if (accepted.length > 0) setCreateError(null);
    if (accepted.length > 0) {
      setNewImages((prev) => [...prev, ...accepted].slice(0, MAX_USER_IMAGES));
    }
  }

  async function handleAddComposerImages(files: FileList | File[]) {
    const { accepted, error } = await readImagesFromFiles(files, composerImages.length);
    if (error) setGlobalError(error);
    if (accepted.length > 0) {
      setComposerImages((prev) => [...prev, ...accepted].slice(0, MAX_USER_IMAGES));
    }
  }

  async function handleCreateSubmit(e?: React.FormEvent) {
    e?.preventDefault();
    if (creating) return;
    if (!newPrompt.trim() && newImages.length === 0 && !newRepo.trim()) {
      setCreateError("指示または画像を入力してください。");
      return;
    }
    setCreateError(null);
    setCreating(true);
    try {
      const { session } = await createSession(effectiveActor, {
        repo: newRepo.trim() || undefined,
        baseBranch: newBaseBranch.trim() || "main",
        visibility: newVisibility,
        classification: newClassification,
        sandboxImage: "base",
        provider: newProvider || undefined,
        modelId: newModelId || undefined,
        thinkingLevel:
          selectedModelThinkingLevels.length > 0 ? newThinkingLevel : undefined,
        initialPrompt: newPrompt.trim() || undefined,
        images: toImageInputs(newImages),
      });
      setShowAdvanced(false);
      setNewRepo("");
      setNewPrompt("");
      setNewImages([]);
      const updated = await fetchSessions(effectiveActor);
      setSessions(updated.sessions);
      if (updated.usageBySession) setUsageBySession(updated.usageBySession);
      setShowArchived(false);
      openSession(session.id);
    } catch (err) {
      setCreateError(err instanceof Error ? err.message : String(err));
    } finally {
      setCreating(false);
    }
  }

  async function handleSend(e?: React.FormEvent) {
    e?.preventDefault();
    if (!selectedId || (!composerText.trim() && composerImages.length === 0) || sending) return;
    const text = composerText.trim();
    const pendingImages = composerImages;

    // `/btw <question>` shortcut: route directly to parallel Side Chat without touching main conversation
    const btwMatch = pendingImages.length === 0 ? text.match(/^\/btw(?:\s+([\s\S]*))?$/i) : null;
    if (btwMatch) {
      const question = (btwMatch[1] ?? "").trim();
      setComposerText("");
      setRightTab("sidechat");
      if (!question) return;
      setSending(true);
      try {
        const res = await sendSideChatMessage(effectiveActor, selectedId, question);
        setDetail((prev) =>
          prev && prev.session.id === selectedId ? { ...prev, sideChat: res.sideChat } : prev,
        );
      } catch (err) {
        setComposerText(text);
        setGlobalError(err instanceof Error ? err.message : String(err));
      } finally {
        setSending(false);
      }
      return;
    }

    setComposerText("");
    setComposerImages([]);
    setSending(true);
    try {
      const dispatchMode = detail?.session.status === "running" ? busyDispatchMode : undefined;
      const res = await sendMessage(
        effectiveActor,
        selectedId,
        text,
        toImageInputs(pendingImages),
        dispatchMode,
      );
      if (Array.isArray(res.queue) || Array.isArray(res.pendingSteers)) {
        setDetail((prev) =>
          prev && prev.session.id === selectedId
            ? {
                ...prev,
                ...(Array.isArray(res.queue) ? { queuedMessages: res.queue } : {}),
                ...(Array.isArray(res.pendingSteers) ? { pendingSteers: res.pendingSteers } : {}),
              }
            : prev,
        );
      }
      if (detail?.session.status === "closed") {
        setShowArchived(false);
        void loadDetail(selectedId);
        void fetchSessions(effectiveActor)
          .then((r) => {
            setSessions(r.sessions);
            if (r.usageBySession) setUsageBySession(r.usageBySession);
          })
          .catch(() => {});
      }
    } catch (err) {
      setComposerText(text);
      setComposerImages(pendingImages);
      setGlobalError(err instanceof Error ? err.message : String(err));
    } finally {
      setSending(false);
    }
  }

  async function handleArchiveSession(sessionId: string) {
    if (managingSession) return;
    setManagingSession(true);
    try {
      await archiveSession(effectiveActor, sessionId);
      const updated = await fetchSessions(effectiveActor);
      setSessions(updated.sessions);
      if (updated.usageBySession) setUsageBySession(updated.usageBySession);
      if (selectedId === sessionId) {
        await loadDetail(sessionId);
      }
    } catch (err) {
      setGlobalError(err instanceof Error ? err.message : String(err));
    } finally {
      setManagingSession(false);
    }
  }

  async function handleUnarchiveSession(sessionId: string) {
    if (managingSession) return;
    setManagingSession(true);
    try {
      await unarchiveSession(effectiveActor, sessionId);
      const updated = await fetchSessions(effectiveActor);
      setSessions(updated.sessions);
      if (updated.usageBySession) setUsageBySession(updated.usageBySession);
      setShowArchived(false);
      if (selectedId === sessionId) {
        await loadDetail(sessionId);
      }
    } catch (err) {
      setGlobalError(err instanceof Error ? err.message : String(err));
    } finally {
      setManagingSession(false);
    }
  }

  async function handleConfirmDelete() {
    if (!confirmDeleteSession || managingSession) return;
    const targetId = confirmDeleteSession.id;
    setManagingSession(true);
    try {
      await deleteSession(effectiveActor, targetId);
      setConfirmDeleteSession(null);
      const updated = await fetchSessions(effectiveActor);
      setSessions(updated.sessions);
      if (updated.usageBySession) setUsageBySession(updated.usageBySession);
      if (selectedId === targetId) {
        setDetail(null);
        openNewSession(true);
      }
    } catch (err) {
      setGlobalError(err instanceof Error ? err.message : String(err));
    } finally {
      setManagingSession(false);
    }
  }

  const isImageArtifact = (artifactPath: string, mimeType?: string): boolean =>
    Boolean(
      mimeType?.startsWith("image/") ||
        /\.(png|jpe?g|gif|webp)$/i.test(artifactPath),
    );

  const buildRawArtifactUrl = (sessionId: string, artifactPath: string): string =>
    `/api/sessions/${encodeURIComponent(sessionId)}/artifact-raw?path=${encodeURIComponent(artifactPath)}${
      effectiveActor ? `&actor=${encodeURIComponent(effectiveActor)}` : ""
    }`;

  async function handleOpenArtifact(art: { path: string; title?: string; mimeType?: string }) {
    if (!selectedId) return;
    if (isImageArtifact(art.path, art.mimeType)) {
      setArtifactModal({
        kind: "image",
        path: art.path,
        title: art.title || art.path,
        rawUrl: buildRawArtifactUrl(selectedId, art.path),
      });
      return;
    }
    try {
      const data = await readArtifact(effectiveActor, selectedId, art.path);
      setArtifactModal({ kind: "text", path: data.path, content: data.content });
    } catch (err) {
      setGlobalError(err instanceof Error ? err.message : String(err));
    }
  }

  const outputsCount =
    (detail?.previews.length ?? 0) +
    (detail?.pullRequests.length ?? 0) +
    (detail?.artifacts.length ?? 0);

  // Production SSO Login Gate (rendered when auth.provider === "oidc" and user has no valid signed session cookie)
  if (authStatus && authStatus.provider === "oidc" && !authStatus.authenticated) {
    const returnTo = `${window.location.pathname}${window.location.search}`;
    const loginHref = `/auth/login?returnTo=${encodeURIComponent(returnTo)}`;
    return (
      <div className="flex min-h-screen flex-col items-center justify-center bg-slate-950 px-6 text-slate-100">
        <div className="w-full max-w-md rounded-2xl border border-slate-800 bg-slate-900/70 p-8 shadow-2xl">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-indigo-500/20 text-indigo-400 ring-1 ring-indigo-500/40">
              <Bot className="h-5 w-5" />
            </div>
            <div>
              <h1 className="text-lg font-semibold text-white">kovin</h1>
              <p className="text-xs text-slate-400">Cloud Coding Agent Harness</p>
            </div>
          </div>

          <p className="mt-5 text-xs leading-relaxed text-slate-300">
            社内 SSO（OIDC）で認証して利用します。ID・パスワード・MFA は IdP（Okta / Keycloak 等）側で処理され、所属グループに応じて情報区分（正社員限定 / パートナー可）が自動で決まります。
          </p>

          <a
            href={loginHref}
            className="mt-6 flex w-full items-center justify-center gap-2 rounded-xl bg-indigo-600 px-4 py-2.5 text-sm font-medium text-white shadow-sm transition hover:bg-indigo-500"
          >
            <LogIn className="h-4 w-4" />
            <span>{authStatus.providerLabel} でログイン</span>
          </a>

          <div className="mt-4 flex items-center justify-center gap-1.5 text-[11px] text-slate-500">
            <ShieldCheck className="h-3.5 w-3.5 text-emerald-500" />
            <span>PKCE (S256) · JWKS 署名検証 · HttpOnly Session Cookie</span>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-slate-950 text-slate-100">
      {/* Top Header Bar */}
      <header className="flex h-13 shrink-0 items-center justify-between border-b border-slate-800/90 bg-slate-900/80 px-4 backdrop-blur">
        <div className="flex items-center gap-3">
          <div className="flex items-center gap-2 font-semibold tracking-tight text-white">
            <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-indigo-500/20 text-indigo-400 ring-1 ring-indigo-500/40">
              <Bot className="h-4 w-4" />
            </div>
            <span className="text-base">kovin</span>
          </div>
          <span className="hidden rounded-md border border-slate-800 bg-slate-950 px-2 py-0.5 text-[11px] text-slate-400 md:inline-block">
            pi-durable · Zero-Cred Sandbox ({meta?.sandboxProvider ?? "..."})
          </span>
          {meta?.slackConnected && (
            <span className="hidden items-center gap-1 rounded-md border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[11px] font-medium text-emerald-300 md:inline-flex">
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
              Slack Socket Mode
            </span>
          )}
        </div>

        {/* Dev Persona Switcher (Enterprise Practice Feature) */}
        <div className="flex items-center gap-2.5">
          <button
            type="button"
            onClick={() => setShowUsageDashboard(true)}
            title="コスト・トークン利用状況ダッシュボードを開く"
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-800 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-300 hover:border-amber-500/40 hover:text-white"
          >
            <Coins className="h-3.5 w-3.5 text-amber-400" />
            <span className="font-mono">
              {formatUsd(
                Object.values(usageBySession).reduce((acc, u) => acc + u.costTotal, 0),
              )}
            </span>
          </button>

          <button
            type="button"
            onClick={() => setShowMcp(true)}
            title="ホスト側 MCP サーバー接続状況とツール一覧を表示"
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-800 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-300 hover:border-emerald-500/40 hover:text-white"
          >
            <Plug
              className={`h-3.5 w-3.5 ${
                mcpServers.some((s) => s.status === "error")
                  ? "text-rose-400"
                  : mcpServers.some((s) => s.status === "connected")
                    ? "text-emerald-400"
                    : "text-slate-400"
              }`}
            />
            <span>
              MCP (
              {mcpServers.filter((s) => s.status === "connected").length}
              {mcpServers.length > 0 ? `/${mcpServers.length}` : ""})
            </span>
          </button>

          <button
            type="button"
            onClick={() => setShowSkills(true)}
            title="pstack Playbooks / Skills / Principles の一覧と SKILL.md 本文を表示"
            className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-slate-800 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-300 hover:border-indigo-500/40 hover:text-white"
          >
            <BookOpen className="h-3.5 w-3.5 text-indigo-400" />
            <span>スキル ({activeSkillTotalCount})</span>
          </button>

          {authStatus?.provider === "oidc" ? (
            <div className="flex items-center gap-2">
              {(() => {
                const slackLink = authStatus.linkedIdentities?.find((l) => l.provider === "slack");
                if (!slackLink) return null;
                return (
                  <div className="hidden items-center gap-1.5 rounded-lg border border-sky-500/30 bg-sky-500/10 px-2.5 py-1 text-[11px] text-sky-200 sm:flex">
                    <span>Slack: {slackLink.externalUserName ?? slackLink.externalUserId}</span>
                    <button
                      type="button"
                      title="Slack アカウント連携を解除"
                      onClick={() => {
                        void unlinkIdentity(effectiveActor, "slack")
                          .then(() => loadMetaAndSessions(actorId))
                          .catch((err) =>
                            setGlobalError(err instanceof Error ? err.message : String(err)),
                          );
                      }}
                      className="rounded px-1 text-[10px] text-sky-300/80 hover:bg-sky-500/20 hover:text-white"
                    >
                      解除
                    </button>
                  </div>
                );
              })()}
              <div className="flex items-center gap-2 rounded-lg border border-slate-700/80 bg-slate-950 px-2.5 py-1">
                <ShieldCheck className="h-3.5 w-3.5 text-emerald-400" />
                <span className="text-xs font-medium text-slate-100">
                  {meta?.actor.name ?? authStatus.actor?.name}
                </span>
                <ClassificationBadge
                  classification={
                    meta?.actor.classifications[meta.actor.classifications.length - 1] ?? "partner"
                  }
                  label={
                    classificationMap.get(
                      meta?.actor.classifications[meta.actor.classifications.length - 1] ?? "partner",
                    )?.label
                  }
                />
              </div>
              <a
                href="/auth/logout"
                title="ログアウト"
                className="inline-flex items-center gap-1 rounded-lg border border-slate-800 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-300 hover:border-slate-700 hover:text-white"
              >
                <LogOut className="h-3.5 w-3.5" />
                <span>ログアウト</span>
              </a>
            </div>
          ) : (
            <div className="flex items-center gap-2 rounded-lg border border-slate-700/80 bg-slate-950 px-2.5 py-1">
              <ShieldCheck className="h-3.5 w-3.5 text-emerald-400" />
              <span className="text-[11px] text-slate-400">権限ロール切替 (Dev):</span>
              <select
                aria-label="ロール切替"
                value={actorId}
                onChange={(e) => setActorId(e.target.value)}
                className="bg-transparent text-xs font-medium text-slate-100 focus:outline-none"
              >
                {(meta?.actors ?? []).map((a) => (
                  <option key={a.id} value={a.id} className="bg-slate-900 text-slate-100">
                    {a.name} [{a.classifications.join(", ")}]
                  </option>
                ))}
              </select>
            </div>
          )}
        </div>
      </header>

      {globalError && (
        <div className="flex items-center justify-between border-b border-rose-500/30 bg-rose-950/60 px-4 py-2 text-xs text-rose-200">
          <div className="flex items-center gap-2">
            <ShieldAlert className="h-4 w-4 shrink-0 text-rose-400" />
            <span>{globalError}</span>
          </div>
          <button type="button" onClick={() => setGlobalError(null)} className="text-rose-300 hover:text-white">
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* 3-Pane Workspace */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* LEFT SIDEBAR: Navigation + Session List */}
        <aside className="flex w-72 shrink-0 flex-col border-r border-slate-800/90 bg-slate-900/40">
          {/* Primary Navigation */}
          <nav className="space-y-1 border-b border-slate-800/80 p-2.5">
            <button
              type="button"
              onClick={() => openNewSession()}
              className={`flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-xs font-medium transition ${
                showCreate && !showRoutines
                  ? "bg-indigo-600/20 text-white ring-1 ring-indigo-500/40"
                  : "text-slate-200 hover:bg-slate-800/70 hover:text-white"
              }`}
            >
              <SquarePen className="h-4 w-4 shrink-0 text-indigo-400" />
              <span>新規セッション</span>
            </button>

            <button
              type="button"
              onClick={() => setShowSearchModal(true)}
              title="過去セッションのメッセージ・エラーを横断検索 (Ctrl+K / ⌘K)"
              className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-xs font-medium transition ${
                showSearchModal
                  ? "bg-indigo-600/20 text-white ring-1 ring-indigo-500/40"
                  : "text-slate-200 hover:bg-slate-800/70 hover:text-white"
              }`}
            >
              <span className="flex items-center gap-2.5">
                <Search className="h-4 w-4 shrink-0 text-slate-400" />
                <span>検索</span>
              </span>
              <kbd className="rounded border border-slate-700/80 bg-slate-950 px-1.5 py-0.5 font-mono text-[10px] text-slate-400">
                ⌘K
              </kbd>
            </button>

            <button
              type="button"
              onClick={() => openRoutines()}
              className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-xs font-medium transition ${
                showRoutines
                  ? "bg-indigo-600/20 text-white ring-1 ring-indigo-500/40"
                  : "text-slate-200 hover:bg-slate-800/70 hover:text-white"
              }`}
            >
              <span className="flex items-center gap-2.5">
                <Repeat
                  className={`h-4 w-4 shrink-0 ${
                    showRoutines
                      ? "text-indigo-400"
                      : scheduledJobs.some((j) => j.enabled)
                        ? "text-sky-400"
                        : "text-slate-400"
                  }`}
                />
                <span>ルーティン</span>
              </span>
              {scheduledJobs.length > 0 && (
                <span className="rounded-full bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-slate-300">
                  {scheduledJobs.filter((j) => j.enabled).length}
                </span>
              )}
            </button>
          </nav>

          <div className="space-y-2 border-b border-slate-800/80 p-3">
            <div className="relative">
              <Search className="pointer-events-none absolute top-2 left-2.5 h-3.5 w-3.5 text-slate-500" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="セッション・リポ検索..."
                className="w-full rounded-lg border border-slate-800 bg-slate-950 py-1.5 pr-3 pl-8 text-xs text-slate-200 placeholder:text-slate-500 focus:border-indigo-500 focus:outline-none"
              />
            </div>

            <div className="grid grid-cols-3 gap-1 rounded-lg bg-slate-950 p-1 text-[11px]">
              {(["all", "team", "personal"] as const).map((tab) => (
                <button
                  key={tab}
                  type="button"
                  onClick={() => setFilterVis(tab)}
                  className={`rounded-md py-1 font-medium transition ${
                    filterVis === tab
                      ? "bg-slate-800 text-white"
                      : "text-slate-400 hover:text-slate-200"
                  }`}
                >
                  {tab === "all" ? "すべて" : tab === "team" ? "チーム" : "パーソナル"}
                </button>
              ))}
            </div>

            <div className="grid grid-cols-2 gap-1 rounded-lg bg-slate-950 p-1 text-[11px]">
              <button
                type="button"
                onClick={() => setShowArchived(false)}
                className={`rounded-md py-1 font-medium transition ${
                  !showArchived
                    ? "bg-slate-800 text-white"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                進行中 ({activeSessionsCount})
              </button>
              <button
                type="button"
                onClick={() => setShowArchived(true)}
                className={`inline-flex items-center justify-center gap-1 rounded-md py-1 font-medium transition ${
                  showArchived
                    ? "bg-slate-800 text-white"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                <Archive className="h-3 w-3" />
                アーカイブ ({archivedSessionsCount})
              </button>
            </div>
          </div>

          <div className="flex-1 overflow-y-auto p-2">
            {groupedSessions.length === 0 ? (
              <div className="px-3 py-8 text-center text-xs text-slate-500">
                {showArchived
                  ? "アーカイブ済みのセッションはありません。"
                  : `現在のロール（${meta?.actor.name}）で閲覧可能なセッションはありません。`}
              </div>
            ) : (
              <div className="space-y-3">
                {groupedSessions.map((group) => (
                  <div key={group.key}>
                    <div className="px-2.5 pt-1 pb-1 text-[11px] font-medium text-slate-500">
                      {group.label}
                    </div>
                    <div className="space-y-1">
                      {group.sessions.map((s) => {
                        const active = s.id === selectedId && !showCreate && !showRoutines;
                        const clsLabel =
                          classificationMap.get(s.classification)?.label ?? s.classification;
                        return (
                          <button
                            key={s.id}
                            type="button"
                            onClick={() => openSession(s.id)}
                            className={`w-full rounded-lg border px-2.5 py-2 text-left transition ${
                              active
                                ? "border-indigo-500/50 bg-indigo-500/10"
                                : "border-transparent hover:bg-slate-800/60"
                            }`}
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="flex min-w-0 items-center gap-1 text-xs font-medium text-slate-100">
                                {s.forkedFromSessionId && (
                                  <GitFork
                                    className="h-3 w-3 shrink-0 text-emerald-400"
                                    aria-label="分岐セッション"
                                  />
                                )}
                                <span className="truncate">{s.title}</span>
                              </span>
                              {s.status === "closed" ? (
                                <span className="shrink-0 rounded bg-slate-800 px-1.5 py-0.5 text-[9px] text-slate-400">
                                  アーカイブ
                                </span>
                              ) : (
                                <StatusDot status={s.status} />
                              )}
                            </div>
                            <div className="mt-1 flex items-center gap-1.5 text-[11px] text-slate-400">
                              {s.visibility === "personal" ? (
                                <Lock className="h-3 w-3 text-slate-400" />
                              ) : (
                                <Users className="h-3 w-3 text-indigo-400" />
                              )}
                              <span className="truncate">{s.repo || "Org 横断"}</span>
                            </div>
                            <div className="mt-1.5 flex items-center justify-between gap-2">
                              <ClassificationBadge
                                classification={s.classification}
                                label={clsLabel}
                              />
                              <div className="flex items-center gap-1.5 text-[10px]">
                                {usageBySession[s.id] && usageBySession[s.id].costTotal > 0 && (
                                  <span className="font-mono text-amber-300/90">
                                    {formatUsd(usageBySession[s.id].costTotal)}
                                  </span>
                                )}
                                <span className="text-slate-500">{formatTime(s.updatedAt)}</span>
                              </div>
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </aside>

        {/* CENTER PANE: Routines View, Access Denied / 404, One-Box Start, OR Live Session Stream */}
        <main className="flex min-w-0 flex-1 flex-col bg-slate-950">
          {showRoutines && meta ? (
            <RoutinesView
              actorId={effectiveActor}
              meta={meta}
              initialJobs={scheduledJobs}
              onSelectSession={(sid) => {
                void fetchSessions(effectiveActor)
                  .then((r) => {
                    setSessions(r.sessions);
                    if (r.usageBySession) setUsageBySession(r.usageBySession);
                  })
                  .catch(() => {});
                openSession(sid);
              }}
              onJobsChanged={setScheduledJobs}
            />
          ) : !showCreate && sessionLoadError ? (
            <div className="flex flex-1 flex-col items-center justify-center px-6 py-10">
              <div className="w-full max-w-md rounded-2xl border border-rose-500/30 bg-rose-950/30 p-6 text-center">
                <ShieldAlert className="mx-auto h-10 w-10 text-rose-400" />
                <h2 className="mt-3 text-base font-semibold text-white">
                  {sessionLoadError.status === 403
                    ? "このセッションを閲覧する権限がありません (403)"
                    : "セッションが見つかりません (404)"}
                </h2>
                <p className="mt-2 text-xs leading-relaxed text-rose-200/90">
                  {sessionLoadError.message}
                </p>
                <div className="mt-5 flex justify-center gap-2">
                  <button
                    type="button"
                    onClick={() => openNewSession()}
                    className="rounded-lg bg-indigo-600 px-4 py-2 text-xs font-medium text-white hover:bg-indigo-500"
                  >
                    新規セッションへ戻る
                  </button>
                </div>
              </div>
            </div>
          ) : showCreate || !detail ? (
            <div className="flex flex-1 flex-col items-center justify-center overflow-y-auto px-6 py-10">
              <div className="w-full max-w-2xl">
                <div className="mb-6 flex items-end justify-between">
                  <div>
                    <h1 className="text-xl font-semibold tracking-tight text-white">
                      何を進めますか？
                    </h1>
                    <p className="mt-1 text-xs text-slate-400">
                      指示を書いて Enter で即開始。リポ未指定なら許可 Org 内を横断して必要に応じて自動 clone します。
                    </p>
                  </div>
                  {detail && (
                    <button
                      type="button"
                      onClick={() => setShowCreate(false)}
                      className="rounded-lg border border-slate-800 px-3 py-1.5 text-xs text-slate-300 hover:bg-slate-900"
                    >
                      戻る
                    </button>
                  )}
                </div>

                {createError && (
                  <div className="mb-4 flex items-start gap-2.5 rounded-xl border border-rose-500/40 bg-rose-950/50 p-3.5 text-xs text-rose-200">
                    <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
                    <div>
                      <div className="font-semibold text-rose-100">ポリシーまたは作成エラー</div>
                      <div className="mt-0.5">{createError}</div>
                    </div>
                  </div>
                )}

                <form
                  onSubmit={handleCreateSubmit}
                  onDragOver={(e) => {
                    e.preventDefault();
                    setNewDragOver(true);
                  }}
                  onDragLeave={(e) => {
                    if (e.currentTarget === e.target) setNewDragOver(false);
                  }}
                  onDrop={(e) => {
                    e.preventDefault();
                    setNewDragOver(false);
                    if (e.dataTransfer.files?.length) {
                      void handleAddNewImages(e.dataTransfer.files);
                    }
                  }}
                  className={`relative overflow-visible rounded-2xl border bg-slate-900/70 shadow-xl transition focus-within:border-indigo-500/70 ${
                    newDragOver ? "border-indigo-400 ring-2 ring-indigo-500/40" : "border-slate-700/80"
                  }`}
                >
                  {newSlash.active && !newSlashDismissed && newSlash.items.length > 0 && (
                    <SlashSkillMenu
                      items={newSlash.items}
                      activeIndex={newSlashIdx}
                      onHoverIndex={setNewSlashIdx}
                      onSelect={(skill) => {
                        setNewPrompt(`/${skill.slug} `);
                        setNewSlashDismissed(true);
                        newPromptTextareaRef.current?.focus();
                      }}
                    />
                  )}
                  <input
                    ref={newFileInputRef}
                    type="file"
                    accept="image/png,image/jpeg,image/webp,image/gif"
                    multiple
                    className="hidden"
                    onChange={(e) => {
                      if (e.target.files?.length) {
                        void handleAddNewImages(e.target.files);
                        e.target.value = "";
                      }
                    }}
                  />
                  <textarea
                    ref={newPromptTextareaRef}
                    rows={4}
                    autoFocus
                    value={newPrompt}
                    onChange={(e) => setNewPrompt(e.target.value)}
                    onPaste={(e) => {
                      const files = extractClipboardImageFiles(e.clipboardData);
                      if (files.length > 0) {
                        if (!e.clipboardData.getData("text/plain")) {
                          e.preventDefault();
                        }
                        void handleAddNewImages(files);
                      }
                    }}
                    onKeyDown={(e) => {
                      const menuVisible =
                        newSlash.active && !newSlashDismissed && newSlash.items.length > 0;
                      if (menuVisible) {
                        if (e.key === "ArrowDown") {
                          e.preventDefault();
                          setNewSlashIdx((prev) => (prev + 1) % newSlash.items.length);
                          return;
                        }
                        if (e.key === "ArrowUp") {
                          e.preventDefault();
                          setNewSlashIdx(
                            (prev) => (prev - 1 + newSlash.items.length) % newSlash.items.length,
                          );
                          return;
                        }
                        if (e.key === "Escape") {
                          e.preventDefault();
                          setNewSlashDismissed(true);
                          return;
                        }
                        if (e.key === "Tab" || (e.key === "Enter" && !e.shiftKey)) {
                          e.preventDefault();
                          const chosen = newSlash.items[newSlashIdx] ?? newSlash.items[0];
                          if (chosen) {
                            setNewPrompt(`/${chosen.slug} `);
                            setNewSlashDismissed(true);
                          }
                          return;
                        }
                      }
                      if (e.key === "Enter" && !e.shiftKey) {
                        e.preventDefault();
                        void handleCreateSubmit();
                      }
                    }}
                    placeholder="例: /bugfix ログインが落ちる原因を調べて直して（先頭に / でスキル補完・スクショの Ctrl+V / D&D 添付も可）"
                    className="w-full resize-none bg-transparent px-4 pt-4 pb-2 text-sm leading-relaxed text-white placeholder:text-slate-500 focus:outline-none"
                  />

                  {newImages.length > 0 && (
                    <div className="flex flex-wrap gap-2 px-4 pb-3">
                      {newImages.map((img) => (
                        <div
                          key={img.id}
                          className="group relative h-16 w-16 overflow-hidden rounded-lg border border-slate-700 bg-slate-950"
                          title={`${img.name} (${Math.round(img.sizeBytes / 1024)} KB)`}
                        >
                          <img
                            src={img.previewUrl}
                            alt={img.name}
                            className="h-full w-full object-cover"
                          />
                          <button
                            type="button"
                            onClick={() =>
                              setNewImages((prev) => prev.filter((item) => item.id !== img.id))
                            }
                            aria-label={`${img.name} を削除`}
                            className="absolute top-0.5 right-0.5 flex h-4 w-4 items-center justify-center rounded-full bg-slate-950/85 text-slate-200 hover:bg-rose-600 hover:text-white"
                          >
                            <X className="h-3 w-3" />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}

                  {/* Compact inline controls bar */}
                  <div
                    className={`flex flex-wrap items-center justify-between gap-2 border-t border-slate-800/80 bg-slate-950/50 px-3 py-2 ${
                      showAdvanced ? "" : "rounded-b-2xl"
                    }`}
                  >
                    <div className="flex flex-wrap items-center gap-1.5">
                      {/* Image attach button */}
                      <button
                        type="button"
                        onClick={() => newFileInputRef.current?.click()}
                        disabled={newImages.length >= MAX_USER_IMAGES}
                        title={`画像を添付（最大 ${MAX_USER_IMAGES} 枚・各 5MB まで / Ctrl+V・D&D対応）`}
                        className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] transition disabled:opacity-40 ${
                          newImages.length > 0
                            ? "border-indigo-500/40 bg-indigo-500/10 text-indigo-300"
                            : "border-slate-800 bg-slate-900 text-slate-400 hover:text-slate-200"
                        }`}
                      >
                        <ImageIcon className="h-3 w-3" />
                        <span>{newImages.length > 0 ? `画像 (${newImages.length}/${MAX_USER_IMAGES})` : "画像"}</span>
                      </button>

                      {/* Visibility toggle pill */}
                      <div
                        title="チャット画面の閲覧範囲（チーム共有 / 自分のみ）"
                        className="inline-flex rounded-lg border border-slate-800 bg-slate-900 p-0.5 text-[11px]"
                      >
                        <button
                          type="button"
                          onClick={() => setNewVisibility("team")}
                          className={`inline-flex items-center gap-1 rounded-md px-2 py-1 transition ${
                            newVisibility === "team"
                              ? "bg-indigo-600 text-white"
                              : "text-slate-400 hover:text-slate-200"
                          }`}
                        >
                          <Users className="h-3 w-3" /> チーム
                        </button>
                        <button
                          type="button"
                          onClick={() => setNewVisibility("personal")}
                          className={`inline-flex items-center gap-1 rounded-md px-2 py-1 transition ${
                            newVisibility === "personal"
                              ? "bg-indigo-600 text-white"
                              : "text-slate-400 hover:text-slate-200"
                          }`}
                        >
                          <Lock className="h-3 w-3" /> 個人
                        </button>
                      </div>

                      {/* Classification selector pill (only shows classifications held by current actor) */}
                      <div
                        title="このセッションでエージェントにアクセス許可する情報の機密レベル"
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-800 bg-slate-900 px-2 py-1 text-[11px] text-slate-200"
                      >
                        <Shield className="h-3 w-3 text-indigo-400" />
                        {allowedClassificationsForActor.length <= 1 ? (
                          <span className="font-medium text-slate-200">
                            {allowedClassificationsForActor[0]?.label ?? newClassification}
                          </span>
                        ) : (
                          <select
                            aria-label="情報区分"
                            value={newClassification}
                            onChange={(e) => setNewClassification(e.target.value)}
                            className="bg-transparent text-[11px] font-medium text-slate-100 focus:outline-none"
                          >
                            {allowedClassificationsForActor.map((c) => (
                              <option key={c.id} value={c.id} className="bg-slate-900 text-slate-100">
                                {c.label}
                              </option>
                            ))}
                          </select>
                        )}
                      </div>

                      {/* Searchable GitHub Repository Picker */}
                      <RepoPicker
                        value={newRepo}
                        repos={githubRepos}
                        configured={githubReposConfigured}
                        loading={githubReposLoading}
                        error={githubReposError}
                        onSelect={(fullName, defaultBranch) => {
                          setNewRepo(fullName);
                          if (defaultBranch) {
                            setNewBaseBranch(defaultBranch);
                          }
                        }}
                        onRefresh={() => void loadGitHubRepos(true)}
                      />

                      {/* Inline Base Branch selector (shown when a repository is selected) */}
                      {newRepo.trim() && (
                        <div
                          title="ベースブランチ"
                          className="inline-flex items-center gap-1 rounded-lg border border-slate-800 bg-slate-900 px-2 py-1 text-[11px] text-slate-200"
                        >
                          <GitBranch className="h-3 w-3 shrink-0 text-slate-400" />
                          <select
                            aria-label="ベースブランチ"
                            value={newBaseBranch}
                            onChange={(e) => setNewBaseBranch(e.target.value)}
                            className="max-w-[130px] bg-transparent font-mono text-[11px] text-slate-100 focus:outline-none"
                          >
                            {Array.from(new Set([newBaseBranch, ...repoBranches].filter(Boolean))).map(
                              (branch) => (
                                <option key={branch} value={branch} className="bg-slate-900 text-slate-100">
                                  {branch}
                                </option>
                              ),
                            )}
                          </select>
                        </div>
                      )}

                      {/* Direct Usable Model Picker Pill */}
                      {usableProviders.length > 0 ? (
                        <div
                          title={`認証済みの利用可能なモデルのみ選択できます (${newProvider})`}
                          className="inline-flex items-center gap-1 rounded-lg border border-slate-800 bg-slate-900 px-2 py-1 text-[11px] text-slate-200"
                        >
                          <Bot className="h-3 w-3 shrink-0 text-indigo-400" />
                          <select
                            aria-label="使用モデル"
                            value={`${newProvider}::${newModelId}`}
                            onChange={(e) => {
                              const [pId, mId] = e.target.value.split("::");
                              if (pId) setNewProvider(pId);
                              if (mId) setNewModelId(mId);
                            }}
                            className="max-w-[165px] bg-transparent font-mono text-[11px] text-slate-100 focus:outline-none"
                          >
                            {usableProviders.length === 1
                              ? usableProviders[0].models.map((m) => (
                                  <option
                                    key={m.id}
                                    value={`${usableProviders[0].id}::${m.id}`}
                                    className="bg-slate-900 text-slate-100"
                                  >
                                    {m.id}
                                  </option>
                                ))
                              : usableProviders.map((p) => (
                                  <optgroup key={p.id} label={p.id} className="bg-slate-900 text-slate-300">
                                    {p.models.map((m) => (
                                      <option
                                        key={`${p.id}::${m.id}`}
                                        value={`${p.id}::${m.id}`}
                                        className="bg-slate-900 text-slate-100"
                                      >
                                        {m.id}
                                      </option>
                                    ))}
                                  </optgroup>
                                ))}
                          </select>
                        </div>
                      ) : (
                        <span
                          title="認証済みの LLM プロバイダがありません。kovin login または API キーを設定してください"
                          className="inline-flex items-center gap-1 rounded-lg border border-amber-500/40 bg-amber-500/10 px-2 py-1 text-[11px] text-amber-200"
                        >
                          <AlertTriangle className="h-3 w-3 shrink-0 text-amber-400" />
                          <span>LLM 未認証</span>
                        </span>
                      )}

                      {/* Direct Effort (ThinkingLevel) Picker Pill */}
                      {selectedModelThinkingLevels.length > 0 && (
                        <div
                          title="推論強度（Reasoning Effort）— セッション開始後も途中で変更できます"
                          className="inline-flex items-center gap-1 rounded-lg border border-slate-800 bg-slate-900 px-2 py-1 text-[11px] text-slate-200"
                        >
                          <Gauge className="h-3 w-3 shrink-0 text-sky-400" />
                          <select
                            aria-label="推論強度"
                            value={newThinkingLevel}
                            onChange={(e) => setNewThinkingLevel(e.target.value as ThinkingLevel)}
                            className="bg-transparent font-mono text-[11px] text-slate-100 focus:outline-none"
                          >
                            {selectedModelThinkingLevels.map((lvl) => (
                              <option key={lvl} value={lvl} className="bg-slate-900 text-slate-100">
                                {EFFORT_LABELS[lvl] ?? lvl}
                              </option>
                            ))}
                          </select>
                        </div>
                      )}

                      {/* Advanced options toggle (Model details / Custom Branch) */}
                      <button
                        type="button"
                        onClick={() => setShowAdvanced((v) => !v)}
                        className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] transition ${
                          showAdvanced
                            ? "border-indigo-500/40 bg-indigo-500/10 text-indigo-300"
                            : "border-slate-800 bg-slate-900 text-slate-400 hover:text-slate-200"
                        }`}
                      >
                        <Settings2 className="h-3 w-3" />
                        <span>詳細</span>
                        {showAdvanced ? (
                          <ChevronUp className="h-3 w-3" />
                        ) : (
                          <ChevronDown className="h-3 w-3" />
                        )}
                      </button>
                    </div>

                    <button
                      type="submit"
                      disabled={
                        creating ||
                        usableProviders.length === 0 ||
                        (!newPrompt.trim() && newImages.length === 0 && !newRepo.trim())
                      }
                      className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-3.5 py-1.5 text-xs font-medium text-white shadow-sm transition hover:bg-indigo-500 disabled:opacity-40"
                    >
                      <Send className="h-3.5 w-3.5" />
                      {creating ? "起動中..." : "開始"}
                    </button>
                  </div>

                  {/* Collapsible Advanced Options */}
                  {showAdvanced && (
                    <div className="space-y-3 rounded-b-2xl border-t border-slate-800 bg-slate-950/80 p-4 text-xs">
                      <div>
                        <div className="mb-1.5 flex items-center justify-between gap-2">
                          <label className="text-[11px] font-medium text-slate-400">
                            利用可能なモデル（認証済みプロバイダのみ）
                          </label>
                          {selectedProviderMeta && (
                            <span className="inline-flex items-center gap-1 rounded border border-emerald-500/30 bg-emerald-500/10 px-1.5 py-0.5 font-mono text-[10px] text-emerald-300">
                              <Check className="h-2.5 w-2.5" />
                              {selectedProviderMeta.id}
                              {selectedProviderMeta.authType === "oauth"
                                ? " (OAuth)"
                                : selectedProviderMeta.authType === "api_key"
                                  ? " (API Key)"
                                  : ""}
                            </span>
                          )}
                        </div>
                        {usableProviders.length === 0 ? (
                          <div className="rounded-lg border border-amber-500/30 bg-amber-950/30 px-3 py-2 text-[11px] text-amber-200">
                            認証済みの LLM プロバイダがありません。<code className="rounded bg-slate-900 px-1">kovin login</code> を実行するか、API キー環境変数を設定してください。
                          </div>
                        ) : (
                          <div className="flex gap-2">
                            {usableProviders.length > 1 && (
                              <select
                                aria-label="LLM プロバイダ"
                                value={newProvider}
                                onChange={(e) => {
                                  const pId = e.target.value;
                                  setNewProvider(pId);
                                  const firstModel =
                                    usableProviders.find((p) => p.id === pId)?.models[0]?.id ?? "";
                                  setNewModelId(firstModel);
                                }}
                                className="w-1/2 rounded-lg border border-slate-800 bg-slate-900 px-2.5 py-1.5 text-[11px] text-white focus:border-indigo-500 focus:outline-none"
                              >
                                {usableProviders.map((p) => (
                                  <option key={p.id} value={p.id}>
                                    {p.id} ({p.authType === "oauth" ? "OAuth" : p.authType === "api_key" ? "API Key" : "ready"})
                                  </option>
                                ))}
                              </select>
                            )}
                            <select
                              aria-label="モデル"
                              value={newModelId}
                              onChange={(e) => setNewModelId(e.target.value)}
                              className={`${usableProviders.length > 1 ? "w-1/2" : "w-full"} rounded-lg border border-slate-800 bg-slate-900 px-2.5 py-1.5 font-mono text-[11px] text-white focus:border-indigo-500 focus:outline-none`}
                            >
                              {(selectedProviderMeta?.models ?? []).map((m) => (
                                <option key={m.id} value={m.id}>
                                  {m.id}
                                  {m.contextWindow ? ` (${formatTokens(m.contextWindow)} ctx)` : ""}
                                </option>
                              ))}
                            </select>
                          </div>
                        )}
                      </div>

                      {selectedModelThinkingLevels.length > 0 && (
                        <div>
                          <label className="mb-1.5 block text-[11px] font-medium text-slate-400">
                            推論強度 (Effort)
                          </label>
                          <div className="flex flex-wrap gap-1.5">
                            {selectedModelThinkingLevels.map((lvl) => (
                              <button
                                key={lvl}
                                type="button"
                                onClick={() => setNewThinkingLevel(lvl)}
                                className={`rounded-lg border px-2.5 py-1 font-mono text-[11px] transition ${
                                  newThinkingLevel === lvl
                                    ? "border-sky-500/60 bg-sky-500/15 text-sky-200"
                                    : "border-slate-800 bg-slate-900 text-slate-400 hover:border-slate-700 hover:text-slate-200"
                                }`}
                              >
                                {EFFORT_LABELS[lvl] ?? lvl}
                              </button>
                            ))}
                          </div>
                        </div>
                      )}

                      {newRepo.trim() && (
                        <div>
                          <label className="mb-1 block text-[11px] font-medium text-slate-400">
                            ベースブランチ（直接入力も可）
                          </label>
                          <input
                            type="text"
                            list="kovin-base-branch-list"
                            value={newBaseBranch}
                            onChange={(e) => setNewBaseBranch(e.target.value)}
                            className="w-full rounded-lg border border-slate-800 bg-slate-900 px-2.5 py-1.5 font-mono text-xs text-white focus:border-indigo-500 focus:outline-none"
                          />
                          <datalist id="kovin-base-branch-list">
                            {repoBranches.map((b) => (
                              <option key={b} value={b} />
                            ))}
                          </datalist>
                        </div>
                      )}
                    </div>
                  )}
                </form>

                {/* Subtle scope & guardrail footer below composer */}
                <div className="mt-3 flex flex-wrap items-center justify-between gap-2 px-1 text-[11px] text-slate-500">
                  <div>
                    <span>GitHub 対象範囲: </span>
                    <code className="text-slate-400">
                      {(meta?.allowedRepos ?? []).length > 0
                        ? meta!.allowedRepos.join(", ")
                        : "PAT 権限範囲すべて"}
                    </code>
                  </div>
                  <div>
                    保護ブランチ直push禁止:{" "}
                    <code className="text-slate-400">
                      {(meta?.protectedBranches ?? ["main", "master"]).join(", ")}
                    </code>
                  </div>
                </div>
              </div>
            </div>
          ) : (
            <>
              {/* Active Session Header */}
              <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-slate-800/90 bg-slate-900/40 px-4 py-2.5">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <StatusDot status={detail.session.status} />
                    <h2 className="truncate text-sm font-semibold text-white">{detail.session.title}</h2>
                    {detail.session.status === "closed" && (
                      <span className="shrink-0 whitespace-nowrap rounded-full border border-slate-700 bg-slate-800 px-2 py-0.5 text-[10px] font-medium text-slate-300">
                        アーカイブ済み
                      </span>
                    )}
                    <ClassificationBadge
                      classification={detail.session.classification}
                      label={classificationMap.get(detail.session.classification)?.label}
                    />
                  </div>
                  <div className="mt-0.5 flex min-w-0 items-center gap-2.5 text-[11px] text-slate-400">
                    <span className="inline-flex min-w-0 items-center gap-1 whitespace-nowrap">
                      <GitBranch className="h-3 w-3 shrink-0" />
                      <span className="truncate">
                        {detail.session.repo
                          ? `${detail.session.repo} (${detail.session.baseBranch})`
                          : "Org 横断ワークスペース"}
                      </span>
                    </span>
                    <span className="truncate whitespace-nowrap">
                      {detail.session.provider}/{detail.session.modelId}
                    </span>
                    {detail.usage && detail.usage.turns > 0 && (
                      <button
                        type="button"
                        onClick={() => setRightTab("overview")}
                        title="クリックして右ペインでコスト・トークン内訳を表示"
                        className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border border-slate-700/80 bg-slate-900 px-2 py-0.5 font-mono text-[10px] text-slate-300 transition hover:border-indigo-400/60"
                      >
                        <Coins className="h-2.5 w-2.5 shrink-0 text-amber-400" />
                        <span>{formatUsd(detail.usage.costTotal)}</span>
                        <span className="text-slate-500">·</span>
                        <span>{formatTokens(detail.usage.totalTokens)}</span>
                        <span className="text-slate-500">·</span>
                        <span>{detail.usage.turns}t</span>
                      </button>
                    )}
                  </div>
                </div>

                <div className="flex shrink-0 items-center gap-1.5">
                  <button
                    type="button"
                    disabled={detail.session.status === "running" || forking}
                    title={
                      detail.session.status === "running"
                        ? "実行中のセッションは完了後に分岐できます"
                        : "このセッションの現在地点から別セッションへ分岐 (Fork)"
                    }
                    onClick={() => openForkModal()}
                    className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-emerald-500/35 bg-emerald-500/10 px-2.5 py-1 text-xs text-emerald-300 hover:bg-emerald-500/20 hover:text-emerald-200 disabled:opacity-40"
                  >
                    <GitFork className="h-3 w-3 shrink-0" /> Fork
                  </button>
                  <button
                    type="button"
                    title="このセッションの URL をコピー"
                    onClick={() => {
                      void navigator.clipboard?.writeText(window.location.href).then(() => {
                        setCopiedUrl(true);
                        setTimeout(() => setCopiedUrl(false), 1800);
                      });
                    }}
                    className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1 text-xs text-slate-300 hover:bg-slate-800 hover:text-white"
                  >
                    {copiedUrl ? (
                      <>
                        <Check className="h-3 w-3 shrink-0 text-emerald-400" /> コピー済み
                      </>
                    ) : (
                      <>
                        <Link2 className="h-3 w-3 shrink-0" /> URLコピー
                      </>
                    )}
                  </button>
                  {detail.session.status === "running" && (
                    <button
                      type="button"
                      onClick={() => void abortSession(effectiveActor, detail.session.id)}
                      className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-rose-500/40 bg-rose-500/10 px-2.5 py-1 text-xs text-rose-300 hover:bg-rose-500/20"
                    >
                      <Square className="h-3 w-3 shrink-0" /> 停止
                    </button>
                  )}
                  {detail.session.status !== "closed" &&
                    (detail.session.sandboxStatus === "paused" ? (
                      <button
                        type="button"
                        onClick={() =>
                          void resumeSandbox(effectiveActor, detail.session.id).then(() =>
                            loadDetail(detail.session.id),
                          )
                        }
                        className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-emerald-500/40 bg-emerald-500/10 px-2.5 py-1 text-xs text-emerald-300 hover:bg-emerald-500/20"
                      >
                        <Play className="h-3 w-3 shrink-0" /> Sandbox再開
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() =>
                          void pauseSandbox(effectiveActor, detail.session.id).then(() =>
                            loadDetail(detail.session.id),
                          )
                        }
                        className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1 text-xs text-slate-300 hover:bg-slate-800"
                      >
                        <Pause className="h-3 w-3 shrink-0" /> 一時停止
                      </button>
                    ))}
                  {meta &&
                    (detail.session.ownerId === meta.actor.id || meta.actor.role === "admin") && (
                      <>
                        {detail.session.status === "closed" ? (
                          <button
                            type="button"
                            disabled={managingSession}
                            onClick={() => void handleUnarchiveSession(detail.session.id)}
                            title="アーカイブから復元"
                            className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-emerald-500/40 bg-emerald-500/10 px-2.5 py-1 text-xs text-emerald-300 hover:bg-emerald-500/20 disabled:opacity-40"
                          >
                            <ArchiveRestore className="h-3 w-3 shrink-0" /> 復元
                          </button>
                        ) : (
                          <button
                            type="button"
                            disabled={managingSession}
                            onClick={() => void handleArchiveSession(detail.session.id)}
                            title="コンテナを停止してアーカイブ（履歴とボリュームは保持されます）"
                            className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1 text-xs text-slate-300 hover:bg-slate-800 hover:text-white disabled:opacity-40"
                          >
                            <Archive className="h-3 w-3 shrink-0" /> アーカイブ
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={managingSession}
                          onClick={() => setConfirmDeleteSession(detail.session)}
                          title="セッション・コンテナ・ボリュームを完全削除"
                          className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-slate-700 bg-slate-900 px-2 py-1 text-xs text-slate-400 hover:border-rose-500/50 hover:bg-rose-950/40 hover:text-rose-300 disabled:opacity-40"
                        >
                          <Trash2 className="h-3 w-3 shrink-0" />
                        </button>
                      </>
                    )}
                </div>
              </div>

              {/* Event Timeline */}
              <div className="flex-1 overflow-y-auto px-5 py-4">
                <div className="mx-auto max-w-3xl space-y-3">
                  {detail.events.length === 0 && !streamDelta && !streamThinking && (
                    <div className="rounded-xl border border-dashed border-slate-800 p-6 text-center text-xs text-slate-500">
                      サンドボックスが起動しました。下の入力欄から作業を指示してください。
                    </div>
                  )}

                  {(() => {
                    const seenToolStartCalls = new Set<string>();
                    return detail.events.map((evt) => {
                    if (evt.kind === "user") {
                      const text = String(evt.payload.text ?? "");
                      const activatedSkill =
                        evt.payload.activatedSkill &&
                        typeof evt.payload.activatedSkill === "object"
                          ? (evt.payload.activatedSkill as {
                              name?: string;
                              slug?: string;
                              kind?: string;
                              sourceLabel?: string;
                            })
                          : null;
                      const steered = evt.payload.steered === true;
                      const userImages = Array.isArray(evt.payload.images)
                        ? (evt.payload.images as UserImageRef[]).filter(
                            (img) => img && typeof img.path === "string",
                          )
                        : [];
                      return (
                        <div key={evt.id} className="flex justify-end">
                          <div
                            className={`max-w-[85%] space-y-2 rounded-2xl rounded-tr-sm px-4 py-2.5 text-xs leading-relaxed text-white ${
                              steered
                                ? "border border-sky-400/45 bg-sky-600/90"
                                : "bg-indigo-600/90"
                            }`}
                          >
                            {(steered || activatedSkill?.slug) && (
                              <div className="flex flex-wrap items-center gap-1.5">
                                {steered && (
                                  <span className="inline-flex items-center gap-1 rounded-md border border-sky-200/45 bg-sky-950/50 px-1.5 py-0.5 text-[10px] font-medium text-sky-100">
                                    <Zap className="h-2.5 w-2.5 text-sky-200" />
                                    割り込み指示
                                  </span>
                                )}
                                {activatedSkill?.slug && (
                                  <>
                                    <span className="inline-flex items-center gap-1 rounded-md border border-indigo-300/40 bg-indigo-950/50 px-1.5 py-0.5 font-mono text-[10px] font-medium text-indigo-100">
                                      <Sparkles className="h-2.5 w-2.5 text-indigo-200" />
                                      /{activatedSkill.slug}
                                    </span>
                                    {activatedSkill.name && (
                                      <span className="font-mono text-[10px] text-indigo-100/75">
                                        {activatedSkill.name}
                                        {activatedSkill.sourceLabel && activatedSkill.sourceLabel !== "builtin"
                                          ? ` · ${activatedSkill.sourceLabel}`
                                          : ""}
                                      </span>
                                    )}
                                  </>
                                )}
                              </div>
                            )}
                            {userImages.length > 0 && (
                              <div className="flex flex-wrap gap-2">
                                {userImages.map((img, idx) => {
                                  const rawUrl = buildRawArtifactUrl(detail.session.id, img.path);
                                  return (
                                    <button
                                      key={`${img.path}-${idx}`}
                                      type="button"
                                      onClick={() =>
                                        setArtifactModal({
                                          kind: "image",
                                          path: img.path,
                                          title: img.name || img.path,
                                          rawUrl,
                                        })
                                      }
                                      className="block overflow-hidden rounded-lg border border-indigo-400/40 bg-slate-950/60 transition hover:border-white/70"
                                      title={`${img.name} (${Math.round((img.sizeBytes || 0) / 1024)} KB) — クリックで拡大`}
                                    >
                                      <img
                                        src={rawUrl}
                                        alt={img.name || "添付画像"}
                                        loading="lazy"
                                        className="max-h-48 max-w-60 object-contain"
                                      />
                                    </button>
                                  );
                                })}
                              </div>
                            )}
                            {text && <div className="whitespace-pre-wrap">{text}</div>}
                          </div>
                        </div>
                      );
                    }

                    if (evt.kind === "thinking") {
                      const thinkingText = String(evt.payload.thinking ?? "").trim();
                      if (!thinkingText) return null;
                      return (
                        <details
                          key={evt.id}
                          className="group rounded-xl border border-violet-500/25 bg-violet-950/15 px-3.5 py-2 text-xs"
                        >
                          <summary className="flex cursor-pointer list-none items-center justify-between gap-2 text-violet-200 select-none">
                            <div className="flex min-w-0 items-center gap-2">
                              <Brain className="h-3.5 w-3.5 shrink-0 text-violet-400" />
                              <span className="shrink-0 font-medium text-violet-300">思考プロセス</span>
                              <span className="truncate text-[11px] text-violet-300/65">
                                {thinkingText.replace(/\s+/g, " ").slice(0, 90)}
                              </span>
                            </div>
                            <span className="shrink-0 text-[10px] text-violet-400 group-open:hidden">
                              表示 ▾
                            </span>
                            <span className="hidden shrink-0 text-[10px] text-violet-400 group-open:inline">
                              閉じる ▴
                            </span>
                          </summary>
                          <div className="mt-2 max-h-72 overflow-y-auto border-t border-violet-500/20 pt-2 font-mono text-[11px] leading-relaxed whitespace-pre-wrap text-violet-100/85">
                            {thinkingText}
                          </div>
                        </details>
                      );
                    }

                    if (evt.kind === "fork") {
                      const parentSessionId =
                        typeof evt.payload.parentSessionId === "string"
                          ? evt.payload.parentSessionId
                          : "";
                      const parentTitle =
                        typeof evt.payload.parentTitle === "string"
                          ? evt.payload.parentTitle
                          : parentSessionId;
                      const atEntryId =
                        typeof evt.payload.atEntryId === "number"
                          ? evt.payload.atEntryId
                          : undefined;
                      return (
                        <div
                          key={evt.id}
                          className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-500/30 bg-emerald-950/20 px-3.5 py-2 text-xs text-emerald-200"
                        >
                          <div className="flex min-w-0 items-center gap-2">
                            <GitFork className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                            <span className="font-medium">この時点から分岐しました</span>
                            {atEntryId !== undefined && (
                              <span className="rounded-full border border-emerald-500/30 bg-emerald-500/15 px-1.5 py-0.5 font-mono text-[10px] text-emerald-300">
                                entry #{atEntryId}
                              </span>
                            )}
                          </div>
                          {parentSessionId && (
                            <button
                              type="button"
                              onClick={() => openSession(parentSessionId)}
                              className="inline-flex max-w-full items-center gap-1 truncate text-[11px] text-emerald-300 underline decoration-emerald-500/40 underline-offset-2 hover:text-emerald-100"
                              title={`分岐元セッションを開く: ${parentTitle}`}
                            >
                              <span className="truncate">分岐元: {parentTitle}</span>
                            </button>
                          )}
                        </div>
                      );
                    }

                    if (evt.kind === "assistant") {
                      const rawText = String(evt.payload.text ?? "");
                      const text = rawText
                        .split(/\r?\n/)
                        .filter((line) => !/^\[tool_call:\s*[^\]]+\]$/.test(line.trim()))
                        .join("\n")
                        .trim();
                      const thinkingText =
                        typeof evt.payload.thinking === "string" ? evt.payload.thinking.trim() : "";
                      const rawEntryId = evt.payload.entryId;
                      const entryId =
                        typeof rawEntryId === "number" && Number.isFinite(rawEntryId) && rawEntryId > 0
                          ? rawEntryId
                          : undefined;
                      const branchChildren =
                        entryId !== undefined ? forkChildrenByEntryId.get(entryId) ?? [] : [];
                      if (!text && !thinkingText) return null;
                      return (
                        <div key={evt.id} className="group/asst rounded-xl border border-slate-800 bg-slate-900/70 px-4 py-3">
                          <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
                            <div className="flex items-center gap-1.5 text-[11px] font-medium text-indigo-400">
                              <Bot className="h-3.5 w-3.5" /> kovin
                            </div>
                            <div className="flex flex-wrap items-center gap-1.5">
                              {branchChildren.map((child) => (
                                <button
                                  key={child.id}
                                  type="button"
                                  onClick={() => openSession(child.id)}
                                  title={`この時点から分岐したセッションを開く: ${child.title}`}
                                  className="inline-flex max-w-44 items-center gap-1 rounded-md border border-emerald-500/35 bg-emerald-950/40 px-2 py-0.5 text-[10px] text-emerald-300 transition hover:border-emerald-400/60 hover:bg-emerald-900/50 hover:text-emerald-100"
                                >
                                  <GitFork className="h-2.5 w-2.5 shrink-0" />
                                  <span className="truncate">{child.title}</span>
                                </button>
                              ))}
                              {entryId !== undefined && (
                                <button
                                  type="button"
                                  disabled={detail.session.status === "running" || forking}
                                  onClick={() => openForkModal(entryId, text.slice(0, 140))}
                                  title="このメッセージ時点から別セッションへ分岐 (Fork)"
                                  className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-slate-700/80 bg-slate-950/80 px-2 py-0.5 text-[10px] text-slate-400 transition hover:border-emerald-500/50 hover:bg-emerald-950/40 hover:text-emerald-300 disabled:opacity-40"
                                >
                                  <GitFork className="h-2.5 w-2.5" />
                                  ここから Fork
                                </button>
                              )}
                            </div>
                          </div>
                          {thinkingText && (
                            <details className="group/think mb-2.5 rounded-lg border border-violet-500/25 bg-violet-950/20 px-3 py-1.5 text-xs">
                              <summary className="flex cursor-pointer list-none items-center justify-between gap-2 text-[11px] text-violet-300 select-none">
                                <span className="inline-flex min-w-0 items-center gap-1.5 font-medium">
                                  <Brain className="h-3 w-3 shrink-0 text-violet-400" />
                                  <span>思考プロセス</span>
                                  <span className="truncate font-normal text-violet-300/60">
                                    ({thinkingText.length.toLocaleString()} 文字)
                                  </span>
                                </span>
                                <span className="shrink-0 text-[10px] text-violet-400 group-open/think:hidden">
                                  表示 ▾
                                </span>
                                <span className="hidden shrink-0 text-[10px] text-violet-400 group-open/think:inline">
                                  閉じる ▴
                                </span>
                              </summary>
                              <div className="mt-2 max-h-72 overflow-y-auto border-t border-violet-500/20 pt-2 font-mono text-[11px] leading-relaxed whitespace-pre-wrap text-violet-100/85">
                                {thinkingText}
                              </div>
                            </details>
                          )}
                          {text && <MarkdownView content={text} />}
                        </div>
                      );
                    }

                    if (evt.kind === "tool_start") {
                      const callId = typeof evt.payload.callId === "string" ? evt.payload.callId : undefined;
                      if (callId) {
                        if (seenToolStartCalls.has(callId)) return null;
                        seenToolStartCalls.add(callId);
                      }
                      const summary = typeof evt.payload.summary === "string" ? evt.payload.summary : "";
                      return (
                        <div
                          key={evt.id}
                          className="flex items-center gap-2 rounded-lg border border-slate-800/80 bg-slate-900/40 px-3 py-1.5 text-[11px] text-slate-400"
                        >
                          <Terminal className="h-3.5 w-3.5 shrink-0 text-sky-400" />
                          <span className="truncate">
                            ツール実行: <code className="text-sky-300">{String(evt.payload.name ?? "")}</code>
                            {summary && (
                              <code className="ml-1.5 text-slate-400">{summary}</code>
                            )}
                          </span>
                        </div>
                      );
                    }

                    if (evt.kind === "tool_end") {
                      const isError = Boolean(evt.payload.isError);
                      const summary = typeof evt.payload.summary === "string" ? evt.payload.summary : "";
                      return (
                        <details
                          key={evt.id}
                          className={`rounded-lg border px-3 py-2 text-[11px] ${
                            isError
                              ? "border-rose-500/30 bg-rose-950/30 text-rose-200"
                              : "border-slate-800 bg-slate-900/50 text-slate-300"
                          }`}
                        >
                          <summary className="flex cursor-pointer items-center gap-2 font-medium">
                            {isError ? (
                              <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-rose-400" />
                            ) : (
                              <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                            )}
                            <span className="truncate">
                              ツール完了: <code>{String(evt.payload.name ?? "")}</code>
                              {summary && (
                                <code className="ml-1.5 font-normal text-slate-400">{summary}</code>
                              )}
                            </span>
                          </summary>
                          <pre className="mt-2 max-h-52 overflow-auto rounded bg-slate-950 p-2 font-mono text-[11px] text-slate-300">
                            {String(evt.payload.output ?? "")}
                          </pre>
                        </details>
                      );
                    }

                    if (evt.kind === "artifact") {
                      const art = evt.payload.artifact as
                        | { path?: string; title?: string; mimeType?: string; sizeBytes?: number }
                        | undefined;
                      if (!art?.path) return null;
                      if (isImageArtifact(art.path, art.mimeType)) {
                        const rawUrl = buildRawArtifactUrl(detail.session.id, art.path);
                        return (
                          <div
                            key={evt.id}
                            className="overflow-hidden rounded-xl border border-slate-800 bg-slate-900/70"
                          >
                            <div className="flex items-center justify-between border-b border-slate-800/80 px-3.5 py-2 text-[11px]">
                              <div className="flex min-w-0 items-center gap-1.5 font-medium text-indigo-300">
                                <ImageIcon className="h-3.5 w-3.5 shrink-0" />
                                <span className="truncate">{art.title || art.path}</span>
                              </div>
                              <span className="shrink-0 text-[10px] text-slate-500">
                                {art.path}
                                {art.sizeBytes ? ` · ${Math.round(art.sizeBytes / 1024)} KB` : ""}
                              </span>
                            </div>
                            <button
                              type="button"
                              onClick={() =>
                                void handleOpenArtifact({
                                  path: art.path!,
                                  title: art.title,
                                  mimeType: art.mimeType,
                                })
                              }
                              className="block w-full cursor-zoom-in bg-slate-950 p-2 text-left"
                            >
                              <img
                                src={rawUrl}
                                alt={art.title || art.path}
                                loading="lazy"
                                className="mx-auto max-h-96 rounded-lg border border-slate-800/80 object-contain"
                              />
                            </button>
                          </div>
                        );
                      }
                      return (
                        <button
                          key={evt.id}
                          type="button"
                          onClick={() =>
                            void handleOpenArtifact({
                              path: art.path!,
                              title: art.title,
                              mimeType: art.mimeType,
                            })
                          }
                          className="flex w-full items-center justify-between gap-2 rounded-lg border border-indigo-500/30 bg-indigo-950/20 px-3 py-2 text-left text-xs text-indigo-200 transition hover:border-indigo-400/60"
                        >
                          <div className="flex min-w-0 items-center gap-2">
                            <FileText className="h-4 w-4 shrink-0 text-indigo-400" />
                            <div className="min-w-0">
                              <div className="truncate font-semibold text-indigo-100">
                                成果物: {art.title || art.path}
                              </div>
                              <div className="truncate text-[10px] text-indigo-300/70">{art.path}</div>
                            </div>
                          </div>
                        </button>
                      );
                    }

                    if (evt.kind === "preview") {
                      const preview = evt.payload.preview as
                        | { port?: number; label?: string; url?: string }
                        | undefined;
                      if (!preview || !preview.port) return null;
                      const previewHref = `/auth/preview-launch/${encodeURIComponent(detail.session.id)}/${preview.port}${
                        effectiveActor ? `?actor=${encodeURIComponent(effectiveActor)}` : ""
                      }`;
                      return (
                        <a
                          key={evt.id}
                          href={previewHref}
                          target="_blank"
                          rel="noreferrer"
                          className="flex items-center justify-between gap-2 rounded-lg border border-sky-500/40 bg-sky-950/30 px-3 py-2 text-xs text-sky-200 transition hover:border-sky-400/70 hover:bg-sky-950/50"
                        >
                          <div className="flex min-w-0 items-center gap-2">
                            <Globe className="h-4 w-4 shrink-0 text-sky-400" />
                            <div className="min-w-0">
                              <div className="truncate font-semibold text-sky-100">
                                プレビュー公開: {preview.label || `Port ${preview.port}`}
                              </div>
                              {preview.url && (
                                <div className="truncate text-[10px] text-sky-300/80">{preview.url}</div>
                              )}
                            </div>
                          </div>
                          <ExternalLink className="h-3.5 w-3.5 shrink-0 text-sky-300" />
                        </a>
                      );
                    }

                    if (evt.kind === "compaction") {
                      const summary = String(evt.payload.summary ?? "");
                      const rawReason = String(evt.payload.reason ?? "manual");
                      const reasonLabel =
                        rawReason === "manual"
                          ? "手動圧縮"
                          : rawReason === "overflow"
                            ? "自動復旧"
                            : "自動圧縮";
                      const beforeTok =
                        typeof evt.payload.beforeTokens === "number"
                          ? evt.payload.beforeTokens
                          : undefined;
                      const afterTok =
                        typeof evt.payload.afterTokens === "number"
                          ? evt.payload.afterTokens
                          : undefined;
                      return (
                        <details
                          key={evt.id}
                          className="group rounded-xl border border-sky-500/30 bg-sky-950/20 px-3.5 py-2.5 text-xs"
                        >
                          <summary className="flex cursor-pointer list-none items-center justify-between gap-2 text-sky-200 select-none">
                            <div className="flex flex-wrap items-center gap-2">
                              <Minimize2 className="h-3.5 w-3.5 shrink-0 text-sky-400" />
                              <span className="font-medium">コンテキストを要約圧縮しました</span>
                              <span className="rounded-full border border-sky-500/30 bg-sky-500/15 px-1.5 py-0.5 text-[10px] text-sky-300">
                                {reasonLabel}
                              </span>
                              {beforeTok !== undefined && afterTok !== undefined && (
                                <span className="font-mono text-[10px] text-sky-300/80">
                                  {formatTokens(beforeTok)} → {formatTokens(afterTok)} tok
                                </span>
                              )}
                            </div>
                            <span className="shrink-0 text-[10px] text-sky-400 group-open:hidden">
                              要約を表示 ▾
                            </span>
                            <span className="hidden shrink-0 text-[10px] text-sky-400 group-open:inline">
                              閉じる ▴
                            </span>
                          </summary>
                          {summary && (
                            <div className="mt-2.5 border-t border-sky-500/20 pt-2.5 text-slate-200">
                              <MarkdownView content={summary} />
                            </div>
                          )}
                        </details>
                      );
                    }

                    if (evt.kind === "policy_audit") {
                      const audit = evt.payload.audit as { allowed?: boolean; action?: string; target?: string; reason?: string } | undefined;
                      if (!audit || audit.allowed) return null;
                      return (
                        <div
                          key={evt.id}
                          className="flex items-start gap-2 rounded-lg border border-amber-500/40 bg-amber-950/40 px-3 py-2 text-[11px] text-amber-200"
                        >
                          <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
                          <div>
                            <div className="font-semibold">
                              プロキシ/ポリシーによりブロック ({audit.action})
                            </div>
                            <div className="text-amber-300/90">{audit.target}</div>
                            {audit.reason && <div className="mt-0.5 text-amber-200/80">{audit.reason}</div>}
                          </div>
                        </div>
                      );
                    }

                    if (evt.kind === "error") {
                      return (
                        <div
                          key={evt.id}
                          className="flex items-start gap-2 rounded-lg border border-rose-500/40 bg-rose-950/40 px-3 py-2 text-xs text-rose-200"
                        >
                          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
                          <span>{String(evt.payload.message ?? evt.payload.detail ?? "エラーが発生しました")}</span>
                        </div>
                      );
                    }

                    return null;
                  });
                  })()}

                  {streamThinking && (
                    <div className="rounded-xl border border-violet-500/35 bg-violet-950/20 px-4 py-3">
                      <div className="mb-1.5 flex items-center gap-1.5 text-[11px] font-medium text-violet-300">
                        <Brain className="h-3.5 w-3.5 animate-pulse text-violet-400" /> 思考中...
                      </div>
                      <div className="max-h-60 overflow-y-auto font-mono text-[11px] leading-relaxed whitespace-pre-wrap text-violet-100/85">
                        {streamThinking}
                      </div>
                    </div>
                  )}

                  {streamDelta && (
                    <div className="rounded-xl border border-indigo-500/30 bg-slate-900/70 px-4 py-3">
                      <div className="mb-1.5 flex items-center gap-1.5 text-[11px] font-medium text-indigo-400">
                        <Bot className="h-3.5 w-3.5 animate-pulse" /> kovin (生成中...)
                      </div>
                      <MarkdownView content={streamDelta} />
                    </div>
                  )}

                  <div ref={timelineEndRef} />
                </div>
              </div>

              {/* Message Composer */}
              <form
                onSubmit={handleSend}
                onDragOver={(e) => {
                  e.preventDefault();
                  setComposerDragOver(true);
                }}
                onDragLeave={(e) => {
                  if (e.currentTarget === e.target) setComposerDragOver(false);
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  setComposerDragOver(false);
                  if (e.dataTransfer.files?.length) {
                    void handleAddComposerImages(e.dataTransfer.files);
                  }
                }}
                className={`shrink-0 border-t border-slate-800/90 bg-slate-900/40 p-3 transition ${
                  composerDragOver ? "bg-indigo-950/30 ring-2 ring-inset ring-indigo-500/50" : ""
                }`}
              >
                <input
                  ref={composerFileInputRef}
                  type="file"
                  accept="image/png,image/jpeg,image/webp,image/gif"
                  multiple
                  className="hidden"
                  onChange={(e) => {
                    if (e.target.files?.length) {
                      void handleAddComposerImages(e.target.files);
                      e.target.value = "";
                    }
                  }}
                />
                <div className="mx-auto max-w-3xl space-y-2">
                  {detail.session.status === "closed" && (
                    <div className="flex items-center gap-1.5 rounded-lg border border-slate-800 bg-slate-950/70 px-3 py-1.5 text-[11px] text-slate-400">
                      <Archive className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                      <span>アーカイブ済みのセッションです。メッセージを送信すると自動的に復元・再開されます。</span>
                    </div>
                  )}

                  {(detail.pendingSteers?.length ?? 0) > 0 && (
                    <div className="rounded-xl border border-sky-500/35 bg-sky-950/25 px-3 py-2 text-xs">
                      <div className="mb-1.5 flex items-center gap-1.5 font-medium text-sky-200">
                        <Zap className="h-3.5 w-3.5 animate-pulse text-sky-400" />
                        <span>割り込み反映待ち ({detail.pendingSteers!.length} 件)</span>
                        <span className="text-[10px] font-normal text-sky-300/75">
                          — 実行中のツール完了直後に自動で差し込まれます
                        </span>
                      </div>
                      <div className="space-y-1">
                        {detail.pendingSteers!.map((st) => (
                          <div
                            key={st.id}
                            className="flex items-center gap-2 rounded-lg border border-sky-500/20 bg-slate-950/80 px-2.5 py-1.5"
                          >
                            <span className="shrink-0 rounded bg-sky-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-sky-300">
                              Steer
                            </span>
                            <span className="truncate text-[11px] text-slate-200">
                              {st.content || "（添付画像のみ）"}
                            </span>
                            {st.images.length > 0 && (
                              <span className="inline-flex shrink-0 items-center gap-0.5 rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-300">
                                <ImageIcon className="h-2.5 w-2.5" />
                                {st.images.length}
                              </span>
                            )}
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {(detail.queuedMessages?.length ?? 0) > 0 && (
                    <div className="rounded-xl border border-amber-500/35 bg-amber-950/25 px-3 py-2 text-xs">
                      <div className="mb-1.5 flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5 font-medium text-amber-200">
                          <ListPlus className="h-3.5 w-3.5 text-amber-400" />
                          <span>実行待ちキュー ({detail.queuedMessages!.length} 件)</span>
                          <span className="text-[10px] font-normal text-amber-300/70">
                            — 現在のターン完了後に順番に自動実行されます
                          </span>
                        </div>
                        {detail.queuedMessages!.length > 1 && selectedId && (
                          <button
                            type="button"
                            onClick={() => {
                              void clearQueuedMessages(effectiveActor, selectedId)
                                .then((r) =>
                                  setDetail((prev) =>
                                    prev && prev.session.id === selectedId
                                      ? { ...prev, queuedMessages: r.queue }
                                      : prev,
                                  ),
                                )
                                .catch((err) =>
                                  setGlobalError(err instanceof Error ? err.message : String(err)),
                                );
                            }}
                            className="text-[10px] text-amber-300/80 hover:text-white"
                          >
                            すべて取消
                          </button>
                        )}
                      </div>
                      <div className="space-y-1">
                        {detail.queuedMessages!.map((q, idx) => (
                          <div
                            key={q.id}
                            className="flex items-center justify-between gap-2 rounded-lg border border-amber-500/20 bg-slate-950/80 px-2.5 py-1.5"
                          >
                            <div className="flex min-w-0 items-center gap-2">
                              <span className="shrink-0 rounded bg-amber-500/20 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-amber-300">
                                #{idx + 1}
                              </span>
                              <span className="truncate text-[11px] text-slate-200">
                                {q.content || "（添付画像のみ）"}
                              </span>
                              {q.images.length > 0 && (
                                <span className="inline-flex shrink-0 items-center gap-0.5 rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-300">
                                  <ImageIcon className="h-2.5 w-2.5" />
                                  {q.images.length}
                                </span>
                              )}
                            </div>
                            <div className="flex shrink-0 items-center gap-1">
                              <button
                                type="button"
                                title="今すぐ割り込み指示 (Steer) に昇格して次のツール完了直後に反映"
                                onClick={() => {
                                  if (!selectedId) return;
                                  void promoteQueuedMessageToSteer(effectiveActor, selectedId, q.id)
                                    .then((r) =>
                                      setDetail((prev) =>
                                        prev && prev.session.id === selectedId
                                          ? {
                                              ...prev,
                                              queuedMessages: r.queue,
                                              pendingSteers: r.pendingSteers,
                                            }
                                          : prev,
                                      ),
                                    )
                                    .catch((err) =>
                                      setGlobalError(
                                        err instanceof Error ? err.message : String(err),
                                      ),
                                    );
                                }}
                                className="inline-flex shrink-0 items-center gap-0.5 whitespace-nowrap rounded border border-sky-500/35 bg-sky-500/10 px-1.5 py-0.5 text-[10px] text-sky-300 transition hover:bg-sky-500/25 hover:text-sky-100"
                              >
                                <Zap className="h-2.5 w-2.5" />
                                今すぐ割り込む
                              </button>
                              <button
                                type="button"
                                title="キューから取り消す"
                                aria-label="キューから取り消す"
                                onClick={() => {
                                  if (!selectedId) return;
                                  void cancelQueuedMessage(effectiveActor, selectedId, q.id)
                                    .then((r) =>
                                      setDetail((prev) =>
                                        prev && prev.session.id === selectedId
                                          ? { ...prev, queuedMessages: r.queue }
                                          : prev,
                                      ),
                                    )
                                    .catch((err) =>
                                      setGlobalError(
                                        err instanceof Error ? err.message : String(err),
                                      ),
                                    );
                                }}
                                className="shrink-0 rounded p-0.5 text-slate-400 hover:bg-rose-500/20 hover:text-rose-300"
                              >
                                <X className="h-3.5 w-3.5" />
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {composerImages.length > 0 && (
                    <div className="flex flex-wrap gap-2">
                      {composerImages.map((img) => (
                        <div
                          key={img.id}
                          className="group relative h-14 w-14 overflow-hidden rounded-lg border border-slate-700 bg-slate-950"
                          title={`${img.name} (${Math.round(img.sizeBytes / 1024)} KB)`}
                        >
                          <img
                            src={img.previewUrl}
                            alt={img.name}
                            className="h-full w-full object-cover"
                          />
                          <button
                            type="button"
                            onClick={() =>
                              setComposerImages((prev) => prev.filter((item) => item.id !== img.id))
                            }
                            aria-label={`${img.name} を削除`}
                            className="absolute top-0.5 right-0.5 flex h-4 w-4 items-center justify-center rounded-full bg-slate-950/85 text-slate-200 hover:bg-rose-600 hover:text-white"
                          >
                            <X className="h-3 w-3" />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}

                  <div className="relative rounded-2xl border border-slate-700/90 bg-slate-950 transition focus-within:border-indigo-500/80">
                    {composerSlash.active &&
                      !composerSlashDismissed &&
                      composerSlash.items.length > 0 && (
                        <SlashSkillMenu
                          items={composerSlash.items}
                          activeIndex={composerSlashIdx}
                          onHoverIndex={setComposerSlashIdx}
                          onSelect={(skill) => {
                            setComposerText(`/${skill.slug} `);
                            setComposerSlashDismissed(true);
                            composerTextareaRef.current?.focus();
                          }}
                        />
                      )}
                    <textarea
                      ref={composerTextareaRef}
                      rows={2}
                      value={composerText}
                      onChange={(e) => setComposerText(e.target.value)}
                      onPaste={(e) => {
                        const files = extractClipboardImageFiles(e.clipboardData);
                        if (files.length > 0) {
                          if (!e.clipboardData.getData("text/plain")) {
                            e.preventDefault();
                          }
                          void handleAddComposerImages(files);
                        }
                      }}
                      onKeyDown={(e) => {
                        const menuVisible =
                          composerSlash.active &&
                          !composerSlashDismissed &&
                          composerSlash.items.length > 0;
                        if (menuVisible) {
                          if (e.key === "ArrowDown") {
                            e.preventDefault();
                            setComposerSlashIdx(
                              (prev) => (prev + 1) % composerSlash.items.length,
                            );
                            return;
                          }
                          if (e.key === "ArrowUp") {
                            e.preventDefault();
                            setComposerSlashIdx(
                              (prev) =>
                                (prev - 1 + composerSlash.items.length) %
                                composerSlash.items.length,
                            );
                            return;
                          }
                          if (e.key === "Escape") {
                            e.preventDefault();
                            setComposerSlashDismissed(true);
                            return;
                          }
                          if (e.key === "Tab" || (e.key === "Enter" && !e.shiftKey)) {
                            e.preventDefault();
                            const chosen =
                              composerSlash.items[composerSlashIdx] ?? composerSlash.items[0];
                            if (chosen) {
                              setComposerText(`/${chosen.slug} `);
                              setComposerSlashDismissed(true);
                            }
                            return;
                          }
                        }
                        if (e.key === "Enter" && !e.shiftKey) {
                          e.preventDefault();
                          void handleSend();
                        }
                      }}
                      placeholder={
                        detail.session.status === "running"
                          ? busyDispatchMode === "steer"
                            ? "実行中に軌道修正できます（次のツール完了直後に割り込み反映 · Enter で送信）..."
                            : "実行中も追加指示をキューに積めます（ターン完了後に実行 · Enter でキュー追加）..."
                          : "続けてメッセージを送信 (/ でスキル補完 · Enter で送信 · Shift+Enter で改行)..."
                      }
                      className="w-full resize-none bg-transparent px-3.5 pt-2.5 pb-1.5 text-xs text-white placeholder:text-slate-500 focus:outline-none"
                    />
                    <div className="flex items-center justify-between gap-2 px-2.5 pb-2">
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => composerFileInputRef.current?.click()}
                          disabled={composerImages.length >= MAX_USER_IMAGES}
                          title={`画像を添付（最大 ${MAX_USER_IMAGES} 枚・各 5MB まで / Ctrl+V・D&D対応）`}
                          className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] transition disabled:opacity-40 ${
                            composerImages.length > 0
                              ? "border-indigo-500/50 bg-indigo-500/15 text-indigo-300"
                              : "border-slate-800 bg-slate-900 text-slate-400 hover:border-slate-700 hover:text-slate-200"
                          }`}
                        >
                          <ImageIcon className="h-3.5 w-3.5" />
                          <span>
                            {composerImages.length > 0
                              ? `画像 (${composerImages.length}/${MAX_USER_IMAGES})`
                              : "画像"}
                          </span>
                        </button>
                        <span className="hidden font-mono text-[11px] text-slate-500 sm:inline">
                          {detail.session.modelId}
                        </span>
                        {activeSessionThinkingLevels.length > 0 && (
                          <div
                            title="次のターンから適用される推論強度 (Effort) を切り替え"
                            className="inline-flex items-center gap-1 rounded-lg border border-slate-800 bg-slate-900 px-2 py-1 text-[11px] text-slate-200"
                          >
                            <Gauge className="h-3 w-3 shrink-0 text-sky-400" />
                            <select
                              aria-label="セッション推論強度"
                              disabled={
                                updatingThinkingLevel || detail.session.status === "closed"
                              }
                              value={
                                detail.session.thinkingLevel &&
                                activeSessionThinkingLevels.includes(detail.session.thinkingLevel)
                                  ? detail.session.thinkingLevel
                                  : activeSessionThinkingLevels.includes("medium")
                                    ? "medium"
                                    : activeSessionThinkingLevels[0]
                              }
                              onChange={(e) =>
                                void handleChangeSessionThinkingLevel(
                                  e.target.value as ThinkingLevel,
                                )
                              }
                              className="bg-transparent font-mono text-[11px] text-slate-200 focus:outline-none disabled:opacity-50"
                            >
                              {activeSessionThinkingLevels.map((lvl) => (
                                <option
                                  key={lvl}
                                  value={lvl}
                                  className="bg-slate-900 text-slate-100"
                                >
                                  {EFFORT_LABELS[lvl] ?? lvl}
                                </option>
                              ))}
                            </select>
                          </div>
                        )}
                      </div>

                      <div className="flex items-center gap-2">
                        <ContextWindowRing
                          context={detail.usage?.context}
                          compacting={compactingSession}
                          disabled={detail.session.status === "closed"}
                          onCompact={async (instructions) => {
                            if (!selectedId) {
                              return { compacted: false, reason: "セッションが選択されていません。" };
                            }
                            setCompactingSession(true);
                            try {
                              const res = await compactSession(
                                effectiveActor,
                                selectedId,
                                instructions,
                              );
                              if (res.usage) {
                                setDetail((prev) =>
                                  prev && prev.session.id === selectedId
                                    ? { ...prev, usage: res.usage }
                                    : prev,
                                );
                              }
                              if (res.compacted) {
                                void loadDetail(selectedId);
                              }
                              return { compacted: res.compacted, reason: res.reason };
                            } finally {
                              setCompactingSession(false);
                            }
                          }}
                        />
                        {detail.session.status === "running" && (
                          <div
                            role="group"
                            aria-label="実行中の送信モード"
                            className="inline-flex shrink-0 items-center rounded-xl border border-slate-700/80 bg-slate-900 p-0.5 text-[10px]"
                          >
                            <button
                              type="button"
                              onClick={() => setBusyDispatchMode("steer")}
                              title="現在のツール完了直後に割り込んで軌道修正 (Steer)"
                              className={`inline-flex items-center gap-1 whitespace-nowrap rounded-lg px-2 py-1 font-medium transition ${
                                busyDispatchMode === "steer"
                                  ? "bg-sky-600/30 text-sky-200 ring-1 ring-sky-500/50"
                                  : "text-slate-400 hover:text-slate-200"
                              }`}
                            >
                              <Zap className="h-2.5 w-2.5" /> 割り込み
                            </button>
                            <button
                              type="button"
                              onClick={() => setBusyDispatchMode("queue")}
                              title="現在のターン完了後に自動実行するキューに追加"
                              className={`inline-flex items-center gap-1 whitespace-nowrap rounded-lg px-2 py-1 font-medium transition ${
                                busyDispatchMode === "queue"
                                  ? "bg-amber-600/30 text-amber-200 ring-1 ring-amber-500/50"
                                  : "text-slate-400 hover:text-slate-200"
                              }`}
                            >
                              <ListPlus className="h-2.5 w-2.5" /> キュー
                            </button>
                          </div>
                        )}
                        <button
                          type="submit"
                          disabled={sending || (!composerText.trim() && composerImages.length === 0)}
                          title={
                            detail.session.status === "running"
                              ? busyDispatchMode === "steer"
                                ? "現在のツール完了直後に割り込んで反映 (Steer)"
                                : "現在のターン完了後に自動実行するキューへ追加"
                              : "メッセージを送信"
                          }
                          className={`flex h-8 shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-xl text-white transition disabled:opacity-40 ${
                            detail.session.status === "running"
                              ? busyDispatchMode === "steer"
                                ? "bg-sky-600 px-3 hover:bg-sky-500"
                                : "bg-amber-600 px-3 hover:bg-amber-500"
                              : "w-8 bg-indigo-600 hover:bg-indigo-500"
                          }`}
                        >
                          {detail.session.status === "running" ? (
                            busyDispatchMode === "steer" ? (
                              <>
                                <Zap className="h-3.5 w-3.5" />
                                <span className="hidden text-[11px] font-medium sm:inline">
                                  割り込む
                                </span>
                              </>
                            ) : (
                              <>
                                <ListPlus className="h-3.5 w-3.5" />
                                <span className="hidden text-[11px] font-medium sm:inline">
                                  キュー追加
                                </span>
                              </>
                            )
                          ) : (
                            <Send className="h-3.5 w-3.5" />
                          )}
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              </form>
            </>
          )}
        </main>

        {/* RIGHT SIDEBAR: Overview / Side Chat / Changes / Subagents / Outputs / Audit */}
        {!showRoutines && (
        <aside className="hidden w-80 shrink-0 flex-col border-l border-slate-800/90 bg-slate-900/40 lg:flex xl:w-96">
          <div className="grid grid-cols-6 border-b border-slate-800/90 text-[11px]">
            {(
              [
                ["overview", "概要", "セッション概要・分岐・コスト"],
                ["sidechat", "サイド", "メインと並列に質問できるサイドチャット (/btw)"],
                ["changes", "変更", "ワークスペース変更・Diff"],
                ["subagents", `サブ`, `サブエージェント (${detail?.subagents.length ?? 0})`],
                ["outputs", `成果物`, `成果物・プレビュー (${outputsCount})`],
                ["audit", `監査`, `監査ログ (${detail?.auditLogs.length ?? 0})`],
              ] as const
            ).map(([id, label, tip]) => {
              const sideCount = detail?.sideChat?.messages.filter((m) => m.role === "user").length ?? 0;
              const sideRunning = Boolean(detail?.sideChat?.running);
              return (
                <button
                  key={id}
                  type="button"
                  title={tip}
                  onClick={() => setRightTab(id)}
                  className={`flex items-center justify-center gap-1 truncate border-b-2 px-1 py-2.5 font-medium transition ${
                    rightTab === id
                      ? id === "sidechat"
                        ? "border-sky-500 text-sky-200"
                        : "border-indigo-500 text-white"
                      : "border-transparent text-slate-400 hover:text-slate-200"
                  }`}
                >
                  <span className="truncate">{label}</span>
                  {id === "sidechat" && sideRunning ? (
                    <span className="inline-block h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-sky-400" />
                  ) : id === "sidechat" && sideCount > 0 ? (
                    <span className="shrink-0 rounded-full bg-sky-500/20 px-1 font-mono text-[9px] text-sky-300">
                      {sideCount}
                    </span>
                  ) : id === "subagents" && (detail?.subagents.length ?? 0) > 0 ? (
                    <span className="shrink-0 font-mono text-[9px] text-slate-500">
                      {detail!.subagents.length}
                    </span>
                  ) : id === "outputs" && outputsCount > 0 ? (
                    <span className="shrink-0 font-mono text-[9px] text-slate-500">
                      {outputsCount}
                    </span>
                  ) : null}
                </button>
              );
            })}
          </div>

          <div
            className={`min-h-0 flex-1 p-3.5 text-xs ${
              rightTab === "sidechat" ? "flex flex-col overflow-hidden" : "overflow-y-auto"
            }`}
          >
            {!detail ? (
              <div className="py-10 text-center text-slate-500">セッションを選択すると詳細が表示されます</div>
            ) : rightTab === "sidechat" ? (
              <SideChatPanel
                actorId={effectiveActor}
                sessionId={detail.session.id}
                sessionArchived={detail.session.status === "closed"}
                sideChat={detail.sideChat}
                streamDelta={sideStreamDelta}
                streamThinking={sideStreamThinking}
                onSideChatChange={(next: SideChatSnapshot) =>
                  setDetail((prev) =>
                    prev && prev.session.id === detail.session.id
                      ? { ...prev, sideChat: next }
                      : prev,
                  )
                }
                onError={(msg) => setGlobalError(msg)}
              />
            ) : rightTab === "changes" ? (
              <WorkspaceChangesPanel
                actorId={effectiveActor}
                sessionId={detail.session.id}
                sandboxStatus={detail.session.sandboxStatus}
                refreshNonce={changesRefreshNonce}
                onOpenDiff={(data) => setWorkspaceModal({ kind: "diff", data })}
                onOpenFile={(data) => setWorkspaceModal({ kind: "file", data })}
                onError={(msg) => setGlobalError(msg)}
              />
            ) : rightTab === "overview" ? (
              <div className="space-y-4">
                <div>
                  <div className="mb-2 text-[11px] font-semibold tracking-wider text-slate-400 uppercase">
                    詳細
                  </div>
                  <dl className="space-y-2.5 rounded-xl border border-slate-800 bg-slate-950/60 p-3">
                    <div className="flex justify-between gap-2">
                      <dt className="text-slate-400">エージェント</dt>
                      <dd className="font-medium text-slate-100">{detail.session.agentName}</dd>
                    </div>
                    <div className="flex justify-between gap-2">
                      <dt className="text-slate-400">モデル / Effort</dt>
                      <dd className="font-mono text-[11px] text-slate-200">
                        {detail.session.modelId}
                        {detail.session.thinkingLevel
                          ? ` · ${EFFORT_LABELS[detail.session.thinkingLevel] ?? detail.session.thinkingLevel}`
                          : ""}
                      </dd>
                    </div>
                    <div className="flex justify-between gap-2">
                      <dt className="text-slate-400">公開範囲</dt>
                      <dd className="inline-flex items-center gap-1 font-medium text-slate-100">
                        {detail.session.visibility === "personal" ? (
                          <>
                            <Lock className="h-3 w-3" /> パーソナル
                          </>
                        ) : (
                          <>
                            <Users className="h-3 w-3 text-indigo-400" /> チーム共有
                          </>
                        )}
                      </dd>
                    </div>
                    <div className="flex items-start justify-between gap-2">
                      <dt className="text-slate-400">情報区分</dt>
                      <dd className="text-right">
                        <ClassificationBadge
                          classification={detail.session.classification}
                          label={classificationMap.get(detail.session.classification)?.label}
                        />
                        <div className="mt-1 text-[10px] text-slate-500">
                          このセッションの閲覧者を決める区分
                        </div>
                      </dd>
                    </div>
                    <div className="flex justify-between gap-2">
                      <dt className="text-slate-400">作成者</dt>
                      <dd className="text-slate-200">{detail.session.ownerName}</dd>
                    </div>
                    <div className="flex justify-between gap-2">
                      <dt className="text-slate-400">サンドボックス</dt>
                      <dd className="inline-flex items-center gap-1.5 text-slate-200">
                        <StatusDot status={detail.session.sandboxStatus} />
                        {detail.session.sandboxStatus}
                      </dd>
                    </div>
                    <div className="flex justify-between gap-2">
                      <dt className="text-slate-400">開始日時</dt>
                      <dd className="text-slate-300">{formatTime(detail.session.createdAt)}</dd>
                    </div>
                    {detail.session.forkedFromSessionId && (
                      <div className="flex items-start justify-between gap-2 border-t border-slate-800/80 pt-2">
                        <dt className="shrink-0 text-slate-400">分岐元</dt>
                        <dd className="min-w-0 text-right">
                          <button
                            type="button"
                            onClick={() => openSession(detail.session.forkedFromSessionId!)}
                            className="inline-flex max-w-full items-center gap-1 text-emerald-300 underline decoration-emerald-500/40 underline-offset-2 hover:text-emerald-200"
                          >
                            <GitFork className="h-3 w-3 shrink-0" />
                            <span className="truncate">
                              {detail.forkParent?.title ??
                                sessions.find((s) => s.id === detail.session.forkedFromSessionId)
                                  ?.title ??
                                detail.session.forkedFromSessionId}
                            </span>
                          </button>
                          {detail.session.forkedAtEntryId !== undefined && (
                            <div className="font-mono text-[10px] text-slate-500">
                              entry #{detail.session.forkedAtEntryId}
                            </div>
                          )}
                        </dd>
                      </div>
                    )}
                  </dl>
                </div>

                {(detail.forkChildren?.length ?? 0) > 0 && (
                  <div>
                    <div className="mb-2 flex items-center gap-1.5 text-[11px] font-semibold tracking-wider text-slate-400 uppercase">
                      <GitFork className="h-3 w-3 text-emerald-400" />
                      <span>このセッションからの分岐 ({detail.forkChildren!.length})</span>
                    </div>
                    <div className="space-y-1.5">
                      {detail.forkChildren!.map((child) => (
                        <button
                          key={child.id}
                          type="button"
                          onClick={() => openSession(child.id)}
                          className="flex w-full items-start justify-between gap-2 rounded-xl border border-slate-800 bg-slate-950/70 p-2.5 text-left transition hover:border-emerald-500/45 hover:bg-emerald-950/20"
                        >
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1.5">
                              <GitFork className="h-3 w-3 shrink-0 text-emerald-400" />
                              <span className="truncate font-medium text-slate-100">
                                {child.title}
                              </span>
                            </div>
                            <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[10px] text-slate-400">
                              {child.visibility === "personal" ? (
                                <span className="inline-flex items-center gap-0.5">
                                  <Lock className="h-2.5 w-2.5" /> 個人
                                </span>
                              ) : (
                                <span className="inline-flex items-center gap-0.5 text-indigo-300/90">
                                  <Users className="h-2.5 w-2.5" /> チーム
                                </span>
                              )}
                              <span>·</span>
                              <span className="truncate font-mono">{child.modelId}</span>
                              {child.forkedAtEntryId !== undefined && (
                                <>
                                  <span>·</span>
                                  <span className="font-mono text-emerald-400/90">
                                    entry #{child.forkedAtEntryId}
                                  </span>
                                </>
                              )}
                            </div>
                          </div>
                          <div className="mt-1 shrink-0">
                            <StatusDot status={child.status} />
                          </div>
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                <SessionUsageCard usage={detail.usage} />

                <div>
                  <div className="mb-2 text-[11px] font-semibold tracking-wider text-slate-400 uppercase">
                    プルリクエスト ({detail.pullRequests.length})
                  </div>
                  {detail.pullRequests.length === 0 ? (
                    <div className="rounded-lg border border-slate-800/80 bg-slate-950/40 p-3 text-[11px] text-slate-500">
                      まだ PR は作成されていません（プロキシ経由の PR 作成を自動検知します）
                    </div>
                  ) : (
                    <div className="space-y-1.5">
                      {detail.pullRequests.map((pr) => (
                        <a
                          key={pr.id}
                          href={pr.url}
                          target="_blank"
                          rel="noreferrer"
                          className="flex items-start gap-2 rounded-lg border border-slate-800 bg-slate-950 p-2.5 hover:border-indigo-500/40"
                        >
                          <GitPullRequest className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-400" />
                          <div className="min-w-0 flex-1">
                            <div className="truncate font-medium text-slate-100">
                              #{pr.prNumber} {pr.title}
                            </div>
                            <div className="text-[10px] text-slate-400">{pr.repo}</div>
                          </div>
                          <ExternalLink className="h-3 w-3 shrink-0 text-slate-500" />
                        </a>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            ) : rightTab === "subagents" ? (
              <div className="space-y-2.5">
                {detail.subagents.length === 0 ? (
                  <div className="py-8 text-center text-slate-500">実行されたサブエージェントはありません</div>
                ) : (
                  detail.subagents.map((sub) => (
                    <div key={sub.id} className="rounded-xl border border-slate-800 bg-slate-950/70 p-3">
                      <div className="flex items-center justify-between">
                        <span className="font-semibold text-indigo-300">{sub.role}</span>
                        <span
                          className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${
                            sub.status === "completed"
                              ? "bg-emerald-500/15 text-emerald-300"
                              : sub.status === "failed"
                                ? "bg-rose-500/15 text-rose-300"
                                : "bg-sky-500/15 text-sky-300"
                          }`}
                        >
                          {sub.status}
                        </span>
                      </div>
                      <div className="mt-1.5 text-[11px] text-slate-400">{sub.prompt}</div>
                      {sub.summary && (
                        <div className="mt-2 rounded-lg bg-slate-900 p-2 text-[11px] whitespace-pre-wrap text-slate-200">
                          {sub.summary}
                        </div>
                      )}
                    </div>
                  ))
                )}
              </div>
            ) : rightTab === "outputs" ? (
              <div className="space-y-4">
                {/* 1. Workspace Previews */}
                <div>
                  <div className="mb-1.5 flex items-center gap-1.5 text-[11px] font-semibold text-slate-300">
                    <Globe className="h-3.5 w-3.5 text-sky-400" /> ワークスペースのプレビュー
                  </div>
                  {detail.previews.length === 0 ? (
                    <p className="text-[11px] text-slate-500">公開中のプレビューはありません</p>
                  ) : (
                    <div className="space-y-1.5">
                      {detail.previews.map((prv) => (
                        <a
                          key={prv.id}
                          href={`/auth/preview-launch/${encodeURIComponent(detail.session.id)}/${prv.port}${
                            effectiveActor ? `?actor=${encodeURIComponent(effectiveActor)}` : ""
                          }`}
                          target="_blank"
                          rel="noreferrer"
                          className="flex items-center justify-between gap-2 rounded-lg border border-slate-800 bg-slate-950 px-3 py-2 hover:border-sky-500/40"
                        >
                          <div className="min-w-0">
                            <div className="truncate font-medium text-sky-300">{prv.label}</div>
                            <div className="truncate text-[10px] text-slate-500">
                              Port {prv.port} · {prv.url.replace(/^https?:\/\//, "").replace(/\/$/, "")}
                            </div>
                          </div>
                          <ExternalLink className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                        </a>
                      ))}
                    </div>
                  )}
                </div>

                {/* 2. Pull Requests */}
                <div>
                  <div className="mb-1.5 flex items-center gap-1.5 text-[11px] font-semibold text-slate-300">
                    <GitPullRequest className="h-3.5 w-3.5 text-emerald-400" /> プルリクエスト
                  </div>
                  {detail.pullRequests.length === 0 ? (
                    <p className="text-[11px] text-slate-500">PR はまだありません</p>
                  ) : (
                    <div className="space-y-1.5">
                      {detail.pullRequests.map((pr) => (
                        <a
                          key={pr.id}
                          href={pr.url}
                          target="_blank"
                          rel="noreferrer"
                          className="block rounded-lg border border-slate-800 bg-slate-950 px-3 py-2 hover:border-emerald-500/40"
                        >
                          <div className="font-medium text-emerald-300">
                            #{pr.prNumber} {pr.title}
                          </div>
                          <div className="text-[10px] text-slate-500">
                            {pr.headBranch} → {pr.baseBranch}
                          </div>
                        </a>
                      ))}
                    </div>
                  )}
                </div>

                {/* 3. Artifacts */}
                <div>
                  <div className="mb-1.5 flex items-center gap-1.5 text-[11px] font-semibold text-slate-300">
                    <FileText className="h-3.5 w-3.5 text-indigo-400" /> 成果物 (artifacts/)
                  </div>
                  {detail.artifacts.length === 0 ? (
                    <p className="text-[11px] text-slate-500">成果物はまだありません</p>
                  ) : (
                    <div className="space-y-1.5">
                      {detail.artifacts.map((art) => {
                        const isImg = isImageArtifact(art.path, art.mimeType);
                        return (
                          <button
                            key={art.id}
                            type="button"
                            onClick={() => void handleOpenArtifact(art)}
                            className="w-full overflow-hidden rounded-lg border border-slate-800 bg-slate-950 px-3 py-2 text-left hover:border-indigo-500/40"
                          >
                            <div className="flex items-center gap-1.5 font-medium text-slate-100">
                              {isImg ? (
                                <ImageIcon className="h-3.5 w-3.5 shrink-0 text-sky-400" />
                              ) : (
                                <FileText className="h-3.5 w-3.5 shrink-0 text-indigo-400" />
                              )}
                              <span className="truncate">{art.title}</span>
                            </div>
                            <div className="text-[10px] text-slate-500">
                              {art.path} · {art.sizeBytes} bytes
                            </div>
                            {isImg && (
                              <img
                                src={buildRawArtifactUrl(detail.session.id, art.path)}
                                alt={art.title}
                                loading="lazy"
                                className="mt-2 max-h-32 w-full rounded border border-slate-800 object-cover"
                              />
                            )}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>
            ) : (
              <div className="space-y-2">
                {detail.auditLogs.length === 0 ? (
                  <div className="py-8 text-center text-slate-500">監査ログはまだありません</div>
                ) : (
                  detail.auditLogs.map((log) => (
                    <div
                      key={log.id}
                      className={`rounded-lg border p-2.5 text-[11px] ${
                        log.allowed
                          ? "border-slate-800 bg-slate-950/60 text-slate-300"
                          : "border-rose-500/40 bg-rose-950/30 text-rose-200"
                      }`}
                    >
                      <div className="flex items-center justify-between font-medium">
                        <span>{log.action}</span>
                        <span className={log.allowed ? "text-emerald-400" : "text-rose-400"}>
                          {log.allowed ? "ALLOWED" : "BLOCKED"}
                        </span>
                      </div>
                      <div className="mt-0.5 break-all text-[10px] text-slate-400">{log.target}</div>
                      {log.reason && <div className="mt-1 text-[10px] text-rose-300">{log.reason}</div>}
                    </div>
                  ))
                )}
              </div>
            )}
          </div>
        </aside>
        )}
      </div>

      {/* Usage & Cost Analytics Dashboard Modal */}
      {showUsageDashboard && (
        <UsageDashboardModal
          actorId={effectiveActor}
          onClose={() => setShowUsageDashboard(false)}
          onSelectSession={(sid) => openSession(sid)}
        />
      )}

      {/* MCP Servers Modal */}
      {showMcp && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs"
          onClick={() => setShowMcp(false)}
        >
          <div
            className="flex max-h-[85vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-slate-800 bg-slate-900 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-slate-800 px-5 py-3.5">
              <div className="flex items-center gap-2 font-semibold text-white">
                <Plug className="h-4 w-4 text-emerald-400" />
                ホスト側 MCP サーバー ({mcpServers.filter((s) => s.status === "connected").length}/{mcpServers.length} 接続中)
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={refreshingMcp}
                  onClick={() => {
                    setRefreshingMcp(true);
                    void refreshMcpServers(effectiveActor)
                      .then((res) => setMcpServers(res.servers))
                      .catch((err) =>
                        setGlobalError(err instanceof Error ? err.message : String(err)),
                      )
                      .finally(() => setRefreshingMcp(false));
                  }}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1 text-xs text-slate-300 hover:border-slate-600 hover:text-white disabled:opacity-50"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${refreshingMcp ? "animate-spin" : ""}`} />
                  {refreshingMcp ? "再接続中..." : "再接続"}
                </button>
                <button type="button" onClick={() => setShowMcp(false)} className="text-slate-400 hover:text-white">
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>

            <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-5 text-xs">
              <div className="rounded-xl border border-slate-800 bg-slate-950/70 px-3.5 py-2.5 text-[11px] leading-relaxed text-slate-400">
                MCP サーバーはすべてホスト側の Control Plane 上で動作し、API キーや資格情報はサンドボックスに一切入りません。情報区分（<code className="text-slate-300">allowedClassifications</code>）に一致するセッションのみツールを発見・呼び出しでき、全実行が監査ログに記録されます。
              </div>

              {mcpServers.length === 0 ? (
                <div className="rounded-xl border border-dashed border-slate-800 bg-slate-950/50 p-6 text-center">
                  <Plug className="mx-auto h-7 w-7 text-slate-600" />
                  <p className="mt-2 font-medium text-slate-300">
                    現在の権限で表示可能な MCP サーバーはまだ設定されていません
                  </p>
                  <p className="mt-1 text-[11px] text-slate-500">
                    <code className="text-slate-400">kovin.config.yaml</code> の{" "}
                    <code className="text-slate-400">mcpServers</code> に Streamable HTTP または stdio サーバーを追加して再起動してください（例: Context7, Notion, Linear, Sentry）。
                  </p>
                </div>
              ) : (
                mcpServers.map((srv) => {
                  const statusBadge =
                    srv.status === "connected"
                      ? { label: "接続済み", cls: "border-emerald-500/30 bg-emerald-500/10 text-emerald-300" }
                      : srv.status === "error"
                        ? { label: "エラー", cls: "border-rose-500/30 bg-rose-500/10 text-rose-300" }
                        : srv.status === "disabled"
                          ? { label: "無効", cls: "border-slate-700 bg-slate-800/80 text-slate-400" }
                          : { label: "待機中", cls: "border-slate-700 bg-slate-800/80 text-slate-300" };
                  return (
                    <div key={srv.name} className="rounded-xl border border-slate-800 bg-slate-950 p-4">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono text-sm font-semibold text-white">{srv.name}</span>
                          <span className={`rounded-full border px-2 py-0.5 text-[10px] font-medium ${statusBadge.cls}`}>
                            {statusBadge.label}
                          </span>
                          <span className="rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 font-mono text-[10px] uppercase text-slate-300">
                            {srv.transport}
                          </span>
                          {srv.allowSubagents && (
                            <span className="rounded border border-sky-500/30 bg-sky-500/10 px-1.5 py-0.5 text-[10px] text-sky-300">
                              Subagent可
                            </span>
                          )}
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5">
                          {srv.allowedClassifications.length === 0 ? (
                            <span className="rounded-full border border-slate-700 bg-slate-900 px-2 py-0.5 text-[10px] text-slate-300">
                              全区分で利用可
                            </span>
                          ) : (
                            srv.allowedClassifications.map((cid) => (
                              <ClassificationBadge
                                key={cid}
                                classification={cid}
                                label={classificationMap.get(cid)?.label ?? cid}
                              />
                            ))
                          )}
                        </div>
                      </div>

                      {srv.description && (
                        <p className="mt-1.5 text-[11px] text-slate-300">{srv.description}</p>
                      )}
                      <div className="mt-1 font-mono text-[10px] break-all text-slate-500">{srv.target}</div>

                      {srv.error && (
                        <div className="mt-2.5 rounded-lg border border-rose-500/30 bg-rose-950/40 px-3 py-2 font-mono text-[11px] text-rose-200">
                          {srv.error}
                        </div>
                      )}

                      {srv.tools.length > 0 && (
                        <div className="mt-3 border-t border-slate-800/80 pt-2.5">
                          <div className="mb-1.5 text-[10px] font-medium uppercase tracking-wider text-slate-500">
                            公開ツール ({srv.tools.length})
                          </div>
                          <div className="grid gap-1.5 sm:grid-cols-2">
                            {srv.tools.map((t) => (
                              <div
                                key={t.qualifiedName}
                                className="rounded-lg border border-slate-800/80 bg-slate-900/70 px-2.5 py-1.5"
                              >
                                <div className="truncate font-mono text-[11px] font-medium text-indigo-300" title={t.qualifiedName}>
                                  {t.qualifiedName}
                                </div>
                                <div className="mt-0.5 line-clamp-2 text-[10px] text-slate-400">
                                  {t.description}
                                </div>
                              </div>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </div>
      )}

      {/* Skills Drawer Modal (2-pane pstack viewer + slash quick insert) */}
      <SkillsModal
        open={showSkills}
        catalog={activeSkillCatalog}
        repoLoaded={Boolean(selectedId && sessionSkills?.sessionId === selectedId && sessionSkills.repoLoaded)}
        sessionRepo={detail?.session.repo}
        onClose={() => setShowSkills(false)}
        onInsertSlashCommand={handleInsertSlashFromModal}
      />

      {/* Delete Session Confirmation Modal */}
      {confirmDeleteSession && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs"
          onClick={() => !managingSession && setConfirmDeleteSession(null)}
        >
          <div
            className="w-full max-w-md overflow-hidden rounded-2xl border border-rose-500/40 bg-slate-900 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-slate-800 px-5 py-3.5">
              <div className="flex items-center gap-2 font-semibold text-rose-300">
                <Trash2 className="h-4 w-4 text-rose-400" />
                セッションを完全に削除しますか？
              </div>
              <button
                type="button"
                disabled={managingSession}
                onClick={() => setConfirmDeleteSession(null)}
                className="text-slate-400 hover:text-white disabled:opacity-40"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="space-y-3 p-5 text-xs leading-relaxed text-slate-300">
              <div className="rounded-lg border border-slate-800 bg-slate-950 px-3 py-2 font-medium text-white">
                {confirmDeleteSession.title}
              </div>
              <p>この操作は取り消せません。以下のデータが完全に削除されます：</p>
              <ul className="list-disc space-y-1 pl-5 text-slate-400">
                <li>チャット履歴・イベント・Durable 実行ログ</li>
                <li>サンドボックスコンテナおよびワークスペース / 成果物ボリューム</li>
                <li>プレビュー設定および Slack スレッド紐付け</li>
              </ul>
              <p className="text-[11px] text-slate-500">
                ※ セキュリティ監査ログ（Audit Log）のみ記録として保持されます。
              </p>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  disabled={managingSession}
                  onClick={() => setConfirmDeleteSession(null)}
                  className="rounded-lg border border-slate-700 bg-slate-900 px-3.5 py-1.5 text-xs text-slate-300 hover:bg-slate-800 disabled:opacity-40"
                >
                  キャンセル
                </button>
                <button
                  type="button"
                  disabled={managingSession}
                  onClick={() => void handleConfirmDelete()}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-rose-600 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-rose-500 disabled:opacity-40"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  {managingSession ? "削除中..." : "完全に削除する"}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Workspace Diff / File Viewer Modal */}
      {workspaceModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs"
          onClick={() => setWorkspaceModal(null)}
        >
          <div
            className="flex max-h-[90vh] w-full max-w-5xl flex-col overflow-hidden rounded-2xl border border-slate-800 bg-slate-900 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 px-5 py-3">
              <div className="flex min-w-0 items-center gap-2">
                {workspaceModal.kind === "diff" ? (
                  <>
                    <GitCompare className="h-4 w-4 shrink-0 text-indigo-400" />
                    <span className="truncate font-mono text-xs font-semibold text-white">
                      {workspaceModal.data.workspacePath}
                    </span>
                    <span className="shrink-0 rounded border border-slate-700 bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-slate-300">
                      vs {workspaceModal.data.baseRef}
                    </span>
                  </>
                ) : (
                  <>
                    <FileCode2 className="h-4 w-4 shrink-0 text-indigo-400" />
                    <span className="truncate font-mono text-xs font-semibold text-white">
                      {workspaceModal.data.path}
                    </span>
                    <span className="shrink-0 text-[10px] text-slate-400">
                      {workspaceModal.data.lineCount} 行
                    </span>
                  </>
                )}
              </div>

              <div className="flex shrink-0 items-center gap-2">
                {workspaceModal.kind === "diff" &&
                  workspaceModal.data.status !== "D" &&
                  selectedId && (
                    <button
                      type="button"
                      onClick={() => {
                        const targetPath = workspaceModal.data.workspacePath;
                        void readWorkspaceFile(effectiveActor, selectedId, targetPath)
                          .then((data) => setWorkspaceModal({ kind: "file", data }))
                          .catch((err) =>
                            setGlobalError(err instanceof Error ? err.message : String(err)),
                          );
                      }}
                      className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1 text-[11px] text-slate-300 hover:bg-slate-800 hover:text-white"
                    >
                      <FileCode2 className="h-3.5 w-3.5" />
                      ファイル全体
                    </button>
                  )}
                <button
                  type="button"
                  onClick={() => {
                    const refPath =
                      workspaceModal.kind === "diff"
                        ? workspaceModal.data.workspacePath
                        : workspaceModal.data.path;
                    setComposerText((prev) =>
                      prev.trim() ? `${prev.trimEnd()} \`${refPath}\` ` : `\`${refPath}\` `,
                    );
                    setWorkspaceModal(null);
                    setTimeout(() => composerTextareaRef.current?.focus(), 0);
                  }}
                  className="inline-flex items-center gap-1 rounded-md border border-indigo-500/40 bg-indigo-500/15 px-2.5 py-1 text-[11px] text-indigo-200 hover:bg-indigo-500/25"
                >
                  <MessageSquarePlus className="h-3.5 w-3.5" />
                  チャットで言及
                </button>
                <button
                  type="button"
                  onClick={() => setWorkspaceModal(null)}
                  className="text-slate-400 hover:text-white"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>

            <div className="min-h-0 flex-1 overflow-auto bg-slate-950">
              {workspaceModal.kind === "diff" ? (
                <DiffView
                  diff={workspaceModal.data.diff}
                  isBinary={workspaceModal.data.isBinary}
                  truncated={workspaceModal.data.truncated}
                />
              ) : (
                <CodeView
                  content={workspaceModal.data.content}
                  isBinary={workspaceModal.data.isBinary}
                  truncated={workspaceModal.data.truncated}
                />
              )}
            </div>
          </div>
        </div>
      )}

      {/* Cross-Session Search Modal (⌘K) */}
      <SessionSearchModal
        open={showSearchModal}
        actorId={effectiveActor}
        classificationLabels={classificationLabels}
        onClose={() => setShowSearchModal(false)}
        onSelectSession={(sid) => openSession(sid)}
      />

      {/* Fork Session Modal */}
      {forkModal && detail && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs"
          onClick={() => !forking && setForkModal(null)}
        >
          <form
            onSubmit={handleConfirmFork}
            className="w-full max-w-lg overflow-hidden rounded-2xl border border-slate-800 bg-slate-900 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-slate-800 px-5 py-3.5">
              <div className="flex items-center gap-2">
                <GitFork className="h-4 w-4 text-emerald-400" />
                <h3 className="text-sm font-semibold text-white">セッションを分岐 (Fork)</h3>
              </div>
              <button
                type="button"
                disabled={forking}
                onClick={() => setForkModal(null)}
                className="text-slate-400 hover:text-white disabled:opacity-40"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="space-y-4 px-5 py-4 text-xs">
              <div className="rounded-xl border border-emerald-500/25 bg-emerald-950/20 px-3.5 py-2.5 text-emerald-200">
                <div className="flex flex-wrap items-center gap-2 font-medium">
                  <span>
                    {forkModal.atEntryId !== undefined
                      ? `指定メッセージ時点 (entry #${forkModal.atEntryId}) から分岐`
                      : "現在の最新地点から分岐"}
                  </span>
                </div>
                <p className="mt-1 text-[11px] text-emerald-200/75">
                  元のセッションは変更されません。この時点までの会話履歴を引き継ぎ、新しい独立したサンドボックスで別方針を試せます。
                </p>
                {forkModal.previewText && (
                  <div className="mt-2 truncate rounded-lg border border-emerald-500/20 bg-slate-950/70 px-2.5 py-1.5 font-mono text-[10px] text-slate-300">
                    “{forkModal.previewText}”
                  </div>
                )}
              </div>

              <div>
                <label className="mb-1 block text-[11px] font-medium text-slate-300">
                  新しいセッション名
                </label>
                <input
                  type="text"
                  value={forkTitle}
                  onChange={(e) => setForkTitle(e.target.value)}
                  maxLength={120}
                  placeholder="[Fork] ..."
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white placeholder:text-slate-500 focus:border-emerald-500 focus:outline-none"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block text-[11px] font-medium text-slate-300">
                    公開範囲
                  </label>
                  <div className="flex rounded-lg border border-slate-700 bg-slate-950 p-0.5 text-[11px]">
                    <button
                      type="button"
                      onClick={() => setForkVisibility("team")}
                      className={`flex flex-1 items-center justify-center gap-1 rounded-md px-2 py-1.5 font-medium transition ${
                        forkVisibility === "team"
                          ? "bg-indigo-600 text-white"
                          : "text-slate-400 hover:text-white"
                      }`}
                    >
                      <Users className="h-3 w-3" /> チーム
                    </button>
                    <button
                      type="button"
                      onClick={() => setForkVisibility("personal")}
                      className={`flex flex-1 items-center justify-center gap-1 rounded-md px-2 py-1.5 font-medium transition ${
                        forkVisibility === "personal"
                          ? "bg-indigo-600 text-white"
                          : "text-slate-400 hover:text-white"
                      }`}
                    >
                      <Lock className="h-3 w-3" /> 個人
                    </button>
                  </div>
                </div>

                <div>
                  <label className="mb-1 block text-[11px] font-medium text-slate-300">
                    情報区分（自動継承）
                  </label>
                  <div className="flex h-[34px] items-center rounded-lg border border-slate-800 bg-slate-950/60 px-2.5">
                    <ClassificationBadge
                      classification={detail.session.classification}
                      label={classificationMap.get(detail.session.classification)?.label}
                    />
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                {usableProviders.length > 0 && (
                  <div>
                    <label className="mb-1 block text-[11px] font-medium text-slate-300">
                      モデル
                    </label>
                    <select
                      aria-label="Fork モデル"
                      value={`${forkProvider}::${forkModelId}`}
                      onChange={(e) => {
                        const [p, m] = e.target.value.split("::");
                        if (!p || !m) return;
                        setForkProvider(p);
                        setForkModelId(m);
                        const nextLevels =
                          usableProviders
                            .find((prov) => prov.id === p)
                            ?.models.find((mdl) => mdl.id === m)?.thinkingLevels ?? [];
                        if (nextLevels.length > 0 && !nextLevels.includes(forkThinkingLevel)) {
                          setForkThinkingLevel(
                            nextLevels.includes("medium") ? "medium" : nextLevels[0],
                          );
                        }
                      }}
                      className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-2 font-mono text-[11px] text-slate-100 focus:border-emerald-500 focus:outline-none"
                    >
                      {!forkSelectedProviderMeta?.models.some((m) => m.id === forkModelId) &&
                        forkProvider &&
                        forkModelId && (
                          <option value={`${forkProvider}::${forkModelId}`}>
                            {forkModelId} (現在)
                          </option>
                        )}
                      {usableProviders.map((p) => (
                        <optgroup key={p.id} label={p.name}>
                          {p.models.map((m) => (
                            <option key={`${p.id}::${m.id}`} value={`${p.id}::${m.id}`}>
                              {m.id}
                            </option>
                          ))}
                        </optgroup>
                      ))}
                    </select>
                  </div>
                )}

                {forkModelThinkingLevels.length > 0 && (
                  <div>
                    <label className="mb-1 block text-[11px] font-medium text-slate-300">
                      推論強度 (Effort)
                    </label>
                    <select
                      aria-label="Fork 推論強度"
                      value={
                        forkModelThinkingLevels.includes(forkThinkingLevel)
                          ? forkThinkingLevel
                          : forkModelThinkingLevels.includes("medium")
                            ? "medium"
                            : forkModelThinkingLevels[0]
                      }
                      onChange={(e) => setForkThinkingLevel(e.target.value as ThinkingLevel)}
                      className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-2 font-mono text-[11px] text-slate-100 focus:border-emerald-500 focus:outline-none"
                    >
                      {forkModelThinkingLevels.map((lvl) => (
                        <option key={lvl} value={lvl}>
                          {EFFORT_LABELS[lvl] ?? lvl}
                        </option>
                      ))}
                    </select>
                  </div>
                )}
              </div>

              {forkError && (
                <div className="rounded-lg border border-rose-500/40 bg-rose-950/40 px-3 py-2 text-[11px] text-rose-200">
                  {forkError}
                </div>
              )}
            </div>

            <div className="flex items-center justify-end gap-2 border-t border-slate-800 bg-slate-950/60 px-5 py-3">
              <button
                type="button"
                disabled={forking}
                onClick={() => setForkModal(null)}
                className="rounded-lg border border-slate-700 bg-slate-900 px-3.5 py-1.5 text-xs text-slate-300 hover:bg-slate-800 hover:text-white disabled:opacity-40"
              >
                キャンセル
              </button>
              <button
                type="submit"
                disabled={forking}
                className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-1.5 text-xs font-medium text-white hover:bg-emerald-500 disabled:opacity-50"
              >
                <GitFork className="h-3.5 w-3.5" />
                {forking ? "分岐を作成中..." : "分岐して新しいセッションを作成"}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Artifact Viewer Modal */}
      {artifactModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs"
          onClick={() => setArtifactModal(null)}
        >
          <div
            className="max-h-[90vh] w-full max-w-4xl overflow-hidden rounded-2xl border border-slate-800 bg-slate-900 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-slate-800 px-5 py-3.5">
              <div className="min-w-0 truncate font-mono text-xs font-semibold text-indigo-300">
                {artifactModal.kind === "image"
                  ? `${artifactModal.title} (${artifactModal.path})`
                  : artifactModal.path}
              </div>
              <div className="flex items-center gap-3">
                {artifactModal.kind === "image" && (
                  <a
                    href={artifactModal.rawUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 text-[11px] text-sky-400 hover:text-sky-300"
                  >
                    <ExternalLink className="h-3.5 w-3.5" /> 新しいタブで開く
                  </a>
                )}
                <button
                  type="button"
                  onClick={() => setArtifactModal(null)}
                  className="text-slate-400 hover:text-white"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>
            {artifactModal.kind === "image" ? (
              <div className="max-h-[78vh] overflow-auto bg-slate-950 p-4">
                <img
                  src={artifactModal.rawUrl}
                  alt={artifactModal.title}
                  className="mx-auto max-h-[72vh] rounded-lg border border-slate-800 object-contain"
                />
              </div>
            ) : artifactModal.path.toLowerCase().endsWith(".md") ? (
              <div className="max-h-[75vh] overflow-auto bg-slate-950 p-5">
                <MarkdownView content={artifactModal.content} />
              </div>
            ) : (
              <pre className="max-h-[75vh] overflow-auto bg-slate-950 p-5 font-mono text-xs leading-relaxed whitespace-pre-wrap text-slate-200">
                {artifactModal.content}
              </pre>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
