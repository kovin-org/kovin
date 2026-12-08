import { redactProxyTokens, type SandboxFileEntry, type SandboxProvider, type SandboxStatus } from "@kovin/core";

export type DiffScope = "branch" | "working";

export interface GitChangedFile {
  path: string;
  workspacePath: string;
  status: "M" | "A" | "D" | "R" | "?";
  additions: number;
  deletions: number;
  isBinary?: boolean;
  untracked?: boolean;
}

export interface WorkspaceRepoChanges {
  repoPath: string;
  branch: string;
  baseRef: string;
  aheadCount: number;
  scope: DiffScope;
  files: GitChangedFile[];
  totalAdditions: number;
  totalDeletions: number;
}

export interface WorkspaceChangesResult {
  sandboxStatus: SandboxStatus;
  loaded: boolean;
  repos: WorkspaceRepoChanges[];
}

export interface WorkspaceFileDiffResult {
  repoPath: string;
  path: string;
  workspacePath: string;
  scope: DiffScope;
  baseRef: string;
  status: GitChangedFile["status"];
  diff: string;
  isBinary: boolean;
  truncated: boolean;
}

export interface WorkspaceFilesResult {
  sandboxStatus: SandboxStatus;
  loaded: boolean;
  dir: string;
  entries: SandboxFileEntry[];
}

export interface WorkspaceFileContentResult {
  path: string;
  content: string;
  lineCount: number;
  isBinary: boolean;
  truncated: boolean;
}

const MAX_DIFF_CHARS = 150_000;
const MAX_FILE_CHARS = 200_000;
const GIT_REF_REGEX = /^[A-Za-z0-9._/~^][A-Za-z0-9._/~^-]*$/;

export function normalizeSafeWorkspacePath(input: string, allowDot = false): string {
  const cleaned = input.replace(/\\/g, "/").replace(/^\/+/, "").replace(/^\.\//, "").trim();
  if (allowDot && (cleaned === "" || cleaned === ".")) {
    return ".";
  }
  if (!cleaned || cleaned.includes("\0") || cleaned.includes("\n") || cleaned.includes("\r")) {
    throw new Error(`Invalid workspace path: "${input}"`);
  }
  const parts = cleaned.split("/").filter(Boolean);
  if (parts.length === 0 || parts.some((seg) => seg === "." || seg === "..")) {
    throw new Error(`Unsafe workspace path: "${input}"`);
  }
  if (parts[0].startsWith("-")) {
    throw new Error(`Invalid leading dash in workspace path: "${input}"`);
  }
  return parts.join("/");
}

function quoteShellArg(value: string, sandboxProvider: SandboxProvider): string {
  if (sandboxProvider.name === "mock" && process.platform === "win32") {
    return `'${value.replace(/'/g, "''")}'`;
  }
  return `'${value.replace(/'/g, "'\\''")}'`;
}

function isSafeGitRef(ref: string): boolean {
  return Boolean(ref && !ref.startsWith("-") && GIT_REF_REGEX.test(ref));
}

async function execGit(
  sandboxProvider: SandboxProvider,
  sandboxId: string,
  repoPath: string,
  gitArgs: string,
): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  const cwd = repoPath === "." ? undefined : repoPath;
  const cmd = `git -c 'safe.directory=*' -c 'core.quotepath=false' ${gitArgs}`;
  return sandboxProvider.exec(sandboxId, cmd, { cwd, timeoutMs: 15_000 });
}

