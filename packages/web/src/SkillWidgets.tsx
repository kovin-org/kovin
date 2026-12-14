import { useEffect, useMemo, useState } from "react";
import {
  BookOpen,
  FileText,
  FolderGit2,
  Search,
  Shield,
  Sparkles,
  Wrench,
  X,
} from "lucide-react";
import { MarkdownView } from "./MarkdownView.tsx";
import type { SkillCatalog, SkillMeta } from "./types.ts";

const BTW_VIRTUAL_SKILL: SkillMeta = {
  name: "side-chat",
  slug: "btw",
  description: "メイン会話を止めず・汚さずにサイドチャットで並列質問する",
  kind: "shortcut",
  source: "builtin",
  sourceLabel: "shortcut",
  filePath: "",
  body: "",
  references: [],
};

/**
 * Compute matching slash-command candidates when the composer input begins with `/`
 * and the user is still typing the command token (no whitespace yet).
 */
export function getSlashSkillCandidates(
  catalog: SkillCatalog | undefined,
  text: string,
  options?: { includeBtw?: boolean },
): { active: boolean; query: string; items: SkillMeta[] } {
  if (!catalog) return { active: false, query: "", items: [] };
  const match = text.match(/^\/([A-Za-z0-9_-]*)$/);
  if (!match) return { active: false, query: "", items: [] };

  const query = match[1].toLowerCase();
  // Put invocable Playbooks & Skills first (Principles are always-on, only show if explicitly typed)
  const primary = [
    ...(options?.includeBtw ? [BTW_VIRTUAL_SKILL] : []),
    ...catalog.playbooks,
    ...catalog.skills,
  ];
  const filtered = primary.filter((item) => {
    if (!query) return true;
    return (
      item.slug.toLowerCase().includes(query) ||
      item.name.toLowerCase().includes(query) ||
      item.description.toLowerCase().includes(query) ||
      (item.summaryJa ?? "").toLowerCase().includes(query)
    );
  });

  // Sort exact prefix matches on slug first, keeping /btw near the top when matched
  filtered.sort((a, b) => {
    const aStarts = a.slug.toLowerCase().startsWith(query) ? 0 : 1;
    const bStarts = b.slug.toLowerCase().startsWith(query) ? 0 : 1;
    if (aStarts !== bStarts) return aStarts - bStarts;
    if (a.kind === "shortcut" && b.kind !== "shortcut") return -1;
    if (b.kind === "shortcut" && a.kind !== "shortcut") return 1;
    if (a.kind !== b.kind) return a.kind === "playbook" ? -1 : 1;
    return a.slug.localeCompare(b.slug);
  });

  return { active: true, query, items: filtered };
}

export interface SlashSkillMenuProps {
  items: SkillMeta[];
  activeIndex: number;
  onHoverIndex: (idx: number) => void;
  onSelect: (skill: SkillMeta) => void;
}

