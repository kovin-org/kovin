import http from "node:http";
import https from "node:https";
import net from "node:net";
import { URL } from "node:url";
import {
  hashProxyToken,
  matchDomainPattern,
  matchRepoPattern,
  type GitHubCredentialProvider,
  type ProxyPolicy,
  type PullRequestRecord,
} from "@kovin/core";
import {
  ZERO_OID,
  parseReceivePackCommands,
  validateReceivePackCommands,
} from "./git-pktline.js";

export interface ProxyAuditEvent {
  sessionId?: string;
  actorId?: string;
  action: string;
  target: string;
  allowed: boolean;
  reason?: string;
}

export interface ProxyPullRequestHookPayload {
  sessionId: string;
  repo: string;
  prNumber: number;
  url: string;
  title: string;
  headBranch: string;
  baseBranch: string;
  state: PullRequestRecord["state"];
}

export interface OutboundProxyOptions {
  host?: string;
  port?: number;
  credentialProvider: GitHubCredentialProvider;
  upstreamGitOrigin?: string; // Default: https://github.com
  upstreamApiOrigin?: string; // Default: https://api.github.com
  /** Optional ports allowed for CONNECT tunneling (defaults to [443]). */
  allowedConnectPorts?: number[];
  /** Deduplication window (ms) for allowed CONNECT audit logs per session+target (default 30000ms). */
  allowedConnectAuditWindowMs?: number;
  /**
   * Optional force-push ancestry verifier for existing branch updates.
   * Return `true` if the push is a non-fast-forward (force) push that should be blocked.
   */
  detectForcePush?: (params: {
    repo: string;
    oldOid: string;
    newOid: string;
    token?: string;
  }) => Promise<boolean>;
  onAudit?: (event: ProxyAuditEvent) => void;
  onPullRequestCreated?: (pr: ProxyPullRequestHookPayload) => void;
}

function isPrivateOrIpHost(hostname: string): boolean {
  const lower = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (lower === "localhost" || lower.endsWith(".local") || lower.endsWith(".internal")) {
    return true;
  }
  if (net.isIP(lower) !== 0) {
    return true;
  }
  return false;
}

