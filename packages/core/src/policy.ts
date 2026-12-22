import crypto from "node:crypto";
import type {
  Actor,
  ClassificationId,
  ClassificationPolicy,
  ProxyPolicy,
  ProxyWriteScope,
  SessionRecord,
  SessionVisibility,
} from "./types.js";

/**
 * Compute the SHA-256 hex digest of a session's Outbound Proxy token.
 * Only this digest is persisted in SQLite and indexed in memory by KovinOutboundProxy.
 */
export function hashProxyToken(rawToken: string): string {
  return crypto.createHash("sha256").update(rawToken, "utf8").digest("hex");
}

/**
 * Redact embedded kovin Outbound Proxy tokens from shell outputs and event logs
 * (e.g. `env`, `git push -v`, or curl stderr printing `HTTP_PROXY` / git proxy URLs).
 */
export function redactProxyTokens(text: string): string {
  if (!text) return text;
  return text
    .replace(/(\/s\/)[A-Za-z0-9_-]{16,}(\/(?:github|github-api)(?:\/|\b))/g, "$1[REDACTED]$2")
    .replace(/(https?:\/\/kovin:)[^@\s/]+(@)/gi, "$1[REDACTED]$2");
}

const REPO_SLUG_REGEX = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

export function isValidRepoSlug(repo: string): boolean {
  if (!REPO_SLUG_REGEX.test(repo)) return false;
  if (repo.includes("..")) return false;
  return true;
}

function globSegmentToRegExp(segment: string): RegExp {
  const escaped = segment.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*");
  return new RegExp(`^${escaped}$`, "i");
}

/**
 * Match a GitHub "owner/repo" slug against a pattern such as "my-org/*", "my-org/public-*", or "my-org/app".
 */
export function matchRepoPattern(repo: string, pattern: string): boolean {
  if (!isValidRepoSlug(repo)) return false;
  const repoParts = repo.split("/");
  const patternParts = pattern.split("/");
  if (repoParts.length !== 2 || patternParts.length !== 2) return false;
  return (
    globSegmentToRegExp(patternParts[0]).test(repoParts[0]) &&
    globSegmentToRegExp(patternParts[1]).test(repoParts[1])
  );
}

