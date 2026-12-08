import crypto from "node:crypto";
import type { Actor, AuthProvider } from "./types.js";

/**
 * Local practice AuthProvider that lets the user switch between configured personas
 * (e.g., Me/Admin, Employee, Partner) via `x-kovin-actor` header or `?actor=` query param.
 * In production/SSO mode, swap to `OidcSessionAuthProvider`.
 */
export class DevPersonaAuthProvider implements AuthProvider {
  readonly name = "dev-persona";
  private readonly personas: Map<string, Actor>;
  private readonly defaultActor: Actor;

  constructor(personas: Actor[]) {
    if (personas.length === 0) {
      throw new Error("DevPersonaAuthProvider requires at least one persona");
    }
    this.personas = new Map(personas.map((p) => [p.id, p]));
    this.defaultActor = personas[0];
  }

  async listActors(): Promise<Actor[]> {
    return [...this.personas.values()];
  }

  async getActorById(id: string): Promise<Actor | undefined> {
    return this.personas.get(id);
  }

  async resolveActor(input: {
    headers: Record<string, string | undefined>;
    query?: Record<string, string | undefined>;
  }): Promise<Actor | undefined> {
    const headerActor =
      input.headers["x-kovin-actor"] ??
      input.headers["X-Kovin-Actor"] ??
      input.query?.actor;

    if (!headerActor) {
      return this.defaultActor;
    }

    return this.personas.get(headerActor);
  }
}

export const KOVIN_SESSION_COOKIE_NAME = "kovin_session";

export interface SignedSessionPayload {
  actor: Actor;
  email?: string;
  idTokenHint?: string;
  iat: number;
  exp: number;
}

export function parseCookieHeader(cookieHeader?: string): Record<string, string> {
  const out: Record<string, string> = {};
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(";")) {
    const eq = part.indexOf("=");
    if (eq <= 0) continue;
    const key = part.slice(0, eq).trim();
    const val = part.slice(eq + 1).trim();
    if (key) {
      try {
        out[key] = decodeURIComponent(val);
      } catch {
        out[key] = val;
      }
    }
  }
  return out;
}

/**
 * Create an HMAC-SHA256 signed compact token (base64url(payload).base64url(sig)).
 * Tamper-proof on the browser side; verified strictly with constant-time comparison.
 */
export function signToken(payload: object, secret: string): string {
  const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const sig = crypto.createHmac("sha256", secret).update(encoded).digest("base64url");
  return `${encoded}.${sig}`;
}

export function verifySignedToken<T>(token: string, secret: string): T | undefined {
  const dot = token.indexOf(".");
  if (dot <= 0) return undefined;
  const encoded = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  if (!encoded || !sig) return undefined;

  const expected = crypto.createHmac("sha256", secret).update(encoded).digest("base64url");
  const a = Buffer.from(sig, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return undefined;
  }

  try {
    return JSON.parse(Buffer.from(encoded, "base64url").toString("utf8")) as T;
  } catch {
    return undefined;
  }
}

export interface OidcClaimsMappingConfig {
  groupsClaim: string;
  employeeGroups: string[];
  employeeEmailDomains: string[];
  adminEmails: string[];
  employeeClassification: string;
  partnerClassification: string;
}

/**
 * Map verified OIDC ID Token / UserInfo claims to a kovin Actor.
 * Never trusts client headers; derives role & classifications strictly from IdP-signed claims.
 */
