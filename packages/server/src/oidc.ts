import crypto from "node:crypto";
import {
  mapOidcClaimsToActor,
  signToken,
  verifySignedToken,
  type Actor,
  type OidcClaimsMappingConfig,
} from "@kovin/core";
import { createRemoteJWKSet, jwtVerify } from "jose";

export const KOVIN_OIDC_FLOW_COOKIE = "kovin_oidc_flow";

export interface OidcDiscoveryDocument {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  jwks_uri: string;
  userinfo_endpoint?: string;
  end_session_endpoint?: string;
}

interface OidcFlowState {
  state: string;
  nonce: string;
  codeVerifier: string;
  returnTo: string;
  exp: number;
}

export interface KovinOidcClientOptions {
  issuerUrl: string;
  clientId: string;
  clientSecret?: string;
  callbackUrl: string;
  scopes: string[];
  sessionSecret: string;
  providerLabel: string;
  claimsMapping: OidcClaimsMappingConfig;
}

export function sanitizeReturnTo(raw?: string): string {
  if (!raw) return "/";
  const trimmed = raw.trim();
  if (!trimmed.startsWith("/") || trimmed.startsWith("//") || trimmed.includes("\\")) {
    return "/";
  }
  return trimmed;
}

/**
 * Standard OpenID Connect (OIDC) Relying Party client supporting Okta, Keycloak,
 * Google Workspace, Auth0, and Microsoft Entra ID.
 *
 * Implements:
 * - OIDC Discovery (`/.well-known/openid-configuration`)
 * - Authorization Code flow with PKCE (S256), `state`, and `nonce`
 * - Cryptographic ID Token verification via remote JWKS (`jose`)
 * - Optional UserInfo fallback for `groups` / `email` claims
 */
export class KovinOidcClient {
  readonly providerLabel: string;
  private readonly options: KovinOidcClientOptions;
  private discoveryCache?: { doc: OidcDiscoveryDocument; fetchedAt: number };
  private jwksCache?: ReturnType<typeof createRemoteJWKSet>;

  constructor(options: KovinOidcClientOptions) {
    this.options = options;
    this.providerLabel = options.providerLabel;
  }

  async getDiscovery(): Promise<OidcDiscoveryDocument> {
    if (this.discoveryCache && Date.now() - this.discoveryCache.fetchedAt < 10 * 60_000) {
      return this.discoveryCache.doc;
    }
    const base = this.options.issuerUrl.replace(/\/$/, "");
    const url = `${base}/.well-known/openid-configuration`;
    const res = await fetch(url);
    if (!res.ok) {
      throw new Error(`Failed to fetch OIDC discovery from ${url} (HTTP ${res.status})`);
    }
    const doc = (await res.json()) as OidcDiscoveryDocument;
    if (!doc.authorization_endpoint || !doc.token_endpoint || !doc.jwks_uri || !doc.issuer) {
      throw new Error(`Incomplete OIDC discovery document at ${url}`);
    }
    this.discoveryCache = { doc, fetchedAt: Date.now() };
    this.jwksCache = createRemoteJWKSet(new URL(doc.jwks_uri));
    return doc;
  }

  async createLoginRedirect(returnTo?: string): Promise<{
    redirectUrl: string;
    flowCookieValue: string;
  }> {
    const discovery = await this.getDiscovery();
    const state = crypto.randomBytes(24).toString("base64url");
    const nonce = crypto.randomBytes(24).toString("base64url");
    const codeVerifier = crypto.randomBytes(32).toString("base64url");
    const codeChallenge = crypto
      .createHash("sha256")
      .update(codeVerifier)
      .digest("base64url");

    const flowState: OidcFlowState = {
      state,
      nonce,
      codeVerifier,
      returnTo: sanitizeReturnTo(returnTo),
      exp: Date.now() + 10 * 60_000,
    };

    const flowCookieValue = signToken(flowState, this.options.sessionSecret);
    const authUrl = new URL(discovery.authorization_endpoint);
    authUrl.searchParams.set("response_type", "code");
    authUrl.searchParams.set("client_id", this.options.clientId);
    authUrl.searchParams.set("redirect_uri", this.options.callbackUrl);
    authUrl.searchParams.set("scope", this.options.scopes.join(" "));
    authUrl.searchParams.set("state", state);
    authUrl.searchParams.set("nonce", nonce);
    authUrl.searchParams.set("code_challenge", codeChallenge);
    authUrl.searchParams.set("code_challenge_method", "S256");

    return {
      redirectUrl: authUrl.toString(),
      flowCookieValue,
    };
  }

