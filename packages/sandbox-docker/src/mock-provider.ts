import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type {
  SandboxCreateOptions,
  SandboxExecOptions,
  SandboxExecResult,
  SandboxFileEntry,
  SandboxHandle,
  SandboxPreviewTarget,
  SandboxProvider,
  SandboxStatus,
} from "@kovin/core";

function assertSafeRelativePath(p: string): string {
  const normalized = p.replace(/\\/g, "/").replace(/^\/+/, "");
  if (!normalized || normalized.split("/").includes("..")) {
    throw new Error(`Unsafe sandbox path: "${p}"`);
  }
  return normalized;
}

interface MockSandboxState {
  id: string;
  sessionId: string;
  workspaceDir: string;
  artifactsDir: string;
  status: SandboxStatus;
  proxyEnv: Record<string, string>;
}

/**
 * Local directory-backed SandboxProvider for tests and Docker-less dry runs.
 * Preserves the exact SandboxProvider contract and routes git/GitHub operations through the Outbound Proxy.
 */
export class LocalMockSandboxProvider implements SandboxProvider {
  readonly name = "mock";
  private readonly rootDir: string;
  private readonly sandboxes = new Map<string, MockSandboxState>();
  private readonly autoClone: boolean;

  constructor(options: { rootDir: string; autoClone?: boolean }) {
    this.rootDir = path.resolve(options.rootDir);
    this.autoClone = options.autoClone ?? false;
    fs.mkdirSync(this.rootDir, { recursive: true });
  }

  async create(options: SandboxCreateOptions): Promise<SandboxHandle> {
    const id = `mock-sbx-${options.sessionId}`;
    const baseDir = path.join(this.rootDir, id);
    const workspaceDir = path.join(baseDir, "workspace");
    const artifactsDir = path.join(baseDir, "artifacts");
    fs.mkdirSync(workspaceDir, { recursive: true });
    fs.mkdirSync(artifactsDir, { recursive: true });

    const proxyBase = options.proxyBaseUrl.replace(/\/$/, "");
    const gitProxyBase = `${proxyBase}/s/${options.sessionProxyToken}/github/`;
    const apiProxyBase = `${proxyBase}/s/${options.sessionProxyToken}/github-api`;

    const proxyEnv: Record<string, string> = {
      GITHUB_API_URL: apiProxyBase,
      KOVIN_GITHUB_API_URL: apiProxyBase,
      KOVIN_SESSION_ID: options.sessionId,
      GIT_TERMINAL_PROMPT: "0",
      GIT_CONFIG_COUNT: "3",
      GIT_CONFIG_KEY_0: `url.${gitProxyBase}.insteadOf`,
      GIT_CONFIG_VALUE_0: "https://github.com/",
      GIT_CONFIG_KEY_1: "user.name",
      GIT_CONFIG_VALUE_1: "kovin-agent",
      GIT_CONFIG_KEY_2: "user.email",
      GIT_CONFIG_VALUE_2: "kovin-agent@users.noreply.github.com",
    };

    const state: MockSandboxState = {
      id,
      sessionId: options.sessionId,
      workspaceDir,
      artifactsDir,
      status: "running",
      proxyEnv,
    };
    this.sandboxes.set(id, state);

    if (this.autoClone && options.repo?.trim()) {
      const cloneRes = await this.exec(
        id,
        `git clone --branch ${options.baseBranch} https://github.com/${options.repo.trim()}.git .`,
      );
      if (cloneRes.exitCode !== 0) {
        throw new Error(`Mock sandbox clone failed: ${cloneRes.stderr || cloneRes.stdout}`);
      }
    }

    return {
      id,
      sessionId: options.sessionId,
      volumeName: baseDir,
      workspaceDir,
      artifactsDir,
      status: "running",
    };
  }

  private requireSandbox(sandboxId: string): MockSandboxState {
    const state = this.sandboxes.get(sandboxId);
    if (!state) {
      throw new Error(`Sandbox not found: ${sandboxId}`);
    }
    if (state.status !== "running") {
      state.status = "running";
    }
    return state;
  }

