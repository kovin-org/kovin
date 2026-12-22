import { useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  Bot,
  Brain,
  CheckCircle2,
  MessageSquare,
  RefreshCw,
  Send,
  Square,
  Trash2,
} from "lucide-react";
import { abortSideChat, resetSideChat, sendSideChatMessage } from "./api.ts";
import { formatToolLabelJa, formatToolSummaryJa } from "./displayLabels.ts";
import { MarkdownView } from "./MarkdownView.tsx";
import type { SideChatSnapshot } from "./types.ts";

export interface SideChatPanelProps {
  actorId: string;
  sessionId: string;
  sessionArchived: boolean;
  sideChat?: SideChatSnapshot;
  streamDelta: string;
  streamThinking: string;
  onSideChatChange: (next: SideChatSnapshot) => void;
  onError: (msg: string) => void;
}

export function SideChatPanel({
  actorId,
  sessionId,
  sessionArchived,
  sideChat,
  streamDelta,
  streamThinking,
  onSideChatChange,
  onError,
}: SideChatPanelProps) {
  const [input, setInput] = useState("");
  const [sending, setSending] = useState(false);
  const [resetting, setResetting] = useState(false);
  const endRef = useRef<HTMLDivElement | null>(null);

  const messages = sideChat?.messages ?? [];
  const running = Boolean(sideChat?.running);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages.length, streamDelta, streamThinking]);

  async function handleSend(e?: React.FormEvent) {
    e?.preventDefault();
    const text = input.trim();
    if (!text || sending || sessionArchived) return;
    setInput("");
    setSending(true);
    try {
      const res = await sendSideChatMessage(actorId, sessionId, text);
      onSideChatChange(res.sideChat);
    } catch (err) {
      setInput(text);
      onError(err instanceof Error ? err.message : String(err));
    } finally {
      setSending(false);
    }
  }

  async function handleSyncOrClear(syncLatest: boolean) {
    if (resetting) return;
    setResetting(true);
    try {
      const res = await resetSideChat(actorId, sessionId, { syncLatest });
      onSideChatChange(res.sideChat);
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    } finally {
      setResetting(false);
    }
  }

  async function handleAbort() {
    try {
      const res = await abortSideChat(actorId, sessionId);
      onSideChatChange(res.sideChat);
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    }
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* Compact Header */}
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-slate-800/90 pb-2.5">
        <div className="flex min-w-0 items-center gap-1.5">
          <MessageSquare className="h-3.5 w-3.5 shrink-0 text-sky-400" />
          <span className="truncate text-xs font-semibold text-slate-100">
            サブ質問
          </span>
          {running && (
            <span className="inline-block h-2 w-2 shrink-0 animate-pulse rounded-full bg-sky-400" />
          )}
        </div>
        {(sideChat?.active || messages.length > 0) && (
          <div className="flex shrink-0 items-center gap-1">
            <button
              type="button"
              disabled={resetting || sessionArchived}
              onClick={() => void handleSyncOrClear(true)}
              title="メイン会話の最新状態から質問し直す（今のサブ質問履歴はリセットされます）"
              className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-slate-700 bg-slate-900 px-2 py-1 text-[10px] text-slate-300 transition hover:border-sky-500/50 hover:text-sky-200 disabled:opacity-40"
            >
              <RefreshCw className={`h-2.5 w-2.5 ${resetting ? "animate-spin" : ""}`} />
              最新からやり直す
            </button>
            <button
              type="button"
              disabled={resetting}
              onClick={() => void handleSyncOrClear(false)}
              title="履歴をクリア"
              aria-label="履歴をクリア"
              className="inline-flex shrink-0 items-center rounded-md border border-slate-700 bg-slate-900 p-1 text-slate-400 transition hover:border-rose-500/50 hover:text-rose-300 disabled:opacity-40"
            >
              <Trash2 className="h-3 w-3" />
            </button>
          </div>
        )}
      </div>

      {/* Scrollable Timeline */}
      <div className="min-h-0 flex-1 space-y-2.5 overflow-y-auto py-3 pr-0.5">
        {messages.length === 0 && !streamDelta && !streamThinking && (
          <div className="rounded-xl border border-dashed border-slate-800 bg-slate-950/50 p-4 text-[11px] leading-relaxed text-slate-400">
            <div className="font-medium text-slate-200">
              メイン会話を止めずに横で質問できます
            </div>
            <p className="mt-1.5 text-slate-400">
              ここまでの会話内容を踏まえて答えます。ファイルの変更は行いません。
            </p>
            <p className="mt-2 text-[10px] text-slate-500">
              メイン入力欄から <code className="rounded bg-slate-900 px-1 py-0.5 text-sky-300">/btw 質問内容</code> と送ることもできます。
            </p>
          </div>
        )}

        {messages.map((msg) => {
          if (msg.role === "user") {
            return (
              <div key={msg.id} className="flex justify-end">
                <div className="max-w-[90%] rounded-2xl rounded-tr-sm bg-sky-600/85 px-3 py-2 text-[11px] leading-relaxed whitespace-pre-wrap text-white">
                  {msg.content}
                </div>
              </div>
            );
          }

          if (msg.role === "system") {
            return (
              <div
                key={msg.id}
                className="rounded-lg border border-sky-500/25 bg-sky-950/20 px-2.5 py-1.5 text-center text-[10px] text-sky-200/90"
              >
                {msg.content}
              </div>
            );
          }

          if (msg.role === "thinking") {
            return (
              <details
                key={msg.id}
                className="group rounded-lg border border-violet-500/25 bg-violet-950/15 px-2.5 py-1.5 text-[11px]"
              >
                <summary className="flex cursor-pointer list-none items-center justify-between gap-1.5 text-violet-300 select-none">
                  <span className="inline-flex min-w-0 items-center gap-1 font-medium">
                    <Brain className="h-3 w-3 shrink-0 text-violet-400" />
                    <span>思考プロセス</span>
                  </span>
                  <span className="shrink-0 text-[10px] text-violet-400 group-open:hidden">
                    表示 ▾
                  </span>
                  <span className="hidden shrink-0 text-[10px] text-violet-400 group-open:inline">
                    閉じる ▴
                  </span>
                </summary>
                <div className="mt-1.5 max-h-48 overflow-y-auto border-t border-violet-500/20 pt-1.5 font-mono text-[10px] leading-relaxed whitespace-pre-wrap text-violet-100/85">
                  {msg.content}
                </div>
              </details>
            );
          }

          if (msg.role === "tool_end") {
            const toolLabel = formatToolLabelJa(msg.toolName || "tool");
            const toolSummary = formatToolSummaryJa(msg.toolName || "tool", msg.toolSummary);
            return (
              <details
                key={msg.id}
                className={`rounded-lg border px-2.5 py-1.5 text-[10px] ${
                  msg.isError
                    ? "border-rose-500/30 bg-rose-950/30 text-rose-200"
                    : "border-slate-800 bg-slate-900/60 text-slate-300"
                }`}
              >
                <summary className="flex cursor-pointer items-center gap-1.5 font-medium">
                  {msg.isError ? (
                    <AlertTriangle className="h-3 w-3 shrink-0 text-rose-400" />
                  ) : (
                    <CheckCircle2 className="h-3 w-3 shrink-0 text-emerald-400" />
                  )}
                  <span className="truncate">
                    <span>{toolLabel}</span>
                    {toolSummary && (
                      <span className="ml-1.5 font-normal text-slate-400">{toolSummary}</span>
                    )}
                  </span>
                </summary>
                <pre className="mt-1.5 max-h-40 overflow-auto rounded bg-slate-950 p-1.5 font-mono text-[10px] text-slate-300">
                  {msg.content}
                </pre>
              </details>
            );
          }

          if (msg.role === "error") {
            return (
              <div
                key={msg.id}
                className="flex items-start gap-1.5 rounded-lg border border-rose-500/40 bg-rose-950/40 px-2.5 py-2 text-[11px] text-rose-200"
              >
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-400" />
                <span>{msg.content}</span>
              </div>
            );
          }

          return (
            <div
              key={msg.id}
              className="rounded-xl border border-slate-800 bg-slate-900/80 px-3 py-2.5"
            >
              <div className="mb-1 flex items-center gap-1 text-[10px] font-medium text-sky-400">
                <Bot className="h-3 w-3" /> kovin
              </div>
              {msg.thinking && (
                <details className="group/st mb-2 rounded-lg border border-violet-500/25 bg-violet-950/20 px-2.5 py-1 text-[10px]">
                  <summary className="flex cursor-pointer list-none items-center justify-between gap-1 text-violet-300 select-none">
                    <span className="inline-flex items-center gap-1 font-medium">
                      <Brain className="h-2.5 w-2.5 text-violet-400" />
                      思考プロセス
                    </span>
                    <span className="text-violet-400 group-open/st:hidden">表示 ▾</span>
                    <span className="hidden text-violet-400 group-open/st:inline">閉じる ▴</span>
                  </summary>
                  <div className="mt-1.5 max-h-48 overflow-y-auto border-t border-violet-500/20 pt-1.5 font-mono text-[10px] leading-relaxed whitespace-pre-wrap text-violet-100/85">
                    {msg.thinking}
                  </div>
                </details>
              )}
              <div className="text-[11px]">
                <MarkdownView content={msg.content} />
              </div>
            </div>
          );
        })}

        {streamThinking && (
          <div className="rounded-xl border border-violet-500/35 bg-violet-950/20 px-3 py-2">
            <div className="mb-1 flex items-center gap-1 text-[10px] font-medium text-violet-300">
              <Brain className="h-3 w-3 animate-pulse text-violet-400" /> 思考中...
            </div>
            <div className="max-h-40 overflow-y-auto font-mono text-[10px] leading-relaxed whitespace-pre-wrap text-violet-100/85">
              {streamThinking}
            </div>
          </div>
        )}

        {streamDelta && (
          <div className="rounded-xl border border-sky-500/35 bg-slate-900/80 px-3 py-2.5">
            <div className="mb-1 flex items-center gap-1 text-[10px] font-medium text-sky-400">
              <Bot className="h-3 w-3 animate-pulse" /> kovin (回答中...)
            </div>
            <div className="text-[11px]">
              <MarkdownView content={streamDelta} />
            </div>
          </div>
        )}

        <div ref={endRef} />
      </div>

      {/* Minimal Bottom Composer */}
      <form onSubmit={handleSend} className="shrink-0 border-t border-slate-800/90 pt-2.5">
        <div className="flex items-end gap-1.5 rounded-xl border border-slate-700/90 bg-slate-950 p-1.5 transition focus-within:border-sky-500/80">
          <textarea
            rows={2}
            disabled={sessionArchived}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                void handleSend();
              }
            }}
            placeholder={
              sessionArchived
                ? "アーカイブ済みでは利用できません"
                : "横で質問（Enter で送信 · Shift+Enter で改行）..."
            }
            className="min-w-0 flex-1 resize-none bg-transparent px-1.5 py-1 text-[11px] text-white placeholder:text-slate-500 focus:outline-none disabled:opacity-50"
          />
          <div className="flex shrink-0 items-center gap-1 pb-0.5">
            {running && (
              <button
                type="button"
                onClick={() => void handleAbort()}
                title="サブ質問を停止"
                className="flex h-7 w-7 items-center justify-center rounded-lg border border-rose-500/40 bg-rose-500/15 text-rose-300 hover:bg-rose-500/25"
              >
                <Square className="h-3 w-3" />
              </button>
            )}
            <button
              type="submit"
              disabled={sending || sessionArchived || !input.trim()}
              title="質問を送信"
              aria-label="質問を送信"
              className="flex h-7 w-7 items-center justify-center rounded-lg bg-sky-600 text-white transition hover:bg-sky-500 disabled:opacity-40"
            >
              <Send className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      </form>
    </div>
  );
}
