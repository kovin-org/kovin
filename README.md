# kovin

個人開発で実用しつつ、社内導入に向けた本番アーキテクチャを練習するための **TypeScript クラウドコーディングエージェント基盤** です（Ubie の内製クラウドエージェント基盤 **Remoco** とコーディングエージェント **Uvin** をモデルに設計）。

![kovin V1 Architecture](docs/architecture.png)

## 主な特徴

- **ホスト側 Control Plane（`@earendil-works/pi-durable`）**:
  - セッション・サブエージェント・タスク状態を SQLite に永続化し、プロセス再起動後も継続実行可能。
  - `@earendil-works/pi-ai` によるマルチプロバイダ対応（個人用デフォルトは **OpenAI Codex OAuth**、社内本番想定で Anthropic / OpenAI / Gemini API キーへ設定切替可）。
- **ゼロクレデンシャル隔離サンドボックス（`@kovin/sandbox-docker` + `@kovin/proxy`）**:
  - `SandboxProvider` 抽象化の下、Docker コンテナ＋セッション専用ボリュームで作業。コンテナ内に GitHub トークンや LLM API キーを一切置かない。
  - **GitHub リバースプロキシ（MITM 証明書不要）**: 許可 `owner/repo` 検証、`git-receive-pack` pkt-line 解析による `main`/`master` 直 push & force push ブロック、区分別 PAT 注入、`POST /pulls` 自動 PR Attribution。
  - **Allowlist `CONNECT` プロキシ**: パッケージレジストリ（`registry.npmjs.org`, `pypi.org` 等）のみトンネル許可し、未許可ドメインやメタデータ IP（`169.254.169.254` 等）を遮断。
  - **Preview リバースプロキシ**: `expose_preview` ツールでサンドボックス内 dev server を安全にホストブラウザへ公開。
- **スキル・思想層（`@kovin/skills`）**:
  - Agent Skills 互換フォーマットの `playbooks/`（`feature`, `bugfix`, `research`, `review`）＋ `principles/`（`prove-it-works`, `laziness-protocol`, `security-boundaries`）。
  - 対象リポジトリの `AGENTS.md` / `.kovin/` を自動マージ。
- **権限・情報区分モデル（`@kovin/core`）**:
  - `personal`（本人のみ閲覧・個人権限） vs `team`（リアルタイム共有・情報区分に応じた権限）＋ `AuthProvider` 抽象化。
  - Web UI ヘッダの **Dev ロール切替（Me / Employee / Partner）** で、閲覧制限・プロキシ制限を 1 人環境で即実証可能。

## パッケージ構成

| パッケージ | 役割 |
|---|---|
| `packages/core` | 共通型、YAML 設定ローダー、`PolicyEngine`、`AuthProvider`、`GitHubCredentialProvider`、`TriggerAdapter`、`node:sqlite` 永続層 |
| `packages/kovin-skills` | `pstack` 形式の Playbooks / Principles 集とリポジトリマージローダー |
| `packages/proxy` | ゼロクレデンシャル Outbound Proxy（GitHub リバースプロキシ + Allowlist `CONNECT`）& Preview Proxy |
| `packages/sandbox-docker` | Docker `SandboxProvider` 実装（専用ボリューム・アイドル停止/再開）& テスト用 Mock Provider |
| `packages/harness` | `@earendil-works/pi-durable` + `@earendil-works/pi-ai` 統合、OAuth 永続ストア、サンドボックス委譲ツール 8 種、永続サブエージェント |
| `packages/server` | Hono Control Plane（REST API + SSE + Proxy 統合 + Web 静的配信） |
| `packages/web` | Vite + React + Tailwind（Remoco 風 3 ペイン UI） |
| `packages/cli` | `kovin` CLI（`server`, `login`, `providers`, `skills`, `sessions`） |

## クイックスタート

### 1. 依存インストール・ビルド・テスト

```bash
pnpm install
pnpm build
pnpm test
```

### 2. 設定ファイルと認証の用意

```bash
cp kovin.config.example.yaml kovin.config.yaml
```

- **OpenAI サブスク（ChatGPT Plus / Pro）でログインする場合**:
  ```bash
  pnpm cli login openai-codex
  ```
- **API キーで使う場合**:
  `OPENAI_API_KEY` / `ANTHROPIC_API_KEY` / `GEMINI_API_KEY` を環境変数に設定し、`kovin.config.yaml` の `llm.defaultProvider` / `defaultModel` を変更します。
- **GitHub Fine-grained PAT の設定（ホスト側プロキシのみが参照）**:
  `.env.example` を `.env`（または `.env.local`、どちらも gitignore 済み）にコピーして PAT を記載すると、`kovin` 起動時に自動読み込みされます（優先順位: シェル環境変数 ＞ `.env.local` ＞ `.env`）。
  ```bash
  cp .env.example .env
  # .env に GITHUB_TOKEN=github_pat_... または KOVIN_GITHUB_PAT_* を記載
  ```

### 3. サンドボックス Docker イメージのビルド

```bash
docker build -t kovin-sandbox:base docker/sandbox-base
# 任意: Playwright ブラウザ自動検証用拡張イメージ
docker build -t kovin-sandbox:browser docker/sandbox-browser
```

### 4. Control Plane & Web UI 起動

```bash
# Docker サンドボックスモード
pnpm cli server

# Docker デーモン無しで UI / Policy / pi-durable の動作を試す場合
pnpm cli server --mock
```

ブラウザで `http://127.0.0.1:4310` を開くと Remoco 風 3 ペイン UI が立ち上がります。右上の「権限ロール切替」から `Me (Admin)` / `Employee (正社員)` / `Partner (業務委託)` を切り替えて、`personal` / `team` セッションと情報区分による権限制御をそのまま検証できます。

詳しくは [docs/design.md](docs/design.md) を参照してください。
