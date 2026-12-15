import { describe, expect, it } from "vitest";
import { applyAtFileMention, getAtFileMentionContext } from "./FileMentionMenu.tsx";
import type { WorkspaceFileEntry } from "./types.ts";

const SAMPLE_ENTRIES: WorkspaceFileEntry[] = [
  { path: "packages", kind: "directory" },
  { path: "packages/web/src/App.tsx", kind: "file", size: 12000 },
  { path: "packages/web/src/DiffView.tsx", kind: "file", size: 4200 },
  { path: "packages/server/src/app.ts", kind: "file", size: 9500 },
  { path: "README.md", kind: "file", size: 1800 },
];

describe("FileMentionMenu helpers (@ファイル補完)", () => {
  it("matches @query anywhere after whitespace/start, ranks basename prefix first, and ignores emails", () => {
    // Email address should NOT trigger mention menu
    expect(
      getAtFileMentionContext("連絡先 alice@kovin.jp です", 18, SAMPLE_ENTRIES).active,
    ).toBe(false);

    // Mid-sentence `@app` matches basename prefixes first (`app.ts` / `App.tsx`)
    const text = "確認して @app の修正";
    const cursor = text.indexOf(" の修正");
    const ctx = getAtFileMentionContext(text, cursor, SAMPLE_ENTRIES);
    expect(ctx.active).toBe(true);
    expect(ctx.query).toBe("app");
    expect(ctx.items.map((i) => i.path)).toEqual([
      "packages/web/src/App.tsx",
      "packages/server/src/app.ts",
    ]);

    // Applying replaces only `@app` and preserves surrounding text + cursor
    const applied = applyAtFileMention(text, ctx, "packages/web/src/App.tsx");
    expect(applied.nextText).toBe("確認して `packages/web/src/App.tsx` の修正");
    expect(applied.nextCursor).toBe("確認して `packages/web/src/App.tsx`".length);
  });

  it("appends a trailing space when inserting at the end of input", () => {
    const text = "@diff";
    const ctx = getAtFileMentionContext(text, text.length, SAMPLE_ENTRIES);
    expect(ctx.active).toBe(true);
    expect(ctx.items[0]?.path).toBe("packages/web/src/DiffView.tsx");
    const applied = applyAtFileMention(text, ctx, ctx.items[0].path);
    expect(applied.nextText).toBe("`packages/web/src/DiffView.tsx` ");
  });
});
