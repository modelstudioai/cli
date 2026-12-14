import { closeSync, openSync, readFileSync, readSync, realpathSync } from "node:fs";
import { readdir as readdirAsync } from "node:fs/promises";
import { delimiter, dirname, join, resolve } from "node:path";
import { homedir } from "node:os";
import {
  DoctorReason,
  DoctorSection,
  DoctorStatus,
  formatCommand,
  detectInstalledAgents,
  listSkillDirsOnDisk,
  type DoctorCheckResult,
  type DoctorSubcheck,
  type Identity,
  type LocalizedText,
} from "bailian-cli-core";
import type { DoctorLocalContext } from "./local-context.ts";
import {
  aggregateStatus,
  buildAgentMcpCheck,
  hostSubcheck,
  scanHost,
  worstState,
} from "./hosts.ts";

export type Localize = (text: LocalizedText) => string;

/**
 * Authoritative runtime floor for the npm/binary distribution. Kept here rather
 * than read from package.json so the offline check never depends on install
 * layout; mirrors the `engines.node` of the published packages.
 */
const MIN_NODE_VERSION = "18.17.0";
/** Sample host ids named in the compact `agent` evidence line. */
const MAX_AGENT_SAMPLE_IDS = 3;

function parseSemverParts(version: string): number[] {
  return version
    .replace(/^v/, "")
    .split("-")[0]!
    .split("+")[0]!
    .split(".")
    .map((part) => Number.parseInt(part, 10) || 0);
}

/**
 * True for a `-rc.1` style prerelease.
 *
 * `+build.9` is deliberately excluded: semver treats build metadata as equal,
 * so calling it a prerelease would rank `2.18.2+build.9` below `2.18.2`.
 */
function isPrerelease(version: string): boolean {
  return version.replace(/^v/, "").includes("-");
}

/** Return true when `current` satisfies `>= required` for a simple x.y.z pair. */
export function satisfiesMinVersion(current: string, required: string): boolean {
  const left = parseSemverParts(current);
  const right = parseSemverParts(required);
  for (let index = 0; index < 3; index++) {
    const lower = left[index] ?? 0;
    const floor = right[index] ?? 0;
    if (lower > floor) return true;
    if (lower < floor) return false;
  }
  return true;
}

/** Abbreviate the home directory to `~` so long paths fit one terminal line. */
export function shortenPath(path: string): string {
  const home = homedir();
  if (path === home) return "~";
  if (path.startsWith(home + "/") || path.startsWith(home + "\\")) {
    return "~" + path.slice(home.length);
  }
  return path;
}

/** -1 / 0 / 1 for a simple x.y.z pair. */
export function compareSemver(left: string, right: string): number {
  const leftParts = parseSemverParts(left);
  const rightParts = parseSemverParts(right);
  for (let index = 0; index < 3; index++) {
    const lower = leftParts[index] ?? 0;
    const upper = rightParts[index] ?? 0;
    if (lower > upper) return 1;
    if (lower < upper) return -1;
  }
  // Same x.y.z: a release outranks its own prerelease, otherwise `2.19.0-rc.1`
  // would look like an equal copy and hide a genuinely newer install.
  if (isPrerelease(left) && !isPrerelease(right)) return -1;
  if (!isPrerelease(left) && isPrerelease(right)) return 1;
  return 0;
}

/**
 * Version of the package that owns a PATH hit, read from the filesystem only.
 *
 * `bl doctor` must never spawn another `bl --version`: that would execute code
 * found on PATH, inherit this process's environment, and could trip a command
 * with side effects. Walking up to the owning `package.json` answers the same
 * question from disk.
 */
export function versionOwnedByPathHit(hit: string, npmPackage: string): string | undefined {
  let directory = dirname(hit);
  try {
    directory = dirname(realpathSync(hit));
  } catch {
    /* keep the literal directory when the target is missing */
  }
  for (let depth = 0; depth < 6; depth++) {
    try {
      const parsed = JSON.parse(readFileSync(join(directory, "package.json"), "utf8")) as {
        name?: unknown;
        version?: unknown;
      };
      if (parsed.name === npmPackage && typeof parsed.version === "string") return parsed.version;
    } catch {
      /* not a package root; keep walking up */
    }
    const parent = dirname(directory);
    if (parent === directory) break;
    directory = parent;
  }
  return undefined;
}

type DirRead = { entries: string[] } | { missing: true } | { stalled: true };

/**
 * One directory read, bounded so a stalled mount cannot hang the report.
 *
 * The three outcomes are kept apart on purpose. A PATH entry that does not
 * exist is routine — people carry dead entries around for years — and must
 * never turn into a warning. An entry that timed out or could not be opened is
 * a real blind spot: reporting it is the only way the reader knows the
 * multi-install answer is incomplete.
 */
