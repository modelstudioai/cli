import { readFileSync } from "node:fs";
import { connectedMcpPaths, manifestPath, type NativeMcpAgent } from "../mcp/agent-config.ts";

interface Registration {
  agent?: NativeMcpAgent;
  serverCode?: string;
}

export interface ConnectedMcpInventory {
  managedCount: number;
  matchedCount: number;
  matchedRegistrationCount: number;
  agents: NativeMcpAgent[];
  serverCodes: string[];
  pathsByServer: ReturnType<typeof connectedMcpPaths>;
  unreadable: string[];
  manifest: string;
  malformedCount: number;
  status: "empty" | "matched" | "stale" | "malformed" | "unreadable";
}

/** Read only the managed manifest and native configuration files. */
export function inventoryConnectedMcp(
  configDir: string,
  home: string,
  agentFilter?: NativeMcpAgent,
): ConnectedMcpInventory {
  const manifest = manifestPath(configDir);
  const emptyPaths = new Map() as ReturnType<typeof connectedMcpPaths>;
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(manifest, "utf8")) as unknown;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return {
        managedCount: 0,
        matchedCount: 0,
        matchedRegistrationCount: 0,
        agents: [],
        serverCodes: [],
        pathsByServer: emptyPaths,
        unreadable: [],
        manifest,
        malformedCount: 0,
        status: "empty",
      };
    }
    return {
      managedCount: 0,
      matchedCount: 0,
      matchedRegistrationCount: 0,
      agents: [],
      serverCodes: [],
      pathsByServer: emptyPaths,
      unreadable: [manifest],
      manifest,
      malformedCount: 0,
      status: "unreadable",
    };
  }
  if (
    !raw ||
    typeof raw !== "object" ||
    Array.isArray(raw) ||
    (raw as { version?: unknown }).version !== 1 ||
    !(raw as { registrations?: unknown }).registrations ||
    typeof (raw as { registrations: unknown }).registrations !== "object" ||
    Array.isArray((raw as { registrations: unknown }).registrations)
  ) {
    return {
      managedCount: 0,
      matchedCount: 0,
      matchedRegistrationCount: 0,
      agents: [],
      serverCodes: [],
      pathsByServer: emptyPaths,
      unreadable: [manifest],
      manifest,
      malformedCount: 0,
      status: "unreadable",
    };
  }
  const values = Object.values(
    (raw as { registrations: Record<string, Registration> }).registrations,
  );
  const shaped = values.filter((record): record is Required<Registration> =>
    Boolean(
      record &&
      typeof record.serverCode === "string" &&
      record.serverCode &&
      typeof record.agent === "string" &&
      record.agent,
    ),
  );
  const malformedCount = values.length - shaped.length;
  const records = agentFilter ? shaped.filter((record) => record.agent === agentFilter) : shaped;
  if (records.length === 0) {
    return {
      managedCount: 0,
      matchedCount: 0,
      matchedRegistrationCount: 0,
      agents: [],
      serverCodes: [],
      pathsByServer: emptyPaths,
      unreadable: [],
      manifest,
      malformedCount,
      status: shaped.length === 0 && malformedCount > 0 ? "malformed" : "empty",
    };
  }
  const unreadable: string[] = [];
  const codes = new Set(records.map((record) => record.serverCode));
  const matchedRecords = new Set<object>();
  const pathsByServer = connectedMcpPaths(
    configDir,
    home,
    codes,
    (path) => {
      if (!unreadable.includes(path)) unreadable.push(path);
    },
    (record) => matchedRecords.add(record),
    agentFilter,
  );
  const serverCodes = [...pathsByServer.keys()].sort();
  const agents = [
    ...new Set(
      [...pathsByServer.values()].flatMap((paths) => Object.keys(paths) as NativeMcpAgent[]),
    ),
  ];
  const matchedRegistrationCount = matchedRecords.size;
  return {
    managedCount: records.length,
    matchedCount: serverCodes.length,
    matchedRegistrationCount,
    agents,
    serverCodes,
    pathsByServer,
    unreadable,
    manifest,
    malformedCount,
    status: unreadable.length
      ? "unreadable"
      : matchedRegistrationCount === records.length
        ? "matched"
        : "stale",
  };
}