  async exec(
    sandboxId: string,
    command: string,
    options?: SandboxExecOptions,
  ): Promise<SandboxExecResult> {
    const state = this.requireSandbox(sandboxId);
    let cwd = state.workspaceDir;
    if (options?.cwd?.trim()) {
      const normalized = options.cwd.trim().replace(/\\/g, "/").replace(/^\/workspace\/?/, "");
      const candidate = normalized ? path.resolve(state.workspaceDir, normalized) : state.workspaceDir;
      const wsRoot = path.resolve(state.workspaceDir);
      if (candidate !== wsRoot && !candidate.startsWith(`${wsRoot}${path.sep}`)) {
        throw new Error(`Unsafe working directory outside workspace: "${options.cwd}"`);
      }
      cwd = candidate;
    }

    // Deliberately strip sensitive host secrets from mock sandbox child env
    const sanitizedEnv: Record<string, string> = {
      PATH: process.env.PATH ?? process.env.Path ?? "",
      ...(process.platform === "win32"
        ? {
            PATHEXT: process.env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD",
            COMSPEC: process.env.COMSPEC ?? "",
            TEMP: process.env.TEMP ?? "",
            TMP: process.env.TMP ?? "",
          }
        : {}),
      HOME: state.workspaceDir,
      USERPROFILE: state.workspaceDir,
      SystemRoot: process.env.SystemRoot ?? "",
      ...state.proxyEnv,
      ...(options?.env ?? {}),
    };

    return new Promise((resolve) => {
      const shell = process.platform === "win32" ? "powershell.exe" : "bash";
      const shellArgs =
        process.platform === "win32"
          ? ["-NoProfile", "-Command", command]
          : ["-lc", command];

      const child = spawn(shell, shellArgs, {
        cwd,
        env: sanitizedEnv,
        stdio: ["ignore", "pipe", "pipe"],
      });

      let stdout = "";
      let stderr = "";
      let timedOut = false;

      const timer = setTimeout(() => {
        timedOut = true;
        child.kill();
      }, options?.timeoutMs ?? 60_000);

      child.stdout.on("data", (d: Buffer) => {
        const text = d.toString("utf8");
        stdout += text;
        options?.onStdout?.(text);
      });
      child.stderr.on("data", (d: Buffer) => {
        const text = d.toString("utf8");
        stderr += text;
        options?.onStderr?.(text);
      });

      child.on("close", (code) => {
        clearTimeout(timer);
        resolve({ exitCode: timedOut ? 124 : (code ?? 1), stdout, stderr, timedOut });
      });
      child.on("error", (err) => {
        clearTimeout(timer);
        resolve({ exitCode: 1, stdout, stderr: err.message });
      });
    });
  }

  async readFile(sandboxId: string, filePath: string): Promise<string> {
    const state = this.requireSandbox(sandboxId);
    const rel = assertSafeRelativePath(filePath);
    return fs.readFileSync(path.join(state.workspaceDir, rel), "utf8");
  }

  async writeFile(sandboxId: string, filePath: string, content: string): Promise<void> {
    const state = this.requireSandbox(sandboxId);
    const rel = assertSafeRelativePath(filePath);
    const full = path.join(state.workspaceDir, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content, "utf8");
  }

