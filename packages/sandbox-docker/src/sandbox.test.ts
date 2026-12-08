import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { LocalMockSandboxProvider, resolveContainerCwd } from "./index.js";

describe("resolveContainerCwd", () => {
  it("resolves relative paths under /workspace, preserves absolute paths, and blocks traversal", () => {
    expect(resolveContainerCwd(undefined)).toBe("/workspace");
    expect(resolveContainerCwd(".")).toBe("/workspace");
    expect(resolveContainerCwd("todo-app")).toBe("/workspace/todo-app");
    expect(resolveContainerCwd("./todo-app/src")).toBe("/workspace/todo-app/src");
    expect(resolveContainerCwd("/workspace/todo-app")).toBe("/workspace/todo-app");
    expect(resolveContainerCwd("/tmp")).toBe("/tmp");
    expect(() => resolveContainerCwd("../../etc")).toThrow(/Unsafe relative working directory/);
  });
});

describe("LocalMockSandboxProvider", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "kovin-mock-sbx-"));

  afterAll(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("isolates workspace & artifacts, runs commands without host secrets, and supports pause/resume", async () => {
    const provider = new LocalMockSandboxProvider({ rootDir: tmpDir });
    const handle = await provider.create({
      sessionId: "ses_test1",
      repo: "acme/demo",
      baseBranch: "main",
      imageVariant: "base",
      proxyBaseUrl: "http://127.0.0.1:4311",
      connectProxyUrl: "http://127.0.0.1:4311",
      sessionProxyToken: "tok_abc",
    });

    await provider.writeFile(handle.id, "src/hello.ts", "export const hi = 42;\n");
    expect(await provider.readFile(handle.id, "src/hello.ts")).toContain("hi = 42");

    const files = await provider.listFiles(handle.id);
    expect(files.some((f) => f.path === "src/hello.ts")).toBe(true);

    const art = await provider.writeArtifact(handle.id, "report.md", "# Done\n");
    expect(art.path).toBe("artifacts/report.md");
    expect(await provider.readArtifact(handle.id, "artifacts/report.md")).toBe("# Done\n");

    const execRes = await provider.exec(handle.id, "echo kovin-ok");
    expect(execRes.exitCode).toBe(0);
    expect(execRes.stdout).toContain("kovin-ok");

    const pwdCmd = process.platform === "win32" ? "(Get-Location).Path" : "pwd";
    const relCwdRes = await provider.exec(handle.id, pwdCmd, {
      cwd: "src",
    });
    expect(relCwdRes.exitCode).toBe(0);
    expect(relCwdRes.stdout.trim().endsWith(`${path.sep}src`)).toBe(true);
    await expect(provider.exec(handle.id, "echo nope", { cwd: "../../etc" })).rejects.toThrow(
      /Unsafe working directory/,
    );

    await provider.pause(handle.id);
    expect(await provider.getStatus(handle.id)).toBe("paused");
    await provider.resume(handle.id);
    expect(await provider.getStatus(handle.id)).toBe("running");

    await provider.stop(handle.id);
    expect(await provider.getStatus(handle.id)).toBe("stopped");
    expect(fs.existsSync(handle.workspaceDir!)).toBe(true);

    await provider.destroy(handle.id, { removeVolumes: true });
    expect(await provider.getStatus(handle.id)).toBe("stopped");
    expect(fs.existsSync(handle.workspaceDir!)).toBe(false);
  });
});
