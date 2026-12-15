import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { contentText, type Models } from "@earendil-works/pi-ai";
import {
  DevPersonaAuthProvider,
  EnvPatCredentialProvider,
  KovinStore,
  OidcSessionAuthProvider,
  PolicyEngine,
  hashProxyToken,
  isValidRepoSlug,
  loadConfig,
  matchRepoPattern,
  signToken,
  verifySignedToken,
  type Actor,
  type AuthProvider,
  type ClassificationId,
  type ExternalIdentityLinkRecord,
  type ForkChildSummary,
  type GitHubCredentialProvider,
  type KovinConfig,
  type McpServerStatus,
  type MessageDispatchMode,
  type OptChatEntrySource,
  type OptChatMemorySnapshot,
  type OptChatSearchHit,
  type OptChatZoomResult,
  type SandboxProvider,
  type ScheduledJobRecord,
  type ScheduledJobRunRecord,
  type SessionEventRecord,
  type SessionHistorySummary,
  type SessionRecord,
  type SessionSearchHit,
  type SessionTranscriptResult,
  type SessionVisibility,
  type SideChatSnapshot,
  type ThinkingLevel,
  type TriggerAdapter,
  type TriggerSessionRequest,
  type UserImageAttachmentInput,
  type UserTextFileAttachmentInput,
} from "@kovin/core";
import {
  KovinHarnessRuntime,
  createKovinModels,
  listFeaturedProviders,
  loadMergedSkillBundleFromSandbox,
  resolveEffectiveThinkingLevel,
  resolveModelContextWindow,
  resolveSupportedThinkingLevels,
  validateModelSelection,
  type SubmitFileInput,
  type SubmitImageInput,
} from "@kovin/harness";
import { KovinOutboundProxy, KovinPreviewProxy } from "@kovin/proxy";
import { DockerSandboxProvider, LocalMockSandboxProvider } from "@kovin/sandbox-docker";
import { loadBuiltinSkills, serializeSkillCatalog, type SerializedSkillCatalog } from "@kovin/skills";
import {
  SlackSocketTriggerAdapter,
  type SlackLinkChallengeInput,
} from "@kovin/trigger-slack";
import { KovinOidcClient } from "./oidc.js";
import { KovinMcpManager } from "./mcp-manager.js";
import { KovinScheduler, computeNextCronRun, validateCronSchedule } from "./scheduler.js";
import {
  executeWebSearch,
  extractUrlsFromText,
  fetchWebPage,
  normalizeGroundedUrl,
  type DnsLookupFn,
  type WebFetchResponse,
  type WebSearchResponse,
} from "./web-tools.js";
import {
  discoverWorkspaceGitRepos,
  getWorkspaceFileDiff,
  inspectWorkspaceRepoChanges,
  normalizeSafeWorkspacePath,
  readSafeWorkspaceFile,
  type DiffScope,
  type WorkspaceChangesResult,
  type WorkspaceFileContentResult,
  type WorkspaceFileDiffResult,
  type WorkspaceFilesResult,
} from "./workspace-changes.js";

export class PolicyDeniedError extends Error {
  readonly statusCode = 403;
  constructor(message: string) {
    super(message);
    this.name = "PolicyDeniedError";
  }
}

export class NotFoundError extends Error {
  readonly statusCode = 404;
  constructor(message: string) {
    super(message);
    this.name = "NotFoundError";
  }
}

export class BadRequestError extends Error {
  readonly statusCode = 400;
  constructor(message: string) {
    super(message);
    this.name = "BadRequestError";
  }
}

export interface CreateScheduledJobInput {
  name: string;
  cronExpr: string;
  timezone?: string;
  enabled?: boolean;
  repo?: string;
  baseBranch?: string;
  visibility: SessionVisibility;
  classification: ClassificationId;
  provider?: string;
  modelId?: string;
  slackChannelId?: string;
  slackChannelName?: string;
  prompt: string;
}

export interface ScheduledJobWithRuns extends ScheduledJobRecord {
  recentRuns: ScheduledJobRunRecord[];
}

export interface CreateSessionInput {
  title?: string;
  repo?: string;
  baseBranch?: string;
  visibility: SessionVisibility;
  classification: ClassificationId;
  sandboxImage?: "base" | "browser";
  provider?: string;
  modelId?: string;
  thinkingLevel?: ThinkingLevel;
  initialPrompt?: string;
  images?: UserImageAttachmentInput[];
  files?: UserTextFileAttachmentInput[];
}

export interface ForkSessionInput {
  atEntryId?: number;
  title?: string;
  visibility?: SessionVisibility;
  provider?: string;
  modelId?: string;
  thinkingLevel?: ThinkingLevel;
  initialPrompt?: string;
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

export interface GitHubReposResult {
  repos: GitHubRepoOption[];
  configured: boolean;
  error?: string;
}

const GITHUB_REPO_CACHE_TTL_MS = 60_000;
const GITHUB_REPO_MAX_PAGES = 3;

function parseNextGitHubLink(linkHeader: string | null, expectedOrigin: string): string | undefined {
  if (!linkHeader) return undefined;
  for (const part of linkHeader.split(",")) {
    const match = part.match(/<([^>]+)>\s*;\s*rel="next"/i);
    if (!match) continue;
    try {
      const nextUrl = new URL(match[1]);
      if (nextUrl.origin === new URL(expectedOrigin).origin) {
        return nextUrl.toString();
      }
    } catch {
      return undefined;
    }
  }
  return undefined;
}

const MAX_USER_IMAGES_PER_MESSAGE = 4;
const MAX_USER_IMAGE_BYTES = 5 * 1024 * 1024; // 5 MB
const ALLOWED_USER_IMAGE_MIME_TO_EXT: Record<string, string> = {
  "image/png": ".png",
  "image/jpeg": ".jpg",
  "image/webp": ".webp",
  "image/gif": ".gif",
};

function deriveSessionTitle(input: CreateSessionInput): string {
  const explicit = input.title?.trim();
  if (explicit) return explicit;
  const prompt = input.initialPrompt?.trim();
  if (prompt) {
    const firstLine = prompt.split(/\r?\n/)[0].trim();
    return firstLine.length > 48 ? `${firstLine.slice(0, 48)}…` : firstLine;
  }
  if (input.images && input.images.length > 0) return "画像付きセッション";
  if (input.files && input.files.length > 0) {
    const first = input.files[0].name.trim();
    return first ? `${first} の確認` : "ファイル付きセッション";
  }
  if (input.repo?.trim()) return `${input.repo.trim()} セッション`;
  return "新しいセッション";
}

export interface KovinControlPlaneOptions {
  config?: KovinConfig;
  configPath?: string;
  models?: Models;
  sandboxProvider?: SandboxProvider;
  authProvider?: AuthProvider;
  oidcClient?: KovinOidcClient;
  credentialProvider?: GitHubCredentialProvider;
  useInMemoryDurableStorage?: boolean;
  startProxies?: boolean;
  upstreamGitOrigin?: string;
  upstreamApiOrigin?: string;
  upstreamUploadsOrigin?: string;
  /** Optional injectable fetch/DNS for host-side web_search & web_fetch tests */
  webFetchImpl?: typeof fetch;
  webDnsLookup?: DnsLookupFn;
  webEnv?: Record<string, string | undefined>;
  /** Optional injectable fetch/env for host-side MCP client tests */
  mcpFetchImpl?: typeof fetch;
  mcpEnv?: Record<string, string | undefined>;
  /** Start background cron scheduler loop (default true) */
  enableScheduler?: boolean;
}

const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024; // 25 MB

function inferArtifactMimeType(artifactPath: string): string {
  const ext = path.extname(artifactPath).toLowerCase();
  switch (ext) {
    case ".png":
      return "image/png";
    case ".jpg":
    case ".jpeg":
      return "image/jpeg";
    case ".gif":
      return "image/gif";
    case ".webp":
      return "image/webp";
    case ".svg":
      return "image/svg+xml";
    case ".mp4":
      return "video/mp4";
    case ".mov":
      return "video/quicktime";
    case ".webm":
      return "video/webm";
    case ".pdf":
      return "application/pdf";
    case ".md":
      return "text/markdown; charset=utf-8";
    case ".json":
      return "application/json; charset=utf-8";
    case ".txt":
    case ".log":
      return "text/plain; charset=utf-8";
    default:
      return "application/octet-stream";
  }
}

function resolveOrCreateSessionSecret(dataDir: string, envVarName: string): string {
  const fromEnv = process.env[envVarName]?.trim();
  if (fromEnv) return fromEnv;
  const keyFile = path.join(dataDir, "session-secret.key");
  if (fs.existsSync(keyFile)) {
    const existing = fs.readFileSync(keyFile, "utf8").trim();
    if (existing) return existing;
  }
  const generated = crypto.randomBytes(32).toString("hex");
  fs.writeFileSync(keyFile, generated, { encoding: "utf8", mode: 0o600 });
  return generated;
}

type SessionListener = (event: SessionEventRecord) => void;

export class KovinControlPlane {
  readonly config: KovinConfig;
  readonly dataDir: string;
  readonly store: KovinStore;
  readonly authProvider: AuthProvider;
  readonly oidcAuthProvider?: OidcSessionAuthProvider;
  readonly oidcClient?: KovinOidcClient;
  readonly policyEngine: PolicyEngine;
  readonly credentialProvider: GitHubCredentialProvider;
  readonly sandboxProvider: SandboxProvider;
  readonly outboundProxy: KovinOutboundProxy;
  readonly previewProxy: KovinPreviewProxy;
  readonly mcpManager: KovinMcpManager;
  readonly scheduler: KovinScheduler;
  readonly models: Models;
  readonly runtime: KovinHarnessRuntime;

  private readonly listeners = new Map<string, Set<SessionListener>>();
  private readonly sessionSearchUrls = new Map<string, Set<string>>();
  private readonly githubRepoCache = new Map<
    string,
    { repos: GitHubRepoOption[]; expiresAt: number }
  >();
  private readonly triggerAdapters: TriggerAdapter[] = [];
  private readonly pendingSlackLinks = new Map<
    string,
    { input: SlackLinkChallengeInput; exp: number }
  >();
  private readonly linkSigningSecret: string;
  private readonly shouldStartProxies: boolean;
  private readonly enableScheduler: boolean;
  private readonly autoConfigureSlack: boolean;
  private readonly upstreamApiOrigin: string;
  private readonly upstreamUploadsOrigin: string;
  private readonly webFetchImpl?: typeof fetch;
  private readonly webDnsLookup?: DnsLookupFn;
  private readonly webEnv?: Record<string, string | undefined>;
  private slackAdapter?: SlackSocketTriggerAdapter;
  private started = false;
  private slackConnected = false;

