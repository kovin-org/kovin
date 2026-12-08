import http from "node:http";
import net from "node:net";
import type { Duplex } from "node:stream";
import { URL } from "node:url";
import { parseCookieHeader, signToken, verifySignedToken } from "@kovin/core";

export const KOVIN_PREVIEW_COOKIE_NAME = "kovin_preview_grant";
const PREVIEW_AUTH_PATH = "/__kovin_preview_auth";

export interface PreviewRoute {
  sessionId: string;
  containerPort: number;
  targetHost: string;
  targetPort: number;
}

export interface PreviewGrantPayload {
  kind: "preview_grant" | "preview_cookie";
  sessionId: string;
  actorId: string;
  exp: number;
}

export interface KovinPreviewProxyOptions {
  /** Require signed `kovin_preview_grant` cookie on every preview request (enabled in OIDC mode). */
  requireAuth?: boolean;
  /** Shared HMAC secret used to sign/verify preview grant tokens & cookies. */
  sessionSecret?: string;
  /** Control Plane origin (e.g. http://127.0.0.1:4310) used to redirect unauthenticated browser hits. */
  controlPlaneOrigin?: string;
  /** Lifetime of the preview auth cookie in milliseconds (default 12 hours). */
  cookieTtlMs?: number;
  /**
   * Optional callback invoked on browser navigation or stale port errors to auto-unpause
   * paused sandboxes and refresh dynamic Docker host port mappings.
   */
  resolveLiveRoute?: (sessionId: string, containerPort: number) => Promise<PreviewRoute | undefined>;
}

interface ResolvedPreviewRequest {
  route: PreviewRoute;
  targetPath: string;
  viaSubdomain: boolean;
  subdomainLabel: string;
}

/**
 * Convert a sessionId + containerPort into an RFC-1123 valid DNS label for `*.localhost`.
 * Example: ("ses_52a381df3d1e", 5173) -> "ses-52a381df3d1e-5173"
 */
export function toPreviewSubdomainLabel(sessionId: string, containerPort: number): string {
  const slug = sessionId
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
  return `${slug || "session"}-${containerPort}`;
}

function sanitizePreviewReturnPath(raw?: string | null): string {
  if (!raw) return "/";
  const trimmed = raw.trim();
  if (!trimmed.startsWith("/") || trimmed.startsWith("//") || trimmed.includes("\\")) {
    return "/";
  }
  return trimmed;
}

function stripPreviewAuthCookie(cookieHeader?: string): string | undefined {
  if (!cookieHeader) return undefined;
  const kept = cookieHeader
    .split(";")
    .map((part) => part.trim())
    .filter((part) => {
      if (!part) return false;
      const eq = part.indexOf("=");
      const name = (eq > 0 ? part.slice(0, eq) : part).trim();
      return name !== KOVIN_PREVIEW_COOKIE_NAME;
    });
  return kept.length > 0 ? kept.join("; ") : undefined;
}

function acceptsHtml(req: http.IncomingMessage): boolean {
  const accept = String(req.headers.accept ?? "");
  return accept.includes("text/html") || accept.includes("application/xhtml+xml");
}

/**
 * Host-side Preview Reverse Proxy exposing sandbox dev servers cleanly on root-origin subdomains:
 *   http://<session-slug>-<containerPort>.localhost:<previewPort>/
 *
 * Features:
 * - Root-path (`/`) routing via RFC 6761 `*.localhost` subdomains so Vite, React, Next.js, and SPA assets work unmodified
 * - Transparent WebSocket (`Upgrade`) forwarding for Vite HMR / Next.js Fast Refresh / WS apps
 * - Backward-compatible `/preview/<sessionId>/<port>/...` handling (redirects browser HTML requests to subdomain origin)
 * - Optional HMAC-signed preview auth cookie isolation (strips auth cookie before forwarding to untrusted sandbox code)
 */