async function readDirBounded(dir: string, timeoutMs: number): Promise<DirRead> {
  // Both branches resolve. A rejected loser in Promise.race is an unhandled
  // rejection, and Node's default mode turns that into a crash — a stalled
  // directory must degrade the report, not kill it.
  const listing: Promise<DirRead> = readdirAsync(dir).then(
    (entries) => ({ entries }),
    (error: unknown) => {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOENT" || code === "ENOTDIR" || code === "ELOOP") return { missing: true };
      return { stalled: true };
    },
  );
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      listing,
      new Promise<DirRead>((resolvePromise) => {
        timer = setTimeout(() => resolvePromise({ stalled: true }), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export interface PathScanResult {
  /** Distinct installs, deduped by resolved target. */
  hits: string[];
  /** PATH entries that were attempted and could not be listed (stalled or unreadable). */
  skipped: string[];
  /**
   * PATH entries the sweep never reached because the overall budget ran out.
   * Kept apart from {@link skipped}: "we did not get to it" is not "it refused
   * us", and merging them would blame the user's permissions for our own budget.
   */
  unexamined: string[];
}

/**
 * Distinct installs of `binNames` found on PATH, deduped by resolved target so
 * the `bl` / `bailian` aliases of a single package count once. Returns the first
 * PATH location seen for each unique target.
 *
 * Each directory read is bounded by a deadline: a PATH entry sitting on a
 * sleeping network mount must not turn an offline checkup into an indefinite
 * hang, and silently dropping it would hide the gap. Skipped entries are
 * returned so the report can say what it did not look at.
 */
export async function scanPathHits(
  binNames: string[],
  perDirTimeoutMs = 250,
  totalBudgetMs = 2000,
): Promise<PathScanResult> {
  const pathValue = process.env.PATH ?? process.env.Path ?? "";
  if (!pathValue) return { hits: [], skipped: [], unexamined: [] };
  const dirSet = pathValue.split(delimiter).filter((entry) => entry.length > 0);
  const exeExtensions = process.platform === "win32" ? [".exe", ".cmd", ".ps1", ""] : [""];
  const seenTargets = new Map<string, string>();
  const skipped: string[] = [];
  const unexamined: string[] = [];
  // A per-directory deadline still allows N slow directories to add up: 68 PATH
  // entries at 250ms each is a 17-second "offline" check. The sweep gets one
  // overall budget as well, and everything after it is declared unexamined.
  const deadline = Date.now() + totalBudgetMs;
  for (const dir of dirSet) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      unexamined.push(dir);
      continue;
    }
    const read = await readDirBounded(dir, Math.min(perDirTimeoutMs, remaining));
    if (!("entries" in read)) {
      if ("stalled" in read) skipped.push(dir);
      continue;
    }
    const lowered = new Set(read.entries.map((name) => name.toLowerCase()));
    for (const bin of binNames) {
      for (const extension of exeExtensions) {
        const candidateName = `${bin}${extension}`;
        if (lowered.has(candidateName.toLowerCase())) {
          const candidate = join(dir, candidateName);
          let target = candidate;
          try {
            target = realpathSync(candidate);
          } catch {
            /* keep the lexical path when the target cannot be resolved */
          }
          if (!seenTargets.has(target)) seenTargets.set(target, candidate);
        }
      }
    }
  }
  return { hits: [...seenTargets.values()], skipped, unexamined };
}

const PATH_SCOPE: LocalizedText = {
  "en-US": "Running executable, install method, and PATH duplicates",
  "zh-CN": "当前执行程序、安装方式与 PATH 多份安装",
};

/** Mach-O / ELF / PE machine ids mapped onto the Node `process.arch` names. */
const MACH_O_CPUS: Record<number, string> = {
  0x00000007: "x64",
  0x01000007: "x64",
  0x0000000c: "arm64",
  0x0100000c: "arm64",
  0x0100000e: "arm64", // arm64e, close enough for a channel match
};
const ELF_MACHINES: Record<number, string> = { 0x3e: "x64", 0xb7: "arm64" };
const PE_MACHINES: Record<number, string> = { 0x8664: "x64", 0xaa64: "arm64" };

/**
 * Architecture(s) a native executable carries, read from its header.
 *
 * Returns every arch a fat Mach-O contains, so a universal binary is not
 * mistaken for a mismatch. `undefined` means "this is not a format we can read",
 * which the caller must report as no verdict rather than as a pass.
 */
export function executableArchitectures(path: string): string[] | undefined {
  let handle: number | undefined;
  try {
    // A fat header carries a 20-byte descriptor per architecture right after
    // the 8-byte header, so a 4-arch universal binary needs 88 bytes. Reading a
    // fixed 64 would throw past the buffer and be swallowed as "unreadable".
    const head = Buffer.alloc(256);
    handle = openSync(path, "r");
    const read = readSync(handle, head, 0, 256, 0);
    if (read < 8) return undefined;
    const magic = head.readUInt32LE(0);
    if (magic === 0xfeedfacf || magic === 0xfeedface) {
      const cpu = head.readUInt32LE(4);
      return [MACH_O_CPUS[cpu] ?? `unknown-mach-o-${cpu}`];
    }
    if (magic === 0xcffaedfe || magic === 0xcefaedfe) {
      const cpu = head.readUInt32BE(4);
      return [MACH_O_CPUS[cpu] ?? `unknown-mach-o-${cpu}`];
    }
    if (magic === 0xbebafeca || magic === 0xcafebabe) {
      // A fat header is always written big-endian, so the raw bytes CA FE BA BE
      // read as 0xBEBAFECA on a little-endian host — fields stay BE. The other
      // value only appears in a byte-swapped header, whose fields are LE.
      const fieldsSwapped = magic === 0xcafebabe;
      const readCount = (offset: number): number =>
        fieldsSwapped ? head.readUInt32LE(offset) : head.readUInt32BE(offset);
      const arches: string[] = [];
      const count = readCount(4);
      // Bound by what was actually read, not by the declared count: a truncated
      // or hostile header must not index past the buffer.
      const entries = Math.max(0, Math.min(count, Math.floor((read - 8) / 20)));
      for (let index = 0; index < entries; index++) {
        const offset = 8 + index * 20;
        const cpu = readCount(offset);
        arches.push(MACH_O_CPUS[cpu] ?? `unknown-fat-${cpu}`);
      }
      return arches.length > 0 ? arches : undefined;
    }
    if (head[0] === 0x7f && head.toString("latin1", 1, 4) === "ELF") {
      const machine = head.readUInt16LE(18);
      return [ELF_MACHINES[machine] ?? `unknown-elf-${machine}`];
    }
    if (head.toString("latin1", 0, 2) === "MZ" && read >= 64) {
      const peOffset = head.readUInt32LE(0x3c);
      if (peOffset > 0 && peOffset < 4096) {
        const pe = Buffer.alloc(6);
        const peRead = readSync(handle, pe, 0, 6, peOffset);
        if (peRead === 6 && pe.toString("latin1", 0, 4) === "PE\0\0") {
          const machine = pe.readUInt16LE(4);
          return [PE_MACHINES[machine] ?? `unknown-pe-${machine}`];
        }
      }
      return undefined;
    }
    return undefined;
  } catch {
    return undefined;
  } finally {
    if (handle !== undefined) closeSync(handle);
  }
}

/**
 * How the architecture subcheck moves the top-level `compat` verdict.
 *
 * The exit code only reads top-level `fail`, so a red subcheck that never
 * reaches the top level would leave a machine running the wrong-architecture
 * binary at exit 0 — the report would look red and behave green. A mismatch
 * therefore fails the row. An unreadable header on the binary channel stays
 * `unknown`: we could not judge it, which is not the same as it being fine.
 * `not_applicable` (npm and other script channels) leaves the row alone,
 * because there is no platform payload to match at all.
 */
export function compatVerdict(subcheck: DoctorSubcheck): {
  status: DoctorCheckResult["status"];
  reason: DoctorCheckResult["reason"];
} {
  if (subcheck.status === DoctorStatus.Fail) return { status: DoctorStatus.Fail, reason: null };
  if (subcheck.reason === DoctorReason.NotApplicable) {
    return { status: DoctorStatus.Pass, reason: null };
  }
  if (subcheck.status === DoctorStatus.Unknown) {
    return { status: DoctorStatus.Unknown, reason: subcheck.reason ?? DoctorReason.Inconclusive };
  }
  return { status: DoctorStatus.Pass, reason: null };
}

/**
 * Verdict from the architectures an executable carries versus the host.
 *
 * Split out so the mismatch path is testable without installing a foreign
 * binary: `undefined` means the header could not be read, which is never
 * evidence of health.
 */
export function binaryArchVerdict(
  arches: string[] | undefined,
  hostArch: string,
): "matched" | "mismatch" | "unreadable" {
  if (arches === undefined) return "unreadable";
  return arches.includes(hostArch) ? "matched" : "mismatch";
}

/**
 * `compat.binary_arch_match`.
 *
 * Only the binary channel ships a platform executable, so only there is the
 * question meaningful — and there the answer comes from the executable header,
 * never from "we are running, so it must match". A channel that does not carry
 * a native payload is `not_applicable`; a payload we cannot parse stays
 * `inconclusive`, because an unreadable file is not evidence of health.
 */
function buildBinaryArchSubcheck(
  installMethod: DoctorLocalContext["installMethod"],
  localize: Localize,
): DoctorSubcheck {
  if (installMethod !== "binary") {
    return {
      name: "binary_arch_match",
      status: DoctorStatus.Unknown,
      reason: DoctorReason.NotApplicable,
      detail: localize({
        "en-US": `channel ${installMethod} ships no platform executable to match`,
        "zh-CN": `${installMethod} 渠道不含平台可执行文件，无架构可匹配`,
      }),
    };
  }
  const arches = executableArchitectures(process.execPath);
  const verdict = binaryArchVerdict(arches, process.arch);
  if (arches === undefined || verdict === "unreadable") {
    return {
      name: "binary_arch_match",
      status: DoctorStatus.Unknown,
      reason: DoctorReason.Inconclusive,
      detail: localize({
        "en-US": `could not read an executable header from ${shortenPath(process.execPath)}`,
        "zh-CN": `无法从 ${shortenPath(process.execPath)} 读出可执行文件头`,
      }),
    };
  }
  return {
    name: "binary_arch_match",
    status: verdict === "matched" ? DoctorStatus.Pass : DoctorStatus.Fail,
    reason: null,
    detail: localize({
      "en-US": `executable carries ${arches.join(", ")}; host is ${process.arch}`,
      "zh-CN": `可执行文件含 ${arches.join(", ")}，本机为 ${process.arch}`,
    }),
  };
}

/** `path`: which executable is running, install method, duplicate PATH installs. */
export async function checkPath(
  identity: Identity,
  context: DoctorLocalContext,
  localize: Localize,
): Promise<DoctorCheckResult> {
  const entry = process.argv[1] ? resolve(process.argv[1]) : process.execPath;
  const shortEntry = shortenPath(entry);
  const headline = localize({
    "en-US": `${shortEntry} · ${context.installMethod}`,
    "zh-CN": `${shortEntry} · ${context.installMethod}`,
  });
  const base = { id: "path", section: DoctorSection.Install, scope: localize(PATH_SCOPE) };
  const scan = await scanPathHits([identity.binName, "bailian"]);
  const uniqueHits = scan.hits;
  // A blind PATH entry means the multi-install answer is incomplete, and an
  // incomplete answer must never be presented as a clean one.
  const blind =
    scan.skipped.length > 0 || scan.unexamined.length > 0
      ? [
          ...(scan.skipped.length > 0
            ? [
                localize({
                  "en-US": `${scan.skipped.length} PATH entr(ies) could not be listed and were not checked`,
                  "zh-CN": `${scan.skipped.length} 个 PATH 目录无法列出，未纳入检查`,
                }),
              ]
            : []),
          ...(scan.unexamined.length > 0
            ? [
                localize({
                  "en-US": `${scan.unexamined.length} PATH entr(ies) were not reached within the time budget`,
                  "zh-CN": `${scan.unexamined.length} 个 PATH 目录因超时预算未及检查`,
                }),
              ]
            : []),
        ]
      : undefined;
  if (uniqueHits.length === 0 && blind) {
    // Nothing was found *and* nothing could be seen. Telling the user to
    // install the package would be a fabricated conclusion; the honest answer
    // is that the sweep itself was blind.
    return {
      ...base,
      status: DoctorStatus.Warn,
      reason: null,
      headline,
      evidence: [
        ...blind,
        localize({ "en-US": `running ${shortEntry}`, "zh-CN": `当前运行 ${shortEntry}` }),
      ],
      suggestion: localize({
        "en-US":
          "The PATH sweep was incomplete (stalled or unreadable directories, or the time budget ran out), so an install sitting in one of them is invisible. Fix access, or shorten PATH, then re-run.",
        "zh-CN":
          "PATH 扫描不完整（目录卡住或无权限，或超时预算耗尽），其中一个目录里的安装就看不见。请修复访问或精简 PATH，再重跑。",
      }),
    };
  }

  if (uniqueHits.length === 0) {
    // Nothing on PATH owns this run: a source checkout, `npx`, or an unusual
    // launcher. Report the fact instead of inventing an install path.
    return {
      ...base,
      status: DoctorStatus.Warn,
      reason: null,
      headline,
      evidence: [
        localize({
          "en-US": `no ${identity.binName} found on PATH; running ${shortEntry}`,
          "zh-CN": `PATH 上未找到 ${identity.binName}，当前运行 ${shortEntry}`,
        }),
      ],
      suggestion: localize({
        "en-US":
          "This looks like a source or ad-hoc run; install the package so PATH and updates resolve.",
        "zh-CN": "这像是在源码或临时方式下运行；请安装发布包，PATH 与升级才会命中。",
      }),
    };
  }

  let runningReal = entry;
  try {
    runningReal = realpathSync(entry);
  } catch {
    /* keep the unresolved path */
  }
  const others = uniqueHits.filter((hit) => {
    try {
      return realpathSync(hit) !== runningReal;
    } catch {
      return true;
    }
  });
  const otherVersions = others.map((hit) => ({
    path: hit,
    version: versionOwnedByPathHit(hit, identity.npmPackage),
  }));
  const newer = otherVersions.filter(
    (hit) => hit.version && compareSemver(hit.version, identity.version) > 0,
  );

  if (newer.length > 0) {
    // The requirement calls this out by name: a stale copy winning on PATH is
    // the single most confusing "but my fix did nothing" cause.
    const detail = newer.map((hit) => `${shortenPath(hit.path)} ${hit.version}`).join(", ");
    return {
      ...base,
      status: DoctorStatus.Warn,
      reason: null,
      headline,
      evidence: [
        localize({
          "en-US": `running ${identity.version} from ${shortEntry}`,
          "zh-CN": `本次执行 ${identity.version}，入口 ${shortEntry}`,
        }),
        localize({
          "en-US": `a newer copy is also on PATH: ${detail}`,
          "zh-CN": `PATH 上存在更新副本：${detail}`,
        }),
      ],
      suggestion: localize({
        "en-US": `The running copy is older than another PATH hit. Remove the stale copy or fix PATH order, then re-run ${formatCommand(identity, "doctor")} to confirm.`,
        "zh-CN": `本次执行的副本旧于 PATH 上的另一份。请删除旧副本或调整 PATH 顺序，再重跑 ${formatCommand(identity, "doctor")} 确认。`,
      }),
    };
  }

  if (others.length > 0) {
    const detail = others
      .map((hit) => {
        const found = versionOwnedByPathHit(hit, identity.npmPackage);
        return found ? `${shortenPath(hit)} ${found}` : shortenPath(hit);
      })
      .join(", ");
    // When the running copy is one of the PATH hits this is a plain
    // multi-install situation. When it is not, the shell and this report are
    // looking at two different copies — which is exactly the "I fixed it and
    // nothing changed" trap, so it has to be said out loud.
    const runningIsOnPath = uniqueHits.length > others.length;
    return {
      ...base,
      status: DoctorStatus.Warn,
      reason: null,
      headline,
      evidence: [
        localize({
          "en-US": `install ${context.installMethod}`,
          "zh-CN": `安装方式 ${context.installMethod}`,
        }),
        runningIsOnPath
          ? localize({
              "en-US": `${uniqueHits.length} installs on PATH: ${detail}`,
              "zh-CN": `PATH 上有 ${uniqueHits.length} 份安装：${detail}`,
            })
          : localize({
              "en-US": `this run is not on PATH (source or ad-hoc); PATH resolves to: ${detail}`,
              "zh-CN": `本次执行的副本不在 PATH 上（源码或临时运行）；PATH 实际命中的是：${detail}`,
            }),
        ...(blind ?? []),
      ],
      suggestion: runningIsOnPath
        ? localize({
            "en-US": `Multiple \`${identity.binName}\` binaries are on PATH; ensure the intended one wins (PATH order or remove the stale copy), then re-run doctor.`,
            "zh-CN": `PATH 上存在多份 \`${identity.binName}\`，请确认命中的是预期副本（调整 PATH 顺序或删除旧副本），再重跑 doctor。`,
          })
        : localize({
            "en-US": `The copy you are reading is not the copy a shell would run. Compare ${shortEntry} with ${detail}.`,
            "zh-CN": `这份报告和终端实际会跑的不是同一份 bl：${shortEntry} 对比 ${detail}。`,
          }),
    };
  }

  return {
    ...base,
    status: DoctorStatus.Pass,
    reason: null,
    headline,
    evidence: [
      localize({ "en-US": `entry ${shortEntry}`, "zh-CN": `入口 ${shortEntry}` }),
      localize({
        "en-US": `install ${context.installMethod}`,
        "zh-CN": `安装方式 ${context.installMethod}`,
      }),
      ...(blind ?? []),
    ],
    ...(blind
      ? {
          status: DoctorStatus.Warn,
          suggestion: localize({
            "en-US":
              "A PATH entry could not be read, so a duplicate install sitting there would be invisible. Check the stalled or permission-denied directory.",
            "zh-CN": "有 PATH 目录读不到，其中的重复安装会被漏掉。请检查卡住或无权限的那个目录。",
          }),
        }
      : {}),
  };
}

/** `version`: the copy actually running and its channel. */
export function checkVersion(
  identity: Identity,
  context: DoctorLocalContext,
  localize: Localize,
): DoctorCheckResult {
  return {
    id: "version",
    section: DoctorSection.Install,
    scope: localize({
      "en-US": "Version of the running copy and its channel",
      "zh-CN": "当前运行副本的版本与渠道",
    }),
    status: DoctorStatus.Pass,
    reason: null,
    headline: `${identity.version} (${context.installMethod})`,
    evidence: [`${identity.version} (${context.installMethod})`],
  };
}

/** `compat`: OS/arch and Node runtime vs the distribution floor. */
export function checkCompat(
  identity: Identity,
  context: DoctorLocalContext,
  localize: Localize,
): DoctorCheckResult {
  const nodeOk = satisfiesMinVersion(process.versions.node, MIN_NODE_VERSION);
  const platform = `${process.platform} ${process.arch}`;
  const binaryArchSubcheck = buildBinaryArchSubcheck(context.installMethod, localize);
  const scope = localize({
    "en-US": "OS, architecture, and Node runtime vs the install channel's requirement",
    "zh-CN": "系统、架构与 Node 运行时是否满足安装渠道要求",
  });
  if (!nodeOk) {
    const headline = `${platform} · Node ${process.versions.node} (< ${MIN_NODE_VERSION})`;
    return {
      id: "compat",
      section: DoctorSection.Install,
      scope,
      status: DoctorStatus.Fail,
      reason: null,
      headline,
      // Headline already carries os/node; keep one actionable fact for text/JSON.
      evidence: [
        localize({
          "en-US": `Node ${process.versions.node} is below the required ${MIN_NODE_VERSION}`,
          "zh-CN": `Node ${process.versions.node} 低于要求 ${MIN_NODE_VERSION}`,
        }),
      ],
      suggestion: localize({
        "en-US": `Upgrade Node to >=${MIN_NODE_VERSION}.`,
        "zh-CN": `请将 Node 升级到 >=${MIN_NODE_VERSION}。`,
      }),
      subchecks: [binaryArchSubcheck],
    };
  }
  const verdict = compatVerdict(binaryArchSubcheck);
  const headline =
    verdict.status === DoctorStatus.Fail
      ? `${platform} · ${binaryArchSubcheck.detail ?? "architecture mismatch"}`
      : `${platform} · Node ${process.versions.node}`;
  return {
    id: "compat",
    section: DoctorSection.Install,
    scope,
    status: verdict.status,
    reason: verdict.reason,
    headline,
    // Pass/warn text shows headline only; JSON keeps the same compact fact list.
    evidence:
      verdict.status === DoctorStatus.Pass
        ? [headline]
        : [
            ...(binaryArchSubcheck.detail ? [binaryArchSubcheck.detail] : []),
            localize({
              "en-US": `Node ${process.versions.node} (requires >=${MIN_NODE_VERSION})`,
              "zh-CN": `Node ${process.versions.node}（要求 >=${MIN_NODE_VERSION}）`,
            }),
          ],
    subchecks: [binaryArchSubcheck],
    ...(verdict.status === DoctorStatus.Fail
      ? {
          suggestion: localize({
            "en-US":
              "Reinstall the package built for this platform and architecture, then re-run doctor.",
            "zh-CN": "请按当前平台与架构重装对应的包，再重跑 doctor。",
          }),
        }
      : {}),
  };
}

/** `config`: active profile, config path, and the source/override relationship. */
export function checkConfig(
  identity: Identity,
  context: DoctorLocalContext,
  localize: Localize,
): DoctorCheckResult {
  const keySource = context.provenance.apiKeySource ?? "unset";
  const baseUrlSource = context.provenance.baseUrlSource ?? "default";
  const shortConfigPath = shortenPath(context.configPath);
  const scope = localize({
    "en-US": "Active profile, config file, and credential/base-URL source overrides",
    "zh-CN": "生效 Profile、配置文件与凭证/Base URL 的来源与覆盖关系",
  });
  const headline = localize({
    "en-US": `profile ${context.profileName} · key=${keySource} url=${baseUrlSource} · ${shortConfigPath}`,
    "zh-CN": `Profile ${context.profileName} · Key=${keySource} URL=${baseUrlSource} · ${shortConfigPath}`,
  });
  if (context.configFileState === "corrupted") {
    const corruptHeadline = localize({
      "en-US": `profile ${context.profileName} · config file corrupted · ${shortConfigPath}`,
      "zh-CN": `Profile ${context.profileName} · 配置文件已损坏 · ${shortConfigPath}`,
    });
    return {
      id: "config",
      section: DoctorSection.Environment,
      scope,
      status: DoctorStatus.Fail,
      reason: null,
      headline: corruptHeadline,
      evidence: [
        localize({
          "en-US": "JSON parse failed; runtime fell back to defaults",
          "zh-CN": "JSON 解析失败；运行时已回退到默认配置",
        }),
      ],
      suggestion: localize({
        "en-US": `Fix or recreate ${shortConfigPath}, then re-run doctor.`,
        "zh-CN": `请修复或重建 ${shortConfigPath}，再重跑 doctor。`,
      }),
    };
  }
  if (context.connectionMismatch) {
    return {
      id: "config",
      section: DoctorSection.Environment,
      scope,
      status: DoctorStatus.Warn,
      reason: null,
      headline,
      evidence: [
        localize({
          "en-US": `api-key from ${keySource}; base-url from ${baseUrlSource}`,
          "zh-CN": `api-key 来自 ${keySource}；base-url 来自 ${baseUrlSource}`,
        }),
      ],
      suggestion: localize({
        "en-US":
          "API key and base URL resolve from different sources and may not match; verify with config show.",
        "zh-CN": "API Key 与 Base URL 来源不同、可能不匹配；请用 config show 核对预期来源。",
      }),
    };
  }
  return {
    id: "config",
    section: DoctorSection.Environment,
    scope,
    status: DoctorStatus.Pass,
    reason: null,
    headline,
    evidence: [headline],
  };
}

/** `identity`: which credentials exist locally, by source; server-side verify is not run. */
export function checkIdentity(
  identity: Identity,
  context: DoctorLocalContext,
  localize: Localize,
): DoctorCheckResult {
  const { apiKey, console: consoleCred, openapi, aliyunOAuth } = context.auth;
  const configured: string[] = [];
  const parts: string[] = [];
  if (apiKey) {
    configured.push("api-key");
    parts.push(`api-key(${apiKey.source})`);
  }
  if (consoleCred) {
    configured.push("console");
    parts.push(`console(${consoleCred.source})`);
  } else if (aliyunOAuth?.console_enabled) {
    configured.push("console");
    parts.push("console(oauth)");
  }
  if (openapi) {
    configured.push("openapi");
    parts.push(`openapi(${openapi.source})`);
  } else if (aliyunOAuth?.openapi_enabled) {
    configured.push("openapi");
    parts.push("openapi(oauth)");
  }

  const serverVerify = {
    name: "server_side_verify",
    status: DoctorStatus.Unknown,
    reason: DoctorReason.NotRun,
    detail: localize({
      "en-US": "offline run; validity/permissions not checked",
      "zh-CN": "离线运行，未校验有效性与权限",
    }),
  };
  const scope = localize({
    "en-US": "Local credentials presence and source; server-side verify not run",
    "zh-CN": "本地凭证有无与来源；服务端核验默认不运行",
  });

  if (configured.length === 0) {
    const empty = localize({ "en-US": "no credentials configured", "zh-CN": "未配置任何凭证" });
    return {
      id: "identity",
      section: DoctorSection.Credentials,
      scope,
      status: DoctorStatus.Warn,
      reason: null,
      headline: empty,
      evidence: [empty],
      suggestion: localize({
        "en-US": `Configure credentials with ${formatCommand(identity, "auth login")} to enable platform-side checks.`,
        "zh-CN": `运行 ${formatCommand(identity, "auth login")} 配置凭证，才能进行平台侧检查。`,
      }),
      subchecks: [serverVerify],
    };
  }
  const headline = localize({
    "en-US": `local · ${parts.join(" · ")}`,
    "zh-CN": `本地 · ${parts.join(" · ")}`,
  });
  return {
    id: "identity",
    section: DoctorSection.Credentials,
    scope,
    status: DoctorStatus.Pass,
    reason: null,
    headline,
    evidence: [headline],
    structured: { configured },
    suggestion: localize({
      "en-US": `To confirm the credentials actually work, run ${formatCommand(identity, "doctor auth")}.`,
      "zh-CN": `要确认凭证可用，请运行 ${formatCommand(identity, "doctor auth")}。`,
    }),
    subchecks: [serverVerify],
  };
}

/**
 * `agent` (bare doctor): skill-link summary only. MCP registrations are a
 * separate top-level row (`agent.mcp`) so repair text never mixes skill init
 * with mcp connect.
 */
export function checkAgent(identity: Identity, localize: Localize): DoctorCheckResult {
  const canonical = listSkillDirsOnDisk().filter((name) => name.startsWith("bailian"));
  const scans = detectInstalledAgents().map((target) => scanHost(target));
  const broken = scans.filter((scan) =>
    scan.entries.some((entry) => entry.state === "broken_link"),
  );

  const linkCount = scans.reduce((total, scan) => total + scan.entries.length, 0);
  const scope = localize({
    "en-US": "Per-host skill links and host config readability",
    "zh-CN": "逐宿主技能软链与宿主目录可读性",
  });
  const incomplete = scans.filter(
    (scan) =>
      scan.dirState === "unreadable" || scan.entries.some((entry) => entry.state !== "installed"),
  );
  const status = aggregateStatus(scans);

  // Bare doctor only names a few problem hosts; full per-host detail is doctor agent.
  const attention = scans.filter(
    (scan) => scan.dirState !== "absent" && worstState(scan) !== DoctorStatus.Pass,
  );
  const sampleIds = attention
    .slice(0, MAX_AGENT_SAMPLE_IDS)
    .map((scan) => scan.target.id)
    .join(", ");
  const inventory = localize({
    "en-US": `${canonical.length} skill(s) · ${scans.length} host(s) · ${linkCount} link(s)`,
    "zh-CN": `${canonical.length} 个技能 · ${scans.length} 个宿主 · ${linkCount} 个软链`,
  });
  const headline =
    attention.length > 0
      ? localize({
          "en-US": `${inventory} · ${attention.length} host(s) need attention`,
          "zh-CN": `${inventory} · ${attention.length} 个宿主需处理`,
        })
      : localize({
          "en-US": `${canonical.length} skill(s) installed · ${scans.length} host(s), ${linkCount} link(s)`,
          "zh-CN": `已安装 ${canonical.length} 个技能 · ${scans.length} 个宿主，${linkCount} 个软链`,
        });
  const evidence =
    attention.length === 0
      ? [headline]
      : [
          localize({
            "en-US": sampleIds
              ? `${attention.length} host(s) need attention (${sampleIds}${attention.length > MAX_AGENT_SAMPLE_IDS ? ", …" : ""}); run doctor agent for the full list`
              : `${attention.length} host(s) need attention; run doctor agent for the full list`,
            "zh-CN": sampleIds
              ? `${attention.length} 个宿主需处理（${sampleIds}${attention.length > MAX_AGENT_SAMPLE_IDS ? "…" : ""}）；完整列表见 doctor agent`
              : `${attention.length} 个宿主需处理；完整列表见 doctor agent`,
          }),
        ];

  const check: DoctorCheckResult = {
    id: "agent",
    section: DoctorSection.Access,
    scope,
    status,
    reason: null,
    headline,
    evidence,
    subchecks: scans.map((scan) => hostSubcheck(scan, localize)),
    structured: {
      canonical_skills: canonical.length,
      hosts: scans.length,
      links: linkCount,
      attention_hosts: attention.length,
      broken_hosts: broken.length,
    },
  };
  if (status !== DoctorStatus.Pass) {
    check.suggestion = localize(
      broken.length > 0
        ? {
            "en-US": `A broken link means the shared install dir moved or was deleted. Re-run ${formatCommand(identity, "skill init")} to relink, then ${formatCommand(identity, "doctor agent")} to confirm.`,
            "zh-CN": `断链说明公共安装目录被移动或删除。请重跑 ${formatCommand(identity, "skill init")} 重建链接，再用 ${formatCommand(identity, "doctor agent")} 确认。`,
          }
        : incomplete.length > 0
          ? {
              "en-US": `Some hosts have a skill dir without SKILL.md, so that host cannot load it. Re-install the family with ${formatCommand(identity, "skill init")} and check the host with ${formatCommand(identity, "doctor agent --host <host>")}.`,
              "zh-CN": `部分宿主的技能目录缺少 SKILL.md，该宿主读不到它。请用 ${formatCommand(identity, "skill init")} 重装技能族，再用 ${formatCommand(identity, "doctor agent --host <宿主>")} 核对具体宿主。`,
            }
          : {
              "en-US": `Install the skill family with ${formatCommand(identity, "skill init")}, or inspect one host with ${formatCommand(identity, "doctor agent --host <host>")}.`,
              "zh-CN": `运行 ${formatCommand(identity, "skill init")} 安装技能族，或用 ${formatCommand(identity, "doctor agent --host <宿主>")} 检查指定宿主。`,
            },
    );
  }
  return check;
}

/** Bare-doctor / doctor-agent shared MCP registration row. */
export function checkAgentMcp(identity: Identity, localize: Localize): DoctorCheckResult {
  return buildAgentMcpCheck(identity, localize);
}

// Re-export helpers used by subcommands so they share the same primitives.