export async function discoverWorkspaceGitRepos(
  sandboxProvider: SandboxProvider,
  sandboxId: string,
): Promise<string[]> {
  // 1. Check if /workspace itself is a git repository
  const rootCheck = await execGit(sandboxProvider, sandboxId, ".", "rev-parse --is-inside-work-tree");
  if (rootCheck.exitCode === 0 && rootCheck.stdout.trim() === "true") {
    return ["."];
  }

  // 2. Otherwise inspect depth-1 directories for Org-wide cross-repo clones (e.g. /workspace/todo-app)
  const entries = await sandboxProvider.listFiles(sandboxId, ".");
  const topDirs = entries
    .filter((e) => e.kind === "directory" && !e.path.includes("/") && !e.path.startsWith("."))
    .map((e) => e.path)
    .slice(0, 16);

  const repos: string[] = [];
  for (const dir of topDirs) {
    try {
      const check = await execGit(sandboxProvider, sandboxId, dir, "rev-parse --is-inside-work-tree");
      if (check.exitCode === 0 && check.stdout.trim() === "true") {
        repos.push(dir);
      }
    } catch {
      // Skip unreadable directories
    }
  }
  return repos;
}

async function resolveCompareBase(
  sandboxProvider: SandboxProvider,
  sandboxId: string,
  repoPath: string,
  baseBranch: string,
  scope: DiffScope,
): Promise<{
  branch: string;
  hasHead: boolean;
  compareRef?: string;
  baseRefLabel: string;
  aheadCount: number;
}> {
  const headRes = await execGit(sandboxProvider, sandboxId, repoPath, "rev-parse --verify HEAD");
  const hasHead = headRes.exitCode === 0;
  const branchRes = await execGit(sandboxProvider, sandboxId, repoPath, "rev-parse --abbrev-ref HEAD");
  const branch =
    branchRes.exitCode === 0 && branchRes.stdout.trim()
      ? branchRes.stdout.trim()
      : baseBranch || "main";

  if (!hasHead) {
    return {
      branch,
      hasHead: false,
      compareRef: undefined,
      baseRefLabel: "(initial)",
      aheadCount: 0,
    };
  }

  if (scope === "working") {
    return {
      branch,
      hasHead: true,
      compareRef: "HEAD",
      baseRefLabel: "HEAD",
      aheadCount: 0,
    };
  }

  const safeBase = isSafeGitRef(baseBranch) ? baseBranch : "main";
  const candidates: Array<{ ref: string; label: string }> = [
    { ref: `origin/${safeBase}`, label: `origin/${safeBase}` },
    { ref: safeBase, label: safeBase },
  ];
  if (safeBase !== "main") {
    candidates.push({ ref: "origin/main", label: "origin/main" }, { ref: "main", label: "main" });
  }
  if (safeBase !== "master") {
    candidates.push({ ref: "origin/master", label: "origin/master" }, { ref: "master", label: "master" });
  }

  for (const candidate of candidates) {
    const mb = await execGit(
      sandboxProvider,
      sandboxId,
      repoPath,
      `merge-base ${quoteShellArg(candidate.ref, sandboxProvider)} HEAD`,
    );
    const sha = mb.stdout.trim();
    if (mb.exitCode === 0 && isSafeGitRef(sha)) {
      const aheadRes = await execGit(
        sandboxProvider,
        sandboxId,
        repoPath,
        `rev-list --count ${quoteShellArg(`${sha}..HEAD`, sandboxProvider)}`,
      );
      const aheadCount = aheadRes.exitCode === 0 ? Number.parseInt(aheadRes.stdout.trim(), 10) || 0 : 0;
      return {
        branch,
        hasHead: true,
        compareRef: sha,
        baseRefLabel: candidate.label,
        aheadCount,
      };
    }
  }

  return {
    branch,
    hasHead: true,
    compareRef: "HEAD",
    baseRefLabel: "HEAD",
    aheadCount: 0,
  };
}

