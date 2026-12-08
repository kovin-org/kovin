import http from "node:http";
import net from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { GitHubCredentialProvider, ProxyPolicy } from "@kovin/core";
import {
  KovinOutboundProxy,
  KovinPreviewProxy,
  ZERO_OID,
  buildGitPktLine,
  parseReceivePackCommands,
  validateReceivePackCommands,
  type ProxyAuditEvent,
  type ProxyPullRequestHookPayload,
} from "./index.js";

describe("git-pktline parser & protected branch blocker", () => {
  it("parses git-receive-pack commands and blocks pushes to main/master", () => {
    const oldOid = "1111111111111111111111111111111111111111";
    const newOid = "2222222222222222222222222222222222222222";
    const mainBody = Buffer.concat([
      buildGitPktLine(`${oldOid} ${newOid} refs/heads/main\0report-status\n`),
      Buffer.from("0000"),
    ]);

    const parsedMain = parseReceivePackCommands(mainBody);
    expect(parsedMain).toHaveLength(1);
    expect(parsedMain[0].refName).toBe("refs/heads/main");
    expect(validateReceivePackCommands(parsedMain, ["main", "master"]).allowed).toBe(false);

    const featureBody = Buffer.concat([
      buildGitPktLine(`${ZERO_OID} ${newOid} refs/heads/feat/proxy\0report-status\n`),
      Buffer.from("0000"),
    ]);
    const parsedFeature = parseReceivePackCommands(featureBody);
    expect(validateReceivePackCommands(parsedFeature, ["main", "master"]).allowed).toBe(true);
  });
});

