import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  KOVIN_SESSION_COOKIE_NAME,
  parseCookieHeader,
  type Actor,
} from "@kovin/core";
import { Hono } from "hono";
import { deleteCookie, setCookie } from "hono/cookie";
import { cors } from "hono/cors";
import { streamSSE } from "hono/streaming";
import { z } from "zod";
import {
  BadRequestError,
  KovinControlPlane,
  NotFoundError,
  PolicyDeniedError,
} from "./control-plane.js";
import { KOVIN_OIDC_FLOW_COOKIE, sanitizeReturnTo } from "./oidc.js";

const userImageAttachmentSchema = z.object({
  name: z.string().max(200).optional(),
  mimeType: z.enum(["image/png", "image/jpeg", "image/webp", "image/gif"]),
  dataBase64: z.string().min(1).max(7_500_000),
});

const userTextFileAttachmentSchema = z.object({
  name: z.string().trim().min(1).max(200),
  mimeType: z.string().max(120).optional(),
  content: z.string().min(1).max(200_000),
});

const thinkingLevelSchema = z.enum(["off", "minimal", "low", "medium", "high", "xhigh", "max"]);

const createSessionBodySchema = z.object({
  title: z.string().max(200).optional(),
  repo: z.string().max(200).optional(),
  baseBranch: z.string().min(1).max(120).optional(),
  visibility: z.enum(["personal", "team"]).default("team"),
  classification: z.string().min(1),
  sandboxImage: z.enum(["base", "browser"]).optional(),
  provider: z.string().min(1).optional(),
  modelId: z.string().min(1).optional(),
  thinkingLevel: thinkingLevelSchema.optional(),
  initialPrompt: z.string().optional(),
  images: z.array(userImageAttachmentSchema).max(4).optional(),
  files: z.array(userTextFileAttachmentSchema).max(4).optional(),
  waitInitialPrompt: z.boolean().optional(),
});

const updateThinkingLevelBodySchema = z.object({
  thinkingLevel: thinkingLevelSchema,
});

const forkSessionBodySchema = z.object({
  atEntryId: z.number().int().positive().optional(),
  title: z.string().max(200).optional(),
  visibility: z.enum(["personal", "team"]).optional(),
  provider: z.string().min(1).optional(),
  modelId: z.string().min(1).optional(),
  thinkingLevel: thinkingLevelSchema.optional(),
  initialPrompt: z.string().optional(),
  waitInitialPrompt: z.boolean().optional(),
});

const sideChatMessageBodySchema = z.object({
  content: z.string().trim().min(1).max(16_000),
  wait: z.boolean().optional(),
});

const sideChatResetBodySchema = z.object({
  syncLatest: z.boolean().optional(),
});

const sendMessageBodySchema = z
  .object({
    content: z.string().default(""),
    images: z.array(userImageAttachmentSchema).max(4).optional(),
    files: z.array(userTextFileAttachmentSchema).max(4).optional(),
    mode: z.enum(["queue", "steer"]).optional(),
    wait: z.boolean().optional(),
  })
  .refine(
    (d) =>
      d.content.trim().length > 0 ||
      (d.images !== undefined && d.images.length > 0) ||
      (d.files !== undefined && d.files.length > 0),
    { message: "Either non-empty content or at least one image or text file is required." },
  );

const uiActionBodySchema = z.object({
  uiId: z.string().min(1).max(64),
  buttonId: z.string().min(1).max(64),
  label: z.string().min(1).max(120),
  value: z.string().max(1000).optional(),
  wait: z.boolean().optional(),
});

const updatePersonalTaskBodySchema = z.object({
  bucket: z.enum(["important", "recommended", "later", "done"]),
});

const createScheduleBodySchema = z.object({
  name: z.string().max(160).optional(),
  scheduleKind: z.enum(["cron", "once"]).optional(),
  cronExpr: z.string().max(120).optional(),
  runAt: z.string().max(80).optional(),
  delayMinutes: z.number().min(1).max(60 * 24 * 365).optional(),
  timezone: z.string().min(1).max(80).default("Asia/Tokyo"),
  enabled: z.boolean().default(true),
  targetMode: z.enum(["new_session", "optchat"]).default("new_session"),
  notifySlackDm: z.boolean().optional(),
  silentWhenNoAction: z.boolean().optional(),
  repo: z.string().max(200).optional(),
  baseBranch: z.string().min(1).max(120).optional(),
  visibility: z.enum(["personal", "team"]).default("team"),
  classification: z.string().min(1),
  provider: z.string().max(80).optional(),
  modelId: z.string().max(120).optional(),
  slackChannelId: z.string().max(64).optional(),
  slackChannelName: z.string().max(120).optional(),
  prompt: z.string().min(1).max(12_000),
});