export class KovinPreviewProxy {
  private readonly server: http.Server;
  private readonly routesByKey = new Map<string, PreviewRoute>();
  private readonly routesBySubdomain = new Map<string, PreviewRoute>();
  private readonly activeUpgradeSockets = new Set<Duplex>();
  private readonly requireAuth: boolean;
  private readonly sessionSecret?: string;
  private readonly controlPlaneOrigin?: string;
  private readonly cookieTtlMs: number;
  private readonly resolveLiveRoute?: KovinPreviewProxyOptions["resolveLiveRoute"];
  private boundHost = "127.0.0.1";
  private boundPort = 0;

  constructor(options: KovinPreviewProxyOptions = {}) {
    this.requireAuth = Boolean(options.requireAuth && options.sessionSecret);
    this.sessionSecret = options.sessionSecret;
    this.controlPlaneOrigin = options.controlPlaneOrigin?.replace(/\/$/, "");
    this.cookieTtlMs = options.cookieTtlMs ?? 12 * 3600_000;
    this.resolveLiveRoute = options.resolveLiveRoute;

    this.server = http.createServer((req, res) => {
      void this.handleRequest(req, res);
    });
    this.server.on("upgrade", (req, socket, head) => {
      this.handleUpgrade(req, socket, head);
    });
  }

  private key(sessionId: string, containerPort: number): string {
    return `${sessionId}:${containerPort}`;
  }

  getPreviewUrl(sessionId: string, containerPort: number): string {
    const label = toPreviewSubdomainLabel(sessionId, containerPort);
    return `http://${label}.localhost:${this.boundPort}/`;
  }

  getRoute(sessionId: string, containerPort: number): PreviewRoute | undefined {
    return this.routesByKey.get(this.key(sessionId, containerPort));
  }

  registerPreview(route: PreviewRoute): string {
    const label = toPreviewSubdomainLabel(route.sessionId, route.containerPort);
    this.routesByKey.set(this.key(route.sessionId, route.containerPort), route);
    this.routesBySubdomain.set(label, route);
    return this.getPreviewUrl(route.sessionId, route.containerPort);
  }

  unregisterSession(sessionId: string): void {
    for (const [k, r] of this.routesByKey.entries()) {
      if (r.sessionId === sessionId) {
        this.routesByKey.delete(k);
        this.routesBySubdomain.delete(toPreviewSubdomainLabel(r.sessionId, r.containerPort));
      }
    }
  }

