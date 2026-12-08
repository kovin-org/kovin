# kovin 設計書（V1）

Ubie の内製クラウドエージェント基盤 **Remoco** とコーディングエージェント **Uvin** を参考に、個人開発での実用と社内導入に向けた本番アーキテクチャの練習を両立させる TypeScript クラウドコーディングエージェント基盤です。

## アーキテクチャ概要

1. **ホスト側 Control Plane (`@kovin/server` + `@kovin/harness`)**
   - `@earendil-works/pi-durable` により、セッション・サブエージェント・タスク状態を SQLite に永続化し、プロセス再起動後も継続実行可能。
   - `@earendil-works/pi-ai` によりマルチプロバイダ対応（個人利用デフォルトは OpenAI Codex OAuth、社内本番想定で API キー切替可能）。
2. **ゼロクレデンシャル隔離サンドボックス (`@kovin/sandbox-docker` + `@kovin/proxy`)**
   - `SandboxProvider` 抽象化の下、V1 は Docker コンテナ＋セッション専用ボリュームで稼働。
   - コンテナ内には GitHub トークンや LLM API キーを一切置かず、すべての外部通信をホスト側プロキシに集約。
   - **GitHub リバースプロキシ**（MITM 証明書不要）：`owner/repo` 許可チェック、`main`/`master` 直 push & force push の機械的ブロック、区分別 PAT 注入、`POST /pulls` の自動 Attribution 追跡。
   - **Allowlist `CONNECT` プロキシ**：`registry.npmjs.org` / `pypi.org` 等の明示的許可ドメインのみ HTTPS トンネル許可（それ以外は全遮断）。
   - **Preview リバースプロキシ**：`expose_preview` ツールでサンドボックス内 dev server を安全にホストブラウザへ公開。
3. **スキル・思想層 (`@kovin/skills`)**
   - Agent Skills 互換フォーマットの `playbooks/`（作業手順）＋ `principles/`（判断基準・ガードレール）。
   - 対象リポジトリ内の `AGENTS.md` / `.kovin/` を自動マージする二層構造。
4. **権限・情報区分モデル (`@kovin/core`)**
   - `personal`（本人のみ閲覧可・個人トークン） vs `team`（リアルタイム共有・区分別サービスアカウントトークン）。
   - `AuthProvider` 抽象化＋ローカル検証用 `DevPersonaAuthProvider`（UI ヘッダから自分 / 正社員 / パートナーを切り替え、セッション閲覧とプロキシの push 制限を即実証可能）。
5. **入口 (`@kovin/web`, `@kovin/cli`, `TriggerAdapter`)**
   - V1 は Hono（API + SSE）＋ Vite / React / Tailwind（Remoco 風 3 ペイン UI）＋最小 CLI。
   - `TriggerAdapter` 抽象化により V1.5 で Slack（Socket Mode）や GitHub Webhook を追加可能。
