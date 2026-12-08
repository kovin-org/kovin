import dns from "node:dns/promises";
import net from "node:net";
import { matchDomainPattern, type KovinConfig } from "@kovin/core";

export type WebFetchPolicy = KovinConfig["web"]["fetchPolicy"];
export type WebSearchProviderName = "tavily" | "brave" | "exa" | "searxng" | "exa-mcp";

export interface WebSearchResultItem {
  title: string;
  url: string;
  snippet: string;
}

export interface WebSearchResponse {
  provider: WebSearchProviderName;
  query: string;
  results: WebSearchResultItem[];
}

export interface WebFetchResponse {
  url: string;
  finalUrl: string;
  title?: string;
  contentType: string;
  content: string;
  truncated: boolean;
  redirectedCrossOrigin?: boolean;
  redirectTarget?: string;
}

export type DnsLookupFn = (hostname: string) => Promise<Array<{ address: string; family: number }>>;

const MAX_FETCH_BYTES = 2 * 1024 * 1024;
const MAX_REDIRECT_HOPS = 5;
const FETCH_TIMEOUT_MS = 15_000;
const MAX_QUERY_CHARS = 300;

/**
 * Unwrap Slack mrkdwn links `<https://example.com|label>` or `<https://example.com>` into bare URLs,
 * while preserving Slack mentions (`<@U123>`) and channel tags (`<#C123|dev>`).
 */
export function unwrapSlackUrlMarkup(text: string): string {
  return text.replace(/<(https?:\/\/[^|>\s]+)(?:\|[^>]*)?>/g, "$1");
}

/**
 * Normalize an HTTPS URL for exact grounded-provenance matching:
 * - requires `https:` protocol and no embedded credentials
 * - lowercases hostname, strips `#hash` and default `:443` port
 */
export function normalizeGroundedUrl(rawUrl: string): string | undefined {
  try {
    const u = new URL(rawUrl.trim());
    if (u.protocol !== "https:") return undefined;
    if (u.username || u.password) return undefined;
    u.hash = "";
    u.hostname = u.hostname.toLowerCase();
    if (u.port === "443") u.port = "";
    return u.toString();
  } catch {
    return undefined;
  }
}

/**
 * Extract all normalized `https://` URLs explicitly present in user text (including Slack `<url|label>` links).
 */
export function extractUrlsFromText(text: string): string[] {
  if (!text) return [];
  const unwrapped = unwrapSlackUrlMarkup(text);
  const matches = unwrapped.match(/https:\/\/[^\s<>'"`]+/gi) ?? [];
  const urls: string[] = [];
  const seen = new Set<string>();
  for (const raw of matches) {
    // Strip trailing sentence punctuation commonly adjacent to pasted URLs
    const cleaned = raw.replace(/[.,;:!?)\]}>。、」』）]+$/g, "");
    const normalized = normalizeGroundedUrl(cleaned);
    if (normalized && !seen.has(normalized)) {
      seen.add(normalized);
      urls.push(normalized);
    }
  }
  return urls;
}

function isPrivateIpv4(ip: string): boolean {
  const parts = ip.split(".").map((n) => Number.parseInt(n, 10));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = parts;
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8 (RFC1918)
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 (CGNAT)
  if (a === 127) return true; // 127.0.0.0/8 (loopback)
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 (link-local & cloud metadata!)
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 (RFC1918)
  if (a === 192 && b === 168) return true; // 192.168.0.0/16 (RFC1918)
  if (a === 192 && b === 0 && parts[2] === 0) return true; // 192.0.0.0/24
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15
  if (a >= 224) return true; // multicast & reserved
  return false;
}

