export interface Actor {
  id: string;
  name: string;
  role: "admin" | "employee" | "partner";
  classifications: string[];
}

export interface LinkedIdentityInfo {
  id: string;
  provider: string;
  externalUserId: string;
  externalUserName?: string;
  linkedAt: string;
}

export interface AuthStatus {
  provider: "dev-persona" | "oidc" | string;
  providerLabel: string;
  authenticated: boolean;
  actor: Actor | null;
  email: string | null;
  loginUrl: string | null;
  linkedIdentities?: LinkedIdentityInfo[];
}

export interface ClassificationInfo {
  id: string;
  label: string;
  level: number;
}

export type ThinkingLevel = "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";

export interface ProviderSummary {
  id: string;
  name: string;
  configured: boolean;
  authSource?: string;
  authType?: "api_key" | "oauth";
  supportsOAuth: boolean;
  supportsApiKey: boolean;
  models: Array<{
    id: string;
    name: string;
    contextWindow?: number;
    thinkingLevels?: ThinkingLevel[];
  }>;
}

export interface SkillMeta {
  name: string;
  slug: string;
  description: string;
  summaryJa?: string;
  kind: "playbook" | "principle" | "skill" | "repo-rule" | string;
  source: "builtin" | "repo";
  sourceLabel: string;
  filePath: string;
  body: string;
  references: string[];
  referenceContents?: Record<string, string>;
}

export interface SkillCatalog {
  playbooks: SkillMeta[];
  principles: SkillMeta[];
  skills: SkillMeta[];
  repoRules: SkillMeta[];
  hasAgentsMd: boolean;
}

export interface SessionSkillsResponse {
  sessionId: string;
  repoLoaded: boolean;
  skills: SkillCatalog;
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
  tools: Array<{
    name: string;
    qualifiedName: string;
    description: string;
  }>;
}

export interface GitHubRepoOption {
  fullName: string;
  owner: string;
  name: string;
  defaultBranch: string;
  private: boolean;
  archived: boolean;
  description?: string;
  updatedAt?: string;
}

export interface GitHubReposResponse {
  repos: GitHubRepoOption[];
  configured: boolean;
  error?: string;
}

export interface SlackChannelOption {
  id: string;
  name: string;
  isPrivate: boolean;
  isMember: boolean;
}

export interface SlackChannelsResponse {
  connected: boolean;
  channels: SlackChannelOption[];
  error?: string;
}

export type SessionMode = "standard" | "optchat";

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

export type PersonalMemoryCategory = "preference" | "responsibility" | "task" | "note";

export interface PersonalMemoryRecord {
  id: string;
  ownerId: string;
  classification: string;
  category: PersonalMemoryCategory;
  key: string;
  content: string;
  createdAt: string;
  updatedAt: string;
}

export type PersonalTaskBucket = "important" | "recommended" | "later" | "done";

export type PersonalTaskSource = "chat" | "proactive" | "delegation";

export interface PersonalTaskRecord {
  id: string;
  ownerId: string;
  classification: string;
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
  createdAt: string;
  snippet: string;
}

export interface KovinMeta {
  actor: Actor;
  actors: Actor[];
  authProvider: string;
  sandboxProvider: string;
  slackConnected?: boolean;
  slackDmSingleSession?: boolean;
  optChatSessionId?: string;
  optChatInbox?: OptChatInboxStatus;
  writeScope?: "all" | "session-repo" | "classification";
  classifications: ClassificationInfo[];
  allowedRepos: string[];
  protectedBranches: string[];
  allowedConnectDomains: string[];
  defaultLlm: {
    provider: string;
    modelId: string;
    defaultThinkingLevel?: ThinkingLevel;
    subagentProvider: string;
    subagentModel: string;
  };
  providers: ProviderSummary[];
  skills: SkillCatalog;
  mcpServers?: McpServerStatus[];
}

export interface SessionRecord {
  id: string;
  title: string;
  repo?: string;
  baseBranch: string;
  workingBranch?: string;
  visibility: "personal" | "team";
  classification: string;
  sessionMode?: SessionMode;
  ownerId: string;
  ownerName: string;
  agentName: string;
  provider: string;
  modelId: string;
  thinkingLevel?: ThinkingLevel;
  durableConversationId?: string;
  forkedFromSessionId?: string;
  forkedAtEntryId?: number;
  delegatedFromSessionId?: string;
  delegatedReportedAt?: string;
  sandboxId?: string;
  sandboxStatus: "creating" | "running" | "paused" | "stopped" | "error";
  sandboxImage: "base" | "browser";
  status: "idle" | "running" | "paused" | "failed" | "closed";
  unreadCount?: number;
  createdAt: string;
  updatedAt: string;
}

export interface SessionEventRecord {
  id: string;
  sessionId: string;
  seq: number;
  kind:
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
  payload: Record<string, unknown>;
  createdAt: string;
}

export interface QueuedMessageRecord {
  id: string;
  sessionId: string;
  content: string;
  images: UserImageRef[];
  files?: UserFileRef[];
  createdAt: string;
}

export type MessageDispatchMode = "queue" | "steer";

export interface ForkParentSummary {
  id: string;
  title: string;
  status: SessionRecord["status"];
}