  async handleCallback(input: {
    code: string;
    state: string;
    flowCookieValue?: string;
  }): Promise<{
    actor: Actor;
    email?: string;
    idToken: string;
    returnTo: string;
  }> {
    if (!input.flowCookieValue) {
      throw new Error("Missing OIDC login state cookie");
    }
    const flow = verifySignedToken<OidcFlowState>(
      input.flowCookieValue,
      this.options.sessionSecret,
    );
    if (!flow || Date.now() > flow.exp) {
      throw new Error("Invalid or expired OIDC login state");
    }
    if (flow.state !== input.state) {
      throw new Error("OIDC state mismatch (possible CSRF)");
    }

    const discovery = await this.getDiscovery();
    const body = new URLSearchParams({
      grant_type: "authorization_code",
      code: input.code,
      redirect_uri: this.options.callbackUrl,
      client_id: this.options.clientId,
      code_verifier: flow.codeVerifier,
    });
    if (this.options.clientSecret) {
      body.set("client_secret", this.options.clientSecret);
    }

    const tokenRes = await fetch(discovery.token_endpoint, {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        accept: "application/json",
      },
      body: body.toString(),
    });
    if (!tokenRes.ok) {
      const errText = await tokenRes.text();
      throw new Error(`OIDC token exchange failed (HTTP ${tokenRes.status}): ${errText}`);
    }

    const tokenJson = (await tokenRes.json()) as {
      id_token?: string;
      access_token?: string;
    };
    if (!tokenJson.id_token) {
      throw new Error("OIDC token response did not include id_token");
    }

    const jwks = this.jwksCache ?? createRemoteJWKSet(new URL(discovery.jwks_uri));
    const { payload } = await jwtVerify(tokenJson.id_token, jwks, {
      issuer: discovery.issuer,
      audience: this.options.clientId,
    });

    if (payload.nonce !== flow.nonce) {
      throw new Error("OIDC nonce mismatch");
    }

    let mergedClaims: Record<string, unknown> = { ...payload };

    // Fetch UserInfo if groups or email were omitted from the ID Token
    const needsGroups = mergedClaims[this.options.claimsMapping.groupsClaim] === undefined;
    const needsEmail = typeof mergedClaims.email !== "string";
    if ((needsGroups || needsEmail) && tokenJson.access_token && discovery.userinfo_endpoint) {
      try {
        const uiRes = await fetch(discovery.userinfo_endpoint, {
          headers: { authorization: `Bearer ${tokenJson.access_token}` },
        });
        if (uiRes.ok) {
          const uiClaims = (await uiRes.json()) as Record<string, unknown>;
          mergedClaims = { ...uiClaims, ...mergedClaims };
          if (mergedClaims[this.options.claimsMapping.groupsClaim] === undefined) {
            mergedClaims[this.options.claimsMapping.groupsClaim] =
              uiClaims[this.options.claimsMapping.groupsClaim];
          }
          if (!mergedClaims.email && uiClaims.email) {
            mergedClaims.email = uiClaims.email;
          }
        }
      } catch {
        // Keep verified ID Token claims if UserInfo fails
      }
    }

    const { actor, email } = mapOidcClaimsToActor(mergedClaims, this.options.claimsMapping);
    return {
      actor,
      email,
      idToken: tokenJson.id_token,
      returnTo: flow.returnTo,
    };
  }

  async buildLogoutUrl(input: {
    postLogoutRedirectUri: string;
    idTokenHint?: string;
  }): Promise<string | undefined> {
    try {
      const discovery = await this.getDiscovery();
      if (!discovery.end_session_endpoint) return undefined;
      const url = new URL(discovery.end_session_endpoint);
      url.searchParams.set("post_logout_redirect_uri", input.postLogoutRedirectUri);
      url.searchParams.set("client_id", this.options.clientId);
      if (input.idTokenHint) {
        url.searchParams.set("id_token_hint", input.idTokenHint);
      }
      return url.toString();
    } catch {
      return undefined;
    }
  }
}
