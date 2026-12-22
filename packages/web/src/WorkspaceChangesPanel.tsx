import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ChevronDown,
  ChevronRight,
  FileCode2,
  Folder,
  FolderOpen,
  GitBranch,
  GitCompare,
  GitPullRequest,
  MessageSquarePlus,
  Play,
  RefreshCw,
  Search,
  Sparkles,
} from "lucide-react";
import {
  fetchWorkspaceChanges,
  fetchWorkspaceFileDiff,
  fetchWorkspaceFiles,
  readWorkspaceFile,
} from "./api.ts";
import type {
  GitChangedFile,
  SessionRecord,
  WorkspaceChangesResponse,
  WorkspaceFileContentResponse,
  WorkspaceFileDiffResponse,
  WorkspaceFileEntry,
  WorkspaceFilesResponse,
} from "./types.ts";

interface TreeNode {
  name: string;
  path: string;
  kind: "file" | "directory";
  size?: number;
  children: TreeNode[];
}

function buildFileTree(entries: WorkspaceFileEntry[]): TreeNode[] {
  const root: TreeNode[] = [];
  const dirMap = new Map<string, TreeNode>();

  const ensureDir = (dirPath: string): TreeNode => {
    const existing = dirMap.get(dirPath);
    if (existing) return existing;
    const parts = dirPath.split("/");
    const name = parts[parts.length - 1];
    const node: TreeNode = { name, path: dirPath, kind: "directory", children: [] };
    dirMap.set(dirPath, node);
    if (parts.length === 1) {
      root.push(node);
    } else {
      const parent = ensureDir(parts.slice(0, -1).join("/"));
      parent.children.push(node);
    }
    return node;
  };

  for (const entry of entries) {
    if (entry.kind === "directory") {
      ensureDir(entry.path);
    } else {
      const parts = entry.path.split("/");
      const name = parts[parts.length - 1];
      const fileNode: TreeNode = {
        name,
        path: entry.path,
        kind: "file",
        size: entry.size,
        children: [],
      };
      if (parts.length === 1) {
        root.push(fileNode);
      } else {
        const parent = ensureDir(parts.slice(0, -1).join("/"));
        parent.children.push(fileNode);
      }
    }
  }

  const sortNodes = (nodes: TreeNode[]) => {
    nodes.sort((a, b) => {
      if (a.kind !== b.kind) return a.kind === "directory" ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
    for (const n of nodes) {
      if (n.children.length > 0) sortNodes(n.children);
    }
  };
  sortNodes(root);
  return root;
}

function statusBadgeStyle(status: GitChangedFile["status"]): string {
  switch (status) {
    case "A":
    case "?":
      return "border-emerald-500/40 bg-emerald-500/15 text-emerald-300";
    case "D":
      return "border-rose-500/40 bg-rose-500/15 text-rose-300";
    case "R":
      return "border-sky-500/40 bg-sky-500/15 text-sky-300";
    default:
      return "border-amber-500/40 bg-amber-500/15 text-amber-300";
  }
}

function splitPathParts(filePath: string): { dir: string; name: string } {
  const idx = filePath.lastIndexOf("/");
  if (idx < 0) return { dir: "", name: filePath };
  return { dir: filePath.slice(0, idx), name: filePath.slice(idx + 1) };
}

function formatSize(bytes?: number): string {
  if (bytes === undefined) return "";
  if (bytes < 1024) return `${bytes} B`;
  return `${(bytes / 1024).toFixed(1)} KB`;
}

export function WorkspaceChangesPanel({
  actorId,
  sessionId,
  sandboxStatus,
  refreshNonce,
  onOpenDiff,
  onOpenFile,
  onMentionFile,
  onQuickPrompt,
  onError,
}: {
  actorId: string;
  sessionId: string;
  sandboxStatus: SessionRecord["sandboxStatus"];
  refreshNonce: number;
  onOpenDiff: (diff: WorkspaceFileDiffResponse) => void;
  onOpenFile: (file: WorkspaceFileContentResponse) => void;
  onMentionFile?: (workspacePath: string) => void;
  onQuickPrompt?: (prompt: string) => void;
  onError: (message: string) => void;
}) {
  const [mode, setMode] = useState<"diff" | "files">("diff");
  const [changes, setChanges] = useState<WorkspaceChangesResponse | null>(null);
  const [filesData, setFilesData] = useState<WorkspaceFilesResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [openingPath, setOpeningPath] = useState<string | null>(null);
  const [fileQuery, setFileQuery] = useState("");
  const [expandedDirs, setExpandedDirs] = useState<Set<string>>(new Set());
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;

  const loadChanges = useCallback(
    async (wake = false) => {
      setLoading(true);
      try {
        const res = await fetchWorkspaceChanges(actorId, sessionId, { scope: "branch", wake });
        setChanges(res);
      } catch (err) {
        onErrorRef.current(err instanceof Error ? err.message : String(err));
      } finally {
        setLoading(false);
      }
    },
    [actorId, sessionId],
  );

  const loadFiles = useCallback(
    async (wake = false) => {
      setLoading(true);
      try {
        const res = await fetchWorkspaceFiles(actorId, sessionId, { dir: ".", wake });
        setFilesData(res);
        // Auto-expand top-level folders so key project directories are immediately visible
        if (res.loaded) {
          setExpandedDirs((prev) => {
            if (prev.size > 0) return prev;
            const next = new Set<string>();
            for (const entry of res.entries) {
              if (entry.kind === "directory" && !entry.path.includes("/")) {
                next.add(entry.path);
              }
            }
            return next;
          });
        }
      } catch (err) {
        onErrorRef.current(err instanceof Error ? err.message : String(err));
      } finally {
        setLoading(false);
      }
    },
    [actorId, sessionId],
  );

  // Reset cached state when switching sessions
  useEffect(() => {
    setChanges(null);
    setFilesData(null);
    setFileQuery("");
    setExpandedDirs(new Set());
  }, [sessionId]);

  useEffect(() => {
    if (mode === "diff") {
      void loadChanges(false);
    } else {
      void loadFiles(false);
    }
  }, [mode, loadChanges, loadFiles, refreshNonce, sandboxStatus]);

  async function handleClickDiffFile(repoPath: string, file: GitChangedFile) {
    setOpeningPath(file.workspacePath);
    try {
      const diff = await fetchWorkspaceFileDiff(actorId, sessionId, {
        repoPath,
        filePath: file.path,
        scope: "branch",
      });
      onOpenDiff(diff);
    } catch (err) {
      onErrorRef.current(err instanceof Error ? err.message : String(err));
    } finally {
      setOpeningPath(null);
    }
  }

  async function handleClickWorkspaceFile(filePath: string) {
    setOpeningPath(filePath);
    try {
      const data = await readWorkspaceFile(actorId, sessionId, filePath);
      onOpenFile(data);
    } catch (err) {
      onErrorRef.current(err instanceof Error ? err.message : String(err));
    } finally {
      setOpeningPath(null);
    }
  }

  const fileTree = useMemo(
    () => buildFileTree(filesData?.entries ?? []),
    [filesData?.entries],
  );

  const flatMatchedFiles = useMemo(() => {
    const q = fileQuery.trim().toLowerCase();
    if (!q) return null;
    return (filesData?.entries ?? []).filter(
      (e) => e.kind === "file" && e.path.toLowerCase().includes(q),
    );
  }, [filesData?.entries, fileQuery]);

  const toggleDir = (dirPath: string) => {
    setExpandedDirs((prev) => {
      const next = new Set(prev);
      if (next.has(dirPath)) next.delete(dirPath);
      else next.add(dirPath);
      return next;
    });
  };

  const renderTreeNodes = (nodes: TreeNode[], depth = 0) =>
    nodes.map((node) => {
      if (node.kind === "directory") {
        const isOpen = expandedDirs.has(node.path);
        return (
          <div key={node.path}>
            <button
              type="button"
              onClick={() => toggleDir(node.path)}
              style={{ paddingLeft: `${depth * 12 + 6}px` }}
              className="flex w-full items-center gap-1.5 rounded-md py-1 pr-2 text-left text-[11px] text-slate-300 hover:bg-slate-800/70 hover:text-white"
            >
              {isOpen ? (
                <ChevronDown className="h-3 w-3 shrink-0 text-slate-500" />
              ) : (
                <ChevronRight className="h-3 w-3 shrink-0 text-slate-500" />
              )}
              {isOpen ? (
                <FolderOpen className="h-3.5 w-3.5 shrink-0 text-indigo-400" />
              ) : (
                <Folder className="h-3.5 w-3.5 shrink-0 text-indigo-400/80" />
              )}
              <span className="truncate font-medium">{node.name}</span>
            </button>
            {isOpen && node.children.length > 0 && renderTreeNodes(node.children, depth + 1)}
          </div>
        );
      }

      const isOpening = openingPath === node.path;
      return (
        <button
          key={node.path}
          type="button"
          disabled={isOpening}
          onClick={() => void handleClickWorkspaceFile(node.path)}
          style={{ paddingLeft: `${depth * 12 + 22}px` }}
          className="flex w-full items-center justify-between gap-2 rounded-md py-1 pr-2 text-left text-[11px] text-slate-300 hover:bg-slate-800/70 hover:text-white disabled:opacity-50"
        >
          <span className="flex min-w-0 items-center gap-1.5">
            <FileCode2 className="h-3.5 w-3.5 shrink-0 text-slate-400" />
            <span className="truncate">{node.name}</span>
          </span>
          <span className="shrink-0 text-[10px] text-slate-500">{formatSize(node.size)}</span>
        </button>
      );
    });

  const activeData = mode === "diff" ? changes : filesData;
  const totalChangedFiles = (changes?.repos ?? []).reduce((sum, r) => sum + r.files.length, 0);

  return (
    <div className="space-y-3">
      {/* Sub-mode switcher + Refresh */}
      <div className="flex items-center gap-1.5">
        <div className="grid flex-1 grid-cols-2 gap-1 rounded-lg bg-slate-950 p-1 text-[11px]">
          <button
            type="button"
            onClick={() => setMode("diff")}
            className={`inline-flex items-center justify-center gap-1 rounded-md py-1 font-medium transition ${
              mode === "diff" ? "bg-slate-800 text-white" : "text-slate-400 hover:text-slate-200"
            }`}
          >
            <GitCompare className="h-3 w-3" />
            差分{changes?.loaded ? ` (${totalChangedFiles})` : ""}
          </button>
          <button
            type="button"
            onClick={() => setMode("files")}
            className={`inline-flex items-center justify-center gap-1 rounded-md py-1 font-medium transition ${
              mode === "files" ? "bg-slate-800 text-white" : "text-slate-400 hover:text-slate-200"
            }`}
          >
            <Folder className="h-3 w-3" />
            ファイル
          </button>
        </div>
        <button
          type="button"
          disabled={loading}
          onClick={() => {
            const shouldWake = Boolean(activeData && !activeData.loaded);
            if (mode === "diff") void loadChanges(shouldWake);
            else void loadFiles(shouldWake);
          }}
          title="最新の状態に更新"
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-slate-800 bg-slate-950 text-slate-400 hover:border-slate-700 hover:text-white disabled:opacity-40"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
        </button>
      </div>

      {/* Paused / Stopped lazy wake prompt */}
      {activeData && !activeData.loaded ? (
        <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-4 text-center">
          <div className="text-xs font-medium text-slate-200">
            {activeData.sandboxStatus === "paused"
              ? "作業環境は休止中です"
              : activeData.sandboxStatus === "stopped"
                ? "作業環境は停止中です"
                : activeData.sandboxStatus === "creating"
                  ? "作業環境を準備中です"
                  : "作業環境を読み込んでいません"}
          </div>
          <button
            type="button"
            disabled={loading}
            onClick={() => (mode === "diff" ? void loadChanges(true) : void loadFiles(true))}
            className="mt-3 inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-[11px] font-medium text-white hover:bg-indigo-500 disabled:opacity-40"
          >
            <Play className="h-3 w-3" />
            {loading
              ? "読み込み中..."
              : activeData.sandboxStatus === "creating"
                ? "再読み込み"
                : "再開して読み込む"}
          </button>
        </div>
      ) : mode === "diff" ? (
        <>
          {!changes && loading ? (
            <div className="py-8 text-center text-xs text-slate-500">差分を取得中...</div>
          ) : (changes?.repos ?? []).length === 0 ? (
            <div className="rounded-xl border border-dashed border-slate-800 p-4 text-center text-[11px] text-slate-500">
              Git リポジトリがまだありません。
              <br />
              「ファイル」タブから確認できます。
            </div>
          ) : (
            <div className="space-y-3">
              {changes!.repos.map((repo) => (
                <div
                  key={repo.repoPath}
                  className="overflow-hidden rounded-xl border border-slate-800 bg-slate-950/60"
                >
                  <div className="border-b border-slate-800/80 bg-slate-900/60 px-3 py-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate font-mono text-[11px] font-semibold text-slate-100">
                        {repo.repoPath === "." ? "ルート" : repo.repoPath}
                      </span>
                      <span className="shrink-0 font-mono text-[10px]">
                        <span className="text-emerald-400">+{repo.totalAdditions}</span>{" "}
                        <span className="text-rose-400">-{repo.totalDeletions}</span>
                      </span>
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-2 text-[10px] text-slate-400">
                      <span className="inline-flex items-center gap-1 text-indigo-300">
                        <GitBranch className="h-3 w-3" />
                        {repo.branch}
                      </span>
                      <span>比較元: {repo.baseRef}</span>
                      {repo.aheadCount > 0 && (
                        <span className="rounded bg-indigo-500/15 px-1.5 py-0.5 text-indigo-300">
                          {repo.aheadCount} 件のコミット
                        </span>
                      )}
                    </div>
                    {onQuickPrompt && (repo.files.length > 0 || repo.aheadCount > 0) && (
                      <div className="mt-2 flex flex-wrap items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => {
                            const target = repo.repoPath === "." ? "現在の変更" : `\`${repo.repoPath}\` の変更`;
                            onQuickPrompt(
                              `/unslop ${target}（${repo.branch} vs ${repo.baseRef}）を清掃・テスト検証して、問題なければ PR を作成してください。`,
                            );
                          }}
                          className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-emerald-500/40 bg-emerald-500/12 px-2 py-1 text-[10px] font-medium text-emerald-200 transition hover:bg-emerald-500/22"
                        >
                          <GitPullRequest className="h-3 w-3 shrink-0" />
                          <span>整理して PR 作成</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            const target = repo.repoPath === "." ? "現在の差分" : `\`${repo.repoPath}\` の差分`;
                            onQuickPrompt(
                              `/review ${target}（${repo.branch} vs ${repo.baseRef}）をレビューして、バグや改善点があれば指摘してください。`,
                            );
                          }}
                          className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-indigo-500/40 bg-indigo-500/12 px-2 py-1 text-[10px] font-medium text-indigo-200 transition hover:bg-indigo-500/22"
                        >
                          <Sparkles className="h-3 w-3 shrink-0" />
                          <span>差分レビュー</span>
                        </button>
                      </div>
                    )}
                  </div>

                  {repo.files.length === 0 ? (
                    <div className="px-3 py-4 text-center text-[11px] text-slate-500">
                      ベースブランチからの差分はありません
                    </div>
                  ) : (
                    <div className="divide-y divide-slate-800/60">
                      {repo.files.map((file) => {
                        const { dir, name } = splitPathParts(file.path);
                        const isOpening = openingPath === file.workspacePath;
                        return (
                          <div
                            key={file.path}
                            className="group flex items-center gap-1 pr-1.5 transition hover:bg-slate-800/60"
                          >
                            <button
                              type="button"
                              disabled={isOpening}
                              onClick={() => void handleClickDiffFile(repo.repoPath, file)}
                              className="flex min-w-0 flex-1 items-center justify-between gap-2 px-2.5 py-2 text-left disabled:opacity-50"
                            >
                              <div className="flex min-w-0 items-center gap-2">
                                <span
                                  className={`inline-flex h-4 w-4 shrink-0 items-center justify-center rounded border font-mono text-[10px] font-bold ${statusBadgeStyle(file.status)}`}
                                >
                                  {file.status}
                                </span>
                                <div className="min-w-0">
                                  <div className="truncate font-mono text-[11px] font-medium text-slate-100">
                                    {name}
                                  </div>
                                  {dir && (
                                    <div className="truncate font-mono text-[10px] text-slate-500">
                                      {dir}
                                    </div>
                                  )}
                                </div>
                              </div>
                              <div className="shrink-0 font-mono text-[10px]">
                                {file.isBinary ? (
                                  <span className="text-slate-500">バイナリ</span>
                                ) : file.untracked ? (
                                  <span className="text-emerald-400">新規</span>
                                ) : (
                                  <>
                                    {file.additions > 0 && (
                                      <span className="text-emerald-400">+{file.additions}</span>
                                    )}{" "}
                                    {file.deletions > 0 && (
                                      <span className="text-rose-400">-{file.deletions}</span>
                                    )}
                                  </>
                                )}
                              </div>
                            </button>
                            {onMentionFile && (
                              <button
                                type="button"
                                title={`${file.workspacePath} への修正指示をチャット欄へ入力`}
                                aria-label={`${file.path} に修正指示`}
                                onClick={() => onMentionFile(file.workspacePath)}
                                className="shrink-0 rounded-md p-1 text-slate-500 opacity-70 transition hover:bg-indigo-500/20 hover:text-indigo-200 group-hover:opacity-100"
                              >
                                <MessageSquarePlus className="h-3.5 w-3.5" />
                              </button>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </>
      ) : (
        /* Files Browser Mode */
        <div className="space-y-2.5">
          <div className="relative">
            <Search className="pointer-events-none absolute top-2 left-2.5 h-3.5 w-3.5 text-slate-500" />
            <input
              type="text"
              value={fileQuery}
              onChange={(e) => setFileQuery(e.target.value)}
              placeholder="ファイル名で絞り込み..."
              className="w-full rounded-lg border border-slate-800 bg-slate-950 py-1.5 pr-3 pl-8 text-[11px] text-slate-200 placeholder:text-slate-500 focus:border-indigo-500 focus:outline-none"
            />
          </div>

          {!filesData && loading ? (
            <div className="py-8 text-center text-xs text-slate-500">ファイル一覧を取得中...</div>
          ) : flatMatchedFiles ? (
            flatMatchedFiles.length === 0 ? (
              <div className="py-6 text-center text-[11px] text-slate-500">
                該当するファイルはありません
              </div>
            ) : (
              <div className="space-y-0.5 rounded-xl border border-slate-800 bg-slate-950/60 p-1.5">
                {flatMatchedFiles.map((entry) => (
                  <button
                    key={entry.path}
                    type="button"
                    disabled={openingPath === entry.path}
                    onClick={() => void handleClickWorkspaceFile(entry.path)}
                    className="flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-[11px] text-slate-300 hover:bg-slate-800/70 hover:text-white disabled:opacity-50"
                  >
                    <span className="flex min-w-0 items-center gap-1.5 font-mono">
                      <FileCode2 className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                      <span className="truncate">{entry.path}</span>
                    </span>
                    <span className="shrink-0 text-[10px] text-slate-500">
                      {formatSize(entry.size)}
                    </span>
                  </button>
                ))}
              </div>
            )
          ) : fileTree.length === 0 ? (
            <div className="rounded-xl border border-dashed border-slate-800 p-4 text-center text-[11px] text-slate-500">
              ワークスペースにファイルがまだありません
            </div>
          ) : (
            <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-1.5">
              {renderTreeNodes(fileTree)}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
