export type ActorRole = "admin" | "employee" | "partner";

export type ClassificationId = "public" | "partner" | "employee" | (string & {});

export type SessionVisibility = "personal" | "team";

export type SessionMode = "standard" | "optchat";

export type SessionStatus = "idle" | "running" | "paused" | "failed" | "closed";

export type SandboxStatus = "creating" | "running" | "paused" | "stopped" | "error";

export const THINKING_LEVELS = [
  "off",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
] as const;

export type ThinkingLevel = (typeof THINKING_LEVELS)[number];

export interface Actor {
  id: string;
  name: string;
  role: ActorRole;
  classifications: ClassificationId[];
}

export interface ClassificationPolicy {
  label: string;
  level: number;
}

export interface SessionRecord {
  id: string;
  title: string;
  /** Optional pre-cloned "owner/repo". When omitted, sandbox starts empty and may clone any permitted Org repo via proxy. */
  repo?: string;
  baseBranch: string;
  workingBranch?: string;
  visibility: SessionVisibility;
  /** "standard" (default task session) or "optchat" (endless personal single session with O(log N) binary summary tree). */
  sessionMode?: SessionMode;
  classification: ClassificationId;
  ownerId: string;
  ownerName: string;
  agentName: string;
  provider: string;
  modelId: string;
  thinkingLevel?: ThinkingLevel;
  /** Durable pi-durable conversation ID inside `<dataDir>/durable/<id>.sqlite` (set for forked sessions; root when omitted). */
  durableConversationId?: string;
  /** Parent kovin session ID when this session was created via Fork. */
  forkedFromSessionId?: string;
  /** Durable entry ID in the parent session from which this session branched. */
  forkedAtEntryId?: number;
  /** Parent My Session ID when this session was spawned as an async background delegated task. */
  delegatedFromSessionId?: string;
  /** ISO timestamp when this delegated task's completion report was delivered back to the parent My Session. */
  delegatedReportedAt?: string;
  /** Durable pi-durable conversation ID for this session's parallel Side Chat (inside the same SQLite Harness). */
  sideChatConversationId?: string;
  /** Main conversation entry ID from which the current Side Chat forked. */
  sideChatForkedAtEntryId?: number;
  sandboxId?: string;
  sandboxStatus: SandboxStatus;
  sandboxImage: "base" | "browser";
  status: SessionStatus;
  /** Number of unread proactive briefings/proposals delivered into this session (used by OptChat Duet mode). */
  unreadCount?: number;
  createdAt: string;
  updatedAt: string;
}

export type SessionEventKind =
  | "user"
  | "assistant"
  | "assistant_delta"
  | "thinking"
  | "thinking_delta"
  | "fork"
  | "side_chat"
  | "tool_start"
  | "tool_end"
  | "subagent_start"
  | "subagent_end"
  | "artifact"
  | "ui"
  | "ui_action"
  | "pr"
  | "preview"
  | "status"
  | "usage"
  | "queue"
  | "compaction"
  | "compaction_status"
  | "optchat_memory"
  | "schedules_updated"
  | "tasks_updated"
  | "policy_audit"
  | "error";

export interface QueuedMessageRecord {
  id: string;
  sessionId: string;
  content: string;
  images: UserImageRef[];
  files?: UserFileRef[];
  createdAt: string;
}

export type MessageDispatchMode = "queue" | "steer";

export interface ForkChildSummary {
  id: string;
  title: string;
  status: SessionStatus;
  visibility: SessionVisibility;
  classification: ClassificationId;
  ownerId: string;
  ownerName: string;
  provider: string;
  modelId: string;
  thinkingLevel?: ThinkingLevel;
  forkedAtEntryId?: number;
  createdAt: string;
  updatedAt: string;
}

export interface DelegatedChildSummary {
  id: string;
  title: string;
  repo?: string;
  status: SessionStatus;
  visibility: SessionVisibility;
  classification: ClassificationId;
  ownerId: string;
  ownerName: string;
  prCount: number;
  delegatedReportedAt?: string;
  createdAt: string;
  updatedAt: string;
}

export type SideChatMessageRole =
  | "user"
  | "assistant"
  | "thinking"
  | "tool_end"
  | "system"
  | "error";