export function isPrivateIpAddress(rawIp: string): boolean {
  const ip = rawIp.trim().toLowerCase().replace(/^\[|\]$/g, "");
  const zoneIdx = ip.indexOf("%");
  const clean = zoneIdx >= 0 ? ip.slice(0, zoneIdx) : ip;
  const kind = net.isIP(clean);
  if (kind === 4) {
    return isPrivateIpv4(clean);
  }
  if (kind === 6) {
    if (clean === "::" || clean === "::1") return true;
    // IPv4-mapped IPv6 in dotted form: ::ffff:127.0.0.1
    const mappedDotted = clean.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mappedDotted) return isPrivateIpv4(mappedDotted[1]);
    // IPv4-mapped IPv6 in hex form: ::ffff:7f00:1
    const mappedHex = clean.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
    if (mappedHex) {
      const hi = Number.parseInt(mappedHex[1], 16);
      const lo = Number.parseInt(mappedHex[2], 16);
      return isPrivateIpv4(`${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`);
    }
    // Expand first hextet for prefix checks
    const firstPart = clean.split(":")[0];
    const first = firstPart ? Number.parseInt(firstPart, 16) : 0;
    if ((first & 0xfe00) === 0xfc00) return true; // fc00::/7 (ULA)
    if ((first & 0xffc0) === 0xfe80) return true; // fe80::/10 (link-local)
    if ((first & 0xff00) === 0xff00) return true; // ff00::/8 (multicast)
    return false;
  }
  return true;
}

const defaultDnsLookup: DnsLookupFn = async (hostname) => {
  const records = await dns.lookup(hostname, { all: true });
  return records.map((r) => ({ address: r.address, family: r.family }));
};

/**
 * SSRF guard: verify that a hostname is not local/internal and resolves strictly to public IP addresses.
 */
export async function assertPublicHostname(
  hostname: string,
  lookupFn: DnsLookupFn = defaultDnsLookup,
): Promise<void> {
  const lower = hostname.toLowerCase().trim().replace(/^\[|\]$/g, "").replace(/\.$/, "");
  if (
    !lower ||
    lower === "localhost" ||
    lower.endsWith(".localhost") ||
    lower.endsWith(".local") ||
    lower.endsWith(".internal")
  ) {
    throw new Error(`SSRF blocked: refused to access local/internal host "${hostname}".`);
  }

  if (net.isIP(lower) !== 0) {
    if (isPrivateIpAddress(lower)) {
      throw new Error(`SSRF blocked: refused to access private IP "${hostname}".`);
    }
    return;
  }

  const resolved = await lookupFn(lower);
  if (resolved.length === 0) {
    throw new Error(`Could not resolve hostname "${hostname}".`);
  }
  for (const rec of resolved) {
    if (isPrivateIpAddress(rec.address)) {
      throw new Error(
        `SSRF blocked: hostname "${hostname}" resolved to private/non-public IP "${rec.address}".`,
      );
    }
  }
}

export function checkWebFetchPolicy(params: {
  url: string;
  fetchPolicy: WebFetchPolicy;
  allowedDomains: string[];
  blockedDomains: string[];
  trustedUrls: Set<string>;
}): { allowed: boolean; normalizedUrl?: string; reason?: string } {
  const normalizedUrl = normalizeGroundedUrl(params.url);
  if (!normalizedUrl) {
    return {
      allowed: false,
      reason: `Only public HTTPS URLs without embedded credentials are permitted by web_fetch (got "${params.url}").`,
    };
  }
  const hostname = new URL(normalizedUrl).hostname.toLowerCase();

  if (params.blockedDomains.some((p) => matchDomainPattern(hostname, p))) {
    return {
      allowed: false,
      normalizedUrl,
      reason: `Domain "${hostname}" is explicitly blocked by web.blockedFetchDomains.`,
    };
  }

  if (params.fetchPolicy === "public") {
    return { allowed: true, normalizedUrl };
  }

  const matchesAllowlist = params.allowedDomains.some((p) => matchDomainPattern(hostname, p));
  if (params.fetchPolicy === "allowlist") {
    return matchesAllowlist
      ? { allowed: true, normalizedUrl }
      : {
          allowed: false,
          normalizedUrl,
          reason: `Domain "${hostname}" is not in web.allowedFetchDomains.`,
        };
  }

  // Claude Code-style "grounded" provenance mode:
  // Permit URLs explicitly provided by the user, returned by web_search in this session, or in allowedFetchDomains.
  if (params.trustedUrls.has(normalizedUrl) || matchesAllowlist) {
    return { allowed: true, normalizedUrl };
  }

  return {
    allowed: false,
    normalizedUrl,
    reason:
      `URL "${normalizedUrl}" is blocked by grounded web_fetch policy (not present in user messages, ` +
      `web_search results for this session, or web.allowedFetchDomains). Use web_search first or ask the user to paste the URL.`,
  };
}

