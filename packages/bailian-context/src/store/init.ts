import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { stringify as stringifyYaml } from "yaml";
import {
  createDefaultConfig,
  createDefaultInbox,
  createDefaultState,
  getPctxPaths,
  writeJsonAtomic,
  type PctxPaths,
} from "../shared/index.ts";

export interface InitOptions {
  home?: string;
  force?: boolean;
}

export interface InitResult {
  home: string;
  created: string[];
  skipped: string[];
  paths: PctxPaths;
}

const DEFAULT_GITIGNORE = `# Volatile runtime caches and sidecars (never commit)
v3/
cache/
daemon.pid
*.tmp
`;

const DEFAULT_PROFILE_MD = `---
id: "profile"
scope: "default"
summary: "Personal static profile (L0)"
---

# Profile

- Role: Engineer
- Preferences:
  - Prefer concise, structured answers with verifiable paths.
`;

const DEFAULT_ACTIVE_MD = `# Active Context (L1)

> Updated automatically by pctx rules and curated highlights.

## Today
- (No active items yet)
`;

export function initPctxHome(options: InitOptions = {}): InitResult {
  const paths = getPctxPaths(options.home);
  const force = options.force ?? false;
  const created: string[] = [];
  const skipped: string[] = [];

  const dirs = [
    paths.home,
    paths.skillsDir,
    paths.dailyDir,
    paths.digestDir,
    paths.digestPersonalDir,
    paths.digestProcedureDir,
    paths.digestWikiDir,
    paths.cacheDir,
  ];
  for (const dir of dirs) {
    mkdirSync(dir, { recursive: true });
  }

  const writeTextIfNeeded = (filePath: string, content: string) => {
    if (!force && existsSync(filePath)) {
      skipped.push(filePath);
      return;
    }
    writeFileSync(filePath, content, "utf-8");
    created.push(filePath);
  };

  const writeJsonIfNeeded = (filePath: string, data: unknown) => {
    if (!force && existsSync(filePath)) {
      skipped.push(filePath);
      return;
    }
    writeJsonAtomic(filePath, data);
    created.push(filePath);
  };

  writeTextIfNeeded(paths.gitignore, DEFAULT_GITIGNORE);
  writeJsonIfNeeded(paths.config, createDefaultConfig());
  writeJsonIfNeeded(paths.state, createDefaultState());
  writeJsonIfNeeded(paths.inbox, createDefaultInbox());
  writeTextIfNeeded(paths.profile, DEFAULT_PROFILE_MD);
  writeTextIfNeeded(paths.active, DEFAULT_ACTIVE_MD);
  writeTextIfNeeded(
    paths.interests,
    stringifyYaml({ updatedAt: new Date().toISOString(), topics: [] }),
  );

  return { home: paths.home, created, skipped, paths };
}
