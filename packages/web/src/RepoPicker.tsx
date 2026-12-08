import { useEffect, useMemo, useRef, useState } from "react";
import {
  Check,
  ChevronDown,
  FolderGit2,
  GitBranch,
  Globe,
  Lock,
  RefreshCw,
  Search,
  X,
} from "lucide-react";
import type { GitHubRepoOption } from "./types.ts";

const REPO_SLUG_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

export interface RepoPickerProps {
  value: string;
  repos: GitHubRepoOption[];
  configured: boolean;
  loading: boolean;
  error?: string | null;
  onSelect: (repoFullName: string, defaultBranch?: string) => void;
  onRefresh: () => void;
}

export function RepoPicker({
  value,
  repos,
  configured,
  loading,
  error,
  onSelect,
  onRefresh,
}: RepoPickerProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const containerRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    const onMouseDown = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", onMouseDown);
    document.addEventListener("keydown", onKeyDown);
    setTimeout(() => searchInputRef.current?.focus(), 0);
    return () => {
      document.removeEventListener("mousedown", onMouseDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  const trimmedQuery = query.trim();
  const filteredRepos = useMemo(() => {
    if (!trimmedQuery) return repos;
    const q = trimmedQuery.toLowerCase();
    return repos.filter(
      (r) =>
        r.fullName.toLowerCase().includes(q) ||
        (r.description?.toLowerCase().includes(q) ?? false),
    );
  }, [repos, trimmedQuery]);

  const exactMatchInList = useMemo(
    () =>
      Boolean(
        trimmedQuery &&
          repos.some((r) => r.fullName.toLowerCase() === trimmedQuery.toLowerCase()),
      ),
    [repos, trimmedQuery],
  );
  const canUseCustomSlug =
    Boolean(trimmedQuery) &&
    REPO_SLUG_RE.test(trimmedQuery) &&
    !trimmedQuery.includes("..") &&
    !exactMatchInList;

  const selectedRepo = useMemo(
    () => repos.find((r) => r.fullName.toLowerCase() === value.trim().toLowerCase()),
    [repos, value],
  );

  const handleChoose = (fullName: string, defaultBranch?: string) => {
    onSelect(fullName, defaultBranch);
    setOpen(false);
    setQuery("");
  };

  return (
    <div ref={containerRef} className="relative">
      <div className="inline-flex items-center">
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          title="事前 clone する GitHub リポジトリを選択（未指定なら Org 横断モード）"
          className={`inline-flex max-w-[230px] items-center gap-1.5 rounded-lg border px-2 py-1 text-[11px] transition ${
            value.trim()
              ? "border-indigo-500/40 bg-indigo-500/10 text-indigo-200 hover:bg-indigo-500/20"
              : "border-slate-800 bg-slate-900 text-slate-300 hover:border-slate-700 hover:text-white"
          } ${value.trim() ? "rounded-r-none border-r-0" : ""}`}
        >
          <FolderGit2 className="h-3 w-3 shrink-0 text-indigo-400" />
          <span className="truncate font-mono">
            {value.trim() ? value.trim() : "リポ: Org 横断"}
          </span>
          {!value.trim() && (
            <ChevronDown className="h-3 w-3 shrink-0 text-slate-500" />
          )}
        </button>

        {value.trim() && (
          <button
            type="button"
            onClick={() => onSelect("", "main")}
            title="リポジトリ指定を解除（Org 横断モードに戻す）"
            aria-label="リポジトリ指定を解除"
            className="inline-flex items-center rounded-r-lg border border-indigo-500/40 bg-indigo-500/10 px-1.5 py-1 text-indigo-300 hover:bg-indigo-500/25 hover:text-white"
          >
            <X className="h-3 w-3" />
          </button>
        )}
      </div>

      {open && (
        <div className="absolute left-0 z-40 mt-1.5 w-80 max-w-[calc(100vw-2rem)] overflow-hidden rounded-xl border border-slate-700/90 bg-slate-900 shadow-2xl">
          {/* Search + Refresh bar */}
          <div className="flex items-center gap-1.5 border-b border-slate-800 bg-slate-950/80 px-2.5 py-2">
            <Search className="h-3.5 w-3.5 shrink-0 text-slate-500" />
            <input
              ref={searchInputRef}
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  if (filteredRepos.length === 1) {
                    handleChoose(filteredRepos[0].fullName, filteredRepos[0].defaultBranch);
                  } else if (canUseCustomSlug) {
                    handleChoose(trimmedQuery);
                  }
                }
              }}
              placeholder="リポジトリ名で検索 (owner/repo)..."
              className="min-w-0 flex-1 bg-transparent text-xs text-white placeholder:text-slate-500 focus:outline-none"
            />
            <button
              type="button"
              onClick={onRefresh}
              disabled={loading}
              title="GitHub からリポジトリ一覧を再取得"
              className="rounded-md p-1 text-slate-400 hover:bg-slate-800 hover:text-white disabled:opacity-40"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
            </button>
          </div>

          <div className="max-h-72 overflow-y-auto p-1.5 text-xs">
            {/* Org-wide (no pre-cloned repo) option */}
            <button
              type="button"
              onClick={() => handleChoose("", "main")}
              className={`flex w-full items-start justify-between gap-2 rounded-lg px-2.5 py-2 text-left transition ${
                !value.trim()
                  ? "bg-indigo-500/15 text-white"
                  : "text-slate-300 hover:bg-slate-800/80"
              }`}
            >
              <div className="min-w-0">
                <div className="flex items-center gap-1.5 font-medium">
                  <Globe className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                  <span>未指定（Org 横断モード）</span>
                </div>
                <div className="mt-0.5 text-[10px] text-slate-400">
                  空のワークスペースで開始し、必要なリポを会話中に clone
                </div>
              </div>
              {!value.trim() && <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-indigo-400" />}
            </button>

            <div className="my-1 border-t border-slate-800/80" />

            {error && (
              <div className="mb-1.5 rounded-lg border border-amber-500/30 bg-amber-950/40 px-2.5 py-1.5 text-[10px] text-amber-200">
                GitHub 一覧の取得に失敗しました: {error}
              </div>
            )}

            {loading && repos.length === 0 ? (
              <div className="px-3 py-5 text-center text-[11px] text-slate-400">
                リポジトリ一覧を読み込み中...
              </div>
            ) : !configured ? (
              <div className="px-3 py-3 text-[11px] leading-relaxed text-slate-400">
                GitHub PAT が未設定のため一覧を取得できません。上の欄に{" "}
                <code className="text-slate-300">owner/repo</code> を直接入力して指定できます。
              </div>
            ) : filteredRepos.length === 0 && !canUseCustomSlug ? (
              <div className="px-3 py-4 text-center text-[11px] text-slate-500">
                {trimmedQuery
                  ? `「${trimmedQuery}」に一致するリポジトリがありません`
                  : "アクセス可能なリポジトリが見つかりません"}
              </div>
            ) : (
              <div className="space-y-0.5">
                {filteredRepos.map((repo) => {
                  const isSelected =
                    value.trim().toLowerCase() === repo.fullName.toLowerCase();
                  return (
                    <button
                      key={repo.fullName}
                      type="button"
                      onClick={() => handleChoose(repo.fullName, repo.defaultBranch)}
                      className={`flex w-full items-start justify-between gap-2 rounded-lg px-2.5 py-2 text-left transition ${
                        isSelected
                          ? "bg-indigo-500/15 text-white"
                          : "text-slate-200 hover:bg-slate-800/80"
                      }`}
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          {repo.private ? (
                            <Lock className="h-3 w-3 shrink-0 text-amber-400/90" />
                          ) : (
                            <Globe className="h-3 w-3 shrink-0 text-slate-400" />
                          )}
                          <span className="truncate font-mono text-[11px] font-medium">
                            {repo.fullName}
                          </span>
                          {repo.archived && (
                            <span className="shrink-0 rounded border border-slate-700 bg-slate-800 px-1 text-[9px] text-slate-400">
                              archived
                            </span>
                          )}
                        </div>
                        <div className="mt-0.5 flex items-center gap-2 text-[10px] text-slate-400">
                          <span className="inline-flex shrink-0 items-center gap-0.5 font-mono text-slate-500">
                            <GitBranch className="h-2.5 w-2.5" />
                            {repo.defaultBranch}
                          </span>
                          {repo.description && (
                            <span className="truncate">{repo.description}</span>
                          )}
                        </div>
                      </div>
                      {isSelected && (
                        <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-indigo-400" />
                      )}
                    </button>
                  );
                })}
              </div>
            )}

            {/* Manual fallback for custom owner/repo slug */}
            {canUseCustomSlug && (
              <div className="mt-1 border-t border-slate-800/80 pt-1">
                <button
                  type="button"
                  onClick={() => handleChoose(trimmedQuery)}
                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-[11px] text-indigo-300 hover:bg-indigo-500/15"
                >
                  <FolderGit2 className="h-3.5 w-3.5 shrink-0" />
                  <span className="truncate">
                    <code className="font-mono font-semibold">{trimmedQuery}</code> を直接指定
                  </span>
                </button>
              </div>
            )}

            {selectedRepo && (
              <div className="mt-1 border-t border-slate-800/80 px-2.5 pt-1.5 pb-0.5 text-[10px] text-slate-500">
                選択中: {selectedRepo.fullName}（既定ブランチ: {selectedRepo.defaultBranch}）
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
