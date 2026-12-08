import { execFile, spawn } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";
import type {
  SandboxCreateOptions,
  SandboxDestroyOptions,
  SandboxExecOptions,
  SandboxExecResult,
  SandboxFileEntry,
  SandboxHandle,
  SandboxPreviewTarget,
  SandboxProvider,
  SandboxStatus,
} from "@kovin/core";

const execFileAsync = promisify(execFile);

export interface DockerSandboxProviderOptions {
  baseImage: string;
  browserImage: string;
  networkName: string;
  memoryLimitMb: number;
  cpuCount: number;
  idleTimeoutMinutes: number;
  /** Container ports dynamically mapped to 127.0.0.1 for cross-platform Preview Proxy access */
  previewPorts?: number[];
  /** Override docker binary path for testing */
  dockerBin?: string;
}

function sanitizeId(id: string): string {
  return id.replace(/[^a-zA-Z0-9_.-]/g, "-");
}

function assertSafeRelativePath(p: string): string {
  const normalized = p.replace(/\\/g, "/").replace(/^\/+/, "");
  if (!normalized || normalized.split("/").includes("..")) {
    throw new Error(`Unsafe sandbox relative path: "${p}"`);
  }
  return normalized;
}

/**
 * Resolve a sandbox exec `cwd` into a valid absolute POSIX path inside the container.
 * - Omitted / "." -> "/workspace"
 * - Relative (e.g. "todo-app") -> "/workspace/todo-app" (blocks traversal outside /workspace)
 * - Absolute (e.g. "/workspace/todo-app" or "/tmp") -> normalized POSIX path
 */
export function resolveContainerCwd(cwd?: string): string {
  const raw = cwd?.trim();
  if (!raw || raw === ".") return "/workspace";
  const posixRaw = raw.replace(/\\/g, "/");
  if (posixRaw.startsWith("/")) {
    return path.posix.normalize(posixRaw);
  }
  const resolved = path.posix.resolve("/workspace", posixRaw);
  if (resolved !== "/workspace" && !resolved.startsWith("/workspace/")) {
    throw new Error(`Unsafe relative working directory outside /workspace: "${cwd}"`);
  }
  return resolved;
}

function shellEscape(arg: string): string {
  return `'${arg.replace(/'/g, "'\\''")}'`;
}

/**
 * Docker implementation of SandboxProvider.
 *
 * Security guarantees:
 * - Zero credentials (no GitHub PATs, SSH keys, or LLM API keys) inside container
 * - Dedicated session volume (`/workspace`, `/artifacts`), never bind-mounted to host workspace
 * - Git remotes & GitHub API rewritten to the host zero-credential Outbound Proxy
 * - Linux capabilities dropped (`--cap-drop=ALL`), memory & CPU bounded
 * - Supports pause/resume (keeping session volume intact) and idle auto-pause
 */
export class DockerSandboxProvider implements SandboxProvider {
  readonly name = "docker";
  private readonly options: DockerSandboxProviderOptions;
  private readonly dockerBin: string;
  private readonly previewPorts: number[];
  private readonly lastActiveAt = new Map<string, number>();
  private reaperTimer?: NodeJS.Timeout;

  constructor(options: DockerSandboxProviderOptions) {
    this.options = options;
    this.dockerBin = options.dockerBin ?? "docker";
    this.previewPorts = options.previewPorts ?? [3000, 5173, 8000, 8080];
  }

  private containerName(sessionId: string): string {
    return `kovin-sbx-${sanitizeId(sessionId)}`;
  }

  private workspaceVolumeName(sessionId: string): string {
    return `kovin-ws-${sanitizeId(sessionId)}`;
  }

  private artifactsVolumeName(sessionId: string): string {
    return `kovin-art-${sanitizeId(sessionId)}`;
  }

