import fs from "node:fs";
import path from "node:path";
import type {
  AuthOperationOptions,
  Credential,
  CredentialInfo,
  CredentialStore,
} from "@earendil-works/pi-ai";

/**
 * File-backed CredentialStore for `@earendil-works/pi-ai`.
 * Stores OAuth credentials (e.g. `openai-codex` ChatGPT Plus/Pro) and optional API keys
 * under `<dataDir>/pi-credentials.json` with serialized per-provider locking for safe OAuth refresh.
 */
export class FileCredentialStore implements CredentialStore {
  private readonly filePath: string;
  private readonly chains = new Map<string, Promise<unknown>>();

  constructor(filePath: string) {
    this.filePath = path.resolve(filePath);
  }

  private loadAll(): Record<string, Credential> {
    if (!fs.existsSync(this.filePath)) return {};
    try {
      const raw = fs.readFileSync(this.filePath, "utf8");
      const parsed = JSON.parse(raw) as Record<string, Credential>;
      return parsed && typeof parsed === "object" ? parsed : {};
    } catch {
      return {};
    }
  }

  private saveAll(data: Record<string, Credential>): void {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    const tmp = `${this.filePath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { encoding: "utf8", mode: 0o600 });
    fs.renameSync(tmp, this.filePath);
  }

  private enqueue<T>(providerId: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.chains.get(providerId) ?? Promise.resolve();
    const next = prev.then(fn, fn);
    this.chains.set(
      providerId,
      next.catch(() => {}),
    );
    return next;
  }

  async read(providerId: string, _options?: AuthOperationOptions): Promise<Credential | undefined> {
    return this.loadAll()[providerId];
  }

  async list(_options?: AuthOperationOptions): Promise<readonly CredentialInfo[]> {
    const all = this.loadAll();
    return Object.entries(all).map(([providerId, cred]) => ({
      providerId,
      type: cred.type,
    }));
  }

  async modify(
    providerId: string,
    fn: (current: Credential | undefined) => Promise<Credential | undefined>,
    _options?: AuthOperationOptions,
  ): Promise<Credential | undefined> {
    return this.enqueue(providerId, async () => {
      const all = this.loadAll();
      const current = all[providerId];
      const updated = await fn(current);
      if (updated === undefined) {
        return current;
      }
      all[providerId] = updated;
      this.saveAll(all);
      return updated;
    });
  }

  async delete(providerId: string, _options?: AuthOperationOptions): Promise<void> {
    await this.enqueue(providerId, async () => {
      const all = this.loadAll();
      if (providerId in all) {
        delete all[providerId];
        this.saveAll(all);
      }
    });
  }
}
