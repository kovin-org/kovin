import { AtSign, FileCode2, Loader2 } from "lucide-react";
import type { WorkspaceFileEntry } from "./types.ts";

export interface AtFileMentionContext {
  active: boolean;
  query: string;
  replaceStart: number;
  replaceEnd: number;
  items: WorkspaceFileEntry[];
}

const MAX_SUGGESTIONS = 12;

function splitFilePath(filePath: string): { dir: string; base: string } {
  const idx = filePath.lastIndexOf("/");
  if (idx < 0) return { dir: "", base: filePath };
  return { dir: filePath.slice(0, idx), base: filePath.slice(idx + 1) };
}

function formatBytes(bytes?: number): string {
  if (bytes === undefined) return "";
  if (bytes < 1024) return `${bytes} B`;
  return `${(bytes / 1024).toFixed(1)} KB`;
}

/**
 * Detect an active `@<query>` workspace file mention immediately before `cursorPos`.
 * Requires `@` to start the input or follow whitespace/opening punctuation so emails like
 * `alice@kovin.jp` never falsely trigger the popup.
 */
export function getAtFileMentionContext(
  text: string,
  cursorPos: number,
  entries: WorkspaceFileEntry[],
): AtFileMentionContext {
  const safeCursor = Math.max(0, Math.min(cursorPos, text.length));
  const before = text.slice(0, safeCursor);
  const match = before.match(/(?:^|[\s([{"'「『（])@([^\s@`]*)$/);
  if (!match) {
    return { active: false, query: "", replaceStart: 0, replaceEnd: 0, items: [] };
  }

  const query = match[1] ?? "";
  const replaceStart = safeCursor - query.length - 1; // index of '@'
  const replaceEnd = safeCursor;
  const q = query.toLowerCase();

  const files = entries.filter((e) => e.kind === "file");
  const scored: Array<{ entry: WorkspaceFileEntry; score: number }> = [];

  for (const entry of files) {
    const pathLower = entry.path.toLowerCase();
    const { base } = splitFilePath(pathLower);
    if (!q) {
      scored.push({ entry, score: 0 });
      continue;
    }
    if (base.startsWith(q)) {
      scored.push({ entry, score: 0 });
    } else if (base.includes(q)) {
      scored.push({ entry, score: 1 });
    } else if (pathLower.includes(q)) {
      scored.push({ entry, score: 2 });
    }
  }

  scored.sort((a, b) => {
    if (a.score !== b.score) return a.score - b.score;
    if (a.entry.path.length !== b.entry.path.length) {
      return a.entry.path.length - b.entry.path.length;
    }
    return a.entry.path.localeCompare(b.entry.path);
  });

  return {
    active: true,
    query,
    replaceStart,
    replaceEnd,
    items: scored.slice(0, MAX_SUGGESTIONS).map((s) => s.entry),
  };
}

export function applyAtFileMention(
  text: string,
  range: { replaceStart: number; replaceEnd: number },
  filePath: string,
): { nextText: string; nextCursor: number } {
  const before = text.slice(0, range.replaceStart);
  const after = text.slice(range.replaceEnd);
  const needsSpace = after.length === 0 || !/^\s/.test(after);
  const insertion = `\`${filePath}\`${needsSpace ? " " : ""}`;
  return {
    nextText: `${before}${insertion}${after}`,
    nextCursor: before.length + insertion.length,
  };
}

export interface FileMentionMenuProps {
  items: WorkspaceFileEntry[];
  activeIndex: number;
  loading?: boolean;
  sandboxPaused?: boolean;
  query: string;
  onHoverIndex: (idx: number) => void;
  onSelect: (entry: WorkspaceFileEntry) => void;
}

export function FileMentionMenu({
  items,
  activeIndex,
  loading,
  sandboxPaused,
  query,
  onHoverIndex,
  onSelect,
}: FileMentionMenuProps) {
  return (
    <div
      role="listbox"
      aria-label="ワークスペースファイル補完"
      className="absolute right-0 bottom-full left-0 z-40 mb-2 max-h-72 overflow-y-auto rounded-xl border border-slate-700/90 bg-slate-900/98 p-1.5 shadow-2xl backdrop-blur"
    >
      <div className="flex items-center justify-between gap-2 px-2.5 py-1 text-[10px] font-medium text-slate-400">
        <span className="inline-flex items-center gap-1">
          <AtSign className="h-3 w-3 text-sky-400" />
          ワークスペースのファイルを指定
        </span>
        <span className="shrink-0 font-mono text-[9px] text-slate-500">
          ↑↓ 選択 · Tab/Enter 決定 · Esc 閉じる
        </span>
      </div>

      {loading ? (
        <div className="flex items-center gap-2 px-3 py-3 text-[11px] text-slate-400">
          <Loader2 className="h-3.5 w-3.5 animate-spin text-sky-400" />
          <span>ファイル一覧を読み込み中...</span>
        </div>
      ) : sandboxPaused ? (
        <div className="px-3 py-2.5 text-[11px] text-amber-300/90">
          作業環境が休止中のためファイル一覧を取得できません。「変更 → ファイル」タブから起動すると補完できます。
        </div>
      ) : items.length === 0 ? (
        <div className="px-3 py-2.5 text-[11px] text-slate-500">
          {query ? `「${query}」に一致するファイルが見つかりません。` : "ファイルが見つかりません。"}
        </div>
      ) : (
        <div className="mt-0.5 space-y-0.5">
          {items.map((entry, idx) => {
            const isSelected = idx === activeIndex;
            const { dir, base } = splitFilePath(entry.path);
            return (
              <button
                key={entry.path}
                type="button"
                role="option"
                aria-selected={isSelected}
                onMouseEnter={() => onHoverIndex(idx)}
                onMouseDown={(e) => {
                  e.preventDefault();
                  onSelect(entry);
                }}
                className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left transition ${
                  isSelected
                    ? "bg-sky-600/25 ring-1 ring-sky-500/50"
                    : "hover:bg-slate-800/70"
                }`}
              >
                <div className="flex min-w-0 flex-1 items-center gap-2">
                  <FileCode2 className="h-3.5 w-3.5 shrink-0 text-sky-400/90" />
                  <div className="min-w-0">
                    <div className="truncate font-mono text-[11.5px] font-semibold text-white">
                      {base}
                    </div>
                    {dir && (
                      <div className="truncate font-mono text-[10px] text-slate-400">
                        {dir}
                      </div>
                    )}
                  </div>
                </div>
                {entry.size !== undefined && (
                  <span className="shrink-0 font-mono text-[10px] text-slate-500">
                    {formatBytes(entry.size)}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
