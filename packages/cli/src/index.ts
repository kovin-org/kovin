#!/usr/bin/env node
import path from "node:path";
import readline from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";
import type { AuthInteraction } from "@earendil-works/pi-ai";
import { loadConfig } from "@kovin/core";
import { createKovinModels, listFeaturedProviders } from "@kovin/harness";
import { startKovinServer } from "@kovin/server";
import { loadBuiltinSkills } from "@kovin/skills";

function parseFlag(args: string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  if (idx >= 0 && idx + 1 < args.length) return args[idx + 1];
  return undefined;
}

function hasFlag(args: string[], flag: string): boolean {
  return args.includes(flag);
}

async function cmdServer(args: string[]): Promise<void> {
  const configPath = parseFlag(args, "--config");
  const portStr = parseFlag(args, "--port");
  const useMock = hasFlag(args, "--mock");

  if (useMock) {
    process.env.KOVIN_SANDBOX_PROVIDER = "mock";
  }

  const config = loadConfig(configPath);
  const { url, controlPlane, close } = await startKovinServer({
    config,
    port: portStr ? Number(portStr) : undefined,
  });

  const proxyAddr = controlPlane.outboundProxy.getAddress();
  console.log(`\nkovin Control Plane ready at ${url}`);
  console.log(`  Outbound Proxy : http://${proxyAddr.host}:${proxyAddr.port}`);
  console.log(`  Preview Proxy  : ${controlPlane.previewProxy.getBaseUrl()}`);
  console.log(`  Sandbox Mode   : ${controlPlane.sandboxProvider.name}`);
  console.log(`  Auth Mode      : ${controlPlane.authProvider.name}`);
  console.log(
    `  Slack Trigger  : ${controlPlane.isSlackConnected() ? "connected (Socket Mode)" : "inactive (set SLACK_BOT_TOKEN & SLACK_APP_TOKEN in .env)"}`,
  );
  console.log(`  Default LLM    : ${config.llm.defaultProvider}/${config.llm.defaultModel}\n`);

  const shutdown = async () => {
    console.log("\nShutting down kovin...");
    await close();
    process.exit(0);
  };
  process.on("SIGINT", () => void shutdown());
  process.on("SIGTERM", () => void shutdown());
}

async function cmdLogin(args: string[]): Promise<void> {
  const providerId = args.find((a) => !a.startsWith("-")) ?? "openai-codex";
  const configPath = parseFlag(args, "--config");
  const config = loadConfig(configPath);
  const dataDir = path.resolve(config.server.dataDir);
  const { models } = createKovinModels({ dataDir });

  const provider = models.getProvider(providerId);
  if (!provider) {
    console.error(`Unknown provider "${providerId}".`);
    process.exit(1);
  }
  if (!provider.auth.oauth) {
    console.error(
      `Provider "${providerId}" does not offer OAuth login. Configure its API key via environment variables instead.`,
    );
    process.exit(1);
  }

  const rl = readline.createInterface({ input, output });
  const interaction: AuthInteraction = {
    async prompt(prompt) {
      const qOpts = prompt.signal ? { signal: prompt.signal } : {};
      if (prompt.type === "select") {
        console.log(`\n${prompt.message}`);
        prompt.options.forEach((opt, i) => {
          console.log(`  [${i + 1}] ${opt.label}${opt.description ? ` - ${opt.description}` : ""}`);
        });
        const ans = (await rl.question("Select number: ", qOpts)).trim();
        const idx = Number(ans) - 1;
        return prompt.options[idx]?.id ?? prompt.options[0]?.id ?? ans;
      }
      const placeholder = prompt.placeholder ? ` (${prompt.placeholder})` : "";
      return (await rl.question(`${prompt.message}${placeholder}: `, qOpts)).trim();
    },
    notify(event) {
      if (event.type === "auth_url") {
        console.log(`\nOpen this URL in your browser to sign in:\n  ${event.url}`);
        if (event.instructions) console.log(`  ${event.instructions}`);
      } else if (event.type === "device_code") {
        console.log(`\nDevice Login:\n  URL : ${event.verificationUri}\n  Code: ${event.userCode}`);
      } else if (event.type === "info" || event.type === "progress") {
        console.log(`[${providerId}] ${event.message}`);
      }
    },
  };

  try {
    console.log(`Starting OAuth login for "${providerId}" (${provider.auth.oauth.name})...`);
    await models.login(providerId, "oauth", interaction, { agentName: "kovin" });
    console.log(`\nLogin successful! Credentials saved under ${path.join(dataDir, "pi-credentials.json")}`);
  } finally {
    rl.close();
  }
  process.exit(0);
}