  constructor(options: KovinControlPlaneOptions = {}) {
    this.config = options.config ?? loadConfig(options.configPath);
    this.dataDir = path.resolve(this.config.server.dataDir);
    fs.mkdirSync(this.dataDir, { recursive: true });

    this.store = new KovinStore(path.join(this.dataDir, "kovin.sqlite"));

    let oidcSessionSecret: string | undefined;
    if (options.authProvider) {
      this.authProvider = options.authProvider;
      if (options.authProvider instanceof OidcSessionAuthProvider) {
        this.oidcAuthProvider = options.authProvider;
      }
      this.oidcClient = options.oidcClient;
    } else if (this.config.auth.provider === "oidc") {
      const oidcCfg = this.config.auth.oidc;
      const sessionSecret = resolveOrCreateSessionSecret(
        this.dataDir,
        oidcCfg.sessionSecretEnvVar,
      );
      oidcSessionSecret = sessionSecret;
      const clientId = process.env[oidcCfg.clientIdEnvVar]?.trim() ?? "";
      const clientSecret = process.env[oidcCfg.clientSecretEnvVar]?.trim();
      if (!clientId && !options.oidcClient) {
        throw new Error(
          `auth.provider is "oidc" but ${oidcCfg.clientIdEnvVar} is not set in environment or .env`,
        );
      }

      this.oidcAuthProvider = new OidcSessionAuthProvider({
        sessionSecret,
        sessionTtlHours: oidcCfg.sessionTtlHours,
      });
      this.authProvider = this.oidcAuthProvider;
      this.oidcClient =
        options.oidcClient ??
        new KovinOidcClient({
          issuerUrl: oidcCfg.issuerUrl,
          clientId,
          clientSecret,
          callbackUrl: oidcCfg.callbackUrl,
          scopes: oidcCfg.scopes,
          sessionSecret,
          providerLabel: oidcCfg.providerLabel,
          claimsMapping: {
            groupsClaim: oidcCfg.groupsClaim,
            employeeGroups: oidcCfg.employeeGroups,
            employeeEmailDomains: oidcCfg.employeeEmailDomains,
            adminEmails: oidcCfg.adminEmails,
            employeeClassification: oidcCfg.employeeClassification,
            partnerClassification: oidcCfg.partnerClassification,
          },
        });
    } else {
      this.authProvider = new DevPersonaAuthProvider(this.config.auth.devPersonas);
    }
    this.linkSigningSecret =
      oidcSessionSecret ??
      resolveOrCreateSessionSecret(this.dataDir, this.config.auth.oidc.sessionSecretEnvVar);
    this.policyEngine = new PolicyEngine({
      classifications: this.config.policy.classifications,
      allowedRepos: this.config.github.allowedRepos,
      protectedBranches: this.config.github.protectedBranches,
      allowedConnectDomains: this.config.proxy.allowedConnectDomains,
      writeScope: this.config.policy.writeScope,
    });
    this.credentialProvider =
      options.credentialProvider ??
      new EnvPatCredentialProvider(this.config.github.credentialEnvVars);

    const sandboxChoice =
      process.env.KOVIN_SANDBOX_PROVIDER === "mock"
        ? "mock"
        : process.env.KOVIN_SANDBOX_PROVIDER === "docker"
          ? "docker"
          : this.config.sandbox.provider;

    this.sandboxProvider =
      options.sandboxProvider ??
      (sandboxChoice === "mock"
        ? new LocalMockSandboxProvider({ rootDir: path.join(this.dataDir, "mock-sandboxes") })
        : new DockerSandboxProvider({
            baseImage: this.config.sandbox.baseImage,
            browserImage: this.config.sandbox.browserImage,
            networkName: this.config.sandbox.proxyNetworkName,
            memoryLimitMb: this.config.sandbox.memoryLimitMb,
            cpuCount: this.config.sandbox.cpuCount,
            idleTimeoutMinutes: this.config.sandbox.idleTimeoutMinutes,
          }));

    this.outboundProxy = new KovinOutboundProxy({
      credentialProvider: this.credentialProvider,
      upstreamGitOrigin: options.upstreamGitOrigin,
      upstreamApiOrigin: options.upstreamApiOrigin,
      onAudit: (audit) => {
        const record = this.store.recordAuditLog(audit);
        if (audit.sessionId) {
          const evt = this.store.appendEvent(audit.sessionId, "policy_audit", { audit: record });
          this.broadcast(audit.sessionId, evt);
        }
      },
      onPullRequestCreated: (pr) => {
        const record = this.store.recordPullRequest(pr);
        const evt = this.store.appendEvent(pr.sessionId, "pr", { pullRequest: record });
        this.broadcast(pr.sessionId, evt);
      },
    });

    this.previewProxy = new KovinPreviewProxy({
      requireAuth: this.authProvider.name === "oidc" && Boolean(oidcSessionSecret),
      sessionSecret: oidcSessionSecret,
      controlPlaneOrigin: `http://${this.config.server.host}:${this.config.server.port}`,
      resolveLiveRoute: (sessionId, containerPort) =>
        this.refreshPreviewRoute(sessionId, containerPort),
    });
    this.shouldStartProxies = options.startProxies ?? true;
    this.enableScheduler = options.enableScheduler ?? true;
    this.autoConfigureSlack = this.config.slack.mode !== "disabled";
    this.upstreamApiOrigin = (options.upstreamApiOrigin ?? "https://api.github.com").replace(/\/$/, "");
    this.upstreamUploadsOrigin = (
      options.upstreamUploadsOrigin ?? "https://uploads.github.com"
    ).replace(/\/$/, "");
    this.webFetchImpl = options.webFetchImpl;
    this.webDnsLookup = options.webDnsLookup;
    this.webEnv = options.webEnv;

    this.mcpManager = new KovinMcpManager({
      servers: this.config.mcpServers,
      env: options.mcpEnv,
      fetchImpl: options.mcpFetchImpl,
    });

    this.scheduler = new KovinScheduler({
      store: this.store,
      onTrigger: async (job) => {
        try {
          await this.executeScheduledJob(job, "schedule");
        } catch (err) {
          console.error(`[kovin:scheduler] Job "${job.name}" (${job.id}) failed:`, err);
        }
      },
    });

    this.models =
      options.models ?? createKovinModels({ dataDir: this.dataDir }).models;

    this.runtime = new KovinHarnessRuntime({
      dataDir: this.dataDir,
      useInMemoryDurableStorage: options.useInMemoryDurableStorage,
      models: this.models,
      store: this.store,
      sandboxProvider: this.sandboxProvider,
      subagentProvider: this.config.llm.subagentProvider,
      subagentModel: this.config.llm.subagentModel,
      resolveAllowedRepos: () => this.policyEngine.getAllowedRepos(),
      resolveAllowedConnectDomains: () => this.config.proxy.allowedConnectDomains,
      resolveSandboxId: async (sessionId) => this.ensureSandboxForSession(sessionId),
      exposePreview: async (sessionId, port, label) => this.exposePreview(sessionId, port, label),
      uploadGitHubAttachment: async (sessionId, params) =>
        this.uploadGitHubAttachment(sessionId, params),
      webSearch: this.config.web.enabled
        ? (sessionId, params) => this.webSearch(sessionId, params)
        : undefined,
      webFetch: this.config.web.enabled
        ? (sessionId, params) => this.webFetch(sessionId, params)
        : undefined,
      resolveMcpToolsForSession: (session) =>
        this.mcpManager.getToolsForClassification(session.classification),
      callMcpTool: (sessionId, params) => this.callMcpTool(sessionId, params),
      listPastSessions: (sessionId, params) => this.listPastSessionsForSession(sessionId, params),
      readSessionTranscript: (sessionId, params) =>
        this.readSessionTranscriptForSession(sessionId, params),
      searchPastSessions: (sessionId, params) => this.searchPastSessionsForSession(sessionId, params),
      summarizeOptChatPair: async ({ level, startSeq, endSeq, leftSummary, rightSummary }) => {
        const providerId = this.config.llm.subagentProvider || this.config.llm.defaultProvider;
        const modelId = this.config.llm.subagentModel || this.config.llm.defaultModel;
        // Never consume scripted test responses from faux providers
        if (!providerId || providerId.toLowerCase().startsWith("faux")) {
          return "";
        }
        const model = this.models.getModel(providerId, modelId);
        if (!model) return "";
        const auth = await this.models.checkAuth(providerId).catch(() => undefined);
        if (!auth) return "";
        const reply = await this.models.completeSimple(
          model,
          {
            systemPrompt:
              "You summarize two adjacent conversation memory blocks into ONE dense, factual line (<= 220 chars, in the user's language) preserving file paths, repo names, decisions, errors, and identifiers so an AI agent knows whether to zoom in later. Output ONLY the summary line.",
            messages: [
              {
                role: "user",
                content: `Combine memory blocks for #${startSeq}-${endSeq} (tree level ${level}):\n[Left]\n${leftSummary}\n\n[Right]\n${rightSummary}`,
                timestamp: Date.now(),
              },
            ],
          },
          { maxTokens: 160 },
        );
        if (reply.stopReason === "error") return "";
        return contentText(reply.content).replace(/\s+/g, " ").trim().slice(0, 260);
      },
      onEvent: (evt) => {
        this.broadcast(evt.sessionId, evt);
      },
    });
  }

  async start(): Promise<void> {
    if (this.started) return;
    if (this.shouldStartProxies) {
      await this.outboundProxy.start(this.config.proxy.port, this.config.proxy.host);
      await this.previewProxy.start(this.config.preview.port, "127.0.0.1");
    }
    if (this.sandboxProvider instanceof DockerSandboxProvider) {
      this.sandboxProvider.startIdleReaper();
    }
    // Connect configured host-side MCP servers (never blocks startup on individual server errors)
    await this.mcpManager.start();
    if (this.enableScheduler) {
      this.scheduler.start();
    }
    // Backfill historical usage records from durable SQLite for pre-existing sessions (idempotent)
    this.runtime.backfillUsageFromDurableStorage();
    // Re-register proxy policies & active previews for active (non-archived) sessions after restart
    for (const session of this.store.listSessions()) {
      if (session.status === "closed") {
        // Keep archived sessions disconnected from OutboundProxy until unarchived/resumed
        continue;
      }
      await this.ensureProxyRegistered(session);
      if (session.sandboxId) {
        const activePreviews = this.store.listPreviews(session.id).filter((p) => p.active);
        if (activePreviews.length > 0) {
          try {
            const status = await this.sandboxProvider.getStatus(session.sandboxId);
            if (status === "running") {
              for (const prv of activePreviews) {
                try {
                  const target = await this.sandboxProvider.getPreviewTarget(session.sandboxId, prv.port);
                  const url = this.previewProxy.registerPreview({
                    sessionId: session.id,
                    containerPort: prv.port,
                    targetHost: target.host,
                    targetPort: target.port,
                  });
                  if (url !== prv.url) {
                    this.store.upsertPreview({
                      sessionId: session.id,
                      port: prv.port,
                      url,
                      label: prv.label,
                      active: true,
                    });
                  }
                } catch {
                  // Ignore stale ports that are no longer published
                }
              }
            } else if (status === "paused") {
              // Keep paused preview routes registered so opening them auto-unpauses the container
              for (const prv of activePreviews) {
                const url = this.previewProxy.registerPreview({
                  sessionId: session.id,
                  containerPort: prv.port,
                  targetHost: "127.0.0.1",
                  targetPort: 0,
                });
                if (url !== prv.url) {
                  this.store.upsertPreview({
                    sessionId: session.id,
                    port: prv.port,
                    url,
                    label: prv.label,
                    active: true,
                  });
                }
              }
            }
          } catch {
            // Ignore unreachable containers during startup
          }
        }
      }
    }
    // Auto-wire Slack Socket Mode adapter when tokens are configured
    if (this.autoConfigureSlack && !this.triggerAdapters.some((a) => a.name === "slack")) {
      const botToken = process.env[this.config.slack.botTokenEnvVar]?.trim();
      const appToken = process.env[this.config.slack.appTokenEnvVar]?.trim();
      if (botToken && appToken) {
        const defaultOwnerId = this.config.auth.devPersonas[0]?.id ?? "user-me";
        const webUiBaseUrl = `http://${this.config.server.host}:${this.config.server.port}`;
        this.registerTriggerAdapter(
          new SlackSocketTriggerAdapter({
            botToken,
            appToken,
            store: this.store,
            webUiBaseUrl,
            dmSingleSession: this.config.slack.dmSingleSession,
            requireAccountLink: this.isSlackAccountLinkRequired(),
            resolveLinkedActor: (slackUserId) => this.resolveLinkedSlackActor(slackUserId),
            createLinkChallenge: async (input) => this.createSlackLinkChallenge(input),
            classifierConfig: {
              employeeEmailDomains: this.config.slack.employeeEmailDomains,
              partnerUserIds: this.config.slack.partnerUserIds,
              employeeClassification: this.config.slack.employeeClassification,
              partnerClassification: this.config.slack.partnerClassification,
              failClosedToPartner: this.config.slack.failClosedToPartner,
            },
            getClassificationLabel: (c) => this.policyEngine.getClassification(c)?.label ?? c,
            readArtifactBuffer: async (sessionId, artifactPath) => {
              const session = this.store.getSession(sessionId);
              if (!session?.sandboxId) {
                throw new Error("Sandbox not initialized for session");
              }
              return this.sandboxProvider.readArtifactBuffer(session.sandboxId, artifactPath);
            },
            resolveActorForSlack: ({ slackUserId, slackUserName, classification, isDm }) => {
              const isEmployee = classification === this.config.slack.employeeClassification;
              const classifications = isEmployee
                ? [this.config.slack.partnerClassification, this.config.slack.employeeClassification]
                : [classification];
              return {
                // Map DM sessions to the local primary actor so the user can view their own DM sessions in the Web UI
                id: isDm ? defaultOwnerId : `slack:${slackUserId}`,
                name: `${slackUserName} (Slack)`,
                role: isEmployee ? "employee" : "partner",
                classifications,
              };
            },
          }),
        );
      } else if (this.config.slack.mode === "enabled") {
        throw new Error(
          `slack.mode is "enabled" but ${this.config.slack.botTokenEnvVar} / ${this.config.slack.appTokenEnvVar} are not set.`,
        );
      }
    }

    for (const adapter of this.triggerAdapters) {
      await adapter.start({
        createSession: (req) => this.createSessionFromTrigger(req),
        getOrCreateOptChatSession: (actor, opts) => this.getOrCreateOptChatSession(actor, opts),
        sendMessage: (sid, actor, content, images, opts) =>
          this.sendMessage(actor, sid, content, { images, source: opts?.source }).then(() => {}),
        respondToUiAction: (sid, actor, input) =>
          this.respondToUiAction(actor, sid, input).then((res) => ({
            alreadyAnswered: res.alreadyAnswered,
          })),
      });
      if (adapter.name === "slack") {
        this.slackConnected = true;
      }
    }
    this.started = true;
  }

  async stop(): Promise<void> {
    for (const adapter of this.triggerAdapters) {
      await adapter.stop();
    }
    if (this.sandboxProvider instanceof DockerSandboxProvider) {
      this.sandboxProvider.stopIdleReaper();
    }
    this.scheduler.stop();
    await this.mcpManager.stop();
    await this.runtime.closeAll();
    if (this.shouldStartProxies) {
      await this.outboundProxy.stop();
      await this.previewProxy.stop();
    }
    this.store.close();
    this.started = false;
  }

  registerTriggerAdapter(adapter: TriggerAdapter): void {
    this.triggerAdapters.push(adapter);
    if (adapter instanceof SlackSocketTriggerAdapter) {
      this.slackAdapter = adapter;
    }
  }

  isSlackAccountLinkRequired(): boolean {
    const mode = this.config.slack.requireAccountLink;
    if (mode === "always") return true;
    if (mode === "never") return false;
    return this.authProvider.name === "oidc";
  }

  resolveLinkedSlackActor(slackUserId: string): Actor | undefined {
    const link = this.store.getIdentityLink("slack", slackUserId);
    if (!link) return undefined;
    return {
      id: link.actorId,
      name: link.actorName,
      role: link.actorRole,
      classifications: link.classifications,
    };
  }

  createSlackLinkChallenge(input: SlackLinkChallengeInput): {
    linkUrl: string;
    token: string;
    expiresMinutes: number;
  } {
    const now = Date.now();
    for (const [k, v] of this.pendingSlackLinks.entries()) {
      if (now > v.exp) this.pendingSlackLinks.delete(k);
    }
    const expiresMinutes = 10;
    const exp = now + expiresMinutes * 60_000;
    const nonce = crypto.randomBytes(16).toString("base64url");
    this.pendingSlackLinks.set(nonce, { input, exp });
    const token = signToken(
      {
        kind: "slack_link",
        nonce,
        slackUserId: input.slackUserId,
        slackUserName: input.slackUserName,
        exp,
      },
      this.linkSigningSecret,
    );
    const base = `http://${this.config.server.host}:${this.config.server.port}`;
    return {
      linkUrl: `${base}/auth/link-slack?token=${encodeURIComponent(token)}`,
      token,
      expiresMinutes,
    };
  }

  inspectSlackLinkToken(token: string):
    | {
        nonce: string;
        slackUserId: string;
        slackUserName: string;
        prompt: string;
        isDm: boolean;
      }
    | undefined {
    const payload = verifySignedToken<{
      kind?: string;
      nonce?: string;
      slackUserId?: string;
      slackUserName?: string;
      exp?: number;
    }>(token, this.linkSigningSecret);
    if (
      !payload ||
      payload.kind !== "slack_link" ||
      !payload.nonce ||
      typeof payload.exp !== "number" ||
      Date.now() > payload.exp
    ) {
      return undefined;
    }
    const pending = this.pendingSlackLinks.get(payload.nonce);
    if (!pending || Date.now() > pending.exp) {
      this.pendingSlackLinks.delete(payload.nonce);
      return undefined;
    }
    return {
      nonce: payload.nonce,
      slackUserId: pending.input.slackUserId,
      slackUserName: pending.input.slackUserName,
      prompt: pending.input.prompt,
      isDm: pending.input.isDm,
    };
  }