  /**
   * Build the launch URL for an authorized actor.
   * When preview auth is enabled, returns a short-lived HMAC grant exchange URL on the preview subdomain
   * so the browser exchanges it for a host-scoped HttpOnly cookie and strips the token from the address bar.
   */
  createAuthRedirectUrl(input: {
    sessionId: string;
    containerPort: number;
    actorId: string;
    returnPath?: string;
  }): string {
    const label = toPreviewSubdomainLabel(input.sessionId, input.containerPort);
    const safeReturnPath = sanitizePreviewReturnPath(input.returnPath);
    if (!this.requireAuth || !this.sessionSecret) {
      return `http://${label}.localhost:${this.boundPort}${safeReturnPath}`;
    }
    const grantPayload: PreviewGrantPayload = {
      kind: "preview_grant",
      sessionId: input.sessionId,
      actorId: input.actorId,
      exp: Date.now() + 60_000,
    };
    const token = signToken(grantPayload, this.sessionSecret);
    const url = new URL(`http://${label}.localhost:${this.boundPort}${PREVIEW_AUTH_PATH}`);
    url.searchParams.set("token", token);
    if (safeReturnPath !== "/") {
      url.searchParams.set("returnTo", safeReturnPath);
    }
    return url.toString();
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
      throw new Error("Unexpected preview proxy address");
    }
    this.boundHost = host;
    this.boundPort = addr.port;
    return { host: this.boundHost, port: this.boundPort };
  }

  async stop(): Promise<void> {
    for (const sock of this.activeUpgradeSockets) {
      if (!sock.destroyed) sock.destroy();
    }
    this.activeUpgradeSockets.clear();
    await new Promise<void>((resolve) => {
      this.server.close(() => resolve());
      this.server.closeAllConnections?.();
    });
  }

  getBaseUrl(): string {
    return `http://${this.boundHost}:${this.boundPort}`;
  }

  private resolveRoute(req: http.IncomingMessage): ResolvedPreviewRequest | undefined {
    const rawHost = String(req.headers.host ?? "")
      .trim()
      .toLowerCase();
    const hostname = rawHost.replace(/:\d+$/, "");
    const subdomainMatch = hostname.match(/^([a-z0-9-]+)\.localhost$/);
    if (subdomainMatch) {
      const label = subdomainMatch[1];
      const route = this.routesBySubdomain.get(label);
      if (route) {
        return {
          route,
          targetPath: req.url || "/",
          viaSubdomain: true,
          subdomainLabel: label,
        };
      }
      return undefined;
    }

    const parsed = new URL(req.url ?? "/", "http://preview.local");
    const pathMatch = parsed.pathname.match(/^\/preview\/([^/]+)\/(\d+)(\/.*)?$/);
    if (!pathMatch) {
      return undefined;
    }
    const [, sessionId, portStr, restPath] = pathMatch;
    const containerPort = Number(portStr);
    const route = this.routesByKey.get(this.key(sessionId, containerPort));
    if (!route) {
      return undefined;
    }
    return {
      route,
      targetPath: `${restPath || "/"}${parsed.search}`,
      viaSubdomain: false,
      subdomainLabel: toPreviewSubdomainLabel(sessionId, containerPort),
    };
  }

  private hasValidPreviewCookie(req: http.IncomingMessage, sessionId: string): boolean {
    if (!this.requireAuth || !this.sessionSecret) return true;
    const cookies = parseCookieHeader(req.headers.cookie);
    const token = cookies[KOVIN_PREVIEW_COOKIE_NAME];
    if (!token) return false;
    const payload = verifySignedToken<PreviewGrantPayload>(token, this.sessionSecret);
    if (!payload) return false;
    return (
      payload.kind === "preview_cookie" &&
      payload.sessionId === sessionId &&
      typeof payload.exp === "number" &&
      Date.now() <= payload.exp
    );
  }

  private handleAuthExchange(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    resolved: ResolvedPreviewRequest,
  ): void {
    if (!this.sessionSecret) {
      res.writeHead(302, { location: "/" });
      res.end();
      return;
    }
    const parsed = new URL(req.url ?? "/", "http://preview.local");
    const token = parsed.searchParams.get("token") ?? "";
    const returnTo = sanitizePreviewReturnPath(parsed.searchParams.get("returnTo"));

    const payload = verifySignedToken<PreviewGrantPayload>(token, this.sessionSecret);
    if (
      !payload ||
      payload.kind !== "preview_grant" ||
      payload.sessionId !== resolved.route.sessionId ||
      Date.now() > payload.exp
    ) {
      res.writeHead(403, { "content-type": "text/plain; charset=utf-8" });
      res.end("Invalid or expired preview authorization token.");
      return;
    }

    const cookiePayload: PreviewGrantPayload = {
      kind: "preview_cookie",
      sessionId: resolved.route.sessionId,
      actorId: payload.actorId,
      exp: Date.now() + this.cookieTtlMs,
    };
    const cookieValue = signToken(cookiePayload, this.sessionSecret);
    const maxAgeSec = Math.max(60, Math.floor(this.cookieTtlMs / 1000));
    res.writeHead(302, {
      "set-cookie": `${KOVIN_PREVIEW_COOKIE_NAME}=${cookieValue}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSec}`,
      location: returnTo,
    });
    res.end();
  }

  private async handleRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const resolved = this.resolveRoute(req);
    if (!resolved) {
      res.writeHead(404, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "Preview route not found" }));
      return;
    }

    let { route } = resolved;
    const { targetPath, viaSubdomain, subdomainLabel } = resolved;

    // Upgrade legacy /preview/<sessionId>/<port>/... browser visits straight to the root-origin subdomain
    if (!viaSubdomain && acceptsHtml(req)) {
      const targetUrl = `http://${subdomainLabel}.localhost:${this.boundPort}${targetPath}`;
      res.writeHead(302, { location: targetUrl });
      res.end();
      return;
    }

    const parsedUrl = new URL(req.url ?? "/", "http://preview.local");
    if (viaSubdomain && parsedUrl.pathname === PREVIEW_AUTH_PATH) {
      this.handleAuthExchange(req, res, resolved);
      return;
    }

    if (!this.hasValidPreviewCookie(req, route.sessionId)) {
      if (acceptsHtml(req) && this.controlPlaneOrigin) {
        const launchUrl = new URL(
          `${this.controlPlaneOrigin}/auth/preview-launch/${encodeURIComponent(route.sessionId)}/${route.containerPort}`,
        );
        if (targetPath && targetPath !== "/") {
          launchUrl.searchParams.set("returnTo", targetPath);
        }
        res.writeHead(302, { location: launchUrl.toString() });
        res.end();
        return;
      }
      res.writeHead(401, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "Preview authentication required" }));
      return;
    }

    // Wake paused containers and refresh dynamic host ports before HTML navigation (or when targetPort is placeholder 0)
    if (this.resolveLiveRoute && (acceptsHtml(req) || route.targetPort <= 0)) {
      try {
        const refreshed = await this.resolveLiveRoute(route.sessionId, route.containerPort);
        if (refreshed) {
          route = refreshed;
        }
      } catch {
        // Proceed with cached route or surface helpful 502 below
      }
    }

    const previewOrigin = `http://${subdomainLabel}.localhost:${this.boundPort}`;
    const upstreamOrigin = `http://localhost:${route.containerPort}`;
    const forwardHeaders: http.OutgoingHttpHeaders = { ...req.headers };
    // Always present localhost:<containerPort> so Vite 6+, Next.js, and dev servers accept the Host header
    forwardHeaders.host = `localhost:${route.containerPort}`;
    if (typeof forwardHeaders.origin === "string" && forwardHeaders.origin.toLowerCase() === previewOrigin) {
      forwardHeaders.origin = upstreamOrigin;
    }
    if (typeof forwardHeaders.referer === "string" && forwardHeaders.referer.toLowerCase().startsWith(previewOrigin)) {
      forwardHeaders.referer = upstreamOrigin + forwardHeaders.referer.slice(previewOrigin.length);
    }
    // Never leak kovin's preview auth cookie into untrusted sandbox app servers
    const cleanedCookie = stripPreviewAuthCookie(req.headers.cookie);
    if (cleanedCookie) {
      forwardHeaders.cookie = cleanedCookie;
    } else {
      delete forwardHeaders.cookie;
    }

    const send502 = (err: Error) => {
      if (res.headersSent) return;
      if (acceptsHtml(req)) {
        res.writeHead(502, { "content-type": "text/html; charset=utf-8" });
        res.end(
          `<!doctype html><html lang="ja"><head><meta charset="utf-8"><title>プレビューに接続できません</title>` +
            `<style>body{font-family:system-ui,sans-serif;background:#0f172a;color:#e2e8f0;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;padding:24px}` +
            `.card{max-width:520px;background:#1e293b;border:1px solid #334155;border-radius:16px;padding:24px;line-height:1.6}` +
            `h1{font-size:16px;margin:0 0 8px;color:#f8fafc}p{font-size:13px;color:#cbd5e1;margin:8px 0}` +
            `code{background:#0f172a;padding:2px 6px;border-radius:6px;font-size:12px;color:#93c5fd}</style></head><body>` +
            `<div class="card"><h1>プレビューサーバーに接続できませんでした</h1>` +
            `<p>サンドボックス内の開発サーバー（ポート <code>${route.containerPort}</code>）が停止している可能性があります。</p>` +
            `<p>コンテナ再起動や長時間停止のあとは、セッションのチャットで「プレビューを再起動して」と指示すると復帰できます。</p>` +
            `<p style="color:#64748b;font-size:11px">詳細: ${err.message}</p></div></body></html>`,
        );
      } else {
        res.writeHead(502, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: `Sandbox preview unavailable: ${err.message}` }));
      }
    };

    const forwardOnce = (activeRoute: PreviewRoute, allowRetry: boolean) => {
      const proxyReq = http.request(
        {
          hostname: activeRoute.targetHost,
          port: activeRoute.targetPort,
          path: targetPath,
          method: req.method,
          headers: forwardHeaders,
        },
        (proxyRes) => {
          const respHeaders: http.IncomingHttpHeaders = { ...proxyRes.headers };
          if (typeof respHeaders.location === "string") {
            for (const localBase of [
              `http://localhost:${activeRoute.containerPort}`,
              `http://127.0.0.1:${activeRoute.containerPort}`,
              `http://0.0.0.0:${activeRoute.containerPort}`,
            ]) {
              if (respHeaders.location.startsWith(localBase)) {
                respHeaders.location = previewOrigin + respHeaders.location.slice(localBase.length);
                break;
              }
            }
          }
          res.writeHead(proxyRes.statusCode ?? 502, respHeaders);
          proxyRes.pipe(res);
        },
      );

      proxyReq.on("error", (err) => {
        if (
          allowRetry &&
          this.resolveLiveRoute &&
          (req.method === "GET" || req.method === "HEAD")
        ) {
          void this.resolveLiveRoute(activeRoute.sessionId, activeRoute.containerPort)
            .then((refreshed) => {
              if (refreshed && refreshed.targetPort !== activeRoute.targetPort && refreshed.targetPort > 0) {
                forwardOnce(refreshed, false);
              } else {
                send502(err);
              }
            })
            .catch(() => send502(err));
          return;
        }
        send502(err);
      });

      if (allowRetry) {
        req.pipe(proxyReq);
      } else {
        proxyReq.end();
      }
    };

    forwardOnce(route, true);
  }

  private handleUpgrade(req: http.IncomingMessage, clientSocket: Duplex, head: Buffer): void {
    const resolved = this.resolveRoute(req);
    if (!resolved) {
      clientSocket.write("HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n");
      clientSocket.destroy();
      return;
    }

    const { route, targetPath, subdomainLabel } = resolved;
    if (!this.hasValidPreviewCookie(req, route.sessionId)) {
      clientSocket.write("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
      clientSocket.destroy();
      return;
    }

    const previewOrigin = `http://${subdomainLabel}.localhost:${this.boundPort}`;
    const upstreamOrigin = `http://localhost:${route.containerPort}`;

    const upstreamSocket = net.connect({
      host: route.targetHost,
      port: route.targetPort,
    });

    this.activeUpgradeSockets.add(clientSocket);
    this.activeUpgradeSockets.add(upstreamSocket);

    const cleanup = () => {
      this.activeUpgradeSockets.delete(clientSocket);
      this.activeUpgradeSockets.delete(upstreamSocket);
      if (!clientSocket.destroyed) clientSocket.destroy();
      if (!upstreamSocket.destroyed) upstreamSocket.destroy();
    };

    upstreamSocket.on("end", cleanup);
    clientSocket.on("end", cleanup);
    upstreamSocket.on("close", cleanup);
    clientSocket.on("close", cleanup);
    upstreamSocket.on("error", () => {
      if (!clientSocket.destroyed) {
        clientSocket.write("HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n");
      }
      cleanup();
    });
    clientSocket.on("error", cleanup);

    upstreamSocket.on("connect", () => {
      const headerLines: string[] = [
        `${req.method ?? "GET"} ${targetPath} HTTP/${req.httpVersion}`,
      ];
      let sawHost = false;
      for (let i = 0; i < req.rawHeaders.length; i += 2) {
        const name = req.rawHeaders[i];
        const value = req.rawHeaders[i + 1];
        const lower = name.toLowerCase();
        if (lower === "host") {
          headerLines.push(`Host: localhost:${route.containerPort}`);
          sawHost = true;
        } else if (lower === "origin" && value.toLowerCase() === previewOrigin) {
          headerLines.push(`${name}: ${upstreamOrigin}`);
        } else if (lower === "cookie") {
          const cleaned = stripPreviewAuthCookie(value);
          if (cleaned) {
            headerLines.push(`${name}: ${cleaned}`);
          }
        } else {
          headerLines.push(`${name}: ${value}`);
        }
      }
      if (!sawHost) {
        headerLines.push(`Host: localhost:${route.containerPort}`);
      }
      upstreamSocket.write(`${headerLines.join("\r\n")}\r\n\r\n`);
      if (head.length > 0) {
        upstreamSocket.write(head);
      }
      upstreamSocket.pipe(clientSocket);
      clientSocket.pipe(upstreamSocket);
    });
  }
}
