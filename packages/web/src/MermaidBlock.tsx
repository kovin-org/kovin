import { useEffect, useId, useState } from "react";
import { Code2, Eye, GitBranch } from "lucide-react";

let mermaidInitPromise: Promise<typeof import("mermaid")["default"]> | null = null;

function getMermaid(): Promise<typeof import("mermaid")["default"]> {
  if (!mermaidInitPromise) {
    mermaidInitPromise = import("mermaid").then((mod) => {
      const m = mod.default;
      m.initialize({
        startOnLoad: false,
        securityLevel: "strict",
        theme: "dark",
        themeVariables: {
          darkMode: true,
          background: "#020617",
          primaryColor: "#312e81",
          primaryTextColor: "#e2e8f0",
          primaryBorderColor: "#6366f1",
          lineColor: "#64748b",
          secondaryColor: "#0f172a",
          tertiaryColor: "#1e293b",
          fontFamily: "ui-sans-serif, system-ui, -apple-system, sans-serif",
        },
      });
      return m;
    });
  }
  return mermaidInitPromise;
}

export function MermaidBlock({ code }: { code: string }) {
  const rawId = useId();
  const safeId = `kovin-mermaid-${rawId.replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const [svg, setSvg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [showSource, setShowSource] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setError(null);
    void getMermaid()
      .then((m) => m.render(`${safeId}-${Date.now()}`, code))
      .then((result) => {
        if (!cancelled) {
          setSvg(result.svg);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setSvg(null);
          setError(err instanceof Error ? err.message : String(err));
        }
      });
    return () => {
      cancelled = true;
    };
  }, [code, safeId]);

  return (
    <div className="my-2 overflow-hidden rounded-xl border border-slate-800 bg-slate-950/90">
      <div className="flex items-center justify-between border-b border-slate-800/80 px-3 py-1.5 text-[10px] text-slate-400">
        <span className="inline-flex items-center gap-1.5 font-medium text-indigo-300">
          <GitBranch className="h-3 w-3" />
          Mermaid 図解
        </span>
        <button
          type="button"
          onClick={() => setShowSource((v) => !v)}
          className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] text-slate-400 transition hover:bg-slate-800 hover:text-slate-200"
        >
          {showSource ? (
            <>
              <Eye className="h-3 w-3" /> 図を表示
            </>
          ) : (
            <>
              <Code2 className="h-3 w-3" /> ソース
            </>
          )}
        </button>
      </div>

      {showSource || error ? (
        <div className="p-3">
          {error && (
            <div className="mb-2 rounded-md border border-amber-500/30 bg-amber-950/30 px-2.5 py-1.5 text-[10px] text-amber-200">
              図の描画に失敗したためソースを表示しています
            </div>
          )}
          <pre className="overflow-x-auto font-mono text-[11px] leading-relaxed text-slate-200">
            {code}
          </pre>
        </div>
      ) : svg ? (
        <div
          className="overflow-x-auto p-4 [&_svg]:mx-auto [&_svg]:h-auto [&_svg]:max-w-full"
          // Rendered by mermaid with securityLevel: "strict" (DOMPurify-sanitized SVG)
          dangerouslySetInnerHTML={{ __html: svg }}
        />
      ) : (
        <div className="px-4 py-6 text-center text-[11px] text-slate-500">図を描画中...</div>
      )}
    </div>
  );
}
