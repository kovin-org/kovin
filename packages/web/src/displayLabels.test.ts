import { describe, expect, it } from "vitest";
import {
  formatAuditActionJa,
  formatModelDisplayName,
  formatToolLabelJa,
  formatToolSummaryJa,
} from "./displayLabels.ts";

describe("displayLabels helpers (ユーザー向け日本語表示整形)", () => {
  it("maps internal tool names and MCP qualified names to readable Japanese labels", () => {
    expect(formatToolLabelJa("manage_my_routines")).toBe("定期チェック・リマインダーを更新");
    expect(formatToolLabelJa("manage_personal_memory")).toBe("パーソナル記憶を更新");
    expect(formatToolLabelJa("manage_my_tasks")).toBe("タスクボードを更新");
    expect(formatToolLabelJa("delegate_background_task")).toBe("バックグラウンド作業を委譲");
    expect(formatToolLabelJa("optchat_zoom")).toBe("過去のやり取りを参照");
    expect(formatToolLabelJa("bash")).toBe("コマンドを実行");
    expect(formatToolLabelJa("mcp__notion__search_pages")).toBe("外部ツール (notion)");
  });

  it("strips internal IDs, seq ranges, and read-only markers from tool summaries", () => {
    expect(formatToolSummaryJa("optchat_zoom", "#0-3")).toBe("");
    expect(formatToolSummaryJa("read_session_transcript", "ses_abc12345 (offset=0)")).toBe("");
    expect(formatToolSummaryJa("manage_my_routines", "create: 朝のチェック job_12ab34cd")).toBe(
      "登録: 朝のチェック",
    );
    expect(formatToolSummaryJa("manage_personal_memory", "upsert: 回答スタイル mem_12ab34cd")).toBe(
      "記録: 回答スタイル",
    );
    expect(formatToolSummaryJa("manage_personal_memory", "delete: PR #142 mem_deadbeef")).toBe(
      "削除: PR #142",
    );
    expect(formatToolSummaryJa("manage_my_tasks", "upsert: [重要] CI修正 tsk_12ab34cd56")).toBe(
      "更新: [重要] CI修正",
    );
    expect(formatToolSummaryJa("manage_my_tasks", "delete: 古い作業 tsk_deadbeef00")).toBe(
      "削除: 古い作業",
    );
    expect(formatToolSummaryJa("delegate_background_task", "start: ログイン修正")).toBe(
      "開始: ログイン修正",
    );
    expect(formatToolSummaryJa("delegate_background_task", "status: ses_12ab34cd56ef")).toBe(
      "状況を確認",
    );
    expect(formatToolSummaryJa("read_file", "src/app.ts (read-only)")).toBe("src/app.ts");
    expect(formatToolSummaryJa("load_skill", "bugfix ref: references/checklist.md")).toBe(
      "bugfix checklist.md",
    );
  });

  it("formats audit actions and prefers human-readable model display names", () => {
    expect(formatAuditActionJa("proxy.git_force_push")).toBe("保護ブランチへの強制プッシュ");
    expect(formatAuditActionJa("unknown.custom")).toBe("操作");
    expect(
      formatModelDisplayName(
        [
          {
            id: "openai-codex",
            name: "OpenAI",
            configured: true,
            supportsOAuth: true,
            supportsApiKey: false,
            models: [{ id: "gpt-6.3", name: "GPT-6.3" }],
          },
        ],
        "openai-codex",
        "gpt-6.3",
      ),
    ).toBe("GPT-6.3");
  });
});