export function mapOidcClaimsToActor(
  claims: Record<string, unknown>,
  config: OidcClaimsMappingConfig,
): { actor: Actor; email?: string } {
  const sub = String(claims.sub ?? "").trim();
  if (!sub) {
    throw new Error("OIDC token missing required 'sub' claim");
  }

  const email =
    typeof claims.email === "string" && claims.email.trim()
      ? claims.email.trim().toLowerCase()
      : undefined;
  const displayName =
    (typeof claims.name === "string" && claims.name.trim()) ||
    (typeof claims.preferred_username === "string" && claims.preferred_username.trim()) ||
    email ||
    sub;

  const rawGroups = claims[config.groupsClaim];
  const normalizedGroups = new Set<string>();
  if (Array.isArray(rawGroups)) {
    for (const g of rawGroups) {
      if (typeof g === "string" && g.trim()) {
        // Strip optional leading "/" (Keycloak Full Group Path) and normalize case
        normalizedGroups.add(g.trim().replace(/^\/+/, "").toLowerCase());
      }
    }
  }

  const employeeGroupMatch = config.employeeGroups.some((target) =>
    normalizedGroups.has(target.trim().replace(/^\/+/, "").toLowerCase()),
  );

  const emailDomain = email && email.includes("@") ? email.split("@").pop() ?? "" : "";
  const employeeDomainMatch =
    config.employeeEmailDomains.length > 0 &&
    Boolean(emailDomain) &&
    config.employeeEmailDomains
      .map((d) => d.trim().replace(/^@/, "").toLowerCase())
      .includes(emailDomain);

  const isAdmin =
    Boolean(email) &&
    config.adminEmails.map((e) => e.trim().toLowerCase()).includes(email!);

  const isEmployee = isAdmin || employeeGroupMatch || employeeDomainMatch;

  const classifications = isEmployee
    ? Array.from(new Set([config.partnerClassification, config.employeeClassification]))
    : [config.partnerClassification];

  const actor: Actor = {
    id: `oidc:${sub}`,
    name: displayName,
    role: isAdmin ? "admin" : isEmployee ? "employee" : "partner",
    classifications,
  };

  return { actor, email };
}

/**
 * Production-grade AuthProvider backed by HMAC-SHA256 signed `HttpOnly` session cookies
 * issued only after cryptographic OIDC ID Token (JWKS) verification.
 */
export class OidcSessionAuthProvider implements AuthProvider {
  readonly name = "oidc";
  private readonly sessionSecret: string;
  private readonly sessionTtlMs: number;
  private readonly cookieName: string;

  constructor(options: {
    sessionSecret: string;
    sessionTtlHours?: number;
    cookieName?: string;
  }) {
    this.sessionSecret = options.sessionSecret;
    this.sessionTtlMs = (options.sessionTtlHours ?? 24) * 3600_000;
    this.cookieName = options.cookieName ?? KOVIN_SESSION_COOKIE_NAME;
  }

  issueSessionToken(actor: Actor, email?: string, idTokenHint?: string): string {
    const now = Date.now();
    const payload: SignedSessionPayload = {
      actor,
      email,
      idTokenHint,
      iat: now,
      exp: now + this.sessionTtlMs,
    };
    return signToken(payload, this.sessionSecret);
  }

  verifySessionToken(token: string): SignedSessionPayload | undefined {
    const payload = verifySignedToken<SignedSessionPayload>(token, this.sessionSecret);
    if (!payload) return undefined;
    if (typeof payload.exp !== "number" || Date.now() > payload.exp) {
      return undefined;
    }
    if (!payload.actor?.id || !Array.isArray(payload.actor.classifications)) {
      return undefined;
    }
    return payload;
  }

  async listActors(): Promise<Actor[]> {
    // In OIDC mode, personas cannot be enumerated/switched arbitrarily
    return [];
  }

  async getActorById(_id: string): Promise<Actor | undefined> {
    return undefined;
  }

  async resolveActor(input: {
    headers: Record<string, string | undefined>;
    query?: Record<string, string | undefined>;
  }): Promise<Actor | undefined> {
    const cookieHeader = input.headers.cookie ?? input.headers.Cookie;
    const cookies = parseCookieHeader(cookieHeader);
    const token = cookies[this.cookieName];
    if (!token) return undefined;
    return this.verifySessionToken(token)?.actor;
  }

  resolveSession(cookieHeader?: string): SignedSessionPayload | undefined {
    const cookies = parseCookieHeader(cookieHeader);
    const token = cookies[this.cookieName];
    if (!token) return undefined;
    return this.verifySessionToken(token);
  }
}
