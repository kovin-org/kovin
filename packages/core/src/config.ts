import fs from "node:fs";
import path from "node:path";
import YAML from "yaml";
import { z } from "zod";
import type { Actor, ClassificationPolicy } from "./types.js";

const actorSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  role: z.enum(["admin", "employee", "partner"]),
  classifications: z.array(z.string().min(1)).min(1),
});

const classificationPolicySchema = z.object({
  label: z.string().min(1),
  level: z.number().int().nonnegative(),
});

export const mcpServerConfigSchema = z.object({
  enabled: z.boolean().default(true),
  /** Transport protocol: "http" (Streamable HTTP JSON-RPC) or "stdio" (local child process) */
  transport: z.enum(["http", "stdio"]).default("http"),
  /** Endpoint URL for transport: "http" (e.g. "https://mcp.context7.com/mcp") */
  url: z.string().min(1).optional(),
  /** Extra HTTP headers for transport: "http"; values support "${ENV_VAR}" expansion from host env */
  headers: z.record(z.string(), z.string()).default({}),
  /** Executable command for transport: "stdio" (e.g. "npx", "node", "uvx") */
  command: z.string().min(1).optional(),
  /** Arguments for transport: "stdio" */
  args: z.array(z.string()).default([]),
  /** Environment variables for transport: "stdio"; values support "${ENV_VAR}" expansion from host env */
  env: z.record(z.string(), z.string()).default({}),
  /**
   * Information classification RBAC:
   * - Empty [] (default): available to all classifications
   * - Non-empty (e.g. ["employee"]): ONLY sessions with matching classification may see or invoke tools
   */
  allowedClassifications: z.array(z.string().min(1)).default([]),
  /** Optional allowlist of tool names (supports "*" wildcards). Empty allows all tools on the server. */
  allowedTools: z.array(z.string().min(1)).default([]),
  /** Optional denylist of tool names (supports "*" wildcards). Takes precedence over allowedTools. */
  deniedTools: z.array(z.string().min(1)).default([]),
  /** Allow spawned subagents inside a permitted session to invoke tools from this MCP server */
  allowSubagents: z.boolean().default(false),
  /** Per-call timeout in milliseconds (default 30000) */
  timeoutMs: z.number().int().positive().default(30_000),
  /** Optional human-readable description shown in Web UI */
  description: z.string().optional(),
});

export type McpServerConfig = z.infer<typeof mcpServerConfigSchema>;

