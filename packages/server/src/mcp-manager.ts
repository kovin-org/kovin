import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import path from "node:path";
import {
  redactProxyTokens,
  type Actor,
  type McpServerConfig,
  type McpServerStatus,
  type McpToolDescriptor,
} from "@kovin/core";

const MCP_PROTOCOL_VERSION = "2025-03-26";
const MAX_MCP_OUTPUT_CHARS = 32_000;

interface JsonRpcResponse {
  jsonrpc?: string;
  id?: number | string | null;
  result?: unknown;
  error?: { code?: number; message?: string; data?: unknown };
}

interface RawMcpTool {
  name?: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
}

interface McpClientTransport {
  connect(): Promise<void>;
  listTools(): Promise<RawMcpTool[]>;
  callTool(name: string, args: Record<string, unknown>, timeoutMs: number): Promise<{
    content?: Array<{ type?: string; text?: string; mimeType?: string; resource?: { uri?: string; text?: string } }>;
    isError?: boolean;
  }>;
  close(): Promise<void>;
}

function globToRegExp(pattern: string): RegExp {
  const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*");
  return new RegExp(`^${escaped}$`, "i");
}

export function matchMcpToolPattern(toolName: string, pattern: string): boolean {
  const clean = pattern.trim();
  if (!clean) return false;
  return globToRegExp(clean).test(toolName);
}

export function sanitizeToolNameSegment(raw: string): string {
  return raw
    .trim()
    .replace(/[^a-zA-Z0-9_-]+/g, "_")
    .replace(/^_+|_+$/g, "") || "tool";
}

export function buildMcpQualifiedToolName(serverName: string, toolName: string): string {
  const s = sanitizeToolNameSegment(serverName);
  const t = sanitizeToolNameSegment(toolName);
  const full = `mcp__${s}__${t}`;
  return full.length <= 64 ? full : full.slice(0, 64);
}

export function normalizeMcpInputSchema(raw?: Record<string, unknown>): Record<string, unknown> {
  if (!raw || typeof raw !== "object") {
    return { type: "object", properties: {} };
  }
  const clone: Record<string, unknown> = { ...raw };
  delete clone.$schema;
  if (clone.type !== "object") {
    clone.type = "object";
  }
  if (!clone.properties || typeof clone.properties !== "object") {
    clone.properties = {};
  }
  return clone;
}

export function expandEnvTemplates(
  record: Record<string, string>,
  env: Record<string, string | undefined>,
): { expanded: Record<string, string>; missingVars: string[] } {
  const expanded: Record<string, string> = {};
  const missing = new Set<string>();
  for (const [k, rawVal] of Object.entries(record)) {
    expanded[k] = rawVal.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (_m, varName: string) => {
      const val = env[varName]?.trim();
      if (!val) {
        missing.add(varName);
        return "";
      }
      return val;
    });
  }
  return { expanded, missingVars: [...missing] };
}

function sanitizeTargetLabel(cfg: McpServerConfig): string {
  if (cfg.transport === "http") {
    if (!cfg.url) return "(missing url)";
    try {
      const u = new URL(cfg.url);
      return `${u.origin}${u.pathname}`;
    } catch {
      return cfg.url;
    }
  }
  return cfg.command ? `${cfg.command}${cfg.args.length > 0 ? ` ${cfg.args.join(" ")}` : ""}` : "(missing command)";
}

function parseStreamableHttpRpcResponse(rawBody: string, expectedId: number): JsonRpcResponse | undefined {
  const trimmed = rawBody.trim();
  if (!trimmed) return undefined;
  if (trimmed.startsWith("{")) {
    return JSON.parse(trimmed) as JsonRpcResponse;
  }
  let fallback: JsonRpcResponse | undefined;
  for (const line of trimmed.split(/\r?\n/)) {
    if (!line.startsWith("data:")) continue;
    const jsonStr = line.slice(5).trim();
    if (!jsonStr) continue;
    try {
      const parsed = JSON.parse(jsonStr) as JsonRpcResponse;
      if (parsed.id === expectedId) return parsed;
      fallback = parsed;
    } catch {
      // ignore non-JSON SSE comments/pings
    }
  }
  return fallback;
}

class HttpMcpClient implements McpClientTransport {
  private readonly url: string;
  private readonly headers: Record<string, string>;
  private readonly defaultTimeoutMs: number;
  private readonly fetchImpl: typeof fetch;
  private sessionId?: string;
  private nextId = 1;

