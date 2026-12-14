import { isValidElement, type ReactNode } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { MermaidBlock } from "./MermaidBlock.tsx";

function extractMermaidFromPre(children: ReactNode): string | null {
  if (!isValidElement(children)) return null;
  const props = children.props as { className?: string; children?: ReactNode };
  if (typeof props.className === "string" && /\blanguage-mermaid\b/i.test(props.className)) {
    const raw = Array.isArray(props.children) ? props.children.join("") : String(props.children ?? "");
    const trimmed = raw.trim();
    return trimmed.length > 0 ? trimmed : null;
  }
  return null;
}

function isSafeHref(href?: string): boolean {
  if (!href) return false;
  const trimmed = href.trim();
  if (trimmed.startsWith("/")) return true;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

export function MarkdownView({
  content,
  className = "",
}: {
  content: string;
  className?: string;
}) {
  return (
    <div className={`space-y-2 text-xs leading-relaxed text-slate-100 break-words ${className}`}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          h1: ({ children }) => (
            <h1 className="mt-3 mb-1.5 text-sm font-bold text-white first:mt-0">{children}</h1>
          ),
          h2: ({ children }) => (
            <h2 className="mt-3 mb-1 text-[13px] font-semibold text-white first:mt-0">{children}</h2>
          ),
          h3: ({ children }) => (
            <h3 className="mt-2.5 mb-1 text-xs font-semibold text-slate-100 first:mt-0">{children}</h3>
          ),
          p: ({ children }) => <p className="leading-relaxed">{children}</p>,
          ul: ({ children }) => <ul className="list-disc space-y-1 pl-5">{children}</ul>,
          ol: ({ children }) => <ol className="list-decimal space-y-1 pl-5">{children}</ol>,
          li: ({ children }) => <li className="leading-relaxed">{children}</li>,
          a: ({ href, children }) =>
            isSafeHref(href) ? (
              <a
                href={href}
                target="_blank"
                rel="noreferrer"
                className="font-medium text-sky-400 underline decoration-sky-500/50 underline-offset-2 transition hover:text-sky-300"
              >
                {children}
              </a>
            ) : (
              <span>{children}</span>
            ),
          img: ({ src, alt }) =>
            isSafeHref(src) ? (
              <img
                src={src}
                alt={alt ?? ""}
                loading="lazy"
                className="my-2 max-h-96 rounded-lg border border-slate-800 bg-slate-950 object-contain"
              />
            ) : null,
          blockquote: ({ children }) => (
            <blockquote className="border-l-2 border-indigo-500/60 pl-3 text-slate-300">
              {children}
            </blockquote>
          ),
          pre: ({ children }) => {
            const mermaidCode = extractMermaidFromPre(children);
            if (mermaidCode) {
              return <MermaidBlock code={mermaidCode} />;
            }
            return (
              <pre className="overflow-x-auto rounded-lg border border-slate-800 bg-slate-950 p-3 font-mono text-[11px] leading-relaxed text-slate-200 [&_code]:bg-transparent [&_code]:p-0 [&_code]:text-slate-200">
                {children}
              </pre>
            );
          },
          code: ({ children }) => (
            <code className="rounded bg-slate-800/90 px-1.5 py-0.5 font-mono text-[11px] text-indigo-200">
              {children}
            </code>
          ),
          table: ({ children }) => (
            <div className="overflow-x-auto rounded-lg border border-slate-800">
              <table className="w-full border-collapse text-left text-[11px]">{children}</table>
            </div>
          ),
          thead: ({ children }) => <thead className="bg-slate-950/90 text-slate-300">{children}</thead>,
          th: ({ children }) => (
            <th className="border-b border-slate-800 px-2.5 py-1.5 font-semibold">{children}</th>
          ),
          td: ({ children }) => (
            <td className="border-b border-slate-800/70 px-2.5 py-1.5 align-top text-slate-200">
              {children}
            </td>
          ),
          hr: () => <hr className="my-2 border-slate-800" />,
        }}
      >
        {content}
      </ReactMarkdown>
    </div>
  );
}
