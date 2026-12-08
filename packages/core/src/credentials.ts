import type { GitHubCredentialProvider, GitHubCredentialScope } from "./types.js";

/**
 * V1 GitHubCredentialProvider backed by Fine-grained PATs in host environment variables.
 * Never exposed to sandbox containers; resolved exclusively inside the host Outbound Proxy.
 * Swap with GitHubAppCredentialProvider for Installation Token issuance in production.
 */
export class EnvPatCredentialProvider implements GitHubCredentialProvider {
  private readonly envVarMap: Record<string, string>;
  private readonly envSource: Record<string, string | undefined>;

  constructor(
    envVarMap: Record<string, string>,
    envSource: Record<string, string | undefined> = process.env,
  ) {
    this.envVarMap = envVarMap;
    this.envSource = envSource;
  }

  async getToken(scope: GitHubCredentialScope): Promise<string | undefined> {
    // Personal sessions prefer personal PAT; team sessions use classification service-account PAT.
    const keysToTry =
      scope.visibility === "personal"
        ? [
            this.envVarMap.personal,
            this.envVarMap[scope.classification],
            "GITHUB_TOKEN",
          ]
        : [
            this.envVarMap[scope.classification],
            this.envVarMap.employee,
            "GITHUB_TOKEN",
          ];

    for (const envName of keysToTry) {
      if (!envName) continue;
      const val = this.envSource[envName]?.trim();
      if (val) return val;
    }
    return undefined;
  }
}