  constructor(options: {
    url: string;
    headers: Record<string, string>;
    timeoutMs: number;
    fetchImpl?: typeof fetch;
  }) {
    this.url = options.url;
    this.headers = options.headers;
    this.defaultTimeoutMs = options.timeoutMs;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  private async rpc(method: string, params: Record<string, unknown>, timeoutMs: number): Promise<unknown> {
    const id = this.nextId++;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await this.fetchImpl(this.url, {
        method: "POST",
        signal: controller.signal,
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          ...(this.sessionId ? { "mcp-session-id": this.sessionId } : {}),
          ...this.headers,
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id,
          method,
          params,
        }),
      });

      const returnedSessionId = res.headers.get("mcp-session-id");
      if (returnedSessionId) {
        this.sessionId = returnedSessionId;
      }

      if (!res.ok) {
        const errBody = await res.text().catch(() => "");
        throw new Error(`HTTP ${res.status}${errBody ? `: ${errBody.slice(0, 200)}` : ""}`);
      }

      const raw = await res.text();
      const parsed = parseStreamableHttpRpcResponse(raw, id);
      if (!parsed) {
        throw new Error(`Empty or unparseable MCP HTTP response for ${method}`);
      }
      if (parsed.error) {
        throw new Error(parsed.error.message ?? `MCP JSON-RPC error (${parsed.error.code ?? "unknown"})`);
      }
      return parsed.result;
    } finally {
      clearTimeout(timer);
    }
  }

  private async notify(method: string, params: Record<string, unknown> = {}): Promise<void> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5_000);
    try {
      await this.fetchImpl(this.url, {
        method: "POST",
        signal: controller.signal,
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          ...(this.sessionId ? { "mcp-session-id": this.sessionId } : {}),
          ...this.headers,
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          method,
          params,
        }),
      });
    } catch {
      // Best-effort notification (some stateless servers ignore notifications)
    } finally {
      clearTimeout(timer);
    }
  }

  async connect(): Promise<void> {
    await this.rpc(
      "initialize",
      {
        protocolVersion: MCP_PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: "kovin", version: "0.1.0" },
      },
      this.defaultTimeoutMs,
    );
    await this.notify("notifications/initialized", {});
  }

  async listTools(): Promise<RawMcpTool[]> {
    const res = (await this.rpc("tools/list", {}, this.defaultTimeoutMs)) as
      | { tools?: RawMcpTool[] }
      | undefined;
    return Array.isArray(res?.tools) ? res.tools : [];
  }

  async callTool(name: string, args: Record<string, unknown>, timeoutMs: number) {
    const res = (await this.rpc(
      "tools/call",
      { name, arguments: args },
      timeoutMs,
    )) as {
      content?: Array<{ type?: string; text?: string; mimeType?: string; resource?: { uri?: string; text?: string } }>;
      isError?: boolean;
    };
    return res ?? { content: [] };
  }

  async close(): Promise<void> {
    if (!this.sessionId) return;
    const sid = this.sessionId;
    this.sessionId = undefined;
    try {
      await this.fetchImpl(this.url, {
        method: "DELETE",
        headers: {
          "mcp-session-id": sid,
          ...this.headers,
        },
      });
    } catch {
      // best-effort session teardown
    }
  }
}

class StdioMcpClient implements McpClientTransport {
  private readonly command: string;
  private readonly args: string[];
  private readonly extraEnv: Record<string, string>;
  private readonly defaultTimeoutMs: number;
  private child?: ChildProcessWithoutNullStreams;
  private stdoutBuffer = "";
  private stderrTail = "";
  private nextId = 1;
  private readonly pending = new Map<
    number,
    {
      resolve: (val: unknown) => void;
      reject: (err: Error) => void;
      timer: NodeJS.Timeout;
    }
  >();

  constructor(options: {
    command: string;
    args: string[];
    env: Record<string, string>;
    timeoutMs: number;
  }) {
    this.command = options.command;
    this.args = options.args;
    this.extraEnv = options.env;
    this.defaultTimeoutMs = options.timeoutMs;
  }