function isSameSiteRedirect(fromHost: string, toHost: string): boolean {
  const a = fromHost.toLowerCase().replace(/^www\./, "");
  const b = toHost.toLowerCase().replace(/^www\./, "");
  return a === b;
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_m, hex: string) => {
      const cp = Number.parseInt(hex, 16);
      return Number.isFinite(cp) ? String.fromCodePoint(cp) : "";
    })
    .replace(/&#(\d+);/g, (_m, dec: string) => {
      const cp = Number.parseInt(dec, 10);
      return Number.isFinite(cp) ? String.fromCodePoint(cp) : "";
    });
}

/**
 * Convert raw HTML into concise, readable Markdown-like plain text while preserving headings,
 * lists, links, and fenced code blocks (and discarding scripts, styles, navs, and footers).
 */
export function htmlToReadableMarkdown(html: string): { title?: string; markdown: string } {
  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const title = titleMatch ? decodeHtmlEntities(titleMatch[1]).replace(/\s+/g, " ").trim() : undefined;

  // Prefer <article> or <main> body when present so navigation boilerplate is skipped
  const articleMatch = html.match(/<article\b[^>]*>([\s\S]*?)<\/article>/i);
  const mainMatch = html.match(/<main\b[^>]*>([\s\S]*?)<\/main>/i);
  const bodyMatch = html.match(/<body\b[^>]*>([\s\S]*?)<\/body>/i);

  let fragment =
    (articleMatch && articleMatch[1].length > 200 ? articleMatch[1] : undefined) ??
    (mainMatch && mainMatch[1].length > 200 ? mainMatch[1] : undefined) ??
    bodyMatch?.[1] ??
    html;

  // Strip non-content / noise blocks
  fragment = fragment
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<(script|style|noscript|template|svg|iframe|canvas|nav|aside|footer)\b[^>]*>[\s\S]*?<\/\1>/gi, "\n");

  // Preserve <pre><code> blocks verbatim via placeholders
  const codeBlocks: string[] = [];
  fragment = fragment.replace(/<pre\b[^>]*>([\s\S]*?)<\/pre>/gi, (_m, inner: string) => {
    const langMatch = inner.match(/class=["'][^"']*language-([a-z0-9_+-]+)/i);
    const lang = langMatch?.[1] ?? "";
    const text = decodeHtmlEntities(inner.replace(/<[^>]+>/g, "")).replace(/^\n+|\n+$/g, "");
    const idx = codeBlocks.push(`\n\`\`\`${lang}\n${text}\n\`\`\`\n`) - 1;
    return `\n@@KOVIN_CODE_BLOCK_${idx}@@\n`;
  });

  // Structural Markdown conversions
  fragment = fragment
    .replace(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi, (_m, level: string, inner: string) => {
      const hashes = "#".repeat(Math.min(6, Math.max(1, Number(level))));
      const clean = decodeHtmlEntities(inner.replace(/<[^>]+>/g, "")).replace(/\s+/g, " ").trim();
      return clean ? `\n\n${hashes} ${clean}\n\n` : "\n";
    })
    .replace(/<a\b[^>]*href=["'](https?:\/\/[^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi, (_m, href: string, inner: string) => {
      const label = decodeHtmlEntities(inner.replace(/<[^>]+>/g, "")).replace(/\s+/g, " ").trim();
      return label && label !== href ? `[${label}](${href})` : href;
    })
    .replace(/<code\b[^>]*>([\s\S]*?)<\/code>/gi, (_m, inner: string) => {
      const text = decodeHtmlEntities(inner.replace(/<[^>]+>/g, "")).replace(/\s+/g, " ").trim();
      return text ? `\`${text}\`` : "";
    })
    .replace(/<li\b[^>]*>/gi, "\n- ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|section|blockquote|tr|li|ul|ol)>/gi, "\n")
    .replace(/<[^>]+>/g, "");

  let markdown = decodeHtmlEntities(fragment)
    .replace(/\r\n/g, "\n")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  // Restore fenced code blocks
  markdown = markdown.replace(/@@KOVIN_CODE_BLOCK_(\d+)@@/g, (_m, idxStr: string) => {
    return codeBlocks[Number(idxStr)] ?? "";
  });

  return { title, markdown: markdown.trim() };
}

async function readResponseTextCapped(res: Response, maxBytes: number): Promise<{ text: string; byteTruncated: boolean }> {
  if (!res.body) {
    const text = await res.text();
    return { text, byteTruncated: false };
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  let byteTruncated = false;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (total + value.byteLength > maxBytes) {
        const remaining = maxBytes - total;
        if (remaining > 0) {
          chunks.push(value.subarray(0, remaining));
          total += remaining;
        }
        byteTruncated = true;
        await reader.cancel();
        break;
      }
      chunks.push(value);
      total += value.byteLength;
    }
  } finally {
    reader.releaseLock();
  }

  return {
    text: Buffer.concat(chunks).toString("utf8"),
    byteTruncated,
  };
}

/**
 * Host-side read-only `web_fetch` implementing:
 * 1. Claude Code-style grounded URL provenance / domain policy check,
 * 2. DNS-resolved SSRF protection (blocks localhost, RFC1918, cloud metadata, private IPv6),
 * 3. Safe manual redirect handling (auto-follows same-site; blocks untrusted cross-host redirects),
 * 4. HTML -> clean Markdown extraction with size cap.
 */
export async function fetchWebPage(params: {
  url: string;
  fetchPolicy: WebFetchPolicy;
  allowedDomains: string[];
  blockedDomains: string[];
  trustedUrls: Set<string>;
  maxChars?: number;
  fetchImpl?: typeof fetch;
  lookupFn?: DnsLookupFn;
}): Promise<WebFetchResponse> {
  const maxChars = params.maxChars ?? 24_000;
  const fetchImpl = params.fetchImpl ?? fetch;
  const lookupFn = params.lookupFn ?? defaultDnsLookup;

  const initialDecision = checkWebFetchPolicy({
    url: params.url,
    fetchPolicy: params.fetchPolicy,
    allowedDomains: params.allowedDomains,
    blockedDomains: params.blockedDomains,
    trustedUrls: params.trustedUrls,
  });
  if (!initialDecision.allowed || !initialDecision.normalizedUrl) {
    throw new Error(initialDecision.reason ?? "web_fetch denied by policy.");
  }

  let currentUrl = new URL(initialDecision.normalizedUrl);

  for (let hop = 0; hop <= MAX_REDIRECT_HOPS; hop++) {
    await assertPublicHostname(currentUrl.hostname, lookupFn);

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    let res: Response;
    try {
      res = await fetchImpl(currentUrl.toString(), {
        method: "GET",
        redirect: "manual",
        signal: controller.signal,
        headers: {
          "user-agent": "kovin-web-fetch/0.1 (read-only)",
          accept: "text/markdown, text/html, text/plain, application/json;q=0.9",
        },
      });
    } finally {
      clearTimeout(timer);
    }

    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get("location");
      if (!location) {
        throw new Error(`HTTP ${res.status} redirect missing Location header.`);
      }
      const nextRaw = new URL(location, currentUrl).toString();
      const nextNorm = normalizeGroundedUrl(nextRaw);
      if (!nextNorm) {
        return {
          url: initialDecision.normalizedUrl,
          finalUrl: currentUrl.toString(),
          contentType: "text/plain",
          content: `Redirected to non-HTTPS URL (not followed): ${nextRaw}`,
          truncated: false,
          redirectedCrossOrigin: true,
          redirectTarget: nextRaw,
        };
      }
      const nextUrl = new URL(nextNorm);
      if (!isSameSiteRedirect(currentUrl.hostname, nextUrl.hostname)) {
        const crossDecision = checkWebFetchPolicy({
          url: nextNorm,
          fetchPolicy: params.fetchPolicy,
          allowedDomains: params.allowedDomains,
          blockedDomains: params.blockedDomains,
          trustedUrls: params.trustedUrls,
        });
        if (!crossDecision.allowed) {
          return {
            url: initialDecision.normalizedUrl,
            finalUrl: currentUrl.toString(),
            contentType: "text/plain",
            content: `Redirected to cross-origin URL (not auto-followed by policy): ${nextNorm}`,
            truncated: false,
            redirectedCrossOrigin: true,
            redirectTarget: nextNorm,
          };
        }
      }
      currentUrl = nextUrl;
      continue;
    }

    if (!res.ok) {
      throw new Error(`Failed to fetch ${currentUrl.toString()} (HTTP ${res.status}).`);
    }

    const contentType = (res.headers.get("content-type") ?? "text/plain").toLowerCase();
    if (
      !contentType.includes("text/") &&
      !contentType.includes("application/json") &&
      !contentType.includes("application/xml") &&
      !contentType.includes("application/xhtml")
    ) {
      throw new Error(`Unsupported content-type for web_fetch: "${contentType}".`);
    }

    const { text: rawBody, byteTruncated } = await readResponseTextCapped(res, MAX_FETCH_BYTES);
    let title: string | undefined;
    let body = rawBody;

    if (contentType.includes("text/html") || contentType.includes("application/xhtml")) {
      const extracted = htmlToReadableMarkdown(rawBody);
      title = extracted.title;
      body = extracted.markdown;
    }

    const charTruncated = body.length > maxChars;
    const content = charTruncated ? body.slice(0, maxChars) : body;

    return {
      url: initialDecision.normalizedUrl,
      finalUrl: currentUrl.toString(),
      title,
      contentType,
      content,
      truncated: byteTruncated || charTruncated,
    };
  }

  throw new Error(`Exceeded maximum redirect hops (${MAX_REDIRECT_HOPS}) fetching ${params.url}.`);
}

