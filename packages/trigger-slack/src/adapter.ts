import type {
  Actor,
  KovinStore,
  KovinUiEventPayload,
  SessionEventRecord,
  TriggerAdapter,
  TriggerHandlers,
  UserImageAttachmentInput,
} from "@kovin/core";
import { loadBuiltinSkills } from "@kovin/skills";
import { SocketModeClient } from "@slack/socket-mode";
import { WebClient } from "@slack/web-api";
import {
  classifySlackContext,
  type SlackChannelMetadata,
  type SlackClassifierConfig,
  type SlackUserProfile,
} from "./classifier.js";
import {
  extractChartsFromUiSpec,
  renderChartToPngBuffer,
  type KovinChartInput,
} from "./chart-image.js";
import {
  compileUiSpecToSlackBlocks,
  findButtonPropsInUiSpec,
  parseSlackUiButtonActionId,
  type SlackBlock,
} from "./ui-blocks.js";

function formatSlackAuditActionJa(rawAction?: string): string {
  switch (rawAction) {
    case "proxy.git_force_push":
      return "強制プッシュの防止";
    case "proxy.git_protected_branch":
      return "保護ブランチへの直接更新の防止";
    case "proxy.git_repo_policy":
      return "許可されていないリポジトリへのアクセス制限";
    case "proxy.connect":
      return "外部ネットワーク接続の制限";
    case "mcp.call":
      return "外部連携ツールの利用制限";
    case "session.history_read":
      return "別セッション履歴の閲覧制限";
    case "session.create":
      return "セッション作成の制限";
    default:
      return "セキュリティポリシーによる制限";
  }
}

export interface SlackChannelSummary {
  id: string;
  name: string;
  isPrivate: boolean;
  isMember: boolean;
}

export interface SlackApiClient {
  authTest(): Promise<{ botUserId: string }>;
  listChannels?(): Promise<SlackChannelSummary[]>;
  getChannelInfo(channelId: string): Promise<SlackChannelMetadata>;
  listChannelMemberIds(channelId: string): Promise<string[]>;
  getUserInfo(userId: string): Promise<SlackUserProfile>;
  postMessage(params: {
    channel: string;
    threadTs?: string;
    text: string;
    blocks?: SlackBlock[];
  }): Promise<{ ts?: string }>;
  updateMessage?(params: {
    channel: string;
    ts: string;
    text: string;
    blocks?: SlackBlock[];
  }): Promise<void>;
  uploadFile?(params: {
    channel: string;
    threadTs?: string;
    filename: string;
    title: string;
    content: Buffer;
    initialComment?: string;
  }): Promise<void>;
  downloadPrivateFile?(url: string): Promise<{ data: Buffer; contentType?: string }>;
  addReaction(params: { channel: string; timestamp: string; name: string }): Promise<void>;
  removeReaction(params: { channel: string; timestamp: string; name: string }): Promise<void>;
}

export interface SlackInteractiveAction {
  action_id?: string;
  value?: string;
  type?: string;
}

export interface SlackInteractivePayload {
  type: string;
  user?: { id?: string; username?: string; name?: string };
  channel?: { id?: string };
  container?: { channel_id?: string; message_ts?: string; thread_ts?: string };
  message?: { ts?: string; thread_ts?: string };
  actions?: SlackInteractiveAction[];
}

export interface SlackFileAttachment {
  id?: string;
  name?: string;
  mimetype?: string;
  size?: number;
  url_private_download?: string;
  url_private?: string;
}

export interface SlackSocketEventPayload {
  type: string;
  subtype?: string;
  channel?: string;
  channel_type?: string;
  user?: string;
  bot_id?: string;
  text?: string;
  ts?: string;
  thread_ts?: string;
  files?: SlackFileAttachment[];
}

export interface SlackSocketRunner {
  start(
    onEvent: (event: SlackSocketEventPayload) => Promise<void>,
    onInteractive?: (payload: SlackInteractivePayload) => Promise<void>,
  ): Promise<void>;
  stop(): Promise<void>;
}

export interface SlackLinkChallengeInput {
  slackUserId: string;
  slackUserName: string;
  channelId: string;
  threadTs: string;
  messageTs: string;
  prompt: string;
  isDm: boolean;
  rawEvent: SlackSocketEventPayload;
}

export interface SlackTriggerAdapterOptions {
  botToken: string;
  appToken: string;
  store: KovinStore;
  classifierConfig: SlackClassifierConfig;
  webUiBaseUrl: string;
  /** Resolve a kovin Actor representing the Slack caller when SSO account linking is not enabled */
  resolveActorForSlack(input: {
    slackUserId: string;
    slackUserName: string;
    classification: string;
    isDm: boolean;
  }): Actor;
  /** When true, Slack DMs route directly into each user's persistent personal OptChat single session */
  dmSingleSession?: boolean;
  /** When true, Slack users must complete one-time SSO account linking before starting/continuing sessions */
  requireAccountLink?: boolean;
  /** Look up the linked SSO Actor for a Slack user ID */
  resolveLinkedActor?: (slackUserId: string) => Actor | undefined;
  /** Generate a one-time signed linking URL and hold the pending event for auto-resume */
  createLinkChallenge?: (
    input: SlackLinkChallengeInput,
  ) => Promise<{ linkUrl: string; expiresMinutes: number }>;
  /** Optional label lookup for nicer Japanese classification badges in Slack */
  getClassificationLabel?: (classification: string) => string;
  /** Optional binary artifact reader used to upload captured screenshots straight into the Slack thread */
  readArtifactBuffer?: (sessionId: string, artifactPath: string) => Promise<Buffer>;
  /** Injectable test doubles */
  apiClient?: SlackApiClient;
  socketRunner?: SlackSocketRunner;
}

function isSlackAuthHost(hostname: string): boolean {
  const h = hostname.toLowerCase();
  return h === "slack.com" || h.endsWith(".slack.com");
}

function isAllowedSlackFileRedirectHost(hostname: string): boolean {
  const h = hostname.toLowerCase();
  return (
    isSlackAuthHost(h) ||
    h === "slack-edge.com" ||
    h.endsWith(".slack-edge.com") ||
    h === "slack-files.com" ||
    h.endsWith(".slack-files.com") ||
    h.endsWith(".amazonaws.com")
  );
}

/**
 * Download a private Slack file while:
 * 1. Restricting the initial URL strictly to `https://*.slack.com` (SSRF guard),
 * 2. Handling redirects manually so `Authorization: Bearer` is preserved across `*.slack.com`
 *    subdomains (Node's native `fetch` otherwise strips it on cross-origin redirects) while
 *    NEVER leaking the bot token to external signed CDN hosts (e.g. S3 / slack-edge),
 * 3. Detecting HTTP 403 or HTML sign-in pages from Slack as `missing_scope:files:read`.
 */
export async function downloadSlackPrivateFile(
  url: string,
  botToken: string,
  fetchImpl: typeof fetch = fetch,
): Promise<{ data: Buffer; contentType?: string }> {
  let currentUrl = new URL(url);
  if (currentUrl.protocol !== "https:" || !isSlackAuthHost(currentUrl.hostname)) {
    throw new Error(`Refusing to fetch non-Slack file URL: ${currentUrl.hostname}`);
  }

  for (let hop = 0; hop < 6; hop++) {
    const headers: Record<string, string> = {};
    if (isSlackAuthHost(currentUrl.hostname)) {
      headers.authorization = `Bearer ${botToken}`;
    }
    const res = await fetchImpl(currentUrl.toString(), {
      redirect: "manual",
      headers,
    });

    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get("location");
      if (!location) {
        throw new Error(`Slack file redirect (${res.status}) missing Location header`);
      }
      const nextUrl = new URL(location, currentUrl);
      if (nextUrl.protocol !== "https:" || !isAllowedSlackFileRedirectHost(nextUrl.hostname)) {
        throw new Error(`Refusing to follow Slack file redirect to untrusted host: ${nextUrl.hostname}`);
      }
      currentUrl = nextUrl;
      continue;
    }

    if (res.status === 403 && isSlackAuthHost(currentUrl.hostname)) {
      throw new Error("missing_scope:files:read");
    }
    if (!res.ok) {
      throw new Error(`Slack file download failed (HTTP ${res.status})`);
    }
    const contentType = res.headers.get("content-type") ?? undefined;
    if (contentType?.includes("text/html")) {
      throw new Error("missing_scope:files:read");
    }
    return {
      data: Buffer.from(await res.arrayBuffer()),
      contentType,
    };
  }

  throw new Error("Slack file download exceeded maximum redirect hops");
}