  private ensureProcess(): ChildProcessWithoutNullStreams {
    if (this.child && !this.child.killed && this.child.exitCode === null) {
      return this.child;
    }

    // Zero-credential hygiene: pass only minimal OS runtime env + explicitly configured server env vars
    const childEnv: Record<string, string> = {
      PATH: process.env.PATH ?? process.env.Path ?? "",
      ...(process.env.HOME ? { HOME: process.env.HOME } : {}),
      ...(process.env.USERPROFILE ? { USERPROFILE: process.env.USERPROFILE } : {}),
      ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}),
      ...(process.env.TEMP ? { TEMP: process.env.TEMP } : {}),
      ...(process.env.TMP ? { TMP: process.env.TMP } : {}),
      ...(process.platform === "win32"
        ? {
            PATHEXT: process.env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD",
            COMSPEC: process.env.COMSPEC ?? "",
          }
        : {}),
      ...this.extraEnv,
    };

    const needsWinShell =
      process.platform === "win32" &&
      !path.isAbsolute(this.command) &&
      !this.command.toLowerCase().endsWith(".exe") &&
      this.command.toLowerCase() !== "node";

    const child = spawn(this.command, this.args, {
      env: childEnv,
      stdio: ["pipe", "pipe", "pipe"],
      shell: needsWinShell,
    });

    this.stdoutBuffer = "";
    this.stderrTail = "";

    child.stdout.on("data", (chunk: Buffer) => {
      this.stdoutBuffer += chunk.toString("utf8");
      while (true) {
        const nlIdx = this.stdoutBuffer.indexOf("\n");
        if (nlIdx < 0) break;
        const line = this.stdoutBuffer.slice(0, nlIdx).trim();
        this.stdoutBuffer = this.stdoutBuffer.slice(nlIdx + 1);
        if (!line) continue;
        let msg: JsonRpcResponse;
        try {
          msg = JSON.parse(line) as JsonRpcResponse;
        } catch {
          continue;
        }
        if (typeof msg.id === "number") {
          const entry = this.pending.get(msg.id);
          if (entry) {
            clearTimeout(entry.timer);
            this.pending.delete(msg.id);
            if (msg.error) {
              entry.reject(
                new Error(msg.error.message ?? `MCP stdio error (${msg.error.code ?? "unknown"})`),
              );
            } else {
              entry.resolve(msg.result);
            }
          }
        }
      }
    });

    child.stderr.on("data", (chunk: Buffer) => {
      this.stderrTail = `${this.stderrTail}${chunk.toString("utf8")}`.slice(-2000);
    });

    const rejectAll = (reason: string) => {
      for (const [id, entry] of this.pending.entries()) {
        clearTimeout(entry.timer);
        entry.reject(new Error(reason));
        this.pending.delete(id);
      }
    };

    child.on("error", (err) => {
      rejectAll(`MCP stdio process error (${this.command}): ${err.message}`);
    });
    child.on("exit", (code, signal) => {
      const detail = this.stderrTail.trim() ? ` — ${this.stderrTail.trim().slice(-300)}` : "";
      rejectAll(`MCP stdio process exited (code=${code ?? "null"}, signal=${signal ?? "none"})${detail}`);
    });

    this.child = child;
    return child;
  }

  private rpc(method: string, params: Record<string, unknown>, timeoutMs: number): Promise<unknown> {
    const child = this.ensureProcess();
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`MCP stdio request "${method}" timed out after ${timeoutMs}ms`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });
  }

  private notify(method: string, params: Record<string, unknown> = {}): void {
    if (!this.child || this.child.killed || this.child.exitCode !== null) return;
    this.child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method, params })}\n`);
  }

  async connect(): Promise<void> {
    this.ensureProcess();
    await this.rpc(
      "initialize",
      {
        protocolVersion: MCP_PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: "kovin", version: "0.1.0" },
      },
      this.defaultTimeoutMs,
    );
    this.notify("notifications/initialized", {});
  }

  async listTools(): Promise<RawMcpTool[]> {
    const res = (await this.rpc("tools/list", {}, this.defaultTimeoutMs)) as
      | { tools?: RawMcpTool[] }
      | undefined;
    return Array.isArray(res?.tools) ? res.tools : [];
  }

  async callTool(name: string, args: Record<string, unknown>, timeoutMs: number) {
    const res = (await this.rpc(
      "tools/call",
      { name, arguments: args },
      timeoutMs,
    )) as {
      content?: Array<{ type?: string; text?: string; mimeType?: string; resource?: { uri?: string; text?: string } }>;
      isError?: boolean;
    };
    return res ?? { content: [] };
  }

  async close(): Promise<void> {
    for (const [id, entry] of this.pending.entries()) {
      clearTimeout(entry.timer);
      entry.reject(new Error("MCP stdio client closed"));
      this.pending.delete(id);
    }
    const child = this.child;
    this.child = undefined;
    if (child && !child.killed && child.exitCode === null) {
      try {
        child.kill();
      } catch {
        // ignore
      }
    }
  }
}

interface ManagedMcpServer {
  name: string;
  config: McpServerConfig;
  client?: McpClientTransport;
  status: McpServerStatus["status"];
  error?: string;
  tools: McpToolDescriptor[];
}

export interface KovinMcpManagerOptions {
  servers: Record<string, McpServerConfig>;
  env?: Record<string, string | undefined>;
  fetchImpl?: typeof fetch;
}

/**
 * Host-side MCP Client Manager with classification-scoped RBAC.
 * - Connects to Streamable HTTP & stdio MCP servers on the Control Plane host (never inside sandboxes)
 * - Expands `${ENV_VAR}` secrets strictly on the host
 * - Enforces `allowedClassifications`, `allowedTools`, and `deniedTools` at both discovery and call time
 */
export class KovinMcpManager {
  private readonly managed = new Map<string, ManagedMcpServer>();
  private readonly env: Record<string, string | undefined>;
  private readonly fetchImpl?: typeof fetch;

  constructor(options: KovinMcpManagerOptions) {
    this.env = options.env ?? process.env;
    this.fetchImpl = options.fetchImpl;
    for (const [name, config] of Object.entries(options.servers)) {
      this.managed.set(name, {
        name,
        config,
        status: config.enabled ? "idle" : "disabled",
        tools: [],
      });
    }
  }

  async start(): Promise<void> {
    const names = [...this.managed.keys()];
    await Promise.allSettled(names.map((name) => this.connectServer(name)));
  }

  async stop(): Promise<void> {
    await Promise.allSettled(
      [...this.managed.values()].map(async (entry) => {
        if (entry.client) {
          await entry.client.close();
          entry.client = undefined;
        }
        if (entry.config.enabled) {
          entry.status = "idle";
        }
      }),
    );
  }

  async refreshAll(): Promise<void> {
    await Promise.allSettled([...this.managed.keys()].map((name) => this.connectServer(name)));
  }

  async connectServer(name: string): Promise<void> {
    const entry = this.managed.get(name);
    if (!entry) return;
    if (!entry.config.enabled) {
      entry.status = "disabled";
      entry.error = undefined;
      entry.tools = [];
      return;
    }

    if (entry.client) {
      await entry.client.close().catch(() => {});
      entry.client = undefined;
    }

    try {
      let client: McpClientTransport;
      if (entry.config.transport === "http") {
        if (!entry.config.url) {
          throw new Error(`MCP server "${name}" (http) is missing "url".`);
        }
        const { expanded, missingVars } = expandEnvTemplates(entry.config.headers, this.env);
        if (missingVars.length > 0) {
          throw new Error(`Missing required environment variable(s): ${missingVars.join(", ")}`);
        }
        client = new HttpMcpClient({
          url: entry.config.url,
          headers: expanded,
          timeoutMs: entry.config.timeoutMs,
          fetchImpl: this.fetchImpl,
        });
      } else {
        if (!entry.config.command) {
          throw new Error(`MCP server "${name}" (stdio) is missing "command".`);
        }
        const { expanded, missingVars } = expandEnvTemplates(entry.config.env, this.env);
        if (missingVars.length > 0) {
          throw new Error(`Missing required environment variable(s): ${missingVars.join(", ")}`);
        }
        client = new StdioMcpClient({
          command: entry.config.command,
          args: entry.config.args,
          env: expanded,
          timeoutMs: entry.config.timeoutMs,
        });
      }

      await client.connect();
      const rawTools = await client.listTools();
      const filtered: McpToolDescriptor[] = [];
      for (const raw of rawTools) {
        const toolName = raw.name?.trim();
        if (!toolName) continue;
        if (!this.isToolNamePermitted(entry.config, toolName)) continue;
        filtered.push({
          serverName: name,
          toolName,
          qualifiedName: buildMcpQualifiedToolName(name, toolName),
          description: (raw.description ?? `MCP tool "${toolName}" from server "${name}"`).trim(),
          inputSchema: normalizeMcpInputSchema(raw.inputSchema),
          allowSubagents: entry.config.allowSubagents,
        });
      }

      entry.client = client;
      entry.tools = filtered;
      entry.status = "connected";
      entry.error = undefined;
    } catch (err) {
      entry.tools = [];
      entry.status = "error";
      entry.error = err instanceof Error ? err.message : String(err);
    }
  }

  private isToolNamePermitted(config: McpServerConfig, toolName: string): boolean {
    if (config.deniedTools.some((pat) => matchMcpToolPattern(toolName, pat))) {
      return false;
    }
    if (config.allowedTools.length === 0) return true;
    return config.allowedTools.some((pat) => matchMcpToolPattern(toolName, pat));
  }

  isServerAllowedForClassification(serverName: string, classification: string): boolean {
    const entry = this.managed.get(serverName);
    if (!entry || !entry.config.enabled) return false;
    if (entry.config.allowedClassifications.length === 0) return true;
    return entry.config.allowedClassifications.includes(classification);
  }

  getToolsForClassification(classification: string): McpToolDescriptor[] {
    const result: McpToolDescriptor[] = [];
    for (const entry of this.managed.values()) {
      if (entry.status !== "connected") continue;
      if (!this.isServerAllowedForClassification(entry.name, classification)) continue;
      result.push(...entry.tools);
    }
    return result;
  }

  listStatusesForActor(actor: Actor): McpServerStatus[] {
    const statuses: McpServerStatus[] = [];
    for (const entry of this.managed.values()) {
      const clsList = entry.config.allowedClassifications;
      const visible =
        actor.role === "admin" ||
        clsList.length === 0 ||
        clsList.some((c) => actor.classifications.includes(c));
      if (!visible) continue;
      statuses.push({
        name: entry.name,
        enabled: entry.config.enabled,
        transport: entry.config.transport,
        description: entry.config.description,
        target: sanitizeTargetLabel(entry.config),
        allowedClassifications: [...clsList],
        allowSubagents: entry.config.allowSubagents,
        status: entry.status,
        error: entry.error,
        tools: entry.tools.map((t) => ({
          name: t.toolName,
          qualifiedName: t.qualifiedName,
          description: t.description,
        })),
      });
    }
    return statuses;
  }

  async callTool(params: {
    serverName: string;
    toolName: string;
    args: Record<string, unknown>;
    classification: string;
  }): Promise<{ text: string; isError: boolean }> {
    const entry = this.managed.get(params.serverName);
    if (!entry || !entry.config.enabled) {
      throw new Error(`MCP server "${params.serverName}" is not enabled.`);
    }
    if (!this.isServerAllowedForClassification(params.serverName, params.classification)) {
      throw new Error(
        `MCP server "${params.serverName}" is denied for session classification "${params.classification}".`,
      );
    }
    if (!this.isToolNamePermitted(entry.config, params.toolName)) {
      throw new Error(
        `Tool "${params.toolName}" on MCP server "${params.serverName}" is denied by tool policy.`,
      );
    }
    if (!entry.client || entry.status !== "connected") {
      await this.connectServer(params.serverName);
    }
    if (!entry.client || entry.status !== "connected") {
      throw new Error(
        `MCP server "${params.serverName}" is unavailable: ${entry.error ?? "not connected"}`,
      );
    }

    const res = await entry.client.callTool(params.toolName, params.args, entry.config.timeoutMs);
    const parts: string[] = [];
    for (const block of res.content ?? []) {
      if (block.type === "text" && typeof block.text === "string") {
        parts.push(block.text);
      } else if (block.type === "resource" && block.resource) {
        const uri = block.resource.uri ? `[resource: ${block.resource.uri}]\n` : "";
        parts.push(`${uri}${block.resource.text ?? ""}`.trim());
      } else if (block.type === "image") {
        parts.push(`[MCP returned binary image (${block.mimeType ?? "image"})]`);
      }
    }

    const rawText = redactProxyTokens(parts.join("\n\n").trim() || "(empty MCP tool output)");
    const truncated = rawText.length > MAX_MCP_OUTPUT_CHARS;
    const text = truncated
      ? `${rawText.slice(0, MAX_MCP_OUTPUT_CHARS)}\n\n[Truncated MCP output to ${MAX_MCP_OUTPUT_CHARS} chars]`
      : rawText;

    return {
      text,
      isError: Boolean(res.isError),
    };
  }
}