export async function inspectWorkspaceRepoChanges(
  sandboxProvider: SandboxProvider,
  sandboxId: string,
  repoPath: string,
  baseBranch: string,
  scope: DiffScope,
): Promise<WorkspaceRepoChanges> {
  const base = await resolveCompareBase(sandboxProvider, sandboxId, repoPath, baseBranch, scope);

  const statusMap = new Map<string, GitChangedFile["status"]>();
  const statsMap = new Map<string, { additions: number; deletions: number; isBinary?: boolean }>();

  const diffTarget = base.compareRef ? quoteShellArg(base.compareRef, sandboxProvider) : "--cached";

  const [nameStatusRes, numstatRes, untrackedRes] = await Promise.all([
    execGit(sandboxProvider, sandboxId, repoPath, `diff --name-status --no-renames ${diffTarget}`),
    execGit(sandboxProvider, sandboxId, repoPath, `diff --numstat --no-renames ${diffTarget}`),
    execGit(sandboxProvider, sandboxId, repoPath, "ls-files --others --exclude-standard"),
  ]);

  if (nameStatusRes.exitCode === 0) {
    for (const line of nameStatusRes.stdout.split(/\r?\n/)) {
      if (!line.trim()) continue;
      const tabIdx = line.indexOf("\t");
      if (tabIdx <= 0) continue;
      const code = line.slice(0, tabIdx).trim()[0]?.toUpperCase();
      const filePath = line.slice(tabIdx + 1).trim();
      if (!filePath) continue;
      const status: GitChangedFile["status"] =
        code === "A" || code === "D" || code === "R" ? code : "M";
      statusMap.set(filePath, status);
    }
  }

  if (numstatRes.exitCode === 0) {
    for (const line of numstatRes.stdout.split(/\r?\n/)) {
      if (!line.trim()) continue;
      const parts = line.split("\t");
      if (parts.length < 3) continue;
      const [addStr, delStr, ...rest] = parts;
      const filePath = rest.join("\t").trim();
      if (!filePath) continue;
      const isBinary = addStr === "-" || delStr === "-";
      statsMap.set(filePath, {
        additions: isBinary ? 0 : Number.parseInt(addStr, 10) || 0,
        deletions: isBinary ? 0 : Number.parseInt(delStr, 10) || 0,
        isBinary,
      });
      if (!statusMap.has(filePath)) {
        statusMap.set(filePath, "M");
      }
    }
  }

  const untrackedSet = new Set<string>();
  if (untrackedRes.exitCode === 0) {
    for (const line of untrackedRes.stdout.split(/\r?\n/)) {
      const filePath = line.trim();
      if (!filePath) continue;
      untrackedSet.add(filePath);
      if (!statusMap.has(filePath)) {
        statusMap.set(filePath, "?");
      }
    }
  }

  const files: GitChangedFile[] = [];
  let totalAdditions = 0;
  let totalDeletions = 0;

  for (const [relPath, status] of statusMap.entries()) {
    const stat = statsMap.get(relPath);
    const additions = stat?.additions ?? 0;
    const deletions = stat?.deletions ?? 0;
    totalAdditions += additions;
    totalDeletions += deletions;
    files.push({
      path: relPath,
      workspacePath: repoPath === "." ? relPath : `${repoPath}/${relPath}`,
      status,
      additions,
      deletions,
      ...(stat?.isBinary ? { isBinary: true } : {}),
      ...(untrackedSet.has(relPath) ? { untracked: true } : {}),
    });
  }

  files.sort((a, b) => a.path.localeCompare(b.path));

  return {
    repoPath,
    branch: base.branch,
    baseRef: base.baseRefLabel,
    aheadCount: base.aheadCount,
    scope,
    files,
    totalAdditions,
    totalDeletions,
  };
}

function buildSyntheticNewFileDiff(filePath: string, content: string): {
  diff: string;
  truncated: boolean;
} {
  let truncated = false;
  let body = content;
  if (body.length > MAX_DIFF_CHARS) {
    body = body.slice(0, MAX_DIFF_CHARS);
    truncated = true;
  }
  const lines = body.split(/\r?\n/);
  if (lines.length > 0 && lines[lines.length - 1] === "") {
    lines.pop();
  }
  const header = [
    `diff --git a/${filePath} b/${filePath}`,
    "new file mode 100644",
    "--- /dev/null",
    `+++ b/${filePath}`,
    `@@ -0,0 +1,${lines.length} @@`,
  ];
  return {
    diff: [...header, ...lines.map((l) => `+${l}`)].join("\n"),
    truncated,
  };
}