  async listFiles(sandboxId: string, dirPath = "."): Promise<SandboxFileEntry[]> {
    const state = this.requireSandbox(sandboxId);
    const root =
      dirPath === "." || dirPath === ""
        ? state.workspaceDir
        : path.join(state.workspaceDir, assertSafeRelativePath(dirPath));
    if (!fs.existsSync(root)) return [];

    const results: SandboxFileEntry[] = [];
    const walk = (dir: string, depth: number) => {
      if (depth > 4) return;
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (entry.name === ".git" || entry.name === "node_modules") continue;
        const full = path.join(dir, entry.name);
        const rel = path.relative(state.workspaceDir, full).replace(/\\/g, "/");
        if (entry.isDirectory()) {
          results.push({ path: rel, kind: "directory" });
          walk(full, depth + 1);
        } else if (entry.isFile()) {
          const stat = fs.statSync(full);
          results.push({ path: rel, kind: "file", size: stat.size });
        }
      }
    };
    walk(root, 0);
    return results.sort((a, b) => a.path.localeCompare(b.path));
  }

  async writeArtifact(
    sandboxId: string,
    relativePath: string,
    content: string,
  ): Promise<{ path: string; sizeBytes: number }> {
    const state = this.requireSandbox(sandboxId);
    const rel = assertSafeRelativePath(relativePath.replace(/^artifacts\//, ""));
    const full = path.join(state.artifactsDir, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content, "utf8");
    return {
      path: `artifacts/${rel}`,
      sizeBytes: Buffer.byteLength(content, "utf8"),
    };
  }

  async writeArtifactBuffer(
    sandboxId: string,
    relativePath: string,
    content: Buffer,
  ): Promise<{ path: string; sizeBytes: number }> {
    const state = this.requireSandbox(sandboxId);
    const rel = assertSafeRelativePath(relativePath.replace(/^artifacts\//, ""));
    const full = path.join(state.artifactsDir, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content);
    return {
      path: `artifacts/${rel}`,
      sizeBytes: content.length,
    };
  }

  async readArtifact(sandboxId: string, relativePath: string): Promise<string> {
    return (await this.readArtifactBuffer(sandboxId, relativePath)).toString("utf8");
  }

  async readArtifactBuffer(sandboxId: string, relativePath: string): Promise<Buffer> {
    const state = this.requireSandbox(sandboxId);
    const rel = assertSafeRelativePath(relativePath.replace(/^artifacts\//, ""));
    return fs.readFileSync(path.join(state.artifactsDir, rel));
  }

  async listArtifacts(sandboxId: string): Promise<SandboxFileEntry[]> {
    const state = this.requireSandbox(sandboxId);
    if (!fs.existsSync(state.artifactsDir)) return [];
    const results: SandboxFileEntry[] = [];
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (entry.isFile()) {
          const rel = path.relative(state.artifactsDir, full).replace(/\\/g, "/");
          results.push({ path: `artifacts/${rel}`, kind: "file", size: fs.statSync(full).size });
        }
      }
    };
    walk(state.artifactsDir);
    return results.sort((a, b) => a.path.localeCompare(b.path));
  }

  async getPreviewTarget(_sandboxId: string, containerPort: number): Promise<SandboxPreviewTarget> {
    return { host: "127.0.0.1", port: containerPort };
  }

  async pause(sandboxId: string): Promise<void> {
    const state = this.sandboxes.get(sandboxId);
    if (state) state.status = "paused";
  }

  async stop(sandboxId: string): Promise<void> {
    const state = this.sandboxes.get(sandboxId);
    if (state) state.status = "stopped";
  }

  async resume(sandboxId: string): Promise<void> {
    const state = this.sandboxes.get(sandboxId);
    if (state) state.status = "running";
  }

  async destroy(sandboxId: string, options?: { removeVolumes?: boolean }): Promise<void> {
    const state = this.sandboxes.get(sandboxId);
    if (state) {
      if (options?.removeVolumes !== false) {
        fs.rmSync(path.dirname(state.workspaceDir), { recursive: true, force: true });
      }
      this.sandboxes.delete(sandboxId);
    }
  }

  async getStatus(sandboxId: string): Promise<SandboxStatus> {
    return this.sandboxes.get(sandboxId)?.status ?? "stopped";
  }

  async getProxyToken(sandboxId: string): Promise<string | undefined> {
    const apiUrl = this.sandboxes.get(sandboxId)?.proxyEnv.KOVIN_GITHUB_API_URL;
    const match = apiUrl?.match(/\/s\/([^/\s]+)\/github-api$/);
    return match?.[1];
  }
}
