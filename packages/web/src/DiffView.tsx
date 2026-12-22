import { useMemo } from "react";

interface ParsedDiffRow {
  kind: "hunk" | "add" | "del" | "context" | "meta";
  oldLine?: number;
  newLine?: number;
  prefix: string;
  text: string;
}

const HUNK_HEADER_RE = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/;

function parseUnifiedDiff(diffText: string): ParsedDiffRow[] {
  const rows: ParsedDiffRow[] = [];
  let oldNum = 0;
  let newNum = 0;
  let seenHunk = false;

  for (const rawLine of diffText.split(/\r?\n/)) {
    const hunkMatch = rawLine.match(HUNK_HEADER_RE);
    if (hunkMatch) {
      seenHunk = true;
      oldNum = Number.parseInt(hunkMatch[1], 10);
      newNum = Number.parseInt(hunkMatch[2], 10);
      rows.push({
        kind: "hunk",
        prefix: "",
        text: rawLine,
      });
      continue;
    }

    if (!seenHunk) {
      // Skip verbose git header lines (diff --git, index, ---, +++)
      if (
        rawLine.startsWith("diff --git ") ||
        rawLine.startsWith("index ") ||
        rawLine.startsWith("--- ") ||
        rawLine.startsWith("+++ ") ||
        rawLine.startsWith("new file mode ") ||
        rawLine.startsWith("deleted file mode ")
      ) {
        continue;
      }
      if (rawLine.trim()) {
        rows.push({ kind: "meta", prefix: "", text: rawLine });
      }
      continue;
    }

    if (rawLine.startsWith("+")) {
      rows.push({
        kind: "add",
        newLine: newNum++,
        prefix: "+",
        text: rawLine.slice(1),
      });
    } else if (rawLine.startsWith("-")) {
      rows.push({
        kind: "del",
        oldLine: oldNum++,
        prefix: "-",
        text: rawLine.slice(1),
      });
    } else if (rawLine.startsWith("\\")) {
      rows.push({
        kind: "meta",
        prefix: "",
        text: rawLine.includes("No newline at end of file") ? "（末尾に改行なし）" : rawLine,
      });
    } else if (rawLine.startsWith(" ")) {
      rows.push({
        kind: "context",
        oldLine: oldNum++,
        newLine: newNum++,
        prefix: " ",
        text: rawLine.slice(1),
      });
    }
  }

  return rows;
}

export interface SelectedCodeLine {
  line: number;
  side?: "new" | "old";
  text: string;
}