export async function getWorkspaceFileDiff(
  sandboxProvider: SandboxProvider,
  sandboxId: string,
  options: {
    repoPath: string;
    filePath: string;
    baseBranch: string;
    scope: DiffScope;
  },
): Promise<WorkspaceFileDiffResult> {
  const safeRepo = normalizeSafeWorkspacePath(options.repoPath, true);
  const safeFile = normalizeSafeWorkspacePath(options.filePath, false);
  const workspacePath = safeRepo === "." ? safeFile : `${safeRepo}/${safeFile}`;

  const base = await resolveCompareBase(
    sandboxProvider,
    sandboxId,
    safeRepo,
    options.baseBranch,
    options.scope,
  );
  const quotedFile = quoteShellArg(safeFile, sandboxProvider);

  // Check if file is untracked
  const untrackedCheck = await execGit(
    sandboxProvider,
    sandboxId,
    safeRepo,
    `ls-files --others --exclude-standard -- ${quotedFile}`,
  );
  const isUntracked = untrackedCheck.exitCode === 0 && untrackedCheck.stdout.trim().length > 0;

  if (isUntracked) {
    const rawContent = await sandboxProvider.readFile(sandboxId, workspacePath);
    if (rawContent.includes("\0")) {
      return {
        repoPath: safeRepo,
        path: safeFile,
        workspacePath,
        scope: options.scope,
        baseRef: base.baseRefLabel,
        status: "?",
        diff: "",
        isBinary: true,
        truncated: false,
      };
    }
    const cleanContent = redactProxyTokens(rawContent);
    const synthetic = buildSyntheticNewFileDiff(safeFile, cleanContent);
    return {
      repoPath: safeRepo,
      path: safeFile,
      workspacePath,
      scope: options.scope,
      baseRef: base.baseRefLabel,
      status: "?",
      diff: synthetic.diff,
      isBinary: false,
      truncated: synthetic.truncated,
    };
  }

  const diffTarget = base.compareRef ? quoteShellArg(base.compareRef, sandboxProvider) : "--cached";
  const [statusRes, diffRes] = await Promise.all([
    execGit(
      sandboxProvider,
      sandboxId,
      safeRepo,
      `diff --name-status --no-renames ${diffTarget} -- ${quotedFile}`,
    ),
    execGit(
      sandboxProvider,
      sandboxId,
      safeRepo,
      `diff --no-color --no-renames -U3 ${diffTarget} -- ${quotedFile}`,
    ),
  ]);

  const statusCode = statusRes.stdout.trim()[0]?.toUpperCase();
  const status: GitChangedFile["status"] =
    statusCode === "A" || statusCode === "D" || statusCode === "R" ? statusCode : "M";

  const rawDiff = redactProxyTokens(diffRes.stdout);
  const isBinary = /^Binary files .* differ$/m.test(rawDiff);
  const truncated = rawDiff.length > MAX_DIFF_CHARS;
  const diff = truncated ? rawDiff.slice(0, MAX_DIFF_CHARS) : rawDiff;

  return {
    repoPath: safeRepo,
    path: safeFile,
    workspacePath,
    scope: options.scope,
    baseRef: base.baseRefLabel,
    status,
    diff,
    isBinary,
    truncated,
  };
}

export async function readSafeWorkspaceFile(
  sandboxProvider: SandboxProvider,
  sandboxId: string,
  filePath: string,
): Promise<WorkspaceFileContentResult> {
  const safePath = normalizeSafeWorkspacePath(filePath, false);
  const raw = await sandboxProvider.readFile(sandboxId, safePath);
  if (raw.includes("\0")) {
    return {
      path: safePath,
      content: "",
      lineCount: 0,
      isBinary: true,
      truncated: false,
    };
  }
  const clean = redactProxyTokens(raw);
  const truncated = clean.length > MAX_FILE_CHARS;
  const content = truncated ? clean.slice(0, MAX_FILE_CHARS) : clean;
  const lineCount = content === "" ? 0 : content.split(/\r?\n/).length;
  return {
    path: safePath,
    content,
    lineCount,
    isBinary: false,
    truncated,
  };
}