async function cmdProviders(args: string[]): Promise<void> {
  const config = loadConfig(parseFlag(args, "--config"));
  const { models } = createKovinModels({ dataDir: path.resolve(config.server.dataDir) });
  const list = await listFeaturedProviders(models);
  console.log("\nFeatured LLM Providers (@earendil-works/pi-ai):\n");
  for (const p of list) {
    const status = p.configured ? `CONFIGURED (${p.authSource ?? p.authType})` : "not configured";
    console.log(`  - ${p.id} (${p.name}): ${status}`);
    console.log(
      `    models: ${p.models
        .slice(0, 5)
        .map((m) => m.id)
        .join(", ")}${p.models.length > 5 ? ` (+${p.models.length - 5} more)` : ""}`,
    );
  }
  console.log();
}

function cmdSkills(): void {
  const bundle = loadBuiltinSkills();
  console.log("\nBuilt-in kovin-skills (pstack Playbooks & Principles):\n");
  console.log("Playbooks:");
  for (const pb of bundle.playbooks) {
    console.log(`  - ${pb.name}: ${pb.description}`);
  }
  console.log("\nPrinciples:");
  for (const pr of bundle.principles) {
    console.log(`  - ${pr.name}: ${pr.description}`);
  }
  console.log();
}

async function cmdSessions(args: string[]): Promise<void> {
  const baseUrl = (parseFlag(args, "--url") ?? "http://127.0.0.1:4310").replace(/\/$/, "");
  const actor = parseFlag(args, "--actor");
  const res = await fetch(`${baseUrl}/api/sessions`, {
    headers: actor ? { "x-kovin-actor": actor } : {},
  });
  if (!res.ok) {
    console.error(`Request failed (${res.status}): ${await res.text()}`);
    process.exit(1);
  }
  const data = (await res.json()) as {
    sessions: Array<{
      id: string;
      title: string;
      repo: string;
      visibility: string;
      classification: string;
      status: string;
    }>;
  };
  if (data.sessions.length === 0) {
    console.log("No visible sessions.");
    return;
  }
  for (const s of data.sessions) {
    console.log(
      `${s.id}  [${s.visibility}/${s.classification}]  (${s.status})  ${s.repo || "(org-wide)"}  - ${s.title}`,
    );
  }
}

function printHelp(): void {
  console.log(`
kovin - Cloud Coding Agent Harness (pi-durable + Zero-Credential Sandbox)

Usage:
  kovin server [--port 4310] [--mock] [--config kovin.config.yaml]
  kovin login [provider]           OAuth login (default: openai-codex)
  kovin providers                  Show LLM providers & auth status
  kovin skills                     List built-in Playbooks and Principles
  kovin sessions [--actor <id>]    List sessions from running Control Plane
`);
}

async function main(): Promise<void> {
  const [command, ...rest] = process.argv.slice(2);
  switch (command) {
    case "server":
      await cmdServer(rest);
      break;
    case "login":
      await cmdLogin(rest);
      break;
    case "providers":
      await cmdProviders(rest);
      break;
    case "skills":
      cmdSkills();
      break;
    case "sessions":
      await cmdSessions(rest);
      break;
    default:
      printHelp();
      break;
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