export interface SideChatMessageRecord {
  id: string;
  sessionId: string;
  seq: number;
  role: SideChatMessageRole;
  content: string;
  thinking?: string;
  toolName?: string;
  toolSummary?: string;
  isError?: boolean;
  createdAt: string;
}

export interface SideChatSnapshot {
  sessionId: string;
  active: boolean;
  running: boolean;
  forkedAtEntryId?: number;
  messages: SideChatMessageRecord[];
}

export type OptChatEntrySource = "web" | "slack_dm" | "proactive";

export interface OptChatInboxStatus {
  sessionId?: string;
  unreadCount: number;
  pendingApprovalCount: number;
}

export interface OptChatEntryRecord {
  sessionId: string;
  seq: number;
  role: "user" | "assistant";
  content: string;
  source: OptChatEntrySource;
  summary: string;
  createdAt: string;
}

export interface OptChatNodeRecord {
  sessionId: string;
  level: number;
  startSeq: number;
  endSeq: number;
  summary: string;
  createdAt: string;
}

export interface OptChatFrontierItem {
  kind: "node" | "leaf";
  level: number;
  startSeq: number;
  endSeq: number;
  summary: string;
  createdAt: string;
  role?: "user" | "assistant";
  source?: OptChatEntrySource;
}

export const PERSONAL_MEMORY_CATEGORIES = [
  "preference",
  "responsibility",
  "task",
  "note",
] as const;

export type PersonalMemoryCategory = (typeof PERSONAL_MEMORY_CATEGORIES)[number];

export interface PersonalMemoryRecord {
  id: string;
  ownerId: string;
  classification: ClassificationId;
  category: PersonalMemoryCategory;
  key: string;
  content: string;
  createdAt: string;
  updatedAt: string;
}

export const PERSONAL_TASK_BUCKETS = [
  "important",
  "recommended",
  "later",
  "done",
] as const;

export type PersonalTaskBucket = (typeof PERSONAL_TASK_BUCKETS)[number];

export type PersonalTaskSource = "chat" | "proactive" | "delegation";

