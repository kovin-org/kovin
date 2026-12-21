import { KovinStore, type SessionRecord, type TriggerHandlers } from "@kovin/core";
import { describe, expect, it } from "vitest";
import {
  SlackSocketTriggerAdapter,
  buildSlackUiButtonActionId,
  classifySlackContext,
  compileUiSpecToSlackBlocks,
  downloadSlackPrivateFile,
  extractChartsFromUiSpec,
  markdownToSlackMrkdwn,
  renderChartToPngBuffer,
  type SlackApiClient,
  type SlackBlock,
  type SlackChannelMetadata,
  type SlackClassifierConfig,
  type SlackInteractivePayload,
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

  it("compiles json-render specs into Slack Block Kit cards and handles interactive button clicks + chat.update sync", async () => {
    const spec = {
      root: "card",
      elements: {
        card: {
          type: "Card",
          props: { title: "実装方針の確認", subtitle: "Web UI & Slack 共通カード" },
          children: ["fields", "table", "chart", "actions"],
        },
        fields: {
          type: "Fields",
          props: { columns: 2 },
          children: ["f1"],
        },
        f1: {
          type: "Field",
          props: { label: "テスト", value: "54 / 54", badge: "PASS", tone: "success" },
          children: [],
        },
        table: {
          type: "Table",
          props: {
            columns: ["案", "特徴"],
            rows: [
              ["案 A", "軽量"],
              ["案 B", "公式 json-render"],
            ],
          },
          children: [],
        },
        chart: {
          type: "Chart",
          props: {
            title: "レイテンシ",
            type: "bar",
            unit: "ms",
            data: [
              { label: "案 A", value: 12 },
              { label: "案 B", value: 18 },
            ],
          },
          children: [],
        },
        actions: {
          type: "Actions",
          props: { prompt: "どちらで進めますか？" },
          children: ["btn_a", "btn_b", "link_pr"],
        },
        btn_a: {
          type: "Button",
          props: {
            id: "plan_a",
            label: "案 A で進める",
            value: "案 A で実装してください",
            recommended: true,
          },
          children: [],
        },
        btn_b: {
          type: "Button",
          props: { id: "plan_b", label: "案 B で進める", value: "案 B で実装してください" },
          children: [],
        },
        link_pr: {
          type: "LinkButton",
          props: { label: "詳細を開く", url: "https://github.com/kovin-org/kovin" },
          children: [],
        },
      },
    };

    const compiled = compileUiSpecToSlackBlocks(spec, {
      uiId: "ui_test123",
      title: "実装方針の確認",
      sessionUrl: "http://127.0.0.1:4310/sessions/ses_1",
      webUiBaseUrl: "http://127.0.0.1:4310",
    });
    expect(compiled.usedNativeTable).toBe(true);
    expect(compiled.blocks.some((b) => b.type === "header")).toBe(true);
    expect(compiled.blocks.some((b) => b.type === "table")).toBe(true);
    const actionsBlock = compiled.blocks.find((b) => b.type === "actions") as
      | { elements?: Array<Record<string, unknown>> }
      | undefined;
    expect(actionsBlock?.elements).toHaveLength(3);
    expect(actionsBlock?.elements?.[0]).toMatchObject({
      type: "button",
      action_id: buildSlackUiButtonActionId("ui_test123", "plan_a"),
      style: "primary",
    });

    // End-to-end adapter flow: post ui event -> click Slack button -> respondToUiAction -> chat.update
    const store = new KovinStore(":memory:");
    const posted: Array<{ channel: string; threadTs?: string; text: string; blocks?: SlackBlock[] }> = [];
    const updated: Array<{ channel: string; ts: string; text: string; blocks?: SlackBlock[] }> = [];
    const responded: Array<{ sessionId: string; uiId: string; buttonId: string; label: string; value?: string }> = [];

    const fakeApi: SlackApiClient = {
      authTest: async () => ({ botUserId: "U_BOT" }),
      getChannelInfo: async (id) => ({ id, name: "dev" }),
      listChannelMemberIds: async () => ["U_ALICE", "U_BOT"],
      getUserInfo: async (id) => ({ id, name: "alice", realName: "Alice", email: "alice@kovin.jp" }),
      postMessage: async (p) => {
        posted.push(p);
        return { ts: `msg_${posted.length}` };
      },
      updateMessage: async (p) => {
        updated.push(p);
      },
      addReaction: async () => {},
      removeReaction: async () => {},
    };

    let emitInteractive: (payload: SlackInteractivePayload) => Promise<void> = async () => {};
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
        start: async (_onEvent, onInteractive) => {
          if (onInteractive) emitInteractive = onInteractive;
        },
        stop: async () => {},
      },
    });

    const session = store.createSession({
      title: "Slack UI Test",
      baseBranch: "main",
      visibility: "team",
      classification: "employee",
      ownerId: "slack:U_ALICE",
      ownerName: "Alice (Slack)",
      agentName: "kovin",
      provider: "openai-codex",
      modelId: "gpt-6.2-sol",
      sandboxStatus: "running",
      sandboxImage: "base",
      status: "idle",
    });
    store.upsertTriggerBinding({
      adapter: "slack",
      externalKey: "C_DEV:1900.001",
      sessionId: session.id,
      metadata: { channelId: "C_DEV", threadTs: "1900.001" },
    });

    const uiEvent = store.appendEvent(session.id, "ui", {
      uiId: "ui_test123",
      title: "実装方針の確認",
      awaitResponse: true,
      hasInteractiveButtons: true,
      spec,
    });

    await adapter.start({
      createSession: async () => session,
      sendMessage: async () => {},
      respondToUiAction: async (sid, _actor, input) => {
        responded.push({ sessionId: sid, ...input });
        await adapter.onSessionEvent(sid, {
          id: "evt_action_1",
          sessionId: sid,
          seq: 2,
          kind: "ui_action",
          payload: {
            uiId: input.uiId,
            buttonId: input.buttonId,
            label: input.label,
            actorName: "Alice (Slack)",
            source: "slack",
          },
          createdAt: new Date().toISOString(),
        });
        return { alreadyAnswered: false };
      },
    });

    // 1. Deliver `ui` event -> posts Block Kit card
    await adapter.onSessionEvent(session.id, uiEvent);
    expect(posted).toHaveLength(1);
    expect(posted[0].blocks?.some((b) => b.type === "actions")).toBe(true);

    // 2. Simulate user clicking `plan_a` in Slack Socket Mode interactive payload
    await emitInteractive({
      type: "block_actions",
      user: { id: "U_ALICE", name: "alice" },
      channel: { id: "C_DEV" },
      message: { ts: "msg_1", thread_ts: "1900.001" },
      actions: [
        {
          type: "button",
          action_id: buildSlackUiButtonActionId("ui_test123", "plan_a"),
          value: JSON.stringify({ uiId: "ui_test123", buttonId: "plan_a", label: "案 A で進める" }),
        },
      ],
    });

    expect(responded).toHaveLength(1);
    expect(responded[0]).toMatchObject({
      sessionId: session.id,
      uiId: "ui_test123",
      buttonId: "plan_a",
      label: "案 A で進める",
      value: "案 A で実装してください",
    });

    // 3. chat.update replaced the interactive buttons with resolved confirmation while keeping LinkButton
    expect(updated).toHaveLength(1);
    const updatedJson = JSON.stringify(updated[0].blocks ?? []);
    expect(updatedJson).toContain("選択済み");
    expect(updatedJson).toContain("案 A で進める");
    expect(updatedJson).toContain("https://github.com/kovin-org/kovin");
    expect(updatedJson).not.toContain("kovin_ui_btn:");

    await adapter.stop();
    store.close();
  });

  it("renders local PNG charts (bar/line/pie), uploads them to Slack on ui events, wraps table columns, and falls back gracefully if upload fails", async () => {
    const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

    // 1. Verify all three chart types render strictly locally into valid PNG buffers
    const barPng = renderChartToPngBuffer({
      title: "用途別の適性（5段階の目安）",
      type: "bar",
      unit: "点",
      data: [
        { label: "同時書き込み：PostgreSQL", value: 5 },
        { label: "同時書き込み：SQLite", value: 2 },
        { label: "組み込みの手軽さ：PostgreSQL", value: 2 },
        { label: "組み込みの手軽さ：SQLite", value: 5 },
      ],
    });
    const linePng = renderChartToPngBuffer({
      title: "応答時間推移",
      type: "line",
      unit: "ms",
      data: [
        { label: "11/10", value: 185 },
        { label: "11/17", value: 140 },
        { label: "11/24", value: 94 },
      ],
    });
    const piePng = renderChartToPngBuffer({
      title: "内訳",
      type: "pie",
      unit: "件",
      data: [
        { label: "実装", value: 18 },
        { label: "修正", value: 12 },
      ],
    });
    for (const buf of [barPng, linePng, piePng]) {
      expect(buf.length).toBeGreaterThan(2000);
      expect(buf.subarray(0, 8).equals(PNG_MAGIC)).toBe(true);
    }

    // 2. Verify table column_settings (is_wrapped + numeric right-align), fallback header, blockquote callout, and image chartMode
    const spec = {
      root: "card",
      elements: {
        card: {
          type: "Card",
          props: {}, // intentionally omit Card.props.title to verify fallback to options.title
          children: ["callout", "table", "chart", "actions"],
        },
        callout: {
          type: "Callout",
          props: { title: "注意点", message: "本番運用では接続数に注意", tone: "warning" },
          children: [],
        },
        table: {
          type: "Table",
          props: {
            columns: ["DB", "説明", "推奨スコア"],
            rows: [
              ["PostgreSQL", "複数トランザクションが並行書き込み可能", "5 点"],
              ["SQLite", "アプリ組み込みで運用不要", "4 点"],
            ],
          },
          children: [],
        },
        chart: {
          type: "Chart",
          props: {
            title: "用途別の適性",
            type: "bar",
            unit: "点",
            data: [
              { label: "同時書き込み：PostgreSQL", value: 5 },
              { label: "同時書き込み：SQLite", value: 2 },
            ],
          },
          children: [],
        },
        actions: {
          type: "Actions",
          props: { prompt: "どちらにしますか？" },
          children: ["btn_pg"],
        },
        btn_pg: {
          type: "Button",
          props: { id: "pg", label: "PostgreSQL を選ぶ", recommended: true },
          children: [],
        },
      },
    };

    expect(extractChartsFromUiSpec(spec)).toHaveLength(1);
    const compiledImg = compileUiSpecToSlackBlocks(spec, {
      uiId: "ui_chart_1",
      title: "DB 比較カード",
      sessionUrl: "http://127.0.0.1:4310/sessions/ses_2",
      chartMode: "image",
    });
    expect(compiledImg.hasChart).toBe(true);
    expect(compiledImg.blocks.some((b) => b.type === "header")).toBe(true);
    const headerBlock = compiledImg.blocks.find((b) => b.type === "header") as {
      text?: { text?: string };
    };
    expect(headerBlock.text?.text).toBe("DB 比較カード");

    const tableBlock = compiledImg.blocks.find((b) => b.type === "table") as {
      column_settings?: Array<{ align: string; is_wrapped: boolean }>;
    };
    expect(tableBlock.column_settings).toEqual([
      { align: "left", is_wrapped: true },
      { align: "left", is_wrapped: true },
      { align: "right", is_wrapped: true },
    ]);

    const serializedImg = JSON.stringify(compiledImg.blocks);
    expect(serializedImg).toContain("> ⚠️ *注意点*");
    expect(serializedImg).toContain("下の画像に表示しています");
    expect(serializedImg).not.toContain("████");

    // 3. Adapter end-to-end: uploads PNG chart cleanly and preserves image mode on ui_action update
    const store = new KovinStore(":memory:");
    const posted: Array<{ channel: string; threadTs?: string; text: string; blocks?: SlackBlock[] }> = [];
    const updated: Array<{ channel: string; ts: string; text: string; blocks?: SlackBlock[] }> = [];
    const uploaded: Array<{ filename: string; title: string; content: Buffer }> = [];
    let failUpload = false;

    const fakeApi: SlackApiClient = {
      authTest: async () => ({ botUserId: "U_BOT" }),
      getChannelInfo: async (id) => ({ id, name: "dev" }),
      listChannelMemberIds: async () => ["U_ALICE", "U_BOT"],
      getUserInfo: async (id) => ({ id, name: "alice", realName: "Alice", email: "alice@kovin.jp" }),
      postMessage: async (p) => {
        posted.push(p);
        return { ts: `msg_${posted.length}` };
      },
      updateMessage: async (p) => {
        updated.push(p);
      },
      uploadFile: async (p) => {
        if (failUpload) throw new Error("missing_scope:files:write");
        uploaded.push({ filename: p.filename, title: p.title, content: p.content });
      },
      addReaction: async () => {},
      removeReaction: async () => {},
    };

    const adapter = new SlackSocketTriggerAdapter({
      botToken: "xoxb-test",
      appToken: "xapp-test",
      store,
      classifierConfig,
      webUiBaseUrl: "http://127.0.0.1:4310",
      resolveActorForSlack: ({ slackUserId, slackUserName }) => ({
        id: `slack:${slackUserId}`,
        name: slackUserName,
        role: "employee",
        classifications: ["partner", "employee"],
      }),
      apiClient: fakeApi,
      socketRunner: { start: async () => {}, stop: async () => {} },
    });

    const session = store.createSession({
      title: "Chart PNG Test",
      baseBranch: "main",
      visibility: "team",
      classification: "employee",
      ownerId: "slack:U_ALICE",
      ownerName: "Alice",
      agentName: "kovin",
      provider: "openai-codex",
      modelId: "gpt-6.2-sol",
      sandboxStatus: "running",
      sandboxImage: "base",
      status: "idle",
    });
    store.upsertTriggerBinding({
      adapter: "slack",
      externalKey: "C_DEV:2000.001",
      sessionId: session.id,
      metadata: { channelId: "C_DEV", threadTs: "2000.001" },
    });

    const uiEvt = store.appendEvent(session.id, "ui", {
      uiId: "ui_chart_1",
      title: "DB 比較カード",
      awaitResponse: true,
      hasInteractiveButtons: true,
      spec,
    });

    await adapter.start({
      createSession: async () => session,
      sendMessage: async () => {},
    });

    await adapter.onSessionEvent(session.id, uiEvt);
    expect(posted).toHaveLength(1);
    expect(JSON.stringify(posted[0].blocks)).not.toContain("████");
    expect(uploaded).toHaveLength(1);
    expect(uploaded[0].filename).toBe("kovin-chart-1.png");
    expect(uploaded[0].title).toBe("用途別の適性");
    expect(uploaded[0].content.subarray(0, 8).equals(PNG_MAGIC)).toBe(true);

    // Clicking button updates card while keeping image mode (no ASCII chart resurrection)
    await adapter.onSessionEvent(session.id, {
      id: "evt_act_png",
      sessionId: session.id,
      seq: 2,
      kind: "ui_action",
      payload: { uiId: "ui_chart_1", buttonId: "pg", label: "PostgreSQL を選ぶ", actorName: "Alice", source: "slack" },
      createdAt: new Date().toISOString(),
    });
    expect(updated).toHaveLength(1);
    expect(JSON.stringify(updated[0].blocks)).toContain("選択済み");
    expect(JSON.stringify(updated[0].blocks)).not.toContain("████");

    // 4. When files:write fails, adapter falls back cleanly to aligned text bar chart via chat.update
    failUpload = true;
    const uiEvt2 = store.appendEvent(session.id, "ui", {
      uiId: "ui_chart_2",
      title: "フォールバック確認",
      awaitResponse: false,
      hasInteractiveButtons: false,
      spec,
    });
    await adapter.onSessionEvent(session.id, uiEvt2);
    expect(updated).toHaveLength(2);
    expect(JSON.stringify(updated[1].blocks)).toContain("████");

    await adapter.stop();
    store.close();
  });

  it("answers @kovin /skills immediately with a Block Kit skill catalog without spawning a session", async () => {
    const store = new KovinStore(":memory:");
    const posted: Array<{ channel: string; threadTs?: string; text: string; blocks?: SlackBlock[] }> = [];
    let createdCount = 0;

    const fakeApi: SlackApiClient = {
      authTest: async () => ({ botUserId: "U_BOT" }),
      getChannelInfo: async (id) => ({ id, name: "dev" }),
      listChannelMemberIds: async () => ["U_ALICE", "U_BOT"],
      getUserInfo: async (id) => ({ id, name: "alice", realName: "Alice", email: "alice@kovin.jp" }),
      postMessage: async (p) => {
        posted.push(p);
        return { ts: `msg_${posted.length}` };
      },
      addReaction: async () => {},
      removeReaction: async () => {},
    };

    let emitEvent: (evt: SlackSocketEventPayload) => Promise<void> = async () => {};
    const adapter = new SlackSocketTriggerAdapter({
      botToken: "xoxb-test",
      appToken: "xapp-test",
      store,
      classifierConfig,
      webUiBaseUrl: "http://127.0.0.1:4310",
      resolveActorForSlack: ({ slackUserId, slackUserName }) => ({
        id: `slack:${slackUserId}`,
        name: slackUserName,
        role: "employee",
        classifications: ["partner", "employee"],
      }),
      apiClient: fakeApi,
      socketRunner: {
        start: async (onEvent) => {
          emitEvent = onEvent;
        },
        stop: async () => {},
      },
    });

    await adapter.start({
      createSession: async () => {
        createdCount++;
        throw new Error("should not create session for /skills");
      },
      sendMessage: async () => {},
    });

    await emitEvent({
      type: "app_mention",
      channel: "C_DEV",
      user: "U_ALICE",
      text: "<@U_BOT> /skills",
      ts: "2100.001",
    });

    expect(createdCount).toBe(0);
    expect(posted).toHaveLength(1);
    const json = JSON.stringify(posted[0].blocks ?? []);
    expect(json).toContain("/feature");
    expect(json).toContain("/bugfix");
    expect(json).toContain("/perf");
    expect(json).toContain("/why");
    expect(json).toContain("/blast-radius");
    expect(json).toContain("/interrogate");
    expect(json).toContain("/recall");
    expect(json).toContain("/learn");
    expect(json).toContain("/unslop");
    expect(json).toContain("手順・知見のスキル化");

    await adapter.stop();
    store.close();
  });

  it("routes top-level Slack DMs into a persistent personal OptChat single session when dmSingleSession is enabled and replies without forcing threads", async () => {
    const store = new KovinStore(":memory:");
    const posted: Array<{ channel: string; threadTs?: string; text: string }> = [];
    const sentMessages: Array<{ sessionId: string; content: string; source?: string }> = [];
    let createStandardCount = 0;

    const optSession = store.createSession({
      title: "マイセッション (OptChat)",
      baseBranch: "main",
      visibility: "personal",
      classification: "employee",
      sessionMode: "optchat",
      ownerId: "user-me",
      ownerName: "Me",
      agentName: "kovin",
      provider: "openai-codex",
      modelId: "gpt-6.3",
      sandboxStatus: "running",
      sandboxImage: "base",
      status: "idle",
    });

    const fakeApi: SlackApiClient = {
      authTest: async () => ({ botUserId: "U_BOT" }),
      getChannelInfo: async (id) => ({ id, isIm: true }),
      listChannelMemberIds: async () => [],
      getUserInfo: async (id) => ({ id, name: "alice", realName: "Alice", email: "alice@kovin.jp" }),
      postMessage: async (p) => {
        posted.push({ channel: p.channel, threadTs: p.threadTs, text: p.text });
        return { ts: `msg_${posted.length}` };
      },
      addReaction: async () => {},
      removeReaction: async () => {},
    };

    let emitEvent: (evt: SlackSocketEventPayload) => Promise<void> = async () => {};
    const adapter = new SlackSocketTriggerAdapter({
      botToken: "xoxb-test",
      appToken: "xapp-test",
      store,
      classifierConfig,
      webUiBaseUrl: "http://127.0.0.1:4310",
      dmSingleSession: true,
      resolveActorForSlack: ({ slackUserName }) => ({
        id: "user-me",
        name: slackUserName,
        role: "employee",
        classifications: ["partner", "employee"],
      }),
      apiClient: fakeApi,
      socketRunner: {
        start: async (onEvent) => {
          emitEvent = onEvent;
        },
        stop: async () => {},
      },
    });

    await adapter.start({
      createSession: async () => {
        createStandardCount++;
        return optSession;
      },
      getOrCreateOptChatSession: async () => optSession,
      sendMessage: async (sid, _actor, content, _images, opts) => {
        sentMessages.push({ sessionId: sid, content, source: opts?.source });
      },
    });

    // 1. First top-level DM binds DM -> personal OptChat session and sends with source="slack_dm"
    await emitEvent({
      type: "message",
      channel: "D_ALICE",
      channel_type: "im",
      user: "U_ALICE",
      text: "昨日のリリース手順をメモしておいて",
      ts: "3000.001",
    });
    expect(createStandardCount).toBe(0);
    expect(sentMessages).toEqual([
      {
        sessionId: optSession.id,
        content: "昨日のリリース手順をメモしておいて",
        source: "slack_dm",
      },
    ]);
    // Connection notice posted at top-level DM (no forced threadTs)
    expect(posted).toHaveLength(1);
    expect(posted[0].threadTs).toBeUndefined();
    expect(posted[0].text).toContain("マイセッション");

    // Simulate assistant reply + idle settlement for the Slack DM turn
    await adapter.onSessionEvent(optSession.id, {
      id: "evt_dm_1",
      sessionId: optSession.id,
      seq: 1,
      kind: "assistant",
      payload: { text: "メモしました！" },
      createdAt: new Date().toISOString(),
    });
    await adapter.onSessionEvent(optSession.id, {
      id: "evt_dm_idle_1",
      sessionId: optSession.id,
      seq: 2,
      kind: "status",
      payload: { status: "idle" },
      createdAt: new Date().toISOString(),
    });
    expect(posted).toHaveLength(2);
    expect(posted[1]).toMatchObject({ channel: "D_ALICE", threadTs: undefined, text: "メモしました！" });

    // 2. A Web UI turn while Slack DM is idle MUST NOT spam Slack DM
    await adapter.onSessionEvent(optSession.id, {
      id: "evt_web_1",
      sessionId: optSession.id,
      seq: 3,
      kind: "assistant",
      payload: { text: "Web UI だけの応答" },
      createdAt: new Date().toISOString(),
    });
    expect(posted).toHaveLength(2);

    // 3. Second top-level DM reuses the EXACT SAME OptChat session without re-posting the connect notice
    await emitEvent({
      type: "message",
      channel: "D_ALICE",
      channel_type: "im",
      user: "U_ALICE",
      text: "さっきのリリース手順を見せて",
      ts: "3000.002",
    });
    expect(createStandardCount).toBe(0);
    expect(sentMessages).toHaveLength(2);
    expect(sentMessages[1].sessionId).toBe(optSession.id);
    expect(sentMessages[1].source).toBe("slack_dm");
    expect(posted).toHaveLength(2); // no duplicate connect notice

    await adapter.onSessionEvent(optSession.id, {
      id: "evt_dm_2",
      sessionId: optSession.id,
      seq: 4,
      kind: "assistant",
      payload: { text: "こちらがリリース手順です。" },
      createdAt: new Date().toISOString(),
    });
    expect(posted).toHaveLength(3);
    expect(posted[2]).toMatchObject({
      channel: "D_ALICE",
      threadTs: undefined,
      text: "こちらがリリース手順です。",
    });

    await adapter.stop();
    store.close();
  });

  it("buffers proactive Duet Slack DM delivery so [NO_NOTIFY] sends zero messages while actionable briefings push top-level with header and UI card", async () => {
    const store = new KovinStore(":memory:");
    const posted: Array<{ channel: string; threadTs?: string; text: string; blocks?: unknown[] }> = [];

    const optSession = store.createSession({
      title: "マイセッション (OptChat)",
      baseBranch: "main",
      visibility: "personal",
      classification: "employee",
      sessionMode: "optchat",
      ownerId: "user-me",
      ownerName: "Me",
      agentName: "kovin",
      provider: "openai-codex",
      modelId: "gpt-6.3",
      sandboxStatus: "running",
      sandboxImage: "base",
      status: "idle",
    });

    // Existing persistent Slack DM binding for this user's OptChat session
    store.upsertTriggerBinding({
      adapter: "slack",
      externalKey: "dm:D_ME",
      sessionId: optSession.id,
      metadata: { channelId: "D_ME", threadTs: "", isOptChatDm: true },
    });

    const fakeApi: SlackApiClient = {
      authTest: async () => ({ botUserId: "U_BOT" }),
      getChannelInfo: async (id) => ({ id, isIm: true }),
      listChannelMemberIds: async () => [],
      getUserInfo: async (id) => ({ id, name: "me", realName: "Me", email: "me@kovin.jp" }),
      postMessage: async (p) => {
        posted.push({ channel: p.channel, threadTs: p.threadTs, text: p.text, blocks: p.blocks });
        return { ts: `msg_${posted.length}` };
      },
      addReaction: async () => {},
      removeReaction: async () => {},
    };

    const adapter = new SlackSocketTriggerAdapter({
      botToken: "xoxb-test",
      appToken: "xapp-test",
      store,
      classifierConfig,
      webUiBaseUrl: "http://127.0.0.1:4310",
      dmSingleSession: true,
      resolveActorForSlack: () => ({
        id: "user-me",
        name: "Me",
        role: "employee",
        classifications: ["partner", "employee"],
      }),
      apiClient: fakeApi,
      socketRunner: {
        start: async () => {},
        stop: async () => {},
      },
    });
    await adapter.start({
      createSession: async () => optSession,
      sendMessage: async () => {},
    });

    // 1. Silent proactive check: buffered events are discarded and ZERO Slack messages are posted
    expect(
      adapter.beginProactiveDmSession(optSession.id, {
        jobName: "先回りハートビート",
        silentWhenNoAction: true,
      }),
    ).toBe(true);
    await adapter.onSessionEvent(optSession.id, {
      id: "evt_p1",
      sessionId: optSession.id,
      seq: 1,
      kind: "assistant",
      payload: { text: "[NO_NOTIFY]" },
      createdAt: new Date().toISOString(),
    });
    await adapter.finishProactiveDmSession(optSession.id, { suppressed: true });
    expect(posted).toHaveLength(0);

    // 2. Actionable proactive briefing: skips intermediate tool narration and pushes header + final text + UI card top-level
    expect(
      adapter.beginProactiveDmSession(optSession.id, {
        jobName: "朝のブリーフィング (Duet)",
        silentWhenNoAction: false,
      }),
    ).toBe(true);
    await adapter.onSessionEvent(optSession.id, {
      id: "evt_p2",
      sessionId: optSession.id,
      seq: 2,
      kind: "assistant",
      payload: {
        text: "確認中です…",
        toolCalls: [{ id: "tc1", name: "bash" }],
        stopReason: "toolUse",
      },
      createdAt: new Date().toISOString(),
    });
    await adapter.onSessionEvent(optSession.id, {
      id: "evt_p3",
      sessionId: optSession.id,
      seq: 3,
      kind: "assistant",
      payload: { text: "本日の優先事項は 2 件です。" },
      createdAt: new Date().toISOString(),
    });
    await adapter.onSessionEvent(optSession.id, {
      id: "evt_p4",
      sessionId: optSession.id,
      seq: 4,
      kind: "ui",
      payload: {
        uiId: "ui_morning_1",
        title: "今朝のサマリー",
        awaitResponse: true,
        hasInteractiveButtons: true,
        spec: {
          root: "c",
          elements: {
            c: { type: "Card", props: { title: "今朝のサマリー" }, children: ["a"] },
            a: { type: "Actions", props: {}, children: ["b1"] },
            b1: { type: "Button", props: { id: "start", label: "先回り着手する", recommended: true }, children: [] },
          },
        },
      },
      createdAt: new Date().toISOString(),
    });
    await adapter.finishProactiveDmSession(optSession.id, { suppressed: false });

    expect(posted).toHaveLength(2);
    expect(posted[0].channel).toBe("D_ME");
    expect(posted[0].threadTs).toBeUndefined();
    expect(posted[0].text).toContain("朝のブリーフィング (Duet)");
    expect(posted[0].text).toContain("本日の優先事項は 2 件です。");
    expect(posted[0].text).not.toContain("確認中です");
    expect(posted[1].channel).toBe("D_ME");
    expect(posted[1].threadTs).toBeUndefined();
    expect(JSON.stringify(posted[1].blocks ?? [])).toContain("先回り着手する");

    await adapter.stop();
    store.close();
  });
});
