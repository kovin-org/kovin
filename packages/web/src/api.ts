import type {
  AuthStatus,
  DiffScope,
  GitHubReposResponse,
  KovinMeta,
  McpServerStatus,
  MessageDispatchMode,
  OptChatInboxStatus,
  OptChatMemorySnapshot,
  OptChatSearchHit,
  OptChatZoomResult,
  PersonalTaskBucket,
  PersonalTaskRecord,
  QueuedMessageRecord,
  ScheduledJobRecord,
  ScheduledJobRunRecord,
  ScheduledJobScheduleKind,
  ScheduledJobTargetMode,
  SessionDetail,
  SessionRecord,
  SessionSearchHit,
  SessionSkillsResponse,
  SessionUsageCompact,
  SessionUsageSummary,
  SideChatSnapshot,
  SlackChannelsResponse,
  ThinkingLevel,
  UsageAnalyticsResponse,
  UserImageAttachmentInput,
  UserTextFileAttachmentInput,
  WorkspaceChangesResponse,
  WorkspaceFileContentResponse,
  WorkspaceFileDiffResponse,
  WorkspaceFilesResponse,
} from "./types.ts";

export class ApiError extends Error {
  readonly status: number;
  readonly code?: string;
  constructor(status: number, message: string, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

async function request<T>(
  path: string,
  actorId: string,
  init?: RequestInit,
): Promise<T> {
  const res = await fetch(path, {
    credentials: "same-origin",
    ...init,
    headers: {
      "content-type": "application/json",
      ...(actorId ? { "x-kovin-actor": actorId } : {}),
      ...(init?.headers ?? {}),
    },
  });

  if (!res.ok) {
    let msg = `通信エラーが発生しました (${res.status})`;
    let code: string | undefined;
    try {
      const body = (await res.json()) as { error?: string; code?: string };
      if (body.error) msg = body.error;
      code = body.code;
    } catch {
      // ignore non-json error
    }
    throw new ApiError(res.status, msg, code);
  }

  return (await res.json()) as T;
}

export function fetchAuthStatus(actorId: string): Promise<AuthStatus> {
  return request<AuthStatus>("/auth/status", actorId);
}

export function unlinkIdentity(actorId: string, provider: string): Promise<{ ok: boolean; removed: number }> {
  return request<{ ok: boolean; removed: number }>(
    `/api/auth/links/${encodeURIComponent(provider)}/unlink`,
    actorId,
    { method: "POST" },
  );
}

export function fetchMeta(actorId: string): Promise<KovinMeta> {
  return request<KovinMeta>("/api/meta", actorId);
}

export function fetchSessions(actorId: string): Promise<{
  sessions: SessionRecord[];
  usageBySession?: Record<string, SessionUsageCompact>;
  optChatInbox?: OptChatInboxStatus;
}> {
  return request<{
    sessions: SessionRecord[];
    usageBySession?: Record<string, SessionUsageCompact>;
    optChatInbox?: OptChatInboxStatus;
  }>("/api/sessions", actorId);
}

export function markSessionRead(
  actorId: string,
  sessionId: string,
): Promise<{ ok: true; optChatInbox: OptChatInboxStatus }> {
  return request<{ ok: true; optChatInbox: OptChatInboxStatus }>(
    `/api/sessions/${encodeURIComponent(sessionId)}/mark-read`,
    actorId,
    { method: "POST" },
  );
}

export function fetchUsageAnalytics(
  actorId: string,
  days = 14,
): Promise<UsageAnalyticsResponse> {
  return request<UsageAnalyticsResponse>(
    `/api/usage?days=${encodeURIComponent(String(days))}`,
    actorId,
  );
}

export function fetchMcpServers(actorId: string): Promise<{ servers: McpServerStatus[] }> {
  return request<{ servers: McpServerStatus[] }>("/api/mcp", actorId);
}

export function refreshMcpServers(actorId: string): Promise<{ servers: McpServerStatus[] }> {
  return request<{ servers: McpServerStatus[] }>("/api/mcp/refresh", actorId, {
    method: "POST",
  });
}

export function fetchGitHubRepos(
  actorId: string,
  options: { visibility?: "personal" | "team"; classification?: string; refresh?: boolean } = {},
): Promise<GitHubReposResponse> {
  const params = new URLSearchParams();
  if (options.visibility) params.set("visibility", options.visibility);
  if (options.classification) params.set("classification", options.classification);
  if (options.refresh) params.set("refresh", "1");
  const qs = params.toString();
  return request<GitHubReposResponse>(`/api/github/repos${qs ? `?${qs}` : ""}`, actorId);
}

export function fetchGitHubBranches(
  actorId: string,
  repoSlug: string,
  options: { visibility?: "personal" | "team"; classification?: string } = {},
): Promise<{ branches: string[]; error?: string }> {
  const [owner, repo] = repoSlug.split("/");
  const params = new URLSearchParams();
  if (options.visibility) params.set("visibility", options.visibility);
  if (options.classification) params.set("classification", options.classification);
  const qs = params.toString();
  return request<{ branches: string[]; error?: string }>(
    `/api/github/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/branches${qs ? `?${qs}` : ""}`,
    actorId,
  );
}

export function fetchSessionDetail(actorId: string, sessionId: string): Promise<SessionDetail> {
  return request<SessionDetail>(`/api/sessions/${encodeURIComponent(sessionId)}`, actorId);
}

export function fetchSessionSkills(
  actorId: string,
  sessionId: string,
): Promise<SessionSkillsResponse> {
  return request<SessionSkillsResponse>(
    `/api/sessions/${encodeURIComponent(sessionId)}/skills`,
    actorId,
  );
}

export function openOptChatSession(
  actorId: string,
): Promise<{ session: SessionRecord; memory: OptChatMemorySnapshot }> {
  return request<{ session: SessionRecord; memory: OptChatMemorySnapshot }>(
    "/api/optchat/session",
    actorId,
    { method: "POST" },
  );
}

export function fetchOptChatMemory(
  actorId: string,
  sessionId: string,
): Promise<OptChatMemorySnapshot> {
  return request<OptChatMemorySnapshot>(
    `/api/sessions/${encodeURIComponent(sessionId)}/optchat-memory`,
    actorId,
  );
}

export function zoomOptChatMemory(
  actorId: string,
  sessionId: string,
  startSeq: number,
  endSeq: number,
): Promise<OptChatZoomResult> {
  const qs = new URLSearchParams({
    start: String(startSeq),
    end: String(endSeq),
  });
  return request<OptChatZoomResult>(
    `/api/sessions/${encodeURIComponent(sessionId)}/optchat-memory/zoom?${qs.toString()}`,
    actorId,
  );
}

export function searchOptChatMemory(
  actorId: string,
  sessionId: string,
  query: string,
  limit = 15,
): Promise<{ query: string; hits: OptChatSearchHit[] }> {
  const qs = new URLSearchParams({
    q: query,
    limit: String(limit),
  });
  return request<{ query: string; hits: OptChatSearchHit[] }>(
    `/api/sessions/${encodeURIComponent(sessionId)}/optchat-memory/search?${qs.toString()}`,
    actorId,
  );
}

export function fetchPersonalTasks(
  actorId: string,
  sessionId: string,
): Promise<{ tasks: PersonalTaskRecord[] }> {
  return request<{ tasks: PersonalTaskRecord[] }>(
    `/api/sessions/${encodeURIComponent(sessionId)}/tasks`,
    actorId,
  );
}

export function updatePersonalTaskBucket(
  actorId: string,
  sessionId: string,
  taskId: string,
  bucket: PersonalTaskBucket,
): Promise<{ task: PersonalTaskRecord }> {
  return request<{ task: PersonalTaskRecord }>(
    `/api/sessions/${encodeURIComponent(sessionId)}/tasks/${encodeURIComponent(taskId)}`,
    actorId,
    {
      method: "PATCH",
      body: JSON.stringify({ bucket }),
    },
  );
}

export function delegatePersonalTask(
  actorId: string,
  sessionId: string,
  taskId: string,
): Promise<{ task: PersonalTaskRecord; childSessionId: string }> {
  return request<{ task: PersonalTaskRecord; childSessionId: string }>(
    `/api/sessions/${encodeURIComponent(sessionId)}/tasks/${encodeURIComponent(taskId)}/delegate`,
    actorId,
    { method: "POST" },
  );
}

export function searchSessions(
  actorId: string,
  params: { query: string; repo?: string; onlyErrors?: boolean; limit?: number },
): Promise<{ query: string; hits: SessionSearchHit[] }> {
  const qs = new URLSearchParams();
  qs.set("q", params.query);
  if (params.repo) qs.set("repo", params.repo);
  if (params.onlyErrors) qs.set("onlyErrors", "1");
  if (params.limit) qs.set("limit", String(params.limit));
  return request<{ query: string; hits: SessionSearchHit[] }>(
    `/api/sessions/search?${qs.toString()}`,
    actorId,
  );
}

export function createSession(
  actorId: string,
  body: {
    title?: string;
    repo?: string;
    baseBranch?: string;
    visibility: "personal" | "team";
    classification: string;
    sandboxImage?: "base" | "browser";
    provider?: string;
    modelId?: string;
    thinkingLevel?: ThinkingLevel;
    initialPrompt?: string;
    images?: UserImageAttachmentInput[];
    files?: UserTextFileAttachmentInput[];
  },
): Promise<{ session: SessionRecord }> {
  return request<{ session: SessionRecord }>("/api/sessions", actorId, {
    method: "POST",
    body: JSON.stringify(body),
  });
}

export function forkSession(
  actorId: string,
  sessionId: string,
  body: {
    atEntryId?: number;
    title?: string;
    visibility?: "personal" | "team";
    provider?: string;
    modelId?: string;
    thinkingLevel?: ThinkingLevel;
    initialPrompt?: string;
  } = {},
): Promise<{ session: SessionRecord }> {
  return request<{ session: SessionRecord }>(
    `/api/sessions/${encodeURIComponent(sessionId)}/fork`,
    actorId,
    {
      method: "POST",
      body: JSON.stringify(body),
    },
  );
}

export function sendMessage(
  actorId: string,
  sessionId: string,
  content: string,
  images?: UserImageAttachmentInput[],
  mode?: MessageDispatchMode,
  files?: UserTextFileAttachmentInput[],
): Promise<{
  submissionId: string;
  queued?: boolean;
  steered?: boolean;
  queuePosition?: number;
  queue?: QueuedMessageRecord[];
  pendingSteers?: QueuedMessageRecord[];
}> {
  return request<{
    submissionId: string;
    queued?: boolean;
    steered?: boolean;
    queuePosition?: number;
    queue?: QueuedMessageRecord[];
    pendingSteers?: QueuedMessageRecord[];
  }>(
    `/api/sessions/${encodeURIComponent(sessionId)}/messages`,
    actorId,
    {
      method: "POST",
      body: JSON.stringify({
        content,
        ...(images && images.length > 0 ? { images } : {}),
        ...(files && files.length > 0 ? { files } : {}),
        ...(mode ? { mode } : {}),
      }),
    },
  );
}

export function sendUiAction(
  actorId: string,
  sessionId: string,
  body: {
    uiId: string;
    buttonId: string;
    label: string;
    value?: string;
  },
): Promise<{ alreadyAnswered: boolean }> {
  return request<{ alreadyAnswered: boolean }>(
    `/api/sessions/${encodeURIComponent(sessionId)}/ui-action`,
    actorId,
    {
      method: "POST",
      body: JSON.stringify(body),
    },
  );
}

export function cancelQueuedMessage(
  actorId: string,
  sessionId: string,
  queueId: string,
): Promise<{
  removed: boolean;
  queue: QueuedMessageRecord[];
  pendingSteers?: QueuedMessageRecord[];
}> {
  return request<{
    removed: boolean;
    queue: QueuedMessageRecord[];
    pendingSteers?: QueuedMessageRecord[];
  }>(
    `/api/sessions/${encodeURIComponent(sessionId)}/queue/${encodeURIComponent(queueId)}`,
    actorId,
    { method: "DELETE" },
  );
}

export function promoteQueuedMessageToSteer(
  actorId: string,
  sessionId: string,
  queueId: string,
): Promise<{
  promoted: boolean;
  submissionId?: string;
  steered: boolean;
  queue: QueuedMessageRecord[];
  pendingSteers: QueuedMessageRecord[];
}> {
  return request<{
    promoted: boolean;
    submissionId?: string;
    steered: boolean;
    queue: QueuedMessageRecord[];
    pendingSteers: QueuedMessageRecord[];
  }>(
    `/api/sessions/${encodeURIComponent(sessionId)}/queue/${encodeURIComponent(queueId)}/steer`,
    actorId,
    { method: "POST" },
  );
}

export function clearQueuedMessages(
  actorId: string,
  sessionId: string,
): Promise<{ queue: QueuedMessageRecord[] }> {
  return request<{ queue: QueuedMessageRecord[] }>(
    `/api/sessions/${encodeURIComponent(sessionId)}/queue`,
    actorId,
    { method: "DELETE" },
  );
}

export function fetchSideChat(actorId: string, sessionId: string): Promise<SideChatSnapshot> {
  return request<SideChatSnapshot>(
    `/api/sessions/${encodeURIComponent(sessionId)}/side-chat`,
    actorId,
  );
}

export function sendSideChatMessage(
  actorId: string,
  sessionId: string,
  content: string,
): Promise<{ submissionId: string; sideChat: SideChatSnapshot }> {
  return request<{ submissionId: string; sideChat: SideChatSnapshot }>(
    `/api/sessions/${encodeURIComponent(sessionId)}/side-chat/messages`,
    actorId,
    {
      method: "POST",
      body: JSON.stringify({ content }),
    },
  );
}

export function resetSideChat(
  actorId: string,
  sessionId: string,
  options?: { syncLatest?: boolean },
): Promise<{ sideChat: SideChatSnapshot }> {
  return request<{ sideChat: SideChatSnapshot }>(
    `/api/sessions/${encodeURIComponent(sessionId)}/side-chat/reset`,
    actorId,
    {
      method: "POST",
      body: JSON.stringify(options ?? {}),
    },
  );
}

export function abortSideChat(
  actorId: string,
  sessionId: string,
): Promise<{ sideChat: SideChatSnapshot }> {
  return request<{ sideChat: SideChatSnapshot }>(
    `/api/sessions/${encodeURIComponent(sessionId)}/side-chat/abort`,
    actorId,
    { method: "POST" },
  );
}

export function fetchSlackChannels(
  actorId: string,
  refresh = false,
): Promise<SlackChannelsResponse> {
  return request<SlackChannelsResponse>(
    `/api/slack/channels${refresh ? "?refresh=1" : ""}`,
    actorId,
  );
}

export function fetchScheduledJobs(
  actorId: string,
  options?: { targetMode?: ScheduledJobTargetMode },
): Promise<{ jobs: ScheduledJobRecord[] }> {
  const qs = options?.targetMode
    ? `?targetMode=${encodeURIComponent(options.targetMode)}`
    : "";
  return request<{ jobs: ScheduledJobRecord[] }>(`/api/schedules${qs}`, actorId);
}

export function createScheduledJob(
  actorId: string,
  body: {
    name?: string;
    scheduleKind?: ScheduledJobScheduleKind;
    cronExpr?: string;
    runAt?: string;
    delayMinutes?: number;
    timezone?: string;
    enabled?: boolean;
    targetMode?: ScheduledJobTargetMode;
    notifySlackDm?: boolean;
    silentWhenNoAction?: boolean;
    repo?: string;
    baseBranch?: string;
    visibility: "personal" | "team";
    classification: string;
    provider?: string;
    modelId?: string;
    slackChannelId?: string;
    slackChannelName?: string;
    prompt: string;
  },
): Promise<{ job: ScheduledJobRecord }> {
  return request<{ job: ScheduledJobRecord }>("/api/schedules", actorId, {
    method: "POST",
    body: JSON.stringify(body),
  });
}

export function updateScheduledJob(
  actorId: string,
  jobId: string,
  patch: Partial<{
    name: string;
    scheduleKind: ScheduledJobScheduleKind;
    cronExpr: string;
    runAt: string;
    delayMinutes: number;
    timezone: string;
    enabled: boolean;
    targetMode: ScheduledJobTargetMode;
    notifySlackDm: boolean;
    silentWhenNoAction: boolean;
    repo: string;
    baseBranch: string;
    visibility: "personal" | "team";
    classification: string;
    provider: string;
    modelId: string;
    slackChannelId: string;
    slackChannelName: string;
    prompt: string;
  }>,
): Promise<{ job: ScheduledJobRecord }> {
  return request<{ job: ScheduledJobRecord }>(
    `/api/schedules/${encodeURIComponent(jobId)}`,
    actorId,
    {
      method: "PATCH",
      body: JSON.stringify(patch),
    },
  );
}

export function deleteScheduledJob(
  actorId: string,
  jobId: string,
): Promise<{ deleted: boolean }> {
  return request<{ deleted: boolean }>(
    `/api/schedules/${encodeURIComponent(jobId)}`,
    actorId,
    { method: "DELETE" },
  );
}

export function runScheduledJobNow(
  actorId: string,
  jobId: string,
): Promise<{ job: ScheduledJobRecord; session: SessionRecord; run: ScheduledJobRunRecord }> {
  return request<{ job: ScheduledJobRecord; session: SessionRecord; run: ScheduledJobRunRecord }>(
    `/api/schedules/${encodeURIComponent(jobId)}/run`,
    actorId,
    { method: "POST" },
  );
}

export function archiveSession(
  actorId: string,
  sessionId: string,
): Promise<{ session: SessionRecord }> {
  return request<{ session: SessionRecord }>(
    `/api/sessions/${encodeURIComponent(sessionId)}/archive`,
    actorId,
    { method: "POST" },
  );
}

export function updateSessionThinkingLevel(
  actorId: string,
  sessionId: string,
  thinkingLevel: ThinkingLevel,
): Promise<{ session: SessionRecord; supportedThinkingLevels: ThinkingLevel[] }> {
  return request<{ session: SessionRecord; supportedThinkingLevels: ThinkingLevel[] }>(
    `/api/sessions/${encodeURIComponent(sessionId)}/thinking-level`,
    actorId,
    {
      method: "PATCH",
      body: JSON.stringify({ thinkingLevel }),
    },
  );
}

export function unarchiveSession(
  actorId: string,
  sessionId: string,
): Promise<{ session: SessionRecord }> {
  return request<{ session: SessionRecord }>(
    `/api/sessions/${encodeURIComponent(sessionId)}/unarchive`,
    actorId,
    { method: "POST" },
  );
}

export function deleteSession(
  actorId: string,
  sessionId: string,
): Promise<{ deleted: boolean }> {
  return request<{ deleted: boolean }>(
    `/api/sessions/${encodeURIComponent(sessionId)}`,
    actorId,
    { method: "DELETE" },
  );
}

export function abortSession(actorId: string, sessionId: string): Promise<{ ok: boolean }> {
  return request<{ ok: boolean }>(
    `/api/sessions/${encodeURIComponent(sessionId)}/abort`,
    actorId,
    { method: "POST" },
  );
}

export function compactSession(
  actorId: string,
  sessionId: string,
  instructions?: string,
): Promise<{
  compacted: boolean;
  taskId?: string;
  entryId?: number;
  reason?: string;
  usage?: SessionUsageSummary;
}> {
  return request<{
    compacted: boolean;
    taskId?: string;
    entryId?: number;
    reason?: string;
    usage?: SessionUsageSummary;
  }>(`/api/sessions/${encodeURIComponent(sessionId)}/compact`, actorId, {
    method: "POST",
    body: JSON.stringify(instructions?.trim() ? { instructions: instructions.trim() } : {}),
  });
}

export function pauseSandbox(actorId: string, sessionId: string): Promise<{ session: SessionRecord }> {
  return request<{ session: SessionRecord }>(
    `/api/sessions/${encodeURIComponent(sessionId)}/sandbox/pause`,
    actorId,
    { method: "POST" },
  );
}

export function resumeSandbox(actorId: string, sessionId: string): Promise<{ session: SessionRecord }> {
  return request<{ session: SessionRecord }>(
    `/api/sessions/${encodeURIComponent(sessionId)}/sandbox/resume`,
    actorId,
    { method: "POST" },
  );
}

export function readArtifact(
  actorId: string,
  sessionId: string,
  artifactPath: string,
): Promise<{ path: string; content: string }> {
  return request<{ path: string; content: string }>(
    `/api/sessions/${encodeURIComponent(sessionId)}/artifact?path=${encodeURIComponent(artifactPath)}`,
    actorId,
  );
}

export function fetchWorkspaceChanges(
  actorId: string,
  sessionId: string,
  options?: { scope?: DiffScope; wake?: boolean },
): Promise<WorkspaceChangesResponse> {
  const params = new URLSearchParams();
  if (options?.scope) params.set("scope", options.scope);
  if (options?.wake) params.set("wake", "1");
  const qs = params.toString();
  return request<WorkspaceChangesResponse>(
    `/api/sessions/${encodeURIComponent(sessionId)}/changes${qs ? `?${qs}` : ""}`,
    actorId,
  );
}

export function fetchWorkspaceFileDiff(
  actorId: string,
  sessionId: string,
  params: { repoPath: string; filePath: string; scope: DiffScope },
): Promise<WorkspaceFileDiffResponse> {
  const qs = new URLSearchParams({
    repo: params.repoPath,
    path: params.filePath,
    scope: params.scope,
  });
  return request<WorkspaceFileDiffResponse>(
    `/api/sessions/${encodeURIComponent(sessionId)}/diff?${qs.toString()}`,
    actorId,
  );
}

export function fetchWorkspaceFiles(
  actorId: string,
  sessionId: string,
  options?: { dir?: string; wake?: boolean },
): Promise<WorkspaceFilesResponse> {
  const params = new URLSearchParams();
  if (options?.dir) params.set("dir", options.dir);
  if (options?.wake) params.set("wake", "1");
  const qs = params.toString();
  return request<WorkspaceFilesResponse>(
    `/api/sessions/${encodeURIComponent(sessionId)}/files${qs ? `?${qs}` : ""}`,
    actorId,
  );
}

export function readWorkspaceFile(
  actorId: string,
  sessionId: string,
  filePath: string,
): Promise<WorkspaceFileContentResponse> {
  return request<WorkspaceFileContentResponse>(
    `/api/sessions/${encodeURIComponent(sessionId)}/file?path=${encodeURIComponent(filePath)}`,
    actorId,
  );
}
