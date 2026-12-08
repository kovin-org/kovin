import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import { loadConfig } from "@kovin/core";
import { createKovinApp } from "./app.js";
import { KovinControlPlane, type KovinControlPlaneOptions } from "./control-plane.js";

export * from "./control-plane.js";
export * from "./app.js";
export * from "./oidc.js";
export * from "./workspace-changes.js";
export * from "./web-tools.js";
export * from "./mcp-manager.js";
export * from "./scheduler.js";

export async function startKovinServer(
  options: KovinControlPlaneOptions & { port?: number; host?: string } = {},
): Promise<{
  controlPlane: KovinControlPlane;
  url: string;
  close: () => Promise<void>;
}> {
  const config = options.config ?? loadConfig(options.configPath);
  const controlPlane = new KovinControlPlane({ ...options, config });
  await controlPlane.start();

  const app = createKovinApp(controlPlane);
  const host = options.host ?? config.server.host;
  const requestedPort = options.port ?? config.server.port;

  let boundPort = requestedPort;
  const server = await new Promise<ReturnType<typeof serve>>((resolve, reject) => {
    const s = serve(
      {
        fetch: app.fetch,
        hostname: host,
        port: requestedPort,
      },
      (info) => {
        boundPort = info.port;
        resolve(s);
      },
    );
    s.once("error", reject);
  });

  const url = `http://${host}:${boundPort}`;
  return {
    controlPlane,
    url,
    close: async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await controlPlane.stop();
    },
  };
}

// Direct entry point (`pnpm --filter @kovin/server dev` or `node dist/index.js`)
const isDirectRun =
  process.argv[1] &&
  fileURLToPath(import.meta.url).toLowerCase() === process.argv[1].toLowerCase();

if (isDirectRun) {
  startKovinServer()
    .then(({ url, controlPlane }) => {
      const proxyAddr = controlPlane.outboundProxy.getAddress();
      console.log(`kovin Control Plane listening on ${url}`);
      console.log(`  Outbound Proxy : http://${proxyAddr.host}:${proxyAddr.port}`);
      console.log(`  Preview Proxy  : ${controlPlane.previewProxy.getBaseUrl()}`);
      console.log(`  Sandbox Mode   : ${controlPlane.sandboxProvider.name}`);
    })
    .catch((err) => {
      console.error("Failed to start kovin server:", err);
      process.exit(1);
    });
}