function readRequestBody(req: http.IncomingMessage, maxBytes = 64 * 1024 * 1024): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on("data", (chunk: Buffer) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error("Request body exceeded proxy limit"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

function parseProxyBasicToken(proxyAuthHeader?: string): string | undefined {
  if (!proxyAuthHeader) return undefined;
  const match = proxyAuthHeader.match(/^Basic\s+(.+)$/i);
  if (!match) return undefined;
  const decoded = Buffer.from(match[1], "base64").toString("utf8");
  const sep = decoded.indexOf(":");
  if (sep < 0) return decoded;
  return decoded.slice(sep + 1);
}

/**
 * Zero-credential Outbound Proxy for isolated kovin sandboxes.
 *
 * 1. GitHub Git Reverse Proxy: `/s/:token/github/:owner/:repo(.git)?/*`
 *    - Verifies session token & allowed repo policy
 *    - Parses git-receive-pack pkt-lines to mechanically block pushes/deletes to protected branches & force pushes
 *    - Injects host-side GitHub PAT (never exposed to sandbox)
 *
 * 2. GitHub REST API Reverse Proxy: `/s/:token/github-api/*`
 *    - Restricts `/repos/:owner/:repo/*` to session-allowed repositories
 *    - Injects host-side GitHub PAT
 *    - Hooks `POST /repos/:owner/:repo/pulls` (201) for automatic PR attribution
 *
 * 3. Domain-Allowlisted HTTP CONNECT Proxy:
 *    - Validates session Proxy-Authorization token
 *    - Permits TLS tunnels ONLY to configured package registry domains on allowed ports (default 443)
 *    - Rejects IP literals, private hosts, metadata endpoints, and unlisted domains
 */
export class KovinOutboundProxy {
  private readonly server: http.Server;
  private readonly policies = new Map<string, ProxyPolicy>();
  private readonly credentialProvider: GitHubCredentialProvider;
  private readonly upstreamGitOrigin: string;
  private readonly upstreamApiOrigin: string;
  private readonly allowedConnectPorts: Set<number>;
  private readonly allowedConnectAuditWindowMs: number;
  private readonly lastAllowedConnectAudit = new Map<string, number>();
  private readonly detectForcePush?: OutboundProxyOptions["detectForcePush"];
  private readonly onAudit?: (event: ProxyAuditEvent) => void;
  private readonly onPullRequestCreated?: (pr: ProxyPullRequestHookPayload) => void;
  private boundPort = 0;
  private boundHost = "127.0.0.1";

  constructor(options: OutboundProxyOptions) {
    this.credentialProvider = options.credentialProvider;
    this.upstreamGitOrigin = (options.upstreamGitOrigin ?? "https://github.com").replace(/\/$/, "");
    this.upstreamApiOrigin = (options.upstreamApiOrigin ?? "https://api.github.com").replace(/\/$/, "");
    this.allowedConnectPorts = new Set(options.allowedConnectPorts ?? [443]);
    this.allowedConnectAuditWindowMs = options.allowedConnectAuditWindowMs ?? 30_000;
    this.detectForcePush = options.detectForcePush;
    this.onAudit = options.onAudit;
    this.onPullRequestCreated = options.onPullRequestCreated;

    this.server = http.createServer((req, res) => {
      void this.handleHttpRequest(req, res);
    });

    this.server.on("connect", (req, clientSocket, head) => {
      this.handleConnect(req, clientSocket as net.Socket, head);
    });
  }

  registerSession(policy: ProxyPolicy): void {
    const tokenHash =
      policy.sessionProxyTokenHash?.trim() ||
      (policy.sessionProxyToken ? hashProxyToken(policy.sessionProxyToken) : "");
    if (!tokenHash) {
      throw new Error(`ProxyPolicy for session ${policy.sessionId} is missing sessionProxyTokenHash`);
    }
    this.unregisterSessionById(policy.sessionId);
    this.policies.set(tokenHash, {
      ...policy,
      sessionProxyTokenHash: tokenHash,
      sessionProxyToken: undefined,
    });
  }

  unregisterSession(sessionProxyTokenOrHash: string): void {
    let key = sessionProxyTokenOrHash;
    let existing = this.policies.get(key);
    if (!existing) {
      key = hashProxyToken(sessionProxyTokenOrHash);
      existing = this.policies.get(key);
    }
    this.policies.delete(key);
    if (existing) {
      this.clearConnectAuditThrottle(existing.sessionId);
    }
  }

  unregisterSessionById(sessionId: string): void {
    for (const [key, policy] of this.policies.entries()) {
      if (policy.sessionId === sessionId) {
        this.policies.delete(key);
      }
    }
    this.clearConnectAuditThrottle(sessionId);
  }

  private clearConnectAuditThrottle(sessionId: string): void {
    const prefix = `${sessionId}:`;
    for (const k of this.lastAllowedConnectAudit.keys()) {
      if (k.startsWith(prefix)) {
        this.lastAllowedConnectAudit.delete(k);
      }
    }
  }

  async start(port = 0, host = "127.0.0.1"): Promise<{ host: string; port: number }> {
    await new Promise<void>((resolve, reject) => {
      this.server.once("error", reject);
      this.server.listen(port, host, () => {
        this.server.off("error", reject);
        resolve();
      });
    });
    const addr = this.server.address();
    if (!addr || typeof addr === "string") {
      throw new Error("Unexpected proxy server address");
    }
    this.boundPort = addr.port;
    this.boundHost = host;
    return { host: this.boundHost, port: this.boundPort };
  }

  async stop(): Promise<void> {
    await new Promise<void>((resolve) => {
      this.server.close(() => resolve());
      this.server.closeAllConnections?.();
    });
  }

  getAddress(): { host: string; port: number } {
    return { host: this.boundHost, port: this.boundPort };
  }

  private emitAudit(event: ProxyAuditEvent): void {
    try {
      this.onAudit?.(event);
    } catch {
      // Audit callback must never break proxy handling
    }
  }

  private isRepoAllowedForRead(policy: ProxyPolicy, repo: string): boolean {
    const patterns = policy.allowedReadRepos.length > 0 ? policy.allowedReadRepos : policy.allowedRepos;
    return patterns.some((pattern) => matchRepoPattern(repo, pattern));
  }

  private isRepoAllowedForWrite(policy: ProxyPolicy, repo: string): boolean {
    const patterns = policy.allowedWriteRepos.length > 0 ? policy.allowedWriteRepos : policy.allowedRepos;
    return patterns.some((pattern) => matchRepoPattern(repo, pattern));
  }

  private isOrgAllowedForRead(policy: ProxyPolicy, org: string): boolean {
    const patterns = policy.allowedReadRepos.length > 0 ? policy.allowedReadRepos : policy.allowedRepos;
    return patterns.some((pattern) => matchRepoPattern(`${org}/_probe`, pattern));
  }

  private async handleHttpRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ): Promise<void> {
    const urlStr = req.url ?? "/";

    // Reject plain HTTP forward-proxy attempts to arbitrary URLs
    if (urlStr.startsWith("http://") || urlStr.startsWith("https://")) {
      this.emitAudit({
        action: "proxy.http_forward",
        target: urlStr,
        allowed: false,
        reason: "Plain HTTP forward proxy is disabled; use reverse-proxy endpoints or allowlisted HTTPS CONNECT.",
      });
      res.writeHead(403, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "Direct HTTP forwarding is blocked by kovin proxy policy" }));
      return;
    }

    const parsedUrl = new URL(urlStr, "http://kovin-proxy.local");

    if (parsedUrl.pathname === "/healthz") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
      return;
    }

    const sessionRoute = parsedUrl.pathname.match(/^\/s\/([^/]+)\/(github|github-api)(\/.*)$/);
    if (!sessionRoute) {
      res.writeHead(404, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "Unknown proxy route" }));
      return;
    }

    const [, sessionProxyToken, service, subPath] = sessionRoute;
    const policy = this.policies.get(hashProxyToken(sessionProxyToken));
    if (!policy) {
      this.emitAudit({
        action: `proxy.${service}`,
        target: subPath,
        allowed: false,
        reason: "Invalid or expired session proxy token",
      });
      res.writeHead(401, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "Invalid session proxy token" }));
      return;
    }

    if (service === "github") {
      await this.handleGitHubGit(req, res, policy, subPath, parsedUrl.search);
    } else {
      await this.handleGitHubApi(req, res, policy, subPath, parsedUrl.search);
    }
  }

  private async handleGitHubGit(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    policy: ProxyPolicy,
    subPath: string,
    search: string,
  ): Promise<void> {
    // Match /:owner/:repo(.git)?/(info/refs|git-upload-pack|git-receive-pack)
    const repoMatch = subPath.match(/^\/([^/]+)\/([^/]+?)(\.git)?(\/.*)?$/);
    if (!repoMatch) {
      res.writeHead(400, { "content-type": "text/plain" });
      res.end("Invalid GitHub git path");
      return;
    }

    const owner = repoMatch[1];
    const repoName = repoMatch[2];
    const repoSlug = `${owner}/${repoName}`;
    const gitSuffix = repoMatch[4] ?? "";
    const isReceivePack =
      (req.method === "POST" && gitSuffix.includes("git-receive-pack")) ||
      search.includes("service=git-receive-pack");

    const allowed = isReceivePack
      ? this.isRepoAllowedForWrite(policy, repoSlug)
      : this.isRepoAllowedForRead(policy, repoSlug);

    if (!allowed) {
      const mode = isReceivePack ? "write" : "read";
      const reason = `Repository "${repoSlug}" (${mode}) is blocked by GitHub repository allowlist policy.`;
      this.emitAudit({
        sessionId: policy.sessionId,
        actorId: policy.actorId,
        action: isReceivePack ? "proxy.git_push" : "proxy.git_read",
        target: `${repoSlug}${gitSuffix}`,
        allowed: false,
        reason,
      });
      res.writeHead(403, { "content-type": "text/plain" });
      res.end(reason);
      return;
    }

    let body: Buffer | undefined;
    const isReceivePackPost =
      req.method === "POST" && gitSuffix.includes("git-receive-pack");

    if (req.method === "POST" || req.method === "PUT" || req.method === "PATCH") {
      body = await readRequestBody(req);
    }

    const token = await this.credentialProvider.getToken({
      visibility: policy.visibility,
      classification: policy.classification,
      actorId: policy.actorId,
    });

    if (isReceivePackPost && body) {
      const commands = parseReceivePackCommands(body, req.headers["content-encoding"]);
      const validation = validateReceivePackCommands(commands, policy.protectedBranches);
      if (!validation.allowed) {
        this.emitAudit({
          sessionId: policy.sessionId,
          actorId: policy.actorId,
          action: "proxy.git_push",
          target: `${repoSlug}:${commands.map((c) => c.refName).join(",")}`,
          allowed: false,
          reason: validation.reason,
        });
        res.writeHead(403, { "content-type": "text/plain" });
        res.end(validation.reason);
        return;
      }

      // Check for force push on existing branches if detector is configured
      for (const cmd of commands) {
        if (cmd.oldOid !== ZERO_OID && cmd.newOid !== ZERO_OID) {
          const isForce = this.detectForcePush
            ? await this.detectForcePush({
                repo: repoSlug,
                oldOid: cmd.oldOid,
                newOid: cmd.newOid,
                token,
              })
            : false;
          if (isForce) {
            const reason = `Blocked force push on "${cmd.refName}" (${cmd.oldOid.slice(0, 7)} -> ${cmd.newOid.slice(0, 7)}).`;
            this.emitAudit({
              sessionId: policy.sessionId,
              actorId: policy.actorId,
              action: "proxy.git_force_push",
              target: `${repoSlug}:${cmd.refName}`,
              allowed: false,
              reason,
            });
            res.writeHead(403, { "content-type": "text/plain" });
            res.end(reason);
            return;
          }
        }
      }
    }

    this.emitAudit({
      sessionId: policy.sessionId,
      actorId: policy.actorId,
      action: isReceivePack ? "proxy.git_push" : "proxy.git_read",
      target: `${repoSlug}${gitSuffix}`,
      allowed: true,
    });

    const upstreamUrl = new URL(`${subPath}${search}`, this.upstreamGitOrigin);
    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries(req.headers)) {
      const lower = k.toLowerCase();
      if (lower === "host" || lower === "authorization" || lower === "connection") continue;
      if (typeof v === "string") headers[k] = v;
      else if (Array.isArray(v)) headers[k] = v.join(", ");
    }
    if (token) {
      const basic = Buffer.from(`x-access-token:${token}`).toString("base64");
      headers.authorization = `Basic ${basic}`;
    }

    await this.forwardRequest(upstreamUrl, req.method ?? "GET", headers, body, res);
  }

  private async handleGitHubApi(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    policy: ProxyPolicy,
    subPath: string,
    search: string,
  ): Promise<void> {
    const method = (req.method ?? "GET").toUpperCase();
    const isReadMethod = method === "GET" || method === "HEAD";
    const repoApiMatch = subPath.match(/^\/repos\/([^/]+)\/([^/]+)(\/.*)?$/);
    const orgReposMatch = subPath.match(/^\/orgs\/([^/]+)\/repos\/?$/);
    const isReadOnlyMeta =
      isReadMethod &&
      (subPath === "/user" || subPath === "/user/repos" || subPath === "/rate_limit");

    let repoSlug: string | undefined;

    if (repoApiMatch) {
      repoSlug = `${repoApiMatch[1]}/${repoApiMatch[2]}`;
      const allowed = isReadMethod
        ? this.isRepoAllowedForRead(policy, repoSlug)
        : this.isRepoAllowedForWrite(policy, repoSlug);
      if (!allowed) {
        const reason = `GitHub API ${isReadMethod ? "read" : "write"} access to "${repoSlug}" is blocked by GitHub repository allowlist policy.`;
        this.emitAudit({
          sessionId: policy.sessionId,
          actorId: policy.actorId,
          action: "proxy.github_api",
          target: `${method} ${subPath}`,
          allowed: false,
          reason,
        });
        res.writeHead(403, { "content-type": "application/json" });
        res.end(JSON.stringify({ message: reason }));
        return;
      }
    } else if (isReadMethod && orgReposMatch) {
      const org = orgReposMatch[1];
      if (!this.isOrgAllowedForRead(policy, org)) {
        const reason = `GitHub API org listing for "${org}" is blocked by GitHub repository allowlist policy.`;
        this.emitAudit({
          sessionId: policy.sessionId,
          actorId: policy.actorId,
          action: "proxy.github_api",
          target: `${method} ${subPath}`,
          allowed: false,
          reason,
        });
        res.writeHead(403, { "content-type": "application/json" });
        res.end(JSON.stringify({ message: reason }));
        return;
      }
    } else if (!isReadOnlyMeta) {
      const reason = `GitHub API path "${subPath}" is outside allowed repository scope.`;
      this.emitAudit({
        sessionId: policy.sessionId,
        actorId: policy.actorId,
        action: "proxy.github_api",
        target: `${method} ${subPath}`,
        allowed: false,
        reason,
      });
      res.writeHead(403, { "content-type": "application/json" });
      res.end(JSON.stringify({ message: reason }));
      return;
    }

    const body =
      method === "POST" || method === "PUT" || method === "PATCH" || method === "DELETE"
        ? await readRequestBody(req)
        : undefined;

    const token = await this.credentialProvider.getToken({
      visibility: policy.visibility,
      classification: policy.classification,
      actorId: policy.actorId,
    });

    this.emitAudit({
      sessionId: policy.sessionId,
      actorId: policy.actorId,
      action: "proxy.github_api",
      target: `${method} ${subPath}`,
      allowed: true,
    });

    const upstreamUrl = new URL(`${subPath}${search}`, this.upstreamApiOrigin);
    const headers: Record<string, string> = {
      "user-agent": "kovin-outbound-proxy/0.1",
      accept: "application/vnd.github+json",
    };
    for (const [k, v] of Object.entries(req.headers)) {
      const lower = k.toLowerCase();
      if (lower === "host" || lower === "authorization" || lower === "connection") continue;
      if (typeof v === "string") headers[k] = v;
      else if (Array.isArray(v)) headers[k] = v.join(", ");
    }
    if (token) {
      headers.authorization = `Bearer ${token}`;
    }

    const isCreatePr =
      Boolean(repoSlug) && method === "POST" && (repoApiMatch?.[3] === "/pulls" || repoApiMatch?.[3] === "/pulls/");

    await this.forwardRequest(
      upstreamUrl,
      method,
      headers,
      body,
      res,
      isCreatePr && repoSlug
        ? (statusCode, respBody) => {
            if (statusCode === 201) {
              try {
                const parsed = JSON.parse(respBody.toString("utf8")) as {
                  number?: number;
                  html_url?: string;
                  title?: string;
                  head?: { ref?: string };
                  base?: { ref?: string };
                  state?: string;
                };
                if (parsed.number && parsed.html_url) {
                  this.onPullRequestCreated?.({
                    sessionId: policy.sessionId,
                    repo: repoSlug,
                    prNumber: parsed.number,
                    url: parsed.html_url,
                    title: parsed.title ?? `PR #${parsed.number}`,
                    headBranch: parsed.head?.ref ?? "",
                    baseBranch: parsed.base?.ref ?? "",
                    state:
                      parsed.state === "closed"
                        ? "closed"
                        : parsed.state === "merged"
                          ? "merged"
                          : "open",
                  });
                }
              } catch {
                // Ignore malformed JSON from non-standard responses
              }
            }
          }
        : undefined,
    );
  }

  private forwardRequest(
    upstreamUrl: URL,
    method: string,
    headers: Record<string, string>,
    body: Buffer | undefined,
    clientRes: http.ServerResponse,
    onResponseCaptured?: (statusCode: number, body: Buffer) => void,
  ): Promise<void> {
    return new Promise((resolve) => {
      const transport = upstreamUrl.protocol === "https:" ? https : http;
      const upstreamReq = transport.request(
        upstreamUrl,
        {
          method,
          headers: {
            ...headers,
            ...(body ? { "content-length": String(body.length) } : {}),
          },
        },
        (upstreamRes) => {
          const statusCode = upstreamRes.statusCode ?? 502;
          const respHeaders: Record<string, string | string[]> = {};
          for (const [k, v] of Object.entries(upstreamRes.headers)) {
            if (v === undefined) continue;
            // Strip any sensitive headers if ever echoed
            if (k.toLowerCase() === "set-cookie") continue;
            respHeaders[k] = v;
          }

          if (onResponseCaptured) {
            const chunks: Buffer[] = [];
            upstreamRes.on("data", (c: Buffer) => chunks.push(c));
            upstreamRes.on("end", () => {
              const fullBody = Buffer.concat(chunks);
              onResponseCaptured(statusCode, fullBody);
              clientRes.writeHead(statusCode, respHeaders);
              clientRes.end(fullBody);
              resolve();
            });
          } else {
            clientRes.writeHead(statusCode, respHeaders);
            upstreamRes.pipe(clientRes);
            upstreamRes.on("end", resolve);
          }
        },
      );

      upstreamReq.on("error", (err) => {
        if (!clientRes.headersSent) {
          clientRes.writeHead(502, { "content-type": "application/json" });
          clientRes.end(JSON.stringify({ error: `Upstream proxy error: ${err.message}` }));
        }
        resolve();
      });

      if (body && body.length > 0) {
        upstreamReq.write(body);
      }
      upstreamReq.end();
    });
  }

  private handleConnect(req: http.IncomingMessage, clientSocket: net.Socket, head: Buffer): void {
    const target = req.url ?? "";
    const lastColon = target.lastIndexOf(":");
    const host = lastColon > 0 ? target.slice(0, lastColon).toLowerCase() : target.toLowerCase();
    const port = lastColon > 0 ? Number(target.slice(lastColon + 1)) : 443;

    const token = parseProxyBasicToken(req.headers["proxy-authorization"]);
    const policy = token ? this.policies.get(hashProxyToken(token)) : undefined;

    if (!policy) {
      this.emitAudit({
        action: "proxy.connect",
        target,
        allowed: false,
        reason: "Missing or invalid session Proxy-Authorization token",
      });
      clientSocket.write("HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm=\"kovin\"\r\n\r\n");
      clientSocket.destroy();
      return;
    }

    if (!this.allowedConnectPorts.has(port) || isPrivateOrIpHost(host)) {
      const reason = `CONNECT to "${host}:${port}" is blocked (disallowed port or private/IP host).`;
      this.emitAudit({
        sessionId: policy.sessionId,
        actorId: policy.actorId,
        action: "proxy.connect",
        target,
        allowed: false,
        reason,
      });
      clientSocket.write(`HTTP/1.1 403 Forbidden\r\n\r\n${reason}`);
      clientSocket.destroy();
      return;
    }

    if (!policy.allowedConnectDomains.some((pattern) => matchDomainPattern(host, pattern))) {
      const reason = `CONNECT domain "${host}" is not in allowedConnectDomains.`;
      this.emitAudit({
        sessionId: policy.sessionId,
        actorId: policy.actorId,
        action: "proxy.connect",
        target,
        allowed: false,
        reason,
      });
      clientSocket.write(`HTTP/1.1 403 Forbidden\r\n\r\n${reason}`);
      clientSocket.destroy();
      return;
    }

    const connectAuditKey = `${policy.sessionId}:${target.toLowerCase()}`;
    const now = Date.now();
    const lastLogged = this.lastAllowedConnectAudit.get(connectAuditKey) ?? 0;
    if (this.allowedConnectAuditWindowMs <= 0 || now - lastLogged >= this.allowedConnectAuditWindowMs) {
      this.lastAllowedConnectAudit.set(connectAuditKey, now);
      this.emitAudit({
        sessionId: policy.sessionId,
        actorId: policy.actorId,
        action: "proxy.connect",
        target,
        allowed: true,
      });
    }

    const upstreamSocket = net.connect(port, host, () => {
      clientSocket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      if (head.length > 0) {
        upstreamSocket.write(head);
      }
      upstreamSocket.pipe(clientSocket);
      clientSocket.pipe(upstreamSocket);
    });

    upstreamSocket.on("error", () => {
      if (!clientSocket.destroyed) {
        clientSocket.write("HTTP/1.1 502 Bad Gateway\r\n\r\n");
        clientSocket.destroy();
      }
    });

    clientSocket.on("error", () => {
      upstreamSocket.destroy();
    });
  }
}