export interface ForkChildSummary {
  id: string;
  title: string;
  status: SessionRecord["status"];
  visibility: "personal" | "team";
  classification: string;
  sessionMode?: SessionMode;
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
  status: SessionRecord["status"];
  visibility: "personal" | "team";
  classification: string;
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

export interface SessionSearchHit {
  sessionId: string;
  sessionTitle: string;
  repo: string;
  status: string;
  visibility: "personal" | "team";
  classification: string;
  ownerName: string;
  updatedAt: string;
  matchType: "title" | "event";
  eventSeq?: number;
  eventKind?: string;
  eventCreatedAt?: string;
  snippet: string;
}

export type ScheduledJobTargetMode = "new_session" | "optchat";

export type ScheduledJobScheduleKind = "cron" | "once";

export interface ScheduledJobRunRecord {
  id: string;
  jobId: string;
  sessionId?: string;
  trigger: "schedule" | "manual";
  status: "started" | "completed" | "skipped_silent" | "failed";
  error?: string;
  createdAt: string;
}

export interface ScheduledJobRecord {
  id: string;
  name: string;
  scheduleKind?: ScheduledJobScheduleKind;
  cronExpr: string;
  runAt?: string;
  timezone: string;
  enabled: boolean;
  targetMode: ScheduledJobTargetMode;
  notifySlackDm: boolean;
  silentWhenNoAction: boolean;
  repo?: string;
  baseBranch: string;
  visibility: "personal" | "team";
  classification: string;
  provider?: string;
  modelId?: string;
  slackChannelId?: string;
  slackChannelName?: string;
  prompt: string;
  ownerId: string;
  ownerName: string;
  ownerRole: "admin" | "employee" | "partner";
  ownerClassifications: string[];
  lastRunAt?: string;
  lastSessionId?: string;
  lastStatus?: "success" | "failed" | "skipped_silent";
  lastError?: string;
  nextRunAt?: string;
  createdAt: string;
  updatedAt: string;
  recentRuns?: ScheduledJobRunRecord[];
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

export interface UserImageAttachmentInput {
  name?: string;
  mimeType: string;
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
  content: string;
}

export interface UserFileRef {
  path: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
  lineCount: number;
}

export type DiffScope = "branch" | "working";

export interface GitChangedFile {
  path: string;
  workspacePath: string;
  status: "M" | "A" | "D" | "R" | "?";
  additions: number;
  deletions: number;
  isBinary?: boolean;
  untracked?: boolean;
}

export interface WorkspaceRepoChanges {
  repoPath: string;
  branch: string;
  baseRef: string;
  aheadCount: number;
  scope: DiffScope;
  files: GitChangedFile[];
  totalAdditions: number;
  totalDeletions: number;
}

export interface WorkspaceChangesResponse {
  sandboxStatus: SessionRecord["sandboxStatus"];
  loaded: boolean;
  repos: WorkspaceRepoChanges[];
}

export interface WorkspaceFileDiffResponse {
  repoPath: string;
  path: string;
  workspacePath: string;
  scope: DiffScope;
  baseRef: string;
  status: GitChangedFile["status"];
  diff: string;
  isBinary: boolean;
  truncated: boolean;
}

export interface WorkspaceFileEntry {
  path: string;
  kind: "file" | "directory";
  size?: number;
}

export interface WorkspaceFilesResponse {
  sandboxStatus: SessionRecord["sandboxStatus"];
  loaded: boolean;
  dir: string;
  entries: WorkspaceFileEntry[];
}

export interface WorkspaceFileContentResponse {
  path: string;
  content: string;
  lineCount: number;
  isBinary: boolean;
  truncated: boolean;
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
  usedTokens: number;
  inputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  outputTokens: number;
  contextWindow?: number;
  percentUsed?: number;
  compacted?: boolean;
  provider: string;
  modelId: string;
}

export interface SessionUsageSummary extends UsageTotals {
  main: UsageTotals;
  subagents: UsageTotals;
  byModel: ModelUsageBreakdown[];
  context?: SessionContextUsage;
}

export interface UsageAnalyticsResponse {
  days: number;
  overall: UsageTotals;
  today: UsageTotals;
  daily: Array<{ date: string; turns: number; totalTokens: number; costTotal: number }>;
  byModel: ModelUsageBreakdown[];
  topSessions: Array<{
    sessionId: string;
    title: string;
    ownerName: string;
    classification: string;
    status: SessionRecord["status"];
    turns: number;
    totalTokens: number;
    costTotal: number;
    updatedAt: string;
  }>;
}

export interface SessionDetail {
  session: SessionRecord;
  events: SessionEventRecord[];
  subagents: SubagentRecord[];
  artifacts: ArtifactRecord[];
  pullRequests: PullRequestRecord[];
  previews: PreviewRecord[];
  auditLogs: AuditLogRecord[];
  usage?: SessionUsageSummary;
  queuedMessages?: QueuedMessageRecord[];
  pendingSteers?: QueuedMessageRecord[];
  forkParent?: ForkParentSummary;
  forkChildren?: ForkChildSummary[];
  delegatedParent?: ForkParentSummary;
  delegatedChildren?: DelegatedChildSummary[];
  sideChat?: SideChatSnapshot;
  optChatMemory?: OptChatMemorySnapshot;
  personalTasks?: PersonalTaskRecord[];
  supportedThinkingLevels?: ThinkingLevel[];
}
