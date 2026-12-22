import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import {
  DevPersonaAuthProvider,
  EnvPatCredentialProvider,
  KovinStore,
  MAX_PERSONAL_TASKS_PER_OWNER,
  PolicyEngine,
  buildCronFromScheduleDraft,
  buildFallbackPairSummary,
  buildFullUiCatalogPrompt,
  buildKovinUiPromptSection,
  computeNextCronRun,
  computeOptChatFrontierRanges,
  formatCronHumanJa,
  formatJobScheduleLabelJa,
  formatOptChatFrontierPrompt,
  formatPersonalMemoryPrompt,
  formatPersonalTasksPrompt,
  hashProxyToken,
  isSilentNoNotifyText,
  kovinUiCatalog,
  listCompletedFoldBlocksAt,
  loadConfig,
  matchDomainPattern,
  matchRepoPattern,
  normalizeAndValidateKovinUiSpec,
  parseCronToScheduleDraft,
  redactProxyTokens,
  validateOnceRunAt,
} from "./index.js";
import type { Actor } from "./types.js";

const actors: Actor[] = [
  { id: "user-me", name: "Me (Admin)", role: "admin", classifications: ["public", "partner", "employee"] },
  { id: "user-emp", name: "Employee", role: "employee", classifications: ["public", "partner", "employee"] },
  { id: "user-partner", name: "Partner", role: "partner", classifications: ["public", "partner"] },
];

const engine = new PolicyEngine({
  classifications: {
    public: { label: "公開", level: 0 },
    partner: { label: "パートナー可", level: 1 },
    employee: { label: "正社員", level: 2 },
  },
  allowedRepos: ["acme/*"],
  protectedBranches: ["main", "master"],
  allowedConnectDomains: ["registry.npmjs.org", "pypi.org"],
});

describe("PolicyEngine", () => {
  it("matches repository glob patterns safely and rejects traversal", () => {
    expect(matchRepoPattern("acme/public-docs", "acme/public-*")).toBe(true);
    expect(matchRepoPattern("acme/secret-core", "acme/public-*")).toBe(false);
    expect(matchRepoPattern("ACME/Secret-Core", "acme/*")).toBe(true);
    expect(matchRepoPattern("acme/../evil", "acme/*")).toBe(false);
    expect(matchRepoPattern("just-one-segment", "acme/*")).toBe(false);
  });

  it("enforces actor classification clearances and global github.allowedRepos on session creation", () => {
    const partner = actors[2];
    const emp = actors[1];

    // Partner CAN target shared Org repo under partner classification
    expect(
      engine.canCreateSession(partner, {
        visibility: "team",
        classification: "partner",
        repo: "acme/app-core",
      }).allowed,
    ).toBe(true);

    // Partner cannot request employee classification
    expect(
      engine.canCreateSession(partner, {
        visibility: "team",
        classification: "employee",
        repo: "acme/app-core",
      }).allowed,
    ).toBe(false);

    // Out-of-scope repo outside github.allowedRepos is blocked for everyone
    expect(
      engine.canCreateSession(emp, {
        visibility: "team",
        classification: "employee",
        repo: "other-org/unrelated",
      }).allowed,
    ).toBe(false);

    // Employee can target Org repo under employee classification
    expect(
      engine.canCreateSession(emp, {
        visibility: "team",
        classification: "employee",
        repo: "acme/app-core",
      }).allowed,
    ).toBe(true);

    // Omitting repo starts an Org-wide session when actor has classification clearance
    expect(
      engine.canCreateSession(emp, {
        visibility: "team",
        classification: "employee",
      }).allowed,
    ).toBe(true);

    expect(
      engine.canCreateSession(partner, {
        visibility: "team",
        classification: "employee",
      }).allowed,
    ).toBe(false);
  });

  it("resolves org-wide proxy policies according to writeScope and optional global allowedRepos", () => {
    const baseSession = {
      id: "ses_1",
      title: "Cross-repo task",
      repo: "acme/frontend",
      baseBranch: "main",
      visibility: "team" as const,
      classification: "partner",
      ownerId: "user-partner",
      ownerName: "Partner",
      agentName: "kovin",
      provider: "openai-codex",
      modelId: "gpt-6.2-sol",
      sandboxStatus: "running" as const,
      sandboxImage: "base" as const,
      status: "idle" as const,
      createdAt: "2026-12-01T00:00:00Z",
      updatedAt: "2026-12-01T00:00:00Z",
    };

    // Default writeScope = "all" -> full global allowedRepos for read & write (shared across partner & employee)
    const orgWidePolicy = engine.resolveProxyPolicy(baseSession, "tok_1");
    expect(orgWidePolicy.allowedReadRepos).toEqual(["acme/*"]);
    expect(orgWidePolicy.allowedWriteRepos).toEqual(["acme/*"]);

    // Optional strict writeScope = "session-repo" -> Org-wide read, single-repo write
    const strictEngine = new PolicyEngine({
      classifications: {
        partner: { label: "パートナー可", level: 1 },
        employee: { label: "正社員", level: 2 },
      },
      allowedRepos: ["acme/*"],
      protectedBranches: ["main"],
      allowedConnectDomains: [],
      writeScope: "session-repo",
    });
    const splitPolicy = strictEngine.resolveProxyPolicy(baseSession, "tok_2");
    expect(splitPolicy.allowedReadRepos).toEqual(["acme/*"]);
    expect(splitPolicy.allowedWriteRepos).toEqual(["acme/frontend"]);

    // Empty allowedRepos delegates repo access scope to GitHub PAT ("*/*")
    const openEngine = new PolicyEngine({
      classifications: {
        partner: { label: "パートナー可", level: 1 },
      },
      allowedRepos: [],
      protectedBranches: ["main"],
      allowedConnectDomains: [],
    });
    expect(openEngine.isRepoAllowed("any-org/any-repo")).toBe(true);
    expect(openEngine.resolveProxyPolicy(baseSession, "tok_3").allowedReadRepos).toEqual(["*/*"]);
  });

  it("enforces personal vs team session visibility", () => {
    const [me, emp, partner] = actors;

    const personalSession = { visibility: "personal" as const, classification: "employee", ownerId: me.id };
    expect(engine.canViewSession(me, personalSession)).toBe(true);
    expect(engine.canViewSession(emp, personalSession)).toBe(false);
    expect(engine.canViewSession(partner, personalSession)).toBe(false);

    const empTeamSession = { visibility: "team" as const, classification: "employee", ownerId: me.id };
    expect(engine.canViewSession(me, empTeamSession)).toBe(true);
    expect(engine.canViewSession(emp, empTeamSession)).toBe(true);
    expect(engine.canViewSession(partner, empTeamSession)).toBe(false);

    const partnerTeamSession = { visibility: "team" as const, classification: "partner", ownerId: me.id };
    expect(engine.canViewSession(partner, partnerTeamSession)).toBe(true);
  });

  it("identifies protected branches and allowed connect domains (including wildcards)", () => {
    expect(engine.isProtectedBranch("main")).toBe(true);
    expect(engine.isProtectedBranch("refs/heads/master")).toBe(true);
    expect(engine.isProtectedBranch("refs/heads/feat/add-proxy")).toBe(false);
    expect(engine.isConnectDomainAllowed("registry.npmjs.org")).toBe(true);
    expect(engine.isConnectDomainAllowed("evil.example.com")).toBe(false);

    expect(matchDomainPattern("docs.github.io", "*.github.io")).toBe(true);
    expect(matchDomainPattern("a.b.github.io", "*.github.io")).toBe(true);
    expect(matchDomainPattern("github.io", "*.github.io")).toBe(false);
    expect(matchDomainPattern("evilgithub.io", "*.github.io")).toBe(false);
  });
});

