import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Archive,
  ArchiveRestore,
  Bell,
  BookOpen,
  Bot,
  Brain,
  Check,
  CheckCircle2,
  ChevronDown,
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
  Infinity as InfinityIcon,
  Link2,
  Lock,
  LogIn,
  LogOut,
  MessageSquarePlus,
  Minimize2,
  MoreHorizontal,
  PanelRight,
  Paperclip,
  Plug,
  RefreshCw,
  Repeat,
  Search,
  Send,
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
  compactSession,
  createSession,
  deleteSession,
  fetchAuthStatus,
  fetchGitHubBranches,
  fetchGitHubRepos,
  fetchMeta,
  fetchOptChatMemory,
  fetchPersonalTasks,
  fetchScheduledJobs,
  fetchSessionDetail,
  fetchSessionSkills,
  fetchSessions,
  fetchWorkspaceFiles,
  forkSession,
  markSessionRead,
  openOptChatSession,
  readArtifact,
  readWorkspaceFile,
  refreshMcpServers,
  sendMessage,
  sendSideChatMessage,
  sendUiAction,
  unarchiveSession,
  unlinkIdentity,
  updateSessionThinkingLevel,
} from "./api.ts";
import type { KovinUiActionEventPayload, KovinUiSpec } from "@kovin/core/ui-catalog";
import { CodeView, DiffView, type SelectedCodeLine } from "./DiffView.tsx";
import {
  formatAuditActionJa,
  formatModelDisplayName,
  formatToolLabelJa,
  formatToolSummaryJa,
} from "./displayLabels.ts";
import {
  FileMentionMenu,
  applyAtFileMention,
  getAtFileMentionContext,
} from "./FileMentionMenu.tsx";
import { GenerativeUiCard } from "./GenerativeUi.tsx";
import { MarkdownView } from "./MarkdownView.tsx";
import { MySessionRoutinesPanel } from "./MySessionRoutinesPanel.tsx";
import { MySessionTasksPanel } from "./MySessionTasksPanel.tsx";
import { OptChatMemoryPanel } from "./OptChatMemoryPanel.tsx";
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
  OptChatInboxStatus,
  OptChatMemorySnapshot,
  PersonalTaskRecord,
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
  UserFileRef,
  UserImageAttachmentInput,
  UserImageRef,
  UserTextFileAttachmentInput,
  WorkspaceFileContentResponse,
  WorkspaceFileDiffResponse,
  WorkspaceFileEntry,
} from "./types.ts";

type RightTab = "overview" | "tasks" | "memory" | "routines" | "changes" | "sidechat";

const EFFORT_LABELS: Record<ThinkingLevel, string> = {
  off: "オフ",
  minimal: "最小",
  low: "軽め",
  medium: "標準",
  high: "じっくり",
  xhigh: "深く",
  max: "最大",
};

interface TimelineToolDoneItem {
  id: string;
  name: string;
  summary: string;
  output: string;
  isError: boolean;
}

type TimelineDisplayItem =
  | { kind: "event"; event: SessionEventRecord }
  | { kind: "tool_running"; id: string; name: string; summary: string }
  | { kind: "tool_done"; item: TimelineToolDoneItem }
  | { kind: "tool_group"; id: string; items: TimelineToolDoneItem[] };

function buildTimelineDisplayItems(events: SessionEventRecord[]): TimelineDisplayItem[] {
  const completedCallIds = new Set<string>();
  const startSummaryByCallId = new Map<string, string>();

  for (const evt of events) {
    const callId = typeof evt.payload.callId === "string" ? evt.payload.callId : "";
    if (evt.kind === "tool_end" && callId) {
      completedCallIds.add(callId);
    } else if (evt.kind === "tool_start" && callId && !startSummaryByCallId.has(callId)) {
      const s = typeof evt.payload.summary === "string" ? evt.payload.summary : "";
      if (s) startSummaryByCallId.set(callId, s);
    }
  }

  const raw: TimelineDisplayItem[] = [];
  const seenRunningCalls = new Set<string>();

  for (let i = 0; i < events.length; i += 1) {
    const evt = events[i];
    if (evt.kind === "tool_start") {
      const callId = typeof evt.payload.callId === "string" ? evt.payload.callId : "";
      const name = String(evt.payload.name ?? "");
      if (callId) {
        if (completedCallIds.has(callId) || seenRunningCalls.has(callId)) continue;
        seenRunningCalls.add(callId);
      } else {
        const nextEvt = events[i + 1];
        if (nextEvt?.kind === "tool_end" && String(nextEvt.payload.name ?? "") === name) {
          continue;
        }
      }
      raw.push({
        kind: "tool_running",
        id: evt.id,
        name,
        summary: typeof evt.payload.summary === "string" ? evt.payload.summary : "",
      });
      continue;
    }

    if (evt.kind === "tool_end") {
      const callId = typeof evt.payload.callId === "string" ? evt.payload.callId : "";
      const name = String(evt.payload.name ?? "");
      const isError = Boolean(evt.payload.isError);
      // Successful UI/artifact/preview tools already render dedicated cards right below
      if ((name === "render_ui" || name === "write_artifact" || name === "expose_preview") && !isError) {
        continue;
      }
      // Hide intermediate render_ui validation-error retries once a subsequent `ui` card succeeds in the same turn
      if (name === "render_ui" && isError) {
        let recoveredInTurn = false;
        for (let j = i + 1; j < events.length; j += 1) {
          const later = events[j];
          if (later.kind === "ui") {
            recoveredInTurn = true;
            break;
          }
          if (later.kind === "user" || later.kind === "assistant") {
            break;
          }
        }
        if (recoveredInTurn) {
          continue;
        }
      }
      const summary =
        (typeof evt.payload.summary === "string" && evt.payload.summary) ||
        (callId ? startSummaryByCallId.get(callId) ?? "" : "");
      raw.push({
        kind: "tool_done",
        item: {
          id: evt.id,
          name,
          summary,
          output: String(evt.payload.output ?? ""),
          isError,
        },
      });
      continue;
    }

    raw.push({ kind: "event", event: evt });
  }

  // Group 2+ consecutive successful completed tool calls into a single collapsible summary row
  const grouped: TimelineDisplayItem[] = [];
  let buffer: TimelineToolDoneItem[] = [];

  const flushBuffer = () => {
    if (buffer.length === 0) return;
    if (buffer.length === 1) {
      grouped.push({ kind: "tool_done", item: buffer[0] });
    } else {
      grouped.push({ kind: "tool_group", id: buffer[0].id, items: buffer });
    }
    buffer = [];
  };

  for (const item of raw) {
    if (item.kind === "tool_done" && !item.item.isError) {
      buffer.push(item.item);
    } else {
      flushBuffer();
      grouped.push(item);
    }
  }
  flushBuffer();

  return grouped;
}

function summarizeToolGroupNames(items: TimelineToolDoneItem[]): string {
  const counts = new Map<string, number>();
  for (const it of items) {
    const label = formatToolLabelJa(it.name);
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  return Array.from(counts.entries())
    .map(([name, count]) => (count > 1 ? `${name} ×${count}` : name))
    .join("、");
}

const MAX_USER_IMAGES = 4;
const MAX_USER_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_USER_FILES = 4;
const MAX_USER_TEXT_FILE_BYTES = 200 * 1024;
const ALLOWED_IMAGE_MIME_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
]);
const ALLOWED_TEXT_FILE_EXTS = new Set([
  ".log",
  ".txt",
  ".md",
  ".markdown",
  ".json",
  ".jsonl",
  ".yaml",
  ".yml",
  ".toml",
  ".csv",
  ".tsv",
  ".ts",
  ".tsx",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".py",
  ".go",
  ".rs",
  ".java",
  ".rb",
  ".php",
  ".sql",
  ".sh",
  ".bash",
  ".zsh",
  ".ps1",
  ".xml",
  ".html",
  ".css",
  ".scss",
  ".diff",
  ".patch",
  ".ini",
  ".conf",
  ".cfg",
  ".env",
  ".example",
  ".graphql",
  ".proto",
]);
const ATTACHMENT_INPUT_ACCEPT =
  "image/png,image/jpeg,image/webp,image/gif,.log,.txt,.md,.json,.jsonl,.yaml,.yml,.toml,.csv,.ts,.tsx,.js,.jsx,.py,.go,.rs,.sql,.sh,.ps1,.diff,.patch,.xml,.html,.css,text/*";

interface DraftImage {
  id: string;
  name: string;
  mimeType: string;
  dataBase64: string;
  previewUrl: string;
  sizeBytes: number;
}

interface DraftTextFile {
  id: string;
  name: string;
  mimeType: string;
  content: string;
  sizeBytes: number;
  lineCount: number;
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ""));
    reader.onerror = () => reject(reader.error ?? new Error("ファイルの読み込みに失敗しました"));
    reader.readAsDataURL(file);
  });
}

function readFileAsUtf8Text(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ""));
    reader.onerror = () => reject(reader.error ?? new Error("ファイルの読み込みに失敗しました"));
    reader.readAsText(file, "utf-8");
  });
}

function isSupportedTextFile(file: File): boolean {
  const mime = file.type.toLowerCase();
  if (
    mime.startsWith("text/") ||
    mime === "application/json" ||
    mime === "application/xml" ||
    mime === "application/javascript" ||
    mime === "application/x-yaml" ||
    mime === "application/yaml"
  ) {
    return true;
  }
  const lowerName = file.name.toLowerCase();
  const dotIdx = lowerName.lastIndexOf(".");
  if (dotIdx >= 0 && ALLOWED_TEXT_FILE_EXTS.has(lowerName.slice(dotIdx))) {
    return true;
  }
  return false;
}

async function readAttachmentsFromFiles(
  fileList: FileList | File[],
  currentImageCount: number,
  currentFileCount: number,
): Promise<{
  acceptedImages: DraftImage[];
  acceptedFiles: DraftTextFile[];
  error: string | null;
}> {
  const files = Array.from(fileList);
  const acceptedImages: DraftImage[] = [];
  const acceptedFiles: DraftTextFile[] = [];
  const errors: string[] = [];
  let remainingImages = Math.max(0, MAX_USER_IMAGES - currentImageCount);
  let remainingFiles = Math.max(0, MAX_USER_FILES - currentFileCount);

  for (const file of files) {
    const mime = file.type.toLowerCase();
    if (ALLOWED_IMAGE_MIME_TYPES.has(mime)) {
      if (remainingImages <= 0) {
        errors.push(`画像は1メッセージにつき最大 ${MAX_USER_IMAGES} 枚まで添付できます。`);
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
        acceptedImages.push({
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          name: file.name?.trim() || `screenshot-${Date.now()}.${ext}`,
          mimeType: mime,
          dataBase64,
          previewUrl: dataUrl,
          sizeBytes: file.size,
        });
        remainingImages -= 1;
      } catch {
        errors.push(`「${file.name || "画像"}」の読み込みに失敗しました。`);
      }
      continue;
    }

    if (isSupportedTextFile(file)) {
      if (remainingFiles <= 0) {
        errors.push(`テキスト・ログファイルは1メッセージにつき最大 ${MAX_USER_FILES} 件まで添付できます。`);
        continue;
      }
      if (file.size === 0) {
        errors.push(`「${file.name || "ファイル"}」は空のファイルです。`);
        continue;
      }
      if (file.size > MAX_USER_TEXT_FILE_BYTES) {
        errors.push(`「${file.name || "ファイル"}」が上限（200 KB）を超えています。`);
        continue;
      }
      try {
        const content = await readFileAsUtf8Text(file);
        if (content.includes("\u0000")) {
          errors.push(`「${file.name}」はバイナリ形式のため添付できません。`);
          continue;
        }
        acceptedFiles.push({
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          name: file.name?.trim() || `log-${Date.now()}.txt`,
          mimeType: mime || "text/plain",
          content,
          sizeBytes: file.size,
          lineCount: content.split(/\r?\n/).length,
        });
        remainingFiles -= 1;
      } catch {
        errors.push(`「${file.name || "ファイル"}」の読み込みに失敗しました。`);
      }
      continue;
    }

    errors.push(
      `「${file.name || "ファイル"}」は未対応形式です（画像 PNG/JPEG/WebP/GIF またはログ・テキスト・コードファイルに対応）。`,
    );
  }

  return {
    acceptedImages,
    acceptedFiles,
    error: errors.length > 0 ? errors[0] : null,
  };
}