export function DiffView({
  diff,
  isBinary,
  truncated,
  selectedLine,
  onSelectLine,
}: {
  diff: string;
  isBinary?: boolean;
  truncated?: boolean;
  selectedLine?: number | null;
  onSelectLine?: (line: SelectedCodeLine) => void;
}) {
  const rows = useMemo(() => parseUnifiedDiff(diff), [diff]);

  if (isBinary) {
    return (
      <div className="p-8 text-center text-xs text-slate-400">
        バイナリファイルのためテキスト差分を表示できません。
      </div>
    );
  }

  if (rows.length === 0) {
    return (
      <div className="p-8 text-center text-xs text-slate-400">
        表示できる差分はありません。
      </div>
    );
  }

  return (
    <div className="font-mono text-[11.5px] leading-5">
      {truncated && (
        <div className="border-b border-amber-500/30 bg-amber-950/40 px-4 py-1.5 text-[11px] text-amber-200">
          差分サイズが大きいため先頭部分のみ表示しています。
        </div>
      )}
      <div className="overflow-x-auto">
        <table className="w-full border-collapse">
          <tbody>
            {rows.map((row, idx) => {
              if (row.kind === "hunk") {
                return (
                  <tr
                    key={idx}
                    className="border-y border-slate-800/80 bg-sky-950/45 text-sky-300"
                  >
                    <td colSpan={3} className="px-3 py-1 text-[11px] select-none">
                      {row.text}
                    </td>
                  </tr>
                );
              }
              if (row.kind === "meta") {
                return (
                  <tr key={idx} className="bg-slate-900/60 text-slate-400">
                    <td colSpan={3} className="px-3 py-0.5 italic">
                      {row.text}
                    </td>
                  </tr>
                );
              }

              const targetLine = row.newLine ?? row.oldLine;
              const targetSide: "new" | "old" = row.newLine !== undefined ? "new" : "old";
              const isPinned =
                selectedLine !== null &&
                selectedLine !== undefined &&
                targetLine === selectedLine;

              const rowBg = isPinned
                ? "bg-indigo-600/25 text-white ring-1 ring-inset ring-indigo-400/40"
                : row.kind === "add"
                  ? "bg-emerald-950/40 text-emerald-100"
                  : row.kind === "del"
                    ? "bg-rose-950/40 text-rose-100"
                    : "text-slate-300";
              const gutterBg = isPinned
                ? "bg-indigo-600/35 text-indigo-200"
                : row.kind === "add"
                  ? "bg-emerald-950/60 text-emerald-400/80"
                  : row.kind === "del"
                    ? "bg-rose-950/60 text-rose-400/80"
                    : "text-slate-600";
              const prefixColor =
                row.kind === "add"
                  ? "text-emerald-400"
                  : row.kind === "del"
                    ? "text-rose-400"
                    : "text-slate-600";

              return (
                <tr
                  key={idx}
                  onClick={
                    onSelectLine && targetLine !== undefined
                      ? () => onSelectLine({ line: targetLine, side: targetSide, text: row.text })
                      : undefined
                  }
                  title={
                    onSelectLine && targetLine !== undefined
                      ? `クリックして ${targetLine}行目 への修正指示を指定`
                      : undefined
                  }
                  className={`${rowBg} ${
                    onSelectLine && targetLine !== undefined ? "cursor-pointer hover:bg-indigo-500/15" : ""
                  }`}
                >
                  <td
                    className={`w-11 shrink-0 border-r border-slate-800/70 px-2 text-right select-none ${gutterBg}`}
                  >
                    {row.oldLine ?? ""}
                  </td>
                  <td
                    className={`w-11 shrink-0 border-r border-slate-800/70 px-2 text-right select-none ${gutterBg}`}
                  >
                    {row.newLine ?? ""}
                  </td>
                  <td className="px-3 whitespace-pre">
                    <span className={`mr-1.5 inline-block w-2.5 select-none ${prefixColor}`}>
                      {row.prefix}
                    </span>
                    {row.text}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export function CodeView({
  content,
  isBinary,
  truncated,
  selectedLine,
  onSelectLine,
}: {
  content: string;
  isBinary?: boolean;
  truncated?: boolean;
  selectedLine?: number | null;
  onSelectLine?: (line: SelectedCodeLine) => void;
}) {
  const lines = useMemo(() => (content === "" ? [] : content.split(/\r?\n/)), [content]);

  if (isBinary) {
    return (
      <div className="p-8 text-center text-xs text-slate-400">
        バイナリファイルのためテキスト表示できません。
      </div>
    );
  }

  return (
    <div className="font-mono text-[11.5px] leading-5">
      {truncated && (
        <div className="border-b border-amber-500/30 bg-amber-950/40 px-4 py-1.5 text-[11px] text-amber-200">
          ファイルサイズが大きいため先頭部分のみ表示しています。
        </div>
      )}
      {lines.length === 0 ? (
        <div className="p-8 text-center text-xs text-slate-500">(空のファイル)</div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full border-collapse">
            <tbody>
              {lines.map((line, idx) => {
                const lineNum = idx + 1;
                const isPinned = selectedLine === lineNum;
                return (
                  <tr
                    key={idx}
                    onClick={
                      onSelectLine
                        ? () => onSelectLine({ line: lineNum, side: "new", text: line })
                        : undefined
                    }
                    title={onSelectLine ? `クリックして ${lineNum}行目 への修正指示を指定` : undefined}
                    className={`${
                      isPinned
                        ? "bg-indigo-600/25 text-white ring-1 ring-inset ring-indigo-400/40"
                        : "hover:bg-slate-900/60"
                    } ${onSelectLine ? "cursor-pointer" : ""}`}
                  >
                    <td
                      className={`w-12 shrink-0 border-r border-slate-800/70 px-2.5 text-right select-none ${
                        isPinned ? "bg-indigo-600/35 text-indigo-200" : "text-slate-600"
                      }`}
                    >
                      {lineNum}
                    </td>
                    <td className="px-3.5 whitespace-pre text-slate-200">{line}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