const updateScheduleBodySchema = z.object({
  name: z.string().max(160).optional(),
  scheduleKind: z.enum(["cron", "once"]).optional(),
  cronExpr: z.string().max(120).optional(),
  runAt: z.string().max(80).optional(),
  delayMinutes: z.number().min(1).max(60 * 24 * 365).optional(),
  timezone: z.string().min(1).max(80).optional(),
  enabled: z.boolean().optional(),
  targetMode: z.enum(["new_session", "optchat"]).optional(),
  notifySlackDm: z.boolean().optional(),
  silentWhenNoAction: z.boolean().optional(),
  repo: z.string().max(200).optional(),
  baseBranch: z.string().min(1).max(120).optional(),
  visibility: z.enum(["personal", "team"]).optional(),
  classification: z.string().min(1).optional(),
  provider: z.string().max(80).optional(),
  modelId: z.string().max(120).optional(),
  slackChannelId: z.string().max(64).optional(),
  slackChannelName: z.string().max(120).optional(),
  prompt: z.string().min(1).max(12_000).optional(),
});

type AppEnv = {
  Variables: {
    actor: Actor;
  };
};

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function resolveWebDistDir(): string | undefined {
  const candidates = [
    path.resolve(__dirname, "../../web/dist"),
    path.resolve(process.cwd(), "packages/web/dist"),
  ];
  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, "index.html"))) {
      return dir;
    }
  }
  return undefined;
}

const MIME_BY_EXT: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".json": "application/json",
  ".ico": "image/x-icon",
};

const KOVIN_LINK_CSRF_COOKIE = "kovin_link_csrf";

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function renderLinkPageHtml(title: string, bodyHtml: string): string {
  return `<!doctype html>
<html lang="ja">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(title)} — kovin</title>
  <style>
    body{font-family:system-ui,-apple-system,sans-serif;background:#020617;color:#e2e8f0;margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;padding:24px}
    .card{width:100%;max-width:480px;background:#0f172a;border:1px solid #1e293b;border-radius:16px;padding:28px;box-shadow:0 20px 50px rgba(0,0,0,.5)}
    h1{font-size:18px;margin:0 0 8px;color:#fff}
    p{font-size:13px;line-height:1.6;color:#cbd5e1;margin:8px 0}
    .box{background:#020617;border:1px solid #1e293b;border-radius:12px;padding:14px;margin:16px 0;font-size:12px}
    .row{display:flex;justify-content:space-between;gap:12px;padding:4px 0}
    .label{color:#94a3b8}
    .val{color:#f8fafc;font-weight:600;text-align:right}
    .btn{display:inline-flex;align-items:center;justify-content:center;width:100%;box-sizing:border-box;padding:11px 16px;border-radius:12px;border:none;background:#4f46e5;color:#fff;font-size:14px;font-weight:600;cursor:pointer;text-decoration:none;margin-top:8px}
    .btn:hover{background:#6366f1}
    .sublink{display:block;text-align:center;margin-top:12px;font-size:12px;color:#94a3b8;text-decoration:none}
    .sublink:hover{color:#e2e8f0}
    .prompt{margin-top:10px;padding-top:10px;border-top:1px solid #1e293b;color:#94a3b8;font-size:11px;white-space:pre-wrap;word-break:break-word}
  </style>
</head>
<body>
  <div class="card">${bodyHtml}</div>
</body>
</html>`;
}