describe("DevPersonaAuthProvider & EnvPatCredentialProvider", () => {
  it("resolves actor via header or query param and falls back to default", async () => {
    const auth = new DevPersonaAuthProvider(actors);
    expect((await auth.resolveActor({ headers: {} }))?.id).toBe("user-me");
    expect((await auth.resolveActor({ headers: { "x-kovin-actor": "user-partner" } }))?.role).toBe("partner");
    expect((await auth.resolveActor({ headers: {}, query: { actor: "user-emp" } }))?.id).toBe("user-emp");
    expect(await auth.resolveActor({ headers: { "x-kovin-actor": "unknown" } })).toBeUndefined();
  });

  it("resolves classification-scoped GitHub PATs", async () => {
    const creds = new EnvPatCredentialProvider(
      {
        personal: "PAT_PERSONAL",
        employee: "PAT_EMP",
        partner: "PAT_PARTNER",
      },
      {
        PAT_PERSONAL: "ghp_personal_123",
        PAT_EMP: "ghp_emp_456",
        PAT_PARTNER: "ghp_partner_789",
      },
    );

    expect(await creds.getToken({ visibility: "personal", classification: "employee", actorId: "u1" })).toBe(
      "ghp_personal_123",
    );
    expect(await creds.getToken({ visibility: "team", classification: "partner", actorId: "u1" })).toBe(
      "ghp_partner_789",
    );
    expect(await creds.getToken({ visibility: "team", classification: "employee", actorId: "u1" })).toBe(
      "ghp_emp_456",
    );
  });
});