  async completeSlackLink(
    actor: Actor,
    email: string | undefined,
    token: string,
  ): Promise<{ link: ExternalIdentityLinkRecord; sessionId?: string }> {
    const inspected = this.inspectSlackLinkToken(token);
    if (!inspected) {
      throw new PolicyDeniedError("Slack 連携リンクが無効か、有効期限が切れています。Slack からもう一度メンションしてください。");
    }
    const pending = this.pendingSlackLinks.get(inspected.nonce)!;
    // Consume strictly single-use nonce before any side effects
    this.pendingSlackLinks.delete(inspected.nonce);

    const link = this.store.upsertIdentityLink({
      provider: "slack",
      externalUserId: pending.input.slackUserId,
      externalUserName: pending.input.slackUserName,
      actorId: actor.id,
      actorName: actor.name,
      actorRole: actor.role,
      classifications: actor.classifications,
      email,
    });

    this.store.recordAuditLog({
      actorId: actor.id,
      action: "auth.slack_link",
      target: `slack:${pending.input.slackUserId} (${pending.input.slackUserName})`,
      allowed: true,
      reason: `Linked Slack user to ${actor.name} (${actor.role}) [${actor.classifications.join(", ")}]`,
    });

    let sessionId: string | undefined;
    if (this.slackAdapter) {
      try {
        await this.slackAdapter.postThreadMessage(
          pending.input.channelId,
          pending.input.threadTs,
          `✅ *${actor.name}* との SSO アカウント連携が完了しました！最初の指示を開始します…`,
        );
        const resumed = await this.slackAdapter.handleSlackEvent(pending.input.rawEvent, {
          skipDedup: true,
        });
        sessionId = resumed.sessionId;
      } catch (err) {
        console.error("[kovin:slack] Failed to resume pending event after account link:", err);
      }
    }

    return { link, sessionId };
  }

  unlinkExternalIdentity(actor: Actor, provider: string): number {
    const removed = this.store.deleteIdentityLinksByActor(actor.id, provider);
    this.store.recordAuditLog({
      actorId: actor.id,
      action: `auth.${provider}_unlink`,
      target: actor.id,
      allowed: true,
      reason: `Removed ${removed} ${provider} identity link(s)`,
    });
    return removed;
  }

  subscribe(sessionId: string, listener: SessionListener): () => void {
    let set = this.listeners.get(sessionId);
    if (!set) {
      set = new Set();
      this.listeners.set(sessionId, set);
    }
    set.add(listener);
    return () => {
      set?.delete(listener);
      if (set && set.size === 0) {
        this.listeners.delete(sessionId);
      }
    };
  }

  private broadcast(sessionId: string, event: SessionEventRecord): void {
    const set = this.listeners.get(sessionId);
    if (set) {
      for (const listener of set) {
        try {
          listener(event);
        } catch {
          // ignore failing SSE subscriber
        }
      }
    }
    for (const adapter of this.triggerAdapters) {
      void adapter.onSessionEvent?.(sessionId, event);
    }
  }

  private registerProxyPolicyByHash(session: SessionRecord, tokenHash: string): void {
    const policy = this.policyEngine.resolveProxyPolicy(session, tokenHash);
    this.outboundProxy.registerSession(policy);
  }

  /**
   * Generate a fresh single-session proxy token, persist ONLY its SHA-256 hash to SQLite,
   * register the hash in OutboundProxy, and return the raw token solely for container creation.
   */
  private mintAndRegisterProxyToken(session: SessionRecord): string {
    const rawToken = crypto.randomBytes(20).toString("hex");
    const tokenHash = hashProxyToken(rawToken);
    this.store.setSessionProxyTokenHash(session.id, tokenHash);
    this.registerProxyPolicyByHash(session, tokenHash);
    return rawToken;
  }

  /**
   * Ensure an existing session's persisted SHA-256 proxy token hash is registered in OutboundProxy.
   * For pre-migration containers lacking a persisted hash, recovers the container's token once via
   * `sandboxProvider.getProxyToken`, immediately hashes it, persists ONLY the hash, and discards raw token.
   */
  private async ensureProxyRegistered(session: SessionRecord): Promise<boolean> {
    let tokenHash = this.store.getSessionProxyTokenHash(session.id);
    if (!tokenHash && session.sandboxId && this.sandboxProvider.getProxyToken) {
      try {
        const recovered = await this.sandboxProvider.getProxyToken(session.sandboxId);
        if (recovered) {
          tokenHash = hashProxyToken(recovered);
          this.store.setSessionProxyTokenHash(session.id, tokenHash);
        }
      } catch {
        // Ignore unreachable containers
      }
    }
    if (!tokenHash) return false;
    this.registerProxyPolicyByHash(session, tokenHash);
    return true;
  }

  private getProxyUrls(): { proxyBaseUrl: string; connectProxyUrl: string } {
    const addr = this.outboundProxy.getAddress();
    const port = addr.port || this.config.proxy.port;
    const host =
      this.sandboxProvider.name === "docker"
        ? this.config.proxy.sandboxReachableHost
        : "127.0.0.1";
    const base = `http://${host}:${port}`;
    return { proxyBaseUrl: base, connectProxyUrl: base };
  }

  private async ensureSandboxForSession(sessionId: string): Promise<string> {
    const session = this.store.getSession(sessionId);
    if (!session) throw new NotFoundError(`Session ${sessionId} not found`);

    if (session.sandboxId) {
      const status = await this.sandboxProvider.getStatus(session.sandboxId);
      if (status === "running") {
        await this.ensureProxyRegistered(session);
        return session.sandboxId;
      }
      if (status === "paused" || status === "stopped") {
        try {
          await this.sandboxProvider.resume(session.sandboxId);
          await this.ensureProxyRegistered(session);
          this.store.updateSession(sessionId, { sandboxStatus: "running" });
          return session.sandboxId;
        } catch {
          // recreate below if container was removed externally
        }
      }
    }

    this.store.updateSession(sessionId, { sandboxStatus: "creating" });
    const rawToken = this.mintAndRegisterProxyToken(session);
    const { proxyBaseUrl, connectProxyUrl } = this.getProxyUrls();
    const handle = await this.sandboxProvider.create({
      sessionId: session.id,
      repo: session.repo,
      baseBranch: session.baseBranch,
      imageVariant: session.sandboxImage,
      proxyBaseUrl,
      connectProxyUrl,
      sessionProxyToken: rawToken,
    });
    this.store.updateSession(sessionId, {
      sandboxId: handle.id,
      sandboxStatus: handle.status,
    });
    return handle.id;
  }

  private async exposePreview(
    sessionId: string,
    port: number,
    label: string,
  ): Promise<{ url: string }> {
    const sandboxId = await this.ensureSandboxForSession(sessionId);
    const target = await this.sandboxProvider.getPreviewTarget(sandboxId, port);
    const url = this.previewProxy.registerPreview({
      sessionId,
      containerPort: port,
      targetHost: target.host,
      targetPort: target.port,
    });
    const preview = this.store.upsertPreview({
      sessionId,
      port,
      url,
      label,
      active: true,
    });
    const evt = this.store.appendEvent(sessionId, "preview", { preview });
    this.broadcast(sessionId, evt);
    return { url };
  }

  /**
   * Ensure a sandbox is running (auto-unpausing if frozen) and refresh its live preview host port.
   */
  async refreshPreviewRoute(sessionId: string, port: number) {
    const session = this.store.getSession(sessionId);
    if (!session?.sandboxId) return undefined;
    const statusBefore = await this.sandboxProvider.getStatus(session.sandboxId);
    const target = await this.sandboxProvider.getPreviewTarget(session.sandboxId, port);
    if (statusBefore !== "running") {
      this.store.updateSession(sessionId, { sandboxStatus: "running" });
    }
    const route = {
      sessionId,
      containerPort: port,
      targetHost: target.host,
      targetPort: target.port,
    };
    const url = this.previewProxy.registerPreview(route);
    const existingPreview = this.store.listPreviews(sessionId).find((p) => p.port === port && p.active);
    if (existingPreview && url !== existingPreview.url) {
      this.store.upsertPreview({
        sessionId,
        port,
        url,
        label: existingPreview.label,
        active: true,
      });
    }
    return route;
  }

  /**
   * Authorize an actor to open a session's workspace preview and mint a short-lived
   * signed grant redirect URL when OIDC preview protection is enabled.
   */
  async createPreviewLaunchUrl(
    actor: Actor,
    sessionId: string,
    port: number,
    returnPath?: string,
  ): Promise<string> {
    const session = this.requireViewAccess(actor, sessionId);
    const existingPreview = this.store.listPreviews(sessionId).find((p) => p.port === port && p.active);

    if (session.sandboxId && existingPreview) {
      await this.refreshPreviewRoute(sessionId, port);
    } else if (!this.previewProxy.getRoute(sessionId, port)) {
      throw new NotFoundError(`No active preview on port ${port} for session ${sessionId}`);
    }

    return this.previewProxy.createAuthRedirectUrl({
      sessionId,
      containerPort: port,
      actorId: actor.id,
      returnPath,
    });
  }

  isSlackConnected(): boolean {
    return this.slackConnected;
  }

  async listSlackChannels(options?: { refresh?: boolean }) {
    if (!this.slackAdapter) {
      return { connected: false, channels: [] };
    }
    const res = await this.slackAdapter.listChannels(options);
    return {
      connected: true,
      channels: res.channels,
      error: res.error,
    };
  }

  async getMeta(actor: Actor) {
    const actors = await this.authProvider.listActors();
    const providers = await listFeaturedProviders(this.models, { onlyConfigured: true });
    const skills = loadBuiltinSkills();

    // Ensure defaultLlm exposed to UI resolves to an actually usable provider/model when possible
    let defaultProvider = this.config.llm.defaultProvider;
    let defaultModelId = this.config.llm.defaultModel;
    const configuredDefaultProvider = providers.find((p) => p.id === defaultProvider);
    if (configuredDefaultProvider) {
      if (!configuredDefaultProvider.models.some((m) => m.id === defaultModelId)) {
        defaultModelId = configuredDefaultProvider.models[0]?.id ?? defaultModelId;
      }
    } else if (providers.length > 0) {
      defaultProvider = providers[0].id;
      defaultModelId = providers[0].models[0]?.id ?? defaultModelId;
    }

    return {
      actor,
      actors,
      authProvider: this.authProvider.name,
      sandboxProvider: this.sandboxProvider.name,
      slackConnected: this.slackConnected,
      slackDmSingleSession: this.config.slack.dmSingleSession,
      optChatSessionId: this.store.findOptChatSessionForOwner(actor.id)?.id,
      writeScope: this.config.policy.writeScope,
      classifications: this.policyEngine.listClassifications(),
      allowedRepos: this.policyEngine.getAllowedRepos(),
      protectedBranches: this.config.github.protectedBranches,
      allowedConnectDomains: this.config.proxy.allowedConnectDomains,
      defaultLlm: {
        provider: defaultProvider,
        modelId: defaultModelId,
        defaultThinkingLevel:
          resolveEffectiveThinkingLevel(
            this.models,
            defaultProvider,
            defaultModelId,
            this.config.llm.defaultThinkingLevel,
          ) ?? this.config.llm.defaultThinkingLevel,
        subagentProvider: this.config.llm.subagentProvider,
        subagentModel: this.config.llm.subagentModel,
      },
      providers,
      skills: serializeSkillCatalog(skills),
      mcpServers: this.mcpManager.listStatusesForActor(actor),
    };
  }

  /**
   * Return the merged skill catalog for a specific session (built-in pstack skills
   * merged with repository `.kovin/`, `.agents/skills/`, `.claude/skills/`, and `AGENTS.md`
   * when the session's sandbox is currently running). Does not wake paused sandboxes.
   */
  async getSessionSkills(
    actor: Actor,
    sessionId: string,
  ): Promise<{ sessionId: string; repoLoaded: boolean; skills: SerializedSkillCatalog }> {
    const session = this.requireViewAccess(actor, sessionId);
    const builtin = loadBuiltinSkills();
    if (!session.sandboxId) {
      return {
        sessionId: session.id,
        repoLoaded: false,
        skills: serializeSkillCatalog(builtin),
      };
    }
    const status = await this.sandboxProvider.getStatus(session.sandboxId);
    if (status !== "running") {
      return {
        sessionId: session.id,
        repoLoaded: false,
        skills: serializeSkillCatalog(builtin),
      };
    }
    const merged = await loadMergedSkillBundleFromSandbox(
      this.sandboxProvider,
      session.sandboxId,
      builtin,
    );
    return {
      sessionId: session.id,
      repoLoaded: true,
      skills: serializeSkillCatalog(merged),
    };
  }

  listMcpServers(actor: Actor): McpServerStatus[] {
    return this.mcpManager.listStatusesForActor(actor);
  }

  async refreshMcpServers(actor: Actor): Promise<McpServerStatus[]> {
    await this.mcpManager.refreshAll();
    const statuses = this.mcpManager.listStatusesForActor(actor);
    this.store.recordAuditLog({
      actorId: actor.id,
      action: "mcp.refresh",
      target: `${statuses.filter((s) => s.status === "connected").length}/${statuses.length} connected`,
      allowed: true,
    });
    return statuses;
  }

  private resolveAuthorizedClassification(actor: Actor, requested?: string): string {
    const cls =
      requested?.trim() ||
      actor.classifications[actor.classifications.length - 1] ||
      "partner";
    if (!this.policyEngine.getClassification(cls)) {
      throw new PolicyDeniedError(`Unknown classification "${cls}".`);
    }
    if (!this.policyEngine.actorHasClassification(actor, cls)) {
      throw new PolicyDeniedError(
        `Actor "${actor.name}" (${actor.role}) is not authorized for classification "${cls}".`,
      );
    }
    return cls;
  }

