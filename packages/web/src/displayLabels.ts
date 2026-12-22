import type { ProviderSummary } from "./types.ts";

const TOOL_LABELS_JA: Record<string, string> = {
  read_file: "ファイルを確認",
  write_file: "ファイルを作成",
  edit_file: "ファイルを編集",
  list_files: "ファイル一覧を確認",
  bash: "コマンドを実行",
  web_search: "Web を検索",
  web_fetch: "Web ページを確認",
  load_skill: "手順を読み込み",
  optchat_search: "過去の記憶を検索",
  optchat_zoom: "過去のやり取りを参照",
  manage_my_routines: "定期チェック・リマインダーを更新",
  manage_personal_memory: "パーソナル記憶を更新",
  manage_my_tasks: "タスクボードを更新",
  delegate_background_task: "バックグラウンド作業を委譲",
  list_past_sessions: "過去のセッション一覧を確認",
  search_past_sessions: "過去のセッションを検索",
  read_session_transcript: "過去のセッションを参照",
  write_artifact: "成果物を保存",
  expose_preview: "プレビューを公開",
  capture_screenshot: "画面を撮影",
  upload_github_attachment: "画像をアップロード",
  spawn_subagent: "調査を分担",
  render_ui: "カードを表示",
};

/**
 * Convert an internal tool name (e.g. `optchat_zoom`, `mcp__notion__search`) into a clean Japanese label.
 */
export function formatToolLabelJa(rawName?: string): string {
  const name = (rawName ?? "").trim();
  if (!name) return "ツールを実行";
  if (TOOL_LABELS_JA[name]) return TOOL_LABELS_JA[name];
  if (name.startsWith("mcp__")) {
    const parts = name.split("__");
    const server = parts[1];
    return server ? `外部ツール (${server})` : "外部ツールを実行";
  }
  return name;
}

/**
 * Clean up internal parameters or raw IDs in tool summaries before showing them to end users.
 */
export function formatToolSummaryJa(rawName?: string, rawSummary?: string): string {
  const summary = (rawSummary ?? "").trim();
  if (!summary) return "";
  if (rawName === "optchat_zoom") {
    return /^#\d+(-\d+)?$/.test(summary) ? "" : summary;
  }
  if (rawName === "read_session_transcript") {
    return "";
  }
  if (rawName === "manage_my_routines") {
    return summary
      .replace(/^list\b:?\s*/i, "一覧を確認")
      .replace(/^create:\s*/i, "登録: ")
      .replace(/^update:\s*/i, "更新: ")
      .replace(/^delete:\s*/i, "削除: ")
      .replace(/\bjob_[a-f0-9]+\b/gi, "")
      .trim();
  }
  if (rawName === "manage_personal_memory") {
    return summary
      .replace(/^list\b:?\s*/i, "一覧を確認")
      .replace(/^upsert:\s*/i, "記録: ")
      .replace(/^delete:\s*/i, "削除: ")
      .replace(/\bmem_[a-f0-9]+\b/gi, "")
      .trim();
  }
  if (rawName === "manage_my_tasks") {
    return summary
      .replace(/^list\b:?\s*/i, "一覧を確認")
      .replace(/^upsert:\s*/i, "更新: ")
      .replace(/^delete:\s*/i, "削除: ")
      .replace(/\btsk_[a-f0-9]+\b/gi, "")
      .trim();
  }
  if (rawName === "delegate_background_task") {
    return summary
      .replace(/^list\b:?\s*/i, "一覧を確認")
      .replace(/^start:\s*/i, "開始: ")
      .replace(/^status:?\s*/i, "状況を確認 ")
      .replace(/\bses_[a-f0-9]+\b/gi, "")
      .trim();
  }
  return summary
    .replace(/\s*\((read-only|write|errors-only[^)]*|offset=\d+[^)]*)\)/gi, "")
    .replace(/\bref:\s*references\//gi, "")
    .trim();
}

const AUDIT_ACTION_LABELS_JA: Record<string, string> = {
  "proxy.git_force_push": "保護ブランチへの強制プッシュ",
  "proxy.git_push": "リポジトリへのプッシュ",
  "proxy.git_clone": "リポジトリの取得",
  "proxy.github_api": "GitHub 操作",
  "proxy.connect": "外部サイトへの通信",
  "web.fetch": "Web ページの閲覧",
  "web.search": "Web 検索",
  "mcp.call": "外部連携ツールの呼び出し",
  "session.create": "セッション作成",
  "session.view": "セッション閲覧",
  "session.manage": "セッション管理",
  "session.fork": "セッション分岐",
  "session.history_read": "過去セッションの参照",
  "schedule.create": "ルーティン作成",
  "schedule.update": "ルーティン更新",
  "schedule.run": "ルーティン実行",
  "schedule.slack_post": "Slack 投稿",
  "schedule.slack_guard": "Slack チャンネル制限",
  "personal_memory.upsert": "パーソナル記憶の更新",
  "personal_memory.delete": "パーソナル記憶の削除",
  "personal_task.upsert": "タスクボードの更新",
  "personal_task.delete": "タスクボードの削除",
  "delegation.start": "バックグラウンド作業を開始",
  "delegation.complete": "バックグラウンド作業を完了",
  "delegation.fail": "バックグラウンド作業でエラー",
  "auth.oidc_login": "ログイン",
  "auth.slack_link": "Slack 連携",
};

export function formatAuditActionJa(rawAction?: string): string {
  const action = (rawAction ?? "").trim();
  if (!action) return "操作";
  return AUDIT_ACTION_LABELS_JA[action] ?? "操作";
}

export function formatModelDisplayName(
  providers: ProviderSummary[] | undefined,
  providerId?: string,
  modelId?: string,
): string {
  const cleanModel = (modelId ?? "").trim();
  if (!cleanModel) return "";
  if (providers && providers.length > 0) {
    const provider = providerId
      ? providers.find((p) => p.id === providerId)
      : undefined;
    const matchedInProvider = provider?.models.find((m) => m.id === cleanModel);
    if (matchedInProvider?.name) return matchedInProvider.name;
    for (const p of providers) {
      const m = p.models.find((item) => item.id === cleanModel);
      if (m?.name) return m.name;
    }
  }
  return cleanModel;
}