function createRealSlackApiClient(botToken: string): SlackApiClient {
  const web = new WebClient(botToken);
  return {
    async authTest() {
      const res = await web.auth.test();
      if (!res.user_id) {
        throw new Error("Slack auth.test failed to return bot user_id");
      }
      return { botUserId: res.user_id };
    },
    async listChannels() {
      const fetchByTypes = async (types: string): Promise<SlackChannelSummary[]> => {
        const list: SlackChannelSummary[] = [];
        let cursor: string | undefined;
        for (let page = 0; page < 3; page++) {
          const res = await web.conversations.list({
            types,
            exclude_archived: true,
            limit: 200,
            cursor,
          });
          for (const raw of (res.channels ?? []) as Array<Record<string, unknown>>) {
            const id = typeof raw.id === "string" ? raw.id : "";
            const name = typeof raw.name === "string" ? raw.name : "";
            if (!id || !name) continue;
            list.push({
              id,
              name,
              isPrivate: Boolean(raw.is_private),
              isMember: Boolean(raw.is_member),
            });
          }
          cursor = res.response_metadata?.next_cursor || undefined;
          if (!cursor) break;
        }
        return list;
      };

      let channels: SlackChannelSummary[];
      try {
        channels = await fetchByTypes("public_channel,private_channel");
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (msg.includes("missing_scope")) {
          // Retry with public_channel only when groups:read is not granted
          channels = await fetchByTypes("public_channel");
        } else {
          throw err;
        }
      }
      channels.sort((a, b) => {
        if (a.isMember !== b.isMember) return a.isMember ? -1 : 1;
        return a.name.localeCompare(b.name);
      });
      return channels;
    },
    async getChannelInfo(channelId: string) {
      const res = await web.conversations.info({ channel: channelId });
      const ch = res.channel as Record<string, unknown> | undefined;
      return {
        id: channelId,
        name: typeof ch?.name === "string" ? ch.name : undefined,
        isIm: Boolean(ch?.is_im),
        isMpim: Boolean(ch?.is_mpim),
        isPrivate: Boolean(ch?.is_private),
        isExtShared: Boolean(ch?.is_ext_shared),
        isShared: Boolean(ch?.is_shared),
      };
    },
    async listChannelMemberIds(channelId: string) {
      const ids: string[] = [];
      let cursor: string | undefined;
      // Cap pagination to avoid excessive API calls on huge channels (up to 600 members checked)
      for (let page = 0; page < 3; page++) {
        const res = await web.conversations.members({
          channel: channelId,
          limit: 200,
          cursor,
        });
        for (const m of res.members ?? []) {
          ids.push(m);
        }
        cursor = res.response_metadata?.next_cursor || undefined;
        if (!cursor) break;
      }
      return ids;
    },
    async getUserInfo(userId: string) {
      const res = await web.users.info({ user: userId });
      const u = res.user as Record<string, unknown> | undefined;
      const profile = u?.profile as Record<string, unknown> | undefined;
      return {
        id: userId,
        name: typeof u?.name === "string" ? u.name : undefined,
        realName:
          typeof profile?.display_name === "string" && profile.display_name
            ? profile.display_name
            : typeof u?.real_name === "string"
              ? u.real_name
              : undefined,
        email: typeof profile?.email === "string" ? profile.email : undefined,
        isBot: Boolean(u?.is_bot),
        isRestricted: Boolean(u?.is_restricted),
        isUltraRestricted: Boolean(u?.is_ultra_restricted),
        isStranger: Boolean(u?.is_stranger),
      };
    },
    async postMessage({ channel, threadTs, text, blocks }) {
      const res = await web.chat.postMessage({
        channel,
        thread_ts: threadTs,
        text,
        ...(blocks && blocks.length > 0 ? { blocks: blocks as never } : {}),
        unfurl_links: false,
        unfurl_media: false,
      });
      return { ts: res.ts };
    },
    async updateMessage({ channel, ts, text, blocks }) {
      await web.chat.update({
        channel,
        ts,
        text,
        ...(blocks && blocks.length > 0 ? { blocks: blocks as never } : {}),
      });
    },
    async uploadFile({ channel, threadTs, filename, title, content, initialComment }) {
      if (threadTs) {
        await web.filesUploadV2({
          channel_id: channel,
          thread_ts: threadTs,
          file: content,
          filename,
          title,
          ...(initialComment ? { initial_comment: initialComment } : {}),
        });
      } else {
        await web.filesUploadV2({
          channel_id: channel,
          file: content,
          filename,
          title,
          ...(initialComment ? { initial_comment: initialComment } : {}),
        });
      }
    },
    async downloadPrivateFile(url: string) {
      return downloadSlackPrivateFile(url, botToken);
    },
    async addReaction({ channel, timestamp, name }) {
      await web.reactions.add({ channel, timestamp, name });
    },
    async removeReaction({ channel, timestamp, name }) {
      await web.reactions.remove({ channel, timestamp, name });
    },
  };
}

function createRealSocketRunner(appToken: string): SlackSocketRunner {
  const client = new SocketModeClient({ appToken });
  return {
    async start(onEvent, onInteractive) {
      client.on("slack_event", async ({ type, body, ack }) => {
        await ack();
        if (type === "events_api") {
          const event = (body as { event?: SlackSocketEventPayload } | undefined)?.event;
          if (event) {
            console.log(
              `[kovin:slack] received ${event.type} channel=${event.channel ?? "-"} user=${event.user ?? "-"}`,
            );
            void onEvent(event).catch((err) => {
              console.error("[kovin:slack] Error handling event:", err);
            });
          }
          return;
        }
        if (type === "interactive" && onInteractive && body && typeof body === "object") {
          const payload = body as SlackInteractivePayload;
          console.log(
            `[kovin:slack] received interactive ${payload.type ?? "-"} user=${payload.user?.id ?? "-"}`,
          );
          void onInteractive(payload).catch((err) => {
            console.error("[kovin:slack] Error handling interactive payload:", err);
          });
        }
      });
      await client.start();
    },
    async stop() {
      await client.disconnect();
    },
  };
}

function unwrapSlackLinks(text: string): string {
  return text.replace(/<(https?:\/\/[^|>\s]+)(?:\|[^>]*)?>/g, "$1");
}

function stripBotMention(text: string, botUserId: string): string {
  return unwrapSlackLinks(text.replace(new RegExp(`<@${botUserId}>`, "g"), "")).trim();
}

function splitSlackText(text: string, maxLen = 3600): string[] {
  if (text.length <= maxLen) return [text];
  const chunks: string[] = [];
  let remaining = text;
  while (remaining.length > maxLen) {
    let cut = remaining.lastIndexOf("\n", maxLen);
    if (cut < maxLen * 0.5) cut = maxLen;
    chunks.push(remaining.slice(0, cut));
    remaining = remaining.slice(cut).replace(/^\n/, "");
  }
  if (remaining.length > 0) chunks.push(remaining);
  return chunks;
}

/**
 * Strip pure tool-call markers from assistant text so Slack threads receive readable prose replies.
 */
function extractReadableAssistantText(raw: string): string {
  const cleaned = raw
    .split(/\r?\n/)
    .filter((line) => !/^\[tool_call:\s*[^\]]+\]$/.test(line.trim()))
    .join("\n")
    .trim();
  return cleaned;
}

/**
 * Convert standard Markdown into Slack `mrkdwn` while preserving fenced & inline code blocks.
 * - `[label](https://...)` -> `<https://...|label>`
 * - `![alt](https://...)`  -> `<https://...|alt>`
 * - `**bold**`             -> `*bold*`
 * - `## Heading`           -> `*Heading*`
 * - Ensures whitespace around inline `` `code` `` adjacent to Japanese/word characters so Slack renders code pills.
 */