export const kovinConfigSchema = z.object({
  server: z
    .object({
      host: z.string().default("127.0.0.1"),
      port: z.number().int().positive().default(4310),
      dataDir: z.string().default(".kovin-data"),
    })
    .prefault({}),
  proxy: z
    .object({
      host: z.string().default("0.0.0.0"),
      port: z.number().int().positive().default(4311),
      sandboxReachableHost: z.string().default("host.docker.internal"),
      allowedConnectDomains: z
        .array(z.string().min(1))
        .default([
          "registry.npmjs.org",
          "pypi.org",
          "files.pythonhosted.org",
          "proxy.golang.org",
          "sum.golang.org",
          "crates.io",
        ]),
    })
    .prefault({}),
  preview: z
    .object({
      port: z.number().int().positive().default(4312),
    })
    .prefault({}),
  sandbox: z
    .object({
      provider: z.enum(["docker", "mock"]).default("docker"),
      baseImage: z.string().default("kovin-sandbox:base"),
      browserImage: z.string().default("kovin-sandbox:browser"),
      internalNetworkName: z.string().default("kovin-sandbox-internal"),
      proxyNetworkName: z.string().default("kovin-sandbox-proxy"),
      idleTimeoutMinutes: z.number().int().positive().default(30),
      memoryLimitMb: z.number().int().positive().default(4096),
      cpuCount: z.number().positive().default(2),
    })
    .prefault({}),
  llm: z
    .object({
      defaultProvider: z.string().default("openai-codex"),
      defaultModel: z.string().default("gpt-6.2-sol"),
      defaultThinkingLevel: z
        .enum(["off", "minimal", "low", "medium", "high", "xhigh", "max"])
        .default("medium"),
      subagentProvider: z.string().default("openai-codex"),
      subagentModel: z.string().default("gpt-6-luna"),
    })
    .prefault({}),
  github: z
    .object({
      /** Optional global repository allowlist (e.g. ["kovin-org/*"]). Empty allows all repos accessible by the PAT. */
      allowedRepos: z.array(z.string().min(1)).default([]),
      protectedBranches: z.array(z.string().min(1)).default(["main", "master"]),
      credentialEnvVars: z
        .record(z.string(), z.string())
        .default({
          personal: "KOVIN_GITHUB_PAT_PERSONAL",
          employee: "KOVIN_GITHUB_PAT_EMPLOYEE",
          partner: "KOVIN_GITHUB_PAT_PARTNER",
          public: "KOVIN_GITHUB_PAT_PUBLIC",
        }),
    })
    .prefault({}),
  policy: z
    .object({
      // "all": allow push/PR across all repos permitted by github.allowedRepos (or PAT scope when empty)
      // "session-repo": allow read across allowedRepos, restrict push/PR strictly to the session's assigned repo (when set)
      writeScope: z.enum(["all", "session-repo", "classification"]).default("all"),
      classifications: z.record(z.string(), classificationPolicySchema).default({
        partner: {
          label: "パートナー可",
          level: 1,
        },
        employee: {
          label: "正社員限定",
          level: 2,
        },
      }),
    })
    .prefault({}),
  auth: z
    .object({
      provider: z.enum(["dev-persona", "oidc"]).default("dev-persona"),
      devPersonas: z
        .array(actorSchema)
        .default([
          {
            id: "user-me",
            name: "Me (Admin)",
            role: "admin",
            classifications: ["partner", "employee"],
          },
          {
            id: "user-employee",
            name: "Employee (正社員)",
            role: "employee",
            classifications: ["partner", "employee"],
          },
          {
            id: "user-partner",
            name: "Partner (業務委託)",
            role: "partner",
            classifications: ["partner"],
          },
        ]),
      oidc: z
        .object({
          /** OIDC Issuer URL (e.g. http://127.0.0.1:8088/realms/kovin or https://your-org.okta.com/oauth2/default) */
          issuerUrl: z.string().default("http://127.0.0.1:8088/realms/kovin"),
          clientIdEnvVar: z.string().default("OIDC_CLIENT_ID"),
          clientSecretEnvVar: z.string().default("OIDC_CLIENT_SECRET"),
          sessionSecretEnvVar: z.string().default("KOVIN_SESSION_SECRET"),
          /** Redirect URI registered at the IdP */
          callbackUrl: z.string().default("http://127.0.0.1:4310/auth/callback"),
          scopes: z.array(z.string().min(1)).default(["openid", "profile", "email"]),
          /** Claim name containing IdP groups (Okta & Keycloak both commonly use "groups") */
          groupsClaim: z.string().default("groups"),
          /** Group names granting employee classification (normalized with optional leading "/" stripped for Keycloak) */
          employeeGroups: z.array(z.string().min(1)).default(["kovin-employees"]),
          /** Optional email domains that also grant employee classification (e.g. ["my-company.com"]) */
          employeeEmailDomains: z.array(z.string().min(1)).default([]),
          /** Emails granted admin role */
          adminEmails: z.array(z.string().min(1)).default([]),
          employeeClassification: z.string().default("employee"),
          partnerClassification: z.string().default("partner"),
          sessionTtlHours: z.number().positive().default(24),
          providerLabel: z.string().default("SSO (OIDC)"),
        })
        .prefault({}),
    })
    .prefault({}),
  slack: z
    .object({
      /** "auto" enables Slack whenever bot & app tokens are present in env */
      mode: z.enum(["auto", "enabled", "disabled"]).default("auto"),
      botTokenEnvVar: z.string().default("SLACK_BOT_TOKEN"),
      appTokenEnvVar: z.string().default("SLACK_APP_TOKEN"),
      /** When non-empty, every non-bot member in a channel must have an email in one of these domains to qualify as employee */
      employeeEmailDomains: z.array(z.string().min(1)).default([]),
      /** Explicit Slack User IDs (e.g. "U0123ABCD") treated as partners/contractors */
      partnerUserIds: z.array(z.string().min(1)).default([]),
      employeeClassification: z.string().default("employee"),
      partnerClassification: z.string().default("partner"),
      /** Fail closed to partner classification if Slack member inspection fails */
      failClosedToPartner: z.boolean().default(true),
      /**
       * Require one-time Slack <-> SSO Account Linking before starting/continuing sessions via Slack.
       * - "auto" (default): enforced whenever auth.provider === "oidc"
       * - "always": always require account linking
       * - "never": disable account linking check
       */
      requireAccountLink: z.enum(["auto", "always", "never"]).default("auto"),
      /** Route direct messages (DMs) directly into the caller's persistent personal OptChat single session */
      dmSingleSession: z.boolean().default(true),
    })
    .prefault({}),
  web: z
    .object({
      enabled: z.boolean().default(true),
      /**
       * Claude Code-style URL provenance policy for host-side `web_fetch`:
       * - "grounded" (default): allow URLs pasted by the user in chat, returned by `web_search` in this session,
       *                         or matching `allowedFetchDomains` (blocks LLM-synthesized exfiltration URLs)
       * - "allowlist": allow ONLY `allowedFetchDomains`
       * - "public": allow any public HTTPS URL (always enforces SSRF/private-IP blocking & GET-only)
       */
      fetchPolicy: z.enum(["grounded", "allowlist", "public"]).default("grounded"),
      /** Domains always allowed for host-side `web_fetch` (supports wildcards like "*.github.io") */
      allowedFetchDomains: z
        .array(z.string().min(1))
        .default([
          "developer.mozilla.org",
          "docs.github.com",
          "raw.githubusercontent.com",
          "nodejs.org",
          "react.dev",
          "vite.dev",
          "typescriptlang.org",
          "www.typescriptlang.org",
          "docs.python.org",
          "pkg.go.dev",
          "doc.rust-lang.org",
          "zenn.dev",
          "qiita.com",
        ]),
      /** Domains always denied for `web_fetch` regardless of `fetchPolicy` */
      blockedFetchDomains: z.array(z.string().min(1)).default([]),
      /** Search backend: "auto" picks tavily -> brave -> exa -> searxng -> exa-mcp (zero-key default, OpenCode-style) */
      searchProvider: z.enum(["auto", "tavily", "brave", "exa", "searxng", "exa-mcp"]).default("auto"),
      tavilyApiKeyEnvVar: z.string().default("TAVILY_API_KEY"),
      braveApiKeyEnvVar: z.string().default("BRAVE_API_KEY"),
      exaApiKeyEnvVar: z.string().default("EXA_API_KEY"),
      searxngUrlEnvVar: z.string().default("SEARXNG_URL"),
      maxFetchChars: z.number().int().positive().default(24_000),
    })
    .prefault({}),
  mcpServers: z.record(z.string(), mcpServerConfigSchema).default({}),
});

