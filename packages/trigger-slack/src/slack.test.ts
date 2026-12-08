import { KovinStore, type SessionRecord, type TriggerHandlers } from "@kovin/core";
import { describe, expect, it } from "vitest";
import {
  SlackSocketTriggerAdapter,
  classifySlackContext,
  downloadSlackPrivateFile,
  markdownToSlackMrkdwn,
  type SlackApiClient,
  type SlackChannelMetadata,
  type SlackClassifierConfig,
  type SlackSocketEventPayload,
  type SlackUserProfile,
} from "./index.js";

const classifierConfig: SlackClassifierConfig = {
  employeeEmailDomains: ["kovin.jp"],
  partnerUserIds: ["U_EXPLICIT_PARTNER"],
  employeeClassification: "employee",
  partnerClassification: "partner",
  failClosedToPartner: true,
};

describe("classifySlackContext (identity-based, channel-name independent)", () => {
  it("classifies strictly by Slack Connect, guest flags, email domains, and explicit partner user IDs", () => {
    // DM from employee -> personal / employee
    expect(
      classifySlackContext({
        channel: { id: "D1", isIm: true },
        sender: { id: "U1", name: "alice", email: "alice@kovin.jp" },
        config: classifierConfig,
      }),
    ).toMatchObject({ visibility: "personal", classification: "employee" });

    // DM from external domain -> personal / partner
    expect(
      classifySlackContext({
        channel: { id: "D2", isIm: true },
        sender: { id: "U2", name: "bob", email: "bob@vendor.example" },
        config: classifierConfig,
      }),
    ).toMatchObject({ visibility: "personal", classification: "partner" });

    // Internal channel with all employee-domain members (even if named "partner-foo"!) -> employee
    expect(
      classifySlackContext({
        channel: { id: "C1", name: "partner-planning-internal" },
        sender: { id: "U1", email: "alice@kovin.jp" },
        members: [
          { id: "U1", email: "alice@kovin.jp" },
          { id: "U2", email: "carol@kovin.jp" },
        ],
        config: classifierConfig,
      }),
    ).toMatchObject({ visibility: "team", classification: "employee" });

    // Slack Connect external shared channel -> partner
    expect(
      classifySlackContext({
        channel: { id: "C2", name: "dev", isExtShared: true },
        config: classifierConfig,
      }),
    ).toMatchObject({ visibility: "team", classification: "partner" });

    // Channel with a Slack guest user -> partner
    expect(
      classifySlackContext({
        channel: { id: "C3", name: "dev" },
        members: [
          { id: "U1", email: "alice@kovin.jp" },
          { id: "U_GUEST", name: "vendor", email: "v@kovin.jp", isRestricted: true },
        ],
        config: classifierConfig,
      }),
    ).toMatchObject({ visibility: "team", classification: "partner" });

    // Channel with a non-employee email domain member -> partner
    expect(
      classifySlackContext({
        channel: { id: "C4", name: "dev" },
        members: [
          { id: "U1", email: "alice@kovin.jp" },
          { id: "U_EXT", name: "contractor", email: "contractor@agency.co.jp" },
        ],
        config: classifierConfig,
      }),
    ).toMatchObject({ visibility: "team", classification: "partner" });

    // Channel with an explicit partnerUserIds member (works on Free Slack!) -> partner
    expect(
      classifySlackContext({
        channel: { id: "C5", name: "dev" },
        members: [
          { id: "U1", email: "alice@kovin.jp" },
          { id: "U_EXPLICIT_PARTNER", name: "sub", email: "sub@kovin.jp" },
        ],
        config: classifierConfig,
      }),
    ).toMatchObject({ visibility: "team", classification: "partner" });

    // Missing email when employeeEmailDomains is configured -> fail closed to partner
    expect(
      classifySlackContext({
        channel: { id: "C6", name: "dev" },
        members: [{ id: "U_NO_EMAIL", name: "mystery" }],
        config: classifierConfig,
      }),
    ).toMatchObject({ visibility: "team", classification: "partner" });

    // Member lookup failure -> fail closed to partner
    expect(
      classifySlackContext({
        channel: { id: "C7", name: "dev-private" },
        memberLookupFailed: true,
        config: classifierConfig,
      }),
    ).toMatchObject({ visibility: "team", classification: "partner" });
  });
});

