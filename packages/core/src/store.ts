import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { hashProxyToken, redactProxyTokens } from "./policy.js";
import {
  DEFAULT_OPTCHAT_RECENT_WINDOW,
  MAX_PERSONAL_MEMORIES_PER_OWNER,
  MAX_PERSONAL_TASKS_PER_OWNER,
  buildFallbackLeafSummary,
  buildOptChatMemorySnapshot,
  resolveOptChatZoom,
} from "./optchat.js";
import { isSafeUiUrl } from "./ui-catalog.js";
import {
  PERSONAL_MEMORY_CATEGORIES,
  PERSONAL_TASK_BUCKETS,
  THINKING_LEVELS,
} from "./types.js";
import type {
  ArtifactRecord,
  AuditLogRecord,
  ClassificationId,
  DailyUsagePoint,
  ExternalIdentityLinkRecord,
  ModelUsageBreakdown,
  OptChatEntryRecord,
  OptChatEntrySource,
  OptChatInboxStatus,
  OptChatMemorySnapshot,
  OptChatNodeRecord,
  OptChatSearchHit,
  OptChatZoomResult,
  PersonalMemoryCategory,
  PersonalMemoryRecord,
  PersonalTaskBucket,
  PersonalTaskRecord,
  PersonalTaskSource,
  PreviewRecord,
  PullRequestRecord,
  SandboxStatus,
  ScheduledJobRecord,
  ScheduledJobRunRecord,
  ScheduledJobTargetMode,
  SessionEventKind,
  SessionEventRecord,
  SessionContextUsage,
  SessionHistorySummary,
  SessionMode,
  SessionRecord,
  SessionSearchHit,
  SessionStatus,
  SessionTranscriptEntry,
  SessionTranscriptResult,
  SessionUsageCompact,
  SessionUsageSummary,
  SideChatMessageRecord,
  SideChatMessageRole,
  SubagentRecord,
  ThinkingLevel,
  TopSessionUsage,
  UsageAnalytics,
  UsageRecordInput,
  UsageTotals,
} from "./types.js";

export class KovinStore {
  private readonly db: DatabaseSync;

  constructor(dbPath: string) {
    if (dbPath !== ":memory:") {
      fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    }
    this.db = new DatabaseSync(dbPath);
    this.db.exec("PRAGMA journal_mode = WAL;");
    this.db.exec("PRAGMA foreign_keys = ON;");
    this.migrate();
  }