function toFileInputs(drafts: DraftTextFile[]): UserTextFileAttachmentInput[] | undefined {
  if (drafts.length === 0) return undefined;
  return drafts.map((d) => ({
    name: d.name,
    mimeType: d.mimeType,
    content: d.content,
  }));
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
  const [openingOptChat, setOpeningOptChat] = useState<boolean>(false);
  const [optChatInbox, setOptChatInbox] = useState<OptChatInboxStatus>({
    unreadCount: 0,
    pendingApprovalCount: 0,
  });
  const [filterVis, setFilterVis] = useState<"all" | "team" | "personal">("all");
  const [showArchived, setShowArchived] = useState<boolean>(false);
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [showCreate, setShowCreate] = useState<boolean>(initialRoute.view === "new");
  const [showRoutines, setShowRoutines] = useState<boolean>(initialRoute.view === "routines");
  const [showSearchModal, setShowSearchModal] = useState<boolean>(false);
  const [showSkills, setShowSkills] = useState<boolean>(false);
  const [initialSkillFocus, setInitialSkillFocus] = useState<string | null>(null);
  const [sessionSkills, setSessionSkills] = useState<SessionSkillsResponse | null>(null);
  const [showMcp, setShowMcp] = useState<boolean>(false);
  const [mcpServers, setMcpServers] = useState<McpServerStatus[]>([]);
  const [refreshingMcp, setRefreshingMcp] = useState<boolean>(false);
  const [scheduledJobs, setScheduledJobs] = useState<ScheduledJobRecord[]>([]);
  const standardScheduledJobs = useMemo(
    () => scheduledJobs.filter((j) => j.targetMode !== "optchat"),
    [scheduledJobs],
  );
  const mySessionScheduledJobs = useMemo(
    () => scheduledJobs.filter((j) => j.targetMode === "optchat"),
    [scheduledJobs],
  );
  const handleStandardJobsChanged = useCallback((nextStandard: ScheduledJobRecord[]) => {
    setScheduledJobs((prev) => [
      ...prev.filter((j) => j.targetMode === "optchat"),
      ...nextStandard.filter((j) => j.targetMode !== "optchat"),
    ]);
  }, []);
  const handleMySessionJobsChanged = useCallback((nextMyJobs: ScheduledJobRecord[]) => {
    setScheduledJobs((prev) => [
      ...prev.filter((j) => j.targetMode !== "optchat"),
      ...nextMyJobs.filter((j) => j.targetMode === "optchat"),
    ]);
  }, []);
  const enabledStandardRoutinesCount = standardScheduledJobs.filter((j) => j.enabled).length;
  const enabledMySessionRoutinesCount = mySessionScheduledJobs.filter((j) => j.enabled).length;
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
  const [newFiles, setNewFiles] = useState<DraftTextFile[]>([]);
  const [newDragOver, setNewDragOver] = useState(false);
  const [showModelPopover, setShowModelPopover] = useState(false);
  const [showSessionMenu, setShowSessionMenu] = useState(false);
  const [showAccountMenu, setShowAccountMenu] = useState(false);
  const [showMobileInspector, setShowMobileInspector] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  // Composer state
  const [composerText, setComposerText] = useState("");
  const [composerCursorPos, setComposerCursorPos] = useState(0);
  const [composerImages, setComposerImages] = useState<DraftImage[]>([]);
  const [composerFiles, setComposerFiles] = useState<DraftTextFile[]>([]);
  const [composerDragOver, setComposerDragOver] = useState(false);
  const [sending, setSending] = useState(false);
  const [compactingSession, setCompactingSession] = useState(false);
  const [newSlashIdx, setNewSlashIdx] = useState(0);
  const [newSlashDismissed, setNewSlashDismissed] = useState(false);
  const [composerSlashIdx, setComposerSlashIdx] = useState(0);
  const [composerSlashDismissed, setComposerSlashDismissed] = useState(false);
  const [atMenuIdx, setAtMenuIdx] = useState(0);
  const [atMenuDismissed, setAtMenuDismissed] = useState(false);
  const [workspaceFileIndex, setWorkspaceFileIndex] = useState<{
    sessionId: string;
    nonce: number;
    loaded: boolean;
    sandboxPaused: boolean;
    entries: WorkspaceFileEntry[];
  } | null>(null);
  const [workspaceFilesLoading, setWorkspaceFilesLoading] = useState(false);
  const [diffModalLine, setDiffModalLine] = useState<SelectedCodeLine | null>(null);
  const [diffModalInstruction, setDiffModalInstruction] = useState("");
  const [diffModalSending, setDiffModalSending] = useState(false);

  const timelineEndRef = useRef<HTMLDivElement | null>(null);
  const newFileInputRef = useRef<HTMLInputElement | null>(null);
  const newPromptTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const composerFileInputRef = useRef<HTMLInputElement | null>(null);
  const composerTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const diffModalInputRef = useRef<HTMLInputElement | null>(null);

  const openSession = useCallback((sid: string, replace = false) => {
    setShowCreate(false);
    setShowRoutines(false);
    setShowSessionMenu(false);
    setShowModelPopover(false);
    setSessionLoadError(null);
    setComposerImages([]);
    setComposerFiles([]);
    setWorkspaceFileIndex(null);
    setSelectedId(sid);
    syncRoutePath(`/sessions/${encodeURIComponent(sid)}`, replace);
  }, []);

  const openNewSession = useCallback((replace = false) => {
    setCreateError(null);
    setSessionLoadError(null);
    setShowRoutines(false);
    setShowSessionMenu(false);
    setShowMobileInspector(false);
    setShowCreate(true);
    setSelectedId(null);
    syncRoutePath("/", replace);
  }, []);

  const openRoutines = useCallback((replace = false) => {
    setSessionLoadError(null);
    setShowCreate(false);
    setShowSessionMenu(false);
    setShowMobileInspector(false);
    setShowRoutines(true);
    setSelectedId(null);
    syncRoutePath("/routines", replace);
  }, []);

  useEffect(() => {
    if (!detail) return;
    if (
      detail.session.sessionMode !== "optchat" &&
      (rightTab === "tasks" || rightTab === "memory" || rightTab === "routines")
    ) {
      setRightTab("overview");
    } else if (detail.session.sessionMode === "optchat" && rightTab === "sidechat") {
      setRightTab("tasks");
    }
  }, [detail, rightTab]);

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
      if (s.optChatInbox) {
        setOptChatInbox(s.optChatInbox);
      } else if (m.optChatInbox) {
        setOptChatInbox(m.optChatInbox);
      }
      setGlobalError(null);
      // Adjust default classification for current persona if current choice isn't held
      setNewClassification((prev) => {
        if (m.actor.classifications.includes(prev)) return prev;
        const held = m.classifications.filter((c) => m.actor.classifications.includes(c.id));
        return (
          held[held.length - 1]?.id ??
          m.actor.classifications[m.actor.classifications.length - 1] ??
          "partner"
        );
      });
    } catch (err) {
      setGlobalError(err instanceof Error ? err.message : String(err));
    }
  }, []);

  const effectiveActor = authStatus?.provider === "oidc" ? "" : actorId;

  // Automatically clear unread indicator when viewing own OptChat session
  const activeOptChatId =
    detail?.session.sessionMode === "optchat" && !showCreate && !showRoutines
      ? detail.session.id
      : null;
  const activeOptChatUnread =
    activeOptChatId && optChatInbox.sessionId === activeOptChatId
      ? optChatInbox.unreadCount
      : detail?.session.sessionMode === "optchat"
        ? detail.session.unreadCount ?? 0
        : 0;
  useEffect(() => {
    if (!activeOptChatId || activeOptChatUnread <= 0) return;
    void markSessionRead(effectiveActor, activeOptChatId)
      .then((r) => setOptChatInbox(r.optChatInbox))
      .catch(() => {});
  }, [activeOptChatId, activeOptChatUnread, effectiveActor]);

  const handleOpenOptChatSession = useCallback(async () => {
    if (openingOptChat) return;
    setOpeningOptChat(true);
    setGlobalError(null);
    try {
      const res = await openOptChatSession(effectiveActor);
      openSession(res.session.id);
      setRightTab("tasks");
      void markSessionRead(effectiveActor, res.session.id)
        .then((r) => setOptChatInbox(r.optChatInbox))
        .catch(() => {});
      void fetchSessions(effectiveActor)
        .then((r) => {
          setSessions(r.sessions);
          if (r.usageBySession) setUsageBySession(r.usageBySession);
          if (r.optChatInbox) setOptChatInbox(r.optChatInbox);
        })
        .catch(() => {});
    } catch (err) {
      setGlobalError(err instanceof Error ? err.message : String(err));
    } finally {
      setOpeningOptChat(false);
    }
  }, [effectiveActor, openSession, openingOptChat]);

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
        if (evt.kind === "optchat_memory") {
          void fetchOptChatMemory(effectiveActor, selectedId)
            .then((nextMemory) => {
              setDetail((prev) =>
                prev && prev.session.id === selectedId
                  ? { ...prev, optChatMemory: nextMemory }
                  : prev,
              );
            })
            .catch(() => {});
          return;
        }
        if (evt.kind === "schedules_updated") {
          void fetchScheduledJobs(effectiveActor)
            .then((res) => setScheduledJobs(res.jobs))
            .catch(() => {});
          return;
        }
        if (evt.kind === "tasks_updated") {
          void fetchPersonalTasks(effectiveActor, selectedId)
            .then((res) => {
              setDetail((prev) =>
                prev && prev.session.id === selectedId
                  ? { ...prev, personalTasks: res.tasks }
                  : prev,
              );
            })
            .catch(() => {});
          return;
        }
        if (evt.kind === "status" && evt.payload.delegationUpdated === true) {
          void loadDetail(selectedId);
          void fetchSessions(effectiveActor)
            .then((r) => {
              setSessions(r.sessions);
              if (r.usageBySession) setUsageBySession(r.usageBySession);
              if (r.optChatInbox) setOptChatInbox(r.optChatInbox);
            })
            .catch(() => {});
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
          evt.kind === "ui" ||
          evt.kind === "ui_action" ||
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
              if (r.optChatInbox) setOptChatInbox(r.optChatInbox);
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
      "ui",
      "ui_action",
      "pr",
      "preview",
      "policy_audit",
      "status",
      "usage",
      "queue",
      "compaction",
      "compaction_status",
      "optchat_memory",
      "schedules_updated",
      "tasks_updated",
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
        return;
      }
      if (e.key === "Escape") {
        if (artifactModal) {
          setArtifactModal(null);
        } else if (workspaceModal) {
          setWorkspaceModal(null);
        } else if (forkModal && !forking) {
          setForkModal(null);
        } else if (confirmDeleteSession && !managingSession) {
          setConfirmDeleteSession(null);
        } else if (showUsageDashboard) {
          setShowUsageDashboard(false);
        } else if (showMcp) {
          setShowMcp(false);
        } else if (showSkills) {
          setShowSkills(false);
          setInitialSkillFocus(null);
        } else if (showSearchModal) {
          setShowSearchModal(false);
        } else if (showSessionMenu) {
          setShowSessionMenu(false);
        } else if (showAccountMenu) {
          setShowAccountMenu(false);
        } else if (showModelPopover) {
          setShowModelPopover(false);
        } else if (showMobileInspector) {
          setShowMobileInspector(false);
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    artifactModal,
    workspaceModal,
    forkModal,
    forking,
    confirmDeleteSession,
    managingSession,
    showUsageDashboard,
    showMcp,
    showSkills,
    showSearchModal,
    showSessionMenu,
    showAccountMenu,
    showModelPopover,
    showMobileInspector,
  ]);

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
      activeSkillCatalog.playbooks.length + (activeSkillCatalog.skills?.length ?? 0)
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

  const composerAtMention = useMemo(() => {
    const entries =
      selectedId && workspaceFileIndex?.sessionId === selectedId ? workspaceFileIndex.entries : [];
    return getAtFileMentionContext(composerText, composerCursorPos, entries);
  }, [composerText, composerCursorPos, selectedId, workspaceFileIndex]);

  useEffect(() => {
    setNewSlashIdx(0);
    setNewSlashDismissed(false);
  }, [newPrompt]);

  useEffect(() => {
    setComposerSlashIdx(0);
    setComposerSlashDismissed(false);
  }, [composerText]);

  useEffect(() => {
    setAtMenuIdx(0);
    setAtMenuDismissed(false);
  }, [composerAtMention.active, composerAtMention.query]);

  // Lazily index workspace files only when the user invokes `@` in the composer
  const workspaceFileIndexRef = useRef(workspaceFileIndex);
  workspaceFileIndexRef.current = workspaceFileIndex;
  useEffect(() => {
    if (!composerAtMention.active || !selectedId) return;
    const current = workspaceFileIndexRef.current;
    if (
      current &&
      current.sessionId === selectedId &&
      current.nonce === changesRefreshNonce
    ) {
      return;
    }
    let cancelled = false;
    setWorkspaceFilesLoading(true);
    void fetchWorkspaceFiles(effectiveActor, selectedId, { dir: ".", wake: false })
      .then((res) => {
        if (cancelled) return;
        setWorkspaceFileIndex({
          sessionId: selectedId,
          nonce: changesRefreshNonce,
          loaded: res.loaded,
          sandboxPaused: !res.loaded,
          entries: res.entries,
        });
      })
      .catch(() => {
        if (cancelled) return;
        setWorkspaceFileIndex({
          sessionId: selectedId,
          nonce: changesRefreshNonce,
          loaded: false,
          sandboxPaused: true,
          entries: [],
        });
      })
      .finally(() => {
        if (!cancelled) setWorkspaceFilesLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [composerAtMention.active, selectedId, effectiveActor, changesRefreshNonce]);

  // Reset Diff/File modal inline instruction state whenever modal opens/switches file
  useEffect(() => {
    setDiffModalLine(null);
    setDiffModalInstruction("");
  }, [workspaceModal]);

  const openSkillsModal = useCallback((skillQuery?: string) => {
    setInitialSkillFocus(skillQuery ?? null);
    setShowSkills(true);
  }, []);

  const quickStartSkills = useMemo(() => {
    const catalog = meta?.skills;
    if (!catalog) return [];
    const bySlug = new Map<string, (typeof catalog.playbooks)[number]>();
    for (const s of [...catalog.playbooks, ...catalog.skills]) {
      bySlug.set(s.slug, s);
    }
    const preferredOrder = ["feature", "bugfix", "research", "review", "how", "architect", "learn"];
    const result = [];
    for (const slug of preferredOrder) {
      const found = bySlug.get(slug);
      if (found) result.push(found);
    }
    return result;
  }, [meta?.skills]);

  const sessionUsedSkills = useMemo(() => {
    const evts = detail?.events ?? [];
    if (evts.length === 0) return [];
    const catalogItems = [
      ...(activeSkillCatalog?.playbooks ?? []),
      ...(activeSkillCatalog?.skills ?? []),
      ...(activeSkillCatalog?.principles ?? []),
      ...(activeSkillCatalog?.repoRules ?? []),
    ];
    const findInCatalog = (raw: string) => {
      const clean = raw.trim().replace(/^\/+/, "").toLowerCase();
      return catalogItems.find(
        (c) => c.slug.toLowerCase() === clean || c.name.toLowerCase() === clean,
      );
    };
    const seen = new Map<
      string,
      {
        key: string;
        slug: string;
        name: string;
        kind: string;
        mode: "explicit" | "auto";
        summaryJa?: string;
      }
    >();

    for (const evt of evts) {
      if (evt.kind === "user" && evt.payload.activatedSkill && typeof evt.payload.activatedSkill === "object") {
        const act = evt.payload.activatedSkill as { name?: string; slug?: string; kind?: string };
        const rawSlug = (act.slug ?? act.name ?? "").trim();
        if (!rawSlug) continue;
        const cat = findInCatalog(rawSlug);
        const slug = cat?.slug ?? rawSlug;
        const key = slug.toLowerCase();
        seen.set(key, {
          key,
          slug,
          name: cat?.name ?? act.name ?? slug,
          kind: cat?.kind ?? act.kind ?? "skill",
          mode: "explicit",
          summaryJa: cat?.summaryJa ?? cat?.description,
        });
      } else if (
        (evt.kind === "tool_start" || evt.kind === "tool_end") &&
        String(evt.payload.name ?? "") === "load_skill"
      ) {
        const summary = String(evt.payload.summary ?? "").trim();
        const rawTarget = summary.replace(/\s*\(ref:[\s\S]*\)\s*$/, "").trim();
        if (!rawTarget) continue;
        const cat = findInCatalog(rawTarget);
        const slug = cat?.slug ?? rawTarget.replace(/^(?:playbook|skill|principle)-/i, "");
        const key = slug.toLowerCase();
        const existing = seen.get(key);
        if (!existing) {
          seen.set(key, {
            key,
            slug,
            name: cat?.name ?? rawTarget,
            kind: cat?.kind ?? "skill",
            mode: "auto",
            summaryJa: cat?.summaryJa ?? cat?.description,
          });
        }
      }
    }
    return [...seen.values()];
  }, [detail?.events, activeSkillCatalog]);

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

  const myOptChatSession = useMemo(
    () =>
      sessions.find(
        (s) => s.sessionMode === "optchat" && (!meta || s.ownerId === meta.actor.id),
      ),
    [sessions, meta],
  );

  const filteredSessions = useMemo(() => {
    return sessions.filter((s) => {
      if (s.sessionMode === "optchat") return false;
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

  const uiActionByUiId = useMemo(() => {
    const map = new Map<string, KovinUiActionEventPayload>();
    for (const evt of detail?.events ?? []) {
      if (evt.kind === "ui_action" && typeof evt.payload.uiId === "string") {
        map.set(evt.payload.uiId, evt.payload as unknown as KovinUiActionEventPayload);
      }
    }
    return map;
  }, [detail?.events]);

  const handleRespondUiAction = useCallback(
    async (input: { uiId: string; buttonId: string; label: string; value?: string }) => {
      if (!selectedId) return;
      try {
        await sendUiAction(effectiveActor, selectedId, input);
      } catch (err) {
        setGlobalError(err instanceof Error ? err.message : String(err));
      }
    },
    [selectedId, effectiveActor],
  );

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
      const defaultTitle = sess.title.endsWith("（分岐）")
        ? sess.title
        : `${sess.title}（分岐）`;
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
    const { acceptedImages, acceptedFiles, error } = await readAttachmentsFromFiles(
      files,
      newImages.length,
      newFiles.length,
    );
    if (error) setCreateError(error);
    else if (acceptedImages.length > 0 || acceptedFiles.length > 0) setCreateError(null);
    if (acceptedImages.length > 0) {
      setNewImages((prev) => [...prev, ...acceptedImages].slice(0, MAX_USER_IMAGES));
    }
    if (acceptedFiles.length > 0) {
      setNewFiles((prev) => [...prev, ...acceptedFiles].slice(0, MAX_USER_FILES));
    }
  }

  async function handleAddComposerImages(files: FileList | File[]) {
    const { acceptedImages, acceptedFiles, error } = await readAttachmentsFromFiles(
      files,
      composerImages.length,
      composerFiles.length,
    );
    if (error) setGlobalError(error);
    if (acceptedImages.length > 0) {
      setComposerImages((prev) => [...prev, ...acceptedImages].slice(0, MAX_USER_IMAGES));
    }
    if (acceptedFiles.length > 0) {
      setComposerFiles((prev) => [...prev, ...acceptedFiles].slice(0, MAX_USER_FILES));
    }
  }

  const handleMentionFileInComposer = useCallback((workspacePath: string) => {
    setComposerText((prev) => {
      const next = prev.trim() ? `${prev.trimEnd()} \`${workspacePath}\` ` : `\`${workspacePath}\` `;
      setComposerCursorPos(next.length);
      return next;
    });
    setShowMobileInspector(false);
    window.setTimeout(() => composerTextareaRef.current?.focus(), 0);
  }, []);

  const handleQuickPromptInComposer = useCallback((promptText: string) => {
    setComposerText(promptText);
    setComposerCursorPos(promptText.length);
    setComposerSlashDismissed(true);
    setShowMobileInspector(false);
    window.setTimeout(() => composerTextareaRef.current?.focus(), 0);
  }, []);

  async function handleSendDiffModalInstruction(e?: React.FormEvent) {
    e?.preventDefault();
    if (!workspaceModal || !selectedId || diffModalSending) return;
    const rawNote = diffModalInstruction.trim();
    if (!rawNote) return;
    const targetPath =
      workspaceModal.kind === "diff"
        ? workspaceModal.data.workspacePath
        : workspaceModal.data.path;
    const locationTag = diffModalLine
      ? `\`${targetPath}:L${diffModalLine.line}\``
      : `\`${targetPath}\``;
    const content = `${locationTag} についての修正指示:\n${rawNote}`;

    setDiffModalSending(true);
    try {
      const dispatchMode = detail?.session.status === "running" ? "steer" : undefined;
      const res = await sendMessage(effectiveActor, selectedId, content, undefined, dispatchMode);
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
      setWorkspaceModal(null);
      setShowMobileInspector(false);
    } catch (err) {
      setGlobalError(err instanceof Error ? err.message : String(err));
    } finally {
      setDiffModalSending(false);
    }
  }

  async function handleCreateSubmit(e?: React.FormEvent) {
    e?.preventDefault();
    if (creating) return;
    if (!newPrompt.trim() && newImages.length === 0 && newFiles.length === 0 && !newRepo.trim()) {
      setCreateError("指示または添付ファイルを入力してください。");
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
        files: toFileInputs(newFiles),
      });
      setShowModelPopover(false);
      setNewRepo("");
      setNewPrompt("");
      setNewImages([]);
      setNewFiles([]);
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

  async function handleCompactSession(instructions?: string): Promise<{ compacted: boolean; reason?: string }> {
    if (!selectedId) {
      return { compacted: false, reason: "セッションが選択されていません。" };
    }
    setCompactingSession(true);
    try {
      const res = await compactSession(effectiveActor, selectedId, instructions);
      if (res.usage) {
        setDetail((prev) =>
          prev && prev.session.id === selectedId ? { ...prev, usage: res.usage } : prev,
        );
      }
      if (res.compacted) {
        void loadDetail(selectedId);
      }
      return { compacted: res.compacted, reason: res.reason };
    } finally {
      setCompactingSession(false);
    }
  }

  async function handleSend(e?: React.FormEvent) {
    e?.preventDefault();
    if (
      !selectedId ||
      (!composerText.trim() && composerImages.length === 0 && composerFiles.length === 0) ||
      sending
    ) {
      return;
    }
    const text = composerText.trim();
    const pendingImages = composerImages;
    const pendingFiles = composerFiles;

    // `/btw <question>` shortcut: route directly to parallel Side Chat without touching main conversation
    const btwMatch =
      pendingImages.length === 0 && pendingFiles.length === 0
        ? text.match(/^\/btw(?:\s+([\s\S]*))?$/i)
        : null;
    if (btwMatch) {
      const question = (btwMatch[1] ?? "").trim();
      setComposerText("");
      setComposerCursorPos(0);
      setRightTab("sidechat");
      setShowMobileInspector(true);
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
    setComposerCursorPos(0);
    setComposerImages([]);
    setComposerFiles([]);
    setSending(true);
    try {
      const dispatchMode = detail?.session.status === "running" ? "steer" : undefined;
      const res = await sendMessage(
        effectiveActor,
        selectedId,
        text,
        toImageInputs(pendingImages),
        dispatchMode,
        toFileInputs(pendingFiles),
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
      setComposerFiles(pendingFiles);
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

  const totalCostUsd = Object.values(usageBySession).reduce((acc, u) => acc + u.costTotal, 0);
  const mcpConnectedCount = mcpServers.filter((s) => s.status === "connected").length;
  const mcpHasError = mcpServers.some((s) => s.status === "error");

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
              <p className="text-xs text-slate-400">AI 開発・業務アシスタント</p>
            </div>
          </div>

          <p className="mt-5 text-xs leading-relaxed text-slate-300">
            社内アカウントでログインして利用します。所属グループに応じて閲覧範囲や利用できるリポジトリが自動で設定されます。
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
            <span>安全に認証されます</span>
          </div>
        </div>
      </div>
    );
  }

  const slackLink = authStatus?.linkedIdentities?.find((l) => l.provider === "slack");

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-slate-950 text-slate-100">
      {/* Top Header Bar */}
      <header className="relative z-20 flex h-13 shrink-0 items-center justify-between border-b border-slate-800/90 bg-slate-900/80 px-4 backdrop-blur">
        <button
          type="button"
          onClick={() => openNewSession()}
          className="flex items-center gap-2 font-semibold tracking-tight text-white hover:opacity-90"
        >
          <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-indigo-500/20 text-indigo-400 ring-1 ring-indigo-500/40">
            <Bot className="h-4 w-4" />
          </div>
          <span className="text-base">kovin</span>
        </button>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => openSkillsModal()}
            title="使えるスキルの一覧を表示"
            className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-slate-800 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-300 hover:border-indigo-500/40 hover:text-white"
          >
            <BookOpen className="h-3.5 w-3.5 text-indigo-400" />
            <span>スキル ({activeSkillTotalCount})</span>
          </button>

          {authStatus?.provider !== "oidc" && (
            <div className="flex items-center gap-1.5 rounded-lg border border-slate-700/80 bg-slate-950 px-2.5 py-1">
              <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
              <select
                aria-label="ロール切替"
                value={actorId}
                onChange={(e) => setActorId(e.target.value)}
                className="bg-transparent text-xs font-medium text-slate-100 focus:outline-none"
              >
                {(meta?.actors ?? []).map((a) => (
                  <option key={a.id} value={a.id} className="bg-slate-900 text-slate-100">
                    {a.name}
                  </option>
                ))}
              </select>
            </div>
          )}

          {/* Account / Tools Menu (Cost, MCP, Slack link, Logout) */}
          <div className="relative">
            <button
              type="button"
              aria-label="アカウント・設定メニュー"
              aria-expanded={showAccountMenu}
              onClick={() => setShowAccountMenu((v) => !v)}
              className={`relative inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border px-2.5 py-1.5 text-xs transition ${
                showAccountMenu
                  ? "border-indigo-500/50 bg-indigo-500/15 text-white"
                  : "border-slate-800 bg-slate-900 text-slate-300 hover:border-slate-700 hover:text-white"
              }`}
            >
              {authStatus?.provider === "oidc" ? (
                <>
                  <ShieldCheck className="h-3.5 w-3.5 text-emerald-400" />
                  <span className="max-w-32 truncate font-medium text-slate-100">
                    {meta?.actor.name ?? authStatus.actor?.name}
                  </span>
                </>
              ) : (
                <>
                  <MoreHorizontal className="h-3.5 w-3.5" />
                  <span>メニュー</span>
                </>
              )}
              <ChevronDown className="h-3 w-3 text-slate-400" />
              {mcpHasError && meta?.actor.role === "admin" && (
                <span
                  className="absolute -top-0.5 -right-0.5 h-2 w-2 rounded-full bg-rose-500 ring-2 ring-slate-900"
                  title="外部連携ツールにエラーがあります"
                />
              )}
            </button>

            {showAccountMenu && (
              <>
                <div
                  className="fixed inset-0 z-30"
                  onClick={() => setShowAccountMenu(false)}
                />
                <div className="absolute right-0 z-40 mt-1.5 w-60 overflow-hidden rounded-xl border border-slate-700/90 bg-slate-900 py-1 text-xs shadow-2xl">
                  {authStatus?.provider === "oidc" && (
                    <div className="border-b border-slate-800 px-3 py-2">
                      <div className="truncate font-medium text-white">
                        {meta?.actor.name ?? authStatus.actor?.name}
                      </div>
                      <div className="mt-1">
                        <ClassificationBadge
                          classification={
                            meta?.actor.classifications[meta.actor.classifications.length - 1] ??
                            "partner"
                          }
                          label={
                            classificationMap.get(
                              meta?.actor.classifications[meta.actor.classifications.length - 1] ??
                                "partner",
                            )?.label
                          }
                        />
                      </div>
                    </div>
                  )}

                  <button
                    type="button"
                    onClick={() => {
                      setShowAccountMenu(false);
                      setShowUsageDashboard(true);
                    }}
                    className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-slate-200 hover:bg-slate-800 hover:text-white"
                  >
                    <span className="inline-flex items-center gap-2">
                      <Coins className="h-3.5 w-3.5 text-amber-400" />
                      <span>利用状況・コスト</span>
                    </span>
                    <span className="font-mono text-[11px] text-slate-400">
                      {formatUsd(totalCostUsd)}
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setShowAccountMenu(false);
                      setShowMcp(true);
                    }}
                    className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-slate-200 hover:bg-slate-800 hover:text-white"
                  >
                    <span className="inline-flex items-center gap-2">
                      <Plug
                        className={`h-3.5 w-3.5 ${
                          mcpHasError
                            ? "text-rose-400"
                            : mcpConnectedCount > 0
                              ? "text-emerald-400"
                              : "text-slate-400"
                        }`}
                      />
                      <span>外部連携ツール</span>
                    </span>
                    <span className="font-mono text-[11px] text-slate-400">
                      {mcpConnectedCount}
                      {mcpServers.length > 0 ? `/${mcpServers.length}` : ""}
                    </span>
                  </button>

                  {slackLink && (
                    <div className="flex items-center justify-between gap-2 border-t border-slate-800 px-3 py-2 text-[11px]">
                      <span className="truncate text-sky-300">
                        Slack: {slackLink.externalUserName ?? slackLink.externalUserId}
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          if (!window.confirm("Slack アカウントの連携を解除しますか？")) return;
                          setShowAccountMenu(false);
                          void unlinkIdentity(effectiveActor, "slack")
                            .then(() => loadMetaAndSessions(actorId))
                            .catch((err) =>
                              setGlobalError(err instanceof Error ? err.message : String(err)),
                            );
                        }}
                        className="shrink-0 rounded px-1.5 py-0.5 text-[10px] text-slate-400 hover:bg-rose-500/20 hover:text-rose-200"
                      >
                        連携解除
                      </button>
                    </div>
                  )}

                  {authStatus?.provider === "oidc" && (
                    <div className="border-t border-slate-800 pt-1">
                      <a
                        href="/auth/logout"
                        className="flex w-full items-center gap-2 px-3 py-2 text-slate-300 hover:bg-slate-800 hover:text-white"
                      >
                        <LogOut className="h-3.5 w-3.5" />
                        <span>ログアウト</span>
                      </a>
                    </div>
                  )}
                </div>
              </>
            )}
          </div>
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
              disabled={openingOptChat}
              onClick={() => void handleOpenOptChatSession()}
              title={
                meta?.slackDmSingleSession
                  ? "過去の会話を継続して覚えている自分専用のセッション（Slack DM と共有）"
                  : "過去の会話を継続して覚えている自分専用のセッション"
              }
              className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-xs font-medium transition disabled:opacity-60 ${
                detail?.session.sessionMode === "optchat" && !showCreate && !showRoutines
                  ? "bg-indigo-600/20 text-white ring-1 ring-indigo-500/40"
                  : "text-slate-200 hover:bg-slate-800/70 hover:text-white"
              }`}
            >
              <span className="flex min-w-0 items-center gap-2.5">
                <InfinityIcon
                  className={`h-4 w-4 shrink-0 ${
                    detail?.session.sessionMode === "optchat" && !showCreate && !showRoutines
                      ? "text-indigo-300"
                      : "text-violet-400"
                  }`}
                />
                <span className="truncate">
                  {openingOptChat ? "読み込み中..." : "マイセッション"}
                </span>
              </span>
              <span className="flex shrink-0 items-center gap-1">
                {myOptChatSession?.status === "running" && (
                  <span className="inline-block h-1.5 w-1.5 animate-pulse rounded-full bg-sky-400" />
                )}
                {optChatInbox.pendingApprovalCount > 0 ? (
                  <span
                    title={`承認待ちの提案が ${optChatInbox.pendingApprovalCount} 件あります`}
                    className="shrink-0 whitespace-nowrap rounded-full border border-amber-400/50 bg-amber-500/20 px-1.5 py-0.5 text-[9px] font-semibold text-amber-200"
                  >
                    承認待ち {optChatInbox.pendingApprovalCount}
                  </span>
                ) : optChatInbox.unreadCount > 0 ? (
                  <span
                    title={`未読のお知らせが ${optChatInbox.unreadCount} 件あります`}
                    className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full bg-violet-500 px-1.5 py-0.5 font-mono text-[9px] font-semibold text-white"
                  >
                    <Bell className="h-2.5 w-2.5 shrink-0" />
                    {optChatInbox.unreadCount}
                  </span>
                ) : null}
              </span>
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
                      : enabledStandardRoutinesCount > 0
                        ? "text-sky-400"
                        : "text-slate-400"
                  }`}
                />
                <span>ルーティン</span>
              </span>
              {standardScheduledJobs.length > 0 && (
                <span className="rounded-full bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-slate-300">
                  {enabledStandardRoutinesCount}
                </span>
              )}
            </button>
          </nav>

          {/* Unified Search + Visibility Filter */}
          <div className="space-y-2 border-b border-slate-800/80 p-3">
            <div className="relative flex items-center">
              <Search className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-slate-500" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="セッション検索..."
                className="w-full rounded-lg border border-slate-800 bg-slate-950 py-1.5 pr-12 pl-8 text-xs text-slate-200 placeholder:text-slate-500 focus:border-indigo-500 focus:outline-none"
              />
              <div className="absolute right-1.5 flex items-center gap-1">
                {searchQuery && (
                  <button
                    type="button"
                    aria-label="検索をクリア"
                    onClick={() => setSearchQuery("")}
                    className="rounded p-0.5 text-slate-500 hover:text-slate-200"
                  >
                    <X className="h-3 w-3" />
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setShowSearchModal(true)}
                  title="過去セッションの会話・エラーを全文検索 (Ctrl+K / ⌘K)"
                  className="rounded border border-slate-700/80 bg-slate-900 px-1.5 py-0.5 font-mono text-[10px] text-slate-400 transition hover:border-indigo-500/50 hover:text-slate-200"
                >
                  ⌘K
                </button>
              </div>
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
                  {tab === "all" ? "すべて" : tab === "team" ? "チーム" : "個人"}
                </button>
              ))}
            </div>
          </div>

          <div className="flex-1 overflow-y-auto p-2">
            {showArchived && (
              <div className="mb-2 flex items-center justify-between rounded-lg border border-slate-800 bg-slate-950/70 px-2.5 py-1.5 text-[11px] text-slate-400">
                <span className="inline-flex items-center gap-1.5 font-medium text-slate-300">
                  <Archive className="h-3 w-3" />
                  アーカイブ済み ({archivedSessionsCount})
                </span>
                <button
                  type="button"
                  onClick={() => setShowArchived(false)}
                  className="text-indigo-400 hover:text-indigo-300"
                >
                  戻る
                </button>
              </div>
            )}

            {groupedSessions.length === 0 ? (
              <div className="px-3 py-8 text-center text-xs text-slate-500">
                {showArchived
                  ? "アーカイブ済みのセッションはありません。"
                  : "表示できるセッションはありません。"}
              </div>
            ) : (
              <div className="space-y-3">
                {groupedSessions.map((group) => (
                  <div key={group.key}>
                    <div className="px-2.5 pt-1 pb-1 text-[11px] font-medium text-slate-500">
                      {group.label}
                    </div>
                    <div className="space-y-0.5">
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
                            <div className="mt-1 flex items-center justify-between gap-2 text-[11px] text-slate-400">
                              <div className="flex min-w-0 items-center gap-1.5">
                                {s.visibility === "personal" ? (
                                  <Lock className="h-3 w-3 shrink-0 text-slate-500" />
                                ) : (
                                  <Users className="h-3 w-3 shrink-0 text-indigo-400/80" />
                                )}
                                {s.repo ? (
                                  <span className="truncate">{s.repo}</span>
                                ) : (
                                  <span className="truncate text-slate-500">
                                    {s.visibility === "personal" ? "個人" : "チーム"}
                                  </span>
                                )}
                              </div>
                              <div className="flex shrink-0 items-center gap-1.5 text-[10px]">
                                {allowedClassificationsForActor.length > 1 && (
                                  <span
                                    className={`rounded px-1 py-0.5 text-[9px] font-medium ${
                                      s.classification === "employee"
                                        ? "bg-indigo-500/15 text-indigo-300"
                                        : "bg-amber-500/15 text-amber-300"
                                    }`}
                                  >
                                    {clsLabel}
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

          {/* Subtle Archive Footer Toggle */}
          {(archivedSessionsCount > 0 || showArchived) && (
            <div className="border-t border-slate-800/80 p-2">
              <button
                type="button"
                onClick={() => setShowArchived((v) => !v)}
                className="flex w-full items-center justify-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[11px] text-slate-400 transition hover:bg-slate-800/70 hover:text-slate-200"
              >
                {showArchived ? (
                  <>
                    <ArchiveRestore className="h-3.5 w-3.5" />
                    <span>進行中のセッションを表示 ({activeSessionsCount})</span>
                  </>
                ) : (
                  <>
                    <Archive className="h-3.5 w-3.5" />
                    <span>アーカイブ済みを表示 ({archivedSessionsCount})</span>
                  </>
                )}
              </button>
            </div>
          )}
        </aside>

        {/* CENTER PANE: Routines View, Access Denied / 404, One-Box Start, OR Live Session Stream */}
        <main className="flex min-w-0 flex-1 flex-col bg-slate-950">
          {showRoutines && meta ? (
            <RoutinesView
              actorId={effectiveActor}
              meta={meta}
              initialJobs={standardScheduledJobs}
              onSelectSession={(sid) => {
                void fetchSessions(effectiveActor)
                  .then((r) => {
                    setSessions(r.sessions);
                    if (r.usageBySession) setUsageBySession(r.usageBySession);
                  })
                  .catch(() => {});
                openSession(sid);
              }}
              onJobsChanged={handleStandardJobsChanged}
            />
          ) : !showCreate && sessionLoadError ? (
            <div className="flex flex-1 flex-col items-center justify-center px-6 py-10">
              <div className="w-full max-w-md rounded-2xl border border-rose-500/30 bg-rose-950/30 p-6 text-center">
                <ShieldAlert className="mx-auto h-10 w-10 text-rose-400" />
                <h2 className="mt-3 text-base font-semibold text-white">
                  {sessionLoadError.status === 403
                    ? "このセッションを閲覧する権限がありません"
                    : "セッションが見つかりません"}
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
                      やりたいことを入力して Enter で開始できます。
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
                      <div className="font-semibold text-rose-100">セッションを開始できませんでした</div>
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
                    accept={ATTACHMENT_INPUT_ACCEPT}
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
                    placeholder="やりたいことを入力してください（/ でコマンド指定・ファイル添付にも対応）"
                    className="w-full resize-none bg-transparent px-4 pt-4 pb-2 text-sm leading-relaxed text-white placeholder:text-slate-500 focus:outline-none"
                  />

                  {(newImages.length > 0 || newFiles.length > 0) && (
                    <div className="flex flex-wrap items-center gap-2 px-4 pb-3">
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
                      {newFiles.map((f) => (
                        <div
                          key={f.id}
                          className="inline-flex max-w-xs items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-[11px] text-slate-200"
                          title={`${f.name} (${f.lineCount} 行 · ${Math.max(1, Math.round(f.sizeBytes / 1024))} KB)`}
                        >
                          <FileText className="h-3.5 w-3.5 shrink-0 text-sky-400" />
                          <span className="truncate font-mono">{f.name}</span>
                          <span className="shrink-0 text-[10px] text-slate-500">
                            {f.lineCount}行
                          </span>
                          <button
                            type="button"
                            onClick={() =>
                              setNewFiles((prev) => prev.filter((item) => item.id !== f.id))
                            }
                            aria-label={`${f.name} を削除`}
                            className="shrink-0 rounded p-0.5 text-slate-400 hover:bg-rose-600/30 hover:text-rose-200"
                          >
                            <X className="h-3 w-3" />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}

                  {/* Compact inline controls bar */}
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-b-2xl border-t border-slate-800/80 bg-slate-950/50 px-3 py-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      {/* Image & text/log attach button */}
                      <button
                        type="button"
                        onClick={() => newFileInputRef.current?.click()}
                        disabled={
                          newImages.length >= MAX_USER_IMAGES && newFiles.length >= MAX_USER_FILES
                        }
                        title={`画像・テキストファイルを添付（画像最大${MAX_USER_IMAGES}枚・テキスト最大${MAX_USER_FILES}件）`}
                        className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border px-2 py-1 text-[11px] transition disabled:opacity-40 ${
                          newImages.length + newFiles.length > 0
                            ? "border-indigo-500/40 bg-indigo-500/10 text-indigo-300"
                            : "border-slate-800 bg-slate-900 text-slate-400 hover:text-slate-200"
                        }`}
                      >
                        <Paperclip className="h-3 w-3" />
                        <span>
                          {newImages.length + newFiles.length > 0
                            ? `添付 (${newImages.length + newFiles.length})`
                            : "添付"}
                        </span>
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

                      {/* Classification selector pill (only shown when actor can choose between multiple levels) */}
                      {allowedClassificationsForActor.length > 1 && (
                        <div
                          title="このセッションの情報区分を選択"
                          className="inline-flex items-center gap-1 rounded-lg border border-slate-800 bg-slate-900 px-2 py-1 text-[11px] text-slate-200"
                        >
                          <Shield className="h-3 w-3 text-indigo-400" />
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
                        </div>
                      )}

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

                      {/* Single Model & Effort Popover Pill */}
                      {usableProviders.length > 0 ? (
                        <div className="relative">
                          <button
                            type="button"
                            aria-label="モデルと推論強度を設定"
                            aria-expanded={showModelPopover}
                            onClick={() => setShowModelPopover((v) => !v)}
                            className={`inline-flex max-w-[240px] items-center gap-1.5 rounded-lg border px-2 py-1 text-[11px] transition ${
                              showModelPopover
                                ? "border-indigo-500/50 bg-indigo-500/15 text-white"
                                : "border-slate-800 bg-slate-900 text-slate-200 hover:border-slate-700"
                            }`}
                          >
                            <Bot className="h-3 w-3 shrink-0 text-indigo-400" />
                            <span className="truncate">
                              {formatModelDisplayName(usableProviders, newProvider, newModelId)}
                            </span>
                            {selectedModelThinkingLevels.length > 0 && (
                              <span className="shrink-0 text-sky-300">
                                · {EFFORT_LABELS[newThinkingLevel] ?? newThinkingLevel}
                              </span>
                            )}
                            <ChevronDown className="h-3 w-3 shrink-0 text-slate-400" />
                          </button>

                          {showModelPopover && (
                            <>
                              <div
                                className="fixed inset-0 z-30"
                                onClick={() => setShowModelPopover(false)}
                              />
                              <div className="absolute left-0 z-40 mt-1.5 w-80 max-w-[90vw] space-y-3 rounded-xl border border-slate-700/90 bg-slate-900 p-3.5 text-xs shadow-2xl">
                                <div className="space-y-1.5">
                                  <div className="flex items-center justify-between">
                                    <label className="text-[11px] font-medium text-slate-300">
                                      使用モデル
                                    </label>
                                    {selectedProviderMeta && (
                                      <span className="text-[10px] text-slate-400">
                                        {selectedProviderMeta.name}
                                      </span>
                                    )}
                                  </div>
                                  <select
                                    aria-label="使用モデル"
                                    value={`${newProvider}::${newModelId}`}
                                    onChange={(e) => {
                                      const [pId, mId] = e.target.value.split("::");
                                      if (pId) setNewProvider(pId);
                                      if (mId) setNewModelId(mId);
                                    }}
                                    className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-[11px] text-white focus:border-indigo-500 focus:outline-none"
                                  >
                                    {usableProviders.length === 1
                                      ? usableProviders[0].models.map((m) => (
                                          <option
                                            key={m.id}
                                            value={`${usableProviders[0].id}::${m.id}`}
                                            className="bg-slate-900 text-slate-100"
                                          >
                                            {m.name || m.id}
                                          </option>
                                        ))
                                      : usableProviders.map((p) => (
                                          <optgroup
                                            key={p.id}
                                            label={p.name}
                                            className="bg-slate-900 text-slate-300"
                                          >
                                            {p.models.map((m) => (
                                              <option
                                                key={`${p.id}::${m.id}`}
                                                value={`${p.id}::${m.id}`}
                                                className="bg-slate-900 text-slate-100"
                                              >
                                                {m.name || m.id}
                                              </option>
                                            ))}
                                          </optgroup>
                                        ))}
                                  </select>
                                </div>

                                {selectedModelThinkingLevels.length > 0 && (
                                  <div className="space-y-1.5">
                                    <label className="block text-[11px] font-medium text-slate-300">
                                      推論強度
                                    </label>
                                    <div className="flex flex-wrap gap-1.5">
                                      {selectedModelThinkingLevels.map((lvl) => (
                                        <button
                                          key={lvl}
                                          type="button"
                                          onClick={() => setNewThinkingLevel(lvl)}
                                          className={`rounded-lg border px-2.5 py-1 text-[11px] transition ${
                                            newThinkingLevel === lvl
                                              ? "border-sky-500/60 bg-sky-500/15 font-medium text-sky-200"
                                              : "border-slate-800 bg-slate-950 text-slate-400 hover:border-slate-700 hover:text-slate-200"
                                          }`}
                                        >
                                          {EFFORT_LABELS[lvl] ?? lvl}
                                        </button>
                                      ))}
                                    </div>
                                  </div>
                                )}
                              </div>
                            </>
                          )}
                        </div>
                      ) : (
                        <span
                          title="利用可能な AI モデルがまだ設定されていません。管理者にお問い合わせください。"
                          className="inline-flex items-center gap-1 rounded-lg border border-amber-500/40 bg-amber-500/10 px-2 py-1 text-[11px] text-amber-200"
                        >
                          <AlertTriangle className="h-3 w-3 shrink-0 text-amber-400" />
                          <span>AI 未設定</span>
                        </span>
                      )}
                    </div>

                    <button
                      type="submit"
                      disabled={
                        creating ||
                        usableProviders.length === 0 ||
                        (!newPrompt.trim() &&
                          newImages.length === 0 &&
                          newFiles.length === 0 &&
                          !newRepo.trim())
                      }
                      className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-3.5 py-1.5 text-xs font-medium text-white shadow-sm transition hover:bg-indigo-500 disabled:opacity-40"
                    >
                      <Send className="h-3.5 w-3.5" />
                      {creating ? "起動中..." : "開始"}
                    </button>
                  </div>
                </form>

                {quickStartSkills.length > 0 && (
                  <div className="mt-3 flex flex-wrap items-center justify-center gap-1.5">
                    {quickStartSkills.map((sk) => {
                      const active = newPrompt.trimStart().startsWith(`/${sk.slug} `);
                      const shortJa: Record<string, string> = {
                        feature: "機能追加",
                        bugfix: "バグ修正",
                        research: "調査",
                        review: "レビュー",
                        how: "仕組み解説",
                        architect: "設計相談",
                        learn: "知見を整理",
                      };
                      return (
                        <button
                          key={sk.name}
                          type="button"
                          title={sk.summaryJa || sk.description}
                          onClick={() => {
                            const prefix = `/${sk.slug} `;
                            setNewPrompt((prev) => {
                              const stripped = prev.replace(/^\/[A-Za-z0-9_-]*\s*/, "");
                              return `${prefix}${stripped}`;
                            });
                            setNewSlashDismissed(true);
                            newPromptTextareaRef.current?.focus();
                          }}
                          className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border px-2.5 py-1 text-[11px] transition ${
                            active
                              ? "border-indigo-500/60 bg-indigo-500/20 text-indigo-100"
                              : "border-slate-800 bg-slate-900/70 text-slate-300 hover:border-indigo-500/40 hover:bg-slate-900 hover:text-white"
                          }`}
                        >
                          <span className={`font-mono ${sk.kind === "playbook" ? "text-indigo-400" : "text-sky-400"}`}>
                            /{sk.slug}
                          </span>
                          {shortJa[sk.slug] && (
                            <span className="text-[10px] text-slate-400">{shortJa[sk.slug]}</span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          ) : (
            <>
              {/* Active Session Header */}
              <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-slate-800/90 bg-slate-900/40 px-4 py-2.5">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <StatusDot status={detail.session.status} />
                    <h2 className="truncate text-sm font-semibold text-white">
                      {detail.session.sessionMode === "optchat"
                        ? "マイセッション"
                        : detail.session.title}
                    </h2>
                    {detail.session.status === "closed" && (
                      <span className="shrink-0 whitespace-nowrap rounded-full border border-slate-700 bg-slate-800 px-2 py-0.5 text-[10px] font-medium text-slate-300">
                        アーカイブ済み
                      </span>
                    )}
                    <ClassificationBadge
                      classification={detail.session.classification}
                      label={classificationMap.get(detail.session.classification)?.label}
                    />
                    {detail.session.sessionMode === "optchat" &&
                      (() => {
                        const runningChildren = (detail.delegatedChildren ?? []).filter(
                          (c) => c.status === "running",
                        );
                        if (runningChildren.length === 0) return null;
                        return (
                          <button
                            type="button"
                            onClick={() => {
                              if (runningChildren.length === 1) {
                                openSession(runningChildren[0].id);
                              } else {
                                setRightTab("overview");
                                setShowMobileInspector(true);
                              }
                            }}
                            title={runningChildren.map((c) => c.title).join(" / ")}
                            className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border border-violet-500/40 bg-violet-500/15 px-2 py-0.5 text-[10px] font-medium text-violet-200 transition hover:bg-violet-500/25"
                          >
                            <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-violet-400" />
                            裏で {runningChildren.length} 件実行中
                          </button>
                        );
                      })()}
                  </div>
                  <div className="mt-0.5 flex min-w-0 items-center gap-2.5 text-[11px] text-slate-400">
                    {detail.session.delegatedFromSessionId && (
                      <button
                        type="button"
                        onClick={() => openSession(detail.session.delegatedFromSessionId!)}
                        className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap text-violet-300 hover:text-violet-200"
                      >
                        <InfinityIcon className="h-3 w-3 shrink-0" />
                        <span>マイセッションへ戻る</span>
                      </button>
                    )}
                    {detail.session.sessionMode !== "optchat" && detail.session.repo && (
                      <span className="inline-flex min-w-0 items-center gap-1 whitespace-nowrap">
                        <GitBranch className="h-3 w-3 shrink-0" />
                        <span className="truncate">
                          {detail.session.repo} ({detail.session.baseBranch})
                        </span>
                      </span>
                    )}
                    <span className="truncate whitespace-nowrap text-slate-500">
                      {formatModelDisplayName(
                        meta?.providers,
                        detail.session.provider,
                        detail.session.modelId,
                      )}
                    </span>
                  </div>
                </div>

                <div className="flex shrink-0 items-center gap-1.5">
                  {detail.session.status === "running" && (
                    <button
                      type="button"
                      onClick={() => void abortSession(effectiveActor, detail.session.id)}
                      className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-rose-500/40 bg-rose-500/10 px-2.5 py-1 text-xs text-rose-300 hover:bg-rose-500/20"
                    >
                      <Square className="h-3 w-3 shrink-0" /> 停止
                    </button>
                  )}

                  {detail.session.sessionMode !== "optchat" && (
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
                          <Link2 className="h-3 w-3 shrink-0" /> 共有
                        </>
                      )}
                    </button>
                  )}

                  {/* Responsive Right Inspector Toggle (visible on screens narrower than lg) */}
                  <button
                    type="button"
                    aria-label={
                      detail.session.sessionMode === "optchat"
                        ? "記憶・定期・変更パネルを開く"
                        : "詳細・変更・サブ質問パネルを開く"
                    }
                    title={
                      detail.session.sessionMode === "optchat"
                        ? "記憶・定期・変更を開く"
                        : "詳細・変更・サブ質問を開く"
                    }
                    onClick={() => setShowMobileInspector((v) => !v)}
                    className={`relative inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md border px-2 py-1 text-xs transition lg:hidden ${
                      showMobileInspector
                        ? "border-indigo-500/50 bg-indigo-500/15 text-white"
                        : "border-slate-700 bg-slate-900 text-slate-300 hover:bg-slate-800 hover:text-white"
                    }`}
                  >
                    <PanelRight className="h-3.5 w-3.5" />
                    {detail.sideChat?.running && (
                      <span className="absolute -top-0.5 -right-0.5 h-2 w-2 animate-pulse rounded-full bg-sky-400" />
                    )}
                  </button>

                  {/* Overflow Session Actions Menu (...) */}
                  <div className="relative">
                    <button
                      type="button"
                      aria-label="セッション操作メニュー"
                      aria-expanded={showSessionMenu}
                      onClick={() => setShowSessionMenu((v) => !v)}
                      className={`inline-flex shrink-0 items-center justify-center rounded-md border px-2 py-1 text-xs transition ${
                        showSessionMenu
                          ? "border-indigo-500/50 bg-indigo-500/15 text-white"
                          : "border-slate-700 bg-slate-900 text-slate-300 hover:bg-slate-800 hover:text-white"
                      }`}
                    >
                      <MoreHorizontal className="h-3.5 w-3.5" />
                    </button>

                    {showSessionMenu && (
                      <>
                        <div
                          className="fixed inset-0 z-30"
                          onClick={() => setShowSessionMenu(false)}
                        />
                        <div className="absolute right-0 z-40 mt-1.5 w-56 overflow-hidden rounded-xl border border-slate-700/90 bg-slate-900 py-1 text-xs shadow-2xl">
                          {detail.session.sessionMode !== "optchat" && (
                            <button
                              type="button"
                              disabled={detail.session.status === "running" || forking}
                              onClick={() => {
                                setShowSessionMenu(false);
                                openForkModal();
                              }}
                              className="flex w-full items-center gap-2 px-3 py-2 text-left text-slate-200 hover:bg-slate-800 hover:text-white disabled:opacity-40"
                            >
                              <GitFork className="h-3.5 w-3.5 text-emerald-400" />
                              <span>セッションを分岐</span>
                            </button>
                          )}

                          {meta &&
                            (detail.session.ownerId === meta.actor.id ||
                              (detail.session.sessionMode !== "optchat" &&
                                meta.actor.role === "admin")) && (
                              <div
                                className={
                                  detail.session.sessionMode === "optchat"
                                    ? ""
                                    : "mt-1 border-t border-slate-800 pt-1"
                                }
                              >
                                {detail.session.sessionMode !== "optchat" &&
                                  (detail.session.status === "closed" ? (
                                    <button
                                      type="button"
                                      disabled={managingSession}
                                      onClick={() => {
                                        setShowSessionMenu(false);
                                        void handleUnarchiveSession(detail.session.id);
                                      }}
                                      className="flex w-full items-center gap-2 px-3 py-2 text-left text-emerald-300 hover:bg-slate-800 disabled:opacity-40"
                                    >
                                      <ArchiveRestore className="h-3.5 w-3.5" />
                                      <span>アーカイブから復元</span>
                                    </button>
                                  ) : (
                                    <button
                                      type="button"
                                      disabled={managingSession}
                                      onClick={() => {
                                        setShowSessionMenu(false);
                                        void handleArchiveSession(detail.session.id);
                                      }}
                                      className="flex w-full items-center gap-2 px-3 py-2 text-left text-slate-200 hover:bg-slate-800 hover:text-white disabled:opacity-40"
                                    >
                                      <Archive className="h-3.5 w-3.5 text-slate-400" />
                                      <span>アーカイブ</span>
                                    </button>
                                  ))}

                                <button
                                  type="button"
                                  disabled={managingSession}
                                  onClick={() => {
                                    setShowSessionMenu(false);
                                    setConfirmDeleteSession(detail.session);
                                  }}
                                  className="flex w-full items-center gap-2 px-3 py-2 text-left text-rose-300 hover:bg-rose-950/50 hover:text-rose-200 disabled:opacity-40"
                                >
                                  <Trash2 className="h-3.5 w-3.5" />
                                  <span>
                                    {detail.session.sessionMode === "optchat"
                                      ? "記憶を初期化（完全削除）"
                                      : "完全削除"}
                                  </span>
                                </button>
                              </div>
                            )}
                        </div>
                      </>
                    )}
                  </div>
                </div>
              </div>

              {/* Event Timeline */}
              <div className="flex-1 overflow-y-auto px-5 py-4">
                <div className="mx-auto max-w-3xl space-y-3">
                  {detail.events.length === 0 && !streamDelta && !streamThinking && (
                    <div className="rounded-xl border border-dashed border-slate-800 p-6 text-center text-xs text-slate-500">
                      作業環境の準備ができました。下の入力欄から指示してください。
                    </div>
                  )}

                  {buildTimelineDisplayItems(detail.events).map((displayItem) => {
                    if (displayItem.kind === "tool_running") {
                      const cleanSummary = formatToolSummaryJa(
                        displayItem.name,
                        displayItem.summary,
                      );
                      return (
                        <div
                          key={displayItem.id}
                          className="flex items-center gap-2 rounded-lg border border-sky-500/30 bg-sky-950/20 px-3 py-1.5 text-[11px] text-sky-200"
                        >
                          <Terminal className="h-3.5 w-3.5 shrink-0 animate-pulse text-sky-400" />
                          <span className="truncate">
                            <span className="font-medium text-sky-200">
                              {formatToolLabelJa(displayItem.name)}
                            </span>
                            {cleanSummary && (
                              <span className="ml-1.5 text-slate-400">{cleanSummary}</span>
                            )}
                          </span>
                        </div>
                      );
                    }

                    if (displayItem.kind === "tool_group") {
                      const summaryNames = summarizeToolGroupNames(displayItem.items);
                      return (
                        <details
                          key={`group-${displayItem.id}`}
                          className="group/tg rounded-lg border border-slate-800/90 bg-slate-900/45 px-3 py-2 text-[11px] text-slate-300"
                        >
                          <summary className="flex cursor-pointer list-none items-center justify-between gap-2 select-none">
                            <div className="flex min-w-0 items-center gap-2">
                              <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                              <span className="shrink-0 font-medium text-slate-200">
                                {displayItem.items.length} 件の作業を完了
                              </span>
                              <span className="truncate text-[10px] text-slate-500">
                                （{summaryNames}）
                              </span>
                            </div>
                            <span className="shrink-0 text-[10px] text-slate-500 group-open/tg:hidden">
                              詳細 ▾
                            </span>
                            <span className="hidden shrink-0 text-[10px] text-slate-500 group-open/tg:inline">
                              閉じる ▴
                            </span>
                          </summary>
                          <div className="mt-2 space-y-1.5 border-t border-slate-800/80 pt-2">
                            {displayItem.items.map((tool) => {
                              const cleanSummary = formatToolSummaryJa(tool.name, tool.summary);
                              return (
                                <details
                                  key={tool.id}
                                  className="rounded-md border border-slate-800/80 bg-slate-950/60 px-2.5 py-1.5"
                                >
                                  <summary className="flex cursor-pointer items-center gap-1.5 text-[11px] text-slate-300">
                                    <CheckCircle2 className="h-3 w-3 shrink-0 text-emerald-400/80" />
                                    <span className="font-medium text-slate-200">
                                      {formatToolLabelJa(tool.name)}
                                    </span>
                                    {cleanSummary && (
                                      <span className="truncate text-slate-400">
                                        {cleanSummary}
                                      </span>
                                    )}
                                  </summary>
                                  <pre className="mt-1.5 max-h-48 overflow-auto rounded bg-slate-950 p-2 font-mono text-[10px] text-slate-300">
                                    {tool.output}
                                  </pre>
                                </details>
                              );
                            })}
                          </div>
                        </details>
                      );
                    }

                    if (displayItem.kind === "tool_done") {
                      const tool = displayItem.item;
                      const cleanSummary = formatToolSummaryJa(tool.name, tool.summary);
                      return (
                        <details
                          key={tool.id}
                          className={`rounded-lg border px-3 py-2 text-[11px] ${
                            tool.isError
                              ? "border-rose-500/35 bg-rose-950/30 text-rose-200"
                              : "border-slate-800 bg-slate-900/50 text-slate-300"
                          }`}
                        >
                          <summary className="flex cursor-pointer items-center gap-2 font-medium">
                            {tool.isError ? (
                              <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-rose-400" />
                            ) : (
                              <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                            )}
                            <span className="truncate">
                              <span>{formatToolLabelJa(tool.name)}</span>
                              {cleanSummary && (
                                <span className="ml-1.5 font-normal text-slate-400">
                                  {cleanSummary}
                                </span>
                              )}
                            </span>
                          </summary>
                          <pre className="mt-2 max-h-52 overflow-auto rounded bg-slate-950 p-2 font-mono text-[11px] text-slate-300">
                            {tool.output}
                          </pre>
                        </details>
                      );
                    }

                    const evt = displayItem.event;
                    if (evt.kind === "user") {
                      const text = String(evt.payload.text ?? "");
                      const isProactive = evt.payload.proactive === true;
                      const proactiveJobName =
                        typeof evt.payload.jobName === "string" && evt.payload.jobName.trim()
                          ? evt.payload.jobName.trim()
                          : "定期チェック";
                      if (isProactive) {
                        return (
                          <div key={evt.id} className="flex justify-center py-1">
                            <details className="w-full max-w-xl rounded-xl border border-violet-500/30 bg-violet-950/25 px-3.5 py-2 text-[11px] text-violet-200">
                              <summary className="flex cursor-pointer list-none items-center justify-between gap-2 select-none">
                                <span className="flex min-w-0 items-center gap-2 font-medium">
                                  <Bell className="h-3.5 w-3.5 shrink-0 text-violet-400" />
                                  <span className="truncate">定期チェック: {proactiveJobName}</span>
                                </span>
                                <span className="shrink-0 font-mono text-[10px] text-slate-400">
                                  {new Date(evt.createdAt).toLocaleString("ja-JP", {
                                    month: "numeric",
                                    day: "numeric",
                                    hour: "2-digit",
                                    minute: "2-digit",
                                  })}
                                </span>
                              </summary>
                              {text && (
                                <p className="mt-2 border-t border-violet-500/20 pt-2 whitespace-pre-wrap text-[11px] leading-relaxed text-slate-300">
                                  {text}
                                </p>
                              )}
                            </details>
                          </div>
                        );
                      }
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
                      const userFiles = Array.isArray(evt.payload.files)
                        ? (evt.payload.files as UserFileRef[]).filter(
                            (f) => f && typeof f.path === "string",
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
                                  <span className="inline-flex items-center gap-1 rounded-md border border-indigo-300/40 bg-indigo-950/50 px-1.5 py-0.5 font-mono text-[10px] font-medium text-indigo-100">
                                    <Sparkles className="h-2.5 w-2.5 text-indigo-200" />
                                    /{activatedSkill.slug}
                                  </span>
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
                            {userFiles.length > 0 && (
                              <div className="flex flex-wrap gap-1.5">
                                {userFiles.map((f, idx) => (
                                  <button
                                    key={`${f.path}-${idx}`}
                                    type="button"
                                    onClick={() => {
                                      void readArtifact(effectiveActor, detail.session.id, f.path)
                                        .then((res) =>
                                          setArtifactModal({
                                            kind: "text",
                                            path: f.path,
                                            content: res.content,
                                          }),
                                        )
                                        .catch((err) =>
                                          setGlobalError(
                                            err instanceof Error ? err.message : String(err),
                                          ),
                                        );
                                    }}
                                    title={`${f.name} (${f.lineCount} 行 · ${Math.max(1, Math.round((f.sizeBytes || 0) / 1024))} KB) — クリックで内容を確認`}
                                    className="inline-flex max-w-full items-center gap-1.5 rounded-lg border border-indigo-300/35 bg-indigo-950/45 px-2 py-1 text-[11px] text-indigo-100 transition hover:border-white/60 hover:bg-indigo-950/70"
                                  >
                                    <FileText className="h-3.5 w-3.5 shrink-0 text-sky-200" />
                                    <span className="truncate font-mono">{f.name}</span>
                                    <span className="shrink-0 text-[10px] text-indigo-200/75">
                                      {f.lineCount}行
                                    </span>
                                  </button>
                                ))}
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
                        typeof evt.payload.parentTitle === "string" && evt.payload.parentTitle.trim()
                          ? evt.payload.parentTitle.trim()
                          : "元のセッション";
                      return (
                        <div
                          key={evt.id}
                          className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-500/30 bg-emerald-950/20 px-3.5 py-2 text-xs text-emerald-200"
                        >
                          <div className="flex min-w-0 items-center gap-2">
                            <GitFork className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                            <span className="font-medium">この時点から分岐しました</span>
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
                      const delegationReport =
                        evt.payload.delegationReport &&
                        typeof evt.payload.delegationReport === "object"
                          ? (evt.payload.delegationReport as {
                              childSessionId?: string;
                              childTitle?: string;
                              repo?: string;
                              outcome?: "completed" | "waiting_input" | "failed";
                            })
                          : undefined;
                      if (!text && !thinkingText) return null;
                      const cardBorderCls = delegationReport
                        ? delegationReport.outcome === "failed"
                          ? "border-rose-500/35 bg-rose-950/15"
                          : delegationReport.outcome === "waiting_input"
                            ? "border-amber-500/35 bg-amber-950/15"
                            : "border-emerald-500/35 bg-emerald-950/15"
                        : "border-slate-800 bg-slate-900/70";
                      return (
                        <div key={evt.id} className={`group/asst rounded-xl border px-4 py-3 ${cardBorderCls}`}>
                          <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
                            <div className="flex items-center gap-1.5 text-[11px] font-medium text-indigo-400">
                              <Bot className="h-3.5 w-3.5" /> kovin
                              {delegationReport && (
                                <span
                                  className={`shrink-0 whitespace-nowrap rounded-full border px-1.5 py-0.5 text-[9px] font-medium ${
                                    delegationReport.outcome === "failed"
                                      ? "border-rose-500/40 bg-rose-500/15 text-rose-200"
                                      : delegationReport.outcome === "waiting_input"
                                        ? "border-amber-500/40 bg-amber-500/15 text-amber-200"
                                        : "border-emerald-500/40 bg-emerald-500/15 text-emerald-200"
                                  }`}
                                >
                                  {delegationReport.outcome === "failed"
                                    ? "裏タスク: エラー"
                                    : delegationReport.outcome === "waiting_input"
                                      ? "裏タスク: 確認待ち"
                                      : "裏タスク完了"}
                                </span>
                              )}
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
                              {entryId !== undefined &&
                                detail.session.sessionMode !== "optchat" && (
                                  <button
                                    type="button"
                                    disabled={detail.session.status === "running" || forking}
                                    onClick={() => openForkModal(entryId, text.slice(0, 140))}
                                    title="このメッセージ時点から別セッションへ分岐"
                                    className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-slate-700/80 bg-slate-950/80 px-2 py-0.5 text-[10px] text-slate-400 opacity-0 transition group-hover/asst:opacity-100 hover:border-emerald-500/50 hover:bg-emerald-950/40 hover:text-emerald-300 focus:opacity-100 disabled:opacity-0"
                                  >
                                    <GitFork className="h-2.5 w-2.5" />
                                    ここから分岐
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
                          {delegationReport?.childSessionId && (
                            <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 border-t border-slate-800/80 pt-2">
                              <span className="truncate text-[11px] text-slate-400">
                                {delegationReport.childTitle || "委譲した作業セッション"}
                                {delegationReport.repo ? ` · ${delegationReport.repo}` : ""}
                              </span>
                              <button
                                type="button"
                                onClick={() => openSession(delegationReport.childSessionId!)}
                                className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-indigo-500/40 bg-indigo-500/15 px-2.5 py-1 text-[11px] font-medium text-indigo-200 transition hover:bg-indigo-500/25 hover:text-white"
                              >
                                <ExternalLink className="h-3 w-3 shrink-0" />
                                作業セッションを開く
                              </button>
                            </div>
                          )}
                        </div>
                      );
                    }

                    if (evt.kind === "ui") {
                      const uiId = typeof evt.payload.uiId === "string" ? evt.payload.uiId : evt.id;
                      const spec = evt.payload.spec as KovinUiSpec | undefined;
                      if (!spec || typeof spec !== "object" || !spec.root || !spec.elements) {
                        return null;
                      }
                      const resolvedAction = uiActionByUiId.get(uiId);
                      return (
                        <div key={evt.id}>
                          <GenerativeUiCard
                            uiId={uiId}
                            spec={spec}
                            resolvedAction={resolvedAction}
                            disabled={detail.session.status === "closed"}
                            onRespond={handleRespondUiAction}
                          />
                        </div>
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
                              {art.title && art.title !== art.path && (
                                <div className="truncate text-[10px] text-indigo-300/70">{art.path}</div>
                              )}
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
                                プレビュー: {preview.label || `ポート ${preview.port}`}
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
                          ? "手動"
                          : rawReason === "overflow"
                            ? "自動整理"
                            : "自動";
                      return (
                        <details
                          key={evt.id}
                          className="group rounded-xl border border-sky-500/30 bg-sky-950/20 px-3.5 py-2.5 text-xs"
                        >
                          <summary className="flex cursor-pointer list-none items-center justify-between gap-2 text-sky-200 select-none">
                            <div className="flex flex-wrap items-center gap-2">
                              <Minimize2 className="h-3.5 w-3.5 shrink-0 text-sky-400" />
                              <span className="font-medium">これまでの会話を整理して軽くしました</span>
                              <span className="rounded-full border border-sky-500/30 bg-sky-500/15 px-1.5 py-0.5 text-[10px] text-sky-300">
                                {reasonLabel}
                              </span>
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
                              セキュリティ設定により操作が制限されました（{formatAuditActionJa(audit.action)}）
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
                  })}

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
                  accept={ATTACHMENT_INPUT_ACCEPT}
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

                  {((detail.pendingSteers?.length ?? 0) + (detail.queuedMessages?.length ?? 0)) > 0 && (
                    <div className="rounded-xl border border-sky-500/35 bg-sky-950/25 px-3 py-2 text-xs">
                      <div className="mb-1.5 flex items-center gap-1.5 font-medium text-sky-200">
                        <Zap className="h-3.5 w-3.5 animate-pulse text-sky-400" />
                        <span>
                          送信待ち (
                          {(detail.pendingSteers?.length ?? 0) + (detail.queuedMessages?.length ?? 0)}{" "}
                          件)
                        </span>
                        <span className="text-[10px] font-normal text-sky-300/75">
                          — 実行中の処理が区切れたタイミングで自動反映されます
                        </span>
                      </div>
                      <div className="space-y-1">
                        {(detail.pendingSteers ?? []).map((st) => (
                          <div
                            key={st.id}
                            className="flex items-center justify-between gap-2 rounded-lg border border-sky-500/20 bg-slate-950/80 px-2.5 py-1.5"
                          >
                            <div className="flex min-w-0 items-center gap-2">
                              <span className="truncate text-[11px] text-slate-200">
                                {st.content || "（添付ファイルのみ）"}
                              </span>
                              {st.images.length > 0 && (
                                <span className="inline-flex shrink-0 items-center gap-0.5 rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-300">
                                  <ImageIcon className="h-2.5 w-2.5" />
                                  {st.images.length}
                                </span>
                              )}
                            </div>
                            <span className="shrink-0 text-[10px] text-sky-300/80">まもなく反映</span>
                          </div>
                        ))}
                        {(detail.queuedMessages ?? []).map((q) => (
                          <div
                            key={q.id}
                            className="flex items-center justify-between gap-2 rounded-lg border border-sky-500/20 bg-slate-950/80 px-2.5 py-1.5"
                          >
                            <div className="flex min-w-0 items-center gap-2">
                              <span className="truncate text-[11px] text-slate-200">
                                {q.content || "（添付ファイルのみ）"}
                              </span>
                              {q.images.length > 0 && (
                                <span className="inline-flex shrink-0 items-center gap-0.5 rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-300">
                                  <ImageIcon className="h-2.5 w-2.5" />
                                  {q.images.length}
                                </span>
                              )}
                            </div>
                            <button
                              type="button"
                              title="取り消す"
                              aria-label="取り消す"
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
                        ))}
                      </div>
                    </div>
                  )}

                  {(composerImages.length > 0 || composerFiles.length > 0) && (
                    <div className="flex flex-wrap items-center gap-2">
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
                      {composerFiles.map((f) => (
                        <div
                          key={f.id}
                          className="inline-flex max-w-xs items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-[11px] text-slate-200"
                          title={`${f.name} (${f.lineCount} 行 · ${Math.max(1, Math.round(f.sizeBytes / 1024))} KB)`}
                        >
                          <FileText className="h-3.5 w-3.5 shrink-0 text-sky-400" />
                          <span className="truncate font-mono">{f.name}</span>
                          <span className="shrink-0 text-[10px] text-slate-500">
                            {f.lineCount}行
                          </span>
                          <button
                            type="button"
                            onClick={() =>
                              setComposerFiles((prev) => prev.filter((item) => item.id !== f.id))
                            }
                            aria-label={`${f.name} を削除`}
                            className="shrink-0 rounded p-0.5 text-slate-400 hover:bg-rose-600/30 hover:text-rose-200"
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
                            const next = `/${skill.slug} `;
                            setComposerText(next);
                            setComposerCursorPos(next.length);
                            setComposerSlashDismissed(true);
                            composerTextareaRef.current?.focus();
                          }}
                        />
                      )}
                    {!(
                      composerSlash.active &&
                      !composerSlashDismissed &&
                      composerSlash.items.length > 0
                    ) &&
                      composerAtMention.active &&
                      !atMenuDismissed && (
                        <FileMentionMenu
                          items={composerAtMention.items}
                          activeIndex={atMenuIdx}
                          loading={workspaceFilesLoading}
                          sandboxPaused={Boolean(
                            selectedId &&
                              workspaceFileIndex?.sessionId === selectedId &&
                              workspaceFileIndex.sandboxPaused,
                          )}
                          query={composerAtMention.query}
                          onHoverIndex={setAtMenuIdx}
                          onSelect={(entry) => {
                            const { nextText, nextCursor } = applyAtFileMention(
                              composerText,
                              composerAtMention,
                              entry.path,
                            );
                            setComposerText(nextText);
                            setComposerCursorPos(nextCursor);
                            setAtMenuDismissed(true);
                            window.setTimeout(() => {
                              const el = composerTextareaRef.current;
                              if (el) {
                                el.focus();
                                el.setSelectionRange(nextCursor, nextCursor);
                              }
                            }, 0);
                          }}
                        />
                      )}
                    <textarea
                      ref={composerTextareaRef}
                      rows={2}
                      value={composerText}
                      onChange={(e) => {
                        setComposerText(e.target.value);
                        setComposerCursorPos(e.target.selectionStart ?? e.target.value.length);
                      }}
                      onClick={(e) => {
                        setComposerCursorPos(e.currentTarget.selectionStart ?? composerText.length);
                      }}
                      onKeyUp={(e) => {
                        setComposerCursorPos(e.currentTarget.selectionStart ?? composerText.length);
                      }}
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
                        const slashMenuVisible =
                          composerSlash.active &&
                          !composerSlashDismissed &&
                          composerSlash.items.length > 0;
                        if (slashMenuVisible) {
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
                              const next = `/${chosen.slug} `;
                              setComposerText(next);
                              setComposerCursorPos(next.length);
                              setComposerSlashDismissed(true);
                            }
                            return;
                          }
                        }

                        const atMenuVisible =
                          !slashMenuVisible && composerAtMention.active && !atMenuDismissed;
                        if (atMenuVisible) {
                          if (e.key === "Escape") {
                            e.preventDefault();
                            setAtMenuDismissed(true);
                            return;
                          }
                          if (composerAtMention.items.length > 0) {
                            if (e.key === "ArrowDown") {
                              e.preventDefault();
                              setAtMenuIdx(
                                (prev) => (prev + 1) % composerAtMention.items.length,
                              );
                              return;
                            }
                            if (e.key === "ArrowUp") {
                              e.preventDefault();
                              setAtMenuIdx(
                                (prev) =>
                                  (prev - 1 + composerAtMention.items.length) %
                                  composerAtMention.items.length,
                              );
                              return;
                            }
                            if (e.key === "Tab" || (e.key === "Enter" && !e.shiftKey)) {
                              e.preventDefault();
                              const chosen =
                                composerAtMention.items[atMenuIdx] ?? composerAtMention.items[0];
                              if (chosen) {
                                const { nextText, nextCursor } = applyAtFileMention(
                                  composerText,
                                  composerAtMention,
                                  chosen.path,
                                );
                                setComposerText(nextText);
                                setComposerCursorPos(nextCursor);
                                setAtMenuDismissed(true);
                                window.setTimeout(() => {
                                  const el = composerTextareaRef.current;
                                  if (el) {
                                    el.focus();
                                    el.setSelectionRange(nextCursor, nextCursor);
                                  }
                                }, 0);
                              }
                              return;
                            }
                          }
                        }

                        if (e.key === "Enter" && !e.shiftKey) {
                          e.preventDefault();
                          void handleSend();
                        }
                      }}
                      placeholder={
                        detail.session.status === "running"
                          ? "実行中に追加の指示や軌道修正を送れます..."
                          : detail.session.sessionMode === "optchat"
                            ? "メッセージを入力（/ でコマンド指定・ファイル添付も可）..."
                            : "メッセージを入力（/ でコマンド · @ でファイル指定）..."
                      }
                      className="w-full resize-none bg-transparent px-3.5 pt-2.5 pb-1.5 text-xs text-white placeholder:text-slate-500 focus:outline-none"
                    />
                    <div className="flex items-center justify-between gap-2 px-2.5 pb-2">
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => composerFileInputRef.current?.click()}
                          disabled={
                            composerImages.length >= MAX_USER_IMAGES &&
                            composerFiles.length >= MAX_USER_FILES
                          }
                          title={`画像・テキストファイルを添付（画像最大${MAX_USER_IMAGES}枚・テキスト最大${MAX_USER_FILES}件）`}
                          className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border px-2 py-1 text-[11px] transition disabled:opacity-40 ${
                            composerImages.length + composerFiles.length > 0
                              ? "border-indigo-500/50 bg-indigo-500/15 text-indigo-300"
                              : "border-slate-800 bg-slate-900 text-slate-400 hover:border-slate-700 hover:text-slate-200"
                          }`}
                        >
                          <Paperclip className="h-3.5 w-3.5" />
                          <span>
                            {composerImages.length + composerFiles.length > 0
                              ? `添付 (${composerImages.length + composerFiles.length})`
                              : "添付"}
                          </span>
                        </button>
                        {activeSessionThinkingLevels.length > 0 && (
                          <div
                            title="次のターンから適用される推論強度を切り替え"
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
                              className="bg-transparent text-[11px] text-slate-200 focus:outline-none disabled:opacity-50"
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
                        {detail.session.sessionMode !== "optchat" &&
                          (compactingSession ||
                            (detail.usage?.context?.percentUsed ?? 0) >= 60) && (
                            <ContextWindowRing
                              context={detail.usage?.context}
                              compacting={compactingSession}
                              disabled={detail.session.status === "closed"}
                              onCompact={(instructions) => handleCompactSession(instructions)}
                            />
                          )}
                        <button
                          type="submit"
                          disabled={
                            sending ||
                            (!composerText.trim() &&
                              composerImages.length === 0 &&
                              composerFiles.length === 0)
                          }
                          title={
                            detail.session.status === "running"
                              ? "実行中の処理が区切れたタイミングで割り込んで反映します"
                              : "メッセージを送信"
                          }
                          className={`flex h-8 shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-xl text-white transition disabled:opacity-40 ${
                            detail.session.status === "running"
                              ? "bg-sky-600 px-3 hover:bg-sky-500"
                              : "w-8 bg-indigo-600 hover:bg-indigo-500"
                          }`}
                        >
                          {detail.session.status === "running" ? (
                            <>
                              <Zap className="h-3.5 w-3.5" />
                              <span className="hidden text-[11px] font-medium sm:inline">
                                割り込み送信
                              </span>
                            </>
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

        {/* RIGHT SIDEBAR: Responsive 3-Tab Inspector (詳細 / 変更 / サイドチャット) */}
        {!showRoutines && (
          <>
            {showMobileInspector && (
              <div
                className="fixed inset-0 z-30 bg-black/60 backdrop-blur-xs lg:hidden"
                onClick={() => setShowMobileInspector(false)}
              />
            )}
            <aside
              className={`${
                showMobileInspector
                  ? "fixed inset-y-0 right-0 z-40 flex w-80 max-w-[90vw] bg-slate-900 shadow-2xl"
                  : "hidden"
              } shrink-0 flex-col border-l border-slate-800/90 lg:static lg:z-auto lg:flex lg:w-80 lg:bg-slate-900/40 lg:shadow-none xl:w-96`}
            >
              <div className="flex items-center border-b border-slate-800/90 text-xs">
                <div
                  className={`grid flex-1 ${
                    detail?.session.sessionMode === "optchat" ? "grid-cols-5" : "grid-cols-3"
                  }`}
                >
                  {(
                    detail?.session.sessionMode === "optchat"
                      ? ([
                          ["tasks", "タスク", "AI が重要・推奨・後回し可・完了に自動仕分けしたタスク"],
                          ["memory", "記憶", "過去のやり取りのまとめ・検索"],
                          ["routines", "定期", "マイセッション向けの定期チェック・リマインダー"],
                          ["changes", "変更", "変更ファイル・成果物"],
                          ["overview", "詳細", "モデル・利用状況"],
                        ] as const)
                      : ([
                          ["overview", "詳細", "セッション情報・分岐・利用状況"],
                          ["changes", "変更", "変更ファイル・成果物"],
                          ["sidechat", "サブ質問", "メイン会話を邪魔せず別枠で質問"],
                        ] as const)
                  ).map(([id, label, tip]) => {
                    const sideCount =
                      detail?.sideChat?.messages.filter((m) => m.role === "user").length ?? 0;
                    const sideRunning = Boolean(detail?.sideChat?.running);
                    const memoryCount = detail?.optChatMemory?.totalEntries ?? 0;
                    const openTasks = (detail?.personalTasks ?? []).filter(
                      (t) => t.bucket !== "done",
                    );
                    const openTaskCount = openTasks.length;
                    const hasImportantTask = openTasks.some((t) => t.bucket === "important");
                    return (
                      <button
                        key={id}
                        type="button"
                        title={tip}
                        onClick={() => setRightTab(id)}
                        className={`flex items-center justify-center gap-1 border-b-2 px-1 py-2.5 text-[11px] font-medium whitespace-nowrap transition ${
                          rightTab === id
                            ? id === "sidechat"
                              ? "border-sky-500 text-sky-200"
                              : id === "tasks" || id === "memory" || id === "routines"
                                ? "border-violet-500 text-violet-200"
                                : "border-indigo-500 text-white"
                            : "border-transparent text-slate-400 hover:text-slate-200"
                        }`}
                      >
                        <span className="shrink-0 whitespace-nowrap">{label}</span>
                        {id === "tasks" && openTaskCount > 0 ? (
                          <span
                            className={`shrink-0 rounded-full px-1 font-mono text-[9px] ${
                              hasImportantTask
                                ? "bg-rose-500/25 text-rose-200"
                                : "bg-violet-500/20 text-violet-300"
                            }`}
                          >
                            {openTaskCount}
                          </span>
                        ) : id === "memory" && memoryCount > 0 ? (
                          <span className="shrink-0 rounded-full bg-violet-500/20 px-1 font-mono text-[9px] text-violet-300">
                            {memoryCount}
                          </span>
                        ) : id === "routines" && enabledMySessionRoutinesCount > 0 ? (
                          <span className="shrink-0 rounded-full bg-violet-500/20 px-1 font-mono text-[9px] text-violet-300">
                            {enabledMySessionRoutinesCount}
                          </span>
                        ) : id === "sidechat" && sideRunning ? (
                          <span className="inline-block h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-sky-400" />
                        ) : id === "sidechat" && sideCount > 0 ? (
                          <span className="shrink-0 rounded-full bg-sky-500/20 px-1 font-mono text-[9px] text-sky-300">
                            {sideCount}
                          </span>
                        ) : id === "changes" && outputsCount > 0 ? (
                          <span className="shrink-0 rounded-full bg-indigo-500/20 px-1 font-mono text-[9px] text-indigo-300">
                            {outputsCount}
                          </span>
                        ) : null}
                      </button>
                    );
                  })}
                </div>
                {showMobileInspector && (
                  <button
                    type="button"
                    aria-label="パネルを閉じる"
                    onClick={() => setShowMobileInspector(false)}
                    className="mr-2 rounded-md p-1 text-slate-400 hover:bg-slate-800 hover:text-white lg:hidden"
                  >
                    <X className="h-4 w-4" />
                  </button>
                )}
              </div>

              <div
                className={`min-h-0 flex-1 p-3.5 text-xs ${
                  rightTab === "sidechat" ? "flex flex-col overflow-hidden" : "overflow-y-auto"
                }`}
              >
                {!detail ? (
                  <div className="py-10 text-center text-slate-500">
                    セッションを選択すると詳細が表示されます
                  </div>
                ) : rightTab === "tasks" && detail.session.sessionMode === "optchat" ? (
                  <MySessionTasksPanel
                    actorId={effectiveActor}
                    sessionId={detail.session.id}
                    tasks={detail.personalTasks ?? []}
                    delegatedChildren={detail.delegatedChildren}
                    onTasksChange={(nextTasks: PersonalTaskRecord[]) =>
                      setDetail((prev) =>
                        prev && prev.session.id === detail.session.id
                          ? { ...prev, personalTasks: nextTasks }
                          : prev,
                      )
                    }
                    onOpenSession={(sid) => openSession(sid)}
                    onDelegated={() => {
                      void loadDetail(detail.session.id);
                      void fetchSessions(effectiveActor)
                        .then((r) => {
                          setSessions(r.sessions);
                          if (r.usageBySession) setUsageBySession(r.usageBySession);
                          if (r.optChatInbox) setOptChatInbox(r.optChatInbox);
                        })
                        .catch(() => {});
                    }}
                    onError={(msg) => setGlobalError(msg)}
                  />
                ) : rightTab === "memory" && detail.session.sessionMode === "optchat" ? (
                  <OptChatMemoryPanel
                    actorId={effectiveActor}
                    sessionId={detail.session.id}
                    memory={detail.optChatMemory}
                    slackDmEnabled={Boolean(meta?.slackDmSingleSession)}
                    onMemoryChange={(nextMemory: OptChatMemorySnapshot) =>
                      setDetail((prev) =>
                        prev && prev.session.id === detail.session.id
                          ? { ...prev, optChatMemory: nextMemory }
                          : prev,
                      )
                    }
                    onError={(msg) => setGlobalError(msg)}
                  />
                ) : rightTab === "routines" && detail.session.sessionMode === "optchat" && meta ? (
                  <MySessionRoutinesPanel
                    actorId={effectiveActor}
                    meta={meta}
                    jobs={mySessionScheduledJobs}
                    onJobsChanged={handleMySessionJobsChanged}
                    onRunTriggered={() => {
                      void loadDetail(detail.session.id);
                    }}
                  />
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
                  <div className="space-y-4">
                    {outputsCount > 0 && (
                      <div className="space-y-3 rounded-xl border border-slate-800 bg-slate-950/60 p-3">
                        {detail.previews.length > 0 && (
                          <div>
                            <div className="mb-1.5 flex items-center gap-1.5 text-[11px] font-semibold text-slate-300">
                              <Globe className="h-3.5 w-3.5 text-sky-400" /> プレビュー
                            </div>
                            <div className="space-y-1.5">
                              {detail.previews.map((prv) => (
                                <a
                                  key={prv.id}
                                  href={`/auth/preview-launch/${encodeURIComponent(detail.session.id)}/${prv.port}${
                                    effectiveActor ? `?actor=${encodeURIComponent(effectiveActor)}` : ""
                                  }`}
                                  target="_blank"
                                  rel="noreferrer"
                                  className="flex items-center justify-between gap-2 rounded-lg border border-slate-800 bg-slate-900 px-2.5 py-1.5 hover:border-sky-500/40"
                                >
                                  <div className="min-w-0">
                                    <div className="truncate font-medium text-sky-300">
                                      {prv.label}
                                    </div>
                                    <div className="truncate text-[10px] text-slate-500">
                                      Port {prv.port}
                                    </div>
                                  </div>
                                  <ExternalLink className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                                </a>
                              ))}
                            </div>
                          </div>
                        )}

                        {detail.pullRequests.length > 0 && (
                          <div>
                            <div className="mb-1.5 flex items-center gap-1.5 text-[11px] font-semibold text-slate-300">
                              <GitPullRequest className="h-3.5 w-3.5 text-emerald-400" /> プルリクエスト
                            </div>
                            <div className="space-y-1.5">
                              {detail.pullRequests.map((pr) => (
                                <a
                                  key={pr.id}
                                  href={pr.url}
                                  target="_blank"
                                  rel="noreferrer"
                                  className="flex items-start justify-between gap-2 rounded-lg border border-slate-800 bg-slate-900 px-2.5 py-1.5 hover:border-emerald-500/40"
                                >
                                  <div className="min-w-0">
                                    <div className="truncate font-medium text-emerald-300">
                                      #{pr.prNumber} {pr.title}
                                    </div>
                                    <div className="truncate text-[10px] text-slate-500">
                                      {pr.headBranch} → {pr.baseBranch}
                                    </div>
                                  </div>
                                  <ExternalLink className="mt-0.5 h-3 w-3 shrink-0 text-slate-500" />
                                </a>
                              ))}
                            </div>
                          </div>
                        )}

                        {detail.artifacts.length > 0 && (
                          <div>
                            <div className="mb-1.5 flex items-center gap-1.5 text-[11px] font-semibold text-slate-300">
                              <FileText className="h-3.5 w-3.5 text-indigo-400" /> 成果物
                            </div>
                            <div className="space-y-1.5">
                              {detail.artifacts.map((art) => {
                                const isImg = isImageArtifact(art.path, art.mimeType);
                                return (
                                  <button
                                    key={art.id}
                                    type="button"
                                    onClick={() => void handleOpenArtifact(art)}
                                    className="w-full overflow-hidden rounded-lg border border-slate-800 bg-slate-900 px-2.5 py-1.5 text-left hover:border-indigo-500/40"
                                  >
                                    <div className="flex items-center gap-1.5 font-medium text-slate-100">
                                      {isImg ? (
                                        <ImageIcon className="h-3.5 w-3.5 shrink-0 text-sky-400" />
                                      ) : (
                                        <FileText className="h-3.5 w-3.5 shrink-0 text-indigo-400" />
                                      )}
                                      <span className="truncate">{art.title}</span>
                                    </div>
                                    <div className="truncate text-[10px] text-slate-500">
                                      {art.path}
                                    </div>
                                    {isImg && (
                                      <img
                                        src={buildRawArtifactUrl(detail.session.id, art.path)}
                                        alt={art.title}
                                        loading="lazy"
                                        className="mt-1.5 max-h-28 w-full rounded border border-slate-800 object-cover"
                                      />
                                    )}
                                  </button>
                                );
                              })}
                            </div>
                          </div>
                        )}
                      </div>
                    )}

                    <WorkspaceChangesPanel
                      actorId={effectiveActor}
                      sessionId={detail.session.id}
                      sandboxStatus={detail.session.sandboxStatus}
                      refreshNonce={changesRefreshNonce}
                      onOpenDiff={(data) => setWorkspaceModal({ kind: "diff", data })}
                      onOpenFile={(data) => setWorkspaceModal({ kind: "file", data })}
                      onMentionFile={handleMentionFileInComposer}
                      onQuickPrompt={handleQuickPromptInComposer}
                      onError={(msg) => setGlobalError(msg)}
                    />
                  </div>
                ) : (
                  <div className="space-y-3.5">
                    <dl className="space-y-2.5 rounded-xl border border-slate-800 bg-slate-950/60 p-3">
                      <div className="flex justify-between gap-2">
                        <dt className="text-slate-400">モデル</dt>
                        <dd className="truncate text-[11px] text-slate-200">
                          {formatModelDisplayName(
                            meta?.providers,
                            detail.session.provider,
                            detail.session.modelId,
                          )}
                          {detail.session.thinkingLevel
                            ? ` · ${EFFORT_LABELS[detail.session.thinkingLevel] ?? detail.session.thinkingLevel}`
                            : ""}
                        </dd>
                      </div>
                      {detail.session.sessionMode !== "optchat" && (
                        <>
                          <div className="flex justify-between gap-2">
                            <dt className="text-slate-400">公開範囲</dt>
                            <dd className="inline-flex items-center gap-1 font-medium text-slate-100">
                              {detail.session.visibility === "personal" ? (
                                <>
                                  <Lock className="h-3 w-3" /> 個人
                                </>
                              ) : (
                                <>
                                  <Users className="h-3 w-3 text-indigo-400" /> チーム
                                </>
                              )}
                            </dd>
                          </div>
                          <div className="flex justify-between gap-2">
                            <dt className="text-slate-400">作成者</dt>
                            <dd className="text-slate-200">{detail.session.ownerName}</dd>
                          </div>
                          <div className="flex justify-between gap-2">
                            <dt className="text-slate-400">開始日時</dt>
                            <dd className="text-slate-300">{formatTime(detail.session.createdAt)}</dd>
                          </div>
                        </>
                      )}
                      {detail.session.delegatedFromSessionId && (
                        <div className="flex items-start justify-between gap-2 border-t border-slate-800/80 pt-2">
                          <dt className="shrink-0 text-slate-400">委譲元</dt>
                          <dd className="min-w-0 text-right">
                            <button
                              type="button"
                              onClick={() => openSession(detail.session.delegatedFromSessionId!)}
                              className="inline-flex max-w-full items-center gap-1 text-violet-300 underline decoration-violet-500/40 underline-offset-2 hover:text-violet-200"
                            >
                              <InfinityIcon className="h-3 w-3 shrink-0" />
                              <span className="truncate">
                                {detail.delegatedParent?.title ?? "マイセッション"}
                              </span>
                            </button>
                          </dd>
                        </div>
                      )}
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
                                  "元のセッション"}
                              </span>
                            </button>
                          </dd>
                        </div>
                      )}
                    </dl>

                    {sessionUsedSkills.length > 0 && (
                      <div className="rounded-xl border border-slate-800 bg-slate-950/50 p-3">
                        <div className="mb-2 flex items-center justify-between gap-2 text-[11px] font-semibold text-slate-300">
                          <span className="inline-flex items-center gap-1.5">
                            <BookOpen className="h-3.5 w-3.5 text-indigo-400" />
                            <span>使用したスキル ({sessionUsedSkills.length})</span>
                          </span>
                          <button
                            type="button"
                            onClick={() => openSkillsModal()}
                            className="text-[10px] font-normal text-slate-400 hover:text-indigo-300"
                          >
                            一覧
                          </button>
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                          {sessionUsedSkills.map((sk) => (
                            <button
                              key={sk.key}
                              type="button"
                              title={sk.summaryJa || sk.name}
                              onClick={() => openSkillsModal(sk.name)}
                              className={`inline-flex max-w-full items-center gap-1.5 rounded-lg border px-2 py-1 text-[11px] transition ${
                                sk.kind === "playbook"
                                  ? "border-indigo-500/35 bg-indigo-500/10 text-indigo-200 hover:border-indigo-400/60"
                                  : "border-sky-500/35 bg-sky-500/10 text-sky-200 hover:border-sky-400/60"
                              }`}
                            >
                              <span className="truncate font-mono font-medium">/{sk.slug}</span>
                            </button>
                          ))}
                        </div>
                      </div>
                    )}

                    {(detail.delegatedChildren?.length ?? 0) > 0 && (
                      <div>
                        <div className="mb-2 flex items-center gap-1.5 text-[11px] font-semibold text-slate-400">
                          <Sparkles className="h-3 w-3 text-violet-400" />
                          <span>裏で委譲した作業 ({detail.delegatedChildren!.length})</span>
                        </div>
                        <div className="space-y-1.5">
                          {detail.delegatedChildren!.map((child) => (
                            <button
                              key={child.id}
                              type="button"
                              onClick={() => openSession(child.id)}
                              className="flex w-full items-start justify-between gap-2 rounded-xl border border-slate-800 bg-slate-950/70 p-2.5 text-left transition hover:border-violet-500/45 hover:bg-violet-950/20"
                            >
                              <div className="min-w-0 flex-1">
                                <div className="truncate font-medium text-slate-100">
                                  {child.title}
                                </div>
                                <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[10px] text-slate-400">
                                  <span>
                                    {child.status === "running"
                                      ? "実行中"
                                      : child.status === "failed"
                                        ? "エラー"
                                        : "完了"}
                                  </span>
                                  {child.repo && (
                                    <>
                                      <span>·</span>
                                      <span className="truncate font-mono">{child.repo}</span>
                                    </>
                                  )}
                                  {child.prCount > 0 && (
                                    <>
                                      <span>·</span>
                                      <span className="text-emerald-300">PR {child.prCount}件</span>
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

                    {(detail.forkChildren?.length ?? 0) > 0 && (
                      <div>
                        <div className="mb-2 flex items-center gap-1.5 text-[11px] font-semibold text-slate-400">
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
                                  <span className="truncate">
                                    {formatModelDisplayName(
                                      meta?.providers,
                                      undefined,
                                      child.modelId,
                                    )}
                                  </span>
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

                    {/* Collapsible Cost / Token Usage */}
                    {detail.usage && detail.usage.turns > 0 && (
                      <details className="group rounded-xl border border-slate-800 bg-slate-950/50">
                        <summary className="flex cursor-pointer list-none items-center justify-between gap-2 px-3 py-2.5 text-[11px] font-medium text-slate-300 select-none hover:text-white">
                          <span className="inline-flex items-center gap-1.5">
                            <Coins className="h-3.5 w-3.5 text-amber-400" />
                            <span>コスト・トークン</span>
                          </span>
                          <span className="inline-flex items-center gap-1.5 font-mono text-[11px] text-slate-400">
                            <span className="text-amber-300">
                              {formatUsd(detail.usage.costTotal)}
                            </span>
                            <span>·</span>
                            <span>{formatTokens(detail.usage.totalTokens)}</span>
                            <ChevronDown className="h-3 w-3 transition group-open:rotate-180" />
                          </span>
                        </summary>
                        <div className="border-t border-slate-800/80 p-2.5">
                          <SessionUsageCard usage={detail.usage} />
                        </div>
                      </details>
                    )}

                    {/* Collapsible Subagents (only shown when non-empty) */}
                    {detail.subagents.length > 0 && (
                      <details className="group rounded-xl border border-slate-800 bg-slate-950/50">
                        <summary className="flex cursor-pointer list-none items-center justify-between gap-2 px-3 py-2.5 text-[11px] font-medium text-slate-300 select-none hover:text-white">
                          <span>分担した調査 ({detail.subagents.length})</span>
                          <ChevronDown className="h-3 w-3 text-slate-400 transition group-open:rotate-180" />
                        </summary>
                        <div className="space-y-2 border-t border-slate-800/80 p-2.5">
                          {detail.subagents.map((sub) => (
                            <div
                              key={sub.id}
                              className="rounded-lg border border-slate-800 bg-slate-900/70 p-2.5"
                            >
                              <div className="flex items-center justify-between gap-2">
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
                                  {sub.status === "completed"
                                    ? "完了"
                                    : sub.status === "failed"
                                      ? "失敗"
                                      : "実行中"}
                                </span>
                              </div>
                              <div className="mt-1 text-[11px] text-slate-400">{sub.prompt}</div>
                              {sub.summary && (
                                <div className="mt-1.5 rounded bg-slate-950 p-2 text-[11px] whitespace-pre-wrap text-slate-200">
                                  {sub.summary}
                                </div>
                              )}
                            </div>
                          ))}
                        </div>
                      </details>
                    )}

                    {/* Collapsible Security/Audit Logs (shown only for admins or when an operation was blocked) */}
                    {detail.auditLogs.length > 0 &&
                      (meta?.actor.role === "admin" ||
                        detail.auditLogs.some((l) => !l.allowed)) && (
                      <details className="group rounded-xl border border-slate-800 bg-slate-950/50">
                        <summary className="flex cursor-pointer list-none items-center justify-between gap-2 px-3 py-2.5 text-[11px] font-medium text-slate-300 select-none hover:text-white">
                          <span className="inline-flex items-center gap-1.5">
                            <span>
                              {meta?.actor.role === "admin"
                                ? `セキュリティ記録 (${detail.auditLogs.length})`
                                : "制限された操作"}
                            </span>
                            {detail.auditLogs.some((l) => !l.allowed) && (
                              <span className="rounded-full bg-rose-500/20 px-1.5 py-0.5 text-[10px] text-rose-300">
                                制限あり
                              </span>
                            )}
                          </span>
                          <ChevronDown className="h-3 w-3 text-slate-400 transition group-open:rotate-180" />
                        </summary>
                        <div className="space-y-1.5 border-t border-slate-800/80 p-2.5">
                          {(meta?.actor.role === "admin"
                            ? detail.auditLogs
                            : detail.auditLogs.filter((l) => !l.allowed)
                          ).map((log) => (
                            <div
                              key={log.id}
                              className={`rounded-lg border p-2 text-[11px] ${
                                log.allowed
                                  ? "border-slate-800 bg-slate-900/60 text-slate-300"
                                  : "border-rose-500/40 bg-rose-950/30 text-rose-200"
                              }`}
                            >
                              <div className="flex items-center justify-between font-medium">
                                <span>{formatAuditActionJa(log.action)}</span>
                                <span
                                  className={log.allowed ? "text-emerald-400" : "text-rose-400"}
                                >
                                  {log.allowed ? "許可" : "制限"}
                                </span>
                              </div>
                              <div className="mt-0.5 break-all text-[10px] text-slate-400">
                                {log.target}
                              </div>
                              {log.reason && (
                                <div className="mt-1 text-[10px] text-rose-300">{log.reason}</div>
                              )}
                            </div>
                          ))}
                        </div>
                      </details>
                    )}
                  </div>
                )}
              </div>
            </aside>
          </>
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

      {/* External Tools (MCP) Modal */}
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
                外部連携ツール ({mcpServers.filter((s) => s.status === "connected").length}/{mcpServers.length} 接続中)
              </div>
              <div className="flex items-center gap-2">
                {meta?.actor.role === "admin" && (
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
                )}
                <button type="button" onClick={() => setShowMcp(false)} className="text-slate-400 hover:text-white">
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>

            <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-5 text-xs">
              <div className="rounded-xl border border-slate-800 bg-slate-950/70 px-3.5 py-2.5 text-[11px] leading-relaxed text-slate-400">
                認証情報は安全に管理され、権限に一致するセッションでのみ外部ツールを利用できます。
              </div>

              {mcpServers.length === 0 ? (
                <div className="rounded-xl border border-dashed border-slate-800 bg-slate-950/50 p-6 text-center">
                  <Plug className="mx-auto h-7 w-7 text-slate-600" />
                  <p className="mt-2 font-medium text-slate-300">
                    現在利用できる外部連携ツールはありません
                  </p>
                  <p className="mt-1 text-[11px] text-slate-500">
                    {meta?.actor.role === "admin"
                      ? "設定ファイルの外部連携ツール設定を追加して再起動すると利用できます（例: Context7, Notion, Linear, Sentry）。"
                      : "外部ツールの追加が必要な場合は管理者にお問い合わせください。"}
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
                          <span className="text-sm font-semibold text-white">{srv.name}</span>
                          <span className={`rounded-full border px-2 py-0.5 text-[10px] font-medium ${statusBadge.cls}`}>
                            {statusBadge.label}
                          </span>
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
                      {meta?.actor.role === "admin" && (
                        <div className="mt-1 font-mono text-[10px] break-all text-slate-500">
                          {srv.transport.toUpperCase()} · {srv.target}
                        </div>
                      )}

                      {srv.error && meta?.actor.role === "admin" && (
                        <div className="mt-2.5 rounded-lg border border-rose-500/30 bg-rose-950/40 px-3 py-2 font-mono text-[11px] text-rose-200">
                          {srv.error}
                        </div>
                      )}

                      {srv.tools.length > 0 && (
                        <div className="mt-3 border-t border-slate-800/80 pt-2.5">
                          <div className="mb-1.5 text-[10px] font-medium text-slate-500">
                            利用できる機能 ({srv.tools.length})
                          </div>
                          <div className="grid gap-1.5 sm:grid-cols-2">
                            {srv.tools.map((t) => (
                              <div
                                key={t.qualifiedName}
                                className="rounded-lg border border-slate-800/80 bg-slate-900/70 px-2.5 py-1.5"
                              >
                                <div className="truncate font-mono text-[11px] font-medium text-indigo-300" title={t.name}>
                                  {t.name}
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
        initialSkillQuery={initialSkillFocus}
        onClose={() => {
          setShowSkills(false);
          setInitialSkillFocus(null);
        }}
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
                {confirmDeleteSession.sessionMode === "optchat"
                  ? "マイセッションの記憶を初期化しますか？"
                  : "セッションを完全に削除しますか？"}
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
                {confirmDeleteSession.sessionMode === "optchat"
                  ? "マイセッション"
                  : confirmDeleteSession.title}
              </div>
              {confirmDeleteSession.sessionMode === "optchat" ? (
                <p>
                  この操作は取り消せません。これまでの会話履歴と記憶がすべてリセットされます（登録済みの定期チェック・リマインダーは残ります）。
                </p>
              ) : (
                <>
                  <p>この操作は取り消せません。以下のデータが完全に削除されます：</p>
                  <ul className="list-disc space-y-1 pl-5 text-slate-400">
                    <li>これまでの会話履歴</li>
                    <li>作業ファイルおよび作成した成果物・プレビュー</li>
                    <li>Slack スレッドとの連携</li>
                  </ul>
                </>
              )}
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
                  {managingSession
                    ? "削除中..."
                    : confirmDeleteSession.sessionMode === "optchat"
                      ? "記憶を初期化する"
                      : "完全に削除する"}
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
                    <span className="shrink-0 rounded border border-slate-700 bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-300">
                      比較元: {workspaceModal.data.baseRef}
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
                  selectedLine={diffModalLine?.line ?? null}
                  onSelectLine={(line) => {
                    setDiffModalLine(line);
                    window.setTimeout(() => diffModalInputRef.current?.focus(), 0);
                  }}
                />
              ) : (
                <CodeView
                  content={workspaceModal.data.content}
                  isBinary={workspaceModal.data.isBinary}
                  truncated={workspaceModal.data.truncated}
                  selectedLine={diffModalLine?.line ?? null}
                  onSelectLine={(line) => {
                    setDiffModalLine(line);
                    window.setTimeout(() => diffModalInputRef.current?.focus(), 0);
                  }}
                />
              )}
            </div>

            {/* Inline instruction bar: click any line to pin it, then send directly (or steer while running) */}
            {detail && (
              <form
                onSubmit={handleSendDiffModalInstruction}
                className="flex shrink-0 flex-wrap items-center gap-2 border-t border-slate-800 bg-slate-900/95 px-4 py-2.5"
              >
                <span className="inline-flex max-w-[260px] shrink-0 items-center gap-1 rounded-md border border-indigo-500/40 bg-indigo-500/15 px-2 py-1 font-mono text-[11px] text-indigo-200">
                  <span className="truncate">
                    {workspaceModal.kind === "diff"
                      ? workspaceModal.data.workspacePath
                      : workspaceModal.data.path}
                    {diffModalLine ? ` (${diffModalLine.line}行目)` : ""}
                  </span>
                  {diffModalLine && (
                    <button
                      type="button"
                      onClick={() => setDiffModalLine(null)}
                      aria-label="行指定を解除"
                      className="shrink-0 rounded text-indigo-300 hover:text-white"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  )}
                </span>
                <input
                  ref={diffModalInputRef}
                  type="text"
                  value={diffModalInstruction}
                  onChange={(e) => setDiffModalInstruction(e.target.value)}
                  placeholder={
                    diffModalLine
                      ? `${diffModalLine.line}行目への修正指示を入力して Enter で送信...`
                      : "行をクリックしてピン留め、またはこのファイルへの修正指示を入力..."
                  }
                  className="min-w-[180px] flex-1 rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs text-white placeholder:text-slate-500 focus:border-indigo-500 focus:outline-none"
                />
                <button
                  type="submit"
                  disabled={diffModalSending || !diffModalInstruction.trim()}
                  className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-3 py-1.5 text-xs font-medium text-white transition disabled:opacity-40 ${
                    detail.session.status === "running"
                      ? "bg-sky-600 hover:bg-sky-500"
                      : "bg-indigo-600 hover:bg-indigo-500"
                  }`}
                >
                  {detail.session.status === "running" ? (
                    <>
                      <Zap className="h-3.5 w-3.5" />
                      <span>{diffModalSending ? "送信中..." : "割り込み送信"}</span>
                    </>
                  ) : (
                    <>
                      <Send className="h-3.5 w-3.5" />
                      <span>{diffModalSending ? "送信中..." : "修正を指示"}</span>
                    </>
                  )}
                </button>
              </form>
            )}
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
                <h3 className="text-sm font-semibold text-white">セッションを分岐</h3>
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
                <div className="font-medium">
                  {forkModal.atEntryId !== undefined
                    ? "選択したメッセージ時点から分岐します"
                    : "現在の最新地点から分岐します"}
                </div>
                <p className="mt-1 text-[11px] text-emerald-200/75">
                  元のセッションはそのまま残ります。ここまでの会話履歴を引き継いで別の方針を試せます。
                </p>
                {forkModal.previewText && (
                  <div className="mt-2 truncate rounded-lg border border-emerald-500/20 bg-slate-950/70 px-2.5 py-1.5 text-[11px] text-slate-300">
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
                  placeholder="新しいセッション名を入力"
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white placeholder:text-slate-500 focus:border-emerald-500 focus:outline-none"
                />
              </div>

              <details className="group rounded-xl border border-slate-800 bg-slate-950/50">
                <summary className="flex cursor-pointer list-none items-center justify-between gap-2 px-3 py-2.5 text-[11px] font-medium text-slate-300 select-none hover:text-white">
                  <span>詳細オプション（公開範囲・モデル・推論強度）</span>
                  <ChevronDown className="h-3.5 w-3.5 text-slate-400 transition group-open:rotate-180" />
                </summary>
                <div className="space-y-3 border-t border-slate-800/80 p-3">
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

                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    {usableProviders.length > 0 && (
                      <div>
                        <label className="mb-1 block text-[11px] font-medium text-slate-300">
                          モデル
                        </label>
                        <select
                          aria-label="分岐先モデル"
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
                          className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-2 text-[11px] text-slate-100 focus:border-emerald-500 focus:outline-none"
                        >
                          {!forkSelectedProviderMeta?.models.some((m) => m.id === forkModelId) &&
                            forkProvider &&
                            forkModelId && (
                              <option value={`${forkProvider}::${forkModelId}`}>
                                {formatModelDisplayName(usableProviders, forkProvider, forkModelId)} (現在)
                              </option>
                            )}
                          {usableProviders.map((p) => (
                            <optgroup key={p.id} label={p.name}>
                              {p.models.map((m) => (
                                <option key={`${p.id}::${m.id}`} value={`${p.id}::${m.id}`}>
                                  {m.name || m.id}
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
                          推論強度
                        </label>
                        <select
                          aria-label="分岐先の推論強度"
                          value={
                            forkModelThinkingLevels.includes(forkThinkingLevel)
                              ? forkThinkingLevel
                              : forkModelThinkingLevels.includes("medium")
                                ? "medium"
                                : forkModelThinkingLevels[0]
                          }
                          onChange={(e) => setForkThinkingLevel(e.target.value as ThinkingLevel)}
                          className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-2 text-[11px] text-slate-100 focus:border-emerald-500 focus:outline-none"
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
                </div>
              </details>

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
                {forking ? "分岐を作成中..." : "分岐を作成"}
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