export type KovinConfig = z.infer<typeof kovinConfigSchema>;

export function getDefaultConfig(): KovinConfig {
  return kovinConfigSchema.parse({});
}

export function findWorkspaceRoot(startDir: string = process.cwd()): string | undefined {
  let dir = path.resolve(startDir);
  while (true) {
    if (
      fs.existsSync(path.join(dir, "pnpm-workspace.yaml")) ||
      fs.existsSync(path.join(dir, "kovin.config.yaml"))
    ) {
      return dir;
    }
    const parent = path.dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}

export function resolveKovinBaseDir(cwd?: string): string {
  if (cwd) return path.resolve(cwd);
  const start = process.env.INIT_CWD || process.cwd();
  return findWorkspaceRoot(start) ?? path.resolve(start);
}

export function loadEnvFiles(baseDir: string): string[] {
  const loaded: string[] = [];
  if (typeof process.loadEnvFile !== "function") {
    return loaded;
  }
  // Node's process.loadEnvFile() never overwrites existing process.env keys,
  // so loading .env.local before .env guarantees: shell env > .env.local > .env
  for (const filename of [".env.local", ".env"]) {
    const filePath = path.join(baseDir, filename);
    if (fs.existsSync(filePath)) {
      process.loadEnvFile(filePath);
      loaded.push(filePath);
    }
  }
  return loaded;
}

export function loadConfig(configPath?: string, cwd?: string): KovinConfig {
  const baseDir = resolveKovinBaseDir(cwd);
  loadEnvFiles(baseDir);

  const resolved = configPath
    ? path.resolve(process.env.INIT_CWD ?? process.cwd(), configPath)
    : path.resolve(baseDir, process.env.KOVIN_CONFIG ?? "kovin.config.yaml");

  const configRootDir = fs.existsSync(resolved) ? path.dirname(resolved) : baseDir;
  if (configRootDir !== baseDir) {
    loadEnvFiles(configRootDir);
  }
  const parsedConfig = fs.existsSync(resolved)
    ? kovinConfigSchema.parse(YAML.parse(fs.readFileSync(resolved, "utf8")) ?? {})
    : getDefaultConfig();

  // Always resolve relative dataDir against the workspace/config root so CLI and server share one store
  if (!path.isAbsolute(parsedConfig.server.dataDir)) {
    parsedConfig.server.dataDir = path.resolve(configRootDir, parsedConfig.server.dataDir);
  }

  return parsedConfig;
}

export type ClassificationMap = Record<string, ClassificationPolicy>;
export type DevPersonaList = Actor[];
