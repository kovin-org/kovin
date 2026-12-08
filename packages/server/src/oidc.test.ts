import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import type net from "node:net";
import os from "node:os";
import path from "node:path";
import { getDefaultConfig } from "@kovin/core";
import { LocalMockSandboxProvider } from "@kovin/sandbox-docker";
import {
  SlackSocketTriggerAdapter,
  type SlackSocketEventPayload,
} from "@kovin/trigger-slack";
import { SignJWT, exportJWK, generateKeyPair } from "jose";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { KovinControlPlane, createKovinApp } from "./index.js";

function extractCookieHeader(setCookieHeaders: string[]): string {
  return setCookieHeaders
    .map((h) => h.split(";")[0])
    .filter(Boolean)
    .join("; ");
}

describe("Standard OIDC SSO (PKCE + JWKS + HttpOnly signed session cookie)", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "kovin-oidc-test-"));
  let idpServer: http.Server;
  let idpOrigin = "";
  let issuedCodes = new Map<
    string,
    { nonce: string; codeChallenge: string; user: { sub: string; name: string; email: string; groups: string[] } }
  >();

  beforeAll(async () => {
    const { publicKey, privateKey } = await generateKeyPair("RS256");
    const publicJwk = await exportJWK(publicKey);
    publicJwk.kid = "test-kid-1";
    publicJwk.alg = "RS256";
    publicJwk.use = "sig";

    idpServer = http.createServer(async (req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");

      if (url.pathname === "/realms/kovin/.well-known/openid-configuration") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            issuer: `${idpOrigin}/realms/kovin`,
            authorization_endpoint: `${idpOrigin}/realms/kovin/auth`,
            token_endpoint: `${idpOrigin}/realms/kovin/token`,
            jwks_uri: `${idpOrigin}/realms/kovin/jwks`,
            end_session_endpoint: `${idpOrigin}/realms/kovin/logout`,
          }),
        );
        return;
      }

      if (url.pathname === "/realms/kovin/jwks") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ keys: [publicJwk] }));
        return;
      }

      if (req.method === "POST" && url.pathname === "/realms/kovin/token") {
        const chunks: Buffer[] = [];
        for await (const c of req) chunks.push(c as Buffer);
        const params = new URLSearchParams(Buffer.concat(chunks).toString("utf8"));
        const code = params.get("code") ?? "";
        const verifier = params.get("code_verifier") ?? "";
        const entry = issuedCodes.get(code);
        if (!entry) {
          res.writeHead(400, { "content-type": "application/json" });
          res.end(JSON.stringify({ error: "invalid_grant" }));
          return;
        }
        // Verify PKCE S256 strictly just like real Okta / Keycloak
        const computedChallenge = crypto.createHash("sha256").update(verifier).digest("base64url");
        if (computedChallenge !== entry.codeChallenge) {
          res.writeHead(400, { "content-type": "application/json" });
          res.end(JSON.stringify({ error: "invalid_pkce" }));
          return;
        }

        const idToken = await new SignJWT({
          name: entry.user.name,
          email: entry.user.email,
          groups: entry.user.groups,
          nonce: entry.nonce,
        })
          .setProtectedHeader({ alg: "RS256", kid: "test-kid-1" })
          .setIssuer(`${idpOrigin}/realms/kovin`)
          .setSubject(entry.user.sub)
          .setAudience("kovin-web")
          .setIssuedAt()
          .setExpirationTime("5m")
          .sign(privateKey);

        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ id_token: idToken, access_token: "fake-access-token" }));
        return;
      }

      res.writeHead(404);
      res.end("not found");
    });

    await new Promise<void>((resolve) => idpServer.listen(0, "127.0.0.1", () => resolve()));
    const addr = idpServer.address() as net.AddressInfo;
    idpOrigin = `http://127.0.0.1:${addr.port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => idpServer.close(() => resolve()));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("enforces SSO login, rejects spoofed headers & tampered cookies, and separates employee vs partner via IdP groups", async () => {
    process.env.TEST_OIDC_CLIENT_ID = "kovin-web";
    process.env.TEST_OIDC_CLIENT_SECRET = "kovin-local-secret";
    process.env.TEST_OIDC_SESSION_SECRET = "super-secret-hmac-key-for-test";

    const config = getDefaultConfig();
    config.server.dataDir = tmpDir;
    config.proxy.port = 0;
    config.preview.port = 0;
    config.sandbox.provider = "mock";
    config.auth.provider = "oidc";
    config.auth.oidc.issuerUrl = `${idpOrigin}/realms/kovin`;
    config.auth.oidc.clientIdEnvVar = "TEST_OIDC_CLIENT_ID";
    config.auth.oidc.clientSecretEnvVar = "TEST_OIDC_CLIENT_SECRET";
    config.auth.oidc.sessionSecretEnvVar = "TEST_OIDC_SESSION_SECRET";
    config.auth.oidc.employeeGroups = ["kovin-employees"];
    config.github.allowedRepos = ["kovin-org/*"];
    config.policy.classifications = {
      partner: { label: "パートナー可", level: 1 },
      employee: { label: "正社員限定", level: 2 },
    };

    const cp = new KovinControlPlane({
      config,
      sandboxProvider: new LocalMockSandboxProvider({ rootDir: path.join(tmpDir, "sbx") }),
    });

    const slackPosted: Array<{ channel: string; threadTs?: string; text: string }> = [];
    let emitSlackEvent: (event: SlackSocketEventPayload) => Promise<void> = async () => {};
    cp.registerTriggerAdapter(
      new SlackSocketTriggerAdapter({
        botToken: "xoxb-test",
        appToken: "xapp-test",
        store: cp.store,
        webUiBaseUrl: "http://127.0.0.1:4310",
        requireAccountLink: cp.isSlackAccountLinkRequired(),
        resolveLinkedActor: (uid) => cp.resolveLinkedSlackActor(uid),
        createLinkChallenge: async (input) => cp.createSlackLinkChallenge(input),
        classifierConfig: {
          employeeEmailDomains: [],
          partnerUserIds: [],
          employeeClassification: "employee",
          partnerClassification: "partner",
          failClosedToPartner: true,
        },
        resolveActorForSlack: () => {
          throw new Error("Should not fall back to unlinked Slack actor in OIDC mode");
        },
        apiClient: {
          authTest: async () => ({ botUserId: "U_BOT" }),
          getChannelInfo: async (id) =>
            id === "D_RYO"
              ? { id, isIm: true }
              : { id, name: "dev-core", isIm: false, isExtShared: false },
          listChannelMemberIds: async () => ["U_BOB_SLACK", "U_BOT"],
          getUserInfo: async (uid) =>
            uid === "U_RYO"
              ? { id: uid, name: "ryo", realName: "Ryo" }
              : { id: uid, name: "bob_slack", realName: "Bob Slack" },
          postMessage: async (p) => {
            slackPosted.push(p);
            return { ts: "999.001" };
          },
          addReaction: async () => {},
          removeReaction: async () => {},
        },
        socketRunner: {
          start: async (cb) => {
            emitSlackEvent = cb;
          },
          stop: async () => {},
        },
      }),
    );

    await cp.start();
    const app = createKovinApp(cp);

    const loginAs = async (
      user: { sub: string; name: string; email: string; groups: string[] },
      returnTo = "/",
    ): Promise<{ cookie: string; redirectTo: string }> => {
      const loginRes = await app.request(`/auth/login?returnTo=${encodeURIComponent(returnTo)}`);
      expect(loginRes.status).toBe(302);
      const idpRedirect = new URL(loginRes.headers.get("location")!);
      const flowCookies = loginRes.headers.getSetCookie();
      const state = idpRedirect.searchParams.get("state")!;
      const nonce = idpRedirect.searchParams.get("nonce")!;
      const codeChallenge = idpRedirect.searchParams.get("code_challenge")!;

      const code = `code_${crypto.randomBytes(6).toString("hex")}`;
      issuedCodes.set(code, { nonce, codeChallenge, user });

      const cbRes = await app.request(
        `/auth/callback?code=${encodeURIComponent(code)}&state=${encodeURIComponent(state)}`,
        { headers: { cookie: extractCookieHeader(flowCookies) } },
      );
      expect(cbRes.status).toBe(302);
      const sessionCookies = cbRes.headers.getSetCookie();
      const sessionCookie = sessionCookies.find((c) => c.startsWith("kovin_session="));
      expect(sessionCookie).toBeTruthy();
      expect(sessionCookie).toContain("HttpOnly");
      return {
        cookie: sessionCookie!.split(";")[0],
        redirectTo: cbRes.headers.get("location")!,
      };
    };

    try {
      // 1. Unauthenticated access (even with forged x-kovin-actor header!) -> 401
      const unauthRes = await app.request("/api/sessions", {
        headers: { "x-kovin-actor": "user-me" },
      });
      expect(unauthRes.status).toBe(401);

      // 2. Tampered session cookie -> 401
      const tamperedRes = await app.request("/api/sessions", {
        headers: { cookie: "kovin_session=eyJhY3RvciI6e319.badsignature" },
      });
      expect(tamperedRes.status).toBe(401);

      // 3. Full OIDC login as Alice (member of kovin-employees)
      const alice = await loginAs(
        {
          sub: "alice-sub",
          name: "Alice (正社員)",
          email: "alice@kovin.local",
          groups: ["kovin-employees"],
        },
        "/sessions/demo",
      );
      expect(alice.redirectTo).toBe("/sessions/demo");

      const aliceStatus = (await (
        await app.request("/auth/status", { headers: { cookie: alice.cookie } })
      ).json()) as { authenticated: boolean; actor: { role: string; classifications: string[] } };
      expect(aliceStatus.authenticated).toBe(true);
      expect(aliceStatus.actor.role).toBe("employee");
      expect(aliceStatus.actor.classifications).toContain("employee");

      // Alice creates a team employee session
      const createRes = await app.request("/api/sessions", {
        method: "POST",
        headers: { "content-type": "application/json", cookie: alice.cookie },
        body: JSON.stringify({
          visibility: "team",
          classification: "employee",
          initialPrompt: "Internal roadmap task",
          waitInitialPrompt: false,
        }),
      });
      expect(createRes.status).toBe(201);
      const { session: aliceSession } = (await createRes.json()) as { session: { id: string } };

      // 4. Full OIDC login as Bob (no kovin-employees group -> partner)
      const bob = await loginAs({
        sub: "bob-sub",
        name: "Bob (パートナー)",
        email: "bob@partner.example",
        groups: [],
      });

      const bobStatus = (await (
        await app.request("/auth/status", { headers: { cookie: bob.cookie } })
      ).json()) as { authenticated: boolean; actor: { role: string; classifications: string[] } };
      expect(bobStatus.actor.role).toBe("partner");
      expect(bobStatus.actor.classifications).toEqual(["partner"]);

      // Bob CAN create a partner session targeting the shared Org repo
      const bobCreateRes = await app.request("/api/sessions", {
        method: "POST",
        headers: { "content-type": "application/json", cookie: bob.cookie },
        body: JSON.stringify({
          repo: "kovin-org/todo-app",
          visibility: "team",
          classification: "partner",
          initialPrompt: "Inspect todo-app",
          waitInitialPrompt: false,
        }),
      });
      expect(bobCreateRes.status).toBe(201);

      // Bob opening Alice's employee session URL directly -> 403 POLICY_DENIED
      const bobViewAlice = await app.request(`/api/sessions/${aliceSession.id}`, {
        headers: { cookie: bob.cookie },
      });
      expect(bobViewAlice.status).toBe(403);

      // Preview authorization: Alice's employee preview is reachable by Alice, blocked (403) for Bob, login-gated for anon
      cp.previewProxy.registerPreview({
        sessionId: aliceSession.id,
        containerPort: 5173,
        targetHost: "127.0.0.1",
        targetPort: 5173,
      });
      const anonPreview = await app.request(`/auth/preview-launch/${aliceSession.id}/5173`);
      expect(anonPreview.status).toBe(302);
      expect(anonPreview.headers.get("location")).toContain("/auth/login?returnTo=");

      const bobPreview = await app.request(`/auth/preview-launch/${aliceSession.id}/5173`, {
        headers: { cookie: bob.cookie },
      });
      expect(bobPreview.status).toBe(403);

      const alicePreview = await app.request(`/auth/preview-launch/${aliceSession.id}/5173`, {
        headers: { cookie: alice.cookie },
      });
      expect(alicePreview.status).toBe(302);
      expect(alicePreview.headers.get("location")).toContain(".localhost:");
      expect(alicePreview.headers.get("location")).toContain("/__kovin_preview_auth?token=");

      // 5. Slack <-> OIDC Account Linking flow (unlinked reject -> CSRF confirm -> auto-resume DM -> safe intersection -> unlink)
      const sessionsBeforeSlack = cp.store.listSessions().length;
      await emitSlackEvent({
        type: "message",
        channel: "D_RYO",
        channel_type: "im",
        user: "U_RYO",
        text: "DM からテストセッション開始",
        ts: "1800.001",
      });
      expect(cp.store.listSessions().length).toBe(sessionsBeforeSlack);
      const linkMsg = slackPosted.find((m) => m.text.includes("/auth/link-slack?token="));
      expect(linkMsg).toBeTruthy();
      const linkUrlMatch = linkMsg!.text.match(/https?:\/\/[^|>\s]+\/auth\/link-slack\?token=([^|>\s]+)/);
      expect(linkUrlMatch).toBeTruthy();
      const linkPath = `/auth/link-slack?token=${linkUrlMatch![1]}`;
      const rawLinkToken = decodeURIComponent(linkUrlMatch![1]);

      // Unauthenticated hit -> redirected to /auth/login preserving returnTo
      const anonLinkRes = await app.request(linkPath);
      expect(anonLinkRes.status).toBe(302);
      expect(anonLinkRes.headers.get("location")).toContain("/auth/login?returnTo=");

      // Authenticated Alice GET -> renders confirmation form (does NOT link on GET)
      const getLinkRes = await app.request(linkPath, {
        headers: { cookie: alice.cookie },
      });
      expect(getLinkRes.status).toBe(200);
      const linkHtml = await getLinkRes.text();
      expect(linkHtml).toContain("Ryo");
      expect(cp.resolveLinkedSlackActor("U_RYO")).toBeUndefined();
      const csrfMatch = linkHtml.match(/name="csrf" value="([^"]+)"/);
      expect(csrfMatch).toBeTruthy();
      const csrfCookie = getLinkRes.headers
        .getSetCookie()
        .find((ck) => ck.startsWith("kovin_link_csrf="))!
        .split(";")[0];

      // POST with wrong CSRF -> 403
      const badCsrfRes = await app.request("/auth/link-slack", {
        method: "POST",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          cookie: `${alice.cookie}; ${csrfCookie}`,
        },
        body: new URLSearchParams({ token: rawLinkToken, csrf: "wrong-csrf" }).toString(),
      });
      expect(badCsrfRes.status).toBe(403);

      // Re-fetch valid CSRF and complete POST link -> links U_RYO to Alice and auto-starts DM session owned by Alice!
      const getLinkRes2 = await app.request(linkPath, { headers: { cookie: alice.cookie } });
      const linkHtml2 = await getLinkRes2.text();
      const csrf2 = linkHtml2.match(/name="csrf" value="([^"]+)"/)![1];
      const csrfCookie2 = getLinkRes2.headers
        .getSetCookie()
        .find((ck) => ck.startsWith("kovin_link_csrf="))!
        .split(";")[0];

      const postLinkRes = await app.request("/auth/link-slack", {
        method: "POST",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          cookie: `${alice.cookie}; ${csrfCookie2}`,
        },
        body: new URLSearchParams({ token: rawLinkToken, csrf: csrf2 }).toString(),
      });
      expect(postLinkRes.status).toBe(200);
      expect(cp.resolveLinkedSlackActor("U_RYO")?.id).toBe("oidc:alice-sub");

      // Single-use token replay is rejected
      const replayRes = await app.request(linkPath, { headers: { cookie: alice.cookie } });
      expect(replayRes.status).toBe(400);

      // Auto-resumed DM session belongs to Alice (visible to Alice, 403 to Bob)
      const dmSession = cp.store
        .listSessions()
        .find((s) => s.visibility === "personal" && s.ownerId === "oidc:alice-sub");
      expect(dmSession).toBeTruthy();
      expect((await app.request(`/api/sessions/${dmSession!.id}`, { headers: { cookie: alice.cookie } })).status).toBe(200);
      expect((await app.request(`/api/sessions/${dmSession!.id}`, { headers: { cookie: bob.cookie } })).status).toBe(403);

      // Partner linked to Slack mentioning @kovin in internal channel -> safe intersection keeps classification = partner
      cp.store.upsertIdentityLink({
        provider: "slack",
        externalUserId: "U_BOB_SLACK",
        externalUserName: "Bob Slack",
        actorId: "oidc:bob-sub",
        actorName: "Bob (パートナー)",
        actorRole: "partner",
        classifications: ["partner"],
      });
      await emitSlackEvent({
        type: "app_mention",
        channel: "C_DEV_INTERNAL",
        user: "U_BOB_SLACK",
        text: "<@U_BOT> 社内チャンネルから質問",
        ts: "1800.002",
      });
      const bobSlackSession = cp.store
        .listSessions()
        .find((s) => s.ownerId === "oidc:bob-sub" && s.title.includes("社内チャンネルから質問"));
      expect(bobSlackSession).toBeTruthy();
      expect(bobSlackSession!.classification).toBe("partner");

      // Unlink API removes Alice's Slack identity
      const unlinkRes = await app.request("/api/auth/links/slack/unlink", {
        method: "POST",
        headers: { cookie: alice.cookie },
      });
      expect(unlinkRes.status).toBe(200);
      expect(cp.resolveLinkedSlackActor("U_RYO")).toBeUndefined();

      // 6. Logout clears cookie and redirects to IdP end_session_endpoint
      const logoutRes = await app.request("/auth/logout", {
        headers: { cookie: bob.cookie },
      });
      expect(logoutRes.status).toBe(302);
      expect(logoutRes.headers.get("location")).toContain("/realms/kovin/logout");
    } finally {
      await cp.stop();
      delete process.env.TEST_OIDC_CLIENT_ID;
      delete process.env.TEST_OIDC_CLIENT_SECRET;
      delete process.env.TEST_OIDC_SESSION_SECRET;
    }
  });
});