const EXA_MCP_ENDPOINT = "https://mcp.exa.ai/mcp";

/**
 * Parse Exa MCP `web_search_exa` text output into structured search results.
 * Standard format per item:
 *   Title: ...
 *   URL: https://...
 *   Published: ...
 *   Author: ...
 *   Highlights: (or Text:)
 *   <markdown excerpt>
 */
export function parseExaMcpSearchText(text: string, maxResults = 5): WebSearchResultItem[] {
  if (!text.trim()) return [];
  // Split at each block starting with "Title: "
  const blocks = text.split(/(?=^Title:\s)/m).filter((b) => b.trim().startsWith("Title:"));
  const results: WebSearchResultItem[] = [];

  for (const block of blocks) {
    if (results.length >= maxResults) break;
    const titleMatch = block.match(/^Title:\s*(.+)$/m);
    const urlMatch = block.match(/^URL:\s*(https?:\/\/\S+)$/m);
    if (!urlMatch?.[1]) continue;

    const title = (titleMatch?.[1] ?? urlMatch[1]).trim();
    const url = urlMatch[1].trim();

    let snippet = "";
    const bodyMatch = block.match(/^(?:Highlights|Text):\s*\r?\n([\s\S]*)$/m);
    if (bodyMatch?.[1]) {
      snippet = bodyMatch[1]
        .replace(/\r\n/g, "\n")
        .replace(/\n{3,}/g, "\n\n")
        .trim()
        .slice(0, 1200);
    }

    results.push({ title, url, snippet });
  }

  return results;
}

