import { dirname, isAbsolute, resolve, sep } from "node:path";
import {
  deriveDestIdentity,
  type PublishAncestorIdentity,
  type PublishDestIdentity,
} from "bailian-cli-runtime";

interface LedgerDirectory {
  directory: string;
  ancestor: PublishAncestorIdentity;
}

/** Preflight identities collected during one command run. */
export interface DestinationLedger {
  readonly files: Map<string, PublishDestIdentity>;
  readonly directories: LedgerDirectory[];
}

/** Create an empty per-run destination ledger. */
export function createDestinationLedger(): DestinationLedger {
  return { files: new Map(), directories: [] };
}

function ledgerKey(path: string): string {
  return isAbsolute(path) ? resolve(path) : resolve(process.cwd(), path);
}

/** Remember the first preflight identity of an explicit destination. */
export function rememberLedgerFile(
  ledger: DestinationLedger,
  path: string,
  identity: PublishDestIdentity,
): void {
  const key = ledgerKey(path);
  if (!ledger.files.has(key)) ledger.files.set(key, identity);
}

/** Remember the first preflight ancestor of an output directory. */
export function rememberLedgerDirectory(
  ledger: DestinationLedger,
  directory: string,
  ancestor: PublishAncestorIdentity,
): void {
  const key = ledgerKey(directory);
  if (ledger.directories.some((entry) => entry.directory === key)) return;
  ledger.directories.push({ directory: key, ancestor });
}

/**
 * Identity for a destination: the explicit preflight identity, or an identity
 * derived from the recorded ancestor of the containing output directory.
 */
export function ledgerDestIdentity(
  ledger: DestinationLedger | undefined,
  destPath: string,
): PublishDestIdentity | undefined {
  if (!ledger || !destPath) return undefined;
  const key = ledgerKey(destPath);
  const explicit = ledger.files.get(key);
  if (explicit) return explicit;
  const parent = dirname(key);
  let match: LedgerDirectory | undefined;
  for (const entry of ledger.directories) {
    const contained = parent === entry.directory || parent.startsWith(entry.directory + sep);
    if (!contained) continue;
    if (!match || entry.directory.length > match.directory.length) match = entry;
  }
  if (!match) return undefined;
  const derived = deriveDestIdentity(match.ancestor, destPath);
  ledger.files.set(key, derived);
  return derived;
}