export interface PersonalTaskRecord {
  id: string;
  ownerId: string;
  classification: ClassificationId;
  bucket: PersonalTaskBucket;
  title: string;
  reason?: string;
  repo?: string;
  url?: string;
  linkedSessionId?: string;
  source: PersonalTaskSource;
  completedAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface OptChatMemorySnapshot {
  totalEntries: number;
  totalNodes: number;
  recentWindow: number;
  frontier: OptChatFrontierItem[];
  recentEntries: OptChatEntryRecord[];
  /** Always-on structured personal memory items (preferences, responsibilities, ongoing tasks, notes). */
  personalMemories?: PersonalMemoryRecord[];
}

export interface OptChatZoomResult {
  startSeq: number;
  endSeq: number;
  summary?: string;
  kind: "nodes" | "entries";
  children: OptChatFrontierItem[];
  entries: OptChatEntryRecord[];
}

export interface OptChatSearchHit {
  seq: number;
  role: "user" | "assistant";
  source: OptChatEntrySource;
  summary: string;
  snippet: string;
  createdAt: string;
}

export type ScheduledJobTargetMode = "new_session" | "optchat";

export type ScheduledJobScheduleKind = "cron" | "once";

export interface ScheduledJobRecord {
  id: string;
  name: string;
  /** "cron" (recurring 5-field cron) or "once" (one-shot reminder that auto-disables after firing). */
  scheduleKind: ScheduledJobScheduleKind;
  cronExpr: string;
  /** Target UTC ISO timestamp when scheduleKind === "once". */
  runAt?: string;
  timezone: string;
  enabled: boolean;
  /** "new_session" creates an isolated task session per run; "optchat" injects proactively into owner's personal OptChat session (Duet mode). */
  targetMode: ScheduledJobTargetMode;
  /** When targetMode === "optchat", push non-silent results directly to the owner's bound Slack DM. */
  notifySlackDm: boolean;
  /** When true, suppress notification/unread/memory persistence if the agent replies with `[NO_NOTIFY]` and emits no UI/PR/artifact. */
  silentWhenNoAction: boolean;
  repo?: string;
  baseBranch: string;
  visibility: SessionVisibility;
  classification: ClassificationId;
  provider?: string;
  modelId?: string;
  slackChannelId?: string;
  slackChannelName?: string;
  prompt: string;
  ownerId: string;
  ownerName: string;
  ownerRole: ActorRole;
  ownerClassifications: ClassificationId[];
  lastRunAt?: string;
  lastSessionId?: string;
  lastStatus?: "success" | "failed" | "skipped_silent";
  lastError?: string;
  nextRunAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface ScheduledJobRunRecord {
  id: string;
  jobId: string;
  sessionId?: string;
  trigger: "schedule" | "manual";
  status: "started" | "completed" | "skipped_silent" | "failed";
  error?: string;
  createdAt: string;
}

export interface SessionEventRecord {
  id: string;
  sessionId: string;
  seq: number;
  kind: SessionEventKind;
  payload: Record<string, unknown>;
  createdAt: string;
}

export interface SubagentRecord {
  id: string;
  sessionId: string;
  role: string;
  prompt: string;
  conversationId: string;
  status: "running" | "completed" | "failed";
  summary?: string;
  createdAt: string;
  updatedAt: string;
}

export interface ArtifactRecord {
  id: string;
  sessionId: string;
  path: string;
  title: string;
  mimeType: string;
  sizeBytes: number;
  contentPreview?: string;
  createdAt: string;
}

export interface PullRequestRecord {
  id: string;
  sessionId: string;
  repo: string;
  prNumber: number;
  url: string;
  title: string;
  headBranch: string;
  baseBranch: string;
  state: "open" | "merged" | "closed";
  createdAt: string;
}

export interface PreviewRecord {
  id: string;
  sessionId: string;
  port: number;
  url: string;
  label: string;
  active: boolean;
  createdAt: string;
}

export interface AuditLogRecord {
  id: string;
  sessionId?: string;
  actorId?: string;
  action: string;
  target: string;
  allowed: boolean;
  reason?: string;
  createdAt: string;
}

export interface ExternalIdentityLinkRecord {
  id: string;
  provider: "slack" | (string & {});
  externalUserId: string;
  externalUserName?: string;
  actorId: string;
  actorName: string;
  actorRole: ActorRole;
  classifications: ClassificationId[];
  email?: string;
  linkedAt: string;
  updatedAt: string;
}

export interface UsageRecordInput {
  sessionId: string;
  actorId: string;
  conversationId: string;
  entryId: number;
  source: "main" | "subagent";
  subagentRole?: string;
  provider: string;
  modelId: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  reasoningTokens: number;
  totalTokens: number;
  costInput: number;
  costOutput: number;
  costCacheRead: number;
  costCacheWrite: number;
  costTotal: number;
  createdAt?: string;
}

export interface UsageTotals {
  turns: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  reasoningTokens: number;
  totalTokens: number;
  costInput: number;
  costOutput: number;
  costCacheRead: number;
  costCacheWrite: number;
  costTotal: number;
}

export interface ModelUsageBreakdown {
  provider: string;
  modelId: string;
  turns: number;
  totalTokens: number;
  costTotal: number;
}

export interface SessionUsageCompact {
  turns: number;
  totalTokens: number;
  costTotal: number;
}

export interface SessionContextUsage {
  /** Context tokens occupied by the most recent main-conversation LLM turn */
  usedTokens: number;
  inputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  outputTokens: number;
  /** Model context window limit in tokens (resolved from pi-ai model metadata) */
  contextWindow?: number;
  /** Percentage of contextWindow occupied (0-100+, 1 decimal place) */
  percentUsed?: number;
  /** True when the current estimate reflects a compaction completed after the last LLM turn */
  compacted?: boolean;
  provider: string;
  modelId: string;
}

export interface SessionUsageSummary extends UsageTotals {
  main: UsageTotals;
  subagents: UsageTotals;
  byModel: ModelUsageBreakdown[];
  /** Latest main-turn context window occupancy for this session */
  context?: SessionContextUsage;
}

export interface DailyUsagePoint {
  date: string; // YYYY-MM-DD (UTC)
  turns: number;
  totalTokens: number;
  costTotal: number;
}

export interface TopSessionUsage {
  sessionId: string;
  title: string;
  ownerName: string;
  classification: string;
  status: SessionStatus;
  turns: number;
  totalTokens: number;
  costTotal: number;
  updatedAt: string;
}

export interface McpToolDescriptor {
  serverName: string;
  toolName: string;
  qualifiedName: string;
  description: string;
  inputSchema: Record<string, unknown>;
  allowSubagents: boolean;
}

export interface McpServerStatus {
  name: string;
  enabled: boolean;
  transport: "http" | "stdio";
  description?: string;
  target: string;
  allowedClassifications: string[];
  allowSubagents: boolean;
  status: "connected" | "error" | "disabled" | "idle";
  error?: string;
  tools: Array<{ name: string; qualifiedName: string; description: string }>;
}

export interface SessionSearchHit {
  sessionId: string;
  sessionTitle: string;
  repo: string;
  status: SessionStatus;
  visibility: SessionVisibility;
  classification: ClassificationId;
  ownerName: string;
  updatedAt: string;
  matchType: "title" | "event";
  eventSeq?: number;
  eventKind?: SessionEventKind;
  eventCreatedAt?: string;
  snippet: string;
}

export interface SessionHistorySummary {
  id: string;
  title: string;
  repo: string;
  baseBranch: string;
  workingBranch?: string;
  visibility: SessionVisibility;
  classification: ClassificationId;
  ownerName: string;
  status: SessionStatus;
  createdAt: string;
  updatedAt: string;
  userMessageCount: number;
  assistantMessageCount: number;
  toolCallCount: number;
  toolErrorCount: number;
  compactionCount: number;
  prCount: number;
  artifactCount: number;
  firstUserPrompt?: string;
  lastAssistantPreview?: string;
  pullRequests: Array<{ prNumber: number; title: string; url: string; state: string }>;
}

export interface SessionTranscriptEntry {
  seq: number;
  kind: SessionEventKind;
  createdAt: string;
  text?: string;
  toolName?: string;
  toolSummary?: string;
  isError?: boolean;
  reason?: string;
  subagentRole?: string;
}

export interface SessionTranscriptResult {
  session: SessionHistorySummary;
  totalEvents: number;
  returnedEvents: number;
  offset: number;
  hasMore: boolean;
  entries: SessionTranscriptEntry[];
  artifacts: Array<{ path: string; title: string; mimeType: string }>;
}

export interface UsageAnalytics {
  days: number;
  overall: UsageTotals;
  today: UsageTotals;
  daily: DailyUsagePoint[];
  byModel: ModelUsageBreakdown[];
  topSessions: TopSessionUsage[];
}

export type ProxyWriteScope = "all" | "session-repo" | "classification";

export interface ProxyPolicy {
  sessionId: string;
  /** SHA-256 hex digest of the session proxy token (preferred; never stores plaintext token at rest) */
  sessionProxyTokenHash?: string;
  /** Optional raw token (hashed immediately by KovinOutboundProxy; kept for test convenience) */
  sessionProxyToken?: string;
  visibility: SessionVisibility;
  classification: ClassificationId;
  actorId: string;
  /** Glob patterns allowed for Git read (clone/fetch) & GitHub GET API */
  allowedReadRepos: string[];
  /** Glob patterns allowed for Git push & GitHub mutating API (POST/PUT/PATCH/DELETE) */
  allowedWriteRepos: string[];
  /** Backward-compatible union of allowed repo patterns */
  allowedRepos: string[];
  protectedBranches: string[];
  allowedConnectDomains: string[];
}

export interface GitHubCredentialScope {
  visibility: SessionVisibility;
  classification: ClassificationId;
  actorId: string;
}

export interface GitHubCredentialProvider {
  getToken(scope: GitHubCredentialScope): Promise<string | undefined>;
}

export interface AuthProvider {
  readonly name: string;
  listActors(): Promise<Actor[]>;
  getActorById(id: string): Promise<Actor | undefined>;
  resolveActor(input: {
    headers: Record<string, string | undefined>;
    query?: Record<string, string | undefined>;
  }): Promise<Actor | undefined>;
}

export interface SandboxCreateOptions {
  sessionId: string;
  /** Optional repo to pre-clone into /workspace. When omitted, /workspace starts empty for cross-repo work. */
  repo?: string;
  baseBranch: string;
  imageVariant: "base" | "browser";
  proxyBaseUrl: string; // e.g. http://host.docker.internal:4311
  connectProxyUrl: string; // e.g. http://host.docker.internal:4311
  sessionProxyToken: string;
}

export interface SandboxHandle {
  id: string;
  sessionId: string;
  volumeName: string;
  workspaceDir: string;
  artifactsDir: string;
  status: SandboxStatus;
}

export interface SandboxExecOptions {
  cwd?: string;
  timeoutMs?: number;
  env?: Record<string, string>;
  onStdout?: (chunk: string) => void;
  onStderr?: (chunk: string) => void;
  signal?: AbortSignal;
}

export interface SandboxExecResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  timedOut?: boolean;
}

export interface SandboxFileEntry {
  path: string;
  kind: "file" | "directory";
  size?: number;
}

export interface SandboxPreviewTarget {
  host: string;
  port: number;
}

export interface UserImageAttachmentInput {
  name?: string;
  mimeType: string;
  /** Raw base64-encoded image bytes (without data:... prefix) */
  dataBase64: string;
}

export interface UserImageRef {
  path: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
}

export interface UserTextFileAttachmentInput {
  name: string;
  mimeType?: string;
  /** UTF-8 text content (validated server-side up to 200 KB) */
  content: string;
}

export interface UserFileRef {
  path: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
  lineCount: number;
}

export interface SandboxDestroyOptions {
  /** Also remove dedicated workspace & artifact volumes for permanent session deletion */
  removeVolumes?: boolean;
}

export interface SandboxProvider {
  readonly name: string;
  create(options: SandboxCreateOptions): Promise<SandboxHandle>;
  exec(sandboxId: string, command: string, options?: SandboxExecOptions): Promise<SandboxExecResult>;
  readFile(sandboxId: string, filePath: string): Promise<string>;
  writeFile(sandboxId: string, filePath: string, content: string): Promise<void>;
  listFiles(sandboxId: string, dirPath?: string): Promise<SandboxFileEntry[]>;
  writeArtifact(sandboxId: string, relativePath: string, content: string): Promise<{ path: string; sizeBytes: number }>;
  writeArtifactBuffer?(sandboxId: string, relativePath: string, content: Buffer): Promise<{ path: string; sizeBytes: number }>;
  readArtifact(sandboxId: string, relativePath: string): Promise<string>;
  readArtifactBuffer(sandboxId: string, relativePath: string): Promise<Buffer>;
  listArtifacts(sandboxId: string): Promise<SandboxFileEntry[]>;
  getPreviewTarget(sandboxId: string, containerPort: number): Promise<SandboxPreviewTarget>;
  pause(sandboxId: string): Promise<void>;
  stop?(sandboxId: string): Promise<void>;
  resume(sandboxId: string): Promise<void>;
  destroy(sandboxId: string, options?: SandboxDestroyOptions): Promise<void>;
  getStatus(sandboxId: string): Promise<SandboxStatus>;
  /** Recover the session proxy token baked into an existing container (used for durable recovery across restarts) */
  getProxyToken?(sandboxId: string): Promise<string | undefined>;
}

export interface TriggerSessionRequest {
  title?: string;
  repo?: string;
  baseBranch?: string;
  prompt: string;
  images?: UserImageAttachmentInput[];
  visibility: SessionVisibility;
  classification: ClassificationId;
  actor: Actor;
  sandboxImage?: "base" | "browser";
  provider?: string;
  modelId?: string;
}

export interface TriggerHandlers {
  createSession(req: TriggerSessionRequest): Promise<SessionRecord>;
  getOrCreateOptChatSession?(
    actor: Actor,
    options?: { classification?: ClassificationId },
  ): Promise<SessionRecord>;
  sendMessage(
    sessionId: string,
    actor: Actor,
    content: string,
    images?: UserImageAttachmentInput[],
    options?: { source?: OptChatEntrySource },
  ): Promise<void>;
  respondToUiAction?(
    sessionId: string,
    actor: Actor,
    input: {
      uiId: string;
      buttonId: string;
      label: string;
      value?: string;
      source?: "web" | "slack";
    },
  ): Promise<{ alreadyAnswered: boolean }>;
}

/**
 * Abstraction for input channels (Web UI, CLI, future V1.5 Slack Socket Mode, GitHub Webhooks).
 */
export interface TriggerAdapter {
  readonly name: string;
  start(handlers: TriggerHandlers): Promise<void>;
  stop(): Promise<void>;
  onSessionEvent?(sessionId: string, event: SessionEventRecord): Promise<void>;
}