function extractMcpJsonRpcPayload(rawBody: string): {
  error?: { message?: string };
  result?: { isError?: boolean; content?: Array<{ type?: string; text?: string }> };
} | undefined {
  const trimmed = rawBody.trim();
  if (!trimmed) return undefined;
  if (trimmed.startsWith("{")) {
    return JSON.parse(trimmed) as ReturnType<typeof extractMcpJsonRpcPayload>;
  }
  // Parse Streamable HTTP SSE (`event: message\ndata: {...}`)
  for (const line of trimmed.split(/\r?\n/)) {
    if (!line.startsWith("data:")) continue;
    const jsonStr = line.slice(5).trim();
    if (!jsonStr) continue;
    try {
      return JSON.parse(jsonStr) as ReturnType<typeof extractMcpJsonRpcPayload>;
    } catch {
      // continue scanning SSE data lines
    }
  }
  return undefined;
}

export function resolveConfiguredSearchProvider(
  webConfig: KovinConfig["web"],
  env: Record<string, string | undefined> = process.env,
): { provider: WebSearchProviderName; credential: string } | undefined {
  const check = (name: WebSearchProviderName): { provider: WebSearchProviderName; credential: string } | undefined => {
    if (name === "exa-mcp") {
      return { provider: "exa-mcp", credential: EXA_MCP_ENDPOINT };
    }
    const envVar =
      name === "tavily"
        ? webConfig.tavilyApiKeyEnvVar
        : name === "brave"
          ? webConfig.braveApiKeyEnvVar
          : name === "exa"
            ? webConfig.exaApiKeyEnvVar
            : webConfig.searxngUrlEnvVar;
    const val = env[envVar]?.trim();
    return val ? { provider: name, credential: val } : undefined;
  };

  if (webConfig.searchProvider !== "auto") {
    return check(webConfig.searchProvider);
  }

  return (
    check("tavily") ??
    check("brave") ??
    check("exa") ??
    check("searxng") ??
    check("exa-mcp")
  );
}