  /**
   * Fetch accessible GitHub repositories from the host Control Plane using the scope's PAT,
   * filtered by `github.allowedRepos` policy and cached briefly by SHA-256 token hash.
   */
  async listGitHubRepos(
    actor: Actor,
    options: {
      visibility?: SessionVisibility;
      classification?: string;
      refresh?: boolean;
    } = {},
  ): Promise<GitHubReposResult> {
    const visibility: SessionVisibility = options.visibility === "personal" ? "personal" : "team";
    const classification = this.resolveAuthorizedClassification(actor, options.classification);

    const token = await this.credentialProvider.getToken({
      visibility,
      classification,
      actorId: actor.id,
    });
    if (!token) {
      return { repos: [], configured: false };
    }

    const cacheKey = hashProxyToken(token);
    const now = Date.now();
    if (!options.refresh) {
      const cached = this.githubRepoCache.get(cacheKey);
      if (cached && cached.expiresAt > now) {
        return { repos: cached.repos, configured: true };
      }
    }

    try {
      const collected: GitHubRepoOption[] = [];
      const seen = new Set<string>();
      let nextUrl: string | undefined =
        `${this.upstreamApiOrigin}/user/repos?per_page=100&sort=pushed&direction=desc&affiliation=owner,collaborator,organization_member`;

      for (let page = 0; page < GITHUB_REPO_MAX_PAGES && nextUrl; page++) {
        const res = await fetch(nextUrl, {
          headers: {
            authorization: `Bearer ${token}`,
            accept: "application/vnd.github+json",
            "user-agent": "kovin-control-plane/0.1",
            "x-github-api-version": "2022-11-28",
          },
          signal: AbortSignal.timeout(10_000),
        });
        if (!res.ok) {
          const text = (await res.text()).slice(0, 200);
          return {
            repos: [],
            configured: true,
            error: `GitHub API HTTP ${res.status}${text ? `: ${text}` : ""}`,
          };
        }
        const rawList = (await res.json()) as Array<{
          full_name?: string;
          name?: string;
          owner?: { login?: string };
          default_branch?: string;
          private?: boolean;
          archived?: boolean;
          description?: string | null;
          pushed_at?: string | null;
          updated_at?: string | null;
        }>;
        if (!Array.isArray(rawList)) break;

        for (const item of rawList) {
          const fullName = item.full_name?.trim();
          if (!fullName || seen.has(fullName.toLowerCase())) continue;
          if (!this.policyEngine.isRepoAllowed(fullName)) continue;
          seen.add(fullName.toLowerCase());
          const [ownerPart, namePart] = fullName.split("/");
          collected.push({
            fullName,
            owner: item.owner?.login?.trim() || ownerPart || "",
            name: item.name?.trim() || namePart || fullName,
            defaultBranch: item.default_branch?.trim() || "main",
            private: Boolean(item.private),
            archived: Boolean(item.archived),
            description: item.description?.trim() || undefined,
            updatedAt: item.pushed_at ?? item.updated_at ?? undefined,
          });
        }

        nextUrl = parseNextGitHubLink(res.headers.get("link"), this.upstreamApiOrigin);
      }

      // Active repos first (most recently pushed), archived repos at the bottom
      collected.sort((a, b) => {
        if (a.archived !== b.archived) return a.archived ? 1 : -1;
        return (b.updatedAt ?? "").localeCompare(a.updatedAt ?? "");
      });

      this.githubRepoCache.set(cacheKey, {
        repos: collected,
        expiresAt: now + GITHUB_REPO_CACHE_TTL_MS,
      });
      return { repos: collected, configured: true };
    } catch (err) {
      return {
        repos: [],
        configured: true,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  /**
   * List branch names for a policy-permitted repository using the scope's host-side PAT.
   */
  async listGitHubBranches(
    actor: Actor,
    repoSlug: string,
    options: {
      visibility?: SessionVisibility;
      classification?: string;
    } = {},
  ): Promise<{ branches: string[]; error?: string }> {
    const cleanRepo = repoSlug.trim();
    if (!isValidRepoSlug(cleanRepo) || !this.policyEngine.isRepoAllowed(cleanRepo)) {
      throw new PolicyDeniedError(
        `Repository "${repoSlug}" is not permitted by github.allowedRepos policy.`,
      );
    }

    const visibility: SessionVisibility = options.visibility === "personal" ? "personal" : "team";
    const classification = this.resolveAuthorizedClassification(actor, options.classification);
    const token = await this.credentialProvider.getToken({
      visibility,
      classification,
      actorId: actor.id,
    });
    if (!token) {
      return { branches: [] };
    }

    try {
      const [owner, repo] = cleanRepo.split("/");
      const res = await fetch(
        `${this.upstreamApiOrigin}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/branches?per_page=100`,
        {
          headers: {
            authorization: `Bearer ${token}`,
            accept: "application/vnd.github+json",
            "user-agent": "kovin-control-plane/0.1",
            "x-github-api-version": "2022-11-28",
          },
          signal: AbortSignal.timeout(10_000),
        },
      );
      if (!res.ok) {
        return { branches: [], error: `GitHub API HTTP ${res.status}` };
      }
      const data = (await res.json()) as Array<{ name?: string }>;
      const branches = Array.isArray(data)
        ? data.map((b) => b.name?.trim()).filter((n): n is string => Boolean(n))
        : [];
      return { branches };
    } catch (err) {
      return {
        branches: [],
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  listVisibleSessions(actor: Actor): SessionRecord[] {
    return this.store
      .listSessions()
      .filter((s) => this.policyEngine.canViewSession(actor, s));
  }

  listVisibleSessionsWithUsage(actor: Actor) {
    const sessions = this.listVisibleSessions(actor);
    const usageBySession = this.store.getUsageBySessionIds(sessions.map((s) => s.id));
    return { sessions, usageBySession };
  }

  getUsageAnalytics(actor: Actor, days = 14) {
    const visibleIds = this.listVisibleSessions(actor).map((s) => s.id);
    return this.store.getUsageAnalytics(visibleIds, days);
  }

  private requireViewAccess(actor: Actor, sessionId: string): SessionRecord {
    const session = this.store.getSession(sessionId);
    if (!session) throw new NotFoundError(`Session ${sessionId} not found`);
    if (!this.policyEngine.canViewSession(actor, session)) {
      this.store.recordAuditLog({
        sessionId,
        actorId: actor.id,
        action: "session.view",
        target: `${session.visibility}:${session.classification}:${session.repo}`,
        allowed: false,
        reason: `Actor "${actor.name}" lacks permission to view session "${sessionId}".`,
      });
      throw new PolicyDeniedError(
        `Access denied: "${actor.name}" cannot view this ${session.visibility} (${session.classification}) session.`,
      );
    }
    return session;
  }

  private requireManageAccess(actor: Actor, sessionId: string): SessionRecord {
    const session = this.requireViewAccess(actor, sessionId);
    if (session.ownerId !== actor.id && actor.role !== "admin") {
      this.store.recordAuditLog({
        sessionId,
        actorId: actor.id,
        action: "session.manage",
        target: sessionId,
        allowed: false,
        reason: `Only session owner or admin may archive/delete session "${sessionId}".`,
      });
      throw new PolicyDeniedError(
        `Access denied: only the session owner or an admin can archive or delete this session.`,
      );
    }
    return session;
  }

  private async persistUserImages(
    sandboxId: string,
    rawImages?: UserImageAttachmentInput[],
  ): Promise<SubmitImageInput[]> {
    if (!rawImages || rawImages.length === 0) return [];
    if (rawImages.length > MAX_USER_IMAGES_PER_MESSAGE) {
      throw new Error(`Too many images attached (max ${MAX_USER_IMAGES_PER_MESSAGE} per message).`);
    }
    const saved: SubmitImageInput[] = [];
    for (let i = 0; i < rawImages.length; i++) {
      const img = rawImages[i];
      const mimeType = img.mimeType.trim().toLowerCase();
      const ext = ALLOWED_USER_IMAGE_MIME_TO_EXT[mimeType];
      if (!ext) {
        throw new Error(
          `Unsupported image MIME type "${img.mimeType}". Supported: PNG, JPEG, WebP, GIF.`,
        );
      }
      const cleanBase64 = img.dataBase64.replace(/^data:[^;]+;base64,/, "").trim();
      const buf = Buffer.from(cleanBase64, "base64");
      if (buf.length === 0) {
        throw new Error(`Attached image #${i + 1} is empty.`);
      }
      if (buf.length > MAX_USER_IMAGE_BYTES) {
        throw new Error(
          `Attached image "${img.name ?? `#${i + 1}`}" exceeds the 5 MB limit (${buf.length} bytes).`,
        );
      }
      const id = `${Date.now()}-${crypto.randomBytes(4).toString("hex")}`;
      const relPath = `uploads/${id}${ext}`;
      let savedPath = `artifacts/${relPath}`;
      if (this.sandboxProvider.writeArtifactBuffer) {
        const res = await this.sandboxProvider.writeArtifactBuffer(sandboxId, relPath, buf);
        savedPath = res.path;
      } else {
        await this.sandboxProvider.writeArtifact(sandboxId, relPath, buf.toString("binary"));
      }
      saved.push({
        path: savedPath,
        name: img.name?.trim() || `image-${i + 1}${ext}`,
        mimeType,
        sizeBytes: buf.length,
        dataBase64: buf.toString("base64"),
      });
    }
    return saved;
  }

  private async persistUserFiles(
    sandboxId: string,
    rawFiles?: UserTextFileAttachmentInput[],
  ): Promise<SubmitFileInput[]> {
    if (!rawFiles || rawFiles.length === 0) return [];
    const MAX_USER_FILES_PER_MESSAGE = 4;
    const MAX_USER_TEXT_FILE_BYTES = 200 * 1024;
    if (rawFiles.length > MAX_USER_FILES_PER_MESSAGE) {
      throw new BadRequestError(
        `Too many files attached (max ${MAX_USER_FILES_PER_MESSAGE} per message).`,
      );
    }
    const saved: SubmitFileInput[] = [];
    for (let i = 0; i < rawFiles.length; i++) {
      const f = rawFiles[i];
      const rawName = path.basename(f.name.replace(/\\/g, "/")).trim() || `attachment-${i + 1}.txt`;
      const safeName =
        rawName
          .replace(/[^A-Za-z0-9._-]+/g, "_")
          .replace(/^\.+/, "")
          .slice(0, 80) || `attachment-${i + 1}.txt`;
      if (f.content.includes("\u0000")) {
        throw new BadRequestError(
          `Attached file "${rawName}" appears to be binary. Only UTF-8 text/log files are supported.`,
        );
      }
      const buf = Buffer.from(f.content, "utf8");
      if (buf.length === 0) {
        throw new BadRequestError(`Attached file "${rawName}" is empty.`);
      }
      if (buf.length > MAX_USER_TEXT_FILE_BYTES) {
        throw new BadRequestError(
          `Attached file "${rawName}" exceeds the 200 KB limit (${buf.length} bytes).`,
        );
      }
      const id = `${Date.now()}-${crypto.randomBytes(4).toString("hex")}`;
      const relPath = `uploads/${id}-${safeName}`;
      let savedPath = `artifacts/${relPath}`;
      if (this.sandboxProvider.writeArtifactBuffer) {
        const res = await this.sandboxProvider.writeArtifactBuffer(sandboxId, relPath, buf);
        savedPath = res.path;
      } else {
        await this.sandboxProvider.writeArtifact(sandboxId, relPath, f.content);
      }
      const lineCount = f.content.split(/\r?\n/).length;
      saved.push({
        path: savedPath,
        name: rawName,
        mimeType: f.mimeType?.trim() || "text/plain",
        sizeBytes: buf.length,
        lineCount,
        content: f.content,
      });
    }
    return saved;
  }

  async createSession(
    actor: Actor,
    input: CreateSessionInput,
    options?: { waitInitialPrompt?: boolean },
  ): Promise<SessionRecord> {
    const cleanRepo = input.repo?.trim() || undefined;
    const decision = this.policyEngine.canCreateSession(actor, {
      visibility: input.visibility,
      classification: input.classification,
      repo: cleanRepo,
    });

    this.store.recordAuditLog({
      actorId: actor.id,
      action: "session.create",
      target: `${input.visibility}:${input.classification}:${cleanRepo ?? "(org-wide)"}`,
      allowed: decision.allowed,
      reason: decision.reason,
    });

    if (!decision.allowed) {
      throw new PolicyDeniedError(decision.reason ?? "Session creation denied by policy");
    }

    const resolvedProvider = input.provider?.trim() || this.config.llm.defaultProvider;
    const resolvedModelId = input.modelId?.trim() || this.config.llm.defaultModel;
    if (input.provider?.trim() || input.modelId?.trim()) {
      const check = await validateModelSelection(this.models, resolvedProvider, resolvedModelId);
      if (!check.ok) {
        throw new BadRequestError(check.reason);
      }
    }

    const resolvedThinkingLevel = resolveEffectiveThinkingLevel(
      this.models,
      resolvedProvider,
      resolvedModelId,
      input.thinkingLevel ?? this.config.llm.defaultThinkingLevel,
    );

    const session = this.store.createSession({
      title: deriveSessionTitle(input),
      repo: cleanRepo,
      baseBranch: input.baseBranch?.trim() || "main",
      visibility: input.visibility,
      classification: input.classification,
      ownerId: actor.id,
      ownerName: actor.name,
      agentName: "kovin",
      provider: resolvedProvider,
      modelId: resolvedModelId,
      thinkingLevel: resolvedThinkingLevel,
      sandboxStatus: "creating",
      sandboxImage: input.sandboxImage ?? "base",
      status: "idle",
    });

    let sandboxId: string;
    try {
      sandboxId = await this.ensureSandboxForSession(session.id);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.store.updateSession(session.id, { sandboxStatus: "error", status: "failed" });
      this.store.appendEvent(session.id, "error", {
        stage: "sandbox_create",
        message,
      });
      // Keep session record visible so user can inspect error in UI
      return this.store.getSession(session.id)!;
    }

    const hasPrompt = Boolean(input.initialPrompt?.trim());
    const hasImages = Boolean(input.images && input.images.length > 0);
    const hasFiles = Boolean(input.files && input.files.length > 0);
    if (hasPrompt || hasImages || hasFiles) {
      const [savedImages, savedFiles] = await Promise.all([
        this.persistUserImages(sandboxId, input.images),
        this.persistUserFiles(sandboxId, input.files),
      ]);
      await this.runtime.submitMessage(session.id, input.initialPrompt?.trim() ?? "", {
        wait: options?.waitInitialPrompt ?? false,
        images: savedImages,
        files: savedFiles,
      });
    }

    return this.store.getSession(session.id)!;
  }

  private async createSessionFromTrigger(req: TriggerSessionRequest): Promise<SessionRecord> {
    return this.createSession(req.actor, {
      title: req.title,
      repo: req.repo,
      baseBranch: req.baseBranch,
      visibility: req.visibility,
      classification: req.classification,
      sandboxImage: req.sandboxImage,
      provider: req.provider,
      modelId: req.modelId,
      initialPrompt: req.prompt,
      images: req.images,
    });
  }

  /**
   * Return (or lazily create) the caller's persistent personal OptChat single session.
   * Strictly owner-isolated (`visibility: "personal"`, `sessionMode: "optchat"`, Org-wide workspace).
   */
  async getOrCreateOptChatSession(
    actor: Actor,
    options?: {
      classification?: ClassificationId;
      provider?: string;
      modelId?: string;
      thinkingLevel?: ThinkingLevel;
    },
  ): Promise<SessionRecord> {
    const existing = this.store.findOptChatSessionForOwner(actor.id);
    if (existing) {
      if (!this.policyEngine.canViewSession(actor, existing)) {
        throw new PolicyDeniedError("Actor is not permitted to access this OptChat session.");
      }
      if (existing.status === "closed") {
        this.store.updateSession(existing.id, { status: "idle" });
      }
      try {
        await this.ensureSandboxForSession(existing.id);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        this.store.updateSession(existing.id, { sandboxStatus: "error" });
        this.store.appendEvent(existing.id, "error", {
          stage: "sandbox_resume",
          message,
        });
      }
      return this.store.getSession(existing.id)!;
    }

    // Choose requested classification if authorized; otherwise actor's highest cleared classification
    let classification: ClassificationId;
    if (options?.classification?.trim()) {
      classification = this.resolveAuthorizedClassification(actor, options.classification);
    } else {
      const sorted = [...actor.classifications].sort(
        (a, b) =>
          (this.policyEngine.getClassification(b)?.level ?? 0) -
          (this.policyEngine.getClassification(a)?.level ?? 0),
      );
      classification = sorted[0] ?? "partner";
    }

    const decision = this.policyEngine.canCreateSession(actor, {
      visibility: "personal",
      classification,
      repo: undefined,
    });
    this.store.recordAuditLog({
      actorId: actor.id,
      action: "session.create",
      target: `optchat:personal:${classification}:(org-wide)`,
      allowed: decision.allowed,
      reason: decision.reason,
    });
    if (!decision.allowed) {
      throw new PolicyDeniedError(decision.reason ?? "OptChat session creation denied by policy");
    }

    const resolvedProvider = options?.provider?.trim() || this.config.llm.defaultProvider;
    const resolvedModelId = options?.modelId?.trim() || this.config.llm.defaultModel;
    if (options?.provider?.trim() || options?.modelId?.trim()) {
      const check = await validateModelSelection(this.models, resolvedProvider, resolvedModelId);
      if (!check.ok) {
        throw new BadRequestError(check.reason);
      }
    }
    const resolvedThinkingLevel = resolveEffectiveThinkingLevel(
      this.models,
      resolvedProvider,
      resolvedModelId,
      options?.thinkingLevel ?? this.config.llm.defaultThinkingLevel,
    );

    const session = this.store.createSession({
      title: "マイセッション (OptChat)",
      repo: undefined,
      baseBranch: "main",
      visibility: "personal",
      classification,
      sessionMode: "optchat",
      ownerId: actor.id,
      ownerName: actor.name,
      agentName: "kovin",
      provider: resolvedProvider,
      modelId: resolvedModelId,
      thinkingLevel: resolvedThinkingLevel,
      sandboxStatus: "creating",
      sandboxImage: "base",
      status: "idle",
    });

    try {
      await this.ensureSandboxForSession(session.id);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.store.updateSession(session.id, { sandboxStatus: "error", status: "failed" });
      this.store.appendEvent(session.id, "error", {
        stage: "sandbox_create",
        message,
      });
    }

    return this.store.getSession(session.id)!;
  }

  getOptChatMemory(actor: Actor, sessionId: string): OptChatMemorySnapshot {
    const session = this.requireViewAccess(actor, sessionId);
    if (session.sessionMode !== "optchat") {
      throw new BadRequestError("Session is not in OptChat single-session mode.");
    }
    return this.store.getOptChatMemorySnapshot(sessionId);
  }

  zoomOptChatMemory(
    actor: Actor,
    sessionId: string,
    startSeq: number,
    endSeq: number,
  ): OptChatZoomResult {
    const session = this.requireViewAccess(actor, sessionId);
    if (session.sessionMode !== "optchat") {
      throw new BadRequestError("Session is not in OptChat single-session mode.");
    }
    return this.store.zoomOptChatMemory(sessionId, startSeq, endSeq);
  }

  searchOptChatMemory(
    actor: Actor,
    sessionId: string,
    query: string,
    limit?: number,
  ): OptChatSearchHit[] {
    const session = this.requireViewAccess(actor, sessionId);
    if (session.sessionMode !== "optchat") {
      throw new BadRequestError("Session is not in OptChat single-session mode.");
    }
    return this.store.searchOptChatEntries(sessionId, query, limit);
  }

  getSessionDetail(actor: Actor, sessionId: string) {
    const session = this.requireViewAccess(actor, sessionId);
    const contextWindow = resolveModelContextWindow(
      this.models,
      session.provider,
      session.modelId,
    );
    const forkChildren: ForkChildSummary[] = this.store
      .listForkChildren(sessionId)
      .filter((child) => this.policyEngine.canViewSession(actor, child))
      .map((child) => ({
        id: child.id,
        title: child.title,
        status: child.status,
        visibility: child.visibility,
        classification: child.classification,
        ownerId: child.ownerId,
        ownerName: child.ownerName,
        provider: child.provider,
        modelId: child.modelId,
        thinkingLevel: child.thinkingLevel,
        forkedAtEntryId: child.forkedAtEntryId,
        createdAt: child.createdAt,
        updatedAt: child.updatedAt,
      }));
    const rawParent = session.forkedFromSessionId
      ? this.store.getSession(session.forkedFromSessionId)
      : undefined;
    const forkParent =
      rawParent && this.policyEngine.canViewSession(actor, rawParent)
        ? {
            id: rawParent.id,
            title: rawParent.title,
            status: rawParent.status,
          }
        : undefined;
    return {
      session,
      events: this.store.listEvents(sessionId),
      subagents: this.store.listSubagents(sessionId),
      artifacts: this.store.listArtifacts(sessionId),
      pullRequests: this.store.listPullRequests(sessionId),
      previews: this.store.listPreviews(sessionId),
      auditLogs: this.store.listAuditLogs(sessionId, 50),
      usage: this.store.getSessionUsageSummary(sessionId, {
        contextWindow,
        defaultProvider: session.provider,
        defaultModelId: session.modelId,
      }),
      queuedMessages: this.runtime.listQueuedMessages(sessionId),
      pendingSteers: this.runtime.listPendingSteers(sessionId),
      forkParent,
      forkChildren,
      sideChat: this.buildSideChatSnapshot(session),
      ...(session.sessionMode === "optchat"
        ? { optChatMemory: this.store.getOptChatMemorySnapshot(sessionId) }
        : {}),
      supportedThinkingLevels: resolveSupportedThinkingLevels(
        this.models,
        session.provider,
        session.modelId,
      ),
    };
  }

  async updateSessionThinkingLevel(
    actor: Actor,
    sessionId: string,
    thinkingLevel: ThinkingLevel,
  ): Promise<{ session: SessionRecord; supportedThinkingLevels: ThinkingLevel[] }> {
    const session = this.requireViewAccess(actor, sessionId);
    if (!this.policyEngine.canInteractWithSession(actor, session)) {
      throw new PolicyDeniedError("Actor is not permitted to update this session.");
    }
    if (session.status === "closed") {
      throw new BadRequestError("Archived sessions cannot be updated. Unarchive the session first.");
    }
    const supportedThinkingLevels = resolveSupportedThinkingLevels(
      this.models,
      session.provider,
      session.modelId,
    );
    if (supportedThinkingLevels.length === 0) {
      throw new BadRequestError(
        `Model "${session.modelId}" does not support configurable reasoning effort.`,
      );
    }
    const effective = resolveEffectiveThinkingLevel(
      this.models,
      session.provider,
      session.modelId,
      thinkingLevel,
    );
    if (!effective) {
      throw new BadRequestError(
        `Model "${session.modelId}" does not support reasoning effort "${thinkingLevel}".`,
      );
    }

    const updated = this.store.updateSession(sessionId, { thinkingLevel: effective })!;
    await this.runtime.setSessionThinkingLevel(sessionId, effective);

    this.store.recordAuditLog({
      sessionId,
      actorId: actor.id,
      action: "session.thinking_level",
      target: `${session.provider}/${session.modelId}`,
      allowed: true,
      reason: `Updated reasoning effort: ${session.thinkingLevel ?? "(default)"} -> ${effective}`,
    });

    this.broadcast(sessionId, {
      id: `effort_${Date.now()}_${crypto.randomBytes(3).toString("hex")}`,
      sessionId,
      seq: -1,
      kind: "status",
      payload: { status: updated.status, thinkingLevel: effective },
      createdAt: new Date().toISOString(),
    });

    return { session: updated, supportedThinkingLevels };
  }

  /**
   * Fork an existing session (at a specific durable entryId or from its latest tip) into a new
   * independent kovin session with its own copied durable SQLite history and isolated sandbox.
   * Always preserves the parent's information classification to prevent classification downgrades.
   */
  async forkSession(
    actor: Actor,
    parentSessionId: string,
    input: ForkSessionInput = {},
    options?: { waitInitialPrompt?: boolean },
  ): Promise<SessionRecord> {
    const parent = this.requireViewAccess(actor, parentSessionId);
    const nextVisibility: SessionVisibility = input.visibility ?? parent.visibility;
    // Security invariant: never downgrade information classification when branching a conversation
    const classification = parent.classification;

    const decision = this.policyEngine.canCreateSession(actor, {
      visibility: nextVisibility,
      classification,
      repo: parent.repo,
    });
    if (!decision.allowed) {
      this.store.recordAuditLog({
        sessionId: parent.id,
        actorId: actor.id,
        action: "session.fork",
        target: `${parent.id} -> ${nextVisibility}:${classification}`,
        allowed: false,
        reason: decision.reason,
      });
      throw new PolicyDeniedError(decision.reason ?? "Session fork denied by policy");
    }

    const requestedProvider = input.provider?.trim();
    const requestedModelId = input.modelId?.trim();
    const resolvedProvider = requestedProvider || parent.provider;
    const resolvedModelId = requestedModelId || parent.modelId;

    if (
      (requestedProvider && requestedProvider !== parent.provider) ||
      (requestedModelId && requestedModelId !== parent.modelId)
    ) {
      const check = await validateModelSelection(this.models, resolvedProvider, resolvedModelId);
      if (!check.ok) {
        throw new BadRequestError(check.reason);
      }
    }

    const resolvedThinkingLevel = resolveEffectiveThinkingLevel(
      this.models,
      resolvedProvider,
      resolvedModelId,
      input.thinkingLevel ?? parent.thinkingLevel ?? this.config.llm.defaultThinkingLevel,
    );

    const defaultForkTitle = parent.title.startsWith("[Fork] ")
      ? parent.title
      : `[Fork] ${parent.title}`;
    const title = (input.title?.trim() || defaultForkTitle).slice(0, 120);

    const child = this.store.createSession({
      title,
      repo: parent.repo,
      baseBranch: parent.baseBranch,
      visibility: nextVisibility,
      classification,
      ownerId: actor.id,
      ownerName: actor.name,
      agentName: parent.agentName,
      provider: resolvedProvider,
      modelId: resolvedModelId,
      thinkingLevel: resolvedThinkingLevel,
      forkedFromSessionId: parent.id,
      forkedAtEntryId: input.atEntryId,
      sandboxStatus: "creating",
      sandboxImage: parent.sandboxImage,
      status: "idle",
    });

    let forkResult: { durableConversationId?: string; atEntryId?: number };
    try {
      forkResult = await this.runtime.forkSessionDurableStorage({
        parentSessionId: parent.id,
        childSessionId: child.id,
        atEntryId: input.atEntryId,
        provider: resolvedProvider,
        modelId: resolvedModelId,
        thinkingLevel: resolvedThinkingLevel,
      });
    } catch (err) {
      this.store.deleteSession(child.id);
      throw new BadRequestError(err instanceof Error ? err.message : String(err));
    }

    const effectiveAtEntryId = forkResult.atEntryId ?? input.atEntryId;
    if (forkResult.durableConversationId || effectiveAtEntryId !== undefined) {
      this.store.updateSession(child.id, {
        durableConversationId: forkResult.durableConversationId,
        forkedAtEntryId: effectiveAtEntryId,
      });
    }

    this.store.copyEventsForFork(parent.id, child.id, effectiveAtEntryId);
    this.store.appendEvent(child.id, "fork", {
      parentSessionId: parent.id,
      parentTitle: parent.title,
      ...(effectiveAtEntryId !== undefined ? { atEntryId: effectiveAtEntryId } : {}),
    });

    this.store.recordAuditLog({
      sessionId: child.id,
      actorId: actor.id,
      action: "session.fork",
      target: parent.id,
      allowed: true,
      reason: `Forked from ${parent.id}${effectiveAtEntryId !== undefined ? ` at entry #${effectiveAtEntryId}` : " (latest)"} (${resolvedProvider}/${resolvedModelId}${resolvedThinkingLevel ? ` · effort=${resolvedThinkingLevel}` : ""})`,
    });

    try {
      await this.ensureSandboxForSession(child.id);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.store.updateSession(child.id, { sandboxStatus: "error", status: "failed" });
      this.store.appendEvent(child.id, "error", {
        stage: "sandbox_create",
        message,
      });
      return this.store.getSession(child.id)!;
    }

    if (input.initialPrompt?.trim()) {
      await this.runtime.submitMessage(child.id, input.initialPrompt.trim(), {
        wait: options?.waitInitialPrompt ?? false,
      });
    }

    return this.store.getSession(child.id)!;
  }

  searchSessionsForActor(
    actor: Actor,
    params: { query: string; repo?: string; onlyErrors?: boolean; limit?: number },
  ): SessionSearchHit[] {
    const q = params.query.trim();
    if (!q) return [];
    const repoFilter = params.repo?.trim().toLowerCase();
    const visible = this.store.listSessions().filter((s) => {
      if (!this.policyEngine.canViewSession(actor, s)) return false;
      if (repoFilter && !(s.repo ?? "").toLowerCase().includes(repoFilter)) return false;
      return true;
    });
    return this.store.searchSessionHistory(visible, {
      query: q,
      onlyErrors: params.onlyErrors,
      limit: params.limit ?? 25,
    });
  }

  private listSessionsReadableBySession(
    requester: SessionRecord,
    filters?: {
      sinceHours?: number;
      repo?: string;
      status?: string;
      query?: string;
      includeCurrent?: boolean;
    },
  ): SessionRecord[] {
    const cutoffIso =
      typeof filters?.sinceHours === "number" &&
      Number.isFinite(filters.sinceHours) &&
      filters.sinceHours > 0
        ? new Date(Date.now() - filters.sinceHours * 3600 * 1000).toISOString()
        : undefined;
    const repoFilter = filters?.repo?.trim().toLowerCase();
    const statusFilter = filters?.status?.trim().toLowerCase();
    const queryTerms = (filters?.query ?? "")
      .trim()
      .toLowerCase()
      .split(/\s+/)
      .filter(Boolean);

    return this.store.listSessions().filter((target) => {
      if (!filters?.includeCurrent && target.id === requester.id) return false;
      if (!this.policyEngine.canSessionReadSession(requester, target)) return false;
      if (cutoffIso && target.updatedAt < cutoffIso) return false;
      if (repoFilter && !(target.repo ?? "").toLowerCase().includes(repoFilter)) return false;
      if (statusFilter && target.status.toLowerCase() !== statusFilter) return false;
      if (queryTerms.length > 0) {
        const hay = `${target.title} ${target.repo ?? ""} ${target.ownerName}`.toLowerCase();
        if (!queryTerms.every((t) => hay.includes(t))) return false;
      }
      return true;
    });
  }

  listPastSessionsForSession(
    requesterSessionId: string,
    params: {
      sinceHours?: number;
      repo?: string;
      status?: string;
      query?: string;
      limit?: number;
      includeCurrent?: boolean;
    },
  ): SessionHistorySummary[] {
    const requester = this.store.getSession(requesterSessionId);
    if (!requester) {
      throw new NotFoundError(`Session not found: ${requesterSessionId}`);
    }
    const limit = Math.min(50, Math.max(1, Math.floor(params.limit ?? 20)));
    const matching = this.listSessionsReadableBySession(requester, params).slice(0, limit);
    const summaries = this.store.summarizeSessionsForHistory(matching);

    this.store.recordAuditLog({
      sessionId: requester.id,
      actorId: requester.ownerId,
      action: "session.history_list",
      target: params.repo?.trim() || `${requester.visibility}/${requester.classification}`,
      allowed: true,
      reason: `Returned ${summaries.length} visible past session(s)${params.sinceHours ? ` within ${params.sinceHours}h` : ""}`,
    });

    return summaries;
  }

  readSessionTranscriptForSession(
    requesterSessionId: string,
    params: {
      sessionId: string;
      includeToolOutputs?: boolean;
      onlyErrors?: boolean;
      offset?: number;
      limit?: number;
    },
  ): SessionTranscriptResult {
    const requester = this.store.getSession(requesterSessionId);
    if (!requester) {
      throw new NotFoundError(`Session not found: ${requesterSessionId}`);
    }
    const targetId = params.sessionId.trim();
    const target = this.store.getSession(targetId);
    if (!target || !this.policyEngine.canSessionReadSession(requester, target)) {
      this.store.recordAuditLog({
        sessionId: requester.id,
        actorId: requester.ownerId,
        action: "session.history_read",
        target: targetId || "(empty)",
        allowed: false,
        reason: target
          ? `Denied cross-boundary transcript read (${requester.visibility}/${requester.classification} -> ${target.visibility}/${target.classification})`
          : "Target session not found",
      });
      throw new PolicyDeniedError(
        `Session "${targetId}" is not accessible within this session's visibility/classification boundary.`,
      );
    }

    const transcript = this.store.getSessionTranscript(target.id, {
      includeToolOutputs: params.includeToolOutputs,
      onlyErrors: params.onlyErrors,
      offset: params.offset,
      limit: params.limit,
    });
    if (!transcript) {
      throw new NotFoundError(`Session not found: ${targetId}`);
    }

    this.store.recordAuditLog({
      sessionId: requester.id,
      actorId: requester.ownerId,
      action: "session.history_read",
      target: target.id,
      allowed: true,
      reason: `Read ${transcript.returnedEvents}/${transcript.totalEvents} events (${target.visibility}/${target.classification})`,
    });

    return transcript;
  }

  searchPastSessionsForSession(
    requesterSessionId: string,
    params: {
      query: string;
      repo?: string;
      sinceHours?: number;
      onlyErrors?: boolean;
      limit?: number;
    },
  ): SessionSearchHit[] {
    const requester = this.store.getSession(requesterSessionId);
    if (!requester) {
      throw new NotFoundError(`Session not found: ${requesterSessionId}`);
    }
    const q = params.query.trim();
    if (!q) return [];
    const allowed = this.listSessionsReadableBySession(requester, {
      sinceHours: params.sinceHours,
      repo: params.repo,
      includeCurrent: false,
    });
    const limit = Math.min(40, Math.max(1, Math.floor(params.limit ?? 15)));
    const hits = this.store.searchSessionHistory(allowed, {
      query: q,
      onlyErrors: params.onlyErrors,
      limit,
    });

    this.store.recordAuditLog({
      sessionId: requester.id,
      actorId: requester.ownerId,
      action: "session.history_search",
      target: q.slice(0, 120),
      allowed: true,
      reason: `Matched ${hits.length} hit(s) across ${allowed.length} visible session(s)`,
    });

    return hits;
  }

  async sendMessage(
    actor: Actor,
    sessionId: string,
    content: string,
    options?: {
      wait?: boolean;
      images?: UserImageAttachmentInput[];
      files?: UserTextFileAttachmentInput[];
      mode?: MessageDispatchMode;
      source?: OptChatEntrySource;
    },
  ) {
    const session = this.requireViewAccess(actor, sessionId);
    if (!this.policyEngine.canInteractWithSession(actor, session)) {
      throw new PolicyDeniedError("Actor is not permitted to interact with this session.");
    }
    const sandboxId = await this.ensureSandboxForSession(sessionId);
    const [savedImages, savedFiles] = await Promise.all([
      this.persistUserImages(sandboxId, options?.images),
      this.persistUserFiles(sandboxId, options?.files),
    ]);
    if (session.status === "closed") {
      this.store.updateSession(sessionId, { status: "idle" });
    }
    return this.runtime.submitMessage(sessionId, content, {
      wait: options?.wait,
      images: savedImages,
      files: savedFiles,
      mode: options?.mode,
      source: options?.source,
    });
  }

  async respondToUiAction(
    actor: Actor,
    sessionId: string,
    input: {
      uiId: string;
      buttonId: string;
      label: string;
      value?: string;
      source?: "web" | "slack";
    },
    options?: { wait?: boolean },
  ): Promise<{
    alreadyAnswered: boolean;
    actionEvent: SessionEventRecord;
  }> {
    const session = this.requireViewAccess(actor, sessionId);
    if (!this.policyEngine.canInteractWithSession(actor, session)) {
      throw new PolicyDeniedError("Actor is not permitted to interact with this session.");
    }
    const events = this.store.listEvents(sessionId);
    const uiEvent = events.find(
      (e) => e.kind === "ui" && typeof e.payload.uiId === "string" && e.payload.uiId === input.uiId,
    );
    if (!uiEvent) {
      throw new NotFoundError(`UI card not found in session: ${input.uiId}`);
    }
    const existingAction = events.find(
      (e) =>
        e.kind === "ui_action" &&
        typeof e.payload.uiId === "string" &&
        e.payload.uiId === input.uiId,
    );
    if (existingAction) {
      return { alreadyAnswered: true, actionEvent: existingAction };
    }

    const cleanLabel = input.label.trim() || input.buttonId;
    const cleanValue = input.value?.trim();
    const actionEvent = this.store.appendEvent(sessionId, "ui_action", {
      uiId: input.uiId,
      buttonId: input.buttonId,
      label: cleanLabel,
      ...(cleanValue ? { value: cleanValue } : {}),
      actorId: actor.id,
      actorName: actor.name,
      source: input.source ?? "web",
    });
    this.broadcast(sessionId, actionEvent);

    const replyText =
      cleanValue && cleanValue !== cleanLabel ? cleanValue : `「${cleanLabel}」を選択しました`;
    await this.sendMessage(actor, sessionId, replyText, {
      wait: options?.wait,
      mode: "steer",
      source: input.source === "slack" ? "slack_dm" : "web",
    });
    return { alreadyAnswered: false, actionEvent };
  }

  cancelQueuedMessage(actor: Actor, sessionId: string, queueId: string) {
    const session = this.requireViewAccess(actor, sessionId);
    if (!this.policyEngine.canInteractWithSession(actor, session)) {
      throw new PolicyDeniedError("Actor is not permitted to interact with this session.");
    }
    return this.runtime.cancelQueuedMessage(sessionId, queueId);
  }

  async promoteQueuedMessageToSteer(actor: Actor, sessionId: string, queueId: string) {
    const session = this.requireViewAccess(actor, sessionId);
    if (!this.policyEngine.canInteractWithSession(actor, session)) {
      throw new PolicyDeniedError("Actor is not permitted to interact with this session.");
    }
    return this.runtime.promoteQueuedMessageToSteer(sessionId, queueId);
  }

  private buildSideChatSnapshot(session: SessionRecord): SideChatSnapshot {
    const messages = this.store.listSideChatMessages(session.id);
    return {
      sessionId: session.id,
      active: Boolean(session.sideChatConversationId) || messages.length > 0,
      running: this.runtime.isSideChatRunning(session.id),
      forkedAtEntryId: session.sideChatForkedAtEntryId,
      messages,
    };
  }

  getSideChat(actor: Actor, sessionId: string): SideChatSnapshot {
    const session = this.requireViewAccess(actor, sessionId);
    return this.buildSideChatSnapshot(session);
  }

  async sendSideChatMessage(
    actor: Actor,
    sessionId: string,
    content: string,
    options?: { wait?: boolean },
  ): Promise<{
    submissionId: string;
    sideChat: SideChatSnapshot;
  }> {
    const session = this.requireViewAccess(actor, sessionId);
    if (!this.policyEngine.canInteractWithSession(actor, session)) {
      throw new PolicyDeniedError("Actor is not permitted to interact with this session.");
    }
    if (session.status === "closed") {
      throw new BadRequestError("Archived sessions cannot run side chat. Unarchive first.");
    }
    // Sandbox is only resolved lazily if the model actually invokes a read-only workspace tool
    const result = await this.runtime.submitSideChatMessage(sessionId, content, {
      wait: options?.wait,
    });
    const refreshed = this.store.getSession(sessionId) ?? session;
    return {
      submissionId: result.submissionId,
      sideChat: this.buildSideChatSnapshot(refreshed),
    };
  }

  async resetSideChat(
    actor: Actor,
    sessionId: string,
    options?: { syncLatest?: boolean },
  ): Promise<SideChatSnapshot> {
    const session = this.requireViewAccess(actor, sessionId);
    if (!this.policyEngine.canInteractWithSession(actor, session)) {
      throw new PolicyDeniedError("Actor is not permitted to interact with this session.");
    }
    await this.runtime.resetSideChat(sessionId, options);
    const refreshed = this.store.getSession(sessionId) ?? session;
    return this.buildSideChatSnapshot(refreshed);
  }

  async abortSideChat(actor: Actor, sessionId: string): Promise<SideChatSnapshot> {
    const session = this.requireViewAccess(actor, sessionId);
    if (!this.policyEngine.canInteractWithSession(actor, session)) {
      throw new PolicyDeniedError("Actor is not permitted to interact with this session.");
    }
    await this.runtime.abortSideChat(sessionId);
    const refreshed = this.store.getSession(sessionId) ?? session;
    return this.buildSideChatSnapshot(refreshed);
  }

  clearQueuedMessages(actor: Actor, sessionId: string) {
    const session = this.requireViewAccess(actor, sessionId);
    if (!this.policyEngine.canInteractWithSession(actor, session)) {
      throw new PolicyDeniedError("Actor is not permitted to interact with this session.");
    }
    return this.runtime.clearQueuedMessages(sessionId);
  }

  async archiveSession(actor: Actor, sessionId: string): Promise<SessionRecord> {
    const session = this.requireManageAccess(actor, sessionId);
    await this.runtime.closeSession(sessionId);
    this.previewProxy.unregisterSession(sessionId);
    this.outboundProxy.unregisterSessionById(sessionId);
    if (session.sandboxId) {
      if (this.sandboxProvider.stop) {
        await this.sandboxProvider.stop(session.sandboxId);
      } else {
        await this.sandboxProvider.pause(session.sandboxId);
      }
    }
    this.store.recordAuditLog({
      sessionId,
      actorId: actor.id,
      action: "session.archive",
      target: sessionId,
      allowed: true,
    });
    return this.store.updateSession(sessionId, {
      status: "closed",
      sandboxStatus: "stopped",
    })!;
  }

  async unarchiveSession(actor: Actor, sessionId: string): Promise<SessionRecord> {
    this.requireManageAccess(actor, sessionId);
    this.store.recordAuditLog({
      sessionId,
      actorId: actor.id,
      action: "session.unarchive",
      target: sessionId,
      allowed: true,
    });
    const updated = this.store.updateSession(sessionId, { status: "idle" })!;
    await this.ensureProxyRegistered(updated);
    return updated;
  }

  async deleteSession(actor: Actor, sessionId: string): Promise<{ deleted: boolean }> {
    const session = this.requireManageAccess(actor, sessionId);
    await this.runtime.closeSession(sessionId, { deleteStorage: true });
    this.previewProxy.unregisterSession(sessionId);
    this.outboundProxy.unregisterSessionById(sessionId);
    this.listeners.delete(sessionId);
    this.sessionSearchUrls.delete(sessionId);
    if (session.sandboxId) {
      await this.sandboxProvider.destroy(session.sandboxId, { removeVolumes: true });
    }
    const deleted = this.store.deleteSession(sessionId);
    this.store.recordAuditLog({
      actorId: actor.id,
      action: "session.delete",
      target: `${sessionId} (${session.title})`,
      allowed: true,
      reason: "Deleted session record, durable SQLite storage, container, and volumes.",
    });
    return { deleted };
  }

  async abortSession(actor: Actor, sessionId: string): Promise<void> {
    this.requireViewAccess(actor, sessionId);
    await this.runtime.abortSession(sessionId);
  }

  async compactSession(
    actor: Actor,
    sessionId: string,
    options?: { instructions?: string },
  ) {
    const session = this.requireViewAccess(actor, sessionId);
    if (!this.policyEngine.canInteractWithSession(actor, session)) {
      throw new PolicyDeniedError("Actor is not permitted to interact with this session.");
    }
    try {
      const result = await this.runtime.compactSession(sessionId, options);
      const contextWindow = resolveModelContextWindow(
        this.models,
        session.provider,
        session.modelId,
      );
      const usage = this.store.getSessionUsageSummary(sessionId, {
        contextWindow,
        defaultProvider: session.provider,
        defaultModelId: session.modelId,
      });
      this.store.recordAuditLog({
        sessionId,
        actorId: actor.id,
        action: "session.compact",
        target: sessionId,
        allowed: true,
        reason: result.compacted ? "Compacted conversation context" : result.reason,
      });
      return { ...result, usage };
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      this.store.recordAuditLog({
        sessionId,
        actorId: actor.id,
        action: "session.compact",
        target: sessionId,
        allowed: false,
        reason,
      });
      throw err;
    }
  }

  async pauseSandbox(actor: Actor, sessionId: string): Promise<SessionRecord> {
    const session = this.requireViewAccess(actor, sessionId);
    if (session.sandboxId) {
      await this.sandboxProvider.pause(session.sandboxId);
    }
    return this.store.updateSession(sessionId, { sandboxStatus: "paused", status: "paused" })!;
  }

  async resumeSandbox(actor: Actor, sessionId: string): Promise<SessionRecord> {
    this.requireViewAccess(actor, sessionId);
    await this.ensureSandboxForSession(sessionId);
    for (const prv of this.store.listPreviews(sessionId)) {
      if (!prv.active) continue;
      try {
        await this.refreshPreviewRoute(sessionId, prv.port);
      } catch {
        // Ignore stale preview ports
      }
    }
    return this.store.updateSession(sessionId, { sandboxStatus: "running", status: "idle" })!;
  }

  async readArtifact(actor: Actor, sessionId: string, artifactPath: string): Promise<string> {
    const session = this.requireViewAccess(actor, sessionId);
    if (!session.sandboxId) {
      throw new NotFoundError("Sandbox not initialized for session");
    }
    return this.sandboxProvider.readArtifact(session.sandboxId, artifactPath);
  }

  async readArtifactBinary(
    actor: Actor,
    sessionId: string,
    artifactPath: string,
  ): Promise<{ data: Buffer; mimeType: string; filename: string }> {
    const session = this.requireViewAccess(actor, sessionId);
    if (!session.sandboxId) {
      throw new NotFoundError("Sandbox not initialized for session");
    }
    let data: Buffer;
    try {
      data = await this.sandboxProvider.readArtifactBuffer(session.sandboxId, artifactPath);
    } catch (err) {
      throw new NotFoundError(err instanceof Error ? err.message : `Artifact not found: ${artifactPath}`);
    }
    return {
      data,
      mimeType: inferArtifactMimeType(artifactPath),
      filename: path.basename(artifactPath.replace(/\\/g, "/")) || "artifact",
    };
  }

  async getWorkspaceChanges(
    actor: Actor,
    sessionId: string,
    options?: { scope?: DiffScope; wake?: boolean },
  ): Promise<WorkspaceChangesResult> {
    const session = this.requireViewAccess(actor, sessionId);
    const scope: DiffScope = options?.scope === "working" ? "working" : "branch";
    if (!session.sandboxId) {
      return { sandboxStatus: session.sandboxStatus, loaded: false, repos: [] };
    }

    let status = await this.sandboxProvider.getStatus(session.sandboxId);
    let sandboxId = session.sandboxId;
    if (status !== "running") {
      if (!options?.wake) {
        return { sandboxStatus: status, loaded: false, repos: [] };
      }
      sandboxId = await this.ensureSandboxForSession(sessionId);
      status = "running";
    }

    const repoPaths = await discoverWorkspaceGitRepos(this.sandboxProvider, sandboxId);
    const repos = [];
    for (const repoPath of repoPaths) {
      repos.push(
        await inspectWorkspaceRepoChanges(
          this.sandboxProvider,
          sandboxId,
          repoPath,
          session.baseBranch,
          scope,
        ),
      );
    }

    return {
      sandboxStatus: status,
      loaded: true,
      repos,
    };
  }

  async getWorkspaceFileDiff(
    actor: Actor,
    sessionId: string,
    options: { repoPath?: string; filePath: string; scope?: DiffScope },
  ): Promise<WorkspaceFileDiffResult> {
    const session = this.requireViewAccess(actor, sessionId);
    if (!session.sandboxId) {
      throw new NotFoundError("Sandbox not initialized for session");
    }
    const sandboxId = await this.ensureSandboxForSession(sessionId);
    const scope: DiffScope = options.scope === "working" ? "working" : "branch";
    return getWorkspaceFileDiff(this.sandboxProvider, sandboxId, {
      repoPath: options.repoPath?.trim() || ".",
      filePath: options.filePath,
      baseBranch: session.baseBranch,
      scope,
    });
  }

  async listWorkspaceFiles(
    actor: Actor,
    sessionId: string,
    options?: { dir?: string; wake?: boolean },
  ): Promise<WorkspaceFilesResult> {
    const session = this.requireViewAccess(actor, sessionId);
    const dir = normalizeSafeWorkspacePath(options?.dir ?? ".", true);
    if (!session.sandboxId) {
      return { sandboxStatus: session.sandboxStatus, loaded: false, dir, entries: [] };
    }

    let status = await this.sandboxProvider.getStatus(session.sandboxId);
    let sandboxId = session.sandboxId;
    if (status !== "running") {
      if (!options?.wake) {
        return { sandboxStatus: status, loaded: false, dir, entries: [] };
      }
      sandboxId = await this.ensureSandboxForSession(sessionId);
      status = "running";
    }

    const entries = await this.sandboxProvider.listFiles(sandboxId, dir);
    return {
      sandboxStatus: status,
      loaded: true,
      dir,
      entries,
    };
  }

  async readWorkspaceFile(
    actor: Actor,
    sessionId: string,
    filePath: string,
  ): Promise<WorkspaceFileContentResult> {
    const session = this.requireViewAccess(actor, sessionId);
    if (!session.sandboxId) {
      throw new NotFoundError("Sandbox not initialized for session");
    }
    const sandboxId = await this.ensureSandboxForSession(sessionId);
    try {
      return await readSafeWorkspaceFile(this.sandboxProvider, sandboxId, filePath);
    } catch (err) {
      const msg = err instanceof Error ? err.message : `Failed to read file: ${filePath}`;
      if (msg.includes("Unsafe") || msg.includes("Invalid")) {
        throw err;
      }
      throw new NotFoundError(msg);
    }
  }

  /**
   * Host-side zero-credential upload to GitHub's official `uploads.github.com/user-attachments/assets`
   * endpoint (the same API introduced by `gh pr create --attach` v2.99.0).
   */
  async uploadGitHubAttachment(
    sessionId: string,
    input: { repo: string; artifactPath: string; alt?: string },
  ): Promise<{ url: string; markdown: string; mimeType: string; sizeBytes: number }> {
    const session = this.store.getSession(sessionId);
    if (!session) throw new NotFoundError(`Session ${sessionId} not found`);

    const repoSlug = input.repo.trim();
    if (!isValidRepoSlug(repoSlug)) {
      throw new PolicyDeniedError(`Invalid repository format "${input.repo}". Expected "owner/repo".`);
    }

    const policy = this.policyEngine.resolveProxyPolicy(session, "upload_check");
    const writePatterns =
      policy.allowedWriteRepos.length > 0 ? policy.allowedWriteRepos : policy.allowedRepos;
    const writeAllowed = writePatterns.some((pattern) => matchRepoPattern(repoSlug, pattern));
    if (!writeAllowed) {
      const reason = `GitHub attachment upload to "${repoSlug}" is blocked by repository write policy.`;
      const audit = this.store.recordAuditLog({
        sessionId,
        actorId: session.ownerId,
        action: "proxy.github_upload",
        target: `${repoSlug}:${input.artifactPath}`,
        allowed: false,
        reason,
      });
      this.broadcast(sessionId, this.store.appendEvent(sessionId, "policy_audit", { audit }));
      throw new PolicyDeniedError(reason);
    }

    const sandboxId = await this.ensureSandboxForSession(sessionId);
    const data = await this.sandboxProvider.readArtifactBuffer(sandboxId, input.artifactPath);
    if (data.length === 0) {
      throw new Error(`Artifact "${input.artifactPath}" is empty`);
    }
    if (data.length > MAX_ATTACHMENT_BYTES) {
      throw new Error(
        `Artifact "${input.artifactPath}" (${data.length} bytes) exceeds max upload size (${MAX_ATTACHMENT_BYTES} bytes)`,
      );
    }

    const token = await this.credentialProvider.getToken({
      visibility: session.visibility,
      classification: session.classification,
      actorId: session.ownerId,
    });
    if (!token) {
      throw new Error("No GitHub PAT configured on host for uploading attachments");
    }

    // 1. Resolve numeric repository_id required by uploads.github.com/user-attachments/assets
    const repoRes = await fetch(`${this.upstreamApiOrigin}/repos/${repoSlug}`, {
      headers: {
        authorization: `Bearer ${token}`,
        accept: "application/vnd.github+json",
        "x-github-api-version": "2022-11-28",
        "user-agent": "kovin-control-plane/0.1",
      },
    });
    if (!repoRes.ok) {
      const errText = await repoRes.text();
      throw new Error(`Failed to fetch repository metadata for ${repoSlug} (HTTP ${repoRes.status}): ${errText}`);
    }
    const repoMeta = (await repoRes.json()) as { id?: number };
    if (typeof repoMeta.id !== "number") {
      throw new Error(`Repository metadata for ${repoSlug} did not include numeric id`);
    }

    // 2. Upload raw bytes to GitHub's official user-attachments endpoint
    const filename = path.basename(input.artifactPath.replace(/\\/g, "/")) || "attachment.png";
    const mimeType = inferArtifactMimeType(filename);
    const uploadUrl = new URL(`${this.upstreamUploadsOrigin}/user-attachments/assets`);
    uploadUrl.searchParams.set("name", filename);
    uploadUrl.searchParams.set("content_type", mimeType);
    uploadUrl.searchParams.set("repository_id", String(repoMeta.id));

    const uploadRes = await fetch(uploadUrl.toString(), {
      method: "POST",
      headers: {
        authorization: `token ${token}`,
        accept: "application/vnd.github+json",
        "x-github-api-version": "2022-11-28",
        "content-type": "application/octet-stream",
        "user-agent": "kovin-control-plane/0.1",
      },
      body: new Uint8Array(data),
    });
    if (!uploadRes.ok) {
      const errText = await uploadRes.text();
      throw new Error(`GitHub attachment upload failed (HTTP ${uploadRes.status}): ${errText}`);
    }
    const uploaded = (await uploadRes.json()) as { url?: string };
    if (!uploaded.url) {
      throw new Error("GitHub attachment upload succeeded but did not return a URL");
    }

    const audit = this.store.recordAuditLog({
      sessionId,
      actorId: session.ownerId,
      action: "proxy.github_upload",
      target: `${repoSlug}:${input.artifactPath}`,
      allowed: true,
    });
    this.broadcast(sessionId, this.store.appendEvent(sessionId, "policy_audit", { audit }));

    const alt = (input.alt?.trim() || filename.replace(/\.[^.]+$/, "")).replace(/[\[\]]/g, "");
    const markdown = mimeType.startsWith("image/") ? `![${alt}](${uploaded.url})` : uploaded.url;
    return {
      url: uploaded.url,
      markdown,
      mimeType,
      sizeBytes: data.length,
    };
  }

  private collectTrustedUrlsForSession(sessionId: string): Set<string> {
    const trusted = new Set<string>(this.sessionSearchUrls.get(sessionId) ?? []);
    for (const evt of this.store.listEvents(sessionId)) {
      if (evt.kind !== "user") continue;
      const text = typeof evt.payload.text === "string" ? evt.payload.text : "";
      for (const u of extractUrlsFromText(text)) {
        trusted.add(u);
      }
    }
    return trusted;
  }

  async webSearch(
    sessionId: string,
    params: { query: string; maxResults?: number },
  ): Promise<WebSearchResponse> {
    const session = this.store.getSession(sessionId);
    if (!session) throw new NotFoundError(`Session ${sessionId} not found`);
    if (!this.config.web.enabled) {
      throw new PolicyDeniedError("Web tools are disabled in kovin.config.yaml.");
    }

    try {
      const res = await executeWebSearch({
        query: params.query,
        maxResults: params.maxResults,
        webConfig: this.config.web,
        env: this.webEnv,
        fetchImpl: this.webFetchImpl,
      });

      let bucket = this.sessionSearchUrls.get(sessionId);
      if (!bucket) {
        bucket = new Set<string>();
        this.sessionSearchUrls.set(sessionId, bucket);
      }
      for (const item of res.results) {
        const norm = normalizeGroundedUrl(item.url);
        if (norm) bucket.add(norm);
      }

      this.store.recordAuditLog({
        sessionId,
        actorId: session.ownerId,
        action: "web.search",
        target: `${res.provider}: ${res.query}`,
        allowed: true,
        reason: `Returned ${res.results.length} results`,
      });
      return res;
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      this.store.recordAuditLog({
        sessionId,
        actorId: session.ownerId,
        action: "web.search",
        target: params.query.slice(0, 200),
        allowed: false,
        reason,
      });
      throw err;
    }
  }

  async webFetch(sessionId: string, params: { url: string }): Promise<WebFetchResponse> {
    const session = this.store.getSession(sessionId);
    if (!session) throw new NotFoundError(`Session ${sessionId} not found`);
    if (!this.config.web.enabled) {
      throw new PolicyDeniedError("Web tools are disabled in kovin.config.yaml.");
    }

    const trustedUrls = this.collectTrustedUrlsForSession(sessionId);
    try {
      const res = await fetchWebPage({
        url: params.url,
        fetchPolicy: this.config.web.fetchPolicy,
        allowedDomains: this.config.web.allowedFetchDomains,
        blockedDomains: this.config.web.blockedFetchDomains,
        trustedUrls,
        maxChars: this.config.web.maxFetchChars,
        fetchImpl: this.webFetchImpl,
        lookupFn: this.webDnsLookup,
      });

      this.store.recordAuditLog({
        sessionId,
        actorId: session.ownerId,
        action: "web.fetch",
        target: res.finalUrl,
        allowed: true,
        reason: res.redirectedCrossOrigin
          ? `Stopped at cross-origin redirect -> ${res.redirectTarget ?? ""}`
          : res.title
            ? res.title.slice(0, 120)
            : undefined,
      });
      return res;
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      const audit = this.store.recordAuditLog({
        sessionId,
        actorId: session.ownerId,
        action: "web.fetch",
        target: params.url.slice(0, 300),
        allowed: false,
        reason,
      });
      if (reason.includes("blocked") || reason.includes("SSRF") || reason.includes("denied")) {
        this.broadcast(sessionId, this.store.appendEvent(sessionId, "policy_audit", { audit }));
      }
      throw err;
    }
  }

  async callMcpTool(
    sessionId: string,
    params: { serverName: string; toolName: string; args: Record<string, unknown> },
  ): Promise<{ text: string; isError: boolean }> {
    const session = this.store.getSession(sessionId);
    if (!session) throw new NotFoundError(`Session ${sessionId} not found`);

    const target = `${params.serverName}/${params.toolName}`;
    try {
      const res = await this.mcpManager.callTool({
        serverName: params.serverName,
        toolName: params.toolName,
        args: params.args,
        classification: session.classification,
      });
      this.store.recordAuditLog({
        sessionId,
        actorId: session.ownerId,
        action: "mcp.call",
        target,
        allowed: !res.isError,
        reason: res.isError ? res.text.slice(0, 200) : undefined,
      });
      return res;
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      const audit = this.store.recordAuditLog({
        sessionId,
        actorId: session.ownerId,
        action: "mcp.call",
        target,
        allowed: false,
        reason,
      });
      if (reason.includes("denied") || reason.includes("not enabled")) {
        this.broadcast(sessionId, this.store.appendEvent(sessionId, "policy_audit", { audit }));
      }
      throw err;
    }
  }

  private canViewScheduledJob(actor: Actor, job: ScheduledJobRecord): boolean {
    if (actor.role === "admin" || job.ownerId === actor.id) return true;
    if (job.visibility === "personal") return false;
    return this.policyEngine.actorHasClassification(actor, job.classification);
  }

  private requireManageScheduledJob(actor: Actor, jobId: string): ScheduledJobRecord {
    const job = this.store.getScheduledJob(jobId);
    if (!job) throw new NotFoundError(`Scheduled job ${jobId} not found`);
    if (!this.canViewScheduledJob(actor, job) || (job.ownerId !== actor.id && actor.role !== "admin")) {
      throw new PolicyDeniedError(
        `Access denied: only the job owner or an admin can modify or delete scheduled job "${job.name}".`,
      );
    }
    return job;
  }

  listScheduledJobs(actor: Actor): ScheduledJobWithRuns[] {
    return this.store
      .listScheduledJobs()
      .filter((job) => this.canViewScheduledJob(actor, job))
      .map((job) => ({
        ...job,
        recentRuns: this.store.listScheduledJobRuns(job.id, 5),
      }));
  }

  private async validateSlackTargetForJob(
    actor: Actor,
    channelId: string | undefined,
    channelName: string | undefined,
    classification: ClassificationId,
  ): Promise<{ channelId?: string; channelName?: string }> {
    const cleanId = channelId?.trim() || undefined;
    if (!cleanId) {
      return { channelId: undefined, channelName: undefined };
    }
    if (!/^[CGD][A-Z0-9]{5,}$/i.test(cleanId)) {
      throw new BadRequestError(
        `Invalid Slack channel ID "${cleanId}". Expected a Slack channel ID such as "C0123456789".`,
      );
    }
    let resolvedName = channelName?.trim() || undefined;
    if (this.slackAdapter) {
      const check = await this.slackAdapter.verifyChannelForClassification(cleanId, classification);
      if (!check.allowed) {
        this.store.recordAuditLog({
          actorId: actor.id,
          action: "schedule.slack_guard",
          target: check.channelName ? `#${check.channelName} (${cleanId})` : cleanId,
          allowed: false,
          reason: check.reason,
        });
        throw new PolicyDeniedError(check.reason);
      }
      resolvedName = resolvedName || check.channelName;
    }
    return { channelId: cleanId, channelName: resolvedName };
  }

  async createScheduledJob(
    actor: Actor,
    input: CreateScheduledJobInput,
  ): Promise<ScheduledJobWithRuns> {
    const name = input.name.trim();
    const prompt = input.prompt.trim();
    if (!name) throw new BadRequestError("Job name is required.");
    if (!prompt) throw new BadRequestError("Job prompt is required.");

    const cleanRepo = input.repo?.trim() || undefined;
    const decision = this.policyEngine.canCreateSession(actor, {
      visibility: input.visibility,
      classification: input.classification,
      repo: cleanRepo,
    });
    if (!decision.allowed) {
      this.store.recordAuditLog({
        actorId: actor.id,
        action: "schedule.create",
        target: `${name} (${input.classification}:${cleanRepo ?? "org-wide"})`,
        allowed: false,
        reason: decision.reason,
      });
      throw new PolicyDeniedError(decision.reason ?? "Scheduled job creation denied by policy.");
    }

    const slackTarget = await this.validateSlackTargetForJob(
      actor,
      input.slackChannelId,
      input.slackChannelName,
      input.classification,
    );

    let validated: { cronExpr: string; timezone: string; nextRunAt: string };
    try {
      validated = validateCronSchedule(input.cronExpr, input.timezone ?? "Asia/Tokyo");
    } catch (err) {
      throw new BadRequestError(err instanceof Error ? err.message : String(err));
    }

    const jobProvider = input.provider?.trim() || undefined;
    const jobModelId = input.modelId?.trim() || undefined;
    if (jobProvider || jobModelId) {
      const check = await validateModelSelection(
        this.models,
        jobProvider ?? this.config.llm.defaultProvider,
        jobModelId ?? this.config.llm.defaultModel,
      );
      if (!check.ok) {
        throw new BadRequestError(check.reason);
      }
    }

    const enabled = input.enabled ?? true;
    const job = this.store.createScheduledJob({
      name,
      cronExpr: validated.cronExpr,
      timezone: validated.timezone,
      enabled,
      repo: cleanRepo,
      baseBranch: input.baseBranch?.trim() || "main",
      visibility: input.visibility,
      classification: input.classification,
      provider: jobProvider,
      modelId: jobModelId,
      slackChannelId: slackTarget.channelId,
      slackChannelName: slackTarget.channelName,
      prompt,
      ownerId: actor.id,
      ownerName: actor.name,
      ownerRole: actor.role,
      ownerClassifications: [...actor.classifications],
      nextRunAt: enabled ? validated.nextRunAt : undefined,
    });

    this.store.recordAuditLog({
      actorId: actor.id,
      action: "schedule.create",
      target: `${job.name} [${job.cronExpr} ${job.timezone}]`,
      allowed: true,
    });

    return { ...job, recentRuns: [] };
  }

  async updateScheduledJob(
    actor: Actor,
    jobId: string,
    patch: Partial<{
      name: string;
      cronExpr: string;
      timezone: string;
      enabled: boolean;
      repo: string;
      baseBranch: string;
      visibility: SessionVisibility;
      classification: ClassificationId;
      provider: string;
      modelId: string;
      slackChannelId: string;
      slackChannelName: string;
      prompt: string;
    }>,
  ): Promise<ScheduledJobWithRuns> {
    const existing = this.requireManageScheduledJob(actor, jobId);

    const nextName = patch.name !== undefined ? patch.name.trim() : existing.name;
    const nextPrompt = patch.prompt !== undefined ? patch.prompt.trim() : existing.prompt;
    if (!nextName) throw new BadRequestError("Job name cannot be empty.");
    if (!nextPrompt) throw new BadRequestError("Job prompt cannot be empty.");

    const nextRepo =
      patch.repo !== undefined ? patch.repo.trim() || undefined : existing.repo;
    const nextVisibility = patch.visibility ?? existing.visibility;
    const nextClassification = patch.classification ?? existing.classification;

    const decision = this.policyEngine.canCreateSession(actor, {
      visibility: nextVisibility,
      classification: nextClassification,
      repo: nextRepo,
    });
    if (!decision.allowed) {
      throw new PolicyDeniedError(decision.reason ?? "Scheduled job update denied by policy.");
    }

    if (patch.provider !== undefined || patch.modelId !== undefined) {
      const nextProvider =
        (patch.provider !== undefined ? patch.provider.trim() : existing.provider) ||
        this.config.llm.defaultProvider;
      const nextModelId =
        (patch.modelId !== undefined ? patch.modelId.trim() : existing.modelId) ||
        this.config.llm.defaultModel;
      if ((patch.provider && patch.provider.trim()) || (patch.modelId && patch.modelId.trim())) {
        const check = await validateModelSelection(this.models, nextProvider, nextModelId);
        if (!check.ok) {
          throw new BadRequestError(check.reason);
        }
      }
    }

    const rawSlackChannelId =
      patch.slackChannelId !== undefined ? patch.slackChannelId : existing.slackChannelId;
    const rawSlackChannelName =
      patch.slackChannelName !== undefined
        ? patch.slackChannelName
        : patch.slackChannelId !== undefined && patch.slackChannelId.trim() !== existing.slackChannelId
          ? undefined
          : existing.slackChannelName;
    const slackTarget = await this.validateSlackTargetForJob(
      actor,
      rawSlackChannelId,
      rawSlackChannelName,
      nextClassification,
    );

    const nextCronExpr = patch.cronExpr !== undefined ? patch.cronExpr.trim() : existing.cronExpr;
    const nextTimezone = patch.timezone !== undefined ? patch.timezone.trim() : existing.timezone;
    const nextEnabled = patch.enabled !== undefined ? patch.enabled : existing.enabled;

    let validated: { cronExpr: string; timezone: string; nextRunAt: string };
    try {
      validated = validateCronSchedule(nextCronExpr, nextTimezone);
    } catch (err) {
      throw new BadRequestError(err instanceof Error ? err.message : String(err));
    }

    const scheduleChanged =
      validated.cronExpr !== existing.cronExpr ||
      validated.timezone !== existing.timezone ||
      nextEnabled !== existing.enabled;

    const nextRunAt = nextEnabled
      ? scheduleChanged || !existing.nextRunAt
        ? computeNextCronRun(validated.cronExpr, validated.timezone, new Date())
        : existing.nextRunAt
      : null;

    const updated = this.store.updateScheduledJob(jobId, {
      name: nextName,
      cronExpr: validated.cronExpr,
      timezone: validated.timezone,
      enabled: nextEnabled,
      repo: nextRepo ?? "",
      baseBranch: patch.baseBranch !== undefined ? patch.baseBranch.trim() || "main" : existing.baseBranch,
      visibility: nextVisibility,
      classification: nextClassification,
      provider: patch.provider !== undefined ? patch.provider.trim() || null : existing.provider ?? null,
      modelId: patch.modelId !== undefined ? patch.modelId.trim() || null : existing.modelId ?? null,
      slackChannelId: slackTarget.channelId ?? null,
      slackChannelName: slackTarget.channelName ?? null,
      prompt: nextPrompt,
      nextRunAt,
    })!;

    this.store.recordAuditLog({
      actorId: actor.id,
      action: "schedule.update",
      target: `${updated.name} [${updated.cronExpr} ${updated.timezone}] (${updated.enabled ? "enabled" : "paused"})`,
      allowed: true,
    });

    return {
      ...updated,
      recentRuns: this.store.listScheduledJobRuns(updated.id, 5),
    };
  }

  deleteScheduledJob(actor: Actor, jobId: string): { deleted: boolean } {
    const existing = this.requireManageScheduledJob(actor, jobId);
    const deleted = this.store.deleteScheduledJob(jobId);
    this.store.recordAuditLog({
      actorId: actor.id,
      action: "schedule.delete",
      target: `${existing.name} (${jobId})`,
      allowed: true,
    });
    return { deleted };
  }

  async runScheduledJobNow(
    actor: Actor,
    jobId: string,
    options?: { wait?: boolean },
  ): Promise<{ job: ScheduledJobWithRuns; session: SessionRecord; run: ScheduledJobRunRecord }> {
    const job = this.store.getScheduledJob(jobId);
    if (!job) throw new NotFoundError(`Scheduled job ${jobId} not found`);
    if (!this.canViewScheduledJob(actor, job)) {
      throw new PolicyDeniedError(`Access denied: cannot run scheduled job "${job.name}".`);
    }
    const decision = this.policyEngine.canCreateSession(actor, {
      visibility: job.visibility,
      classification: job.classification,
      repo: job.repo,
    });
    if (!decision.allowed) {
      throw new PolicyDeniedError(decision.reason ?? "Policy denied running this scheduled job.");
    }
    return this.executeScheduledJob(job, "manual", actor, options);
  }

  private async executeScheduledJob(
    job: ScheduledJobRecord,
    trigger: "schedule" | "manual",
    overrideActor?: Actor,
    options?: { wait?: boolean },
  ): Promise<{ job: ScheduledJobWithRuns; session: SessionRecord; run: ScheduledJobRunRecord }> {
    const runActor: Actor = overrideActor ?? {
      id: job.ownerId,
      name: job.ownerName,
      role: job.ownerRole,
      classifications: job.ownerClassifications,
    };
    const nowIso = new Date().toISOString();

    try {
      // Create the session first without submitting the prompt so any Slack thread binding
      // is established BEFORE the first assistant/PR/artifact event fires.
      const session = await this.createSession(runActor, {
        title: `[定期] ${job.name}`,
        repo: job.repo,
        baseBranch: job.baseBranch,
        visibility: job.visibility,
        classification: job.classification,
        provider: job.provider,
        modelId: job.modelId,
      });

      if (job.slackChannelId && this.slackAdapter) {
        try {
          const announced = await this.slackAdapter.announceScheduledSession({
            channelId: job.slackChannelId,
            jobName: job.name,
            trigger,
            sessionId: session.id,
            repo: job.repo,
            classification: job.classification,
            visibility: job.visibility,
          });
          const slackTargetLabel = announced.channelName
            ? `#${announced.channelName} (${job.slackChannelId})`
            : job.slackChannelId;
          const slackAudit = this.store.recordAuditLog({
            sessionId: session.id,
            actorId: runActor.id,
            action: "schedule.slack_post",
            target: slackTargetLabel,
            allowed: announced.posted,
            reason: announced.reason,
          });
          if (announced.blocked) {
            this.broadcast(
              session.id,
              this.store.appendEvent(session.id, "policy_audit", { audit: slackAudit }),
            );
          }
        } catch (slackErr) {
          const slackMsg = slackErr instanceof Error ? slackErr.message : String(slackErr);
          this.store.recordAuditLog({
            sessionId: session.id,
            actorId: runActor.id,
            action: "schedule.slack_post",
            target: job.slackChannelId,
            allowed: false,
            reason: slackMsg,
          });
        }
      }

      await this.sendMessage(runActor, session.id, job.prompt, {
        wait: options?.wait ?? false,
      });

      const run = this.store.recordScheduledJobRun({
        jobId: job.id,
        sessionId: session.id,
        trigger,
        status: "started",
      });

      const updated = this.store.updateScheduledJob(job.id, {
        lastRunAt: nowIso,
        lastSessionId: session.id,
        lastStatus: "success",
        lastError: null,
      })!;

      this.store.recordAuditLog({
        sessionId: session.id,
        actorId: runActor.id,
        action: "schedule.run",
        target: `${job.name} (${trigger})`,
        allowed: true,
      });

      return {
        job: { ...updated, recentRuns: this.store.listScheduledJobRuns(job.id, 5) },
        session,
        run,
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.store.recordScheduledJobRun({
        jobId: job.id,
        trigger,
        status: "failed",
        error: message,
      });
      this.store.updateScheduledJob(job.id, {
        lastRunAt: nowIso,
        lastStatus: "failed",
        lastError: message,
      });
      this.store.recordAuditLog({
        actorId: runActor.id,
        action: "schedule.run",
        target: `${job.name} (${trigger})`,
        allowed: false,
        reason: message,
      });
      throw err;
    }
  }

  listVisibleAuditLogs(actor: Actor, limit = 100) {
    const visibleSessionIds = new Set(this.listVisibleSessions(actor).map((s) => s.id));
    return this.store
      .listAuditLogs(undefined, limit)
      .filter((log) => !log.sessionId || visibleSessionIds.has(log.sessionId) || log.actorId === actor.id);
  }
}