export function normalizeBranchName(ref: string): string {
  return ref.replace(/^refs\/heads\//, "");
}

/**
 * Match a hostname against an exact domain or wildcard subdomain pattern (e.g. "zenn.dev" or "*.github.io").
 * - "zenn.dev" matches only "zenn.dev"
 * - "*.github.io" matches "foo.github.io" and "a.b.github.io" (not "evilgithub.io" or bare "github.io")
 */
export function matchDomainPattern(hostname: string, pattern: string): boolean {
  const host = hostname.toLowerCase().trim().replace(/\.$/, "");
  const pat = pattern.toLowerCase().trim().replace(/\.$/, "");
  if (!host || !pat) return false;
  if (pat.startsWith("*.")) {
    const suffix = pat.slice(1); // ".github.io"
    return host.length > suffix.length && host.endsWith(suffix);
  }
  return host === pat;
}

export interface PolicyEngineOptions {
  classifications: Record<string, ClassificationPolicy>;
  /** Optional global GitHub repository allowlist (e.g. ["kovin-org/*"]). Empty allows all valid repos (delegated to PAT scope). */
  allowedRepos?: string[];
  protectedBranches: string[];
  allowedConnectDomains: string[];
  writeScope?: ProxyWriteScope;
}

export interface PolicyDecision {
  allowed: boolean;
  reason?: string;
}

export class PolicyEngine {
  private readonly classifications: Record<string, ClassificationPolicy>;
  private readonly allowedRepos: string[];
  private readonly protectedBranches: Set<string>;
  private readonly allowedConnectDomains: string[];
  private readonly writeScope: ProxyWriteScope;

  constructor(options: PolicyEngineOptions) {
    this.classifications = options.classifications;
    this.allowedRepos = (options.allowedRepos ?? []).map((p) => p.trim()).filter(Boolean);
    this.protectedBranches = new Set(options.protectedBranches.map((b) => b.toLowerCase()));
    this.allowedConnectDomains = options.allowedConnectDomains.map((d) => d.toLowerCase());
    this.writeScope = options.writeScope ?? "all";
  }

  getClassification(id: ClassificationId): ClassificationPolicy | undefined {
    return this.classifications[id];
  }

  getAllowedRepos(): string[] {
    return [...this.allowedRepos];
  }

  listClassifications(): Array<{ id: string } & ClassificationPolicy> {
    return Object.entries(this.classifications)
      .map(([id, policy]) => ({ id, ...policy }))
      .sort((a, b) => a.level - b.level);
  }

  /**
   * Return all classification IDs whose level is <= the given classification's level
   * (enforces classification dominance for personal memory reads/writes).
   */
  listReadableClassifications(classification: ClassificationId): ClassificationId[] {
    const req = this.classifications[classification];
    if (!req) return [];
    return Object.entries(this.classifications)
      .filter(([, policy]) => policy.level <= req.level)
      .map(([id]) => id);
  }

  actorHasClassification(actor: Actor, classification: ClassificationId): boolean {
    return actor.classifications.includes(classification);
  }

  isRepoAllowed(repo: string): boolean {
    if (!isValidRepoSlug(repo)) return false;
    if (this.allowedRepos.length === 0) return true;
    return this.allowedRepos.some((pattern) => matchRepoPattern(repo, pattern));
  }

  canCreateSession(
    actor: Actor,
    request: { visibility: SessionVisibility; classification: ClassificationId; repo?: string },
  ): PolicyDecision {
    const classPolicy = this.classifications[request.classification];
    if (!classPolicy) {
      return {
        allowed: false,
        reason: `Unknown classification "${request.classification}".`,
      };
    }

    if (!this.actorHasClassification(actor, request.classification)) {
      return {
        allowed: false,
        reason: `Actor "${actor.name}" (${actor.role}) is not authorized for classification "${request.classification}".`,
      };
    }

    const trimmedRepo = request.repo?.trim();
    if (trimmedRepo) {
      if (!isValidRepoSlug(trimmedRepo)) {
        return {
          allowed: false,
          reason: `Invalid repository format "${trimmedRepo}". Expected "owner/repo".`,
        };
      }

      if (!this.isRepoAllowed(trimmedRepo)) {
        return {
          allowed: false,
          reason: `Repository "${trimmedRepo}" is not permitted by github.allowedRepos policy.`,
        };
      }
    }

    return { allowed: true };
  }

  canViewSession(actor: Actor, session: Pick<SessionRecord, "visibility" | "classification" | "ownerId">): boolean {
    if (session.visibility === "personal") {
      return session.ownerId === actor.id;
    }
    return this.actorHasClassification(actor, session.classification);
  }

  canInteractWithSession(
    actor: Actor,
    session: Pick<SessionRecord, "visibility" | "classification" | "ownerId">,
  ): boolean {
    return this.canViewSession(actor, session);
  }

  /**
   * Determine whether an agent running inside `requester` session may read the
   * history/transcript of `target` session without crossing visibility or
   * information-classification boundaries:
   * - Classification dominance: `target.classification.level <= requester.classification.level`
   *   (e.g., an `employee` session may inspect `employee` & `partner` sessions,
   *   never the reverse).
   * - Personal isolation: a `personal` target session is readable ONLY from another
   *   `personal` session belonging to the exact same owner (never from a `team`
   *   session, which could leak private content to teammates or team Slack channels).
   */
  canSessionReadSession(
    requester: Pick<SessionRecord, "visibility" | "classification" | "ownerId">,
    target: Pick<SessionRecord, "visibility" | "classification" | "ownerId">,
  ): boolean {
    const reqCls = this.classifications[requester.classification];
    const tgtCls = this.classifications[target.classification];
    if (!reqCls || !tgtCls) return false;
    if (tgtCls.level > reqCls.level) return false;

    if (target.visibility === "personal") {
      return requester.visibility === "personal" && requester.ownerId === target.ownerId;
    }
    return true;
  }

  isProtectedBranch(branchOrRef: string): boolean {
    const normalized = normalizeBranchName(branchOrRef).toLowerCase();
    return this.protectedBranches.has(normalized);
  }

  isConnectDomainAllowed(host: string): boolean {
    const normalized = host.toLowerCase().trim();
    return this.allowedConnectDomains.some((pattern) => matchDomainPattern(normalized, pattern));
  }

  /**
   * Build the outbound proxy policy for a given session.
   * - Read access spans global `github.allowedRepos` (or `*\/*` when unset, delegating to PAT scope).
   * - Write access follows `writeScope`: either all allowed repos ("all")
   *   or strictly the session's assigned repo when specified ("session-repo").
   */
  resolveProxyPolicy(session: SessionRecord, sessionProxyTokenHash: string): ProxyPolicy {
    const globalPatterns = this.allowedRepos.length > 0 ? [...this.allowedRepos] : ["*/*"];

    const assignedRepo = session.repo?.trim();
    const assignedAllowed = assignedRepo ? this.isRepoAllowed(assignedRepo) : false;

    const allowedReadRepos = globalPatterns;
    const allowedWriteRepos =
      this.writeScope === "session-repo" && assignedRepo
        ? assignedAllowed
          ? [assignedRepo]
          : []
        : globalPatterns;

    return {
      sessionId: session.id,
      sessionProxyTokenHash,
      visibility: session.visibility,
      classification: session.classification,
      actorId: session.ownerId,
      allowedReadRepos,
      allowedWriteRepos,
      allowedRepos: allowedReadRepos,
      protectedBranches: [...this.protectedBranches],
      allowedConnectDomains: [...this.allowedConnectDomains],
    };
  }
}