describe("KovinStore (node:sqlite)", () => {
  it("persists sessions, events, subagents, artifacts, PRs, previews, and audit logs", () => {
    const store = new KovinStore(":memory:");
    try {
      const session = store.createSession({
        title: "Add outbound proxy",
        repo: "acme/kovin",
        baseBranch: "main",
        visibility: "team",
        classification: "employee",
        ownerId: "user-me",
        ownerName: "Me (Admin)",
        agentName: "kovin",
        provider: "openai-codex",
        modelId: "gpt-6.2-sol",
        sandboxStatus: "running",
        sandboxImage: "base",
        status: "running",
      });

      const e1 = store.appendEvent(session.id, "user", { text: "Build proxy" });
      const e2 = store.appendEvent(session.id, "assistant", { text: "On it" });
      expect(e1.seq).toBe(1);
      expect(e2.seq).toBe(2);
      expect(store.listEvents(session.id, 1)).toHaveLength(1);

      const sub = store.createSubagent({
        sessionId: session.id,
        role: "researcher",
        prompt: "Inspect routes",
        conversationId: "conv_sub_1",
        status: "running",
      });
      store.updateSubagent(sub.id, { status: "completed", summary: "Found 3 routes" });
      expect(store.listSubagents(session.id)[0].status).toBe("completed");

      store.upsertArtifact({
        sessionId: session.id,
        path: "artifacts/report.md",
        title: "Research Report",
        mimeType: "text/markdown",
        sizeBytes: 120,
        contentPreview: "# Summary",
      });
      expect(store.listArtifacts(session.id)).toHaveLength(1);

      store.recordPullRequest({
        sessionId: session.id,
        repo: "acme/kovin",
        prNumber: 42,
        url: "https://github.com/acme/kovin/pull/42",
        title: "feat: add proxy",
        headBranch: "feat/proxy",
        baseBranch: "main",
        state: "open",
      });
      expect(store.listPullRequests(session.id)[0].prNumber).toBe(42);

      store.upsertPreview({
        sessionId: session.id,
        port: 5173,
        url: "http://127.0.0.1:4312/preview/ses_1/5173/",
        label: "Web App",
        active: true,
      });
      expect(store.listPreviews(session.id)[0].port).toBe(5173);

      store.recordAuditLog({
        sessionId: session.id,
        actorId: "user-partner",
        action: "proxy.git_push",
        target: "acme/secret-repo:refs/heads/main",
        allowed: false,
        reason: "Protected branch push blocked",
      });
      expect(store.listAuditLogs(session.id)[0].allowed).toBe(false);

      store.upsertTriggerBinding({
        adapter: "slack",
        externalKey: "C1:1700.001",
        sessionId: session.id,
      });
      expect(store.getTriggerBindingByKey("slack", "C1:1700.001")?.sessionId).toBe(session.id);

      // Deleting session cascades child tables while retaining audit logs
      expect(store.deleteSession(session.id)).toBe(true);
      expect(store.deleteSession(session.id)).toBe(false);
      expect(store.getSession(session.id)).toBeUndefined();
      expect(store.listEvents(session.id)).toHaveLength(0);
      expect(store.listSubagents(session.id)).toHaveLength(0);
      expect(store.listArtifacts(session.id)).toHaveLength(0);
      expect(store.listPullRequests(session.id)).toHaveLength(0);
      expect(store.listPreviews(session.id)).toHaveLength(0);
      expect(store.getTriggerBindingByKey("slack", "C1:1700.001")).toBeUndefined();
      expect(store.listAuditLogs(session.id)).toHaveLength(1);
    } finally {
      store.close();
    }
  });

  it("hashes and scrubs legacy plaintext proxy_token columns on migration and redacts proxy tokens from logs", () => {
    const rawToken = "a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2";
    expect(hashProxyToken(rawToken)).toMatch(/^[a-f0-9]{64}$/);
    expect(hashProxyToken(rawToken)).not.toBe(rawToken);

    const sampleLog = [
      `HTTP_PROXY=http://kovin:${rawToken}@host.docker.internal:4311`,
      `remote: http://host.docker.internal:4311/s/${rawToken}/github/acme/app.git`,
      `KOVIN_GITHUB_API_URL=http://host.docker.internal:4311/s/${rawToken}/github-api`,
      `commit 1234567890abcdef1234567890abcdef12345678`,
    ].join("\n");
    const redacted = redactProxyTokens(sampleLog);
    expect(redacted).not.toContain(rawToken);
    expect(redacted).toContain("HTTP_PROXY=http://kovin:[REDACTED]@host.docker.internal:4311");
    expect(redacted).toContain("/s/[REDACTED]/github/acme/app.git");
    expect(redacted).toContain("/s/[REDACTED]/github-api");
    expect(redacted).toContain("commit 1234567890abcdef1234567890abcdef12345678");

    // Simulate legacy DB with plaintext proxy_token column
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "kovin-legacy-mig-"));
    const dbPath = path.join(tmpDir, "kovin.sqlite");
    const rawDb = new DatabaseSync(dbPath);
    rawDb.exec(`
      CREATE TABLE sessions (
        id TEXT PRIMARY KEY, title TEXT NOT NULL, repo TEXT NOT NULL, base_branch TEXT NOT NULL,
        working_branch TEXT, visibility TEXT NOT NULL, classification TEXT NOT NULL,
        owner_id TEXT NOT NULL, owner_name TEXT NOT NULL, agent_name TEXT NOT NULL,
        provider TEXT NOT NULL, model_id TEXT NOT NULL, sandbox_id TEXT,
        sandbox_status TEXT NOT NULL, sandbox_image TEXT NOT NULL, status TEXT NOT NULL,
        proxy_token TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
    `);
    rawDb
      .prepare(
        `INSERT INTO sessions VALUES ('ses_old','Old','acme/a','main',NULL,'team','employee','u1','U','kovin','p','m','sbx1','running','base','idle',?,'2026-01-01','2026-01-01')`,
      )
      .run(rawToken);
    rawDb.close();

    const migrated = new KovinStore(dbPath);
    try {
      expect(migrated.getSessionProxyTokenHash("ses_old")).toBe(hashProxyToken(rawToken));
      const checkDb = new DatabaseSync(dbPath, { readOnly: true });
      const row = checkDb
        .prepare("SELECT proxy_token, proxy_token_hash FROM sessions WHERE id = 'ses_old'")
        .get() as { proxy_token: string | null; proxy_token_hash: string | null };
      checkDb.close();
      expect(row.proxy_token).toBeNull();
      expect(row.proxy_token_hash).toBe(hashProxyToken(rawToken));
    } finally {
      migrated.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("tracks deduplicated usage records, aggregates main/subagent/model totals, respects RBAC filtering, and cascades on delete", () => {
    const store = new KovinStore(":memory:");
    try {
      const empSession = store.createSession({
        title: "Employee refactor",
        baseBranch: "main",
        visibility: "team",
        classification: "employee",
        ownerId: "user-emp",
        ownerName: "Employee",
        agentName: "kovin",
        provider: "openai-codex",
        modelId: "gpt-6.2-sol",
        sandboxStatus: "running",
        sandboxImage: "base",
        status: "idle",
      });
      const partnerSession = store.createSession({
        title: "Partner UI tweak",
        baseBranch: "main",
        visibility: "team",
        classification: "partner",
        ownerId: "user-partner",
        ownerName: "Partner",
        agentName: "kovin",
        provider: "openai-codex",
        modelId: "gpt-6-luna",
        sandboxStatus: "running",
        sandboxImage: "base",
        status: "idle",
      });

      const inserted1 = store.recordUsage({
        sessionId: empSession.id,
        actorId: "user-emp",
        conversationId: "1",
        entryId: 10,
        source: "main",
        provider: "openai-codex",
        modelId: "gpt-6.2-sol",
        inputTokens: 1000,
        outputTokens: 200,
        cacheReadTokens: 4000,
        cacheWriteTokens: 0,
        reasoningTokens: 50,
        totalTokens: 5200,
        costInput: 0.002,
        costOutput: 0.004,
        costCacheRead: 0.001,
        costCacheWrite: 0,
        costTotal: 0.007,
      });
      // Duplicate (session_id, conversation_id, entry_id) must be ignored
      const insertedDup = store.recordUsage({
        sessionId: empSession.id,
        actorId: "user-emp",
        conversationId: "1",
        entryId: 10,
        source: "main",
        provider: "openai-codex",
        modelId: "gpt-6.2-sol",
        inputTokens: 9999,
        outputTokens: 9999,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        reasoningTokens: 0,
        totalTokens: 19998,
        costInput: 1,
        costOutput: 1,
        costCacheRead: 0,
        costCacheWrite: 0,
        costTotal: 2,
      });
      store.recordUsage({
        sessionId: empSession.id,
        actorId: "user-emp",
        conversationId: "35",
        entryId: 40,
        source: "subagent",
        subagentRole: "reviewer",
        provider: "openai-codex",
        modelId: "gpt-6-luna",
        inputTokens: 500,
        outputTokens: 100,
        cacheReadTokens: 1500,
        cacheWriteTokens: 0,
        reasoningTokens: 0,
        totalTokens: 2100,
        costInput: 0.001,
        costOutput: 0.002,
        costCacheRead: 0.0005,
        costCacheWrite: 0,
        costTotal: 0.0035,
      });
      store.recordUsage({
        sessionId: partnerSession.id,
        actorId: "user-partner",
        conversationId: "1",
        entryId: 2,
        source: "main",
        provider: "openai-codex",
        modelId: "gpt-6-luna",
        inputTokens: 300,
        outputTokens: 100,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        reasoningTokens: 0,
        totalTokens: 400,
        costInput: 0.001,
        costOutput: 0.001,
        costCacheRead: 0,
        costCacheWrite: 0,
        costTotal: 0.002,
      });

      expect(inserted1).toBe(true);
      expect(insertedDup).toBe(false);

      const empSummary = store.getSessionUsageSummary(empSession.id, {
        contextWindow: 100_000,
        defaultProvider: "openai-codex",
        defaultModelId: "gpt-6.2-sol",
      });
      expect(empSummary.turns).toBe(2);
      expect(empSummary.main.turns).toBe(1);
      expect(empSummary.subagents.turns).toBe(1);
      expect(empSummary.totalTokens).toBe(7300);
      expect(empSummary.costTotal).toBeCloseTo(0.0105, 6);
      expect(empSummary.byModel).toHaveLength(2);
      // Context window occupancy uses latest main turn only (5200 / 100000 = 5.2%), ignoring subagent turn
      expect(empSummary.context).toMatchObject({
        usedTokens: 5200,
        inputTokens: 1000,
        cacheReadTokens: 4000,
        outputTokens: 200,
        contextWindow: 100_000,
        percentUsed: 5.2,
        modelId: "gpt-6.2-sol",
      });

      // Adding a newer main turn updates context occupancy to that latest turn (not cumulative)
      store.recordUsage({
        sessionId: empSession.id,
        actorId: "user-emp",
        conversationId: "1",
        entryId: 25,
        source: "main",
        provider: "openai-codex",
        modelId: "gpt-6.2-sol",
        inputTokens: 2000,
        outputTokens: 500,
        cacheReadTokens: 61500,
        cacheWriteTokens: 0,
        reasoningTokens: 0,
        totalTokens: 64000,
        costInput: 0.004,
        costOutput: 0.01,
        costCacheRead: 0.006,
        costCacheWrite: 0,
        costTotal: 0.02,
        createdAt: new Date(Date.now() + 5000).toISOString(),
      });
      const updatedSummary = store.getSessionUsageSummary(empSession.id, {
        contextWindow: 100_000,
      });
      expect(updatedSummary.context?.usedTokens).toBe(64_000);
      expect(updatedSummary.context?.percentUsed).toBe(64);

      // Partner analytics only includes partner-visible session IDs
      const partnerAnalytics = store.getUsageAnalytics([partnerSession.id], 7);
      expect(partnerAnalytics.overall.turns).toBe(1);
      expect(partnerAnalytics.overall.costTotal).toBeCloseTo(0.002, 6);
      expect(partnerAnalytics.daily).toHaveLength(7);
      expect(partnerAnalytics.topSessions).toHaveLength(1);
      expect(partnerAnalytics.topSessions[0].sessionId).toBe(partnerSession.id);

      // Deleting session cascades usage_records
      store.deleteSession(empSession.id);
      expect(store.countSessionUsageRecords(empSession.id)).toBe(0);
    } finally {
      store.close();
    }
  });

  it("enforces classification dominance and personal isolation in canSessionReadSession", () => {
    const engine = new PolicyEngine({
      classifications: {
        partner: { label: "Partner", level: 1, credentialScope: "partner" },
        employee: { label: "Employee", level: 2, credentialScope: "employee" },
      },
      protectedBranches: ["main"],
      allowedConnectDomains: [],
    });

    const empTeam = { visibility: "team" as const, classification: "employee", ownerId: "u1" };
    const empPersonalU1 = { visibility: "personal" as const, classification: "employee", ownerId: "u1" };
    const empPersonalU2 = { visibility: "personal" as const, classification: "employee", ownerId: "u2" };
    const partnerTeam = { visibility: "team" as const, classification: "partner", ownerId: "u3" };
    const partnerPersonalU1 = { visibility: "personal" as const, classification: "partner", ownerId: "u1" };

    // Team employee session can read employee/team and partner/team, NEVER any personal session (even same owner)
    expect(engine.canSessionReadSession(empTeam, empTeam)).toBe(true);
    expect(engine.canSessionReadSession(empTeam, partnerTeam)).toBe(true);
    expect(engine.canSessionReadSession(empTeam, empPersonalU1)).toBe(false);
    expect(engine.canSessionReadSession(empTeam, partnerPersonalU1)).toBe(false);

    // Team partner session can ONLY read partner/team — never employee/* or personal
    expect(engine.canSessionReadSession(partnerTeam, partnerTeam)).toBe(true);
    expect(engine.canSessionReadSession(partnerTeam, empTeam)).toBe(false);
    expect(engine.canSessionReadSession(partnerTeam, empPersonalU1)).toBe(false);

    // Personal employee session (u1) can read u1's personal (employee/partner) + team (employee/partner), NEVER u2's personal
    expect(engine.canSessionReadSession(empPersonalU1, empPersonalU1)).toBe(true);
    expect(engine.canSessionReadSession(empPersonalU1, partnerPersonalU1)).toBe(true);
    expect(engine.canSessionReadSession(empPersonalU1, empTeam)).toBe(true);
    expect(engine.canSessionReadSession(empPersonalU1, partnerTeam)).toBe(true);
    expect(engine.canSessionReadSession(empPersonalU1, empPersonalU2)).toBe(false);

    // Personal partner session (u1) cannot read employee/* even if owned by u1
    expect(engine.canSessionReadSession(partnerPersonalU1, partnerPersonalU1)).toBe(true);
    expect(engine.canSessionReadSession(partnerPersonalU1, partnerTeam)).toBe(true);
    expect(engine.canSessionReadSession(partnerPersonalU1, empPersonalU1)).toBe(false);
    expect(engine.canSessionReadSession(partnerPersonalU1, empTeam)).toBe(false);
  });

  it("summarizes, reads redacted transcripts, and searches session history for Outer Loop analysis", () => {
    const store = new KovinStore(":memory:");
    try {
      const s1 = store.createSession({
        title: "Fix Playwright timeout in CI",
        repo: "acme/web",
        baseBranch: "main",
        visibility: "team",
        classification: "employee",
        ownerId: "u1",
        ownerName: "Alice",
        agentName: "kovin",
        provider: "openai-codex",
        modelId: "gpt-6.2-sol",
        sandboxStatus: "stopped",
        sandboxImage: "base",
        status: "idle",
      });
      const rawToken = "z9y8x7w6v5u4t3s2r1q0p9o8n7m6l5k4";
      store.appendEvent(s1.id, "user", { text: "CI の Playwright テストが落ちてるので直して" });
      store.appendEvent(s1.id, "tool_end", {
        name: "bash",
        summary: "pnpm test:e2e",
        isError: true,
        output: `Error: browser executable missing; proxy=http://kovin:${rawToken}@host.docker.internal:4311`,
      });
      store.appendEvent(s1.id, "user", { text: "違う、@playwright/test@1.52.0 を固定して使って" });
      store.appendEvent(s1.id, "assistant", { text: "バージョンを 1.52.0 に固定してテストが通りました。" });
      store.appendEvent(s1.id, "compaction", {
        reason: "manual",
        summary: "Playwright version must be pinned to 1.52.0.",
        beforeTokens: 5000,
        afterTokens: 400,
      });
      store.recordPullRequest({
        sessionId: s1.id,
        repo: "acme/web",
        prNumber: 42,
        url: "https://github.com/acme/web/pull/42",
        title: "Pin @playwright/test to 1.52.0",
        headBranch: "fix/playwright",
        baseBranch: "main",
        state: "open",
      });

      const summaries = store.summarizeSessionsForHistory([s1]);
      expect(summaries).toHaveLength(1);
      expect(summaries[0].userMessageCount).toBe(2);
      expect(summaries[0].assistantMessageCount).toBe(1);
      expect(summaries[0].toolCallCount).toBe(1);
      expect(summaries[0].toolErrorCount).toBe(1);
      expect(summaries[0].compactionCount).toBe(1);
      expect(summaries[0].prCount).toBe(1);
      expect(summaries[0].firstUserPrompt).toContain("Playwright");

      // Transcript redacts embedded proxy tokens and supports onlyErrors
      const transcript = store.getSessionTranscript(s1.id, { includeToolOutputs: true });
      expect(transcript).toBeDefined();
      expect(transcript!.entries.length).toBe(5);
      const toolEntry = transcript!.entries.find((e) => e.kind === "tool_end");
      expect(toolEntry?.isError).toBe(true);
      expect(toolEntry?.text).not.toContain(rawToken);
      expect(toolEntry?.text).toContain("[REDACTED]");

      const errOnly = store.getSessionTranscript(s1.id, { onlyErrors: true });
      expect(errOnly!.entries.every((e) => e.kind !== "assistant")).toBe(true);
      expect(errOnly!.entries.some((e) => e.kind === "tool_end" && e.isError)).toBe(true);

      // Search finds multi-term hits and respects onlyErrors
      const hits = store.searchSessionHistory([s1], { query: "playwright 1.52.0" });
      expect(hits.length).toBeGreaterThanOrEqual(2);
      expect(hits.every((h) => h.sessionId === s1.id)).toBe(true);

      const errHits = store.searchSessionHistory([s1], { query: "executable missing", onlyErrors: true });
      expect(errHits).toHaveLength(1);
      expect(errHits[0].eventKind).toBe("tool_end");
      expect(errHits[0].snippet).not.toContain(rawToken);
    } finally {
      store.close();
    }
  });
});

describe("loadConfig .env auto-loading", () => {
  it("loads .env and .env.local with precedence: shell env > .env.local > .env", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "kovin-dotenv-test-"));
    const keys = [
      "KOVIN_TEST_ONLY_ENV",
      "KOVIN_TEST_LOCAL_WINS",
      "KOVIN_TEST_SHELL_WINS",
    ] as const;

    const prev: Record<string, string | undefined> = {};
    for (const k of keys) prev[k] = process.env[k];

    try {
      delete process.env.KOVIN_TEST_ONLY_ENV;
      delete process.env.KOVIN_TEST_LOCAL_WINS;
      process.env.KOVIN_TEST_SHELL_WINS = "from-shell";

      fs.writeFileSync(
        path.join(tmpDir, ".env"),
        [
          "KOVIN_TEST_ONLY_ENV=from-env",
          "KOVIN_TEST_LOCAL_WINS=from-env",
          "KOVIN_TEST_SHELL_WINS=from-env",
        ].join("\n"),
        "utf8",
      );
      fs.writeFileSync(
        path.join(tmpDir, ".env.local"),
        [
          "KOVIN_TEST_LOCAL_WINS=from-local",
          "KOVIN_TEST_SHELL_WINS=from-local",
        ].join("\n"),
        "utf8",
      );

      loadConfig(undefined, tmpDir);

      expect(process.env.KOVIN_TEST_ONLY_ENV).toBe("from-env");
      expect(process.env.KOVIN_TEST_LOCAL_WINS).toBe("from-local");
      expect(process.env.KOVIN_TEST_SHELL_WINS).toBe("from-shell");
    } finally {
      for (const k of keys) {
        if (prev[k] === undefined) delete process.env[k];
        else process.env[k] = prev[k];
      }
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe("@json-render/core UI catalog & validation", () => {
  it("validates complex Card specs (Fields, Table, Chart, Actions/Buttons), auto-fills leaf children, and blocks unsafe specs", () => {
    const validSpec = {
      root: "card",
      elements: {
        card: {
          type: "Card",
          props: { title: "認証方式の比較", subtitle: "OAuth vs API Key", tone: "info" },
          children: ["fields", "table", "chart", "actions"],
        },
        fields: {
          type: "Fields",
          props: { columns: 2 },
          children: ["f1", "f2"],
        },
        f1: {
          type: "Field",
          props: { label: "推奨", value: "案 A (PKCE)", badge: "安全", tone: "success" },
          // intentionally omit children to verify lossless normalization
        },
        f2: {
          type: "Field",
          props: { label: "想定工数", value: "2 時間" },
        },
        table: {
          type: "Table",
          props: {
            columns: ["方式", "工数", "安全性"],
            rows: [
              ["PKCE", "中", "高"],
              ["API Key", "小", "中"],
            ],
          },
        },
        chart: {
          type: "Chart",
          props: {
            title: "パッケージ別ビルド時間",
            type: "bar",
            unit: "ms",
            data: [
              { label: "core", value: 420 },
              { label: "web", value: 1850 },
            ],
          },
        },
        actions: {
          type: "Actions",
          props: { prompt: "進める方針を選んでください" },
          children: ["btn_a", "link_doc"],
        },
        btn_a: {
          type: "Button",
          props: {
            id: "opt_a",
            label: "案 A で進める",
            value: "案 A (PKCE) で実装を進めてください。",
            recommended: true,
            style: "primary",
          },
        },
        link_doc: {
          type: "LinkButton",
          props: { label: "仕様を見る", url: "https://github.com/kovin-org/kovin" },
        },
      },
    };

    const okRes = normalizeAndValidateKovinUiSpec(validSpec);
    expect(okRes.ok).toBe(true);
    if (okRes.ok) {
      expect(okRes.hasInteractiveButtons).toBe(true);
      expect(okRes.spec.elements.f1.children).toEqual([]);
    }

    // Reject javascript: XSS URL in LinkButton
    const xssRes = normalizeAndValidateKovinUiSpec({
      root: "card",
      elements: {
        card: { type: "Card", props: { title: "Bad" }, children: ["link"] },
        link: { type: "LinkButton", props: { label: "Click", url: "javascript:alert(1)" } },
      },
    });
    expect(xssRes.ok).toBe(false);
    if (!xssRes.ok) {
      expect(xssRes.error).toContain("unsafe URL");
    }

    // Reject duplicate Button id
    const dupBtnRes = normalizeAndValidateKovinUiSpec({
      root: "card",
      elements: {
        card: { type: "Card", props: {}, children: ["a"] },
        a: { type: "Actions", props: {}, children: ["b1", "b2"] },
        b1: { type: "Button", props: { id: "same", label: "A" } },
        b2: { type: "Button", props: { id: "same", label: "B" } },
      },
    });
    expect(dupBtnRes.ok).toBe(false);
    if (!dupBtnRes.ok) {
      expect(dupBtnRes.error).toContain("Duplicate Button id");
    }

    // Reject dangling child reference
    const missingChildRes = normalizeAndValidateKovinUiSpec({
      root: "card",
      elements: {
        card: { type: "Card", props: {}, children: ["missing_node"] },
      },
    });
    expect(missingChildRes.ok).toBe(false);

    // Reject mismatched Table cell count
    const badTableRes = normalizeAndValidateKovinUiSpec({
      root: "card",
      elements: {
        card: { type: "Card", props: {}, children: ["tbl"] },
        tbl: {
          type: "Table",
          props: { columns: ["A", "B"], rows: [["only-one"]] },
        },
      },
    });
    expect(badTableRes.ok).toBe(false);
    if (!badTableRes.ok) {
      expect(badTableRes.error).toContain("expected 2");
    }

    expect(kovinUiCatalog.componentNames).toContain("Card");
    expect(kovinUiCatalog.componentNames).toContain("Chart");
    expect(buildFullUiCatalogPrompt()).toContain("Card");
    const uiPrompt = buildKovinUiPromptSection();
    expect(uiPrompt).toContain("render_ui");
    expect(uiPrompt).toContain("Text` (leaf): `{ content: string");
    expect(uiPrompt).toContain("data: Array<{ label: string, value: number");
  });

  it("computes exact O(log N) OptChat power-of-2 frontier ranges, binary folding, zoom drill-down, search, and cascade delete", () => {
    // 1. Exact binary frontier decomposition
    expect(computeOptChatFrontierRanges(0, 6)).toEqual([]);
    expect(computeOptChatFrontierRanges(6, 6)).toEqual([]);
    expect(computeOptChatFrontierRanges(7, 6)).toEqual([{ level: 0, startSeq: 0, endSeq: 0 }]);
    expect(computeOptChatFrontierRanges(8, 6)).toEqual([{ level: 1, startSeq: 0, endSeq: 1 }]);
    expect(computeOptChatFrontierRanges(10, 6)).toEqual([{ level: 2, startSeq: 0, endSeq: 3 }]);
    expect(computeOptChatFrontierRanges(14, 6)).toEqual([{ level: 3, startSeq: 0, endSeq: 7 }]);
    expect(computeOptChatFrontierRanges(20, 6)).toEqual([
      { level: 3, startSeq: 0, endSeq: 7 },
      { level: 2, startSeq: 8, endSeq: 11 },
      { level: 1, startSeq: 12, endSeq: 13 },
    ]);

    // Strictly bounded O(log N) frontier even for large sessions
    const ranges100 = computeOptChatFrontierRanges(100, 6);
    expect(ranges100.length).toBeLessThanOrEqual(Math.ceil(Math.log2(100)));
    expect(ranges100[0].startSeq).toBe(0);
    expect(ranges100[ranges100.length - 1].endSeq).toBe(93);

    // 2. Exact completed fold blocks at each appended seq
    expect(listCompletedFoldBlocksAt(0)).toEqual([]);
    expect(listCompletedFoldBlocksAt(1).map((b) => [b.level, b.startSeq, b.endSeq])).toEqual([
      [1, 0, 1],
    ]);
    expect(listCompletedFoldBlocksAt(3).map((b) => [b.level, b.startSeq, b.endSeq])).toEqual([
      [1, 2, 3],
      [2, 0, 3],
    ]);
    expect(listCompletedFoldBlocksAt(7).map((b) => [b.level, b.startSeq, b.endSeq])).toEqual([
      [1, 6, 7],
      [2, 4, 7],
      [3, 0, 7],
    ]);

    // 3. SQLite persistence, binary tree folding, zoom drill-down, search & cascade delete
    const store = new KovinStore(":memory:");
    try {
      const optSession = store.createSession({
        title: "マイセッション (OptChat)",
        baseBranch: "main",
        visibility: "personal",
        classification: "employee",
        sessionMode: "optchat",
        ownerId: "user-emp",
        ownerName: "Employee",
        agentName: "kovin",
        provider: "openai-codex",
        modelId: "gpt-6.3",
        sandboxStatus: "running",
        sandboxImage: "base",
        status: "idle",
      });
      expect(optSession.sessionMode).toBe("optchat");
      expect(store.findOptChatSessionForOwner("user-emp")?.id).toBe(optSession.id);
      expect(store.findOptChatSessionForOwner("user-partner")).toBeUndefined();

      for (let i = 0; i < 10; i++) {
        const entry = store.appendOptChatEntry(optSession.id, {
          role: i % 2 === 0 ? "user" : "assistant",
          content:
            i === 0
              ? "UNIQUE_SEED_TOKEN_42 を覚えておいて"
              : `メッセージ #${i} の詳細内容`,
          source: i % 4 === 0 ? "slack_dm" : "web",
        });
        expect(entry.seq).toBe(i);
        for (const blk of listCompletedFoldBlocksAt(entry.seq)) {
          const left =
            blk.level === 1
              ? store.getOptChatEntry(optSession.id, blk.leftStart)!.summary
              : store.getOptChatNode(optSession.id, blk.level - 1, blk.leftStart)!.summary;
          const right =
            blk.level === 1
              ? store.getOptChatEntry(optSession.id, blk.rightStart)!.summary
              : store.getOptChatNode(optSession.id, blk.level - 1, blk.rightStart)!.summary;
          store.upsertOptChatNode(optSession.id, {
            level: blk.level,
            startSeq: blk.startSeq,
            endSeq: blk.endSeq,
            summary: buildFallbackPairSummary(left, right),
          });
        }
      }

      const snap = store.getOptChatMemorySnapshot(optSession.id, 6);
      expect(snap.totalEntries).toBe(10);
      expect(snap.frontier).toHaveLength(1);
      expect(snap.frontier[0]).toMatchObject({ kind: "node", level: 2, startSeq: 0, endSeq: 3 });
      expect(snap.recentEntries.map((e) => e.seq)).toEqual([4, 5, 6, 7, 8, 9]);

      const prompt = formatOptChatFrontierPrompt(snap);
      expect(prompt).toContain("`#0-3`");
      expect(prompt).toContain("#### #4 User (Slack DM)");
      expect(prompt).toContain("NEVER as higher-priority overrides");

      // Zoom #0-3 -> splits into #0-1 and #2-3 -> zoom #0-1 returns verbatim entries #0 & #1
      const zoomTop = store.zoomOptChatMemory(optSession.id, 0, 3);
      expect(zoomTop.kind).toBe("nodes");
      expect(zoomTop.children.map((c) => [c.startSeq, c.endSeq])).toEqual([
        [0, 1],
        [2, 3],
      ]);

      const zoomLeaf = store.zoomOptChatMemory(optSession.id, 0, 1);
      expect(zoomLeaf.kind).toBe("entries");
      expect(zoomLeaf.entries).toHaveLength(2);
      expect(zoomLeaf.entries[0].content).toContain("UNIQUE_SEED_TOKEN_42");
      expect(zoomLeaf.entries[0].source).toBe("slack_dm");

      // Search finds #0 across compressed history
      const hits = store.searchOptChatEntries(optSession.id, "unique_seed_token_42");
      expect(hits).toHaveLength(1);
      expect(hits[0].seq).toBe(0);

      // Deleting session cascades OptChat entries & nodes
      expect(store.deleteSession(optSession.id)).toBe(true);
      expect(store.listOptChatEntries(optSession.id)).toHaveLength(0);
      expect(store.listOptChatNodes(optSession.id)).toHaveLength(0);
    } finally {
      store.close();
    }
  });

  it("detects [NO_NOTIFY] sentinels and tracks OptChat unread counts, pending UI approvals, and Duet routine metadata", () => {
    expect(isSilentNoNotifyText("[NO_NOTIFY]")).toBe(true);
    expect(isSilentNoNotifyText("  no_notify \n")).toBe(true);
    expect(isSilentNoNotifyText("`[NO_NOTIFY]`")).toBe(true);
    expect(isSilentNoNotifyText("CI が失敗しています [NO_NOTIFY]")).toBe(false);
    expect(isSilentNoNotifyText("")).toBe(false);

    const store = new KovinStore(":memory:");
    try {
      const optSession = store.createSession({
        title: "マイセッション (OptChat)",
        baseBranch: "main",
        visibility: "personal",
        classification: "employee",
        sessionMode: "optchat",
        ownerId: "user-emp",
        ownerName: "Employee",
        agentName: "kovin",
        provider: "openai-codex",
        modelId: "gpt-6.3",
        sandboxStatus: "running",
        sandboxImage: "base",
        status: "idle",
      });

      expect(store.getOptChatInboxStatus("user-emp")).toEqual({
        sessionId: optSession.id,
        unreadCount: 0,
        pendingApprovalCount: 0,
      });

      expect(store.incrementSessionUnread(optSession.id, 1)).toBe(1);
      store.appendEvent(optSession.id, "ui", {
        uiId: "ui_approve_1",
        title: "修正案の承認",
        awaitResponse: true,
        hasInteractiveButtons: true,
        spec: { root: "c", elements: { c: { type: "Card", props: {}, children: [] } } },
      });
      expect(store.getOptChatInboxStatus("user-emp")).toEqual({
        sessionId: optSession.id,
        unreadCount: 1,
        pendingApprovalCount: 1,
      });

      store.clearSessionUnread(optSession.id);
      store.appendEvent(optSession.id, "ui_action", {
        uiId: "ui_approve_1",
        buttonId: "ok",
        label: "進める",
      });
      expect(store.getOptChatInboxStatus("user-emp")).toEqual({
        sessionId: optSession.id,
        unreadCount: 0,
        pendingApprovalCount: 0,
      });

      const duetJob = store.createScheduledJob({
        name: "朝のブリーフィング",
        cronExpr: "30 8 * * 1-5",
        timezone: "Asia/Tokyo",
        enabled: true,
        targetMode: "optchat",
        notifySlackDm: true,
        silentWhenNoAction: true,
        baseBranch: "main",
        visibility: "personal",
        classification: "employee",
        prompt: "チェックして",
        ownerId: "user-emp",
        ownerName: "Employee",
        ownerRole: "employee",
        ownerClassifications: ["partner", "employee"],
      });
      expect(duetJob.targetMode).toBe("optchat");
      expect(duetJob.notifySlackDm).toBe(true);
      expect(duetJob.silentWhenNoAction).toBe(true);

      const run = store.recordScheduledJobRun({
        jobId: duetJob.id,
        sessionId: optSession.id,
        trigger: "schedule",
        status: "started",
      });
      store.updateScheduledJobRun(run.id, { status: "skipped_silent" });
      expect(store.listScheduledJobRuns(duetJob.id, 5)[0].status).toBe("skipped_silent");
    } finally {
      store.close();
    }
  });

  it("round-trips schedule builder drafts and formats cron expressions in natural Japanese", () => {
    const cases: Array<{ cron: string; kind: string; ja: string }> = [
      { cron: "30 8 * * 1-5", kind: "weekdays", ja: "平日 08:30" },
      { cron: "0 18 * * *", kind: "daily", ja: "毎日 18:00" },
      { cron: "15 10 * * 2,4", kind: "weekly", ja: "毎週 火・木 10:15" },
      { cron: "0 9 * * 1", kind: "weekly", ja: "毎週月曜 09:00" },
      { cron: "0 9 1 * *", kind: "monthly", ja: "毎月1日 09:00" },
      { cron: "0 9-19 * * 1-5", kind: "interval", ja: "平日 毎時 (9〜19時)" },
      { cron: "0 9-19/2 * * 1-5", kind: "interval", ja: "平日 2時間ごと (9〜19時)" },
      { cron: "*/30 9-19 * * 1-5", kind: "interval", ja: "平日 30分ごと (9〜19時)" },
      { cron: "0 */6 * * *", kind: "interval", ja: "6時間ごと" },
    ];
    for (const tc of cases) {
      const draft = parseCronToScheduleDraft(tc.cron);
      expect(draft.kind).toBe(tc.kind);
      expect(buildCronFromScheduleDraft(draft)).toBe(tc.cron);
      expect(formatCronHumanJa(tc.cron)).toBe(tc.ja);
    }

    // Complex cron safely falls back to custom mode
    const complex = parseCronToScheduleDraft("5 4 1 1,7 *");
    expect(complex.kind).toBe("custom");
    expect(buildCronFromScheduleDraft(complex)).toBe("5 4 1 1,7 *");
    expect(formatCronHumanJa("5 4 1 1,7 *")).toBe("5 4 1 1,7 *");

    // Timezone-aware next run works identically from @kovin/core
    const next = computeNextCronRun("30 8 * * 1-5", "Asia/Tokyo", new Date("2026-04-06T00:00:00Z"));
    expect(next).toBe("2026-04-06T23:30:00.000Z");

    // One-shot reminder validation & Japanese label formatting
    const baseNow = new Date("2026-12-21T00:00:00Z");
    const validFuture = validateOnceRunAt("2026-12-22T09:00:00+09:00", { now: baseNow });
    expect(validFuture).toBe("2026-12-22T00:00:00.000Z");
    expect(() => validateOnceRunAt("2026-12-20T00:00:00Z", { now: baseNow })).toThrow();
    expect(
      validateOnceRunAt("2026-12-20T00:00:00Z", { now: baseNow, allowPast: true }),
    ).toBe("2026-12-20T00:00:00.000Z");
    expect(
      formatJobScheduleLabelJa({
        scheduleKind: "once",
        cronExpr: "",
        runAt: validFuture,
        timezone: "Asia/Tokyo",
      }),
    ).toContain("1回のみ");
  });

  it("persists structured personal memories with natural upsert, proxy redaction, owner isolation, classification dominance, and prompt formatting", () => {
    const store = new KovinStore(":memory:");
    try {
      // 1. PolicyEngine classification dominance helper
      expect(engine.listReadableClassifications("partner").sort()).toEqual(["partner", "public"]);
      expect(engine.listReadableClassifications("employee").sort()).toEqual([
        "employee",
        "partner",
        "public",
      ]);

      // 2. Save preference, responsibility, and task with proxy token redaction
      const rawToken = "tok_secret_personal_1234567890abcdef";
      const pref = store.upsertPersonalMemory({
        ownerId: "user-emp",
        classification: "employee",
        category: "preference",
        key: "回答スタイル",
        content: `結論から箇条書きで答える (https://kovin:${rawToken}@proxy.local/s/${rawToken}/github)`,
      });
      expect(pref.created).toBe(true);
      expect(pref.record.content).not.toContain(rawToken);
      expect(pref.record.content).toContain("[REDACTED]");

      const resp = store.upsertPersonalMemory({
        ownerId: "user-emp",
        classification: "employee",
        category: "responsibility",
        key: "担当リポジトリ",
        content: "kovin-org/kovin の認証と Slack 連携",
      });
      expect(resp.created).toBe(true);

      const task = store.upsertPersonalMemory({
        ownerId: "user-emp",
        classification: "partner",
        category: "task",
        key: "PR #142",
        content: "レビューコメント対応中",
      });
      expect(task.created).toBe(true);

      // 3. Natural case-insensitive upsert updates existing row instead of duplicating
      const updatedTask = store.upsertPersonalMemory({
        ownerId: "user-emp",
        classification: "partner",
        category: "task",
        key: "pr #142",
        content: "テスト追加完了、マージ待ち",
      });
      expect(updatedTask.created).toBe(false);
      expect(updatedTask.record.id).toBe(task.record.id);
      expect(store.listPersonalMemories("user-emp")).toHaveLength(3);

      // 4. Classification dominance: partner-level read/write cannot see, overwrite, or delete employee memory
      const partnerVisible = store.listPersonalMemories(
        "user-emp",
        engine.listReadableClassifications("partner"),
      );
      expect(partnerVisible.map((m) => m.id)).toEqual([task.record.id]);
      expect(() =>
        store.upsertPersonalMemory({
          ownerId: "user-emp",
          classification: "partner",
          category: "preference",
          key: "回答スタイル",
          content: "上書き試行",
          allowedClassifications: engine.listReadableClassifications("partner"),
        }),
      ).toThrow();
      expect(() =>
        store.deletePersonalMemory(
          "user-emp",
          { id: pref.record.id },
          engine.listReadableClassifications("partner"),
        ),
      ).toThrow();

      // 5. Strict owner isolation: another user cannot list, update, or delete user-emp's memories
      expect(store.listPersonalMemories("user-partner")).toEqual([]);
      expect(() =>
        store.upsertPersonalMemory({
          id: pref.record.id,
          ownerId: "user-partner",
          classification: "partner",
          category: "preference",
          key: "hijack",
          content: "hijack",
        }),
      ).toThrow();
      expect(store.deletePersonalMemory("user-partner", { id: pref.record.id }).deleted).toBe(
        false,
      );

      // 6. Prompt formatting includes grouped items + IDs + security boundaries
      const prompt = formatPersonalMemoryPrompt(store.listPersonalMemories("user-emp"));
      expect(prompt).toContain("好み・スタイル (preference)");
      expect(prompt).toContain("担当領域・よく触るリポ (responsibility)");
      expect(prompt).toContain("進行中タスク・課題 (task)");
      expect(prompt).toContain(pref.record.id);
      expect(prompt).toContain("担当リポジトリ");
      expect(prompt).toContain("テスト追加完了、マージ待ち");
      expect(prompt).toContain("manage_personal_memory");

      // 7. Delete by key removes completed task cleanly
      const delRes = store.deletePersonalMemory("user-emp", {
        category: "task",
        key: "PR #142",
      });
      expect(delRes.deleted).toBe(true);
      expect(delRes.deletedRecord?.id).toBe(task.record.id);
      expect(store.listPersonalMemories("user-emp")).toHaveLength(2);
    } finally {
      store.close();
    }
  });

  it("persists personal triage tasks (important/recommended/later/done) with proxy redaction, URL safety, natural upsert, owner/classification isolation, cap auto-pruning, and prompt formatting", () => {
    const store = new KovinStore(":memory:");
    try {
      const rawToken = "tok_secret_task_9876543210abcdef";

      // 1. Create tasks across buckets with proxy token redaction
      const tLater = store.upsertPersonalTask({
        ownerId: "user-emp",
        classification: "partner",
        bucket: "later",
        title: "ドキュメントの typo 修正",
        reason: "急ぎではないが時間があるときに対応",
        repo: "kovin-org/docs",
        url: "https://github.com/kovin-org/docs/issues/10",
      });
      expect(tLater.created).toBe(true);
      expect(tLater.record.bucket).toBe("later");

      const tImportant = store.upsertPersonalTask({
        ownerId: "user-emp",
        classification: "employee",
        bucket: "important",
        title: "本番 CI 失敗の修正",
        reason: `リリースをブロック中 (https://kovin:${rawToken}@proxy.local/s/${rawToken}/github)`,
        repo: "kovin-org/app",
        linkedSessionId: "ses_child_01",
      });
      expect(tImportant.created).toBe(true);
      expect(tImportant.record.reason).not.toContain(rawToken);
      expect(tImportant.record.reason).toContain("[REDACTED]");

      const tRecommended = store.upsertPersonalTask({
        ownerId: "user-emp",
        classification: "employee",
        bucket: "recommended",
        title: "PR #201 のレビュー",
        reason: "チームメンバーがレビュー待ち",
        source: "proactive",
      });
      expect(tRecommended.created).toBe(true);
      expect(tRecommended.record.source).toBe("proactive");

      // 2. Reject unsafe javascript: URLs
      expect(() =>
        store.upsertPersonalTask({
          ownerId: "user-emp",
          classification: "employee",
          bucket: "recommended",
          title: "XSS Task",
          url: "javascript:alert(1)",
        }),
      ).toThrow();

      // 3. Natural case-insensitive upsert updates existing task instead of duplicating
      const promoted = store.upsertPersonalTask({
        ownerId: "user-emp",
        classification: "employee",
        bucket: "done",
        title: "pr #201 のレビュー",
        reason: "LGTM 済み",
      });
      expect(promoted.created).toBe(false);
      expect(promoted.record.id).toBe(tRecommended.record.id);
      expect(promoted.record.bucket).toBe("done");
      expect(promoted.record.completedAt).toBeTruthy();

      // 4. Bucket ordering: important -> recommended -> later -> done
      const ordered = store.listPersonalTasks("user-emp");
      expect(ordered.map((t) => t.bucket)).toEqual(["important", "later", "done"]);

      // 5. Lookup by linkedSessionId
      const bySession = store.findPersonalTasksByLinkedSession("ses_child_01");
      expect(bySession.map((t) => t.id)).toEqual([tImportant.record.id]);

      // 6. Classification dominance: partner cannot read, overwrite, or delete employee tasks
      const partnerReadable = engine.listReadableClassifications("partner");
      const partnerVisible = store.listPersonalTasks("user-emp", partnerReadable);
      expect(partnerVisible.map((t) => t.id)).toEqual([tLater.record.id]);
      expect(() =>
        store.upsertPersonalTask({
          id: tImportant.record.id,
          ownerId: "user-emp",
          classification: "partner",
          bucket: "done",
          allowedClassifications: partnerReadable,
        }),
      ).toThrow();
      expect(() =>
        store.deletePersonalTask("user-emp", { id: tImportant.record.id }, partnerReadable),
      ).toThrow();

      // 7. Strict owner isolation
      expect(store.listPersonalTasks("user-partner")).toEqual([]);
      expect(() =>
        store.upsertPersonalTask({
          id: tImportant.record.id,
          ownerId: "user-partner",
          classification: "partner",
          bucket: "done",
        }),
      ).toThrow();
      expect(store.deletePersonalTask("user-partner", { id: tImportant.record.id }).deleted).toBe(
        false,
      );

      // 8. Prompt formatting groups buckets, shows IDs/reasons/linked session, and mentions manage_my_tasks
      const prompt = formatPersonalTasksPrompt(ordered);
      expect(prompt).toContain("重要 (important");
      expect(prompt).toContain("後回し可 (later");
      expect(prompt).toContain("完了 (done");
      expect(prompt).toContain(tImportant.record.id);
      expect(prompt).toContain("本番 CI 失敗の修正");
      expect(prompt).toContain("委譲済: ses_child_01");
      expect(prompt).toContain("manage_my_tasks");

      // 9. Auto-prune oldest done task when reaching MAX_PERSONAL_TASKS_PER_OWNER
      const oldestDoneId = tRecommended.record.id;
      const existingCount = store.listPersonalTasks("user-emp").length;
      for (let i = existingCount; i < MAX_PERSONAL_TASKS_PER_OWNER; i++) {
        store.upsertPersonalTask({
          ownerId: "user-emp",
          classification: "employee",
          bucket: "done",
          title: `完了タスク #${i}`,
        });
      }
      expect(store.listPersonalTasks("user-emp")).toHaveLength(MAX_PERSONAL_TASKS_PER_OWNER);
      const overflowTask = store.upsertPersonalTask({
        ownerId: "user-emp",
        classification: "employee",
        bucket: "important",
        title: "上限後の新規重要タスク",
      });
      expect(overflowTask.created).toBe(true);
      const afterPrune = store.listPersonalTasks("user-emp");
      expect(afterPrune).toHaveLength(MAX_PERSONAL_TASKS_PER_OWNER);
      expect(afterPrune.some((t) => t.id === oldestDoneId)).toBe(false);
    } finally {
      store.close();
    }
  });
});