export function markdownToSlackMrkdwn(input: string): string {
  const fencedSegments = input.split(/(```[\s\S]*?```)/g);
  return fencedSegments
    .map((segment, idx) => {
      // Preserve fenced code blocks verbatim
      if (idx % 2 === 1) return segment;

      // Split inline code spans so prose conversions never corrupt code
      const inlineSegments = segment.split(/(`[^`\n]+`)/g);
      const converted = inlineSegments.map((part, pIdx) => {
        if (pIdx % 2 === 1) return part;
        return part
          // Markdown images -> clickable Slack link
          .replace(/!\[([^\]]*)\]\((https?:\/\/[^)\s]+)\)/g, (_m, alt: string, url: string) =>
            alt.trim() ? `<${url}|${alt.trim()}>` : `<${url}>`,
          )
          // Markdown links -> Slack <url|label>
          .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, (_m, label: string, url: string) =>
            `<${url}|${label}>`,
          )
          // Markdown headings -> bold line
          .replace(/^#{1,6}\s+(.+)$/gm, "*$1*")
          // Markdown bold **text** -> Slack *text*
          .replace(/\*\*([^*\n]+)\*\*/g, "*$1*");
      });

      // Ensure Slack sees boundaries around inline code spans next to Japanese or word chars
      let joined = "";
      for (let i = 0; i < converted.length; i++) {
        const piece = converted[i];
        if (i % 2 === 1) {
          if (joined.length > 0 && !/[\s([{"'「『（]$/.test(joined)) {
            joined += " ";
          }
          joined += piece;
          const next = converted[i + 1] ?? "";
          if (next.length > 0 && !/^[\s.,;:!?)\]}"'」』）、。・]/.test(next)) {
            joined += " ";
          }
        } else {
          joined += piece;
        }
      }
      return joined;
    })
    .join("");
}

export class SlackSocketTriggerAdapter implements TriggerAdapter {
  readonly name = "slack";
  private readonly options: SlackTriggerAdapterOptions;
  private readonly api: SlackApiClient;
  private readonly socket: SlackSocketRunner;
  private readonly userCache = new Map<string, { profile: SlackUserProfile; fetchedAt: number }>();
  private readonly seenMessageKeys = new Set<string>();
  private readonly lastTriggerMessageTs = new Map<string, { channel: string; ts: string }>();
  private readonly pendingRoutineEvents = new Map<string, SessionEventRecord[]>();
  private readonly proactiveDmRuns = new Map<
    string,
    {
      jobName: string;
      silentWhenNoAction: boolean;
      channel: string;
      events: SessionEventRecord[];
    }
  >();
  private readonly sessionEventChains = new Map<string, Promise<void>>();
  private readonly postedUiMessages = new Map<
    string,
    {
      channel: string;
      ts: string;
      sessionId: string;
      payload: KovinUiEventPayload;
      usedNativeTable: boolean;
      chartImageUploaded: boolean;
    }
  >();
  private channelListCache?: { channels: SlackChannelSummary[]; fetchedAt: number };

  private handlers?: TriggerHandlers;
  private botUserId = "";
  private running = false;

  constructor(options: SlackTriggerAdapterOptions) {
    this.options = options;
    this.api = options.apiClient ?? createRealSlackApiClient(options.botToken);
    this.socket = options.socketRunner ?? createRealSocketRunner(options.appToken);
  }

  async start(handlers: TriggerHandlers): Promise<void> {
    if (this.running) return;
    this.handlers = handlers;
    const auth = await this.api.authTest();
    this.botUserId = auth.botUserId;
    await this.socket.start(
      async (event) => {
        await this.handleSlackEvent(event);
      },
      async (payload) => {
        await this.handleInteractivePayload(payload);
      },
    );
    this.running = true;
  }

  async stop(): Promise<void> {
    if (!this.running) return;
    await this.socket.stop();
    this.running = false;
  }

  private async getCachedUser(userId: string): Promise<SlackUserProfile> {
    const cached = this.userCache.get(userId);
    if (cached && Date.now() - cached.fetchedAt < 5 * 60_000) {
      return cached.profile;
    }
    const profile = await this.api.getUserInfo(userId);
    this.userCache.set(userId, { profile, fetchedAt: Date.now() });
    return profile;
  }

  private dedupEvent(channel: string, ts: string): boolean {
    const key = `${channel}:${ts}`;
    if (this.seenMessageKeys.has(key)) return true;
    this.seenMessageKeys.add(key);
    if (this.seenMessageKeys.size > 1000) {
      const oldest = this.seenMessageKeys.values().next().value;
      if (oldest) this.seenMessageKeys.delete(oldest);
    }
    return false;
  }

  async postThreadMessage(channel: string, threadTs: string, text: string): Promise<void> {
    await this.api.postMessage({ channel, threadTs, text });
  }

  async listChannels(options?: {
    refresh?: boolean;
  }): Promise<{ channels: SlackChannelSummary[]; error?: string }> {
    if (!this.api.listChannels) {
      return { channels: [] };
    }
    const now = Date.now();
    if (
      !options?.refresh &&
      this.channelListCache &&
      now - this.channelListCache.fetchedAt < 60_000
    ) {
      return { channels: this.channelListCache.channels };
    }
    try {
      const channels = await this.api.listChannels();
      this.channelListCache = { channels, fetchedAt: now };
      return { channels };
    } catch (err) {
      return {
        channels: [],
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  /**
   * Verify whether posting a routine of `requiredClassification` to `channelId` is permitted.
   * Blocks posting employee-only routines to external/guest/partner-accessible channels (fail-closed).
   */
  async verifyChannelForClassification(
    channelId: string,
    requiredClassification: string,
  ): Promise<{
    allowed: boolean;
    channelName?: string;
    channelClassification: string;
    reason: string;
  }> {
    let channelInfo: SlackChannelMetadata = { id: channelId };
    let infoFailed = false;
    try {
      channelInfo = await this.api.getChannelInfo(channelId);
    } catch {
      infoFailed = true;
    }

    let members: SlackUserProfile[] | undefined;
    let memberLookupFailed = infoFailed;
    if (!infoFailed && !channelInfo.isIm && !channelInfo.isExtShared) {
      try {
        const memberIds = await this.api.listChannelMemberIds(channelId);
        const profiles: SlackUserProfile[] = [];
        for (const uid of memberIds) {
          if (uid === this.botUserId) continue;
          profiles.push(await this.getCachedUser(uid));
        }
        members = profiles;
      } catch {
        memberLookupFailed = true;
      }
    }

    const decision = classifySlackContext({
      channel: channelInfo,
      members,
      memberLookupFailed,
      config: this.options.classifierConfig,
    });

    const empCls = this.options.classifierConfig.employeeClassification;
    const isEmployeeRoutine = requiredClassification === empCls;
    const channelAllowsEmployee = decision.classification === empCls;

    if (isEmployeeRoutine && !channelAllowsEmployee) {
      return {
        allowed: false,
        channelName: channelInfo.name,
        channelClassification: decision.classification,
        reason: `正社員限定ルーティンをチャンネル ${channelInfo.name ? `#${channelInfo.name}` : channelId} へ投稿できません（${decision.reason}）`,
      };
    }

    return {
      allowed: true,
      channelName: channelInfo.name,
      channelClassification: decision.classification,
      reason: decision.reason,
    };
  }

  /**
   * Authorize and bind a routine session to a Slack channel so its main report posts directly
   * as a top-level channel message (readable without opening a thread), while promoting that
   * post into a bound thread for follow-up replies, screenshots, and PR links.
   */
  async announceScheduledSession(params: {
    channelId: string;
    jobName: string;
    trigger: "schedule" | "manual";
    sessionId: string;
    repo?: string;
    classification: string;
    visibility: "personal" | "team";
  }): Promise<{
    posted: boolean;
    blocked: boolean;
    threadTs?: string;
    channelName?: string;
    reason?: string;
  }> {
    const check = await this.verifyChannelForClassification(
      params.channelId,
      params.classification,
    );
    if (!check.allowed) {
      return {
        posted: false,
        blocked: true,
        channelName: check.channelName,
        reason: check.reason,
      };
    }

    // Store a pending top-level binding; the actual assistant report will post directly to the
    // channel and promote this binding to `${channelId}:${rootTs}` for thread continuation.
    this.options.store.upsertTriggerBinding({
      adapter: "slack",
      externalKey: `routine:${params.sessionId}`,
      sessionId: params.sessionId,
      metadata: {
        channelId: params.channelId,
        threadTs: "",
        channelName: check.channelName,
        source: "routine",
        jobName: params.jobName,
        repo: params.repo ?? "",
        classification: params.classification,
      },
    });

    return {
      posted: true,
      blocked: false,
      channelName: check.channelName,
    };
  }

  private promoteRoutineRootBinding(
    sessionId: string,
    channel: string,
    rootTs: string,
    existingMetadata: Record<string, unknown>,
  ): void {
    this.options.store.deleteTriggerBinding("slack", `routine:${sessionId}`);
    this.options.store.upsertTriggerBinding({
      adapter: "slack",
      externalKey: `${channel}:${rootTs}`,
      sessionId,
      metadata: {
        ...existingMetadata,
        channelId: channel,
        threadTs: rootTs,
      },
    });
  }

  private buildRoutineHeader(sessionId: string, metadata: Record<string, unknown>): string {
    const jobName = String(metadata.jobName ?? "ルーティン");
    const sessionUrl = `${this.options.webUiBaseUrl.replace(/\/$/, "")}/sessions/${encodeURIComponent(sessionId)}`;
    return `🔁 *${jobName}*  (<${sessionUrl}|Web UI>)`;
  }

  private buildProactiveHeader(sessionId: string, jobName: string): string {
    const sessionUrl = `${this.options.webUiBaseUrl.replace(/\/$/, "")}/sessions/${encodeURIComponent(sessionId)}`;
    return `🔔 *${jobName}*  (<${sessionUrl}|Web UI>)`;
  }

  /**
   * Begin buffering events for a proactive OptChat Duet routine so non-silent briefings and
   * approval cards push cleanly into the user's bound Slack DM (top-level), while silent
   * `[NO_NOTIFY]` heartbeats send zero Slack messages.
   */
  beginProactiveDmSession(
    sessionId: string,
    opts: { jobName: string; silentWhenNoAction?: boolean },
  ): boolean {
    const binding = this.options.store.getTriggerBindingBySession("slack", sessionId);
    if (!binding || !binding.metadata.isOptChatDm) return false;
    const channel = String(binding.metadata.channelId ?? "");
    if (!channel) return false;
    this.proactiveDmRuns.set(sessionId, {
      jobName: opts.jobName,
      silentWhenNoAction: Boolean(opts.silentWhenNoAction),
      channel,
      events: [],
    });
    return true;
  }

  /**
   * Flush or discard buffered events for a proactive OptChat Duet turn into Slack DM.
   */
  async finishProactiveDmSession(
    sessionId: string,
    outcome: { suppressed: boolean },
  ): Promise<void> {
    // Wait for any in-flight event processing in this session's chain to finish buffering
    const pendingChain = this.sessionEventChains.get(sessionId);
    if (pendingChain) {
      await pendingChain.catch(() => {});
    }

    const run = this.proactiveDmRuns.get(sessionId);
    this.proactiveDmRuns.delete(sessionId);
    if (!run || outcome.suppressed) return;

    const finalAssistants: string[] = [];
    const otherEvents: SessionEventRecord[] = [];
    for (const evt of run.events) {
      if (evt.kind === "assistant") {
        const toolCalls = Array.isArray(evt.payload.toolCalls) ? evt.payload.toolCalls : [];
        const stopReason = typeof evt.payload.stopReason === "string" ? evt.payload.stopReason : "";
        if (toolCalls.length > 0 || stopReason === "toolUse") continue;
        const readable = extractReadableAssistantText(String(evt.payload.text ?? ""));
        if (readable) finalAssistants.push(markdownToSlackMrkdwn(readable));
      } else {
        otherEvents.push(evt);
      }
    }

    if (finalAssistants.length === 0 && otherEvents.length === 0) return;

    const header = this.buildProactiveHeader(sessionId, run.jobName);
    if (finalAssistants.length > 0) {
      const combined = `${header}\n\n${finalAssistants.join("\n\n")}`;
      for (const chunk of splitSlackText(combined)) {
        await this.api.postMessage({ channel: run.channel, text: chunk });
      }
    } else {
      await this.api.postMessage({ channel: run.channel, text: header });
    }

    for (const evt of otherEvents) {
      await this.deliverBoundEvent(sessionId, run.channel, undefined, evt);
    }
  }

  /**
   * Push a background delegated task's completion report directly to the user's bound Slack DM
   * (top-level message, no thread forcing). Returns true if posted.
   */
  async deliverDelegationReportToDm(
    parentSessionId: string,
    report: {
      childSessionId: string;
      childTitle: string;
      repo?: string;
      outcome: "completed" | "waiting_input" | "failed";
      summary?: string;
      error?: string;
      pullRequests: Array<{ prNumber: number; title: string; url: string }>;
      previews: Array<{ port: number; label: string; url: string }>;
    },
  ): Promise<boolean> {
    const binding = this.options.store.getTriggerBindingBySession("slack", parentSessionId);
    if (!binding || !binding.metadata.isOptChatDm) return false;
    const channel = String(binding.metadata.channelId ?? "");
    if (!channel) return false;

    const childUrl = `${this.options.webUiBaseUrl.replace(/\/$/, "")}/sessions/${encodeURIComponent(report.childSessionId)}`;
    const icon =
      report.outcome === "failed" ? "⚠️" : report.outcome === "waiting_input" ? "💬" : "✅";
    const statusText =
      report.outcome === "failed"
        ? "バックグラウンド作業でエラーが発生しました"
        : report.outcome === "waiting_input"
          ? "バックグラウンド作業が確認待ちです"
          : "バックグラウンド作業が完了しました";
    const repoPart = report.repo ? `（${report.repo}）` : "";

    const lines: string[] = [
      `${icon} *${statusText}*: *${report.childTitle}*${repoPart}  (<${childUrl}|作業セッションを開く>)`,
    ];
    if (report.outcome === "failed" && report.error) {
      lines.push(`\nエラー: ${report.error}`);
    } else if (report.summary) {
      lines.push(`\n${markdownToSlackMrkdwn(report.summary)}`);
    }
    if (report.pullRequests.length > 0) {
      lines.push(
        `\n*Pull Request:*\n${report.pullRequests.map((p) => `• <${p.url}|#${p.prNumber} ${p.title}>`).join("\n")}`,
      );
    }
    if (report.previews.length > 0) {
      lines.push(
        `\n*プレビュー:*\n${report.previews.map((p) => `• <${p.url}|${p.label || `ポート ${p.port}`}>`).join("\n")}`,
      );
    }

    const combined = lines.join("\n");
    for (const chunk of splitSlackText(combined)) {
      await this.api.postMessage({ channel, text: chunk });
    }
    return true;
  }

  private async extractSlackImageAttachments(
    files?: SlackFileAttachment[],
  ): Promise<{ images: UserImageAttachmentInput[]; warning?: string }> {
    if (!files || files.length === 0 || !this.api.downloadPrivateFile) {
      return { images: [] };
    }
    const allowedMimes = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);
    const maxBytes = 5 * 1024 * 1024;
    const images: UserImageAttachmentInput[] = [];
    const warnings: string[] = [];

    for (const file of files) {
      if (images.length >= 4) break;
      const mime = (file.mimetype ?? "").toLowerCase();
      if (!allowedMimes.has(mime)) continue;
      if (typeof file.size === "number" && file.size > maxBytes) {
        warnings.push(`${file.name ?? "画像"} は 5MB を超えているためスキップしました。`);
        continue;
      }
      const url = file.url_private_download ?? file.url_private;
      if (!url) continue;
      try {
        const downloaded = await this.api.downloadPrivateFile(url);
        if (downloaded.data.length === 0 || downloaded.data.length > maxBytes) continue;
        images.push({
          name: file.name || `slack-image-${images.length + 1}.png`,
          mimeType: mime,
          dataBase64: downloaded.data.toString("base64"),
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (msg.includes("missing_scope")) {
          warnings.push(
            "添付画像を読み込むには Slack App の Bot Token Scopes に `files:read` を追加して再インストールしてください。",
          );
          break;
        }
        warnings.push(`画像取得に失敗しました (${file.name ?? "image"}): ${msg}`);
      }
    }

    return {
      images,
      warning: warnings.length > 0 ? warnings.join(" ") : undefined,
    };
  }

  async handleSlackEvent(
    event: SlackSocketEventPayload,
    options?: { skipDedup?: boolean },
  ): Promise<{ sessionId?: string }> {
    if (!this.handlers) return {};
    if (event.type !== "app_mention" && event.type !== "message") return {};
    // Allow file_share subtype so image uploads in channels/DMs/threads reach the agent
    if (event.subtype && event.subtype !== "file_share") return {};
    if (event.bot_id || !event.user || event.user === this.botUserId) return {};
    if (!event.channel || !event.ts) return {};
    const rawText = event.text ?? "";
    const hasFiles = Array.isArray(event.files) && event.files.length > 0;
    if (!rawText && !hasFiles) return {};

    const channelId = event.channel;
    const messageTs = event.ts;
    const threadTs = event.thread_ts ?? messageTs;
    const threadKey = `${channelId}:${threadTs}`;
    const isDm = event.channel_type === "im";
    const isMention = event.type === "app_mention" || rawText.includes(`<@${this.botUserId}>`);

    // Check existing thread binding first (allows follow-up replies in bound threads without @mention)
    const existingBinding = this.options.store.getTriggerBindingByKey("slack", threadKey);

    if (!isMention && !isDm && !existingBinding) {
      return {};
    }

    // Deduplicate when Slack emits both `app_mention` and `message` for the same ts
    if (!options?.skipDedup && this.dedupEvent(channelId, messageTs)) {
      return {};
    }

    const prompt = stripBotMention(rawText, this.botUserId);
    if (!prompt && !hasFiles) {
      return {};
    }

    let sender: SlackUserProfile | undefined;
    try {
      sender = await this.getCachedUser(event.user);
    } catch {
      sender = { id: event.user };
    }
    const senderName = sender.realName || sender.name || event.user;

    // Enforce one-time SSO Account Linking when enabled (e.g. auth.provider === "oidc")
    const linkedActor = this.options.resolveLinkedActor?.(event.user);
    if (this.options.requireAccountLink && !linkedActor) {
      this.options.store.recordAuditLog({
        actorId: `slack:${event.user}`,
        action: "slack.auth_required",
        target: `${channelId}:${threadTs}`,
        allowed: false,
        reason: `Unlinked Slack user "${senderName}" (${event.user}) prompted for SSO account linking.`,
      });

      if (this.options.createLinkChallenge) {
        const { linkUrl, expiresMinutes } = await this.options.createLinkChallenge({
          slackUserId: event.user,
          slackUserName: senderName,
          channelId,
          threadTs,
          messageTs,
          prompt,
          isDm,
          rawEvent: event,
        });
        void this.api
          .addReaction({ channel: channelId, timestamp: messageTs, name: "lock" })
          .catch(() => {});
        await this.api.postMessage({
          channel: channelId,
          threadTs,
          text: [
            `🔐 *初回のみ SSO アカウント連携が必要です*`,
            `この環境では SSO 認証済みのユーザーのみ kovin を利用できます。`,
            `下のリンクからログインして連携を完了すると、いま送った指示がそのまま自動で開始されます（有効期限 ${expiresMinutes} 分）：`,
            `<${linkUrl}|SSO アカウントと連携する>`,
          ].join("\n"),
        });
      } else {
        await this.api.postMessage({
          channel: channelId,
          threadTs,
          text: `🔐 この環境では SSO 連携済みのユーザーのみ kovin を利用できます。管理者へお問い合わせください。`,
        });
      }
      return {};
    }

    // Instant `/skills` help command — lists built-in pstack Playbooks & Skills without starting a sandbox
    if (/^\/skills(?:\s|$)/i.test(prompt.trim()) && !hasFiles) {
      const builtin = loadBuiltinSkills();
      const playbookLines = builtin.playbooks
        .map((p) => `• \`/${p.slug}\` — ${p.summaryJa || p.description}`)
        .join("\n");
      const skillLines = builtin.skills
        .map((s) => `• \`/${s.slug}\` — ${s.summaryJa || s.description}`)
        .join("\n");
      const blocks: SlackBlock[] = [
        { type: "divider" },
        {
          type: "header",
          text: { type: "plain_text", text: "📚 kovin で使えるスキル一覧", emoji: true },
        },
        {
          type: "section",
          text: {
            type: "mrkdwn",
            text: `*作業手順（コマンド）*\n${playbookLines}`,
          },
        },
        {
          type: "section",
          text: {
            type: "mrkdwn",
            text: `*専門コマンド*\n${skillLines}`,
          },
        },
        {
          type: "context",
          elements: [
            {
              type: "mrkdwn",
              text: "使い方: `@kovin /bugfix ログインが落ちる原因を調べて` のように先頭に `/コマンド` を付けて送信（リポジトリ独自のルールも自動で反映されます）",
            },
          ],
        },
      ];
      await this.api.postMessage({
        channel: channelId,
        threadTs,
        text: `kovin スキル一覧: ${[...builtin.playbooks, ...builtin.skills].map((x) => `/${x.slug}`).join(", ")}`,
        blocks,
      });
      return {};
    }

    // Best-effort :eyes: reaction to acknowledge receipt immediately
    void this.api
      .removeReaction({ channel: channelId, timestamp: messageTs, name: "lock" })
      .catch(() => {});
    void this.api
      .addReaction({ channel: channelId, timestamp: messageTs, name: "eyes" })
      .catch(() => {});

    const { images, warning: imageWarning } = await this.extractSlackImageAttachments(event.files);
    if (imageWarning) {
      await this.api.postMessage({
        channel: channelId,
        threadTs,
        text: `⚠️ ${imageWarning}`,
      });
    }
    if (!prompt && images.length === 0) {
      return {};
    }

    if (existingBinding) {
      const session = this.options.store.getSession(existingBinding.sessionId);
      if (session) {
        this.lastTriggerMessageTs.set(session.id, { channel: channelId, ts: messageTs });
        const actor =
          linkedActor ??
          this.options.resolveActorForSlack({
            slackUserId: event.user,
            slackUserName: senderName,
            classification: session.classification,
            isDm: session.visibility === "personal",
          });
        try {
          await this.handlers.sendMessage(
            session.id,
            actor,
            prompt,
            images.length > 0 ? images : undefined,
          );
          return { sessionId: session.id };
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          await this.api.postMessage({
            channel: channelId,
            threadTs,
            text: `⚠️ メッセージ送信に失敗しました: ${msg}`,
          });
          return {};
        }
      }
    }

    // New session from Slack mention or DM -> inspect channel & members to determine classification
    let channelInfo: SlackChannelMetadata = { id: channelId, isIm: isDm };
    try {
      channelInfo = await this.api.getChannelInfo(channelId);
      if (isDm) channelInfo.isIm = true;
    } catch {
      // keep minimal fallback
    }

    let members: SlackUserProfile[] | undefined;
    let memberLookupFailed = false;
    if (!channelInfo.isIm && !channelInfo.isExtShared) {
      try {
        const memberIds = await this.api.listChannelMemberIds(channelId);
        const profiles: SlackUserProfile[] = [];
        for (const uid of memberIds) {
          if (uid === this.botUserId) continue;
          profiles.push(await this.getCachedUser(uid));
        }
        members = profiles;
      } catch {
        memberLookupFailed = true;
      }
    }

    const decision = classifySlackContext({
      channel: channelInfo,
      sender,
      members,
      memberLookupFailed,
      config: this.options.classifierConfig,
    });

    // Intersect SSO actor clearances with Slack channel classification (fail-closed: take lower clearance)
    const empCls = this.options.classifierConfig.employeeClassification;
    const partnerCls = this.options.classifierConfig.partnerClassification;
    let effectiveClassification = decision.classification;
    let effectiveReason = decision.reason;
    if (linkedActor) {
      const actorHasEmployee = linkedActor.classifications.includes(empCls);
      if (effectiveClassification === empCls && !actorHasEmployee) {
        effectiveClassification = partnerCls;
        effectiveReason = `SSO 連携ユーザー "${linkedActor.name}" (${linkedActor.role}) はパートナー権限のため制限`;
      } else {
        effectiveReason = `SSO: ${linkedActor.name} × ${decision.reason}`;
      }
    }

    const actor =
      linkedActor ??
      this.options.resolveActorForSlack({
        slackUserId: event.user,
        slackUserName: senderName,
        classification: effectiveClassification,
        isDm: decision.visibility === "personal",
      });

    // Direct Slack DM -> personal OptChat single session binding (unified memory with Web UI)
    if (
      isDm &&
      this.options.dmSingleSession &&
      this.handlers.getOrCreateOptChatSession
    ) {
      const dmExternalKey = `dm:${channelId}`;
      const hadDmBinding = Boolean(
        this.options.store.getTriggerBindingByKey("slack", dmExternalKey),
      );
      const replyThreadTs = event.thread_ts ?? "";
      try {
        const session = await this.handlers.getOrCreateOptChatSession(actor, {
          classification: effectiveClassification,
        });

        this.options.store.upsertTriggerBinding({
          adapter: "slack",
          externalKey: dmExternalKey,
          sessionId: session.id,
          metadata: {
            channelId,
            threadTs: replyThreadTs,
            isOptChatDm: true,
            channelName: channelInfo.name,
            classificationReason: effectiveReason,
          },
        });
        this.lastTriggerMessageTs.set(session.id, { channel: channelId, ts: messageTs });

        this.options.store.recordAuditLog({
          sessionId: session.id,
          actorId: actor.id,
          action: "slack.optchat_dm",
          target: channelId,
          allowed: true,
          reason: `OptChat DM (${effectiveClassification}): ${effectiveReason}`,
        });

        if (!hadDmBinding) {
          const sessionUrl = `${this.options.webUiBaseUrl.replace(/\/$/, "")}/sessions/${encodeURIComponent(session.id)}`;
          await this.api.postMessage({
            channel: channelId,
            threadTs: replyThreadTs || undefined,
            text: `マイセッションに接続しました · Web UI: ${sessionUrl}`,
            blocks: [
              {
                type: "context",
                elements: [
                  {
                    type: "mrkdwn",
                    text: `∞ *マイセッション* に接続しました（Web UI と同じ会話記憶を共有します） · <${sessionUrl}|Web UI で開く>`,
                  },
                ],
              },
            ],
          });
        }

        await this.handlers.sendMessage(
          session.id,
          actor,
          prompt,
          images.length > 0 ? images : undefined,
          { source: "slack_dm" },
        );
        return { sessionId: session.id };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        await this.api.postMessage({
          channel: channelId,
          threadTs: replyThreadTs || undefined,
          text: `⚠️ マイセッションへの送信に失敗しました: ${msg}`,
        });
        return {};
      }
    }

    try {
      const session = await this.handlers.createSession({
        prompt,
        images: images.length > 0 ? images : undefined,
        visibility: decision.visibility,
        classification: effectiveClassification,
        actor,
      });

      this.options.store.upsertTriggerBinding({
        adapter: "slack",
        externalKey: threadKey,
        sessionId: session.id,
        metadata: {
          channelId,
          threadTs,
          channelName: channelInfo.name,
          classificationReason: effectiveReason,
        },
      });
      this.lastTriggerMessageTs.set(session.id, { channel: channelId, ts: messageTs });

      this.options.store.recordAuditLog({
        sessionId: session.id,
        actorId: actor.id,
        action: "slack.classify",
        target: channelInfo.name ? `#${channelInfo.name} (${channelId})` : channelId,
        allowed: true,
        reason: `${decision.visibility}/${effectiveClassification}: ${effectiveReason}`,
      });

      const clsLabel =
        this.options.getClassificationLabel?.(effectiveClassification) ?? effectiveClassification;
      const visLabel = decision.visibility === "personal" ? "個人 (DM)" : "チーム共有";
      const sessionUrl = `${this.options.webUiBaseUrl.replace(/\/$/, "")}/sessions/${encodeURIComponent(session.id)}`;

      const startSummaryText = [
        `🤖 kovin セッションを開始しました`,
        `公開範囲: ${visLabel} / 情報区分: ${clsLabel}`,
        `判定理由: ${effectiveReason}`,
        `Web UI: ${sessionUrl}`,
      ].join(" · ");
      const isRestrictedClassification = effectiveClassification === partnerCls;
      const footerHint = isRestrictedClassification
        ? `${effectiveReason} · このスレッドへの返信で継続できます`
        : "このスレッドへの返信で、メンション無しでも続けて会話できます";

      await this.api.postMessage({
        channel: channelId,
        threadTs,
        text: startSummaryText,
        blocks: [
          {
            type: "context",
            elements: [
              {
                type: "mrkdwn",
                text: `🤖 *kovin* · ${visLabel} / *${clsLabel}* · <${sessionUrl}|Web UI で開く>`,
              },
            ],
          },
          {
            type: "context",
            elements: [
              {
                type: "mrkdwn",
                text: footerHint,
              },
            ],
          },
        ],
      });
      return { sessionId: session.id };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      await this.api.postMessage({
        channel: channelId,
        threadTs,
        text: `🛡️ セッション開始が拒否されました: ${msg}`,
      });
      return {};
    }
  }

  async handleInteractivePayload(payload: SlackInteractivePayload): Promise<{ handled: boolean }> {
    if (!this.handlers) return { handled: false };
    if (payload.type !== "block_actions" || !Array.isArray(payload.actions)) {
      return { handled: false };
    }
    const slackUserId = payload.user?.id?.trim();
    const channelId = payload.channel?.id ?? payload.container?.channel_id;
    const messageTs = payload.message?.ts ?? payload.container?.message_ts;
    const threadTs = payload.message?.thread_ts ?? payload.container?.thread_ts ?? messageTs;
    if (!slackUserId || !channelId) return { handled: false };

    let handledAny = false;
    for (const action of payload.actions) {
      const actionId = typeof action.action_id === "string" ? action.action_id : "";
      const parsedId = parseSlackUiButtonActionId(actionId);
      if (!parsedId) continue;

      let parsedVal: { uiId?: string; buttonId?: string; label?: string; value?: string } = {};
      if (typeof action.value === "string" && action.value.trim()) {
        try {
          parsedVal = JSON.parse(action.value) as typeof parsedVal;
        } catch {
          parsedVal = {};
        }
      }

      const uiId = parsedVal.uiId || parsedId.uiId;
      const buttonId = parsedVal.buttonId || parsedId.buttonId;
      const posted = this.postedUiMessages.get(uiId);

      // Resolve session via cached UI message map, Slack thread binding, or OptChat DM binding (survives restarts)
      const binding =
        (threadTs
          ? this.options.store.getTriggerBindingByKey("slack", `${channelId}:${threadTs}`)
          : undefined) ??
        this.options.store.getTriggerBindingByKey("slack", `dm:${channelId}`);
      const sessionId = posted?.sessionId ?? binding?.sessionId;
      if (!sessionId) continue;
      const session = this.options.store.getSession(sessionId);
      if (!session) continue;
      if (binding?.metadata.isOptChatDm) {
        this.lastTriggerMessageTs.set(session.id, { channel: channelId, ts: messageTs ?? "" });
      }

      let senderName = payload.user?.name || payload.user?.username || slackUserId;
      try {
        const profile = await this.getCachedUser(slackUserId);
        senderName = profile.realName || profile.name || senderName;
      } catch {
        // best-effort display name
      }

      // Enforce SSO account linking when required
      const linkedActor = this.options.resolveLinkedActor?.(slackUserId);
      if (this.options.requireAccountLink && !linkedActor) {
        this.options.store.recordAuditLog({
          sessionId: session.id,
          actorId: `slack:${slackUserId}`,
          action: "slack.ui_action.auth_required",
          target: `${channelId}:${uiId}:${buttonId}`,
          allowed: false,
          reason: `Unlinked Slack user "${senderName}" (${slackUserId}) clicked UI button without SSO link.`,
        });
        await this.api.postMessage({
          channel: channelId,
          threadTs,
          text: `🔐 <@${slackUserId}> ボタン操作には事前の SSO アカウント連携が必要です。このスレッドへメンションまたは返信して連携を完了してください。`,
        });
        handledAny = true;
        continue;
      }

      const actor =
        linkedActor ??
        this.options.resolveActorForSlack({
          slackUserId,
          slackUserName: senderName,
          classification: session.classification,
          isDm: session.visibility === "personal",
        });

      // Recover full label/value from persisted session UI event so long values are never lost
      const uiEvent = this.options.store
        .listEvents(session.id)
        .find((e) => e.kind === "ui" && e.payload.uiId === uiId);
      const specButton = uiEvent?.payload.spec
        ? findButtonPropsInUiSpec(uiEvent.payload.spec as KovinUiEventPayload["spec"], buttonId)
        : null;
      const label = specButton?.label ?? parsedVal.label ?? buttonId;
      const value = specButton?.value ?? parsedVal.value;

      // Remember message ts so chat.update works even if this process restarted after posting
      if (!posted && messageTs && uiEvent) {
        const uiSpec = uiEvent.payload.spec as KovinUiEventPayload["spec"] | undefined;
        this.postedUiMessages.set(uiId, {
          channel: channelId,
          ts: messageTs,
          sessionId: session.id,
          payload: uiEvent.payload as unknown as KovinUiEventPayload,
          usedNativeTable: false,
          chartImageUploaded: Boolean(
            this.api.uploadFile && uiSpec && extractChartsFromUiSpec(uiSpec).length > 0,
          ),
        });
      }

      try {
        if (this.handlers.respondToUiAction) {
          await this.handlers.respondToUiAction(session.id, actor, {
            uiId,
            buttonId,
            label,
            value,
            source: "slack",
          });
        } else {
          await this.handlers.sendMessage(
            session.id,
            actor,
            value?.trim() || `「${label}」を選択しました`,
          );
        }
        handledAny = true;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        await this.api.postMessage({
          channel: channelId,
          threadTs,
          text: `⚠️ 操作を反映できませんでした: ${msg}`,
        });
        handledAny = true;
      }
    }

    return { handled: handledAny };
  }

  async onSessionEvent(sessionId: string, event: SessionEventRecord): Promise<void> {
    const prev = this.sessionEventChains.get(sessionId) ?? Promise.resolve();
    const next = prev
      .catch(() => {})
      .then(() => this.processSessionEvent(sessionId, event));
    this.sessionEventChains.set(sessionId, next);
    await next;
  }

  private async processSessionEvent(
    sessionId: string,
    event: SessionEventRecord,
  ): Promise<void> {
    const binding = this.options.store.getTriggerBindingBySession("slack", sessionId);
    if (!binding) return;

    const channel = String(binding.metadata.channelId ?? "");
    const threadTs = String(binding.metadata.threadTs ?? "");
    const isOptChatDm = Boolean(binding.metadata.isOptChatDm);
    const isPendingRoutineRoot = !threadTs && binding.metadata.source === "routine";
    if (!channel || (!threadTs && !isPendingRoutineRoot && !isOptChatDm)) return;

    // Buffer proactive Duet turns cleanly until completion so `[NO_NOTIFY]` sends zero Slack messages
    const proactiveRun = isOptChatDm ? this.proactiveDmRuns.get(sessionId) : undefined;
    if (proactiveRun) {
      if (event.kind === "ui_action") {
        await this.deliverBoundEvent(sessionId, channel, undefined, event);
        return;
      }
      if (
        event.kind === "assistant" ||
        event.kind === "ui" ||
        event.kind === "pr" ||
        event.kind === "preview" ||
        event.kind === "artifact" ||
        event.kind === "policy_audit" ||
        event.kind === "error"
      ) {
        proactiveRun.events.push(event);
      }
      return;
    }

    // For persistent OptChat DM bindings, only mirror turns that originated from Slack DM
    // (always allow ui_action updates so previously posted Slack button cards mark resolved).
    if (isOptChatDm && event.kind !== "ui_action" && !this.lastTriggerMessageTs.has(sessionId)) {
      return;
    }

    const effectiveThreadTs = threadTs || undefined;

    if (event.kind === "assistant") {
      // Delegation completion reports are delivered explicitly via deliverDelegationReportToDm
      if (event.payload.delegationReport) return;
      const rawText = String(event.payload.text ?? "");
      const readable = extractReadableAssistantText(rawText);
      if (!readable) return;
      const formatted = markdownToSlackMrkdwn(readable);

      if (isPendingRoutineRoot) {
        // Skip intermediate pre-tool narration ("Searching now...") so the actual final report
        // lands directly as the top-level channel message instead of getting buried in a thread.
        const toolCalls = Array.isArray(event.payload.toolCalls) ? event.payload.toolCalls : [];
        const stopReason = typeof event.payload.stopReason === "string" ? event.payload.stopReason : "";
        if (toolCalls.length > 0 || stopReason === "toolUse") {
          return;
        }
        const header = this.buildRoutineHeader(sessionId, binding.metadata);
        const chunks = splitSlackText(`${header}\n\n${formatted}`);
        const posted = await this.api.postMessage({ channel, text: chunks[0] });
        const rootTs = posted.ts ?? "";
        if (rootTs) {
          this.promoteRoutineRootBinding(sessionId, channel, rootTs, binding.metadata);
          for (let i = 1; i < chunks.length; i++) {
            await this.api.postMessage({ channel, threadTs: rootTs, text: chunks[i] });
          }
          // Flush any PR/preview/screenshot/audit events captured while running before final reply
          const pending = this.pendingRoutineEvents.get(sessionId);
          if (pending && pending.length > 0) {
            this.pendingRoutineEvents.delete(sessionId);
            for (const pEvt of pending) {
              await this.deliverBoundEvent(sessionId, channel, rootTs, pEvt);
            }
          }
        } else {
          for (let i = 1; i < chunks.length; i++) {
            await this.api.postMessage({ channel, text: chunks[i] });
          }
        }
        return;
      }

      for (const chunk of splitSlackText(formatted)) {
        await this.api.postMessage({ channel, threadTs: effectiveThreadTs, text: chunk });
      }
      return;
    }

    // For routines waiting for their first top-level report, hold screenshots/PRs/previews so
    // the main report lands at top level first and attachments follow cleanly underneath it.
    if (isPendingRoutineRoot) {
      if (
        event.kind === "pr" ||
        event.kind === "preview" ||
        event.kind === "artifact" ||
        event.kind === "ui" ||
        event.kind === "policy_audit"
      ) {
        const list = this.pendingRoutineEvents.get(sessionId) ?? [];
        list.push(event);
        this.pendingRoutineEvents.set(sessionId, list);
        return;
      }
      if (event.kind === "error") {
        const msg = String(event.payload.message ?? event.payload.detail ?? "Unknown error");
        const header = this.buildRoutineHeader(sessionId, binding.metadata);
        const posted = await this.api.postMessage({
          channel,
          text: `${header}\n\n⚠️ *エラー*: ${msg}`,
        });
        if (posted.ts) {
          this.promoteRoutineRootBinding(sessionId, channel, posted.ts, binding.metadata);
        }
        return;
      }
      if (event.kind === "status" && event.payload.status === "idle") {
        const pending = this.pendingRoutineEvents.get(sessionId);
        if (pending && pending.length > 0) {
          this.pendingRoutineEvents.delete(sessionId);
          const header = this.buildRoutineHeader(sessionId, binding.metadata);
          const posted = await this.api.postMessage({
            channel,
            text: `${header}\n\n実行が完了しました。`,
          });
          const rootTs = posted.ts ?? "";
          if (rootTs) {
            this.promoteRoutineRootBinding(sessionId, channel, rootTs, binding.metadata);
            for (const pEvt of pending) {
              await this.deliverBoundEvent(sessionId, channel, rootTs, pEvt);
            }
          }
        }
      }
      return;
    }

    await this.deliverBoundEvent(sessionId, channel, effectiveThreadTs, event);
  }

  private async deliverBoundEvent(
    sessionId: string,
    channel: string,
    threadTs: string | undefined,
    event: SessionEventRecord,
  ): Promise<void> {
    if (event.kind === "ui") {
      const uiPayload = event.payload as unknown as Partial<KovinUiEventPayload>;
      if (!uiPayload?.uiId || !uiPayload.spec) return;
      const fullPayload: KovinUiEventPayload = {
        uiId: uiPayload.uiId,
        title: uiPayload.title ?? "お知らせ",
        summary: uiPayload.summary,
        awaitResponse: Boolean(uiPayload.awaitResponse),
        hasInteractiveButtons: Boolean(uiPayload.hasInteractiveButtons),
        spec: uiPayload.spec,
      };
      const sessionUrl = `${this.options.webUiBaseUrl.replace(/\/$/, "")}/sessions/${encodeURIComponent(sessionId)}`;

      // Render charts strictly locally (zero external API calls) when Slack file upload is available
      const renderedCharts: Array<{ chart: KovinChartInput; png: Buffer }> = [];
      if (this.api.uploadFile) {
        const extractedCharts = extractChartsFromUiSpec(fullPayload.spec).slice(0, 4);
        for (const chart of extractedCharts) {
          try {
            renderedCharts.push({ chart, png: renderChartToPngBuffer(chart) });
          } catch {
            // Best-effort local rendering; fall back cleanly if rendering fails
          }
        }
      }

      const initialChartMode: "image" | "text" = renderedCharts.length > 0 ? "image" : "text";
      const compiled = compileUiSpecToSlackBlocks(fullPayload.spec, {
        uiId: fullPayload.uiId,
        title: fullPayload.title,
        summary: fullPayload.summary,
        sessionUrl,
        webUiBaseUrl: this.options.webUiBaseUrl,
        useNativeTableBlock: true,
        chartMode: initialChartMode,
        formatMrkdwn: markdownToSlackMrkdwn,
      });

      let postedTs: string | undefined;
      let usedNativeTable = compiled.usedNativeTable;
      try {
        const res = await this.api.postMessage({
          channel,
          threadTs,
          text: compiled.text,
          blocks: compiled.blocks,
        });
        postedTs = res.ts;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (compiled.usedNativeTable && msg.includes("invalid_blocks")) {
          // Graceful fallback if the Slack workspace does not accept native `table` blocks
          const fallback = compileUiSpecToSlackBlocks(fullPayload.spec, {
            uiId: fullPayload.uiId,
            title: fullPayload.title,
            summary: fullPayload.summary,
            sessionUrl,
            webUiBaseUrl: this.options.webUiBaseUrl,
            useNativeTableBlock: false,
            chartMode: initialChartMode,
            formatMrkdwn: markdownToSlackMrkdwn,
          });
          usedNativeTable = false;
          const res = await this.api.postMessage({
            channel,
            threadTs,
            text: fallback.text,
            blocks: fallback.blocks,
          });
          postedTs = res.ts;
        } else {
          throw err;
        }
      }

      let uploadedChartCount = 0;
      if (renderedCharts.length > 0 && this.api.uploadFile) {
        for (let i = 0; i < renderedCharts.length; i++) {
          const { chart, png } = renderedCharts[i];
          const chartTitle = chart.title || `${fullPayload.title} — グラフ${renderedCharts.length > 1 ? ` ${i + 1}` : ""}`;
          try {
            await this.api.uploadFile({
              channel,
              threadTs,
              filename: `kovin-chart-${i + 1}.png`,
              title: chartTitle,
              content: png,
            });
            uploadedChartCount++;
          } catch {
            // Fall back to text chart below if upload fails (e.g. missing files:write scope)
          }
        }

        // If no chart PNG could be uploaded, seamlessly swap the card to the aligned text fallback
        if (uploadedChartCount === 0 && postedTs && this.api.updateMessage) {
          const textFallback = compileUiSpecToSlackBlocks(fullPayload.spec, {
            uiId: fullPayload.uiId,
            title: fullPayload.title,
            summary: fullPayload.summary,
            sessionUrl,
            webUiBaseUrl: this.options.webUiBaseUrl,
            useNativeTableBlock: usedNativeTable,
            chartMode: "text",
            formatMrkdwn: markdownToSlackMrkdwn,
          });
          await this.api
            .updateMessage({
              channel,
              ts: postedTs,
              text: textFallback.text,
              blocks: textFallback.blocks,
            })
            .catch(() => {});
        }
      }

      if (postedTs) {
        this.postedUiMessages.set(fullPayload.uiId, {
          channel,
          ts: postedTs,
          sessionId,
          payload: fullPayload,
          usedNativeTable,
          chartImageUploaded: uploadedChartCount > 0,
        });
      }
      return;
    }

    if (event.kind === "ui_action") {
      const uiId = typeof event.payload.uiId === "string" ? event.payload.uiId : "";
      const label = typeof event.payload.label === "string" ? event.payload.label : "";
      const actorName = typeof event.payload.actorName === "string" ? event.payload.actorName : undefined;
      const source =
        event.payload.source === "web" || event.payload.source === "slack"
          ? event.payload.source
          : undefined;
      if (!uiId || !this.api.updateMessage) return;
      const posted = this.postedUiMessages.get(uiId);
      if (!posted) return;

      const sessionUrl = `${this.options.webUiBaseUrl.replace(/\/$/, "")}/sessions/${encodeURIComponent(sessionId)}`;
      const updated = compileUiSpecToSlackBlocks(posted.payload.spec, {
        uiId: posted.payload.uiId,
        title: posted.payload.title,
        summary: posted.payload.summary,
        sessionUrl,
        webUiBaseUrl: this.options.webUiBaseUrl,
        useNativeTableBlock: posted.usedNativeTable,
        chartMode: posted.chartImageUploaded ? "image" : "text",
        formatMrkdwn: markdownToSlackMrkdwn,
        resolvedAction: {
          label: label || "選択済み",
          actorName,
          source,
        },
      });
      await this.api
        .updateMessage({
          channel: posted.channel,
          ts: posted.ts,
          text: updated.text,
          blocks: updated.blocks,
        })
        .catch(() => {});
      return;
    }

    if (event.kind === "pr") {
      const pr = event.payload.pullRequest as
        | { prNumber?: number; title?: string; url?: string; repo?: string }
        | undefined;
      if (pr?.url) {
        const repoSuffix = pr.repo ? ` (${pr.repo})` : "";
        await this.api.postMessage({
          channel,
          threadTs,
          text: `🔀 *Pull Request を作成しました*: <${pr.url}|#${pr.prNumber} ${pr.title ?? ""}>${repoSuffix}`,
        });
      }
      return;
    }

    if (event.kind === "preview") {
      const preview = event.payload.preview as { label?: string; url?: string; port?: number } | undefined;
      if (preview?.url) {
        await this.api.postMessage({
          channel,
          threadTs,
          text: `🌐 *プレビューを公開しました*: <${preview.url}|${preview.label ?? `ポート ${preview.port}`}>`,
        });
      }
      return;
    }

    if (event.kind === "artifact") {
      const artifact = event.payload.artifact as
        | { path?: string; title?: string; mimeType?: string }
        | undefined;
      if (!artifact?.path) return;
      const isImage = Boolean(
        artifact.mimeType?.startsWith("image/") ||
          /\.(png|jpe?g|gif|webp)$/i.test(artifact.path),
      );
      if (!isImage || !this.options.readArtifactBuffer || !this.api.uploadFile) {
        return;
      }

      const filename = artifact.path.split("/").pop() || "screenshot.png";
      const title = artifact.title || filename;
      try {
        const content = await this.options.readArtifactBuffer(sessionId, artifact.path);
        await this.api.uploadFile({
          channel,
          threadTs,
          filename,
          title,
          content,
          initialComment: `📸 *${title}*`,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        const sessionUrl = `${this.options.webUiBaseUrl.replace(/\/$/, "")}/sessions/${encodeURIComponent(sessionId)}`;
        const hint = msg.includes("missing_scope")
          ? "Slack App の Bot Token Scopes に `files:write` を追加して再インストールするとスレッドへ直接表示できます。"
          : `エラー: ${msg}`;
        await this.api.postMessage({
          channel,
          threadTs,
          text: `📸 スクリーンショット *${title}* を保存しました（Slack への直接アップロードに失敗しました: ${hint} / Web UI: ${sessionUrl}）`,
        });
      }
      return;
    }

    if (event.kind === "policy_audit") {
      const audit = event.payload.audit as
        | { allowed?: boolean; action?: string; target?: string; reason?: string }
        | undefined;
      if (audit && audit.allowed === false) {
        const actionLabel = formatSlackAuditActionJa(audit.action);
        await this.api.postMessage({
          channel,
          threadTs,
          text: `🛡️ *セキュリティ設定により操作を制限しました*（${actionLabel}）\n• 対象: \`${audit.target ?? ""}\`\n• 理由: ${audit.reason ?? "権限により制限されました"}`,
        });
      }
      return;
    }

    if (event.kind === "error") {
      const msg = String(event.payload.message ?? event.payload.detail ?? "Unknown error");
      await this.api.postMessage({
        channel,
        threadTs,
        text: `⚠️ *エラー*: ${msg}`,
      });
      return;
    }

    if (
      event.kind === "status" &&
      (event.payload.status === "idle" || event.payload.status === "failed")
    ) {
      const lastMsg = this.lastTriggerMessageTs.get(sessionId);
      if (lastMsg) {
        this.lastTriggerMessageTs.delete(sessionId);
        if (lastMsg.ts) {
          void this.api
            .removeReaction({ channel: lastMsg.channel, timestamp: lastMsg.ts, name: "eyes" })
            .catch(() => {});
          if (event.payload.status === "idle") {
            void this.api
              .addReaction({
                channel: lastMsg.channel,
                timestamp: lastMsg.ts,
                name: "white_check_mark",
              })
              .catch(() => {});
          }
        }
      }
    }
  }
}