export function SlashSkillMenu({
  items,
  activeIndex,
  onHoverIndex,
  onSelect,
}: SlashSkillMenuProps) {
  if (items.length === 0) return null;

  return (
    <div
      role="listbox"
      aria-label="スキル・プレイブック補完"
      className="absolute right-0 bottom-full left-0 z-40 mb-2 max-h-72 overflow-y-auto rounded-xl border border-slate-700/90 bg-slate-900/98 p-1.5 shadow-2xl backdrop-blur"
    >
      <div className="flex items-center justify-between px-2.5 py-1 text-[10px] font-medium text-slate-400">
        <span className="inline-flex items-center gap-1">
          <Sparkles className="h-3 w-3 text-indigo-400" />
          スキル / プレイブックを指定して実行
        </span>
        <span className="font-mono text-[9px] text-slate-500">↑↓ 選択 · Tab/Enter 決定 · Esc 閉じる</span>
      </div>
      <div className="mt-0.5 space-y-0.5">
        {items.map((item, idx) => {
          const isSelected = idx === activeIndex;
          const isPlaybook = item.kind === "playbook";
          return (
            <button
              key={`${item.kind}:${item.name}`}
              type="button"
              role="option"
              aria-selected={isSelected}
              onMouseEnter={() => onHoverIndex(idx)}
              onMouseDown={(e) => {
                // Prevent textarea blur before selection
                e.preventDefault();
                onSelect(item);
              }}
              className={`flex w-full items-start justify-between gap-2 rounded-lg px-2.5 py-2 text-left transition ${
                isSelected
                  ? "bg-indigo-600/25 ring-1 ring-indigo-500/50"
                  : "hover:bg-slate-800/70"
              }`}
            >
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="font-mono text-xs font-semibold text-white">
                    /{item.slug}
                  </span>
                  <span
                    className={`rounded border px-1.5 py-0.5 text-[9px] font-medium ${
                      item.kind === "shortcut"
                        ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-200"
                        : isPlaybook
                          ? "border-indigo-500/40 bg-indigo-500/15 text-indigo-200"
                          : "border-sky-500/40 bg-sky-500/15 text-sky-200"
                    }`}
                  >
                    {item.kind === "shortcut"
                      ? "Side Chat"
                      : isPlaybook
                        ? "Playbook"
                        : "Skill"}
                  </span>
                  {item.source === "repo" && (
                    <span className="rounded border border-amber-500/40 bg-amber-500/15 px-1.5 py-0.5 font-mono text-[9px] text-amber-200">
                      {item.sourceLabel}
                    </span>
                  )}
                </div>
                {(item.summaryJa || item.description) && (
                  <p className="mt-0.5 line-clamp-1 text-[11px] text-slate-400">
                    {item.summaryJa || item.description}
                  </p>
                )}
              </div>
              <span className="shrink-0 font-mono text-[10px] text-slate-500">
                {item.name}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

export interface SkillsModalProps {
  open: boolean;
  catalog: SkillCatalog | undefined;
  repoLoaded?: boolean;
  sessionRepo?: string;
  /** Optional skill name or slug to pre-select when opening the modal */
  initialSkillQuery?: string | null;
  onClose: () => void;
  onInsertSlashCommand?: (slug: string) => void;
}

export function SkillsModal({
  open,
  catalog,
  repoLoaded,
  sessionRepo,
  initialSkillQuery,
  onClose,
  onInsertSlashCommand,
}: SkillsModalProps) {
  const [filter, setFilter] = useState("");
  const [selectedName, setSelectedName] = useState<string | null>(null);
  const [activeRef, setActiveRef] = useState<string | null>(null);

  const allItems = useMemo(() => {
    if (!catalog) return [];
    return [
      ...catalog.playbooks,
      ...catalog.skills,
      ...catalog.principles,
      ...catalog.repoRules,
    ];
  }, [catalog]);

  const filteredGroups = useMemo(() => {
    const q = filter.trim().toLowerCase();
    const matches = (s: SkillMeta) =>
      !q ||
      s.name.toLowerCase().includes(q) ||
      s.slug.toLowerCase().includes(q) ||
      s.description.toLowerCase().includes(q) ||
      (s.summaryJa ?? "").toLowerCase().includes(q) ||
      s.sourceLabel.toLowerCase().includes(q);

    return {
      playbooks: (catalog?.playbooks ?? []).filter(matches),
      skills: (catalog?.skills ?? []).filter(matches),
      principles: (catalog?.principles ?? []).filter(matches),
      repoRules: (catalog?.repoRules ?? []).filter(matches),
    };
  }, [catalog, filter]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  useEffect(() => {
    if (!open || allItems.length === 0 || !initialSkillQuery) return;
    const clean = initialSkillQuery.trim().replace(/^\/+/, "").toLowerCase();
    const matched = allItems.find(
      (i) => i.name.toLowerCase() === clean || i.slug.toLowerCase() === clean,
    );
    if (matched) {
      setSelectedName(matched.name);
      setActiveRef(null);
    }
  }, [open, initialSkillQuery, allItems]);

  useEffect(() => {
    if (!open || allItems.length === 0) return;
    setSelectedName((prev) =>
      prev && allItems.some((i) => i.name === prev) ? prev : allItems[0].name,
    );
  }, [open, allItems]);

  if (!open) return null;

  const selected = allItems.find((i) => i.name === selectedName) ?? allItems[0] ?? null;
  const totalCount = allItems.length;
  const selectedRefContent =
    activeRef && selected?.referenceContents ? selected.referenceContents[activeRef] : undefined;

  const renderGroup = (
    title: string,
    accentClass: string,
    items: SkillMeta[],
    showSlash: boolean,
  ) => {
    if (items.length === 0) return null;
    return (
      <div>
        <div className={`mb-1.5 flex items-center justify-between px-1 text-[10px] font-semibold uppercase tracking-wider ${accentClass}`}>
          <span>{title}</span>
          <span className="font-mono opacity-75">{items.length}</span>
        </div>
        <div className="space-y-1">
          {items.map((item) => {
            const active = selected?.name === item.name;
            return (
              <button
                key={`${item.kind}:${item.name}`}
                type="button"
                onClick={() => {
                  setSelectedName(item.name);
                  setActiveRef(null);
                }}
                className={`w-full rounded-lg border px-2.5 py-2 text-left transition ${
                  active
                    ? "border-indigo-500/60 bg-indigo-500/15 text-white"
                    : "border-slate-800/80 bg-slate-950/60 text-slate-300 hover:border-slate-700 hover:text-white"
                }`}
              >
                <div className="flex items-center justify-between gap-1.5">
                  <span className="truncate font-mono text-[11px] font-semibold">
                    {showSlash ? `/${item.slug}` : item.name}
                  </span>
                  {item.source === "repo" && (
                    <span className="shrink-0 rounded border border-amber-500/40 bg-amber-500/15 px-1 py-0.5 font-mono text-[9px] text-amber-200">
                      {item.sourceLabel}
                    </span>
                  )}
                </div>
                <div className="mt-0.5 line-clamp-1 text-[10px] text-slate-400">
                  {item.summaryJa || item.description || item.name}
                </div>
              </button>
            );
          })}
        </div>
      </div>
    );
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs"
      onClick={onClose}
    >
      <div
        className="flex h-[82vh] w-full max-w-5xl flex-col overflow-hidden rounded-2xl border border-slate-800 bg-slate-900 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-slate-800 px-5 py-3.5">
          <div className="flex flex-wrap items-center gap-2">
            <BookOpen className="h-4 w-4 text-indigo-400" />
            <span className="text-sm font-semibold text-white">
              kovin-skills (pstack 3層アーキテクチャ)
            </span>
            <span className="rounded-full border border-slate-700 bg-slate-950 px-2 py-0.5 font-mono text-[10px] text-slate-300">
              {totalCount} 件
            </span>
            {repoLoaded && (
              <span className="inline-flex items-center gap-1 rounded-full border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 font-mono text-[10px] text-amber-200">
                <FolderGit2 className="h-3 w-3" />
                {sessionRepo || "リポ連携中"}
                {catalog?.hasAgentsMd ? " · AGENTS.md" : ""}
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="閉じる"
            className="rounded-md p-1 text-slate-400 hover:bg-slate-800 hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Explainer bar */}
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-slate-800/80 bg-slate-950/60 px-5 py-2 text-[11px] text-slate-400">
          <span>
            <strong className="text-emerald-300">Principles</strong> は全ターン常時適用、
            <strong className="text-indigo-300">Playbooks</strong>・
            <strong className="text-sky-300">Skills</strong> は <code className="rounded bg-slate-800 px-1 text-slate-200">load_skill</code> で動的ロード（チャットで <code className="rounded bg-slate-800 px-1 text-slate-200">/slug</code> 指定も可能）。
          </span>
          <span className="font-mono text-[10px] text-slate-500">
            .kovin/ &gt; .agents/skills/ &gt; .claude/skills/ &gt; builtin
          </span>
        </div>

        {/* Split Body */}
        <div className="flex min-h-0 flex-1 overflow-hidden">
          {/* Left catalog list */}
          <div className="flex w-72 shrink-0 flex-col border-r border-slate-800 bg-slate-900/60">
            <div className="border-b border-slate-800/80 p-2.5">
              <div className="relative">
                <Search className="pointer-events-none absolute top-2 left-2.5 h-3.5 w-3.5 text-slate-500" />
                <input
                  type="text"
                  value={filter}
                  onChange={(e) => setFilter(e.target.value)}
                  placeholder="スキルを検索..."
                  className="w-full rounded-lg border border-slate-800 bg-slate-950 py-1.5 pr-2.5 pl-8 text-xs text-slate-200 placeholder:text-slate-500 focus:border-indigo-500 focus:outline-none"
                />
              </div>
            </div>
            <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-3">
              {renderGroup("Playbooks（作業手順）", "text-indigo-300", filteredGroups.playbooks, true)}
              {renderGroup("Skills（専門能力 / 部品）", "text-sky-300", filteredGroups.skills, true)}
              {renderGroup("Principles（原則・常時適用）", "text-emerald-300", filteredGroups.principles, false)}
              {renderGroup("Repo Rules (.kovin/)", "text-amber-300", filteredGroups.repoRules, false)}
              {filteredGroups.playbooks.length === 0 &&
                filteredGroups.skills.length === 0 &&
                filteredGroups.principles.length === 0 &&
                filteredGroups.repoRules.length === 0 && (
                  <div className="py-8 text-center text-xs text-slate-500">
                    該当するスキルがありません。
                  </div>
                )}
            </div>
          </div>

          {/* Right detail markdown viewer */}
          <div className="flex min-w-0 flex-1 flex-col bg-slate-950">
            {selected ? (
              <>
                <div className="flex shrink-0 flex-wrap items-start justify-between gap-3 border-b border-slate-800/90 bg-slate-900/40 px-5 py-3.5">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      {selected.kind === "playbook" ? (
                        <BookOpen className="h-4 w-4 text-indigo-400" />
                      ) : selected.kind === "skill" ? (
                        <Wrench className="h-4 w-4 text-sky-400" />
                      ) : selected.kind === "principle" ? (
                        <Shield className="h-4 w-4 text-emerald-400" />
                      ) : (
                        <FileText className="h-4 w-4 text-amber-400" />
                      )}
                      <h3 className="font-mono text-sm font-semibold text-white">
                        {selected.name}
                      </h3>
                      {(selected.kind === "playbook" || selected.kind === "skill") && (
                        <span className="rounded border border-indigo-500/40 bg-indigo-500/15 px-1.5 py-0.5 font-mono text-[10px] text-indigo-200">
                          /{selected.slug}
                        </span>
                      )}
                      <span
                        className={`rounded border px-1.5 py-0.5 font-mono text-[10px] ${
                          selected.source === "repo"
                            ? "border-amber-500/40 bg-amber-500/15 text-amber-200"
                            : "border-slate-700 bg-slate-800 text-slate-300"
                        }`}
                      >
                        {selected.sourceLabel}
                      </span>
                    </div>
                    {(selected.summaryJa || selected.description) && (
                      <p className="mt-1.5 text-xs leading-relaxed text-slate-200">
                        {selected.summaryJa || selected.description}
                      </p>
                    )}
                    {selected.summaryJa && selected.description && (
                      <p className="mt-1 text-[11px] leading-relaxed text-slate-400">
                        {selected.description}
                      </p>
                    )}
                    {selected.references.length > 0 && (
                      <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[10px] text-slate-400">
                        <span>資料:</span>
                        <button
                          type="button"
                          onClick={() => setActiveRef(null)}
                          className={`rounded border px-1.5 py-0.5 font-mono transition ${
                            !activeRef
                              ? "border-indigo-500/60 bg-indigo-500/20 text-indigo-200"
                              : "border-slate-700 bg-slate-900 text-slate-300 hover:border-slate-600"
                          }`}
                        >
                          SKILL.md
                        </button>
                        {selected.references.map((r) => {
                          const readable = Boolean(selected.referenceContents?.[r]);
                          const isViewing = activeRef === r;
                          return (
                            <button
                              key={r}
                              type="button"
                              disabled={!readable}
                              onClick={() => setActiveRef(r)}
                              className={`rounded border px-1.5 py-0.5 font-mono transition disabled:cursor-default disabled:opacity-60 ${
                                isViewing
                                  ? "border-indigo-500/60 bg-indigo-500/20 text-indigo-200"
                                  : "border-slate-700 bg-slate-900 text-slate-300 hover:border-slate-500 hover:text-white"
                              }`}
                            >
                              references/{r}
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>

                  {onInsertSlashCommand &&
                    (selected.kind === "playbook" || selected.kind === "skill") && (
                      <button
                        type="button"
                        onClick={() => {
                          onInsertSlashCommand(selected.slug);
                          onClose();
                        }}
                        className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white shadow-sm hover:bg-indigo-500"
                      >
                        <Sparkles className="h-3.5 w-3.5" />
                        <span>/{selected.slug} を使う</span>
                      </button>
                    )}
                </div>

                <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5">
                  <MarkdownView content={selectedRefContent ?? selected.body} />
                </div>
              </>
            ) : (
              <div className="flex flex-1 items-center justify-center text-xs text-slate-500">
                左の一覧からスキルを選択すると `SKILL.md` の内容を確認できます。
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