export function createKovinApp(controlPlane: KovinControlPlane): Hono<AppEnv> {
  const app = new Hono<AppEnv>();

  app.use("/api/*", cors());

  // --- OIDC / SSO Auth endpoints (public, before /api auth middleware) ---
  app.get("/auth/status", async (c) => {
    const headers: Record<string, string | undefined> = {};
    c.req.raw.headers.forEach((v, k) => {
      headers[k.toLowerCase()] = v;
    });
    const actor = await controlPlane.authProvider.resolveActor({
      headers,
      query: { actor: c.req.query("actor") },
    });
    const session = controlPlane.oidcAuthProvider?.resolveSession(headers.cookie);
    const linkedIdentities = actor ? controlPlane.store.listIdentityLinksByActor(actor.id) : [];
    return c.json({
      provider: controlPlane.authProvider.name,
      providerLabel: controlPlane.oidcClient?.providerLabel ?? "Dev Persona",
      authenticated: Boolean(actor),
      actor: actor ?? null,
      email: session?.email ?? null,
      loginUrl: controlPlane.authProvider.name === "oidc" ? "/auth/login" : null,
      linkedIdentities,
    });
  });

  app.get("/auth/login", async (c) => {
    if (!controlPlane.oidcClient) {
      return c.redirect("/");
    }
    const returnTo = sanitizeReturnTo(c.req.query("returnTo"));
    const { redirectUrl, flowCookieValue } = await controlPlane.oidcClient.createLoginRedirect(returnTo);
    const isSecure = c.req.url.startsWith("https://");
    setCookie(c, KOVIN_OIDC_FLOW_COOKIE, flowCookieValue, {
      httpOnly: true,
      sameSite: "Lax",
      secure: isSecure,
      path: "/auth",
      maxAge: 600,
    });
    return c.redirect(redirectUrl);
  });

  app.get("/auth/callback", async (c) => {
    if (!controlPlane.oidcClient || !controlPlane.oidcAuthProvider) {
      return c.html(
        renderLinkPageHtml(
          "認証設定エラー",
          `<h1>SSO ログインは有効になっていません</h1>
           <p>この環境では SSO ログインが設定されていません。</p>
           <a class="btn" href="/">トップへ戻る</a>`,
        ),
        400,
      );
    }
    const oidcErr = c.req.query("error");
    if (oidcErr) {
      const desc = c.req.query("error_description") ?? oidcErr;
      return c.html(
        renderLinkPageHtml(
          "ログイン失敗",
          `<h1>ログインに失敗しました</h1>
           <p>認証が完了しませんでした（${escapeHtml(desc)}）。もう一度お試しください。</p>
           <a class="btn" href="/auth/login">もう一度ログインする</a>`,
        ),
        401,
      );
    }
    const code = c.req.query("code");
    const state = c.req.query("state");
    if (!code || !state) {
      return c.html(
        renderLinkPageHtml(
          "ログインエラー",
          `<h1>ログイン情報が不足しています</h1>
           <p>認証リンクが無効か期限切れです。もう一度ログインし直してください。</p>
           <a class="btn" href="/auth/login">ログイン画面へ</a>`,
        ),
        400,
      );
    }

    const cookies = parseCookieHeader(c.req.header("cookie"));
    const flowCookieValue = cookies[KOVIN_OIDC_FLOW_COOKIE];
    deleteCookie(c, KOVIN_OIDC_FLOW_COOKIE, { path: "/auth" });

    try {
      const result = await controlPlane.oidcClient.handleCallback({
        code,
        state,
        flowCookieValue,
      });

      const sessionToken = controlPlane.oidcAuthProvider.issueSessionToken(
        result.actor,
        result.email,
        result.idToken,
      );
      const isSecure = c.req.url.startsWith("https://");
      setCookie(c, KOVIN_SESSION_COOKIE_NAME, sessionToken, {
        httpOnly: true,
        sameSite: "Lax",
        secure: isSecure,
        path: "/",
        maxAge: Math.floor(controlPlane.config.auth.oidc.sessionTtlHours * 3600),
      });

      controlPlane.store.recordAuditLog({
        actorId: result.actor.id,
        action: "auth.oidc_login",
        target: result.email ?? result.actor.name,
        allowed: true,
        reason: `Authenticated via ${controlPlane.oidcClient.providerLabel} as ${result.actor.role} [${result.actor.classifications.join(", ")}]`,
      });

      return c.redirect(result.returnTo);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      controlPlane.store.recordAuditLog({
        action: "auth.oidc_login",
        target: "callback",
        allowed: false,
        reason: msg,
      });
      return c.html(
        renderLinkPageHtml(
          "ログイン確認エラー",
          `<h1>ログインを確認できませんでした</h1>
           <p>認証の有効期限が切れたか、確認に失敗しました。もう一度お試しください。</p>
           <a class="btn" href="/auth/login">もう一度ログインする</a>`,
        ),
        401,
      );
    }
  });

  app.on(["GET", "POST"], "/auth/logout", async (c) => {
    const existing = controlPlane.oidcAuthProvider?.resolveSession(c.req.header("cookie"));
    deleteCookie(c, KOVIN_SESSION_COOKIE_NAME, { path: "/" });
    deleteCookie(c, KOVIN_OIDC_FLOW_COOKIE, { path: "/auth" });
    if (controlPlane.oidcClient && c.req.query("local") !== "1") {
      const origin = new URL(c.req.url).origin;
      const logoutUrl = await controlPlane.oidcClient.buildLogoutUrl({
        postLogoutRedirectUri: `${origin}/`,
        idTokenHint: existing?.idTokenHint,
      });
      if (logoutUrl) {
        return c.redirect(logoutUrl);
      }
    }
    return c.redirect("/");
  });

  // Authorized preview launcher: enforces session visibility/classification before minting a preview subdomain grant
  app.get("/auth/preview-launch/:sessionId/:port", async (c) => {
    const headers: Record<string, string | undefined> = {};
    c.req.raw.headers.forEach((v, k) => {
      headers[k.toLowerCase()] = v;
    });
    const actor = await controlPlane.authProvider.resolveActor({
      headers,
      query: { actor: c.req.query("actor") },
    });
    if (!actor) {
      if (controlPlane.authProvider.name === "oidc") {
        const reqUrl = new URL(c.req.url);
        const returnTo = `${reqUrl.pathname}${reqUrl.search}`;
        return c.redirect(`/auth/login?returnTo=${encodeURIComponent(returnTo)}`);
      }
      return c.html(
        renderLinkPageHtml(
          "ログインが必要です",
          `<h1>ログインが必要です</h1>
           <p>プレビューを表示するにはログインしてください。</p>
           <a class="btn" href="/">kovin を開く</a>`,
        ),
        401,
      );
    }

    const port = Number(c.req.param("port"));
    if (!Number.isInteger(port) || port <= 0 || port > 65535) {
      return c.html(
        renderLinkPageHtml(
          "プレビューエラー",
          `<h1>プレビューを開けませんでした</h1>
           <p>指定されたポート番号が正しくありません。</p>
           <a class="btn" href="/">kovin を開く</a>`,
        ),
        400,
      );
    }

    const launchUrl = await controlPlane.createPreviewLaunchUrl(
      actor,
      c.req.param("sessionId"),
      port,
      c.req.query("returnTo"),
    );
    return c.redirect(launchUrl);
  });

  // --- Slack <-> SSO Account Linking (GET confirmation + POST CSRF-verified completion) ---
  app.get("/auth/link-slack", async (c) => {
    const headers: Record<string, string | undefined> = {};
    c.req.raw.headers.forEach((v, k) => {
      headers[k.toLowerCase()] = v;
    });
    const actor = await controlPlane.authProvider.resolveActor({
      headers,
      query: { actor: c.req.query("actor") },
    });
    if (!actor) {
      if (controlPlane.authProvider.name === "oidc") {
        const reqUrl = new URL(c.req.url);
        const returnTo = `${reqUrl.pathname}${reqUrl.search}`;
        return c.redirect(`/auth/login?returnTo=${encodeURIComponent(returnTo)}`);
      }
      return c.html(
        renderLinkPageHtml(
          "認証が必要です",
          "<h1>認証が必要です</h1><p>ログインしてからもう一度お試しください。</p>",
        ),
        401,
      );
    }

    const token = c.req.query("token") ?? "";
    const pending = controlPlane.inspectSlackLinkToken(token);
    if (!pending) {
      return c.html(
        renderLinkPageHtml(
          "リンク期限切れ",
          `<h1>連携リンクが無効か期限切れです</h1>
           <p>有効期限（10 分）が切れたか、すでに使用済みです。Slack からもう一度メッセージを送って新しいリンクを取得してください。</p>
           <a class="btn" href="/">kovin を開く</a>`,
        ),
        400,
      );
    }

    const session = controlPlane.oidcAuthProvider?.resolveSession(headers.cookie);
    const csrf = crypto.randomBytes(16).toString("base64url");
    const isSecure = c.req.url.startsWith("https://");
    setCookie(c, KOVIN_LINK_CSRF_COOKIE, csrf, {
      httpOnly: true,
      sameSite: "Lax",
      secure: isSecure,
      path: "/auth/link-slack",
      maxAge: 600,
    });

    const classLabels = actor.classifications
      .map((cid) => controlPlane.policyEngine.getClassification(cid)?.label ?? cid)
      .join(" / ");
    const promptPreview =
      pending.prompt.length > 140 ? `${pending.prompt.slice(0, 140)}…` : pending.prompt;

    return c.html(
      renderLinkPageHtml(
        "Slack アカウント連携の確認",
        `<h1>Slack アカウント連携</h1>
         <p>以下の Slack アカウントを、現在ログイン中のアカウントに紐づけます。心当たりのないリンクの場合は連携しないでください。</p>
         <div class="box">
           <div class="row"><span class="label">Slack ユーザー</span><span class="val">${escapeHtml(pending.slackUserName)}</span></div>
           <div class="row"><span class="label">ログイン中のアカウント</span><span class="val">${escapeHtml(actor.name)}${session?.email ? ` (${escapeHtml(session.email)})` : ""}</span></div>
           <div class="row"><span class="label">付与される区分</span><span class="val">${escapeHtml(classLabels)}</span></div>
           <div class="prompt">保留中の指示: ${escapeHtml(promptPreview)}</div>
         </div>
         <form method="POST" action="/auth/link-slack">
           <input type="hidden" name="token" value="${escapeHtml(token)}" />
           <input type="hidden" name="csrf" value="${escapeHtml(csrf)}" />
           <button type="submit" class="btn">このアカウントと連携して開始する</button>
         </form>
         ${
           controlPlane.authProvider.name === "oidc"
             ? `<a class="sublink" href="/auth/logout">別のアカウントでログインし直す</a>`
             : ""
         }`,
      ),
    );
  });

  app.post("/auth/link-slack", async (c) => {
    const headers: Record<string, string | undefined> = {};
    c.req.raw.headers.forEach((v, k) => {
      headers[k.toLowerCase()] = v;
    });
    const actor = await controlPlane.authProvider.resolveActor({
      headers,
      query: { actor: c.req.query("actor") },
    });
    if (!actor) {
      return c.html(
        renderLinkPageHtml("認証エラー", "<h1>ログインが必要です</h1>"),
        401,
      );
    }

    const body = await c.req.parseBody();
    const token = typeof body.token === "string" ? body.token : "";
    const csrf = typeof body.csrf === "string" ? body.csrf : "";
    const cookies = parseCookieHeader(c.req.header("cookie"));
    const expectedCsrf = cookies[KOVIN_LINK_CSRF_COOKIE];
    deleteCookie(c, KOVIN_LINK_CSRF_COOKIE, { path: "/auth/link-slack" });

    if (!csrf || !expectedCsrf || csrf !== expectedCsrf) {
      return c.html(
        renderLinkPageHtml(
          "確認エラー",
          "<h1>確認セッションが無効です</h1><p>Slack の連携リンクをもう一度開き直してください。</p>",
        ),
        403,
      );
    }

    const session = controlPlane.oidcAuthProvider?.resolveSession(headers.cookie);
    const { link, sessionId } = await controlPlane.completeSlackLink(actor, session?.email, token);
    const nextHref = sessionId ? `/sessions/${encodeURIComponent(sessionId)}` : "/";
    const nextLabel = sessionId ? "開始されたセッションを開く" : "kovin を開く";

    return c.html(
      renderLinkPageHtml(
        "連携完了",
        `<h1>Slack アカウント連携が完了しました</h1>
         <p><strong>${escapeHtml(link.externalUserName ?? link.externalUserId)}</strong> と <strong>${escapeHtml(actor.name)}</strong> の連携を保存しました。次回からは Slack からそのまま kovin を呼び出せます。</p>
         <a class="btn" href="${nextHref}">${nextLabel}</a>`,
      ),
    );
  });

  // Resolve actor via pluggable AuthProvider for all /api routes (except /api/health)
  app.use("/api/*", async (c, next) => {
    if (c.req.path === "/api/health") {
      return next();
    }
    const headers: Record<string, string | undefined> = {};
    c.req.raw.headers.forEach((v, k) => {
      headers[k.toLowerCase()] = v;
    });
    const actor = await controlPlane.authProvider.resolveActor({
      headers,
      query: { actor: c.req.query("actor") },
    });
    if (!actor) {
      return c.json(
        {
          error:
            controlPlane.authProvider.name === "oidc"
              ? "Authentication required. Sign in via /auth/login."
              : "Unknown or unauthorized actor",
          code: "UNAUTHENTICATED",
        },
        401,
      );
    }
    c.set("actor", actor);
    return next();
  });

  app.onError((err, c) => {
    if (err instanceof BadRequestError) {
      return c.json({ error: err.message, code: "BAD_REQUEST" }, 400);
    }
    if (err instanceof PolicyDeniedError) {
      return c.json({ error: err.message, code: "POLICY_DENIED" }, 403);
    }
    if (err instanceof NotFoundError) {
      return c.json({ error: err.message, code: "NOT_FOUND" }, 404);
    }
    if (err instanceof z.ZodError) {
      return c.json({ error: "Invalid request payload", issues: err.issues }, 400);
    }
    const message = err instanceof Error ? err.message : String(err);
    return c.json({ error: message }, 500);
  });

  app.get("/api/health", (c) =>
    c.json({
      ok: true,
      sandboxProvider: controlPlane.sandboxProvider.name,
      proxy: controlPlane.outboundProxy.getAddress(),
      previewBaseUrl: controlPlane.previewProxy.getBaseUrl(),
    }),
  );

  app.get("/api/meta", async (c) => {
    const actor = c.get("actor");
    return c.json(await controlPlane.getMeta(actor));
  });

  app.get("/api/usage", (c) => {
    const actor = c.get("actor");
    const days = Number(c.req.query("days") ?? "14") || 14;
    return c.json(controlPlane.getUsageAnalytics(actor, days));
  });

  app.get("/api/mcp", (c) => {
    const actor = c.get("actor");
    return c.json({ servers: controlPlane.listMcpServers(actor) });
  });

  app.post("/api/mcp/refresh", async (c) => {
    const actor = c.get("actor");
    const servers = await controlPlane.refreshMcpServers(actor);
    return c.json({ servers });
  });

  app.get("/api/slack/channels", async (c) => {
    const refresh = c.req.query("refresh") === "1" || c.req.query("refresh") === "true";
    const result = await controlPlane.listSlackChannels({ refresh });
    return c.json(result);
  });

  app.get("/api/schedules", (c) => {
    const actor = c.get("actor");
    const rawTargetMode = c.req.query("targetMode");
    const targetMode =
      rawTargetMode === "optchat" || rawTargetMode === "new_session"
        ? rawTargetMode
        : undefined;
    return c.json({ jobs: controlPlane.listScheduledJobs(actor, { targetMode }) });
  });

  app.post("/api/schedules", async (c) => {
    const actor = c.get("actor");
    const parsed = createScheduleBodySchema.parse(await c.req.json());
    const job = await controlPlane.createScheduledJob(actor, parsed);
    return c.json({ job }, 201);
  });

  app.patch("/api/schedules/:id", async (c) => {
    const actor = c.get("actor");
    const parsed = updateScheduleBodySchema.parse(await c.req.json());
    const job = await controlPlane.updateScheduledJob(actor, c.req.param("id"), parsed);
    return c.json({ job });
  });

  app.delete("/api/schedules/:id", (c) => {
    const actor = c.get("actor");
    const result = controlPlane.deleteScheduledJob(actor, c.req.param("id"));
    return c.json(result);
  });

  app.post("/api/schedules/:id/run", async (c) => {
    const actor = c.get("actor");
    const wait = c.req.query("wait") === "1" || c.req.query("wait") === "true";
    const result = await controlPlane.runScheduledJobNow(actor, c.req.param("id"), { wait });
    return c.json(result, 202);
  });

  app.get("/api/github/repos", async (c) => {
    const actor = c.get("actor");
    const visibility = c.req.query("visibility") === "personal" ? "personal" : "team";
    const classification = c.req.query("classification") || undefined;
    const refresh = c.req.query("refresh") === "1" || c.req.query("refresh") === "true";
    const result = await controlPlane.listGitHubRepos(actor, {
      visibility,
      classification,
      refresh,
    });
    return c.json(result);
  });

  app.get("/api/github/repos/:owner/:repo/branches", async (c) => {
    const actor = c.get("actor");
    const owner = c.req.param("owner");
    const repo = c.req.param("repo");
    const visibility = c.req.query("visibility") === "personal" ? "personal" : "team";
    const classification = c.req.query("classification") || undefined;
    const result = await controlPlane.listGitHubBranches(actor, `${owner}/${repo}`, {
      visibility,
      classification,
    });
    return c.json(result);
  });

  app.post("/api/auth/links/:provider/unlink", (c) => {
    const actor = c.get("actor");
    const provider = c.req.param("provider");
    const removed = controlPlane.unlinkExternalIdentity(actor, provider);
    return c.json({ ok: true, removed });
  });

  app.post("/api/optchat/session", async (c) => {
    const actor = c.get("actor");
    const session = await controlPlane.getOrCreateOptChatSession(actor);
    const memory = controlPlane.getOptChatMemory(actor, session.id);
    return c.json({ session, memory });
  });

  app.get("/api/sessions", (c) => {
    const actor = c.get("actor");
    return c.json(controlPlane.listVisibleSessionsWithUsage(actor));
  });

  app.get("/api/sessions/search", (c) => {
    const actor = c.get("actor");
    const q = c.req.query("q") ?? "";
    const repo = c.req.query("repo") || undefined;
    const onlyErrors =
      c.req.query("onlyErrors") === "1" || c.req.query("onlyErrors") === "true";
    const limit = Number(c.req.query("limit") ?? "25") || 25;
    const hits = controlPlane.searchSessionsForActor(actor, {
      query: q,
      repo,
      onlyErrors,
      limit,
    });
    return c.json({ query: q.trim(), hits });
  });

  app.post("/api/sessions", async (c) => {
    const actor = c.get("actor");
    const parsed = createSessionBodySchema.parse(await c.req.json());
    const session = await controlPlane.createSession(actor, parsed, {
      waitInitialPrompt: parsed.waitInitialPrompt,
    });
    return c.json({ session }, 201);
  });

  app.get("/api/sessions/:id", (c) => {
    const actor = c.get("actor");
    const detail = controlPlane.getSessionDetail(actor, c.req.param("id"));
    return c.json(detail);
  });

  app.get("/api/sessions/:id/skills", async (c) => {
    const actor = c.get("actor");
    const result = await controlPlane.getSessionSkills(actor, c.req.param("id"));
    return c.json(result);
  });

  app.get("/api/sessions/:id/optchat-memory", (c) => {
    const actor = c.get("actor");
    return c.json(controlPlane.getOptChatMemory(actor, c.req.param("id")));
  });

  app.get("/api/sessions/:id/optchat-memory/zoom", (c) => {
    const actor = c.get("actor");
    const startRaw = c.req.query("start");
    const endRaw = c.req.query("end");
    const start = Number(startRaw);
    const end = Number(endRaw ?? startRaw);
    if (
      startRaw === undefined ||
      !Number.isFinite(start) ||
      !Number.isFinite(end) ||
      start < 0 ||
      end < 0
    ) {
      throw new BadRequestError("Valid non-negative integer query parameters `start` and `end` are required.");
    }
    return c.json(
      controlPlane.zoomOptChatMemory(actor, c.req.param("id"), Math.floor(start), Math.floor(end)),
    );
  });

  app.get("/api/sessions/:id/optchat-memory/search", (c) => {
    const actor = c.get("actor");
    const q = c.req.query("q") ?? "";
    const limit = Number(c.req.query("limit") ?? "15") || 15;
    const hits = controlPlane.searchOptChatMemory(actor, c.req.param("id"), q, limit);
    return c.json({ query: q.trim(), hits });
  });

  app.get("/api/sessions/:id/tasks", (c) => {
    const actor = c.get("actor");
    const tasks = controlPlane.listPersonalTasksForSession(actor, c.req.param("id"));
    return c.json({ tasks });
  });

  app.patch("/api/sessions/:id/tasks/:taskId", async (c) => {
    const actor = c.get("actor");
    const parsed = updatePersonalTaskBodySchema.parse(await c.req.json());
    const task = controlPlane.updatePersonalTaskBucket(
      actor,
      c.req.param("id"),
      c.req.param("taskId"),
      parsed.bucket,
    );
    return c.json({ task });
  });

  app.post("/api/sessions/:id/tasks/:taskId/delegate", async (c) => {
    const actor = c.get("actor");
    const result = await controlPlane.delegatePersonalTask(
      actor,
      c.req.param("id"),
      c.req.param("taskId"),
    );
    return c.json(result, 202);
  });

  app.post("/api/sessions/:id/mark-read", (c) => {
    const actor = c.get("actor");
    return c.json(controlPlane.markSessionRead(actor, c.req.param("id")));
  });

  app.post("/api/sessions/:id/messages", async (c) => {
    const actor = c.get("actor");
    const parsed = sendMessageBodySchema.parse(await c.req.json());
    const result = await controlPlane.sendMessage(actor, c.req.param("id"), parsed.content, {
      wait: parsed.wait,
      images: parsed.images,
      files: parsed.files,
      mode: parsed.mode,
    });
    return c.json(result, 202);
  });

  app.post("/api/sessions/:id/ui-action", async (c) => {
    const actor = c.get("actor");
    const parsed = uiActionBodySchema.parse(await c.req.json());
    const result = await controlPlane.respondToUiAction(
      actor,
      c.req.param("id"),
      {
        uiId: parsed.uiId,
        buttonId: parsed.buttonId,
        label: parsed.label,
        value: parsed.value,
        source: "web",
      },
      { wait: parsed.wait },
    );
    return c.json(result, result.alreadyAnswered ? 200 : 202);
  });

  app.post("/api/sessions/:id/queue/:queueId/steer", async (c) => {
    const actor = c.get("actor");
    const result = await controlPlane.promoteQueuedMessageToSteer(
      actor,
      c.req.param("id"),
      c.req.param("queueId"),
    );
    return c.json(result, 202);
  });

  app.get("/api/sessions/:id/side-chat", (c) => {
    const actor = c.get("actor");
    return c.json(controlPlane.getSideChat(actor, c.req.param("id")));
  });

  app.post("/api/sessions/:id/side-chat/messages", async (c) => {
    const actor = c.get("actor");
    const parsed = sideChatMessageBodySchema.parse(await c.req.json());
    const result = await controlPlane.sendSideChatMessage(
      actor,
      c.req.param("id"),
      parsed.content,
      { wait: parsed.wait },
    );
    return c.json(result, 202);
  });

  app.post("/api/sessions/:id/side-chat/reset", async (c) => {
    const actor = c.get("actor");
    let rawBody: unknown = {};
    try {
      rawBody = await c.req.json();
    } catch {
      rawBody = {};
    }
    const parsed = sideChatResetBodySchema.parse(rawBody ?? {});
    const sideChat = await controlPlane.resetSideChat(actor, c.req.param("id"), parsed);
    return c.json({ sideChat });
  });

  app.post("/api/sessions/:id/side-chat/abort", async (c) => {
    const actor = c.get("actor");
    const sideChat = await controlPlane.abortSideChat(actor, c.req.param("id"));
    return c.json({ sideChat });
  });

  app.delete("/api/sessions/:id/queue/:queueId", (c) => {
    const actor = c.get("actor");
    const result = controlPlane.cancelQueuedMessage(
      actor,
      c.req.param("id"),
      c.req.param("queueId"),
    );
    return c.json(result);
  });

  app.delete("/api/sessions/:id/queue", (c) => {
    const actor = c.get("actor");
    const queue = controlPlane.clearQueuedMessages(actor, c.req.param("id"));
    return c.json({ queue });
  });

  app.post("/api/sessions/:id/archive", async (c) => {
    const actor = c.get("actor");
    const session = await controlPlane.archiveSession(actor, c.req.param("id"));
    return c.json({ session });
  });

  app.post("/api/sessions/:id/unarchive", async (c) => {
    const actor = c.get("actor");
    const session = await controlPlane.unarchiveSession(actor, c.req.param("id"));
    return c.json({ session });
  });

  app.delete("/api/sessions/:id", async (c) => {
    const actor = c.get("actor");
    const result = await controlPlane.deleteSession(actor, c.req.param("id"));
    return c.json(result);
  });

  app.post("/api/sessions/:id/abort", async (c) => {
    const actor = c.get("actor");
    await controlPlane.abortSession(actor, c.req.param("id"));
    return c.json({ ok: true });
  });

  app.patch("/api/sessions/:id/thinking-level", async (c) => {
    const actor = c.get("actor");
    const parsed = updateThinkingLevelBodySchema.parse(await c.req.json());
    const result = await controlPlane.updateSessionThinkingLevel(
      actor,
      c.req.param("id"),
      parsed.thinkingLevel,
    );
    return c.json(result);
  });

  app.post("/api/sessions/:id/fork", async (c) => {
    const actor = c.get("actor");
    let rawBody: unknown = {};
    try {
      rawBody = await c.req.json();
    } catch {
      rawBody = {};
    }
    const parsed = forkSessionBodySchema.parse(rawBody ?? {});
    const session = await controlPlane.forkSession(actor, c.req.param("id"), parsed, {
      waitInitialPrompt: parsed.waitInitialPrompt,
    });
    return c.json({ session }, 201);
  });

  app.post("/api/sessions/:id/compact", async (c) => {
    const actor = c.get("actor");
    let instructions: string | undefined;
    try {
      const body = (await c.req.json()) as { instructions?: unknown };
      if (typeof body?.instructions === "string") {
        instructions = body.instructions;
      }
    } catch {
      // empty body is fine
    }
    const result = await controlPlane.compactSession(actor, c.req.param("id"), {
      instructions,
    });
    return c.json(result);
  });

  app.post("/api/sessions/:id/sandbox/pause", async (c) => {
    const actor = c.get("actor");
    const session = await controlPlane.pauseSandbox(actor, c.req.param("id"));
    return c.json({ session });
  });

  app.post("/api/sessions/:id/sandbox/resume", async (c) => {
    const actor = c.get("actor");
    const session = await controlPlane.resumeSandbox(actor, c.req.param("id"));
    return c.json({ session });
  });

  app.get("/api/sessions/:id/changes", async (c) => {
    const actor = c.get("actor");
    const rawScope = c.req.query("scope");
    const scope = rawScope === "working" ? "working" : "branch";
    const wake = c.req.query("wake") === "1" || c.req.query("wake") === "true";
    const result = await controlPlane.getWorkspaceChanges(actor, c.req.param("id"), {
      scope,
      wake,
    });
    return c.json(result);
  });

  app.get("/api/sessions/:id/diff", async (c) => {
    const actor = c.get("actor");
    const filePath = c.req.query("path");
    if (!filePath) {
      return c.json({ error: "Missing ?path= query parameter" }, 400);
    }
    const repoPath = c.req.query("repo") || ".";
    const rawScope = c.req.query("scope");
    const scope = rawScope === "working" ? "working" : "branch";
    const result = await controlPlane.getWorkspaceFileDiff(actor, c.req.param("id"), {
      repoPath,
      filePath,
      scope,
    });
    return c.json(result);
  });

  app.get("/api/sessions/:id/files", async (c) => {
    const actor = c.get("actor");
    const dir = c.req.query("dir") || ".";
    const wake = c.req.query("wake") === "1" || c.req.query("wake") === "true";
    const result = await controlPlane.listWorkspaceFiles(actor, c.req.param("id"), {
      dir,
      wake,
    });
    return c.json(result);
  });

  app.get("/api/sessions/:id/file", async (c) => {
    const actor = c.get("actor");
    const filePath = c.req.query("path");
    if (!filePath) {
      return c.json({ error: "Missing ?path= query parameter" }, 400);
    }
    const result = await controlPlane.readWorkspaceFile(actor, c.req.param("id"), filePath);
    return c.json(result);
  });

  app.get("/api/sessions/:id/artifact", async (c) => {
    const actor = c.get("actor");
    const artifactPath = c.req.query("path");
    if (!artifactPath) {
      return c.json({ error: "Missing ?path= query parameter" }, 400);
    }
    const content = await controlPlane.readArtifact(actor, c.req.param("id"), artifactPath);
    return c.json({ path: artifactPath, content });
  });

  app.get("/api/sessions/:id/artifact-raw", async (c) => {
    const actor = c.get("actor");
    const artifactPath = c.req.query("path");
    if (!artifactPath) {
      return c.json({ error: "Missing ?path= query parameter" }, 400);
    }
    const { data, mimeType, filename } = await controlPlane.readArtifactBinary(
      actor,
      c.req.param("id"),
      artifactPath,
    );
    const safeFilename = filename.replace(/["\\\r\n]/g, "_");
    return new Response(new Uint8Array(data), {
      status: 200,
      headers: {
        "content-type": mimeType,
        "content-disposition": `inline; filename="${safeFilename}"`,
        "x-content-type-options": "nosniff",
        "cache-control": "private, max-age=300",
      },
    });
  });

  app.get("/api/sessions/:id/stream", async (c) => {
    const actor = c.get("actor");
    const sessionId = c.req.param("id");
    // Enforce visibility policy before opening stream
    const detail = controlPlane.getSessionDetail(actor, sessionId);
    const afterSeq = Number(c.req.query("afterSeq") ?? "0") || 0;

    return streamSSE(c, async (stream) => {
      for (const evt of detail.events) {
        if (evt.seq > afterSeq) {
          await stream.writeSSE({
            id: String(evt.seq),
            event: evt.kind,
            data: JSON.stringify(evt),
          });
        }
      }

      const unsubscribe = controlPlane.subscribe(sessionId, (evt) => {
        void stream.writeSSE({
          id: evt.seq > 0 ? String(evt.seq) : undefined,
          event: evt.kind,
          data: JSON.stringify(evt),
        });
      });

      const heartbeat = setInterval(() => {
        void stream.writeSSE({ event: "ping", data: "{}" });
      }, 20_000);

      await new Promise<void>((resolve) => {
        stream.onAbort(() => {
          clearInterval(heartbeat);
          unsubscribe();
          resolve();
        });
      });
    });
  });

  app.get("/api/audit", (c) => {
    const actor = c.get("actor");
    const limit = Number(c.req.query("limit") ?? "100") || 100;
    return c.json({ auditLogs: controlPlane.listVisibleAuditLogs(actor, limit) });
  });

  // Serve built Web UI static assets when available
  const webDist = resolveWebDistDir();
  if (webDist) {
    app.get("*", (c) => {
      const reqPath = c.req.path === "/" ? "/index.html" : c.req.path;
      const safeRel = path.normalize(reqPath).replace(/^(\.\.(\/|\\|$))+/, "");
      let filePath = path.join(webDist, safeRel);
      if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
        filePath = path.join(webDist, "index.html");
      }
      const ext = path.extname(filePath).toLowerCase();
      const content = fs.readFileSync(filePath);
      return c.body(content, 200, {
        "content-type": MIME_BY_EXT[ext] ?? "application/octet-stream",
      });
    });
  }

  return app;
}