  private async docker(args: string[], input?: string): Promise<{ stdout: string; stderr: string }> {
    if (input === undefined) {
      const { stdout, stderr } = await execFileAsync(this.dockerBin, args, {
        maxBuffer: 32 * 1024 * 1024,
      });
      return { stdout, stderr };
    }

    return new Promise((resolve, reject) => {
      const child = spawn(this.dockerBin, args, { stdio: ["pipe", "pipe", "pipe"] });
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (d: Buffer) => {
        stdout += d.toString("utf8");
      });
      child.stderr.on("data", (d: Buffer) => {
        stderr += d.toString("utf8");
      });
      child.on("error", reject);
      child.on("close", (code) => {
        if (code === 0) resolve({ stdout, stderr });
        else reject(new Error(`docker ${args[0]} exited with code ${code}: ${stderr.trim()}`));
      });
      child.stdin.write(input);
      child.stdin.end();
    });
  }

  async ensureNetwork(): Promise<void> {
    try {
      await this.docker(["network", "inspect", this.options.networkName]);
    } catch {
      await this.docker(["network", "create", "--driver", "bridge", this.options.networkName]);
    }
  }

  async create(options: SandboxCreateOptions): Promise<SandboxHandle> {
    await this.ensureNetwork();

    const name = this.containerName(options.sessionId);
    const wsVol = this.workspaceVolumeName(options.sessionId);
    const artVol = this.artifactsVolumeName(options.sessionId);
    // Unified all-in-one sandbox image (includes Node/Python/Git/gh + Playwright/Chromium/CJK fonts)
    const image = this.options.baseImage;

    // Remove stale container with same name if present
    try {
      await this.docker(["rm", "-f", name]);
    } catch {
      // ignore
    }

    const proxyBase = options.proxyBaseUrl.replace(/\/$/, "");
    const gitProxyBase = `${proxyBase}/s/${options.sessionProxyToken}/github/`;
    const apiProxyBase = `${proxyBase}/s/${options.sessionProxyToken}/github-api`;
    const connectUrl = new URL(options.connectProxyUrl);
    const authedConnectProxy = `${connectUrl.protocol}//kovin:${options.sessionProxyToken}@${connectUrl.host}`;

    const runArgs: string[] = [
      "run",
      "-d",
      "--init",
      "--name",
      name,
      "--network",
      this.options.networkName,
      "--add-host",
      "host.docker.internal:host-gateway",
      "--cap-drop=ALL",
      "--security-opt=no-new-privileges:true",
      "--memory",
      `${this.options.memoryLimitMb}m`,
      "--cpus",
      String(this.options.cpuCount),
      "--mount",
      `type=volume,source=${wsVol},target=/workspace`,
      "--mount",
      `type=volume,source=${artVol},target=/artifacts`,
      "-e",
      `HTTP_PROXY=${authedConnectProxy}`,
      "-e",
      `HTTPS_PROXY=${authedConnectProxy}`,
      "-e",
      `http_proxy=${authedConnectProxy}`,
      "-e",
      `https_proxy=${authedConnectProxy}`,
      "-e",
      `NO_PROXY=${connectUrl.hostname},localhost,127.0.0.1`,
      "-e",
      `no_proxy=${connectUrl.hostname},localhost,127.0.0.1`,
      "-e",
      `GITHUB_API_URL=${apiProxyBase}`,
      "-e",
      `KOVIN_GITHUB_API_URL=${apiProxyBase}`,
      "-e",
      `KOVIN_SESSION_ID=${options.sessionId}`,
      "-e",
      "GIT_TERMINAL_PROMPT=0",
      // Configure git globally via env without writing any credentials into the container
      "-e",
      "GIT_CONFIG_COUNT=4",
      "-e",
      `GIT_CONFIG_KEY_0=url.${gitProxyBase}.insteadOf`,
      "-e",
      "GIT_CONFIG_VALUE_0=https://github.com/",
      "-e",
      "GIT_CONFIG_KEY_1=user.name",
      "-e",
      "GIT_CONFIG_VALUE_1=kovin-agent",
      "-e",
      "GIT_CONFIG_KEY_2=user.email",
      "-e",
      "GIT_CONFIG_VALUE_2=kovin-agent@users.noreply.github.com",
      "-e",
      "GIT_CONFIG_KEY_3=safe.directory",
      "-e",
      "GIT_CONFIG_VALUE_3=/workspace",
    ];

    for (const port of this.previewPorts) {
      runArgs.push("-p", `127.0.0.1::${port}`);
    }

    runArgs.push(image);

    await this.docker(runArgs);
    this.lastActiveAt.set(name, Date.now());

    // Pre-clone target repository when specified; otherwise start empty for instant Org-wide cross-repo sessions
    const targetRepo = options.repo?.trim();
    if (targetRepo) {
      const repoUrl = `https://github.com/${targetRepo}.git`;
      const cloneCmd = [
        "if [ ! -d /workspace/.git ]; then",
        `git clone --branch ${shellEscape(options.baseBranch)} ${shellEscape(repoUrl)} /workspace;`,
        "fi",
      ].join(" ");

      const cloneRes = await this.exec(name, cloneCmd, { cwd: "/workspace", timeoutMs: 180_000 });
      if (cloneRes.exitCode !== 0) {
        throw new Error(
          `Failed to clone ${targetRepo} via zero-credential proxy (exit ${cloneRes.exitCode}): ${cloneRes.stderr || cloneRes.stdout}`,
        );
      }
    }

    return {
      id: name,
      sessionId: options.sessionId,
      volumeName: wsVol,
      workspaceDir: "/workspace",
      artifactsDir: "/artifacts",
      status: "running",
    };
  }

  private async ensureRunning(sandboxId: string): Promise<void> {
    const status = await this.getStatus(sandboxId);
    if (status === "paused" || status === "stopped") {
      await this.resume(sandboxId);
    }
    this.lastActiveAt.set(sandboxId, Date.now());
  }

  async exec(
    sandboxId: string,
    command: string,
    options?: SandboxExecOptions,
  ): Promise<SandboxExecResult> {
    await this.ensureRunning(sandboxId);

    const containerCwd = resolveContainerCwd(options?.cwd);
    const args = ["exec", "-w", containerCwd];
    if (options?.env) {
      for (const [k, v] of Object.entries(options.env)) {
        args.push("-e", `${k}=${v}`);
      }
    }
    args.push(sandboxId, "bash", "-lc", command);

    return new Promise((resolve) => {
      const child = spawn(this.dockerBin, args, { stdio: ["ignore", "pipe", "pipe"] });
      let stdout = "";
      let stderr = "";
      let timedOut = false;

      const timeoutMs = options?.timeoutMs ?? 120_000;
      const timer = setTimeout(() => {
        timedOut = true;
        child.kill("SIGKILL");
      }, timeoutMs);

      const onAbort = () => {
        child.kill("SIGKILL");
      };
      options?.signal?.addEventListener("abort", onAbort, { once: true });

      child.stdout.on("data", (chunk: Buffer) => {
        const text = chunk.toString("utf8");
        stdout += text;
        options?.onStdout?.(text);
      });
      child.stderr.on("data", (chunk: Buffer) => {
        const text = chunk.toString("utf8");
        stderr += text;
        options?.onStderr?.(text);
      });

      child.on("close", (code) => {
        clearTimeout(timer);
        options?.signal?.removeEventListener("abort", onAbort);
        this.lastActiveAt.set(sandboxId, Date.now());
        resolve({
          exitCode: timedOut ? 124 : (code ?? 1),
          stdout,
          stderr,
          timedOut,
        });
      });

      child.on("error", (err) => {
        clearTimeout(timer);
        options?.signal?.removeEventListener("abort", onAbort);
        resolve({
          exitCode: 1,
          stdout,
          stderr: `${stderr}\n${err.message}`.trim(),
        });
      });
    });
  }

  async readFile(sandboxId: string, filePath: string): Promise<string> {
    const rel = assertSafeRelativePath(filePath);
    const res = await this.exec(sandboxId, `cat -- ${shellEscape(`/workspace/${rel}`)}`);
    if (res.exitCode !== 0) {
      throw new Error(`Failed to read ${rel}: ${res.stderr.trim()}`);
    }
    return res.stdout;
  }

  async writeFile(sandboxId: string, filePath: string, content: string): Promise<void> {
    await this.ensureRunning(sandboxId);
    const rel = assertSafeRelativePath(filePath);
    const target = `/workspace/${rel}`;
    const cmd = `mkdir -p -- "$(dirname ${shellEscape(target)})" && cat > ${shellEscape(target)}`;
    await this.docker(["exec", "-i", sandboxId, "bash", "-lc", cmd], content);
  }

  async listFiles(sandboxId: string, dirPath = "."): Promise<SandboxFileEntry[]> {
    const cleanDir = dirPath === "." || dirPath === "" ? "/workspace" : `/workspace/${assertSafeRelativePath(dirPath)}`;
    const res = await this.exec(
      sandboxId,
      `find ${shellEscape(cleanDir)} -maxdepth 4 -not -path '*/.git/*' -not -path '*/node_modules/*' -printf '%y\t%P\t%s\n'`,
    );
    if (res.exitCode !== 0) return [];
    const entries: SandboxFileEntry[] = [];
    for (const line of res.stdout.split(/\r?\n/)) {
      if (!line.trim()) continue;
      const [typeChar, rel, sizeStr] = line.split("\t");
      if (!rel) continue;
      entries.push({
        path: rel,
        kind: typeChar === "d" ? "directory" : "file",
        size: Number(sizeStr) || 0,
      });
    }
    return entries.sort((a, b) => a.path.localeCompare(b.path));
  }

  async writeArtifact(
    sandboxId: string,
    relativePath: string,
    content: string,
  ): Promise<{ path: string; sizeBytes: number }> {
    await this.ensureRunning(sandboxId);
    const rel = assertSafeRelativePath(relativePath.replace(/^artifacts\//, ""));
    const target = `/artifacts/${rel}`;
    const cmd = `mkdir -p -- "$(dirname ${shellEscape(target)})" && cat > ${shellEscape(target)}`;
    await this.docker(["exec", "-i", sandboxId, "bash", "-lc", cmd], content);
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
    await this.ensureRunning(sandboxId);
    const rel = assertSafeRelativePath(relativePath.replace(/^artifacts\//, ""));
    const target = `/artifacts/${rel}`;
    const cmd = `mkdir -p -- "$(dirname ${shellEscape(target)})" && cat > ${shellEscape(target)}`;
    await new Promise<void>((resolve, reject) => {
      const child = spawn(this.dockerBin, ["exec", "-i", sandboxId, "bash", "-lc", cmd], {
        stdio: ["pipe", "pipe", "pipe"],
      });
      let stderr = "";
      child.stderr.on("data", (d: Buffer) => {
        stderr += d.toString("utf8");
      });
      child.on("error", reject);
      child.on("close", (code) => {
        if (code === 0) resolve();
        else reject(new Error(`Failed to write binary artifact ${rel}: ${stderr.trim()}`));
      });
      child.stdin.write(content);
      child.stdin.end();
    });
    return {
      path: `artifacts/${rel}`,
      sizeBytes: content.length,
    };
  }

  async readArtifact(sandboxId: string, relativePath: string): Promise<string> {
    const buf = await this.readArtifactBuffer(sandboxId, relativePath);
    return buf.toString("utf8");
  }

  async readArtifactBuffer(sandboxId: string, relativePath: string): Promise<Buffer> {
    await this.ensureRunning(sandboxId);
    const rel = assertSafeRelativePath(relativePath.replace(/^artifacts\//, ""));
    return new Promise((resolve, reject) => {
      const child = spawn(this.dockerBin, ["exec", sandboxId, "cat", "--", `/artifacts/${rel}`], {
        stdio: ["ignore", "pipe", "pipe"],
      });
      const chunks: Buffer[] = [];
      let stderr = "";
      child.stdout.on("data", (d: Buffer) => chunks.push(d));
      child.stderr.on("data", (d: Buffer) => {
        stderr += d.toString("utf8");
      });
      child.on("error", reject);
      child.on("close", (code) => {
        this.lastActiveAt.set(sandboxId, Date.now());
        if (code === 0) {
          resolve(Buffer.concat(chunks));
        } else {
          reject(new Error(`Artifact not found: ${relativePath} (${stderr.trim()})`));
        }
      });
    });
  }

  async listArtifacts(sandboxId: string): Promise<SandboxFileEntry[]> {
    const res = await this.exec(sandboxId, `find /artifacts -maxdepth 3 -type f -printf 'f\t%P\t%s\n'`);
    if (res.exitCode !== 0) return [];
    return res.stdout
      .split(/\r?\n/)
      .filter((l) => l.trim().length > 0)
      .map((line) => {
        const [, rel, sizeStr] = line.split("\t");
        return {
          path: `artifacts/${rel}`,
          kind: "file" as const,
          size: Number(sizeStr) || 0,
        };
      });
  }

  async getPreviewTarget(sandboxId: string, containerPort: number): Promise<SandboxPreviewTarget> {
    await this.ensureRunning(sandboxId);
    const { stdout } = await this.docker(["port", sandboxId, `${containerPort}/tcp`]);
    const firstLine = stdout.trim().split(/\r?\n/)[0] ?? "";
    const match = firstLine.match(/:(\d+)$/);
    if (!match) {
      throw new Error(
        `Port ${containerPort} is not published on sandbox ${sandboxId}. Supported preview ports: ${this.previewPorts.join(", ")}`,
      );
    }
    return { host: "127.0.0.1", port: Number(match[1]) };
  }

  async pause(sandboxId: string): Promise<void> {
    const status = await this.getStatus(sandboxId);
    if (status === "running") {
      // Freeze container via cgroups (0% CPU) while keeping dev servers & port mappings intact
      await this.docker(["pause", sandboxId]);
    }
  }

  async stop(sandboxId: string): Promise<void> {
    this.lastActiveAt.delete(sandboxId);
    const status = await this.getStatus(sandboxId);
    if (status === "paused") {
      try {
        await this.docker(["unpause", sandboxId]);
      } catch {
        // continue to stop
      }
    }
    if (status === "running" || status === "paused") {
      try {
        await this.docker(["stop", "-t", "5", sandboxId]);
      } catch {
        // ignore if already stopped
      }
    }
  }

  async resume(sandboxId: string): Promise<void> {
    const status = await this.getStatus(sandboxId);
    if (status === "paused") {
      await this.docker(["unpause", sandboxId]);
    } else if (status !== "running") {
      await this.docker(["start", sandboxId]);
    }
    this.lastActiveAt.set(sandboxId, Date.now());
  }

  async destroy(sandboxId: string, options?: SandboxDestroyOptions): Promise<void> {
    this.lastActiveAt.delete(sandboxId);
    try {
      await this.docker(["rm", "-f", sandboxId]);
    } catch {
      // ignore if already gone
    }
    if (options?.removeVolumes) {
      const slug = sandboxId.replace(/^kovin-sbx-/, "");
      if (slug) {
        const volumes = [`kovin-ws-${slug}`, `kovin-art-${slug}`];
        for (const vol of volumes) {
          try {
            await this.docker(["volume", "rm", "-f", vol]);
          } catch {
            // ignore if already deleted or never created
          }
        }
      }
    }
  }

  async getStatus(sandboxId: string): Promise<SandboxStatus> {
    try {
      const { stdout } = await this.docker([
        "inspect",
        "--format",
        "{{.State.Status}}",
        sandboxId,
      ]);
      const state = stdout.trim().toLowerCase();
      if (state === "running") return "running";
      if (state === "paused") return "paused";
      if (state === "created" || state === "restarting") return "creating";
      return "stopped";
    } catch {
      return "stopped";
    }
  }

  async getProxyToken(sandboxId: string): Promise<string | undefined> {
    try {
      const { stdout } = await this.docker([
        "inspect",
        "--format",
        "{{json .Config.Env}}",
        sandboxId,
      ]);
      const envList = JSON.parse(stdout.trim()) as unknown;
      if (!Array.isArray(envList)) return undefined;
      for (const entry of envList) {
        if (typeof entry !== "string") continue;
        if (entry.startsWith("KOVIN_GITHUB_API_URL=") || entry.startsWith("GITHUB_API_URL=")) {
          const match = entry.match(/\/s\/([^/\s]+)\/github-api$/);
          if (match?.[1]) return match[1];
        }
      }
      for (const entry of envList) {
        if (typeof entry !== "string") continue;
        if (entry.startsWith("HTTP_PROXY=")) {
          const match = entry.match(/\/\/kovin:([^@\s]+)@/);
          if (match?.[1]) return match[1];
        }
      }
      return undefined;
    } catch {
      return undefined;
    }
  }

  /**
   * Periodically stop idle sandbox containers while preserving their Docker volumes for durable resume.
   */
  startIdleReaper(checkIntervalMs = 60_000): void {
    if (this.reaperTimer) return;
    const idleLimitMs = this.options.idleTimeoutMinutes * 60_000;
    this.reaperTimer = setInterval(() => {
      const now = Date.now();
      for (const [sandboxId, lastTs] of this.lastActiveAt.entries()) {
        if (now - lastTs > idleLimitMs) {
          void this.pause(sandboxId).catch(() => {});
          this.lastActiveAt.delete(sandboxId);
        }
      }
    }, checkIntervalMs);
    this.reaperTimer.unref();
  }

  stopIdleReaper(): void {
    if (this.reaperTimer) {
      clearInterval(this.reaperTimer);
      this.reaperTimer = undefined;
    }
  }
}
