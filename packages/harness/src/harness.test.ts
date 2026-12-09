import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createModels, fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai";
import { getCurrentSystemPrompt } from "@earendil-works/pi-ai/utils/transcript";
import { KovinStore } from "@kovin/core";
import { LocalMockSandboxProvider } from "@kovin/sandbox-docker";
import { afterAll, describe, expect, it, vi } from "vitest";
import { KovinHarnessRuntime } from "./index.js";

describe("@kovin/harness with @earendil-works/pi-durable", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "kovin-harness-test-"));

  afterAll(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("executes sandbox tools, writes artifacts, runs durable subagent, and recovers state after restart", async () => {
    const faux = fauxProvider({
      provider: "faux-kovin",
      models: [{ id: "faux-main" }, { id: "faux-sub" }],
    });
    const models = createModels();
    models.setProvider(faux.provider);

    const store = new KovinStore(path.join(tmpDir, "kovin.sqlite"));
    const sandboxProvider = new LocalMockSandboxProvider({
      rootDir: path.join(tmpDir, "sandboxes"),
    });

    const session = store.createSession({
      title: "Durable harness test",
      repo: "acme/demo",
      baseBranch: "main",
      visibility: "team",
      classification: "employee",
      ownerId: "user-me",
      ownerName: "Me",
      agentName: "kovin",
      provider: "faux-kovin",
      modelId: "faux-main",
      sandboxStatus: "running",
      sandboxImage: "base",
      status: "idle",
    });

    const sbx = await sandboxProvider.create({
      sessionId: session.id,
      repo: session.repo,
      baseBranch: session.baseBranch,
      imageVariant: "base",
      proxyBaseUrl: "http://127.0.0.1:4311",
      connectProxyUrl: "http://127.0.0.1:4311",
      sessionProxyToken: "tok_test",
    });
    store.updateSession(session.id, { sandboxId: sbx.id });

    // Script model turns:
    // 1. Root calls write_file + write_artifact
    // 2. Root calls spawn_subagent
    // 3. Subagent answers with review summary
    // 4. Root returns final response
    const systemPrompts: string[] = [];
    faux.setResponses([
      (context) => {
        systemPrompts.push(getCurrentSystemPrompt(context.messages));
        return fauxAssistantMessage(
          [
            fauxToolCall("write_file", { path: "src/app.ts", content: "export const v = 1;\n" }),
            fauxToolCall("write_artifact", {
              path: "verification.md",
              title: "Verification Log",
              content: "# Verified\nAll green.",
            }),
          ],
          { stopReason: "toolUse" },
        );
      },
      fauxAssistantMessage(
        [
          fauxToolCall("spawn_subagent", {
            role: "reviewer",
            prompt: "Review src/app.ts",
            readOnly: "true",
          }),
        ],
        { stopReason: "toolUse" },
      ),
      fauxAssistantMessage("Reviewed src/app.ts: looks clean and minimal."),
      fauxAssistantMessage("Implemented src/app.ts, verified via reviewer subagent, and saved artifact."),
    ]);

    const runtime1 = new KovinHarnessRuntime({
      dataDir: tmpDir,
      models,
      store,
      sandboxProvider,
      subagentProvider: "faux-kovin",
      subagentModel: "faux-sub",
      resolveSandboxId: async () => sbx.id,
      exposePreview: async (_sid, port) => ({ url: `http://127.0.0.1:4312/preview/${session.id}/${port}/` }),
    });

    let runtime2: KovinHarnessRuntime | undefined;
    try {
      vi.setSystemTime(new Date("2030-04-30T23:59:00Z"));
      await runtime1.submitMessage(session.id, "Implement app.ts and have reviewer check it", { wait: true });

      expect(await sandboxProvider.readFile(sbx.id, "src/app.ts")).toContain("export const v = 1;");
      expect(store.listArtifacts(session.id)).toHaveLength(1);
      expect(store.listSubagents(session.id)).toHaveLength(1);
      expect(store.listSubagents(session.id)[0].status).toBe("completed");
      expect(store.listSubagents(session.id)[0].summary).toContain("looks clean");

      // Verify ALL 4 LLM turns (2 main tool-call turns + 1 subagent turn + 1 main final turn) were captured in usage_records
      const usageAfterRun = store.getSessionUsageSummary(session.id);
      expect(usageAfterRun.turns).toBe(4);
      expect(usageAfterRun.main.turns).toBe(3);
      expect(usageAfterRun.subagents.turns).toBe(1);

      // Verify clean timeline events: no raw [tool_call: ...] assistant bubbles, deduped tool_start, and tool summaries
      const events = store.listEvents(session.id);
      const assistantEvents = events.filter((e) => e.kind === "assistant");
      expect(assistantEvents.every((e) => !String(e.payload.text ?? "").includes("[tool_call:"))).toBe(true);
      expect(assistantEvents.every((e) => String(e.payload.text ?? "").trim().length > 0)).toBe(true);

      const toolStarts = events.filter((e) => e.kind === "tool_start");
      const uniqueStartCallIds = new Set(toolStarts.map((e) => e.payload.callId));
      expect(toolStarts.length).toBe(uniqueStartCallIds.size);

      const writeFileEnd = events.find((e) => e.kind === "tool_end" && e.payload.name === "write_file");
      expect(writeFileEnd?.payload.summary).toBe("src/app.ts");

      // Simulate Control Plane process crash/restart by closing runtime1 and reopening from SQLite
      await runtime1.closeAll();

      vi.setSystemTime(new Date("2030-05-01T00:01:00Z"));
      faux.setResponses([(context) => {
        systemPrompts.push(getCurrentSystemPrompt(context.messages));
        return fauxAssistantMessage("Resumed from durable SQLite successfully!");
      }]);

      runtime2 = new KovinHarnessRuntime({
        dataDir: tmpDir,
        models,
        store,
        sandboxProvider,
        subagentProvider: "faux-kovin",
        subagentModel: "faux-sub",
        resolveSandboxId: async () => sbx.id,
        exposePreview: async (_sid, port) => ({ url: `http://127.0.0.1:4312/preview/${session.id}/${port}/` }),
      });

      const restoredMessagesBefore = await runtime2.getTranscriptMessages(session.id);
      expect(restoredMessagesBefore.length).toBeGreaterThanOrEqual(4);

      await runtime2.submitMessage(session.id, "Are you still there after restart?", { wait: true });
      const restoredMessagesAfter = await runtime2.getTranscriptMessages(session.id);
      expect(restoredMessagesAfter.length).toBeGreaterThan(restoredMessagesBefore.length);
      expect(systemPrompts[0]).toContain("Current date (UTC): 2030-04-30");
      expect(systemPrompts[1]).toContain("Current date (UTC): 2030-05-01");
      expect(systemPrompts[1]).not.toContain("Current date (UTC): 2030-04-30");
    } finally {
      vi.useRealTimers();
      await runtime1.closeAll();
      await runtime2?.closeAll();
      store.close();
    }
  });

  it("submits multimodal ImageContent, stores lightweight refs in events, and deletes durable storage on close", async () => {
    const mmDir = fs.mkdtempSync(path.join(os.tmpdir(), "kovin-harness-mm-"));
    const faux = fauxProvider({
      provider: "faux-mm",
      models: [{ id: "faux-main" }],
    });
    const models = createModels();
    models.setProvider(faux.provider);

    const store = new KovinStore(path.join(mmDir, "kovin.sqlite"));
    const sandboxProvider = new LocalMockSandboxProvider({
      rootDir: path.join(mmDir, "sandboxes"),
    });

    const session = store.createSession({
      title: "Multimodal session",
      baseBranch: "main",
      visibility: "team",
      classification: "employee",
      ownerId: "user-me",
      ownerName: "Me",
      agentName: "kovin",
      provider: "faux-mm",
      modelId: "faux-main",
      sandboxStatus: "running",
      sandboxImage: "base",
      status: "idle",
    });

    const sbx = await sandboxProvider.create({
      sessionId: session.id,
      baseBranch: "main",
      imageVariant: "base",
      proxyBaseUrl: "http://127.0.0.1:4311",
      connectProxyUrl: "http://127.0.0.1:4311",
      sessionProxyToken: "tok_mm",
    });
    store.updateSession(session.id, { sandboxId: sbx.id });

    faux.setResponses([fauxAssistantMessage("I see the button alignment issue in your screenshot.")]);

    const runtime = new KovinHarnessRuntime({
      dataDir: mmDir,
      models,
      store,
      sandboxProvider,
      subagentProvider: "faux-mm",
      subagentModel: "faux-main",
      resolveSandboxId: async () => sbx.id,
      exposePreview: async (_sid, port) => ({ url: `http://127.0.0.1:4312/preview/${session.id}/${port}/` }),
    });

    try {
      const fakePngBase64 = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01]).toString("base64");
      await runtime.submitMessage(session.id, "Fix the header spacing shown here", {
        wait: true,
        images: [
          {
            path: "artifacts/uploads/test.png",
            name: "bug.png",
            mimeType: "image/png",
            sizeBytes: 9,
            dataBase64: fakePngBase64,
          },
        ],
      });

      const userEvents = store.listEvents(session.id).filter((e) => e.kind === "user");
      expect(userEvents).toHaveLength(1);
      expect(userEvents[0].payload.text).toBe("Fix the header spacing shown here");
      expect(userEvents[0].payload.images).toEqual([
        {
          path: "artifacts/uploads/test.png",
          name: "bug.png",
          mimeType: "image/png",
          sizeBytes: 9,
        },
      ]);
      expect(JSON.stringify(userEvents[0].payload)).not.toContain(fakePngBase64);

      const transcript = await runtime.getTranscriptMessages(session.id);
      const userMsg = transcript.find((m) => m.role === "user");
      expect(Array.isArray(userMsg?.content)).toBe(true);
      const blocks = userMsg?.content as Array<{ type: string; mimeType?: string; data?: string }>;
      expect(blocks.some((b) => b.type === "image" && b.mimeType === "image/png" && b.data === fakePngBase64)).toBe(
        true,
      );

      const durableDb = path.join(mmDir, "durable", `${session.id}.sqlite`);
      expect(fs.existsSync(durableDb)).toBe(true);

      await runtime.closeSession(session.id, { deleteStorage: true });
      expect(fs.existsSync(durableDb)).toBe(false);
    } finally {
      await runtime.closeAll();
      store.close();
      fs.rmSync(mmDir, { recursive: true, force: true });
    }
  });

  it("backfills historical usage idempotently from durable SQLite", async () => {
    const limDir = fs.mkdtempSync(path.join(os.tmpdir(), "kovin-harness-bf-"));
    const faux = fauxProvider({
      provider: "faux-lim",
      models: [{ id: "faux-main" }],
    });
    const models = createModels();
    models.setProvider(faux.provider);

    const store = new KovinStore(path.join(limDir, "kovin.sqlite"));
    const sandboxProvider = new LocalMockSandboxProvider({
      rootDir: path.join(limDir, "sandboxes"),
    });

    const session = store.createSession({
      title: "Backfill usage test",
      baseBranch: "main",
      visibility: "team",
      classification: "employee",
      ownerId: "user-me",
      ownerName: "Me",
      agentName: "kovin",
      provider: "faux-lim",
      modelId: "faux-main",
      sandboxStatus: "running",
      sandboxImage: "base",
      status: "idle",
    });

    const sbx = await sandboxProvider.create({
      sessionId: session.id,
      baseBranch: "main",
      imageVariant: "base",
      proxyBaseUrl: "http://127.0.0.1:4311",
      connectProxyUrl: "http://127.0.0.1:4311",
      sessionProxyToken: "tok_lim",
    });
    store.updateSession(session.id, { sandboxId: sbx.id });

    faux.setResponses([fauxAssistantMessage("Turn 1 complete.")]);

    const runtime = new KovinHarnessRuntime({
      dataDir: limDir,
      models,
      store,
      sandboxProvider,
      subagentProvider: "faux-lim",
      subagentModel: "faux-main",
      resolveSandboxId: async () => sbx.id,
      exposePreview: async (_sid, port) => ({ url: `http://127.0.0.1:4312/preview/${session.id}/${port}/` }),
    });

    try {
      await runtime.submitMessage(session.id, "First prompt", { wait: true });
      expect(store.getSessionUsageSummary(session.id).turns).toBe(1);
      await runtime.closeAll();

      // Verify historical backfill populates a fresh KovinStore from durable/<sessionId>.sqlite
      const freshStore = new KovinStore(path.join(limDir, "kovin-fresh.sqlite"));
      try {
        freshStore.createSession({
          id: session.id,
          title: session.title,
          baseBranch: "main",
          visibility: "team",
          classification: "employee",
          ownerId: "user-me",
          ownerName: "Me",
          agentName: "kovin",
          provider: "faux-lim",
          modelId: "faux-main",
          sandboxStatus: "running",
          sandboxImage: "base",
          status: "idle",
        });
        const backfillRuntime = new KovinHarnessRuntime({
          dataDir: limDir,
          models,
          store: freshStore,
          sandboxProvider,
          subagentProvider: "faux-lim",
          subagentModel: "faux-main",
          resolveSandboxId: async () => sbx.id,
          exposePreview: async (_sid, port) => ({ url: `http://127.0.0.1:4312/preview/${session.id}/${port}/` }),
        });
        const inserted = backfillRuntime.backfillUsageFromDurableStorage();
        expect(inserted).toBe(1);
        expect(freshStore.getSessionUsageSummary(session.id).turns).toBe(1);
        // Second call is idempotent (0 new rows)
        expect(backfillRuntime.backfillUsageFromDurableStorage()).toBe(0);
      } finally {
        freshStore.close();
      }
    } finally {
      await runtime.closeAll();
      store.close();
      fs.rmSync(limDir, { recursive: true, force: true });
    }
  });
});