describe("SlackSocketTriggerAdapter", () => {
  it("creates durable thread-bound session on @mention, continues follow-ups without mention, deduplicates events, and posts replies/PRs", async () => {
    const store = new KovinStore(":memory:");
    const posted: Array<{ channel: string; threadTs?: string; text: string }> = [];
    const uploadedFiles: Array<{
      channel: string;
      threadTs: string;
      filename: string;
      title: string;
      content: Buffer;
      initialComment?: string;
    }> = [];
    const createdReqs: Array<{ classification: string; visibility: string; prompt: string }> = [];
    const followUps: Array<{ sessionId: string; content: string }> = [];

    const channels: Record<string, SlackChannelMetadata> = {
      C_DEV: { id: "C_DEV", name: "dev-core" },
    };
    const users: Record<string, SlackUserProfile> = {
      U_ALICE: { id: "U_ALICE", name: "alice", realName: "Alice", email: "alice@kovin.jp" },
      U_VENDOR: { id: "U_VENDOR", name: "vendor", realName: "Vendor", email: "vendor@external.io" },
    };

    const fakeApi: SlackApiClient = {
      authTest: async () => ({ botUserId: "U_BOT" }),
      getChannelInfo: async (id) => channels[id] ?? { id },
      listChannelMemberIds: async () => ["U_ALICE", "U_VENDOR", "U_BOT"],
      getUserInfo: async (id) => users[id] ?? { id },
      postMessage: async (p) => {
        posted.push(p);
        return { ts: "999.001" };
      },
      uploadFile: async (p) => {
        uploadedFiles.push(p);
      },
      addReaction: async () => {},
      removeReaction: async () => {},
    };

    let emitSocketEvent: (evt: SlackSocketEventPayload) => Promise<void> = async () => {};

    const adapter = new SlackSocketTriggerAdapter({
      botToken: "xoxb-test",
      appToken: "xapp-test",
      store,
      classifierConfig,
      webUiBaseUrl: "http://127.0.0.1:4310",
      resolveActorForSlack: ({ slackUserId, slackUserName, classification }) => ({
        id: `slack:${slackUserId}`,
        name: `${slackUserName} (Slack)`,
        role: classification === "employee" ? "employee" : "partner",
        classifications: classification === "employee" ? ["partner", "employee"] : ["partner"],
      }),
      getClassificationLabel: (c) => (c === "employee" ? "正社員限定" : "パートナー可"),
      readArtifactBuffer: async (_sid, artPath) => Buffer.from(`PNG:${artPath}`),
      apiClient: fakeApi,
      socketRunner: {
        start: async (cb) => {
          emitSocketEvent = cb;
        },
        stop: async () => {},
      },
    });

    const handlers: TriggerHandlers = {
      createSession: async (req) => {
        createdReqs.push({
          classification: req.classification,
          visibility: req.visibility,
          prompt: req.prompt,
        });
        const session: SessionRecord = store.createSession({
          title: req.prompt.slice(0, 30),
          baseBranch: "main",
          visibility: req.visibility,
          classification: req.classification,
          ownerId: req.actor.id,
          ownerName: req.actor.name,
          agentName: "kovin",
          provider: "openai-codex",
          modelId: "gpt-6.2-sol",
          sandboxStatus: "running",
          sandboxImage: "base",
          status: "running",
        });
        return session;
      },
      sendMessage: async (sessionId, _actor, content) => {
        followUps.push({ sessionId, content });
      },
    };

    await adapter.start(handlers);

    // 1. Mention in #dev-core where U_VENDOR (@external.io) is a member -> automatically classified as partner!
    // Also verify Slack mrkdwn URLs `<https://...|label>` are unwrapped into clean bare URLs.
    await emitSocketEvent({
      type: "app_mention",
      channel: "C_DEV",
      user: "U_ALICE",
      text: "<@U_BOT> <https://zenn.dev/mkj/articles/test123|zenn.dev/mkj/articles/…> README を確認して",
      ts: "1700.001",
    });
    await emitSocketEvent({
      type: "message",
      channel: "C_DEV",
      user: "U_ALICE",
      text: "<@U_BOT> <https://zenn.dev/mkj/articles/test123|zenn.dev/mkj/articles/…> README を確認して",
      ts: "1700.001",
    });

    expect(createdReqs).toHaveLength(1);
    expect(createdReqs[0]).toMatchObject({
      visibility: "team",
      classification: "partner",
      prompt: "https://zenn.dev/mkj/articles/test123 README を確認して",
    });
    expect(posted[0].text).toContain("パートナー可");
    expect(posted[0].text).toContain("社外ドメインユーザー");
    expect(posted[0].text).toMatch(/http:\/\/127\.0\.0\.1:4310\/sessions\/ses_/);

    // 2. Follow-up in the same thread WITHOUT @mention -> routes to the exact same session!
    await emitSocketEvent({
      type: "message",
      channel: "C_DEV",
      user: "U_ALICE",
      text: "ついでにテストも足して",
      ts: "1700.002",
      thread_ts: "1700.001",
    });
    expect(followUps).toHaveLength(1);
    expect(followUps[0].content).toBe("ついでにテストも足して");

    // 3. Assistant reply + PR attribution posted back to thread
    const sid = followUps[0].sessionId;
    await adapter.onSessionEvent(sid, {
      id: "e1",
      sessionId: sid,
      seq: 1,
      kind: "assistant",
      payload: { text: "[tool_call: bash]\nテストを追加して完了しました！" },
      createdAt: new Date().toISOString(),
    });
    await adapter.onSessionEvent(sid, {
      id: "e2",
      sessionId: sid,
      seq: 2,
      kind: "pr",
      payload: {
        pullRequest: {
          prNumber: 3,
          title: "test: add unit tests",
          url: "https://github.com/kovin-org/todo-app/pull/3",
          repo: "kovin-org/todo-app",
        },
      },
      createdAt: new Date().toISOString(),
    });

    expect(posted.some((p) => p.text === "テストを追加して完了しました！")).toBe(true);
    expect(posted.some((p) => p.text.includes("https://github.com/kovin-org/todo-app/pull/3"))).toBe(
      true,
    );

    // 4. Image artifact uploads straight to the Slack thread; text/markdown artifact does not spam file upload
    await adapter.onSessionEvent(sid, {
      id: "e3",
      sessionId: sid,
      seq: 3,
      kind: "artifact",
      payload: {
        artifact: {
          path: "artifacts/screenshots/todo-app.png",
          title: "Todo アプリ画面",
          mimeType: "image/png",
        },
      },
      createdAt: new Date().toISOString(),
    });
    await adapter.onSessionEvent(sid, {
      id: "e4",
      sessionId: sid,
      seq: 4,
      kind: "artifact",
      payload: {
        artifact: {
          path: "artifacts/verification.md",
          title: "検証レポート",
          mimeType: "text/markdown",
        },
      },
      createdAt: new Date().toISOString(),
    });

    expect(uploadedFiles).toHaveLength(1);
    expect(uploadedFiles[0]).toMatchObject({
      channel: "C_DEV",
      threadTs: "1700.001",
      filename: "todo-app.png",
      title: "Todo アプリ画面",
    });
    expect(uploadedFiles[0].content.toString("utf8")).toBe("PNG:artifacts/screenshots/todo-app.png");

    await adapter.stop();
    store.close();
  });

  it("converts Markdown links, bold, headings, and adjacent inline code into Slack mrkdwn", () => {
    const md = [
      "## 完了報告",
      "**Todo アプリ**を作成しました。",
      "- [ライブプレビュー](http://ses-1-5173.localhost:4312/)",
      "- [PR #4](https://github.com/kovin-org/todo-app/pull/4)",
      "`npm run typecheck`と`npm run build`は成功しました。",
      "```ts",
      "const link = '[not-converted](https://example.com)';",
      "```",
    ].join("\n");

    const slack = markdownToSlackMrkdwn(md);
    expect(slack).toContain("*完了報告*");
    expect(slack).toContain("*Todo アプリ*を作成しました。");
    expect(slack).toContain("<http://ses-1-5173.localhost:4312/|ライブプレビュー>");
    expect(slack).toContain("<https://github.com/kovin-org/todo-app/pull/4|PR #4>");
    expect(slack).toContain("`npm run typecheck` と `npm run build` は成功しました。");
    expect(slack).toContain("const link = '[not-converted](https://example.com)';");
  });

  it("downloads Slack file_share image attachments for new sessions and image-only thread follow-ups", async () => {
    const store = new KovinStore(":memory:");
    const posted: Array<{ channel: string; threadTs?: string; text: string }> = [];
    const createdReqs: Array<{
      prompt: string;
      images?: Array<{ name?: string; mimeType: string; dataBase64: string }>;
    }> = [];
    const followUps: Array<{
      sessionId: string;
      content: string;
      images?: Array<{ name?: string; mimeType: string; dataBase64: string }>;
    }> = [];

    const fakePng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x42]);
    let failScope = false;

    const fakeApi: SlackApiClient = {
      authTest: async () => ({ botUserId: "U_BOT" }),
      getChannelInfo: async (id) => ({ id, name: "dev" }),
      listChannelMemberIds: async () => ["U_ALICE", "U_BOT"],
      getUserInfo: async (id) => ({ id, name: "alice", realName: "Alice", email: "alice@kovin.jp" }),
      postMessage: async (p) => {
        posted.push(p);
        return { ts: "999.002" };
      },
      uploadFile: async () => {},
      downloadPrivateFile: async (_url) => {
        if (failScope) {
          throw new Error("missing_scope:files:read");
        }
        return { data: fakePng, contentType: "image/png" };
      },
      addReaction: async () => {},
      removeReaction: async () => {},
    };

    let emitSocketEvent: (evt: SlackSocketEventPayload) => Promise<void> = async () => {};

    const adapter = new SlackSocketTriggerAdapter({
      botToken: "xoxb-test",
      appToken: "xapp-test",
      store,
      classifierConfig,
      webUiBaseUrl: "http://127.0.0.1:4310",
      resolveActorForSlack: ({ slackUserId, slackUserName }) => ({
        id: `slack:${slackUserId}`,
        name: `${slackUserName} (Slack)`,
        role: "employee",
        classifications: ["partner", "employee"],
      }),
      apiClient: fakeApi,
      socketRunner: {
        start: async (cb) => {
          emitSocketEvent = cb;
        },
        stop: async () => {},
      },
    });

    const handlers: TriggerHandlers = {
      createSession: async (req) => {
        createdReqs.push({ prompt: req.prompt, images: req.images });
        return store.createSession({
          title: req.prompt || "Image task",
          baseBranch: "main",
          visibility: req.visibility,
          classification: req.classification,
          ownerId: req.actor.id,
          ownerName: req.actor.name,
          agentName: "kovin",
          provider: "openai-codex",
          modelId: "gpt-6.2-sol",
          sandboxStatus: "running",
          sandboxImage: "base",
          status: "running",
        });
      },
      sendMessage: async (sessionId, _actor, content, images) => {
        followUps.push({ sessionId, content, images });
      },
    };

    await adapter.start(handlers);

    // 1. Mention with attached screenshot (file_share subtype)
    await emitSocketEvent({
      type: "message",
      subtype: "file_share",
      channel: "C_DEV",
      user: "U_ALICE",
      text: "<@U_BOT> このUI崩れを直して",
      ts: "1800.001",
      files: [
        {
          id: "F1",
          name: "ui-bug.png",
          mimetype: "image/png",
          size: fakePng.length,
          url_private_download: "https://files.slack.com/files-pri/T1-F1/download/ui-bug.png",
        },
      ],
    });

    expect(createdReqs).toHaveLength(1);
    expect(createdReqs[0].prompt).toBe("このUI崩れを直して");
    expect(createdReqs[0].images).toHaveLength(1);
    expect(createdReqs[0].images![0]).toEqual({
      name: "ui-bug.png",
      mimeType: "image/png",
      dataBase64: fakePng.toString("base64"),
    });

    // 2. Image-only follow-up in the bound thread (empty text)
    await emitSocketEvent({
      type: "message",
      subtype: "file_share",
      channel: "C_DEV",
      user: "U_ALICE",
      text: "",
      ts: "1800.002",
      thread_ts: "1800.001",
      files: [
        {
          id: "F2",
          name: "after.png",
          mimetype: "image/png",
          size: fakePng.length,
          url_private_download: "https://files.slack.com/files-pri/T1-F2/download/after.png",
        },
      ],
    });

    expect(followUps).toHaveLength(1);
    expect(followUps[0].content).toBe("");
    expect(followUps[0].images).toHaveLength(1);
    expect(followUps[0].images![0].name).toBe("after.png");

    // 3. Missing files:read scope notifies user clearly
    failScope = true;
    await emitSocketEvent({
      type: "message",
      subtype: "file_share",
      channel: "C_DEV",
      user: "U_ALICE",
      text: "もう1枚",
      ts: "1800.003",
      thread_ts: "1800.001",
      files: [
        {
          id: "F3",
          name: "blocked.png",
          mimetype: "image/png",
          size: fakePng.length,
          url_private_download: "https://files.slack.com/files-pri/T1-F3/download/blocked.png",
        },
      ],
    });

    expect(posted.some((p) => p.text.includes("files:read"))).toBe(true);
    expect(followUps).toHaveLength(2);
    expect(followUps[1].images).toBeUndefined();

    await adapter.stop();
    store.close();
  });

  it("handles Slack private file redirects safely (preserves auth on *.slack.com, strips auth on S3 CDN, maps 403 to missing_scope)", async () => {
    const calls: Array<{ url: string; auth?: string }> = [];
    const fakePng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x01, 0x02]);

    // 1. Subdomain redirect -> S3 signed URL: preserves auth on *.slack.com, strips auth on S3
    const mockFetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      const headers = (init?.headers ?? {}) as Record<string, string>;
      calls.push({ url, auth: headers.authorization });

      if (url.startsWith("https://files.slack.com/files-pri/1")) {
        return new Response(null, {
          status: 302,
          headers: { location: "https://files-origin.slack.com/files-pri/1" },
        });
      }
      if (url.startsWith("https://files-origin.slack.com/files-pri/1")) {
        return new Response(null, {
          status: 302,
          headers: { location: "https://slack-files2.s3.amazonaws.com/signed?sig=abc" },
        });
      }
      if (url.startsWith("https://slack-files2.s3.amazonaws.com/")) {
        return new Response(fakePng, {
          status: 200,
          headers: { "content-type": "image/png" },
        });
      }
      return new Response("Forbidden", { status: 403 });
    }) as typeof fetch;

    const result = await downloadSlackPrivateFile(
      "https://files.slack.com/files-pri/1/download/test.png",
      "xoxb-secret",
      mockFetch,
    );
    expect(result.data.equals(fakePng)).toBe(true);
    expect(result.contentType).toBe("image/png");
    expect(calls).toEqual([
      { url: "https://files.slack.com/files-pri/1/download/test.png", auth: "Bearer xoxb-secret" },
      { url: "https://files-origin.slack.com/files-pri/1", auth: "Bearer xoxb-secret" },
      { url: "https://slack-files2.s3.amazonaws.com/signed?sig=abc", auth: undefined },
    ]);

    // 2. HTTP 403 on *.slack.com -> clear missing_scope:files:read error
    await expect(
      downloadSlackPrivateFile(
        "https://files.slack.com/files-pri/denied/test.png",
        "xoxb-secret",
        mockFetch,
      ),
    ).rejects.toThrow("missing_scope:files:read");

    // 3. Rejects non-Slack initial host (SSRF guard)
    await expect(
      downloadSlackPrivateFile("https://evil.example.com/a.png", "xoxb-secret", mockFetch),
    ).rejects.toThrow(/Refusing to fetch non-Slack file URL/);
  });
});