  close(): void {
    this.db.close();
  }

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS sessions (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        repo TEXT NOT NULL,
        base_branch TEXT NOT NULL,
        working_branch TEXT,
        visibility TEXT NOT NULL,
        session_mode TEXT NOT NULL DEFAULT 'standard',
        classification TEXT NOT NULL,
        owner_id TEXT NOT NULL,
        owner_name TEXT NOT NULL,
        agent_name TEXT NOT NULL,
        provider TEXT NOT NULL,
        model_id TEXT NOT NULL,
        thinking_level TEXT,
        durable_conversation_id TEXT,
        forked_from_session_id TEXT,
        forked_at_entry_id INTEGER,
        delegated_from_session_id TEXT,
        delegated_reported_at TEXT,
        side_chat_conversation_id TEXT,
        side_chat_forked_at_entry_id INTEGER,
        sandbox_id TEXT,
        sandbox_status TEXT NOT NULL,
        sandbox_image TEXT NOT NULL,
        status TEXT NOT NULL,
        proxy_token_hash TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS session_events (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        seq INTEGER NOT NULL,
        kind TEXT NOT NULL,
        payload TEXT NOT NULL,
        created_at TEXT NOT NULL,
        FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_session_events_session_seq
        ON session_events(session_id, seq);

      CREATE TABLE IF NOT EXISTS side_chat_messages (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        seq INTEGER NOT NULL,
        role TEXT NOT NULL,
        content TEXT NOT NULL,
        thinking TEXT,
        tool_name TEXT,
        tool_summary TEXT,
        is_error INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_side_chat_messages_session_seq
        ON side_chat_messages(session_id, seq);

      CREATE TABLE IF NOT EXISTS subagents (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        role TEXT NOT NULL,
        prompt TEXT NOT NULL,
        conversation_id TEXT NOT NULL,
        status TEXT NOT NULL,
        summary TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS artifacts (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        path TEXT NOT NULL,
        title TEXT NOT NULL,
        mime_type TEXT NOT NULL,
        size_bytes INTEGER NOT NULL,
        content_preview TEXT,
        created_at TEXT NOT NULL,
        FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS pull_requests (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        repo TEXT NOT NULL,
        pr_number INTEGER NOT NULL,
        url TEXT NOT NULL,
        title TEXT NOT NULL,
        head_branch TEXT NOT NULL,
        base_branch TEXT NOT NULL,
        state TEXT NOT NULL,
        created_at TEXT NOT NULL,
        FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS previews (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        port INTEGER NOT NULL,
        url TEXT NOT NULL,
        label TEXT NOT NULL,
        active INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL,
        FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS audit_logs (
        id TEXT PRIMARY KEY,
        session_id TEXT,
        actor_id TEXT,
        action TEXT NOT NULL,
        target TEXT NOT NULL,
        allowed INTEGER NOT NULL,
        reason TEXT,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_audit_logs_session
        ON audit_logs(session_id, created_at);

      CREATE TABLE IF NOT EXISTS trigger_bindings (
        adapter TEXT NOT NULL,
        external_key TEXT NOT NULL,
        session_id TEXT NOT NULL,
        metadata TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL,
        PRIMARY KEY (adapter, external_key),
        FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_trigger_bindings_session
        ON trigger_bindings(adapter, session_id);

      CREATE TABLE IF NOT EXISTS identity_links (
        id TEXT PRIMARY KEY,
        provider TEXT NOT NULL,
        external_user_id TEXT NOT NULL,
        external_user_name TEXT,
        actor_id TEXT NOT NULL,
        actor_name TEXT NOT NULL,
        actor_role TEXT NOT NULL,
        classifications TEXT NOT NULL,
        email TEXT,
        linked_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE(provider, external_user_id)
      );
      CREATE INDEX IF NOT EXISTS idx_identity_links_actor
        ON identity_links(actor_id, provider);

      CREATE TABLE IF NOT EXISTS usage_records (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        actor_id TEXT NOT NULL,
        conversation_id TEXT NOT NULL,
        entry_id INTEGER NOT NULL,
        source TEXT NOT NULL,
        subagent_role TEXT,
        provider TEXT NOT NULL,
        model_id TEXT NOT NULL,
        input_tokens INTEGER NOT NULL DEFAULT 0,
        output_tokens INTEGER NOT NULL DEFAULT 0,
        cache_read_tokens INTEGER NOT NULL DEFAULT 0,
        cache_write_tokens INTEGER NOT NULL DEFAULT 0,
        reasoning_tokens INTEGER NOT NULL DEFAULT 0,
        total_tokens INTEGER NOT NULL DEFAULT 0,
        cost_input REAL NOT NULL DEFAULT 0,
        cost_output REAL NOT NULL DEFAULT 0,
        cost_cache_read REAL NOT NULL DEFAULT 0,
        cost_cache_write REAL NOT NULL DEFAULT 0,
        cost_total REAL NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        UNIQUE(session_id, conversation_id, entry_id),
        FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_usage_records_session
        ON usage_records(session_id, created_at);
      CREATE INDEX IF NOT EXISTS idx_usage_records_created
        ON usage_records(created_at);

      CREATE TABLE IF NOT EXISTS scheduled_jobs (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        schedule_kind TEXT NOT NULL DEFAULT 'cron',
        cron_expr TEXT NOT NULL DEFAULT '',
        run_at TEXT,
        timezone TEXT NOT NULL DEFAULT 'Asia/Tokyo',
        enabled INTEGER NOT NULL DEFAULT 1,
        target_mode TEXT NOT NULL DEFAULT 'new_session',
        notify_slack_dm INTEGER NOT NULL DEFAULT 0,
        silent_when_no_action INTEGER NOT NULL DEFAULT 0,
        repo TEXT NOT NULL DEFAULT '',
        base_branch TEXT NOT NULL DEFAULT 'main',
        visibility TEXT NOT NULL DEFAULT 'team',
        classification TEXT NOT NULL,
        provider TEXT,
        model_id TEXT,
        slack_channel_id TEXT,
        slack_channel_name TEXT,
        prompt TEXT NOT NULL,
        owner_id TEXT NOT NULL,
        owner_name TEXT NOT NULL,
        owner_role TEXT NOT NULL,
        owner_classifications TEXT NOT NULL,
        last_run_at TEXT,
        last_session_id TEXT,
        last_status TEXT,
        last_error TEXT,
        next_run_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS scheduled_job_runs (
        id TEXT PRIMARY KEY,
        job_id TEXT NOT NULL,
        session_id TEXT,
        trigger TEXT NOT NULL,
        status TEXT NOT NULL,
        error TEXT,
        created_at TEXT NOT NULL,
        FOREIGN KEY (job_id) REFERENCES scheduled_jobs(id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_scheduled_job_runs_job
        ON scheduled_job_runs(job_id, created_at);

      CREATE TABLE IF NOT EXISTS optchat_entries (
        session_id TEXT NOT NULL,
        seq INTEGER NOT NULL,
        role TEXT NOT NULL,
        content TEXT NOT NULL,
        source TEXT NOT NULL DEFAULT 'web',
        summary TEXT NOT NULL,
        created_at TEXT NOT NULL,
        PRIMARY KEY (session_id, seq),
        FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS optchat_nodes (
        session_id TEXT NOT NULL,
        level INTEGER NOT NULL,
        start_seq INTEGER NOT NULL,
        end_seq INTEGER NOT NULL,
        summary TEXT NOT NULL,
        created_at TEXT NOT NULL,
        PRIMARY KEY (session_id, level, start_seq),
        FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_optchat_nodes_range
        ON optchat_nodes(session_id, start_seq, end_seq);

      CREATE TABLE IF NOT EXISTS personal_memories (
        id TEXT PRIMARY KEY,
        owner_id TEXT NOT NULL,
        classification TEXT NOT NULL,
        category TEXT NOT NULL,
        memory_key TEXT NOT NULL,
        content TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE(owner_id, category, memory_key)
      );
      CREATE INDEX IF NOT EXISTS idx_personal_memories_owner
        ON personal_memories(owner_id, category, updated_at);

      CREATE TABLE IF NOT EXISTS personal_tasks (
        id TEXT PRIMARY KEY,
        owner_id TEXT NOT NULL,
        classification TEXT NOT NULL,
        bucket TEXT NOT NULL,
        title TEXT NOT NULL,
        reason TEXT,
        repo TEXT,
        url TEXT,
        linked_session_id TEXT,
        source TEXT NOT NULL DEFAULT 'chat',
        completed_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_personal_tasks_owner
        ON personal_tasks(owner_id, bucket, updated_at);
      CREATE INDEX IF NOT EXISTS idx_personal_tasks_linked_session
        ON personal_tasks(linked_session_id);
    `);

    // Safe additive schema migrations & plaintext scrubbing for existing databases
    const sessionCols = this.db.prepare("PRAGMA table_info(sessions)").all() as Array<{
      name?: string;
    }>;
    if (!sessionCols.some((col) => col.name === "session_mode")) {
      this.db.exec("ALTER TABLE sessions ADD COLUMN session_mode TEXT NOT NULL DEFAULT 'standard';");
    }
    this.db.exec(
      "CREATE INDEX IF NOT EXISTS idx_sessions_owner_mode ON sessions(owner_id, session_mode);",
    );
    const hasHashCol = sessionCols.some((col) => col.name === "proxy_token_hash");
    if (!hasHashCol) {
      this.db.exec("ALTER TABLE sessions ADD COLUMN proxy_token_hash TEXT;");
    }
    if (!sessionCols.some((col) => col.name === "thinking_level")) {
      this.db.exec("ALTER TABLE sessions ADD COLUMN thinking_level TEXT;");
    }
    if (!sessionCols.some((col) => col.name === "durable_conversation_id")) {
      this.db.exec("ALTER TABLE sessions ADD COLUMN durable_conversation_id TEXT;");
    }
    if (!sessionCols.some((col) => col.name === "forked_from_session_id")) {
      this.db.exec("ALTER TABLE sessions ADD COLUMN forked_from_session_id TEXT;");
    }
    if (!sessionCols.some((col) => col.name === "forked_at_entry_id")) {
      this.db.exec("ALTER TABLE sessions ADD COLUMN forked_at_entry_id INTEGER;");
    }
    if (!sessionCols.some((col) => col.name === "side_chat_conversation_id")) {
      this.db.exec("ALTER TABLE sessions ADD COLUMN side_chat_conversation_id TEXT;");
    }
    if (!sessionCols.some((col) => col.name === "side_chat_forked_at_entry_id")) {
      this.db.exec("ALTER TABLE sessions ADD COLUMN side_chat_forked_at_entry_id INTEGER;");
    }
    if (!sessionCols.some((col) => col.name === "unread_count")) {
      this.db.exec("ALTER TABLE sessions ADD COLUMN unread_count INTEGER NOT NULL DEFAULT 0;");
    }
    if (!sessionCols.some((col) => col.name === "delegated_from_session_id")) {
      this.db.exec("ALTER TABLE sessions ADD COLUMN delegated_from_session_id TEXT;");
    }
    if (!sessionCols.some((col) => col.name === "delegated_reported_at")) {
      this.db.exec("ALTER TABLE sessions ADD COLUMN delegated_reported_at TEXT;");
    }
    this.db.exec(
      "CREATE INDEX IF NOT EXISTS idx_sessions_forked_from ON sessions(forked_from_session_id);",
    );
    this.db.exec(
      "CREATE INDEX IF NOT EXISTS idx_sessions_delegated_from ON sessions(delegated_from_session_id, created_at);",
    );
    const hasLegacyPlainCol = sessionCols.some((col) => col.name === "proxy_token");
    if (hasLegacyPlainCol) {
      const legacyRows = this.db
        .prepare("SELECT id, proxy_token, proxy_token_hash FROM sessions WHERE proxy_token IS NOT NULL AND proxy_token != ''")
        .all() as Array<{ id: string; proxy_token: string; proxy_token_hash?: string | null }>;
      const updateStmt = this.db.prepare(
        "UPDATE sessions SET proxy_token_hash = COALESCE(proxy_token_hash, ?), proxy_token = NULL WHERE id = ?",
      );
      for (const row of legacyRows) {
        updateStmt.run(hashProxyToken(row.proxy_token), row.id);
      }
      // Ensure zero plaintext proxy_token values remain anywhere in the table
      this.db.exec("UPDATE sessions SET proxy_token = NULL WHERE proxy_token IS NOT NULL;");
    }

    const jobCols = this.db.prepare("PRAGMA table_info(scheduled_jobs)").all() as Array<{
      name?: string;
    }>;
    if (!jobCols.some((col) => col.name === "slack_channel_id")) {
      this.db.exec("ALTER TABLE scheduled_jobs ADD COLUMN slack_channel_id TEXT;");
    }
    if (!jobCols.some((col) => col.name === "slack_channel_name")) {
      this.db.exec("ALTER TABLE scheduled_jobs ADD COLUMN slack_channel_name TEXT;");
    }
    if (!jobCols.some((col) => col.name === "target_mode")) {
      this.db.exec(
        "ALTER TABLE scheduled_jobs ADD COLUMN target_mode TEXT NOT NULL DEFAULT 'new_session';",
      );
    }
    if (!jobCols.some((col) => col.name === "notify_slack_dm")) {
      this.db.exec(
        "ALTER TABLE scheduled_jobs ADD COLUMN notify_slack_dm INTEGER NOT NULL DEFAULT 0;",
      );
    }
    if (!jobCols.some((col) => col.name === "silent_when_no_action")) {
      this.db.exec(
        "ALTER TABLE scheduled_jobs ADD COLUMN silent_when_no_action INTEGER NOT NULL DEFAULT 0;",
      );
    }
    if (!jobCols.some((col) => col.name === "schedule_kind")) {
      this.db.exec(
        "ALTER TABLE scheduled_jobs ADD COLUMN schedule_kind TEXT NOT NULL DEFAULT 'cron';",
      );
    }
    if (!jobCols.some((col) => col.name === "run_at")) {
      this.db.exec("ALTER TABLE scheduled_jobs ADD COLUMN run_at TEXT;");
    }
  }

  private mapSession(row: Record<string, unknown>): SessionRecord {
    const rawRepo = row.repo ? String(row.repo).trim() : "";
    const rawThinking = row.thinking_level ? String(row.thinking_level).trim() : "";
    const thinkingLevel = (THINKING_LEVELS as readonly string[]).includes(rawThinking)
      ? (rawThinking as ThinkingLevel)
      : undefined;
    return {
      id: String(row.id),
      title: String(row.title),
      repo: rawRepo || undefined,
      baseBranch: String(row.base_branch),
      workingBranch: row.working_branch ? String(row.working_branch) : undefined,
      visibility: row.visibility as SessionRecord["visibility"],
      sessionMode: (row.session_mode === "optchat" ? "optchat" : "standard") as SessionMode,
      classification: String(row.classification),
      ownerId: String(row.owner_id),
      ownerName: String(row.owner_name),
      agentName: String(row.agent_name),
      provider: String(row.provider),
      modelId: String(row.model_id),
      thinkingLevel,
      durableConversationId: row.durable_conversation_id
        ? String(row.durable_conversation_id)
        : undefined,
      forkedFromSessionId: row.forked_from_session_id
        ? String(row.forked_from_session_id)
        : undefined,
      forkedAtEntryId:
        row.forked_at_entry_id !== null && row.forked_at_entry_id !== undefined
          ? Number(row.forked_at_entry_id)
          : undefined,
      delegatedFromSessionId: row.delegated_from_session_id
        ? String(row.delegated_from_session_id)
        : undefined,
      delegatedReportedAt: row.delegated_reported_at
        ? String(row.delegated_reported_at)
        : undefined,
      sideChatConversationId: row.side_chat_conversation_id
        ? String(row.side_chat_conversation_id)
        : undefined,
      sideChatForkedAtEntryId:
        row.side_chat_forked_at_entry_id !== null && row.side_chat_forked_at_entry_id !== undefined
          ? Number(row.side_chat_forked_at_entry_id)
          : undefined,
      sandboxId: row.sandbox_id ? String(row.sandbox_id) : undefined,
      sandboxStatus: row.sandbox_status as SandboxStatus,
      sandboxImage: row.sandbox_image as "base" | "browser",
      status: row.status as SessionStatus,
      unreadCount: Number(row.unread_count ?? 0),
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    };
  }

  createSession(
    input: Omit<SessionRecord, "id" | "createdAt" | "updatedAt"> & { id?: string },
  ): SessionRecord {
    const now = new Date().toISOString();
    const id = input.id ?? `ses_${crypto.randomBytes(6).toString("hex")}`;
    const stmt = this.db.prepare(`
      INSERT INTO sessions (
        id, title, repo, base_branch, working_branch, visibility, session_mode, classification,
        owner_id, owner_name, agent_name, provider, model_id, thinking_level,
        durable_conversation_id, forked_from_session_id, forked_at_entry_id,
        delegated_from_session_id, delegated_reported_at,
        sandbox_id, sandbox_status, sandbox_image, status, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    stmt.run(
      id,
      input.title,
      input.repo ?? "",
      input.baseBranch,
      input.workingBranch ?? null,
      input.visibility,
      input.sessionMode ?? "standard",
      input.classification,
      input.ownerId,
      input.ownerName,
      input.agentName,
      input.provider,
      input.modelId,
      input.thinkingLevel ?? null,
      input.durableConversationId ?? null,
      input.forkedFromSessionId ?? null,
      input.forkedAtEntryId ?? null,
      input.delegatedFromSessionId ?? null,
      input.delegatedReportedAt ?? null,
      input.sandboxId ?? null,
      input.sandboxStatus,
      input.sandboxImage,
      input.status,
      now,
      now,
    );
    return this.getSession(id)!;
  }

  findOptChatSessionForOwner(ownerId: string): SessionRecord | undefined {
    const row = this.db
      .prepare(
        "SELECT * FROM sessions WHERE owner_id = ? AND session_mode = 'optchat' AND visibility = 'personal' ORDER BY created_at ASC LIMIT 1",
      )
      .get(ownerId) as Record<string, unknown> | undefined;
    return row ? this.mapSession(row) : undefined;
  }

  appendOptChatEntry(
    sessionId: string,
    input: {
      role: "user" | "assistant";
      content: string;
      source?: OptChatEntrySource;
      summary?: string;
    },
  ): OptChatEntryRecord {
    const cleanContent = redactProxyTokens(input.content);
    const cleanSummary = redactProxyTokens(
      input.summary?.trim() || buildFallbackLeafSummary(input.role, cleanContent),
    );
    const source: OptChatEntrySource =
      input.source === "slack_dm"
        ? "slack_dm"
        : input.source === "proactive"
          ? "proactive"
          : "web";
    const row = this.db
      .prepare("SELECT COALESCE(MAX(seq), -1) AS maxSeq FROM optchat_entries WHERE session_id = ?")
      .get(sessionId) as { maxSeq: number } | undefined;
    const seq = (row?.maxSeq ?? -1) + 1;
    const createdAt = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO optchat_entries (session_id, seq, role, content, source, summary, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(sessionId, seq, input.role, cleanContent, source, cleanSummary, createdAt);
    return {
      sessionId,
      seq,
      role: input.role,
      content: cleanContent,
      source,
      summary: cleanSummary,
      createdAt,
    };
  }

  listOptChatEntries(sessionId: string): OptChatEntryRecord[] {
    const rows = this.db
      .prepare("SELECT * FROM optchat_entries WHERE session_id = ? ORDER BY seq ASC")
      .all(sessionId) as Record<string, unknown>[];
    return rows.map((row) => ({
      sessionId: String(row.session_id),
      seq: Number(row.seq),
      role: row.role === "assistant" ? "assistant" : "user",
      content: String(row.content),
      source:
        row.source === "slack_dm"
          ? "slack_dm"
          : row.source === "proactive"
            ? "proactive"
            : "web",
      summary: String(row.summary),
      createdAt: String(row.created_at),
    }));
  }

  getOptChatEntry(sessionId: string, seq: number): OptChatEntryRecord | undefined {
    const row = this.db
      .prepare("SELECT * FROM optchat_entries WHERE session_id = ? AND seq = ?")
      .get(sessionId, seq) as Record<string, unknown> | undefined;
    if (!row) return undefined;
    return {
      sessionId: String(row.session_id),
      seq: Number(row.seq),
      role: row.role === "assistant" ? "assistant" : "user",
      content: String(row.content),
      source:
        row.source === "slack_dm"
          ? "slack_dm"
          : row.source === "proactive"
            ? "proactive"
            : "web",
      summary: String(row.summary),
      createdAt: String(row.created_at),
    };
  }

  upsertOptChatNode(
    sessionId: string,
    input: { level: number; startSeq: number; endSeq: number; summary: string },
  ): OptChatNodeRecord {
    const cleanSummary = redactProxyTokens(input.summary.trim());
    const createdAt = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO optchat_nodes (session_id, level, start_seq, end_seq, summary, created_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(session_id, level, start_seq) DO UPDATE SET
           end_seq = excluded.end_seq,
           summary = excluded.summary,
           created_at = excluded.created_at`,
      )
      .run(sessionId, input.level, input.startSeq, input.endSeq, cleanSummary, createdAt);
    return {
      sessionId,
      level: input.level,
      startSeq: input.startSeq,
      endSeq: input.endSeq,
      summary: cleanSummary,
      createdAt,
    };
  }

  getOptChatNode(
    sessionId: string,
    level: number,
    startSeq: number,
  ): OptChatNodeRecord | undefined {
    const row = this.db
      .prepare("SELECT * FROM optchat_nodes WHERE session_id = ? AND level = ? AND start_seq = ?")
      .get(sessionId, level, startSeq) as Record<string, unknown> | undefined;
    if (!row) return undefined;
    return {
      sessionId: String(row.session_id),
      level: Number(row.level),
      startSeq: Number(row.start_seq),
      endSeq: Number(row.end_seq),
      summary: String(row.summary),
      createdAt: String(row.created_at),
    };
  }

  listOptChatNodes(sessionId: string): OptChatNodeRecord[] {
    const rows = this.db
      .prepare("SELECT * FROM optchat_nodes WHERE session_id = ? ORDER BY level DESC, start_seq ASC")
      .all(sessionId) as Record<string, unknown>[];
    return rows.map((row) => ({
      sessionId: String(row.session_id),
      level: Number(row.level),
      startSeq: Number(row.start_seq),
      endSeq: Number(row.end_seq),
      summary: String(row.summary),
      createdAt: String(row.created_at),
    }));
  }

  getOptChatMemorySnapshot(
    sessionId: string,
    recentWindow = DEFAULT_OPTCHAT_RECENT_WINDOW,
  ): OptChatMemorySnapshot {
    const entries = this.listOptChatEntries(sessionId);
    const nodes = this.listOptChatNodes(sessionId);
    return buildOptChatMemorySnapshot(entries, nodes, recentWindow);
  }

  zoomOptChatMemory(sessionId: string, startSeq: number, endSeq: number): OptChatZoomResult {
    const entries = this.listOptChatEntries(sessionId);
    const nodes = this.listOptChatNodes(sessionId);
    return resolveOptChatZoom(entries, nodes, startSeq, endSeq);
  }

  searchOptChatEntries(sessionId: string, rawQuery: string, limit = 15): OptChatSearchHit[] {
    const q = rawQuery.trim().toLowerCase();
    if (!q) return [];
    const tokens = q.split(/\s+/).filter(Boolean).slice(0, 6);
    const entries = this.listOptChatEntries(sessionId);
    const hits: OptChatSearchHit[] = [];

    for (let i = entries.length - 1; i >= 0 && hits.length < limit; i--) {
      const e = entries[i];
      const hay = `${e.content}\n${e.summary}`.toLowerCase();
      if (!tokens.every((t) => hay.includes(t))) continue;
      const firstPos = e.content.toLowerCase().indexOf(tokens[0]);
      let snippet: string;
      if (firstPos >= 0) {
        const start = Math.max(0, firstPos - 60);
        const end = Math.min(e.content.length, firstPos + 160);
        snippet = `${start > 0 ? "…" : ""}${e.content.slice(start, end).replace(/\s+/g, " ")}${end < e.content.length ? "…" : ""}`;
      } else {
        snippet = e.summary;
      }
      hits.push({
        seq: e.seq,
        role: e.role,
        source: e.source,
        summary: e.summary,
        snippet,
        createdAt: e.createdAt,
      });
    }
    return hits;
  }

  private mapPersonalMemory(row: Record<string, unknown>): PersonalMemoryRecord {
    const rawCat = String(row.category);
    const category: PersonalMemoryCategory = (
      PERSONAL_MEMORY_CATEGORIES as readonly string[]
    ).includes(rawCat)
      ? (rawCat as PersonalMemoryCategory)
      : "note";
    return {
      id: String(row.id),
      ownerId: String(row.owner_id),
      classification: String(row.classification),
      category,
      key: String(row.memory_key),
      content: String(row.content),
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    };
  }

  listPersonalMemories(
    ownerId: string,
    allowedClassifications?: readonly string[],
  ): PersonalMemoryRecord[] {
    if (allowedClassifications && allowedClassifications.length === 0) {
      return [];
    }
    const orderClause = `
      ORDER BY
        CASE category
          WHEN 'preference' THEN 1
          WHEN 'responsibility' THEN 2
          WHEN 'task' THEN 3
          ELSE 4
        END ASC,
        updated_at DESC
    `;
    const rows = allowedClassifications
      ? (this.db
          .prepare(
            `SELECT * FROM personal_memories
             WHERE owner_id = ?
               AND classification IN (${allowedClassifications.map(() => "?").join(", ")})
             ${orderClause}`,
          )
          .all(ownerId, ...allowedClassifications) as Record<string, unknown>[])
      : (this.db
          .prepare(`SELECT * FROM personal_memories WHERE owner_id = ? ${orderClause}`)
          .all(ownerId) as Record<string, unknown>[]);
    return rows.map((r) => this.mapPersonalMemory(r));
  }

  getPersonalMemory(id: string): PersonalMemoryRecord | undefined {
    const row = this.db
      .prepare("SELECT * FROM personal_memories WHERE id = ?")
      .get(id) as Record<string, unknown> | undefined;
    return row ? this.mapPersonalMemory(row) : undefined;
  }

  upsertPersonalMemory(input: {
    id?: string;
    ownerId: string;
    classification: ClassificationId;
    category: PersonalMemoryCategory;
    key: string;
    content: string;
    allowedClassifications?: readonly string[];
  }): { record: PersonalMemoryRecord; created: boolean } {
    if (!(PERSONAL_MEMORY_CATEGORIES as readonly string[]).includes(input.category)) {
      throw new Error(
        `無効なカテゴリ "${input.category}" です（preference / responsibility / task / note を指定してください）。`,
      );
    }
    const cleanKey = redactProxyTokens(input.key).replace(/\s+/g, " ").trim().slice(0, 80);
    const cleanContent = redactProxyTokens(input.content).trim().slice(0, 500);
    if (!cleanKey) {
      throw new Error("記憶の項目名（key）を指定してください。");
    }
    if (!cleanContent) {
      throw new Error("記憶の内容（content）を指定してください。");
    }

    const now = new Date().toISOString();
    const targetId = input.id?.trim();

    if (targetId) {
      const existingRow = this.db
        .prepare("SELECT * FROM personal_memories WHERE id = ? AND owner_id = ?")
        .get(targetId, input.ownerId) as Record<string, unknown> | undefined;
      if (!existingRow) {
        throw new Error(`指定された記憶 (${targetId}) が見つかりません。`);
      }
      const existing = this.mapPersonalMemory(existingRow);
      if (
        input.allowedClassifications &&
        !input.allowedClassifications.includes(existing.classification)
      ) {
        throw new Error("現在の情報区分からはこの記憶を変更できません。");
      }
      const conflictRow = this.db
        .prepare(
          `SELECT id FROM personal_memories
           WHERE owner_id = ? AND category = ? AND LOWER(memory_key) = LOWER(?) AND id != ?`,
        )
        .get(input.ownerId, input.category, cleanKey, existing.id) as { id?: string } | undefined;
      if (conflictRow?.id) {
        throw new Error(
          `同じカテゴリに「${cleanKey}」(${conflictRow.id}) が既に存在します。そちらを更新するか削除してください。`,
        );
      }
      this.db
        .prepare(
          `UPDATE personal_memories
           SET category = ?, memory_key = ?, content = ?, updated_at = ?
           WHERE id = ? AND owner_id = ?`,
        )
        .run(input.category, cleanKey, cleanContent, now, existing.id, input.ownerId);
      return {
        record: {
          ...existing,
          category: input.category,
          key: cleanKey,
          content: cleanContent,
          updatedAt: now,
        },
        created: false,
      };
    }

    // Natural upsert by (owner_id, category, LOWER(memory_key))
    const matchedRow = this.db
      .prepare(
        `SELECT * FROM personal_memories
         WHERE owner_id = ? AND category = ? AND LOWER(memory_key) = LOWER(?)
         LIMIT 1`,
      )
      .get(input.ownerId, input.category, cleanKey) as Record<string, unknown> | undefined;

    if (matchedRow) {
      const existing = this.mapPersonalMemory(matchedRow);
      if (
        input.allowedClassifications &&
        !input.allowedClassifications.includes(existing.classification)
      ) {
        throw new Error("現在の情報区分からはこの記憶を変更できません。");
      }
      this.db
        .prepare(
          `UPDATE personal_memories
           SET memory_key = ?, content = ?, updated_at = ?
           WHERE id = ? AND owner_id = ?`,
        )
        .run(cleanKey, cleanContent, now, existing.id, input.ownerId);
      return {
        record: {
          ...existing,
          key: cleanKey,
          content: cleanContent,
          updatedAt: now,
        },
        created: false,
      };
    }

    const countRow = this.db
      .prepare("SELECT COUNT(*) AS cnt FROM personal_memories WHERE owner_id = ?")
      .get(input.ownerId) as { cnt?: number } | undefined;
    if (Number(countRow?.cnt ?? 0) >= MAX_PERSONAL_MEMORIES_PER_OWNER) {
      throw new Error(
        `パーソナル記憶の上限（${MAX_PERSONAL_MEMORIES_PER_OWNER}件）に達しています。不要な項目を削除するか既存項目を更新してください。`,
      );
    }

    const id = `mem_${crypto.randomBytes(5).toString("hex")}`;
    this.db
      .prepare(
        `INSERT INTO personal_memories (
           id, owner_id, classification, category, memory_key, content, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.ownerId,
        input.classification,
        input.category,
        cleanKey,
        cleanContent,
        now,
        now,
      );

    return {
      record: {
        id,
        ownerId: input.ownerId,
        classification: input.classification,
        category: input.category,
        key: cleanKey,
        content: cleanContent,
        createdAt: now,
        updatedAt: now,
      },
      created: true,
    };
  }

  deletePersonalMemory(
    ownerId: string,
    selector: { id?: string; category?: PersonalMemoryCategory; key?: string },
    allowedClassifications?: readonly string[],
  ): { deleted: boolean; deletedRecord?: PersonalMemoryRecord } {
    let row: Record<string, unknown> | undefined;
    const targetId = selector.id?.trim();
    const targetKey = selector.key?.trim();

    if (targetId) {
      row = this.db
        .prepare("SELECT * FROM personal_memories WHERE id = ? AND owner_id = ?")
        .get(targetId, ownerId) as Record<string, unknown> | undefined;
    } else if (targetKey && selector.category) {
      row = this.db
        .prepare(
          `SELECT * FROM personal_memories
           WHERE owner_id = ? AND category = ? AND LOWER(memory_key) = LOWER(?)
           LIMIT 1`,
        )
        .get(ownerId, selector.category, targetKey) as Record<string, unknown> | undefined;
    } else if (targetKey) {
      row = this.db
        .prepare(
          `SELECT * FROM personal_memories
           WHERE owner_id = ? AND LOWER(memory_key) = LOWER(?)
           LIMIT 1`,
        )
        .get(ownerId, targetKey) as Record<string, unknown> | undefined;
    }

    if (!row) {
      return { deleted: false };
    }
    const existing = this.mapPersonalMemory(row);
    if (allowedClassifications && !allowedClassifications.includes(existing.classification)) {
      throw new Error("現在の情報区分からはこの記憶を削除できません。");
    }

    const res = this.db
      .prepare("DELETE FROM personal_memories WHERE id = ? AND owner_id = ?")
      .run(existing.id, ownerId);
    return {
      deleted: Number(res.changes ?? 0) > 0,
      deletedRecord: existing,
    };
  }

  private mapPersonalTask(row: Record<string, unknown>): PersonalTaskRecord {
    const rawBucket = String(row.bucket);
    const bucket: PersonalTaskBucket = (
      PERSONAL_TASK_BUCKETS as readonly string[]
    ).includes(rawBucket)
      ? (rawBucket as PersonalTaskBucket)
      : "recommended";
    const rawSource = String(row.source ?? "chat");
    const source: PersonalTaskSource =
      rawSource === "proactive" || rawSource === "delegation" ? rawSource : "chat";
    return {
      id: String(row.id),
      ownerId: String(row.owner_id),
      classification: String(row.classification),
      bucket,
      title: String(row.title),
      reason: row.reason ? String(row.reason) : undefined,
      repo: row.repo ? String(row.repo) : undefined,
      url: row.url ? String(row.url) : undefined,
      linkedSessionId: row.linked_session_id ? String(row.linked_session_id) : undefined,
      source,
      completedAt: row.completed_at ? String(row.completed_at) : undefined,
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    };
  }

  listPersonalTasks(
    ownerId: string,
    allowedClassifications?: readonly string[],
  ): PersonalTaskRecord[] {
    if (allowedClassifications && allowedClassifications.length === 0) {
      return [];
    }
    const orderClause = `
      ORDER BY
        CASE bucket
          WHEN 'important' THEN 1
          WHEN 'recommended' THEN 2
          WHEN 'later' THEN 3
          ELSE 4
        END ASC,
        updated_at DESC
    `;
    const rows = allowedClassifications
      ? (this.db
          .prepare(
            `SELECT * FROM personal_tasks
             WHERE owner_id = ?
               AND classification IN (${allowedClassifications.map(() => "?").join(", ")})
             ${orderClause}`,
          )
          .all(ownerId, ...allowedClassifications) as Record<string, unknown>[])
      : (this.db
          .prepare(`SELECT * FROM personal_tasks WHERE owner_id = ? ${orderClause}`)
          .all(ownerId) as Record<string, unknown>[]);
    return rows.map((r) => this.mapPersonalTask(r));
  }

  getPersonalTask(id: string): PersonalTaskRecord | undefined {
    const row = this.db
      .prepare("SELECT * FROM personal_tasks WHERE id = ?")
      .get(id) as Record<string, unknown> | undefined;
    return row ? this.mapPersonalTask(row) : undefined;
  }

  findPersonalTasksByLinkedSession(linkedSessionId: string): PersonalTaskRecord[] {
    const rows = this.db
      .prepare("SELECT * FROM personal_tasks WHERE linked_session_id = ?")
      .all(linkedSessionId) as Record<string, unknown>[];
    return rows.map((r) => this.mapPersonalTask(r));
  }

  upsertPersonalTask(input: {
    id?: string;
    ownerId: string;
    classification: ClassificationId;
    bucket?: PersonalTaskBucket;
    title?: string;
    reason?: string | null;
    repo?: string | null;
    url?: string | null;
    linkedSessionId?: string | null;
    source?: PersonalTaskSource;
    allowedClassifications?: readonly string[];
  }): { record: PersonalTaskRecord; created: boolean } {
    if (
      input.bucket !== undefined &&
      !(PERSONAL_TASK_BUCKETS as readonly string[]).includes(input.bucket)
    ) {
      throw new Error(
        `無効な分類 "${input.bucket}" です（important / recommended / later / done を指定してください）。`,
      );
    }

    const cleanUrl = (raw?: string | null): string | undefined => {
      if (!raw) return undefined;
      const trimmed = raw.trim();
      if (!trimmed) return undefined;
      if (!isSafeUiUrl(trimmed)) {
        throw new Error("無効な URL です（http://, https://, または相対パスのみ指定できます）。");
      }
      return trimmed.slice(0, 500);
    };

    const cleanTitle =
      input.title !== undefined
        ? redactProxyTokens(input.title).replace(/\s+/g, " ").trim().slice(0, 120)
        : undefined;
    const cleanReason =
      input.reason === null
        ? null
        : input.reason !== undefined
          ? redactProxyTokens(input.reason).trim().slice(0, 300)
          : undefined;
    const cleanRepo =
      input.repo === null
        ? null
        : input.repo !== undefined
          ? input.repo.trim().slice(0, 120)
          : undefined;
    const validatedUrl =
      input.url === null ? null : input.url !== undefined ? cleanUrl(input.url) : undefined;
    const cleanLinkedSession =
      input.linkedSessionId === null
        ? null
        : input.linkedSessionId !== undefined
          ? input.linkedSessionId.trim() || null
          : undefined;

    const now = new Date().toISOString();
    const targetId = input.id?.trim();

    let existingRow: Record<string, unknown> | undefined;
    if (targetId) {
      existingRow = this.db
        .prepare("SELECT * FROM personal_tasks WHERE id = ? AND owner_id = ?")
        .get(targetId, input.ownerId) as Record<string, unknown> | undefined;
      if (!existingRow) {
        throw new Error(`指定されたタスク (${targetId}) が見つかりません。`);
      }
    } else if (cleanTitle) {
      existingRow = this.db
        .prepare(
          `SELECT * FROM personal_tasks
           WHERE owner_id = ? AND LOWER(title) = LOWER(?)
           ORDER BY CASE WHEN bucket = 'done' THEN 1 ELSE 0 END ASC, updated_at DESC
           LIMIT 1`,
        )
        .get(input.ownerId, cleanTitle) as Record<string, unknown> | undefined;
    }

    if (existingRow) {
      const existing = this.mapPersonalTask(existingRow);
      if (
        input.allowedClassifications &&
        !input.allowedClassifications.includes(existing.classification)
      ) {
        throw new Error("現在の情報区分からはこのタスクを変更できません。");
      }
      const nextBucket = input.bucket ?? existing.bucket;
      const nextTitle = cleanTitle || existing.title;
      const nextReason =
        cleanReason === null ? undefined : cleanReason !== undefined ? cleanReason || undefined : existing.reason;
      const nextRepo =
        cleanRepo === null ? undefined : cleanRepo !== undefined ? cleanRepo || undefined : existing.repo;
      const nextUrl =
        validatedUrl === null
          ? undefined
          : validatedUrl !== undefined
            ? validatedUrl
            : existing.url;
      const nextLinkedSession =
        cleanLinkedSession === null
          ? undefined
          : cleanLinkedSession !== undefined
            ? cleanLinkedSession
            : existing.linkedSessionId;
      const nextCompletedAt =
        nextBucket === "done" ? existing.completedAt ?? now : undefined;

      this.db
        .prepare(
          `UPDATE personal_tasks
           SET bucket = ?, title = ?, reason = ?, repo = ?, url = ?,
               linked_session_id = ?, completed_at = ?, updated_at = ?
           WHERE id = ? AND owner_id = ?`,
        )
        .run(
          nextBucket,
          nextTitle,
          nextReason ?? null,
          nextRepo ?? null,
          nextUrl ?? null,
          nextLinkedSession ?? null,
          nextCompletedAt ?? null,
          now,
          existing.id,
          input.ownerId,
        );

      return {
        record: {
          ...existing,
          bucket: nextBucket,
          title: nextTitle,
          reason: nextReason,
          repo: nextRepo,
          url: nextUrl,
          linkedSessionId: nextLinkedSession,
          completedAt: nextCompletedAt,
          updatedAt: now,
        },
        created: false,
      };
    }

    if (!cleanTitle) {
      throw new Error("タスクのタイトル（title）を指定してください。");
    }

    const bucket: PersonalTaskBucket = input.bucket ?? "recommended";
    const source: PersonalTaskSource = input.source ?? "chat";

    // Auto-prune oldest done tasks if at cap
    const countRow = this.db
      .prepare("SELECT COUNT(*) AS cnt FROM personal_tasks WHERE owner_id = ?")
      .get(input.ownerId) as { cnt?: number } | undefined;
    if (Number(countRow?.cnt ?? 0) >= MAX_PERSONAL_TASKS_PER_OWNER) {
      const oldestDone = this.db
        .prepare(
          `SELECT id FROM personal_tasks
           WHERE owner_id = ? AND bucket = 'done'
           ORDER BY updated_at ASC LIMIT 1`,
        )
        .get(input.ownerId) as { id?: string } | undefined;
      if (oldestDone?.id) {
        this.db
          .prepare("DELETE FROM personal_tasks WHERE id = ? AND owner_id = ?")
          .run(oldestDone.id, input.ownerId);
      } else {
        throw new Error(
          `タスクの上限（${MAX_PERSONAL_TASKS_PER_OWNER}件）に達しています。不要なタスクを削除または完了にしてください。`,
        );
      }
    }

    const id = `tsk_${crypto.randomBytes(5).toString("hex")}`;
    const completedAt = bucket === "done" ? now : undefined;
    const reasonVal = cleanReason === null ? undefined : cleanReason || undefined;
    const repoVal = cleanRepo === null ? undefined : cleanRepo || undefined;
    const urlVal = validatedUrl === null ? undefined : validatedUrl;
    const linkedVal = cleanLinkedSession === null ? undefined : cleanLinkedSession;

    this.db
      .prepare(
        `INSERT INTO personal_tasks (
           id, owner_id, classification, bucket, title, reason, repo, url,
           linked_session_id, source, completed_at, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.ownerId,
        input.classification,
        bucket,
        cleanTitle,
        reasonVal ?? null,
        repoVal ?? null,
        urlVal ?? null,
        linkedVal ?? null,
        source,
        completedAt ?? null,
        now,
        now,
      );

    return {
      record: {
        id,
        ownerId: input.ownerId,
        classification: input.classification,
        bucket,
        title: cleanTitle,
        reason: reasonVal,
        repo: repoVal,
        url: urlVal,
        linkedSessionId: linkedVal,
        source,
        completedAt,
        createdAt: now,
        updatedAt: now,
      },
      created: true,
    };
  }

  deletePersonalTask(
    ownerId: string,
    selector: { id?: string; title?: string },
    allowedClassifications?: readonly string[],
  ): { deleted: boolean; deletedRecord?: PersonalTaskRecord } {
    let row: Record<string, unknown> | undefined;
    const targetId = selector.id?.trim();
    const targetTitle = selector.title?.trim();

    if (targetId) {
      row = this.db
        .prepare("SELECT * FROM personal_tasks WHERE id = ? AND owner_id = ?")
        .get(targetId, ownerId) as Record<string, unknown> | undefined;
    } else if (targetTitle) {
      row = this.db
        .prepare(
          "SELECT * FROM personal_tasks WHERE owner_id = ? AND LOWER(title) = LOWER(?) LIMIT 1",
        )
        .get(ownerId, targetTitle) as Record<string, unknown> | undefined;
    }

    if (!row) return { deleted: false };
    const existing = this.mapPersonalTask(row);
    if (allowedClassifications && !allowedClassifications.includes(existing.classification)) {
      throw new Error("現在の情報区分からはこのタスクを削除できません。");
    }

    const res = this.db
      .prepare("DELETE FROM personal_tasks WHERE id = ? AND owner_id = ?")
      .run(existing.id, ownerId);
    return {
      deleted: Number(res.changes ?? 0) > 0,
      deletedRecord: existing,
    };
  }

  getSession(id: string): SessionRecord | undefined {
    const row = this.db.prepare("SELECT * FROM sessions WHERE id = ?").get(id) as
      | Record<string, unknown>
      | undefined;
    return row ? this.mapSession(row) : undefined;
  }

  listSessions(): SessionRecord[] {
    const rows = this.db
      .prepare("SELECT * FROM sessions ORDER BY updated_at DESC")
      .all() as Record<string, unknown>[];
    return rows.map((r) => this.mapSession(r));
  }

  listForkChildren(parentSessionId: string): SessionRecord[] {
    const rows = this.db
      .prepare("SELECT * FROM sessions WHERE forked_from_session_id = ? ORDER BY created_at ASC")
      .all(parentSessionId) as Record<string, unknown>[];
    return rows.map((r) => this.mapSession(r));
  }

  listDelegatedChildren(parentSessionId: string, limit = 20): SessionRecord[] {
    const safeLimit = Math.max(1, Math.min(50, Math.floor(limit)));
    const rows = this.db
      .prepare(
        "SELECT * FROM sessions WHERE delegated_from_session_id = ? ORDER BY created_at DESC LIMIT ?",
      )
      .all(parentSessionId, safeLimit) as Record<string, unknown>[];
    return rows.map((r) => this.mapSession(r));
  }

  /**
   * Atomically claim one-shot completion reporting for a delegated child session.
   * Returns `true` only on the first call so completion reports are never duplicated.
   */
  markDelegatedSessionReported(sessionId: string): boolean {
    const now = new Date().toISOString();
    const res = this.db
      .prepare(
        "UPDATE sessions SET delegated_reported_at = ? WHERE id = ? AND delegated_reported_at IS NULL",
      )
      .run(now, sessionId);
    return Number(res.changes ?? 0) > 0;
  }

  deleteSession(id: string): boolean {
    const res = this.db.prepare("DELETE FROM sessions WHERE id = ?").run(id);
    return Number(res.changes ?? 0) > 0;
  }

  incrementSessionUnread(sessionId: string, delta = 1): number {
    this.db
      .prepare("UPDATE sessions SET unread_count = COALESCE(unread_count, 0) + ? WHERE id = ?")
      .run(Math.max(1, Math.floor(delta)), sessionId);
    const row = this.db
      .prepare("SELECT unread_count FROM sessions WHERE id = ?")
      .get(sessionId) as { unread_count?: number } | undefined;
    return Number(row?.unread_count ?? 0);
  }

  clearSessionUnread(sessionId: string): void {
    this.db.prepare("UPDATE sessions SET unread_count = 0 WHERE id = ?").run(sessionId);
  }

  deleteEventById(eventId: string): boolean {
    const res = this.db.prepare("DELETE FROM session_events WHERE id = ?").run(eventId);
    return Number(res.changes ?? 0) > 0;
  }

  countPendingUiApprovals(sessionId: string): number {
    const rows = this.db
      .prepare(
        "SELECT kind, payload FROM session_events WHERE session_id = ? AND kind IN ('ui', 'ui_action') ORDER BY seq ASC",
      )
      .all(sessionId) as Array<{ kind: string; payload: string }>;
    const pendingUiIds = new Set<string>();
    const answeredUiIds = new Set<string>();
    for (const r of rows) {
      const p = this.parseEventPayload(r.payload);
      const uiId = typeof p.uiId === "string" ? p.uiId : "";
      if (!uiId) continue;
      if (r.kind === "ui") {
        if (p.awaitResponse === true || p.hasInteractiveButtons === true) {
          pendingUiIds.add(uiId);
        }
      } else if (r.kind === "ui_action") {
        answeredUiIds.add(uiId);
      }
    }
    let count = 0;
    for (const id of pendingUiIds) {
      if (!answeredUiIds.has(id)) count += 1;
    }
    return count;
  }

  getOptChatInboxStatus(ownerId: string): OptChatInboxStatus {
    const session = this.findOptChatSessionForOwner(ownerId);
    if (!session) {
      return { unreadCount: 0, pendingApprovalCount: 0 };
    }
    return {
      sessionId: session.id,
      unreadCount: session.unreadCount ?? 0,
      pendingApprovalCount: this.countPendingUiApprovals(session.id),
    };
  }

  getSessionProxyTokenHash(id: string): string | undefined {
    const row = this.db
      .prepare("SELECT proxy_token_hash FROM sessions WHERE id = ?")
      .get(id) as { proxy_token_hash?: string | null } | undefined;
    const hash = row?.proxy_token_hash?.trim();
    return hash || undefined;
  }

  setSessionProxyTokenHash(id: string, tokenHash: string): void {
    this.db.prepare("UPDATE sessions SET proxy_token_hash = ? WHERE id = ?").run(tokenHash, id);
  }

  setSessionSideChatState(
    id: string,
    state: {
      conversationId?: string | null;
      forkedAtEntryId?: number | null;
    },
  ): SessionRecord | undefined {
    const current = this.getSession(id);
    if (!current) return undefined;
    const convId =
      state.conversationId !== undefined
        ? state.conversationId
        : current.sideChatConversationId ?? null;
    const forkedAt =
      state.forkedAtEntryId !== undefined
        ? state.forkedAtEntryId
        : current.sideChatForkedAtEntryId ?? null;
    this.db
      .prepare(
        `UPDATE sessions SET
          side_chat_conversation_id = ?,
          side_chat_forked_at_entry_id = ?
         WHERE id = ?`,
      )
      .run(convId, forkedAt, id);
    return this.getSession(id);
  }

  appendSideChatMessage(
    sessionId: string,
    input: {
      role: SideChatMessageRole;
      content: string;
      thinking?: string;
      toolName?: string;
      toolSummary?: string;
      isError?: boolean;
    },
  ): SideChatMessageRecord {
    const seqRow = this.db
      .prepare(
        "SELECT COALESCE(MAX(seq), 0) AS max_seq FROM side_chat_messages WHERE session_id = ?",
      )
      .get(sessionId) as { max_seq: number };
    const seq = Number(seqRow.max_seq) + 1;
    const id = `sc_${crypto.randomBytes(6).toString("hex")}`;
    const createdAt = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO side_chat_messages (
          id, session_id, seq, role, content, thinking, tool_name, tool_summary, is_error, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        sessionId,
        seq,
        input.role,
        input.content,
        input.thinking ?? null,
        input.toolName ?? null,
        input.toolSummary ?? null,
        input.isError ? 1 : 0,
        createdAt,
      );
    return {
      id,
      sessionId,
      seq,
      role: input.role,
      content: input.content,
      ...(input.thinking ? { thinking: input.thinking } : {}),
      ...(input.toolName ? { toolName: input.toolName } : {}),
      ...(input.toolSummary ? { toolSummary: input.toolSummary } : {}),
      ...(input.isError ? { isError: true } : {}),
      createdAt,
    };
  }

  listSideChatMessages(sessionId: string): SideChatMessageRecord[] {
    const rows = this.db
      .prepare("SELECT * FROM side_chat_messages WHERE session_id = ? ORDER BY seq ASC")
      .all(sessionId) as Record<string, unknown>[];
    return rows.map((row) => ({
      id: String(row.id),
      sessionId: String(row.session_id),
      seq: Number(row.seq),
      role: row.role as SideChatMessageRole,
      content: String(row.content),
      ...(row.thinking ? { thinking: String(row.thinking) } : {}),
      ...(row.tool_name ? { toolName: String(row.tool_name) } : {}),
      ...(row.tool_summary ? { toolSummary: String(row.tool_summary) } : {}),
      ...(row.is_error ? { isError: Boolean(row.is_error) } : {}),
      createdAt: String(row.created_at),
    }));
  }

  clearSideChatMessages(sessionId: string): void {
    this.db.prepare("DELETE FROM side_chat_messages WHERE session_id = ?").run(sessionId);
  }

  updateSession(
    id: string,
    patch: Partial<
      Pick<
        SessionRecord,
        | "title"
        | "workingBranch"
        | "sandboxId"
        | "sandboxStatus"
        | "status"
        | "provider"
        | "modelId"
        | "thinkingLevel"
        | "durableConversationId"
        | "forkedAtEntryId"
      >
    >,
  ): SessionRecord | undefined {
    const current = this.getSession(id);
    if (!current) return undefined;
    const now = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE sessions SET
          title = ?,
          working_branch = ?,
          sandbox_id = ?,
          sandbox_status = ?,
          status = ?,
          provider = ?,
          model_id = ?,
          thinking_level = ?,
          durable_conversation_id = ?,
          forked_at_entry_id = ?,
          updated_at = ?
        WHERE id = ?`,
      )
      .run(
        patch.title ?? current.title,
        patch.workingBranch ?? current.workingBranch ?? null,
        patch.sandboxId ?? current.sandboxId ?? null,
        patch.sandboxStatus ?? current.sandboxStatus,
        patch.status ?? current.status,
        patch.provider ?? current.provider,
        patch.modelId ?? current.modelId,
        patch.thinkingLevel !== undefined ? patch.thinkingLevel ?? null : current.thinkingLevel ?? null,
        patch.durableConversationId !== undefined
          ? patch.durableConversationId ?? null
          : current.durableConversationId ?? null,
        patch.forkedAtEntryId !== undefined
          ? patch.forkedAtEntryId ?? null
          : current.forkedAtEntryId ?? null,
        now,
        id,
      );
    return this.getSession(id);
  }

  appendEvent(
    sessionId: string,
    kind: SessionEventKind,
    payload: Record<string, unknown>,
  ): SessionEventRecord {
    const seqRow = this.db
      .prepare("SELECT COALESCE(MAX(seq), 0) AS max_seq FROM session_events WHERE session_id = ?")
      .get(sessionId) as { max_seq: number };
    const seq = Number(seqRow.max_seq) + 1;
    const id = `evt_${crypto.randomBytes(6).toString("hex")}`;
    const createdAt = new Date().toISOString();

    this.db
      .prepare(
        "INSERT INTO session_events (id, session_id, seq, kind, payload, created_at) VALUES (?, ?, ?, ?, ?, ?)",
      )
      .run(id, sessionId, seq, kind, JSON.stringify(payload), createdAt);

    this.db.prepare("UPDATE sessions SET updated_at = ? WHERE id = ?").run(createdAt, sessionId);

    return { id, sessionId, seq, kind, payload, createdAt };
  }

  listEvents(sessionId: string, afterSeq = 0): SessionEventRecord[] {
    const rows = this.db
      .prepare(
        "SELECT * FROM session_events WHERE session_id = ? AND seq > ? ORDER BY seq ASC",
      )
      .all(sessionId, afterSeq) as Record<string, unknown>[];
    return rows.map((row) => ({
      id: String(row.id),
      sessionId: String(row.session_id),
      seq: Number(row.seq),
      kind: row.kind as SessionEventKind,
      payload: JSON.parse(String(row.payload)) as Record<string, unknown>,
      createdAt: String(row.created_at),
    }));
  }

  /**
   * Copy persisted timeline events from a parent session into a forked child session up to
   * (and including) `upToEntryId` (or all copyable events when omitted). Transient `status`
   * lifecycle banners are skipped so the child timeline starts cleanly at the fork point.
   */
  copyEventsForFork(
    parentSessionId: string,
    childSessionId: string,
    upToEntryId?: number,
  ): number {
    const events = this.listEvents(parentSessionId);
    if (events.length === 0) return 0;

    let cutoffIndex = events.length - 1;
    if (upToEntryId !== undefined && Number.isFinite(upToEntryId)) {
      let exactMatchIdx = -1;
      let lastLeqIdx = -1;
      for (let i = 0; i < events.length; i++) {
        const rawEntryId = events[i].payload?.entryId;
        const entryNum = typeof rawEntryId === "number" ? rawEntryId : Number(rawEntryId);
        if (Number.isFinite(entryNum)) {
          if (entryNum === upToEntryId) {
            exactMatchIdx = i;
          }
          if (entryNum <= upToEntryId) {
            lastLeqIdx = i;
          }
        }
      }
      if (exactMatchIdx >= 0) {
        cutoffIndex = exactMatchIdx;
      } else if (lastLeqIdx >= 0) {
        cutoffIndex = lastLeqIdx;
      } else {
        return 0;
      }
    }

    const skipKinds = new Set<SessionEventKind>([
      "status",
      "assistant_delta",
      "thinking_delta",
      "usage",
      "queue",
      "compaction_status",
    ]);

    const insertStmt = this.db.prepare(
      "INSERT INTO session_events (id, session_id, seq, kind, payload, created_at) VALUES (?, ?, ?, ?, ?, ?)",
    );
    let seq = 0;
    for (let i = 0; i <= cutoffIndex; i++) {
      const evt = events[i];
      if (skipKinds.has(evt.kind)) continue;
      seq += 1;
      const id = `evt_${crypto.randomBytes(6).toString("hex")}`;
      insertStmt.run(
        id,
        childSessionId,
        seq,
        evt.kind,
        JSON.stringify(evt.payload),
        evt.createdAt,
      );
    }
    return seq;
  }

  createSubagent(input: Omit<SubagentRecord, "id" | "createdAt" | "updatedAt">): SubagentRecord {
    const id = `sub_${crypto.randomBytes(5).toString("hex")}`;
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO subagents (id, session_id, role, prompt, conversation_id, status, summary, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.sessionId,
        input.role,
        input.prompt,
        input.conversationId,
        input.status,
        input.summary ?? null,
        now,
        now,
      );
    return { id, ...input, createdAt: now, updatedAt: now };
  }

  updateSubagent(
    id: string,
    patch: Partial<Pick<SubagentRecord, "status" | "summary">>,
  ): SubagentRecord | undefined {
    const row = this.db.prepare("SELECT * FROM subagents WHERE id = ?").get(id) as
      | Record<string, unknown>
      | undefined;
    if (!row) return undefined;
    const now = new Date().toISOString();
    const status = patch.status ?? (row.status as SubagentRecord["status"]);
    const summary = patch.summary ?? (row.summary ? String(row.summary) : undefined);
    this.db
      .prepare("UPDATE subagents SET status = ?, summary = ?, updated_at = ? WHERE id = ?")
      .run(status, summary ?? null, now, id);
    return {
      id: String(row.id),
      sessionId: String(row.session_id),
      role: String(row.role),
      prompt: String(row.prompt),
      conversationId: String(row.conversation_id),
      status,
      summary,
      createdAt: String(row.created_at),
      updatedAt: now,
    };
  }

  listSubagents(sessionId: string): SubagentRecord[] {
    const rows = this.db
      .prepare("SELECT * FROM subagents WHERE session_id = ? ORDER BY created_at ASC")
      .all(sessionId) as Record<string, unknown>[];
    return rows.map((row) => ({
      id: String(row.id),
      sessionId: String(row.session_id),
      role: String(row.role),
      prompt: String(row.prompt),
      conversationId: String(row.conversation_id),
      status: row.status as SubagentRecord["status"],
      summary: row.summary ? String(row.summary) : undefined,
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    }));
  }

  upsertArtifact(input: Omit<ArtifactRecord, "id" | "createdAt">): ArtifactRecord {
    const existing = this.db
      .prepare("SELECT id FROM artifacts WHERE session_id = ? AND path = ?")
      .get(input.sessionId, input.path) as { id: string } | undefined;
    const id = existing?.id ?? `art_${crypto.randomBytes(5).toString("hex")}`;
    const createdAt = new Date().toISOString();

    if (existing) {
      this.db
        .prepare(
          `UPDATE artifacts SET title = ?, mime_type = ?, size_bytes = ?, content_preview = ?, created_at = ?
           WHERE id = ?`,
        )
        .run(
          input.title,
          input.mimeType,
          input.sizeBytes,
          input.contentPreview ?? null,
          createdAt,
          id,
        );
    } else {
      this.db
        .prepare(
          `INSERT INTO artifacts (id, session_id, path, title, mime_type, size_bytes, content_preview, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          id,
          input.sessionId,
          input.path,
          input.title,
          input.mimeType,
          input.sizeBytes,
          input.contentPreview ?? null,
          createdAt,
        );
    }
    return { id, ...input, createdAt };
  }

  listArtifacts(sessionId: string): ArtifactRecord[] {
    const rows = this.db
      .prepare("SELECT * FROM artifacts WHERE session_id = ? ORDER BY created_at DESC")
      .all(sessionId) as Record<string, unknown>[];
    return rows.map((row) => ({
      id: String(row.id),
      sessionId: String(row.session_id),
      path: String(row.path),
      title: String(row.title),
      mimeType: String(row.mime_type),
      sizeBytes: Number(row.size_bytes),
      contentPreview: row.content_preview ? String(row.content_preview) : undefined,
      createdAt: String(row.created_at),
    }));
  }

  recordPullRequest(input: Omit<PullRequestRecord, "id" | "createdAt">): PullRequestRecord {
    const id = `pr_${crypto.randomBytes(5).toString("hex")}`;
    const createdAt = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO pull_requests (id, session_id, repo, pr_number, url, title, head_branch, base_branch, state, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.sessionId,
        input.repo,
        input.prNumber,
        input.url,
        input.title,
        input.headBranch,
        input.baseBranch,
        input.state,
        createdAt,
      );
    return { id, ...input, createdAt };
  }

  listPullRequests(sessionId: string): PullRequestRecord[] {
    const rows = this.db
      .prepare("SELECT * FROM pull_requests WHERE session_id = ? ORDER BY created_at DESC")
      .all(sessionId) as Record<string, unknown>[];
    return rows.map((row) => ({
      id: String(row.id),
      sessionId: String(row.session_id),
      repo: String(row.repo),
      prNumber: Number(row.pr_number),
      url: String(row.url),
      title: String(row.title),
      headBranch: String(row.head_branch),
      baseBranch: String(row.base_branch),
      state: row.state as PullRequestRecord["state"],
      createdAt: String(row.created_at),
    }));
  }

  upsertPreview(input: Omit<PreviewRecord, "id" | "createdAt">): PreviewRecord {
    const existing = this.db
      .prepare("SELECT id FROM previews WHERE session_id = ? AND port = ?")
      .get(input.sessionId, input.port) as { id: string } | undefined;
    const id = existing?.id ?? `prv_${crypto.randomBytes(5).toString("hex")}`;
    const createdAt = new Date().toISOString();
    if (existing) {
      this.db
        .prepare("UPDATE previews SET url = ?, label = ?, active = ?, created_at = ? WHERE id = ?")
        .run(input.url, input.label, input.active ? 1 : 0, createdAt, id);
    } else {
      this.db
        .prepare(
          "INSERT INTO previews (id, session_id, port, url, label, active, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
        )
        .run(id, input.sessionId, input.port, input.url, input.label, input.active ? 1 : 0, createdAt);
    }
    return { id, ...input, createdAt };
  }

  listPreviews(sessionId: string): PreviewRecord[] {
    const rows = this.db
      .prepare("SELECT * FROM previews WHERE session_id = ? ORDER BY created_at DESC")
      .all(sessionId) as Record<string, unknown>[];
    return rows.map((row) => ({
      id: String(row.id),
      sessionId: String(row.session_id),
      port: Number(row.port),
      url: String(row.url),
      label: String(row.label),
      active: Boolean(row.active),
      createdAt: String(row.created_at),
    }));
  }

  recordAuditLog(input: Omit<AuditLogRecord, "id" | "createdAt">): AuditLogRecord {
    const id = `aud_${crypto.randomBytes(5).toString("hex")}`;
    const createdAt = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO audit_logs (id, session_id, actor_id, action, target, allowed, reason, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.sessionId ?? null,
        input.actorId ?? null,
        input.action,
        input.target,
        input.allowed ? 1 : 0,
        input.reason ?? null,
        createdAt,
      );
    return { id, ...input, createdAt };
  }

  listAuditLogs(sessionId?: string, limit = 100): AuditLogRecord[] {
    const rows = sessionId
      ? (this.db
          .prepare(
            "SELECT * FROM audit_logs WHERE session_id = ? ORDER BY created_at DESC LIMIT ?",
          )
          .all(sessionId, limit) as Record<string, unknown>[])
      : (this.db
          .prepare("SELECT * FROM audit_logs ORDER BY created_at DESC LIMIT ?")
          .all(limit) as Record<string, unknown>[]);

    return rows.map((row) => ({
      id: String(row.id),
      sessionId: row.session_id ? String(row.session_id) : undefined,
      actorId: row.actor_id ? String(row.actor_id) : undefined,
      action: String(row.action),
      target: String(row.target),
      allowed: Boolean(row.allowed),
      reason: row.reason ? String(row.reason) : undefined,
      createdAt: String(row.created_at),
    }));
  }

  upsertTriggerBinding(input: {
    adapter: string;
    externalKey: string;
    sessionId: string;
    metadata?: Record<string, unknown>;
  }): void {
    const createdAt = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO trigger_bindings (adapter, external_key, session_id, metadata, created_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(adapter, external_key) DO UPDATE SET
           session_id = excluded.session_id,
           metadata = excluded.metadata`,
      )
      .run(
        input.adapter,
        input.externalKey,
        input.sessionId,
        JSON.stringify(input.metadata ?? {}),
        createdAt,
      );
  }

  getTriggerBindingByKey(
    adapter: string,
    externalKey: string,
  ): { adapter: string; externalKey: string; sessionId: string; metadata: Record<string, unknown>; createdAt: string } | undefined {
    const row = this.db
      .prepare("SELECT * FROM trigger_bindings WHERE adapter = ? AND external_key = ?")
      .get(adapter, externalKey) as Record<string, unknown> | undefined;
    if (!row) return undefined;
    return {
      adapter: String(row.adapter),
      externalKey: String(row.external_key),
      sessionId: String(row.session_id),
      metadata: JSON.parse(String(row.metadata)) as Record<string, unknown>,
      createdAt: String(row.created_at),
    };
  }

  getTriggerBindingBySession(
    adapter: string,
    sessionId: string,
  ): { adapter: string; externalKey: string; sessionId: string; metadata: Record<string, unknown>; createdAt: string } | undefined {
    const row = this.db
      .prepare("SELECT * FROM trigger_bindings WHERE adapter = ? AND session_id = ? LIMIT 1")
      .get(adapter, sessionId) as Record<string, unknown> | undefined;
    if (!row) return undefined;
    return {
      adapter: String(row.adapter),
      externalKey: String(row.external_key),
      sessionId: String(row.session_id),
      metadata: JSON.parse(String(row.metadata)) as Record<string, unknown>,
      createdAt: String(row.created_at),
    };
  }

  deleteTriggerBinding(adapter: string, externalKey: string): boolean {
    const res = this.db
      .prepare("DELETE FROM trigger_bindings WHERE adapter = ? AND external_key = ?")
      .run(adapter, externalKey);
    return Number(res.changes ?? 0) > 0;
  }

  private mapIdentityLink(row: Record<string, unknown>): ExternalIdentityLinkRecord {
    return {
      id: String(row.id),
      provider: String(row.provider),
      externalUserId: String(row.external_user_id),
      externalUserName: row.external_user_name ? String(row.external_user_name) : undefined,
      actorId: String(row.actor_id),
      actorName: String(row.actor_name),
      actorRole: String(row.actor_role) as ExternalIdentityLinkRecord["actorRole"],
      classifications: JSON.parse(String(row.classifications)) as string[],
      email: row.email ? String(row.email) : undefined,
      linkedAt: String(row.linked_at),
      updatedAt: String(row.updated_at),
    };
  }

  upsertIdentityLink(input: {
    provider: string;
    externalUserId: string;
    externalUserName?: string;
    actorId: string;
    actorName: string;
    actorRole: ExternalIdentityLinkRecord["actorRole"];
    classifications: string[];
    email?: string;
  }): ExternalIdentityLinkRecord {
    const existing = this.getIdentityLink(input.provider, input.externalUserId);
    const now = new Date().toISOString();
    const id = existing?.id ?? `lnk_${crypto.randomBytes(5).toString("hex")}`;
    const linkedAt = existing?.linkedAt ?? now;
    this.db
      .prepare(
        `INSERT INTO identity_links (
           id, provider, external_user_id, external_user_name,
           actor_id, actor_name, actor_role, classifications, email,
           linked_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(provider, external_user_id) DO UPDATE SET
           external_user_name = excluded.external_user_name,
           actor_id = excluded.actor_id,
           actor_name = excluded.actor_name,
           actor_role = excluded.actor_role,
           classifications = excluded.classifications,
           email = excluded.email,
           updated_at = excluded.updated_at`,
      )
      .run(
        id,
        input.provider,
        input.externalUserId,
        input.externalUserName ?? null,
        input.actorId,
        input.actorName,
        input.actorRole,
        JSON.stringify(input.classifications),
        input.email ?? null,
        linkedAt,
        now,
      );
    return {
      id,
      provider: input.provider,
      externalUserId: input.externalUserId,
      externalUserName: input.externalUserName,
      actorId: input.actorId,
      actorName: input.actorName,
      actorRole: input.actorRole,
      classifications: [...input.classifications],
      email: input.email,
      linkedAt,
      updatedAt: now,
    };
  }

  getIdentityLink(provider: string, externalUserId: string): ExternalIdentityLinkRecord | undefined {
    const row = this.db
      .prepare("SELECT * FROM identity_links WHERE provider = ? AND external_user_id = ?")
      .get(provider, externalUserId) as Record<string, unknown> | undefined;
    return row ? this.mapIdentityLink(row) : undefined;
  }

  listIdentityLinksByActor(actorId: string): ExternalIdentityLinkRecord[] {
    const rows = this.db
      .prepare("SELECT * FROM identity_links WHERE actor_id = ? ORDER BY updated_at DESC")
      .all(actorId) as Record<string, unknown>[];
    return rows.map((r) => this.mapIdentityLink(r));
  }

  private emptyUsageTotals(): UsageTotals {
    return {
      turns: 0,
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      reasoningTokens: 0,
      totalTokens: 0,
      costInput: 0,
      costOutput: 0,
      costCacheRead: 0,
      costCacheWrite: 0,
      costTotal: 0,
    };
  }

  private mapUsageTotalsRow(row?: Record<string, unknown>): UsageTotals {
    if (!row) return this.emptyUsageTotals();
    return {
      turns: Number(row.turns ?? 0),
      inputTokens: Number(row.input_tokens ?? 0),
      outputTokens: Number(row.output_tokens ?? 0),
      cacheReadTokens: Number(row.cache_read_tokens ?? 0),
      cacheWriteTokens: Number(row.cache_write_tokens ?? 0),
      reasoningTokens: Number(row.reasoning_tokens ?? 0),
      totalTokens: Number(row.total_tokens ?? 0),
      costInput: Number(row.cost_input ?? 0),
      costOutput: Number(row.cost_output ?? 0),
      costCacheRead: Number(row.cost_cache_read ?? 0),
      costCacheWrite: Number(row.cost_cache_write ?? 0),
      costTotal: Number(row.cost_total ?? 0),
    };
  }

  recordUsage(input: UsageRecordInput): boolean {
    const id = `usg_${crypto.randomBytes(6).toString("hex")}`;
    const createdAt = input.createdAt ?? new Date().toISOString();
    const res = this.db
      .prepare(
        `INSERT OR IGNORE INTO usage_records (
           id, session_id, actor_id, conversation_id, entry_id, source, subagent_role,
           provider, model_id,
           input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, reasoning_tokens, total_tokens,
           cost_input, cost_output, cost_cache_read, cost_cache_write, cost_total,
           created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.sessionId,
        input.actorId,
        input.conversationId,
        input.entryId,
        input.source,
        input.subagentRole ?? null,
        input.provider,
        input.modelId,
        Math.max(0, Math.round(input.inputTokens || 0)),
        Math.max(0, Math.round(input.outputTokens || 0)),
        Math.max(0, Math.round(input.cacheReadTokens || 0)),
        Math.max(0, Math.round(input.cacheWriteTokens || 0)),
        Math.max(0, Math.round(input.reasoningTokens || 0)),
        Math.max(0, Math.round(input.totalTokens || 0)),
        Number(input.costInput || 0),
        Number(input.costOutput || 0),
        Number(input.costCacheRead || 0),
        Number(input.costCacheWrite || 0),
        Number(input.costTotal || 0),
        createdAt,
      );
    return Number(res.changes ?? 0) > 0;
  }

  countSessionUsageRecords(sessionId: string): number {
    const row = this.db
      .prepare("SELECT COUNT(*) AS cnt FROM usage_records WHERE session_id = ?")
      .get(sessionId) as { cnt?: number } | undefined;
    return Number(row?.cnt ?? 0);
  }

  getSessionUsageSummary(
    sessionId: string,
    options?: { contextWindow?: number; defaultProvider?: string; defaultModelId?: string },
  ): SessionUsageSummary {
    const sumCols = `
      COUNT(*) AS turns,
      COALESCE(SUM(input_tokens), 0) AS input_tokens,
      COALESCE(SUM(output_tokens), 0) AS output_tokens,
      COALESCE(SUM(cache_read_tokens), 0) AS cache_read_tokens,
      COALESCE(SUM(cache_write_tokens), 0) AS cache_write_tokens,
      COALESCE(SUM(reasoning_tokens), 0) AS reasoning_tokens,
      COALESCE(SUM(total_tokens), 0) AS total_tokens,
      COALESCE(SUM(cost_input), 0) AS cost_input,
      COALESCE(SUM(cost_output), 0) AS cost_output,
      COALESCE(SUM(cost_cache_read), 0) AS cost_cache_read,
      COALESCE(SUM(cost_cache_write), 0) AS cost_cache_write,
      COALESCE(SUM(cost_total), 0) AS cost_total
    `;
    const totalRow = this.db
      .prepare(`SELECT ${sumCols} FROM usage_records WHERE session_id = ?`)
      .get(sessionId) as Record<string, unknown> | undefined;
    const mainRow = this.db
      .prepare(`SELECT ${sumCols} FROM usage_records WHERE session_id = ? AND source = 'main'`)
      .get(sessionId) as Record<string, unknown> | undefined;
    const subRow = this.db
      .prepare(`SELECT ${sumCols} FROM usage_records WHERE session_id = ? AND source = 'subagent'`)
      .get(sessionId) as Record<string, unknown> | undefined;

    const modelRows = this.db
      .prepare(
        `SELECT provider, model_id,
                COUNT(*) AS turns,
                COALESCE(SUM(total_tokens), 0) AS total_tokens,
                COALESCE(SUM(cost_total), 0) AS cost_total
         FROM usage_records
         WHERE session_id = ?
         GROUP BY provider, model_id
         ORDER BY cost_total DESC, total_tokens DESC`,
      )
      .all(sessionId) as Record<string, unknown>[];

    const byModel: ModelUsageBreakdown[] = modelRows.map((r) => ({
      provider: String(r.provider),
      modelId: String(r.model_id),
      turns: Number(r.turns ?? 0),
      totalTokens: Number(r.total_tokens ?? 0),
      costTotal: Number(r.cost_total ?? 0),
    }));

    const latestMainRow = this.db
      .prepare(
        `SELECT provider, model_id, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, total_tokens, created_at
         FROM usage_records
         WHERE session_id = ? AND source = 'main'
         ORDER BY created_at DESC, entry_id DESC
         LIMIT 1`,
      )
      .get(sessionId) as Record<string, unknown> | undefined;

    const latestCompactionRow = this.db
      .prepare(
        `SELECT payload, created_at
         FROM session_events
         WHERE session_id = ? AND kind = 'compaction'
         ORDER BY seq DESC
         LIMIT 1`,
      )
      .get(sessionId) as { payload?: string; created_at?: string } | undefined;

    const contextWindow =
      typeof options?.contextWindow === "number" && options.contextWindow > 0
        ? Math.round(options.contextWindow)
        : undefined;

    let compactionAfterTokens: number | undefined;
    const compactionCreatedAt = latestCompactionRow?.created_at;
    if (latestCompactionRow?.payload) {
      try {
        const parsed = JSON.parse(latestCompactionRow.payload) as {
          afterTokens?: unknown;
        };
        if (typeof parsed.afterTokens === "number" && Number.isFinite(parsed.afterTokens)) {
          compactionAfterTokens = Math.max(0, Math.round(parsed.afterTokens));
        }
      } catch {
        // ignore malformed payload
      }
    }

    const latestMainCreatedAt = latestMainRow?.created_at
      ? String(latestMainRow.created_at)
      : undefined;
    const compactionIsNewest =
      compactionAfterTokens !== undefined &&
      Boolean(compactionCreatedAt) &&
      (!latestMainCreatedAt || compactionCreatedAt! > latestMainCreatedAt);

    let context: SessionContextUsage | undefined;
    if (compactionIsNewest) {
      const usedTokens = compactionAfterTokens!;
      context = {
        usedTokens,
        inputTokens: usedTokens,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        outputTokens: 0,
        contextWindow,
        percentUsed:
          contextWindow && contextWindow > 0
            ? Math.round((usedTokens / contextWindow) * 1000) / 10
            : undefined,
        compacted: true,
        provider: latestMainRow
          ? String(latestMainRow.provider)
          : options?.defaultProvider ?? "",
        modelId: latestMainRow
          ? String(latestMainRow.model_id)
          : options?.defaultModelId ?? "",
      };
    } else if (latestMainRow) {
      const inputTokens = Number(latestMainRow.input_tokens ?? 0);
      const outputTokens = Number(latestMainRow.output_tokens ?? 0);
      const cacheReadTokens = Number(latestMainRow.cache_read_tokens ?? 0);
      const cacheWriteTokens = Number(latestMainRow.cache_write_tokens ?? 0);
      const summed = inputTokens + cacheReadTokens + cacheWriteTokens + outputTokens;
      const recordedTotal = Number(latestMainRow.total_tokens ?? 0);
      const usedTokens = summed > 0 ? summed : recordedTotal;
      context = {
        usedTokens,
        inputTokens,
        cacheReadTokens,
        cacheWriteTokens,
        outputTokens,
        contextWindow,
        percentUsed:
          contextWindow && contextWindow > 0
            ? Math.round((usedTokens / contextWindow) * 1000) / 10
            : undefined,
        provider: String(latestMainRow.provider),
        modelId: String(latestMainRow.model_id),
      };
    } else if (contextWindow && options?.defaultProvider && options?.defaultModelId) {
      context = {
        usedTokens: 0,
        inputTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        outputTokens: 0,
        contextWindow,
        percentUsed: 0,
        provider: options.defaultProvider,
        modelId: options.defaultModelId,
      };
    }

    return {
      ...this.mapUsageTotalsRow(totalRow),
      main: this.mapUsageTotalsRow(mainRow),
      subagents: this.mapUsageTotalsRow(subRow),
      byModel,
      ...(context ? { context } : {}),
    };
  }

  getUsageBySessionIds(sessionIds: string[]): Record<string, SessionUsageCompact> {
    if (sessionIds.length === 0) return {};
    const placeholders = sessionIds.map(() => "?").join(", ");
    const rows = this.db
      .prepare(
        `SELECT session_id,
                COUNT(*) AS turns,
                COALESCE(SUM(total_tokens), 0) AS total_tokens,
                COALESCE(SUM(cost_total), 0) AS cost_total
         FROM usage_records
         WHERE session_id IN (${placeholders})
         GROUP BY session_id`,
      )
      .all(...sessionIds) as Record<string, unknown>[];

    const result: Record<string, SessionUsageCompact> = {};
    for (const r of rows) {
      result[String(r.session_id)] = {
        turns: Number(r.turns ?? 0),
        totalTokens: Number(r.total_tokens ?? 0),
        costTotal: Number(r.cost_total ?? 0),
      };
    }
    return result;
  }

  getUsageAnalytics(visibleSessionIds: string[], days = 14): UsageAnalytics {
    const safeDays = Math.max(1, Math.min(90, Math.floor(days)));
    const todayKey = new Date().toISOString().slice(0, 10);

    // Pre-seed continuous date buckets so charts never skip zero-usage days
    const dailyMap = new Map<string, DailyUsagePoint>();
    const now = new Date();
    for (let i = safeDays - 1; i >= 0; i--) {
      const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - i));
      const key = d.toISOString().slice(0, 10);
      dailyMap.set(key, { date: key, turns: 0, totalTokens: 0, costTotal: 0 });
    }

    if (visibleSessionIds.length === 0) {
      return {
        days: safeDays,
        overall: this.emptyUsageTotals(),
        today: this.emptyUsageTotals(),
        daily: [...dailyMap.values()],
        byModel: [],
        topSessions: [],
      };
    }

    const placeholders = visibleSessionIds.map(() => "?").join(", ");
    const sumCols = `
      COUNT(*) AS turns,
      COALESCE(SUM(input_tokens), 0) AS input_tokens,
      COALESCE(SUM(output_tokens), 0) AS output_tokens,
      COALESCE(SUM(cache_read_tokens), 0) AS cache_read_tokens,
      COALESCE(SUM(cache_write_tokens), 0) AS cache_write_tokens,
      COALESCE(SUM(reasoning_tokens), 0) AS reasoning_tokens,
      COALESCE(SUM(total_tokens), 0) AS total_tokens,
      COALESCE(SUM(cost_input), 0) AS cost_input,
      COALESCE(SUM(cost_output), 0) AS cost_output,
      COALESCE(SUM(cost_cache_read), 0) AS cost_cache_read,
      COALESCE(SUM(cost_cache_write), 0) AS cost_cache_write,
      COALESCE(SUM(cost_total), 0) AS cost_total
    `;

    const overallRow = this.db
      .prepare(`SELECT ${sumCols} FROM usage_records WHERE session_id IN (${placeholders})`)
      .get(...visibleSessionIds) as Record<string, unknown> | undefined;

    const todayRow = this.db
      .prepare(
        `SELECT ${sumCols} FROM usage_records
         WHERE session_id IN (${placeholders}) AND substr(created_at, 1, 10) = ?`,
      )
      .get(...visibleSessionIds, todayKey) as Record<string, unknown> | undefined;

    const firstDate = [...dailyMap.keys()][0] ?? todayKey;
    const dailyRows = this.db
      .prepare(
        `SELECT substr(created_at, 1, 10) AS day,
                COUNT(*) AS turns,
                COALESCE(SUM(total_tokens), 0) AS total_tokens,
                COALESCE(SUM(cost_total), 0) AS cost_total
         FROM usage_records
         WHERE session_id IN (${placeholders}) AND substr(created_at, 1, 10) >= ?
         GROUP BY day
         ORDER BY day ASC`,
      )
      .all(...visibleSessionIds, firstDate) as Record<string, unknown>[];

    for (const r of dailyRows) {
      const key = String(r.day);
      const bucket = dailyMap.get(key);
      if (bucket) {
        bucket.turns = Number(r.turns ?? 0);
        bucket.totalTokens = Number(r.total_tokens ?? 0);
        bucket.costTotal = Number(r.cost_total ?? 0);
      }
    }

    const modelRows = this.db
      .prepare(
        `SELECT provider, model_id,
                COUNT(*) AS turns,
                COALESCE(SUM(total_tokens), 0) AS total_tokens,
                COALESCE(SUM(cost_total), 0) AS cost_total
         FROM usage_records
         WHERE session_id IN (${placeholders})
         GROUP BY provider, model_id
         ORDER BY cost_total DESC, total_tokens DESC`,
      )
      .all(...visibleSessionIds) as Record<string, unknown>[];

    const byModel: ModelUsageBreakdown[] = modelRows.map((r) => ({
      provider: String(r.provider),
      modelId: String(r.model_id),
      turns: Number(r.turns ?? 0),
      totalTokens: Number(r.total_tokens ?? 0),
      costTotal: Number(r.cost_total ?? 0),
    }));

    const topRows = this.db
      .prepare(
        `SELECT u.session_id, s.title, s.owner_name, s.classification, s.status, s.updated_at,
                COUNT(*) AS turns,
                COALESCE(SUM(u.total_tokens), 0) AS total_tokens,
                COALESCE(SUM(u.cost_total), 0) AS cost_total
         FROM usage_records u
         JOIN sessions s ON s.id = u.session_id
         WHERE u.session_id IN (${placeholders})
         GROUP BY u.session_id
         ORDER BY cost_total DESC, total_tokens DESC
         LIMIT 10`,
      )
      .all(...visibleSessionIds) as Record<string, unknown>[];

    const topSessions: TopSessionUsage[] = topRows.map((r) => ({
      sessionId: String(r.session_id),
      title: String(r.title),
      ownerName: String(r.owner_name),
      classification: String(r.classification),
      status: r.status as SessionStatus,
      turns: Number(r.turns ?? 0),
      totalTokens: Number(r.total_tokens ?? 0),
      costTotal: Number(r.cost_total ?? 0),
      updatedAt: String(r.updated_at),
    }));

    return {
      days: safeDays,
      overall: this.mapUsageTotalsRow(overallRow),
      today: this.mapUsageTotalsRow(todayRow),
      daily: [...dailyMap.values()],
      byModel,
      topSessions,
    };
  }

  deleteIdentityLinksByActor(actorId: string, provider?: string): number {
    const result = provider
      ? this.db
          .prepare("DELETE FROM identity_links WHERE actor_id = ? AND provider = ?")
          .run(actorId, provider)
      : this.db.prepare("DELETE FROM identity_links WHERE actor_id = ?").run(actorId);
    return Number(result.changes ?? 0);
  }

  private mapScheduledJob(row: Record<string, unknown>): ScheduledJobRecord {
    const rawRepo = row.repo ? String(row.repo).trim() : "";
    let ownerClassifications: string[] = [];
    try {
      const parsed = JSON.parse(String(row.owner_classifications ?? "[]"));
      if (Array.isArray(parsed)) ownerClassifications = parsed.map(String);
    } catch {
      ownerClassifications = [];
    }
    return {
      id: String(row.id),
      name: String(row.name),
      scheduleKind: row.schedule_kind === "once" ? "once" : "cron",
      cronExpr: String(row.cron_expr ?? ""),
      runAt: row.run_at ? String(row.run_at) : undefined,
      timezone: String(row.timezone || "Asia/Tokyo"),
      enabled: Boolean(row.enabled),
      targetMode: (row.target_mode === "optchat" ? "optchat" : "new_session") as ScheduledJobTargetMode,
      notifySlackDm: Boolean(row.notify_slack_dm),
      silentWhenNoAction: Boolean(row.silent_when_no_action),
      repo: rawRepo || undefined,
      baseBranch: String(row.base_branch || "main"),
      visibility: row.visibility === "personal" ? "personal" : "team",
      classification: String(row.classification),
      provider: row.provider ? String(row.provider) : undefined,
      modelId: row.model_id ? String(row.model_id) : undefined,
      slackChannelId: row.slack_channel_id ? String(row.slack_channel_id) : undefined,
      slackChannelName: row.slack_channel_name ? String(row.slack_channel_name) : undefined,
      prompt: String(row.prompt),
      ownerId: String(row.owner_id),
      ownerName: String(row.owner_name),
      ownerRole: (row.owner_role as ScheduledJobRecord["ownerRole"]) || "employee",
      ownerClassifications,
      lastRunAt: row.last_run_at ? String(row.last_run_at) : undefined,
      lastSessionId: row.last_session_id ? String(row.last_session_id) : undefined,
      lastStatus:
        row.last_status === "success" ||
        row.last_status === "failed" ||
        row.last_status === "skipped_silent"
          ? row.last_status
          : undefined,
      lastError: row.last_error ? String(row.last_error) : undefined,
      nextRunAt: row.next_run_at ? String(row.next_run_at) : undefined,
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    };
  }

  createScheduledJob(input: {
    name: string;
    scheduleKind?: ScheduledJobRecord["scheduleKind"];
    cronExpr: string;
    runAt?: string;
    timezone: string;
    enabled: boolean;
    targetMode?: ScheduledJobTargetMode;
    notifySlackDm?: boolean;
    silentWhenNoAction?: boolean;
    repo?: string;
    baseBranch: string;
    visibility: "personal" | "team";
    classification: string;
    provider?: string;
    modelId?: string;
    slackChannelId?: string;
    slackChannelName?: string;
    prompt: string;
    ownerId: string;
    ownerName: string;
    ownerRole: ScheduledJobRecord["ownerRole"];
    ownerClassifications: string[];
    nextRunAt?: string;
  }): ScheduledJobRecord {
    const id = `job_${crypto.randomBytes(6).toString("hex")}`;
    const now = new Date().toISOString();
    const targetMode: ScheduledJobTargetMode =
      input.targetMode === "optchat" ? "optchat" : "new_session";
    const scheduleKind: ScheduledJobRecord["scheduleKind"] =
      input.scheduleKind === "once" ? "once" : "cron";
    this.db
      .prepare(
        `INSERT INTO scheduled_jobs (
          id, name, schedule_kind, cron_expr, run_at, timezone, enabled, target_mode, notify_slack_dm, silent_when_no_action,
          repo, base_branch, visibility, classification,
          provider, model_id, slack_channel_id, slack_channel_name, prompt,
          owner_id, owner_name, owner_role, owner_classifications,
          next_run_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.name,
        scheduleKind,
        input.cronExpr,
        input.runAt ?? null,
        input.timezone,
        input.enabled ? 1 : 0,
        targetMode,
        input.notifySlackDm ? 1 : 0,
        input.silentWhenNoAction ? 1 : 0,
        input.repo?.trim() ?? "",
        input.baseBranch,
        input.visibility,
        input.classification,
        input.provider ?? null,
        input.modelId ?? null,
        input.slackChannelId?.trim() || null,
        input.slackChannelName?.trim() || null,
        input.prompt,
        input.ownerId,
        input.ownerName,
        input.ownerRole,
        JSON.stringify(input.ownerClassifications),
        input.nextRunAt ?? null,
        now,
        now,
      );
    return this.getScheduledJob(id)!;
  }

  getScheduledJob(id: string): ScheduledJobRecord | undefined {
    const row = this.db.prepare("SELECT * FROM scheduled_jobs WHERE id = ?").get(id) as
      | Record<string, unknown>
      | undefined;
    return row ? this.mapScheduledJob(row) : undefined;
  }

  listScheduledJobs(): ScheduledJobRecord[] {
    const rows = this.db
      .prepare("SELECT * FROM scheduled_jobs ORDER BY created_at DESC")
      .all() as Record<string, unknown>[];
    return rows.map((r) => this.mapScheduledJob(r));
  }

  updateScheduledJob(
    id: string,
    patch: Partial<{
      name: string;
      scheduleKind: ScheduledJobRecord["scheduleKind"];
      cronExpr: string;
      runAt: string | null;
      timezone: string;
      enabled: boolean;
      targetMode: ScheduledJobTargetMode;
      notifySlackDm: boolean;
      silentWhenNoAction: boolean;
      repo: string | null;
      baseBranch: string;
      visibility: "personal" | "team";
      classification: string;
      provider: string | null;
      modelId: string | null;
      slackChannelId: string | null;
      slackChannelName: string | null;
      prompt: string;
      lastRunAt: string | null;
      lastSessionId: string | null;
      lastStatus: "success" | "failed" | "skipped_silent" | null;
      lastError: string | null;
      nextRunAt: string | null;
    }>,
  ): ScheduledJobRecord | undefined {
    const sets: string[] = [];
    const values: (string | number | null)[] = [];
    const push = (col: string, val: string | number | null) => {
      sets.push(`${col} = ?`);
      values.push(val);
    };
    if (patch.name !== undefined) push("name", patch.name);
    if (patch.scheduleKind !== undefined) push("schedule_kind", patch.scheduleKind);
    if (patch.cronExpr !== undefined) push("cron_expr", patch.cronExpr);
    if (patch.runAt !== undefined) push("run_at", patch.runAt);
    if (patch.timezone !== undefined) push("timezone", patch.timezone);
    if (patch.enabled !== undefined) push("enabled", patch.enabled ? 1 : 0);
    if (patch.targetMode !== undefined) push("target_mode", patch.targetMode);
    if (patch.notifySlackDm !== undefined) push("notify_slack_dm", patch.notifySlackDm ? 1 : 0);
    if (patch.silentWhenNoAction !== undefined) {
      push("silent_when_no_action", patch.silentWhenNoAction ? 1 : 0);
    }
    if (patch.repo !== undefined) push("repo", patch.repo?.trim() ?? "");
    if (patch.baseBranch !== undefined) push("base_branch", patch.baseBranch);
    if (patch.visibility !== undefined) push("visibility", patch.visibility);
    if (patch.classification !== undefined) push("classification", patch.classification);
    if (patch.provider !== undefined) push("provider", patch.provider);
    if (patch.modelId !== undefined) push("model_id", patch.modelId);
    if (patch.slackChannelId !== undefined) push("slack_channel_id", patch.slackChannelId);
    if (patch.slackChannelName !== undefined) push("slack_channel_name", patch.slackChannelName);
    if (patch.prompt !== undefined) push("prompt", patch.prompt);
    if (patch.lastRunAt !== undefined) push("last_run_at", patch.lastRunAt);
    if (patch.lastSessionId !== undefined) push("last_session_id", patch.lastSessionId);
    if (patch.lastStatus !== undefined) push("last_status", patch.lastStatus);
    if (patch.lastError !== undefined) push("last_error", patch.lastError);
    if (patch.nextRunAt !== undefined) push("next_run_at", patch.nextRunAt);
    if (sets.length === 0) return this.getScheduledJob(id);

    push("updated_at", new Date().toISOString());
    values.push(id);
    this.db.prepare(`UPDATE scheduled_jobs SET ${sets.join(", ")} WHERE id = ?`).run(...values);
    return this.getScheduledJob(id);
  }

  deleteScheduledJob(id: string): boolean {
    const result = this.db.prepare("DELETE FROM scheduled_jobs WHERE id = ?").run(id);
    return Number(result.changes ?? 0) > 0;
  }

  recordScheduledJobRun(input: {
    jobId: string;
    sessionId?: string;
    trigger: "schedule" | "manual";
    status: ScheduledJobRunRecord["status"];
    error?: string;
  }): ScheduledJobRunRecord {
    const id = `jrun_${crypto.randomBytes(6).toString("hex")}`;
    const createdAt = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO scheduled_job_runs (id, job_id, session_id, trigger, status, error, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.jobId,
        input.sessionId ?? null,
        input.trigger,
        input.status,
        input.error ?? null,
        createdAt,
      );
    return {
      id,
      jobId: input.jobId,
      sessionId: input.sessionId,
      trigger: input.trigger,
      status: input.status,
      error: input.error,
      createdAt,
    };
  }

  updateScheduledJobRun(
    runId: string,
    patch: { status?: ScheduledJobRunRecord["status"]; error?: string | null },
  ): void {
    const sets: string[] = [];
    const vals: (string | null)[] = [];
    if (patch.status !== undefined) {
      sets.push("status = ?");
      vals.push(patch.status);
    }
    if (patch.error !== undefined) {
      sets.push("error = ?");
      vals.push(patch.error);
    }
    if (sets.length === 0) return;
    vals.push(runId);
    this.db.prepare(`UPDATE scheduled_job_runs SET ${sets.join(", ")} WHERE id = ?`).run(...vals);
  }

  listScheduledJobRuns(jobId: string, limit = 10): ScheduledJobRunRecord[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM scheduled_job_runs
         WHERE job_id = ?
         ORDER BY created_at DESC
         LIMIT ?`,
      )
      .all(jobId, limit) as Record<string, unknown>[];
    return rows.map((r) => ({
      id: String(r.id),
      jobId: String(r.job_id),
      sessionId: r.session_id ? String(r.session_id) : undefined,
      trigger: r.trigger === "manual" ? "manual" : "schedule",
      status:
        r.status === "failed"
          ? "failed"
          : r.status === "skipped_silent"
            ? "skipped_silent"
            : r.status === "completed"
              ? "completed"
              : "started",
      error: r.error ? String(r.error) : undefined,
      createdAt: String(r.created_at),
    }));
  }

  private parseEventPayload(raw: unknown): Record<string, unknown> {
    if (typeof raw !== "string") return {};
    try {
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
    } catch {
      return {};
    }
  }

  private clipText(text: string, maxLen: number): string {
    const clean = redactProxyTokens(text).trim();
    if (clean.length <= maxLen) return clean;
    return `${clean.slice(0, Math.max(0, maxLen - 1)).trimEnd()}…`;
  }

  /**
   * Build compact operational summaries (turn counts, tool error counts, PRs, previews)
   * for a caller-authorized list of sessions (used by Outer Loop retrospective tools).
   */
  summarizeSessionsForHistory(sessions: SessionRecord[]): SessionHistorySummary[] {
    if (sessions.length === 0) return [];
    const ids = sessions.map((s) => s.id);
    const placeholders = ids.map(() => "?").join(", ");

    const statsById = new Map<
      string,
      {
        userMessageCount: number;
        assistantMessageCount: number;
        toolCallCount: number;
        toolErrorCount: number;
        compactionCount: number;
        firstUserPrompt?: string;
        lastAssistantPreview?: string;
      }
    >();
    for (const id of ids) {
      statsById.set(id, {
        userMessageCount: 0,
        assistantMessageCount: 0,
        toolCallCount: 0,
        toolErrorCount: 0,
        compactionCount: 0,
      });
    }

    const eventRows = this.db
      .prepare(
        `SELECT session_id, kind, payload
         FROM session_events
         WHERE session_id IN (${placeholders})
           AND kind IN ('user', 'assistant', 'tool_end', 'compaction')
         ORDER BY session_id ASC, seq ASC`,
      )
      .all(...ids) as Array<{ session_id: string; kind: string; payload: string }>;

    for (const row of eventRows) {
      const st = statsById.get(row.session_id);
      if (!st) continue;
      const payload = this.parseEventPayload(row.payload);
      if (row.kind === "user") {
        st.userMessageCount += 1;
        if (!st.firstUserPrompt && typeof payload.text === "string" && payload.text.trim()) {
          st.firstUserPrompt = this.clipText(payload.text.replace(/\s+/g, " "), 240);
        }
      } else if (row.kind === "assistant") {
        st.assistantMessageCount += 1;
        if (typeof payload.text === "string" && payload.text.trim()) {
          st.lastAssistantPreview = this.clipText(payload.text.replace(/\s+/g, " "), 240);
        }
      } else if (row.kind === "tool_end") {
        st.toolCallCount += 1;
        if (payload.isError === true) {
          st.toolErrorCount += 1;
        }
      } else if (row.kind === "compaction") {
        st.compactionCount += 1;
      }
    }

    const prsById = new Map<string, Array<{ prNumber: number; title: string; url: string; state: string }>>();
    const prRows = this.db
      .prepare(
        `SELECT session_id, pr_number, title, url, state
         FROM pull_requests
         WHERE session_id IN (${placeholders})
         ORDER BY created_at DESC`,
      )
      .all(...ids) as Array<{
      session_id: string;
      pr_number: number;
      title: string;
      url: string;
      state: string;
    }>;
    for (const r of prRows) {
      const list = prsById.get(r.session_id) ?? [];
      list.push({
        prNumber: Number(r.pr_number),
        title: String(r.title),
        url: String(r.url),
        state: String(r.state),
      });
      prsById.set(r.session_id, list);
    }

    const artifactCountById = new Map<string, number>();
    const artRows = this.db
      .prepare(
        `SELECT session_id, COUNT(*) AS cnt
         FROM artifacts
         WHERE session_id IN (${placeholders})
         GROUP BY session_id`,
      )
      .all(...ids) as Array<{ session_id: string; cnt: number }>;
    for (const r of artRows) {
      artifactCountById.set(r.session_id, Number(r.cnt ?? 0));
    }

    return sessions.map((s) => {
      const st = statsById.get(s.id)!;
      const prs = prsById.get(s.id) ?? [];
      return {
        id: s.id,
        title: s.title,
        repo: s.repo ?? "",
        baseBranch: s.baseBranch,
        workingBranch: s.workingBranch,
        visibility: s.visibility,
        classification: s.classification,
        ownerName: s.ownerName,
        status: s.status,
        createdAt: s.createdAt,
        updatedAt: s.updatedAt,
        userMessageCount: st.userMessageCount,
        assistantMessageCount: st.assistantMessageCount,
        toolCallCount: st.toolCallCount,
        toolErrorCount: st.toolErrorCount,
        compactionCount: st.compactionCount,
        prCount: prs.length,
        artifactCount: artifactCountById.get(s.id) ?? 0,
        firstUserPrompt: st.firstUserPrompt,
        lastAssistantPreview: st.lastAssistantPreview,
        pullRequests: prs,
      };
    });
  }

  /**
   * Read a compact, proxy-redacted chronological transcript of a session for Outer Loop analysis.
   * Skips streaming deltas and status noise; supports pagination and error-focused filtering.
   */
  getSessionTranscript(
    sessionId: string,
    options?: {
      includeToolOutputs?: boolean;
      onlyErrors?: boolean;
      offset?: number;
      limit?: number;
    },
  ): SessionTranscriptResult | undefined {
    const session = this.getSession(sessionId);
    if (!session) return undefined;

    const [summary] = this.summarizeSessionsForHistory([session]);
    const includeToolOutputs = Boolean(options?.includeToolOutputs);
    const onlyErrors = Boolean(options?.onlyErrors);
    const offset = Math.max(0, Math.floor(options?.offset ?? 0));
    const limit = Math.min(150, Math.max(1, Math.floor(options?.limit ?? 60)));

    const rows = this.db
      .prepare(
        `SELECT seq, kind, payload, created_at
         FROM session_events
         WHERE session_id = ?
           AND kind IN ('user', 'assistant', 'tool_end', 'compaction', 'fork', 'error', 'subagent_end', 'pr')
         ORDER BY seq ASC`,
      )
      .all(sessionId) as Array<{
      seq: number;
      kind: SessionEventKind;
      payload: string;
      created_at: string;
    }>;

    const entries: SessionTranscriptEntry[] = [];
    for (const row of rows) {
      const payload = this.parseEventPayload(row.payload);

      if (row.kind === "user") {
        const text = typeof payload.text === "string" ? this.clipText(payload.text, 3000) : "";
        if (!text) continue;
        entries.push({
          seq: Number(row.seq),
          kind: "user",
          createdAt: String(row.created_at),
          text,
        });
      } else if (row.kind === "assistant") {
        if (onlyErrors) continue;
        const text = typeof payload.text === "string" ? this.clipText(payload.text, 3000) : "";
        const toolCalls = Array.isArray(payload.toolCalls) ? payload.toolCalls : [];
        if (!text && toolCalls.length === 0) continue;
        const callNames = toolCalls
          .map((c) => (c && typeof c === "object" && "name" in c ? String((c as { name: unknown }).name) : ""))
          .filter(Boolean);
        entries.push({
          seq: Number(row.seq),
          kind: "assistant",
          createdAt: String(row.created_at),
          text: text || (callNames.length > 0 ? `(called tools: ${callNames.join(", ")})` : undefined),
        });
      } else if (row.kind === "tool_end") {
        const isError = payload.isError === true;
        if (onlyErrors && !isError) continue;
        const toolName = typeof payload.name === "string" ? payload.name : "tool";
        const toolSummary =
          typeof payload.summary === "string" && payload.summary.trim()
            ? this.clipText(payload.summary, 200)
            : undefined;
        const rawOutput = typeof payload.output === "string" ? payload.output : "";
        let text: string | undefined;
        if (includeToolOutputs && rawOutput) {
          text = this.clipText(rawOutput, 900);
        } else if (isError && rawOutput) {
          text = this.clipText(rawOutput, 450);
        }
        entries.push({
          seq: Number(row.seq),
          kind: "tool_end",
          createdAt: String(row.created_at),
          toolName,
          toolSummary,
          isError,
          text,
        });
      } else if (row.kind === "compaction") {
        const summaryText =
          typeof payload.summary === "string" ? this.clipText(payload.summary, 2500) : "";
        entries.push({
          seq: Number(row.seq),
          kind: "compaction",
          createdAt: String(row.created_at),
          reason: typeof payload.reason === "string" ? payload.reason : undefined,
          text: summaryText || undefined,
        });
      } else if (row.kind === "fork") {
        if (onlyErrors) continue;
        const parentSessionId =
          typeof payload.parentSessionId === "string" ? payload.parentSessionId : "";
        const parentTitle =
          typeof payload.parentTitle === "string" ? payload.parentTitle : "";
        const atEntryId =
          payload.atEntryId !== undefined ? ` (entry #${String(payload.atEntryId)})` : "";
        entries.push({
          seq: Number(row.seq),
          kind: "fork",
          createdAt: String(row.created_at),
          text: `Forked from ${parentTitle || parentSessionId}${atEntryId}`.trim(),
        });
      } else if (row.kind === "error") {
        const message =
          typeof payload.message === "string" ? this.clipText(payload.message, 1000) : "Unknown error";
        entries.push({
          seq: Number(row.seq),
          kind: "error",
          createdAt: String(row.created_at),
          isError: true,
          text: message,
        });
      } else if (row.kind === "subagent_end") {
        if (onlyErrors) continue;
        const sub =
          payload.subagent && typeof payload.subagent === "object"
            ? (payload.subagent as Record<string, unknown>)
            : {};
        const subSummary =
          typeof sub.summary === "string" ? this.clipText(sub.summary, 1200) : undefined;
        entries.push({
          seq: Number(row.seq),
          kind: "subagent_end",
          createdAt: String(row.created_at),
          subagentRole: typeof sub.role === "string" ? sub.role : undefined,
          isError: sub.status === "failed",
          text: subSummary,
        });
      } else if (row.kind === "pr") {
        if (onlyErrors) continue;
        const pr =
          payload.pr && typeof payload.pr === "object"
            ? (payload.pr as Record<string, unknown>)
            : {};
        const prTitle = typeof pr.title === "string" ? pr.title : "";
        const prUrl = typeof pr.url === "string" ? pr.url : "";
        const prNum = pr.prNumber !== undefined ? `#${pr.prNumber}` : "";
        entries.push({
          seq: Number(row.seq),
          kind: "pr",
          createdAt: String(row.created_at),
          text: [prNum, prTitle, prUrl].filter(Boolean).join(" ").trim() || undefined,
        });
      }
    }

    const page = entries.slice(offset, offset + limit);
    const artifacts = this.listArtifacts(sessionId).map((a) => ({
      path: a.path,
      title: a.title,
      mimeType: a.mimeType,
    }));

    return {
      session: summary!,
      totalEvents: entries.length,
      returnedEvents: page.length,
      offset,
      hasMore: offset + page.length < entries.length,
      entries: page,
      artifacts,
    };
  }

  /**
   * Search across caller-authorized sessions (titles, user/assistant messages, tool errors,
   * compaction summaries, and errors). All terms in whitespace-separated `query` must match
   * case-insensitively within a title or event text.
   */
  searchSessionHistory(
    allowedSessions: SessionRecord[],
    params: { query: string; onlyErrors?: boolean; limit?: number },
  ): SessionSearchHit[] {
    const rawQuery = params.query.trim();
    if (!rawQuery || allowedSessions.length === 0) return [];

    const terms = rawQuery
      .toLowerCase()
      .split(/\s+/)
      .map((t) => t.trim())
      .filter(Boolean);
    if (terms.length === 0) return [];

    const limit = Math.min(50, Math.max(1, Math.floor(params.limit ?? 20)));
    const onlyErrors = Boolean(params.onlyErrors);
    const sessionById = new Map(allowedSessions.map((s) => [s.id, s]));
    const ids = allowedSessions.map((s) => s.id);
    const placeholders = ids.map(() => "?").join(", ");

    const matchesAllTerms = (haystack: string): boolean => {
      const lower = haystack.toLowerCase();
      return terms.every((t) => lower.includes(t));
    };

    const buildSnippet = (raw: string): string => {
      const clean = redactProxyTokens(raw).replace(/\s+/g, " ").trim();
      if (clean.length <= 220) return clean;
      const lower = clean.toLowerCase();
      let firstIdx = -1;
      for (const term of terms) {
        const idx = lower.indexOf(term);
        if (idx >= 0 && (firstIdx === -1 || idx < firstIdx)) {
          firstIdx = idx;
        }
      }
      if (firstIdx < 0) return this.clipText(clean, 220);
      const start = Math.max(0, firstIdx - 70);
      const end = Math.min(clean.length, start + 220);
      const prefix = start > 0 ? "…" : "";
      const suffix = end < clean.length ? "…" : "";
      return `${prefix}${clean.slice(start, end).trim()}${suffix}`;
    };

    const hits: SessionSearchHit[] = [];

    // 1. Match session titles / repo slugs first (unless onlyErrors)
    if (!onlyErrors) {
      for (const s of allowedSessions) {
        if (hits.length >= limit) break;
        const repoStr = s.repo ?? "";
        const target = `${s.title} ${repoStr}`;
        if (matchesAllTerms(target)) {
          hits.push({
            sessionId: s.id,
            sessionTitle: s.title,
            repo: repoStr,
            status: s.status,
            visibility: s.visibility,
            classification: s.classification,
            ownerName: s.ownerName,
            updatedAt: s.updatedAt,
            matchType: "title",
            snippet: buildSnippet(repoStr ? `${s.title} (${repoStr})` : s.title),
          });
        }
      }
    }

    if (hits.length >= limit) return hits;

    // 2. Pre-filter event rows in SQLite with LIKE on the first term, then verify all terms on extracted text
    const escapeLike = (s: string) => s.replace(/[\\%_]/g, "\\$&");
    const likePattern = `%${escapeLike(terms[0])}%`;
    const candidateRows = this.db
      .prepare(
        `SELECT session_id, seq, kind, payload, created_at
         FROM session_events
         WHERE session_id IN (${placeholders})
           AND kind IN ('user', 'assistant', 'tool_end', 'compaction', 'error', 'subagent_end')
           AND LOWER(payload) LIKE ? ESCAPE '\\'
         ORDER BY created_at DESC, seq DESC
         LIMIT 500`,
      )
      .all(...ids, likePattern) as Array<{
      session_id: string;
      seq: number;
      kind: SessionEventKind;
      payload: string;
      created_at: string;
    }>;

    // Cap hits per session so one noisy session doesn't crowd out other matching sessions
    const perSessionHits = new Map<string, number>();

    for (const row of candidateRows) {
      if (hits.length >= limit) break;
      const session = sessionById.get(row.session_id);
      if (!session) continue;
      if ((perSessionHits.get(session.id) ?? 0) >= 3) continue;

      const payload = this.parseEventPayload(row.payload);
      let text = "";
      if (row.kind === "user" || row.kind === "assistant") {
        if (onlyErrors) continue;
        text = typeof payload.text === "string" ? payload.text : "";
      } else if (row.kind === "compaction") {
        if (onlyErrors) continue;
        text = typeof payload.summary === "string" ? payload.summary : "";
      } else if (row.kind === "error") {
        text = typeof payload.message === "string" ? payload.message : "";
      } else if (row.kind === "tool_end") {
        if (onlyErrors && payload.isError !== true) continue;
        const name = typeof payload.name === "string" ? payload.name : "";
        const summary = typeof payload.summary === "string" ? payload.summary : "";
        const output = typeof payload.output === "string" ? payload.output : "";
        text = [name, summary, output].filter(Boolean).join(" — ");
      } else if (row.kind === "subagent_end") {
        if (onlyErrors) continue;
        const sub =
          payload.subagent && typeof payload.subagent === "object"
            ? (payload.subagent as Record<string, unknown>)
            : {};
        text = typeof sub.summary === "string" ? sub.summary : "";
      }

      if (!text) continue;
      const cleanText = redactProxyTokens(text);
      if (!matchesAllTerms(cleanText)) continue;

      perSessionHits.set(session.id, (perSessionHits.get(session.id) ?? 0) + 1);
      hits.push({
        sessionId: session.id,
        sessionTitle: session.title,
        repo: session.repo ?? "",
        status: session.status,
        visibility: session.visibility,
        classification: session.classification,
        ownerName: session.ownerName,
        updatedAt: session.updatedAt,
        matchType: "event",
        eventSeq: Number(row.seq),
        eventKind: row.kind,
        eventCreatedAt: String(row.created_at),
        snippet: buildSnippet(cleanText),
      });
    }

    return hits;
  }
}
