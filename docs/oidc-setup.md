# OIDC / SSO 認証セットアップ（ローカル Keycloak 練習 & Okta 本番）

`kovin` は標準 OpenID Connect（PKCE S256 + `state` / `nonce` + JWKS 電子署名検証 + 署名付き `HttpOnly` Cookie）に対応しています。

---

## パターン A: ローカル Keycloak で今すぐ試す（アカウント登録不要・1 分）

リポジトリに、**正社員アカウント（`alice`）** と **パートナーアカウント（`bob`）** を事前設定済みの Keycloak 環境を同梱しています。

### 1. ローカル Keycloak を起動
```bash
docker compose -f docker/oidc-keycloak/compose.yaml up -d
```
※初回起動は 10〜20 秒ほどかかります。`http://127.0.0.1:8088/realms/kovin/.well-known/openid-configuration` が開けば準備完了です。

### 2. `.env` にクライアント情報を追記
```dotenv
OIDC_CLIENT_ID=kovin-web
OIDC_CLIENT_SECRET=kovin-local-secret
```

### 3. `kovin.config.yaml` の `auth` を `oidc` に切り替え
```yaml
auth:
  provider: "oidc"
  oidc:
    issuerUrl: "http://127.0.0.1:8088/realms/kovin"
    callbackUrl: "http://127.0.0.1:4310/auth/callback"
    groupsClaim: "groups"
    employeeGroups: ["kovin-employees"]
    providerLabel: "Keycloak SSO"
```

### 4. サーバーを再起動してログイン体験を確認
```bash
pnpm cli server
```
`http://127.0.0.1:4310` を開くと「Keycloak SSO でログイン」画面が出ます。

| ユーザー名 | パスワード | 所属グループ | `kovin` での判定 |
|---|---|---|---|
| `alice` | `alice` | `kovin-employees` | **正社員限定**（`kovin-org/*` OK） |
| `bob` | `bob` | なし | **パートナー可**（正社員セッションの直 URL を開くと **403**） |

- `alice` で正社員セッションを作成 → URL をコピー → ログアウト → `bob` で再ログインして同じ URL を開くと、**本物の SSO 認証＋403 閲覧拒否**をそのまま確認できます。
- 練習用ロール切替モードに戻したいときは、`kovin.config.yaml` の `auth.provider` を `"dev-persona"` に戻して再起動するだけです。

---

## パターン B: 社内本番の Okta に繋ぐとき

コード変更はゼロで、設定の差し替えだけで移行できます。

1. **Okta 管理画面** → Applications → Create App Integration → **OIDC - OpenID Connect** → **Web Application**
   - Sign-in redirect URIs: `https://<your-kovin-host>/auth/callback`
   - Sign-out redirect URIs: `https://<your-kovin-host>/`
   - Sign On タブ → OpenID Connect ID Token → Groups claim filter を設定し、`groups` クレームに社員グループ（例：`kovin-employees`）を含める。
2. `.env` に Okta の `OIDC_CLIENT_ID` / `OIDC_CLIENT_SECRET` とランダムな `KOVIN_SESSION_SECRET` を設定。
3. `kovin.config.yaml` の `auth.oidc` を更新：
   ```yaml
   auth:
     provider: "oidc"
     oidc:
       issuerUrl: "https://<your-org>.okta.com/oauth2/default"
       callbackUrl: "https://<your-kovin-host>/auth/callback"
       scopes: ["openid", "profile", "email", "groups"]
       groupsClaim: "groups"
       employeeGroups: ["kovin-employees"]
       providerLabel: "Okta SSO"
   ```