/**
 * Host-side `web_search` supporting official search APIs (Tavily, Brave, Exa) and self-hosted SearXNG.
 * Credentials remain strictly on the host Control Plane (never injected into sandbox containers).
 */
export async function executeWebSearch(params: {
  query: string;
  maxResults?: number;
  webConfig: KovinConfig["web"];
  env?: Record<string, string | undefined>;
  fetchImpl?: typeof fetch;
}): Promise<WebSearchResponse> {
  const query = params.query.trim();
  if (!query) {
    throw new Error("Search query must not be empty.");
  }
  if (query.length > MAX_QUERY_CHARS) {
    throw new Error(`Search query is too long (${query.length} chars; max ${MAX_QUERY_CHARS}).`);
  }
  const maxResults = Math.max(1, Math.min(10, Math.floor(params.maxResults ?? 5)));
  const resolved = resolveConfiguredSearchProvider(params.webConfig, params.env);
  if (!resolved) {
    throw new Error(
      "Web search is not configured yet. Set one of the following in .env on the kovin host and restart:\n" +
        `- ${params.webConfig.tavilyApiKeyEnvVar} (Tavily API — 1,000 free/month)\n` +
        `- ${params.webConfig.braveApiKeyEnvVar} (Brave Search API — 2,000 free/month)\n` +
        `- ${params.webConfig.exaApiKeyEnvVar} (Exa Search API)\n` +
        `- ${params.webConfig.searxngUrlEnvVar}=http://127.0.0.1:8089 (local Docker SearXNG — free, no API key; run: docker compose -f docker/searxng/docker-compose.yml up -d)`,
    );
  }

  const fetchImpl = params.fetchImpl ?? fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);

  try {
    if (resolved.provider === "tavily") {
      const res = await fetchImpl("https://api.tavily.com/search", {
        method: "POST",
        signal: controller.signal,
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${resolved.credential}`,
        },
        body: JSON.stringify({
          query,
          max_results: maxResults,
          search_depth: "basic",
          include_answer: false,
        }),
      });
      if (!res.ok) {
        throw new Error(`Tavily search failed (HTTP ${res.status})`);
      }
      const data = (await res.json()) as {
        results?: Array<{ title?: string; url?: string; content?: string }>;
      };
      return {
        provider: "tavily",
        query,
        results: (data.results ?? [])
          .filter((r): r is { title?: string; url: string; content?: string } => Boolean(r.url))
          .slice(0, maxResults)
          .map((r) => ({
            title: (r.title ?? r.url).trim(),
            url: r.url.trim(),
            snippet: (r.content ?? "").replace(/\s+/g, " ").trim().slice(0, 400),
          })),
      };
    }

    if (resolved.provider === "brave") {
      const endpoint = new URL("https://api.search.brave.com/res/v1/web/search");
      endpoint.searchParams.set("q", query);
      endpoint.searchParams.set("count", String(maxResults));
      const res = await fetchImpl(endpoint.toString(), {
        method: "GET",
        signal: controller.signal,
        headers: {
          accept: "application/json",
          "x-subscription-token": resolved.credential,
        },
      });
      if (!res.ok) {
        throw new Error(`Brave search failed (HTTP ${res.status})`);
      }
      const data = (await res.json()) as {
        web?: { results?: Array<{ title?: string; url?: string; description?: string }> };
      };
      return {
        provider: "brave",
        query,
        results: (data.web?.results ?? [])
          .filter((r): r is { title?: string; url: string; description?: string } => Boolean(r.url))
          .slice(0, maxResults)
          .map((r) => ({
            title: (r.title ?? r.url).trim(),
            url: r.url.trim(),
            snippet: (r.description ?? "").replace(/\s+/g, " ").trim().slice(0, 400),
          })),
      };
    }

    if (resolved.provider === "exa") {
      const res = await fetchImpl("https://api.exa.ai/search", {
        method: "POST",
        signal: controller.signal,
        headers: {
          "content-type": "application/json",
          "x-api-key": resolved.credential,
        },
        body: JSON.stringify({
          query,
          numResults: maxResults,
          contents: { highlights: { numSentences: 3 } },
        }),
      });
      if (!res.ok) {
        throw new Error(`Exa search failed (HTTP ${res.status})`);
      }
      const data = (await res.json()) as {
        results?: Array<{ title?: string; url?: string; highlights?: string[]; text?: string }>;
      };
      return {
        provider: "exa",
        query,
        results: (data.results ?? [])
          .filter((r): r is { title?: string; url: string; highlights?: string[]; text?: string } => Boolean(r.url))
          .slice(0, maxResults)
          .map((r) => ({
            title: (r.title ?? r.url).trim(),
            url: r.url.trim(),
            snippet: (r.highlights?.join(" ") ?? r.text ?? "").replace(/\s+/g, " ").trim().slice(0, 400),
          })),
      };
    }

    if (resolved.provider === "exa-mcp") {
      // OpenCode-style hosted Exa MCP endpoint (zero API key required; retries once on transient 503)
      let lastError = "";
      for (let attempt = 0; attempt < 2; attempt++) {
        const res = await fetchImpl(resolved.credential, {
          method: "POST",
          signal: controller.signal,
          headers: {
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "tools/call",
            params: {
              name: "web_search_exa",
              arguments: {
                query,
                numResults: maxResults,
              },
            },
          }),
        });
        if (!res.ok) {
          lastError = `Exa MCP search failed (HTTP ${res.status})`;
          if (res.status === 503 && attempt === 0) {
            await new Promise((r) => setTimeout(r, 800));
            continue;
          }
          throw new Error(lastError);
        }
        const raw = await res.text();
        const payload = extractMcpJsonRpcPayload(raw);
        if (payload?.error) {
          throw new Error(`Exa MCP RPC error: ${payload.error.message ?? "unknown error"}`);
        }
        const text =
          payload?.result?.content
            ?.filter((c) => c.type === "text" && typeof c.text === "string")
            .map((c) => c.text!)
            .join("\n") ?? "";
        if (payload?.result?.isError) {
          lastError = text.trim() || "Exa MCP returned an error";
          if (lastError.includes("(503)") && attempt === 0) {
            await new Promise((r) => setTimeout(r, 800));
            continue;
          }
          throw new Error(lastError);
        }
        return {
          provider: "exa-mcp",
          query,
          results: parseExaMcpSearchText(text, maxResults),
        };
      }
      throw new Error(lastError || "Exa MCP search failed");
    }

    // Self-hosted SearXNG JSON API
    const base = resolved.credential.replace(/\/$/, "");
    const endpoint = new URL(`${base}/search`);
    endpoint.searchParams.set("q", query);
    endpoint.searchParams.set("format", "json");
    const res = await fetchImpl(endpoint.toString(), {
      method: "GET",
      signal: controller.signal,
      headers: { accept: "application/json" },
    });
    if (!res.ok) {
      throw new Error(`SearXNG search failed (HTTP ${res.status})`);
    }
    const data = (await res.json()) as {
      results?: Array<{ title?: string; url?: string; content?: string }>;
    };
    return {
      provider: "searxng",
      query,
      results: (data.results ?? [])
        .filter((r): r is { title?: string; url: string; content?: string } => Boolean(r.url))
        .slice(0, maxResults)
        .map((r) => ({
          title: (r.title ?? r.url).trim(),
          url: r.url.trim(),
          snippet: (r.content ?? "").replace(/\s+/g, " ").trim().slice(0, 400),
        })),
    };
  } finally {
    clearTimeout(timer);
  }
}