describe("KovinOutboundProxy & KovinPreviewProxy integration", () => {
  let fakeGitHub: http.Server;
  let fakeGitHubPort = 0;
  let lastUpstreamAuth = "";
  let proxy: KovinOutboundProxy;
  let proxyPort = 0;
  let previewProxy: KovinPreviewProxy;
  let previewPort = 0;
  let fakeAppServer: http.Server;
  let fakeAppPort = 0;

  const audits: ProxyAuditEvent[] = [];
  const createdPrs: ProxyPullRequestHookPayload[] = [];

  const credentialProvider: GitHubCredentialProvider = {
    async getToken(scope) {
      return `secret-pat-${scope.classification}`;
    },
  };

  const partnerPolicy: ProxyPolicy = {
    sessionId: "ses_partner",
    sessionProxyToken: "tok_partner_123",
    visibility: "team",
    classification: "partner",
    actorId: "user-partner",
    allowedReadRepos: ["acme/partner-*"],
    allowedWriteRepos: ["acme/partner-*"],
    allowedRepos: ["acme/partner-*"],
    protectedBranches: ["main", "master"],
    allowedConnectDomains: ["registry.npmjs.org"],
  };

  beforeAll(async () => {
    fakeGitHub = http.createServer((req, res) => {
      lastUpstreamAuth = String(req.headers.authorization ?? "");
      if (req.method === "POST" && req.url === "/repos/acme/partner-app/pulls") {
        res.writeHead(201, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            number: 17,
            html_url: "https://github.com/acme/partner-app/pull/17",
            title: "feat: zero-cred PR",
            head: { ref: "feat/zero-cred" },
            base: { ref: "main" },
            state: "open",
          }),
        );
        return;
      }
      res.writeHead(200, { "content-type": "text/plain" });
      res.end(`upstream-ok:${req.method}:${req.url}`);
    });
    await new Promise<void>((r) => fakeGitHub.listen(0, "127.0.0.1", () => r()));
    fakeGitHubPort = (fakeGitHub.address() as net.AddressInfo).port;

    proxy = new KovinOutboundProxy({
      credentialProvider,
      upstreamGitOrigin: `http://127.0.0.1:${fakeGitHubPort}`,
      upstreamApiOrigin: `http://127.0.0.1:${fakeGitHubPort}`,
      detectForcePush: async ({ oldOid, newOid }) => oldOid === "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" && newOid === "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
      onAudit: (e) => audits.push(e),
      onPullRequestCreated: (pr) => createdPrs.push(pr),
    });
    proxy.registerSession(partnerPolicy);
    const addr = await proxy.start(0, "127.0.0.1");
    proxyPort = addr.port;

    fakeAppServer = http.createServer((req, res) => {
      res.writeHead(200, { "content-type": "text/plain" });
      res.end(
        `preview-hello:${req.url}|host=${req.headers.host ?? ""}|cookie=${req.headers.cookie ?? ""}`,
      );
    });
    fakeAppServer.on("upgrade", (req, socket) => {
      socket.write(
        "HTTP/1.1 101 Switching Protocols\r\n" +
          "Upgrade: websocket\r\n" +
          "Connection: Upgrade\r\n" +
          `X-Seen-Host: ${req.headers.host ?? ""}\r\n\r\n`,
      );
      socket.on("data", (chunk) => {
        socket.write(Buffer.concat([Buffer.from("echo:"), chunk]));
      });
      socket.on("end", () => socket.destroy());
      socket.on("error", () => socket.destroy());
    });
    await new Promise<void>((r) => fakeAppServer.listen(0, "127.0.0.1", () => r()));
    fakeAppPort = (fakeAppServer.address() as net.AddressInfo).port;

    previewProxy = new KovinPreviewProxy();
    const prevAddr = await previewProxy.start(0, "127.0.0.1");
    previewPort = prevAddr.port;
  });

  afterAll(async () => {
    await proxy.stop();
    await previewProxy.stop();
    await new Promise<void>((r) => {
      fakeGitHub.close(() => r());
      fakeGitHub.closeAllConnections?.();
    });
    await new Promise<void>((r) => {
      fakeAppServer.close(() => r());
      fakeAppServer.closeAllConnections?.();
    });
  });

  it("injects host PAT for allowed repo clone and blocks unauthorized repos", async () => {
    const allowedRes = await fetch(
      `http://127.0.0.1:${proxyPort}/s/tok_partner_123/github/acme/partner-app.git/info/refs?service=git-upload-pack`,
    );
    expect(allowedRes.status).toBe(200);
    expect(lastUpstreamAuth).toBe(
      `Basic ${Buffer.from("x-access-token:secret-pat-partner").toString("base64")}`,
    );

    const blockedRes = await fetch(
      `http://127.0.0.1:${proxyPort}/s/tok_partner_123/github/acme/internal-secret.git/info/refs?service=git-upload-pack`,
    );
    expect(blockedRes.status).toBe(403);
    expect(audits.some((a) => !a.allowed && a.target.includes("acme/internal-secret"))).toBe(true);
  });

  it("blocks direct push to main and force push, while allowing feature branch push", async () => {
    const mainPushBody = Buffer.concat([
      buildGitPktLine(
        `1111111111111111111111111111111111111111 2222222222222222222222222222222222222222 refs/heads/main\0report-status\n`,
      ),
      Buffer.from("0000"),
    ]);
    const mainRes = await fetch(
      `http://127.0.0.1:${proxyPort}/s/tok_partner_123/github/acme/partner-app.git/git-receive-pack`,
      { method: "POST", body: mainPushBody },
    );
    expect(mainRes.status).toBe(403);
    expect(await mainRes.text()).toContain("protected branch");

    const forcePushBody = Buffer.concat([
      buildGitPktLine(
        `aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb refs/heads/feat/rebase\0report-status\n`,
      ),
      Buffer.from("0000"),
    ]);
    const forceRes = await fetch(
      `http://127.0.0.1:${proxyPort}/s/tok_partner_123/github/acme/partner-app.git/git-receive-pack`,
      { method: "POST", body: forcePushBody },
    );
    expect(forceRes.status).toBe(403);
    expect(await forceRes.text()).toContain("force push");

    const featPushBody = Buffer.concat([
      buildGitPktLine(
        `${ZERO_OID} 3333333333333333333333333333333333333333 refs/heads/feat/clean\0report-status\n`,
      ),
      Buffer.from("0000"),
    ]);
    const featRes = await fetch(
      `http://127.0.0.1:${proxyPort}/s/tok_partner_123/github/acme/partner-app.git/git-receive-pack`,
      { method: "POST", body: featPushBody },
    );
    expect(featRes.status).toBe(200);
  });

  it("injects Bearer PAT on GitHub API and captures PR attribution automatically", async () => {
    const prRes = await fetch(
      `http://127.0.0.1:${proxyPort}/s/tok_partner_123/github-api/repos/acme/partner-app/pulls`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ title: "feat: zero-cred PR", head: "feat/zero-cred", base: "main" }),
      },
    );
    expect(prRes.status).toBe(201);
    expect(lastUpstreamAuth).toBe("Bearer secret-pat-partner");
    expect(createdPrs).toHaveLength(1);
    expect(createdPrs[0]).toMatchObject({
      sessionId: "ses_partner",
      repo: "acme/partner-app",
      prNumber: 17,
    });

    const forbiddenApiRes = await fetch(
      `http://127.0.0.1:${proxyPort}/s/tok_partner_123/github-api/repos/acme/internal-secret/pulls`,
      { method: "POST", body: "{}" },
    );
    expect(forbiddenApiRes.status).toBe(403);
  });

  it("blocks CONNECT to unlisted domains and metadata IPs", async () => {
    const sendConnect = (target: string, token?: string) =>
      new Promise<string>((resolve) => {
        const sock = net.connect(proxyPort, "127.0.0.1", () => {
          const authLine = token
            ? `Proxy-Authorization: Basic ${Buffer.from(`kovin:${token}`).toString("base64")}\r\n`
            : "";
          sock.write(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n${authLine}\r\n`);
        });
        let data = "";
        sock.on("data", (d) => {
          data += d.toString("utf8");
          sock.destroy();
        });
        sock.on("close", () => resolve(data));
      });

    expect(await sendConnect("evil.example.com:443", "tok_partner_123")).toContain("403 Forbidden");
    expect(await sendConnect("169.254.169.254:443", "tok_partner_123")).toContain("403 Forbidden");
    expect(await sendConnect("registry.npmjs.org:443")).toContain("407 Proxy Authentication Required");
  });

  it("routes root-origin *.localhost subdomains, legacy redirects, WebSocket HMR upgrades, and authenticated previews", async () => {
    const httpReq = (
      port: number,
      path: string,
      headers: Record<string, string> = {},
    ): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> =>
      new Promise((resolve, reject) => {
        const req = http.request({ hostname: "127.0.0.1", port, path, headers }, (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (c: Buffer) => chunks.push(c));
          res.on("end", () =>
            resolve({
              status: res.statusCode ?? 0,
              headers: res.headers,
              body: Buffer.concat(chunks).toString("utf8"),
            }),
          );
        });
        req.on("error", reject);
        req.end();
      });

    const url = previewProxy.registerPreview({
      sessionId: "ses_partner",
      containerPort: 5173,
      targetHost: "127.0.0.1",
      targetPort: fakeAppPort,
    });
    expect(url).toBe(`http://ses-partner-5173.localhost:${previewPort}/`);

    // 1. Subdomain root-path request (Vite assets at /src/main.tsx) rewrites Host to localhost:5173
    const subRes = await httpReq(previewPort, "/src/main.tsx?t=123", {
      host: `ses-partner-5173.localhost:${previewPort}`,
    });
    expect(subRes.status).toBe(200);
    expect(subRes.body).toBe("preview-hello:/src/main.tsx?t=123|host=localhost:5173|cookie=");

    // 2. Legacy /preview/<id>/<port>/... redirects HTML browser visits to subdomain origin
    const legacyHtml = await httpReq(previewPort, "/preview/ses_partner/5173/dashboard?tab=1", {
      accept: "text/html",
    });
    expect(legacyHtml.status).toBe(302);
    expect(legacyHtml.headers.location).toBe(
      `http://ses-partner-5173.localhost:${previewPort}/dashboard?tab=1`,
    );

    // 3. WebSocket upgrade forwarding (Vite HMR)
    const wsResult = await new Promise<string>((resolve, reject) => {
      const sock = net.connect(previewPort, "127.0.0.1", () => {
        sock.write(
          `GET /@vite/hmr HTTP/1.1\r\n` +
            `Host: ses-partner-5173.localhost:${previewPort}\r\n` +
            `Upgrade: websocket\r\n` +
            `Connection: Upgrade\r\n\r\n`,
        );
      });
      let acc = "";
      let sentPing = false;
      sock.on("data", (chunk) => {
        acc += chunk.toString("utf8");
        if (!sentPing && acc.includes("101 Switching Protocols")) {
          sentPing = true;
          sock.write("hmr-ping");
        } else if (acc.includes("echo:hmr-ping")) {
          sock.destroy();
          resolve(acc);
        }
      });
      sock.on("error", reject);
    });
    expect(wsResult).toContain("101 Switching Protocols");
    expect(wsResult).toContain("X-Seen-Host: localhost:5173");
    expect(wsResult).toContain("echo:hmr-ping");

    // 4. Authenticated preview proxy enforces HMAC grant cookie & strips auth cookie before upstream
    const authedPreview = new KovinPreviewProxy({
      requireAuth: true,
      sessionSecret: "preview-hmac-secret",
      controlPlaneOrigin: "http://127.0.0.1:4310",
    });
    const authedAddr = await authedPreview.start(0, "127.0.0.1");
    try {
      authedPreview.registerPreview({
        sessionId: "ses_emp_1",
        containerPort: 5173,
        targetHost: "127.0.0.1",
        targetPort: fakeAppPort,
      });

      const unauthApi = await httpReq(authedAddr.port, "/api/data", {
        host: `ses-emp-1-5173.localhost:${authedAddr.port}`,
      });
      expect(unauthApi.status).toBe(401);

      const unauthHtml = await httpReq(authedAddr.port, "/app", {
        host: `ses-emp-1-5173.localhost:${authedAddr.port}`,
        accept: "text/html",
      });
      expect(unauthHtml.status).toBe(302);
      expect(unauthHtml.headers.location).toBe(
        "http://127.0.0.1:4310/auth/preview-launch/ses_emp_1/5173?returnTo=%2Fapp",
      );

      const launchUrl = new URL(
        authedPreview.createAuthRedirectUrl({
          sessionId: "ses_emp_1",
          containerPort: 5173,
          actorId: "oidc:alice",
          returnPath: "/app",
        }),
      );
      const exchangeRes = await httpReq(authedAddr.port, `${launchUrl.pathname}${launchUrl.search}`, {
        host: `ses-emp-1-5173.localhost:${authedAddr.port}`,
      });
      expect(exchangeRes.status).toBe(302);
      expect(exchangeRes.headers.location).toBe("/app");
      const setCookie = Array.isArray(exchangeRes.headers["set-cookie"])
        ? exchangeRes.headers["set-cookie"][0]
        : exchangeRes.headers["set-cookie"];
      expect(setCookie).toContain("kovin_preview_grant=");
      expect(setCookie).toContain("HttpOnly");
      const grantCookiePair = setCookie!.split(";")[0];

      // Authenticated request passes through and strips kovin_preview_grant while keeping app cookies
      const authedHit = await httpReq(authedAddr.port, "/app", {
        host: `ses-emp-1-5173.localhost:${authedAddr.port}`,
        cookie: `${grantCookiePair}; app_theme=dark`,
      });
      expect(authedHit.status).toBe(200);
      expect(authedHit.body).toBe("preview-hello:/app|host=localhost:5173|cookie=app_theme=dark");
    } finally {
      await authedPreview.stop();
    }
  });
});
