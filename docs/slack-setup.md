# Slack 連携（Socket Mode）セットアップ手順

Socket Mode を使うため、ngrok や公開サーバーなしでローカル PC の `kovin` をそのまま Slack に繋げます。

## 1. Slack App を Manifest から 30 秒で作成
1. [Slack API: Your Apps](https://api.slack.com/apps) を開き **Create New App** → **From an app manifest** を選択。
2. 導入先の Slack ワークスペース（個人用の無料ワークスペースでも可）を選ぶ。
3. [slack-app-manifest.yaml](../slack-app-manifest.yaml) の中身をそのまま貼り付けて **Create**。

## 2. トークンを 2 つ取得して `.env` に保存
1. **App-Level Token (`xapp-...`)**:
   - 左メニュー **Basic Information** → **App-Level Tokens** → **Generate Token and Scopes**
   - Token Name に `kovin-socket`、Scope に **`connections:write`** を追加して Generate → `xapp-...` をコピー。
2. **Bot User OAuth Token (`xoxb-...`)**:
   - 左メニュー **Install App** → **Install to Workspace** → 許可後、`xoxb-...` をコピー。
3. リポジトリ直下に `.env` を作成（`.env.example` 参照）：
   ```dotenv
   GITHUB_TOKEN=github_pat_...
   SLACK_BOT_TOKEN=xoxb-...
   SLACK_APP_TOKEN=xapp-...
   ```

## 3. 起動して試す
```bash
pnpm cli server
```
起動ログに `Slack Trigger : connected (Socket Mode)` と出れば接続完了です！

## 4. 実メンバー属性による情報区分判定（チャンネル名には依存しません）
チャンネル内のメンバー全員（Bot 除く）と Slack Connect 状態を調べ、**1 人でも外部・パートナー条件に該当する人がいれば自動で `パートナー可` に制限**します：

- **Slack Connect 外部共有** (`is_ext_shared`) → `パートナー可`
- **Slack ゲスト／外部ユーザー** (`is_restricted` / `is_ultra_restricted` / `is_stranger`) → `パートナー可`
- **社員メールドメイン外**（`kovin.config.yaml` の `slack.employeeEmailDomains: ["my-company.com"]` 設定時。要 `users:read.email` スコープ）→ `パートナー可`
- **明示的パートナーユーザー ID**（`slack.partnerUserIds: ["U..."]` — 無料 Slack でゲストを作れない場合でも、サブアカウント 1 つをここに入れるだけで、その人が参加しているチャンネルだけ自動で `パートナー可` になる挙動をそのまま検証できます）
- **DM** → `個人 (personal)` セッション（Web UI では本人のみ閲覧可）

## 5. スクリーンショットの送受信（Slack 添付画像入力 & スレッド投稿）
Bot Token Scopes に **`files:write`**（スクショ投稿）と **`files:read`**（ユーザーが Slack に貼ったスクショ画像の読み込み）を含めておくと（[slack-app-manifest.yaml](../slack-app-manifest.yaml) に記載済み）、Slack での画像付き指示と結果スクショの自動投稿が両方動きます。既存の Slack App に後から追加した場合は **OAuth & Permissions → Bot Token Scopes** で追加したあとに **Reinstall to Workspace** を実行してください。

## 6. SSO (OIDC) モード時の初回アカウント連携
`auth.provider: "oidc"` のときは `slack.requireAccountLink: "auto"` により自動で **Slack ↔ SSO 初回アカウント連携** が有効になります。
- 未連携の Slack ユーザーが `@kovin`（または DM）を送ると、セッションを作らずに 10 分有効のワンタイム連携リンクを返します。
- ブラウザで SSO ログイン＋確認ボタンを押すと連携が完了し、保留していた最初の指示がそのまま開始されます。
- Web UI ヘッダの `Slack: <ユーザー名> [解除]` からいつでも連携解除して別アカウント（`alice` / `bob`）へ付け替えテストできます。
