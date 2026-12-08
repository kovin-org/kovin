import zlib from "node:zlib";

export const ZERO_OID = "0000000000000000000000000000000000000000";

export interface GitReceivePackCommand {
  oldOid: string;
  newOid: string;
  refName: string;
  capabilities?: string;
}

/**
 * Parse the command section of a Git smart-HTTP `git-receive-pack` request body.
 * Format: series of 4-hex-digit length-prefixed pkt-lines until flush-pkt ("0000"),
 * followed by the binary packfile.
 */
export function parseReceivePackCommands(
  rawBody: Buffer,
  contentEncoding?: string,
): GitReceivePackCommand[] {
  let body = rawBody;
  if (contentEncoding?.toLowerCase() === "gzip") {
    body = zlib.gunzipSync(rawBody);
  }

  const commands: GitReceivePackCommand[] = [];
  let offset = 0;

  while (offset + 4 <= body.length) {
    const lenHex = body.subarray(offset, offset + 4).toString("ascii");
    if (!/^[0-9a-fA-F]{4}$/.test(lenHex)) {
      break;
    }
    const pktLen = parseInt(lenHex, 16);
    if (pktLen === 0) {
      // Flush packet: end of command list, packfile follows
      break;
    }
    if (pktLen < 4 || offset + pktLen > body.length) {
      break;
    }

    const line = body.subarray(offset + 4, offset + pktLen).toString("utf8");
    offset += pktLen;

    const nulIdx = line.indexOf("\0");
    const cmdPart = (nulIdx >= 0 ? line.slice(0, nulIdx) : line).replace(/\r?\n$/, "");
    const capabilities = nulIdx >= 0 ? line.slice(nulIdx + 1).replace(/\r?\n$/, "") : undefined;

    const parts = cmdPart.split(" ");
    if (parts.length >= 3) {
      commands.push({
        oldOid: parts[0],
        newOid: parts[1],
        refName: parts[2],
        capabilities,
      });
    }
  }

  return commands;
}

export function buildGitPktLine(payload: string): Buffer {
  const byteLen = Buffer.byteLength(payload, "utf8") + 4;
  const prefix = byteLen.toString(16).padStart(4, "0");
  return Buffer.from(`${prefix}${payload}`, "utf8");
}

export interface ReceivePackValidationResult {
  allowed: boolean;
  reason?: string;
  commands: GitReceivePackCommand[];
}

/**
 * Enforce protected branch push / delete blocking on parsed git-receive-pack commands.
 */
export function validateReceivePackCommands(
  commands: GitReceivePackCommand[],
  protectedBranches: string[],
): ReceivePackValidationResult {
  if (commands.length === 0) {
    return {
      allowed: false,
      reason: "Unable to parse git-receive-pack ref updates; rejecting push for safety.",
      commands,
    };
  }

  const protectedSet = new Set(protectedBranches.map((b) => b.toLowerCase()));

  for (const cmd of commands) {
    const branchName = cmd.refName.replace(/^refs\/heads\//, "").toLowerCase();
    if (cmd.refName.startsWith("refs/heads/") && protectedSet.has(branchName)) {
      const action = cmd.newOid === ZERO_OID ? "deleting" : "pushing directly to";
      return {
        allowed: false,
        reason: `Blocked ${action} protected branch "${cmd.refName}". Create a working branch and open a Pull Request instead.`,
        commands,
      };
    }
  }

  return { allowed: true, commands };
}
